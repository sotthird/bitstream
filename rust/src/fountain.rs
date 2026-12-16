//! Fountain code: the file is split into blocks, the blocks into groups of at most
//! GROUP_MAX, and packets are dealt round-robin across the groups. Each group first
//! sends its own blocks unchanged, then random XOR mixes of them. A group of k
//! blocks is recovered from any set of packets of rank k (about k + 2 of them).

use std::collections::HashSet;

const GROUP_MAX: usize = 256;

/// Which blocks of a group a packet mixes, as a bitmask of k bits.
fn coefficients(seq: u32, k: usize, esi: usize) -> Vec<u32> {
    let mut mask = vec![0u32; k.div_ceil(32)];
    if esi < k {
        mask[esi / 32] = 1 << (esi % 32);
        return mask;
    }
    // splitmix32, seeded by the packet number.
    let mut state = seq;
    for word in &mut mask {
        state = state.wrapping_add(0x9e37_79b9);
        let mut z = state;
        z = (z ^ (z >> 16)).wrapping_mul(0x21f0_aaad);
        z = (z ^ (z >> 15)).wrapping_mul(0x735a_2d97);
        *word = z ^ (z >> 15);
    }
    if k % 32 != 0 {
        *mask.last_mut().expect("k is not zero") &= (1 << (k % 32)) - 1;
    }
    if mask.iter().all(|&w| w == 0) {
        mask[0] = 1;
    }
    mask
}

/// Writes the payload of packet `seq` into `out`, whose length is the block size.
pub fn packet(data: &[u8], seq: u32, out: &mut [u8]) {
    let block_size = out.len();
    let blocks = data.len().div_ceil(block_size).max(1);
    let groups = blocks.div_ceil(GROUP_MAX);
    let g = seq as usize % groups;
    let k = blocks / groups + usize::from(g < blocks % groups);
    let mask = coefficients(seq, k, seq as usize / groups);

    out.fill(0);
    for i in (0..k).filter(|&i| mask[i / 32] & (1 << (i % 32)) != 0) {
        let start = (g + i * groups) * block_size;
        // A short last block counts as zero padded.
        let end = data.len().min(start + block_size);
        for (to, from) in out.iter_mut().zip(&data[start.min(end)..end]) {
            *to ^= from;
        }
    }
}

/// A packet after elimination: which blocks it mixes, and the mix.
struct Row {
    mask: Vec<u32>,
    data: Vec<u8>,
}

fn has_bit(mask: &[u32], i: usize) -> bool {
    mask[i / 32] & (1 << (i % 32)) != 0
}

fn xor_into<T: Copy + std::ops::BitXorAssign>(target: &mut [T], source: &[T]) {
    for (to, from) in target.iter_mut().zip(source) {
        *to ^= *from;
    }
}

/// Incremental Gaussian elimination over GF(2) for one group.
struct Group {
    /// pivots[i], when set, is a row whose lowest set bit is i.
    pivots: Vec<Option<Row>>,
    rank: usize,
}

impl Group {
    fn add(&mut self, mut row: Row) -> bool {
        for i in 0..self.pivots.len() {
            if !has_bit(&row.mask, i) {
                continue;
            }
            match &self.pivots[i] {
                Some(pivot) => {
                    xor_into(&mut row.mask, &pivot.mask);
                    xor_into(&mut row.data, &pivot.data);
                }
                None => {
                    self.pivots[i] = Some(row);
                    self.rank += 1;
                    return true;
                }
            }
        }
        false
    }

    /// Once the rank is full, back-substitutes so that pivots[i].data is block i.
    fn solve(&mut self) {
        for i in (0..self.pivots.len()).rev() {
            let (head, tail) = self.pivots.split_at_mut(i + 1);
            let row = head[i].as_mut().expect("full rank");
            for (j, other) in (i + 1..).zip(tail.iter()) {
                if has_bit(&row.mask, j) {
                    xor_into(&mut row.data, &other.as_ref().expect("full rank").data);
                }
            }
        }
    }
}

pub struct Decoder {
    total_len: usize,
    block_size: usize,
    blocks: usize,
    groups: Vec<Group>,
    seen: HashSet<u32>,
    rank: usize,
}

impl Decoder {
    /// `block_size` must not be 0.
    pub fn new(total_len: usize, block_size: usize) -> Self {
        let blocks = total_len.div_ceil(block_size).max(1);
        let count = blocks.div_ceil(GROUP_MAX);
        let groups = (0..count)
            .map(|g| {
                let k = blocks / count + usize::from(g < blocks % count);
                Group { pivots: (0..k).map(|_| None).collect(), rank: 0 }
            })
            .collect();
        Self { total_len, block_size, blocks, groups, seen: HashSet::new(), rank: 0 }
    }

    /// True if the packet told us something new.
    pub fn add(&mut self, seq: u32, payload: &[u8]) -> bool {
        if payload.len() != self.block_size || !self.seen.insert(seq) {
            return false;
        }
        let count = self.groups.len();
        let group = &mut self.groups[seq as usize % count];
        let k = group.pivots.len();
        if group.rank == k {
            return false;
        }
        let mask = coefficients(seq, k, seq as usize / count);
        let useful = group.add(Row { mask, data: payload.to_vec() });
        self.rank += usize::from(useful);
        useful
    }

    pub fn rank(&self) -> usize {
        self.rank
    }

    pub fn blocks(&self) -> usize {
        self.blocks
    }

    /// The package, once every block is in.
    pub fn result(&mut self) -> Option<Vec<u8>> {
        if self.rank != self.blocks {
            return None;
        }
        let mut out = vec![0; self.blocks * self.block_size];
        let count = self.groups.len();
        for (g, group) in self.groups.iter_mut().enumerate() {
            group.solve();
            for (i, row) in group.pivots.iter().enumerate() {
                let start = (g + i * count) * self.block_size;
                out[start..start + self.block_size].copy_from_slice(&row.as_ref().expect("full rank").data);
            }
        }
        out.truncate(self.total_len);
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rebuilds_from_mixed_packets_with_losses() {
        let data: Vec<u8> = (0..60_000u32).map(|i| (i * 31 + i / 7) as u8).collect();
        let mut decoder = Decoder::new(data.len(), 100);
        let mut out = [0u8; 100];
        for seq in (0..5000).filter(|seq| seq % 5 != 0) {
            packet(&data, seq, &mut out);
            decoder.add(seq, &out);
        }
        assert_eq!(decoder.result(), Some(data));
    }

    #[test]
    fn first_packets_are_the_blocks_themselves() {
        let data: Vec<u8> = (0..250u32).map(|i| i as u8).collect();
        let mut out = [0u8; 100];
        packet(&data, 1, &mut out);
        assert_eq!(out[..], data[100..200]);
        packet(&data, 2, &mut out);
        assert_eq!(out[..50], data[200..]);
        assert_eq!(out[50..], [0; 50]);
    }
}

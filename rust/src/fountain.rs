//! Sender half of the fountain code. Packets must be identical to those of
//! what the decoder in
//! `src/core/fountain.ts` expects.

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

#[cfg(test)]
mod tests {
    use super::*;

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

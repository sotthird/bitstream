//! One QR code carries one packet:
//!   "BS" | version u8 | session u32 | totalLen u32 | blockSize u16 | seq u32 | payload
//! The payload is scrambled: runs of equal bytes would draw stripes across the code.

pub const HEADER_LEN: usize = 17;
/// Largest file package a receiver agrees to rebuild.
pub const MAX_TOTAL_LEN: u32 = 50 * 1024 * 1024;
const VERSION: u8 = 2;

/// XORs with a pseudo-random stream set by the packet number. Doing it twice undoes it.
fn scramble(bytes: &mut [u8], seq: u32) {
    let mut state = seq ^ 0x5bd1_e995;
    for chunk in bytes.chunks_mut(4) {
        state = state.wrapping_add(0x9e37_79b9);
        let mut word = (state ^ (state >> 16)).wrapping_mul(0x21f0_aaad);
        word = (word ^ (word >> 15)).wrapping_mul(0x735a_2d97);
        word ^= word >> 15;
        for (byte, mask) in chunk.iter_mut().zip(word.to_le_bytes()) {
            *byte ^= mask;
        }
    }
}

pub fn write(session: u32, total_len: u32, block_size: u16, seq: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = [
        &[b'B', b'S', VERSION][..],
        &session.to_be_bytes(),
        &total_len.to_be_bytes(),
        &block_size.to_be_bytes(),
        &seq.to_be_bytes(),
        payload,
    ]
    .concat();
    scramble(&mut out[HEADER_LEN..], seq);
    out
}

/// `None` for anything that is not one of our packets (other QR codes in view).
/// Otherwise the header fields and the payload, unscrambled.
pub fn read(bytes: &[u8]) -> Option<([u32; 4], Vec<u8>)> {
    if bytes.len() <= HEADER_LEN || bytes[..3] != [b'B', b'S', VERSION] {
        return None;
    }
    let number = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().expect("four bytes"));
    let (session, total_len, seq) = (number(3), number(7), number(13));
    let block_size = u16::from_be_bytes([bytes[11], bytes[12]]);
    let mut payload = bytes[HEADER_LEN..].to_vec();
    if total_len == 0 || total_len > MAX_TOTAL_LEN || block_size < 64 || payload.len() != usize::from(block_size) {
        return None;
    }
    scramble(&mut payload, seq);
    Some(([session, total_len, u32::from(block_size), seq], payload))
}

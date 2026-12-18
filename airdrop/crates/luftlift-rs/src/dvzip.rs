//! Decoder for Apple AirDrop's "dvzip" payload format
//! (Content-Type: `application/x-dvzip`), as sent by modern iOS
//! (observed on iOS 18.6.2). See `docs/airdrop-protocol.md` and the
//! authoritative Python reference at `opendrop-patch/dvzip.py`.
//!
//! Format: a sequence of framed zlib blocks
//!
//! ```text
//! repeat until end-of-data:
//!     u32  block_length   (big-endian)
//!     u8[block_length]    zlib stream (header 0x78 0x9c)
//! ```
//!
//! A block that would not shrink (a JPEG, a video) is sent as it is: the top
//! bit of its length is set and the bytes are copied, not inflated (iOS 26,
//! a 2.9 MB photo: 15 zlib blocks, 9 stored ones of 128 KiB).
//!
//! Concatenating the inflated output of every block yields an ODC CPIO
//! archive (magic ASCII `070707`).

use flate2::read::ZlibDecoder;
use std::io::Read;
use tracing::debug;

/// Top bit of a block length: the block is stored, not compressed.
const STORED_BLOCK: u32 = 0x8000_0000;

/// The most an upload may decode to. A few hundred KB of zlib can otherwise
/// inflate to many GB and take all the computer's memory (a "zip bomb").
/// Photos and videos barely compress, so a real upload is never near this.
pub const MAX_INFLATED_BYTES: usize = 1024 * 1024 * 1024;

/// Why a block could not be added.
#[derive(Debug)]
pub enum InflateError {
    /// The archive would grow past [`MAX_INFLATED_BYTES`].
    TooBig,
    /// The zlib stream is damaged.
    Damaged(std::io::Error),
}

/// Inflate one zlib block, given how much has been decoded before it. Never
/// lets the total pass [`MAX_INFLATED_BYTES`]: inflating stops one byte past it.
pub fn inflate_block(raw: &[u8], already: usize) -> Result<Vec<u8>, InflateError> {
    let room = MAX_INFLATED_BYTES.saturating_sub(already);
    let mut buf = Vec::new();
    ZlibDecoder::new(raw)
        .take(room as u64 + 1)
        .read_to_end(&mut buf)
        .map_err(InflateError::Damaged)?;
    if buf.len() > room {
        return Err(InflateError::TooBig);
    }
    Ok(buf)
}

/// Decode a dvzip payload into the underlying CPIO archive bytes.
///
/// Matches `opendrop-patch/dvzip.py::dvzip_to_cpio`: walk framed zlib blocks,
/// inflate each (or copy a stored one), and concatenate. Stops cleanly on a
/// trailing short frame or a zero-length block (mirroring the Python loop
/// guard `block_len == 0 or pos + block_len > len(data)`).
///
/// Malformed zlib streams are skipped with a `debug!` log rather than a hard
/// error: we want best-effort recovery out of a captured body and the CPIO
/// magic check downstream will catch total garbage.
pub fn dvzip_to_cpio(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut pos = 0;
    while pos + 4 <= data.len() {
        let header = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]);
        let stored = header & STORED_BLOCK != 0;
        let block_len = (header & !STORED_BLOCK) as usize;
        pos += 4;
        if block_len == 0 || pos + block_len > data.len() {
            break;
        }
        let raw = &data[pos..pos + block_len];
        pos += block_len;
        if stored {
            if out.len() + raw.len() > MAX_INFLATED_BYTES {
                debug!(pos, "dvzip: stopping, archive too big");
                break;
            }
            out.extend_from_slice(raw);
            continue;
        }

        match inflate_block(raw, out.len()) {
            Ok(buf) => out.extend_from_slice(&buf),
            Err(InflateError::TooBig) => {
                debug!(pos, "dvzip: stopping, archive too big");
                break;
            }
            Err(InflateError::Damaged(e)) => debug!(block_len, pos, error = %e, "dvzip: skipping malformed zlib block"),
        }
    }
    out
}

/// Strictly decode a dvzip stream: returns `Some(cpio)` only when `data` is
/// non-empty, every `[u32 length][block]` frame is complete (`pos == data.len()`),
/// and every compressed block inflates cleanly without error.
pub fn dvzip_to_cpio_strict(data: &[u8]) -> Option<Vec<u8>> {
    if data.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(data.len());
    let mut pos = 0;
    while pos < data.len() {
        if pos + 4 > data.len() {
            return None;
        }
        let header = u32::from_be_bytes([
            data[pos],
            data[pos + 1],
            data[pos + 2],
            data[pos + 3],
        ]);
        let stored = header & STORED_BLOCK != 0;
        let block_len = (header & !STORED_BLOCK) as usize;
        pos += 4;
        if block_len == 0 || pos + block_len > data.len() {
            return None;
        }
        let raw = &data[pos..pos + block_len];
        pos += block_len;
        if stored {
            if out.len() + raw.len() > MAX_INFLATED_BYTES {
                return None;
            }
            out.extend_from_slice(raw);
            continue;
        }
        out.extend_from_slice(&inflate_block(raw, out.len()).ok()?);
    }
    Some(out)
}

/// Encode a CPIO archive as a dvzip payload: zlib-compress the whole archive
/// and frame it as a single `[u32 BE length][zlib stream]` block. The decoder
/// ([`dvzip_to_cpio`) handles any number of blocks; one block is functionally
/// correct and round-trips exactly. This is the AirDrop sender's `/Upload`
/// body builder.
pub fn cpio_to_dvzip(cpio: &[u8]) -> Vec<u8> {
    cpio_to_dvzip_blocks(cpio, 1)
}

/// Encode a CPIO archive as a dvzip payload split across `num_blocks` zlib
/// blocks, each independently framed `[u32 BE length][zlib stream]`. Real
/// Apple senders emit multiple zlib blocks (the captured `/tmp/upload.bin`
/// fixture was 4 blocks); the decoder concatenates them. Splits the CPIO
/// into `num_blocks` roughly-equal contiguous slices. `num_blocks` is clamped
/// to `[1, len]`.
pub fn cpio_to_dvzip_blocks(cpio: &[u8], num_blocks: usize) -> Vec<u8> {
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;
    // Empty CPIO still produces one framed (empty-output) zlib block. Handle
    // inline rather than recursing through cpio_to_dvzip.
    if cpio.is_empty() {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(b"").expect("zlib encode empty");
        let compressed = encoder.finish().expect("zlib finish");
        let mut out = Vec::with_capacity(4 + compressed.len());
        out.extend_from_slice(&(compressed.len() as u32).to_be_bytes());
        out.extend_from_slice(&compressed);
        return out;
    }
    let n = num_blocks.clamp(1, cpio.len());
    let block = cpio.len() / n;
    let mut out = Vec::new();
    let mut pos = 0;
    for i in 0..n {
        let end = if i + 1 == n { cpio.len() } else { pos + block };
        let chunk = &cpio[pos..end];
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(chunk).expect("zlib encode block");
        let compressed = encoder.finish().expect("zlib finish");
        out.extend_from_slice(&(compressed.len() as u32).to_be_bytes());
        out.extend_from_slice(&compressed);
        pos = end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{cpio_to_dvzip, cpio_to_dvzip_blocks, dvzip_to_cpio, dvzip_to_cpio_strict, inflate_block, InflateError, MAX_INFLATED_BYTES};
    use crate::cpio::build_odc_cpio;
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    /// Frame a payload as a dvzip body: split it into the given chunk sizes,
    /// zlib-compress each chunk, and prefix each compressed stream with a
    /// big-endian u32 length — exactly the on-wire dvzip framing.
    fn frame_dvzip(cpio: &[u8], chunk_sizes: &[usize]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut pos = 0;
        for &sz in chunk_sizes {
            let end = (pos + sz).min(cpio.len());
            let chunk = &cpio[pos..end];
            let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(chunk).unwrap();
            let compressed = encoder.finish().unwrap();
            out.extend_from_slice(&(compressed.len() as u32).to_be_bytes());
            out.extend_from_slice(&compressed);
            pos = end;
        }
        assert_eq!(pos, cpio.len(), "chunk_sizes must cover the whole payload");
        out
    }

    /// A synthetic ODC-CPIO-shaped payload: starts with the `070707` magic so
    /// a future CPIO reader has something realistic to chew on. The dvzip
    /// decoder itself only cares about byte-exact round-trip.
    fn synthetic_cpio() -> Vec<u8> {
        let mut v = b"070707".to_vec();
        v.extend_from_slice(b"hello airdrop from luftlift-rs!");
        v
    }

    #[test]
    fn dvzip_decodes_single_framed_zlib_block_to_cpio() {
        let cpio = synthetic_cpio();
        let framed = frame_dvzip(&cpio, &[cpio.len()]);

        let decoded = dvzip_to_cpio(&framed);
        assert_eq!(&decoded[..6], b"070707", "decoded bytes must be CPIO magic");
        assert_eq!(decoded, cpio, "round-trip must recover the original bytes");
    }

    #[test]
    fn dvzip_decodes_multiple_framed_zlib_blocks_to_cpio() {
        let cpio = synthetic_cpio();
        // iOS-18 captures typically span several zlib blocks (the real
        // /tmp/upload.bin fixture is 4 blocks). Mix a sub-payload split with a
        // final block that exactly exhausts the buffer.
        let framed = frame_dvzip(&cpio, &[6, 7, cpio.len() - 13]);

        let decoded = dvzip_to_cpio(&framed);
        assert_eq!(&decoded[..6], b"070707");
        assert_eq!(decoded, cpio);
    }

    #[test]
    fn dvzip_copies_stored_blocks_between_zlib_blocks() {
        // iOS 26 sends what does not compress as it is, the top bit of the
        // length set. Before this a photo decoded to no file at all.
        let cpio = synthetic_cpio();
        let mut framed = frame_dvzip(&cpio[..10], &[10]);
        let stored = &cpio[10..20];
        framed.extend_from_slice(&(0x8000_0000u32 | stored.len() as u32).to_be_bytes());
        framed.extend_from_slice(stored);
        framed.extend_from_slice(&frame_dvzip(&cpio[20..], &[cpio.len() - 20]));

        assert_eq!(dvzip_to_cpio(&framed), cpio);
    }

    #[test]
    fn dvzip_empty_input_yields_empty_output() {
        assert_eq!(dvzip_to_cpio(&[]), Vec::<u8>::new());
    }

    // ---- encoder (sender side) ----

    #[test]
    fn cpio_to_dvzip_roundtrips_through_dvzip_to_cpio() {
        let entries: &[(&str, &[u8])] = &[("a.txt", b"hello"), ("b.bin", &[0, 1, 2, 3])];
        let cpio = build_odc_cpio(entries);
        let dvzip = cpio_to_dvzip(&cpio);
        let decoded = dvzip_to_cpio(&dvzip);
        assert_eq!(decoded, cpio, "encoder must round-trip through decoder");
    }

    #[test]
    fn cpio_to_dvzip_produces_valid_framing() {
        let cpio = build_odc_cpio(&[("x", b"xyzzy")]);
        let dvzip = cpio_to_dvzip(&cpio);
        // First 4 bytes = big-endian u32 length of the following zlib stream.
        let len = u32::from_be_bytes([dvzip[0], dvzip[1], dvzip[2], dvzip[3]]) as usize;
        assert_eq!(dvzip.len(), 4 + len, "framed length must match remaining bytes");
        // Zlib header magic 0x78 0x9c follows the length.
        assert_eq!(&dvzip[4..6], &[0x78, 0x9c], "zlib stream header");
    }

    #[test]
    fn cpio_to_dvzip_empty_cpio_round_trips() {
        let dvzip = cpio_to_dvzip(&[]);
        assert!(!dvzip.is_empty(), "even empty CPIO produces a framed zlib block");
        assert_eq!(dvzip_to_cpio(&dvzip), Vec::<u8>::new());
    }

    #[test]
    fn cpio_to_dvzip_blocks_multi_roundtrips_through_dvzip_to_cpio() {
        // Multi-block dvzip (like the real /tmp/upload.bin fixture = 4 blocks).
        let cpio = build_odc_cpio(&[("a.txt", b"hello"), ("b.bin", &[0, 1, 2, 3, 4, 5])]);
        let dvzip = cpio_to_dvzip_blocks(&cpio, 4);
        assert!(!dvzip.is_empty());
        let decoded = dvzip_to_cpio(&dvzip);
        assert_eq!(decoded, cpio, "multi-block must round-trip exactly");
    }

    #[test]
    fn cpio_to_dvzip_blocks_single_matches_cpio_to_dvzip() {
        let cpio = build_odc_cpio(&[("x", b"data")]);
        assert_eq!(cpio_to_dvzip_blocks(&cpio, 1), cpio_to_dvzip(&cpio));
    }

    #[test]
    fn cpio_to_dvzip_blocks_empty_round_trips() {
        let dvzip = cpio_to_dvzip_blocks(&[], 4);
        assert!(!dvzip.is_empty(), "empty CPIO still produces one zlib block");
        assert_eq!(dvzip_to_cpio(&dvzip), Vec::<u8>::new());
    }

    #[test]
    fn stops_a_block_that_inflates_past_the_limit() {
        // 1 GiB and a little of zeros squeezes into about a megabyte.
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
        let zeros = vec![0u8; 1024 * 1024];
        for _ in 0..=MAX_INFLATED_BYTES / zeros.len() {
            encoder.write_all(&zeros).unwrap();
        }
        let bomb = encoder.finish().unwrap();
        assert!(matches!(inflate_block(&bomb, 0), Err(InflateError::TooBig)));
        assert!(matches!(inflate_block(&bomb, MAX_INFLATED_BYTES), Err(InflateError::TooBig)));
        let mut framed = (bomb.len() as u32).to_be_bytes().to_vec();
        framed.extend_from_slice(&bomb);
        assert!(dvzip_to_cpio_strict(&framed).is_none());
        assert!(dvzip_to_cpio(&framed).is_empty());
    }

}

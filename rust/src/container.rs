//! The file package that travels: metaLen u32 | metadata JSON | body (maybe Brotli compressed).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};

/// 9 is about 12% smaller than gzip; 11 takes longer than the transfer time it saves.
const QUALITY: u32 = 9;
const WINDOW: u32 = 22;

#[derive(Serialize, Deserialize)]
struct Meta {
    name: String,
    #[serde(rename = "type")]
    kind: String,
    size: usize,
    sha256: String,
    brotli: bool,
}

pub struct ReceivedFile {
    pub name: String,
    pub kind: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, PartialEq)]
pub enum Error {
    /// The package is malformed, or the contents do not match their fingerprint.
    Damaged,
    Decompression,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn pack(name: &str, kind: &str, bytes: &[u8]) -> Vec<u8> {
    let mut compressed = Vec::new();
    brotli::CompressorWriter::new(&mut compressed, 4096, QUALITY, WINDOW)
        .write_all(bytes)
        .expect("writing to memory cannot fail");
    // Already compressed formats (photos, video, archives) travel as they are.
    let brotli = compressed.len() < bytes.len();
    let body = if brotli { &compressed[..] } else { bytes };
    let meta = Meta {
        name: name.into(),
        kind: kind.into(),
        size: bytes.len(),
        sha256: sha256_hex(bytes),
        brotli,
    };
    let meta = serde_json::to_vec(&meta).expect("plain fields always serialize");
    [&(meta.len() as u32).to_be_bytes()[..], &meta, body].concat()
}

pub fn unpack(data: &[u8]) -> Result<ReceivedFile, Error> {
    let (length, rest) = data.split_first_chunk::<4>().ok_or(Error::Damaged)?;
    let length = u32::from_be_bytes(*length) as usize;
    if length > rest.len() {
        return Err(Error::Damaged);
    }
    let (meta, body) = rest.split_at(length);
    let meta: Meta = serde_json::from_slice(meta).map_err(|_| Error::Damaged)?;
    let bytes = if meta.brotli {
        // One byte past the size is enough to notice a package that expands too far.
        let mut out = Vec::new();
        brotli::Decompressor::new(body, 4096)
            .take((meta.size as u64).saturating_add(1))
            .read_to_end(&mut out)
            .map_err(|_| Error::Decompression)?;
        out
    } else {
        body.to_vec()
    };
    if bytes.len() != meta.size || sha256_hex(&bytes) != meta.sha256 {
        return Err(Error::Damaged);
    }
    let name: String = meta
        .name
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | '\0'..='\x1f') { '_' } else { c })
        .collect();
    let name = if name.is_empty() { "file".into() } else { name };
    Ok(ReceivedFile { name, kind: meta.kind, bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_sanitizes_the_name() {
        let text = b"hello ".repeat(1000);
        let data = pack("a/b.txt", "text/plain", &text);
        assert!(data.len() < 500);
        let file = unpack(&data).unwrap();
        assert_eq!((file.name.as_str(), file.bytes), ("a_b.txt", text));
    }

    #[test]
    fn refuses_damaged_and_truncated_packages() {
        let mut data = pack("x", "", &[1, 2, 3, 4]);
        *data.last_mut().unwrap() ^= 1;
        assert_eq!(unpack(&data).err(), Some(Error::Damaged));
        for bad in [&b""[..], b"\xff\xff\xff\xff", b"\0\0\0\x02{}"] {
            assert!(unpack(bad).is_err());
        }
    }
}

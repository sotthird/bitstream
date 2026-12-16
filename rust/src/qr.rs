//! QR encoding, for `src/core/qr.ts`: byte mode, smallest version that fits.

use qrcodegen::{QrCode, QrCodeEcc, QrSegment, Version};

/// Side length and one byte per module (1 is dark), row by row.
/// `None` if the bytes do not fit in any QR code.
pub fn encode(bytes: &[u8], level: QrCodeEcc) -> Option<(usize, Vec<u8>)> {
    let segments = [QrSegment::make_bytes(bytes)];
    let code = QrCode::encode_segments_advanced(
        &segments,
        level,
        Version::MIN,
        Version::MAX,
        None,  // pick the best mask
        false, // keep the level asked for
    )
    .ok()?;
    let size = code.size();
    let cells = (0..size)
        .flat_map(|y| (0..size).map(move |x| (x, y)))
        .map(|(x, y)| u8::from(code.get_module(x, y)))
        .collect();
    Some((size as usize, cells))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_largest_packet_fits() {
        // 17 bytes of header and 2900 of payload, in a version 40 code.
        let (size, cells) = encode(&[0x5a; 2917], QrCodeEcc::Low).unwrap();
        assert_eq!(size, 177);
        assert_eq!(cells.len(), 177 * 177);
    }

    #[test]
    fn too_much_is_refused() {
        assert!(encode(&[0; 2954], QrCodeEcc::Low).is_none());
    }
}

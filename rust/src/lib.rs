//! The core shared by every route, exported to WebAssembly with a plain C ABI, so that
//! building needs nothing but cargo.

pub mod container;
pub mod fountain;
pub mod packet;
pub mod qr;

use qrcodegen::QrCodeEcc;
use std::cell::RefCell;

thread_local! {
    /// The bytes made by the last call that returns a length.
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    /// The modules of the code encoded last.
    static CELLS: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Room for `len` bytes, to be given back with `bs_free`.
#[no_mangle]
pub extern "C" fn bs_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` must come from one call to `bs_alloc`, not freed before.
#[no_mangle]
pub unsafe extern "C" fn bs_free(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
}

/// Encodes a QR code at level 0 (L), 1 (M) or 2 (Q) and returns its side length, or 0 if the bytes do not fit.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn qr_encode(ptr: *const u8, len: usize, level: u32) -> usize {
    let level = match level {
        0 => QrCodeEcc::Low,
        1 => QrCodeEcc::Medium,
        _ => QrCodeEcc::Quartile,
    };
    let Some((size, cells)) = qr::encode(std::slice::from_raw_parts(ptr, len), level) else {
        return 0;
    };
    CELLS.with(|c| *c.borrow_mut() = cells);
    size
}

/// Where the modules of the last code are, until the next `qr_encode`.
#[no_mangle]
pub extern "C" fn qr_cells() -> *const u8 {
    CELLS.with(|c| c.borrow().as_ptr())
}

/// # Safety
/// The two ranges must be valid and must not overlap; `block_size` must not be 0.
#[no_mangle]
pub unsafe extern "C" fn fountain_packet(
    data: *const u8,
    data_len: usize,
    seq: u32,
    out: *mut u8,
    block_size: usize,
) {
    fountain::packet(
        std::slice::from_raw_parts(data, data_len),
        seq,
        std::slice::from_raw_parts_mut(out, block_size),
    );
}

/// Keeps `bytes` for `bs_output` and returns their length.
fn output(bytes: Vec<u8>) -> usize {
    let length = bytes.len();
    OUTPUT.with(|o| *o.borrow_mut() = bytes);
    length
}

/// Where the last result is, until the next call that makes one.
#[no_mangle]
pub extern "C" fn bs_output() -> *const u8 {
    OUTPUT.with(|o| o.borrow().as_ptr())
}

/// # Safety
/// `ptr` must point to `len` readable bytes.
unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    std::slice::from_raw_parts(ptr, len)
}

/// # Safety
/// Each pointer must point to as many readable bytes as the length after it.
#[no_mangle]
pub unsafe extern "C" fn pack(
    name: *const u8,
    name_len: usize,
    kind: *const u8,
    kind_len: usize,
    data: *const u8,
    data_len: usize,
) -> usize {
    let name = String::from_utf8_lossy(bytes(name, name_len));
    let kind = String::from_utf8_lossy(bytes(kind, kind_len));
    output(container::pack(&name, &kind, bytes(data, data_len)))
}

/// Returns the length of: u32 metaLen | JSON {name, type} | contents. -1 means the
/// package is damaged, -2 that it could not be decompressed.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn unpack(ptr: *const u8, len: usize) -> isize {
    match container::unpack(bytes(ptr, len)) {
        Ok(file) => {
            let meta = serde_json::json!({ "name": file.name, "type": file.kind }).to_string();
            let length = (meta.len() as u32).to_be_bytes();
            output([&length[..], meta.as_bytes(), &file.bytes].concat()) as isize
        }
        Err(container::Error::Damaged) => -1,
        Err(container::Error::Decompression) => -2,
    }
}

/// # Safety
/// `payload` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn packet_write(
    session: u32,
    total_len: u32,
    block_size: u32,
    seq: u32,
    payload: *const u8,
    len: usize,
) -> usize {
    output(packet::write(session, total_len, block_size as u16, seq, bytes(payload, len)))
}

/// Returns 0 for a foreign code. Otherwise the length of: session, totalLen, blockSize
/// and seq as big-endian u32, then the payload.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn packet_read(ptr: *const u8, len: usize) -> usize {
    let Some((header, payload)) = packet::read(bytes(ptr, len)) else {
        return 0;
    };
    let mut out: Vec<u8> = header.iter().flat_map(|n| n.to_be_bytes()).collect();
    out.extend(payload);
    output(out)
}

/// A new decoder, to be given back with `decoder_free`. `block_size` must not be 0.
#[no_mangle]
pub extern "C" fn decoder_new(total_len: usize, block_size: usize) -> *mut fountain::Decoder {
    Box::into_raw(Box::new(fountain::Decoder::new(total_len, block_size)))
}

/// # Safety
/// `decoder` must come from `decoder_new` and not be freed; `ptr` must point to `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn decoder_add(decoder: *mut fountain::Decoder, seq: u32, ptr: *const u8, len: usize) -> u32 {
    u32::from((*decoder).add(seq, bytes(ptr, len)))
}

/// # Safety
/// `decoder` must come from `decoder_new` and not be freed.
#[no_mangle]
pub unsafe extern "C" fn decoder_rank(decoder: *const fountain::Decoder) -> usize {
    (*decoder).rank()
}

/// Returns the length of the package, or -1 while blocks are missing.
///
/// # Safety
/// `decoder` must come from `decoder_new` and not be freed.
#[no_mangle]
pub unsafe extern "C" fn decoder_result(decoder: *mut fountain::Decoder) -> isize {
    (*decoder).result().map_or(-1, |package| output(package) as isize)
}

/// # Safety
/// `decoder` must come from `decoder_new`, not freed before.
#[no_mangle]
pub unsafe extern "C" fn decoder_free(decoder: *mut fountain::Decoder) {
    drop(Box::from_raw(decoder));
}

//! The sender's heavy lifting, exported to WebAssembly with a plain C ABI, so that
//! building needs nothing but cargo.

pub mod fountain;
pub mod qr;

use qrcodegen::QrCodeEcc;
use std::cell::RefCell;

thread_local! {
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

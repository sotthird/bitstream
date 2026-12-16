//! Lossless PNG optimisation, exported to WebAssembly with a plain C ABI.

#[cfg(target_arch = "wasm32")]
mod malloc;

use std::cell::RefCell;

thread_local! {
    /// The file optimised last.
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// The same picture and metadata packed more tightly, or `None` if this is not a PNG
/// that oxipng can read.
pub fn optimize(png: &[u8]) -> Option<Vec<u8>> {
    // The defaults keep every chunk and the colour of transparent pixels.
    oxipng::optimize_from_memory(png, &oxipng::Options::from_preset(1)).ok()
}

/// Room for `len` bytes of input. It is never given back: the worker that asks for it
/// is discarded after one file.
#[no_mangle]
pub extern "C" fn png_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// Optimises a PNG and returns the length of the result, or 0 if it could not be read.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn png_optimize(ptr: *const u8, len: usize) -> usize {
    let Some(out) = optimize(std::slice::from_raw_parts(ptr, len)) else {
        return 0;
    };
    let length = out.len();
    OUTPUT.with(|o| *o.borrow_mut() = out);
    length
}

/// Where the result is, until the next `png_optimize`.
#[no_mangle]
pub extern "C" fn png_output() -> *const u8 {
    OUTPUT.with(|o| o.borrow().as_ptr())
}

#[cfg(test)]
mod tests {
    #[test]
    fn refuses_what_is_not_a_png() {
        assert!(super::optimize(b"not a picture").is_none());
    }
}

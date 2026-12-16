//! `malloc` and `free` for the C code, on top of Rust's allocator.

use std::alloc::{alloc, dealloc, Layout};

/// Kept in front of each block to remember its size; also the alignment.
const HEADER: usize = 16;

#[no_mangle]
pub extern "C" fn malloc(size: usize) -> *mut u8 {
    let Ok(layout) = Layout::from_size_align(size.saturating_add(HEADER), HEADER) else {
        return std::ptr::null_mut();
    };
    // SAFETY: the layout is not empty, and the header fits in the block and is aligned.
    unsafe {
        let start = alloc(layout);
        if start.is_null() {
            return start;
        }
        start.cast::<usize>().write(size);
        start.add(HEADER)
    }
}

/// # Safety
/// `ptr` must be null or come from `malloc`, not freed before.
#[no_mangle]
pub unsafe extern "C" fn free(ptr: *mut u8) {
    if ptr.is_null() {
        return;
    }
    let start = ptr.sub(HEADER);
    let size = start.cast::<usize>().read();
    dealloc(start, Layout::from_size_align_unchecked(size + HEADER, HEADER));
}

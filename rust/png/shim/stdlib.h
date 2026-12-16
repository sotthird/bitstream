/* The allocator libdeflate asks for, defined in src/malloc.rs. */
#pragma once
#include <stddef.h>
void *malloc(size_t size);
void free(void *ptr);

// Bounds-first allowlist for a single, embedded raster. No paths, URL APIs or I/O.
#pragma once
#include <stddef.h>
#include <stdint.h>
#define SSJ_IMAGE_MAX (8u * 1024u * 1024u)
#define SSJ_TIFF_MAX (64u * 1024u * 1024u + 65536u)
#define SSJ_MAX_SIDE 8192u
#define SSJ_MAX_PIXELS 16777216u
struct SSJRaster { unsigned char *data; size_t size; uint32_t width,height; };
// Return malloc-owned, stripped image bytes; reject ambiguous/multipage formats.
int ssj_png(const void *bytes,size_t n,int wire,struct SSJRaster *out);
int ssj_tiff(const void *bytes,size_t n,struct SSJRaster *out);
// CoreGraphics renders to bounded big-endian RGBA8 premultiplied storage. Encode
// straight alpha, with no source metadata, as IHDR + IDAT + IEND only. Mutates pixels.
int ssj_encode(unsigned char *pixels,uint32_t w,uint32_t h,size_t stride,struct SSJRaster *out);

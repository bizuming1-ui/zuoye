/*
 * mjpeg_scan.c —— iMirror Agent 的 C 原生加速库
 *
 * 作用：
 *   1. mj_find_jpeg   : 在字节流里按 JPEG 段结构精确定位一帧完整 JPEG。
 *                       逐段跳过(按段长度)，所以 EXIF 缩略图里内嵌的 FFD9
 *                       不会把帧错误截断；熵编码区会正确处理 FF00 / RSTn。
 *   2. mj_fingerprint : FNV-1a 64 位指纹，用来丢弃与上一帧完全相同的画面(静止画面省带宽)。
 *   3. mj_jpeg_size   : 不解码，直接从 SOFn 段读出宽高。
 *
 * 全部函数只读入参缓冲区，不分配内存，不持有全局状态 => 线程安全、无内存泄漏。
 * 所有读取都有边界检查，畸形/恶意输入只会返回 MJ_INVALID。
 */
#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32)
#define MJ_API __declspec(dllexport)
#else
#define MJ_API __attribute__((visibility("default")))
#endif

#define MJ_NEED_MORE 0
#define MJ_FOUND 1
#define MJ_INVALID (-1)

#define MJ_ABI_VERSION 2

MJ_API int mj_abi_version(void) { return MJ_ABI_VERSION; }

static int is_standalone_marker(uint8_t m) {
  /* TEM(01)、RSTn(D0-D7)、SOI(D8) 没有长度字段 */
  return m == 0x01 || (m >= 0xD0 && m <= 0xD8);
}

/*
 * 在 buf[0..len) 里寻找第一帧完整 JPEG。
 *   返回 MJ_FOUND   : start、end 指针返回 [start,end) 区间
 *   返回 MJ_NEED_MORE: 数据不足；start 指针是调用方可以安全丢弃之前所有字节的位置
 *   返回 MJ_INVALID : 结构错误；调用方应丢弃 buf 的前 end 个字节后重新扫描
 */
MJ_API int mj_find_jpeg(const uint8_t *buf, size_t len, size_t *start, size_t *end) {
  if (!buf || !start || !end) return MJ_INVALID;

  size_t i = 0;
  while (i + 3 <= len) {
    if (buf[i] == 0xFF && buf[i + 1] == 0xD8 && buf[i + 2] == 0xFF) break;
    i++;
  }
  if (i + 3 > len) {
    *start = len >= 2 ? len - 2 : 0;
    *end = 0;
    return MJ_NEED_MORE;
  }
  *start = i;
  *end = 0;

  size_t p = i + 2;
  for (;;) {
    if (p >= len) return MJ_NEED_MORE;
    if (buf[p] != 0xFF) {
      *end = i + 2;
      return MJ_INVALID;
    }
    while (p < len && buf[p] == 0xFF) p++; /* 填充字节 */
    if (p >= len) return MJ_NEED_MORE;
    uint8_t m = buf[p++];

    if (m == 0xD9) {
      *end = p;
      return MJ_FOUND;
    }
    if (is_standalone_marker(m)) continue;
    if (m < 0xC0) { /* 02-BF 是保留值，00 是字节填充：出现在段边界处说明数据已损坏 */
      *end = i + 2;
      return MJ_INVALID;
    }

    if (p + 2 > len) return MJ_NEED_MORE;
    size_t seglen = ((size_t)buf[p] << 8) | buf[p + 1];
    if (seglen < 2) {
      *end = i + 2;
      return MJ_INVALID;
    }
    if (p + seglen > len) return MJ_NEED_MORE;
    p += seglen;

    if (m == 0xDA) { /* SOS：之后是熵编码数据，直到下一个真正的 marker */
      for (;;) {
        if (p + 1 >= len) return MJ_NEED_MORE;
        if (buf[p] == 0xFF) {
          uint8_t n = buf[p + 1];
          if (n != 0x00 && !(n >= 0xD0 && n <= 0xD7)) break;
          p += 2;
        } else {
          p++;
        }
      }
    }
  }
}

MJ_API uint64_t mj_fingerprint(const uint8_t *buf, size_t len) {
  uint64_t h = 1469598103934665603ULL;
  if (!buf) return h;
  for (size_t i = 0; i < len; i++) {
    h ^= buf[i];
    h *= 1099511628211ULL;
  }
  return h;
}

/* 读取 SOF0/1/2 的宽高。成功返回 1，否则 0。 */
MJ_API int mj_jpeg_size(const uint8_t *buf, size_t len, int *width, int *height) {
  if (!buf || !width || !height || len < 4 || buf[0] != 0xFF || buf[1] != 0xD8) return 0;
  size_t p = 2;
  while (p + 4 <= len) {
    if (buf[p] != 0xFF) return 0;
    while (p < len && buf[p] == 0xFF) p++;
    if (p >= len) return 0;
    uint8_t m = buf[p++];
    if (m == 0xD9 || m == 0xDA) return 0;
    if (is_standalone_marker(m)) continue;
    if (p + 2 > len) return 0;
    size_t seglen = ((size_t)buf[p] << 8) | buf[p + 1];
    if (seglen < 2 || p + seglen > len) return 0;
    if (m >= 0xC0 && m <= 0xC2) {
      if (seglen < 7) return 0;
      *height = (buf[p + 3] << 8) | buf[p + 4];
      *width = (buf[p + 5] << 8) | buf[p + 6];
      return 1;
    }
    p += seglen;
  }
  return 0;
}

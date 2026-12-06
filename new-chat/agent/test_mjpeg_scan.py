"""C 原生库与纯 Python 回退的一致性/鲁棒性测试。运行: python3 agent/test_mjpeg_scan.py"""
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mjpeg_scan as m  # noqa: E402


def make_jpeg(extra_ffd9_in_exif: bool = True, scans: int = 1, size=(390, 844)) -> bytes:
    """手工拼装一个结构合法(但不可解码)的 JPEG，用于测试切帧。"""
    w, h = size
    out = bytearray(b"\xff\xd8")
    exif = b"Exif\x00\x00" + (b"\xff\xd8\xff\xe0thumb\xff\xd9" if extra_ffd9_in_exif else b"x")
    out += b"\xff\xe1" + (len(exif) + 2).to_bytes(2, "big") + exif
    out += b"\xff\xdb\x00\x43\x00" + bytes(range(64))
    out += b"\xff\xc0\x00\x0b\x08" + h.to_bytes(2, "big") + w.to_bytes(2, "big") + b"\x01\x01\x11\x00"
    out += b"\xff\xc4\x00\x13\x00" + bytes(16)
    for _ in range(scans):
        out += b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00"
        out += b"\x12\x34\xff\x00\x56\xff\xd0\x78\x9a"  # FF00 / RSTn 都应被正确处理
    out += b"\xff\xd9"
    return bytes(out)


class NativeVsPython(unittest.TestCase):
    def test_native_present_or_skip(self):
        print(f"\n[info] native C library loaded: {m.HAS_NATIVE}")

    def test_find_complete_frame(self):
        j = make_jpeg()
        data = b"junk--boundary\r\n" + j + b"\r\ntrailing"
        for fn in (m._py_find_jpeg, m.find_jpeg):
            st, s, e = fn(data)
            self.assertEqual(st, m.FOUND)
            self.assertEqual(data[s:e], j)

    def test_embedded_ffd9_not_truncating(self):
        j = make_jpeg(extra_ffd9_in_exif=True, scans=2)
        st, s, e = m.find_jpeg(j)
        self.assertEqual((st, s, e), (m.FOUND, 0, len(j)))

    def test_incomplete_needs_more_at_every_cut(self):
        j = make_jpeg(scans=2)
        for cut in range(0, len(j)):
            a = m._py_find_jpeg(j[:cut])
            b = m.find_jpeg(j[:cut])
            self.assertEqual(a[0], b[0], f"cut={cut}")
            self.assertEqual(a[0], m.NEED_MORE, f"cut={cut}")

    def test_invalid_resync(self):
        j = make_jpeg()
        bad = b"\xff\xd8\xff\x11\x22\x33" + j
        sp = m.FrameSplitter()
        frames = sp.feed(bad)
        self.assertEqual(frames, [j])

    def test_splitter_random_chunks(self):
        rnd = random.Random(7)
        jpgs = [make_jpeg(scans=rnd.randint(1, 3), size=(100 + i, 200 + i)) for i in range(20)]
        stream = b"".join(b"--B\r\nContent-Type: image/jpeg\r\n\r\n" + j + b"\r\n" for j in jpgs)
        sp = m.FrameSplitter()
        got, i = [], 0
        while i < len(stream):
            n = rnd.randint(1, 700)
            got += sp.feed(stream[i : i + n])
            i += n
        self.assertEqual(got, jpgs)

    def test_size_and_fingerprint(self):
        j = make_jpeg(size=(1170, 2532))
        self.assertEqual(m.jpeg_size(j), (1170, 2532))
        self.assertEqual(m._py_jpeg_size(j), (1170, 2532))
        self.assertIsNone(m.jpeg_size(b"not a jpeg"))
        self.assertEqual(m.fingerprint(j), m.fingerprint(bytes(j)))
        self.assertNotEqual(m.fingerprint(j), m.fingerprint(j + b"\x00"))

    def test_fuzz_never_crashes(self):
        rnd = random.Random(1)
        base = make_jpeg(scans=2)
        for _ in range(3000):
            b = bytearray(base)
            for _ in range(rnd.randint(1, 8)):
                b[rnd.randrange(len(b))] = rnd.randrange(256)
            data = bytes(b[: rnd.randint(0, len(b))])
            r1 = m.find_jpeg(data)
            r2 = m._py_find_jpeg(data)
            self.assertEqual(r1[0], r2[0])
            m.jpeg_size(data)


if __name__ == "__main__":
    unittest.main(verbosity=1)

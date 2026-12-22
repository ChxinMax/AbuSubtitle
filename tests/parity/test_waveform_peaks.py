# -*- coding: utf-8 -*-
"""波形峰值：瞬态包络与动态范围回归（禁止把音频抹成实心色带）。"""
import array
import os
import statistics
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


def _pcm(samples):
    return array.array("h", samples).tobytes()


class WaveformPeaksTest(unittest.TestCase):
    def test_silence_and_transient_dynamic_range(self):
        buckets, per = 40, 100
        samples = []
        for b in range(buckets):
            if b < 10:
                amp = 0
            elif b < 30:
                amp = 8000
            else:
                amp = 24000 if b % 4 == 0 else 4000
            samples.extend([amp] * per)
        peaks = server._pcm_peaks(_pcm(samples), buckets)
        self.assertEqual(len(peaks), buckets)
        self.assertLess(max(peaks[:10]), 0.01, "静音段应贴近中轴")
        self.assertGreater(max(peaks[30:]), 0.9, "瞬态尖峰应冲高")
        self.assertGreater(max(peaks) - statistics.median(peaks), 0.35,
                           "动态范围不足会把波形抹成实心色带")

    def test_compressed_audio_not_solid_block(self):
        buckets, per = 60, 100
        samples = []
        for b in range(buckets):
            amp = 32000 if b % 15 == 0 else int(16000 + (b % 5) * 800)
            samples.extend([amp] * per)
        peaks = server._pcm_peaks(_pcm(samples), buckets)
        self.assertLessEqual(max(peaks), 1.0)
        self.assertLess(statistics.median(peaks), 0.7, "压缩过的音频不得整体顶满")
        self.assertGreater(max(peaks) - statistics.median(peaks), 0.25)

    def test_empty_pcm_returns_empty(self):
        self.assertEqual(server._pcm_peaks(b"", 600), [])


if __name__ == "__main__":
    unittest.main()

# -*- coding: utf-8 -*-
r"""导出并发限流测试：验证信号量容量、排队状态、崩溃恢复对 queued 的处理。

运行：python tests/parity/test_concurrency.py
"""
import os
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


class ConcurrencyTest(unittest.TestCase):

    def test_semaphore_capacity(self):
        """信号量容量必须与配置一致，且不超过 2（防止多 ffmpeg 抢资源）。"""
        self.assertGreaterEqual(server.MAX_CONCURRENT_EXPORTS, 1)
        self.assertLessEqual(server.MAX_CONCURRENT_EXPORTS, 2)
        sem = server._export_sem
        # 连续 acquire MAX 次应立刻成功，第 MAX+1 次应阻塞
        for _ in range(server.MAX_CONCURRENT_EXPORTS):
            self.assertTrue(sem.acquire(blocking=False), "信号量容量小于配置值")
        try:
            self.assertFalse(sem.acquire(blocking=False), "信号量未限制并发")
        finally:
            for _ in range(server.MAX_CONCURRENT_EXPORTS):
                sem.release()

    def test_queue_position_logic(self):
        """排队位置计算：先入队 pos=1，后入队 pos=2。"""
        q = server._export_queue
        lock = server._export_queue_lock
        with lock:
            snapshot = list(q)
            q.clear()
        try:
            with lock:
                q.append("t1"); pos1 = len(q)
                q.append("t2"); pos2 = len(q)
            self.assertEqual(pos1, 1)
            self.assertEqual(pos2, 2)
            with lock:
                q.remove("t1")
            self.assertEqual(q, ["t2"])
        finally:
            with lock:
                q.clear()
                q.extend(snapshot)

    def test_queued_task_recovered_on_restart(self):
        """重启恢复：queued 任务必须标记为 interrupted，否则会永久卡死。"""
        backup = server.TASKS_DIR
        with tempfile.TemporaryDirectory() as d:
            server.TASKS_DIR = d
            try:
                import json
                tid = "task-queued-test"
                with open(os.path.join(d, tid + ".json"), "w", encoding="utf-8") as f:
                    json.dump({"id": tid, "status": "queued", "createdAt": 1}, f)
                server.task_recover()
                with open(os.path.join(d, tid + ".json"), "r", encoding="utf-8") as f:
                    t = json.load(f)
                self.assertEqual(t["status"], "interrupted")
            finally:
                server.TASKS_DIR = backup


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(ConcurrencyTest)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())

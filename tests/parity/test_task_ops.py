# -*- coding: utf-8 -*-
r"""任务可靠性回归：排队可取消、失败可重试、运行中不可取消。"""
import os
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


class TaskOpsTest(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.patches = [
            mock.patch.object(server, "TASKS_DIR", self.tmp.name),
            mock.patch.object(server, "_export_queue", []),
        ]
        for p in self.patches:
            p.start()
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def test_cancel_queued(self):
        tid = server.task_create("video_export", {"projectId": "p", "mode": "burn"})
        server._export_queue.append(tid)
        server.task_update(tid, status="queued")
        r = server.task_cancel(tid)
        self.assertTrue(r["ok"])
        self.assertEqual(server.task_get(tid)["status"], "cancelled")
        self.assertNotIn(tid, server._export_queue)

    def test_cancel_recomputes_queue_labels(self):
        ids = []
        for i in range(3):
            tid = server.task_create("video_export", {"projectId": "p", "mode": "burn"})
            server.task_update(tid, status="queued", label="排队中·第 %d 位" % (i + 1))
            server._export_queue.append(tid)
            ids.append(tid)
        r = server.task_cancel(ids[0])
        self.assertTrue(r["ok"])
        self.assertEqual(server.task_get(ids[1])["label"], "准备渲染 烧录 MP4")
        self.assertEqual(server.task_get(ids[2])["label"], "排队中·第 2 位")
        self.assertEqual(server._export_queue, ids[1:])

    def test_cancel_running_refused(self):
        tid = server.task_create("video_export", {})
        server.task_update(tid, status="running")
        r = server.task_cancel(tid)
        self.assertFalse(r["ok"])
        self.assertEqual(server.task_get(tid)["status"], "running")

    def test_retryable_states(self):
        tid = server.task_create("video_export", {"projectId": "p", "mode": "burn"})
        ok, _, _ = server.task_retryable(tid)
        self.assertFalse(ok)
        for status in ("error", "interrupted", "cancelled"):
            server.task_update(tid, status=status)
            ok, t, why = server.task_retryable(tid)
            self.assertTrue(ok, why)
            self.assertEqual(t["payload"]["projectId"], "p")

    def test_summary(self):
        for status in ("queued", "running", "done", "error"):
            tid = server.task_create("video_export", {})
            server.task_update(tid, status=status)
        s = server.task_summary()
        self.assertEqual(s["total"], 4)
        self.assertEqual(s["queued"], 1)
        self.assertEqual(s["error"], 1)


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(TaskOpsTest)
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())

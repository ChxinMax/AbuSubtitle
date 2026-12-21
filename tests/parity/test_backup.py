# -*- coding: utf-8 -*-
r"""数据备份恢复回归：工程误删可恢复、路径穿越被拒绝、恢复前自动前置备份。"""
import json
import os
import sys
import tempfile
import unittest
import zipfile
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


class BackupTest(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = self.tmp.name
        self.backup_dir = os.path.join(base, "backups")
        self.tmp_dir = os.path.join(base, "tmp")
        os.makedirs(self.backup_dir, exist_ok=True)
        os.makedirs(self.tmp_dir, exist_ok=True)
        self.dirs = {}
        for key in ("projects", "versions", "templates", "tasks", "live", "media", "exports"):
            d = os.path.join(base, "data", key)
            os.makedirs(d, exist_ok=True)
            self.dirs[key] = d
        self.patches = [
            mock.patch.object(server, "BACKUP_DIR", self.backup_dir),
            mock.patch.object(server, "TMP_DIR", self.tmp_dir),
            mock.patch.object(server, "DATA_DIRS", self.dirs),
        ]
        for p in self.patches:
            p.start()
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def test_create_list_restore(self):
        pp = os.path.join(self.dirs["projects"], "prj-test.json")
        with open(pp, "w", encoding="utf-8") as f:
            json.dump({"id": "prj-test", "name": "备份测试", "subtitles": []}, f)
        r = server.backup_create("projects")
        self.assertTrue(r["ok"])
        self.assertTrue(os.path.isfile(os.path.join(self.backup_dir, r["file"])))
        self.assertEqual(len(server.backup_list()), 1)
        os.remove(pp)
        self.assertFalse(os.path.isfile(pp))
        rr = server.backup_restore(r["file"], confirm=True)
        self.assertTrue(rr["ok"], rr)
        self.assertTrue(os.path.isfile(pp))
        self.assertGreaterEqual(rr["restored"], 1)
        self.assertTrue(rr["preBackup"])
        self.assertEqual(len(server.backup_list()), 2)  # 恢复前自动前置备份

    def test_restore_requires_confirm(self):
        r = server.backup_restore("nope.zip", confirm=False)
        self.assertFalse(r["ok"])
        self.assertIn("确认", r["error"])

    def test_path_traversal_rejected(self):
        evil = os.path.join(self.backup_dir, "evil.zip")
        with zipfile.ZipFile(evil, "w") as z:
            z.writestr("projects/../evil.txt", "bad")
        r = server.backup_restore("evil.zip", confirm=True)
        self.assertFalse(r["ok"])
        self.assertIn("非法路径", r["error"])


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(BackupTest)
    return 0 if unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())

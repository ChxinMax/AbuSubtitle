# -*- coding: utf-8 -*-
r"""工程数据 schema 迁移测试：保证老工程能升级、迁移幂等、用户数据零丢失。

运行：python tests/parity/test_migration.py
"""
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import server  # noqa: E402


class MigrationTest(unittest.TestCase):

    def test_old_project_upgrades(self):
        """老工程（无 schemaVersion）升级后补齐标记与顶层占位。"""
        old = {"id": "prj-x", "name": "老工程", "subtitles": [{"text": "测试"}]}
        migrated, changed = server.migrate_project(old)
        self.assertTrue(changed)
        self.assertEqual(migrated["schemaVersion"], server.SCHEMA_VERSION)
        self.assertIn("settings", migrated)
        self.assertIn("style", migrated)

    def test_user_data_preserved(self):
        """迁移不得删除或修改用户数据。"""
        old = {"id": "prj-y", "name": "不要动我", "subtitles": [{"text": "原文", "start": 1.0, "end": 2.0}],
               "style": {"fontSize": 72}}
        migrated, _ = server.migrate_project(old)
        self.assertEqual(migrated["name"], "不要动我")
        self.assertEqual(migrated["subtitles"][0]["text"], "原文")
        self.assertEqual(migrated["subtitles"][0]["start"], 1.0)
        self.assertEqual(migrated["style"]["fontSize"], 72)

    def test_idempotent(self):
        """对已迁移工程再跑一次，不应再报告变更（幂等）。"""
        once, _ = server.migrate_project({"id": "prj-z", "subtitles": []})
        twice, changed = server.migrate_project(once)
        self.assertFalse(changed, "迁移不幂等")
        self.assertEqual(twice, once)

    def test_real_projects_load(self):
        """现有真实工程都能被 load_project_file 正常读取且迁移后结构完整。"""
        for fn in os.listdir(server.PROJECTS_DIR):
            if not fn.endswith(".json"):
                continue
            pp = os.path.join(server.PROJECTS_DIR, fn)
            p = server.load_project_file(pp)
            self.assertIn("schemaVersion", p, fn)
            self.assertIn("subtitles", p, fn)


def main():
    suite = unittest.TestLoader().loadTestsFromTestCase(MigrationTest)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())

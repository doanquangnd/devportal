# -*- coding: utf-8 -*-
"""Test nhật ký gọi agent (AGLOG-01): mỗi lệnh qua CLI để lại một dòng trong STATE_DIR/calls.

CallLog: ghi và đọc lại bằng `calls`, quyền file. Chạy vpsctl thật như tiến trình riêng (hàm _cli của test_agent).
"""
import os
import shutil
import stat
import tempfile
import unittest

from test_agent import _cli


class CallLog(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-calls-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.calls_dir = os.path.join(self.tmp, "st", "calls")

    def test_ping_is_recorded_and_read_back(self):
        _cli(self.tmp, "ping")
        res = _cli(self.tmp, "calls")
        self.assertTrue(res["ok"], res)
        rec = res["calls"][0]
        self.assertEqual(rec["cmd"], "ping")
        self.assertEqual(rec["res"], "ok")
        self.assertIsInstance(rec["ms"], int)
        self.assertGreaterEqual(rec["ms"], 0)
        self.assertTrue(rec["u"])

    def test_files_are_root_only(self):
        _cli(self.tmp, "ping")
        self.assertEqual(stat.S_IMODE(os.stat(self.calls_dir).st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(self.calls_dir, "calls.jsonl")).st_mode), 0o600)

    def test_version_reports_features(self):
        res = _cli(self.tmp, "version")
        self.assertEqual(res["version"], "0.10.0")
        self.assertIn("calls", res["features"])
        self.assertIn("commands", res["features"])


if __name__ == "__main__":
    unittest.main()

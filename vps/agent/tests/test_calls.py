# -*- coding: utf-8 -*-
"""Test nhật ký gọi agent (AGLOG-01): mỗi lệnh qua CLI để lại một dòng trong STATE_DIR/calls.

CallLog: ghi và đọc lại bằng `calls`, quyền file. Chạy vpsctl thật như tiến trình riêng (hàm _cli của test_agent).
"""
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest

from test_agent import _cli
from vpsctl_harness import AGENT, load_vpsctl


def _cli_stdin(tmp, stdin, *argv):
    """Như _cli nhưng cho stdin; trả (kết quả JSON, mã thoát)."""
    env = dict(os.environ)
    env.update({"VPSCTL_STATE": os.path.join(tmp, "st"), "VPSCTL_APPS_ROOT": os.path.join(tmp, "srv"),
                "VPSCTL_BACKUP_ROOT": os.path.join(tmp, "bak"), "PYTHONDONTWRITEBYTECODE": "1"})
    p = subprocess.run([sys.executable, AGENT] + list(argv), env=env, input=stdin, capture_output=True,
                       text=True, timeout=60)
    return json.loads(p.stdout.strip().splitlines()[-1]), p.returncode


def _lines(path):
    with open(path, encoding="utf-8") as fh:
        return [json.loads(ln) for ln in fh if ln.strip()]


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


class Refusals(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-calls-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.calls_dir = os.path.join(self.tmp, "st", "calls")

    def last_refused(self):
        return _cli(self.tmp, "calls", "5", "refused")["calls"]

    def test_unknown_command_is_refused_with_same_text(self):
        res = _cli(self.tmp, "nope")
        self.assertFalse(res["ok"])
        self.assertEqual(res["error"], "lệnh không hợp lệ")
        self.assertTrue(res["refused"])
        rec = self.last_refused()[0]
        self.assertEqual((rec["cmd"], rec["res"], rec["why"]), ("nope", "refused", "lệnh không hợp lệ"))

    def test_usage_error_is_refused(self):
        res = _cli(self.tmp, "svc")
        self.assertTrue(res["refused"])
        self.assertTrue(res["error"].startswith("dùng: svc"))
        rec = self.last_refused()[0]
        self.assertEqual(rec["res"], "refused")
        self.assertTrue(rec["why"].startswith("dùng: svc"))

    def test_regex_rejection_is_refused(self):
        self.assertTrue(_cli(self.tmp, "logs", "file", "nope")["refused"])

    def test_job_kind_and_params_are_refused(self):
        self.assertTrue(_cli(self.tmp, "job-start", "nope")["refused"])
        res = _cli(self.tmp, "job-start", "php-ext")
        self.assertFalse(res["ok"])
        self.assertTrue(res["refused"], res)

    def test_runtime_failure_is_error_not_refused(self):
        res = _cli(self.tmp, "app-get", "ghost")
        self.assertFalse(res["ok"])
        self.assertNotIn("refused", res)
        rec = self.last_refused()[0]
        self.assertEqual((rec["cmd"], rec["res"]), ("app-get", "error"))

    def test_calls_usage_is_refused(self):
        for argv in (("calls", "0"), ("calls", "201"), ("calls", "5", "x")):
            self.assertTrue(_cli(self.tmp, *argv)["refused"], argv)

    def test_polling_and_calls_are_not_recorded(self):
        _cli(self.tmp, "job-status", "x")
        _cli(self.tmp, "calls")
        self.assertFalse(os.path.exists(os.path.join(self.calls_dir, "calls.jsonl")))

    def test_stdin_secret_never_reaches_log(self):
        body = '{"telegram_token":"123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123"}'
        _cli_stdin(self.tmp, body, "alert-config")
        files = [os.path.join(self.calls_dir, n) for n in ("calls.jsonl", "refused.jsonl")]
        self.assertTrue(os.path.exists(files[0]))
        for f in files:
            if os.path.exists(f):
                with open(f, encoding="utf-8") as fh:
                    self.assertNotIn("ABCDEFGHIJ", fh.read())

    def test_unwritable_calls_dir_does_not_change_result(self):
        os.makedirs(os.path.join(self.tmp, "st"))
        with open(self.calls_dir, "w") as fh:   # CALLS_DIR là file thường nên không ghi được
            fh.write("x")
        res, code = _cli_stdin(self.tmp, "", "ping")
        self.assertTrue(res["ok"], res)
        self.assertEqual(code, 0)

    def test_system_exit_and_exception_are_recorded_and_reraised(self):
        m = load_vpsctl(self.tmp)

        def exit0(args):
            raise SystemExit(0)

        def boom(args):
            raise RuntimeError("hỏng")

        m.COMMANDS["ping"] = (exit0, "x")
        with self.assertRaises(SystemExit):
            m.run_cli(["ping"])
        self.assertEqual(_lines(m.CALLS_LOG)[-1]["res"], "ok")
        m.COMMANDS["ping"] = (boom, "x")
        with self.assertRaises(RuntimeError):
            m.run_cli(["ping"])
        self.assertEqual(_lines(m.CALLS_LOG)[-1]["res"], "error")


class Rotation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-calls-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)

    def test_truncation_and_masking(self):
        m = self.m
        m.record_call("ping", ["x" * 500] + ["a"] * 11, "ok", "y" * 1000, 3)
        m.record_call("ping", ["a\x1b[31mb", "@dc.abcdef"], "ok", None, 1)
        recs = _lines(m.CALLS_LOG)
        self.assertEqual(len(recs[0]["args"]), 8)
        self.assertEqual(len(recs[0]["args"][0]), 80)
        self.assertEqual(len(recs[0]["why"]), 200)
        self.assertEqual(recs[1]["args"], ["a[31mb", "@dc.***"])
        self.assertIsNone(recs[1]["why"])

    def test_calls_log_is_trimmed(self):
        m = self.m
        m.CALLS_MAX_BYTES, m.CALLS_KEEP = 2000, 10
        for i in range(200):
            m.record_call("ping", [str(i)], "ok", None, 1)
        recs = _lines(m.CALLS_LOG)
        self.assertLessEqual(len(recs), 10 + 15)
        self.assertEqual(recs[-1]["args"], ["199"])
        self.assertEqual(stat.S_IMODE(os.stat(m.CALLS_LOG).st_mode), 0o600)
        self.assertFalse([n for n in os.listdir(m.CALLS_DIR) if ".tmp." in n])

    def test_refused_log_is_trimmed_and_keeps_only_bad_calls(self):
        m = self.m
        m.REFUSED_MAX_BYTES, m.REFUSED_KEEP = 2000, 5
        for i in range(100):
            m.record_call("svc", [str(i)], "refused" if i % 2 else "ok", "dùng: svc", 1)
        recs = _lines(m.REFUSED_LOG)
        self.assertLessEqual(len(recs), 5 + 15)
        self.assertTrue(all(r["res"] == "refused" for r in recs))
        self.assertEqual(recs[-1]["args"], ["99"])
        self.assertEqual(stat.S_IMODE(os.stat(m.REFUSED_LOG).st_mode), 0o600)


class Allowlist(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-calls-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)

    def test_every_command_is_in_exactly_one_group(self):
        m = self.m
        grouped = [n for names in m.COMMAND_GROUPS.values() for n in names]
        self.assertEqual(len(grouped), len(set(grouped)), "tên lệnh lặp giữa các nhóm")
        self.assertEqual(set(grouped), set(m.COMMANDS) - {"_run", "collect"})

    def test_commands_listing(self):
        res = _cli(self.tmp, "commands")
        m = self.m
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["count"], len(m.COMMANDS) - 2)
        self.assertEqual(len(res["commands"]), res["count"])
        for c in res["commands"]:
            self.assertIn(c["group"], ("read", "service", "app", "job"))
            self.assertTrue(c["desc"])
            self.assertNotIn(c["name"], ("_run", "collect"))
        self.assertEqual([j["name"] for j in res["jobs"]], sorted(m.JOB_KINDS))
        self.assertEqual(res["jobs_count"], len(m.JOB_KINDS))
        for j in res["jobs"]:
            self.assertTrue(j["title"])
            self.assertNotRegex(j["title"], r"\{\d+\}")
        titles = {j["name"]: j["title"] for j in res["jobs"]}
        self.assertEqual(titles["php-install"], "Cài PHP-FPM …")


if __name__ == "__main__":
    unittest.main()

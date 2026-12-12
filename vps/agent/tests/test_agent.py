# -*- coding: utf-8 -*-
"""Test hành vi của vpsctl (không phải golden): bộ nạp spec, nâng schema, từ chối spec mới hơn, caps.

Chạy cùng harness của test_golden: vpsctl được nạp như module, mọi đường dẫn trỏ vào thư mục tạm.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from vpsctl_harness import AGENT, MAILCHECKER_LIKE, load_vpsctl, spec_copy, write_spec


def _bytes(path):
    with open(path, "rb") as f:
        return f.read()


def _cli(tmp, *argv):
    """Chạy vpsctl thật như tiến trình riêng, state/apps trỏ vào thư mục tạm."""
    env = dict(os.environ)
    env.update({"VPSCTL_STATE": os.path.join(tmp, "st"), "VPSCTL_APPS_ROOT": os.path.join(tmp, "srv"),
                "VPSCTL_BACKUP_ROOT": os.path.join(tmp, "bak"), "PYTHONDONTWRITEBYTECODE": "1"})
    p = subprocess.run([sys.executable, AGENT] + list(argv), env=env, capture_output=True, text=True, timeout=60)
    return json.loads(p.stdout.strip().splitlines()[-1])


class SpecLoader(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-agent-")
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.m = load_vpsctl(self.tmp)

    # ---- tracer: v1 spec đi hết đường CLI

    def test_cli_app_get_upgrades_v1_in_memory(self):
        m = self.m
        write_spec(m, spec_copy())
        path = os.path.join(m.APPS_DIR, "demo.json")
        os.utime(path, (1000000000, 1000000000))
        before = os.stat(path).st_mtime_ns
        res = _cli(self.tmp, "app-get", "demo")
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["spec"]["schema"], 2)
        self.assertEqual(res["spec"]["runtime"], "python")
        self.assertEqual(os.stat(path).st_mtime_ns, before, "đọc không được ghi lại file")
        with open(path) as f:
            self.assertNotIn("schema", json.load(f))

    def test_cli_version_reports_caps(self):
        res = _cli(self.tmp, "version")
        self.assertEqual(res["version"], "0.9.0")
        self.assertEqual(res["schema"], 2)
        self.assertEqual(res["types"], ["static", "python"])
        self.assertEqual(res["drivers"], ["static", "python"])

    def test_status_carries_caps(self):
        # cmd_status đọc /proc và chạy lệnh hệ thống nên không gọi thật: kiểm agent_caps và mã nguồn cmd_status
        caps = self.m.agent_caps()
        self.assertEqual(set(caps), {"version", "schema", "types", "drivers"})
        with open(AGENT, encoding="utf-8") as fh:
            src = fh.read()
        status_src = src[src.index("def cmd_status"):src.index("# ---------------------------------------------------------------- inventory")]
        for key in ('"schema"', '"types"', '"drivers"', '"version"'):
            self.assertIn(key, status_src)

    # ---- spec_upgrade / load_spec

    def test_upgrade_v1_adds_schema_and_runtime(self):
        m = self.m
        v1 = spec_copy()
        up = m.spec_upgrade(v1)
        self.assertEqual(up["schema"], 2)
        self.assertEqual(up["runtime"], "python")
        self.assertNotIn("schema", v1, "spec_upgrade phải thuần, không sửa input")
        static = m.spec_upgrade(spec_copy(python=None))
        self.assertEqual(static["runtime"], "static")

    def test_schema_boundary(self):
        m = self.m
        self.assertEqual(m.spec_upgrade(spec_copy(schema=2))["schema"], 2)
        self.assertEqual(m.spec_upgrade(spec_copy(schema=1))["schema"], 2)
        with self.assertRaises(m.Fail) as cx:
            m.spec_upgrade(spec_copy(schema=3))
        self.assertIn("schema 3", str(cx.exception))
        self.assertIn("install-remote.sh", str(cx.exception))
        for bad in ("2", 0, -1, 1.5, True, None):
            with self.assertRaises(m.Fail, msg=repr(bad)):
                m.spec_upgrade(spec_copy(schema=bad))

    def test_upgrade_idempotent(self):
        m = self.m
        once = m.spec_upgrade(spec_copy())
        self.assertEqual(m.spec_upgrade(once), once)

    def test_runtime_recomputed_not_trusted(self):
        m = self.m
        self.assertEqual(m.spec_upgrade(spec_copy(schema=2, runtime="node"))["runtime"], "python")

    def test_missing_spec_and_bad_name(self):
        m = self.m
        with self.assertRaises(m.Fail) as cx:
            m.load_spec("ghost")
        self.assertEqual(str(cx.exception), "không có app ghost")
        with self.assertRaises(m.Fail):
            m.load_spec("../etc/passwd")

    def test_corrupt_json_is_fail(self):
        m = self.m
        os.makedirs(m.APPS_DIR, exist_ok=True)
        with open(os.path.join(m.APPS_DIR, "bad.json"), "w") as f:
            f.write("{không phải json")
        with self.assertRaises(m.Fail) as cx:
            m.load_spec("bad", strict=False)
        self.assertIn("hỏng", str(cx.exception))

    def test_strict_refuses_newer_tolerant_returns_raw(self):
        m = self.m
        write_spec(m, spec_copy(schema=3, extra_new_key=1))
        with self.assertRaises(m.Fail):
            m.load_spec("demo")
        raw = m.load_spec("demo", strict=False)
        self.assertEqual(raw["schema"], 3)
        self.assertEqual(raw["extra_new_key"], 1)

    def test_load_does_not_touch_file(self):
        m = self.m
        write_spec(m, spec_copy())
        path = os.path.join(m.APPS_DIR, "demo.json")
        os.utime(path, (1000000000, 1000000000))
        before = (os.stat(path).st_mtime_ns, _bytes(path))
        m.load_spec("demo")
        m.app_spec("demo")
        self.assertEqual((os.stat(path).st_mtime_ns, _bytes(path)), before)


if __name__ == "__main__":
    unittest.main()

# -*- coding: utf-8 -*-
"""Test công tắc luật cảnh báo (MON-02, D-02) và hai trường nhỏ cho màn hình: giờ kết thúc job, ngày SSL của app.

RuleDefaults: mặc định (disk 85, tám luật bật), gộp sâu khi đọc cấu hình. RuleConfig: alert-config cập nhật từng phần
và kiểm tra đầu vào. RuleFilter: run_alerts lọc luật đã tắt mà vẫn để alert_conditions cập nhật trạng thái.
JobsEnd: `jobs` có end. AppSsl: app_summary có ssl_days.
"""
import copy
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

from test_agent import _cli
from vpsctl_harness import load_vpsctl, spec_copy, write_spec

RULES = ("site", "ram", "disk", "svc", "ssl", "job", "swap", "cpu")


def _save_cfg(m, d):
    os.makedirs(m.STATE_DIR, exist_ok=True)
    with open(m.ALERT_CFG, "w") as f:
        json.dump(d, f)


class _Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-rules-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)


class RuleDefaults(_Base):
    def test_defaults_without_file(self):
        c = self.m.alert_cfg()
        self.assertEqual(c["disk_pct"], 85)
        self.assertEqual(sorted(c["rules"]), sorted(RULES))
        self.assertTrue(all(c["rules"].values()))

    def test_saved_values_win_and_rules_merge_deeply(self):
        _save_cfg(self.m, {"rules": {"ram": False}, "disk_pct": 90})
        c = self.m.alert_cfg()
        self.assertFalse(c["rules"]["ram"])
        self.assertTrue(all(v for k, v in c["rules"].items() if k != "ram"))
        self.assertEqual(c["disk_pct"], 90)

    def test_saved_file_without_rules_keeps_all_on(self):
        _save_cfg(self.m, {"disk_pct": 90})
        self.assertTrue(all(self.m.alert_cfg()["rules"].values()))

    def test_defaults_not_mutated(self):
        before = copy.deepcopy(self.m.ALERT_DEFAULTS)
        _save_cfg(self.m, {"rules": {"ram": False}})
        c = self.m.alert_cfg()
        c["rules"]["cpu"] = False
        self.m.alert_cfg()["rules"]["swap"] = False
        self.assertEqual(self.m.ALERT_DEFAULTS, before)
        self.assertTrue(self.m.alert_cfg()["rules"]["cpu"])

    def test_rule_of(self):
        r = self.m.rule_of
        for k in ("ram", "swap", "disk", "cpu"):
            self.assertEqual(r(k), k)
        self.assertEqual(r("svc:nginx.service"), "svc")
        self.assertEqual(r("proc:demo"), "svc")
        self.assertEqual(r("app:demo"), "site")
        self.assertEqual(r("ssl:demo.example.com"), "ssl")
        self.assertEqual(r("job:20260101-abc"), "job")

    def test_cli_version_features_include_alert_rules(self):
        self.assertIn("alert-rules", _cli(self.tmp, "version")["features"])


class RuleConfig(_Base):
    def _put(self, payload):
        old = sys.stdin
        sys.stdin = io.StringIO(json.dumps(payload))
        try:
            return self.m.cmd_alert_config([])
        finally:
            sys.stdin = old

    def test_partial_update_changes_only_that_rule(self):
        self._put({"rules": {"ram": False}})
        c = self.m.alert_cfg()
        self.assertFalse(c["rules"]["ram"])
        self.assertTrue(all(v for k, v in c["rules"].items() if k != "ram"))
        self._put({"rules": {"cpu": False}})   # lần sau không làm mất lần trước
        c = self.m.alert_cfg()
        self.assertFalse(c["rules"]["ram"])
        self.assertFalse(c["rules"]["cpu"])
        self.assertTrue(c["rules"]["site"])

    def test_invalid_payloads_fail_and_save_nothing(self):
        for bad in ({"rules": {"nope": True}}, {"rules": {"ram": "no"}}, {"rules": []}, {"rules": {"ram": 1}},
                    {"rules": {"ram": False, "nope": True}}):
            with self.assertRaises(self.m.Fail, msg=bad):
                self._put(bad)
            self.assertFalse(os.path.exists(self.m.ALERT_CFG), bad)

    def test_unknown_key_is_named(self):
        with self.assertRaises(self.m.Fail) as cm:
            self._put({"rules": {"nope": True}})
        self.assertIn("nope", str(cm.exception))

    def test_saved_file_is_private(self):
        self._put({"rules": {"ram": False}})
        self.assertEqual(os.stat(self.m.ALERT_CFG).st_mode & 0o777, 0o600)

    def test_cmd_alerts_returns_rules(self):
        self._put({"rules": {"ram": False}})
        res = self.m.cmd_alerts([])
        self.assertFalse(res["config"]["rules"]["ram"])
        self.assertTrue(res["config"]["rules"]["site"])


class RuleFilter(_Base):
    def _sample(self, t, avail=50):
        # mem_avail 50/1000 = 5% < ram_avail_pct 10 → ram lỗi
        return {"t": t, "mem_total": 1000, "mem_avail": avail, "mem_used": 1000 - avail, "swap_total": 0,
                "swap": 0, "svc": {}, "app": {}}

    def setUp(self):
        super().setUp()
        self.m.cert_days = lambda d: None
        self.m.all_specs = lambda: []
        self.m.tg_send = lambda cfg, text: (True, "")

    def _log(self):
        if not os.path.exists(self.m.ALERT_LOG):
            return []
        with open(self.m.ALERT_LOG) as f:
            return [json.loads(l) for l in f if l.strip()]

    def test_rule_on_fires(self):
        st = {}
        for k in range(5):
            self.m.run_alerts(self._sample(1000 + k * 60), st)
        self.assertEqual([e["key"] for e in self._log() if e["kind"] == "fire"], ["ram"])
        self.assertTrue(st["alerts"]["ram"]["on"])

    def test_rule_off_neither_fires_nor_keeps_active(self):
        st = {}
        for k in range(5):
            self.m.run_alerts(self._sample(1000 + k * 60), st)
        self.assertIn("ram", st["alerts"])
        _save_cfg(self.m, {"rules": {"ram": False}})
        n = len(self._log())
        self.m.run_alerts(self._sample(2000), st)
        self.assertNotIn("ram", st["alerts"])
        self.assertEqual(len(self._log()), n)   # không có tin "Đã ổn"

    def test_rule_off_from_start_never_fires(self):
        _save_cfg(self.m, {"rules": {"ram": False}})
        st = {}
        for k in range(8):
            self.m.run_alerts(self._sample(1000 + k * 60), st)
        self.assertEqual(self._log(), [])
        self.assertNotIn("ram", st.get("alerts", {}))

    def test_job_rule_off_still_records_jobs_seen(self):
        jobs = self.m.JOBS_DIR
        os.makedirs(jobs, exist_ok=True)
        st = {"jobs_seen": []}   # đã có mốc đầu: job lỗi mới sẽ báo
        _save_cfg(self.m, {"rules": {"job": False}})
        with open(jobs + "/20260101-000001-aaaa.exit", "w") as f:
            f.write("1")
        self.m.run_alerts(self._sample(3000, avail=900), st)
        self.assertEqual(self._log(), [])
        self.assertIn("20260101-000001-aaaa", st["jobs_seen"])
        _save_cfg(self.m, {"rules": {"job": True}})   # bật lại: job cũ không được báo bù
        self.m.run_alerts(self._sample(3060, avail=900), st)
        self.assertEqual(self._log(), [])
        self.assertNotIn("job:20260101-000001-aaaa", st.get("alerts", {}))


class JobsEnd(_Base):
    def test_end_is_exit_file_mtime_and_running_is_none(self):
        jobs = self.m.JOBS_DIR
        os.makedirs(jobs, exist_ok=True)
        for jid in ("20260101-000001-aaaa", "20260101-000002-bbbb"):
            with open(jobs + "/" + jid + ".json", "w") as f:
                json.dump({"id": jid, "title": jid}, f)
        ex = jobs + "/20260101-000001-aaaa.exit"
        with open(ex, "w") as f:
            f.write("0")
        os.utime(ex, (1760000000, 1760000123))
        res = {j["id"]: j for j in self.m.cmd_jobs([])["jobs"]}
        self.assertEqual(res["20260101-000001-aaaa"]["end"], 1760000123)
        self.assertIsInstance(res["20260101-000001-aaaa"]["end"], int)
        self.assertIsNone(res["20260101-000002-bbbb"]["end"])


class AppSsl(_Base):
    def _summary(self, ssl, days):
        write_spec(self.m, spec_copy(), {"active": None})
        self.m.has_cert = lambda domain: ssl
        self.m.cert_days = lambda domain: days
        return self.m.app_summary(self.m.load_spec("demo", strict=False))

    def test_with_certificate(self):
        self.assertEqual(self._summary(True, 12)["ssl_days"], 12)

    def test_without_certificate(self):
        self.assertIsNone(self._summary(False, 12)["ssl_days"])


if __name__ == "__main__":
    unittest.main()

# -*- coding: utf-8 -*-
"""Test số liệu 1 giờ của bộ thu (MON-01, D-03): histogram độ trễ, chuỗi ram.*, apps_1h với p95 thật, restart 24 giờ.

Histogram: access_delta và hist_p95. MetricsSeries: cmd_metrics trên mẫu ghi sẵn vào MON_DIR.
Restarts24h: restarts_24h đếm bước tăng của NRestarts, xử lý đặt lại bộ đếm.
"""
import json
import os
import shutil
import tempfile
import time
import unittest

from test_agent import _cli
from vpsctl_harness import load_vpsctl

NOW = int(time.time())
T0 = NOW // 60 * 60


class FrozenClock:
    """Thay module `time` của vpsctl: time() đứng yên ở T0 + 30 giây, mọi hàm khác (strftime, gmtime...) dùng của thật.
    Mẫu trong test nằm ở T0 - k*60, nên nếu cmd_metrics đọc đồng hồ thật thì đồng hồ bị lùi (WSL / NTP chỉnh giờ) hoặc
    sang phút mới giữa lúc nạp test và lúc chạy sẽ làm rơi mẫu ở mép cửa sổ ("90 != 100"): test phải không phụ thuộc đồng hồ máy."""

    def time(self):
        return T0 + 30

    def __getattr__(self, name):
        return getattr(time, name)


def _log_line(code, rt):
    return '1.2.3.4 - - [01/Jan/2026:00:00:00 +0000] "GET / HTTP/1.1" %s 10 "-" "ua" rt=%s\n' % (code, rt)


def _write_samples(m, samples):
    os.makedirs(m.MON_DIR, exist_ok=True)
    by_day = {}
    for s in samples:
        by_day.setdefault(time.strftime("%Y-%m-%d", time.gmtime(s["t"])), []).append(s)
    for day, lst in by_day.items():
        with open(m.MON_DIR + "/" + day + ".jsonl", "w") as f:
            for s in sorted(lst, key=lambda x: x["t"]):
                f.write(json.dumps(s) + "\n")


class Histogram(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-hist-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)

    def test_access_delta_buckets(self):
        path = os.path.join(self.tmp, "access.log")
        with open(path, "w") as f:
            f.write("")
        pos = self.m.access_delta(path, None)[1]   # lần đầu chỉ lấy mốc
        with open(path, "a") as f:
            for rt in ("0.005", "0.030", "0.120", "5.0"):
                f.write(_log_line(200, rt))
        st, _ = self.m.access_delta(path, pos)
        self.assertEqual(st["hist"], [1, 0, 1, 0, 1, 0, 0, 0, 0, 1])
        self.assertEqual(st["req"], 4)

    def test_edge_belongs_to_lower_bucket(self):
        self.assertEqual(self.m.hist_bucket(10), 0)
        self.assertEqual(self.m.hist_bucket(10.5), 1)
        self.assertEqual(self.m.hist_bucket(3200), 8)
        self.assertEqual(self.m.hist_bucket(3201), 9)

    def test_p95(self):
        m = self.m
        self.assertIsNone(m.hist_p95([0] * 10))
        self.assertEqual(m.hist_p95([100] + [0] * 9), 10)
        self.assertEqual(m.hist_p95([94, 0, 0, 0, 6, 0, 0, 0, 0, 0]), 200)
        self.assertEqual(m.hist_p95([0] * 9 + [50]), 3200)


class MetricsSeries(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-met-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)
        self.m.time = FrozenClock()   # cmd_metrics gọi time.time() trên module vpsctl

    def _sample(self, k, **extra):
        s = {"t": T0 - k * 60, "load": 0.1, "mem_used": 100, "mem_cache": 10, "mem_total": 1000, "mem_avail": 900,
             "svc": {}, "app": {}}
        s.update(extra)
        return s

    def test_ram_series_and_apps_1h(self):
        comp = {"sys": 100, "mysql": 300, "nginx": 50, "php": 70, "other": 20, "cache": 500, "apps": {"demo": 200}}
        samples = []
        for k in range(0, 10):
            h = [0] * 10
            h[0] = 94 if k == 0 else 0
            h[4] = 6 if k == 0 else 0
            app = {"mem": 1, "req": 10, "s5": 1, "hc": 200 if k else 502, "hms": 30 + k, "state": "active"}
            if k == 0:
                app["rh"] = h
            samples.append(self._sample(k, comp=comp, app={"demo": app}))
        _write_samples(self.m, samples)
        res = self.m.cmd_metrics(["1h"])
        sr = res["series"]
        for name, v in (("ram.system", 100), ("ram.mysql", 300), ("ram.nginx", 50), ("ram.phpfpm", 70),
                        ("ram.other", 20), ("ram.cache", 500), ("ram.app.demo", 200)):
            self.assertIn(name, sr)
            self.assertIn(v, sr[name])
        a = res["apps_1h"]["demo"]
        self.assertEqual(a["req"], 100)
        self.assertEqual(a["s5"], 10)
        self.assertEqual(a["p95"], 200)
        self.assertFalse(a["p95_over"])
        self.assertEqual((a["hc"], a["hms"], a["state"]), (502, 30, "active"))   # mẫu mới nhất (k=0)
        self.assertEqual(len(res["ts"]), 61)

    def test_old_samples_without_comp_or_rh(self):
        _write_samples(self.m, [self._sample(k, app={"demo": {"mem": 1, "req": 5, "hc": 200}}) for k in range(3)])
        res = self.m.cmd_metrics(["1h"])
        self.assertNotIn("ram.system", res["series"])
        self.assertIsNone(res["apps_1h"]["demo"]["p95"])
        self.assertEqual(res["apps_1h"]["demo"]["req"], 15)
        self.assertIsNone(res["apps_1h"]["demo"]["s5"])

    def test_overflow_is_flagged(self):
        _write_samples(self.m, [self._sample(0, app={"demo": {"req": 3, "rh": [0] * 9 + [3]}})])
        a = self.m.cmd_metrics(["1h"])["apps_1h"]["demo"]
        self.assertEqual(a["p95"], 3200)
        self.assertTrue(a["p95_over"])

    def test_hour_window_excludes_older_samples(self):
        _write_samples(self.m, [self._sample(0, app={"demo": {"req": 1}}), self._sample(90, app={"demo": {"req": 1000}})])
        self.assertEqual(self.m.cmd_metrics(["6h"])["apps_1h"]["demo"]["req"], 1)

    def test_every_range_has_new_keys_and_no_samples_is_fine(self):
        for rng in ("1h", "6h", "24h", "7d"):
            res = self.m.cmd_metrics([rng])
            self.assertEqual(res["apps_1h"], {})
            self.assertEqual(res["svc_restarts_24h"], {})
        self.assertEqual(len(self.m.cmd_metrics(["1h"])["ts"]), 61)

    def test_cli_version_features_include_app_1h(self):
        self.assertIn("app-1h", _cli(self.tmp, "version")["features"])


class CollectSample(unittest.TestCase):
    """collect_sample: khóa comp từ cgroup và rh của app, không thêm lần gọi systemctl nào."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-col-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = m = load_vpsctl(self.tmp)
        m.CGROUP_ROOT = os.path.join(self.tmp, "cg")
        for cg, text in (("/system.slice/nginx.service", "anon 1000\n"), ("/app-demo.slice", "anon 4000\nkernel 96\n")):
            os.makedirs(m.CGROUP_ROOT + cg)
            with open(m.CGROUP_ROOT + cg + "/memory.stat", "w") as f:
                f.write(text)
        m.unit_names = lambda: ["nginx.service"]
        m.all_specs = lambda: [{"name": "demo", "domain": "demo.example.com", "python": None}]
        m.app_state = lambda n: {"active": "r1"}
        m.health = lambda spec: (200, 12)
        m.cpu_times = lambda: (100, 50, 0, 0)
        m.net_bytes = lambda: {"rx": 0, "tx": 0}
        m.disks = lambda: []
        m.meminfo = lambda: {"total": 100000, "available": 60000, "used": 40000, "cached": 20000, "swap_total": 0, "swap_used": 0}
        m.access_delta = lambda path, pos: ({"req": 3, "s4": 0, "s5": 0, "rt_sum": 0.3, "rt_n": 3, "rt_max": 0.2,
                                             "hist": [0, 0, 0, 3, 0, 0, 0, 0, 0, 0]}, [1, 99])
        self.calls = []

        def fake_run(argv, timeout=20, check=False, merge=False):
            self.calls.append(list(argv))
            blocks = ["Id=nginx.service\nControlGroup=/system.slice/nginx.service\nMemoryCurrent=2048\nActiveState=active",
                      "Id=app-demo.slice\nControlGroup=/app-demo.slice\nMemoryCurrent=9999\nActiveState=active"]
            return 0, "\n\n".join(blocks) + "\n"

        m.run = fake_run

    def test_sample_has_comp_and_rh(self):
        s, raw = self.m.collect_sample({"logpos": {"demo": [1, 50]}})
        self.assertEqual(s["comp"]["nginx"], 1000)
        self.assertEqual(s["comp"]["apps"], {"demo": 4096})
        self.assertEqual(s["comp"]["sys"], 40000 - 1000 - 4096)
        self.assertEqual(s["comp"]["cache"], 20000)
        self.assertEqual(s["app"]["demo"]["rh"], [0, 0, 0, 3, 0, 0, 0, 0, 0, 0])
        self.assertEqual(len([c for c in self.calls if c[:2] == ["systemctl", "show"]]), 1)

    def test_no_rh_when_no_timed_requests(self):
        self.m.access_delta = lambda path, pos: ({"req": 0, "s4": 0, "s5": 0, "rt_sum": 0.0, "rt_n": 0, "rt_max": 0.0,
                                                  "hist": [0] * 10}, [1, 99])
        s, _ = self.m.collect_sample({"logpos": {"demo": [1, 50]}})
        self.assertNotIn("rh", s["app"]["demo"])


class Restarts24h(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-rst-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)

    def _svc(self, t, n, unit="nginx.service"):
        return {"t": t, "svc": {unit: {"restarts": n}}}

    def test_deltas_and_reset(self):
        ts = [NOW - 3600 * h for h in (20, 15, 10, 5, 1)]
        _write_samples(self.m, [self._svc(t, n) for t, n in zip(ts, (2, 2, 3, 0, 1))])
        self.assertEqual(self.m.restarts_24h(NOW), {"nginx.service": 2})

    def test_samples_older_than_24h_are_ignored(self):
        _write_samples(self.m, [self._svc(NOW - 30 * 3600, 0), self._svc(NOW - 2 * 3600, 5), self._svc(NOW - 3600, 6)])
        self.assertEqual(self.m.restarts_24h(NOW), {"nginx.service": 1})

    def test_missing_restarts_tolerated(self):
        _write_samples(self.m, [{"t": NOW - 7200, "svc": {"nginx.service": {"mem": 1}}}, {"t": NOW - 3600}])
        self.assertEqual(self.m.restarts_24h(NOW), {})

    def test_metrics_reports_it_for_every_range(self):
        _write_samples(self.m, [self._svc(NOW - 7200, 1), self._svc(NOW - 3600, 3)])
        for rng in ("1h", "6h", "24h", "7d"):
            self.assertEqual(self.m.cmd_metrics([rng])["svc_restarts_24h"], {"nginx.service": 2})


if __name__ == "__main__":
    unittest.main()

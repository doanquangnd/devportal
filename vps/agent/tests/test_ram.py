# -*- coding: utf-8 -*-
"""Test RAM theo thành phần (MON-01): ram_components thuần, đọc memory.stat của cgroup v2, status.ram.

RamComponents: phép tính thuần. CgroupRead: cg_mem/ram_groups trên cây cgroup giả trong thư mục tạm.
StatusRam: ram_now với systemctl giả, cmd_status và `version` báo feature "ram".
"""
import os
import shutil
import tempfile
import unittest

from test_agent import _cli
from vpsctl_harness import load_vpsctl


def _tree(root, unit_cg, stat_text):
    """Tạo <root>/<unit_cg>/memory.stat với nội dung đã cho (None = không tạo file)."""
    d = root + unit_cg
    os.makedirs(d, exist_ok=True)
    if stat_text is not None:
        with open(d + "/memory.stat", "w") as f:
            f.write(stat_text)


class RamComponents(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-ram-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)
        self.mi = {"total": 2000, "available": 800, "used": 1200, "cached": 500}

    def test_split_matches_spec_example(self):
        g = {"mysql": 300, "nginx": 50, "phpfpm": 100, "other": 40, "apps": {"demo": 200}}
        r = self.m.ram_components(self.mi, g)
        self.assertEqual(r["system"], 510)
        self.assertEqual(r["cache"], 500)
        self.assertEqual(r["free"], 300)
        self.assertEqual(r["used"], 1200)
        self.assertEqual(r["available"], 800)
        self.assertEqual(r["apps"], {"demo": 200})

    def test_never_negative(self):
        g = {"mysql": 5000, "nginx": 0, "phpfpm": 0, "other": 0, "apps": {}}
        r = self.m.ram_components({"total": 1000, "available": 100, "used": 900, "cached": 600}, g)
        self.assertEqual(r["system"], 0)
        self.assertEqual(r["free"], 0)

    def test_none_component_is_kept_and_not_subtracted(self):
        g = {"mysql": None, "nginx": 50, "phpfpm": None, "other": 0, "apps": {"demo": None}, "approx": ["nginx.service"]}
        r = self.m.ram_components(self.mi, g)
        self.assertIsNone(r["mysql"])
        self.assertIsNone(r["phpfpm"])
        self.assertIsNone(r["apps"]["demo"])
        self.assertEqual(r["system"], 1150)
        self.assertEqual(r["approx"], ["nginx.service"])


class CgroupRead(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-cg-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)
        self.root = os.path.join(self.tmp, "cg")
        self.m.CGROUP_ROOT = self.root

    def test_anon_plus_kernel(self):
        _tree(self.root, "/system.slice/mysql.service", "anon 1000\nfile 9000\nkernel 200\n")
        mem, approx = self.m.cg_mem({"mysql.service": {"ControlGroup": "/system.slice/mysql.service", "MemoryCurrent": "99999"}})
        self.assertEqual(mem["mysql.service"], 1200)
        self.assertEqual(approx, [])

    def test_anon_only_without_kernel(self):
        _tree(self.root, "/system.slice/nginx.service", "anon 700\nfile 1\n")
        mem, _ = self.m.cg_mem({"nginx.service": {"ControlGroup": "/system.slice/nginx.service", "MemoryCurrent": "5"}})
        self.assertEqual(mem["nginx.service"], 700)

    def test_missing_file_falls_back_to_memory_current_and_is_approx(self):
        mem, approx = self.m.cg_mem({"nginx.service": {"ControlGroup": "/system.slice/nginx.service", "MemoryCurrent": "4096"}})
        self.assertEqual(mem["nginx.service"], 4096)
        self.assertEqual(approx, ["nginx.service"])

    def test_unreadable_and_no_memory_current_is_none(self):
        mem, approx = self.m.cg_mem({"nginx.service": {"ControlGroup": "/system.slice/nginx.service", "MemoryCurrent": "[not set]"}})
        self.assertIsNone(mem["nginx.service"])
        self.assertEqual(approx, [])

    def test_path_cannot_escape_cgroup_root(self):
        outside = os.path.join(self.tmp, "evil")
        os.makedirs(outside)
        with open(outside + "/memory.stat", "w") as f:
            f.write("anon 123\n")
        mem, _ = self.m.cg_mem({"x.service": {"ControlGroup": "/../evil", "MemoryCurrent": ""}})
        self.assertIsNone(mem["x.service"])

    def test_groups(self):
        mem = {"mysql.service": 100, "mariadb.service": 50, "php8.3-fpm.service": 70, "nginx.service": 30,
               "app-demo.slice": 200, "redis-server.service": 10, "cron.service": 5}
        g = self.m.ram_groups(mem, [{"name": "demo"}])
        self.assertEqual(g["mysql"], 150)
        self.assertEqual(g["phpfpm"], 70)
        self.assertEqual(g["nginx"], 30)
        self.assertEqual(g["other"], 15)
        self.assertEqual(g["apps"], {"demo": 200})

    def test_group_without_units_is_none(self):
        g = self.m.ram_groups({"nginx.service": 30}, [])
        self.assertIsNone(g["mysql"])
        self.assertIsNone(g["phpfpm"])
        self.assertEqual(g["apps"], {})


class StatusRam(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-status-ram-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)
        self.root = os.path.join(self.tmp, "cg")
        self.m.CGROUP_ROOT = self.root
        _tree(self.root, "/system.slice/nginx.service", "anon 1000\nkernel 24\n")
        _tree(self.root, "/system.slice/mysql.service", "anon 5000\n")
        self.m.unit_names = lambda: ["nginx.service", "mysql.service"]
        self.m.all_specs = lambda: []
        self.m.meminfo = lambda: {"total": 100000, "available": 60000, "used": 40000, "cached": 20000,
                                  "swap_total": 0, "swap_used": 0}

        def fake_run(argv, timeout=20, check=False, merge=False):
            blocks = ["Id=nginx.service\nControlGroup=/system.slice/nginx.service\nMemoryCurrent=2048",
                      "Id=mysql.service\nControlGroup=/system.slice/mysql.service\nMemoryCurrent=9999"]
            return 0, "\n\n".join(blocks) + "\n"

        self.m.run = fake_run

    def test_ram_now_composes_from_cgroup(self):
        r = self.m.ram_now()
        self.assertEqual(r["nginx"], 1024)
        self.assertEqual(r["mysql"], 5000)
        self.assertEqual(r["system"], 40000 - 1024 - 5000)
        self.assertEqual(r["cache"], 20000)
        self.assertEqual(r["free"], 40000)
        self.assertEqual(r["approx"], [])

    def test_ram_now_marks_fallback_approx(self):
        os.unlink(self.root + "/system.slice/nginx.service/memory.stat")
        r = self.m.ram_now()
        self.assertEqual(r["nginx"], 2048)
        self.assertEqual(r["approx"], ["nginx.service"])

    def test_status_ram_error_gives_none_not_failure(self):
        def boom():
            raise RuntimeError("không đọc được")
        self.m.ram_now = boom
        self.assertIsNone(self.m._safe(self.m.ram_now))

    def test_cmd_status_has_ram_key(self):
        self.m.ram_now = lambda: {"total": 1}
        self.m.os_info = lambda: {}
        self.m.disks = lambda: []
        self.m.ports = lambda: []
        self.m.versions = lambda: {}
        self.m.security = lambda: {}
        self.m.services = lambda: []
        self.m.cpu_usage = lambda: {}
        st = self.m.cmd_status([])
        self.assertEqual(st["ram"], {"total": 1})

    def test_version_features_include_ram(self):
        res = _cli(self.tmp, "version")
        self.assertIn("ram", res["features"])


if __name__ == "__main__":
    unittest.main()

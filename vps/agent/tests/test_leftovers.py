# -*- coding: utf-8 -*-
"""Test dọn đồ còn sót (CLEAN-01, CLEAN-02): phát hiện theo luật D-04, từ chối cứng D-05, thùng rác 7 ngày tar.gz.

Chạy trong tiến trình qua vpsctl_harness: mọi đường dẫn (state, apps root, backup root, nginx, unit dir, thư mục
home giả) trỏ vào thư mục tạm; tar/gzip/du chạy thật, còn dpkg/systemctl/nginx trả đáp án đóng hộp.
Không bao giờ quét hay sửa /etc/systemd, /etc/nginx, /home hay /var/backups thật của máy chạy test.
"""
import contextlib
import json
import os
import shutil
import stat
import subprocess
import tempfile
import unittest

from vpsctl_harness import load_vpsctl, spec_copy, write_spec


def put(path, text="x", mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(text)
    os.chmod(path, mode)
    return path


class LeftoverBase(unittest.TestCase):
    """Dựng một VPS giả trong thư mục tạm; run() bị bọc: dpkg/systemctl/nginx đóng hộp, lệnh khác chạy thật."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-left-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = m = load_vpsctl(self.tmp)
        m.DRY = False
        self.home = os.path.join(self.tmp, "home")
        m.UNIT_DIR = os.path.join(self.tmp, "units")
        m.NGX_CONFD = os.path.join(self.tmp, "nginx", "conf.d")
        m.LEFTOVER_ROOTS = (self.home,)
        for d in (self.home, m.UNIT_DIR, m.NGX_CONFD, m.BAK_ROOT, m.JOBS_DIR, m.APPS_ROOT):
            os.makedirs(d, exist_ok=True)
        self.dpkg_owned = set()      # đường dẫn mà `dpkg -S` coi là của gói
        self.unit_state = {}         # unit -> (ActiveState, UnitFileState); mặc định inactive/disabled
        self.nginx_T = (1, "")       # (mã, đầu ra) của `nginx -T`; mặc định như máy không có cấu hình nạp được
        self.calls = []

        def wrapped(argv, timeout=20, check=False, merge=False):
            self.calls.append(list(argv))
            if argv[0] == "dpkg":
                return (0, "pkg: " + argv[-1]) if argv[-1] in self.dpkg_owned else (1, "")
            if argv[0] == "systemctl":
                if argv[1] == "show":
                    unit = argv[-1]
                    act, fil = self.unit_state.get(unit, ("inactive", "disabled"))
                    return 0, "ActiveState=%s\nUnitFileState=%s\n" % (act, fil)
                return 0, ""
            if argv[0] == "nginx":
                return self.nginx_T
            return m._real_run(argv, timeout=timeout, check=check, merge=merge)

        m.run = wrapped
        m.trash_free = lambda: 50 << 30   # đĩa giả còn 50 GB; test đĩa đầy tự ghi đè

    def items(self):
        res = self.m.main(["leftovers"])
        self.assertTrue(res["ok"], res)
        return res["items"]

    def run_job(self, *params, kind="leftover-trash"):
        """cmd__run trong tiến trình; stdout vào file thật (sh() cần fileno). Trả (mã thoát, log)."""
        log = os.path.join(self.tmp, "job.out")
        code = None
        with open(log, "w") as fh, contextlib.redirect_stdout(fh):
            try:
                self.m.cmd__run(["20261212-000000-abcd", kind, *params])
            except SystemExit as e:
                code = e.code
        with open(log) as fh:
            return code, fh.read()


class Tracer(LeftoverBase):
    """Một luật đi hết đường: phát hiện, hàng rào, nén, manifest, xóa nguồn, hiện trong thùng rác."""

    def test_tracer_orphan_backup_is_listed_trashed_and_shown_in_trash_list(self):
        m = self.m
        src = os.path.join(m.BAK_ROOT, "baktest")
        put(os.path.join(src, "baktest-20260101-000000.tar"), "SECRET-MARKER-1" * 10, 0o600)
        put(os.path.join(src, "baktest-20260101-000000.tar.sha256"), "abc  baktest-20260101-000000.tar\n", 0o600)

        items = self.items()
        self.assertEqual([(i["type"], i["id"], i["rule"]) for i in items], [("backup", "baktest", "orphan-backup")])
        self.assertEqual(items[0]["path"], src)
        self.assertEqual(items[0]["blocks"], [])

        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 0, out)
        self.assertIn("✔ đã chuyển vào thùng rác:", out)
        self.assertFalse(os.path.exists(src), "nguồn phải bị xóa sau khi bản nén được kiểm tra")

        self.assertEqual(stat.S_IMODE(os.stat(m.TRASH_DIR).st_mode), 0o700)
        names = sorted(os.listdir(m.TRASH_DIR))
        arc = [n for n in names if n.endswith(".tar.gz")]
        man = [n for n in names if n.endswith(".json")]
        self.assertEqual((len(arc), len(man), len(names)), (1, 1, 2), names)
        for n in names:
            self.assertEqual(stat.S_IMODE(os.stat(os.path.join(m.TRASH_DIR, n)).st_mode), 0o600, n)
        listing = subprocess.run(["tar", "-tzf", os.path.join(m.TRASH_DIR, arc[0])], capture_output=True, text=True).stdout
        self.assertIn("baktest/", listing.splitlines())
        with open(os.path.join(m.TRASH_DIR, man[0])) as fh:
            meta = json.load(fh)
        self.assertEqual(meta["expires_at"] - meta["time"], 604800)
        self.assertEqual((meta["type"], meta["item_id"], meta["rule"], meta["original_path"]), ("backup", "baktest", "orphan-backup", src))
        self.assertTrue(m.RE_TRASH_ID.match(meta["id"]), meta["id"])
        self.assertNotIn("SECRET-MARKER-1", json.dumps(meta))
        self.assertNotIn("SECRET-MARKER-1", out)

        tl = m.main(["trash-list"])
        self.assertTrue(tl["ok"], tl)
        self.assertEqual([(i["id"], i["item_id"], i["original_path"]) for i in tl["items"]], [(meta["id"], "baktest", src)])
        self.assertGreater(tl["items"][0]["archive_size"], 0)
        self.assertEqual(self.items(), [], "mục đã dọn không được liệt kê nữa")

    def test_tracer_second_trash_of_same_backup_fails_and_changes_nothing(self):
        m = self.m
        put(os.path.join(m.BAK_ROOT, "baktest", "a.tar"), "a")
        self.assertEqual(self.run_job("backup", "baktest")[0], 0)
        before = sorted(os.listdir(m.TRASH_DIR))
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 1, out)
        self.assertIn("không còn là mục còn sót", out)
        self.assertEqual(sorted(os.listdir(m.TRASH_DIR)), before)

    def test_tracer_dry_run_touches_nothing(self):
        m = self.m
        src = put(os.path.join(m.BAK_ROOT, "baktest", "a.tar"), "a")
        m.DRY = True
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 0, out)
        self.assertTrue(os.path.exists(src))
        self.assertFalse(os.path.exists(m.TRASH_DIR))

    def test_tracer_params_check_accepts_only_backup_with_app_name(self):
        m = self.m
        for bad in ([], ["backup"], ["unit", "x.service"], ["backup", "Bad Name"], ["backup", "a/b"], ["backup", "a", "b"]):
            with self.assertRaises(m.Fail, msg=bad):
                m.JOB_KINDS["leftover-trash"][0](list(bad))
        self.assertEqual(m.JOB_KINDS["leftover-trash"][0](["backup", "baktest"]), ["backup", "baktest"])
        self.assertTrue(m.JOB_KINDS["leftover-trash"][2], "việc nén lớn phải là việc nặng")


if __name__ == "__main__":
    unittest.main()

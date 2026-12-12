# -*- coding: utf-8 -*-
"""Test dọn đồ còn sót (CLEAN-01, CLEAN-02): phát hiện theo luật D-04, từ chối cứng D-05, thùng rác 7 ngày tar.gz.

Chạy trong tiến trình qua vpsctl_harness: mọi đường dẫn (state, apps root, backup root, nginx, unit dir, thư mục
home giả) trỏ vào thư mục tạm; tar/gzip/du chạy thật, còn dpkg/systemctl/nginx trả đáp án đóng hộp.
Không bao giờ quét hay sửa /etc/systemd, /etc/nginx, /home hay /var/backups thật của máy chạy test.
"""
import contextlib
import io
import json
import os
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
import time
import types
import unittest
import unittest.mock

from vpsctl_harness import load_vpsctl, spec_copy, write_spec


def slurp(path, mode="rb"):
    with open(path, mode) as fh:
        return fh.read()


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
        self.old = os.path.join(self.home, "old", "app")   # thư mục nguồn cũ giả (adopt.from)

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
        # nguồn tham chiếu của D-05 (nginx.conf, cron, supervisor) trỏ vào thư mục tạm: không bao giờ đọc /etc thật
        m.NGX_MAIN = os.path.join(self.tmp, "nginx", "nginx.conf")
        m.LEFT_REF_GLOBS = (os.path.join(self.tmp, "cron", "*"), os.path.join(self.tmp, "supervisor", "*"))

    def adopt(self, frm=None, unit=None, vhost=None, finished=True, name="demo"):
        state = {"active": "20260101-000000-abcdef0", "adopted": 1700000000} if finished else {"active": None}
        write_spec(self.m, spec_copy(name=name, adopt={"from": frm or self.old, "unit": unit, "vhost": vhost}), state)

    def ids(self):
        return [(i["type"], i["id"], i["rule"], i["app"]) for i in self.items()]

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
            except self.m.Fail as e:   # tham số bị từ chối trước khi job chạy (dashboard cũng chặn ở bước job-start)
                print("tham số bị từ chối: %s" % e)
                code = 64
        with open(log) as fh:
            return code, fh.read()


def unit_file(m, name, wd=None, rd=None, user=None, group=None, note=""):
    """Ghi UNIT_DIR/<name> (file thật). Trả đường dẫn."""
    lines = ["[Unit]", "Description=Unit thử " + note, "# " + note, "[Service]", "ExecStart=/bin/true"]
    if wd is not None:
        lines.append("WorkingDirectory=" + wd)
    if rd is not None:
        lines.append("RootDirectory=" + rd)
    if user:
        lines.append("User=" + user)
    if group:
        lines.append("Group=" + group)
    return put(os.path.join(m.UNIT_DIR, name), "\n".join(lines) + "\n")


def vhost_file(path, *roots, extra=""):
    body = "server {\n  listen 80;\n  server_name x.example.com;\n%s" % extra
    for r in roots:
        body += "  location / { root %s; }\n" % r if not r.startswith("alias ") else "  location /a/ { %s; }\n" % r
    return put(path, body + "}\n")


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

    def test_tracer_params_check_accepts_known_types_with_matching_ids(self):
        m = self.m
        for bad in ([], ["backup"], ["unit", "x"], ["unit", "../x.service"], ["dir", "Bad Name"], ["backup", "Bad Name"],
                    ["backup", "a/b"], ["backup", "a", "b"], ["nope", "a"]):
            with self.assertRaises(m.Fail, msg=bad):
                m.JOB_KINDS["leftover-trash"][0](list(bad))
        self.assertEqual(m.JOB_KINDS["leftover-trash"][0](["backup", "baktest"]), ["backup", "baktest"])
        self.assertTrue(m.JOB_KINDS["leftover-trash"][2], "việc nén lớn phải là việc nặng")


class Rules(LeftoverBase):
    """Luật phát hiện D-04: luật 1 tổng quát (unit, vhost), luật 2 (adopt-dir), luật 3 (backup), thuộc tính, hàng rào."""

    def setUp(self):
        super().setUp()
        os.makedirs(os.path.join(self.old, "backend"))
        self.m.PROTECTED_USERS = ("fakeprot",)   # không trùng chủ file của test, nên hàng rào chủ sở hữu không che lỗi

    # ---- luật 1: unit

    def test_unit_orphan_listed_even_if_directory_does_not_exist(self):
        wd = os.path.join(self.tmp, "gone", "app", "backend")   # không tồn tại
        unit_file(self.m, "old-app.service", wd=wd)
        its = self.items()
        self.assertEqual([(i["type"], i["id"], i["rule"], i["app"], i["points_to"]) for i in its],
                         [("unit", "old-app.service", "unit-orphan", None, [wd])])

    def test_owning_app_exemption_lists_unit_inside_finished_adopt_from(self):
        unit_file(self.m, "old-app.service", wd=os.path.join(self.old, "backend"))
        self.adopt()
        self.assertEqual(self.ids(), [("unit", "old-app.service", "unit-orphan", "demo"), ("dir", "demo", "adopt-dir", "demo")])

    def test_unit_named_by_adopt_unit_is_reported_as_unit_adopted(self):
        unit_file(self.m, "old-app.service", wd=os.path.join(self.old, "backend"))
        self.adopt(unit="old-app.service")
        self.assertEqual(self.ids(), [("unit", "old-app.service", "unit-adopted", "demo"), ("dir", "demo", "adopt-dir", "demo")])
        self.assertEqual(len([i for i in self.items() if i["id"] == "old-app.service"]), 1, "một file một mục")

    def test_unit_adopted_without_workingdirectory_is_still_listed(self):
        unit_file(self.m, "old-app.service")
        self.adopt(unit="old-app.service")
        self.assertIn(("unit", "old-app.service", "unit-adopted", "demo"), self.ids())

    def test_unfinished_adoption_keeps_everything_in_use(self):
        unit_file(self.m, "old-app.service", wd=os.path.join(self.old, "backend"))
        self.adopt(unit="old-app.service", finished=False)
        self.assertEqual(self.ids(), [])

    def test_overlaps_boundary(self):
        m = self.m
        a = m.APPS_ROOT + "/demo"
        self.assertTrue(m._overlaps("/", a))
        self.assertTrue(m._overlaps(a, "/"))
        self.assertTrue(m._overlaps("/", "/"))
        self.assertFalse(m._overlaps(m.APPS_ROOT + "/demo2", a))
        self.assertTrue(m._overlaps(a + "/sub", a + "/"))
        self.assertTrue(m._overlaps(a, a + "/sub"))

    def test_unit_pointing_into_managed_app_or_its_ancestor_is_not_listed(self):
        m = self.m
        write_spec(m, spec_copy())
        unit_file(m, "a.service", wd=m.APPS_ROOT + "/demo/releases/x")
        unit_file(m, "b.service", wd="/")
        unit_file(m, "c.service", rd="/")
        unit_file(m, "d.service", wd=m.ACME_ROOT)
        unit_file(m, "e.service", wd=os.path.join(self.old, "backend"))   # đối chứng: duy nhất đáng liệt kê
        unit_file(m, "f.service", wd=os.path.join(self.old, "backend"))
        put(os.path.join(m.UNIT_DIR, "f.service.d", "override.conf"), "[Service]\nWorkingDirectory=%s/demo\n" % m.APPS_ROOT)
        self.assertEqual(self.ids(), [("unit", "e.service", "unit-orphan", None)])

    def test_dropin_last_assignment_wins_in_both_directions(self):
        m = self.m
        unit_file(m, "g.service", wd=m.APPS_ROOT + "/demo")
        put(os.path.join(m.UNIT_DIR, "g.service.d", "10.conf"), "[Service]\nWorkingDirectory=%s\n" % self.old)
        write_spec(m, spec_copy())
        self.assertEqual([i["id"] for i in self.items()], ["g.service"], "drop-in cuối cùng chỉ ra thư mục không ai dùng")

    def test_undecidable_and_excluded_units_are_not_listed(self):
        m = self.m
        write_spec(m, spec_copy())
        wd = os.path.join(self.old, "backend")
        unit_file(m, "ctl.service", wd=wd)   # đối chứng
        unit_file(m, "pct.service", wd="%h/app")
        unit_file(m, "tilde.service", wd="~/app")
        unit_file(m, "nodir.service")
        unit_file(m, "prot.service", wd=wd, user="fakeprot")
        unit_file(m, "protg.service", wd=wd, group="fakeprot")
        unit_file(m, "vpsctl-collect.service", wd=wd)
        unit_file(m, "app-demo@.service", wd=wd)
        unit_file(m, "owned.service", wd=wd)
        self.dpkg_owned.add(os.path.join(m.UNIT_DIR, "owned.service"))
        real = unit_file(m, "target.service.real", wd=wd)
        os.symlink(real, os.path.join(m.UNIT_DIR, "link.service"))
        unit_file(m, "inprot.service", wd=os.path.join(self.home, "prot", "app"))
        with unittest.mock.patch.object(m.pwd, "getpwnam", lambda u: types.SimpleNamespace(pw_dir=os.path.join(self.home, "prot"))):
            self.assertEqual([i["id"] for i in self.items()], ["ctl.service"])

    def test_adjacency_sibling_prefix_is_not_a_use_but_subdirectory_is(self):
        m = self.m
        write_spec(m, spec_copy())
        unit_file(m, "sib.service", wd=m.APPS_ROOT + "/demo2")
        unit_file(m, "sub.service", wd=m.APPS_ROOT + "/demo/sub")
        self.assertEqual([i["id"] for i in self.items()], ["sib.service"])
        self.adopt(frm=self.old, finished=False)
        unit_file(m, "inside.service", wd=os.path.join(self.old, "sub"))
        unit_file(m, "near.service", wd=self.old + "2")
        self.assertEqual([i["id"] for i in self.items()], ["near.service", "sib.service"])

    # ---- luật 1: vhost

    def test_vhost_orphan_in_sites_available_and_conf_d(self):
        m = self.m
        vhost_file(os.path.join(m.NGX_AV, "old.conf"), os.path.join(self.old, "dist"))
        vhost_file(os.path.join(m.NGX_CONFD, "legacy.conf"), os.path.join(self.old, "www"))
        self.assertEqual(self.ids(), [("vhost", "legacy.conf", "vhost-orphan", None), ("vhost", "old.conf", "vhost-orphan", None)])

    def test_vhost_not_listed_when_any_root_is_in_use_or_undecidable_or_agent_owned(self):
        m = self.m
        write_spec(m, spec_copy())
        vhost_file(os.path.join(m.NGX_AV, "ctl.conf"), os.path.join(self.old, "dist"))   # đối chứng
        vhost_file(os.path.join(m.NGX_AV, "mixed.conf"), m.APPS_ROOT + "/demo/current", os.path.join(self.old, "dist"))
        vhost_file(os.path.join(m.NGX_AV, "var.conf"), "$document_root")
        vhost_file(os.path.join(m.NGX_AV, "noroot.conf"))
        vhost_file(os.path.join(m.NGX_AV, "vpsportal-demo.conf"), os.path.join(self.old, "dist"))
        vhost_file(os.path.join(m.NGX_AV, "acme.conf"), m.ACME_ROOT)
        vhost_file(os.path.join(m.NGX_AV, "owned.conf"), os.path.join(self.old, "dist"))
        self.dpkg_owned.add(os.path.join(m.NGX_AV, "owned.conf"))
        real = vhost_file(os.path.join(self.tmp, "elsewhere.conf"), os.path.join(self.old, "dist"))
        os.symlink(real, os.path.join(m.NGX_EN, "ctl.conf"))   # sites-enabled là symlink: không phải file thật
        self.assertEqual([i["id"] for i in self.items()], ["ctl.conf"])

    def test_vhost_alias_directive_counts_like_root(self):
        m = self.m
        vhost_file(os.path.join(m.NGX_AV, "al.conf"), "alias " + os.path.join(self.old, "media") + "/")
        its = self.items()
        self.assertEqual([(i["id"], i["points_to"]) for i in its], [("al.conf", [os.path.join(self.old, "media")])])

    def test_vhost_named_by_adopt_vhost_is_reported_as_vhost_adopted(self):
        m = self.m
        f = vhost_file(os.path.join(m.NGX_AV, "old.conf"), os.path.join(self.old, "dist"))
        self.adopt(vhost=f)
        self.assertIn(("vhost", "old.conf", "vhost-adopted", "demo"), self.ids())
        self.assertEqual(len([i for i in self.items() if i["id"] == "old.conf"]), 1)

    # ---- luật 2 và 3

    def test_adopt_dir_listed_only_after_adoption_finished(self):
        self.adopt()
        self.assertEqual(self.ids(), [("dir", "demo", "adopt-dir", "demo")])
        self.adopt(finished=False)
        self.assertEqual(self.ids(), [])

    def test_adopt_null_contributes_nothing_and_missing_dir_is_skipped(self):
        write_spec(self.m, spec_copy(adopt=None), {"active": "x", "adopted": 1})
        self.assertEqual(self.ids(), [])
        self.adopt(frm=os.path.join(self.home, "nowhere"))
        self.assertEqual(self.ids(), [])

    def test_dir_owned_by_protected_user_or_inside_protected_home_is_never_listed(self):
        m = self.m
        self.adopt()
        m.PROTECTED_USERS = (m._uid_name(os.getuid()),)
        self.assertEqual(self.ids(), [])
        m.PROTECTED_USERS = ("fakeprot",)
        with unittest.mock.patch.object(m.pwd, "getpwnam", lambda u: types.SimpleNamespace(pw_dir=os.path.join(self.home, "old"))):
            self.assertEqual(self.ids(), [])

    def test_dir_outside_roots_or_inside_apps_root_or_a_home_directory_is_never_listed(self):
        m = self.m
        os.makedirs(m.APPS_ROOT + "/demo")
        self.adopt(frm=m.APPS_ROOT + "/demo")
        self.assertEqual(self.ids(), [])
        outside = os.path.join(self.tmp, "outside")
        os.makedirs(outside)
        self.adopt(frm=outside)
        self.assertEqual(self.ids(), [])
        self.adopt(frm=self.old)
        fake_pw = types.SimpleNamespace(pw_dir=self.old, pw_name="oldie")
        with unittest.mock.patch.object(m.pwd, "getpwall", lambda: [fake_pw]):
            self.assertEqual(self.ids(), [])

    # ---- toàn cục

    def test_empty_everything_gives_empty_list_and_missing_bak_root_is_fine(self):
        shutil.rmtree(self.m.BAK_ROOT)
        res = self.m.main(["leftovers"])
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["items"], [])

    def test_empty_orphan_backup_dir_has_size_zero(self):
        os.makedirs(os.path.join(self.m.BAK_ROOT, "baktest"))
        its = self.items()
        self.assertEqual([(i["id"], i["size"]) for i in its], [("baktest", 0)])
        self.assertIn("0 tệp", its[0]["warn"])

    def test_items_sorted_by_type_then_id_and_listing_is_repeatable(self):
        m = self.m
        os.makedirs(os.path.join(m.BAK_ROOT, "zeta"))
        os.makedirs(os.path.join(m.BAK_ROOT, "alpha"))
        unit_file(m, "z.service", wd=os.path.join(self.old, "x"))
        unit_file(m, "a.service", wd=os.path.join(self.old, "y"))
        vhost_file(os.path.join(m.NGX_AV, "m.conf"), os.path.join(self.old, "dist"))
        self.adopt(finished=True)
        first = self.items()
        self.assertEqual([(i["type"], i["id"]) for i in first],
                         [("unit", "a.service"), ("unit", "z.service"), ("vhost", "m.conf"), ("dir", "demo"), ("backup", "alpha"), ("backup", "zeta")])
        self.assertEqual(first, self.items())

    def test_fits_trash_depends_on_free_space_and_item_size(self):
        m = self.m
        put(os.path.join(m.BAK_ROOT, "baktest", "a.tar"), "x" * 1000)
        m.trash_free = lambda: (200 << 20) + 500
        self.assertFalse(self.items()[0]["fits_trash"])
        m.trash_free = lambda: (200 << 20) + 10 ** 6
        self.assertTrue(self.items()[0]["fits_trash"])

    def test_items_never_carry_file_lines_only_directories(self):
        m = self.m
        unit_file(m, "old-app.service", wd=os.path.join(self.old, "backend"), note="MARKER-UNIT-LINE")
        vhost_file(os.path.join(m.NGX_AV, "old.conf"), os.path.join(self.old, "dist"), extra="  # MARKER-VHOST-LINE\n")
        text = json.dumps(self.m.main(["leftovers"]))
        self.assertNotIn("MARKER-UNIT-LINE", text)
        self.assertNotIn("MARKER-VHOST-LINE", text)
        self.assertIn(os.path.join(self.old, "backend"), text)


class Blocks(LeftoverBase):
    """D-05: mục còn dùng thì liệt kê kèm mọi lý do trong blocks và leftover-trash từ chối y hệt, không có ngoại lệ."""

    def setUp(self):
        super().setUp()
        os.makedirs(os.path.join(self.old, "backend"))
        os.makedirs(os.path.join(self.old, "dist"))
        self.m.PROTECTED_USERS = ("fakeprot",)

    def item(self, typ, ident):
        for i in self.items():
            if (i["type"], i["id"]) == (typ, ident):
                return i
        self.fail("không thấy mục %s %s trong %r" % (typ, ident, [(i["type"], i["id"]) for i in self.items()]))

    def blocks(self, typ, ident):
        return self.item(typ, ident)["blocks"]

    def assertBlocked(self, blocks, needle):
        self.assertTrue(any(needle in b for b in blocks), "thiếu lý do chứa %r trong %r" % (needle, blocks))

    def spawn(self, cwd):
        p = subprocess.Popen(["sleep", "60"], cwd=cwd, stdin=subprocess.DEVNULL)
        self.addCleanup(p.wait)
        self.addCleanup(p.kill)
        return p

    def repo(self, with_ref, name="demo"):
        """repo.git bare thật (git thật) của app; with_ref: có refs/remotes/origin/main."""
        repo = os.path.join(self.m.APPS_ROOT, name, "repo.git")
        os.makedirs(os.path.dirname(repo), exist_ok=True)
        env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@e", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@e")
        subprocess.run(["git", "init", "-q", "--bare", repo], check=True, env=env)
        if with_ref:
            kw = dict(check=True, env=env, capture_output=True, text=True)
            tree = subprocess.run(["git", "--git-dir", repo, "mktree"], input="", **kw).stdout.strip()
            sha = subprocess.run(["git", "--git-dir", repo, "commit-tree", tree, "-m", "x"], **kw).stdout.strip()
            subprocess.run(["git", "--git-dir", repo, "update-ref", "refs/remotes/origin/main", sha], **kw)
        return repo

    def trash_entries(self):
        return sorted(os.listdir(self.m.TRASH_DIR)) if os.path.isdir(self.m.TRASH_DIR) else []

    # ---- unit

    def test_active_unit_blocks(self):
        unit_file(self.m, "old-app.service", wd=os.path.join(self.old, "backend"))
        self.unit_state["old-app.service"] = ("active", "disabled")
        self.assertBlocked(self.blocks("unit", "old-app.service"), "đang chạy")

    def test_enabled_unit_blocks(self):
        unit_file(self.m, "old-app.service", wd=os.path.join(self.old, "backend"))
        self.unit_state["old-app.service"] = ("inactive", "enabled")
        self.assertBlocked(self.blocks("unit", "old-app.service"), "đang được bật")

    def test_idle_disabled_unit_is_not_blocked(self):
        unit_file(self.m, "old-app.service", wd=os.path.join(self.old, "backend"))
        it = self.item("unit", "old-app.service")
        self.assertEqual((it["blocks"], it["refs"]), ([], []))

    def test_other_unit_requiring_this_unit_blocks_but_only_on_whole_token(self):
        m = self.m
        unit_file(m, "old-app.service", wd=os.path.join(self.old, "backend"))
        put(os.path.join(m.UNIT_DIR, "dep.service"), "[Unit]\nRequires=old-app.service\n")
        it = self.item("unit", "old-app.service")
        self.assertBlocked(it["blocks"], "dep.service")
        self.assertIn(os.path.join(m.UNIT_DIR, "dep.service"), it["refs"])
        os.unlink(os.path.join(m.UNIT_DIR, "dep.service"))
        put(os.path.join(m.UNIT_DIR, "dep2.service"), "[Unit]\nRequires=old-app.service2\nAfter=my-old-app.service\n")
        self.assertEqual(self.blocks("unit", "old-app.service"), [])

    def test_own_dropin_and_own_file_are_not_references(self):
        m = self.m
        unit_file(m, "old-app.service", wd=os.path.join(self.old, "backend"))
        put(os.path.join(m.UNIT_DIR, "old-app.service.d", "x.conf"), "[Service]\nDescription=old-app.service\n")
        self.assertEqual(self.blocks("unit", "old-app.service"), [])

    # ---- tiến trình đang dùng

    def test_process_with_cwd_inside_the_directory_blocks(self):
        sub = os.path.join(self.m.BAK_ROOT, "baktest", "sub")
        os.makedirs(sub)
        p = self.spawn(sub)
        self.assertBlocked(self.blocks("backup", "baktest"), "tiến trình %d" % p.pid)

    def test_process_in_a_sibling_directory_does_not_block(self):
        os.makedirs(os.path.join(self.m.BAK_ROOT, "baktest"))
        os.makedirs(os.path.join(self.m.BAK_ROOT, "baktest2"))
        self.spawn(os.path.join(self.m.BAK_ROOT, "baktest2"))
        self.assertEqual(self.blocks("backup", "baktest"), [])

    def test_process_with_an_open_file_inside_blocks(self):
        d = os.path.join(self.m.BAK_ROOT, "baktest")
        f = put(os.path.join(d, "data.bin"), "x")
        with open(f) as fh:
            p = subprocess.Popen(["sleep", "60"], stdin=fh, cwd="/")
        self.addCleanup(p.wait)
        self.addCleanup(p.kill)
        self.assertBlocked(self.blocks("backup", "baktest"), "tiến trình %d" % p.pid)

    # ---- nginx

    def test_nginx_dump_naming_a_file_under_the_directory_blocks(self):
        self.adopt()
        self.repo(True)
        self.nginx_T = (0, "# configuration file /etc/nginx/sites-enabled/x.conf:\nserver {\n  root %s/dist;\n}\n" % self.old)
        it = self.item("dir", "demo")
        self.assertBlocked(it["blocks"], "nginx")
        self.assertIn("/etc/nginx/sites-enabled/x.conf", it["refs"])

    def test_failing_nginx_dump_falls_back_to_enabled_vhost_files_and_does_not_block_by_itself(self):
        m = self.m
        self.adopt()
        self.repo(True)
        self.nginx_T = (1, "nginx: command not found")
        self.assertEqual(self.blocks("dir", "demo"), [], "nginx -T hỏng không tự nó chặn")
        f = put(os.path.join(m.NGX_EN, "live.conf"), "server { root %s/dist; }\n" % self.old)
        it = self.item("dir", "demo")
        self.assertBlocked(it["blocks"], "nginx")
        self.assertIn(f, it["refs"])

    def test_failing_nginx_dump_falls_back_to_conf_d_and_main_file(self):
        m = self.m
        self.adopt()
        self.repo(True)
        self.nginx_T = (127, "")
        put(m.NGX_MAIN, "http { include conf.d/*; }\n# %s/dist\n" % self.old)
        self.assertIn(m.NGX_MAIN, self.item("dir", "demo")["refs"])
        os.unlink(m.NGX_MAIN)
        put(os.path.join(m.NGX_CONFD, "c.conf"), "root %s;\n" % self.old)
        self.assertIn(os.path.join(m.NGX_CONFD, "c.conf"), self.item("dir", "demo")["refs"])

    def test_vhost_item_loaded_by_nginx_or_linked_from_sites_enabled_blocks(self):
        m = self.m
        f = vhost_file(os.path.join(m.NGX_AV, "old.conf"), os.path.join(self.old, "dist"))
        self.assertEqual(self.blocks("vhost", "old.conf"), [])
        self.nginx_T = (0, "# configuration file %s:\nserver { }\n" % f)
        self.assertBlocked(self.blocks("vhost", "old.conf"), "đang được nginx nạp")
        self.nginx_T = (1, "")
        link = os.path.join(m.NGX_EN, "old.conf")
        os.symlink(f, link)
        it = self.item("vhost", "old.conf")
        self.assertBlocked(it["blocks"], "sites-enabled")
        self.assertIn(link, it["refs"])

    # ---- tham chiếu khác

    def test_other_unit_file_naming_the_directory_blocks(self):
        self.adopt()
        self.repo(True)
        unit_file(self.m, "other.service", wd=os.path.join(self.old, "backend"))
        it = self.item("dir", "demo")
        self.assertBlocked(it["blocks"], "other.service")
        self.assertIn(os.path.join(self.m.UNIT_DIR, "other.service"), it["refs"])

    def test_active_unit_naming_the_directory_says_so(self):
        self.adopt()
        self.repo(True)
        unit_file(self.m, "other.service", wd=os.path.join(self.old, "backend"))
        self.unit_state["other.service"] = ("active", "enabled")
        self.assertBlocked(self.blocks("dir", "demo"), "đang chạy")

    def test_cron_and_supervisor_files_naming_the_directory_block(self):
        m = self.m
        self.adopt()
        self.repo(True)
        c = put(os.path.join(self.tmp, "cron", "job"), "* * * * * root cd %s/backend && ./run\n" % self.old)
        s = put(os.path.join(self.tmp, "supervisor", "prog.conf"), "[program:x]\ndirectory=%s\n" % self.old)
        it = self.item("dir", "demo")
        self.assertIn(c, it["refs"])
        self.assertIn(s, it["refs"])
        self.assertEqual(len(it["blocks"]), 2)

    def test_owning_apps_own_adopt_block_does_not_block_but_another_apps_spec_does(self):
        m = self.m
        self.adopt()
        self.repo(True)
        self.assertEqual(self.blocks("dir", "demo"), [], "spec của chính app chủ sở hữu không chặn")
        write_spec(m, spec_copy(name="other", user="app-other", domain="other.example.com", note=self.old + "/dist"))
        it = self.item("dir", "demo")
        self.assertBlocked(it["blocks"], "app other")
        self.assertIn(os.path.join(m.APPS_DIR, "other.json"), it["refs"])

    def test_symlink_under_app_shared_into_the_directory_blocks(self):
        m = self.m
        write_spec(m, spec_copy(), {"active": "20260101-000000-abcdef0"})
        d = os.path.join(m.BAK_ROOT, "baktest")
        put(os.path.join(d, "f"), "x")
        os.makedirs(os.path.join(m.APPS_ROOT, "demo", "shared"))
        link = os.path.join(m.APPS_ROOT, "demo", "shared", "data")
        os.symlink(os.path.join(d, "f"), link)
        it = self.item("backup", "baktest")
        self.assertBlocked(it["blocks"], "symlink")
        self.assertIn(link, it["refs"])

    def test_symlink_at_top_of_app_dir_into_the_directory_blocks(self):
        m = self.m
        write_spec(m, spec_copy(), {"active": "x"})
        d = os.path.join(m.BAK_ROOT, "baktest")
        os.makedirs(d)
        os.makedirs(os.path.join(m.APPS_ROOT, "demo"))
        os.symlink(d, os.path.join(m.APPS_ROOT, "demo", "old"))
        self.assertBlocked(self.blocks("backup", "baktest"), "symlink")

    # ---- ranh giới đường dẫn

    def test_reference_boundaries_are_slash_delimited(self):
        self.adopt()
        self.repo(True)
        self.nginx_T = (0, "# configuration file /etc/nginx/a.conf:\nroot %s2/dist;\n" % self.old)
        self.assertEqual(self.blocks("dir", "demo"), [], "<dir>2 không phải <dir>")
        self.nginx_T = (0, "# configuration file /etc/nginx/a.conf:\nroot %s/sub/dist;\n" % self.old)
        self.assertBlocked(self.blocks("dir", "demo"), "nginx")
        self.nginx_T = (0, "# configuration file /etc/nginx/a.conf:\nroot \"%s\";\n" % self.old)
        self.assertBlocked(self.blocks("dir", "demo"), "nginx")

    # ---- adopt-dir cần release riêng và repo đã lấy được mã

    def test_adopt_dir_blocked_while_app_has_no_active_release(self):
        self.adopt()
        self.repo(True)
        write_spec(self.m, spec_copy(adopt={"from": self.old, "unit": None, "vhost": None}), {"adopted": 1700000000, "active": None})
        self.assertBlocked(self.blocks("dir", "demo"), "release riêng")

    def test_adopt_dir_blocked_without_origin_refs_and_free_with_them(self):
        self.adopt()
        self.repo(False)
        self.assertBlocked(self.blocks("dir", "demo"), "repo.git")
        shutil.rmtree(os.path.join(self.m.APPS_ROOT, "demo", "repo.git"))
        self.repo(True)
        self.assertEqual(self.blocks("dir", "demo"), [])

    def test_adopt_dir_blocked_when_repo_git_is_missing(self):
        self.adopt()
        self.assertBlocked(self.blocks("dir", "demo"), "repo.git")

    # ---- leftover-trash từ chối y hệt, không đụng gì

    def test_trash_refuses_backup_with_live_process_and_changes_nothing(self):
        d = os.path.join(self.m.BAK_ROOT, "baktest")
        f = put(os.path.join(d, "a.tar"), "x")
        p = self.spawn(d)
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 1, out)
        self.assertIn("tiến trình %d" % p.pid, out)
        self.assertTrue(os.path.exists(f))
        self.assertEqual(self.trash_entries(), [])

    def test_trash_lists_every_reason_in_one_refusal(self):
        m = self.m
        d = os.path.join(m.BAK_ROOT, "baktest")
        put(os.path.join(d, "a.tar"), "x")
        self.spawn(d)
        put(os.path.join(self.tmp, "cron", "job"), "* * * * * root ls %s\n" % d)
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 1, out)
        self.assertIn("tiến trình", out)
        self.assertIn("cron", out)
        self.assertTrue(os.path.isdir(d))

    def test_protected_owner_is_not_listed_and_trash_refuses_it(self):
        m = self.m
        d = os.path.join(m.BAK_ROOT, "baktest")
        f = put(os.path.join(d, "a.tar"), "x")
        m.PROTECTED_USERS = (m._uid_name(os.getuid()),)
        self.assertEqual(self.items(), [])
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 1, out)
        self.assertTrue(os.path.exists(f))
        self.assertEqual(self.trash_entries(), [])

    def test_guard_refuses_apps_root_symlinks_and_paths_outside_the_allowed_prefix(self):
        m = self.m
        os.makedirs(os.path.join(m.APPS_ROOT, "demo"))
        self.assertTrue(m.leftover_guard("dir", os.path.join(m.APPS_ROOT, "demo")))
        self.assertTrue(m.leftover_guard("backup", os.path.join(self.tmp, "somewhere")))
        os.makedirs(os.path.join(self.home, "real"))
        link = os.path.join(self.home, "lnk")
        os.symlink(os.path.join(self.home, "real"), link)
        self.assertTrue(m.leftover_guard("dir", link))
        self.assertTrue(m.leftover_guard("dir", self.home), "chính thư mục gốc cho phép không được dọn")
        self.assertEqual(m.leftover_guard("dir", os.path.join(self.home, "real")), [])

    def test_not_enough_disk_refuses_with_xoa_ngay_hint_and_leaves_source(self):
        m = self.m
        d = os.path.join(m.BAK_ROOT, "baktest")
        f = put(os.path.join(d, "a.tar"), "x" * 5000)
        m.trash_free = lambda: 1 << 20
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 1, out)
        self.assertIn("Xoá ngay", out)
        self.assertTrue(os.path.exists(f))
        self.assertEqual(self.trash_entries(), [])

    def test_failed_archive_leaves_nothing_in_trash_and_source_untouched(self):
        m = self.m
        d = os.path.join(m.BAK_ROOT, "baktest")
        f = put(os.path.join(d, "a.tar"), "x")
        real_popen = subprocess.Popen

        def broken(argv, *a, **kw):
            if argv[0] == "gzip" or (argv[0] == "nice" and "gzip" in argv):
                argv = ["sh", "-c", "cat >/dev/null; exit 3"]
            return real_popen(argv, *a, **kw)

        with unittest.mock.patch.object(m.subprocess, "Popen", broken):
            code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 1, out)
        self.assertTrue(os.path.exists(f))
        self.assertEqual([n for n in self.trash_entries() if not n.startswith(".")], [], "lỗi nén chỉ được để lại file .part đã bị xóa")

    # ---- không lộ nội dung

    def test_no_output_manifest_or_log_carries_file_content(self):
        m = self.m
        d = os.path.join(m.BAK_ROOT, "baktest")
        put(os.path.join(d, "secret.env"), "TOKEN=MARKER-INSIDE-CONTENT\n")
        ref = put(os.path.join(m.UNIT_DIR, "ref.service"), "[Unit]\n# MARKER-REF-LINE\n[Service]\nWorkingDirectory=%s\n" % d)
        listing = json.dumps(m.main(["leftovers"]), ensure_ascii=False)
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 1, out)
        self.assertIn("ref.service", listing + out, "chỉ được nêu tên file tham chiếu")
        for text in (listing, out):
            self.assertNotIn("MARKER-REF-LINE", text)
            self.assertNotIn("MARKER-INSIDE-CONTENT", text)
        os.unlink(ref)
        code, out = self.run_job("backup", "baktest")
        self.assertEqual(code, 0, out)
        alltext = out + json.dumps(m.main(["trash-list"]), ensure_ascii=False)
        for n in self.trash_entries():
            if n.endswith(".json"):
                with open(os.path.join(m.TRASH_DIR, n)) as fh:
                    alltext += fh.read()
        self.assertNotIn("MARKER-INSIDE-CONTENT", alltext)
        self.assertNotIn("MARKER-REF-LINE", alltext)


class RemovalBase(LeftoverBase):
    """Dựng chung cho Removal / Vhost / Trash: sh ghi lại lệnh systemctl (không chạy), site_code đóng hộp, regex adopt nới cho cây tạm."""

    def setUp(self):
        super().setUp()
        m = self.m
        os.makedirs(os.path.join(self.old, "backend"))
        os.makedirs(os.path.join(self.old, "dist"))
        m.PROTECTED_USERS = ("fakeprot",)
        m.PROBE_SETTLE = 0
        # app_validate chỉ nhận /home|/srv|... và /etc/nginx/...: cho phép cây tạm của test (app_validate vẫn chạy thật)
        m.RE_ADOPT_FROM = re.compile(r"^/[A-Za-z0-9._/-]{1,300}$")
        m.RE_ADOPT_VHOST = re.compile(r"^/[A-Za-z0-9._/-]{1,300}$")
        self.sh_calls = []
        real_sh = m.sh

        def rec(argv, check=True, env=None, cwd=None):
            self.sh_calls.append(list(argv))
            if argv[0] == "systemctl":
                return 0
            return real_sh(argv, check=check, env=env, cwd=cwd)

        m.sh = rec
        self.codes = {}

        def site(d):
            seq = self.codes.get(d, ["200"])
            return seq.pop(0) if len(seq) > 1 else seq[0]

        m.site_code = site

    def repo(self, name="demo"):
        repo = os.path.join(self.m.APPS_ROOT, name, "repo.git")
        os.makedirs(os.path.dirname(repo), exist_ok=True)
        env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@e", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@e")
        kw = dict(check=True, env=env, capture_output=True, text=True)
        subprocess.run(["git", "init", "-q", "--bare", repo], **kw)
        tree = subprocess.run(["git", "--git-dir", repo, "mktree"], input="", **kw).stdout.strip()
        sha = subprocess.run(["git", "--git-dir", repo, "commit-tree", tree, "-m", "x"], **kw).stdout.strip()
        subprocess.run(["git", "--git-dir", repo, "update-ref", "refs/remotes/origin/main", sha], **kw)

    def adopted_unit(self):
        self.adopt(unit="old-app.service")
        return unit_file(self.m, "old-app.service", wd=os.path.join(self.old, "backend"))

    def entries(self, suffix=".json"):
        d = self.m.TRASH_DIR
        return sorted(n for n in os.listdir(d) if n.endswith(suffix)) if os.path.isdir(d) else []

    def adopt_block(self, name="demo"):
        return self.m.load_spec(name)["adopt"]

    def spec_disk(self, name="demo"):
        with open(os.path.join(self.m.APPS_DIR, name + ".json")) as fh:
            return json.load(fh)

    def restore(self, tid):
        with open(os.path.join(self.tmp, "restore.out"), "w") as fh, contextlib.redirect_stdout(fh):
            return self.m.trash_restore_entry(tid)

    def called(self, *argv):
        return list(argv) in self.sh_calls

    def fake_nginx(self, fail_when=None, watch=None):
        """`nginx` giả đứng đầu RUN_PATH: ghi mỗi lần gọi vào nginx.calls; fail_when="missing"/"present" làm nó lỗi khi file
        `watch` không có / đang có. nginx -t chạy thật qua run gốc, mọi lệnh nginx khác vẫn là đáp án đóng hộp."""
        m = self.m
        d = os.path.join(self.tmp, "fakebin")
        os.makedirs(d, exist_ok=True)
        self.nginx_log = os.path.join(self.tmp, "nginx.calls")
        cond = {"missing": '[ -e "%s" ] || fail=1' % watch, "present": '[ -e "%s" ] && fail=1' % watch, None: ""}[fail_when]
        put(os.path.join(d, "nginx"), '#!/bin/sh\necho "$@" >> %s\nfail=0\n%s\n[ $fail = 0 ] || { echo "nginx: [emerg] boom" >&2; exit 1; }\nexit 0\n'
            % (self.nginx_log, cond), 0o755)
        if d not in m.RUN_PATH:
            m.RUN_PATH = d + ":" + m.RUN_PATH
            base = m.run

            def run2(argv, timeout=20, check=False, merge=False):
                if argv[:2] == ["nginx", "-t"]:
                    return m._real_run(argv, timeout=timeout, check=check, merge=merge)
                return base(argv, timeout=timeout, check=check, merge=merge)

            m.run = run2

    def nginx_calls(self):
        return len(slurp(self.nginx_log, "r").splitlines()) if os.path.exists(self.nginx_log) else 0

    def systemctl_calls(self):
        return [c for c in self.sh_calls if c[0] == "systemctl"]

    def stage_left(self):
        d = self.m.TRASH_DIR + "/.stage"
        return sorted(os.listdir(d)) if os.path.isdir(d) else []

    def vhost(self, name="old.conf", adopted=False):
        f = vhost_file(os.path.join(self.m.NGX_AV, name), "/nowhere/site")
        if adopted:
            self.adopt(vhost=f)
        return f

    def craft(self, tid, members, path, typ="dir", app=None):
        """Mục thùng rác dựng tay (kiểm tra bản nén độc hại): tar.gz chứa đúng các tên trong members, manifest 0600."""
        m = self.m
        os.makedirs(m.TRASH_DIR, mode=0o700, exist_ok=True)
        with tarfile.open(os.path.join(m.TRASH_DIR, tid + ".tar.gz"), "w:gz") as t:
            for name in members:
                ti = tarfile.TarInfo(name)
                ti.size = 1
                t.addfile(ti, io.BytesIO(b"x"))
        meta = {"id": tid, "type": typ, "item_id": os.path.basename(path), "rule": "x", "app": app, "original_path": path,
                "uid": os.getuid(), "gid": os.getgid(), "mode": 0o755, "size": 1, "time": 1, "expires_at": 2 ** 40,
                "reason": "test", "spec_field": None}
        put(os.path.join(m.TRASH_DIR, tid + ".json"), json.dumps(meta), 0o600)



class Removal(RemovalBase):
    """Dọn unit, thư mục cũ, vhost: khóa app sở hữu, chặn cứng, đo site trước/sau, spec xoá cuối cùng, tự khôi phục
    khi site xấu đi, và giữ nguyên cặp cổng của app (blocker đã duyệt của kế hoạch 01-12)."""

    # ---- tracer: unit và thư mục cũ đi hết đường

    def test_unit_adopted_end_to_end_clears_only_adopt_unit_last(self):
        m = self.m
        f = self.adopted_unit()
        code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(f))
        self.assertTrue(self.called("systemctl", "daemon-reload"), self.sh_calls)
        self.assertTrue(any(c[:2] == ["systemctl", "reset-failed"] for c in self.sh_calls), self.sh_calls)
        self.assertEqual(self.adopt_block(), {"from": self.old, "unit": None, "vhost": None})
        ents = self.entries()
        self.assertEqual(len(ents), 1)
        self.assertIn("-unit-old-app.service", ents[0])
        with open(os.path.join(m.TRASH_DIR, ents[0])) as fh:
            meta = json.load(fh)
        self.assertEqual((meta["spec_field"], meta["spec_value"], meta["app"]), ("adopt.unit", "old-app.service", "demo"))
        order = [c[:2] for c in self.sh_calls if c[0] in ("systemctl", "nice")]
        self.assertLess(order.index(["nice", "-n"]), order.index(["systemctl", "daemon-reload"]), "nguồn bị xoá trước khi nạp lại systemd")

    def test_adopt_dir_end_to_end_clears_only_adopt_from(self):
        self.adopt(unit="old-app.service")
        os.chmod(self.old, 0o750)
        put(os.path.join(self.old, "backend", "main.py"), "print(1)\n", 0o640)
        self.repo()
        code, out = self.run_job("dir", "demo")
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(self.old))
        self.assertEqual(self.adopt_block(), {"from": None, "unit": "old-app.service", "vhost": None})
        ents = self.entries()
        self.assertEqual(len(ents), 1)
        self.assertIn("-dir-demo", ents[0])
        self.assertFalse(any(c[:2] == ["systemctl", "daemon-reload"] for c in self.sh_calls), "dir không cần nạp lại systemd")

    def test_unit_orphan_without_owner_leaves_every_spec_untouched(self):
        m = self.m
        unit_file(m, "old-app.service", wd=os.path.join(self.tmp, "gone"))
        write_spec(m, spec_copy(adopt=None), {"active": "r1"})
        before = self.spec_disk()
        code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.spec_disk(), before)
        self.assertTrue(self.called("systemctl", "daemon-reload"))
        self.assertEqual(len(self.entries()), 1)

    # ---- site xấu đi thì tự khôi phục

    def test_probe_worse_after_trash_restores_source_spec_and_fails(self):
        f = self.adopted_unit()
        os.chmod(f, 0o640)
        before_spec = self.spec_disk()
        self.codes = {"demo.example.com": ["200", "502"]}
        code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 1, out)
        self.assertIn("đổi từ 200 sang 502 sau khi dọn: đã khôi phục lại", out)
        self.assertTrue(os.path.isfile(f))
        self.assertEqual(stat.S_IMODE(os.stat(f).st_mode), 0o640)
        self.assertEqual(self.adopt_block()["unit"], "old-app.service")
        self.assertEqual(self.entries(), [])
        self.assertEqual(self.entries(".tar.gz"), [])
        self.assertEqual(self.spec_disk()["ports"], before_spec["ports"])

    def test_probe_not_worse_when_site_was_already_down(self):
        self.adopted_unit()
        self.codes = {"demo.example.com": ["502", "502"]}
        code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 0, out)

    # ---- blocker đã duyệt: ports giữ nguyên qua xoá và khôi phục

    def assertSameRender(self, a, b):
        m = self.m
        self.assertEqual(a["ports"], [8100, 8101])
        self.assertEqual(b["ports"], a["ports"])
        self.assertEqual(m.render_vhost(a, "20260101-000000-abcdef0", a["ports"][0]),
                         m.render_vhost(b, "20260101-000000-abcdef0", b["ports"][0]))
        self.assertEqual(m.render_unit(a), m.render_unit(b))

    def test_without_old_app_validate_would_move_the_ports(self):
        """Chứng minh rủi ro có thật: app_validate không có old cấp lại cặp cổng (mailchecker 8100/8101 → 8102/8103)."""
        self.adopted_unit()
        cur = self.m.load_spec("demo")
        self.assertEqual(self.m.app_validate(cur)["ports"], [8102, 8103])
        self.assertEqual(self.m.app_validate(cur, cur)["ports"], [8100, 8101])

    def test_ports_vhost_and_unit_are_identical_after_clear_and_after_restore_for_unit(self):
        m = self.m
        self.adopted_unit()
        before = m.load_spec("demo")
        code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 0, out)
        cleared = m.load_spec("demo")
        self.assertSameRender(before, cleared)
        self.assertEqual(self.spec_disk()["ports"], [8100, 8101])
        self.assertEqual(cleared, dict(before, adopt=dict(before["adopt"], unit=None)),
                         "ngoài adopt.unit, không trường nào của spec được đổi")
        self.restore(self.entries()[0][:-5])
        restored = m.load_spec("demo")
        self.assertSameRender(before, restored)
        self.assertEqual(restored, before)
        self.assertEqual(self.spec_disk()["ports"], [8100, 8101])

    def test_ports_vhost_and_unit_are_identical_after_clear_and_after_restore_for_dir(self):
        m = self.m
        self.adopt()
        put(os.path.join(self.old, "backend", "main.py"), "x")
        self.repo()
        before = m.load_spec("demo")
        code, out = self.run_job("dir", "demo")
        self.assertEqual(code, 0, out)
        cleared = m.load_spec("demo")
        self.assertSameRender(before, cleared)
        self.assertEqual(cleared, dict(before, adopt=dict(before["adopt"], **{"from": None})))
        self.restore(self.entries()[0][:-5])
        restored = m.load_spec("demo")
        self.assertSameRender(before, restored)
        self.assertEqual(restored, before)

    def test_adopt_spec_helper_passes_old_even_with_other_apps_present(self):
        m = self.m
        self.adopted_unit()
        write_spec(m, spec_copy(name="other", domain="other.example.com", ports=[8102, 8103], adopt=None), {"active": "r"})
        self.assertEqual(m._adopt_spec("demo", "unit", None)["ports"], [8100, 8101])
        self.assertEqual(m._adopt_spec("other", "unit", "x.service")["ports"], [8102, 8103])

    # ---- khóa app sở hữu

    def test_lock_names_carry_the_owner_app(self):
        m = self.m
        self.adopted_unit()
        self.assertEqual(m.lock_names("leftover-trash", ["dir", "demo"]), ["heavy", "app-demo"])
        self.assertEqual(m.lock_names("leftover-trash", ["unit", "old-app.service"]), ["heavy", "app-demo"])
        self.assertEqual(m.lock_names("leftover-trash", ["unit", "other.service"]), ["heavy"])
        self.assertEqual(m.lock_names("leftover-trash", ["backup", "baktest"]), ["heavy"])
        self.assertEqual(m.leftover_owner("backup", "demo"), None)

    def test_owner_changed_between_lock_and_job_fails_and_changes_nothing(self):
        m = self.m
        f = self.adopted_unit()
        with unittest.mock.patch.object(m, "leftover_owner", side_effect=["demo", None]):
            code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 1, out)
        self.assertIn("app sở hữu đã đổi trong lúc chạy", out)
        self.assertTrue(os.path.isfile(f))
        self.assertEqual(self.entries(), [])
        self.assertEqual(self.adopt_block()["unit"], "old-app.service")

    def test_job_runs_under_the_owner_lock_so_a_second_job_for_that_app_is_busy(self):
        m = self.m
        self.adopted_unit()
        held = m.try_lock("app-demo")
        try:
            code, out = self.run_job("unit", "old-app.service")
        finally:
            held.close()
        self.assertEqual(code, 1, out)
        self.assertIn("app demo", out)
        self.assertEqual(self.entries(), [])

    def test_second_trash_of_the_same_unit_fails_and_changes_nothing(self):
        self.adopted_unit()
        self.assertEqual(self.run_job("unit", "old-app.service")[0], 0)
        before = (self.entries(), self.spec_disk())
        code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 1, out)
        self.assertIn("không còn là mục còn sót", out)
        self.assertEqual((self.entries(), self.spec_disk()), before)

    def test_invalid_spec_refuses_before_anything_is_removed(self):
        m = self.m
        f = self.adopted_unit()
        d = self.spec_disk()
        d["domain"] = "not a domain"
        write_spec(m, d, {"active": "r", "adopted": 1})
        code, out = self.run_job("unit", "old-app.service")
        self.assertEqual(code, 1, out)
        self.assertTrue(os.path.isfile(f))
        self.assertEqual(self.entries(), [])

    # ---- leftover-delete (D-02): chỉ khi thùng rác hết chỗ, tên xác nhận do agent kiểm lại

    def test_delete_params_check(self):
        m = self.m
        chk = m.JOB_KINDS["leftover-delete"][0]
        for bad in ([], ["unit", "a.service"], ["unit", "a.service", "bad name"], ["unit", "a.service", "x", "y"],
                    ["nope", "a", "a"], ["unit", "a", "a"], ["dir", "a", "../a"]):
            with self.assertRaises(m.Fail, msg=bad):
                chk(list(bad))
        self.assertEqual(chk(["unit", "a.service", "a.service"]), ["unit", "a.service", "a.service"])
        self.assertTrue(m.JOB_KINDS["leftover-delete"][2])

    def delete(self, typ, ident, name):
        return self.run_job(typ, ident, name, kind="leftover-delete")

    def test_delete_refused_while_the_trash_has_room(self):
        f = self.adopted_unit()
        before = self.spec_disk()
        code, out = self.delete("unit", "old-app.service", "old-app.service")
        self.assertEqual(code, 1, out)
        self.assertIn("Thùng rác còn đủ chỗ", out)
        self.assertTrue(os.path.isfile(f))
        self.assertEqual(self.spec_disk(), before)
        self.assertEqual(self.sh_calls, [])

    def test_delete_with_no_room_and_right_name_removes_without_trash_entry(self):
        f = self.adopted_unit()
        self.m.trash_free = lambda: 1 << 20
        code, out = self.delete("unit", "old-app.service", "old-app.service")
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(f))
        self.assertEqual(self.entries() + self.entries(".tar.gz"), [])
        self.assertTrue(self.called("systemctl", "daemon-reload"))
        self.assertEqual(self.adopt_block(), {"from": self.old, "unit": None, "vhost": None})
        self.assertEqual(self.spec_disk()["ports"], [8100, 8101])

    def test_delete_with_wrong_name_changes_nothing(self):
        f = self.adopted_unit()
        self.m.trash_free = lambda: 1 << 20
        code, out = self.delete("unit", "old-app.service", "other.service")
        self.assertEqual(code, 1, out)
        self.assertIn("tên xác nhận không khớp", out)
        self.assertTrue(os.path.isfile(f))
        self.assertEqual(self.adopt_block()["unit"], "old-app.service")

    def test_delete_of_a_directory_uses_the_last_path_segment_and_rm_one_file_system(self):
        self.adopt()
        put(os.path.join(self.old, "backend", "main.py"), "x")
        self.repo()
        self.m.trash_free = lambda: 1 << 20
        code, out = self.delete("dir", "demo", "demo")   # id không phải đoạn cuối của đường dẫn
        self.assertEqual(code, 1, out)
        self.assertIn("tên xác nhận không khớp", out)
        self.assertTrue(os.path.isdir(self.old))
        code, out = self.delete("dir", "demo", os.path.basename(self.old))
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(self.old))
        self.assertIn(["nice", "-n", "19", "ionice", "-c3", "rm", "-rf", "--one-file-system", "--", self.old], self.sh_calls)
        self.assertEqual(self.adopt_block()["from"], None)
        self.assertEqual(self.entries(), [])

    def test_delete_of_a_blocked_item_is_refused_with_the_same_reasons(self):
        m = self.m
        d = os.path.join(m.BAK_ROOT, "baktest")
        f = put(os.path.join(d, "a.tar"), "x")
        p = subprocess.Popen(["sleep", "60"], cwd=d, stdin=subprocess.DEVNULL)
        self.addCleanup(p.wait)
        self.addCleanup(p.kill)
        m.trash_free = lambda: 1 << 20
        code, out = self.delete("backup", "baktest", "baktest")
        self.assertEqual(code, 1, out)
        self.assertIn("tiến trình %d" % p.pid, out)
        self.assertTrue(os.path.exists(f))

    def test_delete_with_a_worse_site_fails_loudly(self):
        f = self.adopted_unit()
        self.m.trash_free = lambda: 1 << 20
        self.codes = {"demo.example.com": ["200", "502"]}
        code, out = self.delete("unit", "old-app.service", "old-app.service")
        self.assertEqual(code, 1, out)
        self.assertIn("đổi từ 200 sang 502", out)
        self.assertFalse(os.path.exists(f), "xoá vĩnh viễn: không còn gì để khôi phục")

    def test_second_delete_of_the_same_unit_fails(self):
        self.adopted_unit()
        self.m.trash_free = lambda: 1 << 20
        self.assertEqual(self.delete("unit", "old-app.service", "old-app.service")[0], 0)
        code, out = self.delete("unit", "old-app.service", "old-app.service")
        self.assertEqual(code, 1, out)
        self.assertIn("không còn là mục còn sót", out)

    # ---- trash-restore

    def test_restore_job_params_and_lock(self):
        m = self.m
        self.adopt()
        put(os.path.join(self.old, "backend", "main.py"), "x")
        self.repo()
        self.assertEqual(self.run_job("dir", "demo")[0], 0)
        tid = self.entries()[0][:-5]
        chk = m.JOB_KINDS["trash-restore"][0]
        self.assertEqual(chk([tid]), [tid])
        for bad in ([], ["../x"], [tid, "x"], ["bad id"]):
            with self.assertRaises(m.Fail, msg=bad):
                chk(list(bad))
        self.assertTrue(m.JOB_KINDS["trash-restore"][2])
        self.assertEqual(m.lock_names("trash-restore", [tid]), ["heavy", "app-demo"])
        self.assertEqual(m.lock_names("trash-restore", ["20260101-000000-backup-nope"]), ["heavy"])

    def test_restore_of_a_directory_keeps_owner_mode_content_and_resets_the_spec_field(self):
        self.adopt(unit="old-app.service")
        put(os.path.join(self.old, "backend", "main.py"), "print(1)\n", 0o640)
        os.chmod(self.old, 0o750)
        st0 = os.stat(self.old)
        self.repo()
        self.assertEqual(self.run_job("dir", "demo")[0], 0)
        self.assertIsNone(self.adopt_block()["from"])
        tid = self.entries()[0][:-5]
        code, out = self.run_job(tid, kind="trash-restore")
        self.assertEqual(code, 0, out)
        self.assertIn("✔ đã khôi phục " + self.old, out)
        st1 = os.stat(self.old)
        self.assertEqual((stat.S_IMODE(st1.st_mode), st1.st_uid, st1.st_gid), (0o750, st0.st_uid, st0.st_gid))
        f = os.path.join(self.old, "backend", "main.py")
        self.assertEqual((slurp(f, "r"), stat.S_IMODE(os.stat(f).st_mode)), ("print(1)\n", 0o640))
        self.assertEqual(self.adopt_block()["from"], self.old)
        self.assertEqual(self.entries() + self.entries(".tar.gz"), [])

    def test_restore_refuses_when_the_original_path_exists_again(self):
        self.adopt()
        put(os.path.join(self.old, "backend", "main.py"), "x")
        self.repo()
        self.assertEqual(self.run_job("dir", "demo")[0], 0)
        tid = self.entries()[0][:-5]
        os.makedirs(self.old)
        marker = put(os.path.join(self.old, "marker"), "new")
        code, out = self.run_job(tid, kind="trash-restore")
        self.assertEqual(code, 1, out)
        self.assertIn("đã có lại", out)
        self.assertEqual(os.listdir(self.old), ["marker"])
        self.assertEqual(slurp(marker, "r"), "new")
        self.assertEqual(self.entries(), [tid + ".json"])

    def test_restore_of_a_unit_only_reloads_systemd_and_never_enables_or_starts(self):
        f = self.adopted_unit()
        self.assertEqual(self.run_job("unit", "old-app.service")[0], 0)
        self.sh_calls.clear()
        code, out = self.run_job(self.entries()[0][:-5], kind="trash-restore")
        self.assertEqual(code, 0, out)
        self.assertTrue(os.path.isfile(f))
        self.assertEqual(self.systemctl_calls(), [["systemctl", "daemon-reload"]])
        self.assertEqual(self.adopt_block()["unit"], "old-app.service")

    def test_restore_twice_fails_because_the_entry_is_gone(self):
        self.adopted_unit()
        self.assertEqual(self.run_job("unit", "old-app.service")[0], 0)
        tid = self.entries()[0][:-5]
        self.assertEqual(self.run_job(tid, kind="trash-restore")[0], 0)
        code, out = self.run_job(tid, kind="trash-restore")
        self.assertEqual(code, 1, out)
        self.assertIn("không có mục", out)

    def test_restore_refuses_archives_with_members_that_escape_the_item(self):
        m = self.m
        parent = os.path.join(self.home, "crafted")
        os.makedirs(parent)
        path = os.path.join(parent, "app")
        evil_abs = os.path.join(self.tmp, "abs-evil")
        cases = {"dotdot": ["app/f", "../evil"], "absolute": ["app/f", evil_abs], "outside": ["app/f", "other/x"],
                 "nested-dotdot": ["app/../../evil"], "sibling-prefix": ["app2/f"]}
        for i, (label, members) in enumerate(cases.items()):
            tid = "20261212-00000%d-dir-crafted" % i
            self.craft(tid, members, path)
            code, out = self.run_job(tid, kind="trash-restore")
            self.assertEqual(code, 1, (label, out))
            self.assertIn("không giải nén", out, label)
            self.assertFalse(os.path.lexists(path), label)
            self.assertEqual(os.listdir(parent), [], label)
            self.assertFalse(os.path.exists(os.path.join(self.home, "evil")), label)
            self.assertFalse(os.path.exists(evil_abs), label)
            self.assertTrue(os.path.exists(os.path.join(m.TRASH_DIR, tid + ".json")), "mục bị từ chối vẫn nằm trong thùng rác")

    def test_restore_refuses_a_manifest_path_inside_apps_root_or_outside_the_allowed_prefix(self):
        m = self.m
        os.makedirs(os.path.join(m.APPS_ROOT, "demo"))
        inside = os.path.join(m.APPS_ROOT, "demo", "old")
        self.craft("20261212-000001-dir-inside", ["old/f"], inside)
        code, out = self.run_job("20261212-000001-dir-inside", kind="trash-restore")
        self.assertEqual(code, 1, out)
        self.assertIn("hàng rào an toàn từ chối khôi phục", out)
        self.assertFalse(os.path.lexists(inside))
        outside = os.path.join(self.tmp, "elsewhere", "old")
        os.makedirs(os.path.dirname(outside))
        self.craft("20261212-000002-dir-outside", ["old/f"], outside)
        code, out = self.run_job("20261212-000002-dir-outside", kind="trash-restore")
        self.assertEqual(code, 1, out)
        self.assertFalse(os.path.lexists(outside))

    def test_restore_output_and_manifest_never_carry_file_content(self):
        self.adopt()
        put(os.path.join(self.old, "backend", "main.py"), "MARKER-RESTORE-CONTENT\n")
        self.repo()
        code, out = self.run_job("dir", "demo")
        self.assertEqual(code, 0, out)
        tid = self.entries()[0][:-5]
        with open(os.path.join(self.m.TRASH_DIR, tid + ".json")) as fh:
            man = fh.read()
        code, out2 = self.run_job(tid, kind="trash-restore")
        self.assertEqual(code, 0, out2)
        for text in (out, out2, man):
            self.assertNotIn("MARKER-RESTORE-CONTENT", text)


class Vhost(RemovalBase):
    """CORE-03: mọi thay đổi file vhost nginx đi qua ConfigTxn dưới config_lock (nginx -t, rồi reload, không restart)."""

    def test_params_accept_vhost_with_a_file_name(self):
        m = self.m
        chk = m.JOB_KINDS["leftover-trash"][0]
        self.assertEqual(chk(["vhost", "old.conf"]), ["vhost", "old.conf"])
        for bad in (["vhost", "../old.conf"], ["vhost", "a b"], ["vhost", ""], ["vhost", "-x"]):
            with self.assertRaises(m.Fail, msg=bad):
                chk(list(bad))

    def test_vhost_trash_goes_through_the_transaction_with_one_reload(self):
        m = self.m
        f = self.vhost()
        body = slurp(f)
        self.fake_nginx()
        code, out = self.run_job("vhost", "old.conf")
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(f))
        ents = self.entries()
        self.assertEqual(len(ents), 1)
        self.assertIn("-vhost-old.conf", ents[0])
        self.assertEqual(self.systemctl_calls(), [["systemctl", "reload", "nginx"]])
        self.assertEqual(self.nginx_calls(), 1)
        self.assertEqual(self.stage_left(), [])
        arc = os.path.join(m.TRASH_DIR, ents[0][:-5] + ".tar.gz")
        got = subprocess.run(["tar", "-xzOf", arc, "old.conf"], capture_output=True).stdout
        self.assertEqual(got, body, "bản nén phải chứa đúng file vhost")

    def test_vhost_trash_rolls_back_when_nginx_fails_after_the_file_is_gone(self):
        m = self.m
        f = self.vhost()
        body = slurp(f)
        mode = stat.S_IMODE(os.stat(f).st_mode)
        self.fake_nginx("missing", f)
        code, out = self.run_job("vhost", "old.conf")
        self.assertEqual(code, 1, out)
        self.assertIn("nginx báo lỗi sau khi gỡ vhost", out)
        self.assertEqual((slurp(f), stat.S_IMODE(os.stat(f).st_mode)), (body, mode))
        self.assertEqual(self.nginx_calls(), 2, "kiểm tra, rồi kiểm tra lại sau khi trả file")
        self.assertEqual(self.entries() + self.entries(".tar.gz") + self.entries(".part"), [])
        self.assertEqual(self.stage_left(), [])
        self.assertFalse(any(c[:2] == ["systemctl", "restart"] for c in self.sh_calls))
        self.assertEqual(self.systemctl_calls(), [])

    def test_vhost_adopted_trash_clears_adopt_vhost_and_restore_sets_it_back(self):
        f = self.vhost(adopted=True)
        self.fake_nginx()
        before = self.m.load_spec("demo")
        self.assertEqual(self.run_job("vhost", "old.conf")[0], 0)
        self.assertEqual(self.adopt_block(), {"from": self.old, "unit": None, "vhost": None})
        self.assertEqual(self.spec_disk()["ports"], [8100, 8101])
        code, out = self.run_job(self.entries()[0][:-5], kind="trash-restore")
        self.assertEqual(code, 0, out)
        self.assertTrue(os.path.isfile(f))
        self.assertEqual(self.m.load_spec("demo"), before)

    def test_vhost_restore_goes_through_the_transaction(self):
        f = self.vhost()
        body = slurp(f)
        mode = stat.S_IMODE(os.stat(f).st_mode)
        self.fake_nginx()
        self.assertEqual(self.run_job("vhost", "old.conf")[0], 0)
        self.sh_calls.clear()
        code, out = self.run_job(self.entries()[0][:-5], kind="trash-restore")
        self.assertEqual(code, 0, out)
        self.assertEqual((slurp(f), stat.S_IMODE(os.stat(f).st_mode)), (body, mode))
        self.assertEqual(self.systemctl_calls(), [["systemctl", "reload", "nginx"]])
        self.assertEqual(self.entries() + self.entries(".tar.gz"), [])
        self.assertEqual(self.stage_left(), [])

    def test_vhost_restore_with_failing_nginx_leaves_nothing_in_sites_available_and_keeps_the_entry(self):
        f = self.vhost()
        self.fake_nginx()
        self.assertEqual(self.run_job("vhost", "old.conf")[0], 0)
        tid = self.entries()[0][:-5]
        self.fake_nginx("present", f)
        code, out = self.run_job(tid, kind="trash-restore")
        self.assertEqual(code, 1, out)
        self.assertFalse(os.path.lexists(f))
        self.assertEqual(self.entries(), [tid + ".json"])
        self.assertEqual(self.entries(".tar.gz"), [tid + ".tar.gz"])
        self.assertEqual(self.stage_left(), [])

    def test_vhost_permanent_delete_uses_the_transaction_and_makes_no_trash_entry(self):
        f = self.vhost()
        self.fake_nginx()
        self.m.trash_free = lambda: 1 << 20
        code, out = self.run_job("vhost", "old.conf", "old.conf", kind="leftover-delete")
        self.assertEqual(code, 0, out)
        self.assertFalse(os.path.exists(f))
        self.assertEqual(self.systemctl_calls(), [["systemctl", "reload", "nginx"]])
        self.assertEqual(self.nginx_calls(), 1)
        self.assertEqual(self.entries() + self.entries(".tar.gz"), [])
        self.assertEqual(self.stage_left(), [])
        self.assertFalse(any(c[0] == "nice" and "rm" in c for c in self.sh_calls), "vhost không bị rm trực tiếp")

    def test_vhost_permanent_delete_rolls_back_when_nginx_fails(self):
        f = self.vhost()
        body = slurp(f)
        self.fake_nginx("missing", f)
        self.m.trash_free = lambda: 1 << 20
        code, out = self.run_job("vhost", "old.conf", "old.conf", kind="leftover-delete")
        self.assertEqual(code, 1, out)
        self.assertEqual(slurp(f), body)
        self.assertEqual(self.stage_left(), [])
        self.assertEqual(self.entries(), [])

    def test_no_code_path_writes_a_vhost_outside_the_transaction(self):
        """Mọi lần gỡ/khôi phục vhost phải đi qua vhost_move; mã nguồn không gọi shutil/os trực tiếp lên file nginx ở các hàm dọn."""
        import inspect
        m = self.m
        for fn in (m.job_leftover_trash, m.job_leftover_delete, m.trash_restore_entry):
            src = inspect.getsource(fn)
            self.assertIn("vhost_move(", src, fn.__name__)
        self.assertIn("ConfigTxn(nginx_test", inspect.getsource(m.vhost_move))
        self.assertIn("config_lock()", inspect.getsource(m.vhost_move))


class Trash(RemovalBase):
    """Xoá tay có gõ tên (D-02), tự dọn mục quá 7 ngày, và các cạnh lặp lại / song song (CLEAN-01, CLEAN-02)."""

    def entry(self, tid, expires=2 ** 40, name="app"):
        path = os.path.join(self.home, "crafted", name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.craft(tid, [name + "/f"], path)
        mf = os.path.join(self.m.TRASH_DIR, tid + ".json")
        meta = json.loads(slurp(mf, "r"))
        meta["expires_at"] = expires
        with open(mf, "w") as fh:
            json.dump(meta, fh)
        return tid

    def both(self, tid):
        d = self.m.TRASH_DIR
        return (os.path.exists(d + "/" + tid + ".tar.gz"), os.path.exists(d + "/" + tid + ".json"))

    # ---- trash-purge

    def test_purge_with_the_matching_name_deletes_archive_and_manifest(self):
        tid = self.entry("20261212-000000-dir-crafted")
        code, out = self.run_job(tid, "app", kind="trash-purge")
        self.assertEqual(code, 0, out)
        self.assertIn("✔ đã xoá vĩnh viễn " + tid, out)
        self.assertEqual(self.both(tid), (False, False))

    def test_purge_with_a_wrong_name_fails_and_keeps_both_files(self):
        tid = self.entry("20261212-000000-dir-crafted")
        for wrong in ("demo", "App", "crafted"):
            code, out = self.run_job(tid, wrong, kind="trash-purge")
            self.assertEqual(code, 1, out)
            self.assertIn("tên xác nhận không khớp", out)
            self.assertEqual(self.both(tid), (True, True))

    def test_purge_params_check(self):
        m = self.m
        chk = m.JOB_KINDS["trash-purge"][0]
        tid = "20261212-000000-dir-crafted"
        self.assertEqual(chk([tid, "app"]), [tid, "app"])
        for bad in ([], [tid], [tid, ""], [tid, "a b"], [tid, "../x"], ["bad id", "app"], ["../x", "app"], [tid, "app", "x"]):
            with self.assertRaises(m.Fail, msg=bad):
                chk(list(bad))

    def test_every_removal_kind_is_heavy(self):
        m = self.m
        for kind in ("leftover-trash", "leftover-delete", "trash-restore", "trash-purge"):
            self.assertTrue(m.JOB_KINDS[kind][2], kind)
            self.assertIn("heavy", m.lock_names(kind, {"leftover-trash": ["backup", "baktest"], "leftover-delete": ["backup", "baktest", "baktest"],
                                                      "trash-restore": ["20261212-000000-x"], "trash-purge": ["20261212-000000-x", "x"]}[kind]))

    def test_a_second_removal_is_refused_while_one_holds_heavy(self):
        m = self.m
        put(os.path.join(m.BAK_ROOT, "baktest", "a.tar"), "a")
        held = m.try_lock("heavy")
        try:
            for kind, params in (("leftover-trash", ["backup", "baktest"]), ("leftover-delete", ["backup", "baktest", "baktest"]),
                                 ("trash-restore", ["20261212-000000-x"]), ("trash-purge", ["20261212-000000-x", "x"])):
                with self.assertRaises(m.Busy, msg=kind):
                    m.lock_precheck(kind, params)
        finally:
            held.close()
        self.assertTrue(os.path.exists(os.path.join(m.BAK_ROOT, "baktest", "a.tar")))

    def test_config_lock_is_free_after_a_vhost_removal_so_it_was_never_nested(self):
        m = self.m
        vhost_file(os.path.join(m.NGX_AV, "old.conf"), "/nowhere/site")
        self.fake_nginx()
        self.assertEqual(self.run_job("vhost", "old.conf")[0], 0)
        with m.config_lock(timeout=1):   # nếu job còn giữ khóa cấu hình thì dòng này hết giờ chờ
            pass

    # ---- tự dọn mục quá 7 ngày

    def test_purge_expired_removes_old_entries_part_files_and_stage_dirs_only(self):
        m = self.m
        now = 2_000_000_000
        old = self.entry("20261212-000001-dir-old", expires=now - 1)
        new = self.entry("20261212-000002-dir-new", expires=now + 1)
        edge = self.entry("20261212-000003-dir-edge", expires=now)   # đúng giờ hết hạn: chưa quá hạn (< chứ không <=)
        junk = put(os.path.join(m.TRASH_DIR, "junk.json"), json.dumps({"expires_at": 1}), 0o600)
        broken = put(os.path.join(m.TRASH_DIR, "20261212-000004-dir-bad.json"), "{not json", 0o600)
        part_old = put(os.path.join(m.TRASH_DIR, "20261212-000005-dir-x.tar.gz.part"), "p", 0o600)
        part_new = put(os.path.join(m.TRASH_DIR, "20261212-000006-dir-y.tar.gz.part"), "p", 0o600)
        os.utime(part_old, (now - 90000, now - 90000))
        os.utime(part_new, (now - 100, now - 100))
        stage_old = os.path.join(m.TRASH_DIR, ".stage", "20261212-000007-vhost-z")
        stage_new = os.path.join(m.TRASH_DIR, ".stage", "20261212-000008-vhost-w")
        put(os.path.join(stage_old, "z.conf"), "x")
        put(os.path.join(stage_new, "w.conf"), "x")
        os.utime(stage_old, (now - 90000, now - 90000))
        os.utime(stage_new, (now - 100, now - 100))
        n = m.trash_purge_expired(now)
        self.assertEqual(n, 1)
        self.assertEqual(self.both(old), (False, False))
        self.assertEqual(self.both(new), (True, True))
        self.assertEqual(self.both(edge), (True, True))
        self.assertTrue(os.path.exists(junk) and os.path.exists(broken))
        self.assertFalse(os.path.exists(part_old))
        self.assertTrue(os.path.exists(part_new))
        self.assertFalse(os.path.exists(stage_old))
        self.assertTrue(os.path.exists(stage_new))
        self.assertEqual(m.trash_purge_expired(now), 0)

    def test_purge_expired_without_a_trash_dir_is_a_no_op(self):
        self.assertEqual(self.m.trash_purge_expired(), 0)

    def collect_stubs(self):
        m = self.m
        m.collect_sample = lambda prev: ({"t": 1_800_000_000}, {})
        m.run_alerts = lambda s, st: None
        self.purges = []
        m.trash_purge_expired = lambda now=None: self.purges.append(now) or 0

    def test_collect_purges_at_most_once_per_hour(self):
        m = self.m
        self.collect_stubs()
        self.assertEqual(m.cmd_collect([]), {"t": 1_800_000_000})
        self.assertEqual(len(self.purges), 1)
        st = json.loads(slurp(m.MON_STATE, "r"))
        self.assertIn("trash_purged", st)
        m.cmd_collect([])
        self.assertEqual(len(self.purges), 1, "chạy lại ngay thì không dọn nữa")
        st["trash_purged"] = int(time.time()) - 3700
        with open(m.MON_STATE, "w") as fh:
            json.dump(st, fh)
        m.cmd_collect([])
        self.assertEqual(len(self.purges), 2)

    def test_collect_survives_an_exception_inside_the_purge(self):
        m = self.m
        self.collect_stubs()

        def boom(now=None):
            raise OSError("đĩa lỗi")

        m.trash_purge_expired = boom
        self.assertEqual(m.cmd_collect([]), {"t": 1_800_000_000})
        self.assertTrue(os.path.exists(m.MON_STATE))

    def test_backup_all_purges_before_raising_for_failed_backups_and_never_masks_them(self):
        m = self.m
        m.all_specs = lambda: [{"name": "demo", "domain": "demo.example.com"}]

        def bad(name, pre=False):
            raise m.Fail("đĩa đầy")

        m.make_backup = bad
        calls = []
        m.trash_purge_expired = lambda now=None: calls.append(1) or 3
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), self.assertRaises(m.Fail) as cm:
            m.job_backup_all()
        self.assertEqual(calls, [1])
        self.assertIn("backup lỗi: demo", str(cm.exception))
        self.assertIn("▸ thùng rác: đã xoá 3 mục quá 7 ngày", buf.getvalue())

        def boom(now=None):
            raise OSError("x")

        m.trash_purge_expired = boom
        with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(m.Fail) as cm:
            m.job_backup_all()
        self.assertIn("backup lỗi: demo", str(cm.exception), "lỗi dọn thùng rác không được che lỗi backup")


if __name__ == "__main__":
    unittest.main()

# -*- coding: utf-8 -*-
"""Test hành vi của vpsctl (không phải golden): bộ nạp spec, nâng schema, từ chối spec mới hơn, caps.

Chạy cùng harness của test_golden: vpsctl được nạp như module, mọi đường dẫn trỏ vào thư mục tạm.
"""
import ast
import contextlib
import io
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


# ---- cổng AST: chỉ load_spec và spec_save được đọc file spec dưới APPS_DIR (CORE-02)

_READERS = ("load_spec", "spec_save")


def _mentions(node, tainted):
    """Biểu thức có dựng từ APPS_DIR (hoặc từ biến đã dựng từ APPS_DIR) mà không phải file *.state.* không."""
    names = {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}
    consts = [n.value for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
    if any(".state." in c for c in consts):
        return False
    return "APPS_DIR" in names or bool(names & tainted)


def _tainted_names(fn):
    """Biến trong hàm được gán/lặp từ biểu thức chạm APPS_DIR, lặp đến khi không thêm được nữa."""
    tainted = set()
    changed = True
    while changed:
        changed = False
        for n in ast.walk(fn):
            pairs = []
            if isinstance(n, ast.Assign):
                pairs = [(t, n.value) for t in n.targets]
            elif isinstance(n, (ast.For, ast.comprehension)):
                pairs = [(n.target, n.iter)]
            elif isinstance(n, ast.NamedExpr):
                pairs = [(n.target, n.value)]
            for tgt, val in pairs:
                if _mentions(val, tainted):
                    for t in ast.walk(tgt):
                        if isinstance(t, ast.Name) and t.id not in tainted:
                            tainted.add(t.id)
                            changed = True
    return tainted


def _is_write_mode(call):
    mode = call.args[1] if len(call.args) > 1 else None
    for kw in call.keywords:
        if kw.arg == "mode":
            mode = kw.value
    if mode is None:
        return False
    return isinstance(mode, ast.Constant) and isinstance(mode.value, str) and any(c in mode.value for c in "wax+")


def raw_spec_reads(source):
    """[(tên hàm, dòng)] của mọi chỗ đọc file spec dưới APPS_DIR ngoài load_spec/spec_save.
    Bắt read(), open() chế độ đọc, io.open/codecs.open và pathlib (Path(...).read_text/read_bytes/open)."""
    bad = set()
    for fn in ast.parse(source).body:
        if not isinstance(fn, ast.FunctionDef) or fn.name in _READERS:
            continue
        tainted = _tainted_names(fn)
        for c in ast.walk(fn):
            if not isinstance(c, ast.Call):
                continue
            f = c.func
            hit = False
            if isinstance(f, ast.Name) and f.id in ("read", "open") and c.args:
                hit = _mentions(c.args[0], tainted) and not (f.id == "open" and _is_write_mode(c))
            elif isinstance(f, ast.Attribute) and f.attr in ("open",) and isinstance(f.value, ast.Name) \
                    and f.value.id in ("io", "codecs") and c.args:
                hit = _mentions(c.args[0], tainted) and not _is_write_mode(c)
            elif isinstance(f, ast.Attribute) and f.attr in ("read_text", "read_bytes", "open") and _mentions(f.value, tainted):
                hit = not (f.attr == "open" and _is_write_mode(c))
            elif isinstance(f, ast.Name) and f.id in ("Path", "PurePath") and c.args and _mentions(c.args[0], tainted):
                hit = True   # dựng Path từ đường dẫn spec: coi là đọc, vì mọi đọc spec phải đi qua load_spec
            if hit:
                bad.add((fn.name, c.lineno))
    return sorted(bad)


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

    # ---- cổng AST

    def test_ast_gate_detects_each_read_style(self):
        """Cổng phải thật sự bắt được các kiểu đọc spec (kể cả pathlib), nếu không 0 vô nghĩa."""
        snippets = {
            "read": "def f():\n    return read(APPS_DIR + '/a.json')\n",
            "open": "def f():\n    with open(APPS_DIR + '/a.json') as fh:\n        return fh.read()\n",
            "loop": "def f():\n    for g in glob.glob(APPS_DIR + '/*.json'):\n        read(g)\n",
            "pathlib_read_text": "def f():\n    return Path(APPS_DIR, 'a.json').read_text()\n",
            "pathlib_var": "def f():\n    p = pathlib.Path(APPS_DIR) / 'a.json'\n    return p.read_bytes()\n",
            "pathlib_open": "def f():\n    p = Path(APPS_DIR + '/a.json')\n    return p.open().read()\n",
            "alias_chain": "def f():\n    a = APPS_DIR + '/x'\n    b = a + '.json'\n    return read(b)\n",
        }
        for label, src in snippets.items():
            self.assertTrue(raw_spec_reads(src), "cổng bỏ sót kiểu đọc: " + label)
        clean = {
            "state_file": "def f():\n    return read(APPS_DIR + '/a.state.json')\n",
            "write_open": "def f():\n    with open(APPS_DIR + '/a.json', 'w') as fh:\n        fh.write('x')\n",
            "loader": "def load_spec():\n    return read(APPS_DIR + '/a.json')\n",
            "spec_save": "def spec_save():\n    return read(APPS_DIR + '/a.json')\n",
            "other_path": "def f():\n    return read(KEYS_DIR + '/a.pub')\n",
        }
        for label, src in clean.items():
            self.assertEqual(raw_spec_reads(src), [], "cổng báo nhầm: " + label)

    def test_no_raw_spec_reads_outside_loader(self):
        with open(AGENT, encoding="utf-8") as fh:
            bad = raw_spec_reads(fh.read())
        self.assertEqual(bad, [], "còn chỗ đọc file spec không qua load_spec: %s" % (bad,))

    # ---- app_validate

    def _validate_input(self, **changes):
        d = spec_copy(**changes)
        d.pop("ports", None)
        return d

    def test_validate_emits_schema_and_runtime(self):
        m = self.m
        s = m.app_validate(self._validate_input(schema=2, runtime="node"))
        self.assertEqual(s["schema"], 2)
        self.assertEqual(s["runtime"], "python")
        st = m.app_validate(self._validate_input(python=None, proxy=[], build=None))
        self.assertEqual((st["schema"], st["runtime"]), (2, "static"))

    def test_validate_refuses_newer_or_bad_schema(self):
        m = self.m
        with self.assertRaises(m.Fail) as cx:
            m.app_validate(self._validate_input(schema=3))
        self.assertIn("schema 3", str(cx.exception))
        for bad in ("2", 0, 1.5, True):
            with self.assertRaises(m.Fail, msg=repr(bad)):
                m.app_validate(self._validate_input(schema=bad))
        self.assertEqual(m.app_validate(self._validate_input(schema=1))["schema"], 2)

    def test_validate_port_scan_survives_broken_specs(self):
        m = self.m
        write_spec(m, spec_copy(name="alpha", domain="alpha.example.com", ports=[8100, 8101]))
        write_spec(m, spec_copy(name="newer", domain="newer.example.com", schema=3, ports=[8102, 8103]))
        with open(os.path.join(m.APPS_DIR, "broken.json"), "w") as f:
            f.write("{hỏng")
        s = m.app_validate(self._validate_input(name="beta", domain="beta.example.com"))
        self.assertEqual(s["ports"], [8104, 8105], "cổng của spec mới hơn vẫn phải được tránh, spec hỏng bị bỏ qua")

    # ---- app-save

    def _save(self, d):
        m = self.m
        old_stdin = sys.stdin
        sys.stdin = io.StringIO(json.dumps(d))
        try:
            return m.cmd_app_save([])
        finally:
            sys.stdin = old_stdin

    def test_save_refuses_input_newer_schema(self):
        m = self.m
        with self.assertRaises(m.Fail) as cx:
            self._save(self._validate_input(schema=3))
        self.assertIn("schema 3", str(cx.exception))
        self.assertFalse(os.path.exists(os.path.join(m.APPS_DIR, "demo.json")))

    def test_save_refuses_to_overwrite_newer_on_disk(self):
        m = self.m
        write_spec(m, spec_copy(schema=3, extra_new_key=1))
        path = os.path.join(m.APPS_DIR, "demo.json")
        before = _bytes(path)
        with self.assertRaises(m.Fail) as cx:
            self._save(self._validate_input())
        self.assertIn("install-remote.sh", str(cx.exception))
        self.assertEqual(_bytes(path), before)
        self.assertFalse(os.path.exists(path + ".v1.bak"))

    def test_first_save_of_v1_keeps_v1_bak_once(self):
        m = self.m
        write_spec(m, spec_copy())
        path = os.path.join(m.APPS_DIR, "demo.json")
        original = _bytes(path)
        res = self._save(self._validate_input())
        self.assertFalse(res["created"])
        bak = path + ".v1.bak"
        self.assertEqual(_bytes(bak), original)
        with open(path) as f:
            self.assertEqual(json.load(f)["schema"], 2)
        os.utime(bak, (1000000000, 1000000000))
        mtime = os.stat(bak).st_mtime_ns
        self._save(self._validate_input(keep=5))
        self.assertEqual(_bytes(bak), original)
        self.assertEqual(os.stat(bak).st_mtime_ns, mtime)
        with open(path) as f:
            self.assertEqual(json.load(f)["keep"], 5)

    def test_save_new_app_has_no_bak_and_leaves_no_tmp(self):
        m = self.m
        res = self._save(self._validate_input())
        self.assertTrue(res["created"])
        files = sorted(os.listdir(m.APPS_DIR))
        self.assertEqual(files, ["demo.json"])
        self.assertEqual(oct(os.stat(m.APPS_DIR).st_mode & 0o777), "0o700")

    def test_save_domain_scan_skips_broken_specs(self):
        m = self.m
        with open(os.path.join(m.APPS_DIR if os.path.isdir(m.APPS_DIR) else self._mk(m), "broken.json"), "w") as f:
            f.write("{hỏng")
        write_spec(m, spec_copy(name="other", domain="other.example.com", schema=3, ports=[8110, 8111]))
        self._save(self._validate_input())   # không được vỡ vì spec hỏng/mới hơn
        with self.assertRaises(m.Fail) as cx:
            self._save(self._validate_input(name="third", domain="other.example.com"))
        self.assertIn("domain đã dùng cho app other", str(cx.exception))

    def _mk(self, m):
        os.makedirs(m.APPS_DIR, exist_ok=True)
        return m.APPS_DIR

    # ---- danh sách

    def test_apps_listing_tolerates_bad_specs(self):
        m = self.m
        write_spec(m, spec_copy())
        # spec mới hơn nhưng còn đủ khóa app_summary cần: vẫn hiện trong danh sách
        write_spec(m, spec_copy(name="future", domain="future.example.com", schema=3, python=None, proxy=[]))
        # spec mới hơn đổi hình dạng (thiếu khóa cũ) và spec hỏng JSON: vào "broken", danh sách không vỡ
        write_spec(m, {"name": "reshaped", "schema": 3, "domain": "reshaped.example.com", "kind": "node"})
        with open(os.path.join(m.APPS_DIR, "corrupt.json"), "w") as f:
            f.write("{hỏng")
        res = m.cmd_apps([])
        self.assertEqual([a["name"] for a in res["apps"]], ["demo", "future"])
        self.assertEqual(sorted(res["broken"]), ["corrupt", "reshaped"])

    def test_apps_empty_dir(self):
        res = self.m.cmd_apps([])
        self.assertEqual(res["apps"], [])
        self.assertEqual(res.get("broken", []), [])
        self.assertEqual(self.m.all_specs(), [])

    def test_app_get_tolerates_newer_spec(self):
        m = self.m
        write_spec(m, spec_copy(schema=3, python=None, proxy=[]))
        res = m.cmd_app_get(["demo"])
        self.assertEqual(res["spec"]["schema"], 3)

    def test_all_specs_sorted_and_skips_unreadable(self):
        m = self.m
        for n in ("zeta", "alpha", "mid"):
            write_spec(m, spec_copy(name=n, domain=n + ".example.com"), state={"active": None})
        with open(os.path.join(m.APPS_DIR, "bad.json"), "w") as f:
            f.write("{hỏng")
        write_spec(m, spec_copy(name="newer", domain="newer.example.com", schema=3))
        names = [s["name"] for s in m.all_specs()]
        self.assertEqual(names, ["alpha", "mid", "newer", "zeta"])
        self.assertNotIn("state", " ".join(names))
        res = m.cmd_apps([])
        self.assertEqual([a["name"] for a in res["apps"]], ["alpha", "mid", "newer", "zeta"])
        self.assertEqual(res["broken"], ["bad"])

    # ---- round trip

    def test_round_trip_renders_identical(self):
        m = self.m
        write_spec(m, spec_copy())
        before = m.load_spec("demo")
        vhost0 = m.render_vhost(before, "20260101-000000-abc1234", 8100)
        unit0 = m.render_unit(before)
        shown = m.cmd_app_get(["demo"])["spec"]
        d = dict(shown)
        d.pop("ports", None)
        old = m.load_spec("demo")
        s = m.app_validate(d, old)
        self.assertEqual(s["ports"], [8100, 8101])
        self._save(d)
        after = m.load_spec("demo")
        self.assertEqual(m.render_vhost(after, "20260101-000000-abc1234", 8100), vhost0)
        self.assertEqual(m.render_unit(after), unit0)
        self.assertEqual(m.spec_upgrade(after), after)


# ---- khóa heavy / app (CORE-05)

REL_LOCK = "20261211-120000-abc1234"


def _cli_dry(tmp, *argv):
    """Chạy `python3 vpsctl <argv>` như tiến trình job thật (DRY): trả (mã thoát, stdout+stderr)."""
    env = dict(os.environ)
    env.update({"VPSCTL_STATE": os.path.join(tmp, "st"), "VPSCTL_APPS_ROOT": os.path.join(tmp, "srv"),
                "VPSCTL_BACKUP_ROOT": os.path.join(tmp, "bak"), "VPSCTL_DRYRUN": "1", "PYTHONDONTWRITEBYTECODE": "1"})
    p = subprocess.run([sys.executable, AGENT] + list(argv), env=env, capture_output=True, text=True, timeout=60)
    return p.returncode, p.stdout + p.stderr


class Locks(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-locks-")
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.m = load_vpsctl(self.tmp)
        write_spec(self.m, spec_copy())

    def jobs(self):
        return sorted(glob_jobs(self.m.JOBS_DIR))

    def test_second_job_for_busy_app_is_refused_at_job_start(self):
        m = self.m
        held = m.try_lock("app-demo")
        res = m.main(["job-start", "app-activate", "demo", REL_LOCK])
        self.assertFalse(res["ok"], res)
        self.assertIn("Đang có thao tác khác chạy (app demo)", res["error"])
        self.assertEqual(self.jobs(), [], "bị từ chối thì không được tạo file job")
        held.close()
        res = m.main(["job-start", "app-activate", "demo", REL_LOCK])
        self.assertTrue(res["ok"], res)
        self.assertEqual(len(self.jobs()), 1)

    def test_run_refuses_across_processes_and_runs_after_release(self):
        m = self.m
        jid = "20261212-000000-abcd"
        held = m.try_lock("app-demo")
        code, out = _cli_dry(self.tmp, "_run", jid, "app-activate", "demo", REL_LOCK)
        self.assertEqual(code, 1, out)
        self.assertIn("✘ Đang có thao tác khác chạy (app demo)", out)
        held.close()
        code, out = _cli_dry(self.tmp, "_run", jid, "app-activate", "demo", REL_LOCK)
        self.assertEqual(code, 0, out)
        self.assertIn("✔ Xong", out)


    # ---- cờ heavy trong JOB_KINDS

    HEAVY = ("php-install", "php-ext", "redis-install", "pg-install", "fail2ban-install", "apt-update", "node-install",
             "uv-install", "app-prepare", "app-ci-deploy", "app-backup", "backup-all", "app-restore")
    LIGHT = ("app-activate", "app-init", "app-ssl", "app-delete", "app-adopt-cleanup", "php-tune")

    def test_every_job_kind_is_a_triple_with_bool_heavy(self):
        for kind, v in self.m.JOB_KINDS.items():
            self.assertEqual(len(v), 3, kind)
            self.assertIsInstance(v[2], bool, kind)

    def test_heavy_flags(self):
        for kind in self.HEAVY:
            self.assertTrue(self.m.JOB_KINDS[kind][2], kind + " phải là việc nặng")
        for kind in self.LIGHT:
            self.assertFalse(self.m.JOB_KINDS[kind][2], kind + " không phải việc nặng")

    def test_lock_names_order_heavy_then_app(self):
        self.assertEqual(self.m.lock_names("app-prepare", ["demo", "-", "-"]), ["heavy", "app-demo"])
        self.assertEqual(self.m.lock_names("app-activate", ["demo", REL_LOCK]), ["app-demo"])
        self.assertEqual(self.m.lock_names("php-install", ["8.3"]), ["heavy"])
        self.assertEqual(self.m.lock_names("swappiness", []), [])

    def test_heavy_busy_refuses_heavy_but_not_light_job(self):
        m = self.m
        held = m.try_lock("heavy")
        res = m.main(["job-start", "php-install", "8.3"])
        self.assertFalse(res["ok"], res)
        self.assertIn("Đang có thao tác khác chạy (việc nặng", res["error"])
        res = m.main(["job-start", "app-activate", "demo", REL_LOCK])
        self.assertTrue(res["ok"], "app-activate không nặng, app rảnh thì vẫn chạy: %s" % res)
        held.close()

    # ---- kernel nhả khóa khi tiến trình giữ bị giết

    def test_sigkill_of_holder_releases_lock_immediately(self):
        import signal
        os.makedirs(self.m.LOCK_DIR, mode=0o700, exist_ok=True)
        code = ("import fcntl,sys,time\n"
                "f=open(%r,'a+')\nfcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)\n"
                "print('ok',flush=True)\ntime.sleep(60)\n") % (os.path.join(self.m.LOCK_DIR, "app-demo.lock"),)
        child = subprocess.Popen([sys.executable, "-I", "-c", code], stdout=subprocess.PIPE, text=True)
        self.addCleanup(child.kill)
        self.addCleanup(child.stdout.close)
        self.assertEqual(child.stdout.readline().strip(), "ok")
        with self.assertRaises(self.m.Busy):
            self.m.try_lock("app-demo")
        child.send_signal(signal.SIGKILL)
        child.wait(timeout=10)
        self.m.try_lock("app-demo").close()

    # ---- không tự kẹt khi hàm job gọi lồng nhau

    def test_ci_deploy_function_does_not_self_deadlock_with_locks_held(self):
        import threading
        m = self.m
        held = [m.try_lock("heavy"), m.try_lock("app-demo")]
        err = []

        def go():
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    m.job_app_ci_deploy("demo", "0123456789abcdef0123456789abcdef01234567")
            except Exception as e:   # noqa: BLE001
                err.append(e)

        t = threading.Thread(target=go, daemon=True)
        t.start()
        t.join(10)
        self.assertFalse(t.is_alive(), "job_app_ci_deploy kẹt khi harness đang giữ heavy + app-demo")
        self.assertEqual(err, [])
        for f in held:
            f.close()

    # ---- CI: pre-check trước khi ghi artifact, mỗi commit một file

    SHA = "0123456789abcdef0123456789abcdef01234567"

    def test_ci_upload_path_is_per_commit(self):
        m = self.m
        p = m.ci_upload_path("demo", self.SHA)
        self.assertTrue(p.endswith("demo-%s.upload.tar.gz" % self.SHA[:12]), p)
        self.assertNotEqual(p, m.ci_upload_path("demo", "f" * 40))
        self.assertEqual(os.path.dirname(p), m.CI_DIR)

    def _ci(self, *args, data=b""):
        m = self.m
        old_in, old_out = sys.stdin, sys.stdout
        sys.stdin = io.TextIOWrapper(io.BytesIO(data))
        buf = io.StringIO()
        sys.stdout = buf
        try:
            try:
                m.cmd_ci(list(args))
            except SystemExit as e:
                return e.code, buf.getvalue()
            return None, buf.getvalue()
        finally:
            sys.stdin, sys.stdout = old_in, old_out

    def test_ci_deploy_refused_before_upload_written_when_app_busy(self):
        m = self.m
        write_spec(m, spec_copy(build={"where": "local", "dir": "frontend", "cmd": "pnpm run build",
                                       "out": "frontend/dist", "env_files": []}))
        held = m.try_lock("app-demo")
        code, out = self._ci("demo", "deploy " + self.SHA, data=b"x" * 64)
        self.assertEqual(code, 1, out)
        self.assertIn("✘ Đang có thao tác khác chạy (app demo)", out)
        self.assertEqual([f for f in (os.listdir(m.CI_DIR) if os.path.isdir(m.CI_DIR) else []) if "upload" in f], [])
        held.close()

    def test_ci_deploy_removes_upload_when_job_start_fails(self):
        m = self.m
        write_spec(m, spec_copy(build={"where": "local", "dir": "frontend", "cmd": "pnpm run build",
                                       "out": "frontend/dist", "env_files": []}))

        def boom(argv, timeout=20, check=False, merge=False):
            if argv and argv[0] == "systemd-run":
                raise m.Fail("systemd-run lỗi")
            return 0, ""

        m.run = boom
        code, out = self._ci("demo", "deploy " + self.SHA, data=b"x" * 64)
        self.assertEqual(code, 1, out)
        self.assertEqual([f for f in os.listdir(m.CI_DIR) if "upload" in f], [], "job-start lỗi thì phải xóa file upload")

    def test_ci_deploy_job_reads_and_removes_the_per_commit_upload(self):
        m = self.m
        write_spec(m, spec_copy(build={"where": "local", "dir": "frontend", "cmd": "pnpm run build",
                                       "out": "frontend/dist", "env_files": []}))
        m.DRY = False
        m.git_fetch = lambda s: os.path.join(self.tmp, "repo.git")
        m.job_app_prepare = lambda name, ref, opt: REL_LOCK
        m.job_app_activate = lambda name, rel: None
        got = []
        m.install_static = lambda s, rel, data: got.append(data) or {"files": 1, "bytes": 1}
        os.makedirs(m.CI_DIR, mode=0o700, exist_ok=True)
        up = m.ci_upload_path("demo", self.SHA)
        other = m.ci_upload_path("demo", "f" * 40)
        for path, body in ((up, b"mine"), (other, b"theirs")):
            with open(path, "wb") as f:
                f.write(body)
        with contextlib.redirect_stdout(io.StringIO()):
            m.job_app_ci_deploy("demo", self.SHA)
        self.assertEqual(got, [b"mine"])
        self.assertFalse(os.path.exists(up))
        self.assertTrue(os.path.exists(other), "artifact của commit khác không được đụng tới")


def glob_jobs(d):
    return [f for f in os.listdir(d) if f.endswith(".json")] if os.path.isdir(d) else []


if __name__ == "__main__":
    unittest.main()

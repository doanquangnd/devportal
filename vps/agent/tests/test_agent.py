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
import types
import unittest
import unittest.mock

from vpsctl_harness import AGENT, MAILCHECKER_LIKE, capture, load_vpsctl, spec_copy, write_spec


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
        self.assertEqual(res["version"], "0.10.0")
        self.assertIn("calls", res["features"])
        self.assertEqual(res["schema"], 2)
        self.assertEqual(res["types"], ["static", "python"])
        self.assertEqual(res["drivers"], ["static", "python"])

    def test_status_carries_caps(self):
        # cmd_status đọc /proc và chạy lệnh hệ thống nên không gọi thật: kiểm agent_caps và mã nguồn cmd_status
        caps = self.m.agent_caps()
        self.assertEqual(set(caps), {"version", "schema", "types", "drivers", "features"})
        with open(AGENT, encoding="utf-8") as fh:
            src = fh.read()
        status_src = src[src.index("def cmd_status"):src.index("# ---------------------------------------------------------------- inventory")]
        for key in ('"schema"', '"types"', '"drivers"', '"version"', '"features"'):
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



# ---- dấu deploy theo app: khóa cả chuỗi prepare → build local → upload → activate (CORE-05, chủ dự án quyết định)

TOKEN_A = "@dc." + "a" * 16
TOKEN_B = "@dc." + "b" * 16
BUSY_DEPLOY = "Đang có thao tác khác chạy (deploy app demo)"


class DeployMarker(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-deploy-")
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.m = load_vpsctl(self.tmp)
        write_spec(self.m, spec_copy())

    def marker(self):
        return self.m.deploy_marker("demo")

    def start(self, kind, *params, token=None):
        return self.m.main(["job-start", kind, *params] + ([token] if token else []))

    def run_job(self, kind, *params, token=None):
        """cmd__run trong tiến trình: trả (mã thoát, stdout)."""
        buf = io.StringIO()
        code = None
        with contextlib.redirect_stdout(buf):
            try:
                self.m.cmd__run(["20261212-000000-abcd", kind, *params] + ([token] if token else []))
            except SystemExit as e:
                code = e.code
        return code, buf.getvalue()

    def jobs(self):
        return glob_jobs(self.m.JOBS_DIR)

    # ---- chuỗi giữ dấu từ prepare tới activate

    def test_first_prepare_of_a_chain_sets_marker_and_second_chain_is_refused(self):
        m = self.m
        res = self.start("app-prepare", "demo", "-", "-", token=TOKEN_A)
        self.assertTrue(res["ok"], res)
        d = self.marker()
        self.assertEqual(d["token"], TOKEN_A)
        self.assertGreater(d["expires"], time_now() + m.DEPLOY_TTL - 60)
        n = len(self.jobs())
        res = self.start("app-prepare", "demo", "-", "-", token=TOKEN_B)
        self.assertFalse(res["ok"], res)
        self.assertIn(BUSY_DEPLOY, res["error"])
        self.assertEqual(len(self.jobs()), n, "bị từ chối thì không tạo job")
        self.assertEqual(self.marker()["token"], TOKEN_A, "dấu của chuỗi A không bị chuỗi B đụng tới")

    def test_token_travels_to_the_run_process_but_not_into_job_params(self):
        m = self.m
        self.assertTrue(self.start("app-prepare", "demo", "-", "-", token=TOKEN_A)["ok"])
        call = [c for c in m.run_calls if c and c[0] == "systemd-run"][-1]
        self.assertEqual(call[-1], TOKEN_A)
        meta = _jload(os.path.join(m.JOBS_DIR, self.jobs()[0]))
        self.assertEqual(meta["params"], ["demo", "-", "-"], "token không nằm trong tham số job")

    def test_gap_between_jobs_is_covered_hold_upload_and_ci_are_refused(self):
        m = self.m
        self.assertTrue(self.start("app-prepare", "demo", "-", "-", token=TOKEN_A)["ok"])   # job xong, không còn flock
        res = m.main(["deploy-hold", "demo", TOKEN_B])
        self.assertFalse(res["ok"], res)
        self.assertIn(BUSY_DEPLOY, res["error"])
        res = m.main(["app-upload", "demo", REL_LOCK, TOKEN_B])
        self.assertFalse(res["ok"], res)
        self.assertIn(BUSY_DEPLOY, res["error"])
        res = m.main(["app-upload", "demo", REL_LOCK, TOKEN_A])
        self.assertNotIn("Đang có thao tác khác chạy", res.get("error", ""), "chuỗi chủ của dấu đi tiếp được")

    def test_upload_without_token_is_refused_while_a_chain_holds_the_app(self):
        self.assertTrue(self.start("app-prepare", "demo", "-", "-", token=TOKEN_A)["ok"])
        res = self.m.main(["app-upload", "demo", REL_LOCK])
        self.assertIn(BUSY_DEPLOY, res["error"])

    def test_ci_deploy_is_refused_mid_chain_before_upload_is_written(self):
        m = self.m
        write_spec(m, spec_copy(build={"where": "local", "dir": "frontend", "cmd": "pnpm run build",
                                       "out": "frontend/dist", "env_files": []}))
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        old_in, old_out = sys.stdin, sys.stdout
        sys.stdin = io.TextIOWrapper(io.BytesIO(b"x" * 64))
        sys.stdout = buf = io.StringIO()
        try:
            with self.assertRaises(SystemExit) as cm:
                m.cmd_ci(["demo", "deploy " + "0123456789abcdef0123456789abcdef01234567"])
        finally:
            sys.stdin, sys.stdout = old_in, old_out
        self.assertEqual(cm.exception.code, 1)
        self.assertIn("✘ " + BUSY_DEPLOY, buf.getvalue())
        self.assertEqual([f for f in (os.listdir(m.CI_DIR) if os.path.isdir(m.CI_DIR) else []) if "upload" in f], [])
        self.assertEqual(self.marker()["token"], TOKEN_A)

    def test_other_app_jobs_are_refused_mid_chain_but_other_apps_are_not(self):
        m = self.m
        write_spec(m, spec_copy(name="other", user="app-other", domain="other.example.com", ports=[8102, 8103]))
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        for kind, params in (("app-activate", [REL_LOCK]), ("app-backup", []), ("app-ssl", [])):
            res = self.start(kind, "demo", *params)
            self.assertFalse(res["ok"], kind)
            self.assertIn(BUSY_DEPLOY, res["error"], kind)
        self.assertTrue(self.start("app-activate", "other", REL_LOCK)["ok"], "app khác không bị chặn")

    def test_same_chain_continues_with_activate(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        self.assertTrue(self.start("app-activate", "demo", REL_LOCK, token=TOKEN_A)["ok"])

    def test_legacy_caller_without_token_sets_no_marker_but_honours_one(self):
        m = self.m
        self.assertTrue(self.start("app-prepare", "demo", "-", "-")["ok"])
        self.assertIsNone(self.marker())
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        self.assertIn(BUSY_DEPLOY, self.start("app-prepare", "demo", "-", "-")["error"])

    def test_ci_deploy_job_takes_its_own_marker_even_without_token(self):
        m = self.m
        sha = "0123456789abcdef0123456789abcdef01234567"
        self.assertTrue(self.start("app-ci-deploy", "demo", sha)["ok"])
        d = self.marker()
        self.assertTrue(d and m.RE_CHAIN.match(d["token"]))
        call = [c for c in m.run_calls if c and c[0] == "systemd-run"][-1]
        self.assertEqual(call[-1], d["token"], "token tự sinh phải tới được tiến trình _run để nhả")

    # ---- hết hạn (không kẹt mãi)

    def test_marker_expires(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        self.assertIn(BUSY_DEPLOY, self.start("app-prepare", "demo", "-", "-", token=TOKEN_B)["error"])
        path = m.LOCK_DIR + "/deploy-demo.json"
        d = _jload(path)
        d["expires"] = time_now() - 1
        _jdump(path, d)
        self.assertIsNone(self.marker(), "hết hạn thì coi như không có")
        self.assertTrue(self.start("app-prepare", "demo", "-", "-", token=TOKEN_B)["ok"])
        self.assertEqual(self.marker()["token"], TOKEN_B)

    def test_each_step_refreshes_expiry(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        path = m.LOCK_DIR + "/deploy-demo.json"
        d = _jload(path)
        d["expires"] = time_now() + 5
        _jdump(path, d)
        self.assertTrue(self.start("app-activate", "demo", REL_LOCK, token=TOKEN_A)["ok"])
        self.assertGreater(self.marker()["expires"], time_now() + m.DEPLOY_TTL - 60)

    def test_corrupt_marker_file_counts_as_free(self):
        m = self.m
        os.makedirs(m.LOCK_DIR, mode=0o700, exist_ok=True)
        with open(m.LOCK_DIR + "/deploy-demo.json", "w") as f:
            f.write("{not json")
        self.assertIsNone(self.marker())
        self.assertTrue(self.start("app-prepare", "demo", "-", "-", token=TOKEN_A)["ok"])

    # ---- nhả khi chuỗi hỏng hoặc xong

    def test_explicit_release_needs_the_matching_token(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        self.assertEqual(m.main(["deploy-release", "demo", TOKEN_B])["released"], False)
        self.assertEqual(self.marker()["token"], TOKEN_A)
        self.assertEqual(m.main(["deploy-release", "demo", TOKEN_A])["released"], True)
        self.assertIsNone(self.marker())
        self.assertEqual(m.main(["deploy-release", "demo", TOKEN_A])["released"], False, "nhả hai lần không lỗi")
        self.assertTrue(self.start("app-prepare", "demo", "-", "-", token=TOKEN_B)["ok"])

    def test_hold_command_sets_marker_and_validates_arguments(self):
        m = self.m
        self.assertTrue(m.main(["deploy-hold", "demo", TOKEN_A])["ok"])
        self.assertEqual(self.marker()["token"], TOKEN_A)
        self.assertFalse(m.main(["deploy-hold", "demo", "khong-phai-token"])["ok"])
        self.assertFalse(m.main(["deploy-hold", "khong-co", TOKEN_A])["ok"])
        self.assertFalse(m.main(["deploy-release", "demo"])["ok"])

    def test_hold_is_refused_while_a_job_of_the_app_runs(self):
        held = self.m.try_lock("app-demo")
        res = self.m.main(["deploy-hold", "demo", TOKEN_A])
        held.close()
        self.assertIn("Đang có thao tác khác chạy (app demo)", res["error"])
        self.assertIsNone(self.marker())

    def test_failed_prepare_releases_marker_successful_prepare_keeps_it(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        m.JOB_FUNCS["app-prepare"] = lambda *a: print("::release " + REL_LOCK)
        code, out = self.run_job("app-prepare", "demo", "-", "-", token=TOKEN_A)
        self.assertEqual(code, 0, out)
        self.assertEqual(self.marker()["token"], TOKEN_A, "prepare xong: chuỗi còn build/upload/activate")

        def boom(*a):
            raise m.Fail("git hỏng")

        m.JOB_FUNCS["app-prepare"] = boom
        code, out = self.run_job("app-prepare", "demo", "-", "-", token=TOKEN_A)
        self.assertEqual(code, 1, out)
        self.assertIsNone(self.marker(), "prepare lỗi: chuỗi chết, nhả dấu")

    def test_activate_releases_marker_on_success_and_on_failure(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        code, out = self.run_job("app-activate", "demo", REL_LOCK, token=TOKEN_A)
        self.assertEqual(code, 0, out)
        self.assertIsNone(self.marker())
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")

        def boom(*a):
            raise m.Fail("health không đạt")

        m.JOB_FUNCS["app-activate"] = boom
        code, out = self.run_job("app-activate", "demo", REL_LOCK, token=TOKEN_A)
        self.assertEqual(code, 1, out)
        self.assertIsNone(self.marker(), "activate (kể cả rollback) xong là hết chuỗi")

    def test_unexpected_error_in_job_still_releases(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_A, "app-prepare")
        m.JOB_FUNCS["app-activate"] = lambda *a: 1 / 0
        code, out = self.run_job("app-activate", "demo", REL_LOCK, token=TOKEN_A)
        self.assertEqual(code, 2, out)
        self.assertIsNone(self.marker())

    def test_run_refused_by_foreign_marker_leaves_foreign_marker(self):
        m = self.m
        m.deploy_acquire("demo", TOKEN_B, "app-prepare")
        code, out = self.run_job("app-activate", "demo", REL_LOCK, token=TOKEN_A)
        self.assertEqual(code, 1, out)
        self.assertIn("✘ " + BUSY_DEPLOY, out)
        self.assertEqual(self.marker()["token"], TOKEN_B)

    def test_ci_deploy_run_releases_marker_it_took(self):
        m = self.m
        sha = "0123456789abcdef0123456789abcdef01234567"
        m.JOB_FUNCS["app-ci-deploy"] = lambda *a: None
        code, out = self.run_job("app-ci-deploy", "demo", sha)
        self.assertEqual(code, 0, out)
        self.assertIsNone(self.marker())

    def test_job_start_failure_releases_marker(self):
        m = self.m

        def boom(argv, timeout=20, check=False, merge=False):
            if argv and argv[0] == "systemd-run":
                raise m.Fail("systemd-run lỗi")
            return 0, ""

        m.run = boom
        res = self.start("app-prepare", "demo", "-", "-", token=TOKEN_A)
        self.assertFalse(res["ok"])
        self.assertIsNone(self.marker())

    def test_ci_job_start_failure_releases_marker(self):
        m = self.m
        write_spec(m, spec_copy(build={"where": "local", "dir": "frontend", "cmd": "pnpm run build",
                                       "out": "frontend/dist", "env_files": []}))

        def boom(argv, timeout=20, check=False, merge=False):
            if argv and argv[0] == "systemd-run":
                raise m.Fail("systemd-run lỗi")
            return 0, ""

        m.run = boom
        old_in, old_out = sys.stdin, sys.stdout
        sys.stdin = io.TextIOWrapper(io.BytesIO(b"x" * 64))
        sys.stdout = io.StringIO()
        try:
            with self.assertRaises(SystemExit):
                m.cmd_ci(["demo", "deploy " + "0123456789abcdef0123456789abcdef01234567"])
        finally:
            sys.stdin, sys.stdout = old_in, old_out
        self.assertIsNone(self.marker())

    # ---- tiến trình thật

    def test_cli_chain_hold_second_refused_release(self):
        a = _cli(self.tmp, "deploy-hold", "demo", TOKEN_A)
        self.assertTrue(a["ok"], a)
        b = _cli(self.tmp, "deploy-hold", "demo", TOKEN_B)
        self.assertFalse(b["ok"])
        self.assertIn(BUSY_DEPLOY, b["error"])
        self.assertTrue(_cli(self.tmp, "deploy-release", "demo", TOKEN_A)["released"])
        self.assertTrue(_cli(self.tmp, "deploy-hold", "demo", TOKEN_B)["ok"])

    def test_run_process_releases_marker_after_activate(self):
        a = _cli(self.tmp, "deploy-hold", "demo", TOKEN_A)
        self.assertTrue(a["ok"], a)
        code, out = _cli_dry(self.tmp, "_run", "20261212-000000-abcd", "app-activate", "demo", REL_LOCK, TOKEN_A)
        self.assertEqual(code, 0, out)
        self.assertTrue(_cli(self.tmp, "deploy-hold", "demo", TOKEN_B)["ok"], "chuỗi A xong: chuỗi B vào được")

    def test_exit_file_appears_only_after_locks_are_free(self):
        """Dashboard thấy .exit rồi gửi bước kế tiếp ngay: lúc đó khóa app phải đã nhả."""
        m = self.m
        m.DRY = False
        seen = []
        real_open = open

        def spy(path, *a, **k):
            if str(path).endswith(".exit"):
                try:
                    m.try_lock("app-demo").close()
                    seen.append("free")
                except m.Busy:
                    seen.append("held")
            return real_open(path, *a, **k)

        m.JOB_FUNCS["app-activate"] = lambda *a: None
        os.makedirs(m.JOBS_DIR, exist_ok=True)
        import builtins
        orig = builtins.open
        builtins.open = spy
        try:
            self.run_job("app-activate", "demo", REL_LOCK)
        finally:
            builtins.open = orig
        self.assertEqual(seen, ["free"])


def time_now():
    import time
    return time.time()


def _jload(path):
    with open(path) as f:
        return json.load(f)


def _jdump(path, d):
    with open(path, "w") as f:
        json.dump(d, f)


def glob_jobs(d):
    return [f for f in os.listdir(d) if f.endswith(".json")] if os.path.isdir(d) else []


# ---- CORE-03: giao dịch cấu hình nginx / php-fpm (ghi → kiểm tra → reload, lỗi thì trả lại và kiểm tra lại)

class ConfigGuard(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-cfg-")
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.m = load_vpsctl(self.tmp)
        self.m.DRY = False
        self.cfg = os.path.join(self.tmp, "cfg")
        os.makedirs(self.cfg)
        self.sh_calls = []

        def fake_sh(argv, check=True, env=None, cwd=None):
            self.sh_calls.append(list(argv))
            return self.sh_rc(argv)

        self.sh_rc = lambda argv: 0
        self.m.sh = fake_sh
        self.orig_run_path = self.m.RUN_PATH
        self.addCleanup(setattr, self.m, "RUN_PATH", self.orig_run_path)
        self.addCleanup(setattr, self.m, "run", self.m.run)
        self.devnull = contextlib.redirect_stdout(io.StringIO())
        self.devnull.__enter__()
        self.addCleanup(self.devnull.__exit__, None, None, None)

    def path(self, name):
        return os.path.join(self.cfg, name)

    def put(self, name, text):
        with open(self.path(name), "w") as f:
            f.write(text)
        return self.path(name)

    def systemctl_verbs(self):
        return [c[1] for c in self.sh_calls if c[:1] == ["systemctl"]]

    def failing_test(self, files, calls):
        """Hàm kiểm tra giả: lỗi khi một file bất kỳ có chữ BROKEN."""
        def test():
            calls.append({p: _bytes(p) if os.path.exists(p) else None for p in files})
            for p in files:
                if os.path.exists(p) and b"BROKEN" in _bytes(p):
                    raise self.m.Fail("lỗi giả: %s hỏng" % os.path.basename(p))
        return test

    # -- giao dịch với hàm kiểm tra giả

    def test_failed_test_restores_original_bytes_and_retests(self):
        f = self.put("a.conf", "good\n")
        calls = []
        txn = self.m.ConfigTxn(self.failing_test([f], calls), "nginx")
        txn.write(f, "BROKEN\n")
        with self.assertRaises(self.m.Fail) as cm:
            txn.apply()
        self.assertIn("lỗi giả", str(cm.exception))
        self.assertEqual(_bytes(f), b"good\n")
        self.assertEqual(len(calls), 2)               # test, rồi test lại cây đã khôi phục
        self.assertEqual(calls[1][f], b"good\n")
        self.assertEqual(self.systemctl_verbs(), [])  # chưa reload khi test lỗi

    def test_restore_keeps_file_mode(self):
        f = self.put("a.conf", "good\n")
        os.chmod(f, 0o640)
        txn = self.m.ConfigTxn(self.failing_test([f], []), "nginx")
        txn.write(f, "BROKEN\n", 0o644)
        with self.assertRaises(self.m.Fail):
            txn.apply()
        self.assertEqual(os.stat(f).st_mode & 0o777, 0o640)

    def test_new_file_is_removed_when_test_fails(self):
        f = self.path("new.conf")
        txn = self.m.ConfigTxn(self.failing_test([f], []), "nginx")
        txn.write(f, "BROKEN\n")
        with self.assertRaises(self.m.Fail):
            txn.apply()
        self.assertFalse(os.path.lexists(f))
        self.assertEqual(os.listdir(self.cfg), [])    # cũng không để lại file .vpsctl-tmp

    def test_link_and_move_aside_are_undone(self):
        vf = self.put("avail.conf", "BROKEN\n")
        old = self.put("old.conf", "old vhost\n")
        ln = self.path("enabled.conf")
        dest = os.path.join(self.cfg, "bak", "old-av-old.conf")
        txn = self.m.ConfigTxn(self.failing_test([vf], []), "nginx")
        txn.link(ln, vf)
        txn.move_aside(old, dest, "▸ gỡ vhost cũ")
        self.assertTrue(os.path.islink(ln))
        self.assertFalse(os.path.exists(old))
        self.assertTrue(os.path.exists(dest))
        with self.assertRaises(self.m.Fail):
            txn.apply()
        self.assertFalse(os.path.lexists(ln))
        self.assertEqual(_bytes(old), b"old vhost\n")
        self.assertFalse(os.path.exists(dest))

    def test_reload_failure_rolls_back_and_reloads_again(self):
        f = self.put("a.conf", "good\n")
        self.sh_rc = lambda argv: 1 if len(self.sh_calls) == 1 else 0   # reload đầu tiên lỗi
        calls = []
        txn = self.m.ConfigTxn(self.failing_test([f], calls), "nginx")
        txn.write(f, "new but valid\n")
        with self.assertRaises(self.m.Fail) as cm:
            txn.apply()
        self.assertIn("reload nginx lỗi", str(cm.exception))
        self.assertEqual(_bytes(f), b"good\n")
        self.assertEqual(len(calls), 2)                                  # test trước reload + test sau khi trả lại
        self.assertEqual([c[1:] for c in self.sh_calls], [["reload", "nginx"], ["reload", "nginx"]])

    def test_two_writes_to_one_path_roll_back_to_pre_transaction_bytes(self):
        f = self.put("a.conf", "original\n")
        txn = self.m.ConfigTxn(self.failing_test([f], []), "nginx")
        txn.write(f, "intermediate\n")
        txn.write(f, "BROKEN\n")
        with self.assertRaises(self.m.Fail):
            txn.apply()
        self.assertEqual(_bytes(f), b"original\n")

    def test_event_order_write_test_restore_reverse_test(self):
        a, b = self.put("a.conf", "A\n"), self.put("b.conf", "B\n")
        txn = self.m.ConfigTxn(self.failing_test([a, b], []), "nginx")
        txn.write(a, "A2\n")
        txn.write(b, "BROKEN\n")
        with self.assertRaises(self.m.Fail):
            txn.apply()
        self.assertEqual(txn.events, [("write", a), ("write", b), ("test",), ("restore", b), ("restore", a), ("test",)])

    def test_successful_apply_tests_once_then_reloads_only(self):
        f = self.put("a.conf", "good\n")
        calls = []
        txn = self.m.ConfigTxn(self.failing_test([f], calls), "php8.3-fpm")
        txn.write(f, "better\n")
        txn.apply()
        self.assertEqual(_bytes(f), b"better\n")
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.sh_calls, [["systemctl", "reload", "php8.3-fpm"]])
        self.assertEqual(txn.events, [("write", f), ("test",), ("reload",)])

    def test_still_failing_after_restore_is_reported(self):
        f = self.put("a.conf", "BROKEN-already\n")      # cây cũ cũng hỏng: không thể che giấu
        txn = self.m.ConfigTxn(self.failing_test([f], []), "nginx")
        txn.write(f, "BROKEN\n")
        with self.assertRaises(self.m.Fail) as cm:
            txn.apply()
        self.assertIn("đã trả lại cấu hình cũ nhưng kiểm tra vẫn lỗi", str(cm.exception))
        self.assertEqual(_bytes(f), b"BROKEN-already\n")

    def test_every_recorded_systemctl_call_is_reload(self):
        f = self.put("a.conf", "good\n")
        self.sh_rc = lambda argv: 1 if len(self.sh_calls) == 1 else 0   # đường reload lỗi → rollback → reload lại
        txn = self.m.ConfigTxn(self.failing_test([f], []), "nginx")
        txn.write(f, "ok\n")
        with self.assertRaises(self.m.Fail):
            txn.apply()
        self.assertTrue(self.sh_calls)
        self.assertEqual({c[1] for c in self.sh_calls}, {"reload"})
        self.assertEqual({c[0] for c in self.sh_calls}, {"systemctl"})

    # -- hàm kiểm tra thật (nginx_test, php_fpm_test) chạy lệnh giả đặt đầu RUN_PATH

    def fake_tool(self, name, fail_code, line):
        """Lệnh giả: ghi một dòng mỗi lần gọi; thoát fail_code khi file nào trong thư mục cấu hình có chữ BROKEN."""
        fakebin = os.path.join(self.tmp, "fakebin")
        os.makedirs(fakebin, exist_ok=True)
        log = os.path.join(self.tmp, name + ".calls")
        script = ("#!/bin/sh\n"
                  "echo \"$0 $*\" >> '%s'\n"
                  "if grep -rq BROKEN '%s'; then echo '%s'; exit %d; fi\n"
                  "exit 0\n") % (log, self.cfg, line, fail_code)
        p = os.path.join(fakebin, name)
        with open(p, "w") as f:
            f.write(script)
        os.chmod(p, 0o755)
        self.m.run = self.m._real_run
        self.m.RUN_PATH = fakebin + ":" + self.orig_run_path
        return log

    def calls_of(self, log):
        return _bytes(log).decode().splitlines() if os.path.exists(log) else []

    def test_real_nginx_test_restores_with_failing_fake_binary(self):
        log = self.fake_tool("nginx", 1, "nginx: [emerg] unexpected end of file")
        f = self.put("vhost.conf", "server { good }\n")
        txn = self.m.ConfigTxn(self.m.nginx_test, "nginx")
        txn.write(f, "server { BROKEN\n")
        with self.assertRaises(self.m.Fail) as cm:
            txn.apply()
        self.assertIn("[emerg]", str(cm.exception))
        self.assertEqual(_bytes(f), b"server { good }\n")
        self.assertEqual(len(self.calls_of(log)), 2)     # test, test lại
        self.assertNotIn("restart", self.systemctl_verbs())
        self.assertEqual(self.systemctl_verbs(), [])

    def test_real_nginx_test_good_write_tests_once_and_reloads(self):
        log = self.fake_tool("nginx", 1, "nginx: [emerg] x")
        f = self.put("vhost.conf", "old\n")
        txn = self.m.ConfigTxn(self.m.nginx_test, "nginx")
        txn.write(f, "server { new }\n")
        txn.apply()
        self.assertEqual(len(self.calls_of(log)), 1)
        self.assertEqual(self.sh_calls, [["systemctl", "reload", "nginx"]])

    def test_real_php_fpm_test_restores_with_failing_fake_binary(self):
        log = self.fake_tool("php-fpm8.3", 78, "ERROR: [pool www] unknown directive")
        f = self.put("zz.conf", "[www]\npm = dynamic\n")
        txn = self.m.ConfigTxn(self.m.php_fpm_test("8.3"), "php8.3-fpm")
        txn.write(f, "[www]\nBROKEN\n")
        with self.assertRaises(self.m.Fail) as cm:
            txn.apply()
        self.assertIn("unknown directive", str(cm.exception))
        self.assertEqual(_bytes(f), b"[www]\npm = dynamic\n")
        self.assertEqual(len(self.calls_of(log)), 2)
        self.assertEqual(self.systemctl_verbs(), [])

    def test_php_tune_installs_nothing_broken(self):
        """job_php_tune: pool lỗi không ở lại; file mới bị gỡ; file cũ về nguyên bytes; chỉ reload."""
        etc, sbin = os.path.join(self.tmp, "etc-php"), os.path.join(self.tmp, "sbin")
        os.makedirs(sbin)
        self.m.PHP_ETC, self.m.PHP_SBIN = etc, sbin
        log = self.fake_tool("php-fpm8.3", 78, "ERROR: pool bad")
        flag = os.path.join(self.tmp, "fail.flag")
        # tool giả riêng: lỗi khi file cờ tồn tại
        fakebin = os.path.join(self.tmp, "fakebin")
        with open(os.path.join(fakebin, "php-fpm8.3"), "w") as f:
            f.write("#!/bin/sh\necho call >> '%s'\nif [ -e '%s' ]; then echo 'ERROR: pool bad'; exit 78; fi\nexit 0\n" % (log, flag))
        open(os.path.join(sbin, "php-fpm8.3"), "w").close()   # có "php-fpm8.3" thì tune mới kiểm tra
        pool = etc + "/8.3/fpm/pool.d/zz-vpsportal.conf"
        os.makedirs(os.path.dirname(pool))
        with open(pool, "w") as f:
            f.write("; cũ\n")
        open(flag, "w").close()
        with self.assertRaises(self.m.Fail) as cm:
            self.m.job_php_tune("8.3")
        self.assertIn("pool bad", str(cm.exception))
        self.assertEqual(_bytes(pool), "; cũ\n".encode())
        self.assertFalse(os.path.exists(etc + "/8.3/fpm/conf.d/99-vpsportal.ini"))   # file mới bị gỡ
        self.assertEqual(len(self.calls_of(log)), 2)
        self.assertEqual(self.systemctl_verbs(), [])
        os.unlink(flag)
        self.m.job_php_tune("8.3")
        self.assertIn(b"pm = ondemand", _bytes(pool))
        self.assertEqual(self.sh_calls, [["systemctl", "reload", "php8.3-fpm"]])

    def test_php_tune_without_php_fpm_installed_writes_without_test_or_reload(self):
        etc = os.path.join(self.tmp, "etc-php")
        self.m.PHP_ETC, self.m.PHP_SBIN = etc, os.path.join(self.tmp, "no-sbin")
        self.m.job_php_tune("8.2")
        self.assertTrue(os.path.isfile(etc + "/8.2/fpm/pool.d/zz-vpsportal.conf"))
        self.assertEqual(self.sh_calls, [])

    # -- job_app_activate / job_app_ssl qua giao dịch (không DRY, mọi lệnh ngoài bị chặn)

    REL_OLD, REL_NEW = "20260101-000000-aaaaaaa", "20260102-000000-bbbbbbb"

    def prep_activate(self, probes, spec=None, active=True):
        m = self.m
        spec = spec or spec_copy()
        write_spec(m, spec, {"active": self.REL_OLD, "port": 8100, "previous": None, "history": []} if active else None)
        rdir = m.app_dir("demo", "releases", self.REL_NEW)
        os.makedirs(os.path.join(rdir, spec["static"]))
        with open(os.path.join(rdir, spec["static"], "index.html"), "w") as f:
            f.write("<html></html>")
        real_write = m.write_file

        def write_file(path, content, mode=0o644):   # unit systemd ghi vào thư mục tạm thay vì /etc
            if path.startswith("/etc/systemd/"):
                path = os.path.join(self.tmp, "systemd", os.path.basename(path))
            return real_write(path, content, mode)

        m.write_file = write_file
        m.wait_health = lambda port, path, secs=60: "200"
        seq = list(probes)
        m.site_probe = lambda s: seq.pop(0)
        p = unittest.mock.patch.object(m.time, "sleep", lambda secs: None)
        p.start()
        self.addCleanup(p.stop)
        self.vf = os.path.join(m.NGX_AV, "vpsportal-demo.conf")
        self.ve = os.path.join(m.NGX_EN, "vpsportal-demo.conf")
        self.new_unit = "app-demo@%s.service" % self.REL_NEW
        return spec

    def nginx_fails_unless_vhost_is(self, good, calls):
        def test():
            calls.append(1)
            if not os.path.exists(self.vf) or _bytes(self.vf) != good:
                raise self.m.Fail("nginx -t báo lỗi, không làm tiếp:\nnginx: [emerg] giả")
        return test

    OK_PROBE = {"/": "200", "/health": "200"}

    def test_activate_nginx_test_failure_restores_vhost_and_stops_new_unit(self):
        self.prep_activate([self.OK_PROBE])
        old = b"# vhost cu\n"
        with open(self.vf, "wb") as f:
            f.write(old)
        calls = []
        self.m.nginx_test = self.nginx_fails_unless_vhost_is(old, calls)
        with self.assertRaises(self.m.Fail) as cm:
            self.m.job_app_activate("demo", self.REL_NEW)
        self.assertEqual(str(cm.exception), "cấu hình nginx sinh ra bị lỗi: đã trả lại")
        self.assertEqual(_bytes(self.vf), old)
        self.assertFalse(os.path.lexists(self.ve), "link sites-enabled tạo trong giao dịch phải bị gỡ")
        self.assertEqual(len(calls), 2)
        self.assertIn(["systemctl", "stop", self.new_unit], self.m.run_calls)
        self.assertNotIn(["systemctl", "reload", "nginx"], self.sh_calls)
        bak = [d for d in os.listdir(self.m.BACKUP_DIR) if d.startswith("app-demo-")]
        self.assertTrue(bak and os.path.isfile(os.path.join(self.m.BACKUP_DIR, bak[0], "vhost.conf")), "bản sao lịch sử vẫn có")

    def test_activate_failure_moves_adopted_vhost_files_back(self):
        av = os.path.join(self.m.NGX_AV, "old.conf")
        en = os.path.join(self.m.NGX_EN, "old.conf")
        with open(av, "w") as f:
            f.write("# vhost app cũ\n")
        os.symlink(av, en)
        self.prep_activate([self.OK_PROBE], spec=spec_copy(adopt={"vhost": av}), active=False)
        calls = []
        self.m.nginx_test = self.nginx_fails_unless_vhost_is(b"never", calls)   # luôn lỗi khi vhost mới được cài
        with self.assertRaises(self.m.Fail):
            self.m.job_app_activate("demo", self.REL_NEW)
        self.assertEqual(_bytes(av), "# vhost app cũ\n".encode())
        self.assertTrue(os.path.islink(en) and os.readlink(en) == av)
        self.assertFalse(os.path.lexists(self.vf), "vhost mới chưa từng có thì bị gỡ")
        self.assertFalse(os.path.lexists(self.ve))

    def test_activate_probe_worse_rolls_back_reloads_again_and_stops_new_unit(self):
        self.prep_activate([self.OK_PROBE, {"/": "502", "/health": "200"}])
        old = b"# vhost cu\n"
        with open(self.vf, "wb") as f:
            f.write(old)
        calls = []
        # kiểm tra luôn qua: việc xấu đi chỉ lộ ra ở lần đo site sau reload
        self.m.nginx_test = lambda: calls.append(1)
        with self.assertRaises(self.m.Fail) as cm:
            self.m.job_app_activate("demo", self.REL_NEW)
        self.assertEqual(str(cm.exception), "đã trả lại bản cũ")
        self.assertEqual(_bytes(self.vf), old)
        self.assertFalse(os.path.lexists(self.ve))
        self.assertEqual(len(calls), 2)                                   # test trước reload + test lại cây đã trả
        reloads = [c for c in self.sh_calls if c == ["systemctl", "reload", "nginx"]]
        self.assertEqual(len(reloads), 2)                                 # reload mới, rồi reload lại bản cũ
        self.assertIn(["systemctl", "stop", self.new_unit], self.m.run_calls)
        self.assertNotIn("restart", self.systemctl_verbs())

    def test_activate_holds_config_lock_until_probe_done(self):
        import fcntl
        self.prep_activate([self.OK_PROBE, self.OK_PROBE])
        seen = []

        def probe(s):
            if not seen_calls:           # lần đo trước: chưa vào giao dịch
                seen_calls.append(1)
                return self.OK_PROBE
            held = self.m._lock_open("config")
            try:
                fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
                seen.append("free")
            except OSError:
                seen.append("held")
            finally:
                held.close()
            return self.OK_PROBE

        seen_calls = []
        self.m.site_probe = probe
        self.m.nginx_test = lambda: None
        self.m.job_app_activate("demo", self.REL_NEW)
        self.assertEqual(seen, ["held"])

    def test_ssl_failure_restores_previous_vhost(self):
        self.prep_activate([])
        old = b"# vhost http\n"
        with open(self.vf, "wb") as f:
            f.write(old)
        self.m.nginx_test = self.nginx_fails_unless_vhost_is(old, [])
        self.m.has_cert = lambda d: True
        with self.assertRaises(self.m.Fail):
            self.m.job_app_ssl("demo")
        self.assertEqual(_bytes(self.vf), old)
        self.assertNotIn(["systemctl", "reload", "nginx"], self.sh_calls)

    def test_ssl_failure_without_previous_vhost_removes_the_new_file(self):
        self.prep_activate([])
        self.m.nginx_test = self.nginx_fails_unless_vhost_is(b"never", [])
        self.m.has_cert = lambda d: True
        with self.assertRaises(self.m.Fail):
            self.m.job_app_ssl("demo")
        self.assertFalse(os.path.lexists(self.vf))

    # -- job_monitor_install, job_app_delete, cmd_svc

    def two_active_apps(self):
        m = self.m
        self.vhosts = {}
        for n, port in (("demo", 8100), ("demo2", 8110)):
            write_spec(m, spec_copy(name=n, user="app-" + n, domain=n + ".example.com", ports=[port, port + 1]),
                       {"active": "20260101-000000-aaaaaaa", "port": port, "previous": None, "history": []})
            vf = os.path.join(m.NGX_AV, "vpsportal-%s.conf" % n)
            with open(vf, "w") as f:
                f.write("# vhost cũ của %s\n" % n)
            self.vhosts[n] = vf
        with open(m.NGX_LOGFMT, "w") as f:
            f.write("# logformat cũ\n")

    def systemd_to_tmp(self):
        real_write = self.m.write_file

        def write_file(path, content, mode=0o644):
            if path.startswith("/etc/systemd/"):
                path = os.path.join(self.tmp, "systemd", os.path.basename(path))
            return real_write(path, content, mode)

        self.m.write_file = write_file

    def test_monitor_install_failure_restores_logformat_and_every_rewritten_vhost(self):
        self.two_active_apps()
        self.systemd_to_tmp()
        olds = {n: _bytes(f) for n, f in self.vhosts.items()}
        old_fmt = _bytes(self.m.NGX_LOGFMT)
        calls = []

        def test():
            calls.append(1)
            if any(_bytes(f) != olds[n] for n, f in self.vhosts.items()):
                raise self.m.Fail("nginx -t lỗi giả")

        self.m.nginx_test = test
        with self.assertRaises(self.m.Fail):
            self.m.job_monitor_install()
        self.assertEqual({n: _bytes(f) for n, f in self.vhosts.items()}, olds)
        self.assertEqual(_bytes(self.m.NGX_LOGFMT), old_fmt)
        self.assertEqual(len(calls), 2)                           # một lần test cho cả lô, một lần test lại
        self.assertNotIn(["systemctl", "reload", "nginx"], self.sh_calls)
        self.assertNotIn(["systemctl", "enable", "--now", "vpsctl-collect.timer"], self.sh_calls)

    def test_monitor_install_success_tests_once_and_reloads_once(self):
        self.two_active_apps()
        self.systemd_to_tmp()
        calls = []
        self.m.nginx_test = lambda: calls.append(1)
        self.m.job_monitor_install()
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.sh_calls.count(["systemctl", "reload", "nginx"]), 1)
        self.assertNotIn("# vhost cũ", _bytes(self.vhosts["demo"]).decode())
        self.assertIn(["systemctl", "enable", "--now", "vpsctl-collect.timer"], self.sh_calls)

    def delete_setup(self):
        m = self.m
        write_spec(m, spec_copy(), {"active": "20260101-000000-aaaaaaa", "port": 8100, "previous": None, "history": []})
        self.vf = os.path.join(m.NGX_AV, "vpsportal-demo.conf")
        self.ve = os.path.join(m.NGX_EN, "vpsportal-demo.conf")
        with open(self.vf, "w") as f:
            f.write("# vhost demo\n")
        os.symlink(self.vf, self.ve)
        os.makedirs(m.app_dir("demo", "releases", "r1"))
        self.spec_file = os.path.join(m.APPS_DIR, "demo.json")

    def test_delete_failing_nginx_test_moves_vhost_back_and_aborts_before_destructive_steps(self):
        self.delete_setup()
        calls = []

        def test():
            calls.append(1)
            if not os.path.exists(self.vf):
                raise self.m.Fail("nginx -t lỗi giả sau khi gỡ vhost")

        self.m.nginx_test = test
        with self.assertRaises(self.m.Fail):
            self.m.job_app_delete("demo", "keep-db")
        self.assertEqual(_bytes(self.vf), b"# vhost demo\n")
        self.assertTrue(os.path.islink(self.ve) and os.readlink(self.ve) == self.vf)
        self.assertTrue(os.path.isdir(self.m.app_dir("demo", "releases", "r1")))
        self.assertTrue(os.path.isfile(self.spec_file))
        self.assertFalse([c for c in self.sh_calls if c[0] == "userdel"])
        self.assertEqual(len(calls), 2)
        self.assertNotIn(["systemctl", "reload", "nginx"], self.sh_calls)

    def test_delete_success_moves_vhost_into_backup_then_removes_app(self):
        self.delete_setup()
        self.m.nginx_test = lambda: None
        self.m.job_app_delete("demo", "keep-db")
        self.assertFalse(os.path.lexists(self.vf) or os.path.lexists(self.ve))
        bak = [d for d in os.listdir(self.m.BACKUP_DIR) if d.startswith("app-demo-deleted-")]
        self.assertEqual(len(bak), 1)
        self.assertEqual(sorted(os.listdir(os.path.join(self.m.BACKUP_DIR, bak[0]))),
                         ["av-vpsportal-demo.conf", "en-vpsportal-demo.conf"])   # hai tên khác nhau: link và file không đè nhau
        self.assertIn(["systemctl", "reload", "nginx"], self.sh_calls)
        self.assertFalse(os.path.exists(self.spec_file))

    def svc_setup(self):
        self.m.svc_check = lambda unit: "nginx.service"
        self.run_log = []

        def run(argv, timeout=20, check=False, merge=False):
            self.run_log.append((list(argv), self.lock_state()))
            return 0, ""

        self.m.run = run

    def lock_state(self):
        import fcntl
        held = self.m._lock_open("config")
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return "free"
        except OSError:
            return "held"
        finally:
            held.close()

    def test_svc_nginx_runs_test_and_systemctl_while_holding_config_lock(self):
        self.svc_setup()
        self.m.nginx_test = lambda: self.run_log.append((["nginx", "-t"], self.lock_state()))
        self.m.cmd_svc(["start", "nginx.service"])
        by_cmd = {a[0] + " " + (a[1] if len(a) > 1 else ""): st for a, st in self.run_log}
        self.assertEqual(by_cmd["nginx -t"], "held")
        self.assertEqual(by_cmd["systemctl start"], "held")
        self.assertEqual(self.lock_state(), "free")             # nhả khi xong

    def test_svc_nginx_waits_for_config_lock_then_times_out(self):
        import fcntl
        self.svc_setup()
        self.m.SVC_LOCK_WAIT = 0.4
        held = self.m._lock_open("config")
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.addCleanup(held.close)
        with self.assertRaises(self.m.Fail) as cm:
            self.m.cmd_svc(["reload", "nginx.service"])
        self.assertIn("hết giờ chờ", str(cm.exception))
        self.assertEqual([a for a, _ in self.run_log if a[0] == "systemctl" and a[1] in ("start", "restart", "reload")], [])

    def test_svc_other_units_do_not_take_the_config_lock(self):
        import fcntl
        self.svc_setup()
        self.m.svc_check = lambda unit: "cron.service"
        held = self.m._lock_open("config")
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.addCleanup(held.close)
        self.m.cmd_svc(["restart", "cron.service"])
        self.assertIn(["systemctl", "restart", "cron.service"], [a for a, _ in self.run_log])

    # -- khóa cấu hình

    def test_config_lock_times_out_while_another_holder_has_it(self):
        held = self.m._lock_open("config")
        import fcntl
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.addCleanup(held.close)
        with self.assertRaises(self.m.Fail) as cm:
            with self.m.config_lock(timeout=0.5):
                self.fail("không được vào khi khóa đang bị giữ")
        self.assertIn("hết giờ chờ", str(cm.exception))
        held.close()
        with self.m.config_lock(timeout=2):
            pass


# ---- CORE-04: mã của repo luôn chạy bằng user app dưới trần RAM; root không chạy mã/cấu hình do user app kiểm soát

_BUILD_TOOLS = {"uv", "npm", "npx", "pnpm", "yarn", "composer", "php", "node", "python", "python3", "pip", "wp", "artisan"}
_BUILD_ALLOW = {("job_uv_install", "--version"), ("job_app_init", "python")}   # uv --version, uv python install: không chạy mã repo


def _first_literal(call):
    """Phần tử đầu của list literal làm đối số đầu tiên của lời gọi, nếu là chuỗi hằng; ngược lại None."""
    if call.args and isinstance(call.args[0], ast.List) and call.args[0].elts:
        first = call.args[0].elts[0]
        if isinstance(first, ast.Constant) and isinstance(first.value, str):
            return call.args[0]
    return None


def _call_name(call):
    f = call.func
    if isinstance(f, ast.Name):
        return f.id
    if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id == "subprocess":
        return "subprocess." + f.attr
    return None


def _walk_calls(source):
    """(tên hàm bao quanh, Call) cho mọi lời gọi trong file, kể cả hàm lồng nhau."""
    out = []

    def visit(node, fn):
        for ch in ast.iter_child_nodes(node):
            name = ch.name if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef)) else fn
            if isinstance(ch, ast.Call):
                out.append((fn, ch))
            visit(ch, name)

    visit(ast.parse(source), "<module>")
    return out


def raw_build_tool_calls(source):
    """[(hàm, dòng, lệnh)] của mọi sh()/run()/subprocess.* có list bắt đầu bằng công cụ build/chạy mã repo ngoài run_capped."""
    bad = []
    for fn, c in _walk_calls(source):
        if _call_name(c) not in ("sh", "run", "subprocess.run", "subprocess.Popen", "subprocess.check_call", "subprocess.check_output"):
            continue
        lst = _first_literal(c)
        if lst is None:
            continue
        argv = [e.value if isinstance(e, ast.Constant) else None for e in lst.elts]
        if os.path.basename(argv[0]) not in _BUILD_TOOLS:
            continue
        if fn == "run_capped" or (fn, argv[1] if len(argv) > 1 else None) in _BUILD_ALLOW:
            continue
        bad.append((fn, c.lineno, argv[0]))
    return bad


def _stub_capped(m, out=""):
    """Thay run_capped bằng bộ ghi: trả (0, out) khi capture, 0 khi không."""
    calls = []

    def fake(user, argv, env=None, cwd=None, mem="600M", check=True, capture=False, timeout=600):
        calls.append({"user": user, "argv": list(argv), "mem": mem, "capture": capture, "timeout": timeout, "cwd": cwd})
        return (0, out) if capture else 0

    m.run_capped = fake
    return calls


class Capped(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-capped-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)
        with open(AGENT, encoding="utf-8") as f:
            self.src = f.read()

    def mkvenv(self, root, cfg):
        """Tạo <root>/.venv/bin/python (file rỗng) và pyvenv.cfg với nội dung cfg; trả đường dẫn python."""
        py = os.path.join(root, ".venv", "bin", "python")
        os.makedirs(os.path.dirname(py), exist_ok=True)
        open(py, "w").close()
        if cfg is not None:
            with open(os.path.join(root, ".venv", "pyvenv.cfg"), "w") as f:
                f.write(cfg)
        return py

    # -- cổng AST công cụ build

    def test_capped_build_tool_guard_clean_on_vpsctl(self):
        bad = raw_build_tool_calls(self.src)
        self.assertEqual([], ["%s:%d %s" % (AGENT, ln, fn) for fn, ln, _ in bad], "công cụ build/chạy mã repo phải đi qua run_capped")

    def test_capped_build_tool_guard_has_teeth(self):
        snippet = ('def f(s):\n    sh(["/usr/local/bin/uv", "pip", "install", "x"])\n    run(["npm", "ci"])\n'
                   '    run(["/usr/local/bin/uv", "pip", "freeze"])\n    sh(["systemctl", "restart", "x"])\n')
        self.assertEqual(["uv", "npm", "uv"], [os.path.basename(t) for _, _, t in raw_build_tool_calls(snippet)])
        ok = 'def job_uv_install():\n    sh(["/usr/local/bin/uv", "--version"])\ndef job_app_init():\n    sh(["/usr/local/bin/uv", "python", "install"])\n'
        self.assertEqual([], raw_build_tool_calls(ok))
        moved = 'def other():\n    sh(["/usr/local/bin/uv", "--version"])\n'
        self.assertEqual(1, len(raw_build_tool_calls(moved)))

    # -- py_freeze / venv_version / app-pydiff

    def test_capped_py_freeze_runs_as_app_user(self):
        calls = _stub_capped(self.m, "Flask==3.0.0\nrequests==2.31.0\n")
        py = self.mkvenv(os.path.join(self.tmp, "v"), None)
        res = self.m.py_freeze(py, "app-demo")
        self.assertEqual({"flask": "3.0.0", "requests": "2.31.0"}, res)
        self.assertEqual(1, len(calls))
        self.assertEqual("app-demo", calls[0]["user"])
        self.assertTrue(calls[0]["capture"])
        self.assertEqual(["/usr/local/bin/uv", "pip", "freeze", "--python", py], calls[0]["argv"])
        self.assertEqual([], self.m.run_calls, "root không được chạy uv pip freeze")

    def test_capped_py_freeze_missing_python_is_none_without_commands(self):
        calls = _stub_capped(self.m)
        self.assertIsNone(self.m.py_freeze(os.path.join(self.tmp, "none", "python"), "app-demo"))
        self.assertEqual([], calls)

    def test_capped_venv_version_reads_cfg_without_running_anything(self):
        uv = self.mkvenv(os.path.join(self.tmp, "a"), "home = /opt/uv/python/x/bin\nversion_info = 3.11.9\n")
        std = self.mkvenv(os.path.join(self.tmp, "b"), "home = /usr/bin\nversion = 3.10.12\n")
        both = self.mkvenv(os.path.join(self.tmp, "c"), "version = 3.9.1\nversion_info = 3.12.2\n")
        self.assertEqual("Python 3.11.9", self.m.venv_version(uv))
        self.assertEqual("Python 3.10.12", self.m.venv_version(std))
        self.assertEqual("Python 3.12.2", self.m.venv_version(both))
        self.assertEqual([], self.m.run_calls)

    def test_capped_venv_version_missing_or_unreadable_is_none(self):
        nocfg = self.mkvenv(os.path.join(self.tmp, "d"), None)
        empty = self.mkvenv(os.path.join(self.tmp, "e"), "home = /x\n")
        self.assertIsNone(self.m.venv_version(nocfg))
        self.assertIsNone(self.m.venv_version(empty))
        self.assertIsNone(self.m.venv_version(os.path.join(self.tmp, "nope", ".venv", "bin", "python")))

    def test_capped_pydiff_uses_cfg_and_app_user_never_runs_venv_python(self):
        m = self.m
        m.DRY = False
        write_spec(m, spec_copy(), {"active": "20261210-090000-1111111", "port": 8100, "previous": None, "history": []})
        old_root = os.path.join(m.APPS_ROOT, "demo", "releases", "20261210-090000-1111111", "backend")
        new_root = os.path.join(m.APPS_ROOT, "demo", "releases", "20261211-120000-2222222", "backend")
        old = self.mkvenv(old_root, "version_info = 3.11.4\n")
        new = self.mkvenv(new_root, "version_info = 3.11.9\n")
        freeze = {old: "flask==2.0.0\nrequests==1.0.0\n", new: "flask==3.0.0\nclick==8.0.0\n"}
        calls = []

        def fake(user, argv, env=None, cwd=None, mem="600M", check=True, capture=False, timeout=600):
            calls.append((user, list(argv)))
            return 0, freeze[argv[-1]]

        m.run_capped = fake
        res = m.cmd_app_pydiff(["demo", "20261211-120000-2222222"])
        self.assertEqual("Python 3.11.4", res["python_old"])
        self.assertEqual("Python 3.11.9", res["python_new"])
        self.assertEqual(["requests==1.0.0"], res["missing"])
        self.assertEqual(["click==8.0.0"], res["added"])
        self.assertEqual(["flask 2.0.0 → 3.0.0"], res["changed"])
        self.assertEqual({"app-demo"}, {u for u, _ in calls})
        self.assertEqual(2, len(calls))
        self.assertFalse([a for a in m.run_calls if a and a[0] in (old, new)], "root không được chạy interpreter của venv")


# ---- cổng AST git: chỉ hằng GIT và versions() được viết list literal bắt đầu bằng "git"

def raw_git_lists(source):
    """[(hàm, dòng)] của mọi list literal có phần tử đầu là "git" ngoài phép gán GIT ở module và versions()."""
    tree = ast.parse(source)
    allowed = set()
    for n in tree.body:
        if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "GIT" for t in n.targets):
            allowed.update(id(x) for x in ast.walk(n.value))
    bad = []

    def visit(node, fn):
        for ch in ast.iter_child_nodes(node):
            name = ch.name if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef)) else fn
            if isinstance(ch, ast.List) and ch.elts and isinstance(ch.elts[0], ast.Constant) and ch.elts[0].value == "git":
                if id(ch) not in allowed and fn != "versions":
                    bad.append((fn, ch.lineno))
            visit(ch, name)

    visit(tree, "<module>")
    return bad


GIT_PREFIX = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]


def _git(cwd, *args):
    env = dict(os.environ, HOME=cwd, GIT_CONFIG_NOSYSTEM="1", GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
    return subprocess.run(["git"] + list(args), cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout


class CappedGit(unittest.TestCase):
    """Hành vi git của CORE-04 (tên lớp chứa "Capped" để cổng verify đếm được)."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-cgit-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)
        with open(AGENT, encoding="utf-8") as f:
            self.src = f.read()
        self._umask = os.umask(0o022)
        self.addCleanup(os.umask, self._umask)
        self.root = os.path.join(self.m.APPS_ROOT, "demo")
        os.makedirs(self.root)
        os.chmod(self.root, 0o755)
        self.repo = os.path.join(self.root, "repo.git")

    def bare(self):
        _git(self.tmp, "init", "-q", "--bare", self.repo)
        return self.repo

    # -- repo_git

    def test_capped_git_constant_is_hardened_prefix(self):
        self.assertEqual(GIT_PREFIX, self.m.GIT)

    def test_capped_repo_git_returns_prefix_for_agent_owned_repo(self):
        self.m.DRY = False
        self.assertEqual(GIT_PREFIX + ["-C", self.bare()], self.m.repo_git(self.repo))

    def test_capped_repo_git_refuses_loose_config_symlinked_hooks_open_root_and_foreign_owner(self):
        self.m.DRY = False
        self.bare()
        cfg = os.path.join(self.repo, "config")
        os.chmod(cfg, 0o666)
        with self.assertRaises(self.m.Fail):
            self.m.repo_git(self.repo)
        os.chmod(cfg, 0o644)
        self.m.repo_git(self.repo)   # sạch lại thì qua
        hooks = os.path.join(self.repo, "hooks")
        moved = os.path.join(self.tmp, "hooks-away")
        os.rename(hooks, moved)
        os.symlink(moved, hooks)
        with self.assertRaises(self.m.Fail):
            self.m.repo_git(self.repo)
        os.unlink(hooks)
        os.rename(moved, hooks)
        os.chmod(self.root, 0o775)
        with self.assertRaises(self.m.Fail) as cm:
            self.m.repo_git(self.repo)
        self.assertIn(self.root, str(cm.exception))
        os.chmod(self.root, 0o755)
        self.m.repo_git(self.repo)
        with unittest.mock.patch.object(os, "geteuid", return_value=os.geteuid() + 1):
            with self.assertRaises(self.m.Fail):
                self.m.repo_git(self.repo)

    def test_capped_repo_git_refusal_stops_every_root_git_caller_before_running_git(self):
        self.m.DRY = False
        self.bare()
        os.chmod(os.path.join(self.repo, "config"), 0o666)
        spec = spec_copy(build={"where": "local", "dir": "frontend", "cmd": "x", "out": "frontend/dist", "env_files": []})
        for call in (lambda: self.m.git_resolve(self.repo, None, "main"), lambda: self.m.ci_scan(spec)):
            with self.assertRaises(self.m.Fail):
                call()
        self.assertEqual([], self.m.run_calls, "refuse trước khi chạy bất kỳ lệnh git nào")

    def test_capped_repo_git_skips_checks_in_dry_or_when_repo_missing(self):
        self.m.DRY = True
        self.bare()
        os.chmod(os.path.join(self.repo, "config"), 0o666)
        self.assertEqual(GIT_PREFIX + ["-C", self.repo], self.m.repo_git(self.repo))
        self.m.DRY = False
        missing = os.path.join(self.root, "chua-co.git")
        self.assertEqual(GIT_PREFIX + ["-C", missing], self.m.repo_git(missing))

    # -- cổng AST + golden

    def test_capped_git_ast_guard_clean_on_vpsctl(self):
        self.assertEqual([], raw_git_lists(self.src))

    def test_capped_git_ast_guard_has_teeth(self):
        bad = 'def f(x):\n    run(["git", "-C", x, "log"])\n'
        self.assertEqual([("f", 2)], raw_git_lists(bad))
        ok = 'GIT = ["git", "-c", "a=b"]\ndef versions():\n    return run(["git", "--version"])\n'
        self.assertEqual([], raw_git_lists(ok))

    def test_capped_golden_git_lines_carry_hardened_prefix(self):
        golden = os.path.join(os.path.dirname(os.path.abspath(__file__)), "golden")
        seen = 0
        for name in sorted(os.listdir(golden)):
            if not name.startswith("dry-"):
                continue
            for line in _bytes(os.path.join(golden, name)).decode().splitlines():
                if line.startswith("$ git "):
                    seen += 1
                    self.assertTrue(line.startswith("$ " + " ".join(GIT_PREFIX) + " "), "%s: %s" % (name, line))
        self.assertGreater(seen, 0)

    # -- adopt.from: bundle do chủ thư mục tạo

    def adopt_setup(self):
        m = self.m
        m.DRY = False
        self.srcdir = os.path.join(self.tmp, "old")
        os.makedirs(self.srcdir)
        _git(self.srcdir, "init", "-q", "-b", "main")
        _git(self.srcdir, "commit", "-q", "--allow-empty", "-m", "bản cũ")
        self.bare()
        self.sh_calls, self.capped = [], []

        def fake_sh(argv, check=True, env=None, cwd=None):
            self.sh_calls.append({"argv": list(argv), "env": dict(env or {})})
            if "origin" in argv and "fetch" in argv:
                return 1   # ép fetch từ origin hỏng
            e = dict(os.environ, HOME=self.tmp)
            e.update(env or {})
            p = subprocess.run(argv, capture_output=True, text=True, env=e, stdin=subprocess.DEVNULL)
            if check and p.returncode != 0:
                raise m.Fail("lệnh lỗi: %s" % p.stderr)
            return p.returncode

        def fake_capped(user, argv, env=None, cwd=None, mem="600M", check=True, capture=False, timeout=600):
            self.capped.append({"user": user, "argv": list(argv), "mem": mem})
            p = subprocess.run(argv, capture_output=True, text=True, env=dict(os.environ, HOME=self.tmp), stdin=subprocess.DEVNULL)
            if check and p.returncode != 0:
                raise m.Fail("bundle lỗi: %s" % p.stderr)
            return p.returncode

        m.sh = fake_sh
        m.run_capped = fake_capped
        return spec_copy(repo="git@github.com:example/demo.git", adopt={"from": self.srcdir, "unit": None, "vhost": None})

    def test_capped_adopt_fallback_fetches_owner_built_bundle_and_cleans_up(self):
        import pwd
        s = self.adopt_setup()
        owner = pwd.getpwuid(os.stat(os.path.join(self.srcdir, ".git")).st_uid).pw_name
        with contextlib.redirect_stdout(io.StringIO()):
            self.m.git_fetch(s)
        self.assertEqual(1, len(self.capped))
        c = self.capped[0]
        self.assertEqual(owner, c["user"])
        self.assertEqual(self.m.GIT + ["-C", self.srcdir, "bundle", "create"], c["argv"][:len(self.m.GIT) + 4])
        refs = _git(self.repo, "for-each-ref", "--format=%(refname)").split()
        self.assertIn("refs/remotes/local/main", refs)
        self.assertIn("refs/remotes/local/HEAD", refs)
        for call in self.sh_calls:
            a = call["argv"]
            self.assertFalse("-C" in a and a[a.index("-C") + 1] == self.srcdir, "root không được chạy git trong repo cũ: %s" % a)
            self.assertFalse([k for k in call["env"] if k.startswith("GIT_CONFIG")], call["env"])
        for a in self.m.run_calls:
            self.assertNotIn(self.srcdir, a)
        bundle = c["argv"][len(self.m.GIT) + 4]
        self.assertTrue(bundle.endswith("/local.bundle"))
        self.assertFalse(os.path.exists(os.path.dirname(bundle)), "thư mục bundle tạm phải bị xóa")
        self.assertFalse(os.path.exists(self.m.STATE_DIR + "/gitconfig-safe"))

    def test_capped_adopt_fallback_skips_protected_owner(self):
        import pwd
        s = self.adopt_setup()
        owner = pwd.getpwuid(os.stat(os.path.join(self.srcdir, ".git")).st_uid).pw_name
        self.m.PROTECTED_USERS = (owner,)
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(self.m.Fail) as cm:
                self.m.git_fetch(s)
        self.assertIn("không lấy được mã nguồn", str(cm.exception))
        self.assertEqual([], self.capped)
        for call in self.sh_calls:
            self.assertNotIn(self.srcdir, call["argv"])

    # -- git_info (app-scan)

    def info_setup(self):
        m = self.m
        self.d = os.path.join(self.tmp, "proj")
        os.makedirs(self.d)
        self.rcalls, self.ccalls = [], []

        def fake_run(argv, timeout=20, check=False, merge=False):
            self.rcalls.append(list(argv))
            return (0, self.d + "\n") if "--show-toplevel" in argv else (0, "")

        def fake_capped(user, argv, env=None, cwd=None, mem="600M", check=True, capture=False, timeout=600):
            self.ccalls.append({"user": user, "argv": list(argv), "capture": capture})
            return (0, self.d + "\n") if "--show-toplevel" in argv else (0, "")

        m.run = fake_run
        m.run_capped = fake_capped
        import pwd
        return pwd.getpwuid(os.stat(self.d).st_uid).pw_name

    def test_capped_git_info_owner_is_agent_runs_directly_without_ownership_bypass(self):
        self.info_setup()
        info = self.m.git_info(self.d)
        self.assertEqual({"root", "remotes", "branch", "head", "dirty", "dirty_sample", "upstream", "ignored", "ssh_cmd"}, set(info))
        self.assertEqual([], self.ccalls)
        base = self.m.GIT + ["--no-optional-locks", "-C"]
        self.assertTrue(self.rcalls and all(a[:len(base)] == base for a in self.rcalls), self.rcalls[:2])
        self.assertFalse([a for a in self.rcalls if "safe.directory=*" in a])

    def test_capped_git_info_other_owner_runs_as_that_owner_under_cap(self):
        name = self.info_setup()
        with unittest.mock.patch.object(os, "geteuid", return_value=os.geteuid() + 1):
            info = self.m.git_info(self.d)
        self.assertEqual(self.d, info["root"])
        self.assertEqual([], self.rcalls)
        self.assertTrue(self.ccalls)
        base = self.m.GIT + ["--no-optional-locks", "-C"]
        for c in self.ccalls:
            self.assertEqual(name, c["user"])
            self.assertTrue(c["capture"])
            self.assertEqual(base, c["argv"][:len(base)])

    def test_capped_git_info_protected_owner_is_skipped_without_git(self):
        name = self.info_setup()
        self.m.PROTECTED_USERS = (name,)
        with unittest.mock.patch.object(os, "geteuid", return_value=os.geteuid() + 1):
            info = self.m.git_info(self.d)
        self.assertEqual(self.d, info["root"])
        self.assertIn("skipped", info)
        self.assertEqual([], self.rcalls)
        self.assertEqual([], self.ccalls)

    # -- run_capped

    def test_capped_run_capped_builds_cgroup_unit_and_validates_inputs(self):
        m = self.m
        m.DRY = False
        seen = []
        m.sh = lambda argv, check=True, env=None, cwd=None: seen.append(list(argv)) or 0
        m.run_capped("app-demo", ["/usr/local/bin/uv", "venv"], env={"HOME": "/srv/apps/demo", "X": "1"}, cwd="/srv/apps/demo/r")
        cmd = seen[0]
        self.assertEqual(["systemd-run", "--wait", "--pipe", "--collect"], cmd[:4])
        for want in ("User=app-demo", "MemoryMax=600M", "MemorySwapMax=0", "CPUWeight=20", "Nice=10", "OOMScoreAdjust=500",
                     "WorkingDirectory=/srv/apps/demo/r"):
            self.assertIn(want, cmd)
        self.assertEqual(["--", "env", "-i"], cmd[cmd.index("--"):cmd.index("--") + 3])
        self.assertIn("HOME=/srv/apps/demo", cmd)
        self.assertNotIn("--quiet", cmd[:cmd.index("--")])
        self.assertNotIn("runuser", cmd)
        for bad in ({"user": "root; id"}, {"user": "App"}, {"mem": "600"}, {"mem": "6G"}, {"mem": "1M"}):
            kw = dict({"user": "app-demo", "mem": "600M"}, **bad)
            with self.assertRaises(m.Fail):
                m.run_capped(kw["user"], ["/bin/true"], mem=kw["mem"])


MIB = 1024 * 1024


class Preflight(unittest.TestCase):
    """CORE-06: từ chối kích hoạt/chuẩn bị khi thiếu RAM hoặc đĩa, trước khi đụng bất cứ thứ gì."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-preflight-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)
        self.addCleanup(self._restore_env)
        self._env = {k: os.environ.get(k) for k in ("VPSCTL_PF_MEMAVAIL", "VPSCTL_PF_DISKFREE")}
        for k in self._env:
            os.environ.pop(k, None)

    def _restore_env(self):
        for k, v in self._env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    # -- hàm thuần

    def test_preflight_mem_bytes_parses_mib(self):
        self.assertEqual(419430400, self.m._mem_bytes("400M"))
        self.assertIsNone(self.m._mem_bytes(None))
        self.assertIsNone(self.m._mem_bytes("400"))

    def test_preflight_check_equal_passes_one_byte_below_refuses(self):
        c = self.m.preflight_check
        self.assertIsNone(c(400 * MIB, 10**12, 400 * MIB, 500 * MIB))
        msg = c(400 * MIB - 1, 10**12, 400 * MIB, 500 * MIB)
        self.assertIn("RAM trống ~399 MB, cần ~400 MB", msg)
        self.assertTrue(msg.endswith("Không kích hoạt; bản cũ vẫn phục vụ."), msg)
        self.assertIsNone(c(0, 500 * MIB, None, 500 * MIB))
        msg = c(0, 500 * MIB - 1, None, 500 * MIB)
        self.assertIn("Đĩa trống ~499 MB, cần ~500 MB", msg)
        self.assertTrue(msg.endswith("Không kích hoạt; bản cũ vẫn phục vụ."), msg)

    def test_preflight_check_rounds_available_down_and_needed_up(self):
        msg = self.m.preflight_check(int(300.1 * MIB), 10**12, int(300.9 * MIB), MIB)
        self.assertIn("RAM trống ~300 MB, cần ~301 MB", msg)

    def test_preflight_check_checks_memory_before_disk_and_skips_when_static(self):
        both = self.m.preflight_check(0, 0, 100 * MIB, 500 * MIB)
        self.assertIn("RAM trống", both)
        self.assertNotIn("Đĩa trống", both)
        self.assertIn("Đĩa trống", self.m.preflight_check(0, 0, None, 500 * MIB))

    # -- CLI thật: bị từ chối thì không đụng gì

    def test_preflight_cli_refuses_low_memory_activation_and_touches_nothing(self):
        write_spec(self.m, spec_copy(), {"active": "20261210-090000-1111111", "port": 8100, "previous": None, "history": []})
        env = dict(os.environ)
        env.update({"VPSCTL_STATE": os.path.join(self.tmp, "st"), "VPSCTL_APPS_ROOT": os.path.join(self.tmp, "srv"),
                    "VPSCTL_BACKUP_ROOT": os.path.join(self.tmp, "bak"), "VPSCTL_DRYRUN": "1", "PYTHONDONTWRITEBYTECODE": "1",
                    "VPSCTL_PF_MEMAVAIL": "1048576", "VPSCTL_PF_DISKFREE": "1099511627776"})
        p = subprocess.run([sys.executable, AGENT, "_run", "20261212-000000-ab12", "app-activate", "demo", "20261211-120000-abc1234"],
                           env=env, capture_output=True, text=True, timeout=60)
        out = p.stdout + p.stderr
        self.assertEqual(1, p.returncode, out)
        self.assertIn("RAM trống ~1 MB, cần ~550 MB", out)
        self.assertIn("Không kích hoạt; bản cũ vẫn phục vụ.", out)
        self.assertNotIn("systemctl start", out)
        self.assertNotIn("▸ ghi", out)

    # -- ước lượng RAM và đĩa (stub unit_mem, meminfo, du, shutil.disk_usage)

    REL_NEW = "20261211-120000-abc1234"
    REL_OLD = "20261210-090000-1111111"

    def stub(self, cur=None, avail=10**12, free=10**13, rel_size=0):
        m = self.m
        m.DRY = False
        m.unit_mem = lambda unit: cur
        m.meminfo = lambda: {"available": avail}
        m.du = lambda path, timeout=30: rel_size
        patcher = unittest.mock.patch.object(shutil, "disk_usage", lambda p: types.SimpleNamespace(total=10**14, used=0, free=free))
        patcher.start()
        self.addCleanup(patcher.stop)

    def activate_pf(self, spec, state, rel=None):
        """preflight_activate: trả (None, dòng in ra) nếu đạt, hoặc (câu từ chối, dòng in ra)."""
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            try:
                self.m.preflight_activate(spec, rel or self.REL_NEW, state)
                return None, buf.getvalue()
            except self.m.Fail as e:
                return str(e), buf.getvalue()

    def test_preflight_estimate_bluegreen_uses_current_usage_capped_by_memory_max(self):
        st = {"active": self.REL_OLD}
        self.stub(cur=200 * MIB, avail=400 * MIB)   # min(400, max(250, 150)) + 150 = 400 MiB
        err, out = self.activate_pf(spec_copy(), st)
        self.assertIsNone(err, out)
        self.assertIn("RAM trống ~400 MB (cần ~400 MB)", out)
        self.stub(cur=200 * MIB, avail=400 * MIB - 1)
        err, _ = self.activate_pf(spec_copy(), st)
        self.assertIn("RAM trống ~399 MB, cần ~400 MB", err)
        self.stub(cur=100 * MIB, avail=300 * MIB)   # max(125, 150) + 150 = 300 MiB: sàn 150 MiB
        self.assertIsNone(self.activate_pf(spec_copy(), st)[0])
        self.stub(cur=100 * MIB, avail=300 * MIB - 1)
        self.assertIn("cần ~300 MB", self.activate_pf(spec_copy(), st)[0])
        self.stub(cur=390 * MIB, avail=550 * MIB - 1)   # 1,25 x 390 vượt MemoryMax 400M nên bị chặn ở 400 + 150
        self.assertIn("cần ~550 MB", self.activate_pf(spec_copy(), st)[0])

    def test_preflight_estimate_without_reading_falls_back_to_memory_max_or_300(self):
        st = {"active": self.REL_OLD}
        self.stub(cur=None, avail=550 * MIB - 1)   # MemoryMax 400M + 150
        self.assertIn("cần ~550 MB", self.activate_pf(spec_copy(), st)[0])
        self.stub(cur=None, avail=450 * MIB - 1)   # không MemoryMax: 300 + 150
        self.assertIn("cần ~450 MB", self.activate_pf(spec_copy(memory_max=None), st)[0])
        self.stub(cur=None, avail=450 * MIB)
        self.assertIsNone(self.activate_pf(spec_copy(memory_max=None), {})[0])   # deploy đầu tiên
        self.stub(cur=(1 << 64) - 1, avail=450 * MIB)   # cgroup không giới hạn báo UINT64_MAX: coi như không có số đo
        self.assertIsNone(self.activate_pf(spec_copy(memory_max=None), st)[0])

    def test_preflight_same_release_restart_adds_old_instance_usage_to_available(self):
        st = {"active": self.REL_NEW}
        self.stub(cur=200 * MIB, avail=200 * MIB)   # cần 400 MiB, trống 200 + bản cũ đang giữ 200
        self.assertIsNone(self.activate_pf(spec_copy(), st, self.REL_NEW)[0])
        self.stub(cur=200 * MIB, avail=200 * MIB - 1)
        self.assertIsNotNone(self.activate_pf(spec_copy(), st, self.REL_NEW)[0])
        self.stub(cur=200 * MIB, avail=200 * MIB)   # bản khác bản đang chạy thì KHÔNG được cộng
        self.assertIsNotNone(self.activate_pf(spec_copy(), {"active": self.REL_OLD}, self.REL_NEW)[0])

    def test_preflight_static_only_skips_memory_but_checks_disk(self):
        spec = spec_copy(python=None, memory_max=None, proxy=[], shared=[])
        self.stub(avail=0, free=500 * MIB)
        err, out = self.activate_pf(spec, None)
        self.assertIsNone(err, out)
        self.assertNotIn("RAM trống", out)
        self.assertIn("đĩa trống ~500 MB (cần ~500 MB): đủ", out)
        self.stub(avail=0, free=500 * MIB - 1)
        self.assertIn("Đĩa trống ~499 MB, cần ~500 MB", self.activate_pf(spec, None)[0])

    def test_preflight_disk_need_is_twice_release_size_over_500_mib(self):
        st = {"active": self.REL_OLD}
        spec = spec_copy(python=None, memory_max=None, proxy=[], shared=[])
        self.stub(free=1000 * MIB, rel_size=300 * MIB)   # 2 x 300 > 500
        self.assertIsNone(self.activate_pf(spec, st)[0])
        self.stub(free=600 * MIB - 1, rel_size=300 * MIB)
        self.assertIn("Đĩa trống ~599 MB, cần ~600 MB", self.activate_pf(spec, st)[0])

    def test_preflight_refusal_in_job_changes_nothing(self):
        m = self.m
        write_spec(m, spec_copy(), {"active": self.REL_OLD, "port": 8100, "previous": None, "history": []})
        os.makedirs(m.app_dir("demo", "releases", self.REL_NEW, "frontend", "dist"))
        with open(m.app_dir("demo", "releases", self.REL_NEW, "frontend", "dist", "index.html"), "w") as f:
            f.write("x")
        self.stub(cur=200 * MIB, avail=MIB)
        calls = []
        m.sh = lambda *a, **k: calls.append(("sh", a)) or 0
        m.write_file = lambda *a, **k: calls.append(("write_file", a))
        m.site_probe = lambda s: calls.append(("site_probe", s["name"])) or {}
        m.run = lambda argv, **k: calls.append(("run", argv)) or (0, "")
        out = capture(m.job_app_activate, "demo", self.REL_NEW)
        self.assertIn("!! Fail: RAM trống ~1 MB, cần ~400 MB", out)
        self.assertIn("Không kích hoạt; bản cũ vẫn phục vụ.", out)
        self.assertEqual([], [c for c in calls if c[0] in ("sh", "write_file", "site_probe")], calls)
        self.assertEqual([], [c for c in calls if c[0] == "run" and c[1][:2] in (["systemctl", "start"], ["systemctl", "restart"], ["systemctl", "reload"])])
        self.assertEqual(self.REL_OLD, m.app_state("demo")["active"])

    # -- prepare: chỉ đĩa

    def prepare_pf(self, spec, state):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            try:
                self.m.preflight_prepare(spec, state)
                return None, buf.getvalue()
            except self.m.Fail as e:
                return str(e), buf.getvalue()

    def test_preflight_prepare_refuses_one_byte_below_and_passes_at_equality(self):
        spec, st = spec_copy(), {"active": self.REL_OLD}
        self.stub(free=800 * MIB, rel_size=400 * MIB)   # max(500, 800) MiB
        err, out = self.prepare_pf(spec, st)
        self.assertIsNone(err, out)
        self.assertIn("đĩa trống ~800 MB (cần ~800 MB): đủ", out)
        self.assertNotIn("RAM trống", out)
        self.stub(free=800 * MIB - 1, rel_size=400 * MIB)
        err, _ = self.prepare_pf(spec, st)
        self.assertIn("Đĩa trống ~799 MB, cần ~800 MB", err)
        self.assertTrue(err.endswith("Không kích hoạt; bản cũ vẫn phục vụ."), err)

    def test_preflight_prepare_without_active_release_needs_500_mib(self):
        spec = spec_copy()
        self.stub(free=500 * MIB, rel_size=999 * MIB)   # không có release đang chạy thì không đo kích thước
        self.assertIsNone(self.prepare_pf(spec, {})[0])
        self.stub(free=500 * MIB - 1)
        self.assertIn("cần ~500 MB", self.prepare_pf(spec, {})[0])

    def test_preflight_dry_without_overrides_prints_one_skip_line_in_activate_and_prepare(self):
        m = self.m
        write_spec(m, spec_copy(), {"active": self.REL_OLD, "port": 8100, "previous": None, "history": []})
        line = "▸ kiểm tra RAM/đĩa: bỏ qua khi chạy thử"
        self.assertEqual(1, capture(m.job_app_activate, "demo", self.REL_NEW).count(line))
        self.assertEqual(1, capture(m.job_app_prepare, "demo").count(line))


if __name__ == "__main__":
    unittest.main()

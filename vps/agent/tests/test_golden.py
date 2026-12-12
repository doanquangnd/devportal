# -*- coding: utf-8 -*-
"""Test golden cho vpsctl: chụp đầu ra của code chưa sửa, mọi lần sau phải giống hệt.

Chính sách (Phase 1, CORE-01):
- Fixture trong golden/ được sinh từ vpsctl 0.8.2 chưa bị refactor và KHÔNG sửa tay.
- golden/dry-*.txt (log DRY của activate/prepare/CI): chỉ tạo lại bằng UPDATE_GOLDEN=1; plan sau nếu làm
  log đổi (thêm khóa, preflight, bước có bảo vệ...) phải tạo lại và nêu rõ phần thay đổi dự kiến trong commit.
- golden/render-*.txt (vhost nginx và unit systemd sinh ra): KHÔNG được đổi trong Phase 1. Chỉ tạo lại được
  bằng UPDATE_RENDER_GOLDEN=1, và golden/render.sha256 ghim hash của chúng nên đổi một byte là test đỏ.
- Fixture thiếu là lỗi, không bao giờ tự tạo khi chạy bình thường.
"""
import hashlib
import os
import shutil
import tempfile
import unittest

from vpsctl_harness import capture, load_vpsctl, normalize, spec_copy, write_spec

GOLDEN_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "golden")
PIN_FILE = os.path.join(GOLDEN_DIR, "render.sha256")


def _sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def _render_files():
    return sorted(f for f in os.listdir(GOLDEN_DIR) if f.startswith("render-") and f.endswith(".txt"))


def _write_pin():
    with open(PIN_FILE, "w") as f:
        for name in _render_files():
            f.write("%s  %s\n" % (_sha(os.path.join(GOLDEN_DIR, name)), name))


def check_golden(name, text):
    """So `text` với golden/<name>. UPDATE_GOLDEN=1 ghi dry-*, UPDATE_RENDER_GOLDEN=1 ghi render-*."""
    path = os.path.join(GOLDEN_DIR, name)
    if name.startswith("dry-") and os.environ.get("UPDATE_GOLDEN") == "1":
        os.makedirs(GOLDEN_DIR, exist_ok=True)
        with open(path, "w") as f:
            f.write(text)
        return
    if name.startswith("render-") and os.environ.get("UPDATE_RENDER_GOLDEN") == "1":
        os.makedirs(GOLDEN_DIR, exist_ok=True)
        with open(path, "w") as f:
            f.write(text)
        _write_pin()
        return
    if not os.path.isfile(path):
        raise AssertionError("thiếu fixture golden/%s (không tự tạo; dùng UPDATE_GOLDEN=1 / UPDATE_RENDER_GOLDEN=1)" % name)
    with open(path) as f:
        want = f.read()
    if want != text:
        import difflib
        diff = "".join(difflib.unified_diff(want.splitlines(True), text.splitlines(True),
                                            "golden/" + name, "hiện tại", n=2))
        raise AssertionError("khác fixture golden/%s:\n%s" % (name, diff or "(khác ở ký tự xuống dòng cuối)"))


class GoldenBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vpsctl-golden-")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.m = load_vpsctl(self.tmp)

    def norm(self, text):
        return normalize(text, self.tmp)


REL = "20261211-120000-abc1234"      # release mới trong các ca activate / render
REL_OLD = "20261210-090000-1111111"  # release đang chạy trước đó
CI_SHA = "0123456789abcdef0123456789abcdef01234567"


def static_only_spec():
    """App chỉ có static (không python): vhost không có upstream, activate không chạy unit."""
    return spec_copy(name="site", user="app-site", domain="site.example.com", repo="git@github.com:example/site.git",
                     static="dist", python=None, proxy=[], shared=[], memory_max=None, health="/", ports=[8102, 8103])


class RenderGolden(GoldenBase):
    """render_vhost / render_unit: văn bản nginx và systemd sinh ra. Ghim sha256, không được đổi trong Phase 1."""

    def test_vhost_http(self):
        self.m.has_cert = lambda d: False
        text = self.m.render_vhost(spec_copy(), REL, 8100)
        check_golden("render-vhost-http.txt", self.norm(text))

    def test_vhost_ssl_http2(self):
        self.m.has_cert = lambda d: True
        self.m.nginx_http2_on = lambda: True
        text = self.m.render_vhost(spec_copy(), REL, 8100)
        check_golden("render-vhost-ssl-http2.txt", self.norm(text))

    def test_vhost_ssl_nohttp2(self):
        self.m.has_cert = lambda d: True
        self.m.nginx_http2_on = lambda: False
        text = self.m.render_vhost(spec_copy(), REL, 8100)
        check_golden("render-vhost-ssl-nohttp2.txt", self.norm(text))

    def test_vhost_static_only(self):
        text = self.m.render_vhost(static_only_spec(), REL, None)
        check_golden("render-vhost-static-only.txt", self.norm(text))

    def test_unit_python(self):
        check_golden("render-unit-python.txt", self.norm(self.m.render_unit(spec_copy())))

    def test_render_pin(self):
        if os.environ.get("UPDATE_RENDER_GOLDEN") == "1":
            self.skipTest("đang tạo lại render-*.txt bằng UPDATE_RENDER_GOLDEN=1")
        with open(PIN_FILE) as f:
            pinned = dict((l.split("  ", 1)[1], l.split("  ", 1)[0]) for l in f.read().splitlines() if l.strip())
        self.assertEqual(sorted(pinned), _render_files(), "render.sha256 phải liệt kê đúng các file render-*.txt")
        for name, digest in pinned.items():
            self.assertEqual(digest, _sha(os.path.join(GOLDEN_DIR, name)),
                             "golden/%s lệch render.sha256 (chỉ UPDATE_RENDER_GOLDEN=1 mới được đổi)" % name)


class DryLogGolden(GoldenBase):
    """Log DRY của các job activate / prepare / CI deploy (stdout của job, đã chuẩn hóa)."""

    def activate(self, spec, state, rel):
        write_spec(self.m, spec, state)
        return self.norm(capture(self.m.job_app_activate, spec["name"], rel))

    def activate_first(self):
        return self.activate(spec_copy(), None, REL)

    def test_activate_first(self):
        check_golden("dry-activate-first.txt", self.activate_first())

    def test_activate_flip(self):
        st = {"active": REL_OLD, "port": 8100, "previous": None, "history": []}
        check_golden("dry-activate-flip.txt", self.activate(spec_copy(), st, REL))

    def test_activate_rollback(self):
        st = {"active": REL, "port": 8101, "previous": REL_OLD, "history": []}
        check_golden("dry-activate-rollback.txt", self.activate(spec_copy(), st, REL_OLD))

    def test_activate_same_release(self):
        st = {"active": REL, "port": 8100, "previous": REL_OLD, "history": []}
        check_golden("dry-activate-same.txt", self.activate(spec_copy(), st, REL))

    def test_activate_static_only(self):
        check_golden("dry-activate-static-only.txt", self.activate(static_only_spec(), None, REL))

    def test_activate_adopt(self):
        old = os.path.join(self.tmp, "home", "old", "app")
        os.makedirs(os.path.join(old, "backend"))
        for rel in ("backend/.env", "backend/app.db"):
            with open(os.path.join(old, rel), "w") as f:
                f.write("x\n")
        av = os.path.join(self.m.NGX_AV, "old.conf")
        with open(av, "w") as f:
            f.write("# vhost cũ\n")
        os.symlink(av, os.path.join(self.m.NGX_EN, "old.conf"))
        spec = spec_copy(shared=["backend/.env", "backend/app.db"],
                         adopt={"from": old, "unit": "old-app.service", "vhost": av})
        check_golden("dry-activate-adopt.txt", self.activate(spec, {}, REL))
        self.assertTrue(os.path.lexists(av), "DRY không được chuyển file vhost cũ")

    def prepare(self, spec, state, *args):
        write_spec(self.m, spec, state)
        return self.norm(capture(self.m.job_app_prepare, spec["name"], *args))

    def test_prepare_python(self):
        check_golden("dry-prepare-python.txt", self.prepare(spec_copy(), None))

    def test_prepare_uv_sync(self):
        spec = spec_copy()
        spec["python"]["requirements"] = []
        check_golden("dry-prepare-uvsync.txt", self.prepare(spec, None))

    def test_prepare_static_copy(self):
        st = {"active": REL_OLD, "port": None, "previous": None, "history": []}
        check_golden("dry-prepare-static-copy.txt", self.prepare(static_only_spec(), st, "-", "copy-static"))

    def test_ci_deploy(self):
        spec = spec_copy(build={"where": "local", "dir": "frontend", "cmd": "pnpm run build",
                                "out": "frontend/dist", "env_files": []})
        st = {"active": REL_OLD, "port": 8100, "previous": None, "history": []}
        write_spec(self.m, spec, st)
        check_golden("dry-ci-deploy.txt", self.norm(capture(self.m.job_app_ci_deploy, "demo", CI_SHA)))

    def test_deterministic(self):
        """Hai lần chạy trong hai thư mục tạm khác nhau cho văn bản chuẩn hóa giống hệt nhau."""
        tmp2 = tempfile.mkdtemp(prefix="vpsctl-golden-")
        self.addCleanup(shutil.rmtree, tmp2, True)
        m2 = load_vpsctl(tmp2)
        write_spec(m2, spec_copy())
        second = normalize(capture(m2.job_app_activate, "demo", REL), tmp2)
        self.assertEqual(self.activate_first(), second)


if __name__ == "__main__":
    unittest.main()

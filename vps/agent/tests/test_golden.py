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

from vpsctl_harness import (MAILCHECKER_LIKE, capture, load_vpsctl, normalize, spec_copy, write_spec)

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


REL = "20261211-120000-abc1234"


class DryLogGolden(GoldenBase):
    def activate_first(self):
        write_spec(self.m, spec_copy())
        return self.norm(capture(self.m.job_app_activate, "demo", REL))

    def test_activate_first(self):
        check_golden("dry-activate-first.txt", self.activate_first())


if __name__ == "__main__":
    unittest.main()

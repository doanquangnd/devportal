# -*- coding: utf-8 -*-
"""Harness test cho vpsctl: nạp vpsctl như một module (không sửa vpsctl), chạy hàm job ở chế độ DRY.

Mọi đường dẫn (state, apps root, backup root, nginx) trỏ vào một thư mục tạm; `run` bị thay bằng bộ ghi
lệnh luôn trả (0, "") nên không có lệnh thật nào (systemctl, git, nginx...) chạy trên máy đang test.
Chỉ dùng thư viện chuẩn của Python.
"""
import contextlib
import copy
import importlib.machinery
import importlib.util
import io
import itertools
import json
import os
import re
import socket
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
AGENT = os.path.normpath(os.path.join(HERE, "..", "vpsctl"))

_counter = itertools.count(1)
_ENV_KEYS = ("VPSCTL_STATE", "VPSCTL_APPS_ROOT", "VPSCTL_BACKUP_ROOT", "VPSCTL_DRYRUN")

# Spec v1 (không có khóa "schema") dựng giống file spec thật trên VPS của app mailchecker.
MAILCHECKER_LIKE = {
    "name": "demo",
    "user": "app-demo",
    "domain": "demo.example.com",
    "aliases": [],
    "repo": "git@github.com:example/demo.git",
    "branch": "main",
    "static": "frontend/dist",
    "spa": True,
    "proxy": ["/api/"],
    "health": "/health",
    "max_body": "16m",
    "memory_max": "400M",
    "keep": 3,
    "shared": ["backend/.env"],
    "python": {
        "dir": "backend",
        "version": "3.11",
        "requirements": ["requirements.txt"],
        "cmd": "main.py --port ${PORT}",
        "pythonpath": None,
        "env_file": "backend/.env",
    },
    "build": None,
    "adopt": None,
    "databases": [],
    "ports": [8100, 8101],
}


def load_vpsctl(tmp):
    """Nạp vpsctl vào một module mới, mọi thứ trỏ vào thư mục tạm `tmp`, DRY=True, lệnh ngoài bị chặn."""
    sys.dont_write_bytecode = True   # SourceFileLoader không được ghi __pycache__ cạnh vpsctl
    new = {"VPSCTL_STATE": os.path.join(tmp, "st"), "VPSCTL_APPS_ROOT": os.path.join(tmp, "srv"),
           "VPSCTL_BACKUP_ROOT": os.path.join(tmp, "bak")}
    saved = {k: os.environ.get(k) for k in _ENV_KEYS}
    try:
        os.environ.update(new)
        os.environ.pop("VPSCTL_DRYRUN", None)   # DRY đặt trực tiếp trên module, không qua môi trường
        name = "vpsctl_%d" % next(_counter)
        loader = importlib.machinery.SourceFileLoader(name, AGENT)
        spec = importlib.util.spec_from_loader(name, loader)
        m = importlib.util.module_from_spec(spec)
        loader.exec_module(m)
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
    nginx = os.path.join(tmp, "nginx")
    m.NGX_AV = os.path.join(nginx, "sites-available")
    m.NGX_EN = os.path.join(nginx, "sites-enabled")
    m.NGX_LOGFMT = os.path.join(nginx, "logformat.conf")
    for d in (m.NGX_AV, m.NGX_EN):
        os.makedirs(d, exist_ok=True)
    with open(m.NGX_LOGFMT, "w") as f:   # có file này thì vhost mang " vpsportal" ở access_log như production
        f.write("# test logformat\n")
    m.DRY = True
    m.has_cert = lambda domain: False
    m.nginx_http2_on = lambda: False
    m.run_calls = []

    def fake_run(argv, timeout=20, check=False, merge=False):
        m.run_calls.append(list(argv))
        return 0, ""

    m._real_run = m.run   # run gốc của vpsctl: test có thể bọc run rồi gọi lại bản thật
    m.run = fake_run
    return m


def capture(fn, *args):
    """Gọi fn(*args), trả về mọi thứ nó in ra stdout. Nếu raise Fail thì thêm dòng '!! Fail: ...'."""
    buf = io.StringIO()
    fail_cls = fn.__globals__["Fail"]   # fn thuộc module vpsctl vừa nạp
    with contextlib.redirect_stdout(buf):
        try:
            fn(*args)
        except fail_cls as e:
            print("!! Fail: %s" % e)
    return buf.getvalue()


def normalize(text, tmp):
    """Bỏ mọi thứ phụ thuộc máy/thời điểm để fixture giống hệt nhau giữa các lần chạy."""
    # tên unit dừng trễ: vpsctl-stop-<unit>-<4 hex ngẫu nhiên> (làm trước khi thay timestamp)
    text = re.sub(r"(vpsctl-stop-[A-Za-z0-9-]*)-[0-9a-f]{4}(?![0-9A-Za-z])", r"\1-<RND>", text)
    text = text.replace(tmp, "<ROOT>")
    real = os.path.realpath(tmp)
    if real != tmp:
        text = text.replace(real, "<ROOT>")
    text = re.sub(r"\d{8}-\d{6}", "<TS>", text)
    text = re.sub(r"\(\d+s\)", "(<N>s)", text)
    host = socket.gethostname()
    if len(host) >= 4:
        text = re.sub(r"(?<![A-Za-z0-9.-])%s(?![A-Za-z0-9.-])" % re.escape(host), "<HOST>", text)
    return text


def write_spec(m, spec, state=None):
    """Ghi thẳng spec (và state) vào APPS_DIR, bỏ qua app_validate để dùng đúng hình dạng file v1 hiện có."""
    os.makedirs(m.APPS_DIR, exist_ok=True)
    name = spec["name"]
    with open(os.path.join(m.APPS_DIR, name + ".json"), "w") as f:
        json.dump(spec, f, ensure_ascii=False, indent=1)
    if state is not None:
        with open(os.path.join(m.APPS_DIR, name + ".state.json"), "w") as f:
            json.dump(state, f, ensure_ascii=False, indent=1)


def spec_copy(**changes):
    """Bản sao sâu của MAILCHECKER_LIKE kèm các khóa ghi đè."""
    s = copy.deepcopy(MAILCHECKER_LIKE)
    s.update(changes)
    return s

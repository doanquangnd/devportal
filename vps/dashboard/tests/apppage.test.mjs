/* UI-06, D-04, CORE-08: trang app theo Màn 4 — sáu tab, ánh xạ link cũ, đầu trang, bảng release, danh sách file môi trường. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const P = await import('../assets/js/apppage.js');
after(() => dom.dispose());

const SRC = readFileSync(new URL('../assets/js/apppage.js', import.meta.url), 'utf8');
const r = (o = {}) => ({ ok: true,
  spec: { name: 'demo', domain: 'demo.test', repo: 'git@github.com:o/r.git', branch: 'main', python: { version: '3.12', env_file: 'backend/.env' }, static: null, ...o.spec },
  summary: { name: 'demo', domain: 'demo.test', type: 'python', active: 'r2', state: 'active', ssl: true, port: 8100, ...o.summary },
  state: { active: 'r2', previous: 'r1' },
  releases: [{ id: 'r3', sha: 'cccccccccc', subject: 'ba' }, { id: 'r2', sha: 'bbbbbbbbbb', subject: 'hai' }, { id: 'r1', sha: 'aaaaaaaaaa', subject: 'một' }], ...o.top });

test('TABS đúng sáu tab của đặc tả, đúng thứ tự', () => {
  assert.deepEqual(P.TABS, [['deploy', 'Deploy'], ['overview', 'Tổng quan'], ['env', 'Biến môi trường'], ['log', 'Log'], ['domain', 'Domain & SSL'], ['settings', 'Cài đặt']]);
});

test('mapTab: link cũ về tab mới, thiếu hoặc lạ thì Deploy', () => {
  for (const [from, to] of [['release', 'deploy'], ['ci', 'deploy'], ['backup', 'settings'], ['log', 'log'], ['overview', 'overview'], ['env', 'env'], ['domain', 'domain'],
    [undefined, 'deploy'], [null, 'deploy'], ['nope', 'deploy']]) assert.equal(P.mapTab(from), to, String(from));
});

test('appHeader app Python: domain đã escape, Python 3.12, cổng, slice, Terminal và Deploy chính', () => {
  const h = P.appHeader(r({ spec: { domain: 'a<b>.test' } }), 'demo');
  assert.ok(h.includes('a&lt;b&gt;.test') && !h.includes('a<b>.test'));
  for (const w of ['Python 3.12', '8100', 'app-demo.slice', 'data-p="terminal"', 'Mở site', 'Website &amp; app']) assert.ok(h.includes(w), w);
  assert.match(h, /<button type="button" class="primary" data-p="deploy">Deploy<\/button>/);
  assert.ok(h.includes('data-p="stop"') && !h.includes('data-p="start"'), 'D-04: Tắt tiến trình ở đầu trang cho app Python');
});

test('appHeader app tĩnh: hiện Tĩnh, không có slice, cổng hay nút tiến trình', () => {
  const h = P.appHeader(r({ spec: { python: null, static: 'dist' }, summary: { type: 'static', state: 'static', port: null } }), 'demo');
  assert.ok(h.includes('Tĩnh'));
  assert.ok(!h.includes('.slice') && !h.includes('data-p="stop"') && !h.includes('data-p="start"') && !h.includes('cổng'));
  assert.ok(P.appHeader(r({ summary: { state: 'inactive' } }), 'demo').includes('data-p="start"'));
});

test('releaseRows: bản đang chạy gắn nhãn, mọi bản khác có Rollback với data-rel', () => {
  const html = P.releaseRows(r());
  assert.equal((html.match(/data-p="activate"/g) || []).length, 2);
  assert.ok(html.includes('data-rel="r3"') && html.includes('data-rel="r1"') && !html.includes('data-rel="r2"'));
  assert.match(html, /class="tag ok"[^>]*>.*?đang chạy/);
  assert.ok(html.includes('Rollback'));
  assert.ok(html.includes('<span class="mono">bbbbbbb</span>'));
  const x = P.releaseRows(r({ top: { releases: [{ id: 'r"><x', sha: 's', subject: '<i>', static: 'pending' }], state: { active: 'q' } } }));
  assert.ok(!x.includes('<x') && !x.includes('<i>') && x.includes('Build + kích hoạt'));
});

test('envFiles: shared, python.env_file, build.env_files, không trùng, theo thứ tự; chỉ tên file', () => {
  const spec = { shared: ['backend/.env', 'uploads'], python: { env_file: 'backend/.env' }, build: { env_files: ['frontend/.env.production', 'uploads'] } };
  assert.deepEqual(P.envFiles(spec), ['backend/.env', 'uploads', 'frontend/.env.production']);
  assert.deepEqual(P.envFiles({ python: { env_file: 'x.env' } }), ['x.env']);
  assert.deepEqual(P.envFiles({}), []);
  assert.deepEqual(P.envFiles(null), []);
});

test('sshCommand dựng ssh -p <port> <user>@<host>', () => {
  assert.equal(P.sshCommand({ host: '10.0.0.5', port: 2222, user: 'deploy' }), 'ssh -p 2222 deploy@10.0.0.5');
});

test('mã nguồn: không còn thuộc tính style, có CSS riêng, hành động deploy / activate / ssl giữ chụp srv và gọi chuỗi cũ', () => {
  assert.ok(!/style=/.test(SRC), 'apppage.js còn thuộc tính style');
  assert.ok(existsSync(new URL('../assets/css/apppage.css', import.meta.url)));
  assert.ok(/deployChain\(name, s, \{ rel: x\.id, activateOnly: true, srv \}\)/.test(SRC));
  assert.ok(/deployChain\(name, s, \{ job: k, srv \}\)/.test(SRC));
  assert.ok(/const srv = ctx\.cur\(\);/.test(SRC));
  assert.ok(SRC.includes("['env', 'Biến môi trường']") && !SRC.includes("['release', 'Release']"));
});

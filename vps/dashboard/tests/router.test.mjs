/* Bộ định tuyến (UI-02): đọc địa chỉ, ánh xạ địa chỉ cũ, href khứ hồi, D-05 cho "Git & deploy". Thuần hàm, không cần DOM. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GLOBAL_PAGES, PAGES, SERVER_PAGES, gitDeployHref, href, isServerPage, parseHash } from '../assets/js/router.js';

test('danh sách trang: toàn bộ + theo server, không trùng', () => {
  assert.deepEqual(GLOBAL_PAGES, ['overview', 'servers', 'alerts', 'jobs']);
  assert.equal(PAGES.length, GLOBAL_PAGES.length + SERVER_PAGES.length);
  assert.equal(new Set(PAGES).size, PAGES.length);
});

test('hash rỗng hoặc # là Tổng quan, chưa chọn server', () => {
  for (const h of ['', '#']) {
    const r = parseHash(h);
    assert.equal(r.page, 'overview');
    assert.equal(r.srv, null);
  }
});

test('trang toàn bộ, kèm hoặc không kèm server', () => {
  assert.equal(parseHash('#p=servers').page, 'servers');
  const r = parseHash('#p=alerts&srv=a');
  assert.equal(r.page, 'alerts');
  assert.equal(r.srv, 'a');
});

test('địa chỉ cũ: #srv=a → Tổng quan chọn a; #srv=a&p=jobs|alerts → trang toàn bộ', () => {
  assert.deepEqual([parseHash('#srv=a').page, parseHash('#srv=a').srv], ['overview', 'a']);
  assert.deepEqual([parseHash('#srv=a&p=jobs').page, parseHash('#srv=a&p=jobs').srv], ['jobs', 'a']);
  assert.deepEqual([parseHash('#srv=a&p=alerts').page, parseHash('#srv=a&p=alerts').srv], ['alerts', 'a']);
  assert.equal(parseHash('#srv=a&p=overview').page, 'overview');
});

test('#add mở Máy chủ và báo add', () => {
  const r = parseHash('#add');
  assert.equal(r.page, 'servers');
  assert.equal(r.add, true);
  assert.equal(parseHash('#p=servers').add, false);
});

test('trang theo server, app và tab', () => {
  assert.equal(parseHash('#srv=a&p=monitor').page, 'monitor');
  assert.equal(parseHash('#srv=a&p=monitor').srv, 'a');
  const r = parseHash('#srv=a&p=app&app=demo&t=log');
  assert.deepEqual([r.page, r.app, r.tab], ['app', 'demo', 'log']);
  assert.equal(parseHash('#srv=a&p=app').page, 'apps');
  assert.equal(parseHash('#srv=a&p=app').app, null);
});

test('trang lạ rơi về Tổng quan nhưng giữ server', () => {
  const r = parseHash('#srv=a&p=nope');
  assert.deepEqual([r.page, r.srv], ['overview', 'a']);
  assert.equal(parseHash('#p=__proto__').page, 'overview');
});

test('href: trang toàn bộ và trang theo server', () => {
  assert.equal(href('servers'), '#p=servers');
  assert.equal(href('servers', { srv: 'a' }), '#p=servers&srv=a');
  assert.equal(href('monitor', { srv: 'a' }), '#srv=a&p=monitor');
  assert.equal(href('nope', { srv: 'a' }), '#p=overview&srv=a');
});

test('href khứ hồi qua parseHash, kể cả id có khoảng trắng và &', () => {
  for (const srv of ['a', 'my srv', 'x&y=1', 'ô tô']) {
    for (const page of PAGES) {
      const o = page === 'app' ? { srv, app: 'de mo&1', tab: 'log' } : { srv };
      const r = parseHash(href(page, o));
      assert.equal(r.page, page, `${page} / ${srv}`);
      assert.equal(r.srv, srv);
      if (page === 'app') assert.deepEqual([r.app, r.tab], ['de mo&1', 'log']);
    }
  }
});

test('href mã hoá ký tự đặc biệt, không để lọt vào tham số khác', () => {
  const h = href('app', { srv: 'a', app: 'x&p=jobs', tab: 'y#z' });
  assert.ok(!h.includes('&p=jobs'));
  assert.equal(parseHash(h).page, 'app');
});

test('isServerPage', () => {
  assert.equal(isServerPage('apps'), true);
  assert.equal(isServerPage('app'), true);
  assert.equal(isServerPage('jobs'), false);
  assert.equal(isServerPage('servers'), false);
  assert.equal(isServerPage('nope'), false);
});

test('D-05: Git & deploy mở app xem gần nhất, rồi app duy nhất, rồi Website & app', () => {
  const two = [{ name: 'x' }, { name: 'y' }];
  assert.equal(gitDeployHref('a', two, 'y'), href('app', { srv: 'a', app: 'y' }));
  assert.equal(gitDeployHref('a', two, 'gone'), '#srv=a&p=apps');
  assert.equal(gitDeployHref('a', two, null), '#srv=a&p=apps');
  assert.equal(gitDeployHref('a', [{ name: 'only' }], null), href('app', { srv: 'a', app: 'only' }));
  assert.equal(gitDeployHref('a', [{ name: 'only' }], 'gone'), href('app', { srv: 'a', app: 'only' }));
  assert.equal(gitDeployHref('a', null, 'y'), '#srv=a&p=apps');
  assert.equal(gitDeployHref('a', [], null), '#srv=a&p=apps');
});

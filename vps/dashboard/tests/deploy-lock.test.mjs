/* CORE-05: chuỗi deploy giữ app từ đầu tới cuối (dấu deploy ở vpsctl). Phía dashboard phải:
 * - gửi deploy-hold trước mọi việc khác, rồi dùng MỘT token cho prepare, upload, activate;
 * - không làm gì nếu hold bị từ chối (đang có chuỗi / thao tác khác);
 * - nhả dấu (deploy-release) khi chuỗi dừng giữa chừng, và không nhả khi activate đã chạy xong;
 * - mọi request vẫn chỉ tới server chọn lúc bấm. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { initApps, deployChain, newChainToken } = await import('../assets/js/apps.js');
after(() => dom.dispose());

const REL = '20261212-000000-abc1234';
const BUSY = 'Đang có thao tác khác chạy (deploy app demo): đợi xong rồi thử lại';
const RE_TOKEN = /^@dc\.[0-9a-f]{16}$/;

/** VPS giả có mô hình dấu deploy: một chủ (token) mỗi app, hold của token khác bị từ chối. */
function fakeAgent(opt = {}) {
  const st = { owner: opt.owner ?? null, releases: [], holds: [] };
  const seen = new Set();
  const poll = (key, text, state = 'done') => {
    const first = !seen.has(key);
    seen.add(key);
    return { ok: true, state, code: 0, text: first ? text : '', offset: first ? text.length : 0 };
  };
  let jobs = 0;
  dom.onFetch((req) => {
    const u = new URL(req.url, 'http://x/');
    const post = req.method === 'POST';
    const k = u.searchParams.get(post ? 'act' : 'part');
    const b = req.body || {};
    if (post && k === 'deploy-hold') {
      st.holds.push(b.chain);
      if (st.owner && st.owner !== b.chain) return { ok: false, out: BUSY };
      st.owner = b.chain;
      return { ok: true };
    }
    if (post && k === 'deploy-release') {
      const released = st.owner === b.chain;
      if (released) st.owner = null;
      st.releases.push({ chain: b.chain, id: b.id, app: b.app, released });
      return { ok: true, released };
    }
    if (post && k === 'job') {
      jobs++;
      if (opt.failJob === b.kind) return { ok: false, out: 'job lỗi ' + b.kind };
      if (b.kind === 'app-activate') st.owner = null;   // vpsctl nhả dấu khi activate xong (kể cả lỗi)
      return { ok: true, job: 'job-' + jobs, title: 'bước ' + jobs };
    }
    if (!post && k === 'job') {
      const j = u.searchParams.get('job');
      return poll(j, j === 'job-1' && !opt.noRelease ? `::release ${REL}\n` : 'xong bước\n');
    }
    if (post && k === 'app-build') return opt.failBuild ? { ok: false, out: 'build lỗi' } : { ok: true, title: 'build local', ljob: 'lj-1' };
    if (!post && k === 'ljob') {
      opt.duringBuild?.();
      return poll('lj-1', 'built\n', 'done');
    }
    if (post && k === 'app-upload') return opt.failUpload ? { ok: false, out: BUSY } : { ok: true, out: 'đã tải lên' };
    if (!post && k === 'apps') return { ok: true, apps: [] };
    return { ok: true };
  });
  return st;
}

let cur = 'srv-a';
const reset = (id = 'srv-a') => { dom.requests.length = 0; cur = id; };
initApps({ cur: () => cur, href: () => '#', status: () => null });

const kinds = () => dom.requests.map((r) => dom.kindOf(r));
const posts = (kind) => dom.requests.filter((r) => r.method === 'POST' && dom.kindOf(r) === kind);
const FRONTEND = { static: 'frontend/dist' };

test('newChainToken sinh token @dc.<16 hex>, mỗi lần một giá trị', () => {
  const a = newChainToken(), b = newChainToken();
  assert.match(a, RE_TOKEN);
  assert.match(b, RE_TOKEN);
  assert.notEqual(a, b);
});

test('deploy-hold là request đầu tiên; prepare, upload, activate cùng một token', async () => {
  reset();
  const st = fakeAgent();
  await deployChain('demo', FRONTEND, {});
  const first = dom.requests[0];
  assert.equal(dom.kindOf(first), 'deploy-hold', 'chưa giữ app thì chưa được làm gì');
  const tok = first.body.chain;
  assert.match(tok, RE_TOKEN);
  assert.equal(first.body.app, 'demo');
  const jobs = posts('job');
  assert.deepEqual(jobs.map((r) => r.body.kind), ['app-prepare', 'app-activate']);
  for (const r of [...jobs, ...posts('app-upload')]) assert.equal(r.body.chain, tok, `${dom.kindOf(r)} phải mang token của chuỗi`);
  assert.equal(posts('app-upload').length, 1, 'có build + upload');
  assert.equal(posts('deploy-release').length, 0, 'activate đã nhả dấu: không gọi release thừa');
  assert.equal(st.owner, null);
});

test('hold bị từ chối (đang có thao tác khác): không prepare, không build, không release; chuỗi sau vẫn chạy được', async () => {
  reset();
  const st = fakeAgent({ owner: '@dc.' + 'f'.repeat(16) });
  await deployChain('demo', FRONTEND, {});
  assert.deepEqual(kinds().filter((k) => k !== 'apps'), ['deploy-hold']);
  assert.equal(st.owner, '@dc.' + 'f'.repeat(16), 'dấu của chuỗi khác không bị đụng tới');
  reset();
  fakeAgent();
  await deployChain('demo', FRONTEND, {});
  assert.ok(kinds().includes('app-activate') || posts('job').some((r) => r.body.kind === 'app-activate'), 'cờ running không bị kẹt sau lần từ chối');
});

test('lần deploy thứ hai ngay giữa lúc build local bị chặn và không đụng tới dấu của chuỗi đang chạy', async () => {
  reset();
  let second;
  const st = fakeAgent({ duringBuild: () => { second ??= deployChain('demo', FRONTEND, {}); } });
  await deployChain('demo', FRONTEND, {});
  await second;
  assert.equal(posts('deploy-hold').length, 1, 'chuỗi thứ hai không gửi được deploy-hold nào');
  assert.equal(posts('job').filter((r) => r.body.kind === 'app-prepare').length, 1);
  assert.equal(st.owner, null);
});

test('build lỗi: nhả dấu ngay, đúng server và đúng token', async () => {
  reset();
  const st = fakeAgent({ failBuild: true });
  await deployChain('demo', FRONTEND, {});
  const hold = posts('deploy-hold')[0].body.chain;
  assert.deepEqual(st.releases, [{ chain: hold, id: 'srv-a', app: 'demo', released: true }]);
  assert.equal(st.owner, null);
  assert.equal(posts('job').filter((r) => r.body.kind === 'app-activate').length, 0, 'build lỗi thì không activate');
});

test('upload bị từ chối giữa chừng: nhả dấu của chuỗi này', async () => {
  reset();
  const st = fakeAgent({ failUpload: true });
  await deployChain('demo', FRONTEND, {});
  assert.equal(st.releases.length, 1);
  assert.equal(st.releases[0].chain, posts('deploy-hold')[0].body.chain);
});

test('prepare lỗi: nhả dấu (gọi thêm vô hại nếu vpsctl đã nhả)', async () => {
  reset();
  const st = fakeAgent({ failJob: 'app-prepare' });
  await deployChain('demo', FRONTEND, {});
  assert.equal(st.releases.length, 1);
  assert.equal(st.owner, null);
});

test('thiếu mã release sau prepare: nhả dấu', async () => {
  reset();
  const st = fakeAgent({ noRelease: true });
  await deployChain('demo', FRONTEND, {});
  assert.equal(st.releases.length, 1);
  assert.equal(st.owner, null);
});

test('activate lỗi hoặc bị từ chối ở job-start: dashboard vẫn gọi release (vô hại nếu vpsctl đã nhả) và dấu hết', async () => {
  reset();
  const st = fakeAgent({ failJob: 'app-activate' });
  await deployChain('demo', { static: null }, {});
  assert.equal(st.releases.length, 1);
  assert.equal(st.owner, null);
});

test('kích hoạt lại một release có sẵn (activateOnly) cũng giữ app và dùng token ở bước activate', async () => {
  reset();
  const st = fakeAgent();
  await deployChain('demo', FRONTEND, { rel: REL, activateOnly: true });
  assert.equal(dom.kindOf(dom.requests[0]), 'deploy-hold');
  const tok = dom.requests[0].body.chain;
  assert.deepEqual(posts('job').map((r) => [r.body.kind, r.body.chain]), [['app-activate', tok]]);
  assert.equal(st.releases.length, 0);
});

test('tiếp tục chuỗi build+upload từ release có sẵn (không prepare): vẫn giữ app trước khi build', async () => {
  reset();
  fakeAgent();
  await deployChain('demo', FRONTEND, { rel: REL });
  const seq = kinds().filter((k) => k !== 'apps' && k !== 'job' && k !== 'ljob');
  assert.deepEqual(seq, ['deploy-hold', 'app-build', 'app-upload']);
  assert.equal(posts('app-upload')[0].body.chain, posts('deploy-hold')[0].body.chain);
});

test('job lẻ (app-init...) không mang token và không giữ app', async () => {
  reset();
  fakeAgent();
  await deployChain('demo', { static: null }, { job: 'app-init' });
  assert.equal(posts('deploy-hold').length, 0);
  assert.equal(posts('job')[0].body.chain, undefined);
});

test('chọn server khác giữa chừng: hold, upload và release vẫn tới server lúc bấm', async () => {
  reset('srv-a');
  const st = fakeAgent({ failBuild: true, duringBuild: () => {} });
  dom.requests.length = 0;
  // đổi server ngay sau job đầu tiên
  const origFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, init) => { if (init?.method === 'POST' && String(url).includes('act=job') && ++n === 1) cur = 'srv-b'; return origFetch(url, init); };
  try { await deployChain('demo', FRONTEND, {}); } finally { globalThis.fetch = origFetch; }
  const ids = dom.requests.map((r) => dom.serverOf(r)).filter((id) => id != null);
  assert.deepEqual([...new Set(ids)], ['srv-a']);
  assert.equal(st.releases[0].id, 'srv-a');
});

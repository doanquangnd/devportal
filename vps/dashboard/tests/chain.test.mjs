/* CORE-08: chuỗi deploy bắt đầu ở server A phải gửi MỌI request tới A, dù đang chọn server khác giữa chừng. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { initApps, deployChain } = await import('../assets/js/apps.js');
after(() => dom.dispose());

const REL = '20261212-000000-abc1234';

/** Mô phỏng VPS: mỗi job trả một đợt log rồi báo xong; ghi lại thứ tự để test kiểm tra. */
function fakeVps({ onFirstJob, onJob } = {}) {
  let jobs = 0;
  const seen = new Set();
  const poll = (key, text) => {
    const first = !seen.has(key);
    seen.add(key);
    return { ok: true, state: 'done', code: 0, text: first ? text : '', offset: first ? text.length : 0 };
  };
  dom.onFetch((req) => {
    const u = new URL(req.url, 'http://x/');
    const post = req.method === 'POST';
    const k = u.searchParams.get(post ? 'act' : 'part');
    if (post && k === 'job') {
      jobs++;
      if (jobs === 1) onFirstJob?.();
      onJob?.(jobs);
      return { ok: true, job: 'job-' + jobs, title: 'bước ' + jobs };
    }
    if (!post && k === 'job') {
      const j = u.searchParams.get('job');
      return poll(j, j === 'job-1' ? `::release ${REL}\n` : 'xong bước\n');
    }
    if (post && k === 'app-build') return { ok: true, title: 'build local', ljob: 'lj-1' };
    if (!post && k === 'ljob') return poll('lj-1', 'built\n');
    if (post && k === 'app-upload') return { ok: true, out: 'đã tải lên' };
    if (!post && k === 'apps') return { ok: true, apps: [] };
    return { ok: true };
  });
}

let cur = 'srv-a';
const reset = (id) => { dom.requests.length = 0; cur = id; };
initApps({ cur: () => cur, href: () => '#', status: () => null });

const ids = () => dom.requests.map((r) => dom.serverOf(r)).filter((id) => id != null);

test('chuỗi deploy bắt đầu ở srv-a giữ srv-a sau khi chọn srv-b', async () => {
  reset('srv-a');
  fakeVps({ onFirstJob: () => { cur = 'srv-b'; } });
  await deployChain('demo', { static: null }, {});
  assert.ok(dom.requests.length >= 4, 'chuỗi phải gửi prepare, poll, activate, poll');
  assert.deepEqual([...new Set(ids())], ['srv-a'], 'mọi request phải mang id srv-a');
  const refreshAfterFlip = dom.requests.filter((r) => dom.kindOf(r) === 'apps');
  assert.equal(refreshAfterFlip.length, 0, 'không refresh danh sách app khi server đã đổi');
});

test('chuỗi có build local + upload cũng giữ srv-a', async () => {
  reset('srv-a');
  fakeVps({ onFirstJob: () => { cur = 'srv-b'; } });
  await deployChain('demo', { static: 'frontend/dist' }, {});
  const kinds = dom.requests.map((r) => dom.kindOf(r));
  assert.ok(kinds.includes('app-build') && kinds.includes('app-upload'), 'phải đi qua build và upload');
  assert.deepEqual([...new Set(ids())], ['srv-a']);
  assert.equal(kinds.filter((k) => k === 'apps').length, 0);
});

test('chuyển A -> B -> A giữa chừng: vẫn chỉ gửi tới A và refresh cuối chuỗi chạy', async () => {
  reset('srv-a');
  fakeVps({ onJob: (n) => { cur = n === 1 ? 'srv-b' : 'srv-a'; } });
  await deployChain('demo', { static: null }, {});
  assert.deepEqual([...new Set(ids())], ['srv-a']);
  const refresh = dom.requests.filter((r) => dom.kindOf(r) === 'apps');
  assert.equal(refresh.length, 1, 'đang chọn lại srv-a nên phải refresh danh sách app');
  assert.equal(dom.serverOf(refresh[0]), 'srv-a');
});

test('o.srv chụp lúc bấm được dùng dù lúc gọi đang chọn server khác', async () => {
  reset('srv-b');
  fakeVps();
  await deployChain('demo', { static: null }, { srv: 'srv-a' });
  assert.ok(dom.requests.length >= 4);
  assert.deepEqual([...new Set(ids())], ['srv-a']);
  assert.equal(dom.requests.filter((r) => dom.kindOf(r) === 'apps').length, 0, 'srv-b đang chọn: không refresh theo chuỗi của srv-a');
});

test('chưa chọn server: chuỗi không bắt đầu, không gửi request nào, không văng lỗi', async () => {
  reset('');
  fakeVps();
  await assert.doesNotReject(deployChain('demo', { static: null }, {}));
  assert.equal(dom.requests.length, 0);
  // và chuỗi không bị kẹt ở trạng thái "đang chạy": lần sau có server thì chạy được
  reset('srv-a');
  fakeVps();
  await deployChain('demo', { static: null }, {});
  assert.ok(dom.requests.length >= 4);
});

test('các bước chạy đúng thứ tự: prepare -> poll -> activate -> poll, cùng một id', async () => {
  reset('srv-a');
  fakeVps({ onFirstJob: () => { cur = 'srv-b'; } });
  await deployChain('demo', { static: null }, {});
  const seq = dom.requests.filter((r) => ['job'].includes(dom.kindOf(r))).map((r) =>
    r.method === 'POST' ? 'post:' + r.body.kind : 'poll:' + new URL(r.url, 'http://x/').searchParams.get('job'));
  const posts = seq.filter((x) => x.startsWith('post:'));
  assert.deepEqual(posts, ['post:app-prepare', 'post:app-activate']);
  const iPrep = seq.indexOf('post:app-prepare'), iAct = seq.indexOf('post:app-activate');
  assert.ok(seq.slice(iPrep + 1, iAct).length >= 1 && seq.slice(iPrep + 1, iAct).every((x) => x === 'poll:job-1'), 'activate chỉ gửi sau khi job prepare báo xong');
  assert.ok(seq.slice(iAct + 1).length >= 1 && seq.slice(iAct + 1).every((x) => x === 'poll:job-2'));
  assert.deepEqual([...new Set(ids())], ['srv-a']);
});

/* VPS Portal: tab App — danh sách app, khai báo (JSON), deploy (chuẩn bị → build local → tải lên → kích hoạt), release, log. */
import { $, ago, ask, esc, fmtBytes, get, post, tag, toast, toastResult } from './core.js';
import { openCon, trayAdd, trayAppend, trayOpen, trayStatus } from './manage.js';
import { visibleTypes } from './agent.js';

let ctx = null;
let apps = null;
let running = false;      // đang chạy chuỗi deploy (không cho bấm chồng)

const sid = () => encodeURIComponent(ctx.cur());
/** báo trang app (apppage.js) tải lại dữ liệu của app này */
const changed = (name) => document.dispatchEvent(new CustomEvent('vps:app-changed', { detail: name }));

const TEMPLATE = {
  name: 'demo',
  domain: 'demo.example.com',
  repo: 'git@github.com:owner/repo.git',
  branch: 'main',
  static: 'frontend/dist',
  spa: true,
  proxy: ['/api/'],
  health: '/health',
  python: { dir: 'backend', version: '3.12', requirements: ['requirements.txt'], cmd: 'main.py --port ${PORT}', pythonpath: null, env_file: 'backend/.env' },
  shared: ['backend/.env', 'frontend/.env.production'],
  build: { dir: 'frontend', cmd: 'pnpm run build', out: 'frontend/dist', env_files: ['frontend/.env.production'] },
  memory_max: '400M',
  keep: 3,
};

const TYPE_KEYS = { python: ['python', 'proxy', 'health'], static: ['static', 'build', 'spa'] };
/** Mẫu khai báo app mới, chỉ giữ khối của loại app mà agent báo hỗ trợ (đủ static + python thì y hệt TEMPLATE). */
export function newAppTemplate(types) {
  const t = { ...TEMPLATE };
  for (const [type, keys] of Object.entries(TYPE_KEYS)) if (!types.includes(type)) for (const k of keys) delete t[k];
  return t;
}

/* ---------- danh sách ---------- */
/** Tải danh sách app; báo cho sidebar / Tổng quan qua sự kiện vps:apps. */
export async function fetchApps() {
  const id = ctx.cur();
  const r = await get('apps', '&id=' + sid()).catch((e) => ({ ok: false, error: e.message }));
  if (id !== ctx.cur()) return { ok: false, stale: true };
  if (r.ok) { apps = r.apps; document.dispatchEvent(new CustomEvent('vps:apps', { detail: apps })); }
  return r;
}
/** Mức + nhãn trạng thái của một app (dùng chung: bảng app, sidebar, Tổng quan). */
export function appState(a) {
  if (!a.active) return ['', 'chưa deploy'];
  if (a.state === 'static') return ['ok', 'đang phục vụ'];
  return a.state === 'active' ? ['ok', 'đang chạy'] : ['bad', a.state === 'inactive' ? 'đã tắt' : a.state === 'failed' ? 'lỗi' : a.state || '?'];
}
export async function loadApps() {
  const box = $('#c-apps');
  const r = await fetchApps();
  if (r.stale) return;
  if (!r.ok) { box.innerHTML = `<h2>App</h2><div class="err">${esc(r.error)}</div>`; return; }
  box.innerHTML = `<div class="chart-head"><h2>Tất cả app</h2><div class="actions">
      <button type="button" class="sm" data-a="reload">Tải lại</button>
      <button type="button" class="sm primary" data-a="new">Thêm app</button></div></div>
    ${apps.length ? `<div class="scroll"><table>
      <tr><th>App</th><th>Trạng thái</th><th>Release đang chạy</th><th class="num">RAM</th><th></th></tr>
      ${apps.map((a) => `<tr>
        <td><a class="row-title" href="${ctx.href('app', a.name)}">${esc(a.name)}</a> <span class="muted small">${esc(a.type)}</span>
          <div class="small"><a href="${a.ssl ? 'https' : 'http'}://${esc(a.domain)}/" target="_blank" rel="noopener">${esc(a.domain)}</a>
          ${a.ssl ? '' : tag('warn', 'chưa SSL')}</div></td>
        <td>${tag(...appState(a))}${+a.restarts ? ' ' + tag('warn', a.restarts + ' lần tự chạy lại') : ''}</td>
        <td class="small">${a.release ? `<span class="mono">${esc((a.release.sha || '').slice(0, 7))}</span> ${esc(a.release.subject || '')}<div class="muted">${esc(ago(a.release.time))}</div>` : '<span class="muted">chưa có</span>'}</td>
        <td class="num small">${a.memory ? fmtBytes(a.memory) : '–'}</td>
        <td><div class="actions nowrap">
          <a class="btn sm" href="${ctx.href('app', a.name)}">Mở</a>
          <button type="button" class="sm primary" data-a="deploy" data-app="${esc(a.name)}">Deploy</button>
        </div></td></tr>`).join('')}</table></div>`
      : '<div class="empty-state"><b>Chưa có app</b><div class="muted">Khai báo app (repo, domain, cách chạy) rồi deploy từ git. Có thể tạo từ một unit systemd đang chạy.</div><button type="button" class="primary" data-a="new">Thêm app</button></div>'}`;
}

/* ---------- khai báo (JSON) ---------- */
export async function editApp(name) {
  const srv = ctx.cur();      // chụp server lúc bấm: lưu / quét sau đó vẫn tới đúng server này
  let spec = TEMPLATE, title = 'Thêm app';
  const types = visibleTypes(ctx.status?.(), ['static', 'python']);
  if (!name) {
    if (!types.length) { toast('Agent trên server này không báo loại app nào hỗ trợ', 'warn'); return; }
    spec = newAppTemplate(types);
  } else {
    const r = await get('app', `&id=${encodeURIComponent(srv)}&app=${encodeURIComponent(name)}`);
    if (!r.ok) { toastResult(r); return; }
    spec = { ...r.spec };
    delete spec.ports;
    title = 'Sửa app ' + name;
  }
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" class="newform" style="min-width:min(760px,92vw)">
    <div class="head"><b>${esc(title)}</b></div>
    ${name ? '' : `<div class="actions"><input type="text" id="scan-unit" placeholder="unit đang chạy, vd mail-checker-api" style="flex:1">
      <button type="button" class="sm" id="scan-btn">Tạo từ unit đang chạy</button></div>`}
    <textarea id="spec" spellcheck="false" class="mono" style="min-height:420px;font-size:12px">${esc(JSON.stringify(spec, null, 1))}</textarea>
    <div class="muted small">Chỉ lưu khai báo trên VPS, chưa đụng hệ thống. Trường: name, user, domain, aliases, repo, branch, static, spa, proxy,
      health, python{dir,version,requirements,cmd có \${PORT},pythonpath,env_file}, shared, build{dir,cmd,out,env_files}, adopt{from,unit,vhost},
      max_body, memory_max, keep.</div>
    ${name ? '' : `<div class="muted small">Loại app server này hỗ trợ: ${esc(types.join(', '))}</div>`}
    <div class="err" id="spec-err"></div>
    <div class="actions" style="justify-content:flex-end"><button value="cancel" formnovalidate>Đóng</button>
      <button type="button" class="primary" id="spec-save">Lưu</button></div>
  </form>`;
  d.showModal();
  $('#scan-btn')?.addEventListener('click', () => scanToSpec($('#scan-unit').value.trim(), srv));
  $('#spec-save').addEventListener('click', async () => {
    let s;
    try { s = JSON.parse($('#spec').value); } catch (e) { $('#spec-err').textContent = 'JSON lỗi: ' + e.message; return; }
    const r = await post('app-save', { id: srv, spec: s });
    if (!r.ok) { $('#spec-err').textContent = r.out || r.error; return; }
    toast(r.out);
    d.close();
    if (srv !== ctx.cur()) return;   // đã sang server khác: không tải lại / chuyển trang theo dữ liệu của server này
    loadApps();
    changed(s.name);
    if (!name) location.hash = ctx.href('app', s.name);
  });
}

/** Gợi ý khai báo từ kết quả app-scan (unit + vhost + git của app đang chạy). */
async function scanToSpec(unit, srv) {
  if (!unit) return;
  $('#spec-err').textContent = 'đang quét…';
  const r = await get('app-scan', `&id=${encodeURIComponent(srv)}&unit=${encodeURIComponent(unit)}`).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) { $('#spec-err').textContent = r.error; return; }
  $('#spec-err').textContent = '';
  const proj = r.project?.path || r.workdir;
  const rel = (p) => (p && proj && p.startsWith(proj + '/') ? p.slice(proj.length + 1) : p);
  const site = (r.nginx || []).find((x) => x.ssl) || (r.nginx || [])[0] || {};
  const wd = rel(r.workdir) || '.';
  const ut = r.unit_text || '';
  const exec = (ut.match(/^ExecStart=(.*)$/m) || [])[1] || '';
  const args = exec.replace(/^\S+python\S*\s+/, '').replace(new RegExp('\\b' + (r.ports[0] || '0000') + '\\b'), '${PORT}');
  const pp = (ut.match(/^Environment=.*PYTHONPATH=(\S+)/m) || [])[1];
  const envf = (ut.match(/^EnvironmentFile=-?(\S+)/m) || [])[1];
  const ignored = r.git?.ignored || [];
  const shared = [...new Set([rel(envf), ...ignored.filter((f) => /\.env|\.log$|\.jsonl$|\.sqlite3?$|\.db$/.test(f)),
    ...(r.git?.dirty_sample || []).map((l) => l.slice(3)).filter((f) => /\.log$|\.jsonl$|\.sqlite3?$|\.db$/.test(f))].filter(Boolean))];
  const pyv = Object.values(r.venvs || {})[0]?.match(/Python (\d+\.\d+)/)?.[1] || '3.12';
  const stat = rel(site.root);
  const name = (r.unit || unit).replace(/\.service$/, '').replace(/[^a-z0-9-]/g, '').slice(0, 30) || 'app';
  const spec = {
    name, user: r.project?.owner || null, domain: (site.server_name || [])[0] || '',
    repo: r.git?.remotes?.[0] || null, branch: r.git?.branch || 'main',
    static: stat || null, spa: true,
    proxy: stat ? (r.nginx_files ? [...new Set(Object.values(r.nginx_files).flatMap((f) => [...f.text.matchAll(/location\s+(=\s+)?(\/[^\s{]*)\s*\{[^}]*proxy_pass/g)].map((m) => (m[1] ? '= ' : '') + m[2])))] : []) : [],
    health: '/health',
    python: { dir: wd, version: pyv, requirements: Object.keys(r.manifests || {}).filter((f) => f.startsWith(wd + '/requirements')).map((f) => f.slice(wd.length + 1)),
      cmd: args, pythonpath: pp && rel(pp)?.startsWith(wd + '/') ? rel(pp).slice(wd.length + 1) : null, env_file: rel(envf) || null },
    shared,
    build: stat ? { dir: stat.split('/')[0], cmd: 'pnpm run build', out: stat, env_files: ignored.filter((f) => f.startsWith(stat.split('/')[0] + '/.env')) } : null,
    adopt: { from: proj, unit: r.unit, vhost: Object.values(r.nginx_files || {})[0]?.link || Object.keys(r.nginx_files || {})[0] || null },
    memory_max: '600M', keep: 3,
  };
  for (const f of spec.build?.env_files || []) if (!spec.shared.includes(f)) spec.shared.push(f);
  $('#spec').value = JSON.stringify(spec, null, 1);
  toast('Đã điền gợi ý: kiểm tra lại trước khi lưu', 'ok', 5000);
}

/* ---------- push-to-deploy (GitHub Actions) ---------- */
export function copyBtn(id) {
  return `<button type="button" class="sm" data-copy="${id}">Chép</button>`;
}

export function ciShow(name, res) {
  const d = $('#dlg');
  const sec = res.secrets ? Object.entries(res.secrets) : [];
  d.innerHTML = `<form method="dialog" class="newform" style="min-width:min(820px,94vw)">
    <div class="head"><b>Push-to-deploy: ${esc(name)}</b></div>
    ${res.gh ? (res.gh.ok ? `<div class="banner">${tag('ok', '✓')} Đã đặt 4 secrets cho <span class="mono">${esc(res.repo)}</span> bằng gh.</div>`
      : `<div class="banner err">gh lỗi: ${esc(res.gh.errors.join('; '))}. Chép tay các secrets bên dưới.</div>`) : ''}
    ${sec.length ? `<p class="small">GitHub → <span class="mono">${esc(res.repo || 'repo')}</span> → Settings → Secrets and variables → Actions → New repository secret.
      <b>Private key chỉ hiện lần này</b>, không lưu ở máy hay VPS; mất thì bấm Đổi key.</p>
      ${sec.map(([k, v], i) => `<div class="fld"><span class="mono">${esc(k)}</span> ${copyBtn('ci-s' + i)}
        <textarea id="ci-s${i}" readonly rows="${Math.min(8, v.split('\n').length)}" class="mono small" style="width:100%">${esc(v)}</textarea></div>`).join('')}` : ''}
    ${res.workflow ? `<p class="small">Thêm file <span class="mono">${esc(res.path)}</span> vào repo (nhánh deploy) rồi push. ${copyBtn('ci-wf')}</p>
      <textarea id="ci-wf" readonly rows="18" class="mono small" style="width:100%">${esc(res.workflow)}</textarea>` : ''}
    <div class="actions" style="justify-content:flex-end;margin-top:10px"><button value="cancel" formnovalidate>Đóng</button></div>
  </form>`;
  d.querySelector('form').addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    navigator.clipboard.writeText($('#' + b.dataset.copy).value).then(() => toast('Đã sao chép'), () => toast('Trình duyệt chặn clipboard', 'bad'));
  });
  d.showModal();
}

export async function ciAction(name, s, r, k, d = null, srv = ctx.cur()) {
  d = d || { close() {} };   // srv: server chọn lúc bấm, chụp trước mọi await (hộp xác nhận)
  if (k === 'ci-yaml') { d.close(); ciShow(name, { workflow: r.ci.workflow, path: r.ci.path, repo: r.ci.repo }); return; }
  if (k === 'ci-off') {
    if (!(await ask({ title: `Tắt push-to-deploy của ${name}?`, danger: true, ok: 'Tắt',
      body: 'Gỡ key GitHub Actions khỏi VPS. Bật lại sẽ sinh key mới và phải đặt lại secret VPS_SSH_KEY.',
      impact: ['Lần push tới: workflow trên GitHub báo lỗi kết nối, VPS không deploy', 'Site đang chạy không bị ảnh hưởng'] }))) return;
    d.close();
    toastResult(await post('ci-disable', { id: srv, app: name }));
    if (srv === ctx.cur()) changed(name);
    return;
  }
  const gh = k === 'ci-on-gh';
  const again = r.ci?.enabled ? '\nKey cũ bị thay: workflow dùng key cũ sẽ không vào được nữa.' : '';
  if (!(await ask({ title: `${r.ci?.enabled ? 'Đổi key' : 'Bật'} push-to-deploy cho ${name}?`, ok: r.ci?.enabled ? 'Đổi key' : 'Bật', danger: !!r.ci?.enabled,
    body: gh ? `Sinh key mới, gắn lên VPS (chỉ chạy được deploy của ${name}), rồi đặt 4 secrets cho repo bằng gh.`
      : `Sinh key mới, gắn lên VPS (chỉ chạy được deploy của ${name}). Private key hiện một lần để chép vào GitHub.`,
    impact: again ? ['Key cũ bị thay: workflow dùng key cũ không vào được nữa'] : [] }))) return;
  d.close();
  const res = await post('ci-enable', { id: srv, app: name, gh });
  if (!res.ok) { toastResult(res); return; }
  if (srv === ctx.cur()) changed(name);
  ciShow(name, res);
}

/* ---------- chuỗi deploy ---------- */
export function deployDialog(name, srv = ctx.cur()) {
  const a = apps?.find((x) => x.name === name);
  if (!a) { toast('Chưa tải danh sách app', 'warn'); return; }
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" class="newform">
    <div class="head"><b>Deploy ${esc(name)}</b></div>
    <label class="fld"><span>Nhánh / tag / commit</span><input type="text" id="dp-ref" placeholder="${esc(a.branch)}" pattern="[A-Za-z0-9._/-]{1,100}"></label>
    ${a.type.includes('static') ? `<label class="fld"><span>Frontend</span><select id="dp-static">
      <option value="build">Build ở máy này (pnpm/npm) rồi tải lên</option>
      <option value="copy">Giữ bản build hiện tại (chỉ deploy backend)</option></select></label>` : ''}
    <div class="muted small">Các bước: lấy code (git) → tạo release + cài gói Python → ${a.type.includes('static') ? 'build frontend ở local → tải lên → ' : ''}
      chạy bản mới ở cổng thứ hai, health OK → đổi nginx (reload) → dừng bản cũ sau 30s. Lỗi ở bước nào thì site vẫn chạy bản cũ.</div>
    <div class="actions" style="justify-content:flex-end"><button value="cancel" formnovalidate>Hủy</button><button value="ok" class="primary">Deploy</button></div>
  </form>`;
  d.showModal();
  d.addEventListener('close', async () => {
    if (d.returnValue !== 'ok') return;
    const r = await get('app', `&id=${encodeURIComponent(srv)}&app=${encodeURIComponent(name)}`);
    if (!r.ok) { toastResult(r); return; }
    deployChain(name, r.spec, { ref: $('#dp-ref').value.trim() || '-', copy: $('#dp-static')?.value === 'copy', srv });
  }, { once: true });
}

/* chuỗi deploy ghi log + trạng thái vào mục của nó trong khay việc */
let chain = null;
const out = (t) => trayAppend(chain, t);
const status = (h, state = null) => trayStatus(chain, h, state);

/** Theo dõi một job (VPS hoặc local) tới khi xong. Trả { ok, text }. */
function waitJob(kind, id, srv) {
  return new Promise((resolve) => {
    let off = 0, all = '', fails = 0, busy = false;
    const t = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const j = kind === 'local' ? await get('ljob', `&job=${id}&off=${off}`) : await get('job', `&id=${encodeURIComponent(srv)}&job=${id}&off=${off}`);
        if (!j.ok) throw new Error(j.error);
        fails = 0;
        if (j.text) { out(j.text); all += j.text; off = j.offset; }
        if (j.state !== 'running' && !j.text) { clearInterval(t); resolve({ ok: j.state === 'done', text: all, code: j.code, artifact: j.artifact }); }
      } catch (e) {
        if (++fails >= 5) status(tag('warn', 'mất kết nối, đang thử lại… (job vẫn chạy)'));
      } finally { busy = false; }
    }, 1500);
  });
}

/** Token của một chuỗi deploy (@dc.<16 hex>): mọi bước gửi cùng token để vpsctl giữ app cho đúng chuỗi này. */
export function newChainToken() {
  const b = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  return '@dc.' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function vpsJob(srv, kind, params, chain) {
  const r = await post('job', { id: srv, kind, params, ...(chain ? { chain } : {}) });
  if (!r.ok) { out(`\n✘ ${r.out || r.error}\n`); return { ok: false, text: '' }; }
  out(`\n━━ ${r.title} (job ${r.job})\n`);
  return waitJob('vps', r.job, srv);
}

/* o.srv: server chọn lúc bấm (CORE-08). Chuỗi nhiều bước chỉ gửi tới server này, dù sau đó người dùng chọn server khác.
 * Chuỗi deploy (prepare → build local → upload → activate) mang MỘT token và giữ app ngay từ đầu bằng deploy-hold:
 * lần deploy thứ hai cùng app (từ tab khác, từ CI) bị vpsctl từ chối suốt cả lúc build và upload (CORE-05).
 * Chuỗi dừng giữa chừng thì nhả dấu ngay; không nhả được (mất mạng, đóng trình duyệt) thì dấu tự hết hạn ở vpsctl. */
export async function deployChain(name, spec, o) {
  const srv = o.srv ?? ctx.cur();
  if (!srv) { toast('Chưa chọn server', 'warn'); return; }
  if (running) { toast('Đang có một chuỗi deploy chạy: đợi xong (xem khay việc góc dưới)', 'warn'); return; }
  running = true;
  const title = o.job ? { 'app-init': `App ${name}: khởi tạo`, 'app-ssl': `App ${name}: SSL`, 'app-adopt-cleanup': `App ${name}: dọn unit cũ` }[o.job] || `App ${name}`
    : o.activateOnly ? `Kích hoạt ${name} (${o.rel})` : `Deploy ${name}`;
  chain = trayAdd(title, 'c' + Date.now(), '<div class="muted small">Các bước chạy trên VPS / máy này. Đóng cửa sổ không dừng việc: theo dõi ở khay việc góc dưới.</div>', srv);
  trayOpen(chain);
  const tok = o.job ? null : newChainToken();
  let ok = false, held = false;
  try {
    if (o.job) { ok = (await vpsJob(srv, o.job, [name])).ok; return; }
    const h = await post('deploy-hold', { id: srv, app: name, chain: tok });
    if (!h.ok) { out(`\n✘ ${h.out || h.error}\n`); return; }
    held = true;
    let rel = o.rel;
    if (!rel) {
      const p = await vpsJob(srv, 'app-prepare', [name, o.ref || '-', spec.static && o.copy ? 'copy-static' : '-'], tok);
      if (!p.ok) return;
      rel = (p.text.match(/^::release (\S+)$/m) || [])[1];
      if (!rel) { out('\n✘ không thấy mã release\n'); return; }
    }
    if (spec.static && !o.copy && !o.activateOnly) {
      const b = await post('app-build', { id: srv, app: name, rel });
      if (!b.ok) { out(`\n✘ ${b.out || b.error}\n`); return; }
      out(`\n━━ ${b.title} (${b.ljob})\n`);
      const lb = await waitJob('local', b.ljob);
      if (!lb.ok) { out('\n✘ build lỗi: release đã tạo nhưng chưa kích hoạt; site vẫn chạy bản cũ.\n'); return; }
      out('\n━━ Tải bản build lên VPS…\n');
      const u = await post('app-upload', { id: srv, app: name, rel, chain: tok });
      out((u.ok ? '✔ ' : '✘ ') + (u.out || u.error) + '\n');
      if (!u.ok) return;
    }
    ok = (await vpsJob(srv, 'app-activate', [name, rel], tok)).ok;
  } finally {
    // activate (đạt hay lỗi) tự nhả dấu ở vpsctl; mọi lối dừng khác thì nhả tại đây, TRƯỚC khi cho bấm Deploy lại
    if (held && !ok) {
      try { await post('deploy-release', { id: srv, app: name, chain: tok }); } catch (e) { /* mất mạng: dấu tự hết hạn */ }
    }
    running = false;
    status(ok ? tag('ok', 'hoàn tất') : tag('bad', 'dừng do lỗi (xem log ở trên)'), ok ? 'done' : 'failed');
    // đã chuyển sang server khác: không tải lại danh sách / trang app của server đó với dữ liệu của chuỗi này
    if (srv === ctx.cur()) { loadApps(); changed(name); }
  }
}

/* ---------- log ---------- */
export function appLogs(name) {
  openCon('Log app ' + name, `<div class="actions" style="margin-bottom:8px">
      <select id="al-kind"><option value="app">Tiến trình (journal)</option><option value="error">nginx error</option><option value="access">nginx access</option></select>
      <select id="al-n"><option>100</option><option selected>300</option><option>1000</option></select>
      <button type="button" class="sm" id="al-reload">Tải lại</button></div>`);
  const load = async () => {
    $('#con-status').textContent = 'đang tải…';
    const r = await get('app-logs', `&id=${sid()}&app=${encodeURIComponent(name)}&kind=${$('#al-kind').value}&n=${$('#al-n').value}`).catch((e) => ({ ok: false, error: e.message }));
    const pre = $('#con-out');
    pre.textContent = r.ok ? (r.text || '(trống)') : '';
    pre.scrollTop = pre.scrollHeight;
    $('#con-status').innerHTML = r.ok ? '' : `<span class="err">${esc(r.error)}</span>`;
  };
  $('#al-reload').onclick = load;
  $('#al-kind').onchange = load;
  $('#al-n').onchange = load;
  load();
}

export async function power(name, action, srv = ctx.cur()) {
  if (action === 'stop' && !(await ask({ title: `Tắt tiến trình của ${name}?`, danger: true, ok: 'Tắt',
    body: 'Tiến trình dừng cho tới khi bấm Bật. Không tự chạy lại khi máy khởi động.',
    impact: ['API của app trả lỗi 502', 'Phần static (trang web) vẫn phục vụ', 'Cảnh báo "tiến trình app dừng" có thể được gửi'] }))) return;
  const r = await post('app-power', { id: srv, app: name, action });
  toastResult(r);
  if (srv !== ctx.cur()) return;
  loadApps();
  changed(name);
}

export function initApps(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => { if (e.detail.sub === 'apps') loadApps(); });
  $('#c-apps').addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (b) appCmd(b.dataset.a, b.dataset.app);
  });
}
/** Thao tác app, gọi được từ trang khác (Tổng quan, sidebar). */
export function appCmd(k, a) {
  ({ reload: () => loadApps(), new: () => editApp(null), deploy: () => deployDialog(a), detail: () => { location.hash = ctx.href('app', a); },
     logs: () => appLogs(a), stop: () => power(a, 'stop'), start: () => power(a, 'start') })[k]?.();
}

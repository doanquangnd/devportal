/* VPS Portal: tab App — danh sách app, khai báo (JSON), deploy (chuẩn bị → build local → tải lên → kích hoạt), release, log. */
import { $, esc, fmtBytes, get, post, toast, toastResult } from './core.js';
import { openCon } from './manage.js';

let ctx = null;
let apps = null;
let running = false;      // đang chạy chuỗi deploy (không cho bấm chồng)

const tag = (cls, text, title = '') => `<span class="tag ${cls}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
const sid = () => encodeURIComponent(ctx.cur());
const when = (t) => (t ? new Date(t * 1000).toLocaleString('vi-VN') : '–');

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

/* ---------- danh sách ---------- */
export async function loadApps() {
  const box = $('#c-apps');
  const r = await get('apps', '&id=' + sid()).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) { box.innerHTML = `<h2>App</h2><div class="err">${esc(r.error)}</div>`; return; }
  apps = r.apps;
  const state = (a) => {
    if (!a.active) return tag('', 'chưa chạy');
    if (a.state === 'static') return tag('ok', 'static');
    return a.state === 'active' ? tag('ok', 'đang chạy') : tag('bad', a.state || '?');
  };
  box.innerHTML = `<div class="chart-head"><h2>App</h2><div class="actions">
      <button type="button" class="sm" data-a="reload">Tải lại</button>
      <button type="button" class="sm primary" data-a="new">Thêm app</button></div></div>
    ${apps.length ? `<div class="scroll"><table>
      <tr><th>App</th><th>Trạng thái</th><th>Release</th><th>RAM</th><th></th></tr>
      ${apps.map((a) => `<tr>
        <td><b>${esc(a.name)}</b> <span class="muted small">${esc(a.type)}</span><br>
          <a href="${a.ssl ? 'https' : 'http'}://${esc(a.domain)}/" target="_blank" rel="noopener" class="small">${esc(a.domain)}</a>
          ${a.ssl ? '' : tag('warn', 'chưa SSL')}</td>
        <td>${state(a)}${a.port ? ` <span class="muted small mono">:${a.port}</span>` : ''}${+a.restarts ? ' ' + tag('warn', a.restarts + ' lần restart') : ''}</td>
        <td class="small">${a.release ? `<span class="mono">${esc((a.release.sha || '').slice(0, 7))}</span> ${esc(a.release.subject || '')}<br><span class="muted">${when(a.release.time)}</span>` : '–'}</td>
        <td class="small">${a.memory ? fmtBytes(a.memory) : '–'}</td>
        <td><div class="actions nowrap">
          <button type="button" class="sm primary" data-a="deploy" data-app="${esc(a.name)}">Deploy</button>
          <button type="button" class="sm" data-a="detail" data-app="${esc(a.name)}">Chi tiết</button>
          <button type="button" class="sm" data-a="logs" data-app="${esc(a.name)}">Log</button>
          ${a.active && a.type.includes('python') ? (a.state === 'active'
            ? `<button type="button" class="sm danger" data-a="stop" data-app="${esc(a.name)}">Tắt</button>`
            : `<button type="button" class="sm" data-a="start" data-app="${esc(a.name)}">Bật</button>`) : ''}
        </div></td></tr>`).join('')}</table></div>`
      : '<div class="muted">Chưa có app. Bấm "Thêm app" để khai báo (hoặc tạo từ một unit đang chạy).</div>'}`;
}

/* ---------- khai báo (JSON) ---------- */
async function editApp(name) {
  let spec = TEMPLATE, title = 'Thêm app';
  if (name) {
    const r = await get('app', `&id=${sid()}&app=${encodeURIComponent(name)}`);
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
    <div class="err" id="spec-err"></div>
    <div class="actions" style="justify-content:flex-end"><button value="cancel" formnovalidate>Đóng</button>
      <button type="button" class="primary" id="spec-save">Lưu</button></div>
  </form>`;
  d.showModal();
  $('#scan-btn')?.addEventListener('click', () => scanToSpec($('#scan-unit').value.trim()));
  $('#spec-save').addEventListener('click', async () => {
    let s;
    try { s = JSON.parse($('#spec').value); } catch (e) { $('#spec-err').textContent = 'JSON lỗi: ' + e.message; return; }
    const r = await post('app-save', { id: ctx.cur(), spec: s });
    if (!r.ok) { $('#spec-err').textContent = r.out || r.error; return; }
    toast(r.out);
    d.close();
    loadApps();
  });
}

/** Gợi ý khai báo từ kết quả app-scan (unit + vhost + git của app đang chạy). */
async function scanToSpec(unit) {
  if (!unit) return;
  $('#spec-err').textContent = 'đang quét…';
  const r = await get('app-scan', `&id=${sid()}&unit=${encodeURIComponent(unit)}`).catch((e) => ({ ok: false, error: e.message }));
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

/* ---------- chi tiết: deploy key, release, thao tác ---------- */
async function detail(name) {
  const r = await get('app', `&id=${sid()}&app=${encodeURIComponent(name)}`);
  if (!r.ok) { toastResult(r); return; }
  const s = r.spec, st = r.state || {};
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" class="newform" style="min-width:min(820px,94vw)">
    <div class="head"><b>App ${esc(name)}</b> <span class="muted small">${esc(s.domain)}</span></div>
    <div class="kv">
      <div>Thư mục</div><div class="mono small">/srv/apps/${esc(name)}</div>
      <div>User</div><div class="mono small">${esc(s.user)}</div>
      <div>Cổng</div><div class="mono small">${esc(s.ports.join(' / '))}${st.port ? ` (đang dùng ${st.port})` : ''}</div>
      <div>Vhost</div><div class="mono small">${esc(r.vhost)}</div>
      <div>Deploy key</div><div>${r.deploy_key ? `<div class="mono small" style="word-break:break-all">${esc(r.deploy_key)}</div>
        <div class="muted small">Dán vào GitHub → repo → Settings → Deploy keys (chỉ đọc).</div>` : '<span class="muted">chưa có (bấm Khởi tạo)</span>'}</div>
      <div>Push-to-deploy</div><div>${ciCell(r)}</div>
      ${s.adopt ? `<div>Chuyển từ</div><div class="small"><span class="mono">${esc(s.adopt.from || '')}</span> · unit <span class="mono">${esc(s.adopt.unit || '')}</span>
        ${st.adopted ? tag('ok', 'đã chuyển ' + when(st.adopted)) : tag('warn', 'chưa chuyển')}</div>` : ''}
    </div>
    <div class="actions" style="margin:10px 0">
      <button type="button" class="sm" data-d="app-init">Khởi tạo / cập nhật (user, thư mục, key, Python)</button>
      <button type="button" class="sm" data-d="edit">Sửa khai báo</button>
      ${st.active ? '<button type="button" class="sm" data-d="app-ssl">SSL (certbot)</button>' : ''}
      ${st.adopted && s.adopt?.unit ? '<button type="button" class="sm" data-d="app-adopt-cleanup">Dọn unit cũ</button>' : ''}
    </div>
    <h3 class="invh">Release</h3>
    ${r.releases.length ? `<div class="scroll"><table><tr><th>Release</th><th>Commit</th><th>Static</th><th></th></tr>
      ${r.releases.map((x) => `<tr><td class="mono small">${esc(x.id)}${x.id === st.active ? ' ' + tag('ok', 'đang chạy') : x.id === st.previous ? ' ' + tag('', 'trước') : ''}</td>
        <td class="small"><span class="mono">${esc((x.sha || '').slice(0, 7))}</span> ${esc(x.subject || '')}</td>
        <td class="small">${esc(x.static || '–')}</td>
        <td>${x.id !== st.active ? `<button type="button" class="sm" data-d="activate" data-rel="${esc(x.id)}">${x.static === 'pending' ? 'Build + kích hoạt' : 'Kích hoạt'}</button>` : ''}</td></tr>`).join('')}</table></div>`
      : '<div class="muted">Chưa có release.</div>'}
    <div class="actions" style="justify-content:flex-end;margin-top:10px"><button value="cancel" formnovalidate>Đóng</button></div>
  </form>`;
  d.showModal();
  d.querySelector('form').addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]');
    if (!b) return;
    const k = b.dataset.d;
    if (k === 'edit') { d.close(); editApp(name); return; }
    if (k.startsWith('ci-')) { ciAction(name, s, r, k, d); return; }
    if (k === 'activate') {
      const x = r.releases.find((y) => y.id === b.dataset.rel);
      d.close();
      if (s.static && x.static === 'pending') deployChain(name, s, { rel: x.id });
      else if (confirm(`Kích hoạt release ${x.id} (${(x.sha || '').slice(0, 7)})?\nBản mới chạy song song, health OK mới chuyển nginx: không gián đoạn.`)) deployChain(name, s, { rel: x.id, activateOnly: true });
      return;
    }
    const msg = {
      'app-init': `Khởi tạo app ${name}?\nTạo user ${s.user} (nếu chưa có), /srv/apps/${name}, deploy key, chép file shared từ bản cũ (nếu có), cài Python ${s.python?.version || ''} bằng uv.\nKhông đụng site đang chạy.`,
      'app-ssl': `Lấy/kiểm tra chứng chỉ Let's Encrypt cho ${s.domain}?\nDNS phải trỏ về VPS. nginx chỉ reload.`,
      'app-adopt-cleanup': `Gỡ file unit cũ ${s.adopt?.unit} (chuyển vào backup)? Thư mục mã nguồn cũ vẫn giữ.`,
    }[k];
    if (!confirm(msg)) return;
    d.close();
    deployChain(name, s, { job: k });
  });
}

/* ---------- push-to-deploy (GitHub Actions) ---------- */
function ciCell(r) {
  const c = r.ci || {};
  const gh = /github\.com[:/]/.test(r.spec.repo || '');
  if (!c.enabled) {
    return `<span class="muted small">tắt</span>
      <div class="actions" style="margin-top:4px">
        ${gh ? '<button type="button" class="sm" data-d="ci-on-gh">Bật (đặt secrets bằng gh)</button>' : ''}
        <button type="button" class="sm" data-d="ci-on">Bật (tự chép secrets)</button></div>
      <div class="muted small">Push lên <span class="mono">${esc(r.spec.branch)}</span> → GitHub Actions build → VPS deploy. Key riêng chỉ chạy được deploy của app này.</div>`;
  }
  const l = c.last;
  return `${tag('ok', 'bật')} <span class="mono small">${esc(c.fingerprint || '')}</span>
    <div class="small">${l ? `Lần cuối: ${when(l.time)} · commit <span class="mono">${esc(l.sha.slice(0, 7))}</span> · job <span class="mono">${esc(l.job)}</span>` : '<span class="muted">chưa có lần deploy nào từ GitHub</span>'}</div>
    <div class="actions" style="margin-top:4px">
      <button type="button" class="sm" data-d="ci-yaml">Workflow</button>
      ${gh ? '<button type="button" class="sm" data-d="ci-on-gh">Đổi key (gh)</button>' : '<button type="button" class="sm" data-d="ci-on">Đổi key</button>'}
      <button type="button" class="sm" data-d="ci-off">Tắt</button></div>`;
}

function copyBtn(id) {
  return `<button type="button" class="sm" data-copy="${id}">Chép</button>`;
}

function ciShow(name, res) {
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

async function ciAction(name, s, r, k, d) {
  if (k === 'ci-yaml') { d.close(); ciShow(name, { workflow: r.ci.workflow, path: r.ci.path, repo: r.ci.repo }); return; }
  if (k === 'ci-off') {
    if (!confirm(`Tắt push-to-deploy của ${name}?\nGỡ key GitHub Actions khỏi VPS: workflow trên GitHub sẽ báo lỗi kết nối cho tới khi bật lại.`)) return;
    d.close();
    toastResult(await post('ci-disable', { id: ctx.cur(), app: name }));
    return;
  }
  const gh = k === 'ci-on-gh';
  const again = r.ci?.enabled ? '\nKey cũ bị thay: workflow dùng key cũ sẽ không vào được nữa.' : '';
  if (!confirm(gh
    ? `Bật push-to-deploy cho ${name}?\n- Sinh key mới, gắn lên VPS (chỉ chạy được deploy của ${name})\n- Đặt secrets VPS_HOST, VPS_PORT, VPS_SSH_KEY, VPS_KNOWN_HOSTS cho repo bằng gh${again}`
    : `Bật push-to-deploy cho ${name}?\nSinh key mới, gắn lên VPS (chỉ chạy được deploy của ${name}); private key hiện một lần để chép vào GitHub.${again}`)) return;
  d.close();
  const res = await post('ci-enable', { id: ctx.cur(), app: name, gh });
  if (!res.ok) { toastResult(res); return; }
  ciShow(name, res);
}

/* ---------- chuỗi deploy ---------- */
function deployDialog(name) {
  const a = apps.find((x) => x.name === name);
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
    const r = await get('app', `&id=${sid()}&app=${encodeURIComponent(name)}`);
    if (!r.ok) { toastResult(r); return; }
    deployChain(name, r.spec, { ref: $('#dp-ref').value.trim() || '-', copy: $('#dp-static')?.value === 'copy' });
  }, { once: true });
}

const out = (t) => {
  const pre = $('#con-out');
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
  pre.textContent += t;
  if (atBottom) pre.scrollTop = pre.scrollHeight;
};
const status = (h) => { $('#con-status').innerHTML = h; };

/** Theo dõi một job (VPS hoặc local) tới khi xong. Trả { ok, text }. */
function waitJob(kind, id) {
  return new Promise((resolve) => {
    let off = 0, all = '', fails = 0, busy = false;
    const t = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const j = kind === 'local' ? await get('ljob', `&job=${id}&off=${off}`) : await get('job', `&id=${sid()}&job=${id}&off=${off}`);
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

async function vpsJob(kind, params) {
  const r = await post('job', { id: ctx.cur(), kind, params });
  if (!r.ok) { out(`\n✘ ${r.out || r.error}\n`); return { ok: false, text: '' }; }
  out(`\n━━ ${r.title} (job ${r.job})\n`);
  return waitJob('vps', r.job);
}

async function deployChain(name, spec, o) {
  if (running) { toast('Đang có chuỗi deploy chạy', 'err'); return; }
  running = true;
  openCon(o.job ? `App ${name}` : `Deploy ${name}`, '<div class="muted small">Job chạy trên VPS / máy này. Đóng cửa sổ không dừng job đang chạy, nhưng các bước tiếp theo sẽ không được bắt đầu.</div>');
  status(tag('acc', 'đang chạy…'));
  let ok = false;
  try {
    if (o.job) { ok = (await vpsJob(o.job, [name])).ok; return; }
    let rel = o.rel;
    if (!rel) {
      const p = await vpsJob('app-prepare', [name, o.ref || '-', spec.static && o.copy ? 'copy-static' : '-']);
      if (!p.ok) return;
      rel = (p.text.match(/^::release (\S+)$/m) || [])[1];
      if (!rel) { out('\n✘ không thấy mã release\n'); return; }
    }
    if (spec.static && !o.copy && !o.activateOnly) {
      const b = await post('app-build', { id: ctx.cur(), app: name, rel });
      if (!b.ok) { out(`\n✘ ${b.out || b.error}\n`); return; }
      out(`\n━━ ${b.title} (${b.ljob})\n`);
      const lb = await waitJob('local', b.ljob);
      if (!lb.ok) { out('\n✘ build lỗi: release đã tạo nhưng chưa kích hoạt; site vẫn chạy bản cũ.\n'); return; }
      out('\n━━ Tải bản build lên VPS…\n');
      const u = await post('app-upload', { id: ctx.cur(), app: name, rel });
      out((u.ok ? '✔ ' : '✘ ') + (u.out || u.error) + '\n');
      if (!u.ok) return;
    }
    ok = (await vpsJob('app-activate', [name, rel])).ok;
  } finally {
    running = false;
    status(ok ? tag('ok', 'hoàn tất') : tag('bad', 'dừng do lỗi (xem log ở trên)'));
    loadApps();
  }
}

/* ---------- log ---------- */
function appLogs(name) {
  openCon('Log app ' + name, `<div class="actions" style="margin-bottom:8px">
      <select id="al-kind"><option value="app">Tiến trình (journal)</option><option value="error">nginx error</option><option value="access">nginx access</option></select>
      <select id="al-n"><option>100</option><option selected>300</option><option>1000</option></select>
      <button type="button" class="sm" id="al-reload">Tải lại</button></div>`);
  const load = async () => {
    status('đang tải…');
    const r = await get('app-logs', `&id=${sid()}&app=${encodeURIComponent(name)}&kind=${$('#al-kind').value}&n=${$('#al-n').value}`).catch((e) => ({ ok: false, error: e.message }));
    const pre = $('#con-out');
    pre.textContent = r.ok ? (r.text || '(trống)') : '';
    pre.scrollTop = pre.scrollHeight;
    status(r.ok ? '' : `<span class="err">${esc(r.error)}</span>`);
  };
  $('#al-reload').onclick = load;
  $('#al-kind').onchange = load;
  $('#al-n').onchange = load;
  load();
}

async function power(name, action) {
  if (action === 'stop' && !confirm(`Tắt tiến trình của ${name}?\nAPI của app sẽ trả lỗi 502 cho tới khi bật lại (phần static vẫn phục vụ).`)) return;
  const r = await post('app-power', { id: ctx.cur(), app: name, action });
  toastResult(r);
  loadApps();
}

export function initApps(c) {
  ctx = c;
  $('#subtabs').addEventListener('click', (e) => { if (e.target.closest('[data-sub=apps]')) loadApps(); });
  $('#c-apps').addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.app;
    ({ reload: () => loadApps(), new: () => editApp(null), deploy: () => deployDialog(a), detail: () => detail(a),
       logs: () => appLogs(a), stop: () => power(a, 'stop'), start: () => power(a, 'start') })[b.dataset.a]?.();
  });
}

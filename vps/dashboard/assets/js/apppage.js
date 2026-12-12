/* VPS Portal: trang riêng của một app (#srv=…&p=app&app=<tên>&t=<tab>).
 * Tab: Tổng quan · Release · Backup · Push-to-deploy · Log · Cài đặt. Thay cho hộp thoại "Chi tiết" cũ. */
import { $, ago, ask, esc, fmtBytes, get, post, tag, toast, toastResult } from './core.js';
import { appState, ciAction, copyBtn, deployChain, deployDialog, fetchApps, power } from './apps.js';
import { appBlock, onBackupClick } from './backup.js';
import { followJob } from './manage.js';

const TABS = [['overview', 'Tổng quan'], ['release', 'Release'], ['backup', 'Backup'], ['ci', 'Push-to-deploy'], ['log', 'Log'], ['settings', 'Cài đặt']];
let ctx = null;          // { cur(), href(sub, app) }
let name = null, tab = 'overview';
let d = null;            // { r: app-get, sum: app summary, backups, metrics, err }

const sid = () => encodeURIComponent(ctx.cur());
const q = () => `&id=${sid()}&app=${encodeURIComponent(name)}`;
const tabHref = (t) => ctx.href('app', name) + (t === 'overview' ? '' : '&t=' + t);
/* mã release dạng YYYYmmdd-HHMMSS-<sha> → giờ VPS dễ đọc */
const relTime = (id) => { const m = String(id).match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : ''; };
const fmtMs = (v) => (v == null ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + ' s' : Math.round(v) + ' ms');
const card = (title, body, cls = '', extra = '') => `<section class="card ${cls}">${title ? `<div class="chart-head"><h2>${title}</h2>${extra}</div>` : ''}${body}</section>`;

/* ---------- tải ---------- */
/* mỗi phần (app / backups / metrics) về tới đâu vẽ tới đó; bỏ kết quả nếu đã chuyển sang app / server khác */
async function load(parts = ['app']) {
  const dd = d;
  const src = { app: () => get('app', q()), backups: () => get('backups', '&id=' + sid()), metrics: () => get('metrics', `&id=${sid()}&range=1h`) };
  const key = { app: 'r', backups: 'backups', metrics: 'metrics' };
  await Promise.all(parts.map((k) => src[k]().catch((e) => ({ ok: false, error: e.message })).then((r) => {
    if (dd !== d) return;
    dd[key[k]] = r;
    render();
  })));
}
const needs = () => ({ overview: ['backups', 'metrics'], backup: ['backups'] }[tab] || []);

export function openApp(app, t) {
  const fresh = app !== name || !d;
  name = app;
  tab = TABS.some(([k]) => k === t) ? t : 'overview';
  if (fresh) { d = {}; render(); load(['app', ...needs()]); }
  else { render(); const miss = needs().filter((k) => !d[k]); if (miss.length) load(miss); }
}

/* ---------- vẽ ---------- */
function render() {
  const head = $('#ap-head'), body = $('#ap-body');
  const r = d?.r;
  if (!r) { head.innerHTML = '<div class="muted">đang tải…</div>'; body.innerHTML = ''; return; }
  if (!r.ok) {
    head.innerHTML = `<div class="err">${esc(r.error || 'lỗi')}</div><a class="btn sm" href="${ctx.href('apps')}" style="margin-top:12px">Về danh sách app</a>`;
    body.innerHTML = '';
    return;
  }
  const s = r.spec, sum = r.summary;
  const [lvl, label] = appState(sum);
  const py = !!s.python;
  head.innerHTML = `<div class="ap-top">
      <div class="ap-meta">
        <div class="ap-tags">${tag(lvl, label)}<span class="tag">${esc(sum.type || 'app')}</span>${sum.active && !sum.ssl ? tag('warn', 'chưa SSL') : ''}</div>
        <div class="small"><a href="${sum.ssl ? 'https' : 'http'}://${esc(s.domain)}/" target="_blank" rel="noopener">${esc(s.domain)} ↗</a>
          <span class="muted"> · ${esc(shortRepo(s.repo))} · nhánh <span class="mono">${esc(s.branch)}</span></span></div>
      </div>
      <div class="actions">
        ${py && sum.active ? (sum.state === 'active'
          ? '<button type="button" class="sm" data-p="stop">Tắt tiến trình</button>'
          : '<button type="button" class="sm" data-p="start">Bật tiến trình</button>') : ''}
        <button type="button" class="primary" data-p="deploy">Deploy</button>
      </div></div>
    <nav class="tabs" aria-label="Mục của app ${esc(name)}">${TABS.map(([k, t]) =>
      `<a href="${tabHref(k)}"${k === tab ? ' class="on" aria-current="page"' : ''}>${t}${k === 'release' ? ` <span class="muted">${r.releases.length}</span>` : ''}${k === 'ci' ? ` <span class="dot ${r.ci?.enabled ? 'ok' : ''}" aria-hidden="true"></span>` : ''}</a>`).join('')}</nav>`;
  body.innerHTML = { overview: tOverview, release: tRelease, backup: tBackup, ci: tCi, log: tLog, settings: tSettings }[tab](r);
  if (tab === 'log') loadLog();
}
const shortRepo = (u) => String(u || '').replace(/^git@github\.com:|^https:\/\/github\.com\//, '').replace(/\.git$/, '') || 'chưa có repo';

/* Tổng quan */
function tOverview(r) {
  const s = r.spec, sum = r.summary, st = r.state || {};
  const items = [];
  const add = (lv, title, hint, btn) => items.push({ lv, title, hint, btn });
  if (!r.deploy_key) add('warn', 'Chưa khởi tạo', 'Cần tạo user, thư mục /srv/apps, deploy key' + (s.python ? `, Python ${s.python.version}` : ''), '<button type="button" class="sm primary" data-p="app-init">Khởi tạo</button>');
  else if (!r.releases.length) add('warn', 'Chưa có release nào', 'Deploy lần đầu để chạy app', '<button type="button" class="sm primary" data-p="deploy">Deploy</button>');
  if (s.python && sum.active && sum.state !== 'active') add('bad', 'Tiến trình không chạy', 'API trả 502; phần static vẫn phục vụ', '<button type="button" class="sm" data-p="start">Bật</button>');
  if (+sum.restarts >= 3) add('warn', `Tiến trình đã tự chạy lại ${sum.restarts} lần`, 'Xem log để tìm lỗi', `<a class="btn sm" href="${tabHref('log')}">Xem log</a>`);
  if (sum.active && !sum.ssl) add('warn', 'Chưa có chứng chỉ SSL', `${s.domain} đang chạy http; DNS phải trỏ về VPS`, '<button type="button" class="sm" data-p="app-ssl">Lấy chứng chỉ</button>');
  const m = d.metrics?.ok ? d.metrics.last?.app?.[name] : null;
  if (m && (m.hc === 0 || m.hc >= 500)) add('bad', m.hc === 0 ? 'Health check không phản hồi' : `Health check trả ${m.hc}`, s.health || '/', `<a class="btn sm" href="${tabHref('log')}">Xem log</a>`);
  if (m?.s5) add('warn', `${m.s5} lỗi 5xx trong phút gần nhất`, '', `<a class="btn sm" href="${tabHref('log')}">Xem log</a>`);
  const b = d.backups?.ok ? d.backups.apps[name] : null;
  if (b?.databases.some((x) => !x.exists)) add('warn', 'Database đã khai báo nhưng chưa tạo', '', `<a class="btn sm" href="${tabHref('backup')}">Mở Backup</a>`);
  else if (b?.databases.length && !b.backups.length) add('warn', 'Chưa có bản backup nào', '', `<a class="btn sm" href="${tabHref('backup')}">Mở Backup</a>`);
  const ready = d.metrics && d.backups;
  const attn = items.length
    ? `<ul class="attn">${items.map((it) => `<li class="attn-item ${it.lv}">${tag(it.lv, it.lv === 'bad' ? 'Lỗi' : 'Chú ý')}
        <div class="attn-body"><div class="attn-title">${esc(it.title)}</div>${it.hint ? `<div class="muted small">${esc(it.hint)}</div>` : ''}</div>${it.btn}</li>`).join('')}</ul>`
    : ready ? `<div class="allgood">${tag('ok', 'Mọi thứ ổn')}<span class="muted">App đang chạy, có SSL, health check bình thường.</span></div>` : '<div class="muted">đang kiểm tra…</div>';

  const rel = sum.release;
  const lastBak = b?.backups.filter((x) => !x.pre)[0];
  return card('Cần chú ý', attn, 'wide')
    + card('Đang chạy', `<div class="kv">
        <div>Release</div><div>${rel ? `<span class="mono">${esc((rel.sha || '').slice(0, 7))}</span> ${esc(rel.subject || '')}<div class="muted small">${esc(ago(rel.time))}</div>` : '<span class="muted">chưa có</span>'}</div>
        ${s.python ? `<div>Tiến trình</div><div>${sum.active ? tag(sum.state === 'active' ? 'ok' : 'bad', sum.state === 'active' ? 'đang chạy' : sum.state || '?') : '–'}${st.port ? ` <span class="muted small">cổng ${esc(st.port)}</span>` : ''}</div>
        <div>RAM</div><div>${sum.memory ? fmtBytes(sum.memory) : '–'}${s.memory_max ? ` <span class="muted small">giới hạn ${esc(s.memory_max)}</span>` : ''}</div>` : ''}
        <div>Push-to-deploy</div><div>${r.ci?.enabled ? tag('ok', 'bật') : tag('', 'tắt')} <a class="small" href="${tabHref('ci')}">Cài đặt</a></div>
        <div>Backup gần nhất</div><div>${!b ? '<span class="muted">…</span>' : lastBak ? esc(ago(lastBak.time)) : '<span class="muted">chưa có</span>'} <a class="small" href="${tabHref('backup')}">Xem</a></div>
      </div>`)
    + card('Phút gần nhất', m ? `<div class="kv">
        <div>Health</div><div>${m.hc == null ? '<span class="muted">chưa đo</span>' : tag(m.hc && m.hc < 400 ? 'ok' : m.hc < 500 && m.hc ? 'warn' : 'bad', m.hc ? String(m.hc) : 'không phản hồi')} <span class="muted small">${esc(fmtMs(m.hms))}</span></div>
        <div>Request</div><div>${m.req ?? '–'} <span class="muted small">/phút · 4xx ${m.s4 ?? 0} · 5xx ${m.s5 ?? 0}</span></div>
        <div>Xử lý trung bình</div><div>${esc(fmtMs(m.rt))}</div>
        ${m.cpu != null ? `<div>CPU</div><div>${(+m.cpu).toFixed(1)}%</div>` : ''}
      </div>` : `<div class="muted">${d.metrics ? (d.metrics.ok ? 'Chưa có số liệu (bật thu số liệu ở Giám sát).' : esc(d.metrics.error)) : 'đang tải…'}</div>`,
      '', `<a class="btn sm" href="${ctx.href('monitor')}">Biểu đồ</a>`);
}

/* Release */
function tRelease(r) {
  const st = r.state || {};
  const keep = r.spec.keep || 3;
  return card('Release', r.releases.length ? `<div class="scroll"><table>
      <tr><th>Lúc tạo (giờ VPS)</th><th>Commit</th>${r.spec.static ? '<th>Frontend</th>' : ''}<th>Trạng thái</th><th></th></tr>
      ${r.releases.map((x) => `<tr${x.id === st.active ? ' class="sel"' : ''}>
        <td class="small">${esc(relTime(x.id))}<div class="mono muted">${esc(x.id)}</div></td>
        <td class="small"><span class="mono">${esc((x.sha || '').slice(0, 7))}</span> ${esc(x.subject || '')}</td>
        ${r.spec.static ? `<td class="small">${x.static === 'pending' ? tag('warn', 'chưa build') : esc({ uploaded: 'build mới', copied: 'dùng lại bản trước' }[x.static] || x.static || '–')}</td>` : ''}
        <td>${x.id === st.active ? tag('ok', 'đang chạy') : x.id === st.previous ? tag('', 'bản trước') : ''}</td>
        <td>${x.id !== st.active ? `<button type="button" class="sm" data-p="activate" data-rel="${esc(x.id)}">${x.static === 'pending' ? 'Build + kích hoạt' : x.id === st.previous ? 'Quay lại bản này' : 'Kích hoạt'}</button>` : ''}</td></tr>`).join('')}</table></div>
      <p class="note">Kích hoạt một release: bản đó chạy song song ở cổng thứ hai, health check OK mới chuyển nginx (không gián đoạn). Giữ ${keep} release gần nhất.</p>`
    : '<div class="empty-state"><b>Chưa có release</b><div class="muted">Mỗi lần deploy tạo một release mới từ git.</div><button type="button" class="primary" data-p="deploy">Deploy</button></div>', 'wide');
}

/* Backup */
function tBackup() {
  const b = d.backups;
  if (!b) return card('Backup', '<div class="muted">đang tải…</div>', 'wide');
  if (!b.ok) return card('Backup', `<div class="err">${esc(b.error)}</div>`, 'wide');
  const a = b.apps[name];
  const sched = b.schedule === 'active' ? tag('ok', 'lịch hằng ngày 03:30') : tag('warn', 'chưa bật lịch');
  return `<section class="card wide" id="ap-backup"><div class="chart-head"><h2>Backup</h2><div class="actions">${sched}
      <a class="btn sm" href="${ctx.href('backup')}">Lịch &amp; mọi app</a></div></div>
    ${a ? appBlock(name, a, b.local[name] || {}).replace(/^<h3 class="invh">.*?<\/h3>/, '') : '<div class="muted">Không có dữ liệu.</div>'}
    <p class="note">Bản backup gồm database (nếu có khai báo) và file trong shared/. Restore luôn tạo bản "trước restore" để quay lại được.</p></section>`;
}

/* Push-to-deploy */
function tCi(r) {
  const c = r.ci || {};
  const gh = /github\.com[:/]/.test(r.spec.repo || '');
  if (!c.enabled) {
    return card('Push-to-deploy', `<p>Mỗi lần push lên nhánh <span class="mono">${esc(r.spec.branch)}</span>: GitHub Actions build frontend, rồi gọi VPS deploy bản đó (cùng cách chạy song song + health check như deploy tay).</p>
      <ol class="steps"><li>Bật: dashboard sinh một key riêng, chỉ chạy được lệnh deploy của <b>${esc(name)}</b>.</li>
        <li>${gh ? 'Secrets được đặt cho repo bằng <span class="mono">gh</span> (hoặc chép tay).' : 'Chép 4 secrets vào repo.'}</li>
        <li>Thêm file workflow vào repo rồi push.</li></ol>
      <div class="actions" style="margin-top:16px">${gh ? '<button type="button" class="primary" data-p="ci-on-gh">Bật, đặt secrets bằng gh</button>' : ''}
        <button type="button" class="${gh ? '' : 'primary'}" data-p="ci-on">Bật, tự chép secrets</button></div>`, 'wide');
  }
  const l = c.last;
  return card('Push-to-deploy', `<div class="kv">
        <div>Trạng thái</div><div>${tag('ok', 'đang bật')}</div>
        <div>Key của GitHub Actions</div><div class="mono">${esc(c.fingerprint || '')}</div>
        <div>Lần deploy cuối từ GitHub</div><div>${l ? `${esc(ago(l.time))} · commit <span class="mono">${esc(l.sha.slice(0, 7))}</span> · <button type="button" class="linkbtn" data-openjob="${esc(l.job)}" data-title="Deploy từ GitHub">xem log</button>` : '<span class="muted">chưa có</span>'}</div>
      </div>
      <div class="actions" style="margin-top:16px"><button type="button" class="sm" data-p="${gh ? 'ci-on-gh' : 'ci-on'}">Đổi key</button>
        <button type="button" class="sm danger" data-p="ci-off">Tắt push-to-deploy</button></div>`, 'wide')
    + (c.workflow ? card('File workflow', `<p class="small">Đặt ở <span class="mono">${esc(c.path)}</span> trong repo <span class="mono">${esc(c.repo || '')}</span> (nhánh deploy). Không chứa bí mật.</p>
      <textarea id="ap-wf" readonly rows="16" class="mono small" style="width:100%">${esc(c.workflow)}</textarea>`, 'wide', copyBtn('ap-wf')) : '');
}

/* Log */
function tLog() {
  return `<section class="card wide"><div class="chart-head"><h2>Log</h2><div class="actions">
      <div class="segs" role="group" aria-label="Nguồn log">${[['app', 'Tiến trình'], ['error', 'nginx lỗi'], ['access', 'nginx truy cập']].map(([k, t]) =>
        `<button type="button" class="seg${k === logKind ? ' on' : ''}" data-logk="${k}" aria-pressed="${k === logKind}">${t}</button>`).join('')}</div>
      <label class="small muted">Số dòng <select id="ap-log-n">${[100, 300, 1000, 2000].map((n) => `<option${n === logN ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
      <button type="button" class="sm" data-p="log-reload">Tải lại</button></div></div>
    <pre class="log ap-log" id="ap-log">đang tải…</pre><div class="muted small" id="ap-log-st" style="margin-top:8px"></div></section>`;
}
let logKind = 'app', logN = 300;
async function loadLog() {
  const pre = $('#ap-log');
  if (!pre) return;
  $('#ap-log-st').textContent = 'đang tải…';
  const r = await get('app-logs', `${q()}&kind=${logKind}&n=${logN}`).catch((e) => ({ ok: false, error: e.message }));
  if (!$('#ap-log')) return;
  pre.textContent = r.ok ? (r.text || '(trống)') : '';
  pre.scrollTop = pre.scrollHeight;
  $('#ap-log-st').innerHTML = r.ok ? `cập nhật ${new Date().toLocaleTimeString('vi-VN')}` : `<span class="err">${esc(r.error)}</span>`;
}

/* Cài đặt */
function tSettings(r) {
  const s = r.spec, st = r.state || {};
  const spec = { ...s };
  delete spec.ports;
  const op = (title, hint, btn) => `<li class="row"><div class="row-main"><div class="row-title">${title}</div><div class="muted small" style="white-space:normal">${hint}</div></div>${btn}</li>`;
  return card('Khai báo', `<label class="fld" for="ap-spec"><span>JSON (lưu trên VPS, chưa đụng hệ thống cho tới lần deploy / khởi tạo sau)</span></label>
      <textarea id="ap-spec" spellcheck="false" class="mono" rows="22" style="width:100%;font-size:13px">${esc(JSON.stringify(spec, null, 1))}</textarea>
      <div class="err small" id="ap-spec-err" role="alert"></div>
      <div class="actions" style="justify-content:space-between;margin-top:12px"><span class="muted small">Trường: domain, aliases, repo, branch, static, spa, proxy, health, python{…}, shared, build{…}, databases, memory_max, keep.</span>
        <button type="button" class="primary" data-p="spec-save">Lưu khai báo</button></div>`, 'wide')
    + card('Thao tác hệ thống', `<ul class="rows">
        ${op('Khởi tạo / cập nhật', `Tạo user ${esc(s.user)}, /srv/apps/${esc(name)}, deploy key${s.python ? `, cài Python ${esc(s.python.version)} bằng uv` : ''}. Không đụng site đang chạy.`, '<button type="button" class="sm" data-p="app-init">Chạy</button>')}
        ${st.active ? op('Chứng chỉ SSL', `Let's Encrypt cho ${esc(s.domain)}${s.aliases?.length ? ' + ' + s.aliases.map(esc).join(', ') : ''}; nginx chỉ reload.`, '<button type="button" class="sm" data-p="app-ssl">Lấy / kiểm tra</button>') : ''}
        ${st.adopted && s.adopt?.unit ? op('Dọn unit cũ', `Gỡ file unit <span class="mono">${esc(s.adopt.unit)}</span> (chuyển vào backup). Thư mục mã nguồn cũ vẫn giữ.`, '<button type="button" class="sm" data-p="app-adopt-cleanup">Dọn</button>') : ''}
      </ul>`)
    + card('Deploy key', r.deploy_key ? `<textarea id="ap-dk" readonly rows="3" class="mono small" style="width:100%">${esc(r.deploy_key)}</textarea>
        <p class="note">Dán vào GitHub → repo → Settings → Deploy keys (chỉ đọc). VPS dùng key này để git fetch.</p>` : '<div class="muted">Chưa có: chạy "Khởi tạo / cập nhật".</div>', '', r.deploy_key ? copyBtn('ap-dk') : '')
    + card('Vùng nguy hiểm', `<ul class="rows">${op('Gỡ app', `Dừng tiến trình, gỡ vhost nginx, xóa /srv/apps/${esc(name)} và khai báo. Bản backup giữ nguyên.`, '<button type="button" class="sm danger" data-p="delete">Gỡ app…</button>')}</ul>`, 'wide danger-zone');
}

/* ---------- thao tác ---------- */
const JOB_MSG = (s) => ({
  'app-init': `Khởi tạo app ${name}?\nTạo user ${s.user} (nếu chưa có), /srv/apps/${name}, deploy key, chép file shared từ bản cũ (nếu có)${s.python ? `, cài Python ${s.python.version} bằng uv` : ''}.\nKhông đụng site đang chạy.`,
  'app-ssl': `Lấy/kiểm tra chứng chỉ Let's Encrypt cho ${s.domain}?\nDNS phải trỏ về VPS. nginx chỉ reload.`,
  'app-adopt-cleanup': `Gỡ file unit cũ ${s.adopt?.unit} (chuyển vào backup)? Thư mục mã nguồn cũ vẫn giữ.`,
});

async function act(b) {
  const r = d?.r;
  if (!r?.ok) return;
  const srv = ctx.cur();      // chụp server ngay lúc bấm, trước mọi await (hộp xác nhận, fetchApps…)
  const s = r.spec, k = b.dataset.p;
  if (k === 'deploy') { await fetchApps(); if (srv === ctx.cur()) deployDialog(name, srv); return; }
  if (k === 'stop' || k === 'start') { power(name, k, srv); return; }
  if (k === 'log-reload') { loadLog(); return; }
  if (k.startsWith('ci-')) { await ciAction(name, s, r, k, null, srv); return; }
  if (k === 'activate') {
    const x = r.releases.find((y) => y.id === b.dataset.rel);
    if (s.static && x.static === 'pending') deployChain(name, s, { rel: x.id, srv });
    else if (await ask({ title: `Kích hoạt release ${(x.sha || '').slice(0, 7)}?`, ok: 'Kích hoạt',
      body: `${x.subject || x.id}\nBản này chạy song song ở cổng thứ hai; health check OK mới chuyển nginx (không gián đoạn). Không đạt thì giữ bản đang chạy.` })) deployChain(name, s, { rel: x.id, activateOnly: true, srv });
    return;
  }
  if (JOB_MSG(s)[k]) { if (await ask(JOB_MSG(s)[k])) deployChain(name, s, { job: k, srv }); return; }
  if (k === 'spec-save') { saveSpec(); return; }
  if (k === 'delete') deleteDialog(s);
}

async function saveSpec() {
  const srv = ctx.cur();      // chụp lúc bấm Lưu, trước khi gửi
  const err = $('#ap-spec-err');
  let s;
  try { s = JSON.parse($('#ap-spec').value); } catch (e) { err.textContent = 'JSON lỗi: ' + e.message; return; }
  if (s.name !== name) { err.textContent = `Không đổi được tên app (phải là "${name}").`; return; }
  err.textContent = '';
  const r = await post('app-save', { id: srv, spec: s });
  if (!r.ok) { err.textContent = r.out || r.error; return; }
  toast(r.out || 'Đã lưu');
  if (srv !== ctx.cur()) return;   // đã sang server khác: không tải lại trang bằng dữ liệu của server này
  fetchApps();
  load(['app']);
}

function deleteDialog(s) {
  const srv = ctx.cur();      // chụp khi mở hộp thoại: việc gỡ sau khi xác nhận vẫn tới đúng server này
  const dlg = $('#dlg');
  const dbs = (s.databases || []).map((x) => `${x.engine} ${x.name}`).join(', ');
  dlg.style.width = 'min(560px,94vw)';
  dlg.addEventListener('close', () => { dlg.style.width = ''; }, { once: true });
  dlg.innerHTML = `<form method="dialog" class="newform">
    <div class="head"><b>Gỡ app ${esc(name)}</b></div>
    <div>Site <span class="mono">${esc(s.domain)}</span> sẽ ngừng hoạt động. Thư mục <span class="mono">/srv/apps/${esc(name)}</span>, vhost, unit và khai báo bị xóa; bản backup giữ nguyên.</div>
    ${dbs ? `<fieldset class="fld"><legend class="small muted">Database (${esc(dbs)})</legend>
      <label><input type="radio" name="db" value="keep-db" checked> Giữ database</label>
      <label><input type="radio" name="db" value="drop-db"> Xóa luôn database và user database</label></fieldset>` : ''}
    <label class="fld"><span>Gõ <b class="mono">${esc(name)}</b> để xác nhận</span><input type="text" id="del-name" autocomplete="off" spellcheck="false"></label>
    <div class="actions" style="justify-content:flex-end"><button value="cancel" formnovalidate>Hủy</button><button value="ok" class="danger" id="del-go" disabled>Gỡ app</button></div>
  </form>`;
  dlg.showModal();
  $('#del-name').addEventListener('input', (e) => { $('#del-go').disabled = e.target.value.trim() !== name; });
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'ok') return;
    const mode = dlg.querySelector('input[name=db]:checked')?.value || 'keep-db';
    const app = name;
    const r = await post('job', { id: srv, kind: 'app-delete', params: [app, mode] });
    if (!r.ok) { toastResult(r); return; }
    followJob(r.job, r.title, true, srv);
    const done = async (e) => {
      if (e.detail.job !== r.job) return;
      document.removeEventListener('vps:job-done', done);
      if (srv !== ctx.cur()) return;   // vps:job-done chỉ phát khi đúng server, kiểm lại cho chắc
      const a = await fetchApps();
      if (a.ok && !a.apps.some((x) => x.name === app)) { if (name === app) { d = null; location.hash = ctx.href('apps'); } }
      else if (name === app) load(['app']);
    };
    document.addEventListener('vps:job-done', done);
  }, { once: true });
}

export function initAppPage(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => { if (e.detail.sub === 'app' && e.detail.app) openApp(e.detail.app, e.detail.tab); });
  document.addEventListener('vps:app-changed', (e) => { if (e.detail === name && d) load(['app', ...needs()]); });
  document.addEventListener('vps:backup-changed', () => { if (d && (tab === 'backup' || tab === 'overview')) load(['backups']); });
  document.addEventListener('vps:job-done', () => { if (d && !$('[data-pane=app]').hidden) load(['app']); });
  const pane = $('[data-pane=app]');
  pane.addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]');
    if (b) { act(b); return; }
    const k = e.target.closest('[data-logk]');
    if (k) { logKind = k.dataset.logk; render(); return; }
    const cp = e.target.closest('[data-copy]');
    if (cp) { navigator.clipboard.writeText($('#' + cp.dataset.copy).value).then(() => toast('Đã sao chép'), () => toast('Trình duyệt chặn clipboard', 'bad')); return; }
    if (e.target.closest('#ap-backup')) onBackupClick(e);
  });
  pane.addEventListener('change', (e) => { if (e.target.id === 'ap-log-n') { logN = +e.target.value; loadLog(); } });
}
/** khi đổi server: bỏ dữ liệu app cũ */
export function resetAppPage() { d = null; name = null; }

/* VPS Portal: trang Tổng quan của mọi server — thẻ server, "Cần chú ý" gom từ mọi server (mỗi dòng một hành động),
 * app trên mọi server và việc gần đây. Dữ liệu do fleet.js nạp (status, apps, alerts, jobs, backups của từng server).
 * Quy tắc CORE-08 mở rộng: mọi nút trên trang toàn bộ mang data-srv và chỉ tác động lên server đó, không bao giờ lên server đang chọn. */
import { $, ago, ask, esc, fmtBytes, pct, post, svcLabel, svcLevel, tag, toastResult } from './core.js';
import { appState } from './apps.js';
import { adoptRunning, currentSub, followJob } from './manage.js';
import { AGENT_MIN, agentInfo } from './agent.js';
import { allJobs, barLevel, barSvg, fleetState, indeterminate, jobTag, reloadServer, spanText } from './fleet.js';
import { href as routeHref } from './router.js';
import { icon } from './icons.js';

let ctx = null;          // { cur(), servers(), status(), href(sub, app) }

const BACKUP_STALE = 36 * 3600;   // lịch chạy hằng ngày: quá 36 giờ chưa có bản mới là bất thường
const ORDER = { bad: 0, warn: 1, info: 2 };
const SSL_DAYS_DEFAULT = 14;      // trùng ngưỡng mặc định của cảnh báo SSL trên agent
const PARTS = ['apps', 'alerts', 'jobs', 'backups'];

/* ---------- thẻ server ---------- */
/** Một thanh có nhãn: CPU / RAM / Đĩa. Chưa có số thì chỉ hiện dấu gạch. */
function barRow(label, p) {
  const known = p != null && Number.isFinite(p);
  return `<div class="ov-bar"><span class="ov-bar-l">${esc(label)}</span>${known ? barSvg(p, label) : '<span class="bar"></span>'}`
    + `<span class="ov-bar-v mono${known && barLevel(p) ? ' ' + barLevel(p) : ''}">${known ? p + '%' : '–'}</span></div>`;
}

/** Thẻ của một server từ bản ghi fleet `rec` (xem fleet.js). Server mất kết nối: thẻ mờ, giữ số liệu lưu, ghi "lần cuối …". */
export function serverCard(srv, rec) {
  const st = rec?.status || null;
  const live = rec?.live === true;
  const dead = rec?.live === false;
  const root = st?.disks?.find((k) => k.mount === '/') || st?.disks?.[0];
  const ai = agentInfo(st);
  const conn = live ? tag('ok', 'Kết nối') : dead ? tag('bad', 'Mất kết nối') : tag('unk', 'Đang kết nối');
  const lat = live ? (st?._ms != null ? `<span class="mono">${esc(st._ms)} ms</span>` : '')
    : dead ? `<span class="muted">${st?.time ? 'lần cuối ' + esc(ago(st.time)) : 'chưa có số liệu lưu'}</span>` : '';
  return `<article class="ov-card${dead ? ' dim' : ''}" data-srv="${esc(srv.id)}">
    <header class="ov-card-head"><div class="ov-card-t"><a class="ov-card-name" href="${esc(routeHref('monitor', { srv: srv.id }))}">${esc(srv.name)}</a>
      <div class="mono small muted">${esc(srv.host)}:${esc(srv.port)}</div></div>${conn}</header>
    <div class="ov-bars">${barRow('CPU', st?.cpu ? st.cpu.pct : null)}${barRow('RAM', st?.mem ? pct(st.mem.used, st.mem.total) : null)}${barRow('Đĩa', root ? pct(root.used, root.total) : null)}</div>
    <footer class="ov-card-foot"><span>${rec?.apps ? rec.apps.length : '–'} app</span>
      <span>vpsctl <span class="mono">${esc(ai.version || '–')}</span>${ai.old && !ai.unknown ? ' ' + tag('warn', 'cũ') : ''}</span>${lat ? `<span>${lat}</span>` : ''}</footer></article>`;
}

/* ---------- Cần chú ý ---------- */
const view = (page, app = null) => ({ act: 'view', label: 'Xem', page, app });
const firstLine = (s) => String(s ?? '').split('\n')[0].trim();

/**
 * Việc cần chú ý của MỘT server, thuần hàm. rec = bản ghi fleet, srv = { id, name }, now = giây.
 * Mỗi mục: { srv, name, level: bad|warn|info, title, text, t, action: { act, label, page?, app?, job?, title? } }.
 */
export function attention(rec, srv, now = Date.now() / 1000) {
  const items = [];
  if (!rec || rec.live == null) return items;      // chưa có kết quả status: chưa kết luận gì
  const d = rec.status;
  const add = (level, title, text, action, t = d?.time ?? now) => items.push({ srv: srv.id, name: srv.name, level, title, text, t, action });

  if (rec.live === false) {
    add('bad', 'Mất kết nối', firstLine(rec.error) || 'Không kết nối được tới server.', { act: 'retry', label: 'Thử kết nối lại' }, now);
    return items;
  }

  for (const a of rec.alerts?.active || []) add('bad', a.text, 'Đang có từ ' + ago(a.since) + '.', view('alerts'), a.since);

  const sslMax = rec.alerts?.config?.ssl_days ?? SSL_DAYS_DEFAULT;
  for (const a of rec.apps || []) {
    const [lvl, label] = appState(a);
    if (lvl === 'bad') add('bad', `App ${a.name} ${label}`, `${a.domain} không phục vụ được.`, view('app', a.name));
    if (a.active && !a.ssl) add('warn', `App ${a.name} chưa có SSL`, `${a.domain} đang chạy http.`, view('app', a.name));
    if (a.ssl && a.ssl_days != null && a.ssl_days < sslMax) {
      add(a.ssl_days <= 3 ? 'bad' : 'warn', a.ssl_days < 0 ? `SSL của ${a.name} đã hết hạn` : `SSL của ${a.name} còn ${a.ssl_days} ngày`,
        `${a.domain} cần gia hạn chứng chỉ.`, { act: 'renew', label: 'Gia hạn ngay', app: a.name });
    }
    if (+a.restarts >= 3) add('warn', `App ${a.name} đã tự khởi động lại ${a.restarts} lần`, 'Có thể đang lỗi rồi chạy lại liên tục.', view('app', a.name));
  }

  const ai = agentInfo(d);
  if (!ai.unknown && ai.old) add('info', 'Agent cũ', `vpsctl ${ai.version || 'không rõ'} cũ hơn bản dashboard cần (≥ ${AGENT_MIN}), cập nhật bằng install-remote.sh.`, view('servers'));

  if (d) {
    for (const s of d.services || []) if (svcLevel(s) === 'bad') add('bad', `Dịch vụ ${s.unit.replace(/\.service$/, '')}: ${svcLabel(s)}`, s.desc || 'Dịch vụ cần chạy nhưng đang không chạy.', view('services'));
    const memP = pct(d.mem.used, d.mem.total);
    if (memP >= 90) add('bad', `RAM gần hết (${memP}%)`, 'Còn ' + fmtBytes(d.mem.available) + '.', view('monitor'));
    const root = (d.disks || []).find((k) => k.mount === '/') || (d.disks || [])[0];
    const diskP = root ? pct(root.used, root.total) : 0;
    if (diskP >= 85) add(diskP >= 95 ? 'bad' : 'warn', `Ổ đĩa / đã dùng ${diskP}%`, 'Trống ' + fmtBytes(root.free) + '.', view('monitor'));
    const sec = d.security || {};
    if (sec.ssh_password) add('bad', 'SSH đang cho đăng nhập bằng mật khẩu', 'Nên tắt PasswordAuthentication khi đã dùng key.', view('security'));
    if (sec.ufw && sec.ufw !== 'active') add('warn', 'Tường lửa ufw đang tắt', 'Chỉ nên mở 22 / 80 / 443.', view('security'));
    if (!d.mem.swap_total) add('warn', 'Chưa có swap', 'Máy 2GB nên có swap 2GB.', view('install'));
    if (sec.security_updates) add('warn', `${sec.security_updates} bản cập nhật bảo mật đang chờ`, `Tổng ${sec.updates} gói.`, view('install'));
    if (sec.reboot_required) add('warn', 'Cần khởi động lại máy', 'Sau khi cập nhật kernel hoặc thư viện hệ thống.', view('security'));
  }

  /* job lỗi trong 24 giờ, bỏ qua nếu sau đó cùng việc đó (cùng tiêu đề, không tính phần trong ngoặc) đã chạy xong */
  const jobs = rec.jobs || [];
  const kind = (j) => j.title.replace(/\s*\(.*\)\s*$/, '');
  const failed = jobs.filter((j) => (j.state === 'failed' || j.state === 'lost') && now - j.start < 86400
    && !jobs.some((k) => k.state === 'done' && k.start > j.start && kind(k) === kind(j)));
  for (const j of failed.slice(0, 3)) add('warn', `Job lỗi: ${j.title}`, 'Chạy ' + ago(j.start) + ', xem log để biết lý do.', { act: 'log', label: 'Xem log', job: j.id, title: j.title }, j.start);

  const b = rec.backups;
  if (b?.ok) {
    const withDb = Object.entries(b.apps || {}).filter(([, a]) => a.databases.length);
    if (withDb.length && b.schedule !== 'active') add('warn', 'Chưa bật lịch backup hằng ngày', withDb.map(([n]) => n).join(', ') + ' có database.', view('backup'));
    for (const [n, a] of withDb) {
      const last = a.backups.filter((k) => !k.pre)[0];
      if (!last) add('warn', `App ${n} chưa có bản backup nào`, 'App có database nhưng chưa backup lần nào.', view('backup'));
      else if (b.schedule === 'active' && now - last.time > BACKUP_STALE) add('warn', `Backup của ${n} đã cũ`, 'Bản mới nhất ' + ago(last.time) + '.', view('backup'));
      if (a.databases.some((k) => !k.exists)) add('warn', `Database của ${n} chưa được tạo`, 'Khai báo có database nhưng trên VPS chưa có.', view('backup'));
    }
  }
  return items;
}

/** Mọi việc cần chú ý của mọi server: Lỗi, Cảnh báo, Thông tin; cùng mức thì mới nhất trước. */
export function fleetAttention(st, servers, now = Date.now() / 1000) {
  const all = [];
  for (const s of servers) all.push(...attention(st[s.id], s, now));
  return all.map((it, i) => [it, i]).sort(([p, i], [q, j]) => ORDER[p.level] - ORDER[q.level] || q.t - p.t || i - j).map(([it]) => it);
}

const LEVEL_LABEL = { bad: 'Lỗi', warn: 'Cảnh báo' };
const levelTag = (lv) => (lv === 'info' ? `<span class="tag acc">${icon('info-circle')}<span>Thông tin</span></span>` : tag(lv, LEVEL_LABEL[lv]));

/** Nút / liên kết hành động của một dòng: luôn mang data-srv của dòng đó. */
function actionHtml(it) {
  const a = it.action;
  const srv = `data-srv="${esc(it.srv)}"`;
  if (a.act === 'view') return `<a class="btn sm" ${srv} href="${esc(routeHref(a.page, { srv: it.srv, app: a.app }))}">${esc(a.label)}</a>`;
  if (a.act === 'log') return `<button type="button" class="sm" data-act="log" ${srv} data-job="${esc(a.job)}" data-title="${esc(a.title)}">${esc(a.label)}</button>`;
  if (a.act === 'renew') return `<button type="button" class="sm" data-act="renew" ${srv} data-app="${esc(a.app)}">${esc(a.label)}</button>`;
  return `<button type="button" class="sm" data-act="${esc(a.act)}" ${srv}>${esc(a.label)}</button>`;
}

export function attnRow(it) {
  return `<li class="ov-attn ${esc(it.level)}">${levelTag(it.level)}
    <div class="ov-attn-body"><div class="ov-attn-title">${esc(it.title)}</div><div class="muted small">${esc(it.text)}</div></div>
    <div class="ov-attn-srv mono small">${esc(it.name)}</div><div class="ov-attn-act">${actionHtml(it)}</div></li>`;
}

/** Thực hiện hành động của một dòng. Server lấy từ chính nút (data-srv), không đọc server đang chọn; mọi await đứng sau khi đã đọc xong. */
export async function onAttnAction(ds, io = {}) {
  const { act, srv, app, job, title } = ds;
  const askFn = io.ask || ask, postFn = io.post || post, follow = io.followJob || followJob, reload = io.reload || reloadServer;
  if (!srv) return;
  if (act === 'retry') {
    const r = await postFn('server-test', { id: srv });
    toastResult(r);
    await reload(srv);
  } else if (act === 'renew' && app) {
    const domain = fleetState()[srv]?.apps?.find((a) => a.name === app)?.domain || app;
    if (!(await askFn({ title: `Gia hạn chứng chỉ SSL của ${app}?`, body: `Lấy/kiểm tra chứng chỉ Let's Encrypt cho ${domain}.\nDNS phải trỏ về VPS. nginx chỉ reload.` }))) return;
    const r = await postFn('job', { id: srv, kind: 'app-ssl', params: [app] });
    if (!r.ok) { toastResult(r); return; }
    follow(r.job, r.title, true, srv);
  } else if (act === 'log' && job) {
    follow(job, title, true, srv);
  }
}

function renderAttention() {
  const box = $('#c-attn');
  const servers = ctx.servers?.() || [];
  const st = fleetState();
  const now = Date.now() / 1000;
  if (!servers.length) {
    box.innerHTML = '<div class="chart-head"><h2>Cần chú ý</h2></div><div class="muted">Chưa có server nào để theo dõi.</div>';
    return;
  }
  const items = fleetAttention(st, servers, now);
  const pending = servers.some((s) => st[s.id]?.live == null || (st[s.id].live && PARTS.some((k) => st[s.id][k] == null && !st[s.id].err[k])));
  const head = `<div class="chart-head"><h2>Cần chú ý</h2>${items.length ? `<span class="muted">${items.length} việc</span>` : ''}</div>`;
  if (!items.length) {
    box.innerHTML = head + (pending ? '<div class="muted">đang kiểm tra…</div>'
      : `<div class="allgood">${tag('ok', 'Mọi thứ ổn')}<span class="muted">Không có cảnh báo, app ngừng chạy, job lỗi hay backup bị trễ.</span></div>`);
  } else box.innerHTML = head + `<ul class="ov-attns">${items.map(attnRow).join('')}</ul>`;
  const errs = servers.flatMap((s) => Object.keys(st[s.id]?.err || {}).map((k) => `${k} của ${s.name}`));
  if (errs.length) box.insertAdjacentHTML('beforeend', `<div class="muted small ov-note">Không tải được: ${errs.map(esc).join(', ')} (mục tương ứng có thể thiếu).</div>`);
}

/* ---------- app trên mọi server ---------- */
const APP_ROWS = 8;
/** Bảng App · Server · Trạng thái · RAM của mọi server; `sel` = server đang chọn (cho liên kết "Xem tất cả"). */
export function appsAll(st, servers, sel = null) {
  const rows = [];
  for (const s of servers) {
    const rec = st[s.id];
    for (const a of rec?.apps || []) rows.push({ s, a, stale: rec.live === false });
  }
  const head = `<div class="chart-head"><h2>App trên mọi server</h2><a class="btn sm" href="${esc(routeHref('apps', { srv: sel }))}">Xem tất cả</a></div>`;
  if (!rows.length) {
    const loading = servers.some((s) => st[s.id]?.live == null || (st[s.id].live && st[s.id].apps == null && !st[s.id].err.apps));
    return head + `<div class="muted">${loading ? 'đang tải…' : 'Chưa có app nào.'}</div>`;
  }
  const body = rows.slice(0, APP_ROWS).map(({ s, a, stale }) => {
    const [lvl, label] = stale ? ['unk', 'không rõ'] : appState(a);
    return `<tr><td><a class="row-title" href="${esc(routeHref('app', { srv: s.id, app: a.name }))}">${esc(a.name)}</a><div class="muted small">${esc(a.domain)}</div></td>
      <td class="mono small">${esc(s.name)}</td><td>${tag(lvl, label)}</td><td class="num small">${a.memory ? fmtBytes(a.memory) : '–'}</td></tr>`;
  }).join('');
  return head + `<div class="scroll"><table><tr><th>App</th><th>Server</th><th>Trạng thái</th><th class="num">RAM</th></tr>${body}</table></div>`
    + (rows.length > APP_ROWS ? `<p class="note">Còn ${rows.length - APP_ROWS} app nữa, bấm Xem tất cả.</p>` : '');
}

/* ---------- việc gần đây (D-07: thanh chạy không xác định + thời gian đã chạy, không bịa phần trăm) ---------- */
const JOB_ROWS = 8;
/** HTML danh sách việc gần đây của mọi server: mới nhất trước, tối đa 8. */
export function recentJobs(st, servers, now = Date.now() / 1000) {
  const list = allJobs(st, servers).slice(0, JOB_ROWS);
  if (!list.length) return '<div class="muted">Chưa có job nào.</div>';
  const note = '<p class="note">Job chạy bằng systemd-run trên VPS, rớt mạng vẫn tiếp tục.</p>';
  return `<ul class="ov-jobs">${list.map(({ srv, j }) => {
    const running = j.state === 'running';
    const failed = j.state === 'failed' || j.state === 'lost';
    const dur = !running && j.end ? ` <span class="muted small">trong ${esc(spanText(j.end - j.start))}</span>` : '';
    return `<li class="ov-job"><div class="ov-job-main"><div class="row-title">${esc(j.title)}</div>
        <div class="muted small"><span class="mono">${esc(srv.name)}</span> · ${esc(ago(j.start))}</div></div>
      <div class="ov-job-st">${running ? indeterminate(j, now) : jobTag(j.state) + dur}</div>
      ${failed ? `<button type="button" class="sm" data-act="log" data-srv="${esc(srv.id)}" data-job="${esc(j.id)}" data-title="${esc(j.title)}">Xem log</button>` : '<span></span>'}</li>`;
  }).join('')}</ul>${note}`;
}

/** Câu mô tả đầu trang: "3 server · 7 app · 1 server mất kết nối" (bỏ phần cuối khi mọi server đều kết nối). */
export function overviewDesc(st, servers) {
  const apps = servers.reduce((n, s) => n + (st[s.id]?.apps?.length || 0), 0);
  const down = servers.filter((s) => st[s.id]?.live === false).length;
  return `${servers.length} server · ${apps} app` + (down ? ` · ${down} server mất kết nối` : '');
}

/* ---------- vẽ ---------- */
function renderCards() {
  const st = fleetState();
  $('#ov-cards').innerHTML = (ctx.servers?.() || []).map((s) => serverCard(s, st[s.id])).join('');
}

export function renderOverview() {
  if (!ctx) return;
  const servers = ctx.servers?.() || [];
  const st = fleetState();
  renderCards();
  renderAttention();
  $('#c-ov-apps').innerHTML = appsAll(st, servers, ctx.cur());
  $('#c-ov-jobs').innerHTML = `<div class="chart-head"><h2>Việc gần đây</h2><a class="btn sm" href="${esc(routeHref('jobs', { srv: ctx.cur() }))}">Xem tất cả</a></div>` + recentJobs(st, servers);
  if (currentSub() === 'overview') $('#page-desc').textContent = overviewDesc(st, servers);
}

export function initOverview(c) {
  ctx = c;
  document.addEventListener('vps:fleet', (e) => {
    if (currentSub() === 'overview') renderOverview();
    if (e.detail === ctx.cur()) adoptRunning(fleetState()[e.detail]?.jobs);   // job đang chạy dở của server đang chọn vào khay
  });
  document.addEventListener('vps:sub', (e) => {
    if (e.detail.sub !== 'overview') return;
    $('#page-primary').innerHTML = '<a class="btn primary" href="#add">Thêm server</a>';
    renderOverview();
  });
  $('[data-pane=overview]').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (b) onAttnAction(b.dataset);
  });
}

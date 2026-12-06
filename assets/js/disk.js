/* Dev Portal: tab Dung lượng — mỗi dự án chiếm bao nhiêu (node_modules, vendor, build, log, .git…)
 * và cache dùng chung trong $HOME. Quét chạy nền (du.php); dọn có xác nhận, kiểm tra lại phía server. */
import { $, esc, fmtBytes, get, post } from './core.js';

let data = null, pollTimer = null;
const KB = (kb) => fmtBytes(kb * 1024);
/* màu theo loại (thứ tự cố định, không đổi khi lọc) — dùng palette đã kiểm tra CVD */
const KINDS = [
  ['deps', 'Thư viện', 'var(--s1)'],
  ['build', 'Build', 'var(--s2)'],
  ['git', '.git', 'var(--s3)'],
  ['logs', 'Log', 'var(--s4)'],
  ['cache', 'Cache', 'var(--s5)'],
  ['rest', 'Mã nguồn & khác', 'var(--axis)'],
];

function stack(p, max) {
  const by = { deps: 0, build: 0, git: 0, logs: 0, cache: 0 };
  p.items.forEach((i) => { by[i.kind] = (by[i.kind] || 0) + i.kb; });
  by.rest = Math.max(0, p.kb - Object.values(by).reduce((a, b) => a + b, 0));
  const w = max ? (p.kb / max) * 100 : 0;
  return `<div class="stack" style="width:${Math.max(w, 1).toFixed(2)}%">${KINDS.filter(([k]) => by[k] > 0)
    .map(([k, label, c]) => `<span style="flex:${by[k]};background:${c}" title="${esc(label)}: ${KB(by[k])}"></span>`).join('')}</div>`;
}

function render() {
  const sum = $('#c-du-sum');
  if (!data) { sum.innerHTML = '<h2>Dung lượng</h2><div class="muted">đang tải…</div>'; return; }
  const d = data.data;
  const disk = data.disk;
  const head = `<div class="chart-head"><h2>Dung lượng dự án</h2>
    <div class="actions">${data.running ? '<span class="tag warn">đang quét…</span>' : ''}
      ${d ? `<span class="muted small">quét lúc ${new Date(d.ts * 1000).toLocaleString('vi-VN')}</span>` : ''}
      <button type="button" class="primary sm" data-duscan="" ${data.running ? 'disabled' : ''}>${d ? 'Quét lại' : 'Quét ngay'}</button></div></div>`;
  if (!d) {
    sum.innerHTML = head + '<div class="muted">Chưa quét. Bấm "Quét ngay" (chạy nền vài giây đến vài phút tùy số node_modules).</div>';
    $('#c-du-projects').hidden = $('#c-du-caches').hidden = true;
    return;
  }
  const total = d.projects.reduce((a, p) => a + p.kb, 0);
  const clean = d.projects.reduce((a, p) => a + p.items.filter((i) => i.clean && i.kind !== 'git').reduce((x, i) => x + i.kb, 0), 0);
  const cache = d.caches.reduce((a, c) => a + c.kb, 0);
  sum.innerHTML = head + `<div class="kpis">
      <div class="kpi"><div class="kpi-label">Tổng các dự án</div><div class="kpi-value">${KB(total)}</div><div class="kpi-sub">${d.projects.length} dự án · ${esc(d.base)}</div></div>
      <div class="kpi"><div class="kpi-label">Dọn được trong dự án</div><div class="kpi-value">${KB(clean)}</div><div class="kpi-sub">thư viện, build, log, cache</div></div>
      <div class="kpi"><div class="kpi-label">Cache dùng chung</div><div class="kpi-value">${KB(cache)}</div><div class="kpi-sub">npm, composer, pip…</div></div>
      <div class="kpi"><div class="kpi-label">Ổ / của WSL</div><div class="kpi-value">${fmtBytes(disk.used)}</div><div class="kpi-sub">còn trống ${fmtBytes(disk.avail)}</div></div>
    </div>
    <div class="muted small" style="margin-top:10px">Dọn trong WSL không làm file ext4.vhdx bên Windows tự nhỏ lại: sau khi dọn nhiều, chạy <code>sudo fstrim -av</code> rồi tắt WSL và compact VHDX (Optimize-VHD hoặc diskpart) như lần trước.</div>`;

  const max = Math.max(...d.projects.map((p) => p.kb), 1);
  const projects = [...d.projects].sort((a, b) => b.kb - a.kb);
  const pBox = $('#c-du-projects');
  pBox.hidden = false;
  pBox.innerHTML = `<h2>Theo dự án</h2>
    <div class="legend">${KINDS.map(([, l, c]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`).join('')}</div>
    <div class="scroll"><table class="du">
    <tr><th>Dự án</th><th class="num">Dung lượng</th><th style="width:40%">Phân bổ</th><th></th></tr>
    ${projects.map((p) => `<tr class="du-proj">
        <td><b>${esc(p.name)}</b>${p.group ? ` <span class="muted">· ${esc(p.group)}</span>` : ''}<div class="muted small">${esc(p.label)}</div></td>
        <td class="num"><b>${KB(p.kb)}</b></td>
        <td>${stack(p, max)}</td>
        <td class="nowrap"><button type="button" class="sm" data-duscan="${esc(p.path)}" ${data.running ? 'disabled' : ''} title="Quét lại dự án này">↻</button></td></tr>
      ${p.items.map((i) => `<tr class="du-item">
        <td><span class="mono">${esc(i.rel)}</span> <span class="tag">${esc(i.label)}</span></td>
        <td class="num">${KB(i.kb)}</td>
        <td class="muted small">${esc(i.note || '')}</td>
        <td class="nowrap">${i.clean ? `<button type="button" class="sm ${i.kind === 'git' ? '' : 'danger'}" data-duclean="${esc(i.rel)}" data-path="${esc(p.path)}" data-kind="${esc(i.kind)}" data-size="${i.kb}">${i.kind === 'git' ? 'git gc' : 'Dọn'}</button>` : ''}</td></tr>`).join('')}`).join('')}
    </table></div>`;

  const cBox = $('#c-du-caches');
  cBox.hidden = !d.caches.length;
  cBox.innerHTML = `<h2>Cache dùng chung (${KB(cache)})</h2><div class="scroll"><table>
    <tr><th>Cache</th><th class="num">Dung lượng</th><th>Lệnh dọn</th><th></th></tr>
    ${d.caches.map((c) => `<tr><td>${esc(c.label)}<div class="muted mono small">${esc(c.path)}</div></td>
      <td class="num">${KB(c.kb)}</td><td class="mono small muted">${esc(c.cmd)}</td>
      <td>${c.kb > 0 ? `<button type="button" class="sm danger" data-cacheclean="${esc(c.id)}" data-label="${esc(c.label)}" data-size="${c.kb}">Dọn</button>` : ''}</td></tr>`).join('')}
    </table></div>
    <div class="muted small" style="margin-top:8px">Cache sẽ được tải lại khi cần (lần cài gói tiếp theo chậm hơn). Trình duyệt Playwright: cài lại bằng <code>npx playwright install</code>.</div>`;
}

export async function loadDisk() {
  try { data = await get('du'); } catch (e) { $('#c-du-sum').innerHTML = `<h2>Dung lượng</h2><div class="err">${esc(e.message)}</div>`; return; }
  render();
  clearTimeout(pollTimer);
  if (data.running) pollTimer = setTimeout(loadDisk, 2000);
}

async function act(b) {
  const d = b.dataset;
  let r;
  if ('duscan' in d) {
    r = await post('du-scan', { path: d.duscan });
    if (r.ok) { b.disabled = true; setTimeout(loadDisk, 500); return; }
  } else if (d.duclean) {
    const what = d.kind === 'git' ? `Chạy git gc cho ${d.path.split('/').pop()}?`
      : d.kind === 'logs' ? `Xóa các file *.log trong ${d.duclean} (${KB(+d.size)})?`
      : `Xóa ${d.duclean} (${KB(+d.size)}) của ${d.path.split('/').pop()}?\nCần cài/build lại khi chạy dự án.`;
    if (!confirm(what)) return;
    r = await post('du-clean', { path: d.path, rel: d.duclean });
    if (r.ok && r.job) { document.dispatchEvent(new CustomEvent('dp-job', { detail: { id: r.job, title: 'Dọn ' + d.duclean } })); return; }
  } else if (d.cacheclean) {
    if (!confirm(`Dọn ${d.label} (${KB(+d.size)})?`)) return;
    r = await post('cache-clean', { id: d.cacheclean });
    if (r.ok && r.job) { document.dispatchEvent(new CustomEvent('dp-job', { detail: { id: r.job, title: 'Dọn ' + d.label } })); return; }
  } else return;
  document.dispatchEvent(new CustomEvent('dp-result', { detail: { title: 'Dung lượng', r } }));
}

export function initDisk() {
  document.querySelector('#nav a[data-tab="disk"]').addEventListener('click', loadDisk);
  if ((location.hash || '').slice(1) === 'disk') loadDisk();
  document.addEventListener('dp-con-closed', () => { if (!$('#tab-disk').hidden) loadDisk(); });
  document.addEventListener('dp-reload', () => { if (!$('#tab-disk').hidden) loadDisk(); });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && b.closest('#tab-disk')) act(b);
  });
}

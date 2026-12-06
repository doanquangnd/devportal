/* Dev Portal: tab Dự án & site — mọi dự án (không chỉ Laravel), domain nginx, dev server, trạng thái. */
import { $, esc, get } from './core.js';
import { TEMPLATES, newFile } from './nginx.js';

let data = null;
let stats = {};       // key → mục sitestats (mã HTTP, độ trễ)
let filter = '';

const TYPE_CLS = { laravel: 'bad', wordpress: 'acc', js: 'ok', node: 'ok', php: 'acc', static: '', mono: 'warn', other: '' };

function httpTag(s) {
  if (!s || s.code == null) return '';
  const [c, i] = s.code === 0 || s.code >= 500 ? ['bad', '●'] : s.code >= 400 ? ['warn', '▲'] : ['ok', '✓'];
  return `<span class="tag ${c}">${i} ${s.code || 'lỗi'}</span>`;
}

function render() {
  const box = $('#c-projects');
  if (!data) { box.innerHTML = '<h2>Dự án</h2><div class="muted">đang tải…</div>'; return; }
  const q = filter.toLowerCase();
  const items = data.items.filter((p) => !q || [p.name, p.group, p.label, ...Object.keys(p.domains)].join(' ').toLowerCase().includes(q));
  const types = {};
  data.items.forEach((p) => { types[p.label.split(':')[0]] = (types[p.label.split(':')[0]] || 0) + 1; });
  box.innerHTML = `<div class="chart-head"><h2>Dự án (${data.items.length}) <span class="muted mono" style="text-transform:none">${esc(data.base)}</span></h2>
      <input type="search" id="prj-q" placeholder="lọc theo tên, loại, domain…" value="${esc(filter)}"></div>
    <div class="chips" style="margin:0 0 10px">${Object.entries(types).map(([t, n]) => `<span class="tag">${esc(t)} · ${n}</span>`).join('')}</div>
    <div class="scroll"><table>
    <tr><th>Dự án</th><th>Loại</th><th>Domain</th><th>Dev server</th><th>Git</th><th></th></tr>
    ${items.map((p) => {
      const doms = Object.keys(p.domains);
      return `<tr>
        <td><b>${esc(p.name)}</b>${p.group ? ` <span class="muted">· ${esc(p.group)}</span>` : ''}<div class="muted mono small">${esc(p.path)}</div></td>
        <td>${p.type === 'mono'
          ? `<span class="tag warn">Nhiều phần</span><div class="muted small">${esc(p.label.replace(/^Nhiều phần: /, ''))}</div>`
          : `<span class="tag ${TYPE_CLS[p.type] || ''}">${esc(p.label)}</span>${p.version ? ` <span class="muted mono">${esc(p.version)}</span>` : ''}`}</td>
        <td>${doms.map((d) => {
          const s = stats[d.replace(/\.test$/, '')];
          return `<div><a href="https://${esc(d)}" target="_blank" rel="noopener">${esc(d)}</a> ${httpTag(s)}</div>`;
        }).join('') || '<span class="muted">chưa có</span>'}</td>
        <td>${p.dev.map((d) => `<div><a href="http://localhost:${d.port}" target="_blank" rel="noopener" title="${esc(d.cmd)}">:${d.port}</a></div>`).join('') || '<span class="muted">–</span>'}</td>
        <td class="mono">${esc(p.branch || '–')}</td>
        <td>${doms.length ? '' : `<button type="button" class="sm" data-mkdomain="${esc(p.path)}">Tạo domain</button>`}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="muted">không có dự án khớp</td></tr>'}
    </table></div>
    ${data.other.length ? `<h2 style="margin-top:16px">Domain khác (không thuộc thư mục dự án)</h2><table>
      <tr><th>Domain</th><th>Trỏ tới</th><th>File cấu hình</th></tr>
      ${data.other.map((o) => `<tr><td><a href="https://${esc(o.domain)}" target="_blank" rel="noopener">${esc(o.domain)}</a> ${httpTag(stats[o.domain.replace(/\.test$/, '')])}</td>
        <td class="mono muted">${esc(o.proxy ? '→ ' + o.proxy : o.root || '–')}</td>
        <td><button type="button" class="tag" data-open="${esc(o.file.split('/')[0])}|${esc(o.file.split('/').slice(1).join('/'))}" data-goto-nginx>${esc(o.file)}</button></td></tr>`).join('')}</table>` : ''}`;
}

/** Tạo file nginx cho dự án chưa có domain: chọn mẫu theo loại dự án. */
function makeDomain(path) {
  const p = data.items.find((x) => x.path === path);
  if (!p) return;
  const slug = p.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  const dom = prompt('Domain cho ' + p.name + ' (nhớ thêm vào file hosts của Windows):', slug + '.test');
  if (!dom) return;
  let content;
  if (p.type === 'laravel' || p.type === 'wordpress' || p.type === 'php') {
    content = TEMPLATES.php.make(dom, p.public === '.' ? p.path : `${p.path}/${p.public}`);
  } else if ((p.type === 'js' || p.type === 'node') && p.dev.length) {
    content = TEMPLATES.proxy.make(dom, '', p.dev[0].port);
  } else if (p.type === 'js' || p.type === 'node') {
    content = TEMPLATES.static.make(dom, `${p.path}/dist`);
  } else {
    content = TEMPLATES.static.make(dom, p.path);
  }
  newFile(dom.replace(/[^A-Za-z0-9._-]/g, '-') + '.conf', content);
}

export async function loadProjects() {
  try {
    const [d, s] = await Promise.all([get('projects'), get('sitestats').catch(() => null)]);
    data = d;
    stats = {};
    (s?.items || []).forEach((i) => { stats[i.name] = i; });
  } catch (e) { $('#c-projects').innerHTML = `<h2>Dự án</h2><div class="err">${esc(e.message)}</div>`; return; }
  render();
}

export function initProjects() {
  document.querySelector('#nav a[data-tab="sites"]').addEventListener('click', loadProjects);
  if (['sites', ''].includes((location.hash || '').slice(1))) loadProjects();
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'prj-q') return;
    filter = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const q = $('#prj-q'); q.focus(); q.setSelectionRange(pos, pos);
  });
  document.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mkdomain]');
    if (m) makeDomain(m.dataset.mkdomain);
    if (e.target.closest('[data-goto-nginx]')) document.querySelector('#nav a[data-tab="nginx"]').click();
  });
}

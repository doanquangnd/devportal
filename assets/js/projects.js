/* Dev Portal: tab Dự án & site — mọi dự án (không chỉ Laravel), domain nginx, dev server, trạng thái. */
import { $, esc, get, post, toast, toastResult } from './core.js';
import { TEMPLATES, newFile } from './nginx.js';

let data = null;
let stats = {};       // key → mục sitestats (mã HTTP, độ trễ)
let filter = '';
let hosts = null;     // kiểm tra file hosts của Windows
let git = null;       // trạng thái git: path → { '' | phần con → info }
let certs = null;     // chứng chỉ mkcert

const ago = (t) => {
  const s = Date.now() / 1000 - t;
  return s < 3600 ? Math.max(1, Math.round(s / 60)) + ' phút' : s < 86400 ? Math.round(s / 3600) + ' giờ' : Math.round(s / 86400) + ' ngày';
};

/** Ô git: nhánh, số file đổi, ahead/behind, commit cuối. */
function gitCell(p) {
  const g = git?.items?.[p.path];
  if (!git) return `<span class="mono">${esc(p.branch || '–')}</span>`;
  if (!g) return '<span class="muted">–</span>';
  return Object.entries(g).map(([sub, i]) => {
    if (!i.ok) return `<div class="muted">${sub ? esc(sub) + ': ' : ''}lỗi git</div>`;
    const tags = [];
    if (i.conflict) tags.push(`<span class="tag bad">${i.conflict} xung đột</span>`);
    if (i.changed) tags.push(`<span class="tag warn" title="${esc(i.files.join('\n'))}">${i.changed} thay đổi</span>`);
    if (i.untracked) tags.push(`<span class="tag" title="${esc(i.files.filter((f) => f.startsWith('??')).join('\n'))}">${i.untracked} mới</span>`);
    if (i.ahead) tags.push(`<span class="tag acc" title="commit chưa push">↑${i.ahead}</span>`);
    if (i.behind) tags.push(`<span class="tag acc" title="commit chưa pull">↓${i.behind}</span>`);
    if (!tags.length) tags.push('<span class="tag ok">sạch</span>');
    const last = i.last ? `<div class="muted small" title="${esc(i.last.hash + ' · ' + i.last.author + '\n' + i.last.subject)}">${esc(i.last.subject.slice(0, 48))}${i.last.subject.length > 48 ? '…' : ''} · ${ago(i.last.ts)}</div>` : '';
    const up = i.upstream ? '' : ' <span class="muted small">(chưa có upstream)</span>';
    return `<div class="gitcell">${sub ? `<span class="muted mono small">${esc(sub)}/</span> ` : ''}<span class="mono">${esc(i.branch || '?')}</span>${up}
      ${i.upstream ? `<button type="button" class="sm linkbtn" data-gitfetch="${esc(sub ? p.path + '/' + sub : p.path)}" title="git fetch (cập nhật ↑↓)${i.fetched ? '; lần cuối ' + ago(i.fetched) + ' trước' : ''}">↻</button>` : ''}
      <div>${tags.join('')}</div>${last}</div>`;
  }).join('');
}

/** Link mở trong VS Code / Cursor (URL vscode-remote, trình duyệt bên Windows chuyển cho editor) + Explorer. */
function openLinks(path) {
  if (!git?.distro) return '';
  const scheme = git.editor === 'cursor' ? 'cursor' : 'vscode';
  const url = `${scheme}://vscode-remote/wsl+${encodeURIComponent(git.distro)}${encodeURI(path)}`;
  return `<span class="openlinks"><a href="${esc(url)}" title="Mở thư mục trong ${scheme === 'cursor' ? 'Cursor' : 'VS Code'} (WSL)">${scheme === 'cursor' ? 'Cursor' : 'VS Code'}</a>
    <button type="button" class="sm linkbtn" data-explorer="${esc(path)}" title="Mở trong File Explorer của Windows">Explorer</button></span>`;
}

/** Thẻ chứng chỉ HTTPS (mkcert): domain chưa được phủ, hạn dùng, Windows có tin CA không. */
function renderCerts() {
  const box = $('#c-certs');
  if (!certs) { box.hidden = true; return; }
  box.hidden = false;
  const c = certs;
  const trust = c.windows === true ? '<span class="tag ok">Windows tin CA</span>'
    : c.windows === false ? '<span class="tag bad">Windows chưa tin CA</span>' : '';
  const days = c.days != null ? `<span class="tag ${c.days < 30 ? 'bad' : c.days < 90 ? 'warn' : 'ok'}">còn ${c.days} ngày</span>` : '';
  box.innerHTML = `<div class="chart-head"><h2>Chứng chỉ HTTPS (mkcert)</h2>
      <div class="actions">${c.mkcert ? `<button type="button" class="sm" id="cert-regen">${c.uncovered.length ? 'Tạo lại, thêm ' + c.uncovered.length + ' domain' : 'Tạo lại chứng chỉ'}</button>` : '<span class="muted">chưa cài mkcert</span>'}</div></div>
    ${c.exists ? `<div>${days}${trust}<span class="muted small mono">${esc(c.path)}</span></div>
      <div class="chips">${c.sans.map((s) => `<span class="tag">${esc(s)}</span>`).join('')}</div>` : '<div class="err">Chưa có chứng chỉ ' + esc(c.path) + '</div>'}
    ${c.uncovered.length ? `<div class="err" style="margin-top:8px">Chưa được chứng chỉ phủ (trình duyệt sẽ báo không an toàn): ${c.uncovered.map(esc).join(', ')}</div>
      <div class="muted small">*.${'test'} chỉ phủ một cấp: a.test có, a.b.test không.</div>` : '<div class="muted small" style="margin-top:6px">Mọi domain đang dùng đều nằm trong chứng chỉ.</div>'}
    ${c.windows === false ? `<div class="muted small">Cài CA vào Windows: copy <span class="mono">${esc(c.caroot)}/rootCA.pem</span> sang Windows rồi chạy <span class="mono">certutil -addstore -user Root rootCA.pem</span>.</div>` : ''}`;
}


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
        <td><b>${esc(p.name)}</b>${p.group ? ` <span class="muted">· ${esc(p.group)}</span>` : ''}${openLinks(p.path)}<div class="muted mono small">${esc(p.path)}</div></td>
        <td>${p.type === 'mono'
          ? `<span class="tag warn">Nhiều phần</span><div class="muted small">${esc(p.label.replace(/^Nhiều phần: /, ''))}</div>`
          : `<span class="tag ${TYPE_CLS[p.type] || ''}">${esc(p.label)}</span>${p.version ? ` <span class="muted mono">${esc(p.version)}</span>` : ''}`}</td>
        <td>${doms.map((d) => {
          const s = stats[d.replace(/\.test$/, '')];
          return `<div><a href="https://${esc(d)}" target="_blank" rel="noopener">${esc(d)}</a> ${httpTag(s)}${hostsTag(d)}</div>`;
        }).join('') || '<span class="muted">chưa có</span>'}</td>
        <td>${p.dev.map((d) => `<div><a href="http://localhost:${d.port}" target="_blank" rel="noopener" title="${esc(d.cmd)}">:${d.port}</a></div>`).join('') || '<span class="muted">–</span>'}</td>
        <td>${gitCell(p)}</td>
        <td>${doms.length ? '' : `<button type="button" class="sm" data-mkdomain="${esc(p.path)}">Tạo domain</button>`}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="muted">không có dự án khớp</td></tr>'}
    </table></div>
    ${data.other.length ? `<h2 style="margin-top:16px">Domain khác (không thuộc thư mục dự án)</h2><div class="scroll"><table>
      <tr><th>Domain</th><th>Trỏ tới</th><th>File cấu hình</th></tr>
      ${data.other.map((o) => `<tr><td><a href="https://${esc(o.domain)}" target="_blank" rel="noopener">${esc(o.domain)}</a> ${httpTag(stats[o.domain.replace(/\.test$/, '')])}${hostsTag(o.domain)}</td>
        <td class="mono muted">${esc(o.proxy ? '→ ' + o.proxy : o.root || '–')}</td>
        <td><button type="button" class="tag" data-open="${esc(o.file.split('/')[0])}|${esc(o.file.split('/').slice(1).join('/'))}" data-goto-nginx>${esc(o.file)}</button></td></tr>`).join('')}</table></div>` : ''}`;
}

function hostsTag(d) {
  return hosts?.ok && hosts.missing.includes(d.toLowerCase())
    ? '<span class="tag bad" title="Chưa có trong file hosts của Windows: trình duyệt bên Windows không mở được">thiếu hosts</span>' : '';
}

/** Modal chọn domain (checkbox, nhóm theo file cấu hình/dự án) trước khi bật UAC thêm vào hosts. */
function hostsDialog() {
  const groups = new Map();
  for (const it of hosts.items) {
    if (!hosts.missing.includes(it.domain)) continue;
    if (!groups.has(it.file)) groups.set(it.file, []);
    groups.get(it.file).push(it.domain);
  }
  let d = $('#hosts-dlg');
  if (!d) { d = document.createElement('dialog'); d.id = 'hosts-dlg'; document.body.append(d); }
  d.innerHTML = `<form method="dialog" class="newform">
    <div class="head"><b>Thêm domain vào file hosts của Windows</b>
      <div class="actions"><button type="button" class="sm" data-hsel="all">Chọn tất cả</button><button type="button" class="sm" data-hsel="none">Bỏ chọn</button></div></div>
    <div class="muted small">Mỗi domain được thêm dạng <span class="mono">${esc('127.0.0.1 <domain>')}</span> vào <span class="mono">${esc(hosts.path)}</span>. Windows sẽ hỏi quyền Administrator (UAC).</div>
    <div class="hostpick">${[...groups].map(([file, ds], gi) => `<fieldset>
      <legend><label><input type="checkbox" data-hgroup="${gi}" checked> <span class="mono small">${esc(file || '(không rõ nguồn)')}</span></label></legend>
      ${ds.map((dm) => `<label class="hostrow"><input type="checkbox" name="d" value="${esc(dm)}" data-hg="${gi}" checked> ${esc(dm)}</label>`).join('')}
    </fieldset>`).join('')}</div>
    <div class="actions" style="justify-content:flex-end"><button value="cancel" formnovalidate>Hủy</button><button value="ok" class="primary" id="hosts-go"></button></div>
  </form>`;
  const form = d.querySelector('form');
  const boxes = () => [...form.querySelectorAll('input[name="d"]')];
  const sync = () => {
    const sel = boxes().filter((b) => b.checked).length;
    form.querySelectorAll('[data-hgroup]').forEach((g) => {
      const mine = boxes().filter((b) => b.dataset.hg === g.dataset.hgroup);
      const on = mine.filter((b) => b.checked).length;
      g.checked = on === mine.length; g.indeterminate = on > 0 && on < mine.length;
    });
    const go = $('#hosts-go');
    go.textContent = sel ? `Thêm ${sel} domain (UAC)` : 'Chưa chọn domain';
    go.disabled = !sel;
  };
  form.addEventListener('change', (e) => {
    const g = e.target.dataset.hgroup;
    if (g !== undefined) boxes().filter((b) => b.dataset.hg === g).forEach((b) => { b.checked = e.target.checked; });
    sync();
  });
  form.addEventListener('click', (e) => {
    const s = e.target.closest('[data-hsel]');
    if (s) { boxes().forEach((b) => { b.checked = s.dataset.hsel === 'all'; }); sync(); }
  });
  form.addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'ok') return;          // Hủy: để hộp thoại tự đóng
    e.preventDefault();                               // giữ hộp thoại mở trong lúc chờ Windows
    const domains = boxes().filter((b) => b.checked).map((b) => b.value);
    if (!domains.length) return;
    const r = await post('hosts-add', { domains });
    $('#hosts-msg').textContent = r.out || r.error || '';
    if (r.ok) { d.close(); setTimeout(loadProjects, 6000); }
    toastResult(r);
  });
  sync();
  d.showModal();
}

/** Thẻ kiểm tra file hosts của Windows: liệt kê domain thiếu + lệnh PowerShell để thêm. */
function renderHosts() {
  const box = $('#c-hosts');
  if (!hosts) { box.hidden = true; return; }
  box.hidden = false;
  if (!hosts.ok) { box.innerHTML = `<h2>File hosts của Windows</h2><div class="err">${esc(hosts.error)}</div>`; return; }
  if (!hosts.missing.length) {
    box.innerHTML = `<div class="okline"><span class="tag ok">✓ hosts</span> Cả ${hosts.items.length} domain đã có trong <span class="mono">${esc(hosts.path)}</span>.</div>`;
    return;
  }
  const bad = hosts.items.filter((i) => i.ip && !i.ok);
  box.innerHTML = `<h2>File hosts của Windows: thiếu ${hosts.missing.length} domain</h2>
    <div class="chips" style="margin:0 0 8px">${hosts.missing.map((d) => `<span class="tag bad">${esc(d)}</span>`).join('')}</div>
    ${bad.length ? `<div class="muted small">Trỏ sai IP: ${bad.map((i) => `${esc(i.domain)} → ${esc(i.ip)}`).join(', ')}</div>` : ''}
    <div class="muted small">Chạy lệnh sau trong PowerShell <b>Run as Administrator</b>, hoặc bấm "Thêm (UAC)" để Windows hỏi quyền:</div>
    <div class="copy"><code id="hosts-ps">${esc(hosts.ps)}</code>
      <button type="button" class="sm" id="hosts-copy">Sao chép</button>
      ${hosts.canElevate ? '<button type="button" class="sm primary" id="hosts-add">Thêm (UAC)</button>' : ''}</div>
    <div class="muted small" id="hosts-msg"></div>`;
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
    const [d, s, h] = await Promise.all([get('projects'), get('sitestats').catch(() => null), get('hosts').catch(() => null)]);
    data = d;
    hosts = h;
    document.dispatchEvent(new CustomEvent('dp-groups', { detail: d.groups || [] }));
    stats = {};
    (s?.items || []).forEach((i) => { stats[i.name] = i; });
  } catch (e) { $('#c-projects').innerHTML = `<h2>Dự án</h2><div class="err">${esc(e.message)}</div>`; return; }
  render();
  renderHosts();
  // phần chậm hơn (git status, powershell kiểm tra CA): tải sau, vẽ lại khi xong
  get('git').then((g) => { git = g; render(); }).catch(() => {});
  get('certs', '&win=1').then((c) => { certs = c; renderCerts(); }).catch(() => {});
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
    if (e.target.id === 'hosts-copy') {
      navigator.clipboard.writeText($('#hosts-ps').textContent).then(() => toast('Đã sao chép lệnh PowerShell'), () => toast('Trình duyệt chặn clipboard: bôi đen lệnh rồi Ctrl+C', 'bad'));
    }
    if (e.target.id === 'hosts-add') hostsDialog();
    const gf = e.target.closest('[data-gitfetch]');
    if (gf) post('git-fetch', { path: gf.dataset.gitfetch }).then((r) => {
      if (r.job) document.dispatchEvent(new CustomEvent('dp-job', { detail: { id: r.job, title: 'git fetch' } }));
      else toastResult(r);
    });
    const ex = e.target.closest('[data-explorer]');
    if (ex) post('open-explorer', { path: ex.dataset.explorer }).then(toastResult);
    if (e.target.id === 'cert-regen') {
      const extra = certs.uncovered;
      if (confirm('Tạo lại chứng chỉ bằng mkcert (cùng CA, giữ bản cũ .bak) rồi reload nginx?' + (extra.length ? '\nThêm: ' + extra.join(', ') : ''))) {
        post('cert-regen', { extra }).then((r) => {
          if (r.job) document.dispatchEvent(new CustomEvent('dp-job', { detail: { id: r.job, title: 'Tạo lại chứng chỉ' } }));
          else document.dispatchEvent(new CustomEvent('dp-result', { detail: { title: 'Chứng chỉ', r } }));
        });
      }
    }
    if (e.target.closest('[data-goto-nginx]')) document.querySelector('#nav a[data-tab="nginx"]').click();
  });
}

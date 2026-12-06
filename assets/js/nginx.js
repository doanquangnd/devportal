/* Dev Portal: tab Nginx — danh sách file cấu hình, xem/sửa, kiểm tra (nginx -t), bật/tắt, xóa, sao lưu. */
import { $, esc, fmtBytes, get, post, toast, toastResult, winToLinux } from './core.js';

let files = [];
let meta = { ctl: false, validator: false };
let cur = null;          // { dir, name, content, mtime, isNew, managed }
let dirty = false;

const when = (ts) => new Date(ts * 1000).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });

/* ---------- mẫu cấu hình ---------- */
function certLines() {
  return `    ssl_certificate     ${window.DP_HOME}/.certs/${window.DP_CERT}.pem;
    ssl_certificate_key ${window.DP_HOME}/.certs/${window.DP_CERT}-key.pem;`;
}
export const TEMPLATES = {
  php: { label: 'PHP (Laravel, WordPress, PHP thuần)', make: (d, root) => `server {
    listen 80;
    listen 443 ssl;
    server_name ${d};
${certLines()}

    root ${root};
    index index.php index.html;
    client_max_body_size 100M;

    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }

    location ~ \\.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:/run/php/php-fpm.sock;
        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;
    }

    location ~ /\\.(?!well-known) { deny all; }
}
` },
  static: { label: 'Web tĩnh / SPA đã build (Vue, React…)', make: (d, root) => `server {
    listen 80;
    listen 443 ssl;
    server_name ${d};
${certLines()}

    root ${root};
    index index.html;

    # SPA: mọi đường dẫn lạ trả về index.html
    location / {
        try_files $uri $uri/ /index.html;
    }

    location ~* \\.(?:js|css|png|jpe?g|gif|svg|ico|woff2?)$ {
        expires 7d;
        access_log off;
    }
}
` },
  proxy: { label: 'Reverse proxy tới dev server (Vite, Next, Node…)', make: (d, _root, port) => `server {
    listen 80;
    listen 443 ssl;
    server_name ${d};
${certLines()}

    location / {
        proxy_pass http://127.0.0.1:${port || 5173};
        proxy_http_version 1.1;
        # WebSocket cho hot reload (HMR)
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
    }
}
` },
  empty: { label: 'Trống', make: () => '# Cấu hình nginx\n' },
};

/* ---------- danh sách ---------- */
function renderList() {
  const box = $('#ngx-list');
  const groups = { 'conf.d': '/etc/nginx/conf.d', 'sites-available': '/etc/nginx/sites-available' };
  box.innerHTML = Object.entries(groups).map(([dir, label]) => `
    <div class="ngx-group"><div class="muted mono">${label}</div>
    ${files.filter((f) => f.dir === dir).map((f) => {
      const names = [...new Set(f.servers.flatMap((s) => s.names))];
      const on = cur && cur.dir === f.dir && cur.name === f.name;
      return `<button type="button" class="ngx-item${on ? ' on' : ''}" data-open="${esc(f.dir)}|${esc(f.name)}">
        <span class="ngx-name"><span class="dot ${f.enabled ? 'ok' : ''}"></span>${esc(f.name)}</span>
        <span class="muted">${names.length ? esc(names.join(' ')) : f.managed ? 'do Dev Portal quản lý' : 'không có server'}</span>
      </button>`;
    }).join('') || '<div class="muted">trống</div>'}</div>`).join('');
}

/* ---------- trình sửa ---------- */
function renderEditor() {
  const box = $('#ngx-editor');
  if (!cur) { box.innerHTML = '<div class="muted">Chọn một file bên trái, hoặc tạo file mới.</div>'; return; }
  const f = files.find((x) => x.dir === cur.dir && x.name === cur.name);
  const ro = cur.managed || !meta.ctl || !meta.validator;
  const dis = ro ? ' disabled' : '';
  const srv = (f?.servers || []).map((s) => `<tr><td class="mono">${esc(s.names.join(' ') || '–')}</td>
      <td class="mono">${esc(s.listen.join(', '))}</td>
      <td class="mono">${esc(s.proxy ? '→ ' + s.proxy : s.root || '–')}</td>
      <td class="mono muted">${esc(s.php || '')}</td></tr>`).join('');
  box.innerHTML = `
    <div class="ngx-head">
      <div><b class="mono">/etc/nginx/${esc(cur.dir)}/${esc(cur.name)}</b>
        ${cur.isNew ? '<span class="tag acc">mới</span>' : f ? `<span class="tag ${f.enabled ? 'ok' : ''}">${f.enabled ? '✓ đang bật' : 'đang tắt'}</span>
          <span class="muted">${fmtBytes(f.size)} · sửa ${when(f.mtime)}</span>` : ''}
        ${cur.managed ? '<span class="tag warn">▲ chỉ xem</span>' : ''}</div>
      <div class="actions">
        ${!cur.isNew && !cur.managed ? `<button type="button" class="sm" data-ngx="toggle"${dis}>${f?.enabled ? 'Tắt' : 'Bật'}</button>
          <button type="button" class="sm" data-ngx="backups"${dis}>Bản sao lưu</button>
          <button type="button" class="sm danger" data-ngx="delete"${dis}>Xóa</button>` : ''}
      </div>
    </div>
    ${srv ? `<div class="scroll"><table class="ngx-srv"><tr><th>server_name</th><th>listen</th><th>root / proxy</th><th>PHP</th></tr>${srv}</table></div>` : ''}
    <div class="code-edit"><pre class="gutter" aria-hidden="true"></pre><textarea id="ngx-text" spellcheck="false" autocapitalize="off" autocomplete="off"${ro ? ' readonly' : ''}></textarea></div>
    <div class="savebar inline"><span id="ngx-msg" class="muted">${ro && !cur.managed ? 'Chưa cài devctl/validator mới: chạy <span class="mono">sudo bash install.sh</span>' : ''}</span>
      ${ro ? '' : `<button type="button" data-ngx="revert">Hủy thay đổi</button>
      <button type="button" data-ngx="check">Kiểm tra (nginx -t)</button>
      <button type="button" class="primary" data-ngx="save">Lưu và reload</button>`}</div>
    <pre class="log" id="ngx-out" hidden></pre>`;
  const ta = $('#ngx-text');
  ta.value = cur.content;
  gutter();
  ta.addEventListener('input', () => { dirty = ta.value !== cur.content; gutter(); });
  ta.addEventListener('scroll', () => { $('.code-edit .gutter').scrollTop = ta.scrollTop; });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !ta.readOnly) {
      e.preventDefault();
      const s = ta.selectionStart;
      ta.setRangeText('    ', s, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    } else if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault(); action('save');
    }
  });
}
function gutter() {
  const n = $('#ngx-text').value.split('\n').length;
  $('.code-edit .gutter').textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n');
}
/** Đổi đường dẫn Windows trong các directive chứa đường dẫn (root, alias, ssl_certificate…) sang Linux. */
function fixWinPaths(text) {
  let n = 0;
  const t = text.replace(/^(\s*(?:root|alias|ssl_certificate|ssl_certificate_key|include|access_log|error_log)\s+)("[^"]+"|'[^']+'|[^\s;]+)/gm, (all, pre, val) => {
    const conv = winToLinux(val);
    if (conv === val.replace(/^["']|["']$/g, '')) return all;
    n++;
    return pre + (/\s/.test(conv) ? `"${conv}"` : conv);
  });
  return [t, n];
}

function out(r, title) {
  const o = $('#ngx-out');
  o.hidden = false;
  o.textContent = (title ? title + '\n' : '') + (r.out ?? r.error ?? '');
  const m = $('#ngx-msg');
  m.className = r.ok ? 'ok-text' : 'err';
  m.textContent = r.ok ? '✓ thành công' : '✘ thất bại, xem chi tiết bên dưới';
  toastResult(r);
  if (!r.ok) o.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function open(dir, name) {
  if (dirty && !confirm('Bỏ các thay đổi chưa lưu?')) return;
  const r = await get('nginx-file', `&dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}`);
  if (!r.ok) { toast(r.error || 'Không mở được file', 'bad'); return; }
  const f = files.find((x) => x.dir === dir && x.name === name);
  cur = { dir, name, content: r.content, mtime: r.mtime, isNew: false, managed: !!f?.managed };
  dirty = false;
  renderList(); renderEditor();
}

/** Mở trình sửa với file mới (có thể gọi từ tab Dự án). */
export function newFile(name, content) {
  if (dirty && !confirm('Bỏ các thay đổi chưa lưu?')) return;
  cur = { dir: 'conf.d', name, content, mtime: null, isNew: true, managed: false };
  dirty = true;
  document.querySelector('#nav a[data-tab="nginx"]').click();
  renderList(); renderEditor();
}

async function action(kind) {
  if (!cur) return;
  const base = { dir: cur.dir, name: cur.name };
  if (kind === 'revert') {
    if (cur.isNew) { cur = null; dirty = false; renderList(); renderEditor(); return; }
    $('#ngx-text').value = cur.content; dirty = false; gutter(); toast('Đã hủy thay đổi', 'info'); return;
  }
  if (kind === 'check' || kind === 'save') {
    const [content, nfix] = fixWinPaths($('#ngx-text').value);
    if (nfix) {
      $('#ngx-text').value = content; gutter();
      toast(`Đã chuyển ${nfix} đường dẫn Windows sang Linux`, 'info');
    }
    if (kind === 'save' && !confirm(`Lưu /etc/nginx/${cur.dir}/${cur.name} và reload nginx?\n(Nếu nginx -t lỗi, file cũ được giữ nguyên.)`)) return;
    $('#ngx-msg').className = 'muted'; $('#ngx-msg').textContent = kind === 'save' ? 'đang lưu, nginx -t, reload…' : 'đang chạy nginx -t…';
    const r = await post(kind === 'save' ? 'nginx-save' : 'nginx-check', { ...base, content, mtime: cur.mtime });
    if (r.ok && kind === 'save') {
      dirty = false; await load(); await open(cur.dir, cur.name);
      if (r.certJob) document.dispatchEvent(new CustomEvent('dp-job', { detail: { id: r.certJob, title: 'Thêm domain vào chứng chỉ HTTPS' } }));
    }
    out(r);
    return;
  }
  if (kind === 'toggle' || kind === 'delete') {
    if (kind === 'delete' && !confirm(`Xóa ${cur.name}? File được chuyển vào /var/lib/devportal/nginx-trash.`)) return;
    const r = await post('nginx-' + kind, base);
    if (kind === 'delete' && r.ok) { cur = null; dirty = false; await load(); renderEditor(); toastResult(r); return; }
    await load();
    if (r.ok && kind === 'toggle') {
      const nn = cur.dir === 'conf.d' ? (cur.name.endsWith('.disabled') ? cur.name.slice(0, -9) : cur.name + '.disabled') : cur.name;
      await open(cur.dir, nn);
    }
    out(r);
    return;
  }
  if (kind === 'backups') {
    const r = await get('nginx-backups', `&dir=${encodeURIComponent(cur.dir)}&name=${encodeURIComponent(cur.name)}`);
    if (!r.ok) { out({ ok: false, error: r.error }); return; }
    if (!r.items.length) { toast('Chưa có bản sao lưu nào (mỗi lần lưu sẽ giữ bản cũ, tối đa 20 bản).', 'info'); return; }
    const list = r.items.map((b, i) => `${i + 1}. ${b.file} (${fmtBytes(b.size)})`).join('\n');
    const pick = prompt(`Khôi phục bản sao lưu nào? Nhập số:\n${list}`);
    const b = r.items[Number(pick) - 1];
    if (!b) return;
    const rr = await post('nginx-restore', { ...base, backup: b.file });
    await load(); await open(cur.dir, cur.name); out(rr);
  }
}

/* ---------- tạo file mới ---------- */
function newDialog() {
  const tpl = Object.entries(TEMPLATES).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('');
  const d = $('#ngx-new');
  d.innerHTML = `<form method="dialog" class="newform">
    <div class="head"><b>Tạo file cấu hình nginx</b></div>
    <label class="fld"><span>Mẫu</span><select name="tpl">${tpl}</select></label>
    <label class="fld"><span>Domain</span><input type="text" name="domain" placeholder="ten-site.${window.DP_TLD}" required pattern="[a-z0-9][a-z0-9.\\-]{0,62}"></label>
    <label class="fld wide"><span>Thư mục root (PHP / web tĩnh)</span><input type="text" name="root" data-path placeholder="${esc(window.DP_HOME)}/workspace/projects/…/public  (dán được C:\\… hoặc \\\\wsl.localhost\\…)"></label>
    <label class="fld"><span>Cổng dev server (reverse proxy)</span><input type="number" name="port" value="5173" min="1" max="65535"></label>
    <div class="actions" style="justify-content:flex-end"><button value="cancel" formnovalidate>Hủy</button><button value="ok" class="primary">Tạo (chưa lưu)</button></div>
  </form>`;
  d.showModal();
  d.addEventListener('close', () => {
    if (d.returnValue !== 'ok') return;
    const f = new FormData(d.querySelector('form'));
    const dom = String(f.get('domain')).trim().toLowerCase();
    const name = dom.replace(/[^A-Za-z0-9._-]/g, '-') + '.conf';
    if (files.some((x) => x.dir === 'conf.d' && (x.name === name || x.name === name + '.disabled'))) {
      toast(`conf.d/${name} đã tồn tại: mở file đó để sửa`, 'bad');
      return;
    }
    newFile(name, TEMPLATES[f.get('tpl')].make(dom, winToLinux(String(f.get('root'))) || '/var/www/html', f.get('port')));
    toast(`Đã tạo bản nháp ${name}: kiểm tra rồi bấm "Lưu và reload"`, 'info', 6000);
  }, { once: true });
}

async function load() {
  try {
    const r = await get('nginx');
    files = r.files; meta = r;
  } catch (e) { $('#ngx-list').innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  renderList();
  const w = $('#ngx-warn');
  w.hidden = meta.ctl && meta.validator;
  w.innerHTML = 'Đang ở chế độ chỉ xem: cần cài bản devctl mới và bộ kiểm tra cấu hình. Chạy trong WSL: <span class="mono">sudo bash install.sh</span>';
}

export function initNginx() {
  document.querySelector('#nav a[data-tab="nginx"]').addEventListener('click', () => { if (!files.length) load(); });
  if ((location.hash || '').slice(1) === 'nginx') load();
  $('#ngx-newbtn').addEventListener('click', newDialog);
  $('#ngx-reload').addEventListener('click', load);
  document.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]');
    if (o) { const [d, n] = o.dataset.open.split('|'); open(d, n); return; }
    const a = e.target.closest('[data-ngx]');
    if (a) action(a.dataset.ngx);
  });
  window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
}

<?php
declare(strict_types=1);

/* VPS Portal: push-to-deploy bằng GitHub Actions.
 * - Key ed25519 sinh ở máy này: public key gửi lên VPS (ci-key <app> on), private key chỉ đi vào GitHub secret
 *   rồi bị xóa khỏi máy (không lưu ở đâu khác).
 * - Trên VPS key đó bị khóa bằng command=: chỉ chạy được `vpsctl ci <app> buildenv|deploy <sha>`.
 * - Workflow sinh từ khai báo app + lockfile/.nvmrc tìm thấy trong repo. */

defined('VPSPORTAL') || exit;

const CI_SECRETS = ['VPS_HOST', 'VPS_PORT', 'VPS_SSH_KEY', 'VPS_KNOWN_HOSTS'];

/** owner/repo của repo GitHub (null nếu không phải GitHub). */
function ciRepoSlug(?string $repo): ?string
{
    return $repo && preg_match('~^(?:git@github\.com:|https://github\.com/)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?$~', $repo, $m) ? $m[1] : null;
}

/** Dòng known_hosts của server (để GitHub Actions kiểm tra host key, không tin mù). */
function ciKnownHosts(array $srv): ?string
{
    $kh = dataDir() . '/known_hosts';
    $name = (int) $srv['port'] === 22 ? $srv['host'] : '[' . $srv['host'] . ']:' . (int) $srv['port'];
    [$code, $out] = runArgv(['ssh-keygen', '-F', $name, '-f', $kh], 5);
    $lines = array_values(array_filter(explode("\n", $out), static fn ($l) => $l !== '' && $l[0] !== '#'));
    return $code === 0 && $lines ? implode("\n", $lines) : null;
}

function ciWorkflow(array $spec, array $scan): string
{
    $app = $spec['name'];
    $b = $spec['build'] ?? null;
    $y = [];
    $y[] = "# Sinh bởi VPS Portal: push lên {$spec['branch']} → " . ($b ? 'build frontend → ' : '') . "deploy app $app lên VPS.";
    $y[] = '# Secrets của repo: VPS_HOST (user@host), VPS_PORT, VPS_SSH_KEY, VPS_KNOWN_HOSTS.';
    $y[] = '# Key chỉ chạy được "buildenv" và "deploy <sha>" cho đúng app này. Health không đạt → VPS giữ bản cũ + báo Telegram.';
    $y[] = "name: Deploy $app";
    $y[] = 'on:';
    $y[] = '  push:';
    $y[] = "    branches: [{$spec['branch']}]";
    $y[] = '  workflow_dispatch:';
    $y[] = 'concurrency:';
    $y[] = "  group: vpsportal-$app";
    $y[] = '  cancel-in-progress: false';
    $y[] = 'permissions:';
    $y[] = '  contents: read';
    $y[] = 'jobs:';
    $y[] = '  deploy:';
    $y[] = '    runs-on: ubuntu-latest';
    $y[] = '    timeout-minutes: 45';
    $y[] = '    steps:';
    $y[] = '      - uses: actions/checkout@v4';
    $y[] = '      - name: SSH tới VPS';
    $y[] = '        env:';
    $y[] = '          KEY: ${{ secrets.VPS_SSH_KEY }}';
    $y[] = '          KH: ${{ secrets.VPS_KNOWN_HOSTS }}';
    $y[] = '          VPS_HOST: ${{ secrets.VPS_HOST }}';
    $y[] = '          VPS_PORT: ${{ secrets.VPS_PORT }}';
    $y[] = '        run: |';
    $y[] = '          install -m 700 -d ~/.ssh';
    $y[] = '          printf \'%s\n\' "$KEY" > ~/.ssh/vps && chmod 600 ~/.ssh/vps';
    $y[] = '          printf \'%s\n\' "$KH" > ~/.ssh/known_hosts';
    $y[] = '          printf \'Host vps\n  HostName %s\n  User %s\n  Port %s\n  IdentityFile ~/.ssh/vps\n  IdentitiesOnly yes\n  BatchMode yes\n  StrictHostKeyChecking yes\n  ServerAliveInterval 30\n\' "${VPS_HOST#*@}" "${VPS_HOST%@*}" "$VPS_PORT" > ~/.ssh/config';
    if ($b) {
        $dir = trim($b['dir'], '/') ?: '.';
        $out = trim($b['out'], '/');
        $y[] = '      - uses: actions/setup-node@v4';
        $y[] = '        with:';
        $y[] = $scan['nvmrc'] ?? null ? "          node-version-file: {$scan['nvmrc']}" : '          node-version: 22';
        $install = ['pnpm' => 'pnpm install --frozen-lockfile', 'npm' => 'npm ci', 'yarn' => 'yarn install --frozen-lockfile'][$scan['lock'] ?? ''] ?? 'npm install';
        if (in_array($scan['lock'] ?? '', ['pnpm', 'yarn'], true)) {
            $y[] = "      - name: Bật {$scan['lock']}";
            $y[] = '        env:';
            $y[] = '          COREPACK_ENABLE_DOWNLOAD_PROMPT: 0';
            $y[] = "        run: corepack enable 2>/dev/null || npm install -g {$scan['lock']}";
        }
        if (!empty($b['env_files'])) {
            $y[] = '      - name: File env để build (lấy từ VPS, chỉ biến công khai)';
            $y[] = '        run: ssh vps buildenv | tar -xzf -';
        }
        $y[] = '      - name: Cài gói';
        $y[] = "        working-directory: $dir";
        $y[] = "        run: $install";
        $y[] = '      - name: Build';
        $y[] = "        working-directory: $dir";
        $y[] = "        run: {$b['cmd']}";
        $y[] = '      - name: Deploy (VPS chuẩn bị release, gắn bản build, kiểm tra health rồi mới chuyển)';
        $y[] = '        run: |';
        $y[] = "          test -f $out/index.html";
        $y[] = "          tar -C $out -czf - . | ssh vps deploy \"\$GITHUB_SHA\"";
    } else {
        $y[] = '      - name: Deploy (VPS chuẩn bị release, kiểm tra health rồi mới chuyển)';
        $y[] = '        run: ssh vps deploy "$GITHUB_SHA" < /dev/null';
    }
    return implode("\n", $y) . "\n";
}

/** Đặt một secret của repo bằng gh (đã đăng nhập ở máy này). Trả null nếu ổn. */
function ciGhSecret(string $slug, string $name, string $value): ?string
{
    [$code, , $err] = runArgv(['gh', 'secret', 'set', $name, '--repo', $slug], 30, $value);
    return $code === 0 ? null : (trim($err) ?: "gh lỗi $code");
}

/** Bật push-to-deploy: sinh key, gửi public key lên VPS, đặt secrets (gh) hoặc trả về để chép tay. */
function ciEnable(array $srv, string $app, bool $useGh): array
{
    $g = vpsctl($srv, ['app-get', $app], 30);
    if (!$g['ok']) {
        return ['ok' => false, 'error' => $g['error'] ?? 'lỗi'];
    }
    $spec = $g['spec'];
    $slug = ciRepoSlug($spec['repo'] ?? null);
    if ($useGh && !$slug) {
        return ['ok' => false, 'error' => 'repo không phải GitHub: chọn cách chép tay'];
    }
    $kh = ciKnownHosts($srv);
    if ($kh === null) {
        return ['ok' => false, 'error' => 'chưa có host key của server trong known_hosts (bấm Kiểm tra kết nối trước)'];
    }
    $dir = dataDir('ci-tmp');
    @chmod($dir, 0700);
    $kf = "$dir/" . bin2hex(random_bytes(6));
    try {
        [$code, , $err] = runArgv(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', "vpsportal-ci:$app", '-f', $kf], 10);
        if ($code !== 0) {
            return ['ok' => false, 'error' => 'ssh-keygen lỗi: ' . trim($err)];
        }
        $r = vpsctl($srv, ['ci-key', $app, 'on'], 30, (string) file_get_contents("$kf.pub"));
        if (!$r['ok']) {
            return ['ok' => false, 'error' => $r['error'] ?? 'lỗi'];
        }
        $secrets = [
            'VPS_HOST' => ($r['user'] ?? $srv['user']) . '@' . $srv['host'],
            'VPS_PORT' => (string) (int) $srv['port'],
            'VPS_SSH_KEY' => (string) file_get_contents($kf),
            'VPS_KNOWN_HOSTS' => $kh,
        ];
        $res = ['ok' => true, 'fingerprint' => $r['fingerprint'], 'repo' => $slug, 'workflow' => ciWorkflow($spec, $r['scan'] ?? []),
                'path' => '.github/workflows/vpsportal-' . $app . '.yml'];
        if ($useGh) {
            $errs = [];
            foreach ($secrets as $k => $v) {
                if (($e = ciGhSecret($slug, $k, $v)) !== null) {
                    $errs[] = "$k: $e";
                }
            }
            $res['gh'] = $errs ? ['ok' => false, 'errors' => $errs] : ['ok' => true];
            if ($errs) {   // gh lỗi: trả secrets để chép tay, không để mất key vừa gắn lên VPS
                $res['secrets'] = $secrets;
            }
        } else {
            $res['secrets'] = $secrets;
        }
        return $res;
    } finally {
        @unlink($kf);
        @unlink("$kf.pub");
    }
}

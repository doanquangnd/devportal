#!/usr/bin/perl
# Dev Portal: kiểm tra nội dung file cấu hình nginx trước khi devctl (root) ghi vào /etc/nginx.
# Đọc stdin, in lý do và thoát mã 1 nếu bị từ chối; thoát 0 nếu chấp nhận.
#
# Lý do: tiến trình master của nginx chạy bằng root và tự mở file log, thư mục tạm, cache,
# module... theo đường dẫn trong cấu hình. Sửa cấu hình tự do = có quyền ghi file như root.
# File này chặn các directive có thể dẫn tới điều đó; phần còn lại vẫn được nginx -t kiểm tra.
# Cài bởi install.sh vào /usr/local/lib/devportal/ (thuộc root).
use strict;
use warnings;

local $/;
my $src = <STDIN> // '';
my @err;

length($src) <= 65536 or fail('file quá lớn (tối đa 64 KB)');
$src !~ /\0/ or fail('nội dung có ký tự NUL');

# Bỏ chú thích (# tới cuối dòng) nhưng giữ chuỗi trong nháy
my $code = '';
{
    my $i = 0;
    my $n = length $src;
    while ($i < $n) {
        my $c = substr($src, $i, 1);
        if ($c eq '#') {
            $i++ while $i < $n && substr($src, $i, 1) ne "\n";
            next;
        }
        if ($c eq '"' || $c eq "'") {
            my $q = $c;
            my $j = $i + 1;
            $j++ while $j < $n && (substr($src, $j, 1) ne $q || substr($src, $j - 1, 1) eq '\\');
            $code .= substr($src, $i, $j - $i + 1);
            $i = $j + 1;
            next;
        }
        $code .= $c;
        $i++;
    }
}

# Tách thành câu lệnh theo ; { }  — mỗi câu: tên directive + tham số
my @stmts;
{
    my $buf = '';
    my $ln = 1;
    my $start = 1;
    for my $ch (split //, $code) {
        $ln++ if $ch eq "\n";
        if ($ch eq ';' || $ch eq '{' || $ch eq '}') {
            (my $t = $buf) =~ s/^\s+|\s+$//g;
            push @stmts, [$t, $start] if $t ne '';
            $buf = '';
            $start = $ln;
            next;
        }
        $start = $ln if $buf =~ /^\s*$/;
        $buf .= $ch;
    }
    (my $t = $buf) =~ s/^\s+|\s+$//g;
    push @stmts, [$t, $start] if $t ne '';
}

my $deny_names = qr/^(?:load_module|user|pid|env|daemon|master_process|working_directory|lock_file|ssl_engine
                    |worker_rlimit_core|google_perftools_profiles|thread_pool|debug_points|pcre_jit)$/x;
my $deny_prefix = qr/^(?:perl|lua|js|njs|content_by_lua|access_by_lua|rewrite_by_lua|init_by_lua|set_by_lua)/;

for my $s (@stmts) {
    my ($t, $ln) = @$s;
    my @w = map { (my $x = $_) =~ s/^["']|["']$//g; $x } ($t =~ /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S+)/g);
    next unless @w;
    my $d = lc $w[0];
    next if $d =~ /^~/ || $d eq 'location' || $d eq 'if';   # điều kiện, không phải directive nguy hiểm

    if ($d =~ $deny_names) {
        push @err, "dòng $ln: không cho phép '$d' (chỉ dùng được trong nginx.conf)";
    } elsif ($d =~ $deny_prefix) {
        push @err, "dòng $ln: không cho phép module script '$d'";
    } elsif ($d =~ /_(?:temp_path|cache_path)$/) {
        push @err, "dòng $ln: không cho phép '$d' (nginx tạo thư mục bằng root)";
    } elsif ($d eq 'access_log' || $d eq 'error_log') {
        my $p = $w[1] // '';
        unless ($p eq 'off' || $p eq 'stderr' || $p =~ /^syslog:/ || $p =~ m{^/var/log/nginx/[A-Za-z0-9._-]+$}) {
            push @err, "dòng $ln: $d chỉ được ghi vào /var/log/nginx/<tên file> (đang là '$p')";
        }
    } elsif ($d eq 'include') {
        my $p = $w[1] // '';
        if ($p =~ /\.\./ || ($p =~ m{^/} && $p !~ m{^/etc/nginx/})) {
            push @err, "dòng $ln: include chỉ được trỏ vào /etc/nginx/ (đang là '$p')";
        }
    }
}

# Cân ngoặc
my $depth = 0;
for my $ch (split //, $code) {
    $depth++ if $ch eq '{';
    $depth-- if $ch eq '}';
    if ($depth < 0) { push @err, 'thừa dấu }'; last; }
}
push @err, 'thiếu dấu }' if $depth > 0;

if (@err) {
    print "Bị từ chối:\n", map { "  - $_\n" } @err;
    exit 1;
}
exit 0;

sub fail { print "Bị từ chối: $_[0]\n"; exit 1; }

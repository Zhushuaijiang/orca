#!/usr/bin/env python3
"""End-to-end tests for cross-platform standalone installer `install-his-mcp.{sh,ps1}`."""
import ast
import hashlib
import http.server
import importlib.util
import io
import json
import os
import platform
import re
import socket
import socketserver
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import unittest
from unittest import mock
import zipfile

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(TESTS_DIR)
DFHIS_ROOT = os.path.dirname(SKILL_DIR)
SCRIPTS_DIR = os.path.join(SKILL_DIR, 'scripts')
SH_SCRIPT = os.path.join(SCRIPTS_DIR, 'install-his-mcp.sh')
PS_SCRIPT = os.path.join(SCRIPTS_DIR, 'install-his-mcp.ps1')
GUARD_SCRIPT = os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py')
DEPLOY_DOC = os.path.join(SKILL_DIR, 'references', 'team-standalone-deploy.md')
PSCHECK_SCRIPT = os.path.join(DFHIS_ROOT, 'todesk-remote-terminal', 'scripts', 'pscheck.py')
SKIP_NAMES = {'__pycache__', '.DS_Store', '.bundle-manifest.json', '.keepers.local.md'}


def _build_real_pack(out_dir, tamper_sha=False, drop_manifest_file_from_zip=None, extra_zip_entries=None, add_symlink_entry=False):
    """Package real `desktop-computer-use`, `todesk-remote-terminal` & `his-plugin-dev` skills into zip + manifest."""
    zip_path = os.path.join(out_dir, 'dfhis-skill-pack.zip')
    manifest_path = os.path.join(out_dir, 'dfhis-skill-pack.json')
    manifest_files = []

    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for skill_name in ('desktop-computer-use', 'todesk-remote-terminal', 'his-plugin-dev'):
            skill_root = os.path.join(DFHIS_ROOT, skill_name)
            for root, dirs, files in os.walk(skill_root):
                dirs[:] = sorted(d for d in dirs if d not in SKIP_NAMES)
                for fname in sorted(files):
                    if fname in SKIP_NAMES or fname.endswith('.pyc'):
                        continue
                    full_path = os.path.join(root, fname)
                    rel_in_skill = os.path.relpath(full_path, skill_root).replace(os.sep, '/')
                    arc_name = f'{skill_name}/{rel_in_skill}'
                    with open(full_path, 'rb') as f:
                        raw = f.read()
                    sha = hashlib.sha256(raw).hexdigest()
                    if tamper_sha and arc_name == 'desktop-computer-use/scripts/register_mcp.py':
                        sha = '0' * 64
                    manifest_files.append({'path': arc_name, 'sha256': sha})
                    if drop_manifest_file_from_zip and arc_name == drop_manifest_file_from_zip:
                        continue
                    zf.writestr(arc_name, raw)

        if extra_zip_entries:
            for arc_name, raw in extra_zip_entries:
                zf.writestr(arc_name, raw)

        if add_symlink_entry:
            zi = zipfile.ZipInfo('desktop-computer-use/evil_link')
            zi.create_system = 3
            zi.external_attr = (stat.S_IFLNK | 0o777) << 16
            zf.writestr(zi, '/etc/passwd')

    with open(zip_path, 'rb') as f:
        zip_sha = hashlib.sha256(f.read()).hexdigest()

    manifest = {
        'schemaVersion': 1,
        'skillPackId': 'dfhis',
        'version': '2026-12-06T00:00:00Z-test',
        'zipSha256': zip_sha,
        'files': manifest_files,
    }
    with open(manifest_path, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    return zip_path, manifest_path


class _PackHTTPServer:
    """Thread-backed local HTTP server supporting both Range 206 and Range-ignoring 200 modes."""

    def __init__(self, file_map, support_range=True):
        self.file_map = dict(file_map)
        self.support_range = support_range
        self.requests_seen = []

        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                return

            def do_GET(self):
                path = self.path.split('?', 1)[0]
                outer.requests_seen.append((path, self.headers.get('Range')))
                if path not in outer.file_map:
                    self.send_response(404)
                    self.end_headers()
                    return
                with open(outer.file_map[path], 'rb') as f:
                    data = f.read()
                rng = self.headers.get('Range')
                if outer.support_range and rng and rng.startswith('bytes='):
                    spec = rng[len('bytes='):].split(',', 1)[0]
                    start_s, end_s = spec.split('-', 1)
                    start = int(start_s) if start_s else 0
                    end = int(end_s) if end_s else len(data) - 1
                    end = min(end, len(data) - 1)
                    chunk = data[start:end + 1]
                    self.send_response(206)
                    self.send_header('Content-Type', 'application/octet-stream')
                    self.send_header('Content-Range', f'bytes {start}-{end}/{len(data)}')
                    self.send_header('Content-Length', str(len(chunk)))
                    self.end_headers()
                    self.wfile.write(chunk)
                else:
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/octet-stream')
                    self.send_header('Content-Length', str(len(data)))
                    self.end_headers()
                    try:
                        self.wfile.write(data)
                    except (BrokenPipeError, ConnectionResetError):
                        pass

        class ThreadedServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
            daemon_threads = True
            allow_reuse_address = True

        self._srv = ThreadedServer(('127.0.0.1', 0), Handler)
        self.port = self._srv.server_address[1]
        self.base_url = f'http://127.0.0.1:{self.port}'
        self._thread = threading.Thread(target=self._srv.serve_forever, daemon=True)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self._srv.shutdown()
        self._srv.server_close()
        self._thread.join(timeout=3)


def _get_closed_localhost_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def _extract_embedded_py_from_sh(sh_path):
    with open(sh_path, 'r', encoding='utf-8') as f:
        txt = f.read()
    start_marker = "cat <<'HIS_MCP_ENGINE_EOF' > \"$engine_py\"\n"
    end_marker = '\nHIS_MCP_ENGINE_EOF\n'
    s = txt.index(start_marker) + len(start_marker)
    e = txt.index(end_marker, s)
    return txt[s:e]


def _extract_embedded_py_from_ps1(ps_path):
    with open(ps_path, 'r', encoding='ascii') as f:
        txt = f.read()
    start_marker = '    $pyLines = @(\n'
    end_marker = '\n    )\n    $enginePy ='
    s = txt.index(start_marker) + len(start_marker)
    e = txt.index(end_marker, s)
    lines = []
    for raw_ln in txt[s:e].splitlines():
        stripped = raw_ln.strip()
        if stripped.endswith(','):
            stripped = stripped[:-1]
        assert stripped.startswith("'") and stripped.endswith("'"), f'Unexpected PS line: {raw_ln!r}'
        inner = stripped[1:-1].replace("''", "'")
        lines.append(inner)
    return '\n'.join(lines) + '\n'


class TestStandaloneInstallerE2E(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.tmp = self.td.name
        self.pack_dir = os.path.join(self.tmp, 'pack')
        os.makedirs(self.pack_dir, exist_ok=True)
        self.zip_path, self.manifest_path = _build_real_pack(self.pack_dir)

    def tearDown(self):
        self.td.cleanup()

    def _run_sh(self, home_dir, extra_env=None, cli_args=None, piped_stdin=False):
        env = os.environ.copy()
        env['HIS_MCP_HOME'] = home_dir
        env['HIS_MCP_SKIP_CUA_INSTALL'] = '1'
        env['HIS_MCP_NONINTERACTIVE'] = '1'
        if extra_env:
            env.update(extra_env)
        if piped_stdin:
            with open(SH_SCRIPT, 'rb') as f:
                script_bytes = f.read()
            cmd = ['bash']
            if cli_args:
                cmd.extend(['-s', '--', *cli_args])
            return subprocess.run(cmd, input=script_bytes, capture_output=True, env=env, timeout=45)
        cmd = ['bash', SH_SCRIPT, *(cli_args or [])]
        return subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=45)

    def test_01_static_syntax_pscheck_ast_parity_and_docs(self):
        # 1) bash -n
        p_sh = subprocess.run(['bash', '-n', SH_SCRIPT], capture_output=True, text=True, timeout=10)
        self.assertEqual(p_sh.returncode, 0, p_sh.stderr)

        # 2) pscheck.py + Tls12 + no -NoProxy + pure ASCII without BOM
        p_ps = subprocess.run(
            [sys.executable, '-B', '-I', '-X', 'utf8', PSCHECK_SCRIPT, PS_SCRIPT],
            capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(p_ps.returncode, 0, p_ps.stdout + p_ps.stderr)
        with open(PS_SCRIPT, 'rb') as f:
            ps_raw = f.read()
        self.assertFalse(ps_raw.startswith(b'\xef\xbb\xbf'))
        ps_txt = ps_raw.decode('ascii')
        self.assertIn('Tls12', ps_txt)
        self.assertNotIn('-NoProxy', ps_txt)

        # P0-1: Conditional --cua-driver-bin/--cua-driver-note (never pass empty string to native process in PS 5.1)
        self.assertNotIn('([string]$cuaBin)', ps_txt)
        self.assertNotIn('([string]$cuaNote)', ps_txt)
        self.assertIn('if (-not [string]::IsNullOrWhiteSpace($cuaBin))', ps_txt)
        self.assertIn('if (-not [string]::IsNullOrWhiteSpace($cuaNote))', ps_txt)

        # P0-1: Official & mirror Windows cua-driver paths in Resolve-CuaDriverBinary
        for win_path_part in (
            r'cua-driver\bin\cua-driver.exe',
            r'Programs\Cua\cua-driver\bin\cua-driver.exe',
            r'.cua-driver\packages\current\cua-driver.exe',
            r'Programs\trycua\cua-driver-rs\bin\cua-driver.exe',
        ):
            self.assertIn(win_path_part, ps_txt, f'Missing Windows path in .ps1: {win_path_part}')

        # P1-1: Windows Python tiered discovery, WorkBuddy fast-path, depth-5 BFS, zero-quote probe, PS 5.1 curl --ssl-no-revoke fallback
        for required_ps_tok in (
            'Get-Command -Name "python.exe", "python3.exe", "python", "python3" -All',
            r'binaries\python\versions',
            'MaxDepth = 5',
            'sep=chr(124)',
            'Test-IsPrivateOrLoopbackHost',
            '$a -eq 172 -and $b -ge 16 -and $b -le 31',
            r'System32\curl.exe',
            '--ssl-no-revoke',
            'Add-UserPathEntryIdempotent',
            '--cua-mirror-install',
            '--isolated-home',
        ):
            self.assertIn(required_ps_tok, ps_txt, f'Missing P1/P2 requirement in .ps1: {required_ps_tok}')

        # P1-1 / P1-2 / P2-3: Upstream cua-driver fallback flags + Windows Bash delegation + safe cleanup
        with open(SH_SCRIPT, 'r', encoding='utf-8') as f:
            sh_txt = f.read()
        self.assertIn('[ -n "$cua_bin" ] && engine_args+=(--cua-driver-bin "$cua_bin")', sh_txt)
        self.assertIn('[ -n "$cua_note" ] && engine_args+=(--cua-driver-note "$cua_note")', sh_txt)
        self.assertIn('CUA_DRIVER_NO_CONNECT=1 CUA_DRIVER_NO_TEST=1 bash "$cua_sh" --no-connect --no-test', sh_txt)
        self.assertIn('MINGW*|MSYS*|CYGWIN*', sh_txt)
        self.assertIn('cygpath -w', sh_txt)
        self.assertIn('unset HIS_MCP_HOME', sh_txt)
        self.assertIn('local rc=$?', sh_txt)
        self.assertIn('shutil.rmtree(sys.argv[1], ignore_errors=True)', sh_txt)
        self.assertLess(
            sh_txt.index('trap cleanup_tmp_dir EXIT INT TERM'),
            sh_txt.index('if is_windows_shell; then'),
            'trap cleanup_tmp_dir MUST be registered before Windows Bash delegation creates any temp dir',
        )
        self.assertIn('$env:CUA_DRIVER_NO_CONNECT = "1"', ps_txt)
        self.assertIn('$env:CUA_DRIVER_NO_TEST = "1"', ps_txt)
        self.assertIn('-File $cuaPs1Path -NoConnect -NoTest', ps_txt)
        self.assertIn('Remove-Item Env:CUA_DRIVER_NO_CONNECT', ps_txt)
        self.assertIn('Remove-Item Env:CUA_DRIVER_NO_TEST', ps_txt)

        # 3) Embedded Python engine AST is 100% identical between .sh and .ps1 + P1-2 lexists + P2-2 RFC1918
        sh_engine = _extract_embedded_py_from_sh(SH_SCRIPT)
        ps_engine = _extract_embedded_py_from_ps1(PS_SCRIPT)
        self.assertEqual(ast.dump(ast.parse(sh_engine)), ast.dump(ast.parse(ps_engine)))
        self.assertIn("if os.name == 'nt' and os.path.lexists(path):", sh_engine)
        self.assertNotIn("if os.name == 'nt' and os.path.exists(path):", sh_engine)

        # P2-2: Strict RFC1918 172.16.0.0/12 check in embedded deploy_engine.py
        ns = {}
        exec(compile(sh_engine, '<deploy_engine>', 'exec'), ns)
        is_priv = ns['_is_private_or_loopback_host']
        for host in ('localhost', '127.0.0.1', '::1', '10.0.0.1', '192.168.1.10', '172.16.0.1', '172.31.255.254'):
            self.assertTrue(is_priv(host), f'Expected private/loopback True for {host}')
        for host in ('172.1.0.1', '172.15.255.255', '172.32.0.1', '8.8.8.8', 'bot-direct.dfounder.cn', '192.168.1.999'):
            self.assertFalse(is_priv(host), f'Expected private/loopback False for {host}')

        # 4) Static hygiene guards across ALL THREE bundled skills: zero __pycache__/*.pyc, 100% 东昉 (zero wrong brand), zero cua-perception install/enable
        wrong_brand = '\u4e1c\u65b9'
        for skill_name in ('desktop-computer-use', 'todesk-remote-terminal', 'his-plugin-dev'):
            skill_root = os.path.join(DFHIS_ROOT, skill_name)
            for root, dirs, files in os.walk(skill_root):
                self.assertNotIn('__pycache__', dirs, f'Found __pycache__ inside {root}')
                for fname in files:
                    self.assertFalse(fname.endswith('.pyc'), f'Found .pyc inside {root}/{fname}')
                    if not fname.endswith(('.md', '.py', '.sh', '.ps1', '.mjs')):
                        continue
                    fpath = os.path.join(root, fname)
                    with open(fpath, 'r', encoding='utf-8') as fh:
                        for lineno, line in enumerate(fh, 1):
                            if wrong_brand in line and 'assertNotIn' not in line:
                                self.fail(f'Found wrong brand spelling in {fpath}:{lineno}: {line.strip()}')

        # 5) Deployment doc exists, uses correct brand spelling, fixes P0-2 bash pipe env scope & P2-1/P2-4 requirements
        self.assertTrue(os.path.isfile(DEPLOY_DOC))
        with open(DEPLOY_DOC, 'r', encoding='utf-8') as f:
            doc = f.read()
        self.assertIn('东昉医疗', doc)
        self.assertNotIn(wrong_brand, doc)
        self.assertIn('http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.sh', doc)
        self.assertIn('https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1', doc)
        self.assertIn('/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis/cua-driver/', doc)
        self.assertIn('HIS_MCP_CUA_MIRROR_BASE_URL', doc)
        self.assertIn('HIS_MCP_CUA_OFFLINE_DIR', doc)
        self.assertIn('--ssl-no-revoke', doc)
        self.assertIn('%USERPROFILE%', doc)
        self.assertIn('%APPDATA%', doc)
        # P0-2 anti-regression: NEVER place HIS_MCP_* on the left side of `curl ... | bash`
        doc_joined = re.sub(r'\\\r?\n', ' ', doc)
        self.assertIsNone(
            re.search(r'HIS_MCP_\w+=[^\n|]*curl[^\n|]*\|[^\n]*bash', doc_joined),
            'Found broken left-of-pipe HIS_MCP_* env assignment before curl | bash in team-standalone-deploy.md',
        )
        self.assertIn(
            'curl -fsSL https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.sh | HIS_MCP_TARGETS="workbuddy,workbuddy-ai,codebuddy,qoder" bash',
            doc,
        )
        # P2-1: PS 5.1 / PS 7 MIME-safe Net.WebClient one-liners present for LAN & external
        self.assertIn("New-Object Net.WebClient; $wc.Proxy = $null", doc)
        self.assertIn("DownloadString('https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1')", doc)

    def test_02_dual_source_lan_fallback_range_206_and_piped_bash_with_full_client_sync(self):
        dead_port = _get_closed_localhost_port()
        fmap = {
            '/static/downloads/dfhis/dfhis-skill-pack.json': self.manifest_path,
            '/static/downloads/dfhis/dfhis-skill-pack.zip': self.zip_path,
        }
        home = os.path.join(self.tmp, 'home_dual')
        os.makedirs(os.path.join(home, '.agents', 'skills'), exist_ok=True)
        for d in ('.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder', '.claude', '.codex', '.cursor', '.gemini'):
            os.makedirs(os.path.join(home, d), exist_ok=True)

        # Symlink `~/.claude/skills` -> `~/.agents/skills` (directory-level same-target skip)
        os.symlink(os.path.join(home, '.agents', 'skills'), os.path.join(home, '.claude', 'skills'))
        # Single-skill symlink inside `~/.workbuddy/skills/desktop-computer-use` pointing to external sentinel dir
        ext_target = os.path.join(self.tmp, 'external_sentinel')
        os.makedirs(ext_target, exist_ok=True)
        with open(os.path.join(ext_target, 'sentinel.txt'), 'w', encoding='utf-8') as f:
            f.write('MUST_SURVIVE')
        os.makedirs(os.path.join(home, '.workbuddy', 'skills', 'custom-colleague-skill'), exist_ok=True)
        with open(os.path.join(home, '.workbuddy', 'skills', 'custom-colleague-skill', 'SKILL.md'), 'w', encoding='utf-8') as f:
            f.write('# Custom skill\n')
        os.symlink(ext_target, os.path.join(home, '.workbuddy', 'skills', 'desktop-computer-use'))

        # Put a direct `cua-driver` bypass entry into `~/.workbuddy/mcp.json` to verify Step 4 cleanup + backup
        with open(os.path.join(home, '.workbuddy', 'mcp.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'mcpServers': {
                    'his': {'url': 'http://192.168.1.10:9020/mcp'},
                    'cua-driver': {'command': 'cua-driver', 'args': ['mcp']},
                }
            }, f, indent=2)

        with _PackHTTPServer(fmap, support_range=True) as ext_srv:
            res = self._run_sh(
                home,
                extra_env={
                    'HIS_MCP_LAN_BASE_URL': f'http://127.0.0.1:{dead_port}/static/downloads/dfhis',
                    'HIS_MCP_EXTERNAL_BASE_URL': f'{ext_srv.base_url}/static/downloads/dfhis',
                },
                piped_stdin=True,
            )
            out = res.stdout.decode('utf-8', 'replace')
            err = res.stderr.decode('utf-8', 'replace')
            self.assertEqual(res.returncode, 0, f'STDOUT:\n{out}\nSTDERR:\n{err}')

            # Verify fallback to external + Range 206 probe + ALL THREE MCP stdio handshakes succeeded
            self.assertIn('probe HTTP 206', out)
            self.assertIn('desktop-cua   : 握手成功', out)
            self.assertIn('his-remote-ops: 握手成功', out)
            self.assertIn('his-plugin-dev: 握手成功 | tools=14 | sandbox_ready=True', out)
            self.assertIn('东昉医疗 HIS 三 MCP 独立部署体检报告', out)

            # Verify `~/.claude/skills` stayed a symlink and canonical skills remained intact
            self.assertTrue(os.path.islink(os.path.join(home, '.claude', 'skills')))
            self.assertIn('already-linked-to-agents', out)
            self.assertTrue(os.path.isfile(os.path.join(home, '.agents', 'skills', 'desktop-computer-use', 'scripts', 'cua_mcp_guard.py')))

            # Verify single-skill symlink in `~/.workbuddy/skills/desktop-computer-use` was replaced with real dir
            # AND the external sentinel target was NOT deleted!
            wb_cua_skill = os.path.join(home, '.workbuddy', 'skills', 'desktop-computer-use')
            self.assertFalse(os.path.islink(wb_cua_skill))
            self.assertTrue(os.path.isdir(wb_cua_skill))
            self.assertTrue(os.path.isfile(os.path.join(ext_target, 'sentinel.txt')))

            # Verify pre-existing third-party skill was untouched
            self.assertTrue(os.path.isfile(os.path.join(home, '.workbuddy', 'skills', 'custom-colleague-skill', 'SKILL.md')))

            # Verify `cua-driver` bypass removed & both MCPs registered & backup created
            with open(os.path.join(home, '.workbuddy', 'mcp.json'), encoding='utf-8') as f:
                wb_mcps = json.load(f)['mcpServers']
            self.assertNotIn('cua-driver', wb_mcps)
            self.assertIn('his', wb_mcps)
            self.assertIn('desktop-cua', wb_mcps)
            self.assertIn('his-remote-ops', wb_mcps)
            self.assertIn('his-plugin-dev', wb_mcps)
            self.assertTrue(os.path.isdir(os.path.join(home, '.cache', 'his-mcp-backups')))

            # Second upgrade run over non-empty targets is idempotent & leaves ZERO .staging/.old remnants
            res2 = self._run_sh(
                home,
                extra_env={
                    'HIS_MCP_LAN_BASE_URL': f'http://127.0.0.1:{dead_port}/static/downloads/dfhis',
                    'HIS_MCP_EXTERNAL_BASE_URL': f'{ext_srv.base_url}/static/downloads/dfhis',
                },
            )
            self.assertEqual(res2.returncode, 0, res2.stdout.decode('utf-8', 'replace') + res2.stderr.decode('utf-8', 'replace'))
            for check_dir in (
                os.path.join(home, '.agents', 'skills'),
                os.path.join(home, '.workbuddy', 'skills'),
                os.path.join(home, '.qoder', 'skills'),
            ):
                remnants = [n for n in os.listdir(check_dir) if '.staging.' in n or '.old.' in n]
                self.assertEqual(remnants, [], f'Leftover staging/old dirs in {check_dir}: {remnants}')

    def test_03_range_ignoring_http_200_and_explicit_base_url_fail_closed_no_drift(self):
        fmap = {
            '/static/downloads/dfhis/dfhis-skill-pack.json': self.manifest_path,
            '/static/downloads/dfhis/dfhis-skill-pack.zip': self.zip_path,
        }
        dead_port = _get_closed_localhost_port()

        # A. Server ignores Range and responds HTTP 200 -> probe & full download still succeed; also tests same-base 404 fallback
        home_200 = os.path.join(self.tmp, 'home_200')
        os.makedirs(os.path.join(home_200, '.qoder'), exist_ok=True)
        with _PackHTTPServer(fmap, support_range=False) as srv_200:
            res = self._run_sh(
                home_200,
                extra_env={'HIS_MCP_BASE_URL': srv_200.base_url, 'HIS_MCP_TARGETS': 'qoder'},
            )
            out = res.stdout.decode('utf-8', 'replace')
            err = res.stderr.decode('utf-8', 'replace')
            self.assertEqual(res.returncode, 0, f'STDOUT:\n{out}\nSTDERR:\n{err}')
            self.assertIn('probe HTTP 200', out)
            self.assertTrue(os.path.isfile(os.path.join(home_200, '.qoder', 'settings.json')))

        # B. Explicit HIS_MCP_BASE_URL unreachable MUST Fail-Closed and NEVER drift to LAN or external server
        home_fc = os.path.join(self.tmp, 'home_fc')
        os.makedirs(home_fc, exist_ok=True)
        with _PackHTTPServer(fmap, support_range=True) as live_lan, _PackHTTPServer(fmap, support_range=True) as live_ext:
            res_fc = self._run_sh(
                home_fc,
                extra_env={
                    'HIS_MCP_BASE_URL': f'http://127.0.0.1:{dead_port}/static/downloads/dfhis',
                    'HIS_MCP_LAN_BASE_URL': f'{live_lan.base_url}/static/downloads/dfhis',
                    'HIS_MCP_EXTERNAL_BASE_URL': f'{live_ext.base_url}/static/downloads/dfhis',
                },
            )
            self.assertNotEqual(res_fc.returncode, 0)
            self.assertEqual(live_lan.requests_seen, [], 'Explicit HIS_MCP_BASE_URL must NEVER drift to LAN')
            self.assertEqual(live_ext.requests_seen, [], 'Explicit HIS_MCP_BASE_URL must NEVER drift to external')

    def test_04_fail_closed_tampered_sha_missing_manifest_file_and_zip_traversal(self):
        home = os.path.join(self.tmp, 'home_sec')
        sentinel_file = os.path.join(home, '.agents', 'skills', 'desktop-computer-use', 'KEEP_ME.txt')
        os.makedirs(os.path.dirname(sentinel_file), exist_ok=True)
        with open(sentinel_file, 'w', encoding='utf-8') as f:
            f.write('ORIGINAL_CANONICAL_UNTOUCHED')

        # 1) Tampered SHA-256
        d_tamper = os.path.join(self.tmp, 'pack_tamper')
        os.makedirs(d_tamper, exist_ok=True)
        z_t, m_t = _build_real_pack(d_tamper, tamper_sha=True)
        r_t = self._run_sh(home, cli_args=['--zip-path', z_t, '--manifest-path', m_t])
        self.assertNotEqual(r_t.returncode, 0)
        self.assertIn('SHA-256', r_t.stderr.decode('utf-8', 'replace'))
        with open(sentinel_file, encoding='utf-8') as f:
            self.assertEqual(f.read(), 'ORIGINAL_CANONICAL_UNTOUCHED')

        # 2) Missing file declared in manifest
        d_miss = os.path.join(self.tmp, 'pack_miss')
        os.makedirs(d_miss, exist_ok=True)
        z_m, m_m = _build_real_pack(d_miss, drop_manifest_file_from_zip='desktop-computer-use/SKILL.md')
        r_m = self._run_sh(home, cli_args=['--zip-path', z_m, '--manifest-path', m_m])
        self.assertNotEqual(r_m.returncode, 0)
        self.assertIn('缺失 manifest 声明文件', r_m.stderr.decode('utf-8', 'replace'))
        with open(sentinel_file, encoding='utf-8') as f:
            self.assertEqual(f.read(), 'ORIGINAL_CANONICAL_UNTOUCHED')

        # 3) Zip path traversal
        d_trav = os.path.join(self.tmp, 'pack_trav')
        os.makedirs(d_trav, exist_ok=True)
        z_tr, m_tr = _build_real_pack(d_trav, extra_zip_entries=[('../escaped.txt', b'evil')])
        r_tr = self._run_sh(home, cli_args=['--zip-path', z_tr, '--manifest-path', m_tr])
        self.assertNotEqual(r_tr.returncode, 0)
        self.assertIn('路径穿越', r_tr.stderr.decode('utf-8', 'replace'))

        # 4) Zip symlink entry
        d_sym = os.path.join(self.tmp, 'pack_sym')
        os.makedirs(d_sym, exist_ok=True)
        z_s, m_s = _build_real_pack(d_sym, add_symlink_entry=True)
        r_s = self._run_sh(home, cli_args=['--zip-path', z_s, '--manifest-path', m_s])
        self.assertNotEqual(r_s.returncode, 0)
        self.assertIn('符号链接', r_s.stderr.decode('utf-8', 'replace'))
        with open(sentinel_file, encoding='utf-8') as f:
            self.assertEqual(f.read(), 'ORIGINAL_CANONICAL_UNTOUCHED')

    def test_05_offline_zip_only_mode_warns_and_succeeds(self):
        home = os.path.join(self.tmp, 'home_offline')
        os.makedirs(os.path.join(home, '.codebuddy'), exist_ok=True)
        res = self._run_sh(home, cli_args=['--zip-path', self.zip_path, '--targets', 'codebuddy'])
        out = res.stdout.decode('utf-8', 'replace')
        err = res.stderr.decode('utf-8', 'replace')
        self.assertEqual(res.returncode, 0, f'STDOUT:\n{out}\nSTDERR:\n{err}')
        self.assertIn('纯离线 zip 模式未提供 manifest', out)
        self.assertIn('desktop-cua   : 握手成功', out)
        self.assertIn('his-remote-ops: 握手成功', out)
        with open(os.path.join(home, '.codebuddy', '.mcp.json'), encoding='utf-8') as f:
            cb_mcps = json.load(f)['mcpServers']
        self.assertIn('desktop-cua', cb_mcps)
        self.assertIn('his-remote-ops', cb_mcps)
        self.assertIn('his-plugin-dev', cb_mcps)

    def test_06_piped_right_side_targets_isolation_preserves_orca_clients(self):
        home = os.path.join(self.tmp, 'home_pipe_iso')
        for d in ('.claude', '.codex', '.cursor', '.workbuddy', '.qoder'):
            os.makedirs(os.path.join(home, d), exist_ok=True)

        claude_path = os.path.join(home, '.claude.json')
        codex_path = os.path.join(home, '.codex', 'config.toml')
        cursor_path = os.path.join(home, '.cursor', 'mcp.json')
        with open(claude_path, 'w', encoding='utf-8') as f:
            json.dump({'mcpServers': {'orca-existing': {'command': 'echo'}}}, f, indent=2)
        with open(codex_path, 'w', encoding='utf-8') as f:
            f.write('model = "gpt-5"\n[mcp_servers.his]\nurl = "http://127.0.0.1:9020/mcp"\n')
        with open(cursor_path, 'w', encoding='utf-8') as f:
            json.dump({'mcpServers': {'cursor-existing': {'command': 'echo'}}}, f, indent=2)

        def sha256_file(p):
            with open(p, 'rb') as f:
                return hashlib.sha256(f.read()).hexdigest()

        before_hashes = {p: sha256_file(p) for p in (claude_path, codex_path, cursor_path)}

        env = os.environ.copy()
        env.update({
            'HIS_MCP_HOME': home,
            'HIS_MCP_ZIP_PATH': self.zip_path,
            'HIS_MCP_MANIFEST_PATH': self.manifest_path,
            'HIS_MCP_SKIP_CUA_INSTALL': '1',
            'HIS_MCP_NONINTERACTIVE': '1',
        })
        env.pop('HIS_MCP_TARGETS', None)

        # Real shell pipeline with HIS_MCP_TARGETS positioned on the RIGHT side before bash
        proc = subprocess.run(
            ['bash', '-c', 'cat "$1" | HIS_MCP_TARGETS="workbuddy,qoder" bash', '_', SH_SCRIPT],
            capture_output=True,
            env=env,
            timeout=45,
        )
        out = proc.stdout.decode('utf-8', 'replace')
        err = proc.stderr.decode('utf-8', 'replace')
        self.assertEqual(proc.returncode, 0, f'STDOUT:\n{out}\nSTDERR:\n{err}')

        # Verify ONLY workbuddy & qoder received dual MCP configs
        for rel in (os.path.join('.workbuddy', 'mcp.json'), os.path.join('.qoder', 'settings.json')):
            with open(os.path.join(home, rel), encoding='utf-8') as f:
                mcps = json.load(f)['mcpServers']
            self.assertIn('desktop-cua', mcps)
            self.assertIn('his-remote-ops', mcps)
            self.assertIn('his-plugin-dev', mcps)

        # Verify Orca-managed files stayed byte-for-byte identical
        for p, old_sha in before_hashes.items():
            self.assertEqual(sha256_file(p), old_sha, f'Orca-managed file unexpectedly modified: {p}')

    def test_07_broken_ntfs_junction_lexists_and_guard_windows_cua_paths(self):
        # 1) P1-2: is_symlink_or_junction detects broken NTFS junction via lexists even when exists() is False
        sh_engine = _extract_embedded_py_from_sh(SH_SCRIPT)
        ns = {}
        exec(compile(sh_engine, '<deploy_engine>', 'exec'), ns)
        fake_stat = mock.Mock(st_file_attributes=0x0400)
        with mock.patch.object(ns['os'], 'name', 'nt'), \
             mock.patch.object(ns['os'].path, 'islink', return_value=False), \
             mock.patch.object(ns['os'].path, 'exists', return_value=False), \
             mock.patch.object(ns['os'].path, 'lexists', return_value=True), \
             mock.patch.object(ns['os'], 'lstat', return_value=fake_stat):
            self.assertTrue(ns['is_symlink_or_junction'](r'C:\Users\dev\.workbuddy\skills\desktop-computer-use'))

        # 2) P0-1 / P2-1: cua_mcp_guard.find_cua_driver_binary discovers mirror + official Windows install paths & CUA_DRIVER_BIN > CUA_DRIVER_PATH Fail-Closed
        spec = importlib.util.spec_from_file_location('guard_win_path_test', GUARD_SCRIPT)
        guard_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(guard_mod)

        fake_home = os.path.join(self.tmp, 'win_home')
        fake_local = os.path.join(self.tmp, 'win_local')
        fake_pf = os.path.join(self.tmp, 'win_pf')
        for rel_root, rel_parts in (
            (fake_local, ('cua-driver', 'bin', 'cua-driver.exe')),
            (fake_local, ('Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe')),
            (fake_home, ('.cua-driver', 'packages', 'current', 'cua-driver.exe')),
            (fake_local, ('Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver.exe')),
            (fake_home, ('.local', 'bin', 'cua-driver.exe')),
            (fake_pf, ('cua-driver', 'bin', 'cua-driver.exe')),
        ):
            target = os.path.join(rel_root, *rel_parts)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with open(target, 'wb') as f:
                f.write(b'MZ')
            os.chmod(target, 0o755)
            try:
                with mock.patch.dict(
                    os.environ,
                    {'LOCALAPPDATA': fake_local, 'ProgramFiles': fake_pf, 'CUA_DRIVER_BIN': '', 'CUA_DRIVER_PATH': ''},
                ), mock.patch.object(guard_mod.os, 'name', 'nt'), \
                     mock.patch.object(guard_mod.shutil, 'which', return_value=None), \
                     mock.patch.object(guard_mod.os.path, 'expanduser', return_value=fake_home):
                    found = guard_mod.find_cua_driver_binary()
                    self.assertEqual(found, target, f'Expected discovery of {target}, got {found}')
            finally:
                os.remove(target)

        # CUA_DRIVER_BIN > CUA_DRIVER_PATH precedence & Fail-Closed on nonexistent path
        bin_a = os.path.join(self.tmp, 'guard-cua-a')
        bin_b = os.path.join(self.tmp, 'guard-cua-b')
        for bp in (bin_a, bin_b):
            with open(bp, 'w', encoding='utf-8') as f:
                f.write('#!/bin/sh\necho cua-driver 0.73.1\n')
            os.chmod(bp, 0o755)
        with mock.patch.dict(os.environ, {'CUA_DRIVER_BIN': bin_a, 'CUA_DRIVER_PATH': bin_b}), \
             mock.patch.object(guard_mod.shutil, 'which', return_value='/usr/local/bin/cua-driver'):
            self.assertEqual(guard_mod.find_cua_driver_binary(), os.path.abspath(bin_a))
        with mock.patch.dict(os.environ, {'CUA_DRIVER_BIN': os.path.join(self.tmp, 'missing-a'), 'CUA_DRIVER_PATH': bin_b}), \
             mock.patch.object(guard_mod.shutil, 'which', return_value='/usr/local/bin/cua-driver'):
            self.assertIsNone(guard_mod.find_cua_driver_binary())
        with mock.patch.dict(os.environ, {'CUA_DRIVER_BIN': '', 'CUA_DRIVER_PATH': os.path.join(self.tmp, 'missing-b')}), \
             mock.patch.object(guard_mod.shutil, 'which', return_value='/usr/local/bin/cua-driver'):
            self.assertIsNone(guard_mod.find_cua_driver_binary())

    def _current_platform_key(self):
        mach = (platform.machine() or '').strip().lower()
        if sys.platform == 'darwin':
            return 'darwin-arm64' if mach in ('arm64', 'aarch64') else 'darwin-x86_64'
        return 'linux-x86_64'

    def _build_mock_cua_mirror(
        self,
        out_dir,
        version='0.73.1',
        manifest_overrides=None,
        platform_overrides=None,
        extra_tar_members=None,
        add_symlink=False,
        tamper_sha=False,
        tamper_size=False,
    ):
        os.makedirs(out_dir, exist_ok=True)
        pkey = self._current_platform_key()
        stage_dir = f'cua-driver-rs-{version}-{pkey}'
        tar_name = f'{stage_dir}.tar.gz'
        tar_path = os.path.join(out_dir, tar_name)

        mock_cua_script = (
            '#!/bin/sh\n'
            'if [ "$1" = "--version" ]; then echo "cua-driver ' + version + '"; exit 0; fi\n'
            'if [ "$1" = "telemetry" ]; then exit 0; fi\n'
            'if [ "$1" = "permissions" ]; then echo "Accessibility: granted"; echo "Screen Recording: granted"; exit 0; fi\n'
            'exit 0\n'
        ).encode('utf-8')
        mock_theme = b'#!/bin/sh\nexit 0\n'
        mit_bytes = b'MIT License\nCopyright (c) 2025 Cua AI, Inc.\n'
        notices_bytes = b'# Third Party Notices (MIT/Apache-2.0 only)\n'

        with tarfile.open(tar_path, 'w:gz') as tf:
            def _add_bytes(arc_name, data, mode=0o644):
                ti = tarfile.TarInfo(arc_name)
                ti.size = len(data)
                ti.mode = mode
                tf.addfile(ti, io.BytesIO(data))

            _add_bytes(f'{stage_dir}/cua-driver', mock_cua_script, mode=0o755)
            _add_bytes(f'{stage_dir}/cua-cursor-theme', mock_theme, mode=0o755)
            _add_bytes(f'{stage_dir}/LICENSE', mit_bytes, mode=0o644)
            _add_bytes(f'{stage_dir}/THIRD_PARTY_NOTICES.md', notices_bytes, mode=0o644)

            if extra_tar_members:
                for mname, mdata in extra_tar_members:
                    _add_bytes(mname, mdata, mode=0o644)

            if add_symlink:
                si = tarfile.TarInfo(f'{stage_dir}/evil-link')
                si.type = tarfile.SYMTYPE
                si.linkname = '/etc/passwd'
                tf.addfile(si)

        with open(tar_path, 'rb') as f:
            raw_tar = f.read()
        sha = hashlib.sha256(raw_tar).hexdigest()
        sz = len(raw_tar)
        if tamper_sha:
            sha = 'f' * 64
        if tamper_size:
            sz = sz + 17

        plat_obj = {
            'filename': tar_name,
            'sha256': sha,
            'size': sz,
            'license': 'MIT',
            'upstreamUrl': f'https://example.invalid/{tar_name}',
            'archiveFormat': 'tar.gz',
            'binaryRelPath': f'{stage_dir}/cua-driver',
            'companionRelPaths': [
                f'{stage_dir}/cua-cursor-theme',
                f'{stage_dir}/LICENSE',
                f'{stage_dir}/THIRD_PARTY_NOTICES.md',
            ],
        }
        if platform_overrides:
            plat_obj.update(platform_overrides)

        mf = {
            'schemaVersion': 1,
            'package': 'cua-driver',
            'version': version,
            'license': 'MIT',
            'licenseUrl': 'https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.1/LICENSE.md',
            'upstreamRepo': 'https://github.com/trycua/cua',
            'upstreamReleaseUrl': 'https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.73.1',
            'agplFreeConfirmed': True,
            'generatedAt': '2026-12-06T00:00:00Z',
            'platforms': {pkey: plat_obj},
        }
        if manifest_overrides:
            mf.update(manifest_overrides)

        mf_path = os.path.join(out_dir, 'manifest.json')
        with open(mf_path, 'w', encoding='utf-8') as f:
            json.dump(mf, f, ensure_ascii=False, indent=2)
        return mf_path, tar_path, tar_name

    def test_08_cua_mirror_lan_fallback_to_external_isolated_home_and_real_frozen_archive(self):
        dead_port = _get_closed_localhost_port()
        cua_dir = os.path.join(self.tmp, 'cua_mirror_good')
        mf_path, tar_path, tar_name = self._build_mock_cua_mirror(cua_dir)
        fmap = {
            '/static/downloads/dfhis/cua-driver/manifest.json': mf_path,
            f'/static/downloads/dfhis/cua-driver/{tar_name}': tar_path,
        }
        home = os.path.join(self.tmp, 'home_cua_ext')
        os.makedirs(os.path.join(home, '.workbuddy'), exist_ok=True)

        # Run WITHOUT HIS_MCP_SKIP_CUA_INSTALL: isolated --home must NOT hit host cua-driver,
        # must fallback from closed LAN mirror to External mirror, verify SHA-256, install atomically, and pass handshake!
        with _PackHTTPServer(fmap, support_range=True) as ext_srv:
            res = self._run_sh(
                home,
                extra_env={
                    'HIS_MCP_SKIP_CUA_INSTALL': '0',
                    'HIS_MCP_CUA_LAN_BASE_URL': f'http://127.0.0.1:{dead_port}/static/downloads/dfhis/cua-driver',
                    'HIS_MCP_CUA_EXTERNAL_BASE_URL': f'{ext_srv.base_url}/static/downloads/dfhis/cua-driver',
                    'HIS_MCP_CUA_INSTALL_URL': f'http://127.0.0.1:{dead_port}/install.sh',
                },
                cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path, '--targets', 'workbuddy'],
            )
            out = res.stdout.decode('utf-8', 'replace')
            err = res.stderr.decode('utf-8', 'replace')
            self.assertEqual(res.returncode, 0, f'STDOUT:\n{out}\nSTDERR:\n{err}')
            self.assertIn('installed-from-mirror', out)
            installed_bin = os.path.join(home, '.local', 'bin', 'cua-driver')
            self.assertTrue(os.path.isfile(installed_bin) and os.access(installed_bin, os.X_OK))
            self.assertTrue(os.path.isfile(os.path.join(home, '.local', 'share', 'cua-driver', 'LICENSE')))
            self.assertIn('cuaDriver.installed=True', out)
            self.assertIn('version=cua-driver 0.73.1', out)
            self.assertEqual(
                subprocess.check_output([installed_bin, '--version'], text=True).strip(),
                'cua-driver 0.73.1',
            )

        # Also exercise the REAL frozen official archive on this macOS host when available
        frozen_dir = os.environ.get('HIS_MCP_FROZEN_CUA_MIRROR_DIR', '').strip()
        if not frozen_dir or not os.path.isdir(frozen_dir):
            self.skipTest(
                'HIS_MCP_FROZEN_CUA_MIRROR_DIR is not set or does not exist; '
                'set HIS_MCP_FROZEN_CUA_MIRROR_DIR to run real frozen cua-driver archive verification'
            )
        if sys.platform == 'darwin' and os.path.isfile(os.path.join(frozen_dir, 'manifest.json')):
            real_home = os.path.join(self.tmp, 'home_real_frozen')
            os.makedirs(real_home, exist_ok=True)
            sh_engine = _extract_embedded_py_from_sh(SH_SCRIPT)
            engine_file = os.path.join(self.tmp, 'engine_real_cua.py')
            with open(engine_file, 'w', encoding='utf-8') as f:
                f.write(sh_engine)
            p_real = subprocess.run(
                [
                    sys.executable, '-B', '-I', '-X', 'utf8', engine_file,
                    '--cua-mirror-install',
                    '--isolated-home',
                    '--home', real_home,
                    '--cua-offline-dir', frozen_dir,
                ],
                capture_output=True, text=True, timeout=60,
            )
            self.assertEqual(p_real.returncode, 0, p_real.stdout + p_real.stderr)
            real_bin = os.path.join(real_home, '.local', 'bin', 'cua-driver')
            self.assertTrue(os.path.isfile(real_bin) and os.access(real_bin, os.X_OK))
            self.assertIn('0.73.1', subprocess.check_output([real_bin, '--version'], text=True))

    def test_09_cua_mirror_fail_closed_security_matrix_and_preserve_old_binary(self):
        home = os.path.join(self.tmp, 'home_cua_sec')
        old_bin = os.path.join(home, '.local', 'bin', 'cua-driver')
        os.makedirs(os.path.dirname(old_bin), exist_ok=True)
        old_bytes = b'#!/bin/sh\necho "OLD_BINARY_MUST_SURVIVE 0.70.0"\n'
        with open(old_bin, 'wb') as f:
            f.write(old_bytes)
        os.chmod(old_bin, 0o755)

        cases = [
            ('tamper_sha', dict(tamper_sha=True), 'SHA-256'),
            ('tamper_size', dict(tamper_size=True), 'size'),
            ('bad_top_license', dict(manifest_overrides={'license': 'AGPL-3.0-only'}), '顶层许可证不合规'),
            ('bad_plat_license', dict(platform_overrides={'license': 'GPL-3.0-only'}), '平台许可证不合规'),
            ('agpl_string_true', dict(manifest_overrides={'agplFreeConfirmed': 'true'}), 'agplFreeConfirmed'),
            ('agpl_false', dict(manifest_overrides={'agplFreeConfirmed': False}), 'agplFreeConfirmed'),
            ('bad_companion_traversal', dict(platform_overrides={'companionRelPaths': ['../escape.txt']}), 'companionRelPaths'),
            ('missing_companion', dict(platform_overrides={'companionRelPaths': ['cua-driver-rs-0.73.1-darwin-arm64/missing.txt']}), '缺失声明文件'),
            ('tar_traversal', dict(extra_tar_members=[('../escaped_cua.txt', b'evil')]), '路径穿越'),
            ('tar_symlink', dict(add_symlink=True), '符号链接'),
            ('tar_perception', dict(extra_tar_members=[('cua-driver-rs-0.73.1-darwin-arm64/cua-perception', b'agpl')]), 'cua-perception'),
        ]

        for idx, (label, kwargs, expected_err) in enumerate(cases):
            cdir = os.path.join(self.tmp, f'cua_bad_{idx}_{label}')
            self._build_mock_cua_mirror(cdir, **kwargs)
            res = self._run_sh(
                home,
                extra_env={
                    'HIS_MCP_SKIP_CUA_INSTALL': '0',
                    'HIS_MCP_FORCE_CUA_INSTALL': '1',
                    'HIS_MCP_CUA_OFFLINE_DIR': cdir,
                },
                cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path],
            )
            err = res.stderr.decode('utf-8', 'replace')
            self.assertEqual(res.returncode, 2, f'Case {label} expected rc=2, got {res.returncode}\nSTDERR:\n{err}')
            self.assertIn(expected_err, err, f'Case {label} missing {expected_err!r} in:\n{err}')
            with open(old_bin, 'rb') as f:
                self.assertEqual(f.read(), old_bytes, f'Case {label} modified existing old binary!')

        # Also verify zip pre-audit rejects traversal, symlink, and cua-perception before extracting any file
        sh_engine = _extract_embedded_py_from_sh(SH_SCRIPT)
        ns = {}
        exec(compile(sh_engine, '<deploy_engine>', 'exec'), ns)
        preaudit = ns['_preaudit_and_extract_cua_archive']
        CuaIntegrityError = ns['CuaIntegrityError']
        base_spec = {
            'binaryRelPath': 'pkg/cua-driver.exe',
            'companionRelPaths': [],
            'appBundleRelPath': '',
        }
        for zlabel, builder in (
            ('zip_traversal', lambda zf: (zf.writestr('pkg/cua-driver.exe', b'MZ'), zf.writestr('../evil.exe', b'x'))),
            ('zip_perception', lambda zf: (zf.writestr('pkg/cua-driver.exe', b'MZ'), zf.writestr('pkg/cua-perception.exe', b'x'))),
            ('zip_symlink', lambda zf: (
                zf.writestr('pkg/cua-driver.exe', b'MZ'),
                zf.writestr(type('ZI', (), {}) if False else (lambda zi: (setattr(zi, 'external_attr', (stat.S_IFLNK | 0o777) << 16), zi)[1])(zipfile.ZipInfo('pkg/link')), b'/etc/passwd'),
            )),
        ):
            zp = os.path.join(self.tmp, f'{zlabel}.zip')
            ex = os.path.join(self.tmp, f'{zlabel}_out')
            os.makedirs(ex, exist_ok=True)
            with zipfile.ZipFile(zp, 'w') as zf:
                builder(zf)
            with self.assertRaises(CuaIntegrityError, msg=f'{zlabel} must fail pre-audit'):
                preaudit(zp, 'zip', base_spec, ex)
            self.assertEqual(os.listdir(ex), [], f'{zlabel} must NOT extract any file before audit passes!')

    def test_10_cua_mirror_explicit_lock_source_and_offline_degradation(self):
        dead_port = _get_closed_localhost_port()
        cua_dir = os.path.join(self.tmp, 'cua_live_sentinel')
        mf_path, tar_path, tar_name = self._build_mock_cua_mirror(cua_dir)
        cua_fmap = {
            '/static/downloads/dfhis/cua-driver/manifest.json': mf_path,
            f'/static/downloads/dfhis/cua-driver/{tar_name}': tar_path,
        }
        pack_only_fmap = {
            '/static/downloads/dfhis/dfhis-skill-pack.json': self.manifest_path,
            '/static/downloads/dfhis/dfhis-skill-pack.zip': self.zip_path,
        }

        with _PackHTTPServer(cua_fmap, support_range=True) as live_lan, _PackHTTPServer(cua_fmap, support_range=True) as live_ext:
            # A) Explicit HIS_MCP_CUA_MIRROR_BASE_URL unreachable -> Fail-Closed rc=2, ZERO drift
            home_a = os.path.join(self.tmp, 'home_lock_a')
            os.makedirs(home_a, exist_ok=True)
            r_a = self._run_sh(
                home_a,
                extra_env={
                    'HIS_MCP_SKIP_CUA_INSTALL': '0',
                    'HIS_MCP_CUA_MIRROR_BASE_URL': f'http://127.0.0.1:{dead_port}/cua-driver',
                    'HIS_MCP_CUA_LAN_BASE_URL': f'{live_lan.base_url}/static/downloads/dfhis/cua-driver',
                    'HIS_MCP_CUA_EXTERNAL_BASE_URL': f'{live_ext.base_url}/static/downloads/dfhis/cua-driver',
                },
                cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path],
            )
            self.assertEqual(r_a.returncode, 2)
            self.assertEqual(live_lan.requests_seen, [])
            self.assertEqual(live_ext.requests_seen, [])

            # B) Explicit HIS_MCP_CUA_OFFLINE_DIR missing -> Fail-Closed rc=2, ZERO drift
            r_b = self._run_sh(
                home_a,
                extra_env={
                    'HIS_MCP_SKIP_CUA_INSTALL': '0',
                    'HIS_MCP_CUA_OFFLINE_DIR': os.path.join(self.tmp, 'no_such_offline_dir'),
                    'HIS_MCP_CUA_LAN_BASE_URL': f'{live_lan.base_url}/static/downloads/dfhis/cua-driver',
                    'HIS_MCP_CUA_EXTERNAL_BASE_URL': f'{live_ext.base_url}/static/downloads/dfhis/cua-driver',
                },
                cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path],
            )
            self.assertEqual(r_b.returncode, 2)
            self.assertEqual(live_lan.requests_seen, [])
            self.assertEqual(live_ext.requests_seen, [])

            # C) Explicit HIS_MCP_BASE_URL with 404 on /cua-driver/manifest.json -> graceful degradation rc=0, ZERO drift to LAN/EXT
            home_c = os.path.join(self.tmp, 'home_lock_c')
            os.makedirs(os.path.join(home_c, '.qoder'), exist_ok=True)
            with _PackHTTPServer(pack_only_fmap, support_range=True) as base_srv:
                r_c = self._run_sh(
                    home_c,
                    extra_env={
                        'HIS_MCP_SKIP_CUA_INSTALL': '0',
                        'HIS_MCP_BASE_URL': base_srv.base_url,
                        'HIS_MCP_CUA_LAN_BASE_URL': f'{live_lan.base_url}/static/downloads/dfhis/cua-driver',
                        'HIS_MCP_CUA_EXTERNAL_BASE_URL': f'{live_ext.base_url}/static/downloads/dfhis/cua-driver',
                        'HIS_MCP_TARGETS': 'qoder',
                    },
                )
                out_c = r_c.stdout.decode('utf-8', 'replace')
                err_c = r_c.stderr.decode('utf-8', 'replace')
                self.assertEqual(r_c.returncode, 0, f'STDOUT:\n{out_c}\nSTDERR:\n{err_c}')
                self.assertIn('explicit-base-no-cua-mirror-degraded', out_c)
                self.assertEqual(live_lan.requests_seen, [])
                self.assertEqual(live_ext.requests_seen, [])

        # D) Full offline (LAN, External, official cua.ai all closed) -> graceful degradation rc=0, Steps 2-5 pass!
        home_d = os.path.join(self.tmp, 'home_offline_deg')
        os.makedirs(os.path.join(home_d, '.workbuddy'), exist_ok=True)
        r_d = self._run_sh(
            home_d,
            extra_env={
                'HIS_MCP_SKIP_CUA_INSTALL': '0',
                'HIS_MCP_CUA_LAN_BASE_URL': f'http://127.0.0.1:{dead_port}/cua-driver',
                'HIS_MCP_CUA_EXTERNAL_BASE_URL': f'http://127.0.0.1:{dead_port}/cua-driver',
                'HIS_MCP_CUA_INSTALL_URL': f'http://127.0.0.1:{dead_port}/install.sh',
            },
            cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path, '--targets', 'workbuddy'],
        )
        out_d = r_d.stdout.decode('utf-8', 'replace')
        err_d = r_d.stderr.decode('utf-8', 'replace')
        self.assertEqual(r_d.returncode, 0, f'STDOUT:\n{out_d}\nSTDERR:\n{err_d}')
        self.assertIn('install-failed-degraded', out_d)
        self.assertIn('desktop-cua   : 握手成功', out_d)
        self.assertIn('his-remote-ops: 握手成功', out_d)

    def test_11_windows_git_bash_delegation_and_safe_delete_cleanup(self):
        # 1) Mock cygpath + mock powershell.exe under MINGW64_NT-10.0
        fake_bin = os.path.join(self.tmp, 'win_bash_bin')
        os.makedirs(fake_bin, exist_ok=True)
        capture_file = os.path.join(self.tmp, 'ps_capture.json')

        cygpath_bin = os.path.join(fake_bin, 'cygpath')
        with open(cygpath_bin, 'w', encoding='utf-8') as f:
            f.write('#!/bin/sh\nif [ "$1" = "-w" ]; then shift; fi\nprintf "WIN:%s\\n" "$1"\n')
        os.chmod(cygpath_bin, 0o755)

        mock_ps = os.path.join(fake_bin, 'mock_powershell.sh')
        with open(mock_ps, 'w', encoding='utf-8') as f:
            f.write(
                f'#!{sys.executable}\n'
                'import json, os, sys\n'
                f'cap = {capture_file!r}\n'
                'data = {\n'
                '    "argv": sys.argv[1:],\n'
                '    "has_home": "HIS_MCP_HOME" in os.environ,\n'
                '    "env": {k: os.environ.get(k) for k in sorted(os.environ) if k.startswith("HIS_MCP_")},\n'
                '}\n'
                'with open(cap, "w", encoding="utf-8") as fh:\n'
                '    json.dump(data, fh, ensure_ascii=False)\n'
                'sys.exit(int(os.environ.get("MOCK_PS_RC", "0")))\n'
            )
        os.chmod(mock_ps, 0o755)

        env_base = os.environ.copy()
        for k in list(env_base):
            if k.startswith('HIS_MCP_'):
                env_base.pop(k, None)
        env_base['PATH'] = fake_bin + os.pathsep + env_base.get('PATH', '')
        env_base['HIS_MCP_FORCE_UNAME_S'] = 'MINGW64_NT-10.0'
        env_base['HIS_MCP_POWERSHELL_BIN'] = mock_ps
        env_base['MOCK_PS_RC'] = '7'

        # A) Without --home / HIS_MCP_HOME: MUST NOT pass POSIX HIS_MCP_HOME; converts paths with cygpath -w & preserves rc=7
        p_a = subprocess.run(
            [
                'bash', SH_SCRIPT,
                '--mode', 'full',
                '--targets', 'workbuddy,qoder',
                '--zip-path', '/c/tmp/pack.zip',
                '--manifest-path', '/c/tmp/pack.json',
                '--cua-offline-dir', '/c/tmp/cua',
                '--skip-cua-install',
                '--require-node',
            ],
            stdin=subprocess.DEVNULL, capture_output=True, env=env_base, timeout=20,
        )
        self.assertEqual(p_a.returncode, 7, p_a.stdout.decode('utf-8', 'replace') + p_a.stderr.decode('utf-8', 'replace'))
        self.assertIn('检测到当前处于 Windows Bash 环境', p_a.stdout.decode('utf-8', 'replace'))
        with open(capture_file, encoding='utf-8') as f:
            cap_a = json.load(f)
        self.assertFalse(cap_a['has_home'], f'Default $HOME must NOT be forwarded as HIS_MCP_HOME: {cap_a}')
        self.assertEqual(cap_a['env']['HIS_MCP_MODE'], 'full')
        self.assertEqual(cap_a['env']['HIS_MCP_TARGETS'], 'workbuddy,qoder')
        self.assertEqual(cap_a['env']['HIS_MCP_ZIP_PATH'], 'WIN:/c/tmp/pack.zip')
        self.assertEqual(cap_a['env']['HIS_MCP_MANIFEST_PATH'], 'WIN:/c/tmp/pack.json')
        self.assertEqual(cap_a['env']['HIS_MCP_CUA_OFFLINE_DIR'], 'WIN:/c/tmp/cua')
        self.assertEqual(cap_a['env']['HIS_MCP_SKIP_CUA_INSTALL'], '1')
        self.assertEqual(cap_a['env']['HIS_MCP_REQUIRE_NODE'], '1')
        self.assertIn('-File', cap_a['argv'])
        file_idx = cap_a['argv'].index('-File')
        self.assertTrue(cap_a['argv'][file_idx + 1].startswith('WIN:'))
        self.assertTrue(cap_a['argv'][file_idx + 1].endswith('install-his-mcp.ps1'))

        # B) With explicit --home: MUST forward cygpath-converted HIS_MCP_HOME
        env_b = dict(env_base, MOCK_PS_RC='0')
        p_b = subprocess.run(
            ['bash', SH_SCRIPT, '--home', '/c/Users/dev'],
            stdin=subprocess.DEVNULL, capture_output=True, env=env_b, timeout=20,
        )
        self.assertEqual(p_b.returncode, 0, p_b.stdout.decode('utf-8', 'replace') + p_b.stderr.decode('utf-8', 'replace'))
        with open(capture_file, encoding='utf-8') as f:
            cap_b = json.load(f)
        self.assertTrue(cap_b['has_home'])
        self.assertEqual(cap_b['env']['HIS_MCP_HOME'], 'WIN:/c/Users/dev')

        # C) Missing powershell.exe -> clear Chinese manual guidance & rc=1
        env_c = dict(env_base, HIS_MCP_POWERSHELL_BIN='/nonexistent/powershell.exe')
        p_c = subprocess.run(['bash', SH_SCRIPT], stdin=subprocess.DEVNULL, capture_output=True, env=env_c, timeout=20)
        self.assertEqual(p_c.returncode, 1)
        err_c = p_c.stderr.decode('utf-8', 'replace')
        self.assertIn('未检测到可用的 powershell.exe', err_c)
        self.assertIn('install-his-mcp.ps1', err_c)

        # D) WorkBuddy `safe-delete` rm-wrapper immunity + exit code preservation (both success=0 and failure!=0)
        safe_del_bin = os.path.join(self.tmp, 'safe_delete_bin')
        os.makedirs(safe_del_bin, exist_ok=True)
        fake_rm = os.path.join(safe_del_bin, 'rm')
        with open(fake_rm, 'w', encoding='utf-8') as f:
            f.write('#!/bin/sh\necho "safe-delete: embedded drive prefix is not allowed" >&2\nexit 1\n')
        os.chmod(fake_rm, 0o755)

        isolated_tmp = os.path.join(self.tmp, 'custom_tmpdir')
        os.makedirs(isolated_tmp, exist_ok=True)
        home_sd = os.path.join(self.tmp, 'home_safe_del')
        os.makedirs(os.path.join(home_sd, '.workbuddy'), exist_ok=True)

        # Success run under hostile rm MUST exit 0 and leave zero temp dirs behind
        p_ok = self._run_sh(
            home_sd,
            extra_env={
                'PATH': safe_del_bin + os.pathsep + os.environ.get('PATH', ''),
                'TMPDIR': isolated_tmp + '/',
            },
            cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path, '--targets', 'workbuddy'],
        )
        self.assertEqual(
            p_ok.returncode, 0,
            f'Hostile rm must NOT turn success into Exit Code 1!\nSTDOUT:\n{p_ok.stdout.decode("utf-8", "replace")}\nSTDERR:\n{p_ok.stderr.decode("utf-8", "replace")}',
        )
        leaked_ok = [n for n in os.listdir(isolated_tmp) if n.startswith('his-mcp-install')]
        self.assertEqual(leaked_ok, [], f'Temp dir was not cleaned by Python shutil.rmtree: {leaked_ok}')

        # Failing run under hostile rm MUST preserve non-zero exit code and still clean temp dir
        dead_port = _get_closed_localhost_port()
        p_fail = self._run_sh(
            home_sd,
            extra_env={
                'PATH': safe_del_bin + os.pathsep + os.environ.get('PATH', ''),
                'TMPDIR': isolated_tmp + '/',
                'HIS_MCP_BASE_URL': f'http://127.0.0.1:{dead_port}/static/downloads/dfhis',
            },
        )
        self.assertNotEqual(p_fail.returncode, 0)
        leaked_fail = [n for n in os.listdir(isolated_tmp) if n.startswith('his-mcp-install')]
        self.assertEqual(leaked_fail, [], f'Temp dir leaked on failure run: {leaked_fail}')

    def test_12_his_plugin_dev_node_missing_degradation_and_require_node_fail_closed(self):
        # Simulate machine without Node 18+ by pointing --node-cmd to a fake old/missing binary
        fake_old_node = os.path.join(self.tmp, 'fake_node_16')
        with open(fake_old_node, 'w', encoding='utf-8') as f:
            f.write('#!/bin/sh\nexit 2\n')
        os.chmod(fake_old_node, 0o755)

        # A) Default mode (HIS_MCP_REQUIRE_NODE=0): deploys his-plugin-dev skill files, prints skipped-no-node18,
        #    keeps desktop-cua & his-remote-ops passing (rc=0)
        home_deg = os.path.join(self.tmp, 'home_no_node_deg')
        os.makedirs(os.path.join(home_deg, '.workbuddy'), exist_ok=True)
        r_deg = self._run_sh(
            home_deg,
            extra_env={'HIS_MCP_NODE_BIN': fake_old_node},
            cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path, '--targets', 'workbuddy'],
        )
        out_deg = r_deg.stdout.decode('utf-8', 'replace')
        err_deg = r_deg.stderr.decode('utf-8', 'replace')
        self.assertEqual(r_deg.returncode, 0, f'STDOUT:\n{out_deg}\nSTDERR:\n{err_deg}')
        self.assertIn('his-plugin-dev: skipped-no-node18', out_deg)
        self.assertIn('desktop-cua   : 握手成功', out_deg)
        self.assertIn('his-remote-ops: 握手成功', out_deg)
        # Skill files MUST still be deployed to canonical & client skills dir even when Node 18+ is absent
        self.assertTrue(os.path.isfile(os.path.join(home_deg, '.agents', 'skills', 'his-plugin-dev', 'SKILL.md')))
        self.assertTrue(os.path.isfile(os.path.join(home_deg, '.workbuddy', 'skills', 'his-plugin-dev', 'SKILL.md')))
        with open(os.path.join(home_deg, '.workbuddy', 'mcp.json'), encoding='utf-8') as f:
            mcps_deg = json.load(f)['mcpServers']
        self.assertIn('desktop-cua', mcps_deg)
        self.assertIn('his-remote-ops', mcps_deg)
        self.assertNotIn('his-plugin-dev', mcps_deg)

        # B) Strict mode (HIS_MCP_REQUIRE_NODE=1 / --require-node): MUST Fail-Closed with non-zero exit code
        home_req = os.path.join(self.tmp, 'home_no_node_req')
        os.makedirs(os.path.join(home_req, '.workbuddy'), exist_ok=True)
        r_req = self._run_sh(
            home_req,
            extra_env={'HIS_MCP_NODE_BIN': fake_old_node, 'HIS_MCP_REQUIRE_NODE': '1'},
            cli_args=['--zip-path', self.zip_path, '--manifest-path', self.manifest_path, '--targets', 'workbuddy'],
        )
        out_req = r_req.stdout.decode('utf-8', 'replace')
        self.assertNotEqual(r_req.returncode, 0, f'Expected non-zero rc when HIS_MCP_REQUIRE_NODE=1:\n{out_req}')
        self.assertIn('his-plugin-dev: skipped-no-node18', out_req)
        self.assertIn('HIS_MCP_REQUIRE_NODE=1', out_req)


if __name__ == '__main__':
    unittest.main(verbosity=2)

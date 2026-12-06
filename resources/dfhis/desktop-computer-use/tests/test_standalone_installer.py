#!/usr/bin/env python3
"""End-to-end tests for cross-platform standalone installer `install-his-mcp.{sh,ps1}`."""
import ast
import hashlib
import http.server
import json
import os
import socket
import socketserver
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
import zipfile

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(TESTS_DIR)
DFHIS_ROOT = os.path.dirname(SKILL_DIR)
SCRIPTS_DIR = os.path.join(SKILL_DIR, 'scripts')
SH_SCRIPT = os.path.join(SCRIPTS_DIR, 'install-his-mcp.sh')
PS_SCRIPT = os.path.join(SCRIPTS_DIR, 'install-his-mcp.ps1')
DEPLOY_DOC = os.path.join(SKILL_DIR, 'references', 'team-standalone-deploy.md')
PSCHECK_SCRIPT = os.path.join(DFHIS_ROOT, 'todesk-remote-terminal', 'scripts', 'pscheck.py')
SKIP_NAMES = {'__pycache__', '.DS_Store', '.bundle-manifest.json', '.keepers.local.md'}


def _build_real_pack(out_dir, tamper_sha=False, drop_manifest_file_from_zip=None, extra_zip_entries=None, add_symlink_entry=False):
    """Package real `desktop-computer-use` & `todesk-remote-terminal` skills into zip + manifest."""
    zip_path = os.path.join(out_dir, 'dfhis-skill-pack.zip')
    manifest_path = os.path.join(out_dir, 'dfhis-skill-pack.json')
    manifest_files = []

    with zipfile.ZipFile(zip_path, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for skill_name in ('desktop-computer-use', 'todesk-remote-terminal'):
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
            [sys.executable, '-I', '-X', 'utf8', PSCHECK_SCRIPT, PS_SCRIPT],
            capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(p_ps.returncode, 0, p_ps.stdout + p_ps.stderr)
        with open(PS_SCRIPT, 'rb') as f:
            ps_raw = f.read()
        self.assertFalse(ps_raw.startswith(b'\xef\xbb\xbf'))
        ps_txt = ps_raw.decode('ascii')
        self.assertIn('Tls12', ps_txt)
        self.assertNotIn('-NoProxy', ps_txt)

        # 3) Embedded Python engine AST is 100% identical between .sh and .ps1
        sh_engine = _extract_embedded_py_from_sh(SH_SCRIPT)
        ps_engine = _extract_embedded_py_from_ps1(PS_SCRIPT)
        self.assertEqual(ast.dump(ast.parse(sh_engine)), ast.dump(ast.parse(ps_engine)))

        # 4) Deployment doc exists, uses correct brand spelling, covers LAN/EXT & Windows boundary
        self.assertTrue(os.path.isfile(DEPLOY_DOC))
        with open(DEPLOY_DOC, 'r', encoding='utf-8') as f:
            doc = f.read()
        self.assertIn('东昉医疗', doc)
        self.assertNotIn('东方医疗', doc)
        self.assertIn('http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.sh', doc)
        self.assertIn('https://bot-direct.dfounder.cn/static/downloads/dfhis/install-his-mcp.ps1', doc)
        self.assertIn('/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/dfhis', doc)
        self.assertIn('%USERPROFILE%', doc)
        self.assertIn('%APPDATA%', doc)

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

            # Verify fallback to external + Range 206 probe + both MCP stdio handshakes succeeded
            self.assertIn('probe HTTP 206', out)
            self.assertIn('desktop-cua   : 握手成功', out)
            self.assertIn('his-remote-ops: 握手成功', out)
            self.assertIn('东昉医疗 HIS 双 MCP 独立部署体检报告', out)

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


if __name__ == '__main__':
    unittest.main(verbosity=2)

#!/usr/bin/env python3
"""Unit tests for `his-plugin-dev/scripts/register_mcp.py` (9-client matrix & cross-platform Node >= 18)."""
import importlib.util
import json
import os
import stat
import sys
import tempfile
import unittest
from unittest import mock

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(TESTS_DIR)
REG_SCRIPT = os.path.join(SKILL_DIR, 'scripts', 'register_mcp.py')
MCP_SERVER = os.path.join(SKILL_DIR, 'scripts', 'mcp_server.mjs')

spec = importlib.util.spec_from_file_location('his_plugin_dev_register_mcp', REG_SCRIPT)
reg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reg)


class TestHisPluginDevRegistrar(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.home = self.td.name
        self.node_bin = reg.resolve_node_command()
        self.assertTrue(self.node_bin, 'Node >= 18 must be present on test host')

    def tearDown(self):
        self.td.cleanup()

    def test_01_nine_client_matrix_idempotency_and_backups(self):
        for d in ('.gemini', '.claude', '.codex', '.cursor', '.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
            os.makedirs(os.path.join(self.home, d), exist_ok=True)

        # Pre-seed existing files to verify backup creation (0700 dir / 0600 file) & preservation of sibling keys
        qoder_path = os.path.join(self.home, '.qoder', 'settings.json')
        with open(qoder_path, 'w', encoding='utf-8') as f:
            json.dump({'model': 'qwen3-coder', 'mcpServers': {'his': {'url': 'http://127.0.0.1:9020/mcp'}}}, f)

        codex_path = os.path.join(self.home, '.codex', 'config.toml')
        with open(codex_path, 'w', encoding='utf-8') as f:
            f.write('model = "gpt-5"\n\n[mcp_servers.his]\nurl = "http://127.0.0.1:9020/mcp"\n')

        r1 = reg.sync_all_targets(self.home, node_cmd=self.node_bin, server_script=MCP_SERVER)
        self.assertTrue(r1['ok'], r1)
        self.assertTrue(r1['changedAny'])
        self.assertEqual(len(r1['targets']), 9)

        # Second call is 100% idempotent
        r2 = reg.sync_all_targets(self.home, node_cmd=self.node_bin, server_script=MCP_SERVER)
        self.assertTrue(r2['ok'], r2)
        self.assertFalse(r2['changedAny'])
        self.assertTrue(all(t['status'] == 'already-current' for t in r2['targets']))

        # Verify schemas per client
        with open(os.path.join(self.home, '.gemini', 'config', 'mcp_config.json'), encoding='utf-8') as f:
            agy = json.load(f)['mcpServers']['his-plugin-dev']
        self.assertEqual(agy['timeoutSeconds'], 300)
        self.assertTrue(agy['eager'])
        self.assertEqual(agy['command'], self.node_bin)
        self.assertEqual(agy['args'], [os.path.abspath(MCP_SERVER)])

        with open(os.path.join(self.home, '.claude.json'), encoding='utf-8') as f:
            cl = json.load(f)['mcpServers']['his-plugin-dev']
        self.assertEqual(cl['type'], 'stdio')

        with open(os.path.join(self.home, '.codebuddy', '.mcp.json'), encoding='utf-8') as f:
            cb = json.load(f)['mcpServers']['his-plugin-dev']
        self.assertEqual(cb['type'], 'stdio')
        self.assertEqual(cb['env'], {})

        with open(qoder_path, encoding='utf-8') as f:
            qd = json.load(f)
        self.assertEqual(qd['model'], 'qwen3-coder')
        self.assertIn('his', qd['mcpServers'])
        self.assertIn('his-plugin-dev', qd['mcpServers'])

        # Backup dir permissions 0700 and backup files 0600 on POSIX
        bdir = os.path.join(self.home, '.cache', 'his-mcp-backups')
        self.assertTrue(os.path.isdir(bdir))
        if os.name != 'nt':
            self.assertEqual(stat.S_IMODE(os.stat(bdir).st_mode), 0o700)
            bfiles = os.listdir(bdir)
            self.assertGreaterEqual(len(bfiles), 2)
            for bf in bfiles:
                self.assertEqual(stat.S_IMODE(os.stat(os.path.join(bdir, bf)).st_mode), 0o600)

    def test_02_no_fake_dirs_for_uninstalled_clients_and_fail_closed_on_corrupted_configs(self):
        # Empty home: MUST NOT create any client directory
        r_empty = reg.sync_all_targets(self.home, node_cmd=self.node_bin, server_script=MCP_SERVER)
        self.assertTrue(r_empty['ok'])
        self.assertFalse(r_empty['changedAny'])
        self.assertTrue(all(t['status'] == 'skipped-not-installed' for t in r_empty['targets']))
        self.assertEqual(os.listdir(self.home), [])

        # Corrupted JSON & corrupted TOML MUST Fail-Closed without overwriting
        os.makedirs(os.path.join(self.home, '.workbuddy'), exist_ok=True)
        os.makedirs(os.path.join(self.home, '.codex'), exist_ok=True)
        wb_p = os.path.join(self.home, '.workbuddy', 'mcp.json')
        cx_p = os.path.join(self.home, '.codex', 'config.toml')
        with open(wb_p, 'w', encoding='utf-8') as f:
            f.write('{ broken json')
        with open(cx_p, 'w', encoding='utf-8') as f:
            f.write('[mcp_servers.broken\ncommand = "unterminated\n')

        r_bad = reg.sync_all_targets(self.home, node_cmd=self.node_bin, server_script=MCP_SERVER, targets='workbuddy,codex')
        self.assertFalse(r_bad['ok'])
        with open(wb_p, encoding='utf-8') as f:
            self.assertEqual(f.read(), '{ broken json')
        with open(cx_p, encoding='utf-8') as f:
            self.assertIn('[mcp_servers.broken', f.read())

    def test_03_orca_managed_and_targets_mutual_exclusion(self):
        for d in ('.gemini', '.workbuddy', '.qoder'):
            os.makedirs(os.path.join(self.home, d), exist_ok=True)

        r_conflict = reg.sync_all_targets(self.home, node_cmd=self.node_bin, server_script=MCP_SERVER, orca_managed=True, targets='qoder')
        self.assertFalse(r_conflict['ok'])

        r_orca = reg.sync_all_targets(self.home, node_cmd=self.node_bin, server_script=MCP_SERVER, orca_managed=True)
        self.assertTrue(r_orca['ok'])
        self.assertEqual(len(r_orca['targets']), 2)
        self.assertFalse(os.path.exists(os.path.join(self.home, '.workbuddy', 'mcp.json')))
        self.assertFalse(os.path.exists(os.path.join(self.home, '.qoder', 'settings.json')))

    def test_04_windows_apps_stub_rejection_node18_threshold_and_toml_escaping(self):
        self.assertTrue(reg.is_windows_store_stub(r'C:\Users\dev\AppData\Local\Microsoft\WindowsApps\node.exe'))
        self.assertFalse(reg.is_windows_store_stub(r'C:\Program Files\nodejs\node.exe'))

        r_stub = reg.sync_all_targets(
            self.home,
            node_cmd=r'C:\Users\dev\AppData\Local\Microsoft\WindowsApps\node.exe',
            server_script=MCP_SERVER,
        )
        self.assertFalse(r_stub['ok'])
        self.assertIn('WindowsApps', r_stub['error'])

        # Simulate Windows node discovery: ignores Node 16 and selects Node 20 over Node 18
        def fake_probe(cand):
            if 'v16' in cand:
                return {'path': cand, 'version': (16, 20, 0)}
            if 'v18' in cand:
                return {'path': cand, 'version': (18, 19, 1)}
            if 'v20' in cand:
                return {'path': cand, 'version': (20, 12, 0)}
            return None

        with mock.patch.object(
            reg,
            '_windows_node_candidates',
            return_value=[(1, [r'C:\nvm\v16\node.exe', r'C:\nvm\v18\node.exe', r'C:\nvm\v20\node.exe'])],
        ):
            picked = reg.resolve_node_command(is_windows=True, probe_fn=fake_probe)
            self.assertEqual(picked, r'C:\nvm\v20\node.exe')

        # Windows spaces + backslashes + single quote TOML round-trip
        sec = reg.render_codex_section(r'C:\Program Files\nodejs\node.exe', r"C:\Users\Dev's PC\mcp_server.mjs")
        ok, err = reg._validate_toml_text(sec)
        self.assertTrue(ok, f'TOML validation failed: {err}\n{sec}')

    def test_05_explicit_node_cmd_rejects_old_node_and_non_runnable_path(self):
        os.makedirs(os.path.join(self.home, '.gemini'), exist_ok=True)

        # Reject explicit Node < 18.0.0
        r_old = reg.sync_all_targets(
            self.home,
            node_cmd='/opt/node16/bin/node',
            server_script=MCP_SERVER,
            probe_fn=lambda cand: {'path': cand, 'version': (16, 20, 2)},
        )
        self.assertFalse(r_old['ok'])
        self.assertIn('below required Node.js >= 18.0.0', r_old['error'])

        # Reject nonexistent / non-runnable explicit --node-cmd
        r_missing = reg.sync_all_targets(
            self.home,
            node_cmd='/nonexistent/his-plugin-dev/fake-node',
            server_script=MCP_SERVER,
        )
        self.assertFalse(r_missing['ok'])
        self.assertIn('not a runnable Node.js binary', r_missing['error'])

        # Accept explicit Node >= 18.0.0
        r_ok = reg.sync_all_targets(
            self.home,
            node_cmd=self.node_bin,
            server_script=MCP_SERVER,
            targets='antigravity',
        )
        self.assertTrue(r_ok['ok'], r_ok)


if __name__ == '__main__':
    unittest.main(verbosity=2)

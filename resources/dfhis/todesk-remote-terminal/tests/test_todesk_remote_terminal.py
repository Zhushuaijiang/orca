#!/usr/bin/env python3
"""Comprehensive offline unit tests for Orca's built-in `his-remote-ops` MCP & `todesk-remote-terminal` skill."""
import base64
import hashlib
import hmac
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(TESTS_DIR)
SCRIPTS_DIR = os.path.join(SKILL_DIR, 'scripts')
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import build_pg_probe  # noqa: E402
import hospital_env_runner  # noqa: E402
import mcp_server  # noqa: E402
import pscheck  # noqa: E402
import todesk_exec  # noqa: E402


# ---------------- Minimal Local PostgreSQL v3 Wire Mock Server ----------------

def _pg_msg(msg_type, body):
    return msg_type + struct.pack('!I', 4 + len(body)) + body


def _pg_row_desc(col_names):
    parts = [struct.pack('!H', len(col_names))]
    for name in col_names:
        parts.append(name.encode('utf-8') + b'\x00' + (b'\x00' * 18))
    return _pg_msg(b'T', b''.join(parts))


def _pg_data_row(values):
    parts = [struct.pack('!H', len(values))]
    for val in values:
        if val is None:
            parts.append(struct.pack('!i', -1))
        else:
            raw = str(val).encode('utf-8')
            parts.append(struct.pack('!i', len(raw)) + raw)
    return _pg_msg(b'D', b''.join(parts))


class MockPgV3Server:
    """In-process TCP PostgreSQL v3 protocol mock supporting Cleartext, MD5, and SCRAM-SHA-256."""

    def __init__(self, auth_mode='scram', password='test_pg_password', user='ro_user', rows=None, drop_on_select=False):
        self.auth_mode = auth_mode
        self.password = password
        self.user = user
        self.drop_on_select = drop_on_select
        self.rows = rows if rows is not None else [
            ('1', '正常中文值'),
            ('2', None),
            ('3', '第三行'),
        ]
        self.received_queries = []
        self.auth_verified = False
        self._srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind(('127.0.0.1', 0))
        self.port = self._srv.getsockname()[1]
        self._srv.listen(2)
        self._thread = threading.Thread(target=self._serve_once, daemon=True)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            self._srv.close()
        except OSError:
            pass
        self._thread.join(timeout=3)

    @staticmethod
    def _recv_exact(conn, n):
        buf = b''
        while len(buf) < n:
            chunk = conn.recv(n - len(buf))
            if not chunk:
                raise EOFError('client closed')
            buf += chunk
        return buf

    def _serve_once(self):
        self._srv.settimeout(5)
        try:
            conn, _ = self._srv.accept()
        except OSError:
            return
        with conn:
            conn.settimeout(5)
            # Startup packet: length + protocol 196608 + params
            ln = struct.unpack('!I', self._recv_exact(conn, 4))[0]
            _startup = self._recv_exact(conn, ln - 4)

            if self.auth_mode == 'cleartext':
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 3)))
                t = self._recv_exact(conn, 1)
                ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                body = self._recv_exact(conn, ml - 4)
                assert t == b'p' and body.rstrip(b'\x00').decode('utf-8') == self.password
                self.auth_verified = True
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 0)))
            elif self.auth_mode == 'md5':
                salt = b'\x11\x22\x33\x44'
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 5) + salt))
                t = self._recv_exact(conn, 1)
                ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                body = self._recv_exact(conn, ml - 4)
                h1 = hashlib.md5((self.password + self.user).encode('utf-8')).hexdigest().encode('ascii')
                expected = ('md5' + hashlib.md5(h1 + salt).hexdigest()).encode('ascii')
                assert t == b'p' and body.rstrip(b'\x00') == expected
                self.auth_verified = True
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 0)))
            elif self.auth_mode == 'scram':
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 10) + b'SCRAM-SHA-256\x00\x00'))
                t = self._recv_exact(conn, 1)
                ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                body = self._recv_exact(conn, ml - 4)
                assert t == b'p' and body.startswith(b'SCRAM-SHA-256\x00')
                cf_len = struct.unpack('!I', body[14:18])[0]
                c_first = body[18:18 + cf_len].decode('utf-8')
                c_bare = c_first[3:]
                c_nonce = c_bare.split('r=', 1)[1]
                r_full = c_nonce + 'srvnonce99'
                salt_raw = b'0123456789abcdef'
                salt_b64 = base64.b64encode(salt_raw).decode('ascii')
                iters = 4096
                s_first = f'r={r_full},s={salt_b64},i={iters}'
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 11) + s_first.encode('utf-8')))

                t2 = self._recv_exact(conn, 1)
                ml2 = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                c_final = self._recv_exact(conn, ml2 - 4).decode('utf-8')
                assert t2 == b'p'
                c_no_proof, proof_b64 = c_final.rsplit(',p=', 1)
                salted = hashlib.pbkdf2_hmac('sha256', self.password.encode('utf-8'), salt_raw, iters)
                ck = hmac.new(salted, b'Client Key', hashlib.sha256).digest()
                sk = hashlib.sha256(ck).digest()
                auth_msg = f'{c_bare},{s_first},{c_no_proof}'.encode('utf-8')
                csig = hmac.new(sk, auth_msg, hashlib.sha256).digest()
                expected_proof = base64.b64encode(bytes(a ^ b for a, b in zip(ck, csig))).decode('ascii')
                assert proof_b64 == expected_proof
                self.auth_verified = True
                srv_key = hmac.new(salted, b'Server Key', hashlib.sha256).digest()
                srv_sig = base64.b64encode(hmac.new(srv_key, auth_msg, hashlib.sha256).digest()).decode('ascii')
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 12) + f'v={srv_sig}'.encode('utf-8')))
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 0)))
            else:
                self.auth_verified = True
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 0)))

            conn.sendall(_pg_msg(b'Z', b'I'))

            while True:
                try:
                    t = self._recv_exact(conn, 1)
                except EOFError:
                    break
                ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                body = self._recv_exact(conn, ml - 4)
                if t == b'X':
                    break
                if t == b'Q':
                    sql = body.rstrip(b'\x00').decode('utf-8')
                    self.received_queries.append(sql)
                    if sql.upper().startswith('SELECT'):
                        if self.drop_on_select:
                            conn.close()
                            return
                        conn.sendall(_pg_row_desc(['id', 'name']))
                        for row in self.rows:
                            conn.sendall(_pg_data_row(row))
                    conn.sendall(_pg_msg(b'C', b'OK\x00'))
                    conn.sendall(_pg_msg(b'Z', b'I'))


# ---------------- Unit Test Cases ----------------

class TestQrunAndClipboardChannel(unittest.TestCase):
    def test_qrun_command_generation_and_tdexec_decode(self):
        cmd = todesk_exec.get_qrun_command()
        self.assertTrue(cmd.startswith('powershell -NoProfile -NonInteractive -EncodedCommand '))
        decoded = base64.b64decode(cmd.split()[-1]).decode('utf-16-le')
        self.assertIn('Get-Clipboard -Raw', decoded)
        self.assertIn('#TDEXEC:', decoded)
        self.assertIn('Set-Clipboard', decoded)

        raw_ps = "Write-Output '东昉医疗-OK'"
        encoded = todesk_exec.encode_tdexec_payload(raw_ps)
        self.assertTrue(encoded.startswith('#TDEXEC:'))
        self.assertEqual(todesk_exec.decode_tdexec_payload(encoded), raw_ps)

        with self.assertRaises(ValueError):
            todesk_exec.decode_tdexec_payload('plain text without prefix')

    def test_clipboard_wrapper_markers_truncation_and_extract(self):
        tok = '0123456789ab'
        wrapped = todesk_exec.build_clipboard_wrapper_ps1(
            command="Write-Output 'hello'",
            token=tok,
            max_chars=1024,
            utf8_native=True,
            also_print=True,
        )
        self.assertEqual(pscheck.check_text(wrapped.encode('utf-8')), [])
        self.assertIn('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8', wrapped)
        self.assertIn('$OutputEncoding = [System.Text.Encoding]::UTF8', wrapped)
        self.assertIn('if ($__out.Length -gt 1024)', wrapped)
        self.assertIn('Set-Clipboard -Value $__payload', wrapped)
        self.assertIn('$__payload | clip.exe', wrapped)
        self.assertIn('Write-Output $__out', wrapped)

        # Outgoing #TDEXEC: payload must never contain raw marker (prevents self-matching)
        td_payload = todesk_exec.build_tdexec_clipboard_payload("Write-Output 'x'", tok)
        self.assertNotIn(f'__TDB_{tok}__', td_payload)

        found, rc, body = todesk_exec.extract_clipboard_result(
            f'prefix\r\n__TDB_{tok}__\r\n__TDX_{tok}__:7\r\nlineA\r\n中文行\r\n__TDE_{tok}__\r\nsuffix',
            tok,
        )
        self.assertTrue(found)
        self.assertEqual(rc, 7)
        self.assertEqual(body, 'lineA\n中文行')

        not_found, _, _ = todesk_exec.extract_clipboard_result(f'__TDB_{tok}__\npartial only', tok)
        self.assertFalse(not_found)

    def test_wait_for_clipboard_result_polls_and_times_out(self):
        tok = 'abcdef123456'
        snapshots = iter([
            'unrelated clipboard',
            f'__TDB_{tok}__\n__TDX_{tok}__:0\nDONE_OK\n__TDE_{tok}__',
        ])
        rc, out = todesk_exec.wait_for_clipboard_result(
            tok, timeout_sec=2.0, poll_interval=0.01, reader=lambda: next(snapshots)
        )
        self.assertEqual((rc, out), (0, 'DONE_OK'))

        with self.assertRaises(TimeoutError):
            todesk_exec.wait_for_clipboard_result(tok, timeout_sec=0.2, poll_interval=0.02, reader=lambda: 'stale')

    def test_clipboard_channel_restores_cursor_focus_and_clipboard_in_finally(self):
        best_win = {'windowId': 101, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '医院A'}
        geom = todesk_exec.compute_safe_geometry(best_win)
        with mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'get_frontmost_app', return_value='Terminal'), \
             mock.patch.object(todesk_exec, 'get_mouse_position', return_value=(42.0, 88.0)), \
             mock.patch.object(todesk_exec, 'get_clipboard_bytes', return_value=b'original-clip'), \
             mock.patch.object(todesk_exec, 'paste_and_enter_sequence', return_value=(0, True)), \
             mock.patch.object(todesk_exec, 'wait_for_clipboard_result', side_effect=TimeoutError('timeout')), \
             mock.patch.object(todesk_exec, 'restore_mouse_position') as mock_restore_mouse, \
             mock.patch.object(todesk_exec, 'set_clipboard_bytes') as mock_set_clip, \
             mock.patch.object(todesk_exec, 'restore_frontmost_app') as mock_restore_app:
            res = todesk_exec.execute_clipboard_channel(
                command="Write-Output 'hi'",
                mode='clipboard',
                timeout_sec=0.2,
                activate=True,
                restore_focus=True,
                restore_clipboard=True,
            )
            self.assertFalse(res['ok'])
            self.assertEqual(res['stage'], 'clipboard_timeout')
            mock_restore_mouse.assert_called_with((42.0, 88.0))
            mock_set_clip.assert_called_with(b'original-clip')
            mock_restore_app.assert_called_with('Terminal')

    def test_qrun_forbids_secrets_and_cli_secret_env_validation_and_redaction(self):
        # 1) Direct execute_clipboard_channel rejects secret over QRUN
        res_qrun = todesk_exec.execute_clipboard_channel(
            command="Write-Output 'ok'",
            mode='qrun',
            secret_value='TopSecretPw',
        )
        self.assertFalse(res_qrun['ok'])
        self.assertEqual(res_qrun['stage'], 'secret_qrun_forbidden')
        self.assertIn('SECRET_QRUN_FORBIDDEN', res_qrun['error'])

        # 2) CLI cmd_run_ps validates --secret-env in clipboard/qrun and redacts output/errors
        with tempfile.TemporaryDirectory() as td:
            ps1_path = os.path.join(td, 'ok.ps1')
            with open(ps1_path, 'w', encoding='ascii') as f:
                f.write("Write-Output 'OK'\n")
            base_args = {
                'script': ps1_path,
                'output_prefix': os.path.join(td, 'out'),
                'window_id': None,
                'click_x': None,
                'click_y': None,
                'rect': None,
                'auto_window': True,
                'window_title': None,
                'secret_var': 'sec',
                'wait_ms': 1000,
                'activate': False,
                'utf8_native': False,
                'timeout': 5.0,
                'max_chars': 200000,
                'btn_x': 62.0,
                'btn_y': 16.0,
                'sync_delay': 0.1,
            }
            # Missing env var -> rc=2
            ns_missing = todesk_exec.argparse.Namespace(**base_args, transport='clipboard', secret_env='_NONEXISTENT_TD_SEC')
            with mock.patch('sys.stderr', new_callable=lambda: __import__('io').StringIO()) as err_buf:
                rc = todesk_exec.cmd_run_ps(ns_missing)
                self.assertEqual(rc, 2)
                self.assertIn('Missing or invalid', err_buf.getvalue())

            # Secret + qrun -> rc=2 with SECRET_QRUN_FORBIDDEN
            ns_qrun = todesk_exec.argparse.Namespace(**base_args, transport='qrun', secret_env='_TEST_TD_SEC')
            with mock.patch.dict(os.environ, {'_TEST_TD_SEC': 'SuperSecret!1'}), \
                 mock.patch('sys.stderr', new_callable=lambda: __import__('io').StringIO()) as err_buf:
                rc = todesk_exec.cmd_run_ps(ns_qrun)
                self.assertEqual(rc, 2)
                self.assertIn('SECRET_QRUN_FORBIDDEN', err_buf.getvalue())

            # Secret + clipboard -> error & output redacted
            ns_clip = todesk_exec.argparse.Namespace(**base_args, transport='clipboard', secret_env='_TEST_TD_SEC')
            with mock.patch.dict(os.environ, {'_TEST_TD_SEC': 'SuperSecret!1'}), \
                 mock.patch.object(
                     todesk_exec,
                     'execute_clipboard_channel',
                     return_value={'ok': False, 'error': 'boom SuperSecret!1 leaked'},
                 ), \
                 mock.patch('sys.stderr', new_callable=lambda: __import__('io').StringIO()) as err_buf:
                rc = todesk_exec.cmd_run_ps(ns_clip)
                self.assertEqual(rc, 2)
                self.assertNotIn('SuperSecret!1', err_buf.getvalue())
                self.assertIn('***REDACTED***', err_buf.getvalue())


class TestWindowRankingAndAxActivationPoint(unittest.TestCase):
    def test_ax_activation_point_excludes_remote_desktop_gui_window(self):
        cg_wins = [
            {'windowId': 1, 'zIndex': 0, 'layer': 0, 'x': 0, 'y': 25, 'width': 1440, 'height': 900, 'title': '海宁医院'},
            {'windowId': 2, 'zIndex': 1, 'layer': 0, 'x': 240, 'y': 140, 'width': 880, 'height': 620, 'title': '海宁医院'},
            {'windowId': 3, 'zIndex': 2, 'layer': 0, 'x': 400, 'y': 300, 'width': 640, 'height': 520, 'title': '[海宁医院]的终端'},
            {'windowId': 4, 'zIndex': 3, 'layer': 0, 'x': 50, 'y': 50, 'width': 900, 'height': 568, 'title': 'ToDesk'},
        ]
        ax_wins = [
            {'title': '海宁医院', 'subrole': 'AXStandardWindow', 'minimized': False, 'axMain': False,
             'x': 0, 'y': 25, 'width': 1440, 'height': 900, 'apX': -99999, 'apY': -99999, 'apInside': False},
            {'title': '海宁医院', 'subrole': 'AXStandardWindow', 'minimized': False, 'axMain': True,
             'x': 240, 'y': 140, 'width': 880, 'height': 620, 'apX': 280, 'apY': 160, 'apInside': True},
            {'title': '[海宁医院]的终端', 'subrole': 'AXStandardWindow', 'minimized': False, 'axMain': False,
             'x': 400, 'y': 300, 'width': 640, 'height': 520, 'apX': 420, 'apY': 320, 'apInside': True},
        ]
        merged = todesk_exec.merge_ax_metadata(cg_wins, ax_wins)
        best = todesk_exec.select_best_window(merged)
        self.assertIsNotNone(best)
        self.assertEqual(best['windowId'], 2)
        self.assertTrue(best['apInside'])

        # Remote Desktop GUI window alone (apInside=False) must be rejected
        only_rdp = [merged[0], merged[3]]
        self.assertIsNone(todesk_exec.select_best_window(only_rdp))

        # Minimized terminal must be rejected
        minimized_term = dict(merged[1], minimized=True)
        self.assertNotEqual(todesk_exec.select_best_window([merged[0], minimized_term, merged[2]])['windowId'], 2)


class TestAutoTransportFallbackAndRedaction(unittest.TestCase):
    def test_auto_transport_falls_back_to_ocr_on_clipboard_timeout_and_redacts(self):
        secret = 'TopSecret#Hospital99'
        with mock.patch.object(todesk_exec, 'get_frontmost_app', return_value='Code'), \
             mock.patch.object(todesk_exec, 'restore_frontmost_app') as mock_restore, \
             mock.patch.object(
                 todesk_exec,
                 'execute_clipboard_channel',
                 return_value={'ok': False, 'stage': 'clipboard_timeout', 'transport_used': 'clipboard', 'error': 'timeout'},
             ) as mock_clip, \
             mock.patch.object(
                 mcp_server,
                 '_passive_capture_and_ocr',
                 return_value={
                     'ok': True,
                     'transport_used': 'ocr',
                     'ocrOk': True,
                     'ocrEngine': 'macos-vision',
                     'endMarkerSeen': True,
                     'passivePolls': 0,
                     'terminalText': 'BEGIN 123456\nOK\nEND 123456',
                 },
             ) as mock_ocr:
            res = mcp_server.execute_ps_and_ocr(
                ps1_content="Write-Output 'BEGIN 123456'\nWrite-Output 'END 123456'\n",
                extra_secrets=[secret],
                transport='auto',
                run_tag='123456',
            )
            self.assertTrue(res['ok'])
            self.assertEqual(res['transport_used'], 'ocr')
            self.assertEqual(res['fallback_from'], 'clipboard')
            self.assertEqual(res['fallback_reason'], 'clipboard_timeout')
            mock_clip.assert_called_once()
            self.assertTrue(mock_clip.call_args.kwargs['also_print'])
            mock_ocr.assert_called_once()
            mock_restore.assert_called_once_with('Code')

    def test_clipboard_output_is_strictly_redacted(self):
        secret = 'HospitalPass!2026'
        leaked_output = f'BEGIN 111111\npass={secret} Authorization: Bearer eyJhbGciOiJIUzI1NiJ9\nEND 111111'
        with mock.patch.object(todesk_exec, 'get_frontmost_app', return_value='Code'), \
             mock.patch.object(todesk_exec, 'restore_frontmost_app'), \
             mock.patch.object(
                 todesk_exec,
                 'execute_clipboard_channel',
                 return_value={'ok': True, 'transport_used': 'clipboard', 'exitCode': 0, 'output': leaked_output},
             ):
            res = mcp_server.execute_ps_and_ocr(
                ps1_content="Write-Output 'OK'\n",
                extra_secrets=[secret],
                transport='auto',
                run_tag='111111',
            )
            self.assertTrue(res['ok'])
            self.assertEqual(res['transport_used'], 'clipboard')
            self.assertNotIn(secret, res['terminalText'])
            self.assertNotIn('eyJhbGciOiJIUzI1NiJ9', res['terminalText'])
            self.assertIn('***REDACTED***', res['terminalText'])

    def test_cleanup_and_secret_tools_reject_qrun_and_top_level_exception_redacts(self):
        # 1) todesk_cleanup rejects qrun
        res_clean, is_err = mcp_server.handle_todesk_cleanup({'transport': 'qrun'})
        self.assertTrue(is_err)
        self.assertIn('CLEANUP_UNSUPPORTED_TRANSPORT', res_clean['error'])

        # 2) Schema excludes qrun for cleanup and credential-bearing tools
        by_name = {t['name']: t for t in mcp_server.TOOLS}
        for name in ('todesk_cleanup', 'todesk_loki_query', 'todesk_pg_readonly', 'todesk_nacos_get'):
            self.assertNotIn('qrun', by_name[name]['inputSchema']['properties']['transport']['enum'])

        # 3) Runtime guard rejects secret + qrun in execute_ps_and_ocr
        res_sec = mcp_server.execute_ps_and_ocr(
            ps1_content="Write-Output 'OK'\n",
            secret_value='DbSecret99',
            transport='qrun',
        )
        self.assertFalse(res_sec['ok'])
        self.assertEqual(res_sec['stage'], 'secret_qrun_forbidden')

        # 4) Top-level JSON-RPC exception handler scrubs secrets from exception message
        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'env.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write('| loki地址 | http://10.0.0.10:3000 | admin | SecretCrashPw! |\n')
            with mock.patch.dict(
                mcp_server.TOOL_DISPATCH,
                {'todesk_status': mock.Mock(side_effect=RuntimeError('failed with SecretCrashPw! Authorization: Bearer abcdef123456'))},
            ):
                reply = mcp_server.handle_jsonrpc_message({
                    'jsonrpc': '2.0',
                    'id': 99,
                    'method': 'tools/call',
                    'params': {'name': 'todesk_status', 'arguments': {'env_md_path': md_path}},
                })
                txt = reply['result']['content'][0]['text']
                self.assertTrue(reply['result']['isError'])
                self.assertNotIn('SecretCrashPw!', txt)
                self.assertNotIn('abcdef123456', txt)
                self.assertIn('***REDACTED***', txt)

    def test_auto_transport_falls_back_to_ocr_when_multi_sql_exceeds_7900_conpty_cap(self):
        # Generate a multi-SQL PG probe with high-entropy aliases so clipboard-wrapped one-liner genuinely exceeds 7900 chars
        many_sqls = [
            f"SELECT {i} AS c_{hashlib.sha256(str(i).encode()).hexdigest()[:16]} FROM t_{i}"
            for i in range(60)
        ]
        pg_ps1 = build_pg_probe.build_ps1('10.0.0.11', 5000, 'df_zhushuju', 'df_his', many_sqls, 5, 'sec', raw_output=True)
        best_win = {'windowId': 301, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '医院C'}
        geom = todesk_exec.compute_safe_geometry(best_win)
        with mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'get_frontmost_app', return_value='Code'), \
             mock.patch.object(todesk_exec, 'get_mouse_position', return_value=(10.0, 20.0)), \
             mock.patch.object(todesk_exec, 'get_clipboard_bytes', return_value=b'orig'), \
             mock.patch.object(todesk_exec, 'restore_mouse_position'), \
             mock.patch.object(todesk_exec, 'set_clipboard_bytes'), \
             mock.patch.object(todesk_exec, 'restore_frontmost_app'), \
             mock.patch.object(
                 mcp_server,
                 '_execute_ps_ocr_only',
                 return_value={
                     'ok': True,
                     'transport_used': 'ocr',
                     'ocrOk': True,
                     'ocrEngine': 'macos-vision',
                     'endMarkerSeen': True,
                     'passivePolls': 0,
                     'terminalText': 'Q0_CNT=1',
                 },
             ) as mock_ocr:
            res = mcp_server.execute_ps_and_ocr(
                ps1_content=pg_ps1,
                secret_value='pw_test',
                transport='auto',
            )
            self.assertTrue(res['ok'], res)
            self.assertEqual(res['transport_used'], 'ocr')
            self.assertEqual(res['fallback_from'], 'clipboard')
            self.assertEqual(res['fallback_reason'], 'wrapper_size_limit')
            mock_ocr.assert_called_once()


class TestPgMultiRuntimeAndReadOnlyGuards(unittest.TestCase):
    def test_pg_probe_pscheck_wrapper_size_and_runtime_fallback_structure(self):
        ps1 = build_pg_probe.build_ps1(
            '10.0.0.11', 5000, 'df_zhushuju', 'df_his',
            ["SELECT canshuid, canshuzhi FROM df_zhushuju.gy_canshu WHERE canshuid LIKE '%自动执行%'"],
            12, 'sec', raw_output=True,
        )
        self.assertEqual(pscheck.check_text(ps1.encode('utf-8')), [])
        self.assertIn('REMOTE_PG_RUNTIME_NOT_FOUND', ps1)
        self.assertIn(r'C:\Program Files\nodejs\node.exe', ps1)
        self.assertIn('ZeroFreeBSTR', ps1)
        self.assertIn('Remove-Item Env:PG_PASS', ps1)

        # Must remain below ConPTY 7900-char cap even when wrapped with clipboard transport
        clip_ps1 = todesk_exec.build_clipboard_wrapper_ps1(ps1, 'a1b2c3d4e5f6', utf8_native=True, also_print=True)
        self.assertEqual(pscheck.check_text(clip_ps1.encode('utf-8')), [])
        wrapped, _ = todesk_exec.build_ps_wrapper(clip_ps1.encode('utf-8'))
        self.assertLess(len(wrapped), 7900)

    def test_readonly_sql_guard_blocks_mutations_escape_literals_and_nested_comments(self):
        for bad in (
            'DELETE FROM gy_canshu',
            'UPDATE gy_canshu SET canshuzhi = 1',
            'SELECT 1; DROP TABLE gy_canshu',
            'SELECT $$hidden$$',
            'SET default_transaction_read_only = off',
            'SELECT pg_terminate_backend(1)',
            # P0-1: PostgreSQL E'...' / U&'...' / backslash-quote escape bypasses
            "SELECT E'a\\''; ROLLBACK; SET default_transaction_read_only = off; DELETE FROM gy_canshu; -- '",
            "SELECT e'hello'",
            "SELECT U&'test'",
            'SELECT U&"ident"',
            "SELECT 'a\\''; DELETE FROM gy_canshu; -- '",
            # P0-1: Unterminated quotes and comments
            "SELECT 'unterminated string",
            'SELECT "unterminated ident',
            'SELECT /* unterminated block comment 1',
            # P0-1: Nested block comment attacks
            'SELECT /* /* nested unclosed */ DELETE FROM gy_canshu',
            'SELECT 1 /* /* nested */ */ ; DELETE FROM gy_canshu',
        ):
            with self.assertRaises(ValueError, msg=f'Should reject {bad}'):
                build_pg_probe.validate_readonly_sql(bad)

        # Quoted keywords inside standard string literals and properly closed nested comments remain allowed
        ok_sql = "SELECT 'UPDATE is just text' AS note -- DELETE comment"
        self.assertEqual(build_pg_probe.validate_readonly_sql(ok_sql), ok_sql)
        ok_nested = 'SELECT /* outer /* inner */ outer */ 1 AS ok'
        self.assertEqual(build_pg_probe.validate_readonly_sql(ok_nested), ok_nested)
        ok_ident = "SELECT name FROM demo WHERE code = 'O''Brien'"
        self.assertEqual(build_pg_probe.validate_readonly_sql(ok_ident), ok_ident)

    def test_node_pg_client_reports_error_on_mid_query_disconnect(self):
        with MockPgV3Server(auth_mode='md5', password='pg_pw_123', user='ro_user', drop_on_select=True) as srv:
            js_src = build_pg_probe.build_node_pg_client(
                '127.0.0.1', srv.port, 'ro_user', 'df_his', ['SELECT 1'], capped_max_rows=5
            )
            env = os.environ.copy()
            env['PG_PASS'] = 'pg_pw_123'
            proc = subprocess.run(
                ['node'],
                input=js_src, env=env, capture_output=True, encoding='utf-8', timeout=10,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn('Q0_ERR', proc.stdout)

    def test_python_and_node_pg_clients_against_mock_server_auth_and_readonly_tx(self):
        for auth_mode in ('cleartext', 'md5', 'scram'):
            # 1) Python 3 client
            with MockPgV3Server(auth_mode=auth_mode, password='pg_pw_123', user='ro_user') as srv:
                py_src = build_pg_probe.build_python_pg_client(
                    '127.0.0.1', srv.port, 'ro_user', 'df_his', ['SELECT id, name FROM demo'], capped_max_rows=2
                )
                env = os.environ.copy()
                env['PG_PASS'] = 'pg_pw_123'
                proc = subprocess.run(
                    [sys.executable, '-I', '-X', 'utf8', '-'],
                    input=py_src, env=env, capture_output=True, encoding='utf-8', timeout=10,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertTrue(srv.auth_verified, f'Python auth failed for {auth_mode}')
                self.assertEqual(srv.received_queries[0], 'SET default_transaction_read_only = on')
                self.assertIn('BEGIN TRANSACTION READ ONLY', srv.received_queries[1])
                self.assertIn("statement_timeout = '8000'", srv.received_queries[1])
                self.assertIn("lock_timeout = '2000'", srv.received_queries[1])
                self.assertEqual(srv.received_queries[2], 'SELECT id, name FROM demo')
                self.assertEqual(srv.received_queries[3], 'ROLLBACK')
                self.assertIn('Q0_CNT=3', proc.stdout)
                self.assertIn('Q0[0] id=1 | name=正常中文值', proc.stdout)
                self.assertIn('Q0[1] id=2 | name=None', proc.stdout)
                self.assertNotIn('Q0[2]', proc.stdout)

            # 2) Node.js fallback client (identical protocol, read-only guard, max_rows & UTF-8 output)
            with MockPgV3Server(auth_mode=auth_mode, password='pg_pw_123', user='ro_user') as srv:
                js_src = build_pg_probe.build_node_pg_client(
                    '127.0.0.1', srv.port, 'ro_user', 'df_his', ['SELECT id, name FROM demo'], capped_max_rows=2
                )
                env = os.environ.copy()
                env['PG_PASS'] = 'pg_pw_123'
                proc = subprocess.run(
                    ['node'],
                    input=js_src, env=env, capture_output=True, encoding='utf-8', timeout=10,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertTrue(srv.auth_verified, f'Node.js auth failed for {auth_mode}')
                self.assertEqual(srv.received_queries[0], 'SET default_transaction_read_only = on')
                self.assertIn('BEGIN TRANSACTION READ ONLY', srv.received_queries[1])
                self.assertIn("statement_timeout = '8000'", srv.received_queries[1])
                self.assertIn("lock_timeout = '2000'", srv.received_queries[1])
                self.assertEqual(srv.received_queries[2], 'SELECT id, name FROM demo')
                self.assertEqual(srv.received_queries[3], 'ROLLBACK')
                self.assertIn('Q0_CNT=3', proc.stdout)
                self.assertIn('Q0[0] id=1 | name=正常中文值', proc.stdout)
                self.assertIn('Q0[1] id=2 | name=None', proc.stdout)
                self.assertNotIn('Q0[2]', proc.stdout)


class TestSkyWalkingAndFetchFile(unittest.TestCase):
    def test_skywalking_probe_all_actions_and_env_md_resolution(self):
        self.assertEqual(
            mcp_server.normalize_skywalking_graphql_url('http://10.0.0.15:28080/'),
            'http://10.0.0.15:28080/graphql',
        )
        self.assertEqual(
            mcp_server.normalize_skywalking_graphql_url('http://10.0.0.15:28080/graphql'),
            'http://10.0.0.15:28080/graphql',
        )

        for action, extra in (
            ('list_services', {'service_keyword': '门诊'}),
            ('error_traces', {'service_keyword': 'df-sapi', 'minutes_ago': 30, 'limit': 15}),
            ('trace_detail', {'trace_id': '100.200.300'}),
        ):
            ps1 = mcp_server.build_skywalking_query_ps1('http://10.0.0.15:28080', action, run_tag='123456', **extra)
            self.assertEqual(pscheck.check_text(ps1.encode('utf-8')), [])
            self.assertIn('Invoke-WebRequest', ps1)
            self.assertIn('RawContentStream', ps1)
            self.assertIn('SW_GRAPHQL_ERROR', ps1)
            self.assertNotIn('Invoke-RestMethod', ps1)

        with self.assertRaises(ValueError):
            mcp_server.build_skywalking_query_ps1('http://10.0.0.15:28080', 'trace_detail', trace_id='')

        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'env.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write('| skywalking地址 | http://10.0.0.22:28080 | | |\n')
            svcs = hospital_env_runner.parse_hospital_env_md(md_path)
            self.assertEqual(svcs['skywalking']['url'], 'http://10.0.0.22:28080')

    def test_fetch_file_sha256_size_limit_path_block_and_text_redact(self):
        # 1) Blocked credential/private-key paths + Windows trailing dots/ADS/UNC/traversal
        for blocked in (
            r'C:\Users\ops\.ssh\id_rsa',
            r'D:\app\.env',
            r'D:\app\.env.production',
            r'C:\tls\private.key',
            r'C:\tls\cert.pem',
            r'C:\keystore\app.p12',
            r'C:\Windows\System32\config\SAM',
            # P0-3 regressions
            r'C:\certs\server.pem.',
            r'C:\certs\server.pem. ',
            r'C:\certs\server.pem::$DATA',
            r'D:\app\.env::$DATA',
            r'C:\Windows\System32\config\SAM.',
            r'\\evil-host\share\foo.txt',
            r'\\?\C:\logs\app.log',
            r'//evil-host/share/foo.txt',
            r'C:\logs\..\.env',
            r'C:\logs\sub\..\..\foo.txt',
        ):
            with self.assertRaises(ValueError, msg=f'Expected block on {blocked}'):
                mcp_server.validate_fetch_remote_path(blocked)

        # Verify remote PS1 uses in-memory SHA-256 (zero TOCTOU), B64_BEGIN..B64_END, ReparsePoint & FullName re-check
        ps1 = mcp_server.build_fetch_file_ps1(r'C:\logs\app.log', mcp_server.DEFAULT_FETCH_MAX_BYTES, '123456')
        self.assertEqual(pscheck.check_text(ps1.encode('utf-8')), [])
        self.assertIn('SHA256]::Create()', ps1)
        self.assertNotIn('Get-FileHash', ps1)
        self.assertIn('B64_BEGIN', ps1)
        self.assertIn('B64_END', ps1)
        self.assertIn('InsertLineBreaks', ps1)
        self.assertIn('ReparsePoint', ps1)
        self.assertIn('FETCH_PATH_BLOCKED:REMOTE_', ps1)

        # 2) P0-2: Large multi-line Base64 (>=16 KB through simulated Out-String -Width 4096 wrapping & 256 KB boundary)
        def _sim_out_string_4096(text):
            wrapped_lines = []
            for ln in text.splitlines():
                while len(ln) > 4096:
                    wrapped_lines.append(ln[:4096])
                    ln = ln[4096:]
                wrapped_lines.append(ln)
            return '\n'.join(wrapped_lines)

        for payload_size in (0, 16384, mcp_server.DEFAULT_FETCH_MAX_BYTES):
            blob = bytes((i * 31) % 256 for i in range(payload_size))
            blob_sha = hashlib.sha256(blob).hexdigest().upper()
            b64_raw = base64.b64encode(blob).decode('ascii')
            # Emit 76-char lines matching [Base64FormattingOptions]::InsertLineBreaks
            b64_lines = '\n'.join(b64_raw[i:i + 76] for i in range(0, len(b64_raw), 76))
            remote_out = _sim_out_string_4096(
                f'BEGIN 333333 FETCH_FILE\nSHA256={blob_sha}\nLEN={len(blob)}\n'
                f'B64_BEGIN\n{b64_lines}\nB64_END\nEND 333333'
            )
            parsed_bytes, parsed_sha = mcp_server.parse_and_verify_fetch_output(remote_out, mcp_server.DEFAULT_FETCH_MAX_BYTES)
            self.assertEqual(len(parsed_bytes), payload_size)
            self.assertEqual(parsed_bytes, blob)
            self.assertEqual(parsed_sha, blob_sha)

        # Truncated B64_BEGIN without B64_END must fail
        with self.assertRaises(ValueError):
            mcp_server.parse_and_verify_fetch_output(
                f'SHA256={"A" * 64}\nLEN=4\nB64_BEGIN\nYWJjZA==\n', 1024
            )

        # 3) Size limit rejected over hard cap (512 KB)
        with tempfile.TemporaryDirectory() as td:
            out_file = os.path.join(td, 'out.bin')
            res, is_err = mcp_server.handle_todesk_fetch_file({
                'remote_path': r'C:\logs\app.log',
                'local_path': out_file,
                'max_bytes': mcp_server.HARD_FETCH_MAX_BYTES + 1,
            })
            self.assertTrue(is_err)
            self.assertIn('FETCH_MAX_BYTES_EXCEEDED', res['error'])

            # 4) OCR transport rejected for file fetch
            res_ocr, is_err_ocr = mcp_server.handle_todesk_fetch_file({
                'remote_path': r'C:\logs\app.log',
                'local_path': out_file,
                'transport': 'ocr',
            })
            self.assertTrue(is_err_ocr)
            self.assertIn('FETCH_REQUIRES_LOSSLESS_TRANSPORT', res_ocr['error'])

            # 5) SHA-256 mismatch rejected without writing local file
            bad_out = (
                'BEGIN 111111 FETCH_FILE\n'
                'SHA256=' + ('0' * 64) + '\n'
                'LEN=5\n'
                'B64_BEGIN\n' + base64.b64encode(b'hello').decode('ascii') + '\nB64_END\n'
                'END 111111'
            )
            with self.assertRaises(ValueError) as ctx:
                mcp_server.parse_and_verify_fetch_output(bad_out, 1024)
            self.assertIn('SHA256_MISMATCH', str(ctx.exception))

            # 6) Error path redaction in handle_todesk_fetch_file (P1-4)
            md_path = os.path.join(td, 'env.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write('| loki地址 | http://10.0.0.10:3000 | admin | FetchErrSecret!9 |\n')
            with mock.patch.object(
                mcp_server,
                'execute_ps_and_ocr',
                return_value={'ok': True, 'transport_used': 'clipboard', 'terminalText': 'ERR=denied FetchErrSecret!9 password=abc'},
            ):
                res_fe, is_fe_err = mcp_server.handle_todesk_fetch_file({
                    'remote_path': r'C:\logs\app.log',
                    'local_path': out_file,
                    'env_md_path': md_path,
                })
                self.assertTrue(is_fe_err)
                self.assertNotIn('FetchErrSecret!9', res_fe['error'])
                self.assertIn('***REDACTED***', res_fe['error'])

            # 7) End-to-end verified pull + text_redact
            raw_content = 'server.port=8080\ndb.password=RealSecret123\nnote=东昉医疗\n'.encode('utf-8')
            raw_sha = hashlib.sha256(raw_content).hexdigest().upper()
            good_out = (
                f'BEGIN 222222 FETCH_FILE\nSHA256={raw_sha}\nLEN={len(raw_content)}\n'
                f'B64_BEGIN\n{base64.b64encode(raw_content).decode("ascii")}\nB64_END\nEND 222222'
            )
            with mock.patch.object(
                mcp_server,
                'execute_ps_and_ocr',
                return_value={'ok': True, 'transport_used': 'clipboard', 'terminalText': good_out},
            ):
                res_ok, is_err_ok = mcp_server.handle_todesk_fetch_file({
                    'remote_path': r'C:\logs\application.yml',
                    'local_path': out_file,
                    'text_redact': True,
                })
                self.assertFalse(is_err_ok)
                self.assertTrue(res_ok['ok'])
                self.assertEqual(res_ok['remoteSha256'], raw_sha)
                self.assertTrue(res_ok['redacted'])
                with open(out_file, 'r', encoding='utf-8') as f:
                    saved = f.read()
                self.assertNotIn('RealSecret123', saved)
                self.assertIn('***REDACTED***', saved)
                self.assertIn('东昉医疗', saved)


class TestUtf8NativeAndDocs(unittest.TestCase):
    def test_utf8_native_auto_detection_and_prepend(self):
        self.assertTrue(mcp_server.resolve_utf8_native('node -e "console.log(1)"'))
        self.assertTrue(mcp_server.resolve_utf8_native('python -c "print(1)"'))
        self.assertTrue(mcp_server.resolve_utf8_native('curl http://127.0.0.1:8080'))
        self.assertFalse(mcp_server.resolve_utf8_native('Get-Process | Select-Object -First 5'))
        self.assertTrue(mcp_server.resolve_utf8_native('Get-Process', explicit=True))
        self.assertFalse(mcp_server.resolve_utf8_native('node -v', explicit=False))

        prep = todesk_exec.prepend_utf8_native("Write-Output 'hi'")
        self.assertIn('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8', prep)
        self.assertIn('$OutputEncoding = [System.Text.Encoding]::UTF8', prep)
        # Idempotent when already present
        self.assertEqual(todesk_exec.prepend_utf8_native(prep), prep)

    def test_docs_exist_brand_spelling_and_no_personal_paths(self):
        for rel in ('SKILL.md', os.path.join('references', 'recipes.md')):
            fp = os.path.join(SKILL_DIR, rel)
            self.assertTrue(os.path.isfile(fp), f'Missing {rel}')
            with open(fp, 'r', encoding='utf-8') as f:
                text = f.read()
            self.assertNotIn('/Users/cty', text)
            self.assertNotIn('东方医疗', text)
            self.assertIn('东昉医疗', text)


if __name__ == '__main__':
    unittest.main(verbosity=2)

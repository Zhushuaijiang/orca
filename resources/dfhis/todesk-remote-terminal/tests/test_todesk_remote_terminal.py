#!/usr/bin/env python3
"""Comprehensive offline unit tests for Orca's built-in `his-remote-ops` MCP & `todesk-remote-terminal` skill."""
import base64
import hashlib
import hmac
import io
import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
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
        with tempfile.TemporaryDirectory() as lock_td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': lock_td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(lock_td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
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

        # Minimized terminal must be rejected (alongside RDP GUI and companion `[name]的终端`)
        minimized_term = dict(merged[1], minimized=True)
        self.assertIsNone(todesk_exec.select_best_window([merged[0], minimized_term, merged[2]]))


class TestAutoTransportFallbackAndRedaction(unittest.TestCase):
    def test_auto_transport_falls_back_to_ocr_on_clipboard_timeout_and_redacts(self):
        secret = 'TopSecret#Hospital99'
        best_win = {'windowId': 201, 'pid': 7001, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '医院A'}
        geom = todesk_exec.compute_safe_geometry(best_win)
        with tempfile.TemporaryDirectory() as lock_td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': lock_td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(lock_td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'get_frontmost_app', return_value='Code'), \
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
                backend='foreground',
                run_tag='123456',
            )
            self.assertTrue(res['ok'])
            self.assertEqual(res['transport_used'], 'ocr')
            self.assertEqual(res['backend_used'], 'foreground')
            self.assertEqual(res['window_id'], 201)
            self.assertEqual(res['fallback_from'], 'clipboard')
            self.assertEqual(res['fallback_reason'], 'clipboard_timeout')
            mock_clip.assert_called_once()
            self.assertTrue(mock_clip.call_args.kwargs['also_print'])
            self.assertEqual(mock_clip.call_args.kwargs['window_id'], 201)
            mock_ocr.assert_called_once()
            mock_restore.assert_called_once_with('Code')

    def test_clipboard_output_is_strictly_redacted(self):
        secret = 'HospitalPass!2026'
        leaked_output = f'BEGIN 111111\npass={secret} Authorization: Bearer eyJhbGciOiJIUzI1NiJ9\nEND 111111'
        best_win = {'windowId': 202, 'pid': 7002, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '医院B'}
        geom = todesk_exec.compute_safe_geometry(best_win)
        with tempfile.TemporaryDirectory() as lock_td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': lock_td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(lock_td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'get_frontmost_app', return_value='Code'), \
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
                backend='foreground',
                run_tag='111111',
            )
            self.assertTrue(res['ok'])
            self.assertEqual(res['transport_used'], 'clipboard')
            self.assertEqual(res['backend_used'], 'foreground')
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
        with tempfile.TemporaryDirectory() as lock_td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': lock_td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(lock_td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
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
                backend='foreground',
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


class TestTwoLevelLocksAndConcurrency(unittest.TestCase):
    def test_window_lock_cross_thread_exclusion_reentrancy_no_unlink_and_parallel_wids(self):
        with tempfile.TemporaryDirectory() as td:
            lock_path_1 = todesk_exec.get_window_lock_path(1771, lock_dir=td)
            # 1) Same-thread reentrancy & never unlinking lock file (inode stability)
            with todesk_exec.window_lock(1771, lock_dir=td):
                ino_before = os.stat(lock_path_1).st_ino
                with todesk_exec.window_lock(1771, lock_dir=td):
                    self.assertTrue(todesk_exec.is_window_lock_held_by_current_thread(1771, lock_dir=td))
            self.assertTrue(os.path.exists(lock_path_1))
            self.assertEqual(os.stat(lock_path_1).st_ino, ino_before)

            # 2) Same-process cross-thread mutual exclusion (prevents POSIX flock penetration)
            entered_second = threading.Event()
            second_timed_out = threading.Event()

            def _try_same_wid():
                try:
                    with todesk_exec.window_lock(1771, timeout_sec=0.18, lock_dir=td):
                        entered_second.set()
                except todesk_exec.WindowLockTimeoutError:
                    second_timed_out.set()

            with todesk_exec.window_lock(1771, lock_dir=td):
                t = threading.Thread(target=_try_same_wid)
                t.start()
                t.join(timeout=2.0)
            self.assertFalse(entered_second.is_set(), 'Another thread penetrated same-wid window_lock!')
            self.assertTrue(second_timed_out.is_set())

            # 3) Different window_ids execute in true parallel without blocking each other
            barrier = threading.Barrier(2, timeout=2.0)
            both_inside = []

            def _hold_wid(wid):
                with todesk_exec.window_lock(wid, lock_dir=td):
                    barrier.wait()
                    both_inside.append(wid)

            t1 = threading.Thread(target=_hold_wid, args=(1771,))
            t2 = threading.Thread(target=_hold_wid, args=(1766,))
            t1.start()
            t2.start()
            t1.join(timeout=3.0)
            t2.join(timeout=3.0)
            self.assertEqual(sorted(both_inside), [1766, 1771])

    def test_lock_order_violation_and_subprocess_env_lock_propagation(self):
        with tempfile.TemporaryDirectory() as td:
            d_lock = os.path.join(td, 'desktop.lock')
            with mock.patch.dict(os.environ, {'HIS_DESKTOP_OPS_LOCK_PATH': d_lock, 'HIS_TODESK_WIN_LOCK_DIR': td}):
                # Inverted order (desktop_ops_lock -> window_lock) MUST raise LOCK_ORDER_VIOLATION
                with todesk_exec.desktop_ops_lock(lock_path=d_lock):
                    with self.assertRaises(RuntimeError) as ctx:
                        with todesk_exec.window_lock(1771, lock_dir=td):
                            pass
                    self.assertIn('LOCK_ORDER_VIOLATION', str(ctx.exception))

                # Valid order (window_lock -> desktop_ops_lock): HIS_DESKTOP_OPS_LOCK_HELD only set when held
                env_outside = todesk_exec.build_subprocess_env(
                    base_env={'HIS_DESKTOP_OPS_LOCK_HELD': '999999'},
                    window_id=1771,
                    lock_path=d_lock,
                    lock_dir=td,
                )
                self.assertNotIn('HIS_DESKTOP_OPS_LOCK_HELD', env_outside)
                self.assertNotIn('HIS_TODESK_WIN_LOCK_HELD', env_outside)

                with todesk_exec.window_lock(1771, lock_dir=td):
                    env_win_only = todesk_exec.build_subprocess_env(window_id=1771, lock_path=d_lock, lock_dir=td)
                    self.assertNotIn('HIS_DESKTOP_OPS_LOCK_HELD', env_win_only)
                    self.assertEqual(env_win_only.get('HIS_TODESK_WIN_LOCK_HELD'), f'{os.getpid()}:1771')

                    with todesk_exec.desktop_ops_lock(lock_path=d_lock):
                        env_both = todesk_exec.build_subprocess_env(window_id=1771, lock_path=d_lock, lock_dir=td)
                        self.assertEqual(env_both.get('HIS_DESKTOP_OPS_LOCK_HELD'), str(os.getpid()))
                        self.assertEqual(env_both.get('HIS_TODESK_WIN_LOCK_HELD'), f'{os.getpid()}:1771')

                    # Released desktop_ops_lock -> env must NOT carry HIS_DESKTOP_OPS_LOCK_HELD during waits/OCR
                    env_after_rel = todesk_exec.build_subprocess_env(window_id=1771, lock_path=d_lock, lock_dir=td)
                    self.assertNotIn('HIS_DESKTOP_OPS_LOCK_HELD', env_after_rel)


class TestWindowFailClosedAndStatus(unittest.TestCase):
    SAMPLE_WINDOWS = [
        {'windowId': 122, 'pid': 7306, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 510, 'y': 133, 'width': 900, 'height': 568, 'title': 'ToDesk', 'apInside': True, 'minimized': False},
        {'windowId': 1769, 'pid': 7306, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 640, 'y': 289, 'width': 640, 'height': 522, 'title': '[新疆霍城]的终端', 'apInside': True, 'minimized': False},
        {'windowId': 1771, 'pid': 7306, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '新疆霍城', 'apInside': True, 'minimized': False, 'axMain': True},
        {'windowId': 1766, 'pid': 7306, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 868, 'y': 323, 'width': 880, 'height': 630, 'title': '新安无纸化', 'apInside': True, 'minimized': False, 'axMain': False},
        {'windowId': 355, 'pid': 7306, 'owner': 'ToDesk', 'isOnScreen': False, 'layer': 0, 'x': 500, 'y': 157, 'width': 919, 'height': 724, 'title': '新安无纸化', 'apInside': True, 'minimized': False},
        {'windowId': 901, 'pid': 7306, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 0, 'y': 25, 'width': 1440, 'height': 900, 'title': '新疆霍城', 'apInside': False, 'minimized': False},
        {'windowId': 902, 'pid': 7306, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '最小化窗', 'apInside': True, 'minimized': True},
        {'windowId': 903, 'pid': 8888, 'owner': 'Safari', 'isOnScreen': True, 'layer': 0, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '浏览器', 'apInside': True, 'minimized': False},
    ]

    def test_fail_closed_in_resolve_target_window_and_geometry(self):
        state = {'screenCaptureAccess': True, 'screenLocked': False, 'frontmostApp': 'Code', 'windows': self.SAMPLE_WINDOWS}
        with mock.patch.object(todesk_exec, 'query_preflight_state', return_value=state):
            # Explicit valid window_id works
            w, _, _ = todesk_exec.resolve_target_window(window_id=1766)
            self.assertEqual(w['windowId'], 1766)
            self.assertEqual(w['title'], '新安无纸化')

            # Explicit illegal/non-existent window_id MUST fail-closed (never silently fall back to 1771)
            for bad_wid in (122, 1769, 355, 901, 902, 903, 999999, 0):
                with self.assertRaises(RuntimeError, msg=f'resolve_target_window must fail-closed on wid={bad_wid}'):
                    todesk_exec.resolve_target_window(window_id=bad_wid)
                ns = todesk_exec.argparse.Namespace(
                    auto_window=True, click_x=None, click_y=None, rect=None, window_id=bad_wid, window_title=None
                )
                with self.assertRaises(RuntimeError, msg=f'resolve_target_geometry must fail-closed on wid={bad_wid}'):
                    todesk_exec.resolve_target_geometry(ns)

            # Explicit non-matching window_title MUST fail-closed
            with self.assertRaises(RuntimeError):
                todesk_exec.resolve_target_window(window_title='不存在医院')
            ns_title = todesk_exec.argparse.Namespace(
                auto_window=True, click_x=None, click_y=None, rect=None, window_id=None, window_title='不存在医院'
            )
            with self.assertRaises(RuntimeError):
                todesk_exec.resolve_target_geometry(ns_title)

    def test_todesk_status_exposes_legal_terminal_windows_and_cua_background(self):
        state = {'screenCaptureAccess': True, 'accessibilityAccess': True, 'screenLocked': False, 'frontmostApp': 'Code', 'windows': self.SAMPLE_WINDOWS}
        cua_info = {'available': True, 'version': 'cua-driver 0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        with mock.patch.object(todesk_exec, 'query_preflight_state', return_value=state), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=cua_info):
            res, is_err = mcp_server.handle_todesk_status({})
            self.assertFalse(is_err)
            self.assertTrue(res['ready'])
            self.assertEqual([w['windowId'] for w in res['terminalWindows']], [1771, 1766])
            self.assertEqual(set(res['terminalWindows'][0].keys()), {'windowId', 'pid', 'title', 'axMain', 'width', 'height'})
            self.assertEqual(res['cuaBackground'], cua_info)


class TestCuaBackgroundDriverAndSecurity(unittest.TestCase):
    def test_scale_window_point_to_screenshot_px_and_stdin_zero_argv(self):
        # 1x, 2x Retina, and non-uniform aspect ratio
        self.assertEqual(todesk_exec.scale_window_point_to_screenshot_px(440, 315, 880, 630, 880, 630), (440, 315))
        self.assertEqual(todesk_exec.scale_window_point_to_screenshot_px(440, 315, 880, 630, 1760, 1260), (880, 630))
        self.assertEqual(todesk_exec.scale_window_point_to_screenshot_px(62, 614, 880, 630, 1760, 1260), (124, 1228))
        self.assertEqual(todesk_exec.scale_window_point_to_screenshot_px(9999, -5, 880, 630, 880, 630), (879, 0))

        # run_cua_driver_call: JSON passed strictly via stdin, ZERO payload/secret in argv, errors redacted
        captured = {}

        def _fake_run(cmd, input=None, capture_output=True, timeout=None):
            captured['argv'] = list(cmd)
            captured['stdin'] = input
            return subprocess.CompletedProcess(cmd, 1, stdout=b'{"code":"refused","error":"boom TopSecretPw!"}', stderr=b'')

        with mock.patch.object(todesk_exec, 'find_cua_driver_binary', return_value='/usr/local/bin/cua-driver'), \
             mock.patch.object(todesk_exec.subprocess, 'run', side_effect=_fake_run):
            ok, data, code, msg = todesk_exec.run_cua_driver_call(
                'run_steps',
                {'pid': 7306, 'window_id': 1771, 'steps': [{'tool': 'type_text', 'args': {'text': 'Write-Output 1', 'literal': True}}]},
                secrets_to_scrub=['TopSecretPw!'],
            )
            self.assertFalse(ok)
            self.assertEqual(code, 'refused')
            self.assertEqual(captured['argv'], ['/usr/local/bin/cua-driver', 'call', 'run_steps'])
            self.assertNotIn('Write-Output', ' '.join(captured['argv']))
            self.assertIn(b'"literal": true', captured['stdin'])
            self.assertNotIn('TopSecretPw!', msg)
            self.assertIn('***REDACTED***', msg)

    def test_secret_three_step_atomic_critical_section_never_enters_cua_rpc_or_type_text(self):
        secret = 'Hospital#Secret!2026'
        rpc_calls = []
        clip_history = []
        lock_states_during_steps = []

        def _fake_cua_call(tool_name, payload_dict=None, timeout_sec=15.0, secrets_to_scrub=None):
            rpc_calls.append((tool_name, json.dumps(payload_dict or {}, ensure_ascii=False)))
            if tool_name == 'get_window_state':
                return True, {
                    'capture_id': 'cap_1',
                    'window_bounds': {'x': 520.0, 'y': 203.0, 'width': 880.0, 'height': 630.0},
                    'screenshot_width': 1760,
                    'screenshot_height': 1260,
                    'background_input': {
                        'exact_window': {'pid': 7306, 'window_id': 1771, 'status': 'matched'},
                        'routes': [
                            {'route': 'window_pointer', 'status': 'available'},
                            {'route': 'pid_keyboard', 'status': 'available'},
                        ],
                    },
                }, '', ''
            if tool_name == 'run_steps':
                lock_states_during_steps.append(todesk_exec.is_desktop_ops_lock_held_by_current_thread())
                return True, {'ok': True, 'steps': [{'ok': True} for _ in payload_dict['steps']]}, '', ''
            return True, {}, '', ''

        with tempfile.TemporaryDirectory() as lock_td:
            d_lock = os.path.join(lock_td, 'd.lock')
            with mock.patch.dict(os.environ, {'HIS_DESKTOP_OPS_LOCK_PATH': d_lock, 'HIS_TODESK_WIN_LOCK_DIR': lock_td}), \
                 mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_fake_cua_call), \
                 mock.patch.object(todesk_exec, 'get_clipboard_bytes', return_value=b'USER_ORIGINAL_CLIP'), \
                 mock.patch.object(todesk_exec, 'set_clipboard_bytes', side_effect=lambda b: clip_history.append(b)), \
                 mock.patch.object(todesk_exec, 'BG_SECRET_PROMPT_WAIT_SEC', 0.0), \
                 mock.patch.object(todesk_exec, 'BG_SECRET_AFTER_WAIT_SEC', 0.0):
                with todesk_exec.window_lock(1771, lock_dir=lock_td):
                    with todesk_exec.desktop_ops_lock(lock_path=d_lock):
                        deliv = todesk_exec.cua_background_deliver(
                            pid=7306,
                            window_id=1771,
                            ps1_content="Write-Output 'QUERY_OK'\n",
                            session_id='sess_sec_1',
                            secret_value=secret,
                            secret_var='sec',
                            utf8_native=True,
                        )
            self.assertTrue(deliv['ok'])
            self.assertEqual(deliv['delivery_method'], 'bg_secret_3step')
            # All 3 run_steps executed continuously inside the SAME held desktop_ops_lock
            self.assertEqual(lock_states_during_steps, [True, True, True])
            # Secret NEVER appeared in ANY cua-driver RPC call and type_text was NEVER used
            for tool_name, payload_json in rpc_calls:
                self.assertNotIn(secret, payload_json)
                self.assertNotIn('type_text', payload_json)
                if tool_name == 'run_steps':
                    step_obj = json.loads(payload_json)
                    for st in step_obj['steps']:
                        if st['tool'] == 'hotkey':
                            self.assertIn('x', st['args'])
                            self.assertIn('y', st['args'])
            # Step 2 scrubbed secret immediately with b' ' and finally restored USER_ORIGINAL_CLIP
            self.assertIn(secret.encode('utf-8'), clip_history)
            sec_idx = clip_history.index(secret.encode('utf-8'))
            self.assertEqual(clip_history[sec_idx + 1], b' ')
            self.assertEqual(clip_history[-1], b'USER_ORIGINAL_CLIP')

    def test_recording_state_fail_closed_gate(self):
        # 1) Recording active -> HARD BLOCK for secret-bearing commands (both auto & cua_background)
        probe_active = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': True, 'reason': 'ok'}
        for bk in ('auto', 'cua_background'):
            r = todesk_exec.resolve_backend_route(transport='auto', backend=bk, has_secret=True, cua_probe=probe_active)
            self.assertFalse(r['ok'])
            self.assertIn('RECORDING_ACTIVE_SECRET_BLOCKED', r['error']['error'])
            self.assertIn('cua-driver recording stop', r['error']['error'])

        # 2) Recording unverifiable (None) + secret: auto -> fail-closed fallback to foreground; explicit cua_background -> error
        probe_unknown = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': None, 'reason': 'ok'}
        r_auto = todesk_exec.resolve_backend_route(transport='auto', backend='auto', has_secret=True, cua_probe=probe_unknown)
        self.assertTrue(r_auto['ok'])
        self.assertEqual(r_auto['effective_backend'], 'foreground')
        self.assertEqual(r_auto['fallback_reason'], 'recording_state_unverifiable_fail_closed')

        r_forced = todesk_exec.resolve_backend_route(transport='auto', backend='cua_background', has_secret=True, cua_probe=probe_unknown)
        self.assertFalse(r_forced['ok'])
        self.assertIn('RECORDING_STATE_UNVERIFIABLE_SECRET_BLOCKED', r_forced['error']['error'])

        # 3) Non-secret ignores unknown recording state and proceeds in cua_background
        r_nonsec = todesk_exec.resolve_backend_route(transport='auto', backend='auto', has_secret=False, cua_probe=probe_unknown)
        self.assertTrue(r_nonsec['ok'])
        self.assertEqual(r_nonsec['effective_backend'], 'cua_background')

    def test_pre_return_refusal_falls_back_and_post_return_never_replays(self):
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '新疆霍城', 'apInside': True}
        geom = todesk_exec.compute_safe_geometry(best_win)
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}

        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'cua_end_session'):
            # Case A: Pre-Return refusal -> safely falls back to foreground with fallback_reason
            with mock.patch.object(
                todesk_exec,
                'cua_background_deliver',
                return_value={'ok': False, 'return_dispatched': False, 'pre_return_refusal': True, 'refusal_reason': 'ax_window_unresolved', 'error': 'ax unresolved'},
            ), mock.patch.object(
                mcp_server,
                '_execute_foreground_under_window_lock',
                return_value={'ok': True, 'transport_used': 'clipboard', 'backend_used': 'foreground', 'window_id': 1771, 'fallback_from': 'cua_background', 'fallback_reason': 'ax_window_unresolved', 'terminalText': 'FG_OK'},
            ) as mock_fg:
                res = mcp_server.execute_ps_and_ocr(ps1_content="Write-Output 'HI'", transport='auto', backend='auto', wait_ms=0)
                self.assertTrue(res['ok'])
                self.assertEqual(res['backend_used'], 'foreground')
                self.assertEqual(res['fallback_reason'], 'ax_window_unresolved')
                mock_fg.assert_called_once()

            # Case B: Post-Return unverifiable -> MUST NOT replay in foreground; reads via background OCR only
            with mock.patch.object(
                todesk_exec,
                'cua_background_deliver',
                return_value={'ok': False, 'return_dispatched': True, 'pre_return_refusal': False, 'refusal_reason': 'unverifiable_after_return', 'error': 'timeout after return'},
            ), mock.patch.object(
                mcp_server,
                '_execute_foreground_under_window_lock',
            ) as mock_fg_never, mock.patch.object(
                mcp_server,
                '_background_capture_and_ocr',
                return_value={'ok': True, 'transport_used': 'ocr', 'backend_used': 'cua_background', 'window_id': 1771, 'ocrOk': True, 'terminalText': 'OBSERVED_ONCE'},
            ) as mock_bg_ocr:
                res2 = mcp_server.execute_ps_and_ocr(ps1_content="Write-Output 'HI'", transport='auto', backend='auto', wait_ms=0)
                self.assertTrue(res2['ok'])
                self.assertEqual(res2['backend_used'], 'cua_background')
                self.assertIn('deliveryWarning', res2)
                mock_fg_never.assert_not_called()
                mock_bg_ocr.assert_called_once()

    def test_cua_background_capture_uses_native_res_no_screenshot_format_and_cleans_raw_png(self):
        captured_payloads = []
        fake_png = b'\x89PNG\r\n\x1a\nfake_png_bytes'

        def _fake_call(tool_name, payload_dict=None, timeout_sec=15.0, secrets_to_scrub=None):
            captured_payloads.append((tool_name, dict(payload_dict or {})))
            return True, {'screenshot_png_b64': base64.b64encode(fake_png).decode('ascii')}, '', ''

        raw_seen = []

        def _fake_crop(raw_png, term_png, big_png):
            raw_seen.append(raw_png)
            self.assertTrue(os.path.isfile(raw_png))
            with open(term_png, 'wb') as f:
                f.write(fake_png)
            with open(big_png, 'wb') as f:
                f.write(fake_png)

        with tempfile.TemporaryDirectory() as td, \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_fake_call), \
             mock.patch.object(todesk_exec, 'crop_and_upscale_window_png_mac', side_effect=_fake_crop):
            term_png = os.path.join(td, 'out_term.png')
            big_png = os.path.join(td, 'out_term_big.png')
            todesk_exec.cua_background_capture_png(7306, 1771, 'sess_cap_1', term_png, big_png)
            self.assertEqual(len(captured_payloads), 1)
            tname, req = captured_payloads[0]
            self.assertEqual(tname, 'get_window_state')
            self.assertEqual(req['max_image_dimension'], 0)
            self.assertIs(req['include_accessibility_tree'], False)
            self.assertIs(req['include_screenshot'], True)
            self.assertNotIn('screenshot_format', req)
            # Raw decoded PNG MUST be deleted in finally
            self.assertEqual(len(raw_seen), 1)
            self.assertFalse(os.path.exists(raw_seen[0]))


class TestRoutingContractAndRawOutputGuard(unittest.TestCase):
    def test_fetch_file_clipboard_and_qrun_routing_contract(self):
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        # 1) fetch_file + auto -> foreground; fetch_file + cua_background -> fail-fast error
        r_fa = todesk_exec.resolve_backend_route(transport='clipboard', backend='auto', is_fetch_file=True, cua_probe=ready_probe)
        self.assertTrue(r_fa['ok'])
        self.assertEqual(r_fa['effective_backend'], 'foreground')
        self.assertEqual(r_fa['backend_reason'], 'clipboard_return_requires_foreground')

        with tempfile.TemporaryDirectory() as td:
            res_fb, is_err = mcp_server.handle_todesk_fetch_file({
                'remote_path': r'C:\logs\a.log',
                'local_path': os.path.join(td, 'a.log'),
                'backend': 'cua_background',
            })
            self.assertTrue(is_err)
            self.assertIn('BACKEND_TRANSPORT_INCOMPATIBLE', res_fb['error'])

        # 2) transport=clipboard + auto -> foreground; + cua_background -> fail-fast error
        r_ca = todesk_exec.resolve_backend_route(transport='clipboard', backend='auto', cua_probe=ready_probe)
        self.assertTrue(r_ca['ok'])
        self.assertEqual(r_ca['effective_backend'], 'foreground')
        self.assertEqual(r_ca['backend_reason'], 'clipboard_return_requires_foreground')

        r_cb = todesk_exec.resolve_backend_route(transport='clipboard', backend='cua_background', cua_probe=ready_probe)
        self.assertFalse(r_cb['ok'])
        self.assertIn('BACKEND_TRANSPORT_INCOMPATIBLE', r_cb['error']['error'])

        # 3) transport=qrun + auto -> foreground (终审细则 #5); + explicit cua_background -> bg qrun
        r_qa = todesk_exec.resolve_backend_route(transport='qrun', backend='auto', cua_probe=ready_probe)
        self.assertTrue(r_qa['ok'])
        self.assertEqual(r_qa['effective_backend'], 'foreground')
        self.assertEqual(r_qa['backend_reason'], 'qrun_clipboard_return_requires_foreground')

        r_qb = todesk_exec.resolve_backend_route(transport='qrun', backend='cua_background', cua_probe=ready_probe)
        self.assertTrue(r_qb['ok'])
        self.assertEqual(r_qb['effective_backend'], 'cua_background')
        self.assertFalse(r_qb['raw_output'])

    def test_loki_pg_nacos_force_raw_output_false_when_routed_to_background_ocr(self):
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'hosp.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write(
                    '| grafana地址 | http://10.0.0.10:3000 | admin | lk_pw |\n'
                    '| postgresql地址 | 10.0.0.11:5000 | ro_user | pg_pw |\n'
                    '| nacos地址 | http://10.0.0.12:8848 | nacos | nc_pw |\n'
                )
            captured_ps = {}

            def _capture_exec(name):
                def _fn(**kwargs):
                    captured_ps[name] = kwargs['ps1_content']
                    return {'ok': True, 'transport_used': 'ocr', 'backend_used': 'cua_background', 'terminalText': 'OK'}
                return _fn

            with mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe):
                with mock.patch.object(mcp_server, 'execute_ps_and_ocr', side_effect=_capture_exec('loki')):
                    res_l, err_l = mcp_server.handle_todesk_loki_query({'env_md_path': md_path, 'logql': '{app="df-sapi"}'})
                    self.assertFalse(err_l, res_l)
                    # raw_output=False -> max_line_len=108, max_shown=28 (NOT 4000)
                    self.assertIn('$clean.Length -gt 108', captured_ps['loki'])
                    self.assertNotIn('$clean.Length -gt 4000', captured_ps['loki'])

                with mock.patch.object(mcp_server, 'execute_ps_and_ocr', side_effect=_capture_exec('nacos')):
                    res_n, err_n = mcp_server.handle_todesk_nacos_get({'env_md_path': md_path, 'data_id': 'df-sapi.yml'})
                    self.assertFalse(err_n, res_n)
                    # raw_output=False -> max_line_len=105, max_shown=28 (NOT 4000/300)
                    self.assertIn('$clean.Length -gt 105', captured_ps['nacos'])
                    self.assertNotIn('$clean.Length -gt 4000', captured_ps['nacos'])

                with mock.patch.object(mcp_server, 'execute_ps_and_ocr', side_effect=_capture_exec('pg')):
                    res_p, err_p = mcp_server.handle_todesk_pg_readonly({'env_md_path': md_path, 'sql': 'SELECT 1'})
                    self.assertFalse(err_p, res_p)
                    # raw_output=False -> terminal-width truncation (NOT 4000)
                    self.assertNotIn('-gt 4000', captured_ps['pg'])


class TestServeStdioMultithreadedParallelAndGracefulShutdown(unittest.TestCase):
    def test_serve_stdio_concurrent_two_windows_mixed_framing_and_graceful_eof_drain(self):
        cleanup_done = []
        active_now = []
        peak_concurrency = [0]
        state_lock = threading.Lock()

        def _fake_exec_tool(args):
            wid = args.get('window_id')
            with state_lock:
                active_now.append(wid)
                peak_concurrency[0] = max(peak_concurrency[0], len(active_now))
            try:
                time.sleep(0.35)
                return {'ok': True, 'window_id': wid, 'backend_used': 'cua_background', 'terminalText': f'WIN_{wid}_OK'}, False
            finally:
                with state_lock:
                    active_now.remove(wid)
                    cleanup_done.append(wid)

        req_init = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05'}}).encode('utf-8') + b'\n'
        req_w1 = json.dumps({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'todesk_exec_powershell', 'arguments': {'script': "Write-Output '1'", 'window_id': 1771}}}).encode('utf-8') + b'\n'
        body_w2 = json.dumps({'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'todesk_exec_powershell', 'arguments': {'script': "Write-Output '2'", 'window_id': 1766}}}).encode('utf-8')
        req_w2 = f'Content-Length: {len(body_w2)}\r\n\r\n'.encode('ascii') + body_w2

        in_stream = io.BytesIO(req_init + req_w1 + req_w2)
        out_stream = io.BytesIO()

        t0 = time.monotonic()
        with mock.patch.dict(mcp_server.TOOL_DISPATCH, {'todesk_exec_powershell': _fake_exec_tool}):
            mcp_server.serve_stdio(stdin=in_stream, stdout=out_stream, max_workers=4)
        elapsed = time.monotonic() - t0

        # 1) Graceful EOF shutdown waited for BOTH in-flight finally blocks to finish
        self.assertEqual(sorted(cleanup_done), [1766, 1771])
        # 2) True parallel execution: peak concurrency == 2 and elapsed < sequential (0.70s)
        self.assertEqual(peak_concurrency[0], 2)
        self.assertLess(elapsed, 0.65, f'Expected parallel execution < 0.65s, got {elapsed:.3f}s')

        # 3) Parse mixed newline + Content-Length frames cleanly (atomic writes, per-request framing preserved)
        raw = out_stream.getvalue()
        replies = {}
        pos = 0
        cl_count = 0
        nl_count = 0
        while pos < len(raw):
            if raw[pos:].startswith(b'Content-Length:'):
                hdr_end = raw.index(b'\r\n\r\n', pos)
                cl_len = int(raw[pos:hdr_end].split(b':', 1)[1].strip())
                body_start = hdr_end + 4
                obj = json.loads(raw[body_start:body_start + cl_len].decode('utf-8'))
                replies[obj['id']] = obj
                pos = body_start + cl_len
                cl_count += 1
            else:
                nl_end = raw.index(b'\n', pos)
                obj = json.loads(raw[pos:nl_end].decode('utf-8'))
                replies[obj['id']] = obj
                pos = nl_end + 1
                nl_count += 1

        self.assertEqual(set(replies.keys()), {1, 2, 3})
        self.assertEqual(nl_count, 2)
        self.assertEqual(cl_count, 1)
        p2 = json.loads(replies[2]['result']['content'][0]['text'])
        p3 = json.loads(replies[3]['result']['content'][0]['text'])
        self.assertEqual(p2['terminalText'], 'WIN_1771_OK')
        self.assertEqual(p3['terminalText'], 'WIN_1766_OK')


class TestHisRemoteOpsRegistrarExtended(unittest.TestCase):
    def setUp(self):
        import register_mcp as todesk_register_mcp  # noqa: E402
        self.reg = todesk_register_mcp
        self.srv_script = os.path.join(SCRIPTS_DIR, 'mcp_server.py')

    def test_nine_targets_including_cursor_qoder_preservation_fail_closed_and_backups(self):
        import stat
        with tempfile.TemporaryDirectory() as td:
            for d in ('.gemini', '.claude', '.codex', '.cursor', '.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
                os.makedirs(os.path.join(td, d), exist_ok=True)
            qoder_path = os.path.join(td, '.qoder', 'settings.json')
            qoder_orig = {
                'model': 'qwen3-coder',
                'enabledPlugins': {'p1': True},
                'permissions': {'allow': ['read']},
                'security': {'strict': True},
                'providers': {'aliyun': {}},
                'hooks': {'post': []},
                'mcpServers': {'his': {'url': 'http://192.168.1.10:9020/mcp'}},
            }
            with open(qoder_path, 'w', encoding='utf-8') as f:
                json.dump(qoder_orig, f, indent=2)

            r1 = self.reg.sync_all_targets(td, python_cmd=sys.executable, server_script=self.srv_script)
            self.assertTrue(r1['ok'] and r1['changedAny'])
            self.assertEqual([t['client'] for t in r1['targets']], list(self.reg.VALID_TARGETS))

            expected_args = ['-I', '-X', 'utf8', os.path.abspath(self.srv_script)]
            # Cursor is now included for his-remote-ops
            with open(os.path.join(td, '.cursor', 'mcp.json'), encoding='utf-8') as f:
                self.assertEqual(json.load(f)['mcpServers']['his-remote-ops'], {'command': sys.executable, 'args': expected_args})
            # Buddy family schemas (note .codebuddy/.mcp.json)
            for rel in (
                os.path.join('.workbuddy', 'mcp.json'),
                os.path.join('.workbuddy-ai', 'mcp.json'),
                os.path.join('.codebuddy', '.mcp.json'),
            ):
                with open(os.path.join(td, rel), encoding='utf-8') as f:
                    self.assertEqual(
                        json.load(f)['mcpServers']['his-remote-ops'],
                        {'type': 'stdio', 'command': sys.executable, 'args': expected_args, 'env': {}},
                    )
            # Qoder top-level keys untouched & atomic backup created with 0700/0600
            with open(qoder_path, encoding='utf-8') as f:
                qd = json.load(f)
            for k in ('model', 'enabledPlugins', 'permissions', 'security', 'providers', 'hooks'):
                self.assertEqual(qd[k], qoder_orig[k])
            self.assertIn('his', qd['mcpServers'])
            self.assertEqual(qd['mcpServers']['his-remote-ops'], {'command': sys.executable, 'args': expected_args})

            qoder_res = next(t for t in r1['targets'] if t['client'] == 'qoder')
            self.assertTrue(os.path.isfile(qoder_res['backupPath']))
            if os.name != 'nt':
                self.assertEqual(stat.S_IMODE(os.stat(os.path.dirname(qoder_res['backupPath'])).st_mode), 0o700)
                self.assertEqual(stat.S_IMODE(os.stat(qoder_res['backupPath']).st_mode), 0o600)

            # Second pass idempotent
            r2 = self.reg.sync_all_targets(td, python_cmd=sys.executable, server_script=self.srv_script)
            self.assertTrue(r2['ok'] and not r2['changedAny'])

            # Fail-Closed on non-dict mcpServers & broken TOML
            wb_path = os.path.join(td, '.workbuddy', 'mcp.json')
            bad_wb = b'{"mcpServers": "corrupted"}\n'
            with open(wb_path, 'wb') as f:
                f.write(bad_wb)
            codex_path = os.path.join(td, '.codex', 'config.toml')
            bad_toml = b'model = "broken\n'
            with open(codex_path, 'wb') as f:
                f.write(bad_toml)
            r_err = self.reg.sync_all_targets(td, python_cmd=sys.executable, server_script=self.srv_script, targets='workbuddy,codex')
            self.assertFalse(r_err['ok'])
            with open(wb_path, 'rb') as f:
                self.assertEqual(f.read(), bad_wb)
            with open(codex_path, 'rb') as f:
                self.assertEqual(f.read(), bad_toml)

            # Selftest passes
            self.assertEqual(self.reg.run_selftest(), 0)

    def test_find_cua_driver_binary_windows_paths_env_precedence_and_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            fake_home = os.path.join(td, 'win_home')
            fake_local = os.path.join(td, 'win_local')
            fake_pf = os.path.join(td, 'win_pf')

            # 1) Windows discovery without PATH (including new %LOCALAPPDATA%\cua-driver\bin\cua-driver.exe)
            for rel_root, rel_parts in (
                (fake_local, ('cua-driver', 'bin', 'cua-driver.exe')),
                (fake_local, ('Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe')),
                (fake_home, ('.cua-driver', 'packages', 'current', 'cua-driver.exe')),
                (fake_home, ('.local', 'bin', 'cua-driver.exe')),
                (fake_pf, ('cua-driver', 'bin', 'cua-driver.exe')),
            ):
                target = os.path.join(rel_root, *rel_parts)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with open(target, 'wb') as f:
                    f.write(b'MZ')
                try:
                    with mock.patch.dict(
                        os.environ,
                        {'LOCALAPPDATA': fake_local, 'ProgramFiles': fake_pf, 'CUA_DRIVER_BIN': '', 'CUA_DRIVER_PATH': ''},
                    ), mock.patch.object(todesk_exec.os, 'name', 'nt'), \
                         mock.patch.object(todesk_exec.shutil, 'which', return_value=None), \
                         mock.patch.object(todesk_exec.os.path, 'expanduser', return_value=fake_home):
                        self.assertEqual(todesk_exec.find_cua_driver_binary(), target)
                finally:
                    os.remove(target)

            # 2) Env precedence CUA_DRIVER_BIN > CUA_DRIVER_PATH
            bin_a = os.path.join(td, 'cua-bin-a')
            bin_b = os.path.join(td, 'cua-bin-b')
            for bp in (bin_a, bin_b):
                with open(bp, 'w', encoding='utf-8') as f:
                    f.write('#!/bin/sh\necho cua-driver 0.73.1\n')
                os.chmod(bp, 0o755)
            with mock.patch.dict(os.environ, {'CUA_DRIVER_BIN': bin_a, 'CUA_DRIVER_PATH': bin_b}), \
                 mock.patch.object(todesk_exec.shutil, 'which', return_value='/usr/local/bin/cua-driver'):
                self.assertEqual(todesk_exec.find_cua_driver_binary(), os.path.abspath(bin_a))

            # 3) Explicit nonexistent CUA_DRIVER_BIN or CUA_DRIVER_PATH MUST Fail-Closed (return None, no PATH fallback)
            missing_bin = os.path.join(td, 'does-not-exist')
            with mock.patch.dict(os.environ, {'CUA_DRIVER_BIN': missing_bin, 'CUA_DRIVER_PATH': bin_b}), \
                 mock.patch.object(todesk_exec.shutil, 'which', return_value='/usr/local/bin/cua-driver'):
                self.assertIsNone(todesk_exec.find_cua_driver_binary())

            with mock.patch.dict(os.environ, {'CUA_DRIVER_BIN': '', 'CUA_DRIVER_PATH': missing_bin}), \
                 mock.patch.object(todesk_exec.shutil, 'which', return_value='/usr/local/bin/cua-driver'):
                self.assertIsNone(todesk_exec.find_cua_driver_binary())


if __name__ == '__main__':
    unittest.main(verbosity=2)

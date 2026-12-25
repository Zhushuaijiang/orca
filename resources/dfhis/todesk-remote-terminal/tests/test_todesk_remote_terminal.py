#!/usr/bin/env python3
"""Comprehensive offline unit tests for Orca's built-in `his-remote-ops` MCP & `todesk-remote-terminal` skill."""
import base64
import datetime
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import shutil
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.dont_write_bytecode = True

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(TESTS_DIR)
SCRIPTS_DIR = os.path.join(SKILL_DIR, 'scripts')
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import build_pg_probe  # noqa: E402
import hospital_env_runner  # noqa: E402
import mcp_server  # noqa: E402
import native_ocr  # noqa: E402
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
            # Startup packet: length + protocol 196608 + params (handle SSLRequest 80877103 -> 'N' for plaintext mock)
            ln = struct.unpack('!I', self._recv_exact(conn, 4))[0]
            _startup = self._recv_exact(conn, ln - 4)
            if ln == 8 and struct.unpack('!I', _startup)[0] == build_pg_probe.PG_SSL_REQUEST_CODE:
                conn.sendall(b'N')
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
             mock.patch.object(todesk_exec, 'raise_terminal_window_mac', return_value=(100.0, 100.0, 800.0, 600.0)), \
             mock.patch.object(todesk_exec, 'check_point_occlusion_mac', return_value={'occluded': False, 'occluder': None}), \
             mock.patch.object(todesk_exec, 'capture_window_ocr_snapshot', return_value={'ocr_ok': True, 'text': 'PS C:\\>', 'sha256': 'a' * 64, 'lines': ['PS C:\\>'], 'boxes': [], 'disconnect': {'detected': False}}), \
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
        # Payloads exceeding MAX_CHUNK_COUNT (or legacy 7900 cap) cleanly fall back to OCR with wrapper_size_limit
        best_win = {'windowId': 301, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '医院C'}
        geom = todesk_exec.compute_safe_geometry(best_win)
        with tempfile.TemporaryDirectory() as lock_td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': lock_td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(lock_td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'raise_terminal_window_mac', return_value=(100.0, 100.0, 800.0, 600.0)), \
             mock.patch.object(todesk_exec, 'check_point_occlusion_mac', return_value={'occluded': False, 'occluder': None}), \
             mock.patch.object(todesk_exec, 'capture_window_ocr_snapshot', return_value={'ocr_ok': True, 'text': 'PS C:\\>', 'sha256': 'a' * 64, 'lines': ['PS C:\\>'], 'boxes': [], 'disconnect': {'detected': False}}), \
             mock.patch.object(todesk_exec, 'build_ps_delivery_units', side_effect=ValueError('Chunked payload exceeds MAX_CHUNK_COUNT=48')), \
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
                ps1_content="Write-Output 'BIG'\n",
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

        # Must satisfy runtime chunked delivery bounds (single-line 7900 cap in build_ps_wrapper stays untouched)
        clip_ps1 = todesk_exec.build_clipboard_wrapper_ps1(ps1, 'a1b2c3d4e5f6', utf8_native=True, also_print=True)
        self.assertEqual(pscheck.check_text(clip_ps1.encode('utf-8')), [])
        pg_deliv = todesk_exec.build_ps_delivery_units(clip_ps1.encode('utf-8'))
        self.assertTrue(pg_deliv['chunked'])
        self.assertTrue(1 <= pg_deliv['data_chunks'] <= todesk_exec.MAX_CHUNK_COUNT)
        self.assertTrue(all(len(u) <= todesk_exec.CHUNK_DATA_MAX_CHARS for u in pg_deliv['units'][:-1]))
        self.assertLessEqual(len(pg_deliv['units'][-1]), todesk_exec.CHUNK_FINAL_MAX_CHARS)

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


def _pg_error_msg(severity, sqlstate, message, extra_fields=None):
    parts = [
        b'S' + severity.encode('utf-8') + b'\x00',
        b'V' + severity.encode('utf-8') + b'\x00',
        b'C' + sqlstate.encode('utf-8') + b'\x00',
        b'M' + message.encode('utf-8') + b'\x00',
    ]
    for k, v in (extra_fields or []):
        parts.append(k.encode('ascii') + v + b'\x00')
    parts.append(b'\x00')
    return _pg_msg(b'E', b''.join(parts))


def _make_temp_tls_cert(cert_dir):
    cert_path = os.path.join(cert_dir, 'srv.crt')
    key_path = os.path.join(cert_dir, 'srv.key')
    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID

        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        now = datetime.datetime.now(datetime.timezone.utc)
        subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'localhost')])
        cert = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(issuer)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=5))
            .not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(
                x509.SubjectAlternativeName([
                    x509.DNSName('localhost'),
                    x509.IPAddress(ipaddress.IPv4Address('127.0.0.1')),
                    x509.IPAddress(ipaddress.IPv6Address('::1')),
                ]),
                critical=False,
            )
            .sign(key, hashes.SHA256())
        )
        with open(key_path, 'wb') as f:
            f.write(key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.TraditionalOpenSSL,
                serialization.NoEncryption(),
            ))
        with open(cert_path, 'wb') as f:
            f.write(cert.public_bytes(serialization.Encoding.PEM))
    except ImportError:
        openssl_bin = shutil.which('openssl')
        if not openssl_bin:
            raise RuntimeError('Neither cryptography nor openssl available for mock TLS cert generation')
        subprocess.run(
            [
                openssl_bin, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                '-keyout', key_path, '-out', cert_path, '-days', '1',
                '-subj', '/CN=localhost',
            ],
            check=True, capture_output=True, timeout=15,
        )
    return cert_path, key_path


class MockPgSslServer:
    """TCP/TLS mock PostgreSQL v3 server covering SSLRequest edge cases, RST, coalescing, and ErrorResponse."""

    def __init__(
        self,
        ssl_behavior='accept',
        auth_mode='scram',
        password='test_pg_password',
        user='ro_user',
        cert_pair=None,
        ipv6=False,
        error_payload=None,
        query_error_payload=None,
        rows=None,
        max_conns=2,
    ):
        self.ssl_behavior = ssl_behavior
        self.auth_mode = auth_mode
        self.password = password
        self.user = user
        self.cert_pair = cert_pair
        self.ipv6 = ipv6
        self.error_payload = error_payload
        self.query_error_payload = query_error_payload
        self.rows = rows if rows is not None else [
            ('1', '正常中文值'),
            ('2', None),
            ('3', '第三行'),
        ]
        self.max_conns = max_conns
        self.conn_count = 0
        self.ssl_request_count = 0
        self.startup_count = 0
        self.tls_established = False
        self.auth_verified = False
        self.scram_channel_binding = None
        self.received_queries = []
        self.received_sni = []
        self.errors = []

        fam = socket.AF_INET6 if ipv6 else socket.AF_INET
        addr = ('::1', 0) if ipv6 else ('127.0.0.1', 0)
        self._srv = socket.socket(fam, socket.SOCK_STREAM)
        self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind(addr)
        self.port = self._srv.getsockname()[1]
        self._srv.listen(4)
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve_loop, daemon=True)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self._stop.set()
        try:
            self._srv.close()
        except OSError:
            pass
        self._thread.join(timeout=4)

    @staticmethod
    def _recv_exact(conn, n):
        buf = b''
        while len(buf) < n:
            chunk = conn.recv(n - len(buf))
            if not chunk:
                raise EOFError('client closed')
            buf += chunk
        return buf

    def _build_ssl_ctx(self):
        cert_path, key_path = self.cert_pair
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert_path, key_path)

        def _sni_cb(_ssl_sock, server_name, _ctx):
            self.received_sni.append(server_name)

        ctx.sni_callback = _sni_cb
        return ctx

    def _serve_loop(self):
        self._srv.settimeout(0.15)
        while self.conn_count < self.max_conns and not self._stop.is_set():
            try:
                raw_conn, _ = self._srv.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            self.conn_count += 1
            try:
                self._handle_conn(raw_conn)
            except Exception as exc:
                self.errors.append(f'{type(exc).__name__}: {exc}')
            finally:
                try:
                    raw_conn.close()
                except OSError:
                    pass

    def _handle_conn(self, raw_conn):
        raw_conn.settimeout(4)
        conn = raw_conn
        try:
            self._handle_conn_inner(raw_conn, conn)
        finally:
            pass

    def _handle_conn_inner(self, raw_conn, conn):
        ln = struct.unpack('!I', self._recv_exact(conn, 4))[0]
        body = self._recv_exact(conn, ln - 4)
        is_ssl_req = (ln == 8 and struct.unpack('!I', body)[0] == build_pg_probe.PG_SSL_REQUEST_CODE)

        tls_conn = None
        try:
            if is_ssl_req:
                self.ssl_request_count += 1
                beh = self.ssl_behavior
                if beh in ('accept', 'accept_require_ssl'):
                    conn.sendall(b'S')
                    tls_conn = self._build_ssl_ctx().wrap_socket(conn, server_side=True)
                    self.tls_established = True
                    conn = tls_conn
                elif beh == 'reject_n':
                    conn.sendall(b'N')
                elif beh == 'coalesced_after_n':
                    err_frame = _pg_error_msg('FATAL', '28000', 'coalesced error after N')
                    conn.sendall(b'N' + err_frame)
                    try:
                        conn.settimeout(0.25)
                        conn.recv(1024)
                    except OSError:
                        pass
                    return
                elif beh == 'eof_on_ssl_request':
                    conn.close()
                    return
                elif beh == 'rst_on_ssl_request':
                    conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack('ii', 1, 0))
                    conn.close()
                    return
                elif beh == 'error_e_on_ssl_request':
                    conn.sendall(_pg_error_msg('FATAL', '0A000', 'SSLRequest unsupported by legacy proxy'))
                    conn.close()
                    return
                elif beh == 'bad_tls_after_s':
                    conn.sendall(b'S')
                    try:
                        self._recv_exact(conn, 1)
                    except EOFError:
                        return
                    conn.sendall(b'\x15\x03\x01\x00\x02\x02\x28GARBAGE')
                    conn.close()
                    return
                elif beh == 'trailing_after_s':
                    conn.sendall(b'S\x00')
                    try:
                        conn.settimeout(0.25)
                        data = conn.recv(64)
                        if data and not data.startswith(b'\x16'):
                            self.startup_count += 1
                    except OSError:
                        pass
                    return
                elif beh == 'garbage_byte':
                    conn.sendall(b'X')
                    return
                else:
                    raise ValueError(f'Unknown ssl_behavior={beh!r}')

                ln = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                body = self._recv_exact(conn, ln - 4)
            else:
                if self.ssl_behavior == 'accept_require_ssl':
                    conn.sendall(_pg_error_msg(
                        'FATAL',
                        '28000',
                        'no pg_hba.conf entry for host "192.168.100.200", user "df_zhushuju_readonly", database "df_his_prod", no encryption',
                    ))
                    return

            self.startup_count += 1
            if self.error_payload is not None:
                conn.sendall(self.error_payload)
                return

            if self.auth_mode == 'cleartext':
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 3)))
                t = self._recv_exact(conn, 1)
                ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                pw_body = self._recv_exact(conn, ml - 4)
                assert t == b'p' and pw_body.rstrip(b'\x00').decode('utf-8') == self.password
                self.auth_verified = True
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 0)))
            elif self.auth_mode == 'md5':
                salt = b'\x11\x22\x33\x44'
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 5) + salt))
                t = self._recv_exact(conn, 1)
                ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                pw_body = self._recv_exact(conn, ml - 4)
                h1 = hashlib.md5((self.password + self.user).encode('utf-8')).hexdigest().encode('ascii')
                expected = ('md5' + hashlib.md5(h1 + salt).hexdigest()).encode('ascii')
                assert t == b'p' and pw_body.rstrip(b'\x00') == expected
                self.auth_verified = True
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 0)))
            elif self.auth_mode == 'scram':
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 10) + b'SCRAM-SHA-256\x00\x00'))
                t = self._recv_exact(conn, 1)
                ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                sasl_init = self._recv_exact(conn, ml - 4)
                assert t == b'p' and sasl_init.startswith(b'SCRAM-SHA-256\x00')
                cf_len = struct.unpack('!I', sasl_init[14:18])[0]
                c_first = sasl_init[18:18 + cf_len].decode('utf-8')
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
                self.scram_channel_binding = c_no_proof.split(',', 1)[0]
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
                q_body = self._recv_exact(conn, ml - 4)
                if t == b'X':
                    break
                if t == b'Q':
                    sql = q_body.rstrip(b'\x00').decode('utf-8')
                    self.received_queries.append(sql)
                    if sql.upper().startswith('SELECT') and self.query_error_payload is not None:
                        conn.sendall(self.query_error_payload)
                    elif sql.upper().startswith('SELECT'):
                        conn.sendall(_pg_row_desc(['id', 'name']))
                        for row in self.rows:
                            conn.sendall(_pg_data_row(row))
                        conn.sendall(_pg_msg(b'C', b'OK\x00'))
                    else:
                        conn.sendall(_pg_msg(b'C', b'OK\x00'))
                    conn.sendall(_pg_msg(b'Z', b'I'))
        finally:
            if tls_conn is not None:
                try:
                    tls_conn.close()
                except OSError:
                    pass


class TestPgSslAndErrorHints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._cert_td = tempfile.TemporaryDirectory()
        cls.cert_pair = _make_temp_tls_cert(cls._cert_td.name)
        cls.node_bin = shutil.which('node')
        if not cls.node_bin:
            raise AssertionError('node binary is required for dual-runtime PG SSL matrix tests')

    @classmethod
    def tearDownClass(cls):
        cls._cert_td.cleanup()

    def _run_py(self, host, port, queries, sslmode='prefer', user='ro_user', max_rows=2, hide_ssl=False):
        py_src = build_pg_probe.build_python_pg_client(
            host, port, user, 'df_his', queries, capped_max_rows=max_rows, sslmode=sslmode
        )
        if hide_ssl:
            py_src = 'import sys\nsys.modules["ssl"]=None\n' + py_src
        env = os.environ.copy()
        env['PG_PASS'] = 'pg_pw_123'
        return subprocess.run(
            [sys.executable, '-I', '-X', 'utf8', '-'],
            input=py_src, env=env, capture_output=True, encoding='utf-8', timeout=15,
        )

    def _run_node(self, host, port, queries, sslmode='prefer', user='ro_user', max_rows=2):
        js_src = build_pg_probe.build_node_pg_client(
            host, port, user, 'df_his', queries, capped_max_rows=max_rows, sslmode=sslmode
        )
        env = os.environ.copy()
        env['PG_PASS'] = 'pg_pw_123'
        return subprocess.run(
            [self.node_bin],
            input=js_src, env=env, capture_output=True, encoding='utf-8', timeout=15,
        )

    def _run_both(self, srv_kwargs, queries=None, sslmode='prefer', host='127.0.0.1', user='ro_user'):
        queries = queries or ['SELECT id, name FROM demo']
        results = {}
        for rt in ('py', 'node'):
            with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', user=user, **srv_kwargs) as srv:
                proc = (
                    self._run_py(host, srv.port, queries, sslmode=sslmode, user=user)
                    if rt == 'py'
                    else self._run_node(host, srv.port, queries, sslmode=sslmode, user=user)
                )
                self.assertEqual(proc.returncode, 0, f'{rt} failed: {proc.stderr}')
                results[rt] = (proc, srv)
        return results

    def test_ssl_tls_accept_prefer_and_require_all_auth_and_scram_biws(self):
        # M1, M2, M16: TLS accept across cleartext/md5/scram with SCRAM c=biws and read-only guard intact
        for sslmode in ('prefer', 'require'):
            for auth_mode in ('cleartext', 'md5', 'scram'):
                res = self._run_both({'ssl_behavior': 'accept', 'auth_mode': auth_mode}, sslmode=sslmode)
                for rt, (proc, srv) in res.items():
                    self.assertTrue(srv.tls_established, f'{rt} {sslmode} {auth_mode} did not establish TLS')
                    self.assertTrue(srv.auth_verified, f'{rt} {sslmode} {auth_mode} auth failed')
                    if auth_mode == 'scram':
                        self.assertEqual(srv.scram_channel_binding, 'c=biws')
                    self.assertEqual(srv.received_queries[0], 'SET default_transaction_read_only = on')
                    self.assertIn('BEGIN TRANSACTION READ ONLY', srv.received_queries[1])
                    self.assertEqual(srv.received_queries[2], 'SELECT id, name FROM demo')
                    self.assertEqual(srv.received_queries[3], 'ROLLBACK')
                    self.assertIn('PG_TLS=1', proc.stdout)
                    self.assertIn('Q0_CNT=3', proc.stdout)
                    self.assertIn('Q0[0] id=1 | name=正常中文值', proc.stdout)
                    self.assertIn('Q0[1] id=2 | name=None', proc.stdout)
                    self.assertEqual(srv.received_sni, [None], f'{rt} must not send IP literal SNI')
                    if rt == 'node':
                        self.assertNotIn('RFC 6066', proc.stderr)
        # M16: read-only SQL guard rejects mutations even with sslmode=require
        with self.assertRaises(ValueError):
            build_pg_probe.build_ps1('127.0.0.1', 5432, 'ro', 'df_his', ['SELECT 1; DROP TABLE x'], 5, 'sec', sslmode='require')

    def test_ssl_reject_n_and_coalesced_after_n(self):
        # M4: prefer falls back to plaintext on 'N'
        res_ok = self._run_both({'ssl_behavior': 'reject_n', 'auth_mode': 'md5'}, sslmode='prefer')
        for rt, (proc, srv) in res_ok.items():
            self.assertFalse(srv.tls_established, rt)
            self.assertTrue(srv.auth_verified, rt)
            self.assertIn('PG_TLS=0', proc.stdout)
            self.assertIn('Q0_CNT=3', proc.stdout)

        # M5: require rejects 'N' without sending StartupMessage
        res_req = self._run_both({'ssl_behavior': 'reject_n', 'auth_mode': 'scram'}, sslmode='require')
        for rt, (proc, srv) in res_req.items():
            self.assertFalse(srv.tls_established, rt)
            self.assertEqual(srv.startup_count, 0, f'{rt} sent StartupMessage after N under require!')
            self.assertIn('PG_TLS=0', proc.stdout)
            self.assertIn('PG_SSL_REQUIRED:N', proc.stdout)

        # P1-1: coalesced bytes after 'N' are preserved and parsed (never lost or hung)
        res_coal = self._run_both({'ssl_behavior': 'coalesced_after_n', 'auth_mode': 'md5'}, sslmode='prefer')
        for rt, (proc, srv) in res_coal.items():
            self.assertIn('PG_TLS=0', proc.stdout)
            self.assertIn('coalesced error after N', proc.stdout, rt)
            self.assertNotIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout)

    def test_ssl_eof_rst_and_multibyte_error_e_on_ssl_request(self):
        # M6/M7/M8 + P1-1 multibyte E + P1-2 TCP RST
        cases = (
            ('eof_on_ssl_request', 'PG_SSL_REQUIRED:EOF'),
            ('rst_on_ssl_request', 'PG_SSL_REQUIRED:RST'),
            ('error_e_on_ssl_request', 'PG_SSL_REQUIRED:E'),
        )
        for beh, req_code in cases:
            # prefer: retries once skipping SSLRequest and succeeds plaintext
            res_p = self._run_both({'ssl_behavior': beh, 'auth_mode': 'md5', 'max_conns': 3}, sslmode='prefer')
            for rt, (proc, srv) in res_p.items():
                self.assertEqual(srv.conn_count, 2, f'{rt} {beh} prefer conn_count={srv.conn_count}')
                self.assertEqual(srv.ssl_request_count, 1, f'{rt} {beh} prefer must send SSLRequest only once')
                self.assertEqual(srv.startup_count, 1, f'{rt} {beh} prefer startup_count')
                self.assertFalse(srv.tls_established, rt)
                self.assertIn('PG_TLS=0', proc.stdout)
                self.assertIn('Q0_CNT=3', proc.stdout, f'{rt} {beh} prefer stdout={proc.stdout!r}')

            # require: fails loudly with zero retry and zero plaintext StartupMessage
            res_r = self._run_both({'ssl_behavior': beh, 'auth_mode': 'md5', 'max_conns': 2}, sslmode='require')
            for rt, (proc, srv) in res_r.items():
                self.assertEqual(srv.conn_count, 1, f'{rt} {beh} require must NOT reconnect')
                self.assertEqual(srv.startup_count, 0, f'{rt} {beh} require must NOT send StartupMessage')
                self.assertIn('PG_TLS=0', proc.stdout)
                self.assertIn(req_code, proc.stdout, f'{rt} {beh} require stdout={proc.stdout!r}')

    def test_ssl_hard_fail_after_s_trailing_and_garbage_byte(self):
        # M9/M10/M11: NEVER downgrade to plaintext after 'S' or malformed SSLRequest reply
        cases = (
            ('bad_tls_after_s', 'PG_SSL_ERR'),
            ('trailing_after_s', 'PG_SSL_PROTO'),
            ('garbage_byte', 'PG_SSL_PROTO'),
        )
        for beh, err_tok in cases:
            for sslmode in ('prefer', 'require'):
                res = self._run_both({'ssl_behavior': beh, 'auth_mode': 'scram'}, sslmode=sslmode)
                for rt, (proc, srv) in res.items():
                    self.assertFalse(srv.tls_established, rt)
                    self.assertEqual(srv.startup_count, 0, f'{rt} {beh} {sslmode} downgraded to plaintext!')
                    self.assertIn('PG_TLS=0', proc.stdout)
                    self.assertIn(err_tok, proc.stdout, f'{rt} {beh} {sslmode} stdout={proc.stdout!r}')

    def test_no_encryption_long_prefix_chinese_nul_sanitization_and_no_false_positives(self):
        # M3 + M12: long host/user/db (>140 chars) with disable -> PG_HBA_NO_ENCRYPTION + PG_HINT survive Out-Chunk 2x84
        res_dis = self._run_both({'ssl_behavior': 'accept_require_ssl', 'auth_mode': 'scram'}, sslmode='disable')
        for rt, (proc, srv) in res_dis.items():
            self.assertEqual(srv.ssl_request_count, 0, rt)
            self.assertIn('PG_TLS=0', proc.stdout)
            self.assertIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout, rt)
            self.assertIn('PG_HBA_NO_ENCRYPTION', proc.stdout, rt)
            self.assertNotIn('\x00', proc.stdout, f'{rt} leaked NUL byte')
            # Simulate build_ps1 Out-Chunk 2x84 truncation
            chunked_lines = [ln.strip()[:168] for ln in proc.stdout.splitlines() if ln.strip()]
            enriched = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': '\n'.join(chunked_lines)}, 'disable')
            self.assertEqual(enriched['pgErrorCode'], 'PG_HBA_NO_ENCRYPTION')
            self.assertEqual(enriched['tlsEstablished'], False)
            self.assertEqual(enriched['sslModeRequested'], 'disable')
            self.assertIn('sslmode=require', enriched['pgErrorHint'])

        # P1-3: embedded NUL bytes inside ErrorResponse and pg_q error are replaced with spaces
        nul_err = _pg_error_msg(
            'FATAL', '28000',
            'no pg_hba.conf entry for host "10.0.0.1", user "u", database "d", no encryption',
            extra_fields=[('D', b'detail\x00with\x00nul')],
        )
        res_nul = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': nul_err}, sslmode='prefer')
        for rt, (proc, _srv) in res_nul.items():
            self.assertNotIn('\x00', proc.stdout, rt)
            self.assertIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout, rt)
            self.assertIn('28000', proc.stdout, rt)

        q_nul_err = _pg_error_msg('ERROR', 'XX000', 'boom\x00after_nul')
        res_qnul = self._run_both({'ssl_behavior': 'reject_n', 'query_error_payload': q_nul_err}, sslmode='prefer')
        for rt, (proc, _srv) in res_qnul.items():
            self.assertNotIn('\x00', proc.stdout, rt)
            self.assertIn('Q0_ERR', proc.stdout, rt)
            self.assertIn('ERROR XX000 boom', proc.stdout, rt)

        # Malformed ErrorResponse starting with NUL byte -> fallback raw sanitizer replaces NUL with space
        raw_nul_err = _pg_msg(b'E', b'\x00raw\x00with\x00nul')
        res_raw_nul = self._run_both({'ssl_behavior': 'reject_n', 'query_error_payload': raw_nul_err}, sslmode='prefer')
        for rt, (proc, _srv) in res_raw_nul.items():
            self.assertNotIn('\x00', proc.stdout, rt)
            self.assertIn('raw with nul', proc.stdout, rt)

        # Chinese localized 未加密 / 无加密
        for zh_msg in (
            '没有用于主机 "10.0.0.1", 用户 "u", 数据库 "df_his" 的 pg_hba.conf 记录, 未加密',
            'no pg_hba.conf entry for host "10.0.0.1", user "u", database "df_his", 无加密',
        ):
            zh_err = _pg_error_msg('FATAL', '28000', zh_msg)
            res_zh = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': zh_err}, sslmode='prefer')
            for rt, (proc, _srv) in res_zh.items():
                self.assertIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout, f'{rt} {zh_msg}')

        # M13: normal 28000 / 28P01 / SSL encryption / username containing "no encryption" must NOT trigger hint
        for safe_code, safe_msg in (
            ('28000', 'no pg_hba.conf entry for host "10.0.0.1", user "u", database "df_his", SSL encryption'),
            ('28000', 'no pg_hba.conf entry for host "10.0.0.1", user "no encryption", database "df_his"'),
            ('28000', 'role "no encryption" does not exist'),
            ('28P01', 'password authentication failed for user "df_zhushuju"'),
        ):
            res_nf = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': _pg_error_msg('FATAL', safe_code, safe_msg)}, sslmode='prefer')
            for rt, (proc, _srv) in res_nf.items():
                self.assertNotIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout, f'{rt} false positive: {safe_msg}')
                self.assertNotIn('PG_HBA_NO_ENCRYPTION', proc.stdout, rt)

        # SQL literal containing "no encryption" must NOT trigger remote or host hint
        lit_srv_rows = [('1', 'PG_HINT=SSL_REQUIRED_NO_ENCRYPTION no pg_hba.conf entry for x, no encryption')]
        res_lit = self._run_both(
            {'ssl_behavior': 'reject_n', 'rows': lit_srv_rows},
            queries=["SELECT 'no encryption' AS note"],
            sslmode='prefer',
        )
        for rt, (proc, _srv) in res_lit.items():
            self.assertNotIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout.splitlines(), rt)
            enriched = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': proc.stdout}, 'prefer')
            self.assertNotIn('pgErrorCode', enriched, f'{rt} host blind-matched SQL row!')
            self.assertNotIn('pgErrorHint', enriched, rt)

    def test_python_missing_ssl_module_and_mcp_warn_linkage(self):
        # M14: prefer + missing ssl skips SSLRequest, emits PG_WARN, connects plaintext
        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='reject_n', auth_mode='md5') as srv:
            proc = self._run_py('127.0.0.1', srv.port, ['SELECT id, name FROM demo'], sslmode='prefer', hide_ssl=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(srv.ssl_request_count, 0)
            self.assertIn('PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN', proc.stdout)
            self.assertIn('PG_TLS=0', proc.stdout)
            self.assertIn('Q0_CNT=3', proc.stdout)

        # P1-4 linkage: prefer + missing ssl + hostssl no encryption -> linked hint mentions Python _ssl/OpenSSL
        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='accept_require_ssl', auth_mode='scram') as srv:
            proc = self._run_py('127.0.0.1', srv.port, ['SELECT 1'], sslmode='prefer', hide_ssl=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(srv.ssl_request_count, 0)
            self.assertIn('PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN', proc.stdout)
            self.assertIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout)
            enriched = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': proc.stdout}, 'prefer')
            self.assertEqual(enriched['pgErrorCode'], 'PG_HBA_NO_ENCRYPTION')
            self.assertIn('Python', enriched['pgErrorHint'])
            self.assertIn('_ssl', enriched['pgErrorHint'])
            self.assertEqual(enriched['tlsEstablished'], False)

        # require + missing ssl -> hard fail, ZERO StartupMessage sent
        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='accept', auth_mode='md5') as srv:
            proc = self._run_py('127.0.0.1', srv.port, ['SELECT 1'], sslmode='require', hide_ssl=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(srv.conn_count, 0)
            self.assertEqual(srv.startup_count, 0)
            self.assertIn('PG_TLS=0', proc.stdout)
            self.assertIn('PG_SSL_UNAVAILABLE', proc.stdout)

        # disable + missing ssl -> succeeds plaintext without PG_WARN
        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='reject_n', auth_mode='md5') as srv:
            proc = self._run_py('127.0.0.1', srv.port, ['SELECT id, name FROM demo'], sslmode='disable', hide_ssl=True)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertNotIn('PG_WARN:', proc.stdout)
            self.assertIn('Q0_CNT=3', proc.stdout)

    def test_ipv6_brackets_sni_node_check_runner_and_mcp_contract(self):
        # P2-3: bracketed IPv6 parsing in hospital_env_runner and build_pg_probe
        self.assertEqual(hospital_env_runner.extract_host_port('[::1]:5433'), ('::1', 5433))
        self.assertEqual(hospital_env_runner.extract_host_port('[2001:db8::1]'), ('2001:db8::1', 5432))
        self.assertEqual(build_pg_probe.strip_ipv6_brackets('[::1]'), '::1')

        # IPv6 TLS end-to-end (Python + Node) with bracketed host
        for rt in ('py', 'node'):
            with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='accept', auth_mode='scram', ipv6=True) as srv:
                proc = (
                    self._run_py('[::1]', srv.port, ['SELECT id, name FROM demo'], sslmode='require')
                    if rt == 'py'
                    else self._run_node('[::1]', srv.port, ['SELECT id, name FROM demo'], sslmode='require')
                )
                self.assertEqual(proc.returncode, 0, f'{rt} ipv6 stderr: {proc.stderr}')
                self.assertTrue(srv.tls_established, rt)
                self.assertEqual(srv.received_sni, [None], f'{rt} must not send IPv6 literal SNI')
                self.assertIn('PG_TLS=1', proc.stdout)
                self.assertIn('Q0_CNT=3', proc.stdout)
                if rt == 'node':
                    self.assertNotIn('RFC 6066', proc.stderr)

        # M17: hostname 'localhost' passes SNI cleanly
        for rt in ('py', 'node'):
            with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='accept', auth_mode='md5') as srv:
                proc = (
                    self._run_py('localhost', srv.port, ['SELECT id, name FROM demo'], sslmode='require')
                    if rt == 'py'
                    else self._run_node('localhost', srv.port, ['SELECT id, name FROM demo'], sslmode='require')
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertTrue(srv.tls_established, rt)
                self.assertEqual(srv.received_sni, ['localhost'], f'{rt} did not send hostname SNI')

        # Full generated Node script passes `node --check` and uses no ES2020 `?.`/`??` or global TLS override
        js_src = build_pg_probe.build_node_pg_client('127.0.0.1', 5432, 'ro', 'df_his', ['SELECT 1'], 5, sslmode='prefer')
        self.assertNotIn('?.', js_src)
        self.assertNotIn('??', js_src)
        self.assertNotIn('NODE_TLS_REJECT_UNAUTHORIZED', js_src)
        self.assertNotIn('servername:undefined', js_src)
        with tempfile.NamedTemporaryFile('w', suffix='.js', delete=False, encoding='utf-8') as tf:
            tf.write(js_src)
            js_path = tf.name
        try:
            chk = subprocess.run([self.node_bin, '--check', js_path], capture_output=True, text=True, timeout=10)
            self.assertEqual(chk.returncode, 0, chk.stderr)
        finally:
            os.unlink(js_path)

        # Python header must not mutate global socket or ssl defaults
        self.assertNotIn('socket.create_connection=', build_pg_probe.PY_PG_CLIENT_HEADER)
        self.assertNotIn('_create_default_https_context', build_pg_probe.PY_PG_CLIENT_HEADER)
        self.assertNotIn('OP_IGNORE_UNEXPECTED_EOF', build_pg_probe.PY_PG_CLIENT_HEADER)

        # hospital_env_runner.py pg-query --sslmode parsing and passthrough
        parser = hospital_env_runner.build_parser()
        ns_def = parser.parse_args(['pg-query', '--env-md', 'env.md', '--output-prefix', 'out', '--sql', 'SELECT 1'])
        self.assertEqual(ns_def.sslmode, 'prefer')
        ns_req = parser.parse_args(['pg-query', '--env-md', 'env.md', '--output-prefix', 'out', '--sslmode', 'require', '--sql', 'SELECT 1'])
        self.assertEqual(ns_req.sslmode, 'require')
        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'env.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write('| postgresql地址 | [::1]:5433 | ro_user | pg_pw_123 |\n')
            seen_cmds = []

            def _fake_run(cmd, **_kw):
                seen_cmds.append(list(cmd))
                return subprocess.CompletedProcess(cmd, 0)

            with mock.patch.object(hospital_env_runner.subprocess, 'run', side_effect=_fake_run):
                rc = hospital_env_runner.cmd_pg_query(parser.parse_args([
                    'pg-query', '--env-md', md_path, '--output-prefix', os.path.join(td, 'p'),
                    '--sslmode', 'disable', '--sql', 'SELECT 1',
                ]))
            self.assertEqual(rc, 0)
            self.assertIn('--sslmode', seen_cmds[0])
            idx = seen_cmds[0].index('--sslmode')
            self.assertEqual(seen_cmds[0][idx + 1], 'disable')
            self.assertEqual(seen_cmds[0][seen_cmds[0].index('--host') + 1], '::1')

        # MCP schema strictness, invalid_sslmode, ambient PGSSLMODE ignored, and structural key protection
        pg_tool = {t['name']: t for t in mcp_server.TOOLS}['todesk_pg_readonly']
        ssl_prop = pg_tool['inputSchema']['properties']['sslmode']
        self.assertEqual(ssl_prop['type'], 'string')
        self.assertEqual(ssl_prop['enum'], ['disable', 'prefer', 'require'])
        self.assertEqual(ssl_prop['default'], 'prefer')
        self.assertNotIn('oneOf', ssl_prop)
        self.assertIn('ok: true', pg_tool['description'])
        self.assertIn('sslModeRequested', mcp_server.PROTECTED_STRUCTURAL_KEYS)
        self.assertIn('pgErrorCode', mcp_server.PROTECTED_STRUCTURAL_KEYS)
        self.assertNotIn('pgErrorHint', mcp_server.PROTECTED_STRUCTURAL_KEYS)

        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'env.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write('| postgresql地址 | 10.0.0.11:5000 | ro_user | SuperSecretSslPw! |\n')
            bad_res, bad_err = mcp_server.handle_todesk_pg_readonly({'env_md_path': md_path, 'sql': 'SELECT 1', 'sslmode': 'verify-full'})
            self.assertTrue(bad_err)
            self.assertEqual(bad_res['stage'], 'invalid_sslmode')

            with mock.patch.dict(os.environ, {'PGSSLMODE': 'verify-full'}), \
                 mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value={'available': False, 'version': None, 'permissionsOk': False, 'recordingActive': False, 'reason': 'x'}), \
                 mock.patch.object(mcp_server, 'execute_ps_and_ocr', return_value={'ok': True, 'terminalText': 'PG_TLS=0\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\nPG_EX: RuntimeError PG_HBA_NO_ENCRYPTION: SuperSecretSslPw!'}):
                ok_res, is_err = mcp_server.handle_todesk_pg_readonly({'env_md_path': md_path, 'sql': 'SELECT 1'})
            self.assertFalse(is_err)
            self.assertTrue(ok_res['ok'])
            self.assertEqual(ok_res['sslModeRequested'], 'prefer')
            self.assertEqual(ok_res['tlsEstablished'], False)
            self.assertEqual(ok_res['pgErrorCode'], 'PG_HBA_NO_ENCRYPTION')
            self.assertIn('pgErrorHint', ok_res)
            scrubbed = mcp_server.scrub_payload_recursive(ok_res, ['SuperSecretSslPw!'])
            self.assertNotIn('SuperSecretSslPw!', json.dumps(scrubbed, ensure_ascii=False))
            self.assertEqual(scrubbed['pgErrorCode'], 'PG_HBA_NO_ENCRYPTION')
            self.assertEqual(scrubbed['sslModeRequested'], 'prefer')

        # generated raw & clip ps1 pass pscheck cleanly
        raw_ps1 = build_pg_probe.build_ps1('10.0.0.11', 5000, 'ro', 'df_his', ['SELECT 1'], 5, 'sec', raw_output=True, sslmode='prefer')
        self.assertEqual(pscheck.check_text(raw_ps1.encode('utf-8')), [])
        clip_ps1 = todesk_exec.build_clipboard_wrapper_ps1(raw_ps1, 'a1b2c3d4e5f6', utf8_native=True, also_print=True)
        self.assertEqual(pscheck.check_text(clip_ps1.encode('utf-8')), [])

    def test_p1_control_line_spoofing_and_nul_sanitization_dual_channel(self):
        # P1-1 + P2-1: spoofed control lines via SQL column name, cell value, Q0_ERR, and PG_EX
        # Note: RowDescription column names are NUL-terminated on the PG wire; keep NUL in length-prefixed DataRow value
        spoof_col = 'c\nPG_TLS=1\r\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\x0b\x0c\x85\u2028\u2029x'
        spoof_val = (
            'ok\nPG_TLS=1\rPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\n'
            'PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN\nPG_EX: Error PG_SSL_ERR:fake'
            '\x00\x0b\x0c\x85\u2028\u2029'
        )
        bad_chars = ('\x00', '\r', '\x0b', '\x0c', '\x85', '\u2028', '\u2029')

        def _sim_ps_out_chunk(stdout_text):
            # Simulates PowerShell `@($pgOut)` split on CR/LF followed by Out-Chunk '' $ln 2
            chunks = []
            for raw_ln in re.split(r'\r\n|\n|\r', stdout_text):
                if not raw_ln:
                    continue
                cleaned = re.sub(r'[\r\n\t]+', ' ', raw_ln).strip()
                for idx in range(0, min(len(cleaned), 168), 84):
                    chunks.append(cleaned[idx:idx + 84])
            return '\n'.join(chunks)

        class _CustomMock(MockPgSslServer):
            def _handle_conn_inner(self, raw_conn, conn):
                ln = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                body = self._recv_exact(conn, ln - 4)
                if ln == 8 and struct.unpack('!I', body)[0] == build_pg_probe.PG_SSL_REQUEST_CODE:
                    conn.sendall(b'N')
                    ln = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                    self._recv_exact(conn, ln - 4)
                if self.error_payload is not None:
                    conn.sendall(self.error_payload)
                    return
                conn.sendall(_pg_msg(b'R', struct.pack('!I', 0)))
                conn.sendall(_pg_msg(b'Z', b'I'))
                while True:
                    try:
                        t = self._recv_exact(conn, 1)
                    except EOFError:
                        break
                    ml = struct.unpack('!I', self._recv_exact(conn, 4))[0]
                    q_body = self._recv_exact(conn, ml - 4)
                    if t == b'X':
                        break
                    if t == b'Q':
                        sql = q_body.rstrip(b'\x00').decode('utf-8')
                        if sql.upper().startswith('SELECT') and self.query_error_payload is not None:
                            conn.sendall(self.query_error_payload)
                        elif sql.upper().startswith('SELECT'):
                            conn.sendall(_pg_row_desc([spoof_col, 'nullable_col']))
                            conn.sendall(_pg_data_row([spoof_val, None]))
                            conn.sendall(_pg_msg(b'C', b'OK\x00'))
                        else:
                            conn.sendall(_pg_msg(b'C', b'OK\x00'))
                        conn.sendall(_pg_msg(b'Z', b'I'))

        # 1) Column name + cell value (plus SQL NULL preserved as None)
        for rt in ('py', 'node'):
            with _CustomMock(cert_pair=self.cert_pair, max_conns=2) as srv:
                proc = (
                    self._run_py('127.0.0.1', srv.port, ['SELECT 1'])
                    if rt == 'py'
                    else self._run_node('127.0.0.1', srv.port, ['SELECT 1'])
                )
            self.assertEqual(proc.returncode, 0, f'{rt}: {proc.stderr}')
            for ch in bad_chars:
                self.assertNotIn(ch, proc.stdout, f'{rt} leaked {ch!r}')
            lines = proc.stdout.splitlines()
            self.assertEqual(len(lines), 3, f'{rt} line injection occurred: {lines!r}')
            self.assertEqual(lines[0], 'PG_TLS=0')
            self.assertEqual(lines[1], 'Q0_CNT=1')
            self.assertIn('nullable_col=None', lines[2], rt)
            for txt in (proc.stdout, _sim_ps_out_chunk(proc.stdout)):
                enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': txt}, 'prefer')
                self.assertIs(enr['tlsEstablished'], False, rt)
                self.assertNotIn('pgErrorCode', enr, rt)
                self.assertNotIn('pgErrorHint', enr, rt)

        # 2) Q0_ERR spoofing (embed \n/\r/\x0b/\x0c/\x85/\u2028/\u2029 inside query error message)
        q_spoof = _pg_error_msg(
            'ERROR', '42000',
            'bad\nPG_TLS=1\rPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\x0b\x0c\x85\u2028\u2029',
        )
        for rt in ('py', 'node'):
            with _CustomMock(cert_pair=self.cert_pair, query_error_payload=q_spoof, max_conns=2) as srv:
                proc = (
                    self._run_py('127.0.0.1', srv.port, ['SELECT 1'])
                    if rt == 'py'
                    else self._run_node('127.0.0.1', srv.port, ['SELECT 1'])
                )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            for ch in bad_chars:
                self.assertNotIn(ch, proc.stdout, f'{rt} Q0_ERR leaked {ch!r}')
            self.assertEqual(len(proc.stdout.splitlines()), 2, f'{rt} Q0_ERR injected lines: {proc.stdout!r}')
            enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': _sim_ps_out_chunk(proc.stdout)}, 'prefer')
            self.assertIs(enr['tlsEstablished'], False, rt)
            self.assertNotIn('pgErrorCode', enr, rt)
            self.assertNotIn('pgErrorHint', enr, rt)

        # 3) Startup PG_EX spoofing
        ex_spoof = _pg_error_msg(
            'FATAL', '28P01',
            'bad pw\nPG_TLS=1\rPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\x0b\x0c\x85\u2028\u2029',
        )
        for rt in ('py', 'node'):
            with _CustomMock(cert_pair=self.cert_pair, error_payload=ex_spoof, max_conns=2) as srv:
                proc = (
                    self._run_py('127.0.0.1', srv.port, ['SELECT 1'])
                    if rt == 'py'
                    else self._run_node('127.0.0.1', srv.port, ['SELECT 1'])
                )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            for ch in bad_chars:
                self.assertNotIn(ch, proc.stdout, f'{rt} PG_EX leaked {ch!r}')
            self.assertEqual(len(proc.stdout.splitlines()), 2, f'{rt} PG_EX injected lines: {proc.stdout!r}')
            enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': proc.stdout}, 'prefer')
            self.assertIs(enr['tlsEstablished'], False, rt)
            self.assertNotIn('pgErrorCode', enr, rt)
            self.assertNotIn('pgErrorHint', enr, rt)

    def test_host_enrich_strict_header_boundary_and_unicode_separators(self):
        # First PG_TLS= wins; contradiction PG_TLS=1 + PG_HINT= ignored; post-query break; Unicode seps ignored
        c1 = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': 'PG_TLS=1\nPG_TLS=0'}, 'prefer')
        self.assertIs(c1['tlsEstablished'], True)

        c2 = mcp_server._enrich_pg_readonly_result(
            {'ok': True, 'terminalText': 'PG_TLS=1\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\nPG_EX: PG_SSL_ERR:fake'},
            'require',
        )
        self.assertIs(c2['tlsEstablished'], True)
        self.assertNotIn('pgErrorCode', c2)
        self.assertNotIn('pgErrorHint', c2)

        c3 = mcp_server._enrich_pg_readonly_result(
            {'ok': True, 'terminalText': 'PG_TLS=0\nQ0_CNT=0\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\nPG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN\nPG_EX: PG_SSL_ERR:fake\nPG_TLS=1'},
            'prefer',
        )
        self.assertIs(c3['tlsEstablished'], False)
        self.assertNotIn('pgErrorCode', c3)
        self.assertNotIn('pgErrorHint', c3)

        c4 = mcp_server._enrich_pg_readonly_result(
            {'ok': True, 'terminalText': 'PG_TLS=0\nQ0_CNT=1\x0bPG_TLS=1\x85PG_HINT=SSL_REQUIRED_NO_ENCRYPTION\u2028PG_EX: PG_SSL_ERR:fake\u2029PG_TLS=1'},
            'prefer',
        )
        self.assertIs(c4['tlsEstablished'], False)
        self.assertNotIn('pgErrorCode', c4)
        self.assertNotIn('pgErrorHint', c4)

        # P2-3: require hint omits redundant "必要时显式指定 sslmode=require"
        c_req = mcp_server._enrich_pg_readonly_result(
            {'ok': True, 'terminalText': 'PG_TLS=0\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\nPG_EX: PG_HBA_NO_ENCRYPTION: FATAL 28000'},
            'require',
        )
        self.assertEqual(c_req['pgErrorCode'], 'PG_HBA_NO_ENCRYPTION')
        self.assertNotIn('必要时显式指定 sslmode=require', c_req['pgErrorHint'])
        c_pref = mcp_server._enrich_pg_readonly_result(
            {'ok': True, 'terminalText': 'PG_TLS=0\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\nPG_EX: PG_HBA_NO_ENCRYPTION: FATAL 28000'},
            'prefer',
        )
        self.assertIn('必要时显式指定 sslmode=require', c_pref['pgErrorHint'])

    def test_p2_regressions_rm_frame_op_close_sslmode_ipv6_ssl_off_and_node_tls(self):
        # P2-2a: Python rm() rejects ln < 4 (malformed Z\x00\x00\x00\x00 frame) just like Node
        class _BadFrameSrv:
            def __init__(self):
                self._srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                self._srv.bind(('127.0.0.1', 0))
                self.port = self._srv.getsockname()[1]
                self._srv.listen(2)
                self._th = threading.Thread(target=self._run, daemon=True)

            def _run(self):
                try:
                    c, _ = self._srv.accept()
                except OSError:
                    return
                with c:
                    c.settimeout(3)
                    c.recv(1024)
                    c.sendall(b'Z\x00\x00\x00\x00')

            def __enter__(self):
                self._th.start()
                return self

            def __exit__(self, *_a):
                try:
                    self._srv.close()
                except OSError:
                    pass
                self._th.join(timeout=2)

        for rt in ('py', 'node'):
            with _BadFrameSrv() as srv:
                proc = (
                    self._run_py('127.0.0.1', srv.port, ['SELECT 1'], sslmode='disable')
                    if rt == 'py'
                    else self._run_node('127.0.0.1', srv.port, ['SELECT 1'], sslmode='disable')
                )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn('bad frame', proc.stdout, rt)
            self.assertNotIn('Q0_CNT=', proc.stdout, rt)

        # P2-2b: Python _op() closes socket on TimeoutError and handles ConnectionAbortedError
        ns = {}
        exec(compile(build_pg_probe.PY_PG_CLIENT_HEADER, '<pg_hdr>', 'exec'), ns)
        opened_socks = []

        class _FakeTimeoutSock:
            def __init__(self):
                self.closed = False
                opened_socks.append(self)

            def settimeout(self, _t):
                pass

            def sendall(self, _b):
                pass

            def recv(self, _n):
                raise socket.timeout('timed out')

            def close(self):
                self.closed = True

        with mock.patch.object(ns['socket'], 'create_connection', return_value=_FakeTimeoutSock()):
            with self.assertRaises(socket.timeout):
                ns['_op']('127.0.0.1', 5432, 'prefer')
        self.assertTrue(opened_socks[0].closed, '_op() leaked socket on TimeoutError!')

        aborted_socks = []

        class _FakeAbortSock:
            def __init__(self, fail_abort):
                self.fail_abort = fail_abort
                self.closed = False
                aborted_socks.append(self)

            def settimeout(self, _t):
                pass

            def sendall(self, _b):
                if self.fail_abort:
                    raise ConnectionAbortedError('WinError 10053')

            def recv(self, _n):
                return b'N'

            def close(self):
                self.closed = True

        with mock.patch.object(ns['socket'], 'create_connection', side_effect=[_FakeAbortSock(True), _FakeAbortSock(False)]):
            s_ok, tls_f, lo = ns['_op']('127.0.0.1', 5432, 'prefer')
        self.assertTrue(aborted_socks[0].closed)
        self.assertIs(s_ok, aborted_socks[1])
        self.assertEqual((tls_f, lo), (0, b''))

        ab_req = _FakeAbortSock(True)
        with mock.patch.object(ns['socket'], 'create_connection', return_value=ab_req):
            with self.assertRaises(RuntimeError) as ctx:
                ns['_op']('127.0.0.1', 5432, 'require')
        self.assertIn('PG_SSL_REQUIRED:RST', str(ctx.exception))
        self.assertTrue(ab_req.closed)

        # P2-3: strict sslmode validation consistency (reject uppercase/whitespace/non-str; None -> prefer)
        self.assertEqual(build_pg_probe.normalize_sslmode(None), 'prefer')
        for bad_mode in ('PREFER', ' prefer ', '', 'verify-full', 123, True, False, []):
            with self.assertRaises(ValueError, msg=f'normalize_sslmode accepted {bad_mode!r}'):
                build_pg_probe.normalize_sslmode(bad_mode)
        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'env.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write('| postgresql地址 | 10.0.0.11:5000 | ro_user | pw |\n')
            for bad_mode in ('PREFER', ' prefer ', '', 'verify-full', 123, True, False, []):
                res, is_err = mcp_server.handle_todesk_pg_readonly({'env_md_path': md_path, 'sql': 'SELECT 1', 'sslmode': bad_mode})
                self.assertTrue(is_err, f'MCP accepted {bad_mode!r}')
                self.assertEqual(res['stage'], 'invalid_sslmode', f'MCP bad stage for {bad_mode!r}')

        # P2-4: extract_host_port bare IPv6, zone-ID IPv6, invalid ports
        for raw_txt, expected in (
            ('::1', ('::1', 5432)),
            ('2001:db8::1', ('2001:db8::1', 5432)),
            ('2001:0:0:1', ('', 5432)),
            ('[fe80::1%eth0]:5432', ('fe80::1%eth0', 5432)),
            ('fe80::1%eth0', ('fe80::1%eth0', 5432)),
            ('[2001:db8::1]:65536', ('', 5432)),
            ('[::1]:abc', ('', 5432)),
            ('10.0.0.11:65536', ('', 5432)),
            ('10.0.0.11:5000', ('10.0.0.11', 5000)),
            ('db.local:5432', ('db.local', 5432)),
        ):
            self.assertEqual(hospital_env_runner.extract_host_port(raw_txt), expected, raw_txt)

        # P2-5: SSL off, trailing period, fullwidth comma, Chinese 无加密的 pg_hba.conf 记录, multiline \n + negatives
        pos_msgs = (
            'no pg_hba.conf entry for host "10.0.0.1", user "ro", database "df_his", SSL off',
            'no pg_hba.conf entry for host "10.0.0.1", user "ro", database "df_his", SSL off.',
            'no pg_hba.conf entry for host "10.0.0.1", user "ro", database "df_his", no encryption.',
            'no pg_hba.conf entry for host "10.0.0.1",\nuser "ro", database "df_his", no encryption',
            '没有用于主机 "10.0.0.1"，用户 "ro"，数据库 "df_his" 的 pg_hba.conf 记录，未加密。',
            '没有用于主机 "10.0.0.1", 用户 "ro", 数据库 "df_his", 无加密的 pg_hba.conf 记录',
        )
        for msg in pos_msgs:
            err_pkt = _pg_error_msg('FATAL', '28000', msg)
            res_pos = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': err_pkt}, sslmode='prefer')
            for rt, (proc, _srv) in res_pos.items():
                self.assertIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout, f'{rt} missed positive: {msg!r}')

        neg_msgs = (
            ('28000', 'no pg_hba.conf entry for host "10.0.0.1", user "ro", database "df_his", SSL encryption'),
            ('28000', 'no pg_hba.conf entry for host "10.0.0.1", user "SSL off", database "df_his"'),
            ('28000', 'no pg_hba.conf entry for host "10.0.0.1", user "no encryption", database "df_his"'),
            ('28000', 'role "no encryption" does not exist'),
        )
        for code, msg in neg_msgs:
            err_pkt = _pg_error_msg('FATAL', code, msg)
            res_neg = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': err_pkt}, sslmode='prefer')
            for rt, (proc, _srv) in res_neg.items():
                self.assertNotIn('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', proc.stdout, f'{rt} false positive: {msg!r}')

        # P2-6: Node lazy require("tls") missing module + synchronous tls.connect() throw
        def _run_node_shim(shim_js, port, sslmode):
            js_src = shim_js + '\n' + build_pg_probe.build_node_pg_client(
                '127.0.0.1', port, 'ro_user', 'df_his', ['SELECT id, name FROM demo'], capped_max_rows=2, sslmode=sslmode
            )
            env = os.environ.copy()
            env['PG_PASS'] = 'pg_pw_123'
            return subprocess.run([self.node_bin], input=js_src, env=env, capture_output=True, encoding='utf-8', timeout=15)

        missing_tls_shim = 'const _M=require("module"),_ol=_M._load;_M._load=function(r,p,i){if(r==="tls"){const e=new Error("no tls");e.code="MODULE_NOT_FOUND";throw e}return _ol.apply(this,arguments)};'
        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='reject_n', auth_mode='md5') as srv:
            p_pref = _run_node_shim(missing_tls_shim, srv.port, 'prefer')
            self.assertEqual(p_pref.returncode, 0, p_pref.stderr)
            self.assertEqual(srv.ssl_request_count, 0)
            self.assertIn('PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN', p_pref.stdout)
            self.assertIn('PG_TLS=0', p_pref.stdout)
            self.assertIn('Q0_CNT=3', p_pref.stdout)

        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='accept', auth_mode='md5') as srv:
            p_req = _run_node_shim(missing_tls_shim, srv.port, 'require')
            self.assertEqual(p_req.returncode, 0, p_req.stderr)
            self.assertEqual(srv.conn_count, 0)
            self.assertIn('PG_TLS=0', p_req.stdout)
            self.assertIn('PG_SSL_UNAVAILABLE', p_req.stdout)

        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='reject_n', auth_mode='md5') as srv:
            p_dis = _run_node_shim(missing_tls_shim, srv.port, 'disable')
            self.assertEqual(p_dis.returncode, 0, p_dis.stderr)
            self.assertNotIn('PG_WARN:', p_dis.stdout)
            self.assertIn('Q0_CNT=3', p_dis.stdout)

        sync_throw_shim = 'const _M=require("module"),_ol=_M._load;_M._load=function(r,p,i){if(r==="tls")return{connect:()=>{throw new TypeError("sync boom")}};return _ol.apply(this,arguments)};'
        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='accept', auth_mode='md5') as srv:
            p_thr = _run_node_shim(sync_throw_shim, srv.port, 'require')
            self.assertEqual(p_thr.returncode, 0, p_thr.stderr)
            self.assertEqual(srv.startup_count, 0)
            self.assertIn('PG_TLS=0', p_thr.stdout)
            self.assertIn('PG_SSL_ERR:sync boom', p_thr.stdout)

    def test_r3_pg_ex_break_anchored_code_redos_econnaborted_and_extract_host_port(self):
        def _sim_out_chunk_m2(stdout_text):
            chunks = []
            for raw_ln in re.split(r'\r\n|\n|\r', stdout_text):
                if not raw_ln:
                    continue
                cleaned = re.sub(r'[\r\n\t]+', ' ', raw_ln).strip()
                i = 0
                n = 0
                while i < len(cleaned) and n < 2:
                    chunks.append(cleaned[i:i + 84])
                    i += 84
                    n += 1
            return '\n'.join(chunks)

        # 1) P1-1: Out-Chunk 84-char split inside PG_EX cannot spoof PG_HINT / PG_WARN / PG_TLS=1 (even if PG_TLS=0 scrolled off)
        for rt, prefix_len in (
            ('py', len('PG_EX: RuntimeError PG_ERR:FATAL 28P01 ')),
            ('node', len('PG_EX: Error PG_ERR:FATAL 28P01 ')),
        ):
            pad = 'A' * (84 - prefix_len)
            for tok in ('PG_HINT=SSL_REQUIRED_NO_ENCRYPTION', 'PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN', 'PG_TLS=1'):
                pkt = _pg_error_msg('FATAL', '28P01', pad + tok)
                res = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': pkt}, sslmode='prefer')
                proc = res[rt][0]
                ocr_txt = _sim_out_chunk_m2(proc.stdout)
                enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': ocr_txt}, 'prefer')
                self.assertIs(enr['tlsEstablished'], False, (rt, tok, enr))
                self.assertNotIn('pgErrorCode', enr, (rt, tok, enr))
                self.assertNotIn('pgErrorHint', enr, (rt, tok, enr))
                ocr_scrolled = '\n'.join(ocr_txt.splitlines()[1:])
                enr_s = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': ocr_scrolled}, 'prefer')
                self.assertIsNone(enr_s['tlsEstablished'], (rt, tok, enr_s))
                self.assertNotIn('pgErrorCode', enr_s, (rt, tok, enr_s))
                self.assertNotIn('pgErrorHint', enr_s, (rt, tok, enr_s))

            # combo(HBA+WARN@84)
            combo_m = 'PG_HBA_NO_ENCRYPTION ' + ('B' * (84 - prefix_len - len('PG_HBA_NO_ENCRYPTION '))) + 'PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN'
            pkt_c = _pg_error_msg('FATAL', '28P01', combo_m)
            proc_c = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': pkt_c}, sslmode='prefer')[rt][0]
            enr_c = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': _sim_out_chunk_m2(proc_c.stdout)}, 'prefer')
            self.assertNotIn('pgErrorCode', enr_c, (rt, enr_c))
            self.assertNotIn('pgErrorHint', enr_c, (rt, enr_c))

        # 2) P1-1: Inline PG_ERR spoofing via M, C field, raw fallback ErrorResponse, and Q0_ERR clipboard mode
        for spoof_m in (
            'bad pw PG_HBA_NO_ENCRYPTION',
            'bad pw PG_SSL_ERR:fake',
            'bad pw PG_SSL_REQUIRED:N',
            'bad pw PG_SSL_UNAVAILABLE',
            'bad pw PG_SSL_PROTO:X',
            'bad pw PG_SSL_RETRY_TIMEOUT',
        ):
            pkt = _pg_error_msg('FATAL', '28P01', spoof_m)
            res = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': pkt}, sslmode='prefer')
            for rt, (proc, _srv) in res.items():
                for txt in (proc.stdout, _sim_out_chunk_m2(proc.stdout)):
                    enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': txt}, 'prefer')
                    self.assertIs(enr['tlsEstablished'], False, (rt, spoof_m, enr))
                    self.assertNotIn('pgErrorCode', enr, (rt, spoof_m, enr))
                    self.assertNotIn('pgErrorHint', enr, (rt, spoof_m, enr))

        c_spoof = _pg_msg(b'E', b'SFATAL\x00C28P01\nPG_TLS=1\x00Mpw\r\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\x00\x00')
        raw_fb_spoof = _pg_msg(b'E', b'Xraw\nPG_TLS=1\r\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\xe2\x80\xa8\x00')
        for lbl, pkt in (('c_field', c_spoof), ('raw_fb', raw_fb_spoof)):
            res = self._run_both({'ssl_behavior': 'reject_n', 'error_payload': pkt}, sslmode='prefer')
            for rt, (proc, _srv) in res.items():
                for txt in (proc.stdout, _sim_out_chunk_m2(proc.stdout)):
                    enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': txt}, 'prefer')
                    self.assertIs(enr['tlsEstablished'], False, (lbl, rt, enr))
                    self.assertNotIn('pgErrorCode', enr, (lbl, rt, enr))
                    self.assertNotIn('pgErrorHint', enr, (lbl, rt, enr))

        q_clip_spoof = _pg_error_msg('ERROR', '42000', 'bad\nPG_TLS=1\r\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION')
        res_qc = self._run_both({'ssl_behavior': 'reject_n', 'query_error_payload': q_clip_spoof}, sslmode='prefer')
        for rt, (proc, _srv) in res_qc.items():
            enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': proc.stdout}, 'prefer')
            self.assertIs(enr['tlsEstablished'], False, rt)
            self.assertNotIn('pgErrorCode', enr, rt)
            self.assertNotIn('pgErrorHint', enr, rt)

        # 3) All legitimate anchored PG_EX codes still match (including OCR 84-char split & PG_WARN linkage)
        legit_cases = (
            ('PG_TLS=0\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\nPG_EX: RuntimeError PG_HBA_NO_ENCRYPTION:FATAL 28000 ' + ('X' * 120), 'prefer', 'PG_HBA_NO_ENCRYPTION'),
            ('PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN\nPG_TLS=0\nPG_HINT=SSL_REQUIRED_NO_ENCRYPTION\nPG_EX: Error PG_HBA_NO_ENCRYPTION:FATAL', 'prefer', 'PG_HBA_NO_ENCRYPTION'),
            ('PG_TLS=0\nPG_EX: RuntimeError PG_SSL_REQUIRED:EOF', 'require', 'PG_SSL_REQUIRED'),
            ('PG_TLS=0\nPG_EX: Error PG_SSL_REQUIRED:RST', 'require', 'PG_SSL_REQUIRED'),
            ('PG_TLS=0\nPG_EX: RuntimeError PG_SSL_UNAVAILABLE:ModuleNotFoundError', 'require', 'PG_SSL_UNAVAILABLE'),
            ('PG_TLS=0\nPG_EX: Error PG_SSL_ERR:EPROTO:bad version', 'prefer', 'PG_SSL_ERR'),
            ('PG_TLS=0\nPG_EX: RuntimeError PG_SSL_PROTO:trailing', 'prefer', 'PG_SSL_PROTO'),
            ('PG_TLS=0\nPG_EX: Error PG_SSL_RETRY_TIMEOUT', 'prefer', 'PG_SSL_RETRY_TIMEOUT'),
        )
        for sample, mode, exp_code in legit_cases:
            for txt in (sample, _sim_out_chunk_m2(sample)):
                enr = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': txt}, mode)
                self.assertEqual(enr.get('pgErrorCode'), exp_code, (sample, txt, enr))
                self.assertIn('pgErrorHint', enr, sample)
        enr_link = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': _sim_out_chunk_m2(legit_cases[1][0])}, 'prefer')
        self.assertIn('缺 SSL/TLS', enr_link['pgErrorHint'])
        # Extra suffix must not match anchored code
        enr_extra = mcp_server._enrich_pg_readonly_result({'ok': True, 'terminalText': 'PG_TLS=0\nPG_EX: Error PG_SSL_ERR_EXTRA'}, 'prefer')
        self.assertNotIn('pgErrorCode', enr_extra)

        # 4) P2-1: 50KB pghba_spaces ReDoS must finish well under 0.5s in both Python and Node
        ns = {}
        exec(compile(build_pg_probe.PY_PG_CLIENT_HEADER, '<pg_hdr>', 'exec'), ns)
        hostile = 'pg_hba.conf' + (' ' * 50000) + 'x'
        t0 = time.monotonic()
        self.assertFalse(ns['_ne']('28000', hostile))
        py_sec = time.monotonic() - t0
        self.assertLess(py_sec, 0.5, f'Python _ne ReDoS regression: {py_sec:.3f}s')

        js_src = build_pg_probe.build_node_pg_client('127.0.0.1', 5432, 'u', 'd', ['SELECT 1'], 1, sslmode='prefer')
        ne_line = [ln for ln in js_src.splitlines() if ln.startswith('const ne=')][0]
        js_t = ne_line + '\nconst m=require("fs").readFileSync(0,"utf8");const t=Date.now();const r=ne({c:"28000",m});console.log(JSON.stringify([Boolean(r),Date.now()-t]));'
        jp = subprocess.run([self.node_bin, '-e', js_t], input=hostile, capture_output=True, encoding='utf-8', timeout=10)
        self.assertEqual(jp.returncode, 0, jp.stderr)
        js_hit, js_ms = json.loads(jp.stdout.strip())
        self.assertFalse(js_hit)
        self.assertLess(js_ms, 500, f'Node ne ReDoS regression: {js_ms}ms')

        # 5) P2-2: Node ECONNABORTED symmetry (prefer retries once; require rejects PG_SSL_REQUIRED:RST)
        abort_shim = (
            'const _net=require("net"),_orig=_net.createConnection;let _c=0;'
            '_net.createConnection=function(o){const s=_orig.call(this,o);'
            'if(_c++===0){const _ow=s.write.bind(s);s.write=function(b){'
            'if(b&&b.length===8&&b.readInt32BE(4)===80877103){'
            'process.nextTick(()=>{const e=new Error("read ECONNABORTED");e.code="ECONNABORTED";s.destroy(e)});return true}'
            'return _ow(b)}}return s};'
        )
        for mode in ('prefer', 'require'):
            with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='accept', auth_mode='md5', max_conns=3) as srv:
                js_a = abort_shim + '\n' + build_pg_probe.build_node_pg_client(
                    '127.0.0.1', srv.port, 'ro_user', 'df_his', ['SELECT id, name FROM demo'], capped_max_rows=2, sslmode=mode
                )
                env = os.environ.copy()
                env['PG_PASS'] = 'pg_pw_123'
                pa = subprocess.run([self.node_bin], input=js_a, env=env, capture_output=True, encoding='utf-8', timeout=15)
                self.assertEqual(pa.returncode, 0, pa.stderr)
                if mode == 'prefer':
                    self.assertEqual(srv.conn_count, 2, pa.stdout)
                    self.assertEqual(srv.startup_count, 1, pa.stdout)
                    self.assertIn('PG_TLS=0', pa.stdout)
                    self.assertIn('Q0_CNT=3', pa.stdout)
                else:
                    self.assertEqual(srv.conn_count, 1, pa.stdout)
                    self.assertEqual(srv.startup_count, 0, pa.stdout)
                    self.assertIn('PG_TLS=0', pa.stdout)
                    self.assertIn('PG_SSL_REQUIRED:RST', pa.stdout)

        # 6) Node disable mode loads `tls` exactly 0 times
        cnt_shim = (
            'const _M=require("module"),_ol=_M._load;let _tc=0;'
            '_M._load=function(r,p,i){if(r==="tls"){_tc++;const e=new Error("no tls");e.code="MODULE_NOT_FOUND";throw e}return _ol.apply(this,arguments)};'
            'process.on("exit",()=>process.stderr.write("TLS_LOADS="+_tc));'
        )
        with MockPgSslServer(cert_pair=self.cert_pair, password='pg_pw_123', ssl_behavior='reject_n', auth_mode='md5') as srv:
            js_d = cnt_shim + '\n' + build_pg_probe.build_node_pg_client(
                '127.0.0.1', srv.port, 'ro_user', 'df_his', ['SELECT id, name FROM demo'], capped_max_rows=2, sslmode='disable'
            )
            env = os.environ.copy()
            env['PG_PASS'] = 'pg_pw_123'
            pd = subprocess.run([self.node_bin], input=js_d, env=env, capture_output=True, encoding='utf-8', timeout=15)
            self.assertEqual(pd.returncode, 0, pd.stderr)
            self.assertIn('TLS_LOADS=0', pd.stderr)
            self.assertIn('Q0_CNT=3', pd.stdout)

        # 7) P2-3: extract_host_port full regression vector suite
        for raw_txt, expected in (
            ('地址:10.0.0.11:5432', ('10.0.0.11', 5432)),
            ('主库:10.0.0.11:5432', ('10.0.0.11', 5432)),
            ('host:10.0.0.11:5432', ('10.0.0.11', 5432)),
            ('ip:10.0.0.11:5432', ('10.0.0.11', 5432)),
            ('地址: 10.0.0.11:5432', ('10.0.0.11', 5432)),
            ('地址：10.0.0.11:5432', ('10.0.0.11', 5432)),
            ('fe80::1%eth0:5432', ('', 5432)),
            ('fe80::1%bad!zone', ('', 5432)),
            ('fe80::1%', ('', 5432)),
            ('10.0.0.11:5432x', ('', 5432)),
            ('10.0.0.11:5432a', ('', 5432)),
            ('[::1]:', ('', 5432)),
            ('[999.999.999.999]:5432', ('', 5432)),
            ('[:::]:5432', ('', 5432)),
            ('[..]:5432', ('', 5432)),
            ('[invalid]:5432', ('', 5432)),
            ('[::1]:5432/df_his', ('', 5432)),
            ('[::1]', ('::1', 5432)),
            ('[fe80::1%eth0]', ('fe80::1%eth0', 5432)),
            ('[fe80::1%eth0]:5432', ('fe80::1%eth0', 5432)),
            ('::1', ('::1', 5432)),
            ('2001:db8::1', ('2001:db8::1', 5432)),
            ('fe80::1%eth0', ('fe80::1%eth0', 5432)),
            ('2001:0:0:1', ('', 5432)),
            ('[::1]:abc', ('', 5432)),
            ('10.0.0.11:65536', ('', 5432)),
            ('[2001:db8::1]:65536', ('', 5432)),
            ('10.0.0.11', ('10.0.0.11', 5432)),
            ('db.example.local:5432', ('db.example.local', 5432)),
            ('pg.internal', ('', 5432)),
            ('10.0.0.11:5432:1', ('', 5432)),
            ('10.0.0.11:0', ('', 5432)),
            ('10.0.0.11:65535', ('10.0.0.11', 65535)),
            ('http://10.0.0.11:5432/path?a=1', ('10.0.0.11', 5432)),
            ('postgres://ro:pw@10.0.0.11:5432/df_his', ('10.0.0.11', 5432)),
            ('10.0.0.11:5432?sslmode=require', ('10.0.0.11', 5432)),
        ):
            self.assertEqual(hospital_env_runner.extract_host_port(raw_txt), expected, raw_txt)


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
        state = {'screenCaptureAccess': True, 'accessibilityAccess': True, 'screenLocked': False, 'frontmostApp': 'Code', 'windows': self.SAMPLE_WINDOWS, 'offScreenWindows': []}
        cua_info = {'available': True, 'version': 'cua-driver 0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        with mock.patch.object(todesk_exec, 'query_preflight_state', return_value=state), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=cua_info), \
             mock.patch.object(mcp_server, '_probe_window_disconnect_health', return_value={'checked': True, 'disconnected': False}):
            res, is_err = mcp_server.handle_todesk_status({})
            self.assertFalse(is_err)
            self.assertTrue(res['ready'])
            self.assertEqual([w['windowId'] for w in res['terminalWindows']], [1771, 1766])
            self.assertEqual(
                set(res['terminalWindows'][0].keys()),
                {'windowId', 'pid', 'title', 'axMain', 'width', 'height', 'connected', 'disconnectedDialogDetected'},
            )
            self.assertTrue(res['terminalWindows'][0]['connected'])
            self.assertFalse(res['terminalWindows'][0]['disconnectedDialogDetected'])
            self.assertEqual([w['windowId'] for w in res['offScreenTerminalWindows']], [355, 902])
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

        handshake_snaps = iter([
            {'ocr_ok': True, 'text': 'TD_SEC_READY_ABCD3478', 'lines': ['TD_SEC_READY_ABCD3478'], 'sha256': '1' * 64, 'boxes': [], 'disconnect': {'detected': False}},
            {'ocr_ok': True, 'text': 'TD_SEC_LOADED_ABCD3478', 'lines': ['TD_SEC_LOADED_ABCD3478'], 'sha256': '2' * 64, 'boxes': [], 'disconnect': {'detected': False}},
        ])
        with tempfile.TemporaryDirectory() as lock_td:
            d_lock = os.path.join(lock_td, 'd.lock')
            with mock.patch.dict(os.environ, {'HIS_DESKTOP_OPS_LOCK_PATH': d_lock, 'HIS_TODESK_WIN_LOCK_DIR': lock_td}), \
                 mock.patch.object(todesk_exec, 'generate_ocr_safe_nonce', return_value='ABCD3478'), \
                 mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_fake_cua_call), \
                 mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', side_effect=lambda **kw: next(handshake_snaps)), \
                 mock.patch.object(todesk_exec, 'get_clipboard_bytes', return_value=b'USER_ORIGINAL_CLIP'), \
                 mock.patch.object(todesk_exec, 'set_clipboard_bytes', side_effect=lambda b: clip_history.append(b)), \
                 mock.patch.object(todesk_exec, 'SECRET_STEP2_INITIAL_SETTLE_SEC', 0.0), \
                 mock.patch.object(todesk_exec, 'SECRET_HANDSHAKE_POLL_INTERVAL_SEC', 0.01):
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
            self.assertTrue(deliv['ok'], deliv)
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


class TestGuangfengSixFixes(unittest.TestCase):
    """Comprehensive 13-group offline unit test matrix (T1-T13) for Guangfeng 6 fixes."""

    def setUp(self):
        mcp_server.clear_process_secret_cache()

    def tearDown(self):
        mcp_server.clear_process_secret_cache()

    @staticmethod
    def _decode_wrapped_ps(wrapper_bytes):
        text = wrapper_bytes.decode('utf-8') if isinstance(wrapper_bytes, bytes) else str(wrapper_bytes)
        import re as _re
        import zlib as _zlib
        m = _re.search(r'FromBase64String\("([^"]+)"\)', text)
        assert m, f'Missing Base64 payload in wrapper: {text[:120]}'
        raw = base64.b64decode(m.group(1))
        if 'DeflateStream' in text:
            return _zlib.decompress(raw, -15).decode('utf-8')
        return raw.decode('utf-8')

    # T1: Fault 1 / P0-2 / P1-3
    def test_secret_open_command_redirected_and_console_branches_deflated_under_1200(self):
        for var_name in ('sec', 'LokiHospitalSecretVar001'):
            cmd_bytes, r_sen, l_sen, nonce = todesk_exec.build_secret_open_command(var_name=var_name, ready_nonce='CD34EF78')
            self.assertLessEqual(len(cmd_bytes), 1180, f'{var_name} wrapper too long: {len(cmd_bytes)}')
            self.assertLess(len(cmd_bytes), todesk_exec.CHUNK_TRIGGER_CHARS)
            self.assertEqual(r_sen, 'TD_SEC_READY_CD34EF78')
            self.assertEqual(l_sen, 'TD_SEC_LOADED_CD34EF78')
            self.assertEqual(nonce, 'CD34EF78')
            decoded = self._decode_wrapped_ps(cmd_bytes)
            self.assertEqual(pscheck.check_text(decoded.encode('utf-8')), [])
            # Redirected-pipe branch
            self.assertIn('if([Console]::IsInputRedirected)', decoded)
            self.assertIn('[Console]::Out.WriteLine($__td_r);[Console]::Out.Flush()', decoded)
            self.assertIn('$__td_p=[Console]::In.ReadLine()', decoded)
            self.assertIn(f'$global:{var_name}=ConvertTo-SecureString -String $__td_p -AsPlainText -Force', decoded)
            self.assertIn('try{Clear-Host}catch{}', decoded)
            self.assertIn('([string]"`n")*80', decoded)
            self.assertIn("'[2J'", decoded)
            self.assertIn("'[3J'", decoded)
            self.assertIn('[Console]::Out.WriteLine($__td_l);[Console]::Out.Flush()', decoded)
            # Console branch + empty SecureString check
            self.assertIn(f"$global:{var_name}=Read-Host -AsSecureString 'InputSecret'", decoded)
            self.assertIn(f'if($null -eq $global:{var_name} -or $global:{var_name}.Length -eq 0)', decoded)
            self.assertIn("throw 'TD_SEC_EMPTY_INPUT'", decoded)
            # Outer finally purges all temp variables via Remove-Variable
            self.assertIn('Remove-Variable -Scope Global -Name __td_p,__td_r,__td_l -Force -ErrorAction SilentlyContinue', decoded)
            self.assertIn('Remove-Variable -Name __td_p,__td_r,__td_l -Force -ErrorAction SilentlyContinue', decoded)

    # T2: Fault 1 (zero debugScreenshotPath on secret OCR failure + immediate Step 2 fg clipboard scrub)
    def test_secret_run_never_retains_debug_screenshot_and_fg_scrubs_step2_immediately(self):
        # 1) Secret-bearing _execute_ps_ocr_only with ocr_ok=False deletes PNGs and omits debugScreenshotPath
        created_paths = []

        def _fake_run_ps(cmd, env=None, capture_output=True, encoding='utf-8', errors='replace', timeout=None):
            # cmd = [py, -I, -X, utf8, todesk_exec.py, 'run-ps', ps1, out_prefix, ...]
            out_prefix = cmd[7]
            for suf in ('_term.png', '_term_big.png'):
                fp = out_prefix + suf
                with open(fp, 'wb') as f:
                    f.write(b'\x89PNG\r\n\x1a\nfake')
                created_paths.append(fp)
            return subprocess.CompletedProcess(
                cmd, 0,
                stdout='SCRIPT_SHA256=' + ('a' * 64) + ' WRAPPER_CHARS=100 CHUNK_COUNT=1 BASELINE_OK=false BASELINE_SHA256= BACKEND_USED=foreground\n',
                stderr='',
            )

        with mock.patch.object(mcp_server.subprocess, 'run', side_effect=_fake_run_ps), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': False, 'engine': 'macos-vision', 'text': '', 'boxes': []}):
            res = mcp_server._execute_ps_ocr_only(
                ps1_content="Write-Output 'HI'\n",
                secret_value='TopSecret#8899',
                window_id=1771,
                wait_ms=0,
                expect_end_marker=False,
            )
            self.assertNotIn('debugScreenshotPath', res)
            self.assertTrue(len(created_paths) == 2)
            for fp in created_paths:
                self.assertFalse(os.path.exists(fp), f'Secret debug PNG leaked on disk: {fp}')

        # 2) Foreground Step 2 scrubs clipboard IMMEDIATELY inside paste_and_enter_sequence local finally before Step 3
        clip_ops = []
        best_win = {'windowId': 1771, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '广丰医院'}
        fg_snaps = iter([
            {'ocr_ok': True, 'text': 'PS C:\\>', 'lines': ['PS C:\\>'], 'sha256': '0' * 64, 'boxes': [], 'disconnect': {'detected': False}},
            {'ocr_ok': True, 'text': 'TD_SEC_READY_CDEF3478', 'lines': ['TD_SEC_READY_CDEF3478'], 'sha256': '1' * 64, 'boxes': [], 'disconnect': {'detected': False}},
            {'ocr_ok': True, 'text': 'TD_SEC_LOADED_CDEF3478', 'lines': ['TD_SEC_LOADED_CDEF3478'], 'sha256': '2' * 64, 'boxes': [], 'disconnect': {'detected': False}},
        ])
        paste_calls = []

        def _fake_paste(steps, *a, **kw):
            paste_calls.append((steps, kw.get('scrub_step_indices')))
            for idx, st in enumerate(steps):
                clip_ops.append(st[0])
                if idx in (kw.get('scrub_step_indices') or set()):
                    clip_ops.append(b' ')
            return 0, True

        with mock.patch.object(todesk_exec, 'generate_ocr_safe_nonce', return_value='CDEF3478'), \
             mock.patch.object(todesk_exec, 'raise_terminal_window_mac', return_value=(100.0, 100.0, 800.0, 600.0)), \
             mock.patch.object(todesk_exec, 'check_point_occlusion_mac', return_value={'occluded': False, 'occluder': None}), \
             mock.patch.object(todesk_exec, 'capture_window_ocr_snapshot', side_effect=lambda **kw: next(fg_snaps)), \
             mock.patch.object(todesk_exec, 'paste_and_enter_sequence', side_effect=_fake_paste), \
             mock.patch.object(todesk_exec, 'SECRET_STEP2_INITIAL_SETTLE_SEC', 0.0), \
             mock.patch.object(todesk_exec, 'SECRET_HANDSHAKE_POLL_INTERVAL_SEC', 0.01):
            dres = todesk_exec.deliver_foreground_ps_locked(
                payload_bytes=b"Write-Output 'Q'\n",
                click_x=500,
                click_y=400,
                window_id=1771,
                rect_tuple=(104, 136, 792, 522),
                best_window=best_win,
                secret_value='FgSecret!42',
            )
            self.assertTrue(dres['ok'], dres)
            # Step 2 passed scrub_step_indices={0}, so b' ' immediately follows secret bytes BEFORE Step 3 payload!
            self.assertEqual(paste_calls[1][1], {0})
            sec_idx = clip_ops.index(b'FgSecret!42')
            self.assertEqual(clip_ops[sec_idx + 1], b' ')
            self.assertGreater(len(clip_ops), sec_idx + 2)

    # T3: Fault 2 / P0-1 (sentinel handshake, timeout/disconnect 0-secret-paste, lock/subprocess timeout math)
    def test_secret_handshake_sentinels_timeout_disconnect_and_lock_timeout_contracts(self):
        # 1) Normal: 1st poll misses, 2nd poll matches sentinel
        polls = iter([
            {'ocr_ok': True, 'text': 'PS C:\\>', 'sha256': 'a' * 64, 'disconnect': {'detected': False}},
            {'ocr_ok': True, 'text': 'TD_SEC_READY_HJ34KM78', 'sha256': 'b' * 64, 'disconnect': {'detected': False}},
        ])
        ok, status, snap, _err = todesk_exec._wait_for_secret_sentinel(
            capture_fn=lambda: next(polls),
            sentinel='TD_SEC_READY_HJ34KM78',
            timeout_sec=1.0,
            initial_settle_sec=0.0,
            poll_interval_sec=0.01,
        )
        self.assertTrue(ok)
        self.assertEqual(status, 'matched')
        self.assertIn('TD_SEC_READY_HJ34KM78', snap['text'])

        # 2) Timeout & disconnect during Step 1 wait -> Step 2 secret NEVER pasted (0 calls with secret)
        for scenario, snap_seq, exp_stage in (
            (
                'timeout',
                {'ocr_ok': True, 'text': 'different output without ready', 'sha256': '9' * 64, 'disconnect': {'detected': False}},
                'secret_handshake_timeout',
            ),
            (
                'disconnect',
                {'ocr_ok': True, 'text': '安全提示\n连接已断开\n确定', 'sha256': '8' * 64, 'disconnect': {'detected': True, 'matchedMessage': '连接已断开'}},
                'session_disconnected',
            ),
        ):
            pasted = []

            def _fake_cua(tool_name, payload_dict=None, timeout_sec=15.0, secrets_to_scrub=None):
                if tool_name == 'get_window_state':
                    return True, {
                        'capture_id': 'c1',
                        'window_bounds': {'x': 100.0, 'y': 100.0, 'width': 800.0, 'height': 600.0},
                        'screenshot_width': 800,
                        'screenshot_height': 600,
                        'background_input': {
                            'exact_window': {'pid': 700, 'window_id': 1771, 'status': 'matched'},
                            'routes': [
                                {'route': 'window_pointer', 'status': 'available'},
                                {'route': 'pid_keyboard', 'status': 'available'},
                            ],
                        },
                    }, '', ''
                return True, {'ok': True, 'steps': [{'ok': True} for _ in payload_dict['steps']]}, '', ''

            with mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_fake_cua), \
                 mock.patch.object(todesk_exec, 'get_clipboard_bytes', return_value=b'orig'), \
                 mock.patch.object(todesk_exec, 'set_clipboard_bytes', side_effect=lambda b: pasted.append(b)), \
                 mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', return_value=snap_seq), \
                 mock.patch.object(todesk_exec, '_get_secret_handshake_timeout_sec', return_value=0.05), \
                 mock.patch.object(todesk_exec, 'SECRET_HANDSHAKE_POLL_INTERVAL_SEC', 0.01):
                res = todesk_exec.cua_background_deliver(
                    pid=700,
                    window_id=1771,
                    ps1_content="Write-Output 'X'",
                    session_id='s1',
                    secret_value='NeverPasteMe!99',
                )
            self.assertFalse(res['ok'], scenario)
            self.assertEqual(res['stage'], exp_stage, scenario)
            self.assertNotIn(b'NeverPasteMe!99', pasted, f'Secret was pasted on {scenario}!')

        # 3) Lock & subprocess timeout contracts (65s / 90s / >= 121s for PG 10-unit secret run)
        with mock.patch.dict(os.environ, {'HIS_DESKTOP_OPS_LOCK_TIMEOUT_SEC': '', 'HIS_TODESK_WIN_LOCK_TIMEOUT_SEC': ''}):
            self.assertEqual(todesk_exec._get_desktop_ops_lock_timeout_sec(), 65.0)
            self.assertEqual(todesk_exec._get_window_lock_timeout_sec(), 90.0)
            pg_ps1 = build_pg_probe.build_ps1('10.0.0.11', 5000, 'ro', 'df_his', ['SELECT 1'], 12, 'sec', raw_output=False)
            self.assertGreaterEqual(
                mcp_server.compute_ocr_subprocess_timeout(pg_ps1, wait_ms=5500, secret_value='pw'),
                121,
            )

    # T4: Fault 2 / P0-2 / P1-3 (exact chunk bounds, no $__td_j=$null rebound on cred_cleanup, pg/cleanup run_tag)
    def test_chunked_delivery_exact_length_bounds_and_cred_cleanup_no_td_j_rebound(self):
        # 1) Small payload stays 1 unit
        small = todesk_exec.build_ps_delivery_units(b"Write-Output 'SMALL'\n")
        self.assertFalse(small['chunked'])
        self.assertEqual(small['unit_count'], 1)

        # 2) cred_cleanup.ps1 chunks cleanly with exact bounds & ZERO $__td_j=$null rebound
        with open(mcp_server.CLEANUP_TEMPLATE, 'rb') as f:
            cleanup_bytes = f.read()
        cleanup_deliv = todesk_exec.build_ps_delivery_units(cleanup_bytes)
        self.assertTrue(cleanup_deliv['chunked'])
        self.assertEqual(cleanup_deliv['unit_count'], 3)
        self.assertLessEqual(len(cleanup_deliv['units'][0]), 741)
        for u in cleanup_deliv['units'][:-1]:
            self.assertLessEqual(len(u), todesk_exec.CHUNK_DATA_MAX_CHARS)
            self.assertEqual(pscheck.check_text(u.encode('utf-8')), [])
        final_u = cleanup_deliv['units'][-1]
        self.assertLessEqual(len(final_u), todesk_exec.CHUNK_FINAL_MAX_CHARS)
        self.assertEqual(pscheck.check_text(final_u.encode('utf-8')), [])
        self.assertNotIn('$__td_j=$null', final_u)
        self.assertIn('Remove-Variable -Scope Global -Name __td_ck,__td_j -Force -ErrorAction SilentlyContinue', final_u)

        # Verify cred_cleanup.ps1 wipes __td_* variables & reports LEFT=0
        cleanup_txt = cleanup_bytes.decode('utf-8')
        for vname in ('__td_ck', '__td_p', '__td_j', '__td_r', '__td_l', '__td_|dfhis'):
            self.assertIn(vname, cleanup_txt)
        self.assertIn('LEFT=', cleanup_txt)

        # 3) Large deflated PG probe meets <= 760 data / <= 960 final (实测 <= 947)
        pg_ps1 = build_pg_probe.build_ps1('10.0.0.11', 5000, 'ro', 'df_his', ['SELECT 1'], 12, 'sec', run_tag='77889911')
        self.assertIn("$runTag='77889911'", pg_ps1)
        pg_deliv = todesk_exec.build_ps_delivery_units(pg_ps1.encode('utf-8'))
        self.assertTrue(pg_deliv['chunked'] and pg_deliv['deflated'])
        self.assertTrue(all(len(u) <= todesk_exec.CHUNK_DATA_MAX_CHARS for u in pg_deliv['units'][:-1]))
        self.assertLessEqual(len(pg_deliv['units'][-1]), todesk_exec.CHUNK_FINAL_MAX_CHARS)
        self.assertNotIn('$__td_j=$null', pg_deliv['units'][-1])

        # 4) handle_todesk_pg_readonly & handle_todesk_cleanup inject unique run_tag
        captured_calls = {}
        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'env.md')
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write('| postgresql地址 | 10.0.0.11:5000 | ro_user | pg_pw_123 |\n')
            with mock.patch.object(mcp_server, '_make_run_tag', side_effect=['99112233', '99112244']), \
                 mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value={'available': False, 'version': None, 'permissionsOk': False, 'recordingActive': False, 'reason': 'x'}), \
                 mock.patch.object(mcp_server, 'execute_ps_and_ocr', side_effect=lambda **kw: captured_calls.setdefault('pg' if 'PG_RO' in kw['ps1_content'] else 'clean', kw) and {'ok': True, 'terminalText': 'OK'}):
                mcp_server.handle_todesk_pg_readonly({'env_md_path': md_path, 'sql': 'SELECT 1'})
                mcp_server.handle_todesk_cleanup({})
        self.assertEqual(captured_calls['pg']['run_tag'], '99112233')
        self.assertIn("$runTag='99112233'", captured_calls['pg']['ps1_content'])
        self.assertEqual(captured_calls['clean']['run_tag'], '99112244')
        self.assertIn("$runTag = '99112244'", captured_calls['clean']['ps1_content'])

    # T5: Fault 2 / P0-1 (foreground chunk focus loss abort + macOS cached helper + Win ctypes 64-bit clipboard)
    def test_chunked_delivery_fg_focus_loss_abort_and_win_ctypes_clipboard_contract(self):
        # 1) Foreground chunk delivery interrupted mid-way returns chunk_delivery_interrupted & return_dispatched=True
        with open(mcp_server.CLEANUP_TEMPLATE, 'rb') as f:
            big_payload = f.read()
        best_win = {'windowId': 1771, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '广丰医院'}
        with mock.patch.object(todesk_exec, 'raise_terminal_window_mac', return_value=(100.0, 100.0, 800.0, 600.0)), \
             mock.patch.object(todesk_exec, 'check_point_occlusion_mac', return_value={'occluded': False, 'occluder': None}), \
             mock.patch.object(todesk_exec, 'capture_window_ocr_snapshot', return_value={'ocr_ok': True, 'text': 'PS C:\\>', 'sha256': 'a' * 64, 'lines': ['PS C:\\>'], 'boxes': [], 'disconnect': {'detected': False}}), \
             mock.patch.object(todesk_exec, 'paste_and_enter_sequence', return_value=(4, False)):
            res = todesk_exec.deliver_foreground_ps_locked(
                payload_bytes=big_payload,
                click_x=500,
                click_y=400,
                window_id=1771,
                best_window=best_win,
            )
        self.assertFalse(res['ok'])
        self.assertEqual(res['stage'], 'chunk_delivery_interrupted')
        self.assertEqual(res['error_code'], 'CHUNK_DELIVERY_INTERRUPTED')
        self.assertTrue(res['return_dispatched'])

        # 2) Windows ctypes clipboard 64-bit signatures & GlobalFree on SetClipboardData failure
        class _FakeFn:
            def __init__(self, rv=1):
                self.argtypes = None
                self.restype = None
                self.calls = []
                self.rv = rv

            def __call__(self, *args):
                self.calls.append(args)
                return self.rv

        fake_k32 = mock.Mock()
        fake_k32.GlobalAlloc = _FakeFn(rv=0x123456789ABC)
        fake_k32.GlobalLock = _FakeFn(rv=0x1000)
        fake_k32.GlobalUnlock = _FakeFn(rv=1)
        fake_k32.GlobalFree = _FakeFn(rv=0)
        fake_u32 = mock.Mock()
        fake_u32.OpenClipboard = _FakeFn(rv=1)
        fake_u32.EmptyClipboard = _FakeFn(rv=1)
        fake_u32.SetClipboardData = _FakeFn(rv=0)  # simulate failure -> MUST call GlobalFree!
        fake_u32.GetClipboardData = _FakeFn(rv=0)
        fake_u32.CloseClipboard = _FakeFn(rv=1)

        todesk_exec._configure_win32_clipboard_api(fake_u32, fake_k32)
        import ctypes as _ct
        self.assertEqual(fake_k32.GlobalAlloc.restype, _ct.c_void_p)
        self.assertEqual(fake_k32.GlobalLock.restype, _ct.c_void_p)
        self.assertEqual(fake_u32.SetClipboardData.argtypes, [_ct.c_uint, _ct.c_void_p])

        with mock.patch.object(todesk_exec.ctypes, 'memmove'):
            with self.assertRaises(OSError):
                todesk_exec._win_set_clipboard_ctypes(b'hello', user32=fake_u32, kernel32=fake_k32)
        self.assertEqual(len(fake_k32.GlobalFree.calls), 1)
        self.assertEqual(len(fake_u32.CloseClipboard.calls), 1)

    # T6: Fault 3 / P0-3 (bg direct_type default off + Step 3 dedicated baseline prevents false-positive ok:true)
    def test_bg_direct_type_default_off_and_step3_dedicated_baseline_blocks_false_positive(self):
        with mock.patch.dict(os.environ, {'HIS_TODESK_ALLOW_BG_DIRECT_TYPE': ''}):
            self.assertFalse(todesk_exec.should_use_bg_direct_type("Write-Output 'OK'"))
        with mock.patch.dict(os.environ, {'HIS_TODESK_ALLOW_BG_DIRECT_TYPE': '1'}):
            self.assertTrue(todesk_exec.should_use_bg_direct_type("Write-Output 'OK'"))

        # R1 mandatory regression: Step 1 & Step 2 succeed -> TD_SEC_LOADED_<NONCE> refreshes Step 3 baseline ->
        # Step 3 is silently swallowed so post-OCR stays on TD_SEC_LOADED_<NONCE> -> MUST NOT return ok:true!
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '广丰医院', 'apInside': True}
        geom = todesk_exec.compute_safe_geometry(best_win)
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        loaded_text = 'TD_SEC_LOADED_CD34EF78'
        loaded_norm, loaded_lines, loaded_sha = todesk_exec.normalize_ocr_text_for_diff(loaded_text)
        step3_baseline = {
            'ocr_ok': True,
            'text': loaded_norm,
            'lines': loaded_lines,
            'sha256': loaded_sha,
            'boxes': [],
            'disconnect': {'detected': False},
        }
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'cua_end_session'), \
             mock.patch.object(todesk_exec, 'DELIVERY_NO_EFFECT_RECHECK_SEC', 0.0), \
             mock.patch.object(
                 todesk_exec,
                 'cua_background_deliver',
                 return_value={
                     'ok': True,
                     'return_dispatched': True,
                     'delivery_method': 'bg_secret_3step',
                     'baseline': step3_baseline,
                     'chunk_count': 1,
                     'chunked': False,
                     'error': '',
                 },
             ), \
             mock.patch.object(todesk_exec, 'cua_background_capture_png'), \
             mock.patch.object(
                 mcp_server.native_ocr,
                 'recognize_image',
                 return_value={'ok': True, 'engine': 'macos-vision', 'text': loaded_text, 'boxes': []},
             ), \
             mock.patch.object(mcp_server, '_execute_foreground_under_window_lock') as mock_fg_never:
            res = mcp_server.execute_ps_and_ocr(
                ps1_content="Write-Output 'BEGIN 123456'\nWrite-Output 'END 123456'\n",
                secret_value='Secret#2026',
                transport='auto',
                backend='auto',
                wait_ms=0,
                expect_end_marker=True,
                run_tag='123456',
                max_passive_polls=0,
            )
            self.assertFalse(res['ok'], f'False-positive ok:true on swallowed Step 3! {res}')
            self.assertEqual(res['stage'], 'delivery_no_effect')
            self.assertEqual(res['error_code'], 'DELIVERY_NO_EFFECT')
            self.assertFalse(res['delivery_verified'])
            # Step 2 already ran -> MUST NOT replay Step 1/2/3 in foreground!
            mock_fg_never.assert_not_called()

    # T7: Fault 3 / P0-3 (strict priority state machine: partial diff & Clear-Host NEVER auto-replay; non-clear auto falls back once)
    def test_evaluate_delivery_effect_priority_no_replay_on_partial_or_clear_screen(self):
        pre_txt = 'PS C:\\> '
        b_norm, b_lines, b_sha = todesk_exec.normalize_ocr_text_for_diff(pre_txt)
        base = {'ocr_ok': True, 'text': b_norm, 'lines': b_lines, 'sha256': b_sha}

        # 1) Tagged mode: partial artifact / unknown diff / OCR fail / driver_unverifiable -> unverifiable
        e_partial = todesk_exec.evaluate_delivery_effect(
            baseline=base,
            post_ocr={'ok': True, 'text': 'PS C:\\> $z=[Convert]::FromB', 'boxes': []},
            run_tag='123456',
            expect_end_marker=True,
        )
        self.assertEqual(e_partial['effect_state'], 'unverifiable')
        e_ocr_fail = todesk_exec.evaluate_delivery_effect(
            baseline=base,
            post_ocr={'ok': False, 'text': '', 'boxes': []},
            run_tag='123456',
            expect_end_marker=True,
        )
        self.assertEqual(e_ocr_fail['effect_state'], 'unverifiable')
        e_drv = todesk_exec.evaluate_delivery_effect(
            baseline=base,
            post_ocr={'ok': True, 'text': pre_txt, 'boxes': []},
            run_tag='123456',
            expect_end_marker=True,
            driver_unverifiable=True,
        )
        self.assertEqual(e_drv['effect_state'], 'unverifiable')

        # 2) R1 mandatory regression: Clear-Host / cls / [Console]::Clear with pre==post -> unverifiable (NEVER replay!)
        for clr_cmd in ('Clear-Host', 'cls', 'clear', '[Console]::Clear()'):
            e_clr = todesk_exec.evaluate_delivery_effect(
                baseline=base,
                post_ocr={'ok': True, 'text': pre_txt, 'boxes': []},
                command_text=clr_cmd,
            )
            self.assertEqual(e_clr['effect_state'], 'unverifiable', clr_cmd)
            self.assertEqual(e_clr['reason'], 'clear_screen_indistinguishable', clr_cmd)

        # 3) End-to-end: Clear-Host pre==post does NOT trigger foreground fallback; non-clear untagged single-unit DOES fallback once
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '广丰医院', 'apInside': True}
        geom = todesk_exec.compute_safe_geometry(best_win)
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'cua_end_session'), \
             mock.patch.object(todesk_exec, 'DELIVERY_NO_EFFECT_RECHECK_SEC', 0.0), \
             mock.patch.object(
                 todesk_exec,
                 'cua_background_deliver',
                 return_value={'ok': True, 'return_dispatched': True, 'delivery_method': 'bg_paste', 'baseline': base, 'chunk_count': 1, 'chunked': False},
             ), \
             mock.patch.object(todesk_exec, 'cua_background_capture_png'), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': True, 'engine': 'macos-vision', 'text': pre_txt, 'boxes': []}):
            # Clear-Host -> unverifiable, NO foreground replay
            with mock.patch.object(mcp_server, '_execute_foreground_under_window_lock') as mock_fg_no:
                r_clr = mcp_server.execute_ps_and_ocr(
                    ps1_content='Clear-Host\n',
                    transport='auto',
                    backend='auto',
                    wait_ms=0,
                    expect_end_marker=False,
                )
                self.assertFalse(r_clr['ok'])
                self.assertEqual(r_clr['stage'], 'delivery_unverifiable')
                mock_fg_no.assert_not_called()

            # Non-clear single-unit zero-effect -> auto safely falls back to foreground ONCE
            with mock.patch.object(
                mcp_server,
                '_execute_foreground_under_window_lock',
                return_value={'ok': True, 'backend_used': 'foreground', 'fallback_from': 'cua_background', 'fallback_reason': 'bg_delivery_no_effect', 'terminalText': 'OK'},
            ) as mock_fg_yes:
                r_fb = mcp_server.execute_ps_and_ocr(
                    ps1_content="Get-Date\n",
                    transport='auto',
                    backend='auto',
                    wait_ms=0,
                    expect_end_marker=False,
                )
                self.assertTrue(r_fb['ok'])
                self.assertEqual(r_fb['fallback_reason'], 'bg_delivery_no_effect')
                mock_fg_yes.assert_called_once()

    # T8: Fault 3 / P1-2 (global z-order occlusion filter + AXMain raise never swallowed)
    def test_global_zorder_occlusion_filter_and_raise_window_fail_closed(self):
        # 1) Global z-order filters non-zero layers, transparent, 1px, and system shell overlays
        win_stack_clear = [
            {'windowId': 1, 'owner': 'Control Center', 'layer': 25, 'alpha': 1.0, 'x': 0, 'y': 0, 'width': 1920, 'height': 32},
            {'windowId': 2, 'owner': 'SystemUIServer', 'layer': 0, 'alpha': 1.0, 'x': 0, 'y': 0, 'width': 1920, 'height': 30},
            {'windowId': 3, 'owner': 'GhostApp', 'layer': 0, 'alpha': 0.0, 'x': 0, 'y': 0, 'width': 1920, 'height': 1080},
            {'windowId': 4, 'owner': 'PixelApp', 'layer': 0, 'alpha': 1.0, 'x': 400, 'y': 300, 'width': 1, 'height': 1},
            {'windowId': 1771, 'owner': 'ToDesk', 'layer': 0, 'alpha': 1.0, 'x': 100, 'y': 100, 'width': 800, 'height': 600},
            {'windowId': 5, 'owner': 'BehindChrome', 'layer': 0, 'alpha': 1.0, 'x': 0, 'y': 0, 'width': 1920, 'height': 1080},
        ]
        self.assertIsNone(todesk_exec.find_point_occluder(win_stack_clear, 1771, 400, 300))

        # Real interactive Chrome window above ToDesk MUST trigger occlusion
        win_stack_blocked = [
            {'windowId': 99, 'owner': 'Google Chrome', 'layer': 0, 'alpha': 1.0, 'x': 200, 'y': 150, 'width': 600, 'height': 500},
            *win_stack_clear,
        ]
        occ = todesk_exec.find_point_occluder(win_stack_blocked, 1771, 400, 300)
        self.assertIsNotNone(occ)
        self.assertEqual(occ['windowId'], 99)

        # 2) deliver_foreground_ps_locked returns target_window_occluded & never swallows AXMain exception
        best_win = {'windowId': 1771, 'x': 100, 'y': 100, 'width': 800, 'height': 600, 'title': '广丰医院'}
        with mock.patch.object(todesk_exec, 'IS_MAC', True), \
             mock.patch.object(todesk_exec, 'raise_terminal_window_mac', side_effect=RuntimeError('AXMain denied')):
            r_raise = todesk_exec.deliver_foreground_ps_locked(
                payload_bytes=b"Write-Output '1'",
                click_x=400,
                click_y=300,
                window_id=1771,
                best_window=best_win,
            )
            self.assertFalse(r_raise['ok'])
            self.assertEqual(r_raise['stage'], 'raise_window_failed')
            self.assertEqual(r_raise['error_code'], 'TARGET_WINDOW_RAISE_FAILED')

        with mock.patch.object(todesk_exec, 'IS_MAC', True), \
             mock.patch.object(todesk_exec, 'raise_terminal_window_mac', return_value=(100.0, 100.0, 800.0, 600.0)), \
             mock.patch.object(todesk_exec, 'check_point_occlusion_mac', return_value={'occluded': True, 'occluder': {'owner': 'Google Chrome', 'windowId': 99}}):
            r_occ = todesk_exec.deliver_foreground_ps_locked(
                payload_bytes=b"Write-Output '1'",
                click_x=400,
                click_y=300,
                window_id=1771,
                best_window=best_win,
            )
            self.assertFalse(r_occ['ok'])
            self.assertEqual(r_occ['stage'], 'target_window_occluded')
            self.assertEqual(r_occ['error_code'], 'TARGET_WINDOW_OCCLUDED')

    # T9: Fault 4 / P1-4 (Vision Y-flip, WinRT cluster split, disconnect rules & log false-positive rejection)
    def test_native_ocr_boxes_formula_cluster_split_and_disconnect_detector_rules(self):
        # 1) Apple Vision bottom-left -> top-left exact Y formula
        vbox = native_ocr.macos_vision_bbox_to_top_left(0.40, 0.30, 0.12, 0.05)
        self.assertAlmostEqual(vbox['x'], 0.40, places=6)
        self.assertAlmostEqual(vbox['y'], 0.65, places=6)  # 1.0 - (0.30 + 0.05)
        self.assertAlmostEqual(vbox['w'], 0.12, places=6)
        self.assertAlmostEqual(vbox['h'], 0.05, places=6)

        # 2) WinRT same-line [取消] [确定] split into 2 distinct boxes (gap > 1.8 * avg_h)
        clusters = native_ocr.cluster_ocr_words_to_boxes(
            [
                {'text': '取消', 'x': 200, 'y': 400, 'w': 50, 'h': 20},
                {'text': '确定', 'x': 350, 'y': 400, 'w': 50, 'h': 20},
            ],
            img_w=1000,
            img_h=800,
        )
        self.assertEqual(len(clusters), 2)
        self.assertEqual([c['text'] for c in clusters], ['取消', '确定'])
        self.assertAlmostEqual(clusters[1]['x'], 0.35, places=4)

        # 3) Disconnect detector: Rule 1 + Rule 3 (Chinese & case-insensitive English)
        hit_cn = todesk_exec.detect_disconnect_dialog(
            '安全提示\n连接 已 断开\n确定',
            ocr_boxes=[
                {'text': '安全提示', 'x': 0.35, 'y': 0.35, 'w': 0.20, 'h': 0.04},
                {'text': '连接 已 断开', 'x': 0.35, 'y': 0.45, 'w': 0.24, 'h': 0.04},
                {'text': '确定', 'x': 0.45, 'y': 0.56, 'w': 0.10, 'h': 0.05},
            ],
        )
        self.assertTrue(hit_cn['detected'])
        self.assertAlmostEqual(hit_cn['buttonBox']['cx'], 0.50, places=4)

        hit_en = todesk_exec.detect_disconnect_dialog('ToDesk 提示\nCONNECTION LOST\nOK')
        self.assertTrue(hit_en['detected'])

        # Rule 3 rejects out-of-band boxes (e.g. corner log text)
        miss_r3 = todesk_exec.detect_disconnect_dialog(
            '安全提示\n连接已断开\n确定',
            ocr_boxes=[
                {'text': '连接已断开', 'x': 0.01, 'y': 0.02, 'w': 0.10, 'h': 0.02},
                {'text': '确定', 'x': 0.01, 'y': 0.05, 'w': 0.05, 'h': 0.02},
            ],
        )
        self.assertFalse(miss_r3['detected'])

        # False-positive log lines MUST be rejected
        for fp_text in (
            '[ERROR] 连接已断开\n确定',
            'FATAL 数据库连接已断开\nOK',
            '10:21:03 连接已断开\n确定',
            'ERROR 连接已断开\nOK',
            'TRACE connection closed\nOK',
        ):
            self.assertFalse(todesk_exec.detect_disconnect_dialog(fp_text)['detected'], fp_text)

    # T10: Fault 4 / P1-1 (todesk_dismiss_disconnect_dialog in-lock TOCTOU recheck, 1-click, bg actionHint)
    def test_dismiss_disconnect_dialog_in_lock_toctou_recheck_and_bg_hint(self):
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '广丰医院', 'apInside': True}
        geom = todesk_exec.compute_safe_geometry(best_win)
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        fake_png_b64 = base64.b64encode(b'\x89PNG\r\n\x1a\nfake').decode('ascii')
        disc_snap = {
            'ocr_ok': True,
            'text': '安全提示\n连接已断开\n确定',
            'boxes': [{'text': '确定', 'x': 0.45, 'y': 0.56, 'w': 0.10, 'h': 0.05}],
            'disconnect': {
                'detected': True,
                'matchedMessage': '连接已断开',
                'buttonBox': {'x': 0.45, 'y': 0.56, 'w': 0.10, 'h': 0.05, 'cx': 0.50, 'cy': 0.585},
            },
        }
        clean_snap = {'ocr_ok': True, 'text': 'PS C:\\>', 'boxes': [], 'disconnect': {'detected': False}}

        # 1) R1 mandatory regression: modal disappears while waiting for desktop_ops_lock -> 0 clicks!
        run_steps_calls = []

        def _ws_ok_and_track(tool_name, payload_dict=None, timeout_sec=12.0, secrets_to_scrub=None):
            if tool_name == 'get_window_state':
                return True, {
                    'capture_id': 'cap_toctou',
                    'window_bounds': {'x': 520.0, 'y': 203.0, 'width': 880.0, 'height': 630.0},
                    'screenshot_width': 880,
                    'screenshot_height': 630,
                    'screenshot_png_b64': fake_png_b64,
                    'background_input': {
                        'exact_window': {'pid': 7306, 'window_id': 1771, 'status': 'matched'},
                        'routes': [{'route': 'window_pointer', 'status': 'available'}],
                    },
                }, '', ''
            if tool_name == 'run_steps':
                run_steps_calls.append(payload_dict)
                return True, {'ok': True, 'steps': [{'ok': True}]}, '', ''
            return True, {}, '', ''

        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'ocr_png_bytes_baseline', return_value=clean_snap), \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_ws_ok_and_track), \
             mock.patch.object(todesk_exec, 'cua_end_session'):
            r_toctou, is_err = mcp_server.handle_todesk_dismiss_disconnect_dialog({'window_id': 1771, 'backend': 'cua_background'})
            self.assertTrue(is_err)
            self.assertEqual(r_toctou['stage'], 'no_disconnect_dialog')
            self.assertFalse(r_toctou['clickPerformed'])
            self.assertEqual(len(run_steps_calls), 0)

        # 2) Window bounds drifted >8px in lock -> 0 clicks!
        def _ws_drifted(tool_name, payload_dict=None, timeout_sec=12.0, secrets_to_scrub=None):
            if tool_name == 'get_window_state':
                return True, {
                    'capture_id': 'cap_drift',
                    'window_bounds': {'x': 600.0, 'y': 203.0, 'width': 880.0, 'height': 630.0},
                    'screenshot_width': 880,
                    'screenshot_height': 630,
                    'screenshot_png_b64': fake_png_b64,
                    'background_input': {
                        'exact_window': {'pid': 7306, 'window_id': 1771, 'status': 'matched'},
                        'routes': [{'route': 'window_pointer', 'status': 'available'}],
                    },
                }, '', ''
            run_steps_calls.append(payload_dict)
            return True, {'ok': True, 'steps': [{'ok': True}]}, '', ''

        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_ws_drifted), \
             mock.patch.object(todesk_exec, 'cua_end_session'):
            r_drift, is_err = mcp_server.handle_todesk_dismiss_disconnect_dialog({'window_id': 1771, 'backend': 'cua_background'})
            self.assertTrue(is_err)
            self.assertEqual(r_drift['stage'], 'target_window_drifted')
            self.assertEqual(len(run_steps_calls), 0)

        # 3) Confirmed click -> window closed after dismiss => ok=True, clickPerformed=True, windowClosedAfterDismiss=True
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'ocr_png_bytes_baseline', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_ws_ok_and_track), \
             mock.patch.object(todesk_exec, 'query_preflight_state', return_value={'windows': []}), \
             mock.patch.object(todesk_exec.time, 'sleep'), \
             mock.patch.object(todesk_exec, 'cua_end_session'):
            r_ok, is_err = mcp_server.handle_todesk_dismiss_disconnect_dialog({'window_id': 1771, 'backend': 'cua_background'})
            self.assertFalse(is_err, r_ok)
            self.assertTrue(r_ok['dismissed'] and r_ok['clickPerformed'] and r_ok['windowClosedAfterDismiss'])
            self.assertEqual(len(run_steps_calls), 1)

        # 4) Background click post-verify still sees dialog -> dismiss_verification_failed + foreground actionHint
        run_steps_calls.clear()
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'ocr_png_bytes_baseline', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_ws_ok_and_track), \
             mock.patch.object(todesk_exec, 'query_preflight_state', return_value={'windows': [best_win]}), \
             mock.patch.object(todesk_exec.time, 'sleep'), \
             mock.patch.object(todesk_exec, 'cua_end_session'):
            r_still, is_err = mcp_server.handle_todesk_dismiss_disconnect_dialog({'window_id': 1771, 'backend': 'cua_background'})
            self.assertTrue(is_err)
            self.assertEqual(r_still['stage'], 'dismiss_verification_failed')
            self.assertEqual(r_still['error_code'], 'DISCONNECT_DIALOG_STILL_PRESENT')
            self.assertTrue(r_still['clickPerformed'])
            self.assertIn('foreground', r_still.get('actionHint', ''))
            self.assertEqual(len(run_steps_calls), 1)

    # T11: Fault 5 / P1-5 / P2-3 (placeholder filter, TitleCase 6-7 guard, process cache, OCR fuzzy, >128 exact, zero ReDoS)
    def test_process_cache_placeholder_filter_titlecase_guard_and_fuzzy_no_redos(self):
        with tempfile.TemporaryDirectory() as td:
            md_path = os.path.join(td, 'hosp.md')
            long_secret = 'L' * 140 + '!9'
            with open(md_path, 'w', encoding='utf-8') as f:
                f.write(
                    '| grafana地址 | http://10.0.0.10:3000 | admin | None |\n'
                    '| nacos地址 | http://10.0.0.12:8848 | nacos | null |\n'
                    '| skywalking地址 | http://10.0.0.15:28080 | | 无 |\n'
                    '| postgresql地址 | 10.0.0.11:5000 | ro_user | Ab1!0589 |\n'
                )
            loaded = mcp_server.collect_secrets_from_md(md_path)
            self.assertEqual(loaded, ['Ab1!0589'])
            # Register 6-7 char TitleCase words, high-entropy 9-char secret, and >128 char secret
            mcp_server._PROCESS_SECRET_REGISTRY.register(
                ['System', 'Public', 'Server', 'Status', 'Select', 'Df@2026!8', long_secret]
            )

            # 1) Placeholders NOT cached -> PG `None`/`null`/`无` preserved intact!
            pg_out = mcp_server.redact_text('Q0[0] id=1 | name=None | flag=null | note=无', [])
            self.assertEqual(pg_out, 'Q0[0] id=1 | name=None | flag=null | note=无')

            # 2) 6-7 char TitleCase pure-alpha words NEVER fuzzy-scrub lowercase SQL/log keywords!
            sql_line = 'SELECT status FROM public.system_server WHERE status = 1'
            self.assertEqual(mcp_server.redact_text(sql_line, []), sql_line)

            # 3) Exact + OCR lookalike (0/O, 1/l/I/|/!, 5/S, 8/B, and <=2 spaces) scrubbed WITHOUT env_md_path!
            leaked_ocr = 'err1=Abl|O5B9 err2=Df@2O 26!B err3=' + long_secret
            cleaned = mcp_server.redact_text(leaked_ocr, [])
            self.assertNotIn('Abl|O5B9', cleaned)
            self.assertNotIn('Df@2O 26!B', cleaned)
            self.assertNotIn(long_secret, cleaned)
            self.assertEqual(cleaned.count('***REDACTED***'), 3)

            # 4) Recursive tool result exit scrubs even when called without env_md_path (e.g. passive_capture_only / cleanup)
            formatted = mcp_server.format_tool_result(
                {'ok': True, 'stage': 'ok', 'terminalText': 'leak=Abl|O5B9', 'nested': ['Df@2026!8']},
                False,
            )
            txt_out = formatted['content'][0]['text']
            self.assertNotIn('Abl|O5B9', txt_out)
            self.assertNotIn('Df@2026!8', txt_out)

            # 5) Zero ReDoS on 100 KB adversarial text (< 100ms)
            adv = 'A' * 100000
            t0 = time.monotonic()
            mcp_server.redact_text(adv, [])
            elapsed_ms = (time.monotonic() - t0) * 1000.0
            self.assertLess(elapsed_ms, 100.0, f'Fuzzy redaction too slow (ReDoS risk): {elapsed_ms:.1f}ms')

    # T12: Fault 6 / P2-4 (merge_ax_metadata used_ax isolation, Windows WINDOWPLACEMENT.length, offscreen + health PNG cleanup)
    def test_todesk_status_offscreen_ax_isolation_win_placement_and_health_png_cleanup(self):
        # 1) Shared used_ax prevents same-title offscreen window from stealing on-screen AX metadata
        on_cg = [{'windowId': 10, 'title': '广丰医院', 'x': 100, 'y': 100, 'width': 880, 'height': 620}]
        off_cg = [{'windowId': 11, 'title': '广丰医院', 'x': 100, 'y': 100, 'width': 880, 'height': 620, 'isOnScreen': False}]
        ax_list = [{'title': '广丰医院', 'x': 100, 'y': 100, 'width': 880, 'height': 620, 'apInside': True, 'axMain': True, 'minimized': False, 'subrole': 'AXStandardWindow'}]
        used_ax = set()
        m_on = todesk_exec.merge_ax_metadata(on_cg, ax_list, used_ax=used_ax)
        m_off = todesk_exec.merge_ax_metadata(off_cg, ax_list, used_ax=used_ax)
        self.assertTrue(m_on[0]['apInside'])
        self.assertNotIn('apInside', m_off[0])

        # 2) Windows WINDOWPLACEMENT.length == ctypes.sizeof(WINDOWPLACEMENT)
        import ctypes as _ct
        wp = todesk_exec.build_win_windowplacement()
        self.assertEqual(wp.length, _ct.sizeof(todesk_exec._WIN_WINDOWPLACEMENT))

        # 3) todesk_status: empty on-screen + non-empty off-screen -> reason=window_in_other_space_or_minimized
        state_off = {
            'screenCaptureAccess': True,
            'accessibilityAccess': True,
            'screenLocked': False,
            'frontmostApp': 'Code',
            'windows': [{'windowId': 122, 'pid': 700, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 0, 'y': 0, 'width': 900, 'height': 568, 'title': 'ToDesk'}],
            'offScreenWindows': [
                {'windowId': 4001, 'pid': 700, 'owner': 'ToDesk', 'isOnScreen': False, 'layer': 0, 'x': 100, 'y': 80, 'width': 880, 'height': 620, 'title': '广丰医院', 'minimized': False},
                {'windowId': 4002, 'pid': 700, 'owner': 'ToDesk', 'isOnScreen': False, 'layer': 0, 'x': 100, 'y': 80, 'width': 640, 'height': 520, 'title': '[广丰医院]的终端'},
            ],
        }
        with mock.patch.object(todesk_exec, 'query_preflight_state', return_value=state_off), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value={'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}):
            res_off, is_err = mcp_server.handle_todesk_status({})
            self.assertFalse(is_err)
            self.assertFalse(res_off['ready'])
            self.assertEqual(res_off['reason'], 'window_in_other_space_or_minimized')
            self.assertEqual([w['windowId'] for w in res_off['offScreenTerminalWindows']], [4001])

        # 4) Health check PNG drops inside 0o700 dir, is deleted in finally, and raw OCR text NEVER leaks into status
        seen_pngs = []

        def _fake_sc(cmd, stderr=None, timeout=None):
            png_path = cmd[-1]
            seen_pngs.append(png_path)
            with open(png_path, 'wb') as f:
                f.write(b'\x89PNG\r\n\x1a\nfake')
            return subprocess.CompletedProcess(cmd, 0)

        win_disc = {'windowId': 5001, 'pid': 700, 'owner': 'ToDesk', 'isOnScreen': True, 'layer': 0, 'x': 100, 'y': 80, 'width': 880, 'height': 620, 'title': '广丰医院', 'apInside': True, 'minimized': False}
        with mock.patch.object(mcp_server.subprocess, 'run', side_effect=_fake_sc), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': True, 'engine': 'macos-vision', 'text': 'SECRET_RAW_OCR_LINE\n安全提示\n连接已断开\n确定', 'boxes': []}), \
             mock.patch.object(todesk_exec, 'query_preflight_state', return_value={'screenCaptureAccess': True, 'accessibilityAccess': True, 'screenLocked': False, 'frontmostApp': 'Code', 'windows': [win_disc], 'offScreenWindows': []}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value={'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}):
            res_d, _ = mcp_server.handle_todesk_status({'check_session_health': True})
            self.assertFalse(res_d['ready'])
            self.assertEqual(res_d['reason'], 'session_disconnected')
            self.assertTrue(res_d['terminalWindows'][0]['disconnectedDialogDetected'])
            self.assertFalse(res_d['terminalWindows'][0]['connected'])
            self.assertNotIn('SECRET_RAW_OCR_LINE', json.dumps(res_d, ensure_ascii=False))
            self.assertEqual(len(seen_pngs), 1)
            self.assertFalse(os.path.exists(seen_pngs[0]))

    # T13: P2-1 / P2-2 (zero bare Clear-Host in all templates/probes + python3 -I writes ZERO __pycache__/.pyc)
    def test_templates_clear_host_try_catch_and_dont_write_bytecode_no_pycache(self):
        import re as _re
        import shutil as _shutil
        bare_clear_re = _re.compile(r'^\s*Clear-Host\s*$', _re.MULTILINE)
        tpl_dir = os.path.join(SKILL_DIR, 'templates')
        for fn in sorted(os.listdir(tpl_dir)):
            if fn.endswith('.ps1'):
                with open(os.path.join(tpl_dir, fn), 'r', encoding='utf-8') as f:
                    txt = f.read()
                self.assertEqual(pscheck.check_text(txt.encode('utf-8')), [], fn)
                self.assertIsNone(bare_clear_re.search(txt), f'Bare Clear-Host found in template {fn}')

        for name, txt in (
            ('loki', mcp_server.build_loki_query_ps1('http://10.0.0.10:3000', 'admin', '{app="x"}', 5, None, None, 10, 'BACKWARD', '11223344')),
            ('nacos', mcp_server.build_nacos_query_ps1('http://10.0.0.12:8848', 'nacos', '', '', 'DEFAULT_GROUP', '', '11223344')),
            ('sw', mcp_server.build_skywalking_query_ps1('http://10.0.0.15:28080', 'list_services', run_tag='11223344')),
            ('pg', build_pg_probe.build_ps1('10.0.0.11', 5000, 'ro', 'df_his', ['SELECT 1'], 5, 'sec')),
        ):
            self.assertIsNone(bare_clear_re.search(txt), f'Bare Clear-Host found in generated {name} probe')

        # R1 mandatory regression: running selftests under `python3 -I` in isolated dir creates ZERO __pycache__/.pyc
        with tempfile.TemporaryDirectory() as td:
            iso_skill = os.path.join(td, 'todesk-remote-terminal')
            _shutil.copytree(SCRIPTS_DIR, os.path.join(iso_skill, 'scripts'), ignore=_shutil.ignore_patterns('__pycache__', '*.pyc'))
            _shutil.copytree(tpl_dir, os.path.join(iso_skill, 'templates'))
            for cmd in (
                [sys.executable, '-I', '-X', 'utf8', os.path.join(iso_skill, 'scripts', 'todesk_exec.py'), 'selftest'],
                [sys.executable, '-I', '-X', 'utf8', os.path.join(iso_skill, 'scripts', 'mcp_server.py'), '--selftest'],
            ):
                p = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
                self.assertEqual(p.returncode, 0, f'{cmd} failed: {p.stdout}\n{p.stderr}')
            leftovers = []
            for root, dirs, files in os.walk(iso_skill):
                if '__pycache__' in dirs:
                    leftovers.append(os.path.join(root, '__pycache__'))
                for fn in files:
                    if fn.endswith('.pyc'):
                        leftovers.append(os.path.join(root, fn))
            self.assertEqual(leftovers, [], f'Unexpected bytecode artifacts generated under python3 -I: {leftovers}')

    # R1 P1-1: Background secret Step 1/2 failures Fail-Closed + verify_delivery=True catches baseline=None
    def test_r1_p1_1_bg_secret_step1_step2_fail_closed_and_baseline_none_no_false_positive(self):
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '广丰医院', 'apInside': True}
        geom = todesk_exec.compute_safe_geometry(best_win)
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}

        # 1) Step 1 post-return failure -> stage='secret_handshake_failed' & execute_ps_and_ocr aborts without OCR ok:true
        def _cua_fail_step1(tool_name, payload_dict=None, timeout_sec=15.0, secrets_to_scrub=None):
            if tool_name == 'get_window_state':
                return True, {
                    'capture_id': 'c1',
                    'window_bounds': {'x': 520.0, 'y': 203.0, 'width': 880.0, 'height': 630.0},
                    'screenshot_width': 880,
                    'screenshot_height': 630,
                    'background_input': {
                        'exact_window': {'pid': 7306, 'window_id': 1771, 'status': 'matched'},
                        'routes': [
                            {'route': 'window_pointer', 'status': 'available'},
                            {'route': 'pid_keyboard', 'status': 'available'},
                        ],
                    },
                }, '', ''
            # Simulate timeout after Return was dispatched on Step 1 (not pre-return refusal)
            return False, {}, 'timeout', 'timed out after return'

        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_cua_fail_step1), \
             mock.patch.object(todesk_exec, 'get_clipboard_bytes', return_value=b'orig'), \
             mock.patch.object(todesk_exec, 'set_clipboard_bytes'), \
             mock.patch.object(todesk_exec, 'cua_end_session'), \
             mock.patch.object(mcp_server, '_background_capture_and_ocr') as mock_ocr_never:
            res_s1 = mcp_server.execute_ps_and_ocr(
                ps1_content="Write-Output 'Q'\n",
                secret_value='SecretS1!99',
                transport='auto',
                backend='cua_background',
                wait_ms=0,
            )
            self.assertFalse(res_s1['ok'], res_s1)
            self.assertEqual(res_s1['stage'], 'secret_handshake_failed')
            self.assertEqual(res_s1['error_code'], 'SECRET_PROMPT_ERROR')
            mock_ocr_never.assert_not_called()

        # 2) Step 2 failure after Step 1 ready sentinel -> stage='secret_load_failed' & aborts without Step 3 / OCR
        call_idx = [0]

        def _cua_fail_step2(tool_name, payload_dict=None, timeout_sec=15.0, secrets_to_scrub=None):
            if tool_name == 'get_window_state':
                return True, {
                    'capture_id': 'c2',
                    'window_bounds': {'x': 520.0, 'y': 203.0, 'width': 880.0, 'height': 630.0},
                    'screenshot_width': 880,
                    'screenshot_height': 630,
                    'background_input': {
                        'exact_window': {'pid': 7306, 'window_id': 1771, 'status': 'matched'},
                        'routes': [
                            {'route': 'window_pointer', 'status': 'available'},
                            {'route': 'pid_keyboard', 'status': 'available'},
                        ],
                    },
                }, '', ''
            call_idx[0] += 1
            if call_idx[0] == 1:
                return True, {'ok': True, 'steps': [{'ok': True} for _ in payload_dict['steps']]}, '', ''
            return False, {}, 'timeout', 'step2 timed out'

        ready_snap = {'ocr_ok': True, 'text': 'TD_SEC_READY_CD34EF78', 'lines': ['TD_SEC_READY_CD34EF78'], 'sha256': '1' * 64, 'boxes': [], 'disconnect': {'detected': False}}
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'generate_ocr_safe_nonce', return_value='CD34EF78'), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_cua_fail_step2), \
             mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', return_value=ready_snap), \
             mock.patch.object(todesk_exec, 'get_clipboard_bytes', return_value=b'orig'), \
             mock.patch.object(todesk_exec, 'set_clipboard_bytes'), \
             mock.patch.object(todesk_exec, 'cua_end_session'), \
             mock.patch.object(mcp_server, '_background_capture_and_ocr') as mock_ocr_never2:
            res_s2 = mcp_server.execute_ps_and_ocr(
                ps1_content="Write-Output 'Q'\n",
                secret_value='SecretS2!99',
                transport='auto',
                backend='cua_background',
                wait_ms=0,
            )
            self.assertFalse(res_s2['ok'], res_s2)
            self.assertEqual(res_s2['stage'], 'secret_load_failed')
            self.assertEqual(res_s2['error_code'], 'SECRET_LOAD_FAILED')
            mock_ocr_never2.assert_not_called()

        # 3) _background_capture_and_ocr with verify_delivery=True + baseline=None + driver_unverifiable=True -> NEVER ok:true!
        with mock.patch.object(todesk_exec, 'cua_background_capture_png'), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': True, 'engine': 'macos-vision', 'text': 'PS C:\\>', 'boxes': []}):
            res_bn = mcp_server._background_capture_and_ocr(
                pid=7306,
                window_id=1771,
                session_id='s_bn',
                expect_end_marker=False,
                max_passive_polls=0,
                initial_wait_ms=0,
                baseline=None,
                command_text='Get-Date',
                driver_unverifiable=True,
                verify_delivery=True,
            )
            self.assertFalse(res_bn['ok'], res_bn)
            self.assertEqual(res_bn['stage'], 'delivery_unverifiable')
            self.assertEqual(res_bn['error_code'], 'DELIVERY_UNVERIFIABLE')
            self.assertFalse(res_bn['delivery_verified'])

            # Passive capture (verify_delivery=False, baseline=None) still succeeds normally
            res_pass = mcp_server._background_capture_and_ocr(
                pid=7306,
                window_id=1771,
                session_id='s_pass',
                expect_end_marker=False,
                max_passive_polls=0,
                initial_wait_ms=0,
                baseline=None,
                verify_delivery=False,
            )
            self.assertTrue(res_pass['ok'], res_pass)

    # R1 P1-2: Foreground _execute_ps_ocr_only returns ok:False on unverifiable + zero-plaintext BASELINE_LINE_HASHES catches partial echo
    def test_r1_p1_2_fg_ocr_unverifiable_and_zero_plaintext_line_hash_partial_echo(self):
        pre_text = 'Windows PowerShell\nPS C:\\>'
        _pnorm, pre_lines, pre_sha = todesk_exec.normalize_ocr_text_for_diff(pre_text)
        pre_hashes = ','.join(todesk_exec.compute_baseline_line_hashes(pre_lines))
        # Ensure zero plaintext terminal content appears in metadata line
        meta_stdout = (
            f'SCRIPT_SHA256={"a" * 64} WRAPPER_CHARS=120 CHUNK_COUNT=1 '
            f'BASELINE_OK=true BASELINE_SHA256={pre_sha} '
            f'BASELINE_LINE_COUNT={len(pre_lines)} BASELINE_LINE_HASHES={pre_hashes} BACKEND_USED=foreground\n'
        )
        self.assertNotIn('PowerShell', meta_stdout)
        self.assertNotIn('PS C:', meta_stdout)

        def _make_fake_run(stdout_str):
            def _fn(cmd, env=None, capture_output=True, encoding='utf-8', errors='replace', timeout=None):
                out_prefix = cmd[7]
                for suf in ('_term.png', '_term_big.png'):
                    with open(out_prefix + suf, 'wb') as f:
                        f.write(b'\x89PNG\r\n\x1a\nfake')
                return subprocess.CompletedProcess(cmd, 0, stdout=stdout_str, stderr='')
            return _fn

        # 1) Tagged partial paste artifact -> ok=False, stage='delivery_unverifiable' (and secret run keeps 0 PNGs)
        with mock.patch.object(mcp_server.subprocess, 'run', side_effect=_make_fake_run(meta_stdout)), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': True, 'engine': 'macos-vision', 'text': 'Windows PowerShell\nPS C:\\> $b=[Convert]::FromB', 'boxes': []}):
            r_tag = mcp_server._execute_ps_ocr_only(
                ps1_content="Write-Output 'BEGIN 123456'\nWrite-Output 'END 123456'\n",
                secret_value='FgSec!99',
                window_id=1771,
                wait_ms=0,
                expect_end_marker=True,
                run_tag='123456',
                max_passive_polls=0,
            )
            self.assertFalse(r_tag['ok'], r_tag)
            self.assertEqual(r_tag['stage'], 'delivery_unverifiable')
            self.assertEqual(r_tag['error_code'], 'DELIVERY_UNVERIFIABLE')
            self.assertFalse(r_tag['delivery_verified'])
            self.assertNotIn('debugScreenshotPath', r_tag)

        # 2) Untagged Clear-Host with pre==post -> ok=False, stage='delivery_unverifiable'
        with mock.patch.object(mcp_server.subprocess, 'run', side_effect=_make_fake_run(meta_stdout)), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': True, 'engine': 'macos-vision', 'text': pre_text, 'boxes': []}):
            r_clr = mcp_server._execute_ps_ocr_only(
                ps1_content='Clear-Host\n',
                window_id=1771,
                wait_ms=0,
                expect_end_marker=False,
                max_passive_polls=0,
            )
            self.assertFalse(r_clr['ok'], r_clr)
            self.assertEqual(r_clr['stage'], 'delivery_unverifiable')
            self.assertEqual(r_clr['unverifiableReason'], 'clear_screen_indistinguishable')

        # 3) Untagged Get-Date with truncated prompt echo `PS C:\> Get-Da` -> hits partial_command_echo_only -> ok=False!
        with mock.patch.object(mcp_server.subprocess, 'run', side_effect=_make_fake_run(meta_stdout)), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': True, 'engine': 'macos-vision', 'text': 'Windows PowerShell\nPS C:\\> Get-Da', 'boxes': []}):
            r_part = mcp_server._execute_ps_ocr_only(
                ps1_content='Get-Date\n',
                window_id=1771,
                wait_ms=0,
                expect_end_marker=False,
                max_passive_polls=0,
            )
            self.assertFalse(r_part['ok'], r_part)
            self.assertEqual(r_part['stage'], 'delivery_unverifiable')
            self.assertEqual(r_part['error_code'], 'DELIVERY_UNVERIFIABLE')
            self.assertEqual(r_part['unverifiableReason'], 'partial_command_echo_only')
            self.assertFalse(r_part['delivery_verified'])

        # 4) Positive control: real Get-Date output -> ok=True, delivery_verified=True
        with mock.patch.object(mcp_server.subprocess, 'run', side_effect=_make_fake_run(meta_stdout)), \
             mock.patch.object(mcp_server.native_ocr, 'recognize_image', return_value={'ok': True, 'engine': 'macos-vision', 'text': 'Windows PowerShell\nPS C:\\> Get-Date\n2026年12月10日 12:30:00\nPS C:\\>', 'boxes': []}):
            r_ok = mcp_server._execute_ps_ocr_only(
                ps1_content='Get-Date\n',
                window_id=1771,
                wait_ms=0,
                expect_end_marker=False,
                max_passive_polls=0,
            )
            self.assertTrue(r_ok['ok'], r_ok)
            self.assertTrue(r_ok['delivery_verified'])

    # R1 P1-3: Windows do_initial_click=False passthrough + Windows disconnect click foreground process guard
    def test_r1_p1_3_win_do_initial_click_passthrough_and_win_dismiss_fg_proc_guard(self):
        # 1) paste_and_enter_sequence(do_initial_click=False) on Windows skips SetCursorPos & mouse_event
        fake_u32 = mock.Mock()
        fake_u32.GetForegroundWindow.return_value = 999
        fake_shcore = mock.Mock()
        fake_windll = mock.Mock(user32=fake_u32, shcore=fake_shcore)

        with mock.patch.object(todesk_exec, 'IS_WINDOWS', True), \
             mock.patch.object(todesk_exec.ctypes, 'windll', fake_windll, create=True), \
             mock.patch.object(todesk_exec, '_win_proc_name_from_hwnd', return_value='ToDesk.exe'), \
             mock.patch.object(todesk_exec, '_win_set_clipboard_bytes'), \
             mock.patch.object(todesk_exec, '_win_get_clipboard_text', return_value='orig'), \
             mock.patch.object(todesk_exec, 'get_mouse_position', return_value=(10, 20)), \
             mock.patch.object(todesk_exec, 'restore_mouse_position'), \
             mock.patch.object(todesk_exec.time, 'sleep'):
            rc, still_front = todesk_exec.paste_and_enter_sequence(
                steps=[(b'secret_step2', 0, 50)],
                click_x=500,
                click_y=400,
                window_id=999,
                activate=False,
                restore_clipboard=False,
                restore_cursor=False,
                restore_focus=False,
                do_initial_click=False,
                scrub_step_indices={0},
            )
        self.assertEqual(rc, 0)
        self.assertTrue(still_front)
        fake_u32.SetCursorPos.assert_not_called()
        fake_u32.mouse_event.assert_not_called()
        self.assertGreaterEqual(fake_u32.keybd_event.call_count, 6)

        # Positive control: do_initial_click=True DOES click once on step_idx == 0
        fake_u32.reset_mock()
        with mock.patch.object(todesk_exec, 'IS_WINDOWS', True), \
             mock.patch.object(todesk_exec.ctypes, 'windll', fake_windll, create=True), \
             mock.patch.object(todesk_exec, '_win_proc_name_from_hwnd', return_value='ToDesk.exe'), \
             mock.patch.object(todesk_exec, '_win_set_clipboard_bytes'), \
             mock.patch.object(todesk_exec, '_win_get_clipboard_text', return_value='orig'), \
             mock.patch.object(todesk_exec, 'get_mouse_position', return_value=(10, 20)), \
             mock.patch.object(todesk_exec, 'restore_mouse_position'), \
             mock.patch.object(todesk_exec.time, 'sleep'):
            rc_click, _ = todesk_exec.paste_and_enter_sequence(
                steps=[(b'step1', 0, 50)],
                click_x=500,
                click_y=400,
                window_id=999,
                activate=False,
                restore_clipboard=False,
                restore_cursor=False,
                restore_focus=False,
                do_initial_click=True,
            )
        self.assertEqual(rc_click, 0)
        fake_u32.SetCursorPos.assert_called_once_with(500, 400)
        self.assertEqual(fake_u32.mouse_event.call_count, 2)

        # 2) Windows dismiss_disconnect_dialog_on_window checks foreground process == ToDesk; rejects notepad.exe with 0 clicks
        fake_u32_2 = mock.Mock()
        fake_u32_2.GetForegroundWindow.return_value = 888
        fake_windll_2 = mock.Mock(user32=fake_u32_2)
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 100, 'y': 100, 'width': 880, 'height': 630, 'title': '广丰医院'}
        geom = todesk_exec.compute_safe_geometry(best_win)
        disc_snap = {
            'ocr_ok': True,
            'text': '安全提示\n连接已断开\n确定',
            'boxes': [{'text': '确定', 'x': 0.45, 'y': 0.56, 'w': 0.10, 'h': 0.05}],
            'disconnect': {
                'detected': True,
                'matchedMessage': '连接已断开',
                'buttonBox': {'x': 0.45, 'y': 0.56, 'w': 0.10, 'h': 0.05, 'cx': 0.50, 'cy': 0.585},
            },
        }
        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'IS_MAC', False), \
             mock.patch.object(todesk_exec.ctypes, 'windll', fake_windll_2, create=True), \
             mock.patch.object(todesk_exec, '_win_proc_name_from_hwnd', return_value='notepad.exe'), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'capture_window_ocr_snapshot', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'get_frontmost_app', return_value=0), \
             mock.patch.object(todesk_exec, 'get_mouse_position', return_value=None), \
             mock.patch.object(todesk_exec, 'cua_end_session'), \
             mock.patch.object(todesk_exec.time, 'sleep'):
            r_win = todesk_exec.dismiss_disconnect_dialog_on_window(window_id=1771, backend='foreground')
        self.assertFalse(r_win['ok'], r_win)
        self.assertEqual(r_win['stage'], 'raise_window_failed')
        self.assertEqual(r_win['error_code'], 'TARGET_WINDOW_RAISE_FAILED')
        self.assertFalse(r_win['clickPerformed'])
        fake_u32_2.SetCursorPos.assert_not_called()
        fake_u32_2.mouse_event.assert_not_called()

    # R1 P1-4: todesk_dismiss_disconnect_dialog._post_verify Fail-Closed when post-click OCR fails
    def test_r1_p1_4_dismiss_post_verify_ocr_failure_fail_closed(self):
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '广丰医院', 'apInside': True}
        geom = todesk_exec.compute_safe_geometry(best_win)
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        fake_png_b64 = base64.b64encode(b'\x89PNG\r\n\x1a\nfake').decode('ascii')
        disc_snap = {
            'ocr_ok': True,
            'text': '安全提示\n连接已断开\n确定',
            'boxes': [{'text': '确定', 'x': 0.45, 'y': 0.56, 'w': 0.10, 'h': 0.05}],
            'disconnect': {
                'detected': True,
                'matchedMessage': '连接已断开',
                'buttonBox': {'x': 0.45, 'y': 0.56, 'w': 0.10, 'h': 0.05, 'cx': 0.50, 'cy': 0.585},
            },
        }
        failed_post_snap = {'ocr_ok': False, 'text': '', 'boxes': [], 'disconnect': {'detected': False}}
        cap_snaps = iter([disc_snap, failed_post_snap])

        def _fake_cua(tool_name, payload_dict=None, timeout_sec=12.0, secrets_to_scrub=None):
            if tool_name == 'get_window_state':
                return True, {
                    'capture_id': 'cap_p4',
                    'window_bounds': {'x': 520.0, 'y': 203.0, 'width': 880.0, 'height': 630.0},
                    'screenshot_width': 880,
                    'screenshot_height': 630,
                    'screenshot_png_b64': fake_png_b64,
                    'background_input': {
                        'exact_window': {'pid': 7306, 'window_id': 1771, 'status': 'matched'},
                        'routes': [{'route': 'window_pointer', 'status': 'available'}],
                    },
                }, '', ''
            return True, {'ok': True, 'steps': [{'ok': True}]}, '', ''

        with tempfile.TemporaryDirectory() as td, \
             mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': os.path.join(td, 'd.lock')}), \
             mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
             mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
             mock.patch.object(todesk_exec, 'capture_bg_ocr_snapshot', side_effect=lambda *a, **kw: next(cap_snaps)), \
             mock.patch.object(todesk_exec, 'ocr_png_bytes_baseline', return_value=disc_snap), \
             mock.patch.object(todesk_exec, 'run_cua_driver_call', side_effect=_fake_cua), \
             mock.patch.object(todesk_exec, 'query_preflight_state', return_value={'windows': [best_win]}), \
             mock.patch.object(todesk_exec.time, 'sleep'), \
             mock.patch.object(todesk_exec, 'cua_end_session'):
            res_p4, is_err = mcp_server.handle_todesk_dismiss_disconnect_dialog({'window_id': 1771, 'backend': 'cua_background'})
        self.assertTrue(is_err, res_p4)
        self.assertFalse(res_p4['ok'])
        self.assertEqual(res_p4['stage'], 'dismiss_verification_unverifiable')
        self.assertEqual(res_p4['error_code'], 'DISMISS_POST_OCR_FAILED')
        self.assertFalse(res_p4['dismissed'])
        self.assertTrue(res_p4['clickPerformed'])
        self.assertFalse(res_p4['windowClosedAfterDismiss'])

    # R1 P1-5: CLI cmd_run_ps --backend cua_background exits with code 2 on terminal abort stages
    def test_r1_p1_5_cli_cmd_run_ps_bg_terminal_abort_returns_exit_code_2(self):
        best_win = {'windowId': 1771, 'pid': 7306, 'x': 520, 'y': 203, 'width': 880, 'height': 630, 'title': '广丰医院', 'apInside': True}
        geom = todesk_exec.compute_safe_geometry(best_win)
        ready_probe = {'available': True, 'version': '0.73.1', 'permissionsOk': True, 'recordingActive': False, 'reason': 'ok'}
        with tempfile.TemporaryDirectory() as td:
            ps1_path = os.path.join(td, 'ok.ps1')
            with open(ps1_path, 'w', encoding='ascii') as f:
                f.write("Write-Output 'OK'\n")
            d_lock = os.path.join(td, 'd.lock')
            for stage_name, deliv_obj in (
                ('session_disconnected', {'ok': False, 'stage': 'session_disconnected', 'disconnectedDialogDetected': True, 'return_dispatched': True, 'error': 'disconnected'}),
                ('secret_handshake_timeout', {'ok': False, 'stage': 'secret_handshake_timeout', 'return_dispatched': True, 'error': 'ready timeout'}),
                ('secret_load_failed', {'ok': False, 'stage': 'secret_load_failed', 'return_dispatched': True, 'error': 'load failed'}),
                ('chunk_delivery_interrupted', {'ok': False, 'stage': 'chunk_delivery_interrupted', 'return_dispatched': True, 'error': 'chunk interrupted'}),
                ('screen_locked', {'ok': False, 'screen_locked': True, 'return_dispatched': False, 'error': 'SCREEN_IS_LOCKED'}),
            ):
                ns = todesk_exec.argparse.Namespace(
                    script=ps1_path,
                    output_prefix=os.path.join(td, f'out_{stage_name}'),
                    window_id=1771,
                    click_x=None,
                    click_y=None,
                    rect=None,
                    auto_window=True,
                    window_title=None,
                    secret_env=None,
                    secret_var='sec',
                    wait_ms=0,
                    activate=False,
                    transport='ocr',
                    backend='cua_background',
                    utf8_native=False,
                    timeout=5.0,
                    max_chars=200000,
                    btn_x=62.0,
                    btn_y=16.0,
                    sync_delay=0.1,
                )
                with mock.patch.dict(os.environ, {'HIS_TODESK_WIN_LOCK_DIR': td, 'HIS_DESKTOP_OPS_LOCK_PATH': d_lock}), \
                     mock.patch.object(todesk_exec, 'probe_cua_background_status', return_value=ready_probe), \
                     mock.patch.object(todesk_exec, 'resolve_target_window', return_value=(best_win, geom, {})), \
                     mock.patch.object(todesk_exec, 'cua_background_deliver', return_value=deliv_obj), \
                     mock.patch.object(todesk_exec, 'cua_background_capture_png') as mock_cap_never, \
                     mock.patch.object(todesk_exec, 'cua_end_session'), \
                     mock.patch('sys.stderr', new_callable=io.StringIO) as err_buf, \
                     mock.patch('sys.stdout', new_callable=io.StringIO):
                    rc = todesk_exec.cmd_run_ps(ns)
                self.assertEqual(rc, 2, f'Expected rc=2 for {stage_name}, got {rc}')
                self.assertIn(f'STAGE={stage_name}', err_buf.getvalue())
                mock_cap_never.assert_not_called()

    # R1 P2-1: Non-deflated b64_len~650 stays single unit + 25-char secret var name rejected
    def test_r1_p2_1_non_deflate_threshold_and_24_char_secret_var_cap(self):
        # 488 bytes -> Base64 length 652; uncompressed single wrapper is ~948 chars (<= 1200) -> MUST NOT chunk!
        raw_488 = (b"Write-Output '0123456789ABCDEF'\n" * 15) + b'#1234567'
        self.assertEqual(len(raw_488), 488)
        deliv_488 = todesk_exec.build_ps_delivery_units(raw_488)
        self.assertFalse(deliv_488['deflated'])
        self.assertEqual(deliv_488['b64_len'], 652)
        self.assertFalse(deliv_488['chunked'])
        self.assertEqual(deliv_488['unit_count'], 1)
        self.assertLessEqual(deliv_488['total_chars'], todesk_exec.CHUNK_TRIGGER_CHARS)

        # 24-char var accepted (<= 1180c); 25-char var rejected
        cmd24, _, _, _ = todesk_exec.build_secret_open_command('V' + ('a' * 23))
        self.assertLessEqual(len(cmd24), 1180)
        with self.assertRaises(ValueError):
            todesk_exec.build_secret_open_command('V' + ('a' * 24))


if __name__ == '__main__':
    unittest.main(verbosity=2)

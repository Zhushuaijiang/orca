#!/usr/bin/env python3
"""Comprehensive offline unit & mock-stdio integration test suite for `desktop-cua` and ToDesk mutex."""
import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(TESTS_DIR)
SCRIPTS_DIR = os.path.join(SKILL_DIR, 'scripts')
TODESK_SCRIPTS_DIR = os.path.join(os.path.dirname(SKILL_DIR), 'todesk-remote-terminal', 'scripts')


def _load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


guard = _load_module('desktop_cua_guard', os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py'))
register_mcp = _load_module('desktop_cua_register_mcp', os.path.join(SCRIPTS_DIR, 'register_mcp.py'))
todesk_exec = _load_module('todesk_exec_under_test', os.path.join(TODESK_SCRIPTS_DIR, 'todesk_exec.py'))


MOCK_CUA_DRIVER_BODY = textwrap.dedent(r'''
    #!/usr/bin/env python3
    import json
    import os
    import sys

    if '--version' in sys.argv:
        print('cua-driver 3.0.0-mock')
        sys.exit(0)

    if os.environ.get('MOCK_CUA_FAIL_POLICY') == '1':
        sys.stderr.write('policy error: invalid schema key Authorization: Bearer topsecret123\n')
        sys.exit(2)

    CALL_LOG_PATH = os.environ.get('MOCK_CUA_CALL_LOG', '')
    FOCUSED_WIN = os.environ.get('MOCK_FOCUSED_WINDOW', 'w_other')
    TITLE_OVERRIDE_FILE = os.environ.get('MOCK_W_MAIN_TITLE_FILE', '')

    ALL_TOOLS = [
        'list_apps', 'list_windows', 'get_window_state', 'click', 'type_text',
        'set_value', 'press_key', 'hotkey', 'scroll', 'invoke_menu',
        'verify_state', 'run_steps', 'run_script', 'launch_app', 'kill_app',
        'open_url', 'page', 'browser_navigate', 'browser_click', 'get_browser_state',
        'clipboard_read', 'clipboard_write',
    ]

    def current_windows():
        main_title = 'ToDesk企业版'
        if TITLE_OVERRIDE_FILE and os.path.isfile(TITLE_OVERRIDE_FILE):
            with open(TITLE_OVERRIDE_FILE, 'r', encoding='utf-8') as tf:
                override = tf.read().strip()
                if override:
                    main_title = override
        no_z = os.environ.get('MOCK_NO_ZINDEX') == '1'
        return [
            {'window_id': 'w_main', 'pid': 1001, 'app_name': 'ToDesk', 'bundle_id': 'com.todesk.mac', 'title': main_title, 'focused': FOCUSED_WIN == 'w_main', 'z_index': None if no_z else (20 if os.environ.get('MOCK_ZINDEX_TOP') == 'w_main' else 1), 'layer': 0, 'on_current_space': True},
            {'window_id': 'w_popup', 'pid': 1001, 'app_name': 'ToDesk', 'bundle_id': 'com.todesk.mac', 'title': '连接已断开提示', 'focused': FOCUSED_WIN == 'w_popup', 'z_index': None if no_z else 2, 'layer': 0, 'on_current_space': True},
            {'window_id': 'w_comp', 'pid': 1001, 'app_name': 'ToDesk', 'bundle_id': 'com.todesk.mac', 'title': '[塔城医院HIS]的终端', 'focused': FOCUSED_WIN == 'w_comp', 'z_index': None if no_z else 3, 'layer': 0, 'on_current_space': True},
            {'window_id': 'w_term_paired', 'pid': 1001, 'app_name': 'ToDesk', 'bundle_id': 'com.todesk.mac', 'title': '塔城医院HIS', 'focused': FOCUSED_WIN == 'w_term_paired', 'z_index': None if no_z else (99 if os.environ.get('MOCK_ZINDEX_TOP') == 'w_term_paired' else 4), 'layer': 0, 'on_current_space': True},
            {'window_id': 'w_term_kw', 'pid': 1001, 'app_name': 'ToDesk', 'bundle_id': 'com.todesk.mac', 'title': 'Windows PowerShell 远程终端', 'focused': FOCUSED_WIN == 'w_term_kw', 'z_index': None if no_z else 5, 'layer': 0, 'on_current_space': True},
            {'window_id': 'w_other', 'pid': 2002, 'app_name': 'Notes', 'bundle_id': 'com.apple.Notes', 'title': '患者张三_住院号88481234', 'focused': FOCUSED_WIN == 'w_other', 'z_index': None if no_z else (10 if os.environ.get('MOCK_ZINDEX_TOP') == 'w_other' else 6), 'layer': 0, 'on_current_space': True},
        ]

    def log_call(entry):
        if CALL_LOG_PATH:
            with open(CALL_LOG_PATH, 'a', encoding='utf-8') as f:
                f.write(json.dumps(entry, ensure_ascii=False) + '\n')

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        msg = json.loads(line)
        if 'id' not in msg:
            continue
        mid = msg['id']
        method = msg.get('method')
        params = msg.get('params') or {}

        if method == 'initialize':
            log_call({
                'event': 'initialize',
                'disable_run_script': os.environ.get('CUA_DRIVER_DISABLE_RUN_SCRIPT'),
                'managed_policy': os.environ.get('CUA_DRIVER_MANAGED_POLICY_FILE'),
                'permission_mode': os.environ.get('CUA_DRIVER_PERMISSION_MODE'),
                'capability_manifest': os.environ.get('CUA_DRIVER_CAPABILITY_MANIFEST_FILE'),
            })
            resp = {'jsonrpc': '2.0', 'id': mid, 'result': {'protocolVersion': '2024-11-05', 'capabilities': {'tools': {}}, 'serverInfo': {'name': 'mock-cua-driver', 'version': '3.0.0'}}}
        elif method == 'tools/list':
            tools = [{'name': n, 'description': f'mock {n}', 'inputSchema': {'type': 'object', 'properties': {}}} for n in ALL_TOOLS]
            resp = {'jsonrpc': '2.0', 'id': mid, 'result': {'tools': tools}}
        elif method == 'tools/call':
            name = params.get('name')
            args = params.get('arguments') or {}
            log_call({'event': 'tools/call', 'name': name, 'args': args})
            if name == 'list_windows':
                payload = {'windows': current_windows()}
            elif name == 'list_apps':
                payload = {'apps': [
                    {'pid': 1001, 'name': 'ToDesk', 'bundle_id': 'com.todesk.mac'},
                    {'pid': 2002, 'name': 'Notes', 'bundle_id': 'com.apple.Notes'},
                ]}
            elif name == 'get_window_state':
                wins = current_windows()
                wid = args.get('window_id', 'w_other')
                win = next((w for w in wins if w['window_id'] == wid), wins[-1])
                if os.environ.get('MOCK_STATE_MARKDOWN_ONLY') == '1':
                    payload = {
                        'window_id': win['window_id'],
                        'pid': win['pid'],
                        'app_name': win['app_name'],
                        'window_title': win['title'],
                        'snapshot_id': f"s{abs(hash(win['window_id'])) % 0xFFFFFFFF:08x}",
                        'tree_format': 'markdown',
                        'tree_markdown': '- [0] AXWindow\n  - [1] AXTextField',
                    }
                else:
                    if os.environ.get('MOCK_STATE_USE_ID_KEY') == '1':
                        win = dict(win)
                        win['id'] = win.pop('window_id')
                    payload = {
                        'window': win,
                        'elements': [{'element_token': f'tok_{wid}_1', 'role': 'AXTextField'}],
                        'screenshot': 'BASE64_FAKE_SCREENSHOT_PAYLOAD_DO_NOT_AUDIT',
                    }
            else:
                payload = {'ok': True, 'echoTool': name}
            resp = {'jsonrpc': '2.0', 'id': mid, 'result': {'content': [{'type': 'text', 'text': json.dumps(payload, ensure_ascii=False)}], 'isError': False}}
        else:
            resp = {'jsonrpc': '2.0', 'id': mid, 'error': {'code': -32601, 'message': f'Unknown {method}'}}
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + '\n')
        sys.stdout.flush()
''').lstrip()


def create_mock_cua_driver(tmp_dir):
    mock_path = os.path.join(tmp_dir, 'cua-driver')
    with open(mock_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(MOCK_CUA_DRIVER_BODY)
    os.chmod(mock_path, 0o755)
    return mock_path


def run_guard_session(requests, env_overrides=None, content_length_framing=False):
    env = os.environ.copy()
    if env_overrides:
        env.update(env_overrides)
    chunks = []
    for req in requests:
        raw = json.dumps(req, ensure_ascii=False).encode('utf-8')
        if content_length_framing:
            chunks.append(f'Content-Length: {len(raw)}\r\n\r\n'.encode('ascii') + raw)
        else:
            chunks.append(raw + b'\n')
    proc = subprocess.run(
        [sys.executable, '-I', '-X', 'utf8', '-W', 'error::ResourceWarning', os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py')],
        input=b''.join(chunks),
        capture_output=True,
        env=env,
        timeout=25,
    )
    if proc.returncode != 0:
        raise AssertionError(f'cua_mcp_guard exited {proc.returncode}: stderr={proc.stderr.decode("utf-8", "replace")}')
    stderr_txt = proc.stderr.decode('utf-8', 'replace')
    if 'ResourceWarning' in stderr_txt:
        raise AssertionError(f'Guard subprocess emitted ResourceWarning: {stderr_txt}')

    # Parse responses (supports both framings)
    buf = proc.stdout
    responses = []
    if content_length_framing:
        pos = 0
        while pos < len(buf):
            hdr_end = buf.find(b'\r\n\r\n', pos)
            if hdr_end == -1:
                break
            hdr = buf[pos:hdr_end].decode('ascii')
            length = int(hdr.split(':', 1)[1].strip())
            body_start = hdr_end + 4
            responses.append(json.loads(buf[body_start:body_start + length].decode('utf-8')))
            pos = body_start + length
    else:
        for ln in buf.decode('utf-8').splitlines():
            if ln.strip():
                responses.append(json.loads(ln))
    return responses


class TestDesktopCuaGuard(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.tmp = self.td.name
        self.mock_bin = create_mock_cua_driver(self.tmp)
        self.call_log = os.path.join(self.tmp, 'calls.jsonl')
        self.lock_path = os.path.join(self.tmp, 'ops.lock')
        self.audit_path = os.path.join(self.tmp, 'audit.jsonl')
        self.base_env = {
            'CUA_DRIVER_BIN': self.mock_bin,
            'MOCK_CUA_CALL_LOG': self.call_log,
            'HIS_DESKTOP_OPS_LOCK_PATH': self.lock_path,
            'DESKTOP_CUA_AUDIT_LOG': self.audit_path,
        }

    def tearDown(self):
        self.td.cleanup()

    def _read_mock_calls(self):
        if not os.path.isfile(self.call_log):
            return []
        with open(self.call_log, 'r', encoding='utf-8') as f:
            return [json.loads(ln) for ln in f if ln.strip()]

    def test_01_tools_list_pruning_and_policy_env_injection(self):
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18'}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            # Direct call attempts to stripped tools must be blocked at tools/call
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'run_script', 'arguments': {'script': '1+1'}}},
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'kill_app', 'arguments': {'pid': 1001}}},
            {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'browser_navigate', 'arguments': {'url': 'https://example.com'}}},
            {'jsonrpc': '2.0', 'id': 6, 'method': 'tools/call', 'params': {'name': 'clipboard_read', 'arguments': {}}},
        ]
        resps = run_guard_session(reqs, self.base_env)
        self.assertEqual(resps[0]['result']['protocolVersion'], '2025-06-18')
        names = [t['name'] for t in resps[2 - 1]['result']['tools']]
        expected = list(guard.ALLOWED_CORE_TOOLS) + [guard.DESKTOP_DOCTOR_TOOL_NAME]
        self.assertEqual(len(names), 13)
        self.assertEqual(set(names), set(expected))
        for forbidden in ('run_script', 'launch_app', 'kill_app', 'browser_navigate', 'browser_click', 'clipboard_read'):
            self.assertNotIn(forbidden, names)

        # Verify direct calls were rejected and never reached upstream
        for idx in (2, 3, 4, 5):
            self.assertTrue(resps[idx]['result']['isError'])
        mock_calls = self._read_mock_calls()
        init_call = next(c for c in mock_calls if c['event'] == 'initialize')
        self.assertEqual(init_call['disable_run_script'], '1')
        self.assertTrue(init_call['managed_policy'].endswith('managed-policy.yaml'))
        self.assertIsNone(init_call['capability_manifest'])
        forwarded_tools = [c['name'] for c in mock_calls if c['event'] == 'tools/call']
        self.assertEqual(forwarded_tools, [])

    def test_02_opt_in_tools_and_bounded_manifest_env(self):
        env = dict(self.base_env)
        env['DESKTOP_CUA_ENABLE_TOOLS'] = 'launch_app,run_script'
        env['DESKTOP_CUA_USE_BOUNDED_MANIFEST'] = '1'
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05'}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
        ]
        resps = run_guard_session(reqs, env)
        names = {t['name'] for t in resps[1]['result']['tools']}
        self.assertIn('launch_app', names)
        self.assertIn('run_script', names)
        self.assertNotIn('kill_app', names)
        self.assertNotIn('browser_navigate', names)

        init_call = next(c for c in self._read_mock_calls() if c['event'] == 'initialize')
        self.assertIsNone(init_call['disable_run_script'])
        self.assertEqual(init_call['permission_mode'], 'bounded')
        self.assertTrue(init_call['capability_manifest'].endswith('team-bounded-manifest.yaml'))

    def test_03_todesk_terminal_blocks_all_interactive_tools_and_allows_outer_gui(self):
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            # Outer GUI: search device in ToDesk main window & dismiss disconnect popup -> ALLOWED
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'window_id': 'w_main', 'text': '塔城医院'}}},
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'window_id': 'w_popup', 'x': 20, 'y': 20}}},
            # Read-only observation on ToDesk terminal -> ALLOWED & indexes element_token
            {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'get_window_state', 'arguments': {'window_id': 'w_term_paired', 'include_screenshot': False}}},
        ]
        # ALL 7 interactive tools on ToDesk terminal (paired alias / keyword / companion / element_token) -> BLOCKED
        blocked_cases = [
            ('type_text', {'window_id': 'w_term_paired', 'text': 'whoami'}),
            ('set_value', {'element_token': 'tok_w_term_paired_1', 'value': 'secret'}),
            ('press_key', {'window_id': 'w_term_kw', 'key': 'Return'}),
            ('hotkey', {'window_id': 'w_term_paired', 'keys': ['cmd', 'v']}),
            ('click', {'window_id': 'w_term_paired', 'x': 62, 'y': 16}),
            ('invoke_menu', {'window_id': 'w_term_kw', 'menu_path': ['Edit', 'Paste']}),
            ('scroll', {'window_id': 'w_comp', 'dy': -5}),
        ]
        next_id = 6
        for tname, targs in blocked_cases:
            reqs.append({'jsonrpc': '2.0', 'id': next_id, 'method': 'tools/call', 'params': {'name': tname, 'arguments': targs}})
            next_id += 1

        resps = run_guard_session(reqs, self.base_env)
        # Outer GUI + read-only succeeded
        for ok_idx in (1, 2, 3, 4):
            self.assertFalse(resps[ok_idx]['result']['isError'], f'Expected success at idx {ok_idx}: {resps[ok_idx]}')
        # All 7 terminal mutations blocked with exact Chinese prompt
        for i, (tname, _) in enumerate(blocked_cases):
            r = resps[5 + i]['result']
            self.assertTrue(r['isError'], f'Expected {tname} to be blocked on ToDesk terminal')
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, r['content'][0]['text'])

        forwarded = [c['name'] for c in self._read_mock_calls() if c['event'] == 'tools/call']
        forwarded_non_refresh = [n for n in forwarded if n != 'list_windows']
        self.assertEqual(forwarded_non_refresh, ['type_text', 'click', 'get_window_state'])

    def test_04_cold_cache_and_bare_coordinate_foreground_fail_closed(self):
        # No prior list_windows call! Guard must proactively refresh and block both cold window_id and bare coords
        env = dict(self.base_env, MOCK_FOCUSED_WINDOW='w_term_paired')
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'window_id': 'w_term_paired', 'text': 'dir'}}},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'x': 120, 'y': 240}}},
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'scroll', 'arguments': {'dy': -3}}},
        ]
        resps = run_guard_session(reqs, env)
        for idx in (1, 2, 3):
            self.assertTrue(resps[idx]['result']['isError'])
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[idx]['result']['content'][0]['text'])
        forwarded = [c['name'] for c in self._read_mock_calls() if c['event'] == 'tools/call']
        # Only proactive list_windows refresh occurred; zero mutations forwarded
        self.assertTrue(all(n == 'list_windows' for n in forwarded))

    def test_05_run_steps_cross_step_focus_and_depth_and_allowlist(self):
        # Deeply nested run_steps (> MAX_STEP_RECURSION_DEPTH)
        deep = {'steps': [{'tool': 'click', 'window_id': 'w_other'}]}
        for _ in range(guard.MAX_STEP_RECURSION_DEPTH + 2):
            deep = {'steps': [{'tool': 'run_steps', 'arguments': deep}]}

        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            # Cross-step focus bypass: step 1 clicks ToDesk outer GUI, step 2 sends implicit type_text -> BLOCKED
            {
                'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                'params': {
                    'name': 'run_steps',
                    'arguments': {
                        'steps': [
                            {'tool': 'click', 'arguments': {'window_id': 'w_main', 'x': 10, 'y': 10}},
                            {'tool': 'type_text', 'arguments': {'text': 'rm -rf /'}},
                        ],
                    },
                },
            },
            # Disallowed tool smuggled inside run_steps -> BLOCKED
            {
                'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                'params': {
                    'name': 'run_steps',
                    'arguments': {'steps': [{'tool': 'kill_app', 'arguments': {'pid': 2002}}]},
                },
            },
            # Excess recursion depth -> BLOCKED
            {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'run_steps', 'arguments': deep}},
            # Legitimate batch on non-ToDesk native app -> ALLOWED
            {
                'jsonrpc': '2.0', 'id': 6, 'method': 'tools/call',
                'params': {
                    'name': 'run_steps',
                    'arguments': {
                        'window_id': 'w_other',
                        'steps': [
                            {'tool': 'click', 'arguments': {'x': 10, 'y': 10}},
                            {'tool': 'type_text', 'arguments': {'text': 'hello'}},
                        ],
                    },
                },
            },
        ]
        resps = run_guard_session(reqs, self.base_env)
        self.assertTrue(resps[2]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[2]['result']['content'][0]['text'])
        self.assertTrue(resps[3]['result']['isError'])
        self.assertIn('NOT_IN_ALLOWLIST', resps[3]['result']['content'][0]['text'])
        self.assertTrue(resps[4]['result']['isError'])
        self.assertIn('RUN_STEPS_DEPTH_EXCEEDED', resps[4]['result']['content'][0]['text'])
        self.assertFalse(resps[5]['result']['isError'])

    def test_06_graceful_degradation_missing_and_policy_failure_and_content_length(self):
        # A. Missing cua-driver + Content-Length framing
        env_missing = dict(self.base_env, CUA_DRIVER_BIN=os.path.join(self.tmp, 'missing-bin'))
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05'}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'desktop_doctor', 'arguments': {}}},
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'x': 1, 'y': 1}}},
        ]
        resps = run_guard_session(reqs, env_missing, content_length_framing=True)
        self.assertEqual([t['name'] for t in resps[1]['result']['tools']], [guard.DESKTOP_DOCTOR_TOOL_NAME])
        doc = json.loads(resps[2]['result']['content'][0]['text'])
        self.assertFalse(doc['cuaDriver']['installed'])
        self.assertIn('remediation', doc)
        self.assertTrue(any('cua-perception' in r for r in doc['remediation']))
        self.assertTrue(resps[3]['result']['isError'])
        self.assertIn('CUA_DRIVER_MISSING', resps[3]['result']['content'][0]['text'])

        # B. Policy failure on upstream exit -> degrades cleanly and redacts secrets in stderr
        env_fail = dict(self.base_env, MOCK_CUA_FAIL_POLICY='1')
        resps_fail = run_guard_session(reqs[:3], env_fail)
        self.assertEqual([t['name'] for t in resps_fail[1]['result']['tools']], [guard.DESKTOP_DOCTOR_TOOL_NAME])
        doc_fail = json.loads(resps_fail[2]['result']['content'][0]['text'])
        self.assertTrue(doc_fail['cuaDriver']['installed'])
        self.assertFalse(doc_fail['cuaDriver']['running'])
        self.assertNotIn('topsecret123', json.dumps(doc_fail))
        self.assertTrue(any('cua-driver status' in r for r in doc_fail['remediation']))

    def test_07_cross_process_shared_mutex_with_his_remote_ops(self):
        # Hold shared lock from a separate process using `todesk_exec.desktop_ops_lock`
        holder_code = textwrap.dedent('''
            import os, sys, time
            sys.path.insert(0, sys.argv[1])
            import todesk_exec
            with todesk_exec.desktop_ops_lock(owner='his-remote-ops', lock_path=sys.argv[2]):
                print('LOCKED', flush=True)
                time.sleep(float(sys.argv[3]))
        ''')
        holder = subprocess.Popen(
            [sys.executable, '-I', '-c', holder_code, TODESK_SCRIPTS_DIR, self.lock_path, '0.6'],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        self.assertEqual(holder.stdout.readline().strip(), 'LOCKED')
        inode_before = os.stat(self.lock_path).st_ino

        t0 = time.monotonic()
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'window_id': 'w_other', 'x': 5, 'y': 5}}},
        ]
        resps = run_guard_session(reqs, self.base_env)
        elapsed = time.monotonic() - t0
        holder.communicate(timeout=5)
        self.assertEqual(holder.returncode, 0)
        self.assertFalse(resps[2]['result']['isError'])
        self.assertGreaterEqual(elapsed, 0.45, f'Expected desktop-cua to wait for his-remote-ops lock, elapsed={elapsed:.3f}s')
        # Invariant: lock file not unlinked (same inode) and holder metadata at offset 16 cleanly overwritten
        self.assertEqual(os.stat(self.lock_path).st_ino, inode_before)
        meta = guard._read_lock_holder_meta(self.lock_path)
        self.assertEqual(meta['owner'], guard.SERVER_NAME)

        # Timeout test when his-remote-ops holds lock longer than timeout
        holder2 = subprocess.Popen(
            [sys.executable, '-I', '-c', holder_code, TODESK_SCRIPTS_DIR, self.lock_path, '1.2'],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        self.assertEqual(holder2.stdout.readline().strip(), 'LOCKED')
        try:
            env_short = dict(self.base_env, HIS_DESKTOP_OPS_LOCK_TIMEOUT_SEC='0.2')
            resps_to = run_guard_session(reqs, env_short)
            self.assertTrue(resps_to[2]['result']['isError'])
            self.assertIn('DESKTOP_OPS_LOCK_TIMEOUT', resps_to[2]['result']['content'][0]['text'])
        finally:
            holder2.communicate(timeout=5)

    def test_08_audit_log_zero_phi_zero_secret_zero_screenshot(self):
        secret_text = 'SUPER_SECRET_PASSWORD_999'
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'get_window_state', 'arguments': {'window_id': 'w_other'}}},
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'window_id': 'w_other', 'text': secret_text, 'delivery_mode': 'background'}}},
            {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'window_id': 'w_term_paired', 'text': secret_text}}},
        ]
        run_guard_session(reqs, self.base_env)
        self.assertTrue(os.path.isfile(self.audit_path))
        if os.name != 'nt':
            mode = stat.S_IMODE(os.stat(self.audit_path).st_mode)
            self.assertEqual(mode, 0o600)
        with open(self.audit_path, 'r', encoding='utf-8') as f:
            raw_audit = f.read()
        for sensitive in (
            secret_text,
            '患者张三',
            '88481234',
            '塔城医院HIS',
            'BASE64_FAKE_SCREENSHOT',
        ):
            self.assertNotIn(sensitive, raw_audit, f'Audit log leaked sensitive token: {sensitive}')
        lines = [json.loads(ln) for ln in raw_audit.splitlines() if ln.strip()]
        self.assertGreaterEqual(len(lines), 4)
        blocked_rec = next(r for r in lines if r['decision'] == 'denied_todesk_terminal')
        self.assertEqual(blocked_rec['reason'], 'todesk_remote_terminal_guard')
        self.assertEqual(len(blocked_rec['target']['title_sha256_8']), 8)

    def test_09_todesk_lock_reentrancy_and_ppid_inheritance_guard(self):
        # Same-process reentrancy must not deadlock
        with todesk_exec.desktop_ops_lock(owner='his-remote-ops', lock_path=self.lock_path, timeout_sec=0.5):
            with todesk_exec.desktop_ops_lock(owner='his-remote-ops', lock_path=self.lock_path, timeout_sec=0.5):
                pass

        # Child process with WRONG HIS_DESKTOP_OPS_LOCK_HELD must NOT bypass OS lock
        child_code = textwrap.dedent('''
            import sys
            sys.path.insert(0, sys.argv[1])
            import todesk_exec
            try:
                with todesk_exec.desktop_ops_lock(owner='child', lock_path=sys.argv[2], timeout_sec=0.15):
                    print('ACQUIRED')
            except todesk_exec.DesktopOpsLockTimeoutError:
                print('TIMED_OUT')
        ''')
        with todesk_exec.desktop_ops_lock(owner='parent', lock_path=self.lock_path, timeout_sec=1.0):
            # Forged PID (999999 != os.getppid()) must block & time out
            bad_env = dict(os.environ, HIS_DESKTOP_OPS_LOCK_HELD='999999')
            r_bad = subprocess.run(
                [sys.executable, '-I', '-c', child_code, TODESK_SCRIPTS_DIR, self.lock_path],
                env=bad_env, capture_output=True, text=True, timeout=5,
            )
            self.assertEqual(r_bad.stdout.strip(), 'TIMED_OUT')

            # Genuine parent PID must inherit cleanly without self-deadlock
            good_env = dict(os.environ, HIS_DESKTOP_OPS_LOCK_HELD=str(os.getpid()))
            r_good = subprocess.run(
                [sys.executable, '-I', '-c', child_code, TODESK_SCRIPTS_DIR, self.lock_path],
                env=good_env, capture_output=True, text=True, timeout=5,
            )
            self.assertEqual(r_good.stdout.strip(), 'ACQUIRED')

    def test_10_register_mcp_selftest_and_idempotency(self):
        self.assertEqual(register_mcp.run_selftest(), 0)

    def test_11_whitespace_tool_name_bypass_blocked(self):
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': ' type_text ', 'arguments': {'window_id': 'w_term_paired', 'text': 'whoami'}}},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': ' run_steps ', 'arguments': {'steps': [{'tool': 'run_script', 'arguments': {'script': 'pwn()'}}]}}},
            {
                'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                'params': {
                    'name': 'run_steps',
                    'arguments': {
                        'steps': [
                            {'tool': ' run_steps ', 'arguments': {'steps': [{'tool': 'run_script', 'arguments': {'script': 'pwn()'}}]}},
                        ],
                    },
                },
            },
        ]
        resps = run_guard_session(reqs, self.base_env)
        for idx in (1, 2, 3):
            self.assertTrue(resps[idx]['result']['isError'], f'Expected whitespace tool name at idx {idx} to be rejected')
            self.assertIn('INVALID_TOOL_NAME', resps[idx]['result']['content'][0]['text'])
        forwarded = [c['name'] for c in self._read_mock_calls() if c['event'] == 'tools/call']
        self.assertEqual(forwarded, [])

    def test_12_nested_run_steps_bidirectional_todesk_focus_guard(self):
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            # Direction A: outer touches ToDesk -> nested implicit type_text MUST be blocked
            {
                'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call',
                'params': {
                    'name': 'run_steps',
                    'arguments': {
                        'steps': [
                            {'tool': 'click', 'arguments': {'window_id': 'w_main', 'x': 10, 'y': 10}},
                            {'tool': 'run_steps', 'arguments': {'steps': [{'tool': 'type_text', 'arguments': {'text': 'rm -rf /'}}]}},
                        ],
                    },
                },
            },
            # Direction B: nested touches ToDesk -> outer subsequent implicit type_text MUST be blocked
            {
                'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                'params': {
                    'name': 'run_steps',
                    'arguments': {
                        'steps': [
                            {'tool': 'run_steps', 'arguments': {'steps': [{'tool': 'click', 'arguments': {'window_id': 'w_main', 'x': 10, 'y': 10}}]}},
                            {'tool': 'type_text', 'arguments': {'text': 'rm -rf /'}},
                        ],
                    },
                },
            },
        ]
        resps = run_guard_session(reqs, self.base_env)
        for idx in (2, 3):
            self.assertTrue(resps[idx]['result']['isError'], f'Expected nested cross-step bypass at idx {idx} to be blocked')
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[idx]['result']['content'][0]['text'])
        forwarded_non_refresh = [c['name'] for c in self._read_mock_calls() if c['event'] == 'tools/call' and c['name'] != 'list_windows']
        self.assertEqual(forwarded_non_refresh, [])

    def test_13_spoofed_caller_app_name_or_title_blocked(self):
        env = dict(self.base_env, MOCK_FOCUSED_WINDOW='w_term_paired')
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            # Cold cache spoof: real window_id is ToDesk terminal, caller lies app_name=Notes
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'window_id': 'w_term_paired', 'app_name': 'Notes', 'title': 'Safe', 'text': 'whoami'}}},
            # Foreground spoof: no window_id, caller lies app_name=Notes while w_term_paired is focused
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'app_name': 'Notes', 'text': 'whoami'}}},
        ]
        resps = run_guard_session(reqs, env)
        for idx in (1, 2):
            self.assertTrue(resps[idx]['result']['isError'], f'Expected spoofed caller metadata at idx {idx} to be blocked')
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[idx]['result']['content'][0]['text'])
        forwarded_non_refresh = [c['name'] for c in self._read_mock_calls() if c['event'] == 'tools/call' and c['name'] != 'list_windows']
        self.assertEqual(forwarded_non_refresh, [])

    def test_14_unindexed_element_token_background_fail_closed_and_id_key(self):
        # Foreground is Notes (w_other), background has w_term_paired open
        env = dict(self.base_env, MOCK_FOCUSED_WINDOW='w_other', MOCK_STATE_USE_ID_KEY='1')
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            # Unindexed element_token MUST NOT fall back to focused Notes window; must Fail-Closed
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'element_token': 'tok_w_term_paired_unindexed', 'delivery_mode': 'background'}}},
            # Verify get_window_state returning `id` instead of `window_id` still indexes token & blocks
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'get_window_state', 'arguments': {'window_id': 'w_term_paired'}}},
            {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'element_token': 'tok_w_term_paired_1', 'delivery_mode': 'background'}}},
        ]
        resps = run_guard_session(reqs, env)
        self.assertTrue(resps[2]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[2]['result']['content'][0]['text'])
        self.assertFalse(resps[3]['result']['isError'])
        self.assertTrue(resps[4]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[4]['result']['content'][0]['text'])

    def test_15_missing_focused_flag_and_live_todesk_title_change_fail_closed(self):
        # A. No window has focused=true AND z_index is None (focused_window() returns None) -> bare click MUST Fail-Closed
        env_no_focus_no_z = dict(self.base_env, MOCK_FOCUSED_WINDOW='none', MOCK_NO_ZINDEX='1')
        reqs_a = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'x': 100, 'y': 200}}},
        ]
        resps_a = run_guard_session(reqs_a, env_no_focus_no_z)
        self.assertTrue(resps_a[2]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps_a[2]['result']['content'][0]['text'])

        # A2. No focused=true, max z_index is w_term_paired -> bare click MUST Fail-Closed via z_index
        env_no_focus_z = dict(self.base_env, MOCK_FOCUSED_WINDOW='none', MOCK_ZINDEX_TOP='w_term_paired')
        resps_a2 = run_guard_session(reqs_a, env_no_focus_z)
        self.assertTrue(resps_a2[2]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps_a2[2]['result']['content'][0]['text'])

        # B. Cached ToDesk outer window title mutates to terminal -> immediate refresh catches & blocks
        title_file = os.path.join(self.tmp, 'w_main_title.txt')
        with open(title_file, 'w', encoding='utf-8') as f:
            f.write('Windows PowerShell 远程终端')
        env_mut = dict(self.base_env, MOCK_W_MAIN_TITLE_FILE=title_file)
        reqs_b = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'window_id': 'w_main', 'text': 'whoami'}}},
        ]
        resps_b = run_guard_session(reqs_b, env_mut)
        self.assertTrue(resps_b[1]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps_b[1]['result']['content'][0]['text'])

    def test_16_same_process_multithread_lock_isolation_both_modules(self):
        import threading

        for label, lock_fn, timeout_exc in (
            ('cua_mcp_guard', guard.desktop_ops_lock, guard.DesktopOpsLockTimeoutError),
            ('todesk_exec', todesk_exec.desktop_ops_lock, todesk_exec.DesktopOpsLockTimeoutError),
        ):
            lock_file = os.path.join(self.tmp, f'mt_{label}.lock')
            events = []
            t1_acquired = threading.Event()

            def worker_1():
                with lock_fn(owner=f'{label}-t1', lock_path=lock_file, timeout_sec=2.0):
                    events.append('t1_enter')
                    t1_acquired.set()
                    time.sleep(0.35)
                    events.append('t1_exit')

            def worker_2():
                t1_acquired.wait(timeout=2.0)
                with lock_fn(owner=f'{label}-t2', lock_path=lock_file, timeout_sec=2.0):
                    events.append('t2_enter')
                    events.append('t2_exit')

            th1 = threading.Thread(target=worker_1)
            th2 = threading.Thread(target=worker_2)
            th1.start()
            th2.start()
            th1.join(timeout=5.0)
            th2.join(timeout=5.0)
            self.assertEqual(
                events,
                ['t1_enter', 't1_exit', 't2_enter', 't2_exit'],
                f'{label} allowed cross-thread penetration: {events}',
            )

            # Also assert cross-thread timeout raises DesktopOpsLockTimeoutError
            t3_acquired = threading.Event()
            t4_result = []

            def holder():
                with lock_fn(owner=f'{label}-hold', lock_path=lock_file, timeout_sec=2.0):
                    t3_acquired.set()
                    time.sleep(0.45)

            def short_waiter():
                t3_acquired.wait(timeout=2.0)
                try:
                    with lock_fn(owner=f'{label}-wait', lock_path=lock_file, timeout_sec=0.12):
                        t4_result.append('PENETRATED')
                except timeout_exc:
                    t4_result.append('TIMED_OUT')

            th3 = threading.Thread(target=holder)
            th4 = threading.Thread(target=short_waiter)
            th3.start()
            th4.start()
            th3.join(timeout=5.0)
            th4.join(timeout=5.0)
            self.assertEqual(t4_result, ['TIMED_OUT'], f'{label} cross-thread timeout failed: {t4_result}')

    def test_17_markdown_snapshot_id_tokens_and_token_wid_conflict(self):
        env = dict(self.base_env, MOCK_STATE_MARKDOWN_ONLY='1', MOCK_FOCUSED_WINDOW='w_other')
        reqs_1 = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'get_window_state', 'arguments': {'window_id': 'w_term_paired', 'include_screenshot': False}}},
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'get_window_state', 'arguments': {'window_id': 'w_other', 'include_screenshot': False}}},
        ]
        # Run in a single session so snapshot_ids stay live inside the same guard instance
        proc = subprocess.Popen(
            [sys.executable, '-I', '-X', 'utf8', '-W', 'error::ResourceWarning', os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py')],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=dict(os.environ, **env),
        )
        try:
            def send_recv(msg):
                proc.stdin.write((json.dumps(msg, ensure_ascii=False) + '\n').encode('utf-8'))
                proc.stdin.flush()
                ln = proc.stdout.readline()
                return json.loads(ln.decode('utf-8'))

            for r in reqs_1:
                resp = send_recv(r)
                if r['id'] == 3:
                    term_snap = json.loads(resp['result']['content'][0]['text'])['snapshot_id']
                elif r['id'] == 4:
                    other_snap = json.loads(resp['result']['content'][0]['text'])['snapshot_id']

            # A. `<snapshot_id>:1` from markdown-only get_window_state on ToDesk terminal MUST be blocked
            r_a = send_recv({'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'element_token': f'{term_snap}:1', 'delivery_mode': 'background'}}})
            self.assertTrue(r_a['result']['isError'])
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, r_a['result']['content'][0]['text'])

            # B. Unindexed element_token paired with benign window_id='w_other' MUST Fail-Closed (no wid fallback)
            r_b = send_recv({'jsonrpc': '2.0', 'id': 6, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'element_token': 'sdeadbeef:0', 'window_id': 'w_other', 'delivery_mode': 'background'}}})
            self.assertTrue(r_b['result']['isError'])
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, r_b['result']['content'][0]['text'])

            # C. Valid w_other token paired with conflicting ToDesk terminal window_id MUST Fail-Closed
            r_c = send_recv({'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'element_token': f'{other_snap}:1', 'window_id': 'w_term_paired', 'delivery_mode': 'background'}}})
            self.assertTrue(r_c['result']['isError'])
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, r_c['result']['content'][0]['text'])

            # D. Valid w_other `<snapshot_id>:1` alone MUST succeed
            r_d = send_recv({'jsonrpc': '2.0', 'id': 8, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'element_token': f'{other_snap}:1', 'delivery_mode': 'background'}}})
            self.assertFalse(r_d['result']['isError'])
        finally:
            proc.stdin.close()
            _, stderr_b = proc.communicate(timeout=10)
            self.assertEqual(proc.returncode, 0, stderr_b.decode('utf-8', 'replace'))
            self.assertNotIn('ResourceWarning', stderr_b.decode('utf-8', 'replace'))

    def test_18_z_index_frontmost_target_object_run_steps_shorthand_and_page_block(self):
        env = dict(self.base_env, MOCK_FOCUSED_WINDOW='none', MOCK_ZINDEX_TOP='w_term_paired')
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            # A. Nested `target: {kind: "window", window_id: "w_term_paired"}` -> BLOCKED
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'type_text', 'arguments': {'target': {'kind': 'window', 'window_id': 'w_term_paired'}, 'text': 'whoami'}}},
            # B. Real cua-driver shorthand step `{"type_text": {...}}` targeting ToDesk terminal -> BLOCKED
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'run_steps', 'arguments': {'steps': [{'type_text': {'window_id': 'w_term_paired', 'text': 'whoami'}}]}}},
            # C. Shorthand disallowed tool `{"run_script": {...}}` -> BLOCKED
            {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'run_steps', 'arguments': {'steps': [{'run_script': {'code': '1+1'}}]}}},
            # D. Legacy browser `page` tool -> BLOCKED
            {'jsonrpc': '2.0', 'id': 6, 'method': 'tools/call', 'params': {'name': 'page', 'arguments': {'url': 'https://example.com'}}},
            # E. Pure check-only step + valid shorthand on non-ToDesk w_other -> ALLOWED
            {'jsonrpc': '2.0', 'id': 7, 'method': 'tools/call', 'params': {'name': 'run_steps', 'arguments': {'steps': [{'wait_for': {'text': 'Ready'}}, {'click': {'window_id': 'w_other', 'x': 10, 'y': 10}}]}}},
        ]
        resps = run_guard_session(reqs, env)
        self.assertTrue(resps[2]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[2]['result']['content'][0]['text'])
        self.assertTrue(resps[3]['result']['isError'])
        self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[3]['result']['content'][0]['text'])
        self.assertTrue(resps[4]['result']['isError'])
        self.assertIn('NOT_IN_ALLOWLIST', resps[4]['result']['content'][0]['text'])
        self.assertTrue(resps[5]['result']['isError'])
        self.assertIn('BROWSER_TOOL_BLOCKED', resps[5]['result']['content'][0]['text'])
        self.assertFalse(resps[6]['result']['isError'])

    def test_19_run_steps_name_window_targeting_and_cross_step_focus_blocked(self):
        # Foreground is Notes (w_other, max z_index); background has ToDesk outer GUI + paired/kw terminals
        env = dict(self.base_env, MOCK_FOCUSED_WINDOW='none', MOCK_ZINDEX_TOP='w_other')
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            # A. Cold-cache background ToDesk paired terminal targeted solely by `window` substring -> BLOCKED
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'run_steps', 'arguments': {'steps': [{'type_text': {'window': '塔城医院HIS', 'text': 'whoami'}}]}}},
            # B. Background ToDesk keyword terminal targeted solely by `window` substring -> BLOCKED
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'run_steps', 'arguments': {'steps': [{'type_text': {'window': '远程终端', 'text': 'whoami'}}]}}},
            # C. Cross-step bypass via `app="ToDesk", window="ToDesk企业版"` followed by implicit `type_text` -> BLOCKED
            {
                'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call',
                'params': {
                    'name': 'run_steps',
                    'arguments': {
                        'steps': [
                            {'click': {'app': 'ToDesk', 'window': 'ToDesk企业版', 'name': '远程终端'}},
                            {'type_text': {'text': 'rm -rf /'}},
                        ],
                    },
                },
            },
        ]
        resps = run_guard_session(reqs, env)
        for idx in (1, 2, 3):
            self.assertTrue(resps[idx]['result']['isError'], f'Expected window/app targeting at idx {idx} to be blocked')
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[idx]['result']['content'][0]['text'])
        forwarded_non_refresh = [c['name'] for c in self._read_mock_calls() if c['event'] == 'tools/call' and c['name'] != 'list_windows']
        self.assertEqual(forwarded_non_refresh, [])

    def test_20_desktop_scope_click_fail_closed_when_background_todesk_terminal_open(self):
        # Foreground is Notes (w_other, max z_index), while background w_term_paired is open
        env = dict(self.base_env, MOCK_FOCUSED_WINDOW='none', MOCK_ZINDEX_TOP='w_other')
        reqs = [
            {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
            {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'list_windows', 'arguments': {}}},
            # A. `scope: "desktop"` whole-screen pixel click -> MUST Fail-Closed
            {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'scope': 'desktop', 'x': 900, 'y': 400}}},
            # B. `target: {kind: "desktop", display_id: "primary"}` -> MUST Fail-Closed
            {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'click', 'arguments': {'target': {'kind': 'desktop', 'display_id': 'primary'}, 'x': 900, 'y': 400}}},
            # C. `run_steps` batch with `scope: "desktop"` -> MUST Fail-Closed
            {'jsonrpc': '2.0', 'id': 5, 'method': 'tools/call', 'params': {'name': 'run_steps', 'arguments': {'steps': [{'click': {'scope': 'desktop', 'x': 900, 'y': 400}}]}}},
        ]
        resps = run_guard_session(reqs, env)
        for idx in (2, 3, 4):
            self.assertTrue(resps[idx]['result']['isError'], f'Expected desktop-scope call at idx {idx} to be blocked')
            self.assertIn(guard.TODESK_BLOCK_MESSAGE, resps[idx]['result']['content'][0]['text'])
        forwarded_non_refresh = [c['name'] for c in self._read_mock_calls() if c['event'] == 'tools/call' and c['name'] != 'list_windows']
        self.assertEqual(forwarded_non_refresh, [])


if __name__ == '__main__':
    unittest.main()

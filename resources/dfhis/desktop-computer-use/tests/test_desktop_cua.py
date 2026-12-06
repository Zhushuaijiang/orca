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
        [sys.executable, '-B', '-I', '-X', 'utf8', '-W', 'error::ResourceWarning', os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py')],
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
            [sys.executable, '-B', '-I', '-c', holder_code, TODESK_SCRIPTS_DIR, self.lock_path, '0.6'],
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
            [sys.executable, '-B', '-I', '-c', holder_code, TODESK_SCRIPTS_DIR, self.lock_path, '1.2'],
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
                [sys.executable, '-B', '-I', '-c', child_code, TODESK_SCRIPTS_DIR, self.lock_path],
                env=bad_env, capture_output=True, text=True, timeout=5,
            )
            self.assertEqual(r_bad.stdout.strip(), 'TIMED_OUT')

            # Genuine parent PID must inherit cleanly without self-deadlock
            good_env = dict(os.environ, HIS_DESKTOP_OPS_LOCK_HELD=str(os.getpid()))
            r_good = subprocess.run(
                [sys.executable, '-B', '-I', '-c', child_code, TODESK_SCRIPTS_DIR, self.lock_path],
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
            [sys.executable, '-B', '-I', '-X', 'utf8', '-W', 'error::ResourceWarning', os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py')],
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


class TestDesktopCuaRegistrarExtended(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.home = self.td.name
        self.guard_script = os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py')
        self.todesk_reg_path = os.path.join(TODESK_SCRIPTS_DIR, 'register_mcp.py')
        self.todesk_reg = _load_module('todesk_register_mcp_under_test', self.todesk_reg_path)
        self.todesk_srv_script = os.path.join(TODESK_SCRIPTS_DIR, 'mcp_server.py')

    def tearDown(self):
        self.td.cleanup()

    def _create_all_client_dirs(self):
        for d in ('.gemini', '.claude', '.codex', '.cursor', '.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
            os.makedirs(os.path.join(self.home, d), exist_ok=True)

    def test_01_nine_targets_standalone_schema_qoder_preservation_and_idempotency(self):
        self._create_all_client_dirs()
        qoder_path = os.path.join(self.home, '.qoder', 'settings.json')
        qoder_orig = {
            'model': 'qwen3-coder-plus',
            'enabledPlugins': {'foo': True, 'bar': False},
            'permissions': {'allow': ['Read', 'Glob'], 'deny': ['Bash(rm:*)']},
            'security': {'sandbox': True},
            'providers': {'dashscope': {'baseUrl': 'https://example.invalid'}},
            'hooks': {'PreToolUse': [{'cmd': 'echo ok'}]},
            'mcpServers': {
                'his': {'url': 'http://192.168.1.10:9020/mcp', 'timeout': 30},
                'yunxiao': {'url': 'http://192.168.1.10:9021/mcp'},
            },
        }
        with open(qoder_path, 'w', encoding='utf-8') as f:
            json.dump(qoder_orig, f, indent=2)

        res1 = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, orca_managed=False
        )
        self.assertTrue(res1['ok'], res1)
        self.assertTrue(res1['changedAny'])
        self.assertEqual([t['client'] for t in res1['targets']], list(register_mcp.VALID_TARGETS))

        expected_args = ['-I', '-X', 'utf8', os.path.abspath(self.guard_script)]
        # Verify exact schema on every client
        with open(os.path.join(self.home, '.gemini', 'config', 'mcp_config.json'), encoding='utf-8') as f:
            agy = json.load(f)['mcpServers']['desktop-cua']
        self.assertEqual(agy, {'command': sys.executable, 'args': expected_args, 'timeoutSeconds': 300, 'eager': True})

        with open(os.path.join(self.home, '.gemini', 'settings.json'), encoding='utf-8') as f:
            gem = json.load(f)['mcpServers']['desktop-cua']
        self.assertEqual(gem, {'command': sys.executable, 'args': expected_args})

        with open(os.path.join(self.home, '.claude.json'), encoding='utf-8') as f:
            cl = json.load(f)['mcpServers']['desktop-cua']
        self.assertEqual(cl, {'type': 'stdio', 'command': sys.executable, 'args': expected_args})

        with open(os.path.join(self.home, '.cursor', 'mcp.json'), encoding='utf-8') as f:
            cur = json.load(f)['mcpServers']['desktop-cua']
        self.assertEqual(cur, {'command': sys.executable, 'args': expected_args})

        for rel in (
            os.path.join('.workbuddy', 'mcp.json'),
            os.path.join('.workbuddy-ai', 'mcp.json'),
            os.path.join('.codebuddy', '.mcp.json'),
        ):
            with open(os.path.join(self.home, rel), encoding='utf-8') as f:
                entry = json.load(f)['mcpServers']['desktop-cua']
            self.assertEqual(entry, {'type': 'stdio', 'command': sys.executable, 'args': expected_args, 'env': {}}, rel)

        with open(qoder_path, encoding='utf-8') as f:
            qoder_after = json.load(f)
        for top_key in ('model', 'enabledPlugins', 'permissions', 'security', 'providers', 'hooks'):
            self.assertEqual(qoder_after[top_key], qoder_orig[top_key])
        self.assertEqual(qoder_after['mcpServers']['his'], qoder_orig['mcpServers']['his'])
        self.assertEqual(qoder_after['mcpServers']['yunxiao'], qoder_orig['mcpServers']['yunxiao'])
        self.assertEqual(qoder_after['mcpServers']['desktop-cua'], {'command': sys.executable, 'args': expected_args})

        # Second run is 100% idempotent and creates no additional backups
        backup_dir = os.path.join(self.home, '.cache', 'his-mcp-backups')
        backups_before = sorted(os.listdir(backup_dir))
        res2 = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, orca_managed=False
        )
        self.assertTrue(res2['ok'])
        self.assertFalse(res2['changedAny'])
        self.assertTrue(all(t['status'] == 'already-current' for t in res2['targets']))
        self.assertEqual(sorted(os.listdir(backup_dir)), backups_before)

    def test_02_orca_managed_targets_validation_and_absent_dir_skip(self):
        self._create_all_client_dirs()
        # `--orca-managed` touches ONLY antigravity & gemini
        r_orca = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, orca_managed=True
        )
        self.assertTrue(r_orca['ok'])
        self.assertEqual([t['client'] for t in r_orca['targets']], ['antigravity', 'gemini'])
        for untouched in (
            '.claude.json',
            os.path.join('.codex', 'config.toml'),
            os.path.join('.cursor', 'mcp.json'),
            os.path.join('.workbuddy', 'mcp.json'),
            os.path.join('.workbuddy-ai', 'mcp.json'),
            os.path.join('.codebuddy', '.mcp.json'),
            os.path.join('.qoder', 'settings.json'),
        ):
            self.assertFalse(os.path.exists(os.path.join(self.home, untouched)))

        # `--targets` dedup + whitespace trim
        r_sub = register_mcp.sync_all_targets(
            self.home,
            python_cmd=sys.executable,
            server_script=self.guard_script,
            targets=' workbuddy , qoder , workbuddy ',
        )
        self.assertTrue(r_sub['ok'])
        self.assertEqual([t['client'] for t in r_sub['targets']], ['workbuddy', 'qoder'])
        self.assertTrue(os.path.isfile(os.path.join(self.home, '.workbuddy', 'mcp.json')))
        self.assertTrue(os.path.isfile(os.path.join(self.home, '.qoder', 'settings.json')))
        self.assertFalse(os.path.exists(os.path.join(self.home, '.codebuddy', '.mcp.json')))

        # CLI rejects invalid target and `--orca-managed --targets` conflict with non-zero exit
        reg_script = os.path.join(SCRIPTS_DIR, 'register_mcp.py')
        p_invalid = subprocess.run(
            [sys.executable, '-B', '-I', '-X', 'utf8', reg_script, '--home', self.home, '--targets', 'workbuddy,nope'],
            capture_output=True, text=True, timeout=10,
        )
        self.assertNotEqual(p_invalid.returncode, 0)

        p_conflict = subprocess.run(
            [sys.executable, '-B', '-I', '-X', 'utf8', reg_script, '--home', self.home, '--orca-managed', '--targets', 'qoder'],
            capture_output=True, text=True, timeout=10,
        )
        self.assertNotEqual(p_conflict.returncode, 0)

        # Completely empty home: all 9 skipped-not-installed and ZERO fake directories created
        with tempfile.TemporaryDirectory() as empty_home:
            r_empty = register_mcp.sync_all_targets(
                empty_home, python_cmd=sys.executable, server_script=self.guard_script
            )
            self.assertTrue(r_empty['ok'])
            self.assertFalse(r_empty['changedAny'])
            self.assertTrue(all(t['status'] == 'skipped-not-installed' for t in r_empty['targets']))
            self.assertEqual(os.listdir(empty_home), [])

    def test_03_fail_closed_corrupt_json_non_dict_mcpservers_and_corrupt_toml(self):
        self._create_all_client_dirs()
        bad_json_path = os.path.join(self.home, '.workbuddy', 'mcp.json')
        bad_json_bytes = b'{"mcpServers": {broken json'
        with open(bad_json_path, 'wb') as f:
            f.write(bad_json_bytes)

        non_obj_root = os.path.join(self.home, '.workbuddy-ai', 'mcp.json')
        non_obj_root_bytes = b'[1, 2, 3]\n'
        with open(non_obj_root, 'wb') as f:
            f.write(non_obj_root_bytes)

        bad_mcps_path = os.path.join(self.home, '.qoder', 'settings.json')
        bad_mcps_bytes = b'{"model": "x", "mcpServers": ["not", "a", "dict"]}\n'
        with open(bad_mcps_path, 'wb') as f:
            f.write(bad_mcps_bytes)

        bad_toml_path = os.path.join(self.home, '.codex', 'config.toml')
        bad_toml_bytes = b'model = "unterminated\n[mcp_servers.his]\nargs = ["a"\n'
        with open(bad_toml_path, 'wb') as f:
            f.write(bad_toml_bytes)

        res = register_mcp.sync_all_targets(
            self.home,
            python_cmd=sys.executable,
            server_script=self.guard_script,
            targets='workbuddy,workbuddy-ai,qoder,codex',
        )
        self.assertFalse(res['ok'])
        self.assertFalse(res['changedAny'])
        by_client = {t['client']: t['status'] for t in res['targets']}
        self.assertTrue(by_client['workbuddy'].startswith('error-unparseable'))
        self.assertEqual(by_client['workbuddy-ai'], 'error-root-not-object')
        self.assertEqual(by_client['qoder'], 'error-mcpServers-not-object')
        self.assertTrue(by_client['codex'].startswith('error-unparseable-toml'))

        # Verify every corrupt file remained byte-for-byte untouched and no backup was created
        for p_chk, orig_b in (
            (bad_json_path, bad_json_bytes),
            (non_obj_root, non_obj_root_bytes),
            (bad_mcps_path, bad_mcps_bytes),
            (bad_toml_path, bad_toml_bytes),
        ):
            with open(p_chk, 'rb') as f:
                self.assertEqual(f.read(), orig_b)
        self.assertFalse(os.path.exists(os.path.join(self.home, '.cache', 'his-mcp-backups')))

        # Also test Python < 3.11 scanner path (`tomllib=None`) for unterminated multiline string & unbalanced brackets
        orig_tomllib = register_mcp.tomllib
        try:
            register_mcp.tomllib = None
            for broken_toml in (
                'bio = """unclosed multiline\n',
                'args = ["a", "b"\n',
                'inline = { a = 1\n',
            ):
                with open(bad_toml_path, 'w', encoding='utf-8') as f:
                    f.write(broken_toml)
                r_no_tl = register_mcp.upsert_codex_toml(bad_toml_path, sys.executable, self.guard_script, self.home)
                self.assertTrue(r_no_tl['status'].startswith('error-unparseable-toml'), r_no_tl)
                with open(bad_toml_path, encoding='utf-8') as f:
                    self.assertEqual(f.read(), broken_toml)
        finally:
            register_mcp.tomllib = orig_tomllib

    def test_04_atomic_backup_permissions_and_dual_registrar_zero_collision(self):
        os.makedirs(os.path.join(self.home, '.workbuddy'), exist_ok=True)
        wb_path = os.path.join(self.home, '.workbuddy', 'mcp.json')
        orig_content = json.dumps({'mcpServers': {'his': {'url': 'http://127.0.0.1:9020/mcp'}}}, indent=2) + '\n'
        with open(wb_path, 'w', encoding='utf-8') as f:
            f.write(orig_content)
        if os.name != 'nt':
            os.chmod(wb_path, 0o600)

        # Back-to-back updates from desktop-cua and his-remote-ops in the same second must never collide
        r1 = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, targets='workbuddy'
        )
        r2 = self.todesk_reg.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.todesk_srv_script, targets='workbuddy'
        )
        self.assertTrue(r1['ok'] and r2['ok'])
        bp1 = r1['targets'][0].get('backupPath')
        bp2 = r2['targets'][0].get('backupPath')
        self.assertTrue(bp1 and bp2 and bp1 != bp2)
        self.assertTrue(os.path.isfile(bp1) and os.path.isfile(bp2))
        with open(bp1, encoding='utf-8') as f:
            self.assertEqual(f.read(), orig_content)
        if os.name != 'nt':
            backup_dir = os.path.join(self.home, '.cache', 'his-mcp-backups')
            self.assertEqual(stat.S_IMODE(os.stat(backup_dir).st_mode), 0o700)
            self.assertEqual(stat.S_IMODE(os.stat(bp1).st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(os.stat(bp2).st_mode), 0o600)
            # Preserved target file mode (0600)
            self.assertEqual(stat.S_IMODE(os.stat(wb_path).st_mode), 0o600)

    def test_05_cua_driver_bypass_cleanup_json_and_codex_full_scan_and_no_short_circuit(self):
        self._create_all_client_dirs()
        expected_args = ['-I', '-X', 'utf8', os.path.abspath(self.guard_script)]
        wb_entry = {'type': 'stdio', 'command': sys.executable, 'args': expected_args, 'env': {}}

        # A. JSON already has CURRENT `desktop-cua`, PLUS direct bypasses AND false-positive traps
        wb_path = os.path.join(self.home, '.workbuddy', 'mcp.json')
        wb_data = {
            'mcpServers': {
                'desktop-cua': wb_entry,
                'cua-driver': {'command': '/Users/me/.local/bin/cua-driver', 'args': ['mcp']},
                'CUA_DRIVER': {'command': r'C:\Tools\cua-driver.exe', 'args': ['mcp']},
                'cua': {'command': '/usr/bin/env', 'args': ['cua-driver', 'mcp']},
                # False-positive traps that MUST survive:
                'unrelated-tool': {'command': 'cua-driver', 'args': ['mcp']},
                'his': {'url': 'http://192.168.1.10:9020/mcp'},
            }
        }
        with open(wb_path, 'w', encoding='utf-8') as f:
            json.dump(wb_data, f, indent=2)

        # Also verify key=='cua' pointing to non-cua-driver OR to cua_mcp_guard.py is NEVER deleted
        cb_path = os.path.join(self.home, '.codebuddy', '.mcp.json')
        with open(cb_path, 'w', encoding='utf-8') as f:
            json.dump({
                'mcpServers': {
                    'desktop-cua': wb_entry,
                    'cua': {'command': 'npx', 'args': ['some-other-mcp']},
                    'cua-driver': {'command': sys.executable, 'args': ['-I', '/opt/cua_mcp_guard.py']},
                }
            }, f, indent=2)

        # `--check` MUST NOT short-circuit `already-current`; reports `needs-update` + `wouldRemoveBypass` without touching disk
        with open(wb_path, 'rb') as f:
            wb_before_bytes = f.read()
        r_chk = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, check_only=True, targets='workbuddy,codebuddy'
        )
        self.assertTrue(r_chk['ok'])
        self.assertFalse(r_chk['changedAny'])
        wb_chk = r_chk['targets'][0]
        cb_chk = r_chk['targets'][1]
        self.assertEqual(wb_chk['status'], 'needs-update')
        self.assertEqual(set(wb_chk['wouldRemoveBypass']), {'cua-driver', 'CUA_DRIVER', 'cua'})
        with open(wb_path, 'rb') as f:
            self.assertEqual(f.read(), wb_before_bytes)
        self.assertFalse(os.path.exists(os.path.join(self.home, '.cache', 'his-mcp-backups')))
        # Codebuddy false-positive traps should NOT trigger update
        self.assertEqual(cb_chk['status'], 'already-current')

        # Actual run removes ONLY the 3 real bypasses, preserves traps + desktop-cua
        r_fix = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, targets='workbuddy'
        )
        self.assertTrue(r_fix['ok'] and r_fix['changedAny'])
        self.assertEqual(set(r_fix['targets'][0]['removedBypass']), {'cua-driver', 'CUA_DRIVER', 'cua'})
        self.assertTrue(os.path.isfile(r_fix['targets'][0]['backupPath']))
        with open(wb_path, encoding='utf-8') as f:
            wb_after = json.load(f)['mcpServers']
        self.assertIn('desktop-cua', wb_after)
        self.assertIn('unrelated-tool', wb_after)
        self.assertIn('his', wb_after)
        for removed in ('cua-driver', 'CUA_DRIVER', 'cua'):
            self.assertNotIn(removed, wb_after)

        # B. Codex TOML already has CURRENT `desktop-cua` + duplicate bypass main tables + quoted/bare subtables
        codex_path = os.path.join(self.home, '.codex', 'config.toml')
        current_own = register_mcp.render_codex_section(sys.executable, os.path.abspath(self.guard_script))
        codex_toml = (
            'model = "gpt-5"\n\n'
            f'{current_own}\n'
            '[mcp_servers.cua-driver]\ncommand = "/usr/local/bin/cua-driver"\nargs = ["mcp"]\n\n'
            '[mcp_servers.cua-driver.env]\nFOO = "1"\n\n'
            '[mcp_servers."cua-driver"]\ncommand = "/opt/homebrew/bin/cua-driver"\nargs = ["mcp"]\n\n'
            '[mcp_servers."cua-driver".http_headers]\nX-Test = "1"\n\n'
            "[mcp_servers.'cua-driver'.extra]\nA = 'b'\n\n"
            '[mcp_servers.his]\nurl = "http://192.168.1.10:9020/mcp"\n'
        )
        with open(codex_path, 'w', encoding='utf-8') as f:
            f.write(codex_toml)

        # Check mode sees bypass even though desktop-cua is already current
        c_chk = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, check_only=True, targets='codex'
        )
        self.assertTrue(c_chk['ok'])
        self.assertEqual(c_chk['targets'][0]['status'], 'needs-update')
        self.assertEqual(c_chk['targets'][0]['wouldRemoveBypass'], ['cua-driver'])
        with open(codex_path, encoding='utf-8') as f:
            self.assertEqual(f.read(), codex_toml)

        # Apply cleans all duplicate main tables & all 3 subtable variants while preserving his & desktop-cua
        c_fix = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, targets='codex'
        )
        self.assertTrue(c_fix['ok'] and c_fix['changedAny'], c_fix)
        self.assertEqual(c_fix['targets'][0]['removedBypass'], ['cua-driver'])
        with open(codex_path, encoding='utf-8') as f:
            after_txt = f.read()
        self.assertNotIn('cua-driver', after_txt)
        self.assertNotIn('http_headers', after_txt)
        self.assertNotIn('FOO', after_txt)
        self.assertIn('[mcp_servers.desktop-cua]', after_txt)
        self.assertIn('[mcp_servers.his]', after_txt)

        # Second pass is idempotent
        c_again = register_mcp.sync_all_targets(
            self.home, python_cmd=sys.executable, server_script=self.guard_script, targets='codex'
        )
        self.assertTrue(c_again['ok'] and not c_again['changedAny'])
        self.assertEqual(c_again['targets'][0]['status'], 'already-current')

    def test_06_windows_store_python_stub_filtering(self):
        from unittest import mock

        for mod in (register_mcp, self.todesk_reg):
            self.assertTrue(mod.is_windows_store_python_stub(r'C:\Users\dev\AppData\Local\Microsoft\WindowsApps\python3.exe'))
            self.assertTrue(mod.is_windows_store_python_stub('c:/users/dev/appdata/local/microsoft/windowsapps/python.exe'))
            self.assertFalse(mod.is_windows_store_python_stub(r'C:\Users\dev\AppData\Local\Programs\Python\Python312\python.exe'))

            # 1) Direct stub candidate is rejected without spawning subprocess
            with mock.patch.object(mod.subprocess, 'run') as m_run:
                res = mod._probe_python_candidate(
                    [r'C:\Users\dev\AppData\Local\Microsoft\WindowsApps\python.exe'], is_windows=True
                )
                self.assertIsNone(res)
                m_run.assert_not_called()

            # 2) Bare `python` resolving via PATH to WindowsApps stub is rejected
            with mock.patch.object(mod.subprocess, 'run') as m_run:
                res = mod._probe_python_candidate(
                    ['python'],
                    is_windows=True,
                    which_fn=lambda _: r'C:\Users\dev\AppData\Local\Microsoft\WindowsApps\python.exe',
                )
                self.assertIsNone(res)
                m_run.assert_not_called()

            # 3) Candidate whose sys.executable resolves inside WindowsApps is rejected
            fake_stub_out = subprocess.CompletedProcess(
                ['py', '-3'], 0, stdout=r'C:\Users\dev\AppData\Local\Microsoft\WindowsApps\PythonSoftwareFoundation\python.exe' + '\n', stderr=''
            )
            with mock.patch.object(mod.subprocess, 'run', return_value=fake_stub_out):
                res = mod._probe_python_candidate(['py', '-3'], is_windows=True, which_fn=lambda _: r'C:\Windows\py.exe', isfile_fn=lambda _: True)
                self.assertIsNone(res)

            # 4) Genuine Windows Python passes
            real_py = r'C:\Users\dev\AppData\Local\Programs\Python\Python312\python.exe'
            fake_real_out = subprocess.CompletedProcess(['py', '-3'], 0, stdout=real_py + '\n', stderr='')
            with mock.patch.object(mod.subprocess, 'run', return_value=fake_real_out):
                res = mod._probe_python_candidate(['py', '-3'], is_windows=True, which_fn=lambda _: r'C:\Windows\py.exe', isfile_fn=lambda p: p == real_py)
                self.assertEqual(res, real_py)

    def test_07_windows_python_tiered_discovery_workbuddy_fastpath_and_numeric_sort(self):
        from unittest import mock

        for mod in (register_mcp, self.todesk_reg):
            with tempfile.TemporaryDirectory() as td:
                win_apps = os.path.join(td, 'Local', 'Microsoft', 'WindowsApps')
                real_path_dir = os.path.join(td, 'RealPathPy')
                os.makedirs(win_apps, exist_ok=True)
                os.makedirs(real_path_dir, exist_ok=True)
                stub_exe = os.path.join(win_apps, 'python.exe')
                real_path_exe = os.path.join(real_path_dir, 'python.exe')
                for p in (stub_exe, real_path_exe):
                    with open(p, 'wb') as f:
                        f.write(b'MZ')

                # 1) Tier 1 PATH skips leading WindowsApps stub and picks real Python later on PATH
                fake_env_t1 = {'PATH': f'{win_apps};{real_path_dir}'}
                def probe_t1(cmd):
                    if cmd == [real_path_exe]:
                        return {'path': real_path_exe, 'version': (3, 11, 9)}
                    return None
                picked_t1 = mod.resolve_windows_python_command(home_dir=td, env=fake_env_t1, probe_fn=probe_t1, path_sep=';')
                self.assertEqual(picked_t1, real_path_exe)

                # 2) Tier 2 numeric sort: Python313 > Python312 > Python39 (never lexicographical Python39 > Python312)
                local_app = os.path.join(td, 'LocalApp')
                py39 = os.path.join(local_app, 'Programs', 'Python', 'Python39', 'python.exe')
                py312 = os.path.join(local_app, 'Programs', 'Python', 'Python312', 'python.exe')
                py313 = os.path.join(local_app, 'Programs', 'Python', 'Python313', 'python3.exe')
                for p in (py39, py312, py313):
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    with open(p, 'wb') as f:
                        f.write(b'MZ')

                official_cands = mod._windows_official_python_candidates(env={'LOCALAPPDATA': local_app})
                self.assertEqual([c[0] for c in official_cands[:3]], [py313, py312, py39])

                ver_map_t2 = {py39: (3, 9, 18), py312: (3, 12, 8), py313: (3, 13, 2)}
                picked_t2 = mod.resolve_windows_python_command(
                    home_dir=td,
                    env={'PATH': win_apps, 'LOCALAPPDATA': local_app},
                    probe_fn=lambda cmd: {'path': cmd[0], 'version': ver_map_t2[cmd[0]]} if cmd[0] in ver_map_t2 else None,
                    path_sep=';',
                )
                self.assertEqual(picked_t2, py313)

                # 3) Tier 3 WorkBuddy explicit fast-path + depth-5 BFS (binaries\python\versions\3.13.12\python3.exe & bin\python3.exe)
                home_t3 = os.path.join(td, 'home_t3')
                wb_313 = os.path.join(home_t3, '.workbuddy', 'binaries', 'python', 'versions', '3.13.12', 'python3.exe')
                wb_312_bin = os.path.join(home_t3, '.workbuddy', 'binaries', 'python', 'versions', '3.12.8', 'bin', 'python3.exe')
                wb_venv = os.path.join(home_t3, '.workbuddy', 'venv', 'Scripts', 'python.exe')
                qoder_d5 = os.path.join(home_t3, '.qoder', 'a', 'b', 'c', 'd', 'e', 'python.exe')
                for p in (wb_313, wb_312_bin, wb_venv, qoder_d5):
                    os.makedirs(os.path.dirname(p), exist_ok=True)
                    with open(p, 'wb') as f:
                        f.write(b'MZ')

                emb_cands = [c[0] for c in mod._windows_embedded_python_candidates(home_dir=home_t3, env={'USERPROFILE': home_t3})]
                self.assertIn(wb_313, emb_cands)
                self.assertIn(wb_312_bin, emb_cands)
                self.assertIn(qoder_d5, emb_cands)

                ver_map_t3 = {
                    wb_313: (3, 13, 12),
                    wb_312_bin: (3, 12, 8),
                    wb_venv: (3, 14, 0),  # venv Scripts should rank below standalone runtime even if higher version
                    qoder_d5: (3, 11, 5),
                }
                picked_t3 = mod.resolve_windows_python_command(
                    home_dir=home_t3,
                    env={'PATH': win_apps, 'USERPROFILE': home_t3, 'LOCALAPPDATA': os.path.join(td, 'empty_local')},
                    probe_fn=lambda cmd: {'path': cmd[0], 'version': ver_map_t3[cmd[0]]} if cmd[0] in ver_map_t3 else None,
                    path_sep=';',
                )
                self.assertEqual(picked_t3, wb_313)

                # 4) Explicit --python-cmd rejects WindowsApps stub and writes exact WorkBuddy absolute path to MCP command
                srv = os.path.join(SCRIPTS_DIR, 'cua_mcp_guard.py') if mod is register_mcp else os.path.join(
                    os.path.dirname(os.path.dirname(SCRIPTS_DIR)), 'todesk-remote-terminal', 'scripts', 'mcp_server.py'
                )
                os.makedirs(os.path.join(home_t3, '.workbuddy'), exist_ok=True)
                bad_res = mod.sync_all_targets(
                    home_t3,
                    python_cmd=r'C:\Users\dev\AppData\Local\Microsoft\WindowsApps\python3.exe',
                    server_script=srv,
                    targets='workbuddy',
                )
                self.assertFalse(bad_res['ok'])
                self.assertIn('WindowsApps', bad_res['error'])

                abs_wb_py = r'C:\Users\dev\.workbuddy\binaries\python\versions\3.13.12\python3.exe'
                ok_res = mod.sync_all_targets(home_t3, python_cmd=abs_wb_py, server_script=srv, targets='workbuddy')
                self.assertTrue(ok_res['ok'], ok_res)
                with open(os.path.join(home_t3, '.workbuddy', 'mcp.json'), encoding='utf-8') as f:
                    wb_cfg = json.load(f)
                self.assertEqual(wb_cfg['mcpServers'][mod.SERVER_NAME]['command'], abs_wb_py)


if __name__ == '__main__':
    unittest.main()

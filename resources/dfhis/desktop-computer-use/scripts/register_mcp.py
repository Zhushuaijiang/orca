#!/usr/bin/env python3
"""Idempotent cross-platform MCP registrar for `desktop-cua`.

Invoked automatically by Orca on startup / DFHIS Setup (with `--orca-managed` so Orca's native
host MCP list serves Claude/Codex/OpenCode/Cursor while Antigravity `agy` & Gemini CLI receive
file-based registration), and also usable standalone (without `--orca-managed`) on machines
without Orca.

Targets:
  - Antigravity App / IDE / CLI : `<home>/.gemini/config/mcp_config.json` (with timeoutSeconds & eager)
  - Gemini CLI                  : `<home>/.gemini/settings.json`
  - Claude Code (standalone)    : `<home>/.claude.json`
  - OpenAI Codex (standalone)   : `<home>/.codex/config.toml`
  - Cursor (standalone, if dir) : `<home>/.cursor/mcp.json`
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile

try:
    import tomllib  # Python 3.11+
except ImportError:
    tomllib = None

SERVER_NAME = 'desktop-cua'
ANTIGRAVITY_TIMEOUT_SECONDS = 300
TABLE_HEADER_LINE_RE = re.compile(r'^[ \t]*(\[\[?[^\[\]\r\n]+\]\]?)[ \t]*(?:#[^\r\n]*)?$')
OWN_HEADER_NAMES = {
    f'[mcp_servers.{SERVER_NAME}]',
    f'[mcp_servers."{SERVER_NAME}"]',
    f"[mcp_servers.'{SERVER_NAME}']",
}


def _probe_python_candidate(cmd_list):
    try:
        res = subprocess.run(
            [*cmd_list, '-c', 'import sys; assert sys.version_info >= (3, 7); print(sys.executable)'],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=5,
        )
        if res.returncode == 0:
            exe = res.stdout.strip().splitlines()[-1].strip()
            if exe and os.path.isfile(exe):
                return exe
    except Exception:
        pass
    return None


def resolve_python_command():
    if not getattr(sys, 'frozen', False) and sys.executable and os.path.isfile(sys.executable):
        verified = _probe_python_candidate([sys.executable])
        if verified:
            return verified

    if os.name == 'nt':
        for cand in (['py', '-3'], ['python'], ['python3']):
            verified = _probe_python_candidate(cand)
            if verified:
                return verified
        return sys.executable

    for cand in ('/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3', 'python3', 'python'):
        verified = _probe_python_candidate([cand])
        if verified:
            return verified
    return sys.executable


def resolve_default_server_script(home_dir):
    universal = os.path.join(home_dir, '.agents', 'skills', 'desktop-computer-use', 'scripts', 'cua_mcp_guard.py')
    if os.path.isfile(universal):
        return universal
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cua_mcp_guard.py')


def atomic_write_text(path, content):
    parent = os.path.dirname(path)
    os.makedirs(parent, exist_ok=True)
    mode = None
    if os.path.isfile(path):
        try:
            mode = os.stat(path).st_mode & 0o777
        except OSError:
            mode = None
    tmp = f'{path}.tmp.{os.getpid()}'
    try:
        with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
            f.write(content)
        if mode is not None and os.name != 'nt':
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def upsert_json_mcp(file_path, entry, should_create, check_only=False):
    if not os.path.isfile(file_path):
        if not should_create:
            return {'target': file_path, 'status': 'skipped-not-installed', 'changed': False}
        data = {}
    else:
        try:
            with open(file_path, 'r', encoding='utf-8') as f:
                raw = f.read()
            data = json.loads(raw) if raw.strip() else {}
        except Exception as exc:
            return {'target': file_path, 'status': f'error-unparseable: {exc}', 'changed': False}

    if not isinstance(data, dict):
        return {'target': file_path, 'status': 'error-root-not-object', 'changed': False}

    mcps = data.get('mcpServers')
    if not isinstance(mcps, dict):
        mcps = {}
        data['mcpServers'] = mcps

    if mcps.get(SERVER_NAME) == entry:
        return {'target': file_path, 'status': 'already-current', 'changed': False}

    if check_only:
        return {'target': file_path, 'status': 'needs-update', 'changed': False}

    mcps[SERVER_NAME] = entry
    rendered = json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    atomic_write_text(file_path, rendered)
    return {'target': file_path, 'status': 'updated', 'changed': True}


def toml_quote(val):
    if "'" not in val and all(32 <= ord(c) <= 126 for c in val):
        return f"'{val}'"
    escaped = val.replace('\\', '\\\\').replace('"', '\\"')
    return f'"{escaped}"'


def render_codex_section(python_cmd, script_path):
    args_str = ', '.join([toml_quote('-I'), toml_quote('-X'), toml_quote('utf8'), toml_quote(script_path)])
    return f'[mcp_servers.{SERVER_NAME}]\ncommand = {toml_quote(python_cmd)}\nargs = [{args_str}]\n'


def _scan_toml_top_level_headers(lines):
    """Return `(line_idx, normalized_header_token)` for top-level `[...]` / `[[...]]` lines outside arrays/multiline strings."""
    headers = []
    bracket_depth = 0
    in_ml_basic = False
    in_ml_literal = False

    for idx, raw_line in enumerate(lines):
        line = raw_line.rstrip('\r\n')
        if bracket_depth == 0 and not in_ml_basic and not in_ml_literal:
            m = TABLE_HEADER_LINE_RE.match(line)
            if m:
                headers.append((idx, m.group(1).strip()))
                continue

        i, n = 0, len(line)
        while i < n:
            if in_ml_basic:
                if line[i:i + 3] == '"""':
                    in_ml_basic = False
                    i += 3
                elif line[i] == '\\':
                    i += 2
                else:
                    i += 1
            elif in_ml_literal:
                if line[i:i + 3] == "'''":
                    in_ml_literal = False
                    i += 3
                else:
                    i += 1
            else:
                if line[i] == '#':
                    break
                if line[i:i + 3] == '"""':
                    in_ml_basic = True
                    i += 3
                elif line[i:i + 3] == "'''":
                    in_ml_literal = True
                    i += 3
                elif line[i] == '"':
                    i += 1
                    while i < n and line[i] != '"':
                        i += 2 if line[i] == '\\' else 1
                    i += 1
                elif line[i] == "'":
                    i += 1
                    while i < n and line[i] != "'":
                        i += 1
                    i += 1
                elif line[i] == '[':
                    bracket_depth += 1
                    i += 1
                elif line[i] == ']' and bracket_depth > 0:
                    bracket_depth -= 1
                    i += 1
                else:
                    i += 1
    return headers


def upsert_codex_toml(toml_path, python_cmd, script_path, check_only=False):
    codex_dir = os.path.dirname(toml_path)
    if not os.path.isfile(toml_path) and not os.path.isdir(codex_dir):
        return {'target': toml_path, 'status': 'skipped-not-installed', 'changed': False}

    existing = ''
    if os.path.isfile(toml_path):
        with open(toml_path, 'r', encoding='utf-8') as f:
            existing = f.read()

    desired_block = render_codex_section(python_cmd, script_path)
    lines = existing.splitlines(keepends=True)
    headers = _scan_toml_top_level_headers(lines)

    own_pos = None
    for h_i, (line_idx, hdr) in enumerate(headers):
        if hdr in OWN_HEADER_NAMES:
            own_pos = (h_i, line_idx)
            break

    if own_pos is not None:
        h_i, start_line = own_pos
        end_line = headers[h_i + 1][0] if (h_i + 1) < len(headers) else len(lines)
        current_slice = ''.join(lines[start_line:end_line])
        if current_slice.strip() == desired_block.strip():
            return {'target': toml_path, 'status': 'already-current', 'changed': False}
        if check_only:
            return {'target': toml_path, 'status': 'needs-update', 'changed': False}
        replacement = desired_block + ('\n' if end_line < len(lines) else '')
        updated = ''.join(lines[:start_line]) + replacement + ''.join(lines[end_line:])
    else:
        if check_only:
            return {'target': toml_path, 'status': 'needs-update', 'changed': False}
        sep = '' if (not existing or existing.endswith('\n\n')) else ('\n' if existing.endswith('\n') else '\n\n')
        updated = existing + sep + desired_block

    if tomllib is not None:
        try:
            tomllib.loads(updated)
        except Exception as exc:
            return {'target': toml_path, 'status': f'error-toml-validation: {exc}', 'changed': False}

    atomic_write_text(toml_path, updated)
    return {'target': toml_path, 'status': 'updated', 'changed': True}


def sync_all_targets(home_dir, python_cmd=None, server_script=None, check_only=False, orca_managed=False):
    py_cmd = python_cmd or resolve_python_command()
    srv_script = os.path.abspath(server_script or resolve_default_server_script(home_dir))
    if not os.path.isfile(srv_script):
        return {
            'ok': False,
            'error': f'MCP server script not found: {srv_script}',
            'pythonCommand': py_cmd,
            'serverScript': srv_script,
            'targets': [],
        }

    common_args = ['-I', '-X', 'utf8', srv_script]
    # Empirically verified against `agy mcp list` (rc=0, enabled)
    agy_entry = {
        'command': py_cmd,
        'args': common_args,
        'timeoutSeconds': ANTIGRAVITY_TIMEOUT_SECONDS,
        'eager': True,
    }
    gemini_entry = {'command': py_cmd, 'args': common_args}
    claude_entry = {'type': 'stdio', 'command': py_cmd, 'args': common_args}
    cursor_entry = {'command': py_cmd, 'args': common_args}

    gemini_root = os.path.join(home_dir, '.gemini')
    has_gemini_family = os.path.isdir(gemini_root)
    agy_mcp_config_path = os.path.join(gemini_root, 'config', 'mcp_config.json')
    gemini_settings_path = os.path.join(gemini_root, 'settings.json')

    results = [
        upsert_json_mcp(agy_mcp_config_path, agy_entry, should_create=has_gemini_family, check_only=check_only),
        upsert_json_mcp(gemini_settings_path, gemini_entry, should_create=has_gemini_family, check_only=check_only),
    ]

    if not orca_managed:
        claude_path = os.path.join(home_dir, '.claude.json')
        claude_installed = os.path.isfile(claude_path) or os.path.isdir(os.path.join(home_dir, '.claude'))
        codex_path = os.path.join(home_dir, '.codex', 'config.toml')
        cursor_path = os.path.join(home_dir, '.cursor', 'mcp.json')
        cursor_installed = os.path.isfile(cursor_path) or os.path.isdir(os.path.join(home_dir, '.cursor'))

        results.append(upsert_json_mcp(claude_path, claude_entry, should_create=claude_installed, check_only=check_only))
        results.append(upsert_codex_toml(codex_path, py_cmd, srv_script, check_only=check_only))
        results.append(upsert_json_mcp(cursor_path, cursor_entry, should_create=cursor_installed, check_only=check_only))

    ok = not any(r['status'].startswith('error') for r in results)
    return {
        'ok': ok,
        'serverName': SERVER_NAME,
        'pythonCommand': py_cmd,
        'serverScript': srv_script,
        'orcaManaged': bool(orca_managed),
        'changedAny': any(r['changed'] for r in results),
        'targets': results,
    }


def run_selftest():
    script_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cua_mcp_guard.py')

    # 1. Standalone mode (all 5 targets including Cursor) + idempotency
    with tempfile.TemporaryDirectory() as td:
        os.makedirs(os.path.join(td, '.gemini'), exist_ok=True)
        os.makedirs(os.path.join(td, '.claude'), exist_ok=True)
        os.makedirs(os.path.join(td, '.codex'), exist_ok=True)
        os.makedirs(os.path.join(td, '.cursor'), exist_ok=True)
        with open(os.path.join(td, '.gemini', 'settings.json'), 'w', encoding='utf-8') as f:
            json.dump({'mcpServers': {'existing': {'command': 'echo'}}}, f)
        tricky_toml = (
            'model = "gpt-5"\n\n'
            '[mcp_servers.his]\nurl = "http://127.0.0.1:9020/mcp"\n\n'
            f'[mcp_servers.{SERVER_NAME}]\ncommand = "old_python"\nargs = [\n  "old.py"\n]\n\n'
            '[[notify]] # inline comment on array-of-tables\ncommand = ["say", "done"]\n\n'
            '[projects."/tmp/demo"] # trusted project\ntrust_level = "trusted"\n'
        )
        with open(os.path.join(td, '.codex', 'config.toml'), 'w', encoding='utf-8') as f:
            f.write(tricky_toml)

        r1 = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, orca_managed=False)
        assert r1['ok'] and r1['changedAny'] is True, f'First standalone sync failed: {r1}'

        r2 = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, orca_managed=False)
        assert r2['ok'] and r2['changedAny'] is False, f'Second standalone sync was not idempotent: {r2}'

        with open(os.path.join(td, '.gemini', 'config', 'mcp_config.json'), encoding='utf-8') as f:
            agy_cfg = json.load(f)
        assert SERVER_NAME in agy_cfg['mcpServers']
        assert agy_cfg['mcpServers'][SERVER_NAME]['args'][:3] == ['-I', '-X', 'utf8']
        assert agy_cfg['mcpServers'][SERVER_NAME]['timeoutSeconds'] == ANTIGRAVITY_TIMEOUT_SECONDS
        assert agy_cfg['mcpServers'][SERVER_NAME]['eager'] is True

        with open(os.path.join(td, '.cursor', 'mcp.json'), encoding='utf-8') as f:
            cursor_cfg = json.load(f)
        assert SERVER_NAME in cursor_cfg['mcpServers']

        with open(os.path.join(td, '.codex', 'config.toml'), encoding='utf-8') as f:
            codex_txt = f.read()
        assert '[[notify]]' in codex_txt and '[projects."/tmp/demo"]' in codex_txt
        assert 'old_python' not in codex_txt

    # 2. Standalone mode skips Cursor when ~/.cursor is absent
    with tempfile.TemporaryDirectory() as td:
        os.makedirs(os.path.join(td, '.gemini'), exist_ok=True)
        r_no_cursor = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, orca_managed=False)
        assert r_no_cursor['ok']
        assert not os.path.exists(os.path.join(td, '.cursor', 'mcp.json'))

    # 3. `--orca-managed` writes ONLY Antigravity & Gemini CLI, NEVER Claude/Codex/Cursor
    with tempfile.TemporaryDirectory() as td:
        os.makedirs(os.path.join(td, '.gemini'), exist_ok=True)
        os.makedirs(os.path.join(td, '.claude'), exist_ok=True)
        os.makedirs(os.path.join(td, '.codex'), exist_ok=True)
        os.makedirs(os.path.join(td, '.cursor'), exist_ok=True)
        r_orca = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, orca_managed=True)
        assert r_orca['ok'] and r_orca['changedAny'] is True
        assert os.path.isfile(os.path.join(td, '.gemini', 'config', 'mcp_config.json'))
        assert os.path.isfile(os.path.join(td, '.gemini', 'settings.json'))
        assert not os.path.exists(os.path.join(td, '.claude.json'))
        assert not os.path.exists(os.path.join(td, '.codex', 'config.toml'))
        assert not os.path.exists(os.path.join(td, '.cursor', 'mcp.json'))

    print('DESKTOP_CUA_REGISTER_MCP_SELFTEST_OK')
    return 0


def main():
    p = argparse.ArgumentParser(description='Idempotently register `desktop-cua` stdio MCP server')
    p.add_argument('--home', default=os.path.expanduser('~'), help='Target user home directory')
    p.add_argument('--python-cmd', help='Override Python executable path')
    p.add_argument('--server-script', help='Override cua_mcp_guard.py path')
    p.add_argument('--orca-managed', action='store_true', help='Only write file-based configs not already delivered by Orca host MCP list (Antigravity/Gemini)')
    p.add_argument('--check', action='store_true', help='Check registration status without writing files')
    p.add_argument('--json', action='store_true', help='Output JSON result')
    p.add_argument('--selftest', action='store_true', help='Run offline self-test in temp dir')
    args = p.parse_args()

    if args.selftest:
        sys.exit(run_selftest())

    res = sync_all_targets(
        home_dir=os.path.abspath(os.path.expanduser(args.home)),
        python_cmd=args.python_cmd,
        server_script=args.server_script,
        check_only=args.check,
        orca_managed=args.orca_managed,
    )
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        for t in res.get('targets', []):
            print(f"{t['status']:22s} {t['target']}")
    sys.exit(0 if res.get('ok') else 1)


if __name__ == '__main__':
    main()

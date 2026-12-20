#!/usr/bin/env python3
"""Idempotent cross-platform MCP registrar for `his-plugin-dev` (Node 18+ stdio MCP).

Supported targets (9):
  - antigravity  : `<home>/.gemini/config/mcp_config.json` (with timeoutSeconds & eager)
  - gemini       : `<home>/.gemini/settings.json`
  - claude       : `<home>/.claude.json`
  - codex        : `<home>/.codex/config.toml`
  - cursor       : `<home>/.cursor/mcp.json`
  - workbuddy    : `<home>/.workbuddy/mcp.json`
  - workbuddy-ai : `<home>/.workbuddy-ai/mcp.json`
  - codebuddy    : `<home>/.codebuddy/.mcp.json`
  - qoder        : `<home>/.qoder/settings.json`
"""
import argparse
from collections import deque
from datetime import datetime, timezone
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

try:
    import tomllib  # Python 3.11+
except ImportError:
    tomllib = None

SERVER_NAME = 'his-plugin-dev'
ANTIGRAVITY_TIMEOUT_SECONDS = 300
MIN_NODE_MAJOR = 18
VALID_TARGETS = (
    'antigravity',
    'gemini',
    'claude',
    'codex',
    'cursor',
    'workbuddy',
    'workbuddy-ai',
    'codebuddy',
    'qoder',
)
ORCA_MANAGED_TARGETS = ('antigravity', 'gemini')
BACKUP_DIR_REL = os.path.join('.cache', 'his-mcp-backups')
_BACKUP_SEQ = 0

EMBEDDED_NODE_MAX_DEPTH = 5
EMBEDDED_NODE_PRUNE_DIRS = frozenset({
    'node_modules',
    '.git',
    'site-packages',
    'include',
    'doc',
    'cache',
    'caches',
    'logs',
    'tmp',
    'temp',
    'worktrees',
    'sessions',
    'blobs',
    'backups',
    'skills',
    '__pycache__',
})
_NODE_PROBE_SNIPPET = (
    'const v = process.versions.node.split(".").map(Number);'
    'if (!v[0] || v[0] < 18) process.exit(2);'
    'console.log(process.versions.node + "|" + process.execPath);'
)


def is_windows_store_stub(path):
    """Return True if path points inside WindowsApps (0-byte Microsoft Store alias stub)."""
    if not path:
        return False
    norm = str(path).replace('/', '\\').lower()
    return '\\microsoft\\windowsapps\\' in norm


def _parse_node_probe_output(stdout):
    lines = [ln.strip() for ln in (stdout or '').splitlines() if ln.strip()]
    if not lines:
        return None, ''
    last = lines[-1]
    if '|' in last:
        ver_str, exe = last.split('|', 1)
        m = re.match(r'^v?(\d+)\.(\d+)\.(\d+)', ver_str.strip())
        if m:
            return (int(m.group(1)), int(m.group(2)), int(m.group(3))), exe.strip()
    return None, ''


def _probe_node_candidate_info(node_bin, is_windows=None, which_fn=None, isfile_fn=None):
    if not node_bin:
        return None
    nt_mode = (os.name == 'nt') if is_windows is None else bool(is_windows)
    which = shutil.which if which_fn is None else which_fn
    isfile = os.path.isfile if isfile_fn is None else isfile_fn

    raw = str(node_bin).strip()
    if nt_mode:
        if is_windows_store_stub(raw):
            return None
        if not os.path.isabs(raw) and '\\' not in raw and '/' not in raw:
            resolved = which(raw)
            if resolved and is_windows_store_stub(resolved):
                return None

    try:
        res = subprocess.run(
            [raw, '-e', _NODE_PROBE_SNIPPET],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=5,
        )
        if res.returncode == 0:
            ver, exe = _parse_node_probe_output(res.stdout)
            if ver and ver[0] >= MIN_NODE_MAJOR and exe:
                if nt_mode and is_windows_store_stub(exe):
                    return None
                if isfile(exe):
                    return {'path': exe, 'version': ver}
    except Exception:
        pass
    return None


def _bounded_bfs_node_exes(root_dir, exe_names, max_depth=EMBEDDED_NODE_MAX_DEPTH, max_results=24):
    found = []
    seen_files = set()
    visited_dirs = set()
    if not root_dir or not os.path.isdir(root_dir):
        return found

    queue = deque([(root_dir, 0)])
    while queue and len(found) < max_results:
        cur_dir, depth = queue.popleft()
        try:
            real_cur = os.path.normcase(os.path.realpath(cur_dir))
        except OSError:
            real_cur = os.path.normcase(cur_dir)
        if real_cur in visited_dirs:
            continue
        visited_dirs.add(real_cur)

        try:
            names = sorted(os.listdir(cur_dir))
        except OSError:
            continue

        for name in names:
            low = name.lower()
            full = os.path.join(cur_dir, name)
            if low in exe_names:
                if os.path.isfile(full) and not is_windows_store_stub(full):
                    key = full.replace('/', '\\').lower()
                    if key not in seen_files:
                        seen_files.add(key)
                        found.append(full)
                        if len(found) >= max_results:
                            break
            elif depth < max_depth and low not in EMBEDDED_NODE_PRUNE_DIRS:
                if os.path.isdir(full) and not os.path.islink(full):
                    queue.append((full, depth + 1))
    return found


def _windows_node_candidates(home_dir=None, env=None, isfile_fn=None, path_sep=None):
    env_map = os.environ if env is None else env
    isfile = os.path.isfile if isfile_fn is None else isfile_fn
    user_home = home_dir or env_map.get('USERPROFILE') or os.path.expanduser('~')
    local_app = env_map.get('LOCALAPPDATA') or ''
    app_data = env_map.get('APPDATA') or ''
    prog_files = env_map.get('ProgramFiles') or ''
    prog_files_x86 = env_map.get('ProgramFiles(x86)') or ''

    tier1 = []
    seen = set()

    def _add(bucket, cand):
        if not cand or is_windows_store_stub(cand):
            return
        key = cand.replace('/', '\\').lower()
        if key in seen:
            return
        if isfile(cand):
            seen.add(key)
            bucket.append(cand)

    raw_path = env_map.get('PATH') or env_map.get('Path') or ''
    sep = ';' if (path_sep is None and (os.name == 'nt' or (';' in raw_path and os.pathsep != ';'))) else (path_sep or os.pathsep)
    for entry in raw_path.split(sep):
        d = entry.strip().strip('"')
        if not d:
            continue
        _add(tier1, os.path.join(d, 'node.exe'))

    tier2 = []
    for cand in (
        os.path.join(prog_files, 'nodejs', 'node.exe') if prog_files else '',
        os.path.join(prog_files_x86, 'nodejs', 'node.exe') if prog_files_x86 else '',
        os.path.join(local_app, 'Programs', 'nodejs', 'node.exe') if local_app else '',
        os.path.join(user_home, '.volta', 'bin', 'node.exe'),
        os.path.join(local_app, 'Volta', 'bin', 'node.exe') if local_app else '',
        'C:\\nodejs\\node.exe',
    ):
        _add(tier2, cand)

    # nvm-windows / fnm directories
    for nvm_root in (
        env_map.get('NVM_HOME') or '',
        os.path.join(app_data, 'nvm') if app_data else '',
        os.path.join(user_home, '.nvm'),
    ):
        if nvm_root and os.path.isdir(nvm_root):
            try:
                for entry in sorted(os.listdir(nvm_root), reverse=True):
                    _add(tier2, os.path.join(nvm_root, entry, 'node.exe'))
            except OSError:
                pass

    tier3 = []
    for dotdir in ('.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
        versions_root = os.path.join(user_home, dotdir, 'binaries', 'node', 'versions')
        if os.path.isdir(versions_root):
            try:
                for ver_name in sorted(os.listdir(versions_root), reverse=True):
                    vdir = os.path.join(versions_root, ver_name)
                    _add(tier3, os.path.join(vdir, 'node.exe'))
                    _add(tier3, os.path.join(vdir, 'bin', 'node.exe'))
            except OSError:
                pass
        ide_root = os.path.join(user_home, dotdir)
        for cand in _bounded_bfs_node_exes(ide_root, frozenset({'node.exe'}), max_depth=EMBEDDED_NODE_MAX_DEPTH):
            _add(tier3, cand)

    return [(1, tier1), (2, tier2), (3, tier3)]


def _posix_node_candidates(home_dir=None, env=None):
    env_map = os.environ if env is None else env
    user_home = home_dir or env_map.get('HOME') or os.path.expanduser('~')
    cands = []
    seen = set()

    def _add(p):
        if not p:
            return
        if p in seen:
            return
        seen.add(p)
        cands.append(p)

    # Tier 1: PATH + standard system paths
    raw_path = env_map.get('PATH') or ''
    for entry in raw_path.split(os.pathsep):
        d = entry.strip()
        if not d:
            continue
        p = os.path.join(d, 'node')
        if os.path.isfile(p):
            _add(p)

    for std in ('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'):
        if os.path.isfile(std):
            _add(std)

    # Tier 2: nvm / volta / fnm / asdf / mise
    nvm_versions = os.path.join(user_home, '.nvm', 'versions', 'node')
    if os.path.isdir(nvm_versions):
        try:
            for ver_name in sorted(os.listdir(nvm_versions), reverse=True):
                p = os.path.join(nvm_versions, ver_name, 'bin', 'node')
                if os.path.isfile(p):
                    _add(p)
        except OSError:
            pass

    for extra in (
        os.path.join(user_home, '.volta', 'bin', 'node'),
        os.path.join(user_home, '.asdf', 'shims', 'node'),
        os.path.join(user_home, '.local', 'share', 'mise', 'shims', 'node'),
    ):
        if os.path.isfile(extra):
            _add(extra)

    # Tier 3: IDE-managed node binaries
    for dotdir in ('.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
        versions_root = os.path.join(user_home, dotdir, 'binaries', 'node', 'versions')
        if os.path.isdir(versions_root):
            try:
                for ver_name in sorted(os.listdir(versions_root), reverse=True):
                    p = os.path.join(versions_root, ver_name, 'bin', 'node')
                    if os.path.isfile(p):
                        _add(p)
            except OSError:
                pass

    return cands


def resolve_node_command(home_dir=None, env=None, is_windows=None, probe_fn=None):
    """Resolve best Node.js >= 18.0.0 executable (excluding WindowsApps stubs)."""
    nt_mode = (os.name == 'nt') if is_windows is None else bool(is_windows)
    probe = _probe_node_candidate_info if probe_fn is None else probe_fn

    if nt_mode:
        for tier, cands in _windows_node_candidates(home_dir=home_dir, env=env):
            verified = []
            for idx, cand in enumerate(cands):
                info = probe(cand)
                if not info or not info.get('path'):
                    continue
                if is_windows_store_stub(info['path']):
                    continue
                ver = info.get('version') or (0, 0, 0)
                if ver[0] < MIN_NODE_MAJOR:
                    continue
                verified.append((-ver[0], -ver[1], -ver[2], idx, info['path']))
            if verified:
                verified.sort()
                return verified[0][-1]
        return None

    verified = []
    for idx, cand in enumerate(_posix_node_candidates(home_dir=home_dir, env=env)):
        info = probe(cand)
        if not info or not info.get('path'):
            continue
        ver = info.get('version') or (0, 0, 0)
        if ver[0] < MIN_NODE_MAJOR:
            continue
        verified.append((-ver[0], -ver[1], -ver[2], idx, info['path']))
    if verified:
        verified.sort()
        return verified[0][-1]
    return None


def _normalize_explicit_node_cmd(node_cmd, probe_fn=None):
    raw = str(node_cmd).strip()
    if not raw:
        return None
    if is_windows_store_stub(raw):
        raise ValueError(f'Explicit --node-cmd points to a Microsoft Store WindowsApps stub: {raw}')
    if re.match(r'^[A-Za-z]:[\\/]', raw):
        normalized = raw if os.name != 'nt' else os.path.abspath(raw)
    elif os.path.isabs(raw) or '/' in raw or '\\' in raw:
        normalized = os.path.abspath(os.path.expanduser(raw))
    else:
        normalized = raw

    probe = _probe_node_candidate_info if probe_fn is None else probe_fn
    info = probe(normalized)
    if not info or not info.get('path'):
        raise ValueError(f'Explicit --node-cmd is not a runnable Node.js binary: {normalized}')
    resolved_path = info['path']
    if is_windows_store_stub(resolved_path):
        raise ValueError(f'Explicit --node-cmd resolved to a Microsoft Store WindowsApps stub: {resolved_path}')
    ver = info.get('version') or (0, 0, 0)
    if ver[0] < MIN_NODE_MAJOR:
        raise ValueError(
            f'Explicit --node-cmd version v{ver[0]}.{ver[1]}.{ver[2]} is below required Node.js >= {MIN_NODE_MAJOR}.0.0: {resolved_path}'
        )
    return resolved_path


def resolve_default_server_script(home_dir):
    universal = os.path.join(home_dir, '.agents', 'skills', 'his-plugin-dev', 'scripts', 'mcp_server.mjs')
    if os.path.isfile(universal):
        return universal
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mcp_server.mjs')


def parse_targets(targets_spec):
    if targets_spec is None:
        return None
    raw_items = targets_spec.split(',') if isinstance(targets_spec, str) else list(targets_spec)
    parsed = []
    seen = set()
    invalid = []
    for item in raw_items:
        tok = str(item).strip().lower()
        if not tok:
            continue
        if tok not in VALID_TARGETS:
            invalid.append(tok)
        elif tok not in seen:
            seen.add(tok)
            parsed.append(tok)
    if invalid:
        raise ValueError(f'Invalid target(s): {", ".join(invalid)}. Valid targets: {", ".join(VALID_TARGETS)}')
    if not parsed:
        raise ValueError(f'Empty --targets value. Valid targets: {", ".join(VALID_TARGETS)}')
    return tuple(parsed)


def create_atomic_backup(home_dir, file_path):
    """Atomically back up existing config into `<home>/.cache/his-mcp-backups/` with 0700/0600 perms."""
    global _BACKUP_SEQ
    backup_dir = os.path.join(home_dir, BACKUP_DIR_REL)
    os.makedirs(backup_dir, mode=0o700, exist_ok=True)
    if os.name != 'nt':
        os.chmod(backup_dir, 0o700)

    try:
        rel = os.path.relpath(file_path, home_dir)
    except ValueError:
        rel = os.path.basename(file_path)
    safe_name = re.sub(r'[^A-Za-z0-9._-]+', '_', rel.replace('\\', '/')).strip('_') or 'config'

    with open(file_path, 'rb') as src:
        raw_bytes = src.read()

    now = datetime.now(timezone.utc)
    ts = now.strftime('%Y%m%dT%H%M%S')
    usec = f'{now.microsecond:06d}'
    pid = os.getpid()
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, 'O_BINARY'):
        flags |= os.O_BINARY

    for _ in range(1000):
        seq = _BACKUP_SEQ
        _BACKUP_SEQ += 1
        fname = f'{ts}_{usec}_{pid}_{seq}_{safe_name}.bak'
        backup_path = os.path.join(backup_dir, fname)
        try:
            fd = os.open(backup_path, flags, 0o600)
        except FileExistsError:
            continue
        try:
            view = memoryview(raw_bytes)
            written = 0
            while written < len(view):
                written += os.write(fd, view[written:])
        finally:
            os.close(fd)
        return backup_path
    raise RuntimeError(f'Unable to allocate unique atomic backup filename in {backup_dir}')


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
        if os.name != 'nt':
            create_mode = mode if mode is not None else 0o644
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, create_mode)
            try:
                os.chmod(tmp, create_mode)
                data = content.encode('utf-8')
                view = memoryview(data)
                written = 0
                while written < len(view):
                    written += os.write(fd, view[written:])
            finally:
                os.close(fd)
        else:
            with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
                f.write(content)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def upsert_json_mcp(client_name, file_path, entry, should_create, home_dir, check_only=False):
    existed = os.path.isfile(file_path)
    if not existed:
        if not should_create:
            return {'client': client_name, 'target': file_path, 'status': 'skipped-not-installed', 'changed': False}
        data = {}
    else:
        try:
            with open(file_path, 'r', encoding='utf-8') as f:
                raw = f.read()
            data = json.loads(raw) if raw.strip() else {}
        except Exception as exc:
            return {'client': client_name, 'target': file_path, 'status': f'error-unparseable: {exc}', 'changed': False}

    if not isinstance(data, dict):
        return {'client': client_name, 'target': file_path, 'status': 'error-root-not-object', 'changed': False}

    if 'mcpServers' in data and data['mcpServers'] is not None and not isinstance(data['mcpServers'], dict):
        return {'client': client_name, 'target': file_path, 'status': 'error-mcpServers-not-object', 'changed': False}

    mcps = data.get('mcpServers')
    if mcps is None:
        mcps = {}
        data['mcpServers'] = mcps

    if mcps.get(SERVER_NAME) == entry:
        return {'client': client_name, 'target': file_path, 'status': 'already-current', 'changed': False}

    if check_only:
        return {'client': client_name, 'target': file_path, 'status': 'needs-update', 'changed': False}

    backup_path = create_atomic_backup(home_dir, file_path) if existed else None
    mcps[SERVER_NAME] = entry
    rendered = json.dumps(data, ensure_ascii=False, indent=2) + '\n'
    atomic_write_text(file_path, rendered)

    res = {'client': client_name, 'target': file_path, 'status': 'updated', 'changed': True}
    if backup_path:
        res['backupPath'] = backup_path
    return res


def toml_quote(val):
    """Safely quote string for TOML (correctly handles Windows spaces, backslashes, quotes & Unicode)."""
    s = str(val)
    if "'" not in s and all(32 <= ord(c) <= 126 for c in s):
        return f"'{s}'"
    escaped = s.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n').replace('\r', '\\r').replace('\t', '\\t')
    return f'"{escaped}"'


def render_codex_section(node_cmd, script_path):
    return (
        f'[mcp_servers.{SERVER_NAME}]\n'
        f'command = {toml_quote(node_cmd)}\n'
        f'args = [{toml_quote(script_path)}]\n'
    )


def _match_toml_header_line(line):
    s = line.lstrip(' \t')
    if not s.startswith('['):
        return None
    is_array = s.startswith('[[')
    i = 2 if is_array else 1
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == '"':
            i += 1
            while i < n and s[i] != '"':
                i += 2 if s[i] == '\\' else 1
            if i >= n:
                return None
            i += 1
        elif ch == "'":
            i += 1
            while i < n and s[i] != "'":
                i += 1
            if i >= n:
                return None
            i += 1
        elif ch == '#':
            return None
        elif is_array and s[i:i + 2] == ']]':
            rest = s[i + 2:].lstrip(' \t')
            if rest and not rest.startswith('#'):
                return None
            return s[:i + 2].strip()
        elif not is_array and ch == ']':
            rest = s[i + 1:].lstrip(' \t')
            if rest and not rest.startswith('#'):
                return None
            return s[:i + 1].strip()
        elif ch in '[]':
            return None
        else:
            i += 1
    return None


def _parse_toml_header_keys(header_token):
    if not header_token or header_token.startswith('[[') or not (header_token.startswith('[') and header_token.endswith(']')):
        return None
    inner = header_token[1:-1]
    keys = []
    i, n = 0, len(inner)
    while i < n:
        while i < n and inner[i] in ' \t':
            i += 1
        if i >= n:
            return None
        ch = inner[i]
        if ch == '"':
            i += 1
            buf = []
            while i < n and inner[i] != '"':
                if inner[i] == '\\' and i + 1 < n:
                    esc = inner[i + 1]
                    buf.append({'n': '\n', 't': '\t', 'r': '\r', '"': '"', '\\': '\\'}.get(esc, esc))
                    i += 2
                else:
                    buf.append(inner[i])
                    i += 1
            if i >= n:
                return None
            i += 1
            keys.append(''.join(buf))
        elif ch == "'":
            i += 1
            start = i
            while i < n and inner[i] != "'":
                i += 1
            if i >= n:
                return None
            keys.append(inner[start:i])
            i += 1
        else:
            start = i
            while i < n and (inner[i].isalnum() or inner[i] in '_-'):
                i += 1
            if i == start:
                return None
            keys.append(inner[start:i])
        while i < n and inner[i] in ' \t':
            i += 1
        if i < n:
            if inner[i] != '.':
                return None
            i += 1
            if i >= n:
                return None
    return keys if keys else None


def _scan_toml_top_level_headers(lines):
    headers = []
    bracket_depth = 0
    brace_depth = 0
    in_ml_basic = False
    in_ml_literal = False

    for idx, raw_line in enumerate(lines):
        line = raw_line.rstrip('\r\n')
        if bracket_depth == 0 and brace_depth == 0 and not in_ml_basic and not in_ml_literal:
            hdr = _match_toml_header_line(line)
            if hdr is not None:
                if not hdr.startswith('[[') and _parse_toml_header_keys(hdr) is None:
                    return headers, f'malformed table header at line {idx + 1}'
                headers.append((idx, hdr))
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
                ch = line[i]
                if ch == '#':
                    break
                if line[i:i + 3] == '"""':
                    in_ml_basic = True
                    i += 3
                elif line[i:i + 3] == "'''":
                    in_ml_literal = True
                    i += 3
                elif ch == '"':
                    i += 1
                    closed = False
                    while i < n:
                        if line[i] == '\\':
                            i += 2
                            continue
                        if line[i] == '"':
                            closed = True
                            i += 1
                            break
                        i += 1
                    if not closed:
                        return headers, f'unterminated basic string at line {idx + 1}'
                elif ch == "'":
                    i += 1
                    closed = False
                    while i < n:
                        if line[i] == "'":
                            closed = True
                            i += 1
                            break
                        i += 1
                    if not closed:
                        return headers, f'unterminated literal string at line {idx + 1}'
                elif ch == '[':
                    bracket_depth += 1
                    i += 1
                elif ch == ']':
                    if bracket_depth <= 0:
                        return headers, f'unexpected closing ] at line {idx + 1}'
                    bracket_depth -= 1
                    i += 1
                elif ch == '{':
                    brace_depth += 1
                    i += 1
                elif ch == '}':
                    if brace_depth <= 0:
                        return headers, f'unexpected closing }} at line {idx + 1}'
                    brace_depth -= 1
                    i += 1
                else:
                    i += 1

    if in_ml_basic:
        return headers, 'unterminated multiline basic string'
    if in_ml_literal:
        return headers, 'unterminated multiline literal string'
    if bracket_depth != 0:
        return headers, 'unbalanced square brackets'
    if brace_depth != 0:
        return headers, 'unbalanced curly braces'
    return headers, None


def _validate_toml_text(text):
    lines = text.splitlines(keepends=True)
    _, scan_err = _scan_toml_top_level_headers(lines)
    if scan_err:
        return False, scan_err
    if tomllib is not None:
        try:
            tomllib.loads(text)
        except Exception as exc:
            return False, str(exc)
    return True, None


def _rebuild_toml(lines, edits, append_block=None):
    parts = []
    cursor = 0
    for start, end, repl in sorted(edits, key=lambda x: x[0]):
        if start > cursor:
            parts.append(''.join(lines[cursor:start]))
        if repl is not None:
            prev = ''.join(parts)
            if prev and not prev.endswith('\n\n'):
                parts.append('\n' if prev.endswith('\n') else '\n\n')
            parts.append(repl)
            if end < len(lines):
                parts.append('\n')
        cursor = max(cursor, end)
    if cursor < len(lines):
        parts.append(''.join(lines[cursor:]))
    merged = ''.join(parts)
    merged = re.sub(r'\n{3,}', '\n\n', merged).lstrip('\n')
    if append_block is not None:
        if merged:
            sep = '' if merged.endswith('\n\n') else ('\n' if merged.endswith('\n') else '\n\n')
            merged = merged + sep + append_block
        else:
            merged = append_block
    if merged:
        merged = merged.rstrip('\n') + '\n'
    return merged


def upsert_codex_toml(toml_path, node_cmd, script_path, home_dir, check_only=False):
    codex_dir = os.path.dirname(toml_path)
    existed = os.path.isfile(toml_path)
    if not existed and not os.path.isdir(codex_dir):
        return {'client': 'codex', 'target': toml_path, 'status': 'skipped-not-installed', 'changed': False}

    existing = ''
    if existed:
        try:
            with open(toml_path, 'r', encoding='utf-8') as f:
                existing = f.read()
        except Exception as exc:
            return {'client': 'codex', 'target': toml_path, 'status': f'error-unparseable-toml: {exc}', 'changed': False}

    if existed and existing.strip():
        valid_before, before_err = _validate_toml_text(existing)
        if not valid_before:
            return {'client': 'codex', 'target': toml_path, 'status': f'error-unparseable-toml: {before_err}', 'changed': False}

    lines = existing.splitlines(keepends=True)
    headers, scan_err = _scan_toml_top_level_headers(lines)
    if scan_err:
        return {'client': 'codex', 'target': toml_path, 'status': f'error-unparseable-toml: {scan_err}', 'changed': False}

    own_sections = []
    for h_i, (start_line, hdr) in enumerate(headers):
        end_line = headers[h_i + 1][0] if (h_i + 1) < len(headers) else len(lines)
        keys = _parse_toml_header_keys(hdr)
        if keys and len(keys) == 2 and keys[0] == 'mcp_servers' and keys[1] == SERVER_NAME:
            own_sections.append({'start': start_line, 'end': end_line, 'text': ''.join(lines[start_line:end_line])})

    desired_block = render_codex_section(node_cmd, script_path)
    needs_upsert = (
        len(own_sections) != 1
        or own_sections[0]['text'].strip() != desired_block.strip()
    )
    if not needs_upsert:
        return {'client': 'codex', 'target': toml_path, 'status': 'already-current', 'changed': False}

    if check_only:
        return {'client': 'codex', 'target': toml_path, 'status': 'needs-update', 'changed': False}

    edits = []
    append_block = None
    if own_sections:
        edits.append((own_sections[0]['start'], own_sections[0]['end'], desired_block))
        for dup in own_sections[1:]:
            edits.append((dup['start'], dup['end'], None))
    else:
        append_block = desired_block

    updated = _rebuild_toml(lines, edits, append_block=append_block)
    valid_after, val_err = _validate_toml_text(updated)
    if not valid_after:
        return {'client': 'codex', 'target': toml_path, 'status': f'error-toml-validation: {val_err}', 'changed': False}

    backup_path = create_atomic_backup(home_dir, toml_path) if existed else None
    atomic_write_text(toml_path, updated)

    res = {'client': 'codex', 'target': toml_path, 'status': 'updated', 'changed': True}
    if backup_path:
        res['backupPath'] = backup_path
    return res


def sync_all_targets(
    home_dir,
    node_cmd=None,
    server_script=None,
    check_only=False,
    orca_managed=False,
    targets=None,
    probe_fn=None,
):
    if orca_managed and targets is not None:
        return {
            'ok': False,
            'error': '--orca-managed and --targets are mutually exclusive',
            'serverName': SERVER_NAME,
            'orcaManaged': True,
            'targets': [],
        }

    try:
        parsed_targets = parse_targets(targets) if targets is not None else None
    except ValueError as exc:
        return {
            'ok': False,
            'error': str(exc),
            'serverName': SERVER_NAME,
            'orcaManaged': bool(orca_managed),
            'targets': [],
        }

    selected = ORCA_MANAGED_TARGETS if orca_managed else (parsed_targets or VALID_TARGETS)

    try:
        resolved_node = (
            _normalize_explicit_node_cmd(node_cmd, probe_fn=probe_fn)
            if node_cmd
            else resolve_node_command(home_dir=home_dir, probe_fn=probe_fn)
        )
    except ValueError as exc:
        return {
            'ok': False,
            'error': str(exc),
            'serverName': SERVER_NAME,
            'targets': [],
        }
    if not resolved_node:
        return {
            'ok': False,
            'error': f'Node.js >= {MIN_NODE_MAJOR}.0.0 executable not found (Microsoft Store WindowsApps stubs are excluded)',
            'serverName': SERVER_NAME,
            'targets': [],
        }

    srv_script = os.path.abspath(server_script or resolve_default_server_script(home_dir))
    if not os.path.isfile(srv_script):
        return {
            'ok': False,
            'error': f'MCP server script not found: {srv_script}',
            'nodeCommand': resolved_node,
            'serverScript': srv_script,
            'targets': [],
        }

    common_args = [srv_script]
    agy_entry = {
        'command': resolved_node,
        'args': common_args,
        'timeoutSeconds': ANTIGRAVITY_TIMEOUT_SECONDS,
        'eager': True,
    }
    plain_entry = {'command': resolved_node, 'args': common_args}
    claude_entry = {'type': 'stdio', 'command': resolved_node, 'args': common_args}
    buddy_entry = {'type': 'stdio', 'command': resolved_node, 'args': common_args, 'env': {}}

    gemini_root = os.path.join(home_dir, '.gemini')
    has_gemini_family = os.path.isdir(gemini_root)

    results = []
    for client in selected:
        if client == 'antigravity':
            p = os.path.join(gemini_root, 'config', 'mcp_config.json')
            results.append(upsert_json_mcp(client, p, agy_entry, has_gemini_family, home_dir, check_only=check_only))
        elif client == 'gemini':
            p = os.path.join(gemini_root, 'settings.json')
            results.append(upsert_json_mcp(client, p, plain_entry, has_gemini_family, home_dir, check_only=check_only))
        elif client == 'claude':
            p = os.path.join(home_dir, '.claude.json')
            installed = os.path.isfile(p) or os.path.isdir(os.path.join(home_dir, '.claude'))
            results.append(upsert_json_mcp(client, p, claude_entry, installed, home_dir, check_only=check_only))
        elif client == 'codex':
            p = os.path.join(home_dir, '.codex', 'config.toml')
            results.append(upsert_codex_toml(p, resolved_node, srv_script, home_dir, check_only=check_only))
        elif client == 'cursor':
            p = os.path.join(home_dir, '.cursor', 'mcp.json')
            installed = os.path.isfile(p) or os.path.isdir(os.path.join(home_dir, '.cursor'))
            results.append(upsert_json_mcp(client, p, plain_entry, installed, home_dir, check_only=check_only))
        elif client == 'workbuddy':
            p = os.path.join(home_dir, '.workbuddy', 'mcp.json')
            installed = os.path.isfile(p) or os.path.isdir(os.path.join(home_dir, '.workbuddy'))
            results.append(upsert_json_mcp(client, p, buddy_entry, installed, home_dir, check_only=check_only))
        elif client == 'workbuddy-ai':
            p = os.path.join(home_dir, '.workbuddy-ai', 'mcp.json')
            installed = os.path.isfile(p) or os.path.isdir(os.path.join(home_dir, '.workbuddy-ai'))
            results.append(upsert_json_mcp(client, p, buddy_entry, installed, home_dir, check_only=check_only))
        elif client == 'codebuddy':
            p = os.path.join(home_dir, '.codebuddy', '.mcp.json')
            installed = os.path.isfile(p) or os.path.isdir(os.path.join(home_dir, '.codebuddy'))
            results.append(upsert_json_mcp(client, p, buddy_entry, installed, home_dir, check_only=check_only))
        elif client == 'qoder':
            p = os.path.join(home_dir, '.qoder', 'settings.json')
            installed = os.path.isfile(p) or os.path.isdir(os.path.join(home_dir, '.qoder'))
            results.append(upsert_json_mcp(client, p, plain_entry, installed, home_dir, check_only=check_only))

    ok = not any(r['status'].startswith('error') for r in results)
    return {
        'ok': ok,
        'serverName': SERVER_NAME,
        'nodeCommand': resolved_node,
        'serverScript': srv_script,
        'orcaManaged': bool(orca_managed),
        'selectedTargets': list(selected),
        'changedAny': any(r['changed'] for r in results),
        'targets': results,
    }


def run_selftest():
    script_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mcp_server.mjs')
    node_bin = resolve_node_command()
    assert node_bin, 'Node >= 18 required for selftest'

    with tempfile.TemporaryDirectory() as td:
        for d in ('.gemini', '.claude', '.codex', '.cursor', '.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
            os.makedirs(os.path.join(td, d), exist_ok=True)
        with open(os.path.join(td, '.codex', 'config.toml'), 'w', encoding='utf-8') as f:
            f.write('model = "gpt-5"\n\n[mcp_servers.his]\nurl = "http://127.0.0.1:9020/mcp"\n')

        r1 = sync_all_targets(td, node_cmd=node_bin, server_script=script_path)
        assert r1['ok'] and r1['changedAny'] is True and len(r1['targets']) == 9, r1
        r2 = sync_all_targets(td, node_cmd=node_bin, server_script=script_path)
        assert r2['ok'] and r2['changedAny'] is False, r2

        # Verify Windows path with spaces & backslashes in Codex TOML parses cleanly
        win_sec = render_codex_section(r'C:\Program Files\nodejs\node.exe', r"C:\Users\O'Brien\mcp_server.mjs")
        ok_toml, err_toml = _validate_toml_text(win_sec)
        assert ok_toml, f'Windows TOML escaping failed: {err_toml}'

    print('HIS_PLUGIN_DEV_REGISTER_MCP_SELFTEST_OK')
    return 0


def main():
    p = argparse.ArgumentParser(description='Idempotently register `his-plugin-dev` Node 18+ stdio MCP server')
    p.add_argument('--home', default=os.path.expanduser('~'), help='Target user home directory')
    p.add_argument('--node-cmd', help='Override Node.js >= 18 executable path')
    p.add_argument('--server-script', help='Override mcp_server.mjs path')
    p.add_argument('--orca-managed', action='store_true', help='Only write Antigravity & Gemini CLI configs')
    p.add_argument('--targets', help=f'Comma-separated target subset ({",".join(VALID_TARGETS)})')
    p.add_argument('--check', action='store_true', help='Check registration status without writing files')
    p.add_argument('--json', action='store_true', help='Output JSON result')
    p.add_argument('--selftest', action='store_true', help='Run offline self-test in temp dir')
    args = p.parse_args()

    if args.selftest:
        sys.exit(run_selftest())

    res = sync_all_targets(
        home_dir=os.path.abspath(os.path.expanduser(args.home)),
        node_cmd=args.node_cmd,
        server_script=args.server_script,
        check_only=args.check,
        orca_managed=args.orca_managed,
        targets=args.targets,
    )
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        if res.get('error'):
            print(f"ERROR: {res['error']}", file=sys.stderr)
        for t in res.get('targets', []):
            print(f"{t['status']:26s} {t['target']}")
    sys.exit(0 if res.get('ok') else 1)


if __name__ == '__main__':
    main()

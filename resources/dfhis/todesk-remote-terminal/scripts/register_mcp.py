#!/usr/bin/env python3
"""Idempotent cross-platform MCP registrar for `his-remote-ops`.

Invoked automatically by Orca on startup / DFHIS Setup (with `--orca-managed` so Orca's native
host MCP list serves Claude/Codex/OpenCode/Cursor while Antigravity `agy` & Gemini CLI receive
file-based registration), and also usable standalone (without `--orca-managed`, or scoped via
`--targets`) on machines without Orca.

Supported targets (9):
  - antigravity  : `<home>/.gemini/config/mcp_config.json`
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

SERVER_NAME = 'his-remote-ops'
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


EMBEDDED_PYTHON_MAX_DEPTH = 5
EMBEDDED_PYTHON_PRUNE_DIRS = frozenset({
    'node_modules',
    '.git',
    'site-packages',
    'lib',
    'include',
    'tcl',
    'doc',
    'tools',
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
_PYTHON_PROBE_SNIPPET = (
    'import sys; assert sys.version_info >= (3, 7); '
    'print("{0}.{1}.{2}|{3}".format(sys.version_info[0], sys.version_info[1], sys.version_info[2], sys.executable))'
)


def is_windows_store_python_stub(path):
    """Return True if path points inside WindowsApps (0-byte Microsoft Store alias stub)."""
    if not path:
        return False
    norm = str(path).replace('/', '\\').lower()
    return '\\microsoft\\windowsapps\\' in norm


def _is_venv_scripts_python(path):
    norm = str(path or '').replace('/', '\\').lower()
    return 1 if ('\\scripts\\' in norm or '\\venv\\' in norm or '\\.venv\\' in norm) else 0


def _parse_probe_output(stdout):
    lines = [ln.strip() for ln in (stdout or '').splitlines() if ln.strip()]
    if not lines:
        return None, ''
    last = lines[-1]
    if '|' in last:
        ver_str, exe = last.split('|', 1)
        m = re.match(r'^(\d+)\.(\d+)\.(\d+)$', ver_str.strip())
        if m:
            return (int(m.group(1)), int(m.group(2)), int(m.group(3))), exe.strip()
    return (0, 0, 0), last


def _probe_python_candidate_info(cmd_list, is_windows=None, which_fn=None, isfile_fn=None):
    if not cmd_list:
        return None
    nt_mode = (os.name == 'nt') if is_windows is None else bool(is_windows)
    which = shutil.which if which_fn is None else which_fn
    isfile = os.path.isfile if isfile_fn is None else isfile_fn

    first = str(cmd_list[0])
    if nt_mode:
        if is_windows_store_python_stub(first):
            return None
        if not os.path.isabs(first) and '\\' not in first and '/' not in first:
            resolved_first = which(first)
            if resolved_first and is_windows_store_python_stub(resolved_first):
                return None

    try:
        res = subprocess.run(
            [*cmd_list, '-c', _PYTHON_PROBE_SNIPPET],
            capture_output=True,
            encoding='utf-8',
            errors='replace',
            timeout=5,
        )
        if res.returncode == 0:
            ver, exe = _parse_probe_output(res.stdout)
            if exe and (not nt_mode or not is_windows_store_python_stub(exe)) and isfile(exe):
                return {'path': exe, 'version': ver or (0, 0, 0)}
    except Exception:
        pass
    return None


def _probe_python_candidate(cmd_list, is_windows=None, which_fn=None, isfile_fn=None):
    info = _probe_python_candidate_info(cmd_list, is_windows=is_windows, which_fn=which_fn, isfile_fn=isfile_fn)
    return info['path'] if info else None


def _windows_path_python_candidates(env=None, isfile_fn=None, path_sep=None):
    env_map = os.environ if env is None else env
    isfile = os.path.isfile if isfile_fn is None else isfile_fn
    raw_path = env_map.get('PATH') or env_map.get('Path') or ''
    if path_sep is None:
        sep = ';' if (os.name == 'nt' or (';' in raw_path and os.pathsep != ';')) else os.pathsep
    else:
        sep = path_sep

    candidates = []
    seen = set()
    for entry in raw_path.split(sep):
        d = entry.strip().strip('"')
        if not d:
            continue
        if is_windows_store_python_stub(d.rstrip('/\\') + '\\python.exe'):
            continue
        for exe_name in ('python.exe', 'python3.exe'):
            cand = os.path.join(d, exe_name)
            key = cand.replace('/', '\\').lower()
            if key in seen or is_windows_store_python_stub(cand):
                continue
            if isfile(cand):
                seen.add(key)
                candidates.append([cand])
    candidates.append(['py', '-3'])
    return candidates


def _windows_official_python_candidates(env=None, isdir_fn=None, listdir_fn=None, isfile_fn=None):
    env_map = os.environ if env is None else env
    isdir = os.path.isdir if isdir_fn is None else isdir_fn
    listdir = os.listdir if listdir_fn is None else listdir_fn
    isfile = os.path.isfile if isfile_fn is None else isfile_fn

    roots = []
    local_app = env_map.get('LOCALAPPDATA')
    if local_app:
        roots.append(os.path.join(local_app, 'Programs', 'Python'))
    prog_files = env_map.get('ProgramFiles')
    if prog_files:
        roots.append(prog_files)
    prog_files_x86 = env_map.get('ProgramFiles(x86)')
    if prog_files_x86:
        roots.append(prog_files_x86)
    roots.append('C:\\')

    scored = []
    seen = set()
    for root in roots:
        if not isdir(root):
            continue
        try:
            entries = listdir(root)
        except OSError:
            continue
        for name in entries:
            m = re.match(r'^Python3(\d+)$', name, re.IGNORECASE)
            if not m:
                continue
            minor_num = int(m.group(1))
            for exe_name in ('python.exe', 'python3.exe'):
                cand = os.path.join(root, name, exe_name)
                key = cand.replace('/', '\\').lower()
                if key in seen or is_windows_store_python_stub(cand):
                    continue
                if isfile(cand):
                    seen.add(key)
                    scored.append((minor_num, cand))

    scored.sort(key=lambda item: (-item[0], item[1].lower()))
    return [[cand] for _, cand in scored]


def _bounded_bfs_python_exes(root_dir, max_depth=EMBEDDED_PYTHON_MAX_DEPTH, max_results=24):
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
            if low in ('python.exe', 'python3.exe'):
                if os.path.isfile(full) and not is_windows_store_python_stub(full):
                    key = full.replace('/', '\\').lower()
                    if key not in seen_files:
                        seen_files.add(key)
                        found.append(full)
                        if len(found) >= max_results:
                            break
            elif depth < max_depth and low not in EMBEDDED_PYTHON_PRUNE_DIRS:
                if os.path.isdir(full) and not os.path.islink(full):
                    queue.append((full, depth + 1))
    return found


def _windows_embedded_python_candidates(home_dir=None, env=None):
    env_map = os.environ if env is None else env
    user_home = home_dir or env_map.get('USERPROFILE') or os.path.expanduser('~')
    local_app = env_map.get('LOCALAPPDATA') or ''
    app_data = env_map.get('APPDATA') or ''

    out = []
    seen = set()

    def _add(cand):
        if not cand or is_windows_store_python_stub(cand):
            return
        key = cand.replace('/', '\\').lower()
        if key in seen:
            return
        if os.path.isfile(cand):
            seen.add(key)
            out.append([cand])

    # Explicit fast-path for WorkBuddy / CodeBuddy / Qoder managed Python versions
    for dotdir in ('.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
        versions_root = os.path.join(user_home, dotdir, 'binaries', 'python', 'versions')
        if not os.path.isdir(versions_root):
            continue
        try:
            ver_entries = sorted(os.listdir(versions_root), reverse=True)
        except OSError:
            continue
        for ver_name in ver_entries:
            ver_dir = os.path.join(versions_root, ver_name)
            if not os.path.isdir(ver_dir):
                continue
            for rel in (
                ('python.exe',),
                ('python3.exe',),
                ('bin', 'python.exe'),
                ('bin', 'python3.exe'),
            ):
                _add(os.path.join(ver_dir, *rel))

    # Bounded BFS (depth 0..5, checking files at depth 5) across IDE / uv / Orca roots
    bfs_roots = [
        os.path.join(user_home, '.workbuddy'),
        os.path.join(user_home, '.workbuddy-ai'),
        os.path.join(user_home, '.codebuddy'),
        os.path.join(user_home, '.qoder'),
        os.path.join(app_data, 'uv', 'python') if app_data else '',
        os.path.join(local_app, 'uv', 'python') if local_app else '',
        os.path.join(user_home, '.local', 'share', 'uv', 'python'),
        os.path.join(user_home, '.uv', 'python'),
        os.path.join(user_home, '.orca'),
        os.path.join(local_app, 'Orca') if local_app else '',
        os.path.join(local_app, 'WorkBuddy') if local_app else '',
        os.path.join(local_app, 'WorkBuddy-AI') if local_app else '',
        os.path.join(local_app, 'CodeBuddy') if local_app else '',
        os.path.join(local_app, 'Qoder') if local_app else '',
        os.path.join(local_app, 'Programs', 'WorkBuddy') if local_app else '',
        os.path.join(local_app, 'Programs', 'WorkBuddy-AI') if local_app else '',
        os.path.join(local_app, 'Programs', 'CodeBuddy') if local_app else '',
        os.path.join(local_app, 'Programs', 'Qoder') if local_app else '',
    ]
    for root in bfs_roots:
        if not root or not os.path.isdir(root):
            continue
        for cand in _bounded_bfs_python_exes(root, max_depth=EMBEDDED_PYTHON_MAX_DEPTH):
            _add(cand)
    return out


def _windows_python_fallback_paths(home_dir=None, env=None):
    return [
        *_windows_official_python_candidates(env=env),
        *_windows_embedded_python_candidates(home_dir=home_dir, env=env),
    ]


def resolve_windows_python_command(home_dir=None, env=None, probe_fn=None, isfile_fn=None, path_sep=None):
    """Resolve best Windows Python 3.7+ across Tier 1 (PATH + py -3), Tier 2 (official), Tier 3 (IDE/uv/Orca)."""
    probe = _probe_python_candidate_info if probe_fn is None else probe_fn
    tier_builders = (
        (1, lambda: _windows_path_python_candidates(env=env, isfile_fn=isfile_fn, path_sep=path_sep)),
        (2, lambda: _windows_official_python_candidates(env=env, isfile_fn=isfile_fn)),
        (3, lambda: _windows_embedded_python_candidates(home_dir=home_dir, env=env)),
    )
    probed_keys = set()
    for tier, builder in tier_builders:
        verified = []
        for idx, cand in enumerate(builder()):
            key = tuple(c.replace('/', '\\').lower() for c in cand)
            if key in probed_keys:
                continue
            probed_keys.add(key)
            info = probe(cand)
            if not info or not info.get('path'):
                continue
            exe = info['path']
            if is_windows_store_python_stub(exe):
                continue
            ver = info.get('version') or (0, 0, 0)
            verified.append((
                tier,
                _is_venv_scripts_python(exe),
                -int(ver[0]),
                -int(ver[1]),
                -int(ver[2]),
                idx,
                exe,
            ))
        if verified:
            verified.sort()
            return verified[0][-1]
    return None


def _normalize_explicit_python_cmd(python_cmd):
    raw = str(python_cmd).strip()
    if not raw:
        return None
    if is_windows_store_python_stub(raw):
        raise ValueError(f'Explicit --python-cmd points to a Microsoft Store WindowsApps stub: {raw}')
    if re.match(r'^[A-Za-z]:[\\/]', raw):
        return raw if os.name != 'nt' else os.path.abspath(raw)
    if os.path.isabs(raw) or '/' in raw or '\\' in raw:
        return os.path.abspath(os.path.expanduser(raw))
    return raw


def resolve_python_command(home_dir=None):
    if (
        not getattr(sys, 'frozen', False)
        and sys.executable
        and (os.name != 'nt' or not is_windows_store_python_stub(sys.executable))
        and os.path.isfile(sys.executable)
    ):
        verified = _probe_python_candidate([sys.executable])
        if verified:
            return verified

    if os.name == 'nt':
        found = resolve_windows_python_command(home_dir=home_dir)
        if found:
            return found
        return None if is_windows_store_python_stub(sys.executable) else sys.executable

    for cand in ('/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3', 'python3', 'python'):
        verified = _probe_python_candidate([cand])
        if verified:
            return verified
    return sys.executable


def resolve_default_server_script(home_dir):
    universal = os.path.join(home_dir, '.agents', 'skills', 'todesk-remote-terminal', 'scripts', 'mcp_server.py')
    if os.path.isfile(universal):
        return universal
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mcp_server.py')


def parse_targets(targets_spec):
    """Parse and validate `--targets` CSV or iterable against `VALID_TARGETS`."""
    if targets_spec is None:
        return None
    if isinstance(targets_spec, str):
        raw_items = targets_spec.split(',')
    else:
        raw_items = list(targets_spec)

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
        raise ValueError(
            f'Invalid target(s): {", ".join(invalid)}. Valid targets: {", ".join(VALID_TARGETS)}'
        )
    if not parsed:
        raise ValueError(f'Empty --targets value. Valid targets: {", ".join(VALID_TARGETS)}')
    return tuple(parsed)


def create_atomic_backup(home_dir, file_path):
    """Atomically back up an existing config file into `<home>/.cache/his-mcp-backups/` with 0700/0600 perms."""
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
    if "'" not in val and all(32 <= ord(c) <= 126 for c in val):
        return f"'{val}'"
    escaped = val.replace('\\', '\\\\').replace('"', '\\"')
    return f'"{escaped}"'


def render_codex_section(python_cmd, script_path):
    args_str = ', '.join([toml_quote('-I'), toml_quote('-X'), toml_quote('utf8'), toml_quote(script_path)])
    return f'[mcp_servers.{SERVER_NAME}]\ncommand = {toml_quote(python_cmd)}\nargs = [{args_str}]\n'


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
    """Return `(headers, syntax_error)` where `headers` is `[(line_idx, header_token), ...]`."""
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


def upsert_codex_toml(toml_path, python_cmd, script_path, home_dir, check_only=False):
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

    desired_block = render_codex_section(python_cmd, script_path)
    lines = existing.splitlines(keepends=True)
    headers, scan_err = _scan_toml_top_level_headers(lines)
    if scan_err:
        return {'client': 'codex', 'target': toml_path, 'status': f'error-unparseable-toml: {scan_err}', 'changed': False}

    own_pos = None
    for h_i, (line_idx, hdr) in enumerate(headers):
        keys = _parse_toml_header_keys(hdr)
        if keys and len(keys) == 2 and keys[0] == 'mcp_servers' and keys[1] == SERVER_NAME:
            own_pos = (h_i, line_idx)
            break

    if own_pos is not None:
        h_i, start_line = own_pos
        end_line = headers[h_i + 1][0] if (h_i + 1) < len(headers) else len(lines)
        current_slice = ''.join(lines[start_line:end_line])
        if current_slice.strip() == desired_block.strip():
            return {'client': 'codex', 'target': toml_path, 'status': 'already-current', 'changed': False}
        if check_only:
            return {'client': 'codex', 'target': toml_path, 'status': 'needs-update', 'changed': False}
        replacement = desired_block + ('\n' if end_line < len(lines) else '')
        updated = ''.join(lines[:start_line]) + replacement + ''.join(lines[end_line:])
    else:
        if check_only:
            return {'client': 'codex', 'target': toml_path, 'status': 'needs-update', 'changed': False}
        sep = '' if (not existing or existing.endswith('\n\n')) else ('\n' if existing.endswith('\n') else '\n\n')
        updated = existing + sep + desired_block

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
    python_cmd=None,
    server_script=None,
    check_only=False,
    orca_managed=False,
    targets=None,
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
        py_cmd = _normalize_explicit_python_cmd(python_cmd) if python_cmd else resolve_python_command(home_dir=home_dir)
    except ValueError as exc:
        return {
            'ok': False,
            'error': str(exc),
            'serverName': SERVER_NAME,
            'targets': [],
        }
    if not py_cmd:
        return {
            'ok': False,
            'error': 'Python 3.7+ executable not found (Microsoft Store WindowsApps stubs are excluded)',
            'serverName': SERVER_NAME,
            'targets': [],
        }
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
    plain_entry = {'command': py_cmd, 'args': common_args}
    claude_entry = {'type': 'stdio', 'command': py_cmd, 'args': common_args}
    buddy_entry = {'type': 'stdio', 'command': py_cmd, 'args': common_args, 'env': {}}

    gemini_root = os.path.join(home_dir, '.gemini')
    has_gemini_family = os.path.isdir(gemini_root)

    results = []
    for client in selected:
        if client == 'antigravity':
            p = os.path.join(gemini_root, 'config', 'mcp_config.json')
            results.append(upsert_json_mcp(client, p, plain_entry, has_gemini_family, home_dir, check_only=check_only))
        elif client == 'gemini':
            p = os.path.join(gemini_root, 'settings.json')
            results.append(upsert_json_mcp(client, p, plain_entry, has_gemini_family, home_dir, check_only=check_only))
        elif client == 'claude':
            p = os.path.join(home_dir, '.claude.json')
            installed = os.path.isfile(p) or os.path.isdir(os.path.join(home_dir, '.claude'))
            results.append(upsert_json_mcp(client, p, claude_entry, installed, home_dir, check_only=check_only))
        elif client == 'codex':
            p = os.path.join(home_dir, '.codex', 'config.toml')
            results.append(upsert_codex_toml(p, py_cmd, srv_script, home_dir, check_only=check_only))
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
        'pythonCommand': py_cmd,
        'serverScript': srv_script,
        'orcaManaged': bool(orca_managed),
        'selectedTargets': list(selected),
        'changedAny': any(r['changed'] for r in results),
        'targets': results,
    }


def run_selftest():
    script_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mcp_server.py')

    # 1. Standalone all 9 targets + Qoder preservation + idempotency
    with tempfile.TemporaryDirectory() as td:
        for d in ('.gemini', '.claude', '.codex', '.cursor', '.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
            os.makedirs(os.path.join(td, d), exist_ok=True)
        with open(os.path.join(td, '.gemini', 'settings.json'), 'w', encoding='utf-8') as f:
            json.dump({'mcpServers': {'existing': {'command': 'echo'}}}, f)
        with open(os.path.join(td, '.qoder', 'settings.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'model': 'qwen3-coder',
                'enabledPlugins': {'a': True},
                'permissions': {'allow': ['read']},
                'security': {'strict': True},
                'providers': {'default': 'aliyun'},
                'hooks': {'pre': []},
                'mcpServers': {'his': {'url': 'http://192.168.1.10:9020/mcp'}},
            }, f)
        tricky_toml = (
            'model = "gpt-5"\n\n'
            '[mcp_servers.his]\nurl = "http://127.0.0.1:9020/mcp"\n\n'
            f'[mcp_servers.{SERVER_NAME}]\ncommand = "old_python"\nargs = [\n  "old.py"\n]\n\n'
            '[[notify]] # inline comment on array-of-tables\ncommand = ["say", "done"]\n\n'
            '[projects."/tmp/demo"] # trusted project\ntrust_level = "trusted"\n'
        )
        with open(os.path.join(td, '.codex', 'config.toml'), 'w', encoding='utf-8') as f:
            f.write(tricky_toml)

        r1 = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path)
        assert r1['ok'] and r1['changedAny'] is True, f'First sync failed: {r1}'
        assert len(r1['targets']) == 9

        # Second sync must be 100% idempotent
        r2 = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path)
        assert r2['ok'] and r2['changedAny'] is False, f'Second sync was not idempotent: {r2}'

        with open(os.path.join(td, '.gemini', 'config', 'mcp_config.json'), encoding='utf-8') as f:
            agy_cfg = json.load(f)
        assert SERVER_NAME in agy_cfg['mcpServers']
        assert agy_cfg['mcpServers'][SERVER_NAME]['args'][:3] == ['-I', '-X', 'utf8']

        with open(os.path.join(td, '.cursor', 'mcp.json'), encoding='utf-8') as f:
            cursor_cfg = json.load(f)
        assert SERVER_NAME in cursor_cfg['mcpServers']

        with open(os.path.join(td, '.codebuddy', '.mcp.json'), encoding='utf-8') as f:
            cb_cfg = json.load(f)
        assert cb_cfg['mcpServers'][SERVER_NAME]['type'] == 'stdio'
        assert cb_cfg['mcpServers'][SERVER_NAME]['env'] == {}

        with open(os.path.join(td, '.qoder', 'settings.json'), encoding='utf-8') as f:
            qd_cfg = json.load(f)
        assert qd_cfg['model'] == 'qwen3-coder' and qd_cfg['hooks'] == {'pre': []}
        assert 'his' in qd_cfg['mcpServers'] and SERVER_NAME in qd_cfg['mcpServers']

        with open(os.path.join(td, '.codex', 'config.toml'), encoding='utf-8') as f:
            codex_txt = f.read()
        assert '[[notify]]' in codex_txt and '[projects."/tmp/demo"]' in codex_txt
        assert 'old_python' not in codex_txt

    # 2. `--orca-managed` writes ONLY Antigravity & Gemini CLI
    with tempfile.TemporaryDirectory() as td:
        for d in ('.gemini', '.claude', '.codex', '.cursor', '.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'):
            os.makedirs(os.path.join(td, d), exist_ok=True)
        r_orca = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, orca_managed=True)
        assert r_orca['ok'] and r_orca['changedAny'] is True
        assert os.path.isfile(os.path.join(td, '.gemini', 'config', 'mcp_config.json'))
        assert os.path.isfile(os.path.join(td, '.gemini', 'settings.json'))
        for untouched in (
            '.claude.json',
            os.path.join('.codex', 'config.toml'),
            os.path.join('.cursor', 'mcp.json'),
            os.path.join('.workbuddy', 'mcp.json'),
            os.path.join('.workbuddy-ai', 'mcp.json'),
            os.path.join('.codebuddy', '.mcp.json'),
            os.path.join('.qoder', 'settings.json'),
        ):
            assert not os.path.exists(os.path.join(td, untouched)), f'Should not touch {untouched}'

    # 3. `--targets` scoping + mutual exclusion + invalid target rejection
    with tempfile.TemporaryDirectory() as td:
        for d in ('.gemini', '.claude', '.workbuddy', '.qoder'):
            os.makedirs(os.path.join(td, d), exist_ok=True)
        r_sub = sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, targets='workbuddy,qoder')
        assert r_sub['ok'] and r_sub['changedAny'] is True
        assert os.path.isfile(os.path.join(td, '.workbuddy', 'mcp.json'))
        assert os.path.isfile(os.path.join(td, '.qoder', 'settings.json'))
        assert not os.path.exists(os.path.join(td, '.claude.json'))

        assert not sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, orca_managed=True, targets='qoder')['ok']
        assert not sync_all_targets(td, python_cmd=sys.executable, server_script=script_path, targets='bad-target')['ok']

    print('REGISTER_MCP_SELFTEST_OK')
    return 0


def main():
    p = argparse.ArgumentParser(description='Idempotently register `his-remote-ops` stdio MCP server')
    p.add_argument('--home', default=os.path.expanduser('~'), help='Target user home directory')
    p.add_argument('--python-cmd', help='Override Python executable path')
    p.add_argument('--server-script', help='Override mcp_server.py path')
    p.add_argument('--orca-managed', action='store_true', help='Only write file-based configs not already delivered by Orca host MCP list (Antigravity/Gemini)')
    p.add_argument('--targets', help=f'Comma-separated target subset ({",".join(VALID_TARGETS)})')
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

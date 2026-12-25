#!/usr/bin/env python3
"""Zero-dependency cross-platform stdio MCP Server (`his-remote-ops`) for ToDesk hospital ops.

Provides high-level, credential-isolated, dual-channel (lossless clipboard / macOS QRUN +
native OS OCR fallback) tools so any AI agent (Claude, Codex, Antigravity, OpenCode, Grok,
etc. on macOS or Windows) can troubleshoot hospital environments over ToDesk Remote Terminal
in a single tool call.

Tools exposed:
  1. todesk_status            Read-only ToDesk window preflight (with AXActivationPoint) + .md inspect
  2. todesk_loki_query        One-shot Grafana/Loki auth + LogQL query (supports Chinese keywords)
  3. todesk_pg_readonly       One-shot read-only PG v3 query (Python 3 -> Node.js automatic fallback)
  4. todesk_nacos_get         One-shot Nacos namespace/config inspection (auto-masks YAML secrets)
  5. todesk_skywalking_query  One-shot SkyWalking 8.x GraphQL query (services/error traces/span detail)
  6. todesk_fetch_file        Lossless small-file pull over clipboard (Base64 + SHA-256 + size/path guard)
  7. todesk_exec_powershell   Universal PowerShell 5.1 escape hatch (+ passive capture + utf8_native)
  8. todesk_cleanup           Wipe remote `$global:*` session tokens/headers and verify LEFT=0
  9. todesk_dismiss_disconnect_dialog  Safely dismiss embedded ToDesk disconnect modal inside a terminal window
"""
import base64
import collections
import concurrent.futures
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import hospital_env_runner as env_runner  # noqa: E402
import native_ocr  # noqa: E402
import pscheck  # noqa: E402
import todesk_exec  # noqa: E402

SERVER_NAME = 'his-remote-ops'
SERVER_VERSION = '2.2.0'
SUPPORTED_PROTOCOLS = ('2025-06-18', '2025-03-26', '2024-11-05')
DEFAULT_PROTOCOL = '2024-11-05'

CLEANUP_TEMPLATE = os.path.join(os.path.dirname(SCRIPT_DIR), 'templates', 'cred_cleanup.ps1')
BUILD_PG_SCRIPT = os.path.join(SCRIPT_DIR, 'build_pg_probe.py')

DEFAULT_FETCH_MAX_BYTES = 262144  # 256 KB
HARD_FETCH_MAX_BYTES = 524288     # 512 KB

NATIVE_UTF8_CMD_RE = re.compile(
    r'(?<![A-Za-z0-9_-])(?:node(?:\.exe)?|python3?(?:\.exe)?|py(?:\.exe)?|curl(?:\.exe)?)(?![A-Za-z0-9_-])',
    re.IGNORECASE,
)

BLOCKED_FETCH_DIR_SEGMENTS = frozenset({'.ssh', '.aws', '.kube', '.gnupg'})
BLOCKED_FETCH_EXTENSIONS = frozenset({
    '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.ppk', '.kdbx', '.ovpn',
})
BLOCKED_FETCH_BASENAMES = frozenset({
    'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
    '.env', '.netrc', '_netrc', '.pgpass',
    'credentials.json', 'secrets.json', 'secrets.yml', 'secrets.yaml',
    'sam', 'ntds.dit', 'shadow',
})

SECRET_LINE_MASK_RE = re.compile(
    r'(?im)^([^\r\n]*?(?:password|passwd|secret|token|access[-_]?key|private[-_]?key|'
    r'api[-_]?key|app[-_]?secret|sm4[-_]?key|aes[-_]?key|sign[-_]?key|jwt[-_]?key)\s*[:=]\s*).*$'
)

MAX_PROCESS_SECRETS = 256
MAX_FUZZY_SECRET_LEN = 128

PLACEHOLDER_SECRET_WORDS = frozenset({
    'none', 'null', 'nil', 'n/a', 'na', 'true', 'false', '无', '暂无', '空',
    '-', '--', '---', '***', '***redacted***', 'your_password', 'your-password',
    'changeme', 'todo', 'tbd', 'unknown', 'empty', 'undefined',
})

COMMON_SYSTEM_WORDS = frozenset({
    'system', 'public', 'server', 'status', 'select', 'insert', 'update', 'delete',
    'create', 'return', 'result', 'object', 'string', 'number', 'config', 'docker',
    'oracle', 'client', 'master', 'branch', 'window', 'screen', 'target', 'source',
    'header', 'footer', 'record', 'detail', 'report', 'script', 'module', 'plugin',
    'logger', 'router', 'helper', 'worker', 'driver', 'postgresql', 'powershell',
    'application', 'connection', 'localhost', 'exception', 'production', 'development',
    'datasource', 'skywalking', 'authorized', 'password', 'username', 'database',
    'service', 'default', 'timeout', 'success', 'failure', 'warning', 'message',
    'command', 'session', 'channel', 'process', 'network', 'request', 'response',
    'content', 'version', 'running', 'stopped', 'pending', 'enabled', 'disabled',
    'cleanup', 'testing', 'staging', 'primary', 'replica', 'cluster', 'namespace',
})

PROTECTED_STRUCTURAL_KEYS = frozenset({
    'ok', 'stage', 'error_code', 'errorCode', 'transport_used', 'backend_used',
    'backend_reason', 'fallback_from', 'fallback_reason', 'ocrEngine', 'hostOs',
    'sha256', 'remoteSha256', 'supportedTransports', 'supportedBackends',
    'deliveryMethod', 'effectState', 'unverifiableReason', 'reason', 'offScreenState',
    'window_id', 'windowId', 'pid', 'ocrOk', 'endMarkerSeen', 'passivePolls',
    'delivery_verified', 'chunkCount', 'disconnectedDialogDetected', 'connected',
    'dismissed', 'clickPerformed', 'windowClosedAfterDismiss', 'ready',
    'screenCaptureAccess', 'accessibilityAccess', 'screenLocked', 'exitCode',
    'bytes', 'redacted', 'passiveCaptureOnly', 'hasSecret', 'readback_used',
    'sslModeRequested', 'pgErrorCode',
})

# Directional OCR lookalike map (NO backslash inside character classes; NO global re.IGNORECASE)
_OCR_CONFUSABLES = {
    '0': r'[0Oo]', 'O': r'[0Oo]', 'o': r'[0Oo]',
    '1': r'[1lI|!]', 'l': r'[1lI|!]', 'I': r'[1lI|!]', '|': r'[1lI|!]', '!': r'[1lI|!]',
    '2': r'[2zZ]', 'z': r'[2zZ]', 'Z': r'[2zZ]',
    '5': r'[5Ss]', 'S': r'[5Ss]', 's': r'[5Ss]',
    '6': r'[6b]', 'b': r'[6bB]',
    '8': r'[8B]', 'B': r'[8Bb]',
    '9': r'[9gq]', 'g': r'[9gGq]', 'G': r'[9gGq]', 'q': r'[9gqQ]', 'Q': r'[9gqQ]',
}


def _is_placeholder_secret(value):
    if not isinstance(value, str):
        return True
    s = value.strip()
    if len(s) < 2:
        return True
    if s.lower() in PLACEHOLDER_SECRET_WORDS:
        return True
    if set(s) <= {'*', '-', '_', '.', ' '}:
        return True
    return False


def _compile_ocr_fuzzy_pattern(sec):
    """Compile a linear-time (zero ReDoS) OCR-lookalike regex for eligible secrets.

    False-positive guards (P1-5 / P2-3):
      - `len < 6` or `len > 128`: exact-only (returns None; never truncates >128).
      - `sec.lower() in COMMON_SYSTEM_WORDS | PLACEHOLDER_SECRET_WORDS`: exact-only.
      - Pure digits require `len >= 10`.
      - Pure letters require `len >= 8` (blocks 6-7 char TitleCase words like `System`/`Public`/`Server`/`Status`/`Select`).
      - Length `6..7` requires at least 1 digit or 1 symbol, plus alnum word boundaries.
      - Optional `' ?'` inserted ONLY between two non-space chars when `len >= 8` and `>= 2` char classes.
    Returns `(compiled_regex, allow_space_slack)` or `None`.
    """
    if not isinstance(sec, str) or len(sec) < 6 or len(sec) > MAX_FUZZY_SECRET_LEN:
        return None
    low = sec.lower()
    if low in COMMON_SYSTEM_WORDS or low in PLACEHOLDER_SECRET_WORDS:
        return None

    has_lower = any('a' <= ch <= 'z' for ch in sec)
    has_upper = any('A' <= ch <= 'Z' for ch in sec)
    has_digit = any('0' <= ch <= '9' for ch in sec)
    has_sym = any((not ch.isalnum() and not ch.isspace()) for ch in sec)
    is_pure_alpha = all(ch.isalpha() for ch in sec)
    is_pure_digit = all(ch.isdigit() for ch in sec)
    num_classes = int(has_lower) + int(has_upper) + int(has_digit) + int(has_sym)

    if is_pure_digit:
        if len(sec) < 10:
            return None
    elif is_pure_alpha:
        if len(sec) < 8:
            return None
    elif len(sec) in (6, 7):
        if not (has_digit or has_sym):
            return None

    allow_space_slack = (len(sec) >= 8 and num_classes >= 2)
    parts = []
    for idx, ch in enumerate(sec):
        if idx > 0 and allow_space_slack and (not sec[idx - 1].isspace()) and (not ch.isspace()):
            parts.append(' ?')
        if ch in _OCR_CONFUSABLES:
            parts.append(_OCR_CONFUSABLES[ch])
        elif ch.isascii() and ch.isalpha():
            parts.append(f'[{ch.lower()}{ch.upper()}]')
        else:
            parts.append(re.escape(ch))

    prefix = ''
    suffix = ''
    if len(sec) <= 9 or is_pure_alpha or is_pure_digit:
        if sec[0].isalnum():
            prefix = r'(?<![A-Za-z0-9_])'
        if sec[-1].isalnum():
            suffix = r'(?![A-Za-z0-9_])'

    try:
        return re.compile(prefix + ''.join(parts) + suffix), allow_space_slack
    except re.error:
        return None


class ProcessSecretRegistry:
    """Thread-safe, memory-only (zero disk/log) LRU cache of secrets loaded in this MCP server process."""

    def __init__(self, max_entries=MAX_PROCESS_SECRETS):
        self._lock = threading.Lock()
        self._max_entries = max(16, int(max_entries))
        self._entries = collections.OrderedDict()

    def register(self, secrets_iter, min_len=4):
        if not secrets_iter:
            return
        if isinstance(secrets_iter, str):
            secrets_iter = [secrets_iter]
        with self._lock:
            for raw in secrets_iter:
                if not isinstance(raw, str) or len(raw) < min_len:
                    continue
                if _is_placeholder_secret(raw):
                    continue
                if raw in self._entries:
                    self._entries.move_to_end(raw)
                else:
                    self._entries[raw] = _compile_ocr_fuzzy_pattern(raw)
                    while len(self._entries) > self._max_entries:
                        self._entries.popitem(last=False)

    def snapshot(self):
        with self._lock:
            items = list(self._entries.items())
        items.sort(key=lambda kv: len(kv[0]), reverse=True)
        return items

    def clear(self):
        with self._lock:
            self._entries.clear()

    def __len__(self):
        with self._lock:
            return len(self._entries)


_PROCESS_SECRET_REGISTRY = ProcessSecretRegistry()


def clear_process_secret_cache():
    """Clear the in-memory process secret redaction registry (for test isolation)."""
    _PROCESS_SECRET_REGISTRY.clear()


def ps_ascii_string_expr(text):
    """Encode arbitrary UTF-8 string (including Chinese) into a pure-ASCII PowerShell expression."""
    if text == '':
        return "''"
    chunks = []
    ascii_buf = []

    def flush_ascii():
        if ascii_buf:
            s = ''.join(ascii_buf).replace("'", "''")
            chunks.append(f"'{s}'")
            ascii_buf.clear()

    for ch in text:
        code = ord(ch)
        if 32 <= code <= 126:
            ascii_buf.append(ch)
        elif ch == '\n':
            flush_ascii()
            chunks.append('[char]10')
        elif ch == '\r':
            flush_ascii()
            chunks.append('[char]13')
        elif ch == '\t':
            flush_ascii()
            chunks.append('[char]9')
        elif code <= 0xFFFF:
            flush_ascii()
            chunks.append(f'[char]0x{code:04x}')
        else:
            flush_ascii()
            u16 = ch.encode('utf-16-le')
            lo = int.from_bytes(u16[0:2], 'little')
            hi = int.from_bytes(u16[2:4], 'little')
            chunks.append(f'([string][char]0x{lo:04x}+[char]0x{hi:04x})')
    flush_ascii()
    return chunks[0] if len(chunks) == 1 else '(' + ' + '.join(chunks) + ')'


def resolve_utf8_native(script, explicit=None):
    """Enable UTF-8 native process encoding explicitly or automatically when script invokes node/python/curl."""
    if explicit is not None:
        return bool(explicit)
    return bool(NATIVE_UTF8_CMD_RE.search(script or ''))


def collect_secrets_from_md(env_md_path):
    secrets_list = []
    if env_md_path and os.path.isfile(os.path.expanduser(env_md_path)):
        try:
            svcs = env_runner.parse_hospital_env_md(os.path.expanduser(env_md_path))
            for v in svcs.values():
                sec = v.get('secret', '')
                if sec and len(sec) >= 2 and not _is_placeholder_secret(sec):
                    secrets_list.append(sec)
        except Exception:
            pass
    if secrets_list:
        _PROCESS_SECRET_REGISTRY.register(secrets_list, min_len=4)
    return secrets_list


def redact_text(text, secrets_list=None):
    if not text:
        return ''
    out = str(text)
    merged = {}
    for sec, compiled in _PROCESS_SECRET_REGISTRY.snapshot():
        merged[sec] = compiled
    for sec in (secrets_list or []):
        if isinstance(sec, str) and len(sec) >= 2 and not _is_placeholder_secret(sec):
            if sec not in merged:
                merged[sec] = _compile_ocr_fuzzy_pattern(sec)

    ordered = sorted(merged.items(), key=lambda kv: len(kv[0]), reverse=True)

    # Pass 1: exact matches (longest first)
    for sec, _compiled in ordered:
        if sec in out:
            out = out.replace(sec, '***REDACTED***')

    # Pass 2: linear OCR-lookalike fuzzy matches (longest first)
    for sec, compiled in ordered:
        if compiled is None:
            continue
        pat, allow_space_slack = compiled
        if allow_space_slack:
            sec_len = len(sec)
            out = pat.sub(
                lambda m, sl=sec_len: '***REDACTED***' if (len(m.group(0)) - sl) <= 2 else m.group(0),
                out,
            )
        else:
            out = pat.sub('***REDACTED***', out)

    out = re.sub(r'(?i)(Authorization\s*[:=]\s*(?:Basic|Bearer)\s+)[A-Za-z0-9._+/=-]{6,}', r'\1***REDACTED***', out)
    out = re.sub(r'(?i)(accessToken=)[^&\s\'"]+', r'\1***REDACTED***', out)
    # Scrub accidental command-not-found echo if a secret was ever pasted onto a raw prompt
    out = re.sub(r"(?m)^[^\r\n]*is not recognized as the name of a cmdlet[^\r\n]*$", '[REDACTED_CMD_NOT_FOUND_LINE]', out)
    return out


def redact_text_lines(text, secrets_list=None):
    """Apply both known-secret + process-cache fuzzy redaction and generic key/password line masking."""
    scrubbed = redact_text(text, secrets_list)
    return SECRET_LINE_MASK_RE.sub(r'\1***REDACTED***', scrubbed)


def scrub_payload_recursive(obj, secrets_list=None):
    """Recursively scrub all string values in an MCP tool result dict/list, skipping structural keys."""
    if isinstance(obj, str):
        return redact_text(obj, secrets_list)
    if isinstance(obj, list):
        return [scrub_payload_recursive(item, secrets_list) for item in obj]
    if isinstance(obj, tuple):
        return [scrub_payload_recursive(item, secrets_list) for item in obj]
    if isinstance(obj, dict):
        cleaned = {}
        for k, v in obj.items():
            if k in PROTECTED_STRUCTURAL_KEYS:
                cleaned[k] = v
            else:
                cleaned[k] = scrub_payload_recursive(v, secrets_list)
        return cleaned
    return obj


def extract_clean_ocr_block(ocr_text, run_tag=None):
    """If OCR text contains `BEGIN <tag>`, trim noisy base64 paste lines above `BEGIN`."""
    if not ocr_text:
        return '', False
    lines = ocr_text.splitlines()
    begin_idx = None
    has_end = False
    for idx, ln in enumerate(lines):
        if run_tag:
            if f'BEGIN {run_tag}' in ln:
                begin_idx = idx
                has_end = False
            elif f'END {run_tag}' in ln:
                has_end = True
        else:
            if re.search(r'\bBEGIN\s+\d{4,6}\b', ln):
                begin_idx = idx
                has_end = False
            elif re.search(r'\bEND\s+\d{4,6}\b', ln):
                has_end = True
    if begin_idx is not None:
        lines = lines[begin_idx:]
    return '\n'.join(lines).strip(), has_end


def _ensure_private_capture_dir():
    artifact_dir = os.path.join(tempfile.gettempdir(), f'dfhis-remote-ops-{os.getuid() if hasattr(os, "getuid") else "win"}')
    os.makedirs(artifact_dir, mode=0o700, exist_ok=True)
    if os.name != 'nt':
        try:
            os.chmod(artifact_dir, 0o700)
        except OSError:
            pass
    # Prune any leftover debug captures older than 5 minutes (zero PHI retention)
    now = time.time()
    try:
        for fn in os.listdir(artifact_dir):
            fp = os.path.join(artifact_dir, fn)
            if os.path.isfile(fp) and (now - os.path.getmtime(fp)) > 300:
                try:
                    os.remove(fp)
                except OSError:
                    pass
    except OSError:
        pass
    return artifact_dir


def _cleanup_capture_files(files_to_remove):
    for fp in files_to_remove:
        if fp and os.path.isfile(fp):
            try:
                os.remove(fp)
            except OSError:
                pass


def _make_run_tag():
    return time.strftime('%H%M%S') + f'{secrets.randbelow(90) + 10}'


def _make_capture_prefix(prefix_tag):
    artifact_dir = _ensure_private_capture_dir()
    stamp = (
        time.strftime('%Y%m%d_%H%M%S')
        + f'_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(4)}'
    )
    return os.path.join(artifact_dir, f'{prefix_tag}_{stamp}')


def compute_ocr_subprocess_timeout(ps1_content, wait_ms=5000, secret_value=None):
    """Dynamic subprocess timeout >= worst lock wait + secret handshake + chunked paste + remote wait."""
    wait_int = max(0, int(wait_ms))
    desktop_lock_to = todesk_exec._get_desktop_ops_lock_timeout_sec()
    try:
        payload_bytes = ps1_content.encode('utf-8') if isinstance(ps1_content, str) else bytes(ps1_content or b'')
        est_units = todesk_exec.build_ps_delivery_units(payload_bytes)['unit_count']
    except Exception:
        est_units = 10
    return max(
        90,
        int(desktop_lock_to) + (16 if secret_value else 0) + max(4, int(est_units) * 2) + (wait_int // 1000) + 15,
    )


def _make_disconnect_result(transport_used, backend_used, window_id, disc_info, secrets_to_scrub=None):
    return {
        'ok': False,
        'stage': 'session_disconnected',
        'error_code': 'TODESK_SESSION_DISCONNECTED',
        'disconnectedDialogDetected': True,
        'delivery_verified': False,
        'transport_used': transport_used,
        'backend_used': backend_used,
        **(({'window_id': int(window_id)}) if window_id is not None else {}),
        'matchedDialogText': redact_text((disc_info or {}).get('matchedMessage', ''), secrets_to_scrub),
        'error': 'TODESK_SESSION_DISCONNECTED: ToDesk disconnect modal detected on target terminal window.',
        'actionHint': '请先调用 todesk_dismiss_disconnect_dialog 清理内嵌断连弹窗，再重新连接远程终端。',
    }


def _background_capture_and_ocr(
    pid,
    window_id,
    session_id,
    secrets_to_scrub=None,
    expect_end_marker=True,
    run_tag=None,
    max_passive_polls=3,
    initial_wait_ms=0,
    baseline=None,
    command_text='',
    driver_unverifiable=False,
    secret_bearing=False,
    verify_delivery=False,
):
    """Capture a single ToDesk terminal window via `cua-driver` background screenshot and run native OCR.

    Runs completely OUTSIDE `desktop_ops_lock`. Always removes all temporary PNGs in `finally`.
    Enforces disconnect modal detection and 3-priority delivery-effect verification (eliminates false-positive ok:true).
    """
    secrets_to_scrub = list(secrets_to_scrub or [])
    out_prefix = _make_capture_prefix('bgcap')
    created_pngs = []

    def _capture_and_ocr_once(suffix_tag):
        prefix = out_prefix if not suffix_tag else f'{out_prefix}_{suffix_tag}'
        term_png = f'{prefix}_term.png'
        big_png = f'{prefix}_term_big.png'
        created_pngs.extend([term_png, big_png])
        todesk_exec.cua_background_capture_png(
            pid=pid,
            window_id=window_id,
            session_id=session_id,
            term_png=term_png,
            big_png=big_png,
            secrets_to_scrub=secrets_to_scrub,
        )
        target_img = big_png if os.path.isfile(big_png) else term_png
        return native_ocr.recognize_image(target_img)

    try:
        polls = 0
        ocr = {'ok': False, 'engine': 'unknown', 'text': '', 'boxes': []}
        cleaned_text = ''
        has_end = False

        total_attempts = 1 + (max_passive_polls if expect_end_marker else 0)
        for attempt in range(total_attempts):
            wait_this = int(initial_wait_ms) if attempt == 0 else 2500
            if wait_this > 0:
                time.sleep(wait_this / 1000.0)
            try:
                ocr = _capture_and_ocr_once('' if attempt == 0 else f'p{attempt}')
            except Exception as exc:
                if attempt == 0:
                    return {
                        'ok': False,
                        'stage': 'background_capture',
                        'transport_used': 'ocr',
                        'backend_used': 'cua_background',
                        'window_id': int(window_id),
                        'delivery_verified': False,
                        'error': redact_text(str(exc), secrets_to_scrub),
                    }
                break

            disc = todesk_exec.detect_disconnect_dialog(ocr.get('text', ''), ocr_boxes=ocr.get('boxes'))
            if disc.get('detected'):
                return _make_disconnect_result('ocr', 'cua_background', window_id, disc, secrets_to_scrub)

            cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)
            if attempt > 0:
                polls = attempt
            if not expect_end_marker or has_end:
                break

        # Delivery-effect verification whenever verify_delivery=True (even if baseline is None) or baseline present
        effect_state = None
        delivery_verified = None
        if verify_delivery or baseline is not None:
            eff = todesk_exec.evaluate_delivery_effect(
                baseline=baseline,
                post_ocr=ocr,
                run_tag=run_tag,
                expect_end_marker=expect_end_marker,
                command_text=command_text,
                driver_unverifiable=driver_unverifiable,
            )
            if eff['effect_state'] == 'no_effect':
                # Mandatory >= 600ms confirmation re-capture before declaring zero-injection `no_effect`
                time.sleep(todesk_exec.DELIVERY_NO_EFFECT_RECHECK_SEC)
                try:
                    ocr_re = _capture_and_ocr_once('recheck')
                    ocr = ocr_re
                    cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)
                    eff = todesk_exec.evaluate_delivery_effect(
                        baseline=baseline,
                        post_ocr=ocr,
                        run_tag=run_tag,
                        expect_end_marker=expect_end_marker,
                        command_text=command_text,
                        driver_unverifiable=driver_unverifiable,
                    )
                except Exception:
                    pass

            effect_state = eff['effect_state']
            delivery_verified = bool(eff.get('delivery_verified', False))
            safe_text = redact_text(cleaned_text or ocr.get('text', ''), secrets_to_scrub)
            ocr_ok = bool(ocr.get('ok'))

            if effect_state == 'disconnected':
                return _make_disconnect_result('ocr', 'cua_background', window_id, eff.get('disconnect'), secrets_to_scrub)
            if effect_state == 'no_effect':
                return {
                    'ok': False,
                    'stage': 'delivery_no_effect',
                    'error_code': 'DELIVERY_NO_EFFECT',
                    'effectState': 'no_effect',
                    'delivery_verified': False,
                    'transport_used': 'ocr',
                    'backend_used': 'cua_background',
                    'window_id': int(window_id),
                    'ocrOk': ocr_ok,
                    'ocrEngine': ocr.get('engine', 'unknown'),
                    'endMarkerSeen': has_end,
                    'passivePolls': polls,
                    'terminalText': safe_text,
                    'error': 'DELIVERY_NO_EFFECT: Screen OCR remained identical before and after background delivery (input likely swallowed).',
                }
            if effect_state == 'unverifiable':
                return {
                    'ok': False,
                    'stage': 'delivery_unverifiable',
                    'error_code': 'DELIVERY_UNVERIFIABLE',
                    'effectState': 'unverifiable',
                    'unverifiableReason': eff.get('reason', 'unverifiable'),
                    'delivery_verified': False,
                    'transport_used': 'ocr',
                    'backend_used': 'cua_background',
                    'window_id': int(window_id),
                    'ocrOk': ocr_ok,
                    'ocrEngine': ocr.get('engine', 'unknown'),
                    'endMarkerSeen': has_end,
                    'passivePolls': polls,
                    'terminalText': safe_text,
                    'error': (
                        f"DELIVERY_UNVERIFIABLE ({eff.get('reason', 'unverifiable')}): "
                        'Delivery outcome could not be verified cleanly; refusing automatic replay to prevent duplicate execution.'
                    ),
                }

        safe_text = redact_text(cleaned_text or ocr.get('text', ''), secrets_to_scrub)
        ocr_ok = bool(ocr.get('ok'))
        out_ok = {
            'ok': True,
            'transport_used': 'ocr',
            'backend_used': 'cua_background',
            'window_id': int(window_id),
            'ocrOk': ocr_ok,
            'ocrEngine': ocr.get('engine', 'unknown'),
            'endMarkerSeen': has_end,
            'passivePolls': polls,
            'terminalText': safe_text,
        }
        if delivery_verified is not None:
            out_ok['delivery_verified'] = delivery_verified
        if effect_state:
            out_ok['effectState'] = effect_state
        return out_ok
    finally:
        _cleanup_capture_files(created_pngs)


def _passive_capture_and_ocr(
    window_title=None,
    window_id=None,
    secrets_to_scrub=None,
    expect_end_marker=True,
    run_tag=None,
    max_passive_polls=3,
    initial_wait_ms=0,
    secret_bearing=False,
):
    """Capture the current ToDesk terminal window passively (zero clicks/keystrokes) and OCR it."""
    secrets_to_scrub = list(secrets_to_scrub or [])
    out_prefix = _make_capture_prefix('passive')
    created_pngs = []

    try:
        polls = 0
        target_img = None
        ocr = {'ok': False, 'engine': 'unknown', 'text': '', 'boxes': []}
        cleaned_text = ''
        has_end = False

        total_attempts = 1 + (max_passive_polls if expect_end_marker else 0)
        for attempt in range(total_attempts):
            wait_this = int(initial_wait_ms) if attempt == 0 else 2500
            prefix = out_prefix if attempt == 0 else f'{out_prefix}_p{attempt}'
            cap_cmd = [
                sys.executable, '-I', '-X', 'utf8',
                os.path.join(SCRIPT_DIR, 'todesk_exec.py'),
                'capture', prefix, '--auto-window', '--wait-ms', str(max(0, wait_this)),
            ]
            if window_id is not None:
                cap_cmd.extend(['--window-id', str(int(window_id))])
            if window_title:
                cap_cmd.extend(['--window-title', str(window_title)])
            cap_env = todesk_exec.build_subprocess_env(window_id=window_id)
            cap_res = subprocess.run(
                cap_cmd,
                env=cap_env,
                capture_output=True,
                encoding='utf-8',
                errors='replace',
                timeout=max(25, (wait_this // 1000) + 20),
            )
            created_pngs.extend([f'{prefix}_term.png', f'{prefix}_term_big.png'])
            if cap_res.returncode != 0:
                if attempt == 0:
                    err_msg = redact_text((cap_res.stderr or cap_res.stdout).strip(), secrets_to_scrub)
                    _cleanup_capture_files(created_pngs)
                    return {
                        'ok': False,
                        'stage': 'passive_capture',
                        'transport_used': 'ocr',
                        'error': err_msg or f'todesk_exec capture exited with code {cap_res.returncode}',
                    }
                break
            p_big = f'{prefix}_term_big.png'
            p_raw = f'{prefix}_term.png'
            target_img = p_big if os.path.isfile(p_big) else p_raw
            ocr = native_ocr.recognize_image(target_img)
            disc = todesk_exec.detect_disconnect_dialog(ocr.get('text', ''), ocr_boxes=ocr.get('boxes'))
            if disc.get('detected'):
                _cleanup_capture_files(created_pngs)
                return _make_disconnect_result('ocr', 'foreground', window_id, disc, secrets_to_scrub)
            cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)
            if attempt > 0:
                polls = attempt
            if not expect_end_marker or has_end:
                break

        safe_text = redact_text(cleaned_text or ocr.get('text', ''), secrets_to_scrub)
        ocr_ok = bool(ocr.get('ok'))
        if ocr_ok or secret_bearing:
            _cleanup_capture_files(created_pngs)
        return {
            'ok': True,
            'transport_used': 'ocr',
            'ocrOk': ocr_ok,
            'ocrEngine': ocr.get('engine', 'unknown'),
            'endMarkerSeen': has_end,
            'passivePolls': polls,
            'terminalText': safe_text,
            **(({'window_id': int(window_id)}) if window_id is not None else {}),
            **(({'debugScreenshotPath': target_img}) if (not ocr_ok and not secret_bearing and target_img) else {}),
        }
    except Exception:
        _cleanup_capture_files(created_pngs)
        raise


def _execute_ps_ocr_only(
    ps1_content,
    secret_value=None,
    window_title=None,
    window_id=None,
    wait_ms=5000,
    activate=True,
    secrets_to_scrub=None,
    expect_end_marker=True,
    run_tag=None,
    max_passive_polls=3,
    utf8_native=False,
):
    """Foreground OCR path: paste PowerShell via Cmd+V/Ctrl+V (single or chunked) -> screenshot -> native OS OCR."""
    secrets_to_scrub = list(secrets_to_scrub or [])
    secret_bearing = bool(secret_value)
    out_prefix = _make_capture_prefix('cap')
    created_pngs = []
    keep_debug_png = False

    try:
        with tempfile.TemporaryDirectory() as td:
            ps1_path = os.path.join(td, 'probe.ps1')
            with open(ps1_path, 'w', encoding='ascii', newline='\n') as f:
                f.write(ps1_content)

            wait_int = max(0, int(wait_ms))
            cmd = [
                sys.executable, '-I', '-X', 'utf8',
                os.path.join(SCRIPT_DIR, 'todesk_exec.py'),
                'run-ps', ps1_path, out_prefix,
                '--auto-window', '--wait-ms', str(wait_int),
                '--transport', 'ocr',
                '--backend', 'foreground',
            ]
            if activate:
                cmd.append('--activate')
            if window_id is not None:
                cmd.extend(['--window-id', str(int(window_id))])
            if window_title:
                cmd.extend(['--window-title', str(window_title)])
            if utf8_native:
                cmd.append('--utf8-native')

            env = todesk_exec.build_subprocess_env(window_id=window_id)
            if secret_value:
                env['_DFHIS_MCP_SEC'] = secret_value
                cmd.extend(['--secret-env', '_DFHIS_MCP_SEC'])

            proc_timeout = compute_ocr_subprocess_timeout(ps1_content, wait_ms=wait_int, secret_value=secret_value)
            res = subprocess.run(cmd, env=env, capture_output=True, encoding='utf-8', errors='replace', timeout=proc_timeout)
            created_pngs.extend([f'{out_prefix}_term.png', f'{out_prefix}_term_big.png'])
            if res.returncode != 0:
                raw_err = (res.stderr or res.stdout).strip()
                err_msg = redact_text(raw_err, secrets_to_scrub)
                stage_m = re.search(r'\bSTAGE=([a-z0-9_]+)\b', raw_err)
                stage_val = stage_m.group(1) if stage_m else 'todesk_exec'
                out_err = {
                    'ok': False,
                    'stage': stage_val,
                    'transport_used': 'ocr',
                    'backend_used': 'foreground',
                    'delivery_verified': False,
                    **(({'window_id': int(window_id)}) if window_id is not None else {}),
                    'error': err_msg or f'todesk_exec exited with code {res.returncode}',
                }
                if stage_val == 'session_disconnected' or 'TODESK_SESSION_DISCONNECTED' in raw_err:
                    out_err['stage'] = 'session_disconnected'
                    out_err['error_code'] = 'TODESK_SESSION_DISCONNECTED'
                    out_err['disconnectedDialogDetected'] = True
                    out_err['actionHint'] = '请先调用 todesk_dismiss_disconnect_dialog 清理内嵌断连弹窗，再重新连接远程终端。'
                elif stage_val == 'secret_handshake_timeout':
                    out_err['error_code'] = 'SECRET_PROMPT_NOT_READY'
                elif stage_val == 'secret_handshake_failed':
                    out_err['error_code'] = 'SECRET_PROMPT_ERROR'
                elif stage_val == 'secret_load_timeout':
                    out_err['error_code'] = 'SECRET_LOAD_UNCONFIRMED'
                elif stage_val == 'secret_load_failed':
                    out_err['error_code'] = 'TD_SEC_EMPTY_INPUT' if 'TD_SEC_EMPTY_INPUT' in raw_err else 'SECRET_LOAD_FAILED'
                elif stage_val == 'target_window_occluded':
                    out_err['error_code'] = 'TARGET_WINDOW_OCCLUDED'
                elif stage_val == 'raise_window_failed':
                    out_err['error_code'] = 'TARGET_WINDOW_RAISE_FAILED'
                elif stage_val == 'chunk_delivery_interrupted':
                    out_err['error_code'] = 'CHUNK_DELIVERY_INTERRUPTED'
                return out_err

            stdout_meta = res.stdout or ''
            base_ok_m = re.search(r'\bBASELINE_OK=(true|false)\b', stdout_meta)
            base_sha_m = re.search(r'\bBASELINE_SHA256=([0-9a-f]{64})\b', stdout_meta)
            base_cnt_m = re.search(r'\bBASELINE_LINE_COUNT=(\d+)\b', stdout_meta)
            base_lh_m = re.search(r'\bBASELINE_LINE_HASHES=([0-9a-f,]*)\b', stdout_meta)
            chunk_m = re.search(r'\bCHUNK_COUNT=(\d+)\b', stdout_meta)
            fg_baseline = None
            if base_ok_m and base_ok_m.group(1) == 'true' and base_sha_m:
                lh_raw = base_lh_m.group(1) if base_lh_m else ''
                lh_list = [h for h in lh_raw.split(',') if len(h) == 12] if lh_raw else []
                fg_baseline = {
                    'ocr_ok': True,
                    'sha256': base_sha_m.group(1),
                    'lines': [],
                    'line_count': int(base_cnt_m.group(1)) if base_cnt_m else len(lh_list),
                    'line_hashes': lh_list,
                }
            fg_chunk_count = int(chunk_m.group(1)) if chunk_m else 1

        big_img = f'{out_prefix}_term_big.png'
        raw_img = f'{out_prefix}_term.png'
        target_img = big_img if os.path.isfile(big_img) else raw_img

        ocr = native_ocr.recognize_image(target_img)
        disc = todesk_exec.detect_disconnect_dialog(ocr.get('text', ''), ocr_boxes=ocr.get('boxes'))
        if disc.get('detected'):
            return _make_disconnect_result('ocr', 'foreground', window_id, disc, secrets_to_scrub)
        cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)

        def _passive_cap_fg(poll_tag, wait_ms_cap):
            poll_prefix = f'{out_prefix}_{poll_tag}'
            cap_cmd = [
                sys.executable, '-I', '-X', 'utf8',
                os.path.join(SCRIPT_DIR, 'todesk_exec.py'),
                'capture', poll_prefix, '--auto-window', '--wait-ms', str(int(wait_ms_cap)),
            ]
            if window_id is not None:
                cap_cmd.extend(['--window-id', str(int(window_id))])
            if window_title:
                cap_cmd.extend(['--window-title', str(window_title)])
            poll_env = todesk_exec.build_subprocess_env(window_id=window_id)
            cap_res = subprocess.run(cap_cmd, env=poll_env, capture_output=True, encoding='utf-8', errors='replace', timeout=25)
            created_pngs.extend([f'{poll_prefix}_term.png', f'{poll_prefix}_term_big.png'])
            if cap_res.returncode != 0:
                return None, None
            p_big = f'{poll_prefix}_term_big.png'
            p_raw = f'{poll_prefix}_term.png'
            img = p_big if os.path.isfile(p_big) else p_raw
            return img, native_ocr.recognize_image(img)

        polls = 0
        while expect_end_marker and not has_end and polls < max_passive_polls:
            polls += 1
            img_p, ocr_p = _passive_cap_fg(f'p{polls}', 2500)
            if ocr_p is None:
                break
            target_img = img_p
            ocr = ocr_p
            disc = todesk_exec.detect_disconnect_dialog(ocr.get('text', ''), ocr_boxes=ocr.get('boxes'))
            if disc.get('detected'):
                return _make_disconnect_result('ocr', 'foreground', window_id, disc, secrets_to_scrub)
            cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)

        effect_state = None
        delivery_verified = None
        if fg_baseline is not None:
            eff = todesk_exec.evaluate_delivery_effect(
                baseline=fg_baseline,
                post_ocr=ocr,
                run_tag=run_tag,
                expect_end_marker=expect_end_marker,
                command_text=ps1_content,
                driver_unverifiable=False,
            )
            if eff['effect_state'] == 'no_effect':
                img_re, ocr_re = _passive_cap_fg('recheck', int(todesk_exec.DELIVERY_NO_EFFECT_RECHECK_SEC * 1000))
                if ocr_re is not None:
                    target_img = img_re
                    ocr = ocr_re
                    cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)
                    eff = todesk_exec.evaluate_delivery_effect(
                        baseline=fg_baseline,
                        post_ocr=ocr,
                        run_tag=run_tag,
                        expect_end_marker=expect_end_marker,
                        command_text=ps1_content,
                        driver_unverifiable=False,
                    )
            effect_state = eff['effect_state']
            delivery_verified = bool(eff.get('delivery_verified', False))
            if effect_state == 'disconnected':
                return _make_disconnect_result('ocr', 'foreground', window_id, eff.get('disconnect'), secrets_to_scrub)
            if effect_state == 'no_effect':
                return {
                    'ok': False,
                    'stage': 'delivery_no_effect',
                    'error_code': 'DELIVERY_NO_EFFECT',
                    'effectState': 'no_effect',
                    'delivery_verified': False,
                    'transport_used': 'ocr',
                    'backend_used': 'foreground',
                    **(({'window_id': int(window_id)}) if window_id is not None else {}),
                    'chunkCount': fg_chunk_count,
                    'ocrOk': bool(ocr.get('ok')),
                    'ocrEngine': ocr.get('engine', 'unknown'),
                    'endMarkerSeen': has_end,
                    'passivePolls': polls,
                    'terminalText': redact_text(cleaned_text or ocr.get('text', ''), secrets_to_scrub),
                    'error': 'DELIVERY_NO_EFFECT: Foreground terminal OCR remained identical before and after delivery.',
                }
            if effect_state == 'unverifiable':
                ocr_ok_u = bool(ocr.get('ok'))
                if (not ocr_ok_u) and (not secret_bearing) and target_img and os.path.isfile(target_img):
                    keep_debug_png = True
                return {
                    'ok': False,
                    'stage': 'delivery_unverifiable',
                    'error_code': 'DELIVERY_UNVERIFIABLE',
                    'effectState': 'unverifiable',
                    'unverifiableReason': eff.get('reason', 'unverifiable'),
                    'delivery_verified': False,
                    'transport_used': 'ocr',
                    'backend_used': 'foreground',
                    **(({'window_id': int(window_id)}) if window_id is not None else {}),
                    'chunkCount': fg_chunk_count,
                    'ocrOk': ocr_ok_u,
                    'ocrEngine': ocr.get('engine', 'unknown'),
                    'endMarkerSeen': has_end,
                    'passivePolls': polls,
                    'terminalText': redact_text(cleaned_text or ocr.get('text', ''), secrets_to_scrub),
                    **(({'debugScreenshotPath': target_img}) if keep_debug_png else {}),
                    'error': (
                        f"DELIVERY_UNVERIFIABLE ({eff.get('reason', 'unverifiable')}): "
                        'Foreground delivery outcome could not be verified cleanly; refusing automatic replay.'
                    ),
                }

        safe_text = redact_text(cleaned_text or ocr.get('text', ''), secrets_to_scrub)
        ocr_ok = bool(ocr.get('ok'))
        # Fault 1 invariant: secret-bearing runs NEVER keep debug PNGs or expose debugScreenshotPath
        if (not ocr_ok) and (not secret_bearing) and target_img and os.path.isfile(target_img):
            keep_debug_png = True
        out_ok = {
            'ok': True,
            'transport_used': 'ocr',
            'backend_used': 'foreground',
            **(({'window_id': int(window_id)}) if window_id is not None else {}),
            'chunkCount': fg_chunk_count,
            'ocrOk': ocr_ok,
            'ocrEngine': ocr.get('engine', 'unknown'),
            'endMarkerSeen': has_end,
            'passivePolls': polls,
            'terminalText': safe_text,
            **(({'debugScreenshotPath': target_img}) if keep_debug_png else {}),
        }
        if delivery_verified is not None:
            out_ok['delivery_verified'] = delivery_verified
        if effect_state:
            out_ok['effectState'] = effect_state
        return out_ok
    finally:
        if keep_debug_png:
            _cleanup_capture_files([fp for fp in created_pngs if fp != target_img])
        else:
            _cleanup_capture_files(created_pngs)


def execute_ps_and_ocr(
    ps1_content,
    secret_value=None,
    window_title=None,
    window_id=None,
    backend='auto',
    wait_ms=5000,
    activate=True,
    extra_secrets=None,
    expect_end_marker=True,
    run_tag=None,
    max_passive_polls=3,
    transport='auto',
    utf8_native=False,
    max_chars=todesk_exec.DEFAULT_MAX_CHARS,
    timeout_sec=None,
    btn_x=todesk_exec.DEFAULT_QRUN_BTN_X,
    btn_y=todesk_exec.DEFAULT_QRUN_BTN_Y,
    shell='pwsh',
    _precomputed_route=None,
):
    """Unified dual-backend, dual-channel ToDesk PowerShell executor.

    Locking contract (strict total order):
      1. Read-only pre-resolve exact target `window_id` (Fail-Closed on explicit `window_id`/`window_title`).
      2. Acquire outer per-window `window_lock(wid)` -> re-verify exact `wid` still exists & is legal.
      3. Acquire inner `desktop_ops_lock` ONLY for input delivery (+ atomic 3-step secret injection +
         clipboard restore), then release `desktop_ops_lock` immediately so remote waits and
         background window OCR run in true parallel across multiple ToDesk windows.
    """
    mode = str(transport or 'auto').strip().lower()
    req_backend = str(backend or 'auto').strip().lower()
    if mode not in ('auto', 'clipboard', 'qrun', 'ocr'):
        return {
            'ok': False,
            'stage': 'invalid_transport',
            'error': f'Unsupported transport {transport!r}; expected one of auto, clipboard, qrun, ocr',
        }
    if req_backend not in ('auto', 'cua_background', 'foreground'):
        return {
            'ok': False,
            'stage': 'invalid_backend',
            'error': f'Unsupported backend {backend!r}; expected one of auto, cua_background, foreground',
        }

    if shell == 'pwsh':
        problems = pscheck.check_text(ps1_content.encode('utf-8'))
        if problems:
            return {
                'ok': False,
                'stage': 'pscheck',
                'error': 'PowerShell 5.1 pre-flight check failed:\n' + '\n'.join(f'- {p}' for p in problems),
            }

    secrets_to_scrub = list(extra_secrets or [])
    if secret_value and len(secret_value) >= 2:
        secrets_to_scrub.append(secret_value)
    if secrets_to_scrub:
        _PROCESS_SECRET_REGISTRY.register(secrets_to_scrub, min_len=4)

    if mode == 'qrun' and secret_value:
        return {
            'ok': False,
            'stage': 'secret_qrun_forbidden',
            'transport_used': 'qrun',
            'error': (
                'SECRET_QRUN_FORBIDDEN: Passing credentials via QRUN/iex is disabled to prevent '
                'PowerShell ScriptBlock (Event ID 4104) logging and clipboard secret residency. '
                'Use transport="auto", "clipboard", or "ocr" (console Read-Host -AsSecureString).'
            ),
        }

    route = _precomputed_route or todesk_exec.resolve_backend_route(
        transport=mode,
        backend=req_backend,
        is_fetch_file=False,
        has_secret=bool(secret_value),
    )
    if not route.get('ok'):
        err_obj = dict(route.get('error') or {'ok': False, 'error': 'Backend route rejected'})
        if 'error' in err_obj:
            err_obj['error'] = redact_text(err_obj['error'], secrets_to_scrub)
        return err_obj

    # Pre-resolve exact target window BEFORE acquiring window_lock(wid)
    try:
        pre_best, _pre_geom, _pre_state = todesk_exec.resolve_target_window(
            window_title=window_title,
            window_id=window_id,
        )
        target_wid = int(pre_best.get('windowId', 0) or 0)
        if target_wid <= 0:
            raise RuntimeError('Resolved ToDesk target window has invalid windowId')
    except Exception as exc:
        return {
            'ok': False,
            'stage': 'resolve_target_window',
            'transport_used': mode,
            'backend_used': route['effective_backend'],
            'error': redact_text(str(exc), secrets_to_scrub),
        }

    try:
        with todesk_exec.window_lock(target_wid, owner=SERVER_NAME):
            # Re-verify exact wid inside window_lock(wid) and pass exact wid downstream everywhere
            try:
                verified_win, _verified_geom, _verified_state = todesk_exec.resolve_target_window(
                    window_title=window_title,
                    window_id=target_wid,
                )
            except Exception as exc:
                return {
                    'ok': False,
                    'stage': 'reverify_target_window',
                    'transport_used': mode,
                    'backend_used': route['effective_backend'],
                    'window_id': target_wid,
                    'error': redact_text(str(exc), secrets_to_scrub),
                }

            target_pid = int(verified_win.get('pid', 0) or 0)

            if route['effective_backend'] == 'cua_background':
                if target_pid <= 0:
                    if req_backend == 'auto':
                        fg_res = _execute_foreground_under_window_lock(
                            ps1_content=ps1_content,
                            mode=mode,
                            secret_value=secret_value,
                            window_title=window_title,
                            window_id=target_wid,
                            wait_ms=wait_ms,
                            activate=activate,
                            secrets_to_scrub=secrets_to_scrub,
                            expect_end_marker=expect_end_marker,
                            run_tag=run_tag,
                            max_passive_polls=max_passive_polls,
                            utf8_native=utf8_native,
                            max_chars=max_chars,
                            timeout_sec=timeout_sec,
                            btn_x=btn_x,
                            btn_y=btn_y,
                            shell=shell,
                            backend_reason='target_pid_unavailable',
                            fallback_from='cua_background',
                            fallback_reason='target_pid_unavailable',
                        )
                        return fg_res
                    return {
                        'ok': False,
                        'stage': 'cua_background_unavailable',
                        'transport_used': mode,
                        'backend_used': 'cua_background',
                        'window_id': target_wid,
                        'error': 'Target ToDesk window is missing valid owner PID for cua_background delivery.',
                    }

                session_id = f'his_td_w{target_wid}_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(2)}'
                try:
                    with todesk_exec.desktop_ops_lock(owner=SERVER_NAME):
                        if mode == 'qrun':
                            deliv = todesk_exec.cua_background_deliver_qrun(
                                pid=target_pid,
                                window_id=target_wid,
                                command=ps1_content,
                                token=secrets.token_hex(6),
                                session_id=session_id,
                                shell=shell,
                                max_chars=max_chars,
                                utf8_native=utf8_native,
                                also_print=True,
                                btn_x=btn_x,
                                btn_y=btn_y,
                                secrets_to_scrub=secrets_to_scrub,
                            )
                        else:
                            deliv = todesk_exec.cua_background_deliver(
                                pid=target_pid,
                                window_id=target_wid,
                                ps1_content=ps1_content,
                                session_id=session_id,
                                secret_value=secret_value,
                                secret_var='sec',
                                utf8_native=utf8_native,
                                secrets_to_scrub=secrets_to_scrub,
                                expected_window=verified_win,
                            )

                    # desktop_ops_lock is NOW RELEASED before waiting or background OCR!
                    if not deliv.get('ok'):
                        if deliv.get('screen_locked'):
                            return {
                                'ok': False,
                                'stage': 'screen_locked',
                                'error_code': 'SCREEN_IS_LOCKED',
                                'delivery_verified': False,
                                'transport_used': mode,
                                'backend_used': 'cua_background',
                                'window_id': target_wid,
                                'error': 'SCREEN_IS_LOCKED',
                            }
                        if deliv.get('stage') == 'session_disconnected' or deliv.get('disconnectedDialogDetected'):
                            return {
                                'ok': False,
                                'stage': 'session_disconnected',
                                'error_code': 'TODESK_SESSION_DISCONNECTED',
                                'disconnectedDialogDetected': True,
                                'delivery_verified': False,
                                'transport_used': mode,
                                'backend_used': 'cua_background',
                                'window_id': target_wid,
                                'error': redact_text(deliv.get('error', 'TODESK_SESSION_DISCONNECTED'), secrets_to_scrub),
                                'actionHint': '请先调用 todesk_dismiss_disconnect_dialog 清理内嵌断连弹窗，再重新连接远程终端。',
                            }
                        if deliv.get('pre_return_refusal') and not deliv.get('return_dispatched'):
                            refusal_reason = deliv.get('refusal_reason') or 'cua_background_refused'
                            if req_backend == 'auto':
                                return _execute_foreground_under_window_lock(
                                    ps1_content=ps1_content,
                                    mode=mode,
                                    secret_value=secret_value,
                                    window_title=window_title,
                                    window_id=target_wid,
                                    wait_ms=wait_ms,
                                    activate=activate,
                                    secrets_to_scrub=secrets_to_scrub,
                                    expect_end_marker=expect_end_marker,
                                    run_tag=run_tag,
                                    max_passive_polls=max_passive_polls,
                                    utf8_native=utf8_native,
                                    max_chars=max_chars,
                                    timeout_sec=timeout_sec,
                                    btn_x=btn_x,
                                    btn_y=btn_y,
                                    shell=shell,
                                    backend_reason=refusal_reason,
                                    fallback_from='cua_background',
                                    fallback_reason=refusal_reason,
                                )
                            return {
                                'ok': False,
                                'stage': deliv.get('stage') or 'cua_background_refused',
                                'error_code': deliv.get('error_code') or refusal_reason.upper(),
                                'delivery_verified': False,
                                'transport_used': mode,
                                'backend_used': 'cua_background',
                                'window_id': target_wid,
                                'backend_reason': refusal_reason,
                                'error': redact_text(deliv.get('error', 'cua_background refused'), secrets_to_scrub),
                            }
                        # Explicit Fail-Closed delivery abort stages (NEVER fall through to ok:true OCR!)
                        if deliv.get('stage') in (
                            'secret_handshake_timeout',
                            'secret_handshake_failed',
                            'secret_load_timeout',
                            'secret_load_failed',
                            'chunk_delivery_interrupted',
                            'bg_delivery_failed',
                        ):
                            return {
                                'ok': False,
                                'stage': deliv['stage'],
                                'error_code': deliv.get('error_code') or deliv['stage'].upper(),
                                'delivery_verified': False,
                                'transport_used': mode,
                                'backend_used': 'cua_background',
                                'window_id': target_wid,
                                **(({'chunkCount': deliv['chunk_count']}) if deliv.get('chunk_count') else {}),
                                'error': redact_text(deliv.get('error', 'Background delivery aborted'), secrets_to_scrub),
                            }

                    # Wait & background capture+OCR strictly outside desktop_ops_lock
                    driver_unver = bool((not deliv.get('ok')) and deliv.get('return_dispatched'))
                    ocr_res = _background_capture_and_ocr(
                        pid=target_pid,
                        window_id=target_wid,
                        session_id=session_id,
                        secrets_to_scrub=secrets_to_scrub,
                        expect_end_marker=expect_end_marker,
                        run_tag=run_tag,
                        max_passive_polls=max_passive_polls,
                        initial_wait_ms=max(0, int(wait_ms)),
                        baseline=deliv.get('baseline'),
                        command_text=ps1_content,
                        driver_unverifiable=driver_unver,
                        secret_bearing=bool(secret_value),
                        verify_delivery=True,
                    )
                    # Strict 6-condition single auto-fallback to foreground ONLY on proven zero-injection `delivery_no_effect`
                    can_fallback_fg = (
                        ocr_res.get('stage') == 'delivery_no_effect'
                        and (not driver_unver)
                        and req_backend == 'auto'
                        and (not secret_value)
                        and (not deliv.get('chunked'))
                        and int(deliv.get('chunk_count') or 1) <= 1
                        and mode != 'qrun'
                    )
                    if can_fallback_fg:
                        return _execute_foreground_under_window_lock(
                            ps1_content=ps1_content,
                            mode=mode,
                            secret_value=secret_value,
                            window_title=window_title,
                            window_id=target_wid,
                            wait_ms=wait_ms,
                            activate=activate,
                            secrets_to_scrub=secrets_to_scrub,
                            expect_end_marker=expect_end_marker,
                            run_tag=run_tag,
                            max_passive_polls=max_passive_polls,
                            utf8_native=utf8_native,
                            max_chars=max_chars,
                            timeout_sec=timeout_sec,
                            btn_x=btn_x,
                            btn_y=btn_y,
                            shell=shell,
                            backend_reason='bg_delivery_no_effect',
                            fallback_from='cua_background',
                            fallback_reason='bg_delivery_no_effect',
                        )

                    ocr_res['backend_used'] = 'cua_background'
                    ocr_res['window_id'] = target_wid
                    ocr_res['transport_used'] = 'qrun' if mode == 'qrun' else 'ocr'
                    if mode == 'qrun':
                        ocr_res['readback_used'] = 'ocr'
                    ocr_res['backend_reason'] = route.get('backend_reason', 'cua_background_ready')
                    if deliv.get('delivery_method'):
                        ocr_res['deliveryMethod'] = deliv['delivery_method']
                    if deliv.get('chunk_count'):
                        ocr_res['chunkCount'] = int(deliv['chunk_count'])
                    if driver_unver:
                        ocr_res['deliveryWarning'] = redact_text(
                            deliv.get('error', 'Return dispatched with unverifiable status; did not replay.'),
                            secrets_to_scrub,
                        )
                    return ocr_res
                finally:
                    todesk_exec.cua_end_session(session_id, timeout_sec=3.0)

            return _execute_foreground_under_window_lock(
                ps1_content=ps1_content,
                mode=mode,
                secret_value=secret_value,
                window_title=window_title,
                window_id=target_wid,
                wait_ms=wait_ms,
                activate=activate,
                secrets_to_scrub=secrets_to_scrub,
                expect_end_marker=expect_end_marker,
                run_tag=run_tag,
                max_passive_polls=max_passive_polls,
                utf8_native=utf8_native,
                max_chars=max_chars,
                timeout_sec=timeout_sec,
                btn_x=btn_x,
                btn_y=btn_y,
                shell=shell,
                backend_reason=route.get('backend_reason', 'foreground'),
                fallback_from=None,
                fallback_reason=route.get('fallback_reason'),
            )
    except todesk_exec.WindowLockTimeoutError as exc:
        return {
            'ok': False,
            'stage': 'window_lock_timeout',
            'transport_used': mode,
            'backend_used': route['effective_backend'],
            'window_id': target_wid,
            'error': redact_text(str(exc), secrets_to_scrub),
        }
    except todesk_exec.DesktopOpsLockTimeoutError as exc:
        return {
            'ok': False,
            'stage': 'desktop_ops_lock_timeout',
            'transport_used': mode,
            'backend_used': route['effective_backend'],
            'window_id': target_wid,
            'error': redact_text(str(exc), secrets_to_scrub),
        }


def _decorate_foreground_result(res, window_id, backend_reason=None, fallback_from=None, fallback_reason=None):
    out = dict(res)
    out['backend_used'] = 'foreground'
    if window_id is not None:
        out['window_id'] = int(window_id)
    if backend_reason and 'backend_reason' not in out:
        out['backend_reason'] = backend_reason
    if fallback_from and 'fallback_from' not in out:
        out['fallback_from'] = fallback_from
    if fallback_reason and 'fallback_reason' not in out:
        out['fallback_reason'] = fallback_reason
    return out


def _execute_foreground_under_window_lock(
    ps1_content,
    mode,
    secret_value,
    window_title,
    window_id,
    wait_ms,
    activate,
    secrets_to_scrub,
    expect_end_marker,
    run_tag,
    max_passive_polls,
    utf8_native,
    max_chars,
    timeout_sec,
    btn_x,
    btn_y,
    shell,
    backend_reason='foreground',
    fallback_from=None,
    fallback_reason=None,
):
    if mode == 'ocr':
        res = _execute_ps_ocr_only(
            ps1_content=ps1_content,
            secret_value=secret_value,
            window_title=window_title,
            window_id=window_id,
            wait_ms=wait_ms,
            activate=activate,
            secrets_to_scrub=secrets_to_scrub,
            expect_end_marker=expect_end_marker,
            run_tag=run_tag,
            max_passive_polls=max_passive_polls,
            utf8_native=utf8_native,
        )
        return _decorate_foreground_result(res, window_id, backend_reason, fallback_from, fallback_reason)

    eff_timeout = float(timeout_sec) if timeout_sec is not None else max(float(wait_ms) / 1000.0 + 4.0, 10.0)
    if mode in ('clipboard', 'qrun'):
        try:
            clip_res = todesk_exec.execute_clipboard_channel(
                command=ps1_content,
                mode=mode,
                shell=shell,
                secret_value=secret_value,
                window_title=window_title,
                window_id=window_id,
                timeout_sec=eff_timeout,
                max_chars=max_chars,
                utf8_native=utf8_native,
                also_print=False,
                btn_x=btn_x,
                btn_y=btn_y,
                activate=activate,
            )
        except Exception as exc:
            return _decorate_foreground_result(
                {
                    'ok': False,
                    'stage': 'clipboard_exec',
                    'transport_used': mode,
                    'error': redact_text(f'{type(exc).__name__}: {exc}', secrets_to_scrub),
                },
                window_id,
                backend_reason,
                fallback_from,
                fallback_reason,
            )
        if not clip_res.get('ok'):
            err_clip = {
                'ok': False,
                'stage': clip_res.get('stage', 'clipboard_exec'),
                'transport_used': mode,
                'delivery_verified': False,
                'error': redact_text(clip_res.get('error', 'Clipboard execution failed'), secrets_to_scrub),
            }
            if clip_res.get('error_code'):
                err_clip['error_code'] = clip_res['error_code']
            if clip_res.get('disconnectedDialogDetected'):
                err_clip['disconnectedDialogDetected'] = True
                err_clip['actionHint'] = '请先调用 todesk_dismiss_disconnect_dialog 清理内嵌断连弹窗，再重新连接远程终端。'
            return _decorate_foreground_result(
                err_clip,
                window_id,
                backend_reason,
                fallback_from,
                fallback_reason,
            )
        safe_text = redact_text(clip_res.get('output', ''), secrets_to_scrub)
        _, has_end = extract_clean_ocr_block(safe_text, run_tag=run_tag)
        ok_clip = {
            'ok': True,
            'transport_used': mode,
            'delivery_verified': True,
            'exitCode': int(clip_res.get('exitCode', 0)),
            'endMarkerSeen': has_end if expect_end_marker else True,
            'terminalText': safe_text,
        }
        if clip_res.get('chunkCount'):
            ok_clip['chunkCount'] = int(clip_res['chunkCount'])
        return _decorate_foreground_result(
            ok_clip,
            window_id,
            backend_reason,
            fallback_from,
            fallback_reason,
        )

    # mode == 'auto' in foreground: clipboard + terminal tee under desktop_ops_lock;
    # release desktop_ops_lock & restore focus before passive OCR polling on timeout.
    clip_res = None
    wrapper_size_limit = False
    with todesk_exec.desktop_ops_lock(owner=SERVER_NAME):
        prev_app = todesk_exec.get_frontmost_app() if activate else ''
        try:
            try:
                clip_res = todesk_exec.execute_clipboard_channel(
                    command=ps1_content,
                    mode='clipboard',
                    shell=shell,
                    secret_value=secret_value,
                    window_title=window_title,
                    window_id=window_id,
                    timeout_sec=eff_timeout,
                    max_chars=max_chars,
                    utf8_native=utf8_native,
                    also_print=True,
                    activate=activate,
                    restore_focus=False,
                    restore_clipboard=True,
                )
            except ValueError as exc:
                if '7900' in str(exc) or 'MAX_CHUNK_COUNT' in str(exc):
                    wrapper_size_limit = True
                else:
                    return _decorate_foreground_result(
                        {
                            'ok': False,
                            'stage': 'clipboard_exec',
                            'transport_used': 'clipboard',
                            'error': redact_text(f'{type(exc).__name__}: {exc}', secrets_to_scrub),
                        },
                        window_id,
                        backend_reason,
                        fallback_from,
                        fallback_reason,
                    )
            except Exception as exc:
                return _decorate_foreground_result(
                    {
                        'ok': False,
                        'stage': 'clipboard_exec',
                        'transport_used': 'clipboard',
                        'error': redact_text(f'{type(exc).__name__}: {exc}', secrets_to_scrub),
                    },
                    window_id,
                    backend_reason,
                    fallback_from,
                    fallback_reason,
                )
        finally:
            if prev_app:
                todesk_exec.restore_frontmost_app(prev_app)

    if wrapper_size_limit:
        ocr_res = _execute_ps_ocr_only(
            ps1_content=ps1_content,
            secret_value=secret_value,
            window_title=window_title,
            window_id=window_id,
            wait_ms=wait_ms,
            activate=activate,
            secrets_to_scrub=secrets_to_scrub,
            expect_end_marker=expect_end_marker,
            run_tag=run_tag,
            max_passive_polls=max_passive_polls,
            utf8_native=utf8_native,
        )
        ocr_res['fallback_from'] = 'clipboard'
        ocr_res['fallback_reason'] = 'wrapper_size_limit'
        return _decorate_foreground_result(ocr_res, window_id, backend_reason)

    if clip_res.get('ok'):
        safe_text = redact_text(clip_res.get('output', ''), secrets_to_scrub)
        _, has_end = extract_clean_ocr_block(safe_text, run_tag=run_tag)
        ok_auto = {
            'ok': True,
            'transport_used': 'clipboard',
            'delivery_verified': True,
            'exitCode': int(clip_res.get('exitCode', 0)),
            'endMarkerSeen': has_end if expect_end_marker else True,
            'terminalText': safe_text,
        }
        if clip_res.get('chunkCount'):
            ok_auto['chunkCount'] = int(clip_res['chunkCount'])
        return _decorate_foreground_result(
            ok_auto,
            window_id,
            backend_reason,
            fallback_from,
            fallback_reason,
        )

    if clip_res.get('stage') == 'clipboard_timeout':
        ocr_res = _passive_capture_and_ocr(
            window_title=window_title,
            window_id=window_id,
            secrets_to_scrub=secrets_to_scrub,
            expect_end_marker=expect_end_marker,
            run_tag=run_tag,
            max_passive_polls=max_passive_polls,
            initial_wait_ms=0,
            secret_bearing=bool(secret_value),
        )
        ocr_res['fallback_from'] = 'clipboard'
        ocr_res['fallback_reason'] = 'clipboard_timeout'
        if clip_res.get('chunkCount'):
            ocr_res['chunkCount'] = int(clip_res['chunkCount'])
        return _decorate_foreground_result(ocr_res, window_id, backend_reason)

    err_auto = {
        'ok': False,
        'stage': clip_res.get('stage', 'clipboard_exec'),
        'transport_used': 'clipboard',
        'delivery_verified': False,
        'error': redact_text(clip_res.get('error', 'Auto transport failed'), secrets_to_scrub),
    }
    if clip_res.get('error_code'):
        err_auto['error_code'] = clip_res['error_code']
    if clip_res.get('disconnectedDialogDetected'):
        err_auto['disconnectedDialogDetected'] = True
        err_auto['actionHint'] = '请先调用 todesk_dismiss_disconnect_dialog 清理内嵌断连弹窗，再重新连接远程终端。'
    return _decorate_foreground_result(
        err_auto,
        window_id,
        backend_reason,
        fallback_from,
        fallback_reason,
    )


# ---------------- Probe Builders ----------------

def build_loki_query_ps1(
    loki_url,
    loki_user,
    logql,
    minutes_ago,
    start_time,
    end_time,
    limit,
    direction,
    run_tag,
    raw_output=False,
):
    if not re.match(r'^https?://[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._/-]*)?$', loki_url):
        raise ValueError(f'Invalid Loki URL: {loki_url!r}')
    if not re.match(r'^[A-Za-z0-9._@-]+$', loki_user):
        raise ValueError(f'Invalid Loki username: {loki_user!r}')
    direction_clean = 'FORWARD' if str(direction).upper() == 'FORWARD' else 'BACKWARD'
    limit_int = max(1, min(int(limit), 100))
    logql_expr = ps_ascii_string_expr(logql)

    if start_time and end_time:
        if not re.match(r'^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$', start_time):
            raise ValueError('start_time must match YYYY-MM-DD HH:MM:SS')
        if not re.match(r'^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$', end_time):
            raise ValueError('end_time must match YYYY-MM-DD HH:MM:SS')
        time_block = f'''    $dtStart = [DateTime]::Parse('{start_time}').ToUniversalTime()
    $dtEnd = [DateTime]::Parse('{end_time}').ToUniversalTime()'''
    else:
        mins = max(1, min(int(minutes_ago), 1440))
        time_block = f'''    $dtEnd = [DateTime]::UtcNow
    $dtStart = $dtEnd.AddMinutes(-{mins})'''

    sort_flag = '' if direction_clean == 'FORWARD' else '-Descending'
    max_line_len = 4000 if raw_output else 108
    max_shown = limit_int if raw_output else 28

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8

function W([string]$s) {{
    $clean = ($s -replace '[\\r\\n\\t]+', ' ').Trim()
    if ($clean.Length -gt {max_line_len}) {{ $clean = $clean.Substring(0, {max_line_len - 1}) + '~' }}
    Write-Output $clean
}}

function Strip-CriPrefix([string]$line) {{
    return ($line -replace '^\\S+\\s+std(?:out|err)\\s+[FP]\\s+', '')
}}

function ConvertFrom-SecureToPlainAndClear([string]$varName) {{
    $sv = Get-Variable -Scope Global -Name $varName -ErrorAction SilentlyContinue
    if ($null -eq $sv -or $null -eq $sv.Value -or ($sv.Value -isnot [securestring])) {{
        return $null
    }}
    $bstr = [IntPtr]::Zero
    try {{
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sv.Value)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    }}
    finally {{
        if ($bstr -ne [IntPtr]::Zero) {{ [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }}
        try {{ $sv.Value.Dispose() }} catch {{ }}
        Remove-Variable -Scope Global -Name $varName -Force -ErrorAction SilentlyContinue
    }}
}}

$runTag = '{run_tag}'
try {{ Clear-Host }} catch {{}}
try {{
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    W ('BEGIN ' + $runTag + ' LOKI_QUERY')
    $lokiBase = '{loki_url}'
    $lokiHeaders = $null
    $plain = ConvertFrom-SecureToPlainAndClear 'sec'
    if ($null -ne $plain) {{
        try {{
            $pairBytes = [Text.Encoding]::UTF8.GetBytes('{loki_user}:' + $plain)
            $basic = [Convert]::ToBase64String($pairBytes)
            [Array]::Clear($pairBytes, 0, $pairBytes.Length)
            $lokiHeaders = @{{ Authorization = ('Basic ' + $basic) }}
        }}
        finally {{
            $plain = $null; $basic = $null
        }}
    }} elseif ($null -ne $global:lokiHeaders -and $global:lokiBase -eq '{loki_url}') {{
        $lokiHeaders = $global:lokiHeaders
    }}
    if ($null -eq $lokiHeaders) {{ throw 'LOKI_AUTH_MISSING' }}

    $dsList = @(Invoke-RestMethod -Uri ($lokiBase + '/api/datasources') -Headers $lokiHeaders -Method Get -TimeoutSec 15)
    $lokiDs = @($dsList | Where-Object {{ $_.type -eq 'loki' }})
    if ($lokiDs.Count -eq 0) {{ throw 'NO_LOKI_DATASOURCE' }}
    $lokiDsId = $lokiDs[0].id

{time_block}
    $epoch = New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    $startNs = [string][int64](($dtStart - $epoch).TotalMilliseconds * 1000000)
    $endNs = [string][int64](($dtEnd - $epoch).TotalMilliseconds * 1000000)
    $qStr = {logql_expr}
    $uri = $lokiBase + '/api/datasources/proxy/' + $lokiDsId + '/loki/api/v1/query_range?query=' + [uri]::EscapeDataString($qStr) + '&start=' + $startNs + '&end=' + $endNs + '&limit={limit_int}&direction={direction_clean}'
    $resp = Invoke-RestMethod -Uri $uri -Headers $lokiHeaders -Method Get -TimeoutSec 25
    $items = @()
    foreach ($st in @($resp.data.result)) {{
        $appName = [string]$st.stream.app
        if ([string]::IsNullOrEmpty($appName)) {{ $appName = [string]$st.stream.job }}
        foreach ($v in @($st.values)) {{
            $ns = [double]$v[0]
            $localTs = $epoch.AddMilliseconds($ns / 1000000.0).ToLocalTime().ToString('HH:mm:ss.fff')
            $body = Strip-CriPrefix ([string]$v[1])
            $items += [PSCustomObject]@{{ Ns = $ns; Line = ($localTs + ' [' + $appName + '] ' + $body) }}
        }}
    }}
    $sorted = @($items | Sort-Object -Property Ns {sort_flag})
    W ('HITS=' + $sorted.Count)
    $shown = 0
    foreach ($it in $sorted) {{
        if ($shown -ge {max_shown}) {{ break }}
        W $it.Line
        $shown++
    }}
}}
catch {{
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}}
finally {{
    $lokiHeaders = $null
}}
W ('END ' + $runTag)
'''


def build_nacos_query_ps1(nacos_url, nacos_user, data_id, namespace, group, grep_pattern, run_tag, raw_output=False):
    if not re.match(r'^https?://[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._/-]*)?$', nacos_url):
        raise ValueError(f'Invalid Nacos URL: {nacos_url!r}')
    if not re.match(r'^[A-Za-z0-9._@-]+$', nacos_user):
        raise ValueError(f'Invalid Nacos user: {nacos_user!r}')
    ns_expr = ps_ascii_string_expr(namespace or '')
    did_expr = ps_ascii_string_expr(data_id or '')
    grp_expr = ps_ascii_string_expr(group or 'DEFAULT_GROUP')
    grep_expr = ps_ascii_string_expr(grep_pattern or '')
    max_line_len = 4000 if raw_output else 105
    max_shown = 300 if raw_output else 28

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8

function W([string]$s) {{
    $clean = ($s -replace '[\\r\\n\\t]+', ' ').Trim()
    if ($clean.Length -gt {max_line_len}) {{ $clean = $clean.Substring(0, {max_line_len - 1}) + '~' }}
    Write-Output $clean
}}

function Mask-SecretLine([string]$line) {{
    $pat = '(?i)(password|passwd|secret|token|access[-_]?key|private[-_]?key|api[-_]?key|app[-_]?secret|sm4[-_]?key|aes[-_]?key|sign[-_]?key|jwt[-_]?key)\\s*[:=]'
    if ($line -match $pat) {{
        return ($line -replace '(?i)((?:password|passwd|secret|token|access[-_]?key|private[-_]?key|api[-_]?key|app[-_]?secret|sm4[-_]?key|aes[-_]?key|sign[-_]?key|jwt[-_]?key)\\s*[:=]\\s*).*$', '$1***REDACTED***')
    }}
    return $line
}}

function ConvertFrom-SecureToPlainAndClear([string]$varName) {{
    $sv = Get-Variable -Scope Global -Name $varName -ErrorAction SilentlyContinue
    if ($null -eq $sv -or $null -eq $sv.Value -or ($sv.Value -isnot [securestring])) {{
        return $null
    }}
    $bstr = [IntPtr]::Zero
    try {{
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sv.Value)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    }}
    finally {{
        if ($bstr -ne [IntPtr]::Zero) {{ [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }}
        try {{ $sv.Value.Dispose() }} catch {{ }}
        Remove-Variable -Scope Global -Name $varName -Force -ErrorAction SilentlyContinue
    }}
}}

$runTag = '{run_tag}'
try {{ Clear-Host }} catch {{}}
try {{
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    W ('BEGIN ' + $runTag + ' NACOS_GET')
    $nacosBase = '{nacos_url}'
    $accessToken = $null
    $plain = ConvertFrom-SecureToPlainAndClear 'sec'
    if ($null -ne $plain) {{
        try {{
            $body = 'username=' + [uri]::EscapeDataString('{nacos_user}') + '&password=' + [uri]::EscapeDataString($plain)
            $login = Invoke-RestMethod -Uri ($nacosBase + '/nacos/v1/auth/users/login') -Method Post -ContentType 'application/x-www-form-urlencoded' -Body $body -TimeoutSec 15
            $accessToken = [string]$login.accessToken
        }}
        finally {{
            $body = $null; $plain = $null
        }}
    }} elseif (-not [string]::IsNullOrWhiteSpace($global:nacosAccessToken)) {{
        $accessToken = $global:nacosAccessToken
    }}
    if ([string]::IsNullOrWhiteSpace($accessToken)) {{ throw 'NACOS_TOKEN_EMPTY' }}
    $nacosHdr = @{{ accessToken = $accessToken }}

    $nsResp = Invoke-RestMethod -Uri ($nacosBase + '/nacos/v1/console/namespaces?accessToken=' + [uri]::EscapeDataString($accessToken)) -Headers $nacosHdr -Method Get -TimeoutSec 15
    $wantNs = {ns_expr}
    $resolvedTenant = $wantNs
    foreach ($n in @($nsResp.data)) {{
        if ($wantNs -ne '' -and ($n.namespace -eq $wantNs -or $n.namespaceShowName -eq $wantNs)) {{
            $resolvedTenant = [string]$n.namespace
            break
        }}
    }}
    $nsList = @($nsResp.data | ForEach-Object {{ [string]$_.namespaceShowName + ':' + [string]$_.namespace + '(' + [string]$_.configCount + ')' }}) -join ';'
    W ('NS=' + $nsList)

    $did = {did_expr}
    $grp = {grp_expr}
    $grep = {grep_expr}
    if ([string]::IsNullOrWhiteSpace($did)) {{
        $listUri = $nacosBase + '/nacos/v1/cs/configs?dataId=&group=&tenant=' + [uri]::EscapeDataString($resolvedTenant) + '&pageNo=1&pageSize=50&search=blur&accessToken=' + [uri]::EscapeDataString($accessToken)
        $cfgList = Invoke-RestMethod -Uri $listUri -Headers $nacosHdr -Method Get -TimeoutSec 15
        $ids = @($cfgList.pageItems | ForEach-Object {{ [string]$_.dataId }}) -join ','
        W ('CONFIGS(' + [string]$cfgList.totalCount + ')=' + $ids)
    }}
    else {{
        $getUri = $nacosBase + '/nacos/v1/cs/configs?dataId=' + [uri]::EscapeDataString($did) + '&group=' + [uri]::EscapeDataString($grp) + '&tenant=' + [uri]::EscapeDataString($resolvedTenant) + '&accessToken=' + [uri]::EscapeDataString($accessToken)
        $rawCfg = [string](Invoke-RestMethod -Uri $getUri -Headers $nacosHdr -Method Get -TimeoutSec 15)
        $cfgLines = @($rawCfg -split '\\r?\\n')
        $printed = 0
        foreach ($ln in $cfgLines) {{
            if ($grep -ne '' -and $ln -notmatch $grep) {{ continue }}
            if ($printed -ge {max_shown}) {{ break }}
            W (Mask-SecretLine $ln)
            $printed++
        }}
        W ('SHOWN_LINES=' + $printed + '/' + $cfgLines.Count)
    }}
}}
catch {{
    $errMsg = $_.Exception.Message -replace 'accessToken=[^&\\s]+', 'accessToken=***'
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $errMsg)
}}
finally {{
    $accessToken = $null; $nacosHdr = $null
}}
W ('END ' + $runTag)
'''


def normalize_skywalking_graphql_url(raw_url):
    u = str(raw_url or '').strip().rstrip('/')
    if not re.match(r'^https?://[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._/-]*)?$', u):
        raise ValueError(f'Invalid SkyWalking URL: {raw_url!r}')
    if not u.lower().endswith('/graphql'):
        u = u + '/graphql'
    return u


def build_skywalking_query_ps1(
    skywalking_url,
    action,
    service_keyword='',
    service_id='',
    trace_id='',
    minutes_ago=60,
    start_time=None,
    end_time=None,
    limit=10,
    run_tag='000000',
):
    """Build a PS 5.1 SkyWalking 8.x GraphQL probe using Invoke-WebRequest + UTF-8 RawContentStream
    (strictly avoiding Invoke-RestMethod which throws MissingMethodException on `__type` JSON fields)."""
    sw_url = normalize_skywalking_graphql_url(skywalking_url)
    if action not in ('list_services', 'error_traces', 'trace_detail'):
        raise ValueError(f'Unsupported SkyWalking action: {action!r}')
    if action == 'trace_detail' and not str(trace_id or '').strip():
        raise ValueError('`trace_id` is required when action is `trace_detail`')

    limit_int = max(1, min(int(limit or 10), 50))
    kw_expr = ps_ascii_string_expr(str(service_keyword or ''))
    sid_expr = ps_ascii_string_expr(str(service_id or ''))
    tid_expr = ps_ascii_string_expr(str(trace_id or '').strip())

    if start_time and end_time:
        if not re.match(r'^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$', start_time):
            raise ValueError('start_time must match YYYY-MM-DD HH:MM[:SS]')
        if not re.match(r'^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$', end_time):
            raise ValueError('end_time must match YYYY-MM-DD HH:MM[:SS]')
        time_block = f'''    $startStr = ([DateTime]::Parse('{start_time}')).ToString('yyyy-MM-dd HHmm')
    $endStr = ([DateTime]::Parse('{end_time}')).ToString('yyyy-MM-dd HHmm')'''
    else:
        mins = max(1, min(int(minutes_ago or 60), 1440))
        time_block = f'''    $now = Get-Date
    $startStr = $now.AddMinutes(-{mins}).ToString('yyyy-MM-dd HHmm')
    $endStr = $now.ToString('yyyy-MM-dd HHmm')'''

    if action == 'list_services':
        action_block = '''    $qSvcs = 'query($d: Duration!) { services: getAllServices(duration: $d) { id name } }'
    $svcs = @((Invoke-SW $qSvcs @{ d = $dur }).data.services)
    if ($svcKw -ne '') { $svcs = @($svcs | Where-Object { $_.name -match $svcKw }) }
    Write-Output ('SERVICES_TOTAL=' + $svcs.Count)
    foreach ($sv in $svcs) {
        Write-Output ([string]$sv.id + ' | ' + [string]$sv.name)
    }'''
    elif action == 'error_traces':
        action_block = f'''    $resolvedSid = $svcId
    $resolvedName = ''
    if ($resolvedSid -eq '' -and $svcKw -ne '') {{
        $qSvcs = 'query($d: Duration!) {{ services: getAllServices(duration: $d) {{ id name }} }}'
        $svcs = @((Invoke-SW $qSvcs @{{ d = $dur }}).data.services)
        $hit = $svcs | Where-Object {{ $_.name -match $svcKw }} | Select-Object -First 1
        if ($null -eq $hit) {{ throw ('SW_SERVICE_NOT_FOUND:' + $svcKw) }}
        $resolvedSid = [string]$hit.id
        $resolvedName = [string]$hit.name
    }}
    Write-Output ('TARGET=' + $resolvedName + ' (' + $resolvedSid + ')')
    $cond = @{{
        traceState = 'ERROR'
        queryOrder = 'BY_START_TIME'
        queryDuration = $dur
        paging = @{{ pageNum = 1; pageSize = {limit_int}; needTotal = $true }}
    }}
    if ($resolvedSid -ne '') {{ $cond['serviceId'] = $resolvedSid }}
    $qTraces = 'query($c: TraceQueryCondition) {{ queryBasicTraces(condition: $c) {{ total traces {{ endpointNames duration start isError traceIds }} }} }}'
    $errs = (Invoke-SW $qTraces @{{ c = $cond }}).data.queryBasicTraces
    Write-Output ('ERROR_TOTAL=' + [string]$errs.total)
    foreach ($tr in @($errs.traces)) {{
        $ep = (@($tr.endpointNames) -join ',')
        $tids = (@($tr.traceIds) -join ',')
        Write-Output ([string]$tr.duration + 'ms | ' + [string]$tr.start + ' | ' + $ep + ' | ' + $tids)
    }}'''
    else:
        action_block = '''    $qDetail = 'query($traceId: ID!) { trace: queryTrace(traceId: $traceId) { spans { traceId segmentId spanId parentSpanId serviceCode startTime endTime endpointName type peer component isError layer tags { key value } logs { time data { key value } } } } }'
    $trObj = (Invoke-SW $qDetail @{ traceId = $traceId }).data.trace
    $spans = @($trObj.spans)
    Write-Output ('TRACE_ID=' + $traceId + ' SPANS=' + $spans.Count)
    foreach ($sp in $spans) {
        $durMs = [int64]$sp.endTime - [int64]$sp.startTime
        Write-Output ('SPAN#' + [string]$sp.spanId + ' err=' + [string]$sp.isError + ' ' + [string]$durMs + 'ms [' + [string]$sp.serviceCode + '] ' + [string]$sp.endpointName + ' peer=' + [string]$sp.peer)
        foreach ($tg in @($sp.tags)) {
            if ($sp.isError -or $tg.key -match '(?i)(status|error|http\\.url|db\\.statement)') {
                Write-Output ('  TAG ' + [string]$tg.key + '=' + [string]$tg.value)
            }
        }
        foreach ($lg in @($sp.logs)) {
            foreach ($ld in @($lg.data)) {
                $val = [string]$ld.value
                if ($val.Length -gt 2400) { $val = $val.Substring(0, 2400) + '...[TRUNC]' }
                Write-Output ('  LOG ' + [string]$ld.key + '=' + $val)
            }
        }
    }'''

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8

$runTag = '{run_tag}'
$swUrl = '{sw_url}'
$svcKw = {kw_expr}
$svcId = {sid_expr}
$traceId = {tid_expr}

function Invoke-SW([string]$query, $variables) {{
    $json = (@{{ query = $query; variables = $variables }} | ConvertTo-Json -Depth 10 -Compress)
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $resp = Invoke-WebRequest -Uri $swUrl -Method Post -ContentType 'application/json; charset=utf-8' -Body $bytes -UseBasicParsing -TimeoutSec 20
    $raw = [Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray())
    $obj = ($raw | ConvertFrom-Json)
    if ($null -ne $obj.errors -and @($obj.errors).Count -gt 0) {{
        $errMsgs = @($obj.errors | ForEach-Object {{ [string]$_.message }}) -join '; '
        throw ('SW_GRAPHQL_ERROR: ' + $errMsgs)
    }}
    return $obj
}}

try {{ Clear-Host }} catch {{}}
try {{
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-Output ('BEGIN ' + $runTag + ' SW_QUERY')
{time_block}
    $dur = @{{ start = $startStr; end = $endStr; step = 'MINUTE' }}
{action_block}
}}
catch {{
    Write-Output ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}}
Write-Output ('END ' + $runTag)
'''


def validate_fetch_remote_path(remote_path):
    """Reject empty, control-char, UNC/device, NTFS ADS (`:`), traversal (`..`), or sensitive
    credential/private-key file paths (including Windows trailing dot/space tricks)."""
    p = str(remote_path or '').strip()
    if not p:
        raise ValueError('FETCH_PATH_INVALID: remote_path is empty')
    if any(ch in p for ch in ('\x00', '\r', '\n')):
        raise ValueError('FETCH_PATH_INVALID: remote_path must be a single line without NUL characters')
    if p.startswith('\\\\') or p.startswith('//'):
        raise ValueError('FETCH_PATH_BLOCKED: UNC and Windows device paths (\\\\... / //...) are forbidden')

    drive_match = re.match(r'^([A-Za-z]):(.*)$', p)
    rest = drive_match.group(2) if drive_match else p
    if ':' in rest:
        raise ValueError('FETCH_PATH_BLOCKED: colon / NTFS alternate data stream (`::$DATA`) paths are forbidden')

    norm = rest.replace('\\', '/')
    segments = [seg for seg in norm.split('/') if seg]
    if not segments:
        raise ValueError('FETCH_PATH_INVALID: remote_path has no file name')

    for seg in segments:
        if seg == '..' or seg.rstrip(' ') == '..':
            raise ValueError('FETCH_PATH_BLOCKED: parent directory traversal (`..`) is forbidden')

    canon_segments = []
    for seg in segments:
        canon = seg.rstrip('. ').lower()
        if not canon:
            raise ValueError(f'FETCH_PATH_BLOCKED: invalid dot/space-only path segment {seg!r}')
        canon_segments.append(canon)

    for seg in canon_segments[:-1]:
        if seg in BLOCKED_FETCH_DIR_SEGMENTS:
            raise ValueError(f'FETCH_PATH_BLOCKED: sensitive directory segment {seg!r} is forbidden')

    base = canon_segments[-1]
    if base in BLOCKED_FETCH_BASENAMES or base.startswith('.env.'):
        raise ValueError(f'FETCH_PATH_BLOCKED: sensitive credential/key file {base!r} is forbidden')
    _, ext = os.path.splitext(base)
    if ext in BLOCKED_FETCH_EXTENSIONS:
        raise ValueError(f'FETCH_PATH_BLOCKED: sensitive private-key/keystore extension {ext!r} is forbidden')
    return p


def build_fetch_file_ps1(remote_path, max_bytes, run_tag):
    clean_path = validate_fetch_remote_path(remote_path)
    max_b = int(max_bytes)
    if max_b < 1 or max_b > HARD_FETCH_MAX_BYTES:
        raise ValueError(f'FETCH_MAX_BYTES_EXCEEDED: max_bytes must be between 1 and {HARD_FETCH_MAX_BYTES}')
    path_expr = ps_ascii_string_expr(clean_path)

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8

$runTag = '{run_tag}'
$p = {path_expr}
try {{
    Write-Output ('BEGIN ' + $runTag + ' FETCH_FILE')
    if (-not (Test-Path -LiteralPath $p)) {{ throw 'REMOTE_FILE_NOT_FOUND' }}
    $fi = Get-Item -LiteralPath $p -Force -ErrorAction Stop
    if ($fi.PSIsContainer) {{ throw 'REMOTE_PATH_IS_DIRECTORY' }}
    if (($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {{ throw 'FETCH_PATH_BLOCKED:REPARSE_POINT' }}
    $curDir = $fi.Directory
    while ($null -ne $curDir) {{
        if (($curDir.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {{ throw 'FETCH_PATH_BLOCKED:REPARSE_POINT_DIR' }}
        $curDir = $curDir.Parent
    }}
    $full = [string]$fi.FullName
    if ($full.StartsWith('\\\\') -or $full.StartsWith('//') -or ($full.Length -gt 2 -and $full.Substring(2).Contains(':'))) {{
        throw 'FETCH_PATH_BLOCKED:REMOTE_UNSAFE_PATH'
    }}
    $relPart = if ($full.Length -ge 2 -and $full[1] -eq ':') {{ $full.Substring(2) }} else {{ $full }}
    $segs = @($relPart -split '[\\\\/]+' | Where-Object {{ $_ -ne '' }})
    $blkDirs = @('.ssh', '.aws', '.kube', '.gnupg')
    $blkNames = @('id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', '.env', '.netrc', '_netrc', '.pgpass', 'credentials.json', 'secrets.json', 'secrets.yml', 'secrets.yaml', 'sam', 'ntds.dit', 'shadow')
    $blkExts = @('.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.ppk', '.kdbx', '.ovpn')
    for ($si = 0; $si -lt $segs.Count; $si++) {{
        $cn = $segs[$si].TrimEnd('.', ' ').ToLowerInvariant()
        if ($cn -eq '') {{ throw 'FETCH_PATH_BLOCKED:REMOTE_EMPTY_SEG' }}
        if ($si -lt ($segs.Count - 1)) {{
            if ($blkDirs -contains $cn) {{ throw ('FETCH_PATH_BLOCKED:REMOTE_DIR:' + $cn) }}
        }} else {{
            if (($blkNames -contains $cn) -or $cn.StartsWith('.env.')) {{ throw ('FETCH_PATH_BLOCKED:REMOTE_FILE:' + $cn) }}
            $ext = [IO.Path]::GetExtension($cn)
            if ($blkExts -contains $ext) {{ throw ('FETCH_PATH_BLOCKED:REMOTE_EXT:' + $ext) }}
        }}
    }}
    if ($fi.Length -gt {max_b}) {{ throw ('FILE_TOO_LARGE:' + $fi.Length + '>max:{max_b}') }}
    $bytes = [IO.File]::ReadAllBytes($fi.FullName)
    if ($bytes.Length -gt {max_b}) {{ throw ('FILE_TOO_LARGE:' + $bytes.Length + '>max:{max_b}') }}
    $shaObj = [Security.Cryptography.SHA256]::Create()
    try {{
        $sha = [BitConverter]::ToString($shaObj.ComputeHash($bytes)).Replace('-', '').ToUpper()
    }}
    finally {{
        $shaObj.Dispose()
    }}
    Write-Output ('SHA256=' + $sha)
    Write-Output ('LEN=' + $bytes.Length)
    Write-Output 'B64_BEGIN'
    if ($bytes.Length -gt 0) {{
        Write-Output ([Convert]::ToBase64String($bytes, [Base64FormattingOptions]::InsertLineBreaks))
    }}
    Write-Output 'B64_END'
}}
catch {{
    Write-Output ('ERR=' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message)
}}
Write-Output ('END ' + $runTag)
'''


def parse_and_verify_fetch_output(output_text, max_bytes):
    """Parse `SHA256=`, `LEN=`, and `B64_BEGIN`..`B64_END` (or legacy `B64=`) from lossless
    clipboard output, strictly verifying decoded byte count and SHA-256 digest."""
    kv = {}
    in_b64 = False
    saw_b64_begin = False
    saw_b64_end = False
    b64_chunks = []

    for line in (output_text or '').splitlines():
        stripped = line.strip()
        if stripped == 'B64_BEGIN':
            in_b64 = True
            saw_b64_begin = True
            b64_chunks = []
            continue
        if stripped == 'B64_END':
            if in_b64:
                in_b64 = False
                saw_b64_end = True
            continue
        if in_b64:
            if stripped:
                b64_chunks.append(''.join(stripped.split()))
            continue
        if '=' in line:
            k, v = line.split('=', 1)
            k = k.strip()
            if k in ('SHA256', 'LEN', 'B64', 'ERR'):
                kv[k] = v.strip()

    if 'ERR' in kv:
        raise RuntimeError(kv['ERR'])
    if saw_b64_begin:
        if not saw_b64_end:
            raise ValueError('FETCH_PARSE_ERROR: truncated B64 block (missing B64_END)')
        b64_str = ''.join(b64_chunks)
    elif 'B64' in kv:
        b64_str = ''.join(kv['B64'].split())
    else:
        raise ValueError('FETCH_PARSE_ERROR: missing B64_BEGIN/B64_END or B64 field in remote output')

    if 'SHA256' not in kv or 'LEN' not in kv:
        raise ValueError('FETCH_PARSE_ERROR: missing SHA256/LEN fields in remote output')

    reported_len = int(kv['LEN'])
    if reported_len < 0 or reported_len > int(max_bytes):
        raise ValueError(f'FILE_TOO_LARGE: reported length {reported_len} exceeds max_bytes {max_bytes}')

    raw_bytes = base64.b64decode(b64_str) if b64_str else b''
    if len(raw_bytes) > int(max_bytes):
        raise ValueError(f'FILE_TOO_LARGE: decoded length {len(raw_bytes)} exceeds max_bytes {max_bytes}')
    if len(raw_bytes) != reported_len:
        raise ValueError(f'FETCH_LEN_MISMATCH: expected {reported_len} bytes, got {len(raw_bytes)}')

    local_sha = hashlib.sha256(raw_bytes).hexdigest().upper()
    remote_sha = kv['SHA256'].upper()
    if local_sha != remote_sha:
        raise ValueError(f'SHA256_MISMATCH: remote={remote_sha} local={local_sha}')
    return raw_bytes, local_sha


# ---------------- MCP Tool Definitions (Strict OpenAI/Gemini/Claude Compatible Schemas) ----------------

TRANSPORT_PROP = {
    'type': 'string',
    'enum': ['auto', 'clipboard', 'qrun', 'ocr'],
    'default': 'auto',
    'description': (
        'Execution return channel: `auto` (default: single-shot paste + lossless clipboard return '
        'with seamless passive OCR fallback if clipboard sync is off), `clipboard` (lossless paste + clipboard), '
        '`qrun` (macOS QRUN bottom-bar button trigger bypassing keyboard blocking), or `ocr` (legacy screenshot OCR).'
    ),
}

NON_QRUN_TRANSPORT_PROP = {
    'type': 'string',
    'enum': ['auto', 'clipboard', 'ocr'],
    'default': 'auto',
    'description': (
        'Execution return channel (`auto`, `clipboard`, or `ocr`). `qrun` is disallowed for '
        'credential-bearing probes and session cleanup (use console Read-Host / interactive parent session).'
    ),
}

PG_SSLMODE_VALUES = ('disable', 'prefer', 'require')

PG_SSLMODE_PROP = {
    'type': 'string',
    'enum': ['disable', 'prefer', 'require'],
    'default': 'prefer',
    'description': (
        'PostgreSQL TLS negotiation mode (aligned with libpq; ignores ambient `PGSSLMODE`; '
        'exact lowercase string, omitted/`null` defaults to `prefer`): '
        '`prefer` (default: send SSLRequest, upgrade on `S`, fall back to plaintext only on `N`/EOF/RST/`E` '
        'or missing remote Python/Node `ssl`/`tls` module), `require` (must upgrade to TLS; never downgrades '
        'to plaintext), or `disable` (plaintext TCP). `prefer`/`require` encrypt transport without verifying '
        'server certificates.'
    ),
}

WINDOW_ID_PROP = {
    'type': 'integer',
    'description': (
        'Optional exact ToDesk terminal window ID (from `todesk_status.terminalWindows`). '
        'Enforces Fail-Closed matching against legal active terminal windows.'
    ),
}

BACKEND_PROP = {
    'type': 'string',
    'enum': ['auto', 'cua_background', 'foreground'],
    'default': 'auto',
    'description': (
        'Delivery backend: `auto` (default: macOS uses zero-focus/zero-mouse cua-driver background '
        'mode for non-clipboard queries when ready, automatically routing lossless clipboard/fetch/Windows '
        'to `foreground`), `cua_background` (force macOS background delivery), or `foreground` (legacy activation).'
    ),
}

TOOLS = [
    {
        'name': 'todesk_status',
        'description': (
            'Read-only preflight check of local ToDesk Remote Terminal window readiness '
            '(macOS with AXActivationPoint discrimination & cua-driver background capability / Windows) '
            'and optional redacted inspection of a hospital environment Markdown file (`<医院环境信息>.md`). Never clicks or types.'
        ),
        'inputSchema': {
            'type': 'object',
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Optional path to hospital environment `.md` file to inspect endpoints & usernames (passwords redacted).',
                },
                'window_title': {
                    'type': 'string',
                    'description': 'Optional substring filter when multiple ToDesk terminal windows are open.',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'check_session_health': {
                    'type': 'boolean',
                    'description': (
                        'Optional read-only check for embedded ToDesk disconnect modals on active terminal windows '
                        '(defaults to true on macOS when <=4 legal windows and Screen Recording is granted; false on Windows).'
                    ),
                },
            },
        },
    },
    {
        'name': 'todesk_loki_query',
        'description': (
            'One-shot hospital Grafana/Loki log query over ToDesk Remote Terminal. '
            'Reads Loki credentials from `env_md_path` in local memory (never exposed to LLM), '
            'runs `query_range` (ASCII or Chinese keywords supported), strips containerd CRI '
            'prefixes, sorts streams chronologically, and returns lossless clipboard or native-OCR text.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['env_md_path', 'logql'],
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Local path to hospital environment `.md` file containing Loki/Grafana table row.',
                },
                'logql': {
                    'type': 'string',
                    'description': 'LogQL query, e.g. `{app="df-sapi"} |= "yiDongHl"` or `{app="df-oapi"} |= "error"`. Keep broad gateway queries narrow in time.',
                },
                'minutes_ago': {
                    'type': 'integer',
                    'description': 'Lookback window in minutes when `start_time`/`end_time` are omitted (default: 30).',
                    'default': 30,
                },
                'start_time': {
                    'type': 'string',
                    'description': 'Optional explicit hospital local start time `YYYY-MM-DD HH:MM:SS`.',
                },
                'end_time': {
                    'type': 'string',
                    'description': 'Optional explicit hospital local end time `YYYY-MM-DD HH:MM:SS`.',
                },
                'limit': {
                    'type': 'integer',
                    'description': 'Maximum log entries to fetch (default: 30, max: 100).',
                    'default': 30,
                },
                'direction': {
                    'type': 'string',
                    'enum': ['BACKWARD', 'FORWARD'],
                    'default': 'BACKWARD',
                },
                'window_title': {
                    'type': 'string',
                    'description': 'Optional ToDesk terminal window title filter.',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'wait_ms': {
                    'type': 'integer',
                    'default': 5000,
                },
                'transport': NON_QRUN_TRANSPORT_PROP,
            },
        },
    },
    {
        'name': 'todesk_pg_readonly',
        'description': (
            'One-shot read-only PostgreSQL query over ToDesk Remote Terminal (auto-selects remote '
            'Python 3 or falls back to zero-dependency Node.js PG v3 client; zero psql/psycopg2/npm needed; '
            'supports Trust/Cleartext/MD5/SCRAM-SHA-256 and SSLRequest/TLS via `sslmode=disable|prefer|require`, '
            'default `prefer`; `prefer`/`require` encrypt transport without verifying certificates). '
            'Enforces single-statement SELECT/WITH/SHOW/EXPLAIN + `BEGIN TRANSACTION READ ONLY` + 8s '
            'statement_timeout + `ROLLBACK`. Note: `ok: true` means only that the remote PowerShell probe '
            'ran to `END`; inspect `terminalText`, `pgErrorCode`, and `pgErrorHint` for SQL or connection errors.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['env_md_path', 'sql'],
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Local path to hospital environment `.md` file containing PostgreSQL row.',
                },
                'sql': {
                    'type': 'string',
                    'description': 'Primary read-only SQL query (`SELECT ...`). Chinese string literals are supported.',
                },
                'extra_sql': {
                    'type': 'array',
                    'items': {'type': 'string'},
                    'description': 'Optional additional read-only SQL queries executed in the same connection.',
                },
                'dbname': {
                    'type': 'string',
                    'description': 'PostgreSQL database name (default: `df_his`).',
                    'default': 'df_his',
                },
                'sslmode': PG_SSLMODE_PROP,
                'max_rows': {
                    'type': 'integer',
                    'description': 'Maximum rows printed per query (default: 12, max: 50).',
                    'default': 12,
                },
                'window_title': {
                    'type': 'string',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'wait_ms': {
                    'type': 'integer',
                    'default': 5500,
                },
                'transport': NON_QRUN_TRANSPORT_PROP,
            },
        },
    },
    {
        'name': 'todesk_nacos_get',
        'description': (
            'One-shot hospital Nacos namespace & configuration reader over ToDesk Remote Terminal. '
            'Automatically masks password/secret/token/key lines on the remote host before returning.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['env_md_path'],
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Local path to hospital environment `.md` file containing Nacos row.',
                },
                'data_id': {
                    'type': 'string',
                    'description': 'Optional Nacos `dataId` (e.g. `df-sapi.yml`). Omit to list namespaces and config IDs.',
                },
                'namespace': {
                    'type': 'string',
                    'description': 'Optional Nacos namespace ID or display name (e.g. `prod`).',
                },
                'group': {
                    'type': 'string',
                    'default': 'DEFAULT_GROUP',
                },
                'grep_pattern': {
                    'type': 'string',
                    'description': 'Optional regex filter for returned configuration lines.',
                },
                'window_title': {
                    'type': 'string',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'wait_ms': {
                    'type': 'integer',
                    'default': 4800,
                },
                'transport': NON_QRUN_TRANSPORT_PROP,
            },
        },
    },
    {
        'name': 'todesk_skywalking_query',
        'description': (
            'One-shot read-only SkyWalking 8.x GraphQL query over ToDesk Remote Terminal. '
            'Supports `list_services`, `error_traces` (`queryBasicTraces(traceState: ERROR)`), and '
            '`trace_detail` (`queryTrace(traceId)` with Span Logs & stack traces). Uses PS 5.1 '
            '`Invoke-WebRequest -UseBasicParsing` + UTF-8 `RawContentStream` to avoid `Invoke-RestMethod` `__type` crash.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['action'],
            'properties': {
                'action': {
                    'type': 'string',
                    'enum': ['list_services', 'error_traces', 'trace_detail'],
                    'description': 'Query operation: `list_services`, `error_traces`, or `trace_detail`.',
                },
                'skywalking_url': {
                    'type': 'string',
                    'description': 'SkyWalking base URL or `/graphql` endpoint (e.g. `http://10.0.0.15:28080`). Optional if present in `env_md_path`.',
                },
                'env_md_path': {
                    'type': 'string',
                    'description': 'Optional hospital `.md` path to auto-resolve SkyWalking URL and scrub secrets.',
                },
                'service_keyword': {
                    'type': 'string',
                    'description': 'Optional service name regex/keyword filter (used by `list_services` and `error_traces`).',
                },
                'service_id': {
                    'type': 'string',
                    'description': 'Optional explicit SkyWalking `serviceId` (used by `error_traces`).',
                },
                'trace_id': {
                    'type': 'string',
                    'description': 'SkyWalking `traceId` (required when `action="trace_detail"`).',
                },
                'minutes_ago': {
                    'type': 'integer',
                    'default': 60,
                    'description': 'Lookback window in minutes when `start_time`/`end_time` are omitted (default: 60).',
                },
                'start_time': {
                    'type': 'string',
                    'description': 'Optional hospital local start time `YYYY-MM-DD HH:MM:SS`.',
                },
                'end_time': {
                    'type': 'string',
                    'description': 'Optional hospital local end time `YYYY-MM-DD HH:MM:SS`.',
                },
                'limit': {
                    'type': 'integer',
                    'default': 10,
                    'description': 'Max error traces returned for `error_traces` (default: 10, max: 50).',
                },
                'window_title': {
                    'type': 'string',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'wait_ms': {
                    'type': 'integer',
                    'default': 5500,
                },
                'transport': TRANSPORT_PROP,
            },
        },
    },
    {
        'name': 'todesk_fetch_file',
        'description': (
            'Losslessly fetch a small read-only file from the remote Windows host over ToDesk '
            'clipboard channel (Base64 + strict local/remote SHA-256 verification). Enforces file '
            'size cap (default 256 KB, hard cap 512 KB) and blocks credential/private-key file paths.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['remote_path', 'local_path'],
            'properties': {
                'remote_path': {
                    'type': 'string',
                    'description': 'Remote Windows file path (e.g. `C:\\logs\\app.log` or `D:\\docs\\sample.pdf`).',
                },
                'local_path': {
                    'type': 'string',
                    'description': 'Local destination file path to save the verified bytes.',
                },
                'max_bytes': {
                    'type': 'integer',
                    'default': DEFAULT_FETCH_MAX_BYTES,
                    'description': 'Maximum allowed file size in bytes (default: 262144 / 256 KB, hard max: 524288 / 512 KB).',
                },
                'text_redact': {
                    'type': 'boolean',
                    'default': False,
                    'description': 'When true, treat fetched file as UTF-8 text and redact passwords/tokens before writing locally.',
                },
                'env_md_path': {
                    'type': 'string',
                    'description': 'Optional hospital `.md` path used to scrub known secrets when `text_redact=true`.',
                },
                'transport': {
                    'type': 'string',
                    'enum': ['auto', 'clipboard', 'qrun'],
                    'default': 'auto',
                    'description': 'Lossless clipboard trigger mode (`auto`/`clipboard` or macOS `qrun`). OCR is not permitted for file transfer.',
                },
                'window_title': {
                    'type': 'string',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'timeout_sec': {
                    'type': 'integer',
                    'default': 30,
                },
            },
        },
    },
    {
        'name': 'todesk_exec_powershell',
        'description': (
            'Universal escape hatch: execute a pure-ASCII Windows PowerShell 5.1 script over ToDesk '
            '(validated by `pscheck.py`, Base64+Deflate wrapped, dual-backend cua_background/foreground '
            'and dual-channel clipboard/QRUN/OCR with optional `utf8_native`) OR passively capture & OCR '
            'the current terminal screen (`passive_capture_only=true` with zero clicks/keystrokes).'
        ),
        'inputSchema': {
            'type': 'object',
            'properties': {
                'script': {
                    'type': 'string',
                    'description': 'Pure-ASCII PowerShell 5.1 script to run (never use bare `exit`; wrap in `try/catch`). Required unless `passive_capture_only=true`.',
                },
                'passive_capture_only': {
                    'type': 'boolean',
                    'description': 'When true, performs ZERO mouse/keyboard actions and only captures + OCRs the current ToDesk terminal window.',
                    'default': False,
                },
                'env_md_path': {
                    'type': 'string',
                    'description': 'Optional hospital `.md` path used strictly to scrub any known secrets from output.',
                },
                'window_title': {
                    'type': 'string',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'wait_ms': {
                    'type': 'integer',
                    'default': 4500,
                },
                'transport': TRANSPORT_PROP,
                'utf8_native': {
                    'type': 'boolean',
                    'description': 'Force UTF-8 native process encoding (`[Console]::OutputEncoding` & `$OutputEncoding`). Auto-enabled when omitted if script invokes `node`/`python`/`curl`.',
                },
                'max_chars': {
                    'type': 'integer',
                    'default': todesk_exec.DEFAULT_MAX_CHARS,
                    'description': 'Max output chars returned via lossless clipboard channel (default: 200000).',
                },
                'btn_x': {
                    'type': 'number',
                    'default': todesk_exec.DEFAULT_QRUN_BTN_X,
                    'description': 'Optional QRUN button X offset from window left edge (default: 62).',
                },
                'btn_y': {
                    'type': 'number',
                    'default': todesk_exec.DEFAULT_QRUN_BTN_Y,
                    'description': 'Optional QRUN button Y offset from window bottom edge (default: 16).',
                },
            },
        },
    },
    {
        'name': 'todesk_cleanup',
        'description': (
            'Mandatory post-troubleshooting cleanup: wipe `$global:loki*`, `$global:nacos*`, '
            '`$global:pg*`, `$global:sec*` variables from the remote PowerShell session and verify `LEFT=0`.'
        ),
        'inputSchema': {
            'type': 'object',
            'properties': {
                'window_title': {
                    'type': 'string',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
                'transport': NON_QRUN_TRANSPORT_PROP,
            },
        },
    },
    {
        'name': 'todesk_dismiss_disconnect_dialog',
        'description': (
            'Safely dismiss an embedded ToDesk disconnect modal ("安全提示：连接已断开 / 确定") inside a '
            'ToDesk Remote Terminal window. Enforces Fail-Closed pre-check + in-lock latest-frame TOCTOU '
            'verification, clicks the verified confirm button at most once, and verifies dismissal.'
        ),
        'inputSchema': {
            'type': 'object',
            'properties': {
                'window_title': {
                    'type': 'string',
                    'description': 'Optional ToDesk terminal window title filter.',
                },
                'window_id': WINDOW_ID_PROP,
                'backend': BACKEND_PROP,
            },
        },
    },
]


# ---------------- Tool Execution Handlers ----------------

def _probe_window_disconnect_health(win, timeout_sec=2.0):
    """Read-only, zero-click disconnect modal check for one terminal window.

    Writes temporary PNG strictly under `_ensure_private_capture_dir()` (0o700), deletes unconditionally
    in `finally`, and NEVER returns raw OCR text.
    """
    wid = int(win.get('windowId', 0) or 0)
    if wid <= 0:
        return {'checked': False, 'disconnected': False}
    prefix = _make_capture_prefix('health')
    raw_png = f'{prefix}_win.png'
    created = [raw_png]
    try:
        if os.name == 'nt':
            rect = (int(win.get('x', 0)), int(win.get('y', 0)), int(win.get('width', 0)), int(win.get('height', 0)))
            if rect[2] <= 0 or rect[3] <= 0:
                return {'checked': False, 'disconnected': False}
            todesk_exec._win_capture_rect(rect, raw_png, raw_png)
        else:
            sc = subprocess.run(
                ['screencapture', '-x', '-o', '-l', str(wid), raw_png],
                stderr=subprocess.DEVNULL,
                timeout=max(0.5, min(float(timeout_sec), 2.5)),
            )
            if sc.returncode != 0 or not os.path.isfile(raw_png):
                return {'checked': False, 'disconnected': False}
        ocr = native_ocr.recognize_image(raw_png, timeout_sec=max(0.5, float(timeout_sec)))
        if not ocr.get('ok'):
            return {'checked': False, 'disconnected': False}
        disc = todesk_exec.detect_disconnect_dialog(ocr.get('text', ''), ocr_boxes=ocr.get('boxes'))
        return {'checked': True, 'disconnected': bool(disc.get('detected'))}
    except Exception:
        return {'checked': False, 'disconnected': False}
    finally:
        _cleanup_capture_files(created)


def handle_todesk_status(args):
    try:
        data = todesk_exec.query_preflight_state()
    except Exception as exc:
        data = {
            'screenCaptureAccess': False,
            'screenLocked': False,
            'frontmostApp': 'unsupported',
            'windows': [],
            'offScreenWindows': [],
            'preflightNote': str(exc),
        }
    wins = data.get('windows', [])
    legal_wins = todesk_exec.list_legal_terminal_windows(wins)
    offscreen_terms = todesk_exec.list_offscreen_terminal_windows(data.get('offScreenWindows', []), wins)

    # Fault 4: Optional read-only disconnect health check (macOS <=4 windows default True; Windows default False)
    explicit_health = args.get('check_session_health') if 'check_session_health' in args else None
    if explicit_health is None:
        do_health = bool(
            sys.platform == 'darwin'
            and data.get('screenCaptureAccess')
            and not data.get('screenLocked')
            and 0 < len(legal_wins) <= 4
        )
    else:
        do_health = bool(explicit_health and data.get('screenCaptureAccess') and not data.get('screenLocked'))

    health_by_wid = {}
    if do_health:
        budget_deadline = time.monotonic() + 4.0
        for w in legal_wins:
            rem = budget_deadline - time.monotonic()
            if rem <= 0.35:
                break
            wid = int(w.get('windowId', 0) or 0)
            health_by_wid[wid] = _probe_window_disconnect_health(w, timeout_sec=min(2.0, rem))

    disconnected_wids = {
        wid for wid, h in health_by_wid.items() if h.get('disconnected')
    }
    terminal_windows = []
    for w in legal_wins:
        wid = int(w.get('windowId', 0) or 0)
        is_disc = wid in disconnected_wids
        terminal_windows.append({
            'windowId': wid,
            'pid': int(w.get('pid', 0) or 0),
            'title': str(w.get('title', '')),
            'axMain': bool(w.get('axMain', False)),
            'width': int(w.get('width', 0) or 0),
            'height': int(w.get('height', 0) or 0),
            'connected': not is_disc,
            'disconnectedDialogDetected': is_disc,
        })

    want_wid = args.get('window_id')
    want_title = args.get('window_title')
    target_err = None
    best = None
    best_disconnected = False
    if want_wid is not None or (want_title is not None and str(want_title).strip()):
        try:
            cand = todesk_exec.resolve_target_window_from_list(
                wins,
                window_title=want_title,
                window_id=want_wid,
            )
            if int(cand.get('windowId', 0) or 0) in disconnected_wids:
                best_disconnected = True
                best = None
                target_err = (
                    f"TODESK_SESSION_DISCONNECTED: Target terminal window {cand.get('windowId')} "
                    'displays an embedded ToDesk disconnect modal.'
                )
            else:
                best = cand
        except Exception as exc:
            target_err = str(exc)
    else:
        connected_wins = [w for w in wins if int(w.get('windowId', 0) or 0) not in disconnected_wids]
        best = todesk_exec.select_best_window(connected_wins, None)
        if best is None and disconnected_wids:
            best_disconnected = True

    cua_bg = todesk_exec.probe_cua_background_status(check_recording=True)
    ready = bool(data.get('screenCaptureAccess') and not data.get('screenLocked') and best)
    result = {
        'hostOs': 'windows' if os.name == 'nt' else sys.platform,
        'screenCaptureAccess': data.get('screenCaptureAccess'),
        'accessibilityAccess': data.get('accessibilityAccess'),
        'screenLocked': data.get('screenLocked'),
        'frontmostApp': data.get('frontmostApp'),
        'todeskWindows': wins,
        'terminalWindows': terminal_windows,
        'offScreenTerminalWindows': offscreen_terms,
        'cuaBackground': cua_bg,
        'selectedTerminalWindow': best,
        'window_id': int(best['windowId']) if best else None,
        'supportedTransports': ['auto', 'clipboard', 'qrun', 'ocr'] if sys.platform == 'darwin' else ['auto', 'clipboard', 'ocr'],
        'supportedBackends': ['auto', 'cua_background', 'foreground'] if sys.platform == 'darwin' else ['auto', 'foreground'],
        'ready': ready,
    }
    if target_err:
        result['targetWindowError'] = target_err
    if not ready:
        if best_disconnected:
            result['reason'] = 'session_disconnected'
            result['actionHint'] = (
                '当前 ToDesk 远程终端窗口存在「连接已断开」内嵌弹窗；请先调用 todesk_dismiss_disconnect_dialog 清理弹窗并重新连接。'
            )
        elif not terminal_windows and offscreen_terms:
            result['reason'] = 'window_in_other_space_or_minimized'
            result['actionHint'] = (
                '检测到 ToDesk 远程终端窗口位于其它桌面空间（Space）或已最小化；请先切回该窗口所在桌面/取消最小化后再执行。'
            )
    if best:
        result['safeGeometry'] = todesk_exec.compute_safe_geometry(best)

    md_path = args.get('env_md_path')
    if md_path:
        expanded = os.path.expanduser(md_path)
        if not os.path.isfile(expanded):
            result['hospitalEnvError'] = f'File not found: {expanded}'
        else:
            svcs = env_runner.parse_hospital_env_md(expanded)
            collect_secrets_from_md(expanded)
            redacted = {}
            for k, v in svcs.items():
                d = dict(v)
                if 'secret' in d:
                    raw_sec = d.pop('secret')
                    d['hasSecret'] = bool(raw_sec and not _is_placeholder_secret(raw_sec))
                redacted[k] = d
            result['hospitalServices'] = redacted
    return result, False


def handle_todesk_loki_query(args):
    md_path = os.path.expanduser(args['env_md_path'])
    if not os.path.isfile(md_path):
        return {'ok': False, 'error': f'env_md_path not found: {md_path}'}, True
    svcs = env_runner.parse_hospital_env_md(md_path)
    lk = svcs.get('loki')
    if not lk or not lk.get('url'):
        return {'ok': False, 'error': 'No Loki/Grafana row found in env_md_path'}, True

    transport = str(args.get('transport', 'auto') or 'auto')
    backend = str(args.get('backend', 'auto') or 'auto')
    route = todesk_exec.resolve_backend_route(
        transport=transport,
        backend=backend,
        is_fetch_file=False,
        has_secret=bool(lk.get('secret')),
    )
    if not route.get('ok'):
        return route['error'], True

    run_tag = _make_run_tag()
    ps1 = build_loki_query_ps1(
        loki_url=lk['url'],
        loki_user=lk['user'],
        logql=args['logql'],
        minutes_ago=args.get('minutes_ago', 30),
        start_time=args.get('start_time'),
        end_time=args.get('end_time'),
        limit=args.get('limit', 30),
        direction=args.get('direction', 'BACKWARD'),
        run_tag=run_tag,
        raw_output=route['raw_output'],
    )
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=lk.get('secret', ''),
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=backend,
        wait_ms=args.get('wait_ms', 5000),
        extra_secrets=collect_secrets_from_md(md_path),
        expect_end_marker=True,
        run_tag=run_tag,
        transport=transport,
        utf8_native=True,
        _precomputed_route=route,
    )
    return res, not res.get('ok', False)


_PG_EX_CODE_RE = re.compile(
    r'^PG_EX:\s+[A-Za-z_][A-Za-z0-9_]*\s+'
    r'(PG_HBA_NO_ENCRYPTION|PG_SSL_REQUIRED:([A-Za-z0-9_]+)|PG_SSL_UNAVAILABLE|PG_SSL_ERR|PG_SSL_PROTO|PG_SSL_RETRY_TIMEOUT)'
    r'(?=[:\s]|$)'
)


def _enrich_pg_readonly_result(res, sslmode_requested):
    out = dict(res)
    out['sslModeRequested'] = sslmode_requested
    text = out.get('terminalText')
    tls_established = None
    if isinstance(text, str) and text:
        lines = [ln.strip() for ln in re.split(r'\r\n|\n|\r', text) if ln.strip()]
        has_ssl_unavail_warn = False
        has_no_enc_hint = False
        pg_ex_line = ''
        for ln in lines:
            if re.match(r'^Q\d+(?:_CNT=|\[|_ERR\b)', ln):
                break
            m_tls = re.match(r'^PG_TLS=([01])$', ln)
            if m_tls:
                if tls_established is None:
                    tls_established = (m_tls.group(1) == '1')
            elif re.match(r'^PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN\b', ln):
                has_ssl_unavail_warn = True
            elif re.match(r'^PG_HINT=SSL_REQUIRED_NO_ENCRYPTION\b', ln):
                has_no_enc_hint = True
            elif re.match(r'^PG_EX:\s*', ln):
                pg_ex_line = ln
                break

        if tls_established is not True:
            m_code = _PG_EX_CODE_RE.match(pg_ex_line) if pg_ex_line else None
            ex_code = m_code.group(1) if m_code else ''
            if has_no_enc_hint or ex_code == 'PG_HBA_NO_ENCRYPTION':
                out['pgErrorCode'] = 'PG_HBA_NO_ENCRYPTION'
                if has_ssl_unavail_warn:
                    out['pgErrorHint'] = (
                        '远端运行时缺 SSL/TLS 模块导致 prefer 回退明文被现场拒绝（pg_hba no encryption）；'
                        '请改用带 SSL/TLS 的运行环境或核查远程 Python _ssl/OpenSSL 与 Node tls 组件。'
                    )
                elif sslmode_requested == 'disable':
                    out['pgErrorHint'] = (
                        '现场要求 SSL/TLS 加密连接（pg_hba no encryption），并非单纯访问规则拒绝；'
                        '当前为 sslmode=disable，请改用 sslmode=require（或默认 prefer）。'
                    )
                elif sslmode_requested == 'prefer':
                    out['pgErrorHint'] = (
                        '现场要求 SSL/TLS 加密连接（pg_hba no encryption），并非单纯访问规则拒绝；'
                        '当前已为 sslmode=prefer，请核查远端 SSL 模块、代理是否支持 SSLRequest '
                        '或服务端 SSL/证书配置，必要时显式指定 sslmode=require。'
                    )
                else:
                    out['pgErrorHint'] = (
                        '现场要求 SSL/TLS 加密连接（pg_hba no encryption），并非单纯访问规则拒绝；'
                        '当前已为 sslmode=require，请核查远端 SSL 模块、代理是否支持 SSLRequest '
                        '或服务端 SSL/证书配置。'
                    )
            elif m_code:
                if ex_code.startswith('PG_SSL_REQUIRED:'):
                    detail = m_code.group(2)
                    out['pgErrorCode'] = 'PG_SSL_REQUIRED'
                    out['pgErrorHint'] = (
                        f'当前 sslmode=require 强制要求 SSL，但服务端未接受 SSLRequest（{detail}），'
                        '已拒绝明文降级；请核查服务端/PgBouncer SSL 配置或确认是否应改用 sslmode=disable。'
                    )
                elif ex_code == 'PG_SSL_UNAVAILABLE':
                    out['pgErrorCode'] = 'PG_SSL_UNAVAILABLE'
                    out['pgErrorHint'] = (
                        '当前 sslmode=require，但远端运行时缺少 SSL/TLS 模块（_ssl/OpenSSL 或 Node tls），'
                        '已拒绝明文降级；请改用带 SSL/TLS 的运行环境或修复远程组件。'
                    )
                elif ex_code == 'PG_SSL_ERR':
                    out['pgErrorCode'] = 'PG_SSL_ERR'
                    out['pgErrorHint'] = (
                        '服务端已接受 SSLRequest（响应 S），但 TLS 握手失败（未回退明文）；'
                        '请核查远端 Python/Node OpenSSL 版本与服务端 TLS 协议版本/密码套件/证书配置。'
                    )
                elif ex_code == 'PG_SSL_PROTO':
                    out['pgErrorCode'] = 'PG_SSL_PROTO'
                    out['pgErrorHint'] = (
                        '服务端对 SSLRequest 返回了异常字节或 S 后存在尾随字节（未回退明文）；'
                        '请核查目标端口是否为 PostgreSQL/PgBouncer 或代理协议兼容性。'
                    )
                elif ex_code == 'PG_SSL_RETRY_TIMEOUT':
                    out['pgErrorCode'] = 'PG_SSL_RETRY_TIMEOUT'
                    out['pgErrorHint'] = (
                        'prefer 模式下 SSLRequest 失败后明文重试已超出总超时预算；请核查网络连通性或显式指定 sslmode=disable。'
                    )
    out['tlsEstablished'] = tls_established
    return out


def handle_todesk_pg_readonly(args):
    md_path = os.path.expanduser(args['env_md_path'])
    if not os.path.isfile(md_path):
        return {'ok': False, 'error': f'env_md_path not found: {md_path}'}, True
    svcs = env_runner.parse_hospital_env_md(md_path)
    pg = svcs.get('postgresql')
    if not pg or not pg.get('host'):
        return {'ok': False, 'error': 'No PostgreSQL row found in env_md_path'}, True

    if 'sslmode' not in args or args.get('sslmode') is None:
        sslmode = 'prefer'
    else:
        raw_sslmode = args.get('sslmode')
        if not isinstance(raw_sslmode, str) or raw_sslmode not in PG_SSLMODE_VALUES:
            return {
                'ok': False,
                'stage': 'invalid_sslmode',
                'error_code': 'INVALID_SSLMODE',
                'error': f'Unsupported sslmode {raw_sslmode!r}; expected exact string: disable, prefer, or require',
            }, True
        sslmode = raw_sslmode

    raw_sql = args.get('sql', '')
    queries = list(raw_sql) if isinstance(raw_sql, list) else ([raw_sql] if raw_sql else [])
    extra_sql = args.get('extra_sql')
    if isinstance(extra_sql, list):
        queries.extend(str(q) for q in extra_sql if str(q).strip())
    if not queries:
        return {'ok': False, 'error': 'At least one read-only SQL query is required'}, True

    transport = str(args.get('transport', 'auto') or 'auto')
    backend = str(args.get('backend', 'auto') or 'auto')
    route = todesk_exec.resolve_backend_route(
        transport=transport,
        backend=backend,
        is_fetch_file=False,
        has_secret=bool(pg.get('secret')),
    )
    if not route.get('ok'):
        return route['error'], True

    run_tag = _make_run_tag()
    with tempfile.TemporaryDirectory() as td:
        ps1_out = os.path.join(td, 'pg_ro.ps1')
        cmd = [
            sys.executable, '-I', '-X', 'utf8', BUILD_PG_SCRIPT,
            '--host', pg['host'],
            '--port', str(pg['port']),
            '--user', pg['user'],
            '--dbname', str(args.get('dbname', 'df_his')),
            '--sslmode', sslmode,
            '--max-rows', str(min(max(1, int(args.get('max_rows', 12))), 50)),
            '--run-tag', run_tag,
            '--out', ps1_out,
        ]
        if route['raw_output']:
            cmd.append('--raw-output')
        for q in queries:
            cmd.extend(['--sql', str(q)])
        b_res = subprocess.run(cmd, capture_output=True, encoding='utf-8', errors='replace', timeout=15)
        if b_res.returncode != 0:
            return {'ok': False, 'error': (b_res.stderr or b_res.stdout).strip()}, True
        with open(ps1_out, 'r', encoding='ascii') as f:
            ps1_content = f.read()

    res = execute_ps_and_ocr(
        ps1_content=ps1_content,
        secret_value=pg.get('secret', ''),
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=backend,
        wait_ms=args.get('wait_ms', 5500),
        extra_secrets=collect_secrets_from_md(md_path),
        expect_end_marker=True,
        run_tag=run_tag,
        transport=transport,
        utf8_native=True,
        _precomputed_route=route,
    )
    enriched = _enrich_pg_readonly_result(res, sslmode)
    return enriched, not enriched.get('ok', False)


def handle_todesk_nacos_get(args):
    md_path = os.path.expanduser(args['env_md_path'])
    if not os.path.isfile(md_path):
        return {'ok': False, 'error': f'env_md_path not found: {md_path}'}, True
    svcs = env_runner.parse_hospital_env_md(md_path)
    nc = svcs.get('nacos')
    if not nc or not nc.get('url'):
        return {'ok': False, 'error': 'No Nacos row found in env_md_path'}, True

    transport = str(args.get('transport', 'auto') or 'auto')
    backend = str(args.get('backend', 'auto') or 'auto')
    route = todesk_exec.resolve_backend_route(
        transport=transport,
        backend=backend,
        is_fetch_file=False,
        has_secret=bool(nc.get('secret')),
    )
    if not route.get('ok'):
        return route['error'], True

    run_tag = _make_run_tag()
    ps1 = build_nacos_query_ps1(
        nacos_url=nc['url'],
        nacos_user=nc['user'],
        data_id=args.get('data_id', ''),
        namespace=args.get('namespace', ''),
        group=args.get('group', 'DEFAULT_GROUP'),
        grep_pattern=args.get('grep_pattern', ''),
        run_tag=run_tag,
        raw_output=route['raw_output'],
    )
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=nc.get('secret', ''),
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=backend,
        wait_ms=args.get('wait_ms', 4800),
        extra_secrets=collect_secrets_from_md(md_path),
        expect_end_marker=True,
        run_tag=run_tag,
        transport=transport,
        utf8_native=True,
        _precomputed_route=route,
    )
    return res, not res.get('ok', False)


def handle_todesk_skywalking_query(args):
    md_path = args.get('env_md_path')
    sw_url = str(args.get('skywalking_url') or '').strip()
    secrets_list = collect_secrets_from_md(md_path)
    if not sw_url and md_path:
        expanded = os.path.expanduser(md_path)
        if not os.path.isfile(expanded):
            return {'ok': False, 'error': f'env_md_path not found: {expanded}'}, True
        svcs = env_runner.parse_hospital_env_md(expanded)
        sw = svcs.get('skywalking')
        if sw and sw.get('url'):
            sw_url = sw['url']
    if not sw_url:
        return {'ok': False, 'error': 'Provide `skywalking_url` or an `env_md_path` containing a SkyWalking row'}, True

    run_tag = _make_run_tag()
    ps1 = build_skywalking_query_ps1(
        skywalking_url=sw_url,
        action=args['action'],
        service_keyword=args.get('service_keyword', ''),
        service_id=args.get('service_id', ''),
        trace_id=args.get('trace_id', ''),
        minutes_ago=args.get('minutes_ago', 60),
        start_time=args.get('start_time'),
        end_time=args.get('end_time'),
        limit=args.get('limit', 10),
        run_tag=run_tag,
    )
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=None,
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=args.get('backend', 'auto'),
        wait_ms=args.get('wait_ms', 5500),
        extra_secrets=secrets_list,
        expect_end_marker=True,
        run_tag=run_tag,
        transport=args.get('transport', 'auto'),
        utf8_native=True,
    )
    return res, not res.get('ok', False)


def handle_todesk_fetch_file(args):
    secrets_list = collect_secrets_from_md(args.get('env_md_path'))
    remote_path = args.get('remote_path', '')
    local_path = os.path.expanduser(str(args.get('local_path') or '').strip())
    if not local_path or '\x00' in local_path:
        return {'ok': False, 'error': 'Valid `local_path` is required'}, True

    raw_transport = str(args.get('transport', 'auto') or 'auto').strip().lower()
    if raw_transport == 'ocr':
        return {
            'ok': False,
            'error': 'FETCH_REQUIRES_LOSSLESS_TRANSPORT: `todesk_fetch_file` requires lossless clipboard (`clipboard` or `qrun`), not `ocr`.',
        }, True
    mode = 'qrun' if raw_transport == 'qrun' else 'clipboard'
    backend = str(args.get('backend', 'auto') or 'auto').strip().lower()
    route = todesk_exec.resolve_backend_route(
        transport=mode,
        backend=backend,
        is_fetch_file=True,
        has_secret=False,
    )
    if not route.get('ok'):
        return route['error'], True

    max_bytes = int(args.get('max_bytes', DEFAULT_FETCH_MAX_BYTES))
    if max_bytes < 1 or max_bytes > HARD_FETCH_MAX_BYTES:
        return {
            'ok': False,
            'error': f'FETCH_MAX_BYTES_EXCEEDED: max_bytes={max_bytes} outside allowed range 1..{HARD_FETCH_MAX_BYTES}',
        }, True

    try:
        run_tag = _make_run_tag()
        ps1 = build_fetch_file_ps1(remote_path=remote_path, max_bytes=max_bytes, run_tag=run_tag)
    except Exception as exc:
        return {'ok': False, 'error': redact_text_lines(f'{type(exc).__name__}: {exc}', secrets_list)}, True

    needed_chars = max(todesk_exec.DEFAULT_MAX_CHARS, int(max_bytes * 1.45) + 4096)
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=None,
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=backend,
        wait_ms=5000,
        extra_secrets=[],
        expect_end_marker=True,
        run_tag=run_tag,
        transport=mode,
        utf8_native=True,
        max_chars=needed_chars,
        timeout_sec=int(args.get('timeout_sec', 30)),
        _precomputed_route=route,
    )
    if not res.get('ok'):
        err_res = dict(res)
        if 'error' in err_res:
            err_res['error'] = redact_text_lines(err_res['error'], secrets_list)
        return err_res, True

    try:
        raw_bytes, remote_sha = parse_and_verify_fetch_output(res.get('terminalText', ''), max_bytes=max_bytes)
    except Exception as exc:
        return {
            'ok': False,
            'transport_used': res.get('transport_used', mode),
            'backend_used': res.get('backend_used', 'foreground'),
            **(({'window_id': res['window_id']}) if res.get('window_id') is not None else {}),
            'error': redact_text_lines(f'{type(exc).__name__}: {exc}', secrets_list),
        }, True

    text_redact = bool(args.get('text_redact', False))
    write_bytes = raw_bytes
    written_sha = remote_sha
    if text_redact:
        decoded = raw_bytes.decode('utf-8', errors='replace')
        scrubbed = redact_text_lines(decoded, secrets_list)
        write_bytes = scrubbed.encode('utf-8')
        written_sha = hashlib.sha256(write_bytes).hexdigest().upper()

    parent = os.path.dirname(os.path.abspath(local_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp_path = f'{local_path}.tmp.{os.getpid()}.{threading.get_ident()}.{secrets.token_hex(4)}'
    try:
        with open(tmp_path, 'wb') as f:
            f.write(write_bytes)
        os.replace(tmp_path, local_path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass

    out_payload = {
        'ok': True,
        'transport_used': res.get('transport_used', mode),
        'backend_used': res.get('backend_used', 'foreground'),
        'backend_reason': res.get('backend_reason', route.get('backend_reason')),
        'remotePath': remote_path,
        'localPath': local_path,
        'bytes': len(write_bytes),
        'sha256': written_sha,
        'remoteSha256': remote_sha,
        'redacted': text_redact,
    }
    if res.get('window_id') is not None:
        out_payload['window_id'] = res['window_id']
    return out_payload, False


def handle_todesk_exec_powershell(args):
    secrets_list = collect_secrets_from_md(args.get('env_md_path'))
    backend = str(args.get('backend', 'auto') or 'auto').strip().lower()
    if args.get('passive_capture_only'):
        route = todesk_exec.resolve_backend_route(
            transport='ocr',
            backend=backend,
            is_fetch_file=False,
            has_secret=False,
        )
        if not route.get('ok'):
            return route['error'], True
        try:
            pre_best, _, _ = todesk_exec.resolve_target_window(
                window_title=args.get('window_title'),
                window_id=args.get('window_id'),
            )
            target_wid = int(pre_best['windowId'])
            target_pid = int(pre_best.get('pid', 0) or 0)
        except Exception as exc:
            return {'ok': False, 'stage': 'resolve_target_window', 'error': redact_text(str(exc), secrets_list)}, True

        if route['effective_backend'] == 'cua_background' and target_pid > 0:
            session_id = f'his_td_passive_w{target_wid}_{os.getpid()}_{threading.get_ident()}_{secrets.token_hex(2)}'
            try:
                res = _background_capture_and_ocr(
                    pid=target_pid,
                    window_id=target_wid,
                    session_id=session_id,
                    secrets_to_scrub=secrets_list,
                    expect_end_marker=False,
                    max_passive_polls=0,
                    initial_wait_ms=max(0, int(args.get('wait_ms', 0))),
                )
            finally:
                todesk_exec.cua_end_session(session_id, timeout_sec=3.0)
        else:
            res = _passive_capture_and_ocr(
                window_title=args.get('window_title'),
                window_id=target_wid,
                secrets_to_scrub=secrets_list,
                expect_end_marker=False,
                max_passive_polls=0,
                initial_wait_ms=max(0, int(args.get('wait_ms', 0))),
            )
            res['backend_used'] = 'foreground'
            res['window_id'] = target_wid
        if res.get('ok'):
            res['passiveCaptureOnly'] = True
        return res, not res.get('ok', False)

    script = args.get('script', '')
    if not script.strip():
        return {'ok': False, 'error': '`script` is required unless `passive_capture_only=true`'}, True

    explicit_utf8 = args.get('utf8_native') if 'utf8_native' in args else None
    utf8_native = resolve_utf8_native(script, explicit=explicit_utf8)
    expect_end = ('END ' in script or 'CLEANUP_OK' in script)
    res = execute_ps_and_ocr(
        ps1_content=script,
        secret_value=None,
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=backend,
        wait_ms=args.get('wait_ms', 4500),
        extra_secrets=secrets_list,
        expect_end_marker=expect_end,
        transport=args.get('transport', 'auto'),
        utf8_native=utf8_native,
        max_chars=args.get('max_chars', todesk_exec.DEFAULT_MAX_CHARS),
        btn_x=args.get('btn_x', todesk_exec.DEFAULT_QRUN_BTN_X),
        btn_y=args.get('btn_y', todesk_exec.DEFAULT_QRUN_BTN_Y),
    )
    return res, not res.get('ok', False)


def handle_todesk_cleanup(args):
    transport = str(args.get('transport', 'auto') or 'auto').strip().lower()
    if transport == 'qrun':
        return {
            'ok': False,
            'transport_used': 'qrun',
            'error': (
                'CLEANUP_UNSUPPORTED_TRANSPORT: `todesk_cleanup` cannot use `qrun` because QRUN runs '
                'in an isolated child PowerShell process and cannot wipe `$global:*` variables in the '
                'interactive parent session. Use `auto`, `clipboard`, or `ocr`.'
            ),
        }, True
    with open(CLEANUP_TEMPLATE, 'r', encoding='ascii') as f:
        ps1 = f.read()
    run_tag = _make_run_tag()
    ps1 = ps1.replace("$runTag = Get-Date -Format 'HHmmss'", f"$runTag = '{run_tag}'", 1)
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=None,
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=args.get('backend', 'auto'),
        wait_ms=2200,
        expect_end_marker=True,
        run_tag=run_tag,
        max_passive_polls=1,
        transport=transport,
    )
    return res, not res.get('ok', False)


def handle_todesk_dismiss_disconnect_dialog(args):
    res = todesk_exec.dismiss_disconnect_dialog_on_window(
        window_title=args.get('window_title'),
        window_id=args.get('window_id'),
        backend=args.get('backend', 'auto'),
    )
    return res, not res.get('ok', False)


TOOL_DISPATCH = {
    'todesk_status': handle_todesk_status,
    'todesk_loki_query': handle_todesk_loki_query,
    'todesk_pg_readonly': handle_todesk_pg_readonly,
    'todesk_nacos_get': handle_todesk_nacos_get,
    'todesk_skywalking_query': handle_todesk_skywalking_query,
    'todesk_fetch_file': handle_todesk_fetch_file,
    'todesk_exec_powershell': handle_todesk_exec_powershell,
    'todesk_cleanup': handle_todesk_cleanup,
    'todesk_dismiss_disconnect_dialog': handle_todesk_dismiss_disconnect_dialog,
}


def format_tool_result(payload, is_error):
    scrubbed = scrub_payload_recursive(payload)
    text = json.dumps(scrubbed, ensure_ascii=False, indent=2) if isinstance(scrubbed, dict) else str(scrubbed)
    return {
        'content': [{'type': 'text', 'text': text}],
        'isError': bool(is_error),
    }


def handle_jsonrpc_message(msg):
    if not isinstance(msg, dict) or 'method' not in msg:
        return None
    # Per JSON-RPC 2.0, a notification is a request object without an `id` member
    if 'id' not in msg:
        return None

    method = msg.get('method')
    msg_id = msg.get('id')
    raw_params = msg.get('params')
    params = raw_params if isinstance(raw_params, dict) else {}

    if method == 'initialize':
        req_proto = params.get('protocolVersion')
        proto = req_proto if req_proto in SUPPORTED_PROTOCOLS else DEFAULT_PROTOCOL
        return {
            'jsonrpc': '2.0',
            'id': msg_id,
            'result': {
                'protocolVersion': proto,
                'capabilities': {'tools': {}},
                'serverInfo': {'name': SERVER_NAME, 'version': SERVER_VERSION},
            },
        }
    if method == 'ping':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {}}
    if method == 'tools/list':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'tools': TOOLS}}
    if method == 'resources/list':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'resources': []}}
    if method == 'prompts/list':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'prompts': []}}
    if method == 'tools/call':
        name = params.get('name')
        raw_tool_args = params.get('arguments')
        tool_args = raw_tool_args if isinstance(raw_tool_args, dict) else {}
        handler = TOOL_DISPATCH.get(name)
        if not handler:
            return {
                'jsonrpc': '2.0',
                'id': msg_id,
                'error': {'code': -32602, 'message': f'Unknown tool: {name}'},
            }
        try:
            payload, is_err = handler(tool_args)
            return {'jsonrpc': '2.0', 'id': msg_id, 'result': format_tool_result(payload, is_err)}
        except Exception as exc:
            err_secrets = collect_secrets_from_md(tool_args.get('env_md_path'))
            safe_err = redact_text_lines(f'{type(exc).__name__}: {exc}', err_secrets)
            return {
                'jsonrpc': '2.0',
                'id': msg_id,
                'result': format_tool_result({'ok': False, 'error': safe_err}, True),
            }

    return {
        'jsonrpc': '2.0',
        'id': msg_id,
        'error': {'code': -32601, 'message': f'Method not found: {method}'},
    }


def _write_stdio_reply(stdout, reply_obj, use_content_length, write_lock=None):
    payload = json.dumps(reply_obj, ensure_ascii=False).encode('utf-8')
    frame = (
        f'Content-Length: {len(payload)}\r\n\r\n'.encode('ascii') + payload
        if use_content_length
        else payload + b'\n'
    )
    if write_lock is not None:
        with write_lock:
            stdout.write(frame)
            stdout.flush()
    else:
        stdout.write(frame)
        stdout.flush()


def serve_stdio(stdin=None, stdout=None, max_workers=4):
    """Controlled multi-threaded dual-framing MCP stdio loop.

    - Preserves per-request framing (newline-delimited JSON OR `Content-Length` headers).
    - Handles `initialize`, notifications, `ping`, `tools/list`, `resources/list`, `prompts/list`
      synchronously in arrival order.
    - Dispatches `tools/call` concurrently via `ThreadPoolExecutor(max_workers=4)` with an atomic
      single-frame stdout lock.
    - On stdin EOF, gracefully drains all in-flight tool calls (`executor.shutdown(wait=True)`)
      so `finally` clipboard restoration and lock releases always finish cleanly.
    """
    in_buf = stdin if stdin is not None else sys.stdin.buffer
    out_buf = stdout if stdout is not None else sys.stdout.buffer
    stdout_lock = threading.Lock()
    executor = concurrent.futures.ThreadPoolExecutor(
        max_workers=max(1, int(max_workers)),
        thread_name_prefix='his-remote-ops',
    )

    def _dispatch_tool_call(req_msg, use_cl):
        try:
            reply = handle_jsonrpc_message(req_msg)
            if reply is not None:
                _write_stdio_reply(out_buf, reply, use_cl, write_lock=stdout_lock)
        except Exception as exc:
            params = req_msg.get('params') if isinstance(req_msg.get('params'), dict) else {}
            tool_args = params.get('arguments') if isinstance(params.get('arguments'), dict) else {}
            err_secrets = collect_secrets_from_md(tool_args.get('env_md_path'))
            safe_err = redact_text_lines(f'{type(exc).__name__}: {exc}', err_secrets)
            if 'id' in req_msg:
                _write_stdio_reply(
                    out_buf,
                    {
                        'jsonrpc': '2.0',
                        'id': req_msg.get('id'),
                        'result': format_tool_result({'ok': False, 'error': safe_err}, True),
                    },
                    use_cl,
                    write_lock=stdout_lock,
                )

    try:
        while True:
            first_line = in_buf.readline()
            if not first_line:
                break
            stripped = first_line.strip()
            if not stripped:
                continue

            use_content_length = False
            if not stripped.startswith((b'{', b'[')) and b':' in stripped:
                use_content_length = True
                headers = {}
                cur = stripped
                while cur:
                    if b':' in cur:
                        hk, hv = cur.split(b':', 1)
                        headers[hk.strip().lower()] = hv.strip()
                    nxt = in_buf.readline()
                    if not nxt or nxt in (b'\r\n', b'\n'):
                        break
                    cur = nxt.strip()
                try:
                    length = int(headers.get(b'content-length', b'-1'))
                except ValueError:
                    length = -1
                if length < 0 or length > 16 * 1024 * 1024:
                    _write_stdio_reply(
                        out_buf,
                        {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'Invalid Content-Length'}},
                        True,
                        write_lock=stdout_lock,
                    )
                    continue
                raw_body = b''
                while len(raw_body) < length:
                    chunk = in_buf.read(length - len(raw_body))
                    if not chunk:
                        break
                    raw_body += chunk
                if len(raw_body) < length:
                    break
            else:
                raw_body = stripped

            try:
                msg = json.loads(raw_body.decode('utf-8'))
            except Exception as exc:
                _write_stdio_reply(
                    out_buf,
                    {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': f'Parse error: {exc}'}},
                    use_content_length,
                    write_lock=stdout_lock,
                )
                continue

            if isinstance(msg, dict) and msg.get('method') == 'tools/call' and 'id' in msg:
                executor.submit(_dispatch_tool_call, msg, use_content_length)
                continue

            reply = handle_jsonrpc_message(msg)
            if reply is not None:
                _write_stdio_reply(out_buf, reply, use_content_length, write_lock=stdout_lock)
    finally:
        executor.shutdown(wait=True)


def run_selftest():
    # 1. Verify non-ASCII PowerShell string builder & subpath URLs pass pscheck.py
    loki_ps = build_loki_query_ps1(
        'http://10.0.0.10:3000/grafana',
        'admin',
        '{app="df-sapi"} |= "测试关键字"',
        30,
        None,
        None,
        20,
        'BACKWARD',
        '12000101',
    )
    assert pscheck.check_text(loki_ps.encode('utf-8')) == [], 'Loki PS1 with Chinese keyword failed pscheck'

    nacos_ps = build_nacos_query_ps1('http://10.0.0.14:8848', 'nacos', 'df-sapi.yml', 'prod', 'DEFAULT_GROUP', 'port', '12000102')
    assert pscheck.check_text(nacos_ps.encode('utf-8')) == [], 'Nacos PS1 failed pscheck'

    # 2. Verify SkyWalking 8.x probes (all 3 actions) pass pscheck.py and avoid Invoke-RestMethod
    for sw_act, sw_kw in (
        ('list_services', {'service_keyword': 'sapi'}),
        ('error_traces', {'service_keyword': '门诊'}),
        ('trace_detail', {'trace_id': '123456.789.1000'}),
    ):
        sw_ps = build_skywalking_query_ps1('http://10.0.0.15:28080', sw_act, run_tag='12000103', **sw_kw)
        assert pscheck.check_text(sw_ps.encode('utf-8')) == [], f'SkyWalking {sw_act} failed pscheck'
        assert 'Invoke-WebRequest' in sw_ps and 'Invoke-RestMethod' not in sw_ps

    # 3. Verify fetch_file PS1 generation, multi-line B64 block + SHA-256 verification, and security guards
    fetch_ps = build_fetch_file_ps1(r'C:\logs\测试.log', DEFAULT_FETCH_MAX_BYTES, '12000104')
    assert pscheck.check_text(fetch_ps.encode('utf-8')) == [], 'Fetch file PS1 failed pscheck'
    assert 'B64_BEGIN' in fetch_ps and 'ReparsePoint' in fetch_ps and 'Get-FileHash' not in fetch_ps
    sample_bytes = b'hello\n\xe4\xb8\xad\xe6\x96\x87\n'
    sample_sha = hashlib.sha256(sample_bytes).hexdigest().upper()
    parsed_raw, parsed_sha = parse_and_verify_fetch_output(
        f'BEGIN 12000104 FETCH_FILE\nSHA256={sample_sha}\nLEN={len(sample_bytes)}\n'
        f'B64_BEGIN\n{base64.b64encode(sample_bytes).decode("ascii")}\nB64_END\nEND 12000104',
        DEFAULT_FETCH_MAX_BYTES,
    )
    assert parsed_raw == sample_bytes and parsed_sha == sample_sha

    for blocked in (
        r'C:\Users\admin\.ssh\id_rsa',
        r'D:\app\.env.prod',
        r'C:\certs\server.pem.',
        r'C:\certs\server.pem::$DATA',
        r'\\evil-host\share\foo.txt',
    ):
        rejected = False
        try:
            validate_fetch_remote_path(blocked)
        except ValueError:
            rejected = True
        assert rejected, f'Expected blocked path to fail: {blocked}'

    # 4. Verify strict schema rules (no top-level `oneOf` without `type`, and all 9 tools expose `window_id` + `backend`)
    assert len(TOOLS) == 9, f'Expected 9 MCP tools, got {len(TOOLS)}'
    for tool in TOOLS:
        props = tool['inputSchema'].get('properties', {})
        assert 'window_id' in props and 'backend' in props, f'Missing window_id/backend in {tool["name"]}'
        for prop_name, prop_schema in props.items():
            assert 'type' in prop_schema and 'oneOf' not in prop_schema, f'Non-strict property {tool["name"]}.{prop_name}'

    # 5. Verify secret redaction (exact + process cache + OCR fuzzy + placeholder/TitleCase guards) & utf8_native
    clear_process_secret_cache()
    _PROCESS_SECRET_REGISTRY.register(['None', 'null', '无', 'System', 'Ab1!0589'])
    scrubbed = redact_text(
        'pw=Ab1!0589 ocr=Abl1O5B9 sys=system col=None url=http://x?accessToken=eyJ123 Authorization: Basic YWRtaW46MTIzNDU2Nzg=',
        [],
    )
    assert 'Ab1!0589' not in scrubbed and 'Abl1O5B9' not in scrubbed
    assert 'sys=system' in scrubbed and 'col=None' in scrubbed
    assert 'eyJ123' not in scrubbed and 'YWRtaW46MTIzNDU2Nzg=' not in scrubbed
    clear_process_secret_cache()
    assert resolve_utf8_native('node -v') is True
    assert resolve_utf8_native('Get-Date') is False
    assert resolve_utf8_native('node -v', explicit=False) is False

    # 6. Verify PG read-only validator rejects SET / LOCK / pg_terminate_backend / multi-statement
    import build_pg_probe
    for forbidden in (
        'SELECT pg_terminate_backend(123)',
        'SET default_transaction_read_only = off',
        'SELECT 1; SELECT 2',
        'LOCK TABLE gy_canshu',
    ):
        rejected = False
        try:
            build_pg_probe.validate_readonly_sql(forbidden)
        except ValueError:
            rejected = True
        assert rejected, f'Expected read-only guard to reject: {forbidden}'

    # 7. Verify stdio JSON-RPC initialize + tools/list + todesk_status roundtrip
    reqs = [
        {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05', 'capabilities': {}, 'clientInfo': {'name': 'selftest', 'version': '1.0'}}},
        {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
    ]
    with tempfile.TemporaryDirectory() as td:
        md_file = os.path.join(td, 'hospital.md')
        with open(md_file, 'w', encoding='utf-8') as f:
            f.write(
                '| grafana地址 | `http://10.0.0.10:3000` | admin | super_secret_pw |\n'
                '| postgresql地址 | 10.0.0.11:5000 | df_zhushuju | pg_secret_pw |\n'
                '| skywalking地址 | http://10.0.0.15:28080 | | |\n'
            )
        reqs.append({
            'jsonrpc': '2.0',
            'id': 3,
            'method': 'tools/call',
            'params': {'name': 'todesk_status', 'arguments': {'env_md_path': md_file}},
        })
        stdin_bytes = ('\n'.join(json.dumps(r) for r in reqs) + '\n').encode('utf-8')
        proc = subprocess.run(
            [sys.executable, '-I', '-X', 'utf8', os.path.abspath(__file__)],
            input=stdin_bytes,
            capture_output=True,
            timeout=20,
        )
        assert proc.returncode == 0, f'stdio server failed: {proc.stderr.decode("utf-8", "replace")}'
        lines = [json.loads(ln) for ln in proc.stdout.decode('utf-8').splitlines() if ln.strip()]
        assert len(lines) == 3, f'Expected 3 responses, got {len(lines)}: {lines}'
        assert lines[0]['result']['serverInfo']['name'] == SERVER_NAME
        assert lines[0]['result']['serverInfo']['version'] == '2.2.0'
        tool_names = [t['name'] for t in lines[1]['result']['tools']]
        assert len(tool_names) == 9
        assert 'todesk_skywalking_query' in tool_names and 'todesk_fetch_file' in tool_names
        assert 'todesk_dismiss_disconnect_dialog' in tool_names
        status_text = lines[2]['result']['content'][0]['text']
        assert 'super_secret_pw' not in status_text and 'pg_secret_pw' not in status_text
        status_obj = json.loads(status_text)
        assert status_obj['hospitalServices']['loki']['hasSecret'] is True
        assert status_obj['hospitalServices']['skywalking']['url'] == 'http://10.0.0.15:28080'
        assert isinstance(status_obj.get('terminalWindows'), list)
        assert isinstance(status_obj.get('offScreenTerminalWindows'), list)
        assert isinstance(status_obj.get('cuaBackground'), dict)
        assert set(('available', 'version', 'permissionsOk', 'recordingActive', 'reason')).issubset(
            status_obj['cuaBackground'].keys()
        )

    print('MCP_SERVER_SELFTEST_OK', json.dumps({'server': SERVER_NAME, 'version': SERVER_VERSION, 'tools': len(TOOLS)}))
    return 0


if __name__ == '__main__':
    if '--selftest' in sys.argv:
        sys.exit(run_selftest())
    serve_stdio()

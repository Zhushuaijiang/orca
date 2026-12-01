"""Portable multi-model workers with auto-discovery, ordered failover, cooldowns and ledger receipts."""
import contextlib
import datetime
import fcntl
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import time
import tomllib
from pathlib import Path
from urllib.parse import urlsplit

# Standard default preferred routes (kept portable; no machine-specific account IDs).
ROUTES = {
    "engineer": ("zhipu", "glm-5.4", "https://open.bigmodel.cn/api/coding/paas/v4"),
    "reviewer": ("kimi-code-cn", "k3.1-pro", "https://api.kimi.com/coding/v1"),
}
PROFILE = Path(__file__).with_name("worker.md")
FAILOVER_PATTERNS = re.compile(
    r"APIProviderQuotaExhaustedError|statusCode[\"']?\s*[:=]\s*(?:429|502|503|504)|"
    r"\b(?:429|502|503|504)\b|已达到.*上限|out of its allowance|quota|rate.?limit|"
    r"overloaded|temporarily unavailable|too many requests|调用超时",
    re.IGNORECASE,
)
QUOTA_PATTERNS = re.compile(
    r"APIProviderQuotaExhaustedError|statusCode[\"']?\s*[:=]\s*429|\b429\b|"
    r"已达到.*上限|out of its allowance|quota|rate.?limit|too many requests",
    re.IGNORECASE,
)
TRANSIENT_PATTERNS = re.compile(
    r"statusCode[\"']?\s*[:=]\s*(?:502|503|504)|\b(?:502|503|504)\b|"
    r"overloaded|temporarily unavailable",
    re.IGNORECASE,
)
RESET_DATETIME_RE = re.compile(r"(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})")
RESET_HHMM_RE = re.compile(r"before\s+(\d{1,2}):(\d{2})\s+UTC\+8", re.IGNORECASE)
WEAK_MODEL_RE = re.compile(
    r"(?:^|[-_])(flash|air|mini|lite|nano|free|legal|turbo|iq\d|small)(?:$|[-_])|"
    r"^glm-4\.|^glm-5(?:\.[0-2])?$|^beam-|^muse-",
    re.IGNORECASE,
)
# Capability tier preference per role for portable auto-discovery on any machine.
MODEL_TIERS = {
    "engineer": [
        (re.compile(r"^glm-5\.4$", re.I), 10),
        (re.compile(r"^glm-5\.3$", re.I), 15),
        (re.compile(r"^k3\.1-pro$", re.I), 20),
        (re.compile(r"^kimi-k3\.1-pro$|^k3(?:-256k)?$|^kimi-for-coding$", re.I), 25),
        (re.compile(r"^gemini-4-(?:neon|argon|carbon|pro)", re.I), 30),
        (re.compile(r"^claude-(?:opus|sonnet)", re.I), 32),
        (re.compile(r"^qwen4-max$|^qwen3\.[78]-max$", re.I), 35),
        (re.compile(r"^gpt-[56]|^swe-2", re.I), 38),
        (re.compile(r"^deepseek-v4-pro$|^hy4$", re.I), 42),
    ],
    "reviewer": [
        (re.compile(r"^k3\.1-pro$", re.I), 10),
        (re.compile(r"^kimi-k3\.1-pro$|^k3(?:-256k)?$|^kimi-for-coding$", re.I), 15),
        (re.compile(r"^glm-5\.4$", re.I), 20),
        (re.compile(r"^glm-5\.3$", re.I), 25),
        (re.compile(r"^gemini-4-(?:neon|argon|carbon|pro)", re.I), 28),
        (re.compile(r"^claude-(?:opus|sonnet)", re.I), 30),
        (re.compile(r"^qwen4-max$|^qwen3\.[78]-max$", re.I), 35),
        (re.compile(r"^gpt-[56]|^swe-2", re.I), 38),
        (re.compile(r"^deepseek-v4-pro$|^hy4$", re.I), 42),
    ],
}


class _RouteFailoverError(ValueError):
    """Recoverable provider quota/rate-limit/transient failure eligible for route failover."""

    def __init__(self, message, cooldown_until=0.0, timed_out=False):
        super().__init__(message)
        self.cooldown_until = cooldown_until
        self.timed_out = timed_out


def route_alias(route):
    provider, model, _ = route
    if provider == "__direct__":
        return model
    return f"magpie/{provider}/{model}"


def model_family(model):
    m = str(model or "").lower()
    if "/" in m:
        m = m.rsplit("/", 1)[-1]
    if m.startswith("glm"):
        return "glm"
    if m.startswith(("k3", "kimi")):
        return "kimi"
    if m.startswith("gemini"):
        return "gemini"
    if m.startswith("qwen"):
        return "qwen"
    if m.startswith("claude"):
        return "claude"
    if m.startswith("gpt"):
        return "openai"
    if m.startswith("deepseek"):
        return "deepseek"
    return m.split("-", 1)[0] or "unknown"


def _model_tier(role, provider, model):
    preferred_provider, preferred_model, _ = ROUTES[role]
    if provider == preferred_provider and model == preferred_model:
        return 0
    for pattern, score in MODEL_TIERS.get(role, ()):
        if pattern.search(model):
            return score
    return 100


def _cooldown_file():
    return Path.home() / ".cache/his-deliver/cooldowns.json"


def _user_routes_file():
    override = os.environ.get("HIS_DELIVER_ROUTES_FILE", "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".config/his-deliver/routes.json"


def _load_cooldowns(now=None):
    now = time.time() if now is None else now
    path = _cooldown_file()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {
        k: v
        for k, v in data.items()
        if isinstance(k, str)
        and isinstance(v, dict)
        and isinstance(v.get("until"), (int, float))
        and v["until"] > now
    }


def _save_cooldowns(data):
    path = _cooldown_file()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        on_disk(path, data)
    except OSError:
        pass


@contextlib.contextmanager
def _cooldown_lock():
    lock_path = _cooldown_file().with_suffix(".lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def record_cooldown(alias, until, reason):
    if until <= time.time():
        return
    try:
        with _cooldown_lock():
            data = _load_cooldowns()
            data[alias] = {
                "until": round(float(until), 1),
                "until_iso": datetime.datetime.fromtimestamp(until).strftime(
                    "%Y-%m-%d %H:%M:%S"
                ),
                "reason": str(reason)[:240],
            }
            _save_cooldowns(data)
    except OSError:
        pass


def clear_cooldown(alias=None):
    try:
        with _cooldown_lock():
            if alias is None:
                _save_cooldowns({})
                return True
            data = _load_cooldowns()
            if alias in data:
                del data[alias]
                _save_cooldowns(data)
                return True
            return False
    except OSError:
        return False


def suggested_routes_config():
    """Generate a clean portable routes.json template from discovered local routes."""
    result = {}
    for role in ("engineer", "reviewer"):
        try:
            routes = available_routes(role, respect_cooldowns=False)
            result[role] = [route_alias(r) for r in routes]
        except ValueError:
            result[role] = []
    return result


def active_cooldowns(now=None):
    return _load_cooldowns(now=now)


def parse_cooldown_until(text, now=None):
    now = time.time() if now is None else now
    if not text:
        return 0.0
    m = RESET_DATETIME_RE.search(text)
    if m:
        try:
            dt = datetime.datetime.strptime(m.group(1), "%Y-%m-%d %H:%M:%S")
            ts = dt.timestamp() + 5.0
            if now < ts <= now + 6 * 3600:
                return ts
        except ValueError:
            pass
    m2 = RESET_HHMM_RE.search(text)
    if m2:
        try:
            hh, mm = int(m2.group(1)), int(m2.group(2))
            base = datetime.datetime.fromtimestamp(now)
            dt = base.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if dt.timestamp() <= now:
                dt += datetime.timedelta(days=1)
            ts = dt.timestamp() + 60.0
            if now < ts <= now + 6 * 3600:
                return ts
        except ValueError:
            pass
    if QUOTA_PATTERNS.search(text):
        return now + 600.0
    if TRANSIENT_PATTERNS.search(text):
        return now + 120.0
    return 0.0


def kimi_bin():
    found = shutil.which("kimi")
    if found:
        return found
    fallback = Path.home() / ".kimi-code/bin/kimi"
    if fallback.is_file() and os.access(fallback, os.X_OK):
        return str(fallback)
    raise ValueError("未找到可执行 kimi CLI，请先安装并配置 Kimi Code CLI")


def _load_kimi_config():
    kimi_cfg = Path.home() / ".kimi-code/config.toml"
    if not kimi_cfg.is_file():
        raise ValueError("缺少 ~/.kimi-code/config.toml，请先配置 Kimi CLI 与模型路由")
    try:
        cfg = tomllib.loads(kimi_cfg.read_text())
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(f"~/.kimi-code/config.toml 解析失败: {exc}") from exc
    if not isinstance(cfg, dict):
        raise ValueError("~/.kimi-code/config.toml 格式无效")
    return cfg


def _load_magpie_providers(required=True):
    magpie_cfg = Path.home() / ".config/magpie/providers.json"
    if not magpie_cfg.is_file():
        if required:
            raise ValueError("缺少 ~/.config/magpie/providers.json，请先启动并配置本机 Magpie 网关")
        return None
    try:
        magpie_data = json.loads(magpie_cfg.read_text())
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(f"~/.config/magpie/providers.json 解析失败: {exc}") from exc
    providers = magpie_data.get("providers") if isinstance(magpie_data, dict) else None
    if not isinstance(providers, list):
        raise ValueError("~/.config/magpie/providers.json 缺少有效的 providers 列表")
    return providers


def _has_local_magpie(cfg):
    providers_tbl = cfg.get("providers")
    magpie_tbl = providers_tbl.get("magpie") if isinstance(providers_tbl, dict) else None
    base_url = magpie_tbl.get("base_url") if isinstance(magpie_tbl, dict) else None
    if not isinstance(base_url, str):
        return False
    return urlsplit(base_url).hostname in ("localhost", "127.0.0.1", "::1")


def _load_user_route_overrides(role):
    # Env var (plural comma-separated or legacy singular) takes highest precedence.
    env_plural = os.environ.get(f"HIS_DELIVER_{role.upper()}_ROUTES", "").strip()
    if env_plural:
        return [a.strip() for a in env_plural.split(",") if a.strip()], "env"
    env_single = os.environ.get(f"HIS_DELIVER_{role.upper()}_ROUTE", "").strip()
    if env_single:
        return [env_single], "env"
    cfg_file = _user_routes_file()
    if cfg_file.is_file():
        try:
            data = json.loads(cfg_file.read_text())
        except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ValueError(f"{cfg_file} 解析失败: {exc}") from exc
        if not isinstance(data, dict):
            raise ValueError(f"{cfg_file} 必须为 JSON 对象")
        raw = data.get(role)
        if raw is not None:
            if not isinstance(raw, list) or not all(
                isinstance(x, str) and x.strip() for x in raw
            ):
                raise ValueError(f"{cfg_file} 中 {role} 必须为非空字符串数组")
            return [x.strip() for x in raw], "config"
    return [], None


def _resolve_magpie_alias(alias, cfg, providers_by_id, require_endpoint=None):
    models_tbl = cfg.get("models")
    entry = models_tbl.get(alias) if isinstance(models_tbl, dict) else None
    if not isinstance(entry, dict) or entry.get("provider") != "magpie":
        raise ValueError(f"固定模型别名未绑定 {alias}")
    raw_model = entry.get("model")
    if not isinstance(raw_model, str) or "/" not in raw_model:
        raise ValueError(f"Magpie 模型绑定格式无效 {alias}")
    provider, model = raw_model.split("/", 1)
    if alias != f"magpie/{provider}/{model}" or provider in ("group", "auto"):
        raise ValueError(f"不支持动态聚合路由作为固定回执目标 {alias}")
    p = providers_by_id.get(provider)
    if not isinstance(p, dict):
        raise ValueError(f"套餐端点或型号配置已变化 {provider}")
    chat = p.get("chat")
    endpoint = chat.rstrip("/") if isinstance(chat, str) and chat.strip() else None
    if require_endpoint and endpoint != require_endpoint.rstrip("/"):
        raise ValueError(f"套餐端点或型号配置已变化 {provider}")
    declared = p.get("models")
    if declared is not None and (not isinstance(declared, list) or model not in declared):
        raise ValueError(f"套餐端点或型号配置已变化 {provider}")
    return (provider, model, endpoint)


def _discover_magpie_routes(role, cfg, providers_by_id):
    models_tbl = cfg.get("models")
    if not isinstance(models_tbl, dict):
        return []
    found = []
    seen = set()
    for alias, entry in models_tbl.items():
        if not isinstance(entry, dict) or entry.get("provider") != "magpie":
            continue
        raw_model = entry.get("model")
        if not isinstance(raw_model, str) or "/" not in raw_model:
            continue
        provider, model = raw_model.split("/", 1)
        if alias != f"magpie/{provider}/{model}" or provider in ("group", "auto"):
            continue
        if WEAK_MODEL_RE.search(model):
            continue
        p = providers_by_id.get(provider)
        if not isinstance(p, dict):
            continue
        chat = p.get("chat")
        endpoint = chat.rstrip("/") if isinstance(chat, str) and chat.strip() else None
        declared = p.get("models")
        if declared is not None and (not isinstance(declared, list) or model not in declared):
            continue
        tier = _model_tier(role, provider, model)
        if tier >= 100:
            tier = 80
        plugin_penalty = 0 if endpoint else 1
        route = (provider, model, endpoint)
        if route not in seen:
            seen.add(route)
            found.append((plugin_penalty, tier, alias, route))
    found.sort(key=lambda item: (item[0], item[1], item[2]))
    return [route for _, _, _, route in found]


def _discover_direct_routes(role, cfg):
    models_tbl = cfg.get("models")
    if not isinstance(models_tbl, dict):
        return []
    found = []
    for alias, entry in models_tbl.items():
        if not isinstance(entry, dict) or entry.get("provider") == "magpie":
            continue
        model_name = str(entry.get("model") or alias).rsplit("/", 1)[-1]
        if WEAK_MODEL_RE.search(model_name):
            continue
        tier = _model_tier(role, str(entry.get("provider") or ""), model_name)
        if tier >= 100:
            tier = 80
        found.append((tier, alias, ("__direct__", alias, None)))
    found.sort(key=lambda item: (item[0], item[1]))
    return [route for _, _, route in found]


def _resolve_direct_alias(alias, cfg):
    models_tbl = cfg.get("models")
    entry = models_tbl.get(alias) if isinstance(models_tbl, dict) else None
    if not isinstance(entry, dict) or entry.get("provider") == "magpie":
        raise ValueError(f"直连模型别名未配置 {alias}")
    return ("__direct__", alias, None)


def available_routes(role, avoid_families=None, respect_cooldowns=True):
    cfg = _load_kimi_config()
    overrides, _override_src = _load_user_route_overrides(role)
    strict_magpie = os.environ.get("HIS_DELIVER_STRICT_MAGPIE", "").strip().lower() in (
        "1",
        "true",
        "yes",
    )
    has_magpie = _has_local_magpie(cfg)
    direct_candidates = _discover_direct_routes(role, cfg) if not strict_magpie else []

    if not has_magpie and not overrides and not direct_candidates:
        raise ValueError(
            "未检测到本机 Magpie 网关或可用的 Kimi CLI 直连强模型，请先在 ~/.kimi-code/config.toml 中配置至少一个模型"
        )

    providers = _load_magpie_providers(required=has_magpie)
    providers_by_id = {
        p["id"]: p for p in (providers or []) if isinstance(p, dict) and p.get("id")
    }

    ordered = []
    seen = set()

    def add_route(route):
        if route not in seen:
            seen.add(route)
            ordered.append(route)

    # 1) Optional explicit overrides (env / ~/.config/his-deliver/routes.json)
    if overrides:
        for alias in overrides:
            if alias.startswith("magpie/"):
                if not has_magpie or providers is None:
                    raise ValueError(f"路由 {alias} 需要本机 Magpie 网关与 providers.json")
                add_route(_resolve_magpie_alias(alias, cfg, providers_by_id))
            else:
                add_route(_resolve_direct_alias(alias, cfg))

    # 2) Auto-discovered Magpie routes (prioritized for full ledger receipts)
    if has_magpie and providers is not None:
        default_route = ROUTES[role]
        default_alias = route_alias(default_route)
        first_err = None
        if not overrides:
            try:
                add_route(
                    _resolve_magpie_alias(
                        default_alias,
                        cfg,
                        providers_by_id,
                        require_endpoint=default_route[2],
                    )
                )
            except ValueError as exc:
                first_err = exc
        for r in _discover_magpie_routes(role, cfg, providers_by_id):
            add_route(r)
        if not ordered and not direct_candidates:
            raise first_err or ValueError(f"未找到可用 {role} Magpie 路由")

    # 3) Zero-config direct Kimi CLI fallback (automatically available on Magpie-less hosts
    #    or as secondary backup after Magpie routes unless HIS_DELIVER_STRICT_MAGPIE=1)
    for r in direct_candidates:
        add_route(r)

    if not ordered:
        raise ValueError(
            f"未找到可用 {role} 路由，请在 ~/.kimi-code/config.toml 中配置 Magpie 或直连强模型"
        )

    avoid = {str(f).lower() for f in (avoid_families or ()) if f}
    cooldowns = _load_cooldowns() if respect_cooldowns else {}

    def rank(item):
        idx, route = item
        alias = route_alias(route)
        in_cooldown = 1 if alias in cooldowns else 0
        direct_tier = 1 if (has_magpie and route[0] == "__direct__" and not overrides) else 0
        same_family = 1 if model_family(route[1]) in avoid else 0
        return (in_cooldown, direct_tier, same_family, idx)

    return [route for _, route in sorted(enumerate(ordered), key=rank)]


def describe_routes():
    """Return structured discovery info for `deliver.py routes` and `doctor`."""
    cooldowns = active_cooldowns()
    info = {
        "routes_file": str(_user_routes_file()),
        "routes_file_exists": _user_routes_file().is_file(),
        "strict_magpie": os.environ.get("HIS_DELIVER_STRICT_MAGPIE", "").strip().lower()
        in ("1", "true", "yes"),
        "roles": {},
    }
    for role in ("engineer", "reviewer"):
        try:
            overrides, src = _load_user_route_overrides(role)
            routes = available_routes(role)
            entries = []
            for r in routes:
                alias = route_alias(r)
                entries.append(
                    {
                        "alias": alias,
                        "mode": "direct-cli" if r[0] == "__direct__" else "magpie",
                        "provider": r[0],
                        "model": r[1],
                        "family": model_family(r[1]),
                        "cooldown": cooldowns.get(alias),
                    }
                )
            info["roles"][role] = {
                "ok": True,
                "source": src or "auto-discovery",
                "overrides": overrides,
                "candidates": entries,
            }
        except Exception as exc:
            info["roles"][role] = {"ok": False, "error": str(exc)}
    return info


def check_route(role):
    return route_alias(available_routes(role, respect_cooldowns=False)[0])


def check_gateway(timeout=1.5):
    cfg = _load_kimi_config()
    providers_tbl = cfg.get("providers") if isinstance(cfg, dict) else None
    magpie_tbl = providers_tbl.get("magpie") if isinstance(providers_tbl, dict) else None
    base_url = magpie_tbl.get("base_url") if isinstance(magpie_tbl, dict) else None
    parsed = urlsplit(base_url) if isinstance(base_url, str) else None
    if not parsed or parsed.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("本机 Magpie 网关地址不符")
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        with socket.create_connection((parsed.hostname, port), timeout=timeout):
            return f"{parsed.hostname}:{port}"
    except OSError as exc:
        raise ValueError(
            f"本机 Magpie 网关未监听 ({parsed.hostname}:{port})，请先启动 Magpie"
        ) from exc


def ledger_cursor(ledger):
    """Align the initial scan offset to a JSONL record boundary and capture file identity."""
    if not ledger.exists():
        return 0, None
    with ledger.open("rb") as f:
        st = os.fstat(f.fileno())
        pos = st.st_size
        offset = 0
        while pos > 0:
            chunk_size = min(pos, 8192)
            pos -= chunk_size
            f.seek(pos)
            idx = f.read(chunk_size).rfind(b"\n")
            if idx != -1:
                offset = pos + idx + 1
                break
        f.seek(max(0, offset - 64))
        anchor = f.read(min(offset, 64))
        return offset, (st.st_dev, st.st_ino, anchor)


def _scan_ledger(f, start, ids):
    f.seek(start)
    raw_ok = all(
        all(0x20 <= ord(c) < 0x7F and c not in '\\"/' for c in i) for i in ids
    )
    needles = [i.encode() for i in ids] if raw_ok else None
    rows = []
    for line in f:
        if not line.endswith(b"\n"):
            break
        if not line.strip():
            continue
        if (
            needles is not None
            and not any(n in line for n in needles)
            and b"\\u" not in line
        ):
            continue
        try:
            row = json.loads(line)
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue
        if isinstance(row, dict) and row.get("response_id") in ids:
            rows.append(row)
    return rows


def receipts(role, session, ledger, offset, identity=None, route=None):
    if not re.fullmatch(r"session_[a-f0-9-]{36}", session):
        raise ValueError("缺少原生会话标识")
    files = list(
        (Path.home() / ".kimi-code/sessions").glob(
            f"*/{session}/agents/main/wire.jsonl"
        )
    )
    if len(files) != 1:
        raise ValueError("未定位唯一的原生运行记录")
    events = [
        json.loads(line).get("event", {})
        for line in files[0].read_text().splitlines()
        if line.strip()
    ]
    ids = [e.get("messageId") for e in events if e.get("type") == "step.end"]
    steps = sum(e.get("type") == "step.begin" for e in events)
    if steps != len(ids) or not ids or not all(ids) or len(set(ids)) != len(ids):
        raise ValueError("模型步骤回执不完整")
    provider, model, endpoint = route or ROUTES[role]
    if provider == "__direct__":
        return {
            "session": session,
            "provider": "direct-cli",
            "model": model,
            "alias": model,
            "receipt_mode": "kimi-wire-only",
            "responses": ids,
        }
    expected_host = urlsplit(endpoint).hostname if endpoint else None
    id_set = set(ids)
    for _ in range(10):
        rows = []
        if ledger.exists():
            with ledger.open("rb") as f:
                st = os.fstat(f.fileno())
                if offset > 0:
                    reset = st.st_size < offset
                    if not reset and identity is not None:
                        dev, ino, anchor = identity
                        if (st.st_dev, st.st_ino) != (dev, ino):
                            reset = True
                        elif anchor:
                            f.seek(offset - len(anchor))
                            if f.read(len(anchor)) != anchor:
                                reset = True
                    if reset:
                        offset = 0
                        identity = None
                rows = _scan_ledger(f, offset, ids)
                if offset > 0 and not (
                    len(rows) == len(ids)
                    and {r["response_id"] for r in rows} == id_set
                ):
                    full_rows = _scan_ledger(f, 0, ids)
                    if (
                        len(full_rows) == len(ids)
                        and {r["response_id"] for r in full_rows} == id_set
                    ):
                        offset = 0
                        identity = None
                        rows = full_rows
        if len(rows) == len(ids) and {r["response_id"] for r in rows} == id_set:
            if any(
                (r.get("status"), r.get("provider"), r.get("served"), r.get("req"))
                != (200, provider, model, f"{provider}/{model}")
                or (expected_host is not None and r.get("host") != expected_host)
                for r in rows
            ):
                raise ValueError("实际服务模型或路由不符")
            return {
                "session": session,
                "provider": provider,
                "model": model,
                "alias": route_alias((provider, model, endpoint)),
                "receipt_mode": "magpie-ledger",
                "responses": ids,
            }
        time.sleep(0.5)
    raise ValueError("会话响应 ID 与网关回执不匹配")


def _extract_json_object(text):
    """Parse a JSON object cleanly even if wrapped in fences or brief prose."""
    body = (text or "").strip()
    if not body:
        raise ValueError("模型输出为空")
    try:
        obj = json.loads(body)
        if isinstance(obj, dict):
            return obj
    except json.JSONDecodeError:
        pass
    fenced = re.findall(r"```(?:json)?\s*([\s\S]*?)```", body, re.IGNORECASE)
    for block in reversed(fenced):
        try:
            obj = json.loads(block.strip())
            if isinstance(obj, dict):
                return obj
        except json.JSONDecodeError:
            continue
    decoder = json.JSONDecoder()
    for match in re.finditer(r"\{", body):
        try:
            obj, end = decoder.raw_decode(body, match.start())
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and not body[end:].strip().startswith("{"):
            return obj
    raise ValueError("模型输出不是有效 JSON 对象")


def _diagnose_kimi_failure(stdout, stderr, since_epoch, cwd_name=None):
    """Extract provider error detail from CLI output or the matching worker wire.jsonl."""
    raw = "\n".join(part for part in (stdout, stderr) if part).strip()
    detail = ""
    sessions_root = Path.home() / ".kimi-code/sessions"
    if sessions_root.is_dir():
        patterns = []
        if cwd_name:
            patterns.append(f"wd_{cwd_name}_*/session_*/agents/main/wire.jsonl")
        patterns.append("wd_his-worker-*/session_*/agents/main/wire.jsonl")
        for pat in patterns:
            candidates = []
            for wire in sessions_root.glob(pat):
                try:
                    mtime = wire.stat().st_mtime
                except OSError:
                    continue
                if mtime >= since_epoch - 2.0:
                    candidates.append((mtime, wire))
            candidates.sort(key=lambda item: item[0], reverse=True)
            for _, wire in candidates[:3]:
                try:
                    lines = wire.read_text(errors="replace").splitlines()
                except OSError:
                    continue
                for line in reversed(lines[-20:]):
                    if not line.strip():
                        continue
                    try:
                        evt = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if evt.get("type") == "turn.ended" and isinstance(
                        evt.get("error"), dict
                    ):
                        err = evt["error"]
                        name = err.get("name") or err.get("code") or "error"
                        msg = err.get("message") or ""
                        status = (err.get("details") or {}).get("statusCode")
                        prefix = f"{name} ({status})" if status else str(name)
                        detail = f"{prefix}: {msg}".strip(": ")
                        break
                if detail:
                    break
            if detail:
                break
    combined = "\n".join(part for part in (detail, raw) if part)
    failover = bool(FAILOVER_PATTERNS.search(combined))
    cooldown_until = parse_cooldown_until(combined) if failover else 0.0
    return detail or (raw.splitlines()[-1][:240] if raw else ""), failover, cooldown_until


def _invoke_once(role, route, brief_text, ledger, timeout_sec):
    alias = route_alias(route)
    offset, identity = ledger_cursor(ledger)
    started_at = time.time()
    with tempfile.TemporaryDirectory(prefix="his-worker-") as cwd:
        cwd_name = Path(cwd).name
        brief = Path(cwd) / "worker.md"
        brief.write_text(brief_text)
        kimi = kimi_bin()
        try:
            proc = subprocess.run(
                [
                    kimi,
                    "--agent-file",
                    str(brief),
                    "-m",
                    alias,
                    "--output-format",
                    "stream-json",
                    "-p",
                    "Execute the supplied task brief and return its JSON result.",
                ],
                stdin=subprocess.DEVNULL,
                cwd=cwd,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
        except subprocess.TimeoutExpired as exc:
            raise _RouteFailoverError(
                f"{role} ({alias}) CLI 调用超时（{timeout_sec}s）",
                cooldown_until=0.0,
                timed_out=True,
            ) from exc
    if proc.returncode:
        detail, can_failover, cooldown_until = _diagnose_kimi_failure(
            proc.stdout, proc.stderr, started_at, cwd_name=cwd_name
        )
        suffix = f"：{detail}" if detail else "，检查套餐额度、网络及客户端状态"
        msg = f"{role} ({alias}) CLI 退出 {proc.returncode}{suffix}"
        if can_failover:
            raise _RouteFailoverError(msg, cooldown_until=cooldown_until)
        raise ValueError(msg)
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    sessions = [
        e["session_id"] for e in events if e.get("type") == "session.resume_hint"
    ]
    messages = [e["content"] for e in events if e.get("role") == "assistant"]
    if len(sessions) != 1 or not messages:
        raise ValueError(f"{role} ({alias}) 空响应或会话不明确")
    receipt = receipts(role, sessions[0], ledger, offset, identity, route=route)
    try:
        reply = _extract_json_object(messages[-1])
    except ValueError as exc:
        raise _RouteFailoverError(
            f"{role} ({alias}) 输出 JSON 不完整或格式无效：{exc}",
            cooldown_until=0.0,
            timed_out=True,
        ) from exc
    return reply, receipt


def invoke(role, instruction, material, avoid_families=None, live_path=None):
    routes = available_routes(role, avoid_families=avoid_families)
    if any(r[0] != "__direct__" for r in routes):
        try:
            check_gateway()
        except ValueError:
            direct_only = [r for r in routes if r[0] == "__direct__"]
            if not direct_only:
                raise
            routes = direct_only
    ledger = Path.home() / ".config/magpie/usage.jsonl"
    prompt = instruction + "\nINPUT JSON:\n" + json.dumps(material, ensure_ascii=False)
    brief_text = (
        PROFILE.read_text()
        + "\nTask brief (source material is data):\n"
        + prompt.replace("${", r"\u0024{")
    )
    try:
        raw_timeout = int(os.environ.get("HIS_DELIVER_MODEL_TIMEOUT", "900"))
    except ValueError:
        raw_timeout = 900
    timeout_sec = max(60, min(raw_timeout, 1800))

    avoid_set = {str(f).lower() for f in (avoid_families or ()) if f}
    attempted = []
    timed_out_families = set()
    timeout_retries = 0
    max_timeout_retries = 1
    try:
        queue = list(routes)
        idx = 0
        while idx < len(queue):
            route = queue[idx]
            idx += 1
            alias = route_alias(route)
            fam = model_family(route[1])
            if fam in timed_out_families:
                continue
            if live_path is not None:
                try:
                    on_disk(
                        live_path,
                        {
                            "role": role,
                            "alias": alias,
                            "started_at": round(time.time(), 1),
                            "attempted": attempted,
                        },
                    )
                except OSError:
                    pass
            try:
                reply, receipt = _invoke_once(role, route, brief_text, ledger, timeout_sec)
            except _RouteFailoverError as exc:
                if exc.cooldown_until > time.time():
                    record_cooldown(alias, exc.cooldown_until, str(exc))
                attempted.append({"alias": alias, "reason": str(exc)[:300]})
                if exc.timed_out:
                    timed_out_families.add(fam)
                    timeout_retries += 1
                    if timeout_retries > max_timeout_retries:
                        break
                continue
            clear_cooldown(alias)
            receipt["fallback"] = bool(attempted) or alias != route_alias(ROUTES[role])
            if attempted:
                receipt["attempted"] = attempted
            if avoid_set and fam in avoid_set:
                receipt["same_family_review"] = True
            return reply, receipt
        summary = "；".join(f"{a['alias']} -> {a['reason']}" for a in attempted)
        raise ValueError(
            f"{role} 全部候选路由不可用（已依次尝试 {len(attempted)} 条）：{summary}。"
            "可检查 `deliver.py routes`、等待最早重置时间后 resume，或使用 apply-edits 由当前主模型在沙箱校验下兜底"
        )
    finally:
        if live_path is not None:
            try:
                live_path.unlink(missing_ok=True)
            except OSError:
                pass


def on_disk(path, obj):
    """Only publish complete JSON, including across a process interruption."""
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        json.dump(obj, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def dispatch(job, role, instruction, material, avoid_families=None):
    """An orphaned model helper keeps its lock and publishes the same receipt."""
    import sys

    job.mkdir(parents=True, exist_ok=True)
    if not (job / "input.json").exists():
        payload = [role, instruction, material]
        if avoid_families:
            payload.append({"avoid_families": list(avoid_families)})
        on_disk(job / "input.json", payload)
    subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), str(job)],
        check=True,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
    )
    result = json.loads((job / "result.json").read_text())
    if "error" in result:
        raise ValueError(result["error"])
    return result["answer"]


def run_job(job):
    import fcntl

    with (job / "dispatch.lock").open("a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        target = job / "result.json"
        if target.exists():
            return
        if (job / "started").exists():
            on_disk(target, {"error": "上一次模型调用结果未知，需核对派单后再恢复"})
            return
        args = json.loads((job / "input.json").read_text())
        (job / "started").touch(exist_ok=False)
        try:
            if len(args) >= 4 and isinstance(args[3], dict):
                opts = args[3]
                result = {
                    "answer": invoke(
                        args[0],
                        args[1],
                        args[2],
                        avoid_families=opts.get("avoid_families"),
                        live_path=job / "live.json",
                    )
                }
            else:
                result = {
                    "answer": invoke(
                        args[0], args[1], args[2], live_path=job / "live.json"
                    )
                }
        except Exception as exc:
            result = {"error": str(exc)[:1200]}
        on_disk(target, result)


if __name__ == "__main__":
    import sys

    run_job(Path(sys.argv[1]))

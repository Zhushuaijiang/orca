"""Portable multi-model workers with auto-discovery, ordered failover, cooldowns and ledger receipts."""
import contextlib
import contextvars
import datetime
import fcntl
import http.client
import json
import math
import os
import re
import shutil
import signal
import socket
import ssl
import subprocess
import tempfile
import time
import tomllib
import uuid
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
    r"已达到.*上限|out of its allowance|quota|rate.?limit|too many requests|"
    r"速率限制|控制请求频率|请求过于频繁|\b1302\b",
    re.IGNORECASE,
)
QUOTA_EXHAUSTED_PATTERNS = re.compile(
    r"APIProviderQuotaExhaustedError|已达到.*上限|out of its allowance|\bquota\b",
    re.IGNORECASE,
)
RATE_LIMIT_BURST_PATTERNS = re.compile(
    r"速率限制|控制请求频率|请求过于频繁|并发.*限制|\b1302\b|rate.?limit|too many requests",
    re.IGNORECASE,
)
VALID_REASONING_EFFORTS = frozenset({"none", "minimal", "low", "medium", "high", "max"})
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


class RouteBlocked(ValueError):
    """Carry the dispatch decision through the worker subprocess and status API."""

    def __init__(self, message, recovery):
        super().__init__(message)
        self.recovery = recovery


class _RouteFailoverError(ValueError):
    """Recoverable provider quota/rate-limit/transient failure eligible for route failover."""

    def __init__(
        self,
        message,
        cooldown_until=0.0,
        timed_out=False,
        cooldown_family=False,
        length_truncated=False,
    ):
        super().__init__(message)
        self.cooldown_until = cooldown_until
        self.timed_out = timed_out
        self.cooldown_family = cooldown_family
        self.length_truncated = length_truncated


_INVOKE_CTX = contextvars.ContextVar("his_deliver_invoke_ctx", default=None)


def _env_int(name, default, lo, hi):
    try:
        val = int(os.environ.get(name, str(default)))
    except ValueError:
        val = default
    return max(lo, min(val, hi))


def _timeout_cooldown_sec():
    return float(_env_int("HIS_DELIVER_TIMEOUT_COOLDOWN", 120, 0, 7200))


def _task_timeout_cooldown_sec(required_model=None):
    """Task-scoped reasoning/length timeouts under required_model must not poison global accounts."""
    if required_model:
        return float(_env_int("HIS_DELIVER_TASK_TIMEOUT_COOLDOWN", 0, 0, 7200))
    return _timeout_cooldown_sec()


def _ratelimit_cooldown_sec():
    return float(_env_int("HIS_DELIVER_RATELIMIT_COOLDOWN", 45, 5, 600))


def _provider_concurrency(role):
    role_key = f"HIS_DELIVER_{str(role or '').upper()}_CONCURRENCY"
    default_limit = 1 if role == "engineer" else 2
    if role_key in os.environ and os.environ[role_key].strip():
        return _env_int(role_key, default_limit, 0, 16)
    return _env_int("HIS_DELIVER_PROVIDER_CONCURRENCY", default_limit, 0, 16)


def _slots_dir():
    return Path.home() / ".cache/his-deliver/slots"


def _try_acquire_provider_slot(role, provider):
    """Non-blocking cross-process per-provider concurrency slot via flock (auto-freed on crash)."""
    limit = _provider_concurrency(role)
    if limit <= 0 or not provider or provider == "__direct__":
        return None, True
    safe_prov = re.sub(r"[^a-zA-Z0-9._-]+", "_", str(provider)).strip("_") or "default"
    sdir = _slots_dir()
    try:
        sdir.mkdir(parents=True, exist_ok=True)
    except OSError:
        return None, True
    for slot_idx in range(limit):
        lock_path = sdir / f"{safe_prov}-{slot_idx}.lock"
        f = None
        try:
            f = lock_path.open("a+b")
            fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f, True
        except BlockingIOError:
            if f is not None:
                with contextlib.suppress(OSError):
                    f.close()
        except OSError:
            if f is not None:
                with contextlib.suppress(OSError):
                    f.close()
            return None, True
    return None, False


def _release_provider_slot(handle):
    if handle is None:
        return
    with contextlib.suppress(OSError):
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    with contextlib.suppress(OSError):
        handle.close()


def _resolve_reasoning_effort(role, explicit=None):
    candidates = [explicit]
    if role:
        candidates.append(os.environ.get(f"HIS_DELIVER_{str(role).upper()}_EFFORT"))
    candidates.append(os.environ.get("HIS_DELIVER_REASONING_EFFORT"))
    for raw in candidates:
        if isinstance(raw, str):
            val = raw.strip().lower()
            if val in VALID_REASONING_EFFORTS:
                return val
    return None


def _resolve_max_tokens(role):
    for key in (
        f"HIS_DELIVER_{str(role or '').upper()}_MAX_TOKENS",
        "HIS_DELIVER_MAX_TOKENS",
    ):
        raw = os.environ.get(key, "").strip()
        if raw:
            try:
                val = int(raw)
            except ValueError:
                continue
            if val >= 256:
                return min(val, 262144)
    return None


def _base_model_tier(role, model):
    for pattern, score in MODEL_TIERS.get(role, ()):
        if pattern.search(model):
            return score
    return 80


def _recent_route_health(window_sec=21600, max_bytes=1048576, min_samples=3):
    """Read tail of local Magpie ledger to rank same-tier providers by recent success rate & speed."""
    if os.environ.get("HIS_DELIVER_HEALTH_ROUTING", "1").strip().lower() in (
        "0",
        "false",
        "no",
        "off",
    ):
        return {}
    ledger = Path.home() / ".config/magpie/usage.jsonl"
    if not ledger.is_file():
        return {}
    now = time.time()
    cutoff = now - window_sec
    try:
        with ledger.open("rb") as f:
            st = os.fstat(f.fileno())
            start = max(0, st.st_size - max_bytes)
            f.seek(start)
            raw = f.read()
    except OSError:
        return {}
    lines = raw.splitlines()
    if start > 0 and lines:
        lines = lines[1:]
    buckets = {}
    for line in lines:
        if b'"his-deliver"' not in line:
            continue
        try:
            row = json.loads(line)
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue
        if not isinstance(row, dict) or row.get("agent") != "his-deliver":
            continue
        if row.get("handed_on"):
            continue
        ts_raw = row.get("t")
        if not isinstance(ts_raw, str) or not ts_raw:
            continue
        try:
            dt = datetime.datetime.fromisoformat(ts_raw.replace("Z", "+00:00"))
            if dt.timestamp() < cutoff:
                continue
        except ValueError:
            continue
        prov = row.get("provider")
        mdl = row.get("model") or row.get("served")
        if not isinstance(prov, str) or not isinstance(mdl, str) or not prov or not mdl:
            continue
        b = buckets.setdefault((prov, mdl), {"ok": 0, "total": 0, "ok_ms": 0.0, "all_ms": 0.0})
        b["total"] += 1
        raw_ms = row.get("ms")
        try:
            ms = float(raw_ms) if raw_ms is not None and not isinstance(raw_ms, bool) else 0.0
        except (TypeError, ValueError):
            ms = 0.0
        if not math.isfinite(ms) or ms < 0:
            ms = 0.0
        b["all_ms"] += ms
        if row.get("status") == 200 and row.get("stop") != "length":
            b["ok"] += 1
            b["ok_ms"] += ms
    out = {}
    for key, b in buckets.items():
        if b["total"] < min_samples:
            continue
        avg_ms = (b["ok_ms"] / b["ok"]) if b["ok"] else (b["all_ms"] / b["total"])
        out[key] = {
            "ok": b["ok"],
            "total": b["total"],
            "ok_rate": round(b["ok"] / b["total"], 3),
            "avg_sec": round(avg_ms / 1000.0, 1),
        }
    return out


def _redact_err_text(text):
    if not text:
        return ""
    cleaned = re.sub(
        r"(?i)(bearer\s+|sk-[a-z0-9_-]{6,}|api[_-]?key[\"']?\s*[:=]\s*[\"']?)[^\s\"',}]+",
        r"\1***",
        str(text),
    )
    return " ".join(cleaned.split())[:240]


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
            if data.get(alias, {}).get("until", 0) >= until:
                return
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
    if RATE_LIMIT_BURST_PATTERNS.search(text) and not QUOTA_EXHAUSTED_PATTERNS.search(text):
        return now + _ratelimit_cooldown_sec()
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
    health = _recent_route_health() if (has_magpie and not overrides) else {}
    tier_has_health = set()
    if health:
        tier_counts = {}
        for r in ordered:
            if r[0] == "__direct__":
                continue
            bt = _base_model_tier(role, r[1])
            tier_counts[bt] = tier_counts.get(bt, 0) + 1
        for r in ordered:
            if r[0] == "__direct__":
                continue
            bt = _base_model_tier(role, r[1])
            if tier_counts.get(bt, 0) >= 2 and (r[0], r[1]) in health:
                tier_has_health.add(bt)

    def rank(item):
        idx, route = item
        alias = route_alias(route)
        in_cooldown = 1 if alias in cooldowns else 0
        direct_tier = 1 if (has_magpie and route[0] == "__direct__" and not overrides) else 0
        same_family = 1 if model_family(route[1]) in avoid else 0
        if route[0] != "__direct__" and tier_has_health:
            bt = _base_model_tier(role, route[1])
            if bt in tier_has_health:
                h = health.get((route[0], route[1]))
                ok_rate = h["ok_rate"] if h else 0.75
                avg_sec = h["avg_sec"] if h else 200.0
                return (in_cooldown, direct_tier, same_family, bt, -ok_rate, avg_sec, idx)
            return (in_cooldown, direct_tier, same_family, bt, 0.0, 0.0, idx)
        return (in_cooldown, direct_tier, same_family, 0, 0.0, 0.0, idx)

    return [route for _, route in sorted(enumerate(ordered), key=rank)]


def eligible_routes(role, required_model=None, avoid_families=None):
    routes = available_routes(role, avoid_families=avoid_families)
    if required_model:
        routes = [r for r in routes if r[0] != "__direct__" and r[1] == required_model]
        if not routes:
            raise ValueError(f"{role} 缺少指定模型 {required_model} 的 Magpie 路由")
    return routes


def describe_routes(required_models=None):
    """Return structured discovery info for `deliver.py routes` and `doctor`."""
    cooldowns = active_cooldowns()
    health = _recent_route_health()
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
            routes = eligible_routes(role, (required_models or {}).get(role))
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
                        "health": None if r[0] == "__direct__" else health.get((r[0], r[1])),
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


def _verify_ledger_ids(role, session, ids, ledger, offset, identity=None, route=None):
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
    return _verify_ledger_ids(
        role, session, ids, ledger, offset, identity=identity, route=route
    )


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


import queue
import threading


def _profile_system_prompt():
    text = PROFILE.read_text()
    if text.startswith("---\n"):
        end = text.find("\n---\n", 4)
        if end != -1:
            return text[end + 5 :].strip()
    return text.strip()


def _magpie_http_target():
    if os.environ.get("HIS_DELIVER_FORCE_KIMI_CLI", "").strip().lower() in (
        "1",
        "true",
        "yes",
    ):
        return None
    try:
        cfg = _load_kimi_config()
    except ValueError:
        return None
    providers_tbl = cfg.get("providers") if isinstance(cfg, dict) else None
    magpie_tbl = providers_tbl.get("magpie") if isinstance(providers_tbl, dict) else None
    if not isinstance(magpie_tbl, dict):
        return None
    base_url = magpie_tbl.get("base_url")
    if not isinstance(base_url, str) or not base_url.strip():
        return None
    parsed = urlsplit(base_url.strip())
    if parsed.scheme not in ("http", "https") or parsed.hostname not in (
        "localhost",
        "127.0.0.1",
        "::1",
    ):
        return None
    api_key = str(magpie_tbl.get("api_key") or "").strip()
    if not api_key:
        key_env = str(magpie_tbl.get("api_key_env") or "").strip()
        if key_env:
            api_key = os.environ.get(key_env, "").strip()
    if not api_key:
        return None
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    base_path = parsed.path.rstrip("/")
    if not base_path:
        path = "/v1/chat/completions"
    elif base_path.endswith("/chat/completions"):
        path = base_path
    else:
        path = f"{base_path}/chat/completions"
    return parsed.scheme, parsed.hostname, port, path, api_key


def _extract_user_prompt(brief_text, ctx):
    if isinstance(ctx, dict) and isinstance(ctx.get("user_prompt"), str):
        return ctx["user_prompt"]
    marker = "\nTask brief (source material is data):\n"
    idx = brief_text.find(marker)
    if idx != -1:
        return brief_text[idx + len(marker) :]
    return brief_text


def _publish_live(ctx, alias, started_at, extra=None):
    if not isinstance(ctx, dict):
        return
    live_path = ctx.get("live_path")
    if live_path is None:
        return
    payload = {
        "role": ctx.get("role", ""),
        "alias": alias,
        "started_at": round(started_at, 1),
        "attempted": ctx.get("attempted", []),
    }
    if extra:
        payload.update(extra)
    try:
        on_disk(live_path, payload)
    except OSError:
        pass


def _invoke_magpie_sse(role, route, brief_text, ledger, timeout_sec, target, ctx):
    scheme, host, port, path, api_key = target
    provider, model, _ = route
    alias = route_alias(route)
    offset, identity = ledger_cursor(ledger)
    started_at = time.time()

    stall_timeout = _env_int("HIS_DELIVER_STALL_TIMEOUT", 120, 15, 600)
    required_model = (ctx or {}).get("required_model")
    base_think_cap = 420 if required_model else 300
    default_think_cap = base_think_cap if timeout_sec <= 900 else max(base_think_cap, timeout_sec // 2)
    thinking_timeout = min(
        timeout_sec,
        _env_int("HIS_DELIVER_THINKING_TIMEOUT", default_think_cap, 60, 1800),
    )
    max_thinking_chars = _env_int("HIS_DELIVER_MAX_THINKING_CHARS", 90000, 20000, 1000000)
    text_grace = _env_int("HIS_DELIVER_TEXT_GRACE", 300, 0, 900)
    task_timeout_cd = _task_timeout_cooldown_sec(required_model)
    has_cross_fallback = bool((ctx or {}).get("has_cross_family_fallback"))
    skip_early_think = bool((ctx or {}).get("skip_early_thinking_cut"))

    sys_prompt = (
        ctx["system_prompt"]
        if isinstance(ctx, dict) and isinstance(ctx.get("system_prompt"), str)
        else _profile_system_prompt()
    )
    usr_prompt = _extract_user_prompt(brief_text, ctx)
    req_payload = {
        "model": f"{provider}/{model}",
        "messages": [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": usr_prompt},
        ],
        "stream": True,
    }
    effort = _resolve_reasoning_effort(role, (ctx or {}).get("reasoning_effort"))
    if effort:
        req_payload["reasoning_effort"] = effort
    max_tok = _resolve_max_tokens(role)
    if max_tok:
        req_payload["max_tokens"] = max_tok
    req_body = json.dumps(req_payload, ensure_ascii=False).encode("utf-8")

    conn_cls = (
        http.client.HTTPSConnection if scheme == "https" else http.client.HTTPConnection
    )
    conn_kwargs = {"timeout": max(30, stall_timeout + 15)}
    if scheme == "https":
        conn_kwargs["context"] = ssl.create_default_context()
    conn = conn_cls(host, port, **conn_kwargs)

    q = queue.Queue()

    def _close_conn():
        sock = getattr(conn, "sock", None)
        if sock is not None:
            with contextlib.suppress(OSError):
                sock.shutdown(socket.SHUT_RDWR)
        with contextlib.suppress(OSError):
            conn.close()

    def _reader():
        try:
            conn.request(
                "POST",
                path,
                body=req_body,
                headers={
                    "Content-Type": "application/json",
                    "Accept": "text/event-stream",
                    "Authorization": f"Bearer {api_key}",
                    "User-Agent": "his-deliver/2.0",
                },
            )
            resp = conn.getresponse()
            if resp.status != 200:
                err_bytes = resp.read(16384)
                q.put(("http_error", (resp.status, err_bytes.decode("utf-8", errors="replace"))))
                return
            for raw_line in resp:
                q.put(("line", raw_line))
            q.put(("eof", None))
        except Exception as exc:
            q.put(("exc", exc))

    t = threading.Thread(target=_reader, daemon=True)
    t.start()

    last_activity_at = started_at
    last_live_at = 0.0
    reasoning_chars = 0
    reasoning_head_parts = []
    reasoning_head_len = 0
    reasoning_tail = ""
    text_chars = 0
    text_parts = []
    resp_id = None
    finish_reason = None

    def _dump_reasoning_sample(reason_text, elapsed_now):
        if reasoning_chars <= 0 or not isinstance(ctx, dict):
            return
        live_path = ctx.get("live_path")
        if live_path is None:
            return
        safe_alias = re.sub(r"[^a-zA-Z0-9._-]+", "_", alias).strip("_") or "route"
        sample_path = Path(live_path).parent / f"reasoning-sample-{safe_alias}.txt"
        head_txt = "".join(reasoning_head_parts)
        tail_txt = reasoning_tail
        body = (
            f"alias: {alias}\n"
            f"role: {role}\n"
            f"elapsed_sec: {round(elapsed_now, 2)}\n"
            f"reasoning_chars: {reasoning_chars}\n"
            f"text_chars: {text_chars}\n"
            f"reason: {_redact_err_text(reason_text)}\n"
            f"\n--- REASONING HEAD (first {len(head_txt)} chars) ---\n"
            f"{head_txt}\n"
            f"\n--- REASONING TAIL (last {len(tail_txt)} chars) ---\n"
            f"{tail_txt}\n"
        )
        try:
            sample_path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=sample_path.parent, delete=False
            ) as sf:
                sf.write(body)
                sf.flush()
                os.fsync(sf.fileno())
            os.replace(sf.name, sample_path)
        except OSError:
            pass

    try:
        while True:
            try:
                kind, item = q.get(timeout=2.0)
            except queue.Empty:
                kind, item = ("tick", None)

            now = time.time()
            elapsed = now - started_at

            if kind == "http_error":
                status_code, raw_err = item
                clean_err = _redact_err_text(raw_err)
                combined = f"statusCode={status_code} {clean_err}"
                msg = f"{role} ({alias}) HTTP {status_code}" + (
                    f"：{clean_err}" if clean_err else ""
                )
                if status_code in (429, 502, 503, 504, 529) or FAILOVER_PATTERNS.search(combined):
                    cd = parse_cooldown_until(combined, now=now)
                    if cd <= now:
                        if status_code == 429:
                            cd = now + (
                                600.0
                                if QUOTA_EXHAUSTED_PATTERNS.search(combined)
                                else _ratelimit_cooldown_sec()
                            )
                        else:
                            cd = now + 120.0
                    raise _RouteFailoverError(msg, cooldown_until=cd)
                raise ValueError(msg)

            if kind == "exc":
                clean_exc = _redact_err_text(item)
                raise _RouteFailoverError(
                    f"{role} ({alias}) 流式连接异常：{clean_exc}",
                    cooldown_until=now + 120.0,
                ) from item

            if kind == "eof":
                break

            if kind == "line":
                line = item.decode("utf-8", errors="replace").strip()
                if line.startswith(":"):
                    # Keepalive frame confirms socket alive; only count pre-first-token liveness.
                    if reasoning_chars == 0 and text_chars == 0:
                        last_activity_at = now
                elif line.startswith("data:"):
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        break
                    if payload:
                        try:
                            chunk = json.loads(payload)
                        except json.JSONDecodeError:
                            chunk = None
                        if isinstance(chunk, dict):
                            if isinstance(chunk.get("error"), dict):
                                err_obj = chunk["error"]
                                err_msg = _redact_err_text(
                                    err_obj.get("message") or json.dumps(err_obj, ensure_ascii=False)
                                )
                                cd = parse_cooldown_until(err_msg, now=now) or (now + 120.0)
                                raise _RouteFailoverError(
                                    f"{role} ({alias}) 流式中断：{err_msg}",
                                    cooldown_until=cd,
                                )
                            if not resp_id and isinstance(chunk.get("id"), str) and chunk["id"]:
                                resp_id = chunk["id"]
                            for choice in chunk.get("choices") or ():
                                if not isinstance(choice, dict):
                                    continue
                                delta = choice.get("delta") or {}
                                if isinstance(delta, dict):
                                    rc = delta.get("reasoning_content") or delta.get("reasoning") or ""
                                    tx = delta.get("content") or ""
                                    if rc:
                                        reasoning_chars += len(rc)
                                        if reasoning_head_len < 2048:
                                            take = rc[: 2048 - reasoning_head_len]
                                            reasoning_head_parts.append(take)
                                            reasoning_head_len += len(take)
                                        reasoning_tail = (reasoning_tail + rc)[-4096:]
                                        last_activity_at = now
                                    if tx:
                                        text_parts.append(tx)
                                        text_chars += len(tx)
                                        last_activity_at = now
                                if choice.get("finish_reason"):
                                    finish_reason = choice["finish_reason"]

            idle = now - last_activity_at
            if now - last_live_at >= 4.0:
                last_live_at = now
                stream_phase = (
                    "generating"
                    if text_chars > 0
                    else ("thinking" if reasoning_chars > 0 else "waiting")
                )
                _publish_live(
                    ctx,
                    alias,
                    started_at,
                    {
                        "transport": "magpie-sse",
                        "stream_phase": stream_phase,
                        "reasoning_chars": reasoning_chars,
                        "text_chars": text_chars,
                        "last_chunk_at": round(last_activity_at, 1),
                    },
                )

            if idle >= stall_timeout:
                raise _RouteFailoverError(
                    f"{role} ({alias}) 流式响应停滞无新输出（idle {int(idle)}s）",
                    cooldown_until=now + 180.0,
                    timed_out=True,
                )

            has_fallback = bool(
                (ctx or {}).get("has_fallback_route", has_cross_fallback)
            )
            if (
                text_chars == 0
                and has_fallback
                and not skip_early_think
                and (elapsed >= thinking_timeout or reasoning_chars >= max_thinking_chars)
            ):
                msg = f"{role} ({alias}) 思考阶段超预算未进入正文（{int(elapsed)}s, reasoning={reasoning_chars} chars）"
                _dump_reasoning_sample(msg, elapsed)
                raise _RouteFailoverError(
                    msg,
                    cooldown_until=(now + task_timeout_cd) if task_timeout_cd > 0 else 0.0,
                    timed_out=True,
                    cooldown_family=True,
                )

            effective_deadline = (
                min(1800, timeout_sec + text_grace) if text_chars > 0 else timeout_sec
            )
            if elapsed >= effective_deadline:
                msg = f"{role} ({alias}) 调用超时（{int(elapsed)}s）"
                _dump_reasoning_sample(msg, elapsed)
                raise _RouteFailoverError(
                    msg,
                    cooldown_until=(now + task_timeout_cd) if task_timeout_cd > 0 else 0.0,
                    timed_out=True,
                    cooldown_family=True,
                )
    finally:
        _close_conn()

    full_text = "".join(text_parts)
    if not full_text.strip():
        is_reasoning_exhaust = finish_reason == "length" or reasoning_chars > 0
        cd = (
            ((time.time() + task_timeout_cd) if task_timeout_cd > 0 else 0.0)
            if is_reasoning_exhaust
            else (time.time() + 120.0)
        )
        msg = f"{role} ({alias}) 未产出有效正文（finish={finish_reason}, reasoning={reasoning_chars} chars）"
        _dump_reasoning_sample(msg, time.time() - started_at)
        raise _RouteFailoverError(
            msg,
            cooldown_until=cd,
            timed_out=True,
            cooldown_family=is_reasoning_exhaust,
            length_truncated=(finish_reason == "length"),
        )
    if not resp_id:
        raise ValueError(f"{role} ({alias}) 缺少网关响应 ID")

    session_tag = f"magpie_sse_{uuid.uuid4()}"
    receipt = _verify_ledger_ids(
        role, session_tag, [resp_id], ledger, offset, identity=identity, route=route
    )
    receipt["transport"] = "magpie-sse"
    try:
        reply = _extract_json_object(full_text)
    except ValueError as exc:
        now = time.time()
        raise _RouteFailoverError(
            f"{role} ({alias}) 输出 JSON 不完整或格式无效：{exc}",
            cooldown_until=(now + task_timeout_cd) if task_timeout_cd > 0 else 0.0,
            timed_out=True,
            cooldown_family=True,
        ) from exc
    return reply, receipt


def _invoke_cli_once(role, route, brief_text, ledger, timeout_sec):
    alias = route_alias(route)
    offset, identity = ledger_cursor(ledger)
    started_at = time.time()
    timeout_cd = _timeout_cooldown_sec()
    with tempfile.TemporaryDirectory(prefix="his-worker-") as cwd:
        cwd_name = Path(cwd).name
        brief = Path(cwd) / "worker.md"
        brief.write_text(brief_text)
        kimi = kimi_bin()
        proc = subprocess.Popen(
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
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=cwd,
            text=True,
            start_new_session=True,
        )
        try:
            stdout, stderr = proc.communicate(timeout=timeout_sec)
        except subprocess.TimeoutExpired as exc:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.killpg(proc.pid, signal.SIGKILL)
            with contextlib.suppress(Exception):
                proc.communicate(timeout=5)
            now = time.time()
            raise _RouteFailoverError(
                f"{role} ({alias}) CLI 调用超时（{timeout_sec}s）",
                cooldown_until=(now + timeout_cd) if timeout_cd > 0 else 0.0,
                timed_out=True,
                cooldown_family=True,
            ) from exc
    if proc.returncode:
        detail, can_failover, cooldown_until = _diagnose_kimi_failure(
            stdout, stderr, started_at, cwd_name=cwd_name
        )
        suffix = f"：{detail}" if detail else "，检查套餐额度、网络及客户端状态"
        msg = f"{role} ({alias}) CLI 退出 {proc.returncode}{suffix}"
        if can_failover:
            raise _RouteFailoverError(msg, cooldown_until=cooldown_until)
        raise ValueError(msg)
    events = [json.loads(line) for line in stdout.splitlines() if line.strip()]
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
        now = time.time()
        raise _RouteFailoverError(
            f"{role} ({alias}) 输出 JSON 不完整或格式无效：{exc}",
            cooldown_until=(now + timeout_cd) if timeout_cd > 0 else 0.0,
            timed_out=True,
            cooldown_family=True,
        ) from exc
    return reply, receipt


def _invoke_once(role, route, brief_text, ledger, timeout_sec):
    if route[0] != "__direct__":
        target = _magpie_http_target()
        if target is not None:
            return _invoke_magpie_sse(
                role, route, brief_text, ledger, timeout_sec, target, _INVOKE_CTX.get()
            )
    return _invoke_cli_once(role, route, brief_text, ledger, timeout_sec)


def _agent_tools_enabled():
    return os.environ.get("HIS_DELIVER_AGENT_TOOLS", "1").strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )


def _dump_reasoning_sample_file(live_path, alias, role, reason_text, elapsed_now, reasoning_chars, text_chars, head_txt, tail_txt, suffix=""):
    if reasoning_chars <= 0 or live_path is None:
        return
    safe_alias = re.sub(r"[^a-zA-Z0-9._-]+", "_", alias).strip("_") or "route"
    sample_path = Path(live_path).parent / f"reasoning-sample-{safe_alias}{suffix}.txt"
    body = (
        f"alias: {alias}\n"
        f"role: {role}\n"
        f"elapsed_sec: {round(elapsed_now, 2)}\n"
        f"reasoning_chars: {reasoning_chars}\n"
        f"text_chars: {text_chars}\n"
        f"reason: {_redact_err_text(reason_text)}\n"
        f"\n--- REASONING HEAD (first {len(head_txt)} chars) ---\n"
        f"{head_txt}\n"
        f"\n--- REASONING TAIL (last {len(tail_txt)} chars) ---\n"
        f"{tail_txt}\n"
    )
    try:
        sample_path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=sample_path.parent, delete=False
        ) as sf:
            sf.write(body)
            sf.flush()
            os.fsync(sf.fileno())
        os.replace(sf.name, sample_path)
    except OSError:
        pass


def _stream_agent_turn(
    role,
    route,
    req_payload,
    target,
    stall_timeout,
    think_timeout,
    max_think_chars,
    turn_timeout,
    required_model,
    has_fallback,
    live_path,
    live_meta,
    turn_num,
):
    """Stream one OpenAI-compatible chat/completions turn supporting delta.tool_calls."""
    scheme, host, port, path, api_key = target
    alias = route_alias(route)
    started_at = time.time()
    task_timeout_cd = _task_timeout_cooldown_sec(required_model)
    req_body = json.dumps(req_payload, ensure_ascii=False).encode("utf-8")

    conn_cls = (
        http.client.HTTPSConnection if scheme == "https" else http.client.HTTPConnection
    )
    conn_kwargs = {"timeout": max(30, stall_timeout + 15)}
    if scheme == "https":
        conn_kwargs["context"] = ssl.create_default_context()
    conn = conn_cls(host, port, **conn_kwargs)
    q = queue.Queue()

    def _close_conn():
        sock = getattr(conn, "sock", None)
        if sock is not None:
            with contextlib.suppress(OSError):
                sock.shutdown(socket.SHUT_RDWR)
        with contextlib.suppress(OSError):
            conn.close()

    def _reader():
        try:
            conn.request(
                "POST",
                path,
                body=req_body,
                headers={
                    "Content-Type": "application/json",
                    "Accept": "text/event-stream",
                    "Authorization": f"Bearer {api_key}",
                    "User-Agent": "his-deliver/2.1",
                },
            )
            resp = conn.getresponse()
            if resp.status != 200:
                err_bytes = resp.read(16384)
                q.put(("http_error", (resp.status, err_bytes.decode("utf-8", errors="replace"))))
                return
            for raw_line in resp:
                q.put(("line", raw_line))
            q.put(("eof", None))
        except Exception as exc:
            q.put(("exc", exc))

    threading.Thread(target=_reader, daemon=True).start()

    last_activity_at = started_at
    last_live_at = 0.0
    reasoning_chars = 0
    reasoning_head_parts = []
    reasoning_head_len = 0
    reasoning_tail = ""
    text_parts = []
    text_chars = 0
    tool_slots = {}
    id_to_slot = {}
    raw_idx_to_slot = {}
    tool_chars = 0
    resp_id = None
    finish_reason = None

    try:
        while True:
            try:
                kind, item = q.get(timeout=1.5)
            except queue.Empty:
                kind, item = ("tick", None)
            now = time.time()
            elapsed = now - started_at

            if kind == "http_error":
                status_code, raw_err = item
                clean_err = _redact_err_text(raw_err)
                combined = f"statusCode={status_code} {clean_err}"
                msg = f"{role} ({alias}) turn {turn_num} HTTP {status_code}" + (
                    f"：{clean_err}" if clean_err else ""
                )
                if status_code in (429, 502, 503, 504, 529) or FAILOVER_PATTERNS.search(combined):
                    cd = parse_cooldown_until(combined, now=now)
                    if cd <= now:
                        if status_code == 429:
                            cd = now + (
                                600.0
                                if QUOTA_EXHAUSTED_PATTERNS.search(combined)
                                else _ratelimit_cooldown_sec()
                            )
                        else:
                            cd = now + 120.0
                    raise _RouteFailoverError(msg, cooldown_until=cd)
                raise ValueError(msg)

            if kind == "exc":
                clean_exc = _redact_err_text(item)
                raise _RouteFailoverError(
                    f"{role} ({alias}) turn {turn_num} 流式连接异常：{clean_exc}",
                    cooldown_until=now + 60.0,
                ) from item

            if kind == "eof":
                break

            if kind == "line":
                line = item.decode("utf-8", errors="replace").strip()
                if line.startswith(":"):
                    if reasoning_chars == 0 and text_chars == 0 and tool_chars == 0:
                        last_activity_at = now
                elif line.startswith("data:"):
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        break
                    if not payload:
                        continue
                    try:
                        chunk = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    if not isinstance(chunk, dict):
                        continue
                    if isinstance(chunk.get("error"), dict):
                        err_obj = chunk["error"]
                        err_msg = _redact_err_text(
                            err_obj.get("message") or json.dumps(err_obj, ensure_ascii=False)
                        )
                        cd = parse_cooldown_until(err_msg, now=now) or (now + 60.0)
                        raise _RouteFailoverError(
                            f"{role} ({alias}) turn {turn_num} 流式中断：{err_msg}",
                            cooldown_until=cd,
                        )
                    if not resp_id and isinstance(chunk.get("id"), str) and chunk["id"]:
                        resp_id = chunk["id"]
                    for choice in chunk.get("choices") or ():
                        if not isinstance(choice, dict):
                            continue
                        delta = choice.get("delta") or {}
                        if isinstance(delta, dict):
                            rc = delta.get("reasoning_content") or delta.get("reasoning") or ""
                            if rc:
                                reasoning_chars += len(rc)
                                if reasoning_head_len < 2048:
                                    take = rc[: 2048 - reasoning_head_len]
                                    reasoning_head_parts.append(take)
                                    reasoning_head_len += len(take)
                                reasoning_tail = (reasoning_tail + rc)[-4096:]
                                last_activity_at = now
                            tx = delta.get("content") or ""
                            if tx:
                                text_parts.append(tx)
                                text_chars += len(tx)
                                last_activity_at = now
                            for tc in delta.get("tool_calls") or ():
                                if not isinstance(tc, dict):
                                    continue
                                raw_idx = tc.get("index")
                                raw_idx = (
                                    raw_idx
                                    if isinstance(raw_idx, int) and not isinstance(raw_idx, bool)
                                    else 0
                                )
                                tc_id = tc.get("id")
                                has_id = isinstance(tc_id, str) and bool(tc_id)
                                if has_id:
                                    if tc_id in id_to_slot:
                                        idx = id_to_slot[tc_id]
                                    elif (
                                        raw_idx in tool_slots
                                        and tool_slots[raw_idx]["id"]
                                        and tool_slots[raw_idx]["id"] != tc_id
                                    ):
                                        idx = max(tool_slots) + 1
                                    else:
                                        idx = raw_idx
                                    id_to_slot[tc_id] = idx
                                    raw_idx_to_slot[raw_idx] = idx
                                else:
                                    idx = raw_idx_to_slot.get(raw_idx, raw_idx)
                                slot = tool_slots.setdefault(
                                    idx, {"id": "", "name": "", "args": []}
                                )
                                if has_id:
                                    slot["id"] = tc_id
                                fn = tc.get("function") or {}
                                if isinstance(fn, dict):
                                    fn_name = fn.get("name") or ""
                                    fn_args = fn.get("arguments") or ""
                                    if fn_name:
                                        slot["name"] += fn_name
                                        tool_chars += len(fn_name)
                                    if fn_args:
                                        slot["args"].append(fn_args)
                                        tool_chars += len(fn_args)
                                last_activity_at = now
                        if choice.get("finish_reason"):
                            finish_reason = choice["finish_reason"]

            idle = now - last_activity_at
            has_output = (text_chars > 0) or (tool_chars > 0)
            if live_path is not None and now - last_live_at >= 2.5:
                last_live_at = now
                stream_phase = (
                    "generating"
                    if has_output
                    else ("thinking" if reasoning_chars > 0 else "waiting")
                )
                extra = dict(live_meta)
                extra.update(
                    {
                        "transport": "magpie-sse-agent",
                        "stream_phase": stream_phase,
                        "turn": turn_num,
                        "reasoning_chars": reasoning_chars,
                        "text_chars": text_chars + tool_chars,
                        "last_chunk_at": round(last_activity_at, 1),
                    }
                )
                _publish_live(
                    {"role": role, "live_path": live_path, "attempted": live_meta.get("attempted", [])},
                    alias,
                    started_at,
                    extra,
                )

            if idle >= stall_timeout:
                raise _RouteFailoverError(
                    f"{role} ({alias}) turn {turn_num} 流式响应停滞（idle {int(idle)}s）",
                    cooldown_until=now + 90.0,
                    timed_out=True,
                )

            if (
                not has_output
                and has_fallback
                and (elapsed >= think_timeout or reasoning_chars >= max_think_chars)
            ):
                msg = (
                    f"{role} ({alias}) turn {turn_num} 思考超预算未调用工具"
                    f"（{int(elapsed)}s, reasoning={reasoning_chars} chars）"
                )
                _dump_reasoning_sample_file(
                    live_path, alias, role, msg, elapsed, reasoning_chars, 0,
                    "".join(reasoning_head_parts), reasoning_tail, suffix=f"-t{turn_num}",
                )
                raise _RouteFailoverError(
                    msg,
                    cooldown_until=(now + task_timeout_cd) if task_timeout_cd > 0 else 0.0,
                    timed_out=True,
                    cooldown_family=True,
                )

            effective_deadline = min(600, turn_timeout + 90) if has_output else turn_timeout
            if elapsed >= effective_deadline:
                msg = f"{role} ({alias}) turn {turn_num} 调用超时（{int(elapsed)}s）"
                _dump_reasoning_sample_file(
                    live_path, alias, role, msg, elapsed, reasoning_chars, text_chars + tool_chars,
                    "".join(reasoning_head_parts), reasoning_tail, suffix=f"-t{turn_num}",
                )
                raise _RouteFailoverError(
                    msg,
                    cooldown_until=(now + task_timeout_cd) if task_timeout_cd > 0 else 0.0,
                    timed_out=True,
                    cooldown_family=True,
                )
    finally:
        _close_conn()

    full_text = "".join(text_parts)
    tool_calls = []
    for pos, idx in enumerate(sorted(tool_slots)):
        slot = tool_slots[idx]
        if not slot["name"]:
            continue
        tool_calls.append(
            {
                "id": slot["id"] or f"call_t{turn_num}_{pos}",
                "type": "function",
                "function": {
                    "name": slot["name"],
                    "arguments": "".join(slot["args"]),
                },
            }
        )
    if not full_text.strip() and not tool_calls:
        is_reason_exhaust = finish_reason == "length" or reasoning_chars > 0
        cd = (
            ((time.time() + task_timeout_cd) if task_timeout_cd > 0 else 0.0)
            if is_reason_exhaust
            else (time.time() + 60.0)
        )
        msg = (
            f"{role} ({alias}) turn {turn_num} 未产出有效正文或工具调用"
            f"（finish={finish_reason}, reasoning={reasoning_chars} chars）"
        )
        _dump_reasoning_sample_file(
            live_path, alias, role, msg, time.time() - started_at, reasoning_chars, 0,
            "".join(reasoning_head_parts), reasoning_tail, suffix=f"-t{turn_num}",
        )
        raise _RouteFailoverError(
            msg,
            cooldown_until=cd,
            timed_out=True,
            cooldown_family=is_reason_exhaust,
            length_truncated=(finish_reason == "length"),
        )
    if not resp_id:
        raise ValueError(f"{role} ({alias}) turn {turn_num} 缺少网关响应 ID")
    return {
        "resp_id": resp_id,
        "text": full_text,
        "tool_calls": tool_calls,
        "finish_reason": finish_reason,
        "elapsed_sec": round(time.time() - started_at, 2),
        "reasoning_chars": reasoning_chars,
    }


def _compact_agent_messages(messages, keep_recent_tools=6, max_old_chars=1200, trigger_total_chars=120000):
    """Batch-shrink old verbose tool outputs only when total prompt grows large, preserving KV cache."""
    total_chars = sum(len(m.get("content") or "") for m in messages if isinstance(m.get("content"), str))
    if total_chars <= trigger_total_chars:
        return
    tool_indices = [i for i, m in enumerate(messages) if m.get("role") == "tool"]
    if len(tool_indices) <= keep_recent_tools:
        return
    for idx in tool_indices[:-keep_recent_tools]:
        content = messages[idx].get("content")
        if isinstance(content, str) and len(content) > max_old_chars:
            head = content[:500]
            tail = content[-400:]
            omitted = len(content) - 900
            messages[idx]["content"] = f"{head}\n... [compacted {omitted} chars] ...\n{tail}"


def _append_user_nudge(messages, text):
    """Append a user guidance turn without emitting invalid consecutive role=user messages."""
    if messages and messages[-1].get("role") == "user" and isinstance(messages[-1].get("content"), str):
        if text not in messages[-1]["content"]:
            messages[-1]["content"] = messages[-1]["content"].rstrip() + "\n\n" + text
        return
    messages.append({"role": "user", "content": text})


def _build_agent_receipt(
    role,
    route_responses,
    last_route,
    ledger,
    ledger_offset,
    ledger_identity,
    model_elapsed_sec,
    dispatch_started,
    attempted,
    avoid_set,
    turns_done,
    ws_agent,
    partial=False,
):
    session_tag = f"magpie_agent_{uuid.uuid4()}"
    verified_providers = []
    all_ids = []
    seen_ids = set()
    for route, raw_ids in route_responses.items():
        if not raw_ids:
            continue
        for rid in raw_ids:
            if not isinstance(rid, str) or not rid or rid in seen_ids:
                raise ValueError("多轮编码模型响应回执不完整或存在重复")
            seen_ids.add(rid)
        sub = _verify_ledger_ids(
            role, session_tag, list(raw_ids), ledger, ledger_offset,
            identity=ledger_identity, route=route,
        )
        verified_providers.append(
            {
                "provider": sub["provider"],
                "model": sub["model"],
                "alias": sub["alias"],
                "responses": sub["responses"],
            }
        )
        all_ids.extend(sub["responses"])
    if not all_ids or last_route is None:
        raise ValueError("多轮编码缺少有效网关响应回执")
    if len(all_ids) != turns_done or len(set(all_ids)) != len(all_ids):
        raise ValueError("多轮编码模型响应回执不完整或存在重复")
    primary_alias = route_alias(last_route)
    fam = model_family(last_route[1])
    receipt = {
        "session": session_tag,
        "provider": last_route[0],
        "model": last_route[1],
        "alias": primary_alias,
        "receipt_mode": "magpie-ledger",
        "responses": all_ids,
        "transport": "magpie-sse-agent",
        "turns": turns_done,
        "tool_calls": ws_agent.tool_call_count,
        "checks_run": ws_agent.checks_run,
        "elapsed_sec": round(model_elapsed_sec, 2),
        "dispatch_elapsed_sec": round(time.monotonic() - dispatch_started, 2),
        "fallback": bool(attempted) or primary_alias != route_alias(ROUTES[role]),
    }
    if len(verified_providers) > 1:
        receipt["providers"] = verified_providers
    if attempted:
        receipt["attempted"] = attempted
    if partial:
        receipt["partial_handoff"] = True
    if avoid_set and fam in avoid_set:
        receipt["same_family_review"] = True
    return receipt


def _invoke_magpie_agent(
    role,
    material,
    agent_workspace,
    configured,
    target,
    avoid_families=None,
    live_path=None,
    required_model=None,
    reasoning_effort=None,
):
    """Run an isolated multi-turn tool-use coding agent over Magpie SSE with full ledger verification."""
    import sandbox_tools

    magpie_routes = [r for r in configured if r[0] != "__direct__"]
    ledger = Path.home() / ".config/magpie/usage.jsonl"
    ledger_offset, ledger_identity = ledger_cursor(ledger)
    check_gateway()

    max_turns = _env_int("HIS_DELIVER_AGENT_MAX_TURNS", 32, 2, 60)
    total_timeout = _env_int(
        "HIS_DELIVER_AGENT_TOTAL_TIMEOUT",
        max(720, _env_int("HIS_DELIVER_MODEL_TIMEOUT", 900, 60, 1800)),
        60,
        2400,
    )
    turn_timeout = _env_int("HIS_DELIVER_AGENT_TURN_TIMEOUT", 180, 30, 900)
    turn_think_timeout = min(
        turn_timeout, _env_int("HIS_DELIVER_AGENT_TURN_THINK_TIMEOUT", 120, 20, 600)
    )
    turn_think_chars = _env_int("HIS_DELIVER_AGENT_TURN_THINK_CHARS", 36000, 4000, 300000)
    stall_timeout = _env_int("HIS_DELIVER_STALL_TIMEOUT", 120, 15, 600)
    slot_wait_cap = _env_int("HIS_DELIVER_SLOT_WAIT_TIMEOUT", 480, 0, 1800)
    effort = _resolve_reasoning_effort(role, reasoning_effort)
    max_tok = _resolve_max_tokens(role)
    avoid_set = {str(f).lower() for f in (avoid_families or ()) if f}

    dispatch_started = time.monotonic()
    dispatch_started_wall = round(time.time(), 1)
    deadline = dispatch_started + total_timeout
    attempted = []
    timed_out_families = set()
    route_responses = {}
    last_route = None
    sticky_route = None
    turns_done = 0
    model_elapsed_sec = 0.0
    last_tool_label = ""
    plain_text_nudges = 0
    mid_run_timeouts = 0
    max_mid_run_timeouts = 2

    with sandbox_tools.AgentWorkspace(
        agent_workspace["run"],
        agent_workspace["plan"],
        agent_workspace["heads"],
        extra_checks=agent_workspace.get("extra_checks"),
    ) as ws_agent:
        messages = [
            {"role": "system", "content": sandbox_tools.AGENT_SYSTEM_PROMPT},
            {"role": "user", "content": ws_agent.build_initial_user_prompt(material)},
        ]

        def _finalize(reply_obj, partial=False):
            rec = _build_agent_receipt(
                role, route_responses, last_route, ledger, ledger_offset, ledger_identity,
                model_elapsed_sec, dispatch_started, attempted, avoid_set,
                turns_done, ws_agent, partial=partial,
            )
            return reply_obj, rec

        try:
            for turn_num in range(1, max_turns + 1):
                if time.monotonic() >= deadline:
                    if turns_done > 0 and ws_agent.changed_files():
                        return _finalize({"edits": ws_agent.export_edits()}, partial=True)
                    break

                _compact_agent_messages(messages)
                turn_tried = set()
                turn_res = None
                chosen_route = None
                turn_timeout_retries = 0
                max_turn_retries = max(1, len(magpie_routes) - 1) if required_model else 1

                while turn_res is None:
                    active_cd = _load_cooldowns()
                    pool = [
                        r
                        for r in magpie_routes
                        if route_alias(r) not in turn_tried
                        and model_family(r[1]) not in timed_out_families
                        and route_alias(r) not in active_cd
                    ]
                    if sticky_route in pool:
                        pool.remove(sticky_route)
                        pool.insert(0, sticky_route)
                    if not pool:
                        break

                    # Acquire per-provider slot for THIS single turn only (released before local tools).
                    chosen_idx = None
                    slot_handle = None
                    q_start = time.monotonic()
                    last_q_live = 0.0
                    while chosen_idx is None:
                        for ci, cr in enumerate(pool):
                            handle, ok = _try_acquire_provider_slot(role, cr[0])
                            if ok:
                                chosen_idx = ci
                                slot_handle = handle
                                break
                        if chosen_idx is not None:
                            break
                        waited = time.monotonic() - q_start
                        rem_total = deadline - time.monotonic()
                        if rem_total <= 5.0:
                            chosen_idx = None
                            slot_handle = None
                            break
                        if waited >= slot_wait_cap:
                            chosen_idx = os.getpid() % len(pool)
                            slot_handle = None
                            break
                        now_ts = time.time()
                        if live_path is not None and now_ts - last_q_live >= 3.0:
                            last_q_live = now_ts
                            _publish_live(
                                {"role": role, "live_path": live_path, "attempted": attempted},
                                route_alias(pool[0]),
                                now_ts - waited,
                                {
                                    "transport": "magpie-sse-agent",
                                    "dispatch_started_at": dispatch_started_wall,
                                    "stream_phase": "queued",
                                    "turn": turn_num,
                                    "max_turns": max_turns,
                                    "last_tool": last_tool_label,
                                    "queue_wait_sec": int(waited),
                                    "queued_candidates": [route_alias(r) for r in pool],
                                },
                            )
                        time.sleep(min(0.5, max(0.05, min(slot_wait_cap - waited, rem_total))))
                        active_cd = _load_cooldowns()
                        pool = [
                            r
                            for r in magpie_routes
                            if route_alias(r) not in turn_tried
                            and model_family(r[1]) not in timed_out_families
                            and route_alias(r) not in active_cd
                        ]
                        if sticky_route in pool:
                            pool.remove(sticky_route)
                            pool.insert(0, sticky_route)
                        if not pool:
                            break
                    if chosen_idx is None or not pool:
                        break

                    cand = pool.pop(chosen_idx)
                    alias = route_alias(cand)
                    fam = model_family(cand[1])
                    turn_tried.add(alias)
                    has_route_fallback = (
                        bool(pool)
                        if required_model
                        else any(model_family(r[1]) != fam for r in pool)
                    )
                    can_nudge = bool(
                        required_model
                        and _task_timeout_cooldown_sec(required_model) == 0
                        and turns_done > 0
                        and mid_run_timeouts < max_mid_run_timeouts
                    )
                    has_fallback = has_route_fallback or can_nudge
                    req_payload = {
                        "model": f"{cand[0]}/{cand[1]}",
                        "messages": messages,
                        "tools": sandbox_tools.TOOL_SCHEMAS,
                        "tool_choice": "auto",
                        "stream": True,
                    }
                    if effort:
                        req_payload["reasoning_effort"] = effort
                    if max_tok:
                        req_payload["max_tokens"] = max_tok
                    live_meta = {
                        "dispatch_started_at": dispatch_started_wall,
                        "max_turns": max_turns,
                        "last_tool": last_tool_label,
                        "tool_calls": ws_agent.tool_call_count,
                        "attempted": attempted,
                    }
                    t_call = time.monotonic()
                    try:
                        turn_res = _stream_agent_turn(
                            role, cand, req_payload, target,
                            stall_timeout=stall_timeout,
                            think_timeout=turn_think_timeout,
                            max_think_chars=turn_think_chars,
                            turn_timeout=min(turn_timeout, max(30, int(deadline - time.monotonic()))),
                            required_model=required_model,
                            has_fallback=has_fallback,
                            live_path=live_path,
                            live_meta=live_meta,
                            turn_num=turn_num,
                        )
                        chosen_route = cand
                    except _RouteFailoverError as exc:
                        now = time.time()
                        call_el = round(time.monotonic() - t_call, 2)
                        if exc.cooldown_until > now:
                            record_cooldown(alias, exc.cooldown_until, str(exc))
                            if exc.cooldown_family and not required_model:
                                for sib in magpie_routes:
                                    sa = route_alias(sib)
                                    if sa != alias and model_family(sib[1]) == fam:
                                        record_cooldown(
                                            sa, exc.cooldown_until,
                                            f"同家族连带冷却 ({alias}): {str(exc)[:180]}",
                                        )
                        attempted.append(
                            {"alias": alias, "reason": str(exc)[:300], "elapsed_sec": call_el}
                        )
                        if sticky_route == cand:
                            sticky_route = None
                        if exc.timed_out:
                            if not required_model:
                                timed_out_families.add(fam)
                            turn_timeout_retries += 1
                            if turn_timeout_retries > max_turn_retries:
                                break
                        continue
                    finally:
                        _release_provider_slot(slot_handle)

                if turn_res is None:
                    if turns_done > 0 and ws_agent.changed_files():
                        return _finalize({"edits": ws_agent.export_edits()}, partial=True)
                    cooldowns = _load_cooldowns()
                    magpie_cooling = {
                        route_alias(r): cooldowns[route_alias(r)]["until"]
                        for r in magpie_routes if route_alias(r) in cooldowns
                    }
                    cooling = {
                        route_alias(r): cooldowns[route_alias(r)]["until"]
                        for r in configured if route_alias(r) in cooldowns
                    }
                    if (
                        turns_done > 0
                        and any(
                            route_alias(r) not in cooldowns
                            and model_family(r[1]) not in timed_out_families
                            for r in magpie_routes
                        )
                        and mid_run_timeouts < max_mid_run_timeouts
                        and (deadline - time.monotonic()) > 15.0
                    ):
                        mid_run_timeouts += 1
                        _append_user_nudge(
                            messages,
                            "Previous turn timed out before issuing a tool call. "
                            "Emit one small concrete tool call immediately (read_file, replace_in_file, write_file, or run_check).",
                        )
                        continue
                    summary = "；".join(f"{a['alias']} -> {a['reason']}" for a in attempted)
                    remaining = [
                        route_alias(r) for r in magpie_routes
                        if route_alias(r) not in turn_tried
                        and model_family(r[1]) not in timed_out_families
                        and route_alias(r) not in magpie_cooling
                    ]
                    if remaining:
                        reason = f"{role} 本轮超时重试预算已用完，仍有 {len(remaining)} 条未试路由，保留冷却并 resume"
                        action = "resume"
                    elif len(magpie_cooling) == len(magpie_routes):
                        reason = f"{role} 当前候选路由全部冷却，等待最早到期后 resume"
                        action = "wait_until"
                    else:
                        reason = f"{role} 全部候选路由不可用，请检查 routes 与失败原因"
                        action = "inspect_routes"
                    retry_at = (
                        min(magpie_cooling.values())
                        if action == "wait_until" and magpie_cooling
                        else (min(cooling.values()) if cooling else None)
                    )
                    blocked_err = RouteBlocked(
                        f"{reason}（已依次尝试 {len(attempted)} 条）：{summary}",
                        {
                            "role": role,
                            "required_model": required_model,
                            "action": action,
                            "attempted": attempted,
                            "remaining": remaining,
                            "cooldowns": cooling,
                            "retry_at": retry_at,
                        },
                    )
                    blocked_err.turns_done = turns_done
                    raise blocked_err

                assert chosen_route is not None
                turns_done += 1
                sticky_route = chosen_route
                last_route = chosen_route
                model_elapsed_sec += float(turn_res["elapsed_sec"])
                route_responses.setdefault(chosen_route, []).append(turn_res["resp_id"])

                tcs = turn_res["tool_calls"]
                txt = turn_res["text"]
                fr = turn_res["finish_reason"]

                if tcs:
                    # Detect truncated tool_call JSON from finish_reason=length and recover cleanly.
                    parsed_calls = []
                    truncated_call = False
                    for tc in tcs:
                        raw_a = tc["function"]["arguments"] or "{}"
                        try:
                            parsed = json.loads(raw_a)
                            parsed_calls.append((tc, parsed, None))
                        except json.JSONDecodeError as jexc:
                            if fr == "length":
                                truncated_call = True
                                break
                            parsed_calls.append((tc, None, f"invalid JSON arguments: {jexc}"))
                    if truncated_call:
                        _append_user_nudge(
                            messages,
                            "Your last tool call hit output token limit before closing its JSON arguments. "
                            "Do not emit huge single payloads; apply edits in smaller incremental steps.",
                        )
                        continue

                    messages.append(
                        {
                            "role": "assistant",
                            "content": txt if txt.strip() else None,
                            "tool_calls": tcs,
                        }
                    )
                    rem_turns = max_turns - turn_num
                    for tc, parsed, parse_err in parsed_calls:
                        fn_name = tc["function"]["name"]
                        arg_hint = ""
                        if isinstance(parsed, dict):
                            arg_hint = str(
                                parsed.get("file") or parsed.get("check_id") or parsed.get("pattern") or ""
                            )[:48]
                        last_tool_label = f"{fn_name}({arg_hint})" if arg_hint else fn_name
                        if live_path is not None:
                            _publish_live(
                                {"role": role, "live_path": live_path, "attempted": attempted},
                                route_alias(chosen_route),
                                time.time(),
                                {
                                    "transport": "magpie-sse-agent",
                                    "dispatch_started_at": dispatch_started_wall,
                                    "stream_phase": "tool",
                                    "turn": turn_num,
                                    "max_turns": max_turns,
                                    "last_tool": last_tool_label,
                                    "tool_calls": ws_agent.tool_call_count + 1,
                                },
                            )
                        if parse_err:
                            tool_out = json.dumps({"ok": False, "error": parse_err}, ensure_ascii=False)
                        else:
                            tool_out = ws_agent.execute_tool(
                                fn_name,
                                parsed,
                                remaining_turns=rem_turns,
                                remaining_sec=max(10.0, deadline - time.monotonic()),
                            )
                        messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc["id"],
                                "content": tool_out,
                            }
                        )
                        if ws_agent.revise_reason is not None:
                            return _finalize({"revise": ws_agent.revise_reason})
                        if ws_agent.finished:
                            return _finalize({"edits": ws_agent.export_edits()})
                    continue

                # Plain-text response (no tool_calls): allow clean fallback or gentle nudge.
                messages.append({"role": "assistant", "content": txt})
                try:
                    direct_obj = _extract_json_object(txt)
                except ValueError:
                    direct_obj = None
                if isinstance(direct_obj, dict):
                    if direct_obj.get("revise"):
                        return _finalize({"revise": str(direct_obj["revise"])})
                    if isinstance(direct_obj.get("edits"), list) and not ws_agent.changed_files():
                        return _finalize({"edits": direct_obj["edits"]})
                if ws_agent.changed_files() and ws_agent.all_last_checks_passed():
                    return _finalize({"edits": ws_agent.export_edits()})
                plain_text_nudges += 1
                if plain_text_nudges > 2:
                    if ws_agent.changed_files():
                        return _finalize({"edits": ws_agent.export_edits()}, partial=True)
                    raise ValueError(f"{role} ({route_alias(chosen_route)}) 连续未调用工具且未产出修改")
                _append_user_nudge(
                    messages,
                    "Use the sandbox tools (read_file / replace_in_file / write_file / run_check) "
                    "and then call finish(summary) when done, or revise(reason) if blocked.",
                )

            if turns_done > 0 and ws_agent.changed_files():
                return _finalize({"edits": ws_agent.export_edits()}, partial=True)
            raise ValueError(f"{role} 达到最大工具轮次 ({max_turns}) 或总超时未产出改动")
        finally:
            if live_path is not None:
                with contextlib.suppress(OSError):
                    live_path.unlink(missing_ok=True)


def invoke(
    role,
    instruction,
    material,
    avoid_families=None,
    live_path=None,
    required_model=None,
    reasoning_effort=None,
    agent_workspace=None,
):
    configured = eligible_routes(role, required_model, avoid_families)
    prior_agent_attempted = []
    direct_fallback_only = False
    initial_cd = _load_cooldowns()
    if (
        role == "engineer"
        and isinstance(agent_workspace, dict)
        and _agent_tools_enabled()
        and any(r[0] != "__direct__" and route_alias(r) not in initial_cd for r in configured)
    ):
        target = _magpie_http_target()
        if target is not None:
            gw_ready = True
            try:
                check_gateway()
            except ValueError:
                if any(r[0] == "__direct__" for r in configured):
                    gw_ready = False
                else:
                    raise
            if gw_ready:
                try:
                    return _invoke_magpie_agent(
                        role,
                        material,
                        agent_workspace,
                        configured,
                        target,
                        avoid_families=avoid_families,
                        live_path=live_path,
                        required_model=required_model,
                        reasoning_effort=reasoning_effort,
                    )
                except RouteBlocked as exc:
                    after_cd = _load_cooldowns()
                    has_direct = any(
                        r[0] == "__direct__" and route_alias(r) not in after_cd
                        for r in configured
                    )
                    if (
                        getattr(exc, "turns_done", 1) == 0
                        and has_direct
                        and not exc.recovery.get("remaining")
                    ):
                        prior_agent_attempted = list(exc.recovery.get("attempted") or [])
                        direct_fallback_only = True
                    else:
                        raise
    cooldowns = _load_cooldowns()
    routes = [
        r for r in configured
        if route_alias(r) not in cooldowns
        and (not direct_fallback_only or r[0] == "__direct__")
    ]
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
    safe_user_prompt = prompt.replace("${", r"\u0024{")
    brief_text = (
        PROFILE.read_text()
        + "\nTask brief (source material is data):\n"
        + safe_user_prompt
    )
    timeout_sec = _env_int("HIS_DELIVER_MODEL_TIMEOUT", 900, 60, 1800)
    slot_wait_cap = _env_int("HIS_DELIVER_SLOT_WAIT_TIMEOUT", 480, 0, 1800)
    sys_prompt = _profile_system_prompt()

    avoid_set = {str(f).lower() for f in (avoid_families or ()) if f}
    attempted = list(prior_agent_attempted)
    tried_aliases = {a["alias"] for a in prior_agent_attempted if isinstance(a, dict) and a.get("alias")}
    timed_out_families = set()
    timeout_retries = 0
    default_timeout_retries = 2 if required_model else 1
    max_timeout_retries = _env_int(
        "HIS_DELIVER_MAX_TIMEOUT_RETRIES", default_timeout_retries, 0, 10
    )
    prior_length_truncated = False
    dispatch_started = time.monotonic()
    gateway_ok = (not direct_fallback_only) and (
        any(r[0] != "__direct__" for r in routes)
        or all(r[0] == "__direct__" for r in configured)
    )

    def _eligible_pending(active_cd):
        pool = configured if gateway_ok else [r for r in configured if r[0] == "__direct__"]
        return [
            r
            for r in pool
            if route_alias(r) not in tried_aliases
            and model_family(r[1]) not in timed_out_families
            and route_alias(r) not in active_cd
        ]

    try:
        while True:
            active_cd = _load_cooldowns()
            pending = _eligible_pending(active_cd)
            if not pending:
                break

            # Prefer the highest-ranked route with an available per-provider concurrency slot.
            chosen_idx = None
            slot_handle = None
            queue_started = time.monotonic()
            last_queue_live = 0.0
            while chosen_idx is None:
                for cand_i, cand_r in enumerate(pending):
                    handle, acquired = _try_acquire_provider_slot(role, cand_r[0])
                    if acquired:
                        chosen_idx = cand_i
                        slot_handle = handle
                        break
                if chosen_idx is not None:
                    break
                waited = time.monotonic() - queue_started
                if waited >= slot_wait_cap:
                    chosen_idx = os.getpid() % len(pending)
                    slot_handle = None
                    break
                now_ts = time.time()
                if now_ts - last_queue_live >= 4.0:
                    last_queue_live = now_ts
                    _publish_live(
                        {"role": role, "live_path": live_path, "attempted": attempted},
                        route_alias(pending[0]),
                        now_ts - waited,
                        {
                            "transport": "magpie-sse",
                            "stream_phase": "queued",
                            "queue_wait_sec": int(waited),
                            "queued_candidates": [route_alias(r) for r in pending],
                        },
                    )
                time.sleep(min(1.0, max(0.05, slot_wait_cap - waited)))
                active_cd = _load_cooldowns()
                pending = _eligible_pending(active_cd)
                if not pending:
                    break
            if chosen_idx is None or not pending:
                break

            route = pending.pop(chosen_idx)
            alias = route_alias(route)
            tried_aliases.add(alias)
            fam = model_family(route[1])
            active_cd = _load_cooldowns()
            has_cross_fallback = any(
                model_family(r[1]) != fam
                and model_family(r[1]) not in timed_out_families
                and route_alias(r) not in active_cd
                for r in pending
            )
            has_fallback = has_cross_fallback or bool(
                required_model
                and any(route_alias(r) not in active_cd for r in pending)
            )
            ctx = {
                "role": role,
                "live_path": live_path,
                "attempted": attempted,
                "system_prompt": sys_prompt,
                "user_prompt": safe_user_prompt,
                "has_cross_family_fallback": has_cross_fallback,
                "has_fallback_route": has_fallback,
                "required_model": required_model,
                "reasoning_effort": reasoning_effort,
                "skip_early_thinking_cut": bool(required_model and prior_length_truncated),
            }
            _publish_live(ctx, alias, time.time())
            tok = _INVOKE_CTX.set(ctx)
            call_started = time.monotonic()
            try:
                reply, receipt = _invoke_once(role, route, brief_text, ledger, timeout_sec)
            except _RouteFailoverError as exc:
                now = time.time()
                call_elapsed = round(time.monotonic() - call_started, 2)
                if exc.length_truncated:
                    prior_length_truncated = True
                if exc.cooldown_until > now:
                    record_cooldown(alias, exc.cooldown_until, str(exc))
                    if exc.cooldown_family and not required_model:
                        for sib in routes:
                            sib_alias = route_alias(sib)
                            if sib_alias != alias and model_family(sib[1]) == fam:
                                record_cooldown(
                                    sib_alias,
                                    exc.cooldown_until,
                                    f"同家族连带冷却 ({alias}): {str(exc)[:180]}",
                                )
                attempted.append(
                    {"alias": alias, "reason": str(exc)[:300], "elapsed_sec": call_elapsed}
                )
                if exc.timed_out:
                    if not required_model:
                        timed_out_families.add(fam)
                    timeout_retries += 1
                    if timeout_retries > max_timeout_retries:
                        break
                continue
            finally:
                _INVOKE_CTX.reset(tok)
                _release_provider_slot(slot_handle)
            receipt = dict(receipt)
            receipt.setdefault("elapsed_sec", round(time.monotonic() - call_started, 2))
            receipt["dispatch_elapsed_sec"] = round(time.monotonic() - dispatch_started, 2)
            receipt["fallback"] = bool(attempted) or alias != route_alias(ROUTES[role])
            if attempted:
                receipt["attempted"] = attempted
            if avoid_set and fam in avoid_set:
                receipt["same_family_review"] = True
            return reply, receipt
        summary = "；".join(f"{a['alias']} -> {a['reason']}" for a in attempted)
        cooldowns = _load_cooldowns()
        cooling = {route_alias(r): cooldowns[route_alias(r)]["until"]
                   for r in configured if route_alias(r) in cooldowns}
        remaining = [route_alias(r) for r in _eligible_pending(cooldowns)]
        if remaining:
            reason = f"{role} 本轮超时重试预算已用完，仍有 {len(remaining)} 条未试路由，保留冷却并 resume"
            action = "resume"
        elif len(cooling) == len(configured):
            reason = f"{role} 当前候选路由全部冷却，等待最早到期后 resume"
            action = "wait_until"
        else:
            reason = f"{role} 全部候选路由不可用，请检查 routes 与失败原因"
            action = "inspect_routes"
        raise RouteBlocked(
            f"{reason}（已依次尝试 {len(attempted)} 条）：{summary}",
            {"role": role, "required_model": required_model, "action": action,
             "attempted": attempted, "remaining": remaining, "cooldowns": cooling,
             "retry_at": min(cooling.values()) if cooling else None},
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


def dispatch(
    job,
    role,
    instruction,
    material,
    avoid_families=None,
    required_model=None,
    reasoning_effort=None,
    agent_workspace=None,
):
    """An orphaned model helper keeps its lock and publishes the same receipt."""
    import sys

    job.mkdir(parents=True, exist_ok=True)
    if not (job / "input.json").exists():
        payload = [role, instruction, material]
        if avoid_families or required_model or reasoning_effort or agent_workspace:
            opts = {
                "avoid_families": list(avoid_families or []),
                "required_model": required_model,
            }
            if reasoning_effort:
                opts["reasoning_effort"] = reasoning_effort
            if agent_workspace:
                opts["agent_workspace"] = agent_workspace
            payload.append(opts)
        on_disk(job / "input.json", payload)
    subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), str(job)],
        check=True,
        start_new_session=True,
        stdin=subprocess.DEVNULL,
    )
    result = json.loads((job / "result.json").read_text())
    if "error" in result:
        if "recovery" in result:
            raise RouteBlocked(result["error"], result["recovery"])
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
                        required_model=opts.get("required_model"),
                        reasoning_effort=opts.get("reasoning_effort"),
                        agent_workspace=opts.get("agent_workspace"),
                        live_path=job / "live.json",
                    )
                }
            else:
                result = {
                    "answer": invoke(
                        args[0], args[1], args[2], live_path=job / "live.json"
                    )
                }
        except RouteBlocked as exc:
            result = {"error": str(exc)[:1200], "recovery": exc.recovery}
        except Exception as exc:
            result = {"error": str(exc)[:1200]}
        on_disk(target, result)


if __name__ == "__main__":
    import sys

    run_job(Path(sys.argv[1]))

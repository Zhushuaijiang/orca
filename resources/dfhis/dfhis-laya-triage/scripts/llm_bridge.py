#!/usr/bin/env python3
"""
llm_bridge.py —— 把 Laya 的升级队列交给「任意 LLM」，并把效率压到最高
======================================================================

链路位置:  triage.py  →  escalate.jsonl  →  【llm_bridge.py】  →  llm.jsonl  →  merge.py

设计原则：本地 Laya 免费，大模型按 token 计费。所以每一分发出去的钱都必须买到东西。
本脚本把「一次 LLM 调用」的成本拆成六个可以独立压榨的维度：

  1. 少送    --pack            一个请求塞 N 条（省掉 N-1 份系统提示）
  2. 少 token --compress        丢掉概率字典/元数据，只留判别所需字段
  3. 不重复  --cache            内容哈希命中即复用，跨进程持久化
  4. 分档    --tiers            近似对的给小模型，真不确定的给强模型
  5. 瘦输出  --terse            短键名 + 硬长度上限，output token 砍一半
  6. 少重试  repair 只补发失败条目，不整包重来

外加两个工程保障：
  * 泄漏清洗：escalate.jsonl 里带 truth / rationale / template 字段，
    朴素实现会把答案直接塞进 prompt（又贵又泄漏）。默认全部剥离。
  * 成本预览：--dry-run 不花钱，先告诉你调用数 / token 估算 / 花费。

支持后端（零第三方依赖，纯 stdlib）：
  openai      任意 OpenAI 兼容 /chat/completions  → OpenAI / DeepSeek / Kimi /
              Qwen / 智谱 / SiliconFlow / OpenRouter / vLLM / SGLang /
              LM Studio / Ollama(/v1) / llama.cpp   ← 覆盖 90% 的场景
  anthropic   Claude /v1/messages
  gemini      Google generateContent
  ollama      Ollama 原生 /api/chat
  agent       不联网：产出 prompt 包，交给「当前会话里的 Agent」来答，再 --import 回收
  mock        不联网：用 Laya 自己的标签回填，仅用于验证流水线通不通

用法示例
--------
# 0) 先看要花多少钱（不发起任何调用）
python3 llm_bridge.py --dir triage-out --dry-run

# 1) 本地模型（LM Studio / Ollama），零成本
python3 llm_bridge.py --dir triage-out --provider openai \
    --base-url http://127.0.0.1:11434/v1 --api-key none --model qwen2.5:14b

# 2) 云端，分档 + 打包 + 缓存，跑完直接合并
python3 llm_bridge.py --dir triage-out --provider openai --model gpt-4o \
    --model-fast gpt-4o-mini --tier-threshold 0.5 --pack 12 --merge

# 3) 交给会话里的 Agent 答（无需 API key）
python3 llm_bridge.py --dir triage-out --provider agent
#    ↑ 产出 triage-out/llm_prompt.md，让 Agent 按它答成 triage-out/llm_answers.json
python3 llm_bridge.py --dir triage-out --import triage-out/llm_answers.json --merge
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib import error as urlerr
from urllib import request as urlreq

HERE = Path(__file__).resolve().parent

# ==========================================================================
# 基础工具
# ==========================================================================


def read_jsonl(p: Path) -> list:
    if not p.exists():
        return []
    out = []
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out


def write_jsonl(p: Path, rows: list) -> None:
    with open(p, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def dumps(o) -> str:
    return json.dumps(o, ensure_ascii=False)


def est_tokens(s: str) -> int:
    """粗略 token 估算。中日韩字符 ≈ 1/1.2 token，其它字符 ≈ 1/4 token。

    只用于 --dry-run 的成本预览；真实调用后若后端返回 usage 则以实际值为准。
    """
    if not s:
        return 0
    cjk = 0
    for ch in s:
        o = ord(ch)
        if 0x3400 <= o <= 0x9FFF or 0x3000 <= o <= 0x303F or 0xFF00 <= o <= 0xFFEF:
            cjk += 1
    return int(cjk / 1.2 + (len(s) - cjk) / 4 + 0.5)


def sha1(*parts: str) -> str:
    h = hashlib.sha1()
    for p in parts:
        h.update(str(p).encode("utf-8"))
        h.update(b"\x00")
    return h.hexdigest()[:16]


# ==========================================================================
# 泄漏清洗：这是最容易被忽略、后果最严重的一步
# ==========================================================================

# 这些键名一旦出现在送给大模型的载荷里，等于把答案写在题干旁边
LEAK_KEYS = {
    "truth", "label_truth", "gold", "golden", "answer", "expected", "target",
    "y", "gt", "ground_truth", "true_label", "expected_label",
    "rationale", "reason_truth", "explanation", "template", "tpl", "cluster",
    "cluster_id", "template_id", "batch", "batch_id", "truth_category",
}


def _strip_leaks(obj, depth: int = 0):
    """递归剔除泄漏字段（含大小写变体与常见前缀）。"""
    if depth > 4:
        return obj
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            kl = str(k).lower().strip()
            if kl in LEAK_KEYS or kl.startswith("truth") or kl.endswith("_truth"):
                continue
            if kl.endswith("_template") or kl.endswith("_rationale"):
                continue
            out[k] = _strip_leaks(v, depth + 1)
        return out
    if isinstance(obj, list):
        return [_strip_leaks(x, depth + 1) for x in obj]
    return obj


def sanitize(rec: dict, keep_prob: int = 2, max_text: int = 600) -> dict:
    """把一条 escalate 记录压成「判别所需的最小载荷」。

    保留: id / text / Laya 的初判标签 + 置信度 + top-k 概率 / 升级原因
    剔除: 真值、归因、模板簇标签、完整概率字典（7 个浮点全是 token 开销）
    """
    laya = rec.get("laya") or {}
    prior = {}
    for _name, a in laya.items():
        if not isinstance(a, dict):
            continue
        if "choice" in a:
            probs = a.get("probabilities") or {}
            top = sorted(probs.items(), key=lambda kv: -kv[1])[:max(1, keep_prob)]
            prior = {
                "label": a.get("choice"),
                "conf": a.get("confidence"),
                "top": [[k, round(float(v), 4)] for k, v in top],
            }
            break
        if "score" in a:
            prior = {"label": a.get("score"), "conf": a.get("confidence"), "top": []}
            break
        if "noul" in a:
            prior = {"label": bool(a.get("noul", 0) >= 0.5),
                     "conf": a.get("noul"), "top": []}
            break

    text = rec.get("text") or ""
    if isinstance(text, (dict, list)):
        text = dumps(text)
    text = str(text)
    if max_text and len(text) > max_text:
        text = text[:max_text] + "…"

    return _strip_leaks({
        "id": rec.get("id"),
        "text": text,
        "prior": prior,
        "reasons": rec.get("reasons") or [],
        "latency_ms": rec.get("latency_ms"),
    })


# ==========================================================================
# 标签集解析（决定输出空间，必须准确）
# ==========================================================================


def resolve_labels(args, esc: list, d: Path) -> list:
    """优先级: --labels > --labels-file > summary.json > 服务端 preset > escalate 概率键"""
    if args.labels:
        return [x.strip() for x in args.labels.split(",") if x.strip()]
    if args.labels_file:
        raw = json.loads(Path(args.labels_file).read_text(encoding="utf-8"))
        if isinstance(raw, list):
            return [str(x) for x in raw]
        for v in raw.values():
            if isinstance(v, list):
                return [str(x) for x in v]
    try:
        sm = json.loads((d / "summary.json").read_text(encoding="utf-8"))
        opts = []
        for _q, v in (sm.get("labels") or {}).items():
            opts += list(v)
        if opts:
            return sorted(set(opts))
    except Exception:  # noqa: BLE001
        pass
    try:
        base = args.base_url or "http://127.0.0.1:8760"
        if "/v1" in base:
            base = base.split("/v1")[0]
        with urlreq.urlopen(base.rstrip("/") + f"/presets/{args.preset}", timeout=5) as r:
            pr = json.loads(r.read().decode("utf-8"))
        for _f, spec in (pr.get("fields") or pr).items():
            if isinstance(spec, dict) and spec.get("type") == "choice" and spec.get("options"):
                return list(spec["options"])
    except Exception:  # noqa: BLE001
        pass
    # 最后兜底：Laya 输出里的概率键就是完整的选项集
    for r in esc:
        for _n, a in ((r.get("laya") or {}).items()):
            if isinstance(a, dict) and a.get("probabilities"):
                return sorted(a["probabilities"].keys())
    return []


# ==========================================================================
# prompt 构造
# ==========================================================================

SYS_ZH = """你是数据质量告警的复核员。每条告警都附有本地小模型 Laya 的初判标签与置信度
(0~1，越低越不确定，0 等于在乱猜)。

只输出 JSON，格式：{"items":[{"i":1,"v":"标签","c":0.9,"r":"一句话归因","a":"建议动作","h":false}]}

规则：
1. v 只能取以下之一：{labels}
2. 初判正确就沿用；错误就纠正。不要因为它是初判就盲从，也不要无理由推翻。
3. c 是你对自己结论的把握(0~1)，不要一律给高分。
4. r 不超过 20 字；a 不超过 25 字；h=true 表示必须人工确认（不可逆动作、金额/病人相关、拿不准）。
5. 逐条回答，i 必须与输入序号一一对应，不要增删条目，不要输出任何解释文字。"""

SYS_EN = """You review data-quality alerts. Each item carries a prior label and confidence
(0-1; lower = less certain, 0 = guessing) from a local small model called Laya.

Output JSON only: {"items":[{"i":1,"v":"LABEL","c":0.9,"r":"short cause","a":"suggested action","h":false}]}

Rules:
1. v must be one of: {labels}
2. Keep the prior if correct, correct it if wrong. Do not blindly follow it, nor overturn it without reason.
3. c is your own calibrated certainty (0-1); do not always use high values.
4. r <= 12 words; a <= 15 words; h=true means a human must confirm.
5. Answer every item; i must match the input index exactly. No prose, no extra items."""


def build_prompt(items: list, labels: list, lang: str = "zh", include_reasons: bool = False,
                 start: int = 1):
    """构造一个包的 prompt。

    start 是这一包第一条的**全局序号**（1 起）。必须用全局序号编号：
    模型只会原样回传它在题干里看到的数字，而回收侧是按全局序号对齐的。
    用包内局部序号会导致除第一包外全部「答不上」——这个坑踩过一次，别再改回去。
    """
    sys_prompt = (SYS_ZH if lang == "zh" else SYS_EN).replace("{labels}", ", ".join(labels))
    lines = []
    for i, it in enumerate(items, start):
        i = it.get("_gi", i)
        p = it.get("prior") or {}
        conf = p.get("conf")
        conf_s = f"{conf:.2f}" if isinstance(conf, (int, float)) else "?"
        head = f"{i}|初判={p.get('label')}({conf_s})"
        if include_reasons and it.get("reasons"):
            head += f"|原因={';'.join(str(x) for x in it['reasons'])}"
        lines.append(f"{head}|{it.get('text','')}")
    return sys_prompt, "\n".join(lines)


# ==========================================================================
# 打包 / 分档
# ==========================================================================


def make_packs(items: list, pack: int, max_chars: int):
    """把条目切成若干包。限制: 每包 <= pack 条，且包文本 <= max_chars 字符。"""
    packs, cur, cur_len = [], [], 0
    for it in items:
        one = len(it.get("text", "")) + 40
        if cur and (len(cur) >= pack or cur_len + one > max_chars):
            packs.append(cur)
            cur, cur_len = [], 0
        cur.append(it)
        cur_len += one
    if cur:
        packs.append(cur)
    return packs


# ==========================================================================
# 答案解析（宽容：模型不听话也要能救回来）
# ==========================================================================

_FENCE = re.compile(r"```(?:json)?\s*(.*?)```", re.S)


def _extract_json(raw: str):
    """从模型输出里挖出 JSON。依次尝试: 整体 → 代码块 → 首个 {...} → 首个 [...] → 行级 JSONL"""
    raw = (raw or "").strip()
    if not raw:
        return None
    cands = [raw]
    m = _FENCE.search(raw)
    if m:
        cands.append(m.group(1).strip())
    for open_c, close_c in (("{", "}"), ("[", "]")):
        i, j = raw.find(open_c), raw.rfind(close_c)
        if i >= 0 and j > i:
            cands.append(raw[i:j + 1])
    for c in cands:
        try:
            return json.loads(c)
        except Exception:  # noqa: BLE001
            continue
    rows = []
    for line in raw.splitlines():
        line = line.strip().rstrip(",")
        if line.startswith("{") and line.endswith("}"):
            try:
                rows.append(json.loads(line))
            except Exception:  # noqa: BLE001
                pass
    return rows or None


def _pick(d: dict, *names):
    for n in names:
        if n in d and d[n] not in (None, ""):
            return d[n]
    return None


def parse_answers(raw: str, allowed, labels: list):
    """解析一批答案。

    allowed 是这一批**允许出现的全局序号集合**（不是区间）。
    用集合而不是区间，是因为缓存命中会在序号里留下空洞，
    包内序号不连续时区间校验会静默丢掉条目。
    返回 (got, missing)：got 是 {序号: 结论}，missing 是 allowed 里没答上的序号。
    """
    allowed = set(allowed)
    data = _extract_json(raw)
    if data is None:
        return {}, sorted(allowed)
    if isinstance(data, dict):
        data = data.get("items") or data.get("results") or data.get("data") or []
    if not isinstance(data, list):
        return {}, sorted(allowed)

    got = {}
    for row in data:
        if not isinstance(row, dict):
            continue
        idx = _pick(row, "i", "index", "idx", "no", "序号", "id")
        v = _pick(row, "v", "verdict", "label", "choice", "category", "标签", "结论")
        if v is None:
            continue
        try:
            idx = int(idx)
        except (TypeError, ValueError):
            continue
        if idx not in allowed:
            continue
        # 标签必须落在闭集里；模型自造标签会被拒（宁缺勿错）
        v = str(v).strip()
        if labels and v not in labels:
            low = {x.lower(): x for x in labels}
            v = low.get(v.lower())
            if v is None:
                continue
        c = _pick(row, "c", "confidence", "conf", "把握")
        try:
            c = max(0.0, min(1.0, float(c)))
        except (TypeError, ValueError):
            c = None
        h = _pick(row, "h", "need_human", "human", "人工")
        if isinstance(h, str):
            h = h.strip().lower() in ("1", "true", "yes", "是", "y")
        got[idx] = {
            "verdict": v,
            "confidence": c,
            "root_cause": _pick(row, "r", "root_cause", "cause", "归因"),
            "action": _pick(row, "a", "action", "suggest", "动作"),
            "need_human": h,
        }
    return got, sorted(allowed - set(got))


# ==========================================================================
# 各种后端
# ==========================================================================


class LLMError(RuntimeError):
    pass


def http_json(url: str, payload, headers: dict, timeout: float = 120.0):
    body = dumps(payload).encode("utf-8")
    req = urlreq.Request(url, data=body, method="POST")
    req.add_header("Content-Type", "application/json")
    for k, v in headers.items():
        if v:
            req.add_header(k, v)
    try:
        with urlreq.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urlerr.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8")[:400]
        except Exception:  # noqa: BLE001
            pass
        raise LLMError(f"HTTP {e.code} {e.reason} :: {detail}") from None
    except Exception as e:  # noqa: BLE001
        raise LLMError(f"{type(e).__name__}: {e}") from None


def call_openai(cfg, system: str, user: str):
    url = cfg["base_url"].rstrip("/") + "/chat/completions"
    payload = {
        "model": cfg["model"],
        "messages": [{"role": "system", "content": system},
                     {"role": "user", "content": user}],
        "temperature": cfg["temperature"],
    }
    if cfg.get("json_mode"):
        payload["response_format"] = {"type": "json_object"}
    if cfg.get("max_tokens"):
        payload["max_tokens"] = cfg["max_tokens"]
    headers = {"Authorization": f"Bearer {cfg['api_key']}"} if cfg.get("api_key") else {}
    data = http_json(url, payload, headers, cfg["timeout"])
    try:
        txt = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise LLMError(f"响应结构异常: {dumps(data)[:300]}") from None
    usage = data.get("usage") or {}
    return txt, usage.get("prompt_tokens"), usage.get("completion_tokens")


def call_anthropic(cfg, system: str, user: str):
    url = cfg["base_url"].rstrip("/") + "/messages"
    payload = {
        "model": cfg["model"],
        "system": system,
        "max_tokens": cfg.get("max_tokens") or 4096,
        "temperature": cfg["temperature"],
        "messages": [{"role": "user", "content": user}],
    }
    headers = {"x-api-key": cfg.get("api_key") or "",
               "anthropic-version": "2023-06-01"}
    data = http_json(url, payload, headers, cfg["timeout"])
    parts = data.get("content") or []
    txt = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    usage = data.get("usage") or {}
    return txt, usage.get("input_tokens"), usage.get("output_tokens")


def call_gemini(cfg, system: str, user: str):
    key = cfg.get("api_key") or ""
    url = (cfg["base_url"].rstrip("/")
           + f"/models/{cfg['model']}:generateContent?key={key}")
    payload = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
        "generationConfig": {"temperature": cfg["temperature"],
                             "responseMimeType": "application/json"},
    }
    data = http_json(url, payload, {}, cfg["timeout"])
    try:
        txt = data["candidates"][0]["content"]["parts"][0]["text"]
    except (KeyError, IndexError, TypeError):
        raise LLMError(f"响应结构异常: {dumps(data)[:300]}") from None
    um = data.get("usageMetadata") or {}
    return txt, um.get("promptTokenCount"), um.get("candidatesTokenCount")


def call_ollama(cfg, system: str, user: str):
    url = cfg["base_url"].rstrip("/") + "/api/chat"
    payload = {
        "model": cfg["model"],
        "stream": False,
        "format": "json",
        "options": {"temperature": cfg["temperature"]},
        "messages": [{"role": "system", "content": system},
                     {"role": "user", "content": user}],
    }
    data = http_json(url, payload, {}, cfg["timeout"])
    txt = (data.get("message") or {}).get("content", "")
    return txt, data.get("prompt_eval_count"), data.get("eval_count")


def call_mock(cfg, system: str, user: str):
    """不联网。用题干里的初判标签回填 —— 只用来验证流水线是否通畅。"""
    items = []
    for line in user.splitlines():
        m = re.match(r"^(\d+)\|初判=(.*?)\(([\d.?]+)\)", line)
        if not m:
            continue
        idx, label, conf = m.group(1), m.group(2), m.group(3)
        try:
            c = float(conf)
        except ValueError:
            c = 0.5
        items.append({"i": int(idx), "v": label, "c": round(c, 3),
                      "r": "mock 回填，未真实推理", "a": "mock",
                      "h": c < 0.35})
    return dumps({"items": items}), None, None


PROVIDERS = {
    "openai": (call_openai, "https://api.openai.com/v1", "gpt-4o-mini"),
    "anthropic": (call_anthropic, "https://api.anthropic.com/v1", "claude-sonnet-4-5"),
    "gemini": (call_gemini, "https://generativelanguage.googleapis.com/v1beta", "gemini-2.0-flash"),
    "ollama": (call_ollama, "http://127.0.0.1:11434", "qwen2.5:14b"),
    "mock": (call_mock, "", "mock"),
}
ENV_KEY = {"openai": "OPENAI_API_KEY", "anthropic": "ANTHROPIC_API_KEY",
           "gemini": "GEMINI_API_KEY", "ollama": "OLLAMA_API_KEY"}


def make_cfg(args, model: str, base_url: str, json_mode: bool = True) -> dict:
    return {
        "model": model,
        "base_url": base_url,
        "api_key": args.api_key or os.environ.get(ENV_KEY.get(args.provider, ""), ""),
        "temperature": args.temperature,
        "timeout": args.timeout,
        "max_tokens": args.max_tokens,
        "json_mode": json_mode,
    }


# ==========================================================================
# 成本核算
# ==========================================================================


def cost_usd(tin: int, tout: int, pin: float, pout: float) -> float:
    return tin / 1e6 * pin + tout / 1e6 * pout


# ==========================================================================
# 主流程
# ==========================================================================


def main() -> None:
    ap = argparse.ArgumentParser(
        description="把 Laya 升级队列交给任意 LLM，并最大化效率",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", "-d", default="triage-out", help="triage.py 的输出目录")
    ap.add_argument("--provider", default="agent",
                    choices=["agent", "openai", "anthropic", "gemini", "ollama", "mock"],
                    help="agent=交给会话里的 Agent 答；openai=任意 OpenAI 兼容端点")
    ap.add_argument("--base-url", help="自定义端点（本地 vLLM/LM Studio/Ollama 用这个）")
    ap.add_argument("--api-key", help="不给则读环境变量 OPENAI_API_KEY 等")
    ap.add_argument("--model", help="主模型")
    ap.add_argument("--model-fast", help="分档：置信度较高时改用这个更便宜的模型")
    ap.add_argument("--tier-threshold", type=float, default=0.50,
                    help="prior.conf >= 此值走 --model-fast（默认 0.50）")
    ap.add_argument("--pack", type=int, default=10, help="每个请求塞多少条（默认 10）")
    ap.add_argument("--max-pack-chars", type=int, default=6000, help="单包字符上限")
    ap.add_argument("--keep-prob", type=int, default=2, help="保留 Laya 的 top-k 概率（默认 2）")
    ap.add_argument("--max-text", type=int, default=600, help="单条文本截断长度")
    ap.add_argument("--include-reasons", action="store_true", help="把升级原因也塞进 prompt")
    ap.add_argument("--lang", default="zh", choices=["zh", "en"])
    ap.add_argument("--labels", help="逗号分隔的标签集（覆盖自动推断）")
    ap.add_argument("--labels-file", help="标签集 JSON")
    ap.add_argument("--preset", default="data_quality_core", help="用于向服务端取标签集")
    ap.add_argument("--conf-threshold-note", type=float, default=None,
                    help="仅为对齐 triage 的阈值记录，不参与逻辑")
    ap.add_argument("--temperature", type=float, default=0.0)
    ap.add_argument("--max-tokens", type=int, default=4096)
    ap.add_argument("--timeout", type=float, default=180.0)
    ap.add_argument("--retries", type=int, default=2, help="解析失败时只补发失败条目")
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--context-revision", default="", help="Source/code/model revision; change it when evidence or an endpoint model changes")
    ap.add_argument("--cache", default="llm_cache.json", help="缓存文件名（空串关闭）")
    ap.add_argument("--no-cache", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="只做成本预览，不发起调用")
    ap.add_argument("--import", dest="import_path", help="回收 Agent/外部产出的答案文件")
    ap.add_argument("--merge", action="store_true", help="结束后自动跑 merge.py")
    ap.add_argument("--truth", help="透传给 merge.py 的真值文件")
    ap.add_argument("--limit", type=int, help="只处理前 N 条（试跑）")
    ap.add_argument("--price-in", type=float, default=0.0, help="主模型 输入 $/1M tok")
    ap.add_argument("--price-out", type=float, default=0.0, help="主模型 输出 $/1M tok")
    ap.add_argument("--price-in-fast", type=float, default=None)
    ap.add_argument("--price-out-fast", type=float, default=None)
    ap.add_argument("--fx", type=float, default=7.1, help="USD→CNY 汇率，仅用于展示")
    ap.add_argument("--baseline-output-tokens", type=int, default=120,
                    help="朴素实现每条的输出 token 假设（含理由与动作）")
    args = ap.parse_args()

    d = Path(args.dir)
    esc_raw = read_jsonl(d / "escalate.jsonl")
    if not esc_raw:
        print(f"[x] {d/'escalate.jsonl'} 不存在或为空。先跑 triage.py。")
        sys.exit(1)
    if args.limit:
        esc_raw = esc_raw[:args.limit]

    labels = resolve_labels(args, esc_raw, d)
    if not labels:
        print("[!] 没能推断出标签集：请用 --labels a,b,c 显式指定。")
        sys.exit(1)

    items = [sanitize(r, args.keep_prob, args.max_text) for r in esc_raw]
    for gi, it in enumerate(items, 1):
        it["_gi"] = gi          # 全局序号，回收时的对齐键
    n = len(items)

    # ---- 去重（缓存）：同文本 + 同初判 = 同一条，不必重复问
    cache_path = (d / args.cache) if (args.cache and not args.no_cache) else None
    cache = {}
    if cache_path and cache_path.exists():
        try:
            cache = json.loads(cache_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            cache = {}
    # Bind cache reuse to the actual prompt implementation and all inference knobs.
    # Old cache entries remain on disk but no longer match this namespace.
    labels_sig = sha1("bridge-cache-v2", HERE.joinpath("llm_bridge.py").read_text(),
                      dumps(labels), dumps({key: getattr(args, key, None) for key in (
                          "lang", "provider", "model", "model_fast", "base_url",
                          "tier_threshold", "pack", "max_pack_chars", "keep_prob",
                          "max_text", "include_reasons", "temperature", "max_tokens",
                          "context_revision")}))

    def ckey(it):
        return sha1(labels_sig, str(it.get("text")), dumps(it.get("prior")), dumps(it.get("reasons")))

    pending, hits = [], 0
    for it in items:
        k = ckey(it)
        if k in cache:
            it["_cache"] = cache[k]
            hits += 1
        else:
            pending.append(it)

    # ---- 分档：近似对的给小模型
    strong_model = args.model or PROVIDERS.get(args.provider, (None, "", "gpt-4o-mini"))[2]
    fast_model = args.model_fast
    tiers = {"strong": [], "fast": []}
    for it in pending:
        c = (it.get("prior") or {}).get("conf")
        if fast_model and isinstance(c, (int, float)) and c >= args.tier_threshold:
            tiers["fast"].append(it)
        else:
            tiers["strong"].append(it)

    base_url = args.base_url or PROVIDERS.get(args.provider, (None, "", ""))[1]

    plan = []
    for tier, lst in tiers.items():
        if not lst:
            continue
        model = fast_model if tier == "fast" else strong_model
        for pk in make_packs(lst, args.pack, args.max_pack_chars):
            plan.append({"tier": tier, "model": model, "items": pk,
                         "start": pk[0]["_gi"]})

    # ---- 成本预览 / 基线对比
    sysp_all, _ = build_prompt(items[:1], labels, args.lang, args.include_reasons)
    est_in = sum(est_tokens(sysp_all) + est_tokens(
        build_prompt(p["items"], labels, args.lang, args.include_reasons,
                     p["start"])[1])
        for p in plan)
    est_out = sum(60 + 18 * len(p["items"]) for p in plan)   # 短键 + 硬长度上限

    # 基线 = 朴素实现：逐条调用、不压缩、不缓存、不打包、不约束输出
    base_in = sum(est_tokens(sysp_all) + est_tokens(
        dumps(_UNSANITIZED(r)) ) for r in esc_raw)
    base_out = n * args.baseline_output_tokens
    base_calls = n

    pin, pout = args.price_in, args.price_out
    pin_f = args.price_in_fast if args.price_in_fast is not None else pin
    pout_f = args.price_out_fast if args.price_out_fast is not None else pout
    n_fast = sum(len(p["items"]) for p in plan if p["tier"] == "fast")
    n_strong = sum(len(p["items"]) for p in plan if p["tier"] == "strong")
    share_f = (n_fast / (n_fast + n_strong)) if (n_fast + n_strong) else 0
    _pin = pin * (1 - share_f) + pin_f * share_f
    _pout = pout * (1 - share_f) + pout_f * share_f
    base_cost = cost_usd(base_in, base_out, pin, pout)
    new_cost = cost_usd(est_in, est_out, _pin, _pout)

    def pct(a, b):
        return f"{(1 - a / b) * 100:5.1f}%" if b else "   n/a"

    if args.dry_run:
        print(f"\n{'='*66}\n  成本预览（未发起任何调用）\n{'='*66}")
        print(f"  标签集        {len(labels)} 类: {', '.join(labels)}")
        print(f"  升级条目      {n} 条")
        print(f"  缓存命中      {hits} 条（{hits/n:.1%}）→ 实际要问 {len(pending)} 条")
        if fast_model:
            print(f"  分档          strong {n_strong} 条 / fast {n_fast} 条"
                  f"（阈值 conf>={args.tier_threshold}）")
        else:
            print(f"  分档          未启用（给 --model-fast 才分档）")
        print(f"  打包          {len(plan)} 个请求，每包 ≤{args.pack} 条"
              f"（朴素实现要 {base_calls} 个请求）")
        print(f"\n  {'':<14}{'调用数':>10}{'输入 token':>14}{'输出 token':>14}{'成本$':>12}")
        print(f"  {'朴素实现':<12}{base_calls:>10}{base_in:>14}{base_out:>14}{base_cost:>12.4f}")
        print(f"  {'本脚本':<13}{len(plan):>10}{est_in:>14}{est_out:>14}{new_cost:>12.4f}")
        print(f"  {'省下':<13}{pct(len(plan), base_calls):>10}{pct(est_in, base_in):>14}"
              f"{pct(est_out, base_out):>14}{pct(new_cost, base_cost) if base_cost else '   n/a':>12}")
        if pin == 0:
            print("\n  （未给 --price-in/--price-out，成本按 0 计。"
                  "例：--price-in 2.5 --price-out 10 表示 $2.5/$10 每百万 token）")
        print(f"\n  真实调用请去掉 --dry-run。")
        return

    # ---- 回收模式：外部（Agent / 人工 / 别的工具）已经答好了
    if args.import_path:
        raw = Path(args.import_path).read_text(encoding="utf-8")
        got, missing = parse_answers(raw, {it["_gi"] for it in items}, labels)
        rows = []
        usable = 0
        from_cache = 0
        still_missing = []
        for it in items:
            g = got.get(it["_gi"])
            if g:
                usable += 1
            elif it.get("_cache"):
                g = it["_cache"]
                usable += 1
                from_cache += 1
            else:
                still_missing.append(it["_gi"])
                continue
            rows.append({"id": it.get("id"), **{k: v for k, v in g.items() if v is not None},
                         "source": "llm"})
        write_jsonl(d / "llm.jsonl", rows)

        # 回收的结论同样入缓存：Agent/人工作答也是一种"外部模型调用"，
        # 同批数据重跑时应当零成本。缓存键含 provider，不会与 API 模式的缓存互相污染。
        if cache_path:
            for it in items:
                g = got.get(it["_gi"])
                if g:
                    cache[ckey(it)] = g
            try:
                cache_path.write_text(dumps(cache), encoding="utf-8")
            except Exception:  # noqa: BLE001
                pass

        rep = {"mode": "import", "imported": len(rows), "usable": usable,
               "answered_directly": usable - from_cache, "filled_from_cache": from_cache,
               "escalated": n, "still_missing": len(still_missing), "labels": labels,
               "coverage": round(usable / n, 4) if n else 0}
        (d / "llm_bridge_report.json").write_text(
            dumps(rep) + "\n", encoding="utf-8")
        print(f"回收 {len(rows)} 条结论 → {d/'llm.jsonl'}"
              + (f"（其中 {from_cache} 条由缓存补齐）" if from_cache else ""))
        if still_missing:
            print(f"  ⚠ 有 {len(still_missing)} 条没答上且缓存里也没有（序号 "
                  f"{still_missing[:12]}{'…' if len(still_missing) > 12 else ''}），"
                  f"它们在 final.jsonl 里会是 pending")
        if args.merge:
            run_merge(args, d)
        return

    # ---- Agent 交付模式：把 prompt 包写出来，由会话里的模型来答
    if args.provider == "agent":
        lines = ["# 待复核的升级队列（Laya 升级给大模型）", "",
                 f"共 **{n}** 条，标签集 {len(labels)} 类：`{', '.join(labels)}`", "",
                 "请按下面的 prompt 逐条给出结论，写成一个 JSON 数组保存到 "
                 f"`{d}/llm_answers.json`，然后跑：", "",
                 "```bash", f"python3 llm_bridge.py --dir {d} "
                 f"--import {d}/llm_answers.json --merge", "```", "", "---", ""]
        todo = []
        for pi, p in enumerate(plan, 1):
            sysp, userp = build_prompt(p["items"], labels, args.lang,
                                       args.include_reasons, p["start"])
            lines += [f"## 包 {pi} / {len(plan)}　（{len(p['items'])} 条，序号 "
                      f"{p['start']}~{p['start']+len(p['items'])-1}，{p['tier']}）",
                      "", "**system**：", "", "```text", sysp, "```", "",
                      "**user**：", "", "```text", userp, "```", ""]
            for it in p["items"]:
                todo.append({"i": it["_gi"], "id": it.get("id")})
        (d / "llm_prompt.md").write_text("\n".join(lines), encoding="utf-8")
        (d / "llm_todo.json").write_text(
            dumps({"n": n, "labels": labels, "items": todo}) + "\n", encoding="utf-8")
        rep = {"mode": "agent-handoff", "escalated": n, "packs": len(plan),
               "prompt_file": str(d / "llm_prompt.md"), "labels": labels,
               "est_input_tokens": est_in, "est_output_tokens": est_out,
               "cache_hits": hits}
        (d / "llm_bridge_report.json").write_text(dumps(rep) + "\n", encoding="utf-8")
        print(f"已生成 prompt 包 → {d/'llm_prompt.md'}（{len(plan)} 包 / {n} 条）")
        print(f"请让模型按它作答，保存为 {d/'llm_answers.json'}，再执行：")
        print(f"  python3 llm_bridge.py --dir {d} --import {d/'llm_answers.json'} --merge")
        return

    # ---- 正常模式：真实调用
    fn = PROVIDERS[args.provider][0]
    t0 = time.time()
    results = {}
    for it in items:
        if it.get("_cache"):
            results[it["id"]] = dict(it["_cache"], source="cache")
    for it in pending:
        results.setdefault(it["id"], None)

    def run_pack(pack):
        sysp, userp = build_prompt(pack["items"], labels, args.lang,
                                   args.include_reasons, pack["start"])
        cfg = make_cfg(args, pack["model"], base_url,
                       json_mode=(args.provider in ("openai", "ollama")))
        last = None
        for attempt in range(args.retries + 1):
            try:
                txt, ti, to = fn(cfg, sysp, userp)
                return pack, txt, ti, to, None
            except Exception as e:  # noqa: BLE001
                last = e
                if attempt < args.retries:
                    time.sleep(0.6 * (attempt + 1))
        return pack, "", 0, 0, last

    usage_in = usage_out = 0
    ok = 0
    with cf.ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as ex:
        futs = {ex.submit(run_pack, p): p for p in plan}
        for fut in cf.as_completed(futs):
            pack, txt, ti, to, err = fut.result()
            allowed = {it["_gi"] for it in pack["items"]}
            got, missing = parse_answers(txt, allowed, labels)
            for it in pack["items"]:
                if it["_gi"] in got:
                    results[it["id"]] = dict(got[it["_gi"]], source="llm")
            usage_in += ti or est_tokens(txt)
            usage_out += to or est_tokens(txt)
            ok += len(allowed) - len(missing)
            if err:
                print(f"  ✗ 包失败（{len(pack['items'])} 条）: {err}")
            elif missing:
                print(f"  ⚠ 包内 {len(missing)} 条未作答（序号 {missing[:8]}"
                      f"{'…' if len(missing) > 8 else ''}）")

    rows = []
    for it in items:
        r = results.get(it.get("id"))
        if not r:
            continue
        rows.append({"id": it.get("id"), **{k: v for k, v in r.items()
                                            if k in ("verdict", "confidence",
                                                     "root_cause", "action",
                                                     "need_human") and v is not None},
                     "source": r.get("source", "llm")})
    write_jsonl(d / "llm.jsonl", rows)

    # 回写缓存
    if cache_path:
        for it in items:
            r = results.get(it.get("id"))
            if r and r.get("source") == "llm":
                g = {k: v for k, v in r.items() if k != "source"}
                cache[ckey(it)] = g
        try:
            cache_path.write_text(dumps(cache), encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass

    wall = time.time() - t0
    answered = len(rows)
    rep = {
        "mode": "api", "provider": args.provider, "model": strong_model,
        "model_fast": fast_model, "labels": labels,
        "escalated": n, "answered": answered,
        "answered_by_cache": hits,
        "coverage": round(answered / n, 4) if n else 0,
        "requests": len(plan), "requests_failed": (0 if ok == len(pending) else None),
        "pack": args.pack, "wall_s": round(wall, 2),
        "usage": {"input_tokens": usage_in, "output_tokens": usage_out,
                  "estimated": usage_in == 0},
        "cost_usd": round(cost_usd(usage_in, usage_out, _pin, _pout), 6),
        "cost_cny": round(cost_usd(usage_in, usage_out, _pin, _pout) * args.fx, 4),
        "baseline": {"requests": base_calls, "input_tokens": base_in,
                     "output_tokens": base_out,
                     "cost_usd": round(base_cost, 6),
                     "assumption": f"逐条调用 + 整条记录入 prompt + "
                                   f"输出 {args.baseline_output_tokens} tok/条"},
        "saved": {
            "requests": f"{(1 - len(plan)/base_calls)*100:.1f}%" if base_calls else None,
            "input_tokens": f"{(1 - usage_in/base_in)*100:.1f}%" if base_in else None,
        },
        "leak_guard": "已剥离 truth/rationale/template 等字段",
    }
    (d / "llm_bridge_report.json").write_text(
        json.dumps(rep, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"\n完成：{answered}/{n} 条（缓存 {hits} 条）　用时 {wall:.1f}s　"
          f"{len(plan)} 个请求")
    if base_cost:
        c = rep["cost_usd"]
        print(f"  成本 ${c:.4f}（≈¥{rep['cost_cny']:.3f}）　"
              f"朴素实现 ${base_cost:.4f}　省 {(1-c/base_cost)*100:.1f}%")
    print(f"  结论 → {d/'llm.jsonl'}")
    print(f"  报告 → {d/'llm_bridge_report.json'}")
    if answered < n:
        print(f"  ⚠ {n-answered} 条没有拿到结论，会在 final.jsonl 里显示为 pending")

    if args.merge:
        run_merge(args, d)


def _UNSANITIZED(r: dict) -> dict:
    """朴素实现会把整条记录塞进 prompt —— 这里复现它的体积（含泄漏字段）。"""
    return r


def run_merge(args, d: Path) -> None:
    cmd = [sys.executable, str(HERE / "merge.py"), "--dir", str(d)]
    if args.truth:
        cmd += ["--truth", args.truth]
    print(f"\n→ merge.py {' '.join(cmd[2:])}")
    subprocess.run(cmd, check=False)


if __name__ == "__main__":
    main()

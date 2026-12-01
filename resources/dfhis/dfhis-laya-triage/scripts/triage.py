#!/usr/bin/env python3
"""
Laya 前置分诊 —— 批量、去重、按实测校准的阈值分流
====================================================
把海量条目分流成「自动采用」与「升级给大模型」，只让少数疑难调用大模型。

相对上一版的三处改动，全部有实测支撑（见 README）：

1. **走批量接口** `/decide/batch`
   `system_one` 把 batch 维度写死成 1，服务端已用 `laya_batch` 打开。
   实测 chunk=16~32 时约 1.8~2x 吞吐（摊薄前向固定开销）。

2. **默认只问 category，阈值默认 0.60**
   240 条实测：data_quality 的 4 个字段里只有 category 有分辨力
   （conf 命中 0.734 vs 未命中 0.354）；severity 完全无区分、另两个 noul
   信号极弱。少问 3 个问题 ≈ 再省一半以上时间，且 category 结果完全不变
   （实测 Q=1/2/3 与 Q=4 逐条逐字段一致，conf 零漂移）。
   阈值 0.60 是「自动精度 ≥ 90%」的工作点。

3. **精确去重**
   同一文本必然得到同一结果（模型确定性），所以相同文本只推理一次。
   规则引擎产出的告警模板化程度高时，这一项能把推理量直接砍掉一半以上。

用法:
  triage.py --input alerts.jsonl --out triage-out
  triage.py --input alerts.csv --field alert --preset data_quality     # 全量 4 问
  triage.py --input alerts.jsonl --preset agent_guard --model english
  cat alerts.jsonl | triage.py --out triage-out

大模型那一步由调用本脚本的 Agent 完成：读 escalate.jsonl，逐条分析，
把结论写进 llm.jsonl，再用 merge.py 合并（本脚本只做本地分诊）。
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE = os.environ.get("LAYA_BASE", "http://127.0.0.1:8760").rstrip("/")
TIMEOUT = int(os.environ.get("LAYA_TIMEOUT", "600"))

_batch_ok = True          # /decide/batch 是否可用；不可用则静默回退逐条

# 组合 state 时排除的键。这些不是「上下文」：id 类字段对判断无用，
# truth/label 之类若混进去等于把答案喂给模型，评测会虚高到离谱。
COMPOSE_BLOCKLIST = {
    "id", "uid", "row_id", "idx", "index", "_id",
    "truth", "label", "verdict", "rationale", "reason", "answer",
    "prediction", "pred", "score", "meta", "created_at", "updated_at",
}


def call(path: str, payload: dict, timeout: int = TIMEOUT) -> dict:
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def call_ok(path: str, payload: dict, timeout: int = TIMEOUT):
    """调用并区分「服务不可达」与「接口不存在」。"""
    try:
        return call(path, payload, timeout), None
    except urllib.error.HTTPError as e:
        if e.code in (404, 405):
            return None, "unsupported"
        return None, f"HTTP {e.code}"
    except urllib.error.URLError as e:
        sys.exit(f"连不上 Laya 服务 {BASE} —— {e.reason}\n"
                 f"先启动：~/Desktop/启动Laya服务.command  （或 ./service.sh start）")
    except Exception as e:  # noqa: BLE001
        return None, f"{type(e).__name__}: {e}"


def get_json(path: str, timeout: int = 30):
    """GET 请求（无 body）。注意别复用 call()，它总是带 payload。"""
    req = urllib.request.Request(BASE + path)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


# ---------------------------------------------------------------- 输入
def load_items(args) -> list:
    """读取输入，并在推理前做标签泄漏预检。"""
    if args.input == "-" or not args.input:
        raw = sys.stdin.read()
        fmt = args.format
        if fmt == "auto":
            fmt = "jsonl" if raw.lstrip().startswith("{") else "lines"
    else:
        p = Path(args.input)
        if not p.exists():
            sys.exit(f"找不到输入文件 {p}")
        raw = p.read_text(encoding="utf-8")
        fmt = args.format
        if fmt == "auto":
            fmt = {"json": "json", "jsonl": "jsonl",
                   "csv": "csv"}.get(p.suffix.lstrip("."), "lines")

    records = _records(raw, fmt)
    guess = args.field or _guess_field(records)
    compose = args.compose.split(",") if getattr(args, "compose", None) else None
    exclude = set(x for x in (args.exclude or "").split(",") if x)

    # 候选字段：显式 --compose 优先，否则取行内所有标量字段
    keys = compose or [k for r in records[:50] for k in r
                       if k not in COMPOSE_BLOCKLIST
                       and not str(k).startswith("_")
                       and _is_scalar(r[k])]
    keys = [k for k in dict.fromkeys(keys) if k not in exclude]

    # ---- 泄漏预检：把与真值一一对应的列拦下来
    # 主字段（待判断的正文）天然是「每条不同」的，纯度必然接近 1，
    # 那不是泄漏而是输入本身，必须排除在检测之外，否则会被全部拦掉。
    if args.truth and records:
        candidates = [k for k in keys if k != guess]
        rep = leak_report(records, args.truth_field, candidates,
                          args.leak_threshold)
        bad = [r["field"] for r in rep["leaking"]]
        if bad:
            if args.allow_leak:
                print(f"  ⚠ 泄漏字段 {bad} 已按要求保留"
                      f"（评测数字将虚高，不可用于上线判断）")
            else:
                print(f"  ⚠ 检出标签泄漏字段 {bad}：取值与真值一一对应，"
                      f"已自动排除")
                print(f"    拼进 state 等于把答案喂给模型。如确认无害，"
                      f"用 --allow-leak 强制保留。")
                exclude |= set(bad)
        keys = [k for k in keys if k not in exclude]
        print(f"  组合字段   {keys or '（仅主字段）'}")

    return parse(raw, fmt, args.field, compose, args.no_compose, exclude)


def _records(raw: str, fmt: str):
    """把输入解析成原始 dict 列表（仅用于泄漏预检；lines 格式返回空表）。"""
    try:
        if fmt == "json":
            data = json.loads(raw)
            if isinstance(data, dict):
                data = data.get("items") or data.get("rows") or list(data.values())
            return [x for x in data if isinstance(x, dict)]
        if fmt == "jsonl":
            return [json.loads(l) for l in raw.splitlines() if l.strip()]
        if fmt == "csv":
            return list(csv.DictReader(raw.splitlines()))
    except Exception:  # noqa: BLE001
        return []
    return []


def _guess_field(records) -> str | None:
    for r in records[:20]:
        for k in ("text", "alert", "content", "message", "input", "question"):
            if k in r:
                return k
    return None


def parse(raw: str, fmt: str, field: str | None, compose=None,
          no_compose: bool = False, exclude=None) -> list:
    raw = raw.strip()
    if not raw:
        sys.exit("输入为空")
    ex = exclude or set()

    if fmt == "json":
        data = json.loads(raw)
        if isinstance(data, dict):
            data = data.get("items") or data.get("rows") or list(data.values())
        return [_norm(x, field, compose, no_compose, ex) for x in data]

    if fmt == "jsonl":
        out = []
        for line in raw.splitlines():
            line = line.strip()
            if line:
                out.append(_norm(json.loads(line), field, compose, no_compose, ex))
        return out

    if fmt == "csv":
        rows = list(csv.DictReader(raw.splitlines()))
        return [_norm(r, field, compose, no_compose, ex) for r in rows]

    return [_norm(line.strip(), field, compose, no_compose, ex)
            for line in raw.splitlines() if line.strip()]


def _norm(obj, field: str | None, compose=None, no_compose: bool = False,
          exclude=None) -> dict:
    """统一成 {'id':..., 'text':..., 'meta':...}

    text 的构造方式直接影响 conf 分布，进而决定阈值是否可搬用：
    实测（240 条）只喂 alert 时 conf 均值 0.480、≥0.6 占 34.6%；
    补上 view/column 上下文后升到 0.586、≥0.6 占 47.9%，而精度不变（≈91%）。
    所以默认把行内其它标量字段一起组合进 state，而不是只取一列。
    """
    if isinstance(obj, str):
        return {"id": None, "text": obj, "meta": {}}
    if not isinstance(obj, dict):
        return {"id": None, "text": json.dumps(obj, ensure_ascii=False), "meta": {}}

    ex = exclude or set()
    keys = compose or [k for k in obj
                       if k not in COMPOSE_BLOCKLIST
                       and k not in ex
                       and not str(k).startswith("_")
                       and _is_scalar(obj[k])]
    keys = [k for k in keys if k not in ex]
    primary = field or next((k for k in ("text", "alert", "content", "message",
                                         "input", "question") if k in obj), None)

    if no_compose:
        text = obj.get(primary) if primary else obj
    else:
        # 主字段放最后：与实测最优的排布一致（view/column 在前，alert 在后）
        ctx = [k for k in keys if k != primary and k in obj]
        parts = [f"{k}={obj[k]}" for k in ctx]
        if primary and primary in obj:
            parts.append(f"{primary}={obj[primary]}")
        text = " ".join(parts) if parts else obj

    return {
        "id": obj.get("id") or obj.get("uid") or obj.get("row_id"),
        "text": text if isinstance(text, str) else json.dumps(text, ensure_ascii=False),
        "meta": obj,
    }


def _is_scalar(v) -> bool:
    """能安全拼进 state 的值类型。dict/list 是嵌套结构，拼进去只会变噪声。"""
    return isinstance(v, (str, int, float, bool))


# ---------------------------------------------------------------- 泄漏预检
def leak_report(rows: list, truth_field: str | None, keys: list,
                threshold: float = 0.98) -> dict:
    """检查候选字段是否与真值一一对应（标签泄漏）。

    为什么必须做：把「与答案等价」的列拼进 state，模型等于在旁边看到了答案，
    评测会虚高到很好看，但上线后立刻崩。这类列通常来自数据集构造过程
    （簇标签、批次号、生成模板），在真实数据里也可能来自上游 ETL 的派生列。

    纯度 = Σ_取值 max_类别数 / 总数。纯度 1.0 表示该列的每个取值只对应一个类别。
    单值列（如某批次号全相同）没有区分力，不算泄漏，会被跳过。
    """
    if not rows or not keys:
        return {"checked": [], "leaking": [], "skipped": "无真值或无候选字段"}

    def truth_of(r):
        parts = str(r.get(truth_field, "")).strip() if truth_field else ""
        if parts:
            return parts
        t = r.get("truth", r)
        if isinstance(t, dict):
            for k in TRUTH_KEYS_FOR_LEAK:
                if k in t:
                    return str(t[k])
            return None
        return str(t) if t is not None else None

    checked, leaking = [], []
    for k in keys:
        pairs = [(str(r.get(k)), truth_of(r)) for r in rows
                 if k in r and truth_of(r) is not None]
        if not pairs:
            continue
        vals = {v for v, _ in pairs}
        if len(vals) < 2:            # 单值列无区分力，不是泄漏
            checked.append({"field": k, "values": 1, "purity": None,
                            "note": "取值单一，无区分力"})
            continue
        by: dict = {}
        for v, t in pairs:
            by.setdefault(v, {})
            by[v][t] = by[v].get(t, 0) + 1
        pure = sum(max(c.values()) for c in by.values()) / len(pairs)
        rec = {"field": k, "values": len(vals), "purity": round(pure, 4)}
        if pure >= threshold:
            rec["note"] = "取值与真值几乎一一对应 —— 拼进 state 等于泄漏答案"
            leaking.append(rec)
        checked.append(rec)
    return {"checked": checked, "leaking": leaking}


TRUTH_KEYS_FOR_LEAK = ("category", "verdict", "label", "intent", "class")


# ---------------------------------------------------------------- 分流判定
def pick_confidence(answers: dict):
    """取第一个 choice 字段的 confidence（= 归一化香农熵 1 - H(p)/log k）。"""
    for _name, a in answers.items():
        if isinstance(a, dict) and "choice" in a:
            return a.get("confidence"), a.get("choice")
    return None, None


def decide_route(conf, conf_th):
    reasons = []
    if isinstance(conf, bool) or not isinstance(conf, (int, float)) or not math.isfinite(conf) or not 0 <= conf <= 1:
        reasons.append("无有效 choice 置信度，升级复核")
    elif conf < conf_th:
        reasons.append(f"置信度 {conf:.3f} < {conf_th}")
    return ("auto" if not reasons else "escalate"), reasons


# ---------------------------------------------------------------- main
def main() -> None:
    global _batch_ok
    ap = argparse.ArgumentParser(
        description="Laya 前置分诊（批量 + 去重）：分流「自动采用」与「升级给大模型」",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("--input", "-i", default="-", help="输入文件，或 - 读 stdin")
    ap.add_argument("--format", default="auto", choices=["auto", "jsonl", "json", "csv", "lines"])
    ap.add_argument("--field", help="主字段（默认自动猜 text/alert/content…）")
    ap.add_argument("--compose", help="显式指定要拼进 state 的字段，逗号分隔"
                                      "（默认：主字段 + 行内其它标量字段）")
    ap.add_argument("--no-compose", action="store_true",
                    help="只用主字段，不拼上下文（与旧版行为一致）")
    ap.add_argument("--exclude", help="组合时排除的字段，逗号分隔")
    ap.add_argument("--truth", help="可选：真值 jsonl。仅用于推理前的标签泄漏预检")
    ap.add_argument("--truth-field", help="真值是 dict 时取哪个键")
    ap.add_argument("--leak-threshold", type=float, default=0.98,
                    help="纯度≥该值即判定为泄漏字段（默认 0.98）")
    ap.add_argument("--allow-leak", action="store_true",
                    help="即使检出泄漏也保留该字段（评测数字会虚高，慎用）")
    ap.add_argument("--preset", default="data_quality_core",
                    choices=["data_quality_core", "data_quality", "agent_guard"],
                    help="data_quality_core=只问 category（实测最优）；"
                         "data_quality=全量 4 问；agent_guard=Agent 工具调用守卫")
    ap.add_argument("--questions", help="自定义问题定义 JSON 文件（优先级高于 preset）")
    ap.add_argument("--model", default="multilingual",
                    choices=["english", "multilingual", "typed-decisions"],
                    help="中文场景必须用 multilingual")
    ap.add_argument("--temperature", type=float, help="温度缩放，<1 尖锐化 >1 压平")
    ap.add_argument("--conf-threshold", type=float, default=0.60,
                    help="低于此置信度则升级。0.60 ≈ 自动精度 90%%（240 条实测）")
    ap.add_argument("--gate-field",
                    help="附加门控字段（如 needs_human）。注意：240 条实测该字段信号极弱，"
                         "默认不启用；启用后其判定会参与升级")
    ap.add_argument("--gate-threshold", type=float, default=0.30)
    ap.add_argument("--chunk", type=int, default=32,
                    help="单次前向塞多少条。实测 16~32 为平台期")
    ap.add_argument("--batch-size", type=int, default=512, help="每次 HTTP 请求传多少条")
    ap.add_argument("--amp", action="store_true", help="fp16（MPS 实测无收益，仅 CUDA 值得试）")
    ap.add_argument("--no-dedup", action="store_true", help="关闭精确去重")
    ap.add_argument("--out", "-o", default="triage-out", help="输出目录")
    ap.add_argument("--limit", type=int, help="只处理前 N 条（试跑用）")
    args = ap.parse_args()
    if not math.isfinite(args.conf_threshold) or not 0 <= args.conf_threshold <= 1:
        ap.error("conf-threshold must be finite and between 0 and 1")
    if args.batch_size < 1 or args.chunk < 1:
        ap.error("batch-size and chunk must be positive")
    if not math.isfinite(args.gate_threshold) or not 0 <= args.gate_threshold <= 1:
        ap.error("gate-threshold must be finite and between 0 and 1")

    items = load_items(args)
    if args.limit:
        items = items[: args.limit]
    if not items:
        sys.exit("没有可处理的条目")

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    questions = None
    if args.questions:
        questions = json.loads(Path(args.questions).read_text(encoding="utf-8"))

    # ---- 记下合法标签集，供 merge.py 判定「真值是否落在选项集合内」
    labels: dict = {}
    if questions:
        labels = {qid: list(s.get("criteria", {}).keys())
                  for qid, s in questions.items()
                  if isinstance(s, dict) and s.get("type") == "choice"}
    else:
        try:
            pr = get_json(f"/presets/{args.preset}")
            labels = pr.get("choice_fields", {})
        except Exception as e:  # noqa: BLE001
            # 服务端没这个端点（旧版）不影响分诊，但要说明白，
            # 否则下游诊断会静默失去「真值是否在选项集内」的检查。
            print(f"  ⚠ 无法从服务端取得预设选项集（{type(e).__name__}）："
                  f"下游将跳过「真值是否落在选项集内」的检查")

    # ---- 精确去重（同文本必然同结果，模型是确定性的）
    if args.no_dedup:
        uniq_texts = [it["text"] for it in items]
        idx_map = list(range(len(items)))
    else:
        seen: dict = {}
        uniq_texts = []
        idx_map = []
        for it in items:
            t = it["text"]
            if t not in seen:
                seen[t] = len(uniq_texts)
                uniq_texts.append(t)
            idx_map.append(seen[t])

    total = len(items)
    n_uniq = len(uniq_texts)
    dedup_saved = total - n_uniq

    print(f"Laya 分诊：{total} 条（去重后 {n_uniq} 条，省 {dedup_saved} 次推理）")
    print(f"  model={args.model}  preset={args.questions or args.preset}  "
          f"chunk={args.chunk}  amp={args.amp}")
    _prev = uniq_texts[0]
    print(f"  state 示例：{_prev[:110]}{'…' if len(_prev) > 110 else ''}")
    print(f"  分流规则：confidence ≥ {args.conf_threshold} → 自动采用")
    if args.gate_field:
        print(f"  ⚠ 附加门控 {args.gate_field} ≥ {args.gate_threshold} → 升级"
              f"（该字段出厂信号弱，请先用自己的留出集验证）")
    print("-" * 70)

    # ---- 推理（批量，按 batch_size 切 HTTP 请求）
    t_start = time.perf_counter()
    results = []
    t_load = None
    n_req = 0
    for i in range(0, n_uniq, args.batch_size):
        block = uniq_texts[i:i + args.batch_size]
        payload = {
            "states": block,
            "model": args.model,
            "chunk": args.chunk,
            "amp": args.amp,
        }
        if questions:
            payload["questions"] = questions
        else:
            payload["preset"] = args.preset
        if args.temperature is not None:
            payload["temperature"] = args.temperature

        if _batch_ok:
            res, err = call_ok("/decide/batch", payload)
            if err == "unsupported":
                print("  服务端不支持 /decide/batch，回退逐条调用"
                      "（升级服务端可提速约 2x）")
                _batch_ok = False
            elif err:
                sys.exit(f"批量推理失败：{err}")
        if not _batch_ok:
            # 回退路径：逐条打 /decide
            outs = []
            for st in block:
                one = dict(payload)
                one.pop("states", None)
                one["state"] = st
                r2, e2 = call_ok("/decide", one)
                if r2 is None:
                    sys.exit(f"逐条推理失败：{e2}")
                outs.append(r2)
            res = {"results": outs}

        if not isinstance(res, dict) or not isinstance(res.get("results"), list) or len(res["results"]) != len(block):
            sys.exit("批量响应条数不符，禁止错位分流")
        results.extend(res["results"])
        n_req += 1
        done = min(i + args.batch_size, n_uniq)
        if n_uniq > args.batch_size:
            print(f"  {done:>6}/{n_uniq}")
        if t_load is None and res.get("model_load_ms"):
            t_load = res["model_load_ms"]

    wall = time.perf_counter() - t_start
    # 首次调用会带上一次性的模型加载耗时（几十秒），必须剔出去：
    # 否则「吞吐」反映的是冷启动，不是真实处理能力。服务端已把这段单独
    # 报在 model_load_ms 里，这里据此还原纯推理耗时。
    startup_s = (t_load or 0.0) / 1000.0
    elapsed = max(1e-9, wall - startup_s)

    # ---- 分流
    auto, esc = [], []
    for i, item in enumerate(items):
        r = results[idx_map[i]]
        answers = r.get("answers", {})
        conf, pick = pick_confidence(answers)
        route, reasons = decide_route(conf, args.conf_threshold)
        legal = {label for options in labels.values() for label in options}
        if legal and pick not in legal:
            route = "escalate"
            reasons.append("choice 不在声明的标签集合中")

        if args.gate_field:
            g = answers.get(args.gate_field)
            if isinstance(g, dict) and "noul" in g:
                score = g["noul"]
                if isinstance(score, bool) or not isinstance(score, (int, float)) or not math.isfinite(score) or not 0 <= score <= 1:
                    route = "escalate"
                    reasons.append("门控字段不是有效分数")
                elif score >= args.gate_threshold:
                    route = "escalate"
                    reasons.append(f"{args.gate_field}={score:.3f} ≥ {args.gate_threshold}，需人工")
            else:
                route = "escalate"
                reasons.append(f"缺少门控字段 {args.gate_field}")

        rec = {
            "id": item["id"], "text": item["text"], "route": route,
            "confidence": conf, "label": pick, "reasons": reasons,
            "laya": answers,
            "latency_ms": round(elapsed / max(1, n_uniq) * 1000, 2),
            "meta": item["meta"],
        }
        (auto if route == "auto" else esc).append(rec)

    def dump(name, rows):
        with open(out_dir / name, "w", encoding="utf-8") as f:
            for r in rows:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")

    dump("auto.jsonl", auto)
    dump("escalate.jsonl", esc)

    auto_rate = len(auto) / total if total else 0
    summary = {
        "total": total,
        "unique": n_uniq,
        "dedup_saved": dedup_saved,
        "dedup_rate": round(dedup_saved / total, 4) if total else 0,
        "auto": len(auto),
        "escalate": len(esc),
        "auto_rate": round(auto_rate, 4),
        "model": args.model,
        "preset": args.questions or args.preset,
        "conf_threshold": args.conf_threshold,
        "gate_field": args.gate_field,
        "chunk": args.chunk,
        "amp": args.amp,
        "state_sample": _prev,
        "composed": not args.no_compose,
        "labels": labels,
        "http_requests": n_req,
        "wall_s": round(wall, 2),
        "startup_s": round(startup_s, 2),
        "inference_s": round(elapsed, 2),
        "per_unique_item_ms": round(elapsed / max(1, n_uniq) * 1000, 2),
        "throughput_per_s": round(n_uniq / elapsed, 1) if elapsed else None,
        "end_to_end_throughput_per_s": round(total / elapsed, 1) if elapsed else None,
        "llm_calls_avoided": len(auto),
        "model_load_ms": t_load,
    }
    (out_dir / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    print("-" * 70)
    print(f"完成：{total} 条（去重后推理 {n_uniq} 条）")
    print(f"  总墙钟       {summary['wall_s']}s"
          f"（其中模型加载 {summary['startup_s']}s，纯推理 {summary['inference_s']}s）")
    print(f"  推理吞吐     {summary['throughput_per_s']}/s"
          f"  =  {summary['per_unique_item_ms']:.1f} ms/条")
    print(f"  去重省下     {dedup_saved} 次推理（{summary['dedup_rate']:.1%}）")
    print(f"  自动采用     {len(auto):>6}  ({auto_rate:.1%})   <- 省下的 LLM 调用")
    print(f"  升级给LLM    {len(esc):>6}  ({1-auto_rate:.1%})")
    print(f"输出目录：{out_dir.resolve()}")
    print(f"下一步：读 {out_dir}/escalate.jsonl 分析，写 llm.jsonl，"
          f"再跑 merge.py --dir {out_dir} --truth truth.jsonl")


if __name__ == "__main__":
    main()

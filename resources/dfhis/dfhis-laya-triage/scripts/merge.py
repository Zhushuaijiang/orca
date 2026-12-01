#!/usr/bin/env python3
"""
合并 Laya 自动队列与大模型精判结果，并（可选）评估准确率
=========================================================

输入（均在 --dir 下）:
  auto.jsonl        triage.py 产出的高置信队列
  escalate.jsonl    triage.py 产出的升级队列
  llm.jsonl         可选。Agent（大模型）对升级队列的结论

输出:
  final.jsonl       统一格式的最终结果
  report.json       自动率 + 分队列准确率 + 自动队列的错误分布（需要 --truth）

真值文件支持三种写法（自动识别，无需转换）:
  {"id": "a1", "truth": "primary_key_duplicate"}          # 嵌套、标量
  {"id": "a1", "truth": {"category": "..."}}              # 嵌套、dict
  {"id": "a1", "category": "...", "severity": 2}          # 扁平

dict 形态的真值默认取 `category`（可用 --truth-field 指定，例如 intent）。
真值取不到时该条不计入分母，并在报告里显式报出「未匹配条数」——
静默把分母变小会让准确率虚高，这是评测里最隐蔽的坑。

用法:
  merge.py --dir triage-out
  merge.py --dir triage-out --truth truth.jsonl
  merge.py --dir triage-out --truth truth.jsonl --truth-field intent
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

# dict 形态真值的候选键，按优先级
TRUTH_KEYS = ("category", "verdict", "label", "intent", "class", "clazz")


def read_jsonl(p: Path) -> list:
    if not p.exists():
        return []
    rows = []
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            rows.append(json.loads(line))
    return rows


def verdict_of(laya) -> dict:
    """从 Laya 的 answers 里抽出主结论（第一个 choice / score / noul）。"""
    if not isinstance(laya, dict):
        return {}
    for _name, a in laya.items():
        if not isinstance(a, dict):
            continue
        if "choice" in a:
            return {"kind": "choice", "verdict": a["choice"],
                    "confidence": a.get("confidence"),
                    "probabilities": a.get("probabilities")}
        if "score" in a:
            return {"kind": "score", "verdict": a.get("score"),
                    "confidence": a.get("confidence")}
        if "noul" in a:
            return {"kind": "noul", "verdict": bool(a["noul"] >= 0.5),
                    "confidence": a.get("noul")}
    return {}


def norm_truth(row: dict, field: str | None):
    """把一条真值记录归一化成可比较的标量。取不到返回 None（不计入分母）。"""
    t = row.get("truth", row)
    if isinstance(t, dict):
        keys = ([field] if field else []) + [k for k in TRUTH_KEYS if k != field]
        for k in keys:
            if k and k in t:
                return t[k]
        return None
    return t


def load_truth(path: str | None, field: str | None) -> dict:
    if not path:
        return {}
    return {r.get("id"): norm_truth(r, field)
            for r in read_jsonl(Path(path))}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", "-d", default="triage-out")
    ap.add_argument("--llm", default="llm.jsonl", help="大模型结论文件名")
    ap.add_argument("--truth", help="ground truth jsonl（嵌套或扁平均可）")
    ap.add_argument("--truth-field", help="真值是 dict 时取哪个键（默认自动取 category 等）")
    ap.add_argument("--labels", help="合法标签集，逗号分隔。缺省则读 triage 的 summary.json")
    ap.add_argument("--out", default="final.jsonl")
    ap.add_argument("--print-json", action="store_true",
                    help="直接打印完整 report.json（默认打印可读摘要）")
    args = ap.parse_args()

    d = Path(args.dir)
    auto = read_jsonl(d / "auto.jsonl")
    esc = read_jsonl(d / "escalate.jsonl")
    llm = {r.get("id"): r for r in read_jsonl(d / args.llm)}
    truth = load_truth(args.truth, args.truth_field)

    final = []

    for r in auto:
        v = verdict_of(r.get("laya"))
        final.append({
            "id": r.get("id"), "text": r.get("text"), "source": "auto",
            "verdict": v.get("verdict"), "confidence": v.get("confidence"),
            "kind": v.get("kind"), "latency_ms": r.get("latency_ms"),
            "truth": truth.get(r.get("id")),
        })

    for r in esc:
        rec = llm.get(r.get("id"))
        v = verdict_of(r.get("laya"))
        final.append({
            "id": r.get("id"), "text": r.get("text"),
            "source": "llm" if rec else "pending",
            "verdict": (rec or {}).get("verdict") or v.get("verdict"),
            "confidence": (rec or {}).get("confidence", v.get("confidence")),
            "kind": "choice", "latency_ms": r.get("latency_ms"),
            "laya_verdict": v.get("verdict"),
            "laya_reasons": r.get("reasons"),
            "root_cause": (rec or {}).get("root_cause"),
            "action": (rec or {}).get("action"),
            "need_human": (rec or {}).get("need_human"),
            "truth": truth.get(r.get("id")),
        })

    with open(d / args.out, "w", encoding="utf-8") as f:
        for r in final:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    report = {
        "total": len(final),
        "auto": sum(1 for r in final if r["source"] == "auto"),
        "escalated_to_llm": sum(1 for r in final if r["source"] == "llm"),
        "still_pending": sum(1 for r in final if r["source"] == "pending"),
    }
    report["auto_rate"] = round(report["auto"] / report["total"], 4) if report["total"] else 0

    if truth:
        def acc(rows):
            got = [r for r in rows if r.get("truth") is not None]
            hits = sum(1 for r in got if r.get("verdict") == r["truth"])
            return {"hit": hits, "total": len(got),
                    "accuracy": round(hits / len(got), 4) if got else None}

        a = [r for r in final if r["source"] == "auto"]
        l = [r for r in final if r["source"] == "llm"]

        report["accuracy_auto"] = acc(a)
        report["accuracy_llm"] = acc(l)
        report["accuracy_overall"] = acc(final)

        # 真值覆盖：静默缩小分母会让准确率虚高，必须显式暴露
        matched = sum(1 for r in final if r.get("truth") is not None)
        report["truth_coverage"] = {
            "matched": matched, "total": len(final),
            "rate": round(matched / len(final), 4) if final else None,
            "note": "未匹配的条目不参与准确率计算",
        }
        if matched < len(final):
            report["warn_unmatched"] = (
                f"{len(final) - matched} 条在真值文件里找不到，"
                f"请检查 id 是否一致或真值字段名（--truth-field）")

        # auto 队列的错误分布：错在哪，比错了几个更有用
        wrong = [r for r in a if r.get("truth") is not None and r.get("verdict") != r["truth"]]
        pair: dict = {}
        for r in wrong:
            # auto 队列里 verdict 就是 Laya 自己的判断；升级队列才有 laya_verdict
            got = r.get("laya_verdict", r.get("verdict"))
            k = f"{got} -> {r['truth']}"
            pair[k] = pair.get(k, 0) + 1
        report["auto_errors"] = {
            "n": len(wrong),
            "top_pairs": sorted(pair.items(), key=lambda kv: -kv[1])[:10],
        }

        # 自动率与精度的关系：这条阈值是否值得，看这两个数
        if report["accuracy_auto"]["accuracy"] is not None and report["auto_rate"]:
            report["llm_calls_saved"] = report["auto"]

        # ---- 按类诊断：比「总体准不准」有用得多
        # 关键场景：某个类模型从不输出（recall=0）→ 无论怎么调阈值都不可能对，
        # 此时问题在标签集而不在模型，必须先改标签集再谈阈值。
        def label_of(r):
            return r.get("laya_verdict", r.get("verdict"))

        seen = [r for r in final if r.get("truth") is not None]
        pred_dist: dict = {}
        per_class: dict = {}
        for r in seen:
            p = label_of(r)
            pred_dist[str(p)] = pred_dist.get(str(p), 0) + 1
            c = per_class.setdefault(str(r["truth"]),
                                     {"n": 0, "hit": 0, "confusions": {}})
            c["n"] += 1
            if p == r["truth"]:
                c["hit"] += 1
            else:
                k = str(p)
                c["confusions"][k] = c["confusions"].get(k, 0) + 1

        for k, c in per_class.items():
            c["recall"] = round(c["hit"] / c["n"], 4) if c["n"] else None
            c["top_confusion"] = sorted(c["confusions"].items(),
                                        key=lambda kv: -kv[1])[:3]
            del c["confusions"]

        report["per_class"] = per_class
        report["prediction_distribution"] = dict(
            sorted(pred_dist.items(), key=lambda kv: -kv[1]))

        # 合法标签集：优先用 --labels，否则读 triage 写在 summary.json 里的
        options = set()
        if args.labels:
            options = {x.strip() for x in args.labels.split(",") if x.strip()}
        else:
            try:
                sm = json.loads((d / "summary.json").read_text(encoding="utf-8"))
                for _qid, opts in (sm.get("labels") or {}).items():
                    options |= set(opts)
            except Exception:  # noqa: BLE001
                pass

        # 真值里出现、但不在选项集合内的类：这些条目任何模型都不可能答对，
        # 准确率被它们无条件拉低。这是评测配置问题，不是模型问题。
        if options:
            bad_truth = sorted({str(r["truth"]) for r in seen
                                if str(r["truth"]) not in options})
            if bad_truth:
                n_bad = sum(1 for r in seen if str(r["truth"]) in bad_truth)
                clean = [r for r in seen if str(r["truth"]) not in bad_truth]
                clean_hit = sum(1 for r in clean if label_of(r) == r["truth"])
                report["eval_config_error"] = {
                    "truth_labels_not_in_options": bad_truth,
                    "items_affected": n_bad,
                    "share": round(n_bad / len(seen), 4),
                    "accuracy_all": report["accuracy_overall"]["accuracy"],
                    "accuracy_excluding": (round(clean_hit / len(clean), 4)
                                           if clean else None),
                    "note": "这些真值标签不在模型的可选集合里，对应条目"
                            "不可能判对，会无条件拉低准确率。要么把它们从"
                            "评测集剔除，要么把它们加回选项集。"
                            "accuracy_excluding 是剔除后的真实水平。",
                }

        # 真值里出现过、模型一次都没输出的类（且在选项集合内）= 结构性盲区
        unreachable = [k for k, c in per_class.items()
                       if c["n"] >= 3 and c["recall"] == 0
                       and (not options or k in options)]
        if unreachable:
            n_af = sum(per_class[k]["n"] for k in unreachable)
            report["unreachable_labels"] = {
                "labels": unreachable,
                "items_affected": n_af,
                "share": round(n_af / len(seen), 4),
                "note": "模型对这几个类从未输出过预测。这不是阈值问题——"
                        "调阈值救不回来。先改标签集（删除/合并该类，"
                        "或把它的样例补进微调数据）再谈校准。",
            }
        # 高频「垃圾桶」类：把大量其它类吸进来的类，往往是标签定义不清
        for k, c in per_class.items():
            if c["recall"] is not None and c["recall"] < 0.3 and c["n"] >= 3:
                report.setdefault("weak_labels", {})[k] = {
                    "recall": c["recall"], "n": c["n"],
                    "top_confusion": c["top_confusion"],
                    "hint": "该类召回偏低，看 top_confusion 判断是定义重叠还是模型能力不足",
                }

    (d / "report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.print_json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(f"合计 {report['total']} 条：自动采用 {report['auto']}"
              f"（{report['auto_rate']:.1%}） 升级 {report['escalated_to_llm']}"
              f" 待处理 {report['still_pending']}")
        if "accuracy_auto" in report:
            a = report["accuracy_auto"]
            print(f"  auto 精度 {a['accuracy']:.1%} ({a['hit']}/{a['total']})"
                  if a["accuracy"] is not None else "  auto 精度 —")
            l = report.get("accuracy_llm") or {}
            if l.get("accuracy") is not None:
                print(f"  llm  精度 {l['accuracy']:.1%} ({l['hit']}/{l['total']})")
            o = report.get("accuracy_overall") or {}
            if o.get("accuracy") is not None:
                print(f"  整体精度 {o['accuracy']:.1%} ({o['hit']}/{o['total']})")
        if "per_class" in report:
            print(f"\n  {'类别':<26}{'召回':>7}{'样本':>7}   易混向")
            for k, v in sorted(report["per_class"].items(),
                               key=lambda kv: -(kv[1]["recall"] or 0)):
                tc = ", ".join(f"{x}({y})" for x, y in v["top_confusion"][:2]) or "—"
                print(f"  {k:<26}{v['recall']:>6.0%}{v['n']:>7}   {tc}")
        u = report.get("unreachable_labels")
        if u:
            print(f"\n  ⚠ 不可达类 {u['labels']}：{u['items_affected']} 条"
                  f"（占 {u['share']:.0%}）")
            print(f"    {u['note']}")
        e = report.get("eval_config_error")
        if e:
            print(f"\n  ⚠ 评测配置错误：真值含选项集外的标签 "
                  f"{e['truth_labels_not_in_options']}（{e['items_affected']} 条）")
            print(f"    含这些条目 {e['accuracy_all']:.1%}   "
                  f"剔除后 {e['accuracy_excluding']:.1%}")
        if report.get("warn_unmatched"):
            print(f"\n  ⚠ {report['warn_unmatched']}")

    print(f"\n合并结果：{(d / args.out).resolve()}")
    print(f"完整报告：{(d / 'report.json').resolve()}")


if __name__ == "__main__":
    main()

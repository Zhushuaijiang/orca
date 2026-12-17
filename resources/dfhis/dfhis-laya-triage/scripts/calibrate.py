#!/usr/bin/env python3
"""
阈值校准 —— 找出「自动率」与「自动队列准确率」的平衡点
======================================================

直接复用 triage.py 的输出（auto.jsonl + escalate.jsonl 里带着每条的
confidence 与 Laya 原始判断，不需要重跑推理），扫描不同阈值下：

  覆盖率 = 有多少条能被 Laya 直接采用（= 省下的 LLM 调用比例）
  精度   = 被自动采用的那批里，判对了多少

二者此消彼长。本脚本在「精度不低于 --target-accuracy」的前提下，
推荐自动率最高的阈值。

**必须用与线上完全相同的输入构造和模型来校准。** 实测同一批数据：
state 只喂 alert 时 conf 均值 0.480，补上 view/column 后升到 0.586；
阈值在两者之间的含义完全不同，扫出来的数字不能互相搬用。

用法:
  calibrate.py --dir triage-out --truth truth.jsonl
  calibrate.py --dir triage-out --truth truth.jsonl --target-accuracy 0.98
  calibrate.py --dir triage-out --truth truth.jsonl --from-final   # 用 final.jsonl
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from merge import load_truth, read_jsonl, verdict_of


def label_of(laya):
    """取标量结论。merge.verdict_of 返回的是 dict，别直接拿去比字符串。"""
    return verdict_of(laya).get("verdict")


def main() -> None:
    ap = argparse.ArgumentParser(description="扫描阈值，找自动率与精度的平衡点")
    ap.add_argument("--dir", "-d", default="triage-out")
    ap.add_argument("--truth", required=True, help="ground truth jsonl（嵌套或扁平均可）")
    ap.add_argument("--truth-field", help="真值是 dict 时取哪个键（默认自动探测）")
    ap.add_argument("--target-accuracy", type=float, default=0.95,
                    help="自动队列要求的最低精度，默认 0.95")
    ap.add_argument("--steps", default="0.30,0.40,0.50,0.55,0.60,0.65,0.70,0.80,0.90")
    ap.add_argument("--min-coverage", type=float, default=0.0,
                    help="低于该覆盖率的工作点直接排除，避免推荐「几乎不自动」的阈值")
    args = ap.parse_args()

    d = Path(args.dir)
    rows = read_jsonl(d / "auto.jsonl") + read_jsonl(d / "escalate.jsonl")
    truth = load_truth(args.truth, args.truth_field)
    if not rows:
        raise SystemExit(f"{d} 下没有分诊结果，先跑 triage.py")
    if not truth:
        raise SystemExit("truth 为空，无法评估精度")

    total = len(rows)
    matched = sum(1 for r in rows if truth.get(r.get("id")) is not None)
    print(f"样本 {total} 条（匹配到真值 {matched} 条），扫描阈值…\n")
    if matched < total:
        print(f"  ⚠ {total - matched} 条在真值文件里找不到，不计入分母\n")

    print(f"  {'阈值':>6}  {'自动条数':>8}  {'覆盖率':>8}  {'自动精度':>9}  {'综合精度':>9}")
    print("  " + "-" * 54)

    results = []
    for th in [float(x) for x in args.steps.split(",")]:
        picked = [r for r in rows if (r.get("confidence") or 0) >= th]
        got = [r for r in picked if truth.get(r.get("id")) is not None]
        if not got:
            print(f"  {th:>6.2f}  {len(picked):>8}  {len(picked)/total:>7.1%}"
                  f"  {'—':>9}  {'—':>9}")
            results.append({"threshold": th, "auto": len(picked),
                            "coverage": round(len(picked) / total, 4),
                            "auto_accuracy": None, "overall": None})
            continue

        hit = sum(1 for r in got if label_of(r.get("laya")) == truth[r["id"]])
        acc = hit / len(got)
        cov = len(picked) / total
        # 综合精度：自动那批按实测，剩下的交给大模型（此处不计入，故报为「自动部分」）
        results.append({"threshold": th, "auto": len(picked),
                        "coverage": round(cov, 4),
                        "auto_accuracy": round(acc, 4),
                        "auto_hit": hit, "auto_evaluated": len(got)})
        print(f"  {th:>6.2f}  {len(picked):>8}  {cov:>7.1%}  {acc:>8.1%}  "
              f"{'—':>9}")

    ok = [r for r in results
          if r["auto_accuracy"] is not None
          and r["auto_accuracy"] >= args.target_accuracy
          and r["coverage"] >= args.min_coverage]
    print()
    if ok:
        best = max(ok, key=lambda r: r["coverage"])
        print(f"  推荐阈值 {best['threshold']:.2f}：自动率 {best['coverage']:.1%}，"
              f"自动精度 {best['auto_accuracy']:.1%}")
        print(f"  （在精度 ≥ {args.target_accuracy:.0%} 的前提下自动率最高）")
    else:
        print(f"  ⚠ 没有任何阈值能达到 {args.target_accuracy:.0%} 的自动精度"
              f"（且覆盖率 ≥ {args.min_coverage:.0%}）。")
        print("    说明该标签集用出厂模型不可用，需要：收紧标签集 或 用业务数据微调。")

    out = d / "calibration.json"
    out.write_text(json.dumps(
        {"results": results, "target_accuracy": args.target_accuracy,
         "min_coverage": args.min_coverage,
         "recommended": (max(ok, key=lambda r: r["coverage"]) if ok else None)},
        ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n  曲线数据：{out.resolve()}")


if __name__ == "__main__":
    main()

---
name: qc-ai-outpatient-qc-platform-entry
description: qc-server 平台门诊病历质控入口（outpatient_qc 路由 `/analyze/platform`）的三处口径与排障路径。用于门诊质控提示文书类型未映射（专科门诊病历）、未映射原因被汇总文案覆盖、matched_rules_count 为 0、性别/年龄/科室相关规则不生效或误判、门诊质控 summary 文案，以及修改门诊质控入口或门诊复核（outpatient_qc_review、apply_outpatient_review）时。触发词：门诊质控、门诊病历质控、outpatient_qc、analyze/platform、专科门诊病历、回退映射、门诊病历映射、未映射、medical_record_doc_type_mapping、患者性别年龄科室。
---

# qc-ai 平台门诊病历质控入口口径

来源：提交 `42cd13a1`（2026-12-01，`fix(outpatient-qc): 透传患者性别年龄科室上下文、保留未映射提示并支持专科门诊病历回退映射`）。
证据等级：提交说明 + 直读源码与测试函数名（`qc-server/app/api/v1/endpoints/outpatient_qc.py`、`app/services/outpatient_qc_review.py`、`tests/outpatient_qc_review_test.py`）；未见会话记录，未跑测试，线上效果未核。

## 1. 专科门诊病历「未映射」：先查映射表有没有显式登记

- 场景：`doc_type` 形如「XX门诊病历」「门诊XX病历」（`_SPECIALTY_OUTPATIENT_EMR_PATTERNS`），质控返回未映射。
- 错误做法：直接新建一条专科映射；或先在映射表加一条停用/未映射的占位行，以为停用就等于没登记。
- 正确做法：`_resolve_effective_outpatient_doc_type` 只在两个条件同时成立时回退复用基础映射——①该文书名在 `medical_record_doc_type_mapping` 没有任何行；②基础「门诊病历」行 `status=1`、`mapping_status=MAPPED`、`standard_doc_type_name` 非空。**显式行即使停用或未映射也会阻断回退**（设计意图：不覆盖管理员的显式决定）。要让回退生效，删除显式行，而不是停用它。非门诊病历表单与合成探针名不回退。
- 回退只作用于映射与规则范围：分析完成后 `response.doc_type`、`llm_request.doc_type` 会改回医院原始文书名，对外和落库看到的仍是原始 doc_type。判断回退是否生效看日志「专科门诊文书 … 复用已启用的基础「门诊病历」映射」，不要看返回的 doc_type。

## 2. 零命中规则时不能覆写 summary

- 场景：门诊质控 summary 只剩「本次明确问题 0 条。」，看不到上游给的未映射/无规则原因。
- 错误做法：复核阶段无条件把 summary 重写成问题计数。
- 正确做法：`matched_rules_count == 0` 时不做历史问题对账、不改 summary，保留真实未映射原因（`test_zero_matched_rules_preserves_unmapped_summary`）。排障时 `matched_rules_count=0` 先查规则映射与文书类型，不能当成「质控通过」。

## 3. 性别/年龄/科室必须随请求进入提示词

- 场景：性别、年龄限定的身份/逻辑一致性规则在门诊质控不生效或误判。
- 错误做法：只依赖调用方传入的 `patient_gender` / `patient_age` / `dept_name`（提交说明口径：此前入口不补齐）。
- 正确做法：入口 `_load_outpatient_visit_context` 先补齐再组装 `LLMQCAnalysisRequest`。取值顺序——性别：`outpatient_patient_visit` 行 → `qc_structured_context.patient.gender` → 入参；年龄：`qc_structured_context.patient.age` → 按 birthday 与 visit_date 计算 → 入参；科室：visit 行 `dept_name` → 入参。`llm_qc_service` 的单次与分批提示词都注入这三项（`test_format_patient_context_lines`）。排查此类误判，先确认就诊行已同步、`qc_structured_context.patient` 有值。

## 交付自检

- 改入口或复核逻辑后跑 `qc-server/tests/outpatient_qc_review_test.py`（提交时 47 passed）。
- 三项各自有回归用例：`test_resolve_effective_outpatient_doc_type_respects_explicit_and_fallback`、`test_load_outpatient_visit_context_reads_gender_age_dept`、`test_zero_matched_rules_preserves_unmapped_summary`。

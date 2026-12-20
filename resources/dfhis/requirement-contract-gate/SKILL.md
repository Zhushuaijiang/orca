---
name: requirement-contract-gate
description: Default lightweight pre-implementation gate for unclear, complex, or high-risk product requirements. Convert them into a concise Requirement Contract, ask only 1-3 blocking decision questions, and escalate to independent review agents when objective risk triggers are met. Use for requirements, PRDs, Yunxiao/Linear/Jira work items, architecture/design decisions, multi-repo changes, UI/interaction changes, API/database/permission/release-impacting work, or requested plan reviews. Use `requirement-delivery-flow` only when the full intake-to-delivery playbook is needed.
---

# Requirement Contract Gate

## Overview

Use this skill to keep requirement work understandable and auditable. Do not make a thick PRD the primary surface; compress the work into a small contract, ask only decisions that change implementation, and use independent reviewers when risk justifies the added cost.

## Workflow

1. Gather evidence from the task source, attachments, code, and existing behavior.
2. Produce a Requirement Contract before implementation; pair it with a business-scenario plain-language brief per `requirement-plain-brief` before coding or asking stakeholders to decide (comment upload applies only to Yunxiao work items with explicit modification authorization).
3. Reuse existing decisions and ask only unresolved business questions. A pending question blocks dependent behavior, not independent investigation or work.
4. If the contract status is `ready_to_build`, implement only what the contract says.
5. For high-risk work, dispatch independent review or verification agents before finalizing.
6. Do not claim completion without fresh evidence from tests, builds, screenshots, or inspected artifacts.

## Contract Lifecycle And Evidence Integrity

Treat a clarification that changes behavior or the acceptance oracle as a new contract revision. Record the old and new interpretation, update the contract and decision ledger before continuing, and mark the affected implementation, review, and verification evidence as superseded; retain unrelated valid evidence. Any material edit after a build, screenshot, test, or review requires the affected evidence to be rerun against the final diff.

For UI or runtime work, record the execution surface and evidence scope: source/static, isolated or stubbed component, local integration, online integration, or released package. A screenshot or test from a lower-scope surface cannot prove a higher-scope claim. Measure rendered behavior rather than inferring it from source attributes, and reject final UI evidence with overlays, errors, missing controls, or a stale bundle.

## Blocker Recovery Loop

Before marking work `blocked`, classify the gate as evidence, runtime, tool, authentication/permission, integration mount, or product decision. Capture the exact failure, try the least-invasive authorized alternative (repository-selected runtime, existing environment configuration, read-only probe, temporary tooling, or test-only shim), and rerun a small diagnostic. Preserve the user's requested execution surface; do not replace an online or integrated check with a local substitute without labeling the scope. Stop only when the next step requires new authority, an unapproved secret, or a production mutation, and record the owner and concrete next action.

Do not repeat a deterministic failed command or unchanged wait more than once. Keep an attempt ledger with the hypothesis, probe, factual result, changed tactic, and next action. Each retry must change the hypothesis, input, tool, route, or evidence layer; after three materially different safe approaches fail, escalate with the exact gate and owner instead of continuing a loop.

For UI or workflow changes, make verification iterative: implement, self-test, refresh the target runtime, capture and inspect the screenshot/DOM, compare against the contract, then edit and repeat when any visible or measured mismatch remains. A passing build alone is not UI acceptance. Invalidate earlier evidence after each material edit and finish with a fresh self-test and screenshot on the final diff.

## Requirement Contract

Keep the first-view contract small:

```yaml
status: needs_clarification | ready_to_build | missing_repo | blocked | ready_to_verify | code_pushed_pending_release_validation | delivered
owner: product | development | qa | agent | external
next_action: One concrete next step.
intent: One sentence describing the business/user outcome.
blocking_questions:
  - id: Q1
    question: Decision question.
    options:
      - label: Recommended concrete option
        impact: What implementation/behavior this chooses.
    why_blocking: Why implementation would diverge without this answer.
```

Put implementation map, acceptance criteria, evidence, and decision history behind the first view unless the user asks for details.

## Clarification Questions

Ask only questions whose answers change the implementation, acceptance criteria, or rollout behavior. Prefer choice questions with a recommended option and impact statement.

Good question:

```text
Should the existing bottom Print button remain visible?
A. Keep the bottom button and also include Print in the More menu
B. Move Print only into the More menu
C. Make visibility parameter-controlled

Why blocking: this decides whether the change preserves the existing user habit.
```

Avoid vague prompts such as "Any other requirements?" or "How should this be optimized?"

Record each answer as a decision:

```text
D-001: Keep the bottom Print button visible.
Source: answer to Q1
Impact: implementation must preserve the old entry and may add the new menu entry.
```

## Risk-Based Agent Escalation

Default to one agent plus the contract gate. For DFHIS Yunxiao code deliveries, always follow `yunxiao-requirement-archiver`'s mandatory independent Code Review and 4-step closeout loop (while still avoiding an automatic 4-reviewer fan-out for multi-repository scope alone). Escalate to multi-role review only when a trigger is present:

- Requirement is unclear after evidence scan.
- Multiple repositories, apps, platforms, or execution hosts are affected.
- UI screenshots, layout, workflow, or interaction behavior can regress.
- API, database, permission, parameter, dictionary, release, or migration behavior is involved.
- Existing code behavior conflicts with the task source.
- Verification oracle is weak or local testing is blocked.
- The user explicitly asks for independent review.

When escalating, keep roles narrow:

- `PRD gate reviewer`: checks contract clarity, missing decisions, and acceptance criteria.
- `architecture reviewer`: checks integration points, data model, SSH/folder workspace, provider compatibility, and simpler alternatives.
- `implementation reviewer`: checks contract compliance and regression risk.
- `verifier`: produces evidence from commands, screenshots, builds, tests, or artifact inspection.

The coordinator decides by contract and evidence, not by majority opinion.

## Multi-Agent Discipline

- Do not ask agents to freely brainstorm together.
- Give each reviewer a narrow perspective and ask for pass/fail, top risks, and revisions.
- Do not let reviewers edit files unless explicitly assigned implementation ownership.
- Prefer Orca orchestration when available so worker results have task/dispatch provenance.
- Treat multi-agent review as an accuracy tool, not a default habit.

## Acceptance Mapping

For complex requirements use [quality-contract.md](../requirement-delivery-flow/references/quality-contract.md): connect each business rule and tester finding to an observable result, actual entry, implementation consumers, case IDs, and final-version evidence. A list of files or completed agent tasks is not an acceptance map.

## Completion Gate

Before finalizing or submitting code, report:

- Contract status and any unresolved questions.
- Decisions that changed implementation.
- Changed files or intended files.
- Fresh verification evidence, or the exact blocker that prevented it. For HIS/DFHIS work items with any database/SQL/parameter/dictionary/view/index change, mandatory verification includes checking the latest online SQL rules (`http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download`) and passing `dfhis-data-change-sql` (`references/sql-release-developer-rules.md` Rules 1.1~6.4 via `check_data_change.py` exit 0); code deliveries complete the 4-step closeout loop in `yunxiao-requirement-archiver/references/delivery-workflow.md`.
- Remaining risks with owner and next action.

#!/usr/bin/env python3
"""Update Yunxiao completion fields after a DFHIS branch is pushed."""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request


DEFAULT_STATUS_NAME = "开发测试"
DEFAULT_NONE_TEXT = "无"
FIELD_CLIENT_CHANGE = "客户端变更"
FIELD_SERVER_CHANGE = "服务端变更"
FIELD_DATA_CHANGE = "数据变更"
FIELD_AI_MODIFIED = "是否AI修改"
DEFAULT_AI_MODIFIED_VALUE = "是"




def _resolve_data_change_checker() -> Path | None:
    candidates = [
        Path(__file__).resolve().parents[2] / "dfhis-data-change-sql/scripts/check_data_change.py",
        Path.home() / ".agents/skills/dfhis-data-change-sql/scripts/check_data_change.py",
    ]
    for p in candidates:
        if p.exists():
            return p
    return None


def run_data_change_gate(text: str, *, allow_function: bool = False) -> int:
    """回写「数据变更」字段前强制跑 CloudHIS SQL 拦截规范与数据变更门禁；返回非 0 时禁止回写。"""
    if not text:
        return 0
    checker = _resolve_data_change_checker()
    if checker is None:
        print(
            "error: 找不到 dfhis-data-change-sql/scripts/check_data_change.py，禁止在未通过 SQL 门禁的情况下回写「数据变更」字段。",
            file=sys.stderr,
        )
        return 1
    import subprocess

    cmd = [sys.executable, "-I", str(checker), "--field-text", text]
    if allow_function:
        cmd.append("--allow-function")
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        print("error: SQL 规则门禁未通过（参照 dfhis-data-change-sql/references/sql-release-developer-rules.md 1.1~6.4），禁止回写该字段或流转（先按规范修复；确属超长/纯数据库函数体例外时传 --allow-sql-function 或 --skip-data-change-gate）：\n"
              + (proc.stdout or proc.stderr), file=sys.stderr)
        return 1
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--requirement-dir", required=True, help="Local requirement directory containing raw.json."
    )
    parser.add_argument(
        "--client-change",
        default=None,
        help="Client/frontend change, one repo per line as '仓库：分支' (Chinese colon, no commit hash/description). FULL-REPLACES the field. Use --append-client to merge.",
    )
    parser.add_argument(
        "--server-change", default=None, help="Server/backend change, one repo per line as '仓库：分支' (Chinese colon, no commit hash/description). FULL-REPLACES the field. Use --append-server to merge."
    )
    parser.add_argument(
        "--data-change", default=None, help="SQL/data migration summary. FULL-REPLACES the field. Use --append-data to merge."
    )
    parser.add_argument(
        "--append-client", default=None,
        help="Append/merge a client change entry into the existing field value instead of replacing it.",
    )
    parser.add_argument(
        "--append-server", default=None,
        help="Append/merge a server change entry into the existing field value instead of replacing it.",
    )
    parser.add_argument(
        "--append-data", default=None,
        help="Append/merge a data change entry into the existing field value instead of replacing it.",
    )
    parser.add_argument("--data-change-file", action="append", default=[], help="Replace data-change field with exact UTF-8 SQL file contents; repeatable.")
    parser.add_argument("--append-data-file", action="append", default=[], help="Append exact UTF-8 SQL file contents without replacing existing SQL; repeatable.")
    parser.add_argument("--status-name", default=DEFAULT_STATUS_NAME, help="Target Yunxiao status display name.")
    parser.add_argument("--handoff-evidence", default="", help="Evidence JSON for development-test handoff; required for reopened work. Defaults to handoff-evidence.json/reopen-evidence.json in requirement-dir.")
    parser.add_argument("--work-item-id", default="", help="Explicit Yunxiao work item unique id. Defaults to raw.json workitem.id.")
    parser.add_argument("--organization-id", default="", help="Explicit organization id. Defaults to current token organization.")
    parser.add_argument("--project-id", default="", help="Explicit project id. Defaults to get_work_item space.id.")
    parser.add_argument("--workitem-type-id", default="", help="Explicit work item type id. Defaults to get_work_item workitemType.id.")
    parser.add_argument("--participant", action="append", default=[], help="Additional participant user id. Repeatable.")
    parser.add_argument(
        "--handoff-assignee",
        default="",
        help="开发测试单人流转：同时设置负责人和唯一参与者为此 user id；不会保留旧参与者或自动加入当前用户。若工作项实时已处于「开发测试」且传入不同负责人，默认在 update_work_item 前零写拦截（须显式传 --allow-reassign-in-devtest）。",
    )
    parser.add_argument(
        "--allow-reassign-in-devtest",
        action="store_true",
        help="显式允许对实时已处于「开发测试」状态的工作项改派负责人（仅限用户当次显式指定换人或原负责人已离职/停用/系统账号等例外）。",
    )
    parser.add_argument("--no-add-assignee", action="store_true", help="Do not automatically add current assignee as participant.")
    parser.add_argument("--no-add-current-user", action="store_true", help="Do not automatically add current token user as participant.")
    parser.add_argument("--mcp-url", default="", help="Yunxiao MCP URL. Defaults to env/config.")
    parser.add_argument("--token-env", default="YUNXIAO_ACCESS_TOKEN", help="Environment variable containing Yunxiao token.")
    parser.add_argument("--timeout", type=int, default=120)
    parser.add_argument(
        "--force-overwrite", action="store_true",
        help="Suppress overwrite warning when replacing non-empty fields. Use only when you have verified the old values are obsolete.",
    )
    parser.add_argument(
        "--allow-sql-function", action="store_true",
        help="Allow CREATE OR REPLACE FUNCTION for documented pure database-function work items while still checking quotes and schema.object.",
    )
    parser.add_argument(
        "--skip-data-change-gate", action="store_true",
        help="Emergency bypass only for documented >16,000-char or special legacy exceptions (must explain in comment).",
    )
    parser.add_argument(
        "--ai-modified",
        default=DEFAULT_AI_MODIFIED_VALUE,
        choices=["是", "否", ""],
        help="Value for the '是否AI修改' custom field (default: '是'; pass '' to skip updating this field).",
    )
    return parser


def merge_field_value(existing: str, new_entry: str, none_text: str = DEFAULT_NONE_TEXT) -> str:
    """Merge a new entry into an existing field value, preserving prior entries."""
    existing = (existing or "").strip()
    new_entry = (new_entry or "").strip()
    if not new_entry:
        return existing or none_text
    if not existing or existing == none_text:
        return new_entry
    if new_entry in existing:
        return existing
    return f"{existing}\n{new_entry}"


def get_current_field_value(work_item: dict, field_name: str) -> str:
    """Extract the current text value of a named custom field from a work item."""
    values = get_values_by_field(work_item, field_name)
    return "\n".join(v for v in values if v) if values else ""


def load_dfhis_config() -> dict:
    paths = []
    if os.environ.get("ORCA_USER_DATA_PATH"):
        paths.append(Path(os.environ["ORCA_USER_DATA_PATH"]) / "dfhis-environment.json")
    home = Path.home()
    paths.extend(
        [
            home / "Library/Application Support/orca-dev/dfhis-environment.json",
            home / "Library/Application Support/orca/dfhis-environment.json",
        ]
    )
    for path in paths:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
    return {}


def parse_mcp_body(body: str) -> dict:
    events = []
    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if not data:
            continue
        try:
            events.append(json.loads(data))
        except json.JSONDecodeError:
            continue
    if events:
        return events[-1]
    return json.loads(body)


class YunxiaoMcp:
    def __init__(self, url: str, token: str, timeout: int) -> None:
        self.url = url
        self.token = token
        self.timeout = timeout

    def post(self, payload: dict) -> dict:
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        req = urllib.request.Request(
            self.url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            return parse_mcp_body(resp.read().decode("utf-8", errors="replace"))

    def call_tool(self, name: str, arguments: dict, request_id: int = 1) -> dict:
        response = self.post(
            {
                "jsonrpc": "2.0",
                "id": request_id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            }
        )
        if response.get("error"):
            raise RuntimeError(json.dumps(response["error"], ensure_ascii=False))
        content = (response.get("result") or {}).get("content") or []
        text = "\n".join(item.get("text", "") for item in content if isinstance(item, dict))
        if not text:
            structured = (response.get("result") or {}).get("structuredContent")
            if structured:
                return structured
            return response
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return {"raw_text": text}


def raw_work_item(requirement_dir: Path) -> dict:
    raw_path = requirement_dir / "raw.json"
    if not raw_path.exists():
        raise RuntimeError(f"raw.json not found under requirement dir: {requirement_dir}")
    data = json.loads(raw_path.read_text(encoding="utf-8"))
    return data.get("workitem") or data


def get_values_by_field(work_item: dict, field_name: str) -> list[str]:
    for field in work_item.get("customFieldValues") or []:
        if field.get("fieldName") != field_name:
            continue
        return [
            str(value.get("displayValue") or value.get("identifier") or "")
            for value in field.get("values") or []
        ]
    return []


def find_status_id(workflow: dict, status_name: str) -> str:
    for status in workflow.get("statuses") or []:
        names = {status.get("displayName"), status.get("name"), status.get("nameEn")}
        if status_name in names:
            return str(status.get("id") or "")
    raise RuntimeError(f"status {status_name!r} not found in workflow")


def find_field_id(field_config: list[dict], field_name: str) -> str:
    for field in field_config:
        if field.get("name") == field_name:
            return str(field.get("id") or "")
    raise RuntimeError(f"custom field {field_name!r} not found in field config")


def find_field_config(field_config: list[dict], field_name: str) -> dict | None:
    for field in field_config:
        if field.get("name") == field_name:
            return field
    return None


def resolve_list_option_id(field: dict, target_value: str) -> str:
    for option in field.get("options") or []:
        if not isinstance(option, dict):
            continue
        if target_value in {
            option.get("id"),
            option.get("value"),
            option.get("displayValue"),
            option.get("valueEn"),
        }:
            return str(option.get("id") or option.get("value") or target_value)
    return target_value


def user_id(value: object) -> str:
    if isinstance(value, dict):
        return str(value.get("id") or "")
    return ""


def status_display_name(work_item: dict) -> str:
    status = work_item.get("status")
    if not isinstance(status, dict):
        return ""
    return str(status.get("displayName") or status.get("name") or "").strip()


def check_handoff_before_network(requirement_dir: Path, status_name: str, evidence_path: str = "", require_evidence: bool = False) -> None:
    """Fail locally before credentials/network when reopened handoff is unverified."""
    if status_name != DEFAULT_STATUS_NAME:
        return
    evidence = Path(evidence_path).expanduser().resolve() if evidence_path else next(
        (requirement_dir / name for name in ("handoff-evidence.json", "reopen-evidence.json")
         if (requirement_dir / name).exists()), None)
    raw = raw_work_item(requirement_dir)
    status = raw.get("status") or {}
    reopened = isinstance(status, dict) and (
        str(status.get("id", "")) == "30" or status.get("displayName") == "再次打开")
    if evidence is None:
        if reopened or require_evidence:
            raise RuntimeError("reopened work requires --handoff-evidence before 开发测试")
        return
    checker_path = Path(__file__).resolve().parents[2] / "dfhis-reopen-lessons/scripts/check_reopen_evidence.py"
    spec = importlib.util.spec_from_file_location("reopen_handoff_checker", checker_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("development-test evidence checker unavailable")
    checker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(checker)
    errors = checker.check(json.loads(evidence.read_text(encoding="utf-8")), handoff=True)
    if errors:
        raise RuntimeError("development-test handoff evidence incomplete: " + "; ".join(errors))


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    if (args.data_change_file and (args.data_change is not None or args.append_data is not None or args.append_data_file)) or (args.append_data_file and (args.data_change is not None or args.append_data is not None)):
        parser.error("choose one data-change input mode")
    data_file_mode = bool(args.data_change_file or args.append_data_file)
    data_file_append = bool(args.append_data_file)
    if data_file_mode:
        payloads = []
        for filename in args.data_change_file or args.append_data_file:
            try:
                # Decode bytes directly: read_text would normalize original CRLF.
                payload = Path(filename).expanduser().read_bytes().decode("utf-8")
            except (OSError, UnicodeError):
                parser.error(f"cannot read UTF-8 SQL file: {filename}")
            if not payload.strip():
                parser.error(f"SQL file is empty: {filename}")
            payloads.append(payload)
        data_file_payload = "\n\n".join(payloads)
    requirement_dir = Path(args.requirement_dir).expanduser().resolve()
    try:
        check_handoff_before_network(requirement_dir, args.status_name, args.handoff_evidence)
    except (OSError, ValueError, RuntimeError, TypeError, AttributeError) as exc:
        print(f"error: handoff preflight rejected: {exc}", file=sys.stderr)
        return 1
    config = load_dfhis_config()
    mcp_url = args.mcp_url or os.environ.get("YUNXIAO_MCP_URL", "").strip() or config.get("yunxiaoMcpUrl", "")
    token = os.environ.get(args.token_env, "").strip() or config.get("yunxiaoAccessToken", "")
    if not mcp_url:
        print(
            "error: Yunxiao MCP URL not found; set --mcp-url, YUNXIAO_MCP_URL, or dfhis-environment.json yunxiaoMcpUrl",
            file=sys.stderr,
        )
        return 2
    if not token:
        print(
            f"error: Yunxiao token not found; set {args.token_env} or dfhis-environment.json yunxiaoAccessToken",
            file=sys.stderr,
        )
        return 2

    try:
        raw = raw_work_item(requirement_dir)
        work_item_id = args.work_item_id or str(raw.get("id") or "")
        if not work_item_id:
            raise RuntimeError("work item unique id missing; pass --work-item-id")

        client = YunxiaoMcp(mcp_url, token, args.timeout)
        current_org = client.call_tool("get_current_organization_info", {}, 1)
        current_user = client.call_tool("get_current_user", {}, 2)
        organization_id = args.organization_id or str(
            current_org.get("lastOrganization") or current_user.get("lastOrganization") or ""
        )
        if not organization_id:
            raise RuntimeError("organization id missing; pass --organization-id")

        before = client.call_tool("get_work_item", {"organizationId": organization_id, "workItemId": work_item_id}, 3)
        live_status = before.get("status") or {}
        if isinstance(live_status, dict) and (
                str(live_status.get("id", "")) == "30" or live_status.get("displayName") == "再次打开"):
            # The local archive may predate a new reopen; recheck before any write.
            check_handoff_before_network(requirement_dir, args.status_name, args.handoff_evidence, require_evidence=True)
        project_id = args.project_id or str((before.get("space") or {}).get("id") or "")
        workitem_type_id = args.workitem_type_id or str((before.get("workitemType") or {}).get("id") or "")
        if not project_id or not workitem_type_id:
            raise RuntimeError("project id or work item type id missing")

        field_config = client.call_tool(
            "get_work_item_type_field_config",
            {"organizationId": organization_id, "projectId": project_id, "workItemTypeId": workitem_type_id},
            4,
        )
        workflow = client.call_tool(
            "get_work_item_workflow",
            {"organizationId": organization_id, "projectId": project_id, "workItemTypeId": workitem_type_id},
            5,
        )

        status_id = find_status_id(workflow, args.status_name)
        client_field_id = find_field_id(field_config, FIELD_CLIENT_CHANGE)
        server_field_id = find_field_id(field_config, FIELD_SERVER_CHANGE)
        data_field_id = find_field_id(field_config, FIELD_DATA_CHANGE)
        ai_modified_field = find_field_config(field_config, FIELD_AI_MODIFIED)
        ai_modified_field_id = str((ai_modified_field or {}).get("id") or "")

        # Read current field values before deciding update targets
        current_client = get_current_field_value(before, FIELD_CLIENT_CHANGE)
        current_server = get_current_field_value(before, FIELD_SERVER_CHANGE)
        current_data = get_current_field_value(before, FIELD_DATA_CHANGE)
        current_ai_modified = get_current_field_value(before, FIELD_AI_MODIFIED) if ai_modified_field_id else ""

        # Determine final values: append mode merges with existing; explicit args replace
        if args.append_client is not None:
            final_client = merge_field_value(current_client, args.append_client)
        else:
            final_client = args.client_change if args.client_change is not None else current_client
        if args.append_server is not None:
            final_server = merge_field_value(current_server, args.append_server)
        else:
            final_server = args.server_change if args.server_change is not None else current_server
        if data_file_mode:
            final_data = data_file_payload
            if data_file_append and current_data and current_data != DEFAULT_NONE_TEXT:
                final_data = current_data if data_file_payload in current_data else current_data + "\n\n" + data_file_payload
        elif args.append_data is not None:
            final_data = merge_field_value(current_data, args.append_data)
        else:
            final_data = args.data_change if args.data_change is not None else current_data

        intended_fields = {}
        if args.client_change is not None or args.append_client is not None:
            intended_fields[client_field_id] = final_client
        if args.server_change is not None or args.append_server is not None:
            intended_fields[server_field_id] = final_server
        if data_file_mode or args.data_change is not None or args.append_data is not None:
            intended_fields[data_field_id] = final_data
        final_ai_modified = current_ai_modified
        if ai_modified_field_id and args.ai_modified:
            final_ai_modified = args.ai_modified
            intended_fields[ai_modified_field_id] = resolve_list_option_id(ai_modified_field, args.ai_modified)

        # Overwrite safety: warn when replacing a non-empty value with something different
        overwrite_warnings: list[str] = []
        for field_name, old_val, new_val in [
            (FIELD_CLIENT_CHANGE, current_client, final_client),
            (FIELD_SERVER_CHANGE, current_server, final_server),
            (FIELD_DATA_CHANGE, current_data, final_data),
        ]:
            if field_name == FIELD_DATA_CHANGE and (data_file_append or args.append_data is not None):
                continue
            if field_name == FIELD_CLIENT_CHANGE and args.append_client is not None:
                continue
            if field_name == FIELD_SERVER_CHANGE and args.append_server is not None:
                continue
            old_clean = (old_val or "").strip()
            new_clean = (new_val or "").strip()
            if not old_clean or old_clean == DEFAULT_NONE_TEXT:
                continue
            if new_clean == old_clean:
                continue
            overwrite_warnings.append(
                f"  {field_name}: '{old_clean}' → '{new_clean}'"
            )
        if overwrite_warnings:
            if not args.force_overwrite:
                print(
                    "⚠️  OVERWRITE WARNING — the following non-empty field values will be DESTROYED:\n"
                    + "\n".join(overwrite_warnings)
                    + "\n  To merge instead, use --append-client/--append-server/--append-data."
                    + "\n  To confirm full replacement, re-run with --force-overwrite.",
                    file=sys.stderr,
                )
                return 1
            else:
                print(
                    "⚠️  Overwrite confirmed (--force-overwrite):\n" + "\n".join(overwrite_warnings),
                    file=sys.stderr,
                )

        if not getattr(args, "skip_data_change_gate", False):
            cleaned_final_data = (final_data or "").strip()
            # If caller did not touch data-change field and existing value is legacy '无' or empty, do not block unrelated client/server updates.
            # If caller DID pass data-change, or work item carries actual SQL in 数据变更, enforce 1.1~6.4 gate strictly!
            if data_field_id in intended_fields or (cleaned_final_data and cleaned_final_data != DEFAULT_NONE_TEXT):
                gate_rc = run_data_change_gate(
                    cleaned_final_data,
                    allow_function=bool(getattr(args, "allow_sql_function", False)),
                )
                if gate_rc != 0:
                    return gate_rc

        live_status_name = status_display_name(before)
        current_assignee = user_id(before.get("assignedTo"))
        in_devtest_keep_mode = (
            live_status_name == DEFAULT_STATUS_NAME
            and args.status_name == DEFAULT_STATUS_NAME
        )
        handoff_assignee = args.handoff_assignee.strip()
        if (
            in_devtest_keep_mode
            and handoff_assignee
            and current_assignee
            and handoff_assignee != current_assignee
            and not args.allow_reassign_in_devtest
        ):
            print(
                f"error: 工作项当前已处于「{DEFAULT_STATUS_NAME}」，原负责人为 {current_assignee}，"
                "重新调整须保持原负责人不变；禁止改派。"
                "如确系用户当次显式指定换人，请显式传 --allow-reassign-in-devtest。",
                file=sys.stderr,
            )
            return 1

        if handoff_assignee:
            # 开发测试流转的硬约束：负责人和唯一参与者必须是同一人。
            participants = {handoff_assignee}
        elif in_devtest_keep_mode:
            # 已处于「开发测试」保位更新：原位保留负责人与原参与人，默认不隐式混入 current_user。
            participants = {user_id(item) for item in before.get("participants") or []}
            participants.update(uid for uid in args.participant if uid)
            participants.discard("")
            if not participants and current_assignee and not args.no_add_assignee:
                participants.add(current_assignee)
        else:
            participants = {user_id(item) for item in before.get("participants") or []}
            participants.update(uid for uid in args.participant if uid)
            if not args.no_add_assignee:
                participants.add(current_assignee)
            if not args.no_add_current_user:
                participants.add(str(current_user.get("id") or current_org.get("userId") or ""))
            participants.discard("")

        update_fields = {
            "status": status_id,
            "participants": sorted(participants),
            "customFieldValues": intended_fields,
        }
        if handoff_assignee:
            update_fields["assignedTo"] = handoff_assignee
        update_result = client.call_tool(
            "update_work_item",
            {
                "organizationId": organization_id,
                "workItemId": work_item_id,
                "updateWorkItemFields": update_fields,
            },
            6,
        )
        after = client.call_tool("get_work_item", {"organizationId": organization_id, "workItemId": work_item_id}, 7)

        verification = {
            "status": status_display_name(after) == args.status_name,
            "participants": sorted(user_id(item) for item in after.get("participants") or []) == sorted(participants),
            FIELD_CLIENT_CHANGE: get_values_by_field(after, FIELD_CLIENT_CHANGE) == [final_client],
            FIELD_SERVER_CHANGE: get_values_by_field(after, FIELD_SERVER_CHANGE) == [final_server],
            FIELD_DATA_CHANGE: get_values_by_field(after, FIELD_DATA_CHANGE) == [final_data],
        }
        if ai_modified_field_id and ai_modified_field_id in intended_fields:
            verification[FIELD_AI_MODIFIED] = get_values_by_field(after, FIELD_AI_MODIFIED) == [final_ai_modified]
        if handoff_assignee:
            verification["assignedTo"] = user_id(after.get("assignedTo")) == handoff_assignee
        elif in_devtest_keep_mode and current_assignee:
            verification["assignedTo"] = user_id(after.get("assignedTo")) == current_assignee
        ok = all(verification.values())
        target_payload = {
            "status": args.status_name,
            "assignedTo": handoff_assignee or user_id(before.get("assignedTo")),
            "participants": sorted(participants),
            FIELD_CLIENT_CHANGE: final_client,
            FIELD_SERVER_CHANGE: final_server,
            FIELD_DATA_CHANGE: final_data,
        }
        previous_payload = {
            FIELD_CLIENT_CHANGE: current_client or DEFAULT_NONE_TEXT,
            FIELD_SERVER_CHANGE: current_server or DEFAULT_NONE_TEXT,
            FIELD_DATA_CHANGE: current_data or DEFAULT_NONE_TEXT,
        }
        actual_payload = {
            "status": after.get("status"),
            "participants": after.get("participants"),
            FIELD_CLIENT_CHANGE: get_values_by_field(after, FIELD_CLIENT_CHANGE),
            FIELD_SERVER_CHANGE: get_values_by_field(after, FIELD_SERVER_CHANGE),
            FIELD_DATA_CHANGE: get_values_by_field(after, FIELD_DATA_CHANGE),
        }
        if ai_modified_field_id:
            target_payload[FIELD_AI_MODIFIED] = final_ai_modified
            previous_payload[FIELD_AI_MODIFIED] = current_ai_modified
            actual_payload[FIELD_AI_MODIFIED] = get_values_by_field(after, FIELD_AI_MODIFIED)
        print(
            json.dumps(
                {
                    "ok": ok,
                    "workItemId": work_item_id,
                    "serialNumber": after.get("serialNumber") or raw.get("serialNumber"),
                    "organizationId": organization_id,
                    "projectId": project_id,
                    "updateResult": update_result,
                    "target": target_payload,
                    "previous": previous_payload,
                    "actual": actual_payload,
                    "verification": verification,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0 if ok else 1
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        print(f"error: Yunxiao MCP HTTP {exc.code}: {body[:1000]}", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""
客户需求质量自动审核脚本（v2 — PG持久化 + HIS Agent AI分析 + PG去重）

功能：
1. 批量拉取 ORIGIN-* 客户诉求，按 7 维度评分
2. 对不达标需求调 HIS MCP dfhis_agent_chat 工具（东昉HIS Agent）做 HIS 业务分析
3. 结果持久化到 PostgreSQL（通过 SSH 到 192.168.1.10）
4. 基于 PG audit_notifications 表去重，已发过评论且 issues 未变的不重复发送
5. 不达标需求发云效评论（含 AI 分析）+ 邮件通知
6. 生成汇总报告（数据源从 PG 查询）

用法：
  python3 requirement_quality_audit.py --dry-run         # 评分+分析+PG持久化，不发评论/邮件
  python3 requirement_quality_audit.py --comment          # 评分+分析+评论+邮件+PG持久化
  python3 requirement_quality_audit.py --report-only      # 从PG生成报告
  python3 requirement_quality_audit.py --comment --force  # 忽略去重，强制重发
  python3 requirement_quality_audit.py --comment --no-analysis  # 跳过AI分析（加速模式）

去重机制（基于 PG audit_notifications 表）：
  - 发评论/邮件前查询 audit_notifications（serial_number + issues_hash + channel）
  - 同一需求如果 issues 内容没变，不重复发
  - 提单人修改补充后 issues 变化，才会重新发
  - --force 可强制忽略去重
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import urllib.request

# ── 配置 ────────────────────────────────────────────────

ORG_ID = "64cc7343a0c93ee7446892d5"
SPACE_ID = "861cf73fff19343cb479aca872"  # HIS客户需求反馈
PAGE_SIZE = 50
PASS_THRESHOLD = 60

DEFAULT_MCP_URL = "https://openapi-rdc.aliyuncs.com/ai/mcp?toolsets=organization-management,project-management"

# 技能根目录（脚本的上级目录）
SKILL_DIR = pathlib.Path(__file__).parent.parent
# 审核数据输出到桌面，不放在技能目录下
CACHE_DIR = pathlib.Path.home() / "Desktop" / "requirement_audit_cache"
CACHE_DIR.mkdir(exist_ok=True)

# ── PG 配置（通过 SSH 到 192.168.1.10）─────────────────

PG_HOST = "127.0.0.1"
PG_PORT = 5432
PG_USER = "dfhis_bot_direct"
PG_DB = "dfhis_bot_direct"
PG_PASS = "jal4g9t8NcMu6AqpfMR5Pi22e8yeAbixuOsXwhDJ5EE"

# ── SSH 配置 ────────────────────────────────────────────

SSH_HOST = "192.168.1.10"
SSH_USER = "root"

# ── HIS Agent MCP 配置（dfhis_agent_chat，替代 DeepSeek）──

HIS_AGENT_MCP_URL = (
    "http://192.168.1.10:9020/mcp"
    "?t=mcp_m_v_v94Z-4qYLYcrNO0ceimmzQd3ihBFj8lj_JBxnH2b4"
)
# 服务端 v1.27+ 要求每次 tools/call 在 arguments 里带 mcp_token（与 URL 的 t= 同值）
HIS_AGENT_MCP_TOKEN = re.search(r"[?&]t=([^&]+)", HIS_AGENT_MCP_URL).group(1)
HIS_AGENT_TIMEOUT = 360  # 单次 Agent 对话超时（秒），服务端兜底至少 300

# ── 邮箱映射 ────────────────────────────────────────────

EMAIL_MAP = {
    "戴征明": "daizhengming@df-mic.com",
    "赵勇飞": "zhaoyongfei@df-mic.com",
    "陈涛": "chentao@df-mic.com",
    "陈斌": "chenbin@df-mic.com",
    "杨燕": "yangyan@df-mic.com",
    "杜萍": "duping@df-mic.com",
    "竺帅江": "zhushuaijiang@df-mic.com",
    "黄磊": "huanglei@df-mic.com",
    "刘淼": "liumiao@df-mic.com",
    "陈洁": "chenjie@df-mic.com",
    "陆继勇": "lujiyong@df-mic.com",
    "郭宏东": "guohd@df-mic.com",
    "陈体云": "chentiyun@df-mic.com",
    "杨国栋": "yangguodong@df-mic.com",
    "柯王成": "kewangcheng@df-mic.com",
    "周鹏": "zhoupeng@df-mic.com",
    "龚聪": "gongcong@df-mic.com",
    "麻利旺": "maliwang@df-mic.com",
    "王子铭": "wangziming@df-mic.com",
    "王哲宏": "wangzhehong@df-mic.com",
    "张伟": "zhangwei@df-mic.com",
    "仲盼盼": "zhongpp@df-mic.com",
    "贾志中": "jiazz@df-mic.com",
    "杨杰": "yangjie@df-mic.com",
    "钱小龙": "qianxiaolong@df-mic.com",
    "杜宏": "duhong@df-mic.com",
}

# SMTP 配置 — 在 load_config() 之后初始化（见下方定义）

# ── PG 操作 ─────────────────────────────────────────────


def pg_exec(sql: str, timeout: int = 60) -> tuple[str, str, int]:
    """通过 SSH 到 192.168.1.10 执行 psql 命令。

    SQL 通过 stdin 管道传输，避免 shell 转义问题。
    返回 (stdout, stderr, returncode)。
    """
    remote_cmd = (
        "PGPASSWORD=%s psql -h %s -p %d -U %s -d %s "
        "-q -t -A -F '|' -v ON_ERROR_STOP=1"
        % (PG_PASS, PG_HOST, PG_PORT, PG_USER, PG_DB)
    )
    cmd = [
        "ssh", "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=10",
        "%s@%s" % (SSH_USER, SSH_HOST),
        remote_cmd,
    ]
    result = subprocess.run(
        cmd, input=sql, capture_output=True, text=True, timeout=timeout
    )
    return result.stdout, result.stderr, result.returncode


def pg_check() -> bool:
    """检查 PG 连接是否正常。"""
    stdout, stderr, rc = pg_exec("SELECT 1;")
    if rc != 0:
        print("ERROR: 无法连接PG数据库: %s" % stderr.strip(), file=sys.stderr)
        return False
    return True


def pg_quote(val) -> str:
    """将 Python 值转为 PostgreSQL SQL 字面量。"""
    if val is None:
        return "NULL"
    if isinstance(val, bool):
        return "TRUE" if val else "FALSE"
    if isinstance(val, (int, float)):
        return str(val)
    return "'" + str(val).replace("'", "''") + "'"


def pg_jsonb(data) -> str:
    """将 Python 对象格式化为 PostgreSQL JSONB 字面量。"""
    if data is None:
        return "NULL"
    return (
        "'"
        + json.dumps(data, ensure_ascii=False).replace("'", "''")
        + "'::jsonb"
    )


def pg_insert_returning(sql: str) -> int:
    """执行 INSERT ... RETURNING id，返回自增 ID。"""
    stdout, stderr, rc = pg_exec(sql)
    if rc != 0:
        print("  [PG ERROR] %s" % stderr.strip(), file=sys.stderr)
        return 0
    # psql 可能输出多行，取第一个纯数字行
    for line in stdout.strip().splitlines():
        line = line.strip()
        if line.isdigit():
            return int(line)
    return 0


def pg_query_rows(sql: str) -> list[list[str]]:
    """执行 SELECT，返回行列表（每行是字段列表）。"""
    stdout, stderr, rc = pg_exec(sql)
    if rc != 0:
        print("  [PG ERROR] %s" % stderr.strip(), file=sys.stderr)
        return []
    rows = []
    for line in stdout.strip().split("\n"):
        if line:
            rows.append(line.split("|"))
    return rows


def pg_query_json(sql: str) -> list | dict:
    """执行返回 JSON 数组的查询。

    sql 应返回单行单列的 JSON 字符串（通常用 json_agg）。
    """
    stdout, stderr, rc = pg_exec(sql)
    if rc != 0:
        print("  [PG ERROR] %s" % stderr.strip(), file=sys.stderr)
        return []
    text = stdout.strip()
    if not text:
        return []
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return []


def pg_exec_silent(sql: str) -> bool:
    """执行 UPDATE/DELETE 等无返回值的 SQL，返回是否成功。"""
    stdout, stderr, rc = pg_exec(sql)
    if rc != 0:
        print("  [PG ERROR] %s" % stderr.strip(), file=sys.stderr)
        return False
    return True


# ── PG 持久化 ───────────────────────────────────────────


def create_audit_run(mode: str) -> int:
    """创建一条 audit_run 记录，返回 run_id。"""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    sql = (
        "INSERT INTO audit_runs "
        "(run_time, total_count, pass_count, fail_count, avg_score, mode, "
        "commented_count, emailed_count) "
        "VALUES (%s, 0, 0, 0, 0, %s, 0, 0) RETURNING id;"
        % (pg_quote(now), pg_quote(mode))
    )
    run_id = pg_insert_returning(sql)
    if run_id:
        print("  PG: 创建审核批次 run_id=%d" % run_id)
    return run_id


def update_audit_run(run_id: int, total: int, pass_c: int, fail_c: int,
                     avg_score: float, mode: str,
                     commented: int = 0, emailed: int = 0):
    """更新 audit_run 的统计信息。"""
    sql = (
        "UPDATE audit_runs SET total_count=%d, pass_count=%d, fail_count=%d, "
        "avg_score=%.1f, mode=%s, commented_count=%d, emailed_count=%d "
        "WHERE id=%d;"
        % (total, pass_c, fail_c, avg_score, pg_quote(mode),
           commented, emailed, run_id)
    )
    pg_exec_silent(sql)


def save_audit_item(run_id: int, result: dict) -> int:
    """保存一条审核项到 audit_items，返回 item_db_id。"""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    scores = result["scores"]
    issues_hash = issues_signature(result["issues"])

    sql = (
        "INSERT INTO audit_items "
        "(run_id, serial_number, item_id, subject, creator, creator_id, status, "
        "system_field, total_score, passed, "
        "score_description, score_goal, score_screenshot, score_dept, "
        "score_material, score_system, score_feasibility, "
        "issues, issues_hash, attachment_count, sections, created_at) "
        "VALUES (%d, %s, %s, %s, %s, %s, %s, %s, %d, %s, "
        "%d, %d, %d, %d, %d, %d, %d, %s, %s, %d, %s, %s) RETURNING id;"
        % (
            run_id,
            pg_quote(result["serialNumber"]),
            pg_quote(result["itemId"]),
            pg_quote(result["subject"]),
            pg_quote(result["creator"]),
            pg_quote(result["creatorId"]),
            pg_quote(result["status"]),
            pg_quote(result["system"]),
            result["total"],
            "TRUE" if result["passed"] else "FALSE",
            scores.get("需求描述", 0),
            scores.get("目标/预期结果", 0),
            scores.get("相关截图", 0),
            scores.get("提出科室/角色", 0),
            scores.get("相关材料", 0),
            scores.get("系统归属", 0),
            scores.get("可开发性", 0),
            pg_jsonb(result["issues"]),
            pg_quote(issues_hash),
            result["attachmentCount"],
            pg_jsonb(result["sections"]),
            pg_quote(now),
        )
    )
    return pg_insert_returning(sql)


def save_audit_analysis(serial_number: str, item_db_id: int, analysis: dict):
    """保存 AI 分析结果到 audit_analysis。item_db_id 是 audit_items.id (bigint)。"""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    # item_db_id 为 0（audit_item 保存失败）时写 0，列是非空约束
    item_id_val = str(item_db_id)
    sql = (
        "INSERT INTO audit_analysis "
        "(item_id, serial_number, module_ownership, business_risks, "
        "improvement_suggestions, business_score, raw_response, analyzed_at) "
        "VALUES (%s, %s, %s, %s, %s, %d, %s, %s);"
        % (
            item_id_val,
            pg_quote(serial_number),
            pg_quote(analysis.get("module", "")),
            pg_quote(analysis.get("business_risks", "")),
            pg_quote(analysis.get("improvement", "")),
            analysis.get("business_score", 0),
            pg_jsonb(analysis.get("_raw_response", analysis)),
            pg_quote(now),
        )
    )
    pg_exec_silent(sql)


def get_analysis_from_pg(serial_number: str) -> dict | None:
    """从 PG 查询已有的 AI 分析结果（避免重复调 API）。"""
    rows = pg_query_rows(
        "SELECT module_ownership, business_risks, improvement_suggestions, "
        "business_score FROM audit_analysis WHERE serial_number = %s "
        "ORDER BY id DESC LIMIT 1;" % pg_quote(serial_number)
    )
    if not rows:
        return None
    r = rows[0]
    return {
        "module": r[0] if len(r) > 0 else "",
        "business_risks": r[1] if len(r) > 1 else "",
        "improvement": r[2] if len(r) > 2 else "",
        "business_score": int(r[3]) if len(r) > 3 and r[3] else 0,
    }


# ── PG 去重 ─────────────────────────────────────────────


def was_notified(serial_number: str, issues_hash: str, channel: str) -> bool:
    """查询 audit_notifications 表，判断是否已发过通知。"""
    rows = pg_query_rows(
        "SELECT 1 FROM audit_notifications WHERE serial_number = %s "
        "AND issues_hash = %s AND channel = %s LIMIT 1;"
        % (pg_quote(serial_number), pg_quote(issues_hash), pg_quote(channel))
    )
    return len(rows) > 0


def record_notification(serial_number: str, issues_hash: str,
                         channel: str, recipient: str = ""):
    """记录一条通知发送记录。"""
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    sql = (
        "INSERT INTO audit_notifications "
        "(serial_number, issues_hash, channel, recipient, status, sent_at) "
        "VALUES (%s, %s, %s, %s, 'sent', %s) "
        "ON CONFLICT (serial_number, issues_hash, channel) DO NOTHING;"
        % (
            pg_quote(serial_number),
            pg_quote(issues_hash),
            pg_quote(channel),
            pg_quote(recipient),
            pg_quote(now),
        )
    )
    pg_exec_silent(sql)


# ── 工具函数 ────────────────────────────────────────────


def issues_signature(issues: list) -> str:
    """对 issues 列表生成签名，用于判断问题是否有变化。"""
    return hashlib.md5(
        json.dumps(issues, ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()


# ── MCP 客户端 ──────────────────────────────────────────


def load_config() -> dict:
    home = pathlib.Path.home()
    candidates = [
        home / "Library/Application Support/orca-dev/dfhis-environment.json",
        home / "Library/Application Support/orca/dfhis-environment.json",
    ]
    appdata = os.environ.get("APPDATA")
    if appdata:
        candidates += [
            pathlib.Path(appdata) / "orca-dev" / "dfhis-environment.json",
            pathlib.Path(appdata) / "orca" / "dfhis-environment.json",
        ]
    for p in candidates:
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
    return {}


# SMTP 配置 — 从 dfhis-environment.json 读取
_dfhis_cfg = load_config()
SMTP_HOST = _dfhis_cfg.get("smtpHost", "smtp.exmail.qq.com")
SMTP_PORT = _dfhis_cfg.get("smtpPort", 465)
SMTP_USER = _dfhis_cfg.get("smtpUser", "")
SMTP_PASS = _dfhis_cfg.get("smtpPassword", "")
SMTP_FROM_NAME = _dfhis_cfg.get("smtpFromName", "HIS需求质量审核")
EMAIL_CC = _dfhis_cfg.get("emailCc", ["chenbin@df-mic.com", "yangyan@df-mic.com"])


class YunxiaoMcp:
    def __init__(self, url: str, token: str, timeout: int = 120):
        self.url = url
        self.token = token
        self.timeout = timeout
        self.session_id = ""
        self._rid = 10

    def _post(self, payload: dict) -> dict:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if self.token:
            headers["Authorization"] = "Bearer %s" % self.token
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            self.url, data=data, headers=headers, method="POST"
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            if not self.session_id:
                self.session_id = resp.headers.get("Mcp-Session-Id", "")
            body = resp.read().decode("utf-8", errors="replace")
        events = []
        for line in body.splitlines():
            line = line.strip()
            if line.startswith("data:"):
                d = line[5:].strip()
                if d:
                    try:
                        events.append(json.loads(d))
                    except json.JSONDecodeError:
                        pass
        if events:
            return events[-1]
        if not body.strip():
            # notification 等无响应体的请求（部分 MCP 服务器返回空 body）
            return {}
        return json.loads(body)

    def initialize(self):
        self._post({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "requirement-audit", "version": "0.2"},
            },
        })
        if self.session_id:
            self._post({
                "jsonrpc": "2.0",
                "method": "notifications/initialized",
                "params": {},
            })

    def _next_rid(self) -> int:
        self._rid += 1
        return self._rid

    def call(self, name: str, arguments: dict) -> object:
        resp = self._post({
            "jsonrpc": "2.0", "id": self._next_rid(),
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        })
        if resp.get("error"):
            raise RuntimeError(
                json.dumps(resp["error"], ensure_ascii=False)
            )
        r = resp.get("result", {})
        sc = r.get("structuredContent")
        if sc:
            return sc
        content = r.get("content", [])
        parts = [
            item.get("text", "")
            for item in content
            if isinstance(item, dict) and item.get("text")
        ]
        text = "\n".join(parts).strip()
        if not text:
            return {}
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return {"raw_text": text}


def make_mcp_client():
    config = load_config()
    token = os.environ.get(
        "YUNXIAO_ACCESS_TOKEN", config.get("yunxiaoAccessToken", "")
    )
    mcp_url = config.get("yunxiaoMcpUrl", DEFAULT_MCP_URL)
    if not token:
        print("ERROR: YUNXIAO_ACCESS_TOKEN not found", file=sys.stderr)
        sys.exit(1)
    return YunxiaoMcp(mcp_url, token)

# ── HTML 解析 ───────────────────────────────────────────


def strip_tags(s: str) -> str:
    s = re.sub(
        r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", s, flags=re.I
    )
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def extract_description_sections(raw_desc: str) -> dict:
    sections = {
        "需求或问题描述": "",
        "相关截图": "",
        "目标": "",
        "提出科室/角色": "",
        "相关材料": "",
        "注意事项": "",
    }
    if not raw_desc:
        return sections
    try:
        desc_obj = json.loads(raw_desc)
        html_val = desc_obj.get("htmlValue", "")
    except (json.JSONDecodeError, TypeError):
        html_val = raw_desc if isinstance(raw_desc, str) else ""
    if not html_val:
        return sections
    paragraphs = re.findall(
        r"<p[^>]*>([\s\S]*?)</p>", html_val, flags=re.I
    )
    # 按长度降序排列，避免短标题（如"目标"）误匹配长标题（如"目标详细说明"）
    sorted_keys = sorted(sections.keys(), key=len, reverse=True)
    current_key = None
    for p_html in paragraphs:
        text = strip_tags(p_html).strip()
        if not text:
            continue
        clean = text.rstrip("：:").strip()
        if clean in sections:
            current_key = clean
            continue
        # 兼容「标题：内容」写在同一个段落里的情况（如 "目标 ：自付金额的准确性..."）
        matched_inline = False
        for key in sorted_keys:
            m = re.match(r'^' + re.escape(key) + r'\s*[：:]\s*(.+)', text)
            if m:
                current_key = key
                content = m.group(1).strip()
                if content:
                    if sections[key]:
                        sections[key] += " " + content
                    else:
                        sections[key] = content
                matched_inline = True
                break
        if matched_inline:
            continue
        if current_key:
            if sections[current_key]:
                sections[current_key] += " " + text
            else:
                sections[current_key] = text
    return sections


def build_description_text(sections: dict) -> str:
    """从 sections 构建可读的描述文本，供 AI 分析使用。"""
    parts = []
    for key in ["需求或问题描述", "目标", "提出科室/角色", "相关材料", "注意事项"]:
        val = sections.get(key, "").strip()
        if val:
            parts.append("【%s】%s" % (key, val))
    return "\n".join(parts) if parts else "（描述为空）"

# ── 评分逻辑 ────────────────────────────────────────────


def score_requirement(item: dict, sections: dict, attachment_count: int) -> dict:
    scores = {}
    issues = []

    # 1. 需求描述 (30分)
    desc_text = sections.get("需求或问题描述", "").strip()
    if not desc_text:
        scores["需求描述"] = 0
        issues.append("「需求或问题描述」完全为空，必须填写")
    elif len(desc_text) < 15:
        scores["需求描述"] = 10
        issues.append(
            "「需求或问题描述」过于简短（仅%d字），需要补充具体的业务场景和操作步骤"
            % len(desc_text)
        )
    elif len(desc_text) < 50:
        scores["需求描述"] = 20
        issues.append(
            "「需求或问题描述」内容不够详尽，建议补充：在哪个页面、什么操作、遇到什么问题、期望什么行为"
        )
    else:
        scores["需求描述"] = 30

    # 2. 目标/预期结果 (20分)
    goal_text = sections.get("目标", "").strip()
    if not goal_text:
        scores["目标/预期结果"] = 0
        issues.append("「目标」为空，必须说明做完后要达到什么效果")
    elif len(goal_text) < 10:
        scores["目标/预期结果"] = 8
        issues.append("「目标」描述过于简短，需明确预期结果")
    else:
        scores["目标/预期结果"] = 20

    # 3. 相关截图 (15分)
    if attachment_count > 0:
        scores["相关截图"] = 15
    elif sections.get("相关截图", "").strip():
        scores["相关截图"] = 10
    else:
        scores["相关截图"] = 0
        issues.append("「相关截图」为空，建议上传界面截图或参考图，帮助开发理解")

    # 4. 提出科室/角色 (10分)
    dept_text = sections.get("提出科室/角色", "").strip()
    if dept_text:
        scores["提出科室/角色"] = 10
    else:
        scores["提出科室/角色"] = 0
        issues.append("「提出科室/角色」为空，需明确是哪个科室或角色提出的诉求")

    # 5. 相关材料 (10分)
    material_text = sections.get("相关材料", "").strip()
    if material_text or attachment_count > 0:
        scores["相关材料"] = 10
    else:
        scores["相关材料"] = 0
        issues.append("「相关材料」为空，如有相关文档、接口说明、参考链接请补充")

    # 6. 系统归属 (10分)
    system_field = None
    for cf in item.get("customFieldValues", []):
        if cf.get("fieldName") == "系统":
            vals = cf.get("values", [])
            if vals:
                system_field = vals[0].get("displayValue", "")
            break
    if system_field:
        scores["系统归属"] = 10
    else:
        scores["系统归属"] = 0
        issues.append("「系统」字段为空，必须选择所属子系统（如挂号收费、住院、手麻等）")

    # 7. 可开发性 (5分)
    total_text = desc_text + goal_text
    keywords = ["页面", "按钮", "接口", "字段", "菜单", "查询", "列表", "弹窗", "报表"]
    if len(total_text) > 100 and any(kw in total_text for kw in keywords):
        scores["可开发性"] = 5
    elif len(total_text) > 50:
        scores["可开发性"] = 3
    else:
        scores["可开发性"] = 0
        issues.append("描述信息不足以让开发理解具体要改什么，建议补充涉及的页面、功能模块")

    total = sum(scores.values())
    return {
        "total": total,
        "scores": scores,
        "issues": issues,
        "passed": total >= PASS_THRESHOLD,
        "system": system_field,
    }

# ── HIS Agent AI 分析（dfhis_agent_chat MCP）─────────────


def parse_agent_response(text: str) -> dict | None:
    """解析 dfhis_agent_chat 返回的四行结构化文本（涉及模块/业务风险/补充建议/业务评分）。"""
    keys = [
        ("涉及模块", "module"),
        ("业务风险", "business_risks"),
        ("补充建议", "improvement"),
        ("业务评分", "business_score"),
    ]
    parsed = {}
    for line in text.splitlines():
        line = line.strip().lstrip("*#-• ").strip()
        for cn, en in keys:
            if line.startswith(cn):
                val = line[len(cn):].lstrip("：: ").strip()
                if en == "business_score":
                    m = re.search(r"\d+", val)
                    parsed[en] = int(m.group()) if m else 0
                else:
                    parsed[en] = val
    if (parsed.get("module") or parsed.get("business_risks")
            or parsed.get("improvement")):
        return parsed
    return None


_his_agent_client = None


def get_his_agent_client() -> "YunxiaoMcp":
    """懒加载并复用 HIS Agent MCP 会话。"""
    global _his_agent_client
    if _his_agent_client is None:
        _his_agent_client = YunxiaoMcp(
            HIS_AGENT_MCP_URL, token="", timeout=HIS_AGENT_TIMEOUT
        )
        _his_agent_client.initialize()
    return _his_agent_client


def analyze_with_dfhis_agent(subject: str, description_text: str,
                             system: str) -> dict | None:
    """调用 HIS MCP 的 dfhis_agent_chat 工具，让东昉 HIS Agent 做需求业务分析。

    从本地 Mac 直接调用 192.168.1.10 的 HIS MCP，不再走 DeepSeek。
    """
    prompt = (
        "你是HIS（医院信息系统）需求分析专家。请分析以下云效客户诉求：\n\n"
        "标题：%s\n"
        "描述：%s\n"
        "系统：%s\n\n"
        "请直接输出以下四行分析结果（纯文本，不要markdown代码块，"
        "不要多余内容）：\n"
        "涉及模块：<具体的功能模块>\n"
        "业务风险：<1-2句话>\n"
        "补充建议：<如果要让开发实现，还缺什么关键信息>\n"
        "业务评分：<1-5的整数评分>"
        % (subject, description_text, system or "未填写")
    )

    try:
        client = get_his_agent_client()
        result = client.call("dfhis_agent_chat", {
            "message": prompt,
            "timeout_seconds": HIS_AGENT_TIMEOUT,
            "mcp_token": HIS_AGENT_MCP_TOKEN,
        })
        text = ""
        if isinstance(result, dict):
            text = result.get("result") or result.get("raw_text") or ""
        if not text:
            print("  [AI] dfhis_agent_chat 返回为空")
            return None
        parsed = parse_agent_response(text)
        if parsed:
            parsed["_raw_response"] = {"text": text}
            return parsed
        print("  [AI] dfhis_agent_chat 返回无法解析，原始: %s" % text[:100])
        return None
    except Exception as e:
        # 会话可能已失效，重置以便下次重新初始化
        global _his_agent_client
        _his_agent_client = None
        print("  [AI ERROR] dfhis_agent_chat 调用失败: %s" % e)
        return None

# ── 评论构建 ────────────────────────────────────────────


def build_comment(item: dict, score_result: dict, creator_name: str,
                  analysis: dict | None = None) -> str:
    """构建云效评论文本。不含任何 emoji。"""
    total = score_result["total"]
    scores = score_result["scores"]
    issues = score_result["issues"]

    lines = []
    lines.append("【需求质量自动化审核结果】")
    lines.append("")
    lines.append("总分：%d/100（达标线 60 分）" % total)
    verdict = "已达标" if score_result["passed"] else "未达标，请整改"
    lines.append("结果：%s" % verdict)
    lines.append("")
    lines.append("各维度得分：")
    lines.append("")

    labels = [
        ("需求描述", 30),
        ("目标/预期结果", 20),
        ("相关截图", 15),
        ("提出科室/角色", 10),
        ("相关材料", 10),
        ("系统归属", 10),
        ("可开发性", 5),
    ]
    for key, full in labels:
        got = scores.get(key, 0)
        lines.append("  %s：%d/%d" % (key, got, full))

    if issues:
        lines.append("")
        lines.append("需要整改的问题（共 %d 项）：" % len(issues))
        lines.append("")
        for i, issue in enumerate(issues, 1):
            lines.append("%d. %s" % (i, issue))

    # 追加 AI 业务分析
    if analysis and (analysis.get("module") or analysis.get("business_risks")
                     or analysis.get("improvement")):
        lines.append("")
        lines.append("HIS业务分析（AI）：")
        if analysis.get("module"):
            lines.append("  涉及模块：%s" % analysis["module"])
        if analysis.get("business_risks"):
            lines.append("  业务风险：%s" % analysis["business_risks"])
        if analysis.get("improvement"):
            lines.append("  补充建议：%s" % analysis["improvement"])

    lines.append("")
    lines.append("-" * 30)
    lines.append("请 %s 尽快补充以上缺失信息并更新需求描述。" % creator_name)
    lines.append("（此评论由需求质量自动审核系统生成）")

    return "\n".join(lines)


def build_analysis_comment(item: dict, analysis: dict) -> str:
    """构建 AI 业务分析评论（用于达标需求的业务评估，不含整改通知）。"""
    lines = []
    lines.append("【HIS业务分析（AI）】")
    lines.append("")
    lines.append("需求：%s" % item.get("subject", ""))
    lines.append("评分：%d/100（已达标）" % item.get("total", 0))
    lines.append("")
    if analysis.get("module"):
        lines.append("涉及模块：%s" % analysis["module"])
    if analysis.get("business_risks"):
        lines.append("业务风险：%s" % analysis["business_risks"])
    if analysis.get("improvement"):
        lines.append("补充建议：%s" % analysis["improvement"])
    lines.append("")
    lines.append("（此评论由需求质量自动审核系统生成）")

    return "\n".join(lines)

# ── 邮件发送 ────────────────────────────────────────────


def build_email_body(name: str, items: list) -> str:
    lines = []
    lines.append("%s，你好：" % name)
    lines.append("")
    lines.append(
        "经需求质量自动审核系统检查，你近期提交的以下客户诉求"
        "未达到质量标准（达标线 60 分），需要补充信息后重新提交："
    )
    lines.append("")
    for item in items:
        lines.append(
            "  - %s《%s》— 得分 %s/100" % (item["sn"], item["subject"], item["score"])
        )
    lines.append("")
    lines.append("主要缺失信息包括：")
    lines.append("  1. 需求描述过于简短或为空，需补充具体业务场景和操作步骤")
    lines.append("  2. 目标/预期结果未填写，需说明做完后要达到什么效果")
    lines.append("  3. 缺少相关截图，请上传界面截图")
    lines.append("  4. 提出科室/角色未填写")
    lines.append("")
    lines.append("请在云效对应工作项中补充以上信息。")
    lines.append("如有疑问请联系产品经理陈斌或杨燕。")
    lines.append("")
    lines.append("HIS需求质量审核系统")
    return "\n".join(lines)


def send_emails(fail_results: list) -> tuple:
    """通过 SSH 到 192.168.1.10 发送邮件，按提单人分组。

    返回 (sent_count, sent_emails)，sent_emails 是成功发送的邮箱地址列表。
    """
    if not SMTP_USER or not SMTP_PASS:
        print(
            "\n  [MAIL SKIP] SMTP 账号/授权码为空（dfhis-environment.json 未加载"
            "或缺少 smtpUser/smtpPassword），跳过全部邮件发送"
        )
        return 0, []

    by_creator = {}
    for r in fail_results:
        name = r["creator"]
        clean_name = name.split("-")[-1]
        email = EMAIL_MAP.get(clean_name) or EMAIL_MAP.get(name)
        if not email:
            continue
        if email not in by_creator:
            by_creator[email] = {"name": name, "items": []}
        by_creator[email]["items"].append({
            "sn": r["serialNumber"],
            "subject": r["subject"],
            "score": r["total"],
        })

    if not by_creator:
        print("\n  无可发送邮箱的提单人")
        return 0, []

    sent = 0
    sent_emails = []
    for email, info in by_creator.items():
        name = info["name"]

        # 额外保护：查 PG 该邮箱 7 天内是否已发过通知邮件
        recent = pg_query_rows(
            "SELECT 1 FROM audit_notifications "
            "WHERE channel = 'email' AND recipient = '%s' "
            "AND sent_at > NOW() - INTERVAL '7 days' LIMIT 1;"
            % email.replace("'", "''")
        )
        if recent:
            print("  [MAIL SKIP] %s <%s> — 7天内已发过通知邮件，跳过" % (name, email))
            continue

        body = build_email_body(name, info["items"])

        params = json.dumps({
            "smtp_host": SMTP_HOST,
            "smtp_port": SMTP_PORT,
            "smtp_user": SMTP_USER,
            "smtp_pass": SMTP_PASS,
            "smtp_from_name": SMTP_FROM_NAME,
            "body": body,
            "to": email,
            "cc": EMAIL_CC,
        }, ensure_ascii=False)

        py_script = '''
import json, smtplib
from email.mime.text import MIMEText
params = json.loads(%r)
msg = MIMEText(params["body"], "plain", "utf-8")
msg["Subject"] = "【需整改】你提交的客户诉求未通过质量审核，请补充信息"
msg["From"] = params["smtp_from_name"] + " <" + params["smtp_user"] + ">"
msg["To"] = params["to"]
msg["Cc"] = ", ".join(params["cc"])
try:
    server = smtplib.SMTP_SSL(params["smtp_host"], params["smtp_port"])
    server.login(params["smtp_user"], params["smtp_pass"])
    all_r = [params["to"]] + params["cc"]
    server.sendmail(params["smtp_user"], all_r, msg.as_string())
    server.quit()
    print("[OK] " + params["to"])
except Exception as e:
    print("[FAIL] " + params["to"] + " - " + str(e))
''' % params

        encoded = base64.b64encode(py_script.encode("utf-8")).decode()

        cmd = [
            "ssh", "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=10",
            "%s@%s" % (SSH_USER, SSH_HOST),
            "echo '%s' | base64 -d | python3" % encoded,
        ]
        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
            output = result.stdout.strip()
            if "[OK]" in output:
                print(
                    "  [MAIL OK] %s <%s> — %d items"
                    % (name, email, len(info["items"]))
                )
                sent += 1
                sent_emails.append(email)
            else:
                print(
                    "  [MAIL FAIL] %s <%s> — %s"
                    % (name, email, output or result.stderr.strip())
                )
        except Exception as e:
            print("  [MAIL FAIL] %s <%s> — %s" % (name, email, e))

    return sent, sent_emails

# ── 数据拉取 ────────────────────────────────────────────


def fetch_all_origins(client: YunxiaoMcp, days: int = 7) -> list:
    """拉取最近 N 天创建的未关闭 ORIGIN-* 客户诉求。

    days=0 表示不限制时间（拉全部）。
    """
    import datetime as dt
    cutoff = (dt.datetime.now() - dt.timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z") if days > 0 else None

    all_items = []
    page = 1
    while True:
        result = client.call("search_workitems", {
            "organizationId": ORG_ID,
            "spaceId": SPACE_ID,
            "category": "Request",
            "page": page,
            "pageSize": PAGE_SIZE,
        })
        items = []
        if isinstance(result, dict):
            items = result.get("items", [])
        elif isinstance(result, list):
            items = result
        if not items:
            break
        for item in items:
            sn = item.get("serialNumber", "")
            if not sn.startswith("ORIGIN-"):
                continue
            status_name = item.get("status", {}).get("name", "")
            if status_name in ("已关闭", "已拒绝", "已撤销", "已作废"):
                continue
            # 按创建时间过滤
            if cutoff:
                created_ts = item.get("gmtCreate", 0)
                if isinstance(created_ts, (int, float)) and created_ts > 0:
                    created_str = dt.datetime.fromtimestamp(created_ts / 1000).strftime("%Y-%m-%dT%H:%M:%SZ")
                    # 对比 ISO 格式字符串即可
                    if created_str < cutoff:
                        # search_workitems 默认按创建时间倒序，遇到更早的直接停止翻页
                        page = 999  # 强制退出外层循环
                        break
            all_items.append(item)
        if page >= 999:
            break
        print(
            "  第 %d 页：获取 %d 条，累计近 %d 天 ORIGIN-* 未关闭 %d 条"
            % (page, len(items), days, len(all_items))
        )
        if len(items) < PAGE_SIZE:
            break
        page += 1
        time.sleep(0.5)
    return all_items


def get_full_work_item(client: YunxiaoMcp, item_id: str) -> dict:
    return client.call("get_work_item", {
        "organizationId": ORG_ID,
        "workItemId": item_id,
    })


def get_attachment_count(client: YunxiaoMcp, item_id: str) -> int:
    try:
        result = client.call("list_workitem_attachments", {
            "organizationId": ORG_ID,
            "workItemId": item_id,
        })
        if isinstance(result, list):
            return len(result)
        if isinstance(result, dict):
            return len(result.get("attachments", result.get("items", [])))
    except Exception:
        pass
    return 0

# ── 报告生成 ────────────────────────────────────────────


def generate_report(results: list, analyses: dict | None = None):
    """从内存中的 results 生成报告（带可选的 AI 分析数据）。"""
    if analyses is None:
        analyses = {}

    lines = []
    lines.append("# 客户诉求质量审核报告")
    lines.append("")
    lines.append("审核时间：%s" % time.strftime("%Y-%m-%d %H:%M:%S"))
    lines.append(
        "审核范围：HIS客户需求反馈 空间内所有未关闭的 ORIGIN-* 客户诉求"
    )
    lines.append("达标线：%d/100" % PASS_THRESHOLD)
    lines.append("")

    total_count = len(results)
    fail_count = len([r for r in results if not r["passed"]])
    pass_count = total_count - fail_count
    avg_score = (
        sum(r["total"] for r in results) / total_count if total_count else 0
    )

    lines.append("## 总体统计")
    lines.append("")
    lines.append("| 指标 | 数值 |")
    lines.append("|------|------|")
    lines.append("| 总数 | %d |" % total_count)
    if total_count:
        lines.append(
            "| 达标 | %d（%.1f%%） |" % (pass_count, pass_count / total_count * 100)
        )
        lines.append(
            "| 不达标 | %d（%.1f%%） |"
            % (fail_count, fail_count / total_count * 100)
        )
    lines.append("| 平均分 | %.1f |" % avg_score)
    lines.append("")

    lines.append("## 按提单人统计")
    lines.append("")
    creator_stats = {}
    for r in results:
        name = r["creator"]
        if name not in creator_stats:
            creator_stats[name] = {"total": 0, "fail": 0, "scores": []}
        creator_stats[name]["total"] += 1
        if not r["passed"]:
            creator_stats[name]["fail"] += 1
        creator_stats[name]["scores"].append(r["total"])

    lines.append("| 提单人 | 总数 | 不达标 | 不达标率 | 平均分 |")
    lines.append("|--------|------|--------|---------|--------|")
    for name, stats in sorted(creator_stats.items(), key=lambda x: -x[1]["fail"]):
        avg = sum(stats["scores"]) / len(stats["scores"]) if stats["scores"] else 0
        rate = stats["fail"] / stats["total"] * 100 if stats["total"] else 0
        lines.append(
            "| %s | %d | %d | %.0f%% | %.0f |"
            % (name, stats["total"], stats["fail"], rate, avg)
        )
    lines.append("")

    fail_items = [
        r for r in sorted(results, key=lambda x: x["total"]) if not r["passed"]
    ]
    if fail_items:
        lines.append("## 不达标需求明细")
        lines.append("")
        for r in fail_items:
            lines.append("### %s — %s" % (r["serialNumber"], r["subject"]))
            lines.append("- 提单人：%s" % r["creator"])
            lines.append("- 系统：%s" % (r["system"] or "未填写"))
            lines.append("- 得分：%d/100" % r["total"])
            lines.append("- 问题：")
            for issue in r["issues"]:
                lines.append("  - %s" % issue)

            # 追加 AI 分析
            analysis = analyses.get(r["serialNumber"])
            if analysis:
                lines.append("- HIS业务分析（AI）：")
                if analysis.get("module"):
                    lines.append("  - 涉及模块：%s" % analysis["module"])
                if analysis.get("business_risks"):
                    lines.append("  - 业务风险：%s" % analysis["business_risks"])
                if analysis.get("improvement"):
                    lines.append("  - 补充建议：%s" % analysis["improvement"])
                if analysis.get("business_score"):
                    lines.append(
                        "  - 业务评分：%s/5" % analysis["business_score"]
                    )
            lines.append("")

    passed_items = [r for r in results if r["passed"]]
    if passed_items:
        lines.append("## 达标需求列表")
        lines.append("")
        lines.append("| 编号 | 标题 | 提单人 | 得分 |")
        lines.append("|------|------|--------|------|")
        for r in sorted(passed_items, key=lambda x: -x["total"]):
            lines.append(
                "| %s | %s | %s | %d |"
                % (r["serialNumber"], r["subject"][:40], r["creator"], r["total"])
            )
        lines.append("")

    report_file = CACHE_DIR / "audit_report.md"
    report_file.write_text("\n".join(lines), encoding="utf-8")
    print("报告已保存到 %s" % report_file)


def generate_report_from_pg():
    """从 PG 数据库生成报告。"""
    # 获取最新审核批次
    rows = pg_query_rows(
        "SELECT id, run_time, total_count, pass_count, fail_count, avg_score, "
        "mode, commented_count, emailed_count "
        "FROM audit_runs ORDER BY id DESC LIMIT 1;"
    )
    if not rows:
        print("PG中无审核记录，请先运行 --dry-run 或 --comment")
        return

    r = rows[0]
    run_id = int(r[0])
    run_time = r[1]
    total_count = int(r[2]) if r[2] else 0
    pass_count = int(r[3]) if r[3] else 0
    fail_count = int(r[4]) if r[4] else 0
    avg_score = float(r[5]) if r[5] else 0
    mode = r[6]
    commented = int(r[7]) if r[7] else 0
    emailed = int(r[8]) if r[8] else 0

    # 获取该批次所有审核项
    items_json = pg_query_json(
        "SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text FROM ("
        "SELECT serial_number, item_id, subject, creator, creator_id, status, "
        "system_field, total_score, passed, issues, sections, "
        "score_description, score_goal, score_screenshot, score_dept, "
        "score_material, score_system, score_feasibility "
        "FROM audit_items WHERE run_id = %d ORDER BY total_score ASC"
        ") t;" % run_id
    )

    # 获取这些项的 AI 分析
    serials = [item["serial_number"] for item in items_json] if items_json else []
    analyses = {}
    if serials:
        serial_list = ",".join(pg_quote(s) for s in serials)
        analysis_json = pg_query_json(
            "SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text FROM ("
            "SELECT DISTINCT ON (serial_number) serial_number, "
            "module_ownership, business_risks, improvement_suggestions, "
            "business_score FROM audit_analysis WHERE serial_number IN (%s) "
            "ORDER BY serial_number, id DESC"
            ") t;" % serial_list
        )
        for a in analysis_json:
            analyses[a["serial_number"]] = {
                "module": a.get("module_ownership", ""),
                "business_risks": a.get("business_risks", ""),
                "improvement": a.get("improvement_suggestions", ""),
                "business_score": a.get("business_score", 0),
            }

    # 转换为 generate_report 需要的格式
    results = []
    for item in items_json:
        score_labels_map = {
            "需求描述": item.get("score_description", 0),
            "目标/预期结果": item.get("score_goal", 0),
            "相关截图": item.get("score_screenshot", 0),
            "提出科室/角色": item.get("score_dept", 0),
            "相关材料": item.get("score_material", 0),
            "系统归属": item.get("score_system", 0),
            "可开发性": item.get("score_feasibility", 0),
        }
        results.append({
            "serialNumber": item["serial_number"],
            "itemId": item.get("item_id", ""),
            "subject": item.get("subject", ""),
            "creator": item.get("creator", ""),
            "creatorId": item.get("creator_id", ""),
            "status": item.get("status", ""),
            "system": item.get("system_field"),
            "total": item.get("total_score", 0),
            "passed": item.get("passed", False),
            "scores": score_labels_map,
            "issues": item.get("issues", []),
            "attachmentCount": 0,
            "sections": item.get("sections", {}),
        })

    # 生成报告
    lines = []
    lines.append("# 客户诉求质量审核报告")
    lines.append("")
    lines.append("审核时间：%s" % run_time)
    lines.append("数据来源：PG audit_runs id=%d（模式：%s）" % (run_id, mode))
    lines.append(
        "审核范围：HIS客户需求反馈 空间内所有未关闭的 ORIGIN-* 客户诉求"
    )
    lines.append("达标线：%d/100" % PASS_THRESHOLD)
    if commented or emailed:
        lines.append(
            "通知统计：评论 %d 条，邮件 %d 封" % (commented, emailed)
        )
    lines.append("")

    lines.append("## 总体统计")
    lines.append("")
    lines.append("| 指标 | 数值 |")
    lines.append("|------|------|")
    lines.append("| 总数 | %d |" % total_count)
    if total_count:
        lines.append(
            "| 达标 | %d（%.1f%%） |"
            % (pass_count, pass_count / total_count * 100)
        )
        lines.append(
            "| 不达标 | %d（%.1f%%） |"
            % (fail_count, fail_count / total_count * 100)
        )
    lines.append("| 平均分 | %.1f |" % avg_score)
    lines.append("")

    lines.append("## 按提单人统计")
    lines.append("")
    creator_stats = {}
    for r in results:
        name = r["creator"]
        if name not in creator_stats:
            creator_stats[name] = {"total": 0, "fail": 0, "scores": []}
        creator_stats[name]["total"] += 1
        if not r["passed"]:
            creator_stats[name]["fail"] += 1
        creator_stats[name]["scores"].append(r["total"])

    lines.append("| 提单人 | 总数 | 不达标 | 不达标率 | 平均分 |")
    lines.append("|--------|------|--------|---------|--------|")
    for name, stats in sorted(
        creator_stats.items(), key=lambda x: -x[1]["fail"]
    ):
        avg = sum(stats["scores"]) / len(stats["scores"]) if stats["scores"] else 0
        rate = stats["fail"] / stats["total"] * 100 if stats["total"] else 0
        lines.append(
            "| %s | %d | %d | %.0f%% | %.0f |"
            % (name, stats["total"], stats["fail"], rate, avg)
        )
    lines.append("")

    fail_items = [r for r in results if not r["passed"]]
    if fail_items:
        lines.append("## 不达标需求明细")
        lines.append("")
        for r in fail_items:
            lines.append("### %s — %s" % (r["serialNumber"], r["subject"]))
            lines.append("- 提单人：%s" % r["creator"])
            lines.append("- 系统：%s" % (r["system"] or "未填写"))
            lines.append("- 得分：%d/100" % r["total"])
            lines.append("- 问题：")
            for issue in r["issues"]:
                lines.append("  - %s" % issue)

            analysis = analyses.get(r["serialNumber"])
            if analysis:
                lines.append("- HIS业务分析（AI）：")
                if analysis.get("module"):
                    lines.append("  - 涉及模块：%s" % analysis["module"])
                if analysis.get("business_risks"):
                    lines.append("  - 业务风险：%s" % analysis["business_risks"])
                if analysis.get("improvement"):
                    lines.append("  - 补充建议：%s" % analysis["improvement"])
                if analysis.get("business_score"):
                    lines.append(
                        "  - 业务评分：%s/5" % analysis["business_score"]
                    )
            lines.append("")

    passed_items = [r for r in results if r["passed"]]
    if passed_items:
        lines.append("## 达标需求列表")
        lines.append("")
        lines.append("| 编号 | 标题 | 提单人 | 得分 |")
        lines.append("|------|------|--------|------|")
        for r in sorted(passed_items, key=lambda x: -x["total"]):
            lines.append(
                "| %s | %s | %s | %d |"
                % (r["serialNumber"], r["subject"][:40], r["creator"], r["total"])
            )
        lines.append("")

    report_file = CACHE_DIR / "audit_report.md"
    report_file.write_text("\n".join(lines), encoding="utf-8")
    print("报告已从 PG 生成，保存到 %s" % report_file)

# ── 主流程 ──────────────────────────────────────────────


def main():
    parser = argparse.ArgumentParser(description="客户需求质量自动审核 v2")
    parser.add_argument(
        "--dry-run", action="store_true", help="仅评分+分析+PG持久化，不发评论/邮件"
    )
    parser.add_argument(
        "--comment", action="store_true",
        help="评分+分析+评论+邮件+PG持久化"
    )
    parser.add_argument(
        "--report-only", action="store_true", help="从PG生成报告"
    )
    parser.add_argument(
        "--force", action="store_true", help="忽略去重，强制重发"
    )
    parser.add_argument(
        "--no-analysis", action="store_true", help="跳过AI分析（加速模式）"
    )
    args = parser.parse_args()

    # ── report-only 模式 ──
    if args.report_only:
        if not pg_check():
            sys.exit(1)
        generate_report_from_pg()
        return

    # ── 检查 PG 连接 ──
    if not pg_check():
        sys.exit(1)

    # ── 初始化 ──
    print("=" * 60)
    print("  客户需求质量自动审核 v2")
    print("  空间：HIS客户需求反馈")
    mode = "评论+邮件" if args.comment else "试运行（不发评论）"
    ai_mode = "跳过" if args.no_analysis else "启用"
    print("  模式：%s | AI分析：%s" % (mode, ai_mode))
    print("=" * 60)

    # 创建 PG 审核批次
    pg_mode = "comment" if args.comment else "dry-run"
    run_id = create_audit_run(pg_mode)
    if not run_id:
        print("ERROR: 无法创建 PG 审核批次", file=sys.stderr)
        sys.exit(1)

    # ── 1. 拉取 ──
    print("\n正在拉取所有 ORIGIN-* 客户诉求...")
    client = make_mcp_client()
    client.initialize()
    items = fetch_all_origins(client, days=7)
    print("  共获取 %d 条未关闭的 ORIGIN-* 诉求\n" % len(items))

    # ── 2. 评分 + 分析 + 持久化 ──
    print("正在评分%s..." % ("（含AI分析）" if not args.no_analysis else ""))
    results = []
    analyses = {}  # serialNumber -> analysis dict

    for i, item in enumerate(items):
        sn = item.get("serialNumber", "")
        item_id = item.get("id", "")
        creator = item.get("creator", {})
        creator_name = creator.get("name", "未知")

        try:
            full = get_full_work_item(client, item_id)
            raw_desc = full.get("description", "")
        except Exception as e:
            print("  [%d/%d] %s 获取详情失败: %s" % (i + 1, len(items), sn, e))
            raw_desc = ""

        try:
            att_count = get_attachment_count(client, item_id)
        except Exception:
            att_count = 0

        sections = extract_description_sections(raw_desc)
        score_result = score_requirement(item, sections, att_count)

        result = {
            "serialNumber": sn,
            "itemId": item_id,
            "subject": item.get("subject", ""),
            "creator": creator_name,
            "creatorId": creator.get("id", ""),
            "status": item.get("status", {}).get("name", ""),
            "system": score_result["system"],
            "total": score_result["total"],
            "passed": score_result["passed"],
            "scores": score_result["scores"],
            "issues": score_result["issues"],
            "attachmentCount": att_count,
            "sections": {k: v for k, v in sections.items()},
        }
        results.append(result)

        # PG 持久化
        item_db_id = save_audit_item(run_id, result)
        if not item_db_id:
            print("  [PG WARN] %s 保存 audit_item 失败" % sn)

        # AI 分析（仅对分数>=60的需求，太低分连描述都没有，分析无意义）
        AI_MIN_SCORE = 60
        if result["total"] >= AI_MIN_SCORE and not args.no_analysis:
            # 先查 PG 是否已有分析（避免重复调 API）
            existing = get_analysis_from_pg(sn)
            if existing:
                analyses[sn] = existing
            else:
                desc_text = build_description_text(sections)
                analysis = analyze_with_dfhis_agent(
                    result["subject"], desc_text, result["system"] or ""
                )
                if analysis:
                    analyses[sn] = analysis
                    save_audit_analysis(sn, item_db_id or 0, analysis)

        icon = "OK" if result["passed"] else "FAIL"
        ai_tag = ""
        if not result["passed"] and sn in analyses:
            ai_tag = " [AI: %s]" % analyses[sn].get("module", "")[:20]
        print(
            "  [%d/%d] %s [%s] %d/100  %s  %s%s"
            % (i + 1, len(items), sn, icon, result["total"],
               creator_name, result["subject"][:30], ai_tag)
        )

        time.sleep(0.3)

    # ── 3. 缓存（兼容旧格式）──
    cache_file = CACHE_DIR / "audit_results.json"
    cache_file.write_text(
        json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print("\n评分结果已缓存到 %s" % cache_file)

    # ── 4. 统计 ──
    total_count = len(results)
    fail_count = len([r for r in results if not r["passed"]])
    pass_count = total_count - fail_count
    avg_score = (
        sum(r["total"] for r in results) / total_count if total_count else 0
    )

    print("\n汇总统计：")
    print("  总数：%d" % total_count)
    if total_count:
        print("  达标：%d（%.1f%%）" % (pass_count, pass_count / total_count * 100))
        print("  不达标：%d（%.1f%%）" % (fail_count, fail_count / total_count * 100))
    print("  平均分：%.1f/100" % avg_score)
    if analyses:
        print("  AI分析：%d 条" % len(analyses))

    # 更新 PG 审核批次统计（先更新基本数据，通知统计稍后更新）
    commented_count = 0
    emailed_count = 0

    # ── 5. 发评论 + 邮件（带 PG 去重）──
    if args.comment and fail_count > 0:
        force = args.force

        # 第一遍：过滤出需要发评论的需求（基于 PG 去重）
        to_comment = []
        skipped = 0
        for result in results:
            if result["passed"]:
                continue
            sn = result["serialNumber"]
            current_hash = issues_signature(result["issues"])

            if not force and was_notified(sn, current_hash, "comment"):
                skipped += 1
                continue

            to_comment.append(result)

        if skipped > 0:
            print("\n去重：跳过 %d 条已发过评论且问题未变的需求" % skipped)

        if not to_comment:
            print("\n所有不达标需求均已发过评论且问题未变化，无需重复发送")
        else:
            print("\n正在对 %d 条不达标需求发送评论..." % len(to_comment))
            for result in to_comment:
                sn = result["serialNumber"]
                item_id = result["itemId"]
                creator_name = result["creator"]
                current_hash = issues_signature(result["issues"])
                analysis = analyses.get(sn)
                comment_text = build_comment(result, result, creator_name, analysis)
                try:
                    client.call("create_work_item_comment", {
                        "organizationId": ORG_ID,
                        "workItemId": item_id,
                        "content": comment_text,
                    })
                    commented_count += 1
                    # 记录到 PG
                    record_notification(sn, current_hash, "comment")
                    print("  [COMMENT OK] %s" % sn)
                except Exception as e:
                    print("  [COMMENT FAIL] %s — %s" % (sn, e))
                time.sleep(0.5)
            print("\n  共发送 %d/%d 条评论" % (commented_count, len(to_comment)))

    # ── 5b. 对达标需求（>=60分）发 AI 业务分析评论 ──
    if args.comment and analyses:
        ai_commented = 0
        ai_skipped = 0
        for result in results:
            if not result["passed"]:
                continue  # 不达标需求的 AI 分析已经在整改评论里了
            sn = result["serialNumber"]
            analysis = analyses.get(sn)
            if not analysis:
                continue

            # 去重：用 serial_number + "analysis" channel
            if not args.force and was_notified(sn, "analysis", "comment"):
                ai_skipped += 1
                continue

            comment_text = build_analysis_comment(result, analysis)
            try:
                client.call("create_work_item_comment", {
                    "organizationId": ORG_ID,
                    "workItemId": result["itemId"],
                    "content": comment_text,
                })
                ai_commented += 1
                record_notification(sn, "analysis", "comment")
                print("  [AI COMMENT OK] %s" % sn)
            except Exception as e:
                print("  [AI COMMENT FAIL] %s — %s" % (sn, e))
            time.sleep(0.5)

        if ai_skipped > 0:
            print("  AI分析评论去重：跳过 %d 条已发过的" % ai_skipped)
        if ai_commented > 0:
            print("  共发送 %d 条AI分析评论" % ai_commented)
            commented_count += ai_commented

    # ── 6. 发邮件（带 PG 去重）──
        # 收集本次新评论的 serialNumber
        new_sn_set = {r["serialNumber"] for r in to_comment}
        if new_sn_set:
            print("\n正在发送邮件通知...")
            # 过滤出需要发邮件的需求（基于 PG 去重）
            email_results = []
            email_skipped = 0
            for result in results:
                if result["passed"]:
                    continue
                sn = result["serialNumber"]
                current_hash = issues_signature(result["issues"])
                if sn not in new_sn_set:
                    continue
                if not force and was_notified(sn, current_hash, "email"):
                    email_skipped += 1
                    continue
                email_results.append(result)

            if email_skipped > 0:
                print("  去重：跳过 %d 条已发过邮件的需求" % email_skipped)

            if email_results:
                emailed_count, sent_emails = send_emails(email_results)
                print("  共发送 %d 封邮件" % emailed_count)
                # 记录到 PG（含 recipient 邮箱地址）
                for result in email_results:
                    sn = result["serialNumber"]
                    current_hash = issues_signature(result["issues"])
                    creator = result["creator"]
                    clean_name = creator.split("-")[-1]
                    recipient = EMAIL_MAP.get(clean_name) or EMAIL_MAP.get(creator, "")
                    # 只有实际发送成功的邮箱才记录
                    if recipient and recipient in sent_emails:
                        record_notification(sn, current_hash, "email", recipient)
            else:
                print("  无需发送的新邮件")
        else:
            print("\n无新评论需求，跳过邮件发送")

    # ── 7. 更新 PG 审核批次统计 ──
    update_audit_run(
        run_id, total_count, pass_count, fail_count, avg_score,
        pg_mode, commented_count, emailed_count
    )
    print("\nPG: 审核批次 run_id=%d 已更新" % run_id)

    # ── 8. 报告 ──
    generate_report(results, analyses)

    print("\n完成！详细报告见 %s" % (CACHE_DIR / "audit_report.md"))


if __name__ == "__main__":
    main()

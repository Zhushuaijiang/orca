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
import hashlib
import html
from html.parser import HTMLParser
import inspect
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import stat
import urllib.error
import urllib.parse
import urllib.request
import uuid

# ── 配置 ────────────────────────────────────────────────

ORG_ID = "64cc7343a0c93ee7446892d5"
SPACE_ID = "861cf73fff19343cb479aca872"  # HIS客户需求反馈
PAGE_SIZE = 50
MAX_SEARCH_DEPTH = 10000  # 云效 search_workitems 限制：page * perPage <= 10000
PASS_THRESHOLD = 60
RECTIFY_SKIP_STATUSES = frozenset({"发布完成", "已完成"})
SECTION_KEYS = (
    "需求或问题描述",
    "相关截图",
    "目标",
    "提出科室/角色",
    "相关材料",
    "注意事项",
)

DEFAULT_MCP_URL = "https://openapi-rdc.aliyuncs.com/ai/mcp?toolsets=organization-management,project-management"

# 技能根目录（脚本的上级目录）
SKILL_DIR = pathlib.Path(__file__).parent.parent
# 审核数据输出到桌面，不放在技能目录下
CACHE_DIR = pathlib.Path.home() / "Desktop" / "requirement_audit_cache"

# ── 凭据与安全配置（严格环境变量 / 可选 0600 env 文件）──

ENV_FILE_VAR = "REQ_AUDIT_ENV_FILE"
PG_PASS_ENV = "REQ_AUDIT_PG_PASS"
HIS_MCP_TOKEN_ENV = "REQ_AUDIT_HIS_MCP_TOKEN"
HIS_MCP_URL_ENV = "REQ_AUDIT_HIS_MCP_URL"
YUNXIAO_TOKEN_ENV = "YUNXIAO_ACCESS_TOKEN"
SMTP_USER_ENV = "REQ_AUDIT_SMTP_USER"
SMTP_PASS_ENV = "REQ_AUDIT_SMTP_PASS"
SMTP_HOST_ENV = "REQ_AUDIT_SMTP_HOST"
SMTP_PORT_ENV = "REQ_AUDIT_SMTP_PORT"
SMTP_FROM_NAME_ENV = "REQ_AUDIT_SMTP_FROM_NAME"

DEFAULT_HIS_AGENT_MCP_URL = "http://192.168.1.10:9020/mcp"
HIS_AGENT_TIMEOUT = 360  # 单次 Agent 对话超时（秒），服务端兜底至少 300

_URL_SECRET_QUERY_RX = re.compile(
    r"""([?&](?:t|token|access_token|api_key|apikey|key|secret|password|passwd|pwd)=)([^&\s'"`#\)>\]]+)""",
    re.IGNORECASE,
)
_AUTH_HEADER_RX = re.compile(
    r"((?:Authorization\s*[:=]\s*)?(?:Bearer|Basic)\s+)([A-Za-z0-9\-_.+/=]{8,})",
    re.IGNORECASE,
)
_PGPASSWORD_RX = re.compile(r"""(\bPGPASSWORD=)([^\s'"`$;|&]+)""")
_ACTIVE_SECRETS: set[str] = set()
_ENV_FILE_CACHE: dict[str, str] | None = None
_ENV_FILE_CACHE_PATH: str | None = None


class CredentialConfigError(RuntimeError):
    """凭据缺失或 0600 凭据文件配置不安全时抛出（fail-closed）。"""

    def __init__(self, message: str, missing_vars: list[str] | None = None):
        super().__init__(message)
        self.missing_vars = list(missing_vars or [])


def _register_secret(value: str) -> str:
    val = (value or "").strip()
    if val:
        _ACTIVE_SECRETS.add(val)
    return val


def redact_secrets(text: str, extra_secrets: tuple[str, ...] | list[str] = ()) -> str:
    """对日志与异常文本做脱敏，确保绝不输出凭据原文。"""
    if not text:
        return ""
    out = str(text)
    candidates = set(_ACTIVE_SECRETS)
    for item in extra_secrets:
        if item and str(item).strip():
            candidates.add(str(item).strip())
    for secret in sorted(candidates, key=len, reverse=True):
        if len(secret) >= 4 and secret in out:
            out = out.replace(secret, "<REDACTED>")
    out = _URL_SECRET_QUERY_RX.sub(r"\1<REDACTED>", out)
    out = _AUTH_HEADER_RX.sub(r"\1<REDACTED>", out)
    out = _PGPASSWORD_RX.sub(r"\1<REDACTED>", out)
    return out


def load_env_file(env_file_path: str) -> dict[str, str]:
    """读取并校验 0600 权限的 KEY=VALUE 凭据文件（POSIX 下拒绝过宽权限）。"""
    path = pathlib.Path(env_file_path).expanduser()
    if not path.exists() or not path.is_file():
        raise CredentialConfigError(
            "ERROR: %s 指向的文件不存在或不是普通文件" % ENV_FILE_VAR
        )
    if os.name == "posix":
        mode = stat.S_IMODE(path.stat().st_mode)
        if mode & 0o077:
            raise CredentialConfigError(
                "ERROR: %s 文件权限过宽（当前 %04o，要求不高于 0600，请先执行 chmod 600）"
                % (ENV_FILE_VAR, mode)
            )
    parsed: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if not key:
            continue
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        parsed[key] = value
    return parsed


def _get_env_file_values() -> dict[str, str]:
    global _ENV_FILE_CACHE, _ENV_FILE_CACHE_PATH
    raw_path = os.environ.get(ENV_FILE_VAR, "").strip()
    if not raw_path:
        _ENV_FILE_CACHE = {}
        _ENV_FILE_CACHE_PATH = None
        return _ENV_FILE_CACHE
    if _ENV_FILE_CACHE is not None and _ENV_FILE_CACHE_PATH == raw_path:
        return _ENV_FILE_CACHE
    _ENV_FILE_CACHE = load_env_file(raw_path)
    _ENV_FILE_CACHE_PATH = raw_path
    return _ENV_FILE_CACHE


def get_env_setting(name: str, default: str = "") -> str:
    """按 进程环境变量 > REQ_AUDIT_ENV_FILE（0600）> default 顺序取值。"""
    val = os.environ.get(name)
    if val is not None and val.strip():
        return val.strip()
    file_vals = _get_env_file_values()
    fval = file_vals.get(name)
    if fval is not None and fval.strip():
        return fval.strip()
    return default


_FORBIDDEN_URL_QUERY_KEYS = frozenset(
    {"t", "token", "access_token", "api_key", "apikey", "key", "secret", "password", "passwd", "pwd"}
)


def get_his_agent_mcp_url() -> str:
    """获取 HIS Agent MCP 裸地址，禁止在 URL 查询参数或 userinfo 中内嵌凭据。"""
    url = get_env_setting(HIS_MCP_URL_ENV, DEFAULT_HIS_AGENT_MCP_URL)
    parsed = urllib.parse.urlsplit(url)
    if parsed.password is not None:
        raise CredentialConfigError(
            "ERROR: %s 禁止包含 URL userinfo 密码，请改用 %s 环境变量传递"
            % (HIS_MCP_URL_ENV, HIS_MCP_TOKEN_ENV)
        )
    query_keys = {k.lower() for k, _ in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)}
    if query_keys & _FORBIDDEN_URL_QUERY_KEYS:
        raise CredentialConfigError(
            "ERROR: %s 禁止包含令牌查询参数，请改用 %s 环境变量传递"
            % (HIS_MCP_URL_ENV, HIS_MCP_TOKEN_ENV)
        )
    return url


def require_secret_env(name: str) -> str:
    val = get_env_setting(name, "")
    if not val:
        raise CredentialConfigError(
            "ERROR: 缺少必需环境变量: %s" % name, missing_vars=[name]
        )
    return _register_secret(val)


def validate_required_credentials(
    *, require_ai: bool = True, require_yunxiao: bool = True, config: dict | None = None
) -> None:
    """启动前一次性校验必需环境变量，缺失时 fail-closed 仅输出缺失变量名。"""
    _get_env_file_values()
    if require_ai:
        get_his_agent_mcp_url()
    missing: list[str] = []
    pg_pass = get_env_setting(PG_PASS_ENV, "")
    if pg_pass:
        _register_secret(pg_pass)
    else:
        missing.append(PG_PASS_ENV)

    if require_ai:
        his_token = get_env_setting(HIS_MCP_TOKEN_ENV, "")
        if his_token:
            _register_secret(his_token)
        else:
            missing.append(HIS_MCP_TOKEN_ENV)

    if require_yunxiao:
        cfg = load_config() if config is None else config
        yx_token = get_env_setting(YUNXIAO_TOKEN_ENV, "") or str(
            cfg.get("yunxiaoAccessToken", "") or ""
        ).strip()
        if yx_token:
            _register_secret(yx_token)
        else:
            missing.append(YUNXIAO_TOKEN_ENV)

    if missing:
        raise CredentialConfigError(
            "ERROR: 缺少必需环境变量: %s" % ", ".join(missing),
            missing_vars=missing,
        )


# ── PG / SSH 非敏感连接参数（密码仅运行时从环境变量读取）──

PG_HOST = (os.environ.get("REQ_AUDIT_PG_HOST") or "").strip() or "127.0.0.1"
PG_PORT = int((os.environ.get("REQ_AUDIT_PG_PORT") or "").strip() or "5432")
PG_USER = (os.environ.get("REQ_AUDIT_PG_USER") or "").strip() or "dfhis_bot_direct"
PG_DB = (os.environ.get("REQ_AUDIT_PG_DB") or "").strip() or "dfhis_bot_direct"

SSH_HOST = (os.environ.get("REQ_AUDIT_SSH_HOST") or "").strip() or "192.168.1.10"
SSH_USER = (os.environ.get("REQ_AUDIT_SSH_USER") or "").strip() or "root"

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
    "郭宏东": "guohd@df-mic.com",
    "陈体云": "chentiyun@df-mic.com",
    "柯王成": "kewangcheng@df-mic.com",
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


_REMOTE_PSQL_CMD = (
    "python3 -c '"
    "import json,os,subprocess,sys;"
    "p=json.load(sys.stdin);"
    "e=os.environ.copy();"
    'e["PGPASSWORD"]=p["pg_pass"];'
    "r=subprocess.run(["
    '"psql","-h",str(p["pg_host"]),"-p",str(p["pg_port"]),'
    '"-U",str(p["pg_user"]),"-d",str(p["pg_db"]),'
    '"-q","-t","-A","-F","|","-v","ON_ERROR_STOP=1"'
    '],input=p["sql"],env=e,capture_output=True,text=True);'
    "sys.stdout.write(r.stdout);"
    "sys.stderr.write(r.stderr);"
    "sys.exit(r.returncode)'"
)

_REMOTE_SMTP_CMD = (
    "python3 -c '"
    "import json,smtplib,sys;"
    "from email.mime.text import MIMEText;"
    "p=json.load(sys.stdin);"
    'm=MIMEText(p["body"],"plain","utf-8");'
    'm["Subject"]="\\u3010\\u9700\\u6574\\u6539\\u3011\\u4f60\\u63d0\\u4ea4\\u7684\\u5ba2\\u6237\\u8bc9\\u6c42\\u672a\\u901a\\u8fc7\\u8d28\\u91cf\\u5ba1\\u6838\\uff0c\\u8bf7\\u8865\\u5145\\u4fe1\\u606f";'
    'm["From"]=p["smtp_from_name"]+" <"+p["smtp_user"]+">";'
    'm["To"]=p["to"];'
    'm["Cc"]=", ".join(p["cc"]);'
    's=smtplib.SMTP_SSL(p["smtp_host"],int(p["smtp_port"]));'
    's.login(p["smtp_user"],p["smtp_pass"]);'
    's.sendmail(p["smtp_user"],[p["to"]]+p["cc"],m.as_string());'
    "s.quit();"
    'print("[OK] "+p["to"])\''
)


def pg_exec(sql: str, timeout: int = 60) -> tuple[str, str, int]:
    """通过 SSH 到远端执行 psql；凭据与 SQL 经 stdin JSON 传输，绝不进入 argv。

    返回 (stdout, redacted_stderr, returncode)。
    """
    pg_pass = require_secret_env(PG_PASS_ENV)
    pg_host = get_env_setting("REQ_AUDIT_PG_HOST", PG_HOST)
    pg_port = int(get_env_setting("REQ_AUDIT_PG_PORT", str(PG_PORT)))
    pg_user = get_env_setting("REQ_AUDIT_PG_USER", PG_USER)
    pg_db = get_env_setting("REQ_AUDIT_PG_DB", PG_DB)
    ssh_host = get_env_setting("REQ_AUDIT_SSH_HOST", SSH_HOST)
    ssh_user = get_env_setting("REQ_AUDIT_SSH_USER", SSH_USER)
    payload = json.dumps(
        {
            "pg_host": pg_host,
            "pg_port": pg_port,
            "pg_user": pg_user,
            "pg_db": pg_db,
            "pg_pass": pg_pass,
            "sql": sql,
        },
        ensure_ascii=False,
    )
    cmd = [
        "ssh",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=10",
        "%s@%s" % (ssh_user, ssh_host),
        _REMOTE_PSQL_CMD,
    ]
    result = subprocess.run(
        cmd, input=payload, capture_output=True, text=True, timeout=timeout
    )
    return result.stdout, redact_secrets(result.stderr, [pg_pass]), result.returncode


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


def _parse_business_score(raw_score: object) -> int:
    """安全解析 AI 业务评分，空值或异常值降级为 0。"""
    if isinstance(raw_score, bool) or raw_score is None:
        return 0
    if isinstance(raw_score, int):
        return raw_score
    text = str(raw_score).strip()
    if not text:
        return 0
    try:
        return int(text)
    except ValueError:
        return 0


def get_analysis_from_pg(serial_number: str) -> dict | None:
    """从 PG 查询已有的 AI 分析结果（避免重复调 API；走 JSON 防止 | 或换行破坏切分）。"""
    data = pg_query_json(
        "SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text FROM ("
        "SELECT module_ownership, business_risks, improvement_suggestions, "
        "business_score FROM audit_analysis WHERE serial_number = %s "
        "ORDER BY id DESC LIMIT 1"
        ") t;" % pg_quote(serial_number)
    )
    if isinstance(data, dict):
        row = data
    elif isinstance(data, list) and data and isinstance(data[0], dict):
        row = data[0]
    else:
        return None
    if not any(
        k in row
        for k in (
            "module_ownership",
            "business_risks",
            "improvement_suggestions",
            "business_score",
        )
    ):
        return None
    return {
        "module": str(row.get("module_ownership") or ""),
        "business_risks": str(row.get("business_risks") or ""),
        "improvement": str(row.get("improvement_suggestions") or ""),
        "business_score": _parse_business_score(row.get("business_score")),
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


_ZERO_WIDTH_RX = re.compile(r"[\u200b\u200c\u200d\ufeff]")


def _normalize_fingerprint_text(text: object) -> str:
    """归一化指纹文本：剔除零宽字符并折叠空白，None 与空串等价。"""
    if text is None:
        return ""
    cleaned = _ZERO_WIDTH_RX.sub("", str(text))
    return re.sub(r"\s+", " ", cleaned).strip()


def content_snapshot_signature(
    subject: object,
    system_field: object,
    sections: dict | None,
    attachment_count: int | None,
) -> str:
    """生成工单核心内容指纹，用于在规则升级导致 issues_hash 变化时识别内容是否真有改动。

    注意：attachment_count 严格使用云效原始独立附件数（与 PG audit_items.attachment_count 对齐），
    不混入富文本内嵌媒体数，确保与历史 PG 快照可比；已知边界为「仅增删内嵌图未改文字且仍不达标时
    沿用前次整改提醒、不重复催改」。
    """
    sec_map = sections if isinstance(sections, dict) else {}
    canonical = {
        "subject": _normalize_fingerprint_text(subject),
        "system": _normalize_fingerprint_text(system_field),
        "sections": {
            k: _normalize_fingerprint_text(sec_map.get(k, ""))
            for k in SECTION_KEYS
        },
        "attachment_count": int(attachment_count or 0),
    }
    return hashlib.md5(
        json.dumps(canonical, ensure_ascii=False, sort_keys=True).encode("utf-8")
    ).hexdigest()


def has_unmodified_prior_rectification(
    serial_number: str,
    content_sig: str,
    channel: str = "comment",
) -> bool:
    """查询该工单最近一次已发送整改通知对应的 PG 内容快照，判断内容是否未变。

    通过 pg_query_json（row_to_json）读取，避免正文/标题含 | 或换行破坏列切分；
    若上次已通知版本与当前内容指纹一致，说明仅规则/文案变动而非提单人改单，应跳过重复催改。
    """
    data = pg_query_json(
        "SELECT COALESCE(json_agg(row_to_json(t)), '[]'::json)::text FROM ("
        "SELECT i.subject, i.system_field, i.sections, i.attachment_count "
        "FROM audit_notifications n "
        "JOIN audit_items i "
        "  ON i.serial_number = n.serial_number "
        " AND i.issues_hash = n.issues_hash "
        "WHERE n.serial_number = %s "
        "  AND n.channel = %s "
        "  AND n.issues_hash <> 'analysis' "
        "ORDER BY n.sent_at DESC, n.id DESC, i.id DESC "
        "LIMIT 1"
        ") t;" % (pg_quote(serial_number), pg_quote(channel))
    )
    if isinstance(data, dict):
        row = data
    elif isinstance(data, list) and data and isinstance(data[0], dict):
        row = data[0]
    else:
        return False

    prev_sections = row.get("sections")
    if isinstance(prev_sections, str):
        try:
            prev_sections = json.loads(prev_sections)
        except json.JSONDecodeError:
            prev_sections = {}
    if not isinstance(prev_sections, dict):
        prev_sections = {}

    prev_sig = content_snapshot_signature(
        row.get("subject"),
        row.get("system_field"),
        prev_sections,
        row.get("attachment_count"),
    )
    return prev_sig == content_sig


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


def _normalize_email_cc(raw_cc: object) -> list[str]:
    if raw_cc is None:
        return ["chenbin@df-mic.com", "yangyan@df-mic.com"]
    if isinstance(raw_cc, str):
        return [item.strip() for item in re.split(r"[,;]", raw_cc) if item.strip()]
    if isinstance(raw_cc, (list, tuple)):
        return [str(item).strip() for item in raw_cc if str(item).strip()]
    return []


def get_smtp_config(config: dict | None = None) -> dict:
    """按 环境变量 / 0600 env 文件 > dfhis-environment.json 顺序解析 SMTP 配置。"""
    cfg = load_config() if config is None else config
    smtp_pass = get_env_setting(SMTP_PASS_ENV, "") or str(
        cfg.get("smtpPassword", "") or ""
    ).strip()
    if smtp_pass:
        _register_secret(smtp_pass)
    raw_port = get_env_setting(SMTP_PORT_ENV, "") or str(cfg.get("smtpPort") or 465).strip() or "465"
    return {
        "host": get_env_setting(SMTP_HOST_ENV, "") or cfg.get("smtpHost", "smtp.exmail.qq.com"),
        "port": int(raw_port),
        "user": get_env_setting(SMTP_USER_ENV, "") or str(cfg.get("smtpUser", "") or "").strip(),
        "pass": smtp_pass,
        "from_name": get_env_setting(SMTP_FROM_NAME_ENV, "") or cfg.get("smtpFromName", "HIS需求质量审核"),
        "cc": _normalize_email_cc(cfg.get("emailCc")),
    }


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
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                if not self.session_id:
                    self.session_id = resp.headers.get("Mcp-Session-Id", "")
                body = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as e:
            raise RuntimeError(
                redact_secrets("HTTP Error %s: %s" % (e.code, e.reason), [self.token])
            ) from None
        except Exception as e:
            raise RuntimeError(redact_secrets(str(e), [self.token])) from None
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
        try:
            return json.loads(body)
        except json.JSONDecodeError as e:
            raise RuntimeError(
                redact_secrets("Invalid JSON response: %s" % e.msg, [self.token])
            ) from None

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
                redact_secrets(json.dumps(resp["error"], ensure_ascii=False), [self.token])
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
    token = get_env_setting(YUNXIAO_TOKEN_ENV, "") or str(
        config.get("yunxiaoAccessToken", "") or ""
    ).strip()
    mcp_url = get_env_setting("YUNXIAO_MCP_URL", "") or config.get(
        "yunxiaoMcpUrl", DEFAULT_MCP_URL
    )
    if not token:
        raise CredentialConfigError(
            "ERROR: 缺少必需环境变量: %s" % YUNXIAO_TOKEN_ENV,
            missing_vars=[YUNXIAO_TOKEN_ENV],
        )
    _register_secret(token)
    return YunxiaoMcp(mcp_url, token)

# ── HTML 与富文本媒体解析 ───────────────────────────────


def strip_tags(s: str) -> str:
    s = re.sub(
        r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", s, flags=re.I
    )
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s)
    s = _ZERO_WIDTH_RX.sub("", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


_BLOCK_TAGS = frozenset(
    {"p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "blockquote", "pre", "article", "section"}
)
_CELL_TAGS = frozenset({"td", "th"})
_SKIP_TEXT_TAGS = frozenset({"script", "style"})


class _BlockTextHTMLParser(HTMLParser):
    """按块级标签提取纯文本段落，跳过 script/style，防止嵌套块重复与表格单元格粘连。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[str] = []
        self._buf: list[str] = []
        self._skip_depth = 0

    def _flush(self) -> None:
        if not self._buf:
            return
        raw = "".join(self._buf)
        self._buf.clear()
        cleaned = _ZERO_WIDTH_RX.sub("", raw)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if cleaned:
            self.blocks.append(cleaned)

    def handle_starttag(self, tag: str, attrs) -> None:
        t = tag.lower()
        if t in _SKIP_TEXT_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if t in _BLOCK_TAGS or t == "br":
            self._flush()

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in _SKIP_TEXT_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth > 0:
            return
        if t in _CELL_TAGS:
            self._buf.append(" ")
        elif t in _BLOCK_TAGS:
            self._flush()

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0 and data:
            self._buf.append(data)

    def close(self) -> None:
        super().close()
        self._flush()


_NOISE_SRC_RX = re.compile(
    r"(?:^|/)(?:emoji|emoticon|smiley|spacer|1x1|blank|pixel)(?:[./_-]|$)", re.I
)
_NOISE_CLASS_RX = re.compile(r"\b(?:emoji|emoticon|smiley|avatar|icon-only)\b", re.I)
_STYLE_DIM_RX = re.compile(r"\b(width|height)\s*:\s*(\d+(?:\.\d+)?)\s*px", re.I)
_VIDEO_EXT_RX = re.compile(r"\.(?:mp4|mov|wmv|avi|webm|mkv)(?:$|[?#])", re.I)
_FILE_EXT_RX = re.compile(
    r"\.(?:pdf|doc|docx|xls|xlsx|ppt|pptx|zip|rar|7z|csv|sql|json|xml|txt|md)(?:$|[?#])",
    re.I,
)
_IMG_EXT_RX = re.compile(r"\.(?:png|jpe?g|gif|webp|bmp|svg)(?:$|[?#])", re.I)
_DATA_IMG_RX = re.compile(
    r"^data:image/(?:png|jpe?g|webp|bmp|gif);base64,[A-Za-z0-9+/=\s]{200,}$", re.I
)


def _parse_float_dim(val: object) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    m = re.search(r"(\d+(?:\.\d+)?)", str(val))
    return float(m.group(1)) if m else None


def _is_valid_image_candidate(
    src: object,
    width: object = None,
    height: object = None,
    cls: str = "",
    data_type: str = "",
) -> bool:
    """判断图片候选是否为有效截图（过滤空/无效 URL 及 <=32x32 图标/emoji 噪点）。"""
    s = html.unescape(str(src or "")).strip()
    if not s or s.startswith(("#", "javascript:", "about:")):
        return False
    if s.lower().startswith("data:"):
        if not _DATA_IMG_RX.match(s):
            return False
    elif not (
        s.lower().startswith(("http://", "https://", "/"))
        or "fileIdentifier=" in s
    ):
        return False
    if _NOISE_SRC_RX.search(s):
        return False
    if cls and _NOISE_CLASS_RX.search(cls):
        return False
    if data_type and data_type.lower() in ("emoji", "emoticon", "icon", "avatar"):
        return False
    w = _parse_float_dim(width)
    h = _parse_float_dim(height)
    # 仅在宽高均明确解析且 <=32x32 时按噪点过滤；缺失任一尺寸不误杀
    if w is not None and h is not None and max(w, h) <= 32.0:
        return False
    return True


def _normalize_media_key(src: object) -> str:
    s = html.unescape(str(src or "")).strip()
    m = re.search(r"fileIdentifier=([A-Za-z0-9_-]+)", s)
    if m:
        return "fid:" + m.group(1)
    return s


class _MediaHtmlParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.images: list[str] = []
        self.videos: list[str] = []
        self.files: list[str] = []
        self.links: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        t = tag.lower()
        ad = {k.lower(): (v or "") for k, v in attrs}
        if t == "img":
            src = ad.get("src") or ad.get("data-src") or ""
            w: object = ad.get("width")
            h: object = ad.get("height")
            style = ad.get("style", "")
            for dim_k, dim_v in _STYLE_DIM_RX.findall(style):
                if dim_k.lower() == "width" and not w:
                    w = dim_v
                elif dim_k.lower() == "height" and not h:
                    h = dim_v
            if _is_valid_image_candidate(
                src, w, h, ad.get("class", ""), ad.get("data-type", "")
            ):
                self.images.append(_normalize_media_key(src))
        elif t in ("video", "source"):
            src = html.unescape(ad.get("src") or "").strip()
            if src.lower().startswith(("http://", "https://", "/")) or "fileIdentifier=" in src:
                self.videos.append(_normalize_media_key(src))
        elif t == "a":
            href = html.unescape(ad.get("href") or "").strip()
            if href.lower().startswith(("http://", "https://")):
                key = _normalize_media_key(href)
                if _IMG_EXT_RX.search(href):
                    self.images.append(key)
                elif _VIDEO_EXT_RX.search(href):
                    self.videos.append(key)
                elif _FILE_EXT_RX.search(href) or "fileIdentifier=" in href or "/workitem/file/" in href:
                    self.files.append(key)
                else:
                    self.links.append(key)


def _walk_jsonml_media(
    node: object,
    images: list[str],
    videos: list[str],
    files: list[str],
    links: list[str],
) -> None:
    if not isinstance(node, list) or not node:
        return
    tag = str(node[0]).lower() if isinstance(node[0], str) else ""
    attrs = node[1] if len(node) > 1 and isinstance(node[1], dict) else {}
    if tag in ("img", "image"):
        src = attrs.get("src") or attrs.get("url") or ""
        if not src and attrs.get("fileIdentifier"):
            src = "fileIdentifier=" + str(attrs["fileIdentifier"])
        if _is_valid_image_candidate(
            src,
            attrs.get("width"),
            attrs.get("height"),
            str(attrs.get("class", "")),
            str(attrs.get("data-type", "")),
        ):
            images.append(_normalize_media_key(src))
    elif tag == "video":
        src = html.unescape(str(attrs.get("src") or attrs.get("url") or "")).strip()
        if src:
            videos.append(_normalize_media_key(src))
    elif tag in ("file", "attachment") or str(attrs.get("data-type", "")).lower() in (
        "file",
        "attachment",
    ):
        raw_ref = str(
            attrs.get("src")
            or attrs.get("url")
            or attrs.get("href")
            or (
                "fileIdentifier=" + str(attrs["fileIdentifier"])
                if attrs.get("fileIdentifier")
                else ""
            )
            or attrs.get("name")
            or ""
        ).strip()
        if raw_ref:
            if _VIDEO_EXT_RX.search(raw_ref):
                videos.append(_normalize_media_key(raw_ref))
            elif _IMG_EXT_RX.search(raw_ref):
                images.append(_normalize_media_key(raw_ref))
            else:
                files.append(_normalize_media_key(raw_ref))
    elif tag in ("a", "link"):
        href = html.unescape(str(attrs.get("href") or attrs.get("url") or "")).strip()
        if href.lower().startswith(("http://", "https://")):
            key = _normalize_media_key(href)
            if _IMG_EXT_RX.search(href):
                images.append(key)
            elif _VIDEO_EXT_RX.search(href):
                videos.append(key)
            elif _FILE_EXT_RX.search(href) or "fileIdentifier=" in href or "/workitem/file/" in href:
                files.append(key)
            else:
                links.append(key)

    for child in node[1:]:
        if isinstance(child, list):
            _walk_jsonml_media(child, images, videos, files, links)


def extract_description_media(raw_desc: str) -> dict:
    """从云效 description（htmlValue / jsonMLValue / 纯 HTML / Markdown）提取去重后的有效媒体资源。"""
    empty = {"images": [], "videos": [], "files": [], "links": []}
    if not raw_desc or not isinstance(raw_desc, str):
        return empty

    html_val = ""
    jsonml_val = None
    try:
        desc_obj = json.loads(raw_desc)
        if isinstance(desc_obj, dict):
            html_val = desc_obj.get("htmlValue") or ""
            jsonml_val = desc_obj.get("jsonMLValue")
        else:
            html_val = raw_desc
    except (json.JSONDecodeError, TypeError):
        html_val = raw_desc

    images: list[str] = []
    videos: list[str] = []
    files: list[str] = []
    links: list[str] = []

    if html_val:
        parser = _MediaHtmlParser()
        parser.feed(html_val)
        parser.close()
        images.extend(parser.images)
        videos.extend(parser.videos)
        files.extend(parser.files)
        links.extend(parser.links)

    if jsonml_val is not None:
        _walk_jsonml_media(jsonml_val, images, videos, files, links)

    # Markdown 图片兜底 ![alt](url)
    for m in re.finditer(r"!\[[^\]]*\]\(([^)\s]+)\)", raw_desc):
        if _is_valid_image_candidate(m.group(1)):
            images.append(_normalize_media_key(m.group(1)))

    def _dedup(seq: list[str]) -> list[str]:
        return list(dict.fromkeys(x for x in seq if x))

    return {
        "images": _dedup(images),
        "videos": _dedup(videos),
        "files": _dedup(files),
        "links": _dedup(links),
    }


def extract_description_sections(raw_desc: str) -> dict:
    sections = {k: "" for k in SECTION_KEYS}
    if not raw_desc:
        return sections
    try:
        desc_obj = json.loads(raw_desc)
        html_val = desc_obj.get("htmlValue", "") if isinstance(desc_obj, dict) else str(raw_desc)
    except (json.JSONDecodeError, TypeError):
        html_val = raw_desc if isinstance(raw_desc, str) else ""
    if not html_val:
        return sections

    parser = _BlockTextHTMLParser()
    parser.feed(html_val)
    parser.close()
    blocks = parser.blocks

    # 按长度降序排列，避免短标题（如"目标"）误匹配长标题（如"目标详细说明"）
    sorted_keys = sorted(sections.keys(), key=len, reverse=True)
    current_key = None
    matched_any_heading = False
    orphan_blocks: list[str] = []

    for text in blocks:
        if not text:
            continue
        clean = text.rstrip("：:").strip()
        if clean in sections:
            current_key = clean
            matched_any_heading = True
            continue
        # 兼容「标题：内容」写在同一个段落里的情况（如 "目标 ：自付金额的准确性..."）
        matched_inline = False
        for key in sorted_keys:
            m = re.match(r"^" + re.escape(key) + r"\s*[：:]\s*(.+)", text)
            if m:
                current_key = key
                matched_any_heading = True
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
        else:
            orphan_blocks.append(text)

    # 无模板小标题或首个小标题前有自由段正文时，回落至「需求或问题描述」
    if orphan_blocks and (not matched_any_heading or not sections["需求或问题描述"]):
        joined = " ".join(orphan_blocks).strip()
        if joined:
            if sections["需求或问题描述"]:
                sections["需求或问题描述"] = joined + " " + sections["需求或问题描述"]
            else:
                sections["需求或问题描述"] = joined

    return sections


_SHOT_NOISE_TEXT_RX = re.compile(
    r"^(?:见附件|见下图|如下图|内容为|见截图|如下|附图|截图如下|图片如下|见图|请看截图)[：:。.，,\s]*$"
)


def _extract_substantive_shot_text(sections: dict) -> str:
    """提取写在「相关截图」段落下的实质性排查/补充说明文字（>=12字且非占位套话）。"""
    shot_text = _normalize_fingerprint_text((sections or {}).get("相关截图", ""))
    if shot_text and not _SHOT_NOISE_TEXT_RX.match(shot_text) and len(shot_text) >= 12:
        return shot_text
    return ""


def build_description_text(sections: dict) -> str:
    """从 sections 构建可读的描述文本，供 AI 分析使用（含相关截图下的实质排查说明）。"""
    parts = []
    desc_val = (sections.get("需求或问题描述") or "").strip()
    if desc_val:
        parts.append("【需求或问题描述】%s" % desc_val)
    extra_shot = _extract_substantive_shot_text(sections)
    if extra_shot:
        parts.append("【相关截图补充说明】%s" % extra_shot)
    for key in ["目标", "提出科室/角色", "相关材料", "注意事项"]:
        val = (sections.get(key) or "").strip()
        if val:
            parts.append("【%s】%s" % (key, val))
    return "\n".join(parts) if parts else "（描述为空）"

# ── 评分逻辑 ────────────────────────────────────────────

_TITLE_PREFIX_RX = re.compile(
    r"^\s*(?:【[^】]*】|\[[^\]]*\]|\{[^}]*\}|（[^）]*）|\([^)]*\))\s*"
)
_NON_WORD_RX = re.compile(r"[\s，。、；：！？,.;:!?（）()【】\[\]{}“”\"'‘’\-—_/\\]+")
_GOAL_VAGUE_RX = re.compile(
    r"^(?:按(?:照)?(?:要求|接口要求)(?:实现|改造|修改|处理|调整)|显示相关[内类]容|正常使用|修复问题|解决(?:该)?问题|同上|如上|见上|见描述|优化)[：:。.；;，,\s]*$"
)
_BUG_SIGNAL_RX = re.compile(
    r"(?:bug|报错|提示|异常|失败|无法|不能|不会|不会自动|不生效|不正确|不一致|丢失|重复|没有生成|查询不到|查不到|未生成|不显示|没有显示|没显示|导致|缺少|错误|卡死|闪退|崩溃|乱码|未触发)",
    re.I,
)
_ACTION_INTENT_RX = re.compile(
    r"(?:需要(?:新增|增加|添加|修改|调整|屏蔽|去掉|删除|显示|支持|同步|校验|提醒|弹窗|配置|优先|开发)|希望(?:增加|新增|添加|修改|调整|显示|支持|去掉|屏蔽|能够|可以)|改成|改为|修改为|调整为|增加|新增|添加|加入|去掉|删除|屏蔽|隐藏|支持现场维护|优先取|同步国家平台|导出|打印|过滤|校验|提醒|弹窗|配置|开放.+权限)",
    re.I,
)
_ROOT_CAUSE_CODE_RX = re.compile(
    r"(?:[a-z]{2,4}_[a-z0-9_]{3,}|[A-Z][a-zA-Z0-9]+(?:Service|Impl|Controller|Mapper|Dao|Repository)\b|L\d{2,5}\b|skywalking|\bsql\b|select\s|update\s|where\s|tijiaobz|zuofeibz)",
    re.I,
)
_DEPT_ROLE_RX = re.compile(
    r"(?:"
    r"医务科|护理部|质控科|病案室|信息科|医保办|医保科|财务科|门诊办|院感科|药剂科|药学部|设备科|总务科|后勤|科教科|体检中心|检验科|放射科|超声科|病理科|输血科|营养科|康复科|手术室|麻醉科|手麻科|急诊科|儿科|妇产科|心内科|骨科|重症|ICU|"
    r"收费员|挂号员|出纳|会计|住院医生|门诊医生|主治医生|麻醉医生|管床医生|医生|护士长|责任护士|结算护士|护士|药师|药剂师|检验师|技师|质控员|病案员|编码员|收费处|入院准备中心|住院处|出入院|"
    r"病区医生站|病区护士站|门急诊医生站|门诊医生站|急诊留观护士站|急诊护士站|医技工作站|药房|药库|西药房|中药房|材料库|卫生材料库|二级库|挂号收费|住院收费"
    r")"
)
_MATERIAL_NEED_RX = re.compile(
    r"(?:接口|对接|三方|第三方|国家平台|医保局|报文|协议|xml|json|附卡|模板|报表|单据格式|盘点表|清单格式|导入模板|规范文件|政策性|公文|红头文件|pdf样式|打印格式)",
    re.I,
)
_DEV_ANCHOR_RX = re.compile(
    r"(?:页面|界面|按钮|接口|字段|菜单|查询|列表|弹窗|报表|单据|模板|模块|列显示|一列|该列|到达时间列|选项|勾选|复选|右键|抬头|参数|配置|打印|导出|保存|删除|暂存|结算|复核|开嘱|开医嘱|医嘱|汇总|审核|入库|退费|请领|发药|录入|登记|筛选|校验|提醒|日志|记录单|台账|闭环|归档|\bsql\b|Service|Impl|[a-z]{2,4}_[a-z0-9_]{3,})",
    re.I,
)
_DEV_STEP_RX = re.compile(
    r"(?:点击|点删除|点查询|勾选|取消勾选|输入|选择|进入|打开|保存后|结算后|复核时|接诊时|查询时|删除后|提交后|然后|但是|导致|目前|当前|当.+时|先.+再|去掉.+新增|优先取|对比|而不是)",
    re.I,
)


def _strip_subject_prefix(subject: str) -> str:
    s = (subject or "").strip()
    while True:
        ns = _TITLE_PREFIX_RX.sub("", s).strip()
        if ns == s:
            break
        s = ns
    return s


def _is_pure_title_repeat(subject: str, desc: str) -> bool:
    ns = _NON_WORD_RX.sub("", _strip_subject_prefix(subject).lower())
    nd = _NON_WORD_RX.sub("", _strip_subject_prefix(desc).lower())
    if not nd or not ns:
        return False
    return nd == ns or (len(nd) <= len(ns) + 4 and (nd in ns or ns in nd))


def score_requirement(
    item: dict,
    sections: dict,
    attachment_count: int,
    media: dict | None = None,
) -> dict:
    scores = {}
    issues = []

    media_info = media if isinstance(media, dict) else {}
    media_images = list(media_info.get("images") or [])
    media_videos = list(media_info.get("videos") or [])
    media_files = list(media_info.get("files") or [])
    media_links = list(media_info.get("links") or [])

    subject = str(item.get("subject", "") or "")
    raw_desc_sec = (sections.get("需求或问题描述") or "").strip()
    shot_text = (sections.get("相关截图") or "").strip()
    goal_text = (sections.get("目标") or "").strip()
    dept_text = (sections.get("提出科室/角色") or "").strip()
    material_text = (sections.get("相关材料") or "").strip()
    notes_text = (sections.get("注意事项") or "").strip()

    extra_desc_from_shot = _extract_substantive_shot_text(sections)
    effective_desc = (
        raw_desc_sec + (" " + extra_desc_from_shot if extra_desc_from_shot else "")
    ).strip()
    is_title_repeat = (
        _is_pure_title_repeat(subject, effective_desc) if effective_desc else False
    )

    # 1. 需求描述 (30分)
    if not effective_desc:
        scores["需求描述"] = 0
        issues.append("「需求或问题描述」完全为空，必须填写")
    elif is_title_repeat and len(effective_desc) < 40:
        scores["需求描述"] = 12 if len(effective_desc) >= 15 else 10
        issues.append(
            "「需求或问题描述」仅重复标题内容（%d字），请补充具体页面、操作步骤及异常表现"
            % len(effective_desc)
        )
    elif len(effective_desc) < 15:
        scores["需求描述"] = 10
        issues.append(
            "「需求或问题描述」过于简短（仅%d字），需要补充具体的业务场景和操作步骤"
            % len(effective_desc)
        )
    elif len(effective_desc) < 30:
        scores["需求描述"] = 20
        issues.append(
            "「需求或问题描述」内容偏简略（%d字），建议补充涉及页面、操作步骤与具体表现"
            % len(effective_desc)
        )
    elif len(effective_desc) < 50:
        if (
            not is_title_repeat
            and _DEV_ANCHOR_RX.search(effective_desc)
            and (_BUG_SIGNAL_RX.search(effective_desc) or _ACTION_INTENT_RX.search(effective_desc))
        ):
            scores["需求描述"] = 25
        else:
            scores["需求描述"] = 20
            issues.append(
                "「需求或问题描述」内容不够详尽，建议补充：在哪个页面、什么操作、遇到什么问题、期望什么行为"
            )
    else:
        scores["需求描述"] = 30

    # 2. 目标/预期结果 (20分)
    if goal_text:
        if _GOAL_VAGUE_RX.match(goal_text):
            scores["目标/预期结果"] = 6
            issues.append(
                "「目标」表述过于笼统（“%s”），请明确做完后的具体界面或业务效果"
                % goal_text[:20]
            )
        elif len(goal_text) < 10:
            if (
                len(effective_desc) >= 30
                and not is_title_repeat
                and _DEV_ANCHOR_RX.search(effective_desc + goal_text)
            ):
                scores["目标/预期结果"] = 14
            else:
                scores["目标/预期结果"] = 8
                issues.append("「目标」描述过于简短，需明确预期结果")
        else:
            scores["目标/预期结果"] = 20
    else:
        has_bug = bool(_BUG_SIGNAL_RX.search(effective_desc))
        has_action = bool(_ACTION_INTENT_RX.search(effective_desc))
        has_anchor = bool(_DEV_ANCHOR_RX.search(effective_desc))
        has_step = bool(_DEV_STEP_RX.search(effective_desc))
        if (
            not is_title_repeat
            and len(effective_desc) >= 45
            and has_anchor
            and (has_bug or has_action)
            and has_step
        ):
            scores["目标/预期结果"] = 16
        elif (
            not is_title_repeat
            and len(effective_desc) >= 35
            and has_anchor
            and (has_bug or has_action)
        ):
            scores["目标/预期结果"] = 12
        else:
            scores["目标/预期结果"] = 0
            issues.append("「目标」为空，必须说明做完后要达到什么效果")

    # 3. 相关截图 (15分)
    visual_count = int(attachment_count or 0) + len(media_images) + len(media_videos)
    has_code_root_cause = (
        bool(_ROOT_CAUSE_CODE_RX.search(effective_desc + " " + goal_text))
        and len(effective_desc + goal_text) >= 80
    )
    if visual_count > 0:
        scores["相关截图"] = 15
    elif has_code_root_cause:
        scores["相关截图"] = 10
    elif shot_text and not _SHOT_NOISE_TEXT_RX.match(shot_text):
        scores["相关截图"] = 8
    else:
        scores["相关截图"] = 0
        issues.append("「相关截图」为空，建议上传界面截图或参考图，帮助开发理解")

    # 6（提前解析系统字段供科室兜底复用）. 系统归属
    system_field = None
    for cf in item.get("customFieldValues", []):
        if cf.get("fieldName") == "系统":
            vals = cf.get("values", [])
            if vals:
                system_field = vals[0].get("displayValue", "")
            break

    # 4. 提出科室/角色 (10分)
    if dept_text:
        scores["提出科室/角色"] = 10
    else:
        body_and_title = subject + " " + effective_desc + " " + goal_text
        if _DEPT_ROLE_RX.search(body_and_title):
            scores["提出科室/角色"] = 8
        elif system_field and system_field != "其他":
            scores["提出科室/角色"] = 5
        else:
            scores["提出科室/角色"] = 0
            issues.append("「提出科室/角色」为空，需明确是哪个科室或角色提出的诉求")

    # 5. 相关材料 (5分，条件触发加分项；普通单无材料不扣分不刷噪音)
    has_material_evidence = (
        bool(material_text)
        or int(attachment_count or 0) > 0
        or len(media_files) > 0
        or len(media_links) > 0
    )
    media_count = len(media_images) + len(media_videos) + len(media_files)
    needs_material = bool(
        _MATERIAL_NEED_RX.search(subject + " " + effective_desc + " " + goal_text)
    )
    if has_material_evidence:
        scores["相关材料"] = 5
    elif needs_material and media_count == 0 and len(effective_desc) < 120:
        scores["相关材料"] = 0
        issues.append("涉及接口/报表/模板类诉求，建议补充接口文档、字段清单或模板样式材料")
    else:
        scores["相关材料"] = 0

    # 6. 系统归属 (10分)
    if system_field:
        scores["系统归属"] = 10
    else:
        scores["系统归属"] = 0
        issues.append("「系统」字段为空，必须选择所属子系统（如挂号收费、住院、手麻等）")

    # 7. 可开发性 (10分)
    combined = (effective_desc + " " + goal_text + " " + notes_text).strip()
    anchor_hits = len(set(_DEV_ANCHOR_RX.findall(combined)))
    has_step_or_contrast = bool(_DEV_STEP_RX.search(combined))
    has_bug_or_action = bool(
        _BUG_SIGNAL_RX.search(combined) or _ACTION_INTENT_RX.search(combined)
    )
    if is_title_repeat and len(goal_text) < 12 and not extra_desc_from_shot:
        scores["可开发性"] = 0
        issues.append("描述信息不足以让开发理解具体要改什么，建议补充涉及的页面、操作路径及预期逻辑")
    elif (
        len(combined) >= 60
        and anchor_hits >= 2
        and (has_step_or_contrast or has_code_root_cause)
    ) or (len(combined) >= 100 and anchor_hits >= 1):
        scores["可开发性"] = 10
    elif (
        len(combined) >= 35
        and anchor_hits >= 1
        and has_bug_or_action
        and (has_step_or_contrast or visual_count > 0)
    ):
        scores["可开发性"] = 7
    elif len(combined) >= 50 and anchor_hits >= 1 and has_bug_or_action:
        scores["可开发性"] = 5
    else:
        scores["可开发性"] = 0
        issues.append("描述信息不足以让开发理解具体要改什么，建议补充涉及的页面、功能模块及操作步骤")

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
    """懒加载并复用 HIS Agent MCP 会话（裸 URL + Authorization Bearer 请求头）。"""
    global _his_agent_client
    if _his_agent_client is None:
        mcp_url = get_his_agent_mcp_url()
        mcp_token = require_secret_env(HIS_MCP_TOKEN_ENV)
        _his_agent_client = YunxiaoMcp(
            mcp_url, token=mcp_token, timeout=HIS_AGENT_TIMEOUT
        )
        _his_agent_client.initialize()
    return _his_agent_client


def build_agent_session_id(serial_number: str = "") -> str:
    """为单条待分析诉求生成独立、不可跨单复用的 session_id（不含凭据或个人隐私）。"""
    safe_sn = re.sub(r"[^A-Za-z0-9_-]+", "-", str(serial_number or "").strip()).strip("-")
    if not safe_sn:
        safe_sn = "item"
    return "req-audit-%s-%s-%s" % (
        safe_sn[:48],
        time.strftime("%Y%m%d%H%M%S"),
        uuid.uuid4().hex[:8],
    )


def analyze_with_dfhis_agent(
    subject: str,
    description_text: str,
    system: str,
    serial_number: str = "",
    session_id: str | None = None,
) -> dict | None:
    """调用 HIS MCP 的 dfhis_agent_chat 工具，让东昉 HIS Agent 做需求业务分析。

    从本地 Mac 直接调用 192.168.1.10 的 HIS MCP，不再走 DeepSeek。
    每条诉求显式传入独立 session_id，避免命中 MCP 30 分钟默认共享会话导致上下文滚雪球与跨单串味。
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

    mcp_token = require_secret_env(HIS_MCP_TOKEN_ENV)
    effective_session_id = (session_id or "").strip() or build_agent_session_id(serial_number)
    try:
        client = get_his_agent_client()
        result = client.call("dfhis_agent_chat", {
            "message": prompt,
            "session_id": effective_session_id,
            "timeout_seconds": HIS_AGENT_TIMEOUT,
            "mcp_token": mcp_token,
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
        print("  [AI] dfhis_agent_chat 返回无法解析，原始: %s" % redact_secrets(text[:100], [mcp_token]))
        return None
    except Exception as e:
        # 会话可能已失效，重置以便下次重新初始化
        global _his_agent_client
        _his_agent_client = None
        print("  [AI ERROR] dfhis_agent_chat 调用失败: %s" % redact_secrets(str(e), [mcp_token]))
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
        ("相关材料", 5),
        ("系统归属", 10),
        ("可开发性", 10),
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
    smtp_cfg = get_smtp_config()
    smtp_user = smtp_cfg["user"]
    smtp_pass = smtp_cfg["pass"]
    if not smtp_user or not smtp_pass:
        print(
            "\n  [MAIL SKIP] SMTP 账号/授权码为空（未配置 %s/%s "
            "或 dfhis-environment.json 缺少 smtpUser/smtpPassword），跳过全部邮件发送"
            % (SMTP_USER_ENV, SMTP_PASS_ENV)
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
            "smtp_host": smtp_cfg["host"],
            "smtp_port": smtp_cfg["port"],
            "smtp_user": smtp_user,
            "smtp_pass": smtp_pass,
            "smtp_from_name": smtp_cfg["from_name"],
            "body": body,
            "to": email,
            "cc": smtp_cfg["cc"],
        }, ensure_ascii=False)

        ssh_host = get_env_setting("REQ_AUDIT_SSH_HOST", SSH_HOST)
        ssh_user = get_env_setting("REQ_AUDIT_SSH_USER", SSH_USER)
        cmd = [
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=accept-new",
            "-o",
            "ConnectTimeout=10",
            "%s@%s" % (ssh_user, ssh_host),
            _REMOTE_SMTP_CMD,
        ]
        try:
            result = subprocess.run(
                cmd, input=params, capture_output=True, text=True, timeout=30
            )
            output = redact_secrets(result.stdout.strip(), [smtp_pass])
            err_out = redact_secrets(result.stderr.strip(), [smtp_pass])
            if result.returncode == 0 and "[OK]" in output:
                print(
                    "  [MAIL OK] %s <%s> — %d items"
                    % (name, email, len(info["items"]))
                )
                sent += 1
                sent_emails.append(email)
            else:
                print(
                    "  [MAIL FAIL] %s <%s> — %s"
                    % (name, email, output or err_out or ("exit code %d" % result.returncode))
                )
        except Exception as e:
            print("  [MAIL FAIL] %s <%s> — %s" % (name, email, redact_secrets(str(e), [smtp_pass])))

    return sent, sent_emails

# ── 数据拉取 ────────────────────────────────────────────


def fetch_all_origins(client: YunxiaoMcp, days: int = 7) -> list:
    """拉取最近 N 天创建的未关闭 ORIGIN-* 客户诉求。

    days=0 表示不限制时间（拉全部，受 search_workitems 深度上限 page * perPage <= 10000 约束）。
    """
    import datetime as dt
    cutoff = (
        (dt.datetime.now() - dt.timedelta(days=days)).strftime("%Y-%m-%dT00:00:00Z")
        if days > 0
        else None
    )

    all_items = []
    seen_ids: set[str] = set()
    page = 1
    while True:
        result = client.call("search_workitems", {
            "organizationId": ORG_ID,
            "spaceId": SPACE_ID,
            "category": "Request",
            "orderBy": "gmtCreate",
            "sort": "desc",
            "page": page,
            "perPage": PAGE_SIZE,
        })
        items = []
        if isinstance(result, dict):
            items = result.get("items", [])
        elif isinstance(result, list):
            items = result
        if not items:
            break

        reached_cutoff = False
        new_in_page = 0
        page_has_ident = False
        for item in items:
            if not isinstance(item, dict):
                continue
            item_key = str(item.get("id") or item.get("serialNumber") or "")
            if item_key:
                page_has_ident = True
                if item_key in seen_ids:
                    continue
                seen_ids.add(item_key)
                new_in_page += 1

            # 按创建时间过滤（在状态/前缀过滤之前判断，避免整页为旧已关闭项时无法触发截止停页）
            if cutoff:
                created_ts = item.get("gmtCreate", 0)
                if isinstance(created_ts, (int, float)) and created_ts > 0:
                    created_str = dt.datetime.fromtimestamp(
                        created_ts / 1000
                    ).strftime("%Y-%m-%dT%H:%M:%SZ")
                    if created_str < cutoff:
                        # search_workitems 按 gmtCreate 倒序，遇到更早的直接停止翻页
                        reached_cutoff = True
                        break

            sn = str(item.get("serialNumber") or "")
            if not sn.startswith("ORIGIN-"):
                continue
            status_name = (item.get("status") or {}).get("name", "")
            if status_name in ("已关闭", "已拒绝", "已撤销", "已作废"):
                continue
            all_items.append(item)

        print(
            "  第 %d 页：获取 %d 条，累计近 %d 天 ORIGIN-* 未关闭 %d 条"
            % (page, len(items), days, len(all_items))
        )
        if reached_cutoff:
            break
        if page_has_ident and new_in_page == 0:
            print("  第 %d 页未返回新工作项，提前终止翻页以防死循环" % page)
            break
        if len(items) < PAGE_SIZE:
            break
        if (page + 1) * PAGE_SIZE > MAX_SEARCH_DEPTH:
            print("  已达云效 search_workitems 深度分页上限（%d），停止翻页" % MAX_SEARCH_DEPTH)
            break
        page += 1
        time.sleep(0.5)
    return all_items


_WORK_ITEM_CORE_FIELDS = ("id", "serialNumber", "subject", "description")


def _is_valid_work_item_detail(full: object) -> bool:
    """校验 get_work_item 返回体是否为有效工单详情，拦截错误 JSON/空对象。"""
    if not isinstance(full, dict) or not full:
        return False
    return any(field in full for field in _WORK_ITEM_CORE_FIELDS)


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

    # ── 凭据预检（fail-closed，仅输出缺失环境变量名）──
    try:
        validate_required_credentials(
            require_ai=(not args.report_only and not args.no_analysis),
            require_yunxiao=(not args.report_only),
        )
    except CredentialConfigError as e:
        print(str(e), file=sys.stderr)
        sys.exit(2)

    CACHE_DIR.mkdir(parents=True, exist_ok=True)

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
    fetch_failed = []
    item_errors = []

    for i, item in enumerate(items):
        sn = str(item.get("serialNumber") or "")
        item_id = str(item.get("id") or "")
        creator = item.get("creator") or {}
        creator_name = creator.get("name", "未知")

        try:
            full = get_full_work_item(client, item_id)
            if not _is_valid_work_item_detail(full):
                raise RuntimeError("返回详情为空或缺少核心工单字段")
            raw_desc = full.get("description") or ""
        except Exception as e:
            print(
                "  [%d/%d] %s [SKIP] 获取详情失败，跳过评分与通知: %s"
                % (i + 1, len(items), sn, redact_secrets(str(e)))
            )
            fetch_failed.append(sn)
            continue

        try:
            try:
                att_count = get_attachment_count(client, item_id)
            except Exception:
                att_count = 0

            sections = extract_description_sections(raw_desc)
            media = extract_description_media(raw_desc)
            score_callable = getattr(score_requirement, "side_effect", None)
            score_target = score_callable if callable(score_callable) else score_requirement
            score_sig = inspect.signature(score_target)
            if "media" in score_sig.parameters or any(
                p.kind == inspect.Parameter.VAR_KEYWORD
                for p in score_sig.parameters.values()
            ):
                score_result = score_requirement(item, sections, att_count, media=media)
            else:
                score_result = score_requirement(item, sections, att_count)

            result = {
                "serialNumber": sn,
                "itemId": item_id,
                "subject": item.get("subject", ""),
                "creator": creator_name,
                "creatorId": creator.get("id", ""),
                "status": (item.get("status") or {}).get("name", ""),
                "system": score_result["system"],
                "total": score_result["total"],
                "passed": score_result["passed"],
                "scores": score_result["scores"],
                "issues": score_result["issues"],
                "attachmentCount": att_count,
                "embeddedImageCount": len(media["images"]),
                "embeddedMediaCount": len(media["images"]) + len(media["videos"]),
                "sections": {k: v for k, v in sections.items()},
            }
            results.append(result)

            # PG 持久化
            try:
                item_db_id = save_audit_item(run_id, result)
            except Exception as e:
                item_db_id = 0
                print(
                    "  [PG WARN] %s 保存 audit_item 异常: %s"
                    % (sn, redact_secrets(str(e)))
                )
            if not item_db_id:
                print("  [PG WARN] %s 保存 audit_item 失败" % sn)

            # AI 分析（仅对分数>=60的需求，太低分连描述都没有，分析无意义）
            AI_MIN_SCORE = 60
            if result["total"] >= AI_MIN_SCORE and not args.no_analysis:
                # 先查 PG 是否已有分析（避免重复调 API）；异常时降级按无历史分析处理，绝不中断整批
                try:
                    existing = get_analysis_from_pg(sn)
                except Exception as e:
                    print(
                        "  [PG WARN] %s 读取历史AI分析异常，降级为重新分析: %s"
                        % (sn, redact_secrets(str(e)))
                    )
                    existing = None
                if existing:
                    analyses[sn] = existing
                else:
                    desc_text = build_description_text(sections)
                    analysis = analyze_with_dfhis_agent(
                        result["subject"],
                        desc_text,
                        result["system"] or "",
                        serial_number=sn,
                    )
                    if analysis:
                        analyses[sn] = analysis
                        try:
                            save_audit_analysis(sn, item_db_id or 0, analysis)
                        except Exception as e:
                            print(
                                "  [PG WARN] %s 保存AI分析异常: %s"
                                % (sn, redact_secrets(str(e)))
                            )

            icon = "OK" if result["passed"] else "FAIL"
            ai_tag = ""
            if not result["passed"] and sn in analyses:
                ai_tag = " [AI: %s]" % analyses[sn].get("module", "")[:20]
            print(
                "  [%d/%d] %s [%s] %d/100  %s  %s%s"
                % (i + 1, len(items), sn, icon, result["total"],
                   creator_name, result["subject"][:30], ai_tag)
            )
        except Exception as e:
            print(
                "  [%d/%d] %s [ITEM ERROR] 单条处理异常，已隔离跳过: %s"
                % (i + 1, len(items), sn, redact_secrets(str(e)))
            )
            item_errors.append(sn)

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
    if fetch_failed:
        print("  获取详情失败（已跳过评分与通知）：%d 条（%s）" % (len(fetch_failed), ", ".join(fetch_failed)))
    if item_errors:
        print("  单条处理异常（已隔离跳过）：%d 条（%s）" % (len(item_errors), ", ".join(item_errors)))

    # 更新 PG 审核批次统计（先更新基本数据，通知统计稍后更新）
    commented_count = 0
    emailed_count = 0
    to_comment = []
    force = args.force

    # ── 5. 发评论 + 邮件（带 PG 去重、内容指纹防刷屏与已交付状态保护）──
    if args.comment and fail_count > 0:
        # 第一遍：过滤出需要发评论的需求（状态门禁 + PG issues_hash 去重 + 内容指纹去重）
        skipped = 0
        content_skipped = 0
        status_skipped = 0
        for result in results:
            if result["passed"]:
                continue
            sn = result["serialNumber"]
            item_status = str(result.get("status") or "")
            if not force and item_status in RECTIFY_SKIP_STATUSES:
                status_skipped += 1
                print(
                    "  [SKIP-STATUS] %s — 状态为「%s」，跳过整改通知"
                    % (sn, item_status)
                )
                continue

            current_hash = issues_signature(result["issues"])

            if not force and was_notified(sn, current_hash, "comment"):
                skipped += 1
                continue

            content_sig = content_snapshot_signature(
                result["subject"],
                result["system"],
                result["sections"],
                result["attachmentCount"],
            )
            if not force and has_unmodified_prior_rectification(
                sn, content_sig, "comment"
            ):
                content_skipped += 1
                print(
                    "  [DEDUP-CONTENT] %s — 内容较上次已通知版本未变，跳过重复整改评论"
                    % sn
                )
                continue

            to_comment.append(result)

        if status_skipped > 0:
            print("\n状态跳过（已交付不催改）：%d 条" % status_skipped)
        if skipped > 0:
            print("\n去重：跳过 %d 条已发过评论且问题未变的需求" % skipped)
        if content_skipped > 0:
            print("\n内容指纹去重：跳过 %d 条规则变更后内容未改动的存量需求" % content_skipped)

        if not to_comment:
            print("\n所有不达标需求均已跳过或已发过评论且内容未变化，无需重复发送")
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
                    print("  [COMMENT FAIL] %s — %s" % (sn, redact_secrets(str(e))))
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
                print("  [AI COMMENT FAIL] %s — %s" % (sn, redact_secrets(str(e))))
            time.sleep(0.5)

        if ai_skipped > 0:
            print("  AI分析评论去重：跳过 %d 条已发过的" % ai_skipped)
        if ai_commented > 0:
            print("  共发送 %d 条AI分析评论" % ai_commented)
            commented_count += ai_commented

    # ── 6. 发邮件（带 PG 去重、内容指纹防刷屏与已交付状态保护）──
    if args.comment:
        # 收集本次新评论的 serialNumber
        new_sn_set = {r["serialNumber"] for r in to_comment}
        if new_sn_set:
            print("\n正在发送邮件通知...")
            # 过滤出需要发邮件的需求（基于 PG 去重 + 内容指纹 + 状态门禁）
            email_results = []
            email_skipped = 0
            for result in results:
                if result["passed"]:
                    continue
                sn = result["serialNumber"]
                if sn not in new_sn_set:
                    continue
                item_status = str(result.get("status") or "")
                if not force and item_status in RECTIFY_SKIP_STATUSES:
                    continue
                current_hash = issues_signature(result["issues"])
                if not force and was_notified(sn, current_hash, "email"):
                    email_skipped += 1
                    continue
                content_sig = content_snapshot_signature(
                    result["subject"],
                    result["system"],
                    result["sections"],
                    result["attachmentCount"],
                )
                if not force and has_unmodified_prior_rectification(
                    sn, content_sig, "email"
                ):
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

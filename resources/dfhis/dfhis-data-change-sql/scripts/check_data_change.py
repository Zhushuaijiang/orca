#!/usr/bin/env python3
"""DFHIS / CloudHIS「数据变更」SQL 强制交付与发布门禁。

强制对齐《PostgreSQL 数据库变更 SQL 编写与平台拦截规范（研发参照版）》
（references/sql-release-developer-rules.md，平台规则 1.1 ~ 6.4 + DFHIS 主数据 ID 硬门禁规则 7.1）及云效「数据变更」字段规范。

检查覆盖（任一硬规则不通过即 exit 1）：
  一、文件命名、编码与交付规范
    - 1.1 发布脚本标准命名：版本号__序号__schema名.sql（双下划线三段式，总长<=255，版本号<=64）
    - 1.2 禁止空白文件、纯注释脚本或“无”占位符（必须至少含一条可执行 SQL）
    - 1.3 严格 UTF-8 编码（无 \\x00 空字节）、单文件与单批次 <=50MB、<=500 文件、同批次禁重名
  二、语法完整性与语句编写规范
    - 2.1 单引号、双引号、美元引号（$$/$tag$）、括号 ()、多行块注释 /* ... */ 严格闭合
    - 2.2 每条语句以英文半角分号 ; 结尾；禁中文全角分号 ；；禁空语句 ;;；禁漏分号语句粘连；禁 ADD COLUMN 缺类型
    - 2.3 严禁使用任何 WITH 语句（CTE 公用表表达式，含 WITH RECURSIVE）
    - 2.4 严禁非 PostgreSQL 方言（MODIFY / CHANGE / ADD (...) / 反引号 / VARCHAR2 / NUMBER() / SYSDATE / DUAL / NVL / IFNULL / DECODE；禁 ALTER COLUMN TYPE 同句混写 NOT NULL 或 DEFAULT）
    - 2.5 单表多字段 ALTER 拆分（一列一条、一事一条，严禁单条 ALTER TABLE 逗号合并多动作）
    - 2.6 会话级 SET 规范（禁 SET ... FROM CURRENT、SET LOCAL、SET TRANSACTION）
  三、事务控制与包裹禁令
    - 3.1~3.5 严禁手写事务包裹/嵌套事务/未闭合事务/孤立 COMMIT|ROLLBACK、SAVEPOINT、AND CHAIN、PREPARE TRANSACTION、事务内 CREATE INDEX CONCURRENTLY
    - DFHIS 规范：严禁 DO $$ 匿名块、RAISE EXCEPTION、动态 EXECUTE 拼接、触发器及普通变更创建函数/存储过程（纯函数交付须显式 --allow-function）
  四、平台一级红线禁令（硬拦截）
    - 4.1 严禁 DROP DATABASE / DROP SCHEMA / DROP OWNED
    - 4.2 严禁 ALTER SYSTEM / COPY ... PROGRAM
    - 4.3 严禁 REINDEX DATABASE / VACUUM FULL
    - 4.4 严禁无 WHERE 条件或恒真条件（1=1 / true 等）的 DELETE
    - 4.5 严禁创建带 WHERE 子句的部分索引（条件索引 CREATE_INDEX_PARTIAL）
    - 4.6 严禁同一张表对相同字段及顺序组合重复建索引，或同文件粘贴重复变更语句
  五、二级高危变更管控规范
    - 5.1 严禁带 CASCADE 的 DROP TABLE / TRUNCATE；禁止删/清空正式业务表（仅允许无 CASCADE 的 tmp_*/temp_*/bak_*/backup_*/*_tmp/*_bak 且 DROP TABLE 须带 IF EXISTS）
    - 5.2 严禁无 WHERE、恒真条件或单一弱条件（WHERE col IS NOT NULL）的 UPDATE
    - 5.3 所有数据库对象（表/视图/索引目标表/DROP INDEX/序列/函数/类型/COMMENT/FROM/JOIN/REFERENCES/GRANT/ANALYZE）统一显式指定 schema.object 前缀，严禁裸对象
    - 5.4 防长时锁表：严禁 ADD COLUMN 使用 VOLATILE 函数默认值；核心千万级大表建索引/加 CHECK 输出高危告警（--strict-large-table 下硬拦截）
  六、对象幂等一致性与视图依赖变更规范
    - 6.1 同批次禁同名表/同名索引结构冲突重复定义（改索引须先显式 DROP INDEX IF EXISTS schema.idx）
    - 6.2 ALTER TABLE 新增约束必须单句且显式命名（ADD CONSTRAINT <name> ...），严禁匿名约束
    - 6.3 严禁手写 DROP [MATERIALIZED] VIEW ... CASCADE（6.3.1）；同批次严禁对同一 schema.table.column 重复修改多次类型（6.3.3）
    - 6.4 视图不兼容升级必须使用 DROP VIEW IF EXISTS schema.view 并与同一视图的 CREATE VIEW 紧邻成对编写，中间禁止插入其他语句
  七、主数据 ID 编码与容量硬门禁（DFHIS 研发强约束，规则 7.1）
    - 7.1 对核心 5 表（gy_caidan/gy_zujian/gy_zujianqx/gy_caidangjl/gy_gongneng）及经实库实证的 3 张同域消费表（gy_shujuqx.gongnengid、gy_baobiaocd.caidanid、gy_yonghucygn.caidanid）的目标 ID 列，强制 INSERT/UPDATE 写入值必须为 <=20 位纯数字（推荐 18~20 位）；硬拦截 md5/UUID/超 20 位数字/含非数字字符/超长 lpad 拼接，合规放行 NULL、gy_caidan.shangjicdid 顶层 '-'、表列引用、带 fail-closed 守卫占位符及 <=20 位纯数字拼接
  八、云效「数据变更」字段规范
    - 字段上限 <= 16,000 字符；禁止只写“见附件/xxx.sql”指针（超长例外须写明超过字段上限+摘要+附件名）
    - 边界声明：本工具静态门禁通过不能等同于运行期 PostgreSQL 执行验证
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass, field
import importlib.util
import json
import pathlib
import re
import sys
from typing import Sequence

MAX_CHARS = 16000
MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_BATCH_FILES = 500

RELEASE_FILENAME_RE = re.compile(
    r"^(?P<ver>[A-Za-z0-9._-]{1,64})__(?P<seq>[A-Za-z0-9._-]+)__(?P<schema>[a-z][a-z0-9_]*)\.sql$"
)
VERSION_LIKE_PREFIX_RE = re.compile(r"^(?:v?\d+\.\d+|release_|rc_)", re.IGNORECASE)

POINTER_RE = re.compile(r"(?i)(\.sql\b|见附件|脚本在附件|已上传云效附件|详见附件)")
OVER_CAP_NOTE_RE = re.compile(
    r"(超过.{0,12}(字段|长度).{0,8}上限|16000|16,000|16，000|存在脚本[，,\s]*脚本在附件)"
)
NONE_PLACEHOLDERS = {"无", "无变更", "无数据变更", "无库表变更", "无库表结构变更", "不填写备注", "暂无"}

DOLLAR_TAG_RE = re.compile(r"^\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?\$")

BUILTIN_SRF = {
    "UNNEST",
    "GENERATE_SERIES",
    "GENERATE_SUBSCRIPTS",
    "JSON_EACH",
    "JSONB_EACH",
    "JSON_EACH_TEXT",
    "JSONB_EACH_TEXT",
    "JSON_ARRAY_ELEMENTS",
    "JSONB_ARRAY_ELEMENTS",
    "JSON_ARRAY_ELEMENTS_TEXT",
    "JSONB_ARRAY_ELEMENTS_TEXT",
    "JSON_TO_RECORDSET",
    "JSONB_TO_RECORDSET",
    "JSON_POPULATE_RECORDSET",
    "JSONB_POPULATE_RECORDSET",
    "REGEXP_SPLIT_TO_TABLE",
    "REGEXP_MATCHES",
    "STRING_TO_TABLE",
    " XMLTABLE",
    "JSON_TABLE",
}

FROM_EXPR_FUNCS = {
    "EXTRACT",
    "SUBSTRING",
    "TRIM",
    "BTRIM",
    "LTRIM",
    "RTRIM",
    "OVERLAY",
}

FROM_CLAUSE_TERMINATORS = {
    "WHERE",
    "GROUP",
    "HAVING",
    "ORDER",
    "LIMIT",
    "OFFSET",
    "FETCH",
    "FOR",
    "WINDOW",
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "RETURNING",
    "INTO",
}

JOIN_MODIFIERS = {"INNER", "LEFT", "RIGHT", "FULL", "CROSS", "NATURAL", "OUTER"}

TEMP_TABLE_NAME_RE = re.compile(r"^(?:tmp_|temp_|bak_|backup_).+|.+_(?:tmp|bak)$", re.IGNORECASE)

VOLATILE_DEFAULT_FUNCS = {
    "RANDOM",
    "CLOCK_TIMESTAMP",
    "TIMEOFDAY",
    "GEN_RANDOM_UUID",
    "UUID_GENERATE_V4",
    "UUID_GENERATE_V1",
    "TXID_CURRENT",
    "PG_CURRENT_XACT_ID",
}

CORE_LARGE_TABLES = {
    "zy_feiyong1",
    "zy_feiyong2",
    "mz_feiyong1",
    "mz_feiyong2",
    "zy_yizhu",
    "mz_yizhu",
    "yz_bingrenyz",
    "yz_bingrenyzfy",
    "yz_yizhuzx",
    "jy_jianyanbg",
    "jy_jianyanbgmx",
    "yj_jianchasqd",
    "gy_maidianrz",
    "zy_jiekou_log",
}

# Rule 7.1: Strict <=20-digit pure numeric ID hard gate for master-data menu/component/function tables.
NUMERIC_ID_MAX_LEN = 20
PURE_DIGITS_RE = re.compile(r"^[0-9]+$")
UUID_LITERAL_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
MD5_HEX32_RE = re.compile(r"^[0-9a-fA-F]{32}$")
PLACEHOLDER_LITERAL_RE = re.compile(r"^__[A-Z][A-Z0-9_]*__$")

# Scope grounded in live 152 PostgreSQL empirical audit (DFHIS-33695):
#   Core 5: gy_caidan, gy_zujian, gy_zujianqx, gy_caidangjl, gy_gongneng
#   Verified df_zhushuju consumers: gy_shujuqx.gongnengid (varchar(20), stores caidanid),
#     gy_baobiaocd.caidanid (varchar(50)), gy_yonghucygn.caidanid (varchar(50)).
#   Explicitly excluded: gy_quanxian (Open[...], '*', 19011585-02), gy_jueseqx (Chinese names),
#     runtime log tables (df_cdss.gy_yonghuxwrz, df_bingrenzsy.gy_bingrenxxrz, etc.).
STRICT_NUMERIC_ID_COLUMNS: dict[tuple[str, str], dict[str, dict[str, bool]]] = {
    ("df_zhushuju", "gy_caidan"): {
        "caidanid": {"allow_dash_root": False},
        "shangjicdid": {"allow_dash_root": True},
        "gongnengid": {"allow_dash_root": False},
    },
    ("df_zhushuju", "gy_zujian"): {
        "zujianid": {"allow_dash_root": False},
        "caidanid": {"allow_dash_root": False},
    },
    ("df_zhushuju", "gy_zujianqx"): {
        "zujianid": {"allow_dash_root": False},
        "caidanid": {"allow_dash_root": False},
    },
    ("df_zhushuju", "gy_caidangjl"): {
        "caidanid": {"allow_dash_root": False},
        "gongnengid": {"allow_dash_root": False},
    },
    ("df_zhushuju", "gy_gongneng"): {
        "gongnengid": {"allow_dash_root": False},
        "shangjignid": {"allow_dash_root": True},
    },
    ("df_zhushuju", "gy_shujuqx"): {
        "gongnengid": {"allow_dash_root": False},
    },
    ("df_zhushuju", "gy_baobiaocd"): {
        "caidanid": {"allow_dash_root": False},
    },
    ("df_zhushuju", "gy_yonghucygn"): {
        "caidanid": {"allow_dash_root": False},
    },
}
STRICT_NUMERIC_ID_BARE_TABLES: dict[str, dict[str, dict[str, bool]]] = {
    tbl: cols for (_, tbl), cols in STRICT_NUMERIC_ID_COLUMNS.items()
}

FORBIDDEN_ID_FUNCS = {
    "MD5",
    "GEN_RANDOM_UUID",
    "UUID_GENERATE_V1",
    "UUID_GENERATE_V1MC",
    "UUID_GENERATE_V3",
    "UUID_GENERATE_V4",
    "UUID_GENERATE_V5",
    "UUID_NIL",
    "UUID_NS_DNS",
    "UUID_NS_URL",
    "UUID_NS_OID",
    "UUID_NS_X500",
    "ENCODE",
    "DIGEST",
    "SHA224",
    "SHA256",
    "SHA384",
    "SHA512",
    "HMAC",
    "CRYPT",
    "GEN_SALT",
    "TO_HEX",
}

TO_CHAR_NUMERIC_TOKEN_RE = re.compile(
    r"(?:FM|YYYY|YY|MM|DD|HH24|HH12|HH|MI|SS|MS|US|0|9)", re.IGNORECASE
)
TO_CHAR_FIXED_WIDTHS = {
    "FM": 0,
    "YYYY": 4,
    "YY": 2,
    "MM": 2,
    "DD": 2,
    "HH24": 2,
    "HH12": 2,
    "HH": 2,
    "MI": 2,
    "SS": 2,
    "MS": 3,
    "US": 6,
    "0": 1,
    "9": 0,  # '9' may be suppressed with FM; conservative min length 0
}
TO_CHAR_MAX_WIDTHS = {
    **TO_CHAR_FIXED_WIDTHS,
    "9": 1,
}

BINARY_LOWER_PREC_OPS = {"||", "+", "-", "*", "/", "%", "=", "<>", "!=", "<", ">", "<=", ">="}
NON_ALIAS_TRAILING_WORDS = {
    "NULL",
    "TRUE",
    "FALSE",
    "END",
    "CURRENT_TIMESTAMP",
    "CURRENT_DATE",
    "CURRENT_TIME",
    "CURRENT_USER",
    "USER",
    "VARYING",
    "PRECISION",
    "ZONE",
}
TYPED_STR_LITERAL_TYPES = {
    "UUID",
    "TEXT",
    "VARCHAR",
    "CHAR",
    "CHARACTER",
    "BPCHAR",
}
PG_LIKE_GUARD_SAMPLE_VALID_IDS = (
    "1",
    "10",
    "8202",
    "820102",
    "8208201020000008202",
)
NON_ALIAS_PREV_WORDS = {
    "AS",
    "NOT",
    "AND",
    "OR",
    "CASE",
    "WHEN",
    "THEN",
    "ELSE",
    "DISTINCT",
    "ALL",
    "FROM",
    "IN",
    "IS",
    "LIKE",
    "ILIKE",
    "SIMILAR",
    "TO",
    "ESCAPE",
    "BETWEEN",
    "OVER",
    "FILTER",
    "COLLATE",
}

SKILL_DIR = pathlib.Path(__file__).resolve().parent.parent
MCP_HELPER_CANDIDATES = [
    SKILL_DIR.parent / "yunxiao-requirement-archiver/scripts/comment_yunxiao.py",
    pathlib.Path.home() / ".agents/skills/yunxiao-requirement-archiver/scripts/comment_yunxiao.py",
]
ORG = "64cc7343a0c93ee7446892d5"


@dataclass(frozen=True)
class Token:
    kind: str  # WORD | QUOTED_IDENT | STR | NUM | SYM
    text: str
    upper: str
    line: int

    @property
    def is_ident(self) -> bool:
        return self.kind in ("WORD", "QUOTED_IDENT")


@dataclass
class BatchState:
    seen_filenames: dict[str, str] = field(default_factory=dict)
    total_bytes: int = 0
    file_count: int = 0
    # (schema.table, key_cols_tuple) -> (label, line, idx_name)
    active_table_indexes: dict[tuple[str, tuple[str, ...]], tuple[str, int, str]] = field(
        default_factory=dict
    )
    # idx_bare_name_lower -> list of keys in active_table_indexes + signature
    active_index_defs: dict[str, tuple[str, str, int]] = field(default_factory=dict)
    # schema.table -> (signature, label, line)
    active_table_defs: dict[str, tuple[str, str, int]] = field(default_factory=dict)
    # (schema.table, col) -> (label, line)
    altered_column_types: dict[tuple[str, str], tuple[str, int]] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


def tokenize_sql(sql: str, label: str) -> tuple[list[Token], list[str]]:
    tokens: list[Token] = []
    problems: list[str] = []
    n = len(sql)
    i = 0
    line = 1

    while i < n:
        ch = sql[i]
        if ch == "\n":
            line += 1
            i += 1
            continue
        if ch in (" ", "\t", "\r", "\f", "\v"):
            i += 1
            continue

        # Single-line comment --
        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            i += 2
            while i < n and sql[i] != "\n":
                i += 1
            continue

        # Nested block comment /* ... */
        if ch == "/" and i + 1 < n and sql[i + 1] == "*":
            start_line = line
            depth = 1
            i += 2
            while i < n and depth > 0:
                if sql[i] == "\n":
                    line += 1
                    i += 1
                elif sql[i] == "/" and i + 1 < n and sql[i + 1] == "*":
                    depth += 1
                    i += 2
                elif sql[i] == "*" and i + 1 < n and sql[i + 1] == "/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
            if depth > 0:
                problems.append(
                    f"[{label}] [规则 2.1] 第 {start_line} 行多行块注释 /* ... */ 未闭合"
                )
            continue

        # Escape string literal E'...' or e'...'
        if ch in ("E", "e") and i + 1 < n and sql[i + 1] == "'" and (
            i == 0 or not (sql[i - 1].isalnum() or sql[i - 1] == "_")
        ):
            start_line = line
            i += 2
            buf: list[str] = []
            closed = False
            while i < n:
                c = sql[i]
                if c == "\n":
                    line += 1
                    buf.append(c)
                    i += 1
                elif c == "\\" and i + 1 < n:
                    if sql[i + 1] == "\n":
                        line += 1
                    buf.append(sql[i + 1])
                    i += 2
                elif c == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        buf.append("'")
                        i += 2
                    else:
                        i += 1
                        closed = True
                        break
                else:
                    buf.append(c)
                    i += 1
            if not closed:
                problems.append(
                    f"[{label}] [规则 2.1] 第 {start_line} 行单引号字符串未闭合"
                )
            val = "".join(buf)
            tokens.append(Token("STR", val, val.upper(), start_line))
            continue

        # Standard single-quoted string '...'
        if ch == "'":
            start_line = line
            i += 1
            buf = []
            closed = False
            while i < n:
                c = sql[i]
                if c == "\n":
                    line += 1
                    buf.append(c)
                    i += 1
                elif c == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        buf.append("'")
                        i += 2
                    else:
                        i += 1
                        closed = True
                        break
                else:
                    buf.append(c)
                    i += 1
            if not closed:
                problems.append(
                    f"[{label}] [规则 2.1] 第 {start_line} 行单引号字符串未闭合"
                )
            val = "".join(buf)
            tokens.append(Token("STR", val, val.upper(), start_line))
            continue

        # Double-quoted identifier "..."
        if ch == '"':
            start_line = line
            i += 1
            buf = []
            closed = False
            while i < n:
                c = sql[i]
                if c == "\n":
                    line += 1
                    buf.append(c)
                    i += 1
                elif c == '"':
                    if i + 1 < n and sql[i + 1] == '"':
                        buf.append('"')
                        i += 2
                    else:
                        i += 1
                        closed = True
                        break
                else:
                    buf.append(c)
                    i += 1
            if not closed:
                problems.append(
                    f"[{label}] [规则 2.1] 第 {start_line} 行双引号标识符 \"...\" 未闭合"
                )
            val = "".join(buf)
            if not val:
                problems.append(f"[{label}] [规则 2.1] 第 {start_line} 行存在空双引号标识符 \"\"")
            tokens.append(Token("QUOTED_IDENT", val, val.upper(), start_line))
            continue

        # Dollar-quoted string $$...$$ or $tag$...$tag$
        if ch == "$":
            m = DOLLAR_TAG_RE.match(sql[i:])
            if m:
                delim = m.group(0)
                start_line = line
                i += len(delim)
                end_pos = sql.find(delim, i)
                if end_pos == -1:
                    problems.append(
                        f"[{label}] [规则 2.1] 第 {start_line} 行美元引号 {delim} 未闭合"
                    )
                    body = sql[i:]
                    line += body.count("\n")
                    tokens.append(Token("STR", body, body.upper(), start_line))
                    break
                body = sql[i:end_pos]
                line += body.count("\n")
                i = end_pos + len(delim)
                tokens.append(Token("STR", body, body.upper(), start_line))
                continue

        # Full-width semicolon
        if ch == "；":
            problems.append(
                f"[{label}] [规则 2.2] 第 {line} 行误用中文全角分号“；”，必须使用英文半角分号“;”"
            )
            tokens.append(Token("SYM", ";", ";", line))
            i += 1
            continue

        # Backtick (MySQL identifier or Markdown ```sql fence)
        if ch == "`":
            if sql[i : i + 3] == "```":
                problems.append(
                    f"[{label}] [规则 2.4] 第 {line} 行包含 Markdown 代码块围栏 ```（字段与 .sql 文件须直接写纯 SQL）"
                )
                while i < n and sql[i] != "\n":
                    i += 1
                continue
            problems.append(
                f"[{label}] [规则 2.4] 第 {line} 行出现 MySQL 反引号 `...` 标识符，PostgreSQL 请使用标准标识符"
            )
            i += 1
            continue

        # Numbers
        if ch.isdigit():
            start = i
            while i < n and (sql[i].isdigit() or sql[i] == "."):
                if sql[i] == "." and i + 1 < n and sql[i + 1] == ".":
                    break
                i += 1
            val = sql[start:i]
            tokens.append(Token("NUM", val, val, line))
            continue

        # Words / Identifiers (including Unicode letters for Chinese identifiers/aliases if any)
        if ch.isalpha() or ch == "_" or ord(ch) >= 128:
            start = i
            while i < n and (
                sql[i].isalnum() or sql[i] == "_" or ord(sql[i]) >= 128
            ) and sql[i] not in ("；", "，", "（", "）", "“", "”", "‘", "’"):
                i += 1
            val = sql[start:i]
            if not val:
                problems.append(f"[{label}] [规则 2.2] 第 {line} 行出现非法全角标点“{ch}”")
                i += 1
                continue
            tokens.append(Token("WORD", val, val.upper(), line))
            continue

        # Two-char operators
        two = sql[i : i + 2]
        if two in ("::", "<>", "!=", "<=", ">=", "||", "->>", "->", "#>", "@>", "<@"):
            if two == "->>" and sql[i : i + 3] == "->>":
                tokens.append(Token("SYM", "->>", "->>", line))
                i += 3
                continue
            tokens.append(Token("SYM", two, two, line))
            i += 2
            continue

        tokens.append(Token("SYM", ch, ch, line))
        i += 1

    return tokens, problems


def split_statements(tokens: Sequence[Token], label: str) -> tuple[list[list[Token]], list[str]]:
    stmts: list[list[Token]] = []
    problems: list[str] = []
    cur: list[Token] = []
    depth = 0
    open_paren_line = 1

    for tok in tokens:
        if tok.kind == "SYM" and tok.text == "(":
            if depth == 0:
                open_paren_line = tok.line
            depth += 1
            cur.append(tok)
        elif tok.kind == "SYM" and tok.text == ")":
            if depth == 0:
                problems.append(f"[{label}] [规则 2.1] 第 {tok.line} 行存在多余的右括号 ')'")
            else:
                depth -= 1
            cur.append(tok)
        elif tok.kind == "SYM" and tok.text == ";":
            if depth != 0:
                problems.append(
                    f"[{label}] [规则 2.1] 第 {open_paren_line} 行左括号 '(' 未闭合即在第 {tok.line} 行遇到分号 ';'"
                )
                depth = 0
            if not cur:
                problems.append(f"[{label}] [规则 2.2] 第 {tok.line} 行存在空语句（多余分号 ;;）")
            else:
                stmts.append(cur)
                cur = []
        else:
            cur.append(tok)

    if depth != 0:
        problems.append(f"[{label}] [规则 2.1] 第 {open_paren_line} 行括号 '(' 未成对闭合")
    if cur:
        problems.append(
            f"[{label}] [规则 2.2] 第 {cur[-1].line} 行语句末尾缺少英文半角分号 ';'（起始于第 {cur[0].line} 行）"
        )
        stmts.append(cur)

    return stmts, problems


def _norm_ident(tok: Token) -> str:
    return tok.text.strip().lower()


def _read_qualified_name(tokens: Sequence[Token], idx: int) -> tuple[list[str], int, int]:
    """Read dot-separated identifier chain starting at idx.
    Returns (parts_lower, next_idx, start_line).
    """
    n = len(tokens)
    if idx >= n or not tokens[idx].is_ident:
        return [], idx, (tokens[idx].line if idx < n else 1)
    start_line = tokens[idx].line
    parts = [_norm_ident(tokens[idx])]
    j = idx + 1
    while j + 1 < n and tokens[j].kind == "SYM" and tokens[j].text == "." and tokens[j + 1].is_ident:
        parts.append(_norm_ident(tokens[j + 1]))
        j += 2
    return parts, j, start_line


def _strip_outer_parens(tokens: Sequence[Token]) -> list[Token]:
    res = list(tokens)
    while len(res) >= 2 and res[0].kind == "SYM" and res[0].text == "(" and res[-1].kind == "SYM" and res[-1].text == ")":
        depth = 0
        matched_end = False
        for k, t in enumerate(res):
            if t.kind == "SYM" and t.text == "(":
                depth += 1
            elif t.kind == "SYM" and t.text == ")":
                depth -= 1
                if depth == 0:
                    matched_end = k == len(res) - 1
                    break
        if matched_end:
            res = res[1:-1]
        else:
            break
    return res


def _is_tautology_where(where_tokens: Sequence[Token]) -> bool:
    """Detect WHERE 1=1, WHERE true, WHERE 'a'='a', WHERE not false, or top-level ... OR 1=1 / OR true."""
    toks = _strip_outer_parens(where_tokens)
    if not toks:
        return True

    # Split by top-level OR: if ANY top-level OR branch is tautological, whole WHERE is tautological.
    branches: list[list[Token]] = []
    cur: list[Token] = []
    depth = 0
    for t in toks:
        if t.kind == "SYM" and t.text == "(":
            depth += 1
            cur.append(t)
        elif t.kind == "SYM" and t.text == ")":
            depth = max(0, depth - 1)
            cur.append(t)
        elif depth == 0 and t.kind == "WORD" and t.upper == "OR":
            branches.append(cur)
            cur = []
        else:
            cur.append(t)
    branches.append(cur)

    for br in branches:
        b = _strip_outer_parens(br)
        if len(b) == 1 and b[0].kind == "WORD" and b[0].upper == "TRUE":
            return True
        if len(b) == 2 and b[0].upper == "NOT" and b[1].upper == "FALSE":
            return True
        if len(b) == 3 and b[1].kind == "SYM" and b[1].text == "=":
            left, right = b[0], b[2]
            if left.kind in ("NUM", "STR") and right.kind == left.kind and left.text == right.text:
                return True
        if len(b) == 3 and b[1].kind == "SYM" and b[1].text in ("<>", "!="):
            left, right = b[0], b[2]
            if left.kind in ("NUM", "STR") and right.kind == left.kind and left.text != right.text:
                return True
    return False


def _is_weak_is_not_null_where(where_tokens: Sequence[Token]) -> bool:
    """Detect single weak condition `WHERE [alias.]col IS NOT NULL`."""
    b = _strip_outer_parens(where_tokens)
    parts, next_idx, _ = _read_qualified_name(b, 0)
    if not parts or len(parts) > 2:
        return False
    rem = [t.upper for t in b[next_idx:]]
    return rem == ["IS", "NOT", "NULL"]


def _extract_top_level_where(stmt: Sequence[Token]) -> list[Token] | None:
    """Return tokens belonging to depth-0 WHERE clause (up to RETURNING / ;)."""
    depth = 0
    where_idx = None
    for idx, tok in enumerate(stmt):
        if tok.kind == "SYM" and tok.text == "(":
            depth += 1
        elif tok.kind == "SYM" and tok.text == ")":
            depth = max(0, depth - 1)
        elif depth == 0 and tok.kind == "WORD" and tok.upper == "WHERE":
            where_idx = idx
            break
    if where_idx is None:
        return None
    out: list[Token] = []
    depth = 0
    for tok in stmt[where_idx + 1 :]:
        if tok.kind == "SYM" and tok.text == "(":
            depth += 1
        elif tok.kind == "SYM" and tok.text == ")":
            depth = max(0, depth - 1)
        elif depth == 0 and tok.kind == "WORD" and tok.upper in ("RETURNING", "ORDER", "LIMIT"):
            break
        out.append(tok)
    return out


def _extract_paren_group(tokens: Sequence[Token], open_idx: int) -> tuple[list[Token], int]:
    """Given tokens[open_idx] == '(', return (inner_tokens, idx_after_close)."""
    depth = 0
    inner: list[Token] = []
    for k in range(open_idx, len(tokens)):
        t = tokens[k]
        if t.kind == "SYM" and t.text == "(":
            depth += 1
            if depth > 1:
                inner.append(t)
        elif t.kind == "SYM" and t.text == ")":
            depth -= 1
            if depth == 0:
                return inner, k + 1
            inner.append(t)
        else:
            inner.append(t)
    return inner, len(tokens)


def _canonical_index_columns(inner_tokens: Sequence[Token]) -> tuple[str, ...]:
    """Canonicalize index key columns/expressions inside (...) for Rule 4.6 comparison."""
    items: list[list[Token]] = []
    cur: list[Token] = []
    depth = 0
    for t in inner_tokens:
        if t.kind == "SYM" and t.text == "(":
            depth += 1
            cur.append(t)
        elif t.kind == "SYM" and t.text == ")":
            depth = max(0, depth - 1)
            cur.append(t)
        elif depth == 0 and t.kind == "SYM" and t.text == ",":
            items.append(cur)
            cur = []
        else:
            cur.append(t)
    if cur:
        items.append(cur)

    out: list[str] = []
    for item in items:
        # Strip trailing ASC / DESC / NULLS FIRST / NULLS LAST / COLLATE <x> / *_ops at depth 0
        trimmed = list(item)
        while trimmed:
            u = trimmed[-1].upper
            if len(trimmed) >= 2 and trimmed[-2].upper == "NULLS" and u in ("FIRST", "LAST"):
                trimmed = trimmed[:-2]
                continue
            if u in ("ASC", "DESC"):
                trimmed = trimmed[:-1]
                continue
            if len(trimmed) >= 2 and trimmed[-2].upper == "COLLATE":
                trimmed = trimmed[:-2]
                continue
            if trimmed[-1].is_ident and u.endswith("_OPS") and len(trimmed) >= 2:
                trimmed = trimmed[:-1]
                continue
            break
        trimmed = _strip_outer_parens(trimmed)
        out.append(" ".join(t.text.lower() if t.kind != "STR" else f"'{t.text}'" for t in trimmed))
    return tuple(out)


def _check_glued_statements(stmt: Sequence[Token], label: str, problems: list[str]) -> None:
    """Detect two SQL statements accidentally concatenated due to missing semicolon (Rule 2.2)."""
    n = len(stmt)
    depth = 0
    for idx in range(1, n):
        tok = stmt[idx]
        if tok.kind == "SYM" and tok.text == "(":
            depth += 1
            continue
        if tok.kind == "SYM" and tok.text == ")":
            depth = max(0, depth - 1)
            continue
        if depth != 0 or tok.kind != "WORD":
            continue

        u = tok.upper
        prev_u = stmt[idx - 1].upper
        nxt_u = stmt[idx + 1].upper if idx + 1 < n else ""

        if u == "ALTER" and nxt_u in ("TABLE", "VIEW", "MATERIALIZED", "INDEX", "SEQUENCE", "SYSTEM", "TYPE", "DOMAIN"):
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 ALTER 语句粘连"
            )
            return
        if u == "CREATE" and nxt_u in (
            "TABLE",
            "INDEX",
            "UNIQUE",
            "VIEW",
            "OR",
            "MATERIALIZED",
            "SEQUENCE",
            "FUNCTION",
            "PROCEDURE",
            "TRIGGER",
            "TYPE",
        ):
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 CREATE 语句粘连"
            )
            return
        if u == "DROP" and nxt_u in (
            "TABLE",
            "VIEW",
            "MATERIALIZED",
            "INDEX",
            "SEQUENCE",
            "DATABASE",
            "SCHEMA",
            "OWNED",
            "FUNCTION",
            "PROCEDURE",
            "TYPE",
        ):
            # Note: inside ALTER TABLE, `DROP COLUMN` / `DROP CONSTRAINT` / `DROP NOT NULL` / `DROP DEFAULT` is legal!
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 DROP 语句粘连"
            )
            return
        if u == "COMMENT" and nxt_u == "ON":
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 COMMENT ON 语句粘连"
            )
            return
        if u == "TRUNCATE" and (nxt_u == "TABLE" or (idx + 1 < n and stmt[idx + 1].is_ident)):
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 TRUNCATE 语句粘连"
            )
            return
        if u == "INSERT" and nxt_u == "INTO" and prev_u not in ("ON", "FOR", "OR"):
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 INSERT INTO 语句粘连"
            )
            return
        if u == "UPDATE" and prev_u not in ("FOR", "DO", "ON", "OR"):
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 UPDATE 语句粘连"
            )
            return
        if u == "DELETE" and nxt_u == "FROM" and prev_u not in ("ON", "FOR", "OR"):
            problems.append(
                f"[{label}] [规则 2.2] 第 {tok.line} 行疑似漏写上一句分号导致 DELETE FROM 语句粘连"
            )
            return


def _check_bare_objects_in_queries(
    stmt: Sequence[Token], label: str, problems: list[str]
) -> None:
    """Scan FROM / JOIN / DELETE USING / REFERENCES / regclass at all subquery depths (Rule 5.3)."""
    n = len(stmt)
    stmt_head = stmt[0].upper if n else ""

    # Per-paren-depth state: {"in_from": bool, "func_name": str | None}
    stack: list[dict[str, object]] = [{"in_from": False, "func_name": None}]

    def check_table_item(pos: int) -> int:
        j = pos
        while j < n and stmt[j].upper in ("LATERAL", "ONLY"):
            j += 1
        if j >= n:
            return j
        if stmt[j].kind == "SYM" and stmt[j].text == "(":
            return j
        if stmt[j].upper == "VALUES" and j + 1 < n and stmt[j + 1].text == "(":
            return j
        parts, next_j, tline = _read_qualified_name(stmt, j)
        if not parts:
            return j
        if len(parts) == 1:
            # Check if built-in set-returning function e.g. unnest(...)
            if next_j < n and stmt[next_j].kind == "SYM" and stmt[next_j].text == "(":
                if parts[0].upper() in BUILTIN_SRF:
                    return next_j
                problems.append(
                    f"[{label}] [规则 5.3] 第 {tline} 行函数调用缺少 schema 前缀：{parts[0]}(...)"
                )
                return next_j
            hint = (
                "（系统表请加 pg_catalog. 前缀，如 pg_catalog." + parts[0] + "）"
                if parts[0].startswith("pg_")
                else ""
            )
            problems.append(
                f"[{label}] [规则 5.3] 第 {tline} 行裸对象缺少 schema.object 前缀：{parts[0]}{hint}"
            )
        return next_j

    idx = 0
    while idx < n:
        tok = stmt[idx]
        if tok.kind == "SYM" and tok.text == "(":
            prev_word = stmt[idx - 1].upper if idx > 0 and stmt[idx - 1].is_ident else None
            stack.append({"in_from": False, "func_name": prev_word})
            idx += 1
            continue
        if tok.kind == "SYM" and tok.text == ")":
            if len(stack) > 1:
                stack.pop()
            idx += 1
            continue

        cur_state = stack[-1]

        # Check 'xxx'::regclass
        if (
            tok.kind == "STR"
            and idx + 2 < n
            and stmt[idx + 1].text == "::"
            and stmt[idx + 2].upper == "REGCLASS"
        ):
            if "." not in tok.text.strip():
                problems.append(
                    f"[{label}] [规则 5.3] 第 {tok.line} 行 regclass 字面量 '{tok.text}' 缺少 schema. 前缀"
                )

        # REFERENCES <schema.table>
        if tok.kind == "WORD" and tok.upper == "REFERENCES":
            parts, next_j, tline = _read_qualified_name(stmt, idx + 1)
            if parts and len(parts) < 2:
                problems.append(
                    f"[{label}] [规则 5.3] 第 {tline} 行外键 REFERENCES 裸对象缺少 schema 前缀：{parts[0]}"
                )
            idx = next_j
            continue

        # Dialect checks usable inside expressions (Rule 2.4)
        if tok.kind == "WORD":
            u = tok.upper
            nxt_is_paren = idx + 1 < n and stmt[idx + 1].text == "("
            if u in ("VARCHAR2", "NVARCHAR2", "SYSDATE", "SYSTIMESTAMP"):
                problems.append(
                    f"[{label}] [规则 2.4] 第 {tok.line} 行出现非 PostgreSQL 方言关键字 {tok.text}"
                )
            elif u == "NUMBER" and nxt_is_paren:
                problems.append(
                    f"[{label}] [规则 2.4] 第 {tok.line} 行出现 Oracle 方言 NUMBER(...)，请改用 numeric/integer/bigint"
                )
            elif u in ("NVL", "IFNULL", "DECODE") and nxt_is_paren:
                problems.append(
                    f"[{label}] [规则 2.4] 第 {tok.line} 行出现非 PostgreSQL 函数 {tok.text}(...)，请改用 COALESCE 或 CASE WHEN"
                )
            elif u == "DUAL" and idx > 0 and stmt[idx - 1].upper == "FROM":
                problems.append(
                    f"[{label}] [规则 2.4] 第 {tok.line} 行出现 Oracle 方言 FROM DUAL"
                )
                idx += 1
                continue

        # Subquery CTE check: ( WITH name AS (
        if (
            tok.kind == "WORD"
            and tok.upper == "WITH"
            and idx > 0
            and stmt[idx - 1].text == "("
        ):
            problems.append(
                f"[{label}] [规则 2.3] 第 {tok.line} 行严禁使用子查询 WITH 语句（CTE 公用表表达式）"
            )

        # FROM clause handling
        if tok.kind == "WORD" and tok.upper == "FROM":
            prev_u = stmt[idx - 1].upper if idx > 0 else ""
            enclosing_fn = cur_state.get("func_name")
            if prev_u == "DISTINCT":
                # IS [NOT] DISTINCT FROM <expr>
                idx += 1
                continue
            if enclosing_fn in FROM_EXPR_FUNCS:
                # EXTRACT(... FROM ...), SUBSTRING(... FROM ...), TRIM(... FROM ...)
                idx += 1
                continue
            if len(stack) == 1 and stmt_head in ("COPY", "REVOKE", "SET", "ALTER"):
                idx += 1
                continue
            if prev_u == "DELETE":
                # DELETE FROM [ONLY] <schema.table>
                check_table_item(idx + 1)
                idx += 1
                continue
            # Standard SELECT/UPDATE FROM <table_list>
            cur_state["in_from"] = True
            check_table_item(idx + 1)
            idx += 1
            continue

        # DELETE ... USING <table_list> at top level
        if (
            len(stack) == 1
            and stmt_head == "DELETE"
            and tok.kind == "WORD"
            and tok.upper == "USING"
        ):
            cur_state["in_from"] = True
            check_table_item(idx + 1)
            idx += 1
            continue

        if cur_state.get("in_from"):
            if tok.kind == "WORD" and tok.upper in FROM_CLAUSE_TERMINATORS:
                cur_state["in_from"] = False
            elif tok.kind == "WORD" and tok.upper == "JOIN":
                check_table_item(idx + 1)
            elif tok.kind == "SYM" and tok.text == ",":
                check_table_item(idx + 1)

        idx += 1


def _require_qualified_obj(
    parts: list[str],
    line: int,
    label: str,
    context_desc: str,
    problems: list[str],
    expected_parts: int = 2,
) -> str:
    if not parts:
        return ""
    joined = ".".join(parts)
    if expected_parts == 3:
        if len(parts) < 3:
            problems.append(
                f"[{label}] [规则 5.3] 第 {line} 行 {context_desc} 必须完整书写 schema.table.column（当前为 {joined}）"
            )
    else:
        if len(parts) < 2:
            problems.append(
                f"[{label}] [规则 5.3] 第 {line} 行 {context_desc} 裸对象缺少 schema.object 前缀：{joined}"
            )
    return joined


def _lookup_numeric_id_columns(parts: Sequence[str]) -> dict[str, dict[str, bool]] | None:
    if len(parts) >= 2:
        return STRICT_NUMERIC_ID_COLUMNS.get((parts[-2], parts[-1]))
    if len(parts) == 1:
        return STRICT_NUMERIC_ID_BARE_TABLES.get(parts[0])
    return None


def _split_top_level_commas(tokens: Sequence[Token]) -> list[list[Token]]:
    items: list[list[Token]] = []
    cur: list[Token] = []
    pdepth = 0
    cdepth = 0
    for tok in tokens:
        if tok.kind == "SYM" and tok.text == "(":
            pdepth += 1
            cur.append(tok)
        elif tok.kind == "SYM" and tok.text == ")":
            pdepth = max(0, pdepth - 1)
            cur.append(tok)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "CASE":
            cdepth += 1
            cur.append(tok)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "END":
            cdepth = max(0, cdepth - 1)
            cur.append(tok)
        elif pdepth == 0 and cdepth == 0 and tok.kind == "SYM" and tok.text == ",":
            items.append(cur)
            cur = []
        else:
            cur.append(tok)
    if cur or items:
        items.append(cur)
    return items


def _split_top_level_op(tokens: Sequence[Token], op_text: str) -> list[list[Token]]:
    parts: list[list[Token]] = []
    cur: list[Token] = []
    pdepth = 0
    cdepth = 0
    for tok in tokens:
        if tok.kind == "SYM" and tok.text == "(":
            pdepth += 1
            cur.append(tok)
        elif tok.kind == "SYM" and tok.text == ")":
            pdepth = max(0, pdepth - 1)
            cur.append(tok)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "CASE":
            cdepth += 1
            cur.append(tok)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "END":
            cdepth = max(0, cdepth - 1)
            cur.append(tok)
        elif pdepth == 0 and cdepth == 0 and tok.kind == "SYM" and tok.text == op_text:
            parts.append(cur)
            cur = []
        else:
            cur.append(tok)
    parts.append(cur)
    return parts


def _split_top_level_keyword(tokens: Sequence[Token], keywords: set[str]) -> list[list[Token]]:
    parts: list[list[Token]] = []
    cur: list[Token] = []
    pdepth = 0
    cdepth = 0
    i = 0
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        if tok.kind == "SYM" and tok.text == "(":
            pdepth += 1
            cur.append(tok)
        elif tok.kind == "SYM" and tok.text == ")":
            pdepth = max(0, pdepth - 1)
            cur.append(tok)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "CASE":
            cdepth += 1
            cur.append(tok)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "END":
            cdepth = max(0, cdepth - 1)
            cur.append(tok)
        elif pdepth == 0 and cdepth == 0 and tok.kind == "WORD" and tok.upper in keywords:
            parts.append(cur)
            cur = []
            if tok.upper in ("UNION", "INTERSECT", "EXCEPT") and i + 1 < n and tokens[i + 1].upper in ("ALL", "DISTINCT"):
                i += 1
        else:
            cur.append(tok)
        i += 1
    parts.append(cur)
    return parts


def _is_type_spec_tokens(toks: Sequence[Token]) -> bool:
    """Return True if toks represents a PostgreSQL type spec following ::."""
    if not toks:
        return False
    i = 0
    n = len(toks)
    if not toks[i].is_ident:
        return False
    while i < n:
        t = toks[i]
        if t.is_ident:
            i += 1
        elif t.kind == "SYM" and t.text == ".":
            if i + 1 >= n or not toks[i + 1].is_ident:
                return False
            i += 1
        elif t.kind == "SYM" and t.text == "(":
            _, i = _extract_paren_group(toks, i)
        elif t.kind == "SYM" and t.text == "[" and i + 1 < n and toks[i + 1].text == "]":
            i += 2
        else:
            return False
    return True


def _has_top_level_lower_op(tokens: Sequence[Token]) -> bool:
    pdepth = 0
    cdepth = 0
    for tok in tokens:
        if tok.kind == "SYM" and tok.text == "(":
            pdepth += 1
        elif tok.kind == "SYM" and tok.text == ")":
            pdepth = max(0, pdepth - 1)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "CASE":
            cdepth += 1
            return True
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "END":
            cdepth = max(0, cdepth - 1)
        elif pdepth == 0 and cdepth == 0:
            if tok.kind == "SYM" and tok.text in BINARY_LOWER_PREC_OPS:
                return True
            if tok.kind == "WORD" and tok.upper in ("AND", "OR"):
                return True
    return False


def _is_typed_string_literal_prefix(prefix_toks: Sequence[Token]) -> bool:
    """Return True if prefix_toks is a PG typed string literal prefix like uuid, text, varchar(50), character varying(50)."""
    if not prefix_toks:
        return False
    i = 0
    n = len(prefix_toks)
    # Optional schema prefix e.g. pg_catalog.varchar
    if n >= 3 and prefix_toks[0].is_ident and prefix_toks[1].kind == "SYM" and prefix_toks[1].text == ".":
        i = 2
    if i >= n or not prefix_toks[i].is_ident or prefix_toks[i].upper not in TYPED_STR_LITERAL_TYPES:
        return False
    base_type = prefix_toks[i].upper
    i += 1
    if base_type == "CHARACTER" and i < n and prefix_toks[i].is_ident and prefix_toks[i].upper == "VARYING":
        i += 1
    if i < n and prefix_toks[i].kind == "SYM" and prefix_toks[i].text == "(":
        _, i = _extract_paren_group(prefix_toks, i)
    return i == n


def _unwrap_expr_casts(tokens: Sequence[Token]) -> list[Token]:
    """Strip outer matching parens, CAST(x AS type), PG typed string literal prefixes, and trailing ::type."""
    cur = list(tokens)
    while cur:
        changed = False
        stripped = _strip_outer_parens(cur)
        if len(stripped) != len(cur):
            cur = stripped
            changed = True

        # CAST(expr AS type)
        if (
            len(cur) >= 4
            and cur[0].kind == "WORD"
            and cur[0].upper == "CAST"
            and cur[1].kind == "SYM"
            and cur[1].text == "("
        ):
            inner, after_idx = _extract_paren_group(cur, 1)
            if after_idx == len(cur):
                pdepth = 0
                cdepth = 0
                as_pos = None
                for k, t in enumerate(inner):
                    if t.kind == "SYM" and t.text == "(":
                        pdepth += 1
                    elif t.kind == "SYM" and t.text == ")":
                        pdepth = max(0, pdepth - 1)
                    elif pdepth == 0 and t.kind == "WORD" and t.upper == "CASE":
                        cdepth += 1
                    elif pdepth == 0 and t.kind == "WORD" and t.upper == "END":
                        cdepth = max(0, cdepth - 1)
                    elif pdepth == 0 and cdepth == 0 and t.kind == "WORD" and t.upper == "AS":
                        as_pos = k
                        break
                if as_pos is not None and as_pos > 0:
                    cur = inner[:as_pos]
                    changed = True

        # Trailing ::type only when no lower-precedence top-level operator (like ||) exists
        if not _has_top_level_lower_op(cur):
            pdepth = 0
            cast_pos = None
            for k, t in enumerate(cur):
                if t.kind == "SYM" and t.text == "(":
                    pdepth += 1
                elif t.kind == "SYM" and t.text == ")":
                    pdepth = max(0, pdepth - 1)
                elif pdepth == 0 and t.kind == "SYM" and t.text == "::":
                    cast_pos = k
            if cast_pos is not None and cast_pos > 0 and _is_type_spec_tokens(cur[cast_pos + 1 :]):
                cur = cur[:cast_pos]
                changed = True

        # PostgreSQL typed string literal prefix: uuid '...', varchar(50) '...', character varying '...', text '...'
        if len(cur) >= 2 and cur[-1].kind == "STR" and _is_typed_string_literal_prefix(cur[:-1]):
            cur = [cur[-1]]
            changed = True

        if not changed:
            break
    return cur


def _pg_like_match(
    value: str,
    pattern: str,
    *,
    escape_char: str = "\\",
    case_insensitive: bool = False,
) -> bool | None:
    """Evaluate PostgreSQL LIKE/ILIKE matching with exact escape semantics. Returns None on invalid pattern."""
    if len(escape_char) > 1:
        return None
    regex_parts: list[str] = ["\\A"]
    i = 0
    n = len(pattern)
    while i < n:
        ch = pattern[i]
        if escape_char and ch == escape_char:
            if i + 1 >= n:
                return None  # PG SQLSTATE 22025: LIKE pattern must not end with escape character
            regex_parts.append(re.escape(pattern[i + 1]))
            i += 2
        elif ch == "%":
            regex_parts.append(".*")
            i += 1
        elif ch == "_":
            regex_parts.append(".")
            i += 1
        else:
            regex_parts.append(re.escape(ch))
            i += 1
    regex_parts.append("\\Z")
    flags = re.DOTALL | (re.IGNORECASE if case_insensitive else 0)
    return bool(re.match("".join(regex_parts), value, flags=flags))


def _is_valid_like_placeholder_guard(
    ph: str,
    rhs_tokens: Sequence[Token],
    *,
    case_insensitive: bool,
) -> bool:
    """Verify PG LIKE/ILIKE [ESCAPE '<ch>'] matches placeholder ph itself AND rejects no valid numeric IDs."""
    if not rhs_tokens:
        return False
    # Split optional top-level ESCAPE clause
    pdepth = 0
    esc_pos = None
    for idx, t in enumerate(rhs_tokens):
        if t.kind == "SYM" and t.text == "(":
            pdepth += 1
        elif t.kind == "SYM" and t.text == ")":
            pdepth = max(0, pdepth - 1)
        elif pdepth == 0 and t.kind == "WORD" and t.upper == "ESCAPE":
            esc_pos = idx
            break
    pat_toks = _unwrap_expr_casts(rhs_tokens[:esc_pos] if esc_pos is not None else rhs_tokens)
    if len(pat_toks) != 1 or pat_toks[0].kind != "STR":
        return False
    pattern = pat_toks[0].text

    escape_char = "\\"  # PostgreSQL default LIKE escape character
    if esc_pos is not None:
        esc_toks = _unwrap_expr_casts(rhs_tokens[esc_pos + 1 :])
        if len(esc_toks) != 1 or esc_toks[0].kind != "STR" or len(esc_toks[0].text) > 1:
            return False
        escape_char = esc_toks[0].text

    # Condition 1: pattern MUST match the unreplaced placeholder itself (fail-closed)
    matches_ph = _pg_like_match(ph, pattern, escape_char=escape_char, case_insensitive=case_insensitive)
    if matches_ph is not True:
        return False

    # Condition 2: pattern MUST NOT match legitimate pure numeric IDs (blocks unescaped '__%')
    for sample in PG_LIKE_GUARD_SAMPLE_VALID_IDS:
        m = _pg_like_match(sample, pattern, escape_char=escape_char, case_insensitive=case_insensitive)
        if m is not False:
            return False
    return True


def _extract_placeholder_guard_from_atom(atom_toks: Sequence[Token]) -> str | None:
    """Extract fail-closed guarded placeholder name from a single atomic boolean predicate."""
    c = _strip_outer_parens(atom_toks)
    if not c:
        return None
    n = len(c)

    # Form 1: NOT (<lhs> LIKE|ILIKE <pat> [ESCAPE '<ch>'])
    if c[0].kind == "WORD" and c[0].upper == "NOT" and n >= 4:
        inner_not = _strip_outer_parens(c[1:])
        pdepth = 0
        op_pos = None
        is_ilike = False
        for k, t in enumerate(inner_not):
            if t.kind == "SYM" and t.text == "(":
                pdepth += 1
            elif t.kind == "SYM" and t.text == ")":
                pdepth = max(0, pdepth - 1)
            elif pdepth == 0 and t.kind == "WORD" and t.upper in ("LIKE", "ILIKE"):
                op_pos = k
                is_ilike = t.upper == "ILIKE"
                break
        if op_pos is not None and op_pos > 0:
            lhs = _unwrap_expr_casts(inner_not[:op_pos])
            if len(lhs) == 1 and lhs[0].kind == "STR" and PLACEHOLDER_LITERAL_RE.match(lhs[0].text):
                ph = lhs[0].text
                if _is_valid_like_placeholder_guard(ph, inner_not[op_pos + 1 :], case_insensitive=is_ilike):
                    return ph
        return None

    # Scan top-level operator in c: NOT LIKE/ILIKE, <>/!=, ~
    pdepth = 0
    for k, t in enumerate(c):
        if t.kind == "SYM" and t.text == "(":
            pdepth += 1
        elif t.kind == "SYM" and t.text == ")":
            pdepth = max(0, pdepth - 1)
        elif pdepth == 0:
            # Form 2: <lhs> NOT LIKE|ILIKE <pat> [ESCAPE '<ch>']
            if (
                t.kind == "WORD"
                and t.upper == "NOT"
                and k > 0
                and k + 1 < n
                and c[k + 1].kind == "WORD"
                and c[k + 1].upper in ("LIKE", "ILIKE")
            ):
                lhs = _unwrap_expr_casts(c[:k])
                if len(lhs) == 1 and lhs[0].kind == "STR" and PLACEHOLDER_LITERAL_RE.match(lhs[0].text):
                    ph = lhs[0].text
                    is_ilike = c[k + 1].upper == "ILIKE"
                    if _is_valid_like_placeholder_guard(ph, c[k + 2 :], case_insensitive=is_ilike):
                        return ph
                return None

            # Form 3: <lhs> <>|!= <rhs> (both unwrap to exact same placeholder)
            if t.kind == "SYM" and t.text in ("<>", "!=") and k > 0 and k + 1 < n:
                lhs = _unwrap_expr_casts(c[:k])
                rhs = _unwrap_expr_casts(c[k + 1 :])
                if (
                    len(lhs) == 1
                    and len(rhs) == 1
                    and lhs[0].kind == "STR"
                    and rhs[0].kind == "STR"
                    and lhs[0].text == rhs[0].text
                    and PLACEHOLDER_LITERAL_RE.match(lhs[0].text)
                ):
                    return lhs[0].text
                return None

            # Form 4: <lhs> ~ '<regex>' (must reject placeholder AND accept at least one valid numeric ID)
            if t.kind == "SYM" and t.text == "~" and k > 0 and k + 1 < n:
                lhs = _unwrap_expr_casts(c[:k])
                rhs = _unwrap_expr_casts(c[k + 1 :])
                if (
                    len(lhs) == 1
                    and len(rhs) == 1
                    and lhs[0].kind == "STR"
                    and rhs[0].kind == "STR"
                    and PLACEHOLDER_LITERAL_RE.match(lhs[0].text)
                ):
                    ph = lhs[0].text
                    try:
                        if not re.search(rhs[0].text, ph) and any(
                            re.search(rhs[0].text, sample) for sample in PG_LIKE_GUARD_SAMPLE_VALID_IDS
                        ):
                            return ph
                    except re.error:
                        return None
                return None
    return None


def _extract_guarded_placeholders(cond_tokens: Sequence[Token]) -> set[str]:
    """Return placeholder literals ('__X__') fail-closed guarded across EVERY top-level OR branch."""
    if not cond_tokens:
        return set()
    toks = _strip_outer_parens(cond_tokens)
    or_branches = _split_top_level_keyword(toks, {"OR"})
    branch_sets: list[set[str]] = []

    for br in or_branches:
        guarded: set[str] = set()
        conjuncts = _split_top_level_keyword(_strip_outer_parens(br), {"AND"})
        for cj in conjuncts:
            c = _strip_outer_parens(cj)
            if not c:
                continue
            # If conjunct still contains top-level OR/AND after stripping parens, recurse
            if len(_split_top_level_keyword(c, {"OR"})) > 1 or len(_split_top_level_keyword(c, {"AND"})) > 1:
                guarded |= _extract_guarded_placeholders(c)
                continue
            ph = _extract_placeholder_guard_from_atom(c)
            if ph is not None:
                guarded.add(ph)
        branch_sets.append(guarded)

    if not branch_sets:
        return set()
    res = set(branch_sets[0])
    for s in branch_sets[1:]:
        res &= s
    return res


def _strip_projection_alias(item_toks: Sequence[Token]) -> tuple[list[Token], str | None]:
    """Separate projection expression from optional trailing alias; return (expr_toks, col_name)."""
    toks = list(item_toks)
    if not toks:
        return [], None
    # Check explicit depth-0 AS <alias>
    pdepth = 0
    cdepth = 0
    as_pos = None
    for idx, t in enumerate(toks):
        if t.kind == "SYM" and t.text == "(":
            pdepth += 1
        elif t.kind == "SYM" and t.text == ")":
            pdepth = max(0, pdepth - 1)
        elif pdepth == 0 and t.kind == "WORD" and t.upper == "CASE":
            cdepth += 1
        elif pdepth == 0 and t.kind == "WORD" and t.upper == "END":
            cdepth = max(0, cdepth - 1)
        elif pdepth == 0 and cdepth == 0 and t.kind == "WORD" and t.upper == "AS":
            as_pos = idx
    if as_pos is not None and as_pos == len(toks) - 2 and toks[-1].is_ident:
        return toks[:as_pos], _norm_ident(toks[-1])

    # Check bare trailing alias (e.g. `'abc' caidanid` or `CASE ... END new_id`)
    if (
        len(toks) >= 2
        and toks[-1].is_ident
        and toks[-1].upper not in NON_ALIAS_TRAILING_WORDS
    ):
        prev = toks[-2]
        is_prev_op = prev.kind == "SYM" and prev.text not in (")", "]")
        is_prev_kw = prev.kind == "WORD" and prev.upper in NON_ALIAS_PREV_WORDS
        if not is_prev_op and not is_prev_kw:
            return toks[:-1], _norm_ident(toks[-1])

    # No explicit alias: infer column name if simple ident or alias.col
    unwrapped = _unwrap_expr_casts(toks)
    parts, next_j, _ = _read_qualified_name(unwrapped, 0)
    if parts and next_j == len(unwrapped):
        return toks, parts[-1]
    return toks, None


def _parse_values_tuples(tokens: Sequence[Token]) -> list[list[list[Token]]]:
    rows: list[list[list[Token]]] = []
    i = 0
    n = len(tokens)
    while i < n:
        if tokens[i].kind == "SYM" and tokens[i].text == "(":
            inner, i = _extract_paren_group(tokens, i)
            rows.append(_split_top_level_commas(inner))
            if i < n and tokens[i].kind == "SYM" and tokens[i].text == ",":
                i += 1
                continue
            break
        break
    return rows


def _iter_query_branches(body_toks: Sequence[Token]) -> list[list[Token]]:
    """Unwrap outer parens and flatten top-level UNION/INTERSECT/EXCEPT branches recursively."""
    clean = _strip_outer_parens(body_toks)
    if not clean:
        return []
    parts = _split_top_level_keyword(clean, {"UNION", "INTERSECT", "EXCEPT"})
    if len(parts) > 1:
        out: list[list[Token]] = []
        for p in parts:
            out.extend(_iter_query_branches(p))
        return out
    return [clean]


# DerivedTableMap: alias -> col_name -> list of (expr_tokens, nested_derived_map, nested_guarded)
DerivedSource = tuple[list[Token], dict[str, dict[str, list[object]]], set[str]]
DerivedTableMap = dict[str, dict[str, list[DerivedSource]]]


def _extract_select_parts(
    select_toks: Sequence[Token],
) -> tuple[list[tuple[list[Token], str | None]], DerivedTableMap, set[str]]:
    """Parse a single SELECT branch into (projections, derived_tables, guarded_placeholders)."""
    toks = _strip_outer_parens(select_toks)
    if not toks or toks[0].upper != "SELECT":
        return [], {}, set()

    i = 1
    n = len(toks)
    if i < n and toks[i].upper == "ALL":
        i += 1
    elif i < n and toks[i].upper == "DISTINCT":
        i += 1
        if i < n and toks[i].upper == "ON" and i + 1 < n and toks[i + 1].text == "(":
            _, i = _extract_paren_group(toks, i + 1)

    pdepth = 0
    cdepth = 0
    from_pos = None
    where_pos = None
    proj_end = n
    from_end = n
    where_end = n

    for k in range(i, n):
        t = toks[k]
        if t.kind == "SYM" and t.text == "(":
            pdepth += 1
        elif t.kind == "SYM" and t.text == ")":
            pdepth = max(0, pdepth - 1)
        elif pdepth == 0 and t.kind == "WORD" and t.upper == "CASE":
            cdepth += 1
        elif pdepth == 0 and t.kind == "WORD" and t.upper == "END":
            cdepth = max(0, cdepth - 1)
        elif pdepth == 0 and cdepth == 0 and t.kind == "WORD":
            u = t.upper
            if from_pos is None and where_pos is None and u == "FROM":
                proj_end = k
                from_pos = k
            elif where_pos is None and u == "WHERE":
                if from_pos is None:
                    proj_end = k
                else:
                    from_end = k
                where_pos = k
            elif u in ("GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT", "OFFSET", "FETCH", "FOR", "ON", "RETURNING"):
                if where_pos is not None:
                    where_end = k
                elif from_pos is not None:
                    from_end = k
                else:
                    proj_end = k
                break

    proj_items = _split_top_level_commas(toks[i:proj_end])
    projections = [_strip_projection_alias(item) for item in proj_items if item]
    from_toks = toks[from_pos + 1 : from_end] if from_pos is not None else []
    where_toks = toks[where_pos + 1 : where_end] if where_pos is not None else []
    derived_map = _extract_derived_tables(from_toks)
    guarded = _extract_guarded_placeholders(where_toks)
    return projections, derived_map, guarded


def _extract_derived_tables(from_toks: Sequence[Token]) -> DerivedTableMap:
    """Extract derived tables FROM (VALUES ...) AS alias(cols) and FROM (SELECT ...) AS alias."""
    derived: DerivedTableMap = {}
    if not from_toks:
        return derived

    i = 0
    n = len(from_toks)
    expect_table = True
    pdepth = 0

    while i < n:
        tok = from_toks[i]
        if pdepth > 0:
            if tok.kind == "SYM" and tok.text == "(":
                pdepth += 1
            elif tok.kind == "SYM" and tok.text == ")":
                pdepth -= 1
            i += 1
            continue

        if tok.kind == "WORD" and tok.upper == "JOIN":
            expect_table = True
            i += 1
            continue
        if tok.kind == "SYM" and tok.text == ",":
            expect_table = True
            i += 1
            continue
        if tok.kind == "WORD" and tok.upper in ("ON", "USING"):
            expect_table = False
            i += 1
            continue

        if not expect_table:
            if tok.kind == "SYM" and tok.text == "(":
                pdepth += 1
            i += 1
            continue

        # Expecting a table reference
        if tok.kind == "WORD" and tok.upper in (JOIN_MODIFIERS | {"LATERAL", "ONLY"}):
            i += 1
            continue

        if tok.kind == "SYM" and tok.text == "(":
            inner, j = _extract_paren_group(from_toks, i)
            # Read optional AS + table alias + optional (col1, col2, ...)
            alias = ""
            col_aliases: list[str] = []
            k = j
            if k < n and from_toks[k].kind == "WORD" and from_toks[k].upper == "AS":
                k += 1
            if (
                k < n
                and from_toks[k].is_ident
                and from_toks[k].upper
                not in (
                    JOIN_MODIFIERS
                    | {"JOIN", "ON", "USING", "WHERE", "GROUP", "HAVING", "ORDER", "LIMIT"}
                )
            ):
                alias = _norm_ident(from_toks[k])
                k += 1
                if k < n and from_toks[k].kind == "SYM" and from_toks[k].text == "(":
                    c_inner, k = _extract_paren_group(from_toks, k)
                    col_aliases = [
                        _norm_ident(c[0]) for c in _split_top_level_commas(c_inner) if c and c[0].is_ident
                    ]

            inner_clean = _strip_outer_parens(inner)
            if alias and inner_clean:
                col_map: dict[str, list[DerivedSource]] = {}
                for br in _iter_query_branches(inner_clean):
                    if br and br[0].kind == "WORD" and br[0].upper == "VALUES":
                        rows = _parse_values_tuples(br[1:])
                        for row in rows:
                            for c_idx, cell_expr in enumerate(row):
                                cname = col_aliases[c_idx] if c_idx < len(col_aliases) else f"column{c_idx + 1}"
                                col_map.setdefault(cname, []).append((cell_expr, {}, set()))
                    elif br and br[0].kind == "WORD" and br[0].upper == "SELECT":
                        projs, sub_derived, sub_guarded = _extract_select_parts(br)
                        for c_idx, (p_expr, p_name) in enumerate(projs):
                            cname = col_aliases[c_idx] if c_idx < len(col_aliases) else p_name
                            if cname:
                                col_map.setdefault(cname, []).append((p_expr, sub_derived, sub_guarded))
                if col_map:
                    derived[alias] = col_map
            i = k
            expect_table = False
            continue

        # Regular table name: advance past qualified name and optional alias
        parts, next_j, _ = _read_qualified_name(from_toks, i)
        if parts:
            i = next_j
            if i < n and from_toks[i].kind == "SYM" and from_toks[i].text == "(":
                _, i = _extract_paren_group(from_toks, i)
            if i < n and from_toks[i].kind == "WORD" and from_toks[i].upper == "AS":
                i += 1
            if (
                i < n
                and from_toks[i].is_ident
                and from_toks[i].upper
                not in (
                    JOIN_MODIFIERS
                    | {"JOIN", "ON", "USING", "WHERE", "GROUP", "HAVING", "ORDER", "LIMIT"}
                )
            ):
                i += 1
            expect_table = False
            continue

        i += 1

    return derived


def _find_forbidden_id_func(tokens: Sequence[Token]) -> tuple[str, int] | None:
    """Scan expression tokens for forbidden hash/UUID functions, ignoring CASE WHEN conditions and subquery WHERE."""
    i = 0
    n = len(tokens)
    while i < n:
        t = tokens[i]
        # Skip scalar subquery WHERE/FROM clauses; inspect only its SELECT projection list
        if t.kind == "SYM" and t.text == "(":
            inner, after_p = _extract_paren_group(tokens, i)
            ic = _strip_outer_parens(inner)
            if ic and ic[0].kind == "WORD" and ic[0].upper == "SELECT":
                for br in _split_top_level_keyword(ic, {"UNION", "INTERSECT", "EXCEPT"}):
                    projs, _, _ = _extract_select_parts(br)
                    for p_expr, _ in projs:
                        hit = _find_forbidden_id_func(p_expr)
                        if hit is not None:
                            return hit
                i = after_p
                continue
            hit = _find_forbidden_id_func(inner)
            if hit is not None:
                return hit
            i = after_p
            continue

        # Skip CASE WHEN <cond> (only scan THEN/ELSE results)
        if t.kind == "WORD" and t.upper == "CASE":
            # Find matching END
            cdepth = 1
            pdepth = 0
            end_j = n
            for j in range(i + 1, n):
                if tokens[j].kind == "SYM" and tokens[j].text == "(":
                    pdepth += 1
                elif tokens[j].kind == "SYM" and tokens[j].text == ")":
                    pdepth = max(0, pdepth - 1)
                elif pdepth == 0 and tokens[j].kind == "WORD" and tokens[j].upper == "CASE":
                    cdepth += 1
                elif pdepth == 0 and tokens[j].kind == "WORD" and tokens[j].upper == "END":
                    cdepth -= 1
                    if cdepth == 0:
                        end_j = j
                        break
            when_thens, else_toks = _parse_case_branches(tokens[i : end_j + 1])
            for _, then_toks in when_thens:
                hit = _find_forbidden_id_func(then_toks)
                if hit is not None:
                    return hit
            if else_toks:
                hit = _find_forbidden_id_func(else_toks)
                if hit is not None:
                    return hit
            i = end_j + 1
            continue

        if t.is_ident:
            parts, next_j, fn_line = _read_qualified_name(tokens, i)
            if parts and next_j < n and tokens[next_j].kind == "SYM" and tokens[next_j].text == "(":
                if parts[-1].upper() in FORBIDDEN_ID_FUNCS:
                    return ".".join(parts), fn_line
                i = next_j
                continue
        i += 1
    return None


def _parse_case_branches(
    case_toks: Sequence[Token],
) -> tuple[list[tuple[list[Token], list[Token]]], list[Token] | None]:
    """Parse CASE [expr] WHEN cond THEN res ... [ELSE res] END at its own top level."""
    if len(case_toks) < 3 or case_toks[0].upper != "CASE" or case_toks[-1].upper != "END":
        return [], None
    body = case_toks[1:-1]
    when_thens: list[tuple[list[Token], list[Token]]] = []
    else_toks: list[Token] | None = None

    pdepth = 0
    cdepth = 0
    mode = "HEAD"  # HEAD | WHEN | THEN | ELSE
    cur_when: list[Token] = []
    cur_then: list[Token] = []
    cur_else: list[Token] = []

    for tok in body:
        if tok.kind == "SYM" and tok.text == "(":
            pdepth += 1
        elif tok.kind == "SYM" and tok.text == ")":
            pdepth = max(0, pdepth - 1)
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "CASE":
            cdepth += 1
        elif pdepth == 0 and tok.kind == "WORD" and tok.upper == "END":
            cdepth = max(0, cdepth - 1)
        elif pdepth == 0 and cdepth == 0 and tok.kind == "WORD":
            if tok.upper == "WHEN":
                if mode == "THEN":
                    when_thens.append((cur_when, cur_then))
                cur_when = []
                cur_then = []
                mode = "WHEN"
                continue
            if tok.upper == "THEN" and mode == "WHEN":
                mode = "THEN"
                continue
            if tok.upper == "ELSE":
                if mode == "THEN":
                    when_thens.append((cur_when, cur_then))
                cur_else = []
                mode = "ELSE"
                continue

        if mode == "WHEN":
            cur_when.append(tok)
        elif mode == "THEN":
            cur_then.append(tok)
        elif mode == "ELSE":
            cur_else.append(tok)

    if mode == "THEN":
        when_thens.append((cur_when, cur_then))
    elif mode == "ELSE":
        else_toks = cur_else

    return when_thens, else_toks


def _analyze_id_literal(
    val: str,
    line: int,
    *,
    allow_dash_root: bool,
    is_concat_part: bool,
    guarded_placeholders: set[str],
    col_desc: str,
    label: str,
) -> tuple[list[str], int | None, int | None]:
    if not is_concat_part and allow_dash_root and val == "-":
        return [], 1, 1
    if PLACEHOLDER_LITERAL_RE.match(val):
        if val in guarded_placeholders:
            return [], 0, None
        return (
            [
                f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 使用了未加 fail-closed 守卫的占位符 '{val}'（须在 CASE WHEN 或 WHERE 顶层 AND 条件中使用 NOT LIKE '!_!_%' ESCAPE '!' 守卫，防未替换时写入非法非数字 ID）"
            ],
            None,
            None,
        )
    if val == "":
        if is_concat_part:
            return [], 0, 0
        return (
            [
                f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 禁止写入空字符串 ''，必须为 ≤{NUMERIC_ID_MAX_LEN} 位纯数字"
            ],
            0,
            0,
        )
    if UUID_LITERAL_RE.match(val):
        return (
            [
                f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 禁止写入 UUID 字面量 '{val}'，必须为 ≤{NUMERIC_ID_MAX_LEN} 位纯数字"
            ],
            len(val),
            len(val),
        )
    if MD5_HEX32_RE.match(val) and not (PURE_DIGITS_RE.match(val) and len(val) <= NUMERIC_ID_MAX_LEN):
        return (
            [
                f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 禁止写入 32 位 MD5/十六进制哈希字面量 '{val}'，必须为 ≤{NUMERIC_ID_MAX_LEN} 位纯数字"
            ],
            len(val),
            len(val),
        )
    if not PURE_DIGITS_RE.match(val):
        return (
            [
                f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 禁止写入含非数字字符的 ID '{val}'，必须为 ≤{NUMERIC_ID_MAX_LEN} 位纯数字"
            ],
            len(val),
            len(val),
        )
    if len(val) > NUMERIC_ID_MAX_LEN:
        return (
            [
                f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 纯数字 ID '{val}' 长度为 {len(val)} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
            ],
            len(val),
            len(val),
        )
    return [], len(val), len(val)


def _analyze_id_expr(
    expr_toks: Sequence[Token],
    *,
    allow_dash_root: bool,
    is_concat_part: bool,
    guarded_placeholders: set[str],
    derived_map: DerivedTableMap,
    visiting: frozenset[tuple[str, str]],
    col_desc: str,
    label: str,
) -> tuple[list[str], int | None, int | None]:
    """Validate an ID value expression under Rule 7.1; returns (errors, min_len, max_len)."""
    if not expr_toks:
        return [], None, None

    toks = _strip_outer_parens(expr_toks)
    if not toks:
        return [], None, None
    line = toks[0].line

    # First handle top-level || concatenation BEFORE stripping trailing ::type (PG precedence: :: binds tighter than ||)
    concat_parts = _split_top_level_op(toks, "||")
    if len(concat_parts) > 1:
        errs: list[str] = []
        total_min = 0
        total_max: int | None = 0
        reachable_max = 0
        has_known_max = False
        for part in concat_parts:
            p_errs, p_min, p_max = _analyze_id_expr(
                part,
                allow_dash_root=False,
                is_concat_part=True,
                guarded_placeholders=guarded_placeholders,
                derived_map=derived_map,
                visiting=visiting,
                col_desc=col_desc,
                label=label,
            )
            errs.extend(p_errs)
            total_min += p_min if p_min is not None else 0
            if p_max is not None:
                has_known_max = True
                reachable_max += p_max
            else:
                reachable_max += p_min if p_min is not None else 0
            if total_max is not None:
                total_max = (total_max + p_max) if p_max is not None else None
        if not errs:
            if total_min > NUMERIC_ID_MAX_LEN:
                errs.append(
                    f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 拼接生成的 ID 长度至少为 {total_min} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                )
            elif total_max is not None and total_max > NUMERIC_ID_MAX_LEN:
                errs.append(
                    f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 拼接生成的 ID 最长可达 {total_max} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                )
            elif has_known_max and reachable_max > NUMERIC_ID_MAX_LEN:
                errs.append(
                    f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 拼接生成的 ID 分支长度可达 {reachable_max} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                )
        return errs, total_min, total_max

    # Now unwrap parens / CAST(...) / trailing ::type safely
    toks = _unwrap_expr_casts(toks)
    if not toks:
        return [], None, None
    # Re-check || after unwrapping e.g. ('820' || lpad(...))::varchar(20)
    if len(_split_top_level_op(toks, "||")) > 1:
        return _analyze_id_expr(
            toks,
            allow_dash_root=allow_dash_root,
            is_concat_part=is_concat_part,
            guarded_placeholders=guarded_placeholders,
            derived_map=derived_map,
            visiting=visiting,
            col_desc=col_desc,
            label=label,
        )
    line = toks[0].line

    # Wildcard (SELECT * or SELECT t.*) -> opaque
    if toks[-1].kind == "SYM" and toks[-1].text == "*":
        return [], 0, None

    # Single NULL literal
    if len(toks) == 1 and toks[0].kind == "WORD" and toks[0].upper == "NULL":
        return [], 0, 0

    # Single string literal
    if len(toks) == 1 and toks[0].kind == "STR":
        return _analyze_id_literal(
            toks[0].text,
            line,
            allow_dash_root=allow_dash_root,
            is_concat_part=is_concat_part,
            guarded_placeholders=guarded_placeholders,
            col_desc=col_desc,
            label=label,
        )

    # Single numeric literal
    if len(toks) == 1 and toks[0].kind == "NUM":
        val = toks[0].text
        if "." in val or not PURE_DIGITS_RE.match(val):
            return (
                [
                    f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 禁止写入非纯整数 ID '{val}'，必须为 ≤{NUMERIC_ID_MAX_LEN} 位纯数字"
                ],
                None,
                None,
            )
        if len(val) > NUMERIC_ID_MAX_LEN:
            return (
                [
                    f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 纯数字 ID {val} 长度为 {len(val)} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                ],
                len(val),
                len(val),
            )
        return [], len(val), len(val)

    # Negative number literal
    if len(toks) == 2 and toks[0].kind == "SYM" and toks[0].text == "-" and toks[1].kind == "NUM":
        return (
            [
                f"[{label}] [规则 7.1] 第 {line} 行 {col_desc} 禁止写入负数 ID '-{toks[1].text}'，必须为 ≤{NUMERIC_ID_MAX_LEN} 位纯数字"
            ],
            None,
            None,
        )

    # CASE ... END
    if toks[0].kind == "WORD" and toks[0].upper == "CASE" and toks[-1].kind == "WORD" and toks[-1].upper == "END":
        when_thens, else_toks = _parse_case_branches(toks)
        errs = []
        mins: list[int] = []
        maxs: list[int] = []
        all_have_max = True
        for w_cond, t_expr in when_thens:
            branch_guarded = guarded_placeholders | _extract_guarded_placeholders(w_cond)
            b_errs, b_min, b_max = _analyze_id_expr(
                t_expr,
                allow_dash_root=allow_dash_root,
                is_concat_part=is_concat_part,
                guarded_placeholders=branch_guarded,
                derived_map=derived_map,
                visiting=visiting,
                col_desc=col_desc,
                label=label,
            )
            errs.extend(b_errs)
            if b_min is not None:
                mins.append(b_min)
            if b_max is not None:
                maxs.append(b_max)
            else:
                all_have_max = False
        if else_toks is not None:
            e_errs, e_min, e_max = _analyze_id_expr(
                else_toks,
                allow_dash_root=allow_dash_root,
                is_concat_part=is_concat_part,
                guarded_placeholders=guarded_placeholders,
                derived_map=derived_map,
                visiting=visiting,
                col_desc=col_desc,
                label=label,
            )
            errs.extend(e_errs)
            if e_min is not None:
                mins.append(e_min)
            if e_max is not None:
                maxs.append(e_max)
            else:
                all_have_max = False
        else:
            # Implicit ELSE NULL -> min length can be 0
            mins.append(0)
        return errs, (min(mins) if mins else None), (max(maxs) if maxs else None)

    # Scalar subquery: (SELECT expr FROM ...)
    if toks[0].kind == "WORD" and toks[0].upper == "SELECT":
        errs = []
        mins = []
        maxs = []
        for br in _iter_query_branches(toks):
            if br and br[0].kind == "WORD" and br[0].upper == "SELECT":
                projs, sub_derived, sub_guarded = _extract_select_parts(br)
                if len(projs) == 1:
                    merged_derived = {**derived_map, **sub_derived}
                    b_errs, b_min, b_max = _analyze_id_expr(
                        projs[0][0],
                        allow_dash_root=allow_dash_root,
                        is_concat_part=is_concat_part,
                        guarded_placeholders=guarded_placeholders | sub_guarded,
                        derived_map=merged_derived,
                        visiting=visiting,
                        col_desc=col_desc,
                        label=label,
                    )
                    errs.extend(b_errs)
                    if b_min is not None:
                        mins.append(b_min)
                    if b_max is not None:
                        maxs.append(b_max)
        return errs, (min(mins) if mins else None), (max(maxs) if maxs else None)

    # Function call covering the full expression: [schema.]fn(args...)
    fn_parts, fn_next, fn_line = _read_qualified_name(toks, 0)
    if fn_parts and fn_next < len(toks) and toks[fn_next].kind == "SYM" and toks[fn_next].text == "(":
        arg_inner, after_call = _extract_paren_group(toks, fn_next)
        if after_call == len(toks):
            fn = fn_parts[-1].upper()
            fn_display = ".".join(fn_parts)
            args = [a for a in _split_top_level_commas(arg_inner) if a]

            if fn in FORBIDDEN_ID_FUNCS:
                return (
                    [
                        f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 禁止使用 {fn_display}(...) 生成 ID（哈希/UUID/十六进制串不符合 ≤{NUMERIC_ID_MAX_LEN} 位纯数字规范）"
                    ],
                    None,
                    None,
                )

            if fn == "COALESCE":
                errs = []
                mins = []
                maxs = []
                all_have_max = True
                for arg in args:
                    a_errs, a_min, a_max = _analyze_id_expr(
                        arg,
                        allow_dash_root=allow_dash_root,
                        is_concat_part=is_concat_part,
                        guarded_placeholders=guarded_placeholders,
                        derived_map=derived_map,
                        visiting=visiting,
                        col_desc=col_desc,
                        label=label,
                    )
                    errs.extend(a_errs)
                    if a_min is not None:
                        mins.append(a_min)
                    if a_max is not None:
                        maxs.append(a_max)
                    else:
                        all_have_max = False
                return errs, (min(mins) if mins else None), (max(maxs) if maxs else None)

            if fn == "NULLIF" and args:
                return _analyze_id_expr(
                    args[0],
                    allow_dash_root=allow_dash_root,
                    is_concat_part=is_concat_part,
                    guarded_placeholders=guarded_placeholders,
                    derived_map=derived_map,
                    visiting=visiting,
                    col_desc=col_desc,
                    label=label,
                )

            if fn in ("LPAD", "RPAD"):
                errs = []
                if len(args) < 3:
                    errs.append(
                        f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 {fn_display}(...) 缺少第 3 个纯数字填充字符参数（PostgreSQL 默认补空格，违反纯数字规范），请显式传入 '0'"
                    )
                    if args:
                        hit = _find_forbidden_id_func(args[0])
                        if hit is not None:
                            errs.append(
                                f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止在 {fn_display}(...) 内使用 {hit[0]}(...) 生成 ID"
                            )
                    return errs, None, None
                # Validate source arg[0] (must not contain forbidden funcs or non-digit literals)
                src_errs, _, _ = _analyze_id_expr(
                    args[0],
                    allow_dash_root=False,
                    is_concat_part=True,
                    guarded_placeholders=guarded_placeholders,
                    derived_map=derived_map,
                    visiting=visiting,
                    col_desc=col_desc,
                    label=label,
                )
                errs.extend(src_errs)
                # Validate target length arg[1]
                len_toks = _unwrap_expr_casts(args[1])
                pad_len: int | None = None
                if len(len_toks) == 1 and len_toks[0].kind == "NUM" and PURE_DIGITS_RE.match(len_toks[0].text):
                    pad_len = int(len_toks[0].text)
                    if pad_len <= 0:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 {fn_display}(...) 目标长度必须大于 0"
                        )
                    elif pad_len > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 {fn_display}(..., {pad_len}, ...) 长度超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                # Validate pad fill string arg[2] (must be pure ASCII digits, e.g. '0')
                fill_toks = _unwrap_expr_casts(args[2])
                if len(fill_toks) == 1 and fill_toks[0].kind == "STR":
                    fill_str = fill_toks[0].text
                    if not fill_str or not PURE_DIGITS_RE.match(fill_str):
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fill_toks[0].line} 行 {col_desc} 中 {fn_display}(...) 填充字符 '{fill_str}' 非纯数字，必须使用如 '0'"
                        )
                else:
                    hit = _find_forbidden_id_func(args[2])
                    if hit is not None:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止在 {fn_display}(...) 中使用 {hit[0]}(...)"
                        )
                return errs, pad_len, pad_len

            if fn == "CONCAT":
                errs = []
                total_min = 0
                total_max = 0
                reachable_max = 0
                has_known_max = False
                for arg in args:
                    a_errs, a_min, a_max = _analyze_id_expr(
                        arg,
                        allow_dash_root=False,
                        is_concat_part=True,
                        guarded_placeholders=guarded_placeholders,
                        derived_map=derived_map,
                        visiting=visiting,
                        col_desc=col_desc,
                        label=label,
                    )
                    errs.extend(a_errs)
                    total_min += a_min if a_min is not None else 0
                    if a_max is not None:
                        has_known_max = True
                        reachable_max += a_max
                    else:
                        reachable_max += a_min if a_min is not None else 0
                    if total_max is not None:
                        total_max = (total_max + a_max) if a_max is not None else None
                if not errs:
                    if total_min > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 CONCAT(...) 生成的 ID 长度至少为 {total_min} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                    elif total_max is not None and total_max > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 CONCAT(...) 生成的 ID 最长可达 {total_max} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                    elif has_known_max and reachable_max > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 CONCAT(...) 生成的 ID 分支长度可达 {reachable_max} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                return errs, total_min, total_max

            if fn == "CONCAT_WS" and args:
                errs = []
                sep_toks = _unwrap_expr_casts(args[0])
                sep_len = 0
                if len(sep_toks) == 1 and sep_toks[0].kind == "STR":
                    sep = sep_toks[0].text
                    if sep and not PURE_DIGITS_RE.match(sep):
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {sep_toks[0].line} 行 {col_desc} 中 CONCAT_WS 分隔符 '{sep}' 包含非数字字符"
                        )
                    sep_len = len(sep)
                val_args = args[1:]
                total_min = max(0, len(val_args) - 1) * sep_len
                total_max = total_min
                reachable_max = total_min
                has_known_max = False
                for arg in val_args:
                    a_errs, a_min, a_max = _analyze_id_expr(
                        arg,
                        allow_dash_root=False,
                        is_concat_part=True,
                        guarded_placeholders=guarded_placeholders,
                        derived_map=derived_map,
                        visiting=visiting,
                        col_desc=col_desc,
                        label=label,
                    )
                    errs.extend(a_errs)
                    total_min += a_min if a_min is not None else 0
                    if a_max is not None:
                        has_known_max = True
                        reachable_max += a_max
                    else:
                        reachable_max += a_min if a_min is not None else 0
                    if total_max is not None:
                        total_max = (total_max + a_max) if a_max is not None else None
                if not errs:
                    if total_min > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 CONCAT_WS(...) 生成的 ID 长度至少为 {total_min} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                    elif total_max is not None and total_max > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 CONCAT_WS(...) 生成的 ID 最长可达 {total_max} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                    elif has_known_max and reachable_max > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fn_line} 行 {col_desc} 中 CONCAT_WS(...) 生成的 ID 分支长度可达 {reachable_max} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                return errs, total_min, total_max

            if fn in ("SUBSTR", "SUBSTRING", "LEFT", "RIGHT"):
                hit = _find_forbidden_id_func(arg_inner)
                if hit is not None:
                    return (
                        [
                            f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止通过对 {hit[0]}(...) 截断生成 ID（结果仍含非数字字符，必须为 ≤{NUMERIC_ID_MAX_LEN} 位纯数字）"
                        ],
                        None,
                        None,
                    )
                # Standard PG SUBSTRING(expr FROM start [FOR len]) / SUBSTRING(expr FROM pattern)
                if fn == "SUBSTRING" and len(args) == 1:
                    pdepth = 0
                    cdepth = 0
                    from_pos = None
                    for_pos = None
                    for k_sub, t_sub in enumerate(arg_inner):
                        if t_sub.kind == "SYM" and t_sub.text == "(":
                            pdepth += 1
                        elif t_sub.kind == "SYM" and t_sub.text == ")":
                            pdepth = max(0, pdepth - 1)
                        elif pdepth == 0 and t_sub.kind == "WORD" and t_sub.upper == "CASE":
                            cdepth += 1
                        elif pdepth == 0 and t_sub.kind == "WORD" and t_sub.upper == "END":
                            cdepth = max(0, cdepth - 1)
                        elif pdepth == 0 and cdepth == 0 and t_sub.kind == "WORD":
                            if from_pos is None and t_sub.upper == "FROM":
                                from_pos = k_sub
                            elif from_pos is not None and for_pos is None and t_sub.upper == "FOR":
                                for_pos = k_sub
                    if from_pos is not None and from_pos > 0:
                        sub_src = arg_inner[:from_pos]
                        sub_from = arg_inner[from_pos + 1 : (for_pos if for_pos is not None else len(arg_inner))]
                        sub_for = arg_inner[for_pos + 1 :] if for_pos is not None else None
                        src_toks = _unwrap_expr_casts(sub_src)
                        if (
                            len(src_toks) == 1
                            and src_toks[0].kind == "STR"
                            and not PLACEHOLDER_LITERAL_RE.match(src_toks[0].text)
                        ):
                            raw_s = src_toks[0].text
                            ft = _unwrap_expr_casts(sub_from)
                            sliced: str | None = None
                            if len(ft) == 1 and ft[0].kind == "NUM" and PURE_DIGITS_RE.match(ft[0].text):
                                start_idx = max(0, int(ft[0].text) - 1)
                                if sub_for is not None:
                                    lt = _unwrap_expr_casts(sub_for)
                                    if len(lt) == 1 and lt[0].kind == "NUM" and PURE_DIGITS_RE.match(lt[0].text):
                                        sliced = raw_s[start_idx : start_idx + int(lt[0].text)]
                                else:
                                    sliced = raw_s[start_idx:]
                            elif len(ft) == 1 and ft[0].kind == "STR" and sub_for is None:
                                try:
                                    m_re = re.search(ft[0].text, raw_s)
                                    if m_re is not None:
                                        sliced = m_re.group(1) if m_re.lastindex else m_re.group(0)
                                except re.error:
                                    sliced = None
                            if sliced is not None:
                                return _analyze_id_literal(
                                    sliced,
                                    fn_line,
                                    allow_dash_root=allow_dash_root,
                                    is_concat_part=is_concat_part,
                                    guarded_placeholders=guarded_placeholders,
                                    col_desc=col_desc,
                                    label=label,
                                )
                        src_errs, _, _ = _analyze_id_expr(
                            sub_src,
                            allow_dash_root=False,
                            is_concat_part=True,
                            guarded_placeholders=guarded_placeholders,
                            derived_map=derived_map,
                            visiting=visiting,
                            col_desc=col_desc,
                            label=label,
                        )
                        return src_errs, 0, None

                if args:
                    src_toks = _unwrap_expr_casts(args[0])
                    if len(src_toks) == 1 and src_toks[0].kind == "STR" and not PLACEHOLDER_LITERAL_RE.match(src_toks[0].text):
                        raw_s = src_toks[0].text
                        sliced = None
                        if fn == "LEFT" and len(args) == 2:
                            lt = _unwrap_expr_casts(args[1])
                            if len(lt) == 1 and lt[0].kind == "NUM" and PURE_DIGITS_RE.match(lt[0].text):
                                sliced = raw_s[: int(lt[0].text)]
                        elif fn == "RIGHT" and len(args) == 2:
                            lt = _unwrap_expr_casts(args[1])
                            if len(lt) == 1 and lt[0].kind == "NUM" and PURE_DIGITS_RE.match(lt[0].text):
                                n_r = int(lt[0].text)
                                sliced = raw_s[-n_r:] if n_r > 0 else ""
                        elif fn in ("SUBSTR", "SUBSTRING") and len(args) in (2, 3):
                            st = _unwrap_expr_casts(args[1])
                            if len(st) == 1 and st[0].kind == "NUM" and PURE_DIGITS_RE.match(st[0].text):
                                start_idx = max(0, int(st[0].text) - 1)
                                if len(args) == 3:
                                    lt = _unwrap_expr_casts(args[2])
                                    if len(lt) == 1 and lt[0].kind == "NUM" and PURE_DIGITS_RE.match(lt[0].text):
                                        sliced = raw_s[start_idx : start_idx + int(lt[0].text)]
                                else:
                                    sliced = raw_s[start_idx:]
                        if sliced is not None:
                            return _analyze_id_literal(
                                sliced,
                                fn_line,
                                allow_dash_root=allow_dash_root,
                                is_concat_part=is_concat_part,
                                guarded_placeholders=guarded_placeholders,
                                col_desc=col_desc,
                                label=label,
                            )
                    # Otherwise check source expression for non-digit/forbidden parts (skip >20 on source if bounded by slice)
                    src_errs, _, _ = _analyze_id_expr(
                        args[0],
                        allow_dash_root=False,
                        is_concat_part=True,
                        guarded_placeholders=guarded_placeholders,
                        derived_map=derived_map,
                        visiting=visiting,
                        col_desc=col_desc,
                        label=label,
                    )
                    return src_errs, 0, None
                return [], 0, None

            if fn in ("TRIM", "BTRIM", "LTRIM", "RTRIM", "UPPER", "LOWER"):
                hit = _find_forbidden_id_func(arg_inner)
                if hit is not None:
                    return (
                        [
                            f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止使用 {hit[0]}(...) 生成 ID"
                        ],
                        None,
                        None,
                    )
                # Standard PG TRIM([LEADING | TRAILING | BOTH] [chars] FROM expr)
                if fn == "TRIM" and len(args) == 1:
                    pdepth = 0
                    cdepth = 0
                    from_pos = None
                    for k_tr, t_tr in enumerate(arg_inner):
                        if t_tr.kind == "SYM" and t_tr.text == "(":
                            pdepth += 1
                        elif t_tr.kind == "SYM" and t_tr.text == ")":
                            pdepth = max(0, pdepth - 1)
                        elif pdepth == 0 and t_tr.kind == "WORD" and t_tr.upper == "CASE":
                            cdepth += 1
                        elif pdepth == 0 and t_tr.kind == "WORD" and t_tr.upper == "END":
                            cdepth = max(0, cdepth - 1)
                        elif pdepth == 0 and cdepth == 0 and t_tr.kind == "WORD" and t_tr.upper == "FROM":
                            from_pos = k_tr
                            break
                    if from_pos is not None:
                        prefix_tr = arg_inner[:from_pos]
                        src_tr = arg_inner[from_pos + 1 :]
                        trim_mode = "BOTH"
                        idx_p = 0
                        if prefix_tr and prefix_tr[0].kind == "WORD" and prefix_tr[0].upper in ("LEADING", "TRAILING", "BOTH"):
                            trim_mode = prefix_tr[0].upper
                            idx_p = 1
                        chars_toks = _unwrap_expr_casts(prefix_tr[idx_p:])
                        trim_chars = " "
                        chars_known = True
                        if chars_toks:
                            if len(chars_toks) == 1 and chars_toks[0].kind == "STR":
                                trim_chars = chars_toks[0].text
                            else:
                                chars_known = False
                        src_u = _unwrap_expr_casts(src_tr)
                        if (
                            chars_known
                            and len(src_u) == 1
                            and src_u[0].kind == "STR"
                            and not PLACEHOLDER_LITERAL_RE.match(src_u[0].text)
                        ):
                            raw_s = src_u[0].text
                            if trim_mode == "LEADING":
                                trimmed_s = raw_s.lstrip(trim_chars)
                            elif trim_mode == "TRAILING":
                                trimmed_s = raw_s.rstrip(trim_chars)
                            else:
                                trimmed_s = raw_s.strip(trim_chars)
                            return _analyze_id_literal(
                                trimmed_s,
                                fn_line,
                                allow_dash_root=allow_dash_root,
                                is_concat_part=is_concat_part,
                                guarded_placeholders=guarded_placeholders,
                                col_desc=col_desc,
                                label=label,
                            )
                        return _analyze_id_expr(
                            src_tr,
                            allow_dash_root=allow_dash_root,
                            is_concat_part=is_concat_part,
                            guarded_placeholders=guarded_placeholders,
                            derived_map=derived_map,
                            visiting=visiting,
                            col_desc=col_desc,
                            label=label,
                        )
                if len(args) == 1:
                    if fn in ("TRIM", "BTRIM", "LTRIM", "RTRIM"):
                        u0 = _unwrap_expr_casts(args[0])
                        if len(u0) == 1 and u0[0].kind == "STR" and not PLACEHOLDER_LITERAL_RE.match(u0[0].text):
                            raw_s = u0[0].text
                            trimmed_s = (
                                raw_s.lstrip(" ")
                                if fn == "LTRIM"
                                else (raw_s.rstrip(" ") if fn == "RTRIM" else raw_s.strip(" "))
                            )
                            return _analyze_id_literal(
                                trimmed_s,
                                fn_line,
                                allow_dash_root=allow_dash_root,
                                is_concat_part=is_concat_part,
                                guarded_placeholders=guarded_placeholders,
                                col_desc=col_desc,
                                label=label,
                            )
                    return _analyze_id_expr(
                        args[0],
                        allow_dash_root=allow_dash_root,
                        is_concat_part=is_concat_part,
                        guarded_placeholders=guarded_placeholders,
                        derived_map=derived_map,
                        visiting=visiting,
                        col_desc=col_desc,
                        label=label,
                    )
                if len(args) == 2 and fn in ("TRIM", "BTRIM", "LTRIM", "RTRIM"):
                    u0 = _unwrap_expr_casts(args[0])
                    u1 = _unwrap_expr_casts(args[1])
                    if (
                        len(u0) == 1
                        and u0[0].kind == "STR"
                        and not PLACEHOLDER_LITERAL_RE.match(u0[0].text)
                        and len(u1) == 1
                        and u1[0].kind == "STR"
                    ):
                        raw_s = u0[0].text
                        chars = u1[0].text
                        trimmed_s = (
                            raw_s.lstrip(chars)
                            if fn == "LTRIM"
                            else (raw_s.rstrip(chars) if fn == "RTRIM" else raw_s.strip(chars))
                        )
                        return _analyze_id_literal(
                            trimmed_s,
                            fn_line,
                            allow_dash_root=allow_dash_root,
                            is_concat_part=is_concat_part,
                            guarded_placeholders=guarded_placeholders,
                            col_desc=col_desc,
                            label=label,
                        )
                    return _analyze_id_expr(
                        args[0],
                        allow_dash_root=allow_dash_root,
                        is_concat_part=is_concat_part,
                        guarded_placeholders=guarded_placeholders,
                        derived_map=derived_map,
                        visiting=visiting,
                        col_desc=col_desc,
                        label=label,
                    )
                return [], 0, None

            if fn == "REPLACE":
                hit = _find_forbidden_id_func(arg_inner)
                if hit is not None:
                    return (
                        [
                            f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止对 {hit[0]}(...) 做 REPLACE 生成 ID"
                        ],
                        None,
                        None,
                    )
                if len(args) == 3:
                    u0, u1, u2 = (_unwrap_expr_casts(a) for a in args)
                    if all(len(u) == 1 and u[0].kind == "STR" for u in (u0, u1, u2)):
                        if not PLACEHOLDER_LITERAL_RE.match(u0[0].text):
                            replaced = u0[0].text.replace(u1[0].text, u2[0].text)
                            return _analyze_id_literal(
                                replaced,
                                fn_line,
                                allow_dash_root=allow_dash_root,
                                is_concat_part=is_concat_part,
                                guarded_placeholders=guarded_placeholders,
                                col_desc=col_desc,
                                label=label,
                            )
                return [], 0, None

            if fn == "TO_CHAR" and len(args) >= 2:
                errs = []
                hit = _find_forbidden_id_func(args[0])
                if hit is not None:
                    errs.append(
                        f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止在 TO_CHAR 中使用 {hit[0]}(...)"
                    )
                fmt_toks = _unwrap_expr_casts(args[1])
                if len(fmt_toks) == 1 and fmt_toks[0].kind == "STR":
                    fmt = fmt_toks[0].text
                    remainder = TO_CHAR_NUMERIC_TOKEN_RE.sub("", fmt)
                    if remainder and not PURE_DIGITS_RE.match(remainder):
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fmt_toks[0].line} 行 {col_desc} 中 TO_CHAR 格式 '{fmt}' 会生成非数字字符"
                        )
                        return errs, None, None
                    min_w = len(remainder)
                    max_w = len(remainder)
                    for m_tok in TO_CHAR_NUMERIC_TOKEN_RE.finditer(fmt):
                        key = m_tok.group(0).upper()
                        min_w += TO_CHAR_FIXED_WIDTHS.get(key, 0)
                        max_w += TO_CHAR_MAX_WIDTHS.get(key, 0)
                    if min_w > NUMERIC_ID_MAX_LEN:
                        errs.append(
                            f"[{label}] [规则 7.1] 第 {fmt_toks[0].line} 行 {col_desc} 中 TO_CHAR 格式 '{fmt}' 生成长度至少为 {min_w} 位，超过 {NUMERIC_ID_MAX_LEN} 位上限"
                        )
                    return errs, min_w, max_w
                return errs, 0, None

            # Any other function call: still block nested md5 / gen_random_uuid / uuid_generate_v*
            hit = _find_forbidden_id_func(arg_inner)
            if hit is not None:
                return (
                    [
                        f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止使用 {hit[0]}(...) 生成 ID"
                    ],
                    None,
                    None,
                )
            return [], 0, None

    # Table/derived column reference: col or alias.col
    col_parts, col_next, _ = _read_qualified_name(toks, 0)
    if col_parts and col_next == len(toks):
        resolved_key: tuple[str, str] | None = None
        if len(col_parts) == 2 and col_parts[0] in derived_map and col_parts[1] in derived_map[col_parts[0]]:
            resolved_key = (col_parts[0], col_parts[1])
        elif len(col_parts) == 1:
            matches = [
                (al, col_parts[0])
                for al, cmap in derived_map.items()
                if col_parts[0] in cmap
            ]
            if len(matches) == 1:
                resolved_key = matches[0]
        if resolved_key is not None and resolved_key not in visiting:
            errs = []
            mins = []
            maxs = []
            next_visiting = visiting | {resolved_key}
            for src_expr, src_derived, src_guarded in derived_map[resolved_key[0]][resolved_key[1]]:
                merged_derived = {**derived_map, **src_derived}
                s_errs, s_min, s_max = _analyze_id_expr(
                    src_expr,
                    allow_dash_root=allow_dash_root,
                    is_concat_part=is_concat_part,
                    guarded_placeholders=guarded_placeholders | src_guarded,
                    derived_map=merged_derived,
                    visiting=next_visiting,
                    col_desc=col_desc,
                    label=label,
                )
                errs.extend(s_errs)
                if s_min is not None:
                    mins.append(s_min)
                if s_max is not None:
                    maxs.append(s_max)
            return errs, (min(mins) if mins else None), (max(maxs) if maxs else None)
        # Opaque database table column reference -> allowed
        return [], 0, None

    # Complex expression fallback (e.g., arithmetic max+1, window expr): still block forbidden hash/UUID funcs
    hit = _find_forbidden_id_func(toks)
    if hit is not None:
        return (
            [
                f"[{label}] [规则 7.1] 第 {hit[1]} 行 {col_desc} 禁止使用 {hit[0]}(...) 生成 ID"
            ],
            None,
            None,
        )
    return [], 0, None


SetAssignment = tuple[str, list[Token], DerivedTableMap, set[str]]


def _parse_set_assignments(set_toks: Sequence[Token]) -> list[SetAssignment]:
    """Parse UPDATE SET assignments (col = expr and (c1, c2) = (e1, e2) / (SELECT ...)), preserving subquery context."""
    results: list[SetAssignment] = []
    for item in _split_top_level_commas(set_toks):
        if not item:
            continue
        pdepth = 0
        eq_pos = None
        for idx, t in enumerate(item):
            if t.kind == "SYM" and t.text == "(":
                pdepth += 1
            elif t.kind == "SYM" and t.text == ")":
                pdepth = max(0, pdepth - 1)
            elif pdepth == 0 and t.kind == "SYM" and t.text == "=":
                eq_pos = idx
                break
        if eq_pos is None or eq_pos == 0 or eq_pos + 1 >= len(item):
            continue
        lhs = item[:eq_pos]
        rhs = item[eq_pos + 1 :]
        if len(lhs) == 1 and lhs[0].is_ident:
            results.append((_norm_ident(lhs[0]), rhs, {}, set()))
        elif lhs[0].kind == "SYM" and lhs[0].text == "(":
            c_inner, after_l = _extract_paren_group(lhs, 0)
            if after_l == len(lhs):
                cols = [_norm_ident(c[0]) for c in _split_top_level_commas(c_inner) if c and c[0].is_ident]
                rhs_clean = rhs[1:] if rhs and rhs[0].kind == "WORD" and rhs[0].upper == "ROW" else rhs
                if rhs_clean and rhs_clean[0].kind == "SYM" and rhs_clean[0].text == "(":
                    r_inner, after_r = _extract_paren_group(rhs_clean, 0)
                    if after_r == len(rhs_clean):
                        r_clean = _strip_outer_parens(r_inner)
                        if r_clean and r_clean[0].kind == "WORD" and r_clean[0].upper in ("SELECT", "VALUES"):
                            for br in _iter_query_branches(r_clean):
                                if br and br[0].kind == "WORD" and br[0].upper == "VALUES":
                                    for row in _parse_values_tuples(br[1:]):
                                        for c_i, cname in enumerate(cols):
                                            if c_i < len(row):
                                                results.append((cname, row[c_i], {}, set()))
                                elif br and br[0].kind == "WORD" and br[0].upper == "SELECT":
                                    projs, sub_derived, sub_guarded = _extract_select_parts(br)
                                    for c_i, cname in enumerate(cols):
                                        if c_i < len(projs):
                                            results.append((cname, projs[c_i][0], sub_derived, sub_guarded))
                        else:
                            vals = _split_top_level_commas(r_inner)
                            for c_i, cname in enumerate(cols):
                                if c_i < len(vals):
                                    results.append((cname, vals[c_i], {}, set()))
    return results


def _check_numeric_id_rules(stmt: Sequence[Token], label: str, problems: list[str]) -> None:
    """Enforce Rule 7.1 (<=20-digit pure numeric IDs) on INSERT / UPDATE of target master-data tables."""
    if not stmt:
        return
    head = stmt[0].upper
    n = len(stmt)

    if head == "INSERT" and n >= 3 and stmt[1].upper == "INTO":
        tparts, j, _ = _read_qualified_name(stmt, 2)
        col_rules = _lookup_numeric_id_columns(tparts)
        if not col_rules:
            return
        full_tbl = ".".join(tparts)

        # Skip optional AS alias
        if j < n and stmt[j].upper == "AS":
            j += 2
        elif j < n and stmt[j].is_ident and stmt[j].upper not in ("VALUES", "SELECT", "DEFAULT"):
            j += 1

        # Explicit target column list
        target_cols: list[str] = []
        if j < n and stmt[j].kind == "SYM" and stmt[j].text == "(":
            inner_cols, after_cols = _extract_paren_group(stmt, j)
            inner_clean = _strip_outer_parens(inner_cols)
            # Distinguish target column list from parenthesized (SELECT ...) / (VALUES ...)
            if not (inner_clean and inner_clean[0].kind == "WORD" and inner_clean[0].upper in ("SELECT", "VALUES")):
                target_cols = [
                    _norm_ident(c[0]) for c in _split_top_level_commas(inner_cols) if c and c[0].is_ident
                ]
                j = after_cols

        # Locate top-level ON CONFLICT / RETURNING
        pdepth = 0
        cdepth = 0
        on_conflict_pos = None
        returning_pos = None
        for k in range(j, n):
            t = stmt[k]
            if t.kind == "SYM" and t.text == "(":
                pdepth += 1
            elif t.kind == "SYM" and t.text == ")":
                pdepth = max(0, pdepth - 1)
            elif pdepth == 0 and t.kind == "WORD" and t.upper == "CASE":
                cdepth += 1
            elif pdepth == 0 and t.kind == "WORD" and t.upper == "END":
                cdepth = max(0, cdepth - 1)
            elif pdepth == 0 and cdepth == 0 and t.kind == "WORD":
                if on_conflict_pos is None and t.upper == "ON" and k + 1 < n and stmt[k + 1].upper == "CONFLICT":
                    on_conflict_pos = k
                elif returning_pos is None and t.upper == "RETURNING":
                    returning_pos = k
                    break

        body_end = on_conflict_pos if on_conflict_pos is not None else (returning_pos if returning_pos is not None else n)
        body = stmt[j:body_end]

        if target_cols and body:
            for br in _iter_query_branches(body):
                if br and br[0].kind == "WORD" and br[0].upper == "VALUES":
                    rows = _parse_values_tuples(br[1:])
                    for row in rows:
                        for c_idx, cname in enumerate(target_cols):
                            if cname in col_rules and c_idx < len(row):
                                errs, _, _ = _analyze_id_expr(
                                    row[c_idx],
                                    allow_dash_root=col_rules[cname]["allow_dash_root"],
                                    is_concat_part=False,
                                    guarded_placeholders=set(),
                                    derived_map={},
                                    visiting=frozenset(),
                                    col_desc=f"{full_tbl}.{cname}",
                                    label=label,
                                )
                                problems.extend(errs)
                elif br and br[0].kind == "WORD" and br[0].upper == "SELECT":
                    projs, derived_map, guarded = _extract_select_parts(br)
                    for c_idx, cname in enumerate(target_cols):
                        if cname in col_rules and c_idx < len(projs):
                            errs, _, _ = _analyze_id_expr(
                                projs[c_idx][0],
                                allow_dash_root=col_rules[cname]["allow_dash_root"],
                                is_concat_part=False,
                                guarded_placeholders=guarded,
                                derived_map=derived_map,
                                visiting=frozenset(),
                                col_desc=f"{full_tbl}.{cname}",
                                label=label,
                            )
                            problems.extend(errs)

        # Also validate ON CONFLICT ... DO UPDATE SET ...
        if on_conflict_pos is not None:
            oc_end = returning_pos if returning_pos is not None else n
            oc_toks = stmt[on_conflict_pos:oc_end]
            pdepth = 0
            set_pos = None
            where_pos = None
            for k, t in enumerate(oc_toks):
                if t.kind == "SYM" and t.text == "(":
                    pdepth += 1
                elif t.kind == "SYM" and t.text == ")":
                    pdepth = max(0, pdepth - 1)
                elif pdepth == 0 and t.kind == "WORD":
                    if set_pos is None and t.upper == "SET":
                        set_pos = k
                    elif set_pos is not None and t.upper == "WHERE":
                        where_pos = k
                        break
            if set_pos is not None:
                set_slice = oc_toks[set_pos + 1 : (where_pos if where_pos is not None else len(oc_toks))]
                oc_guarded = _extract_guarded_placeholders(oc_toks[where_pos + 1 :] if where_pos is not None else [])
                for cname, expr_toks, extra_derived, extra_guarded in _parse_set_assignments(set_slice):
                    if cname in col_rules:
                        errs, _, _ = _analyze_id_expr(
                            expr_toks,
                            allow_dash_root=col_rules[cname]["allow_dash_root"],
                            is_concat_part=False,
                            guarded_placeholders=oc_guarded | extra_guarded,
                            derived_map=extra_derived,
                            visiting=frozenset(),
                            col_desc=f"{full_tbl}.{cname}",
                            label=label,
                        )
                        problems.extend(errs)

    elif head == "UPDATE":
        j = 1
        if j < n and stmt[j].upper == "ONLY":
            j += 1
        tparts, j, _ = _read_qualified_name(stmt, j)
        col_rules = _lookup_numeric_id_columns(tparts)
        if not col_rules:
            return
        full_tbl = ".".join(tparts)

        pdepth = 0
        cdepth = 0
        set_pos = None
        from_pos = None
        where_pos = None
        ret_pos = None
        for k in range(j, n):
            t = stmt[k]
            if t.kind == "SYM" and t.text == "(":
                pdepth += 1
            elif t.kind == "SYM" and t.text == ")":
                pdepth = max(0, pdepth - 1)
            elif pdepth == 0 and t.kind == "WORD" and t.upper == "CASE":
                cdepth += 1
            elif pdepth == 0 and t.kind == "WORD" and t.upper == "END":
                cdepth = max(0, cdepth - 1)
            elif pdepth == 0 and cdepth == 0 and t.kind == "WORD":
                u = t.upper
                if set_pos is None and u == "SET":
                    set_pos = k
                elif set_pos is not None and from_pos is None and where_pos is None and u == "FROM":
                    from_pos = k
                elif set_pos is not None and where_pos is None and u == "WHERE":
                    where_pos = k
                elif set_pos is not None and ret_pos is None and u == "RETURNING":
                    ret_pos = k
                    break

        if set_pos is None:
            return
        set_end = (
            from_pos
            if from_pos is not None
            else (where_pos if where_pos is not None else (ret_pos if ret_pos is not None else n))
        )
        from_end = where_pos if where_pos is not None else (ret_pos if ret_pos is not None else n)
        where_end = ret_pos if ret_pos is not None else n

        set_toks = stmt[set_pos + 1 : set_end]
        from_toks = stmt[from_pos + 1 : from_end] if from_pos is not None else []
        where_toks = stmt[where_pos + 1 : where_end] if where_pos is not None else []

        derived_map = _extract_derived_tables(from_toks)
        guarded = _extract_guarded_placeholders(where_toks)

        for cname, expr_toks, extra_derived, extra_guarded in _parse_set_assignments(set_toks):
            if cname in col_rules:
                merged_derived = {**derived_map, **extra_derived}
                errs, _, _ = _analyze_id_expr(
                    expr_toks,
                    allow_dash_root=col_rules[cname]["allow_dash_root"],
                    is_concat_part=False,
                    guarded_placeholders=guarded | extra_guarded,
                    derived_map=merged_derived,
                    visiting=frozenset(),
                    col_desc=f"{full_tbl}.{cname}",
                    label=label,
                )
                problems.extend(errs)


def analyze_statements(
    stmts: Sequence[Sequence[Token]],
    label: str,
    raw_text: str,
    *,
    allow_function: bool = False,
    strict_large_table: bool = False,
    batch_state: BatchState | None = None,
) -> list[str]:
    problems: list[str] = []
    state = batch_state if batch_state is not None else BatchState()
    allow_standalone_drop_view = bool(
        re.search(r"(?i)--\s*allow-standalone-drop-view\b", raw_text)
    )

    in_tx = False
    tx_start_line = 1
    seen_stmt_fingerprints: dict[tuple[str, ...], int] = {}
    newly_created_tables_in_file: set[str] = set()

    # Pre-collect all CREATE [OR REPLACE] [MATERIALIZED] VIEW targets in this file for Rule 6.4 diagnostics
    created_views_lines: dict[str, list[tuple[int, int]]] = {}
    for s_idx, st in enumerate(stmts):
        ups = [t.upper for t in st[:6]]
        j = -1
        if ups[:2] in (["CREATE", "VIEW"], ["CREATE", "MATERIALIZED"]):
            j = 2 if ups[1] == "VIEW" else 3
        elif ups[:4] == ["CREATE", "OR", "REPLACE", "VIEW"]:
            j = 4
        elif ups[:5] == ["CREATE", "OR", "REPLACE", "MATERIALIZED", "VIEW"]:
            j = 5
        if j != -1:
            if j + 2 < len(st) and [t.upper for t in st[j : j + 3]] == ["IF", "NOT", "EXISTS"]:
                j += 3
            vparts, _, vline = _read_qualified_name(st, j)
            if vparts:
                vname = ".".join(vparts)
                created_views_lines.setdefault(vname, []).append((s_idx, vline))

    pending_drop_views: list[tuple[int, int, str, bool]] = []  # (stmt_idx, line, vname, is_mat)

    for s_idx, stmt in enumerate(stmts):
        if not stmt:
            continue
        first = stmt[0]
        head = first.upper
        line = first.line
        ups = [t.upper for t in stmt]

        # Glued statements check (Rule 2.2)
        _check_glued_statements(stmt, label, problems)

        # Duplicate identical mutating statement check (Rule 4.6)
        if head not in ("SELECT", "SET", "RESET", "SHOW", "EXPLAIN", "ANALYZE"):
            fp = tuple(f"{t.kind}:{t.text.lower() if t.kind != 'STR' else t.text}" for t in stmt)
            if fp in seen_stmt_fingerprints:
                prev_line = seen_stmt_fingerprints[fp]
                problems.append(
                    f"[{label}] [规则 4.6] 第 {line} 行存在重复变更语句（与第 {prev_line} 行完全相同，疑似粘贴重复段）"
                )
            else:
                seen_stmt_fingerprints[fp] = line

        # Rule 2.3: Top-level WITH (CTE)
        if head == "WITH":
            problems.append(
                f"[{label}] [规则 2.3] 第 {line} 行严禁使用 WITH 语句（CTE 公用表表达式），请改写为标准子查询或 EXISTS"
            )

        # Rules 3.1~3.5: Transaction control statements
        if head in ("BEGIN", "START"):
            if head == "BEGIN" or (len(ups) >= 2 and ups[1] == "TRANSACTION"):
                if in_tx:
                    problems.append(
                        f"[{label}] [规则 3.1/3.2] 第 {line} 行严禁嵌套开启事务（前序事务始于第 {tx_start_line} 行）"
                    )
                in_tx = True
                tx_start_line = line
                problems.append(
                    f"[{label}] [规则 3.1~3.3 / DFHIS规范] 第 {line} 行禁止手写 BEGIN/START TRANSACTION 事务包裹，请平铺独立幂等语句"
                )
        elif head in ("COMMIT", "END", "ROLLBACK", "ABORT"):
            if "PREPARED" in ups[:3]:
                problems.append(
                    f"[{label}] [规则 3.4] 第 {line} 行严禁使用两阶段事务 COMMIT/ROLLBACK PREPARED"
                )
            if len(ups) >= 3 and ups[1:3] == ["AND", "CHAIN"]:
                problems.append(
                    f"[{label}] [规则 3.4] 第 {line} 行严禁使用链式事务 {head} AND CHAIN"
                )
            if len(ups) >= 2 and ups[:2] == ["ROLLBACK", "TO"]:
                problems.append(
                    f"[{label}] [规则 3.4] 第 {line} 行严禁使用 ROLLBACK TO SAVEPOINT"
                )
            if not in_tx:
                problems.append(
                    f"[{label}] [规则 3.3] 第 {line} 行存在无前置 BEGIN 的孤立 {head} 语句"
                )
            in_tx = False
            problems.append(
                f"[{label}] [规则 3.1~3.3 / DFHIS规范] 第 {line} 行禁止手写 {head} 事务控制语句"
            )
        elif head in ("SAVEPOINT", "PREPARE") or ups[:2] == ["RELEASE", "SAVEPOINT"]:
            if head == "SAVEPOINT" or ups[:2] == ["RELEASE", "SAVEPOINT"]:
                problems.append(f"[{label}] [规则 3.4] 第 {line} 行严禁使用 SAVEPOINT")
            elif ups[:2] == ["PREPARE", "TRANSACTION"]:
                problems.append(
                    f"[{label}] [规则 3.4] 第 {line} 行严禁使用两阶段事务 PREPARE TRANSACTION"
                )

        # DFHIS Wrapper bans: DO $$, RAISE EXCEPTION, dynamic EXECUTE
        if head == "DO":
            problems.append(
                f"[{label}] [DFHIS规范] 第 {line} 行严禁使用 DO $$ 匿名块，请改写为原生幂等 DDL/DML（如 ADD COLUMN IF NOT EXISTS / WHERE NOT EXISTS）"
            )
        for k in range(len(stmt) - 1):
            if stmt[k].upper == "RAISE" and stmt[k + 1].upper == "EXCEPTION":
                problems.append(
                    f"[{label}] [DFHIS规范] 第 {stmt[k].line} 行严禁使用 RAISE EXCEPTION，请改用 WHERE NOT EXISTS 幂等守卫与末尾只读 SELECT"
                )
                break
        if head == "EXECUTE" and len(stmt) >= 2 and stmt[1].kind == "STR":
            problems.append(
                f"[{label}] [DFHIS规范] 第 {line} 行严禁动态 EXECUTE 拼接执行 SQL"
            )

        # Rule 2.6: SET rules
        if head == "SET":
            if len(ups) >= 2 and ups[1] in ("LOCAL", "TRANSACTION"):
                problems.append(
                    f"[{label}] [规则 2.6] 第 {line} 行严禁在事务块外部单独编写 SET {ups[1]}"
                )
            if len(ups) >= 2 and ups[-2:] == ["FROM", "CURRENT"]:
                problems.append(
                    f"[{label}] [规则 2.6] 第 {line} 行严禁使用 SET ... FROM CURRENT，请使用明确字面量赋值或显式 schema.object"
                )

        # Rule 4.1: DROP DATABASE / SCHEMA / OWNED
        if head == "DROP" and len(ups) >= 2 and ups[1] in ("DATABASE", "SCHEMA", "OWNED"):
            problems.append(
                f"[{label}] [规则 4.1] 第 {line} 行一级红线硬拦截：严禁执行 DROP {ups[1]}"
            )

        # Rule 4.2: ALTER SYSTEM / COPY ... PROGRAM
        if head == "ALTER" and len(ups) >= 2 and ups[1] == "SYSTEM":
            problems.append(
                f"[{label}] [规则 4.2] 第 {line} 行一级红线硬拦截：严禁执行 ALTER SYSTEM 修改实例级参数"
            )
        if head == "COPY":
            parts, _, tline = _read_qualified_name(stmt, 1)
            _require_qualified_obj(parts, tline, label, "COPY", problems)
            if "PROGRAM" in ups:
                problems.append(
                    f"[{label}] [规则 4.2] 第 {line} 行一级红线硬拦截：严禁执行 COPY ... PROGRAM 调用宿主机命令"
                )

        # Rule 4.3: REINDEX DATABASE / VACUUM FULL
        if head == "REINDEX":
            if len(ups) >= 2 and ups[1] == "DATABASE":
                problems.append(
                    f"[{label}] [规则 4.3] 第 {line} 行一级红线硬拦截：严禁执行 REINDEX DATABASE"
                )
            elif len(ups) >= 2 and ups[1] in ("TABLE", "INDEX"):
                j = 2
                if j < len(stmt) and stmt[j].upper == "CONCURRENTLY":
                    j += 1
                parts, _, tline = _read_qualified_name(stmt, j)
                _require_qualified_obj(parts, tline, label, f"REINDEX {ups[1]}", problems)
        if head == "VACUUM":
            if "FULL" in ups:
                problems.append(
                    f"[{label}] [规则 4.3] 第 {line} 行一级红线硬拦截：严禁执行排他锁全表整理 VACUUM FULL"
                )
            # Check VACUUM [ANALYZE] <schema.table>
            j = 1
            if j < len(stmt) and stmt[j].text == "(":
                _, j = _extract_paren_group(stmt, j)
            while j < len(stmt) and stmt[j].upper in ("VERBOSE", "ANALYZE", "FREEZE", "FULL"):
                j += 1
            if j < len(stmt) and stmt[j].is_ident:
                parts, _, tline = _read_qualified_name(stmt, j)
                _require_qualified_obj(parts, tline, label, "VACUUM", problems)
        if head == "ANALYZE":
            j = 1
            if j < len(stmt) and stmt[j].text == "(":
                _, j = _extract_paren_group(stmt, j)
            while j < len(stmt) and stmt[j].upper in ("VERBOSE", "SKIP_LOCKED"):
                j += 1
            if j < len(stmt) and stmt[j].is_ident:
                parts, _, tline = _read_qualified_name(stmt, j)
                _require_qualified_obj(parts, tline, label, "ANALYZE", problems)

        # Rule 4.4: DELETE without WHERE or tautological WHERE
        if head == "DELETE":
            where_toks = _extract_top_level_where(stmt)
            if where_toks is None:
                problems.append(
                    f"[{label}] [规则 4.4] 第 {line} 行一级红线硬拦截：严禁无 WHERE 条件的 DELETE"
                )
            elif _is_tautology_where(where_toks):
                problems.append(
                    f"[{label}] [规则 4.4] 第 {line} 行一级红线硬拦截：严禁恒真条件（如 WHERE 1=1 / true）的 DELETE"
                )

        # Rule 5.2: UPDATE without WHERE, tautological WHERE, or weak IS NOT NULL WHERE + Rule 5.3 target
        if head == "UPDATE":
            j = 1
            if j < len(stmt) and stmt[j].upper == "ONLY":
                j += 1
            parts, _, tline = _read_qualified_name(stmt, j)
            _require_qualified_obj(parts, tline, label, "UPDATE", problems)
            where_toks = _extract_top_level_where(stmt)
            if where_toks is None:
                problems.append(
                    f"[{label}] [规则 5.2] 第 {line} 行高危拦截：严禁无 WHERE 条件的全表 UPDATE"
                )
            elif _is_tautology_where(where_toks):
                problems.append(
                    f"[{label}] [规则 5.2] 第 {line} 行高危拦截：严禁恒真条件（如 WHERE 1=1 / true）的 UPDATE"
                )
            elif _is_weak_is_not_null_where(where_toks):
                problems.append(
                    f"[{label}] [规则 5.2] 第 {line} 行高危拦截：禁止仅使用弱条件 WHERE col IS NOT NULL 更新全表"
                )

        # INSERT INTO <schema.table>
        if head == "INSERT" and len(ups) >= 2 and ups[1] == "INTO":
            parts, _, tline = _read_qualified_name(stmt, 2)
            _require_qualified_obj(parts, tline, label, "INSERT INTO", problems)

        # Rule 5.1: DROP TABLE / TRUNCATE
        if head == "DROP" and len(ups) >= 2 and ups[1] == "TABLE":
            if "CASCADE" in ups:
                problems.append(
                    f"[{label}] [规则 5.1] 第 {line} 行高危拦截：严禁带 CASCADE 的 DROP TABLE"
                )
            j = 2
            if ups[2:4] == ["IF", "EXISTS"]:
                j = 4
            else:
                problems.append(
                    f"[{label}] [规则 5.1] 第 {line} 行 DROP TABLE 必须携带 IF EXISTS"
                )
            while j < len(stmt):
                if stmt[j].upper in ("CASCADE", "RESTRICT"):
                    break
                parts, next_j, tline = _read_qualified_name(stmt, j)
                if not parts:
                    break
                full_tbl = _require_qualified_obj(parts, tline, label, "DROP TABLE", problems)
                bare_tbl = parts[-1]
                if not TEMP_TABLE_NAME_RE.match(bare_tbl):
                    problems.append(
                        f"[{label}] [规则 5.1] 第 {tline} 行高危拦截：禁止删除正式业务表 {full_tbl}（清理临时/备份表须符合 tmp_*/temp_*/bak_*/backup_*/*_tmp/*_bak 命名）"
                    )
                state.active_table_defs.pop(full_tbl, None)
                j = next_j
                if j < len(stmt) and stmt[j].text == ",":
                    j += 1
                else:
                    break

        if head == "TRUNCATE":
            if "CASCADE" in ups:
                problems.append(
                    f"[{label}] [规则 5.1] 第 {line} 行高危拦截：严禁带 CASCADE 的 TRUNCATE"
                )
            j = 1
            if j < len(stmt) and stmt[j].upper == "TABLE":
                j += 1
            while j < len(stmt):
                if stmt[j].upper == "ONLY":
                    j += 1
                if j >= len(stmt) or stmt[j].upper in ("RESTART", "CONTINUE", "CASCADE", "RESTRICT"):
                    break
                parts, next_j, tline = _read_qualified_name(stmt, j)
                if not parts:
                    break
                full_tbl = _require_qualified_obj(parts, tline, label, "TRUNCATE", problems)
                bare_tbl = parts[-1]
                if not TEMP_TABLE_NAME_RE.match(bare_tbl):
                    problems.append(
                        f"[{label}] [规则 5.1] 第 {tline} 行高危拦截：禁止 TRUNCATE 清空正式业务表 {full_tbl}（仅允许符合 tmp_*/temp_*/bak_*/backup_*/*_tmp/*_bak 命名的临时表）"
                    )
                j = next_j
                if j < len(stmt) and stmt[j].text == ",":
                    j += 1
                else:
                    break

        # CREATE statements (TABLE, INDEX, VIEW, SEQUENCE, FUNCTION, PROCEDURE, TRIGGER, TYPE)
        if head == "CREATE":
            j = 1
            or_replace = False
            if ups[j : j + 2] == ["OR", "REPLACE"]:
                or_replace = True
                j += 2
            is_temp = False
            if j < len(ups) and ups[j] in ("TEMP", "TEMPORARY"):
                is_temp = True
                j += 1
            if j < len(ups) and ups[j] == "UNLOGGED":
                j += 1
            is_unique_idx = False
            if j < len(ups) and ups[j] == "UNIQUE":
                is_unique_idx = True
                j += 1
            is_mat_view = False
            if j < len(ups) and ups[j] == "MATERIALIZED":
                is_mat_view = True
                j += 1

            obj_kind = ups[j] if j < len(ups) else ""

            if obj_kind in ("FUNCTION", "PROCEDURE", "TRIGGER"):
                if obj_kind == "TRIGGER" or not allow_function:
                    problems.append(
                        f"[{label}] [DFHIS规范] 第 {line} 行禁止在普通数据变更中编写 CREATE {obj_kind}（确属纯数据库函数交付请说明原因并加 --allow-function）"
                    )
                if obj_kind in ("FUNCTION", "PROCEDURE"):
                    parts, _, tline = _read_qualified_name(stmt, j + 1)
                    _require_qualified_obj(parts, tline, label, f"CREATE {obj_kind}", problems)

            elif obj_kind == "TABLE":
                k = j + 1
                if ups[k : k + 3] == ["IF", "NOT", "EXISTS"]:
                    k += 3
                parts, next_k, tline = _read_qualified_name(stmt, k)
                if parts:
                    if not is_temp:
                        full_tbl = _require_qualified_obj(parts, tline, label, "CREATE TABLE", problems)
                    else:
                        full_tbl = ".".join(parts)
                    newly_created_tables_in_file.add(parts[-1])
                    if next_k < len(stmt) and stmt[next_k].text == "(":
                        inner, _ = _extract_paren_group(stmt, next_k)
                        sig = " ".join(t.upper if t.kind != "STR" else f"'{t.text}'" for t in inner)
                        prev = state.active_table_defs.get(full_tbl)
                        if prev is not None and prev[0] != sig:
                            problems.append(
                                f"[{label}] [规则 6.1] 第 {line} 行同名表 {full_tbl} 与前序定义（{prev[1]} 第 {prev[2]} 行）结构不一致，防假跳过机制将直接拦截"
                            )
                        state.active_table_defs[full_tbl] = (sig, label, line)
                        # Record inline PRIMARY KEY / UNIQUE (cols) for Rule 4.6
                        for idx_in in range(len(inner)):
                            if inner[idx_in].upper == "UNIQUE" and idx_in + 1 < len(inner) and inner[idx_in + 1].text == "(":
                                u_inner, _ = _extract_paren_group(inner, idx_in + 1)
                                cols = _canonical_index_columns(u_inner)
                                if cols:
                                    state.active_table_indexes[(full_tbl, cols)] = (label, line, f"{full_tbl}_uk")
                            elif (
                                idx_in + 2 < len(inner)
                                and inner[idx_in].upper == "PRIMARY"
                                and inner[idx_in + 1].upper == "KEY"
                                and inner[idx_in + 2].text == "("
                            ):
                                pk_inner, _ = _extract_paren_group(inner, idx_in + 2)
                                cols = _canonical_index_columns(pk_inner)
                                if cols:
                                    state.active_table_indexes[(full_tbl, cols)] = (label, line, f"{full_tbl}_pk")

            elif obj_kind == "INDEX":
                k = j + 1
                concurrent = False
                if k < len(ups) and ups[k] == "CONCURRENTLY":
                    concurrent = True
                    k += 1
                    if in_tx:
                        problems.append(
                            f"[{label}] [规则 3.5] 第 {line} 行严禁在事务块内执行 CREATE INDEX CONCURRENTLY"
                        )
                if ups[k : k + 3] == ["IF", "NOT", "EXISTS"]:
                    k += 3
                # Read index name before ON
                idx_name = ""
                if k < len(ups) and ups[k] != "ON":
                    idx_parts, next_k, idx_line = _read_qualified_name(stmt, k)
                    if len(idx_parts) > 1:
                        problems.append(
                            f"[{label}] [规则 2.4] 第 {idx_line} 行 PostgreSQL CREATE INDEX 的索引名不能带 schema 前缀（{".".join(idx_parts)}），schema 只能写在 ON schema.table 上"
                        )
                    idx_name = idx_parts[-1] if idx_parts else ""
                    k = next_k
                if k < len(ups) and ups[k] == "ON":
                    k += 1
                    if k < len(ups) and ups[k] == "ONLY":
                        k += 1
                    tparts, next_k, tline = _read_qualified_name(stmt, k)
                    full_tbl = _require_qualified_obj(tparts, tline, label, "CREATE INDEX ON", problems)
                    bare_tbl = tparts[-1] if tparts else ""
                    k = next_k
                    method = "btree"
                    if k + 1 < len(ups) and ups[k] == "USING":
                        method = stmt[k + 1].text.lower()
                        k += 2
                    key_cols: tuple[str, ...] = ()
                    raw_col_sig = ""
                    if k < len(stmt) and stmt[k].text == "(":
                        inner, after_cols = _extract_paren_group(stmt, k)
                        key_cols = _canonical_index_columns(inner)
                        raw_col_sig = " ".join(t.upper for t in inner)
                        # Rule 4.5: Check depth-0 WHERE after column list -> partial index!
                        d0 = 0
                        for rem_tok in stmt[after_cols:]:
                            if rem_tok.text == "(":
                                d0 += 1
                            elif rem_tok.text == ")":
                                d0 = max(0, d0 - 1)
                            elif d0 == 0 and rem_tok.upper == "WHERE":
                                problems.append(
                                    f"[{label}] [规则 4.5] 第 {rem_tok.line} 行一级红线硬拦截（CREATE_INDEX_PARTIAL）：严禁创建带 WHERE 子句的部分索引（条件索引）"
                                )
                                break

                    # Rule 4.6: Same (table, key_cols_in_order) duplicate index check
                    if full_tbl and key_cols:
                        dup_prev = state.active_table_indexes.get((full_tbl, key_cols))
                        if dup_prev is not None:
                            problems.append(
                                f"[{label}] [规则 4.6] 第 {line} 行一级红线硬拦截：表 {full_tbl} 上字段及顺序组合 ({', '.join(key_cols)}) 与已有索引 {dup_prev[2]}（{dup_prev[0]} 第 {dup_prev[1]} 行）重复"
                            )
                        else:
                            state.active_table_indexes[(full_tbl, key_cols)] = (
                                label,
                                line,
                                idx_name or "<unnamed>",
                            )

                    # Rule 6.1: Same index name with different definition without DROP INDEX
                    if idx_name:
                        idx_sig = f"{full_tbl}|{is_unique_idx}|{method}|{raw_col_sig}"
                        prev_idx = state.active_index_defs.get(idx_name)
                        if prev_idx is not None and prev_idx[0] != idx_sig:
                            problems.append(
                                f"[{label}] [规则 6.1] 第 {line} 行同名索引 {idx_name} 与前序定义（{prev_idx[1]} 第 {prev_idx[2]} 行）不一致，须先 DROP INDEX IF EXISTS schema.{idx_name}"
                            )
                        state.active_index_defs[idx_name] = (idx_sig, label, line)

                    # Rule 5.4: Core ultra-large table lock check
                    if (
                        bare_tbl in CORE_LARGE_TABLES
                        and bare_tbl not in newly_created_tables_in_file
                        and not concurrent
                    ):
                        msg = (
                            f"[{label}] [规则 5.4] 第 {line} 行核心大表 {full_tbl} 建索引未使用 CONCURRENTLY，千万级大表将全程阻塞读写（建议改用 CREATE INDEX CONCURRENTLY）"
                        )
                        if strict_large_table:
                            problems.append(msg)
                        else:
                            state.warnings.append(msg)

            elif obj_kind == "VIEW":
                k = j + 1
                if ups[k : k + 3] == ["IF", "NOT", "EXISTS"]:
                    k += 3
                vparts, _, tline = _read_qualified_name(stmt, k)
                _require_qualified_obj(vparts, tline, label, "CREATE VIEW", problems)

            elif obj_kind in ("SEQUENCE", "TYPE", "DOMAIN"):
                k = j + 1
                if ups[k : k + 3] == ["IF", "NOT", "EXISTS"]:
                    k += 3
                sparts, _, tline = _read_qualified_name(stmt, k)
                _require_qualified_obj(sparts, tline, label, f"CREATE {obj_kind}", problems)

        # DROP INDEX / VIEW / SEQUENCE / FUNCTION / PROCEDURE / TYPE
        if head == "DROP" and len(ups) >= 2:
            k = 1
            is_mat = False
            if ups[k] == "MATERIALIZED":
                is_mat = True
                k += 1
            dkind = ups[k] if k < len(ups) else ""

            if dkind == "VIEW":
                # Rule 6.3.1: Forbid DROP VIEW ... CASCADE
                if "CASCADE" in ups:
                    problems.append(
                        f"[{label}] [规则 6.3.1] 第 {line} 行严禁手写 DROP {'MATERIALIZED ' if is_mat else ''}VIEW ... CASCADE（会导致下游依赖视图及权限/注释丢失）"
                    )
                m = k + 1
                if ups[m : m + 2] == ["IF", "EXISTS"]:
                    m += 2
                else:
                    problems.append(
                        f"[{label}] [规则 6.4] 第 {line} 行 DROP {'MATERIALIZED ' if is_mat else ''}VIEW 必须携带 IF EXISTS"
                    )
                vparts, next_m, tline = _read_qualified_name(stmt, m)
                vfull = _require_qualified_obj(vparts, tline, label, "DROP VIEW", problems)
                if next_m < len(stmt) and stmt[next_m].text == ",":
                    problems.append(
                        f"[{label}] [规则 6.4] 第 {line} 行禁止单句批量 DROP 多个视图，须按单视图将 DROP VIEW IF EXISTS 与 CREATE VIEW 紧邻成对编写"
                    )
                if vfull:
                    pending_drop_views.append((s_idx, line, vfull, is_mat))

            elif dkind == "INDEX":
                m = k + 1
                if m < len(ups) and ups[m] == "CONCURRENTLY":
                    m += 1
                if ups[m : m + 2] == ["IF", "EXISTS"]:
                    m += 2
                while m < len(stmt) and stmt[m].upper not in ("CASCADE", "RESTRICT"):
                    iparts, next_m, tline = _read_qualified_name(stmt, m)
                    if not iparts:
                        break
                    _require_qualified_obj(iparts, tline, label, "DROP INDEX", problems)
                    idx_bare = iparts[-1]
                    state.active_index_defs.pop(idx_bare, None)
                    for tbl_cols, meta in list(state.active_table_indexes.items()):
                        if meta[2] == idx_bare:
                            state.active_table_indexes.pop(tbl_cols, None)
                    m = next_m
                    if m < len(stmt) and stmt[m].text == ",":
                        m += 1
                    else:
                        break

            elif dkind in ("SEQUENCE", "FUNCTION", "PROCEDURE", "TYPE", "DOMAIN"):
                m = k + 1
                if ups[m : m + 2] == ["IF", "EXISTS"]:
                    m += 2
                oparts, _, tline = _read_qualified_name(stmt, m)
                _require_qualified_obj(oparts, tline, label, f"DROP {dkind}", problems)

        # ALTER TABLE & ALTER VIEW/INDEX/SEQUENCE/TYPE
        if head == "ALTER" and len(ups) >= 2:
            akind = ups[1]
            if akind == "MATERIALIZED" and len(ups) >= 3 and ups[2] == "VIEW":
                k = 3
                if ups[k : k + 2] == ["IF", "EXISTS"]:
                    k += 2
                parts, _, tline = _read_qualified_name(stmt, k)
                _require_qualified_obj(parts, tline, label, "ALTER MATERIALIZED VIEW", problems)
            elif akind in ("VIEW", "INDEX", "SEQUENCE", "TYPE", "DOMAIN"):
                k = 2
                if ups[k : k + 2] == ["IF", "EXISTS"]:
                    k += 2
                parts, _, tline = _read_qualified_name(stmt, k)
                _require_qualified_obj(parts, tline, label, f"ALTER {akind}", problems)
            elif akind == "TABLE":
                k = 2
                if ups[k : k + 2] == ["IF", "EXISTS"]:
                    k += 2
                if k < len(ups) and ups[k] == "ONLY":
                    k += 1
                tparts, act_idx, tline = _read_qualified_name(stmt, k)
                full_tbl = _require_qualified_obj(tparts, tline, label, "ALTER TABLE", problems)
                bare_tbl = tparts[-1] if tparts else ""

                # Rule 2.5: Forbid depth-0 comma in ALTER TABLE (multi-column / multi-action merge)
                d0 = 0
                for tok in stmt[act_idx:]:
                    if tok.text == "(":
                        d0 += 1
                    elif tok.text == ")":
                        d0 = max(0, d0 - 1)
                    elif d0 == 0 and tok.text == ",":
                        problems.append(
                            f"[{label}] [规则 2.5] 第 {tok.line} 行严禁在单条 ALTER TABLE 语句中用逗号合并多个字段或多个动作，必须拆分为“一列一条、一事一条语句”"
                        )
                        break

                act_ups = ups[act_idx:]
                act_toks = stmt[act_idx:]
                if act_ups:
                    a0 = act_ups[0]
                    # Rule 2.4: Forbid MODIFY / CHANGE
                    if a0 in ("MODIFY", "CHANGE"):
                        problems.append(
                            f"[{label}] [规则 2.4] 第 {act_toks[0].line} 行严禁使用非 PostgreSQL 方言 ALTER TABLE ... {a0}，请使用 ALTER COLUMN ... TYPE 或 RENAME COLUMN"
                        )
                    elif a0 == "ADD":
                        # Rule 2.4: ADD (col1 type, col2 type)
                        if len(act_toks) >= 2 and act_toks[1].text == "(":
                            problems.append(
                                f"[{label}] [规则 2.4] 第 {act_toks[0].line} 行严禁使用非 PostgreSQL 方言 ADD (...) 括号多列语法，请拆分为单列 ADD COLUMN"
                            )
                        # Rule 6.2: Anonymous table constraint ADD CHECK / ADD UNIQUE / ADD PRIMARY KEY / ADD FOREIGN KEY / ADD EXCLUDE
                        elif len(act_ups) >= 2 and act_ups[1] in (
                            "CHECK",
                            "UNIQUE",
                            "PRIMARY",
                            "FOREIGN",
                            "EXCLUDE",
                        ):
                            problems.append(
                                f"[{label}] [规则 6.2] 第 {act_toks[0].line} 行新增表约束必须显式指定规范约束名（ADD CONSTRAINT <约束名> ...），严禁匿名约束"
                            )
                        elif len(act_ups) >= 2 and act_ups[1] == "CONSTRAINT":
                            # Named constraint: check name exists and check Rule 5.4 / Rule 4.6
                            if len(act_toks) < 3 or not act_toks[2].is_ident:
                                problems.append(
                                    f"[{label}] [规则 6.2] 第 {act_toks[0].line} 行 ADD CONSTRAINT 缺少合法约束名"
                                )
                            else:
                                con_name = act_toks[2].text.lower()
                                rest_ups = act_ups[3:]
                                if rest_ups[:1] == ["CHECK"]:
                                    if (
                                        bare_tbl in CORE_LARGE_TABLES
                                        and bare_tbl not in newly_created_tables_in_file
                                        and rest_ups[-2:] != ["NOT", "VALID"]
                                    ):
                                        msg = (
                                            f"[{label}] [规则 5.4] 第 {line} 行核心大表 {full_tbl} 新增 CHECK 约束未使用 NOT VALID + VALIDATE CONSTRAINT 两步法"
                                        )
                                        if strict_large_table:
                                            problems.append(msg)
                                        else:
                                            state.warnings.append(msg)
                                elif rest_ups[:1] == ["UNIQUE"] or rest_ups[:2] == ["PRIMARY", "KEY"]:
                                    p_offset = 4 if rest_ups[:1] == ["UNIQUE"] else 5
                                    if act_idx + p_offset < len(stmt) and stmt[act_idx + p_offset].text == "(":
                                        c_inner, _ = _extract_paren_group(stmt, act_idx + p_offset)
                                        cols = _canonical_index_columns(c_inner)
                                        if full_tbl and cols:
                                            state.active_table_indexes[(full_tbl, cols)] = (
                                                label,
                                                line,
                                                con_name,
                                            )
                        else:
                            # ADD [COLUMN] [IF NOT EXISTS] <col_name> <type> ...
                            m = 1
                            if m < len(act_ups) and act_ups[m] == "COLUMN":
                                m += 1
                            if act_ups[m : m + 3] == ["IF", "NOT", "EXISTS"]:
                                m += 3
                            if m >= len(act_toks) or not act_toks[m].is_ident:
                                problems.append(
                                    f"[{label}] [规则 2.2] 第 {line} 行 ADD COLUMN 缺少字段名"
                                )
                            elif m + 1 >= len(act_toks):
                                # Rule 2.2: e.g. ALTER TABLE s.t ADD COLUMN fapiaohao;
                                problems.append(
                                    f"[{label}] [规则 2.2] 第 {line} 行语句残缺：ADD COLUMN {act_toks[m].text} 缺少字段类型定义"
                                )
                            else:
                                # Rule 5.4: Check DEFAULT <volatile_fn>()
                                for idx_d in range(m + 1, len(act_toks) - 1):
                                    if (
                                        act_toks[idx_d].upper == "DEFAULT"
                                        and act_toks[idx_d + 1].upper in VOLATILE_DEFAULT_FUNCS
                                    ):
                                        problems.append(
                                            f"[{label}] [规则 5.4] 第 {act_toks[idx_d].line} 行严禁在 ADD COLUMN 中使用 VOLATILE 函数默认值 {act_toks[idx_d + 1].text}()"
                                        )
                                        break

                    elif a0 == "DROP" and len(act_ups) >= 2 and act_ups[1] == "CONSTRAINT":
                        m = 2
                        if act_ups[m : m + 2] == ["IF", "EXISTS"]:
                            m += 2
                        if m < len(act_toks) and act_toks[m].is_ident:
                            cname = act_toks[m].text.lower()
                            for tbl_cols, meta in list(state.active_table_indexes.items()):
                                if tbl_cols[0] == full_tbl and meta[2] == cname:
                                    state.active_table_indexes.pop(tbl_cols, None)

                    elif a0 == "ALTER":
                        # ALTER [COLUMN] <col> [SET DATA] TYPE <type> ...
                        m = 1
                        if m < len(act_ups) and act_ups[m] == "COLUMN":
                            m += 1
                        if m < len(act_toks) and act_toks[m].is_ident:
                            col_name = act_toks[m].text.lower()
                            m += 1
                            if act_ups[m : m + 2] == ["SET", "DATA"]:
                                m += 2
                            if m < len(act_ups) and act_ups[m] == "TYPE":
                                # Rule 2.4 & 6.3.2: Forbid mixing NOT NULL / DEFAULT in same ALTER COLUMN ... TYPE clause
                                tail_ups = act_ups[m + 1 :]
                                if "DEFAULT" in tail_ups or (
                                    "NULL" in tail_ups
                                    and ("NOT" in tail_ups or "SET" in tail_ups or "DROP" in tail_ups)
                                ):
                                    problems.append(
                                        f"[{label}] [规则 2.4 / 6.3.2] 第 {line} 行严禁在 ALTER COLUMN {col_name} TYPE 同句混写 NOT NULL 或 DEFAULT，请拆分为独立 ALTER COLUMN 语句"
                                    )
                                # Rule 6.3.3: Forbid altering the same schema.table.column TYPE twice in same batch
                                if full_tbl:
                                    col_key = (full_tbl, col_name)
                                    prev_alt = state.altered_column_types.get(col_key)
                                    if prev_alt is not None:
                                        problems.append(
                                            f"[{label}] [规则 6.3.3] 第 {line} 行同一批次严禁对同一字段 {full_tbl}.{col_name} 重复修改多次类型（前序位于 {prev_alt[0]} 第 {prev_alt[1]} 行）"
                                        )
                                    else:
                                        state.altered_column_types[col_key] = (label, line)

        # COMMENT ON ... (Rule 5.3)
        if head == "COMMENT" and len(ups) >= 3 and ups[1] == "ON":
            ckind = ups[2]
            if ckind == "COLUMN":
                parts, _, tline = _read_qualified_name(stmt, 3)
                _require_qualified_obj(parts, tline, label, "COMMENT ON COLUMN", problems, expected_parts=3)
            elif ckind == "CONSTRAINT":
                # COMMENT ON CONSTRAINT <con> ON [DOMAIN] <schema.table> IS ...
                on_pos = next((p for p in range(4, len(ups)) if ups[p] == "ON"), None)
                if on_pos is not None:
                    qpos = on_pos + 1
                    if qpos < len(ups) and ups[qpos] == "DOMAIN":
                        qpos += 1
                    parts, _, tline = _read_qualified_name(stmt, qpos)
                    _require_qualified_obj(parts, tline, label, "COMMENT ON CONSTRAINT", problems)
            elif ckind == "MATERIALIZED" and len(ups) >= 4 and ups[3] == "VIEW":
                parts, _, tline = _read_qualified_name(stmt, 4)
                _require_qualified_obj(parts, tline, label, "COMMENT ON MATERIALIZED VIEW", problems)
            elif ckind in ("TABLE", "VIEW", "INDEX", "SEQUENCE", "TYPE", "DOMAIN", "FUNCTION", "PROCEDURE"):
                parts, _, tline = _read_qualified_name(stmt, 3)
                _require_qualified_obj(parts, tline, label, f"COMMENT ON {ckind}", problems)

        # GRANT / REVOKE ... ON ... (Rule 5.3)
        if head in ("GRANT", "REVOKE"):
            on_pos = next((p for p in range(1, len(ups)) if ups[p] == "ON"), None)
            if on_pos is not None and on_pos + 1 < len(ups):
                after_on = ups[on_pos + 1]
                if after_on in ("SCHEMA", "DATABASE", "TABLESPACE", "ROLE", "PARAMETER"):
                    pass  # Schema/global grant has no schema.object
                elif ups[on_pos + 1 : on_pos + 5] == ["ALL", "TABLES", "IN", "SCHEMA"] or (
                    ups[on_pos + 1 : on_pos + 5] == ["ALL", "SEQUENCES", "IN", "SCHEMA"]
                    or ups[on_pos + 1 : on_pos + 5] == ["ALL", "FUNCTIONS", "IN", "SCHEMA"]
                ):
                    pass
                else:
                    m = on_pos + 1
                    if m < len(ups) and ups[m] in (
                        "TABLE",
                        "SEQUENCE",
                        "FUNCTION",
                        "PROCEDURE",
                        "ROUTINE",
                        "TYPE",
                        "DOMAIN",
                    ):
                        m += 1
                    stop_kw = "TO" if head == "GRANT" else "FROM"
                    while m < len(stmt) and stmt[m].upper != stop_kw:
                        parts, next_m, tline = _read_qualified_name(stmt, m)
                        if not parts:
                            break
                        _require_qualified_obj(parts, tline, label, f"{head} ON", problems)
                        # Skip optional function arg types (...)
                        if next_m < len(stmt) and stmt[next_m].text == "(":
                            _, next_m = _extract_paren_group(stmt, next_m)
                        m = next_m
                        if m < len(stmt) and stmt[m].text == ",":
                            m += 1
                        else:
                            break

        # Query-level bare object & dialect scan (FROM / JOIN / REFERENCES / subqueries)
        _check_bare_objects_in_queries(stmt, label, problems)

        # Rule 7.1: Strict <=20-digit pure numeric ID hard gate on target master-data tables
        if head in ("INSERT", "UPDATE"):
            _check_numeric_id_rules(stmt, label, problems)

    # Rule 3.3: Unclosed BEGIN at EOF
    if in_tx:
        problems.append(
            f"[{label}] [规则 3.3] 第 {tx_start_line} 行开启了事务 BEGIN 但到文件末尾未闭合（缺少 COMMIT/ROLLBACK）"
        )

    # Rule 6.4: Verify every DROP [MATERIALIZED] VIEW is immediately followed by CREATE [MATERIALIZED] VIEW of exact same schema.view
    for drop_idx, drop_line, vname, is_mat in pending_drop_views:
        ok_adjacent = False
        if drop_idx + 1 < len(stmts):
            nxt = stmts[drop_idx + 1]
            nups = [t.upper for t in nxt[:7]]
            j = -1
            nxt_mat = False
            if nups[:2] == ["CREATE", "VIEW"]:
                j = 2
            elif nups[:3] == ["CREATE", "MATERIALIZED", "VIEW"]:
                j = 3
                nxt_mat = True
            elif nups[:4] == ["CREATE", "OR", "REPLACE", "VIEW"]:
                j = 4
            elif nups[:5] == ["CREATE", "OR", "REPLACE", "MATERIALIZED", "VIEW"]:
                j = 5
                nxt_mat = True
            if j != -1 and nxt_mat == is_mat:
                if nxt[j : j + 3] and [t.upper for t in nxt[j : j + 3]] == ["IF", "NOT", "EXISTS"]:
                    j += 3
                cparts, _, _ = _read_qualified_name(nxt, j)
                if ".".join(cparts) == vname:
                    ok_adjacent = True
        if not ok_adjacent:
            later = created_views_lines.get(vname)
            if later:
                create_lines = ", ".join(str(ln) for _, ln in later)
                problems.append(
                    f"[{label}] [规则 6.4] 第 {drop_line} 行 DROP VIEW {vname} 与对应的 CREATE VIEW（第 {create_lines} 行）未紧邻编写，中间严禁插入其他语句"
                )
            elif not allow_standalone_drop_view:
                problems.append(
                    f"[{label}] [规则 6.4] 第 {drop_line} 行 DROP VIEW {vname} 后未紧邻同一视图的 CREATE VIEW（若确属永久下线废弃视图且不重建，请在脚本注释注明 -- allow-standalone-drop-view）"
                )

    return problems


def validate_filename(path: pathlib.Path, *, strict_release_name: bool = False) -> list[str]:
    problems: list[str] = []
    name = path.name
    if len(name) > 255:
        problems.append(f"[{path}] [规则 1.1] 文件名长度超过 255 字符上限（当前 {len(name)}）")
    if any(ord(c) < 32 for c in name) or "/" in name or "\\" in name:
        problems.append(f"[{path}] [规则 1.1] 文件名包含非法路径或控制字符")
    if name.lower().endswith(".sql.txt"):
        problems.append(
            f"[{path}] [规则 1.1] 文件扩展名错误（{name}），必须以 .sql 结尾"
        )
        return problems

    must_check_release_fmt = (
        strict_release_name
        or "__" in name
        or bool(VERSION_LIKE_PREFIX_RE.match(name))
    )
    if must_check_release_fmt:
        m = RELEASE_FILENAME_RE.match(name)
        if not m:
            problems.append(
                f"[{path}] [规则 1.1] 发布脚本文件名 '{name}' 不符合标准三段格式 '版本号__序号__schema名.sql'（双下划线分隔，版本号<=64字符，schema名全小写合法标识符）"
            )
    return problems


def check_text(
    text: str,
    label: str,
    strict_pointer: bool = False,
    *,
    is_field_mode: bool = True,
    allow_function: bool = False,
    strict_large_table: bool = False,
    batch_state: BatchState | None = None,
) -> list[str]:
    problems: list[str] = []

    if "\x00" in text:
        problems.append(f"[{label}] [规则 1.3] 包含非法空字节 \\x00")
        text = text.replace("\x00", "")

    if text.startswith("\ufeff"):
        text = text[1:]

    if is_field_mode and len(text) > MAX_CHARS:
        problems.append(
            f"[{label}] 超过云效「数据变更」字段上限 {MAX_CHARS} 字符（当前 {len(text)}）：无法内联，字段里只能写"
            f"「存在脚本，脚本在附件」（或「超过字段上限 + 摘要 + 附件名」），并在评论说明原因"
        )

    stripped = text.strip()
    if not stripped:
        if not is_field_mode:
            problems.append(f"[{label}] [规则 1.2] 禁止提交空白 SQL 文件")
        return problems

    if is_field_mode and stripped in NONE_PLACEHOLDERS:
        problems.append(
            f"[{label}] 无数据库变更时云效「数据变更」字段必须留空，禁止填写“{stripped}”"
        )
        return problems

    if is_field_mode and re.match(r"^\s*存在脚本[，,]?\s*脚本在附件\s*$", stripped):
        # Documented exact >16,000 cap fallback text in field-writeback-rules.md
        return problems

    tokens, lex_problems = tokenize_sql(text, label)
    problems.extend(lex_problems)

    if not tokens:
        if is_field_mode and bool(OVER_CAP_NOTE_RE.search(stripped) and POINTER_RE.search(stripped)):
            return problems
        if is_field_mode and (POINTER_RE.search(stripped) or strict_pointer):
            problems.append(
                f"[{label}] 字段/文本只是指针（提到 .sql 或「见附件」）但没有任何可执行 SQL："
                f"必须把脚本正文写进「数据变更」字段"
            )
        else:
            problems.append(
                f"[{label}] [规则 1.2] 剔除注释与空白后没有任何可执行 SQL 语句（禁止提交纯注释脚本或备注文字）"
            )
        return problems

    # Check if text has no real SQL starter (e.g., plain prose note in field)
    sql_starters = {
        "ALTER",
        "INSERT",
        "UPDATE",
        "DELETE",
        "CREATE",
        "COMMENT",
        "GRANT",
        "REVOKE",
        "SELECT",
        "TRUNCATE",
        "DROP",
        "WITH",
        "SET",
        "RESET",
        "ANALYZE",
        "VACUUM",
        "REINDEX",
        "COPY",
        "BEGIN",
        "START",
        "COMMIT",
        "ROLLBACK",
        "SAVEPOINT",
        "PREPARE",
        "RELEASE",
        "DO",
        "EXECUTE",
    }
    if tokens[0].upper not in sql_starters:
        if is_field_mode and bool(OVER_CAP_NOTE_RE.search(stripped) and POINTER_RE.search(stripped)):
            return problems
        if is_field_mode and (POINTER_RE.search(stripped) or strict_pointer):
            problems.append(
                f"[{label}] 字段/文本只是指针（提到 .sql 或「见附件」）但没有任何可执行 SQL："
                f"必须把脚本正文写进「数据变更」字段"
            )
        else:
            problems.append(
                f"[{label}] [规则 1.2 / 2.2] 第 {tokens[0].line} 行起始内容不是合法的 PostgreSQL 语句（{tokens[0].text[:40]}）：禁止写入非 SQL 备注文字"
            )
        return problems

    stmts, split_problems = split_statements(tokens, label)
    problems.extend(split_problems)
    problems.extend(
        analyze_statements(
            stmts,
            label,
            text,
            allow_function=allow_function,
            strict_large_table=strict_large_table,
            batch_state=batch_state,
        )
    )
    return problems


def check_file(
    path: pathlib.Path,
    strict_pointer: bool = False,
    *,
    strict_release_name: bool = False,
    allow_function: bool = False,
    strict_large_table: bool = False,
    batch_state: BatchState | None = None,
) -> list[str]:
    if not path.exists():
        return [f"[{path}] 文件不存在"]
    if not path.is_file():
        return [f"[{path}] 不是普通文件"]

    problems = validate_filename(path, strict_release_name=strict_release_name)
    raw = path.read_bytes()
    size = len(raw)

    if size == 0:
        problems.append(f"[{path}] [规则 1.2] 禁止提交空白 SQL 文件（0 字节）")
        return problems

    if size > MAX_FILE_BYTES:
        problems.append(
            f"[{path}] [规则 1.3] 单文件体积超过 50MB 上限（当前 {size / (1024 * 1024):.2f} MB）"
        )
        return problems

    if batch_state is not None:
        batch_state.file_count += 1
        batch_state.total_bytes += size
        if batch_state.file_count > MAX_BATCH_FILES:
            problems.append(
                f"[{path}] [规则 1.3] 单批次 SQL 文件数量超过 {MAX_BATCH_FILES} 个上限"
            )
        if batch_state.total_bytes > MAX_FILE_BYTES:
            problems.append(
                f"[{path}] [规则 1.3] 单批次 SQL 文件总大小超过 50MB 上限"
            )
        prev_path = batch_state.seen_filenames.get(path.name)
        if prev_path is not None and str(path.resolve()) != prev_path:
            problems.append(
                f"[{path}] [规则 1.3] 同批次不同目录下存在重名 SQL 文件 '{path.name}'（前序：{prev_path}）"
            )
        else:
            batch_state.seen_filenames[path.name] = str(path.resolve())

    if b"\x00" in raw:
        problems.append(f"[{path}] [规则 1.3] 文件包含空字节 \\x00")
        return problems

    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        problems.append(
            f"[{path}] [规则 1.3] 文件非合法 UTF-8 编码（字节偏移 {exc.start} 解码失败，严禁使用 GBK/GB18030）"
        )
        return problems

    problems.extend(
        check_text(
            text,
            str(path),
            strict_pointer,
            is_field_mode=False,
            allow_function=allow_function,
            strict_large_table=strict_large_table,
            batch_state=batch_state,
        )
    )
    return problems


def _resolve_mcp_helper() -> pathlib.Path | None:
    for p in MCP_HELPER_CANDIDATES:
        if p.exists():
            return p
    return None


def load_mcp():
    helper = _resolve_mcp_helper()
    if helper is None:
        raise FileNotFoundError("找不到云效 MCP 辅助脚本 comment_yunxiao.py")
    spec = importlib.util.spec_from_file_location("cm", helper)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    cfg = mod.load_dfhis_config()
    client = mod.YunxiaoMcp(cfg["yunxiaoMcpUrl"], cfg["yunxiaoAccessToken"], 120)
    client.initialize()
    return mod, client


def mcp_call(client, name, args, rid=3):
    raw = client.call_tool(name, args, rid)
    res = raw.get("result", raw)
    content = res.get("content") if isinstance(res, dict) else None
    txt = (
        "\n".join(i.get("text", "") for i in content)
        if content
        else json.dumps(res, ensure_ascii=False)
    )
    try:
        return json.loads(txt)
    except Exception:
        return {"raw_text": txt}


def check_work_item(
    serial: str,
    *,
    allow_function: bool = False,
    strict_large_table: bool = False,
    batch_state: BatchState | None = None,
) -> list[str]:
    if _resolve_mcp_helper() is None:
        return [f"找不到云效 MCP 辅助脚本：{MCP_HELPER_CANDIDATES[0]}"]
    mod, client = load_mcp()
    cfg = mod.load_dfhis_config()
    root = pathlib.Path(cfg.get("archiveWorkspacePath") or pathlib.Path.home() / "workspace/yunxiao")
    raw_path = root / serial / "raw.json"
    wid = ""
    if raw_path.exists():
        raw = json.loads(raw_path.read_text(encoding="utf-8"))
        wid = raw.get("id") or (raw.get("workitem") or {}).get("id") or ""
    if not wid:
        return [f"{serial}: 本地归档 {raw_path} 不存在或无 id；先跑 run_direct_archive.py {serial}"]
    it = mcp_call(client, "get_work_item", {"organizationId": ORG, "workItemId": wid})
    fields = {f.get("fieldName"): f for f in (it.get("customFieldValues") or [])}
    problems: list[str] = []
    att = mcp_call(client, "list_workitem_attachments", {"organizationId": ORG, "workItemId": wid})
    res = att if isinstance(att, list) else (att.get("attachments") or att.get("items") or [])
    sqls = [a for a in (res or []) if str(a.get("fileName") or "").lower().endswith(".sql")]
    if "数据变更" not in fields:
        problems.append(
            f"{serial}: 该工作项类型（{(it.get('workitemType') or {}).get('name')}）没有「数据变更」字段 -> "
            f"把脚本正文贴到评论里，并在评论说明原因"
        )
        return problems
    text = "\n".join(str(v.get("displayValue") or "") for v in (fields["数据变更"].get("values") or []))
    if not text.strip() and sqls:
        problems.append(
            f"{serial}: 「数据变更」字段为空但挂了 .sql 附件（{[a.get('fileName') for a in sqls]}）-> 正文必须进字段"
        )
    elif text.strip():
        problems.extend(
            check_text(
                text,
                f"{serial} 数据变更字段",
                is_field_mode=True,
                allow_function=allow_function,
                strict_large_table=strict_large_table,
                batch_state=batch_state,
            )
        )
    return problems


def run_selftest() -> dict[str, object]:
    """Built-in regression suite covering CloudHIS SQL rules 1.1 ~ 6.4, Rule 7.1, and Yunxiao field rules."""
    import tempfile

    valid_cases = [
        ("rule_1_2", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN IF NOT EXISTS heduibz smallint DEFAULT 0;"),
        (
            "rule_2_1_comments",
            "-- 允许在头部注释描述禁令：禁止 do $$ 与 begin/commit 包裹\n"
            "/* 多行块注释 /* 嵌套 */ 闭合 */\n"
            "COMMENT ON COLUMN df_jj_zhuyuan.zy_bingrenxx.xingming IS '患者''姓名';\n"
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN jiesuanlsh varchar(64);",
        ),
        (
            "rule_2_3_subquery",
            "UPDATE df_jj_zhuyuan.zy_feiyong1 f SET jifeibz = 0 "
            "FROM (SELECT id FROM df_jj_zhuyuan.zy_yizhu WHERE zuofeibz = 1) o WHERE f.yizhuid = o.id;",
        ),
        (
            "rule_2_4_2_5_split",
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);\n"
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh SET DEFAULT '';\n"
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh SET NOT NULL;\n"
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 RENAME COLUMN old_code TO new_code;",
        ),
        ("rule_2_6_set", "SET search_path TO df_jj_zhuyuan, public;"),
        (
            "rule_3_1_seed",
            "INSERT INTO df_zhushuju.gy_canshu (zhujianid, yingyongid, canshuid, canshuzhi) "
            "SELECT 'ID_01', '00', 'TEST_KEY', '1' "
            "WHERE NOT EXISTS (SELECT 1 FROM df_zhushuju.gy_canshu WHERE yingyongid = '00' AND canshuid = 'TEST_KEY');",
        ),
        ("rule_3_5_conc", "CREATE INDEX CONCURRENTLY idx_zy_feiyong1_brid ON df_jj_zhuyuan.zy_feiyong1 (bingrenid);"),
        (
            "rule_4_1_5_1_tmp",
            "DROP TABLE IF EXISTS df_jj_zhuyuan.tmp_duizhang_202611;\n"
            "TRUNCATE TABLE df_jj_zhuyuan.tmp_duizhang_buffer;",
        ),
        ("rule_4_3_analyze", "ANALYZE df_jj_zhuyuan.zy_feiyong1;"),
        (
            "rule_4_4_delete",
            "DELETE FROM df_jj_zhuyuan.zy_jiekou_log WHERE chuangjianrq < '2026-01-01 00:00:00' AND zhuangtai = 9;",
        ),
        (
            "rule_4_5_index",
            "CREATE INDEX idx_zy_yizhu_brid_kaidan_zf ON df_jj_zhuyuan.zy_yizhu (bingrenid, kaidanrq, zuofeibz);",
        ),
        (
            "rule_5_2_distinct_extract",
            "UPDATE df_jj_zhuyuan.zy_feiyong1 SET heduibz = 0 "
            "WHERE extract(epoch FROM jifeirq) > 0 AND trim(both ' ' FROM beizhu) <> '' AND heduibz IS DISTINCT FROM 0;",
        ),
        (
            "rule_5_4_two_step_chk",
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD CONSTRAINT chk_zy_feiyong1_je CHECK (jine >= 0) NOT VALID;\n"
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 VALIDATE CONSTRAINT chk_zy_feiyong1_je;",
        ),
        (
            "rule_6_1_drop_recreate_idx",
            "DROP INDEX IF EXISTS df_jj_zhuyuan.idx_xt_canshu_bm;\n"
            "CREATE INDEX idx_xt_canshu_bm ON df_jj_zhuyuan.xt_canshu (bianma, zhi);",
        ),
        (
            "rule_6_2_named_constraint",
            "ALTER TABLE df_jj_zhuyuan.zy_yizhu ADD CONSTRAINT chk_zy_yizhu_shuliang CHECK (shuliang > 0);\n"
            "ALTER TABLE df_jj_zhuyuan.zy_yizhu ADD CONSTRAINT uk_zy_yizhu_yizhuh UNIQUE (yizhuh);",
        ),
        (
            "rule_6_4_view_pair",
            "DROP VIEW IF EXISTS df_jj_zhuyuan.v_zy_bingren_brief;\n"
            "CREATE VIEW df_jj_zhuyuan.v_zy_bingren_brief AS SELECT id, xingming FROM df_jj_zhuyuan.zy_bingrenxx;",
        ),
        (
            "pg_catalog_verify",
            "SELECT n.nspname, c.relname, pg_catalog.format_type(a.atttypid, a.atttypmod) "
            "FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid "
            "JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = 'df_yiliaogl' AND c.relname = 'ca_qianmingxx_ylgl' AND a.attnum > 0;",
        ),
        (
            "rule_7_1_valid_numeric_and_lpad_and_placeholder",
            "INSERT INTO df_zhushuju.gy_caidan (yingyongid, caidanid, shangjicdid, gongnengid) "
            "VALUES ('820102', '8208201020000008202', '-', '8202'), "
            "('820102', '12345678901234567890', NULL, NULL);\n"
            "INSERT INTO df_zhushuju.gy_caidan (yingyongid, caidanid, shangjicdid, gongnengid) "
            "SELECT y.yingyongid, '820' || lpad(y.yingyongid, 6, '0') || lpad(g.gongnengid, 10, '0'), "
            "'-', g.gongnengid "
            "FROM df_zhushuju.gy_yingyong y JOIN df_zhushuju.gy_gongneng g ON y.xitongid = g.xitongid "
            "WHERE y.yingyongid = '820102';\n"
            "INSERT INTO df_zhushuju.gy_gongneng (xitongid, gongnengid, gongnengmc) "
            "SELECT CASE WHEN '__SYS_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__SYS_ID__' END, "
            "CASE WHEN '__FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__FUNC_ID__' END, '测试' "
            "WHERE '__FUNC_ID__' NOT LIKE '!_!_%' ESCAPE '!';\n"
            "UPDATE df_zhushuju.gy_caidan t SET caidanid = m.new_id "
            "FROM df_zhushuju.tmp_menu_map m WHERE t.caidanid = m.old_id;",
        ),
    ]

    for name, sql in valid_cases:
        probs = check_text(sql, name, is_field_mode=True)
        if probs:
            raise AssertionError(f"Valid case {name} unexpectedly failed: {probs}")

    invalid_cases = [
        ("1.2_only_comment", "-- 仅注释无可执行语句", "规则 1.2"),
        ("field_none", "无", "留空"),
        ("field_pointer", "见附件 DFHIS-32587.sql", "指针"),
        ("2.1_unclosed_quote", "COMMENT ON COLUMN df_jj_zhuyuan.zy_bingrenxx.xingming IS '患者姓名;", "规则 2.1"),
        ("2.1_unclosed_block_comment", "/* 未闭合注释\nALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN a int;", "规则 2.1"),
        ("2.2_missing_semi", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN fapiaohao varchar(64)", "规则 2.2"),
        ("2.2_fullwidth_semi", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN fapiaohao varchar(64)；", "规则 2.2"),
        ("2.2_glued_stmts", "UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'A'\nUPDATE df_jj_zhuyuan.xt_canshu SET zhi = '2' WHERE bianma = 'B';", "规则 2.2"),
        ("2.2_missing_col_type", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN fapiaohao;", "规则 2.2"),
        ("2.3_cte_with", "WITH invalid_orders AS (SELECT id FROM df_jj_zhuyuan.zy_yizhu WHERE zuofeibz = 1) UPDATE df_jj_zhuyuan.zy_feiyong1 f SET jifeibz = 0 FROM invalid_orders o WHERE f.yizhuid = o.id;", "规则 2.3"),
        ("2.4_modify", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 MODIFY shangchuanlsh varchar(100);", "规则 2.4"),
        ("2.4_change", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 CHANGE old_c new_c varchar(32);", "规则 2.4"),
        ("2.4_add_parens", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD (col_a varchar(32), col_b integer);", "规则 2.4"),
        ("2.4_type_mixed_default", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100) DEFAULT '';", "规则 2.4"),
        ("2.5_multi_alter", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN yibaolsh varchar(64), ADD COLUMN jiesuanbz smallint DEFAULT 0;", "规则 2.5"),
        ("2.6_set_from_current", "SET search_path FROM CURRENT;", "规则 2.6"),
        ("2.6_set_local", "SET LOCAL statement_timeout = '60s';", "规则 2.6"),
        ("3.1_begin_commit", "BEGIN;\nUPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'A';\nCOMMIT;", "规则 3.1"),
        ("3.3_orphan_commit", "UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'A';\nCOMMIT;", "规则 3.3"),
        ("3.4_savepoint", "SAVEPOINT sp_1;", "规则 3.4"),
        ("dfhis_do_block", "DO $$ BEGIN PERFORM 1; END $$;", "DO $$"),
        ("4.1_drop_schema", "DROP SCHEMA df_jj_temp CASCADE;", "规则 4.1"),
        ("4.2_alter_system", "ALTER SYSTEM SET work_mem = '64MB';", "规则 4.2"),
        ("4.3_vacuum_full", "VACUUM FULL df_jj_zhuyuan.zy_feiyong1;", "规则 4.3"),
        ("4.4_delete_no_where", "DELETE FROM df_jj_zhuyuan.zy_jiekou_log;", "规则 4.4"),
        ("4.4_delete_1eq1", "DELETE FROM df_jj_zhuyuan.zy_jiekou_log WHERE 1 = 1;", "规则 4.4"),
        ("4.5_partial_index", "CREATE INDEX idx_zy_yizhu_valid ON df_jj_zhuyuan.zy_yizhu (bingrenid, kaidanrq) WHERE zuofeibz = 0;", "规则 4.5"),
        ("4.6_dup_index_cols", "CREATE INDEX idx_a ON df_jj_zhuyuan.zy_feiyong1 (bingrenid, jifeirq);\nCREATE INDEX idx_b ON df_jj_zhuyuan.zy_feiyong1 (bingrenid, jifeirq);", "规则 4.6"),
        ("5.1_drop_biz_table", "DROP TABLE IF EXISTS df_jj_zhuyuan.zy_ls_data;", "规则 5.1"),
        ("5.1_truncate_cascade", "TRUNCATE TABLE df_jj_zhuyuan.tmp_a CASCADE;", "规则 5.1"),
        ("5.2_update_no_where", "UPDATE df_jj_zhuyuan.zy_feiyong1 SET heduibz = 0;", "规则 5.2"),
        ("5.2_update_weak_where", "UPDATE df_jj_zhuyuan.zy_feiyong1 SET heduibz = 0 WHERE id IS NOT NULL;", "规则 5.2"),
        ("5.3_bare_alter", "ALTER TABLE zy_feiyong1 ADD COLUMN tuiyaobz smallint DEFAULT 0;", "规则 5.3"),
        ("5.3_bare_subquery_canshu", "INSERT INTO df_zhushuju.gy_canshu (zhujianid, canshuid) SELECT '1', 'A' WHERE NOT EXISTS (SELECT 1 FROM gy_canshu WHERE canshuid = 'A');", "规则 5.3"),
        ("5.4_volatile_default", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN req_id varchar(64) DEFAULT gen_random_uuid();", "规则 5.4"),
        ("6.2_anon_constraint", "ALTER TABLE df_jj_zhuyuan.zy_yizhu ADD CHECK (shuliang > 0);", "规则 6.2"),
        ("6.3.1_drop_view_cascade", "DROP VIEW IF EXISTS df_jj_zhuyuan.v_zy_feiyong_sum CASCADE;", "规则 6.3.1"),
        ("6.3.3_dup_alter_col_type", "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(50);\nALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);", "规则 6.3.3"),
        ("6.4_drop_view_no_if_exists", "DROP VIEW df_jj_zhuyuan.v_zy_bingren_brief;\nCREATE VIEW df_jj_zhuyuan.v_zy_bingren_brief AS SELECT id FROM df_jj_zhuyuan.zy_bingrenxx;", "规则 6.4"),
        ("6.4_drop_view_non_adjacent", "DROP VIEW IF EXISTS df_jj_zhuyuan.v_a;\nDROP VIEW IF EXISTS df_jj_zhuyuan.v_b;\nCREATE VIEW df_jj_zhuyuan.v_a AS SELECT id FROM df_jj_zhuyuan.zy_bingrenxx;\nCREATE VIEW df_jj_zhuyuan.v_b AS SELECT id FROM df_jj_zhuyuan.zy_bingrenxx;", "规则 6.4"),
        ("7.1_md5_func", "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) VALUES (md5('vte-menu:820102:8202'), '-');", "规则 7.1"),
        ("7.1_md5_literal", "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) VALUES ('66cfc8cda8f56d891effebce112fdccd', '-');", "规则 7.1"),
        ("7.1_uuid_func", "INSERT INTO df_zhushuju.gy_zujian (zujianid, caidanid) VALUES (gen_random_uuid(), '8208201020000008202');", "规则 7.1"),
        ("7.1_uuid_literal", "INSERT INTO df_zhushuju.gy_zujianqx (zujianid, caidanid) VALUES ('550e8400-e29b-41d4-a716-446655440000', '8208201020000008202');", "规则 7.1"),
        ("7.1_21_digits", "INSERT INTO df_zhushuju.gy_gongneng (gongnengid) VALUES ('123456789012345678901');", "规则 7.1"),
        ("7.1_alpha_underscore", "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) VALUES ('emg_menu_qc_ops_folder', '-');", "规则 7.1"),
        ("7.1_lpad_md5_bypass", "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES ('820' || lpad(md5('x'), 16, '0'));", "规则 7.1"),
        ("7.1_overlong_concat", "UPDATE df_zhushuju.gy_caidan SET caidanid = '820' || lpad(yingyongid, 19, '0') WHERE yingyongid = '820102';", "规则 7.1"),
        ("7.1_shujuqx_gongnengid", "INSERT INTO df_zhushuju.gy_shujuqx (shujuqxid, gongnengid) VALUES ('8200000000000000001', 'emg_menu_qc_ops_folder');", "规则 7.1"),
        ("7.1_unescaped_like_guard", "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) SELECT '8208201020000008202', '__PARENT_ID__' WHERE '__PARENT_ID__' NOT LIKE '__%';", "规则 7.1"),
        ("7.1_bogus_like_guard", "INSERT INTO df_zhushuju.gy_caidan (caidanid, shangjicdid) SELECT '8208201020000008202', '__PARENT_ID__' WHERE '__PARENT_ID__' NOT LIKE 'abc%';", "规则 7.1"),
        ("7.1_concat_case_max_overflow", "UPDATE df_zhushuju.gy_caidan SET caidanid = '820' || CASE WHEN yingyongid = '820102' THEN lpad(yingyongid, 19, '0') ELSE '1' END WHERE yingyongid = '820102';", "规则 7.1"),
        ("7.1_typed_uuid_literal", "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES (uuid '550e8400-e29b-41d4-a716-446655440000');", "规则 7.1"),
        ("7.1_paren_values", "INSERT INTO df_zhushuju.gy_caidan (caidanid) (VALUES ('emg_menu_qc_ops_folder'));", "规则 7.1"),
        ("7.1_substring_from", "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES (substring('emg_menu_qc_ops_folder' FROM 1 FOR 12));", "规则 7.1"),
        ("7.1_trim_from", "INSERT INTO df_zhushuju.gy_caidan (caidanid) VALUES (trim(both ' ' FROM 'emg_menu_bad'));", "规则 7.1"),
        ("7.1_gongneng_shangjignid", "INSERT INTO df_zhushuju.gy_gongneng (gongnengid, shangjignid) VALUES ('82020001', 'emg_parent_bad');", "规则 7.1"),
        ("7.1_caidangjl_gongnengid", "INSERT INTO df_zhushuju.gy_caidangjl (caidangjlid, yingyongid, gongnengid, caidanid, shunxuhao) VALUES ('1', '820102', 'emg_gn_bad', '8208201020000008202', 1);", "规则 7.1"),
    ]

    for name, sql, expected_tag in invalid_cases:
        probs = check_text(sql, name, is_field_mode=True)
        if not probs or not any(expected_tag in p for p in probs):
            raise AssertionError(
                f"Invalid case {name} did not report expected '{expected_tag}'; got: {probs}"
            )

    # File-level checks (Rule 1.1 & Rule 1.3)
    with tempfile.TemporaryDirectory() as td:
        tdir = pathlib.Path(td)
        good_rel = tdir / "15.3_SP20__01__df_jj_zhuyuan.sql"
        good_rel.write_text(
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN IF NOT EXISTS heduibz smallint DEFAULT 0;\n",
            encoding="utf-8",
        )
        if check_file(good_rel, strict_release_name=True):
            raise AssertionError("Valid release filename failed Rule 1.1")

        bad_rel = tdir / "15.3_SP20_01_df_jj_zhuyuan.sql"
        bad_rel.write_text(
            "ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN IF NOT EXISTS heduibz smallint DEFAULT 0;\n",
            encoding="utf-8",
        )
        p_rel = check_file(bad_rel)
        if not any("规则 1.1" in p for p in p_rel):
            raise AssertionError(f"Bad release filename missed Rule 1.1: {p_rel}")

        gbk_file = tdir / "DFHIS-99999.sql"
        gbk_file.write_bytes("-- 中文注释\nSELECT 1 FROM df_zhushuju.gy_canshu;\n".encode("gbk"))
        p_gbk = check_file(gbk_file)
        if not any("规则 1.3" in p for p in p_gbk):
            raise AssertionError(f"GBK file missed Rule 1.3: {p_gbk}")

    return {
        "ok": True,
        "validCasesChecked": len(valid_cases) + 1,
        "invalidCasesChecked": len(invalid_cases) + 2,
        "rulesCovered": "1.1-1.3, 2.1-2.6, 3.1-3.5, 4.1-4.6, 5.1-5.4, 6.1-6.4, 7.1, yunxiao-field",
    }


def main(argv: Sequence[str] | None = None) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if raw_argv and raw_argv[0] == "selftest":
        as_json = "--json" in raw_argv[1:]
        res = run_selftest()
        if as_json:
            print(json.dumps(res, ensure_ascii=False))
        else:
            print(
                f"PASS: selftest passed ({res['validCasesChecked']} valid + {res['invalidCasesChecked']} invalid cases)"
            )
        return 0

    ap = argparse.ArgumentParser(description="DFHIS / CloudHIS 数据变更 SQL 强制交付与发布门禁")
    ap.add_argument("--file", action="append", default=[], help="检查指定 .sql 文件（可重复）")
    ap.add_argument("--dir", default="", help="检查目录内 sql/*.sql 或 docs/sql/*.sql")
    ap.add_argument("--field-text", default="", help="检查拟写入云效「数据变更」字段的文本")
    ap.add_argument("--work-item", action="append", default=[], help="直连云效只读检查指定工单")
    ap.add_argument("--strict-pointer", action="store_true", help="提及 .sql 但无可执行语句一律拦截")
    ap.add_argument(
        "--release-file",
        "--strict-filename",
        dest="strict_release_name",
        action="store_true",
        help="强制所有输入文件满足规则 1.1 标准命名 版本号__序号__schema名.sql",
    )
    ap.add_argument(
        "--allow-function",
        action="store_true",
        help="纯数据库函数/存储过程交付例外（仍强制检查引号闭合与 schema.object）",
    )
    ap.add_argument(
        "--strict-large-table",
        action="store_true",
        help="将规则 5.4 核心大表非 CONCURRENTLY 建索引与非 NOT VALID 约束升级为硬拦截",
    )
    ap.add_argument("--selftest", action="store_true", help="运行内置规则回归自测")
    ap.add_argument("--json", action="store_true", help="输出 JSON 结构化结果")
    args = ap.parse_args(raw_argv)

    if args.selftest:
        res = run_selftest()
        if args.json:
            print(json.dumps(res, ensure_ascii=False))
        else:
            print(
                f"PASS: selftest passed ({res['validCasesChecked']} valid + {res['invalidCasesChecked']} invalid cases)"
            )
        return 0

    if not (args.file or args.dir or args.field_text or args.work_item):
        print(
            "至少给一个：--file / --dir / --field-text / --work-item / selftest",
            file=sys.stderr,
        )
        return 2

    batch_state = BatchState()
    problems: list[str] = []

    for f in args.file:
        problems += check_file(
            pathlib.Path(f),
            args.strict_pointer,
            strict_release_name=args.strict_release_name,
            allow_function=args.allow_function,
            strict_large_table=args.strict_large_table,
            batch_state=batch_state,
        )
    if args.dir:
        d = pathlib.Path(args.dir)
        seen: set[pathlib.Path] = set()
        for pattern in ("sql/*.sql", "docs/sql/*.sql", "*/sql/*.sql", "docs/sql/**/*.sql"):
            for p in sorted(d.glob(pattern)):
                rp = p.resolve()
                if rp in seen:
                    continue
                seen.add(rp)
                problems += check_file(
                    p,
                    args.strict_pointer,
                    strict_release_name=args.strict_release_name,
                    allow_function=args.allow_function,
                    strict_large_table=args.strict_large_table,
                    batch_state=batch_state,
                )
        if not seen and not args.json:
            print(
                f"note: {d} 下没有找到 sql/*.sql 或 docs/sql/*.sql（纯前端/无库表变更需求可忽略）",
                file=sys.stderr,
            )
    if args.field_text:
        problems += check_text(
            args.field_text,
            "field-text",
            args.strict_pointer,
            is_field_mode=True,
            allow_function=args.allow_function,
            strict_large_table=args.strict_large_table,
            batch_state=batch_state,
        )
    for serial in args.work_item:
        problems += check_work_item(
            serial,
            allow_function=args.allow_function,
            strict_large_table=args.strict_large_table,
            batch_state=batch_state,
        )

    if args.json:
        print(
            json.dumps(
                {
                    "ok": len(problems) == 0,
                    "problemCount": len(problems),
                    "problems": problems,
                    "warnings": batch_state.warnings,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 1 if problems else 0

    for w in batch_state.warnings:
        print(f"WARN: {w}", file=sys.stderr)

    if problems:
        print(
            f"FAIL: 命中 {len(problems)} 项 SQL 规范拦截问题（交付/发版前必须全部修复，参照 references/sql-release-developer-rules.md）："
        )
        for p in problems:
            print("  -", p)
        return 1
    print(
        "PASS: SQL 变更符合 CloudHIS 平台拦截规范（1.1~6.4）、主数据 ID 硬门禁（7.1）与云效数据变更规范（静态门禁通过，不等同于运行期 PostgreSQL 执行验证）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""DFHIS / CloudHIS「数据变更」SQL 强制交付与发布门禁。

强制对齐《PostgreSQL 数据库变更 SQL 编写与平台拦截规范（研发参照版）》
（references/sql-release-developer-rules.md，规则 1.1 ~ 6.4）及云效「数据变更」字段规范。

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
  七、云效「数据变更」字段规范
    - 字段上限 <= 16,000 字符；禁止只写“见附件/xxx.sql”指针（超长例外须写明超过字段上限+摘要+附件名）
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
    """Built-in regression suite covering CloudHIS SQL rules 1.1 ~ 6.4 and Yunxiao field rules."""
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
        "rulesCovered": "1.1-1.3, 2.1-2.6, 3.1-3.5, 4.1-4.6, 5.1-5.4, 6.1-6.4, yunxiao-field",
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
        "PASS: SQL 变更符合 CloudHIS 平台拦截规范（1.1~6.4）与云效数据变更规范（可直接执行）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

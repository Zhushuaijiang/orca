#!/usr/bin/env python3
"""Turnkey Seata 1.4.x Orphan Global Lock SQL Renderer, Log Parser & Ephemeral PG Verifier.

Subcommands:
  render          Generate schema-qualified SEATA_READONLY_DIAG.sql & SEATA_CLEANUP_PLAN.sql
                  with zero hardcoded schema/date drift.
  parse-lock-log  Parse `LockConflictException: get global lock fail ... lockKeys:...` lines
                  (handles exact 9-char `lockKeys:` prefix and comma-separated multi-PKs).
  verify-pg       Boot an isolated temporary PostgreSQL instance under /private/tmp, apply
                  Seata 1.4.2 DDL in target schema, seed synthetic orphan locks + live tx,
                  and verify ROLLBACK safety, COMMIT accuracy, post-check=0, and 4-line restore.
  selftest        Fast offline self-test of SQL rendering, statement guards, PS probe, and parser.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(SCRIPT_DIR)
PSCHECK_PATH = os.path.expanduser('~/.agents/skills/todesk-remote-terminal/scripts/pscheck.py')

SEATA_142_PG_DDL_TEMPLATE = """
CREATE SCHEMA IF NOT EXISTS {schema};

CREATE TABLE IF NOT EXISTS {schema}.global_table (
    xid VARCHAR(128) NOT NULL,
    transaction_id BIGINT,
    status SMALLINT NOT NULL,
    application_id VARCHAR(32),
    transaction_service_group VARCHAR(32),
    transaction_name VARCHAR(128),
    timeout INT,
    begin_time BIGINT,
    application_data VARCHAR(2000),
    gmt_create TIMESTAMP(0),
    gmt_modified TIMESTAMP(0),
    CONSTRAINT pk_global_table PRIMARY KEY (xid)
);

CREATE TABLE IF NOT EXISTS {schema}.branch_table (
    branch_id BIGINT NOT NULL,
    xid VARCHAR(128) NOT NULL,
    transaction_id BIGINT,
    resource_group_id VARCHAR(32),
    resource_id VARCHAR(256),
    branch_type VARCHAR(8),
    status SMALLINT,
    client_id VARCHAR(64),
    application_data VARCHAR(2000),
    gmt_create TIMESTAMP(6),
    gmt_modified TIMESTAMP(6),
    CONSTRAINT pk_branch_table PRIMARY KEY (branch_id)
);

CREATE TABLE IF NOT EXISTS {schema}.lock_table (
    row_key VARCHAR(128) NOT NULL,
    xid VARCHAR(128),
    transaction_id BIGINT,
    branch_id BIGINT NOT NULL,
    resource_id VARCHAR(256),
    table_name VARCHAR(32),
    pk VARCHAR(36),
    gmt_create TIMESTAMP,
    gmt_modified TIMESTAMP,
    CONSTRAINT pk_lock_table PRIMARY KEY (row_key)
);
CREATE INDEX IF NOT EXISTS idx_branch_id ON {schema}.lock_table (branch_id);
"""

READONLY_DIAG_TPL = """-- =====================================================================================
-- Seata 残留事务与孤儿全局锁【只读排查脚本】（全部为 SELECT，不修改任何数据）
-- 目标库：{db_name} ｜ 目标模式：{schema}. ｜ 故障截止时间：{cutoff} ｜ 备份后缀：{date_tag}
-- 执行方式：按顺序逐条执行，将完整结果发回开发核对；清理完成后复查第 1、2、6 条确认归零。
-- =====================================================================================

-- 0. 核验三张表所在模式（预期都在 {schema} 模式）
select table_schema, table_name
from information_schema.tables
where table_name in ('global_table', 'branch_table', 'lock_table')
order by table_schema, table_name;

-- 1. 全局事务总览（状态码：1进行中 2提交中 3提交重试 4回滚中 5回滚重试 6超时回滚 7超时回滚重试 8异步提交）
select to_char(to_timestamp(begin_time / 1000.0) at time zone 'Asia/Shanghai', 'yyyy-mm-dd')      as "开启日期",
       status                                                                                     as "状态码",
       application_id                                                                             as "发起应用",
       count(*)                                                                                   as "事务数",
       min(to_char(to_timestamp(begin_time / 1000.0) at time zone 'Asia/Shanghai', 'hh24:mi:ss')) as "最早开启",
       max(to_char(to_timestamp(begin_time / 1000.0) at time zone 'Asia/Shanghai', 'hh24:mi:ss')) as "最晚开启"
from {schema}.global_table
group by 1, 2, 3
order by 1, 2, 3;

-- 2. 锁表总览（孤儿锁 = global_table 已无对应 xid，协调器永远不会自动释放；gmt_create 常为容器 UTC）
select to_char(l.gmt_create, 'yyyy-mm-dd')       as "加锁日期",
       l.resource_id                             as "数据源",
       l.table_name                              as "被锁的表",
       count(*)                                  as "锁行数",
       count(distinct l.xid)                     as "持锁事务数",
       count(distinct l.pk)                      as "被锁记录数",
       count(*) filter (where g.xid is null)     as "孤儿锁行数"
from {schema}.lock_table l
left join {schema}.global_table g on g.xid = l.xid
group by 1, 2, 3
order by 1, 2, 3;

-- 3. 截止时间前仍留在表里的残留全局事务明细
select xid                                                                                          as "事务号",
       application_id                                                                               as "发起应用",
       status                                                                                       as "状态码",
       to_char(to_timestamp(begin_time / 1000.0) at time zone 'Asia/Shanghai', 'mm-dd hh24:mi:ss') as "开启时间",
       to_char(gmt_modified, 'mm-dd hh24:mi:ss')                                                    as "最后变更",
       timeout                                                                                      as "超时毫秒",
       transaction_name                                                                             as "事务名"
from {schema}.global_table
where begin_time < extract(epoch from timestamptz '{cutoff}') * 1000
order by begin_time;

-- 4. 孤儿分支明细（global_table 已删、branch_table 残留；状态码 0 表示登记落库后未收到一阶段回执）
select b.xid                                      as "事务号",
       b.branch_id                                as "分支号",
       b.branch_type                              as "分支类型",
       b.status                                   as "分支状态码",
       b.resource_id                              as "数据源",
       b.client_id                                as "客户端",
       to_char(b.gmt_create, 'mm-dd hh24:mi:ss')  as "注册时间"
from {schema}.branch_table b
left join {schema}.global_table g on g.xid = b.xid
where g.xid is null
order by b.gmt_create, b.xid, b.branch_id;

-- 5. 残留锁逐行明细（被锁记录ID即业务表主键，如检验申请单ID）
select l.table_name                                                                                 as "被锁的表",
       l.pk                                                                                         as "被锁记录ID",
       l.xid                                                                                        as "持锁事务号",
       l.branch_id                                                                                  as "分支号",
       g.application_id                                                                             as "发起应用",
       g.status                                                                                     as "全局状态码",
       to_char(to_timestamp(g.begin_time / 1000.0) at time zone 'Asia/Shanghai', 'mm-dd hh24:mi:ss') as "事务开启时间",
       to_char(l.gmt_create, 'mm-dd hh24:mi:ss')                                                    as "加锁时间"
from {schema}.lock_table l
left join {schema}.global_table g on g.xid = l.xid
where g.xid is null
   or g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000
order by l.table_name, l.gmt_create, l.pk;

-- 6. 清理范围汇总（与 SEATA_CLEANUP_PLAN.sql 第 0 步第 3 条、第 5a 步完全同口径；清理后前五列应全为 0）
with res as (
    select l.*
    from {schema}.lock_table l
    left join {schema}.global_table g on g.xid = l.xid
    where g.xid is null
       or g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000
)
select (select count(*) from res)               as "将删除锁行数",
       (select count(distinct xid) from res)    as "涉及事务数",
       (select count(*) from {schema}.branch_table b
          join {schema}.global_table g on g.xid = b.xid
         where g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000) as "将删除分支行数",
       (select count(*) from {schema}.branch_table b
          join (select distinct xid from res where xid is not null) t on t.xid = b.xid
          left join {schema}.global_table g on g.xid = b.xid
         where g.xid is null)                                                                  as "将删除孤儿分支行数",
       (select count(*) from {schema}.global_table g
         where g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000) as "将删除事务行数",
       (select count(*) from {schema}.branch_table b
          left join {schema}.global_table g on g.xid = b.xid
         where g.xid is null)                                                                  as "孤儿分支总数";
"""

CLEANUP_PLAN_TPL = """-- =====================================================================================
-- Seata 孤儿全局锁与残留事务【事务内备份 + 核对 + 清理脚本】
-- 目标库：{db_name} ｜ 目标模式：{schema}. ｜ 故障截止时间：{cutoff} ｜ 备份后缀：{date_tag}
-- 预期孤儿锁参考值：{expected_note}
--
-- 【执行铁律】
--   1. 先跑【第 0 步】三条只读检查；权限前四列有一项为 false 或范围不符 → 立即停止反馈开发。
--   2. 将数据库客户端事务模式从“自动提交”切为“手动事务”，从 begin; 起逐条执行。
--   3. 第 5a/5b 核对表、第 6～9 步影响行数、第 10 步残留检查(=0)全部吻合 → 手工输入 commit;
--      任何一处不符或报 already exists / 权限拒绝 → 立即手工输入 rollback;（数据零改动）。
--   4. 本脚本故意把末尾 commit; 注释掉，防止整段误提交；清锁直接生效，无需重启协调器。
-- =====================================================================================

-- =====================================================================================
-- 第 0 步（只读预检，在 begin 之前执行）
-- =====================================================================================

-- (1) 范围复查
select (select count(*) from {schema}.global_table)  as "事务表总行数",
       (select count(*) from {schema}.lock_table l
          left join {schema}.global_table g on g.xid = l.xid
         where g.xid is null)                        as "孤儿锁行数";

-- (2) 权限预检（前四列必须全部为 true 才允许继续）
select has_schema_privilege(current_user, '{schema}', 'CREATE')             as "{schema}模式可建备份表",
       has_table_privilege(current_user, '{schema}.lock_table', 'DELETE')   as "锁表可删除",
       has_table_privilege(current_user, '{schema}.branch_table', 'DELETE') as "分支表可删除",
       has_table_privilege(current_user, '{schema}.global_table', 'DELETE') as "事务表可删除",
       has_schema_privilege(current_user, 'public', 'CREATE')               as "public模式可建表(备查)";

-- (3) 清理前基线汇总（后面第 5a 步五列必须与此处前五列逐列相等）
with res as (
    select l.*
    from {schema}.lock_table l
    left join {schema}.global_table g on g.xid = l.xid
    where g.xid is null
       or g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000
)
select (select count(*) from res)               as "将删除锁行数",
       (select count(distinct xid) from res)    as "涉及事务数",
       (select count(*) from {schema}.branch_table b
          join {schema}.global_table g on g.xid = b.xid
         where g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000) as "将删除分支行数",
       (select count(*) from {schema}.branch_table b
          join (select distinct xid from res where xid is not null) t on t.xid = b.xid
          left join {schema}.global_table g on g.xid = b.xid
         where g.xid is null)                                                                  as "将删除孤儿分支行数",
       (select count(*) from {schema}.global_table g
         where g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000) as "将删除事务行数",
       (select count(*) from {schema}.branch_table b
          left join {schema}.global_table g on g.xid = b.xid
         where g.xid is null)                                                                  as "孤儿分支总数";

-- =====================================================================================
-- 切换客户端为“手动事务”后，从这里逐条执行
-- =====================================================================================
begin;

-- 1. 备份目标锁行（孤儿锁 + 截止时间前开启的残留事务所持锁）
create table {schema}.lock_table_bak_{date_tag} as
select l.*
from {schema}.lock_table l
left join {schema}.global_table g on g.xid = l.xid
where g.xid is null
   or g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000;

-- 2. 备份仍在登记的残留事务分支
create table {schema}.branch_table_bak_{date_tag} as
select b.*
from {schema}.branch_table b
join {schema}.global_table g on g.xid = b.xid
where g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000;

-- 3. 备份上述孤儿锁关联事务的孤儿分支（不碰在途正常分支，也不扩大到无锁孤儿分支）
create table {schema}.branch_table_orphan_bak_{date_tag} as
select b.*
from {schema}.branch_table b
join (select distinct xid from {schema}.lock_table_bak_{date_tag} where xid is not null) t on t.xid = b.xid
left join {schema}.global_table g on g.xid = b.xid
where g.xid is null;

-- 4. 备份仍在登记的残留全局事务
create table {schema}.global_table_bak_{date_tag} as
select g.*
from {schema}.global_table g
where g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000;

-- 5a.【核对点 1】必须与第 0 步第 (3) 条前五列逐列相同，否则 rollback;
select (select count(*) from {schema}.lock_table_bak_{date_tag})          as "将删除锁行数",
       (select count(distinct xid) from {schema}.lock_table_bak_{date_tag}) as "涉及事务数",
       (select count(*) from {schema}.branch_table_bak_{date_tag})        as "将删除分支行数",
       (select count(*) from {schema}.branch_table_orphan_bak_{date_tag}) as "将删除孤儿分支行数",
       (select count(*) from {schema}.global_table_bak_{date_tag})        as "将删除事务行数";

-- 5b.【核对点 2】按“被锁的表 + 加锁日期”核对分布；若混入当天正常业务日期的孤儿锁 → 立即 rollback;
select l.table_name                        as "被锁的表",
       to_char(l.gmt_create, 'yyyy-mm-dd') as "加锁日期",
       count(*)                            as "锁行数",
       count(distinct l.xid)               as "事务数"
from {schema}.lock_table_bak_{date_tag} l
group by 1, 2
order by 1, 2;

-- 6. 按四元组精确删除备份命中的残留锁（影响行数必须等于“将删除锁行数”）
delete from {schema}.lock_table l
where exists (select 1 from {schema}.lock_table_bak_{date_tag} k
               where k.xid = l.xid
                 and k.branch_id = l.branch_id
                 and k.table_name = l.table_name
                 and k.pk = l.pk);

-- 7. 删除仍在登记的残留事务分支（影响行数必须等于“将删除分支行数”）
delete from {schema}.branch_table b
where b.branch_id in (select branch_id from {schema}.branch_table_bak_{date_tag});

-- 8. 删除关联孤儿分支（影响行数必须等于“将删除孤儿分支行数”）
delete from {schema}.branch_table b
where b.branch_id in (select branch_id from {schema}.branch_table_orphan_bak_{date_tag});

-- 9. 删除仍在登记的残留全局事务（影响行数必须等于“将删除事务行数”）
delete from {schema}.global_table g
where g.xid in (select xid from {schema}.global_table_bak_{date_tag});

-- 10.【核对点 3】残留锁行数必须为 0 才允许提交；否则立即 rollback;
select count(*) as "残留锁行数"
from {schema}.lock_table l
left join {schema}.global_table g on g.xid = l.xid
where g.xid is null
   or g.begin_time < extract(epoch from timestamptz '{cutoff}') * 1000;

-- 11.【可选新连接隔离核对】另开新连接页签（非单一连接模式）执行下行，未提交前应仍看到原锁行数：
-- select count(*) as "锁表总行数(新连接)" from {schema}.lock_table;

-- =====================================================================================
-- 第 12 步：人工确认第 0、5a、5b、6～10 步全部符合预期后，手工执行 commit; 否则执行 rollback;
-- =====================================================================================
-- commit;
-- rollback;

-- 【提交后应急还原语句（仅在开发明确要求回退时使用）】
-- insert into {schema}.lock_table select * from {schema}.lock_table_bak_{date_tag};
-- insert into {schema}.branch_table select * from {schema}.branch_table_bak_{date_tag};
-- insert into {schema}.branch_table select * from {schema}.branch_table_orphan_bak_{date_tag};
-- insert into {schema}.global_table select * from {schema}.global_table_bak_{date_tag};
"""


def validate_identifier(name, label):
    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]{0,62}$', name):
        raise ValueError(f'Invalid SQL identifier for {label}: {name!r}')
    return name


def validate_date_tag(tag):
    if not re.match(r'^[0-9]{8}(?:_[A-Za-z0-9]{1,16})?$', tag):
        raise ValueError(f'Invalid --date-tag {tag!r}, expected YYYYMMDD (e.g. 20261201)')
    return tag


def validate_cutoff(ts):
    if not re.match(r'^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:[+-]\d{2}(?::?\d{2})?|Z)$', ts):
        raise ValueError(f'Invalid --cutoff {ts!r}, expected timestamptz with offset like "2026-11-29 12:00:00+08"')
    return ts


def split_sql_statements(text):
    out, buf = [], []
    for line in text.splitlines():
        idx = line.find('--')
        if idx >= 0:
            line = line[:idx]
        buf.append(line)
        stripped = line.strip()
        if stripped.endswith(';') and line.count('"') % 2 == 0:
            stmt = '\n'.join(buf).strip()
            buf = []
            if stmt:
                out.append(stmt)
    rest = '\n'.join(buf).strip()
    if rest:
        raise ValueError(f'Unterminated SQL trailing fragment: {rest[:120]!r}')
    return out


def render_scripts(schema, cutoff, date_tag, db_name='df_his', expected_locks=None):
    schema = validate_identifier(schema, '--schema')
    db_name = validate_identifier(db_name, '--db-name')
    date_tag = validate_date_tag(date_tag)
    cutoff = validate_cutoff(cutoff)
    expected_note = f'{expected_locks} 行（与只读排查第 6 条核对一致才继续）' if expected_locks is not None else '以只读排查第 6 条结果为准'

    diag_sql = READONLY_DIAG_TPL.format(
        db_name=db_name, schema=schema, cutoff=cutoff, date_tag=date_tag
    )
    cleanup_sql = CLEANUP_PLAN_TPL.format(
        db_name=db_name, schema=schema, cutoff=cutoff, date_tag=date_tag, expected_note=expected_note
    )

    for label, content in [('readonly', diag_sql), ('cleanup', cleanup_sql)]:
        if '{' in content or '}' in content:
            raise AssertionError(f'Unexpanded placeholder in {label} SQL')
        stmts = split_sql_statements(content)
        assert len(stmts) >= 7, f'Unexpected statement count in {label}: {len(stmts)}'
        if label == 'readonly':
            for s in stmts:
                low = s.lstrip().lower()
                assert low.startswith(('select ', 'with ')), f'Non-SELECT statement in readonly script: {s[:80]}'
        else:
            for s in stmts:
                assert not s.lstrip().lower().startswith('commit'), 'Executable commit; must remain commented!'
    return diag_sql, cleanup_sql


def parse_lock_conflict_lines(lines):
    """Parse Seata `LockConflictException: get global lock fail` log lines.
    Note: `lockKeys:` is 9 chars; one table entry can list comma-separated PKs: `Table:id1,id2;Table2:id3`."""
    xid_rx = re.compile(r'xid:([0-9.]+:\d+:\d+)')
    uri_rx = re.compile(r'uri:\[([^\]]+)\]')
    by_uri = {}
    by_table_pks = {}
    xids = set()
    matched_rows = 0

    for raw in lines:
        idx = raw.find('lockKeys:')
        if idx < 0 and 'get global lock fail' not in raw:
            continue
        matched_rows += 1
        xm = xid_rx.search(raw)
        if xm:
            xids.add(xm.group(1))
        um = uri_rx.search(raw)
        uri = um.group(1) if um else 'UNKNOWN_URI'
        by_uri[uri] = by_uri.get(uri, 0) + 1

        if idx >= 0:
            seg = raw[idx + 9:]
            # Stop at whitespace/quote/bracket/newline after lockKeys token
            seg = re.split(r'[\s"\'\]\r\n]', seg, maxsplit=1)[0]
            for part in seg.split(';'):
                if ':' not in part:
                    continue
                tbl, pk_csv = part.split(':', 1)
                tbl = tbl.strip()
                if not tbl:
                    continue
                bucket = by_table_pks.setdefault(tbl, set())
                for pk in pk_csv.split(','):
                    pk = pk.strip()
                    if pk:
                        bucket.add(pk)

    return {
        'matchedRows': matched_rows,
        'distinctFailedXids': len(xids),
        'byUri': dict(sorted(by_uri.items())),
        'byTableDistinctPkCount': {k: len(v) for k, v in sorted(by_table_pks.items())},
        'byTableSamplePks': {k: sorted(v)[:10] for k, v in sorted(by_table_pks.items())},
    }


def find_pg_bin_dir():
    candidates = []
    for p in ['/private/tmp/dfhis_pgtest/mm/bin', '/opt/homebrew/opt/postgresql@16/bin', '/usr/local/opt/postgresql@16/bin']:
        if os.path.isfile(os.path.join(p, 'initdb')) and os.path.isfile(os.path.join(p, 'psql')):
            candidates.append(p)
    which_initdb = shutil.which('initdb')
    if which_initdb:
        candidates.append(os.path.dirname(which_initdb))
    return candidates[0] if candidates else None


def cmd_render(args):
    diag_sql, cleanup_sql = render_scripts(
        args.schema, args.cutoff, args.date_tag, db_name=args.db_name, expected_locks=args.expected_locks
    )
    os.makedirs(args.out_dir, exist_ok=True)
    diag_path = os.path.join(args.out_dir, 'SEATA_READONLY_DIAG.sql')
    clean_path = os.path.join(args.out_dir, 'SEATA_CLEANUP_PLAN.sql')
    with open(diag_path, 'w', encoding='utf-8') as f:
        f.write(diag_sql)
    with open(clean_path, 'w', encoding='utf-8') as f:
        f.write(cleanup_sql)
    print(json.dumps({
        'ok': True,
        'schema': args.schema,
        'cutoff': args.cutoff,
        'dateTag': args.date_tag,
        'readonlySql': diag_path,
        'cleanupSql': cleanup_path_display(clean_path),
    }, ensure_ascii=False))
    return 0


def cleanup_path_display(p):
    return os.path.abspath(p)


def cmd_parse_lock_log(args):
    if args.logfile == '-':
        lines = sys.stdin.read().splitlines()
    else:
        with open(args.logfile, 'r', encoding='utf-8', errors='replace') as f:
            lines = f.read().splitlines()
    summary = parse_lock_conflict_lines(lines)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def cmd_verify_pg(args):
    pg_bin = find_pg_bin_dir()
    if not pg_bin:
        mamba = os.path.expanduser('~/bin/micromamba')
        if args.bootstrap_micromamba and os.path.isfile(mamba):
            mm_root = '/private/tmp/seata_sql_verify_mm'
            os.makedirs(mm_root + '/pkgs', exist_ok=True)
            os.makedirs(mm_root + '/root', exist_ok=True)
            env = dict(os.environ, MAMBA_ROOT_PREFIX=mm_root + '/root', MAMBA_PKGS_DIRS=mm_root + '/pkgs')
            subprocess.run([mamba, 'create', '-y', '--no-rc', '-p', mm_root + '/env', '-c', 'conda-forge', 'postgresql=16'], env=env, check=True)
            pg_bin = mm_root + '/env/bin'
        else:
            sys.stderr.write('No local PostgreSQL binaries found (pass --bootstrap-micromamba to provision temporary PG 16 in /private/tmp).\n')
            return 2

    diag_sql, cleanup_sql = render_scripts(args.schema, args.cutoff, args.date_tag, db_name='df_his', expected_locks=4)
    work = tempfile.mkdtemp(prefix='seata_pg_verify_', dir='/private/tmp')
    sock = os.path.join(work, 'sock')
    data = os.path.join(work, 'data')
    os.makedirs(sock, exist_ok=True)
    port = '55439'
    env = dict(os.environ, LC_ALL='C', PGCLIENTENCODING='UTF8')
    for k in ('PGHOST', 'PGPORT', 'PGUSER', 'PGDATABASE', 'PGPASSWORD'):
        env.pop(k, None)

    def run_psql(sql_text, db='df_his'):
        return subprocess.run(
            [os.path.join(pg_bin, 'psql'), '-X', '-h', sock, '-p', port, '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', '-t', '-A'],
            input=sql_text, env=env, capture_output=True, text=True, check=True
        ).stdout.strip()

    try:
        subprocess.run([os.path.join(pg_bin, 'initdb'), '-D', data, '-U', 'postgres', '--no-locale', '-E', 'UTF8', '-A', 'trust'], env=env, check=True, stdout=subprocess.DEVNULL)
        subprocess.run([os.path.join(pg_bin, 'pg_ctl'), '-D', data, '-l', os.path.join(work, 'pg.log'), '-o', f'-p {port} -c listen_addresses=127.0.0.1 -c unix_socket_directories={sock} -c fsync=off', 'start'], env=env, check=True, stdout=subprocess.DEVNULL)
        run_psql('CREATE DATABASE df_his;', db='postgres')
        run_psql(SEATA_142_PG_DDL_TEMPLATE.format(schema=args.schema))

        seed_sql = f"""
        INSERT INTO {args.schema}.lock_table VALUES
          ('rk1','10.0.0.1:8091:101',101,201,'jdbc:pg','YJ_JianYanSqd','9001', TIMESTAMP '2026-11-28 23:55:00', TIMESTAMP '2026-11-28 23:55:00'),
          ('rk2','10.0.0.1:8091:101',101,201,'jdbc:pg','YJ_JianYanSqd','9002', TIMESTAMP '2026-11-28 23:55:00', TIMESTAMP '2026-11-28 23:55:00'),
          ('rk3','10.0.0.1:8091:102',102,202,'jdbc:pg','YJ_JianYanTm','8001', TIMESTAMP '2026-11-29 00:05:00', TIMESTAMP '2026-11-29 00:05:00'),
          ('rk4','10.0.0.1:8091:102',102,202,'jdbc:pg','sqd_rizhixx','7001', TIMESTAMP '2026-11-29 00:05:00', TIMESTAMP '2026-11-29 00:05:00');
        INSERT INTO {args.schema}.branch_table VALUES
          (201,'10.0.0.1:8091:101',101,'def','jdbc:pg','AT',0,'lc-shenqingdanzx',NULL, TIMESTAMP '2026-11-28 23:55:00', TIMESTAMP '2026-11-28 23:55:00'),
          (202,'10.0.0.1:8091:102',102,'def','jdbc:pg','AT',0,'lc-shenqingdanzx',NULL, TIMESTAMP '2026-11-29 00:05:00', TIMESTAMP '2026-11-29 00:05:00'),
          (299,'10.0.0.1:8091:199',199,'def','jdbc:pg','AT',0,'lc-shenqingdanzx',NULL, TIMESTAMP '2026-11-29 00:10:00', TIMESTAMP '2026-11-29 00:10:00');
        -- Active in-flight transaction that MUST survive untouched
        INSERT INTO {args.schema}.global_table VALUES
          ('10.0.0.2:8091:999',999,1,'agg-jianyantmgl','SEATA_GROUP','live',60000,(extract(epoch from now())*1000)::bigint,NULL,now(),now());
        INSERT INTO {args.schema}.branch_table VALUES
          (9991,'10.0.0.2:8091:999',999,'def','jdbc:pg','AT',1,'lc-shenqingdanzx',NULL,now(),now());
        INSERT INTO {args.schema}.lock_table VALUES
          ('rk_live','10.0.0.2:8091:999',999,9991,'jdbc:pg','YJ_JianYanSqd','55555',now(),now());
        """
        run_psql(seed_sql)
        run_psql(diag_sql)

        snap_q = f"SELECT count(*), coalesce(md5(string_agg(row_key, '|' order by row_key)),'-') FROM {args.schema}.lock_table;"
        before_snap = run_psql(snap_q)

        # 1. Test ROLLBACK path
        run_psql(cleanup_sql + '\nROLLBACK;')
        after_rb = run_psql(snap_q)
        assert before_snap == after_rb, f'ROLLBACK mutated state: {before_snap} vs {after_rb}'

        # 2. Test COMMIT path
        run_psql(cleanup_sql + '\nCOMMIT;')
        rem_orphan = run_psql(f"SELECT count(*) FROM {args.schema}.lock_table l LEFT JOIN {args.schema}.global_table g ON g.xid=l.xid WHERE g.xid IS NULL;")
        live_locks = run_psql(f"SELECT count(*) FROM {args.schema}.lock_table WHERE xid='10.0.0.2:8091:999';")
        harmless_orphan_branch = run_psql(f"SELECT count(*) FROM {args.schema}.branch_table WHERE branch_id=299;")
        assert rem_orphan == '0', f'Expected 0 orphan locks after commit, got {rem_orphan}'
        assert live_locks == '1', f'Expected in-flight tx lock preserved, got {live_locks}'
        assert harmless_orphan_branch == '1', f'Expected non-lock orphan branch untouched, got {harmless_orphan_branch}'

        # 3. Test 4-line emergency restore
        restore_sql = f"""
        INSERT INTO {args.schema}.lock_table SELECT * FROM {args.schema}.lock_table_bak_{args.date_tag};
        INSERT INTO {args.schema}.branch_table SELECT * FROM {args.schema}.branch_table_bak_{args.date_tag};
        INSERT INTO {args.schema}.branch_table SELECT * FROM {args.schema}.branch_table_orphan_bak_{args.date_tag};
        INSERT INTO {args.schema}.global_table SELECT * FROM {args.schema}.global_table_bak_{args.date_tag};
        """
        run_psql(restore_sql)
        restored_snap = run_psql(snap_q)
        assert before_snap == restored_snap, f'Emergency restore mismatch: {before_snap} vs {restored_snap}'

        print(json.dumps({'ok': True, 'pgBin': pg_bin, 'schema': args.schema, 'verified': ['readonly', 'rollback', 'commit', 'inflight_preserved', 'restore']}))
        return 0
    finally:
        subprocess.run([os.path.join(pg_bin, 'pg_ctl'), '-D', data, '-m', 'immediate', 'stop'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(work, ignore_errors=True)


def cmd_selftest(args):
    diag_sql, cleanup_sql = render_scripts('seata', '2026-11-29 12:00:00+08', '20261201', expected_locks=171)
    assert 'seata.lock_table_bak_20261201' in cleanup_sql
    assert 'public.lock_table' not in cleanup_sql

    sample_logs = [
        '2026-11-29 08:41:02 ERROR uri:[/jianYan/saveJianYanBgOdin] io.seata.rm.datasource.exec.LockConflictException: get global lock fail, xid:172.75.247.10:8091:2001, lockKeys:YJ_JianYanSqd:1001,1002;YJ_JianYanTm:3001',
        '2026-11-29 09:56:30 ERROR uri:[/jianYan/updateJianYanSqdZtOdin] LockConflictException: get global lock fail, xid:172.75.247.10:8091:2002, lockKeys:YJ_JianYanSqd:1002;sqd_rizhixx:5001',
    ]
    parsed = parse_lock_conflict_lines(sample_logs)
    assert parsed['matchedRows'] == 2
    assert parsed['distinctFailedXids'] == 2
    assert parsed['byTableDistinctPkCount'] == {'YJ_JianYanSqd': 2, 'YJ_JianYanTm': 1, 'sqd_rizhixx': 1}

    tpl_dir = os.path.join(SKILL_DIR, 'templates')
    ps_files = sorted(os.path.join(tpl_dir, f) for f in os.listdir(tpl_dir) if f.endswith('.ps1')) if os.path.isdir(tpl_dir) else []
    if ps_files and os.path.isfile(PSCHECK_PATH):
        r = subprocess.run([sys.executable, '-I', PSCHECK_PATH, *ps_files], capture_output=True, text=True)
        if r.returncode != 0:
            raise AssertionError(f'pscheck failed on seata ps1 templates: {r.stdout} {r.stderr}')

    res = {'ok': True, 'sqlStatementsVerified': len(split_sql_statements(diag_sql)) + len(split_sql_statements(cleanup_sql)), 'psTemplatesVerified': len(ps_files)}
    if getattr(args, 'json', False):
        print(json.dumps(res))
    else:
        print(f'SELFTEST_OK {json.dumps(res)}')
    return 0


def build_parser():
    p = argparse.ArgumentParser(description='Seata orphan lock SQL renderer, log parser & local PG verifier')
    sub = p.add_subparsers(dest='subcmd', required=True)

    rn = sub.add_parser('render', help='Render schema-qualified SEATA_READONLY_DIAG.sql & SEATA_CLEANUP_PLAN.sql')
    rn.add_argument('--schema', required=True, help='Target schema discovered in step 0 (e.g. seata or public)')
    rn.add_argument('--cutoff', required=True, help='Incident recovery timestamptz with offset (e.g. "2026-11-29 12:00:00+08")')
    rn.add_argument('--date-tag', required=True, help='Backup table suffix YYYYMMDD (e.g. 20261201)')
    rn.add_argument('--db-name', default='df_his', help='Target database name for header notes (default: df_his)')
    rn.add_argument('--expected-locks', type=int, help='Expected orphan lock count from step 0')
    rn.add_argument('--out-dir', required=True, help='Output directory for generated .sql files')
    rn.set_defaults(func=cmd_render)

    pl = sub.add_parser('parse-lock-log', help='Parse LockConflictException lockKeys lines from file or stdin (-)')
    pl.add_argument('logfile', help='Path to log file or - for stdin')
    pl.set_defaults(func=cmd_parse_lock_log)

    vp = sub.add_parser('verify-pg', help='Verify rendered SQL against an isolated temporary PostgreSQL instance')
    vp.add_argument('--schema', default='seata')
    vp.add_argument('--cutoff', default='2026-11-29 12:00:00+08')
    vp.add_argument('--date-tag', default='20261201')
    vp.add_argument('--bootstrap-micromamba', action='store_true', help='Auto-provision temporary PG 16 via ~/bin/micromamba if psql is absent')
    vp.set_defaults(func=cmd_verify_pg)

    st = sub.add_parser('selftest', help='Run fast offline self-tests')
    st.add_argument('--json', action='store_true')
    st.set_defaults(func=cmd_selftest)
    return p


if __name__ == '__main__':
    parser = build_parser()
    parsed = parser.parse_args()
    sys.exit(parsed.func(parsed))

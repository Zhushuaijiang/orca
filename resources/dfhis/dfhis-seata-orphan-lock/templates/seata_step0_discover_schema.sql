-- =====================================================================================
-- Seata 全局事务三张表【第 0 步：零假设定位模式名与孤儿锁快速摸底】（纯只读 SELECT）
-- 用途：任何现场怀疑 Seata 孤儿锁时，先让有库权限的人跑本文件 2 条 SQL，
--       确认表在哪个 schema（public 还是 seata 等），再调用 render_seata_sql.py 生成正式脚本。
-- =====================================================================================

-- 0a. 定位三张表所在的库名与模式名（schema）
select table_catalog as "数据库名",
       table_schema  as "模式名",
       table_name    as "表名"
from information_schema.tables
where table_name in ('global_table', 'branch_table', 'lock_table')
order by table_catalog, table_schema, table_name;

-- 0b. 将下方两处 seata. 替换为 0a 查出的真实模式名后执行，快速看孤儿锁分布
--     若“孤儿锁行数” > 0，即为协调器超时删事务后遗留的永久无主锁
select to_char(l.gmt_create, 'yyyy-mm-dd')       as "加锁日期(容器时区)",
       l.table_name                              as "被锁业务表",
       count(*)                                  as "总锁行数",
       count(distinct l.xid)                     as "持锁事务数",
       count(distinct l.pk)                      as "被锁业务主键数",
       count(*) filter (where g.xid is null)     as "孤儿锁行数"
from seata.lock_table l
left join seata.global_table g on g.xid = l.xid
group by 1, 2
order by 1, 2;

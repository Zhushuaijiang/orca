-- <DFHIS-XXXXX> <一句话说明>（PostgreSQL，严格遵循 sql-release-developer-rules.md 1.1~6.4）
-- 发布平台文件名格式：版本号__序号__schema名.sql（例如 15.3_SP20__01__df_zhushuju.sql）
-- 库/Schema：<schema>  租户：tenantid='0'（主数据）
-- 铁律：所有对象显式带 schema.object（含子查询 FROM/JOIN）；一列一句 ALTER；严禁 WITH(CTE)、部分索引 WHERE、手写事务或匿名块

-- 1. 表结构变更（坚持一列一条、一事一条语句，规则 2.4 / 2.5 / 5.3）
alter table <schema>.<table>
    add column if not exists <column> <type>;

comment on column <schema>.<table>.<column> is '<列含义>';

-- 2. 参数种子（主表与 WHERE NOT EXISTS 子查询均必须显式带 df_zhushuju.gy_canshu，规则 5.3）
insert into df_zhushuju.gy_canshu
    (zhujianid, yingyongid, canshuid, canshums, canshuzhi, canshuzhipz, queshengzhi,
     xitongbz, chuangjianren, chuangjiansj, xiugairen, xiugaisj)
select '<参数主键>', '<应用号>', '<参数编码>',
       '<参数说明>', '<默认值>', '<取值说明>', '<缺省值>',
       0, 'DBA', current_timestamp, 'DBA', current_timestamp
where not exists (
    select 1 from df_zhushuju.gy_canshu
    where yingyongid = '<应用号>' and canshuid = '<参数编码>'
);

update df_zhushuju.gy_canshu
set canshums = '<参数说明>',
    canshuzhipz = '<取值说明>',
    queshengzhi = '<缺省值>',
    xiugaisj = current_timestamp
where yingyongid = '<应用号>' and canshuid = '<参数编码>';

-- 3. 字典种子（显式带 df_zhushuju.gy_daima，规则 5.3）
insert into df_zhushuju.gy_daima
    (dmid, daimaid, daimalb, daimamc, mojibz, zuofeibz, shunxuhao,
     menzhensy, jizhensy, zhuyuansy, xitongbz,
     chuangjianren, chuangjiansj, xiugairen, xiugaisj, daimajc, tijiansy, tenantid)
select '<dmid>', '<daimaid>', '<类别>', '<名称>', 1, 0, 1,
       1, 1, 1, 1,
       'DBA', current_timestamp, 'DBA', current_timestamp, '<名称>', 1, '0'
where not exists (
    select 1 from df_zhushuju.gy_daima
    where daimalb = '<类别>' and daimaid = '<daimaid>' and tenantid = '0'
);

-- 4. 业务数据维护（如需要；严禁无 WHERE、WHERE 1=1 或单一 IS NOT NULL 弱条件，规则 5.2）
-- update <schema>.<table>
--    set <column> = '<值>'
--  where <主键> = '<真实ID>' and <column> is distinct from '<值>';

-- 5. 执行后只读校验（系统目录同样显式带 pg_catalog. 前缀，严禁使用 WITH CTE，规则 2.3 / 5.3）
-- select n.nspname, c.relname, a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod) as col_type
--   from pg_catalog.pg_attribute a
--   join pg_catalog.pg_class c on c.oid = a.attrelid
--   join pg_catalog.pg_namespace n on n.oid = c.relnamespace
--  where n.nspname = '<schema>' and c.relname = '<table>' and a.attname = '<column>'
--    and a.attnum > 0 and not a.attisdropped;

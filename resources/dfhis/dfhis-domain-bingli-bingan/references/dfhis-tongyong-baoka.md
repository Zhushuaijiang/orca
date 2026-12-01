---
name: dfhis-tongyong-baoka
description: DFHIS 通用报卡（bk_tongyongbkjl，传染病报卡/死亡报卡/食源性报卡/附件类证明/精神病报卡 JingShenBingBk）链路口径。用于报卡列表加列、报卡类型 baoKaLxId/baoKaLxMc 保存、baoKas 路由入参、GY_DanJuPz 动态列配置、gy_caidan 菜单地址改报卡入口、简搭平台模板报卡类需求或排障、级联选省卡死、编辑显示代码、药品二选一必填、隐藏字段固定上报；亦用于传染病报卡现住地址国标乡镇选择、current_addr_code 写入中文、编辑旧卡乡镇代码校验、县区字典 10007。亦用于传染病报告卡报告科室下拉按院区过滤（多院区列出全部院区科室）、诊断时间不能晚于报告日期、该仓开发基线选择。来源 DFHIS-32248、DFHIS-32449、DFHIS-33011、DFHIS-33298。
---

# DFHIS 通用报卡链路口径

来源：DFHIS-32248（{新疆白鸟湖}传染病报卡-死亡报卡列表加模板名称），前端 `df-web-chuanranbingbk`，后端 `df-mic-yiliaogl`，2026-08-29 交付验证。

## 链路（已证实）

```
gy_caidan.rukoudz（菜单入口地址，库配置）
  → /baoKas?baoKaMc=<报卡编码>&danJuId=<单据ID>&daiMaMc=<菜单名>   （df-web-chuanranbingbk 路由）
  → src/pages/baoKas/index.vue：created 取入参；列表列 = GY_DanJuPz.danJuPz(JSON).columns 动态渲染
  → 新增/编辑弹窗 dialog/xinZengBianJi.vue baoCun()
  → POST /df-yiliaogl/tongYongBk/create|update（apis/baoKas.js）
  → mic-yiliaogl TongYongBkServiceImpl（beanConverter 透传，无复制逻辑）→ bk_tongyongbkjl
```

## 关键口径

1. **列表列不是前端硬编码**：`index.vue getDanJuPzList()` 从基础服务 `GY_DanJuPz.danJuPz`（JSON，含 columns 数组）动态生成 dx-table 列。给报卡列表加列 = 改 `GY_DanJuPz` 配置（数据变更），不是改前端代码。列元素 `{label, prop, width, align}`，`prop` 绑定分页返回字段。
2. **报卡类型保存规则（DFHIS-32248 后）**：新增报卡 `params.baoKaLxId = baoKaLxId || baoKaMc`、`params.baoKaLxMc = baoKaLxMc || baoKaMc`——路由入参有值用入参，未传回退报卡编码（兼容在用医院旧菜单地址）。此前两字段无条件都写 baoKaMc，导致 `bk_tongyongbkjl.baokalxmc` 存编码、无法区分死亡报卡与附件3/附件4。
3. **列表过滤依赖 baoKaLxId**：`index.vue` 把 `queryForm.baoKaLbDm = baoKaMc`，后端 `TongYongBkDslRepositoryImpl.findPageTongYongBk` 按 `baoKaLxId = baoKaLbDm` 过滤。任何把中文名写进 baoKaLxId 的改动都会破坏过滤。编辑分支须保持原记录值（`xinXi.baoKaLxId`），勿用 `xinXi.baoKaLxMc` 顶替（历史错位写法，DFHIS-32248 已修）。
4. **模板与编码在简搭平台维护**：报卡模板（如 SBDbaoK=附件3居民死亡医学证明办理委托书、SBSbaoK=附件4居民死亡医学证明申报单）是医院运行时配置，代码库无这些编码字样；同一报卡编码存在大小写变体（siWangbaoKa/siwangBaoK 等），现场 SQL 按实际值逐条处理。
5. **后端契约现状**：`DTO_BK_TongYongBk` 已有 `baoKaLxId/baoKaLxMc` 字段且 create/update 透传、分页 selectFrom 全实体返回——此类需求通常无需后端与 df-his-api 改动，先验证前端与配置层。
6. **入口扩展方式**：新报卡入口 = gy_caidan 菜单地址（rukoudz）+ GY_DanJuPz 列配置 + 简搭平台模板，均可数据层面完成；需让保存落真实模板名称时菜单地址追加 `&baoKaLxMc=<模板名称>`。
7. **简搭模板缺陷不要改引擎 npm（DFHIS-32449）**：精神病报卡（`baoKaMc=JingShenBingBk`）表单是医院简搭 JSON，代码仓没有模板。消费仓 `df-web-chuanranbingbk` 依赖已发布的 `@df_scope/df-web-biaodanbjq`，改引擎仓不发版进不了报卡。正确做法：在 `xinZengBianJi` 取到模板后按控件**中文名**运行时 patch（隐藏/必填/级联子节点裁剪/回填 options），保存和 `/jd-api/chuanRanBingBk/update` 上报前写入固定报告单位、报告地区。用 `isJingShenBingBk` 守卫，其它报卡不改。区划字典 `gy_daima daimalb=10007` 可达 4 万+ 行，省级一次展开会卡死。

## 传染病报卡现住地址乡镇编码（DFHIS-33011，2026-11-03）

**场景**：传染病报卡 `current_addr_code` 出现中文乡镇名。此入口是 `df-web-chuanranbingbk` 的 `chuanRanBingGl/components/chuanRanBingBkForm.vue`，不能仅按上文 `baoKas` 通用报卡的简搭模板路径定位。当前代码按县区调用 `gy-jichufw/jiChuZd/getByFuLeiDm`，类别 `10007`；候选显示 `daiMaMc`，选中值取 `ziFu1`。152 库只读样本“巩留镇”对应 `ziFu1=654024100`、父码 `654024`，不可据一个样本推定所有院区的编码均合法。

**错误做法**：乡镇 `df-select` 同时启用 `filterable` 与 `allow-create`，把自由输入的中文当选中值，保存时直接赋给代码字段；只检查非空会让旧卡编辑保存时继续携带中文或跨县区旧值。

**正确做法**：保留模糊筛选，仅允许选当前县区字典候选；新增、编辑保存前都对照当前县区候选的 `ziFu1` 校验，旧卡无效值须重选。切换县区时清除旧乡镇，异步返回须防止旧县区候选覆盖新选项；无候选时提示核对省市县。此单经用户确认只改现住地址和 `current_addr_code`；截图中 `permanent_addr_code` 也为中文，但其来源未证实，不据此扩成户口地址修复。证据等级：当前前端代码、152 只读字典样本及用户裁决；客户前置外发报文未经运行时验证。

## 传染病报告卡报告科室按院区过滤与诊断时间约束（DFHIS-33298，2026-11-24）

来源：【新疆巩留医共体】传染病报卡选项功能需求，`df-web-chuanranbingbk` 分支 `feature-DFHIS-33298`（基线 `release_2.15.3_250515`），152 门户用最终构建包做过修复前后对照。按 HIS 流程交付（客户名带「医共体」，但工作项属于云HIS项目的疾病报卡系统，平台归属口径见 `ygt` 的 Platform Ownership Gate）。

**页面归属**：列表页「院内迟报的报告卡」的新增/编辑全屏弹窗，与菜单「疾病上报」独立表单页，共用 `chuanRanBingGl/components/chuanRanBingBkForm.vue`；字段定义在同级 `config.js`，由 `dynamicForm.vue` 按类型渲染。不是简搭模板表单（简搭在 `baoKas/dialog/`，字段集不同）。

**报告科室**：控件是 `df-page-dynamic`，原参数 `peiZhiId=基础公用_科室`、`fuWuTjMc=按输入码`、`chaXunCs` 只带输入码列，不带院区，多院区医院会列出全部院区的科室。

- 按院区过滤的写法：条件改用平台标准的「按输入码和院区过滤科室」，`chaXunCs` 增加当前院区（取 `config.activeYuanQu`，与报卡保存的院区、填报机构代码同源）。
- 依据（152 标准库只读查询）：该配置下条件 SQL 用院区 ID 占位符绑定，27 个条件里没有引用院区列表参数的；「按输入码和院区过滤科室」比「按输入码」多两个条件：院区相等、上级业务科室不为 0。上级业务科室为 0 的是「门诊科室 / 病区科室 / 医技部门」这类根分类节点，不是可上报科室。
- 不要用院区列表参数（本仓 `ks-select` 的列表参数是 2024 年为查询页按所选院区过滤而改的，录入页用它仍可选到他院科室）。
- 该条件的 SQL 是各院库里的动态查询配置，现场库是否齐备需核对；本单未做数据变更。

**诊断时间**：不能晚于报告日期的约束不要用日期组件的时刻范围来实现，原因与三层写法（日期级可选范围 + 取值纠正 + 提交校验）见 `dfhis-datetime-picker-constraint`。

**该仓开发基线**：切基线前先确认目标线能构建。截至 2026-11-24，`RC_2.16.1_250514` 的 `src/pages/baoKas/index.vue` 在同一作用域重复声明 `const {daiMaMc}`（10-27 引入，仅该线有），HEAD 原样无法构建，Jenkins `web-chuanranbingbk-test` #61 于 11-13 失败，152 部署包停留在 08-17 的版本。15.3 线 `release_2.15.3_250515` 可正常构建。

## 交付注意

- 给"列表加列"类需求做合同前，先确认列来源是动态配置还是页面硬编码，避免误改前端仓。
- 菜单/单据配置 SQL 属数据变更：写执行前确认段（现场列名大小写可能不同）+ 幂等守卫（`NOT LIKE '%baoKaLxMc=%'` / columns 已含列则跳过），单独上传附件并在云效数据变更字段登记。
- 存量 `bk_tongyongbkjl` 历史记录 baoKaLxMc 仍是编码；客户口径一般为"新增起生效"，存量回填需另行评估，不要默认打包进代码需求。
- 简搭表单的校验/隐藏/上报固定值优先在消费仓按中文名 patch，不要为单院报卡去发 biaodanbjq。
- 整点任务 `/chuanRanBing/chuanRanBingJySc`（检验报告上传疾控）是医院 OAPI MagicAPI，不是 `df-web-chuanranbingbk`。时间窗曾为「当前-2小时到次日 0 点」再逐条 POST，高峰会跑十几分钟；错峰拆批见 DFHIS-32530，走 `dfhis-oapi-publish`。

关联技能：`yunxiao-requirement-archiver`（交付流程）、`dfhis-company-environment`（医院库连接与验证）、`dfhis-oapi-publish`（OAPI 增量发布）、`dfhis-datetime-picker-constraint`（日期时间选择器约束）、`dfhis-e2e-reuse`（报卡表单页面验证脚本）。

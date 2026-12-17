# 门诊病历「结算医疗类别」必填档（科室组织属性 1017727）

> 来源 DFHIS-33502（2026-12-09，塔城市人民医院，门急诊医生站）。证据等级：技能评审直读该单工位源码核过 `utils/jiZhenYiLiaoLb.js` 全文、`src/assets/mixins/mengZhenCommonHelper.js:6213,6294-6323`、两处右键入口的 import 与调用；表结构、字典与 152 实测结果取自该单 PRD／CONTINUITY／testcases（会话自述），未复跑。

## 载体与档位

- 科室组织属性【门诊病历_开启医疗类别选择科室】`1017727`：定义在 `df_zhushuju.gy_daima`（`daimalb='10177'`、`daimaid='1017727'`、`tenantid='0'`），科室取值在 `df_zhushuju.gy_zuzhidy_plus`（`plusid='1017727'`）；前端按 `plusValue` 字符串判等，取值前先 trim。
- 档位：`0`/未配 不显示不校验；`1` 开启但不必填，且只在已完成接诊后显示（DFHIS-19140 既有）；`2` 开启并且必填（DFHIS-33502 新增），接诊全过程显示红星。
- 下拉选项来自字典 `10139`（未作废且急诊适用 `jizhensy=1`）。
- 主数据页 `df-web-zhushujugl` 科室管理 `keShi.vue` 原生支持 `ziFu1=='2'` + `zifu5` JSON 下拉：加档位只需一条 `gy_daima` UPDATE（`zifu1='2'`、`zifu5` 写 0/1/2 枚举，`zifu5` 为 varchar(500)），不必改主数据前端。
- 需求原文若还建议新建系统参数「门诊病历_结算医疗类别是否必填」，以产品「修改要求」为准：系统参数是应用级粒度，做不到单科室控制。

## 落库链路与覆写坑

- 值存 `zj_jiuzhenxx.yibaojsyllbid` / `yibaojsyllbmc`；专用接口 `updateYiBaoJsYlLbByJiuZhenId` 写这两列，`updateJiuZhenXx` 不覆写它们。
- `saveJiuZhenXx` 是全量 JPA save：用列表里的陈旧 `row` 直接调它，会把病历页已选的值清掉。右键「完成接诊」前必须按 `jiuZhenId` 取最新就诊记录（`getJiuZhenXxByJiuZhenId`）、把两列同步回 `row` 再保存。
- 下拉 `@change` 即时落库：成功要同步内存里的 `dtoJiuZhenXx` 与 `curJiuZhenBl.dtoZjJiuZhenXx`，失败回滚上一次已存值，保存前等在途请求结束；否则保存校验读到的是旧值。

## 校验入口：主链 + 两个绕过口

- 病历页「完成／检查中／保留中／诊间支付」都汇到 `btnSave` → `generatorSaveMenZhenBl` → `StepOfValidateMzBl`（`src/assets/mixins/mengZhenCommonHelper.js`）。
- 绕过口两个：病人列表 `mzBingRenLb/mixins/dxTableMethods.js` 与病历左侧抽屉 `BLListDrawer/BllistDrawerMixins/index.js` 的右键「完成接诊」，只走 `validateMenZhenShouYeBeforeWanCheng` 就直调 `saveJiuZhenXx(row)`。
- 错误做法：只在 `StepOfValidateMzBl` 加校验就交付。正确做法：同一校验抽成共用工具（本单为门诊病历页 `utils/jiZhenYiLiaoLb.js`），主链加一个 `StepOf…Validate` 步骤（经 `curBingLiRef` 调组件方法，失败 `handlePositionClick('menzhenbl')` 定位回病历区），两处右键入口在保存前调同一个函数。
- 不要改后端 `saveMenZhenBl` 强拦：`saveMenZhenBlReturnData` 还承担删除已过期未收费医嘱，且 1017727 挂在当前登录科室而非挂号科室，硬拦会误伤历史删除与跨科留观。

## 必填档的显示条件（死锁坑）

- 错误做法：档位 `2` 沿用档位 `1` 的「仅已完成接诊后显示」。新接诊患者永远选不了，保存又被必填拦死。
- 正确做法：必填档在有效就诊全过程显示，只排除退诊（状态 `-1`）；档位 `1` 的显示条件保持原样，以免老医院回归。

## 验证配方（配置写不进去时）

- 本机／共享环境只读、SQL 未执行时：152 门户挂本地 `dist` 灰度，浏览器侧拦截组织属性接口把 `plusValue` 改成 `2`/`0`，写接口只做 dry-run（验请求参数与前端状态，不落库）。报告与交付评论必须写明「浏览器侧参数模拟 + 写接口 dry-run，未改数据库」。
- 真实落库闭环（SQL 执行后主数据下拉、右键真页面拦截）留待测试环境部署后复测，交付时列为待复测项。

## 交付状态

- `df-web-menzhenysz` 分支 `feature-DFHIS-33502`（基线 `RC_2.16.1_250514`）已推送并转开发测试；数据变更 SQL 已过 `check_data_change.py`。
- 待复测：SQL 落库后主数据下拉、真实写入落库与刷新回显、两处右键真页面空值拦截与已选放行。

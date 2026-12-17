---
name: dfhis-guahao-zhuanzhen-list
description: 诊断或修改 DFHIS 挂号收费挂号查询在窗口转诊后仍只显示原挂号科室。覆盖是否转诊、转诊后的科室、jiLuLy=3 就诊、mz_jk_zhuanzhen 与转诊日志字段误用。来源 DFHIS-32575（2026-09-23 婺源）。触发词：挂号转诊、转诊后的科室、是否转诊、挂号查询看不到转诊科室、DFHIS-32575。
---

# 挂号查询转诊科室

窗口转诊后，挂号列表上的「挂号科室」仍是挂号当时的科室。当前能接诊的科室在新就诊记录上。来源 DFHIS-32575。

## 页面

挂号收费 `df-web-guahaosf` 的 `src/pages/chaXunTj/guaHaoChaX/index.vue`。路由 `/guaHaoChaX`。挂号处理弹窗 `guaHaolist.vue` 挂载同一组件。退号列表是另一个页面，不要默认一起改。

## 写入口径

窗口转诊入口是 `/winbff-linchuangmz/bingRenXinXi/ZhuanZhen`，编排在 `df-bff-lingchuangmz` 的 `BingRenXinXiServiceImpl.zhuanZhen`，落库在 `df-mic-lc-menzhen` 的 `BingRenXxServiceImpl.zhuanZhen`。

- 不回写 `mz_guahao` 的挂号科室。
- 新就诊 `jiLuLy` 固定为 `3`（转诊）。`jiuZhenKsId` / `jiuZhenKsMc` 来自转后排班。
- `mz_jk_zhuanzhen.zhuanHouKs` 只有科室 ID。
- `mz_zhuanzhenrz.zhuanHouJzKsMc` 不能当转后科室。`initZhuanZhenRz` 传入的是转前就诊，写进去的是转前 `jiuZhenKsMc`。

## 列表展示

查完挂号页后，用已有 `getJiuZhenXxByConditions` 按本页 `guaHaoIds` 查询。条件：`jiLuLyIn=['3']`、`zuoFeiBz=2`（含作废）、`isNeedTuiZhen=1`、`fetchZhenDuan=-1`。不要传 `chaXunQx`，否则会按登录科室滤掉转后就诊。

选择：同一挂号有多条时，优先未作废且就诊状态不是退诊（`-1`）里创建时间最新的一条，显示其 `jiuZhenKsMc`。没有这种可接诊记录时，仍视为已转诊，取最后一条转诊就诊的科室名称。没有 `jiLuLy=3` 的就诊则为否，转后科室空。

关联查询可能让同一 `jiuZhenId` 重复，按就诊 ID 去重。查询失败时挂号列表仍要显示。

`getJiuZhenXxByConditions` 会左连接看诊和体征，分页按连接后的行数截断。只取第一页时，后面的转诊就诊会被丢掉，已转诊会被显示成「否」。`pageSize` 用 2000，并按 `totalRows` / `pageCount` 继续翻页。传 `fetchZhenDuan=-1`，默认查诊断会把整页请求拖到超时，超时后同样会整页显示成未转诊。连续查询要丢掉过期响应，过期请求不要再弹出失败提示。翻页到达上限仍未取全时要提示，不能把未取全的结果当成已经取完。来源 DFHIS-32575。

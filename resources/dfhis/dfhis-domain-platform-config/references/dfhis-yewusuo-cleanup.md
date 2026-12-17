---
name: dfhis-yewusuo-cleanup
description: DFHIS 业务锁（gy_yewudj / YeWuSuo）加锁、解锁、残留锁清理链路口径。用于业务锁弹窗、程序退出后业务锁仍在、门诊/住院收费页面解锁、按 MAC 或占用时长清理、WebSocket 断开自动解锁、参数“公用_不强制结束业务锁类型”、统一业务锁管理入口、活动锁保护与解锁审计等需求或排障。含 df-mic-jichufw/mic-gy-jichufw、df-mic-message WebSocket、df-web-main 主壳、df-web-guahaosf/df-web-zhuyuansf 既有页面与 df-his-api 共享契约位置。
---

# DFHIS 业务锁（GY_YeWuDj）链路

业务锁不是数据库行锁或死锁，而是 `gy_yewudj` 里的一行业务登记：业务开始时插入，正常结束或解锁时删除。残留锁 = 该行没有被删除，后续同业务被排斥锁或同业务锁拦住。

## 模型与配置

- 表 `gy_yewudj`（实体 `GY_YeWuDj`，`df-mic-jichufw/mic-gy-jichufw/.../yewusuo/model/GY_YeWuDj.java`）关键字段：`yeWuDjId`（主键）、院区、`yeWuId`（业务 ID，如就诊 ID/费用 ID/住院记录 ID）、`yeWuLx`（业务类型，如“门诊收费”）、`wangKaDz`（MAC）、`caoZuoRen`/`caoZuoRenXm`、`caoZuoRq`（操作时间）、`keShiId`/`keShiMc`、`bingQuId`/`bingQuMc`、`yingYongId`/`yingYongMc`、`ip`、`jiSuanJiMc`（计算机名）。
- 表 `gy_yewupc`（`GY_YeWuPc`，主键=院区+`yeWuLx`）配置排斥业务 `paiChiYw`（`|` 分隔的业务类型）。没有配置行 = 该业务类型不做排斥检查。
- `gy_yewudj` 没有“活动/状态”字段。判断锁是否仍被使用只能靠 `caoZuoRq` + 在线会话（Redis hash `DF:MESSAGE:SESSION`，field=`tenantid_sid`，value=`DF_SocketSession{userId,mac,shakeTime}`）等组合；需求要求“活动锁禁止强制解锁”时必须先定义判定口径。

## 加锁口径（gy-jichufw）

- `POST /yeWuSuo/kaiShiYw`（`YeWuSuoServiceImpl` 的开始业务方法）：先查排斥锁 `GY_YeWuPc`；再查同 `(yeWuId, yeWuLx)` 是否已有锁，有则直接返回 `true`（幂等，不报错）；否则保存，并用请求头覆盖当前用户、计算机名、MAC、IP、院区、应用和操作时间。**科室/病区字段不由服务端填**，取决于调用方 DTO——门诊收费 `df-web-guahaosf/src/pages/yeWuGn/menZhenSf/js/bingRenDk.js` 会传 `yeWuLx='门诊收费'`、`keShiId`（开单科室）与 `keShiMc`。
- `POST /yeWuSuo/jianChaPaiChiSuo`：只按 `gy_yewupc.paiChiYw` 判断排斥锁，命中直接抛 `BusinessException`。
- `POST /yeWuSuo/jianChaYeWuSuo`：排斥锁 + 同业务锁；若锁属于当前用户+计算机名+MAC（自己锁的）则放行，否则抛带操作人/电话/机器/IP 的提示。
- `POST /yeWuSuo/jianChaYeWuSuoV2`：返回锁 DTO 或 null，供前端做只读判定（如门诊病历 `bingLiLock` 用 `getListByYeWuId` 判断当前用户是否持锁）。

## 解锁口径（按安全性排序）

1. **按业务登记 ID 批量结束业务**（Controller `/yeWuSuo/` 下的结束业务接口，服务层 `jieshuYw`）：直接按 `yeWuDjId` 删除，不做权限/活动/院区校验；并发删除异常被吞掉；随后以 `REQUIRES_NEW` 写系统日志，`caoZuoLx="业务锁解锁"`、备注为业务登记 ID 列表。**这是当前唯一带审计的解锁路径。**
2. `POST /yeWuSuo/deleteYeWuSuoList?yeWuLx=…`，body=`[yeWuId…]`：先按 `(yeWuId, yeWuLx)` 查主键，再走第 1 条同一删除+审计。
3. 按网卡删除接口（`YeWuSuoController` 143-149 行）：读参数 `公用_不强制结束业务锁类型`（`CanShuService.getCacheCanShuZhi("00", …)`）。参数为空 → 删除该 MAC 全部锁（有当前用户时只删 MAC+当前用户）；参数非空 → 按 `|` 拆分后排除这些业务类型再删。无审计；异常统一包装成“删除网卡地址…的业务锁异常”。
4. `POST /yeWuSuo/deleteByZhanYongSj?hour=N`：按占用时长删除。无审计，可能误删真实长事务。
5. `POST /yeWuSuo/getAllYeWuDj`：`findAll()` 全量返回，**没有院区/科室/超时过滤**；不要直接拿它做统一管理入口。

共享契约：`df-his-api/mic-gy-jichufw-api/src/main/java/com/df/cbhis/mic/gy/jichufw/api/yewusuo/` 下的 YeWuSuo Feign 接口（服务名 `gy-jichufw`）。跨服务新增/改方法先改这里并发布快照；业务仓 `mic-gy-jichufw-api` 内同名副本不是正本。

## WebSocket 自动清理（残留锁主嫌疑链）

- `df-mic-message/mic-message-service/.../WebSocketServer.java`：`@OnClose` 先 `hDel` Redis `DF:MESSAGE:SESSION` 的 `tenantid_sid`，再经上述 Feign 接口调用按网卡删除；`@OnError` 记日志后同样清理。清理时把 `dangqianyhid=sid`、`tenantid` 塞进 header，所以服务端走 **MAC+当前用户** 删除，不是全 MAC。
- 同一用户多窗口共用同一个 Redis field（`tenantid_sid`）。任一窗口 `onClose` 都会触发该用户在该 MAC 上的清锁，会波及同用户其他窗口正在使用的锁；改造清理语义时不要忽略这一点。
- 主壳 `web/base/df-web-main/src/components/layout/BasicLayout/portal/view/index-websocket.js`：`new WebSocket(ws://…/websocket/${userId}?mac=${mac}, [token])`；`onclose` 在非主动离开（`socketLeaveFlag`）时 300ms 后 `reconnect()`，`onerror` 只 reject 不直接重连；`closeWebSocket()` 只关闭 socket，**没有 HTTP 清理补偿**；重连时 `initMsgSocket` 把旧句柄置 null，不额外关闭（旧连接已由 onclose 关闭）。
- 由此推断（需现场日志证实，不能直接当根因）：WebSocket 从未建立成功（网关/鉴权失败）或进程被杀时，服务端收不到 `onClose`，锁就会残留。服务端日志关键字：`断开ws连接`、`通过网卡地址：… 解除业务锁发生异常`。

## 既有自助入口（患者级）

- 门诊收费：`df-web-guahaosf` 的 `src/router/module/jiChuSz.js` 中 `jiChuSz/yeWuSuoJs/index` 路由；扫就诊卡 → `getJiuZhenIdsLikeJiuZhenKh` 取就诊 ID 列表 → `getListByYeWuIds` → 逐条解锁。
- 住院收费：`df-web-zhuyuansf` 路由 `/YeWuSuoJsZy` → `src/pages/jiChuSz/yeWuSuoJs/index.vue`；选住院患者 → `getListByYeWuId` → 逐条解锁。
- 两页都只按患者维度查询+单条解锁，没有全量/科室/超时筛选；也**不能证明某院菜单和权限已配置**。需求说“科室自行处理”时要单独核对菜单、角色和数据范围。

## 改动时的坑（下次直接按此检查）

- 用 `getAllYeWuDj` 做统一入口会把全院/多院区锁一次性暴露；服务端必须补院区/科室范围、超时/失活判定和权限校验。
- 按 MAC 全量删除会误删同工作站其他用户的活动锁；现有 WS 路径靠 header 里的 `dangqianyhid` 限定到用户，别退化成全 MAC。
- 科室范围解锁若依赖 `keShiId`/`bingQuId`，先核查目标业务类型/入口是否真的写了这两个字段（服务端不填）；否则会查不到或越权。
- 审计只覆盖按业务登记 ID 的删除（系统日志“业务锁解锁”）；自动清理、按 MAC、按时长删除都没有审计。需求要求审计时需在相应路径补 `logToDb` 同类记录。
- 涉及 `mic-message` 等服务新增清理方法时，先改 `df-his-api` 的 YeWuSuo Feign 契约并发布，再改消费方；不要只改业务仓内废弃 api。

## 只读排障

- 现场残留锁：查 `gy_yewudj`（按 `yeWuId`/`yeWuLx`/`wangKaDz`/`caoZuoRen`/`caoZuoRq`），确认操作时间与是否仍有在线会话；生产库只读，不要直接删锁。
- 复现对比：正常关闭客户端 vs 直接杀进程/断网；观察 `mic-message` 的 WS 关闭日志与 `gy-jichufw` 的删除日志。
- 参数验证：确认 `公用_不强制结束业务锁类型` 当前值（空/业务类型列表）决定按 MAC 删除是否保留某些类型的锁。

## 来源与关联

- 2026-11-05 岳西中医院【业务锁问题】需求讨论与代码核对（df-mic-jichufw、df-mic-message、df-web-main、df-web-guahaosf/df-web-zhuyuansf、df-his-api），代码基线以当日 checkout 为准；需求本身尚未实施，业务合同以该工作项目录归档为准。
- 关联：`dfhis-menzhenysz-frontend-map`（`bingLiLock` 用业务锁判只读）、`dfhis-company-environment`（环境与只读查库）、`yunxiao-requirement-archiver`（工作项归档）。

# 第三方厂家（移动护理 / 医技）入站回写排障与移动护理接口契约

适用于现场反馈「第三方系统（如移动护理医沃 `EVOL`、LIS、PACS、手麻等）扫码/操作后未回写 HIS 执行人、执行时间或报返回失败」时的极速定位。若现场仅提供 ToDesk 远程终端与 `<医院环境信息>.md`，直接调用本机 `his-remote-ops` MCP（`todesk_loki_query`、`todesk_pg_readonly`）取证。

---

## 1. 先判接入通道：不要默认外部厂家一定走 `df-oapi`

东昉 HIS 医院现场的外部厂家入站存在两条并行通道：
1. **前置动态脚本通道（`df-oapi` / MagicAPI）**：常见于定制集成平台转发，表在 `magic_api_file`（或各医院定制库）。
2. **网关直连标准接口通道（`his-gateway:9000` → `df-sapi`）**：移动护理（如医沃 `/df-sapi/yiDongHl/*`）等标准对接常不经过 `df-oapi`，直接携带分配的 `clientid` 请求网关 `/df-sapi/*`。

---

## 2. 三步秒定根因（Loki + 只读 PG 标准取证链）

### 第 1 步：锁定厂家专属 `clientid` 与真实接入服务
用 `todesk_loki_query` 在最近 15~30 分钟查双流：
```logql
{app=~"df-sapi|df-oapi.*"} |= "yiDongHl"
```
在 `df-sapi` 的请求上下文日志（`header={... clientid=<厂家clientId>, user-agent=...}`）中提取该厂家固定的 `clientid`（切勿对高吞吐 `{app="his-gateway"}` 跑数小时大跨度扫描，易触发 `504 Gateway Timeout`）。

### 第 2 步：按 `clientid` 检索故障时间窗，区分 3 类现场真相
```logql
{app="df-sapi"} |= "<厂家clientId>"
```
1. **故障扫码时刻 `0` 条命中**：第三方系统在该时刻根本未向 HIS 发起 HTTP 请求（属于第三方端离线缓存未上传、过滤规则未触发或内网不通）。
2. **成对出现业务 URL 后紧跟 `url: http://.../error` 且 `responseContentLength: 0`**：
   - 这是 Spring Boot 未匹配到任何 `@RequestMapping` 时向 `/error` 的内部转发，代表 **HTTP `404 Not Found`（第三方配错了根本不存在的接口路径）**。
   - 例如把其他医院定制路径拼到 `/df-sapi/yiDongHl/...` 下，必现 `requestContentLength > 0` + 下一毫秒 `/error` `responseContentLength: 0`。
3. **命中 `GlobalExceptionHandler` / `ServiceException`**：
   - 路由存在但被 HIS 业务校验拦截（如条码不存在、医嘱已停止、用错医嘱类型接口），直接按日志报错文案与代码行号核对。

### 第 3 步：核对数据库参数与业务单据落库状态
用 `todesk_pg_readonly` 查询 `df_zhushuju.gy_canshu` 控制参数及对应业务表（如 `yj_jianyansqd`、`zy_yizhu`），确认 HIS 侧联动开关是否已开启。

---

## 3. 移动护理（`/df-sapi/yiDongHl/*`）核心回写契约与边界

源码入口：`backend/jk/df-sapi/mic-sapi/src/main/java/com/df/cbhis/mic/sapi/controller/YiDongHlController.java` 与 `YiDongHlServiceImpl.java`。

| 业务动作 | 标准 `df-sapi` 接口路径 | 关键入参 DTO 与约束 |
| :--- | :--- | :--- |
| **住院检验标本采集（回写采集/执行人与时间）** | 批量（推荐）：`POST /df-sapi/yiDongHl/jianYanCaiJiBatch`<br/>单条：`POST /df-sapi/yiDongHl/jianYanCaiJi` | `DTO_YDHL_CaiJiReq`：`tiaoMaHao`（必填）、`caiJiRen`（工号，必填）、`caiJiRenXm`（姓名，必填）、`caiJiSj`（批量接口支持传实际扫码时间 `yyyy-MM-dd HH:mm:ss`；单条接口取服务端当前时间）。 |
| **住院检验标本送检** | 批量：`POST /df-sapi/yiDongHl/jianYanSongJianBatch`<br/>单条：`POST /df-sapi/yiDongHl/jianYanSongJian` | 回写检验申请单送检人与送检时间。 |
| **针剂 / 输液医嘱执行** | `POST /df-sapi/yiDongHl/zhenJiShuYeZhiXing` | **严禁用于检验类医嘱**：内部在 `YiDongHlServiceImpl` 校验执行科室与诊疗计费规则，检验医嘱误调此接口会被直接拦截报错。 |

### 检验采集自动回写住院医嘱「执行人 + 执行时间」的必要参数（`DFHIS-30597`）
移动护理调用 `jianYanCaiJi` / `jianYanCaiJiBatch` 后，HIS 是否同步更新住院医嘱的执行人与执行时间，取决于系统参数 `检验医嘱_住院医嘱自动执行时机`（表 `df_zhushuju.gy_canshu`）：
- `0`：不自动执行
- `1`：条码打印时自动执行
- **`2`：标本采集时自动执行（移动护理扫码采血回写医嘱执行人/执行时间必须配为 `2`）**
- `3`：标本送检时自动执行

核验 SQL（只读）：
```sql
SELECT yingyongid, canshuid, canshuzhi
FROM df_zhushuju.gy_canshu
WHERE canshuid = '检验医嘱_住院医嘱自动执行时机';
```

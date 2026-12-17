# 现场约定与资源地图（依据导出脚本与知识库来源整理）

## 1. 自助机接口协议（镇平/永四/线上同源）

- 路径：`/api_<TransCode>`，方法 POST，表单参数（`application/x-www-form-urlencoded`）直接注入脚本变量。
- 请求体示例：`{"TransCode":"2006","OutpatientCode":"..."}`；常用检索键：`CardTypeID`+`CardNo`、`OutpatientCode`、`InpatientCode`、`PatientID`、`IDCard`，至少一种有效。
- 请求头常带 `tenantId`（如 `0`）。
- 返回体约定：

```json
{ "TransCode": "2006", "ResultCode": 0, "ErrorMsg": "", "Intime": "2024-04-28 15:00:53", "Outtime": "2024-04-28 15:00:53" }
```

- `ResultCode=0` 表示成功；失败消息体由公共函数统一构造（如 `创建失败的消息体V3`、别名 `buildFailureMsgV3(responseMap, msg)`），成功消息体见 `创建成功的消息体V1/V2`。
- 线上调用契约（脱敏运行分布）可用 `oapi_search_documents(query='<接口名/编号>', source_key='customer-001-node1-runtime')` 查，例如 2001 网络测试：`ResultCode 0`、`TransCode 2001`、HTTP 200。

## 2. 分组地图（服务器导出快照）

- `api/`（通用对外接口）：0互联网医院、电子健康卡、电子票据、检验检查互认、统一支付接口、刷脸支付、双向转诊、体检接口、传染病监测、药库房、DRG分组付费、医学捐献、信使医签、插件开发、增强标准接口(基于 sapi 加工/日期处理)
- `api-2/`（项目二开）：自助机接口、自助扎帐、单点登录、体检收费退费推送、移动护理、移动签名、病历无纸化、病历检索、三大中心、用血、国家卫生直报、中联数据迁移、增加租户字段、租户数据初始化、公用日志对照、康复、药房、检验、望海、启佳微信接口、便捷就医、宜阳检查 pacs、医生CA_token、交易记录、测试
- `function/`（公共函数）：电子健康卡、电子票据、公用（对照集合、RSA 加密）、互联网医院（加解密、配置）、聚合支付、双向转诊、通用工具（获取对照信息、获取第三方认证 token）、信使医签、医学捐献、众康云公用
- `task/`（定时任务）：检验检查互认、药库房

## 3. 知识库来源（`oapi_knowledge_map` 可复核）

| source_key | 内容 |
| --- | --- |
| `builtin-df-oapi-manual` | DF-OAPI 系统手册 01 决策 / 02 运行时 / 03 DF-SAPI 与 HTTP / 04 库与事务 / 05 公共函数 / 06 质量测试发布 |
| `builtin-magic-api-source` | MagicAPI 2.2.2 上游源码 |
| `customer-001-his-front-v111` | HIS 前置机对外接口文档 V1.11（接口规约，如 4005） |
| `customer-001-node1-code` | 线上用户 Node1 二开代码样本 |
| `customer-001-node1-runtime` | 线上脱敏运行契约（调用分布基线） |
| `customer-zhenping-jcpt-code` / `customer-yongsi-node-code` | 镇平 / 永四二开代码 |
| `legacy-database_schema` / `legacy-magic_resource` | 历史库表结构与 Magic 资源 |

## 4. 数据源（以现场 datasource 资源为准）

`df_zhushuju`（公共）、`df_bingrenzsy`（病人主索引）、`df_lc_menzhen` / `df_jj_menzhen`（门诊）、`df_jj_zhuyuan`（住院）、`df_yibao`（医保）、`df_waibujk`（外部接口）、`df_yaokufang`（药库房）、`df_shenqingdan`、`df_cdr`、`df_piaojugl`、`df_bingli`、`df_bi`、`spd_yp`、`LIS`、`postgres`。

## 5. 环境与 Orca 配置

- 152 MagicEditor：`http://192.168.1.152:9059/magic/web`（凭据与网络口径见 `dfhis-company-environment`；不要写进脚本或仓库）。
- Orca → 设置 → DFHIS 设置 → MagicAPI 发布：站点清单、发布地址、账号、密码、已验证版本、技能包 URL；同一份配置会以 `MAGIC_BASE_URL` / `MAGIC_USERNAME` / `MAGIC_PASSWORD` / `MAGIC_API_VERSION` 注入终端。
- 多现场时：一个现场 = 一个管理端根地址（末尾 `/magic/web`）+ 一套凭据；发布前先确认当前指向哪个现场。

# DF MagicAPI 管理协议

已验证来源：发药机 GetPresNoByXML / GetSendMedInfo / PresBack / GetBoxInfo 的任务级发布代码。不是所有上游 MagicAPI 版本的通用协议。

| 操作 | 请求 | 说明 |
|---|---|---|
| 登录 | POST `/login` | form-urlencoded：username、password |
| 资源树 | POST `/resource` | 返回树通常从 data.api 开始；子项 `{node,children}` |
| 创建目录 | POST `/resource/folder/save` | 普通 JSON；返回 ID 可能为空，须读树 |
| 获取资源 | GET `/resource/file/{id}` | 返回完整接口配置 |
| 保存接口 | POST `/resource/file/api/save?auto=0` | text/plain;charset=UTF-8，特殊编码 |

响应 JSON `code === 1` 才成功，数据在 `data`。登录令牌在响应头 `Magic-Token`，不是响应 JSON；后续请求携带同名头。PowerShell 头值可能是 String[]，取单个值，不能把数组字符串作为 token 发出。Node fetch 用 headers.get。

### 旧版定制环境无 Token 的假成功

若登录包络为成功但响应头没有 `Magic-Token`，不可继续套用本协议的自动保存结论。2026-09-21 的 `jd-api（已弃用） v2.1.1` 环境中，无 token 的读取请求有效，但保存请求返回 `code === 1` 后资源完全未变。必须以保存后的完整资源回读为准：仍等于旧基线即“未生效”。不要重试；在用户已授权时可转管理 UI 保存，并再次回读确认 `script`、请求示例和 `requestBodyDefinition`。平台对脚本换行/尾空白的规范化不算业务差异，但要用规范化逐行比较证明内容一致。

保存编码：`JSON.stringify(resource)` → UTF-8 字节 → Base64 → 对 Base64 文本做 ROT13。不是直接 JSON，也不是先 ROT13 再 Base64。中文内容必须按 UTF-8 编码。

目录字段示例：`{properties:{},id:null,name:"目录名",type:"api",parentId:"0",path:"/directory",paths:[],options:[]}`，其余字段以目标版本真实模板为准。

接口关键字段：`id,groupId,name,path,method,script,parameters,options,properties,headers,paths,requestBody,responseBody,description,requestBodyDefinition,responseBodyDefinition`。更新从远程完整对象复制，只修改授权字段。

此前接口使用 POST form 中 `message` 字符串直接注入 MagicScript 变量；`parameters` 声明其类型 String，`options:[]`。这是这批接口的已验证约定，不要强行重置其他已有接口的配置。

管理页面路径不等于运行路径：通常 `/magic/web/index.html` 为编辑器、`/magic/web` 为管理根路径，运行接口由服务前缀与目录/API 路径组成。存在 context-path 或反向代理时，以实际配置为准。

旧任务更新脚本存在应避免的模式：错误恢复仅比较 script 哈希便声称参数保留；回读异常后无条件恢复备份可能覆盖并发修改。随附脚本不执行这种自动回滚。

## 离线导入包（地址不通时执行）

用户在 2026-09-14 明确要求：调用时主动询问地址/用户名/密码，默认增量，谨慎全量，地址不可达时交付压缩包供自行导入。

1. 使用目标版本的原生导出包结构生成 ZIP。优先复用经验证的同版本导出样例，其次读取本地该版本导入/导出实现，核对 ZIP 目录、资源元数据、脚本存储、字符编码、ID/目录关联及同 ID/路径覆盖语义。**管理端单接口保存的 Base64+ROT13 协议不代表 ZIP 导入格式**，不能直接把 JSON/脚本压缩后声称可导入。
2. 格式未能确认时，主动请用户提供一个同版本原生导出 ZIP（建议空目录/无敏感数据的示例接口）；这是生成可导入包的必要输入。可先交付标为“源码备份、不可直接导入”的压缩包，不把它充作已完成的原生导入包。
3. 包中只含本次变更接口和必需目录/依赖。保留已确认的更新 ID/关联，不随意换 ID 导致重复创建；本地基线未知时明确标注需要现场比对，不猜测现场配置。不要夹带无关 API、账号、密码、token、患者样例或日志。
4. 在临时目录解压检查路径安全、条目清单、目录关联、资源可解析性及脚本 SHA256；有本地同版本导入解析器时做无副作用解析/往返验证。未做平台实导时明确说明，不为验证启动真实业务事件。
5. 提供可点击 ZIP 路径及 SHA256，并另附导入说明：目标环境/版本、增量资源清单、更新与新增区别、导入前备份、同名/同 ID 冲突处理和导入后核验项。不要把说明文件随意放入严格格式的原生 ZIP。
6. 随附 publish.mjs 仅负责在线单接口增量更新，不自动生成 ZIP。离线包需按以上已验证的目标格式生成任务级打包脚本；全量离线包仍需技能正文中的全量确认，不能因断网自动扩大发布范围。

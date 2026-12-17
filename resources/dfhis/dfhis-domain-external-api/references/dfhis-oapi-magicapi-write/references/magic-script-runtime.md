# MagicScript 运行时与 DF 扩展（依据 df-oapi 源码与真实脚本整理）

来源：`backend/jk/df-oapi`（DfModule 与 `com.df.esb.jcpt.util`）、线上/镇平/永四导出脚本、DF-OAPI 系统手册 02/03/05 章。版本边界以现场构建为准（已验证 2.2.2 / magic-script 1.9.0）。

## 1. 请求与响应

- 表单 / JSON 请求体直接注入为变量，脚本里用 `body.字段` 读取（DF 定制口径）。
- 返回 `return` 的对象即响应体；文本、图片、下载、分页、响应头用 `response` 模块。
- 请求头可声明 `headers`（如自助机接口的 `tenantId`）。

## 2. 运行时模块（手册 02）

| 模块 | 用途 | 备注 |
| --- | --- | --- |
| `db` | 选数据源、查询/更新/表操作/事务 | 需已注册 |
| `env` | `env.get(key[, default])` 读环境配置 | 配置键必须有项目证据 |
| `request` | 当前请求、上传文件、参数、请求头、客户端地址 | 参数已直注，优先用 `body.x` |
| `response` | 构建 JSON/文本/图片/下载/分页与响应头 | |
| `df` | DF 扩展：数据源、本地调用、HTTP、业务工具 | 见下表 |
| `redis` / `task` | Magic 插件 | 以构建依赖与项目证据为准 |

## 3. `df.*` 方法（源码：`com.df.esb.jcpt.module.DfModule`）

| 方法 | 说明 |
| --- | --- |
| `df.getDataSource(schemaName, tenantId)` | 取动态数据源（`schema_租户`） |
| `df.execute(method, path, context)` / 二参默认 POST | 执行已注册 Magic API，返回**原始结果** |
| `df.call(method, path, context)` / 二参默认 POST | 同上，但返回带**统一结果语义**的包装 |
| `df.get(url)` / `df.post(url[, body, headers])` | 底层 Hutool HTTP |
| `df.exportExcel(fileName, workbook, response)` | 导出 Excel 到响应流 |
| `df.isNotEmpty(集合/字符串)` / `df.isNotBlank(字符串)` | 判空 |
| `df.getAge(birthDate, enterHospitalDay, type)` 等 | 年龄计算（Date/String/LocalDateTime 多种重载、`getCurrentAgeData(身份证,type)`） |
| `df.resolveIdCard(id[, 入院日期, invalid 抛错])` / `df.isValidCard(...)` | 身份证解析与校验 |
| `df.getDateAdd(days)` | 日期加减 |
| `df.getDangQianYhId()` / `df.getDangQianYhMc()` / `df.getRequestHeaders()` | 当前用户与请求头 |
| `df.sequenceId()` | 分布式序列 ID |
| `df.map2Xml(map)` / `df.xml2Map(xml)` | XML 互转 |
| `df.getToken(gateWayUrl, clientId, clientSecret)` | ⚠️ 历史能力：实现含敏感日志；新代码禁止沿用，鉴权走受管配置 |

## 4. 工具类（`import com.df.esb.jcpt.util.XxxUtil`）

| 类 | 方法 | 说明 |
| --- | --- | --- |
| `SM4Util` | `encryptEcb(paramStr, hexKey)` / `decryptEcb(cipherText, hexKey)` | SM4/ECB/PKCS5Padding；**参数名叫 hexKey 但实现按 UTF-8 字节取 key**（hex 解析已注释），密文为 hex 字符串。对接外部标准时要实测 key 口径 |
| `SM3Util` | `hash(bytes)→byte[]`、`verify`、`hmac(key, data)` | 返回原始 byte[]，hex 转换自行处理 |
| `SM3SignUtil` | `sign(json, secret)` / `verify(json, secret)` | 签名格式与外部标准不一定兼容，对接前先对照对方文档 |
| `HashUtil` | `doContentMD5(str)`、`encryptPassword(text)` | |
| `Md5Util` | `encrypt(content)`、`generateToken(username, password)` | |
| `RedisLockUtil` | `tryLock(lockKey, lockValue, waitTime, leaseTime)`、`lock(...)`、`unlock(lockKey, lockValue)` | 分布式锁 |
| `XmlTransformUtil` | `map2Xml(map)`、`xml2Map(xml)` | |
| `ExcelExportUtil` | `writeToFile(dataList, headRow, fileName)`、`setExcelResponse(fileName, response)` | |

常用 Java 生态也可直接 import：`cn.hutool.*`、`com.alibaba.fastjson.*`、`java.util.*`、`javax.crypto.*` 等（以现场 libs 为准）。

## 5. 常用写法（真实脚本节选）

```javascript
import log;
import '@/Oapi/getConfigInfo' as getConfigInfo;          // 公共函数
import "@post:/Oapi/getPersonInfo" as getPersonInfo;      // 接口互调
import com.df.cbhis.utility.result.ResponseMessage;
import com.alibaba.fastjson.JSONObject;

log.info("入参:" + body::stringify)                       // `::` 写法沿用同环境样例，不自行改造

var configPara = getConfigInfo();
Map responseMap = new LinkedHashMap();
responseMap.put("TransCode", body.TransCode);
responseMap.put("ResultCode", 0);
if (StringUtils.isBlank(jieZhiHao) && StringUtils.isBlank(jiuZhenKh)) {
    return buildFailureMsgV3(responseMap, "卡号或门诊号必须至少输入一种");
}
```

## 6. 常见陷阱

1. **参数注入**：用 `request.body` 取不到表单参数，必须 `body.x`。
2. **import 路径**：公共函数用 `'@/分组/函数'`，接口互调用 `"@方法:/路径"`，两类不通用。
3. **类/方法版本**：只能用手册与源码验证过的类方法；写死上游没有的方法会在运行期才爆。
4. **数据源键名**：`df.getDataSource(schema, tenantId)` 或 `db` 选择器的名字要能在现场 datasource 列表中找到。
5. **加解密 key 口径**：SM4Util 的 key 按 UTF-8 字节用（见上表），别照抄外部示例的 hex 解码写法。
6. **配置键臆造**：找不到配置键时报待补配置，不要自创键名假定已部署。

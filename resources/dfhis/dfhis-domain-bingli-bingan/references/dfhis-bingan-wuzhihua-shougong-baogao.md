# 病案无纸化新增病历来源与医技手工上传检查报告 PDF 转存（DFHIS-33467）

> **状态（2026-12-08 R4 复核）**：自动化任务已把 **16.1 仅住院版**推送 6 仓并回写云效，但后续门下省 R3 在该已推版本上发现完成态误标与院区取数时序缺陷；它不能再视为最终可交付版本。最新合同为 **住院＋门诊（含急诊），覆盖 16.1 / 15.3 / SP19**，增量方案已获 R4 准予放行，仍待授权增量编码、三线统一终审与运行期页面验证。本节业务口径取自工单目录 `PRD_AND_CODE_ANALYSIS.md` 及 SQL 草案；编码前须回源核对现码和线上最新状态。来源：宜阳人民医院；工单属云HIS项目，不走 YGT。

## 场景

病案无纸化只收录前端渲染的病历文书。医技管理 → 医技划价 →「手工报告」上传的 PDF 检查报告（肺功能、呼气测定等）只在医生站「检查报告」页签可见，归档病历缺这部分。需求是触发生成时由后端自动把未作废的手工 PDF 从 OSS 转存到无纸化 FTP/SFTP，并能在病案「浏览」目录树逐份打开。

## 配置与上线顺序（最容易出错的边界）

- **强枚举拦截**：`df-bff-bingan` 的 `GyBingLiPzLyEnum.of(病历来源, 门诊住院标志)` 对未登记的病历来源直接抛 `BusinessException`（「病历来源【..】枚举不存在」），`BingAnPdfZyController` / `BingAnPdfMzController` 取配置与计数都走它。
  - **错误做法**：先执行 `gy_pdf_binglipz` 的 INSERT、后发服务包——旧包读到新行即抛异常，全院住院无纸化生成中断。
  - **正确做法**：先发布含新枚举的 `df-bff-bingan`，再执行配置行 INSERT；确需先落库就以作废状态写入，发版后启用。
- **配置表没有维护页**：`df_zhushuju.gy_pdf_binglipz` 在全部前端仓 0 个维护页面、`gy_caidan` 无菜单，新来源只能由升级 SQL 落库。
- **字典幂等写法**：`df_zhushuju.gy_daima` 的 `unq_gy_daima` 是非唯一普通索引，不能用 `ON CONFLICT (daimaid, daimalb)`。用 `INSERT ... SELECT ... WHERE NOT EXISTS`（同时按主键与业务键判存在），时间戳写 `CURRENT_TIMESTAMP`。不要照抄工单里带固定主键和固定时间的裸 INSERT——开发库常已预插，直接执行主键冲突。
- `gy_pdf_binglipz.binglily` 的列注释停在旧版本，以实表为准。`shiyongdx=0` 可让该来源不进医生/护士的临床批量打印树。

## 手工报告数据链

- 报告头 `df_cdr.yj_jianchabg`（检查版本 `jianchabb='his手工文件报告'`，`baogaodanid` 即多媒体 ID）；文件主表/明细 `yj_duomeitiwj` / `yj_duomeitiwjmx` 属 **`df_shenqingdan`**，明细存 OSS objectId。工单示例 SQL 把后两张表写成裸表名且不过滤作废，不能照抄。
- 跨 schema 取数走既有 Feign（`JianChaBgApi.getJianChaBgByConditions`、`DuoMeiTiApi.chaKanBaoGao`、`FileApi.downloadFileBytes`）；病案侧库账号对 `df_shenqingdan` 两张表无 SELECT，不要用 `GRANT` 开跨 schema 直查。
- **不要按审核人/审核时间过滤**：手工报告的审核人、审核时间常为空（截图实证），只按检查版本＋未作废筛。
- **`yuanShiWjBz` 语义（1 原始文件 / 2 前端生成文件）**：`df-web-yijigl` 手工报告上传图片时双写——每张图转一条 `application/pdf`（`yuanShiWjBz=2`），整组再合并一条 `application/pdf`（`yuanShiWjBz=1`，文件名「后端合并<时间戳>.pdf」），另存原图 `image/*`；医技端与医生站预览都只显示 `yuanShiWjBz === 1`。
  - **错误做法**：只按 `wenjianlx='application/pdf'` 过滤——上传 N 张图会生成 N+1 份。
  - **正确做法**：与预览同口径取 `yuanShiWjBz=1`（历史 NULL 兼容），排除 `=2`。
- 既有缺陷：`df-mic-shengqingdan` 的 `DuoMeiTiWjServiceImpl.chaKanBaoGao` 在主表缺失或已作废时空指针，明细无排序；`yj_duomeitiwjmx` 只有主键、缺 `duomeitiid` 索引（批量生成全表扫描，需单独发布索引 SQL）。

## 无纸化生成与消费端按病历来源硬编码的位置

| 位置 | 行为 | 新增来源时的处理 |
|---|---|---|
| `df-web-bingangl` `bingLiCx/liuLanDialog.vue` | 未列举来源只取分组第 1 份 | 必改：多份文件只显示第 1 份 |
| `df-web-bingangl` `menZhenBingLiCx/liuLanDialog.vue` | 白名单不含新来源 | 含门诊时必改：整类不显示 |
| `df-web-bingangl` `menZhenGeneratePDF/index.vue` | 未命中来源的分支缺 `return` | 含门诊时必改：残留 300 秒超时定时器误报 |
| `df-web-bingangl` `generatePDF/index.vue` | 非文书来源跳过前端渲染 | 可选优化 |
| 临床批量打印：`df-bff-lingchuangzy` `BingLiJlServiceImpl` + `df-web-yewugymk` `batchPrint` | 无预览处理器的来源提示「暂不支持」 | 在服务端过滤该来源；`shiyongdx=0` 只挡医生/护士，全量查询仍会带出 |
| 批量 CA 签名 `batchSignatureScope.js` | 白名单仅文书与知情同意 | 不受影响 |
| `df_waibujk.v_anti_emr` | 只取病历文书 | 不受影响 |
| `ADT_Z02` 推送 | 生成完成后全量推未作废列表 | 自动包含，现场脚本需确认 |

- 计数口径：后端按配置表的应生成数与实际记录数相等才置完成并广播 `ADT_Z02`。后端转存必须放在这次对账之前，且单份失败只记日志明细，不中断其他文件和其他患者。
- 列宽：`ba_pdf_binglijl.wenjianmc varchar(100)`、`wenjianlj varchar(200)`、`jiluid varchar(20)`，`ba_pdf_rizhimx.cuowuyy varchar(100)`。检查项目名常是多项目逗号拼接的超长串，截断只截主体，保留 `_序号` 与 `.pdf` 后缀。
- 共享契约：`df-his-api` 的 `BingAnPdfApi` 未暴露 `uploadPdfAndLog`；`df-bff-bingan` 未依赖 `mic-oss-api`，`df-mic-bingan` 已注入 `FileApi`——OSS→FTP 直传放 `df-mic-bingan`，不在 BFF 转 Base64 中转。
- 发布线差异：`df-mic-bingan` 在 16.1 用 `FileTransferService`（FTP+SFTP）与 `/`，15.3 用 `FTPUtils` 与 `File.separator`。门诊手工报告补就诊 ID 的既有修复（PRD 记为 DFHIS-33315）只在 16.1，未合 15.3。
- `BaseRepository.queryPageData` 在 `pageSize=null` 时默认取 1000 条。
- SQL 草案须过 `dfhis-data-change-sql` 的 `check_data_change.py --file` 与 `--dir`（退出码 0）；正式入发布包按 `<目标版本号>__序号__df_zhushuju.sql` 命名。

## 门下省前置评审返工点（R1 封驳 2 项 P0 + 3 项 P1，修订后 R2 放行）

来源：工单目录 `menxia-r2-request.md` 与 PRD §8 评审记录；原会话逐条回源核实属实，技能评审未再对源码。编码前以现码为准。

- **查重键不能带可变字段（P0-1）**：`uploadPdfFromOssAndLog` 若沿用 `getExistsBingLiJl`（条件含文件名 `wenJianMc`），与「仅按记录 ID 作废」组合后，同名重传（`isZuoFei=false`）会留下一新一旧两条有效行并卡住后续流程。正确做法：按 `(bingRenZyId, yingErId, bingLiLy, jiLuId)` 四元组专用查重，命中则原位更新文件名／路径并复位作废标志。门诊仓储同样适用。
- **空集合与失败分支必须有出口（P0-2）**：手工报告全部失败时后端抛「未查询到生成文件」，前端 `generatePDF/index.vue` 无 `try/catch`，整个批量生成卡死；前置文书失败（失败或结束分支）时不调 `syncManualCheckReportPdfs`，而 `isZuoFei=true` 会让旧手工报告净丢失。正确做法：`dataList` 为空且有失败尝试时不抛错，按生成数 0 正常返回；前端补 `try/catch`，失败分支也调用同步；`expectedTotalCount` 判断前置于空 `dataList` 判断。
- **路径长度按码点精确算，先截断再去重（P1-1）**：盲估 URL 前缀长度会溢出 `wenjianlj(200)`。正确做法：复用病人接口取成人与新生儿的入院日期、姓名（婴儿姓名仍取婴儿；入院日期优先取非空母亲日期，母亲为空才回退婴儿日期，文件名带 `[婴儿名].pdf`）；每次去重循环重验 `codePointCount(后缀) >= maxNameLen`。
- **同一过滤条件只写一处（P1-2）**：`getBingLiPdfPz` 不过滤 `yingErBz`，与同步逻辑计数分叉。正确做法：两处复用同一个 `matchesYingErBz`（成人 0/2、婴儿 1/2）。
- **事务不包外部 IO，不删 OSS 原件（P1-3）**：`uploadPdfFromOssAndLog` 严禁整方法 `@Transactional`；OSS 下载、校验、FTP/SFTP 上传放事务外，成功落库与失败记账各用独立短事务；禁止用 `deleteFile` 删 OSS `DMT` 桶原件。
- **R2 附带的 4 项非阻塞纠偏**：`BingAnPdfZyController` 入口路径用 `/bingAnPdf/syncManualCheckReportPdfs`；门诊生成页缺 `return` 的分支补齐；门诊仓储按四元组查重。另经核实：落库时文件名与失败原因已截断到不超过 100 码点。

## his-deliver 编码评审返工点（R1 `fix`，2026-12-08）

来源：各段 `dispatch/*/result.json`（k3.1-pro 的 R1 回执），未读 diff。

- **反射取泛型返回值会取到 null（`mic-bingan` dispatch 7）**：`BingAnPdfService.extractDownloadData` 用 `byte[].class.equals(method.getReturnType())`／`field.getType()` 找字节数组，但 `FileApi.downloadFileBytes` 返回 `ResponseMessage<byte[]>`，其数据访问器／字段由泛型 `T` 声明、擦除后是 `Object`，反射匹配不到 → 提取结果 null，正常 PDF 被判「文件内容为空」返回 fail，成功转存主路径整体阻断；字段兜底还没遍历父类。
  - 当时新增单测只覆盖路径长度、截断与方法注解，没有 mock `FileApi` 真正执行 `uploadPdfFromOssAndLog`，所以测试 exit 0 也发现不了。
  - 正确做法：直接用 `ResponseMessage<byte[]>` 的类型化数据访问器取字节；凡主路径依赖外部 Feign 返回体的实现，单测要 mock 到真实执行入口，而不是只测工具方法。
- **测试文件也要过 lint（`web-bingangl` dispatch 6）**：新增 `tests/manual-check-report/manualCheckReportPdf.test.cjs` 的两处 mock 单行（`calls.timeout++; return 1`、`fn(); return 1`）带分号，违反工单要求的 standard 无分号风格；`node:test` 8/8 通过但不跑 ESLint，覆盖不到。工单要求「新增 JS 全部过 ESLint」时，测试文件与源码同标准，验收命令要把 lint 一起跑。
- **兜底查询不能改变业务优先级（`bff-bingan-svc` R1 `fix`）**：婴儿列表未命中后走通用患者查询时，首版提前返回兜底婴儿记录，导致母亲非空入院日期被忽略。正确做法是兜底记录只补婴儿姓名和日期，入院日期仍坚持「母亲非空优先，否则婴儿」；测试要覆盖母亲与兜底婴儿同时有日期的组合，只测母亲日期为空会发现不了提前返回。
- **查询不完整必须同时门禁清理与完成确认（`bff-bingan-svc`，R3 在已推住院版再次击中）**：任一报告的多媒体查询为 null、失败或抛异常时，记录脱敏警告、跳过该报告并置 `queryIncomplete=true`，可继续处理其他上传，但本批次不得按残缺 keep 集作废旧件。**仅挡住删除还不够**：同步后的完成确认也要在空 `dataList` 判断与数量对账之前检查该标志；不得把残缺 count 对账为完成，不得广播残缺 `ADT_Z02`。正确做法是写 1 条可重试诊断明细、保持或降级为未完成并正常返回，让批处理继续、下轮自动重试；不要为凑对账伪造应生成数，也不要抛「未查询到生成文件」卡死整批。验收要同时覆盖 `isZuoFei=true/false`、纯手工空列表和各取数 RPC 瞬时异常。
- **终审定点修复（`bff-bingan-svc-fix` 与 `mic-bingan-fix`）**：输出文件名取报告检查项目名，不取明细里的「后端合并…pdf」；缺日期、路径过长等只记失败的 branches 也必须生成非空、保留 `.pdf` 且不超过 100 码点的展示名。成功落库的独立事务抛异常时，外层返回 fail 并另开第二个 `REQUIRES_NEW` 事务记录失败日志与明细，不能复用已回滚事务或把异常外抛；参数校验放在 OSS 下载前。两个定点段最终评审 `pass`，候选分别为 `102ea459…`、`84b8fa05…`。
- **去重计数只能作用于生成/同步路径，不能套到只读查询（`bff-bingan-ctrl` dispatch 6）**：`BingAnPdfZyController.getBingLiPdfByBrZyId` 的 SGSCJCBG 分支在判断「是否只读流程」之前就检查 `manualCountAdded`，并在第一条只读配置后无条件置 `manualCountAdded=true`，于是同一 `bingLiLy='20'` 下 `yingErBz` 不同的第二条配置（成人 0 之后跟婴儿 1）被 `break` 跳过，只读接口返回的列表里缺婴儿配置，前端按 `yingErBz` 过滤就选不到适用项。新增只读用例只覆盖了「单条配置」或「两条都 `yingErBz=0`」，绿检查不出。**正确做法**：去重标记只在生成/同步流程里生效，只读接口保留全部符合条件的配置；测试补「成人＋婴儿混合配置」的只读反例。

## 门住与三线增量复核（R3 封驳，R4 放行）

来源：2026-12-08 门下省 R3/R4 与工单 PRD 的回源核对；以下为编码和评审时必须保留的反例，不代表增量代码已经交付。

- **范围已冻结为住院＋门诊（含急诊）**：门诊报告查询的 `menzhenzybz` 必须同时允许 `'0'`（急诊）和 `'1'`（门诊），不能只写 `'1'`；门诊无纸化沿用 `ba_pdf_binglijl_mz`，其中 `bingrenzyid` 存 `jiuZhenId`、`yingerid` 存 `"-"`，门诊生成完成保持不发 `ADT_Z02`。
- **先取患者院区，再查报告（R3 P1）**：SP19 的 `df-mic-cdr` 仍按请求院区或登录上下文院区强过滤 `yj_jianchabg`。错误做法是先查报告、空集提前返回，再取患者信息，或只在同步入口补院区而漏掉只读计数入口；这会让跨院区操作员漏报告，纯手工患者甚至因计数为 0 被跳过。正确做法是同步与只读计数都先取患者/就诊记录得到 `patientYuanQuId`，再调报告查询；取患者信息失败时同步路径按 `queryIncomplete` 处理，只读路径告警降级，不能当作无报告。
- **历史门诊报告只能按本就诊申请单精确兜底**：新写入应先核对目标线是否包含门诊手工报告回填 `jiuZhenId` 的修复（本单核实 16.1 有、15.3/SP19 无）。存量缺 `jiuZhenId` 时，先按当前就诊直查，再按该就诊已报告（状态 `570`）的申请单主键补查；只接受报告 `jiuZhenId` 为空或等于当前就诊，且 `menzhenzybz` 为 `'0'/'1'`。不得按患者＋日期模糊认领，也不得劫持已明确属于其他就诊的报告；申请单缺失、状态不符或查询失败就跳过/置不完整，留待重试或数据修复。
- **门诊批处理中的退诊记录**：调 `getJiuZhenXxByConditions` 取路径所需的就诊日期时显式传 `isNeedTuiZhen=1`；默认 `0` 会把生成中途退诊的记录排除，误报「就诊日期缺失」。
- **发布线差异要逐线核对**：15.3 与 SP19 的病案 PDF 文件在本单基线上相同，传输层均为 `FTPUtils`＋`File.separator`；但不能据此推断上游检查报告查询也相同，SP19 仍有上述院区强过滤。

# DFHIS-33293 历史病历排序验收

- 入口：152 真实门户、病区护士站、表格版护理记录单；静态请求回源本需求最终 `dist`，业务 API 不模拟。
- 动作：真实登录和病区选择后，从真实父组件调用 `openLiShiBingLi`，读取测量时间并点击升降序；不执行新增、保存、导入、打印或其他写操作。
- 2026-11-23 最终结果：PASS。最终本地包加载 26 个资源；真实历史查询 4 页共 3811 行，默认全局最新记录置顶，点击升序，再点击恢复降序；目标打开/查询/排序阶段 pageerror 为 0。脚本只记录各页 totalRows/pageIndex/pageSize/返回行数，不保存病历内容。
- 证据：归档 `evidence/ui/result.json` 与两张纯表格脱敏截图。登录阶段的组织上下文/专用浏览器提示保留在结果中，不属于目标阶段。
- 运行：从需求归档根目录执行 `NODE_PATH=<playwright-core所在目录> node e2e/verify-history-sorting.cjs`。也可用 `PLAYWRIGHT_MODULE` 指定模块。
- 口令：仅 `E2E_PASSWORD`/`DFHIS_PASSWORD` 或本机 `~/.dfhis-e2e-env`；不得把凭据、患者信息、Cookie 或 token 写入脚本与证据。
- 环境适配：`E2E_BASE_URL`、`E2E_ACCOUNT`、`E2E_WARD`、`E2E_STAY_ID`、`E2E_RECORD_ID`。复用前重新确认测试对象和病区；历史记录不足两条时判 FAIL，不改共享数据造绿。

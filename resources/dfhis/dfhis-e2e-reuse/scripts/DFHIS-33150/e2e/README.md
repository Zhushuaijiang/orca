# 复制医嘱编辑标识验证

2026-11-12 在本需求最终提交 d47d2ff027ca418be3607687df1248dac98be816 上通过 A/B/C/D 四个场景。脚本为 `verify-33150.cjs`，最后一次运行日志为 `final-run.log`，结果及完整截图在 `shots-final/`。

运行环境：152 门户和后端，本需求前端 dev server 8028。Node 22、Chrome、playwright-core。执行前核对 8028 进程 cwd 和实际加载 bundle，不能占用或停止其他需求的服务。

```sh
PLAYWRIGHT_MODULE=/absolute/path/to/node_modules/playwright-core \
DFHIS_BASE_URL=http://192.168.1.152:8015 \
E2E_PATIENT='721测试' \
E2E_WARDS='呼吸与危重症医学科一病区' \
E2E_OUT=/absolute/path/to/new-output-directory \
node verify-33150.cjs
```

脚本仅从 `~/.dfhis-e2e-env` 读取 DFHIS_USERNAME 与 DFHIS_PASSWORD，不在输出、技能包、截图说明或评论中记录凭据。该文件不随脚本分发。若改测试环境，先明确测试患者；找不到指定患者会终止，不会回落第一位患者。脚本不会点击页面整体保存或提交医嘱，但会真实执行复制和费用控制请求，不能用于生产患者。

四个场景：

1. A：复制、右键编辑、勾选自费、面板确认；真实费用控制返回后，医嘱级与费用行强制自费为 2、自费为 1，New 状态保持，列表显示自费。
2. B：重新复制行后受控拦截 getFeiYongKz，只清空真实 HTTP 信封的 returnData；费用控制返回空结果提示可见，列表不写入加急。这是故障注入，不是医院原始响应证据。
3. C：移除拦截，在同一行重新勾选自费、加急并确认；两项标识均显示，费用行保持 New。
4. D：取消两项勾选并确认；医嘱与费用行标志归零，两项列表标识消失。

复用注意：

- devDebug 子应用实际为 iframe；按 localhost:8028 URL 定位，不使用固定帧序号。
- 右键菜单的复制/编辑文字可能与工具栏、表格内同名文字重叠，要限定菜单或弹层祖先。
- 自费复选框与列表徽标同名，选择复选框时排除 `.dx-data-row`。
- 同名药品有多行，先锁定新复制 yiZhuId；DOM 中匹配最后一条可见同名行，并同时核对 Vue 列表对应 ID 的字段。
- getFeiYongKz 的 HTTP 数组为 returnData；feiYongKzJgList 是 df-bui 二次封装结果。费用行已有 feiYongKz 时可能跳过 API，必须记录实际命中，不能根据“已保存”标签猜测。
- 错误提示挂在门户 document，需同时检查外层页面和业务 iframe。
- result.json 记录实际脚本 URL、字节数、SHA256、空结果提示及 firstActiveYzFy 标记。它只证明本地修复版加载，不代表医院发布版本。
- 完整 PNG 和含测试数据的原始日志只留本地归档；交付截图裁去患者抬头，逐张检查后压为 JPEG，保留原图。

本次验证到开嘱面板确认、列表刷新，不包含正式保存后的医嘱/费用数据库回读、真实计费及岳西发布后验收。脚本运行通过后只改了说明性注释，执行代码未变；技能正本与归档脚本逐字节一致。

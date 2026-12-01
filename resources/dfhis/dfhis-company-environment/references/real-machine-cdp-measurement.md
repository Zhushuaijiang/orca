# 真机 CDP 测量装置实战口径（DFHIS-32624 B 线 Chrome 153 历史测量）

适用：通过 SSH 隧道 + Chrome DevTools Protocol 在弱 CPU 国产真机上做性能测量 / E2E 操作。历史测量的目标地址为 `192.168.200.41`；**该 IP、系统版本、Chrome 版本和账号不是后续现场的默认值**。2026-11-03 同地址的 Win7 云 HIS 排查中，用户更正 SSH 账号为 `dfhis2026`，现场实际要测的是 WebView2 宿主；先核对当前机器、用户指定的账号及运行中的浏览器内核，再选 Chrome CDP 或 WebView2 的采集路径。压缩排查见上级 [`SKILL.md`](../SKILL.md#win7-云-his-慢加载与-gzip-取证)。
历史 SSH 隧道模板：`ssh -M -S <sock> -N -L 127.0.0.1:<port>:127.0.0.1:9222 <当前已核对账号>@<当前已核对地址>`；expect 脚本必须 `set timeout -1` + `exec`，否则 10 秒超时杀进程、后台 & 被回收。

## 六个实战坑（全部实测踩中）

1. **`/json/new` 必须 PUT**：Chrome 153 起 GET 返回 405；`/json/close/<id>` 同样 PUT。
2. **`/json/new?url=` 参数被忽略**：新标签是 about:blank，必须再发 `Page.navigate`；导航后
   才有 hostScripts/资源，否则 hostScripts=0、行数为空。
3. **token 在 sessionStorage（每标签独立）**：新标签访问受保护路由必被重定向 /login——旧标签
   登录态救不了新标签。测量脚本要内置自动登录（工号+万能密码+系统下拉+「登 录」按钮带空格），
   登录后 redirect 参数会先跳 /home 再回目标路由，判"列表就绪"必须同时卡 pathname 与数据行。
4. **DevExtreme 22 手势识别只认真实输入**：合成 `dispatchEvent(new MouseEvent('dblclick'))`
   对 DX 网格行无效；必须 `Input.dispatchMouseEvent`（mousePressed/mouseReleased，双击用
   clickCount 1,1,2,2 两轮）。DX 的 onRowDblClick 由 pointer 手势派生，不是原生 dblclick 委托。
5. **行宽可能超视口**：宽表格行 2530px 而真机视口 ~1280px，行中心坐标落视口外，
   `document.elementFromPoint` 返回 null。点击坐标必须钳制进视口（`Math.min(centerX, vw/2)`
   兜底），并用 elementFromPoint 判空预检。
6. **原生 alert/confirm 永久阻塞 Runtime.evaluate**：轮询会静默挂死（不报错、不超时）。
   必须监听 `Page.javascriptDialogOpening` 自动 `Page.handleJavaScriptDialog {accept:false}`。

## 就绪判据双通道

- 标定契约（doc/orders/rows 硬编码值）只对特定就诊成立；换就诊/换数据后改用
  **稳定态判据**：页面可见 + 三个 loading false + appLoading false + 无错误弹窗，
  且 doc/orders 连续 6 次采样（~1.8s）不变。两通道任一满足即就绪。
- 性能主张要配**网络时间线证据**（Network.requestWillBeSent/responseReceived 时间戳），
  端到端墙钟含冷启动混入，不能冒充接口链收益。

## 测量纪律

- 每轮自开标签自关标签；用户/他人标签（尤其保护标签）绝不动；只做只读导航，不点
  接诊/保存/收费。
- 首轮冷启动湍流可能不就绪，正式数据至少 3 轮取稳定轮；密码从文件读（/tmp/bline-pw.txt），
  不回显聊天/日志。

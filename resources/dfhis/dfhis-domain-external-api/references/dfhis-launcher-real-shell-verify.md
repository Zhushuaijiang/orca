---
name: dfhis-launcher-real-shell-verify
description: 在用户 Windows 真机上用 DF.HIS.Launcher（云HIS壳）验证前端修复与真实打印链路的配方。用于"真实打印机/壳回执/现场耗时未验证""要在真壳里验收打印、托盘、壳注入(window.chrome.LocalComputerInfo)""用户给了一台 Windows 测试机怎么用""把修复版 dist 挂进真壳但不动环境""壳停了起不来/WebUrl 配置在哪"等场景；覆盖测试机 SSH 通道、壳安装/配置/自更新结构、本机反向代理加载修复版 dist、WebView2 远程调试 9222、原生打印通道 ws://127.0.0.1:17790、停壳前先证明重启路径的铁律。触发词：云HIS、DF.HIS.Launcher、df-webbrower、WebUrl、WebView2 9222、17790、真实壳验证、真实打印机验收、joinQueue。
---

# DF.HIS.Launcher 真机验证配方

来源：DFHIS-33088（门诊打印弹窗防重，commit 91e119b）2026-11-08/09 Windows 真机收口会话。Mac 侧证据链（组件 harness、真实页面 print 服务调用单击=1次带 joinQueue、双击被 loading 拦截）见项目 auto-memory `menzhenysz-print-dialog-e2e-race`；本技能只管"上了真机之后怎么做"。

## 测试机通道（2026-11-08 实证）

- 机器：`ssh -p 2261 <ssh-user>@119.3.123.58`（Windows，桌面"云HIS"图标即壳入口；凭据问用户要，BatchMode 免密可用）。与同主机的 8081 Nexus（已死）是两回事，别混。沙箱拦出网 SSH，须非沙箱执行（同项目 auto-memory sandbox-git-ssh-fakeip 口径）。
- 投文件：`scp -P 2261 -o BatchMode=yes <local> '<ssh-user>@119.3.123.58:D:/dir/file'`（盘符冒号路径整串加引号）。
- 跑命令：内联用 `powershell -NoProfile -EncodedCommand <UTF-16LE base64>`（绕开引号转义，构造法见 orca-windows-remote-forensics 技能 SSH 节），长脚本 scp .ps1 落盘执行。机器已装 node（`Get-Command node` 可用），可直接跑代理。
- 临时产物集中放独立目录（如 `D:\dfhis33088`，按工单号命名），与壳安装目录隔离。

## 壳的结构

- 安装目录 `D:\df-webbrower`：主程序 `DF.HIS.Launcher.exe`（2026-11-09 时 root 为 2.1.1.0）；托盘 `DF.HIS.Launcher.Notify.exe`；自更新包由壳自动下载到 `updateFiles\hislauncher\hislauncher`（当天 9:39 已拉到 2.2 未生效），靠 `hislauncherupdate.bat` 落地。**看版本别只看 root——updateFiles 里可能已躺着更新的包**。
- 入口 URL 配置 `WebUrl` 在**三处**：`DF.HIS.Launcher.Base.dll.config`、`App.config`、`App22.config`，都要改（`<add key="WebUrl" value="http://…/login"/>`），只改一处可能被另一处覆盖。
- 原生打印通道：页面共享打印服务提交原生打印走 `ws://127.0.0.1:17790`（壳/托盘提供）；无壳时页面提示"请用专用浏览器打开"、原生通道报文 0。**真实打印机/队列回执验收必须在这条通道上做**——纯浏览器 E2E 到 print 服务调用为止就是天花板。

## 真壳加载修复版前端（不动环境的代理配方）

1. Mac 侧构建修复版 dist（含 public/config.json），zip 后 scp 上机解开（如 `D:\dfhis33088\dist`）。
2. Windows 本机跑 Node 反代监听 `127.0.0.1:8015`（与壳原目标同端口）：目标子应用路径出本地修复版 dist，其余全部反代 `192.168.1.152:8015`。子应用路径按环境定（152 上门诊医生站是 `/apps/04`；不同环境编号不同，先回读环境 config.json 确认），且 `/apps/NN/config.json` 必须出自修复版 dist——它决定壳内加载的 entry 版本。
3. 三处 `WebUrl` 改为 `http://localhost:8015/login`。
4. 启动壳前先回读验证：`http://127.0.0.1:8015/apps/NN/config.json` 返回修复版配置、`/login` 200。
5. 驱动真壳：启动前在同一 PowerShell 会话设 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222`（Start-Process 继承该 env），`http://127.0.0.1:9222/json/list` 走 CDP 驱动真实页面点击。

## 铁律：停壳前先证明重启路径

**错误做法**：为改配置先 `Stop-Process -Force` 用户在跑的壳（"可能有单实例 mutex"只是猜测）。
**正确做法**：先整目录 copy 一份壳到临时目录、从副本试启第二个实例——能起说明运行时健康且 mutex 不拦，再停原进程；起不来就保留原进程，改好配置请用户方便时自己重启。
**后果实证**：2026-11-09 该机壳被停后所有启动路径（原版/2.2/会话 0 与 1/计划任务/SYSTEM 投递）全部 0xC0000005，判别为机器级 .NET Framework 资源损坏，只能请求重启（用户日常工作机，不得擅自重启）。判别签名与止损纪律见 orca-windows-remote-forensics 技能同名节。

## 收尾恢复纪律

改过的配置回原值；测试计划任务删除；代理停掉；被换目录先整份备份（如 `D:\dfhis33088\root-backup-33088`）再动，可疑 dll 改名 `.bak+工单号` 不删；桌面快捷方式不动；结束时逐项向用户报告机器状态与遗留物位置，修复版 dist/代理脚本保留待复用。

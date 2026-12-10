# Win7 云 HIS / WebView2 性能取证

来源：2026-11-03 原版云 HIS gzip 核验及 Win7/Win11 三轴性能排查。证据等级为真实宿主网络采集、CPU Profile、同机受控对照、候选构建和业务入口验证；未安装显卡驱动，硬件加速恢复的收益尚未量化。完整本机记录见 `/Users/jianzhu/Downloads/win7-his-performance-20261103/REPORT.md`。

## 先核对象，不能套浏览器版本或旧机器资料

- 用户指定 SSH 时持续使用 SSH，不因电脑上已有远控窗口就切换 Computer Use。用户名更正以最新指令为准；不要猜密码或混用网页登录凭据。
- 查询快捷方式目标、真实宿主路径、文件 SHA-256、WebView2 进程参数、实际 BrowserVersionString。相同 FileVersion 不能证明同一实现：本次两机均标 2.1.1.0，但一个旧安装包没有订阅资源处理回调，另一个安装包与当前源码订阅了回调。
- CDP `/json/list` 第一项不一定是工作界面。新壳存在 PDF 预热 WebView；本次曾误选 132×38 的非主视图。要求主壳标识 `window.chrome.isDfHisLauncherStart=true`、正常可见尺寸、正确 URL；记录 target id 和这些断言。不要为选主界面而导航、关闭其他已有文档。
- `document.visibilityState=hidden` 时，rAF 可能暂停、后台节流也会改变时间。超时是测量条件无效，不是业务耗时。恢复仅本次启动的主窗口后重测；不要把枚举出的所有隐藏辅助窗口都显示出来。

## gzip 与缓存必须看实际链路

- 304 不传资源正文，缺 Content-Encoding 不证明压缩失效。看无缓存的 200、实际 Accept-Encoding / Content-Encoding、传输大小、解压大小、fromDiskCache 和 wire status。
- WebView2 108 在 Win7 上有 gzip 能力。其他电脑模拟 User-Agent 仅证明服务器响应策略，不能替代真实宿主采集。
- **源码删头也不是“线上未压缩”的充分证据**：当前 BrowserCtr 在 108 分支调用 RemoveHeader("Accept-Encoding")，但编译后的主界面最终仍发出 gzip 请求并收到压缩响应。代码动作、网络栈最终结果必须分开验证。
- 全局 `Cache-Control: max-age=0, must-revalidate` 确实破坏静态缓存收益。移除全局资源回调后，本次登录页暖加载 304 从 16 降到 0、缓存命中 8→24，但快速 LAN 的就绪时间仍约 0.75 秒。不能把请求减少自动写成明显提速或全站根因。
- WebResourceRequested 在宿主 UI 线程执行；无业务必要时不拦所有资源。需要处理的接口或自定义资源才做精确过滤，压缩和正常 HTTP 缓存交给浏览器与服务端。

## 分解时间，不把字节数或冷加载误当 CPU 结论

- 统一服务器、业务入口、科室、数据规模、可见性和缓存条件；记录内核、二进制、视口与硬件差异。两台不同配置的 Win7/Win11 不能作为操作系统单变量对比。
- 本次有效样本为相同 23 人列表。Win7 暖缓存只传约 258 KB，仍有约 4 秒长任务；CPU 证据比“网络列表看起来慢”更能解释等待。Win11 冷加载反而受 WLAN 下载拖慢，应单独解释。
- 使用 Performance 的持续时间增量，保留采样窗口定义。主线程工作量与并行网络时间不能直接相加。Network.responseReceived 的事件时间可能晚于网络完成，不用负的事件差计算正文下载；优先使用网络 timing 的阶段时间。
- 资源解压总量不等于实际执行代码总量。qiankun 预取会取得其他工作站的资源，但不能据此认定它们都已执行。
- 局部资源覆盖实验必须断言覆盖命中和候选实际执行。本次 Fetch 被缓存绕过时覆盖数为 0，已废弃；最终两组均禁用缓存，候选函数每页调用 10 次。没有命中计数的“优化前后”不可用。

## JSON 兼容层与同步持久化热点

- 老内核上的 core-js JSON 包装可能远慢于原生实现。CPU Profile 显示 `persistedState.setState → stringify` 时，先量化真实状态长度、调用次数和逐字等价；不要记录状态内容。
- 本次约 62 万字符的会话状态：兼容序列化通常 100～120 ms，原生约 3 ms，结果一致。最后存储层做同值去重，仍然已经支付了前面的序列化成本。
- 候选在 HTML 中、依赖 polyfill 之前捕获原生函数，检查 Symbol 与孤立代理字符语义，仅给持久化路径使用。其他引擎保留兼容回退；不全局替换 JSON，不改变 reducer、存储键、同步写入或异常传播。
- 必须验证大对象、日期/undefined/非有限数/Symbol、自定义 toJSON、循环对象和 BigInt 异常，以及后续 polyfill 包装不改变捕获函数。再验证真正构建产物的登录、科室、数据人数和序列化一致性。
- 本次交替 3 对的局部替换实验首屏中位数约 7.10→5.03 秒，主线程约 6.14→5.22 秒；这是诊断实验收益，不代替发布资产上的最终性能验收。持久化测试规范继续遵循 `dfhis-frontend-unit-test-guide`。

## 系统环境和临时测试清理

- 从 WebView2 SystemInfo 验证实际 GPU 状态。本次 Win7 只有标准 VGA 驱动，软件渲染为 true，SwiftShader、GPU 合成和栅格化均为 software；Win11 是正常 Iris Xe 加速。不能仅凭 CPU 年代或设备管理器“状态正常”代替图形能力证据。
- 驱动须按硬件 ID、机型和操作系统匹配。诊断任务不自动安装驱动或重启；按会话授权安排，并在安装后复核实际 GPU 功能状态。
- 临时宿主使用独立用户数据目录，调试端口只监听 loopback，通过 SSH 隧道访问；只停本次进程，不按 chrome/msedgewebview2 名称批量杀进程。
- **临时原客户端启动可能改写 HIS 自定义协议注册**。启动前备份 `HKCR\HISDanDianDL`；测试后仅在注册仍指向本次临时路径时恢复，避免覆盖别人后续操作。删除临时目录前验证协议已指回正式程序。
- Win7 PowerShell 2 的编码、框架与命令长度有限。长脚本用临时 UTF-8 BOM 文件经 SCP 投递执行并清理；不要把双层 EncodedCommand 无限拼长，也不要假定 Console.In 在该 SSH 主机能读取输入。
- 构建缺 .NET Framework 引用程序集时可用隔离的官方 ReferenceAssemblies NuGet 包；目录存在不代表引用 DLL 齐全。无需为编译直接升级测试机系统框架。

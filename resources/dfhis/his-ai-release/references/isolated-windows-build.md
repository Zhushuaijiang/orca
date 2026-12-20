# 隔离 Windows 包构建补充（2026-10-17 实证）

来源：节点医院自动发现/患者工具就绪修复，0.1.2610171。最终在原生 Linux x64 的隔离 Docker + Wine 构建 NSIS，实际安装器内ASAR、干净源SHA、完整下载哈希均核对；macOS ARM64 上的 amd64 Docker/Wine 备用构建在rcedit阶段QEMU断言失败，没有将其失败产物发布。

- ARM Mac 不把 amd64 Wine 容器视为可靠Windows构建机。原生Linux x64隔离构建可用；失败不通过关闭signAndEditExecutable来绕过，避免图标/版本资源丢失。
- 检查锁文件resolved主机，不只看--registry。客户端锁文件中的公共包也可能固定在阿里云私服；单独传public registry不会消除401。使用现有授权凭据的只读userconfig挂载，放在项目和打包文件白名单之外，不打印token。安装完成后保持锁定版本和integrity校验，验包确认凭据未嵌入；清理容器后再清理认证副本，用户原配置保留。
- 部分基础镜像默认NODE_ENV=production。构建需要显式 `npm ci --include=dev --ignore-scripts`，否则只装运行依赖，vue-tsc/electron-builder/7zip-bin缺失。不要因此修改package.json或重写锁文件。
- 初次补齐Wine工具链时保留任务专属容器直到成功，避免--rm在下一阶段失败后丢掉全部依赖安装进度。安装软件/更换软件源仅在临时容器内，不改服务器全局Docker/apt/代理配置。
- 在无Git容器中不要伪造build-info。先在实际干净checkout生成真实完整SHA与dirty状态；固定/核验进入容器的产品源码，再保留这份身份记录。辅助下载工具和认证不能混入产品白名单。
- 直接调用electron-builder不会继承npm run自动注入的npm_config_*镜像变量。网络慢时显式沿用项目声明的二进制镜像；预取Electron ZIP需先与官方同版本SHASUMS256核对，再通过已锁定builder支持的electronDist目录交付，不覆盖正在写入的下载缓存或把其他平台ZIP改名。
- Wine资源编辑/NSIS过程需要显示服务时，使用同一隔离容器内Xvfb，不操作宿主GUI。不把生产文件编辑、收费或临床保存当打包测试。
- NSIS内嵌归档遇7zip-bin 21.07的BCJ2 CRC问题，使用官方新版7zz，并核对下载release digest；保留真实CRC/ASAR/元数据校验，不跳过安装器内部提取门禁。
- 通过后从EXE内生成compatibility manifest，并与win-unpacked的ASAR哈希相等；核对prod、版本/displayVersion、目标SHA/dirty:false、桥接口和主渲染合同。只发布这一份已冻结EXE，不将多个同版本候选的不同字节混用。
- 下载中心与平台/节点是独立链路：分别确认版本、完整下载字节与SHA256/SHA512、Range、feed路径，以及节点push回执。Windows发行不等于做过Windows真机安装；无真机时明确边界。Mac缺Developer ID/公证依主技能保留旧包，逐平台显示各自版本。

# 参数化切换计划合同

仅在使用`scripts/switch_containers.py`时阅读。此脚本运行在目标Linux主机或该主机的受控运维容器；默认不连接Docker，只有`--execute`才切换。它不读取SSH凭据，也不跨主机发布。

## 输入与证据

计划JSON含原Docker Config.Env等机密，置于mode0700的本站release目录、文件0600，绝不放进镜像/可分发ZIP/聊天输出。

| 字段 | 内容 |
|---|---|
| site | `qc199`或`df5178`，只能选实际当前主机对应环境 |
| dockerDaemonId | 经已确认目标SSH通道执行`docker info --format '{{.ID}}'`取得，执行前再次比对，不能跨站复制 |
| releaseId | 独一无二的短发布ID，字母数字点下划线连字符，最长64字符 |
| sourceCommit | 已验证、已推送源码提交，40位hex |
| targets | 按切换顺序列出的服务，不能重复；Web放在上游之后 |
| targets[].service/container | 取主SKILL所列本站服务；脚本固定白名单，排除1.54生产qc-server/qc-web |
| targets[].image | 候选`sha256:`加64位hex，不使用可变tag执行切换 |
| targets[].before | 本次发布前该服务完整`docker inspect`对象，含Id/Name/Image/Config/HostConfig/NetworkSettings |
| targets[].http | API为实际port与paths=["/health","/ready"]；platform为实际port与paths=["/health"]；其他不填 |
| protected | 未更新服务的完整inspect对象，包括本站ETL/platform/PG/Redis等实际保护集合；不要把目标容器重复放入 |
| batchGate | container/database/user/schema，来自该站API实连PG确认；schema须普通SQL标识符 |
| restartWebForDns | 上游有更新而targets无Web时必须true；targets已含Web时通常不填 |
| preflight | 下述预检回执，绑定计划与实际证据 |

目标服务可从api/web/worker/etl/platform选择。非Web目标要求批次门禁；API/platform还要求HTTP readiness。脚本会保留before的Config与HostConfig，只替换Image并还原网络，避免借候选image Env覆盖医院设置。

## 生成回执

先实际完成测试、候选源码/pyc比对、非目标文件保留验证、普通UID可读检查、该站profile只读探针、必要schema检查，并保存原始证据摘要。不能为通过脚本而手工填“passed”。这是本地root维护的执行收据，不是对证据真实性的独立签名/安全边界。

在这些验证全过、且镜像和基线ID仍一致后，在受保护进程内为已构造的`plan`字典加入：

```python
import hashlib, json, time
binding = json.dumps(plan, sort_keys=True, separators=(',', ':')).encode()
plan['preflight'] = {
    'passed': True,  # 只能由上面实际检查的成功分支产生
    'sourceCommit': plan['sourceCommit'],
    'planDigest': hashlib.sha256(binding).hexdigest(),
    'targets': {t['service']: {'image': t['image'], 'baselineId': t['before']['Id']}
                for t in plan['targets']},
    'beforeEngineRevision': verified_before_engine_revision,
    'candidateEngineRevision': verified_candidate_engine_revision,
    'expiresAt': int(time.time()) + 1800,
}
```

此处binding是加入preflight之前的整个plan，包含医院配置快照与网络；不能先放一个空preflight再散列。改动任何service、image、before、protected、batchGate或DNS计划后，原回执失效，需按变化重做预检。脚本在dry-run检查绑定和到期，在execute后立即再核现场baseline；不接受过期回执绕过。

两个engine revision须来自真实运行/候选预检且为相同64位摘要。该参数化helper只覆盖**引擎摘要不变**的发布（本次提示词/智能匹配即如此）。引擎本身变化时需要提交入口维护冻结与消费者暂停的耦合发布，先按主流程完成该部分，不能用此脚本顺序换镜像制造API/worker混合版本。

## 调用与恢复

```bash
python /ABS_SKILL/scripts/switch_containers.py /PRIVATE_RELEASE/switch-plan.json
python /ABS_SKILL/scripts/switch_containers.py /PRIVATE_RELEASE/switch-plan.json --execute
```

默认dry-run既不SSH也不执行Docker；可用于审阅服务范围与计划摘要。execute使用`/opt/yiai/.qc-ai-release-SITE.lock`互斥，写入root-only的`switch-journal.json`和`switch-result.json`。没有Docker/源路径/主机Python时依主流程选择已验证的运维解释器，不能把helper本身作为重新安装系统依赖的理由。

切换结果不含Env。journal记录oldId/newId/backup/阶段；创建失败也有原容器记录。正常异常会自动逆序恢复，并保留新失败容器。若进程被强杀：先读journal，对照实际inspect，恢复旧名与别名后start并验健康、刷新Web DNS；**不要盲目再次--execute**。存在同名rollback时脚本拒绝，保留事故现场。

脚本的成功条件仅是选定容器健康、配置/网络保持及保护集合不变。还必须做主流程中的nginx认证业务调用、源码/镜像再核、Compose持久化与镜像包校验，才能回报发布完成。

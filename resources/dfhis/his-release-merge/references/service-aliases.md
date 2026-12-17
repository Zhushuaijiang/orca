# 本机微服务别名与端口映射

来源：用户于 2026-10-13 提供 `C:/Users/13406/Desktop/微服务端口对照表.md`。以下是该文件的技能内快照；本机源文件存在时优先读取，并报告与快照的差异。端口/数据库是历史记录，不据此认定当前部署状态。

映射用途：旧 Jenkins 服务名称 → 新仓库名称。仍须核实本机 Git 仓库和清单来源提交。`~~删除线~~` 记录可作历史别名线索，不自动认定服务已停用或不需合并；新名称为空时不补猜映射。相近拼写（如 linchuang/lingchuang、ykf-jichufw/ykf-jichuyw）须有额外证据，不能自动改名。

## 本机代码补充证据

- `mic-lc-menzhenjz → df-mic-lc-menzhen`：2026-10-13 只读核实正式仓库的 `settings.gradle` 包含 `include 'mic-lc-menzhenjz'`，对应模块 `build.gradle` 的 `archiveName = 'lc-menzhenjz.jar'`；与原表的 `lc-menzhenjz → df-mic-lc-menzhen` 一致。此映射来自代码证据，不是模糊匹配；来源分支仍须逐条验证。
- 清单拼写 `winbff-lingchuangmz` 与原表 `winbff-linchuangmz` 不同；现有仓库构建产物为 `winbff-linchuangmz.jar`，不能仅凭相近拼写自动认定清单别名。
- `agg-feiyongkz → df-agg-feiyongkz`（2026-11-19 SP20 批次远端探明）：仓库在 GitLab `df-his-backend/cw` 组，**本机聚合目录没有克隆**；远端存在 `release_2.15.3_SP20_261013`（5ff0bdd4）与 `feature-DFHIS-32642`（1226d615）。清单命中时直接克隆到隔离区，勿判"本机无仓库、无法处理"。
- `df-wuzi`：原表写 `df-mic-wuzi`，本机实际仓库是 `backend/ykf/df-mic-wuzixt`（2026-11-19 用户确认映射 df-wuzi → df-mic-wuzixt）；本地不存在名为 `df-mic-wuzi` 的仓库，验证来源分支须 clone + fetch 后进行。

# 微服务端口对照表

| 原微服务名称\[jenkins\] | 新微服务名称 | 对应的数据库 | k8s集群暴hos露端口号 |
| --- | --- | --- | --- |
| his-gateway | df-his-gateway | 无 | 9000 |
| gy-jichufw | df-mic-jichufw | df\_zhushuju | 9001 |
| gy-bingrenzsy | df-mic-bingrenzsy | df\_bingrenzsy | 9002 |
| gy-mobanku | df-mic-mobanku | df\_bingli | 9003 |
| gy-renwugl | df-mic-renwugl | gy\_renwugl | 9004 |
| dfmessage-service | df-mic-message | df\_message | 9006 |
| df-authorization | df-mic-oauth2 | df\_authorization | 9007 |
| oss | df-mic-oss | df\_oss | 9008 |
| ~~onecenter-service~~ | ~~df-his-op-service~~ | ~~df\_opm~~ | ~~9009~~ |
| gy-biaodan | df-mic-biaodan | df\_biaodan | 9010 |
| lc-zhuyuan | df-mic-lc-zhuyuan | df\_lc\_zhuyuan | 9011 |
| lc-menzhenjz | df-mic-lc-menzhen | df\_lc\_menzhen | 9012 |
| lc-shenqingdanzx | df-mic-shengqingdan | df\_shenqingdan | 9013 |
| lc-bingliku | df-mic-bingliku | df\_bingli | 9014 |
| lc-binglizk | df-mic-binglizk | df\_yiliaogl | 9015 |
| lc-jibingbk | df-mic-jibingbk | df\_yiliaogl | 9016 |
| cdr | df-mic-cdr | df\_cdr | 9017 |
| cdss | df-mic-guizeyq | cdss\[mysql\] | 9018 |
| jd-api | jd-api | jk\_waibujk | 9019 |
| df-oapi-danju | df-oapi |  | 9119 |
| df-oapi-zhifu | df-oapi | df-oapi-zhifu | 9160 |
| gy-yiliaogl | df-mic-yiliaogl | df\_yiliaogl | 9026 |
| jj-guahao | df-mic-jj-menzhen | df\_jj\_menzhen | 9021 |
| jj-zhuyuan | df-mic-jj-zhuyuan | df\_jj\_zhuyuan | 9022 |
| jj-piaojugl | df-mic-piaojugl | df\_piaojugl | 9023 |
| df-buliangsj | df-mic-buliangsj | df\_yiliaogl | 9024 |
| gy-report | df-mic-report | df\_report | 9024 |
| gy-bingan | df-mic-bingan | df\_bingan | 9025 |
| df-gongzuoliu | df-mic-gongzuoliu | gongzuoliu | 9026 |
| df-cdc | df-cdc | df\_opm | 9027 |
| df-erjiku | df-mic-erjiku | df\_yaokufang | 9028 |
| agg-linchuangmz | df-agg-linchuangmz | 无 | 9029 |
| agg-shenqingdan | df-agg-shenqingdan | 无 | 9030 |
| agg-zhuyuancwgl | df-agg-chuangweigl | 无 | 9031 |
| agg-feiyongkz | df-agg-feiyongkz | 无 | 9032 |
| agg-bingangl | df-agg-bingangl | 无 | 9033 |
| agg-jianchagl | df-agg-jiancha | 无 | 9034 |
| agg-jianyantmgl | df-agg-jianyan | 无 | 9035 |
| agg-yaokufang | df-agg-yaokufang | 无 | 9036 |
| agg-zhuyuanfyjf | df-agg-zhuyuanjf | 无 | 9037 |
| agg-zhuyuanyz | df-agg-zhuyuanyz | 无 | 9038 |
| agg-yibaogl | df-agg-yibaogl | 无 | 9039 |
| winbff-binglizk | df-bff-binglizk | 无 | 9041 |
| winbff-guahaosf | df-bff-guahaosf | 无 | 9042 |
| winbff-jichufw | wdf-bff-jichufw | 无 | 9043 |
| winbff-linchuanggy | df-bff-lingchuanggy | 无 | 9044 |
| winbff-linchuangmz | df-bff-lingchuangmz | 无 | 9045 |
| winbff-linchuangzy | df-bff-lingchuangzy | 无 | 9046 |
| winbff-yaokufang | df-bff-yaokufang | 无 | 9047 |
| winbff-yibaogl | df-bff-yibaogl | 无 | 9048 |
| winbff-zhuyuansf | df-bff-zhuyuansf | 无 | 9049 |
| ykf-jichuyw | df-mic-yaokufang | df\_yaokufang | 9050 |
| hisbff-cdr | df-bff-cdr | 无 | 9051 |
| df-zhufu | df-zhifu | df\_waibujk | 9052 |
| df-oapi-yibao | df-oapi-yibao |  | 9053 |
| df-oapi-node1 | df-oapi-node1 |  | 9054 |
| df-office |  | 无 | 9055 |
| df-sapi |  |  | 9057<br>9057 |
| df-adapter |  |  | 9058 |
| df-oapi |  |  | 9059 |
| yb-service | df-mic-yibao | 无 | 9061 |
| yb-yibaogl | df-mic-yibaogl | df\_yibao | 9062 |
| yb-hangzhou | df-mic-yibao-hangzhou |  | 9063 |
| winbff-bingan | df-bff-bingan |  | 9071 |
| df-wuzi | df-mic-wuzi |  | 9073 |
| ~~web-zhushujugl~~ | ~~df-web-zhushujugl~~ |  | ~~8001~~ |
| ~~onecenter-web~~ | ~~df-his-op-web~~ |  | ~~8002~~ |
| ~~cdss-web~~ | ~~df-web-guizeyq~~ |  | ~~8003~~ |
| ~~web-yibaogl~~ | ~~df-web-yibaogl~~ |  | ~~8004~~ |
| ~~web-bingangl~~ | ~~df-web-bingangl~~ |  | ~~8005~~ |
| web-cdr | df-web-cdr |  | 8007 |
| ~~web-binglizhikong~~ | ~~df-web-binglizk~~ |  | ~~8008~~ |
| ~~web-chuanranbingbk~~ | ~~df-web-chuanranbingbk~~ |  | ~~8010~~ |
| ~~web-buliangsj~~ | ~~df-web-buliangsj~~ |  | ~~8011~~ |
| ~~web-yaokuxt~~ | ~~df-web-yaoku~~ |  | ~~8012~~ |
| ~~web-biaodangl~~ | ~~df-web-biaodangl~~ |  | ~~8013~~ |
| ~~web-biaodanbjq~~ | ~~df-web-biaodanbjq~~ |  | ~~8014~~ |
| web-main | df-web-main |  | 8015 |
| ~~web-zhuyuanhsz~~ | ~~df-web-zhuyuanhsz~~ |  | ~~8016~~ |
| ~~web-guahaosf~~ | ~~df-web-guahaosf~~ |  | ~~8017~~ |
| ~~web-report~~ | ~~df-web-report~~ |  | ~~8018~~ |
| ~~web-message~~ | ~~df-web-message~~ |  | ~~8019~~ |
| ~~web-mobanbjq~~ | ~~df-web-mobanbjq~~ |  | ~~8020~~ |
| ~~web-yaofang~~ | ~~df-web-yaofang~~ |  | ~~8021~~ |
| ~~web-menzhenysz~~ | ~~df-web-menzhenysz~~ |  | ~~8022~~ |
| ~~web-pishi~~ | ~~df-web-pishisy~~ |  | ~~8023~~ |
| ~~web-shouma~~ | ~~df-web-shoumagl~~ |  | ~~8024~~ |
| ~~web-yiji~~ | ~~df-web-yijigl~~ |  | ~~8025~~ |
| ~~web-yewugymk~~ | ~~df-web-yewugymk~~ |  | ~~8026~~ |
| ~~web-erjiku~~ | ~~df-web-erjiku~~ |  | ~~8027~~ |
| df-ui | df-ui-docs | （内部前端文档） | 9090 |
| df-cdn | df-cdn |  | 9092 |
| df-dataforge | df-dataforge |  | 9075 |

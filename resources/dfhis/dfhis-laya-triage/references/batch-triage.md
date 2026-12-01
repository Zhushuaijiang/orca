# Laya 前置分诊 × 大模型精判

## 解决什么问题

Agent 流水线里绝大多数判断调用是**廉价重复**的，但钱都花在这里。本 skill 把这类判断
下沉给本地 Laya（实测 **5.5ms/条**、零 token 成本、数据不出本机），只把
**置信度低的少数**升级给大模型。

分工：

| 层 | 角色 | 职责 |
|---|---|---|
| 第一层 | **Laya**（本地，脚本负责） | 逐条分类/打分/门控，产出 `auto` 与 `escalate` 两组 |
| 第二层 | **你（Agent = 大模型）** | 只读 `escalate.jsonl`，做归因、给修复建议、写回结论 |
| 收口 | `merge.py` | 合并成 `final.jsonl`，并做**按类诊断** |

**不要**把整个数据集读进上下文自己判断 —— 那就退化回"全部交给大模型"，本 skill 的意义就在分流。

## 前置条件

Laya 本地服务必须在跑（默认 `http://127.0.0.1:8760`）：

```bash
curl -sS http://127.0.0.1:8760/health        # 期望 {"status":"ok",...}
```

没起就启动（任一）：

```bash
~/Desktop/启动Laya服务.command                # 桌面双击也行
cd ~/WorkBuddy/2026-09-23-06-26-50/laya-deploy && ./service.sh restart
```

---

## 工作流

### 第 0 步：标签集体检（**先做这步，比调阈值重要得多**）

拿 100~300 条**已有正确答案**的数据跑一遍分诊 + 合并，看 `report.json` 里的 `per_class`：

以下命令（以及本文档其余所有命令）都在**本技能目录**下执行 —— `scripts/` 与 `SKILL.md` 同级：

```bash
python3 scripts/triage.py --input sample.jsonl --field alert --truth sample-truth.jsonl --out cal-out
python3 scripts/merge.py --dir cal-out --truth sample-truth.jsonl
```

看三个信号：

| 信号 | 字段 | 含义 |
|---|---|---|
| **不可达类** | `unreachable_labels` | 模型对该类**一次都没输出过**。调阈值救不回来，必须改标签集 |
| **评测配置错误** | `eval_config_error` | 真值里有标签不在选项集合内 → 这些条目不可能判对，准确率被无条件拉低 |
| **弱类** | `weak_labels` | 召回 <30%，看 `top_confusion` 判断是定义重叠还是模型能力不足 |

**实测（240 条 HIS 告警 × 7 类，`multilingual`）**：

| 真值类 | 召回 | 易混向 |
|---|---|---|
| `primary_key_duplicate` | **100%** | — |
| `null_or_missing` | **100%** | — |
| `type_mismatch` | **100%** | — |
| `encoding_garbled` | **100%** | — |
| `referential_integrity` | 73% | → null_or_missing(5)、primary_key_duplicate(3) |
| `other` | 13% | → null_or_missing(25) |
| **`business_rule_conflict`** | **0%**（60 条全错） | → other(44)、null_or_missing(15) |

结论很反直觉：**模型在 5 个类上其实是 94.7%**（142/150），7 类总分只有 60.8%，
几乎全是被那 1 个不可达类 + 1 个垃圾桶类拖下来的。**先修标签集，别急着微调模型。**

而且它给不可达类的样本打的是 **conf 0.94~0.97 的高置信错答** —— 所以**光靠 confidence 门控抓不住它们**，
必须靠第 0 步的按类体检。

### 第 1 步：校准阈值

```bash
python3 scripts/calibrate.py --dir cal-out --truth sample-truth.jsonl --target-accuracy 0.95
```

**实测 240 条的两条曲线**（同一批数据，只改 state 构造方式）：

| 阈值 | state 只喂 `alert` | state = `view + column + alert` |
|---|---|---|
| 0.50 | 覆盖 47.9% / 精度 82.6% | **覆盖 55.0% / 精度 87.1%** |
| 0.60 | 覆盖 34.6% / 精度 91.6% | **覆盖 47.9% / 精度 90.4%** |
| 0.70 | 覆盖 30.4% / 精度 94.5% | 覆盖 39.2% / 精度 93.6% |
| 0.80 | 覆盖 25.8% / 精度 95.2% | 覆盖 33.8% / 精度 93.8% |

→ **把结构化上下文一起喂进去（默认行为）在 90~94% 精度区间全面更优**，覆盖率多 5~13 个点。

⚠️ 阈值**必须用与线上完全相同的输入构造 + 模型 + preset 扫**。换一种 state 拼法，
conf 分布就变了（只喂 alert 均值 0.480 vs 补上上下文 0.586），阈值不能互相搬用。

### 第 2 步：跑分诊（本地、快、不花 token）

```bash
python3 scripts/triage.py --input alerts.jsonl --preset data_quality_core \
    --model multilingual --conf-threshold 0.60 --out triage-out
```

| 参数 | 说明 |
|---|---|
| `--input` / `-i` | 输入文件；`-` 或省略读 stdin |
| `--format` | `auto`(默认，按扩展名猜) / `jsonl` / `json` / `csv` / `lines` |
| `--field` | 主字段；默认自动猜 `text/alert/content/message` |
| `--compose` | 显式指定拼进 state 的字段（默认：主字段 + 行内其它标量字段） |
| `--no-compose` | 只用主字段（旧行为，覆盖率更低） |
| `--exclude` | 组合时排除的字段 |
| `--truth` | 可选。**仅用于推理前的标签泄漏预检** |
| `--preset` | `data_quality`（4 问全量）/ `data_quality_core`（只 category，**推荐**）/ `agent_guard` |
| `--model` | `multilingual`(默认，中文用这个) / `english` / `typed-decisions` |
| `--conf-threshold` | 低于此值升级，默认 `0.60` |
| `--chunk` | 单次前向塞多少条，默认 `32`（平台期，再大无收益） |
| `--batch-size` | 每个 HTTP 请求多少条，默认 `512` |
| `--amp` | fp16。**MPS 上实测是负收益（0.925x）**，仅 CUDA 值得试 |

产出：`auto.jsonl`、`escalate.jsonl`、`summary.json`。

### 第 3 步：把升级队列交给任意 LLM（`llm_bridge.py`）

**不要手写 `llm.jsonl`。** 手写意味着你要把 125 条条目读进上下文自己判断 ——
既贵又慢，而且没有打包、缓存、泄漏清洗和成本核算。

```bash
# 先看要花多少钱（不发任何请求）
python3 scripts/llm_bridge.py --dir triage-out --dry-run \
    --model gpt-4o --model-fast gpt-4o-mini --price-in 2.5 --price-out 10

# 真实调用（任意 OpenAI 兼容端点；本地模型把 base-url 换掉即可）
python3 scripts/llm_bridge.py --dir triage-out --provider openai \
    --model gpt-4o --model-fast gpt-4o-mini --tier-threshold 0.5 \
    --pack 12 --merge --truth sample-truth.jsonl

# 没有 key：产出 prompt 包，交给你（当前会话的 Agent）来答
python3 scripts/llm_bridge.py --dir triage-out --provider agent
#   → triage-out/llm_prompt.md （序号是全局连续的，不要改）
#   → 你照它作答，写成 triage-out/llm_answers.json
python3 scripts/llm_bridge.py --dir triage-out --import triage-out/llm_answers.json --merge
```

后端：`openai`（覆盖 OpenAI/DeepSeek/Kimi/通义/智谱/OpenRouter/vLLM/LM Studio/Ollama）、
`anthropic`、`gemini`、`ollama`、`agent`、`mock`。零第三方依赖。

| 参数 | 说明 |
|---|---|
| `--pack` | 每请求塞多少条，默认 10~12 是拐点；再大会漏答 |
| `--max-pack-chars` | 单包字符上限，默认 6000（只限条数会做出超长请求） |
| `--model-fast` / `--tier-threshold` | 分档：`conf >= 阈值` 走便宜模型 |
| `--cache` / `--no-cache` | 内容哈希缓存，跨进程持久化。同批数据重跑 **0 请求** |
| `--dry-run` | 只出成本预览与基线对比 |
| `--import` | 回收外部（Agent/人工/别的工具）产出的答案 |
| `--keep-prob` | 保留 Laya 的 top-k 概率，默认 2（完整概率字典是纯 token 浪费） |
| `--include-reasons` | 把升级原因也塞进 prompt。**实测无增益，默认关闭** |
| `--concurrency` | 并发请求数 |

产出：`llm.jsonl`、`llm_bridge_report.json`（用量/成本/节省比例）。

**实测（125 条升级项，pack=12，gpt-4o / gpt-4o-mini）：**

| | 调用数 | 输入 token | 输出 token | 成本 |
|---|---|---|---|---|
| 朴素实现（逐条、整条入 prompt） | 125 | 60,909 | 15,000 | $0.3023 |
| `llm_bridge.py` | **11** | **7,902** | **2,910** | **$0.0426** |
| 省下 | 91.2% | 87.0% | 80.6% | **85.9%** |

### 第 4 步：合并与诊断

```bash
python3 scripts/merge.py --dir triage-out --truth truth.jsonl
```

产出 `final.jsonl` + `report.json`（自动率、分队列精度、**按类召回**、不可达类告警、泄漏/配置告警）。

**端到端实测（240 条 HIS 告警）**：整体精度 **64.2% → 85.4%**（auto 90.4% / LLM 队列 80.8%）。

本目录 `demo-triage/` 有可一键复现的完整样例（240 条 HIS 告警 + 标准答案）。

---

## 性能：实测 6.5x，怎么来的

单条 `system_one` 35.7ms → **批量 5.5ms/条**（240 条 1.32 秒，181 条/秒）。四件事叠加：

| 手段 | 收益 | 说明 |
|---|---|---|
| 走批量端点 `/decide/batch` | ~1.8x | 上游 `system_one` 把 batch 维度写死成 1；`laya_batch.py` 解开了它。chunk=16~32 是平台期 |
| 精简预设 `data_quality_core` | ~4x | 4 问压成 1 问。**实测 Q=1 与 Q=4 的 category 结果逐条完全一致、conf 零漂移**，所以这是白拿的 |
| 结构化 state | ~+5 个点覆盖率 | 见第 1 步的曲线 |
| 精确去重 | 视数据而定 | 模型是确定性的（重复两次 conf 最大差 0），同文本只推理一次 |

**关键：问题数 1 问 vs 4 问、chunk 16 vs 64，结果完全一致**（240 条逐条比对，标签 100% 相同、
conf 最大差 0.0000）。所以只保留有分辨力的字段毫无代价 —— 实测 `needs_human`（真/假两组 noul
均值 0.361 vs 0.170）、`blocks_pipeline`（0.396 vs 0.336）、`severity`（非单调）三个字段
都不产生有效信号，纯烧算力。

---

## ⚠️ 七个必须知道的坑

**1. `confidence` 是归一化香农熵 `1 - H(p)/log k`，不是准确率。** `0` = 分布均匀 = 等价乱猜。
阈值不能拍脑袋，必须用第 1 步扫出来。另外 `choice:11+` 的出厂温度被库主动钳制，选项数 ≥11 时 conf 不可信。

**2. 标签泄漏会让评测虚高到离谱。** 把与答案等价的列拼进 state（数据集构造留下的簇标签、
批次号、上游派生列），模型等于在旁边看到答案。`triage.py --truth` 会做纯度预检并自动排除：
实测我自己的 demo 数据里 `template` 字段与真值一一对应，喂进去后 auto 精度从 90.4% 虚报到 94.1%。
**评测时必须用与线上相同的字段集，且先过一遍泄漏预检。**

**3. 别把模型加载时间算进吞吐。** 首次请求会带上一次性的权重加载（实测 29.6 秒），
如果从请求发出开始计时，240 条会算成 7.7 条/秒（看着像"比宣传慢 20 倍"），实际纯推理是 181 条/秒。
`triage.py` 已把这段单独拆到 `startup_s`。

**4. `auto_rate` 低不一定是阈值问题。** 先看第 0 步的按类召回 —— 如果存在不可达类，
那是标签集的病，调阈值只能把患病样本更多地推给大模型（覆盖率白掉，精度换不来）。

**5. 不可逆动作一律升级。** auto 只用于打标签、归档、排序。删数据、拒单、放行这类
不能让没有评测支撑的 auto 队列执行。

**6. 发给大模型的载荷必须先剥壳。** `escalate.jsonl` 里带着 `meta.truth`、`meta.rationale`、
`meta.template` —— 这是**答案本身**。朴素实现把整条记录塞进 prompt，等于让模型抄答案，
评测会虚高到完全没有参考价值。`llm_bridge.py` 默认强制剥离（`_strip_leaks`）。
同时 `laya.category.probabilities` 的完整概率字典（7 个浮点）对判断零信息量，只留 top-2。

**7. 序号必须全局连续，解析必须宽容而取值必须严格。** prompt 里的序号就是回收时的对齐键，
用"包内从 1 开始"编号会导致除第一包外**全部答不上**（现象：模型明明答了，回收说全缺）。
回收侧用**允许序号集合**而非区间校验，因为缓存命中会在序号里留空洞。
解析要能救回前言/围栏/JSONL/字符串型 confidence（已压测 9 种畸形输出，见
`demo-triage/test_parser.py`），但**序号越界、标签不在闭集内的一律丢弃** —— 宁缺勿错，
缺失条目重新排队好过写入一条假结论。

---

## 参考：去不去得掉那个坏类

实测把不可达的 `business_rule_conflict` 从选项集去掉（7 类→6 类，同一批 240 条）：

| | 7 标签 | 6 标签 | Δ |
|---|---|---|---|
| 整体精度 | 60.8% | **67.1%** | +6.3 |
| auto 精度 | 90.4% | **93.4%** | +3.0 |
| auto 率 | 47.9% | 37.9% | −10.0 |

是**精度换覆盖率**的交易，不是免费午餐。换算成成本：设一次大模型调用 = 1 单位、
一个错误 auto 决策 = C 单位，则两条路径成本相等在 **C ≈ 4.8**。若错决策比一次大模型调用贵 5 倍以上，去类更划算。

**但别顺手把 `other` 也删了**：实测删掉 `other` 出口（7 类→5 类）反而更差（94.7% → 90.0%），
模型会把不确定的样本硬塞进错误的实体类。保留一个逃生口是有用的。

## 打包与分发（上传到技能池）

技能包的**规范名**就是 frontmatter 里的 `name`：`dfhis-laya-triage`（东昉平台前缀 `dfhis-`）。
打包与分发脚本：`laya-deploy/tools/pack_skill.sh`（一键改名前缀 + 剔除内部字段 + 打包 + 校验）。
手工等价做法：

```bash
SK=.                                    # 在本技能目录下执行；也可指向任一副本，如 ~/.agents/skills/dfhis-laya-triage
NAME=$(basename "$(cd "$SK" && pwd)")
rm -rf /tmp/pack && mkdir -p /tmp/pack/$NAME
rsync -a --exclude '__pycache__' --exclude '*.pyc' --exclude '.DS_Store' "$SK/" /tmp/pack/$NAME/
# 平台前端只认 name + description 两个字段：剔掉 WorkBuddy 内部的 agent_created
sed -i '' '/^agent_created:/d' /tmp/pack/$NAME/SKILL.md      # Linux 用 sed -i
(cd /tmp/pack && zip -qr $NAME.zip $NAME)
# → 顶层是 dfhis-laya-triage/SKILL.md + scripts/，SKILL.md 必须在包内一级目录下
```

要点：
- **必须剔除 `__pycache__`/`*.pyc`**，否则不同 Python 版本的字节码会被一起上传（无用且可能被平台误当脚本）。
- **剔除 `agent_created`**：那是 WorkBuddy 本地记账字段。本地 SKILL.md 保留它（供 SkillManage 后续修改），
  只在打包产物里删掉 —— 平台现有技能（`dfhis-*`）的 frontmatter 一律只有 `name` + `description`。
- 脚本只用标准库（`urllib`/`concurrent.futures`），**不需要 `requirements.txt`**，装到任何环境都能跑。
- 目标平台的命名前缀按家族对齐（东昉：HIS 域 `dfhis-*`、测试域 `dft-*`、通用工具 `df-*`）；
  改名时 frontmatter 的 `name` 和目录名**必须同步改**，只改一处 agent 会找不到技能。
- **上传**：平台的技能上传接口是 `POST /api/skill-contributions`（`X-API-Key` 鉴权，JSON + base64），
  用 `laya-deploy/tools/push_skill.py` 一条命令推上去：`python3 tools/push_skill.py`。
  完整契约（字段校验、1MB/5MB 限制、幂等去重、上传后如何进池）见 `laya-deploy/SKILL_UPLOAD_API.md`。
- **上传 → 可用是四步，不是一步**：
  `①上传`（记录 `pending`）→ `②--to-pool`（池条目 `pooled`，未评分）→
  `③--promote <技能名>`（收录进技能包清单）→ `④--rebuild-pack`（重建 zip，否则别人下载到的还是旧的）。
  漏掉 ③④，别人拉包时看不到这个技能；漏掉 ④，包里清单更新了但 zip 没变。
  自检：`python3 tools/push_skill.py --pack-status --skill <技能名>`（免鉴权读包清单直链）。
- 上传后可用 `laya-deploy/tools/agent_matrix.py` 逐个 agent 验证（安装 + 冒烟 + 输出一致性比对）。
- **改完 SKILL.md 要重新上传**：贡献版本在上传那一刻就锁定了，平台不会自动跟进；
  否则后续 `promote` 会把**旧版** SKILL.md 一并拷进技能包（实测踩过）。

## 相关

- **怎么接任意 LLM、效率杠杆与成本明细** → `laya-deploy/LLM_BRIDGE.md`
- 服务部署、三原语细节、`confidence` 语义 → skill `laya-system-one-deploy`
- 五种协作模式的完整说明 → `laya-deploy/INTEGRATION.md`
- 批量推理实现与精度校验 → `laya-deploy/laya_batch.py`、`bench_batch.py`
- 命令行直接调用单条 → `laya decide --preset ... --state '...'`

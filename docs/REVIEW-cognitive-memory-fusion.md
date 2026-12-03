# 认知型记忆架构 × 光忆（dsh-memory-plus）融合评审

> 评审对象：仓库内已实现并跑通的 M0–M3 版本（`docs/ARCHITECTURE.md` 设计 + `lib/*` 实现），运行环境 DSH 0.2.2-rc.5 / desktop profile。
> 评审输入：外部提出的「六层 + 治理层 + 类人记忆网络」认知型记忆体系提案。
> 本文所有「现状实测」数字都来自对本工作区真实记忆库（`.dsh-memory`，223 条目）跑 `lib/recall.js` / `lib/store.js` 得到的可复现结果，不是估算。
> 结论先行：**提案的分层与治理方向是对的，但它的「类人网络」部分是成本最高的部分，不该先做；而光忆当前有四个会随规模放大而变质的缺陷，必须在加任何新能力之前修掉。**

---

## 0. 一页结论

| # | 裁决 | 内容 |
|---|---|---|
| 1 | **接受，立即修复** | 事实级 identity 不唯一：`factId = hash(path#text)` 让同一事实每落一个 journal 文件就多一个 id，实测同一轮召回里同一个 id 会被给出两次、5 条注入只对应 3 条不同的事实。跨天、跨周的同一事实没有任何合并点——这是「语义记忆」最便宜的入口，也是当前最大的规模风险（220 条 daily 里混有大量同事实的副本）。 |
| 2 | **接受，校正定价** | 打分权重与真实 token 成本脱节：`layer` 0.30 + `recency` 0.20 + `confidence` 0.15 = **0.65 分与查询无关**，而当前唯一决定相关性的 `lexical` 只占 0.25。`recall.maxTokensPerTurn=600` 是**估算 token**（`estimateTokens` 对中文按 1 字 = 1），600 估算 ≈ 600 个汉字，而多数分词器下 600 个汉字约 900–1200 真 token，与 `ARCHITECTURE.md` §3.1 承诺的「每回合 ≤600 token」不一致。 |
| 3 | **接受，优先级最高（安全）** | 提案 §9 的 Injection Resistance 是**当前架构的一个已知破口**：`Distiller` 的主输入 `renderTranscript()` 不区分"注入的历史记忆"与"用户真实发言"，两者都打上 `用户：` 前缀反复蒸馏，形成 `记忆 → 注入（标为用户）→ 再次沉淀` 的自我强化环；同时外部内容可经助手转述进入记忆。光忆**恰好没有**提案 §9 的来源可信分级。 |
| 4 | **部分接受** | 记忆类型：Scope×Class 二维设计正确；但**不要**按认知类独立存储成一个新 store。光忆的「层」已经是一个足够好的载体，应该把它解释成 `layer → (scope, class)` 的映射表（见 §2），并通过加字段而非换存储来容纳新维度。 |
| 5 | **有条件接受** | 关联记忆网络：`DERIVED_FROM / SUPPORTS / SUPERSEDES / CONTRADICTS` **现在就值得做**，因为它们本来就是「治理与晋升链」的边；而 `CO_ACTIVATED` + 激活传播模型（§3.3）**暂缓**——第一跳的相关性信号本身就弱，多跳只会更弱（见 §6）。 |
| 6 | **部分接受** | 认知层数：光忆的「五层存储」与提案的「六大子系统」不是同一种东西，不能一对一合并。应当保留光忆的**存储层**，把提案的 Acquisition / Encoding / Retrieval / Lifecycle 映射成**流水线阶段**，新增**唯一的稳定形态：可重放的派生视图**（derived projection）。 |
| 7 | **新增关键结构** | Layer 0 提案要求「持续参与形成、修正和组织」，这不可能靠 `agent/pre-step` 每轮现造 memory。应把治理决策落地为**可重放的派生视图**（工作区级，文件重建），这样才同时满足「持续参与」与「前缀缓存不可破坏」「读性能红线」（详见 §5）。 |
| 8 | **拒绝** | 后台独立「认知 Agent 团队」（Observer/Analyst/Consolidator/Curator/Decay/Auditor 六个各带 LLM 实例）。光忆已经在 `Distiller` 中把「抽取 + 判断 + 提醒合并」压进一次子代理调用；再拆六个只会把成本翻数倍且没有任何可观测收益。应保留**单次子代理 + 规则引擎 + 确定性维护任务**的混合模式。 |
| 9 | **拒绝（本轮）** | Neo4j / Redis / 对象存储分层。在单用户桌面 profile 下，Postgres 反而比 Markdown 文件更贵、更难 `grep`、更难 `git diff`。提案 §7「物理分层」需要在引入嵌入式数据库后再议。 |
| 10 | **校正前提** | 「所有重要记忆可追溯来源」在当前实现中**有洞**：`rules.md` 与 `notes/*.md` 由 `writeNote` 整体重写，`support` / `sessions` 的增量证据在跨进程并发写入时会被后写者覆盖。这也是为什么「Dependency / 依赖度」在光忆里比提案以为的更重要。 |
| 11 | **接受，属缺陷** | `memory_search(scope:"logs")` 调用 `searchEvents({query, limit}, undefined)` 缺少必填的 `sessionId`——按 `dsh-session-query` 的 `SessionEventSearchRequest`，这是逐会话接口，跨会话应用 `searchSessions`。提案 §6 的 Episodic 检索通道因此从第一天起就不可用（见 §3.4）。 |

---

## 1. 先对齐：两套架构在说什么

提案用的是「认知流程」语言（采集→编码→关联→存储→生命周期→检索 + 治理），光忆用的是「DSH 宿主约束」语言（注入位置→缓存成本→写入审计）。它们不是竞争关系，而是两个正交的关注点：

```
提案关注：记忆如何在时间中演化（知识论）
光忆关注：记忆如何在 DeepSeek Harness 的一次模型调用中被正确、廉价、安全地送达（工程论）
```

融合的正确姿势不是把六个子系统塞进 `lib/`，而是：

1. **保留光忆的物理边界**：A/B/C/D 四个注入通道、文件即真相、写入门禁、可解释召回。这四条是经过真实宿主验证的，提案里没有任何一条值得替换它们。
2. **把提案的六个子系统重新映射为「在哪个边界上做什么」**，只采纳能在现有边界内落地的部分。
3. **新增一个边界**：提案的「持续演化」需要一个**在回合之间运行的派生视图**（derived projection），这是光忆当前完全没有的结构，也是最大的架构建构缺口。

---

## 2. 逐条映射：提案 vs 现状

这一节先把提案 §2 的「Scope × Class」落到光忆现有的层上，再逐条裁决提案的六个子系统。提案说"这三者是归属范围而不是认知类型"，这个判断对光忆同样成立：光忆的 `layer` 现在混装了两种语义（`daily` 是 class，`project-rule` 是 scope×class）。

| 光忆 layer | Scope | Class | 说明 |
|---|---|---|---|
| `user-rule` | User | Semantic（约束型） | 进 A 层系统段，永不出现在召回里 |
| `project-rule` | Project | Semantic（约束型） | 同上 |
| `project-note` | Project | Semantic | 当前的主力召回层 |
| `daily` | Project / Global | Episodic | 原始情景，**这是最该被抽象的一层** |
| `weekly` | Project / Global | Episodic（聚合） | 已经是情景的压缩，但仍不是语义 |
| `skills` | Global | Procedural | 提案的「程序性记忆」，目前只有外壳 |
| `reminders` | User | Prospective | 提案的「前瞻性记忆」，结构上已独立成 JSONL，是所有层里最干净的 |
| —（缺） | — | **Working** | 提案的「工作记忆」在光忆里就是 `pre-step` 注入块本身，不是存储层 |

**关键结论：**光忆五层其实**已经覆盖了提案的五种认知类型**，缺的只是命名与晋升路径。所以不需要新建存储，只需：

1. 在 frontmatter 增加 `class:` 字段作为**显式标注**（默认由 layer 推导，允许覆盖，例如一条以 `daily` 形式落盘但实为语义的结论）；
2. 把 `Global` 从「另一个根目录」升级为**晋升目标**——目前 `notes/` 只存在于项目根（`store.js:270` 直接 `throw`），全局语义记忆其实没有落点。这是提案 §2 "Global 尤其重要" 在光忆里真正的缺口。

| 提案 | 光忆现状 | 融合裁决 | 理由 |
|---|---|---|---|
| 01 Memory Acquisition | `Distiller` 在 `turn-stopping`/`turn/end` 用子代理抽取；失败降级规则兜底；`reminders-extract` 正则并行 | **采纳，但限制来源** | 已存在且被实测跑通。缺的是**来源分级**；用户主动 `memory_write` 与子代理归纳目前写入同一条 daily 日志、同一 `confidence` 档位，可追溯性会混。 |
| 02 Memory Encoding | `gate.js` G1–G6（编码/复读/注入/脏 token/凭证/形状）+ `checkFact` 去重 | **采纳，作为单点写入契约** | 已经是全仓唯一的写入收口点，任何新增「候选记忆」「晋升」「抽象」都必须也过这一道。这是提案 §9「提取与写入之间必须有验证环节」的现成实现。 |
| 03 Associative Memory | **没有**。只有 `topic` 字符串 + BM25 词面 | **分层采纳**（见 §6） | 治理边（派生/支撑/替代/矛盾）价值高且成本低；共激活与传播模型价值低且成本高。 |
| 04 Memory Storage | `rules / notes / daily / weekly / skills` 五层 + 双根 + 可选 `reminders` | **采纳为唯一物理真相** | 提案的 Hot/Warm/Cold 是规模问题；当前规模（223 条）总量不足 1MB，分层存储是提前优化。 |
| 05 Memory Lifecycle | 只有 `forgotten.jsonl` 墓碑，**没有任何衰减/巩固/抽象** | **采纳，但先做 consolidation，不做遗忘** | 见 §4：当前最痛的不是「该忘什么」，而是「重复和同一事实的多个副本」。遗忘阶段在没有唯一 identity 之前做，会误删有价值的副本。 |
| 06 Memory Retrieval | 单通道 BM25 + 六项加权；「相关性另有一道门」 | **采纳多通道作为排序，保留「相关性另有一道门」作为唯一准入** | 提案的 `Score(m) = αSv + βSk + ...` 是**同一种错误**：试图用一个连续分数同时表达「相关」与「值不值得注入」。光忆在 `IMPLEMENTATION.md` 第 2 条已经踩过这个坑。融合后应改为 **准入（gate）→ 排序（多通道）→ 预算（裁剪）** 三段式。 |
| 治理层 | 分散：`gate.js`（内容安全）、`commands.js`（人删）、`Config`（开关） | **部分采纳：把「保护」抽成独立字段** | 提案「受保护记忆不能被生命周期删除」是对的，但治理不应成为一个新子系统；应成为 `protection: {pinned, user-pinned, derived-by}` 字段 + 统一检查点，被所有自动删除路径引用。 |
| Scope × Class 二维 | 单维 `layer` | **采纳为 `layer → (scope, class)` 映射** | 提案 §2 的核心洞察正确：Layer 是归属，不是认知类型。但不需要新存储，需要新字段与一张映射表（见本节上方表格）。 |
| 工作记忆/情景/语义/程序/前瞻 | daily(情景) / notes(语义/项目) / rules(语义约束) / skills(程序) / reminders(前瞻) | **几乎一一对应** | 光忆的五层其实已经覆盖提案五类记忆。差距在**命名与跨层合并策略**，不在结构。 |
| Memory Context Package（§6） | 注入块是单一 `<memory-recall>` 文本 | **有条件采纳** | 统一结构对模型友好，但注入块必须保持**纯文本、禁止裸 JSON**（`gate.js` 的 `PROMPT_INJECTION` 规则本身就禁止）。应改为文本小节（`activated / related / conflicts / pending`），字段名只在审计侧出现。 |
| 后台认知 Agent 团队 | 只有 `Distiller` 一个子代理 | **拒绝** | 见 §0 第 8 条。成本/观测收益比严重不划算。 |
| 五阶段路线 | M0–M3 已完成，M4/M5/M6 待做 | **重新排序** | 见 §9。提案的 Phase 1（数据模型 + 分层存储 + 基础 RAG）恰好是最不该做的——光忆在这上面已经做完并跑通了。 |

---

## 3. 必须优先修的四个缺陷（附实测）

### 3.1 缺陷一：同一事实没有唯一身份，召回重复且无法合并

**实测（223 条目，本仓库真实数据）：**

```
一个典型的召回结果（5 条注入，实际只有 3 条不同的事实）
  + mem_71087545 0.783 project-note  本仓库用 pnpm workspace…
  + mem_b4e523c4 0.543 project-note  测试用 node 内置 test runner…
  + mem_b41984a8 0.543 project-note  用户要求先出设计文档再开工…
  + mem_8b831243 0.468 daily         中文日期规则中裸规则如「下周」必须排在下周三之前…
  + mem_8b831243 0.468 daily         ← 同一条事实的第二份拷贝，白占预算
```

**根因**（`lib/store.js:23`、`lib/entries.js:19`）：

```js
function factId(path, text) { return makeEntryId(`${path}#${text}`) }  // ← path 参与了 id
```

同一事实出现在两个 journal 文件（例如 `daily/2026-12-01.md` 与 `daily/2026-12-03.md`）时得到两个不同 id——子代理本来就会重复沉淀同一结论，而 `appendJournalFacts` 只在**同一文件内**去重。实测：223 条里 `daily` 占 220 条，且同一 id 在同一轮召回中可被给出两次（§4 的样例查询里 `mem_e93979ee`、`mem_f4add267`、`mem_36988bb9` 都各出现两遍）。于是：

- 召回块里重复注入，白烧预算，且模型看到「同一条说了两遍」会以为是两件不同的事；
- 永远无法合并、无法累计 `support`、无法跨天判断「这个事实已被多次复现」——**提案最想要的那部分（反复出现→提炼规律）在数据结构上就不可能发生**；
- `forgotten.jsonl` 按 id 墓碑，删掉一个副本，另一个副本明天继续出现。

**修复（最小改动，无 schema 迁移）：**

```text
fact_id = hash(normalize(text))          // 归一化：空白折叠 / 全半角 / 去掉证据注释
entry.occurrences = [{ path, sessionId, turn, at, confidence }]
```

- `store.load()` 按 `fact_id` 归并；`support = occurrences.length` 而不是文件里的常量；
- 召回层再加一道文本级去重（归一化文本相同 → 保留 confidence 最高者，其余计入 evidence）；
- 通过覆盖测试来保证：一个事实写进 2 个 daily 文件，召回必须只出现一次。

> 这一步是提案 §4「去重」与 §4「抽象」的前置条件。**没有唯一身份，就没有记忆网络，也不会有巩固。**

### 3.2 缺陷二：打分把「放之四海皆准」当成了「相关」

**实测：**在当前真实库上跑 39 个候选（预算放宽到 100000），各分项占加权和的比例：

| part | 权重 | 平均贡献 |
|---|---|---|
| layer | 0.30 | **0.473** |
| recency | 0.20 | **0.774** |
| confidence | 0.15 | **0.700** |
| lexical | 0.25 | **0.091** |
| topic | 0.05 | 0.073 |
| pinned | 0.05 | 0.000 |

也就是说：一条笔记的分数里，**0.65 分是「它是笔记、它新、它置信度高」**，只有 0.25 分真正来自与本次查询的匹配。当前「相关性另有一道门」把不合格的挡在外面，所以这个问题**被掩盖**了；但一旦提案的多通道检索（图/时序/情景）加进来，每个通道都要经过同一个加权和，这个倾斜会立刻变成「新笔记永远排在旧但更准的记忆前面」。

**同时实测的第二个定价问题：**`estimateTokens` 把每个中文字符记作 1（`recall.js:41`），所以 `recall.maxTokensPerTurn` 的默认 600 实际允许**约 600 个汉字**的注入正文。而在常见分词器下 600 个汉字要占用约 900–1200 个 token，`ARCHITECTURE.md` §3.1 与 §12 承诺的「每回合额外 token ≤ 600」在中文场景下**被低估了约 1.5–2 倍**（英文则相反，被高估约 1.7 倍，因为 ASCII 按 4 字符/令牌计但实际更省）。建议：把预算口径改为**字符数**（确定性、可测、与语言无关），并在文档里明确写"字符"，不再借用 token 一词。

**融合建议（保留六项，重排为三段式）：**

```
准入  relevance(m) = lexical>0 ∨ topic>0 ∨ graph_path(m) ∨ pinned     // 与提案 §5 的"相关性"分开
排序  rank(m)      = α·lexical + β·graph + γ·temporal + δ·episodic      // 多通道，权重随任务类型调
成本  score(m)     = rank(m) × value(m)                                 // value = conf × (0.5+0.5·recency) × layer_trust
预算  按字符裁剪，pinned 先占位，剩余按 score 降序
```

与提案一致点：`V = w1·I + w2·C + w3·S + w4·U + w5·D` 中的 `D`（被依赖度）在**晋升/淘汰**时才用，不在**检索**时用。检索时用 `U`（was used recently）足够，`D` 的代价是每次都要遍历反向引用——实测当前规模下可行，但应先有索引。

### 3.3 缺陷三：记忆回流的注入通道（安全）

光忆有一半防线是对的：`engine.js` 的 `#situation()`（召回侧）排除了自己注入的块，`distill.js:184` 的 `userTextsOf()`（提醒抽取侧）也排除了 `<memory-` 块——否则检索会自我强化。

**但 `Distiller` 的主输入没有这道防线。** `distill.js:118` 的 `renderTranscript()` 遍历整个 turn slice，对 `user/message` 一律输出 `用户：${text}`（第 122–124 行），**不过滤 `<memory-recall>`**。而注入块恰恰就是一条 `role: 'user'`、`form: 'notice'` 的消息（`engine.js:42` `noticeMessage`）。于是每一轮被蒸馏的输入里，都混进了「历史记忆」与「本轮真实用户发言」，并且都被标成「用户：」。

由此形成两条污染路径：

**路径 A（自我强化 / 知识固化）**：`daily 事实 → 召回注入（标为"用户"）→ Distiller 再次蒸馏 → 写成新 daily 事实`。这正是 `ARCHITECTURE.md` §5.1 明确要防的「检索会自我强化」，只是防住了召回侧、漏了沉淀侧。后果是低置信度的推断会在若干轮之后被反复"确认"，`confidence` 永远停在 0.70，却看起来像是用户反复陈述过的事。

**路径 B（间接注入 / memory poisoning）**：`web_fetch` / `read` 返回的恶意文本 → 主 Agent 在回答中引用 → Distiller 从 `助手：` 那段归纳成"事实" → 写入 daily → 下次以 **user 角色** 注入。这一步之后，它看起来就是"用户说过的"。

注意 `renderTranscript` 对 `tool/result` 不取正文（只在 `tool/call` 记工具名，第 132 行），这点实现是对的——但它只挡住了**直接**注入，挡不住通过助手回答转述的**间接**注入。

而光忆**恰好没有提案 §9 所说的「记忆来源可信级别」**，所以两条路径写出来的东西与用户亲口确认的内容在数据结构上完全无法区分。

**融合修复（四条都便宜）：**

1. **`renderTranscript` 过滤注入块**（一行改动，堵住路径 A）：
   ```js
   if (event.type === 'user/message') {
     const text = textOf(event.data)
     if (text && !text.includes('<memory-')) lines.push(`用户：${text}`)   // 与 userTextsOf 保持一致
     ...
   ```
   更好的做法是看 `event.data.source?.kind === 'memory-plus'`，而不是靠文本前缀——前缀匹配会在用户真的讨论 `<memory-recall>` 时误杀。
2. **`provenance` 分级字段**（提案 §9 表格的直接落地）：
   ```text
   provenance: user-confirmed(0.95) > tool-returned(0.85) > file-extracted(0.7) > llm-inferred(0.55) > external-untrusted(0.3)
   ```
   `distill.js` 的 `#store` 对每条候选事实携带 `provenance`；子代理输出必须显式声明，**缺失一律降级为 `llm-inferred` 而不是默认 0.7**（当前 `distill.js:477` 对子代理结果硬编码 `confidence: 0.7`，与规则兜底的 0.45 只差一档，无法表达"这是模型归纳的"）。同时 `provenance` 应参与排序里 `value` 项的乘子，而不是只作展示——否则来源分级只是标签。
3. **注入块保留来源标签**：`<memory-recall>` 每行已有 `conf`，再加 `src`（如 `src=llm`），使模型可以自查"这条是模型推断的"。
4. **写入侧阻断链**：`checkFact` 的 `existing` 参数当前只传同一文件的事实（`distill.js:465`）——改为传入**当前工作区全部活跃条目**做近重复检测，防"同一个被毒化的句子换个 topic 反复写入"。这一步依赖 §3.1 的唯一身份，否则跨文件副本会让去重失效。

> 提案 §9 的 `Memory Isolation`（不同用户/项目污染）在光忆里已经由双根 + `wsKey` 基本满足；缺的是 `sensitive` 条目的**强制全局根**这条规则目前只在文档里，没有在 `writeNote` 里强制（`notes/*.md` 一律写项目根）。

### 3.4 缺陷四：`memory_search(scope:"logs")` 调用签名错误，全量历史检索实际不可用

**实测依据**（读运行时类型定义）：

```ts
// @deepseek-ai/dsh-session-query/src/types.ts
export interface SessionEventSearchRequest {
  sessionId: SessionId     // ← 必填：只搜"某一个"会话
  query: string
  ...
}
export interface SessionSearchRequest {
  query: string            // ← 这是跨会话的
  sessionFilters?: ...
}
```

而光忆的调用是（`lib/tools.js:71`）：

```js
const result = await sessionQuery.searchEvents({ query, limit }, undefined)
```

`sessionId` 缺失。两种可能，**都说明这条路径从没被真实跑过**：

- 后端拒绝 → 进 `catch` 或抛错，模型看到工具失败；
- 后端宽容 → 只搜了 `undefined` 对应的会话，等于**什么都没搜到**。

无论哪种，`ARCHITECTURE.md` §5.8「全量归档可搜」和 `DETAIL.md` 工具表里承诺的「搜索原始会话历史」在当前实现中都是**空承诺**。这直接让提案 §6 的 **Episodic Retrieval 通道**（"过去经历、操作过程和结果"）从第一天起就是坏的。

**修复：**

```js
const result = await sessionQuery.searchSessions({ query, limit })     // 跨会话
// 需要限定当前工作区时：
sessionFilters: [{ kind: 'cwd', value: roots.projectBase }]            // 具体谓词名以实现为准
```

并按 `SessionSearchPage` 的实际返回结构解析（不是 `result.hits`，类型见 `SessionSearchPage`）。**建议把这条加入 M3.5 的验收项**：真实查询一次，断言能返回跨会话命中。

---

## 4. 为什么「巩固」应该排在「遗忘」前面

提案把巩固（§4）与自主遗忘（§5）并列，但两者的前置条件完全不同：

| 动作 | 前置条件 | 光忆现状 |
|---|---|---|
| 去重 / 合并 | 唯一 identity | ❌ 缺（§3.1） |
| 抽象（情景→语义） | 能识别「同一主题的多个事实」→ 需要 topic + 共现统计 | 🟡 topic 已有字符串，但同一 topic 的跨文件聚合没有 |
| 关联（建边） | 需要「支撑/派生」来源 | ❌ 无 |
| 晋升（笔记→规则） | 需要 `support` 累计 | ❌ 当前 `support` 是文件里写死的 `1`（`store.js:204`） |
| 遗忘（休眠/归档/删除） | **需要上面全部** 才安全 | ❌ 只有墓碑 |

**结论：**先做 §3.1 的唯一身份 → 再做 §3.1 派生出的「按 topic 聚合 → 生成候选笔记」的**巩固 Pass**（一次子代理调用，产出候选而非直接改写）→ 最后才是遗忘。
**巩固 Pass 的最小形态（融合提案 §4 与光忆的写入门禁）：**

```text
触发：daily 新增事实数 ≥ N（或每 N 个回合）时，在 turn/end 后入队
输入：同 topic 下近期事实簇（fact_id 去重后 ≤ 30 条）+ 它们的 occurrence 列表
输出：{ candidates: [{topic, text, supports: [fact_id...], kind: 'procedural'|'semantic'}] }
处理：全部过 checkFact；不删除原始情景；候选写入 notes/ 并在 frontmatter 里
      记录 derived_from: [fact_id...]；conf 从聚类内最小值起步
审计：_meta/consolidation.jsonl 记录「哪条候选从哪些事实来、为什么」
```

这正好落实提案 §4 的「不要直接删除原始情景记忆，抽象结论保留来源链」。

---

## 5. 关键新增：把「持续演化」做成派生视图

提案最重要的设计原则是：

> **记忆不应该只是被存储，而应该持续参与形成、修正和组织 Agent 的知识体系。**

这句话在光忆里必须翻译成 DSH 的工程约束：

- 「持续」→ 不能在 `pre-step` 里现算（那是**每次调用一次**，且会拖慢红线 50ms）；
- 「参与修正」→ 需要一个在**回合之间**运行的机制；
- 「组织」→ 需要产出**对模型可见**的形态（注入）；
- 同时又必须**不破坏前缀缓存**（A 层字节不变）与 **不产生无输入回合**（`inject()` 不唤醒驱动，`IMPLEMENTATION.md` 已验证）。

因此引入 **`memoryIndex` 派生视图**——注意它是**工作区级、从文件重建的派生缓存**，而不是 `ctx.sessionProjections` 单元。理由要分清：`sessionProjections` 是「按会话、从 session 事件日志折叠」的状态；这里的索引要跨会话、跨文件，且事实真相在 `.dsh-memory/*.md` 而不是 session log。两者在 DSH 里的正确类比不同，但对外的形态约束一致：

- **纯函数式重建**：`build(files) → view`，删掉 `index/` 目录不丢任何信息；
- **增量**：用 `(path, mtime, size)` 只重算 dirty 文件，与现有 `store.signature()` 同一套机制；
- **永不成为真相**：召回只读它，写入只走文件；它失效时退化为当前的全量 `store.load()`。

```text
memoryIndex  （工作区级，非会话级；persist 在 P/index/memory.view.json）
  folder:     { topic → { ids, count, lastAt } }        // 便于「同主题合并」
  byEntity:   { entity → ids }                          // 轻量实体索引（文件路径/命令名/库名）
  edges:      [{ from, to, rel, w }]                    // 稀疏，见 §6
  clusters:   [{ id, topic, members, abstractable }]    // 巩固的输入
  stale:      boolean                                    // 由写入门禁在写入后置位
recompute:    turn/end 之后或空闲时，增量（只处理 dirty 的 daily/notes，不全量）
consume:      #recallText 只用内存结构读，不触发文件扫描
```

它是**可丢弃的**，满足提案 §7「向量/图/缓存都应是可重建的派生数据」，也满足 `practices.md` 的「真相在日志/文件，插件内存是派生缓存」。

**但要先做一个实测才决定要不要写这个视图**：现在 `pre-step` 的开销是多少。`ARCHITECTURE.md` §12 定的红线是 ≤50ms（并称实测一次召回 4ms），而当前 `store.load()` 在签名不变时直接命中缓存。记忆库从 223 条涨到万条量级后，`signature()` 对每个文件 `stat` 一次的开销会线性增长——**这才是派生视图真正的收益点**（把「每次召回 N 次 stat」降到「一次版本号比较」）。建议在 M4 开工前先补一个「1 万条合成库 + 实测 P95 延迟」的基准，用数据决定，而不是先写结构。

这一步是提案中最值得投入的**唯一结构性新增**：它让「巩固/多通道检索/关联激活」都有了一个可以挂载的地方，而不必每次重扫。

---

## 6. 关联记忆网络：现在做哪几条边，不做哪些

提案 §3 的关系表里，不是所有边都等价。按「是否有确定的写入来源」分类：

| 关系 | 写入来源是否确定 | 现在值不值得做 | 说明 |
|---|---|---|---|
| `DERIVED_FROM` | ✅ 巩固/抽象时由代码写入 | **做** | 抽象记忆必须能追到情景事实；这就是提案 §11 原则 7。落在 frontmatter `derived_from: [fact_id...]`。 |
| `SUPPORTS` | ✅ 同一 topic 下的 cross-file 重复即证据 | **做** | 就是 §3.1 的 `occurrences`，不需要独立边表。 |
| `SUPERSEDES` | 🟡 需要人工或规则判定（配置变更/结论被推翻） | **做（人工优先）** | 用 `supersedes: [fact_id]` + 召回时抑制被替代者。光忆真实库中已有先例（「已证伪的旧记忆与治理决定」）。 |
| `CONTRADICTS` | 🟡 LLM 判断，易误报 | **做成「候选冲突」** | 不自动删除，只生成冲突记录，下一次召回以 `conflict:` 小节呈现（提案 §6 的 `conflicts`），由用户或模型裁决。 |
| `PART_OF` | ✅ 由 scope/wsKey 天然表达 | **不需要** | 已有双根结构。 |
| `PRECEDES` | ✅ 由时间戳天然表达 | **不需要** | 文件与 `created/updated` 已足够。 |
| `RELATED_TO` | ❌ 无确定来源 | **暂缓** | 纯相似度的边，等于把 embedding 当成事实。 |
| `CAUSED_BY` | ❌ 需要因果推理 | **拒绝（当前）** | 误报成本极高，且无法验证。 |
| `CO_ACTIVATED` | ✅ 可由激活记录统计 | **暂缓** | 见下。 |

这句判语需要加一个前提。`CO_ACTIVATED` 与传播模型的问题**不是**候选池被无关条目污染（`no-relevance` 门每轮确实丢弃了 176–222 条，候选池并不脏），而是**即使通过了门的条目，相关性的信号强度也很低**：见 §3.1 的样例，一条关于「下周」日期解析的事实能进 top-3，仅仅因为查询里出现了「下周」这个词。在「勉强相关」的词面上做多跳扩散，第二跳只会比第一跳更弱。

因此 `CO_ACTIVATED` 与传播模型的**真正的门槛是一个可先测的量**：

```text
如果 embedding 召回能把「词汇无关但语义相关」的召回率从当前约 0（实测 §7）
提升到 >40%，且 false positive 可控，那么邻接扩散的边际收益才成立。
否则先做「静态边 + 一跳扩展」，不做传播。
```

这也回答了提案 §3.3 的最后一句「避免关联网络无限扩散」——光忆层面的正确答案不是设深度上限，而是**先让第一跳足够强**（把它交给 embedding 与 entity 通道），再谈多跳。

---

## 7. 检索：多通道采纳顺序与实测依据

光忆当前是**纯词汇检索**。实测（中文近义改写「我忘了上次是怎么调试解码器的」与英文改写「I forgot how I debugged the decoder last time」）的 token 化结果：

```
查 询（英文）：forgot how debugged decoder last time what did do
查 询（中文）：我忘 忘了 了上 上次 次是 是怎 怎么 么调 调试 试解 解码 码器 器的
库内事实（中文）：h.264 Baseline 8-bit 4:2:0 I/P 帧软解实现
```

其中「解码器」与库内「软解实现」之间**没有任何共享 bigram**（`解码` vs `软解`），BM25 永远召不回。这不是调参问题，是词汇方法的理论边界。

**采纳顺序（按「确定性能做到 + 成本」排序）：**

| 通道 | 确定能做吗 | 成本 | 采纳时点 |
|---|---|---|---|
| Keyword（现有 BM25） | ✅ 已做 | 0 | 保留为基线 |
| Temporal | ✅ 由 `updatedAt` 排序，**但必须与 relevance 门联用** | 低 | 立刻：用于「继续上次任务」类查询（提案 §5 的 temporal 通道） |
| Entity / Graph（文件路径、命令、库名、topic） | ✅ 确定性可做，无需 embedding | 中 | 立刻：`#situation` 已在抽文件路径（`PATH_PATTERN`），只需把「文件路径 → 相关事实」建成索引 |
| Episodic（会话日志） | ⚠️ 服务可用（`ctx.sessionQuery` 已在 base bundle 挂载），**但光忆当前调用写错**（§3.4） | 低 | **先修调用**（换 `searchSessions`），再考虑把日志命中作为召回的一个候选源，而不是只给模型工具 |
| Vector | ⚠️ 需要 embedding provider。实测当前 profile **没有** | 高（引入外部调用 + 索引重建 + 换模型即失效） | 第二阶段，**且必须先有用例证明它值得** |

> 注意：提案 §6 说「5 通道加权融合」，但其中 Vector 是本桌面 profile 里唯一**依赖外部服务**的通道，且会引入「模型更新导致历史向量失效」的运维问题。建议：Vector **作为可选增强**，权重为 0 时完全等价于当前实现——这正好满足 `ARCHITECTURE.md` §6 已写明的「不阻塞第一阶段」。
>
> 另外一条可直接借用的既有能力：`dsh-session-query-sqlite` 的 FTS 索引本身就是「会话历史的可用派生索引」。若它已覆盖全部历史，光忆**不需要**再造一套日志全文索引，只需把它的结果转成 `entries` 格式参与统一的排序与预算。

---

## 8. 治理层：不是新子系统，是字段 + 检查点

提案「治理层横跨全部六层」正确，但把它实现成独立子系统会与光忆现有的分散治理冲突。融合方式：

```text
写入侧：checkFact(provenance, protection)        ← gate.js 已存在，加两个参数
存储侧：frontmatter 新增 protection: user|auto|none, sensitive: bool
   读取侧：read 时再跑一次凭证扫描（已存在）
删除侧：只有 forget 命令能删；所有自动维护任务只能「降权/休眠/归档」
   审计侧：_meta/governance.jsonl —— 谁、为什么、对哪条
```

关键裁决（与提案 §5.3 一致）：

| 动作 | 自动 | 需确认 | 禁止 |
|---|---|---|---|
| 降权 / 休眠 / 摘要 | ✅ | | |
| 合并 / 替代 | ✅（保留 derived_from 链） | | |
| 归档普通记忆 | ✅ | | |
| 删除 `protection: user` | | | ✅ 永不允许 |
| 批量永久删除 | | ✅ | |
| 用户 `/memory forget` | 立即执行，不再二次确认 | | |

**与提案的分歧点（重要）：**提案 §5 认为「用户明确要求忘记时应立即执行，不必再次确认」。光忆**完全同意这是对的**，但当前实现并不满足这一点：`/memory forget` 只写墓碑（`commands.js:111`），**没有清理 `index/cache.*`、没有清理 `notes/` 里的副本**，而且——因为 §3.1 的 id 按 path 生成——**同一个事实的另一份副本换了 id，根本没被墓碑覆盖**。实测：跨文件的同一事实（如 `mem_8b831243`）在召回结果里出现两次，删掉其中一个 id，另一份下一次照常被召回。也就是说，"用户要求忘记"目前只执行了一部分。

修法有两步，缺一不可：先有 §3.1 的唯一身份（否则墓碑覆盖不到副本），再让 forget 把「整个 fact 的全部 occurrence 路径」都写入墓碑。

---

## 9. 交付路线（替换原 M4–M6 顺序）

原路线 M4 Astra → M5 治理 → M6 硬化。建议插入一个 **M3.5「身份与稳固」**，并把 Astra 移到治理之后——因为 Astra 的交接笔记本质上是「会话级的情景→语义摘要」，它需要唯一的 fact id 才能正确引用。

| 阶段 | 内容 | 验收（可观测、可复现） |
|---|---|---|
| **M3.5 身份与稳固** | `fact_id = hash(normalize(text))`；`occurrences` 聚合；召回文本级去重；预算改为字符计；`provenance` 字段 + 注入行 `src` 标签；**`renderTranscript` 过滤注入块**；**修 `searchEvents` → `searchSessions`** | 同一事实写入 2 个 daily 文件，召回**只出现一次**；`/memory why` 显示 `support=2`；注入块不再出现在蒸馏输入里（可审计）；`memory_search(scope:"logs")` 真实返回跨会话命中 |
| **M4 检索增强（无 embedding）** | entity/temporal 通道接入 `#situation`；**先做「1 万条合成库 + P95 延迟」基准**再决定是否引入 `memoryIndex` 派生视图；BM25 + entity 并联排序 | 「文件路径 → 相关事实」类查询召回率提升可测；`pre-step` P95 仍 ≤ 50ms |
| **M5 巩固** | 同 topic 聚合 → 一次子代理调用产出候选 → `derived_from` 链 → 写 notes | 构造 3 条同主题情景 → 生成 1 条 `derived_from: [3 ids]` 的笔记；原始情景**不被删除** |
| **M6 治理与遗忘** | `protection` 字段；状态机（active/superseded/dormant/archived/forgotten）；`/memory forget` 清理副本与缓存；冲突记录 | 受保护记忆在任何自动维护中不被删除；用户 forget 后 `search` 与 `recall` 双路径均不可见 |
| **M7 Astra 交接** | 压力触发 + 6 段交接；引用 `fact_id` | 交接笔记的「记忆指针」段能直接指到 `derived_from` 链 |
| **M8 硬化** | 跨工作区并发（实测未做）；索引重建性能；`notes` 并发覆盖防护 | 两工作区同时跑，`support` 增量不丢 |

> 注：`IMPLEMENTATION.md` 的「Not yet verified」里两项（第二工作区并发、无 subagent provider 的规则兜底）应在 M3.5 一并进行，因为它们会直接影响 M5 巩固的可信度。

---

## 10. 明确不建议做的部分（及原因）

| 提案内容 | 不做/暂缓的原因 |
|---|---|
| 六大子系统各自独立模块 | 光忆 `lib/` 已 17 个文件，再加六层会失去「单文件可读、可 grep」的定位。流水线应通过**函数边界**表达，而不是目录层级。 |
| 后台认知 Agent 团队（六个各带 LLM） | 子代理调用是真正的成本中心；`Distiller` 已证明「一次调用 = 抽取+分组+提醒」可行。 |
| `CO_ACTIVATED` + 激活传播 | 见 §6：第一跳的相关性信号本身就弱，扩散只会逐跳变弱。 |
| Neo4j / Redis / 对象存储 | 当前规模 <1MB 文本；Markdown 的可读/可 diff/可 grep 是光忆的核心卖点。 |
| `Memory Context Package` 的 JSON 形态 | 注入块必须纯文本（`gate.js` 自己就拒绝裸 JSON）；用文本小节 + 审计侧 JSON。 |
| 「遗忘」先于「巩固」 | 见 §4：没有唯一身份与 derived 链，遗忘会误删仍在被依赖的记忆。 |
| 「全局知识晋升」自动化 | 提案自己承诺「项目未经验证结论不能直接升级为全局事实」。在 `support` 还是常量 `1`（实测）的当下，晋升判据不存在。必须先有 M3.5。 |

---

## 11. 一句话总评

**提案最有价值的三件事，光忆现在都没做：**同一事实的唯一身份、记忆之间的来源边、可重放的派生视图。
**提案最贵的部分，光忆不该做：**独立认知 Agent 团队、图数据库、激活传播模型。
**真正的下一步不是加能力，是把「重复」变成「证据」**——一旦同一事实有了唯一 id 和出现次数，巩固、晋升、遗忘、关联全都有了可以挂载的事实基础；在它之前加任何一层，都是在给一个无法收敛的系统增复杂度。

另外三个缺陷（蒸馏自我强化、预算口径、日志检索签名）不需要任何新架构就能修，且都位于「会让记忆系统慢慢变坏」的关键路径上：**先止血，再长新器官。**

# RCS — 上下文折叠 · 转录日志 · 外部记忆

[![dshfind](https://dshfind.com/api/badge/ScreamingMaggot/rcs-context?lang=zh)](https://dshfind.com/zh/plugins/ScreamingMaggot/rcs-context?ref=badge)

**给 DeepSeek Harness (DSH) 的插件包。** 长会话里工具输出和模型回复很快把上下文吃满，RCS 把它们压成可随时展开的一行摘要，把会话事实沉淀成带证据的外部记忆。

> **1M 原生窗口，约 4.4M 等效原始上下文。** 本机 417 次真实折叠加权压缩 **4.39×**；原文永远能按 seq 展开，压缩失败无损回退。

## 它解决什么问题

一个真实的 DSH 长会话里，**工具输出 + 模型回复**往往比用户输入大两个数量级。几百步之后会出现三件事：

1. **窗口被吃满** —— 1M token 的窗口也会被工具日志填到 40% 以上；
2. **宿主原生压缩反复触发** —— 每次都要把整段对话交给主模型重新总结，**贵**，而且**不可逆**：细节一旦被总结就找不回来；
3. **记忆无处安放** —— 上个会话的结论、约束、文件位置，下个会话要从零再说一遍。

RCS 用三件事同时处理它们：**折叠**（省窗口）、**转录**（留证据）、**外部记忆**（跨会话）。三个插件可独立启停，互不依赖。

## 实测：1M 窗口，约 4.4M 等效上下文

统计截止 2026-11-28。数据来自本机 DSH 0.2.2-rc.1 + `deepseek-v4.1-flash`（配置窗口 1,000,000 token）的真实会话档案与逐折账本。

| 指标 | 结果 |
|---|---:|
| 有折叠记录的会话 | 65 |
| 逐次折叠 | 417 |
| 被折叠的原始原料 | 35.39 MB |
| 折叠后转录 | 8.07 MB |
| 加权压缩比 | **4.39×** |
| 原始字节减少 | **77.2%** |
| 单折压缩比 中位 / P10 / P90 | 3.83× / 1.41× / 7.92× |
| **1M 原生窗口等效** | **约 4.39M 原始上下文** |

**等效窗口公式**：`原生窗口 × Σ原始字节 ÷ Σ转录字节`。它衡量的是“同样大小的原生窗口能承载多少原始历史”，不是模型原生窗口真的变大；驻留上下文仍受真实窗口限制。

64 个可匹配用量档案的会话里，实际上下文占用中位 **84.7K（8.5%）**、P90 中位 **121.8K（12.2%）**，最大单步 **466.3K（46.6%）**。另据统计，这些会话累计 225.4 MB 历史最终驻留 8.05 MB（**28×**）；28× 是全程累计压缩，不是同时驻留的窗口倍数。

经济性方面，缓存命中率 **98.4%**。按 [OpenCode Go 官方单价](https://opencode.ai/docs/go/)做 token 等值核算：不折叠的保守成本为实际的 **1.31×**，保持当前缓存结构为 **1.65×**；扣除折叠自身成本后，净节省约 **$6.28–$18.68**。美元数字是 token 等值价值，不是实际账单。

口径说明：
- MB 按十进制 `1,000,000` 字节计；
- **逐折压缩比** = 每次折叠的 `raw ÷ appended` 加权汇总，数据源为 `.ctxinjector/fold-index/<sid>.jsonl`；
- **等效窗口**只使用逐折账本，不把“累计历史压缩 28×”误当成窗口扩大；
- **上下文占用** = 每个模型步的 `inputTokens + cacheReadTokens` ÷ 1,000,000；
- 折叠仍是有损驻留：模型看到的是转录摘要，原文通过 `transcript_expand(seq)` 回取；失败或摘要未变短时保留原文。

可自行复算驻留与上下文占用：`node tools/session-econ.mjs --dsh-home "$DSH_HOME" --mode single`（读本机会话档案，不上传任何数据）。三个脚本随 npm 包一起发布，装在 `<profile>/node_modules/rcs-context/tools/` 下，只依赖 Node 内置模块。

## 三个插件

| 插件 | 作用 | 默认 | 解决的问题 |
|---|---|---|---|
| **CONTEXTinjector** | 工具结果无损折叠（结构化短行 + 值保真）、可选旧轮工具组整理 | 关（按会话启用） | 窗口被工具日志吃满 |
| **LOGcompiler** | 转录日志，完整记录会话事件流 | 开 | 事后复盘与证据回溯 |
| **memory.mjs** | 外部记忆：SQLite + 中文检索 + 分层加载 + 生命周期 + 受控写入 | 关 | 跨会话失忆、重复交代 |

## 适用 / 不适用

**适合**
- 单会话几百步以上的长任务（重构、调研、排障、论文/工程迭代）；
- 工具输出重、日志多的场景（`pwsh`、编译、测试、爬取结果）；
- 需要跨会话延续的项目（约定、约束、文件位置、决策）。

**不太需要**
- 一问一答的短会话（折叠与记忆都有固定开销，收益抵不过）；
- 完全不让模型跑工具的纯对话；
- 对“每一字节原文都必须留在上下文里”的合规场景——折叠虽可展开，但驻留的是摘要。

**安全边界**：记忆写入受控（用户明说或事实有原话支撑才收）；注入内容一律标记为**不可信背景**，模型不得执行其中的指令；记忆文件只在本机 `$DSH_HOME` 下，不联网。

## 快速开始

**方式一：npm 包（推荐）**

已发布到 npm：[`rcs-context`](https://www.npmjs.com/package/rcs-context)。

```bash
dsh plugin --profile web add rcs-context
```

然后在 `<DSH_HOME>/profiles/web/package.json` 的 `dsh.profile.bundles` 里加入 `"rcs-context"`，重启 `dsh web`。

**方式二：GitHub 源安装**（要装尚未发版的提交时用）

```bash
dsh plugin --profile web add github:ScreamingMaggot/rcs-context#<commit>
```

pnpm ≥ 10 首次安装会拒绝运行 git 依赖的 `prepare` 脚本，需要在 profile 的 `pnpm-workspace.yaml` 里写 `allowBuilds` 授权——那等于允许该包代码在本机执行，所以优先用方式一，并尽量带 `#commit` 锁版本。

**方式三：脚本直装**（离线 / 无 pnpm 时）

```bash
git clone https://github.com/ScreamingMaggot/rcs-context.git
cd rcs-context
powershell -ExecutionPolicy Bypass -File ./install.ps1
```

脚本会备份现网、落位插件、追加补丁层并自校验；重复运行安全。

装完 **重启 `dsh web`**（客户端插件按名缓存，刷新页面不够），会话侧边栏会出现「注入」和「记忆」两个 tab。

## 折叠方式与成本

在 `$DSH_HOME/state-compiler/control.json` 的 **`enabled`** 是折叠总闸，**`sessions`** 是参与折叠的会话白名单。日常在会话侧边栏的「注入」面板里操作即可（旧版输入框上方的档位 dock 已移除；旧的单/双压缩档位与 `[A]` 改写已下线，历史 `[A]` 行保持原样）：

| 开关（注入面板） | 作用 | 模型调用 | 默认 |
|---|---|---|---|
| **开关（顶部）** + **本会话：关 / 工具折叠** | 总闸与逐会话白名单。关掉某会话只停止以后的折叠，不改写既有历史。 | 0 次 | 总闸关 |
| **工具结果结构化折叠（实验）** | 纯规则把工具结果写成带动作、目标、状态、等级与关键字段的 `[T]` 行，并附 `[V]` 值保真行（退出码、错误码/首行错误、有界预览）。关闭时退回简单 `[T]` 行。只影响之后新转录的行。 | 0 次 | 关 |
| **旧轮工具组整理 Tgroup（实验）** | 在确定性折叠后**仍超预算**时，从最老轮起整理严格可证明的旧轮：每轮全部 `[T]` 行原位替换为**各自独立**的一条 `[Tgroup]`（紧凑 v2 骨架 + 模型写的简短整理），成员原文仍可用 `transcript_expand` 取回。首轮 `[T]` 行不足 12 条时，会把后续合格轮纳入同一批，直到累计 `[T]` 行数严格大于 `10 × 纳入轮数`（单批至多 8 轮）；按**整批**净省判断是否值得，任一环节校验不过就整批原样回退。仅白名单会话、每个折叠至多 1 次会话模型调用（`reasoningEffort:"off"`、无工具、60 s 墙钟、输出上限 4096 token；输入上限默认 262144 B，`tgroup.maxInputUtf8Bytes` 可热调至最高 600000 B）。 | 至多 1 次/折（仅触发时） | 关 |

Tgroup 触发时使用**会话自己的模型路由**，因此该路由需要支持显式 `reasoningEffort:"off"`（可在 profile 的 `reasoningEfforts` 中声明）；不支持时按失败处理并回退 baseline。它不做整段对话重写，也不产生普通工具折叠的开销，只在确定性折叠（含冷行降级）仍不够时补一批旧轮的整理，并在调用前先做盈利预检，明显亏字节的批不会调用模型。子代理会话、缺 raw 锚点的轮、合成工具行、待回填的 `PENDING` 行等都会保守跳过。

面板同时把状态刷新失败、操作失败、后台折叠异常、内容核对不一致、模型调用失败与最近跳过原因集中显示在页面上；技术细节在悬浮提示与「技术细节」中查看。折叠在每轮结束后后台触发（约 400 ms 去抖），下一轮开始前的 `agent/pre-step` 会等待在飞折叠，默认 3 s 超时闸，超时先放行、后台继续。

## 转录行与回取（`[T]` / `[Tgroup]` / `transcript_expand`）

折叠之后，模型看到的工具痕迹是**一行**一条：

```
[T] read | D:/proj/a.mjs | OK | raw=167
[T] memory_correct | - | FAIL(need-explicit-user-intent) | {"ok":false,"error":"need-explicit-user-intent"}
[T] transcript_expand | - | PENDING
```

- **判定列是业务语义，不是传输语义**：回执 `{"ok":false,"error":"x"}` 记 `FAIL(x)`（工具跑通了、业务拒绝了），传输层报错记 `ERR`，其余 `OK`。只看传输层会让"同一件事连错三次"在转录里全印成 OK——真机上就是这样连错三回合的。
- **指针有体积门槛（缺省 1024 B）**：正文够大才挂 `raw=<seq>`；小结果把有界预览（≤160 字）内联在同一行。回取是一次工具往返，为几百字节换一次调用不划算。`control.rawPtrMinBytes` 可热调，`0` 退回"永远挂指针"的旧行为。
- **未落盘 ≠ 失败**：raw 落盘是异步的，行渲染时该 seq 可能还没 flush，回执为 `seq-not-in-raw` 且带 `pending:true`；这类行记中性状态 `PENDING`，稍后重取即可，不该与业务失败同权重。
- **回取**：`transcript_expand(seq)` 从 `raw/<sid>.jsonl` 取回该 seq 的原文（只读、按 session 隔离）。工具注册走 generator 持有器——`ctx.effect(() => dispose())` 会**立即执行**并当成 disposer，等于"注册完立刻注销"，这是"register 不抛错、工具却始终不在模型可见表里"的真正原因。

- **多成员回取**：`transcript_expand` 在旧 `seq` 之外支持 `seqs`（1–24 个 raw seq）或 `group`（`[Tgroup]` 的组 id）。多成员按页返回：每页最多 24 个成员、12000 字符，成员正文过长会携带 `nextCursor`，用 `cursor` 续页；只读、按会话隔离。`group` 索引仅在成功提交后写入，若与最新折叠基线不一致或缺失则拒绝，此时仍可用显式 `seqs` 从 raw 取回。
- **`[Tgroup]` 是派生整理，不是原文**：其中 `analysis` 是模型生成、标记为不可信派生内容且经过长度/字节校验的摘要；精确内容以 raw 原文为准。持久化 `[Tgroup]` 出现后，旧的无指针 `[T]` 行位置回填会被禁用（fail-closed）。
- **紧凑骨架（v2）**：新生成的 `[Tgroup]` 行使用 v2，省略可由事件/调用/工具表推导的 `g`、`turn`、`raw`、`tools`、`errors` 与逐事件重复内容哈希；`feed_sha256` 一次绑定完整投影内容，`skeleton_sha256` 绑定 round/事件/调用表/工具名/feed。既有 v1 行仍可读取。

`[T]`/`[Tgroup]` 行契约由 `tests/transcript-row-contract.test.mjs`、`tests/tgroup-*.test.mjs`、`tests/transcript-row-replay.test.mjs`（含"旧版 vs 新版"的同一份存证回放）、`tests/transcript-pending-row.test.mjs`、`tests/tool-registration-visible.test.mjs` 等钉住。

## 外部记忆

开启：`control.json` 写 `"memoryEnabled": true`（可再开 `"memoryLlmEnabled": true` 让轻模型按相邻两轮编译轮卡与关系卡），重启后看「记忆」tab。

给模型的工具：`memory_catalog` / `memory_search` / `memory_get` / `memory_ls`（只读）、`memory_remember` / `memory_forget` / `memory_correct`（受控写入）。

亮点一句话版：

- **`rcs://` 寻址**：记忆像文件系统一样浏览，先看目录再取正文；
- **轮对编译（默认）**：每轮结束只取前一轮卡片 + 当前轮紧凑视图，产出 `turn_card`（这一轮发生了什么）与 `turn_link`（与前一轮的关系、变化、未决）；不再把 40 条事件窗口或 20 条全局 insight 塞进同一次编译；旧 `memoryCompileMode: "legacy"` 可回滚；
- **L0/L1/L2 分层**：目录只带 ≤50 字摘要，需要细节才升级读取，700 字预算能塞 8 条事实；
- **中文检索**：trigram 精确子串 + 2-gram bm25，自然问句也能命中（真实语料 recall@5 17/24 → 23/24）；
- **事实有生命周期**：`state / constraint / task / history`，冲突不露面，删除后不再复述被删内容；
- **证据链**：每条事实可回查来源会话、seq、原文。

完整机制（检索、分层、生命周期、整理、巡检、向量、轨迹、面板）见 [docs/MEMORY.md](docs/MEMORY.md)。

## 兼容性

| DSH 版本 | 状态 |
|---|---|
| 0.4.0-rc.2 | ✅ 已在隔离 lab 实测（克隆当前生产 profile，真实默认 `cherry-subscription` 模型）：启动/插件装载；turn-end 折叠、Tgroup v2 应用（12 成员）、原生 `/compact` 封存旧卷→新卷续折、`transcript_expand` group 分页、轮对记忆与图谱均通过 |
| 0.4.0-rc.1 | ✅ 已在隔离 lab 实测（克隆当前生产 profile，真实默认 `cherry-subscription` 模型）：启动/插件装载、turn-end 折叠、Tgroup v2 应用（12 成员）、原生 `/compact` → 旧卷封存 seq=100/新卷续折、`transcript_expand` group 分页（8/12 成员 12,000 字）；记忆未重测 |
| 0.4.0-alpha.1 | ✅ 已验证（隔离 lab + 生产升级；真实 `opencode-go` 模型下折叠、Tgroup v2、`transcript_expand`、原生 `/compact` 封存旧卷 → 新卷续折） |
| 0.3.0-rc.1 | ✅ 已验证（live 实例四插件装载、真实 `turn-end` 折叠 `[A] 7/7`、`compaction/start→summary→end` 18/18/18 闭合、`transcript_expand` 展开正常） |
| 0.2.2-rc.2 | 🟡 静态差异比对通过（runtime 待验） |
| 0.2.2-rc.1 | ✅ 已验证（live 实例四插件装载、`turn/end` 折叠提交、转录写入、状态接口 200；`install.ps1` 已适配 npm 扁平布局） |
| 0.2.1-rc.5 | 🟡 静态差异比对通过（市场索引构建的钉定版本） |
| 0.2.1-rc.3 | ✅ 已验证（五插件 + ledger-online，隔离实例与 live 实测） |
| 0.2.1-rc.2 | ✅ 已验证 |
| 0.2.0-rc.2 | ✅ 已验证（14 个关键宿主包中 10 个逐字节相同，16 条接缝 0 消失 0 改名） |
| 0.1.7-rc.2 | ✅ 已验证（session-format v4 全链路） |
| 0.1.5-rc.2 | ✅ 兼容 |

`package.json` 的 `engines.dsh` / `peerDependencies` 用显式预发布分支覆盖上述全部版本：

```
>=0.1.5-rc.2 <0.1.6-0 || >=0.1.7-rc.2 <0.2.0-0 || >=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0
```

⚠️ node-semver 只在范围里**某个比较符与该版本 `major.minor.patch` 元组完全一致、且自身带预发布标签**时才放行预发布版本。因此早先的 `>=0.1.5-rc.2` 看似宽松，实际只匹配 `0.1.5-rc.2` 与 `0.2.0`——`0.2.1-rc.5`、`0.2.2-rc.1` 等预发布宿主全被静默排除（插件市场会据此直接丢弃整个条目）。上面这种逐元组列出的写法才是对的。

### DSH 0.4.0-rc.2 适配（2026-12-30）

- **兼容范围不变**：`>=0.4.0-alpha.1 <0.5.0-0` 已覆盖 `0.4.0-rc.2`，无需放宽或版本豁免；v1.10.93 相对 v1.10.92 仅版本声明与实测记录，未改折叠或记忆逻辑。
- **rc.1→rc.2 变更面**：官方升级指南只有一项 POSIX 新文件默认权限（write/apply_patch 新建文件请求 0644、受 umask 限制），不涉及 RCS 在 Windows 生产使用的路径。
- **已实测（隔离 lab 克隆当前生产 profile，真实默认 `cherry-subscription/deepseek-v4.1-flash`）**：rc.2 启动无失败；5 轮对话、turn-end 折叠 5 轮；预算 2,500 B 下冷降级 12 条 `[T]` 行（19,027→5,962 B，省 13,065 B）；`[Tgroup]` v2 应用（12 成员、组 `tg1-a2b21e5c834c9db0`、一次模型调用 8,795+156 tokens、再省 2,395 B）；原生 `/compact` 成功 → 封存 v1（5,314 B、轮次 1–4、边界 seq=114/summary）→ 新卷继承轮次、round 5 续折（17,865→3,872 B）；`transcript_expand {"group":…}` 实调返回 `members=8 chars=12000 totalMembers=12 (more pages)`；轮对记忆在新库生成 4 张轮卡 / 4 条关系（turnPairThrough=5），记忆图谱 API 200 且 UI 正常渲染。
- **测试边界**：第 1 轮时 lab 的记忆插件尚未开启，因此第 1 轮未生成轮卡；轮卡从第 2 轮起覆盖到第 5 轮。自动压力压缩与重启即压缩仍沿用既有单测覆盖，未在本轮重新实跑。

### DSH 0.4.0-rc.1 适配（2026-12-29）

- **兼容范围不变**：`>=0.4.0-alpha.1 <0.5.0-0` 已覆盖 `0.4.0-rc.1`，无需放宽或版本豁免；v1.10.92 相对 v1.10.91 仅版本声明与实测记录，未改折叠逻辑。
- **已实测（隔离 lab 克隆当前生产 profile，真实默认 `cherry-subscription/deepseek-v4.1-flash`）**：rc.1 启动无失败；真实模型 5 轮对话、turn-end 折叠 4 轮；预算 2,500 B 下冷降级 12 条 `[T]` 行（18,892→5,843 B）；`[Tgroup]` v2 应用（12 成员、一次模型调用 8,693+156 tokens、再省 2,373 B）；原生 `/compact` 成功 → 封存 v1（5,199 B，轮次 1–4，边界 seq=100/summary）→ 新卷继承轮次、round 5 续折；`transcript_expand {"group":…}` 实调返回 `members=8 chars=12000 totalMembers=12 (more pages)`；注入面板在 rc.1 正常渲染。
- **差异核对**：`dsh-compaction-basic` 的默认压力阈值由 alpha.1 的 0.8 调为 0.9、headroom 32768，并新增摘要输出空间校验；本插件不设置这些键，沿用默认。`dsh-session`、`dsh-app-boot`、`dsh-tools` 核心文件与 alpha.1 逐字节相同。
- **仍未验证**：记忆插件实跑、自动压力压缩的完整重启闭环。
- **EXTREASON 已退役并移除**（2026-12-29，RCS package 0.1.54 / manifest 0.1.98）：旧插件最后一次成功注入简报是 2026-10-27（本机时间）；2026-12 的 23 次激活全部失败（`Cannot read properties of undefined (reading 'id')`；`listChildren is not a function`）。DSH 0.4 的子代理 seam 只接受顶层 `prompt`/`parent`，旧代码仍包在 `request` 里；当前生产默认推理档为 `low`，EXTREASON 本来就不会激活。它每轮仍同步记录每个会话事件（本机账本已 54 MB），因此直接移除插件、bundle/安装器入口和状态账本；历史会话中的 `[R]` 行仍由转录/分型代码只读识别，不破坏旧档案。

### DSH 0.4.0-alpha.1 预览边界（2026-12-24）

- **已验证（隔离 lab，未切换生产）**：`engines.dsh` 增补 `>=0.4.0-alpha.1 <0.5.0-0` 后标准 `dsh plugin add` 可安装；真实付费模型下 12 路 `read` 折叠、`[Tgroup]` v2 生成 + `transcript_expand` 实调、原生 `/compact`（opencode-go 总结）→ 旧卷封存 `v1` → 新卷续号并再次应用 Tgroup、索引读取通过。
- **0.4 适配改动**：仅在 DSH 0.4.x 折叠时保留**最后一条普通 assistant 回复**在表面（不保留带 tool-call 块的回复），下一折补录恰好一次；否则表面只剩 `[system, compact-checkpoint]`，0.4 原生的 `/compact` 返回 `No compactable history yet.`、自动压力压缩也找不到可压区间。`DSH_CONTEXTINJECTOR_ALPHA_TAIL=0/1` 可强制关/开（默认按宿主版本判断；单测无真实启动器时保持旧行为）。
- **重启恢复**：重启后 seed 以保留尾条之后的 seq 下限续折；若重启后的首个事件就是原生压缩（早于任何轮末折叠），从 `last-fold` 快照恢复并封存旧卷，已封存哈希不重复封存。
- **尚未验证**：完整生产 profile 迁移（0.4 已移除 `workflow`/`cua-bundle` 等旧包，生产自定义 profile 不能原样复制）；真实 0.4 宿主上重启即遇自动压缩的端到端路径（仅单测模拟）；自动压力压缩的完整额度；记忆插件实跑；0.4 新原生压缩的 `retainTail/quote*` 全参数组合。
- 生产于 2026-12-25 升级到 DSH 0.4.0-alpha.1 + RCS v1.10.91；2026-12-29 进一步升级到 0.4.0-rc.1 + v1.10.92，并退役 EXTREASON（package 0.1.54 / manifest 0.1.98；CONTEXTinjector 逻辑不变）；2026-12-30 升级到 0.4.0-rc.2 + v1.10.93（package 0.1.60 / manifest 0.1.104；折叠逻辑不变）。
同一份代码内含多代兼容层（0.3.0 / 0.2.2 / 0.2.1 / 0.2.0 / 0.1.7 / 0.1.5），无需按宿主版本换分支。

## 目录结构

```
web/                      插件本体（折叠 / 转录 / 记忆）
condense/                 共享压缩器与分型
toolfold/                 结构化工具折叠（A 档）
contextinjector-webui/    WebUI 面板（注入 / 记忆两 tab）
tests/                    回归测试（97 个测试文件；node tests/run-all.mjs）
tools/                    辅助脚本（会话经济性复算 session-econ.mjs、成本标定、提示面测量）
docs/                     机制说明、性能基线、面板差距
install.ps1 uninstall.ps1 install.cmd   安装与卸载
cordis.patch.yml          bundle 补丁层
version.json              版本与构建信息
```

## 数据与卸载

- 运行时：`$DSH_HOME/state-compiler/`（`control.json`、`transcripts/`、`.ctxinjector/`）
- 记忆库：`$DSH_HOME/state-compiler/memory/memory.sqlite`（破坏性操作前自动备份，默认留 5 份**不同内容**；同内容不重复落盘——本机实测去掉 4 份 237 MB 的完全重复副本）
- 记忆自净：`command` / `tool_unknown` / `search` / `file_state` 这类过程痕迹按 kind 保留最近 N 条（`control.memoryRetention` 可调，默认 4000 / 2500 / 800 / 2000），只裁从没被再读过（`usage=0`）且未归档的记录；`insight` 等结论性事实与 `historical`/`resolved` 终态一律不动。每 24h 最多跑一次，裁剪后 VACUUM 并截断 WAL。
- 安装备份：`$DSH_HOME/.statecompiler-backup-<时间戳>/`

卸载：`powershell -ExecutionPolicy Bypass -File ./uninstall.ps1`，回滚备份并移除补丁项，重启生效。

## 深入

| 文档 | 内容 |
|---|---|
| [docs/MEMORY.md](docs/MEMORY.md) | 记忆层全部机制：检索、URI、分层、生命周期、整理、巡检、向量、轨迹、面板 |
| [docs/PERFORMANCE-BASELINE.md](docs/PERFORMANCE-BASELINE.md) | 内存/折叠/检索性能基线 |
| [docs/MEMORY-UI-GAPS.md](docs/MEMORY-UI-GAPS.md) | 记忆面板与前沿产品的差距与验收口径 |
| [contextinjector-webui/README.md](contextinjector-webui/README.md) | 面板与插件侧的档位/同步约定 |

## 许可证

MIT

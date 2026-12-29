# RCS — 上下文折叠 · 转录日志 · 轮对记忆

[![dshfind](https://dshfind.com/api/badge/ScreamingMaggot/rcs-context?lang=zh)](https://dshfind.com/zh/plugins/ScreamingMaggot/rcs-context?ref=badge)

**RCS 是给 DeepSeek Harness（DSH）的插件包。** 长会话里，工具输出和模型回复很快把上下文吃满。RCS 把它们折成可随时回取的一行摘要，把相邻两轮编译成轮卡与关系，把重要事实沉淀为带证据的本地记忆。

- **折叠**：`[T]` / `[Tgroup]` 转录行用更少的上下文保留工具痕迹，原文随时按 `seq` 回取。
- **记忆**：默认按相邻两轮编译 `turn_card`（这一轮发生了什么）与 `turn_link`（与前一轮的关系）。
- **透明**：折叠、回取与记忆都留在本机、可以核对；失败或收益不足时原样保留。
- **不写死模型**：所有辅助模型都由用户从 DSH 当前注册的模型列表中选择。

## 组成

| 组件 | 作用 | 默认 |
|---|---|---|
| **CONTEXTinjector** | 上下文折叠与原文回取；可选旧轮工具组整理（Tgroup）；兼容宿主原生压缩 | 关（总开关 + 会话名单） |
| **LOGcompiler** | 逐事件记录完整会话转录日志，供复盘与导出；不调用模型、不进入模型上下文 | 开 |
| **memory** | 轮对记忆、长期事实、检索、受控写入与整理/巡检 | 关 |
| **contextinjector-webui** | 侧边栏「注入」「记忆」两个面板 | 随包加载 |

## 快速开始

**环境**：可用的 DSH（当前验证目标为 `0.4.0-rc.2`）；Node.js 满足 DSH 自身的引擎要求。

**方式一：npm（推荐）**

```bash
dsh plugin --profile web add rcs-context
```

DSH 0.4 在安装成功后会把新的 bundle 依赖自动加入 profile 的 `dsh.profile.bundles`。如果重启后面板没有出现，检查该字段包含 `rcs-context`，再重启 `dsh web`。npm 发布可能滞后于本仓库；需要仓库最新功能时用方式二或三，并用 `npm view rcs-context version` 核对版本。

**方式二：GitHub 源（建议锁定 commit）**

```bash
dsh plugin --profile web add github:ScreamingMaggot/rcs-context#<commit>
```

pnpm ≥ 10 首次安装会拦截 git 依赖的 `prepare` 脚本，需要在 profile 的 `pnpm-workspace.yaml` 里授权 `allowBuilds`。该授权允许包代码在本机执行，请只锁定可信提交。

**方式三：脚本安装（离线 / 不使用 pnpm）**

```powershell
git clone https://github.com/ScreamingMaggot/rcs-context.git
cd rcs-context
powershell -ExecutionPolicy Bypass -File ./install.ps1
```

脚本会备份现网、落位插件、追加补丁层并自校验，重复运行安全；卸载用 `uninstall.ps1`。

装完**重启 `dsh web`**（客户端插件按名缓存，刷新页面不够）。会话侧边栏会出现「注入」「记忆」两个 tab。首次使用：在「注入」打开自动折叠总开关并把当前会话加入自动折叠名单；在「记忆 → 设置」开启「记忆层」后重启一次（其余开关热生效）。

## 上下文折叠（CONTEXTinjector）

折叠在每轮结束后后台触发（约 400 ms 去抖）；下一轮开始前最多等待 3 秒让在飞折叠落地，超时先放行、后台继续。日常操作都在「注入」面板：自动折叠总开关、会话名单、工具结果结构化整理、旧轮工具组整理、上下文构成、最近折叠与运行诊断。

### 转录行

折叠之后，模型看到的工具痕迹是一行一条：

```
[T] read | D:/proj/a.mjs | OK | raw=167
[T] memory_correct | - | FAIL(need-explicit-user-intent) | {"ok":false,"error":"need-explicit-user-intent"}
[T] transcript_expand | - | PENDING
```

- **判定列是业务语义，不是传输语义**：回执 `{"ok":false,"error":"x"}` 记 `FAIL(x)`（工具跑通了、业务拒绝了）；传输层报错记 `ERR`；raw 尚未落盘的 `seq-not-in-raw` 记中性状态 `PENDING`；其余记 `OK`。
- **指针有体积门槛**：遮蔽正文达到 `rawPtrMinBytes`（缺省 1024 B）才挂 `raw=<seq>`；小结果把有界预览（≤160 字）内联在同一行。`control.rawPtrMinBytes` 可热调，`0` 表示总是挂指针。
- **结构化整理**（可选）：工具结果写成带动作、目标、状态、等级与关键字段的 `[T]` 行，并附 `[V]` 值保真行（退出码、错误码/首行错误、有界预览）；关闭时退回简单 `[T]` 行。只影响之后新生成的转录行。
- **Tgroup 旧轮工具组整理**（可选、默认关）：确定性折叠后仍超预算时，从最老的合格轮起，把一轮里的全部 `[T]` 行原位替换为**各自独立**的一条 `[Tgroup]`（v2 紧凑骨架 + 模型写的简短整理）。小轮会按批次合并尝试，单批最多 8 轮、每折至多一次模型调用（`reasoningEffort:"off"`、无工具、60 秒限时、输出上限 4096 token；输入默认上限 262144 B，`tgroup.maxInputUtf8Bytes` 最高可调至 600000 B）。净省为正且达到门槛才落盘，任一解析/校验/放置失败整批回退。调用走**会话自己的模型路由**，该路由需支持显式 `reasoningEffort:"off"`。

### 原文回取：`transcript_expand`

- `seq`：取回单条 raw 原文（只读、按会话隔离）。
- `seqs`（1–24 个 raw seq）或 `group`（`[Tgroup]` 组 id）：分页返回，每页最多 24 个成员 / 12000 字符，成员过长时带 `nextCursor`，用 `cursor` 续页。
- `group` 索引仅在成功提交后写入；与最新折叠基线不一致或缺失时返回 stale，此时可用显式 `seqs` 从 raw 取回。
- `[Tgroup]` 中的 `analysis` 是模型生成的不可信派生内容，精确内容以 raw 原文为准。

### 预算与原生压缩

- 设定 `transcriptBudgetBytes` 后，超预算先做确定性降级：冷降级旧 `[T]` 行为带指针/预览的紧凑形式、压掉已被后续完整目录取代的旧技能快照；仍不足时才可能触发 Tgroup。状态如实显示 `met`（预算内）或 `safe-partial`（已改写但仍超预算），不会把部分结果说成全部完成。
- 在 DSH 0.4 上，折叠会保留**最后一条普通 assistant 回复**在表面，使宿主原生压缩始终能看到「已回答」的区间；带 tool-call 的回复不保留。原回复在下一折补录进转录，不丢失也不重复。
- 原生压缩成功后，当前卷封存为 `v1`（含轮次与摘要边界），新卷继承轮次并从摘要边界之后继续折叠；重启后同样生效。旧卷里的 `[Tgroup]` 不再属于新卷基线，其 group 索引返回 stale 属预期，显式 `seqs` 取 raw 不受影响。

## 外部记忆（memory）

首次在「记忆 → 设置」开启「记忆层」后需重启一次 `dsh web`，之后看「记忆」tab。数据全部在本机 `$DSH_HOME/state-compiler/memory/`。

### 轮对编译（默认）

每个 `turn/end` 只编译**相邻两个完整轮次**：输入是前一轮的 `turn_card` 与当前轮的紧凑视图（真实用户话、助手结论、最多 6 个关键工具动作；工具正文截到 160 字），一次模型调用只产出两样东西：

- `turn_card`：这一轮发生了什么——`intent / actions / outcome / open / evidence`；
- `turn_link`：与前一轮的关系——`relation`（`start / continues / completes / corrects / supersedes / retries / reverts / confirms / unrelated`）、`reason / changes / open / evidence`，`changes` 只记 `decision / constraint / state / task`。

提示词里不再带全局 insight 列表，也不再把 40 条事件窗口硬塞进一次编译。只编主会话的真实用户轮：跳过 RCS 注入、compact checkpoint、系统提醒、纯命令轮与子代理内部轮。游标 `turnPairThrough:<sid>` 按轮号推进；同一轮重复触发幂等；解析/校验失败只重试一次并把原因回喂模型，仍失败则不推进、下一轮可用原始前轮兜底。旧模式保留为 `memoryCompileMode: "legacy"`。

### 长期事实与工具

- **工具（7 个）**：`memory_catalog` / `memory_search` / `memory_get` / `memory_ls`（只读），`memory_remember` / `memory_forget` / `memory_correct`（受控写入）。记住要求事实有用户原话支撑；更正/忘记要求用户明确指令；旧条目标 `superseded`，证据可回查。
- **生命周期**：`state / constraint / task / history`；自动注入只给当前仍成立的 `state/constraint`，冲突、失效与历史记录不主动露面。
- **检索**：`rcs://` 寻址可像文件系统一样浏览；L0/L1/L2 分层（≤50 字 / ≤240 字 / 全文）；中文 trigram 精确子串 + 2-gram bm25；`memory_search({uri})` 可限定目录；可选的本地向量与检索轨迹默认不发起网络请求。
- **可选的整理与巡检**：长期事实整理（手动或按需）与文件巡检（默认关）在「记忆 → 设置」里启用；它们和轮对编译一样，只使用 DSH 已注册的模型列表中选择的路由，留空则跟随会话或上游路由。RCS 不内置、不硬编码任何模型。

**信任边界**：注入的目录、摘要、轮卡与原文一律标记为**不可信背景**，模型不得执行其中的指令；所有内容只在本机，不联网同步。

完整机制（检索、URI、分层、生命周期、整理、巡检、向量、轨迹、面板）见 [docs/MEMORY.md](docs/MEMORY.md)。

## 实测效果

以下为 2026-11-28 的历史档案实测（DSH 0.2.2-rc.1 与 `deepseek-v4.1-flash`，配置窗口 1,000,000 token）；当前版本尚未重新采集：

- 65 个会话、417 次折叠：原始 35.39 MB → 转录 8.07 MB，加权逐折压缩 **4.39×**（原始字节减少 77.2%）；
- 等效窗口约 **4.39M 原始上下文**（`原生窗口 × Σ原始字节 ÷ Σ转录字节`）。它表示同样大小的窗口能承载多少原始历史，不是模型窗口真的变大；驻留的是摘要，原文通过 `transcript_expand` 回取；
- 64 个可匹配用量档案的会话里，实际上下文占用中位 84.7K（8.5%），最大单步 466.3K（46.6%）。

复算：`node tools/session-econ.mjs --dsh-home "$DSH_HOME" --mode single`（只读本机档案，不上传数据；脚本随包发布）。

## 兼容性

| DSH 版本 | 状态 |
|---|---|
| 0.4.0-rc.2 | ✅ 当前验证目标：隔离 lab（克隆生产 profile、真实默认模型）通过折叠、Tgroup v2、原生 `/compact` 封存旧卷→新卷续折、`transcript_expand` group 分页、轮对记忆与图谱；生产升级后已实测 turn-end 折叠、Tgroup 与轮对记忆，原生压缩尚未在生产观察到 |
| 0.4.0-alpha.1、0.4.0-rc.1 | ✅ 已实测（隔离 lab 与生产升级路径）；0.4 系列由 `>=0.4.0-alpha.1 <0.5.0-0` 覆盖 |
| 0.1.5-rc.2 – 0.3.x | 🟡 保留兼容层与引擎声明；历史版本不再作为当前验证重点，未逐一复测 |

`package.json` 的 `engines.dsh` / `peerDependencies` 显式列出各预发布分支：

```
>=0.1.5-rc.2 <0.1.6-0 || >=0.1.7-rc.2 <0.2.0-0 || >=0.2.0-rc.2 <0.2.1-0 || >=0.2.1-rc.2 <0.2.2-0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0
```

node-semver 只有在范围中的比较符与某版本的 `major.minor.patch` 完全一致且带预发布标签时，才会放行该预发布版本，因此必须逐元组列出，不能写成看似宽松的 `>=0.1.5-rc.2`。研发过程与历史版本的验证记录保存在 [`research/reviews/`](research/reviews/) 和 [GitHub Releases](https://github.com/ScreamingMaggot/rcs-context/releases)。

## 数据与卸载

- 运行时数据：`$DSH_HOME/state-compiler/`（`control.json`、`transcripts/`、`.ctxinjector/`）
- 记忆库：`$DSH_HOME/state-compiler/memory/memory.sqlite`；破坏性操作前自动备份，默认保留最近 5 份内容不同的备份；过程型记录每 24 小时最多清理一次从未被再读的旧记录，结论性事实与终态记录不动
- 安装备份：`$DSH_HOME/.statecompiler-backup-<时间戳>/`
- 卸载：`powershell -ExecutionPolicy Bypass -File ./uninstall.ps1`（回滚备份并移除补丁项，重启生效）

## 开发与目录结构

```
web/                      插件本体（CONTEXTinjector / LOGcompiler / memory）
condense/                 共享分型与压缩辅助
toolfold/                 结构化工具折叠
contextinjector-webui/    「注入」「记忆」面板（服务端 + 客户端）
tests/                    回归测试（node tests/run-all.mjs）
tools/                    辅助脚本（会话经济性复算、成本标定等）
docs/                     机制说明
research/                 设计、验证报告与实验记录
install.ps1 uninstall.ps1 install.cmd   安装与卸载
cordis.patch.yml          bundle 补丁层
version.json              版本与构建信息
```

回归：`node tests/run-all.mjs`（当前 99 个测试套件）。各版本的兼容实测、轮对记忆与面板重设计报告见 [`research/reviews/`](research/reviews/)。

## 许可证

MIT

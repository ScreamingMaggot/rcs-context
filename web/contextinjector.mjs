// Copyright (c) 2026 ScreamingMaggot. This source code is licensed under the MIT License.
// contextinjector.mjs — CONTEXTinjector v1 注入侧插件
//
// F+ 事件序列注入架构（主设计 设计_事件序列注入方案.md §一/§8.1 v1.1 裁决）。
// 与 LOGcompiler（编译侧，StateCompiler/LOGcompiler/logcompiler.mjs）配对：
//   LOGcompiler       —— 订阅 session/event，把原始事件纯规则转录为五类行落盘（编译/观测用）
//   CONTEXTinjector   —— 本插件。在 round 边界把"已闭合前缀"经官方 replace 通道折叠成
//                         一条单调在场的转录消息，使真实请求 = [system]+[转录]+[本轮U]
//
// 折叠算法与通道用法直接复用实证通过的 replace-probe（实证实验-Fplus/scripts/replace-probe.mjs，
// P1 fold 通过校验 / P2 折叠消息字节在场 / P3 881→443B 裁剪 / S 折叠后任务语义延续）。
// 设计依据：CONTEXTinjector/版本说明文档/v1-提案.md（触发调度 / 防自转录 / 断代衔接）。
//
// 折叠纪律（主设计 §8.1）：
//   1 只折已闭合前缀；2 新折叠消息 = 旧折叠消息 + 纯拼接增量（单调在场）；
//   3 触发点仅 round 边界；4 自身节点 source.kind='plugin:CONTEXTinjector'（防自转录；v1.10.27 起 v4 形态，读侧双形态兼容）；5 禁工具正文。
// v1.5 condense 档（off/single/double，默认 off；红线勘误见主设计 §8.2）：
//   折叠增量内新 [A] 前向浓缩（single：语义浓缩；double：双提取=语义+载荷直抄），
//   [U]/[T]/[ROUND] 与旧 transcript 不动绝不回写；失败自动回退无损；
//   raw 全量存证 <STATE_DIR>/.ctxinjector/raw/。无损转录（§8.1）仍为默认档与底线。
// v1.8 浓缩模型通道（可移植性改造）：浓缩不再依赖本地 Ollama，改为调用 **DSH 已注册的模型**
//   （ctx.llm 流式服务）：默认跟随会话当前 provider/model（session.requestHeader().config），
//   可用 env 或 control.json 显式指定；DSH 无 llm 服务时回退无损折叠，绝不中断。
//   本机实验若要走本地 4B，显式设 DSH_CONTEXTINJECTOR_LOSSY_OLLAMA=<url> 启用直连通道。
//
// 启用门控（缺省全关，防误伤；v1.2 起支持持久化白名单，见 v1-提案 §控制模型）：
//   优先级：TEST_ROUND(回归) > DSH_CONTEXTINJECTOR_ENABLED=1(env 直通) >
//           control.json(enabled && 当前 session ∈ whitelist) > off(默认)
//   DSH_CONTEXTINJECTOR_STATE_DIR=<dir>  状态目录（默认 $DSH_HOME/state-compiler，DSH_HOME 缺省 ~/.dsh；不依赖任何本机前缀）
//   DSH_CONTEXTINJECTOR_OUT=<path>  观测 jsonl（未设则不落盘）
//   DSH_CONTEXTINJECTOR_THRESHOLD=<pct>  断代窗口阈值（默认 70；v1 仅记录不执行）
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
// A档：结构化工具折叠（纯规则 [T]+[V]，见 toolfold/）。默认 OFF，仅在 control.toolfoldStructured 开启时启用。
import { foldOne as foldToolResult } from '../toolfold/toolfold.mjs'
// controlled-rewrite：默认关闭的冷 [T] 行预算降级（纯规划，写回仍走 appendFoldCheckpoint）。
import { planTranscriptBudget, parseTranscriptRow } from './transcript-budget.mjs'
// §13 消息来源分型（condense/ 共享纯模块，仿 ../toolfold 顶层兄弟目录惯例）：
//   注入器侧转录 ROUND 仅计真人轮（source.kind==='user'），subagent 回传等不再漏进 [U]。
//   与 LOGcompiler §13 修复对仗。设计见 docs/v2-优化设计.md §13。
import { classifyMessageSource, subagentIdOf, classifyCondenseError, chunkForCompressor, INJECTED_USER_PREFIXES, pluginIdOf, auxFallbackRoutes, isRouteDead } from '../condense/chunk.mjs'
import { ivrLoad, ivrRecord } from '../condense/ivr.mjs' // #5 IVR 注入经济计量簿记（仅 node:fs）

const ENABLED = process.env.DSH_CONTEXTINJECTOR_ENABLED === '1'
const OUT_FILE = process.env.DSH_CONTEXTINJECTOR_OUT || ''
const THRESHOLD = Number(process.env.DSH_CONTEXTINJECTOR_THRESHOLD ?? 70)
// 回归通道（缺省关，不破坏纪律 3）：headless CLI 每次只跑单轮，无第二个 user turn，
// round 边界折叠永不触发。DSH_CONTEXTINJECTOR_TEST_ROUND=1 允许"闭合前缀即折"
// （等价 replace-probe 的 FOLD_PROBE 已实证路径）；TRACE=1 记录每步请求中折叠消息字节/hash，
// 用于验证折叠消息进入 deriveMessages 后逐字节稳定在场。
const TEST_ROUND = process.env.DSH_CONTEXTINJECTOR_TEST_ROUND === '1'
const TRACE = process.env.DSH_CONTEXTINJECTOR_TRACE === '1'

// v1.10.1 = v1.10 + keepInject 头部补录（foldHeadTranscript：注入节点之前的首条 user 不再从转录里消失）。
// 注意：**不占用 v1.11–v1.14 号**——那些号已被 RCS 后继分支（v1.14.1，另一条 lineage）使用，避免版本号撞车。
const PLUGIN_VERSION = 'v1.10.93 (DSH 0.4.0-rc.2 实测适配：rc.1→rc.2 宿主升级指南仅新增 POSIX 新文件默认 0644（受 umask 限制）；兼容范围沿用 >=0.4.0-alpha.1 <0.5.0-0，无需放宽；隔离克隆生产 profile 真实默认 cherry-subscription 模型下启动装载、turn-end 折叠、Tgroup v2 应用（12 成员一次调用）、原生 /compact 封存旧卷→新卷续折、transcript_expand group 分页、轮对记忆与图谱均通过；相对 v1.10.92 未改折叠逻辑；内嵌 v1.10.92 (DSH 0.4.0-rc.1 实测适配：隔离克隆生产 profile 启动无失败；默认 cherry-subscription 真实模型下 turn-end 折叠、Tgroup v2 应用、原生 /compact 封存旧卷与新卷续折、transcript_expand group 分页均通过；兼容范围沿用 >=0.4.0-alpha.1 <0.5.0-0；内嵌 v1.10.91 (DSH 0.4.0-alpha.1 预览适配：manifest 增补 0.4 alpha 引擎段；0.4 宿主折叠保留表面上的最终普通 assistant 回复（避免只剩 system+检查点导致原生压缩找不到已回答历史）；重启后 seed 以保留尾条之后的序号下限续折（不丢不重）；重启后首个事件为原生压缩时从 last-fold 快照恢复封存并继承轮次；仅 DSH 0.4.x 启用尾条保留，环境变量 DSH_CONTEXTINJECTOR_ALPHA_TAIL 可覆写；内嵌 v1.10.90 ([Tgroup] 紧凑骨架 wire v2：折叠运行时新生成的 [Tgroup] 行改用 v2，删除可推导的 g/turn/raw/tools/errors 与逐事件重复内容哈希，只保留 round、紧凑事件（序号/调用索引/状态/退出码/错误码/错误文本哈希）、调用表（callId 8字节摘要+工具索引）、排序工具名表、feed_sha256/skeleton_sha256 与精简 analysis（text/provider/model/prompt）；feed_sha256 一次绑定完整投影内容，skeleton_sha256 绑定 round/事件/调用/工具/feed；analysis 的 kind/prompt_sha256/text_sha256 解析时重建；严格解析/校验、逐轮独立、合批、单次调用、回退与默认关闭契约不变；保留 v1 完整解析读取既有行；内嵌 v1.10.89 ([Tgroup] 输入上限放宽：maxInputUtf8Bytes 配置校验上限 524288 → 600000 UTF-8 B，默认仍 262144 B；允许单轮 prompt 至多 600000 B；生产生效值由 control 调为 600000 B；其余单次调用、off、逐轮独立 Tgroup、合批、回退与默认关闭契约不变；内嵌 v1.10.88 ([Tgroup] 小轮合批但逐轮拆开落地：首轮 [T] <12 条时按最老到最新并入后续合格轮，纳入≥2 轮后累计 [T] >10×轮数即停止，单批最多 8 轮；仍只发一次模型调用，每轮仍各自生成并原位替换一条独立单轮 [Tgroup]、分别写索引；仅净省门槛按批合计，任一响应/校验/放置失败整批回退 baseline；合批超过输入上限时舍弃最老轮重试、不阻塞后续；UI 显示多轮结果；内嵌 v1.10.87 ([Tgroup] 放宽 analysis 长度上限：360 码点/1440 B → 2048 码点/8192 UTF-8 B，并在提示词中要求简洁（目标约 250–500 码点）、超过硬上限仍严格整轮回退；其余单次调用/off/校验/预算/索引契约不变；内嵌 v1.10.86 ([Tgroup] 修复真实宿主自锁：辅助模型调用改用无法命中 live session 的合成路由 sessionId，避开 dsh-session-checkpoint-policy 的 llm/stream 前置 flush 等待 RCS session/flush 在飞折叠而成的环；仍显式 reasoningEffort=off、仅会话路由、单次尝试、不改预算/校验/回退契约；内嵌 v1.10.85 (注入面板 UI 重构：分组卡片式布局、折叠增强与旧轮工具组实时状态、运行诊断集中显示状态刷新/后台折叠/旧轮整理错误、直观中文标签与术语悬浮解释；内嵌 v1.10.84 (注入面板新增 [Tgroup] 实验开关（control.tgroup.enabled + allowSessions 随注入白名单同步）；内嵌 v1.10.83 ([Tgroup] Phase-1 默认关闭：仅显式配置且超预算时对最早可严格证明的 1 个旧轮；一轮单次会话模型调用（reasoningEffort=off，不重试/不换路/不抢救）、严格响应与 feed/skeleton/analysis 校验、净省门槛、all-or-nothing 回退；transcript_expand 支持 seqs/group 多成员 12000 字分页与 group 索引对 last-fold 校验；raw 双射/计数/顺序证明缺失即拒折；内嵌 v1.10.82 (修复子代理 session/flush 重入：回调先让出一个微任务，再读取 pending/清定时器/预检并提交，避免被 projection-cache 在 turn/end 发布期间同步 flush 时撞上 append 重入；两种监听顺序均由 awaited flush 在 detach 前提交且保持幂等；内嵌 v1.10.81 (子代理折叠改由宿主 awaited session/flush 提交（turn/end 后登记 pending，flush 优先/400ms 定时器兜底且互斥，detached/替换会话跳过；不提前闭合可被 steer 的轮）；严格空 mid-surface system-prompt retire 计入完整 span 不丢指令；[Tgroup] 中性工具组 WebUI 与 legacy raw 回填 fail-closed；内嵌 v1.10.80 (移除 single/double [A] 明文压缩：折叠资格仅由 gateFor/白名单决定，不再依赖 sessionModes；旧档位/环境变量/旧 UI 单双选项全部惰性兼容为无损工具转录，历史 [A] 行不改写；内嵌 v1.10.79 (预算恢复性 + system-prompt delta fold-through：①RAW_VERIFY_MAX_CHARS=20k 与 readRawEntry 展开上限一致；预算启用时所有 [T] 行都挂 raw=<seq>（budgetPointers），避免小结果未来无法冷降级；②rawBackfillResolver 仅在 append-only raw tool 顺序与既有 raw= 指针逐位证明一致后，才为缺指针旧 [T] 行补 raw=<seq>，且仅在真正降级时写出，计数/指针/证明不符即拒绝；③仅超预算时把已被后续完整技能目录明确取代的旧 [C] 快照压成占位标记，保留最新目录与非目录 [C]，幂等；④仅严格合法 active-only 且内容归属全覆盖、无 reset/complete/额外字段、非 leading system 的 DSH system-prompt delta 可随跨度整体覆盖，保留在 shadowedSeqs/sourceEventSeqs/raw 中且不转录；宿主在任意 compaction/summary 后由 systemSections 重建最新指令，其它 system/developer 仍 fail-closed。回归 tests/transcript-budget.test.mjs、tests/fold-span-safety.test.mjs、tests/transcript-row-contract.test.mjs) 内嵌 v1.10.78 (定向 tool-registry developer 节点可折叠 + 旧多段布局保持增量分段兼容：①仅 source.kind=tool-registry 且 content 全为合法 tool-addition/tool-removal 的 developer 节点在 system/developer span 屏障中豁免，仍在完整 shadowedSeqs/sourceEventSeqs 内，不挖洞、不删事件；普通 developer 文本与 system 仍拒折；②segments=false 遇到旧多段布局（>1 个自身 checkpoint 且 foldSeq 之前有未转录原始消息）时不再整段重写/永久 fresh-baseline-uncovered，保持旧增量分段语义只折新增尾部；③安全屏障只检查真实 replace 区间，旧前缀节点不再误阻断。回归 tests/fold-span-safety.test.mjs) 内嵌 v1.10.76 (折叠提交失败补 error-end：start 落盘后 summary/replace 任何一步抛错都补 compaction/end{error}，避免宿主 compaction 锁永久卡死、该会话此后再也无法原生压缩；回归 tests/fold-error-close.test.mjs) 内嵌 v1.10.75 (原生压缩 ⇒ 卷封存 + 轮次继承 + 边界缀增（用户定的最小改法）：①原生 compaction/end（非自身、无错误）时把当前卷的转录原文封存到 .ctxinjector/sealed/<sid>/v<N>.json，索引 <sid>.json 记 baseRound/resumeAfterSeq/volumes[]，进程重启后照样生效；封存卷不再被追加、不再进上下文。②轮次继承——新卷的 [ROUND] 从封存时的 foldRound 续号（不重头从 1 开始）。③从摘要边界缀增——新卷只缀增原生摘要覆盖范围（compaction/summary.shadowedSeqs 的最大 seq，回退 surface 上最后一条宿主检查点）之后的节点；仍留在表面的旧卷原地冻结（不遮蔽、不重转录）。④seedFoldState 跳过封存卷（seq ≤ resumeAfterSeq 或文本 hash 命中封存卷）——堵住"原生保留窗口正好落在旧卷上 ⇒ 重启 seed 把旧卷又灌回来"。⑤A/B：control.resetAfterNativeCompaction=false / env DSH_CONTEXTINJECTOR_NATIVE_RESET=0 回到旧行为。回归 tests/native-compaction-reset.test.mjs) 内嵌 v1.10.74 (原生压缩后不复活旧转录：①非自身 compaction/end ⇒ 清空折叠基线并允许重新 seed——此前 seedFoldState 只在 foldText 为空时跑，原生压缩把检查点总结掉后 st.foldText 仍是压缩前旧值，下一折按 transcript=foldText+新段把整份旧转录又拼回去 ⇒ 上下文立刻回到压缩前大小 ⇒ 下一轮再次越线、再次原生压缩（control.resetAfterNativeCompaction=false / env DSH_CONTEXTINJECTOR_NATIVE_RESET=0 可关，A/B 用）；②宿主原生压缩写的 compact-checkpoint 当压缩边界——转录分型把它记 opaque、不产行，折进遮蔽区等于把 summary 从模型视野里删掉，现在折叠从它之后开始、它始终留在表面；回归 tests/native-compaction-reset.test.mjs) 内嵌 v1.10.73 (DSH 0.2.2-rc.2 兼容：runtime-context 快照从裸文本改成 <system-reminder>The following information describes your current session: ...</system-reminder>，旧前缀（Current runtime context）整类失配 ⇒ 尾部快照不再被判为注入 ⇒ 被遮蔽后 DSH 逐轮补发；现在 source.kind 优先（runtime-context 进 DSH_INJECTED_KINDS），前缀匹配前剥 reminder 包裹；回归 tests/dsh-injected-rc2.test.mjs；rc.2 的 session 格式 v4 schema 与 compaction 协议逐字节未变，append 仅新增批量重载、单条形态保留) 内嵌 v1.10.72 (未落盘的 seq 不再冒充业务失败：raw append 是异步的，[T] 行渲染时该 seq 可能还没 flush，回执里的 seq-not-in-raw 只是「稍后再取」。v1.10.67 把它当业务失败提成 FAIL(seq-not-in-raw)，真机上一条 probe 的正文带该回执，[T] 行就标成 FAIL，而同一个 seq 稍后展开实得 6662B ⇒ 模型据此判「工具坏了」。现在 RETRYABLE_CODES 里的码记中性状态 PENDING，行仍只挂 raw=<seq>，不与 FAIL 同权重；readRawEntry 的该回执补 pending:true + hint，工具描述里写明 PENDING 的语义；PENDING 行也不再内联小回执预览（判定列已是「稍后再取」，别复述回执）。方案 2（渲染前 await 一次 raw flush）未采纳：给每个 [T] 行加一次 flush 等待，收益只是省掉一次重试) 内嵌 v1.10.71 (注册即被回收根治：真机"register 不抛错、工具却始终不在可见表里"的根因不是时机、不是 allow 白名单——是每处注册后紧跟的 ctx.effect(() => { dispose?.() }) 把它当场注销了：cordis 的 effect(execute) 会立即执行 execute 并把返回值当 disposer，于是"持有"变成了"立即释放"。隔离实测（tests/probe-effect-dispose.mjs）：naive 写法 registered=false，generator 写法 registered=true。插件内三处（ctx.tools 直挂 / ctx.inject 延迟挂 / 补挂器）统一改走 holdToolRegistration 的 generator 持有形。v1.10.69 的 inject:["tools"]、v1.10.70 的补挂与落盘诊断全部保留，作为无害兜底。模型侧因此第一次真正拿到 transcript_expand 的定义，[T] 行的 raw=<seq> 才成为可点入口) 内嵌 v1.10.70 (工具可见性：注册调用与 memory.mjs 完全一致（插件级 inject:["tools"] + apply 内 ctx.tools.register），但隔离实例实测 register 不抛错、工具就是进不了可见表——apply 时 n=1、1s 后同一实例 n=92/99（含 memory_*/MCP）里却没有它，2s/5s/10s 补挂同样不落。已把"何时丢、丢时 table 里有什么"写进 state-compiler/tools/transcript-expand.json 供线上复查（probe 缺 photoshop 等 bundle，结论不能直接外推到 live）。期间先加三处兜底：pre-step 与工具表变化时补挂、每步检查一次；同时转录行内联 FAIL(错误码) 保证不依赖该工具也能判真伪) 内嵌 v1.10.69 (工具可见性根因探查：工具注册的结论不再只进 console——真机 v1.10.67 的 armed/visible= 只打在用户 cmd 窗口里，重启后无从判读"加载了但模型看不到"。现在 register 成功/失败/可见性探测结果连同 tools/change 复检写进 STATE_DIR/tools/transcript-expand.json，并优先走 ctx.tools 直挂（与 memory.mjs 等已证明可见的插件同路径），tools 未注入才退回 ctx.inject 延迟挂载) 内嵌 v1.10.67 (转录可逆面三修：①工具用法写进注册表——transcript_expand 此前无 description，模型不知道 raw=<seq> 可点、更不知道判定真伪该点它（真机连着三轮回执 ok:false 仍凭 [T] 行尾 OK 下结论）；②业务层判定——行尾 OK/ERR 只判传输层，回执里的 {"ok":false,"error":...} 现在提成 FAIL(错误码)，错误码与体积无关、永远显示；③注册后自检——register 没抛错≠模型看得见，armed 行现在回读可见定义表印 visible=yes/NO 并单列一条 error；体积门槛：只有被遮蔽正文 ≥ rawPtrMinBytes（缺省 1024，control/env 热调、0=永远挂指针退回旧行为）才挂 raw=<seq>，小结果里**失败行与提问答复**把有界预览（≤160 字）内联进同一行 [T]、成功的小回执保持精简 —— 真机回放 71 条：2670B→3382B（+27%），换来 4 条业务失败可见原因、且不再需要回取) 内嵌 v1.10.66 (错误面收口：档位探测失败（off 被拒→去掉档位重试成功）不再进 errs，改记 effortDowngraded；condenseErrResolved 改按 本折成文段>0 且 fallbackReasons.llmErr=0 判定 ⇒ noShrink/tooShort 这类质量性回退不再把成功折叠标成失败。真机 18:53：aCount=6、aFolded=4、noShrink=2、无 llmErr，面板却挂红字) 内嵌 v1.10.65 (折叠侧路由降级：上游摘掉模型或宿主没配该 id 时，按 压缩路由→配置回退→本机 ollama 换路重试，并把实际服务的路由写进 last-fold 的 condenseRoute(via=fallback)；此前折叠侧完全没有降级，模型一死整折无损回退而本机 ollama 明明在跑) 内嵌 v1.10.64 (折叠记录可写性根治：last-fold 字面量曾引用 if 块内的 ioc/condenseErrResolved，两次导致 ioc is not defined ⇒ 整折 append-failed；已改函数级 let，并有结构性测试禁止 last-fold 引用块内变量。显式 max_tokens 不再二次收敛（maxTokensSent 可核验）。面板：已恢复的折叠不显示红字，标记移到「实际使用」行尾) 内嵌 v1.10.61 (错误回执分型：出过错但每一段都折叠成功时 last-fold 记 condenseErrResolved，WebUI 降级为灰字提示而非红字报错——真机 folded=1/1、fallback=0、salvaged=1 的面板仍显示 UNSUPPORTED_REASONING_EFFORT) 内嵌 v1.10.60 (辅助调用会话身份：折叠浓缩/记忆编译/整理三处 purpose=compaction 调用现在都带 sessionId（宿主 dsh-compaction-basic 与 dsh-session-title-llm 一直这么做，适配器靠它生成 x-opencode-session；缺失时 opencode-go 直接 400 MissingSessionID——这是档位回退之后撞到的第二层，实测被 v1.10.59 的档位回退救到的那次重试全部死在这里）) 内嵌 v1.10.59 (推理档位回退：宿主对没有 off 档的模型直接 finish=error UNSUPPORTED_REASONING_EFFORT（实测 opencode-go/deepseek-v4.1-flash），此前整条 [A] 无损回退、记忆编译静默失败；现在被拒时不传 reasoningEffort 再试一次，让正文以默认思考模式参与，并把原因记进 io.errs/llmLast；control.condenseReasoningEffort 置空时终于能表达「完全不传」(此前被真值判断当成未设置)) 内嵌 v1.10.58 (修复异步 turn-end fold 的 compaction turn 归属：调用方未显式给 turn 时，从当前会话事件回溯仍打开的 turn，避免落到下一轮时写 turn:null 触发 v4 日志 "compaction/start does not match the open turn"；内嵌 v1.10.40 (自绘折叠/记忆状态：隐藏宿主「上下文已压缩」行，输入框左侧状态胶囊显示「本折 x% · 累计 y%」，折叠/记忆编译/原生压缩各有琥珀脉冲；记忆编译与原生 compaction 的在飞标记落状态目录，结束即删。内嵌 v1.10.38 (检查点去重 + 微折门槛：同一会话复用同一 compactionId（聊天区只维护一行「上下文已压缩」，不再每轮追加）；摘要改为「本折 x.xx · 累计 y.yy」两个比值（<1 为省）；新原料不足 foldMinShadowBytes（缺省 2048，0=关）不折，等后续轮累积。内嵌 v1.10.37 (折叠触发减法：删除 agent/turn-stopping（本栈 0 次有效折叠），turn/end 成为唯一生产触发点并折掉刚结束的轮；pre-step 退回仅 join（foldJoinTimeoutMs 超时），next() 全路径恰好一次；移除 protectLatestRound 结构性死触发——实测一次 748B 浓缩 60.1s 挡在下一轮前的阻塞路径消失。内嵌 v1.10.36 (代码结构大纲升级为轻量词法抽取：多行签名拼接、箭头函数/IIFE 区分、类/impl 上下文前缀、按语言分规则、注释与单行函数体剔除；仍为 8 项/320 字上限，纯规则零模型。内嵌 v1.10.35 (read 折叠保留有界正文预览：首 24 行 + 末 8 行 + 代码结构大纲（≤320 字），完整原文仍由 raw=<seq> 承载；edit/write 增加 del/ins 行数统计；均不调用模型。内嵌 v1.10.34 (折叠可见性修复：提交改走宿主 compaction 协议 start→summary→compact-checkpoint 替换→end，UI 显示“上下文已压缩”标记且助手原文仍留在人类转录；turn-stopping/turn-end 触发保护最近一轮，不再当场遮掉刚流出的正文；[S] 快照行不再进折叠转录并在续传时清理旧残留；transcript_expand 改 ctx.inject 延迟挂载。内嵌 v1.10.33 (计量口径两处修正：①applyCondense 内部也认 off 档——此前只靠调用方判断，任何新调用点漏判就会在 off 档照样发起付费浓缩（实测真会调模型）；②`stat.calls` 改为**真实发起的调用次数**（llmText 里计数），预算预约数另存 callsReserved——旧口径把短行/回本闸提前返回的「预约」也算成调用，实测 tooShort 行 calls=1 而 auxCalls=0。内嵌 v1.10.32 (折叠账本幂等：同一区间被两个触发点各提交一次时不再重复记账（旧实现每笔写两行 ⇒ 按行求和的 raw/appended 总账翻倍）；monotonic 由硬编码 true 改为按 cumLines 与遮蔽 seq 实算；sanitizeSid 空串回退 unknown，杜绝 .jsonl 无名文件被多会话共用。内嵌 v1.10.31 (DSH session-format v4 兼容：④source.kind=plugin 属退役形态⇒写侧全部改 producer-owned kind=plugin:X（与官方 v3→v4 迁移同形态；v3 宿主对 kind 无枚举校验，单形态双宿主通吃）；读侧（防自转录/注入避让/分类器）统一走 pluginIdOf 双形态识别；⑤session.events 公开数组 rc.3+ 已移除，枚举改 ownEvents/snapshotEvents 兜底，杜绝空表静默降级。内嵌 v1.10.26 (DSH 0.1.5 兼容：①session.events[seq] → session.eventAt(seq)，0.1.5 已移除 events 公开数组，旧写法在 resume-seed/折叠时抛 "Cannot read properties of undefined (reading \'<seq>\')"；②surfaceOp replace 字段 start/end → startSeq/endSeq，0.1.5 按三键定长校验，旧字段名致 "carries an invalid replace surfaceOp"；③遮蔽集排除 role===\'system\' 节点，0.1.5 新增"seq 0 的 system prompt 只能被 system/message 且仅覆盖该节点"保护，旧行为使折叠范围从 0 起 ⇒ "node 0 holds the system prompt" 被拒。三处均保留旧版回退路径，同一文件可跑 0.1.1-rc.2 与 0.1.5-rc.2。含 v1.10.25 及此前全部修复；⑪漂移#11：0.1.7 把 tool-call 从"助手消息内容块"改为**独立 tool/call 事件**⇒ transcribeIncremental 的 pending 永不登记 ⇒ [T] 的工具名/目标整列退化为 ?（真机 118/118）；改以 callId→{name,arguments} 的**事件索引**（callIndexFromEvents）为权威源，块级缺失时回查；老宿主块内自带 name ⇒ 回查不命中、行为逐字不变；⑪b 主症状修复：0.1.7 的工具结果是 {role:tool, toolCallId, isError, content:[text]} **没有 tool-result 块** ⇒ 旧块级分支整类跳过 ⇒ 真机 205 节点折叠后 [T] 行数=0（模型看不到任何工具痕迹）。转录改双形态识别（isToolResultMsg/toolResultCallId，callId 与 isError 回落消息层），并新增**覆盖守卫**：增量内每个工具结果必须产出一行 [T]，少一行即拒绝本次折叠、本轮按原文发送)；⑫当前轮保护：折叠不得吃掉仍在飞的那一轮——closedPrefixEnd 在"所有 call 都已闭合"时返回表面末端，于是 pre-step 折发生在"本轮第 2 步"时会把本轮 user 消息与刚产出的助手回复一并折进转录，表面尾部变成 user 角色节点 ⇒ 宿主视其为未回答的用户轮 ⇒ 再跑一步 ⇒ 同一条用户消息被答两次（真机 session-de4959d2 回合 2 连续两条回答）。新增 openRoundClampEnd：轮起点之后无 turn/end ⇒ 遮蔽终点钳到该起点之前；已结束的轮不受影响；事件不可得则退回旧行为)；⑬压缩比口径修正：旧 shrink = transcriptBytes(累计转录)/shadowedBytes(本折遮蔽) 是**混合口径**，增量折叠上结构性 >1（真机 659%/917%/382400%）⇒ 抽出纯函数 foldShrinkOf 统一为**本折**口径（appendedBytes/incrementalRawBytes），三处引用与面板同步；累计量 transcriptBytes 原样保留；v1.10.40 首折 head 同口径：原样保留的 head 段不计入本折占比（真机 101%→18.5%）)))))))))))'
// 持久化门控与状态（供 WebUI 面板读写/展示；只写纯标量 JSON，无内部活体对象）
// v1.8 可移植：不再硬编码本机绝对路径。DSH_HOME 由启动器注入（start-dsh-web.cmd）；
// 缺省回落到 ~/.dsh，使插件在任何人的机器上开箱可用（显式 env 仍最高优先）。
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const STATE_DIR = process.env.DSH_CONTEXTINJECTOR_STATE_DIR || join(DSH_HOME, 'state-compiler')
const CONTROL_FILE = join(STATE_DIR, 'control.json')       // { enabled, sessions[], condense, updatedAt } —— UI 开关 + session 白名单 + 压缩档
const RUNTIME_FILE = join(STATE_DIR, 'runtime.json')       // 运行参数/最近折叠摘要（UI 展示用）
const LAST_FOLD_FILE = join(STATE_DIR, 'last-fold.json')   // 最近一次折叠详情（含注入内容预览）

// —— condense 档（v1.5，取代 v1.4 布尔 lossy）：off | single | double ——
//   off    = 无损转录折叠（默认档与底线，§8.1）
//   single = 增量内新 [A] 走 4B 前向语义浓缩（留结论/浓缩推理）——v1.4 lossy 原行为
//   double = 双提取：语义浓缩 + 载荷直抄（p1c 架构；孤立载荷值额外清单并入 [A] 行，保真最高、调用更多）
// [U]/[T]/[ROUND] 与旧 transcript（foldText）绝不触碰/绝不回写（只拼新浓缩行，monotonic 前缀保持）。
// 浓缩失败（ollama 离线/超时/返回空/未缩短）自动回退无损：该 [A] 行保留原文，折叠不中断。
// 底气：raw 权威存证——被遮蔽节点原文全量追加 <STATE_DIR>/.ctxinjector/raw/<sid>.jsonl，随时可回放/审计。
// v1.7 增补：per-session 档位 control.json.sessionModes = { <sid>: 'off'|'single'|'double' }，
//   由 composer「本会话压缩模式」（首轮发送前即可选）写入，只作用于该会话。
// v1.9 修订（2026-09-06，档位权威收口）：顶部面板「AI 输出压缩档」已删除——每会话已有独立档位，
//   全局默认（control.json.condense / 旧 lossy 布尔）**不再参与裁决**（字段留作惰性残余，不读写）。
//   档位来源优先级：env DSH_CONTEXTINJECTOR_LOSSY（0/off/single/double，1=兼容 single）>
//                   control.json.sessionModes[<sid>]（本会话档，v1.7，唯一 UI 档位来源）>
//                   （gate=test/env 无 UI 部署：默认无损 off 兜底，保 headless/回归通道）
//   gate=control 时若会话无本会话档 ⇒ **不折叠**（白名单仅门控残余，档位以 sessionModes 为准）。
const ENV_MODE = String(process.env.DSH_CONTEXTINJECTOR_LOSSY ?? '').toLowerCase().trim()
const LOSSY_MODEL = process.env.DSH_CONTEXTINJECTOR_LOSSY_MODEL || 'qwen3-8b-q4:latest'
// v1.8：Ollama 直连降级为**可选**通道 —— 仅当显式设置该 env 才启用（保留本机本地 4B 实验路径）。
// 未设置时浓缩一律走 DSH 已注册模型（见 llmText/resolveCondenseRoute），无本地模型的机器也可用。
const LOSSY_OLLAMA = process.env.DSH_CONTEXTINJECTOR_LOSSY_OLLAMA || ''
const LOSSY_MIN_BYTES = Number(process.env.DSH_CONTEXTINJECTOR_LOSSY_MIN ?? 240)   // [A] 正文 < 此长度不浓缩（不值得）
// 【取自 RCS-0.1.0 返回包】minBytes 热读：`control.condenseMinBytes`（int）可覆盖内置 240，
//   免重启生效（面板改 control.json 即生效，与 #7 condenseMaxTokens 同机制）。
//   缺省仍是 240 ⇒ 不配置时行为与旧版完全一致。注意：调低 = 更多 [A] 会各触发一次浓缩模型调用。
function minBytesOf(io) {
  const n = io && io.minBytes
  return Number.isFinite(n) && n >= 0 ? n : LOSSY_MIN_BYTES
}
// 【v1.10.19 · P1 修复（用户 2026-09-12 实证报告）】默认上限 700 → 2048：
//   实测单次浓缩在 700 下大量 `finish=max-tokens`（double 8/12 运行、single 5/12 运行），
//   截断 ⇒ 视为失败 ⇒ 整条 [A] 无损回退（命中率仅 5–7%）。700 对"要写一段压缩后正文"的任务
//   本就偏紧（尤其是更长的 [A] 或中文），而调大到 8096 后截断归零（命中率 18–20%）。
//   但"一律 8096"会让小输入也按大额度生成、白等延迟（实测单次折叠 2.5s→7.7s），
//   故改为：**上限 2048 + 每次调用按输入长度自适应**（见 effectiveMaxTokens）。
const LOSSY_MAX_TOKENS = Number(process.env.DSH_CONTEXTINJECTOR_LOSSY_MAXTOK ?? 2048)
const LOSSY_TIMEOUT_MS = Number(process.env.DSH_CONTEXTINJECTOR_LOSSY_TIMEOUT ?? 90000)
// 【v1.10.20 · 经济性 P0】浓缩/载荷调用的推理档位，缺省 `off`（禁用思维链）。
//   为什么这是本版最大的一笔经济性修复：`reasoningEffort` 是 dsh-llm 的一等请求项，
//   deepseek 适配器把 'off' 解析为 `{thinking:{type:'disabled'}}`（dsh-llm-deepseek:34）；
//   而**推理 token 与正文 token 共同占用 maxTokens、且一并按输出计费**。
//   本插件此前只传 `purpose:'compaction'`，而未像 harness 的辅助调用（`purpose:'session-title'`，
//   见 dsh-llm-deepseek:31）那样关掉思维链 ⇒ 模型把整个输出额度烧在推理上。
//   实测（1801 字 [A] @maxTokens=768）：reasoningTokens=768 / 输出正文 0 字 / finish=max-tokens
//   ⇒ 整条 [A] 判失败、无损回退：**既付了钱，又没换来任何压缩**。
//   而"压缩"本质是纯删除+逐字摘抄任务，推理无收益。关闭后实测：成功率 3/9 → 9/9、
//   压缩率约 2 倍、单次调用耗时降为 1/3~1/4（见 tools/.probe 证据）。
//   允许值：''（不传，恢复旧行为）| 'off' | 'low' | 'high' | 'max'；非法值一律回落 'off'。
const LOSSY_EFFORTS = new Set(['', 'off', 'low', 'high', 'max'])
const LOSSY_EFFORT = (() => {
  const s = String(process.env.DSH_CONTEXTINJECTOR_LOSSY_EFFORT ?? 'off').trim().toLowerCase()
  return LOSSY_EFFORTS.has(s) ? s : 'off'
})()
function effortOf(io) {
  const s = String((io && io.reasoningEffort) ?? LOSSY_EFFORT).trim().toLowerCase()
  return LOSSY_EFFORTS.has(s) ? s : 'off'
}
// 【v1.10.20 · 经济性 P2】截断抢救（salvage）：`finish=max-tokens` 且正文已明显缩短时，
//   **保留已生成的部分**而不是把这条 [A] 整条判失败。
//   理由：一条被截断的输出，我们已经为输入 token + 已生成的输出 token 全额付过费；
//   整条丢弃 ⇒ 钱花了、上下文一点没省（这正是 P1 观测到的 `aFallback 8/8` 的浪费形态）。
//   改为接受"尾部少了几个要点"的部分结果，换来"这条 [A] 真的变短了"——两者相较，后者才是在跑压缩。
//   两道闸（缺一不可，宁可回退也不污染上下文）：
//     ① 缩短必须达标：`outLen <= inLen * SALVAGE_MAX_RATIO`（只短一点点不值得冒截断风险）；
//     ② 不得残留**半截占位符**（见 DANGLING_PLACEHOLDER_RE）。
const SALVAGE_MAX_RATIO = 0.85
// guardText 把 uuid/hex/路径换成了 `⟦ID0⟧` 这样的占位符，`restoreText` 之后会规则回填成真值。
//   · 完整占位符 `⟦ID0⟧` 在浓缩结果里是**合法**的（回填后即真值）；
//   · 但截断恰好切在占位符中间会留下 `⟦ID` / `⟦ID0` 这种**半截**，`restoreText` 匹配不上 ⇒
//     原样漏进 transcript，既污染上下文、又可能被后续轮次当成真实值。这种必须拒收。
const DANGLING_PLACEHOLDER_RE = /⟦(?![A-Z]+\d+⟧)/
const RAW_DIR = join(STATE_DIR, '.ctxinjector', 'raw')
mkdirSync(RAW_DIR, { recursive: true })
// #4 per-session 最近折叠：除全局 last-fold.json，另按会话存一份，供注入面板"按当前会话"展示
const LAST_FOLD_PER = join(STATE_DIR, '.ctxinjector', 'last-fold')
mkdirSync(LAST_FOLD_PER, { recursive: true })
// 【在飞折叠标记】面板「上一轮输出压缩中…」的数据源（用户报：后台折叠期间面板一片空白，以为没折）。
//   目录/命名与上面 per-session 副本**同款口径**（bare sid → 非法字符换 _ → 截断 120），
//   内容 { sessionId, trigger, startedAt, step, round? }。
//   【v1.10.2 修复 2026-09-10（用户实测报障）】旧实现只在 scheduleFold 的排队路径写标记、
//   在它那个 Promise 落定时删；而当时的 pre-step 路径是**直接调用 foldAttempt**、完全绕过 scheduleFold
//   ⇒ 只有排队折才有标记。用户会话实际走 pre-step（last-fold.json: trigger=pre-step）⇒
//   /status.foldInflight 恒为 null ⇒ 会话页「压缩中」小标真机上永不出现。槽位/位置/CSS 都是对的
//   （localStorage.ciFoldChipForce='1' 强制可见即证），坏的是数据侧——本文件。
//   现在生命周期搬进**折叠主体**：foldAttempt 入口写、finally 删 ⇒ 任何调用点（轮末后台 / 回归直折）
//   一律自动覆盖，不存在"某条触发路径忘了写"的余地（单点收口，不再依赖调用方自觉）。
//   UX（本修复的重点，不是副作用）：pre-step 折叠的"压缩中"窗口 = **下一轮已开始、模型还没开始流式
//   输出的那几秒**——这正是用户盯着屏幕等回复的时刻，是最该显示小标的位置；而旧实现只在轮末排队折
//   显示，那一刻用户正在读上一条回复、并不在等，等于把指示器放在没人看的窗口里。
//   per-sid 语义：一会话一枚标记；同 sid 重入/并发（如 join 超时后 pre-step 又自折一次）用计数只清最后一次。
//   陈旧标记（进程崩溃残留）不由本侧清理——host /status 有 10 分钟陈旧闸兜底（见 webui/lib/index.mjs）。
//   ⚠ 读写全部 try/catch：标记只是观测面，**绝不允许**影响折叠本身。
const FOLD_INFLIGHT_DIR = join(STATE_DIR, '.ctxinjector', 'fold-inflight')
mkdirSync(FOLD_INFLIGHT_DIR, { recursive: true })
// v1.10.39：宿主原生 compaction 的在飞标记（WebUI 自绘「原生压缩中」脉冲；宿主自带的压缩行已被插件隐藏）。
const NATIVE_COMPACTION_DIR = join(STATE_DIR, '.ctxinjector', 'native-compaction')
// 【v1.10.75】封存卷（seal）。契约（用户定的最小改法，见 tests/native-compaction-reset.test.mjs）：
//   原生压缩发生后，它写的 compact-checkpoint 就是**压缩前历史的权威总结**；我们那份覆盖同一区间的
//   转录（LOG 表）如果继续被追加/重新拼进去，等于把宿主刚压掉的内容又灌回上下文（真机：压缩后
//   请求立刻回到压缩前大小 ⇒ 下一轮再越线 ⇒ 再压缩，逐轮循环）。
//   故：旧卷**封存**（原文落盘、不再进上下文、不再被追加），新卷①继承轮次②只从原生摘要边界之后缀增。
//   目录布局：sealed/<sid>.json = 索引（baseRound / resumeAfterSeq / volumes[]）；
//             sealed/<sid>/v<N>.json = 该卷全文 + 元数据（rounds 区间、seq 区间、bytes、sha256）。
const SEALED_DIR = join(STATE_DIR, '.ctxinjector', 'sealed')
// [Tgroup] Phase-1 derived group index: <STATE_DIR>/.ctxinjector/tgroup-index/<sid>/<g>.json.
// Never authority for checkpoints/raw; validated against its stored canonical line on use.
const TGROUP_INDEX_DIR = join(STATE_DIR, '.ctxinjector', 'tgroup-index')
// 【v1.10.5 ★必须-1（协作：TESTBRANCH 规格方 LogCompiler K）】折叠索引：seq 区间 ↔ 转录**累计行号**。
//   为什么不用 last-fold.json：它会被后续折叠覆盖，不能做溯源锚点。本文件**只追加**（NDJSON）。
//   为什么用累计行号而不是段内行号：转录是单调前缀（foldText 只追加），段内行号在 1MB 轮转下
//   会歧义（每文件从 1 起还是跨文件连续？），累计行号自带不变量
//   cumLines.before(后一条) ≥ cumLines.after(前一条)，且 bytes.transcript 单调不减可做第二重校验。
const FOLD_INDEX_DIR = join(STATE_DIR, '.ctxinjector', 'fold-index')
// rotate.index = 该会话转录当前已轮转出的段数（logcompiler 每超 ROTATE_BYTES 切一份 <sid>.log.N）
function foldRotateIndex(sid) {
  try {
    const bare = String(sid ?? '').replace(/^session-?/i, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
    const dir = process.env.LOGCOMPILER_OUT ? dirname(process.env.LOGCOMPILER_OUT) : join(STATE_DIR, 'transcripts')
    let n = 0
    while (existsSync(join(dir, bare + '.log.' + (n + 1)))) n += 1
    return n
  } catch { return 0 }
}
// 只在折叠**提交成功后**调用（失败/延后如 pair-split 不写）；写失败绝不影响折叠。
function writeFoldIndex(rec) {
  try {
    mkdirSync(FOLD_INDEX_DIR, { recursive: true })
    const bare = String(rec.sid ?? '').replace(/^session-?/i, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
    const fp = join(FOLD_INDEX_DIR, bare + '.jsonl')
    // 【v1.10.32 · 幂等记账】同一区间可能因重试/并发被提交两次（0.2 真机曾因两个触发点各折一次，
    //   每笔折叠被写两行，除时间戳外逐字相同，间隔 1.7–1.9s）。
    //   旧实现各写一行 ⇒ 任何「按行求和」的总账（raw / appended / 压缩倍数）翻倍。
    //   这里比对最后一行：同一 foldSeq 再来一次即视为同一笔，跳过记账（读数以先到的那次为准）。
    try {
      const prevText = readFileSync(fp, 'utf8')
      const lastLine = prevText.trim().split('\n').pop()
      if (lastLine) { const prev = JSON.parse(lastLine); if (prev && prev.foldSeq === rec.foldSeq) return }
    } catch { /* 文件尚不存在或不可读 ⇒ 正常写入 */ }
    // 【v1.10.32 · monotonic 实算】旧值是硬编码 true（自证字段）；改为按遮蔽 seq 与累计行号实算，
    //   免得下游把「机器没验过」当成「已验证」（与 22.4× 那次教训同类）。
    const seqs = Array.isArray(rec.shadowedSeqs) ? rec.shadowedSeqs.map(Number) : []
    const seqMono = seqs.every((v, i) => i === 0 || v > seqs[i - 1])
    const cumMono = !(Number.isFinite(rec.cumBefore) && Number.isFinite(rec.cumAfter)) || rec.cumAfter >= rec.cumBefore
    const line = JSON.stringify({
      t: Date.now(), sessionId: rec.sid, foldSeq: rec.foldSeq, shadowedSeqs: rec.shadowedSeqs ?? [],
      cumLines: { before: rec.cumBefore, after: rec.cumAfter },
      bytes: { shadowed: rec.shadowedBytes, transcript: rec.transcriptBytes },
      // v1.10.25 经济性口径（附加字段，旧消费方零改动）：live = 提交后真实请求体量；
      //   raw = 本折新原料字节；appended = 本折新增转录字节（foldRatio = appended/raw）
      ...(Number.isFinite(rec.liveBytes) ? { live: rec.liveBytes } : {}),
      ...(Number.isFinite(rec.incrementalRawBytes) ? { raw: rec.incrementalRawBytes } : {}),
      ...(Number.isFinite(rec.appendedBytes) ? { appended: rec.appendedBytes } : {}),
      // controlled-rewrite 只保证遮蔽 seq/累计行号纪律，不保证逐字节前缀；不能把两者混为一个 true。
      monotonic: rec.monotonic ?? (seqMono && cumMono), rotate: { file: 'transcripts', index: foldRotateIndex(rec.sid) }, trigger: rec.trigger,
      ...(rec.budget ? { budget: rec.budget } : {}),
      // v1.10.13 多段转录：本次折叠同时遮蔽的 head 段 seq（附加字段，cumLines 语义不变 ⇒ 消费方无需改）
      ...(Array.isArray(rec.headSeqs) && rec.headSeqs.length > 0 ? { headSeqs: rec.headSeqs } : {}),
    })
    appendFileSync(fp, line + '\n', 'utf8')
  } catch (err) { console.error('[contextinjector] fold-index failed:', err?.message ?? err) }
}
function foldInflightFile(sid) {
  return join(FOLD_INFLIGHT_DIR, sanitizeSid(String(sid ?? '').replace(/^session-?/i, '')) + '.json')
}
function writeFoldInflight(args) {
  try {
    const fp = foldInflightFile(args?.sid)
    try { rmSync(fp, { force: true }) } catch { /* 旧残留删不掉也不阻断写入（force 已忽略不存在） */ }
    const meta = {
      sessionId: args?.sid ?? null,
      trigger: args?.trigger ?? null,
      startedAt: Date.now(),
      step: Number.isFinite(args?.stepNo) ? args.stepNo : 0,
    }
    if (Number.isFinite(args?.round)) meta.round = args.round // 调用方已知轮号时带上（JSON.stringify 会省略 undefined）
    writeFileSync(fp, JSON.stringify(meta, null, 2) + '\n', 'utf8')
  } catch (err) { console.error('[contextinjector] fold-inflight write failed:', err?.message ?? err) }
}
function clearFoldInflight(sid) {
  try { rmSync(foldInflightFile(sid), { force: true }) } catch (err) {
    console.error('[contextinjector] fold-inflight clear failed:', err?.message ?? err)
  }
}
// 在飞折叠深度（per-sid）：**只清最后一次**。可能真并发的唯一场景是 join 超时——
//   pre-step join 一个有超时闸的后台折叠，超时后 pre-step 自己又折一次（同一 sid 两次在飞）。
//   若各自 finally 都无条件删标记，先落定的那个会把仍在飞的那个的标记删掉（小标提前熄灭、界面撒谎）。
//   故：入口 +1，出口 -1，减到 0 才删文件；重入时 writeFoldInflight 覆盖写（startedAt 刷新为本次的真实起点）。
const foldInflightDepth = new Map() // sid -> 在飞折叠次数
// 入口（foldAttempt 的第一件事）。**绝不抛**：标记坏了也不能让折叠消失。
function enterFoldInflight(args) {
  try {
    const sid = args?.sid
    foldInflightDepth.set(sid, (foldInflightDepth.get(sid) ?? 0) + 1)
    writeFoldInflight(args) // 覆盖写：startedAt 取本次折叠的真实起点，不留上一次的旧时间戳
  } catch (err) { console.error('[contextinjector] fold-inflight enter failed:', err?.message ?? err) }
}
// 出口（foldAttempt 的 finally）。成功 / 失败 / 提前 return / 异常一律走到这里。**绝不抛**。
function exitFoldInflight(sid) {
  try {
    const n = (foldInflightDepth.get(sid) ?? 0) - 1
    if (n > 0) { foldInflightDepth.set(sid, n); return } // 同 sid 还有折叠在飞 ⇒ 标记必须留着
    foldInflightDepth.delete(sid) // 计数缺失（n<0）也会走到这里 ⇒ 失败方向是"删掉"，绝不留"永久压缩中"
    clearFoldInflight(sid)
  } catch (err) { console.error('[contextinjector] fold-inflight exit failed:', err?.message ?? err) }
}

// v1.7：本会话档（sessionModes）查询——命中则优先于全局默认档；键与运行时 id 都做前缀归一比较
function perSessionMode(ctrl, sid) {
  const sm = ctrl?.sessionModes
  if (!sid || !sm || typeof sm !== 'object') return null
  const n = normSessionId(sid)
  for (const k of Object.keys(sm)) {
    if (normSessionId(k) === n) {
      const v = sm[k]
      if (v === 'double' || v === 'single' || v === 'off') return v
    }
  }
  return null
}
function condenseMode(gate, ctrl, sid) {
  if (gate === 'off') return 'off'
  if (ENV_MODE === 'double') return 'double'
  if (ENV_MODE === 'single' || ENV_MODE === '1') return 'single'
  if (ENV_MODE && ENV_MODE !== 'off' && ENV_MODE !== '0') return 'single' // 其它非空值按 single 保守处理
  const per = perSessionMode(ctrl, sid)
  if (per) return per
  // v1.9：全局默认档（control.condense / lossy 布尔）已废止、不再参与裁决。
  // test/env 直通（headless/回归/operator 部署）无本会话档 → 无损 off 兜底；
  // control 门控下无本会话档 → null（调用方判"不折叠"，无隐式默认）。
  if (gate === 'test' || gate === 'env') return 'off'
  return null
}
// —— v1.6 keepInject 档（注入节点避让折叠，见版本说明文档 v1.6）——
//   false = v1.5 旧路径：遮蔽整段（含 DSH 注入节点）→ 每轮 policy 重注入（~492B/轮）
//   true  = v1.6 路径：遮蔽候选截断在最后一个 DSH 注入节点之后 → 快照始终在场 → 零补发
// 【默认值翻转（取自 RCS-0.1.0）2026-09-10】默认改为 **true**：RCS 实测"关闭时折叠把 DSH 的
//   runtime 快照 / skill 目录节点折掉 → DSH 每轮补发一份（8 次折叠 → 8 次补发，9 轮出现 9 份快照
//   + 9 份目录）"；本机 2026-09-10 在测试分支复现同一现象（control.json 无 keepInject 字段的实例
//   最新转录里 [S] 快照行出现 4 次）。故与 RCS 对齐：默认避让，改由显式值关闭。
// 档位来源优先级：env=1 强制 ON / env=0 强制 OFF > control.json.keepInject===false 关闭 > **默认 ON**
const KEEP_INJECT_ENV = process.env.DSH_CONTEXTINJECTOR_KEEPINJECT
function keepInjectOn(gate, ctrl) {
  if (gate === 'off') return false
  if (KEEP_INJECT_ENV === '1') return true
  if (KEEP_INJECT_ENV === '0') return false
  if (ctrl?.keepInject === false) return false
  return true // 0.2.3/RCS 起默认 ON（旧行为可用 DSH_CONTEXTINJECTOR_KEEPINJECT=0 或 control.keepInject=false 恢复）
}

// —— #6 折叠时机（取自 RCS-0.1.0 返回包）——
// 用户诉求："一旦压缩完成就先进入 LOG 并且渲染在 WEB，这样用户能及时得到指令"。
// 旧实现只在**下一轮** agent/pre-step 折叠 ⇒ 本轮回复读完到下一轮发请求之间才压缩，
// 面板上的「最近一次折叠」与 last-fold.json 永远慢一拍。现增加 turn 结束即折（后台），
// pre-step 只做 join，保证下一轮请求看到的仍是已折叠 surface（语义与旧实现等价）。
const FOLD_AT_TURN_END_ENV = process.env.DSH_CONTEXTINJECTOR_FOLD_AT_TURN_END
// 默认**开**（用户明确要求）。turn/end 是唯一的生产折叠触发点，故显式 control.foldAtTurnEnd=false
// 或 env=0 ⇒ **完全不折**（应急闸）；pre-step 只剩 join，没有别的触发点可回退。
function foldAtTurnEndOn(ctrl, env = FOLD_AT_TURN_END_ENV) {
  const e = String(env ?? '').trim()
  if (e === '0') return false
  if (e === '1') return true
  return ctrl?.foldAtTurnEnd !== false
}
// join 超时（**安全闸**）：turn 结束的后台折叠可能要调浓缩模型（本地 4B 约 7–18s）。
//   若下一轮 pre-step 无限期等它，用户的下一轮就会被一个慢模型卡住（这是本项目一直不敢开 turn-end 折的原因）。
//   故 join 必须有上限：超时即放弃等待、照旧走"本轮要用的 surface"（折叠结果晚一点落，等价于今天的旧行为），
//   并只记一条 fold-join-timeout（不刷屏）。缺省 3000ms；非法值/负数一律回落缺省。
const FOLD_JOIN_TIMEOUT_MS = Number(process.env.DSH_CONTEXTINJECTOR_FOLD_JOIN_MS ?? 3000)
function foldJoinTimeoutMs(ctrl, fallback = FOLD_JOIN_TIMEOUT_MS) {
  const fb = Number.isFinite(fallback) && fallback > 0 ? fallback : 3000
  const n = ctrl?.foldJoinTimeoutMs
  if (typeof n === 'number' && Number.isFinite(n) && n > 0) return Math.floor(n)
  return fb
}
// 微折门槛（v1.10.38）：新原料不足此字节就不折，等后续轮累积。缺省 2048，control=0 关闭。
// 动机：turn-end 成为唯一触发点后，每轮（包括只发一句“wtf”的微轮）都会提交一个检查点，
// 聊天区会不断出现「上下文已压缩」标记；小轮折了也省不了多少，反而刷屏 + 可能触发一次浓缩调用。
const FOLD_MIN_SHADOW_BYTES = 2048
function foldMinShadowBytesOf(ctrl) {
  const n = ctrl?.foldMinShadowBytes
  if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return Math.floor(n)
  return FOLD_MIN_SHADOW_BYTES
}
// 冷行总预算：缺省/0/非法值关闭，保持旧折叠逐字节行为。单位是 UTF-8 bytes。
function transcriptBudgetBytesOf(ctrl) {
  const n = ctrl?.transcriptBudgetBytes
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}
// 最近 K 个已闭合真人轮保持完整；当前轮另由 openRoundClampEnd 保护。
function transcriptKeepRoundsOf(ctrl) {
  const n = ctrl?.transcriptKeepRounds
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 2
}
// 原生压缩后重置折叠基线（v1.10.74）：缺省 **开**。
//   control.resetAfterNativeCompaction=false 或 env DSH_CONTEXTINJECTOR_NATIVE_RESET=0 可关（A/B 用）。
//   动机见 compaction/end 分支的长注释：不重置 ⇒ 下一次折叠把宿主已经总结掉的整份旧转录再灌回去。
const NATIVE_RESET_ENV = process.env.DSH_CONTEXTINJECTOR_NATIVE_RESET
function nativeCompactionResetOn(ctrl, env = NATIVE_RESET_ENV) {
  const e = String(env ?? '').trim()
  if (e === '0' || e === 'false') return false
  if (e === '1' || e === 'true') return true
  return ctrl?.resetAfterNativeCompaction !== false
}
// raw 指针门槛（v1.10.67）：[T] 行只在**被遮蔽结果正文 ≥ 此字节数**时才挂 raw=<seq>。
// 动机（用户定档）：raw= 是回取入口，回取要一次工具往返；小结果（一次 ok 回执、一次 404、
// 一份几百字的 grep 命中）用往返换回来不划算，且模型容易为一条 OK 去展开。故：
//   · 正文 ≥ 门槛 ⇒ 只挂 raw=<seq>（可展开，正文不进转录）；
//   · 正文 <  门槛 ⇒ 不挂指针，把有界预览（≤RAW_PREVIEW_CHARS 字）内联在**同一行** [T] 里，
//     信息不丢、往返也省了。control.rawPtrMinBytes / env 可热调（0 = 永远挂指针，退回旧行为）。
const RAW_PTR_MIN_BYTES = 1024
const RAW_PREVIEW_CHARS = 160
function rawPtrMinBytesOf(ctrl) {
  const n = ctrl?.rawPtrMinBytes
  if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return Math.floor(n)
  const e = Number(process.env.DSH_CONTEXTINJECTOR_RAW_PTR_MIN)
  if (Number.isFinite(e) && e >= 0) return Math.floor(e)
  return RAW_PTR_MIN_BYTES
}
// 折叠门控（env 为最高优先，与 keepInject 同款语义）：
//   env=1 强制（无视白名单，供真机实验）> env=0 强制关 > gate !== 'off'（白名单/回归通道）
function foldGateOpen(ctrl, gate, env = FOLD_AT_TURN_END_ENV) {
  const e = String(env ?? '').trim()
  if (e === '1') return true
  if (e === '0') return false
  return gate !== 'off'
}

mkdirSync(STATE_DIR, { recursive: true })
if (OUT_FILE) mkdirSync(dirname(OUT_FILE), { recursive: true })

function readControl() {
  try { return JSON.parse(readFileSync(CONTROL_FILE, 'utf8')) } catch { return null }
}
function sessionIdOf(session) {
  return session?.id ?? session?.sessionId ?? session?.goalId ?? session?.name ?? null
}
// 目录名可能是 session-<uuid>，运行时 session.id 可能是同值或去前缀的 uuid —— 归一比较
const normSessionId = (s) => String(s ?? '').replace(/^session-?/i, '')
// 【v1.10.80】子代理默认继承主/祖先会话的折叠资格：历史版本以“子代理不折”为由全部旁路，
//   但子代理同样会遭遇上下文上限与宿主原生压缩。现在 [A] 明文压缩已移除，折叠只是无损工具转录，
//   子代理继承父/祖先白名单即可参与；若自身被显式加入白名单也允许。仅继承已启用且列名者，
//   非白名单/关闭状态下仍不折；无 parentSession 的丢失元数据案例保守不折。
function isSubagentSession(session) {
  try {
    return session?.header?.origin === 'subagent' || session?.meta?.origin === 'subagent'
  } catch { return false }
}
function subagentParentId(session) {
  try {
    const h = session?.header || session?.meta || {}
    if (h.origin !== 'subagent') return null
    const id = h.parentSession ?? session?.parentSession ?? session?.parentSessionId
    return id ? String(id) : null
  } catch { return null }
}
function agentHeader(ctx, id) {
  try {
    const reg = ctx?.agents ?? (typeof ctx?.get === 'function' ? ctx.get('agents') : null)
    const a = reg && typeof reg.get === 'function' ? reg.get(id) : null
    return a?.session?.header ?? a?.header ?? null
  } catch { return null }
}
function whitelistedSession(control, id) {
  try {
    if (!control || control.enabled !== true || !id) return false
    return Array.isArray(control.sessions) && control.sessions.some((s) => normSessionId(s) === normSessionId(id))
  } catch { return false }
}
function gateFor(sid, control, session, ctx = null) {
  let subagent = false
  try { subagent = isSubagentSession(session) } catch { /* ignore */ }
  if (subagent) {
    // 显式加入白名单（或将来宿主按子会话选择）优先。
    if (whitelistedSession(control, sid)) return { gate: 'control', subagent: true, explicit: true }
    // 默认继承：沿 parentSession 找已启用白名单中的祖先。ctx.agents 存在时还可解析嵌套子代理链；
    // 拿不到父 header 时立即停止（fail-closed），不会因为“是子代理”就误折未启用主会话的孩子。
    const visited = new Set()
    let pid = subagentParentId(session)
    while (pid) {
      const key = normSessionId(pid)
      if (visited.has(key)) break
      visited.add(key)
      if (whitelistedSession(control, pid)) return { gate: 'control', subagent: true, inheritedFrom: pid }
      const h = agentHeader(ctx, pid)
      if (!h || h.origin !== 'subagent') break
      pid = h.parentSession ? String(h.parentSession) : null
    }
    return { gate: 'off', subagent: true }
  }
  if (TEST_ROUND) return { gate: 'test' }
  if (ENABLED) return { gate: 'env' }
  const n = normSessionId(sid)
  if (whitelistedSession(control, sid)) return { gate: 'control' }
  return { gate: 'off' }
}
function persistLastFold(meta) {
  try {
    writeFileSync(LAST_FOLD_FILE, JSON.stringify(meta, null, 2) + '\n', 'utf8')
    // #4 per-session 副本：注入面板按当前会话读自己的最近折叠，而非串到别的会话
    if (meta && meta.sessionId) {
      const bare = String(meta.sessionId).replace(/^session-?/i, '')
      writeFileSync(join(LAST_FOLD_PER, sanitizeSid(bare) + '.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
    }
  } catch (err) { console.error('[contextinjector] lastFold persist failed:', err?.message ?? err) }
}

const hash256 = (s) => createHash('sha256').update(String(s)).digest('hex')

// #5 压缩器IO比（2026-09-10 口径重写，取自 RCS-0.1.0）：**不再需要 S**（固定注入前缀净字节）。
//   ivrRecord 只用 shadowedBytes / transcriptBytes 两个数算 inBytes/outBytes/ratio；
//   旧的 _sysBytesCache + ivrSystemBytes()（每会话取 requestHeader().system 并缓存）已删除——
//   它唯一的用途就是把 S 喂给旧 IVR 公式（S 只会把读数推向 1，在 RCS 架构下测量的是"空气"）。
//   `ivrEnsure(stateDir, sid, S)` 的 S 形参保留以兼容旧调用方，函数体内显式忽略。

function blocksOf(m) { return Array.isArray(m?.content) ? m.content : [] }

// v1.10.91: DSH 0.4.x compaction-basic only treats a session as having answered
// history when the current surface still contains an assistant reply. A turn-end
// fold shadows the final reply into our own user-role checkpoint, leaving only
// [system, checkpoint]; alpha then finds no compactable range ("No compactable
// history yet." for /compact, and automatic pressure compaction silently does
// nothing). On 0.4.x hosts we therefore keep that single trailing assistant reply
// outside the fold; the next fold transcribes it normally. Older hosts (and unit
// tests without a real DSH launcher) keep the original behaviour.
function alphaHostAssistantTailGuard() {
  try {
    const ov = String(process.env.DSH_CONTEXTINJECTOR_ALPHA_TAIL ?? '').trim()
    if (ov === '0') return false
    if (ov === '1') return true
    const p = Array.isArray(process.argv) ? process.argv[1] : null
    if (!p) return false
    const pkg = JSON.parse(readFileSync(join(dirname(p), '..', 'package.json'), 'utf8'))
    return !!(pkg && pkg.name === '@deepseek-ai/dsh' && /^0\.4\./.test(String(pkg.version || '')))
  } catch { return false }
}
// §1.2 content-only：reasoning/thinking 块恒剥离（注入器不转录思维链）。
// 实测 deepseek-v4-flash 无独立 reasoning 块（内容以 text 到）；qwen/ollama 类以 thinking 块到则在此剥掉，
// 使 [A] 只收真实正文 —— 降注入前缀 / 压缩器输入，避免旧思维链回流诱导。
function isReasoningBlock(b) { return b?.type === 'reasoning' || b?.type === 'thinking' }
function inline(s) { return String(s ?? '').replace(/[\r\n]+/g, ' ').trim() }

function log(tag, row = {}) {
  if (!OUT_FILE) return
  try {
    appendFileSync(OUT_FILE, JSON.stringify({ t: Date.now(), enabled: ENABLED ? 1 : 0, tag, ...row }) + '\n', 'utf8')
  } catch (err) {
    console.error('[contextinjector] log failed:', err?.message ?? err)
  }
}

// 【v1.10.25 · 计量修复（★经济性口径的根因）】块文本提取。
//   为什么必须有它：`tool-result` 的正文在 `content` 字段里，而它的**实际形状是块数组**
//   （真机日志实证：`{"type":"tool-result","toolCallId":"call_…","content":[{"type":"text","text":"…"}]}`）。
//   旧实现写的是 `tr:${b.name}:${b.content}` —— 对数组做模板字符串 ⇒ 一律得到 `[object Object]`，
//   于是**工具结果正文（真机上占会话字节的大头，实测 159KB/185KB）在计量里只算 ~30B**。
//   后果（2026-09-14 付费跑批 A01-off-1 实证）：主指标 `shrink = transcriptBytes/shadowedBytes`
//   长期停在 0.998 附近 ⇒ 从文件层看"折叠几乎什么都没省"，而被折掉的恰恰是工具正文。
//   这不是显示问题：`shadowedBytes` 是**经济性指标**，计量盲区会让"折叠有没有收益"无法从文件层
//   判断——协作方据此得出了与事实相反的结论（详见 docs/DESIGN-prompt-cost-accounting.md）。
function blockTextOf(c) {
  if (c === null || c === undefined) return ''
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map(blockTextOf).join('')
  if (typeof c === 'object') {
    if (typeof c.text === 'string') return c.text
    if (c.content !== undefined) return blockTextOf(c.content)
    try { return JSON.stringify(c) } catch { return '' }
  }
  return String(c)
}
function messageBytes(m) {
  const parts = blocksOf(m).map((b) => {
    switch (b.type) {
      case 'text': return `text:${b.text ?? ''}`
      case 'tool-call': return `tc:${b.name ?? ''}:${b.arguments ?? ''}`
      // tool-result：正文按块结构取全文（v1.10.25 修复）；name 缺失时退回 toolCallId，便于辨识
      case 'tool-result': return `tr:${b.name ?? b.toolCallId ?? ''}:${blockTextOf(b.content)}`
      default: return `${b.type}:${JSON.stringify(b).slice(0, 120)}`
    }
  })
  return `${m?.role ?? '?'}\u0001${parts.join('\u0001')}`
}
function summarize(m) {
  const bytes = messageBytes(m)
  return { role: m?.role ?? '?', src: m?.source?.kind, bytes: bytes.length, hash: hash256(bytes).slice(0, 16) }
}
function snapshotOf(session) {
  try { return session.deriveMessages().map((m) => summarize(m)) } catch { return null }
}
// 折叠消息视图：只挑 CONTEXTinjector 自己的折叠消息（runtime-context 等注入面也带
// plugin 族 source，但标识不同；v1.10.27 起双形态——旧 kind:'plugin'+plugin 字段 / 新 kind:'plugin:X'），
// 验证其进入真实请求后逐字节在场
function transcriptNodesOf(msgs) {
  return (msgs ?? [])
    .filter((m) => pluginIdOf(m?.source) === 'CONTEXTinjector')
    .map((m) => { const b = messageBytes(m); return { bytes: b.length, hash: hash256(b).slice(0, 16) } })
}

function pathOf(argsJson) {
  try {
    const a = JSON.parse(argsJson ?? '{}')
    for (const k of ['file_path', 'path', 'directory']) if (typeof a[k] === 'string' && a[k].trim()) return a[k].trim()
  } catch { /* not json */ }
  return '-'
}

// 可折叠前缀端点（#4 修复 2026-09-10，取自 RCS-0.1.0 返回包：配对安全钳制）：
//   原实现两缺口：a) 每消息只取首个 tool-result（.find）→ 并行工具/多结果消息漏配、pending 残留；
//                b) 仅以"最后一条已配对结果"为端点，未校验"call 在区间内、其 result 在区间外"的切分
//                   → 遮蔽区间切出孤儿 tool-result → INVALID_REQUEST（与 §13 分类改动同源风险区）。
//   现：① 收集全部 call/result（多结果消息不漏）；② 候选端点后做配对钳制——任何"call 在内 result
//       在外/缺失"或"result 在内 call 在外/缺失"的配对都把端点回退到该配对之前，迭代至稳定，
//       保证区间内每个 tool-call↔tool-result 配对完整（永不切 pair）。
// 【v1.10.17】中止一轮留下的**悬空 tool-call**：call 在 surface 上、结果永远不会来（用户按了停止）。
//   判据：该 call 所属的那一轮**已经结束**（其节点 seq 之后存在 `turn/end` 事件）⇒ 结果确定不会再来。
//   这类 call 允许被跨越；**轮未结束**（工具在飞、结果可能马上到）时绝不跨越 —— 否则结果晚到会成
//   孤儿 tool-result（v1.6 的 INVALID_REQUEST 血债）。拿不准一律返回空集（保守）。
// 【当前轮保护 · 2026-09-30 真机 session-de4959d2 修复】
//   病灶：pre-step 折若发生在"本轮第 2 步"（本轮首个 tool-call 已配到 result），closedPrefixEnd 会因
//   "所有 call 都已闭合"而返回**表面末端** ⇒ 本轮的 user 消息与刚产出的助手回复一起被折进转录，
//   表面尾部变成一条 **user 角色**的转录 ⇒ 宿主视其为"未回答的用户轮" ⇒ 再跑一步、同一条用户消息
//   被答两次（真机 turn=2：连续两条对同一问题的不同回答）。
//   判据与既有纪律一致——只折叠"已经彻底结束"的内容：某轮结束 ⇔ 其起点之后存在 turn/end 事件
//   （与 collectDeadCalls 的 dead-call 判定同源）。查不到事件时**不钳制**，退回旧行为，
//   以免因查询失败让折叠永久停摆。纯函数，可单测。
// 【0.1.27 · 压缩比口径】本折压缩后占比 = 本次新增转录 ÷ 本次被转写的新原料。
//   为什么必须"本折 ÷ 本折"：旧写法是 transcriptBytes(累计转录) / shadowedBytes(本折遮蔽)，
//   首次折叠时二者同源才显得正常，增量折叠上结构性 >1（真机 5914%、917%、3824 倍）。
// 【0.1.38 · head 段同口径】首折转录里有一段原样保留的 head（首次折叠前的首轮消息）：
//   它折叠前后都是同一批字节（raw 1756B → transcript 1756B），字节中性，既不该进分子也不该进分母。
//   旧实现分子含 head、分母只算新原料 ⇒ 真机 2150/2132=101%（新段实际 393B=18.5%）。
//   缺增量数据的旧记录（v1.10.25 之前）回退旧算式，保证字段恒为数值。纯函数，可单测。
export function foldShrinkOf({ appendedBytes, incrementalRawBytes, headBytes = 0, transcriptBytes, shadowedBytes }) {
  const ap = Number(appendedBytes)
  const raw = Number(incrementalRawBytes)
  if (Number.isFinite(ap) && Number.isFinite(raw) && raw > 0) {
    const head = Number(headBytes)
    const retained = Number.isFinite(head) && head > 0 ? head : 0
    return Number((Math.max(0, ap - retained) / raw).toFixed(4))
  }
  const tr = Number(transcriptBytes), sh = Number(shadowedBytes)
  if (Number.isFinite(tr) && Number.isFinite(sh)) return Number((tr / Math.max(1, sh)).toFixed(4))
  return null
}

export function openRoundClampEnd(entries, session, end) {
  try {
    if (!(end >= 0)) return end
    let openIdx = -1
    for (let i = Math.min(end, (entries?.length ?? 0) - 1); i >= 0; i--) {
      const m = entries[i]?.msg
      if (!m || m.role !== 'user') continue
      let cls = null
      try { cls = classifyMessageSource(m.source)?.cls ?? null } catch { cls = null }
      if (cls === 'user') { openIdx = i; break }
    }
    if (openIdx < 0) return end                       // 没有真人轮起点（异常形态）⇒ 不钳制
    const seq = entries[openIdx]?.seq
    if (!Number.isFinite(seq)) return end
    const evs = allEvents(session)
    let ended = false
    for (let s = seq + 1; s < evs.length; s++) { if (evs[s]?.type === 'turn/end') { ended = true; break } }
    if (ended) return end                             // 该轮已结束 ⇒ 允许折叠它（轮末折的主路径）
    return Math.min(end, openIdx - 1)                 // 仍在飞 ⇒ 遮蔽终点钳到该轮起点之前
  } catch { return end }                              // 任何异常 ⇒ 不钳制（保守回退到旧行为）
}

export function collectDeadCalls(entries, session) {
  try {
    const calls = new Map()   // id -> 在 entries 中的下标
    const results = new Set()
    for (let i = 0; i < (entries?.length ?? 0); i++) {
      for (const b of blocksOf(entries[i]?.msg)) {
        if (b.type === 'tool-call') { const id = b.id ?? b.toolCallId; if (id && !calls.has(id)) calls.set(id, i) }
        else if (b.type === 'tool-result') { const id = b.toolCallId ?? b.callId ?? b.id; if (id) results.add(id) }
      }
    }
    const dead = new Set()
    if (calls.size === 0) return dead
    const evs = allEvents(session)
    for (const [id, i] of calls) {
      if (results.has(id)) continue
      const seq = entries[i]?.seq
      if (!Number.isFinite(seq)) continue
      for (let s = seq + 1; s < evs.length; s++) {
        if (evs[s]?.type === 'turn/end') { dead.add(id); break }
      }
    }
    return dead
  } catch { return new Set() }
}
// opts.deadCalls：已确定不会有结果的 call id 集合（见 collectDeadCalls）—— 它们不算"未闭合"。
export function closedPrefixEnd(msgs, opts = {}) {
  const dead = opts?.deadCalls instanceof Set ? opts.deadCalls : null
  const isDead = (id) => !!(dead && dead.has(id))
  const callIdx = new Map()   // id -> 首个 call 下标
  const resultIdx = new Map() // id -> 首个 result 下标
  let lastClosed = -1
  for (let i = 0; i < msgs.length; i++) {
    for (const b of blocksOf(msgs[i])) {
      if (b.type === 'tool-call') {
        const id = b.id ?? b.toolCallId ?? ''
        if (id && !callIdx.has(id)) callIdx.set(id, i)
      } else if (b.type === 'tool-result') {
        const id = b.toolCallId ?? b.callId ?? ''
        if (id) {
          if (!resultIdx.has(id)) resultIdx.set(id, i)
          if (callIdx.has(id)) lastClosed = Math.max(lastClosed, i)
        }
      }
    }
  }
  if (msgs.length === 0) return -1
  // 悬空但已定死的 call 视同闭合；仍在飞的不算（保守）
  const allClosed = [...callIdx.keys()].every((id) => resultIdx.has(id) || isDead(id))
  let end = allClosed ? msgs.length - 1 : lastClosed
  if (end < 0) return -1
  // 配对安全钳制（迭代至稳定）
  for (let guard = 0; guard < msgs.length + 2; guard++) {
    let bad = -1
    for (const [id, ci] of callIdx) {
      if (isDead(id) && !resultIdx.has(id)) continue // 已定死的悬空 call：允许被跨越
      const ri = resultIdx.has(id) ? resultIdx.get(id) : Number.POSITIVE_INFINITY
      if (ci <= end && !(ri <= end)) bad = Math.max(bad, ci) // call 在内、result 在外/缺失
    }
    for (const [id, ri] of resultIdx) {
      const ci = callIdx.has(id) ? callIdx.get(id) : -1
      if (ri <= end && !(ci >= 0 && ci <= end)) bad = Math.max(bad, ri) // result 在内、call 在外/缺失
    }
    if (bad < 0) break
    end = bad - 1
    if (end < 0) return -1
  }
  return end
}

// 【#4 修复 2026-09-10，取自 RCS-0.1.0 返回包】跨界配对守卫：返回"被折叠边界切分"的配对 id（空 = 安全）。
// 场景：遮蔽集（将被 replace 掉的 [start..end]）与尾部（保留在 surface）之间若存在
//   "call 在遮蔽集、result 留在尾部"或反之 → surface 出现孤儿 tool 消息 → INVALID_REQUEST
//   （本机 2026-09-08 会话 7a5301d7 并行 subagent 场景实测崩溃，与 §13 分类改动同源风险区；
//    ki 前截断 / 注入节点剔除 / 边界计算都可能造成）。
// 用法：折叠提交前调用；非空则延后本次折叠（defer），绝不提交切分配对。
export function pairSplitIds(insideMsgs, outsideMsgs) {
  const collect = (msgs) => {
    const calls = new Set()
    const results = new Set()
    for (const m of msgs) {
      for (const b of blocksOf(m)) {
        if (b.type === 'tool-call') {
          const id = b.id ?? b.toolCallId ?? ''
          if (id) calls.add(id)
        } else if (b.type === 'tool-result') {
          const id = b.toolCallId ?? b.callId ?? ''
          if (id) results.add(id)
        }
      }
    }
    return { calls, results }
  }
  const a = collect(insideMsgs)
  const b = collect(outsideMsgs)
  const bad = []
  for (const id of a.calls) if (b.results.has(id) && !a.results.has(id)) bad.push(id) // call 在内、result 在外
  for (const id of a.results) if (b.calls.has(id) && !a.calls.has(id)) bad.push(id)   // result 在内、call 在外
  return bad
}

// 转录簿记：text 块 / tool-call↔tool-result 配对，产出五类行（主设计 §2 v1 定稿）。
// 防自转录/防污染：真实用户输入 = 非 plugin 且非 DSH 自动注入快照。
// DSH 以 user 角色注入的 runtime/policy 快照（Current runtime context / Current DSH file policy /
// sandbox:policy …）常不带 plugin source，若被记成 [U] 会污染转录 → 主 AI 复述时出现"伪历史"。
// 跳过：plugin source / [ROUND] 开头（自身折叠消息重放兜底）/ runtime 与 file-policy 快照 / sandbox: 前缀。
// 【#2 修复（取自 RCS-0.1.0 返回包）】INJECTED_USER_PREFIXES 已提为共享单源（condense/chunk.mjs），
//   由本文件与 LOGcompiler 共同导入 —— 旧实现两处各写一套前缀，source 缺失时轮号会分叉。
// 注入型 user 节点：DSH runtime/policy 快照（dsh-system-prompt 每 step 追加）。
// v1.6 归因定稿（2026-09-06，skiphead/splitfold 行为实验；取代 v1.5"replace 触发、不可修"错误结论）：
//   触发源 = 折叠把 runtime context 节点遮蔽掉 → surface 缺 policy 快照 → DSH 补发（~492B/轮）。
//   证据：fold2 遮蔽含 runtime → 折叠后 runtime 消失 1 步 → 下一步前重注入；
//         skiphead 遮蔽段避开注入节点 → 折叠后 8 step runtimeCount 恒 1、supersedes 零新增、任务完成；
//         splitfold 同一步两次 surfaceOp replace 均 ok:true（注入节点穿插时可分段）。
//   对策（v1.6 keepInject）：遮蔽区间永不包含 DSH 注入节点 → 快照始终在场 → 零补发。
// isDshInjected（v1.6）：DSH 注入判定精确化——**自身转录消息（plugin 标识='CONTEXTinjector'）不算注入**，
//   必须可遮蔽（新转录以旧文本为前缀，遮蔽换新安全）；其余 plugin 族与 runtime/policy 前缀 user 才算注入。
//   v1.10.27：plugin 族判定走 pluginIdOf（双形态兼容 v4 的 kind:'plugin:X'）。
function isOwnTranscript(m) {
  return pluginIdOf(m?.source) === 'CONTEXTinjector'
}
// 【v1.10.74】宿主原生压缩写的检查点：kind='compact-checkpoint' 且**没有** plugin 标识。
//   它是 DSH 对压缩前历史的唯一权威总结，折叠必须把它当边界（见 foldBody 的长注释）：
//   吞掉它 = 把 summarize 掉的正文再丢一次，而且转录侧分型为 opaque、不会产行。
function isHostCheckpointMsg(m) {
  return m?.source?.kind === 'compact-checkpoint' && pluginIdOf(m.source) === null
}
// ── v1.10.75 · 封存卷索引（纯读；写侧在 apply 里，因为要改会话状态）────────────────
//   sid 归一与 raw/fold-index 同款（去掉 session- 前缀 + 只留 [A-Za-z0-9._-]）。
function sealedIndexPath(sid) {
  return join(SEALED_DIR, sanitizeSid(String(sid ?? '').replace(/^session-?/i, '')) + '.json')
}
function sealedVolumePath(sid, v) {
  return join(SEALED_DIR, sanitizeSid(String(sid ?? '').replace(/^session-?/i, '')), 'v' + v + '.json')
}
// 读不到 / 解析失败一律当"没有封存"（绝不因为索引坏了改变折叠语义）。
export function readSealIndex(sid) {
  try {
    const f = sealedIndexPath(sid)
    if (!existsSync(f)) return null
    const j = JSON.parse(readFileSync(f, 'utf8'))
    return (j && typeof j === 'object') ? j : null
  } catch { return null }
}
// 写索引：失败返回 false（调用方据此决定"不清基线"，宁可重复注入一次也不静默丢历史）。
function writeSealIndex(sid, idx) {
  try {
    mkdirSync(SEALED_DIR, { recursive: true })
    writeFileSync(sealedIndexPath(sid), JSON.stringify(idx, null, 2) + '\n', 'utf8')
    return true
  } catch (err) {
    console.error('[contextinjector] seal-index write failed:', err?.message ?? err)
    return false
  }
}
// 原生摘要的覆盖边界。返回 `{ seq, source }`：
//   source='summary'    ⇒ seq = `compaction/summary.shadowedSeqs` 的最大 seq（或 shadowedRange.end）。
//     这是**单调**边界：边界之后的节点 seq 都更大，可以直接拿它做 `seq > boundary` 的过滤。
//   source='checkpoint' ⇒ seq = surface 上最后一条宿主检查点的 seq。它只是**位置**边界
//     （检查点的事件 seq 在日志尾部，而它后面留在表面的节点 seq 更小）⇒ 调用方不得用它做 seq 过滤，
//     只能按位置切。
//   source='none'       ⇒ seq=-1（保守：不据它封存）。
export function nativeBoundaryOf(session, compactionId = null) {
  let best = -1
  try {
    for (const e of allEvents(session) ?? []) {
      if (!e || e.type !== 'compaction/summary') continue
      const d = e.data ?? {}
      if (compactionId && d.compactionId && d.compactionId !== compactionId) continue
      const seqs = Array.isArray(d.shadowedSeqs) ? d.shadowedSeqs.map(Number).filter((n) => Number.isFinite(n)) : []
      const cand = Math.max(seqs.length ? Math.max(...seqs) : -1, Number.isFinite(d?.shadowedRange?.end) ? Number(d.shadowedRange.end) : -1)
      if (cand > best) best = cand
    }
  } catch { /* 观测面 */ }
  if (best >= 0) return { seq: best, source: 'summary' }
  try {
    const nodes = [...(session?.surface?.nodes ?? [])]
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (isHostCheckpointMsg(session.deriveEventMessage(evAt(session, nodes[i])))) return { seq: Number(nodes[i]), source: 'checkpoint' }
    }
  } catch { /* 观测面 */ }
  return { seq: -1, source: 'none' }
}
// 转录文本里的轮号区间（封存卷元数据用；无 [ROUND] ⇒ [null, null]）。
export function roundRangeOf(text) {
  const ns = [...String(text ?? '').matchAll(/^\[ROUND\]\s*(\d+)/gm)].map((m) => Number(m[1])).filter((n) => Number.isFinite(n))
  return ns.length ? [Math.min(...ns), Math.max(...ns)] : [null, null]
}
// 【取自 RCS-0.1.0】DSH 以非 plugin 形式注入的节点 kind 白名单（实测 skill 目录节点：
//   kind==='skill-catalog'、文本以 <system-reminder> 开头）——不判为注入的话它会被折进遮蔽区，
//   DSH 随即补发一份目录 ⇒ 遮蔽边界更保守地"视为注入、留在表面"。
const DSH_INJECTED_KINDS = new Set(['skill-catalog', 'runtime-context'])
// 【DSH 0.2.2-rc.2 兼容】runtime-context 快照从裸文本改成
//   <system-reminder>The following information describes your current session: ...</system-reminder>，
//   旧前缀（'Current runtime context'）整类失配 ⇒ 尾部快照不再被判为注入 ⇒ 被遮蔽 ⇒ DSH 逐轮补发。
//   两道保险：①按 source.kind 判定（与文本形态无关）；②前缀匹配前剥掉 reminder 包裹。
function stripReminderWrapper(text) {
  const m = /^<system-reminder>\s*([\s\S]*?)\s*<\/system-reminder>$/u.exec(text)
  return m ? m[1] : text
}
function isDshInjected(m) {
  if (!m || m.role !== 'user') return false
  // 【extreason 接入（取自 RCS-0.1.0）】外置推理简报节点（plugin 标识==='EXTREASON'）**不算 DSH 注入**：
  //   它是易失量（每轮由插件重发），必须可被折叠吞掉；否则会被 keepInject 钉在 surface 上、逐轮累积。
  const pid = pluginIdOf(m.source)
  if (pid === 'EXTREASON') return false
  if (pid !== null) return !isOwnTranscript(m)
  if (DSH_INJECTED_KINDS.has(m.source?.kind)) return true
  const text = stripReminderWrapper(blocksOf(m)
    .filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
    .replace(/[\r\n]+/g, ' ').trim())
  return INJECTED_USER_PREFIXES.some((p) => text.startsWith(p))
}
// v1.5 兼容语义：任何 plugin user（含自身转录消息）都视为注入 —— 用于 keepInject=false 的末端剔除（保持旧行为）。
// ⚠ 注意：此处**必须保持旧版语义**，勿把 subagent/system 按 §13 算作注入。
//   它决定折叠遮蔽边界（keepInject=false 时 `while end` 往回跳注入）。把 subagent（kind 非 plugin）
//   判为注入会改变遮蔽区间 → 在并行 subagent 的 tool-result 与其 assistant(tool_calls) 之间切出
//   孤儿 tool 消息 → INVALID_REQUEST（A/B 真机实测：§13 改此处即崩溃，回退即恢复）。
//   subagent 转录不进 [U] 已由 transcribeIncremental 的 §13 分型单独处理，与本函数无关。
function isInjectedUser(m) {
  if (!m || m.role !== 'user') return false
  // 【extreason 接入（取自 RCS-0.1.0）】同上：简报节点在 keepInject 关闭的旧语义下也必须可折叠
  const pid = pluginIdOf(m.source)
  if (pid === 'EXTREASON') return false
  if (pid !== null) return true
  if (DSH_INJECTED_KINDS.has(m.source?.kind)) return true
  const text = stripReminderWrapper(blocksOf(m)
    .filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
    .replace(/[\r\n]+/g, ' ').trim())
  return INJECTED_USER_PREFIXES.some((p) => text.startsWith(p))
}
// v1.10 重启续传：DSH 装载会话不重放历史事件，重启后 foldText/foldSeq/foldRound 归零，
// 但自身折叠转录节点已持久化在 surface。首次（本进程）接触该会话且要折叠时，
// 找到最后一个自身折叠转录节点，回填 foldText/foldSeq/foldRound → 后续折叠仍是"旧转录+增量"单调拼接，
// 不丢旧轮注入历史（否则会用"仅尾部"的转录 replace 掉整段旧折叠）。
// 【v1.10.13 多段转录（control.segments，默认关闭）·读取侧】
//   v1.10 旧实现只取**最后一个**自身转录节点 ⇒ surface 上存在多段时（standalone 的旧段、
//   多段契约的 head 段/历史段）前面的段在重启后静默消失，后续折叠也就丢了历史。
//   现改为：**按 seq 升序拼接全部自身转录节点** —— 单段会话结果与旧版逐字相同（只有一个文本），
//   多段会话才体现差异。seq 取**最后一段**的起点（后续增量判据 `seq > foldSeq` 依赖它）。
// 纯函数（可单测）：items = surface 顺序的 { seq, text }。
export function mergeOwnSegments(items) {
  const segs = (items ?? []).filter((it) => it && typeof it.text === 'string' && it.text !== '')
  if (segs.length === 0) return { text: '', seq: -1, round: 0, segCount: 0, segs: [] }
  let mx = 0
  for (const it of segs) for (const m of it.text.matchAll(/^\[ROUND\]\s*(\d+)/gm)) { const n = Number(m[1]); if (n > mx) mx = n }
  return {
    text: segs.map((it) => it.text).join('\n'),
    seq: segs[segs.length - 1].seq,
    round: mx,
    segCount: segs.length,
    segs: segs.map((it) => parseSegHeader(it.text, it.seq)),
  }
}
// 段文本装配（多段转录的写入侧，纯函数）：**只有行，没有任何机器可读头**。
//   【v1.10.16 修正（用户实测报障 2026-09-11）】0.1.9–0.1.11 曾在首行插一行
//   `# SC-SEG <segIndex> <baseCumLines> <prevSegSeq>`，当时按"每段约 40B"当作可接受代价。
//   用户实际看到它出现在**注入的上下文里**（会话转录首行 `# SC-SEG 4 16 5383`）⇒ 机器元数据
//   不该进模型上下文：那既是噪声、又会让模型对"这是什么格式"产生无谓猜测。
//   现在段信息**只**落两处（都不进上下文）：
//     · `last-fold.segments[]`（本次折叠各段的 segIndex/kind/seq/cumLines/bytes）
//     · `.ctxinjector/fold-index/<sid>.jsonl`（每次折叠的 cumLines 前后值与 seq 集合）
//   顺序不依赖文本自证：surface 节点列表本身是有序的（续传 seed 就按它拼接），
//   `verify-fold-integrity.mjs` 仍可用 last-fold.segments + fold-index 复核。
// 只算不提交 —— 调用方"先算全部、再依次 append"。
export function segmentText(rows) {
  return (rows ?? []).join('\n')
}
// 兼容读取：0.1.9–0.1.11 落过段头的会话，其文本里仍留着那一行（历史不改写）。
//   本函数仍可解析出来供审计；无段头（0.1.12 起的新契约）⇒ 三个字段记 null，绝不抛。
export function parseSegHeader(text, seq = -1) {
  const s = String(text ?? '')
  const m = /^# SC-SEG (\d+) (\d+) (-|\d+)\s*$/.exec(s.split('\n', 1)[0])
  return {
    seq,
    segIndex: m ? Number(m[1]) : null,
    baseCumLines: m ? Number(m[2]) : null,
    prevSegSeq: m && m[3] !== '-' ? Number(m[3]) : null,
    bytes: s.length,
  }
}
// v1.10.26 (RCS↔DSH 0.1.5 compat): DSH 0.1.5 refuses any replace range whose
// first node is the system prompt (surface node 0 must be rewritten only by a
// system/message over exactly that node). Keep system nodes on the surface so a
// fold range never starts at seq 0.
function isSystemNode(m) {
  return m?.role === 'system'
}
// v1.10.77：developer/message 也是宿主表面类型，但不在转录输出范围内。它与 system 一样不可被
// 单段 replace 跨过：跨过会静默删除指令。两者都作为折叠安全屏障。
function isNonTranscriptNode(m) {
  return m?.role === 'system' || m?.role === 'developer'
}
// v1.10.78：tool-registry 的 developer 节点只是 DSH 的工具增删记录（纯 tool-addition/
// tool-removal 块，没有自然语言指令）。宿主把它投影为当前 tools 声明；当前 route 下甚至
// 不发给 provider，支持 mid-conversation 的 route 在缺 update 时也有完整当前工具回退。
// 因而允许这类节点被折叠跨度完整覆盖（仍在 shadowedSeqs/sourceEventSeqs 中，绝不挖洞）；
// 带任何文本块或其他 source 的 developer/message 仍按非转录指令保护。
function isToolRegistryUpdate(m) {
  if (m?.role !== 'developer' || m?.source?.kind !== 'tool-registry') return false
  const blocks = blocksOf(m)
  return blocks.length > 0 && blocks.every((b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return false
    const keys = Object.keys(b)
    return keys.length === 2 && keys.includes('type') && keys.includes('toolName')
      && (b.type === 'tool-addition' || b.type === 'tool-removal')
      && typeof b.toolName === 'string' && b.toolName.length > 0
  })
}
// v1.10.79：DSH 结构化 system-prompt delta（append 在 surface 中段，不是完整重置/退役）。
// 宿主 systemSections projection 收到任意 compaction/summary 后会 needsRebuild=true；
// 下一次 admission 会从 committed log 重建所有 effective sections，把最新指令以完整
// reset system prompt 重新放到 leading head。因此合法 delta 即使被本次 replace 覆盖，
// 也不会静默丢失指令；但 RCS 自己不转录 system 文本。只允许严格结构合法、内容归属完整
// 的 active-only delta（例如 e6e5bad9 seq7110 的 computer-use:dsh-cua 更新），其它 system、
// 完整 reset prompt、带未知字段或未归属 content 的节点继续作为屏障 fail-closed。
function isSystemPromptDelta(m) {
  if (m?.role !== 'system' || m?.source?.kind !== 'system-prompt') return false
  const src = m.source
  if (src.reset !== undefined || src.complete !== undefined) return false
  if (!Array.isArray(src.sections) || src.sections.length === 0) return false
  const blocks = Array.isArray(m.content) ? m.content : []
  if (blocks.length === 0) return false
  for (const b of blocks) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return false
    const keys = Object.keys(b)
    if (keys.length !== 2 || !keys.includes('type') || !keys.includes('text')) return false
    if (b.type !== 'text' || typeof b.text !== 'string') return false
  }
  const referenced = new Set()
  for (const s of src.sections) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false
    for (const k of Object.keys(s)) if (!['name', 'order', 'state', 'contentIndex', 'noticeIndex'].includes(k)) return false
    if (s.state !== 'active') return false
    if (typeof s.name !== 'string' || !s.name.trim()) return false
    if (!Number.isInteger(s.order)) return false
    if (!Number.isInteger(s.contentIndex) || s.contentIndex < 0 || s.contentIndex >= blocks.length) return false
    if (referenced.has(s.contentIndex)) return false
    referenced.add(s.contentIndex)
    if (s.noticeIndex !== undefined) {
      if (!Array.isArray(s.noticeIndex)) return false
      for (const idx of s.noticeIndex) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= blocks.length || referenced.has(idx)) return false
        referenced.add(idx)
      }
    }
  }
  return referenced.size === blocks.length
}
// v1.10.81：DSH 在中段 system-prompt delta 被清除时，会 append 一个严格空的 system/message
// （sections:[]、content:[]、无 reset/complete）替换旧 delta（真机 2b68a121 seq2918）。
// 它没有任何指令正文；旧 delta 已在日志与本次 replace 之外，完整事件仍 append-only 保留。
// 允许这个无文本空节点随跨度覆盖（仍保留在 shadowedSeqs/sourceEventSeqs，不挖洞）；
// 仍有任何正文/未知字段/非空 sections 的 system-prompt 继续按 isSystemPromptDelta 严格校验。
function isEmptySystemPromptRetire(m) {
  if (m?.role !== 'system' || m?.source?.kind !== 'system-prompt') return false
  if (Object.keys(m).some((k) => !['role', 'content', 'source', 'id'].includes(k))) return false
  const src = m.source
  if (Object.keys(src).some((k) => k !== 'kind' && k !== 'sections')) return false
  if (!Array.isArray(src.sections) || src.sections.length !== 0) return false
  if (!Array.isArray(m.content) || m.content.length !== 0) return false
  if (m.id !== undefined && typeof m.id !== 'string') return false
  return true
}
// capable route + deferredLoading 的残余风险：若该 tool-registry 事件引用的 headerSeq
// 声明了任何 deferLoading 工具，删除 update 后宿主 fallback 不会激活这些 deferred 工具。
// 这种形状仍保持拒绝折叠（fail-closed）；当前生产 route 无 deferred、toolsDeferred=0。
function toolRegistryHeaderSafe(session, seq) {
  try {
    const ev = evAt(session, seq)
    const headerSeq = ev?.data?.headerSeq
    if (headerSeq === undefined) return true // removal-only 或合成夹具；宿主 v4 对 additions 强制 headerSeq
    const h = evAt(session, headerSeq)
    if (!h || h.type !== 'request/header' || !h.data?.header) return false
    const tools = h.data.header.tools
    if (!Array.isArray(tools)) return true
    return !tools.some((t) => t && t.deferLoading === true)
  } catch { return false }
}
// v1.10.26 (RCS↔DSH 0.1.5 compat): DSH 0.1.5 validates a replace surfaceOp as
// exactly {op,startSeq,endSeq}, while <=0.1.1 used {op,start,end}. Emit the new
// shape; the three-key exact-length check forbids sending both spellings.
function replaceOp(startSeq, endSeq) {
  return { op: 'replace', startSeq, endSeq }
}
// v1.10.26 (RCS↔DSH 0.1.5 compat): DSH 0.1.5 dropped the public `session.events`
// array and exposes `eventAt(seq)` instead. Keep both paths so one file runs on
// 0.1.1-rc.2 and 0.1.5-rc.2 alike.
function evAt(session, seq) {
  if (typeof session?.eventAt === 'function') return session.eventAt(seq)
  return session?.events?.[seq]
}
// v1.10.27 (DSH rc.3+/0.1.7 compat): the public `session.events` array is gone there;
// enumerate via ownEvents() when present. `?? []` alone was a silent-degrade trap —
// empty event lists read as "no dead calls / no transcript" without any error.
function allEvents(session) {
  if (typeof session?.ownEvents === 'function') return session.ownEvents()
  const snap = session?.snapshotEvents
  if (typeof snap === 'function') { try { return snap.call(session) } catch { return [] } }
  return session?.events ?? []
}
// 【v1.10.28 · 漂移 #11】0.1.7 把工具调用从"助手消息内的 tool-call 内容块"改成**独立 tool/call 事件**
//   （载荷 data:{callId,name,arguments}，arguments 为 JSON 字符串）。派生的 tool-result 块仍在，但
//   transcribeIncremental 的 `pending` 再无登记 ⇒ 每条 [T] 落进兜底 `{op:'?',path:'-'}` ⇒ 118/118 全成
//   `?|?|-|OK`，工具名与目标**整列丢失**（转录仍可回放，但"每条断言可指回原文"的记录价值归零）。
//   修法：以事件层为权威源建 callId → {op,path,args} 索引，块级取不到时回查。老宿主块里有 name，
//   回查分支不会命中 ⇒ 同一份代码双宿主通吃（与 source.kind 的 pluginIdOf 同思路）。
function callIndexFromEvents(session) {
  const map = new Map()
  try {
    for (const e of allEvents(session) ?? []) {
      const ty = e?.type
      if (ty !== 'tool/call' && ty !== 'tool-call' && ty !== 'toolCall') continue
      const d = e?.data ?? e
      const id = d?.callId ?? d?.toolCallId ?? d?.id
      if (id == null || id === '') continue
      map.set(String(id), {
        op: d?.name ?? d?.toolName ?? '?',
        path: pathOf(d?.arguments),
        args: argsOf(d?.arguments),
      })
    }
  } catch { /* best-effort：索引失败退回旧行为 */ }
  return map
}
// 累计原料字节：从折叠账本（只追加）求和，用于面板/检查点的“累计压缩比”。
// 账本里的 raw 是每次真正被转写的新原料字节（排除自身旧转录节点）；同一 foldSeq 只算一次。
function seedCumulativeRaw(sid) {
  try {
    const bare = String(sid ?? '').replace(/^session-?/i, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
    const fp = join(FOLD_INDEX_DIR, bare + '.jsonl')
    if (!existsSync(fp)) return 0
    const seen = new Set()
    let sum = 0
    for (const line of readFileSync(fp, 'utf8').split('\n')) {
      if (!line.trim()) continue
      let r = null
      try { r = JSON.parse(line) } catch { continue }
      const n = Number(r?.raw)
      if (!Number.isFinite(n) || n < 0) continue
      if (r?.foldSeq !== undefined) {
        if (seen.has(r.foldSeq)) continue
        seen.add(r.foldSeq)
      }
      sum += n
    }
    return sum
  } catch { return 0 }
}
function seedFoldState(session, surface, st, sid, segmentsMode = false) {
  try {
    const nodes = [...(surface?.nodes ?? [])]
    const entries = nodes.map((seq) => ({ seq, msg: session.deriveEventMessage(evAt(session, seq)) }))
    // 【v1.10.75】封存卷绝不复活：重启后 surface 上仍可能有已封存的旧卷（原生压缩的保留窗口
    //   正好落在旧卷之后 ⇒ 旧卷没被总结掉、只是没被压进 summary）。判据两条：
    //     ① 位置：seq ≤ resumeAfterSeq（在原生摘要覆盖范围之内）；
    //     ② 内容：文本 hash 逐字等于某个封存卷（边界之后仍留在表面的旧卷）。
    //   跳过 ≠ 丢弃：原文在 sealed/ 里，轮次由 baseRound 继承。
    const idx = readSealIndex(sid)
    const floorSeq = Number.isFinite(idx?.resumeAfterSeq) ? Number(idx.resumeAfterSeq) : -1
    const sealedHashes = new Set((Array.isArray(idx?.volumes) ? idx.volumes : []).map((v) => v?.sha256).filter(Boolean))
    const baseRound = Number(idx?.baseRound) || 0
    const own = []
    const sealedSeqs = []
    let lastCompactionId = null
    for (const e of entries) {
      if (!e.msg || !isOwnTranscript(e.msg)) continue
      const text = blocksOf(e.msg).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
      if (!text) continue
      if ((floorSeq >= 0 && e.seq <= floorSeq) || sealedHashes.has(hash256(stripSnapshotRows(text)))) {
        sealedSeqs.push(e.seq)
        continue
      }
      own.push({ seq: e.seq, text })
      if (typeof e.msg.source?.compactionId === 'string' && e.msg.source.compactionId) lastCompactionId = e.msg.source.compactionId
    }
    if (own.length === 0) {
      // 表面上只剩封存卷（或什么都没有）：仍然把"轮次继承 + 起点边界"恢复出来，
      // 新卷从边界之后缀增，绝不把封存内容重新灌回上下文。
      if (baseRound > 0 || floorSeq >= 0 || sealedSeqs.length > 0) {
        st.foldText = ''
        st.foldSeq = floorSeq
        st.lastSegSeq = floorSeq
        st.segCount = 0
        st.cumRawBytes = 0
        st.compactionId = null // 新卷 → 新的 UI 检查点行
        st.foldRound = Math.max(Number(st.foldRound) || 0, baseRound)
        st.resumeAfterSeq = floorSeq
        st.freshVolume = true
        st.seeded = true
        console.log(`[contextinjector] resume-seed: 自身转录节点全属已封存卷（seq=${sealedSeqs.join(',') || 'none'}）⇒ 新卷从 seq=${floorSeq} 之后缀增，轮次继承 ${st.foldRound}`)
        return true
      }
      return false
    }
    const merged = mergeOwnSegments(own) // v1.10.13：拼接全部段（旧版只取最后一个 ⇒ 多段会丢前面的段）
    // v1.10.77：segments=true→false 迁移后的遗留重复节点。旧段 + 含全文的新 checkpoint 会让拼接变成
    //   「旧文本 + 全文」。只有拿到**包含证明**才允许只取最后节点：last-fold.full 必须等于最后节点，
    //   且①最后节点文本以其前面所有段拼接为前缀（非受控改写的自然累积），或②last-fold 的
    //   transcriptBudget.priorTextHash 恰等于前面所有段拼接的 hash（受控改写也成立于同一基线）。
    //   合法多段/standalone 节点彼此是增量、没有包含关系，不得使用此捷径；无法证明时保留全量拼接。
    let seedText = merged.text
    let seedSegCount = merged.segCount
    let seedSegs = merged.segs
    let seedSource = 'merge'
    try {
      const lfPath = join(LAST_FOLD_PER, sanitizeSid(String(sid).replace(/^session-?/i, '')) + '.json')
      const lf = JSON.parse(readFileSync(lfPath, 'utf8'))
      const lfFull = typeof lf?.full === 'string' ? stripSnapshotRows(lf.full) : ''
      const lastOwn = own.at(-1)
      const lastStripped = lastOwn ? stripSnapshotRows(lastOwn.text) : ''
      const earlier = own.length > 1 ? mergeOwnSegments(own.slice(0, -1)).text : ''
      const earlierStripped = stripSnapshotRows(earlier)
      const earlierHash = hash256(earlierStripped).slice(0, 16)
      const priorHash = typeof lf?.transcriptBudget?.priorTextHash === 'string' ? lf.transcriptBudget.priorTextHash : ''
      const prefixProof = !!earlierStripped && (lastStripped === earlierStripped || lastStripped.startsWith(earlierStripped + '\n') || lastStripped.startsWith(earlierStripped))
      const hashProof = !!priorHash && priorHash === earlierHash
      if (own.length > 1 && lfFull && lfFull === lastStripped && (prefixProof || hashProof)) {
        seedText = lfFull
        seedSegCount = lfFull === merged.text ? merged.segCount : (Number(lf?.segCount) || 1)
        seedSegs = lfFull === merged.text ? merged.segs : []
        seedSource = hashProof && !prefixProof ? 'last-fold-proof:priorHash' : 'last-fold-proof:prefix'
      }
    } catch { /* 无 last-fold：退回结构判断 */ }
    // 无 last-fold 证明时绝不猜“最后节点含全文”：旧多段节点是增量段，只取最后一段会静默丢掉前面的历史。
    // 无法证明时保留全量拼接；重复宁可留给后续人工/原生压缩处理，也不能删内容。
    st.foldText = stripSnapshotRows(seedText)
    st.foldTextHash = hash256(st.foldText)
    st.legacyDedupe = own.length > 1 && seedText !== merged.text // 仅一次迁移清理授权；成功单段提交后清除
    // v1.10.91 (DSH 0.4.x): the alpha tail-preserve fold leaves the newest assistant
    // reply on the surface AFTER our checkpoint node, while its seq is older than the
    // checkpoint seq. Seeding foldSeq with the checkpoint seq would make that reply
    // look like an uncovered message before the baseline -> fresh-baseline-uncovered.
    // Keep the incremental floor just below any ordinary surface nodes that follow the
    // last own checkpoint, so the next fold transcribes them exactly once.
    let seedFoldSeq = merged.seq
    if (!segmentsMode) {
      let lastOwnIdx = -1
      for (let i = 0; i < entries.length; i++) if (entries[i].msg && isOwnTranscript(entries[i].msg)) lastOwnIdx = i
      if (lastOwnIdx >= 0 && lastOwnIdx < entries.length - 1) {
        let minTail = Infinity
        for (let i = lastOwnIdx + 1; i < entries.length; i++) {
          const te = entries[i]
          if (!te.msg || isOwnTranscript(te.msg) || isDshInjected(te.msg)) continue
          if (Number.isFinite(te.seq) && te.seq < minTail) minTail = te.seq
        }
        if (Number.isFinite(minTail) && minTail <= seedFoldSeq) seedFoldSeq = minTail - 1
      }
    }
    st.foldSeq = seedFoldSeq
    st.foldRound = Math.max(merged.round, baseRound) // 封存卷的轮次只作为下限：绝不倒退
    st.segCount = seedSegCount
    st.lastSegSeq = seedFoldSeq
    st.resumeAfterSeq = floorSeq
    st.freshVolume = sealedSeqs.length > 0
    if (lastCompactionId) st.compactionId = lastCompactionId // 复用同一个 UI 标记（不每轮新增一行）
    st.cumRawBytes = seedCumulativeRaw(sid)
    st.seeded = true
    if (seedSource !== 'merge') console.log(`[contextinjector] resume-seed dedupe=${seedSource} ownNodes=${own.length} mergedBytes=${merged.text.length} seedBytes=${st.foldText.length}`)
    console.log(`[contextinjector] resume-seed seq=${merged.seq} round=${st.foldRound} segments=${seedSegCount} foldBytes=${st.foldText.length} cumRaw=${st.cumRawBytes} sealedSkipped=${sealedSeqs.length} (process-restart resume)`)
    return true
  } catch (err) {
    console.error('[contextinjector] resume-seed failed:', err?.message ?? err)
    return false
  }
}
function argsOf(argsJson) {
  try { const a = JSON.parse(argsJson ?? '{}'); return (a && typeof a === 'object') ? a : {} } catch { return {} }
}
const TOOL_DOMAIN = {
  read: 'fs', read_image: 'fs', write: 'fs', edit: 'fs', str_replace: 'fs',
  glob: 'fs-search', grep: 'fs-search', pwsh: 'shell', bash: 'shell',
  create_goal: 'goal', get_goal: 'goal', update_goal: 'goal',
  job_list: 'jobs', job_output: 'jobs', job_kill: 'jobs',
  ask_user_question: 'ask-user', web_search: 'web', web_fetch: 'web',
  todo_write: 'todo', subagent: 'subagent',
}
function toolDomainOf(op) { return TOOL_DOMAIN[op] || op }
// 收集工具结果的可读正文（text 块 + tool-result 的 content）——结构化档用来算 head/tail/err 原文/指纹；
// 旧档不调用，仍不回流正文。
function toolResultText(m, resultBlock) {
  const parts = []
  for (const x of blocksOf(m)) if (x && x.type === 'text' && x.text) parts.push(x.text)
  if (resultBlock && typeof resultBlock.content === 'string' && resultBlock.content) parts.push(resultBlock.content)
  return parts.join('\n')
}
// 【漂移 #11】工具结果消息的双形态判定：
//   0.1.5 及更早：消息 content 内含 {type:'tool-result', toolCallId, isError} 块；
//   0.1.7 起：结果消息是 {role:'tool', toolCallId, isError, source:{kind:'tool',callId}, content:[{type:'text'}]}
//             —— **没有** tool-result 块。只认块级会让整类结果在转录里凭空消失。
// 【业务层判定 · v1.10.67】行尾 OK/ERR 只判**传输层**（工具进程有没有报错）。很多工具用
//   JSON 回执表达**业务失败**：{"ok":false,"error":"need-explicit-user-intent"}、write 冲突、
//   edit 未命中、web_fetch 拿不到正文……传输层全是成功 ⇒ 旧行写 `OK`，模型据此判定"成功了"
//   （真机：memory_correct 连续三轮回执 ok:false，[T] 行却三次 OK，我照着 OK 往下走）。
//   现在把回执里的业务失败提成 `FAIL(<错误码>)`：错误码只有十几个字节，与体积无关，永远显示。
const BIZ_FAIL_RE = /"ok"\s*:\s*false|\{\s*"error"\s*:|^error:/i
const BIZ_CODE_RE = /"error"\s*:\s*"([^"\n]{1,64})"/
// 【v1.10.72】"还没落盘/不在 raw 里"不是业务失败。转录行里把这类回执写成 FAIL(seq-not-in-raw)
//   等于告诉模型"工具坏了"，真机就是这样误判的：一条 probe 的正文里带该回执，[T] 行标 FAIL，
//   而同一个 seq 稍后展开实得 6662B（只是 raw append 还没 flush）。这类行只保留 raw=<seq>
//   指针，判定列写中性状态 PENDING，不与业务 FAIL 同权重。
const RETRYABLE_CODES = new Set(['seq-not-in-raw'])
function toolVerdictTag(isErr, text) {
  if (isErr) return 'ERR'
  const t = String(text ?? '')
  if (!t || !BIZ_FAIL_RE.test(t)) return 'OK'
  const m = t.match(BIZ_CODE_RE)
  const code = m ? m[1].replace(/[\s|]+/g, '-').slice(0, 40) : ''
  if (code && RETRYABLE_CODES.has(code)) return 'PENDING'
  return code ? `FAIL(${code})` : 'FAIL'
}
// 小结果的内联预览：首行、压掉连续空白、截断到 RAW_PREVIEW_CHARS，避免把换行带进转录。
function boundedPreview(text, cap = RAW_PREVIEW_CHARS) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  return s.length > cap ? s.slice(0, cap) + '…' : s
}
// 载荷必须留痕的工具：ask_user_question 的回执是**用户决定**（选项/自定义答复），
//   它体积很小、成功态（OK）也不该被"小结果不内联"的省 token 规则吃掉——真机回放里
//   正是这一行会退化成光秃秃的 `[T] ask_user_question | - | OK`，把用户选了什么抹掉。
//   这类工具永远挂指针，够小的时候再加一行预览。
const PAYLOAD_KEEP = new Set(['ask_user_question'])
function isToolResultMsg(m) {  if (!m) return false
  if (m.role === 'tool' || m?.source?.kind === 'tool') return true
  return blocksOf(m).some((b) => b?.type === 'tool-result')
}
function toolResultCallId(m, block) {
  return String(block?.toolCallId ?? block?.callId ?? m?.toolCallId ?? m?.callId ?? m?.source?.callId ?? '')
}
// 历史转录里可能残留旧版写入的 [S] 快照摘要行。快照每 step 重注入、内容只是 section 名，
// 进入折叠转录只会逐轮累积噪声；新写入已不再产生 [S]，读取/续传时再清一次旧残留。
export function stripSnapshotRows(text) {
  const s = String(text ?? '')
  if (!s.includes('[S] ')) return s
  return s.split('\n').filter((line) => !line.startsWith('[S] ')).join('\n')
}
function seqMapOf(entries) {  const map = new Map()
  for (const e of entries ?? []) {
    const n = Number(e?.seq)
    if (e?.msg && Number.isFinite(n)) map.set(e.msg, n)
  }
  return map
}
function transcribeIncremental(msgs, roundState, opts = {}) {
  const rows = []
  const pending = new Map() // callId -> {op, path, args}
  const structured = !!(opts && opts.structured)
  const calls = (opts && opts.calls) instanceof Map ? opts.calls : null // 漂移 #11：事件层索引
  const seqOf = (() => {
    const s = opts && opts.seqOf
    if (s instanceof Map) return (m) => s.get(m)
    if (typeof s === 'function') return s
    return (m) => m?.seq
  })()
  // 旧宿主把 tool-call 放在助手消息块里：记住 callId → 该消息 seq，
  // 供 write/edit/str_replace 行输出 call=<seq>（展开即得实际 patch 参数）。
  const callSeq = new Map()
  for (const m of msgs) {
    const n = Number(seqOf(m))
    if (!Number.isFinite(n)) continue
    for (const b of blocksOf(m)) {
      if (b?.type !== 'tool-call') continue
      const id = b.id ?? b.toolCallId ?? b.callId
      if (id != null && id !== '') callSeq.set(String(id), n)
    }
  }
  // 一行工具记录（块级与消息级两条路径共用，保证输出逐字同形）
  function emitToolRow(callId, isErr, m, block) {
    const rec = pending.get(String(callId)) ?? calls?.get(String(callId))
      ?? { op: block?.name ?? m?.toolName ?? '?', path: '-', args: {} }
    const rawSeq = Number(seqOf(m))
    const callSq = callSeq.get(String(callId))
    const text = toolResultText(m, block)
    const payloadBytes = text.length
    // v1.10.67 体积门槛：只有够大的结果才值得一次回取往返 ⇒ 只有它挂 raw=<seq>。
    //   小结果不挂指针（省 token、免掉无谓展开）；其中**非 OK** 的把有界预览内联在同一行，
    //   失败原因看得到，成功的小回执（ok:true / "No matches found"）正文没有信息量、不内联。
    const pointerMin = Number.isFinite(opts?.rawPtrMinBytes) ? opts.rawPtrMinBytes : RAW_PTR_MIN_BYTES
    const keepPayload = PAYLOAD_KEEP.has(String(rec.op))
    // When the byte budget is active, attach raw=<seq> to every tool result (even small
    // receipts below rawPtrMinBytes) so a later fold can safely degrade it without losing
    // provenance. The default non-budget behavior keeps the rawPtrMinBytes threshold.
    const hasPointer = Number.isFinite(rawSeq) && (payloadBytes >= pointerMin || keepPayload || opts?.budgetPointers === true)
    const extra = []
    if (hasPointer) extra.push('raw=' + rawSeq)
    if (Number.isFinite(callSq) && /^(?:write|edit|str_replace|str_replace_editor)$/.test(rec.op)) extra.push('call=' + callSq)
    const verdict = toolVerdictTag(isErr, text)
    if (structured) {
      const { t, vs } = foldToolResult({ action: rec.op, args: rec.args || {}, text, isError: verdict !== 'OK', fs: { readFileSync }, tool: toolDomainOf(rec.op) })
      for (const v of vs) rows.push(v)
      rows.push(t + extra.map((x) => '|' + x).join(''))
    } else {
      // 小结果把预览内联在**同一行**（不再新开 [V] 行）：转录里 [V] 的既有语义是 subagent 正文/
      //   错误补充（memory.mjs 会按该语义解析），工具预览混进去会被误配到相邻记录上。
      //   PENDING（未落盘/稍后再取）不算失败，也不内联：那一行只该留 raw=<seq>，别再复述回执。
      const failish = verdict === 'ERR' || verdict.startsWith('FAIL')
      const inline = payloadBytes > 0 && payloadBytes < pointerMin && (failish || keepPayload) ? boundedPreview(text) : ''
      rows.push(`[T] ${rec.op} | ${rec.path} | ${verdict}${inline ? ' | ' + inline : ''}${extra.map((x) => ' | ' + x).join('')}`)
    }
  }
  for (const m of msgs) {
    const role = m?.role
    const src = m?.source?.kind
    // 漂移 #11：0.1.7 形态的结果消息没有 tool-result 块 ⇒ 走消息级路径，并**跳过**块循环
    if ((role === 'tool' || src === 'tool') && !blocksOf(m).some((b) => b?.type === 'tool-result')) {
      emitToolRow(toolResultCallId(m), m?.isError === true, m, null)
      continue
    }
    for (const b of blocksOf(m)) {
      if (isReasoningBlock(b)) continue // §1.2 content-only：reasoning 块剥离（不转录）
      // 注：subagent relay/settled 正文实测以 text 块到达（deepseek-v4-flash），不受此影响；
      //     若未来某 provider 把 relay 正文放 reasoning 块，需在 relay 分支单独透传（见报告 §4-B）。
      if (b.type === 'text') {
        const txt = inline(b.text)
        if (!txt) continue
        if (role === 'user') {
          // §13：按 source 分型——ROUND 仅真人轮（kind==='user'）；subagent 回传/系统注入
          // 不再漏进 [U]。旧判 src==='plugin' + 文本前缀抓不到 subagent-report/settled（kind 非 plugin）。
          const cls = classifyMessageSource(m?.source)
          if (cls.cls === 'opaque' && !m?.source) {
            // source 缺失（异常）⇒ 回退旧文本前缀启发式
            if (INJECTED_USER_PREFIXES.some((p) => stripReminderWrapper(txt).startsWith(p))) continue
            roundState.n += 1
            rows.push(`[ROUND] ${roundState.n}`)
            rows.push(`[U] ${txt}`)
            continue
          }
          switch (cls.cls) {
            case 'user': // 仅真人输入递增 ROUND
              roundState.n += 1
              rows.push(`[ROUND] ${roundState.n}`)
              rows.push(`[U] ${txt}`)
              break
            case 'catalog': // skill 目录，不计 ROUND
              rows.push(`[C] ${txt}`)
              break
            case 'snapshot': // runtime 快照每 step 重注入，且宿主始终把最新一份留在表面
              // （keepInject 不遮蔽注入节点）⇒ 转录它们只会把同一行 section 名逐轮累积成噪声。
              // 不写 [S]：模型侧仍有最新的运行时快照，历史快照本来就是易失信息。
              break
            case 'notice': // job 通知 / 审批变更 / subagent 结束，不计 ROUND
              rows.push(`[N] ${cls.sub} | ${txt}`)
              break
            case 'relay': // subagent 报告：走 [T]/[V] 带锚点，内容保留但不计 ROUND
              rows.push(`[T] subagent | ${subagentIdOf(txt) ?? cls.agentId ?? '?'} | OK`)
              rows.push(`[V] ${txt}`)
              break
            case 'extreason': { // 【extreason 接入（取自 RCS-0.1.0）】外置推理简报：文本本身已是 `[R] …` 行
              //   —— 必须用 b.text 原始行，不能用 inline 后的 txt（inline 把换行压成空格、丢行结构）
              for (const line of String(b.text ?? '').split('\n')) {
                const s = line.trim()
                if (/^\[R\] /.test(s)) rows.push(s)
              }
              break
            }
            default:
              break // self（本插件折叠注入）/ opaque ⇒ 不转录
          }
        } else if (role === 'assistant') {
          rows.push(`[A] ${txt}`)
        }
        continue
      }
      if (b.type === 'tool-call') {
        const id = b.id ?? b.toolCallId ?? ''
        const ev = (id && calls && calls.get(String(id))) || null
        const op = b.name ?? b.toolName ?? ev?.op ?? '?'
        if (id) pending.set(String(id), { op, path: (b.arguments != null ? pathOf(b.arguments) : (ev?.path ?? '-')), args: (b.arguments != null ? argsOf(b.arguments) : (ev?.args ?? {})) })
        continue
      }
      if (b.type === 'tool-result') {
        // 块级形态（老宿主）：isError 优先取块，缺失时回落消息层
        emitToolRow(toolResultCallId(m, b), (b.isError !== undefined ? b.isError === true : m?.isError === true), m, b)
      }
    }
  }
  return rows
}

// ========== v1.10.1 keepInject 头部补录（修复"折叠转录缺第 1 轮"）==========
// 病根（2026-09-10 用户实测 session-2ae3f3f9「晚上吃什么→偏清淡→那就鲈鱼」）：DSH 的 runtime/policy
//   快照节点（user 角色 / source.plugin='@deepseek-ai/dsh-system-prompt'）实测**紧跟首条真人 user**
//   （该会话 seq8=user「晚上吃什么」/ seq9=runtime 快照 / seq10=EXTREASON 简报 / seq268=首条 [A]）。
//   keepInject ON 的遮蔽段从"最后一个注入节点之后"起算 ⇒ 注入**之前**的普通节点（＝首条 user）
//   永远进不了遮蔽集，于是也永远没被转录：last-fold.full 以孤儿行 `[R]…[A]…` 开头，
//   首个 `[ROUND]` 已是第二轮「偏清淡」，而面板 parseTranscript 丢弃 `[ROUND]` 之前的行
//   ⇒ 用户看到"第一轮（首条 user + 首条 AI 回复）整体消失"。
// 修法（最小正确）：把"注入节点之前、因而永远无法遮蔽"的那段节点**只转录、不遮蔽**，且只在
//   **本会话第一次折叠**（foldText === ''）时补录一次 ⇒ 转录恢复为完整记录（ROUND 1 = 首条 user），
//   而 keepInject 的保证分毫未动：注入节点既不进遮蔽区间、也不进 head（绝不遮蔽 ⇒ 零快照补发）。
// 代价（实测极小）：这段文本在请求里出现两次（原节点仍在表面 + 转录行）——本例 ≈ 一条 user 文本 +
//   一行 `[ROUND] 1` ≈ 30B；换来转录/面板的记录完整性。旧转录（foldText 非空，含重启 seedFoldState）
//   一律不补录：把 head 插到转录中段会破坏 monotonic 前缀纪律（既有历史会话保持现状，新会话起生效）。
// ⚠ 纯函数（可单测）：entries = surface 顺序的 {seq,msg}（msg 已过滤 null）、hasPriorTranscript =
//   foldText !== ''；roundState 会被**就地推进**（head 里的真人轮先占号，随后的增量行轮号连续）。
export function foldHeadTranscript(entries, hasPriorTranscript, roundState, opts = {}) {
  let lastInject = -1
  for (let i = 0; i < entries.length; i++) if (isDshInjected(entries[i].msg)) lastInject = i
  if (lastInject < 0) return { head: [], tail: entries, hadInject: false, rows: [] } // 无注入节点 ⇒ 与旧版逐字同行为
  const head = hasPriorTranscript ? [] : entries.slice(0, lastInject) // 已存在转录 ⇒ 不补录（幂等）
  const tail = entries.slice(lastInject + 1)
  const rows = head.length > 0 ? transcribeIncremental(head.map((e) => e.msg), roundState, { ...opts, seqOf: seqMapOf(head) }) : []
  return { head, tail, hadInject: true, rows }
}

// ================= condense 档（v1.5）：增量 [A] 前向浓缩 =================
// 只处理增量内"新 [A]"行的正文；[ROUND]/[U]/[T] 原样通过；结果只拼接到 foldText 之后，
// 旧 transcript 从不重新浓缩（monotonic 前缀由调用方保证）。
// 【v1.10.18 默认提示词重写（用户提"两个压缩器默认提示词不够好"）· A/B 实测见 docs/PROD-RCS-0.1.14-NOTES.txt】
//   旧版（v1.10.17 及以前）的病根：把要求写成"必须保留：结论、做出的决定、任务目标与完成状态、
//   关键数字/文件名/路径…"这样一份**清单** ⇒ 4B 级模型会为凑满清单而**编造**任务目标/完成状态/文件路径
//   （真机实证：`核心文件路径为：/memory/architecture/cerebral-memory-v1.2.yaml`，原文里根本没有）。
//   新版改成"**只删不改**"的约束式写法 + 点名禁止那几句模板，并在 A/B 上用真机数据验证（12 条真实 [A] 原文）：
//     · 旧提示词：编造状态 5/12 条、编造值 3/12 条，中位耗时 17.0s
//     · 新提示词：编造状态 **0/12**、编造值 2/12，中位压缩比 0.464（旧 0.437 ≈ 同级），中位耗时 **4.5s**
// 【v1.10.20 · 经济性 P1 提示词收紧（A/B 实测）】
//   上一版只写了"目标不超过原文的四分之一"这一条**相对**约束。问题：对"原文本身就是流水"的 [A]，
//   模型会把它理解成"只要比原文短就行"，于是贴着上限写 ⇒ 输出 token 高、压缩率差。
//   这一版只**追加一句绝对字数锚点**（"原文约 1000 字时输出控制在 150 字以内"），不动其余任何约束
//   （铁律一/二、取舍顺序、形式全部逐字保留 ⇒ 不引入新的编造风险）。
//   真机 A/B（同一组 3 条真实 [A]，均 1758 字，reasoningEffort=off）：
//     · maxTokens=768 ：压缩比 0.319 → **0.258**，输出 token 298 → **232**（-22%）
//     · maxTokens=1536：压缩比 0.336 → **0.273**，输出 token 311 → **250**（-20%）
//     · 对照组 terse（整段重写的另一版提示词）：0.311 / 0.303 ⇒ 并不优于原版，被弃用
//   两档预算下一致更优 ⇒ 收益来自提示词本身，而非预算。证据：tools/.probe/summary-e3.json。
const CONDENSE_SYS = '你是 AI 输出的有损压缩器。把给定的一条 AI 消息压成一段明显更短的文本，供长期携带上下文使用。\n\n铁律一（只删不改）：原文里没有的路径、文件名、版本号、数字、ID、hash、状态词一律不得出现；原文里的具体值必须逐字照抄，不得改写、缩写、翻译、补全或猜测；不确定就省略。\n铁律二（不许编结论/进度）：禁止写原文没有的"已完成/已交付/已通过/已验证/已修复/已上线"等说法；禁止写"任务目标：…""完成状态：…""关键文件路径：…"这类模板句，除非原文本身就有对应内容。\n\n取舍顺序：先保结论与决定、真实状态与卡点、未决问题与下一步，以及所有具体值（数字/路径/文件名/ID/链接）；这些比措辞重要——为了给它们腾地方，优先删掉修饰语、过程叙述、客套、重复与无关举例。原文若是过程流水，就只留"做了什么 + 结果 + 待办"，不要替它总结出原文没有的结论。\n\n形式：单段纯文本，要点之间用"；"连接；不加标题、编号、标签、前缀或解释；使用与原文相同的语言。\n长度：目标不超过原文的四分之一；原文本身已是简短结论时，基本原样保留。硬约束：无论原文多长，输出都必须明显短于原文——原文约 1000 字时输出控制在 150 字以内，更要紧的是**不要复述原文**，只留结论、状态、卡点、下一步与具体值。'
// double 档第二轮：载荷直抄（离线 p1c [A·K] 思想，收敛版）。本输入无 ⟦ 占位符，只收孤立名词性值；
// 含谓词的整句/步骤编号一律剔（p1c naive→v4 实测教训），输出行级去重。
// double 档第二轮：载荷直抄（离线 p1c [A·K] 思想，收敛版）。本输入无 ⟦ 占位符，只收孤立名词性值；
// 含谓词的整句/步骤编号一律剔（p1c naive→v4 实测教训），输出行级去重。
// 【v1.10.18 重写 · A/B 实测】旧版列了 4 条"禁止事项"，但没把"只许逐字摘抄、原文没有的绝不许出现、
//   找不到值就输出空"立成硬规则 ⇒ 真机实测 10 条原文里 **5 条出现非逐字行**（共 148 行，多为把
//   `_xchg\FROM-….md` 之类规范化/补全）。新版把这些立成铁律后：**非逐字行 0**、输出行 962→756
//   （召回 243→201，即"宁可漏抄不可改字"——正是本插件既定原则"错误载荷比丢失更糟"）。
const KEYS_SYS = '你是载荷值提取器：从给定原文里，把"未来可能被引用的具体值"逐字摘抄成清单，一行一个。\n\n只允许摘抄，不允许改写：每个值都必须与原文逐字节一致；不得翻译、缩写、补全、换算或猜测。原文里没有的值，绝不许出现在输出里；一个合格的值都找不到时，输出空（不要为凑输出而编）。\n\n合格的值：孤立的数值（结果 24、比率 0.31、端口 8787、行号 200）、短 ID 或 hash 片段（e7b40c73、DC364B19）、标记词（CLEANUP_OK）、文件名或目录名（summary.txt、branch1）、版本号（v1.10.17）、链接（http://…）。\n不合格：整句、从句、动宾短语、对话正文、段落残余、步骤标题或编号（Step 1、步骤2、操作：pwsh）、占位符（⟦ID0⟧ 及其碎片）。含谓词（是/请/提供/执行/需要/无法/完成/确认）的行一律不算值。\n\n输出：每行一个值，不加编号、项目符号、引号或任何解释；重复的值只留一次。'
// v1.10.80：single/double 明文压缩已移除。旧 runtime.json.defaultPrompts 仅作历史字段保留，
// 启动不再写它；旧内容不会触发任何调用。
// —— [A] 浓缩管道 guard（p1b 实证复用）：结构可识别载荷先占位、浓缩后再规则回填——弱模型从不接触真值，
//    无从抄错/截断/幻觉（e2e 实测 4B 把 branchID=e7b40c73 写成 e7b4073、幻觉 e7b40c77）。——
const G_SLOT_RE = /⟦([A-Z]+)(\d+)⟧/g
function guardText(text) {
  const slots = []
  const hit = (m, tag) => { slots.push(m); return `⟦${tag}${slots.length - 1}⟧` }
  let s = String(text)
  const p = (m) => hit(m, 'P'), id = (m) => hit(m, 'ID'), hx = (m) => hit(m, 'HX')
  s = s.replace(/[A-Za-z]:\\[^\s"'<>，。；⟦]+/g, p) // PATH 先抽：路径内 ID/hex 只进一个占位，防嵌套
  s = s.replace(/(?:session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, id)
  s = s.replace(/[0-9a-f]{6,}/gi, hx) // 8 位短 id / 长 hash 全占位（e7b40c73 在此被保护）
  return { text: s, slots }
}
function restoreText(text, slots) {
  const unfold = (s) => s.replace(G_SLOT_RE, (_, __, i) => slots[Number(i)] ?? '')
  let s = String(text)
  let out = unfold(s)
  while (out !== s) { s = out; out = unfold(s) } // 递归展开，防嵌套残留
  return out
}
const PREDICATE_RE = /是|请|提供|执行|需要|无法|完成|确认|正在|已经|应该|可以|让我/
const dedupeKeys = (raw) => {
  const seen = new Set(); const lines = []
  for (const rawLine of String(raw).split('\n')) {
    const ln = rawLine.trim().replace(/^[（(【\[][^）)】\]]{0,12}[）)】\]]\s*/, '') // 剥前缀标签
    if (!ln || ln.length > 80 || PREDICATE_RE.test(ln)) continue
    if (seen.has(ln)) continue
    seen.add(ln); lines.push(ln)
  }
  return lines.join('\n')
}
// ================= v1.8 浓缩模型通道：DSH 已注册模型（ctx.llm） =================
// 为什么：v1.5–v1.7 只走本地 Ollama，没有本地部署的机器上 single/double 档等同不可用。
// 现在调用 DSH 自身注册的 provider/model（官方 deepseek 或用户配置的任意 provider），零额外部署。
// 为什么软取：硬 inject:['llm'] 在服务缺失时让插件停在 PENDING 且**不报错**（手册 §4.4），
// 那会连无损折叠一起废掉。故一律软取；取不到就回退无损，纪律不变。
function llmOf(ctx) {
  try {
    const viaGet = ctx && typeof ctx.get === 'function' ? ctx.get('llm') : undefined
    return viaGet ?? ctx?.llm ?? null
  } catch { return null }
}
// 会话当前模型路由（与官方 dsh-session-title-llm 同源：request/header 快照）
function routeFromSession(session) {
  try {
    const h = typeof session?.requestHeader === 'function' ? session.requestHeader() : undefined
    const c = h?.config
    if (c && typeof c.provider === 'string' && typeof c.model === 'string' && c.provider && c.model) {
      return { provider: c.provider, model: c.model, via: 'session' }
    }
  } catch { /* best-effort */ }
  return null
}
// 兜底：注册表首个 provider 的首个模型（会话尚无 header 时，如首轮之前）
async function routeFromRegistry(llm) {
  try {
    const ps = llm.listProviders?.() ?? []
    for (const p of ps) {
      const id = typeof p === 'string' ? p : p?.id
      if (!id) continue
      const ms = await llm.listModels?.(id).catch(() => null) ?? []
      const first = ms?.[0]
      const mid = typeof first === 'string' ? first : first?.id
      return mid ? { provider: id, model: mid, via: 'registry' } : null
    }
  } catch { /* best-effort */ }
  return null
}
// 路由优先级：env > control.json > 会话当前模型 > 注册表首个
async function resolveCondenseRoute(ctx, session, ctrl, llmFixed) {
  const envP = process.env.DSH_CONTEXTINJECTOR_CONDENSE_PROVIDER
  const envM = process.env.DSH_CONTEXTINJECTOR_CONDENSE_MODEL
  if (envP && envM) return { provider: envP, model: envM, via: 'env' }
  const cp = ctrl?.condenseProvider
  const cm = ctrl?.condenseModel
  if (typeof cp === 'string' && typeof cm === 'string' && cp && cm) return { provider: cp, model: cm, via: 'control' }
  const llm = llmFixed ?? llmOf(ctx) // v1.10.19：优先用上层固化的句柄（作用域可能已经/即将被回收）
  if (!llm) return null
  return routeFromSession(session) ?? await routeFromRegistry(llm)
}
// user message 构造：优先 dsh-llm 的规范构造器（动态 import；解析失败则退回等价手写值）
let _msgCtor = null
let _msgTried = false
async function userMessage(text) {
  if (!_msgTried) {
    _msgTried = true
    try { _msgCtor = (await import('@deepseek-ai/dsh-llm')).createUserMessage ?? null } catch { _msgCtor = null }
  }
  const content = [{ type: 'text', text }]
  const source = { kind: 'plugin:CONTEXTinjector' }
  if (_msgCtor) {
    try { return _msgCtor({ content, source }) } catch { /* 退回手写值 */ }
  }
  return { id: 'msg-' + randomUUID(), role: 'user', content, source }
}
// 一次流式旁路调用；非 stop 结束（错误/中止/截断）一律视为失败 → 调用方回退无损。
// v1.9：可选 sink(reason) 收集失败原因（llm 缺失/路由缺失/流错误/非 stop finish），
//   供折叠把真实错误上浮到 lastFold.condenseErr → WebUI 面板展示（此前错误只隐没在 aFallback 计数里）。
// 【v1.10.59 · 档位回退】reasoningEffort 是优化,不是前提。实测 opencode-go/deepseek-v4.1-flash
//   根本没有 off 档,宿主直接 finish=error UNSUPPORTED_REASONING_EFFORT ⇒ 整条 [A] 判失败、
//   无损回退,压缩收益归零。这里在被拒时**不传该字段再试一次**,让正文以模型默认(思考)模式参与。
//   失败载荷若与档位无关(额度、网络、空输出)则不重试,语义与旧版逐字一致。
const EFFORT_REJECTED_RE = /UNSUPPORTED_REASONING_EFFORT|reasoning\s*effort/i

// 辅助调用必须带会话身份：宿主自己的压缩/标题调用都传 sessionId
//   （dsh-compaction-basic/lib/index.js:319 `sessionId: agent.session.id, purpose:"compaction"`；
//    dsh-session-title-llm/lib/index.js:195 同形），适配器用它生成 provider 要求的会话头
//   （@ebony-vinyl/dsh-our-free-model/src/adapter.js:389/396：缺失时回落 'global' 且只警告一次）。
//   本插件此前只传 purpose:'compaction' ⇒ opencode-go 上游直接 400 MissingSessionID ——
//   推理档位回退之后撞上的就是这一层。
function auxSessionId(sid) {
  const t = String(sid ?? '').trim()
  if (!t) return undefined
  return t.startsWith('session-') ? t : 'session-' + t
}

async function llmText(ctx, route, system, user, maxTokens, sink, llmFixed, opts) {
  const eff = opts && opts.effort !== undefined ? String(opts.effort).trim().toLowerCase() : LOSSY_EFFORT
  const meta = (opts && opts.meta) || null
  const io = (opts && opts.io) || null
  // 档位探测的失败**不进 errs**：off 被拒 → 去掉档位重试成功，是一次成功的调用，不是错误。
  // 真机：多段折叠每段都先撞一次 UNSUPPORTED，面板于是长期挂着"压缩调用错误"而折叠其实成了。
  // 过程仍可审计：io.downgrades 计数 + meta.effortFallback + last-fold。
  const buf = []
  const sinkB = (m) => { if (m) buf.push(String(m)) }
  let r = await llmTextOnce(ctx, route, system, user, maxTokens, sinkB, llmFixed, opts, eff)
  if (r.ok) return r.text
  if (eff !== '' && r.effortRejected) {
    r = await llmTextOnce(ctx, route, system, user, maxTokens, sinkB, llmFixed, opts, '')
    if (meta) meta.effortFallback = eff
    if (r.ok) {
      if (io) io.downgrades = (io.downgrades ?? 0) + 1
      return r.text
    }
  }
  // 只有真正失败才把过程抛给调用方（errs → last-fold.condenseErr）
  for (const m of buf) sink?.(m)
  // 路由级不可用（上游下线 / 宿主没配这个 id）重试同一条没有意义：换路由才有产出。
  // 真机教训：折叠侧此前完全没有降级，模型一死整折就无损回退，而本机 ollama 明明在跑。
  if (io && Array.isArray(io.fallbackRoutes) && isRouteDead(r.error)) {
    for (const alt of io.fallbackRoutes) {
      if (alt.provider === route.provider && alt.model === route.model) continue
      sink?.(`route-dead(${route.provider}/${route.model}); trying ${alt.provider}/${alt.model}`)
      buf.length = 0
      let rr = await llmTextOnce(ctx, alt, system, user, maxTokens, sinkB, llmFixed, opts, eff)
      if (!rr.ok && rr.effortRejected && eff !== '') rr = await llmTextOnce(ctx, alt, system, user, maxTokens, sinkB, llmFixed, opts, '')
      if (rr.ok) {
        io.fallbackRoute = alt
        if (meta) meta.fallbackRoute = alt.provider + '/' + alt.model
        return rr.text
      }
    }
  }
  return null
}

async function llmTextOnce(ctx, route, system, user, maxTokens, sink, llmFixed, opts, eff) {
  // 【v1.10.19 · P3】优先用调用方固化的句柄（折叠开始时取到的那一个），取不到才实时解析。
  const llm = llmFixed ?? llmOf(ctx)
  if (!llm) { sink?.('llm service unavailable'); return { ok: false, effortRejected: false, error: 'llm service unavailable' } }
  if (!route?.provider || !route?.model) { sink?.('condense route missing'); return { ok: false, effortRejected: false, error: 'condense route missing' } }
  // 【v1.10.32 · 计量口径】真实**发起**的调用次数（含随后失败/被拒的）：记在 io.attempts 上。
  //   修的是"预约 ≠ 调用"：applyCondense 里 `foldCalls += 1` 是预算预约，短行/回本闸会在
  //   condenseText 内部**提前返回**、一次请求都没发，但 last-fold 的 `calls` 已经 +1 —— 于是
  //   "本次折叠发起了几次付费调用"被虚高（实测：tooShort 行 calls=1 而 auxCalls=0）。
  if (opts && opts.io) opts.io.attempts = (opts.io.attempts ?? 0) + 1
  // 记下**实际发出去的** max_tokens：truncation 到底是不是被我们自己压出来的，只能靠这个数说话。
  if (opts && opts.io && Number.isFinite(maxTokens)) opts.io.mtSeen = Math.max(opts.io.mtSeen ?? 0, Math.floor(maxTokens))
  const meta = (opts && opts.meta) || null // 可选：回填 finish 详情，供调用方做截断抢救判定
  const messages = [await userMessage(user)]
  let text = ''
  let finish = null
  let usage = null
  const req = {
    provider: route.provider,
    model: route.model,
    messages,
    system,
    temperature: 0,
    maxTokens,
    purpose: 'compaction',
  }
  // 只在显式取值时下发 reasoningEffort；'' 表示"完全不传"（保留旧行为，便于对照实验/回滚）。
  if (LOSSY_EFFORTS.has(eff) && eff !== '') req.reasoningEffort = eff
  // 会话身份与推理档位无关，任何 provider 都该带；缺了它，需要会话路由头的上游会整条拒收。
  const auxSid = opts && opts.io ? auxSessionId(opts.io.sessionId) : undefined
  if (auxSid) req.sessionId = auxSid
  // 只要发生了一次真实调用，钱就花了 —— 因此**无论成功/失败/被拒绝**都要计量（幂等：只记一次）。
  let usageRecorded = false
  const recordUsage = () => {
    if (usageRecorded || !usage) return
    usageRecorded = true
    if (meta) {
      meta.inTokens = usage.inputTokens ?? 0
      meta.cacheReadTokens = usage.cacheReadTokens ?? 0
      meta.outTokens = usage.outputTokens ?? 0
    }
    const sink2 = opts && opts.usageSink
    if (sink2) {
      sink2.calls += 1
      sink2.in += usage.inputTokens ?? 0
      sink2.cacheRead += usage.cacheReadTokens ?? 0
      sink2.out += usage.outputTokens ?? 0
    }
  }
  try {
    for await (const chunk of llm.stream(req)) {
      if (!chunk) continue
      if (chunk.type === 'text-delta') text += chunk.text ?? ''
      // 【v1.10.23 · 经济性计量】过去只认 text-delta/finish，把 **usage 分块整个丢掉** ——
      //   于是辅助调用（浓缩/K）花了多少 token 在插件侧完全不可见：bench 的 billed 只统计会话里的
      //   assistant 事件，也不含这次调用。结果是"压缩到底花了多少钱"只能靠估。
      //   现在把真实 usage 记进 opts.usageSink（由调用方聚合到 io.aux），并回填 meta 供日志核验。
      else if (chunk.type === 'usage') usage = chunk.usage ?? chunk
      else if (chunk.type === 'finish') finish = chunk.reason
    }
  } catch (err) {
    recordUsage()
    const msg = 'stream error: ' + String(err?.message ?? err)
    sink?.(msg)
    return { ok: false, effortRejected: EFFORT_REJECTED_RE.test(msg), error: msg }
  }
  recordUsage()
  if (!finish) { sink?.('no finish chunk'); return { ok: false, effortRejected: false, error: 'no finish chunk' } }
  const kind = String(finish.kind ?? '')
  if (meta) { meta.finishKind = kind; meta.truncated = kind !== 'stop' && /max.?tokens|length|truncat/i.test(kind) }
  // 【v1.10.20 · P2】截断抢救：仅当调用方显式开启 opts.salvage 且确为"额度用尽"型结束，
  //   才把**已生成的部分正文**交回调用方（由它做缩短幅度/占位符完整性两道闸）。
  //   其余非 stop（error/aborted/…）依旧一律失败 ⇒ 无损回退，语义不变。
  if (kind !== 'stop') {
    const salvageable = !!(opts && opts.salvage) && meta && meta.truncated && text.trim().length > 0
    // 【v1.10.21 · 诊断】过去这里只记 kind，把真正的失败载荷（failure.code/message）丢掉了 ——
    //   导致"K 通道 keysErr=12/12"到底是**调用失败**还是**返回了但没可用值**无法区分。
    //   现在把 payload 一并带出（截断到 160 字符）。分型正则仍只看 `finish=<kind>` 前缀，语义不变。
    const pay = finish.failure ? ' ' + String(finish.failure.code ?? '') + ':' + String(finish.failure.message ?? '').slice(0, 160) : ''
    const rejected = EFFORT_REJECTED_RE.test(String(finish.failure?.code ?? '') + ' ' + String(finish.failure?.message ?? ''))
    if (!salvageable) { sink?.('finish=' + kind + pay); return { ok: false, effortRejected: rejected, error: 'finish=' + kind + pay } }
    sink?.('salvage=' + kind)
  }
  if (!text.trim()) { sink?.('empty output'); return { ok: false, effortRejected: false, error: 'empty output' } } // P5：空输出过去是"静默回退"，连原因都不留
  return { ok: true, text: text.trim() }
}

// ========== v1.10.83 [Tgroup] Phase-1: one-attempt session-model call ==========
// Contract §3.3: session route only; ONE llm.stream attempt; no fallbackRoutes, no salvage, no
// automatic reasoning-effort retry; always request reasoningEffort:"off" (a provider that rejects
// off yields fallback baseline — never silently retry with thinking mode). Abort is enforced both
// via GenerateOptions.signal and a hard race around iterator.next() for adapters that ignore it.
async function tgroupModelCall(ctx, route, { system, user, maxTokens, maxWallMs, sessionId }) {
  const out = { ok: false, attempts: 0, wallMs: 0, usage: null, finish: null, error: null, errorCode: null, text: '' }
  const t0 = Date.now()
  const finishOut = () => { out.wallMs = Date.now() - t0; return out }
  const llm = llmOf(ctx)
  if (!llm || typeof llm.stream !== 'function') { out.error = 'llm-service-unavailable'; out.errorCode = 'LLM_UNAVAILABLE'; return finishOut() }
  if (!route?.provider || !route?.model) { out.error = 'route-missing'; out.errorCode = 'ROUTE_MISSING'; return finishOut() }
  const ac = new AbortController()
  let timedOut = false
  let timer = null
  try {
    timer = setTimeout(() => { timedOut = true; try { ac.abort(new Error('tgroup-wall-timeout')) } catch { /* ignore */ } }, Math.max(1, Number(maxWallMs) || 60000))
    if (typeof timer.unref === 'function') timer.unref()
    const req = {
      provider: route.provider, model: route.model,
      messages: [await userMessage(user)], system,
      temperature: 0, maxTokens,
      reasoningEffort: 'off', signal: ac.signal, purpose: 'compaction',
    }
    // 【v1.10.86 · 旁路调用不得携带宿主 live session id】dsh-session-checkpoint-policy 的 llm/stream
    //   监听器对能命中的 sessionId 会先 await ctx.sessions.flush(session)；RCS 的 session/flush 监听器
    //   (v1.10.83) 为保护在飞 fold 会 await 同一个 fold，而当前 fold 正停在此模型调用上 ⇒ 自锁到
    //   maxWallMs 超时（真机 3895a619: 60s/120s 均零字节到达 provider）。故改用不可能与宿主 live id
    //   相撞的合成路由 id：仍是字符串，pi-ai Models.applyAuth 仍据此给 opencode-go 发必需的
    //   x-opencode-session 头（否则 400 MissingSessionID），且各 llm/stream 监听器按 live session 查找落空。
    if (sessionId) req.sessionId = 'rcs-tgroup-aux-' + auxSessionId(sessionId)
    out.attempts = 1
    let iterator = null
    try { iterator = llm.stream(req)?.[Symbol.asyncIterator]?.() ?? null } catch (err) { out.error = String(err?.message ?? err); out.errorCode = 'STREAM_CALL_ERROR'; return finishOut() }
    if (!iterator) { out.error = 'stream-unavailable'; out.errorCode = 'STREAM_UNAVAILABLE'; return finishOut() }
    const abortP = new Promise((resolve) => {
      const on = () => resolve({ kind: 'abort' })
      if (ac.signal.aborted) on()
      else ac.signal.addEventListener('abort', on, { once: true })
    })
    let text = ''
    let finish = null
    let usage = null
    let streamErr = null
    try {
      while (true) {
        const nb = await Promise.race([
          Promise.resolve(iterator.next()).then((v) => ({ kind: 'next', v }), (e) => ({ kind: 'error', e })),
          abortP,
        ])
        if (nb.kind === 'abort') { streamErr = timedOut ? 'wall-timeout' : 'aborted'; break }
        if (nb.kind === 'error') { streamErr = 'stream error: ' + String(nb.e?.message ?? nb.e); break }
        if (nb.v?.done) break
        const chunk = nb.v?.value
        if (!chunk) continue
        if (chunk.type === 'text-delta') text += chunk.text ?? ''
        else if (chunk.type === 'usage') usage = chunk.usage ?? chunk
        else if (chunk.type === 'finish') finish = chunk.reason
      }
    } finally {
      try {
        if (typeof iterator.return === 'function') await Promise.race([Promise.resolve(iterator.return()).catch(() => {}), new Promise((r) => setTimeout(r, 50))])
      } catch { /* ignore */ }
    }
    if (usage && typeof usage === 'object') {
      const u = {}
      for (const k of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'totalTokens', 'reasoningTokens']) {
        if (Number.isFinite(usage[k])) u[k] = Math.max(0, Math.floor(usage[k]))
      }
      out.usage = Object.keys(u).length ? u : null
    }
    const finInfo = finish && typeof finish === 'object' ? { kind: finish.kind ?? null, ...(finish.failure?.code ? { code: String(finish.failure.code).slice(0, 80) } : {}) } : null
    out.finish = finInfo
    if (streamErr) {
      out.error = streamErr
      out.errorCode = streamErr === 'wall-timeout' ? 'WALL_TIMEOUT' : (streamErr === 'aborted' ? 'ABORTED' : 'STREAM_ERROR')
      return finishOut()
    }
    if (!finish) { out.error = 'no-finish'; out.errorCode = 'NO_FINISH'; return finishOut() }
    if (finish.kind !== 'stop') {
      const fail = finish.failure ? String(finish.failure.code ?? '') + ':' + String(finish.failure.message ?? '').slice(0, 160) : ''
      out.error = 'finish=' + String(finish.kind ?? 'unknown') + (fail ? ' ' + fail : '')
      out.errorCode = String(finish.failure?.code ?? ('FINISH_' + String(finish.kind ?? 'unknown'))).slice(0, 80)
      return finishOut()
    }
    if (!String(text).trim()) { out.error = 'empty-output'; out.errorCode = 'EMPTY_OUTPUT'; return finishOut() }
    out.ok = true
    out.text = text
    return finishOut()
  } catch (err) {
    out.error = String(err?.message ?? err)
    out.errorCode = 'CALL_EXCEPTION'
    return finishOut()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

// 串行链：多会话并发折叠时对模型调用排队，避免打爆本地/远端推理
let _condChain = Promise.resolve()
// v1.9：io.errs（可选数组）收集模型调用失败原因 → 上浮到 lastFold.condenseErr
function pushErr(io, reason) {
  if (io && Array.isArray(io.errs) && reason) io.errs.push(String(reason))
}
// 【v1.10.19 · P1】每次调用的输出上限：以 io 给出的**上限**为天花板，按输入长度自适应。
//   为什么自适应：压缩目标本身就是"比原文短得多"，给一条 800 字的 [A] 开 2048 token 的额度纯属浪费
//   （模型会写满、延迟上去了、压缩率还变差）；给一条 8000 字的 [A] 只开 700 又会截断。
//   经验式：≈ 输入的 1/2 token 足够让模型把"压缩后正文"写完并正常 stop（压到 1/4 字符 ≈ 1/6 token，
//   这里留 3 倍余量）；下限 768（短输入也要写完一整段），上限取传入的天花板。
export function effectiveMaxTokens(bodyChars, ceiling, opts = null) {
  const cap = Number.isFinite(ceiling) && ceiling > 0 ? Math.floor(ceiling) : LOSSY_MAX_TOKENS
  // 显式配置（control.condenseMaxTokens）就是预算，不再按输入长度二次收敛。
  // max_tokens 是**上限**而不是计费：写大不会多花钱，写小只会让"思考 + 正文"共享的额度
  // 更快撞顶（真机：一次 1/1 成功的折叠仍 salvage=max-tokens）。
  if (opts && opts.explicit) return cap
  const n = Number.isFinite(bodyChars) ? Math.max(0, Math.floor(bodyChars)) : 0
  // 先保底（短输入也要够写完一段），再受天花板约束 —— 顺序反了会让 control 显式调小失效
  return Math.min(cap, Math.max(768, Math.ceil(n / 2)))
}
// =====================================================================================
// 【v1.10.23 · 经济性准入闸（payback gate）】——把"字节门槛"升级为"回本门槛"
// =====================================================================================
// 为什么必须加这道闸（实测标定见 tools/agg-cost.mjs，n=56 条带真实 usage 的探针记录）：
//   折一条 [A] 要花**一次付费调用**，而它省下的 token 在后续回合里是**缓存读**——只值 D 倍。
//   于是产生一个致命不对称：**今天按 1.0 全额付费，换取明天每回合 1/30 的折扣**。
//
//   计费等价（billed-equivalent token）：
//     成本（一次性）  = 正文 token            [未缓存，1.0]
//                     + 被缓存的提示词前缀 × D [实测中位 cacheRead=640 tok]
//                     + 输出 token × pOut      [输出与输入同价计，偏保守]
//     收益（每后续回合）= (正文 token − 输出 token) × D
//     ⇒ 回本回合 m*(S) = cost(S) / benefitPerTurn(S)
//
//   由此得到一个**渐进下界**：m* → (1+pOut·r) / ((1−r)·D)。只要 D<1，m* 就永远大于 1——
//   也就是说"折了就赚"是不成立的，任何一次折叠都必须用**后续回合数**来摊还。
//   当前 minBytes=240B 对应的 m* 远大于这些会话的实际剩余回合 ⇒ 折了注定回不了本（旧的纯字节闸的盲区）。
//   故缺省要求"预计 8 回合内回本"，否则**不发起调用**（不花钱），记 `payback` 并走无损折叠。
//
//   旋钮：
//     DSH_CONTEXTINJECTOR_LOSSY_PAYBACK=<n>   允许的回本视界（回合）；**缺省 0 = 关闭该闸**（行为不变）
//     DSH_CONTEXTINJECTOR_CACHE_DISCOUNT=<f>  缓存读折扣 D（默认 1/30，按当前价目表；旧 0.25 为经验值）
//     DSH_CONTEXTINJECTOR_CACHED_PREFIX_TOKENS=<n> 辅助调用被缓存的提示词前缀（默认 640，实测中位）
//
//   ★为什么缺省**关**：下面那组"字符→token / 输出比"常数是从探针语料反推的，而该语料在 token 拆分上
//     自相矛盾（同一批记录里输入约 5 字符/token、输出约 2 字符/token），**不足以支撑一个会改变线上
//     行为的硬闸**——若按它设 horizon=8，则任何规模都通不过（估计器自身的渐进下界就是 16 回合），
//     等于**悄悄把有损档整体停用**。那是产品决策，不该藏在一个估错的常数里。
//     故本版只做两件事：①把辅助调用的**真实 usage 计量落实**（此前 usage 分块被整块丢弃）；
//     ②把"预估回本"与"实测回本"并列落盘。等实测数据回来、模型被真值校准后，再把闸默认打开。
const PB_HORIZON = (() => {
  const raw = process.env.DSH_CONTEXTINJECTOR_LOSSY_PAYBACK
  if (raw === undefined || raw === '') return 0
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : 0
})()
const PB_CACHE_DISCOUNT = (() => {
  const n = Number(process.env.DSH_CONTEXTINJECTOR_CACHE_DISCOUNT)
  // 缓存读价按**当前价目表**取 1/30（未命中输入价的 0.0333…）；旧值 0.25 只是 bench 的
  // BENCH_D 经验值，从未按价目表独立取数，会把回本回合数低估约 7.5 倍。换 provider 时用 env 覆盖。
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 1 / 30
})()
const PB_CACHED_PREFIX_TOKENS = (() => {
  const n = Number(process.env.DSH_CONTEXTINJECTOR_CACHED_PREFIX_TOKENS)
  return Number.isFinite(n) && n > 0 ? n : 640
})()
// 字符→token 折算（中英混排经验值）与输出/输入 token 比。两者都取**偏保守**（宁可高估成本），
// 因为闸的失效方向不对称：误折一次 = 实打实花钱；误跳一次 = 只是没省到。
const PB_CHARS_PER_TOKEN = 2.5
const PB_OUT_TOKEN_RATIO = 0.6
// 预估一次折叠的成本/收益/回本回合（单位统一为计费等价 token）
function paybackOf(bodyChars) {
  const bodyTok = Math.max(1, (Number(bodyChars) || 0) / PB_CHARS_PER_TOKEN)
  const outTok = bodyTok * PB_OUT_TOKEN_RATIO
  const cost = bodyTok + PB_CACHED_PREFIX_TOKENS * PB_CACHE_DISCOUNT + outTok
  const benefitPerTurn = Math.max(0, bodyTok - outTok) * PB_CACHE_DISCOUNT
  return { bodyTok, outTok, cost, benefitPerTurn, turns: benefitPerTurn > 0 ? cost / benefitPerTurn : Infinity }
}
// 实测回本回合（用真实 usage 反算；无 usage 时返回 null）。用于把"预估"与"实付"对照写进 last-fold。
function paybackMeasured(aux, bodyChars, outChars) {
  if (!aux || !aux.calls) return null
  const cost = aux.in + aux.cacheRead * PB_CACHE_DISCOUNT + aux.out
  const savedTok = Math.max(0, (Number(bodyChars) || 0) - (Number(outChars) || 0)) / PB_CHARS_PER_TOKEN
  const benefitPerTurn = savedTok * PB_CACHE_DISCOUNT
  return { cost, benefitPerTurn, turns: benefitPerTurn > 0 ? cost / benefitPerTurn : Infinity }
}
// 【v1.10.19 · P5】回退原因分型计数：过去只统计"总共回退了多少条"，不区分原因（显式失败/空输出/
//   没变短/预算到顶/值保真闸拒收），导致"大量静默回退"无从排查（用户实证报告 P5）。现分五类计数，
//   随 stat 一起写进 last-fold（`fallbackReasons`）与折叠日志。
function fbBump(io, kind) {
  try { if (io && io.fb) io.fb[kind] = (io.fb[kind] ?? 0) + 1 } catch { /* ignore */ }
}
// 【v1.10.21 · 诊断】K 通道失败归因：`keysErr` 一个计数混了两种完全不同的病因 ——
//   (a) 调用本身失败（无服务/路由/凭证/超时）  (b) 调用成功但 dedupeKeys 认为"没有一个合格值"。
//   两者修复方向相反（修路由 vs 修提示词/闸门），故必须分开记，否则会一直误诊。
function kd(io, kind, extra) {
  try { if (io && Array.isArray(io.kd)) io.kd.push(extra == null ? kind : kind + ':' + extra) } catch { /* ignore */ }
}
// v1.8：优先 DSH 已注册模型（io.route），其次显式配置的 Ollama 直连，都不行 → null（回退无损）
// 【v1.10.19 · P3 修复】`io.llm` = 折叠开始时**固化**的 llm 服务句柄（见 foldBody）。为什么必须固化：
//   后台折叠（turn/end 触发的异步任务）跑到一半时，请求作用域的 ctx 可能已被回收 ⇒
//   每次调用都重新 `llmOf(ctx)` 会越跑越取不到服务（实测：single 每条 [A] 1 次调用 1/12 失败，
//   double 每条 [A] 2 次调用 **12/12** 失败，且调用越慢失败率越高 —— 典型的"句柄在折叠进行中失效"）。
//   固化后：优先用句柄；句柄为空才回退到实时解析（行为不变，只是不再随作用域回收而丢失）。
async function condenseText(text, io) {
  const body = String(text).trim()
  if (body.length < minBytesOf(io)) { fbBump(io, 'tooShort'); return null }
  // 【v1.10.23 · 经济性准入】字节门槛之上再加一道**回本**闸：预计回本回合 m* 超过允许视界就
  //   **不发起调用**（一分钱不花），记 `payback` 走无损折叠。这是**外生**判定（花钱之前，用预估成本）；
  //   实际花费由 paybackMeasured 事后核验并写进 last-fold，便于把"预估 vs 实付"对上。
  const horizon = Number.isFinite(io?.paybackHorizon) ? io.paybackHorizon : PB_HORIZON
  const pbEst = paybackOf(body.length)
  if (io) io.pbEst = pbEst
  if (horizon > 0 && pbEst.turns > horizon) {
    fbBump(io, 'payback')
    if (io) { io.pbSkip = (io.pbSkip ?? 0) + 1; io.pbHorizon = horizon }
    return null
  }
  const run = _condChain.then(async () => {
    const mx = effectiveMaxTokens(body.length, io && io.maxTokens, { explicit: !!(io && io.maxTokensExplicit) })
    const condenseSys = (io && io.condenseSys) || CONDENSE_SYS // #10 可自定义提示词
    const meta = {}
    const a0 = io?.aux ? { ...io.aux } : null
    const viaDsh = await llmText(io?.ctx, io?.route, condenseSys, '原文：\n' + body + '\n\n——\n浓缩：', mx, (r) => pushErr(io, r), io?.llm, { effort: effortOf(io), salvage: true, meta, usageSink: io?.aux, io })
    // 事后核验：本次调用真实花了多少（含失败——失败也付费），以及据此算出的实测回本回合
    if (io && a0 && io.aux && io.aux.calls > a0.calls) {
      const d = { calls: io.aux.calls - a0.calls, in: io.aux.in - a0.in, cacheRead: io.aux.cacheRead - a0.cacheRead, out: io.aux.out - a0.out }
      io.pbLast = { ...d, ...paybackMeasured(d, body.length, viaDsh ? viaDsh.length : 0), horizon, split: '1x' }
    }
    if (viaDsh) {
      const c = viaDsh.trim()
      // 回退判据不变：空输出 / 未缩短（弱模型偶尔复读原文）→ 视为浓缩失败，走无损
      if (!c) fbBump(io, 'empty')
      else if (c.length >= body.length) fbBump(io, 'noShrink')
      else if (meta.truncated) {
        // 【v1.10.20 · P2】截断抢救的两道闸：缩短达标 + 无半截占位符。任一不过 ⇒ 记 truncated 并回退无损。
        if (c.length > body.length * SALVAGE_MAX_RATIO || DANGLING_PLACEHOLDER_RE.test(c)) fbBump(io, 'truncated')
        else { fbBump(io, 'salvaged'); return c }
      } else return c
    } else {
      // P5 分型：把"为什么没拿到浓缩结果"记清楚，别都堆成一句 llmErr。
      //   · finish=max-tokens ⇒ `truncated`（P1 的症状：额度不够、被截断）
      //   · empty output     ⇒ `empty`（模型正常 stop 但没吐字）
      //   · 其余（无服务/路由/流错误/超时）⇒ `llmErr`
      const last = String((io?.errs ?? [])[(io?.errs ?? []).length - 1] ?? '')
      fbBump(io, /max-tokens/.test(last) ? 'truncated' : (/empty output/.test(last) ? 'empty' : 'llmErr'))
    }
    if (!LOSSY_OLLAMA) return null // 未显式配置直连通道 → 到此为止，无损回退
    const r = await fetch(LOSSY_OLLAMA, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LOSSY_MODEL,
        messages: [{ role: 'system', content: ((io && io.condenseSys) || CONDENSE_SYS) }, { role: 'user', content: '原文：\n' + body + '\n\n——\n浓缩：' }],
        stream: false, temperature: 0,
        options: { num_ctx: 16384 }, max_tokens: mx,
      }),
      signal: AbortSignal.timeout(LOSSY_TIMEOUT_MS),
    })
    if (!r.ok) return null
    const j = await r.json().catch(() => null)
    if (!j) return null
    const c = (j.choices?.[0]?.message?.content ?? '').trim()
    if (!c || c.length >= body.length) return null
    return c
  }).catch(() => null) // 模型不可用/超时 → 回退无损，折叠不中断
  _condChain = run.then(() => {}, () => {})
  return run
}
// double 档第二轮：载荷直抄清单（null = 无载荷/失败，不并入）
// 【v1.10.22 · 并发双通道】opts.parallel=true ⇒ **不排队、立即发起**。
//   为什么这是关键：`extractKeys` 消费的是**原文**（不是浓缩产物），与浓缩无数据依赖；
//   而"折叠内第 2 次调用必失败(NO_ADAPTER)"的根因是两次调用之间作用域被回收。
//   把 K 与同一条消息的第 1 次浓缩调用**在同一存活窗口内并发发起**，即可结构性绕开该约束。
async function extractKeys(text, io, opts) {
  const body = String(text).trim()
  if (body.length < minBytesOf(io)) return null
  const work = async () => {
    const mx = effectiveMaxTokens(body.length, io && io.maxTokens, { explicit: !!(io && io.maxTokensExplicit) })
    const keysSys = (io && io.keysSys) || KEYS_SYS // #10 可自定义载荷提示词
    // 【v1.10.20 · P0】K 通道同样关掉思维链（它和浓缩是同一类"只删不改/逐字摘抄"任务，推理无收益）。
    //   【P2】但 K 通道**不开**截断抢救：截断会切在某个值中间，产出一个"半个值"，
    //   而本插件的既定原则是"错误载荷比丢失更糟" ⇒ K 通道截断仍整条判失败。
    const viaDsh = await llmText(io?.ctx, io?.route, keysSys, '原文：\n' + body + '\n\n——\n载荷清单，一行一个：', mx, (r) => pushErr(io, r), io?.llm, { effort: effortOf(io), usageSink: io?.aux, io })
    if (viaDsh) {
      const lines = dedupeKeys(viaDsh)
      if (lines) { kd(io, 'ok', viaDsh.length + '->' + lines.split('\n').length); return lines }
      kd(io, 'noValues', viaDsh.length) // 调用成功、但闸门判定无合格值（≠ 调用失败）
    } else {
      kd(io, 'callFailed', String((io?.errs ?? [])[(io?.errs ?? []).length - 1] ?? '').slice(0, 120))
    }
    // 【v1.10.19 · P2/P5】K 通道失败单独计数：真机上 `keys` 恒为 0 却看不出原因（用户实证报告 P2）——
    //   现在它会明确记成 `keysErr`，与"整条 [A] 回退"分开，便于定位（P3 修好后本计数应回到 0）。
    fbBump(io, 'keysErr')
    if (!LOSSY_OLLAMA) return null
    const r = await fetch(LOSSY_OLLAMA, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: LOSSY_MODEL,
        messages: [{ role: 'system', content: ((io && io.keysSys) || KEYS_SYS) }, { role: 'user', content: '原文：\n' + body + '\n\n——\n载荷清单，一行一个：' }],
        stream: false, temperature: 0,
        options: { num_ctx: 16384 }, max_tokens: mx,
      }),
      signal: AbortSignal.timeout(LOSSY_TIMEOUT_MS),
    })
    if (!r.ok) return null
    const j = await r.json().catch(() => null)
    if (!j) return null
    const lines = dedupeKeys(j.choices?.[0]?.message?.content ?? '')
    return lines || null
  }
  // parallel：立即发起，**不**占用 _condChain（否则会排在浓缩之后，等于没并发）；也不改写链尾。
  const par = !!(opts && opts.parallel)
  const run = (par ? Promise.resolve().then(work) : _condChain.then(work)).catch(() => null)
  if (!par) _condChain = run.then(() => {}, () => {})
  return run
}
// 值保真闸（e2e double 实测教训）：弱 4B 会把 branchID=e7b40c73 截断成 e7b4073、并幻觉 e7b40c77。
// 错误载荷比丢失更糟——规则级校验，不依赖模型自觉：浓缩/直抄中的"承重 token"若在原文不存在，
// 判定为改值/幻觉 → 该 [A] 整体回退无损（宁不压缩，不可传错值）。
const PAYLOAD_CHECK = [
  /[0-9a-f]{6,}/gi, // uuid 段 / 长 hex / 8 位短 id（e7b4073、e7b40c73 均命中）
  /\b[A-Za-z0-9_.-]+\.(?:txt|json|md|log|yml|yaml|jsonl|zstd|mjs|js|ts|csv|png|jpg|zstd)\b/gi, // 文件名
  /\b[A-Z][A-Z0-9_]{3,}\b/g, // 大写状态/标记词（CLEANUP_OK）
  /https?:\/\/[^\s]+/gi, // 链接
  /\b\d{3,}(?:\.\d+)?\b/g, // 端口/大数/比率（8787、0.31；2 位小计数不核对，降误报）
]
// 整词出现校验：token 必须在原文以"完整值"出现（两侧不是可延续字符）——
// 否则 token 可能是被截断的前缀（port=878 是 port=8787 的前缀），判假。
function occursWhole(source, token) {
  const src = String(source ?? '').toLowerCase()
  const k = String(token ?? '').toLowerCase()
  if (!k) return false
  let i = 0
  while ((i = src.indexOf(k, i)) !== -1) {
    const before = src[i - 1] || ''
    const after = src[i + k.length] || ''
    if (!/[a-z0-9_.@]/.test(before) && !/[a-z0-9_.@]/.test(after)) return true
    i += k.length
  }
  return false
}
function verifyAgainstSource(condensed, source) {
  for (const re of PAYLOAD_CHECK) {
    for (const m of String(condensed ?? '').match(re) || []) {
      if (!occursWhole(source, m)) return false
    }
  }
  return true
}
// 处理增量行：仅 [A] 行浓缩；失败回退原文。
// single = 语义浓缩；double = 语义浓缩 + 载荷直抄（去重并入 [A] 行，不新增行类，保五类行纪律）
// 弱模型只接触 guard 化文本（值→占位符），浓缩后规则回填 → 值不可能被改/截断/幻觉。
const A_LINE_RE = /^\[A\] /
async function applyCondense(rows, mode = 'single', io = null) {
  const stat = { a: 0, folded: 0, fallback: 0, keys: 0, rawBytes: 0, outBytes: 0 }
  // 【v1.10.32】off 档在函数**内部**也认：此前只靠调用方 `if (mode !== 'off')` 防护 —— 任何新调用点
  //   漏掉那个判断，off 档就会照样发起付费浓缩（实测：直接 applyCondense(rows,'off',io) 真的会调模型、
  //   真花钱、真改行）。契约下沉到函数内部，比靠每个调用点自觉可靠。
  if (mode === 'off') return { rows: Array.isArray(rows) ? [...rows] : [], stat: { ...stat, calls: 0, callsReserved: 0, ms: 0, budgetHit: false } }
  // 真实发起次数基线（见 llmText 的 io.attempts）：用于把 "calls" 从"预算预约数"改成"真发起的请求数"。
  const attemptsBase = Number.isFinite(io && io.attempts) ? io.attempts : 0
  // 【默认与 RCS-0.1.0 对齐 · 2026-09-10】值保真闸 `verifyAgainstSource` 默认**关闭**：
  //   RCS 实测三类误杀（`README.md → 伪 token README`；URL 贪婪吞中文标点；`0.111.0 → 伪 token 111.0`）
  //   会让整条 [A] 白退化成无损回退、白花一次模型调用。
  //   本仓库保留这个安全网，但改为**按 control 显式开启**：`control.payloadCheck === true` 时恢复
  //   旧严格语义（弱模型改值 ⇒ 整段回退）。guardText/restoreText 占位符化与 occursWhole 关键值过滤
  //   在任何档位下都照旧生效，故"值被改坏"仍有第一道防线。
  const pc = !!(io && io.payloadCheck === true)
  // 【v1.10.3 硬预算】一次折叠必须有上限：本地小模型下 double 档每条 [A] 要两次调用、长行还会分块，
  //   实测出现过单次折叠 243 秒把用户的下一轮请求整个堵住。这里给浓缩阶段两道硬闸：
  //   · condenseBudgetMs：墙钟预算（默认 15000ms），超时后**不再发起新调用**，剩余 [A] 走无损回退；
  //   · condenseMaxCallsPerFold：调用次数上限（默认 12），防止单次调用极慢时仍然堆叠。
  //   两者都由 control 热读，折叠照常提交（转录保持单调），只是没来得及浓缩的行原样保留。
  const budgetMs = Number.isFinite(io && io.budgetMs) && io.budgetMs >= 0 ? io.budgetMs : 15000
  const maxCalls = Number.isFinite(io && io.maxCalls) && io.maxCalls >= 0 ? io.maxCalls : 12
  const t0 = Date.now()
  let foldCalls = 0
  let budgetHit = false
  const out = []
  for (const line of rows) {
    if (!A_LINE_RE.test(line)) { out.push(line); continue }
    stat.a++
    const body = line.slice(4)
    // 硬预算：超时或超次数 ⇒ 本行不再送模型，按无损路径保留原文（与浓缩失败同一出口）
    if (foldCalls >= maxCalls || (budgetMs > 0 && Date.now() - t0 > budgetMs)) {
      budgetHit = true
      fbBump(io, foldCalls >= maxCalls ? 'maxCalls' : 'budgetMs')
      out.push(line); stat.fallback++; stat.outBytes += body.length; continue
    }
    stat.rawBytes += body.length
    const g = guardText(body) // guard：uuid/hex/路径 → 占位符，不入模型上下文
    // 【v1.10.22 · 并发双通道（double 重设计）】K 通道消费的是**原文** g.text，与浓缩产物无数据依赖,
    //   故在此处（本行第一次调用发起之前）就把 K 调用**并发发出**：两者落在同一个作用域存活窗口内。
    //   这直接针对实测根因——串行时 K 总是"折叠内第 2 次调用"，而第 2 次调用 12/12 以
    //   `NO_ADAPTER: no adapter registered` 失败（两次调用之间作用域已回收）。
    //   代价：放弃 _condChain 的全局排队（K 不再等浓缩），换来 K 通道可用。
    let pKeys = null
    if (mode === 'double') {
      // 只在**本行确实会发起调用**时才占用名额：minBytes 未过 ⇒ extractKeys 内部会立即返回 null，
      //   若仍 `foldCalls += 1`，就会让"免付费的短行"白吃 maxCalls 预算并虚高 `calls` 统计。
      if (g.text.length < minBytesOf(io)) { /* 短行：K 与浓缩都不会调用，不记账 */ }
      // 预留 2 个名额（本条浓缩 + 本条 K），保证并发之后 `calls` 仍不会越过 maxCalls 硬闸。
      else if (foldCalls + 2 > maxCalls) fbBump(io, 'keysSkippedBudget')
      else { foldCalls += 1; pKeys = extractKeys(g.text, io, { parallel: true }) }
    }
    // #8 分块：单块输入超预算时按语义断点切块、逐块浓缩再拼接（chunkForCompressor，纯规则）。
    // 预算 maxChars ≈ io.maxTokens×4 字符（token→字符粗略系数；守卫只防"一段塞爆窗口"，非精确）。
    const maxChars = Math.max(512, (io && io.maxTokens ? io.maxTokens : LOSSY_MAX_TOKENS) * 4)
    let text = null
    if (g.text.length > maxChars) {
      const chunks = chunkForCompressor(g.text, maxChars, { allowHardCut: true })
      const parts = []
      let ok = true
      for (const ch of chunks) {
        foldCalls += 1
const cRaw = await condenseText(ch, io)
        const c = cRaw ? restoreText(cRaw, g.slots) : null
        if (!c || (pc && !verifyAgainstSource(c, body))) { ok = false; if (c && pc) fbBump(io, 'payloadGate'); break }
        parts.push(c)
      }
      if (ok && parts.length) text = parts.join('\n')
    } else {
      foldCalls += 1
const acRaw = await condenseText(g.text, io)
      const ac = acRaw ? restoreText(acRaw, g.slots) : null
      if (ac && (!pc || verifyAgainstSource(ac, body))) text = ac
      else if (ac && pc) fbBump(io, 'payloadGate')
    }
    if (text == null) { out.push(line); stat.fallback++; stat.outBytes += body.length; continue } // 浓缩失败/非规则值被改 → 无损回退
    stat.folded++
    // 【v1.10.22】K 调用已在上面并发发出（pKeys）；此处只做**等待 + 收编**，不再发起新调用。
    //   旧实现（串行）：`if (foldCalls >= maxCalls) skip else { foldCalls+=1; await extractKeys(...) }`
    //   —— 那正是"第 2 次调用"的成因。次数与预算记账已在发起处完成，语义不变。
    if (mode === 'double' && pKeys) {
      const keys = await pKeys
      if (keys) {
        // 模型若抄占位符行（违背 prompt）整行弃；直抄值必须以整词出现在原文（剔幻觉/截断/前缀）
        const ks = keys.split('\n').map((x) => x.trim()).filter(Boolean)
          .filter((k) => !/⟦[A-Z]+\d+⟧/.test(k))
          .filter((k) => occursWhole(body, k))
          .filter((k) => !text.includes(k))
        if (ks.length) { text = text + '  [关键值] ' + ks.join('；'); stat.keys += ks.length }
      }
    }
    out.push('[A] ' + text)
    stat.outBytes += text.length
  }
  // 【v1.10.32】`calls` = **真实发起的调用次数**（llmText 里计数，含随后失败的）；预算预约数另存
  //   callsReserved 备查。修的是"预约≠调用"：短行/回本闸会在 condenseText 内部提前返回、一次请求
  //   都没发，旧口径却已经 +1（实测 tooShort 行 calls=1 而 auxCalls=0）。
  const attempts = (Number.isFinite(io && io.attempts) ? io.attempts : 0) - attemptsBase
  stat.calls = attempts
  if (attempts !== foldCalls) stat.callsReserved = foldCalls
  stat.ms = Date.now() - t0; stat.budgetHit = budgetHit
  // 【v1.10.19 · P5】回退原因分型（只统计非零项，避免污染 last-fold）
  // 【v1.10.20 · P2】`salvaged` 单列进 stat：它是**成功**（换了条路拿到可用的浓缩结果），
  //   不是回退，混进 fallbackReasons 会让人误读成"又回退了几条"。
  if (io && io.fb) {
    const fb = {}
    for (const [k, v] of Object.entries(io.fb)) if (v > 0 && k !== 'salvaged') fb[k] = v
    if (Object.keys(fb).length) stat.fallbackReasons = fb
    if (io.fb.salvaged > 0) stat.salvaged = io.fb.salvaged
  }
  // 生效推理档位随 stat 一起上浮：persistLastFold 的两处字面量位于声明 `ioc` 的那个块**之外**，
  //   在那里直接引用 ioc 会抛 `ioc is not defined` 并让**整次折叠**失败（已踩过一次）。
  //   挂在 stat 上既保证作用域正确，也保证"写进日志的档位"与"实际下发的档位"同源。
  stat.condenseReasoningEffort = effortOf(io)
  // 【v1.10.21】K 通道归因随 stat 上浮（同 condenseReasoningEffort 的理由：persistLastFold 在 ioc 作用域之外）
  if (io && Array.isArray(io.kd) && io.kd.length) stat.keysDiag = io.kd.slice(0, 12)
  // 【v1.10.23 · 经济性计量】把辅助调用**真实用量**与**回本回合**上浮到 last-fold。
  //   此前"压缩花了多少钱"在插件侧完全不可见（usage 分块被丢掉、bench 的 billed 也只统计会话内
  //   assistant 事件），只能靠估；现在预估（paybackEst）与实测（paybackMeasured）**并列落盘**，
  //   便于验证估值模型本身准不准。
  if (io && io.aux && io.aux.calls) {
    stat.auxCalls = io.aux.calls
    stat.auxTokens = { in: io.aux.in, cacheRead: io.aux.cacheRead, out: io.aux.out }
    stat.auxBilled = Math.round(io.aux.in + io.aux.cacheRead * PB_CACHE_DISCOUNT + io.aux.out)
  }
  if (io && Number.isFinite(io.paybackHorizon)) stat.paybackHorizon = io.paybackHorizon
  if (io && io.pbSkip) stat.paybackSkipped = io.pbSkip
  if (io && io.pbEst) stat.paybackEst = Math.round(io.pbEst.turns * 10) / 10
  if (io && io.pbLast && Number.isFinite(io.pbLast.turns)) stat.paybackMeasured = Math.round(io.pbLast.turns * 10) / 10
  return { rows: out, stat }
}
// raw 权威存证：被遮蔽节点（本次 fold 的增量段）原文全量追加落盘，供回放/审计/有损后的无损恢复
// 【v1.10.32】空串与纯空白必须回退成 'unknown'：旧实现 String(s ?? 'unknown') 对 '' 仍得 ''，
//   于是 fold-index / last-fold / raw 的文件名变成 `.jsonl` / `.json` / `.jsonl`——同一目录下
//   所有「sid 为空」的会话共用同名文件 ⇒ 账本互相混写。
const sanitizeSid = (s) => String(s ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'unknown'
function rawAppend(sid, entries) {
  try {
    if (!entries || entries.length === 0) return
    // 【v1.10.25】只存**原料**：单段模式下"上一版转录节点"的事件 seq 落在日志尾部 ⇒ 必然落在本次增量里
    //   （见增量集合处的注释），于是它的**全文（数十 KB）每次折叠都被当成"被遮蔽原文"再存一遍**。
    //   实测（付费跑批 A01-off-1）：raw 存证 2,350,121B 里 1,908,405B 是**我们自己的转录**（62 行/63 折），
    //   真正的原料只有 223,038B ⇒ 存证体积 ~10× 虚高，且任何"把 raw 当原文来统计"的分析都会
    //   把转录重复计入 62 次（这与"重复注入 29 次"的误判同源）。转录是 raw 的**派生物**，不该回灌自己。
    const material = entries.filter((e) => !(e?.msg && isOwnTranscript(e.msg)))
    if (material.length === 0) return
    const fp = join(RAW_DIR, sanitizeSid(sid) + '.jsonl')
    const body = material.map((e) => JSON.stringify({ t: Date.now(), seq: e.seq, msg: e.msg })).join('\n')
    appendFileSync(fp, body + '\n', 'utf8')
  } catch (err) {
    console.error('[contextinjector] raw append failed:', err?.message ?? err)
  }
}

// ================= raw 回取（折叠的可逆面） =================
// [T] 只保留有界摘要；被遮蔽的原文全量在 raw/<sid>.jsonl。**够大的**结果（≥ rawPtrMinBytes，
// 缺省 1024）才挂 raw=<seq> 供按需展开；小结果不挂指针，把有界预览内联在同一行 [T] 里
// （回取一次工具往返的成本高于收益 —— 见 rawPtrMinBytesOf 与 v1.10.67 说明）。
// 路径用 sanitizeSid 清洗，只读、不写库。
function rawMessageText(m) {
  const parts = []
  for (const b of blocksOf(m)) {
    if (b?.type === 'text') parts.push(b.text ?? '')
    else if (b?.type === 'tool-result') parts.push(blockTextOf(b.content))
    else if (b?.type === 'tool-call') parts.push(`[tool-call ${b.name ?? '?'}] ${b.arguments ?? ''}`)
  }
  if (!parts.length) parts.push(blockTextOf(m?.content))
  return parts.filter(Boolean).join('\n')
}

export function readRawEntry(rawDir, sid, seq, maxChars = 4000, cache = null) {
  const n = Number(seq)
  if (!Number.isFinite(n)) return { ok: false, error: 'bad-seq' }
  const s = sanitizeSid(String(sid ?? '').replace(/^session-?/i, ''))
  const candidates = [join(rawDir, 'session-' + s + '.jsonl'), join(rawDir, s + '.jsonl')]
  const file = candidates.find((f) => existsSync(f))
  if (!file) return { ok: false, error: 'no-raw-file', tried: candidates }
  let rec = null
  // Per-call cache (optional) lets a single fold resolve many raw=<seq> pointers
  // from one read of the (potentially multi-MB) raw JSONL instead of re-reading
  // the whole file for every row. Callers must pass a fresh cache per fold so
  // later appended raw records remain visible to future folds.
  if (cache && typeof cache === 'object') {
    if (cache.error) return { ok: false, error: 'read-failed', detail: cache.error }
    if (!cache.bySeq) {
      try {
        const bySeq = new Map()
        const rows = []
        for (const line of readFileSync(file, 'utf8').split('\n')) {
          if (!line.trim()) continue
          let row = null
          try { row = JSON.parse(line) } catch { continue }
          rows.push(row)
          const k = Number(row?.seq)
          if (Number.isFinite(k) && !bySeq.has(k)) bySeq.set(k, row)
        }
        cache.bySeq = bySeq
        cache.rows = rows
        cache.file = file
      } catch (err) {
        cache.error = String(err?.message ?? err)
        return { ok: false, error: 'read-failed', detail: cache.error }
      }
    }
    rec = cache.bySeq.get(n) ?? null
  } else {
    try {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line.trim()) continue
        let row = null
        try { row = JSON.parse(line) } catch { continue }
        if (Number(row?.seq) === n) { rec = row; break }
      }
    } catch (err) {
      return { ok: false, error: 'read-failed', detail: String(err?.message ?? err) }
    }
  }
  // 中性状态，不是失败：该 seq 可能只是还没 flush 进 raw（折叠落盘是异步的），
  //   或在 raw 覆盖范围之外（当前轮/未折叠的步骤）。行内记 PENDING，稍后重试即可。
  if (!rec) return { ok: false, error: 'seq-not-in-raw', pending: true, file, hint: '尚未落盘或不在 raw 范围内；稍后重试（本轮回合结束后再展开）' }
  const text = rawMessageText(rec.msg)
  const capN = Math.max(200, Math.min(20000, Number(maxChars) || 4000))
  return {
    ok: true, sid: s, seq: n, file,
    bytes: text.length, truncated: text.length > capN,
    text: text.length > capN ? text.slice(0, capN) : text,
  }
}

// Guarded backfill for legacy transcript rows that predate always-on raw pointers. The raw
// file is append-only in fold order, and every [T] row is emitted in the same order as its
// tool result. We only enable the resolver when the prefix of raw tool records aligns 1:1
// with the transcript's tool rows AND every existing raw=<seq> pointer in that prefix agrees
// with the corresponding raw record. Newly added rows after the last raw record are ignored
// (they are in the protected current window and get their pointer from budgetPointers).
function rawBackfillResolver(rawDir, sid, transcript, cache) {
  try {
    if (!cache.bySeq) readRawEntry(rawDir, sid, -1, 1, cache)
    if (!cache.bySeq || !Array.isArray(cache.rows)) return null
    const rawTools = cache.rows.filter((r) => r?.msg?.role === 'tool' || r?.msg?.source?.kind === 'tool')
    if (rawTools.length === 0) return null
    const rawSeqs = rawTools.map((r) => Number(r.seq))
    if (rawSeqs.some((n) => !Number.isInteger(n) || n < 0) || new Set(rawSeqs).size !== rawSeqs.length) return null
    const lines = String(transcript ?? '').split('\n')
    // v1.10.81：任一持久化 [Tgroup] 工具组出现即停用 legacy 位置回填。工具组可能代表多条 [T]，
    // 旧的 1:1 位置证明不再成立；显式 raw=<seq> 指针由新的行/指针字段直接使用，不依赖本回填。
    if (lines.some((line) => line.startsWith('[Tgroup] '))) return null
    const toolIdxs = []
    const pointed = []
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('[T] ')) continue
      // Subagent relay rows are emitted as `[T] subagent | <id> | OK` followed by `[V] <text>`.
      // They are NOT tool results from raw/<sid>.jsonl and must never consume a raw tool slot in
      // the positional proof (otherwise every later row points at the wrong raw seq).
      if (/^\[T\] subagent \| [^|]+ \| OK$/.test(lines[i]) && String(lines[i + 1] ?? '').startsWith('[V] ')) continue
      toolIdxs.push(i)
      const parsed = parseTranscriptRow(lines[i])
      const rv = parsed?.fields?.raw
      pointed.push(typeof rv === 'string' && /^\d+$/.test(rv) ? rv : null)
    }
    if (toolIdxs.length < rawTools.length) return null
    let proof = 0
    for (let k = 0; k < rawTools.length; k++) {
      if (pointed[k] !== null) {
        if (pointed[k] !== String(rawSeqs[k])) return null
        proof += 1
      }
    }
    if (proof === 0) return null
    const map = new Map()
    for (let k = 0; k < rawTools.length; k++) if (pointed[k] === null) map.set(toolIdxs[k], rawSeqs[k])
    if (map.size === 0) return null
    return (_row, lineIndex) => map.get(lineIndex) ?? null
  } catch { return null }
}

function sidFromExec(exec) {
  const s = exec?.agent?.session ?? exec?.session ?? exec?.agent ?? null
  return s?.id ?? s?.sessionId ?? s?.goalId ?? s?.name ?? ''
}

const SELF_COMPACTION_IDS = new Set()
export function isSelfCompactionId(id) { return SELF_COMPACTION_IDS.has(String(id ?? '')) }

// 宿主 v4 日志要求 compaction/start.turn 等于“当时仍打开的 turn”（无打开 turn 才可为 null）。
// turn-end 触发的 fold 是异步的：压缩完成时下一轮可能已经 turn/start。调用方传 null 时
// 必须以**提交时刻**的会话事件为准回溯，否则会写出 turn:null + 开轮，重载时
// SessionFormatError: compaction/start does not match the open turn（真机 session-64963da1）。
export function openTurnOf(session) {
  try {
    const evs = session?.ownEvents?.() ?? session?.snapshotEvents?.() ?? session?.events ?? []
    if (!Array.isArray(evs)) return null
    for (let i = evs.length - 1; i >= 0; i--) {
      const e = evs[i]
      if (!e || typeof e.type !== 'string') continue
      if (e.type === 'turn/end') return null
      if (e.type === 'turn/start') {
        const n = Number(e.data?.turn)
        return Number.isFinite(n) ? n : null
      }
    }
  } catch { /* 观测/兼容：拿不到事件时保守按无开轮回退 */ }
  return null
}

// 折叠提交：走宿主的 compaction 协议，而不是裸 surfaceOp replace。
// 宿主的对话 UI 只把 append 来源当人类转录、把 replace 副本当模型专用；裸替换会让
// 用户眼前的助手正文消失。compaction 检查点被 UI 识别为“上下文已压缩”标记，
// 原始 append 消息仍留在人类转录里，模型侧只看到检查点 + 保留节点。
export function appendFoldCheckpoint(session, {
  transcript,
  shadowedSeqs,
  turn = null,
  shadowedBytes = 0,
  compactionId = randomUUID(),
  summaryText = null,
} = {}) {
  if (!session || typeof session.append !== 'function') throw new Error('appendFoldCheckpoint: session.append required')
  if (!Array.isArray(shadowedSeqs)) throw new Error('appendFoldCheckpoint: shadowedSeqs must be an array')
  if (shadowedSeqs.some((s) => !Number.isFinite(s))) throw new Error('appendFoldCheckpoint: non-finite shadowedSeqs')
  const rawSeqs = [...shadowedSeqs]
  const seqs = [...new Set(rawSeqs)]
  if (seqs.length === 0) throw new Error('appendFoldCheckpoint: shadowedSeqs required')
  if (seqs.length !== rawSeqs.length) throw new Error('appendFoldCheckpoint: duplicate shadowedSeqs')
  const text = String(transcript ?? '')
  const start = seqs[0]
  const end = seqs[seqs.length - 1]
  // v1.10.77：先验证再落盘。compaction/summary 一旦写入就不可撤销；
  // shadowedSeqs 必须逐项等于当前 surface 的 [start..end] 连续切片，否则在 compaction/start 之前拒绝。
  const surf = session?.surface?.nodes
  if (!Array.isArray(surf)) throw new Error('appendFoldCheckpoint: session.surface.nodes required for span preflight')
  const si = surf.indexOf(start)
  const ei = surf.indexOf(end)
  const expected = si >= 0 && ei >= si ? surf.slice(si, ei + 1) : null
  if (!expected || expected.length !== seqs.length || expected.some((s, i) => s !== seqs[i])) {
    throw new Error('appendFoldCheckpoint: shadowedSeqs is not an exact contiguous current surface span')
  }
  const lifecycleTurn = Number.isFinite(turn) ? turn : openTurnOf(session)
  const lifecycle = { compactionId, turn: lifecycleTurn }
  SELF_COMPACTION_IDS.add(compactionId)
  try {
    const startEvent = session.append('compaction/start', lifecycle)
    // 【0.1.42 · 会话级锁死修复】start 已落盘后，后面任何一步抛错都必须补一条 error-end：
    //   宿主 compaction-basic 的 assertCompactionInactive 见到未闭合 start 会抛
    //   "compaction already in progress"，于是该会话此后每次原生压缩都失败、上下文一路涨到硬上限，
    //   只能手改会话日志才能恢复。宿主自己的失败路径也是补 end({...lifecycle, error})。
    let closed = false
    const closeWithError = (err) => {
      if (closed) return
      closed = true
      try {
        session.append('compaction/end', { ...lifecycle, error: String(err?.message ?? err ?? 'fold-failed').slice(0, 300) })
      } catch { /* best-effort：补不上也不能再抛 */ }
    }
    try {
    const shadowedTokenCount = Math.max(1, Math.ceil((Number(shadowedBytes) > 0 ? Number(shadowedBytes) : text.length) / 4))
    const summary = summaryText ?? `规则折叠 ${seqs.length} 条历史（原文保留在会话日志，模型使用规则转录）。`
    const summaryEvent = session.append('compaction/summary', {
      compactionId,
      summary: [{ type: 'text', text: summary }],
      shadowedRange: { start, end },
      shadowedSeqs: seqs,
      shadowedTokenCount,
      provider: 'CONTEXTinjector',
      model: 'rule-fold',
    })
    const replacementEvent = session.append('user/message', {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      // kind 必须是宿主认识的 compact-checkpoint；plugin 字段留给 RCS 自己识别“这是自身转录”。
      source: { kind: 'compact-checkpoint', compactionId, plugin: 'CONTEXTinjector' },
    }, {
      surfaceOp: replaceOp(start, end),
      sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...seqs],
    })
    const endEvent = session.append('compaction/end', lifecycle)
    closed = true
    return {
      compactionId,
      turn: lifecycleTurn,
      startSeq: startEvent.seq,
      summarySeq: summaryEvent.seq,
      replaceSeq: replacementEvent.seq,
      endSeq: endEvent.seq,
      shadowedSeqs: seqs,
      shadowedTokenCount,
    }
    } catch (err) {
      closeWithError(err)
      throw err
    }
  } finally {
    SELF_COMPACTION_IDS.delete(compactionId)
  }
}

export function makeTranscriptExpandTool({ rawDir = RAW_DIR, indexDir = TGROUP_INDEX_DIR, lastFoldDir = LAST_FOLD_PER } = {}) {
  return {
    name: 'transcript_expand',
    description:
      '展开被折叠转录遮蔽的工具结果原文（只读）。' +
      '[T] 行尾的 raw=<seq> 就是这里的 seq（旧式单条）。' +
      '何时用：要判定某一步是否真的成功（行尾 OK/ERR 只是传输层，业务失败记作 FAIL(错误码)）、' +
      '需要精确的错误码/报错全文/文件内容/命令输出，或摘要太短不足以决策时，调它取原文，不要凭摘要猜。' +
      '何时不必用：小结果（<rawPtrMinBytes）里，失败行与提问答复的预览已内联在 [T] 行、成功的小回执无需正文；' +
      '当前轮与尚未折叠的步骤不在 raw 中，会返回 seq-not-in-raw（[T] 行里记作 PENDING，不是失败）——' +
      '那些内容仍在你的上下文里，不必查询。' +
      '[Tgroup] 行是工具组的派生整理：analysis 是不可信模型摘要，不是原始工具结果；raw 数组是该组全部成员 seq。' +
      '取工具组原文用 seqs:[...]（一次最多 24 个）或用 group:"tg1-…" 选中整组；大结果分页返回，按 nextCursor 继续，' +
      'offset/end/textTruncated 说明每成员是否为完整原文；不能把摘要当作原文或事实依据。',
    parameters: {
      type: 'object',
      properties: {
        seq: { type: 'integer', minimum: 0, description: 'Legacy single selector: raw=<seq> from a [T] row.' },
        seqs: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1, maxItems: 24, uniqueItems: true, description: 'Explicit [Tgroup] raw member seqs (multi paging mode).' },
        group: { type: 'string', pattern: '^tg1-[0-9a-f]{16}$', description: 'A [Tgroup] g handle; resolves its validated raw members when committed.' },
        cursor: { type: 'string', maxLength: 256, description: 'Opaque nextCursor from a previous seqs/group page.' },
        sid: { type: 'string', description: 'Session id; defaults to the current session.' },
        maxChars: { type: 'integer', minimum: 200, maximum: 20000, description: 'Legacy seq only: preview cap (default 4000).' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', properties: { ok: { type: 'boolean' }, text: { type: 'string' } }, additionalProperties: true },
      render(args, value) {
        if (value?.ok && Array.isArray(value.members)) {
          const lines = [`raw tool-group page: members=${value.members.length} chars=${value.pageChars ?? value.chars ?? 0} totalMembers=${value.totalMembers ?? value.members.length}${value.complete ? ' (complete)' : ' (more pages)'}${value.nextCursor ? ' nextCursor=' + value.nextCursor : ''}`]
          for (const m of value.members) {
            lines.push(`--- raw seq=${m.seq} offset=${m.offset} end=${m.end} totalChars=${m.totalChars}${m.textTruncated ? ' (more pages for this member)' : ''} sha256=${m.sha256}`)
            lines.push(m.text ?? '')
          }
          return [{ type: 'text', text: lines.join('\n') }]
        }
        if (value?.ok) {
          const head = `raw seq=${value.seq} bytes=${value.bytes}${value.truncated ? ' (truncated)' : ''}\n`
          return [{ type: 'text', text: head + value.text }]
        }
        return [{ type: 'text', text: JSON.stringify(value) }]
      },
    },
    timeoutMs: 10000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      try {
        if (!args || typeof args !== 'object') return { ok: false, error: 'bad-arguments' }
        const has = (k) => Object.prototype.hasOwnProperty.call(args, k) && args[k] !== undefined
        const hasSeq = has('seq'), hasSeqs = has('seqs'), hasGroup = has('group'), hasCursor = has('cursor'), hasMaxChars = has('maxChars')
        const sid = sanitizeSid(String(args?.sid || sidFromExec(exec) || '').replace(/^session-?/i, ''))
        if (!sid || sid === 'unknown') return { ok: false, error: 'no-session-scope' }
        if (hasSeq) {
          if (hasSeqs || hasGroup || hasCursor) return { ok: false, error: 'bad-arguments' }
          return readRawEntry(rawDir, sid, args.seq, args.maxChars)
        }
        if (hasSeqs === hasGroup) return { ok: false, error: 'bad-arguments' } // exactly one of seqs/group
        if (hasMaxChars) return { ok: false, error: 'bad-arguments' }
        const Tg = await import('./tgroup.mjs')
        const Rt = await import('./tgroup-runtime.mjs')
        let seqs = null, g = null
        if (hasGroup) {
          if (typeof args.group !== 'string' || !/^tg1-[0-9a-f]{16}$/.test(args.group)) return { ok: false, error: 'bad-group' }
          let lastFoldFull = ''
          try {
            const fp = join(lastFoldDir, sanitizeSid(sid) + '.json')
            const lf = JSON.parse(readFileSync(fp, 'utf8'))
            lastFoldFull = typeof lf?.full === 'string' ? lf.full : ''
          } catch { lastFoldFull = '' }
          const entry = Rt.readTgroupIndex(indexDir, sid, args.group, { lastFoldFull })
          if (!entry.ok) return { ok: false, error: entry.error || 'group-index-invalid' }
          g = entry.g
          seqs = entry.raw.slice()
        } else {
          const a = args.seqs
          if (!Array.isArray(a) || a.length < 1 || a.length > Tg.MULTI_MAX_SEQS_ARG) return { ok: false, error: 'bad-arguments' }
          const set = new Set()
          for (const v of a) {
            if (!Number.isSafeInteger(v) || v < 0) return { ok: false, error: 'bad-arguments' }
            if (set.has(v)) return { ok: false, error: 'bad-arguments' }
            set.add(v)
          }
          seqs = [...set].sort((x, y) => x - y)
        }
        if (hasCursor && (typeof args.cursor !== 'string' || !args.cursor || args.cursor.length > Tg.CURSOR_MAX_LEN)) return { ok: false, error: 'bad-cursor' }
        if (hasCursor) {
          // Validate cursor binding (sid + selector) before touching raw/membership so a cursor
          // from another session/selector is deterministically bad-cursor, never a partial read.
          const dec = Tg.decodeMultiCursor(args.cursor, { sid, seqs, g: g ?? null })
          if (!dec?.ok) return { ok: false, error: 'bad-cursor' }
        }
        const raw = Rt.loadRawRows(rawDir, sid)
        if (!raw.ok) return { ok: false, error: raw.error === 'no-raw-file' ? 'group-membership-unavailable' : 'raw-invalid' }
        const members = []
        for (const seq of seqs) {
          const rec = raw.bySeq.get(seq)
          if (!rec) return { ok: false, error: 'group-membership-unavailable' }
          if (!Rt.isRawToolMessage(rec.msg)) return { ok: false, error: 'raw-not-tool' }
          const text = rawMessageText(rec.msg)
          if (typeof text !== 'string' || text.length > Tg.MEMBER_MAX_CHARS) return { ok: false, error: 'member-too-large' }
          members.push({ seq, text })
        }
        const pg = Tg.paginateTgroupMembers({ sid, seqs, g: g ?? null, members, ...(hasCursor ? { cursor: args.cursor } : {}) })
        if (!pg?.ok) return { ok: false, error: pg?.error || 'pagination-failed' }
        return {
          ok: true, mode: hasGroup ? 'group' : 'seqs', sid, group: g,
          members: pg.members, pageChars: pg.chars, nextCursor: pg.nextCursor ?? null,
          complete: pg.complete === true, totalMembers: pg.totalMembers ?? seqs.length,
        }
      } catch { return { ok: false, error: 'expand-failed' } }
    },
  }
}

// 【注册诊断落盘 · v1.10.68】register 抛没抛错、进没进可见表，此前只进 console：
//   用户从 cmd 窗口启动 web 实例时没人留存那几行，2026-11-10 就卡在"插件明明 armed、
//   模型工具表里却没有 transcript_expand"上无从判断。状态同时写进
//   STATE_DIR/tools/transcript-expand.json，重启后直接读文件即可（不必再问控制台）。
// 【注册即被回收 · v1.10.71】cordis 的 ctx.effect(execute) 会**立即执行** execute，
//   并把它的返回值当作 disposer。所以写成 ctx.effect(() => { dispose?.() }) 等于
//   "注册完立刻注销"：register 不抛错、日志照打，工具却永远进不了可见表
//   （真机：tools.get('transcript_expand') 恒 false，补挂 9 次都一样）。
//   隔离实测（tests/probe-effect-dispose.mjs）：naive 写法 registered=false，
//   generator 写法 registered=true。持有 disposer 只有一个正确形状：
//   ctx.effect(function* () { yield () => dispose() })。
function holdToolRegistration(effectCtx, disposer, label) {
  if (typeof disposer !== 'function') return
  try {
    if (typeof effectCtx?.effect === 'function') {
      effectCtx.effect(function* () { yield () => { try { disposer() } catch { /* ignore */ } } }, label)
    } else if (typeof effectCtx?.on === 'function') {
      effectCtx.on('dispose', () => { try { disposer() } catch { /* ignore */ } })
    }
  } catch { /* 持有失败不影响工具本身 */ }
}

const TOOL_STATUS_DIR = join(STATE_DIR, 'tools')
const TOOL_STATUS_FILE = join(TOOL_STATUS_DIR, 'transcript-expand.json')
let TRANSCRIPT_EXPAND_STATUS = {
  tool: 'transcript_expand',
  state: 'not-attempted',
  at: null,
}
function recordTranscriptExpandStatus(patch) {
  TRANSCRIPT_EXPAND_STATUS = {
    ...TRANSCRIPT_EXPAND_STATUS,
    ...patch,
    pluginVersion: String(PLUGIN_VERSION).split(' ')[0],
    at: new Date().toISOString(),
  }
  try {
    mkdirSync(TOOL_STATUS_DIR, { recursive: true })
    writeFileSync(TOOL_STATUS_FILE, JSON.stringify(TRANSCRIPT_EXPAND_STATUS, null, 2), 'utf8')
  } catch { /* 诊断写不进去不影响工具本身 */ }
}

export default {
  name: 'CONTEXTinjector',
  // 【根因 · v1.10.69】必须声明 inject: ['tools']，让插件在 tools 服务就绪后才 apply。
  //   此前用 ctx.inject(['tools'], cb) 延迟挂载：cb 里 register 成功、日志也打了 armed，
  //   但那个回调上下文是一次性的（fork），注册随其作用域结束被回收 —— 真机证据：
  //   state-compiler/tools/transcript-expand.json 里 state=registered 而
  //   tools/change 复检 visible=NO (registry n=92)。memory.mjs 的 memory_* 一直可见，
  //   差别就在它写了 inject: ['tools'] 并在 apply 里同步 ctx.tools.register()。
  inject: ['tools'],
  apply(ctx) {
    console.log(`[CONTEXTinjector] armed (${PLUGIN_VERSION}; threshold=${THRESHOLD}%; out=${OUT_FILE || '-'}; stateDir=${STATE_DIR})`)
    // raw 回取工具：让 [T] 的 raw=<seq> 可展开为被遮蔽原文（只读）。
    // tools 是可选宿主服务，必须走 ctx.inject 延迟挂载；直接 ctx.get('tools') 在服务尚未
    // 注入时会被 cordis 拒绝（实测 “cannot get property "tools" without inject”）。
    const probeVisible = (tools) => {
      // 只读回读：全局视图里在不在。注意"全局可见"≠"模型可见"（作用域限制/执行器选择
      // 都能再遮一层），所以这是下限证据，不是结论。
      try {
        const defs = typeof tools.definitions === 'function' ? tools.definitions() : null
        if (!Array.isArray(defs)) return { visible: 'unknown', registry: -1 }
        const all = defs.map((d) => String(d?.name ?? '')).sort()
        let resolved = null
        try { resolved = typeof tools.get === 'function' ? !!tools.get('transcript_expand') : null } catch { resolved = 'get-failed' }
        return {
          visible: all.includes('transcript_expand') ? 'yes' : 'NO',
          resolved,
          registry: defs.length,
          // 诊断：把当次可见名字写进状态文件，便于判断是"整类工具被换掉"还是"只丢我们一个"。
          sample: all.filter((n) => /transcript|memory_|pwsh|read/.test(n)).slice(0, 12),
          hasTranscript: all.some((n) => n.includes('transcript')),
        }
      } catch (err) {
        return { visible: 'probe-failed:' + String(err?.message ?? err).slice(0, 80), registry: -1 }
      }
    }
    const armTranscriptExpand = (toolsCtx) => {
      try {
        const tools = toolsCtx?.tools ?? (typeof toolsCtx?.get === 'function' ? toolsCtx.get('tools') : null)
        if (tools && typeof tools.register === 'function') {
          const dispose = tools.register(makeTranscriptExpandTool())
          const probe = probeVisible(tools)
          recordTranscriptExpandStatus({ state: 'registered', ...probe, via: 'ctx.inject' })
          console.log(`[CONTEXTinjector] transcript_expand armed (raw seq lookup); visible=${probe.visible} (registry n=${probe.registry})`)
          if (probe.visible === 'NO') console.error('[CONTEXTinjector] transcript_expand registered but NOT in the visible registry — models cannot call it')
          // tools/change 后再回读一次：别的插件注册/限制可能改变可见性，落盘留痕。
          try {
            if (typeof toolsCtx.on === 'function') toolsCtx.on('tools/change', () => {
              try { recordTranscriptExpandStatus({ state: 'registered', ...probeVisible(tools), via: 'tools/change' }) } catch { /* ignore */ }
            })
          } catch { /* 事件挂不上不影响工具 */ }
          try { if (typeof toolsCtx.effect === 'function') holdToolRegistration(toolsCtx, dispose, 'ctx.inject') } catch { /* ignore */ }
        } else {
          recordTranscriptExpandStatus({ state: 'tools-service-absent', via: 'ctx.inject' })
          console.log('[CONTEXTinjector] transcript_expand unavailable: tools service absent')
        }
      } catch (err) {
        const message = String(err?.message ?? err)
        recordTranscriptExpandStatus({ state: 'register-failed', error: message, via: 'ctx.inject' })
        console.error('[CONTEXTinjector] transcript_expand registration failed:', message)
      }
    }
    // 补挂器（自愈）：在 apply 作用域里声明，供 tools/change 与 pre-step 共同调用。
    let ensureTranscriptExpandRegistered = () => {}
    // 【活取服务 · v1.10.71】不要把 tools 实例闭包住：宿主重启服务 fiber 后是新实例，
    //   往旧实例上补挂多少次都不会出现在模型看到的表里（真机 rearmCount=21 次全 NO）。
    const resolveTools = () => {
      try { const t = ctx.tools; if (t && typeof t.register === 'function') return t } catch { /* 未注入 */ }
      try { const t = typeof ctx.get === 'function' ? ctx.get('tools') : null; if (t && typeof t.register === 'function') return t } catch { /* ignore */ }
      return null
    }
    try {
      // 优先走 ctx.tools 直挂（与 memory.mjs 等已证明可见的插件同一条路径）；
      // tools 尚未注入时 cordis 会拒绝 get，再退回 ctx.inject 延迟挂载。
      let armedDirectly = false
      try {
        const tools = resolveTools()
        if (tools) {
          const dispose = tools.register(makeTranscriptExpandTool())
          const probe = probeVisible(tools)
          recordTranscriptExpandStatus({ state: 'registered', ...probe, via: 'ctx.tools' })
          console.log(`[CONTEXTinjector] transcript_expand armed via ctx.tools; visible=${probe.visible} (registry n=${probe.registry})`)
          if (probe.visible === 'NO') console.error('[CONTEXTinjector] transcript_expand registered but NOT in the visible registry — models cannot call it')
          try {
            if (typeof ctx.on === 'function') ctx.on('tools/change', () => {
              try { recordTranscriptExpandStatus({ state: 'registered', ...probeVisible(resolveTools() ?? tools), via: 'tools/change' }) } catch { /* ignore */ }
            })
          } catch { /* 事件挂不上不影响工具 */ }
          armedDirectly = true
          // 【自愈重挂 · v1.10.69e / v1.10.71】每次补挂都**活取**服务实例，
          //   并以"可见表里有没有"（而不是"register 有没有抛错"）为判据。
          let rearmCount = 0
          ensureTranscriptExpandRegistered = (why) => {
            try {
              if (rearmCount > 20) return
              const live = resolveTools()
              if (!live) return
              const seen = typeof live.get === 'function' ? live.get('transcript_expand') : undefined
              if (seen) return
              rearmCount += 1
              const d = live.register(makeTranscriptExpandTool())
              holdToolRegistration(ctx, d, 'transcript_expand')
              recordTranscriptExpandStatus({ state: 're-registered', ...probeVisible(live), via: why, rearmCount })
              console.log(`[CONTEXTinjector] transcript_expand re-registered (${why}) #${rearmCount}`)
            } catch (err) {
              recordTranscriptExpandStatus({ state: 're-register-failed', error: String(err?.message ?? err), via: why, rearmCount })
            }
          }
          // 【延时补挂 · v1.10.69f】启动早期注册可能被随后的层重建冲掉：启动后
          //   2s/5s/10s 各复查一次（此时已是修好的持有形，正常情况下第一次就够）。
          for (const delayMs of [2000, 5000, 10000]) {
            try { const t = setTimeout(() => { try { ensureTranscriptExpandRegistered('timer+' + delayMs) } catch { /* ignore */ } }, delayMs); t.unref?.() } catch { /* ignore */ }
          }
          holdToolRegistration(ctx, dispose, 'ctx.tools')
        }
      } catch { /* tools 未注入：走下面的 inject 路径 */ }
      if (!armedDirectly) {
        if (typeof ctx.inject === 'function') ctx.inject(['tools'], armTranscriptExpand)
        else armTranscriptExpand(ctx)
      }
    } catch (err) {
      const message = String(err?.message ?? err)
      recordTranscriptExpandStatus({ state: 'register-failed', error: message, via: 'ctx.inject-arm' })
      console.error('[CONTEXTinjector] transcript_expand registration failed:', message)
    }
    // 诊断行显示**生效值**而非原始字段（2026-09-10 默认翻转后，旧文案会谎报 "default OFF"）
    const _kiCtrl = readControl()
    const _kiEff = keepInjectOn('control', _kiCtrl)
    console.log(`[CONTEXTinjector] keepInject(v1.6): env=${KEEP_INJECT_ENV ?? '-'} control=${_kiCtrl?.keepInject ?? '-'} ⇒ ${_kiEff ? 'ON（避让 DSH 注入节点 ⇒ 快照零补发）' : 'OFF（v1.5 路径：会遮蔽注入节点 ⇒ DSH 每轮补发快照）'} [默认 ON；env=0 或 control.keepInject=false 可关闭]`)
    console.log(`[CONTEXTinjector] gate priority: test=${TEST_ROUND ? 1 : 0} env=${ENABLED ? 1 : 0} else ${CONTROL_FILE} whitelist (default OFF)`)
    // #6 折叠时机：**不缓存生效值**——与本模块其它 control 项（keepInject/condenseMinBytes/prompts）同规矩，
    //   每次触发现读 control.json，改档无需重启（生效值的时点在这里无法断言 gate，故不谎报 ON/OFF）。
    console.log(`[CONTEXTinjector] fold timing(#6): turn-end(唯一后台折叠触发点，缺省 ON) + pre-step(仅 join，超时 ${FOLD_JOIN_TIMEOUT_MS}ms) | env DSH_CONTEXTINJECTOR_FOLD_AT_TURN_END=${FOLD_AT_TURN_END_ENV ?? '-'} / DSH_CONTEXTINJECTOR_FOLD_JOIN_MS=${process.env.DSH_CONTEXTINJECTOR_FOLD_JOIN_MS ?? '-'} | control.foldAtTurnEnd=false / env=0 ⇒ 不折（应急闸） | control.foldJoinTimeoutMs 热读`)
    const ctrl0 = readControl()
    console.log(`[CONTEXTinjector] condense modes removed (v1.10.80): legacy single/double/env/sessionModes are ignored; whitelist eligibility alone gates lossless tool-fold; rawDir=${RAW_DIR}`)
    // v1.8 浓缩模型通道自检（软取，不影响装载）：无 llm 服务时 single/double 自动回退无损折叠
    const forced0 = ctrl0?.condenseProvider && ctrl0?.condenseModel ? `${ctrl0.condenseProvider}/${ctrl0.condenseModel}` : '-'
    const logCondenseModel = (llmNow) => {
      console.log(`[CONTEXTinjector] condense model(v1.8): llm-service=${llmNow ? 'available' : 'ABSENT'} route=${forced0 === '-' ? 'follow-session' : forced0} ollama-direct=${LOSSY_OLLAMA ? 'on' : 'off'}`)
    }
    const llm0 = llmOf(ctx)
    if (llm0) logCondenseModel(llm0)
    else {
      // 0.2.1 起 llm 服务可能在本插件 apply 之后才挂载：1s 后复查，避免把"尚未挂载"误报成 ABSENT。
      // 运行时每次折叠仍会重新 llmOf(ctx)（见 resolveCondenseRoute），此处只影响诊断行。
      const t = setTimeout(() => { try { logCondenseModel(llmOf(ctx)) } catch { /* best-effort */ } }, 1000)
      if (typeof t?.unref === 'function') t.unref()
    }
    // 注意：不再提前 return——钩子始终注册，启停由运行时门控逐 step 判定（支持 WebUI 开关/session 白名单，无需重启）

    // 折叠状态必须按会话隔离：真实 WebUI 一个进程同时服务多个会话，
    // 进程级单例会把某会话的 foldText 接进另一会话的转录（触发不稳定 + 伪历史）。
    const sessionStates = new Map() // sid -> { foldSeq, foldText, foldRound, foldedOnce, segCount, lastSegSeq }
    function stateOf(sid) {
      const key = sid ?? '__unknown__'
      let s = sessionStates.get(key)
      // segCount/lastSegSeq（v1.10.13 多段转录）：段号与上一段起点 seq（段头据此编号、标明承接关系）
      if (!s) { s = { foldSeq: -1, foldText: '', foldRound: 0, foldedOnce: false, segCount: 0, lastSegSeq: -1, compactionId: null, cumRawBytes: 0, vol: 1, freshVolume: false, resumeAfterSeq: -1, sealEpoch: 0 }; sessionStates.set(key, s) }
      return s
    }

    // ── 折叠主体（turn/end 后台任务；TEST_ROUND 回归通道也会直接调用）───────────────
    // 边界计算（closedPrefixEnd）/ 注入避让（keepInject）/ pairSplitIds 跨界守卫 /
    // extreason 转录 / 浓缩调用都收在这里。返回 {folded, reason, ...}。
    // ⚠ 契约：本函数**绝不抛**（内部已 try/catch），调用方无需再包一层；**不调用** next()。
    //
    // 【在飞标记生命周期收口】外层 foldAttempt 只做一件事：入口写标记、finally 删标记，然后转交 foldBody。
    //   放这里则任何调用点、任何提前 return / 抛错 / 被 abort 都自动覆盖，调用方无需（也**不得**）自己写删。
    //   标记始终是 best-effort：enterFoldInflight / exitFoldInflight 内部全 try/catch，绝不影响折叠本身。
    async function foldAttempt(args) {
      enterFoldInflight(args) // 入口即"压缩中"：含真实 trigger / step / startedAt
      try {
        return await foldBody(args)
      } catch (err) {
        // 【v1.10.7（协作 r9 ★必须-4 建议）】foldBody 抛错过去**只经 finally 冒泡**：既不落痕，又让两个
        //   轮末折整体停摆——v1.10.5 的 TDZ 正是这样让折叠静默死掉。
        //   现在一律记账并降级为"本次不折"，绝不静默：reason=error 且带 err 文本。
        const msg = String(err?.message ?? err)
        console.error(`[contextinjector] fold-attempt-error trigger=${args?.trigger ?? '-'} sid=${args?.sid ?? '-'} err=${msg}`)
        // ★必须-9（协作 r11）：log() 在不配 OUT_FILE 时是空操作，故异常降级必须另落**可审计文件**。
        try {
          const errDir = join(STATE_DIR, '.ctxinjector', 'fold-errors')
          mkdirSync(errDir, { recursive: true })
          appendFileSync(join(errDir, sanitizeSid(String(args?.sid ?? 'unknown').replace(/^session-?/i, '')) + '.jsonl'), JSON.stringify({ t: Date.now(), trigger: args?.trigger ?? null, sid: args?.sid ?? null, step: args?.stepNo ?? null, err: msg }) + '\n', 'utf8')
        } catch { /* ignore */ }
        try { log('fold-attempt-error', { trigger: args?.trigger ?? null, sid: args?.sid ?? null, err: msg }) } catch { /* ignore */ }
        return { folded: false, reason: 'error', error: msg }
      } finally {
        exitFoldInflight(args?.sid) // 成功 / 失败 / 提前 return / 异常：一律在这里熄灭
      }
    }
    // 折叠主体（语义与旧 foldAttempt 逐字一致，仅改名以免与上面那层混）
    async function foldBody({ session, surface, sid, ctrl, gate, stepNo, turn, claimed, trigger }) {
  // 仅测试：让 harness 能走一次真实异常路径（验证 ★必须-9 的错误账本确实落盘）
  if (process.env.DSH_CONTEXTINJECTOR_THROW_TEST === '1') throw new Error('harness-injected-fold-error')
      const st = stateOf(sid)
      // v1.10 重启续传：本进程首见该会话且未折叠过 → 尝试从 surface 的自身折叠节点回填状态
      if (gate !== 'off' && st.foldText === '' && st.seedChecked !== true) {
        st.seedChecked = true
        seedFoldState(session, surface, st, sid, ctrl?.segments === true)
      }
      // 【v1.10.6（协作 r7 §1 纠正）】本次折叠**前**的转录累计行数——必须
      //   ① 在 `st` 取到之后（此前引用 foldText 会落进 TDZ：`let foldText` 在下方几行才声明，
      //      抛 ReferenceError，而 node --check 只查语法、抓不到这类运行时错误；foldAttempt 只有
      //      finally 没有 catch ⇒ 异常冒泡 ⇒ **每一次折叠都会死**，轮末折整体停摆）；
      //   ② 在 seedFoldState **之后**（seed 会改写 st.foldText；回填后的值才是本次折叠据以增量的基线，
      //      也才满足"foldText 是每会话单调前缀状态"的语义）；权威来源是 `st.foldText` 而不是局部 `foldText`。
      const cumLinesBeforeEntry = st.foldText === '' ? 0 : st.foldText.split('\n').length
      // handler 局部副本：每次触发从该会话状态载入；折叠成功后写回（多会话不串扰）
      let foldSeq = st.foldSeq, foldText = stripSnapshotRows(st.foldText), foldRound = st.foldRound, foldedOnce = st.foldedOnce
      let transcriptBudget = null // 本折预算审计；只有成功提交后才写入 fold-index/last-fold
      // 【v1.10.75】在飞期间发生过原生压缩（封存/换卷）⇒ 本次折叠的遮蔽区间与基线都已过期：
      //   提交会写出指向已被宿主总结掉的 seq 的 replace，或把旧卷拼回去。记下 epoch，提交前比对。
      const sealEpochAtEntry = Number(st.sealEpoch) || 0
      if (TEST_ROUND && foldedOnce) return { folded: false, reason: 'test-once' } // 回归模式单次折叠（实证 P/S 同语义）

      // —— round 边界（或回归模式闭合前缀）：把已闭合前缀折叠为转录消息 ——
      const nodes = [...surface.nodes] // surface.nodes = seq 列表
      const entries = nodes.map((seq) => {
        const rawEvent = evAt(session, seq)
        let msg = session.deriveEventMessage(rawEvent)
        // v1.10.81：真实宿主 deriveEventMessage 对空 content 的 system/developer/assistant
        // 返回 null（dsh-session/src/surface.ts:135-142），但该节点仍占 surface 位置。
        // 若不保留分类哨兵，shadowedSeqs 会漏掉中间 seq，整段 replace 被 preflight 拒绝
        // （2b68a121 真实空 system-prompt retire 的根因）。这里仅当原始消息本身严格为空时
        // 使用原始消息作哨兵：不冒充派生模型消息，转录不产行；system/developer 仍过屏障。
        if (msg === null || msg === undefined) {
          const rawMsg = rawEvent?.data?.message
          const expectedRole = rawEvent?.type === 'system/message' ? 'system'
            : (rawEvent?.type === 'developer/message' ? 'developer'
              : (rawEvent?.type === 'assistant/message' ? 'assistant' : null))
          if (expectedRole && rawMsg && typeof rawMsg === 'object' && rawMsg.role === expectedRole
            && Array.isArray(rawMsg.content) && rawMsg.content.length === 0) {
            msg = rawMsg
          }
        }
        return { seq, msg: msg ?? null }
      })
      // 【v1.10.17】中止一轮会留下"悬空 tool-call"（call 在 surface、结果永不到来）。旧行为把它当未闭合
      //   ⇒ 该轮及其后所有内容都进不了遮蔽集 ⇒ **整个会话的折叠冻结**（真机复现 + abort-turn.test 第 3 例：
      //   用户报"终止过 AI 输出，再发消息，这一轮的大段输出也不压缩了"）。
      //   现按"该轮是否已结束（其后有 turn/end）"判定：已结束 ⇒ 结果确定不会来 ⇒ 允许跨越；
      //   仍在飞 ⇒ 保持保守（结果晚到就成孤儿 tool-result，会 INVALID_REQUEST —— v1.6 的事故）。
      const deadCalls = collectDeadCalls(entries, session)
      let end = closedPrefixEnd(entries.map((e) => e.msg), { deadCalls })
      if (end < 0) return { folded: false, reason: 'no-closed-prefix' } // 尚无闭合前缀（首轮未产生 assistant↔tool 闭合），留给下一轮
      // 【当前轮保护】仍在飞的那一轮不进遮蔽集（否则表面尾部会变成 user 角色的转录 ⇒ 宿主再跑一步 ⇒ 重复回答）。
      // 轮末（turn/end）触发时，刚结束的轮已带 turn/end 事件 ⇒ 允许折叠；唯一的生产触发点就是它。
      {
        const clamped = openRoundClampEnd(entries, session, end)
        if (clamped !== end) {
          console.log(`[contextinjector] fold-clamped-to-open-round trigger=${trigger} step=${stepNo} sid=${sid} end=${end}→${clamped} (当前轮仍在飞，本轮不折它)`)
          end = clamped
          if (end < 0) return { folded: false, reason: 'open-round' }
        }
      }
      const callsIdx = callIndexFromEvents(session) // 漂移 #11：一次建索引，head 补录与增量共用
      const ki = keepInjectOn(gate, ctrl) // v1.6 注入节点避让：快照始终在场 → 零 policy 补发
      // 遮蔽区间排除末端注入型节点（最新 runtime/policy 快照保留在 surface）——保转录纯度；
      // v1.6（ki）用精确判定（自身转录消息可遮蔽、只剔 DSH 注入）；v1.5 兼容用旧语义（任何 plugin user）
      // v1.10.77：单段模式必须把旧自身转录节点一并替换；否则旧段留在 surface，
      // 新转录又包含旧全文 ⇒ 同一份历史在真实请求里出现两遍（segments=true 迁移后首折即可复现）。
      // keepInject 的分段保留布局只用于多段/standalone；单段改为整段合并。
      const segmentsConfigured = !!(ctrl && ctrl.segments === true)
      let segmentsOn = segmentsConfigured
      let preserveInjectLayout = segmentsConfigured || ctrl?.standalone === true
      const injTest = ki ? isDshInjected : isInjectedUser
      while (end >= 0 && injTest(entries[end].msg)) end -= 1
      if (end < 0) return { folded: false, reason: 'tail-injected' }

      // 【v1.10.74 · 宿主检查点是压缩边界】`kind='compact-checkpoint'` 且没有 plugin 标识的消息是
      //   DSH 原生压缩写下的前文总结。转录分型把它记作 opaque（不产行），所以一旦被折进遮蔽区，
      //   它的正文就从模型视野里消失（实测：原生压缩后第一折把 summary 吞掉、上下文里只剩新一行的 [U]/[A]）。
      //   故折叠**从它之后**开始，它自己永远留在表面；紧随其后的新轮照常折叠。
      //   判据用**位置**（开头的连续段）而不是 seq：surface 顺序才是权威，seq 只用于记账。
      //   【v1.10.75】边界不一定在开头：原生保留窗口若正好落在插件旧卷之后，检查点会出现在表面中段。
      //     位置仍是权威 —— 取**最后一条**宿主检查点之后，它自己永不进遮蔽区。
      let leadCut = 0
      {
        let i = 0
        while (i < entries.length && (!entries[i].msg || isSystemNode(entries[i].msg))) i += 1
        while (i < entries.length && isHostCheckpointMsg(entries[i].msg)) i += 1
        leadCut = i
        for (let j = entries.length - 1; j >= 0; j--) {
          if (entries[j].msg && isHostCheckpointMsg(entries[j].msg)) { if (j + 1 > leadCut) leadCut = j + 1; break }
        }
      }
      // 【v1.10.75 · 新卷】封存后的第一次折叠：边界之前的内容（宿主总结 + 已封存卷）一律不碰。
      //   已封存卷若仍留在表面（它在摘要边界之后、没被总结掉），就**原地冻结**：不遮蔽、不重转录，
      //   新卷从它之后缀增 —— 这正是"封存这之前的 LOG 表，从边界开始缀增"。
      const freshVol = st.freshVolume === true
      if (freshVol) {
        // 单段：新卷从 leadCut 已定位的宿主/系统边界之后开始，绝不再用 lastOwn 后移。
        // 若保留窗口混有已封存旧 RCS checkpoint 及其前面的原始消息，后移会在首折留下冻结节点，
        // 第二折整段合并时又因旧 foldSeq 不转录而永久丢失。旧 sealed own 随本次 replace 移除，
        // 但 self 不转录 ⇒ 不会把已封存旧卷重新灌回上下文；前面的 retained 原始消息照常转录。
        if (preserveInjectLayout) {
          let lastOwn = -1
          for (let i = 0; i < entries.length; i++) if (entries[i].msg && isOwnTranscript(entries[i].msg)) lastOwn = i
          if (lastOwn + 1 > leadCut) leadCut = lastOwn + 1
        }
        // 多段/standalone：注入节点保留在表面，新段从最后一条注入之后缀增。
        // 单段整段合并：注入节点不得把起点推到最后一条注入之后，否则原生压缩后保留窗口里
        // 位于注入之前/之间的原始消息会在首折后留在表面、下一折被整体替换却未进入转录而丢失。
        // 单段模式从宿主/系统边界之后整体折叠；runtime/skill 快照不被转录但可被替换。
      if (preserveInjectLayout) {
        for (let i = leadCut; i < entries.length; i++) if (entries[i].msg && injTest(entries[i].msg)) leadCut = i + 1
      }
      if (leadCut > end) return { folded: false, reason: 'sealed-tail' } // 边界之后还没有可折的闭合前缀
      }

      // v1.10.91 (DSH 0.4.x): keep the final assistant reply on the surface so the
      // host can still find an answered range for native compaction. Only a plain
      // final reply (no tool-call blocks) is left out; its text is transcribed on
      // the following fold, so no content is lost or duplicated.
      if (end >= 0 && alphaHostAssistantTailGuard()) {
        const tailMsg = entries[end]?.msg
        const tailBlocks = blocksOf(tailMsg)
        if (tailMsg && tailMsg.role === 'assistant'
          && !tailBlocks.some((b) => b && b.type === 'tool-call')
          && tailBlocks.some((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim())) {
          const tailCut = end - 1
          if (tailCut >= leadCut) {
            end = tailCut
          }
        }
      }

      // v1.10.78：旧多段布局（多个自身 checkpoint 与从未被转录的原始消息交错）不能在新
      // segments=false 配置下直接整段重写：那样 shadowed 含旧原始消息，而增量只收 seq>foldSeq，
      // 会被下面的 fresh-baseline-uncovered 永久拒折（e6e5bad9/c11f1a4a/bce62ab9 实测）。
      // 无法证明整份旧原料已并入基线时，保持旧版增量分段语义：旧段与原始间隙原样不动，
      // 只把最后一条自身/注入边界之后的新增消息折成一个新的增量 checkpoint。不丢内容、不重复。
      let legacySegmented = false
      if (!segmentsOn && !preserveInjectLayout && foldText !== '' && !freshVol && st.legacyDedupe !== true) {
        const candidates = entries.slice(leadCut, end + 1)
        const ownCount = candidates.filter((e) => e.msg && isOwnTranscript(e.msg)).length
        const uncovered = candidates.find((e) => e.msg && e.seq <= foldSeq && !isOwnTranscript(e.msg) && !isDshInjected(e.msg))
        if (ownCount > 1 && uncovered) {
          legacySegmented = true
          segmentsOn = true
          preserveInjectLayout = true
          try { log('fold-legacy-segments', { sid, trigger, step: stepNo, turn, ownCount, uncoveredSeq: uncovered.seq }) } catch { /* ignore */ }
          console.log(`[contextinjector] fold-legacy-segments trigger=${trigger} step=${stepNo} sid=${sid} own=${ownCount} uncoveredSeq=${uncovered.seq}（旧多段布局+原始间隙 ⇒ 保持增量分段，不整段重写）`)
        }
      }
      // v1.10.81：任何仍无法解释的 null-entry 落在替换跨度内 ⇒ 拒绝折叠；绝不让
      // 空节点被 filter 掉造成 shadowedSeqs/实际 span 缺口（68bca334 的教训）。
      const nullInSpan = entries.slice(leadCut, end + 1).find((e) => e.msg === null)
      if (nullInSpan) {
        try { log('fold-skip', { trigger, step: stepNo, turn, sid, reason: 'non-derived-surface-node', seq: nullInSpan.seq }) } catch { /* ignore */ }
        console.log(`[contextinjector] fold-skip trigger=${trigger} step=${stepNo} sid=${sid} reason=non-derived-surface-node seq=${nullInSpan.seq}（无法派生的空 surface 节点位于跨度内，安全拒折）`)
        return { folded: false, reason: 'non-derived-surface-node', seq: nullInSpan.seq }
      }
      // v1.10.79：结构化 system-prompt delta 允许随跨度完整覆盖（不能在过滤后留下 seq 缺口；
      // 68bca334 的坏 summary 正是过滤 system 节点却仍用首尾构造 replace 跨度）。
      let shadowed = entries.slice(leadCut, end + 1).filter((e) => e.msg !== null && (!isSystemNode(e.msg) || isSystemPromptDelta(e.msg) || isEmptySystemPromptRetire(e.msg)))
      // 轮号状态必须在 head 转录**之前**建立：head（首轮 user）先占 [ROUND] 1，增量行随后续号。
      // 【v1.10.75】新卷的 n = 继承来的 foldRound（封存时的最后轮号）⇒ 首条新行 = foldRound+1，不重头从 1。
      const roundState = { n: foldRound }
      let headRows = []
      let headSeqs = []
      let headEntries = [] // v1.10.13：head 原始节点（多段转录下 head 也要被遮蔽，需要它们的原始字节计量）
      if (ki && preserveInjectLayout) {
        // 遮蔽候选截断在"最后一个 DSH 注入节点之后"：注入节点保持原位 seq（永不遮蔽），
        // 只遮蔽其后普通节点（含自身旧转录消息）→ runtime 快照始终在场 → DSH 不补发。
        // 首个 runtime 注入通常紧跟首条 user；修复后 DSH 不再新增注入 → 截断起点跨轮稳定，
        // 遮蔽内容 ≈ 几乎全部历史。
        // 【v1.10.1 修复】被截掉的那段（注入**之前**的普通节点 = 首条 user）过去既不被遮蔽、也不被
        //   转录 ⇒ 转录从第 2 轮起（面板显示 ROUND 1 = 第二条消息）。现按 foldHeadTranscript 的契约
        //   在首次折叠时"只转录不遮蔽"补录一次；注入节点本身仍绝不进 head/tail（keepInject 不变）。
        //   【v1.10.75】新卷不做 head 补录：卷的起点是原生摘要边界，之前的内容已由宿主总结覆盖，
        //   补录会把它再抄一遍（并且 head 的 tail 切法会把宿主检查点圈进遮蔽区）。
        const ht = freshVol
          ? { head: [], tail: shadowed, hadInject: false, rows: [] }
          : foldHeadTranscript(shadowed, foldText !== '', roundState, { structured: ctrl?.toolfoldStructured === true, calls: callsIdx, rawPtrMinBytes: rawPtrMinBytesOf(ctrl), budgetPointers: transcriptBudgetBytesOf(ctrl) > 0 })
        headRows = ht.rows
        headSeqs = ht.head.map((e) => e.seq)
        headEntries = ht.head
        if (ht.hadInject) {
          shadowed = ht.tail
          if (shadowed.length === 0) return { folded: false, reason: 'nothing-after-inject' } // 注入之后无普通节点可折（留给下一轮）
        }
      }
      // 【v1.10.14 · 多段转录（control.segments，默认关）】segmentsOn 已在注入布局判定处读出。
      // 增量集合 = "上次折叠之后要转录的节点"：
      //   单段（默认）：按 seq 判（`seq > foldSeq`）—— 旧转录节点的事件 seq 在日志**尾部**，
      //     必然被圈进来；旧行为正需要如此（它会被本次 replace 覆盖成"旧文本+新行"的累加转录）。
      //   多段（segments）：**必须按位置判**（"最后一个自身段节点之后"）。原因（真机实测事故，见下）：
      //     段节点若被圈进增量，本次 replace 就会**把上一段整段吃掉**。
      //     【真机证据 2026-09-10 session-215290cd，包 0.1.9】折叠 1 落两段（head@7 + 段1@9），
      //     段 1 的事件 seq = 74（日志尾部）；折叠 2 的增量 `seq > foldSeq(9)` ⇒ 圈进了 74，
      //     replace 区间 = [74..139] ⇒ 段 1 从 surface 消失 ⇒ 表面只剩 head+段2（760B），
      //     而 foldText = head+段1+段2（1192B）⇒ 漂移守卫连拒四次（fold-errors: ownBytes=760 foldBytes=1192），
      //     该会话折叠停摆。⇒ 判据必须是**位置**，不是 seq。
      // 单段新卷（foldText=''）：新卷起点由 leadCut 决定，必须把整个被替换区都转录；
      // 不能再用旧卷的 foldSeq/resumeAfterSeq 过滤——原生摘要端之后、旧 RCS 封存边界之前的原始消息
      // 会被替换却未转录而消失。多段/standalone 仍按 seq/最后自身段位置处理。
      let incremental = shadowed.filter((e) => e.seq > foldSeq) // 单调在场：只转录上次折叠后的新节点
      if (freshVol && !preserveInjectLayout) {
        // 单段新卷：foldText 为空（无活跃旧卷）时，从宿主边界起的整个替换区都是新卷原料；
        // 有活跃自身基线时仍以 foldSeq 为界，避免把已并入 foldText 的旧内容重复转录。
        incremental = foldText === '' ? [...shadowed] : shadowed.filter((e) => e.seq > foldSeq)
      }
      // 任何单段提交（不限 freshVol）：替换会覆盖整个 shadowed，而转录只取 seq > foldSeq 的新节点。
      // 若活跃基线之前还存在未被基线涵括的普通消息（例如旧缺陷留下的 retained raw 在 active B 之前，
      // 或 native 保留窗口中的旧 sealed own 与 raw 交错），不能一边整段替换一边不转录。
      // 无法证明它们已并入 foldText 时安全拒折，保持 surface 原样；正常新代码路径不会产生该形状。
      if (!preserveInjectLayout && foldText !== '') {
        const uncovered = shadowed.find((e) => e.seq <= foldSeq && e.msg && !isOwnTranscript(e.msg) && !isDshInjected(e.msg))
        if (uncovered) {
          try { log('fold-skip', { trigger, step: stepNo, turn, sid, reason: 'fresh-baseline-uncovered', seq: uncovered.seq }) } catch { /* ignore */ }
          console.log(`[contextinjector] fold-skip trigger=${trigger} step=${stepNo} sid=${sid} reason=fresh-baseline-uncovered seq=${uncovered.seq}（活跃基线之前存在未转录的普通消息，安全拒折）`)
          return { folded: false, reason: 'fresh-baseline-uncovered', seq: uncovered.seq }
        }
      }
      if (segmentsOn) {
        let lastOwnIdx = -1
        for (let i = 0; i < shadowed.length; i++) if (shadowed[i].msg && isOwnTranscript(shadowed[i].msg)) lastOwnIdx = i
        incremental = shadowed.slice(lastOwnIdx + 1) // 只覆盖"最后一个段节点之后"：既有段全部留在表面
      }
      // v1.10.77：若实际替换区间跨过 mid-surface 的 system/message 或普通 developer 指令，
      // 不能过滤成不连续跨度（68bca334 故障），也不能静默删掉指令，故安全拒折。
      // v1.10.78：仅对严格白名单的 tool-registry 纯工具块节点豁免（walk through，但仍在 span 内）；
      // 检查范围只看真正会被 replace 的区间，避免旧段/保留前缀里的节点误阻断增量段。
      let barrierEntries
      if (segmentsOn && incremental.length > 0) {
        const firstSeq = incremental[0].seq
        const lastSeq = incremental[incremental.length - 1].seq
        const a = entries.findIndex((e) => e.seq === firstSeq)
        let b = -1
        for (let i = entries.length - 1; i >= 0; i--) if (entries[i].seq === lastSeq) { b = i; break }
        barrierEntries = a >= 0 && b >= a ? entries.slice(a, b + 1) : []
      } else {
        barrierEntries = entries.slice(leadCut, end + 1)
      }
      const systemBarrier = barrierEntries.find((e) => e.msg !== null && isNonTranscriptNode(e.msg)
        && !(isToolRegistryUpdate(e.msg) && toolRegistryHeaderSafe(session, e.seq))
        && !(isSystemPromptDelta(e.msg) && e.seq !== Number(surface?.nodes?.[0]))
        && !isEmptySystemPromptRetire(e.msg))
      if (systemBarrier) {
        try { log('fold-skip', { trigger, step: stepNo, turn, sid, reason: 'system-in-span', seq: systemBarrier.seq }) } catch { /* ignore */ }
        console.log(`[contextinjector] fold-skip trigger=${trigger} step=${stepNo} sid=${sid} reason=non-transcript-in-span seq=${systemBarrier.seq} role=${systemBarrier.msg?.role ?? '?'}（不可折叠的 system/developer 节点位于替换跨度内，安全拒折）`)
        return { folded: false, reason: 'system-in-span' }
      }
      if (shadowed.length === 0 || incremental.length === 0) return { folded: false, reason: 'no-increment' }
      // 【v1.10.38 · 微折门槛】新原料不足门槛就留给后续轮，不提交检查点。
      //   放在转录/浓缩之前：小轮不花模型调用，也不在聊天区新增/更新「上下文已压缩」标记。
      //   回归通道（TEST_ROUND）不受限：headless 单轮测试的夹具本来就很小。
      const rawNewBytes = incremental.reduce((a, e) => a + (isOwnTranscript(e.msg) ? 0 : messageBytes(e.msg).length), 0)
      const minShadowBytes = foldMinShadowBytesOf(ctrl)
      if (!TEST_ROUND && minShadowBytes > 0 && rawNewBytes < minShadowBytes) {
        try { log('fold-skip', { trigger, step: stepNo, turn, sid, reason: 'below-min-shadow', raw: rawNewBytes, min: minShadowBytes }) } catch { /* ignore */ }
        console.log(`[contextinjector] fold-skip trigger=${trigger} step=${stepNo} sid=${sid} reason=below-min-shadow raw=${rawNewBytes}B<${minShadowBytes}B（累积到门槛再折）`)
        return { folded: false, reason: 'below-min-shadow', incrementalRawBytes: rawNewBytes, minShadowBytes }
      }
      // 【#4 守卫（取自 RCS-0.1.0 返回包）】跨界配对检查：遮蔽集与尾部之间不得切分
      //   tool-call↔tool-result 配对，否则 surface 出现孤儿 tool 消息 → INVALID_REQUEST
      //   （与 §13 同源风险区）。不安全 → 延后本次折叠（下一轮再试），绝不提交切分配对。
      try {
        const tailMsgs = entries.slice(end + 1).map((e) => e.msg).filter(Boolean)
        const split = pairSplitIds(shadowed.map((e) => e.msg), tailMsgs)
        if (split.length > 0) {
          console.log(`[contextinjector] fold-deferred-orphan trigger=${trigger} step=${stepNo} turn=${turn} ids=${split.slice(0, 3).join(',')} n=${split.length} (pair split; defer to next round)`)
          return { folded: false, reason: 'pair-split' }
        }
      } catch { /* 守卫失败不阻断主链 */ }

      const newRows = transcribeIncremental(incremental.map((e) => e.msg), roundState, { structured: ctrl?.toolfoldStructured === true, calls: callsIdx, seqOf: seqMapOf(incremental), rawPtrMinBytes: rawPtrMinBytesOf(ctrl), budgetPointers: transcriptBudgetBytesOf(ctrl) > 0 })
      if (newRows.length === 0) return { folded: false, reason: 'no-rows' }
      // 【覆盖守卫 · 漂移 #11 的教训】增量里每一个工具结果消息都必须在转录里留下一行 [T]。
      //   少一行 ⇒ 某一类节点被整类跳过（形状漂移的典型症状，真机表现为 205 节点折成 0 行工具记录）。
      //   这时**拒绝提交**、本轮按原文发送：宁可这一轮不省，也绝不带着"看起来完整、其实缺整段"的历史继续。
      //   旧的五项校验比的是字节与关键值，对"少产出行"不敏感——本守卫补的正是这个盲区。
      {
        const wantTool = incremental.filter((e) => isToolResultMsg(e.msg)).length
        const gotTool = newRows.reduce((n, r) => n + (/^\[T\] /.test(r) ? 1 : 0), 0)
        if (gotTool < wantTool) {
          console.log(`[contextinjector] fold-rejected-coverage trigger=${trigger} step=${stepNo} sid=${sid} want=${wantTool} got=${gotTool} (工具结果未逐条进转录 ⇒ 本轮不折叠)`)
          return { folded: false, reason: 'tool-coverage', wantTool, gotTool }
        }
      }
      // v1.10.80：single/double [A] 明文压缩已移除。折叠资格只由 gateFor（enabled+白名单/env/test，
      // 子代理排除）决定，不再依赖 sessionModes；历史档位/环境变量不会触发模型调用。
      const mode = 'off' // 历史 last-fold 字段兼容：off 表示启用折叠且不做 [A] 压缩
      let stat = null
      let finalRows = newRows
      let condenseRoute = null // v1.8：本次折叠实际使用的浓缩模型路由（记入 last-fold 供核验）
      let condenseErr = null // v1.9：浓缩模型调用失败原因（上浮 last-fold → WebUI 展示；质量性回退不在此列）
      let condenseErrKind = null // #9：对 condenseErr 分型（enum），供 WebUI 如实展示错误类别
      // 必须与 condenseErr 同级声明：写 last-fold 的代码在本 if 块之外，块内 const 出不去
      // （v1.10.61 就踩了这个：每次折叠在写记录时抛 "condenseErrResolved is not defined" ⇒ 整折失败）。
      let condenseErrResolved = false
      // 同理：last-fold 在 if 块之外写，实际发出的 max_tokens 必须先落到函数级变量。
      let mtSent = 0
      let downgrades = 0 // 档位被拒后重试成功的次数（过程，不是错误）
      // head 行只可能在 foldText === '' 时非空（补录只做一次），且其节点 seq 更早 ⇒ 必须排在增量行**之前**；
      // 之后每次折叠都只是向后追加 ⇒ monotonic 前缀纪律不变（transcript.startsWith(foldText) 仍成立）。
      // 【v1.10.10 · standalone 独立片段（默认关闭，control.standalone === true 才启用）】
      //   背景（取自 RCS-0.1.0 D13）：本会话的"注入节点排在自身旧转录之后"时，旧实现会连注入一起折
      //   → 注入被替换 → DSH 立刻补发 → 自我抵消。standalone 只折**注入之后**的增量、**不带旧前缀**，
      //   让旧转录留在 surface 上（不被本次 replace 覆盖）。
      //   安全前提：上面刚做完的 `foldText` 漂移守卫（v1.10.9）——若 surface 上的旧转录与 foldText 不一致，
      //   本次折叠已被拒绝，不会走到这里。
      //   代价（如实记录）：本段转录不含旧前缀 ⇒ last-fold 的 `monotonic` 记 `'segment'`；
      //   续传语义依赖 `seedFoldState`（它取最后一个自身转录节点），故本项**默认关闭**、需实机 A/B。
      // 【v1.10.13 · 多段转录（control.segments，默认关闭）】
      //   把"转录"从**一个**节点改成**有序段集合**，一举解决两条已知妥协：
      //   ① head 重复：注入节点之前那段（v1.10.1 起"只转录不遮蔽"）过去既在 surface 上、又在转录文本里
      //      ⇒ 请求里出现两遍。本项让 head **独立成段且被遮蔽**（它不含注入节点，遮蔽它不违反 keepInject）
      //      ⇒ 零重复。
      //   ② standalone 的隐蔽风险：旧 standalone 的新段不带旧前缀，而 `seedFoldState` 只取最后一个
      //      自身转录节点 ⇒ 旧段在重启/面板里静默消失。本项下每个段**各自**留在 surface 上，
      //      完整转录 = 全部段按 seq 升序拼接（读取侧见 mergeOwnSegments），故续传不丢段。
      //   承载方式：新段**只装本次增量**（不覆盖既有段节点 —— 替换区间从"最后一个自身段节点之后"起算），
      //      段文本**只有转录行、不含任何机器可读头**（v1.10.16 修正：早期版本在首行插过
      //      `# SC-SEG …`，用户实测它进了注入的上下文 ⇒ 已移除；段信息只落 last-fold / fold-index）。
      //   提交纪律：两段**先算全部、再依次 append**（head 段在前，seq 升序）；任一段失败 ⇒ catch 清空会话
      //      状态、下次折叠重新 seed（从表面真值重建 foldText），绝不留下"状态指向已不存在的文本"。
      //   默认关闭 ⇒ 关闭时下方 transcript 组装与 `monotonic` 逐字不变（需实机 A/B 后再谈默认值）。
      //   ⚠ 开关本体在**增量集合**那段就已读出（segmentsOn）；这里只做段规划。
      let segHeadPlan = null // { text, seqs, startSeq, endSeq }
      let segNewText = ''
      let segMeta = null // last-fold.segments（每段的 segIndex/seq/cumLines/bytes）
      let standaloneSeg = false
      if (!segmentsOn && ctrl && ctrl.standalone === true && foldText !== '') {
        let lastInj = -1
        let lastOwn = -1
        const cand = entries.slice(0, end + 1)
        for (let i = 0; i < cand.length; i++) {
          if (!cand[i].msg) continue
          if (isDshInjected(cand[i].msg)) lastInj = i
          else if (isOwnTranscript(cand[i].msg)) lastOwn = i
        }
        standaloneSeg = lastOwn >= 0 && lastInj > lastOwn
        if (standaloneSeg) console.log(`[contextinjector] standalone 独立片段：注入@${lastInj} 在旧转录@${lastOwn} 之后 ⇒ 本次转录不带旧前缀（旧转录留在表面）`)
      }
      if (segmentsOn) {
        const segBase = Number.isFinite(st.segCount) ? st.segCount : 0
        const headOn = headRows.length > 0 && headSeqs.length > 0
        let baseCum = cumLinesBeforeEntry
        const metas = []
        if (headOn) {
          // 【v1.10.16】段文本不含任何机器可读头（用户实测：头行会进入注入的上下文）
          const headText = segmentText(headRows)
          segHeadPlan = { text: headText, seqs: [...headSeqs], startSeq: headSeqs[0], endSeq: headSeqs[headSeqs.length - 1] }
          metas.push({ segIndex: segBase, kind: 'head', seq: segHeadPlan.startSeq, cumLines: cumLinesBeforeEntry, bytes: headText.length, seqs: [...headSeqs] })
          baseCum = cumLinesBeforeEntry + headText.split('\n').length
        }
        const newIndex = segBase + (headOn ? 1 : 0)
        segNewText = segmentText(finalRows)
        metas.push({ segIndex: newIndex, kind: 'new', seq: incremental[0].seq, cumLines: baseCum, bytes: segNewText.length })
        segMeta = metas
      }
      const transcript = segmentsOn
        ? (foldText === ''
            ? (segHeadPlan ? segHeadPlan.text + '\n' + segNewText : segNewText)
            : foldText + '\n' + segNewText)
        : (foldText === ''
            ? headRows.concat(finalRows).join('\n')
            : (standaloneSeg ? finalRows.join('\n') : foldText + '\n' + finalRows.join('\n')))

      // controlled-rewrite：在 drift 对账前做一次确定性规划，最终文本仍只提交一次。
      // segments/standalone 的旧段留在 surface，不能在这里偷偷重写它们；显式回退旧行为。
      const budgetBytes = transcriptBudgetBytesOf(ctrl)
      const budgetKeepRounds = transcriptKeepRoundsOf(ctrl)
      const budgetUnsupported = segmentsOn || standaloneSeg
      let transcriptForCommit = transcript
      let plannedFoldText = foldText
      // v1.10.83 [Tgroup] Phase-1: optional default-off enhancement after deterministic plan;
      // tgroupReport/tgroupApplied stay undefined/null unless control.tgroup is present.
      let tgroupReport = null
      let tgroupApplied = null
      const transcriptPriorHash = hash256(foldText).slice(0, 16)
      if (budgetBytes > 0 && !budgetUnsupported) {
        const rawCache = {} // one read of raw/<sid>.jsonl per fold (planner may query 1000+ seqs)
        const rawSeqResolver = rawBackfillResolver(RAW_DIR, sid, transcript, rawCache)
        const rawReader = (seq) => {
          const n = Number(seq)
          if (!Number.isFinite(n)) return { ok: false, error: 'bad-seq' }
          // 实际读取 raw；单次默认 4000 字容量由模块按原文长度再校验。
          // readRawEntry 会把 tool 块文本展平，返回 role/text/truncated 供模块 fail-closed。
          const hit = readRawEntry(RAW_DIR, sid, n, 20000, rawCache)
          if (!hit?.ok) return hit
          const role = rawCache.bySeq?.get(n)?.msg?.role ?? null
          return { ...hit, role, truncated: hit.truncated === true || hit.text.length > 20000 }
        }
        const planned = planTranscriptBudget({
          text: transcript,
          currentRound: roundState.n,
          budgetBytes,
          keepRounds: budgetKeepRounds,
          rawReader,
          rawSeqResolver,
        })
        const r = planned?.report ?? {}
        const degradedRows = Array.isArray(r.degradedRows) ? r.degradedRows : []
        const trimmedCatalogs = Array.isArray(r.trimmedCatalogs) ? r.trimmedCatalogs : []
        const baselineText = typeof planned?.text === 'string' ? planned.text : transcript
        let finalText = baselineText
        // [Tgroup] runs only when explicitly configured; any exception/failure returns baseline unchanged.
        if (ctrl && ctrl.tgroup !== undefined && gate !== 'off') {
          try {
            const Rt = await import('./tgroup-runtime.mjs')
            const tg = await Rt.runTgroupStage({
              sid,
              baselineText,
              baselineReport: r,
              budgetBytes,
              currentRound: roundState.n,
              keepRounds: budgetKeepRounds,
              tgroupRaw: ctrl.tgroup,
              sessionGate: gate,
              rawDir: RAW_DIR,
              route: routeFromSession(session),
              parseTranscriptRow,
              rawSeqResolver,
              callModel: (a) => tgroupModelCall(ctx, a.route, { system: a.system, user: a.user, maxTokens: a.maxTokens, maxWallMs: a.maxWallMs, sessionId: a.sessionId }),
              env: process.env.DSH_CONTEXTINJECTOR_TGROUP_KILL,
            })
            if (tg?.report) tgroupReport = tg.report
            if (tg?.applied && typeof tg.text === 'string') {
              finalText = tg.text
              // v1.10.88: one batched call may yield several separate single-round Tgroups.
              tgroupApplied = Array.isArray(tg.groups) ? tg.groups.filter((g) => g && typeof g.line === 'string') : (tg.group && typeof tg.group.line === 'string' ? [tg.group] : [])
              if (!tgroupApplied.length) tgroupApplied = null
            }
          } catch (err) {
            // Enhancement-domain failures must never break the deterministic baseline commit.
            tgroupReport = {
              enabled: true, gate: true, status: 'fallback', reason: 'exception:' + String(err?.message ?? err).slice(0, 120),
              baselineAfterBytes: Number.isFinite(r.afterBytes) ? r.afterBytes : Buffer.byteLength(baselineText, 'utf8'),
              finalAfterBytes: Number.isFinite(r.afterBytes) ? r.afterBytes : Buffer.byteLength(baselineText, 'utf8'),
              tgroupSavedBytes: 0,
            }
          }
        }
        transcriptForCommit = finalText
        const beforeBytesFinal = r.beforeBytes ?? Buffer.byteLength(transcript, 'utf8')
        const baselineAfterBytes = Number.isFinite(r.afterBytes) ? r.afterBytes : Buffer.byteLength(baselineText, 'utf8')
        const finalAfterBytes = Buffer.byteLength(transcriptForCommit, 'utf8')
        const tgSaved = Math.max(0, baselineAfterBytes - finalAfterBytes)
        const deterministicSaved = Number.isFinite(r.savedBytes) ? r.savedBytes : Math.max(0, beforeBytesFinal - baselineAfterBytes)
        const finalSaved = tgroupApplied ? Math.max(0, beforeBytesFinal - finalAfterBytes) : deterministicSaved
        const finalShortfall = Math.max(0, finalAfterBytes - budgetBytes)
        const finalTgApplied = !!(Array.isArray(tgroupApplied) && tgroupApplied.length && tgSaved > 0)
        const finalStatus = finalAfterBytes <= budgetBytes
          ? 'met'
          : ((degradedRows.length || trimmedCatalogs.length || finalTgApplied) ? 'safe-partial' : 'blocked-over-budget')
        // 不再独立 plan(foldText)：safe-partial 下它与整份 transcript 的候选集合可能不同。
        // drift 改用上次成功提交的精确 hash（见下方 foldTextHash 分支）。
        transcriptBudget = {
          status: finalStatus,
          budgetBytes,
          keepRounds: budgetKeepRounds,
          beforeBytes: beforeBytesFinal,
          afterBytes: finalAfterBytes,
          savedBytes: finalSaved,
          shortfall: finalShortfall,
          priorTextHash: transcriptPriorHash,
          committedHash: hash256(transcriptForCommit).slice(0, 16),
          degradedRows,
          degraded: degradedRows.length,
          trimmedCatalogs,
          trimmed: trimmedCatalogs.length,
          blocked: Array.isArray(r.blocked) ? r.blocked.slice(0, 200) : [],
          blockedCounts: r.blockedCounts ?? {},
          monotonic: finalTgApplied ? 'controlled-rewrite' : (r.monotonic ?? (degradedRows.length ? 'controlled-rewrite' : 'unchanged')),
          ...(tgroupApplied ? { deterministicSavedBytes: deterministicSaved, tgroupSavedBytes: tgSaved } : {}),
          ...(tgroupReport ? { tgroup: tgroupReport } : {}),
        }
        console.log(`[contextinjector] transcript-budget status=${transcriptBudget.status} budget=${budgetBytes}B before=${transcriptBudget.beforeBytes}B after=${transcriptBudget.afterBytes}B saved=${transcriptBudget.savedBytes}B degraded=${degradedRows.length} trimmedCatalogs=${trimmedCatalogs.length} shortfall=${transcriptBudget.shortfall}B monotonic=${transcriptBudget.monotonic}${tgroupReport ? ' tgroup=' + String(tgroupReport.status) + ':' + String(tgroupReport.reason || '') : ''}`)
      } else if (budgetBytes > 0 && budgetUnsupported) {
        transcriptBudget = {
          status: 'disabled', budgetBytes, keepRounds: budgetKeepRounds,
          beforeBytes: Buffer.byteLength(transcript, 'utf8'), afterBytes: Buffer.byteLength(transcript, 'utf8'),
          savedBytes: 0, shortfall: 0, degradedRows: [], degraded: 0, blocked: [],
          blockedCounts: { unsupportedMode: 1 }, monotonic: 'unchanged', reason: 'segments-or-standalone',
        }
        console.log('[contextinjector] transcript-budget skipped: segments/standalone mode (controlled-rewrite unsupported)')
      }

      // 折叠检查点消息由 appendFoldCheckpoint 统一构造（compaction 生命周期的承载者）。
      // 【v1.10.13】多段转录：本段只承载"本次增量"，替换区间从"最后一个自身段节点之后"起算
      //   （旧段节点 seq === foldSeq ⇒ 不在增量内 ⇒ 不被覆盖、留在表面）。关闭时 = 旧行为（全部被遮蔽 seq）。
      const shadowedSeqs = segmentsOn ? incremental.map((e) => e.seq) : shadowed.map((e) => e.seq)
      // 多段转录下 head 段也被遮蔽 ⇒ 其原始字节计入遮蔽；旧段节点（seq ≤ foldSeq）不被遮蔽 ⇒ 不计。
      const headShadowBytes = segmentsOn ? headEntries.reduce((a, e) => a + messageBytes(e.msg).length, 0) : 0
      const shadowedBytes = shadowed.reduce((a, e) => a + ((segmentsOn && e.seq <= foldSeq) ? 0 : messageBytes(e.msg).length), 0) + headShadowBytes
      // v1.10.1：head（只转录不遮蔽）单独计量——它不进遮蔽集/不进 surfaceOp，故不计入 shadowedBytes；
      //   单列出来便于核验"补录代价"（这段文本在请求里出现两次）。
      //   【v1.10.13】多段转录开启后 head **已被遮蔽** ⇒ 这段文本不再出现两次，headBytes 改为"该段字节"。
      const headBytes = headRows.length > 0 ? headRows.join('\n').length : 0
      // 【v1.10.9 · standalone 的前置守卫（协作 r10 要求）】提交前对账：我们保留的 `foldText`
      //   必须与 surface 上"最后一个自身转录节点"的实际文本一致（或互为前缀）。
      //   【v1.10.12 收紧（实测事故）】原判定把**任何**非前缀差异都当拒折理由，结果白名单会话
      //   `1c59c181` 的折叠自 v1.10.9 起**每次都被拒**（转录仍在写、折叠零产出，而拒折当时只在 console
      //   留痕 ⇒ 从文件侧完全看不出来）。现改为**只在真丢内容时拒折**：surface 自身转录节点的文本里
      //   连 `foldText` 的**前 200 字**都找不到 ⇒ 旧转录确实被改写/丢失（继续折会静默丢内容）。
      //   其余差异（空白/换行/尾部差异等）记为 advisory `foldtext-drift-minor`，**继续折叠**、不再阻断。
      // 【v1.10.13】多段转录下 surface 上有**多个**自身转录节点 ⇒ 对账对象必须是"全部段按 seq 升序拼接"
      //   （单段会话只有一个文本 ⇒ 与旧版逐字相同）。否则"末段 vs 整份 foldText"的必然差异会被误判成漂移、
      //   把多段会话的折叠直接拒绝掉。
      const ownTexts = []
      // 【budget/hash 对账】封存卷（原生压缩换卷时已归档的旧卷）即使仍留在 surface 上，
      //   也不属于当前卷的活基线（seedFoldState 同样跳过它）。若不排除，受控改写开启后
      //   ownNodeText 会包含封存旧卷 ⇒ 与只含新卷的 foldText 的 hash 永远不等 ⇒ 换卷后
      //   第二折起被 foldtext-drift 永久拒绝。这里按 seed 同口径（seq ≤ resumeAfterSeq 或
      //   文本 hash 命中封存 volumes）跳过；旧卷原文仍在 sealed/ 下，不丢。
      const driftSeal = readSealIndex(sid)
      const driftFloor = Number.isFinite(driftSeal?.resumeAfterSeq) ? Number(driftSeal.resumeAfterSeq) : -1
      const driftSealHashes = new Set((Array.isArray(driftSeal?.volumes) ? driftSeal.volumes : []).map((v) => v?.sha256).filter(Boolean))
      for (const e of entries) {
        if (e.msg && isOwnTranscript(e.msg)) {
          const t = blocksOf(e.msg).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
          if (!t) continue
          const stripped = stripSnapshotRows(t)
          if ((driftFloor >= 0 && e.seq <= driftFloor) || driftSealHashes.has(hash256(stripped))) continue
          ownTexts.push(t)
        }
      }
      const ownNodeText = ownTexts.length > 0 ? stripSnapshotRows(ownTexts.join('\n')) : null
      // controlled-rewrite 会改变旧文本长度/前缀，不能再靠独立预算投影做前缀猜测。
      // 已提交 surface 必须与上次成功提交的精确 hash 一致；默认关闭仍走旧前缀对账。
      const hashDrift = budgetBytes > 0 && !budgetUnsupported && foldText !== ''
      // 旧会话升级：state 可能已有 foldText 但从未记录提交 hash。
      // 仅在 surface 与 foldText 逐字一致时补全；有差异仍走 drift 拒绝，不能猜测。
      if (hashDrift && !st.foldTextHash && ownNodeText === foldText) st.foldTextHash = hash256(ownNodeText)
      const foldTextForDrift = plannedFoldText
      const head200 = foldTextForDrift.slice(0, 200)
      const ownNodeHash = ownNodeText === null ? null : hash256(ownNodeText)
      // v1.10.77：重启 seed 已识别出历史遗留重复（旧段 + 含全文的新 checkpoint）时，
      // 允许单段整段合并清理一次；多段/standalone 保留 flag，直到真正做单段提交。
      const legacyDedupe = st.legacyDedupe === true && ownTexts.length > 1 && !segmentsOn && !standaloneSeg
      const foldTextDrift = !legacyDedupe && ownNodeText !== null && foldText !== '' && (hashDrift
        ? (!st.foldTextHash || ownNodeHash !== st.foldTextHash)
        : (!(ownNodeText === foldTextForDrift || ownNodeText.startsWith(foldTextForDrift) || foldTextForDrift.startsWith(ownNodeText)) && !ownNodeText.includes(head200)))
      const foldTextDriftMinor = !hashDrift && ownNodeText !== null && foldText !== '' && !foldTextDrift &&
        !(ownNodeText === foldTextForDrift || ownNodeText.startsWith(foldTextForDrift) || foldTextForDrift.startsWith(ownNodeText))
      if (foldTextDriftMinor) {
        try { log('foldtext-drift-minor', { sid, trigger, step: stepNo, ownBytes: ownNodeText.length, foldBytes: foldText.length }) } catch { /* ignore */ }
        try { console.log('[contextinjector] foldtext-drift-minor sid=' + sid + ' own=' + ownNodeText.length + 'B fold=' + foldText.length + 'B (非致命差异：继续折叠)') } catch { /* ignore */ }
      }
      if (foldTextDrift) {
        try { log('foldtext-drift', { sid, trigger, step: stepNo, ownBytes: ownNodeText.length, foldBytes: foldText.length }) } catch { /* ignore */ }
        // 【v1.10.11】拒折也要留痕：否则"漂移拒折"与"该会话根本没在折叠"在文件层面完全一样、无法区分。
        try {
          const dDir = join(STATE_DIR, '.ctxinjector', 'fold-errors')
          mkdirSync(dDir, { recursive: true })
          appendFileSync(join(dDir, sanitizeSid(String(sid ?? 'unknown').replace(/^session-?/i, '')) + '.jsonl'), JSON.stringify({ t: Date.now(), kind: 'foldtext-drift', trigger, step: stepNo, ownBytes: ownNodeText.length, foldBytes: foldText.length }) + '\n', 'utf8')
        } catch { /* ignore */ }
        console.log(`[contextinjector] foldtext-drift sid=${sid} own=${ownNodeText.length}B fold=${foldText.length}B (surface 旧转录与 foldText 不一致 ⇒ 本次不折，避免旧内容静默丢失)`)
        return { folded: false, reason: 'foldtext-drift' }
      }
      const transcriptBytes = transcriptForCommit.length
      // 【v1.10.25 · 经济性口径】四个"能对外讲的量"（此前只有 shrink，而它在单段模式下**结构上必然≈1**：
      //   被替换集合里含"上一版转录节点本身" ⇒ 等于拿转录比自己。实测 0.998 就是这么来的：
      //   它既不是"折叠只省了 0.2%"，也不是"折叠有效"，它只是**不含信息**）。
      //   liveBytes            提交后**真实请求里**的消息字节合计（真正在上下文里的量）
      //   incrementalRawBytes  本次真正被转写的**新**原料字节（排除自身旧转录节点）
      //   appendedBytes        本次追加进转录的字节（单段模式=全文重写，但新增只有这么多）
      //   foldRatio            appendedBytes / incrementalRawBytes（<1 才是省）
      const prevTranscriptBytes = (foldText === '' || standaloneSeg) ? 0 : foldText.length
      const incrementalRawBytes = rawNewBytes // 与微折门槛同源，避免两处口径漂移
      // 预算节省单列；旧 appended/foldRatio 仍表示本次新增行的净贡献，不把冷行重写偷换成新原料。
      const budgetSavedBytes = transcriptBudget?.savedBytes ?? 0
      const appendedBytes = Math.max(0, transcriptForCommit.length - prevTranscriptBytes + budgetSavedBytes)
      // 首折的 head 段原样保留（raw → transcript 同字节），字节中性：从分子剔除，分母本就不含它。
      const headRetainedBytes = foldText === '' ? headBytes : 0
      const foldRatio = incrementalRawBytes > 0
        ? Number((Math.max(0, appendedBytes - headRetainedBytes) / incrementalRawBytes).toFixed(4))
        : null
      // 【v1.10.38】同一个会话复用同一个 compactionId：宿主聊天区按 id 建标记节点，
      //   复用 ⇒ 只有一行「上下文已压缩」在原地更新，而不是每折一次追加一行。
      //   摘要只放两个比值（<1 表示这次/累计真的省了），不再写“规则折叠 N 条…”的长句。
      if (!st.compactionId) st.compactionId = randomUUID()
      const cumRawAfter = (Number.isFinite(st.cumRawBytes) ? st.cumRawBytes : 0) + (segHeadPlan ? headShadowBytes : 0) + incrementalRawBytes
      const cumRatio = cumRawAfter > 0 ? Number((transcriptBytes / cumRawAfter).toFixed(4)) : null
      const foldSummary = `本折 ${foldRatio === null ? '—' : foldRatio.toFixed(2)} · 累计 ${cumRatio === null ? '—' : cumRatio.toFixed(2)}`
      // 【0.1.27 · 口径统一】`shrink` 改为**本折**口径（与 foldRatio 同源）：
      //   旧值 transcriptBytes/shadowedBytes 是"累计转录 ÷ 本折遮蔽"，首次折叠时二者同源才显得正常，
      //   增量折叠上结构性 >1（真机 5914%）——那是混合口径，不是压缩比。
      //   累计量仍以 transcriptBytes 原样保留；缺增量数据（老记录）时回退旧算式，保证字段恒为数值。
      const foldShrink = foldShrinkOf({ appendedBytes, incrementalRawBytes, headBytes: headRetainedBytes, transcriptBytes, shadowedBytes })
      const transcriptHash = hash256(transcriptForCommit).slice(0, 16)
      const monotonic = standaloneSeg ? 'segment'
        : (budgetBytes > 0 && !budgetUnsupported && transcriptBudget?.monotonic === 'controlled-rewrite'
          ? 'controlled-rewrite'
          : (foldSeq >= 0 ? transcriptForCommit.startsWith(foldText) : 'first'))
      log('fold-attempt', {
        trigger, step: stepNo, turn, claimed, end, keepInject: ki ? 1 : 0,
        shadowedCount: shadowedSeqs.length, shadowedSeqs,
        headCount: headSeqs.length, headSeqs, headBytes, headRetainedBytes,
        incrementalCount: incremental.length, shadowedBytes,
        transcriptBytes, shrink: foldShrink, foldShrinkScope: 'this-fold(appended/incrementalRaw)',
        ...(transcriptBudget ? { transcriptBudget } : {}),
        // v1.10.25 经济性口径（见上方注释）：真实请求体量 / 本次新原料 / 本次新增转录 / 本折压缩比
        prevTranscriptBytes, incrementalRawBytes, appendedBytes, foldRatio, cumRawAfter: cumRawAfter, cumRatio,
        transcriptHash, monotonic,
        lossy: mode !== 'off' ? 1 : 0, mode, aCount: stat?.a ?? 0, aFolded: stat?.folded ?? 0, aFallback: stat?.fallback ?? 0, aKeys: stat?.keys ?? 0,
        calls: stat?.calls ?? 0, ms: stat?.ms ?? 0, budgetHit: stat?.budgetHit === true, // v1.10.5 预算法统计（r9 ★必须-5：直接入字面量）
        fallbackReasons: stat?.fallbackReasons, maxCallsUsed: stat?.calls ?? 0, // v1.10.19 P5：回退原因分型（只含非零项）
        salvaged: stat?.salvaged, condenseReasoningEffort: stat?.condenseReasoningEffort, // v1.10.20：截断抢救条数 + 生效推理档位（便于事后归因）
        keysDiag: stat?.keysDiag, // v1.10.21：K 通道归因（ok / noValues / callFailed[:原因]）
        // v1.10.23 经济性：辅助调用真实用量 + 预估/实测回本回合 + 因回本不划算而**未发起**的条数
        auxCalls: stat?.auxCalls, auxTokens: stat?.auxTokens, auxBilled: stat?.auxBilled,
        paybackHorizon: stat?.paybackHorizon, paybackEst: stat?.paybackEst, paybackMeasured: stat?.paybackMeasured, paybackSkipped: stat?.paybackSkipped,
      })
      console.log(`[contextinjector] fold-attempt trigger=${trigger} step=${stepNo} turn=${turn} end=${end} shadowed=${shadowedSeqs.length} head=${headSeqs.length}${headSeqs.length ? '(' + headSeqs.join(',') + ')' : ''} +inc=${incremental.length} ${incrementalRawBytes}B->${appendedBytes}B ratio=${foldRatio === null ? '-' : foldRatio.toFixed(2)}/${cumRatio === null ? '-' : cumRatio.toFixed(2)} [累计转录 ${transcriptBytes}B] condense=${mode} monotonic=${monotonic}`)
      // 【v1.10.20 · 真机事故】提交前的最后一道让路检查（覆盖**所有**触发路径：pre-step 直折不经 scheduleFold）：
      //   DSH compaction 在飞行中时提交 `surfaceOp replace` 会让它的总结作废
      //   （`compaction: session surface changed during summarization`）⇒ 本轮不折，下一轮再折，内容不丢。
      if (isCompacting(sid)) {
        try { log('fold-skip', { trigger, step: stepNo, turn, sid, reason: 'compacting-at-commit' }) } catch { /* ignore */ }
        console.log(`[contextinjector] fold-skip trigger=${trigger} step=${stepNo} reason=compacting-at-commit（DSH 正在 compaction ⇒ 本次不提交，避免作废它的总结）`)
        return { folded: false, reason: 'compacting' }
      }
      // 【v1.10.75】在飞期间被原生压缩换过卷 ⇒ 本次折叠作废（下一轮按新卷基线重新折）。
      //   判据是 epoch 而不是 _compacting：压缩可能已经在本次折叠的 await 期间 start→end 走完。
      if ((Number(st.sealEpoch) || 0) !== sealEpochAtEntry) {
        try { log('fold-skip', { trigger, step: stepNo, turn, sid, reason: 'sealed-midflight' }) } catch { /* ignore */ }
        console.log(`[contextinjector] fold-skip trigger=${trigger} step=${stepNo} reason=sealed-midflight（折叠在飞期间原生压缩换卷 ⇒ 本次不提交）`)
        return { folded: false, reason: 'sealed-midflight' }
      }
      try {
        // 【v1.10.13 多段转录】head 段**先**提交（seq 升序），再提交新段 —— 两段互不覆盖：
        //   head 段的区间只覆盖注入节点之前的节点（不含注入节点 ⇒ keepInject 分毫未动），
        //   新段的区间从"最后一个段节点之后"起算（既有段留在表面 ⇒ 拼起来才是完整转录）。
        //   中间状态必须先写回 st：若第二段失败，catch 会清空状态强制重新 seed（从表面真值重建）。
        if (segHeadPlan) {
          appendFoldCheckpoint(session, {
            transcript: segHeadPlan.text,
            shadowedSeqs: segHeadPlan.seqs,
            turn: trigger === 'pre-step' ? turn : null,
            shadowedBytes: headShadowBytes,
            compactionId: st.compactionId,
            summaryText: foldSummary,
          })
          foldSeq = segHeadPlan.startSeq
          foldText = segHeadPlan.text
          st.foldSeq = foldSeq; st.foldText = foldText
          st.lastSegSeq = foldSeq
          console.log(`[contextinjector] segments head 段已提交 seq=${segHeadPlan.startSeq}..${segHeadPlan.endSeq} ${segHeadPlan.text.length}B（首轮补录同时遮蔽 ⇒ 该段文本在请求里不再出现两遍）`)
        }
        appendFoldCheckpoint(session, {
          transcript: segmentsOn ? segNewText : transcriptForCommit,
          shadowedSeqs,
          turn: trigger === 'pre-step' ? turn : null,
          shadowedBytes,
          compactionId: st.compactionId,
          summaryText: foldSummary,
        })
        st.cumRawBytes = cumRawAfter
        foldSeq = shadowedSeqs[0] // 折叠消息占据 start seq；其后 append 的节点归下次增量
        foldText = transcriptForCommit
        foldRound = roundState.n
        if (TEST_ROUND) foldedOnce = true
        // 多段转录：段号与"最后一段起点 seq"（段头编号与承接关系据此，重启 seed 也按此恢复）
        if (segmentsOn) {
          st.segCount = (Number.isFinite(st.segCount) ? st.segCount : 0) + (segHeadPlan ? 1 : 0) + 1
          st.lastSegSeq = foldSeq
        }
        // 写回 per-session 状态（同一 web 进程多会话互不串扰）
        st.foldSeq = foldSeq; st.foldText = foldText; st.foldRound = foldRound; st.foldedOnce = foldedOnce
        // 供下一次 controlled-rewrite 精确对账；只有提交成功后才写。
        st.foldTextHash = hash256(foldText)
        if (st.legacyDedupe && !segmentsOn && !standaloneSeg) st.legacyDedupe = false
        // 【v1.10.75】新卷已落第一条检查点 ⇒ 卷边界生效，后续折叠恢复"边界之后"的常规增量语义
        if (freshVol) { st.freshVolume = false; st.vol = Number(st.vol) || 1 }
        const after = snapshotOf(session)
        // v1.10.25：liveBytes = 提交后**真实请求**里各条消息的实际字节合计（"上下文里到底有多大"）。
        //   它与"日志里历史事件体的总和"是两个完全不同的量：后者随折叠次数线性累加（每次重写整份转录
        //   都会在追加式日志里留下一份当时全文），把后者当成"重复注入的份数"会得出 ~29× 的假象。
        //   本字段与 tools/measure-prompt-surface.mjs 的不变量判据互为交叉校验。
        const liveBytes = Array.isArray(after) ? after.reduce((a, e) => a + (Number(e.bytes) || 0), 0) : null
        rawAppend(sid, incremental) // raw 权威存证：每次成功折叠把被遮蔽增量原文全量落盘（无论是否 lossy）
        log('fold-committed', { trigger, step: stepNo, after, liveBytes, incrementalRawBytes, appendedBytes, headRetainedBytes, foldRatio, cumRatio, ...(transcriptBudget ? { transcriptBudget } : {}) })
        console.log(`[contextinjector] fold trigger=${trigger} @step${stepNo}: ${incrementalRawBytes}->${appendedBytes} B (${(1 / Math.max(1e-9, foldShrink)).toFixed(2)}x), round=${foldRound}${mode !== 'off' ? ` condense[${mode}]:[A]${stat?.folded ?? 0}/${stat?.a ?? 0}` : ''}`)
        // 【v1.10.5 ★必须-1】折叠索引（只追加，供 LogCompiler K 做 seq ↔ 转录累计行号双向溯源）
        
try {
          // v1.10.13：多段转录下 head 段同属本次折叠的遮蔽范围 ⇒ 一并记入索引行（headSeqs 为附加字段）；
          //   shadowedSeqs 仍是"本次 replace 覆盖的 seq"（= 增量），cumLines 语义**不变**（全局累计行号）。
          writeFoldIndex({ sid, trigger, foldSeq: shadowedSeqs[0], shadowedSeqs, headSeqs: segmentsOn ? headSeqs : [], cumBefore: cumLinesBeforeEntry, cumAfter: transcriptForCommit.split('\n').length, shadowedBytes, transcriptBytes, liveBytes, appendedBytes, incrementalRawBytes, ...(transcriptBudget ? { monotonic, budget: transcriptBudget } : {}) })
        
} catch (err) { console.error('[contextinjector] fold-index call failed:', err?.message ?? err) }
        persistLastFold({
          t: Date.now(), plugin: PLUGIN_VERSION, sessionId: sid, gate, keepInject: ki ? 1 : 0, mode, trigger, step: stepNo, round: foldRound,
          // v1.10.75：卷号 / 本轮是否新卷的第一折 / 原生摘要边界（新卷起点的 seq）——面板与审计都据此区分"卷"
          vol: Number(st.vol) || 1, resumedFromBoundary: freshVol ? 1 : undefined, resumeAfterSeq: Number.isFinite(st.resumeAfterSeq) ? st.resumeAfterSeq : undefined,
          condenseRoute, // v1.8：实际浓缩模型（provider/model/来源），便于核验"用了谁的模型"
          condenseErr, // v1.9：本次折叠浓缩模型调用失败原因（无则 undefined，JSON 省略）
          condenseErrKind, // #9：condenseErr 的分型 enum（供 WebUI 如实展示错误类别）
          condenseErrResolved: condenseErrResolved || undefined, // 出过错但全段折叠成功 ⇒ 面板降级为提示而非报错
          shadowedBytes, transcriptBytes, shrink: foldShrink, foldShrinkScope: 'this-fold((appended-headRetained)/incrementalRaw)',
          ...(transcriptBudget ? { transcriptBudget, budgetSavedBytes, budgetShrinkScope: 'cold-rows' } : {}),
          // 【v1.10.25】`shrink` 保留（面板/历史消费方零改动），但它**不是收益指标**：单段模式下
          //   被替换集含上一版转录节点本身 ⇒ 结构上恒 ≈1（实测 0.998）。真正的收益看下面四个量：
          liveBytes, incrementalRawBytes, appendedBytes, headRetainedBytes, foldRatio, cumRatio,
          headSeqs, headBytes, // v1.10.1：本次折叠补录的头部节点；v1.10.13 起多段转录下该段**同时被遮蔽**（不再重复）
          transcriptHash,
          // v1.10.13 多段转录：新增 `segments`/`segCount`（`full` 仍 = 全部段按序拼接 ⇒ 面板与协作方零改动）
          segments: segMeta ?? undefined, segCount: segMeta ? segMeta.length : undefined,
          monotonic,
          lossy: mode !== 'off' ? 1 : 0, aCount: stat?.a ?? 0, aFolded: stat?.folded ?? 0, aFallback: stat?.fallback ?? 0, aKeys: stat?.keys ?? 0,
          calls: stat?.calls ?? 0, ms: stat?.ms ?? 0, budgetHit: stat?.budgetHit === true, // v1.10.7 预算法统计（此处是第二个 persistLastFold 字面量，v1.10.5 的补丁只落在第一个）
          fallbackReasons: stat?.fallbackReasons, // v1.10.19 P5：本折回退原因分型（compact/short/empty/noShrink/llmErr/payloadGate/maxCalls/budgetMs）
          salvaged: stat?.salvaged, condenseReasoningEffort: stat?.condenseReasoningEffort, maxTokensSent: mtSent || undefined, effortDowngraded: downgrades || undefined, // v1.10.20：截断抢救条数 + 生效推理档位；v1.10.64 实际发出的 max_tokens
          keysDiag: stat?.keysDiag, // v1.10.21：K 通道归因（ok / noValues / callFailed[:原因]）
          // v1.10.23 经济性：与第一个 persist 字面量保持同源（历史上这里漏打过补丁，故两处都写）
          auxCalls: stat?.auxCalls, auxTokens: stat?.auxTokens, auxBilled: stat?.auxBilled,
          paybackHorizon: stat?.paybackHorizon, paybackEst: stat?.paybackEst, paybackMeasured: stat?.paybackMeasured, paybackSkipped: stat?.paybackSkipped,
          preview: transcriptForCommit.slice(0, 400), // 注入内容预览（前 400 字符，供 WebUI 展示；完整消息在会话 surface 内）
          tailPreview: transcriptForCommit.slice(-300), // 尾部增量预览：用于确认折叠持续更新到最新轮
          afterNodes: after, // 折叠后请求的消息结构（role/src/bytes/hash）——核验"该看的在、不该看的无"
          full: transcriptForCommit, // 转录全文（供面板结构化渲染；单条消息量级小）
          ...(tgroupReport ? { tgroup: tgroupReport } : {}),
        })
        // Derived [Tgroup] group index: written only after the checkpoint and last-fold are durably
        // updated. It is a lookup helper, never authority; readers verify against last-fold.full.
        if (Array.isArray(tgroupApplied) && tgroupApplied.length) {
          try {
            const Rt = await import('./tgroup-runtime.mjs')
            for (const appliedGroup of tgroupApplied) {
              const wr = Rt.writeTgroupIndex(TGROUP_INDEX_DIR, sid, appliedGroup)
              if (!wr?.ok) console.error('[contextinjector] tgroup-index write failed:', wr?.error ?? 'unknown')
            }
          } catch (err) { console.error('[contextinjector] tgroup-index write failed:', err?.message ?? err) }
        }
        // #5 压缩器IO比（2026-09-10 口径重写）：折叠成功后记一笔 inBytes/outBytes/ratio（不再传 S）。
        try {
          ivrRecord(STATE_DIR, sid, {
            n: foldRound, step: stepNo, shadowedBytes, transcriptBytes, ts: Date.now(),
            inBytes: incrementalRawBytes, // 本折真正喂进压缩器的原料（单折量；旧版用 shadowedBytes−累计转录，会钳成 0）
          })
        } catch (err) { console.error('[contextinjector] ivrRecord failed:', err?.message ?? err) }
      } catch (err) {
        log('fold-rejected', { trigger, step: stepNo, error: String(err?.message ?? err) })
        console.error(`[contextinjector] fold-rejected trigger=${trigger} step=${stepNo}: ${String(err?.message ?? err)}`)
        // 【v1.10.13】多段转录一次折叠要提交两段 ⇒ 第一段落面、第二段失败时"状态 vs 表面"不再保证一致。
        //   处理：清空本会话状态并允许重新 seed —— seed 按 seq 拼接**全部**段节点（表面真值）⇒ 下轮自动重建。
        //   绝不留"foldText 指向表面已不存在的文本"这种静默错误状态。
        if (segmentsOn) {
          try { st.foldText = ''; st.foldSeq = -1; st.seedChecked = false; st.segCount = 0; st.lastSegSeq = -1; st.cumRawBytes = 0 } catch { /* ignore */ }
          console.log('[contextinjector] segments 提交失败 ⇒ 已清空会话状态，下次折叠重新 seed（从表面真值重建 foldText）')
        }
        return { folded: false, reason: 'append-failed' }
      }
      return { folded: true, mode, trigger, round: foldRound, shadowedBytes, transcriptBytes, stat }
    }

    // ── 在飞折叠登记（turn/end 排队 → pre-step join）【取自 RCS-0.1.0】──────────────
    // 为什么后台折：浓缩模型（本地 4B 约 7–18s，实测一次 60.1s）绝不能挡在用户下一轮前面。
    //   故轮末只登记后台任务，pre-step 在真正发请求前 join（**带超时**，见 joinFoldInFlight），
    //   保证请求看到的一定是已折叠 surface，且永不被慢模型卡住。
    const foldInFlight = new Map() // sid -> Promise
    // 同一会话已有折叠在飞 → 复用（不重复排队；下一轮/下一轮结束会再试）
    function scheduleFold(args) {
      const sid = args.sid
      const prev = foldInFlight.get(sid)
      if (prev) return prev
      // 【v1.10.20】DSH 正在做 compaction ⇒ 让路（第一道：登记时）。折叠延后到下一轮，内容不丢。
      if (isCompacting(sid)) {
        logFoldSkip(args.trigger, 'compacting', sid)
        return null
      }
      // 【在飞标记】不在这里写/删了（v1.10.2）：改由 foldAttempt 入口写、finally 删 —— 那条路径覆盖
      //   所有调用点（轮末排队 / TEST_ROUND 直折），而本函数只覆盖前者（这正是真机 bug）。
      //   本处也不再需要"落定即删"：foldAttempt 的 finally 就是唯一的删除点；而上面 prev 去重分支**不会**
      //   写标记（它复用别人已登记的 Promise，那个折叠自己的 finally 负责删）⇒ 不存在留下"永久压缩中"的路径。
      const p = (async () => {
        try { return await foldAttempt(args) }
        catch (err) { log('handler-error', { trigger: args.trigger, error: String(err?.message ?? err) }); return null }
      })()
      p.then(() => {}, () => {}) // 兜底：绝不让 Promise 拒绝外泄
      p.then(() => { if (foldInFlight.get(sid) === p) foldInFlight.delete(sid) })
      foldInFlight.set(sid, p)
      return p
    }
    // 【安全闸】join 必须**有超时**：下一轮 pre-step 绝不能无限期等一个慢/卡死的浓缩模型。
    //   超时 ⇒ 只记一条 fold-join-timeout 并继续（下一轮请求用当前 surface；该次折叠结果稍后落地，
    //   等价于#6 之前的旧行为）。超时**不**取消后台任务：让它自然跑完，不打断 in-flight 的 session.append。
    async function joinFoldInFlight(sid, timeoutMs, stepNo) {
      const p = foldInFlight.get(sid)
      if (!p || typeof p.then !== 'function') return { joined: false, timedOut: false, waitMs: 0 }
      const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000
      const t0 = Date.now()
      let timer = null
      const timeout = new Promise((resolve) => {
        // 不 unref：该计时器就是 join 的**安全闸**，必须保证它一定会触发
        //（unref 后若事件循环恰好只剩这个计时器，进程会先退出/TLA 报警，超时反而没人兜底）。
        // 正常路径（后台折叠先完成）会 clearTimeout，不会留下悬挂计时器。
        timer = setTimeout(() => resolve({ joined: false, timedOut: true, waitMs: Date.now() - t0 }), ms)
      })
      const settled = Promise.resolve(p).then(() => ({ joined: true, timedOut: false, waitMs: Date.now() - t0 }), () => ({ joined: true, timedOut: false, waitMs: Date.now() - t0 }))
      const out = await Promise.race([settled, timeout])
      if (timer) clearTimeout(timer)
      if (out.timedOut) console.log(`[contextinjector] fold-join-timeout step=${stepNo} sid=${sid} wait=${out.waitMs}ms>=${ms}ms (后台折叠仍在飞；本轮用当前 surface，折叠结果稍后落地)`)
      return out
    }
    // 轮末的廉价预检：surface 上还有"上次折叠之后"的节点才值得排队（否则纯属浪费一次调度）
    function hasFoldCandidate(session, surface, sid) {
      try {
        const st = stateOf(sid)
        const nodes = [...(surface?.nodes ?? [])]
        if (nodes.length === 0) return false
        return st.foldSeq < 0 ? (st.foldText === '') : nodes.some((seq) => seq > st.foldSeq)
      } catch { return false }
    }

    // #6 折叠时机**不缓存生效值**：与本模块其它 control 项（keepInject / condenseMinBytes / prompts）同规矩，
    //   每次触发现读 control.json（改档无需重启）；gate 在时点未知，故此处不对 ON/OFF 作断言。

    // 触发点被挡下时留一行可诊断日志（同一 sid+原因只记一次，不刷屏）。
    const _foldSkipLogged = new Set()
    const logFoldSkip = (where, reason, sid, extra) => {
      try {
        const k = where + '|' + reason + '|' + String(sid ?? '-')
        if (_foldSkipLogged.has(k)) return
        _foldSkipLogged.add(k)
        console.log(`[contextinjector] ${where}-skip reason=${reason} sid=${sid ?? '-'}${extra ? ' ' + extra : ''}`)
      } catch { /* 诊断失败绝不影响折叠 */ }
    }

    // ── 触发点 1：round 边界 —— **只 join，绝不折叠** ────────────────────────────
    // 实测（2026-10-22 session-3655c2fe）：旧实现在 next() 之后同步 await foldAttempt，
    // 一次 748B 的浓缩跑了 60.1s，用户发消息后要等它结束才开始回答。折叠的唯一生产者是
    // 轮末（turn/end）后台任务；这里只做两件事：join 在飞折叠（带超时）、原样放行请求。
    // next() 必须在**所有路径**上恰好调用一次（包括 join 抛错）——故放到 try 之外。
    ctx.on('agent/pre-step', async ({ agent, messages, turn, step: stepNo }, next) => {
      // 每步开头补挂一次（无害：已存在即返回），躲开启动早期的层重建。
      try { ensureTranscriptExpandRegistered('pre-step') } catch { /* ignore */ }
      const claimed = messages?.length ?? 0
      let testFold = null
      try {
        const session = agent?.session
        const surface = session?.surface
        if (!session || !surface) {
          logFoldSkip('pre-step', 'no-session-or-surface', session ? sessionIdOf(session) : null)
        } else {
          const sid = sessionIdOf(session)
          const ctrl = readControl()
      const gate = gateFor(sid, ctrl, session, ctx).gate
          // 轮级诊断（claimed>0 每轮一条）：web 终端可见 —— 用于定位 pre-step 是否到达 / sid 与白名单是否匹配
          if (claimed > 0) console.log(`[contextinjector] round step=${stepNo} turn=${turn} sid=${sid} gate=${gate} enabled=${ctrl?.enabled === true} whitelist=${JSON.stringify(ctrl?.sessions ?? [])}`)
          if (gate !== 'off') {
            if (TRACE) {
              try { log('trace', { step: stepNo, turn, claimed, transcript: transcriptNodesOf(session.deriveMessages()) }) } catch { /* best-effort */ }
            }
            // 【v1.10.56 · 阻塞 join 回归】用户开压缩就是为了吃增益，新消息必须等压缩完再发。
            // 旧实现（v1.10.53）：非阻塞 join，新消息不等压缩完 ⇒ 本轮吃不到增益，压缩白做。
            // 现改回 await：pre-step 等压缩完成（带超时闸）再放行请求，保证每轮都吃到压缩增益。
            await joinFoldInFlight(sid, foldJoinTimeoutMs(ctrl), stepNo)
            // 回归通道（缺省关）：headless 单轮没有 turn/end 事件，仍允许在 pre-step 同步折一次。
            // 必须在 next() **之后**折（那时本轮 [A] 才在 surface 上）；生产路径不会走到这里。
            if (TEST_ROUND) testFold = { session, surface, sid, ctrl, gate, stepNo, turn, claimed }
          }
        }
      } catch (err) {
        log('handler-error', { error: String(err?.message ?? err) })
      }
      const decision = await next()
      if (testFold) {
        try { await foldAttempt({ ...testFold, trigger: 'pre-step' }) } catch (err) { log('handler-error', { error: String(err?.message ?? err) }) }
      }
      return decision
    })

    // ── 触发点 2：turn/end 后台折（**唯一的生产折叠触发点**）──────────────────────
    // turn/end 是必然发生的会话事件。debounce 400ms 等 surface 落定后登记后台折叠；
    // 折叠结果落 last-fold.json → 面板与 LOG 立即刷新，下一轮 pre-step 只需 join。
    // 旧的 agent/turn-stopping 触发点已删除：本栈实测它 0 次有效折叠（EXTREASON 的 next-step
    // 让它几乎不派发），留着只会制造第二套并行状态。现在同一时刻最多一个后台折叠。
    const _turnEndTimers = new Map() // sid -> timer
    // 【v1.10.20 · 真机事故 2026-09-12（session-0cea2d8f，会话被撑到 830K token 后 DSH 触发自带 compaction）】
    //   DSH 的 compaction 会先 snapshot surface、再让模型总结，结束时校验"surface 没变"；而我们的折叠
    //   在同一时间提交了一个 `surfaceOp replace` ⇒ DSH 报
    //   `compaction: session surface changed during summarization` 并**放弃压缩**，下一轮再撞上下文上限、
    //   再触发 compaction、再被我们打断……形成死循环（日志实测连续两轮同样报错）。
    //   对策：跟踪每个会话的 compaction 在飞状态（DSH 会发 `compaction/start` / `compaction/end` 事件），
    //   在折叠**登记时**与**提交前**各查一次 ⇒ 让路给 DSH，等下一轮再折。折叠本身不丢内容，只是延后。
    const _compacting = new Set() // sid：DSH 正在对它会话做 compaction
    // 【v1.10.75 · 封存当前卷】原生压缩结束后调用一次（非自身、非错误）。
    //   做三件事，顺序不能反：
    //     ① 先把**当前卷**的转录原文落盘（sealed/<sid>/v<N>.json + 索引），这是"封存"的实体；
    //     ② 记 baseRound（继承轮次的下限）与 resumeAfterSeq（原生摘要覆盖到的最后 seq）；
    //     ③ 再把会话基线切到新卷：foldText 清空、foldSeq = resumeAfterSeq、foldRound 保留（续号）。
    //   失败语义：落盘失败 ⇒ 不封存、不清基线（宁可重复注入一次，也不丢历史且不知道丢在哪）。
    function sealVolume(sid, st, session, compactionId) {
      const b = nativeBoundaryOf(session, compactionId)
      // 只有"摘要给出"的边界是单调的，才能拿来做 `seq > boundary` 过滤；检查点边界只用于位置切分。
      const resumeAfterSeq = b.source === 'summary' ? b.seq : -1
      const boundary = b.seq
      const prev = readSealIndex(sid) ?? { sessionId: sid, baseRound: 0, resumeAfterSeq: -1, volumes: [] }
      const vols = Array.isArray(prev.volumes) ? [...prev.volumes] : []
      const v = vols.length + 1
      const text = stripSnapshotRows(st.foldText)
      let rec = null
      if (text !== '') {
        const fromSeq = Number.isFinite(st.foldSeq) && st.foldSeq >= 0 ? st.foldSeq : (Number.isFinite(prev.resumeAfterSeq) ? Number(prev.resumeAfterSeq) : -1)
        const meta = {
          v,
          sealedAt: Date.now(),
          nativeCompactionId: compactionId ?? null,
          rounds: roundRangeOf(text),
          seq: [fromSeq, boundary],
          bytes: text.length,
          sha256: hash256(text),
        }
        rec = meta
        try {
          mkdirSync(dirname(sealedVolumePath(sid, v)), { recursive: true })
          writeFileSync(sealedVolumePath(sid, v), JSON.stringify({ ...meta, text }, null, 2) + '\n', 'utf8')
          vols.push(meta)
        } catch (err) {
          console.error('[contextinjector] seal-volume write failed:', err?.message ?? err)
          return { sealed: false, reason: 'write-failed', v, boundary, baseRound: Number(st.foldRound) || 0 }
        }
      }
      const baseRound = Math.max(Number(prev.baseRound) || 0, Number(st.foldRound) || 0, Number(rec?.rounds?.[1]) || 0)
      const wrote = writeSealIndex(sid, {
        sessionId: sid,
        baseRound,
        resumeAfterSeq,
        boundarySeq: boundary,
        boundaryFrom: b.source,
        volumes: vols.slice(-50),
        updatedAt: Date.now(),
      })
      // 索引没落盘 ⇒ 不切基线：重启后会拿不到"哪些是封存卷"，那就会把旧卷再灌回来。
      // 宁可这次重复注入，也不要进入"知道丢了但不知道丢在哪"的状态。
      if (!wrote) return { sealed: false, reason: 'index-write-failed', v, boundary, boundaryFrom: b.source, resumeAfterSeq, baseRound }
      // 新卷（顺序：先把落盘做成功，再动内存基线）
        st.foldText = ''
        st.foldTextHash = null
      st.foldSeq = resumeAfterSeq
      st.lastSegSeq = resumeAfterSeq
      st.segCount = 0
      st.cumRawBytes = 0
      st.compactionId = null // 新卷 = 新的 UI 检查点行（旧行已被宿主总结或因封存而失效）
      st.seedChecked = false
      st.seeded = false
      st.freshVolume = true
      st.vol = v
      st.resumeAfterSeq = resumeAfterSeq
      st.boundarySeq = boundary
      st.sealEpoch = (Number(st.sealEpoch) || 0) + 1 // 让在飞折叠作废（见 foldBody 提交前的比对）
      st.foldRound = baseRound // ① 轮次继承 ② 新卷起点
      return { sealed: rec !== null, v, boundary, boundaryFrom: b.source, resumeAfterSeq, bytes: rec ? rec.bytes : 0, rounds: rec ? rec.rounds : null, baseRound }
    }
    ctx.on('session/event', (a, b) => {
      try {
        const ev = (b && typeof b === 'object' && typeof b.type === 'string') ? b
          : (a && typeof a === 'object' && typeof a.type === 'string' ? a : null)
        if (!ev) return
        if (ev.type !== 'compaction/start' && ev.type !== 'compaction/end') return
        if (isSelfCompactionId(ev?.data?.compactionId)) return // 自己提交的折叠生命周期，不需要让路
        const session = (a && (a.id || a.sessionId || a.surface)) ? a : (ev.session ?? a?.session ?? null)
        const sid = sessionIdOf(session) ?? ev?.data?.sessionId ?? null
        if (!sid) return
        const bare = sanitizeSid(String(sid).replace(/^session-?/i, ''))
        const nativeFile = join(NATIVE_COMPACTION_DIR, bare + '.json')
        if (ev.type === 'compaction/start') {
          _compacting.add(sid)
          try {
            mkdirSync(NATIVE_COMPACTION_DIR, { recursive: true })
            writeFileSync(nativeFile, JSON.stringify({ sessionId: sid, startedAt: Date.now() }) + '\n', 'utf8')
          } catch { /* 观测面 */ }
          console.log(`[contextinjector] DSH compaction 开始（sid=${sid}）⇒ 让路：本次不提交折叠，避免 "surface changed during summarization"`)
        } else {
          _compacting.delete(sid)
          try { rmSync(nativeFile, { force: true }) } catch { /* 观测面 */ }
          console.log(`[contextinjector] DSH compaction 结束（sid=${sid}${ev?.data?.error ? ' err=' + String(ev.data.error).slice(0, 80) : ''}）`)
          // 【v1.10.75 · 卷封存（取代 v1.10.74 的"清基线"）】
          //   实测（2026-11-11，session-64963da1 / spark 131072 窗口）：DSH 原生压缩把插件的折叠
          //   检查点一起总结掉之后，旧基线仍指向压缩前的整份转录，下一折不把宿主已总结的内容重新灌回
          //   上下文（v1.10.74 修的问题），而且旧卷在原生摘要覆盖范围里已无信息增量。
          //   现在把旧卷**封存**（原文落盘、不再进上下文），新卷继承轮次、只从原生摘要边界之后缀增。
          //   原生压缩报错（surface 未变）时不动基线：没有新总结可以接管，封存只会白白切断连续转录。
          if (nativeCompactionResetOn(readControl())) {
            if (ev?.data?.error) {
              console.log('[contextinjector] 原生压缩失败 ⇒ 不封存（基线保持，等下一次成功压缩再交接）')
            } else {
              const st = stateOf(sid)
              // v1.10.91 (DSH 0.4.x automatic pressure compaction can fire at the very first
              // pre-step after a process restart, before any turn-end fold re-seeds memory).
              // Recover the live baseline from the on-disk last-fold snapshot so the old
              // volume is sealed and round numbering inherits; skip if that snapshot is
              // already in the seal index (prevents double-sealing the same transcript).
              {
                const liveNow = st.foldText !== '' || (Number.isFinite(st.foldSeq) && st.foldSeq >= 0) || (Number(st.segCount) || 0) > 0
                if (!liveNow && !st.freshVolume) {
                  try {
                    const bare = sanitizeSid(String(sid).replace(/^session-?/i, ''))
                    const lfFile = join(LAST_FOLD_PER, bare + '.json')
                    if (existsSync(lfFile)) {
                      const lf = JSON.parse(readFileSync(lfFile, 'utf8'))
                      const full = typeof lf?.full === 'string' ? stripSnapshotRows(lf.full) : ''
                      const prevIdx = readSealIndex(sid)
                      const alreadySealed = Array.isArray(prevIdx?.volumes) && prevIdx.volumes.some((v) => v && v.sha256 === hash256(full))
                      if (full !== '' && !alreadySealed) {
                        st.foldText = full
                        st.foldTextHash = hash256(full)
                        st.foldSeq = Number.isFinite(lf?.foldSeq) ? lf.foldSeq : (Number.isFinite(st.foldSeq) ? st.foldSeq : -1)
                        st.foldRound = Math.max(Number(st.foldRound) || 0, Number(lf?.round) || 0)
                        st.segCount = 0
                        st.seedChecked = true
                        st.seeded = true
                        if (String(process.env.DSH_CONTEXTINJECTOR_DEBUG_NATIVE ?? '') === '1') console.error(`[contextinjector] native-seal-recover sid=${sid} fullBytes=${Buffer.byteLength(full, 'utf8')} round=${st.foldRound}`)
                      }
                    }
                  } catch (err) { try { console.error('[contextinjector] native-seal-recover failed:', err?.message ?? err) } catch { /* ignore */ } }
                }
              }
              // 本插件在该会话还没有任何卷（从未折过）⇒ 无可封存、也无可继承：不落任何文件，
              // 新卷语义由 foldBody 的 leadCut（最后一条宿主检查点之后）自然成立。
              const hasLiveVolume = st.foldText !== '' || (Number.isFinite(st.foldSeq) && st.foldSeq >= 0) || (Number(st.segCount) || 0) > 0
              if (String(process.env.DSH_CONTEXTINJECTOR_DEBUG_NATIVE ?? '') === '1') console.error(`[contextinjector] native-seal-debug sid=${sid} hasLiveVolume=${hasLiveVolume} foldBytes=${String(st.foldText ?? '').length} foldSeq=${st.foldSeq} segCount=${st.segCount} fresh=${st.freshVolume} session=${!!session} compactionId=${ev?.data?.compactionId ?? '-'}`)
              if (!hasLiveVolume && !st.freshVolume) {
                try { log('native-compaction-noop', { sid, reason: 'no-live-volume' }) } catch { /* 观测面 */ }
              } else {
                const r = sealVolume(sid, st, session, ev?.data?.compactionId ?? null)
                try { log('native-compaction-seal', { sid, ...r }) } catch { /* 观测面 */ }
                if (r.sealed) {
                  console.log(`[contextinjector] 原生压缩 ⇒ 封存第 ${r.v} 卷（${r.bytes}B，轮次 ${r.rounds?.[0] ?? '?'}–${r.rounds?.[1] ?? '?'}，边界 seq=${r.boundary}/${r.boundaryFrom}）；新卷继承轮次 ${r.baseRound}、只从边界之后缀增`)
                } else {
                  console.log(`[contextinjector] 原生压缩 ⇒ 无旧卷可封存（基线为空 / 落盘失败 ${r.reason ?? ''}），边界 seq=${r.boundary}/${r.boundaryFrom}，新卷继承轮次 ${r.baseRound}`)
                }
              }
            }
          }
        }
      } catch (err) {
        // 观测面永不抛，但也不能静默吞掉（原生压缩交接失败会让旧卷既不封存也不换卷）。
        try { console.error(`[contextinjector] compaction-event handler error: ${err?.stack ?? err?.message ?? err}`) } catch { /* ignore */ }
      }
    })
    // 供 foldBody 在提交前复查（登记时查一次、提交前再查一次，两道）
    const isCompacting = (sid) => !!sid && _compacting.has(sid)
    // v1.10.81：子代理 turn/end 已落盘但宿主随后很快 detach；除了 400ms 后台定时器兜底，
    // 还登记一次 pending，让宿主结算时 awaited 的 session/flush 在仍 attached 时优先提交。
    const _pendingFlushFold = new Map() // sid -> scheduleFold args
    // 仅用于 turn/end 兜底定时器：若 ctx.sessions 可用，确认原 Session 仍是 store 的活对象；
    // detached/replaced 时不进入 foldAttempt（避免必然的 append 拒绝日志）。服务不可得时不拦（兼容假宿主）。
    const sessionsService = () => {
      let svc = null
      try { if (typeof ctx?.get === 'function') svc = ctx.get('sessions') } catch { svc = null }
      if (!svc) { try { svc = ctx?.sessions ?? null } catch { svc = null } }
      return svc && typeof svc.get === 'function' ? svc : null
    }
    const sessionStillAttached = (sid, session) => {
      const svc = sessionsService()
      if (!svc) return true // 兼容不提供 sessions 服务的假宿主/旧宿主；不因此拦折
      try { return svc.get(sid) === session } catch { return true }
    }
    ctx.on('session/event', (a, b) => {
      try {
        const ev = (b && typeof b === 'object' && typeof b.type === 'string') ? b
          : (a && typeof a === 'object' && typeof a.type === 'string' ? a : null)
        if (!ev || ev.type !== 'turn/end') return
        // 【v1.10.5（协作 r4 O-13）】取参不能要求首参带 surface：否则下一行判 no-session-or-surface 后静默返回，
        //   表现为『既无 turn-end 也无 skip』（对方实测其会话已在白名单、gate=control）。
        const session = (a && (a.id || a.sessionId || a.surface)) ? a : (ev.session ?? a?.session ?? null)
        const surface = session?.surface ?? session?.deriveSurface?.() ?? null
        if (!session || !surface) { logFoldSkip('turn-end', 'no-session-or-surface', session ? sessionIdOf(session) : null); return }
        const sid = sessionIdOf(session)
        const endedTurn = Number.isFinite(Number(ev?.data?.turn)) ? Number(ev.data.turn) : 0
        const ctrl = readControl()
        if (!foldAtTurnEndOn(ctrl)) { logFoldSkip('turn-end', 'switch-off', sid); return }
      const gate = gateFor(sid, ctrl, session, ctx).gate
        if (!foldGateOpen(ctrl, gate)) { logFoldSkip('turn-end', 'gate-' + gate, sid); return }
        if (!hasFoldCandidate(session, surface, sid)) { logFoldSkip('turn-end', 'no-candidate', sid); return }
        if (isSubagentSession(session) && sessionsService()) {
          // 宿主 finalize 的 awaited flush（正常结算/显式 stop）优先；400ms 定时器仅作仍 attached 时的兜底。
          _pendingFlushFold.set(sid, { session, surface, sid, ctrl, gate, stepNo: 0, turn: endedTurn, claimed: 0, trigger: 'turn-end' })
        }
        const prev = _turnEndTimers.get(sid)
        if (prev) clearTimeout(prev)
        const timer = setTimeout(() => {
          _turnEndTimers.delete(sid)
          try {
            const pending = _pendingFlushFold.get(sid)
            if (pending && pending.session === session) _pendingFlushFold.delete(sid) // 定时器接手后 flush 不再重复折
            if (!sessionStillAttached(sid, session)) { logFoldSkip('turn-end', 'detached-or-replaced', sid); return }
            void scheduleFold({ session, surface, sid, ctrl, gate, stepNo: 0, turn: ev?.data?.turn ?? 0, claimed: 0, trigger: 'turn-end' })
          } catch (err) { console.error('[contextinjector] turn-end schedule failed:', err?.message ?? err) }
        }, 400)
        _turnEndTimers.set(sid, timer)
      } catch (err) { console.error('[contextinjector] turn-end hook failed:', err?.message ?? err) }
    })
    // 宿主 subagent finalize 在 dispose/detach 前 await sessions.flush(session)。
    // 仅处理刚登记的子代理 pending turn；主会话的 flush 不触发任何折叠。
    ctx.on('session/flush', async (session) => {
      try {
        // 【v1.10.82】session/flush 是宿主通用持久性屏障，不只由 subagent finalize 触发：
        //   dsh-session-projection-cache 在自己的 session/event(turn/end) 回调里同步调用
        //   ctx.sessions.flush(session)，此时外层 Session.commit 仍处于 entry.appending=true。
        //   RCS 的 session/event 已登记 pending 后，这里的旧实现会同步清 pending/清 timer 并
        //   立即 scheduleFold→append(compaction/start)，被宿主 publicationEntry 以
        //   `cannot reenter while another append is being published` 拒绝，且 pending 已丢。
        //   先让出一个微任务再读取/认领 pending：外层同步发布必定结束，appending 已复位；
        //   宿主 await 本回调，因此 finalize 仍会等到四事件提交后才继续 detach。
        //   微任务先于 400ms 定时器执行，且认领发生在让出之后 ⇒ 两种监听器注册顺序、
        //   并发的多次 flush 都只会有一个认领者（sessionStillAttached 在让出后再查）。
        await Promise.resolve()
        const sid = sessionIdOf(session)
        const pending = _pendingFlushFold.get(sid)
        if (!pending || pending.session !== session) {
          // 【v1.10.83 · Tgroup await 并发】Tgroup 的模型调用可让 fold 在基准结果后 await
          //   几十秒。第一次 flush（projection-cache 同步触发）可能已认领 pending 并启动在飞折叠；
          //   随后 manager finalize 的 flush 读到无 pending 就提前返回，宿主会 detach 掉 session，
          //   折叠回来提交时被拒绝。无 pending 但同 sid 仍有在飞 fold 时必须等它（退款/回退也算 done），
          //   让 finalize 的 awaited flush 一直保持 attached 到提交/回退完成。
          const inflight = foldInFlight.get(sid)
          if (inflight) { try { await inflight } catch { /* ignore */ } }
          return
        }
        _pendingFlushFold.delete(sid)
        const timer = _turnEndTimers.get(sid)
        if (timer) { clearTimeout(timer); _turnEndTimers.delete(sid) }
        if (!sessionStillAttached(sid, session)) { logFoldSkip('session-flush', 'detached-or-replaced', sid); return }
        await scheduleFold(pending)
      } catch (err) { console.error('[contextinjector] session-flush fold failed:', err?.message ?? err) }
    })
  },
}
// 测试/诊断句柄（named export 不影响 cordis 按 default 加载插件）
export { writeFoldIndex, condenseMode, perSessionMode, condenseText, callIndexFromEvents, isToolResultMsg, toolResultCallId, toolVerdictTag, boundedPreview, rawPtrMinBytesOf, extractKeys, applyCondense, guardText, restoreText, verifyAgainstSource, occursWhole, rawAppend, sanitizeSid, llmOf, resolveCondenseRoute, llmText, tgroupModelCall, minBytesOf, keepInjectOn, isDshInjected, isInjectedUser, foldAtTurnEndOn, foldGateOpen, foldJoinTimeoutMs, foldMinShadowBytesOf, nativeCompactionResetOn, transcribeIncremental, enterFoldInflight, exitFoldInflight, foldInflightFile, paybackOf, paybackMeasured, messageBytes, blockTextOf, seedFoldState, isSystemPromptDelta, isEmptySystemPromptRetire, rawBackfillResolver }

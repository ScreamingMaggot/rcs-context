# =============================================================================
# StateCompiler 直装安装器（EXTREASON 外置推理 + CONTEXTinjector + LOGcompiler + WebUI 面板）
# 目标：把 EXTREASON 外置推理插件（extreason.mjs）、CONTEXTinjector 注入插件、LOGcompiler 转录插件、
#       与 contextinjector-webui 面板一并直装进任意 DSH_HOME 的 web profile（web 是唯一支持目标）。
#
# 用法：
#   .\install.ps1 [-DSH_HOME <dir>] [-DshInstall <dsh安装根>] [-Force]
#   -DSH_HOME    目标 DSH 配置家目录（缺省 %DSH_HOME% 或 ~/.dsh）
#   -DshInstall  可选：DSH 运行时安装根，用于探测 @deepseek-ai/dsh 版本（不符给黄字警告，不阻断）
#   -Force       覆盖已存在的同名备份
#
# 幂等：重复运行不重复插 insert、不重复复制（有变化才覆盖，先备份）。
# 回滚：见同目录 uninstall.ps1。
# =============================================================================
param(
  [string]$DSH_HOME = $env:DSH_HOME,
  [string]$DshInstall = '',
  [switch]$Force
)
$ErrorActionPreference = 'Stop'

# ---- 源（本发布目录自身）----------------------------------------------------
$src = $PSScriptRoot
$pluginCtx = Join-Path $src 'web\contextinjector.mjs'
$pluginBudget = Join-Path $src 'web\transcript-budget.mjs'
$pluginLg  = Join-Path $src 'web\logcompiler.mjs'
# EXTREASON 外置推理插件（发布包顶层 extreason.mjs → 落位 profiles/web/extreason.mjs）
$pluginEx  = Join-Path $src 'web\extreason.mjs'
$pluginMem = Join-Path $src 'web\memory.mjs'
$pluginJan = Join-Path $src 'web\memory-janitor.mjs'
$pluginVec = Join-Path $src 'web\memory-vec.mjs'
$pluginTrace = Join-Path $src 'web\memory-trace.mjs'
# Cycle 2 semantic layer. ledger-online.mjs is the host entry; it imports the bridge
# from the same profile directory after installation.
$pluginDurability   = Join-Path $src 'web\memory-durability.mjs'
$pluginProposals    = Join-Path $src 'web\memory-proposals.mjs'
$pluginProposalStore= Join-Path $src 'web\memory-proposal-store.mjs'
$pluginLedgerCore   = Join-Path $src 'web\memory-ledger-core.mjs'
$pluginLedger       = Join-Path $src 'web\memory-ledger.mjs'
$pluginObservations = Join-Path $src 'web\memory-observations.mjs'
$pluginBridge       = Join-Path $src 'web\memory-online-bridge.mjs'
$pluginLedgerOnline = Join-Path $src 'web\ledger-online.mjs'
$pluginCond= Join-Path $src 'condense\chunk.mjs'
$pluginIvr = Join-Path $src 'condense\ivr.mjs'
$webuiDir  = Join-Path $src 'contextinjector-webui'

# ---- 目标 -------------------------------------------------------------------
if ([string]::IsNullOrWhiteSpace($DSH_HOME)) {
  $DSH_HOME = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.dsh'
}
$DSH_HOME = [IO.Path]::GetFullPath($DSH_HOME)
$prof = 'web'
$profDir = Join-Path $DSH_HOME (Join-Path 'profiles' $prof)
$patch   = Join-Path $profDir 'cordis.patch.yml'
$nmPkg   = Join-Path $DSH_HOME 'profiles\node_modules\contextinjector-webui'

function Col($c,$m){ Write-Host $m -ForegroundColor $c }
function U8($p){ return [IO.File]::ReadAllText($p, [Text.Encoding]::UTF8) }
function U8W($p,$s){ [IO.File]::WriteAllText($p, $s, (New-Object Text.UTF8Encoding($false))) }

# ---- 源完整校验 -------------------------------------------------------------
foreach ($f in @($pluginCtx,$pluginBudget,$pluginLg,$pluginEx,$pluginMem,$pluginJan,$pluginVec,$pluginTrace,$pluginDurability,$pluginProposals,$pluginProposalStore,$pluginLedgerCore,$pluginLedger,$pluginObservations,$pluginBridge,$pluginLedgerOnline,$pluginCond,$pluginIvr)) {
  if (-not (Test-Path -LiteralPath $f)) { Col Red "缺少发布文件: $f"; exit 1 }
}
if (-not (Test-Path -LiteralPath (Join-Path $webuiDir 'package.json'))) { Col Red "缺少 webui 包: $webuiDir"; exit 1 }

# ---- 目标目录校验 -----------------------------------------------------------
if (-not (Test-Path -LiteralPath $DSH_HOME)) { Col Red "DSH_HOME 不存在: $DSH_HOME"; exit 1 }
if (-not (Test-Path -LiteralPath $profDir)) {
  Col Red "web profile 目录不存在: $profDir`n请确认这是 DSH 的 DSH_HOME（应含 profiles\$prof\）。需要先初始化该 profile。"; exit 1
}

# ---- DSH 版本探测（可选，警告不阻断）-----------------------------------------
$probeNote = ''
if (-not [string]::IsNullOrWhiteSpace($DshInstall)) {
  $pkg = Join-Path $DshInstall 'node_modules\@deepseek-ai\dsh\package.json'
  if (Test-Path -LiteralPath $pkg) {
    try {
      $v = (Get-Content -LiteralPath $pkg -Raw | ConvertFrom-Json).version
      $verifiedDsh = @('0.3.0-rc.1', '0.2.2-rc.2', '0.2.2-rc.1', '0.2.1-rc.3', '0.2.1-rc.2', '0.2.0-rc.2', '0.1.7-rc.2', '0.1.5-rc.2', '0.1.1-rc.2')
      if ($verifiedDsh -notcontains $v) {
        Col Yellow ("警告：DSH 版本 {0}，本插件验证过的版本为 {1}（agent/pre-step、surfaceOp replace、ctx.llm、client 注入面）。若遇异常请先核对该版本。" -f $v, ($verifiedDsh -join ' / '))
      } else { Col Green "DSH 版本 ${v} 在已验证清单内。" }
    } catch { Col Yellow '无法读取 dsh package.json 做版本探测，跳过（请自行核对外部，本安装仍继续）。' }
  } else { Col Yellow '未在指定 DshInstall 找到 @deepseek-ai/dsh，跳过版本探测。' }
} else {
  Col Yellow '未提供 -DshInstall，跳过 DSH 版本探测。本插件已在 @deepseek-ai/dsh 0.1.5-rc.2 ~ 0.3.0-rc.1 上验证，装到其它版本前请先核实。'
}

# ---- 备份（到 <DSH_HOME>/.statecompiler-backup-<stamp>）-----------------------
$stamp = Get-Date -Format 'yyyyMMddHHmmssfff'
$bk = Join-Path $DSH_HOME ('.statecompiler-backup-' + $stamp)
New-Item -ItemType Directory -Path $bk -Force | Out-Null
$hadAny = $false
if (Test-Path -LiteralPath (Join-Path $profDir 'contextinjector.mjs')) { Copy-Item -LiteralPath (Join-Path $profDir 'contextinjector.mjs') -Destination (Join-Path $bk 'contextinjector.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath (Join-Path $profDir 'transcript-budget.mjs')) { Copy-Item -LiteralPath (Join-Path $profDir 'transcript-budget.mjs') -Destination (Join-Path $bk 'transcript-budget.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath (Join-Path $profDir 'logcompiler.mjs'))    { Copy-Item -LiteralPath (Join-Path $profDir 'logcompiler.mjs')    -Destination (Join-Path $bk 'logcompiler.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath (Join-Path $profDir 'extreason.mjs'))      { Copy-Item -LiteralPath (Join-Path $profDir 'extreason.mjs')      -Destination (Join-Path $bk 'extreason.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath (Join-Path $profDir 'memory.mjs'))         { Copy-Item -LiteralPath (Join-Path $profDir 'memory.mjs')         -Destination (Join-Path $bk 'memory.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath (Join-Path $profDir 'memory-janitor.mjs')) { Copy-Item -LiteralPath (Join-Path $profDir 'memory-janitor.mjs') -Destination (Join-Path $bk 'memory-janitor.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath (Join-Path $profDir 'memory-vec.mjs'))     { Copy-Item -LiteralPath (Join-Path $profDir 'memory-vec.mjs')     -Destination (Join-Path $bk 'memory-vec.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath (Join-Path $profDir 'memory-trace.mjs'))   { Copy-Item -LiteralPath (Join-Path $profDir 'memory-trace.mjs')   -Destination (Join-Path $bk 'memory-trace.mjs') -Force; $hadAny = $true }
$cycle2Names = @('memory-durability.mjs','memory-proposals.mjs','memory-proposal-store.mjs','memory-ledger-core.mjs','memory-ledger.mjs','memory-observations.mjs','memory-online-bridge.mjs','ledger-online.mjs')
foreach ($name in $cycle2Names) {
  $p = Join-Path $profDir $name
  if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $bk $name) -Force; $hadAny = $true }
}
if (Test-Path -LiteralPath $patch)                                     { Copy-Item -LiteralPath $patch -Destination (Join-Path $bk 'cordis.patch.yml') -Force; $hadAny = $true }
$tfFile = Join-Path $DSH_HOME 'profiles\toolfold\toolfold.mjs'
if (Test-Path -LiteralPath $tfFile) { Copy-Item -LiteralPath $tfFile -Destination (Join-Path $bk 'toolfold.mjs') -Force; $hadAny = $true }
# v2 §13 condense 共享纯模块（profiles/condense/chunk.mjs；logcompiler import ../condense/chunk.mjs）
$condFile = Join-Path $DSH_HOME 'profiles\condense\chunk.mjs'
if (Test-Path -LiteralPath $condFile) { Copy-Item -LiteralPath $condFile -Destination (Join-Path $bk 'condense-chunk.mjs') -Force; $hadAny = $true }
# #5 IVR 簿记模块（contextinjector import ../condense/ivr.mjs）
$ivrFile = Join-Path $DSH_HOME 'profiles\condense\ivr.mjs'
if (Test-Path -LiteralPath $ivrFile) { Copy-Item -LiteralPath $ivrFile -Destination (Join-Path $bk 'condense-ivr.mjs') -Force; $hadAny = $true }
if (Test-Path -LiteralPath $nmPkg) {
  $bkWebui = Join-Path $bk 'contextinjector-webui'
  New-Item -ItemType Directory -Path $bkWebui -Force | Out-Null
  Copy-Item -LiteralPath $nmPkg -Destination $bkWebui -Recurse -Force; $hadAny = $true
}
Col Green "备份目录: $bk"

# ---- 落位 -------------------------------------------------------------------
# 插件单文件 -> profiles/<prof>/（CONTEXTinjector import ../toolfold/toolfold.mjs → profiles/toolfold/）
Copy-Item -LiteralPath $pluginCtx -Destination (Join-Path $profDir 'contextinjector.mjs') -Force
Copy-Item -LiteralPath $pluginBudget -Destination (Join-Path $profDir 'transcript-budget.mjs') -Force
Copy-Item -LiteralPath $pluginLg  -Destination (Join-Path $profDir 'logcompiler.mjs') -Force
Copy-Item -LiteralPath $pluginEx  -Destination (Join-Path $profDir 'extreason.mjs') -Force
Copy-Item -LiteralPath $pluginMem -Destination (Join-Path $profDir 'memory.mjs') -Force
Copy-Item -LiteralPath $pluginJan -Destination (Join-Path $profDir 'memory-janitor.mjs') -Force
Copy-Item -LiteralPath $pluginVec -Destination (Join-Path $profDir 'memory-vec.mjs') -Force
Copy-Item -LiteralPath $pluginTrace -Destination (Join-Path $profDir 'memory-trace.mjs') -Force
Copy-Item -LiteralPath $pluginDurability    -Destination (Join-Path $profDir 'memory-durability.mjs') -Force
Copy-Item -LiteralPath $pluginProposals     -Destination (Join-Path $profDir 'memory-proposals.mjs') -Force
Copy-Item -LiteralPath $pluginProposalStore -Destination (Join-Path $profDir 'memory-proposal-store.mjs') -Force
Copy-Item -LiteralPath $pluginLedgerCore    -Destination (Join-Path $profDir 'memory-ledger-core.mjs') -Force
Copy-Item -LiteralPath $pluginLedger        -Destination (Join-Path $profDir 'memory-ledger.mjs') -Force
Copy-Item -LiteralPath $pluginObservations  -Destination (Join-Path $profDir 'memory-observations.mjs') -Force
Copy-Item -LiteralPath $pluginBridge        -Destination (Join-Path $profDir 'memory-online-bridge.mjs') -Force
Copy-Item -LiteralPath $pluginLedgerOnline  -Destination (Join-Path $profDir 'ledger-online.mjs') -Force
$tfDir = Join-Path $DSH_HOME 'profiles\toolfold'
if (-not (Test-Path -LiteralPath $tfDir)) { New-Item -ItemType Directory -Path $tfDir -Force | Out-Null }
Copy-Item -LiteralPath (Join-Path $src 'toolfold\toolfold.mjs') -Destination (Join-Path $tfDir 'toolfold.mjs') -Force
# v2 §13 condense 纯模块 -> profiles/condense/（logcompiler import ../condense/chunk.mjs）
$condDir = Join-Path $DSH_HOME 'profiles\condense'
if (-not (Test-Path -LiteralPath $condDir)) { New-Item -ItemType Directory -Path $condDir -Force | Out-Null }
Copy-Item -LiteralPath (Join-Path $src 'condense\chunk.mjs') -Destination (Join-Path $condDir 'chunk.mjs') -Force
Copy-Item -LiteralPath (Join-Path $src 'condense\ivr.mjs') -Destination (Join-Path $condDir 'ivr.mjs') -Force
# webui 包 -> profiles/node_modules/contextinjector-webui/
$nmParent = Join-Path $DSH_HOME 'profiles\node_modules'
if (-not (Test-Path -LiteralPath $nmParent)) { New-Item -ItemType Directory -Path $nmParent -Force | Out-Null }
if (Test-Path -LiteralPath $nmPkg) { Remove-Item -LiteralPath $nmPkg -Recurse -Force }
Copy-Item -LiteralPath $webuiDir -Destination $nmPkg -Recurse -Force

# ---- cordis.patch.yml 幂等插 insert -------------------------------------------
# 四条 insert（contextinjector / logcompiler / contextinjector-webui / extreason）**逐条判定**：
#   · 判定用行锚定的 `- id: <id>` 正则，而不是 `$txt.Contains('id: ...')`——后者有子串陷阱
#     （`id: contextinjector-webui` 也包含 `id: contextinjector`）；
#   · 非空 patch 层只追加**缺的那几条**，否则从"已有前三条"的旧安装升级时会重复插入前三条
#     （同 id 插入两次 ⇒ 插件被装载两遍）。
$hdrLine = "`n# ---- StateCompiler: EXTREASON + CONTEXTinjector + LOGcompiler + Memory + WebUI (installed) ----`n"
$entryYaml = [ordered]@{
  'contextinjector'       = "- insert:`n    - id: contextinjector`n      name: './contextinjector.mjs'`n"
  'logcompiler'           = "- insert:`n    - id: logcompiler`n      name: './logcompiler.mjs'`n"
  'contextinjector-webui' = "- insert:`n    - id: contextinjector-webui`n      name: 'contextinjector-webui'`n"
  'extreason'             = "- insert:`n    - id: extreason`n      name: './extreason.mjs'`n"
  'memory'                = "- insert:`n    - id: memory`n      name: './memory.mjs'`n"
  'ledger-online'         = "- insert:`n    - id: ledger-online`n      name: './ledger-online.mjs'`n"
  # 0.1.7+ 新增的 dsh_plugin_packages 请求扩展与折叠（改写历史）互斥：折叠档位下会让请求秒败。
  # rc.2 无此特性 ⇒ 对 web profile 关闭该遥测扩展，恢复与历史批次同构的宿主语义。
  'plugin-package-inventory-deepseek' = "- id: plugin-package-inventory-deepseek`n  config:`n    enabled: false`n"
}
# 该兼容补丁只对**确实带此扩展的宿主**有意义：旧宿主没有该插件，未知 id 的 patch 可能干扰启动。
# 三段式判定：找到→保留；能定位安装根但确无→跳过；一个候选根都解析不出→保留（对现代宿主 fail-safe）。
function Test-InventoryPlugin([string]$root) {
  if ([string]::IsNullOrWhiteSpace($root)) { return $false }
  # 0.2.2 起 npm 扁平安装把该插件提升到 node_modules/@deepseek-ai/ 下（无 dsh/ 中间层）；
  # 旧宿主则是嵌套布局。两种都要认，否则判定为"宿主无此扩展"而漏发禁用补丁，
  # 折叠档位下 dsh_plugin_packages 请求扩展会让请求秒败。
  $flat = Join-Path $root 'node_modules\@deepseek-ai\dsh-plugin-package-inventory-deepseek'
  if (Test-Path -LiteralPath $flat) { return $true }
  $p = Join-Path $root 'node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-plugin-package-inventory-deepseek'
  if (Test-Path -LiteralPath $p) { return $true }
  $p2 = Join-Path $root '@deepseek-ai\dsh\node_modules\@deepseek-ai\dsh-plugin-package-inventory-deepseek'
  return (Test-Path -LiteralPath $p2)
}
$invCands = @()
if ($DshInstall) { $invCands += $DshInstall }
try { $npmRoot = (& npm root -g 2>$null); if ($npmRoot) { $invCands += $npmRoot.Trim() } } catch { }
if ($env:APPDATA) { $invCands += (Join-Path $env:APPDATA 'npm\node_modules') }
$invFound = $false; $invAnyRoot = $false
foreach ($c in $invCands) { if (-not [string]::IsNullOrWhiteSpace($c) -and (Test-Path -LiteralPath $c)) { $invAnyRoot = $true; if (Test-InventoryPlugin $c) { $invFound = $true; break } } }
if (-not $invFound -and $invAnyRoot) {
  $entryYaml.Remove('plugin-package-inventory-deepseek') | Out-Null
  Col Yellow '宿主未含 dsh_plugin_packages 扩展（旧版本）→ 跳过该项兼容补丁（不影响插件功能）。'
}
$block = $hdrLine + (-join @($entryYaml.Values))
function Has-InsertYaml($t, $id) { return ($t -match ("(?m)^\s*-\s*id:\s*" + [regex]::Escape($id) + '\s*$')) }
if (-not (Test-Path -LiteralPath $patch)) {
  U8W $patch ("# StateCompiler plugin patch layer (created by install.ps1)" + $block)
} else {
  $txt = U8 $patch
  $missing = @($entryYaml.Keys | Where-Object { -not (Has-InsertYaml $txt $_) })
  if ($missing.Count -gt 0) {
    # 空 patch 层占位（注释 + `[]`）：patch 层必须是**单个顶层数组**，在 `[]` 之后追加条目会得到
    # "文档分隔符后又有内容" ⇒ JSON/YAML 解析报错：
    #   failed to parse overlay cordis.patch.yml: end of the stream or a document separator is expected
    # （2026-09-10 实测事故：测试分支被复位成注释+[]，安装器追加三项后实例无法启动）
    # ⇒ 占位时**替换**该行，其余情况才追加。
    $lines = @($txt -split "`r?`n")
    $body = @($lines | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' -and -not $_.StartsWith('#') })
    $isEmptyPlaceholder = ($body.Count -le 1) -and (($body.Count -eq 0) -or ($body[0] -eq '[]'))
    if ($isEmptyPlaceholder) {
      $kept = @($lines | Where-Object { $_.Trim() -ne '[]' })
      $newTxt = ($kept -join "`n")
      if (-not $newTxt.EndsWith("`n")) { $newTxt += "`n" }
      U8W $patch ($newTxt + $block.TrimStart("`n"))
      Col Green '空 patch 层（注释 + []）→ 已用四项 insert + 一条兼容补丁替换占位（避免在 [] 之后追加导致 YAML 解析失败）。'
    } else {
      if (-not $txt.EndsWith("`n")) { $txt += "`n" }
      $add = $hdrLine + (-join @($missing | ForEach-Object { $entryYaml[$_] }))
      U8W $patch ($txt + $add)
      Col Green ("已追加缺的 {0} 条补丁项（{1}）。" -f $missing.Count, ($missing -join ', '))
    }
  } else {
    Col Yellow 'cordis.patch.yml 已含全部补丁项，跳过（幂等）。'
  }
}

# ---- 自校验 ----------------------------------------------------------------
$ok = $true
foreach ($need in @((Join-Path $profDir 'contextinjector.mjs'), (Join-Path $profDir 'transcript-budget.mjs'), (Join-Path $profDir 'logcompiler.mjs'), (Join-Path $profDir 'extreason.mjs'), (Join-Path $profDir 'memory.mjs'), (Join-Path $profDir 'memory-janitor.mjs'), (Join-Path $profDir 'memory-vec.mjs'), (Join-Path $profDir 'memory-trace.mjs'), (Join-Path $profDir 'memory-durability.mjs'), (Join-Path $profDir 'memory-proposals.mjs'), (Join-Path $profDir 'memory-proposal-store.mjs'), (Join-Path $profDir 'memory-ledger-core.mjs'), (Join-Path $profDir 'memory-ledger.mjs'), (Join-Path $profDir 'memory-observations.mjs'), (Join-Path $profDir 'memory-online-bridge.mjs'), (Join-Path $profDir 'ledger-online.mjs'), (Join-Path $DSH_HOME 'profiles\condense\chunk.mjs'), (Join-Path $DSH_HOME 'profiles\condense\ivr.mjs'), (Join-Path $nmPkg 'package.json'), (Join-Path $nmPkg 'lib\index.mjs'), (Join-Path $nmPkg 'lib\client.js'))) {
  if (-not (Test-Path -LiteralPath $need)) { Col Red "校验失败: $need"; $ok = $false }
}
$patchTxt = if (Test-Path -LiteralPath $patch) { U8 $patch } else { '' }
foreach ($id in $entryYaml.Keys) { if (-not (Has-InsertYaml $patchTxt $id)) { Col Red "补丁校验失败：缺补丁项 id: $id"; $ok = $false } }

if ($ok) {
  Col Green "`n安装完成（web profile）。"
  Col Green ("  插件: $profDir\contextinjector.mjs / logcompiler.mjs / extreason.mjs / memory.mjs / memory-janitor.mjs / memory-vec.mjs / memory-trace.mjs / ledger-online.mjs (+ Cycle2 语义模块)")
  Col Green ("  WebUI: $nmPkg")
  Col Yellow '下一步（重要）：'
  Col Yellow '  1) 重启 dsh web（client 装载器按名缓存，重启才生效；F5 不够）。'
  Col Yellow '  2) 打开会话「注入」tab：默认 CONTEXTinjector 关闭；LOGcompiler 默认全会话记录。'
  Col Yellow '     · 注入：在「当前会话」卡为会话选「工具折叠/单压缩/双压缩」即启用折叠；'
  Col Yellow '     · 日志：`logcompiler` 默认写 DSH_HOME/state-compiler/transcripts/<sid>.log，可在面板改目录/停用。'
  Col Yellow '     · 外置推理：EXTREASON 在主模型 reasoningEffort=off 时每轮自动跑只读子代理并注入 [R] 简报；关掉用 EXTREASON=0。'
  Col Yellow '  3) 本插件已在 @deepseek-ai/dsh 0.1.5-rc.2 ~ 0.3.0-rc.1 上验证。'
  Col Yellow ("  备份: $bk（uninstall.ps1 会用它回滚）")
} else {
  Col Red '安装校验未全通过，请检查上方输出；原文件已备份，可运行 uninstall.ps1 或从备份还原。'
  exit 1
}

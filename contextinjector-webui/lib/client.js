// Copyright (c) 2026 ScreamingMaggot. This source code is licensed under the MIT License.
// contextinjector-webui (client half) — "注入" tab in the conversation.view ring.
// Structured panel: workspace-grouped session whitelist + fold timeline.
// Data plane: fetch /api/context-inject/{status,config}; theme-aware via DSW tokens.
window.__ModuleLoader__.load({
	// 模块 id 必须是**包名**：加载器按包名索引客户端模块（官方插件注册 @deepseek-ai/dsh-client-ui-jobs，
	// dsh-context 注册 dsh-context）。旧写法 "contextinjector-webui/client" 与索引键不一致，
	// 模块注册成功却永远取不到 ⇒ 注入/记忆 tab 静默消失。
	id: "contextinjector-webui",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var React = require("react");
		var useState = React.useState, useEffect = React.useEffect, useRef = React.useRef;
		var e = React.createElement;

		// ---- theme-aware stylesheet (injected once; DSW tokens with safe fallbacks) ----
		var css = [
			".ci-root{font-size:13px;line-height:1.55;max-width:1240px;padding:14px 16px;color:var(--dsw-alias-label-primary,#e7e7ee)}",
			// 双栏（v1.10）：右栏承载管理（当前会话/白名单/日志编译），宽屏并排、窄屏 flex 自动回退单列
			".ci-cols{display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap}",
			".ci-main{flex:1 1 540px;min-width:0;max-height:72vh;overflow-y:auto;overscroll-behavior:contain;padding-right:2px;padding-bottom:16px}",
			".ci-rail{flex:1 1 260px;min-width:230px;max-width:360px;display:flex;flex-direction:column;gap:10px;max-height:72vh;overflow-y:auto;overscroll-behavior:contain;padding-right:2px;padding-bottom:16px}",
			".ci-main::-webkit-scrollbar,.ci-rail::-webkit-scrollbar{width:8px}",
			".ci-main::-webkit-scrollbar-thumb,.ci-rail::-webkit-scrollbar-thumb{background:rgba(127,127,150,.35);border-radius:4px}",
			".ci-hd{display:flex;align-items:center;gap:10px;margin-bottom:4px}",
			".ci-badge{width:8px;height:8px;border-radius:50%;flex:none}",
			".ci-on{background:#34c759;box-shadow:0 0 8px rgba(52,199,89,.7)}",
			".ci-off{background:rgba(120,120,140,.45)}",
			".ci-title{font-size:13px;font-weight:650;letter-spacing:.01em}",
			".ci-sub{font-size:11px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.75))}",
			// 「请求结构」默认收成一行摘要（节点数/总字节/前四组），明细按需展开，避免几百个节点铺满面板
			".ci-frames summary{cursor:pointer;list-style:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
			".ci-frames summary::-webkit-details-marker{display:none}",
			".ci-frames summary::before{content:'\\25B8';display:inline-block;width:10px;margin-right:3px;opacity:.7}",
			".ci-frames[open] summary::before{content:'\\25BE'}",
			".ci-frames[open] summary{white-space:normal;margin-bottom:4px}",
			".ci-frame-body{max-height:200px;overflow:auto;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.22));border-radius:7px;padding:4px 6px;margin-top:2px}",
			".ci-frame-body .g{display:flex;gap:8px;font-variant-numeric:tabular-nums}",
			".ci-frame-body .g b{margin-left:auto;font-weight:600}",
			".ci-frame-list{white-space:pre-wrap;word-break:break-all;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);font-size:10px;line-height:1.45;margin-top:4px;padding-top:4px;border-top:1px solid rgba(127,127,150,.15)}",
			".ci-sec{background:rgba(127,127,150,.06);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.22));border-radius:12px;padding:10px 12px;margin:10px 0}",
			".ci-sech{display:flex;align-items:center;gap:8px;margin:0 0 8px;font-size:11px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.75))}",
			".ci-toggle{display:inline-flex;align-items:center;gap:8px;cursor:pointer;user-select:none}",
			".ci-switch{width:34px;height:19px;border-radius:999px;border:1px solid rgba(127,127,150,.45);position:relative;transition:background .18s ease;flex:none;background:transparent}",
			".ci-switch:before{content:'';position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:currentColor;opacity:.75;transition:transform .18s ease}",
			".ci-on .ci-switch{background:rgba(52,199,89,.22);border-color:rgba(52,199,89,.6)}",
			".ci-on .ci-switch:before{transform:translateX(15px);opacity:1}",
			// LOGcompiler 区开关的独立 on 态（不加 ci-on，避免整行被涂绿，仅滑块位移+描边变绿）
			".ci-lg .ci-switch{background:transparent}",
			".ci-lgon .ci-switch{background:rgba(52,199,89,.22);border-color:rgba(52,199,89,.6)}",
			".ci-lgon .ci-switch:before{transform:translateX(15px);opacity:1}",
			".ci-grp{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.22));border-radius:10px;margin:6px 0;overflow:hidden}",
			".ci-grphd{display:flex;align-items:center;gap:8px;padding:7px 10px;cursor:pointer;font-size:12px;background:rgba(127,127,150,.05)}",
			".ci-grphd:hover{background:rgba(127,127,150,.1)}",
			".ci-caret{font-size:9px;transition:transform .15s ease;flex:none}",
			".ci-open .ci-caret{transform:rotate(90deg)}",
			".ci-chips{display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px 10px}",
			".ci-chip{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.3));border-radius:999px;padding:2px 8px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;color:inherit;transition:border-color .12s ease,background .12s ease}",
			".ci-chipon{border-color:rgba(100,140,255,.65);background:rgba(100,140,255,.13)}",
			".ci-arch{opacity:.45;text-decoration:line-through}",
			".ci-metrics{display:flex;flex-wrap:wrap;gap:4px 14px;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;margin-bottom:8px}",
			".ci-metric b{font-weight:650;color:var(--dsw-alias-label-primary,#e7e7ee)}",
			".ci-hr{border:none;border-top:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.16));margin:10px 0}",
			".ci-rnd{display:flex;gap:10px;margin:4px 0 10px}",
			".ci-rndtag{flex:none;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:10px;letter-spacing:.06em;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8));padding-top:3px;min-width:62px}",
			".ci-flow{flex:1;min-width:0}",
			".ci-msg{border-left:2px solid rgba(127,127,150,.18);padding:2px 10px 2px 12px;margin:3px 0}",
			".ci-u{border-left-color:rgba(120,160,255,.55)}",
			".ci-a{border-left-color:rgba(127,127,150,.14)}",
			// 外置推理简报（EXTREASON `[R]` 行）：独立色相（紫），与「你」(蓝)/「AI」(灰) 一眼可分
			".ci-r{border-left-color:rgba(178,130,255,.6)}",
			".ci-r .ci-role{color:rgba(198,160,255,.95)}",
			".ci-t{border-left:none;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;padding:1px 2px;margin:2px 0}",
			".ci-t-ok{color:#58c46b}",".ci-t-err{color:#ff6b6b}",
			// [Tgroup] 工具组：独立的派生记忆块。中性边框/底色 + DSW 明暗语义 token，绝不沿用 AI 灰杠或 [T] 的绿/红状态色。
			".ci-g{border-left:2px solid var(--dsw-alias-border-l2,rgba(127,127,150,.38));background:rgba(127,127,150,.055);border-radius:0 8px 8px 0;padding:5px 10px 5px 11px;margin:4px 0;color:var(--dsw-alias-label-primary,#e7e7ee)}",
			".ci-ghd{display:flex;align-items:center;flex-wrap:wrap;gap:4px 7px;margin-bottom:2px}",
			".ci-gtag{display:inline-block;font-size:10px;font-weight:700;letter-spacing:.08em;line-height:18px;padding:0 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.3));background:rgba(127,127,150,.1);color:var(--dsw-alias-label-primary,#e7e7ee)}",
			".ci-gsafe{font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.78))}",
			".ci-gmeta{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:10px;line-height:18px;padding:0 6px;border-radius:5px;background:rgba(127,127,150,.07);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8))}",
			".ci-gbytes{margin-left:auto;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8))}",
			".ci-gtext{margin-top:2px;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;line-height:1.5;color:var(--dsw-alias-label-primary,#e7e7ee);white-space:pre-wrap;word-break:break-word;cursor:pointer}",
			".ci-role{font-size:10px;font-weight:700;letter-spacing:.08em;margin-right:6px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7))}",
			".ci-text{white-space:pre-wrap;word-break:break-word;cursor:pointer}",
			".ci-clamp{display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}",
			".ci-actions{display:flex;gap:8px;margin-top:6px;flex-wrap:wrap}",
			".ci-btn{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.4));background:transparent;color:inherit;border-radius:7px;padding:3px 11px;font-size:12px;cursor:pointer}",
			".ci-btn:hover{background:rgba(127,127,150,.12)}",
			// 右键菜单（会话 chip → 导出 LOG / 复制会话 ID）【取自 RCS-0.1.0 返回包】
			".ci-ctx{position:fixed;z-index:9999;min-width:172px;padding:4px;border-radius:9px;background:var(--dsw-alias-bg-elevated,#22222b);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.45));box-shadow:0 10px 28px rgba(0,0,0,.45);font-size:12px}",
			".ci-ctx-hd{padding:3px 8px 6px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.75));font-size:11px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-bottom:1px solid rgba(127,127,150,.2);margin-bottom:4px}",
			".ci-ctx button{display:block;width:100%;text-align:left;border:0;background:transparent;color:inherit;font:inherit;padding:5px 8px;border-radius:6px;cursor:pointer}",
			".ci-ctx button:hover{background:rgba(127,127,150,.16)}",
			".ci-ctx button:disabled{opacity:.45;cursor:default}",
			".ci-ctx button:disabled:hover{background:transparent}",
			".ci-err{color:#ff6b6b;font-size:12px;margin:4px 0}",
			// v1.8/v1.9 压缩模型（面板）：provider/model 原生 select，直接从 DSH 已注册目录里选。
			// 深色主题下原生 select 弹出层 option 文字默认继承浅色（未悬停不可见）→ option 显式配色兜底。
			".ci-sel{font-family:inherit;font-size:11px;line-height:18px;color:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.35));border-radius:7px;padding:2px 6px;min-width:170px;max-width:250px}",
			".ci-sel option{color:#16161d;background:#fff}",
			// v1.7 composer dock：本会话压缩模式选择器（卡片上方一行，首轮发送前即可用）
			".cim-dock{box-sizing:border-box;max-width:var(--dsh-composer-card-max-width,760px);width:100%;margin:0 auto 6px;padding:0 12px;display:flex;align-items:center;gap:8px;font-size:11px;flex:none}",
			".cim-lb{color:var(--dsw-alias-label-secondary,rgba(180,180,195,.75));flex:none;letter-spacing:.02em}",
			".cim-chips{display:flex;gap:5px;flex-wrap:wrap;min-width:0}",
			".cim-chip{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.3));border-radius:999px;padding:1px 9px;cursor:pointer;color:inherit;background:transparent;font-size:11px;line-height:18px;white-space:nowrap;font-family:inherit;transition:border-color .12s ease,background .12s ease}",
			".cim-chip:hover{background:rgba(127,127,150,.12)}",
			".cim-on{border-color:rgba(100,140,255,.65);background:rgba(100,140,255,.13)}",
			".cim-hint{color:var(--dsw-alias-label-secondary,rgba(180,180,195,.6));font-size:10px;flex:none}",
			".ci-chart{width:100%;height:110px;display:block;background:rgba(127,127,150,.04);border-radius:8px;margin-top:4px}",
// ===== 上下文构成 / 趋势可视化（v1.11）：堆叠条、图例、预算 pill、按轮次与按折叠趋势 =====
			".ci-vmetrics{display:flex;flex-wrap:wrap;gap:3px 12px;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:11px;margin:2px 0 4px;font-variant-numeric:tabular-nums}",
			".ci-vmetrics b{font-weight:650;color:var(--dsw-alias-label-primary,#e7e7ee)}",
			".ci-vizbar{display:flex;width:100%;height:18px;border-radius:6px;overflow:hidden;background:rgba(127,127,150,.1);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.22));box-sizing:border-box;margin:7px 0 8px}",
			".ci-vseg{display:block;height:100%;min-width:1px;transition:width .2s ease}",
			".ci-cat-user{background:#5b9cff}.ci-cat-assistant{background:#4caf72}.ci-cat-tools{background:#e7a13a}.ci-cat-injected{background:#9b7fe3}.ci-cat-other{background:#8d97a8}.ci-cat-system{background:#e06c9f}",
			".ci-vlegend{display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:3px 12px}",
			".ci-vrow{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:1.5}",
			".ci-swatch{display:inline-block;width:8px;height:8px;border-radius:2px;flex:none}",
			".ci-vlb{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".ci-vnum{flex:none;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-variant-numeric:tabular-nums;font-size:10.5px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.78))}",
			".ci-vpill{display:inline-flex;align-items:center;border-radius:999px;padding:0 8px;line-height:18px;font-size:10px;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);border:1px solid rgba(127,127,150,.38);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.88));white-space:nowrap;font-weight:600;letter-spacing:.01em}",
			".ci-vpill-met{border-color:rgba(76,175,114,.55);background:rgba(76,175,114,.12);color:#56bd7c}",
			".ci-vpill-safe-partial{border-color:rgba(231,161,58,.58);background:rgba(231,161,58,.13);color:#f0b65c}",
			".ci-vpill-blocked-over-budget{border-color:rgba(255,99,99,.72);background:rgba(255,99,99,.16);color:#ff8b8b}",
			".ci-vpill-disabled{border-color:rgba(127,127,150,.38);background:rgba(127,127,150,.09);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.82))}",
			".ci-vbudget{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;margin:6px 0 2px}",
			".ci-vchips{display:flex;flex-wrap:wrap;gap:3px 5px;margin-top:4px}",
			".ci-vchip{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:10px;padding:0 6px;border-radius:5px;border:1px solid rgba(127,127,150,.28);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.82));line-height:17px;white-space:nowrap}",
			".ci-vchip-blocked{border-color:rgba(255,99,99,.4);background:rgba(255,99,99,.07);color:inherit}",
			".ci-vchip-degraded{border-color:rgba(231,161,58,.42);background:rgba(231,161,58,.08);color:inherit}",
			".ci-vsub{margin-top:5px;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.72));line-height:1.45;font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);word-break:break-word}",
			".ci-vtabs{display:inline-flex;gap:2px;padding:2px;border-radius:7px;background:rgba(127,127,150,.09);margin:8px 0 2px}",
			".ci-vtab{appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.82));font:inherit;font-size:11px;padding:2px 10px;border-radius:5px;cursor:pointer;line-height:18px}",
			".ci-vtab:hover{background:rgba(127,127,150,.1)}",
			".ci-vtab.on{background:rgba(100,140,255,.17);color:var(--dsw-alias-label-primary,#e7e7ee);font-weight:600;box-shadow:0 0 0 1px rgba(100,140,255,.3) inset}",
			".ci-vtrend{margin-top:5px}",
			".ci-vtmeta{font-size:10.5px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.76));margin-bottom:5px;line-height:1.45}",
			".ci-vroundplot{display:flex;align-items:stretch;gap:2px;height:146px;padding:4px 2px 0;border-radius:8px;background:rgba(127,127,150,.04);overflow-x:auto;overflow-y:hidden;box-sizing:border-box}",
			".ci-vcol{flex:1 1 0;min-width:9px;max-width:34px;display:flex;flex-direction:column;min-height:0;height:100%}",
			".ci-vstack{flex:1 1 auto;display:flex;flex-direction:column-reverse;justify-content:flex-start;min-height:0;width:100%;background:rgba(127,127,150,.07);border-radius:3px 3px 0 0;overflow:hidden}",
			".ci-vstack .ci-vseg{width:100%;min-height:1px;flex:none;transition:none}",
			".ci-vxl{flex:none;height:15px;text-align:center;font-size:8.5px;line-height:15px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.68));font-variant-numeric:tabular-nums;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);overflow:hidden}",
			".ci-vseries{display:flex;flex-wrap:wrap;gap:3px 10px;margin-top:6px;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.76))}",
			".ci-vfs{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}",
			".ci-vfsw{display:inline-block;width:8px;height:8px;border-radius:2px;flex:none}",
			".ci-vfb-transcript{background:#5b9cff}.ci-vfb-live{background:#35b9ad}.ci-vfb-raw{background:#9b7fe3}.ci-vfb-saved{background:#4caf72}",
			".ci-vplotcore{position:relative;height:148px;padding:4px 2px 4px;border-radius:8px;background:rgba(127,127,150,.04);box-sizing:border-box}",
			".ci-vfcols{position:relative;z-index:1;display:flex;align-items:stretch;gap:2px;height:100%;overflow-x:auto;overflow-y:hidden}",
			".ci-vfgroup{flex:1 1 0;min-width:12px;max-width:34px;display:flex;flex-direction:column;min-height:0}",
			".ci-vfbars{flex:1 1 auto;min-height:0;display:flex;align-items:flex-end;gap:1px}",
			".ci-vfbar{flex:1 1 0;min-width:0;display:block;border-radius:2px 2px 0 0;min-height:1px;transition:height .2s ease}",
			".ci-vmarkrow{flex:none;height:14px;line-height:14px;text-align:center;font-size:8px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7));font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);overflow:hidden}",
			".ci-vmark-met{color:#56bd7c}.ci-vmark-safe-partial{color:#f0b65c}.ci-vmark-blocked-over-budget{color:#ff7b7b}.ci-vmark-disabled{color:rgba(150,155,170,.8)}",
			".ci-vbudline{position:absolute;left:0;right:0;border-top:1px dashed rgba(231,161,58,.8);pointer-events:none;z-index:0;height:0}",
			".ci-vbudline span{position:absolute;right:3px;top:-14px;font-size:8.5px;line-height:12px;color:#e7a13a;background:rgba(127,127,150,.1);border-radius:3px;padding:0 3px;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);white-space:nowrap}",
			".ci-vempty{padding:4px 0}",
			"@media (prefers-color-scheme:light){.ci-cat-user{background:#3478e0}.ci-cat-assistant{background:#2e9a56}.ci-cat-tools{background:#c47a0c}.ci-cat-injected{background:#7957d1}.ci-cat-other{background:#69758a}.ci-cat-system{background:#c94a7d}.ci-vpill-met{color:#237a41}.ci-vpill-safe-partial{color:#9a5a00}.ci-vpill-blocked-over-budget{color:#b42323}.ci-vmark-met{color:#237a41}.ci-vmark-safe-partial{color:#9a5a00}.ci-vmark-blocked-over-budget{color:#b42323}.ci-vbudline span{color:#9a5a00}.ci-vfb-transcript{background:#3478e0}.ci-vfb-live{background:#16877e}.ci-vfb-raw{background:#7957d1}.ci-vfb-saved{background:#2e9a56}}",
			// 【在飞折叠】「上一轮输出压缩中…」脉冲点（琥珀 = 面板既有的警示色相，与绿=就绪/灰=停区分）
			".ci-pulse{width:8px;height:8px;border-radius:50%;flex:none;background:#ffb454;box-shadow:0 0 8px rgba(255,180,84,.75);animation:ci-pulse 1.1s ease-in-out infinite}",
			"@keyframes ci-pulse{0%,100%{opacity:.35;transform:scale(.82)}50%{opacity:1;transform:scale(1.12)}}",
			".ci-fin{color:rgba(255,190,110,.95)}",
			// 【会话页·在飞折叠】composer 操作行左侧的「压缩中」小标：行内 inline-flex（flex:none），
			//   与同排的档位选择器同字号 13px/20px ⇒ 只占行内位置、不改变行高，不挤动 DSH 自己的状态行。
			//   脉冲点复用上面的 .ci-pulse；色相与面板 .ci-fin 一致（琥珀 = 警示）。
			// v2.4 可见性（浅/深两套主题都要看得见）：描边/底色/脉冲点改用 DSH 自带的 warn 令牌族
			//   `--dsw-alias-state-warn-{primary,secondary,tertiary}`，**两套主题都给值**
			//   （dsh-client-ui-theme/lib/client.js:15369 浅色块 / :20674 深色块：
			//    primary=amber-500 #f59e0b、secondary=amber-400 #f7ad31、
			//    tertiary=琥珀底（浅 #fef5e7 / 深 #27241f）），
			//   且 DSH 自己的审批卡就是这套配方（dsh-client-ui-conversation/lib/client.js:6010：
			//   `.bqrRRG_strip{background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-primary)}`
			//   + `.bqrRRG_dot{background:var(--dsw-alias-state-warn-primary)}` 的 8px 点）。
			//   **文字色故意不用琥珀**：琥珀系文字在浅色主题的白卡片上对比度只有约 2.2:1（DSH 审批卡自己也是这个数），
			//   而"压缩中"是要被读到的状态字。故文字用主题 label-primary（浅=#0f1115 / 深=#f9fafb，
			//   在本胶囊底上对比度 ≈14:1~17:1），琥珀身份交给底色+描边+脉冲点三处承载。
			//   旧实现写死 `color:rgba(255,190,110,.95)`（约 1.6:1）⇒「小标其实在渲染，但用户看不见」是真实候选原因之一。
			".ci-foldchip{display:inline-flex;align-items:center;gap:6px;flex:none;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;box-sizing:border-box;padding:0 8px;border-radius:999px;border:1px solid var(--dsw-alias-state-warn-secondary,var(--dsw-static-amber-400,rgba(255,180,84,.5)));background:var(--dsw-alias-state-warn-tertiary,var(--dsw-static-amber-100,rgba(255,180,84,.14)));color:var(--dsw-alias-label-primary,#0f1115)}",
			// 胶囊内的脉冲点用同一族令牌（深色下更亮、浅色下更饱和），动画仍是上面那一套 @keyframes ci-pulse
			".ci-foldchip .ci-pulse{background:var(--dsw-alias-state-warn-primary,var(--dsw-static-amber-500,#f59e0b))}",
			// 【v1.10.39 · 宿主折叠行隐藏】宿主按 compaction 协议渲染的「上下文已压缩 / 已压缩 N 条…」
			//   每折一次占一行、越来越长。插件改为在 composer 左侧自绘一行紧凑状态（本折/累计比值 +
			//   压缩中/记忆编译中脉冲）；宿主行全部隐藏。宿主原生 compaction 由本插件另写
			//   native-compaction 标记并在同一行补回（见 FoldChip），不会静默丢失。
			'[class*="compactionRow"]{display:none!important}',
			// 完成后收成中性色（琥珀只留给“正在发生”的状态，不再长期占据注意）
			".ci-foldchip-done{border-color:var(--dsw-alias-border-l2,rgba(127,127,150,.3));background:transparent;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8));font-weight:400}",
			".ci-foldchips{display:inline-flex;align-items:center;gap:10px;flex-wrap:wrap;flex:none}",
			// ===== MEMORY 面板 =====
			".mem-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:10px 0}",
			"@media (max-width:900px){.mem-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}",
			".mem-kpi{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.22));border-radius:11px;padding:9px 11px;background:rgba(127,127,150,.04)}",
			".mem-kpi b{display:block;font-size:20px;line-height:1.2;font-weight:650;font-variant-numeric:tabular-nums}",
			".mem-kpi span{display:block;font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.75));margin-top:2px}",
			".mem-kpi.mem-warn b{color:var(--dsw-alias-state-warn-primary,#f59e0b)}",
			".mem-bars{display:flex;flex-direction:column;gap:7px}",
			".mem-bar{display:grid;grid-template-columns:112px minmax(40px,1fr) 44px;align-items:center;gap:8px;font-size:11px}",
			".mem-bar .k{font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.85));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".mem-track{display:block;height:7px;border-radius:99px;background:rgba(127,127,150,.14);overflow:hidden}",
			".mem-fill{display:block;height:100%;border-radius:99px;background:rgba(100,140,255,.72)}",
			".mem-bar .n{text-align:right;font-variant-numeric:tabular-nums;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace)}",
			".mem-ins{display:flex;flex-direction:column;gap:7px;max-height:300px;overflow:auto;overscroll-behavior:contain}",
			".mem-card{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.2));border-radius:10px;padding:8px 10px;background:rgba(127,127,150,.035)}",
			".mem-card-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
			".mem-key{font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);font-size:11px;padding:1px 7px;border-radius:6px;border:1px solid rgba(100,140,255,.4);background:rgba(100,140,255,.12)}",
			".mem-conf{font-size:10px;padding:1px 6px;border-radius:999px;border:1px solid rgba(127,127,150,.35);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.85))}",
			".mem-conf.low{border-color:rgba(245,158,11,.5);background:rgba(245,158,11,.12);color:inherit}",
			".mem-summary{margin-top:4px;font-size:12px;line-height:1.5;word-break:break-word}",
			".mem-meta{margin-top:4px;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7));font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".mem-prov{font-size:10px;padding:1px 6px;border-radius:999px;border:1px solid rgba(127,127,150,.3);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.85));white-space:nowrap}",
			".mem-prov.private{border-color:rgba(25,145,70,.45);background:rgba(25,145,70,.1)}",
			".mem-recent{display:flex;flex-direction:column;gap:2px;max-height:240px;overflow:auto;overscroll-behavior:contain}",
			".mem-row{display:grid;grid-template-columns:92px minmax(80px,1fr) 70px 74px;gap:8px;align-items:center;font-size:11px;padding:3px 2px;border-bottom:1px solid rgba(127,127,150,.08)}",
			".mem-row .k{font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".mem-st{font-size:10px;letter-spacing:.04em}",
			".mem-st.active{color:#58c46b}",
			".mem-st.resolved{color:var(--dsw-alias-label-secondary,rgba(180,180,195,.6))}",
			".mem-off{display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:9px;border:1px solid var(--dsw-alias-state-warn-secondary,rgba(255,180,84,.5));background:var(--dsw-alias-state-warn-tertiary,rgba(255,180,84,.14));font-size:12px;margin:8px 0;color:var(--dsw-alias-label-primary,#0f1115)}",
			".mem-flag{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid rgba(127,127,150,.08)}",
			".mem-flag:last-child{border-bottom:none}",
			".mem-foot{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7));font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);flex-wrap:wrap;word-break:break-all}",
			".mem-empty{padding:14px 4px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.75));font-size:12px}",
			// 记忆面板补充：状态胶囊 / 可访问开关 / 作用域表 / 五列近期记录
			".mem-hd-t{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
			".mem-state{font-size:10px;line-height:16px;padding:0 7px;border-radius:999px;border:1px solid rgba(127,127,150,.35);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8));white-space:nowrap}",
			".mem-state.on{border-color:rgba(52,199,89,.55);background:rgba(52,199,89,.12);color:#58c46b}",
			".mem-state.pending{border-color:rgba(245,158,11,.55);background:rgba(245,158,11,.12);color:var(--dsw-alias-state-warn-primary,#f59e0b)}",
			".mem-dot-pending{background:var(--dsw-alias-state-warn-primary,#f59e0b);box-shadow:0 0 8px rgba(245,158,11,.6)}",
			".mem-state.off{border-color:rgba(127,127,150,.35);background:rgba(127,127,150,.08)}",
			".mem-flag-t{min-width:0}",
			".mem-flag-state{font-size:11px;min-width:26px;text-align:right;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8))}",
			".mem-dis{opacity:.42;cursor:not-allowed}",
			// 开关容器不能再挂 .ci-on（那会把整块染绿）；用独立的 mem-on 只驱动滑块
			".ci-toggle.mem-on .ci-switch{background:rgba(52,199,89,.22);border-color:rgba(52,199,89,.6)}",
			".ci-toggle.mem-on .ci-switch:before{transform:translateX(15px);opacity:1}",
			".mem-evidence{font-size:10px;padding:1px 6px;border-radius:999px;border:1px solid rgba(100,140,255,.35);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.85))}",
			".mem-ws{display:flex;flex-direction:column;gap:4px}",
			".mem-ws-row{display:grid;grid-template-columns:minmax(0,1fr) 44px 76px;gap:8px;align-items:center;font-size:11px;padding:2px 0}",
			".mem-ws-row.current{background:rgba(100,140,255,.07);border-radius:6px}",
			".mem-ws-row .k{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".mem-ws-row .n{text-align:right;font-variant-numeric:tabular-nums;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace)}",
			".mem-ws-row .t{text-align:right;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7))}",
			".mem-group-t{margin-top:9px;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.85))}",
			".mem-cur{font-size:9px;line-height:15px;padding:0 5px;border-radius:999px;border:1px solid rgba(52,199,89,.5);background:rgba(52,199,89,.12);color:#58c46b;margin-left:6px;white-space:nowrap}",
			".mem-origin{font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.68));margin-left:5px;white-space:nowrap}",
			".mem-range{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}",
			".mem-range-btn{font-size:11px;padding:3px 9px}",
			".mem-range-btn.on{border-color:rgba(100,140,255,.65);background:rgba(100,140,255,.16)}",
			".mem-row{grid-template-columns:86px minmax(80px,1fr) 112px 62px 76px}",
			".mem-row .mem-scope{font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".mem-row .mem-time{text-align:right;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7))}",
			".mem-row.mem-head{font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.65));border-bottom:1px solid rgba(127,127,150,.18);padding-bottom:4px;margin-bottom:2px}",
			"@media (max-width:720px){.mem-row{grid-template-columns:80px minmax(70px,1fr) 60px 70px}.mem-row .mem-scope,.mem-row.mem-head .mem-scope{display:none}}",
			// 图谱 / 列表 / 设置 三页签
			".mem-tabs{display:flex;align-items:center;gap:4px;margin:10px 0 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.18))}",
			".mem-tab{font-family:inherit;font-size:12px;line-height:24px;padding:1px 11px 3px;border:1px solid transparent;border-bottom:none;border-radius:8px 8px 0 0;background:transparent;color:inherit;cursor:pointer;opacity:.72}",
			".mem-tab:hover{background:rgba(127,127,150,.1);opacity:1}",
			".mem-tab.on{opacity:1;border-color:var(--dsw-alias-border-l2,rgba(127,127,150,.22));background:rgba(127,127,150,.09);box-shadow:inset 0 -2px 0 rgba(100,140,255,.75)}",
			".mem-tabs-note{margin-left:auto;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7));padding-bottom:4px;white-space:nowrap}",
			".mem-strip{display:flex;flex-wrap:wrap;gap:4px 18px;padding:8px 11px;margin:10px 0 8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.2));border-radius:10px;background:rgba(127,127,150,.035);font-size:11px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.85))}",
			".mem-strip b{color:var(--dsw-alias-label-primary,inherit);font-variant-numeric:tabular-nums;margin-left:3px}",
			".mem-limit{margin:2px 0 8px;padding:4px 9px;border:1px dashed rgba(127,127,150,.35);border-radius:7px;font-size:10px;line-height:1.5;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.82));display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
			".mem-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 8px}",
			".mem-toolbar .ci-sel{min-width:88px;max-width:150px;width:auto;font-size:11px;padding:2px 4px}",
			".mem-toolbar-label{font-size:10px;letter-spacing:.08em;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7))}",
			".mem-search{min-width:130px;flex:1 1 130px;max-width:240px}",
			".mem-focus{display:inline-flex;align-items:center;gap:3px;font-size:10px;line-height:18px;padding:0 3px 0 8px;border-radius:999px;border:1px solid rgba(100,140,255,.45);background:rgba(100,140,255,.12);max-width:220px}",
			".mem-focus>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".mem-focus-x{border:none;background:transparent;color:inherit;cursor:pointer;font-family:inherit;font-size:13px;line-height:1;padding:0 3px}",
			".mem-settings{max-width:900px;margin:10px auto 0}",
			// 图谱
			".mem-graph-wrap{position:relative;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,150,.2));border-radius:12px;background:radial-gradient(circle at 50% 45%,rgba(100,140,255,.07),transparent 64%),rgba(127,127,150,.025);overflow:hidden}",
			".mem-graph{display:block;width:100%;height:clamp(220px,32vh,430px);touch-action:none;cursor:grab}",
			".mem-graph:active{cursor:grabbing}",
			".mem-graph-tools{position:absolute;right:8px;top:8px;display:flex;flex-direction:column;gap:4px}",
			".mem-graph-tools .ci-btn{padding:1px 7px;min-width:26px;line-height:17px}",
			".mem-graph-wrap .mem-legend{border-top:1px solid rgba(127,127,150,.12);background:rgba(127,127,150,.03)}",
			".mem-legend{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;padding:5px 9px;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8))}",
			".mem-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:middle;background:rgba(127,127,150,.7)}",
			".mem-dot.ws{border-radius:2px;background:rgba(100,140,255,.9)}",
			".mem-dot.sess{background:rgba(88,196,107,.85)}",
			".mem-dot.fact.constraint{background:#e2a33b}",
			".mem-dot.fact.state{background:#5b9dff}",
			".mem-dot.fact.task{background:#a78bfa}",
			".mem-dot.fact.history{background:#8b95a5}",
			".mem-dot.fact.turn{background:#4cc9b0}",
			".mem-dot.fact.relation{background:#ff9f6e}",
			".mem-line{display:inline-block;width:16px;height:0;border-top:2px solid rgba(127,127,150,.4);margin-right:4px;vertical-align:middle}",
			".mem-line.shared{border-top-color:rgba(100,140,255,.7)}",
			".mem-line.origin{border-top-style:dashed;border-top-color:rgba(167,139,250,.75)}",
			".mem-line.private{border-top-color:rgba(88,196,107,.75)}",
			".mem-line.member{border-top-style:dashed;border-top-color:rgba(127,127,150,.5)}",
			".mem-line.turn{border-top-color:rgba(255,159,110,.75)}",
			".mem-edge{stroke:rgba(127,127,150,.3);stroke-width:1;fill:none;transition:stroke .12s ease,stroke-width .12s ease}",
			".mem-edge.shared{stroke:rgba(100,140,255,.55);stroke-width:1.4}",
			".mem-edge.origin{stroke:rgba(167,139,250,.55);stroke-dasharray:4 3}",
			".mem-edge.private{stroke:rgba(88,196,107,.55)}",
			".mem-edge.member{stroke:rgba(127,127,150,.26);stroke-dasharray:2 3}",
			".mem-edge.turn{stroke:rgba(255,159,110,.55);stroke-dasharray:2 2}",
			".mem-edge.on{stroke:rgba(100,140,255,.95);stroke-width:2;stroke-dasharray:none}",
			".mem-node circle,.mem-node rect{stroke:rgba(127,127,150,.5);stroke-width:1;fill:rgba(127,127,150,.18);transition:opacity .12s ease}",
			".mem-node.workspace rect{fill:rgba(100,140,255,.2);stroke:rgba(100,140,255,.8)}",
			".mem-node.session circle{fill:rgba(88,196,107,.18);stroke:rgba(88,196,107,.75)}",
			".mem-node.fact circle{fill:rgba(127,127,150,.28);stroke:rgba(127,127,150,.6)}",
			".mem-node.fact.constraint circle{fill:rgba(226,163,59,.3);stroke:#e2a33b}",
			".mem-node.fact.state circle{fill:rgba(91,157,255,.28);stroke:#5b9dff}",
			".mem-node.fact.task circle{fill:rgba(167,139,250,.28);stroke:#a78bfa}",
			".mem-node.fact.history circle{fill:rgba(139,149,165,.26);stroke:#8b95a5}",
			".mem-node.fact.turn circle{fill:rgba(76,201,176,.25);stroke:#4cc9b0}",
			".mem-node.fact.relation circle{fill:rgba(255,159,110,.26);stroke:#ff9f6e}",
			".mem-node.current circle:not(.mem-ring),.mem-node.current rect{stroke-width:2.2}",
			".mem-node .mem-ring{fill:none;stroke:rgba(100,140,255,.6);stroke-width:1.1;stroke-dasharray:3 3}",
			".mem-node.sel circle,.mem-node.sel rect{stroke-width:2.6}",
			".mem-node.dim{opacity:.22}",
			".mem-node.muted{opacity:.48}",
			".mem-node:focus{outline:none}",
			".mem-focus-ring{fill:none;stroke:#7cc4ff;stroke-width:2;stroke-dasharray:3 3;pointer-events:none}",
			".mem-graph-tools .ci-btn.on{border-color:rgba(100,140,255,.65);background:rgba(100,140,255,.16)}",
			".mem-zen .mem-strip,.mem-zen .mem-graph-wrap .mem-legend{display:none}",
			".mem-zen .mem-graph{height:clamp(300px,50vh,640px)}",
			".mem-node-label{font-size:14px;fill:currentColor;pointer-events:none;user-select:none}",
			// 详情栏与列表卡片
			".mem-detail-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;font-size:11px;padding:4px 0;border-bottom:1px solid rgba(127,127,150,.08)}",
			".mem-detail-row:last-of-type{border-bottom:none}",
			".mem-detail-row span{color:var(--dsw-alias-label-secondary,rgba(180,180,195,.75));flex:none}",
			".mem-detail-row b{font-weight:500;text-align:right;word-break:break-all;min-width:0}",
			".mem-detail-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}",
			".mem-detail-sub{margin-top:10px;font-size:10px;letter-spacing:.05em;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.62));text-transform:uppercase}",
			".mem-evs{display:flex;flex-direction:column;gap:2px;margin-top:4px}",
			".mem-ev{border-bottom:1px solid rgba(127,127,150,.08);padding:3px 0}",
			".mem-ev summary{display:flex;align-items:baseline;gap:6px;cursor:pointer;list-style:none;font-size:11px}",
			".mem-ev summary::-webkit-details-marker{display:none}",
			".mem-ev-k{flex:none;font-size:9px;padding:0 5px;border-radius:999px;border:1px solid rgba(127,127,150,.3);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.8))}",
			".mem-ev-c{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,rgba(205,205,220,.9))}",
			".mem-ev-t{flex:none;font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.6))}",
			".mem-ev-meta{font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7));padding:3px 0 0 2px}",
			".mem-ev-raw{white-space:pre-wrap;word-break:break-all;font-size:10px;max-height:160px;overflow:auto;background:rgba(127,127,150,.08);padding:6px;border-radius:5px;margin:5px 0 0;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace)}",
			".mem-fact-label{font-size:14px;fill:var(--dsw-alias-label-secondary,rgba(214,218,228,.92));pointer-events:none}",
			".mem-fact{cursor:pointer}",
			".mem-fact:hover{border-color:rgba(100,140,255,.4);background:rgba(100,140,255,.055)}",
			".mem-fact.sel{border-color:rgba(100,140,255,.6);background:rgba(100,140,255,.09)}",
			".mem-fact.muted{opacity:.58}",
			".mem-type{font-size:10px;padding:1px 6px;border-radius:999px;border:1px solid rgba(127,127,150,.32);color:var(--dsw-alias-label-secondary,rgba(180,180,195,.85))}",
			".mem-type.constraint{border-color:rgba(226,163,59,.5);background:rgba(226,163,59,.1)}",
			".mem-type.state{border-color:rgba(91,157,255,.45)}",
			".mem-type.task{border-color:rgba(167,139,250,.45)}",
			// 检索轨迹（Phase 4）：列表 + 详情；查询文本已由服务端脱敏，仍按不可信数据显示。
			".mem-trace-list{display:flex;flex-direction:column;gap:3px;max-height:360px;overflow:auto;overscroll-behavior:contain}",
			".mem-trace{display:grid;grid-template-columns:64px 56px minmax(0,1fr) 74px 72px 62px;gap:8px;align-items:center;font-size:11px;padding:5px 7px;border:1px solid transparent;border-radius:7px;background:rgba(127,127,150,.035);cursor:pointer}",
			".mem-trace:hover{background:rgba(100,140,255,.07)}",
			".mem-trace.on{border-color:rgba(100,140,255,.55);background:rgba(100,140,255,.1)}",
			".mem-trace .t{font-size:10px;color:var(--dsw-alias-label-secondary,rgba(180,180,195,.72));font-variant-numeric:tabular-nums;white-space:nowrap}",
			".mem-trace .q{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,rgba(205,205,220,.92))}",
			".mem-trace .n{text-align:right;font-variant-numeric:tabular-nums;font-size:10px}",
			".mem-trigger{font-size:9px;line-height:16px;padding:0 5px;border-radius:999px;border:1px solid rgba(127,127,150,.35);text-align:center;white-space:nowrap}",
			".mem-trigger.tool{border-color:rgba(100,140,255,.5);background:rgba(100,140,255,.1)}",
			".mem-trigger.ls{border-color:rgba(88,196,107,.45)}",
			".mem-trigger.recall{border-color:rgba(226,163,59,.5)}",
			".mem-trigger.inject{border-color:rgba(167,139,250,.45)}",
			".mem-trigger.handover{border-color:rgba(127,127,150,.3)}",
			".mem-trace-detail{margin-top:10px;border-top:1px solid rgba(127,127,150,.15);padding-top:8px}",
			".mem-stage-row{display:grid;grid-template-columns:80px 44px 60px minmax(0,1fr);gap:8px;font-size:10px;padding:2px 0;border-bottom:1px solid rgba(127,127,150,.06);align-items:baseline}",
			".mem-stage-row .why{color:var(--dsw-alias-label-secondary,rgba(180,180,195,.7));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".mem-uri{font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace);font-size:10px;word-break:break-all}",
			".mem-code{white-space:pre-wrap;word-break:break-word;font-size:10px;line-height:1.5;max-height:180px;overflow:auto;background:rgba(127,127,150,.07);padding:6px 8px;border-radius:6px;margin:5px 0 0;font-family:var(--ds-font-family-code,ui-monospace,Consolas,monospace)}",
			".mem-diag{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:8px 0}",
			"@media (max-width:900px){.mem-diag{grid-template-columns:repeat(2,minmax(0,1fr))}}",
			// 向量/指标诊断只读块：状态色与图谱一致（amber=降级，green=可用，灰=关闭）。
			".mem-vec{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:11px;align-items:center}",
			".mem-vec b{font-variant-numeric:tabular-nums;margin-left:3px}",
			"@media (max-width:720px){.mem-tabs-note{display:none}.mem-graph{height:30vh}.mem-toolbar .ci-sel{flex:1 1 96px;max-width:none}.mem-search{flex:1 1 100%;max-width:none}.mem-trace{grid-template-columns:54px minmax(0,1fr) 54px}.mem-trace .t.mode,.mem-trace .n.cand,.mem-trace .n.ms{display:none}}",
			"@media (max-width:900px){.mem-node-label{font-size:17px}.mem-fact-label{font-size:15px}.mem-toolbar-label{display:none}}",
			"@media (prefers-color-scheme:light){.mem-edge{stroke:rgba(60,75,110,.5)}.mem-edge.shared{stroke:rgba(40,90,215,.8);stroke-width:1.6}.mem-edge.origin{stroke:rgba(110,70,205,.8)}.mem-edge.private{stroke:rgba(25,145,70,.85)}.mem-edge.member{stroke:rgba(90,100,120,.45)}.mem-node circle,.mem-node rect{fill:rgba(90,105,130,.16);stroke:rgba(60,75,105,.75)}.mem-node.workspace rect{fill:rgba(50,95,215,.14);stroke:rgba(40,90,215,.95)}.mem-node.session circle{fill:rgba(25,145,70,.12);stroke:rgba(25,145,70,.9)}.mem-node.fact.constraint circle{fill:rgba(200,140,30,.25);stroke:#b7791f}.mem-node.fact.state circle{fill:rgba(40,110,220,.2);stroke:#2b6cd4}.mem-node.fact.task circle{fill:rgba(120,85,200,.22);stroke:#6d4bc0}.mem-node.fact.history circle{fill:rgba(100,110,125,.18);stroke:#5d6674}.mem-node .mem-ring{stroke:rgba(40,90,215,.7)}.mem-node-label{fill:#1b1f27}.mem-fact-label{fill:#3a4150}.mem-focus-ring{stroke:#1b64c8}}",
			"@media (prefers-reduced-motion:reduce){.ci-switch,.ci-caret,.cim-chip{transition:none}.ci-pulse{animation:none;opacity:.9}}"
		].join("");
		// v1.10.85 · Inject panel redesign stylesheet (kept beside the legacy shared .ci-* rules so memory UI is untouched)
		var INJ_CSS = `
/* ===== v1.10.85 · Inject panel redesign (scoped to .inj-root) ===== */
.ci-root.inj-root,.ci-root.mem-root{
 --ci-card:var(--dsw-alias-bg-layer-1,#1f2025);
 --ci-line:var(--dsw-alias-border-l2,rgba(255,255,255,.09));
 --ci-line-strong:var(--dsw-alias-border-l3,rgba(255,255,255,.15));
 --ci-text:#f3f4f8; --ci-mut:#b3b9c5; --ci-dim:#858c99;
 --ci-tile:rgba(127,127,150,.11);
 --ci-tile-hover:rgba(127,127,150,.17);
 --ci-inset:rgba(0,0,0,.18);
 --ci-shadow:0 10px 28px rgba(0,0,0,.18);
 --ci-blue:#6ea8ff; --ci-blue-bg:rgba(110,168,255,.13); --ci-blue-line:rgba(110,168,255,.35);
 --ci-green:#57ca91; --ci-green-bg:rgba(87,202,145,.11); --ci-green-line:rgba(87,202,145,.32);
 --ci-amber:#e8ad55; --ci-amber-bg:rgba(232,173,85,.11); --ci-amber-line:rgba(232,173,85,.33);
 --ci-red:#ff8585; --ci-red-bg:rgba(255,120,120,.11); --ci-red-line:rgba(255,120,120,.34);
 --ci-violet:#b5a0ff; --ci-violet-bg:rgba(181,160,255,.11); --ci-violet-line:rgba(181,160,255,.32);
 --ci-teal:#5ecbc4; --ci-teal-bg:rgba(94,203,196,.10); --ci-teal-line:rgba(94,203,196,.32);
 --ci-ink-on-accent:#0a1322;
 --ci-cat-user:#6ea8ff; --ci-cat-assistant:#57ca91; --ci-cat-tools:#e8ad55; --ci-cat-injected:#b5a0ff; --ci-cat-other:#8f9aae; --ci-cat-system:#e578a9;
 --ci-mono:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Consolas,monospace);
 max-width:1360px; margin:0 auto; padding:18px 20px 28px; box-sizing:border-box;
 color:var(--ci-text); font-size:13px; line-height:1.55;
}
@media (prefers-color-scheme:light){
 .ci-root.inj-root,.ci-root.mem-root{
  --ci-text:#182030; --ci-mut:#566176; --ci-dim:#7d8799;
  --ci-tile:rgba(24,44,84,.045); --ci-tile-hover:rgba(24,44,84,.075); --ci-inset:rgba(24,44,84,.035);
  --ci-shadow:0 7px 22px rgba(25,35,60,.07);
  --ci-blue:#2f6fdb; --ci-blue-bg:rgba(47,111,219,.085); --ci-blue-line:rgba(47,111,219,.3);
  --ci-green:#1b8757; --ci-green-bg:rgba(27,135,87,.085); --ci-green-line:rgba(27,135,87,.28);
  --ci-amber:#9d6411; --ci-amber-bg:rgba(157,100,17,.09); --ci-amber-line:rgba(157,100,17,.28);
  --ci-red:#c63c3c; --ci-red-bg:rgba(198,60,60,.08); --ci-red-line:rgba(198,60,60,.26);
  --ci-violet:#6a52c7; --ci-violet-bg:rgba(106,82,199,.085); --ci-violet-line:rgba(106,82,199,.28);
  --ci-teal:#0d827e; --ci-teal-bg:rgba(13,130,126,.085); --ci-teal-line:rgba(13,130,126,.28);
  --ci-ink-on-accent:#fff;
  --ci-cat-user:#3f7fe0; --ci-cat-assistant:#2e9a56; --ci-cat-tools:#c47a0c; --ci-cat-injected:#7957d1; --ci-cat-other:#69758a; --ci-cat-system:#c94a7d;
 }
}
.ci-root.inj-root *{box-sizing:border-box}
.ci-root.inj-root h1{margin:0;font-size:23px;line-height:1.25;font-weight:720;letter-spacing:-.02em;color:var(--ci-text)}
.ci-root.inj-root p{margin:0}
.ci-root.inj-root button{font-family:inherit}
.ci-root.inj-root button:focus-visible,.ci-root.inj-root input:focus-visible,.ci-root.inj-root summary:focus-visible{outline:2px solid var(--ci-blue);outline-offset:2px}
.inj-hero{position:relative;display:flex;align-items:center;justify-content:space-between;gap:22px;padding:22px 24px;border:1px solid var(--ci-line);border-radius:20px;overflow:hidden;background:radial-gradient(520px 180px at 0% 0%,var(--ci-blue-bg),transparent 72%),radial-gradient(380px 200px at 100% 0%,var(--ci-violet-bg),transparent 74%),var(--ci-card);box-shadow:var(--ci-shadow)}
.inj-hero::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:linear-gradient(90deg,var(--ci-blue),var(--ci-teal) 55%,var(--ci-violet));opacity:.86}
.inj-hero.is-off::before{background:var(--ci-line-strong);opacity:.7}
.inj-hero-main{display:flex;align-items:flex-start;gap:14px;min-width:0}
.inj-logo{width:46px;height:46px;border-radius:14px;flex:none;display:flex;align-items:center;justify-content:center;color:var(--ci-blue);background:var(--ci-blue-bg);border:1px solid var(--ci-blue-line)}
.inj-hero-text{min-width:0}
.inj-eyebrow{font-size:9.5px;line-height:1.5;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--ci-dim);margin-bottom:2px}
.inj-hero-sub{margin-top:5px;font-size:12px;line-height:1.65;color:var(--ci-mut);max-width:640px}
.inj-hero-actions{display:flex;align-items:center;gap:10px;flex:none;flex-wrap:wrap;justify-content:flex-end}
.inj-status-pill{display:inline-flex;align-items:center;gap:7px;padding:5px 11px;border-radius:999px;border:1px solid var(--ci-line);background:var(--ci-tile);color:var(--ci-mut);font-size:11px;font-weight:620;line-height:1.5;white-space:nowrap;cursor:default}
.inj-status-dot{width:7px;height:7px;border-radius:50%;background:var(--ci-dim);flex:none}
.inj-status-pill.is-on{color:var(--ci-green);border-color:var(--ci-green-line);background:var(--ci-green-bg)}
.inj-status-pill.is-on .inj-status-dot{background:var(--ci-green);box-shadow:0 0 0 3px var(--ci-green-bg)}
.inj-status-pill.is-busy{color:var(--ci-amber);border-color:var(--ci-amber-line);background:var(--ci-amber-bg)}
.inj-status-pill.is-busy .inj-status-dot{background:var(--ci-amber);animation:inj-pulse 1.2s ease-in-out infinite}
.inj-status-pill.is-danger{color:var(--ci-red);border-color:var(--ci-red-line);background:var(--ci-red-bg)}
.inj-status-pill.is-danger .inj-status-dot{background:var(--ci-red)}
.inj-status-pill.is-off{color:var(--ci-mut)}
.inj-status-pill.is-off .inj-status-dot{background:var(--ci-dim)}
.inj-master{display:inline-flex;align-items:center;gap:10px;padding:7px 10px 7px 14px;border:1px solid var(--ci-line-strong);border-radius:999px;background:var(--ci-tile);color:var(--ci-mut);font-size:11.5px;line-height:1.5;cursor:pointer;transition:border-color .15s ease,background .15s ease,color .15s ease}
.inj-master:hover:not(:disabled){border-color:var(--ci-blue-line);color:var(--ci-text)}
.inj-master:disabled{opacity:.5;cursor:default}
.inj-master-text b{margin-left:5px;font-weight:650;color:var(--ci-text)}
.inj-master.is-on{border-color:var(--ci-blue-line);background:var(--ci-blue-bg);color:var(--ci-mut)}
.inj-master-track{width:34px;height:19px;border-radius:999px;border:1px solid var(--ci-line-strong);background:var(--ci-inset);padding:2px;display:flex;align-items:center;flex:none;transition:background .18s ease,border-color .18s ease}
.inj-master-thumb{display:block;width:13px;height:13px;border-radius:50%;background:var(--ci-dim);transition:transform .18s ease,background .18s ease}
.inj-master.is-on .inj-master-track{background:var(--ci-blue-bg);border-color:var(--ci-blue-line)}
.inj-master.is-on .inj-master-thumb{transform:translateX(15px);background:var(--ci-blue)}
.inj-switch{appearance:none;width:38px;height:22px;padding:2px;border-radius:999px;border:1px solid var(--ci-line-strong);background:var(--ci-inset);position:relative;display:inline-flex;align-items:center;cursor:pointer;flex:none;transition:background .18s ease,border-color .18s ease}
.inj-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--ci-dim);transition:transform .18s ease,background .18s ease;box-shadow:0 1px 3px rgba(0,0,0,.22)}
.inj-switch.is-on{background:var(--ci-blue-bg);border-color:var(--ci-blue-line)}
.inj-switch.is-on .inj-switch-thumb{transform:translateX(16px);background:var(--ci-blue)}
.inj-switch:disabled{opacity:.5;cursor:default}
.inj-alerts{display:flex;flex-direction:column;gap:8px;margin-top:12px}
.inj-alert{display:flex;align-items:flex-start;gap:10px;padding:11px 13px;border-radius:12px;border:1px solid var(--ci-red-line);background:linear-gradient(90deg,var(--ci-red-bg),var(--ci-card) 78%);box-shadow:var(--ci-shadow)}
.inj-alert.is-warn{border-color:var(--ci-amber-line);background:linear-gradient(90deg,var(--ci-amber-bg),var(--ci-card) 78%)}
.inj-alert-ico{width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:none;font-size:12px;font-weight:800;color:var(--ci-red);border:1px solid var(--ci-red-line);background:var(--ci-red-bg);margin-top:1px}
.inj-alert.is-warn .inj-alert-ico{color:var(--ci-amber);border-color:var(--ci-amber-line);background:var(--ci-amber-bg)}
.inj-alert-body{flex:1;min-width:0}
.inj-alert-title{font-size:12px;font-weight:660;line-height:1.5}
.inj-alert-detail{margin-top:2px;font-size:11.5px;line-height:1.55;color:var(--ci-mut);word-break:break-word}
.inj-alert-actions{display:flex;align-items:center;gap:6px;flex:none}
.inj-btn{appearance:none;border:1px solid var(--ci-line-strong);background:var(--ci-tile);color:var(--ci-text);border-radius:8px;padding:6px 11px;font-size:11.5px;line-height:1.45;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}
.inj-btn:hover:not(:disabled){border-color:var(--ci-blue-line);background:var(--ci-blue-bg);color:var(--ci-text)}
.inj-btn:disabled{opacity:.45;cursor:default}
.inj-btn.is-small{padding:4px 9px;font-size:11px}
.inj-btn.is-ghost{background:transparent}
.inj-btn.is-ghost:hover:not(:disabled){background:var(--ci-tile-hover)}
.inj-layout{display:grid;grid-template-columns:minmax(0,1fr) 382px;gap:16px;align-items:start;margin-top:16px}
.inj-main,.inj-rail{min-width:0;max-height:calc(100vh - 204px);overflow-y:auto;overscroll-behavior:contain;padding:2px 6px 22px 2px;scrollbar-width:thin;scrollbar-color:var(--ci-line-strong) transparent}
.inj-main::-webkit-scrollbar,.inj-rail::-webkit-scrollbar{width:8px}
.inj-main::-webkit-scrollbar-thumb,.inj-rail::-webkit-scrollbar-thumb{background:var(--ci-line-strong);border-radius:999px}
.inj-main::-webkit-scrollbar-track,.inj-rail::-webkit-scrollbar-track{background:transparent}
@media (max-width:1020px){
 .inj-layout{grid-template-columns:minmax(0,1fr)}
 .inj-main,.inj-rail{max-height:none;overflow:visible;padding-right:2px}
}
@media (max-width:700px){
 .ci-root.inj-root{padding:12px 12px 22px}
 .inj-hero{flex-direction:column;align-items:flex-start;padding:18px;gap:14px}
 .inj-hero-actions{width:100%;justify-content:space-between}
 .inj-kpis,.inj-viz-metrics,.inj-ivr-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
 .inj-vlegend,.inj-root .ci-vlegend{grid-template-columns:minmax(0,1fr)}
 .inj-cols-core{grid-template-columns:minmax(0,1fr)!important}
}
.inj-card{position:relative;min-width:0;margin:0 0 16px;padding:16px 18px;border:1px solid var(--ci-line);border-radius:16px;background:linear-gradient(180deg,rgba(255,255,255,.022),rgba(255,255,255,0) 72px),var(--ci-card);box-shadow:0 1px 0 rgba(255,255,255,.025) inset,var(--ci-shadow)}
.inj-rail .inj-card:last-child{margin-bottom:0}
.inj-card-hd{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:12px}
.inj-card-hd-r{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;flex:none}
.inj-card-title{font-size:15px;line-height:1.35;font-weight:680;letter-spacing:-.01em;color:var(--ci-text)}
.inj-card-desc{margin:-3px 0 12px;font-size:11.5px;line-height:1.65;color:var(--ci-mut)}
.inj-soft-tag{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;border:1px solid var(--ci-line);background:var(--ci-tile);color:var(--ci-mut);font-size:10px;font-weight:600;line-height:1.55;white-space:nowrap}
.inj-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;border:1px solid var(--ci-line);background:var(--ci-tile);color:var(--ci-mut);font-size:10px;font-weight:650;line-height:1.5;white-space:nowrap}
.inj-pill.is-ok{color:var(--ci-green);border-color:var(--ci-green-line);background:var(--ci-green-bg)}
.inj-pill.is-warn{color:var(--ci-amber);border-color:var(--ci-amber-line);background:var(--ci-amber-bg)}
.inj-pill.is-danger{color:var(--ci-red);border-color:var(--ci-red-line);background:var(--ci-red-bg)}
.inj-pill.is-info{color:var(--ci-blue);border-color:var(--ci-blue-line);background:var(--ci-blue-bg)}
.inj-pill-dot{width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}
.inj-empty{padding:15px 12px;border:1px dashed var(--ci-line-strong);border-radius:10px;color:var(--ci-dim);font-size:11.5px;line-height:1.65;text-align:center;background:var(--ci-inset)}
.inj-soft-warn{margin:0 0 9px;padding:8px 10px;border:1px solid var(--ci-amber-line);border-radius:10px;background:var(--ci-amber-bg);color:var(--ci-amber);font-size:10.5px;line-height:1.6}
.inj-loading{display:flex;align-items:center;gap:12px;margin-top:16px;padding:18px;border:1px solid var(--ci-line);border-radius:16px;background:var(--ci-card);box-shadow:var(--ci-shadow)}
.inj-loading-spinner{width:22px;height:22px;border-radius:50%;border:2px solid var(--ci-line-strong);border-top-color:var(--ci-blue);animation:inj-spin .9s linear infinite;flex:none}
.inj-loading-title{font-size:13px;font-weight:650;margin-bottom:2px}
@keyframes inj-spin{to{transform:rotate(360deg)}}
@keyframes inj-pulse{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1.15)}}
.inj-session-info{display:flex;align-items:center;gap:10px;margin:2px 0 12px}
.inj-session-avatar{width:38px;height:38px;border-radius:11px;flex:none;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;color:var(--ci-blue);background:linear-gradient(135deg,var(--ci-blue-bg),var(--ci-violet-bg));border:1px solid var(--ci-blue-line)}
.inj-session-meta{min-width:0;flex:1}
.inj-session-name{font-size:13px;font-weight:640;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-session-sub{margin-top:2px;font-size:10.5px;color:var(--ci-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-session-sub code{font-family:var(--ci-mono);font-size:10px;color:var(--ci-mut)}
.inj-mode-grid{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:8px;margin:6px 0 10px}
.inj-mode-btn{appearance:none;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:9px 11px;border-radius:11px;border:1px solid var(--ci-line);background:var(--ci-tile);color:var(--ci-mut);text-align:left;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}
.inj-mode-btn:hover:not(:disabled){border-color:var(--ci-line-strong);color:var(--ci-text)}
.inj-mode-btn:disabled{opacity:.55;cursor:default}
.inj-mode-btn > span{font-size:12px;font-weight:650;line-height:1.45}
.inj-mode-btn small{font-size:9.5px;line-height:1.45;color:var(--ci-dim)}
.inj-mode-btn.is-active{background:var(--ci-blue-bg);border-color:var(--ci-blue-line);color:var(--ci-text);box-shadow:0 0 0 1px var(--ci-blue-line) inset}
.inj-mode-btn.is-active small{color:var(--ci-mut)}
.inj-facts{display:flex;flex-wrap:wrap;gap:5px 14px;padding-top:9px;border-top:1px solid var(--ci-line);font-size:10.5px;line-height:1.55;color:var(--ci-dim)}
.inj-facts b{color:var(--ci-mut);font-weight:620}
.inj-feature{display:flex;align-items:flex-start;gap:10px;padding:9px 0 4px}
.inj-feature-ico{width:26px;height:26px;border-radius:8px;flex:none;display:flex;align-items:center;justify-content:center;margin-top:1px;font-family:var(--ci-mono);font-size:10px;font-weight:800;color:var(--ci-mut);background:var(--ci-tile);border:1px solid var(--ci-line)}
.inj-feature-ico.is-blue{color:var(--ci-blue);background:var(--ci-blue-bg);border-color:var(--ci-blue-line)}
.inj-feature-ico.is-violet{color:var(--ci-violet);background:var(--ci-violet-bg);border-color:var(--ci-violet-line)}
.inj-feature-main{flex:1;min-width:0}
.inj-feature-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.inj-feature-name{font-size:12.5px;font-weight:650;line-height:1.5}
.inj-feature-desc{margin-top:3px!important;font-size:11px;line-height:1.62;color:var(--ci-mut)}
.inj-feature-state{margin-top:3px;font-size:10px;line-height:1.5;color:var(--ci-dim)}
.inj-feature.is-on .inj-feature-state{color:var(--ci-blue)}
.inj-feature > .inj-switch{margin-top:2px}
.inj-feature-divider{height:1px;background:var(--ci-line);margin:10px 0}
.inj-tg-panel{margin:10px 0 4px 36px;padding:10px 12px;border:1px solid var(--ci-line);border-radius:12px;background:var(--ci-tile)}
.inj-tg-panel.is-ok{border-color:var(--ci-green-line);background:linear-gradient(135deg,var(--ci-green-bg),var(--ci-tile) 72%)}
.inj-tg-panel.is-info{border-color:var(--ci-blue-line);background:linear-gradient(135deg,var(--ci-blue-bg),var(--ci-tile) 72%)}
.inj-tg-panel.is-warn{border-color:var(--ci-amber-line);background:linear-gradient(135deg,var(--ci-amber-bg),var(--ci-tile) 72%)}
.inj-tg-panel.is-danger{border-color:var(--ci-red-line);background:linear-gradient(135deg,var(--ci-red-bg),var(--ci-tile) 72%)}
@media (max-width:480px){.inj-tg-panel{margin-left:0}}
.inj-tg-top{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.inj-tg-dot{width:7px;height:7px;border-radius:50%;background:var(--ci-dim);flex:none}
.inj-tg-panel.is-ok .inj-tg-dot{background:var(--ci-green)}
.inj-tg-panel.is-info .inj-tg-dot{background:var(--ci-blue)}
.inj-tg-panel.is-warn .inj-tg-dot{background:var(--ci-amber)}
.inj-tg-panel.is-danger .inj-tg-dot{background:var(--ci-red)}
.inj-tg-title{font-size:11.5px;font-weight:650;line-height:1.5}
.inj-tg-detail{margin-top:3px;font-size:10.5px;line-height:1.62;color:var(--ci-mut);word-break:break-word}
.inj-tg-metrics{display:flex;flex-wrap:wrap;gap:4px 10px;margin-top:6px;font-family:var(--ci-mono);font-size:9.5px;line-height:1.55;color:var(--ci-dim);word-break:break-word}
.inj-code-chip{display:inline-block;max-width:100%;padding:1px 5px;border-radius:5px;border:1px solid var(--ci-line);background:var(--ci-inset);color:var(--ci-mut);font-family:var(--ci-mono);font-size:9.5px;line-height:1.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:baseline;cursor:help}
.inj-more{margin-top:9px;padding-top:8px;border-top:1px solid var(--ci-line)}
.inj-more > summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:4px;font-size:10.5px;line-height:1.55;color:var(--ci-dim);user-select:none}
.inj-more > summary::-webkit-details-marker{display:none}
.inj-more > summary::before{content:"▸";display:inline-block;font-size:9px;line-height:1;opacity:.85;transition:transform .15s ease}
.inj-more[open] > summary::before{transform:rotate(90deg)}
.inj-more > summary:hover{color:var(--ci-mut)}
.inj-more-meta{margin-left:auto;font-size:9.5px;color:var(--ci-dim)}
.inj-help-list{margin:8px 0 0;padding-left:17px;font-size:10.5px;line-height:1.68;color:var(--ci-mut)}
.inj-help-list li{margin:2px 0}
.inj-help-list b{color:var(--ci-text);font-weight:620}
.inj-tech-details{margin-top:9px;padding-top:8px;border-top:1px dashed var(--ci-line)}
.inj-tech-details > summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:4px;font-size:10px;line-height:1.55;color:var(--ci-dim);user-select:none}
.inj-tech-details > summary::-webkit-details-marker{display:none}
.inj-tech-details > summary::before{content:"▸";display:inline-block;font-size:8.5px;transition:transform .15s ease}
.inj-tech-details[open] > summary::before{transform:rotate(90deg)}
.inj-tech-body{margin-top:6px;display:flex;flex-direction:column;gap:5px;font-family:var(--ci-mono);font-size:9.5px;line-height:1.65;color:var(--ci-dim);word-break:break-word}
.inj-tg-skips{margin-top:8px;border-top-style:dashed}
.inj-tg-skiplist{display:flex;flex-direction:column;gap:3px;margin-top:6px;max-height:150px;overflow:auto}
.inj-tg-skiprow{display:flex;align-items:baseline;gap:6px;font-size:10px;line-height:1.55;color:var(--ci-mut);min-width:0}
.inj-tg-skipround{flex:none;width:28px;font-family:var(--ci-mono);color:var(--ci-dim)}
.inj-tg-skiptext{flex:1;min-width:0}
.inj-tg-skiprow .inj-code-chip{flex:none;max-width:48%}
.inj-issues{display:flex;flex-direction:column;gap:7px}
.inj-issue{display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border:1px solid var(--ci-line);border-radius:10px;background:var(--ci-tile)}
.inj-issue.is-danger{border-color:var(--ci-red-line);background:var(--ci-red-bg)}
.inj-issue.is-warn{border-color:var(--ci-amber-line);background:var(--ci-amber-bg)}
.inj-issue.is-info{border-color:var(--ci-blue-line);background:var(--ci-blue-bg)}
.inj-issue-dot{width:7px;height:7px;border-radius:50%;flex:none;margin-top:6px;background:var(--ci-mut)}
.inj-issue.is-danger .inj-issue-dot{background:var(--ci-red)}
.inj-issue.is-warn .inj-issue-dot{background:var(--ci-amber)}
.inj-issue.is-info .inj-issue-dot{background:var(--ci-blue)}
.inj-issue-body{flex:1;min-width:0}
.inj-issue-top{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.inj-issue-title{font-size:11.5px;font-weight:650;line-height:1.5}
.inj-issue-time{margin-left:auto;font-family:var(--ci-mono);font-size:9.5px;color:var(--ci-dim);white-space:nowrap}
.inj-issue-detail{margin-top:2px;font-size:10.5px;line-height:1.6;color:var(--ci-mut);word-break:break-word}
.inj-issue-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px;font-family:var(--ci-mono);font-size:9.5px;line-height:1.55;color:var(--ci-dim)}
.inj-ok-row{display:flex;align-items:center;gap:8px;padding:9px 10px;border:1px solid var(--ci-green-line);border-radius:10px;background:var(--ci-green-bg);font-size:11.5px;line-height:1.55;color:var(--ci-mut)}
.inj-ok-ico{width:18px;height:18px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;background:var(--ci-green);color:var(--ci-ink-on-accent)}
.inj-diag-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:10px;font-family:var(--ci-mono);font-size:9.5px;line-height:1.6;color:var(--ci-dim)}
.inj-search{position:relative;display:flex;align-items:center;margin:2px 0 10px}
.inj-search-ico{position:absolute;left:10px;width:13px;height:13px;color:var(--ci-dim);pointer-events:none}
.inj-search-input{width:100%;height:32px;padding:0 30px 0 30px;border:1px solid var(--ci-line);border-radius:9px;background:var(--ci-tile);color:var(--ci-text);font-size:11.5px;font-family:inherit;outline:none;transition:border-color .15s ease,box-shadow .15s ease}
.inj-search-input::placeholder{color:var(--ci-dim)}
.inj-search-input:focus{border-color:var(--ci-blue-line);box-shadow:0 0 0 3px var(--ci-blue-bg)}
.inj-search-input::-webkit-search-cancel-button{display:none}
.inj-search-clear{position:absolute;right:4px;width:24px;height:24px;border:0;border-radius:7px;background:transparent;color:var(--ci-dim);font-size:15px;line-height:1;cursor:pointer}
.inj-search-clear:hover{background:var(--ci-tile-hover);color:var(--ci-text)}
.inj-ws-list{display:flex;flex-direction:column;gap:6px}
.inj-ws{border:1px solid var(--ci-line);border-radius:11px;background:var(--ci-tile);overflow:hidden}
.inj-ws.is-open{border-color:var(--ci-line-strong)}
.inj-ws-hd{appearance:none;display:flex;align-items:center;gap:7px;width:100%;padding:8px 10px;border:0;background:transparent;color:var(--ci-text);font-size:11.5px;line-height:1.55;text-align:left;cursor:pointer;transition:background .12s ease}
.inj-ws-hd:hover{background:var(--ci-tile-hover)}
.inj-ws-caret{display:inline-block;width:10px;flex:none;text-align:center;font-size:9px;color:var(--ci-dim);transition:transform .15s ease}
.inj-ws.is-open .inj-ws-caret{transform:rotate(90deg)}
.inj-ws-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:620}
.inj-ws-count{flex:none;padding:1px 6px;border:1px solid var(--ci-line);border-radius:999px;background:var(--ci-inset);font-family:var(--ci-mono);font-size:9.5px;line-height:1.55;color:var(--ci-dim);font-variant-numeric:tabular-nums}
.inj-ws-count b{color:var(--ci-blue);font-weight:650}
.inj-ws-body{display:flex;flex-direction:column;gap:1px;padding:4px;border-top:1px solid var(--ci-line)}
.inj-ws-item{appearance:none;display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:6px 7px;border:0;border-radius:8px;background:transparent;color:var(--ci-mut);font-size:11.5px;line-height:1.55;text-align:left;cursor:pointer;transition:background .12s ease,color .12s ease}
.inj-ws-item:hover:not(:disabled){background:var(--ci-tile-hover);color:var(--ci-text)}
.inj-ws-item.is-on{background:var(--ci-blue-bg);color:var(--ci-text)}
.inj-ws-item:disabled{opacity:.7;cursor:default}
.inj-ws-check{width:16px;height:16px;border-radius:5px;border:1px solid var(--ci-line-strong);flex:none;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:800;line-height:1;color:var(--ci-ink-on-accent);background:transparent}
.inj-ws-item.is-on .inj-ws-check{background:var(--ci-blue);border-color:var(--ci-blue)}
.inj-ws-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.inj-ws-short{flex:none;font-family:var(--ci-mono);font-size:9.5px;color:var(--ci-dim)}
.inj-ws-item.is-on .inj-ws-short{color:var(--ci-blue)}
.inj-wl-foot{margin-top:9px;font-size:9.5px;line-height:1.6;color:var(--ci-dim)}
.inj-input{flex:1 1 130px;min-width:0;height:30px;padding:0 9px;border:1px solid var(--ci-line);border-radius:8px;background:var(--ci-tile);color:var(--ci-text);font-family:inherit;font-size:11px;outline:none}
.inj-input::placeholder{color:var(--ci-dim)}
.inj-input:focus{border-color:var(--ci-blue-line);box-shadow:0 0 0 3px var(--ci-blue-bg)}
.inj-inline-form{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.inj-field-lab{margin:4px 0 5px;font-size:10px;color:var(--ci-dim);line-height:1.5}
.inj-log-body{margin-top:9px}
.inj-log-dirline{margin:6px 0 9px;font-size:10px;line-height:1.55;color:var(--ci-dim);word-break:break-all}
.inj-log-dirline code{font-family:var(--ci-mono);font-size:9.5px;color:var(--ci-mut)}
.inj-log-groups{display:flex;flex-direction:column;gap:5px;max-height:280px;overflow:auto}
.inj-lg-ws{border:1px solid var(--ci-line);border-radius:9px;background:var(--ci-tile);overflow:hidden}
.inj-lg-ws-hd{appearance:none;display:flex;align-items:center;gap:7px;width:100%;padding:6px 8px;border:0;background:transparent;color:var(--ci-text);font-size:11px;line-height:1.5;text-align:left;cursor:pointer}
.inj-lg-ws-hd:hover{background:var(--ci-tile-hover)}
.inj-lg-ws-hd .inj-caret{width:10px;flex:none;text-align:center;font-size:9px;color:var(--ci-dim)}
.inj-lg-items{display:flex;flex-direction:column;gap:1px;padding:3px;border-top:1px solid var(--ci-line)}
.inj-lg-item{appearance:none;display:flex;align-items:center;gap:7px;width:100%;padding:5px 6px;border:0;border-radius:7px;background:transparent;color:var(--ci-mut);font-size:10.5px;line-height:1.5;text-align:left;cursor:pointer}
.inj-lg-item:hover:not(:disabled){background:var(--ci-tile-hover);color:var(--ci-text)}
.inj-lg-item:disabled{opacity:.6;cursor:default}
.inj-lg-item.is-on{color:var(--ci-text)}
.inj-lg-item .inj-ws-check{border-radius:50%;width:14px;height:14px;font-size:8px}
.inj-lg-item.is-on .inj-ws-check{background:var(--ci-green);border-color:var(--ci-green)}
.inj-lg-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.inj-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:2px 0 10px}
.inj-kpi{min-width:0;padding:9px 10px;border:1px solid var(--ci-line);border-radius:11px;background:var(--ci-tile)}
.inj-kpi-lab{display:block;margin-bottom:2px;font-size:9.5px;line-height:1.5;letter-spacing:.03em;color:var(--ci-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-kpi-val{display:block;font-size:15px;line-height:1.32;font-weight:690;letter-spacing:-.01em;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-kpi-val i{font-style:normal;font-size:10px;font-weight:500;color:var(--ci-dim)}
.inj-kpi-sub{display:block;margin-top:2px;font-family:var(--ci-mono);font-size:9.5px;line-height:1.5;color:var(--ci-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums}
.inj-fold-meta{display:flex;flex-wrap:wrap;gap:4px 12px;margin:2px 0 10px;font-size:10px;line-height:1.55;color:var(--ci-dim)}
.inj-fold-meta b{color:var(--ci-mut);font-weight:620}
.inj-fold-meta code{font-family:var(--ci-mono);font-size:9.5px;color:var(--ci-mut)}
.inj-inflight{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:2px 0 10px;padding:9px 11px;border:1px solid var(--ci-amber-line);border-radius:10px;background:var(--ci-amber-bg)}
.inj-pulse-dot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--ci-amber);animation:inj-pulse 1.2s ease-in-out infinite}
.inj-inflight-title{font-size:11.5px;font-weight:650;line-height:1.5}
.inj-inflight-sub{margin-left:auto;font-size:10px;color:var(--ci-mut);line-height:1.5}
.inj-done{display:inline-flex;align-items:center;gap:5px;margin:0 0 8px;font-size:10.5px;color:var(--ci-green)}
.inj-tl-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:14px 0 10px}
.inj-section-label{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:650;line-height:1.5}
.inj-timeline{display:flex;flex-direction:column;gap:10px}
.inj-round{border:1px solid var(--ci-line);border-radius:12px;background:var(--ci-inset);overflow:hidden}
.inj-round-head{display:flex;align-items:center;gap:7px;padding:7px 10px;border-bottom:1px solid var(--ci-line);background:var(--ci-tile)}
.inj-round-badge{display:inline-flex;align-items:center;padding:1px 6px;border:1px solid var(--ci-blue-line);border-radius:5px;background:var(--ci-blue-bg);color:var(--ci-blue);font-family:var(--ci-mono);font-size:9.5px;line-height:1.55;font-weight:700;letter-spacing:.04em}
.inj-round-count{margin-left:auto;font-family:var(--ci-mono);font-size:9.5px;color:var(--ci-dim)}
.inj-round-items{padding:7px 8px 8px}
.inj-msg{display:flex;margin:4px 0}
.inj-msg-txt{flex:1;min-width:0;display:flex;align-items:flex-start;gap:7px;padding:5px 7px;border:1px solid transparent;border-radius:8px;background:var(--ci-tile);font-size:11.5px;line-height:1.6;color:var(--ci-text);cursor:pointer}
.inj-msg-txt:hover{border-color:var(--ci-line);background:var(--ci-tile-hover)}
.inj-msg.is-u .inj-msg-txt{background:var(--ci-blue-bg);border-color:var(--ci-blue-line)}
.inj-msg.is-r .inj-msg-txt{background:var(--ci-violet-bg)}
.inj-role{flex:none;margin-top:1px;padding:0 6px;border:1px solid var(--ci-line);border-radius:5px;background:var(--ci-card);color:var(--ci-mut);font-size:9.5px;line-height:18px;font-weight:700;user-select:none}
.inj-msg.is-u .inj-role{color:var(--ci-blue);border-color:var(--ci-blue-line);background:var(--ci-blue-bg)}
.inj-msg.is-r .inj-role{color:var(--ci-violet);border-color:var(--ci-violet-line);background:var(--ci-violet-bg)}
.inj-msg-body{flex:1;min-width:0;word-break:break-word}
.inj-tline{margin:4px 0;font-family:var(--ci-mono);font-size:10.5px;line-height:1.6}
.inj-tline-txt{display:flex;align-items:flex-start;gap:7px;padding:5px 8px;border:1px solid transparent;border-radius:8px;background:var(--ci-tile);color:var(--ci-mut);cursor:pointer}
.inj-tline-txt:hover{border-color:var(--ci-line);background:var(--ci-tile-hover)}
.inj-tdot{width:6px;height:6px;border-radius:50%;flex:none;margin-top:5px;background:var(--ci-dim)}
.inj-tline.is-ok .inj-tdot{background:var(--ci-green)}
.inj-tline.is-fail .inj-tdot{background:var(--ci-red)}
.inj-tline-code{flex:1;min-width:0;word-break:break-word}
.inj-root .ci-frames{margin-top:10px}
.inj-root .ci-frames > summary{font-size:10px;line-height:1.6;white-space:normal}
.inj-frame-body{margin-top:6px;padding:7px 8px;border:1px solid var(--ci-line);border-radius:9px;background:var(--ci-inset);max-height:220px;overflow:auto}
.inj-feature-ico svg{display:block}
.inj-frame-hint{margin-bottom:5px;font-size:9.5px;line-height:1.55;color:var(--ci-dim)}
.inj-frame-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:4px 14px;font-size:10px;line-height:1.6;color:var(--ci-mut)}
.inj-frame-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.inj-frame-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.inj-frame-row b{flex:none;font-weight:620;color:var(--ci-text);font-family:var(--ci-mono);font-size:9.5px}
.inj-frame-list{margin:7px 0 0;padding-top:7px;border-top:1px solid var(--ci-line);font-family:var(--ci-mono);font-size:9.5px;line-height:1.6;color:var(--ci-dim);white-space:pre-wrap;word-break:break-all}
.inj-ivr-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:2px 0 10px}
.inj-ivr-kpi{min-width:0;padding:8px 10px;border:1px solid var(--ci-line);border-radius:11px;background:var(--ci-tile)}
.inj-ivr-kpi span{display:block;margin-bottom:1px;font-size:9.5px;line-height:1.5;color:var(--ci-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-ivr-kpi b{display:block;font-size:14px;line-height:1.35;font-weight:690;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-chart-wrap{padding:6px 4px 2px;border:1px solid var(--ci-line);border-radius:11px;background:var(--ci-inset)}
.inj-root .inj-chart-wrap .ci-chart{display:block;width:100%;height:150px;margin:0;background:transparent;border-radius:0}
.inj-chart-grid{stroke:var(--ci-line);stroke-width:1}
.inj-chart-axis{fill:var(--ci-dim);font-family:var(--ci-mono);font-size:9px}
.inj-chart-refline{stroke:var(--ci-mut);stroke-opacity:.5;stroke-width:1;stroke-dasharray:4 3}
.inj-chart-reflabel{fill:var(--ci-mut);font-family:var(--ci-mono);font-size:9px}
.inj-chart-line-cum{fill:none;stroke:var(--ci-green);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.inj-chart-line-ratio{fill:none;stroke:var(--ci-blue);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.inj-chart-dot{fill:var(--ci-blue)}
.inj-chart-dot.is-anchor{fill:var(--ci-amber)}
.inj-ivr-list{display:flex;flex-direction:column;gap:2px;margin-top:7px;max-height:180px;overflow:auto}
.inj-ivr-row{display:flex;flex-wrap:wrap;gap:3px 12px;padding:4px 6px;border-radius:6px;font-family:var(--ci-mono);font-size:10px;line-height:1.55;color:var(--ci-dim)}
.inj-ivr-row:nth-child(odd){background:var(--ci-tile)}
.inj-ivr-row b{color:var(--ci-mut);font-weight:620}
.inj-ivr-rn{min-width:36px;color:var(--ci-blue)}
.inj-ivr-ratio{margin-left:auto}
.inj-footnote-text{margin-top:10px!important;font-size:9.5px;line-height:1.65;color:var(--ci-dim)}
/* Context composition overrides (keeps legacy ci-* selectors for the existing tests/tree) */
.inj-viz-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:2px 0 12px}
.inj-viz-kpi{min-width:0;padding:9px 10px;border:1px solid var(--ci-line);border-radius:11px;background:var(--ci-tile)}
.inj-viz-kpi span{display:block;margin-bottom:1px;font-size:9.5px;line-height:1.5;color:var(--ci-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-viz-kpi b{display:block;font-size:14px;line-height:1.35;font-weight:690;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inj-viz-kpi i{font-style:normal;font-size:10px;font-weight:500;color:var(--ci-dim)}
.inj-root .inj-viz-card .ci-vizbar{display:flex;width:100%;height:14px;margin:4px 0 12px;border:1px solid var(--ci-line);border-radius:999px;overflow:hidden;background:var(--ci-inset)}
.inj-root .inj-viz-card .ci-vizseg{display:block;height:100%;min-width:1px;transition:width .25s ease}
.inj-root .ci-cat-user{background:var(--ci-cat-user)}.inj-root .ci-cat-assistant{background:var(--ci-cat-assistant)}.inj-root .ci-cat-tools{background:var(--ci-cat-tools)}.inj-root .ci-cat-injected{background:var(--ci-cat-injected)}.inj-root .ci-cat-other{background:var(--ci-cat-other)}.inj-root .ci-cat-system{background:var(--ci-cat-system)}
.inj-root .inj-viz-card .ci-vlegend{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px 14px;margin-top:2px}
.inj-root .inj-viz-card .ci-vrow{display:flex;align-items:center;gap:7px;min-width:0;padding:4px 6px;border-radius:7px;font-size:10.5px;line-height:1.55}
.inj-root .inj-viz-card .ci-vrow:hover{background:var(--ci-tile)}
.inj-root .ci-swatch{display:inline-block;width:8px;height:8px;border-radius:2.5px;flex:none}
.inj-root .inj-viz-card .ci-vlb{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ci-mut)}
.inj-root .inj-viz-card .ci-vnum{flex:none;font-family:var(--ci-mono);font-size:9.5px;line-height:1.55;color:var(--ci-dim);font-variant-numeric:tabular-nums;white-space:nowrap}
.inj-root .inj-viz-card .ci-vbudget{display:flex;flex-wrap:wrap;align-items:center;gap:5px 9px;margin:10px 0 4px}
.inj-root .inj-viz-card .ci-vbudget .ci-sub{font-size:10px;line-height:1.55;color:var(--ci-dim)}
.inj-root .inj-viz-card .ci-vpill{display:inline-flex;align-items:center;padding:2px 9px;border:1px solid var(--ci-line);border-radius:999px;background:var(--ci-tile);color:var(--ci-mut);font-family:var(--ci-mono);font-size:10px;font-weight:650;line-height:1.55;white-space:nowrap}
.inj-root .inj-viz-card .ci-vpill-met{color:var(--ci-green);border-color:var(--ci-green-line);background:var(--ci-green-bg)}
.inj-root .inj-viz-card .ci-vpill-safe-partial{color:var(--ci-amber);border-color:var(--ci-amber-line);background:var(--ci-amber-bg)}
.inj-root .inj-viz-card .ci-vpill-blocked-over-budget{color:var(--ci-red);border-color:var(--ci-red-line);background:var(--ci-red-bg)}
.inj-root .inj-viz-card .ci-vpill-disabled{color:var(--ci-mut);border-color:var(--ci-line);background:var(--ci-tile)}
.inj-root .inj-viz-card .ci-vpill-unknown{color:var(--ci-amber);border-color:var(--ci-amber-line);background:var(--ci-amber-bg)}
.inj-root .ci-vchips{display:flex;flex-wrap:wrap;gap:4px 5px;margin-top:6px}
.inj-root .ci-vchip{padding:1px 6px;border:1px solid var(--ci-line);border-radius:5px;background:var(--ci-tile);color:var(--ci-mut);font-family:var(--ci-mono);font-size:9.5px;line-height:1.6;white-space:nowrap}
.inj-root .ci-vchip-blocked{border-color:var(--ci-red-line);background:var(--ci-red-bg);color:var(--ci-red)}
.inj-root .ci-vchip-degraded{border-color:var(--ci-amber-line);background:var(--ci-amber-bg);color:var(--ci-amber)}
.inj-root .inj-viz-card .ci-vtabs{display:inline-flex;gap:2px;margin:12px 0 10px;padding:3px;border:1px solid var(--ci-line);border-radius:10px;background:var(--ci-tile)}
.inj-root .inj-viz-card .ci-vtab{appearance:none;padding:4px 14px;border:0;border-radius:7px;background:transparent;color:var(--ci-mut);font:inherit;font-size:11px;line-height:1.55;cursor:pointer;transition:background .15s ease,color .15s ease}
.inj-root .inj-viz-card .ci-vtab:hover{color:var(--ci-text)}
.inj-root .inj-viz-card .ci-vtab.on{background:var(--ci-blue-bg);color:var(--ci-text);font-weight:650;box-shadow:0 0 0 1px var(--ci-blue-line) inset}
.inj-root .ci-vtrend{margin-top:4px}
.inj-root .ci-vtmeta{margin-bottom:7px;font-size:10px;line-height:1.55;color:var(--ci-dim)}
.inj-root .ci-vroundplot{display:flex;align-items:stretch;justify-content:center;justify-content:safe center;gap:3px;height:172px;padding:10px 8px 4px;border:1px solid var(--ci-line);border-radius:11px;background:var(--ci-inset);overflow-x:auto;overflow-y:hidden}
.inj-root .ci-vcol{flex:1 1 0;min-width:11px;max-width:56px;height:100%;min-height:0;display:flex;flex-direction:column}
.inj-root .ci-vstack{flex:1 1 auto;width:100%;min-height:0;display:flex;flex-direction:column-reverse;justify-content:flex-start;border-radius:4px 4px 1px 1px;background:var(--ci-tile);overflow:hidden}
.inj-root .ci-vstack .ci-vseg{width:100%;min-height:1px;flex:none;transition:none}
.inj-root .ci-vxl{flex:none;height:17px;line-height:17px;text-align:center;font-family:var(--ci-mono);font-size:8.5px;color:var(--ci-dim);font-variant-numeric:tabular-nums;overflow:hidden}
.inj-root .ci-vplotcore{position:relative;height:174px;padding:8px 8px 4px;border:1px solid var(--ci-line);border-radius:11px;background:var(--ci-inset)}
.inj-root .ci-vfcols{position:relative;z-index:1;display:flex;align-items:stretch;justify-content:center;justify-content:safe center;gap:3px;height:100%;overflow-x:auto;overflow-y:hidden}
.inj-root .ci-vfgroup{flex:1 1 0;min-width:12px;max-width:56px;min-height:0;display:flex;flex-direction:column}
.inj-root .ci-vfbars{flex:1 1 auto;min-height:0;display:flex;align-items:flex-end;gap:1px}
.inj-root .ci-vfbar{flex:1 1 0;min-width:0;min-height:1px;display:block;border-radius:2px 2px 0 0}
.inj-root .ci-vfb-transcript{background:var(--ci-blue)}.inj-root .ci-vfb-live{background:var(--ci-teal)}.inj-root .ci-vfb-raw{background:var(--ci-violet)}.inj-root .ci-vfb-saved{background:var(--ci-green)}
.inj-root .ci-vmarkrow{flex:none;height:16px;line-height:16px;text-align:center;font-family:var(--ci-mono);font-size:8.5px;color:var(--ci-dim)}
.inj-root .ci-vmark-met{color:var(--ci-green)}.inj-root .ci-vmark-safe-partial{color:var(--ci-amber)}.inj-root .ci-vmark-blocked-over-budget{color:var(--ci-red)}.inj-root .ci-vmark-disabled{color:var(--ci-dim)}
.inj-root .ci-vbudline{position:absolute;left:8px;right:8px;z-index:0;height:0;border-top:1px dashed var(--ci-amber);pointer-events:none}
.inj-root .ci-vbudline span{position:absolute;right:2px;top:-16px;padding:0 4px;border:1px solid var(--ci-amber-line);border-radius:4px;background:var(--ci-card);color:var(--ci-amber);font-family:var(--ci-mono);font-size:8.5px;line-height:13px;white-space:nowrap}
.inj-root .ci-vseries{display:flex;flex-wrap:wrap;gap:5px 12px;margin-top:9px;font-size:9.5px;line-height:1.55;color:var(--ci-dim)}
.inj-root .ci-vfs{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.inj-root .ci-vfsw{display:inline-block;width:8px;height:8px;border-radius:2px;flex:none}
.inj-root .ci-vsub{font-size:10px;line-height:1.6;color:var(--ci-dim);word-break:break-word}
.inj-root .inj-viz-note{margin-top:10px;padding-top:8px;border-top:1px solid var(--ci-line)}
.inj-root .inj-viz-note > summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:4px;font-size:10px;line-height:1.55;color:var(--ci-dim)}
.inj-root .inj-viz-note > summary::-webkit-details-marker{display:none}
.inj-root .inj-viz-note > summary::before{content:"▸";display:inline-block;font-size:8.5px;transition:transform .15s ease}
.inj-root .inj-viz-note[open] > summary::before{transform:rotate(90deg)}
.inj-root .inj-viz-note .ci-vsub{margin-top:6px}
/* Tgroup display block (markup owned by TgroupBlock; only theme overrides here) */
.inj-root .ci-g{margin:6px 0;padding:8px 10px;border:1px solid var(--ci-line);border-left:2px solid var(--ci-violet-line);border-radius:10px;background:linear-gradient(135deg,var(--ci-violet-bg),var(--ci-tile) 72%);color:var(--ci-text)}
.inj-root .ci-ghd{display:flex;align-items:center;flex-wrap:wrap;gap:4px 7px;margin-bottom:3px}
.inj-root .ci-gtag{display:inline-block;padding:0 7px;border:1px solid var(--ci-violet-line);border-radius:999px;background:var(--ci-violet-bg);color:var(--ci-violet);font-size:10px;font-weight:700;line-height:18px;letter-spacing:.04em}
.inj-root .ci-gsafe{font-size:10px;line-height:1.55;color:var(--ci-mut)}
.inj-root .ci-gmeta{padding:0 6px;border-radius:5px;background:var(--ci-inset);color:var(--ci-mut);font-family:var(--ci-mono);font-size:9.5px;line-height:18px}
.inj-root .ci-gbytes{margin-left:auto;color:var(--ci-dim);font-family:var(--ci-mono);font-size:9.5px;line-height:1.55}
.inj-root .ci-gtext{color:var(--ci-text);font-family:var(--ci-mono);font-size:11px;line-height:1.65;white-space:pre-wrap;word-break:break-word;cursor:pointer}
/* Context menu (rendered at root so it is never clipped by an inner scroll container) */
.inj-root .ci-ctx{z-index:9999}
.inj-ctx{position:fixed;z-index:9999;min-width:176px;padding:4px;border:1px solid var(--ci-line-strong);border-radius:10px;background:var(--ci-card);box-shadow:0 14px 36px rgba(0,0,0,.35);font-size:12px;color:var(--ci-text)}
.inj-ctx .ci-ctx-hd{padding:4px 8px 6px;border-bottom:1px solid var(--ci-line);margin-bottom:4px;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10.5px;color:var(--ci-dim)}
.inj-ctx button{display:block;width:100%;padding:6px 8px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.inj-ctx button:hover:not(:disabled){background:var(--ci-tile-hover)}
.inj-ctx button:disabled{opacity:.45;cursor:default}
@media (prefers-reduced-motion:reduce){.inj-loading-spinner,.inj-pulse-dot,.inj-status-dot,.inj-switch,.inj-switch-thumb,.inj-master-thumb,.inj-master-track{animation:none!important;transition:none!important}}
;

/* ===== v0.2.0 · panel refresh: shared visual language + Memory redesign ===== */
.ci-root.inj-root{max-width:1320px;margin:0 auto;padding:22px 24px 34px}
.ci-root.inj-root .inj-hero{border-radius:18px;padding:20px 22px;box-shadow:0 14px 34px rgba(0,0,0,.16)}
.ci-root.inj-root .inj-hero::before{height:1px;opacity:.62}
.ci-root.inj-root .inj-card{border-radius:14px;background:linear-gradient(180deg,rgba(255,255,255,.018),rgba(255,255,255,0) 64px),var(--ci-card);box-shadow:0 1px 0 rgba(255,255,255,.02) inset,0 8px 24px rgba(0,0,0,.12)}
.ci-root.inj-root .inj-main,.ci-root.inj-root .inj-rail{max-height:calc(100vh - 204px)}
@media (max-width:1020px){.ci-root.inj-root .inj-main,.ci-root.inj-root .inj-rail{max-height:none}}
.ci-root.inj-root .inj-card .inj-eyebrow{font-size:9.5px;letter-spacing:.13em;color:var(--ci-dim)}

.ci-root.mem-root{max-width:1320px;margin:0 auto;padding:22px 24px 34px;box-sizing:border-box;color:var(--ci-text);font-size:13px;line-height:1.55}
.ci-root.mem-root *{box-sizing:border-box}
.ci-root.mem-root h1{margin:0;font-size:23px;line-height:1.25;font-weight:720;letter-spacing:-.02em;color:var(--ci-text)}
.ci-root.mem-root p{margin:0}
.ci-root.mem-root button{font-family:inherit}
.ci-root.mem-root button:focus-visible,.ci-root.mem-root input:focus-visible,.ci-root.mem-root select:focus-visible,.ci-root.mem-root summary:focus-visible{outline:2px solid var(--ci-blue);outline-offset:2px}
.mem-hero{position:relative;display:flex;align-items:center;justify-content:space-between;gap:22px;padding:20px 22px;border:1px solid var(--ci-line);border-radius:18px;overflow:hidden;background:radial-gradient(520px 180px at 0% 0%,var(--ci-blue-bg),transparent 72%),radial-gradient(380px 200px at 100% 0%,var(--ci-violet-bg),transparent 74%),var(--ci-card);box-shadow:0 14px 34px rgba(0,0,0,.16)}
.mem-hero::before{content:"";position:absolute;left:0;right:0;top:0;height:1px;background:linear-gradient(90deg,var(--ci-blue),var(--ci-teal) 55%,var(--ci-violet));opacity:.62}
.mem-hero-main{display:flex;align-items:flex-start;gap:14px;min-width:0}
.mem-logo{width:46px;height:46px;border-radius:14px;flex:none;display:flex;align-items:center;justify-content:center;color:var(--ci-blue);background:var(--ci-blue-bg);border:1px solid var(--ci-blue-line)}
.mem-hero-text{min-width:0}
.mem-eyebrow{font-size:9.5px;line-height:1.5;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--ci-dim);margin-bottom:2px}
.mem-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.mem-hero-sub{margin-top:5px;font-size:12px;line-height:1.65;color:var(--ci-mut);max-width:700px}
.mem-hero-actions{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:wrap;justify-content:flex-end}
.mem-pill{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;border:1px solid var(--ci-line);background:var(--ci-tile);color:var(--ci-mut);font-size:10.5px;font-weight:620;line-height:1.5;white-space:nowrap}
.mem-pill-dot{width:6px;height:6px;border-radius:50%;background:var(--ci-dim);flex:none}
.mem-pill.is-on{color:var(--ci-green);border-color:var(--ci-green-line);background:var(--ci-green-bg)}
.mem-pill.is-on .mem-pill-dot{background:var(--ci-green);box-shadow:0 0 0 3px var(--ci-green-bg)}
.mem-pill.is-off{color:var(--ci-mut)}
.mem-refresh{appearance:none;border:1px solid var(--ci-line-strong);background:var(--ci-tile);color:var(--ci-text);border-radius:9px;padding:6px 13px;font-size:11.5px;line-height:1.45;cursor:pointer;transition:background .15s ease,border-color .15s ease,color .15s ease}
.mem-refresh:hover{border-color:var(--ci-blue-line);background:var(--ci-blue-bg);color:var(--ci-text)}
.ci-root.mem-root .mem-state{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;border:1px solid var(--ci-line);background:var(--ci-tile);color:var(--ci-mut);font-size:10px;font-weight:620;line-height:1.5;white-space:nowrap}
.mem-state-dot{width:6px;height:6px;border-radius:50%;background:var(--ci-dim);flex:none}
.ci-root.mem-root .mem-state.on{color:var(--ci-green);border-color:var(--ci-green-line);background:var(--ci-green-bg)}
.ci-root.mem-root .mem-state.on .mem-state-dot{background:var(--ci-green)}
.ci-root.mem-root .mem-state.pending{color:var(--ci-amber);border-color:var(--ci-amber-line);background:var(--ci-amber-bg)}
.ci-root.mem-root .mem-state.pending .mem-state-dot{background:var(--ci-amber)}
.ci-root.mem-root .mem-state.off{color:var(--ci-mut);border-color:var(--ci-line);background:var(--ci-tile)}
.mem-nav{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:16px 0 14px}
.ci-root.mem-root .mem-tabs{display:inline-flex;align-items:center;gap:3px;margin:0;padding:4px;border:1px solid var(--ci-line);border-radius:13px;background:var(--ci-card);box-shadow:0 1px 0 rgba(255,255,255,.02) inset}
.ci-root.mem-root .mem-tab{appearance:none;font-family:inherit;font-size:12.5px;line-height:1.5;font-weight:600;padding:6px 17px;border:0;border-radius:9px;background:transparent;color:var(--ci-mut);cursor:pointer;transition:background .15s ease,color .15s ease}
.ci-root.mem-root .mem-tab:hover{color:var(--ci-text);background:var(--ci-tile)}
.ci-root.mem-root .mem-tab.on{color:var(--ci-text);background:var(--ci-blue-bg);box-shadow:0 0 0 1px var(--ci-blue-line) inset}
.mem-tabs-note{font-size:10.5px;color:var(--ci-dim);white-space:normal}
.ci-root.mem-root .mem-off{display:flex;align-items:center;gap:8px;padding:9px 12px;margin-top:10px;border-radius:11px;border:1px solid var(--ci-amber-line);background:var(--ci-amber-bg);font-size:11px;line-height:1.55;color:var(--ci-mut)}
.ci-root.mem-root .ci-err{margin:10px 0;padding:8px 10px;border:1px solid var(--ci-red-line);border-radius:10px;background:var(--ci-red-bg);color:var(--ci-red);font-size:11.5px}
.mem-overview{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 12px}
.mem-ov-card{position:relative;min-width:0;padding:12px 13px;border:1px solid var(--ci-line);border-radius:14px;background:linear-gradient(180deg,rgba(255,255,255,.018),rgba(255,255,255,0) 60px),var(--ci-card);box-shadow:0 1px 0 rgba(255,255,255,.02) inset}
.mem-ov-lab{display:flex;align-items:center;gap:6px;font-size:10.5px;line-height:1.5;color:var(--ci-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mem-ov-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--ci-dim)}
.mem-ov-card.is-turn .mem-ov-dot{background:var(--ci-teal)}
.mem-ov-card.is-relation .mem-ov-dot{background:var(--ci-amber)}
.mem-ov-card.is-insight .mem-ov-dot{background:var(--ci-blue)}
.mem-ov-card.is-error .mem-ov-dot{background:var(--ci-dim)}
.mem-ov-card.is-warn .mem-ov-dot{background:var(--ci-amber)}
.mem-ov-card.is-warn .mem-ov-val{color:var(--ci-amber)}
.mem-ov-val{display:block;margin-top:3px;font-size:22px;line-height:1.25;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.mem-ov-sub{display:block;margin-top:2px;font-size:10px;line-height:1.5;color:var(--ci-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ci-root.mem-root .ci-cols{display:grid;grid-template-columns:minmax(0,1fr) 336px;gap:16px;align-items:start;flex-wrap:nowrap}
.ci-root.mem-root .ci-main{flex:none;width:auto;min-width:0;max-height:calc(100vh - 288px);min-height:520px;overflow-y:auto;overscroll-behavior:contain;padding:2px 6px 22px 2px;scrollbar-width:thin;scrollbar-color:var(--ci-line-strong) transparent}
.ci-root.mem-root .ci-rail{flex:none;width:auto;min-width:0;max-width:none;max-height:calc(100vh - 288px);overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:14px;padding:2px 4px 22px 0;scrollbar-width:thin;scrollbar-color:var(--ci-line-strong) transparent}
.ci-root.mem-root .mem-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:7px 8px;margin:0 0 10px;padding:12px 14px;border:1px solid var(--ci-line);border-radius:14px;background:var(--ci-card)}
.mem-toolbar-label{font-size:10px;letter-spacing:.02em;color:var(--ci-dim);margin-left:2px}
.ci-root.mem-root .mem-toolbar .ci-sel{height:32px;line-height:30px;min-width:104px;max-width:160px;padding:0 9px;border:1px solid var(--ci-line);border-radius:9px;background:var(--ci-tile);color:var(--ci-text);font-size:11.5px}
.ci-root.mem-root .mem-toolbar .mem-search{min-width:160px;flex:1 1 160px;max-width:260px;padding:0 10px}
.ci-root.mem-root .mem-toolbar .ci-btn{height:32px;padding:0 12px;border:1px solid var(--ci-line-strong);border-radius:9px;background:var(--ci-tile);color:var(--ci-text);font-size:11.5px}
.ci-root.mem-root .mem-toolbar .ci-btn:hover{background:var(--ci-blue-bg);border-color:var(--ci-blue-line)}
.mem-focus{font-size:10.5px;line-height:22px;padding:0 4px 0 9px;border-radius:999px;border:1px solid var(--ci-blue-line);background:var(--ci-blue-bg);color:var(--ci-blue);max-width:220px}
.ci-root.mem-root .mem-limit{margin:0 0 10px;padding:6px 10px;border:1px dashed var(--ci-line-strong);border-radius:10px;font-size:10.5px;line-height:1.55;color:var(--ci-dim)}
.ci-root.mem-root .mem-graph-wrap{border:1px solid var(--ci-line);border-radius:16px;background:radial-gradient(circle at 50% 45%,rgba(110,168,255,.10),transparent 58%),radial-gradient(circle at 80% 20%,rgba(181,160,255,.06),transparent 50%),var(--ci-card);box-shadow:0 8px 24px rgba(0,0,0,.12);overflow:hidden}
.ci-root.mem-root .mem-graph{height:clamp(260px,42vh,560px)}
.ci-root.mem-root .mem-graph-tools{top:12px;right:12px;gap:6px}
.ci-root.mem-root .mem-graph-tools .ci-btn{min-width:32px;height:30px;padding:0 9px;border:1px solid var(--ci-line-strong);border-radius:9px;background:var(--ci-tile);color:var(--ci-text);font-size:11.5px;line-height:28px;backdrop-filter:blur(6px)}
.ci-root.mem-root .mem-graph-tools .ci-btn:hover{border-color:var(--ci-blue-line);background:var(--ci-blue-bg)}
.ci-root.mem-root .mem-graph-wrap .mem-legend{border-top:1px solid var(--ci-line);background:var(--ci-tile);padding:8px 11px;gap:5px 12px;font-size:10px;line-height:1.6}
.ci-root.mem-root .mem-edge{opacity:.10}
.ci-root.mem-root .mem-edge.on{opacity:1}
.ci-root.mem-root .mem-node:hover{filter:brightness(1.15)}
.ci-root.mem-root .mem-rail .ci-sec,.ci-root.mem-root .ci-rail .ci-sec{margin:0;padding:14px 15px;border:1px solid var(--ci-line);border-radius:14px;background:var(--ci-card);box-shadow:0 1px 0 rgba(255,255,255,.02) inset}
.ci-root.mem-root .ci-rail .ci-sech{display:block;margin:0 0 8px;font-size:11px;font-weight:680;letter-spacing:.01em;text-transform:none;color:var(--ci-text)}
.ci-root.mem-root .ci-rail .ci-sub{font-size:10.5px;line-height:1.65;color:var(--ci-dim)}
.ci-root.mem-root .mem-card{border:1px solid var(--ci-line);border-radius:12px;padding:11px 13px;background:linear-gradient(180deg,rgba(255,255,255,.015),transparent 52px),var(--ci-card);transition:border-color .15s ease,background .15s ease}
.ci-root.mem-root .mem-card:hover{border-color:var(--ci-blue-line);background:var(--ci-card)}
.ci-root.mem-root .mem-card.sel{border-color:var(--ci-blue-line);box-shadow:0 0 0 1px var(--ci-blue-line) inset}
.ci-root.mem-root .mem-key{font-family:var(--ci-mono);font-size:10.5px;padding:1px 7px;border-radius:6px;border:1px solid var(--ci-line);background:var(--ci-tile);color:var(--ci-mut)}
.ci-root.mem-root .mem-type{font-size:10px;padding:1px 7px;border-radius:999px;border:1px solid var(--ci-line);color:var(--ci-mut);background:var(--ci-tile)}
.ci-root.mem-root .mem-type.turn{border-color:var(--ci-teal-line);background:var(--ci-teal-bg);color:var(--ci-teal)}
.ci-root.mem-root .mem-type.relation{border-color:var(--ci-amber-line);background:var(--ci-amber-bg);color:var(--ci-amber)}
.ci-root.mem-root .mem-prov{font-size:10px;padding:1px 7px;border-radius:999px;border:1px solid var(--ci-line);color:var(--ci-dim);background:transparent}
.ci-root.mem-root .mem-prov.private{border-color:var(--ci-green-line);background:var(--ci-green-bg);color:var(--ci-green)}
.ci-root.mem-root .mem-summary{margin-top:6px;font-size:12px;line-height:1.65;color:var(--ci-text)}
.ci-root.mem-root .mem-meta{margin-top:5px;font-size:10px;line-height:1.55;color:var(--ci-dim)}
.ci-root.mem-root .mem-settings{max-width:none;margin:0}
.ci-root.mem-root .mem-settings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start}
.ci-root.mem-root .mem-settings-grid>div{display:contents}
.ci-root.mem-root .mem-settings .ci-sec{margin:0;padding:16px 18px;border:1px solid var(--ci-line);border-radius:14px;background:linear-gradient(180deg,rgba(255,255,255,.018),rgba(255,255,255,0) 64px),var(--ci-card);box-shadow:0 1px 0 rgba(255,255,255,.02) inset}
.ci-root.mem-root .mem-settings-grid .ci-sec:nth-child(1),.ci-root.mem-root .mem-settings-grid .ci-sec:nth-child(2){grid-column:1/-1}
.ci-root.mem-root .mem-settings .ci-sech{display:block;margin:0 0 10px;font-size:13px;font-weight:680;letter-spacing:0;text-transform:none;color:var(--ci-text)}
.ci-root.mem-root .mem-settings .ci-sub{font-size:11px;line-height:1.65;color:var(--ci-mut)}
.ci-root.mem-root .mem-settings .ci-btn{height:30px;padding:0 12px;border:1px solid var(--ci-line-strong);border-radius:8px;background:var(--ci-tile);color:var(--ci-text);font-size:11.5px}
.ci-root.mem-root .mem-settings .ci-btn:hover:not(:disabled){border-color:var(--ci-blue-line);background:var(--ci-blue-bg)}
.ci-root.mem-root .mem-settings .ci-btn:disabled{opacity:.45;cursor:default}
.mem-overview+.mem-toolbar{/* no-op: keeps cascade explicit */}
.ci-root.mem-root .mem-kpis{grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0}
.ci-root.mem-root .mem-kpi{border:1px solid var(--ci-line);border-radius:12px;padding:11px 13px;background:var(--ci-tile)}
.ci-root.mem-root .mem-kpi b{font-size:22px;line-height:1.2;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.ci-root.mem-root .mem-kpi span{display:block;font-size:10.5px;letter-spacing:0;text-transform:none;color:var(--ci-dim);margin-top:3px}
.ci-root.mem-root .mem-flag{padding:11px 0;border-bottom:1px solid var(--ci-line)}
.ci-root.mem-root .mem-flag .ci-title{font-size:13px!important;font-weight:650;color:var(--ci-text)}
.ci-root.mem-root .mem-flag .ci-sub{font-size:11px;line-height:1.6;color:var(--ci-mut);margin-top:2px}
.ci-root.mem-root .mem-flag-state{font-size:11px;color:var(--ci-mut);min-width:26px;text-align:right}
.ci-root.mem-root .mem-on .mem-flag-state{color:var(--ci-green)}
.ci-root.mem-root .mem-settings .ci-sel{height:32px;line-height:30px;min-width:150px;max-width:240px;padding:0 8px;border:1px solid var(--ci-line);border-radius:9px;background:var(--ci-tile);color:var(--ci-text);font-family:inherit;font-size:11.5px}
.ci-root.mem-root .mem-bars{gap:8px}
.ci-root.mem-root .mem-bar{grid-template-columns:88px minmax(40px,1fr) 52px;gap:9px;font-size:11px}
.ci-root.mem-root .mem-bar .k{font-family:inherit;color:var(--ci-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ci-root.mem-root .mem-track{height:6px;background:var(--ci-tile);border-radius:99px;overflow:hidden}
.ci-root.mem-root .mem-fill{background:linear-gradient(90deg,var(--ci-blue),var(--ci-violet));opacity:.8}
.ci-root.mem-root .mem-vec{display:flex;flex-wrap:wrap;gap:5px 14px;font-size:11px;color:var(--ci-mut)}
.ci-root.mem-root .mem-diag{gap:8px}
.ci-root.mem-root .mem-settings .mem-kpi b{font-size:18px}
.ci-root.mem-root .mem-settings .mem-kpi{padding:9px 11px}
.ci-root.mem-root .mem-trace{border:1px solid var(--ci-line);background:var(--ci-card);border-radius:10px;padding:7px 9px}
.ci-root.mem-root .mem-trace:hover{background:var(--ci-blue-bg)}
.ci-root.mem-root .mem-trace.on{border-color:var(--ci-blue-line);background:var(--ci-blue-bg)}
@media (max-width:1100px){
 .ci-root.mem-root .ci-cols{grid-template-columns:minmax(0,1fr)}
 .ci-root.mem-root .ci-main,.ci-root.mem-root .ci-rail{max-height:none;overflow:visible;padding-right:2px}
 .mem-overview{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:860px){
 .ci-root.mem-root{padding:14px 14px 24px}
 .mem-hero{flex-direction:column;align-items:flex-start;padding:18px;gap:14px}
 .mem-hero-actions{width:100%;justify-content:space-between}
 .ci-root.mem-root .mem-settings-grid{grid-template-columns:minmax(0,1fr)}
 .ci-root.mem-root .mem-settings-grid .ci-sec{grid-column:auto}
 .ci-root.mem-root .mem-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:560px){
 .mem-overview{grid-template-columns:minmax(0,1fr)}
 .ci-root.mem-root .mem-tab{padding:6px 12px}
}
@media (prefers-reduced-motion:reduce){.ci-root.mem-root .mem-tab,.ci-root.mem-root .mem-card,.ci-root.mem-root .mem-refresh{transition:none!important}}
`;
		css += INJ_CSS;

		var CSS_TAG = "contextinjector-webui/client.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(CSS_TAG) + "]") === null) {
			var tag = document.createElement("style");
			tag.dataset.plugin = "contextinjector-webui";
			tag.dataset.pluginCss = CSS_TAG;
			tag.textContent = css;
			document.head.appendChild(tag);
		}

		function shortId(id) { return String(id || "").replace(/^session-/, "").slice(0, 8); }
		function fmtB(n) {
			var v = Number(n) || 0;
			if (v < 1024) return v + "B";
			if (v < 1048576) return (v / 1024).toFixed(1) + "KB";
			return (v / 1048576).toFixed(2) + "MB";
		}
		// [Tgroup] 工具组展示模型：仅解析服务端 canonical JSON 的可识别 v1 形状；任何异常/旧纯文本都降级为中性原文，绝不抛错、不执行内容。
		var TGROUP_TEXT_PREVIEW = 2000;
		function tgroupUtf8Bytes(s) {
			var v = String(s == null ? "" : s);
			if (typeof TextEncoder !== "undefined") { try { return new TextEncoder().encode(v).length; } catch (_) {} }
			var n = 0;
			for (var i = 0; i < v.length; i++) {
				var c = v.charCodeAt(i);
				if (c < 0x80) n += 1;
				else if (c < 0x800) n += 2;
				else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < v.length) {
					var d = v.charCodeAt(i + 1);
					if (d >= 0xDC00 && d <= 0xDFFF) { n += 4; i += 1; } else n += 3;
				} else n += 3;
			}
			return n;
		}
		function clipTgroupText(s, limit) {
			var v = String(s == null ? "" : s), lim = Number(limit) > 0 ? Number(limit) : TGROUP_TEXT_PREVIEW;
			if (v.length <= lim) return { text: v, clipped: false };
			return { text: v.slice(0, lim) + "\n…（仅显示前 " + lim + " 字符；完整内容以原始转录行为准）", clipped: true };
		}
		// 可识别形状：v===1（完整 analysis 对象）或 v===2（紧凑骨架 + 精简 analysis）；v2 的成员/调用/错误计数从 ev 推导。
		// 任何异常、缺字段、未知状态码都退回中性原文显示，绝不抛错、不执行内容。
		function parseTgroupDisplay(payload) {
			var body = String(payload == null ? "" : payload);
			var rawBytes = tgroupUtf8Bytes(body);
			var obj = null;
			try { obj = JSON.parse(body); } catch (_) { obj = null; }
			if (obj && typeof obj === "object" && !Array.isArray(obj) && obj.v === 1) {
				var a = obj.analysis;
				if (a && typeof a === "object" && !Array.isArray(a) && a.kind === "untrusted-derived-llm-analysis" && typeof a.text === "string" && a.text.trim()) {
					var meta = [];
					if (typeof obj.round === "number" && isFinite(obj.round)) meta.push("轮次 " + obj.round);
					if (Array.isArray(obj.raw)) meta.push("原始成员 " + obj.raw.length + " 项");
					if (obj.tools && typeof obj.tools === "object" && !Array.isArray(obj.tools)) {
						var names = Object.keys(obj.tools), totalCalls = 0, validTools = true;
						names.forEach(function (k) {
							var n = obj.tools[k];
							if (typeof n !== "number" || !isFinite(n) || n < 0 || Math.floor(n) !== n) validTools = false;
							else totalCalls += n;
						});
						if (validTools) meta.push("工具调用 " + totalCalls + " 次");
					}
					if (Array.isArray(obj.errors) && obj.errors.length > 0) meta.push("错误记录 " + obj.errors.length + " 项");
					var modelParts = [];
					if (typeof a.provider === "string" && a.provider.trim()) modelParts.push(a.provider.trim());
					if (typeof a.model === "string" && a.model.trim()) modelParts.push(a.model.trim());
					if (modelParts.length) meta.push("摘要模型 " + modelParts.join("/"));
					var shown = clipTgroupText(a.text.trim(), TGROUP_TEXT_PREVIEW);
					return { shape: "derived", text: shown.text, clipped: shown.clipped, meta: meta, rawBytes: rawBytes };
				}
			}
			if (obj && typeof obj === "object" && !Array.isArray(obj) && obj.v === 2) {
				var a2 = obj.analysis;
				var shapeOk = !!(a2 && typeof a2 === "object" && !Array.isArray(a2) && typeof a2.text === "string" && a2.text.trim()
					&& typeof a2.provider === "string" && a2.provider.trim() && typeof a2.model === "string" && a2.model.trim() && typeof a2.prompt === "string" && a2.prompt.trim()
					&& Array.isArray(obj.ev) && Array.isArray(obj.calls) && Array.isArray(obj.tn)
					&& typeof obj.feed_sha256 === "string" && typeof obj.skeleton_sha256 === "string");
				if (shapeOk) {
					var meta2 = [], members2 = 0, calls2 = 0, errors2 = 0;
					if (typeof obj.round === "number" && isFinite(obj.round)) meta2.push("轮次 " + obj.round);
					for (var i2 = 0; i2 < obj.ev.length; i2++) {
						var e2 = obj.ev[i2];
						if (!Array.isArray(e2)) { shapeOk = false; break; }
						if (e2[0] === 2) calls2 += 1;
						else if (e2[0] === 3) {
							if (e2.length !== 4 && e2.length !== 7) { shapeOk = false; break; }
							if (typeof e2[3] !== "number" || e2[3] < 0 || e2[3] > 3 || Math.floor(e2[3]) !== e2[3]) { shapeOk = false; break; }
							members2 += 1;
							var exit2 = e2.length === 7 ? e2[4] : null, code2 = e2.length === 7 ? e2[5] : null;
							if (e2[3] !== 0 || (typeof exit2 === "number" && exit2 !== 0) || code2 != null) errors2 += 1;
						} else if (e2[0] !== 0 && e2[0] !== 1) { shapeOk = false; break; }
					}
					if (shapeOk) {
						if (members2 > 0) meta2.push("原始成员 " + members2 + " 项");
						if (calls2 > 0) meta2.push("工具调用 " + calls2 + " 次");
						if (errors2 > 0) meta2.push("错误记录 " + errors2 + " 项");
						var modelParts2 = [];
						if (a2.provider.trim()) modelParts2.push(a2.provider.trim());
						if (a2.model.trim()) modelParts2.push(a2.model.trim());
						if (modelParts2.length) meta2.push("摘要模型 " + modelParts2.join("/"));
						var shown2 = clipTgroupText(a2.text.trim(), TGROUP_TEXT_PREVIEW);
						return { shape: "derived", text: shown2.text, clipped: shown2.clipped, meta: meta2, rawBytes: rawBytes };
					}
				}
			}
			var fallback = clipTgroupText(body || "（空载荷）", TGROUP_TEXT_PREVIEW);
			return { shape: "raw", text: fallback.text, clipped: fallback.clipped, meta: [], rawBytes: rawBytes };
		}
		// 独立纯展示组件（无 hooks/effects）：InjectView 与测试走同一棵树；所有内容仅作为 React 文本子节点，绝不 HTML 注入。
		function TgroupBlock(props) {
			var p = props || {}, payload = typeof p.payload === "string" ? p.payload : String(p.payload == null ? "" : p.payload);
			var info = parseTgroupDisplay(payload), open = !!p.open, toggle = typeof p.onToggle === "function" ? p.onToggle : function () {};
			var derived = info.shape === "derived";
			var header = [
				e("span", { key: "tag", className: "ci-gtag" }, "工具组"),
				e("span", { key: "safe", className: "ci-gsafe" }, derived ? "模型摘要 · 非原始工具结果" : "原文显示 · 非标准或无法解析结构")
			];
			info.meta.forEach(function (m, i) { header.push(e("span", { key: "m" + i, className: "ci-gmeta" }, m)); });
			header.push(e("span", { key: "bytes", className: "ci-gbytes", title: "本行载荷的 UTF-8 字节数（含结构化元数据）" }, "原文 " + fmtB(info.rawBytes)));
			return e("div", { className: "ci-g", "data-kind": "tgroup", "data-shape": info.shape },
				e("div", { className: "ci-ghd" }, header),
				e("div", { className: "ci-gtext" + (open ? "" : " ci-clamp"), role: "button", tabIndex: 0, "aria-expanded": !!open, onClick: toggle, onKeyDown: function (ev) { if (ev && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); toggle(ev); } }, title: open ? "收起" : "展开" }, info.text));
		}

		// 折叠后请求结构：给面板一行摘要（节点数/总字节/最大的几组），明细按需展开。
		// 为什么按 role/src 聚合：一次折叠常有数百个同质节点（assistant/model、tool/tool），
		//   逐节点平铺会把面板撑成一面字墙（实测 303 节点）。分组后仍保留逐节点明细供核验。
		function frameSummary(nodes) {
			var list = Array.isArray(nodes) ? nodes : [];
			var groups = {}, order = [], total = 0;
			list.forEach(function (x) {
				var b = Number(x && x.bytes) || 0;
				var role = String((x && x.role) || "?");
				var src = x && x.src ? String(x.src) : "";
				var k = src ? role + "/" + src : role;
				total += b;
				if (!groups[k]) { groups[k] = { k: k, n: 0, b: 0 }; order.push(k); }
				groups[k].n += 1; groups[k].b += b;
			});
			var gs = order.map(function (k) { return groups[k]; }).sort(function (a, b) { return b.b - a.b || (a.k < b.k ? -1 : 1); });
			return {
				n: list.length, total: total, groups: gs, top: gs.slice(0, 4),
				text: list.map(function (x) {
					return String((x && x.role) || "?") + (x && x.src ? "/" + x.src : "") + ":" + (Number(x && x.bytes) || 0) + "B";
				}).join("\n")
			};
		}
		function parseTranscript(text) {
			var rounds = [], cur = null;
			(text || "").split("\n").forEach(function (line) {
				var rm = /^\[ROUND\]\s*(\d+)/.exec(line);
				if (rm) { cur = { n: Number(rm[1]), blocks: [] }; rounds.push(cur); return; }
				if (!cur) return;
				var m;
				if ((m = /^\[U\]\s?(.*)/.exec(line))) { cur.blocks.push({ k: "u", t: m[1] }); return; }
				if ((m = /^\[A\]\s?(.*)/.exec(line))) { cur.blocks.push({ k: "a", t: m[1] }); return; }
				// EXTREASON 外置推理简报：转录里的 `[R] …` 行自成一块（kind "r" = 推理），
				// 不再被下面「未识别行按 AI 显示」的兜底吞成 AI 块（用户报：`[R]` 段还顶着 AI 图标）。
				if ((m = /^\[R\]\s?(.*)/.exec(line))) { cur.blocks.push({ k: "r", t: m[1] }); return; }
				// [Tgroup] 工具组：与 [T] 严格区分，载荷整体保存为字符串（可能是 canonical JSON，也可能是旧纯文本/坏 JSON），绝不走 AI 兜底。
				if ((m = /^\[Tgroup\] (.*)$/.exec(line))) { cur.blocks.push({ k: "g", t: m[1] }); return; }
				if ((m = /^\[T\]\s?(.*)/.exec(line))) { cur.blocks.push({ k: "t", t: m[1] }); return; }
				if (line.trim()) { cur.blocks.push({ k: "a", t: line.trim() }); }
			});
			return rounds;
		}

		class ErrorBoundary extends React.Component {
			constructor(props) { super(props); this.state = { error: null }; }
			static getDerivedStateFromError(error) { return { error: error }; }
			render() {
				if (this.state.error) {
					return React.createElement("div", { style: { color: "#ff6b6b", padding: 12, fontFamily: "ui-monospace,SFMono-Regular,Consolas,monospace", fontSize: 12, whiteSpace: "pre-wrap" } },
						"[\u6CE8\u5165\u9762\u677F\u6E32\u67D3\u9519\u8BEF] " + String((this.state.error && this.state.error.message) || this.state.error) + "\n" + String((this.state.error && this.state.error.stack) || ""));
				}
				return this.props.children;
			}
		}
		// ===== 模块级共享 /status 采样器（会话页「压缩中」小标 + 「注入」面板共用；全局唯一 500ms 定时器）=====
		// 为什么收口：两个消费者都要看同一份 /status（尤其 foldInflight）。各起一个 500ms setInterval =
		//   同一 URL 双份请求 + 两处可能泄漏的定时器。这里只留一个采样面：
		//   key = sessionId（"" = 全局）→ 每个 key 一份快照 + 一张订阅表；订阅数归零 → clearInterval。
		// 生命周期：首个消费者挂载才启动；最后一个卸载即停，并丢掉该 key 的快照（不留"在飞"残留假象）。
		// 失败：保留上一次快照，把错误写进快照 err（面板照旧 setErr；小标只读 data.foldInflight，静默）。
		var CI_STATUS_MS = 500;
		var ciStatus = (function () {
			var subs = {};   // key -> [fn]
			var snaps = {};  // key -> { data, err, at }
			var timer = null;
			function notify(key, snap) {
				if (!subs[key]) return; // 已无订阅者：卸载后的迟到响应直接丢弃（不写状态、不回调）
				snaps[key] = snap;
				subs[key].slice().forEach(function (fn) { try { fn(snap); } catch (x) {} });
			}
			function read(key) {
				var q = key ? "?sessionId=" + encodeURIComponent(key) : "";
				return fetch("/api/context-inject/status" + q, { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (s) { notify(key, { data: s, err: null, at: Date.now() }); return s; })
					.catch(function (x) { notify(key, { data: (snaps[key] && snaps[key].data) || null, err: x, at: Date.now() }); return null; });
			}
			function tick() { Object.keys(subs).forEach(read); }
			function stopIfIdle() {
				if (Object.keys(subs).length === 0 && timer !== null) { clearInterval(timer); timer = null; }
			}
			return {
				snapshot: function (key) { return snaps[key] || null; },
				subscribe: function (key, fn) {
					if (!subs[key]) subs[key] = [];
					subs[key].push(fn);
					if (timer === null) timer = setInterval(tick, CI_STATUS_MS); // 首个消费者：启动采样
					if (snaps[key]) fn(snaps[key]); // 命中缓存先回放（切 tab 回来不闪空白），下一拍再刷
					else read(key);                 // 否则立即采一次（等价于旧实现的"挂载即 status()"）
					return function () {
						var list = subs[key];
						if (!list) return; // 幂等：重复调用/已停
						var i = list.indexOf(fn);
						if (i >= 0) list.splice(i, 1);
						if (list.length !== 0) return;
						delete subs[key];
						delete snaps[key];  // 订阅数归零即丢快照
						stopIfIdle();
					};
				},
				refresh: function (key) { return read(key); },
			};
		})();
		// 触发点中文标签（v1.10.37 起生产触发点只有 turn-end；旧记录里的 turn-stopping 仍照常显示）
		function trigLabel(t) {
			return t === "turn-end" ? "本轮结束触发"
				: t === "turn-stopping" ? "本轮结束触发（旧触发点）"
				: t === "pre-step" ? "下一轮开始前触发（旧触发点）"
				: (t || "触发点未知");
		}
		// ===== v1.10.85 · Inject panel redesign helpers (pure; exported via __test) =====
		function injNormSid(s) { return String(s == null ? "" : s).replace(/^session-?/i, ""); }
		function injNum(n) {
			var v = Number(n);
			if (!isFinite(v)) return "—";
			return Math.round(v).toLocaleString("en-US");
		}
		function injErrText(x) {
			if (!x) return "未知错误";
			if (typeof x === "string") return x;
			var m = String(x.message || x);
			return m && m !== "[object Object]" ? m : "请求失败";
		}
		// Read an API JSON body and turn {ok:false,error} / non-2xx into a readable Error.
		function injReadApi(r) {
			if (!r) return Promise.reject(new Error("没有响应"));
			return Promise.resolve().then(function () { return r.json(); }).catch(function () {
				throw new Error("响应不是有效 JSON（HTTP " + ((r && r.status) || "?") + "）");
			}).then(function (b) {
				if (r.ok !== false && b && b.ok === true) return b;
				var why = b && (b.error || b.message);
				throw new Error((r.ok === false ? "HTTP " + (r.status || "?") + " · " : "") + (why ? String(why) : "请求失败"));
			});
		}
		function injBudgetStatusLabel(s) {
			var v = String(s == null ? "" : s);
			if (!v || v === "unrecorded") return "预算未记录";
			if (v === "met") return "预算内";
			if (v === "safe-partial") return "已改写，但仍超预算";
			if (v === "blocked-over-budget") return "超出预算";
			if (v === "disabled") return "未启用预算";
			return "状态未知";
		}
		var INJ_TG_TEXT = {
			"applied": ["已整理并写入", "ok"],
			"baseline-met": ["预算还够用，无需调用模型", "info"],
			"budget-disabled": ["未设置预算，不会触发", "muted"],
			"no-eligible-round": ["没有找到可以安全整理的旧轮", "info"],
			"insufficient-net-saving": ["整理后节省不足，未采纳", "warn"],
			"route-missing": ["当前会话没有可用模型，未调用", "warn"],
			"raw-dir-missing": ["找不到原始记录，已跳过", "warn"],
			"model-call-unavailable": ["模型服务不可用，已跳过", "warn"],
			"call-exception": ["模型调用异常，已保持原样", "warn"],
			"gate:sid-not-allowed": ["当前会话未纳入自动整理名单", "warn"],
			"gate:session-gate-off": ["折叠总开关或会话门禁已关闭", "muted"],
			"gate:disabled": ["旧轮整理未开启", "muted"],
			"gate:kill-switch": ["紧急停用开关生效", "warn"],
			"gate:invalid-sid": ["会话标识无效，已跳过", "warn"],
			"gate:invalid-input": ["设置格式无效，已跳过", "warn"],
			"already-has-tgroup": ["这一轮已包含工具组摘要，跳过", "muted"],
			"synthetic-tool-row": ["这一轮含无法追溯原文的工具行，跳过", "info"],
			"no-raw-anchor": ["这一轮没有可核对的原始记录编号，跳过", "info"],
			"raw-pointer-not-tool": ["记录编号指向的不是工具输出，跳过", "info"],
			"no-human-anchor": ["这一轮找不到对应的真人消息，跳过", "info"],
			"spans-human-intervals": ["工具记录跨越了多轮对话，跳过", "info"],
			"raw-anchor-text-mismatch": ["真人消息与原始记录不一致，跳过", "warn"],
			"raw-tool-count-mismatch": ["工具记录数量对不上，跳过", "info"],
			"raw-order-mismatch": ["工具记录顺序对不上，跳过", "info"],
			"raw-interval-conflict": ["多轮对话指向同一段原始记录，跳过", "info"],
			"raw-interval-multi-round": ["多轮对话落在同一段原始记录里，跳过", "info"],
			"raw-interval-order-conflict": ["对话轮次与原始记录顺序冲突，跳过", "info"],
			"raw-membership-mismatch": ["整理出的成员与原始记录不一致，跳过", "warn"],
			"input-too-large": ["这一轮内容太长，超过输入上限，跳过", "info"],
			"batch-input-too-large": ["合并发送超过输入上限，已改从下一轮重试", "info"],
			"batch-prompt": ["合并发送内容生成失败，跳过", "warn"],
			"not-profitable": ["这几轮即使摘要极短也省不出足够字节，未调用模型", "info"],
			"raw:no-raw-file": ["该会话没有原始记录文件，跳过", "info"],
			"raw:empty": ["原始记录文件为空，跳过", "info"],
			"raw:raw-read-failed": ["原始记录读取失败，跳过", "warn"],
			"raw:raw-parse-error": ["原始记录格式损坏，跳过", "warn"],
			"raw:raw-duplicate-seq": ["原始记录存在重复编号，跳过", "warn"],
			"scan-failed": ["无法核对对话轮次，跳过", "warn"]
		};
		function injTgroupReason(reason) {
			var r = String(reason == null ? "" : reason);
			if (Object.prototype.hasOwnProperty.call(INJ_TG_TEXT, r)) return { label: INJ_TG_TEXT[r][0], tone: INJ_TG_TEXT[r][1], code: r };
			if (r.indexOf("gate:") === 0) return { label: "未通过触发条件，已跳过", tone: "muted", code: r };
			if (r.indexOf("raw:") === 0) return { label: "原始记录不可用或不完整，已跳过", tone: "warn", code: r };
			if (r.indexOf("events:") === 0) return { label: "原始事件整理失败，跳过", tone: "warn", code: r };
			if (r.indexOf("skeleton:") === 0) return { label: "整理骨架生成失败，跳过", tone: "warn", code: r };
			if (r.indexOf("prompt:") === 0) return { label: "发送内容生成失败，跳过", tone: "warn", code: r };
			if (r.indexOf("call:") === 0) return { label: "模型调用失败，已保持原样", tone: "warn", code: r };
			if (r.indexOf("response:") === 0) return { label: "模型返回内容不合格式，已保持原样", tone: "warn", code: r };
			if (r.indexOf("analysis:") === 0) return { label: "摘要未通过检查，已保持原样", tone: "warn", code: r };
			if (r.indexOf("line:") === 0) return { label: "摘要记录生成失败，已保持原样", tone: "warn", code: r };
			if (r.indexOf("verify:") === 0) return { label: "摘要与原始记录不一致，已保持原样", tone: "warn", code: r };
			if (r.indexOf("placement:") === 0) return { label: "无法安全替换旧内容，已保持原样", tone: "warn", code: r };
			if (r.indexOf("config:") === 0) return { label: "设置未通过校验或未开启", tone: "muted", code: r };
			return { label: r ? ("未通过：" + r) : "未通过", tone: "warn", code: r };
		}
		function injTgroupDiagnostic(data, sid) {
			var d = data && typeof data === "object" ? data : {};
			var ctrl = d.control && typeof d.control === "object" ? d.control : {};
			var rawTg = ctrl.tgroup;
			var cfg = rawTg && typeof rawTg === "object" && !Array.isArray(rawTg) ? rawTg : null;
			var enabled = !!(cfg && cfg.enabled === true);
			var bare = injNormSid(sid);
			var allowed = !!(cfg && Array.isArray(cfg.allowSessions) && cfg.allowSessions.some(function (x) { return injNormSid(x) === bare; }));
			var masterOn = ctrl.enabled === true;
			var lf = d.lastFold && typeof d.lastFold === "object" ? d.lastFold : null;
			var own = !!(lf && (d.lastFoldPerSession !== false || (lf.sessionId && injNormSid(lf.sessionId) === bare)));
			var report = null;
			if (own) {
				if (lf.tgroup && typeof lf.tgroup === "object") report = lf.tgroup;
				else if (lf.transcriptBudget && lf.transcriptBudget.tgroup && typeof lf.transcriptBudget.tgroup === "object") report = lf.transcriptBudget.tgroup;
			}
			var diag = { enabled: enabled, allowed: allowed, masterOn: masterOn, report: report, key: "off", tone: "muted", label: "未开启", detail: "", code: "", metrics: [], skipped: [], round: null, savedBytes: 0, g: null };
			var skip = report && Array.isArray(report.skipped) ? report.skipped : [];
			diag.skipped = skip.map(function (x) {
				var rr = injTgroupReason(x && x.reason);
				return { round: x && x.round, label: rr.label, code: String((x && x.reason) || ""), bytes: x && x.bytes, max: x && x.max };
			});
			if (!enabled) {
				diag.detail = "开启后，仅参与折叠的会话在常规折叠后仍超出预算时，才可能整理一个旧轮；每轮折叠最多尝试一次。";
				return diag;
			}
			if (!masterOn) {
				diag.key = "standby"; diag.label = "总开关已关闭";
				diag.detail = "折叠总开关关闭时不会触发；打开总开关后生效。";
				return diag;
			}
			if (!allowed) {
				diag.key = "blocked"; diag.tone = "warn"; diag.label = "当前会话未纳入自动整理名单";
				diag.detail = "只有名单内的会话会触发。修改参与折叠的会话时，该名单会自动同步。";
				return diag;
			}
			if (!report) {
				diag.key = "waiting"; diag.tone = "info"; diag.label = "等待下一次折叠";
				diag.detail = "当前会话还没有开启后的运行记录。打开开关本身不会触发折叠；需要等一次仍超出预算的跨轮折叠。";
				return diag;
			}
			var status = String(report.status || "");
			var reason = String(report.reason || "");
			if (status === "applied") {
				// v1.10.88: a pooled batch yields separate single-round Tgroups. One round keeps the old wording.
				var rounds = Array.isArray(report.rounds) && report.rounds.length ? report.rounds.filter(function (x) { return Number.isInteger(x) && x > 0; }) : (report.round != null ? [report.round] : []);
				if (!rounds.length && Array.isArray(report.items)) rounds = report.items.map(function (x) { return x && x.round; }).filter(function (x) { return Number.isInteger(x) && x > 0; });
				var multi = rounds.length > 1;
				diag.key = "applied"; diag.tone = "ok"; diag.round = rounds.length ? rounds[0] : report.round; diag.rounds = rounds;
				diag.g = report.g || (Array.isArray(report.items) && report.items.length === 1 ? report.items[0].g : null) || null; diag.savedBytes = Number(report.tgroupSavedBytes) || 0;
				diag.label = multi ? ("已整理第 " + rounds.join("、") + " 轮") : ("已整理第 " + (report.round != null ? report.round : "?") + " 轮");
				diag.code = "applied";
				diag.detail = multi
					? ("分别为这 " + rounds.length + " 轮各生成一条独立的工具组摘要，原位替换各自全部工具结果记录；合计净省 " + injNum(diag.savedBytes) + " B，其他内容保持不变。")
					: ("一条工具组摘要替换了这一轮的全部工具结果记录，净省 " + injNum(diag.savedBytes) + " B；其他内容保持不变。");
				if (report.memberCount != null) diag.metrics.push(report.memberCount + " 条工具结果");
				if (report.call && report.call.route) diag.metrics.push("模型 " + String(report.call.route.provider || "") + " / " + String(report.call.route.model || ""));
				if (report.call && Number.isFinite(Number(report.call.wallMs))) diag.metrics.push("耗时 " + injNum(report.call.wallMs) + " 毫秒");
				if (report.call && report.call.usage && Number.isFinite(Number(report.call.usage.totalTokens))) diag.metrics.push("tokens " + injNum(report.call.usage.totalTokens));
				return diag;
			}
			if (status === "skipped") {
				var info = injTgroupReason(reason);
				diag.key = "skipped"; diag.code = reason; diag.label = info.label; diag.tone = info.tone;
				var after = Number(report.baselineAfterBytes);
				var budget = Number(ctrl.transcriptBudgetBytes);
				if (reason === "baseline-met") {
					diag.detail = (Number.isFinite(after) && Number.isFinite(budget) && budget > 0)
						? "常规折叠后为 " + injNum(after) + " B，没有超过预算 " + injNum(budget) + " B，所以不需要调用模型。"
						: "常规折叠后没有超过预算，所以不需要调用模型。";
				} else if (reason === "no-eligible-round") {
					diag.detail = "没有找到同时满足原始记录可核对、顺序一致和输入上限的旧轮；" + (diag.skipped.length ? "各轮跳过原因见下。" : "本次没有调用模型。");
				} else if (reason === "budget-disabled") {
					diag.detail = "当前没有启用转录预算；没有体积门槛时不会生成工具组摘要。";
				} else if (reason.indexOf("gate:") === 0) {
					diag.detail = "当前触发条件未满足；没有调用模型，已有折叠结果不受影响。";
				} else if (reason.indexOf("raw:") === 0 || reason === "scan-failed") {
					diag.detail = "原始记录或对话轮次无法核对，已跳过；已有折叠结果不受影响。";
				} else {
					diag.detail = "未达到整理条件，已跳过；没有产生半成品。";
				}
				if (report.call && report.call.attempted) {
					if (report.call.route) diag.metrics.push("模型 " + String(report.call.route.provider || "") + " / " + String(report.call.route.model || ""));
					if (Number.isFinite(Number(report.call.wallMs))) diag.metrics.push("耗时 " + injNum(report.call.wallMs) + " 毫秒");
				}
				return diag;
			}
			if (status === "fallback") {
				var finfo = injTgroupReason(reason);
				diag.key = "fallback"; diag.tone = finfo.tone || "warn"; diag.code = reason; diag.label = finfo.label;
				diag.detail = "已整轮保持原样，没有写入摘要，也没有只改写一半。";
				if (reason === "insufficient-net-saving") {
					var sb = Number(report.savedBytes);
					diag.detail = "整理后的净节省为 " + (Number.isFinite(sb) ? injNum(sb) : "?") + " B，没有达到最低节省要求；整轮保持原样。";
				}
				var call2 = report.call;
				if (call2 && call2.attempted) {
					if (call2.route) diag.metrics.push("模型 " + String(call2.route.provider || "") + " / " + String(call2.route.model || ""));
					if (Number.isFinite(Number(call2.wallMs))) diag.metrics.push("耗时 " + injNum(call2.wallMs) + " 毫秒");
					if (call2.usage && Number.isFinite(Number(call2.usage.totalTokens)) && Number(call2.usage.totalTokens) > 0) diag.metrics.push("tokens " + injNum(call2.usage.totalTokens));
				}
				return diag;
			}
			if (status === "disabled") {
				diag.key = "disabled"; diag.tone = "muted"; diag.code = reason;
				var din = injTgroupReason(reason);
				diag.label = "未开启";
				diag.detail = din.label + "；本次只进行了常规折叠。";
				return diag;
			}
			diag.key = "unknown"; diag.tone = "warn"; diag.label = "未识别的整理状态"; diag.code = status || reason;
			diag.detail = "运行记录缺少可识别的状态（" + (status || "空") + "）；以已有折叠结果为准。";
			return diag;
		}
		function injTimeLabel(ts) {
			var n = Number(ts);
			if (!isFinite(n) || n <= 0) return "";
			var d = new Date(n), p = function (x) { return (x < 10 ? "0" : "") + x; };
			return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
		}
		function injIssueSourceLabel(src) {
			var s = String(src == null ? "" : src);
			if (s === "fold-errors") return "后台折叠记录";
			if (s === "last-fold") return "最近一次折叠";
			if (s === "tgroup") return "旧轮自动整理";
			if (s === "action") return "面板操作";
			if (s === "status") return "状态刷新";
			return s;
		}
		// Collect everything that should be shown in "运行诊断": request errors, persisted fold errors and unsafe Tgroup outcomes.
		function injectIssues(data, sid, statusErr, actionErr) {
			var out = [];
			if (statusErr) out.push({ key: "status", tone: "danger", title: "无法获取最新状态", detail: String(statusErr), source: "状态刷新", sourceRaw: "/api/context-inject/status", time: "" });
			if (actionErr) out.push({ key: "action", tone: "danger", title: "上一次操作没有完成", detail: String(actionErr), source: "面板操作", sourceRaw: "panel", time: "" });
			var d = data && typeof data === "object" ? data : {};
			var lf = d.lastFold && typeof d.lastFold === "object" ? d.lastFold : null;
			var lfT = lf ? Number(lf.t) : NaN;
			var fes = Array.isArray(d.foldErrors) ? d.foldErrors : [];
			fes.slice(0, 4).forEach(function (e, i) {
				if (!e || typeof e !== "object") return;
				var isDrift = e.kind === "foldtext-drift";
				var title = e.err ? "后台折叠出现异常" : (isDrift ? "内容核对不一致，本次未折叠" : ("后台折叠记录" + (e.kind ? " · " + String(e.kind) : "")));
				var detail = e.err ? String(e.err) : (isDrift ? ("旧转录与预期内容不一致，为避免丢失内容本次保持原样（旧 " + injNum(e.ownBytes) + " B / 新 " + injNum(e.foldBytes) + " B）。") : String(e.kind || "没有提供错误说明"));
				var t = Number(e.t);
				var old = Number.isFinite(t) && Number.isFinite(lfT) && t < lfT;
				out.push({ key: "fe" + i, tone: "warn", title: title, detail: detail, source: "后台折叠记录", sourceRaw: "fold-errors", time: injTimeLabel(t), code: [e.trigger, e.step != null ? "步骤 " + e.step : ""].filter(Boolean).join(" · "), old: old });
			});
			if (lf && lf.condenseErr) out.push({ key: "ce", tone: "warn", title: "最近一次折叠包含旧版压缩错误", detail: String(lf.condenseErr), source: "最近一次折叠", sourceRaw: "last-fold", time: injTimeLabel(lfT), code: String(lf.condenseErrKind || "") });
			var tg = injTgroupDiagnostic(d, sid);
			if (tg.report) {
				var st = String(tg.report.status || "");
				var rs = String(tg.report.reason || "");
				if (st === "fallback") {
					out.push({ key: "tg", tone: "warn", title: "旧轮自动整理未采纳，已保持原样", detail: tg.label + "；整轮内容没有改动，也没有只改写一半。", source: "旧轮自动整理", sourceRaw: "tgroup", time: "", code: tg.code });
				} else if (st === "skipped" && /^(raw:|scan-failed)/.test(rs)) {
					out.push({ key: "tg", tone: "warn", title: "旧轮自动整理因原始记录问题跳过", detail: tg.label + "；已有折叠结果不受影响。", source: "旧轮自动整理", sourceRaw: "tgroup", time: "", code: tg.code });
				} else if (st === "disabled" && /^config:/.test(rs) && rs !== "config:disabled" && rs !== "config:missing") {
					out.push({ key: "tg", tone: "warn", title: "旧轮自动整理的设置未通过校验", detail: "请关闭后重新开启；在此之前不会调用模型，已有折叠结果不受影响。", source: "旧轮自动整理", sourceRaw: "tgroup", time: "", code: tg.code });
				}
			}
			return out;
		}

		function InjectView(props) {
			var _d = useState(null), data = _d[0], setData = _d[1];
			var _e = useState(null), err = _e[0], setErr = _e[1];
			var _on = useState(false), on = _on[0], setOn = _on[1];
			var _sel = useState({}), sel = _sel[0], setSel = _sel[1];
			var _ws = useState({}), wss = _ws[0], setWss = _ws[1];
			var _ow = useState({}), openWs = _ow[0], setOpenWs = _ow[1];
			// LOGcompiler「会话记录」区分组展开态（独立于白名单 openWs，避免互相影响）
			var _lgow = useState({}), lgOpenWs = _lgow[0], setLgOpenWs = _lgow[1];
			function toggleLgGroup(w) { setLgOpenWs(function (prev) { var n = Object.assign({}, prev); if (n[w]) delete n[w]; else n[w] = true; return n; }); }
			// 归档会话不进入白名单候选（与左侧栏一致）
			var _all = useState(false), allRounds = _all[0], setAllRounds = _all[1];
			var _ex = useState({}), expanded = _ex[0], setExpanded = _ex[1];
			var _busy = useState(false), busy = _busy[0], setBusy = _busy[1];
			// 右键菜单（会话 chip → 导出 LOG / 复制会话 ID）【取自 RCS-0.1.0 返回包】
			//   菜单只在"有菜单"时挂全局监听：点空白/Escape/滚动都关掉（滚动用捕获阶段，容器内滚动也生效）。
			var _ctx = useState(null), ctxMenu = _ctx[0], setCtxMenu = _ctx[1];
			var _wsq = useState(""), wsQuery = _wsq[0], setWsQuery = _wsq[1];
			var _se = useState(null), statusErr = _se[0], setStatusErr = _se[1];
			useEffect(function () {
				if (!ctxMenu) return;
				var close = function () { setCtxMenu(null); };
				var onKey = function (ev) { if (ev && ev.key === "Escape") close(); };
				document.addEventListener("click", close);
				document.addEventListener("keydown", onKey);
				window.addEventListener("scroll", close, true);
				return function () {
					document.removeEventListener("click", close);
					document.removeEventListener("keydown", onKey);
					window.removeEventListener("scroll", close, true);
				};
			}, [ctxMenu]);
			var cur = (props && props.sessionId) || null;
			// 一次采样落到本视图状态（原 status().then 的主体，逐字保留；现由共享采样器的订阅回调驱动）
			function applyStatus(s) {
				setData(s);
				setOn(!!(s.control && s.control.enabled));
				var m = {}, g = {};
				(s.control && s.control.sessions || []).forEach(function (x) { m[x] = true; });
				setSel(m);
				(s.sessions || []).forEach(function (s2) { if (!g[s2.workspace]) g[s2.workspace] = []; g[s2.workspace].push(s2); });
				Object.keys(g).forEach(function (w) { g[w].sort(function (a, b) { return (a.archived === b.archived ? 0 : a.archived ? 1 : -1) || a.id.localeCompare(b.id); }); });
				setWss(g);
				return s;
			}
			// 手动/写后刷新：交给共享采样器（同一 URL、同一 500ms 采样面）——本视图不再自建定时器；
			// 失败同样经快照 err 回到下面的订阅回调（错误处理口径不变）。
			function status() { return ciStatus.refresh(cur || ""); }
			function save(patch) {
				setBusy(true); setErr(null);
				return fetch("/api/context-inject/config", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify(patch || { enabled: on, sessions: Object.keys(sel).filter(function (k) { return sel[k]; }) }),
				}).then(injReadApi).then(function () { return status(); }).catch(function (x) { setErr("保存折叠设置失败：" + injErrText(x)); }).finally(function () { setBusy(false); });
			}
			useEffect(function () {
				// 轮询周期 2s → 0.5s：后台折叠常在 2s 内就落定，「在飞 → 已完成」这整段状态会被 2s 采样整段跳过，
				//   用户看不到「上一轮输出压缩中…」。0.5s 下 2s 的折叠约能采到 4 次。
				// v2.3：采样面收口到模块级 ciStatus（与会话页「压缩中」小标同一轮采样、同一 500ms 周期）；
				//   本视图只订阅快照，不再自建 setInterval ⇒ 两个消费者合计仍只有一份定时器，卸载由 refCount 停掉。
				return ciStatus.subscribe(cur || "", function (snap) {
					if (snap && snap.err) { setStatusErr(injErrText(snap.err)); return; }
					if (snap && snap.data) { setStatusErr(null); applyStatus(snap.data); }
				});
			}, [cur]);
			// v1.9：本会话档位经 /session 端点读写（与 composer 同一通道）——
			// 勾选 = 启用无损折叠（写 sessionModes=off 并入白名单）；取消 = none（移出白名单+清档）。
			// 保证白名单与 sessionModes 永远一致：无"白名单内却无档"的悬空态（插件侧无档=不折叠）。
			function setSessionMode(id, mode) {
				if (!id) return Promise.resolve();
				setBusy(true); setErr(null);
				return fetch("/api/context-inject/session", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ sessionId: id, mode: mode }),
				}).then(injReadApi).then(function () { return status(); }).catch(function (x) { setErr("切换本会话折叠状态失败：" + injErrText(x)); }).finally(function () { setBusy(false); });
			}
			function toggleSession(id) {
				setSessionMode(id, sel[id] ? "none" : "off");
			}
		function toggleGroup(w) {
				setOpenWs(function (prev) { var n = Object.assign({}, prev); if (n[w]) delete n[w]; else n[w] = true; return n; });
			}
			function toggleExpand(id) {
				var n = Object.assign({}, expanded);
				if (n[id]) delete n[id]; else n[id] = true;
				setExpanded(n);
			}
			var lf = (data && data.lastFold) || null;
			// 面板长期显示"上次折叠"：不给时间与版本，一条一天前的失败会被读成正在持续报错
			// （真机 11-02：260e1607 的记录停在 11-01 22:43 / v1.10.58，该会话此后再没折叠过）。
			var lfWhen = '';
			var lfVer = '';
			var lfStale = false;
			if (lf && lf.t) {
				var _d = new Date(lf.t), _p = function (n) { return (n < 10 ? '0' : '') + n; };
				lfWhen = (_d.getMonth() + 1) + '-' + _p(_d.getDate()) + ' ' + _p(_d.getHours()) + ':' + _p(_d.getMinutes());
				lfStale = (Date.now() - lf.t) > 6 * 3600 * 1000;
				var _m = lf.plugin ? String(lf.plugin).match(/^v[0-9.]+/) : null;
				lfVer = _m ? _m[0] : '';
			}
			var lfLabel = '上次折叠' + (lfWhen ? '(' + lfWhen + (lfVer ? ' · ' + lfVer : '') + ')' : '');
			// 【在飞折叠】「上一轮输出压缩中…」：数据来自 /status.foldInflight（host 读插件写的在飞标记）。
			// 为什么需要：turn-end 触发的是**后台**折叠（只排队、不阻塞本轮），浓缩模型要跑几秒~十几秒；
			//   这段时间 lastFold 仍是上一轮的结果，面板看起来"什么都没发生"（用户实测困惑点）。
			// 秒数不需要额外定时器：本视图每 0.5s 轮询 /status，重渲染即自动走秒。
			var fin = (data && data.foldInflight) || null;
			var finOn = !!fin;
			// 「已完成」小标签：只在"在飞 → 消失"那一次转换后短暂出现，靠 0.5s 轮询重渲染自然消退（不起定时器）。
			// 保留期 30s（原 8s）：落定本身很容易一闪而过，8s 常在被看到之前就消失；30s 保证用户至少看见一次。
			var FIN_DONE_MS = 30000;
			var _finDone = useState(0), finDoneAt = _finDone[0], setFinDoneAt = _finDone[1];
			var prevFinOn = useRef(false);
			useEffect(function () {
				if (prevFinOn.current && !finOn) setFinDoneAt(Date.now()); // 落定（成功/失败都算）
				prevFinOn.current = finOn;
			}, [finOn]);
			// 触发点中文标签已提到模块级（trigLabel）：会话页「压缩中」小标与本面板共用同一份口径
			function inflightLine(f) {
				var t0 = Number(f && f.startedAt);
				var sec = Number.isFinite(t0) ? Math.max(0, Math.round((Date.now() - t0) / 1000)) : null;
				return e("div", { className: "ci-sech ci-fin", style: { margin: "0 0 6px" }, title: "后台折叠进行中：本轮输出结束后已排队，浓缩模型返回即落 last-fold（下一轮请求前会 join）" },
					e("span", { className: "ci-pulse" }),
					"上一轮输出压缩中…",
					e("span", { className: "ci-sub" }, trigLabel(f && f.trigger) + (sec != null ? " · 已 " + sec + "s" : "")));
			}
			var rounds = parseTranscript(lf && (lf.full || lf.preview || ""));
			var shown = allRounds ? rounds : rounds.slice(-3);
			var lfOn = !!(data && data.control && data.control.enabled);
			var wsNames = Object.keys(wss).sort();

			function chip(s) {
				var ttl = s.title || "";
				var label = ttl || shortId(s.id);
				var onChip = !!sel[s.id];
				return e("button", {
					key: s.id, type: "button", role: "checkbox", "aria-checked": onChip, disabled: busy,
					className: "inj-ws-item" + (onChip ? " is-on" : ""),
					title: s.id + (s.workspace ? " @ " + s.workspace : "") + (onChip ? " · 已在自动折叠名单中" : " · 未加入自动折叠名单") + "。左键切换；右键可导出 LOG 或复制会话 ID。",
					onClick: function () { toggleSession(s.id); },
					onContextMenu: function (ev) {
						ev.preventDefault(); ev.stopPropagation();
						setCtxMenu({ x: ev.clientX, y: ev.clientY, sid: s.id, title: ttl || shortId(s.id), hasLog: lgHasLog(s.id) });
					} },
					e("span", { className: "inj-ws-check", "aria-hidden": "true" }, onChip ? "✓" : ""),
					e("span", { className: "inj-ws-title" }, label),
					e("code", { className: "inj-ws-short" }, shortId(s.id)));
			}
			function msgBlock(b, i, roundId) {
				var id = roundId + ":" + i;
				var open = !!expanded[id];
				if (b.k === "g") return e(TgroupBlock, { key: id, payload: b.t, open: open, onToggle: function () { toggleExpand(id); } });
				if (b.k === "t") {
					var st = String(b.t).split("|").map(function (s) { return s.trim(); })
						.filter(function (s) { return /^(OK|FAIL|ERR|PARTIAL|CANCEL)$/.test(s); })[0] || "";
					var ok = st === "OK";
					return e("div", { key: id, className: "inj-tline " + (ok ? "is-ok" : "is-fail") },
						e("div", { className: "inj-tline-txt", role: "button", tabIndex: 0, "aria-expanded": !!open, onClick: function () { toggleExpand(id); }, onKeyDown: function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleExpand(id); } }, title: "工具结果记录 · 点击" + (open ? "收起" : "展开") + "全文" },
							e("span", { className: "inj-tdot", "aria-hidden": "true" }),
							e("span", { className: "inj-tline-code" + (open ? "" : " ci-clamp") }, b.t)));
				}
				var isU = b.k === "u", isR = b.k === "r";
				var role = isU ? "你" : (isR ? "推理" : "AI");
				var roleTitle = isU ? "你发送的消息" : (isR ? "推理简报（模型思考的精简记录）" : "助手回复");
				var cls = isU ? "is-u" : (isR ? "is-r" : "is-a");
				return e("div", { key: id, className: "inj-msg " + cls },
					e("div", { className: "inj-msg-txt ci-text", role: "button", tabIndex: 0, "aria-expanded": !!open, onClick: function () { toggleExpand(id); }, onKeyDown: function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleExpand(id); } }, title: "点击" + (open ? "收起" : "展开") + "全文" },
						e("span", { className: "inj-role", title: roleTitle }, role),
						e("span", { className: "inj-msg-body" + (open ? "" : " ci-clamp") }, b.t)));
			}
			function timeline(rounds2) {
				if (!rounds2.length) return e("div", { className: "inj-empty" }, "尚无折叠记录（对话跨轮后自动生成）");
				return e("div", { className: "inj-timeline" }, rounds2.map(function (r) {
					return e("div", { key: r.n, className: "inj-round" },
						e("div", { className: "inj-round-head" },
							e("span", { className: "inj-round-badge", title: "对话轮次 " + r.n }, "ROUND " + r.n),
							e("span", { className: "inj-round-count", title: "这条记录里可展开查看的内容条数" }, r.blocks.length + " 条")),
						e("div", { className: "inj-round-items" }, r.blocks.map(function (b, i) { return msgBlock(b, i, r.n); })));
				}));
			}
			// ===== LOGcompiler「日志编译」区（并入本面板；数据来自 /status.logcompiler，写入 /api/logcompiler/config）=====
			var _lgDir = useState(""), lgDir = _lgDir[0], setLgDir = _lgDir[1];
			var _lgB = useState(false), lgBusy = _lgB[0], setLgBusy = _lgB[1];
			useEffect(function () {
				var v = (data && data.logcompiler && data.logcompiler.control && data.logcompiler.control.logsDir) || "";
				setLgDir(v);
			}, [data && data.logcompiler && data.logcompiler.control && data.logcompiler.control.logsDir]);
			var lg = (data && data.logcompiler) || null;
			// ===== 本会话压缩档（v1.11：从 composer dock 移入注入面板「当前会话」卡片）=====
			var MODE_OPTS = [["none", "关"], ["off", "工具折叠"]]; // v1.10.80：单/双压缩已移除
			function curOwn(id) {
				// v1.10.80：资格以白名单为唯一真值；sessionModes 已作废（旧 single/double/缺失档不能再造成 chip 悬空）。
				var list = data && data.control && data.control.sessions;
				var n = String(id || "").replace(/^session-/i, "");
				return (Array.isArray(list) && list.some(function (s) { return String(s).replace(/^session-/i, "") === n; })) ? "off" : "none";
			}
			var lgCtrl = (lg && lg.control) || null;
			var lgEnabled = !lgCtrl || lgCtrl.enabled !== false;
			var lgSm = (lgCtrl && lgCtrl.sessions) || null;
			function lgRec(sid) {
				if (!lgEnabled) return false;
				if (!lgSm) return true;
				var n = String(sid || "").replace(/^session-/i, "");
				for (var k in lgSm) if (String(k).replace(/^session-/i, "") === n) return lgSm[k] !== false;
				return true;
			}
			function lgPost(patch) {
				setLgBusy(true); setErr(null);
				return fetch("/api/logcompiler/config", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify(patch || {}),
				}).then(injReadApi).then(function () { return status(); }).catch(function (x) { setErr("保存日志导出设置失败：" + injErrText(x)); }).finally(function () { setLgBusy(false); });
			}
			// —— 会话 → 转录文件（右键菜单 /「导出 LOG」按钮共用；文件名规则与插件 normKey、host lgKey 一致）——
			// 【取自 RCS-0.1.0 返回包】
			function lgKeyOf(s) { return String(s || "").replace(/^session-?/i, "").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80); }
			// 是否有转录文件（决定菜单项/按钮是否置灰）
			//   单文件模式（LOGCOMPILER_OUT）：全部轮次写进同一个文件、不按 sid 命名 ⇒ host 快照自
			//   2026-09-10 起透出 `single`/`outFile`（见 index.mjs logcompilerSnapshot），据此直接放行，
			//   避免"所有会话的导出按钮恒灰、功能不可达"。
			//   其余情况按归一 sid 匹配 files[].sid（host lgKey 与插件 normKey 同规则）。
			function lgHasLog(id) {
				if (lg && lg.single === true) return true;
				var k = lgKeyOf(id), fs2 = (lg && lg.files) || [];
				for (var i = 0; i < fs2.length; i++) if (fs2[i].sid === k) return true;
				return false;
			}
			// 下载：走临时 <a href="/api/logcompiler/export?sid=…" download>（同源 GET，浏览器直接落盘）
			function lgExport(id) {
				try {
					var a = document.createElement("a");
					a.href = "/api/logcompiler/export?sid=" + encodeURIComponent(id);
					a.download = "";
					document.body.appendChild(a);
					a.click();
					if (a.parentNode) a.parentNode.removeChild(a);
				} catch (x) { setErr(String((x && x.message) || x)); }
			}
			function lgCopy(t) {
				try {
					if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(t); return; }
				} catch (x) { /* 剪贴板不可用时忽略 */ }
			}
			function logSec() {
				var files = (lg && lg.files) || [];
				var mounted = !!(lg && lg.mounted);
				var lgnames = Object.keys(wss).sort();
				var groupBlocks = lgnames.map(function (w) {
					var list = (wss[w] || []).filter(function (s) { return s && !s.archived; });
					if (!list.length) return null;
					var open = !!lgOpenWs[w] || (lgnames.length === 1);
					var recN = 0;
					list.forEach(function (s) { if (lgRec(s.id)) recN++; });
					var itemBlocks = list.map(function (s) {
						var rec = lgRec(s.id);
						return e("button", {
							key: s.id, type: "button", role: "checkbox", "aria-checked": !!rec, disabled: lgBusy,
							className: "inj-lg-item" + (rec ? " is-on" : ""),
							title: (s.title || shortId(s.id)) + " · " + s.id + (s.workspace ? " @ " + s.workspace : "") + (rec ? " · 正在记录日志" : " · 未记录日志") + "。左键切换；右键可导出或复制会话 ID。",
							onClick: function () { lgPost({ sessionId: s.id, on: !rec }); },
							onContextMenu: function (ev) {
								ev.preventDefault(); ev.stopPropagation();
								setCtxMenu({ x: ev.clientX, y: ev.clientY, sid: s.id, title: s.title || shortId(s.id), hasLog: lgHasLog(s.id) });
							},
						},
							e("span", { className: "inj-ws-check", "aria-hidden": "true" }, rec ? "✓" : ""),
							e("span", { className: "inj-lg-title" }, s.title || shortId(s.id)),
							e("code", { className: "inj-ws-short" }, shortId(s.id)));
					});
					return e("div", { key: w, className: "inj-lg-ws" },
						e("button", { type: "button", className: "inj-lg-ws-hd", "aria-expanded": !!open, onClick: function () { toggleLgGroup(w); } },
							e("span", { className: "inj-caret" }, open ? "▾" : "▸"),
							e("span", { className: "inj-ws-name" }, w || "(未分组)"),
							e("span", { className: "inj-ws-count", title: "已开启记录的会话数 / 该工作区会话总数" }, recN + "/" + list.length)),
						(open ? e("div", { className: "inj-lg-items" }, itemBlocks) : null));
				}).filter(Boolean);
				return e("section", { className: "inj-card inj-log-card" },
					e("div", { className: "inj-card-hd" },
						e("div", null,
							e("div", { className: "inj-eyebrow" }, "LOGCOMPILER"),
							e("div", { className: "inj-card-title", title: "把会话内容另存为可导出的文本转录；与自动折叠互相独立，不影响折叠结果。" }, "日志导出")),
						e("div", { className: "inj-card-hd-r" },
							e("span", { className: "inj-soft-tag", title: "日志记录组件是否已就绪" }, mounted ? "已就绪" : "未就绪"),
							e("button", { type: "button", role: "switch", "aria-checked": !!lgEnabled, "aria-label": "日志导出记录开关", title: "打开后，下面勾选的会话会把内容记录到输出目录；关闭只停止后续记录，不删除已有文件。", className: "inj-switch" + (lgEnabled ? " is-on" : ""), disabled: lgBusy, onClick: function () { if (!lgBusy) lgPost({ enabled: !lgEnabled }); } },
								e("span", { className: "inj-switch-thumb" })))),
					(!mounted ? e("div", { className: "inj-soft-warn" }, "日志记录组件尚未就绪：设置会先保存，组件就绪后再生效。") : null),
					e("p", { className: "inj-card-desc" }, lgEnabled ? "正在把勾选的会话另存为可导出的日志；与折叠开关互不影响。" : "日志记录已暂停；打开右侧开关后继续，已有日志不会被删除。"),
					e("details", { className: "inj-more inj-log-more" },
						e("summary", { title: "展开设置输出目录，并选择哪些会话需要记录日志" }, "输出目录与记录范围",
							e("span", { className: "inj-more-meta" }, files.length ? ("已有 " + files.length + " 份文件") : "尚无文件")),
						e("div", { className: "inj-log-body" },
							e("div", { className: "inj-field-lab", title: "保存日志文本文件的文件夹；留空时使用默认位置。" }, "日志输出到哪个目录"),
							e("div", { className: "inj-inline-form" },
								e("input", { className: "inj-input", placeholder: "留空 = 默认目录（状态目录下的 transcripts）", value: lgDir, "aria-label": "日志输出目录", onChange: function (ev) { setLgDir((ev && ev.target && ev.target.value) || ""); } }),
								e("button", { type: "button", className: "inj-btn", disabled: lgBusy, title: "保存上面填写的目录；留空则使用默认目录", onClick: function () { lgPost({ logsDir: lgDir.trim() || null }); } }, "保存目录"),
								e("button", { type: "button", className: "inj-btn is-ghost", disabled: lgBusy, title: "清除自定义目录，恢复默认位置", onClick: function () { setLgDir(""); lgPost({ logsDir: null }); } }, "恢复默认")),
							e("div", { className: "inj-log-dirline" }, "当前目录：", e("code", { title: "当前实际生效的日志输出目录" }, (lg && lg.logsDir) || "默认目录（状态目录下的 transcripts）")),
							e("div", { className: "inj-field-lab", title: "只有点亮的会话会写入日志；默认跟随白名单规则。" }, "记录哪些会话的日志"),
							e("div", { className: "inj-log-groups" }, groupBlocks.length ? groupBlocks : e("div", { className: "inj-empty" }, "暂无可记录的会话")))));
			}
			// A档实验开关：工具结果结构化折叠（[T]+[V]，toolfold；默认 OFF）
			var tfOn = !!(data && data.control && data.control.toolfoldStructured === true);
			function setToolfold(on) {
				if (busy) return;
				setBusy(true); setErr(null);
				return fetch("/api/context-inject/config", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ toolfoldStructured: !!on }),
				}).then(injReadApi).then(function () { return status(); }).catch(function (x) { setErr("切换工具结果整理失败：" + injErrText(x)); }).finally(function () { setBusy(false); });
			}
			// [Tgroup] v1.10.84 实验开关：超预算时整理一个严格可证明的旧轮（默认 OFF）。
			// 开关写 control.tgroup.enabled，服务端同时把 allowSessions 同步为注入白名单（去 session- 前缀）。
			var tgOn = !!(data && data.control && data.control.tgroup && data.control.tgroup.enabled === true);
			function setTgroup(on) {
				if (busy) return;
				setBusy(true); setErr(null);
				return fetch("/api/context-inject/config", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ tgroupEnabled: !!on }),
				}).then(injReadApi).then(function () { return status(); }).catch(function (x) { setErr("切换旧轮工具组整理失败：" + injErrText(x)); }).finally(function () { setBusy(false); });
			}

			var curInfo = null;
			if (cur) {
				Object.keys(wss).some(function (w) {
					var found = (wss[w] || []).filter(function (s) { return s && s.id === cur; })[0];
					if (found) { curInfo = found; return true; }
					return false;
				});
			}
			var curTitle = (curInfo && curInfo.title) || (cur ? shortId(cur) : "未选择会话");
			var curWs = (curInfo && curInfo.workspace) || "";
			var curIn = !!(cur && sel[cur]);
			var ctrl = (data && data.control) || {};
			var budgetTotal = Number(ctrl.transcriptBudgetBytes);
			if (!isFinite(budgetTotal) || budgetTotal < 0) budgetTotal = 0;
			var keepRounds = Number(ctrl.transcriptKeepRounds);
			if (!isFinite(keepRounds) || keepRounds < 0) keepRounds = 2;
			var tgCfg = ctrl.tgroup && typeof ctrl.tgroup === "object" && !Array.isArray(ctrl.tgroup) ? ctrl.tgroup : {};
			var tgDiag = injTgroupDiagnostic(data, cur || "");
			var issues = injectIssues(data, cur || "", statusErr, err);

			function headerEl() {
				var statusTone, statusText, statusTip;
				if (statusErr) { statusTone = "danger"; statusText = "状态异常"; statusTip = "无法从后台获取最新状态，下面可能显示的是上一次成功获取的数据。"; }
				else if (!data) { statusTone = "off"; statusText = "正在载入"; statusTip = "正在读取当前配置与最近折叠状态。"; }
				else if (finOn) { statusTone = "busy"; statusText = "正在折叠"; statusTip = "后台正在整理上一轮的转录；完成后会自动刷新。"; }
				else if (on) { statusTone = "on"; statusText = "运行中"; statusTip = "总开关已打开；只有名单内的会话会在每轮结束后自动折叠旧转录。"; }
				else { statusTone = "off"; statusText = "已暂停"; statusTip = "总开关已关闭；不会开始新的折叠，已有记录不受影响。"; }
				var masterTitle = on
					? "点击关闭总开关。关闭只会停止之后的新折叠，已生成的内容不会被还原。"
					: "点击打开总开关。打开后，名单内会话会在每轮结束后自动折叠；常规折叠不调用模型，旧轮工具组整理仅在超预算时按需调用。";
				return e("header", { className: "inj-hero" + (on ? " is-on" : " is-off") },
					e("div", { className: "inj-hero-main" },
						e("div", { className: "inj-logo", "aria-hidden": "true" },
							e("svg", { width: 26, height: 26, viewBox: "0 0 26 26", fill: "none" },
								e("rect", { x: 1.5, y: 1.5, width: 23, height: 23, rx: 7.5, fill: "currentColor", opacity: .13 }),
								e("path", { d: "M7 9h12M7 13h8.5M7 17h10.5", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" }))),
						e("div", { className: "inj-hero-text" },
							e("div", { className: "inj-eyebrow" }, "CONTEXTINJECTOR"),
							e("h1", null, "上下文注入"),
							e("p", { className: "inj-hero-sub" }, on
								? "把较旧的对话整理成可回取的紧凑转录，减少重复发送；完整原文仍可展开核对。名单内会话在每轮结束后自动生效，整理失败时保持原样。"
								: "自动折叠已暂停。打开总开关后，名单内会话会在每轮结束时整理较旧的转录；已有内容不会被删除。"))),
					e("div", { className: "inj-hero-actions" },
						e("span", { className: "inj-status-pill is-" + statusTone, title: statusTip }, e("span", { className: "inj-status-dot", "aria-hidden": "true" }), statusText),
						e("button", { type: "button", role: "switch", "aria-checked": !!on, "aria-label": "自动折叠总开关", disabled: busy || !data, title: masterTitle, className: "inj-master" + (on ? " is-on" : ""), onClick: function () { if (!busy && data) save({ enabled: !on, sessions: Object.keys(sel).filter(function (k) { return sel[k]; }) }); } },
							e("span", { className: "inj-master-text" }, "总开关", e("b", null, on ? "已开启" : "已关闭")),
							e("span", { className: "inj-master-track", "aria-hidden": "true" }, e("span", { className: "inj-master-thumb" })))));
			}

			function alertsEl() {
				var list = [];
				if (statusErr) list.push({ key: "status", tone: "danger", title: "无法获取最新状态", detail: statusErr + (data ? "（下面仍是上一次成功获取的数据，可能不是最新）" : ""), retry: status });
				if (err) list.push({ key: "action", tone: "danger", title: "上一次操作没有完成", detail: err, dismiss: function () { setErr(null); } });
				if (!list.length) return null;
				return e("div", { className: "inj-alerts", role: "region", "aria-label": "错误提示" }, list.map(function (a) {
					return e("div", { key: a.key, className: "inj-alert is-" + a.tone, role: "alert" },
						e("span", { className: "inj-alert-ico", "aria-hidden": "true" }, "!"),
						e("div", { className: "inj-alert-body" },
							e("div", { className: "inj-alert-title" }, a.title),
							e("div", { className: "inj-alert-detail" }, a.detail)),
						e("div", { className: "inj-alert-actions" },
							(a.retry ? e("button", { type: "button", className: "inj-btn is-small", title: "重新向后台获取当前配置与状态", onClick: a.retry }, "重试") : null),
							(a.dismiss ? e("button", { type: "button", className: "inj-btn is-small is-ghost", title: "关闭这条提示", onClick: a.dismiss }, "关闭") : null)));
				}));
			}

			function loadingCard() {
				return e("div", { className: "inj-loading" },
					e("span", { className: "inj-loading-spinner", "aria-hidden": "true" }),
					e("div", null,
						e("div", { className: "inj-loading-title" }, "正在读取当前配置和最近折叠…"),
						e("div", { className: "inj-card-desc", style: { margin: 0 } }, statusErr ? "状态接口暂时无法连接，请点击上方“重试”。" : "如果停留过久，请检查后台状态或刷新页面。")));
			}

			function sessionCard() {
				var head = e("div", { className: "inj-card-hd" },
					e("div", null,
						e("div", { className: "inj-eyebrow" }, "CURRENT SESSION"),
						e("div", { className: "inj-card-title" }, "当前会话")),
					e("span", { className: "inj-pill" + (curIn ? " is-ok" : ""), title: curIn ? "当前会话在自动折叠名单中" : "当前会话不在自动折叠名单中；可以点击下面的“加入并折叠”" },
						e("span", { className: "inj-pill-dot", "aria-hidden": "true" }), curIn ? "参与折叠" : "不折叠"));
				if (!cur) return e("section", { className: "inj-card" }, head, e("div", { className: "inj-empty" }, "未选择会话"));
				return e("section", { className: "inj-card inj-session-card" },
					head,
					e("div", { className: "inj-session-info" },
						e("div", { className: "inj-session-avatar", "aria-hidden": "true" }, (String(curTitle || "S").trim().slice(0, 1) || "S").toUpperCase()),
						e("div", { className: "inj-session-meta" },
							e("div", { className: "inj-session-name", title: curTitle + "（" + cur + "）" }, curTitle),
							e("div", { className: "inj-session-sub", title: cur }, e("code", null, shortId(cur)), curWs ? " · " + curWs : ""))),
					e("div", { className: "inj-mode-grid", role: "group", "aria-label": "当前会话是否自动折叠" },
						e("button", { type: "button", disabled: busy, "aria-pressed": !curIn, className: "inj-mode-btn" + (!curIn ? " is-active" : ""), title: "把这个会话移出自动折叠名单；已有记录不会删除。", onClick: function () { setSessionMode(cur, "none"); } },
							e("span", null, "不折叠"), e("small", null, "移出名单")),
						e("button", { type: "button", disabled: busy, "aria-pressed": curIn, className: "inj-mode-btn" + (curIn ? " is-active" : ""), title: "加入自动折叠名单。加入后，下一次跨轮折叠才会开始处理这个会话。", onClick: function () { setSessionMode(cur, "off"); } },
							e("span", null, "自动折叠"), e("small", null, curIn ? "已在名单内" : "加入名单"))),
					e("div", { className: "inj-facts" },
						e("span", { title: "折叠后允许的转录体积上限。超过这个预算时，才会启动受控改写和旧轮自动整理。" }, "转录预算 ", e("b", null, budgetTotal > 0 ? injNum(budgetTotal) + " B" : "未设置")),
						e("span", { title: "最近这么多轮对话会被保护，不会成为旧轮自动整理的对象。" }, "保护最近 ", e("b", null, keepRounds + " 轮"))));
			}

			function featuresCard() {
				var cfgInput = Number(tgCfg.maxInputUtf8Bytes);
				if (!isFinite(cfgInput) || cfgInput <= 0) cfgInput = 262144;
				var cfgSave = Number(tgCfg.minNetSavingBytes);
				if (!isFinite(cfgSave) || cfgSave < 0) cfgSave = 128;
				var tgRep = tgDiag.report || null;
				var tgCall = tgRep && tgRep.call && typeof tgRep.call === "object" ? tgRep.call : null;
				var tgPrompt = tgRep && tgRep.prompt && typeof tgRep.prompt === "object" ? tgRep.prompt : null;
				var tgSkipRows = tgDiag.skipped.map(function (s, i) {
					return e("div", { key: i, className: "inj-tg-skiprow", title: s.code ? ("记录代码：" + s.code + "。这是系统内部的排查标识，中文原因见左侧。") : undefined },
						e("span", { className: "inj-tg-skipround", title: "对话轮次" }, "R" + (s.round != null ? s.round : "?")),
						e("span", { className: "inj-tg-skiptext" }, s.label + (s.bytes != null && s.max != null ? "（需要 " + injNum(s.bytes) + " B，上限 " + injNum(s.max) + " B）" : "")));
				});
				var tgSkipEl = tgDiag.skipped.length
					? e("details", { className: "inj-more inj-tg-skips" },
						e("summary", { title: "展开查看每个旧轮被跳过的具体原因" }, "各轮没有参与整理的原因（" + tgDiag.skipped.length + "）"),
						e("div", { className: "inj-tg-skiplist" }, tgSkipRows))
					: null;
				var tgMetricsEl = tgDiag.metrics.length
					? e("div", { className: "inj-tg-metrics" }, tgDiag.metrics.map(function (m, i) { return e("span", { key: i, title: "本次整理的运行信息；tokens 是模型处理文本的计量单位，不是文件字节数。" }, m); }))
					: null;
				var tgPanel = e("div", { className: "inj-tg-panel is-" + tgDiag.tone, title: "最近一次折叠时，旧轮自动整理在本会话的结果。" + (tgDiag.code ? "记录代码：" + tgDiag.code + "（系统内部标识，用于反馈排查）。" : "") },
					e("div", { className: "inj-tg-top" },
						e("span", { className: "inj-tg-dot", "aria-hidden": "true" }),
						e("span", { className: "inj-tg-title" }, tgDiag.label)),
					e("div", { className: "inj-tg-detail" }, tgDiag.detail),
					tgMetricsEl,
					tgSkipEl);
				var tgTechLines = [];
				tgTechLines.push("记录标识：" + (tgDiag.code || "无") + "（系统内部代码，排查时使用）。");
				if (tgRep && tgRep.g) tgTechLines.push("摘要编号 " + tgRep.g + " · 轮次 " + (tgRep.round != null ? tgRep.round : "—") + " · 成员 " + (tgRep.memberCount != null ? tgRep.memberCount : "—"));
				if (tgPrompt && Number.isFinite(Number(tgPrompt.inputUtf8Bytes))) tgTechLines.push("发送给模型的输入大小 " + injNum(tgPrompt.inputUtf8Bytes) + " B · 输入哈希 " + String(tgPrompt.sha256 || "—"));
				if (tgCall && tgCall.attempted) tgTechLines.push("模型调用：" + ((tgCall.route && tgCall.route.provider) || "?") + " / " + ((tgCall.route && tgCall.route.model) || "?") + " · 尝试 " + String(tgCall.attempts != null ? tgCall.attempts : "1") + " 次 · " + (tgCall.wallMs != null ? injNum(tgCall.wallMs) + " 毫秒" : "耗时 —") + (tgCall.finish && tgCall.finish.kind ? " · 结束状态 " + String(tgCall.finish.kind) + (tgCall.finish.code ? " / " + String(tgCall.finish.code) : "") : "") + (tgCall.error ? " · 错误代码 " + String(tgCall.error) : "") + (tgCall.usage && Number.isFinite(Number(tgCall.usage.totalTokens)) ? " · tokens " + injNum(tgCall.usage.totalTokens) : ""));
				var tgTechEl = e("details", { className: "inj-tech-details" },
					e("summary", { title: "展开查看术语对照与排查信息" }, "技术细节与术语"),
					e("div", { className: "inj-tech-body" },
						tgTechLines.map(function (t, i) { return e("div", { key: i }, t); }),
						e("div", null, "旧轮工具组整理：结果记录写作 [Tgroup]（模型生成的工具组摘要），单条结构化工具记录写作 [T]。原始工具记录（raw）保持只读、不修改；skeleton / feed 是发送与校验用的骨架和输入。"),
						e("div", null, "仅当骨架与输入哈希一致、摘要通过长度与字符校验、净节省大于等于 " + injNum(cfgSave) + " B 时才会替换；否则整轮回退 baseline（保持折叠前的原样）。"),
						e("div", null, "当前自动整理名单覆盖 " + (Array.isArray(tgCfg.allowSessions) ? tgCfg.allowSessions.length : 0) + " 个会话；开启或修改参与折叠的会话时，该名单会自动同步。")));
				var tfFeature = e("div", { className: "inj-feature" + (tfOn ? " is-on" : "") },
					e("div", { className: "inj-feature-ico is-blue", "aria-hidden": "true", title: "工具结果结构化整理" },
						e("svg", { width: 15, height: 15, viewBox: "0 0 16 16", fill: "none" },
							e("rect", { x: 2, y: 2.5, width: 12, height: 3, rx: 1.2, fill: "currentColor", opacity: .9 }),
							e("rect", { x: 2, y: 6.8, width: 9, height: 2.4, rx: 1, fill: "currentColor", opacity: .58 }),
							e("rect", { x: 2, y: 10.6, width: 10.5, height: 2.4, rx: 1, fill: "currentColor", opacity: .38 }))),
					e("div", { className: "inj-feature-main" },
						e("div", { className: "inj-feature-head" },
							e("span", { className: "inj-feature-name", title: "把工具输出改写成结构化短行，并保留可展开查看的关键值；纯规则处理，不调用模型。" }, "工具结果整理"),
							e("span", { className: "inj-soft-tag", title: "由固定规则完成，不需要调用模型，因此不会产生模型费用。" }, "不调用模型")),
						e("p", { className: "inj-feature-desc" }, "把较长的工具输出改写成紧凑的结构化短行，并保留关键值；点开仍可查看全文。"),
						e("div", { className: "inj-feature-state" }, tfOn ? "已开启 · 新的工具结果会使用结构化记录" : "已关闭 · 使用简单工具记录")),
					e("button", { type: "button", role: "switch", "aria-checked": !!tfOn, "aria-label": "工具结果结构化整理", title: tfOn ? "点击关闭工具结果整理" : "点击开启工具结果整理；只影响之后新生成的工具记录", disabled: busy, className: "inj-switch" + (tfOn ? " is-on" : ""), onClick: function () { if (!busy) setToolfold(!tfOn); } },
						e("span", { className: "inj-switch-thumb", "aria-hidden": "true" })));
				var tgFeature = e("div", { className: "inj-feature" + (tgOn ? " is-on" : "") },
					e("div", { className: "inj-feature-ico is-violet", "aria-hidden": "true", title: "旧轮工具组整理（Tgroup）" },
						e("svg", { width: 15, height: 15, viewBox: "0 0 16 16", fill: "none" },
							e("rect", { x: 2, y: 2, width: 9.5, height: 9.5, rx: 2.4, fill: "currentColor", opacity: .34 }),
							e("rect", { x: 5, y: 5, width: 9, height: 9, rx: 2.4, fill: "currentColor", opacity: .9 }),
							e("path", { d: "M7.4 9.5h4.2M7.4 11.4h2.6", stroke: "var(--ci-card)", strokeWidth: 1.2, strokeLinecap: "round" }))),
					e("div", { className: "inj-feature-main" },
						e("div", { className: "inj-feature-head" },
							e("span", { className: "inj-feature-name", title: "把较早一轮里的多条工具记录合并成一条模型摘要。旧轮 = 已结束且不在最近保护轮次里的对话轮次；工具组 = 同一轮里的工具调用与输出。" }, "旧轮工具组整理"),
							e("span", { className: "inj-soft-tag", title: "常规折叠仍在预算内时不会触发；启用后只影响之后的新折叠。" }, "超预算才触发")),
						e("p", { className: "inj-feature-desc" }, "常规折叠后仍超出预算时，把较早一轮的工具记录合并成一条模型摘要。每轮折叠最多尝试一次；校验不通过或节省不足就整轮保持原样。"),
						e("div", { className: "inj-feature-state" }, tgOn ? "已开启 · 每轮折叠最多一次模型调用" : "已关闭 · 不会调用模型")),
					e("button", { type: "button", role: "switch", "aria-checked": !!tgOn, "aria-label": "旧轮工具组整理", title: tgOn ? "点击关闭旧轮工具组整理" : "点击开启旧轮工具组整理；只影响之后的新折叠", disabled: busy, className: "inj-switch" + (tgOn ? " is-on" : ""), onClick: function () { if (!busy) setTgroup(!tgOn); } },
						e("span", { className: "inj-switch-thumb", "aria-hidden": "true" })));
				var helpList = e("ul", { className: "inj-help-list" },
					e("li", null, "“旧轮”指已经结束、且不在最近保护轮数里的对话轮次；“工具组”指同一轮里的工具调用和输出。"),
					e("li", null, "只有当常规折叠后仍超出预算时才触发。每轮折叠最多发起一次会话模型请求，不重试、不切换模型；模型不会看到工具定义，也不会执行操作。"),
					e("li", null, "如果这一轮内容超过输入上限（当前 " + injNum(cfgInput) + " B），或节省不足 " + injNum(cfgSave) + " B，或模型返回内容未通过校验、超时，整轮会保持原样，不会改写一半。"),
					e("li", null, "原始记录不会丢：依然保存在本机，可用展开工具的单个序号、多序号或工具组编号分页取回。模型生成的摘要只是辅助整理结果，可能不精确，精确内容以原文为准。"),
					e("li", null, "缺少可核对原始记录的旧轮、包含无法追溯来源工具行的轮次，以及子代理会话会被跳过；目前只在主会话中可能生效。"));
				var helpEl = e("details", { className: "inj-more" },
					e("summary", { title: "展开查看旧轮自动整理的工作方式与限制" }, "什么时候会工作？有哪些限制？"),
					helpList,
					tgTechEl);
				return e("section", { className: "inj-card inj-features-card" },
					e("div", { className: "inj-card-hd" },
						e("div", null,
							e("div", { className: "inj-eyebrow" }, "ENHANCEMENTS"),
							e("div", { className: "inj-card-title", title: "可选的两层整理方式；只影响之后的新折叠，不重写已经保存的记录。" }, "折叠增强")),
						e("span", { className: "inj-soft-tag", title: "可选增强；更改只影响之后的新折叠，不会改动已经存在的记录。" }, "可选增强")),
					e("p", { className: "inj-card-desc" }, "开关保存后立即生效，不需要重启；只影响参与折叠的会话之后产生的新记录。"),
					tfFeature,
					e("div", { className: "inj-feature-divider" }),
					tgFeature,
					tgPanel,
					helpEl);
			}
			function diagCard() {
				var hasDanger = issues.some(function (it) { return it.tone === "danger"; });
				var count = issues.length;
				return e("section", { className: "inj-card inj-diag-card" },
					e("div", { className: "inj-card-hd" },
						e("div", null,
							e("div", { className: "inj-eyebrow" }, "DIAGNOSTICS"),
							e("div", { className: "inj-card-title", title: "这里集中显示界面操作失败、状态刷新失败，以及后台折叠保存下来的异常与自动整理未采纳的原因。" }, "运行诊断")),
						e("span", { className: "inj-pill " + (count ? (hasDanger ? "is-danger" : "is-warn") : "is-ok"), title: count ? "需要留意的提示数量；正常跳过不会影响已有内容。" : "最近没有需要处理的异常。" },
							e("span", { className: "inj-pill-dot", "aria-hidden": "true" }), count ? count + " 条提示" : "一切正常")),
					(count
						? e("div", { className: "inj-issues" }, issues.map(function (it, i) {
							return e("div", { key: it.key || i, className: "inj-issue is-" + it.tone, title: (it.old ? "发生时间早于最近一次成功折叠，可能已经恢复。" : "") + (it.code ? (it.old ? " " : "") + "记录代码：" + it.code + "（系统内部标识，用于排查）。" : "") || undefined },
								e("span", { className: "inj-issue-dot", "aria-hidden": "true" }),
								e("div", { className: "inj-issue-body" },
									e("div", { className: "inj-issue-top" },
										e("span", { className: "inj-issue-title" }, it.title),
										(it.old ? e("span", { className: "inj-soft-tag", title: "早于最近一次成功折叠，可能已经自动恢复" }, "较早") : null),
										(it.time ? e("span", { className: "inj-issue-time" }, it.time) : null)),
									e("div", { className: "inj-issue-detail" }, it.detail),
									((it.source || it.code) ? e("div", { className: "inj-issue-meta", title: (it.sourceRaw ? "来源标识：" + it.sourceRaw : "") + (it.code ? ((it.sourceRaw ? " · " : "") + "记录代码：" + it.code) : "") || undefined },
										(it.source ? e("span", { title: "问题的来源" }, it.source) : null)) : null)));
						}))
						: e("div", { className: "inj-ok-row" },
							e("span", { className: "inj-ok-ico", "aria-hidden": "true" }, "✓"),
							e("span", null, "最近折叠、后台任务和旧轮自动整理都没有报错。"))),
					e("div", { className: "inj-diag-foot" },
						e("span", { title: "最近一次成功折叠的记录时间与插件版本" }, "最近折叠 " + (lfWhen || "—") + (lfVer ? " · " + lfVer : "")),
						e("span", { title: statusErr ? "状态接口刷新失败，请查看上方提示并重试" : "状态每 0.5 秒自动刷新一次" }, statusErr ? "状态同步异常" : "状态自动刷新中")));
			}

			function wlCard() {
				var allNames = Object.keys(wss).sort();
				var q = String(wsQuery || "").trim().toLowerCase();
				var totalPicked = 0, totalAll = 0;
				allNames.forEach(function (w) {
					(wss[w] || []).forEach(function (s) {
						if (s && !s.archived) { totalAll += 1; if (sel[s.id]) totalPicked += 1; }
					});
				});
				function matches(s) {
					return (String(s.title || "") + " " + s.id + " " + String(s.workspace || "")).toLowerCase().indexOf(q) >= 0;
				}
				var shownNames = allNames.filter(function (w) {
					if (!q) return true;
					if (String(w || "").toLowerCase().indexOf(q) >= 0) return true;
					return (wss[w] || []).some(function (s) { return s && !s.archived && matches(s); });
				});
				var blocks = [];
				shownNames.forEach(function (w) {
					var all = (wss[w] || []).filter(function (s) { return s && !s.archived; });
					if (!all.length) return;
					var wMatch = String(w || "").toLowerCase().indexOf(q) >= 0;
					var list = !q || wMatch ? all : all.filter(matches);
					if (!list.length) return;
					var picked = all.filter(function (s) { return !!sel[s.id]; }).length;
					var open = !!openWs[w] || (!!q && list.length > 0);
					blocks.push(e("div", { key: w, className: "inj-ws" + (open ? " is-open" : "") },
						e("button", { type: "button", className: "inj-ws-hd", "aria-expanded": !!open, title: open ? "点击收起该工作区的会话" : "点击展开该工作区的会话", onClick: function () { toggleGroup(w); } },
							e("span", { className: "inj-ws-caret", "aria-hidden": "true" }, "▸"),
							e("span", { className: "inj-ws-name" }, w || "(未分组)"),
							e("span", { className: "inj-ws-count", title: "该工作区已加入名单的会话数 / 可加入的会话总数" }, e("b", null, picked), "/" + all.length)),
						(open ? e("div", { className: "inj-ws-body" }, list.map(function (s) { return chip(s); })) : null)));
				});
				return e("section", { className: "inj-card inj-wl-card" },
					e("div", { className: "inj-card-hd" },
						e("div", null,
							e("div", { className: "inj-eyebrow" }, "WHITELIST"),
							e("div", { className: "inj-card-title", title: "白名单：允许自动折叠的会话名单。只有名单中的会话才会自动折叠；归档的会话不会列出。" }, "参与折叠的会话")),
						e("span", { className: "inj-pill is-info", title: "已加入名单的会话数 / 可加入的会话总数" }, totalPicked + " / " + totalAll)),
					e("p", { className: "inj-card-desc" }, "只有名单里的会话会自动折叠。左键切换；右键可导出日志或复制会话 ID。"),
					e("div", { className: "inj-search" },
						e("svg", { className: "inj-search-ico", viewBox: "0 0 16 16", fill: "none", "aria-hidden": "true" },
							e("circle", { cx: 7, cy: 7, r: 4.5, stroke: "currentColor", strokeWidth: 1.5 }),
							e("path", { d: "M10.5 10.5 14 14", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" })),
						e("input", { className: "inj-search-input", type: "search", placeholder: "搜索工作区或会话…", value: wsQuery, "aria-label": "筛选工作区或会话", title: "输入名称、工作区或会话 ID 片段来筛选", onChange: function (ev) { setWsQuery((ev && ev.target && ev.target.value) || ""); } }),
						(wsQuery ? e("button", { type: "button", className: "inj-search-clear", "aria-label": "清空搜索", title: "清空搜索内容", onClick: function () { setWsQuery(""); } }, "×") : null)),
					(blocks.length
						? e("div", { className: "inj-ws-list" }, blocks)
						: e("div", { className: "inj-empty" }, q ? "没有匹配的会话或工作区。" : "暂无可选会话。")),
					e("div", { className: "inj-wl-foot" }, "名单变化会立即保存；把会话移出名单不会删除已有转录，也不会撤销已经生成的摘要。"));
			}

			function foldCard() {
				var lfIn = Number(lf && (lf.incrementalRawBytes != null ? lf.incrementalRawBytes : lf.shadowedBytes));
				var lfOut = Number(lf && (lf.appendedBytes != null ? lf.appendedBytes : lf.transcriptBytes));
				var lfRatio = Number(lf && (lf.foldRatio != null ? lf.foldRatio : lf.shrink));
				var lfCum = Number(lf && lf.cumRatio);
				var lfSaved = Number(lf && lf.transcriptBudget && lf.transcriptBudget.savedBytes);
				if (!isFinite(lfSaved)) lfSaved = Number(lf && lf.budgetSavedBytes);
				var fStarted = Number(fin && fin.startedAt);
				var fSec = isFinite(fStarted) ? Math.max(0, Math.round((Date.now() - fStarted) / 1000)) : null;
				return e("section", { className: "inj-card inj-fold-card" },
					e("div", { className: "inj-card-hd" },
						e("div", null,
							e("div", { className: "inj-eyebrow" }, "LATEST FOLD"),
							e("div", { className: "inj-card-title", title: "当前会话最近一次成功保存的折叠结果。新的折叠完成后会自动更新。" }, "最近一次折叠")),
						e("div", { className: "inj-card-hd-r" },
							(lfWhen ? e("span", { className: "inj-soft-tag", title: "记录时间与插件版本" }, lfWhen + (lfVer ? " · " + lfVer : "")) : null),
							(lfStale ? e("span", { className: "inj-pill is-warn", title: "距离上次成功折叠已超过 6 小时，之后可能还没有新的折叠" }, "较早") : null),
							e("button", { type: "button", className: "inj-btn is-small is-ghost", title: "立即重新读取当前状态", onClick: function () { status(); }, disabled: busy }, "刷新"))),
					(finOn ? e("div", { className: "inj-inflight", title: "后台折叠正在运行；下一轮发送前会优先等待它完成。" },
						e("span", { className: "inj-pulse-dot", "aria-hidden": "true" }),
						e("span", { className: "inj-inflight-title" }, "正在整理上一轮的转录…"),
						e("span", { className: "inj-inflight-sub" }, trigLabel(fin && fin.trigger) + (fSec != null ? " · 已用 " + fSec + " 秒" : ""))) : null),
					((!finOn && finDoneAt && (Date.now() - finDoneAt) < FIN_DONE_MS) ? e("div", { className: "inj-done" }, "✓ 刚刚完成一次折叠") : null),
					(!lf
						? e("div", { className: "inj-empty" }, finOn ? "正在后台处理这一轮，完成后这里会自动出现结果。" : "尚无折叠记录（把当前会话加入自动折叠名单，跨轮对话后出现）")
						: [
							(data.lastFoldPerSession === false ? e("div", { key: "gf", className: "inj-soft-warn" }, "这里显示的是全机最近一次折叠记录；当前会话尚无自己的折叠记录，可能不是最新结果。") : null),
							e("div", { key: "kpis", className: "inj-kpis" },
								e("div", { className: "inj-kpi", title: "这一折对应第几轮对话，以及触发时的步骤编号。" },
									e("span", { className: "inj-kpi-lab" }, "对话轮次"),
									e("b", { className: "inj-kpi-val" }, lf.round != null ? String(lf.round) : "—"),
									e("span", { className: "inj-kpi-sub" }, lf.step != null ? "步骤 " + lf.step : "步骤 —")),
								e("div", { className: "inj-kpi", title: "这一折纳入整理的原始内容 → 写回的精简转录；百分比是转录相对输入的大小。" },
									e("span", { className: "inj-kpi-lab" }, "本折输入"),
									e("b", { className: "inj-kpi-val" }, (Number.isFinite(lfIn) ? injNum(lfIn) : "—"), e("i", null, " B")),
									e("span", { className: "inj-kpi-sub" }, "→ 转录 " + (Number.isFinite(lfOut) ? injNum(lfOut) : "—") + " B" + (Number.isFinite(lfRatio) ? " · 占 " + Math.round(lfRatio * 100) + "%" : ""))),
								e("div", { className: "inj-kpi", title: "从第一轮累计至今：转录体积相对原始输入的占比。数值越小，累计保留的冗余越少。" },
									e("span", { className: "inj-kpi-lab" }, "累计转录占比"),
									e("b", { className: "inj-kpi-val" }, Number.isFinite(lfCum) ? Math.round(lfCum * 100) + "%" : "—"),
									e("span", { className: "inj-kpi-sub" }, "累计转录 ÷ 原始输入")),
								e("div", { className: "inj-kpi", title: "最近一次折叠相对整理前减少的转录体积；包含规则折叠与旧轮摘要带来的节省。" },
									e("span", { className: "inj-kpi-lab" }, "本折净省"),
									e("b", { className: "inj-kpi-val" }, Number.isFinite(lfSaved) ? injNum(lfSaved) : "—", e("i", null, Number.isFinite(lfSaved) ? " B" : "")),
									e("span", { className: "inj-kpi-sub" }, "相对折叠前"))),
							e("div", { key: "meta", className: "inj-fold-meta" },
								e("span", { title: "这次折叠是由哪种时机触发的" }, "触发 ", e("b", null, trigLabel(lf.trigger))),
								e("span", { title: "当前只做不需要模型的工具转录折叠" }, "方式 ", e("b", null, lf.mode === "off" ? "工具转录折叠" : (lf.mode || "工具转录折叠")))),
							e("details", { key: "tech", className: "inj-tech-details" },
								e("summary", { title: "展开查看排查用的记录字段" }, "技术细节"),
								e("div", { className: "inj-tech-body" },
									e("div", null, "记录时间 " + (lfWhen || "—") + (lfVer ? " · 版本 " + lfVer : "") + " · 内容指纹 " + String(lf.transcriptHash || "—") + " · 一致性 " + (lf.monotonic === true ? "通过" : String(lf.monotonic || "未记录")) + " · 触发代码 " + String(lf.trigger || "—") + " · 模式 " + String(lf.mode || "—") + " · 步骤 " + String(lf.step != null ? lf.step : "—")))),
							(lf.afterNodes && lf.afterNodes.length ? (function () {
								var fs = frameSummary(lf.afterNodes);
								var summary = "折叠后的请求内容：共 " + fs.n + " 个部分 / " + fmtB(fs.total) + "（展开查看明细）";
								return e("details", { key: "n", className: "ci-sub ci-frames" },
									e("summary", { title: "展开查看折叠后真正发给模型的消息节点构成（按角色与来源分组，估算字节）。" }, summary),
									e("div", { className: "inj-frame-body ci-frame-body" },
										e("div", { className: "inj-frame-hint" }, "按消息角色与来源分组（技术明细）："),
										e("div", { className: "inj-frame-grid" }, fs.groups.map(function (g) { return e("div", { key: "g:" + g.k, className: "inj-frame-row" }, e("span", null, g.k), e("b", null, g.n + " × " + fmtB(g.b))); })),
										e("div", { className: "inj-frame-list ci-frame-list" }, fs.text)));
							})() : null),
							e("div", { key: "tlh", className: "inj-tl-head" },
								e("div", { className: "inj-section-label" }, "折叠后转录", e("span", { className: "inj-soft-tag", title: "这份转录里可展开查看的对话轮次数" }, rounds.length + " 轮")),
								(rounds.length > 3 ? e("button", { type: "button", className: "inj-btn is-small is-ghost", title: allRounds ? "只显示最近三轮，避免占用过多空间" : "显示全部轮次，可逐条展开查看", onClick: function () { setAllRounds(!allRounds); } }, allRounds ? "只看最近 3 轮" : "显示全部 " + rounds.length + " 轮") : null)),
							e("div", { key: "tl" }, timeline(shown))
						].filter(Boolean)));
			}

			function ivrCard() {
				var ivr = data && data.ivr;
				var rs = ivr && Array.isArray(ivr.rounds) ? ivr.rounds : [];
				return e("section", { className: "inj-card inj-ivr-card" },
					e("div", { className: "inj-card-hd" },
						e("div", null,
							e("div", { className: "inj-eyebrow" }, "COMPRESSION"),
							e("div", { className: "inj-card-title", title: "压缩收益 = 送进折叠流程的内容体积 ÷ 折叠后写回的转录体积。比值越高，说明压掉的冗余越多。" }, "压缩收益")),
						(rs.length ? e("span", { className: "inj-soft-tag", title: "累计输入体积 ÷ 累计输出体积" }, "累计比值 " + (ivr.cumRatio != null ? ivr.cumRatio : "—")) : null)),
					(rs.length ? [
						e("div", { key: "k", className: "inj-ivr-kpis" },
							e("div", { className: "inj-ivr-kpi", title: "历次折叠送进流程的内容总体积（字节）" }, e("span", null, "累计输入"), e("b", null, injNum(ivr.cumIn) + " B")),
							e("div", { className: "inj-ivr-kpi", title: "历次折叠写回的转录总体积（字节）" }, e("span", null, "累计输出"), e("b", null, injNum(ivr.cumOut) + " B")),
							e("div", { className: "inj-ivr-kpi", title: "累计输入 ÷ 累计输出；大于 1 表示经过整理后体积变小" }, e("span", null, "累计比值"), e("b", null, String(ivr.cumRatio != null ? ivr.cumRatio : "—"))),
							e("div", { className: "inj-ivr-kpi", title: "已记录的折叠轮次数" }, e("span", null, "记录轮数"), e("b", null, String(rs.length)))),
						e("div", { key: "c", className: "inj-chart-wrap" }, e(IvrChart, { rounds: rs })),
						e("details", { key: "d", className: "inj-more" },
							e("summary", { title: "展开查看每一轮的输入、输出与比值" }, "逐轮明细（" + rs.length + " 轮）"),
							e("div", { className: "inj-ivr-list" }, rs.map(function (r, i) {
								return e("div", { key: i, className: "inj-ivr-row" },
									e("span", { className: "inj-ivr-rn" }, "第 " + (i + 1) + " 轮"),
									e("span", null, "输入 ", e("b", null, injNum(r.inBytes) + " B")),
									e("span", null, "输出 ", e("b", null, injNum(r.outBytes) + " B")),
									e("span", { className: "inj-ivr-ratio" }, "比值 ", e("b", null, String(r.ratio))));
							})))
					] : e("div", { key: "e", className: "inj-empty" }, "还没有压缩收益记录。完成第一次折叠后，这里会显示每轮输入与输出的对比。")),
					e("p", { className: "inj-footnote-text" }, "比值 = 输入 ÷ 输出，数值越高表示整理掉的冗余越多。图中蓝线是每一轮，绿线是累计，虚线标出比值 1 的位置。"));
			}

			function ctxMenuEl() {
				if (!ctxMenu) return null;
				var winW = (typeof window !== "undefined" && window.innerWidth) || 1200;
				var winH = (typeof window !== "undefined" && window.innerHeight) || 800;
				return e("div", {
					className: "ci-ctx inj-ctx",
					style: { left: Math.max(6, Math.min(ctxMenu.x, winW - 200)), top: Math.max(6, Math.min(ctxMenu.y, winH - 110)) },
					onClick: function (ev) { ev.stopPropagation(); },
					onContextMenu: function (ev) { ev.preventDefault(); ev.stopPropagation(); },
				},
					e("div", { className: "ci-ctx-hd", title: ctxMenu.sid }, ctxMenu.title),
					e("button", { type: "button", disabled: !ctxMenu.hasLog, title: ctxMenu.hasLog ? "下载这个会话的日志文件" : "这个会话还没有日志文件", onClick: function () { lgExport(ctxMenu.sid); setCtxMenu(null); } }, "导出日志"),
					(!ctxMenu.hasLog ? e("div", { className: "ci-ctx-hd", style: { borderBottom: 0, marginBottom: 0, paddingTop: 0 } }, "这个会话还没有日志文件") : null),
					e("button", { type: "button", title: "复制完整会话 ID", onClick: function () { lgCopy(ctxMenu.sid); setCtxMenu(null); } }, "复制会话 ID"));
			}

			return e(ErrorBoundary, null,
				e("div", { className: "ci-root inj-root" },
					headerEl(),
					alertsEl(),
					(!data
						? loadingCard()
						: e("div", { className: "inj-layout" },
							e("div", { className: "inj-main" },
								e(ContextVizSection, { key: "cv", viz: data.contextViz, budgetBytes: data.control && data.control.transcriptBudgetBytes }),
								foldCard(),
								ivrCard()),
							e("div", { className: "inj-rail" },
								sessionCard(),
								diagCard(),
								featuresCard(),
								wlCard(),
								logSec()))),
					ctxMenuEl()));
		}
		// ===== 【会话页·在飞折叠】「压缩中」小标的参数形态兼容层（v2.4）=====
		// 背景（用户反复报「会话页从来没有『压缩中』小标」）：小标只由 /status.foldInflight 驱动，
		//   所以"渲染不出来"只可能是 ①插槽根本没渲染到我们 ②拿不到会话 id ③颜色看不见 ④窗口太短没逮到。
		//   ②的成因是**插槽参数形态**——本文件原先只吃 `props.sessionId` 一种形态：
		//     · owner props：`conversation.input.left` 传的是 **zone 对象** `{session, input}`
		//       （dsh-client-ui-conversation/lib/client.js:7191-7194 构造、:7241 `renderSlot("conversation.input.left", zone)`；
		//        契约文档 dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts:270-274 `owner: InputZone`，
		//        同文件 :395-397 `interface InputZone { session: ConversationSnapshot; input: InputState }`）；
		//     · standard kit：渲染器给每个 entry 铺 `sessionId`（dsh-client-ui-renderer/lib/client.js:535-567，
		//        其中 :563 `standard["sessionId"] = info.sessionId`）；
		//     · entry 自己的 inject：以 `(sessionId, actions)` 调用（同文件 :334-341 `runInject`），
		//        本文件的 inject 正是据此写（另见 DSH 自带 entry 的写法
		//        dsh-client-ui-conversation/lib/client.js:10006 `inject: (sessionId) => ({...})`）。
		//   ⇒ 结论：正常路径下 `props.sessionId` **就是**裸会话 id；但三者任一被 DSH 改口径都会**静默**打死小标
		//     （渲染函数返回 null，控制台一句都不说）。这里把 5 种可能形态全部吃下 + 挂载一行、**每次状态跃迁
		//     各一行**诊断日志（`[ci-foldchip]`；跃迁行带 `Δ=`），再也不可能出现"看不到又查不出"的局面。
		// 形态清单：裸字符串 / {sessionId} / {session:{id}} / {session:"sid"} / {id}
		function ciSidFrom(v) {
			if (typeof v === "string") return v.trim() || null;
			if (typeof v === "number" && Number.isFinite(v)) return String(v);
			if (!v || typeof v !== "object") return null;
			if (typeof v.sessionId === "string" && v.sessionId.trim()) return v.sessionId.trim();
			var s = v.session;
			if (typeof s === "string" && s.trim()) return s.trim();
			if (s && typeof s === "object") {
				if (typeof s.sessionId === "string" && s.sessionId.trim()) return s.sessionId.trim();
				if (typeof s.id === "string" && s.id.trim()) return s.id.trim();
			}
			if (typeof v.id === "string" && v.id.trim()) return v.id.trim();
			return null;
		}
		// props（对象或裸字符串）→ { sid, via }；via 只用于诊断日志，取最具体的来源名
		function ciChipSid(props) {
			if (typeof props === "string") { var b = props.trim(); return { sid: b || null, via: b ? "bare-string" : "none" }; }
			var p = props || {};
			if (typeof p.sessionId === "string" && p.sessionId.trim()) return { sid: p.sessionId.trim(), via: "props.sessionId" };
			var s = p.session;
			if (typeof s === "string" && s.trim()) return { sid: s.trim(), via: "props.session" };
			if (s && typeof s === "object") {
				if (typeof s.sessionId === "string" && s.sessionId.trim()) return { sid: s.sessionId.trim(), via: "props.session.sessionId" };
				if (typeof s.id === "string" && s.id.trim()) return { sid: s.id.trim(), via: "props.session.id" };
			}
			if (typeof p.id === "string" && p.id.trim()) return { sid: p.id.trim(), via: "props.id" };
			return { sid: null, via: "none" };
		}
		// 形态摘要（日志与 title 共用）：只报"在不在 + 什么类型 + 多长"，绝不打值本身（会话 id 不进 UI 文案）
		function ciShapeBrief(props) {
			if (typeof props === "string") return "arg=string[" + props.length + "]";
			var p = props || {};
			return ["sessionId", "session", "id", "input"].map(function (k) {
				if (!(k in p)) return k + "=absent";
				var v = p[k];
				return k + "=" + (v === null ? "null" : typeof v === "string" ? "string[" + v.length + "]" : Array.isArray(v) ? "array" : typeof v);
			}).join(" ");
		}
		function ciPropsKeys(props) {
			try { return typeof props === "string" ? "(bare-string)" : Object.keys(props || {}).join(","); }
			catch (x) { return "(unreadable)"; }
		}
		// 【诊断】挂载打一行 + **每次状态跃迁各打一行**（旧实现只在挂载打一行，压缩期在控制台没有任何证据行）。
		//   为什么改（用户实测 2026-09-10）：旧口径下控制台永远只有 `foldInflight=no`（挂载那一刻本来就没在折），
		//     真实压缩的瞬间没有日志 ⇒ 无法一次性判定是"标记根本没写"还是"写了但采样窗口没对上"。
		//   现口径：**状态指纹**不变就不打（0.5s 连续采样 ⇒ 同一状态绝不刷屏），指纹变化时打一行，跃迁行带 `Δ=`。
		//     指纹 = 形状 + keys + sid + via + foldInflight(含 trigger) + globalInflight 计数 + force + 采样错误；
		//     ⚠ `age`（秒数）**不进指纹** —— 它每秒都在变，进了就会按秒刷屏（违背"不许按拍刷屏"）。
		//   排障口径（devtools 控制台筛 `[ci-foldchip]`）：
		//     · 一行都没有 ⇒ 插槽没渲染到我们（落点/注册问题，与 sessionId 无关）；
		//     · sid=(none) ⇒ 形态没解析出来（把这行原样贴回来即可）；
		//     · 压缩期间出现 `Δ= … foldInflight=YES trigger=pre-step age=Ns` ⇒ 标记在写、采样也逮到了（渲染另查）；
		//     · 压缩期间一条 Δ 都没有 ⇒ 要么标记没写，要么该次折叠短于一拍（CI_STATUS_MS=500ms）；两者用
		//       `<DSH_HOME>/state-compiler/.ctxinjector/fold-inflight/<sid>.json`（=写没写）与 last-fold.json 的
		//       trigger 字段（=折没折）可一次判定。
		//   纯函数（故可回归测试，见 fold-boundary.test.mjs）：返回 { key, line } = 需要打这一行；返回 null = 与上一次同状态、不打。
		function ciFoldChipLogLine(prevKey, props, r, data, errText, forced) {
			try {
				var keys = ciPropsKeys(props);
				var shape = ciShapeBrief(props);
				var f = (data && data.foldInflight) || null;
				var all = (data && data.foldInflightAll) || null;
				var age = (f && Number.isFinite(Number(f.startedAt))) ? Math.max(0, Math.round((Date.now() - Number(f.startedAt)) / 1000)) : null;
				var fiKey = errText ? ("sample-error:" + errText) : f ? ("YES trigger=" + String(f.trigger)) : "no"; // 指纹用（不含 age）
				var fiLine = fiKey + (age != null ? " age=" + age + "s" : ""); // 日志用（含 age，与旧格式逐字一致）
				var g = all ? String(all.length) : "n/a";
				var key = shape + " | keys=[" + keys + "] | sid=" + (r.sid || "(none)") + " via=" + r.via
					+ " | foldInflight=" + fiKey + " | globalInflight=" + g + " | force=" + (forced ? "1" : "0");
				if (key === prevKey) return null; // 同状态连续采样：一行都不新增（防按拍刷屏）
				return {
					key: key,
					// 单行；字段与旧版一致（sid/via/foldInflight/trigger/age/globalInflight/force），跃迁行只多一个 `Δ=`
					line: "[ci-foldchip] " + (prevKey == null ? "mount" : "Δ=") + " " + shape + " | keys=[" + keys + "] | sid=" + (r.sid || "(none)") + " via=" + r.via
						+ " | foldInflight=" + fiLine + " | globalInflight=" + g + " | force=" + (forced ? "1" : "0"),
				};
			} catch (x) { return null; /* 诊断日志绝不允许影响渲染 */ }
		}
		// 【调试强制位】localStorage.setItem('ciFoldChipForce','1') + 刷新页面 ⇒ 不管有没有在飞折叠都渲染小标
		//   （样式与真身完全一致，只是 title 标注"强制显示（调试）"、DOM 上带 `data-ci-foldchip="force"`；
		//     若强制位开着而 sid 也没解析出来，title 里会一并写明，便于一次判定"落点/颜色/形态"。）
		//   关闭：localStorage.removeItem('ciFoldChipForce') + 刷新页面（无需重启服务）。
		//   为什么需要：真身只在后台折叠在飞的那几秒出现，用户很难逮住 ⇒ 用它把"看不见"这件事
		//   确定性地拆成"落点对不对"与"窗口够不够长"两个独立问题。
		var CI_FORCE_KEY = "ciFoldChipForce";
		function ciFoldForceOn() {
			try { return typeof localStorage !== "undefined" && localStorage.getItem(CI_FORCE_KEY) === "1"; }
			catch (x) { return false; } // 隐私模式/存储被禁 → 当没开（绝不影响渲染）
		}
		// 【会话页·在飞折叠】「压缩中」小标：会话页上直接可见（不再只藏在「注入」面板里）。
		//   数据源：与面板同一份共享 /status 快照（foldInflight per-sid）⇒ 无在飞时**不渲染任何节点**（return null）。
		//   落点 conversation.input.left（composer 操作行左侧工具簇 = 输入卡片左下角）：该处是 flex 行内位置，
		//   与同排档位选择器同字号 13px/20px，不改变行高 ⇒ 不挤动/不盖住 DSH 自己的「Deep diving...」状态行。
		//   秒数不另起定时器：共享采样器每 0.5s 重渲染即自动走秒（与面板 inflightLine 同一口径）。
		function FoldChip(props) {
			var r = ciChipSid(props);
			var sid = r.sid;
			var forced = ciFoldForceOn();
			var _s = useState(null), st = _s[0], setSt = _s[1];
			var logKeyRef = useRef(null); // 上一次已打日志的**状态指纹**（null = 还没打过 ⇒ 下一次是挂载行）
			// 【诊断】挂载一行 + 状态跃迁各一行；同状态连续采样不重复打。纯观测：只 console.log，不写文件、
			//   不起定时器（沿用模块级共享 500ms 采样器的回调），也不碰任何 state ⇒ 绝不影响小标渲染条件/样式。
			function logFoldChip(data, errText) {
				var lg = ciFoldChipLogLine(logKeyRef.current, props, r, data, errText, forced);
				if (!lg) return;                                  // 同状态：不打（防按拍刷屏）
				logKeyRef.current = lg.key;
				try { console.log(lg.line); } catch (x) { /* 打日志失败也绝不影响渲染 */ }
			}
			// 有 sid → 订阅该 sid；**没有 sid** → 订阅全局键 ""（见下面的兜底推断，绝不再静默 null）。
			var key = sid || "";
			useEffect(function () {
				setSt(null); // 键变化（换会话）先清空，别把上一个会话的"在飞"带过来
				return ciStatus.subscribe(key, function (snap) {
					// 采样失败 → 当作"无在飞"（宁可不报，也不误报一个永远转的小标）
					if (snap && snap.err) {
						setSt(null);
						logFoldChip(null, String((snap.err && snap.err.message) || snap.err));
						return;
					}
					var data = (snap && snap.data) || null;
					setSt(data);
					logFoldChip(data, null);
				});
			}, [key]);
			var f = (st && st.foldInflight) || null;
			// 【无 sid 兜底】本插槽按理一定拿得到会话 id（见上面形态层）。真拿不到时**不静默放弃**：
			//   用 host 在"不带 ?sessionId=" 时额外上报的 `foldInflightAll`（逐会话在飞标记列表）。
			//   限制（明确写下）：全局快照不知道当前看的是哪个会话 ⇒ 只有**全机恰好 1 个会话在飞**时才敢推断；
			//   多会话同时折叠时一律不显示（避免把别人的折叠显示成本会话的）；显示时 title 会写明"会话未知"。
			var all = (st && st.foldInflightAll) || null;
			var infer = (!sid && all && all.length === 1) ? all[0] : null;
			// v1.10.39：宿主折叠行已由 CSS 隐藏；这里自绘一行紧凑状态。
			//   · 折叠完成 ⇒ 「本折 98% · 累计 62%」（百分比 <100% 才是省）
			//   · 折叠在飞 ⇒ 琥珀脉冲 +「压缩中」（原样保留）
			//   · 记忆编译在飞 ⇒ 琥珀脉冲 +「记忆编译中」；成功 30s 内 ⇒「记忆 +N」
			//   · 宿主原生 compaction 在飞 ⇒「原生压缩中」（补回被隐藏的宿主信号）
			var lf = (st && st.lastFold) || null;
			var mi = (st && st.memoryInflight) || null;
			var ml = (st && st.memoryLast) || null;
			var ni = (st && st.nativeCompaction) || null;
			var co = (st && st.consolidate) || null;
			var coi = (co && co.inflight) || null;
			var col = (co && co.last) || null;
			var pctOf = function (v) {
				var n = Number(v);
				return Number.isFinite(n) ? Math.round(n * 100) : null;
			};
			var foldPct = pctOf(lf && (lf.foldRatio != null ? lf.foldRatio : lf.shrink));
			var cumPct = pctOf(lf && lf.cumRatio);
			// 只在拿到本会话自己的折叠结果时显示（status 无 per-sid 文件时会回退全局 last-fold ⇒ 别拿别人会话的比值冒充）
			var hasFoldDone = foldPct != null && cumPct != null && (!sid || (st && st.lastFoldPerSession === true));
			var memRecent = !!(ml && ml.ok === true && Number.isFinite(Number(ml.t)) && (Date.now() - Number(ml.t)) < 30000);
			var coRecent = !!(col && col.ok === true && Number.isFinite(Number(col.t)) && (Date.now() - Number(col.t)) < 30000);
			if (!forced && !f && !infer && !ni && !mi && !hasFoldDone && !memRecent && !coi && !coRecent) return null; // 常态：一个节点都不渲染
			var secOf = function (x) {
				var t0 = Number(x && x.startedAt);
				return Number.isFinite(t0) ? Math.max(0, Math.round((Date.now() - t0) / 1000)) : null;
			};
			var chips = [];
			if (f || infer || forced) {
				var sec = secOf(f);
				var title;
				if (f) {
					title = "上一轮输出正在后台压缩（" + trigLabel(f && f.trigger) + (sec != null ? " · 已 " + sec + "s" : "") + "）：浓缩模型返回后写入 last-fold，下一轮请求前并入上下文";
				} else if (infer) {
					title = "有会话正在后台压缩，但会话未知：全机恰好只有 1 个会话在飞（" + shortId(infer.sessionId) + " · " + trigLabel(infer.trigger) + "）。本插槽没拿到当前会话 id，故按全局唯一在飞推断，可能与当前会话无关；多会话同时在飞时本小标不显示";
				} else {
					title = "强制显示（调试）：实际只在折叠/记忆编译有状态时出现。当前采样=" + (st ? "无在飞" : "尚未返回") + "，sid=" + (sid || "(未解析到)") + "，形态 " + ciShapeBrief(props)
						+ "。关闭：localStorage.removeItem('ciFoldChipForce') 后刷新页面";
				}
				chips.push(e("span", { key: "f", className: "ci-foldchip", title: title,
					"data-ci-foldchip": forced ? "force" : (f ? "inflight" : "inferred") },
					e("span", { className: "ci-pulse" }),
					"压缩中" + (f && sec != null ? " " + sec + "s" : "")));
			} else if (hasFoldDone) {
				chips.push(e("span", { key: "f", className: "ci-foldchip ci-foldchip-done", "data-ci-foldchip": "done",
					title: "本折 " + (lf.foldRatio != null ? Number(lf.foldRatio).toFixed(2) : "—")
						+ " · 累计 " + (lf.cumRatio != null ? Number(lf.cumRatio).toFixed(2) : "—")
						+ "（<1 表示省）；本折 = (本次新增转录 − 首折原样保留的 head) ÷ 本次新原料，累计 = 当前转录 ÷ 累计折叠原料" },
					"本折 " + foldPct + "% · 累计 " + cumPct + "%"));
			}
			if (coi) {
				var cosec = secOf(coi);
				var stageText = ({ sweep: "核对文件", gather: "收集事件", llm: "模型考证", repair: "修复输出", apply: "写入结果" }[coi.stage] || "整理中");
				chips.push(e("span", { key: "c", className: "ci-foldchip", "data-ci-foldchip": "consolidate",
					title: "记忆整理（" + (coi.trigger === "manual" ? "手动" : "空闲自动") + "）：" + stageText + (cosec != null ? " · 已 " + cosec + "s" : "") },
					e("span", { className: "ci-pulse" }), "记忆整理中" + (cosec != null ? " " + cosec + "s" : "")));
			} else if (coRecent) {
				var coN = (Number(col.invalidated) || 0) + (Number(col.superseded) || 0) + (Number(col.merged) || 0) + (Number(col.added) || 0);
				chips.push(e("span", { key: "c", className: "ci-foldchip ci-foldchip-done", "data-ci-foldchip": "consolidate-done",
					title: "上次整理：" + (col.invalidated || 0) + " 条失效 · " + (col.superseded || 0) + " 条取代 · "
						+ (col.merged || 0) + " 条合并 · " + (col.added || 0) + " 条新增"
						+ (col.ms != null ? " · " + (col.ms / 1000).toFixed(1) + "s" : "") },
					"记忆已整理" + (coN ? " · " + coN : "")));
			}
			if (ni) {
				var nsec = secOf(ni);
				chips.push(e("span", { key: "n", className: "ci-foldchip", "data-ci-foldchip": "native",
					title: "DSH 原生上下文压缩正在运行" + (nsec != null ? "（已 " + nsec + "s）" : "") + "；插件折叠已让路，避免作废它的总结" },
					e("span", { className: "ci-pulse" }), "原生压缩中"));
			}
			if (mi) {
				var msec = secOf(mi);
				chips.push(e("span", { key: "m", className: "ci-foldchip", "data-ci-foldchip": "memory",
					title: "轻 LLM 正在编译相邻两轮记忆" + (msec != null ? "（已 " + msec + "s）" : "") + "；完成后写入 memory.sqlite" },
					e("span", { className: "ci-pulse" }), "记忆编译中"));
			} else if (memRecent) {
				if (ml.kind === "turn-pair") {
					chips.push(e("span", { key: "m", className: "ci-foldchip ci-foldchip-done", "data-ci-foldchip": "memory-done",
						title: "最近一次轮对记忆：轮 " + (ml.prevTurn != null ? ml.prevTurn + "→" : "") + (ml.turn != null ? ml.turn : "?") + " · " + (ml.relation || "?") + " · " + (ml.changes || 0) + " 项变化" + (ml.model ? " · " + ml.model : "") },
						"记忆 轮" + (ml.turn != null ? ml.turn : "?")));
				} else {
					chips.push(e("span", { key: "m", className: "ci-foldchip ci-foldchip-done", "data-ci-foldchip": "memory-done",
						title: "最近一次记忆编译：+" + (ml.insights || 0) + " 条洞察" + (ml.through != null ? "，至 seq " + ml.through : "") + (ml.model ? " · " + ml.model : "") },
						"记忆 +" + (ml.insights || 0)));
				}
			}
			return e("span", { className: "ci-foldchips", role: "status", "aria-live": "polite" }, chips);
		}
		// #5 压缩器IO比折线：横轴逐轮，蓝=每轮 I/O 比值，绿=累计 I/O 比值。★=里程碑轮
		//   ⚠ 修（本地缺陷：标签被拉扁/挤扁）【取自 RCS-0.1.0 返回包】：
		//     旧实现固定 viewBox 600×130 + preserveAspectRatio="none"，而 CSS 强制 width:100%;height:110px
		//     ⇒ x/y 各自缩放，容器不是 600 宽时文字被横向拉伸。现改为**实测容器像素**当 viewBox
		//     （1 用户单位 = 1 px，且不再用 preserveAspectRatio），文字等比、笔画不变形。
		function ivrChart(rounds, W, H, svgRef) {
			var pad = 8, top = 12, bot = 20;
			W = Math.max(240, Math.round(W || 600));
			H = Math.max(80, Math.round(H || 110));
			if (!rounds || !rounds.length) return null;
			var n = rounds.length;
			var xs = function (i) { return pad + (n === 1 ? (W - pad - 26) / 2 : (i / (n - 1)) * (W - pad - 26 - pad)); };
			var vals = rounds.map(function (r) { return Number(r.ratio) || 0; });
			var vmax = Math.max.apply(null, vals.concat([1.2]));
			var vmin = Math.min.apply(null, vals.concat([0.8]));
			var span = Math.max(0.2, vmax - vmin);
			var yR = function (v) { return top + (1 - (v - vmin) / span) * (H - top - bot); };
			var grid = [vmin, (vmin + vmax) / 2, vmax].map(function (g, i) {
				var yy = yR(g).toFixed(1);
				return e("g", { key: "g" + i },
					e("line", { className: "inj-chart-grid", x1: pad, y1: yy, x2: W - 30, y2: yy }),
					e("text", { className: "inj-chart-axis", x: W - 26, y: Number(yy) + 3, textAnchor: "start" }, g.toFixed(2)));
			});
			var refY = yR(1).toFixed(1);
			var refLabel = W >= 360 ? "比值 1（无冗余可压）" : "1";
			var ref1 = e("g", { key: "ref1" },
				e("line", { className: "inj-chart-refline", x1: pad, y1: refY, x2: W - 30, y2: refY }),
				e("text", { className: "inj-chart-reflabel", x: pad + 2, y: Number(refY) - 5, textAnchor: "start" }, refLabel));
			var lineR = rounds.map(function (r, i) { return (i ? "L" : "M") + xs(i).toFixed(1) + " " + yR(Number(r.ratio) || 0).toFixed(1); }).join(" ");
			var lineC = rounds.map(function (r, i) { return (i ? "L" : "M") + xs(i).toFixed(1) + " " + yR(Number(r.cumRatio) || 0).toFixed(1); }).join(" ");
			var dots = rounds.map(function (r, i) { return e("circle", { key: i, className: "inj-chart-dot" + (r && r.stageAnchor ? " is-anchor" : ""), cx: xs(i), cy: yR(Number(r.ratio) || 0), r: r && r.stageAnchor ? 3.2 : 2 }); });
			var xl0 = e("text", { key: "x0", className: "inj-chart-axis", x: pad, y: H - 4, textAnchor: "start" }, "r" + rounds[0].n);
			var xl1 = e("text", { key: "x1", className: "inj-chart-axis", x: W - 30, y: H - 4, textAnchor: "end" }, "r" + rounds[n - 1].n);
			return e("svg", { className: "ci-chart", ref: svgRef, viewBox: "0 0 " + W + " " + H },
				grid, ref1,
				e("path", { className: "inj-chart-line-cum", d: lineC }),
				e("path", { className: "inj-chart-line-ratio", d: lineR }),
				dots, xl0, xl1);
		}
		// 图表宿主：用 ResizeObserver 实测容器像素尺寸喂给 viewBox（避免非等比缩放把字拉扁）
		//   【取自 RCS-0.1.0 返回包】ResizeObserver 不可用时回落 600×110（与 CSS 高度一致）；
		//   尺寸未变时不 setState（幂等守卫），免得每次 observe 回调都白重渲染一遍。
		function IvrChart(props) {
			var _wh = useState({ w: 600, h: 110 }), wh = _wh[0], setWh = _wh[1];
			var ref = useRef(null);
			useEffect(function () {
				var el = ref.current;
				if (!el || typeof ResizeObserver === "undefined") return;
				var measure = function () {
					var w = Math.round(el.clientWidth || 600), h = Math.round(el.clientHeight || 110);
					setWh(function (p) { return (p.w === w && p.h === h) ? p : { w: w, h: h }; });
				};
				measure();
				var ro = new ResizeObserver(measure);
				ro.observe(el);
				return function () { ro.disconnect(); };
			}, []);
			return ivrChart(props.rounds, wh.w, wh.h, ref);
		}
		// ===== 上下文构成与趋势可视化（注入面板）=====
		// 数据由 host /status.contextViz 提供：full 行分类 + afterNodes 系统提示/头部、按轮次累计、fold-index 历史与预算状态。
		// 客户端只做展示与状态切换；缺失字段/旧版宿主安全降级，不重新解析大转录。
		var CV_FOLD_SERIES = [
			{ key: "transcript", label: "transcript 转录", cls: "transcript" },
			{ key: "live", label: "live 实占", cls: "live" },
			{ key: "raw", label: "raw 原始输入", cls: "raw" },
			{ key: "saved", label: "saved 预算节省", cls: "saved" }
		];
		function cvInt(n) {
			var v = Number(n);
			if (!isFinite(v)) return "—";
			return Math.round(v).toLocaleString("en-US");
		}
		function cvB(n) {
			var v = Number(n);
			return (n === null || n === undefined || !isFinite(v)) ? "—" : cvInt(v) + " B";
		}
		function cvPct(n) {
			var v = Number(n);
			return (isFinite(v) ? v : 0).toFixed(1) + "%";
		}
		function cvStatusClass(st) {
			var s = String(st || "");
			if (s === "met" || s === "safe-partial" || s === "blocked-over-budget" || s === "disabled") return s;
			return "unknown";
		}
		function cvMark(status) {
			if (status === "met") return "●";
			if (status === "safe-partial") return "◐";
			if (status === "blocked-over-budget") return "■";
			if (status === "disabled") return "○";
			return "·";
		}
		function cvTime(ts) {
			var t = Number(ts);
			if (!isFinite(t) || t <= 0) return "";
			var d = new Date(t), p = function (n) { return (n < 10 ? "0" : "") + n; };
			return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
		}

		function cvRoundTrend(viz) {
			var rounds = Array.isArray(viz && viz.rounds) ? viz.rounds : [];
			if (!rounds.length) return e("div", { className: "ci-sub ci-vempty", style: { marginTop: 8 } }, "尚无按轮次的转录数据");
			var max = 1;
			rounds.forEach(function (r) { max = Math.max(max, Number(r && r.cumulativeBytes) || 0); });
			var step = Math.max(1, Math.ceil(rounds.length / 18));
			var catNames = { user: "你发送的内容", assistant: "助手与推理", tools: "工具结果与工具组摘要", injected: "目录 / 通知 / 回传", other: "轮次标记与其他" };
			return e("div", { className: "ci-vtrend" },
				e("div", { className: "ci-vtmeta", title: "每根柱表示截至该轮结束时，整份转录里各类内容的累计体积（按字符数估算）。" }, "截至每一轮的累计体积（单位：字节）。每根柱按内容类别堆叠，横轴是对话轮次；鼠标悬浮可看该轮数值。"),
				e("div", { className: "ci-vroundplot", role: "img", "aria-label": "按对话轮次的累计转录构成。" + rounds.map(function (r) { return "第" + r.round + "轮 " + (Number(r.cumulativeBytes) || 0) + " 字节"; }).join("；") },
					rounds.map(function (r, idx) {
						var cum = r && r.cumulative && typeof r.cumulative === "object" ? r.cumulative : (r && r.categories) || {};
						var keys = ["user", "assistant", "tools", "injected", "other"];
						var segs = keys.map(function (k) {
							var bytes = Number(cum[k]) || 0;
							if (bytes <= 0) return null;
							return e("span", { key: k, className: "ci-vseg ci-cat-" + k, style: { height: (bytes / max * 100) + "%" }, title: (catNames[k] || k) + " 累计 " + cvInt(bytes) + " B（截至第 " + (r && r.round) + " 轮）" });
						}).filter(Boolean);
						var showLab = rounds.length <= 18 || idx % step === 0 || idx === rounds.length - 1;
						var roundLabel = r && r.round !== null && r.round !== undefined ? String(r.round) : "—";
						var tip = "第 " + roundLabel + " 轮 · 累计 " + cvInt(r && r.cumulativeBytes) + " B · 本轮新增 " + cvInt(r && r.bytes) + " B";
						return e("div", { key: "r" + idx, className: "ci-vcol", title: tip },
							e("div", { className: "ci-vstack" }, segs),
							e("div", { className: "ci-vxl" }, showLab ? roundLabel : ""));
					})
				));
		}

		function cvFoldTrend(viz) {
			var rows = Array.isArray(viz && viz.foldHistory) ? viz.foldHistory : [];
			var techEmpty = e("details", { className: "inj-tech-details" },
				e("summary", { title: "展开查看排查用的原始字段" }, "技术细节"),
				e("div", { className: "inj-tech-body" }, e("div", null, "暂无 fold-index 折叠历史（尚无成功提交，或旧会话没有 fold-index）")));
			if (!rows.length) return e("div", { className: "ci-vtrend" }, e("div", { className: "inj-empty" }, "暂无历史折叠记录。完成一次折叠后，这里会显示体积变化。"), techEmpty);
			var max = 1, budgetLine = null;
			rows.forEach(function (r) {
				["transcriptBytes", "liveBytes", "rawBytes", "savedBytes"].forEach(function (k) { var v = Number(r && r[k]); if (isFinite(v) && v > max) max = v; });
				if (r && r.budgetBytes !== null && r.budgetBytes !== undefined && isFinite(Number(r.budgetBytes))) budgetLine = Number(r.budgetBytes);
			});
			if (budgetLine !== null && budgetLine > max) max = budgetLine;
			var visibleSeries = [
				{ key: "transcript", label: "折叠后转录", cls: "transcript" },
				{ key: "live", label: "上下文实际占用", cls: "live" },
				{ key: "raw", label: "原始输入", cls: "raw" },
				{ key: "saved", label: "预算节省", cls: "saved" }
			];
			var techLine = "fold-index 共 " + rows.length + " 折（每折）：transcript 转录 / live 实占 / raw 原始输入 / saved 预算节省";
			var techMarks = "状态标记：" + cvMark("met") + " met  " + cvMark("safe-partial") + " safe-partial  " + cvMark("blocked-over-budget") + " blocked  " + cvMark("disabled") + " disabled  " + cvMark(null) + " 未记录";
			return e("div", { className: "ci-vtrend" },
				e("div", { className: "ci-vtmeta", title: "每次成功折叠在这里留下一条记录；底部符号表示该次预算结果。" }, "按每次折叠查看 · 共 " + rows.length + " 次记录" + (budgetLine !== null ? "。橙色虚线是预算上限；底部标记是该次折叠的预算结果。" : "。历史记录没有保存预算上限。")),
				e("div", { className: "ci-vplotcore", role: "img", "aria-label": "按折叠记录的上下文体积变化。" + rows.map(function (r) { return "第" + r.i + "次折叠，折叠后转录 " + (r.transcriptBytes == null ? "未知" : r.transcriptBytes) + " 字节，预算结果 " + (r.budgetStatus ? injBudgetStatusLabel(r.budgetStatus) : "未记录"); }).join("；") },
					(budgetLine !== null ? e("div", { className: "ci-vbudline", style: { bottom: (budgetLine / max * 100) + "%" } }, e("span", null, "预算 " + fmtB(budgetLine))) : null),
					e("div", { className: "ci-vfcols" },
						rows.map(function (r, idx) {
							var defs = [["transcript", r.transcriptBytes], ["live", r.liveBytes], ["raw", r.rawBytes], ["saved", r.savedBytes]];
							var names = { transcript: "折叠后转录", live: "上下文实际占用", raw: "原始输入", saved: "预算节省" };
							var bars = defs.map(function (d) {
								var v = d[1];
								if (v === null || v === undefined || !isFinite(Number(v)) || Number(v) <= 0) return null;
								return e("span", { key: d[0], className: "ci-vfbar ci-vfb-" + d[0], style: { height: (Number(v) / max * 100) + "%" }, title: names[d[0]] + " " + cvB(v) });
							}).filter(Boolean);
							var st = r.budgetStatus || null;
							var cls = st ? cvStatusClass(st) : "none";
							var when = cvTime(r.t);
							var tip = "第 " + r.i + " 次折叠" + (when ? " · " + when : "") + " · 折叠后转录 " + cvB(r.transcriptBytes) + " · 实际占用 " + cvB(r.liveBytes) + " · 原始输入 " + cvB(r.rawBytes) + " · 预算节省 " + cvB(r.savedBytes) + " · 预算状态 " + (st || "未记录") + (st ? "（" + injBudgetStatusLabel(st) + "）" : "") + (r.budgetBytes != null ? " · 预算上限 " + cvB(r.budgetBytes) : "");
							return e("div", { key: "f" + idx, className: "ci-vfgroup", title: tip },
								e("div", { className: "ci-vfbars" }, bars),
								e("div", { className: "ci-vmarkrow" }, e("span", { className: "ci-vmark-" + cls, title: "第 " + r.i + " 次折叠的预算结果：" + (st ? injBudgetStatusLabel(st) : "未记录") }, cvMark(st))));
						})
					)),
				e("div", { className: "ci-vseries" },
					visibleSeries.map(function (s) { return e("span", { key: s.key, className: "ci-vfs" }, e("span", { className: "ci-vfsw ci-vfb-" + s.cls }), s.label); })),
				e("details", { className: "inj-tech-details" },
					e("summary", { title: "展开查看排查用的原始字段与状态代码" }, "技术细节"),
					e("div", { className: "inj-tech-body" },
						e("div", null, techLine),
						e("div", null, techMarks))));
		}

		function ContextVizSection(props) {
			var _vm = useState((props && props.initialMode) === "folds" ? "folds" : "rounds"), mode = _vm[0], setMode = _vm[1];
			var viz = props && props.viz;
			var head = e("div", { className: "inj-card-hd" },
				e("div", null,
					e("div", { className: "inj-eyebrow" }, "CONTEXT MAP"),
					e("div", { className: "inj-card-title" }, "上下文构成")),
				e("div", { className: "inj-card-hd-r" },
					e("span", { className: "inj-soft-tag", title: "数据来自最近一次成功完成的折叠；下一次折叠前不会变化。" }, "上次折叠后")));
			if (!viz || typeof viz !== "object") return e("div", { className: "inj-card ci-viz inj-viz-card" }, head, e("div", { className: "inj-empty" }, "尚无上下文构成数据（尚无折叠，或旧记录缺少完整转录全文）"));
			var comp = viz.composition;
			if (!viz.available || !comp) {
				var why = viz.reason === "missing-full" ? "旧记录缺少完整转录 full（旧版本未保存完整转录）" : (viz.reason === "invalid-last-fold" ? "最近一次折叠记录无法解析" : "本会话尚无折叠记录");
				return e("div", { className: "inj-card ci-viz inj-viz-card" }, head, e("div", { className: "inj-empty" }, "暂时无法显示构成 · " + why));
			}
			var total = Number(comp.totalBytes) || 0;
			var transcript = Number(comp.transcriptBytes) || 0;
			var budget = viz.budget && typeof viz.budget === "object" ? viz.budget : null;
			var rawStatus = budget && budget.status ? String(budget.status) : "unrecorded";
			var statusCls = cvStatusClass(rawStatus);
			var budgetBytes = budget && budget.budgetBytes !== null && budget.budgetBytes !== undefined && isFinite(Number(budget.budgetBytes)) ? Number(budget.budgetBytes) : null;
			if (budgetBytes === null && props && props.budgetBytes !== undefined && props.budgetBytes !== null && isFinite(Number(props.budgetBytes))) budgetBytes = Number(props.budgetBytes);
			var txPct = budgetBytes && budgetBytes > 0 ? transcript / budgetBytes * 100 : null;
			var cats = Array.isArray(comp.categories) ? comp.categories : [];
			var segs = [], legend = [];
			var catHint = {
				user: "你发送的消息（[U]）",
				assistant: "助手回复与推理记录（[A]/[R]）",
				tools: "工具结果与整理后的工具组摘要（[T]/[Tgroup]）",
				injected: "自动注入的目录、通知与回传（[C]/[N]/[V]）",
				other: "轮次标记、续行与其他内容（如 [ROUND]）",
				system: "系统提示与请求头部"
			};
			cats.forEach(function (cat) {
				if (!cat) return;
				var bytes = Number(cat.bytes) || 0;
				if (bytes <= 0) return;
				var k = String(cat.key || "other");
				var pct = total > 0 ? bytes / total * 100 : 0;
				var label = cat.label || k;
				var hint = catHint[k] ? catHint[k] + " · " : "";
				segs.push(e("span", { key: "s:" + k, className: "ci-vizseg ci-cat-" + k, style: { width: pct + "%" }, title: label + " · " + cvInt(bytes) + " B · " + cvPct(pct) }));
				legend.push(e("div", { key: "l:" + k, className: "ci-vrow", title: hint + label + " · " + cvInt(bytes) + " B · " + cvPct(pct) },
					e("span", { className: "ci-swatch ci-cat-" + k }), e("span", { className: "ci-vlb" }, label), e("span", { className: "ci-vnum" }, fmtB(bytes) + " · " + cvPct(pct))));
			});
			var chips = [];
			if (budget) {
				(budget.blockedTop || []).slice(0, 5).forEach(function (x) {
					chips.push(e("span", { key: "b:" + x.reason, className: "ci-vchip ci-vchip-blocked", title: "未能改写的原因 " + x.reason + "，共 " + x.count + " 行（blockedCounts[" + x.reason + "] = " + x.count + "）" }, x.reason + " ×" + x.count));
				});
				if (budget.degradedCount > 0 && Array.isArray(budget.degradedTopRounds)) budget.degradedTopRounds.forEach(function (x, i) {
					chips.push(e("span", { key: "d:" + i, className: "ci-vchip ci-vchip-degraded", title: "被改写的行按轮次汇总（按节省字节降序取前 3）" }, "R" + (x.round === null || x.round === undefined ? "?" : x.round) + " 降级 " + x.count + " 行 · 省 " + fmtB(x.savedBytes)));
				});
			}
			var statusLabel = injBudgetStatusLabel(rawStatus);
			var techLine;
			if (budget) {
				techLine = "预算状态 " + rawStatus + " · 降级 " + cvInt(budget.degradedCount || 0) + " 行（省 " + fmtB(budget.degradedSavedBytes || 0) + "） · blocked " + cvInt(budget.blockedRowsStored || 0) + " 行 / 命中 " + cvInt(budget.blockedHitTotal || 0) + " 次" + (budget.reason ? " · " + budget.reason : "");
			} else {
				techLine = "旧折叠记录没有预算字段（status/before/after/saved 不可得）";
			}
			return e("div", { className: "inj-card ci-viz inj-viz-card" },
				head,
				e("div", { className: "inj-viz-metrics" },
					e("div", { className: "inj-viz-kpi", title: "当前发给模型的全部上下文体积，包含转录与系统提示/头部" },
						e("span", null, "构成合计"), e("b", null, cvInt(total) + " B")),
					e("div", { className: "inj-viz-kpi", title: "折叠后保存的精简转录；不包含系统提示/头部" },
						e("span", null, "转录"), e("b", null, cvInt(transcript) + " B")),
					(budgetBytes !== null ? e("div", { className: "inj-viz-kpi", title: "折叠后允许的转录体积上限（字节）。超出时才会触发预算控制与旧轮整理。" },
						e("span", null, "预算"), e("b", null, cvInt(budgetBytes) + " B"), e("i", null, txPct !== null ? " · 转录占 " + cvPct(txPct) : "")) : null),
					(viz.liveBytes !== null && viz.liveBytes !== undefined ? e("div", { className: "inj-viz-kpi", title: "模型请求里当前实际占用的上下文体积（live）" },
						e("span", null, "实际占用"), e("b", null, cvInt(viz.liveBytes) + " B")) : null)),
				(segs.length ? e("div", { className: "ci-vizbar", role: "img", "aria-label": "上次折叠后上下文构成：" + cats.filter(function (c) { return (Number(c && c.bytes) || 0) > 0; }).map(function (c) { return c.label + " " + cvInt(c.bytes) + " 字节"; }).join("，") }, segs) : e("div", { className: "ci-sub ci-vempty" }, "上次折叠后的转录为空")),
				(legend.length ? e("div", { className: "ci-vlegend" }, legend) : null),
				e("div", { className: "ci-vbudget" },
					e("span", { className: "ci-vpill ci-vpill-" + statusCls, title: "最近一次折叠的预算状态：" + statusLabel + "（记录值 " + rawStatus + "）" }, statusLabel),
					(budget
						? e("span", { className: "ci-sub", title: "已改写 " + cvInt(budget.degradedCount || 0) + " 行；累计有 " + cvInt(budget.blockedHitTotal || 0) + " 行次为控制预算而保留原文（同一行可能跨多次折叠重复命中）。" }, "已改写 " + cvInt(budget.degradedCount || 0) + " 行 · 为控制预算保留 " + cvInt(budget.blockedRowsStored || 0) + " 行")
						: e("span", { className: "ci-sub" }, "旧折叠记录没有预算字段（无法得知状态、改写前后体积与节省）"))),
				e("details", { className: "inj-tech-details" },
					e("summary", { title: "展开查看排查用的状态代码与保护原因" }, "技术细节"),
					e("div", { className: "inj-tech-body" },
						e("div", null, techLine),
						(chips.length ? e("div", { className: "ci-vchips" }, chips) : null))),
				e("div", { className: "ci-vtabs", role: "tablist", "aria-label": "上下文趋势视图" },
					e("button", { type: "button", role: "tab", "aria-selected": mode === "rounds", className: "ci-vtab" + (mode === "rounds" ? " on" : ""), title: "按对话轮次查看累计体积与内容构成", onClick: function () { setMode("rounds"); } }, "按轮次"),
					e("button", { type: "button", role: "tab", "aria-selected": mode === "folds", className: "ci-vtab" + (mode === "folds" ? " on" : ""), title: "按每一次成功折叠查看体积变化与预算结果", onClick: function () { setMode("folds"); } }, "按折叠")),
				(mode === "folds" ? cvFoldTrend(viz) : cvRoundTrend(viz)),
				e("details", { className: "inj-viz-note" },
					e("summary", { title: "这些数字是怎么统计的" }, "统计口径"),
					e("div", { className: "ci-vsub" }, "上次折叠后，转录按完整文本的行首标签估算（轮次标记等归入其他类别，续行继承上一行）；系统提示与请求头部取自折叠后的节点记录。这里与预算使用同一口径：按字符数换算成近似字节，不等同于模型计费 token。")));
		}
		// ===== MEMORY「外部记忆」面板 =====
		// 数据面：GET /api/memory/status（只读 SQLite 快照）＋ POST /api/memory/config（三个开关热写 control.json）。
		// 视觉沿用本插件的 DSW token 体系；KPI 用显式 4 列网格（窄屏 2 列），不依赖自动排布。
		function memAgo(ts) {
			var n = Number(ts);
			if (!isFinite(n) || n <= 0) return "—";
			var d = Date.now() - n;
			if (d < 60000) return Math.max(1, Math.round(d / 1000)) + " 秒前";
			if (d < 3600000) return Math.round(d / 60000) + " 分钟前";
			if (d < 86400000) return Math.round(d / 3600000) + " 小时前";
			return new Date(n).toLocaleDateString();
		}
		function memScope(s) {
			var t = String(s || "");
			if (t.indexOf("ws:") === 0) {
				var p = t.slice(3).split("/").filter(Boolean);
				return "工作区 " + (p.length ? p[p.length - 1] : t.slice(3));
			}
			if (t.indexOf("sess:") === 0) return "会话 " + t.slice(5, 13);
			return t || "—";
		}
		function memBytes(n) {
			var v = Number(n) || 0;
			if (v < 1024) return v + " B";
			if (v < 1048576) return (v / 1024).toFixed(1) + " KB";
			return (v / 1048576).toFixed(1) + " MB";
		}
		function memCursor(n) {
			var v = Number(n);
			return Number.isFinite(v) && v >= 0 ? String(v) : "—";
		}
		// ---- 记忆图谱：来源结构（工作区 → 会话 → 洞察） ----
		// 纯函数、确定性布局；命令/文件不画点，只作为节点计数。便于单测与重绘。
		function memHash(s) {
			var h = 2166136261;
			var t = String(s || "");
			for (var i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
			return h >>> 0;
		}
		function memClip(s, n) {
			var t = String(s || "");
			return t.length > n ? (t.slice(0, n) + "…") : t;
		}
		function memNodeLabel(n) {
			if (!n) return "";
			if (n.kind === "workspace") return memClip(n.label || "工作区", 16);
			if (n.kind === "session") return n.title ? ("「" + memClip(n.title, 13) + "」") : ("会话 " + String(n.sid || "").slice(0, 8));
			if (n.factType === "turn") return "轮 " + (n.turn != null ? n.turn : "?");
			if (n.factType === "relation") return (n.prevTurn != null ? (n.prevTurn + "→" + n.curTurn) : ("起→" + (n.curTurn != null ? n.curTurn : "?"))) + (n.relation ? (" " + n.relation) : "");
			return n.key || "洞察";
		}
		function memNodeRadius(n) {
			if (n.kind === "workspace") return 17 + Math.min(10, Math.log((Number(n.n) || 1) + 1) * 2);
			if (n.kind === "session") return 9 + Math.min(8, Math.log((Number(n.n) || 1) + 1) * 1.6);
			return 4 + Math.min(4, (Number(n.confidence) || 0.5) * 4);
		}
		// 布局签名的单条缓存：hover/平移/缩放都可能触发重绘，节点集合没变时不应重跑 24 轮 O(n²) 斥力。
		var memLayoutCache = { sig: "", at: null };
		function memoryGraphLayout(nodes, edges, W, H) {
			W = Number(W) || 900; H = Number(H) || 560;
			nodes = (nodes || []).map(function (n) { return n.id ? n : Object.assign({}, n, { id: n.scope }); });
			var sig = W + "x" + H + "|" + nodes.map(function (n) {
				return n.id + ":" + n.kind + ":" + (Number(n.n) || 0) + ":" + (Number(n.confidence) || 0) + ":" + (n.originSid || "") + ":" + (n.workspaceScope || "");
			}).join("|");
			if (memLayoutCache.sig === sig && memLayoutCache.at) {
				var atCached = memLayoutCache.at;
				return {
					nodes: nodes.map(function (n) { var p = atCached.get(n.id); return Object.assign({}, n, { x: p.x, y: p.y }); }),
					edges: edges || [],
				};
			}
			var ws = nodes.filter(function (n) { return n.kind === "workspace"; });
			var sess = nodes.filter(function (n) { return n.kind === "session"; });
			var facts = nodes.filter(function (n) { return n.kind === "fact"; });
			var cx = W / 2, cy = H / 2;
			var pos = new Map();
			var wr = ws.length > 1 ? Math.min(W, H) * 0.30 : 0;
			ws.forEach(function (n, i) {
				var a = ws.length > 1 ? (Math.PI * 2 * i / ws.length) - Math.PI : 0;
				pos.set(n.id, { x: cx + Math.cos(a) * wr, y: cy + Math.sin(a) * wr });
			});
			var sessByWs = new Map();
			sess.forEach(function (n) {
				var k = n.workspaceScope || "";
				if (!sessByWs.has(k)) sessByWs.set(k, []);
				sessByWs.get(k).push(n);
			});
			sessByWs.forEach(function (list, k) {
				var base = pos.get(k) || { x: cx, y: cy };
				var rr = list.length > 1 ? Math.min(210, 86 + list.length * 26) : 128;
				list.forEach(function (n, i) {
					var a = (Math.PI * 2 * i / Math.max(1, list.length)) + (memHash(n.id) % 100) / 500;
					pos.set(n.id, { x: base.x + Math.cos(a) * rr, y: base.y + Math.sin(a) * rr });
				});
			});
			var factsByScope = new Map();
			facts.forEach(function (n) {
				var k = n.scope || "";
				if (!factsByScope.has(k)) factsByScope.set(k, []);
				factsByScope.get(k).push(n);
			});
			factsByScope.forEach(function (list, scope) {
				var base = pos.get(scope) || { x: cx, y: cy };
				var rr = list.length > 1 ? Math.min(210, 72 + list.length * 15) : 74;
				list.forEach(function (n, i) {
					var a = (Math.PI * 2 * i / Math.max(1, list.length)) + (memHash(n.id) % 100) / 700;
					var p = { x: base.x + Math.cos(a) * rr, y: base.y + Math.sin(a) * rr };
					if (String(scope).indexOf("ws:") === 0 && n.originSid) {
						var op = pos.get("sess:" + n.originSid);
						if (op) p = { x: (p.x * 2 + op.x) / 3, y: (p.y * 2 + op.y) / 3 };
					}
					pos.set(n.id, p);
				});
			});
			nodes.forEach(function (n) {
				if (pos.has(n.id)) return;
				var a = (memHash(n.id) % 360) * Math.PI / 180;
				pos.set(n.id, { x: cx + Math.cos(a) * 80, y: cy + Math.sin(a) * 80 });
			});
			var arr = nodes.map(function (n) { var p = pos.get(n.id); return { id: n.id, kind: n.kind, x: p.x, y: p.y }; });
			var minOf = function (a, b) {
				if (a.kind === "workspace" || b.kind === "workspace") return 70;
				if (a.kind === "session" || b.kind === "session") return 34;
				return 14;
			};
			for (var it = 0; it < 24; it++) {
				for (var i = 0; i < arr.length; i++) {
					for (var j = i + 1; j < arr.length; j++) {
						var a = arr[i], b = arr[j];
						var dx = b.x - a.x, dy = b.y - a.y;
						var d = Math.sqrt(dx * dx + dy * dy);
						if (d < 0.5) {
							// 完全重合时方向未定义；用 id 哈希给一个确定性分离方向（纯随机会让每次重绘跳动）。
							var ang = (memHash(a.id + '|' + b.id) % 360) * Math.PI / 180;
							dx = Math.cos(ang) * 0.5; dy = Math.sin(ang) * 0.5; d = 0.5;
						}
						var min = minOf(a, b);
						if (d < min) {
							var push = (min - d) / d * 0.5;
							a.x -= dx * push; a.y -= dy * push;
							b.x += dx * push; b.y += dy * push;
						}
					}
				}
				for (i = 0; i < arr.length; i++) {
					arr[i].x = Math.max(24, Math.min(W - 24, arr[i].x));
					arr[i].y = Math.max(24, Math.min(H - 24, arr[i].y));
				}
			}
			// 初始环半径只保证结构可读；再按包围盒整体缩放，让稀疏图也能撑满画布（留出标签余量）。
			var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
			arr.forEach(function (p) {
				if (p.x < minX) minX = p.x;
				if (p.y < minY) minY = p.y;
				if (p.x > maxX) maxX = p.x;
				if (p.y > maxY) maxY = p.y;
			});
			var bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
			// 画布是横向的：x/y 分别缩放，稀疏图也能用满宽度；节点半径与字号不变。
			var sx = Math.min(1.9, (W - 200) / bw);
			var sy = Math.min(1.6, (H - 160) / bh);
			if (Number.isFinite(sx) && Number.isFinite(sy) && (sx > 1 || sy > 1)) {
				sx = Math.max(1, sx); sy = Math.max(1, sy);
				arr.forEach(function (p) { p.x = cx + (p.x - cx) * sx; p.y = cy + (p.y - cy) * sy; });
			}
			var at = new Map(arr.map(function (n) { return [n.id, n]; }));
			memLayoutCache = { sig: sig, at: at };
			return {
				nodes: nodes.map(function (n) { var p = at.get(n.id); return Object.assign({}, n, { x: p.x, y: p.y }); }),
				edges: edges || [],
			};
		}
		// 范围/类型/状态/搜索/聚焦过滤；返回可绘制的子图。
		function visibleMemoryGraph(graph, opts) {
			graph = graph || { nodes: [], edges: [] };
			opts = opts || {};
			var range = opts.range || "all";
			var type = opts.type || "all";
			var status = opts.status || "active";
			var q = String(opts.query || "").trim().toLowerCase();
			var focus = opts.focus || null;
			var curWsScope = opts.curWsScope || null;
			var curSessScope = opts.curSessScope || null;
			var allNodes = (graph.nodes || []).map(function (n) { return n.id ? n : Object.assign({}, n, { id: n.scope }); });
			// 列表分页：更早的事实只进列表，不把图谱撑到上千节点。
			var extraFacts = Array.isArray(opts.extraFacts) ? opts.extraFacts : [];
			var sessMap = new Map();
			allNodes.forEach(function (n) { if (n.kind === "session") sessMap.set(n.scope, n); });
			function inRange(scope) {
				if (range === "all") return true;
				if (range === "workspace") return scope === curWsScope;
				if (range === "session") return scope === curSessScope;
				return scope === curWsScope || scope === curSessScope;
			}
			function factOk(n) {
				if (!n || n.kind !== "fact") return false;
				if (status !== "all" && n.status !== status) return false;
				if (type !== "all" && n.factType !== type) return false;
				if (q && (String(n.summary) + " " + String(n.key)).toLowerCase().indexOf(q) < 0) return false;
				if (!inRange(n.scope)) return false;
				if (focus) {
					if (focus.indexOf("ws:") === 0) {
						if (n.scope === focus) return true;
						if (String(n.scope).indexOf("sess:") === 0) {
							var s = sessMap.get(n.scope);
							return !!(s && s.workspaceScope === focus);
						}
						return false;
					}
					if (focus.indexOf("sess:") === 0) {
						if (n.scope === focus) return true;
						if (String(n.scope).indexOf("ws:") === 0 && ("sess:" + n.originSid) === focus) return true;
						return false;
					}
				}
				return true;
			}
			var graphFacts = allNodes.filter(factOk);
			var facts = graphFacts.slice();
			var factIds = new Set(facts.map(function (f) { return f.id; }));
			extraFacts.forEach(function (f) {
				if (!factOk(f) || factIds.has(f.id)) return;
				factIds.add(f.id);
				facts.push(f);
			});
			var keep = new Set();
			graphFacts.forEach(function (n) {
				keep.add(n.id); keep.add(n.scope);
				if (n.originSid) keep.add("sess:" + n.originSid);
			});
			if (range !== "all") {
				if (curWsScope) keep.add(curWsScope);
				if (curSessScope) keep.add(curSessScope);
			}
			Array.from(keep).forEach(function (id) {
				var s = sessMap.get(id);
				if (s && s.workspaceScope) keep.add(s.workspaceScope);
			});
			var nodes = allNodes.filter(function (n) {
				if (n.kind === "fact") return keep.has(n.id);
				if (range === "all" && !focus) return true;
				return keep.has(n.scope);
			});
			var ids = new Set(nodes.map(function (n) { return n.id; }));
			var edges = (graph.edges || []).filter(function (x) { return ids.has(x.source) && ids.has(x.target); });
			return { nodes: nodes, edges: edges, facts: facts, graphFacts: graphFacts };
		}
		var MEM_ENV = { memoryEnabled: "DSH_MEMORY", memoryLlmEnabled: "DSH_MEMORY_LLM", memoryInjectCatalog: "DSH_MEMORY_INJECT", memoryHandoff: "DSH_MEMORY_HANDOFF", memoryConsolidateAuto: "DSH_MEMORY_CONSOLIDATE", memoryJanitorEnabled: "DSH_MEMORY_JANITOR" };
		var MEM_LOCK = { memoryEnabled: "enabled", memoryLlmEnabled: "llmEnabled", memoryInjectCatalog: "injectCatalog", memoryHandoff: "handoff", memoryConsolidateAuto: "consolidateAuto", memoryJanitorEnabled: "janitorEnabled" };
		// 注入回执：把“模型这轮到底看到了什么”从 console 搬到面板。全文是不可信数据，不执行。
		function InjectionReceipt(inj) {
			if (!inj) return null;
			if (inj.legacy) return e("div", { className: "ci-sub", style: { marginTop: 6 } }, "注入回执：旧版只记录了“已注入”，无原文");
			return e("div", { className: "ci-sub", style: { marginTop: 6 } },
				"注入回执 " + inj.chars + " 字 · sha " + (inj.sha1 || "-") + (inj.handover ? " · 含交接卡" : ""),
				inj.text ? e("details", null,
					e("summary", { style: { cursor: "pointer" } }, "查看注入原文（不可信背景）"),
					e("pre", { style: { whiteSpace: "pre-wrap", maxHeight: 180, overflow: "auto", fontSize: 11, margin: "4px 0 0" } }, inj.text)) : null);
		}
		function MemoryView(props) {
			var _d = useState(null), data = _d[0], setData = _d[1];
			var _e = useState(null), err = _e[0], setErr = _e[1];
			var _b = useState(false), busy = _b[0], setBusy = _b[1];
			var sid = (props && props.sessionId) || "";
			// 记忆范围：current = 当前工作区共享 + 本会话私有；缺省打开具体会话时看当前上下文。
			var _rg = useState(sid ? "current" : "all"), range = _rg[0], setRange = _rg[1];
			var _tab = useState("graph"), tab = _tab[0], setTab = _tab[1];
			var _ty = useState("all"), type = _ty[0], setType = _ty[1];
			var _stt = useState("active"), status = _stt[0], setStatus = _stt[1];
			var _q = useState(""), query = _q[0], setQuery = _q[1];
			var _sel = useState([]), selected = _sel[0], setSelected = _sel[1];
			var _fo = useState(null), focus = _fo[0], setFocus = _fo[1];
			var _vp = useState({ x: 0, y: 0, k: 1 }), viewport = _vp[0], setViewport = _vp[1];
			var _hv = useState(null), hover = _hv[0], setHover = _hv[1];
			// 编译模型覆盖（control.memoryLlmProvider/Model）：空 = 跟随会话当前模型。
			var _mp = useState(""), memP = _mp[0], setMemP = _mp[1];
			var _mm = useState(""), memM = _mm[0], setMemM = _mm[1];
			var _mps = useState([]), memProviders = _mps[0], setMemProviders = _mps[1];
			var _mms = useState([]), memModels = _mms[0], setMemModels = _mms[1];
			var _mde = useState(null), memMdlErr = _mde[0], setMemMdlErr = _mde[1];
			// 证据钻取：选中事实后懒加载证据链；切换选择时清空，避免旧证据短暂挂在新事实上。
			var _evd = useState(null), evData = _evd[0], setEvData = _evd[1];
			var _evx = useState(null), evErr = _evx[0], setEvErr = _evx[1];
			// 画布比例跟随容器：固定 900x560 在 600x220 的槽里会按高度缩到 0.39，标签实际只有 5–6px。
			var _gb = useState({ w: 900, h: 560 }), graphBox = _gb[0], setGraphBox = _gb[1];
			// roving tabindex：整个图谱只占一个 Tab 位，方向键在节点间移动。
			var _kb = useState(null), kbId = _kb[0], setKbId = _kb[1];
			var _zn = useState(false), zen = _zn[0], setZen = _zn[1];
			// 时间窗（天）：0=全部；只影响事实/最近记录，不改全库计数。
			var _sd = useState(0), sinceDays = _sd[0], setSinceDays = _sd[1];
			// 列表分页：更早的事实只在列表追加；查询签名变化时清空，避免跨范围串页。
			var _old = useState({ sig: "", facts: [], cursor: null, hasMore: false, pages: 0, loading: false, err: null }), older = _old[0], setOlder = _old[1];
			// 图谱独立端点：graph tab 激活时按需拉取，避免 5s 轮询 /api/memory/status 携带 64.9% 的图谱负载。
			var _gd = useState(null), graphData = _gd[0], setGraphData = _gd[1];
			// 框选：在图谱空白处拖拽画矩形，松开时选中矩形内所有节点。
			var _bs = useState(null), boxSelect = _bs[0], setBoxSelect = _bs[1];
			var boxRef = useRef(null);
			// 检索轨迹（Phase 4）：按当前会话加载，详情懒加载；5s 轮询只在轨迹页可见时进行。
			// 注意：新增 useState 一律追加在既有状态之后，渲染冒烟测试按钩子顺序播种。
			var _tr = useState({ sig: "", rows: [], cursor: null, hasMore: false, loading: false, err: null }), traces = _tr[0], setTraces = _tr[1];
			var _tt = useState(""), traceTrigger = _tt[0], setTraceTrigger = _tt[1];
			var _trd = useState(null), traceDetail = _trd[0], setTraceDetail = _trd[1];
			var _trx = useState(null), traceDetailErr = _trx[0], setTraceDetailErr = _trx[1];
			// 指标（/api/memory/metrics）与巡检操作提示：只在设置页按需拉取，不参与 5s 轮询。
			var _mtr = useState(null), metrics = _mtr[0], setMetrics = _mtr[1];
			var _jmsg = useState(null), janitorMsg = _jmsg[0], setJanitorMsg = _jmsg[1];
			// 全部 DSH 已注册模型（扁平列表）；长期事实整理/巡检/备用模型都从这里选，不在代码里写死模型名。
			var _am = useState([]), allModels = _am[0], setAllModels = _am[1];
			var traceSig = sid + "|" + traceTrigger;
			var tracesRef = useRef(traces);
			tracesRef.current = traces;
			var listSig = [sid, range, focus || "", sinceDays].join("|");
			var wrapRef = useRef(null);
			var memPicked = useRef(false); // 用户手动改过后，轮询不再覆盖选择
			var dragRef = useRef(null);
			var svgRef = useRef(null);
			var viewRef = useRef(viewport);
			viewRef.current = viewport;
			function loadMemModels(p) {
				if (!p) { setMemModels([]); return Promise.resolve(); }
				return fetch("/api/context-inject/models", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ provider: p }),
				}).then(function (r) { return r.json(); }).then(function (j) {
					if (j && j.ok === false) { setMemMdlErr((j && j.error) || "模型目录请求失败"); return; }
					setMemMdlErr(null);
					setMemModels((j && j.models) || []);
				}).catch(function (x) { setMemMdlErr("模型目录不可用：" + String((x && x.message) || x)); });
			}
			useEffect(function () {
				if (tab !== "settings") return;
				fetch("/api/context-inject/models?all=1", { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (j) {
						if (j && j.ok === false) { setMemMdlErr((j && j.error) || "模型目录请求失败"); return; }
						setMemMdlErr(null);
						setAllModels((j && j.models) || []);
					})
					.catch(function (x) { setMemMdlErr("模型目录不可用：" + String((x && x.message) || x)); });
			}, [tab]);
			function routeValue(r) { return r && r.provider && r.model ? r.provider + "::" + r.model : ""; }
			function parseRouteValue(v) {
				var s = String(v || ""), i = s.indexOf("::");
				if (i < 1 || i + 2 >= s.length) return null;
				return { provider: s.slice(0, i), model: s.slice(i + 2) };
			}
			function specToRouteValue(spec) {
				var s = String(spec || ""), i = s.indexOf("/");
				if (i < 1 || i + 1 >= s.length) return "";
				return s.slice(0, i) + "::" + s.slice(i + 1);
			}
			function routeOptions(currentVal, currentLabel) {
				var out = [], found = false;
				(allModels || []).forEach(function (m) {
					var v = m.provider + "::" + m.id;
					if (v === currentVal) found = true;
					out.push(e("option", { key: v, value: v }, (m.providerName || m.provider) + " / " + (m.name || m.id)));
				});
				if (currentVal && !found) out.unshift(e("option", { key: "__current", value: currentVal }, (currentLabel || currentVal) + "（当前配置，未在 DSH 模型列表）"));
				return out;
			}
			useEffect(function () {
				fetch("/api/context-inject/models", { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (j) { if (j && j.ok !== false) setMemProviders(j.providers || []); })
					.catch(function (x) { setMemMdlErr("模型目录不可用：" + String((x && x.message) || x)); });
			}, []);
			function saveMemRoute(p, m) {
				if (busy) return Promise.resolve();
				setBusy(true);
				return fetch("/api/memory/config", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ memoryLlmProvider: p || null, memoryLlmModel: m || null }),
				}).then(function (r) { return r.json(); }).then(function (s) {
					if (!s || !s.ok) setErr(new Error((s && s.error) || "config failed"));
					else setErr(null);
					return pull();
				}).catch(function (x) { setErr(x); }).finally(function () { setBusy(false); });
			}
			function onMemProviderChange(ev) {
				var p = (ev && ev.target && ev.target.value) || "";
				memPicked.current = true;
				setMemP(p);
				setMemM("");
				if (!p) saveMemRoute("", "");
			}
			function onMemModelChange(ev) {
				var m = (ev && ev.target && ev.target.value) || "";
				memPicked.current = true;
				setMemM(m);
				if (m) saveMemRoute(memP, m);
			}
			function savePairOverride(providerKey, modelKey, ev) {
				var r = parseRouteValue(ev && ev.target && ev.target.value);
				var patch = {};
				patch[providerKey] = r ? r.provider : null;
				patch[modelKey] = r ? r.model : null;
				applyConfig(patch);
			}
			function saveFallbackRoute(ev) {
				var r = parseRouteValue(ev && ev.target && ev.target.value);
				applyConfig({ auxFallbackRoutes: r ? [r.provider + "/" + r.model] : [] });
			}
			function memoryQuery(useRange, opts) {
				var o = opts || {};
				var q = [];
				if (sid) q.push("sessionId=" + encodeURIComponent(sid));
				q.push("range=" + encodeURIComponent(useRange || range));
				// 聚焦某个工作区/会话时向服务端下钻并放宽上限；未聚焦仍保持 200 条默认值。
				var focusReq = focus && /^(ws|sess):/.test(focus) ? focus : "";
				q.push("factLimit=" + (o.factLimit || (focusReq ? 500 : 200)));
				if (focusReq) q.push("focusScope=" + encodeURIComponent(focusReq));
				var days = Number(sinceDays) || 0;
				if (days > 0) {
					var cut = new Date();
					cut.setHours(0, 0, 0, 0);
					q.push("sinceTs=" + (cut.getTime() - (days - 1) * 86400000));
				}
				if (o.cursor) q.push("cursor=" + encodeURIComponent(o.cursor));
				return q.join("&");
			}
			function pull(nextRange) {
				var useRange = nextRange || range;
				return fetch("/api/memory/status?" + memoryQuery(useRange), { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (s) {
						setData(s); setErr(null);
						// 服务端可能因会话没有工作区/记录而回退到 all；跟随它，否则当前范围会渲染成空图。
						if (s && s.rangeEffective && s.rangeEffective !== useRange) setRange(s.rangeEffective);
						return s;
					})
					.catch(function (x) { setErr(x); return null; });
			}
			function loadOlder() {
				var gs = (data && data.graph && data.graph.stats) || {};
				if (!gs.focusScope || older.loading) return;
				var baseFacts = older.sig === listSig ? older.facts : [];
				var cursor = older.sig === listSig && older.cursor ? older.cursor : gs.nextCursor;
				if (!cursor) return;
				setOlder({ sig: listSig, facts: baseFacts, cursor: cursor, hasMore: !!gs.hasMore, pages: older.sig === listSig ? older.pages : 0, loading: true, err: null });
				fetch("/api/memory/status?" + memoryQuery(range, { cursor: cursor, factLimit: 500 }), { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (j) {
						if (!j || j.ok === false) throw new Error((j && (j.error || j.message)) || "加载失败");
						var st = (j.graph && j.graph.stats) || {};
						var add = ((j.graph && j.graph.nodes) || []).filter(function (n) { return n.kind === "fact"; });
						var seen = new Set(baseFacts.map(function (f) { return f.id; }));
						var merged = baseFacts.slice();
						add.forEach(function (f) { if (!seen.has(f.id)) { seen.add(f.id); merged.push(f); } });
						setOlder({ sig: listSig, facts: merged, cursor: st.nextCursor || null, hasMore: !!st.hasMore, pages: (older.sig === listSig ? older.pages : 0) + 1, loading: false, err: null });
					})
					.catch(function (x) {
						setOlder({ sig: listSig, facts: baseFacts, cursor: cursor, hasMore: !!gs.hasMore, pages: older.sig === listSig ? older.pages : 0, loading: false, err: x });
					});
			}
			// ---- 检索轨迹：列表/详情/导出/清空（后端已脱敏 + 单会话隔离） ----
			function loadTraces(more) {
				if (!sid) return;
				var sig = traceSig;
				var prev = tracesRef.current;
				var base = prev.sig === sig ? prev : { sig: sig, rows: [], cursor: null, hasMore: false, loading: false, err: null };
				if (base.loading || (more && !base.cursor)) return;
				setTraces({ sig: sig, rows: base.rows, cursor: base.cursor, hasMore: base.hasMore, loading: true, err: null });
				var q = ["sessionId=" + encodeURIComponent(sid), "limit=50"];
				if (traceTrigger) q.push("trigger=" + encodeURIComponent(traceTrigger));
				if (more && base.cursor) q.push("cursor=" + encodeURIComponent(base.cursor));
				fetch("/api/memory/traces?" + q.join("&"), { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (j) {
						if (!j || j.ok === false) throw new Error((j && (j.error || j.message)) || "轨迹加载失败");
						var seen = new Set(base.rows.map(function (x) { return x.id; }));
						var add = (j.traces || []).filter(function (x) { return !seen.has(x.id); });
						setTraces({ sig: sig, rows: base.rows.concat(add), cursor: j.nextCursor || null, hasMore: !!j.hasMore, loading: false, err: null });
					})
					.catch(function (x) {
						setTraces({ sig: sig, rows: base.rows, cursor: base.cursor, hasMore: base.hasMore, loading: false, err: x });
					});
			}
			function openTrace(id) {
				setTraceDetail(null); setTraceDetailErr(null);
				fetch("/api/memory/traces/" + encodeURIComponent(id), { headers: { "Content-Type": "application/json" } })
					.then(function (r) {
						// 宿主未匹配到路由时返回纯文本 "not found"；直接 r.json() 会把
						// 面板错误变成 `Unexpected token 'o'`。先读文本，给出可读原因。
						return r.text().then(function (t) {
							var j = null;
							try { j = JSON.parse(t); } catch (e) { /* 非 JSON */ }
							if (!j) {
								var why = r.status === 404 ? "接口未匹配（404）" : ("HTTP " + r.status);
								throw new Error(why + (t ? "：" + String(t).slice(0, 120) : ""));
							}
							return j;
						});
					})
					.then(function (j) {
						if (!j || j.ok === false) throw new Error((j && j.error) || "轨迹加载失败");
						if (!j.trace) throw new Error("轨迹不存在或已清理");
						setTraceDetail(j.trace);
					})
					.catch(function (x) { setTraceDetailErr(x); });
			}
			function clearTraceHistory() {
				if (!sid || traces.loading) return;
				fetch("/api/memory/traces/clear", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ sessionId: sid }),
				}).then(function (r) { return r.json(); }).then(function (j) {
					if (!j || !j.ok) throw new Error((j && j.error) || "清空失败");
					setTraceDetail(null);
					// 不要紧接着 loadTraces：tracesRef 还是旧行，合并会把刚清掉的轨迹又加回来。
					// 下一次 5s 轮询会从空状态重新拉取。
					setTraces({ sig: traceSig, rows: [], cursor: null, hasMore: false, loading: false, err: null });
				}).catch(function (x) { setTraceDetailErr(x); });
			}
			function exportTraceHistory() {
				if (!sid || typeof document === "undefined") return;
				var a = document.createElement("a");
				a.href = "/api/memory/traces/export?sessionId=" + encodeURIComponent(sid) + "&format=jsonl";
				a.download = "";
				document.body.appendChild(a); a.click(); a.remove();
			}
			function pullGraph() {
				if (tab !== "graph") return;
				var focusReq = focus && /^(ws|sess):/.test(focus) ? focus : "";
				var q = [];
				if (sid) q.push("sessionId=" + encodeURIComponent(sid));
				q.push("range=" + encodeURIComponent(range));
				q.push("factLimit=" + (focusReq ? 500 : 200));
				if (focusReq) q.push("focusScope=" + encodeURIComponent(focusReq));
				var days = Number(sinceDays) || 0;
				if (days > 0) {
					var cut = new Date();
					cut.setHours(0, 0, 0, 0);
					q.push("sinceTs=" + (cut.getTime() - (days - 1) * 86400000));
				}
				fetch("/api/memory/graph?" + q.join("&"), { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (j) {
						if (j && j.ok !== false && j.graph) setGraphData(j.graph);
					})
					.catch(function () { /* graph fetch failure is non-fatal */ });
			}
			useEffect(function () {
				setOlder({ sig: listSig, facts: [], cursor: null, hasMore: false, pages: 0, loading: false, err: null });
			}, [listSig]);
			// 会话或触发筛选变化：清空轨迹列表与详情，避免旧会话轨迹短暂串台。
			useEffect(function () {
				setTraceDetail(null); setTraceDetailErr(null);
				setTraces({ sig: traceSig, rows: [], cursor: null, hasMore: false, loading: false, err: null });
			}, [traceSig]);
			// 轨迹页可见时才轮询；切走立即停（与主状态轮询同口径）。
			useEffect(function () {
				if (tab !== "traces" || !sid) return;
				loadTraces(false);
				function tick() { if (typeof document !== "undefined" && document.hidden) return; loadTraces(false); }
				var iv = setInterval(tick, 5000);
				return function () { clearInterval(iv); };
			}, [tab, traceSig]);
			// 指标只在设置页拉一次；失败不影响其它区（metrics.json 可能尚未生成）。
			useEffect(function () {
				if (tab !== "settings") return;
				fetch("/api/memory/metrics", { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (j) { setMetrics(j && j.ok ? j.metrics : null); })
					.catch(function () { setMetrics(null); });
			}, [tab]);
			useEffect(function () {
				// 页面不可见时停轮询；切回来立即补一帧（5s 固定间隔在后台纯属浪费）
				function tick() { if (typeof document !== "undefined" && document.hidden) return; pull(); }
				function onVis() { if (!document.hidden) pull(); }
				var iv = setInterval(tick, 5000);
				pull();
				if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);
				return function () {
					clearInterval(iv);
					if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
				};
			}, [sid, range, focus, sinceDays]);
			useEffect(function () { setRange(sid ? "current" : "all"); setFocus(null); setSelected([]); }, [sid]);
			// 图谱 tab 激活时按需拉取独立端点；参数变化时重新拉取。
			useEffect(function () {
				if (tab === "graph") pullGraph();
			}, [tab, sid, range, focus, sinceDays]);
			// 图谱滚轮缩放：passive:false，避免 React 合成 wheel 不能 preventDefault。
			// 用 ref 取当前视口：平移后 k 不变，闭包里的旧 x/y 会让缩放把画面拽回旧位置。
			// 依赖 graphReady：首帧数据未到时不渲染 svg，只挂 [tab] 会让监听永远缺失。
			var hasGraph = !!graphData;
			useEffect(function () {
				var el = svgRef.current;
				if (!el || !el.addEventListener) return;
				function onWheel(ev) {
					ev.preventDefault();
					var vp = viewRef.current;
					var nk = Math.max(0.55, Math.min(2.4, vp.k * (ev.deltaY < 0 ? 1.12 : 0.9)));
					if (nk === vp.k) return;
					var nx = vp.x, ny = vp.y;
					try {
						var ctm = el.getScreenCTM && el.getScreenCTM();
						if (ctm && el.createSVGPoint) {
							var pt = el.createSVGPoint();
							pt.x = ev.clientX; pt.y = ev.clientY;
							var p = pt.matrixTransform(ctm.inverse());
							nx = p.x - (p.x - vp.x) * (nk / vp.k);
							ny = p.y - (p.y - vp.y) * (nk / vp.k);
						}
					} catch { /* keep center zoom */ }
					setViewport({ x: nx, y: ny, k: nk });
				}
				el.addEventListener("wheel", onWheel, { passive: false });
				return function () { el.removeEventListener("wheel", onWheel); };
			}, [tab, hasGraph]);
			// 按实际容器比例调整 viewBox（宽度固定 900，高度按容器高宽比换算）。
			// 不这么做时，宽扁容器会按高度缩放，14px 标签只剩约 5.5px。
			useEffect(function () {
				var el = wrapRef.current;
				if (!el || !el.getBoundingClientRect) return;
				function fit() {
					var r = el.getBoundingClientRect();
					if (!(r.width > 0) || !(r.height > 0)) return;
					var H = Math.max(280, Math.min(620, Math.round(900 * r.height / r.width)));
					setGraphBox(function (prev) { return (prev.w === 900 && Math.abs(prev.h - H) < 8) ? prev : { w: 900, h: H }; });
				}
				fit();
				var ro = null;
				if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(fit); ro.observe(el); }
				return function () { if (ro) ro.disconnect(); };
			}, [tab, hasGraph]);
			// 证据链懒加载：只在选中事实时请求，不把证据塞进 5s 轮询的状态响应。
			// 列表分页载入的旧事实不在首屏图谱里，也要能回查证据。
			useEffect(function () {
				if (!selected.length) { setEvData(null); setEvErr(null); return; }
				if (selected.length > 1) { setEvData(null); setEvErr(null); return; }
				var pool = ((graphData && graphData.nodes) || []).concat(older.facts || []);
				var node = pool.filter(function (x) { return x.id === selected[0]; })[0];
				if (!node || node.kind !== "fact") { setEvData(null); setEvErr(null); return; }
				var alive = true;
				setEvData(null); setEvErr(null);
				fetch("/api/memory/evidence?scope=" + encodeURIComponent(node.scope) + "&key=" + encodeURIComponent(node.key), { headers: { "Content-Type": "application/json" } })
					.then(function (r) { return r.json(); })
					.then(function (j) {
						if (!alive) return;
						if (j && j.ok) setEvData(j);
						else setEvErr(new Error((j && j.error) || "evidence-failed"));
					})
					.catch(function (x) { if (alive) setEvErr(x); });
				return function () { alive = false; };
			}, [selected, older.facts]);
			// 首次拿到快照 / 服务端路由变化时同步选择器；用户手动改过后不再覆盖。
			var memRouteP = data && data.llmRoute ? (data.llmRoute.provider || "") : "";
			var memRouteM = data && data.llmRoute ? (data.llmRoute.model || "") : "";
			useEffect(function () {
				if (memPicked.current) return;
				setMemP(memRouteP);
				setMemM(memRouteM);
			}, [memRouteP, memRouteM]);
			useEffect(function () { loadMemModels(memP); }, [memP]);
			function applyConfig(patch) {
				if (busy) return;
				setBusy(true);
				fetch("/api/memory/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch || {}) })
					.then(function (r) { return r.json(); })
					.then(function (s) {
						if (!s || !s.ok) setErr(new Error((s && s.error) || "config failed"));
						else setErr(null);
					})
					.catch(function (x) { setErr(x); })
					.then(function () { setBusy(false); pull(); });
			}
			function applyFlag(key, value) {
				var body = {}; body[key] = value;
				applyConfig(body);
			}
			if (!data) {
				return e("div", { className: "ci-root" },
					e("div", { className: "ci-hd" },
						e("span", { className: "ci-badge ci-off" }),
						e("div", null,
							e("div", { className: "ci-title" }, "外部记忆"),
							e("div", { className: "ci-sub" }, err ? ("读取失败：" + String(err.message || err)) : "读取中…")),
						e("button", { className: "ci-btn", style: { marginLeft: "auto" }, onClick: function () { pull(range); } }, "重试")));
			}
			var f = data.flags || {};
			var t = data.totals || {};
			var db = data.db || {};
			var co = data.consolidate || {};
			var coi = co.inflight || null;
			var col = co.last || null;
			var coManual = co.manualRoute || null;
			var coManText = (coManual && coManual.provider)
				? ("手动模型：" + coManual.provider + " / " + (coManual.model || "—"))
				: "手动模型：跟随编译/会话模型";
			var conext = co.next || null;
			var coIdleMin = Math.max(1, Math.round((Number(co.idleMs) || 900000) / 60000));
			var coReady = !!(f.enabled && f.llmEnabled);
			var coStage = coi ? ({ sweep: "核对文件", gather: "收集事件", llm: "模型考证", repair: "修复输出", apply: "写入结果" }[coi.stage] || "整理中") : "";
			var coSec = coi && Number(coi.startedAt) ? Math.max(0, Math.round((Date.now() - Number(coi.startedAt)) / 1000)) : null;
			var coNextAt = conext && Number(conext.nextAt) ? Number(conext.nextAt) : null;
			var coReasonText = {
				"no-route": "没有可用的模型路由（请在「编译模型」里指定）",
				"disabled": "记忆层或轮对编译未开启",
				"no-workspace": "找不到该会话的工作区",
				"llm-failed": "模型调用失败",
				"parse-failed": "模型输出未通过校验",
				"busy": "已有整理在运行",
				"error": "整理过程异常",
			};
			var coCountdown = !sid ? "打开具体会话后可手动整理"
				: (co.auto === false ? "自动整理已关闭（仍可手动）"
					: (!coNextAt ? "空闲时自动整理" : (coNextAt <= Date.now() ? "即将整理" : "约 " + Math.max(1, Math.round((coNextAt - Date.now()) / 60000)) + " 分钟后")));
			var coParts = [];
			if (col && col.ok) {
				if (col.invalidated) coParts.push(col.invalidated + " 条失效");
				if (col.superseded) coParts.push(col.superseded + " 条取代");
				if (col.merged) coParts.push(col.merged + " 条合并");
				if (col.added) coParts.push(col.added + " 条新增");
				if (col.skipped) coParts.push(col.skipped + " 条未通过校验");
				if (col.protected) coParts.push(col.protected + " 条约束受保护");
				if (!coParts.length) coParts.push("没有需要变更的事实");
			}
			var coLastText = col ? (col.ok
				? ("上次整理：" + coParts.join(" · ") + (col.ms != null ? " · " + (col.ms / 1000).toFixed(1) + "s" : "") + (col.model ? " · " + col.model : ""))
				: ("上次整理失败：" + (coReasonText[col.reason] || col.reason || "未知"))) : null;
			// ---- 文件巡检管家（Phase A）：开关、间隔、立即巡检与上次结果 ----
			var jn = data.janitor || {};
			var jlast = jn.last || null;
			var jinf = jn.inflight || null;
			var jReady = !!(f.enabled && f.llmEnabled && jn.enabled);
			var jIntervalMin = Math.max(1, Math.round((Number(jn.intervalMs) || 1800000) / 60000));
			// 环境变量/control.json 可能给非预设值（如 15 分钟）；保留当前值，避免下拉框显示空白。
			var jIntervalOpts = [10, 30, 60, 360, 1440];
			if (jIntervalOpts.indexOf(jIntervalMin) < 0) {
				jIntervalOpts.push(jIntervalMin);
				jIntervalOpts.sort(function (a, b) { return a - b; });
			}
			var jStage = jinf ? ({ collect: "收集候选", llm: "模型检查", apply: "写入结果" }[jinf.stage] || "巡检中") : "";
			var jSec = jinf && (jinf.startedAt || jinf.at) ? Math.max(0, Math.round((Date.now() - Number(jinf.startedAt || jinf.at)) / 1000)) : null;
			var manualRouteKey = routeValue(coManual);
			var janitorRouteKey = routeValue(jn.route);
			var fallbackSpecs = Array.isArray(data.auxFallbackRoutes) ? data.auxFallbackRoutes : [];
			var fallbackKey = fallbackSpecs.length ? specToRouteValue(fallbackSpecs[0]) : "";
			var jReasonText = {
				"no-candidates": "没有超过 24 小时未验证的文件事实",
				"disabled": "记忆层、轮对编译或文件巡检未开启",
				"no-route": "没有可用的模型路由",
				"no-workspace": "找不到该会话的工作区",
				"busy": "已有巡检在运行",
				"no-operations": "模型没有给出可执行操作",
				"llm-failed": "模型调用失败",
				"timeout": "模型调用超时",
				"parse-failed": "模型输出未通过校验",
			};
			var jOps = (jlast && jlast.ops) || null;
			// 自动巡检记在工作区最近会话名下：跨会话回退时标明来源，避免误以为是本会话刚跑过。
			var jFrom = jlast && jlast.fromSid ? ("（工作区会话 " + String(jlast.fromSid).slice(0, 8) + "）") : "";
			var jLastText = jlast ? (jlast.skipped
				? ("上次巡检" + jFrom + "：" + (jReasonText[jlast.reason] || jlast.reason || "跳过"))
				: (jlast.ok
					? ("上次巡检" + jFrom + "：刷新 " + (jOps ? (jOps.refresh || 0) : 0) + " · 失效 " + (jOps ? (jOps.forget || 0) : 0)
						+ " · 拒绝 " + (jOps ? (jOps.rejected || 0) : 0) + (jlast.facts ? (" · 候选 " + jlast.facts) : "")
						+ (jlast.ms != null ? " · " + (jlast.ms / 1000).toFixed(1) + "s" : "")
						+ (jlast.model && jlast.model.model ? " · " + jlast.model.model : ""))
					: ("上次巡检失败" + jFrom + "：" + (jReasonText[jlast.reason] || jlast.reason || "未知")))) : null;
			function janitorNow() {
				if (!sid || busy || jinf) return;
				setJanitorMsg(null);
				setBusy(true);
				fetch("/api/memory/janitor", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ sessionId: sid }),
				}).then(function (r) { return r.json(); }).then(function (j) {
					if (!j || !j.ok) throw new Error((j && j.error) || "触发失败");
					setJanitorMsg("已排队：2 秒内开始，完成后自动刷新");
					setTimeout(function () { pull(); }, 2500);
					setTimeout(function () { pull(); }, 9000);
				}).catch(function (x) { setJanitorMsg("触发失败：" + String((x && x.message) || x)); })
					.then(function () { setBusy(false); });
			}
			// ---- 只读诊断：向量层当前状态 + metrics.json 成功率 ----
			var mv = data.vector || null;
			var mtr = metrics || null;
			function rateOf(o) {
				return o && Number(o.total) > 0 ? Math.round(100 * Number(o.success || 0) / Number(o.total)) + "%" : "—";
			}
			function hitOf(o) {
				return o && Number(o.total) > 0 ? Math.round(100 * Number(o.hit || 0) / Number(o.total)) + "%" : "—";
			}
			function consolidateNow() {
				if (busy || coi || !sid) return;
				setBusy(true);
				fetch("/api/memory/consolidate", {
					method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ sessionId: sid }),
				}).then(function (r) { return r.json(); }).then(function (j) {
					if (!j || !j.ok) setErr(new Error((j && j.error) || "consolidate failed"));
					else setErr(null);
				}).catch(function (x) { setErr(x); }).then(function () {
					setBusy(false);
					setTimeout(function () { pull(); }, 800);
					setTimeout(function () { pull(); }, 3500);
				});
			}
			var lock = data.envLocked || {};
			var lockN = ["enabled", "llmEnabled", "injectCatalog"].filter(function (k) { return lock[k] === true; }).length;
			var armed = data.armed === true;
			// 三种真实状态：运行中（本进程已武装）/ 待重启（配置已开但启动时未加载）/ 未启用（已热停写或配置关闭）
			var st = !f.enabled ? "off" : (armed ? "on" : "pending");
			var stText = st === "on" ? "运行中" : st === "pending" ? "待重启" : "未启用";
			var banner = !armed && !f.enabled
				? "记忆层未启用：不写入、不注册工具、不注入目录。启用后需重启 dsh web。"
				: (!armed && f.enabled
					? "配置已启用，但当前进程启动时未加载记忆插件：重启 dsh web 后生效。"
					: (!f.enabled ? "已停止写入：不新增记录、不编译、不注入；memory_* 仍可读取既有记忆。重新开启即时恢复。" : null));
			var maxKind = 1;
			(data.kinds || []).forEach(function (k) { if (k.n > maxKind) maxKind = k.n; });
			var kindLabelOf = { command: "命令", tool_unknown: "工具调用", user_turn: "用户发言", user_answer: "用户回答", insight: "长期事实", file_state: "文件状态", error: "错误", search: "检索", job: "后台任务", audit: "审计", task: "任务", turn_card: "轮卡", turn_link: "轮关系" };
			function kpi(label, value, warn, title) {
				return e("div", { className: "mem-kpi" + (warn ? " mem-warn" : ""), title: title || null },
					e("b", null, value), e("span", null, label));
			}
			function flagRow(key, label, hint, on) {
				var locked = lock[MEM_LOCK[key]] === true;
				var dis = busy || locked;
				return e("div", { key: key, className: "mem-flag" },
					e("div", { className: "mem-flag-t" },
						e("div", { className: "ci-title", style: { fontSize: 12 } }, label),
						e("div", { className: "ci-sub" }, hint + (locked ? " · 由 " + MEM_ENV[key] + " 锁定" : ""))),
					e("div", {
						className: "ci-toggle" + (on ? " mem-on" : "") + (dis ? " mem-dis" : ""),
						role: "switch",
						"aria-checked": on === true,
						"aria-label": label,
						"aria-disabled": dis,
						tabIndex: dis ? -1 : 0,
						title: locked ? ("环境变量 " + MEM_ENV[key] + " 覆盖此开关，面板写入无效")
							: (busy ? "正在保存…" : "点击切换（运行时生效）"),
						onClick: function () { if (!dis) applyFlag(key, !on); },
						onKeyDown: function (ev) {
							if (dis) return;
							if (ev.key === "Enter" || ev.key === " " || ev.key === "Spacebar") {
								ev.preventDefault();
								applyFlag(key, !on);
							}
						},
					},
						e("span", { className: "ci-switch" }),
						e("span", { className: "mem-flag-state" }, locked ? "锁定" : (on ? "开" : "关"))));
			}
			// ---- 当前上下文与图谱视图 ----
			var cur = data.current || null;
			var curWs = (cur && cur.workspace) || null;
			var curSess = (cur && cur.session) || null;
			var curWsScope = curWs ? curWs.scope : null;
			var curSessScope = curSess ? curSess.scope : null;
			var graph = graphData || { nodes: [], edges: [], stats: {} };
			var olderFacts = older.sig === listSig ? older.facts : [];
			var visible = visibleMemoryGraph(graph, {
				range: range, type: type, status: status, query: query, focus: focus,
				curWsScope: curWsScope, curSessScope: curSessScope,
				extraFacts: tab === "list" ? olderFacts : [],
			});
			var factsVisible = visible.facts || [];
			var graphFactsVisible = visible.graphFacts || factsVisible;
			var selectedNode = null, focusNode = null;
			(graph.nodes || []).forEach(function (n) {
				if (selected.length === 1 && n.id === selected[0]) selectedNode = n;
				if (focus && n.scope === focus) focusNode = n;
			});
			if (!selectedNode && selected.length === 1) {
				selectedNode = olderFacts.filter(function (n) { return n.id === selected[0]; })[0] || null;
			}
			var factTypeText = { state: "状态", constraint: "约束", task: "任务", history: "历史", turn: "轮卡", relation: "轮关系" };
			function rangeSelect() {
				var opts = sid
					? [["current", "当前上下文"], ["workspace", "本工作区"], ["session", "本会话私有"], ["all", "全部"]]
					: [["all", "全部"]];
				return e("select", {
					className: "ci-sel", value: sid ? range : "all",
					"aria-label": "范围选择",
					title: "默认跟随当前选中的会话页；展开可看其他工作区",
					onChange: function (ev) {
						setFocus(null); setSelected([]);
						setRange((ev && ev.target && ev.target.value) || (sid ? "current" : "all"));
					},
				}, opts.map(function (o) { return e("option", { key: o[0], value: o[0] }, o[1]); }));
			}
			function typeSelect() {
				var opts = [["all", "全部类型"], ["turn", "轮卡"], ["relation", "轮关系"], ["constraint", "约束"], ["state", "状态"], ["task", "任务"], ["history", "历史"]];
				return e("select", { className: "ci-sel", value: type, "aria-label": "类型过滤", title: "按事实类型过滤",
					onChange: function (ev) { setType((ev && ev.target && ev.target.value) || "all"); } },
					opts.map(function (o) { return e("option", { key: o[0], value: o[0] }, o[1]); }));
			}
			function statusSelect() {
				var opts = [["active", "有效"], ["all", "全部状态"], ["stale", "已失效"], ["superseded", "被取代"]];
				return e("select", { className: "ci-sel", value: status, "aria-label": "状态过滤", title: "按生命周期状态过滤",
					onChange: function (ev) { setStatus((ev && ev.target && ev.target.value) || "active"); } },
					opts.map(function (o) { return e("option", { key: o[0], value: o[0] }, o[1]); }));
			}
			function timeSelect() {
				var opts = [["0", "全部时间"], ["7", "最近 7 天"], ["30", "最近 30 天"], ["90", "最近 90 天"]];
				return e("select", { className: "ci-sel", value: String(sinceDays || 0), "aria-label": "时间范围", title: "按事实更新时间过滤（只影响事实与最近记录，不改全库计数）",
					onChange: function (ev) { setSelected([]); setSinceDays(Number((ev && ev.target && ev.target.value) || 0) || 0); } },
					opts.map(function (o) { return e("option", { key: o[0], value: o[0] }, o[1]); }));
			}
			function focusChip() {
				if (!focus) return null;
				return e("span", { className: "mem-focus" },
					e("span", null, "聚焦 " + (focusNode ? memNodeLabel(focusNode) : memScope(focus))),
					e("button", { className: "mem-focus-x", "aria-label": "清除聚焦", title: "清除聚焦", onClick: function () { setFocus(null); } }, "×"));
			}
			function expandButton() {
				if (range !== "all") {
					return e("button", { className: "ci-btn", title: "显示其他工作区与会话",
						onClick: function () { setRange("all"); setFocus(null); } }, "展开全部");
				}
				if (sid) {
					return e("button", { className: "ci-btn", title: "回到当前会话上下文",
						onClick: function () { setRange("current"); setFocus(null); setSelected([]); } }, "回到当前");
				}
				return null;
			}
			function selectNode(n, ev) {
				if (!n) return;
				var ctrlKey = ev && (ev.ctrlKey || ev.metaKey);
				var shiftKey = ev && ev.shiftKey;
				if (ctrlKey) {
					// Toggle in multi-select
					var idx = selected.indexOf(n.id);
					if (idx >= 0) {
						setSelected(selected.filter(function (id) { return id !== n.id; }));
					} else {
						setSelected(selected.concat([n.id]));
					}
				} else if (shiftKey && selected.length > 0) {
					// Range select: add all nodes between last selected and current
					// For now, just add to selection (proper range requires layout order)
					if (selected.indexOf(n.id) < 0) {
						setSelected(selected.concat([n.id]));
					}
				} else {
					// Single select
					setSelected([n.id]);
				}
			}
			function openNodeInList(n) {
				if (!n) return;
				setTab("list");
				setSelected(n.id);
				var inCur = n.scope === curWsScope || n.scope === curSessScope;
				if (n.kind === "fact") {
					// 可见节点已满足当前过滤；只有从详情栏打开一个被过滤掉的事实时才放宽筛选。
					var seen = (visible.facts || []).some(function (f) { return f.id === n.id; });
					if (!seen) { setType("all"); setStatus("all"); setQuery(""); }
					if (!inCur) setRange("all");
					setFocus(null);
					return;
				}
				if (n.kind === "session" || n.kind === "workspace") {
					if (!inCur) setRange("all");
					setFocus(n.scope);
				}
			}
			function tabButton(id, label) {
				return e("button", { key: id, className: "mem-tab" + (tab === id ? " on" : ""), role: "tab", "aria-selected": tab === id, onClick: function () { setTab(id); } }, label);
			}
			function overviewStrip() {
				var gsOv = (data.graph && data.graph.stats) || (graphData && graphData.stats) || {};
				function loadedTypeCount(kind) {
					var n = 0;
					(graph.nodes || []).forEach(function (x) { if (x && x.kind === "fact" && x.factType === kind) n += 1; });
					return n;
				}
				var ovTurns = Number(gsOv.turnCards);
				if (!isFinite(ovTurns)) ovTurns = loadedTypeCount("turn");
				var ovLinks = Number(gsOv.turnLinks);
				if (!isFinite(ovLinks)) ovLinks = loadedTypeCount("relation");
				var ovInsights = Number(gsOv.insights);
				if (!isFinite(ovInsights)) ovInsights = (graph.nodes || []).filter(function (x) { return x && x.kind === "fact" && x.factType !== "turn" && x.factType !== "relation"; }).length;
				var ovCards = [
					["轮卡", ovTurns, "每轮一张 · 意图、动作与结果", "turn"],
					["轮关系", ovLinks, "相邻两轮 · 继续、纠正或取代", "relation"],
					["长期事实", ovInsights, "跨会话保留的偏好、约束与结论", "insight"],
					["错误记录", t.errors || 0, "当前标为活跃的错误记录", "error"]
				];
				return e("div", { className: "mem-overview", role: "group", "aria-label": "当前范围概览" },
					ovCards.map(function (c) {
						return e("div", { key: c[3], className: "mem-ov-card is-" + c[3] + (c[3] === "error" && c[1] > 0 ? " is-warn" : ""), title: c[2] },
							e("span", { className: "mem-ov-lab" }, e("i", { className: "mem-ov-dot", "aria-hidden": "true" }), c[0]),
							e("b", { className: "mem-ov-val" }, c[1]),
							e("span", { className: "mem-ov-sub" }, c[2]));
					}));
			}
			function memoryToolbar() {
				return e("div", { className: "mem-toolbar" },
					e("span", { className: "mem-toolbar-label" }, "范围"), rangeSelect(),
					e("span", { className: "mem-toolbar-label" }, "时间"), timeSelect(),
					e("span", { className: "mem-toolbar-label" }, "类型"), typeSelect(),
					e("span", { className: "mem-toolbar-label" }, "状态"), statusSelect(),
					e("input", { className: "ci-sel mem-search", type: "search", placeholder: "搜索摘要/键…", value: query,
						onChange: function (ev) { setQuery((ev && ev.target && ev.target.value) || ""); } }),
					focusChip(),
					e("span", { style: { flex: 1 } }),
					e("span", { className: "ci-sub" }, (tab === "list" ? factsVisible : graphFactsVisible).length + " 条记忆"),
					expandButton());
			}
			function factCard(f) {
				var cls = "mem-card mem-fact" + (f.status !== "active" ? " muted" : "") + (selected.indexOf(f.id) >= 0 ? " sel" : "");
				return e("div", { key: f.id, className: cls,
					onClick: function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); selectNode(f, ev); },
					onDoubleClick: function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); openNodeInList(f); } },
					e("div", { className: "mem-card-h" },
						e("span", { className: "mem-key" }, f.factType === "turn" ? ("轮 " + (f.turn != null ? f.turn : "?")) : (f.factType === "relation" ? ("轮关系 " + (f.prevTurn != null ? f.prevTurn + "→" + f.curTurn : "起→" + (f.curTurn != null ? f.curTurn : "?"))) : f.key)),
						e("span", { className: "mem-type " + (f.factType || "") }, factTypeText[f.factType] || f.factType || "?"),
						e("span", { className: "mem-prov" + (String(f.scope || "").indexOf("sess:") === 0 ? " private" : "") },
							String(f.scope || "").indexOf("sess:") === 0 ? "本会话私有" : "工作区共享"),
						e("span", { className: "mem-conf" + ((f.confidence || 0) < 0.6 ? " low" : "") }, "置信 " + Math.round((f.confidence || 0) * 100) + "%"),
						f.status !== "active" ? e("span", { className: "mem-st " + f.status }, f.status) : null),
					e("div", { className: "mem-summary" }, f.summary || "(无摘要)"),
					e("div", { className: "mem-meta", title: f.scope },
						(String(f.scope || "").indexOf("ws:") === 0 && f.originTitle ? ("来自「" + f.originTitle + "」 · ") : "")
						+ memAgo(f.updated_ts)));
			}
			function limitNotice(withPaging) {
				var gs = (withPaging ? (data && data.graph && data.graph.stats) : (graphData && graphData.stats)) || {};
				var same = older.sig === listSig;
				var extra = withPaging && same ? (older.facts || []).length : 0;
				var err = same ? older.err : null;
				if (!gs.truncated && extra === 0 && !err) return null;
				var shown = (Number(gs.facts) || 0) + extra;
				var total = Math.max(Number(gs.factTotal) || 0, shown);
				var win = Number(gs.sinceTs) > 0 ? "（当前时间窗内）" : "";
				// 分页状态以“已翻过页”的游标为准；否则沿用首页游标，避免翻到底后按钮重新出现。
				var paged = same && older.pages > 0;
				var cursor = paged ? older.cursor : gs.nextCursor;
				var more = paged ? older.hasMore : !!gs.hasMore;
				var showBtn = !!(withPaging && gs.focusScope && (older.loading || (more && cursor)));
				var msg = !gs.focusScope ? "点工作区或会话钻取可看全。"
					: (more ? (withPaging ? "可继续加载更早的事实。" : "切到列表可加载更早的事实。") : "已到最早一条。");
				return e("div", { className: "mem-limit", role: "status" },
					e("span", null, "已载入 " + shown + " / 共 " + total + " 条事实" + win
						+ (paged ? "（含更早 " + extra + " 条）" : "（单次上限 " + (gs.factLimit || 200) + "）")
						+ "；" + msg),
					showBtn ? e("button", {
						className: "ci-btn", disabled: !!older.loading,
						onClick: loadOlder,
					}, older.loading ? "加载中…" : "加载更早") : null,
					err ? e("span", { className: "ci-err" }, "加载失败：" + String((err && err.message) || err)) : null);
			}
			function graphBody() {
				if (err) {
					return e("div", { className: "ci-sec" },
						e("div", { className: "ci-err", role: "alert" }, "图谱加载失败：" + String(err.message || err)),
						e("button", { className: "ci-btn", onClick: function () { pull(); } }, "重试"));
				}
				if (!visible.nodes.length) {
					return e("div", {},
						limitNotice(),
						e("div", { className: "ci-sec" },
							e("div", { className: "mem-empty" }, "当前范围没有可画的节点。"),
							range !== "all" ? e("button", { className: "ci-btn", onClick: function () { setRange("all"); setFocus(null); } }, "展开全部") : null));
				}
				var lay = memoryGraphLayout(visible.nodes, visible.edges, graphBox.w, graphBox.h);
				var at = new Map(lay.nodes.map(function (n) { return [n.id, n]; }));
				// 节点标签的计数按当前可见事实算：状态/类型/搜索过滤后不应继续显示全量数字。
				var visFacts = new Map();
				(visible.graphFacts || factsVisible || []).forEach(function (f) { visFacts.set(f.scope, (visFacts.get(f.scope) || 0) + 1); });
				var activeId = selected.length === 1 ? selected[0] : hover;
			var activeSet = selected.length > 0 ? new Set(selected) : null;
				// 【v1.10.54 · 路径传播高亮】从选中节点沿边做 BFS，找出所有可达节点用于路径高亮。
				// 这样选中一个事实时，其来源会话与所属工作区都会被高亮，形成完整的来源链路。
				var pathSet = null;
				if (activeSet) {
					pathSet = new Set(activeSet);
					var queue = Array.from(activeSet);
					while (queue.length > 0) {
						var cur = queue.shift();
						visible.edges.forEach(function (ed) {
							var neighbor = ed.source === cur ? ed.target : (ed.target === cur ? ed.source : null);
							if (neighbor && !pathSet.has(neighbor)) {
								pathSet.add(neighbor);
								queue.push(neighbor);
							}
						});
					}
				}
				// roving focus：只看当前获得焦点的节点，按方向找“主轴最近、副轴最小”的邻居。
				function nodeAria(n) {
					if (n.kind === "workspace") return "工作区 " + (n.label || "") + "，" + (n.n || 0) + " 条记录";
					if (n.kind === "session") return "会话 " + (n.title || n.sid || "") + "，" + (n.n || 0) + " 条记录";
					return (n.summary || n.key) + "，" + (factTypeText[n.factType] || n.factType || "事实")
						+ "，" + (n.status || "") + "，置信 " + Math.round((Number(n.confidence) || 0) * 100) + "%";
				}
				function moveFocus(dx, dy) {
					if (typeof document === "undefined") return;
					var cur = document.activeElement && document.activeElement.getAttribute
						? document.activeElement.getAttribute("data-node") : null;
					var from = cur ? at.get(cur) : null;
					var best = null, bestScore = Infinity;
					lay.nodes.forEach(function (n) {
						if (!from) return;
						var ddx = n.x - from.x, ddy = n.y - from.y;
						var primary = ddx * dx + ddy * dy;
						if (primary <= 2) return;
						var score = primary + Math.abs(ddx * dy - ddy * dx) * 2.2;
						if (score < bestScore) { bestScore = score; best = n; }
					});
					if (!from) best = lay.nodes[0];
					if (!best) return;
					setKbId(best.id);
					var gs = svgRef.current && svgRef.current.querySelectorAll ? svgRef.current.querySelectorAll("g[data-node]") : [];
					for (var i = 0; i < gs.length; i++) {
						if (gs[i].getAttribute("data-node") === best.id) { try { gs[i].focus(); } catch (e) { /* ignore */ } break; }
					}
				}
				// 语义缩放 + 贪心避让：小图直接标事实摘要；大图放大到 1.25× 才标。
				// 工作区/会话标签永远优先，重叠时先隐藏事实标签，再按重要性保留。
				var showFactLabels = viewport.k >= 1.25 || graphFactsVisible.length <= 10;
				// 小图只标最可信的前 6 条事实，避免把画布变成文字墙；放大后全部参与避让。
				var factRank = new Map();
				graphFactsVisible.slice().sort(function (a, b) {
					return ((b.status === "active") - (a.status === "active")) || ((Number(b.confidence) || 0) - (Number(a.confidence) || 0));
				}).forEach(function (f, i) { factRank.set(f.id, i); });
				var labelBoxes = [];
				var labelText = new Map();
				function labelBox(n, text, size) {
					var w = 0;
					for (var i = 0; i < text.length; i++) w += (text.charCodeAt(i) > 255 ? 1 : 0.62) * size;
					var r = memNodeRadius(n);
					var baseY = n.y + r + (n.kind === "fact" ? 16 : 15);
					if (baseY + size * 0.3 > graphBox.h - 6) baseY = Math.max(size + 4, n.y - r - 8);
					var dx = 0;
					var left = n.x - w / 2;
					var right = n.x + w / 2;
					if (left < 6) dx = 6 - left;
					else if (right > graphBox.w - 6) dx = (graphBox.w - 6) - right;
					return {
						x1: left + dx - 2, x2: right + dx + 2,
						y1: baseY - size * 0.85 - 2, y2: baseY + size * 0.3 + 2,
						dx: dx, ty: baseY - n.y,
					};
				}
				function boxHit(a, b) {
					// 留 2 单位容差：字形上下留白本就不重叠，1px 级的框相交不该整条隐藏。
					var ix = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
					var iy = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
					return ix > 2 && iy > 2;
				}
				var labelCandidates = [];
				lay.nodes.forEach(function (n) {
					if (n.kind !== "fact") {
						var cnt = visFacts.get(n.scope) || 0;
						labelCandidates.push({ n: n, text: memNodeLabel(n) + (cnt ? " · " + cnt : ""), size: 14, pr: n.current ? 0.5 : 1 });
					} else if (selected.indexOf(n.id) >= 0 || hover === n.id) {
						labelCandidates.push({ n: n, text: memClip(n.summary || n.key, 16), size: 14, pr: 0 });
					} else if (showFactLabels) {
						var rank = factRank.has(n.id) ? factRank.get(n.id) : 99;
						if (viewport.k < 1.25 && rank >= 6) return;
						labelCandidates.push({ n: n, text: memClip(n.summary || n.key, 10), size: 14, pr: 2 + rank * 0.01 + (1 - (Number(n.confidence) || 0)) + (n.status !== "active" ? 1 : 0) });
					}
				});
				labelCandidates.sort(function (a, b) { return a.pr - b.pr || a.n.y - b.n.y; });
				labelCandidates.forEach(function (c) {
					var box = labelBox(c.n, c.text, c.size);
					if (labelBoxes.some(function (b) { return boxHit(box, b); })) return;
					labelBoxes.push(box);
					labelText.set(c.n.id, { text: c.text, size: c.size, fact: c.n.kind === "fact", dx: box.dx, ty: box.ty });
				});
				var edgeEls = visible.edges.map(function (ed, i) {
					var a = at.get(ed.source), b = at.get(ed.target);
					if (!a || !b) return null;
					var on = pathSet && (pathSet.has(ed.source) && pathSet.has(ed.target));
					return e("line", { key: "e" + i, className: "mem-edge " + ed.kind + (on ? " on" : ""), x1: a.x, y1: a.y, x2: b.x, y2: b.y });
				});
				var nodeEls = lay.nodes.map(function (n) {
					var r = memNodeRadius(n);
					var linked = !pathSet || pathSet.has(n.id);
					var cls = "mem-node " + n.kind
						+ (n.kind === "fact" ? " " + (n.factType || "unknown") : "")
						+ (n.status && n.status !== "active" ? " muted" : "")
						+ (n.current ? " current" : "")
						+ (selected.indexOf(n.id) >= 0 ? " sel" : "")
						+ (linked ? "" : " dim");
					return e("g", { key: n.id, className: cls, "data-node": n.id, transform: "translate(" + n.x + "," + n.y + ")",
							tabIndex: (kbId ? n.id === kbId : lay.nodes[0] && lay.nodes[0].id === n.id) ? 0 : -1,
							role: "button",
							"aria-label": nodeAria(n),
							"aria-pressed": selected.indexOf(n.id) >= 0 ? "true" : "false",
							"aria-current": n.current ? "true" : undefined,
							style: { cursor: "pointer" },
							onFocus: function () { setKbId(n.id); setHover(n.id); },
							onBlur: function () { setHover(null); },
							onKeyDown: function (ev) {
								if (ev.key === "Enter" || ev.key === " " || ev.key === "Spacebar") {
									ev.preventDefault();
									selectNode(n);
								} else if (ev.key === "Escape") {
									ev.preventDefault();
									setSelected([]);
								}
							},
						onClick: function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); selectNode(n, ev); },
						onDoubleClick: function (ev) { if (ev && ev.stopPropagation) ev.stopPropagation(); openNodeInList(n); },
						onMouseEnter: function () { setHover(n.id); }, onMouseLeave: function () { setHover(null); } },
						n.kind === "workspace"
							? e("rect", { x: -r, y: -r, width: r * 2, height: r * 2, rx: 5 })
							: e("circle", { r: r }),
						n.current ? e("circle", { r: r + 4, className: "mem-ring" }) : null,
						kbId === n.id ? e("circle", { r: r + 7, className: "mem-focus-ring" }) : null,
						(function () {
							var lab = labelText.get(n.id);
							if (!lab) return null;
							return e("text", { x: lab.dx, y: lab.ty, textAnchor: "middle",
								className: n.kind === "fact" ? "mem-fact-label" : "mem-node-label" }, lab.text);
						})(),
						e("title", null, n.kind === "fact" ? (n.summary || n.key) : (memNodeLabel(n) + (n.path ? ("\n" + n.path) : ""))));
				});
				function zoom(delta) {
					var k = Math.max(0.55, Math.min(2.4, viewport.k * delta));
					setViewport(Object.assign({}, viewport, { k: k }));
				}
				return e("div", {},
					limitNotice(),
					e("div", { className: "mem-graph-wrap", ref: wrapRef },
					e("svg", { ref: svgRef, className: "mem-graph", viewBox: "0 0 " + graphBox.w + " " + graphBox.h,
						role: "group",
						"aria-label": "记忆来源图谱：方向键遍历节点，Enter 打开详情，Esc 关闭详情",
						onKeyDown: function (ev) {
							var dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
							if (dir) { ev.preventDefault(); moveFocus(dir[0], dir[1]); }
							else if (ev.key === "Escape") { ev.preventDefault(); setSelected([]); }
						},
						onPointerDown: function (ev) {
							var t = ev.target;
							if (t && t.closest && t.closest("[data-node]")) return;
							var r = ev.currentTarget.getBoundingClientRect ? ev.currentTarget.getBoundingClientRect() : null;
							var s = r && r.width && r.height ? Math.min(r.width / graphBox.w, r.height / graphBox.h) : 1;
							// Ctrl/Shift + 拖拽 = 框选；否则 = 平移。
							if (ev.ctrlKey || ev.shiftKey || ev.button === 0) {
								var startX = (ev.clientX - (r ? r.left : 0)) / s;
								var startY = (ev.clientY - (r ? r.top : 0)) / s;
								boxRef.current = { x1: startX, y1: startY, x2: startX, y2: startY, s: s, r: r, ctrl: ev.ctrlKey, shift: ev.shiftKey };
								setBoxSelect({ x1: startX, y1: startY, x2: startX, y2: startY });
							} else {
								dragRef.current = { x: ev.clientX, y: ev.clientY, vx: viewport.x, vy: viewport.y, s: s > 0 ? s : 1 };
							}
							if (ev.currentTarget && ev.currentTarget.setPointerCapture) { try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ } }
						},
						onPointerMove: function (ev) {
							var b = boxRef.current;
							if (b) {
								var x2 = (ev.clientX - (b.r ? b.r.left : 0)) / b.s;
								var y2 = (ev.clientY - (b.r ? b.r.top : 0)) / b.s;
								setBoxSelect({ x1: b.x1, y1: b.y1, x2: x2, y2: y2 });
								return;
							}
							var d = dragRef.current;
							if (!d) return;
							setViewport(Object.assign({}, viewport, { x: d.vx + (ev.clientX - d.x) / d.s, y: d.vy + (ev.clientY - d.y) / d.s }));
						},
						onPointerUp: function (ev) {
							var b = boxRef.current;
							if (b) {
								// 框选结束：找出矩形内的节点并加入选择。
								var x1 = Math.min(b.x1, b.x2), x2 = Math.max(b.x1, b.x2);
								var y1 = Math.min(b.y1, b.y2), y2 = Math.max(b.y1, b.y2);
								// 太小的拖拽（<5px）视为点击空白，清空选择。
								if (Math.abs(x2 - x1) < 5 && Math.abs(y2 - y1) < 5) {
									if (!b.ctrl && !b.shift) setSelected([]);
								} else {
									var hit = lay.nodes.filter(function (n) {
										return n.x >= x1 && n.x <= x2 && n.y >= y1 && n.y <= y2;
									}).map(function (n) { return n.id; });
									if (hit.length > 0) {
										if (b.ctrl) {
											// Ctrl：追加/移除（已选的取消，未选的加入）
											var newSel = selected.slice();
											hit.forEach(function (id) {
												var idx = newSel.indexOf(id);
												if (idx >= 0) newSel.splice(idx, 1);
												else newSel.push(id);
											});
											setSelected(newSel);
										} else {
											setSelected(hit);
										}
									} else if (!b.ctrl && !b.shift) {
										setSelected([]);
									}
								}
								boxRef.current = null;
								setBoxSelect(null);
								return;
							}
							dragRef.current = null;
						},
						onPointerLeave: function () { dragRef.current = null; boxRef.current = null; setBoxSelect(null); } },
						e("g", { transform: "translate(" + viewport.x + "," + viewport.y + ") scale(" + viewport.k + ")" }, edgeEls, nodeEls,
						boxSelect ? e("rect", {
							x: Math.min(boxSelect.x1, boxSelect.x2),
							y: Math.min(boxSelect.y1, boxSelect.y2),
							width: Math.abs(boxSelect.x2 - boxSelect.x1),
							height: Math.abs(boxSelect.y2 - boxSelect.y1),
							className: "mem-box-select",
							fill: "rgba(100, 150, 255, 0.15)",
							stroke: "rgba(100, 150, 255, 0.6)",
							strokeWidth: 1,
							strokeDasharray: "4,2"
						}) : null)),
					e("div", { className: "mem-graph-tools" },
						e("button", { className: "ci-btn", "aria-label": "放大", onClick: function () { zoom(1.18); }, title: "放大" }, "+"),
						e("button", { className: "ci-btn", "aria-label": "缩小", onClick: function () { zoom(0.85); }, title: "缩小" }, "−"),
						e("button", { className: "ci-btn", "aria-label": "适配视图", onClick: function () { setViewport({ x: 0, y: 0, k: 1 }); }, title: "适配" }, "适配"),
						e("button", { className: "ci-btn" + (zen ? " on" : ""), "aria-label": zen ? "退出聚焦模式" : "进入聚焦模式", onClick: function () { setZen(!zen); }, title: "隐藏概览与图例，放大图谱" }, zen ? "退出聚焦" : "聚焦")),
					e("div", { className: "mem-legend" },
						e("span", null, e("i", { className: "mem-dot ws" }), "工作区"),
						e("span", null, e("i", { className: "mem-dot sess" }), "会话"),
						e("span", null, e("i", { className: "mem-dot fact constraint" }), "约束"),
						e("span", null, e("i", { className: "mem-dot fact state" }), "状态"),
						e("span", null, e("i", { className: "mem-dot fact task" }), "任务"),
						e("span", null, e("i", { className: "mem-dot fact history" }), "历史"),
						e("span", null, e("i", { className: "mem-dot fact turn" }), "轮卡"),
						e("span", null, e("i", { className: "mem-dot fact relation" }), "轮关系"),
						e("span", null, e("i", { className: "mem-line shared" }), "共享"),
						e("span", null, e("i", { className: "mem-line origin" }), "来源"),
						e("span", null, e("i", { className: "mem-line private" }), "私有"),
						e("span", null, e("i", { className: "mem-line member" }), "成员"),
						e("span", null, e("i", { className: "mem-line turn" }), "轮关系边"),
						e("span", { className: "ci-sub" }, "点/方向键=详情 · 双击=聚焦 · 滚轮缩放标签"))));
			}
			function listBody() {
				if (err) {
					return e("div", { className: "ci-sec" },
						e("div", { className: "ci-err", role: "alert" }, "列表加载失败：" + String(err.message || err)),
						e("button", { className: "ci-btn", onClick: function () { pull(); } }, "重试"));
				}
				var groups = new Map();
				factsVisible.forEach(function (f) {
					if (!groups.has(f.scope)) groups.set(f.scope, []);
					groups.get(f.scope).push(f);
				});
				var order = Array.from(groups.keys()).sort(function (a, b) {
					var sa = groups.get(a)[0], sb = groups.get(b)[0];
					var ca = (a === curSessScope ? 2 : 0) + (a === curWsScope ? 1 : 0);
					var cb = (b === curSessScope ? 2 : 0) + (b === curWsScope ? 1 : 0);
					return (cb - ca) || ((sb.updated_ts || 0) - (sa.updated_ts || 0));
				});
				var sections = order.map(function (scope) {
					var list = groups.get(scope);
					return e("div", { key: scope, className: "ci-sec" },
						e("div", { className: "ci-sech" }, list[0].scopeLabel || memScope(scope), e("span", { className: "ci-sub" }, list.length + " 条")),
						list.map(factCard));
				});
				var recs = (data.recent || []).filter(function (r) { return r.kind !== "insight"; });
				return e("div", {},
					limitNotice(true),
					factsVisible.length ? sections : e("div", { className: "ci-sec" },
						e("div", { className: "mem-empty" }, "当前范围没有洞察。"),
						range !== "all" ? e("button", { className: "ci-btn", onClick: function () { setRange("all"); setFocus(null); } }, "展开全部") : null),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "最近记录", e("span", { className: "ci-sub" }, recs.length + " 条")),
						recs.length ? e("div", { className: "mem-recent" },
							e("div", { className: "mem-row mem-head" },
								e("span", null, "类型"), e("span", null, "键"), e("span", { className: "mem-scope" }, "作用域"),
								e("span", null, "状态"), e("span", { style: { textAlign: "right" } }, "更新")),
							recs.map(function (r, i) {
								return e("div", { key: i, className: "mem-row" },
									e("span", null, r.kind),
									e("span", { className: "k", title: r.key }, r.key),
									e("span", { className: "mem-scope", title: r.scope }, r.scopeLabel || memScope(r.scope)),
									e("span", { className: "mem-st " + r.status }, r.status),
									e("span", { className: "mem-time" }, memAgo(r.updated_ts)));
							})) : e("div", { className: "mem-empty" }, "—")));
			}
			// ---- 轨迹页：当前会话的检索轨迹（Phase 4） ----
			var TRACE_TRIGGER_TEXT = { tool: "工具", ls: "目录", recall: "召回", inject: "注入", handover: "交接" };
			function traceRow(t) {
				var on = traceDetail && traceDetail.id === t.id;
				return e("div", {
					key: t.id, className: "mem-trace" + (on ? " on" : ""), role: "button", tabIndex: 0,
					"aria-pressed": !!on, title: t.preview || t.uri || "",
					onClick: function () { openTrace(t.id); },
					onKeyDown: function (ev) {
						if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openTrace(t.id); }
					},
				},
					e("span", { className: "t" }, memAgo(t.ts)),
					e("span", { className: "mem-trigger " + (t.trigger || "") }, TRACE_TRIGGER_TEXT[t.trigger] || t.trigger || "?"),
					e("span", { className: "q" }, t.preview || (t.uri ? t.uri : "(无查询文本)")),
					e("span", { className: "t mode" }, t.mode || "—"),
					e("span", { className: "n cand" }, (t.selTotal || 0) + "/" + (t.candTotal || 0)),
					e("span", { className: "n ms" }, t.ms != null ? (Number(t.ms).toFixed(1) + "ms") : "—"));
			}
			function traceDetailBody() {
				if (traceDetailErr) return e("div", { className: "ci-err", style: { marginTop: 8 } }, "轨迹详情加载失败：" + String((traceDetailErr && traceDetailErr.message) || traceDetailErr));
				if (!traceDetail) return e("div", { className: "ci-sub", style: { marginTop: 8 } }, "点一条轨迹查看阶段、候选与选中。");
				var tr = traceDetail;
				return e("div", { className: "mem-trace-detail" },
					e("div", { className: "ci-sech" }, "轨迹 #" + tr.id, e("span", { className: "ci-sub" }, tr.ref || "")),
					detailRow("时间", new Date(tr.ts).toLocaleString()),
					detailRow("触发", TRACE_TRIGGER_TEXT[tr.trigger] || tr.trigger || "—"),
					detailRow("模式", tr.mode || "—"),
					detailRow("耗时", tr.ms != null ? (Number(tr.ms).toFixed(2) + " ms") : "—"),
					detailRow("候选 → 选中", (tr.candTotal || 0) + " → " + (tr.selTotal || 0)),
					detailRow("工作区", tr.workspace || "—"),
					tr.truncated ? e("div", { className: "ci-sub", style: { marginTop: 4 } }, "详情已裁剪（标记 " + tr.truncated + "）：候选/选中/阶段超出单条上限。") : null,
					tr.uri ? e("div", { className: "ci-sub", style: { marginTop: 6, wordBreak: "break-all" } }, "URI ", e("span", { className: "mem-uri" }, tr.uri)) : null,
					tr.query && tr.query.text
						? e("div", { className: "ci-sub", style: { marginTop: 6 } },
							"查询（已脱敏 · " + (tr.query.len || 0) + " 字 · hash " + (tr.query.hash || "—") + "）",
							e("pre", { className: "mem-code" }, tr.query.text))
						: e("div", { className: "ci-sub", style: { marginTop: 6 } }, "查询文本未记录（DSH_MEMORY_TRACE_TEXT=0）"),
					(tr.widened && tr.widened.length) ? e("div", { className: "ci-sub", style: { marginTop: 6 } }, "回退：" + tr.widened.join(" → ")) : null,
					(tr.steps && tr.steps.length)
						? e("div", null,
							e("div", { className: "mem-detail-sub" }, "阶段 · " + tr.steps.length),
							tr.steps.map(function (s, i) {
								return e("div", { key: i, className: "mem-stage-row" },
									e("span", null, s.stage || "—"),
									e("span", null, s.n != null ? s.n : "—"),
									e("span", null, s.ms != null ? (s.ms + " ms") : "—"),
									e("span", { className: "why", title: s.why || s.uri || "" }, s.why || s.uri || ""));
							}))
						: null,
					(tr.selected && tr.selected.length)
						? e("div", null,
							e("div", { className: "mem-detail-sub" }, "选中 · 显示 " + tr.selected.length + " / 共 " + (tr.selTotal || 0)),
							e("pre", { className: "mem-code" }, tr.selected.map(function (c) {
								return "#" + (c.rank != null ? c.rank : "?") + "  " + (c.kind || "") + (c.why ? ("  [" + c.why + "]") : "") + "  " + (c.uri || "");
							}).join("\n")))
						: null,
					(tr.candidates && tr.candidates.length)
						? e("div", null,
							e("div", { className: "mem-detail-sub" }, "候选 · 显示 " + tr.candidates.length + " / 共 " + (tr.candTotal || 0)),
							e("pre", { className: "mem-code" }, tr.candidates.map(function (c) {
								return "#" + (c.rank != null ? c.rank : "?") + "  " + (c.kind || "") + "  " + (c.src || "") + (c.score != null ? ("  " + c.score) : "") + (c.why ? ("  [" + c.why + "]") : "") + "  " + (c.uri || "");
							}).join("\n")))
						: null,
					tr.error ? e("div", { className: "ci-err", style: { marginTop: 6 } }, "错误：" + tr.error) : null);
			}
			function tracesBody() {
				if (!sid) {
					return e("div", { className: "ci-sec" },
						e("div", { className: "mem-empty" }, "打开具体会话后查看检索轨迹。"));
				}
				return e("div", {},
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "检索轨迹", e("span", { className: "ci-sub" }, traces.rows.length + " 条" + (traces.hasMore ? "（还有更早）" : ""))),
						e("div", { className: "ci-sub", style: { marginBottom: 6 } },
							"记录检索入口、阶段、候选与选中（查询已脱敏）；只在当前会话内查看，导出 JSONL 会二次脱敏。"),
						e("div", { className: "mem-toolbar" },
							e("span", { className: "mem-toolbar-label" }, "触发"),
							e("select", {
								className: "ci-sel", value: traceTrigger,
								onChange: function (ev) { setTraceTrigger((ev && ev.target && ev.target.value) || ""); },
							},
								e("option", { value: "" }, "全部"),
								["tool", "ls", "recall", "inject", "handover"].map(function (k) {
									return e("option", { key: k, value: k }, TRACE_TRIGGER_TEXT[k]);
								})),
							e("button", { className: "ci-btn", disabled: traces.loading, onClick: function () { loadTraces(false); } },
								traces.loading ? "加载中…" : "刷新"),
							e("button", { className: "ci-btn", disabled: !traces.rows.length, onClick: exportTraceHistory, title: "下载当前会话 JSONL" }, "导出"),
							e("button", { className: "ci-btn", disabled: !traces.rows.length || traces.loading, onClick: clearTraceHistory, title: "只清空本会话轨迹" }, "清空"),
							e("span", { style: { flex: 1 } }),
							e("span", { className: "ci-sub" }, traces.rows.length + " 条")),
						traces.err ? e("div", { className: "ci-err" }, "轨迹加载失败：" + String((traces.err && traces.err.message) || traces.err)) : null,
						!traces.rows.length && !traces.loading
							? e("div", { className: "mem-empty" }, "还没有轨迹。发出一次检索/注入后点「刷新」。")
							: e("div", { className: "mem-trace-list" }, traces.rows.map(traceRow)),
						traces.hasMore ? e("button", {
							className: "ci-btn", style: { marginTop: 6 }, disabled: traces.loading,
							onClick: function () { loadTraces(true); },
						}, traces.loading ? "加载中…" : "加载更早") : null),
					traceDetailBody());
			}
			function detailRow(k, v) {
				return e("div", { className: "mem-detail-row" }, e("span", null, k), e("b", null, v));
			}
			function evidenceBody() {
				if (evErr) return e("div", { className: "ci-sub" }, "证据加载失败：" + String((evErr && evErr.message) || evErr));
				if (!evData) return e("div", { className: "ci-sub" }, "证据加载中…");
				var list = evData.evidence || [];
				if (!list.length) return e("div", { className: "ci-sub" }, "没有可回查的事件证据。");
				return e("div", { className: "mem-evs" }, list.map(function (x, i) {
					return e("details", { key: x.id || i, className: "mem-ev" },
						e("summary", null,
							e("span", { className: "mem-ev-k" }, x.kind || "ref"),
							e("span", { className: "mem-ev-c", title: x.content || "" }, x.content || "—"),
							e("span", { className: "mem-ev-t" }, memAgo(x.ts))),
						e("div", { className: "mem-ev-meta" },
							(x.sessionTitle ? ("来源会话：" + x.sessionTitle) : (x.sid ? ("会话 " + String(x.sid).slice(0, 8)) : "无会话来源"))
							+ (x.seq != null ? (" · seq " + x.seq) : "")),
						x.raw ? e("pre", { className: "mem-ev-raw" }, x.raw) : null);
				}));
			}
			function railBody() {
				// 多选：显示摘要而非单个节点详情。
				if (selected.length > 1) {
					var close = e("button", { className: "ci-btn", style: { marginLeft: "auto", padding: "2px 9px" }, "aria-label": "清除选择", onClick: function () { setSelected([]); } }, "清除");
					var allNodes = (graphData && graphData.nodes) || [];
					var selNodes = allNodes.filter(function (n) { return selected.indexOf(n.id) >= 0; });
					var byKind = { workspace: 0, session: 0, fact: 0 };
					selNodes.forEach(function (n) { byKind[n.kind] = (byKind[n.kind] || 0) + 1; });
					return e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "多选摘要", close),
						e("div", { className: "ci-sub" }, "已选 " + selected.length + " 个节点"),
						e("div", { className: "mem-detail-row" }, e("span", null, "工作区"), e("b", null, byKind.workspace || 0)),
						e("div", { className: "mem-detail-row" }, e("span", null, "会话"), e("b", null, byKind.session || 0)),
						e("div", { className: "mem-detail-row" }, e("span", null, "记忆"), e("b", null, byKind.fact || 0)),
						e("div", { className: "ci-sub", style: { marginTop: 8 } }, "Ctrl+点击=追加/取消 · 拖拽空白=框选"));
				}
				if (selectedNode) {
					var n = selectedNode;
					var close = e("button", { className: "ci-btn", style: { marginLeft: "auto", padding: "2px 9px" }, onClick: function () { setSelected([]); } }, "关闭");
					if (n.kind === "fact") {
						return e("div", { className: "ci-sec" },
							e("div", { className: "ci-sech" }, "记忆详情", close),
							e("div", { className: "mem-key" }, n.key),
							e("div", { className: "mem-summary", style: { marginBottom: 8 } }, n.summary || "(无摘要)"),
							detailRow("记录类型", factTypeText[n.factType] || n.factType || "—"),
							n.factType === "turn" ? detailRow("轮次 / 动作 / 未决", (n.turn != null ? n.turn : "?") + " / " + (n.actions || 0) + " / " + (n.open || 0)) : null,
							n.factType === "relation" ? detailRow("关系 / 轮次", (n.relation || "?") + " / " + (n.prevTurn != null ? n.prevTurn : "起") + "→" + (n.curTurn != null ? n.curTurn : "?")) : null,
							detailRow("生命周期", n.status || "—"),
							detailRow("置信", Math.round((n.confidence || 0) * 100) + "%"),
							detailRow("范围", n.scopeLabel || memScope(n.scope)),
							detailRow("来源会话", n.originTitle || "—"),
							detailRow("更新", memAgo(n.updated_ts)),
							detailRow("模型", n.model || "—"),
							e("div", { className: "mem-detail-sub" }, "证据链 · " + (n.evidence || 0) + " 条"),
							evidenceBody(),
							e("div", { className: "mem-detail-actions" },
								e("button", { className: "ci-btn", onClick: function () { openNodeInList(n); } }, "在列表中查看"),
								n.originSid ? e("button", { className: "ci-btn", onClick: function () { setFocus("sess:" + n.originSid); setTab("list"); } }, "只看来源会话") : null));
					}
					if (n.kind === "workspace") {
						var sessN = (graph.nodes || []).filter(function (x) { return x.kind === "session" && x.workspaceScope === n.scope; }).length;
						return e("div", { className: "ci-sec" },
							e("div", { className: "ci-sech" }, "工作区详情", close),
							e("div", { className: "ci-title" }, n.label || "工作区", n.current ? e("span", { className: "mem-cur" }, "当前") : null),
							e("div", { className: "ci-sub", style: { wordBreak: "break-all" } }, n.path || n.scope),
							detailRow("记录", n.n || 0),
							detailRow("洞察", (n.facts || 0) + (Number(n.factTotal) > (n.facts || 0) ? (" / " + n.factTotal) : "")),
							detailRow("会话", sessN),
							e("div", { className: "mem-detail-actions" },
								e("button", { className: "ci-btn", onClick: function () { setFocus(n.scope); setTab("list"); } }, "只看此工作区"),
								n.current ? null : e("button", { className: "ci-btn", onClick: function () { setRange("all"); }, title: "展开全部后才能聚焦其他工作区" }, "展开全部")));
					}
					return e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "会话详情", close),
						e("div", { className: "ci-title" }, n.title || ("会话 " + String(n.sid || "").slice(0, 8)), n.current ? e("span", { className: "mem-cur" }, "当前") : null),
						e("div", { className: "ci-sub" }, n.workspace ? ("工作区 " + n.workspace) : "未定位工作区"),
						detailRow("记录", n.n || 0),
						detailRow("私有洞察", (n.facts || 0) + (Number(n.factTotal) > (n.facts || 0) ? (" / " + n.factTotal) : "")),
						detailRow("来源洞察", n.originFacts || 0),
						e("div", { className: "mem-detail-actions" },
							e("button", { className: "ci-btn", onClick: function () { setFocus(n.scope); setTab("list"); } }, "只看此会话"),
							e("button", { className: "ci-btn", onClick: function () { setSelected([]); } }, "返回概览")));
				}
				return e("div", { className: "ci-sec" },
					e("div", { className: "ci-sech" }, "当前上下文"),
					curWs ? e("div", { className: "mem-detail-row" }, e("span", null, "工作区"), e("b", null, curWs.title)) : null,
					curSess ? e("div", { className: "mem-detail-row" }, e("span", null, "会话"), e("b", null, curSess.title || curSess.scope)) : null,
					e("div", { className: "mem-detail-row" }, e("span", null, "上下文记录"), e("b", null, cur ? cur.records : 0)),
					e("div", { className: "mem-detail-row" }, e("span", null, "上下文有效洞察"), e("b", null, cur ? cur.insights : 0)),
					e("div", { className: "mem-detail-row" }, e("span", null, "本会话私有记录"), e("b", null, curSess ? curSess.records : 0)),
					e("div", { className: "ci-sub", style: { marginTop: 8 } }, "默认跟随当前选中的会话页显示；点「展开全部」查看其他工作区。"),
					e("div", { className: "mem-legend", style: { marginTop: 10 } },
						e("span", null, e("i", { className: "mem-dot ws" }), "工作区"),
						e("span", null, e("i", { className: "mem-dot sess" }), "会话"),
						e("span", null, e("i", { className: "mem-dot fact constraint" }), "约束"),
						e("span", null, e("i", { className: "mem-dot fact state" }), "状态")),
					data.session ? InjectionReceipt(data.session.injection) : null);
			}
			function settingsBody() {
				return e("div", {},
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "全库概览"),
						e("div", { className: "mem-kpis" },
							kpi("活跃记录", t.active || 0, false, "包含事件镜像、轮卡与长期事实；另有已解决 " + (t.resolved || 0) + " 条"),
							kpi("长期事实", (data.kinds || []).reduce(function (n, k) { return n + (k.kind === "insight" ? Number(k.n) || 0 : 0); }, 0) || t.insights || 0, false, "仍为 active 的长期事实（insight）"),
							kpi("工作区", t.workspaces || 0, false, "按 cwd 共享的 ws:* 作用域数"),
							kpi("待处理错误", t.errors || 0, (t.errors || 0) > 0, "status=active 的 error 记录"))),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "开关"),
						flagRow("memoryEnabled", "记忆层", "记录轮卡、关系与长期事实，并向模型提供 memory_* 工具", f.enabled),
						flagRow("memoryLlmEnabled", "轮对编译", "每轮结束后用模型整理这一轮与前一轮的轮卡、关系（模型见下方「编译模型」）", f.llmEnabled),
						flagRow("memoryInjectCatalog", "目录注入", "新会话开始时先给模型一份已有记忆的索引，需要细节时再检索", f.injectCatalog),
						flagRow("memoryHandoff", "会话交接", "每轮结束写一张交接卡；同工作区的新会话首次可接着上次继续", f.handoff),
						flagRow("memoryConsolidateAuto", "长期事实自动整理", "空闲 " + coIdleMin + " 分钟后合并重复、标记失效；不影响轮卡与轮关系", f.consolidateAuto),
						e("div", { className: "ci-sub", style: { marginTop: 6 } }, "已武装进程内，未被环境变量锁定的开关即时生效；启动时未加载记忆层则需重启。环境变量（DSH_MEMORY / DSH_MEMORY_LLM / DSH_MEMORY_INJECT / DSH_MEMORY_HANDOFF / DSH_MEMORY_CONSOLIDATE）优先级高于此面板。")),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "长期事实整理"),
						e("div", { className: "ci-sub", style: { marginBottom: 6 } }, "面向旧版长期事实：核对目录重置、失效旧状态与合并重复内容。轮卡与轮关系不会被整理或删除；约束（端口/规则/偏好）受保护。"),
						e("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" } },
							e("button", {
								className: "ci-btn", disabled: busy || !!coi || !sid || !coReady,
								title: !coReady ? "需先开启「记忆层」与「轮对编译」"
									: (!sid ? "打开具体会话后可手动整理" : (coi ? ("整理中：" + coStage) : "立即执行一次整理")),
								onClick: consolidateNow,
							}, coi ? ("整理中 " + (coSec != null ? coSec + "s" : "") + " · " + coStage) : "立即整理"),
							e("span", { className: "ci-sub" }, coCountdown)),
						coReady ? null : e("div", { className: "ci-sub", style: { marginTop: 6 } }, "需先开启「记忆层」与「轮对编译」"),
						e("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 } },
							e("span", { className: "ci-sub" }, "手动整理模型"),
							e("select", {
								className: "ci-sel", value: manualRouteKey, disabled: busy,
								title: "长期事实手动整理（立即整理）使用的模型；选项来自 DSH 已注册模型",
								onChange: function (ev) { savePairOverride("memoryConsolidateManualProvider", "memoryConsolidateManualModel", ev); },
							},
								e("option", { value: "" }, "跟随最近编译模型"),
								routeOptions(manualRouteKey, coManText)),
							e("span", { className: "ci-sub" }, "仅「立即整理」使用，自动整理不用")),
						e("div", { className: "ci-sub", style: { marginTop: 6 } }, "可选模型来自 DSH 当前注册的 provider / model；留空时沿用最近一次成功编译的模型。"),
						coLastText ? e("div", { className: "ci-sub", style: { marginTop: 6 } }, coLastText) : null),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "编译模型"),
						e("div", { className: "ci-sub", style: { marginBottom: 6 } }, "轮对编译使用的模型；留空 = 跟随当前会话模型。"),
						(memMdlErr ? e("div", { className: "ci-err" }, "⚠ " + memMdlErr) : null),
						e("div", { style: { display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" } },
							e("select", { className: "ci-sel", value: memP, disabled: busy, onChange: onMemProviderChange,
								title: "轮对编译用 provider；「跟随会话模型」= 清除覆盖" },
								e("option", { value: "" }, "跟随会话模型"),
								memProviders.map(function (p) { return e("option", { key: p.id, value: p.id }, (p.name || p.id)); })),
							e("select", { className: "ci-sel", value: memM, disabled: busy || !memP, onChange: onMemModelChange,
								title: "选定即保存 provider/model 成对覆盖；清除 provider 即恢复跟随会话" },
								e("option", { value: "" }, memP ? "选择模型…" : "—"),
								memModels.map(function (m) { return e("option", { key: m.id, value: m.id }, (m.name || m.id)); }))),
						e("div", { className: "ci-sub", style: { marginTop: 6 } },
							(data.llmRoute && data.llmRoute.provider)
								? "当前覆盖：" + data.llmRoute.provider + " / " + (data.llmRoute.model || "—")
								: "当前：跟随会话模型（每轮重新读取 control.json）"),
						e("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 } },
							e("span", { className: "ci-sub" }, "备用模型"),
							e("select", {
								className: "ci-sel", value: fallbackKey, disabled: busy,
								title: "主模型暂不可用时换用的模型；选项来自 DSH 已注册模型；不设置则不换路",
								onChange: saveFallbackRoute,
							},
								e("option", { value: "" }, "不换路（仅重试主模型）"),
								routeOptions(fallbackKey, fallbackKey.replace("::", " / "))),
							e("span", { className: "ci-sub" }, "仅在主模型不可用时换路"))),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "文件巡检（高级）"),
						e("div", { className: "ci-sub", style: { marginBottom: 6 } },
							"仅针对旧版文件状态事实：每 " + jIntervalMin + " 分钟选出超过 24 小时未验证的条目（每次最多 10 条），由轻量模型检查后刷新或标记失效；写入前会重新核对文件是否存在。与每会话首步的固定规则巡检互补。"),
						flagRow("memoryJanitorEnabled", "文件巡检管家", "LLM 驱动的定期巡检；默认关", jn.enabled),
						e("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 } },
							e("span", { className: "ci-sub" }, "间隔"),
							e("select", {
								className: "ci-sel", value: String(jIntervalMin), disabled: busy || lock.janitorEnabled,
								title: "巡检间隔（分钟）；也可用 DSH_MEMORY_JANITOR_INTERVAL_MS 覆盖",
								onChange: function (ev) {
									var n = Number(ev && ev.target && ev.target.value);
									if (Number.isFinite(n) && n > 0) applyConfig({ memoryJanitorIntervalMs: n * 60000 });
								},
							}, jIntervalOpts.map(function (n, i) {
								return e("option", { key: i, value: String(n) }, n < 60 ? (n + " 分钟") : (n / 60 + " 小时"));
							})),
							e("button", {
								className: "ci-btn",
								disabled: busy || !sid || !jReady || !!jinf,
								title: !sid ? "打开具体会话后可立即巡检"
									: (!jReady ? "需先开启记忆层、轮对编译与文件巡检"
										: (jinf ? ("巡检进行中：" + jStage) : "立即执行一次巡检")),
								onClick: janitorNow,
							}, jinf ? ("巡检中 " + (jSec != null ? jSec + "s" : "") + " · " + jStage) : "立即巡检"),
							e("span", { className: "ci-sub" }, "巡检模型"),
							e("select", {
								className: "ci-sel", value: janitorRouteKey, disabled: busy,
								title: "文件巡检管家使用的模型；选项来自 DSH 已注册模型",
								onChange: function (ev) { savePairOverride("memoryJanitorProvider", "memoryJanitorModel", ev); },
							},
								e("option", { value: "" }, "跟随整理/编译路由"),
								routeOptions(janitorRouteKey, jn.route ? (jn.route.provider + " / " + (jn.route.model || "—")) : ""))),
						jReady ? null : e("div", { className: "ci-sub", style: { marginTop: 6 } }, "需先开启「记忆层」「轮对编译」与「文件巡检」。"),
						jLastText ? e("div", { className: "ci-sub", style: { marginTop: 6 } }, jLastText) : null,
						janitorMsg ? e("div", { className: "ci-sub", style: { marginTop: 6 } }, janitorMsg) : null),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "检索与向量"),
						e("div", { className: "ci-sub", style: { marginBottom: 6 } },
							"向量语义臂默认关闭；开启需本机 embedding 模型（DSH_MEMORY_VEC=on）。词法检索始终可用，向量只作为排序信号。"),
						e("div", { className: "mem-vec" },
							e("span", null, "状态 ", e("b", null, mv ? ({ off: "关闭", degraded: "降级", ok: "可用" }[mv.state] || mv.state) : "—")),
							e("span", null, "模式 ", e("b", null, mv ? (mv.mode || "off") : "—")),
							e("span", null, "模型 ", e("b", null, mv && mv.model ? mv.model : "—")),
							e("span", null, "维度 ", e("b", null, mv && mv.dim ? mv.dim : "—")),
							e("span", null, "已嵌 ", e("b", null, mv ? mv.rows : 0)),
							e("span", null, "待处理 ", e("b", null, mv ? mv.pending : 0))),
						mv && mv.lastError ? e("div", { className: "ci-err", style: { marginTop: 6 } }, "向量层最近错误：" + mv.lastError) : null,
						e("div", { className: "mem-diag" },
							kpi("编译成功率", mtr && mtr.compile ? rateOf(mtr.compile) : "—", false, "metrics.json：轮对编译成功 / 总数"),
							kpi("检索成功率", mtr && mtr.retrieval ? rateOf(mtr.retrieval) : "—", false, "metrics.json：查询条件化召回有命中 / 总数"),
							kpi("注入命中率", mtr && mtr.injection ? hitOf(mtr.injection) : "—", false, "metrics.json：自动注入实际产生内容的次数 / 总数")),
						mtr && mtr.vector ? e("div", { className: "ci-sub" },
							"向量臂命中 " + (mtr.vector.armHit || 0) + " · 未命中 " + (mtr.vector.armMiss || 0)
							+ " · 嵌入失败 " + (mtr.vector.embedFail || 0) + " · 精确跳过 " + (mtr.vector.skippedExact || 0)) : null,
						e("div", { className: "ci-sub", style: { marginTop: 6 } },
							mtr ? ("指标更新 " + memAgo(mtr.lastUpdated)) : "指标文件尚未生成（首次编译/检索后出现）")),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "记录构成"),
						(data.kinds && data.kinds.length) ? e("div", { className: "mem-bars" }, data.kinds.map(function (k) {
							return e("div", { key: k.kind, className: "mem-bar" },
								e("span", { className: "k", title: k.kind }, kindLabelOf[k.kind] || k.kind),
								e("span", { className: "mem-track" }, e("span", { className: "mem-fill", style: { width: Math.max(2, Math.round(100 * k.n / maxKind)) + "%" } })),
								e("span", { className: "n" }, k.n));
						})) : e("div", { className: "mem-empty" }, "还没有记录。")),
					e("div", { className: "ci-sec" },
						e("div", { className: "ci-sech" }, "数据库"),
						e("div", { className: "ci-sub", style: { wordBreak: "break-all" } }, "DB " + (db.exists ? memBytes(db.bytes) : "未创建") + " · " + (db.path || "")),
						e("div", { className: "ci-sub" }, "已编译会话 " + ((data.compile && data.compile.cursors) || 0)
							+ (data.compile && data.compile.last ? (" · 最近编译 " + String(data.compile.last.sid).slice(0, 8) + "… @ " + data.compile.last.through) : "")),
						e("div", { className: "ci-sub" }, "只读快照 · 5s 轮询"),
						data.error ? e("div", { className: "ci-err" }, "读取异常：" + data.error) : null,
						(db.exists && data.sqlite === false) ? e("div", { className: "ci-err" }, "Node 缺少 node:sqlite，面板无法读取") : null));
			}
			return e("div", { className: "ci-root mem-root" + (zen && tab === "graph" ? " mem-zen" : "") },
				e("header", { className: "mem-hero" },
					e("div", { className: "mem-hero-main" },
						e("div", { className: "mem-logo", "aria-hidden": "true" },
							e("svg", { width: 26, height: 26, viewBox: "0 0 26 26", fill: "none" },
								e("rect", { x: 1.5, y: 1.5, width: 23, height: 23, rx: 7.5, fill: "currentColor", opacity: .12 }),
								e("circle", { cx: 7.5, cy: 13, r: 2.2, fill: "currentColor" }),
								e("circle", { cx: 18.5, cy: 8, r: 2.2, fill: "currentColor", opacity: .72 }),
								e("circle", { cx: 18.5, cy: 18, r: 2.2, fill: "currentColor", opacity: .46 }),
								e("path", { d: "M9.4 12 16.5 8.8M9.4 14l7.1 3.2", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" }))),
						e("div", { className: "mem-hero-text" },
							e("div", { className: "mem-eyebrow" }, "RCS · MEMORY"),
							e("div", { className: "mem-title-row" },
								e("h1", null, "会话记忆"),
								e("span", { className: "mem-state " + st, title: banner || (st === "on" ? "记忆层已在本进程运行" : "当前状态") },
									e("i", { className: "mem-state-dot", "aria-hidden": "true" }), stText),
								(lockN ? e("span", { className: "mem-evidence", title: "环境变量优先级高于面板：被锁定的开关不可点击" }, "env 锁定 " + lockN + " 项") : null)),
							e("p", { className: "mem-hero-sub" }, "把每一轮沉淀为轮卡，并记录相邻两轮的关系；需要回看时，再回到原始证据核对。"))),
					e("div", { className: "mem-hero-actions" },
						e("span", { className: "mem-pill " + (f.llmEnabled ? "is-on" : "is-off"), title: "轮对编译：每轮结束后整理这一轮与前一轮的轮卡和关系" },
							e("i", { className: "mem-pill-dot", "aria-hidden": "true" }), "轮对编译 " + (f.llmEnabled ? "已开启" : "已关闭")),
						e("button", { type: "button", className: "mem-refresh", title: "立即重新读取记忆状态", onClick: function () { pull(); } }, "刷新"))),
				banner ? e("div", { className: "mem-off" }, banner) : null,
				err ? e("div", { className: "ci-err", role: "alert" }, "读取失败：" + String(err.message || err)) : null,
				e("div", { className: "mem-nav" },
					e("div", { className: "mem-tabs", role: "tablist" },
						tabButton("graph", "图谱"), tabButton("list", "列表"), tabButton("traces", "轨迹"), tabButton("settings", "设置")),
					e("span", { className: "mem-tabs-note" }, tab === "settings" ? "开关、模型与维护"
						: (tab === "traces" ? "当前会话的检索轨迹（本机）" : "默认跟随当前选中的会话；展开可看其他工作区"))),
				tab === "settings"
					? e("div", { className: "mem-settings mem-settings-grid" }, settingsBody())
					: tab === "traces"
						? e("div", { className: "mem-settings" }, tracesBody())
						: e("div", { className: "ci-cols" },
							e("div", { className: "ci-main" },
								overviewStrip(),
								memoryToolbar(),
								tab === "graph" ? graphBody() : listBody()),
							e("div", { className: "ci-rail" }, railBody())));

		}

		var inject = ["slots"];
		function apply(ctx) {
			// 0.3 的客户端 cordis 上下文没有 ctx.get()（官方 client 插件一律直接 ctx.slots）。
			// 旧写法在 0.3 上会抛 TypeError，整个 apply 中止 ⇒ 注入/记忆两个 tab 直接不出现。
			var slots = ctx.slots !== undefined ? ctx.slots
				: (typeof ctx.get === "function" ? ctx.get("slots") : undefined);
			if (slots === undefined) {
				// 别静默：tab 不见了要能在控制台看到原因（0.3 上曾因 ctx.get 缺失整块不注册）。
				try { console.error("[contextinjector-webui] slots service unavailable; tabs not registered"); } catch (e) { /* ignore */ }
				return;
			}
			ctx.slots.inject("conversation.view", function () {
				return ctx.slots.register(
					{ name: "conversation.view", id: "contextinjector", order: 20, label: function () { return "\u6CE8\u5165"; },
						inject: function (sessionId) { return { sessionId: sessionId || null }; } },
					function (props) { return React.createElement(InjectView, props || {}); });
			});
			ctx.slots.inject("conversation.view", function () {
				return ctx.slots.register(
					{ name: "conversation.view", id: "memory", order: 21, label: function () { return "记忆"; },
						inject: function (sessionId) { return { sessionId: sessionId || null }; } },
					function (props) { return React.createElement(MemoryView, props || {}); });
			});
			// v2.3【会话页·在飞折叠】「压缩中」小标：让"上一轮输出正在压缩"在会话页可见（不再只在注入面板里）。
			// 落点选择（按与 DSH「Deep diving...」状态行的贴近度排序）：
			//   DSH 那个状态行（tokens 在 dsh-client-ui-conversation/lib/client.js:5610 的 TurnStatus，由 ChatView
			//   直接内联渲染在聊天列尾部）**没有插槽** ⇒ 没有"同一行"可挂；会话页可用的最近插槽只有：
			//   ① conversation.input.left（本实现选用）：composer 操作行左侧工具簇，位于状态行正下方、同为左对齐；
			//      且是行内 flex 位置 ⇒ 新增 inline 小标不改行高，不会把 DSH 的状态行顶上去。
			//   ② conversation.input.dock（ModeDock 所在）：会多出整整一行，把上方聊天内容顶动（弃）。
			//   ③ conversation.composer.dock / session.header.utilities：分别在输入卡片下方、会话页顶部右角，更远（备选）。
			// 注：list 插槽的 options.id 是必填（SlotCore 对 kind:"list" 强校验），故带 id。
			// 【v2.4 参数形态结论（源码实证，勿再猜）】`conversation.input.left` 的 **owner props 是 zone 对象**
			//   `{session, input}`（dsh-client-ui-conversation/lib/client.js:7191-7194 构造 + :7241 传入；
			//   契约 slots.d.ts:270-274 `owner: InputZone`、:395-397 InputZone 定义）；
			//   而 **entry 自己的 inject 回调吃的是裸会话 id**（dsh-client-ui-renderer/lib/client.js:334-341：
			//   `if (info !== void 0) args.push(info.sessionId)` 后 `inject(...args)`；
			//   DSH 自带 entry 同款写法见 dsh-client-ui-conversation/lib/client.js:10006）；
			//   另外渲染器还会在 standard kit 里铺一份 `sessionId`（dsh-client-ui-renderer/lib/client.js:563）。
			//   ⇒ 组件侧 `props.sessionId` 本来是**有值**的；但为了任何一处口径变化都不再"静默打死小标"，
			//     ① 这个 inject 只在**拿到非空字符串**时才回填（若某版本改传 zone 对象，绝不回填，
			//        否则用对象覆盖掉 kit 里正确的 sessionId，小标会永远渲染不出来）；
			//     ② 组件侧另有 5 形态解析（ciChipSid）+ 挂载一行 / **每次状态跃迁各一行** `[ci-foldchip]` 诊断日志
			//        （跃迁行带 `Δ=`；同一状态连续采样不重复打，见 ciFoldChipLogLine）。
			ctx.slots.inject("conversation.input.left", function () {
				return ctx.slots.register(
					{ name: "conversation.input.left", id: "contextinjector-fold", order: 90,
						inject: function (arg) { return (typeof arg === "string" && arg.trim()) ? { sessionId: arg.trim() } : {}; } },
					function (props) { return React.createElement(FoldChip, props || {}); });
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.__test = { frameSummary: frameSummary, fmtB: fmtB, cvInt: cvInt, cvPct: cvPct, cvStatusClass: cvStatusClass, cvMark: cvMark, cvRoundTrend: cvRoundTrend, cvFoldTrend: cvFoldTrend, ContextVizSection: ContextVizSection, InjectView: InjectView, parseTranscript: parseTranscript, parseTgroupDisplay: parseTgroupDisplay, TgroupBlock: TgroupBlock, tgroupUtf8Bytes: tgroupUtf8Bytes, injTgroupReason: injTgroupReason, injTgroupDiagnostic: injTgroupDiagnostic, injBudgetStatusLabel: injBudgetStatusLabel, injectIssues: injectIssues, injErrText: injErrText, injReadApi: injReadApi };
		return module.exports;
	}
});

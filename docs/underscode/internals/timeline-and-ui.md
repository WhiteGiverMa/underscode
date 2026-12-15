# 时间线投影、披露与前端约束

## 薄共享事实与双视图分叉

- [`timelineTurnFacts.ts`](../../../apps/web/src/components/chat/timelineTurnFacts.ts) 与 [`transcriptPolicy.ts`](../../../apps/web/src/components/chat/transcriptPolicy.ts) 只负责提取回合事实、安全必显判定以及 `group`（外层成组）与 `collapse`（内层详情收起）两个正交原语。
- 扁平流（[`MessagesTimeline.logic.ts`](../../../apps/web/src/components/chat/MessagesTimeline.logic.ts)）与请求卡片（[`TimelineRequestHop.logic.ts`](../../../apps/web/src/components/chat/TimelineRequestHop.logic.ts)）各自独立投影：扁平路径绝不构造请求分片；请求卡片绝不把中间 `commentary` 塞进卡体内部（始终作为卡外同级节点输出）。
- 已废弃的 `timelineDetailPreset` / `timelineDetailOverrides` 仅在 [`settings.ts`](../../../packages/contracts/src/settings.ts) 解码入口做一次性无损映射，禁止把旧过滤概念带入运行期组件。

## 编排事件缺 `requestId` 导致的合桶兜底

- 编排投影事件（`OrchestrationV2ProjectedTurnItem`）只携带 `runId`、`providerTurnId`、`attemptId` 与起止时间戳，**没有单次 LLM `requestId`**；而真实请求账本 `UsageSessionRequest` 由后端独立扫描各 Provider 会话历史按时间戳生成。
- 前端 `deriveCapsuleSpans` 只能依据作用域切换、工具/回复后出现新 `reasoning`、中间回复或非并发波次下 `>= 450ms`（`SEQUENTIAL_TOOL_HOP_GAP_MS`）的串行工具间隙启发式切分 `CapsuleRequestSpan`。
- 当 Codex 等同一 `providerTurnId` 连续执行多条命令且无思考、无中间说明、工具间隙 `< 450ms` 时，真实请求数会多于前端切出的卡片数（`turnRequests.length > usageCandidates.length`），多余 `UsageSessionRequest` 按时间窗口合桶归入同一张卡片：[`timelineUsageLedger.ts`](../../../apps/web/src/components/chat/timelineUsageLedger.ts) 累加桶内 `exactRequestCount`、输出/思考 Token 与费用，上下文和缓存状态取桶内末次请求快照。反之请求数少于卡片数时走 `alignSparseRequestsToSpans` 保序最小时间距离 DP 对齐。
- 在底层协议补齐真实 `requestId` 前，任何消费逻辑均不得假设 `1 张卡片 === 1 条 UsageSessionRequest`。

## 披露状态双轨隔离与单虚拟行

- [`timelineDisclosureStore.ts`](../../../apps/web/src/components/chat/timelineDisclosureStore.ts) 仅让真正改变虚拟列表顶层行数的布局级节点（`attempt-group:`、`request-turn-group:`）推进 `layoutRevision`；扁平 `work-group:`、单工具 `work-entry:`、卡片体 `hop-card:` 与底栏 `hop-foot:` 全部在单虚拟行内走组件级 `useSyncExternalStore` 局部订阅，避免点开单条卡片引发整表重投影，同时根治跨虚拟行卸载带来的高度跳变。
- 切换 `processMode`、`commentary` 或 `requestCards` 时，策略签名变化会在同一渲染周期原子清空手动展开覆盖态。

## Windows ClearType 零 GPU 合成层红线

- Windows Electron/Chromium 下，透明背景容器一旦被提升为独立 GPU 合成层，会强制退化为灰度抗锯齿导致文字发虚。
- [`TimelineDisclosurePanel.tsx`](../../../apps/web/src/components/chat/TimelineDisclosurePanel.tsx) 及卡片展开后的**静息态**文本容器严禁保留 `will-change`、`transform` / `translate`、`filter`、`backdrop-filter`、`contain: paint/layout` 或 `< 1` 的 `opacity`（位移仅限过渡帧起点，由 `flatDisclosureCss.test.ts` 与 `timelineCardCss.test.ts` 守卫）。

## 内置扩展单向依赖与触屏菜单去重

- 业务组件（[`TimelineFloatingDock.tsx`](../../../apps/web/src/components/chat/TimelineFloatingDock.tsx)、[`TimelineBottomCollapse.tsx`](../../../apps/web/src/components/chat/TimelineBottomCollapse.tsx)）严禁反向依赖 [`apps/web/src/extensions/`](../../../apps/web/src/extensions/types.ts)；`configurable` 内置扩展直接绑定原有业务设置源，不维护第二套启停布尔表。
- `TimelineFloatingDock` 按 `pointerType` 分流：触屏端兼容 Android Chrome 原生 `contextmenu` 优先与 iOS Safari `450ms` 长按定时器兜底，并通过 `400ms` 双向时间窗去重，防止双弹菜单或吞掉正常点击。

## i18n 尾键与键序守卫

- Web 的 11 个语言目录须保留已有键序，新键插在尾键 `0bbbf11cb77ddc50` 之前。`vp run i18n:order-check` 只检查 Web 的基线顺序、尾键和语言间键集及新增键顺序。`vp run i18n:check` 另查 Web、Mobile 与 Desktop 的英文源目录是否匹配代码，以及各语言的键集是否与英文一致。

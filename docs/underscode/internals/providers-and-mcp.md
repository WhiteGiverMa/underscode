# Provider 协议补偿、MCP 缓存与元数据边界

## 常驻 MCP 工具 Schema 防破缓存

- [`apps/server/src/mcp/toolkits/poke/tools.ts`](../../../apps/server/src/mcp/toolkits/poke/tools.ts) 中的 `poke_user` Schema 必须永久注册，绝不能按 `agentPokeEnabled` 动态增删。
- 直连 MCP 工具列表一旦在会话中途变化，会直接改写模型请求的 `tools` 定义并击穿上游系统提示词前缀缓存；用户关闭开关时统一在 handler 内返回静音状态。新增带运行时开关的工具必须遵循同一原则。

## Antigravity (`agy`) ACP 引导顺序与长跑保活

- **回复身份与引导边界**：`agy` 底层消费用户插话（steer）的时刻早于流式输出落盘，且同一轮可能复用相同 `messageId`。适配器必须用 `replyEpoch` 隔离插话前后的回复身份，并由 [`AntigravityProtocol.ts`](../../../apps/server/src/provider/acp/AntigravityProtocol.ts) 结合原生收件箱水位核验（含无 `reasoning` 直达 `USER_INPUT` 直答路径）锚定引导气泡边界，防止插话气泡掉到后续工具或回复之后。
- **后台长命令保活**：`agy` 后台 `run_command` 不会持续推送增量 `tool_call_update`；服务端通过独立 `commandProgressAt` 时钟配合 `.system_generated/tasks/task-*.log` 字节增长采样续期 30 分钟 `postSettleCommandHold`，避免长耗时构建在满 30 分钟时被误判卡死而连坐回收整棵 ACP 会话树。
- **选壳与历史 Diff 回填限制**：`agy` 原生 `run_command` 闭源不可指定 Shell（Agent 自选 Shell 需走专用 MCP 或 `code-engine`）；其 `transcript_full.jsonl` 不含精确 ACP `toolCallId` 与完整 `edit_file` Diff，需按本地会话库步骤序号做只读回填。

## 工具元数据透传与 Wire 体积预算

- 上游默认在 `mcpToolResultOutput` 丢弃 MCP 返回的 `_meta`；`underscode` 在 `dynamic_tool` 契约与解包链路保留 `_meta.ptc`（并兼容 `executions.jsonl` 回填与 Codex `code-engine.exec` PTC 头解析），供 [`CodeEngineToolCard.tsx`](../../../apps/web/src/components/chat/CodeEngineToolCard.tsx) 渲染波次子调用轨迹。
- 任何写入编排投影的扩展文本或元数据（OpenCode `Execute` 输出、`SKILL.md` / `skill` YAML `name` 标签等）必须在 [`WireProjection.ts`](../../../apps/server/src/orchestration-v2/WireProjection.ts) 之前完成长度与单帧字节预算裁剪（如技能名/标题限长与 16 KiB wire 上限），禁止把未受限载荷推进 WebSocket 同步流。

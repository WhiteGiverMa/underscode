# underscode 文档索引

`underscode` 基于 T3 Code 构建。T3 Code 通用功能与基础架构直接查阅上游文档 [`docs/README.md`](../README.md)；本目录仅记录 `underscode` 独有特性、跨层约束与双开运维规程。

## 用户手册（`user/`）

- [安装、双开与 WSL 行为](./user/getting-started.md) — 绿色版启动、与官方版并行隔离边界、WSL 自动休眠与唤醒。
- [时间线、用量透视与工作区增强](./user/timeline-and-workspace.md) — 扁平/请求卡片双视图、四项显示控制、多请求合桶等反直觉边界、悬浮停靠栏与内置扩展页。

## 内部架构与约束（`internals/`）

- [时间线投影、披露与前端约束](./internals/timeline-and-ui.md) — 薄共享事实与双视图分叉、无 `requestId` 合桶兜底、双轨披露 Store、Windows ClearType 护栏、内置扩展单向依赖与 i18n 尾键守卫。
- [Provider 协议补偿、MCP 缓存与元数据边界](./internals/providers-and-mcp.md) — `poke_user` 常驻防破缓存、Antigravity 引导水位与长命令保活、`_meta.ptc` / 技能名透传与 Wire 体积预算。
- [双开硬隔离与 WSL 副后端生命周期](./internals/isolation-and-wsl.md) — 启动前 `realpath` 同步锁死、WSL `~/.underscode` 三重封死、Secondary WSL 空闲退出码 `79` 与 Primary 豁免。

## 运维与排障（`operations/`）

- [分支栈集成、双端打包与分发](./operations/build-and-packaging.md) — 集成分支重建、双开端口与环境变量、WSL runtime 复用判据、`release-staging` 热备切换与 `scripts/` 工具箱。
- [日常维护与常见排障](./operations/troubleshooting.md) — Electron 镜像配置、`vp` 参数截断与 `TS377141` 过滤、Windows `EPERM` 假红、多层合并静默陷阱与实机数据红线。

## 本地总控工作区说明

- 分支栈事实源（`stack.md`）、未落地待办池（`docs/todo-pool.md`）与历史过程归档（`docs/archive/`）位于本机协作总控目录 `G:\dev\t3ux\`，不混入代码仓库常青文档树。

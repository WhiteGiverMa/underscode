# 分支栈集成、双端打包与分发

## 1. 集成分支重建规程

`G:\dev\t3code-uika`（`integrate/underscode`）是由 `G:\dev\t3ux\stack.md` 生成的只读集成产物，不在其上直接开发特性：

1. 重建前先给当前集成 HEAD 打不可变安全标签：`underscode/pre-rebuild-YYYYMMDD-HHMM`。
2. 从 `stack.md` 锁定的本地 `main` 基线重置 `integrate/underscode`，按 `Active stack` 顺序逐层 `git merge --no-ff`（启用 `rerere`）。
3. 跑完门禁后才打快照标签 `underscode/snapshot-YYYYMMDD-HHMM-<shortsha>`（对外版本打 `underscode/vX.Y.Z`）：
   ```powershell
   node G:/dev/t3ux/scripts/vp-run.mjs --cwd G:/dev/t3code-uika run i18n:order-check
   node G:/dev/t3ux/scripts/vp-run.mjs --cwd G:/dev/t3code-uika run i18n:check
   node G:/dev/t3ux/scripts/vp-run.mjs --cwd G:/dev/t3code-uika run typecheck
   node G:/dev/t3ux/scripts/vp-run.mjs --cwd G:/dev/t3code-uika run build:desktop
   ```

## 2. 双开环境变量与端口对照

| 配置项                        | 裸启动默认值                | `launch-uika.cmd` 便携双开值            | 说明                                          |
| ----------------------------- | --------------------------- | --------------------------------------- | --------------------------------------------- |
| `T3CODE_HOME`                 | `%USERPROFILE%\.underscode` | `G:\dev\t3ux\runtime\t3-home`           | 服务端数据库、日志与 Provider profile         |
| `T3CODE_USER_DATA_DIR`        | `%APPDATA%\underscode`      | `G:\dev\t3ux\runtime\appdata\t3code-v2` | Electron 独立 profile（不改系统 `APPDATA`）   |
| `T3CODE_WSL_HOME`             | `/home/<user>/.underscode`  | `/home/celestia/.underscode`            | 必须无软链且属当前 WSL UID                    |
| `T3CODE_DESKTOP_PORT`         | `3873`（起扫）              | `3884`                                  | 避开官方 `3773..3799`，固定端口保配对链接稳定 |
| `T3CODE_WSL_PORT`             | `3874`                      | `3885`                                  | WSL 副后端唤醒后保持同一端口                  |
| `T3CODE_WSL_IDLE_SHUTDOWN_MS` | `0`（关闭）                 | `600000`（10 分钟）                     | 仅对 secondary WSL 生效                       |

## 3. 双端隔离打包与热备切换

**严禁直接输出覆盖正在运行的 `G:\dev\t3code-uika\release\win-unpacked`**；统一先打到 `G:\dev\t3ux\release-staging\win-unpacked`。

### 步骤 A：按需重打 WSL Linux Runtime

- **判据**：若本轮改动涉及 `apps/server`、`packages/provider-*`、`packages/shared` 或服务端消费的 `packages/contracts` 生产代码，必须在 WSL 内用 Node `26.14.0`（`~/.local/opt/node-v26.14.0-linux-x64`）与 `~/.local/bin/{vp,pnpm,patchelf}` 重打 Linux CLI 归档到 `G:\dev\t3ux\build-cache\t3-0.1.16-linux-x64.tar.gz`（覆盖前先带 SHA 备份旧归档）；纯 `apps/web` / `apps/desktop` 外壳改动可直接复用已验真缓存包。
  ```bash
  node scripts/build-cli-archive.ts --platform linux --arch x64 --version 0.1.16
  ```

### 步骤 B：Windows 隔离目录打包

在 `G:\dev\t3code-uika` 执行（若旧 `release-staging` 存在，先重命名为带时间戳备份目录）：

```powershell
node G:/dev/t3ux/scripts/vp-run.mjs --cwd G:/dev/t3code-uika run build:desktop

# 首次或更新了 native/resource-monitor 时编译一次，后续可直接复用
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target x86_64-pc-windows-msvc

$env:T3CODE_DESKTOP_OUTPUT_DIR = 'G:\dev\t3ux\release-staging'
$env:T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR = 'true'
$env:T3CODE_DESKTOP_UNTRUSTED_BUNDLE = 'true'
$env:ELECTRON_MIRROR = 'https://cdn.npmmirror.com/binaries/electron/'
$env:ELECTRON_CUSTOM_DIR = '{{ version }}'

node scripts/build-desktop-artifact.ts --platform win --target dir --arch x64 --skip-build --wsl-runtime 'G:\dev\t3ux\build-cache\t3-0.1.16-linux-x64.tar.gz'
```

### 步骤 C：切换本机运行包与制作朋友便携包

- **预检与热备切换**：先运行 `G:\dev\t3ux\apply-staging-build.cmd --dry-run` 确认退出码为 `0`；关闭当前 `underscode` 窗口后执行 `apply-staging-build.cmd`，脚本会自动将旧版移入 `win-unpacked.bak-YYYYMMDD-HHMMSS`、迁入新版并拉起实例。
- **朋友便携分发包**：将验真通过的 `G:\dev\t3ux\release-staging\win-unpacked` 打包为 `G:\dev\t3ux\release-dist\underscode-win-x64-<shortsha>.zip`（不含 `runtime/` 个人数据目录）。

## 4. 本机辅助脚本（`G:\dev\t3ux\scripts\`）

调用前先通读对应脚本顶部注释确认参数边界：

- `vp-run.mjs` — 直调 `vp.exe`（绕过 `cmd.exe` 空格/`|` 拆分），自动注入 Vite+ `PATH` 并过滤 `effect-tsgo` `TS377141` 诊断洪流。
- `worktree-bootstrap.mjs` — 带 300s 锁重试创建 worktree、纯 Git 修复半检出/CRLF 噪音、复用 `t3-resource-monitor.exe` 并离线执行 `vp i`（硬拒接 `t3code` 与 `t3code-uika`）。
- `stack-audit.mjs` — 无锁只读盘点全部 worktree 脏状态、`stack.md` 漂移与 DAG 感知的 `git merge-tree` 冲突预演。
- `prune-tests.mjs` — 基于 TypeScript Compiler AST 按标题正则裁剪低信号 Vitest 用例并级联清理孤立 helper 与 import。
- `component-snapshot.mjs` — 零工作树残留虚拟 Vite + Playwright 明暗双主题 2x 截图与 ClearType GPU 合成层自动巡检。

# 新电脑环境搭建（给 agent 看）

目标：在一台新的 Windows 电脑上克隆本仓库后，能通过类型检查、跑测试、构建，并用 forgeax 工具启动预览。
按顺序执行；每一步都有“怎么算成功”。某一步不成功就停下来报告，不要跳过。

本文记录的是 2026-12-11 在原开发机（Windows 11）上验证过的做法。其他系统见最后一节。

## 0. 先决条件

| 需要 | 版本 | 检查命令 | 说明 |
|:--|:--|:--|:--|
| Node.js | ≥ 22.13（原机 24.20.0） | `node -v` | 引擎要求 ≥ 22.13 |
| corepack | 随 Node 自带 | `corepack --version` | 用来取 pnpm，**不要全局装 pnpm** |
| git | 任意新版 | `git --version` | |
| 能访问 npm 公共源 | | `npm view @forgeax/engine@0.7.0 version` 应输出 `0.7.0` | 引擎和插件都在 registry.npmjs.org 上 |
| Chrome（真人试玩用） | 支持 WebGPU 的版本 | | 仅试玩需要 |

项目目录名必须是小写英文、数字和连字符（目录名就是项目 ID），例如 `tiangong-royale`。父目录可以是中文。

## 1. 装依赖

在项目根目录（Git Bash）：

```bash
CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm install --frozen-lockfile --ignore-scripts
node -p "require('./node_modules/@forgeax/engine/package.json').version"
```

- 成功标准：第二条输出 `0.7.0`。
- corepack 会按 `package.json#packageManager` 自动取 pnpm 12.15.0。
- `package.json` 里 `@forgeax/engine` 必须是精确的 `"0.7.0"`（不带 `^`）。不要升级、不要手改依赖。
- 依赖装好（或以后重装）后打一次引擎压缩补丁，构建会快很多；不打也能用，只是慢：

```bash
node tools/engine-build-patch.mjs          # 压缩档位 19 → 9，制作人同意过；只改本项目这一份引擎
node tools/engine-build-patch.mjs --check  # 应输出“补丁在：压缩档位 9。”
```

- 之后所有命令都用 `npx --no-install <tsc|vitest|forgeax> ...`，不要用 `pnpm exec`。
- `npx` 会打印一行 `Unknown project config "public-hoist-pattern"` 的警告，可以忽略。

## 2. 挂载引擎技能文档

```bash
npx --no-install forgeax project skill install --json
npx --no-install forgeax project skill verify --json
```

- 作用：把根目录 `skills/` 里的引擎说明文档以链接方式挂到 `.claude/skills` 等目录（这些链接被各自的 `.gitignore` 排除，所以克隆后要重新挂）。
- 如果仓库里没有 `skills/` 目录（比如没提交），先从引擎包里复制：`cp -r node_modules/@forgeax/engine/authoring/skills ./skills`，再执行上面两条。
- 成功标准：两条都返回 `"ok":true`。

## 3. 验证代码能编译、测试能过、能构建

```bash
npx --no-install tsc --noEmit
npx --no-install vitest run
npx --no-install forgeax project check --json
npx --no-install forgeax project build --json
```

- 成功标准：`tsc` 无输出；vitest 全部通过（2026-12-22 时是 107 个文件 / 1296 个测试；分成两半同时跑，各用了 101 秒和 79 秒）；后两条返回 `"ok":true`，构建产物在 `dist/`（约 124 MB）。
- 新机器上第一次构建要三四分钟（两次实测 192 秒和 254 秒；没有缓存，要给模型编译着色器），之后每次一分钟出头。**第 6 节的预览工具只给 150 秒，所以这里的第一次构建不能省**；以后改过 `.wgsl` 或引擎启动设置（`assets/build/engine-settings.ts`）、重装引擎、清过 `.forgeax/ddc` 也一样，先在命令行构建一次。
- 有几条“全 AI 打完一整局”的规则测试（`assets/sim/__tests__/` 下的 `determinism`、`boss`、`respawn`）单条要跑 5 秒左右，贴着 vitest 默认的 5 秒超时：机器忙的时候会零星报 `Test timed out in 5000ms`。只有这一种报错时，等机器空下来重跑；别的失败照常当失败处理。
- 美术模型不用另外准备：模型文件、它旁边的 `.meta.json` 和索引 `assets/models/imported.generated.ts` 都在仓库里。想确认它们是配套的，跑 `node tools/models-sync.mjs --check`（只读，不改任何文件），返回 `"ok": true` 且退出码为 0 即可。这个工具要直接读 `manifest.ts`，需要 Node 22.18 以上（比引擎要求的 22.13 略高）。以后有新模型怎么入库，见 `CLAUDE.md` 的“模型入库”和 `assets/models/README.md`。
- 到这一步为止不需要 forgeax 插件，也不会打开任何窗口。

## 4. 安装 forgeax 插件（让 agent 能用 `forgeax_run_current_game` 启动预览）

插件是全局安装的 `@forgeax/game@0.4.2`，以 MCP 服务器的形式提供 `forgeax_run_current_game` 等工具。

```bash
npm install -g @forgeax/game@0.4.2
node tools/forgeax-plugin-patch.mjs          # Windows 必做，见下
node tools/forgeax-plugin-patch.mjs --check  # 应输出“当前插件已带全部补丁（游戏引擎 0.7.0）”
```

然后把它注册为用户级 MCP 服务器，**用 node 直接启动 main.js**（默认的 npx 启动方式在 Windows 上会报 `spawn npx ENOENT`）。PowerShell：

```powershell
claude mcp add forgeax --scope user -- node "$env:APPDATA\npm\node_modules\@forgeax\game\dist\main.js" mcp
```

注册或打补丁之后，**关掉所有 Claude 会话再重新打开**（已在运行的插件进程不会换成新代码），再检查：

```bash
node "$APPDATA/npm/node_modules/@forgeax/game/dist/main.js" doctor
```

- 成功标准：`doctor` 里有 `OK Engine 0.7.0`；随后调用 MCP 工具 `forgeax_run_current_game`（`target_dir` 填项目根目录），返回里有 `preview.status: ready` 和 `preview_url`。

### 为什么要打补丁（`tools/forgeax-plugin-patch.mjs`）

只针对插件 0.4.2，脚本会先备份原文件（`main.js.orig-0.4.2`）、做语法检查后才写入，三处：

1. Windows 上原版无法核对预览进程身份，`forgeax_run_current_game` 必然报 `preview_process_identity_unavailable`。
2. 原版把游戏引擎版本写死为 0.4.8，会报 `engine_release_mismatch`；补丁改为 0.7.0。
3. 原版数不出用链接挂载的技能，会误报“0 个技能”。

如果装到的插件不是 0.4.2，脚本会拒绝执行：这时不要硬套，先看新版是否已修复这些问题，并向用户报告。

**不要运行** `forgeax-game update` / `init` / `devkit install`：它们会冲掉补丁、把注册改回 npx，或按旧引擎重建项目。

### 没有插件时的退路

只想看游戏能不能跑，可以不装插件：构建后运行 `npx --no-install forgeax project preview --port <端口> --json`（后台运行），它会用正确的响应头提供 `dist/`。用完记得结束这个进程。

## 5. 无界面截图工具（可选，agent 自查画面用）

`tools/headless-shot.mjs` 需要一个全局可找到的 `playwright-core` 和它下载的 Chrome for Testing：

```bash
npm install -g playwright-core
npx playwright-core install chromium
```

- 脚本在 `%APPDATA%\npm\node_modules` 下找 `playwright-core`，在 `%LOCALAPPDATA%\ms-playwright\chromium-<版本>` 下找浏览器。
- 用法见 `CLAUDE.md` 的“无界面截图”一节。截图输出目录（如 `.shots/`）不要提交。
- 已知小问题：脚本的“加载完成”判断不准，会白等到超时；加 `--ready-timeout 14`（或 15）即可，这样“第 N 秒”的图实际是页面打开后约 N + 16 秒。2026-12-22 的两轮截图 23 次运行都是这样；原因见 `docs/feedback.md` 的“无界面截图脚本每次都等不到‘加载完成’的信号”一条。

## 6. 运行和试玩

1. agent 调用 `forgeax_run_current_game`（`target_dir` = 项目根目录），拿到 `preview_url`。
2. 用户用前台 Chrome 打开这个地址试玩。Claude 桌面应用的内置浏览器跑不了这个游戏（会报 `render-worker-failed`）。
3. 改了代码后再次调用同一个工具即可重新构建并预览。

## 常见问题

| 现象 | 原因和处理 |
|:--|:--|
| `forgeax_run_current_game` 报 `preview_static_digest_mismatch` | 代码改过后，旧的预览进程还在。读返回信息或 `.forgeax/run/engine-preview/*/state.json` 里的 pid，确认它的命令行是本项目的 `forgeax.mjs project preview` 后结束该进程，再调用一次 |
| 报 `preview_process_identity_unavailable` / `engine_release_mismatch` | 插件补丁没打或被 npm 覆盖了：重跑第 4 节的补丁脚本并重启 Claude |
| `doctor` 说技能 0 个 | 同上（第 3 处补丁），或没执行第 2 节 |
| vitest 突然多出几十个失败文件 | `vitest.config.ts` 的 `include: ['assets/**/*.test.ts']` 被改掉了，它扫到了 `skills/` 里引擎自带的测试 |
| `pnpm install` 拒绝锁文件 | 确认用的是 corepack 取到的 pnpm 12.15.0；不要删锁文件，先报告 |
| 构建成功但页面一直加载 | 用 Chrome 打开看控制台；确认地址是工具返回的 `preview_url`，不是别的 localhost 端口 |

## 约束（和 `CLAUDE.md` 一致，搭环境时也要遵守）

- 不打开可见窗口：不运行 `forgeax dev start`、`project play`、`project capture`、`project view`。
- 预览只走 `forgeax_run_current_game`（或上面的退路），不复用来历不明的 localhost 端口。
- 文档和提交里不写用户名、个人目录路径或密钥。

## macOS / Linux

没有在这些系统上验证过。预期差别：第 1～3 节应当一样；第 4 节的三处补丁里第 1 处只针对 Windows，但第 2、3 处仍然需要，而补丁脚本按 `%APPDATA%` 找插件，需要先改路径才能用；第 5 节的浏览器路径也不同。遇到问题按实际报错处理并记录到 `docs/feedback.md`。

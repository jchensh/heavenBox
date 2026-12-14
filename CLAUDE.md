# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

烬冠之争（Embercrown Royale，项目 ID 仍是 `tiangong-royale`）：用天工引擎（ForgeaX Engine 0.7.0）做的 3D 第三人称 RPG 大逃杀，由 `game-3d` 模板改造。v1 是单机（1 个玩家 + 7 个 AI），以后做联机。玩法规则见 `README.md`。
引擎官方的工作指南在 `AGENTS.md`，下面导入它；本文件只补充它没写、但这台机器和这个项目需要知道的内容。两者冲突时以本文件为准（例如 `pnpm exec`、`dev start`）。

@AGENTS.md

## 本机环境注意事项（Windows）

- **全局没有 `pnpm`**：`AGENTS.md` 和 `package.json` 里的 `pnpm exec ...` 都不能直接用，一律改成 `npx --no-install <tsc|vitest|forgeax> ...`（在项目根目录运行）。不要装依赖、不要手改依赖。
- **forgeax 插件是全局安装并打过本机补丁的**。不要运行 `forgeax-game update` / `init` / `devkit install`：它们会把补丁冲掉或重建项目。
- **运行和预览只走 forgeax MCP 工具**：`forgeax_run_current_game`，`target_dir` 填 `D:\天宫引擎\tiangong-royale`。拿到 `preview.status: ready` 和它自己的 `preview_url` 才算预览成功；不要自己起服务器，也不要复用别的 localhost 端口。
- **绝不打开可见窗口**：不运行 `forgeax dev start`、`project play`、`project capture`、`project view`（有显示器时会弹出浏览器），不移动或聚焦窗口，不往桌面发按键。看画面只用 `tools/headless-shot.mjs`（无界面 Chrome）。
- **Claude 桌面应用的内置浏览器跑不了这个游戏**（不能从 blob Worker 里再创建 Worker，会报 `render-worker-failed`）。验证画面用无界面 Chrome，真人试玩用前台 Chrome。
- **测试只认 `assets/**/*.test.ts`**（`vitest.config.ts` 的 `include`）。去掉这个限制会扫到 `skills/` 里引擎自带的测试而大面积失败；新测试必须放在 `assets/` 下。
- **git 远程是 GitHub `jchensh/heavenBox`（分支 `main`），走代理 `127.0.0.1:7888`**（已写进本仓库的 `http.proxy` / `https.proxy`，只对本仓库生效）。
- **已知未解决：在本目录直接 `git push` 会报 `fatal: not a git repository (or any of the parent directories): .git`**，而同目录下提交、`fetch`、`status`、`ls-remote` 都正常（2026-12-11，git 2.56.0.windows.2；Git Bash 和 PowerShell、带 `-C` 或 `--git-dir` 都一样，跟踪日志显示在定位仓库这一步就失败）。原因没查明白。
  绕过办法：在临时目录 `git clone --bare <本项目路径> pushclone`，进去后 `git push https://github.com/jchensh/heavenBox.git main`，再回本目录 `git fetch origin` 核对 `main` 和 `origin/main` 是同一个提交，最后删掉临时副本。第一次推送就是这样完成的。
- 隔壁的 `D:\天宫引擎\tiangong-demo` 是另一个不相关的游戏：可以读它找写法，**不要改它**。
- 项目目录名就是项目 ID，只能用小写英文、数字和连字符。
- 本文件和 `README.md`、`docs/feedback.md` 会随发布包一起发出去，不要写用户名、个人目录路径或密钥。

**换了电脑或刚克隆仓库**：先按 `docs/setup.md` 搭环境（装依赖、挂技能、装并修补 forgeax 插件），再做别的。

## 常用命令

```bash
npx --no-install tsc --noEmit                               # 类型检查
npx --no-install vitest run                                 # 跑全部测试（assets/**/*.test.ts）
npx --no-install vitest run assets/sim/<文件>.test.ts        # 跑单个测试文件
npx --no-install vitest run -t "<测试名关键字>"              # 按测试名过滤
npx --no-install forgeax project check --json               # 环境与依赖检查
npx --no-install forgeax project build --json               # 正式构建（输出 dist/）
npx --no-install forgeax help --tree --json                 # 查看全部 CLI 命令
node tools/headless-shot.mjs <输出目录> --url <preview_url>  # 无界面截图（见下）
```

### 无界面截图（`tools/headless-shot.mjs`）

```bash
node tools/headless-shot.mjs <输出目录> --url <preview_url> [--query "auto=1&speed=8"] [--label 名字] [--times 15,45,90] [--width 1600 --height 900]
```

- 先调 `forgeax_run_current_game` 拿到 `preview_url`；脚本只负责打开它，不启动也不停止 Preview。
- 用 Playwright 自带的 Chrome for Testing（`%LOCALAPPDATA%\ms-playwright\chromium-<版本>`，新版无头模式，参数 `--enable-unsafe-webgpu --ignore-gpu-blocklist --disable-gpu-sandbox --use-angle=d3d11 --enable-gpu`），`playwright-core` 从 `%APPDATA%\npm\node_modules` 下的全局包里找。
- 等到"Preparing scene"消失且 HUD 挂上（最多 `--ready-timeout` 秒，默认 90；等不到就直接按时间截），然后在加载完成后的第 N 秒截图。
- 输出：`<label>-t<秒>.png`、`<label>-console.txt`（控制台 + 页面报错）、`<label>-run.txt`（时间线和每张截图时的 HUD 文字）。
- `--query` 原样拼到地址后面。`auto=1`（AI 接管 0 号玩家）和 `speed=8`（时间加速）是约定给 HUD 解析的调试参数，对应 `royale-protocol.ts` 的 `autopilot` / `timescale` 命令；是否已实现要看 `assets/ui`。
- 看全套美术用 `--query "showcase=N"`（1 古林 / 2 原野 / 3 废堡 / 4 王座 / 5 特效台 / 6 凋零风暴边 / 7 地图边 / 8 废墟旁 / 9 树林里）：1～4 把 8 档散件、遗物、四档怪和穿着不同品质的角色摆到主角身边，5～9 只站角色。只是调试入口，默认关，见 `assets/game/showcase.ts`。
- 截完一定要打开 PNG 看（确认是游戏画面，不是黑屏或报错页）；一次只跑一个。声音和手感仍要真人确认。

## 架构

三层，单向依赖：**sim（规则）→ game（画面）→ ui（HUD）**。

- `assets/sim/`：纯 TypeScript，**不引入引擎**，完全确定（固定步长 1/60 秒、种子随机数，不用 `Math.random` / `Date`）。同样的种子和输入必须得到同样的结果，这是测试和以后联机的基础。入口 `createMatch(options)` / `stepMatch(state, inputs)`（`match.ts`），每步产生的事件在 `state.events`。
- `assets/game/` 及其他引擎侧 Pack：表现层。每个 FixedUpdate 调一次 `stepMatch`，读模拟状态去摆实体、管镜头和输入、播特效；**不在这里写规则**。只能引入 `@forgeax/engine` 或 `@forgeax/engine/<facade>`。
- `assets/ui/`：前端 HUD（DOM，挂在 Host 的 `uiRoot` 下的影子 DOM 里）。只通过 `GameHost.port` 收发消息，不直接读模拟状态。

契约文件（改之前要想清楚，三层都依赖它们；不要改已导出的名字和结构）：

| 文件 | 内容 |
|:--|:--|
| `assets/sim/config.ts` | **全部玩法数值的唯一来源**（人数、缩圈时间表、属性、技能、装备表、怪物档位、AI 参数）。改数值只改这里 |
| `assets/sim/types.ts` | 模拟状态的类型，以及各 sim 模块必须导出的接口（见文件末尾的注释块） |
| `assets/shared/royale-protocol.ts` | 引擎 ↔ HUD 的消息格式：`HudState`（`br-hud`）、`HudEvent`（`br-event`）、`HudCommand`（`br-command`：`restart` / `autopilot` / `timescale`） |

`forge.json#roots` 的 GUID 由各根 Pack 的 packageId 和输出键派生，不是手写的；改了 Pack 的 packageId 就要同步 `forge.json`。

发现引擎或模板的问题记到 `docs/feedback.md`。

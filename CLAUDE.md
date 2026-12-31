# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

烬冠之争（Embercrown Royale，项目 ID 仍是 `tiangong-royale`）：用天工引擎（ForgeaX Engine 0.7.0）做的 3D 第三人称 RPG 大逃杀，由 `game-3d` 模板改造。平时是单机（1 个玩家 + 7 个 AI）；2026-12-31 起加了局域网对战（网址带 `?vs=1`，最多 8 个真人，不够的由 AI 补，见下面“局域网对战”和 `docs/lan-versus.md`）。玩法规则见 `README.md`。
引擎官方的工作指南在 `AGENTS.md`，下面导入它；本文件只补充它没写、但这台机器和这个项目需要知道的内容。两者冲突时以本文件为准（例如 `pnpm exec`、`dev start`）。

@AGENTS.md

## 本机环境注意事项（Windows）

- **全局没有 `pnpm`**：`AGENTS.md` 和 `package.json` 里的 `pnpm exec ...` 都不能直接用，一律改成 `npx --no-install <tsc|vitest|forgeax> ...`（在项目根目录运行）。不要装依赖、不要手改依赖；唯一的例外是制作人同意过的引擎压缩补丁（下一条），只用脚本打。
- **引擎构建工具打过本机补丁**（`tools/engine-build-patch.mjs`，压缩档位 19 → 9，制作人 2026-12-22 同意）：重装依赖会把它冲掉，构建突然变慢时先跑 `node tools/engine-build-patch.mjs --check`。引擎文件和 pnpm 仓库、隔壁项目是同一份硬链接，**不要直接编辑 `node_modules` 里的文件**，否则会改到别的项目。
- **forgeax 插件是全局安装并打过本机补丁的**。不要运行 `forgeax-game update` / `init` / `devkit install`：它们会把补丁冲掉或重建项目。
- **运行和预览只走 forgeax MCP 工具**：`forgeax_run_current_game`，`target_dir` 填 `D:\天宫引擎\tiangong-royale`。拿到 `preview.status: ready` 和它自己的 `preview_url` 才算预览成功；不要自己起服务器，也不要复用别的 localhost 端口。
- **长期试玩网址 `http://localhost:8800/`**（制作人 2026-12-28 要的）：给人玩的固定地址，登录 Windows 自动在后台跑、没有窗口、意外退出 1 分钟内自己起来。它发的是 `.play/releases/` 里拷好的成品，和工作副本无关，构建、删副本都不影响它。
  更新：构建并验过以后 `node tools/play-publish.mjs`（工作副本里要加 `--root <主目录>/.play`），刷新网页就是新版，不用重启。开关：`pwsh tools/play-service.ps1 install | status | uninstall`。开发时自己验证仍然走上一条的预览工具，没验过的版本不要发布上去。
- **局域网试玩入口 `https://<这台电脑的地址>:8843/`**（制作人 2026-12-31 要的）：同一个局域网里的同事用浏览器直接玩，发的和上一条是同一份成品。也是登录自启、没有窗口、掉了 1 分钟内自己起来，和 8800 各装各的：`pwsh tools/play-service.ps1 install -Lan | status -Lan | uninstall -Lan`（`status -Lan` 会打印同事该打开的网址）。
  必须是 https（浏览器只在 localhost 或 https 下才给用显卡），证书是自己签的，放在 `.play/lan/`、不进仓库：同事第一次打开点“高级 → 继续前往”，**不要把证书导入系统**。这台电脑换了地址，下次启动自动按新地址重做证书。跑的是拷进 `.play` 的副本 `lan.mjs`（靠旁边的 `server.mjs` 发文件、`ws.mjs` / `host.mjs` 管对战），`play-publish.mjs` 每次发布把四份一起换。
  不改防火墙：同事连不上先 `status -Lan`，再查防火墙和公司网络。同事要用 `status -Lan` 打印出来的那个地址打开：用别的名字（公司内网的域名、经过代理）打开时网页能开，但对战连不上（服务器只认自己的地址和名字）。验证它用 `node tools/headless-shot.mjs <目录> --url https://<地址>:8843/ --insecure --query "class=auto"`。装着它 = 这台电脑开着就一直对局域网开着 8843 端口，不用了就 `uninstall -Lan`。
- **局域网对战走同一个试玩服务**（2026-12-31）：网址后面加 `?vs=1`（可再加 `&name=名字`）就进房间，不加就是原来的单机。裁判是试玩服务那个进程（`host.mjs` 在 `/__vs` 上开一个房间，8800 和 8843 各有各的房间），规则源码由 `play-publish.mjs` 每次发布时拷进 `releases/<版本>/host/`，所以**发布以后又改了 `assets/sim` / `assets/net` / `assets/shared` 要重新构建再发布**，否则网页和裁判不是同一版。`play-publish.mjs` 发布前会核对（成品首页里的版本号是仓库里的一个提交，而且这三个目录里要拷的文件和那个提交一模一样），对不上就不发布；确实要发加 `--force`。
  默认同一个地址最多进 2 个人（本机回环不限）；几个同事从同一个地址出来（隔着一层路由器）时装服务加 `-PerAddress <几个>`。每一版里的 `host/` 试玩服务不发给任何人，压缩包里也不带。
  **服务脚本读进内存就不再变**：`tools/play-*.mjs` 改过以后，正在跑的 8800 / 8843 要各重装一次才生效（`pwsh tools/play-service.ps1 install` / `install -Lan`；**在工作副本里运行要加 `-Root <主目录>\.play`**，不加会报“找不到服务目录”，自启任务指着别的目录时也不会装）；`status` 那一行会写对战开没开，没开会写原因和该做什么。
  **对局中不要发布新版**（那时刷新页面的人这一局回不来），**也不要重装服务**（进程被强行停掉，这一局当场中断，录像没有结尾、核对出来是退出码 3）。`install` 发现房间里有一局正在打会停下来说明，确实要装加 `-Force`；`status` 会写“有一局正在打”。
  每局的录像在 `.play/replays/`（留最新 30 份；发布工具清旧版本时会给还有录像指着的那几版留下规则源码），`node tools/replay-check.mjs <录像>` 重放核对并打印每个真人的操作统计：退出码 0 = 全对上，3 = 后面有一段没东西可对，1 = 对不上或者没法核对（比如不到 10 秒就停的一局、给的不是录像），2 = 用法不对。
  开发时自己验证：构建 → `node tools/play-publish.mjs --root <临时目录>` → `node tools/play-server.mjs --root <临时目录> --port 0`（只听本机，用它打印的 127.0.0.1 那个端口），不要发到真的 `.play`。
- **绝不打开可见窗口**：不运行 `forgeax dev start`、`project play`、`project capture`、`project view`（有显示器时会弹出浏览器），不移动或聚焦窗口，不往桌面发按键。看画面只用 `tools/headless-shot.mjs`（无界面 Chrome）。
- **Claude 桌面应用的内置浏览器跑不了这个游戏**（不能从 blob Worker 里再创建 Worker，会报 `render-worker-failed`）。验证画面用无界面 Chrome，真人试玩用前台 Chrome。
- **测试只认 `assets/**/*.test.ts`**（`vitest.config.ts` 的 `include`）。去掉这个限制会扫到 `skills/` 里引擎自带的测试而大面积失败；新测试必须放在 `assets/` 下。
- **git 远程是 GitHub `jchensh/heavenBox`（分支 `main`），走代理 `127.0.0.1:7888`**（已写进本仓库的 `http.proxy` / `https.proxy`，只对本仓库生效）。代理传大文件会断：2026-12-22 改成直连（`git -c http.proxy= -c https.proxy= push …`）就很快，推送慢或中断时先试直连。
- **已知未解决：在本目录直接 `git push` 会报 `fatal: not a git repository (or any of the parent directories): .git`**，而同目录下提交、`fetch`、`status`、`ls-remote` 都正常（2026-12-11，git 2.56.0.windows.2；Git Bash 和 PowerShell、带 `-C` 或 `--git-dir` 都一样，跟踪日志显示在定位仓库这一步就失败）。原因没查明白。
  绕过办法：在临时目录 `git clone --bare <本项目路径> pushclone`，进去后 `git push https://github.com/jchensh/heavenBox.git main`，再回本目录 `git fetch origin` 核对 `main` 和 `origin/main` 是同一个提交，最后删掉临时副本。第一次推送就是这样完成的。
- **素材由引擎侧自己做，可以花钱**（制作人 2026-12-22 定）：概念图和模型直接在 AI 美术平台下单（MCP `mgap-prod`，用法见 `D:\AIArtPlatformDevelopment\.agents\skills\mgap-agent\SKILL.md`），再用 Blender 加工，一律后台模式、不开窗口。
  下单前先查在途任务和已有素材，别重做；素材编号和花费记进 `assets/models/_test/*.report.md`。原创是硬标准：提示词不写任何作品名，不要十字、纹章和知名作品的招牌造型。不合规格的先放 `_test/`，上不上正式槽位由制作人定。平台令牌不写进仓库；平台提示“网页不在线”时停下来找制作人。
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
node tools/engine-build-patch.mjs --check                   # 引擎压缩补丁在不在（不带 --check 就是打上，--restore 还原）
node tools/models-sync.mjs                                  # 模型入库：放进新模型 / 覆盖了模型后跑（见下）
node tools/models-sync.mjs --check                          # 只检查不改文件（索引过期、有模型过不了检查、或有该入库却从没入库的文件时退出码 1）
node tools/make-env-probe-glb.mjs                           # 重新生成 4 个环境试验套件 _test/env_probe_*.glb（代码生成的方块假套件；平时不入库）
node tools/make-env-probe-glb.mjs --check                   # 只核对磁盘上的试验套件和生成器是不是同样的字节（不一样时退出码 1）
node tools/headless-shot.mjs <输出目录> --url <preview_url>  # 无界面截图（见下）
node tools/play-publish.mjs                                 # 把构建好的 dist 发布到长期试玩网址 http://localhost:8800/
node tools/play-lan.mjs --urls                              # 打印局域网里的同事该打开的网址（局域网入口装没装、在不在跑看 pwsh tools/play-service.ps1 status -Lan）
node tools/replay-check.mjs <录像文件>                      # 局域网对战的录像：重放核对 + 每个真人的操作统计（录像在 .play/replays/）
node tools/play-pack.mjs                                    # 把已发布的那一版打成压缩包（.play/packs/）：同事解压到短一点的路径、双击 start.bat，在他自己电脑上玩，不用装东西；只能单机
node tools/readability.mjs <输出目录> --url <preview_url>   # 可读性量数：角色、怪、掉落物和地面的明暗差（改画面前后对照，见 docs/ground-detail.md）
node tools/fps-read.mjs --url <preview_url> --query "showcase=4&seed=11"   # 无界面读帧率
node tools/match-stats.mjs --classes --seeds 3001-4000      # 全 AI 整局统计，按职业出胜率 / 名次（调平衡用，见“职业系统”；不写 --classes 就是没有职业的对局）
node tools/match-stats.mjs --classes --set CLASSES.mist.q.damageMultiplier=2   # 临时改数跑一批，不动 config.ts
node tools/class-duel.mjs --stage mid --rounds 200          # 职业一对一胜率表
node tools/match-stats/selfcheck.mjs                        # 上面两个统计工具的自检，十来秒
```

### 模型入库（`tools/models-sync.mjs`）

- 作用：对 `assets/models/` 下新的 / 改过的模型调引擎的 `forgeax asset import`（在模型旁边生成 `.meta.json`，要和模型一起提交，不要手改），重新生成索引 `assets/models/imported.generated.ts`，并打印每个槽位现在用的是美术模型还是占位模型、缺什么。不开窗口、不启动预览、不构建。
- `--check` 什么都不写（输出里的 `wouldImport` = 真跑的话会导入哪些文件；`notImportedYet` = 该入库却从没入库过的文件，有就算不通过，例如打开了调试开关却没跑本工具；只是“模型比 `.meta.json` 新”的不算不通过）；`--all` 不管新旧全部重新导入。
- **试验区 `assets/models/_test/` 里的文件默认不入库**（不生成 `.meta.json`、不进索引、不进游戏包）：只有清单 `manifest.ts` 里写着的（槽位的 `file`、`debug.probeAsHero` 打开时的 `debug.probeFile`、`debug.envProbe` 里列着的槽位配的环境试验套件）、或写在命令后面点了名的（如 `node tools/models-sync.mjs _test/rig_test.glb`）、或以前导入过的才会导入。试验件定稿后要进游戏，是把它拷到正式文件夹（`characters/` `monsters/` `props/` `env/`）并改成约定的名字，不是让游戏直接用 `_test/` 里那一份。
- 每次都会用引擎构建时的同一个检查函数核每个 `.meta.json`，输出里 `failures` 为空才算入库成功。覆盖同名模型时引擎会在 `.meta.json` 的 `sourceOverrides` 里留下孤儿键（导入照样报成功，但构建会整个拒收这个模型），工具导入后会自动清掉（`cleanedOverrides`）；`--check` 只报不清。
- 槽位怎么配、动画和染色的约定、验证到哪一步，见 `assets/models/README.md`。

### 无界面截图（`tools/headless-shot.mjs`）

```bash
node tools/headless-shot.mjs <输出目录> --url <preview_url> [--query "auto=1&speed=8"] [--label 名字] [--times 15,45,90] [--width 1600 --height 900]
```

- 先调 `forgeax_run_current_game` 拿到 `preview_url`；脚本只负责打开它，不启动也不停止 Preview。
- 用 Playwright 自带的 Chrome for Testing（`%LOCALAPPDATA%\ms-playwright\chromium-<版本>`，新版无头模式，参数 `--enable-unsafe-webgpu --ignore-gpu-blocklist --disable-gpu-sandbox --use-angle=d3d11 --enable-gpu`），`playwright-core` 从 `%APPDATA%\npm\node_modules` 下的全局包里找。
- 等到"Preparing scene"消失且 HUD 挂上（最多 `--ready-timeout` 秒，默认 90；等不到就直接按时间截），然后在加载完成后的第 N 秒截图。
- 输出：`<label>-t<秒>.png`、`<label>-console.txt`（控制台 + 页面报错）、`<label>-run.txt`（时间线和每张截图时的 HUD 文字）。
- **不带参数截到的是选职业界面**（世界停着等人选）：要看对局就在 `--query` 里写 `class=auto` 或具体职业；`auto=1`、`showcase=N`、`tour=K` 会自动选。
- 拍一闪就没的特效用 `--on "<正则>"`：秒数改成从控制台出现那句话算起，例如 `--query "showcase=16&spot=0" --on "大招·.*前摇" --times 0.9,1.8,2.1`；一轮拍不完会等下一轮。
- `--query` 原样拼到地址后面。`auto=1`（AI 接管 0 号玩家）和 `speed=8`（时间加速）是约定给 HUD 解析的调试参数，对应 `royale-protocol.ts` 的 `autopilot` / `timescale` 命令；是否已实现要看 `assets/ui`。
- 看全套美术用 `--query "showcase=N"`（1 古林 / 2 原野 / 3 废堡 / 4 王座 / 5 特效台 / 6 凋零风暴边 / 7 地图边 / 8 废墟旁 / 9 树林里，固定落在古林环带里最密的树丛 / 10 树后面 / 11 废墟全景 / 12 王座地标 / 13 原野的桦树和石冢 / 14 怪物动作 / 15 古龙全套动作 / 16 职业；10～12、14 和 16 可以再加 `&spot=K` 换站位）：1～4 把 8 档散件、遗物、六种怪（五档普通怪 + 首领）和穿着不同品质的角色摆到主角身边，其中 4 的首领每隔几秒换一代的样子（看各代的大小和热度）；5～9 只站角色；10 把主角、一个敌人和几只怪摆到橡树背后，每隔几秒轮流用三种画法（套件自带材质 / 淡化材质但不开洞 / 正常开洞），控制台会写明现在是哪一种；14 是五档普通怪各一只，跑、边跑边打、追着打、挨打、眩晕、出手时被打死，11.5 秒一轮，`&spot=0～3` 换古林 / 原野 / 废堡 / 王座的地面；16 的 `&spot=0～3` 是裁锋 / 血契 / 逐风 / 雾影各自循环放空格、Q、大招和机制，14 秒一轮，4 是四个职业并排，5 是一个敌人朝主角挨个放四种 Q 的预警（前摇放慢了好截图，控制台写着演到哪一段），6 是八个人同时开大，7～18 把 0～3 搬到古林 / 废堡 / 王座的地面。1～9 和 16 的镜头固定 26 米，10 和 13 用默认的 36 米，11 是 32 米，12 是 48 米，14 是 30 米。只是调试入口，默认关，见 `assets/game/showcase.ts`。
- 截完一定要打开 PNG 看（确认是游戏画面，不是黑屏或报错页）；一次只跑一个。声音和手感仍要真人确认。

## 架构

三层，单向依赖：**sim（规则）→ game（画面）→ ui（HUD）**。

- `assets/sim/`：纯 TypeScript，**不引入引擎**，完全确定（固定步长 1/60 秒、种子随机数，不用 `Math.random` / `Date`）。同样的种子和输入必须得到同样的结果，这是测试和以后联机的基础（只在同一个 JS 引擎版本里成立：Node 和 Chrome 的数学函数最后一位小数可能不同，规则层用到的是 sin、cos、atan2、pow（含 `**`），从生成地图起就有细微差别，所以离线脚本挑出来的种子在网页里不一定重现；要找给网页用的种子，就在无界面 Chrome 里跑规则。以后每台机器各算各的那种联机，要先把这几个函数换成自己写的固定算法）。入口 `createMatch(options)` / `stepMatch(state, inputs)`（`match.ts`），每步产生的事件在 `state.events`。
- `assets/game/` 及其他引擎侧 Pack：表现层。每个 FixedUpdate 调一次 `stepMatch`，读模拟状态去摆实体、管镜头和输入、播特效；**不在这里写规则**。只能引入 `@forgeax/engine` 或 `@forgeax/engine/<facade>`。
- `assets/ui/`：前端 HUD（DOM，挂在 Host 的 `uiRoot` 下的影子 DOM 里）。只通过 `GameHost.port` 收发消息，不直接读模拟状态。现行皮肤是“余烬铸铁”（制作人 2026-12-22 定，规格见 `docs/art-direction.md` 第 10 节）：图放 `assets/ui/art/`，只用 WebP / WOFF2，总共不超过 1.5 MB（选职业的四段 PV 短片 `pv-*.webm` 另算：单段 1.5 MB、合计 5 MB，要登记在 `hud.ui.html.meta.json` 的 `importSettings.resources`，由 `class-pv.ts` 播放和释放，见 `docs/art-direction.md` 10.6）；尺寸一律写 `calc(var(--fx-u) * N)`；铁框是九块小图拼的，不要用 CSS 的 `border-image`（引擎的界面校验不认）。

几条跨层的约定（改职业、怪物、首领、模型之前先看）：

- **局域网对战**（2026-12-31，全文见 `docs/lan-versus.md`）：服务器当裁判，浏览器只是手柄加屏幕。
  - **`assets/net/` 是第四块，纯 TypeScript、只许引入 `./` 和 `../sim/`**（服务器用 Node 直接装载它，`net-portability.test.ts` 守着）：消息和白名单（`net-protocol.ts` / `net-input.ts`）、谁能看到什么（`net-view-policy.ts` 一张表，`net-mask.ts` 照表遮）、只发变了的（`net-sync.ts`）、浏览器端的复制品（`net-replica.ts`）、房间（`net-room.ts`）、录像（`net-log.ts` / `net-audit.ts`）、浏览器端会话（`net-session.ts`）。
  - **“我是几号”一律问 `selfId()`**（`assets/game/self-id.ts`；单机恒为 0，对战里是服务器分的座位）。画面层不要再写死 0 号；只在两局之间、`enterMatch` 之前改。
  - **对战里画面层手上的对局是“复制品”，绝不拿去调 `stepMatch`**：`match-driver.ts` 的 `net !== null` 时走 `net-driver.ts`，每个固定步发一条操作、照服务器发来的补丁改复制品。没收到 `net-join` 命令时一条连接都不开，和单机逐项相同（有对照测试）。
  - **往规则状态里加字段，要去 `net-view-policy.ts` 登记谁能看**（`assets/net/__tests__/` 的“互不干扰”测试会指出漏了什么）；往 `FighterInput` 里加东西要过 `net-input.ts` 的白名单。服务器每一步在 `stepMatch` 之前用只有它知道的钥匙搅一次随机数（`net-rng-veil.ts`），所以对战的局不能拿种子在本地重算，只能拿录像重放。
  - **HUD 的规矩写在 `royale-protocol.ts` 的 `HudNet` 上方**：每包状态都带 `net`，选职业界面兼当房间，选了职业 = 准备好，房主才有“开战”和“再来一局”。

- **职业系统**（2026-12-25；什么时候发生什么，全文在 `assets/sim/CONTRACT-CLASSES.md`）：
  - **`Fighter.classId === null` = 和加职业以前逐项相同**：`class-off.test.ts` 用三个种子的整局结果守着，标准答案是从旧版录的，**不要重录**，变红就是职业的改动漏到了没有职业的局里。只有 `createMatch({ classes: 'auto' })` 才发职业；正式游戏在 `royale.pack.ts` 末尾用 `config: { classes: true }` 打开，测试默认不开（所以多数预算测试量的是没有职业的局；真实对局、人人有职业的账在 `class-dress-session.test.ts`）。总开关是 `CLASS_SYSTEM.enabled`。
  - **代码在哪**：数值在 `config.ts` 的 `CLASS_SYSTEM` / `CLASSES` / `CLASS_MECHANICS`；查表、判断、几何在 `classes.ts`（纯函数；规则、AI、画面和发给 HUD 的数据都用它）；会改状态的规则在 `class-rules.ts`，由 `match.ts` / `movement.ts` / `combat.ts` / `strike.ts` / `damage.ts` 在固定的位置调用；AI 怎么用职业在 `bots.ts` 的 `playClass`，参数在文件开头，只影响 AI。
  - **技能打不打得到只有一份判定**：`skillReaches`。规则、AI 躲避、提醒玩家“这一下朝你来”（`hud-class.ts`）都调它，画面的预警照同一份 `SkillShape` 画（`class-telegraph.test.ts` 随机取点对照）。不要在别的层另写一份几何。
  - **前摇和放出的先后**：按 Q 的那一步锁死方向、写 `cls.cast`、发 `cast-start`，Q 的冷却从这时算；倒数到 0 的那一步先发 `cast-release`（血契的 Q 接着照发旧的 `whirlwind`），再发它打出的 `attack`，按**当时的位置 + 锁死的方向**判定，大招的战意这时才清零。被晕或死了发 `cast-cancel`（死的时候排在 `fighter-death` 前面）。一步里每个人的次序：赤潮的跳 → 选目标 → 前摇到点就放 → 按了 Q 就开始前摇 → 普攻。
  - **改数值必须同时改卡片文案**：说明文字和数写在同一张 `CLASSES` 表里，`class-text.test.ts` 把每句话里的数字和配置逐个比，漏改就红；新写一句带数字的话要去那里登记。
  - **真人的自动普攻认“正在打谁”看 `cls.foeId` / `foeTick`**（只有普攻出手才换人，5 秒内算数；技能打中正在打的人会续时间，顺带扫到的路人不算）。不要改回看“他最近挨了谁的打”：那样追着人打时一放技能普攻就断，清怪时扫到路人又会丢下怪去追他。
  - **AI 换目标有惯性**（`bots.ts` 的 `GOAL_KEEP_TICKS` / `FLEE_KEEP_TICKS`，只对有职业的人）：刚换过目标 0.75 秒内不再换，逃跑的大拐弯至少隔 1 秒，否则会在原地一左一右地抽。要逃、出圈、转移、决战、人到跟前、被人打都是急事，立刻换；正挨打时也不守着战利品。往 `think` 里加新的目标时想清楚它算不算急事。来回掉头每人每分钟应在 4 次以下（`class-bots.test.ts`）。
  - **选职业的流程**：`match-driver.ts` 第一局停在 `selecting`（对局建好了、能画、时间不走），HUD 见到 `HudState.classSelect` 就开界面、发 `select-class`，引擎用**同一个种子**重建对局再开打；按 R 沿用上次的职业，`change-class` 才再停下来选。网址 `?class=cleaver|bloodpact|gale|mist|auto` 直接选好（玩家点过“换职业”以后不再替他选）；`auto=1`、`showcase`、`tour` 每次都自动选；平时停在选职业界面。
  - **战力认职业**：`computeStats` / `computePower` 的最后一个参数是 `classId`，漏传就按没有职业算。AI 换装、对比窗口推荐哪个按钮都看这个数。
  - **打击反馈的归档**（制作人 2026-12-25）：四个 Q 和机制加强是第二档，大招放出来那一下最重，赤潮后面的跳和普攻一样轻，空格不顿（`impact.ts` 的 `skillWeight`）。
  - **调平衡**：先 `--set` 临时改数，64 局看方向（胜率误差约 ±5%），再跑 1000 局定（约 ±1.3%，6 线程约 4 分钟），最后才写进 `config.ts`。`--set` 后面可以跟几个 `路径=值`，只能改对象里的数，写错路径直接报错；`--out` 存原始记录、`--compare 前.json 后.json` 并排比、`--sim <目录>` 量另一份规则。`class-duel.mjs` 是同装备、同阶位、空场地单挑到死，绝对数字不能当强弱，只看改数前后谁涨谁跌。改了这几个工具先跑 `selfcheck.mjs`。
  - **合格线**（制作人定）：至少 1000 局，每个职业胜率 9.5%～15.5%、平均名次 4.2～4.8、单局中位 8～12 分钟。2026-12-25 验收（种子 3001～4000）全部合格：裁锋 13.9% / 4.69、血契 13.6% / 4.52、逐风 10.8% / 4.28、雾影 11.8% / 4.51，单局中位 637 秒。2026-12-28 改了 AI（换目标有惯性、决战里照放大招、挨着打不再反复开关搜刮窗口等）和冲刺挤开以后重新验收，职业数值一个没动，四批种子（3001～4000、7001～10000）共 4000 局合起来全部合格：裁锋 13.8% / 4.67、血契 13.7% / 4.50、逐风 11.0% / 4.23、雾影 11.5% / 4.59，单局中位 649～654 秒。拆成单批看，逐风的名次在 7001～8000 是 4.18，略出线（同一批种子改前也是 4.19；1000 局的名次误差约 ±0.08），离下限最近，以后调平衡先看它。第 1 代古龙击杀者夺冠 31.9%（改前 32.4%，一直低于观察区间 40%～55%），裁锋和血契互杀 55 : 45（改前 54 : 46）；决赛死在怪手里的从约 2% 涨到约 4%（大招会吵醒首领）。**这是 AI 打 AI 的胜率，不等于真人手感**，手感要真人试玩。

- **怪物档位**：普通怪 1～5 档（棘妖 / 荒牙狼 / 灰疤兽人 / 烬鳞龙裔 / 烬冠禁卫），首领烬冠古龙是 `BOSS_TIER`，全图只有 1 只、永远是 `state.monsters` 的最后一只。三层判断“是不是首领”一律用 `m.tier === BOSS_TIER`，按档位查表一律用 `monsterTierSlot`，不要写死数字、不要自己写 `tier - 1`。
- **首领换代**：首领被击败后，下一轮缩圈缩完的那一步在中心生成更强的下一代（沿用同一只怪、同一个 id，`Monster.generation` 加 1，发 `boss-spawn` 事件）；倍数和掉落规则在 `config.ts` 的 `BOSS_GENERATION`，纯函数在 `monsters.ts`。画面层按代数放大、换“热度”外观（`monster-view.ts` 的 `bossScale` / `bossLookLevel`），HUD 的名字、横幅、播报、倒计时在 `assets/ui/hud-format.ts`。
- **怪物很多（总数上限 `MONSTER_TOTAL_BUDGET`）**：`assets/sim/monster-grid.ts` 是每步整张重建的空间网格，只用来加速“找附近的怪”，不是对局状态，结果必须和全表循环完全一样（有开关和对照测试）。画面层不按怪物总数建实体：每档一个身体池，只给镜头附近的怪用。
- **美术模型**：槽位清单 `assets/models/manifest.ts`（手改）→ 入库工具生成索引 `imported.generated.ts`（不手改）→ `assets/game/model-registry.ts` 加载；用法在 `model-hero-layer.ts` / `model-monster-layer.ts` / `model-loot-kit.ts`。槽位没文件、加载失败都退回代码拼的占位模型。现在接了战士、六种怪（2026-12-22 全齐）和四个环境套件（古林、原野、废堡、王座，都是第 1 版），共十一个槽位；还是占位的只剩散件、遗物、断崖。战士槽位就绪后，占位木偶的部件实体和只给它用的材质会真的删掉（`actor-view.ts` 的 `retirePuppet`），槽位失效时再建回来。
  - **同屏模型上限**是清单里的 `maxInstances`（棘妖 40 / 狼 24 / 兽人 20 / 龙裔 10 / 禁卫 10 / 古龙 1）：每加 1 个，带网格的实体最坏就多 1 个；满了近的优先，最远的那只用占位样子。模型比占位造型矮很多时要写 `labelHeight`，不然血条飘在半空。
  - **动画的先后**：摆画面的系统 `royale-view` 必须写明排在引擎的 `AnimationPlayback` 之前，否则每次换动作都会闪一帧张开双臂的初始姿势（`model-session.test.ts` 守着）。
  - **古龙的动作**（第 3 版）：三段攻击首尾相接，前一段的结尾就是后一段的蓄力（规则里出手当步结算、没有前摇），所以片段 2.3 秒比出手间隔 1.8 秒长，别去“修正”它，`manifest.ts` 里三段的先后也不能乱换。飞下来、怒吼、喷火（`dragon-fire.ts`，1 个实体）、砸地和镜头抖动都只是画面，由 `model-monster-layer.ts` 按动作播到哪来报，不碰规则。看全套动作用 `showcase=15`。
  - **边跑边打**：上半身和下半身各有一份权重、各自淡入淡出（`clip-map.ts` 的 `lower` / `upper`），遮罩由 `model-instance.ts` 照权重算；不要改回当帧换遮罩，武器会一帧跳出去（`overlay-blend.test.ts` 守着）。
  - **主角（`selfId()`，单机是 0 号）更显眼**（制作人 2026-12-24）：放大 1.4 倍、全身底色 ×1.6，只改画面，碰撞和攻击距离不变（`self-look.ts`；有职业时斗篷、披风这些大块布和标志件上的旧钢少提亮，否则发白，数在 `SELF_LOOK.cloth` / `sign`）；另有一盏补光和一盏身后的冷光跟着他（`glow-lights.ts` 的 `hero…`）。量模型原本尺寸 / 颜色的测试先调 `setSelfLook(false)`。
  - **打击反馈**（制作人 2026-12-24 定的三档：普通只闪白；暴击 / 回旋短顿加轻震；击杀 / 大阶 / 古龙砸地最重）：时长和幅度全在 `impact.ts` 的 `IMPACT`。“顿”只停出手者和挨打者的动作，位置照常跟规则走，不要用引擎的时间缩放。闪白是提亮的网格副本，盖在当前网格上，不占材质。雾影的雾刃打中人时，火花、暴击星、闪白和挨打的动作等刃尖飞到才亮，打死时爆开的土和烟团也等（`hitLag` / `bladeLag`，飞多快在 `blade-flight.ts`），别的都当场亮。声音在 `assets/ui/sfx.ts`，古龙的大动静由引擎发 `br-impact`。
  - **职业的声音**（2026-12-28）：自己放出来的走 `skill` 事件，16 米内别人放出来的走 `other-cast`（按远近 0.35～0.7 倍，永远比自己的轻；事件是整步跑完才发的，所以当场打死自己的那一下要看 `deathTick` 才发得出来，只判断 `alive` 会漏）。赤潮的低鸣是唯一的持续声：HUD 每收到一包状态就 `hum(true)` 续一次，断了 0.3 秒自己收，所以倒下、重开、加速、切后台都不会留尾巴，不要改成定死 4 秒的长音。改响度要量，不要凭感觉加：普通命中约 −37 LUFS，Q 放出 −26～−34，大招 −20～−25，低鸣约 −33。
  - **按职业换装**（2026-12-25）：清单的 `classes`（类型和规则在 `model-slots.ts`），节点叫 `sign_ / weapon_ / helmet_ / armor_<职业>`，文件里有就用、缺哪件哪件退回；别的职业的节点用 `stowNodes` 收起来，不占实体，不要改成只是藏着（8 个人会多 128 个实体）。模型有 `sign_<职业>` 就不画代码拼的背饰。没装备时手上的职业武器压成旧铁色（`BARE_IRON`）。战士文件现在是第 5 版，四套装束都在里面；节点表见 `assets/models/README.md` 第 4 节。逐风的两条飘带有自己的 6 根骨骼（`ribbon_l1～3` / `ribbon_r1～3`，挂在 `spine2` 下），怎么飘、怎么落地全写在模型的 10 段动作里，代码不管；以后加新动作也要给这 6 根写转动，不然播那一段时飘带是僵的。雾影的斗篷用自己的一块布 `team_cloth_mist`（清单 `classes.cloth`）。
  - 不关心角色的测试用 `__tests__/character-slots.ts` 的 `manifestWithoutCharacters()` 明确停用角色槽位，不要靠“反正加载不出来”。
- **职业技能的特效**（2026-12-25，`class-ult*.ts`）：每人一张“画布”（1 个实体，格子数固定、每帧原地改写），八个人共用一张总图 `assets/fx/class-fx.png` 和 1 个材质；颜色靠顶点色，所以加特效先想能不能画进现有的画布和格子，不要另建实体或材质。
  谁在什么时候画归 `class-ult.ts`（前摇和持续照规则状态画，放出来和打中人从事件来，收尾看“上一帧还在、这一帧没了”），怎么画在 `class-ult-<职业>.ts`。贴地的那一层不能超出判定范围（`class-ult.test.ts` 量着）。离焦点 45 米以外不画，同屏超过 5 个人时远的只画贴地那一层。
  预警的形状和亮度、赤潮的伤害范围不靠贴图（`class-patch.ts` / `class-looks.ts`），总图加载不出来时照样看得见。改了图：`python tools/class-fx-sheet.py <原图目录>` → 重新导入，格子位置在工具和 `class-ult-sheet.ts` 各有一份，改一处必须改两处。
- **画面后期**（制作人 2026-12-24）：全图统一暖光冷影的调色表 `grade-lut.ts`（越鲜艳动得越少，队伍色和品质色不变）；远处薄雾 `environment.ts` 的 `HAZE`（按镜头距离的倍数，主角身上没有）；四周压暗在 `hud.ui.css` 的 `.vignette`；画面画满屏幕真实像素（`engine-settings.ts` 给上限，`assets/ui/canvas-sharpness.ts` 按屏幕封顶）。
  试过不用的：SMAA（暗处边缘有锯齿）、MSAA（每帧多约 2 毫秒，只干净一点点）、景深（会糊掉敌人）、自动曝光。墨线画风已废除，代码存在标签 `archive/ink-style`。
- **两条硬预算**（`royale.pack.ts`）：带网格的实体 `MESH_ENTITY_BUDGET`（900）、材质 `MATERIAL_BUDGET`（93；2026-12-25 以前是 60，多的 33 个是四个职业的装束 32 和职业技能的特效总图 1），含美术模型占的；是帧率保险。**2026-12-24 制作人放宽**：面数、材质、实体等美术资产上限可以突破，底线改为最挤的混战不低于 50 帧（2560×1440，RTX 2060），性能优化以后再说；真要超时先实测帧率，再改这两个常量。超了只在控制台打一行 `[budget] 超出预算…`。
  **真实对局的账**（`class-dress-session.test.ts` 实测，8 个人每个职业 2 个、六种怪和四个环境套件都在）：材质开局 52、最坏 83 / 93，带网格的实体最坏 827 / 900（任何地图不超过 832）。按现规格把清单上的模型全部接完，**推算**材质 94（比上限多 1 个，2026-12-28 雾影的布占掉的；散件和遗物到货时再定是调上限还是省一个）、实体不超过 876（不含断崖套件，它的材质名额 2026-12-23 给了水面）。
  另有两本没有职业的人的账，拆开看每一块占多少用：不算环境套件（`hero-session.test.ts`）材质 38 / 45、实体最坏 782；接了四个环境套件（`all-kits-session.test.ts`）材质 51 / 58、实体最坏 803。782 是 `env-rules.ts` 那条等式的起点。最坏值和材质数有断言钉着。战士模型中途失效时实测材质 55，首领烧着时 56。
  这笔余量有两个前提：① 要染色的材质（`team_cloth` / `gear_metal` / `gear_trim`，和职业各自的 `gear_metal_…` / `gear_trim_…`）自带底色是纯白、镶边不带自发光——不满足的那个材质会自动退回“每种颜色一个材质”，控制台有 `[models] … 不能用顶点色染色` 的警告；② 每个环境套件只用 `docs/asset-list.md` 3.5 规定的 1～3 个材质。接带材质的新模型前先看 `assets/models/README.md` 第 6 节。
- **染色分两条路**（`model-registry.ts` 的 `tintPlan` 定，判定和账本在 `model-vertex-tint.ts`）：
  - **顶点色（不占材质）**：队伍色、装备金属色、不发光的镶边色（品质 0）写在网格副本的顶点色里（`tintedMesh`），材质用模型自带的。网格副本建了就留到登记处拆除，句柄一直有效，可以存、可以跨帧比较。地上散件的金属色、所有品质光（光柱 / 光环 / 刀光，1 个 `materials.beam` + 每档颜色一张网格，`beam-tint.ts`）也是这条路。
  - **材质（占预算）**：会发光的镶边（品质 1 以上）和首领的热度。战士身上的用 `acquireTint` / `releaseTint`、首领的用 `acquireVariant` / `releaseVariant` **按使用借还**，没人用就当场归还、再用时重建，所以**归还后旧句柄就作废了、再借拿到的是新句柄，不要把借来的句柄存起来以后再用或跨帧比较**；只查不建用 `peekTint` / `peekVariant`。顺序一律是先借新的挂上、再还旧的。地上散件的发光镶边是常驻的 `tint()`（槽位现在没有模型）。
  - 验收看控制台那一行 `[models] 顶点色染色：网格 N 份，退回 M 处`：`退回` 必须是 0，后面不能跟“不合规格…的材质”（对应 `registry.vertexTintFallbacks` / `vertexTintBlocked`）。要染色的槽位加载时不要加 `usage: 'render'`（读不出网格数据，会整条退回材质染色）。
  - `materials.ts` 里公共材质**建的先后不能调换**（`glowSoft < glowAdd < blobShadow < beam < wall`）：半透明的东西叠在同一个世界 Z 上时，引擎按材质句柄大小决定谁先画（`loot-views.test.ts` 守着）。
- **世界地形**（2026-12-23，全貌和改之前要知道的事见 `docs/world-terrain.md`）：
  - 高低**只是画面**，规则还是平面；规则上只多了“深水和岩坎走不进去”（`world-terrain.ts` 的 `blockedDistance`）。数值全在 `config.ts` 的 `WORLD`，那里的方位角 90 度在画面**左边**（+X 在左）。
  - **旧地图不要删、不要改结果**：`generateMap` / `terrainHeight` / 不带参数的 `createHeightField()` / `planDecor` / `groundColor` 只给金样测试（`scenery-golden.test.ts`）当固定考题，游戏用的是 `generateWorldMap` / `worldTerrain()` / `createWorldField()` / `planWorldDecor` / `worldGroundColor`。制作人定的是“底片不动”，两份 `*.baseline.json` 永远不重录。看一张地图是哪一套：`GameMap.terrain === 'world'`。
  - 摆东西按**踩在哪一层**选高度：人、怪、散件、光圈用 `field.sample`（桥上是桥面），贴花和摆设用 `field.ground`，大片半透明的面（风暴压暗、圈线）用 `field.cover`。
  - 会走路的东西隔着水或坎时必须走 `world-water.ts` 的绕路（`detourAroundWater`），直线冲会顶在岸边不动；改了河、坎、桥以后 `routePieces()` 必须还是 1。
  - 水面是 1 张网格 1 个材质（`water-view.ts` + `assets/materials/water.wgsl`）；测试里没有资源包，夹具用 `water-fixtures.ts` 的 `memoryWaterSource` 顶替，不顶替材质数会少 1。
  - 小地图的地形底图由引擎画好发给 HUD（`br-minimap` 消息），HUD 不读规则层。
  - **地面细节**（2026-12-28，全文见 `docs/ground-detail.md`）：地面按地貌混草 / 土 / 碎石 / 岩面四层代码生成的细纹理，仍然只占 1 个材质（`ground-material-view.ts` 换上新的、还掉旧的）。可调数全在 `ground-look.ts`，改它不用重编着色器；着色在 `assets/materials/ground.wgsl`。加载不出来时照原来的画法，控制台有一行 `[ground]`。调试参数 `?ground=0～1` 调强弱、`?ground=old` 换回旧材质，`?probe=1[&dist=N]` 给量数工具报屏幕位置，都是默认关。三方审查和改后量数的验收还没做。
  - 看风景用 `--query "tour=K"`（0 全图俯瞰、1 王座山丘、2 桥、3 镜湖……到 14）。
- **场景摆设读美术模型（环境套件 `env.*`）**：
  - **规则表** `assets/game/env-rules.ts`（纯数据，Node 能直接读，不要引入引擎）：哪个节点顶替哪种树 / 石头、废墟的哪一段、地标的哪个构件、哪种小件，占地 / 限高 / 影子。加一种摆设先在这里登记。
  - **总管** `env-props.ts`：根插件只和它打交道（`beginMatch` / 每帧 `refresh` / `meshEntityCount`）。四个规划器（`env-plan-obstacles / ruins / landmark / decor.ts`，纯函数）出“每种节点一批矩阵 + 接管表”，占位那一头（`scenery.ts` / `landmark.ts` / `ground-decor.ts`）照接管表少画。
  - **后端** `env-instances.ts`：一种摆设一个实体（引擎的 `Instances`），矩阵写之前自己核一遍（引擎的 ECS 不核）。同一种节点只能有一批。
  - **接了四个套件**（2026-12-22，制作人定的）：古林 9 种节点、原野 3 种、废堡 12 种、王座 4 种，量数钉在 `forest-kit` / `plains-kit` / `ruins-kit` / `throne-kit.test.ts`，预算钉在 `all-kits-session.test.ts`。断崖（`env.cliff_kit`）没有文件；倒木、界碑、立石、高草、篱笆、车轮、地面裂纹先放下。王座 1.5 倍、断拱左右对称、断墙高端挨着转角、碎石放大是制作人 2026-12-24 定的；塔门朝向、石冢大小这类观感问题还等制作人定，记在 `assets/models/README.md` 第 6 节，**没定之前不要自己改规则表去“修”**。
  - **树挡住人就变半透明**（2026-12-22）：每帧 `tree-fade.ts` 挑出要露出来的人（主角、他的目标、正看的掉落物、被挡住的角色和 18 米内的怪，最多 8 个），写进每个带树套件的淡化材质，着色器 `assets/materials/tree-fade.wgsl` 沿“人 → 镜头”抽掉网点。
    哪些节点会淡化登记在 `env-rules.ts` 的 `FADE_RULES`（每行多 1 个材质），洞的大小、浓度、快慢全在 `fade-cut.ts`。开洞公式在 `.wgsl` 和 `fade-cut.ts` 各有一份，改一处必须改两处。淡化材质加载不出来时树照常用自带材质，控制台有一行 `[fade]`。树是抽网点、不是真半透明，影子始终完整；以后要是换时间性抗锯齿（TAA / TSR），网点会糊，得重调。
  - **没到货的槽位零影响**：拿掉环境套件时全部是占位，实体 / 材质数和接这条线之前完全一样（`scenery-golden.test.ts` 逐顶点对着改前样本；`env-session.test.ts` 守着两条预算）。要量“没有套件”的测试一律用 `env-probe-tools.ts` 的 `importedWithoutEnvKits()` 当对照，不要拿默认装机当对照（默认装机现在带着四个套件）。套件到货后，缺节点 / 太高 / 原点不对 / 放不进碰撞圆 / 会挡首领场地的，只有那一处（废墟是那一组部件）退回占位，控制台留一行 `[env]`。
  - **调试开关用完改回**：清单的 `debug.envProbe`（默认 `[]`）列上槽位，就改用 `_test/env_probe_*.glb`（古林 / 原野 / 废堡 / 王座四个，断崖没有）。开：写槽位 → `node tools/models-sync.mjs` → 构建；关：改回 `[]` → 删 `_test/env_probe_*.glb.meta.json` → 再跑一次 `models-sync`（有测试守着“关着时磁盘上没有那些 `.meta.json`”）。细节在清单 `debug.envProbe` 旁边的注释里。测试小人 `debug.probeAsHero`（默认 `false`）现在也是同样的三步：开：改 `true` → `models-sync` → 构建（只改开关不入库，战士会退回占位木偶，`--check` 也会报不通过）；关：改回 `false` → 删 `_test/pipeline_probe.glb.meta.json` → 再跑一次 `models-sync`（同样有看门测试；测试里用的是存档 `__tests__/pipeline-probe.import-record.json`，不依赖磁盘上有没有入库）。还有 `model-hero-layer.ts` 的 `tintCompare`（顶点色 / 材质染色同屏对照）。都是看完改回默认。
  - **构建时间**：预览工具“构建 + 起预览”只给 150 秒。2026-12-22 做了两件事：① `assets/build/build-cache.pack.ts` + `forge.json#roots.build`，有这个构建插件在，引擎才会缓存模型的导入结果，**不要删**；② 上面说的压缩补丁。四个套件和六种怪都接着时实测：缓存在的时候 60～80 秒，缓存空的时候 3～4 分钟，**超过 150 秒**。新克隆、改任何 `.wgsl`、改引擎启动设置（`engine-settings.ts`）、换引擎文件、打补丁或还原以后缓存是空的，要先在命令行跑一次 `forgeax project build`，再叫预览工具。
  - **一次搬给显卡的数据有上限**（`assets/build/engine-settings.ts`，由上面那个构建插件递给引擎）：引擎默认 256 MiB，超了游戏直接停掉，所以调到 768 MiB；现在全部贴图 459 MiB（含职业特效总图 12）、其余约 185 MiB，一次全搬还剩 120 MiB 左右。加模型时 `engine-settings.test.ts` 会重新算账，红了先想贴图能不能做小。
  - 没做的：断崖套件（`env.cliff_kit`，没有任何节点登记，也没有材质名额了）、沿路小件的摆放、立石和高草（节点登记了但关着）。看废墟、地标、原野的摆设用 `showcase=11～13`，不用再临时改 `showcase.ts`。

- **键盘移动的手感**（2026-12-28，分支 `claude/smooth-move`，**等制作人试玩定档**）：全在画面层，规则层收到的还是每步一个方向。三档 `move-feel.ts`：0 经典（老办法）/ 1 顺滑 / 2 顺滑＋对准，网址 `?move=N` 换档，这个分支默认 2。
  三块各一个文件：`move-keys.ts`（相反的键后按的算数、斜走松键宽限 3 步）、`move-steer.ts`（换方向按 900 度 / 秒过渡，掉头和按技能键的那一步不过渡）、`move-assist.ts`（朝散装备 / 遗物 / 别的玩家那边按时对准它，怪不算）。数值都是文件开头的常量；定档前不要删“经典”档。
  **冲刺跟着对准走**（制作人 2026-12-28 看过对比短片后定）：第 2 档按空格是朝正对准的目标冲，不是朝按键的正方向；按技能键的那一步只关掉松键宽限和转向过渡，不关对准（`move-feel.test.ts` 守着）。不要“修”成只听按键。

契约文件（改之前要想清楚，三层都依赖它们；不要改已导出的名字和结构）：

| 文件 | 内容 |
|:--|:--|
| `assets/sim/config.ts` | **全部玩法数值的唯一来源**（人数、缩圈时间表、属性、技能、职业 `CLASS_SYSTEM` / `CLASSES` / `CLASS_MECHANICS`、装备表、怪物档位和数量、首领换代 `BOSS_GENERATION`、AI 参数）。改数值只改这里 |
| `assets/sim/types.ts` | 模拟状态的类型，以及各 sim 模块必须导出的接口（见文件末尾的注释块）。职业：`ClassId` / `ClassSkillId` / `StyleTier` / `ClassProc`，`Fighter.classId` / `cls`（`ClassState`，前摇是 `CastState`）/ `autoKeepMain`，事件 `cast-start` / `cast-release` / `cast-cancel` / `class-proc` / `ult-ready` / `style-tier`，开局选项 `classes` / `humanClasses` |
| `assets/sim/classes.ts` | 职业的纯函数，规则、AI、画面和发给 HUD 的数据（`hud-class.ts`）共用：`classOf` / `skillConfig` / `nextCast` / `ultReady` / `effectiveSpeed` / `skillReaches` / `styleTier` / `hasMainAffix` 等 |
| `assets/sim/CONTRACT-CLASSES.md` | 职业的规矩：按键、前摇、战意、治疗和护盾、四个职业、一步里的先后。数字以 `config.ts` 为准 |
| `assets/shared/royale-protocol.ts` | 引擎 ↔ HUD 的消息格式：`HudState`（`br-hud`，含首领状态 `boss`、职业面板 `self.cls`、选职业 `classSelect`）、`HudEvent`（`br-event`，含 `boss-spawn` / `boss-kill`，职业的 `cast` / `other-cast` / `class-proc` / `ult-ready` / `style-tier`）、`HudCommand`（`br-command`：`restart` / `autopilot` / `timescale`，搜刮和设置的几条，职业的 `select-class` / `change-class` / `auto-keep-main`）。没有职业时，和职业有关的字段一律不带 |
| `assets/net/net-protocol.ts` | 局域网对战两头的消息格式（`NET_PROTOCOL` 版本号、各条消息、补丁 `NetPatch`、底稿 `NetBase`）。改了就要加版本号，服务器和网页必须是同一版 |
| `assets/models/manifest.ts` | 模型槽位清单：每个槽位用哪个文件、怎么摆、动画叫什么、哪些材质要染色，以及几个调试开关（`debug.*`，默认都是关）。槽位名（如 `character.hero`、`monster.thornling`）被画面层和测试引用 |

`forge.json#roots` 的 GUID 由各根 Pack 的 packageId 和输出键派生，不是手写的；改了 Pack 的 packageId 就要同步 `forge.json`。

发现引擎或模板的问题记到 `docs/feedback.md`。

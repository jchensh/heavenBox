// 天宫大逃杀的最小验收脚本：只等游戏把"状态读取口"（read projection）注册好，读一次状态、截一张图。
// 运行方式（会启动浏览器，本机必须带 --headless true，且一般不用它，画面检查走 tools/headless-shot.mjs）：
//   npx --no-install forgeax project play scripts/playthrough.mjs --headless true --json
// PlayContext 的全部帮助函数见 skills/forgeax-engine-authoring/references/api/play.md。
// 游戏只注册一个读取口时，play.state() / play.waitFor() 不用写 read 名字；
// 以后注册了多个，就在这里补上 { read: '<读取口 id>' }，并把真正的玩法步骤（移动、放技能、打怪）加进来。

/** @param {import('@forgeax/engine/devkit').PlayContext} play */
export default async function playthrough(play) {
  const state = await play.step('等状态读取口就绪', () =>
    play.waitFor((s) => s !== null && s !== undefined, { timeoutMs: 60_000 }),
  );
  await play.screenshot('loaded');
  return { state };
}

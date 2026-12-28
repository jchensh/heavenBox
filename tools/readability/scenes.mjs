// 默认的场景清单：量可读性时每次都拍这一套，改前改后才比得了。要加场景就在这里加一行（或者用 --scenes 给一份自己的 JSON）。
//   id    ：文件名前缀，也是报告里的名字；
//   set   ：归到哪张汇总表（default = 默认镜头 36 米，是验收看的那张；far = 最远 48 米；near = 展台原本的 26 米；motion = 怪物动作展台；match = 真实对局）；
//   query ：网址参数。probe=1 和 seed 由工具自己加，这里不用写；
//   times ：加载完成后第几秒量（可以写几个）；
//   note  ：这一景看的是什么。
// 展台 1～4：8 档散件、遗物、六种怪和穿着不同品质的战士围着主角站好不动，四个环带各一处（见 assets/game/showcase.ts）。
// 都固定用同一个地图种子（SEED），不然每次打开是另一张地图、另一个站位。

/** 固定的地图种子。换了它，所有场景的站位都会变，改前改后的数就不能直接比了。 */
export const SEED = 11;

const RINGS = ['古林', '原野', '废堡', '王座'];

export const DEFAULT_SCENES = [
  ...RINGS.map((name, i) => ({ id: `ring${i}-d36`, set: 'default', query: `showcase=${i + 1}&dist=36`, times: [10], note: `${name}展台，默认镜头 36 米` })),
  ...RINGS.map((name, i) => ({ id: `ring${i}-d48`, set: 'far', query: `showcase=${i + 1}&dist=48`, times: [10], note: `${name}展台，镜头拉到最远 48 米` })),
  ...RINGS.map((name, i) => ({ id: `ring${i}-d26`, set: 'near', query: `showcase=${i + 1}`, times: [10], note: `${name}展台，展台原本的 26 米` })),
  ...RINGS.map((name, i) => ({ id: `motion${i}`, set: 'motion', query: `showcase=14&spot=${i}`, times: [9, 13], note: `五档怪在${name}的地面上跑和打（30 米，动作做到一半的样子）` })),
  { id: 'match', set: 'match', query: 'auto=1', times: [12, 30, 55], note: '真实对局（AI 代打 0 号玩家，默认镜头 36 米）；每次打开的时刻差几帧，站位只是大致相同' },
];

export const SET_TITLES = {
  default: '默认镜头 36 米（验收看这张）',
  far: '镜头拉到最远 48 米',
  near: '展台原本的 26 米',
  motion: '怪物动作展台 30 米（跑着、打着的样子）',
  match: '真实对局，默认镜头 36 米',
};

/** 场景 → 完整的网址参数（补上 probe=1 和固定种子）。 */
export function sceneQuery(scene, seed = SEED) {
  return `${scene.query}&seed=${seed}&probe=1`;
}

/**
 * 生成“流程探针”模型 assets/models/_test/pipeline_probe.glb（纯代码生成，不依赖任何外部素材）。
 *
 * 用途：在美术的正式模型到货之前，用一个真的带骨骼、带动画、带贴图的 glb 把
 * “导入 → 登记 → 加载 → 摆进场景 → 播动画 → 染色 → 按名字显示 / 隐藏部件”整条路走一遍。
 * 它按 docs/asset-list.md 里人类战士的命名约定做了一个“同构的最小版”——正式战士最容易出错的几件事它都有：
 *   节点   rig_probe（根）/ hips → spine → head、socket_weapon_r；hips → leg_l、leg_r（6 根骨骼）
 *          body、team（蒙皮网格）/ helmet_a（蒙皮到 head 的装备件）/ weapon_a（100% 蒙皮到挂点骨骼 socket_weapon_r 的装备件）
 *          —— 武器不能做成“挂在骨骼下面的刚性网格”：引擎里一个材质要么是蒙皮用的、要么是不蒙皮用的，
 *             gear_metal / gear_trim 已经用在蒙皮的头盔上，再用到不蒙皮的武器上，武器就画不出来（控制台刷 material-skin-attr-missing）。
 *             这个探针的上一版就是那样做的，在真实画面里看到 8 个小人都没有武器，才发现这条规则。
 *   材质   body（8×8 底色贴图）/ team_cloth（浅灰白贴图，等着被染色）/ gear_metal（浅钢灰贴图）/ gear_trim（近白贴图 + 自发光贴图）
 *          weapon_a 和 helmet_a 各是“一个网格、两个材质位”（gear_metal + gear_trim）——引擎会并成一个带两个材质位的网格
 *   动画   idle（1.0 秒）/ run（0.6 秒，两条腿前后摆）/ attack_1（0.5 秒，命中帧在最开头：见 asset-list 的“命中时间”）
 * 尺寸：米，+Y 朝上，脸朝 +Z（鼻子那一小块在 +Z 一侧），脚底 y = 0，身高 1.65。
 *
 * 用法（项目根目录）：node tools/make-probe-glb.mjs
 * 同样的输入永远得到同样的字节（没有时间戳和随机数）。注意：不管带什么参数，运行它都会重写那个 glb（内容没变时字节一样，只是修改时间变了）。
 *
 * 这个模型平时不入库（磁盘上没有它的 .meta.json，不进索引、不进游戏包），只有清单 assets/models/manifest.ts 的 debug.probeAsHero 打开时才入库，
 * 开 / 关的步骤写在那个开关旁边。测试用的是存下来的一份导入登记（assets/game/__tests__/pipeline-probe-fixture.ts）；
 * 改了这里的节点 / 材质 / 动画以后，model-pipeline.test.ts 的“索引和真实文件对得上”会失败，按那个辅助文件开头写的办法更新存下来的登记。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'models', '_test', 'pipeline_probe.glb');

// ── 极小的 PNG 编码器（8 位 RGBA，不压行过滤）。
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function encodePng(size, pixel) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y += 1) {
    const row = y * (1 + size * 4);
    for (let x = 0; x < size; x += 1) raw.set(pixel(x, y), row + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ── 几何：一堆方块，每块绑到 1 根骨骼上（刚性蒙皮）。
const FACES = [
  // 法线，和这个面上的两条切向（u, v）
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
];
function boxes(list, skinned) {
  const pos = [], nor = [], uv = [], joints = [], weights = [], idx = [];
  for (const { c, s, joint } of list) {
    for (const [n, u, v] of FACES) {
      const base = pos.length / 3;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        for (let k = 0; k < 3; k += 1) pos.push(c[k] + (n[k] + u[k] * a + v[k] * b) * s[k] * 0.5);
        nor.push(...n);
        uv.push((a + 1) / 2, 1 - (b + 1) / 2);
        if (skinned) {
          joints.push(joint, 0, 0, 0);
          weights.push(1, 0, 0, 0);
        }
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { pos, nor, uv, joints, weights, idx };
}

// ── glb 组装。
const chunks = [];
let byteLength = 0;
const bufferViews = [];
const accessors = [];
function view(buffer, target) {
  const pad = (4 - (byteLength % 4)) % 4;
  if (pad > 0) {
    chunks.push(Buffer.alloc(pad));
    byteLength += pad;
  }
  bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: buffer.length, ...(target === undefined ? {} : { target }) });
  chunks.push(buffer);
  byteLength += buffer.length;
  return bufferViews.length - 1;
}
function accessor(array, type, componentType, target, minMax = false) {
  const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type];
  const typed = componentType === 5126 ? new Float32Array(array) : new Uint16Array(array);
  const acc = { bufferView: view(Buffer.from(typed.buffer), target), componentType, count: typed.length / size, type };
  if (minMax) {
    acc.min = Array.from({ length: size }, (_, k) => Math.min(...array.filter((_, i) => i % size === k)));
    acc.max = Array.from({ length: size }, (_, k) => Math.max(...array.filter((_, i) => i % size === k)));
    acc.min = acc.min.map(Math.fround);
    acc.max = acc.max.map(Math.fround);
  }
  accessors.push(acc);
  return accessors.length - 1;
}
function primitive(list, material, skinned) {
  const g = boxes(list, skinned);
  return {
    attributes: {
      POSITION: accessor(g.pos, 'VEC3', 5126, 34962, true),
      NORMAL: accessor(g.nor, 'VEC3', 5126, 34962),
      TEXCOORD_0: accessor(g.uv, 'VEC2', 5126, 34962),
      ...(skinned ? { JOINTS_0: accessor(g.joints, 'VEC4', 5123, 34962), WEIGHTS_0: accessor(g.weights, 'VEC4', 5126, 34962) } : {}),
    },
    indices: accessor(g.idx, 'SCALAR', 5123, 34963),
    material,
    mode: 4,
  };
}

// 骨骼在模型空间里的位置（都只有平移，逆绑定矩阵 = 反向平移）。
const JOINT_WORLD = [[0, 0.5, 0], [0, 0.9, 0], [0, 1.3, 0], [0.3, 1.0, 0], [-0.1, 0.5, 0], [0.1, 0.5, 0]];
const HIPS = 0, SPINE = 1, HEAD = 2, HAND = 3, LEG_L = 4, LEG_R = 5;
// 材质编号：0 body，1 team_cloth，2 gear_metal，3 gear_trim。
const meshes = [
  {
    name: 'body',
    primitives: [primitive([
      { c: [0, 0.7, 0], s: [0.4, 0.4, 0.25], joint: HIPS },
      { c: [-0.1, 0.25, 0], s: [0.16, 0.5, 0.2], joint: LEG_L },
      { c: [0.1, 0.25, 0], s: [0.16, 0.5, 0.2], joint: LEG_R },
      { c: [0, 1.1, 0], s: [0.5, 0.4, 0.28], joint: SPINE },
      { c: [0, 1.5, 0], s: [0.25, 0.3, 0.25], joint: HEAD },
      { c: [0, 1.5, 0.15], s: [0.06, 0.08, 0.06], joint: HEAD },
      { c: [0.3, 1.0, 0], s: [0.12, 0.4, 0.12], joint: HAND },
    ], 0, true)],
  },
  { name: 'team', primitives: [primitive([{ c: [0, 1.0, 0.16], s: [0.3, 0.5, 0.04], joint: SPINE }], 1, true)] },
  {
    // 武器：剑身（gear_metal）+ 护手和配重球（gear_trim），一个网格两个材质位；100% 蒙皮到挂点骨骼（模型空间里手在 [0.3, 1.0, 0]）。
    name: 'weapon_a',
    primitives: [
      primitive([{ c: [0.3, 1.4, 0], s: [0.06, 0.7, 0.02], joint: HAND }], 2, true),
      primitive([{ c: [0.3, 1.04, 0], s: [0.2, 0.04, 0.05], joint: HAND }, { c: [0.3, 0.9, 0], s: [0.06, 0.06, 0.06], joint: HAND }], 3, true),
    ],
  },
  {
    // 蒙皮的头盔：盔体（gear_metal）+ 盔顶的脊（gear_trim），跟着 head 骨骼动。
    name: 'helmet_a',
    primitives: [
      primitive([{ c: [0, 1.62, 0], s: [0.3, 0.14, 0.3], joint: HEAD }], 2, true),
      primitive([{ c: [0, 1.73, 0], s: [0.05, 0.1, 0.26], joint: HEAD }], 3, true),
    ],
  },
];

const ibm = [];
for (const [x, y, z] of JOINT_WORLD) ibm.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1);
const ibmAccessor = accessor(ibm, 'MAT4', 5126);

const quatX = (a) => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
const quatZ = (a) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
// 节点编号：0 根，1 hips，2 spine，3 head，4 socket_weapon_r，5 leg_l，6 leg_r，7 body，8 team，9 helmet_a，10 weapon_a
// 约定“每个片段都给全部骨骼打关键帧”：下面每个片段都写满 6 根骨骼（不动的写绑定姿势），和对美术的要求一致。
const REST_T = { 1: [0, 0.5, 0] };
const still = (node, end) => ({ node, path: 'rotation', times: [0, end], values: [quatX(0), quatX(0)] });
function clip(name, channels) {
  const samplers = [];
  const out = [];
  for (const { node, path, times, values } of channels) {
    samplers.push({
      input: accessor(times, 'SCALAR', 5126, undefined, true),
      output: accessor(values.flat(), path === 'rotation' ? 'VEC4' : 'VEC3', 5126),
      interpolation: 'LINEAR',
    });
    out.push({ sampler: samplers.length - 1, target: { node, path } });
  }
  return { name, samplers, channels: out };
}
const animations = [
  clip('idle', [
    { node: 1, path: 'translation', times: [0, 1], values: [REST_T[1], REST_T[1]] },
    { node: 2, path: 'rotation', times: [0, 0.5, 1], values: [quatZ(0), quatZ(0.08), quatZ(0)] },
    still(3, 1), still(4, 1), still(5, 1), still(6, 1),
  ]),
  clip('run', [
    { node: 1, path: 'translation', times: [0, 0.15, 0.3, 0.45, 0.6], values: [[0, 0.5, 0], [0, 0.58, 0], [0, 0.5, 0], [0, 0.58, 0], [0, 0.5, 0]] },
    { node: 2, path: 'rotation', times: [0, 0.6], values: [quatX(0.3), quatX(0.3)] },
    still(3, 0.6),
    { node: 4, path: 'rotation', times: [0, 0.3, 0.6], values: [quatX(-0.6), quatX(0.6), quatX(-0.6)] },
    { node: 5, path: 'rotation', times: [0, 0.3, 0.6], values: [quatX(0.7), quatX(-0.7), quatX(0.7)] },
    { node: 6, path: 'rotation', times: [0, 0.3, 0.6], values: [quatX(-0.7), quatX(0.7), quatX(-0.7)] },
  ]),
  // 攻击：命中帧在最开头（第 0.04 秒手已经挥到底），之后是收招——和规则层“出手那一刻就结算伤害”对得上。
  clip('attack_1', [
    { node: 1, path: 'translation', times: [0, 0.5], values: [REST_T[1], REST_T[1]] },
    { node: 2, path: 'rotation', times: [0, 0.04, 0.5], values: [quatX(0.1), quatX(0.35), quatX(0)] },
    still(3, 0.5),
    { node: 4, path: 'rotation', times: [0, 0.04, 0.5], values: [quatX(-0.4), quatX(0.9), quatX(0)] },
    still(5, 0.5), still(6, 0.5),
  ]),
];

// 四张 8×8 贴图：身体的灰白棋盘；队伍布的浅灰白（明度约 80%）；金属的浅钢灰（约 75%）；镶边的近白（约 90%）；
// 再加一张镶边的自发光图（中间一条亮、两边黑：只有“宝石 / 刃口”发光）。都符合“中性浅色、由程序染色”的约定。
const solid = (lo, hi) => encodePng(8, (x, y) => {
  const v = ((x >> 2) + (y >> 2)) % 2 === 0 ? lo : hi;
  return [v, v, v, 255];
});
const images = [
  { name: 'probe_basecolor', png: solid(200, 224) },
  { name: 'probe_team', png: solid(196, 212) },
  { name: 'probe_metal', png: solid(180, 198) },
  { name: 'probe_trim', png: solid(226, 238) },
  { name: 'probe_trim_emissive', png: encodePng(8, (x) => (x === 3 || x === 4 ? [255, 255, 255, 255] : [0, 0, 0, 255])) },
].map((image) => ({ name: image.name, bufferView: view(image.png), mimeType: 'image/png' }));

const json = {
  asset: { version: '2.0', generator: 'embercrown-probe-generator' },
  scene: 0,
  scenes: [{ name: 'pipeline_probe', nodes: [0] }],
  nodes: [
    { name: 'rig_probe', children: [1, 7, 8, 9, 10] },
    { name: 'hips', translation: [0, 0.5, 0], children: [2, 5, 6] },
    { name: 'spine', translation: [0, 0.4, 0], children: [3, 4] },
    { name: 'head', translation: [0, 0.4, 0] },
    { name: 'socket_weapon_r', translation: [0.3, 0.1, 0] },
    { name: 'leg_l', translation: [-0.1, 0, 0] },
    { name: 'leg_r', translation: [0.1, 0, 0] },
    { name: 'body', mesh: 0, skin: 0 },
    { name: 'team', mesh: 1, skin: 0 },
    { name: 'helmet_a', mesh: 3, skin: 0 },
    { name: 'weapon_a', mesh: 2, skin: 0 },
  ],
  meshes,
  skins: [{ name: 'probe_skin', joints: [1, 2, 3, 4, 5, 6], skeleton: 1, inverseBindMatrices: ibmAccessor }],
  materials: [
    { name: 'body', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } },
    { name: 'team_cloth', pbrMetallicRoughness: { baseColorTexture: { index: 1 }, metallicFactor: 0, roughnessFactor: 0.9 } },
    { name: 'gear_metal', pbrMetallicRoughness: { baseColorTexture: { index: 2 }, metallicFactor: 0.6, roughnessFactor: 0.4 } },
    { name: 'gear_trim', pbrMetallicRoughness: { baseColorTexture: { index: 3 }, metallicFactor: 0.6, roughnessFactor: 0.35 }, emissiveTexture: { index: 4 }, emissiveFactor: [1, 1, 1] },
  ],
  textures: images.map((_, i) => ({ sampler: 0, source: i })),
  samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 10497, wrapT: 10497 }],
  images,
  animations,
  accessors,
  bufferViews,
  buffers: [{ byteLength: 0 }],
};

const tail = (4 - (byteLength % 4)) % 4;
if (tail > 0) chunks.push(Buffer.alloc(tail));
const bin = Buffer.concat(chunks);
json.buffers[0].byteLength = bin.length;
let jsonText = JSON.stringify(json);
while (Buffer.byteLength(jsonText) % 4 !== 0) jsonText += ' ';
const jsonBuf = Buffer.from(jsonText, 'utf8');
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + bin.length, 8);
const jsonHead = Buffer.alloc(8);
jsonHead.writeUInt32LE(jsonBuf.length, 0);
jsonHead.writeUInt32LE(0x4e4f534a, 4);
const binHead = Buffer.alloc(8);
binHead.writeUInt32LE(bin.length, 0);
binHead.writeUInt32LE(0x004e4942, 4);
const glb = Buffer.concat([header, jsonHead, jsonBuf, binHead, bin]);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, glb);
console.log(JSON.stringify({ out: OUT.replaceAll('\\', '/'), bytes: glb.length, nodes: json.nodes.length, meshes: meshes.length, joints: JOINT_WORLD.length, clips: animations.map((a) => a.name) }));

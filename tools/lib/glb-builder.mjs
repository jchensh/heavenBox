/**
 * 把“一堆方块拼的静态模型”组装成一个 glb 文件（纯代码，不依赖外部素材；同样的输入永远得到同样的字节）。
 * 给环境试验套件（tools/make-env-probe-glb.mjs）用：它要的只是节点名、材质名、尺寸、贴图坐标都对的最小模型。
 *
 * 输入（buildStaticGlb 的参数）：
 *   generator  写进文件头的生成器名字
 *   scene      场景名
 *   images     [{ name, png }]                       png 是 PNG 文件的字节（tiny-png.mjs 的 encodePng）
 *   materials  [glTF 材质对象]                        贴图用 { index: 第几张图 } 引用，和 images 的顺序一致
 *   nodes      [{ name, translation?, rotation?, scale?, children?: [节点下标], mesh?: { name, parts } }]
 *                mesh.parts = [{ material: 第几个材质, boxes: [{ c, s, uv? }] }]   一个 part = 一个图元（一个材质位）
 *                box：c = 中心 [x, y, z]，s = 尺寸 [宽, 高, 深]，uv = 这个方块每个面用贴图的哪一块 [u0, v0, u1, v1]（默认整张）
 *   roots      场景的顶层节点下标
 * 每个图元都带位置、法线、贴图坐标和索引。
 */

/** 方块的六个面：法线，和面上的两条切向（u, v）。 */
const FACES = [
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
];

/** 一组方块 → 位置 / 法线 / 贴图坐标 / 索引。 */
export function boxGeometry(boxes) {
  const pos = [], nor = [], uv = [], idx = [];
  for (const { c, s, uv: region = [0, 0, 1, 1] } of boxes) {
    for (const [n, u, v] of FACES) {
      const base = pos.length / 3;
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        for (let k = 0; k < 3; k += 1) pos.push(c[k] + (n[k] + u[k] * a + v[k] * b) * s[k] * 0.5);
        nor.push(...n);
        uv.push(region[0] + ((a + 1) / 2) * (region[2] - region[0]), region[1] + (1 - (b + 1) / 2) * (region[3] - region[1]));
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { pos, nor, uv, idx };
}

export function buildStaticGlb({ generator, scene, images, materials, nodes, roots }) {
  const chunks = [];
  let byteLength = 0;
  const bufferViews = [];
  const accessors = [];
  const view = (buffer, target) => {
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad > 0) {
      chunks.push(Buffer.alloc(pad));
      byteLength += pad;
    }
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: buffer.length, ...(target === undefined ? {} : { target }) });
    chunks.push(buffer);
    byteLength += buffer.length;
    return bufferViews.length - 1;
  };
  const accessor = (array, type, componentType, target, minMax = false) => {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    const typed = componentType === 5126 ? new Float32Array(array) : new Uint16Array(array);
    const acc = { bufferView: view(Buffer.from(typed.buffer), target), componentType, count: typed.length / size, type };
    if (minMax) {
      acc.min = Array.from({ length: size }, (_, k) => Math.fround(Math.min(...array.filter((_, i) => i % size === k))));
      acc.max = Array.from({ length: size }, (_, k) => Math.fround(Math.max(...array.filter((_, i) => i % size === k))));
    }
    accessors.push(acc);
    return accessors.length - 1;
  };

  const meshes = [];
  const outNodes = nodes.map((node) => {
    const out = { name: node.name };
    if (node.translation !== undefined) out.translation = node.translation;
    if (node.rotation !== undefined) out.rotation = node.rotation;
    if (node.scale !== undefined) out.scale = node.scale;
    if (node.children !== undefined) out.children = node.children;
    if (node.mesh !== undefined) {
      meshes.push({
        name: node.mesh.name,
        primitives: node.mesh.parts.map((part) => {
          const g = boxGeometry(part.boxes);
          return {
            attributes: {
              POSITION: accessor(g.pos, 'VEC3', 5126, 34962, true),
              NORMAL: accessor(g.nor, 'VEC3', 5126, 34962),
              TEXCOORD_0: accessor(g.uv, 'VEC2', 5126, 34962),
            },
            indices: accessor(g.idx, 'SCALAR', 5123, 34963),
            material: part.material,
            mode: 4,
          };
        }),
      });
      out.mesh = meshes.length - 1;
    }
    return out;
  });
  const outImages = images.map((image) => ({ name: image.name, bufferView: view(image.png), mimeType: 'image/png' }));

  const json = {
    asset: { version: '2.0', generator },
    scene: 0,
    scenes: [{ name: scene, nodes: roots }],
    nodes: outNodes,
    meshes,
    materials,
    textures: outImages.map((_, i) => ({ sampler: 0, source: i })),
    // 最近点取样：8×8、16×16 的小贴图放大以后是一格一格清楚的色块，截图里一眼看得出贴图有没有贴对。
    samplers: [{ magFilter: 9728, minFilter: 9728, wrapS: 10497, wrapT: 10497 }],
    images: outImages,
    accessors,
    bufferViews,
    buffers: [{ byteLength: 0 }],
  };

  const tail = (4 - (byteLength % 4)) % 4;
  if (tail > 0) chunks.push(Buffer.alloc(tail));
  const bin = Buffer.concat(chunks);
  json.buffers[0].byteLength = bin.length;
  let text = JSON.stringify(json);
  while (Buffer.byteLength(text) % 4 !== 0) text += ' ';
  const jsonBuffer = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuffer.length + 8 + bin.length, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsonBuffer.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHead, jsonBuffer, binHead, bin]);
}

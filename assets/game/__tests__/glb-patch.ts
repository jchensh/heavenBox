/**
 * 测试辅助（不是测试文件）：改一个 glb 文件里的 JSON 块（节点、材质的数值），二进制块原样留着，重新拼成一份 glb 字节。
 * 用来造“美术交来的文件不合规格”的情况——比如染色材质的底色不是纯白、节点外面多套了一层带旋转缩放的父节点——
 * 而不用另外生成 / 提交一份模型文件。
 *
 * glb 的结构：文件头 12 字节（魔数、版本、总长度）+ JSON 块（块头 8 字节：长度、类型 'JSON'；内容用空格补齐到 4 的倍数）+ 二进制块（原样）。
 */

const JSON_CHUNK = 0x4e4f534a;

/** 一份 glb 的 JSON 块（解析好的对象）。 */
export function readGlbJson<T = Record<string, unknown>>(bytes: Uint8Array): T {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(16, true) !== JSON_CHUNK) throw new Error('这份 glb 的第一个块不是 JSON');
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + view.getUint32(12, true)))) as T;
}

/** 把 JSON 块交给 edit 就地改，返回改好的新 glb 字节（原来的字节不动）。 */
export function patchGlbJson<T = Record<string, unknown>>(bytes: Uint8Array, edit: (json: T) => void): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const oldLength = view.getUint32(12, true);
  const json = readGlbJson<T>(bytes);
  edit(json);
  let text = new TextEncoder().encode(JSON.stringify(json));
  if (text.length % 4 !== 0) {
    const padded = new Uint8Array(text.length + (4 - (text.length % 4))).fill(0x20);
    padded.set(text);
    text = padded;
  }
  const rest = bytes.subarray(20 + oldLength);
  const out = new Uint8Array(20 + text.length + rest.length);
  out.set(bytes.subarray(0, 20));
  out.set(text, 20);
  out.set(rest, 20 + text.length);
  const outView = new DataView(out.buffer);
  outView.setUint32(8, out.length, true);
  outView.setUint32(12, text.length, true);
  return out;
}

/** glb 里按名字找一个材质，改它的底色 / 自发光（不写的不动）。找不到就报错。 */
export function patchGlbMaterial(bytes: Uint8Array, name: string, change: { readonly baseColor?: readonly number[]; readonly emissive?: readonly number[] }): Uint8Array {
  return patchGlbJson<{ materials?: { name?: string; emissiveFactor?: number[]; pbrMetallicRoughness?: { baseColorFactor?: number[] } }[] }>(bytes, (json) => {
    const material = json.materials?.find((m) => m.name === name);
    if (material === undefined) throw new Error(`glb 里没有材质 ${name}`);
    if (change.baseColor !== undefined) material.pbrMetallicRoughness = { ...material.pbrMetallicRoughness, baseColorFactor: [...change.baseColor] };
    if (change.emissive !== undefined) material.emissiveFactor = [...change.emissive];
  });
}

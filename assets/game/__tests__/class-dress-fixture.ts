/**
 * 测试辅助（不是测试文件）：一份假的第 4 版战士——四个职业的装束还没到货时，拿第 3 版的字节照模型接口拼出来的。
 *
 * 只改 glb 里的 JSON 块：加上职业的材质和节点，网格直接指向第 3 版现成的顶点（盾就是整块队伍布，职业的武器就是那把短剑……），
 * 所以骨架、动作、蒙皮都是真的，形状不是。能证明的是“谁显示、染什么颜色、占几个实体和材质”，证明不了好不好看。
 * 底子是 _test/ 里存着的第 3 版，不是正式文件：正式文件换成第 4 版以后，这里照样能用。
 */
import { readFileSync } from 'node:fs';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { CLASS_IDS } from '../../sim/config.ts';
import type { ImportedIndex, ImportedModel } from '../model-slots.ts';
import { patchGlbJson, readGlbJson } from './glb-patch.ts';

export const HERO_FILE = MODEL_MANIFEST.slots['character.hero'].file;
/** 第 3 版：没有职业装束的战士。 */
export const heroV3 = (): Uint8Array => new Uint8Array(readFileSync('assets/models/_test/hero_warrior_v3.glb'));

interface Primitive {
  readonly material: number;
}
interface HeroJson {
  materials: { name: string }[];
  meshes: { name: string; primitives: Primitive[] }[];
  nodes: { name: string; mesh?: number; skin?: number; children?: number[] }[];
  animations: { name: string }[];
}

/** 一份战士文件的索引条目（资产编号是随手写的：内存加载器只按文件名找字节）。 */
export function heroEntry(bytes: Uint8Array): ImportedModel {
  const json = readGlbJson<HeroJson>(bytes), ids = (rows: readonly { name: string }[]) => Object.fromEntries(rows.map(({ name }) => [name, `fake-${name}`]));
  return { importer: 'gltf', scene: 'fake-scene', clips: ids(json.animations), materials: ids(json.materials), nodes: json.nodes.map((n) => n.name) };
}

/** 假的第 4 版。without = 哪几个节点当作美术还没交。 */
export function heroWithClasses(without: readonly string[] = []): Uint8Array {
  return patchGlbJson<HeroJson>(heroV3(), (json) => {
    const material = (name: string): number => json.materials.findIndex((m) => m.name === name);
    const parts = (name: string): Primitive[] => json.meshes.find((m) => m.name === name)!.primitives;
    const rig = json.nodes.find((n) => n.name === 'hero_warrior_rig')!;
    const add = (name: string, primitives: Primitive[]): void => {
      if (without.includes(name)) return;
      json.meshes.push({ name, primitives });
      json.nodes.push({ name, mesh: json.meshes.length - 1, skin: 0 });
      rig.children!.push(json.nodes.length - 1);
    };
    const [metal, trim] = [material('gear_metal'), material('gear_trim')];
    add('shield', parts('team'));
    for (const id of CLASS_IDS) {
      const own = [metal, trim].map((from) => json.materials.push({ ...json.materials[from]!, name: `${json.materials[from]!.name}_${id}` }) - 1);
      const dye = (rows: Primitive[]): Primitive[] => rows.map((p) => ({ ...p, material: p.material === metal ? own[0]! : own[1]! }));
      add(`sign_${id}`, [...parts('team'), ...dye(parts('helmet_a')).slice(0, 1)]);
      for (const slot of ['weapon', 'helmet', 'armor']) add(`${slot}_${id}`, dye(parts(`${slot}_a`)));
    }
  });
}

/** 真的索引，但战士文件换成 bytes 这一份。 */
export const importedWithHero = (bytes: Uint8Array, base: ImportedIndex = IMPORTED_MODELS): ImportedIndex => ({ ...base, [HERO_FILE]: heroEntry(bytes) });

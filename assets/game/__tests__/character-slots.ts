/**
 * 测试辅助（不是测试文件）：战士和六种怪这七个角色槽位，和“把它们停用”的清单。
 *
 * 量环境套件的测试不关心角色长什么样，要的是“角色全用占位”。这一点必须在清单里写明（enabled: false），不能靠“这个测试没给模型的字节，
 * 反正加载不出来”：那样结果碰巧一样，但每个槽位都会真的去加载一次、失败、在控制台刷一行，哪天加载成功了账就对不上。
 * 名单从档位表来，以后加怪不用回来改。
 */
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { MONSTER_TIER_SLOTS, type ModelManifest, type ModelSlotId } from '../model-slots.ts';

/** 已经到货的角色槽位：战士和六种怪（2026-12-22 狼、兽人、龙裔、禁卫到货后全齐了）。 */
export const CHARACTER_SLOTS = ['character.hero', ...MONSTER_TIER_SLOTS] as const;

/** 正式清单，但是角色槽位全部停用；keep = 留着哪几个。 */
export function manifestWithoutCharacters(keep: readonly ModelSlotId[] = []): ModelManifest {
  const slots = { ...MODEL_MANIFEST.slots };
  for (const id of CHARACTER_SLOTS) if (!keep.includes(id)) slots[id] = { ...slots[id], enabled: false };
  return { ...MODEL_MANIFEST, slots };
}

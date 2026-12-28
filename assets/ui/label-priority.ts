/**
 * 头顶标签的取舍（纯逻辑）。俯视镜头下一屏能看到很多怪，全画出来会糊成一片，所以：
 *  - 玩家标签全留（最多 FIGHTER_LABEL_MAX 个），信息给足；
 *  - 怪物只画一条细血条，名字只给首领和当前目标（全图一千六百只怪，内环一屏十几个精英，
 *    个个带同一个名字会把画面占满；精英（灰疤兽人 / 烬鳞龙裔 / 烬冠禁卫）的血条一档比一档宽一点、框的颜色也不同，靠这个认）；
 *    最多 MONSTER_LABEL_MAX 个，先保当前目标，再保首领、精英（同是精英时档位高的在前）、已经被打掉血的，
 *    最后才是离画面中心（也就是自己）近的满血小怪。
 *  - 裁锋正在数破绽的那个目标（带 openings）和当前目标一样不裁掉：数到第几下就靠标签上的刻痕看。
 *  - 战力比我高出 30% 以上的玩家标“危险”，比我低 30% 以上的标“可击杀”。
 */
import { BOSS_TIER } from '../sim/config.ts';
import type { HudLabel } from '../shared/royale-protocol.ts';

export const FIGHTER_LABEL_MAX = 8;
export const MONSTER_LABEL_MAX = 14;
/** 对方战力 > 我的 × 这个倍数 = 危险；我的战力 > 对方 × 这个倍数 = 可击杀。 */
export const THREAT_RATIO = 1.3;
/** 这个档位及以上的怪物（只有首领）不用选中也显示名字。 */
export const MONSTER_NAME_MIN_TIER = BOSS_TIER;
/** 这个档位及以上的怪物（精英：灰疤兽人 / 烬鳞龙裔 / 烬冠禁卫，以及首领）在数量超上限时优先保留血条。 */
export const MONSTER_ELITE_MIN_TIER = 3;

export type Threat = 'danger' | 'prey' | null;

export function threatOf(ownPower: number, otherPower: number): Threat {
  const own = Math.max(1, ownPower);
  const other = Math.max(1, otherPower);
  if (other > own * THREAT_RATIO) return 'danger';
  if (own > other * THREAT_RATIO) return 'prey';
  return null;
}

export const THREAT_TEXT: Readonly<Record<'danger' | 'prey', string>> = { danger: '☠ 危险', prey: '可击杀' };

/** 怪物标签要不要带名字（否则只有细血条）。 */
export function monsterShowsName(label: Pick<HudLabel, 'power' | 'targeted'>): boolean {
  return label.targeted || label.power >= MONSTER_NAME_MIN_TIER;
}

/** 离画面中心（镜头跟着自己，所以约等于离自己）的距离平方。 */
function centerDist2(label: Pick<HudLabel, 'sx' | 'sy'>): number {
  const dx = label.sx - 0.5;
  const dy = label.sy - 0.5;
  return dx * dx + dy * dy;
}

/** 怪物的优先级，数字越小越先保留。 */
export function monsterPriority(label: Pick<HudLabel, 'power' | 'targeted' | 'hpFraction' | 'openings'>): number {
  if (label.targeted || label.openings) return 0;
  if (label.power >= MONSTER_NAME_MIN_TIER) return 1;
  if (label.power >= MONSTER_ELITE_MIN_TIER) return 2;
  if (label.hpFraction < 1) return 3;
  return 4;
}

/** 同是精英时谁先留：档位高的（更危险）在前；不是精英的一律 0（不影响小怪之间按远近排）。 */
function eliteRank(label: Pick<HudLabel, 'power'>): number {
  return label.power >= MONSTER_ELITE_MIN_TIER ? Math.round(label.power) : 0;
}

/** 从引擎发来的标签里挑出这一帧真正要画的（不改原数组）。 */
export function selectLabels(
  labels: readonly HudLabel[],
  fighterMax: number = FIGHTER_LABEL_MAX,
  monsterMax: number = MONSTER_LABEL_MAX,
): HudLabel[] {
  const fighters: HudLabel[] = [];
  const monsters: HudLabel[] = [];
  for (const label of labels) (label.kind === 'fighter' ? fighters : monsters).push(label);
  const kept = (l: HudLabel) => Number(l.targeted || (l.openings ?? 0) > 0);
  fighters.sort((a, b) => kept(b) - kept(a) || centerDist2(a) - centerDist2(b) || a.id - b.id);
  monsters.sort((a, b) => monsterPriority(a) - monsterPriority(b) || eliteRank(b) - eliteRank(a) || centerDist2(a) - centerDist2(b) || a.id - b.id);
  return [...fighters.slice(0, Math.max(0, fighterMax)), ...monsters.slice(0, Math.max(0, monsterMax))];
}

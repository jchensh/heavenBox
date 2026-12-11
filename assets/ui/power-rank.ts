/**
 * 战力排名（纯逻辑）：我在还活着的人里战力排第几。
 * 数据来自 HudState.minimap.fighters（其他存活玩家，每 3 个数一组 [x, z, 战力]），不需要引擎额外发东西。
 */
export interface PowerRank {
  /** 1 = 最强。并列时取靠前的名次。 */
  rank: number;
  /** 参与排名的人数（其他存活玩家 + 自己）。 */
  total: number;
}

export function powerRank(ownPower: number, otherFighters: readonly number[]): PowerRank {
  let stronger = 0;
  let others = 0;
  for (let i = 2; i < otherFighters.length; i += 3) {
    others++;
    if (otherFighters[i]! > ownPower) stronger++;
  }
  return { rank: stronger + 1, total: others + 1 };
}

export function powerRankText(rank: PowerRank): string {
  return `战力排名 ${rank.rank}/${rank.total}`;
}

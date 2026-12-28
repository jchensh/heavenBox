/** 从规则状态里读出“职业技能做到哪了”，给动作用（占位木偶和美术模型共用）。没有职业的人一律得到和以前一样的答案。 */
import { TICKS_PER_SECOND } from '../sim/config.ts';
import { skillConfig } from '../sim/classes.ts';
import type { Fighter } from '../sim/types.ts';
import type { SkillFacts } from './clip-map.ts';
import { heldAge, type Hold } from './impact.ts';

type Caster = Pick<Fighter, 'classId' | 'cls' | 'lastWhirlwindTick'>;

/**
 * 正在前摇、或者最近放出来的技能；没有职业、还没放过为 null。
 * lag = 画面离“规则这一步走完”还差多少步；放出来以后的时间要扣掉“顿”住的（hold）。前摇不扣：放出来的那一刻由规则定，晚了就对不上。
 * over = 比赛已经结束：规则停在原地，前摇永远数不完，当作没在放，不然冠军会一直举着剑。
 */
export function skillFacts(f: Caster, lag: number, simTime: number, hold: Hold, now: number, over = false): SkillFacts | null {
  if (f.classId === null) return null;
  const { cast, lastSkill, lastSkillTick } = f.cls;
  if (cast !== null && !over) return { id: cast.skill, windup: Math.min(1, Math.max(0, 1 - (cast.ticks + lag) / Math.max(1, cast.totalTicks))), age: 0 };
  if (lastSkill === '' || lastSkillTick < 0) return null;
  const age = simTime - lastSkillTick / TICKS_PER_SECOND;
  // 规则已经放出来了，画面还差不到一步：接着把前摇的最后一点走完，动作不会往回跳一下。
  if (age < 0) return { id: lastSkill, windup: Math.max(0, 1 + age / skillConfig(lastSkill).windupSeconds), age: 0 };
  return { id: lastSkill, windup: -1, age: heldAge(hold, now, age) };
}

/** “转两圈”的动作从哪一步算起（-1 = 没有）。有职业的人放任何技能都会写 lastWhirlwindTick，但只有钢刃回旋才该转。 */
export const whirlTick = (f: Caster): number => (f.classId === null || f.cls.lastSkill === 'whirl' ? f.lastWhirlwindTick : -1);

/**
 * 角色和怪物的外形：全部用代码拼出来的“刚体分件”模型（不带骨骼蒙皮），第 5 轮起是写实比例（战士约 6.8 头身）的占位造型，没有描边——只是美术模型到货之前的替身。
 * 每个部件是一个小网格，原点放在它的关节上（比如手臂的原点在肩膀），
 * 画面层只要转动部件就能做出走路、挥砍的动作。所有模型脸朝 +Z，脚底在 y = 0。
 *
 * 同一种模型全场共用一套网格；颜色写在顶点色里。装备部件的顶点色接近白色，
 * 真正的颜色来自“品质材质”，所以换装只是换材质。
 *
 * 这个文件只做汇总：每个模型各在自己的文件里（hero-model.ts、monster-slime / wolf / golem / dragonkin / guard / boss.ts），
 * 公共的类型和小工具在 actor-parts.ts。
 */
import type { ActorModel } from './actor-parts.ts';
import { buildBoss } from './monster-boss.ts';
import { buildDragonkin } from './monster-dragonkin.ts';
import { buildGolem } from './monster-golem.ts';
import { buildGuard } from './monster-guard.ts';
import { buildSlime } from './monster-slime.ts';
import { buildWolf } from './monster-wolf.ts';

export type { ActorModel, PartDef, PartMaterial, RigKind } from './actor-parts.ts';
export { buildHumanoid } from './hero-model.ts';
export { buildBoss, buildDragonkin, buildGolem, buildGuard, buildSlime, buildWolf };

/**
 * 怪物档位 → 模型，下标 = 档位 - 1：五档普通怪（棘妖 / 荒牙狼 / 灰疤兽人 / 烬鳞龙裔 / 烬冠禁卫）+ 首领（永远是最后一个）。
 * 长度和规则层的 MONSTER_TIERS 一样，所以 monsterTierSlot(档位, 长度) 就是 档位 - 1。
 */
export function buildMonsterModels(): readonly ActorModel[] {
  return [buildSlime(), buildWolf(), buildGolem(), buildDragonkin(), buildGuard(), buildBoss()];
}

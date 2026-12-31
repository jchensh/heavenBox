/**
 * 局域网对战：浏览器发来的“操作”不能直接用，这里照白名单重建一份。
 *
 * 规则层（stepMatch）能忍的：方向是 NaN / 无穷大（当 0）、方向太长（截短）、多余的字段、给电脑的操作（忽略）。
 * 规则层不能忍的，全部在这里挡掉：
 *   - 操作是 null（会在一步的中间抛错，留下走了一半的状态）；
 *   - 冲刺 / 技能是“看起来像真”的东西（比如字符串 "false" 也会被当成按下）；
 *   - 自动分解门槛是 null（会被写成 0）、主词条保护是 null（会被写成 false）；
 *   - 方向是数字样子的字符串（会被悄悄算成数）。
 * 所以：永远新建一个对象，只认下面 8 个字段，每个字段的类型和范围不对就丢掉。绝不把收到的对象展开、合并进任何状态。
 */
import { AUTO_DISMANTLE_MAX } from '../sim/config.ts';
import type { FighterInput, LootChoice } from '../sim/types.ts';

const has = Object.prototype.hasOwnProperty;

/** 只读对象自己的字段（不读原型上的）；不是对象就当没有。 */
function own(raw: object, key: string): unknown {
  return has.call(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;
}

/** 方向的一个分量：必须是有限的数，收进 [-1, 1]，转成单精度（录像里好存、各处一致），-0 变 0。 */
function axis(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const v = value < -1 ? -1 : value > 1 ? 1 : value;
  return Math.fround(v) + 0;
}

function choice(value: unknown): LootChoice {
  return value === 'replace' || value === 'dismantle' ? value : 'none';
}

/** 什么都没按。每次都是新对象。 */
function blank(): FighterInput {
  return { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };
}

/**
 * 只做白名单重建（不核对搜刮的那一件）：收消息时用它把操作变成一份干净的拷贝存进队列。
 * 任何输入都不会抛错；不是普通对象就得到“什么都没按”。
 */
export function cleanInput(raw: unknown): FighterInput {
  const out = blank();
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
  try {
    out.moveX = axis(own(raw, 'moveX'));
    out.moveZ = axis(own(raw, 'moveZ'));
    out.dash = own(raw, 'dash') === true;
    out.whirlwind = own(raw, 'whirlwind') === true;
    out.interact = own(raw, 'interact') === true;
    out.lootChoice = choice(own(raw, 'lootChoice'));
    const below = own(raw, 'autoDismantleBelow');
    if (typeof below === 'number' && Number.isInteger(below) && below >= 0 && below <= AUTO_DISMANTLE_MAX) out.autoDismantleBelow = below;
    const keep = own(raw, 'autoKeepMain');
    if (typeof keep === 'boolean') out.autoKeepMain = keep;
    return out;
  } catch {
    // 读字段时出了错（比如带陷阱的代理对象）：整条作废。
    return blank();
  }
}

/** 用这条操作的那一刻，服务器上这个人的情况。 */
export interface InputContext {
  /** 客户端随操作带来的“我窗口里是哪一件”（装备的 uid）。没带 / 不是数 = 不让选。 */
  readonly lootUid: unknown;
  /** 服务器上这个人现在的搜刮状态（Fighter.looting）；没在搜刮 / 人不在了传 null。 */
  readonly looting: { readonly itemUid: number } | null;
}

/**
 * 把一条操作变成规则层可以放心用的 FighterInput。
 * 除了白名单重建，还核对“替换 / 分解”说的是不是服务器上他眼前的那一件：
 * 操作里没有“选的是哪一件”，网络一慢，迟到的“替换”就会落到包里的下一件上。对不上就当没选。
 */
export function sanitizeInput(raw: unknown, context: InputContext): FighterInput {
  const out = cleanInput(raw);
  if (out.lootChoice !== 'none') {
    const looting = context.looting;
    const uid = context.lootUid;
    if (looting === null || typeof uid !== 'number' || uid !== looting.itemUid) out.lootChoice = 'none';
  }
  return out;
}

/**
 * 这一步客户端什么都没发来时用什么：沿用上一条的方向（人不会突然站住），按键、选择全部松开，不带设置。
 * last 没有（还一条都没收到过）就是站着不动。
 */
export function restInput(last: FighterInput | null | undefined): FighterInput {
  const out = blank();
  if (last !== null && last !== undefined) {
    out.moveX = axis(last.moveX);
    out.moveZ = axis(last.moveZ);
  }
  return out;
}

/**
 * 职业、流派、技能在界面上怎么写、用哪张图（纯逻辑）。名字、说明、数值全部查 config.ts，这里不另写一份。
 * 职业图标 = 类名 c-职业（白色剪影，颜色由样式定）；技能图标 = 类名 k-图标名（烧红的那种）。图在 art/，生成器是 icons/class-icons.mjs。
 */
import { AFFIXES, CLASS_IDS, CLASS_SYSTEM, CLASSES, SKILLS } from '../sim/config.ts';
import type { ClassId, ClassSkillId, StyleTier } from '../sim/types.ts';
import type { HudClassState } from '../shared/royale-protocol.ts';
import { formatAttrPercent } from './item-format.ts';
import { realmInfo } from './realm-format.ts';

const TIER_NAMES = ['', '一级', '二级'] as const;

export function isClassId(value: unknown): value is ClassId {
  return (CLASS_IDS as readonly unknown[]).includes(value);
}

// ───────────────────────── 图标 ─────────────────────────

/** 换一个元素上的职业图标（没有职业就摘掉）。 */
export function setClassIcon(el: { classList: DOMTokenList }, classId: ClassId | undefined): void {
  for (const id of CLASS_IDS) if (el.classList.contains(`c-${id}`) !== (id === classId)) el.classList.toggle(`c-${id}`, id === classId);
}

/** 四个空格各用哪张图：逐风的就是原来的迅捷突进。 */
const DASH_ICONS: Readonly<Record<ClassId, string>> = { cleaver: 'press-step', bloodpact: 'blood-dash', gale: 'dash', mist: 'mist-step' };
export const dashIconClass = (classId: ClassId): string => `k-${DASH_ICONS[classId]}`;
/** Q 和大招的图标名就是技能编号（血契的 Q 是原来的钢刃回旋）。 */
export const skillIconClass = (skill: ClassSkillId): string => `k-${skill}`;

// ───────────────────────── 技能 ─────────────────────────

/** 空格 / Q 叫什么；没有职业时是原来那两个。hint… 是开局操作说明里的写法。 */
export function skillNames(classId: ClassId | undefined): { dash: string; q: string; hintDash: string; hintQ: string } {
  if (classId === undefined) return { dash: SKILLS[0]!.name, q: SKILLS[1]!.name, hintDash: '突进', hintQ: '回旋斩' };
  const c = CLASSES[classId];
  return { dash: c.dash.name, q: c.q.name, hintDash: c.dash.name, hintQ: `${c.q.name}，晋封${realmInfo(CLASS_SYSTEM.ultRealmLevel).majorName}后战意攒满变成${c.ult.name}` };
}

/** 大招从哪个大阶起能用：“骑士解锁”。 */
export function ultUnlockText(): string {
  return `${realmInfo(CLASS_SYSTEM.ultRealmLevel).majorName}解锁`;
}

/** 职业的初始加成：“暴击 +10%，攻击 +5%”。 */
export function baseBonusText(classId: ClassId): string {
  const { mainAffix, base } = CLASSES[classId];
  const all: [string, number][] = [[AFFIXES[mainAffix].name, base.affix], ['攻击', base.atk], ['生命', base.maxHp], ['移速', base.speed]];
  return all.filter(([, v]) => v > 0).map(([name, v]) => `${name} +${formatAttrPercent(v)}`).join('，');
}

// ───────────────────────── 流派 ─────────────────────────

/** “暴击流 一级”；还没成型只写“暴击流”。 */
export function styleName(classId: ClassId, tier: StyleTier): string {
  return tier === 0 ? CLASSES[classId].style : `${CLASSES[classId].style} ${TIER_NAMES[tier]}`;
}

/** 第 tier 级给了什么。 */
function tierGift(classId: ClassId, tier: StyleTier): string {
  return tier === 0 ? '' : CLASSES[classId].tierText[tier === 1 ? 0 : 1];
}

/** 流派等级变了那一刻的话。升：“暴击流 一级成型：暴击伤害 1.8 倍变 2 倍”；降：“暴击流 降到一级” / “暴击流 不成型了”。 */
export function styleTierText(classId: ClassId, from: StyleTier, to: StyleTier): string {
  if (to > from) return `${styleName(classId, to)}成型：${tierGift(classId, to)}`;
  return to === 0 ? `${CLASSES[classId].style} 不成型了` : `${CLASSES[classId].style} 降到${TIER_NAMES[to]}`;
}

export interface StyleChange {
  dir: 'up' | 'down';
  /** “失去 暴击流一级” / “达成 暴击流二级”。 */
  title: string;
  /** 少了 / 多了什么。 */
  detail: string;
}

/** 对比窗口：换上这一件以后流派等级变不变；不变为 null。 */
export function styleChange(classId: ClassId, now: StyleTier, after: StyleTier): StyleChange | null {
  if (now === after) return null;
  const { style } = CLASSES[classId];
  const lo = Math.min(now, after), hi = Math.max(now, after) as StyleTier;
  const both = hi - lo > 1;
  const detail = both ? `${tierGift(classId, 1)}；${tierGift(classId, 2)}` : tierGift(classId, hi);
  return after > now
    ? { dir: 'up', title: `达成 ${style}${TIER_NAMES[hi]}`, detail: `多了：${detail}` }
    : { dir: 'down', title: `失去 ${style}${both ? '一级和二级' : TIER_NAMES[hi]}`, detail: `少了：${detail}` };
}

/** 属性面板那一行：“暴击流 一级” + “暴击再 +6.2% 到二级”。 */
export function styleLine(cls: Pick<HudClassState, 'id' | 'tier' | 'mainValue' | 'nextTierAt'>): { name: string; rest: string } {
  const name = styleName(cls.id, cls.tier);
  if (cls.nextTierAt === null) return { name, rest: '已经到顶' };
  // 往上取到 0.1%：还差一点点时不能写成“再 +0%”。
  const gap = Math.max(0.001, Math.ceil((cls.nextTierAt - cls.mainValue) * 1000 - 1e-6) / 1000);
  return { name, rest: `${AFFIXES[CLASSES[cls.id].mainAffix].name}再 +${formatAttrPercent(gap)} 到${TIER_NAMES[cls.tier === 0 ? 1 : 2]}` };
}

/**
 * 局域网对战：谁能看到什么——【整张字段表都在这一个文件里】。
 *
 * 服务器手里有整局的真实状态；发给每个玩家的只是“他该看到的那一份”。这里用数据写明每个字段属于哪一档：
 *   far   全图公开（现在的小地图是全图雷达，所以位置、战力这些本来就公开）
 *   near  在他的视野半径里才给（画面要用的那些）
 *   self  只给本人（自己的角色；散装备和遗物是“走到跟前 / 正在搜刮”的那个人）
 *   never 从不离开服务器
 * 一个字段还可以有“粗略版”（coarse）：没资格看原值的那一档，给一个抹掉细节的值（血量只给百分比、装备只给品质……）。
 *
 * 遮的代码（net-mask.ts）、同步的代码（net-sync.ts）、复制品（net-replica.ts）和测试全都照这张表循环，没有第二份名单。
 * 以后要把小地图改成“只显示附近”，改这里的档位就行（比如把怪的 x / z 从 far 改成 near），不用改代码。
 *
 * 这个文件只能引入 assets/sim（服务器的 Node 直接读它，见 README.md）。
 */
import { LOOT_HIT_FLASH_SECONDS, LOOT_INTERACT_RADIUS, TICKS_PER_SECOND } from '../sim/config.ts';

/** 表里一个字段的档位。 */
export type FieldTier = 'far' | 'near' | 'self' | 'never';
/** 某个玩家对某个东西此刻的“看的资格”。absent = 整个不让他知道（第一版用不到：位置都是公开的）。 */
export type ViewTier = 'absent' | 'far' | 'near' | 'self';
export type EntityKind = 'fighter' | 'monster' | 'loot' | 'bag';
/** 表的五个部分：四种东西 + 全局。 */
export type PolicyKind = EntityKind | 'global';

/**
 * 粗略版怎么算（实现都在 net-mask.ts 的 coarseValue）：
 *   tenth          四舍五入到 0.1（远处的位置：小地图本来就只画到 0.1 米）
 *   percent        血量 → 整数百分比（四舍五入；没血 0，活着至少 1），配合 hundred 用。“差一点点满血”和“满血”分不出来
 *   hundred        固定 100（最大生命的替身：血量 ÷ 最大生命 仍然是对的比例，但看不出真实数值）
 *   flag           大于 0 就是 1，否则 0（“在不在晕 / 冲刺 / 减速”，不给还剩几步）
 *   target-flag    有目标是 0，没有是 -1（怪“在不在追人”，不给追的是谁）
 *   shield-percent 护盾 ÷ 最大生命 的整数百分比（四舍五入，配合 hundred 用）
 *   gear-look      四个部位各换成同部位、同品质的“标准件”（没有词条、数值是表里的中心值）
 *   looting-flag   在搜刮就给一个空壳（不带在看哪一件），只保留“窗口开着时刚挨打”的那一步
 *   item-look      换成同部位、同品质的标准件
 *   bag-best       几件就给几个标准件，品质全是包里最好的那一档（只够画光柱和数件数）
 *   bag-look       每件换成同部位、同品质的标准件
 */
export type Coarse =
  | 'tenth' | 'percent' | 'hundred' | 'flag' | 'target-flag' | 'shield-percent'
  | 'gear-look' | 'looting-flag' | 'item-look' | 'bag-best' | 'bag-look';

export interface PolicyRow {
  /** 字段的路径：顶层字段，或者“对象.字段”（只有 cls / stats / circle / map 拆开写）。同步也是按这一格一格比的。 */
  readonly path: string;
  /** 从哪一档起给原值。 */
  readonly tier: FieldTier;
  /** 低一档的人拿到的粗略版：{ far: …, near: … }。near 没写就沿用 far 的。 */
  readonly coarse?: { readonly far?: Coarse; readonly near?: Coarse };
  /** 远处这一格可以晚一点更新（见 FAR_REFRESH_TICKS）。 */
  readonly lazy?: true;
  /** 只对怪：首领的这一格按这一档给（首领的位置、巢穴全图都要知道）。 */
  readonly boss?: 'far' | 'near';
  /** 为什么放这一档。 */
  readonly why: string;
}

const F: readonly PolicyRow[] = [
  { path: 'id', tier: 'far', why: '编号 = 数组下标，画面靠它认人' },
  { path: 'name', tier: 'far', why: '名字全场公开（击杀播报、决战双方）' },
  { path: 'isBot', tier: 'never', why: '画面和界面都不读，所以不发。但这不是秘密：电脑的名字取自固定名单、座位排在真人后面，谁都推得出来' },
  { path: 'classId', tier: 'far', why: '职业全场公开（击杀播报带职业图标）' },
  { path: 'cls.tier', tier: 'self', why: '流派成型到哪一档，只有自己的面板显示' },
  { path: 'cls.fury', tier: 'self', why: '战意攒了多少是自己的底牌' },
  { path: 'cls.cast', tier: 'near', why: '前摇要画预警、要播动作，进度是屏幕上看得见的（整格原样发；里面有哪些字段钉在 net-view-policy.test.ts）' },
  { path: 'cls.dashCharges', tier: 'self', why: '空格还存着几次是自己的底牌' },
  { path: 'cls.dashRechargeTicks', tier: 'self', why: '冷却' },
  { path: 'cls.dashTouched', tier: 'self', why: '规则内部的记账' },
  { path: 'cls.lastSkill', tier: 'near', why: '画面选技能动作、分打击轻重要用' },
  { path: 'cls.lastSkillTick', tier: 'near', why: '同上' },
  { path: 'cls.openingKind', tier: 'self', why: '破绽数到谁身上，只有自己的界面显示' },
  { path: 'cls.openingId', tier: 'self', why: '同上' },
  { path: 'cls.openingHits', tier: 'self', why: '同上' },
  { path: 'cls.openingTick', tier: 'self', why: '同上' },
  { path: 'cls.sureCritTicks', tier: 'self', why: '下一下必暴还剩多久是自己的底牌' },
  { path: 'cls.shield', tier: 'self', coarse: { near: 'shield-percent' }, why: '别人只看得到护盾条有多长（百分比），看不到数值' },
  { path: 'cls.tideTicks', tier: 'near', why: '赤潮的圈照它画，剩多久看圈就知道' },
  { path: 'cls.gust', tier: 'self', why: '风势层数只有自己的面板显示' },
  { path: 'cls.galeTicks', tier: 'near', why: '长风的特效照它画' },
  { path: 'cls.riposteTicks', tier: 'self', why: '反隙还剩多久是自己的底牌' },
  { path: 'cls.evadeTicks', tier: 'self', why: '雾步的窗口是自己的底牌' },
  { path: 'cls.mistTicks', tier: 'near', why: '千雾的特效照它画' },
  { path: 'cls.woundTicks', tier: 'self', coarse: { near: 'flag' }, why: '别人只看得到头顶有没有“重创”标记' },
  { path: 'cls.slowTicks', tier: 'self', coarse: { near: 'flag' }, why: '别人只看得到头顶有没有“减速”标记' },
  { path: 'cls.slowFraction', tier: 'self', why: '减了多少速不给别人' },
  { path: 'cls.tideHitTick', tier: 'self', why: '规则内部的记账，画面不读' },
  { path: 'cls.foeId', tier: 'self', why: '自动普攻认的“正在打谁”，规则内部用' },
  { path: 'cls.foeTick', tier: 'self', why: '同上' },
  { path: 'autoKeepMain', tier: 'self', why: '自己的设置' },
  { path: 'alive', tier: 'far', why: '死活全场公开（存活人数、小地图、击杀播报）' },
  { path: 'x', tier: 'near', coarse: { far: 'tenth' }, lazy: true, why: '小地图是全图雷达，位置公开；远处只给到 0.1 米' },
  { path: 'z', tier: 'near', coarse: { far: 'tenth' }, lazy: true, why: '同上' },
  { path: 'yaw', tier: 'near', why: '朝向，画面用' },
  { path: 'moveSpeed', tier: 'near', why: '播跑步动作用' },
  { path: 'hp', tier: 'self', coarse: { near: 'percent' }, why: '别人只看得到血条（四舍五入到 1%），看不到数值，也分不出“满血”和“差不到半个百分点”' },
  { path: 'stats.maxHp', tier: 'self', coarse: { near: 'hundred' }, why: '配合血量百分比；真实的最大生命不给别人' },
  { path: 'stats.atk', tier: 'self', why: '属性只有自己的面板显示' },
  { path: 'stats.def', tier: 'self', why: '同上' },
  { path: 'stats.speed', tier: 'self', why: '同上' },
  { path: 'stats.crit', tier: 'self', why: '同上' },
  { path: 'stats.combo', tier: 'self', why: '同上' },
  { path: 'stats.dodge', tier: 'self', why: '同上' },
  { path: 'stats.stun', tier: 'self', why: '同上' },
  { path: 'stats.lifesteal', tier: 'self', why: '同上' },
  { path: 'stats.counter', tier: 'self', why: '同上' },
  { path: 'power', tier: 'far', why: '战力现在是全图公开的（小地图按它标强弱）；等制作人定要不要只给名次' },
  { path: 'gear', tier: 'self', coarse: { near: 'gear-look' }, why: '别人只看得到每个部位穿的是什么品质（外观），词条和数值不给' },
  { path: 'exp', tier: 'self', why: '余烬数只有自己的面板显示' },
  { path: 'realmLevel', tier: 'far', why: '阶位写在头顶标签和击杀播报里，公开' },
  { path: 'autoDismantleBelow', tier: 'self', why: '自己的设置' },
  { path: 'looting', tier: 'self', coarse: { near: 'looting-flag' }, why: '别人只看得到“他蹲着在搜刮”，看不到他在看哪一件' },
  { path: 'stunTicks', tier: 'self', coarse: { near: 'flag' }, why: '别人只看得到头顶转星星，看不到还剩几步' },
  { path: 'stunImmuneTicks', tier: 'self', why: '眩晕免疫是规则内部的数' },
  { path: 'kills', tier: 'self', why: '只在自己的结算里显示' },
  { path: 'monsterKills', tier: 'self', why: '同上' },
  { path: 'attackCdTicks', tier: 'self', why: '冷却' },
  { path: 'skillCdTicks', tier: 'self', why: '冷却：别人的技能好没好不能看' },
  { path: 'dashTicks', tier: 'self', coarse: { near: 'flag' }, why: '别人只看得到他在不在冲刺' },
  { path: 'dashDx', tier: 'near', why: '冲刺特效的方向' },
  { path: 'dashDz', tier: 'near', why: '同上' },
  { path: 'targetKind', tier: 'near', why: '他在打谁，屏幕上看得见（打击感、镜头抖动要用）' },
  { path: 'targetId', tier: 'near', why: '同上' },
  { path: 'lastCombatTick', tier: 'self', why: '脱战回血的计时，规则内部用' },
  { path: 'lastAttackTick', tier: 'near', why: '播攻击动作用' },
  { path: 'lastWhirlwindTick', tier: 'near', why: '播回旋动作用' },
  { path: 'lastAttackerId', tier: 'self', why: '规则和 AI 内部用' },
  { path: 'lastAttackerTick', tier: 'self', why: '同上' },
  { path: 'lastAttackerHits', tier: 'self', why: '同上' },
  { path: 'outsideCircle', tier: 'self', why: '只有自己的界面提示“你在圈外”' },
  { path: 'deathTick', tier: 'far', why: '倒下的时刻：镜头换人、结算都要用，倒下本身全场播报' },
  { path: 'rank', tier: 'far', why: '名次公开' },
  { path: 'killedBy', tier: 'far', why: '被谁打倒是全场播报的内容；镜头靠它找观战对象' },
  { path: 'goal', tier: 'never', why: '电脑的打算，从不离开服务器' },
  { path: 'brain', tier: 'never', why: '电脑的内部记忆，从不离开服务器' },
];

const M: readonly PolicyRow[] = [
  { path: 'id', tier: 'far', why: '编号 = 数组下标' },
  { path: 'tier', tier: 'far', why: '档位（小地图按它上色）' },
  { path: 'generation', tier: 'far', why: '首领第几代是全场播报的内容；普通怪恒为 1' },
  { path: 'alive', tier: 'far', why: '小地图只画活的' },
  { path: 'x', tier: 'near', coarse: { far: 'tenth' }, lazy: true, why: '小地图是全图雷达，位置公开；远处只给到 0.1 米、隔一会儿才更新' },
  { path: 'z', tier: 'near', coarse: { far: 'tenth' }, lazy: true, why: '同上' },
  { path: 'yaw', tier: 'near', why: '朝向，画面用' },
  { path: 'moveSpeed', tier: 'near', why: '播跑步动作用' },
  { path: 'hp', tier: 'never', coarse: { near: 'percent' }, why: '只给血条（四舍五入到 1%）' },
  { path: 'maxHp', tier: 'never', coarse: { near: 'hundred' }, why: '配合血量百分比' },
  { path: 'atk', tier: 'never', why: '攻击力不给' },
  { path: 'speed', tier: 'near', why: '跑步动作的快慢按它算（每档固定）' },
  { path: 'radius', tier: 'near', why: '眩晕标记的大小按它算（每档固定）' },
  { path: 'homeX', tier: 'never', boss: 'far', why: '营地位置不给；首领的巢穴公开（下一代在哪出现要画预兆）' },
  { path: 'homeZ', tier: 'never', boss: 'far', why: '同上' },
  { path: 'targetFighterId', tier: 'never', coarse: { near: 'target-flag' }, why: '只给“在不在追人”（首领怒吼用），不给追的是谁' },
  { path: 'returning', tier: 'never', why: '回营状态不给' },
  { path: 'attackCdTicks', tier: 'never', why: '出手冷却不给' },
  { path: 'lastAttackTick', tier: 'near', why: '播攻击动作用' },
  { path: 'deathTick', tier: 'near', why: '播倒下动作用' },
  { path: 'stunTicks', tier: 'never', coarse: { near: 'flag' }, why: '只给“在不在晕”' },
  { path: 'stunImmuneTicks', tier: 'never', why: '规则内部的数' },
];

const L: readonly PolicyRow[] = [
  { path: 'id', tier: 'far', why: '编号 = 数组下标' },
  { path: 'alive', tier: 'far', why: '在不在：小地图和光柱要用' },
  { path: 'x', tier: 'far', why: '小地图是全图雷达，位置公开' },
  { path: 'z', tier: 'far', why: '同上' },
  { path: 'item', tier: 'self', coarse: { far: 'item-look' }, why: '光柱的颜色（品质）和图标（部位）公开；词条要走到跟前才看得到' },
];

const B: readonly PolicyRow[] = [
  { path: 'id', tier: 'far', why: '编号 = 数组下标' },
  { path: 'alive', tier: 'far', why: '在不在' },
  { path: 'x', tier: 'far', why: '小地图是全图雷达，位置公开' },
  { path: 'z', tier: 'far', why: '同上' },
  { path: 'ownerId', tier: 'far', why: '谁的遗物：他倒下是全场播报的' },
  { path: 'ownerName', tier: 'far', why: '同上' },
  { path: 'items', tier: 'self', coarse: { far: 'bag-best', near: 'bag-look' }, why: '远处只知道几件、最好是什么品质；近处看得到每件的品质；到跟前才看得到最上面那件（和自己正在看的那件）的词条' },
];

const G: readonly PolicyRow[] = [
  { path: 'seed', tier: 'never', why: '不发原值，发的是公开的对局编号。但地图是照种子长出来的，从障碍物能反推出种子：所以房间必须让对局用的随机数和种子脱钩（net-rng-veil.ts）' },
  { path: 'tick', tier: 'far', why: '时刻' },
  { path: 'phase', tier: 'far', why: '打没打完' },
  { path: 'winnerId', tier: 'far', why: '谁赢了' },
  { path: 'map.seed', tier: 'never', why: '同 seed' },
  { path: 'map.radius', tier: 'far', why: '地图多大' },
  { path: 'map.obstacles', tier: 'far', why: '树和石头：画面和点地面都要用，开局发一次' },
  { path: 'map.spawnPoints', tier: 'never', why: '出生点：画面不读，发的是空表' },
  { path: 'map.terrain', tier: 'far', why: '是不是世界地形' },
  { path: 'fighters', tier: 'far', why: '按上面“角色”那张表逐个发' },
  { path: 'monsters', tier: 'far', why: '按“怪”那张表逐个发' },
  { path: 'loot', tier: 'far', why: '按“散装备”那张表逐个发' },
  { path: 'bags', tier: 'far', why: '按“遗物”那张表逐个发' },
  { path: 'nextItemUid', tier: 'never', why: '画面不读，所以不发。但这不是秘密：它恒等于散装备的件数加 1，而件数是公开的' },
  { path: 'circle.phase', tier: 'far', why: '圈是公开的' },
  { path: 'circle.cx', tier: 'far', why: '同上' },
  { path: 'circle.cz', tier: 'far', why: '同上' },
  { path: 'circle.radius', tier: 'far', why: '同上' },
  { path: 'circle.fromRadius', tier: 'far', why: '同上' },
  { path: 'circle.toRadius', tier: 'far', why: '同上' },
  { path: 'circle.shrinking', tier: 'far', why: '同上' },
  { path: 'circle.ticksToNextChange', tier: 'far', why: '同上' },
  { path: 'circle.damagePercentPerSecond', tier: 'far', why: '同上' },
  { path: 'showdown', tier: 'far', why: '决战是全场播报的（整格原样发；里面有哪些字段钉在 net-view-policy.test.ts）' },
  { path: 'rngState', tier: 'never', why: '不发。但一次掉落的落点就够反推出当步的值：所以房间必须每一步用保密的密钥把它搅一次（net-rng-veil.ts），反推出来的过了当步就没用' },
  { path: 'events', tier: 'far', why: '每一步的事件另按 net-mask.ts 的 filterEvents 过滤（每种事件给谁、给哪几个字段，期望表在 __tests__/event-expect.ts）' },
];

/** 【字段表】。改档位只改这里。 */
export const VIEW_POLICY: Readonly<Record<PolicyKind, readonly PolicyRow[]>> = { fighter: F, monster: M, loot: L, bag: B, global: G };
export type ViewPolicy = typeof VIEW_POLICY;

/** 全局部分里，这几格不是“一格一个值”：四个数组按各自的表发，事件另外过滤，地图只在开局发一次。同步时跳过它们。 */
export const GLOBAL_NOT_SYNCED: readonly string[] = ['fighters', 'monsters', 'loot', 'bags', 'events', 'tick', 'map.seed', 'map.radius', 'map.obstacles', 'map.spawnPoints', 'map.terrain'];

/** 档位的高低：self > near > far > absent。 */
export const TIER_RANK: Readonly<Record<ViewTier, number>> = { absent: 0, far: 1, near: 2, self: 3 };

// ───────────────────────── 视野半径 ─────────────────────────

/**
 * 镜头的几个数（和 assets/game/royale-camera.ts 是同一组；这里不能引入画面层，所以再写一遍，
 * net-view-policy.test.ts 把两边的结果逐个宽高比对过）。
 */
const CAMERA_FOV = (30 * Math.PI) / 180;
const CAMERA_PITCH = (57 * Math.PI) / 180;
const CAMERA_MAX_DISTANCE = 48;
const CAMERA_TARGET_HEIGHT = 1;
/** 画面层自己多算的一圈（地形起伏、影子、怪物体型）。 */
const CAMERA_CULL_MARGIN = 6;

/** 在“屏幕上最远能看到的地面点”之外再多给这么多米：东西进画面之前细节就已经到了。 */
export const VIEW_EXTRA_MARGIN = 8;
/** 进视野按半径算，出视野要再远这么多米才算：免得站在边上的东西来回切。 */
export const VIEW_LEAVE_MARGIN = 4;
/** 宽高比最少 / 最多按多少算（更宽的屏幕边上的东西会晚一点才出细节）。 */
export const ASPECT_MIN = 1;
export const ASPECT_MAX = 2.4;
/** 没报宽高比（或报了个坏数）时按 16:9。 */
export const ASPECT_DEFAULT = 16 / 9;

/** 把客户端报的宽高比收进允许的范围。 */
export function clampAspect(aspect: unknown): number {
  if (typeof aspect !== 'number' || !Number.isFinite(aspect)) return ASPECT_DEFAULT;
  return aspect < ASPECT_MIN ? ASPECT_MIN : aspect > ASPECT_MAX ? ASPECT_MAX : aspect;
}

/**
 * 视野半径（米）：镜头拉到最远时屏幕上能看到的最远地面点 + 画面层自己的 6 米 + 8 米余量。
 * 16:9 约 48.5 米，21:9 约 56.9 米。
 */
export function viewRadius(aspect: number): number {
  const a = clampAspect(aspect);
  const half = CAMERA_FOV / 2;
  const height = Math.sin(CAMERA_PITCH) * CAMERA_MAX_DISTANCE + CAMERA_TARGET_HEIGHT;
  const edge = CAMERA_PITCH - half;
  const north = height / Math.tan(edge) - Math.cos(CAMERA_PITCH) * CAMERA_MAX_DISTANCE;
  const halfWidth = (height / Math.sin(edge)) * Math.cos(half) * Math.tan(half) * a;
  return Math.hypot(north, halfWidth) + CAMERA_CULL_MARGIN + VIEW_EXTRA_MARGIN;
}

/** 进 / 出视野的两个半径。 */
export function viewRange(aspect: number): { enter: number; leave: number } {
  const enter = viewRadius(aspect);
  return { enter, leave: enter + VIEW_LEAVE_MARGIN };
}

/** 正在看的人倒下以后，镜头再停这么多步才换人（和 royale-camera.ts 的 SPECTATE_DELAY_TICKS 相同，测试对过）。 */
export const SPECTATE_DELAY_TICKS = Math.round(TICKS_PER_SECOND * 1.5);

// ───────────────────────── 掉落物的细节、远处的更新间隔 ─────────────────────────

/**
 * 离散装备 / 遗物这么近（米）就能看到整件装备的词条：够得着的距离（按 F 就能打开）再加半米。
 * 走到这里按 F 本来就看得到，所以不算多给；HUD 的“按 F”提示要用词条判断会不会被自动分解。
 * 自己正在搜刮的那一处不管多远都给（被挤开到 4.5 米窗口才关）。
 */
export const NEAR_LOOT_DETAIL = LOOT_INTERACT_RADIUS + 0.5;
/** 离开要再远这么多米才收回（同样是防来回切）。 */
export const LOOT_DETAIL_LEAVE_MARGIN = 1;

/**
 * 远处的东西，表里标了 lazy 的那几格（位置）最多隔这么多步更新一次，按编号错开；
 * 死活、换代这些不带 lazy 的照样当步就发，进出视野也是当步就发。
 * 怪 30 步 = 半秒（小地图上远处的怪慢半秒没人看得出来）；角色 4 步（小地图每秒画 15 次）。
 */
export const FAR_REFRESH_TICKS: Readonly<{ fighter: number; monster: number }> = { fighter: 4, monster: 30 };

/** “窗口开着时刚挨打”闪红多少步（和 assets/game/hud-loot.ts 的 LOOT_HIT_FLASH_TICKS 相同，测试对过）。 */
export const LOOT_HIT_FLASH_TICKS = Math.round(LOOT_HIT_FLASH_SECONDS * TICKS_PER_SECOND);

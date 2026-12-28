/**
 * 测试辅助（不是测试文件）：把“品质色 / 队伍色”的各个使用点真的摆一遍，量出每个实体“最终乘出来的样子”（算法见 effective-look.ts）。
 * look-parity.test.ts 拿它量出来的结果去对“改前样本”（look-parity.baseline.json，在重构前的代码上录的）。
 *
 * 只通过各画面模块对外的用法（update / onEvent / bossOmen……）去驱动，实体从各模块内部的池子里取——
 * 这样同一份摆法在重构前后都能跑：重构改的是“颜色放在材质里还是放在网格里”，摆法和池子结构不变。
 *
 * 摆的场景：
 *   loot    地上 4 个部位 × 8 档散件的图标和光柱（光柱的网格里带着墨色圆垫）
 *   bag     遗物：包里最高档为 0～6 和烬冠（烬冠取 6 个时刻，把轮到的 6 种颜色都量到），外加袋子和宝石
 *   aura    战力光环：3 档 × 8 种平均品质（烬冠同样取 6 个时刻）
 *   fx      升级光柱 / 地面光环 / 冲击环（换装 8 档、升阶位三个大阶位）、刀光（没武器 / 8 档 / 反击红）、首领出场和预兆，其余几种特效各一个
 *   status  搜刮圈（平时 / 挨打变红）、眩晕星
 *   hero    8 个战士的队伍布和身体；穿 0～6 档和烬冠（取 6 个时刻）时四件装备的金属位和镶边位
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type EntityHandle } from '@forgeax/engine/ecs';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { BOSS_TIER, CIRCLE_PHASES, FIGHTER_COUNT, RARITY_COUNT, SHRINK_DURATION_SECONDS, SLOTS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { computeStats, createMatch } from '../../sim/index.ts';
import type { SimEvent } from '../../sim/types.ts';
import { ActorView } from '../actor-view.ts';
import { BagView } from '../bag-view.ts';
import { FxView, type FxKind } from '../fx.ts';
import { LootView } from '../loot-view.ts';
import { createMaterials } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { AURA_THRESHOLDS, PowerAuraView, powerRange } from '../power-aura.ts';
import { StatusView } from '../status-view.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { effectiveLook, summarizeMaterial, type MaterialSummary, type SlotLook } from './effective-look.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { attackEvent, newItem, placeBag, placeLoot, wearSet } from './loot-fixtures.ts';

/** 量出来的全部结果：标签 → 每个材质位一行文字；materials = 材质指纹 → 给人看的摘要。 */
export interface LookRecords {
  readonly looks: Record<string, string[]>;
  readonly materials: Record<string, MaterialSummary>;
}

const HERO = 'characters/hero_warrior.glb';
/** 改前样本是用这一版战士录的，样本永远不重录：正式文件换了新版（比如把盾拆成单独的节点），这里照旧用它。 */
const HERO_RECORDED = '_test/hero_warrior_v3.glb';
const GEAR_NODES = ['weapon_a', 'helmet_a', 'armor_a', 'boots_a'] as const;
const DT = 1 / 60;
/** 烬冠档的颜色每秒换 4 次、一共 6 种：隔 0.25 秒取 6 个时刻正好各轮到一次。 */
const RAINBOW_TIMES = [2, 2.25, 2.5, 2.75, 3, 3.25];
/** 身上的烬冠装备每秒换 1.5 次：隔 1 / 1.5 秒取 6 个时刻。 */
const WORN_RAINBOW_TIMES = [0.1, 0.1 + 1 / 1.5, 0.1 + 2 / 1.5, 0.1 + 3 / 1.5, 0.1 + 4 / 1.5, 0.1 + 5 / 1.5];

const line = (s: SlotLook): string =>
  `${s.slot} look=${s.look} material=${s.material} geometry=${s.geometry} indices=${s.indices} first=${s.first.join(',')} emissive=${s.emissive.join(',')}`;

/** 一个收集器：note(标签, 实体) 量一个实体记一条。 */
function collector(world: Parameters<typeof effectiveLook>[0], assets: Parameters<typeof effectiveLook>[1]) {
  const looks: Record<string, string[]> = {};
  const materials: Record<string, MaterialSummary> = {};
  const note = (label: string, entity: unknown, baseMaterial?: (slotName: string) => number | null): void => {
    if (looks[label] !== undefined) throw new Error(`标签重复：${label}`);
    const { slots, handles } = effectiveLook(world, assets, entity as EntityHandle, baseMaterial);
    looks[label] = slots.map(line);
    slots.forEach((slot, i) => {
      materials[slot.material] ??= summarizeMaterial(assets, handles[i]!);
    });
  };
  return { looks, materials, note };
}

/** 光效这一头：散件、遗物、战力光环、特效、状态标记。 */
export function recordEffectLooks(): LookRecords {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets);
  const field = createHeightField();
  const loot = new LootView(world, assets, materials, field);
  const bags = new BagView(world, assets, materials, field);
  const auras = new PowerAuraView(world, assets, materials);
  const fx = new FxView(world, assets, materials, field);
  const status = new StatusView(world, assets, materials);
  const { looks, materials: seen, note } = collector(world, assets);
  try {
    // ── 散件：4 个部位 × 8 档。
    {
      const state = createMatch({ seed: 5 });
      for (let r = 0; r < RARITY_COUNT; r += 1) SLOTS.forEach((slot, k) => placeLoot(state, r * 4, k * 4, slot, r));
      loot.update(state.loot, 0, 0, 1);
      const slots = (loot as unknown as { slots: { icon: number; beam: number; lootId: number }[] }).slots;
      for (const item of state.loot) {
        const slot = slots.find((s) => s.lootId === item.id)!;
        note(`loot/${item.item.slot}/r${item.item.rarity}/beam`, slot.beam);
        note(`loot/${item.item.slot}/r${item.item.rarity}/icon`, slot.icon);
      }
    }
    // ── 遗物：包里最高档 0～7，每个包两件（最高档那件 + 一件粗铁）。
    {
      const state = createMatch({ seed: 9 });
      for (let r = 0; r < RARITY_COUNT; r += 1) placeBag(state, r * 6, 0, state.fighters[r % FIGHTER_COUNT]!, [['weapon', r], ['boots', 0]]);
      const slots = (bags as unknown as { slots: { body: number; glow: number; gems: number[]; bagId: number }[] }).slots;
      // 遗物掉出来 1 秒多才长满：先在 -1 秒看见它，量的是长满以后的样子（和改之前的样本比）。
      bags.update(state.bags, -1);
      bags.update(state.bags, 1);
      for (let r = 0; r < RARITY_COUNT - 1; r += 1) {
        const slot = slots.find((s) => s.bagId === r)!;
        note(`bag/best${r}/glow`, slot.glow);
        note(`bag/best${r}/gem0`, slot.gems[0]!);
        if (r === 0) note('bag/body', slot.body);
      }
      const rainbow = slots.find((s) => s.bagId === RARITY_COUNT - 1)!;
      note('bag/best7/gem0', rainbow.gems[0]!);
      RAINBOW_TIMES.forEach((now, i) => {
        bags.update(state.bags, now);
        note(`bag/best7/glow@${i}`, rainbow.glow);
      });
    }
    // ── 战力光环：直接写战力（定档位）和身上装备的品质（定颜色）。
    {
      const state = createMatch({ seed: 7 });
      const anchors = state.fighters.map((f) => ({ x: f.x, y: 1, z: f.z }));
      const range = powerRange();
      const self = state.fighters[0]!;
      const entity = () => (auras as unknown as { slots: { entity: number }[] }).slots[0]!.entity;
      for (let tier = 1; tier <= 3; tier += 1) {
        for (let r = 0; r < RARITY_COUNT; r += 1) {
          wearSet(state, self, r);
          self.power = range.base + (range.max - range.base) * (AURA_THRESHOLDS[tier - 1]! + 0.01);
          if (r < RARITY_COUNT - 1) {
            auras.update(state, anchors, 1);
            note(`aura/tier${tier}/r${r}`, entity());
          } else {
            RAINBOW_TIMES.forEach((now, i) => {
              auras.update(state, anchors, now);
              note(`aura/tier${tier}/r${r}@${i}`, entity());
            });
          }
        }
      }
    }
    // ── 特效。
    {
      const state = createMatch({ seed: 7 });
      const scratch = createMatch({ seed: 3 });
      const anchors = state.fighters.map((f) => ({ x: f.x, y: 0, z: f.z }));
      fx.setAnchors(anchors);
      const pools = (fx as unknown as { pools: Record<FxKind, { slots: { entity: number }[] }> }).pools;
      /** 这种特效最近放出来的第 back 个（0 = 最后一个）。 */
      const last = (kind: FxKind, back = 0): number => {
        const slots = pools[kind].slots;
        return slots[(((fx.emitted[kind] - 1 - back) % slots.length) + slots.length) % slots.length]!.entity;
      };
      const stats = computeStats([null, null, null, null], 0);
      const replace = (rarity: number): SimEvent => ({
        type: 'loot-replace', fighterId: 0, sourceKind: 'loot', sourceId: 0, item: newItem(scratch, 'armor', rarity), replaced: null, expGained: 0,
        powerBefore: 300, powerAfter: 460, statsBefore: stats, statsAfter: stats,
      });
      // 换上更强的装备：光柱 + 地面光环（烬冠取 6 个时刻）。
      for (let r = 0; r < RARITY_COUNT; r += 1) {
        const times = r < RARITY_COUNT - 1 ? [1] : RAINBOW_TIMES;
        times.forEach((now, i) => {
          fx.onEvent(replace(r), now, state);
          const tag = r < RARITY_COUNT - 1 ? `r${r}` : `r${r}@${i}`;
          note(`fx/replace/${tag}/pillar`, last('pillar'));
          note(`fx/replace/${tag}/halo`, last('halo'));
        });
      }
      // 升阶位：三个大阶位各放一次“跨大阶位”的整套（光柱 + 两圈光环 + 冲击环）。
      for (const level of [1, 3, 6]) {
        fx.onEvent({ type: 'realm-up', fighterId: 0, level, major: true, powerBefore: 460, powerAfter: 480, statsBefore: stats, statsAfter: stats, x: 0, z: 0 }, 1, state);
        note(`fx/realm${level}/pillar`, last('pillar'));
        note(`fx/realm${level}/halo`, last('halo', 1));
        note(`fx/realm${level}/halo2`, last('halo'));
        note(`fx/realm${level}/nova`, last('nova'));
      }
      // 刀光：没武器、8 档武器（烬冠取 6 个时刻）、反击。
      const self = state.fighters[0]!;
      const hit = (overrides = {}) => attackEvent({ x: self.x + 2, z: self.z, ...overrides });
      fx.onEvent(hit(), 1, state);
      note('fx/slash/bare', last('slash'));
      note('fx/spark', last('spark'));
      for (let r = 0; r < RARITY_COUNT; r += 1) {
        self.gear[0] = newItem(state, 'weapon', r);
        const times = r < RARITY_COUNT - 1 ? [1] : RAINBOW_TIMES;
        times.forEach((now, i) => {
          fx.onEvent(hit(), now, state);
          note(`fx/slash/${r < RARITY_COUNT - 1 ? `r${r}` : `r${r}@${i}`}`, last('slash'));
        });
      }
      self.gear[0] = newItem(state, 'weapon', 2);
      fx.onEvent(hit({ attackerId: 1, targetKind: 'fighter', targetId: 0, counter: true, x: self.x, z: self.z }), 1, state);
      note('fx/slash/counter', last('slash'));
      // 首领出场：光柱 + 红、金两圈冲击环 + 两圈地面光环。
      fx.onEvent({ type: 'boss-spawn', monsterId: 1592, generation: 2, x: 3, z: -2, maxHp: 6300, atk: 234 }, 10, state);
      note('fx/boss-spawn/pillar', last('pillar'));
      note('fx/boss-spawn/nova-red', last('nova', 1));
      note('fx/boss-spawn/nova-gold', last('nova'));
      note('fx/boss-spawn/halo-gold', last('halo', 1));
      note('fx/boss-spawn/halo-red', last('halo'));
      // 首领预兆：一圈红色的地面光环。
      {
        const omen = createMatch({ seed: 21 });
        const boss = omen.monsters.at(-1)!;
        boss.alive = false;
        boss.deathTick = 10;
        omen.tick = (CIRCLE_PHASES[0]!.startSecond + SHRINK_DURATION_SECONDS) * TICKS_PER_SECOND - 2 * TICKS_PER_SECOND;
        const before = fx.bossFx.omens;
        fx.bossOmen(omen, 20);
        if (fx.bossFx.omens !== before + 1) throw new Error('预兆没有放出来');
        note('fx/boss-omen/halo', last('halo'));
      }
      // 其余几种（材质不变的）各量一个，免得改动时误伤。
      fx.onEvent(hit({ crit: true, lifesteal: 5 }), 30, state);
      note('fx/crit', last('crit'));
      note('fx/heal', last('heal'));
      fx.onEvent(hit({ dodged: true, damage: 0 }), 30, state);
      note('fx/whiff', last('whiff'));
      fx.onEvent({ type: 'whirlwind', fighterId: 0, x: 0, z: 0 }, 30, state);
      note('fx/ring', last('ring'));
      fx.onEvent({ type: 'fighter-death', fighterId: 2, killerKind: 'circle', killerId: -1, killerName: '', rank: 8, x: 0, z: 0, bagId: -1 }, 30, state);
      note('fx/puff', last('puff'));
      for (let tier = 1; tier <= BOSS_TIER; tier += 1) {
        fx.onEvent({ type: 'monster-death', monsterId: tier, tier, killerFighterId: 0, x: tier, z: 0 }, 30, state);
        note(`fx/burst/tier${tier}`, last('burst'));
      }
    }
    // ── 状态标记：搜刮圈（平时 / 挨打）、眩晕星。
    {
      const state = createMatch({ seed: 4 });
      state.tick = 600;
      const fighters = state.fighters.map((f) => ({ x: f.x, y: 2, z: f.z, model: { height: 2.15 } }));
      const monsters = state.monsters.map((m) => ({ x: m.x, y: 1, z: m.z, model: { height: 1.5 } }));
      const bot = state.fighters[5]!;
      bot.looting = { sourceKind: 'bag', sourceId: 0, itemUid: 9, windowOpenTick: 590, itemTick: 590, decideTick: 640, moveArmed: true, lastHitTick: -1, handled: 0 };
      state.fighters[3]!.stunTicks = 30;
      status.update(state, fighters, monsters, 1, 0, 0, 40);
      const marks = status as unknown as { fighterStun: { entity: number }[]; fighterLoot: { entity: number }[] };
      note('status/looting/calm', marks.fighterLoot[5]!.entity);
      note('status/stun', marks.fighterStun[3]!.entity);
      bot.looting.lastHitTick = state.tick;
      status.update(state, fighters, monsters, 1.1, 0, 0, 40);
      note('status/looting/alert', marks.fighterLoot[5]!.entity);
    }
  } finally {
    status.dispose();
    fx.dispose();
    auras.dispose();
    bags.dispose();
    loot.dispose();
    materials.dispose();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  }
  return { looks, materials: seen };
}

/** 战士这一头：8 个人的队伍布和身体，穿各档装备时四件的金属位和镶边位。模型用内存加载器读正式的战士文件。 */
export async function recordHeroLooks(): Promise<LookRecords> {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const lease = acquireModelRegistry(world, assets, { source: createGlbMemorySource(assets, { [HERO]: new Uint8Array(readFileSync(`assets/models/${HERO_RECORDED}`)) }) });
  const materials = createMaterials(assets);
  const actors = new ActorView(world, assets, materials, createHeightField());
  const { looks, materials: seen, note } = collector(world, assets);
  try {
    const registry = lease.registry;
    const state = createMatch({ seed: 7 });
    state.tick = 600;
    actors.beginMatch(state);
    await registry.settled;
    const frame = (now: number) => {
      actors.update(state, 1, DT, now, 0);
      world.update(DT).unwrap();
    };
    const base = (slotName: string) => registry.baseMaterial('character.hero', slotName);
    const node = (id: number, name: string) => actors.heroModels.instanceOf(id)!.nodes.get(name)!;
    // 光着：8 个人的队伍布和身体。
    frame(1);
    frame(1 + DT);
    for (let id = 0; id < FIGHTER_COUNT; id += 1) {
      note(`hero/f${id}/team`, node(id, 'team'), base);
      note(`hero/f${id}/body`, node(id, 'body'), base);
    }
    // 8 个人一起穿同一档的全套：0～6 档各量一次；烬冠取 6 个时刻（四个部位各轮到不同的颜色）。量 0 号和 5 号两个人。
    for (let r = 0; r < RARITY_COUNT; r += 1) {
      for (const f of state.fighters) SLOTS.forEach((slot, k) => (f.gear[k] = newItem(state, slot, r)));
      const times = r < RARITY_COUNT - 1 ? [1] : WORN_RAINBOW_TIMES;
      times.forEach((now, i) => {
        frame(now);
        frame(now + DT / 4);
        for (const id of [0, 5]) {
          for (const name of GEAR_NODES) note(`hero/f${id}/${r < RARITY_COUNT - 1 ? `r${r}` : `r${r}@${i}`}/${name}`, node(id, name), base);
        }
      });
    }
    // 穿着装备时队伍布和身体没被带着改掉。
    note('hero/f0/team-dressed', node(0, 'team'), base);
    note('hero/f0/body-dressed', node(0, 'body'), base);
  } finally {
    actors.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  }
  return { looks, materials: seen };
}

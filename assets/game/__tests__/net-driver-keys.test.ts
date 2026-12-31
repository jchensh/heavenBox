/**
 * 局域网对战里的按键手感要和单机一样（审查后补的；整机：真正的根插件 + 假键鼠，另一头是真的房间和真的规则）。
 * 对战里自己的状态是晚几步的“复制品”，画面层有两处是看着自己的状态处理按键的，照复制品看会判断错：
 *  - 空格以后两三帧里按的 Q（或者逐风的第二下空格）：单机里先留着、冲刺落地再交；对战里要是当成“现在能用”发上去，
 *    服务器上那个人正在冲刺，规则不理，这一下就白按了；
 *  - 按着左键走到装备旁、不松手按 F：单机里这一次按住从此不算移动；对战里窗口晚几帧才显出来，要是因为“窗口没开”
 *    又把按住当成移动，这条移动发到服务器正好把刚开的窗口关掉。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLASSES } from '../../sim/config.ts';
import type { ClassId, Fighter } from '../../sim/types.ts';
import type { HudCommand } from '../../shared/royale-protocol.ts';
import { setSelfId } from '../self-id.ts';
import { placeLoot, quiet } from './loot-fixtures.ts';
import { createVsKit, KIT_RELEASE, type VsKit } from './net-driver-kit.ts';
import { DT, disposeHarnesses, flush, hudEvents, install, type Harness } from './royale-harness.ts';

afterEach(() => {
  vi.restoreAllMocks();
  disposeHarnesses();
  setSelfId(0);
});

type Bare<C> = C extends HudCommand ? Omit<C, 'type'> : never;
const cmd = (command: Bare<HudCommand>): HudCommand => ({ type: 'br-command', ...command }) as HudCommand;
const SEED = 20261231;
const SLOW = 90_000;

/** 过 n 帧：每帧假网络先走一下，再让世界走一帧。 */
async function run(h: Harness, kit: VsKit, n = 1): Promise<void> {
  await flush();
  for (let i = 0; i < n; i += 1) {
    kit.pump();
    h.world.update(DT).unwrap();
    h.keyboard.pressed.clear();
    h.mouse.movementDelta.x = 0;
    h.mouse.movementDelta.y = 0;
    h.mouse.wheelDelta = 0;
    if (i % 30 === 29) await flush();
  }
  await flush();
}

/** 装上根插件，进房间，选职业，自己开战；把别人挪远（没人来打扰），等复制品跟上。 */
async function startNetMatch(kit: VsKit, classId: ClassId): Promise<Harness> {
  const h = install({ config: { seed: SEED, classes: true, net: kit.env } });
  const until = async (done: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 30 && !done(); i += 1) await run(h, kit);
    if (!done()) throw new Error(`没等到：${what}`);
  };
  h.send(cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: KIT_RELEASE }));
  await until(() => h.driver.hudNet?.phase === 'lobby', '进了房间');
  h.send(cmd({ kind: 'select-class', classId }));
  await until(() => h.driver.hudNet?.players[0]?.ready === true, '准备好了');
  h.send(cmd({ kind: 'net-start' }));
  await until(() => !h.driver.selecting, '开打');
  quiet(kit.server.state!);
  await run(h, kit, 20);
  return h;
}

/** 把服务器上这个人的空格和 Q 的冷却清掉（只为了不用干等）。 */
function refill(f: Fighter): void {
  f.cls.dashCharges = CLASSES[f.classId!].dash.charges;
  f.cls.dashRechargeTicks = 0;
  f.skillCdTicks[0] = 0;
  f.skillCdTicks[1] = 0;
}

const count = (kit: VsKit, key: string): number => kit.server.events.get(key) ?? 0;
/** 服务器喂给 0 号的操作里，带着这个键的有几条。 */
const fedWith = (kit: VsKit, key: 'dash' | 'whirlwind'): number => kit.server.fed.filter((row) => row[0]?.[key] === true).length;

describe('对战里的按键（根插件）', () => {
  it('空格之后 0、1、2、4 帧按 Q：每次都是冲一次、Q 也放出来一次（改之前 0～2 帧的 Q 发上去了但服务器不认）', async () => {
    const kit = createVsKit();
    const h = await startNetMatch(kit, 'cleaver');
    const me = kit.server.state!.fighters[0]!;
    for (const gap of [0, 1, 2, 4]) {
      // 冷却清掉，等复制品跟上。
      refill(me);
      await run(h, kit, 12);
      const dashes = count(kit, 'dash@0');
      const casts = count(kit, 'cast-start@0');
      const sentQ = fedWith(kit, 'whirlwind');
      h.keyboard.down.add('KeyD');
      h.keyboard.pressed.add('Space');
      if (gap === 0) h.keyboard.pressed.add('KeyQ');
      else {
        await run(h, kit, gap);
        h.keyboard.pressed.add('KeyQ');
      }
      await run(h, kit, 90);
      h.keyboard.down.delete('KeyD');
      expect(count(kit, 'dash@0') - dashes, `隔 ${gap} 帧：冲刺`).toBe(1);
      expect(count(kit, 'cast-start@0') - casts, `隔 ${gap} 帧：Q`).toBe(1);
      // 没有多按：带着 Q 的操作只发了一条。
      expect(fedWith(kit, 'whirlwind') - sentQ, `隔 ${gap} 帧：带 Q 的操作`).toBe(1);
    }
    expect(kit.sockets).toHaveLength(1);
  }, SLOW);

  it('逐风连按两下空格（隔 1 帧、隔 2 帧）：冲两次；按住空格不放只冲一次', async () => {
    const kit = createVsKit();
    const h = await startNetMatch(kit, 'gale');
    const me = kit.server.state!.fighters[0]!;
    for (const gap of [1, 2]) {
      refill(me);
      await run(h, kit, 12);
      const dashes = count(kit, 'dash@0');
      h.keyboard.down.add('KeyW');
      h.keyboard.pressed.add('Space');
      await run(h, kit, gap);
      h.keyboard.pressed.add('Space');
      await run(h, kit, 60);
      h.keyboard.down.delete('KeyW');
      expect(count(kit, 'dash@0') - dashes, `隔 ${gap} 帧`).toBe(2);
    }
    refill(me);
    await run(h, kit, 12);
    const dashes = count(kit, 'dash@0');
    h.keyboard.down.add('Space');
    h.keyboard.pressed.add('Space');
    await run(h, kit, 40);
    h.keyboard.down.delete('Space');
    expect(count(kit, 'dash@0') - dashes).toBe(1);
  }, SLOW);

  it('按住左键走到装备旁、不松手按 F：服务器上的窗口一直开着（改之前只开了一帧就被自己的移动关掉）；松开再点地面才关', async () => {
    const kit = createVsKit();
    const h = await startNetMatch(kit, 'cleaver');
    const state = kit.server.state!;
    const me = state.fighters[0]!;
    const item = placeLoot(state, me.x - 1.5, me.z, 'helmet', 2);
    h.mouse.position = { x: 1300, y: 450 };
    h.mouse.buttons.add(0);
    await run(h, kit, 6);
    expect(h.read().moveGoal).not.toBeNull();
    h.keyboard.pressed.add('KeyF');
    await run(h, kit, 1);
    // 左键一直按着 40 帧：每一帧服务器上的窗口都开着。
    let openFrames = 0;
    for (let i = 0; i < 40; i += 1) {
      await run(h, kit, 1);
      if (me.looting !== null) openFrames += 1;
    }
    expect(openFrames).toBeGreaterThanOrEqual(36);
    expect(me.looting).toMatchObject({ itemUid: item.item.uid });
    expect(count(kit, 'loot-open')).toBe(1);
    expect(count(kit, 'loot-close')).toBe(0);
    expect(h.read().mouseHoldBlocked).toBe(true);
    expect(h.read().moveGoal).toBeNull();
    expect(h.read().self.looting).toMatchObject({ itemUid: item.item.uid });
    expect(hudEvents(h).filter((e) => e.kind === 'loot-close')).toEqual([]);
    // 松开：窗口还在。再点一下地面：这才是走开，窗口关掉。
    h.mouse.buttons.clear();
    await run(h, kit, 6);
    expect(h.read().mouseHoldBlocked).toBe(false);
    expect(me.looting).not.toBeNull();
    h.mouse.buttons.add(0);
    await run(h, kit, 2);
    h.mouse.buttons.clear();
    await run(h, kit, 12);
    expect(me.looting).toBeNull();
    expect(count(kit, 'loot-close')).toBe(1);
    expect(item.alive).toBe(true);
  }, SLOW);

  it('按住左键时按 F 但够不着东西：服务器的结果回来以后照常接着走（不会一直卡着不动）', async () => {
    const kit = createVsKit();
    const h = await startNetMatch(kit, 'cleaver');
    const me = kit.server.state!.fighters[0]!;
    h.mouse.position = { x: 1300, y: 450 };
    h.mouse.buttons.add(0);
    await run(h, kit, 4);
    h.keyboard.pressed.add('KeyF');
    await run(h, kit, 1);
    const at = { x: me.x, z: me.z };
    await run(h, kit, 40);
    expect(me.looting).toBeNull();
    expect(h.read().mouseHoldBlocked).toBe(false);
    expect(h.read().moveGoal).not.toBeNull();
    expect(Math.hypot(me.x - at.x, me.z - at.z)).toBeGreaterThan(1.5);
  }, SLOW);
});

/**
 * 局域网对战：F 刚按下去、对比窗口还没在复制品上显出来的那几步，紧跟着按的空格 / Q 要和单机里一样处理（复审后补的）。
 * 单机里 F 的当步窗口就开了，后面的空格 / Q 照“窗口开着”的规矩先留着、给方向的那一步一起交；
 * 对战里复制品晚几步，要是照“窗口没开”把空格 / Q 直接发上去，服务器上窗口正开着，规则不理，这一下就白按了。
 *
 * 同一套按键分别喂给单机和对战（真的房间、真的规则、假网络），比两边出了几次冲刺、放了几次 Q、窗口开关了几次。
 * 走的是画面层真正用的那几个函数：latchKeys → keyWait → netKeyWait → takeFighterInput → step。不装引擎。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { CLASSES } from '../../sim/config.ts';
import type { Fighter, MatchState, SimEvent } from '../../sim/types.ts';
import type { HudCommand } from '../../shared/royale-protocol.ts';
import { MatchDriver } from '../match-driver.ts';
import { createLatch, keyWait, KEYS, latchKeys, takeFighterInput, type KeyReader } from '../player-input.ts';
import { selfId, setSelfId } from '../self-id.ts';
import { placeLoot, quiet } from './loot-fixtures.ts';
import { createVsKit, KIT_RELEASE, type VsKit } from './net-driver-kit.ts';

afterEach(() => setSelfId(0));

type Bare<C> = C extends HudCommand ? Omit<C, 'type'> : never;
const cmd = (command: Bare<HudCommand>): HudCommand => ({ type: 'br-command', ...command }) as HudCommand;

/** 一套按键：第几帧按下哪些键（“按一下”），和从第几帧起一直按住的键。 */
interface Script {
  readonly held: Readonly<Record<string, number>>;
  readonly presses: Readonly<Record<number, readonly string[]>>;
  readonly frames: number;
}
interface Tally {
  dash: number;
  cast: number;
  open: number;
  close: number;
}

/** 假键盘：这一帧“刚按下”的键和“按着”的键。 */
function keyboardAt(script: Script, frame: number): KeyReader {
  const pressed = script.presses[frame] ?? [];
  const down = (code: string): boolean => script.held[code] !== undefined && frame >= script.held[code]!;
  return { downCode: (code) => down(code) || pressed.includes(code), justPressedCode: (code) => pressed.includes(code) || script.held[code] === frame };
}

/** 把服务器 / 单机上这个人的空格和 Q 的冷却清掉，身边放一件够得着的装备。 */
function arrange(state: MatchState): Fighter {
  const me = quiet(state);
  me.cls.dashCharges = CLASSES[me.classId!].dash.charges;
  me.cls.dashRechargeTicks = 0;
  me.skillCdTicks[0] = 0;
  me.skillCdTicks[1] = 0;
  // 自动分解关掉：不然这件装备会被当场分解，窗口根本不开。
  me.autoDismantleBelow = 0;
  placeLoot(state, me.x - 1.2, me.z, 'helmet', 3);
  return me;
}

function count(tally: Tally, event: SimEvent, self: number): void {
  if (event.type === 'dash' && event.fighterId === self) tally.dash += 1;
  else if (event.type === 'cast-start' && event.fighterId === self) tally.cast += 1;
  else if (event.type === 'loot-open' && event.fighterId === self) tally.open += 1;
  else if (event.type === 'loot-close' && event.fighterId === self) tally.close += 1;
}

/** 画面层每个固定步做的那几件事。 */
function playFrame(driver: MatchDriver, keyboard: KeyReader, latch: ReturnType<typeof createLatch>, onEvent?: (event: SimEvent) => void): void {
  latchKeys(keyboard, latch);
  const self = driver.state.fighters[selfId()];
  const wait = driver.netKeyWait(self, keyWait(self, driver.state.tick));
  driver.step(takeFighterInput(keyboard, latch, undefined, self?.x ?? 0, self?.z ?? 0, wait), onEvent === undefined ? {} : { onEvent });
}

function playSolo(script: Script): Tally {
  const driver = new MatchDriver(() => 20261231, undefined, true);
  driver.applyCommand(cmd({ kind: 'select-class', classId: 'cleaver' }));
  // 第一步把“自动分解”的设置带进去以后再摆东西（不然摆好的设置会被它盖掉）。
  driver.applyCommand(cmd({ kind: 'auto-dismantle', below: 0 }));
  driver.step({ moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' });
  arrange(driver.state);
  const tally: Tally = { dash: 0, cast: 0, open: 0, close: 0 };
  const latch = createLatch();
  for (let frame = 0; frame < script.frames; frame += 1) playFrame(driver, keyboardAt(script, frame), latch, (event) => count(tally, event, 0));
  return tally;
}

function playNet(script: Script, kit: VsKit = createVsKit()): Tally {
  let seeds = 0;
  const driver = new MatchDriver(() => 900 + seeds++, undefined, true, kit.env);
  const idle: KeyReader = { downCode: () => false, justPressedCode: () => false };
  const latch = createLatch();
  const frame = (keyboard: KeyReader = idle): void => {
    kit.pump();
    driver.syncNet();
    playFrame(driver, keyboard, latch);
  };
  const until = (done: () => boolean, what: string): void => {
    for (let i = 0; i < 30 && !done(); i += 1) frame();
    if (!done()) throw new Error(`没等到：${what}`);
  };
  driver.applyCommand(cmd({ kind: 'net-join', name: '阿青', aspect: 16 / 9, build: KIT_RELEASE }));
  until(() => driver.hudNet?.phase === 'lobby', '进了房间');
  driver.applyCommand(cmd({ kind: 'auto-dismantle', below: 0 }));
  driver.applyCommand(cmd({ kind: 'select-class', classId: 'cleaver' }));
  until(() => driver.hudNet?.players[0]?.ready === true, '准备好了');
  driver.applyCommand(cmd({ kind: 'net-start' }));
  until(() => !driver.selecting, '开打');
  for (let i = 0; i < 20; i += 1) frame();
  arrange(kit.server.state!);
  // 等复制品看见那件装备、冷却也跟上。
  for (let i = 0; i < 20; i += 1) frame();
  const base = { dash: kit.server.events.get('dash@0') ?? 0, cast: kit.server.events.get('cast-start@0') ?? 0, open: kit.server.events.get('loot-open@0') ?? 0, close: kit.server.events.get('loot-close@0') ?? 0 };
  for (let i = 0; i < script.frames; i += 1) frame(keyboardAt(script, i));
  expect(kit.sockets).toHaveLength(1);
  return {
    dash: (kit.server.events.get('dash@0') ?? 0) - base.dash, cast: (kit.server.events.get('cast-start@0') ?? 0) - base.cast,
    open: (kit.server.events.get('loot-open@0') ?? 0) - base.open, close: (kit.server.events.get('loot-close@0') ?? 0) - base.close,
  };
}

describe('F 还在路上的那几步，紧跟着按的空格 / Q（对战要和单机一样）', () => {
  for (const gap of [1, 2, 3, 5, 8]) {
    it(`按着方向按 F，隔 ${gap} 帧按空格：单机是关窗冲出去一次，对战也是（改之前隔 1、2 帧的那一下白按）`, () => {
      const script: Script = { held: { [KEYS.forward]: -30 }, presses: { 0: [KEYS.interact], [gap]: [KEYS.dash] }, frames: 60 };
      const solo = playSolo(script);
      expect(solo).toEqual({ dash: 1, cast: 0, open: 1, close: 1 });
      expect(playNet(script)).toEqual(solo);
    });

    it(`站着按 F，隔 ${gap} 帧一起按下方向和 Q：单机是关窗放出一次 Q，对战也是`, () => {
      // 方向从按 Q 的那一帧起按住。
      const script: Script = { held: { [KEYS.right]: gap }, presses: { 0: [KEYS.interact], [gap]: [KEYS.whirlwind] }, frames: 60 };
      const solo = playSolo(script);
      expect(solo).toEqual({ dash: 0, cast: 1, open: 1, close: 1 });
      expect(playNet(script)).toEqual(solo);
    });

    it(`站着按 F，隔 ${gap} 帧只按 Q、不给方向：两边一样（窗口不会因此关掉）`, () => {
      const script: Script = { held: {}, presses: { 0: [KEYS.interact], [gap]: [KEYS.whirlwind] }, frames: 60 };
      const solo = playSolo(script);
      expect(solo).toMatchObject({ open: 1, close: 0 });
      expect(playNet(script)).toEqual(solo);
    });
  }

  it('够不着东西的 F：后面的空格 / Q 不用白等，两边都照常放出来', () => {
    const script: Script = { held: { [KEYS.forward]: -30 }, presses: { 0: [KEYS.interact], 1: [KEYS.dash], 30: [KEYS.whirlwind] }, frames: 80 };
    const kit = createVsKit();
    // 对战这一头把那件装备放到够不着的地方：先照常摆好，再挪远。
    const originalAfter = kit.server.afterStep;
    kit.server.afterStep = (state) => {
      originalAfter?.(state);
      for (const loot of state.loot) if (loot.alive && Math.hypot(loot.x - state.fighters[0]!.x, loot.z - state.fighters[0]!.z) < 6) loot.alive = false;
    };
    const net = playNet(script, kit);
    expect(net).toEqual({ dash: 1, cast: 1, open: 0, close: 0 });
  });
});

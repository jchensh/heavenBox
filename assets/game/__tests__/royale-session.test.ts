/**
 * 整机测试：把真正的根插件装进没有渲染器的 World，跑若干帧，
 * 检查不报错、实体 / 材质预算、HUD 消息、重开、AI 接管 + 16 倍速打完一整局。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MAP_RADIUS } from '../../sim/config.ts';
import { CAMERA_PITCH, DEFAULT_DISTANCE, MAX_DISTANCE, MIN_DISTANCE } from '../royale-camera.ts';
import { disposeHarnesses, hudEvents, hudStates, install } from './royale-harness.ts';

afterEach(() => disposeHarnesses());

describe('根插件（无渲染器）', () => {
  it('开局：自动开始一局，HUD 状态按协议送达', async () => {
    const h = install();
    await h.frame(30);
    const states = hudStates(h);
    expect(states.length).toBeGreaterThanOrEqual(5);
    // 约每秒 15 次：30 帧（半秒）不应超过 10 条。
    expect(states.length).toBeLessThanOrEqual(10);
    const first = states[0]!;
    expect(first.type).toBe('br-hud');
    expect(first.matchId).toBe(1);
    expect(first.phase).toBe('running');
    expect(first.alive).toBe(8);
    expect(first.total).toBe(8);
    expect(first.mapRadius).toBe(MAP_RADIUS);
    expect(first.circle.radius).toBe(300);
    expect(first.circle.phase).toBe(0);
    expect(first.self.alive).toBe(true);
    expect(first.self.hp).toBe(first.self.maxHp);
    expect(first.result).toBeNull();
    expect(Array.isArray(first.labels)).toBe(true);
    expect(first.labels.length).toBeLessThanOrEqual(24);
    // 出生点每点 2 人：开局镜头里应该能看到同点的对手。
    expect(first.minimap.fighters.length).toBe(21);
    const read = h.read();
    expect(read.tick).toBe(30);
    expect(read.alive).toBe(8);
    expect(read.circleRadius).toBe(300);
  });

  it('预算：怪物再多，网格实体也 ≤ 900、材质 ≤ 60；每帧只更新镜头附近的怪', async () => {
    const h = install();
    await h.frame(5);
    const read = h.read();
    // 怪物数量读这一局的模拟状态（不写死）：每只怪 1 个实体，首领多 1 个光环。
    expect(read.monsters).toBeGreaterThan(50);
    expect(read.meshEntities).toBeGreaterThan(read.monsters);
    expect(read.meshEntities).toBeLessThanOrEqual(900);
    // 除怪物以外的东西（地形、摆设、玩家、掉落、特效、光环）不随怪物数量涨。
    expect(read.meshEntities - read.monsters).toBeLessThanOrEqual(520);
    expect(read.materials).toBeLessThanOrEqual(60);
    expect(read.monsterWrites).toBeLessThan(read.monsters / 2);
  });

  it('按住 W 会移动；空格冲刺会发技能事件', async () => {
    const h = install();
    await h.frame(2);
    const start = h.read().self;
    h.keyboard.down.add('KeyW');
    await h.frame(60);
    const moved = h.read().self;
    const distance = Math.hypot(moved.x - start.x, moved.z - start.z);
    expect(distance).toBeGreaterThan(3);
    // 镜头固定看向北：W 永远是往 +Z 走（障碍可能让它稍微偏一点，但大方向是北）。
    expect(moved.z - start.z).toBeGreaterThan(2);
    expect(Math.abs(moved.x - start.x)).toBeLessThan(distance * 0.7);
    h.keyboard.down.delete('KeyW');
    // D 往屏幕右边走 = 世界 -X。
    h.keyboard.down.add('KeyD');
    await h.frame(60);
    expect(h.read().self.x - moved.x).toBeLessThan(-2);
    h.keyboard.down.delete('KeyD');
    h.keyboard.pressed.add('Space');
    await h.frame(3);
    expect(hudEvents(h).some((e) => e.kind === 'skill' && e.skill === 0)).toBe(true);
  });

  it('镜头：固定角度不随鼠标转，不锁指针；滚轮只在小范围里缩放；HUD 的 cameraYaw 恒为 0', async () => {
    const h = install();
    await h.frame(8);
    // 开局只调一次宿主：关掉“点画面锁鼠标”。
    expect(h.lockCalls).toEqual([false]);
    expect(h.read().pointerLockAllowed).toBe(false);
    const pitchOf = () => {
      const { cameraEye: e, cameraLook: l } = h.read();
      expect(l[0] - e[0]).toBeCloseTo(0, 6);
      expect(l[2] - e[2]).toBeGreaterThan(0);
      return Math.atan2(e[1] - l[1], Math.hypot(l[0] - e[0], l[2] - e[2]));
    };
    expect(pitchOf()).toBeCloseTo(CAMERA_PITCH, 6);
    expect(h.read().cameraDistance).toBeCloseTo(DEFAULT_DISTANCE, 6);
    expect(hudStates(h).at(-1)!.self.cameraYaw).toBe(0);
    // 就算（假装）锁了指针并大幅移动鼠标，镜头也不转。
    h.mouse.pointerLocked = true;
    h.mouse.movementDelta.x = 300;
    h.mouse.movementDelta.y = 200;
    await h.frame(8);
    expect(pitchOf()).toBeCloseTo(CAMERA_PITCH, 6);
    expect(hudStates(h).at(-1)!.self.cameraYaw).toBe(0);
    expect(h.read().cameraYaw).toBe(0);
    // 滚轮往后滚很多格：拉远到上限为止。
    h.mouse.wheelDelta = 50;
    await h.frame(90);
    expect(h.read().cameraDistance).toBeCloseTo(MAX_DISTANCE, 2);
    h.mouse.wheelDelta = -50;
    await h.frame(90);
    expect(h.read().cameraDistance).toBeCloseTo(MIN_DISTANCE, 2);
    expect(pitchOf()).toBeCloseTo(CAMERA_PITCH, 6);
    expect(h.lockCalls).toEqual([false]);
  });

  it('按住鼠标左键：朝指针指的地面走；松开后走到那一点停下；键盘一按就取消', async () => {
    const h = install();
    await h.frame(4);
    const start = h.read().self;
    expect(h.read().moveGoal).toBeNull();
    // 指针放在画面右侧中间（画布 1600×900）：屏幕右 = 世界 -X。
    h.mouse.position = { x: 1300, y: 450 };
    h.mouse.buttons.add(0);
    await h.frame(40);
    const dragged = h.read().self;
    expect(dragged.x - start.x).toBeLessThan(-2);
    expect(h.read().moveGoal).not.toBeNull();
    // 松开：继续走到最后指的那一点（目的地不再变），到了就停。
    h.mouse.buttons.clear();
    await h.frame(1);
    const goal = h.read().moveGoal;
    expect(goal).not.toBeNull();
    await h.frame(300);
    // 不管是走到了，还是被障碍 / 怪物挡住（约半秒没进展自动取消），目的地一定已经结束，之后不再走动。
    expect(h.read().moveGoal).toBeNull();
    const stopped = h.read().self;
    await h.frame(30);
    const later = h.read().self;
    expect(Math.hypot(later.x - stopped.x, later.z - stopped.z)).toBeLessThan(0.5);
    // 再点一下左上角，然后按键盘：目的地被取消，按键盘方向走。
    h.mouse.position = { x: 200, y: 100 };
    h.mouse.buttons.add(0);
    await h.frame(2);
    h.mouse.buttons.clear();
    expect(h.read().moveGoal).not.toBeNull();
    h.keyboard.down.add('KeyS');
    await h.frame(3);
    expect(h.read().moveGoal).toBeNull();
    // 没有指针位置（比如触屏 / 无界面）时按键不报错。
    h.keyboard.down.clear();
    h.mouse.position = undefined;
    h.mouse.buttons.add(0);
    await h.frame(3);
    expect(h.read().moveGoal).toBeNull();
  });

  it('没有前端端口（无界面）时也自动开局并正常推进', async () => {
    const h = install({ port: false });
    await h.frame(120);
    const read = h.read();
    expect(read.tick).toBe(120);
    expect(read.phase).toBe('running');
    expect(read.alive).toBeGreaterThan(0);
  });

  it('重开命令：新的一局、新的种子、状态复位', async () => {
    const h = install();
    await h.frame(90);
    const before = h.read();
    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(10);
    const after = h.read();
    expect(after.matchId).toBe(before.matchId + 1);
    expect(after.seed).not.toBe(before.seed);
    expect(after.tick).toBeLessThan(20);
    expect(after.alive).toBe(8);
    expect(hudStates(h).at(-1)!.matchId).toBe(after.matchId);
    // 重开后预算不变（旧的摆设已经拆掉，怪物实体按新一局的怪物表复用）。
    expect(after.meshEntities).toBeLessThanOrEqual(900);
    expect(after.meshEntities - after.monsters).toBe(before.meshEntities - before.monsters);
  });

  it('活着且比赛没结束时按 R 不会重开', async () => {
    const h = install();
    await h.frame(10);
    h.keyboard.pressed.add('KeyR');
    await h.frame(5);
    expect(h.read().matchId).toBe(1);
    // 指针锁定整场关闭，只在开局调一次宿主。
    expect(h.lockCalls).toEqual([false]);
    expect(h.read().pointerLockAllowed).toBe(false);
  });

  it('AI 接管 + 16 倍速：打完一整局，发出结算', async () => {
    const h = install();
    h.send({ type: 'br-command', kind: 'autopilot', value: 1 });
    h.send({ type: 'br-command', kind: 'timescale', value: 16 });
    await h.frame(2);
    expect(h.read().autopilot).toBe(true);
    expect(h.read().timescale).toBe(16);
    // 一局最长 15 分钟 = 54000 步；16 倍速 → 最多 3375 帧（留一点余量）。
    for (let i = 0; i < 3600 && h.read().phase !== 'finished'; i += 120) await h.frame(120);
    const read = h.read();
    expect(read.phase).toBe('finished');
    expect(read.tick).toBeLessThanOrEqual(54000);
    expect(read.winnerId).toBeGreaterThanOrEqual(0);
    await h.frame(10);
    const last = hudStates(h).at(-1)!;
    expect(last.phase).toBe('finished');
    expect(last.result).not.toBeNull();
    expect(last.result!.rank).toBeGreaterThanOrEqual(1);
    expect(last.result!.rank).toBeLessThanOrEqual(8);
    expect(last.result!.winnerName.length).toBeGreaterThan(0);
    expect(last.result!.won).toBe(read.winnerId === 0);
    // 一整局里应该有击杀播报，圈也缩过。
    const events = hudEvents(h);
    expect(events.some((e) => e.kind === 'kill')).toBe(true);
    // 0 号玩家（AI 代打）和真人走同一套搜刮规则：替换的播报带战力和属性变化，数字都是有效的；
    // AI 只在战力会涨的时候替换，所以每一条都是涨的；分解的余烬加起来 = 它的累计余烬。
    const replaces = events.filter((e) => e.kind === 'loot-replace');
    let exp = 0;
    for (const e of replaces) {
      if (e.kind !== 'loot-replace') continue;
      for (const v of [e.powerBefore, e.powerAfter, e.expGained, ...Object.values(e.delta)]) expect(Number.isFinite(v)).toBe(true);
      expect(e.powerAfter).toBeGreaterThan(e.powerBefore);
      expect(e.item.slot).toBe(e.slot);
      exp += e.expGained;
    }
    for (const e of events) if (e.kind === 'loot-dismantle') exp += e.exp;
    expect(replaces.length).toBeGreaterThan(0);
    expect(exp).toBe(read.self.exp);
    expect(last.self.exp).toBe(read.self.exp);
    expect(last.result!.realmLevel).toBe(read.self.realmLevel);
    // 升了几层阶位就播了几条。
    expect(events.filter((e) => e.kind === 'realm-up').length).toBe(read.self.realmLevel);
    // 旧的自动拾取播报已经没有了。
    expect(events.some((e) => (e.kind as string) === 'loot')).toBe(false);
    // 它杀的怪：每只一条播报，hits ≥ 1，屏幕位置是有效数字。
    const monsterKills = events.filter((e) => e.kind === 'monster-kill');
    expect(monsterKills.length).toBe(last.self.monsterKills);
    for (const e of monsterKills) {
      if (e.kind !== 'monster-kill') continue;
      expect(e.hits).toBeGreaterThanOrEqual(1);
      expect(e.tier).toBeGreaterThanOrEqual(1);
      expect(Number.isFinite(e.sx) && Number.isFinite(e.sy)).toBe(true);
    }
    // 画面反馈确实放了：怪物爆开次数 = 全场死掉的怪；有人替换上更强的装备 / 升阶位就有光柱。
    expect(h.read().fxEmitted.burst).toBeGreaterThan(0);
    expect(h.read().fxEmitted.pillar).toBeGreaterThan(0);
    // 一整局下来预算没破：掉落物 / 遗物都在池子里，实体和材质数量和开局一样。
    expect(h.read().meshEntities).toBeLessThanOrEqual(900);
    expect(h.read().materials).toBeLessThanOrEqual(60);
    expect(h.read().loot.shown).toBeLessThanOrEqual(48);
    expect(h.read().bags.total).toBeLessThanOrEqual(7);
    expect(h.read().bags.shown).toBeLessThanOrEqual(h.read().bags.alive);
    // 结束后镜头跟着冠军。
    expect(read.cameraTarget).toBe(read.winnerId);
    // 指针从头到尾都是自由的（玩家随时能点“再来一局”）；画面时钟接着走（动作能播完）。
    expect(h.lockCalls).toEqual([false]);
    expect(h.read().pointerLockAllowed).toBe(false);
    const sinceFinish = h.read().secondsSinceFinish;
    expect(sinceFinish).toBeGreaterThan(0.1);
    await h.frame(30);
    expect(h.read().secondsSinceFinish).toBeCloseTo(sinceFinish + 0.5, 1);
    // 比赛结束后按 R 可以重开。
    h.keyboard.pressed.add('KeyR');
    await h.frame(5);
    expect(h.read().matchId).toBe(2);
    expect(h.read().phase).toBe('running');
    expect(h.read().secondsSinceFinish).toBe(0);
  }, 120_000);
});

/**
 * 整机测试：把真正的根插件装进没有渲染器的 World，跑若干帧，
 * 检查不报错、实体 / 材质预算、HUD 消息、重开、AI 接管 + 16 倍速打完一整局。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { BOSS_TIER, MAP_RADIUS, MONSTER_TIERS, MONSTER_TOTAL_BUDGET, NORMAL_MONSTER_TIER_COUNT } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import { LABEL_LIMIT } from '../hud-bridge.ts';
import { MONSTER_TIER_SLOTS } from '../model-slots.ts';
import { MONSTER_BODY_POOL } from '../monster-view.ts';
import { MATERIAL_BUDGET, MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import { CAMERA_PITCH, DEFAULT_DISTANCE, inGroundView, MAX_DISTANCE, MIN_DISTANCE, visibleGroundRadius } from '../royale-camera.ts';
import { THRONE_VIEW_STAGE } from '../showcase.ts';
import { clearStation, THRONE_VIEW_DISTANCE, THRONE_VIEW_STATIONS } from '../showcase-spots.ts';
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
    expect(first.labels.length).toBeLessThanOrEqual(LABEL_LIMIT);
    // 出生点每点 2 人：开局镜头里应该能看到同点的对手。
    expect(first.minimap.fighters.length).toBe(21);
    const read = h.read();
    expect(read.tick).toBe(30);
    expect(read.alive).toBe(8);
    expect(read.circleRadius).toBe(300);
  });

  it('展台消息里的站位（网址的 &spot=K）一路传到摆放：王座那一档 spot 1 / 2 时主角站到各自的站位上，镜头是那一档的距离；不带 spot 就是正中', async () => {
    for (const [spot, station] of THRONE_VIEW_STATIONS.entries()) {
      const h = install();
      await h.frame(2);
      h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage: THRONE_VIEW_STAGE, ...(spot === 0 ? {} : { spot }) });
      await h.frame(3);
      const at = clearStation(h.driver.state.map.obstacles, station), read = h.read();
      expect([read.self.x, read.self.z], `spot ${spot}`).toEqual([at.x, at.z]);
      expect(read.cameraDistance).toBeCloseTo(THRONE_VIEW_DISTANCE, 6);
      // 站位之间差九米，传丢了一定看得出来。
      expect(Math.hypot(at.x - station.x, at.z - station.z)).toBeLessThan(4);
    }
  });

  it('预算：怪物再多，网格实体也不超过 MESH_ENTITY_BUDGET、材质不超过 MATERIAL_BUDGET；怪物只占身体池那么多实体；每帧只更新镜头附近的怪', async () => {
    const h = install();
    await h.frame(5);
    const read = h.read();
    // 两条预算是帧率的保险：这里把数字钉住，谁想调大都得先改这一行、说清楚理由。
    expect(MESH_ENTITY_BUDGET).toBe(900);
    expect(MATERIAL_BUDGET).toBe(60);
    // 怪物数量读这一局的模拟状态（不写死）：五档普通怪 + 首领一共一千五百多只，比整个实体预算多得多，但不超过规则层声明的总数上限。
    expect(read.monsters).toBeGreaterThan(MESH_ENTITY_BUDGET);
    expect(read.monsters).toBe(MONSTER_TIERS.reduce((sum, tier) => sum + tier.count, 0));
    expect(read.monsters).toBeLessThanOrEqual(MONSTER_TOTAL_BUDGET);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 怪物占的实体 = 五档身体池 + 首领的 3 个（身体 + 光环 + 软阴影），和怪物总数无关。
    expect(MONSTER_BODY_POOL).toHaveLength(NORMAL_MONSTER_TIER_COUNT);
    const pooled = MONSTER_BODY_POOL.reduce((a, b) => a + b, 0);
    expect(read.monsterBodies.meshEntities).toBe(pooled + 3);
    // 除怪物以外的东西（地形、摆设、玩家、掉落、特效、光环）不随怪物数量涨。
    expect(read.meshEntities - read.monsterBodies.meshEntities).toBeLessThanOrEqual(520);
    // 还要给美术模型留位置：六种怪的模型池全满是 40 + 24 + 20 + 10 + 10 + 1 = 105 个实例（manifest.ts 的 maxInstances，这里直接读清单）。
    const modelReserve = MONSTER_TIER_SLOTS.reduce((sum, id) => sum + (MODEL_MANIFEST.slots[id].maxInstances ?? 64), 0);
    expect(modelReserve).toBe(105);
    expect(read.meshEntities + modelReserve).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.monsterWrites).toBeLessThan(read.monsters / 2);
    expect(read.monsterBodies.shown).toBeLessThanOrEqual(pooled + 1);
    expect(read.monsterBodies.overflow).toBe(0);
    console.log(`[预算] 开局：怪物 ${read.monsters} 只；带网格的实体 ${read.meshEntities} / ${MESH_ENTITY_BUDGET}（其中怪物身体池 ${read.monsterBodies.meshEntities}；再留 ${modelReserve} 个给美术模型后还剩 ${MESH_ENTITY_BUDGET - read.meshEntities - modelReserve}），材质 ${read.materials} / ${MATERIAL_BUDGET}；这一帧画了 ${read.monsterBodies.shown} 只怪`);
  });

  it('预算：把主角放到全图怪最密的地方，镜头拉到最远，实体数量不变，画面里的怪都画得出来（池子没满）', async () => {
    const h = install();
    await h.frame(5);
    const base = h.read();
    // 滚轮拉到最远，量出这时“画面里”的半径。
    h.mouse.wheelDelta = 50;
    await h.frame(60);
    const range = h.read().viewRange;
    expect(range).toBeGreaterThan(base.viewRange);
    // 找最密的地方：以每只怪为镜头焦点，数画面范围里有几只（镜头拉高以后按 inGroundView 筛：圆里、但在画面上下边缘以外的不算）。
    const state = h.driver.state;
    const within = (x: number, z: number) => state.monsters.filter((m) => m.alive && inGroundView(m.x - x, m.z - z, range)).length;
    let best = state.monsters[0]!, bestCount = 0;
    for (const m of state.monsters) {
      const n = within(m.x, m.z);
      if (n > bestCount) {
        bestCount = n;
        best = m;
      }
    }
    expect(bestCount).toBeGreaterThan(10);
    const self = state.fighters[0]!;
    self.x = best.x;
    self.z = best.z;
    await h.frame(2);
    const read = h.read();
    const pooled = MONSTER_BODY_POOL.reduce((a, b) => a + b, 0);
    expect(read.meshEntities).toBe(base.meshEntities);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.materials).toBe(base.materials);
    expect(read.monsterBodies.meshEntities).toBe(pooled + 3);
    expect(read.monsterBodies.overflow).toBe(0);
    // 画出来的只数和画面里的怪大致对得上（怪被惊动后会动，差几只是正常的）。
    expect(read.monsterBodies.shown).toBeGreaterThanOrEqual(bestCount - 6);
    expect(read.monsterBodies.shown).toBeLessThanOrEqual(pooled + 1);
    // 池子留了余量：最密处的静态数量不到五档池子合计的一半。
    expect(bestCount).toBeLessThan(pooled / 2);
    console.log(`[预算] 最密处（可见半径 ${range.toFixed(1)} 米内 ${bestCount} 只怪）：带网格的实体 ${read.meshEntities} / ${MESH_ENTITY_BUDGET}，画了 ${read.monsterBodies.shown} 只，池子满了没画的 ${read.monsterBodies.overflow} 只`);
  });

  it('池子实测：12 个种子、以每只怪为镜头焦点，量 16:9 和 32:9 最远镜头里每档最多同时有几只；每档的池子 ≥ 16:9 峰值的 1.25 倍、不小于 32:9 的峰值（整档都画得下的除外）', async () => {
    // 可见半径从真的根插件里读（滚轮拉到最远），两种画面比例各装一次。
    const ranges: number[] = [];
    for (const canvas of [{ width: 1600, height: 900 }, { width: 3200, height: 900 }]) {
      const h = install({ canvas });
      h.mouse.wheelDelta = 50;
      await h.frame(60);
      ranges.push(h.read().viewRange);
      expect(h.read().viewRange).toBeCloseTo(visibleGroundRadius(MAX_DISTANCE, canvas.width / canvas.height), 6);
      h.dispose();
    }
    expect(ranges[1]!).toBeGreaterThan(ranges[0]! * 1.4);
    const peaks = ranges.map((range) => {
      const peak = MONSTER_BODY_POOL.map(() => 0);
      let all = 0;
      const cell = 8, span = Math.ceil(range / cell);
      for (let seed = 1; seed <= 12; seed += 1) {
        const state = createMatch({ seed });
        // 按 8 米的格子分桶，省得一千五百只两两比。
        const grid = new Map<number, typeof state.monsters>();
        const key = (cx: number, cz: number) => cx * 4096 + cz;
        for (const m of state.monsters) {
          const k = key(Math.floor(m.x / cell), Math.floor(m.z / cell));
          const bucket = grid.get(k);
          if (bucket === undefined) grid.set(k, [m]);
          else bucket.push(m);
        }
        for (const focus of state.monsters) {
          const counts = MONSTER_BODY_POOL.map(() => 0);
          const cx = Math.floor(focus.x / cell), cz = Math.floor(focus.z / cell);
          for (let i = -span; i <= span; i += 1) {
            for (let j = -span; j <= span; j += 1) {
              for (const m of grid.get(key(cx + i, cz + j)) ?? []) {
                if (m.tier < BOSS_TIER && inGroundView(m.x - focus.x, m.z - focus.z, range)) counts[m.tier - 1]! += 1;
              }
            }
          }
          let sum = 0;
          counts.forEach((n, k) => {
            sum += n;
            if (n > peak[k]!) peak[k] = n;
          });
          if (sum > all) all = sum;
        }
      }
      return { peak, all };
    });
    const [normal, wide] = peaks as [typeof peaks[number], typeof peaks[number]];
    MONSTER_BODY_POOL.forEach((size, k) => {
      const whole = MONSTER_TIERS[k]!.count;
      // 池子不小于这一档的总数 = 永远画得下，不用再比倍数。
      if (size >= whole) return;
      // 镜头拉高（最远 26 → 48 米）以后重新定的余量，原来是 32:9 的 1.25 倍、16:9 的 1.8 倍。为什么可以放宽：
      //  1. 现在能同时看到的已经接近整片区域，尸体和被引过来的怪占的比例比小画面时低得多；
      //  2. 这里量的是“开局、一只都没被打死”的静态峰值，打起来以后怪只会变少：12 局全 AI 对局以每个活人为焦点，
      //     16:9 拉到最远每档最多 27 / 32 / 27 / 14 / 12，32:9 最多 46 / 47 / 42 / 23 / 13，都比池子小；
      //  3. 下面“打完一整局”那条仍然要求 32:9 拉到最远时一只都没漏画。
      expect(size).toBeGreaterThanOrEqual(normal.peak[k]! * 1.25);
      expect(size).toBeGreaterThanOrEqual(wide.peak[k]!);
    });
    // 烬冠禁卫一共就这么多只，池子给满了。
    expect(MONSTER_BODY_POOL[4]).toBe(MONSTER_TIERS[4]!.count);
    // 这些数字写在 monster-view.ts 的注释里：密度、环带或镜头距离一改，这里会先红，提醒重新定池子。
    // （镜头最远 26 米时是 30 / 27 / 21 / 13 / 10 和 41 / 43 / 35 / 19 / 23；拉高到 48 米、加上“横带子”筛选以后是 39 / 38 / 34 / 18 / 17 和 58 / 54 / 47 / 26 / 18；
    // 2026-12-23 换上世界地形、怪窝摆得更匀以后是下面这两组：只有 32:9 的龙裔从 26 变 28，其余都不比以前多；池子的大小没有动。）
    expect(normal.peak).toEqual([34, 32, 27, 17, 16]);
    expect(wide.peak).toEqual([48, 50, 47, 28, 17]);
    console.log(`[池子实测] 16:9（可见半径 ${ranges[0]!.toFixed(1)} 米）每档峰值 ${normal.peak.join(' / ')}，五档合计最多 ${normal.all}；32:9（${ranges[1]!.toFixed(1)} 米）${wide.peak.join(' / ')}，合计最多 ${wide.all}；池子 ${MONSTER_BODY_POOL.join(' / ')}`);
  });

  it('首领换代走通：自己打死第 1 代 → 全场播报 + 状态里首领是死的、带倒计时 → 出场前有预兆 → 下一次缩圈缩完第 2 代出场（播报、特效、更大的身体、标签带代数），实体和材质一个不多', async () => {
    const h = install();
    await h.frame(5);
    const base = h.read();
    expect(base.boss).toMatchObject({ alive: true, generation: 1, omens: 0, spawns: 0 });
    expect(hudStates(h).at(-1)!.boss).toMatchObject({ alive: true, generation: 1, hpFraction: 1, secondsToReturn: -1 });
    const state = h.driver.state;
    const boss = state.monsters.at(-1)!;
    expect(boss.tier).toBe(BOSS_TIER);
    const self = state.fighters[0]!;
    // 把主角放到首领身边，首领只剩一滴血：自动普攻一刀打死（规则层自己结算，这里不改规则）。
    boss.hp = 1;
    self.x = boss.x + 3;
    self.z = boss.z;
    await h.frame(2);
    expect(h.read().boss.drawn).toBe(true);
    for (let i = 0; i < 40 && h.read().boss.alive; i += 1) await h.frame(5);
    expect(h.read().boss.alive).toBe(false);
    await h.frame(2);
    const events = hudEvents(h);
    const kills = events.filter((e) => e.kind === 'boss-kill');
    expect(kills.length).toBe(1);
    const kill = kills[0]!;
    if (kill.kind !== 'boss-kill') throw new Error('unreachable');
    expect(kill).toMatchObject({ generation: 1, killer: self.name, selfInvolved: true });
    expect(kill.secondsToReturn).toBeGreaterThan(100);
    expect(kill.secondsToReturn).toBeLessThanOrEqual(150);
    // 自己杀的：连杀计数用的 monster-kill 也照发。
    expect(events.some((e) => e.kind === 'monster-kill' && e.tier === BOSS_TIER)).toBe(true);
    // 状态立刻补发了一包：首领是死的，带倒计时。
    const dead = hudStates(h).at(-1)!.boss;
    expect(dead).toMatchObject({ alive: false, generation: 1, hpFraction: 0 });
    expect(dead.secondsToReturn).toBeGreaterThan(100);
    // 爆开播完：身体藏好，不留在王座上；这段时间没有预兆也没有出场特效。
    await h.frame(30);
    expect(h.read().boss).toMatchObject({ alive: false, drawn: false, omens: 0, spawns: 0 });
    expect(hudStates(h).at(-1)!.labels.some((l) => l.kind === 'monster' && l.power === BOSS_TIER)).toBe(false);
    // 快进到第一次缩圈缩完（第 150 秒）。
    h.send({ type: 'br-command', kind: 'timescale', value: 16 });
    for (let i = 0; i < 700 && !h.read().boss.alive; i += 10) await h.frame(10);
    h.send({ type: 'br-command', kind: 'timescale', value: 1 });
    await h.frame(2);
    const after = h.read();
    expect(after.phase).toBe('running');
    expect(after.boss).toMatchObject({ alive: true, generation: 2, spawns: 1 });
    // 预兆：最后几秒每秒一圈（16 倍速下一个固定步跨 0.27 秒，所以 5 圈都赶得上）。
    expect(after.boss.omens).toBeGreaterThanOrEqual(3);
    expect(after.boss.omens).toBeLessThanOrEqual(5);
    expect(after.tick / 60).toBeGreaterThanOrEqual(150);
    // 出场在第 150 秒整；这里每 10 帧（16 倍速下约 2.7 秒）才看一眼，所以读到的时间会晚一点。
    expect(after.tick / 60).toBeLessThan(154);
    const spawns = hudEvents(h).filter((e) => e.kind === 'boss-spawn');
    expect(spawns.length).toBe(1);
    expect(spawns[0]).toMatchObject({ generation: 2, maxHp: boss.maxHp, atk: boss.atk });
    expect(boss.maxHp).toBeGreaterThan(MONSTER_TIERS[BOSS_TIER - 1]!.maxHp);
    expect(hudStates(h).at(-1)!.boss).toMatchObject({ alive: true, generation: 2, secondsToReturn: -1 });
    // 把镜头跟着的人放到新首领旁边：它画出来了，标签带“第 2 代”。
    const watcher = state.fighters[after.cameraTarget]!;
    watcher.x = boss.x + 5;
    watcher.z = boss.z - 5;
    await h.frame(8);
    expect(h.read().boss.drawn).toBe(true);
    const label = hudStates(h).at(-1)!.labels.find((l) => l.kind === 'monster' && l.power === BOSS_TIER);
    expect(label).toMatchObject({ generation: 2 });
    // 换代不多占实体和材质（同一套身体换网格，特效借现成的池子）。
    expect(h.read().meshEntities).toBe(base.meshEntities);
    expect(h.read().materials).toBe(base.materials);
    expect(h.read().monsterBodies.meshEntities).toBe(base.monsterBodies.meshEntities);
    // 拆除时由 harness 核对：换代多建的网格全部释放。
  }, 60_000);

  it('32:9 超宽屏 + 镜头拉到最远，AI 接管打完一整局：记录每档同一帧最多想画几只、有没有因为池子满了没画上的', async () => {
    const h = install({ canvas: { width: 3200, height: 900 } });
    h.send({ type: 'br-command', kind: 'autopilot', value: 1 });
    h.send({ type: 'br-command', kind: 'timescale', value: 16 });
    h.mouse.wheelDelta = 50;
    await h.frame(2);
    for (let i = 0; i < 3600 && h.read().phase !== 'finished'; i += 120) {
      h.mouse.wheelDelta = 50;
      await h.frame(120);
    }
    const read = h.read();
    expect(read.phase).toBe('finished');
    expect(read.viewRange).toBeGreaterThan(60);
    expect(read.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(read.materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
    const peak = read.monsterBodies.peakWanted;
    expect(peak).toHaveLength(BOSS_TIER);
    console.log(`[池子实测] 32:9 整局（跟着 AI 代打的 0 号玩家，他死后跟着镜头选的人）：每档同一帧最多想画 ${peak.slice(0, 5).join(' / ')} 只（池子 ${MONSTER_BODY_POOL.join(' / ')}），累计没画上 ${read.monsterBodies.totalOverflow} 怪·帧；首领最高第 ${read.boss.generation} 代，出场特效 ${read.boss.spawns} 次，预兆 ${read.boss.omens} 圈`);
    // 这一局里每档都没有超过池子：一只都没漏画。
    MONSTER_BODY_POOL.forEach((size, k) => expect(peak[k]!).toBeLessThanOrEqual(size));
    expect(read.monsterBodies.totalOverflow).toBe(0);
  }, 120_000);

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

  it('镜头：固定角度不随鼠标转，不锁指针；滚轮只在限定的范围里缩放；HUD 的 cameraYaw 恒为 0', async () => {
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
    // 真的根插件也会把镜头视野的四个角送给小地图（royale.pack.ts 不用改，见 hud-bridge.ts 的 labelViews）。
    expect(hudStates(h).at(-1)!.minimap.view).toHaveLength(8);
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
    // 重开后预算不变（旧的摆设已经拆掉，怪物的身体池整个复用）。
    expect(after.meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(after.monsters).toBe(before.monsters);
    expect(after.meshEntities).toBe(before.meshEntities);
    expect(after.monsterBodies.meshEntities).toBe(before.monsterBodies.meshEntities);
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
    expect(h.read().meshEntities).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(h.read().materials).toBeLessThanOrEqual(MATERIAL_BUDGET);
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
    // 这条要算完一整局，平时 4 秒多，离 vitest 默认的 5 秒太近；机器忙的时候会更慢，所以单独给足时间。
  }, 120_000);
});

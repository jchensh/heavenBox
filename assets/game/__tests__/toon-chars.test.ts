/**
 * 角色 / 怪物占位模型的测试（第 5 轮：写实比例、没有描边）：模型的约束（部件名字不变、比例、三角形上限）和动作用的小数学。
 * 画面好不好看要靠截图，这里只守“不会悄悄坏掉”的东西。
 */
import { describe, expect, it } from 'vitest';
import { MONSTER_TIERS } from '../../sim/config.ts';
import { buildHumanoid, buildMonsterModels } from '../actor-models.ts';
import { shape } from '../actor-parts.ts';
import { deathScale } from '../actor-view.ts';
import { blobShadowKit, groundTilt } from '../blob-shadow.ts';
import { HERO_LABEL_HEIGHT } from '../hero-model.ts';
import type { MeshKit } from '../mesh-kit.ts';
import { BOSS_TRIANGLE_CAP } from '../monster-boss.ts';
import { GOLEM_TRIANGLE_CAP } from '../monster-golem.ts';
import { buildMergedMonsterModels } from '../monster-models.ts';
import { SLIME_TRIANGLE_CAP } from '../monster-slime.ts';
import { WOLF_TRIANGLE_CAP } from '../monster-wolf.ts';
import { stunStarsKit, lootingMarkKit } from '../status-view.ts';
import { flatStar } from '../star-shape.ts';
import {
  ARM_REST, flinchStretch, GEAR_BUMP_SECONDS, gearBump, popIn, squash, strikeAngle, strikeLean, strikeStretch, STRIKE_IMPACT, STRIKE_SECONDS,
} from '../toon-motion.ts';

function bounds(kit: MeshKit) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < kit.positions.length; i += 3) {
    for (let a = 0; a < 3; a += 1) {
      min[a] = Math.min(min[a]!, kit.positions[i + a]!);
      max[a] = Math.max(max[a]!, kit.positions[i + a]!);
    }
  }
  return { min, max };
}

const finite = (kit: MeshKit) => [...kit.positions, ...kit.normals, ...kit.colors].every((v) => Number.isFinite(v));

describe('玩家模型', () => {
  const model = buildHumanoid();
  const byName = new Map(model.parts.map((p) => [p.name, p]));

  it('14 个部件，名字、父子关系、槽位和出现门槛都没变', () => {
    expect(model.parts.map((p) => p.name)).toEqual([
      'torso', 'head', 'helmet', 'crest', 'pauldrons', 'nimbus', 'cape', 'armL', 'armR', 'weapon', 'legL', 'legR', 'bootL', 'bootR',
    ]);
    const parent = (name: string) => byName.get(name)!.parent;
    expect([parent('torso'), parent('legL'), parent('legR')]).toEqual(['', '', '']);
    expect([parent('head'), parent('helmet'), parent('crest'), parent('weapon'), parent('bootL')]).toEqual(['torso', 'head', 'helmet', 'armR', 'legL']);
    expect([byName.get('weapon')!.slot, byName.get('helmet')!.slot, byName.get('torso')!.slot, byName.get('bootR')!.slot]).toEqual([0, 1, 2, 3]);
    expect([byName.get('pauldrons')!.showFrom, byName.get('crest')!.showFrom, byName.get('nimbus')!.showFrom]).toEqual([2, 4, 6]);
    expect(byName.get('cape')!.material).toBe('identity');
    expect(model.height).toBe(HERO_LABEL_HEIGHT);
  });

  it('约 6.8 头身：脚踩在地上，头顶约 1.82 米，头（含脖子）不到全身的两成，肩比头宽', () => {
    const torso = byName.get('torso')!, head = byName.get('head')!, leg = byName.get('legL')!, boot = byName.get('bootL')!;
    const sole = leg.pivot[1] + boot.pivot[1] + bounds(boot.kit).min[1]!;
    expect(sole).toBeGreaterThan(-0.06);
    expect(sole).toBeLessThan(0.06);
    const headBox = bounds(head.kit);
    const top = torso.pivot[1] + head.pivot[1] + headBox.max[1]!;
    expect(top).toBeGreaterThan(1.75);
    expect(top).toBeLessThan(1.95);
    expect(top).toBeLessThan(model.height);
    const headHeight = headBox.max[1]! - headBox.min[1]!;
    expect(headHeight / top).toBeGreaterThan(0.12);
    expect(headHeight / top).toBeLessThan(0.2);
    expect((headBox.max[0]! - headBox.min[0]!) * 2).toBeLessThan(bounds(torso.kit).max[0]! - bounds(torso.kit).min[0]!);
  });

  it('单手长剑（全长约 1.15 米、护手宽约 0.27 米）、平着拿；所有部件的数都是有限的，能生成网格', () => {
    const blade = bounds(byName.get('weapon')!.kit);
    expect(blade.max[2]! - blade.min[2]!).toBeGreaterThan(1.05);
    expect(blade.max[2]! - blade.min[2]!).toBeLessThan(1.3);
    expect(blade.max[0]! - blade.min[0]!).toBeGreaterThan(0.2);
    expect(blade.max[1]! - blade.min[1]!).toBeLessThan(0.12);
    for (const p of model.parts) {
      expect(finite(p.kit)).toBe(true);
      expect(p.kit.triangleCount).toBeGreaterThan(0);
      expect(() => p.kit.toMeshAsset()).not.toThrow();
    }
    // 8 个玩家的三角形总数有个上限（第 3 轮的方块人每人约 600 个）。
    const triangles = model.parts.reduce((sum, p) => sum + p.kit.triangleCount, 0);
    expect(triangles).toBeLessThan(4800);
  });
});

describe('四档怪物模型', () => {
  const models = buildMonsterModels();
  const merged = buildMergedMonsterModels();

  it('每档都在三角形上限以内，一档比一档高', () => {
    const caps = [SLIME_TRIANGLE_CAP, WOLF_TRIANGLE_CAP, GOLEM_TRIANGLE_CAP, BOSS_TRIANGLE_CAP];
    expect(caps).toEqual([640, 1800, 2800, 9000]);
    merged.forEach((model, i) => {
      expect(model.body.triangleCount).toBeLessThanOrEqual(caps[i]!);
      expect(finite(model.body)).toBe(true);
      expect(() => model.body.toMeshAsset()).not.toThrow();
    });
    const tops = merged.map((m) => bounds(m.body).max[1]!);
    for (let i = 1; i < tops.length; i += 1) expect(tops[i]!).toBeGreaterThan(tops[i - 1]!);
    // 头顶标签在身体上方，但不离得太远。
    merged.forEach((model, i) => {
      expect(model.height).toBeGreaterThan(tops[i]! - 0.05);
      expect(model.height).toBeLessThan(tops[i]! + 0.8);
    });
  });

  it('占位怪物的轮廓和碰撞半径的关系：至少盖住碰撞圆的大半；宽度不超过 1.6 倍；连尾巴 / 钉棒 / 翼算上，最长也不超过 2.4 倍；脚底在地面上', () => {
    merged.forEach((model, i) => {
      const radius = MONSTER_TIERS[i]!.radius;
      const box = bounds(model.body);
      expect(Math.abs(box.min[1]!)).toBeLessThan(0.12);
      // 写实的体型不是圆的（狼又窄又长，龙拖着尾巴）：长的那个方向至少盖住碰撞圆的大半，窄的方向（x）不超出太多。
      // 注意：整只怪是一个网格，这里量的是连尾巴、钉棒、翼在内的整个轮廓，所以它比碰撞圆长是预期之内的——
      // 实测荒牙狼约 2.1 倍、兽人（含身前的钉棒）约 2.2 倍、古龙（含尾）约 2.3 倍。这条只保证“不会再长下去”，
      // 不保证“看着和判定一样大”（真要一样大得把躯干单独量，等美术模型到了按 asset-list 的占地要求验收）。
      const half = Math.max(box.max[0]!, -box.min[0]!);
      const reach = Math.max(half, box.max[2]!, -box.min[2]!);
      expect(reach).toBeGreaterThan(radius * 0.85);
      expect(half).toBeLessThan(radius * 1.6);
      expect(reach).toBeLessThan(radius * 2.4);
    });
  });

  it('每档 1 个受光部件（= 1 个网格实体），都用哑光的 actor 材质；只有首领多一个发光部件（龙的火光）', () => {
    expect(models.map((m) => m.parts.filter((p) => p.material !== 'glow').length)).toEqual([1, 1, 1, 1]);
    expect(merged.map((m) => m.material)).toEqual(['actor', 'actor', 'actor', 'actor']);
    expect(merged.map((m) => m.glow !== undefined)).toEqual([false, false, false, true]);
    expect(models.map((m) => m.rig)).toEqual(['slime', 'quadruped', 'brute', 'brute']);
  });
});

describe('卡通动作的小数学', () => {
  it('挤压拉伸保持体积', () => {
    for (const s of [0.75, 0.92, 1, 1.12, 1.25]) {
      const [x, y, z] = squash(s);
      expect(y).toBeCloseTo(s, 9);
      expect(x * y * z).toBeCloseTo(1, 9);
    }
  });

  it('弹出来：从 0 冲到 1.15 再回到 1', () => {
    expect(popIn(0)).toBe(0);
    expect(popIn(1)).toBe(1);
    expect(popIn(0.6)).toBeCloseTo(1.15, 6);
    let peak = 0;
    for (let t = 0; t <= 1; t += 0.01) peak = Math.max(peak, popIn(t));
    expect(peak).toBeLessThanOrEqual(1.15 + 1e-9);
  });

  it('受击：压到 0.85 → 拉到 1.15 → 回到 1，首尾都是 1', () => {
    expect(flinchStretch(0)).toBe(1);
    expect(flinchStretch(1)).toBe(1);
    expect(flinchStretch(0.25)).toBeCloseTo(0.85, 6);
    expect(flinchStretch(0.6)).toBeCloseTo(1.15, 6);
  });

  it('挥砍：出手那一刻手举过头，先往后拉（预备），0.2 秒劈到底，甩过头后回到垂手的位置；整条曲线是连续的', () => {
    expect(strikeAngle(0)).toBeCloseTo(-2.6, 9);
    expect(strikeAngle(0.05)).toBeLessThan(-2.6);
    expect(strikeAngle(STRIKE_IMPACT)).toBeCloseTo(-0.25, 6);
    expect(strikeAngle(STRIKE_SECONDS)).toBeCloseTo(ARM_REST, 9);
    let overshoot = -9;
    for (let age = 0; age < STRIKE_SECONDS; age += 0.002) {
      expect(Math.abs(strikeAngle(age + 0.002) - strikeAngle(age))).toBeLessThan(0.12);
      overshoot = Math.max(overshoot, strikeAngle(age));
    }
    expect(overshoot).toBeGreaterThan(ARM_REST + 0.05);
    // 身体：预备时压低后仰，劈下时拉长前压，动作结束回正。
    expect(strikeStretch(0)).toBeCloseTo(0.92, 9);
    expect(strikeStretch(STRIKE_IMPACT)).toBeCloseTo(1.12, 6);
    expect(strikeStretch(STRIKE_SECONDS)).toBe(1);
    expect(strikeLean(0)).toBeLessThan(0);
    expect(strikeLean(STRIKE_IMPACT)).toBeGreaterThan(0.25);
    expect(strikeLean(STRIKE_SECONDS)).toBe(0);
  });

  it('换装鼓一下：开头和结尾都正好是 1（部件的大小不会漂）', () => {
    expect(gearBump(0)).toBe(1);
    expect(gearBump(GEAR_BUMP_SECONDS)).toBe(1);
    expect(gearBump(GEAR_BUMP_SECONDS / 2)).toBeGreaterThan(1.25);
  });

  it('死亡：先很轻地一顿，再缩到几乎没有', () => {
    expect(deathScale(-1)).toBe(1);
    expect(deathScale(0.07)).toBeGreaterThan(1.02);
    expect(deathScale(0.07)).toBeLessThan(1.05);
    expect(deathScale(0.3)).toBeCloseTo(1, 6);
    expect(deathScale(0.7)).toBeLessThan(0.1);
  });
});

describe('小零件', () => {
  it('shape：压扁和倾斜之后法线仍然是单位长度', () => {
    const kit = shape((b) => b.ball(0, 0, 0, 1, 1, 1, [1, 1, 1], [1, 1, 1], 8, 5), { sy: 0.3, rx: 0.4, rz: -0.7 });
    for (let i = 0; i < kit.normals.length; i += 3) {
      expect(Math.hypot(kit.normals[i]!, kit.normals[i + 1]!, kit.normals[i + 2]!)).toBeCloseTo(1, 6);
    }
    const flat = shape((b) => b.ball(0, 0, 0, 1, 1, 1, [1, 1, 1], [1, 1, 1], 8, 5), { sy: 0.3 });
    expect(bounds(flat).max[1]).toBeCloseTo(0.3, 6);
    expect(bounds(flat).max[0]).toBeCloseTo(1, 1);
  });

  it('软阴影圆片：半径 1 米，中心不透明、边缘全透明；平地上不倾斜，坡上贴着坡', () => {
    const kit = blobShadowKit();
    const box = bounds(kit);
    expect(box.max[0]).toBeCloseTo(1, 6);
    expect(box.max[1]).toBe(0);
    expect(kit.colors[3]).toBe(1);
    expect(kit.colors[kit.colors.length - 1]).toBe(0);
    expect(() => kit.toMeshAsset()).not.toThrow();
    const flat = { sample: () => 3, heights: new Float32Array(0) };
    groundTilt(flat, 5, 5).forEach((v, i) => expect(v).toBeCloseTo(i === 3 ? 1 : 0, 9));
    // 往 +X 越来越高的坡（45°）：圆片的“上”要转到 (-1, 1, 0) 方向。
    const slope = { sample: (x: number) => x, heights: new Float32Array(0) };
    const [qx, qy, qz, qw] = groundTilt(slope, 0, 0);
    expect(Math.hypot(qx, qy, qz, qw)).toBeCloseTo(1, 9);
    const upX = 2 * (qx * qy - qw * qz), upY = 1 - 2 * (qx * qx + qz * qz);
    expect(upX).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(upY).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('胖星星和状态标记都能生成网格；眩晕星是 3 颗、绕在半径 0.5 的圈上', () => {
    const kit = stunStarsKit();
    expect(finite(kit)).toBe(true);
    expect(() => kit.toMeshAsset()).not.toThrow();
    expect(bounds(kit).max[0]!).toBeLessThan(0.8);
    expect(() => lootingMarkKit().toMeshAsset()).not.toThrow();
    const star = stunStarsKit();
    const before = star.triangleCount;
    flatStar(star, 0, 0, 0, { points: 5, outer: 1, inner: 0.5, core: [1, 1, 1], rim: [1, 1, 1] });
    expect(star.triangleCount - before).toBe(10);
  });
});

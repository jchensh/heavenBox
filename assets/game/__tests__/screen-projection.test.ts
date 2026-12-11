import { describe, expect, it } from 'vitest';
import { CAMERA_FOV, createCameraRig, stepCamera } from '../royale-camera.ts';
import { createProjector, screenToGround, type CameraPose } from '../screen-projection.ts';

const FOV = Math.PI / 2;

describe('世界坐标 → 屏幕坐标', () => {
  // 镜头在原点上方 2 米，水平看向 -Z。
  const project = createProjector({ eye: [0, 2, 0], look: [0, 2, -10], fovY: FOV, aspect: 2 });

  it('正前方的点落在画面中心，距离正确', () => {
    const p = project(0, 2, -10);
    expect(p.sx).toBeCloseTo(0.5);
    expect(p.sy).toBeCloseTo(0.5);
    expect(p.dist).toBeCloseTo(10);
    expect(p.onScreen).toBe(true);
  });

  it('右边的点 sx 更大，上面的点 sy 更小', () => {
    expect(project(3, 2, -10).sx).toBeGreaterThan(0.5);
    expect(project(-3, 2, -10).sx).toBeLessThan(0.5);
    expect(project(0, 5, -10).sy).toBeLessThan(0.5);
    expect(project(0, 0, -10).sy).toBeGreaterThan(0.5);
  });

  it('视角 90°：上边缘在“高 = 深度”处，左右边缘在“宽 = 深度 × 宽高比”处', () => {
    expect(project(0, 12, -10).sy).toBeCloseTo(0);
    expect(project(20, 2, -10).sx).toBeCloseTo(1);
    expect(project(-20, 2, -10).sx).toBeCloseTo(0);
  });

  it('镜头后面的点不算在画面里', () => {
    const p = project(0, 2, 5);
    expect(p.front).toBe(false);
    expect(p.onScreen).toBe(false);
  });

  it('画面外的点 onScreen 为 false', () => {
    expect(project(40, 2, -10).onScreen).toBe(false);
  });

  it('镜头俯视时，注视点仍在画面中心', () => {
    const tilted = createProjector({ eye: [5, 12, 9], look: [1, 0, -3], fovY: FOV, aspect: 16 / 9 });
    const p = tilted(1, 0, -3);
    expect(p.sx).toBeCloseTo(0.5);
    expect(p.sy).toBeCloseTo(0.5);
    // 注视点上方的东西在画面里偏上。
    expect(tilted(1, 2, -3).sy).toBeLessThan(0.5);
  });
});

describe('屏幕 → 地面（朝指针走用）', () => {
  /** 真实的固定俯视镜头，跟着 (tx, tz) 处的角色。 */
  const poseAt = (tx: number, ty: number, tz: number): CameraPose => {
    const rig = createCameraRig();
    stepCamera(rig, tx, ty, tz, 1 / 60, 0);
    return { eye: [rig.eye[0], rig.eye[1], rig.eye[2]], look: [rig.look[0], rig.look[1], rig.look[2]], fovY: CAMERA_FOV, aspect: 16 / 9 };
  };

  it('和投影互为逆运算：地上的点投到屏幕，再打回地面，回到原处', () => {
    const pose = poseAt(40, 3, -120);
    const project = createProjector(pose);
    for (const [x, z] of [[40, -120], [47, -115], [31, -124], [40, -113]] as const) {
      const p = project(x, 3, z);
      expect(p.onScreen).toBe(true);
      const hit = screenToGround(pose, p.sx, p.sy, 3)!;
      expect(hit.x).toBeCloseTo(x, 6);
      expect(hit.z).toBeCloseTo(z, 6);
    }
  });

  it('画面中心打到注视点正下方附近；指针往右 = 世界 -X，指针往上 = 世界 +Z', () => {
    const pose = poseAt(0, 0, 0);
    const centre = screenToGround(pose, 0.5, 0.5, 0)!;
    expect(centre.x).toBeCloseTo(0, 6);
    expect(Math.abs(centre.z)).toBeLessThan(1.5);
    const right = screenToGround(pose, 0.8, 0.5, 0)!;
    expect(right.x).toBeLessThan(centre.x - 3);
    expect(right.z).toBeCloseTo(centre.z, 6);
    const up = screenToGround(pose, 0.5, 0.2, 0)!;
    expect(up.z).toBeGreaterThan(centre.z + 3);
    expect(up.x).toBeCloseTo(0, 6);
  });

  it('视线不朝下（打不到地面）时返回 null', () => {
    const level: CameraPose = { eye: [0, 2, 0], look: [0, 2, -10], fovY: FOV, aspect: 2 };
    expect(screenToGround(level, 0.5, 0.2, 0)).toBeNull();
    expect(screenToGround(level, 0.5, 0.9, 0)).not.toBeNull();
  });
});

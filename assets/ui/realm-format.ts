/**
 * 阶位和余烬怎么显示（纯逻辑）。
 * 3 个大阶 × 3 个小阶段 = 9 层，名字、颜色、加成都查 config.REALMS；进度（这一层攒了多少 / 要多少）是引擎算好发来的。
 */
import { EXP_NAME, REALM_MAJOR_COLORS, REALM_MAJOR_NAMES, REALM_MAX_LEVEL, REALM_STAGE_NAMES, REALMS } from '../sim/config.ts';
import { clamp01 } from './hud-format.ts';

export interface RealmInfo {
  level: number;
  /** “骑士·中阶”。 */
  name: string;
  /** 大阶 0～2 和它的名字（扈从 / 骑士 / 领主）。 */
  major: number;
  majorName: string;
  stageName: string;
  /** 大阶的代表色。 */
  color: string;
  /** 已是最高层。 */
  max: boolean;
}

/** 层数 → 显示信息；坏数据按最近的合法层算。 */
export function realmInfo(level: number): RealmInfo {
  const l = Math.min(REALM_MAX_LEVEL, Math.max(0, Math.round(Number.isFinite(level) ? level : 0)));
  const cfg = REALMS[l] ?? REALMS[0]!;
  return {
    level: l,
    name: cfg.name,
    major: cfg.major,
    majorName: REALM_MAJOR_NAMES[cfg.major],
    stageName: REALM_STAGE_NAMES[cfg.stage],
    color: REALM_MAJOR_COLORS[cfg.major],
    max: l >= REALM_MAX_LEVEL,
  };
}

/** 余烬条下面的小字：“余烬 30/100”；最高层（span = 0）写“余烬已满”。 */
export function realmExpText(into: number, span: number): string {
  if (!(span > 0)) return `${EXP_NAME}已满`;
  return `${EXP_NAME} ${Math.max(0, Math.round(into))}/${Math.round(span)}`;
}

/** 余烬条的长度 0～1：优先用引擎给的 progress，没有就用 into / span；最高层恒为 1。 */
export function realmBarFraction(self: { realmProgress?: number; realmExpInto?: number; realmExpSpan?: number }): number {
  if (!((self.realmExpSpan ?? 0) > 0)) return 1;
  if (typeof self.realmProgress === 'number' && Number.isFinite(self.realmProgress)) return clamp01(self.realmProgress);
  return clamp01((self.realmExpInto ?? 0) / self.realmExpSpan!);
}

/** “余烬 +26”。 */
export function expGainText(amount: number): string {
  return `${EXP_NAME} +${Math.max(0, Math.round(amount))}`;
}

/** 升阶位的标题：跨大阶是“晋封！领主”，小阶段是“阶位晋升 骑士·中阶”。 */
export function realmUpTitle(level: number, major: boolean): string {
  const info = realmInfo(level);
  return major ? `晋封！${info.majorName}` : `阶位晋升 ${info.name}`;
}

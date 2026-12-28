/**
 * 血槽两端的两个技能格（0 = 空格，1 = Q）：图标、名字、冷却的暗幕和秒数，转好时闪一下。
 * 没有职业（self.cls 不带）时就是原来的迅捷突进 / 钢刃回旋；有职业时换成本职业的，并且多几样：
 *  - 空格能存几次时：右下角写还存着几次，环外圈走下一次的进度；
 *  - Q：环外圈是战意，上面一行小字写大招还差多少（没解锁写“骑士解锁”）；攒满了整颗变金、换成大招的图标和名字（这时不看 Q 的冷却）；
 *  - 正在前摇：不画冷却，格子从下往上烧满 = 放出来。
 */
import { CLASSES, SKILLS } from '../sim/config.ts';
import type { HudState } from '../shared/royale-protocol.ts';
import { dashIconClass, skillIconClass, skillNames, ultUnlockText } from './class-format.ts';
import { replayAnimation, setStyle, setText } from './dom-util.ts';
import { clamp01, cooldownFraction, cooldownText } from './hud-format.ts';

const SLOT_PIECES = ['', '-icon', '-sweep', '-cd', '-name', '-arc'] as const;
export const SKILL_PARTS = [
  ...SLOT_PIECES.map((p) => `skill-0${p}` as const), 'skill-0-stock',
  ...SLOT_PIECES.map((p) => `skill-1${p}` as const), 'skill-1-cast', 'skill-1-note',
] as const;
export type SkillPartName = (typeof SKILL_PARTS)[number];

export interface SkillsView {
  update(self: Pick<HudState['self'], 'skillCd' | 'cls'>): void;
  /** 大招刚攒满：Q 那一格闪一下。 */
  ultReady(): void;
  /** 新的一局。 */
  reset(): void;
}

const round2 = (v: number) => String(Math.round(clamp01(v) * 100) / 100);

export function createSkillsView(part: (name: SkillPartName) => HTMLElement): SkillsView {
  const slots = ([0, 1] as const).map((i) => ({
    box: part(`skill-${i}`), icon: part(`skill-${i}-icon`), sweep: part(`skill-${i}-sweep`), cd: part(`skill-${i}-cd`),
    name: part(`skill-${i}-name`), arc: part(`skill-${i}-arc`), iconClass: '', cooling: false,
  }));
  const stock = part('skill-0-stock');
  const cast = part('skill-1-cast');
  const note = part('skill-1-note');
  const flash = (box: HTMLElement) => replayAnimation(box, 'ready-a', 'ready-b');

  /** icon = 图标类名，空串 = 样式里原来那张；arc = 外圈进度，null = 不画。 */
  const fill = (i: 0 | 1, seconds: number, total: number, name: string, icon: string, arc: number | null) => {
    const s = slots[i]!;
    const cooling = seconds > 0;
    setStyle(s.sweep, 'transform', `scaleY(${round2(cooldownFraction(seconds, total))})`);
    setText(s.cd, cooldownText(seconds));
    s.box.classList.toggle('cooling', cooling);
    if (s.cooling && !cooling) flash(s.box);
    s.cooling = cooling;
    setText(s.name, name);
    if (s.iconClass !== icon) {
      if (s.iconClass !== '') s.icon.classList.remove(s.iconClass);
      if (icon !== '') s.icon.classList.add(icon);
      s.iconClass = icon;
      s.box.setAttribute('aria-label', name);
    }
    s.arc.classList.toggle('on', arc !== null);
    if (arc !== null) setStyle(s.arc, '--fx-p', round2(arc));
  };

  return {
    update(self) {
      const cls = self.cls;
      const names = skillNames(cls?.id);
      const c = cls === undefined ? null : CLASSES[cls.id];
      const casting = cls?.casting ?? null;
      const ult = cls !== undefined && (casting === null ? cls.ultReady : casting.ult);

      const stocked = cls !== undefined && cls.dashMax > 1;
      const dashTotal = c?.dash.cooldownSeconds ?? SKILLS[0]!.cooldownSeconds;
      const refill = stocked && cls.dashCharges < cls.dashMax ? 1 - cls.nextChargeSec / dashTotal : null;
      fill(0, self.skillCd[0] ?? 0, dashTotal, names.dash, c === null ? '' : dashIconClass(cls!.id), refill);
      stock.classList.toggle('on', stocked);
      stock.classList.toggle('none', stocked && cls.dashCharges <= 0);
      if (stocked) setText(stock, String(Math.max(0, Math.round(cls.dashCharges))));

      const skill = c === null ? null : ult ? c.ult : c.q;
      fill(
        1, ult || casting !== null ? 0 : (self.skillCd[1] ?? 0), c?.q.cooldownSeconds ?? SKILLS[1]!.cooldownSeconds,
        skill?.name ?? names.q, skill === null ? '' : skillIconClass(skill.id), cls === undefined ? null : cls.ultUnlocked ? cls.fury : 0,
      );
      const box = slots[1]!.box;
      box.classList.toggle('ult', ult);
      box.classList.toggle('locked', cls !== undefined && !cls.ultUnlocked);
      box.classList.toggle('casting', casting !== null);
      setStyle(cast, 'transform', casting === null ? null : `scaleY(${round2(casting.progress)})`);
      setText(note, c === null || ult ? '' : cls!.ultUnlocked ? `${c.ult.name} ${Math.floor(clamp01(cls!.fury) * 100)}%` : `${c.ult.name} · ${ultUnlockText()}`);
    },
    ultReady() {
      flash(slots[1]!.box);
    },
    reset() {
      for (const s of slots) s.cooling = false;
    },
  };
}

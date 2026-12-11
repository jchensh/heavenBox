import { describe, expect, it } from 'vitest';
import {
  circleDamageText, circleLine, comparePower, cooldownFraction, cooldownText, formatAlive, formatClock, formatCountdown,
  formatHp, hpFraction, hpLevel, killFeedText, labelAlpha, labelScale, lootToastText, monsterTierName, outsideWarningText,
  powerColor, rarityColor, rarityName, resultSubtitle, resultTitle, truncateName, WIN_TITLE,
} from '../hud-format.ts';

describe('时间格式', () => {
  it('formatClock：mm:ss，向下取整，坏数据当 0', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(59.9)).toBe('00:59');
    expect(formatClock(125)).toBe('02:05');
    expect(formatClock(900)).toBe('15:00');
    expect(formatClock(-3)).toBe('00:00');
    expect(formatClock(Number.NaN)).toBe('00:00');
  });
  it('formatCountdown：向上取整（剩 0.2 秒显示 00:01）', () => {
    expect(formatCountdown(0.2)).toBe('00:01');
    expect(formatCountdown(90)).toBe('01:30');
    expect(formatCountdown(0)).toBe('00:00');
  });
  it('存活人数', () => {
    expect(formatAlive(8, 8)).toBe('8/8');
    expect(formatAlive(1, 8)).toBe('1/8');
  });
});

describe('缩圈状态行', () => {
  const base = { totalPhases: 7 };
  it('还没开始缩：显示下一圈和倒计时', () => {
    expect(circleLine({ ...base, phase: 0, shrinking: false, secondsToNextChange: 120 })).toEqual({ text: '第 1/7 圈  02:00 后缩圈', mode: 'waiting' });
    expect(circleLine({ ...base, phase: 3, shrinking: false, secondsToNextChange: 75 }).text).toBe('第 4/7 圈  01:15 后缩圈');
  });
  it('快缩了（≤15 秒）变提醒色', () => {
    expect(circleLine({ ...base, phase: 0, shrinking: false, secondsToNextChange: 15 }).mode).toBe('soon');
    expect(circleLine({ ...base, phase: 0, shrinking: false, secondsToNextChange: 15.5 }).mode).toBe('waiting');
  });
  it('正在缩：显示“正在缩圈”和当前圈', () => {
    expect(circleLine({ ...base, phase: 2, shrinking: true, secondsToNextChange: 12.3 })).toEqual({ text: '第 2/7 圈  正在缩圈 00:13', mode: 'shrinking' });
    expect(circleLine({ ...base, phase: 7, shrinking: true, secondsToNextChange: 30 }).text).toContain('第 7/7 圈  正在缩圈');
  });
  it('全部缩完', () => {
    expect(circleLine({ ...base, phase: 7, shrinking: false, secondsToNextChange: 0 })).toEqual({ text: '决战！安全区已消失', mode: 'closed' });
  });
  it('圈外伤害文字', () => {
    expect(circleDamageText(1)).toBe('1%/秒');
    expect(circleDamageText(2.5)).toBe('2.5%/秒');
    expect(outsideWarningText(15)).toBe('你在毒圈外！每秒 -15% 生命');
  });
});

describe('战力对比颜色', () => {
  it('相差 10% 以内算差不多（白），更强红，更弱绿', () => {
    expect(comparePower(1000, 1000)).toBe('equal');
    expect(comparePower(1000, 1100)).toBe('equal');
    expect(comparePower(1000, 900)).toBe('equal');
    expect(comparePower(1000, 1101)).toBe('stronger');
    expect(comparePower(1000, 899)).toBe('weaker');
    expect(powerColor(1000, 2000)).toBe('#ff5a5a');
    expect(powerColor(1000, 500)).toBe('#5dff8a');
    expect(powerColor(1000, 1050)).toBe('#ffffff');
  });
  it('自己战力为 0 也不出错', () => {
    expect(comparePower(0, 0)).toBe('weaker');
    expect(comparePower(0, 300)).toBe('stronger');
  });
});

describe('自己的状态', () => {
  it('血量文字和比例', () => {
    expect(formatHp(1000, 1000)).toBe('1000 / 1000');
    expect(formatHp(0.4, 1000)).toBe('1 / 1000');
    expect(formatHp(0, 1000)).toBe('0 / 1000');
    expect(hpFraction(250, 1000)).toBe(0.25);
    expect(hpFraction(2000, 1000)).toBe(1);
    expect(hpFraction(10, 0)).toBe(0);
    expect(hpLevel(0.8)).toBe('high');
    expect(hpLevel(0.5)).toBe('mid');
    expect(hpLevel(0.25)).toBe('low');
  });
  it('冷却文字和遮罩比例', () => {
    expect(cooldownText(0)).toBe('');
    expect(cooldownText(0.44)).toBe('0.4');
    expect(cooldownText(5.2)).toBe('6');
    expect(cooldownFraction(3, 6)).toBe(0.5);
    expect(cooldownFraction(0, 6)).toBe(0);
    expect(cooldownFraction(9, 6)).toBe(1);
  });
  it('品质名字和颜色（颜色来自 config 的 RARITY_COLORS）', () => {
    expect(rarityName(-1)).toBe('空');
    expect(rarityName(2)).toBe('蓝');
    expect(rarityColor(-1)).toBeNull();
    expect(rarityColor(3)).toBe('#b455ff');
  });
});

describe('播报文字', () => {
  it('拾取', () => {
    expect(lootToastText('weapon', 2, true)).toBe('获得 蓝 · 武器，已装备');
    expect(lootToastText('boots', 0, false)).toBe('发现 白 · 靴子，不如身上的');
  });
  it('击杀', () => {
    expect(killFeedText({ killer: '青龙', victim: '白虎', byCircle: false, byMonster: false })).toBe('青龙 击败了 白虎');
    expect(killFeedText({ killer: '毒圈', victim: '白虎', byCircle: true, byMonster: false })).toBe('白虎 被毒圈吞没');
    expect(killFeedText({ killer: '荒原狼', victim: '白虎', byCircle: false, byMonster: true })).toBe('白虎 被怪物「荒原狼」击杀');
  });
});

describe('头顶标签', () => {
  it('怪物档位名字', () => {
    expect(monsterTierName(1)).toBe('史莱姆');
    expect(monsterTierName(4)).toBe('天宫守卫');
    expect(monsterTierName(9)).toBe('怪物');
  });
  it('名字截断', () => {
    expect(truncateName('青龙')).toBe('青龙');
    expect(truncateName('一二三四五六七八九十', 8)).toBe('一二三四五六七…');
  });
  it('固定俯视镜头能看到的范围内（离镜头 17～40 米）标签满尺寸、不透明', () => {
    for (const dist of [0, 17, 23, 28, 35, 40, 45]) {
      expect(labelScale(dist)).toBe(1);
      expect(labelAlpha(dist)).toBe(1);
    }
  });
  it('更远才越来越小越淡，有下限', () => {
    expect(labelScale(67.5)).toBe(0.8);
    expect(labelScale(500)).toBe(0.6);
    expect(labelAlpha(67.5)).toBeLessThan(1);
    expect(labelAlpha(500)).toBe(0.45);
  });
});

describe('结算文字', () => {
  it('第 1 名吃鸡，其余显示名次', () => {
    expect(resultTitle(1)).toBe(WIN_TITLE);
    expect(WIN_TITLE).toBe('大吉大利，天宫称王！');
    expect(resultTitle(2)).toBe('第 2 名');
    expect(resultTitle(8)).toBe('第 8 名');
    expect(resultTitle(3, true)).toBe(WIN_TITLE);
  });
  it('副标题：被谁击败 / 冠军是谁', () => {
    expect(resultSubtitle({ won: true, killedBy: '', winnerName: '玩家1', finished: true })).toBe('你是最后的幸存者');
    expect(resultSubtitle({ won: false, killedBy: '青龙', winnerName: '', finished: false })).toBe('你被 青龙 击败 · 比赛还在继续');
    expect(resultSubtitle({ won: false, killedBy: '毒圈', winnerName: '朱雀', finished: true })).toBe('你被毒圈吞没 · 本局冠军：朱雀');
  });
});

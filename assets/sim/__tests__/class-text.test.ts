/**
 * 职业说明里写的数，必须和真正生效的配置一样：以后调平衡改了数、忘了改字，这里会红。
 * 做法：把每句话里的数字按先后抽出来（连单位），和下面那张表逐个比。表里没认领的数字也会红，所以新写一句带数字的话要同时来这里登记。
 * 只比数字，不管措辞；改文案不用动这里。
 */
import { describe, expect, it } from 'vitest';
import { CLASS_IDS, CLASS_MECHANICS, CLASS_SYSTEM, CLASSES, type ClassConfig, type SkillShape } from '../config.ts';
import type { ClassId } from '../types.ts';

const { opening, blood, gust, riposte } = CLASS_MECHANICS;

// ───────────────────────── 从句子里抽数字 ─────────────────────────

const HAN: Readonly<Record<string, number>> = { 半: 0.5, 一半: 0.5, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
/** “一”只有在“一层 / 一半”里才是数；“一次 / 一个 / 一刀 / 一圈”里只是量词，不算。 */
const NUMBER = /(\d+(?:\.\d+)?|一?半|一(?=\s*层)|[二两三四五六七八九十]+)\s*(%|米|秒|倍|下|层|个|次)?/g;

/** “冲 7 米，1.5 秒内……” → ['7米', '1.5秒']。 */
function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER)].map(([, raw, unit]) => `${HAN[raw!] ?? raw}${unit ?? ''}`);
}

// ───────────────────────── 把配置写成同样的样子 ─────────────────────────

/** 去掉小数运算的尾巴（1.6 - 1 = 0.6000000000000001）。 */
const tidy = (value: number) => Number(value.toFixed(6));
const unit = (suffix: string) => (value: number) => `${tidy(value)}${suffix}`;
const metres = unit('米'), seconds = unit('秒'), times = unit('倍'), nth = unit('下'), layers = unit('层'), targets = unit('个'), uses = unit('次');
const percent = (fraction: number) => `${tidy(fraction * 100)}%`;
/** 倍数写成“多百分之几”：1.6 倍 → 60%。 */
const more = (factor: number) => percent(factor - 1);
/** “一半 / 减半”：没有单位。 */
const share = unit('');
const lengthOf = (shape: SkillShape) => ('length' in shape ? shape.length : Number.NaN);

// ───────────────────────── 每句话里的数各是哪一项 ─────────────────────────

/** 一个职业的所有说明。 */
const sentences = (c: ClassConfig) => ({
  tagline: c.tagline, weakness: c.weakness, fits: c.fits, tier1: c.tierText[0], tier2: c.tierText[1],
  passive: c.passive.text, dash: c.dash.text, q: c.q.text, ult: c.ult.text,
});
type Sentence = keyof ReturnType<typeof sentences>;

const { cleaver, bloodpact, gale, mist } = CLASSES;
/** 按句子里出现的先后写；没列的句子 = 一个数字都不该有。 */
const CLAIMS: Readonly<Record<ClassId, Partial<Record<Sentence, readonly string[]>>>> = {
  cleaver: {
    tagline: [nth(opening.hits)],
    tier1: [times(opening.critMultiplier[0]), times(opening.critMultiplier[1])],
    tier2: [seconds(opening.qRefundSeconds[2])],
    passive: [nth(opening.hits)],
    dash: [metres(cleaver.dash.distance), seconds(opening.stepSeconds)],
    q: [seconds(cleaver.q.woundSeconds), share(CLASS_SYSTEM.woundHealFactor)],
    ult: [share(CLASS_SYSTEM.woundHealFactor)],
  },
  bloodpact: {
    weakness: [share(CLASS_SYSTEM.woundHealFactor)],
    tier1: [percent(blood.shieldFraction[1])],
    tier2: [percent(blood.shieldFraction[2])],
    passive: [share(blood.debtHpFraction), times(blood.debtFactor)],
    dash: [metres(bloodpact.dash.distance), percent(blood.dashHealFraction), targets(blood.dashHealMax)],
    ult: [seconds(bloodpact.ult.durationSeconds)],
  },
  gale: {
    tagline: [layers(gust.layers)],
    tier1: [more(gust.gainFactor[1] / gust.gainFactor[0])],
    tier2: [layers(gust.keepLayers[2])],
    // “每跑 15 米攒一层”的“一层”是 metersPerLayer 的定义，永远是 1。
    passive: [metres(gust.metersPerLayer), layers(1), layers(gust.layers), more(gust.damageMultiplier)],
    dash: [metres(gale.dash.distance), uses(gale.dash.charges)],
    q: [metres(lengthOf(gale.q.shape)), layers(gust.skimLayers)],
    ult: [seconds(gale.ult.durationSeconds)],
  },
  mist: {
    tier1: [seconds(riposte.dashRefundSeconds[1])],
    tier2: [times(riposte.damageMultiplier[1]), times(riposte.damageMultiplier[2])],
    passive: [seconds(riposte.seconds), times(riposte.damageMultiplier[0])],
    dash: [metres(mist.dash.distance), seconds(riposte.stepSeconds)],
    ult: [seconds(mist.ult.durationSeconds)],
  },
};

describe('职业说明里的数字和配置一致', () => {
  it('抽数字：阿拉伯数字、中文数字、一半 / 减半都认，连单位；“下一次 / 一个人”不算；不认识的单位也不会漏', () => {
    expect(numbersIn('每第 4 下必暴，1.5 秒内冲 7 米，伤害 +60%，变 1.7 倍')).toEqual(['4下', '1.5秒', '7米', '60%', '1.7倍']);
    expect(numbersIn('第四下，跑满三层，还留一层，存两次')).toEqual(['4下', '3层', '1层', '2次']);
    expect(numbersIn('低于一半时治疗减半')).toEqual(['0.5', '0.5']);
    expect(numbersIn('盯住一个人，躲开一次，下一刀横扫一圈')).toEqual([]);
    expect(numbersIn('再加 30 点')).toEqual(['30']);
  });

  for (const id of CLASS_IDS) {
    for (const [name, text] of Object.entries(sentences(CLASSES[id])) as [Sentence, string][]) {
      it(`${CLASSES[id].name}·${name}：${text}`, () => {
        expect(numbersIn(text)).toEqual(CLAIMS[id][name] ?? []);
      });
    }
  }
});

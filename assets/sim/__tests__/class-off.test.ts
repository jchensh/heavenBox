/**
 * 没有职业时，规则必须和加职业系统之前完全一样：同样的种子跑完整局，逐项对上从 main（77a914c）录下来的结果。
 * 这几行是考题的标准答案，不要因为测试变红就重录：变红说明职业的改动漏到了没有职业的对局里。
 * （以后真的要改基础规则时，另外说明原因再换。）
 */
import { describe, expect, it } from 'vitest';
import { createMatch, stepMatch } from '../match.ts';

const RECORDED = [{"seed":3,"tick":38876,"winnerId":0,"rngState":3866168949,"events":6735,"damage":516716,"powers":[2605,2441,572,2116,1890,2269,1808,1491],"ranks":[1,2,8,4,5,3,6,7],"exps":[2288,2892,34,1962,1188,1814,980,448]},{"seed":77,"tick":36826,"winnerId":6,"rngState":716266308,"events":7074,"damage":493863,"powers":[2404,2088,1519,1593,1638,1338,2597,2097],"ranks":[2,4,7,6,5,8,1,3],"exps":[2676,1756,466,452,536,320,2962,950]},{"seed":5011,"tick":30710,"winnerId":7,"rngState":3116577805,"events":6281,"damage":467548,"powers":[1326,2467,2061,1888,1362,1611,1220,2710],"ranks":[8,2,4,3,7,5,6,1],"exps":[350,2944,1382,1474,404,734,418,1898]}];

describe('没有职业 = 和以前一模一样', () => {
  it.each(RECORDED)('种子 $seed 整局逐项相同', (want) => {
    const s = createMatch({ seed: want.seed, humanCount: 0 });
    let events = 0;
    let damage = 0;
    while (s.phase === 'running' && s.tick < 54060) {
      stepMatch(s, []);
      events += s.events.length;
      for (const e of s.events) if (e.type === 'attack') damage += e.damage;
    }
    expect({
      seed: want.seed, tick: s.tick, winnerId: s.winnerId, rngState: s.rngState, events, damage,
      powers: s.fighters.map((f) => f.power), ranks: s.fighters.map((f) => f.rank), exps: s.fighters.map((f) => f.exp),
    }).toEqual(want);
    expect(s.fighters.every((f) => f.classId === null && f.cls.tier === 0 && f.cls.fury === 0)).toBe(true);
  }, 30_000);
});

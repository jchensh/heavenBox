import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "tiangong-royale",
    environment: "node",
    // 只跑游戏自己的测试；否则会扫到 skills/ 里引擎技能自带的测试而失败。
    include: ["assets/**/*.test.ts"],
    maxWorkers: "50%",
    // 默认的 5 秒超时对“跑一整局”的那几条太紧：全量并行时它们本来就要 4.6～5.1 秒（比如 assets/sim 的“同种子两局全 AI 对局”），
    // 机器稍忙就会超时变红，而代码并没有问题。放到 15 秒；本来就单独写了更长超时的测试不受影响。这里只管“多久算卡死”，不涉及任何断言。
    testTimeout: 15_000,
  },
});

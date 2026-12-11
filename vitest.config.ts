import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "tiangong-royale",
    environment: "node",
    // 只跑游戏自己的测试；否则会扫到 skills/ 里引擎技能自带的测试而失败。
    include: ["assets/**/*.test.ts"],
    maxWorkers: "50%",
  },
});

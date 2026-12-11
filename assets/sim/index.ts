/**
 * 模拟层对外的统一出口。画面层和 HUD 从这里（或直接从各文件）引入都可以。
 */
export * from './config.ts';
export type {
  BotBrain,
  BotGoal,
  CircleState,
  CreateMatchOptions,
  EquippedRarity,
  Fighter,
  FighterInput,
  GameMap,
  Item,
  Loot,
  MatchState,
  Monster,
  Obstacle,
  ObstacleKind,
  Rarity,
  SimEvent,
  Slot,
  SpawnPoint,
  Stats,
  TargetKind,
} from './types.ts';
export { createMatch, stepMatch, NO_INPUT } from './match.ts';
export { terrainHeight, generateMap, BOSS_ARENA_RADIUS, SPAWN_CLEAR_RADIUS } from './map.ts';
export { computeStats, computePower, isUpgrade, slotIndex } from './gear.ts';
export { createCircle, stepCircle } from './circle.ts';
export { expectedDamage, countAlive, CIRCLE_KILLER_NAME } from './damage.ts';
export { CAMP_SIZES, campMemberCounts, campRange } from './monsters.ts';
export { seedToState, nextFloat, nextRange, nextInt } from './rng.ts';

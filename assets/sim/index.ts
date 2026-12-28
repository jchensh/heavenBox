/**
 * 模拟层对外的统一出口。画面层和 HUD 从这里（或直接从各文件）引入都可以。
 */
export * from './config.ts';
export type {
  Affix,
  AffixKind,
  AttackFlags,
  BotBrain,
  BotGoal,
  CastState,
  CircleState,
  ClassId,
  ClassProc,
  ClassSkillId,
  ClassState,
  CreateMatchOptions,
  EquippedRarity,
  Fighter,
  FighterInput,
  GameMap,
  Gear,
  Item,
  Loot,
  LootBag,
  LootChoice,
  LootingState,
  LootReach,
  LootSourceKind,
  LootTarget,
  MainStats,
  MatchState,
  Monster,
  MonsterTier,
  Obstacle,
  ObstacleKind,
  Rarity,
  RealmProgress,
  ChoicePreview,
  ReplacePreview,
  ShowdownStage,
  ShowdownState,
  SimEvent,
  Slot,
  SpawnPoint,
  Stats,
  StyleTier,
  TargetKind,
} from './types.ts';
export { createMatch, stepMatch, NO_INPUT } from './match.ts';
export { terrainHeight, generateMap, BOSS_ARENA_RADIUS, SPAWN_CLEAR_RADIUS } from './map.ts';
export { SUMMIT_HEIGHT, worldTerrain, type Crossing, type RiverLine, type WorldTerrain } from './world-terrain.ts';
export { generateWorldMap } from './world-map.ts';
export { detourAroundWater, pushOutOfWater, waterBetween } from './world-water.ts';
export { ringBlend, scorchedAt, screeAt, shoreAt, wetlandAt, worldRing } from './world-zones.ts';
export { rollItem, baseItem, itemScore } from './items.ts';
export { computeStats, computePower, previewReplace, isUpgrade, slotIndex, refreshFighterStats, powerAfterReplace, copyStats } from './gear.ts';
export { assignClasses, classOf, effectiveSpeed, emptyClassState, hasMainAffix, nextCast, skillConfig, skillReaches, styleTier, ultReady, ultUnlocked } from './classes.ts';
export { healFighter, isCastBusy, isSkimming, lifestealOf, readyBoost, shieldCap, skillHitCount } from './class-rules.ts';
export { realmLevelForExp, realmProgress, grantExp } from './realm.ts';
export { previewChoice, settleChoice } from './settle.ts';
export { dropItem, dropMonsterLoot, dropFighterBag } from './loot.ts';
export { stepLooting, lootReach, currentLootItem, closeLooting } from './looting.ts';
export { createCircle, stepCircle } from './circle.ts';
export { beginShowdown, stepShowdown } from './showdown.ts';
export { expectedDamage, countAlive, CIRCLE_KILLER_NAME } from './damage.ts';
export {
  CAMP_SIZES,
  campMemberCounts,
  campRange,
  bossMonster,
  bossRespawnTicks,
  bossGenerationStats,
  bossDropCount,
  bossDropRarityWeights,
  respawnBossAfterShrink,
} from './monsters.ts';
export { seedToState, nextFloat, nextRange, nextInt } from './rng.ts';

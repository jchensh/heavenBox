# Gameplay: input, picking, physics, animation, audio, VFX, UI, state, navigation

> Source-generated. [API index](../api-index.md).

## Gotchas

- Screen to ground: `viewportToWorld` (canvas pixels, top-left origin, after transform propagation) returns a world ray; solve `origin.y + t * dir.y = 0` for the ground. `pick` returns the nearest entity AABB hit.
- Input: in a system read `world.getResource(INPUT_SNAPSHOT_RESOURCE_KEY)`; `mouse.position` (canvas pixels, hover) may be `undefined`.

## `@forgeax/engine/input`
- `INPUT_SNAPSHOT_RESOURCE_KEY = defineResource<InputSnapshot>('InputSnapshot')`
- `InputSnapshot { keyboard: {down(key: string): boolean; justPressed(key: string): boolean; up(key: string): boolean; downCode(code: string): boolean; justPressedCode(code: string): boolean; upCode(code: string): boolean }; mouse: {position: {x: number; y: number } | undefined; movementDelta: {x: number; y: number }; pointerLocked: boolean; button(i: MouseButtonIndex): boolean; justPressed(i: MouseButtonIndex): boolean; justReleased(i: MouseButtonIndex): boolean; wheelDelta: number }; ... }`
- Also: `getAxis`, `getVector`

## `@forgeax/engine/picking`
- `viewportToWorld(world: World, cameraEntity: EntityHandle, screenX: number, screenY: number, viewportWidth: number, viewportHeight: number): ray.Ray | undefined`
- `pick(world: World, cameraEntity: EntityHandle, screenX: number, screenY: number, viewportWidth: number, viewportHeight: number): PickHit | undefined`
- `PickHit { entity: EntityHandle; point: Vec3Like; distance: number }`
- Also: `pickTriangle`, `pickVertex`, `pickTile`

## `@forgeax/engine/physics`
- `RigidBody { type: enum RigidBodyTypeValue = RigidBodyTypeValue.dynamic; mass: f32 = 1; linearDamping: f32 = 0; gravityScale: f32 = 1; lockRotation: bool = false; ... }` component
- `RigidBodyTypeValue = {static: 0, dynamic: 1, kinematic: 2 }`
- `Collider { shape: enum ColliderShapeValue = ColliderShapeValue.cuboid; halfExtents: array<f32, 3> = [0.5, 0.5, 0.5]; radius: f32 = 0.5; halfHeight: f32 = 0.5; friction: f32 = 0.5; isSensor: bool = false; ... }` component
- `ColliderShapeValue = {cuboid: 0, sphere: 1, capsule: 2, cylinder: 3, cone: 4, convexHull: 5, trimesh: 6 }`
- `CharacterController { snapToGroundDist: f32 = 0.2; grounded: bool = false; ... }` component
- `PhysicsWorld { raycast(origin: Vec3, direction: Vec3, maxDist: number, filterMask?: number, options?: RaycastOptions): RaycastHit | undefined; moveAndSlide(entity: number, desiredDelta: Vec3, options?: MoveAndSlideOptions): Vec3; teleport(entity: number, position: Vec3): void; applyBodyImpulse?(entity: number, impulse: PhysicsVector): Result<void, ManagedPhysicsFailure>; setBodyMotion?(entity: number, motion: Omit<BodyMotion, 'sleeping'>): Result<void, ManagedPhysicsFailure>; ... }`
- Also: `PhysicsWorldResource`, `PhysicsWorld2DResource`, `PhysicsSync`, `PhysicsSimulation`

## `@forgeax/engine/animation`
- `AnimationPlayer { clips: array<asset<animation-clip>>; times: array<f64>; speeds: array<f32>; looping: bool = true; ... }` component
- `bindAnimationTargets(world: World, player: EntityHandle, targets: EntityHandle[]): Result<void, BindAnimationTargetsError>`
- `deriveAnimationTargetId(path: string[]): AnimationTargetIdValue`

## `@forgeax/engine/audio`
- `AudioSource { clip: asset<audio>; playing: bool = false; loop: bool = false; volume: f32 = 1.0; spatialBlend: f32 = 0; bus: string = 'sfx'; ... }` component
- Also: `AudioListener`, `audioPlugin`

## `@forgeax/engine/vfx`
- `ParticleEffectPlayer { effect: asset<particle-effect>; playing: bool = true; seed: u32 = 0; timeScale: f32 = 1; ... }` component

## `@forgeax/engine/ui`
- `mountUi(asset: UiAsset, options: MountOptions): UiResult<UiInstance>`
- `mountUi(options) { root: HTMLElement; layer: number; onAction?(name: string, event: Event): void }`
- `UiInstance { host: HTMLElement; dispose(): void; ... }`

## `@forgeax/engine/state`
- `defineState<Name, Variants>(name: Name, variants: Variants): StateToken<Name, Variants[number]>`
- `setNextState<T>(world: World, token: T, variant: StateTokenVariant<T>): Result<void, StateError>`
- Also: `getState`, `addOnEnter`, `addOnExit`, `inState`

## `@forgeax/engine/navigation`
- `createNavigationGrid(source: NavigationGridSource): Result<NavigationGraph, NavigationError>`
- `NavigationGraph { findPath(start: number, goal: number, options?: {maxVisited?: number }): Result<NavigationPath, NavigationError>; ... }`
- Also: `setNavigationTarget`, `setNavigationPath`, `createNavigationMesh`

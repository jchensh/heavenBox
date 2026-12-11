# Core: imports, results, ECS, plugins, scene, math

> Source-generated. [API index](../api-index.md).

## Gotchas

- Import from `@forgeax/engine/<facade>` only, never physical `@forgeax/engine-*` packages.
- Use original objects for schedules, systems, sets and resources. Names are diagnostic; resource tokens infer types.
- Expected failures return `Result` (`r.ok ? r.value : r.error`, `.unwrap()` throws): World methods, asset loads, geometry, pack builds.
- Math values are branded `Float32Array`s from `vec3.create(x, y, z)` / `quat.create()`; functions write into `out` and return it. Component data takes plain arrays (`{ pos: [0, 1, 0] }`).
- Pack output keys (sourceKeys) must match `PACK_SOURCE_KEY_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/` (lowercase).
- Declare every service a plugin reads in `inject` (`inject: ['world', 'assets', 'gameHost']`); add systems inside `ctx.effect` and `yield` their removal.

## `@forgeax/engine/types`
- `ok<T>(value: T): ResultOk<T>`
- `err<E>(error: E): ResultErr<E>`
- `type Result<T, E> = ResultOk<T> | ResultErr<E>`
- `RenderQueue = {Background: 1000, Geometry: 2000, AlphaTest: 2450, Transparent: 3000, Overlay: 4000 }`
- `MaterialRenderState { cullMode?: 'none' | 'front' | 'back'; depthWriteEnabled?: boolean; blend?: GPUBlendState; ... }`
- Also: `AssetHandle`

## `@forgeax/engine/ecs`
- `World { spawn<SArr>(...componentDatas: {[K in keyof SArr]: {component: Component<string, SArr[K]>; data: Partial<InputShapeOf<SArr[K]>> } }): Result<EntityHandle, EcsError>; get<S>(entity: EntityHandle, component: Component<string, S>): Result<ShapeOf<S>, EcsError>; set<C>(entity: EntityHandle, component: C & WritableComponent<C>, value: NoInfer<Partial<InputShapeOf<SchemaOf<C>>>>, markChanged?): Result<void, EcsError>; addComponent<S, C>(entity: EntityHandle, componentData: ComponentData<S> & {component: C & WritableComponent<C> }): Result<void, EcsError>; despawn(entity: EntityHandle): Result<void, EcsError>; insertResource<T>(key: Resource<T>, value: NoInfer<T>): void; getResource<T>(key: Resource<T>): T; addSystem<Qs>(schedule: ScheduleToken, descriptor: System<Qs>): Result<void, ScheduleScopeMismatchError>; removeSystem(schedule: ScheduleToken, system: SystemToken): Result<void, ScheduleMutationError | ScheduleScopeMismatchError>; ... }`
- `SystemDescriptor { queries: Qs; fn(world: World, queries: SystemQueryResults<Qs>, commands: CommandBuffer): unknown; after?: SystemOrderReference[]; before?: SystemOrderReference[]; ... }`
- `SystemToken { name: string; ... }`
- `defineSystem<Qs>(descriptor: SystemDescriptor<Qs> & {name: string; sets?: SystemSet[] }): System<Qs>`
- `defineSystemSet(options: {name: string; runIf?: (world: World) => boolean; chained?: boolean }): SystemSet`
- `defineSchedule(name: string): ScheduleToken`
- `defineResource<T>(name: string): Resource<T>`
- `QueryDescriptor { read?: R; write?: W; with?: Component[]; without?: Component[]; ... }`
- `QueryRow { entity: EntityHandle; get<C>(component: C): ReadonlyRowShape<C> /* +1 overload */; mut<C>(component: C): MutableRowShape<C>; ... }`
- `defineComponent<N, S>(name: N, fields: S, options?: DefineComponentOptions): Component<N, SchemaOf<S>>`
- `TimeResource { delta: number; elapsed: number; ... }`
- Also: `Time`, `FixedTime`, `Update`, `FixedUpdate`, `EntityHandle`

## `@forgeax/engine/plugin`
- `type Plugin<T = any> = Plugin.Function<T> | Plugin.Constructor<T> | Plugin.Object<T>`
- `Context { world: World; assets?: AssetRegistry; physics?: PhysicsWorld | PhysicsWorld2D; gameHost?: GameHost; effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>> /* +1 overload */; ... }`

## `@forgeax/engine/app`
- `GameHost { canvas?: HTMLCanvasElement | OffscreenCanvas; uiRoot?: HTMLElement; assets: AssetRegistry; port?: MessagePort; gameProjection?: GameProjectionRegistrar; setPointerLockAllowed?(allowed: boolean): void; ... }`

## `@forgeax/engine/scene`
- `Transform { pos: array<f32, 3> = [0, 0, 0]; quat: array<f32, 4> = [0, 0, 0, 1]; scale: array<f32, 3> = [1, 1, 1] }` component
- `worldResolveSceneEntity(world: World, root: EntityHandle, ref: SceneEntityRef): Result<EntityHandle, EcsError>`
- `sceneEntity(sceneSourceKey: string, address: SceneEntityAddress): SceneEntityRef`
- `readPresentationWorldMatrix(world: World, entity: EntityHandle): ArrayLike<number> | undefined`
- `setTransformLookAt(world: World, entity: EntityHandle, eye: Vec3Like, target: Vec3Like, up?: Vec3Like): Result<boolean, EcsError>`
- Also: `Name`, `worldDespawnScene`, `GlobalTransform`, `ChildOf`, `Children`, `PropagateTransforms`, `PropagateTransformsFixed`

## `@forgeax/engine/math`
- `vec3 { create(x?, y?, z?): Vec3; add(out: Vec3, a: Vec3Like, b: Vec3Like): Vec3; sub(out: Vec3, a: Vec3Like, b: Vec3Like): Vec3; scale(out: Vec3, a: Vec3Like, s: number): Vec3; normalize(out: Vec3, a: Vec3Like): Vec3; distance(a: Vec3Like, b: Vec3Like): number; lerp(out: Vec3, a: Vec3Like, b: Vec3Like, t: number): Vec3; ... }`
- `quat { create(): Quat; fromEuler(out: Quat, x: number, y: number, z: number, order: EulerOrder): Quat; fromAxisAngle(out: Quat, axis: Vec3Like, angleRadians: number): Quat; fromLookAt(out: Quat, eye: Vec3Like, target: Vec3Like, up: Vec3Like): Quat; multiply(out: Quat, a: QuatLike, b: QuatLike): Quat; slerp(out: Quat, a: QuatLike, b: QuatLike, t: number): Quat; ... }`
- `ray { getOrigin(out: Vec3, r: RayLike): Vec3; getDirection(out: Vec3, r: RayLike): Vec3; ... }`
- `rng { create(seed: number | string): Rng; ... }`
- `type EulerOrder = 'XYZ' | 'YXZ' | 'ZXY' | 'ZYX' | 'YZX' | 'XZY'`
- Also: `vec2`, `vec4`, `mat3`, `mat4`, `euler`, `color`, `box3`, `easing`, `noise`

## `@forgeax/engine/pack/source`
- `definePack(definition: NoParameterPackInput): ScriptablePackDefinition<undefined> /* +1 overload */`
- `definePackageId(value: string | PackageId): PackageId`

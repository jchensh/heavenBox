# Geometry and runtime assets

> Source-generated. [API index](../api-index.md).

## Gotchas

- Pack or runtime: build-time content (meshes, materials) is a `.pack.ts` output: `parameters` for variants, GUID `AssetGuid.derive(packageId, sourceKey)` from `@forgeax/engine/pack/guid`, `assets.load(guid, kind)`. Play-time content is `assets.create(mesh)`: bind the handle, then `release` it (the binding holds a reference). Change vertices with `writeRange` (same vertex count, per frame) or `replace` (new topology); material `values` never move vertices.
- Standard materials read normal, uv and a vec4 `tangent`. Geometry factories, `meshFromInterleaved` and `createMeshBuilder` (triangle lists) derive omitted ones; other topologies author them.
- Procedural variation is a pure function of a seed: a Pack `seed` parameter or math `rng.create(seed)`. Never `Math.random()` or `Date.now()` in a Pack `build`: its output is cached.

## `@forgeax/engine/geometry`
- `createBoxGeometry(width: number, height: number, depth: number, widthSegments?: number, heightSegments?: number, depthSegments?: number): Result<MeshAsset, AssetError>`
- `createSphereGeometry(radius: number, widthSegments?: number, heightSegments?: number): Result<MeshAsset, AssetError>`
- `createPlaneGeometry(width: number, height: number, widthSegments?: number, heightSegments?: number): Result<MeshAsset, AssetError>`
- `createCylinderGeometry(radiusTop: number, radiusBottom: number, height: number, radialSegments?: number, heightSegments?: number, openEnded?: boolean): Result<MeshAsset, AssetError>`
- `createCapsuleGeometry(radius: number, length: number, capSegments?: number, radialSegments?: number): Result<MeshAsset, AssetError>`
- `createConeGeometry(radius: number, height: number, radialSegments?: number, heightSegments?: number, openEnded?: boolean): Result<MeshAsset, AssetError>`
- `createTorusGeometry(radius: number, tube: number, radialSegments?: number, tubularSegments?: number): Result<MeshAsset, AssetError>`
- `createIcosahedronGeometry(radius?, detail?, options?: PolyhedronOptions): Result<MeshAsset, AssetError>`
- `createDodecahedronGeometry(radius?, detail?, options?: PolyhedronOptions): Result<MeshAsset, AssetError>`
- `createOctahedronGeometry(radius?, detail?, options?: PolyhedronOptions): Result<MeshAsset, AssetError>`
- `createTetrahedronGeometry(radius?, detail?, options?: PolyhedronOptions): Result<MeshAsset, AssetError>`
- `create2dGeometry(shape: Shape2d, options?: Shape2dMeshOptions): Result<MeshAsset, AssetError>`
- `create2dRingGeometry(shape: Shape2d, thickness: number, resolutionOverride?: number): Result<MeshAsset, AssetError>`
- `createEdgesGeometry(source: MeshAsset, thresholdAngleDegrees?: number): Result<MeshAsset, AssetError>`
- `createRevolutionGeometry(profile: Vec2Point[], radialSegments?): Result<MeshAsset, AssetError>`
- `createExtrusionGeometry(contour: Vec2Point[], depth: number, options?: ExtrusionOptions): Result<MeshAsset, AssetError>`
- `ExtrusionOptions { holes?: (Vec2Point[])[]; bevelSize?: number; bevelSegments?: number }`
- `createProfileSweepGeometry(shape: PolygonShape, path: Vec3Point[], options?: ProfileSweepOptions): Result<MeshAsset, AssetError>`
- `ProfileSweepOptions { capped?: boolean; closed?: boolean; up?: Vec3Point }`
- `createSweepGeometry(path: Vec3Point[], radius: number, radialSegments?, options?: Pick<ProfileSweepOptions, 'capped'>): Result<MeshAsset, AssetError>`
- `PolygonShape { contour: Vec2Point[]; holes?: (Vec2Point[])[] }`
- `Vec2Point { x: number; y: number }`
- `type Vec3Point = [number, number, number]`
- `createMeshBuilder(options?: MeshBuilderOptions): MeshBuilder /* +1 overload */`
- `MeshBuilderOptions { sections?: never; attributes?: VertexAttributeMap; indices?: ArrayLike<number>; submeshes?: MeshBuilderSubmesh[]; materialSlots?: MeshMaterialSlot[]; backend?: KernelBackendPolicy; attributeStorage?: 'interleaved' }`
- `MeshBuilder { appendVertices(attributes: VertexAttributeMap): Result<void, AssetError>; appendIndices(indices: ArrayLike<number>): Result<void, AssetError>; addSubmesh(submesh: MeshBuilderSubmesh): Result<void, AssetError>; build(): Result<MeshAsset, AssetError> }`
- `meshFromInterleaved(vertices: Float32Array, indices: Uint16Array | Uint32Array): Result<MeshAsset, AssetError>`
- `PROCEDURAL_FLOATS_PER_VERTEX = 12`

## `@forgeax/engine/assets-runtime`
- `AssetRegistry { load<K>(guid: AssetGuid | string, kind: K, options?: AssetLoadOptions): Promise<Result<AssetHandle<K>, RuntimeAssetError>> /* +1 overload */; create<P, K>(kind: AssetKind<P, K>, input: P): Result<AssetHandle<K, P>, AssetError | MaterialError> /* +2 overloads */; release(handle: number): Result<void, AssetError>; instantiate(handle: AssetHandle<'scene'>, world: World, parent?: EntityHandle): Result<EntityHandle, SceneInstantiateError>; read<K, P>(handle: AssetHandle<K, P>): Result<P, AssetError> /* +1 overload */; update<K, P>(handle: AssetHandle<K, P>, patch: Partial<Omit<P extends ParticleEffectAsset ? ParticleEffectInput : P, 'kind'>>): Result<void, AssetError | MaterialError>; replace<K, P>(handle: AssetHandle<K, P>, input: P extends ParticleEffectAsset ? ParticleEffectInput : P): Result<void, AssetError | MaterialError>; writeRange(handle: AssetHandle<'mesh'>, range: MeshRange | MeshRange[]): Result<void, AssetError> /* +2 overloads */; copy<K, P>(handle: AssetHandle<K, P>): Result<AssetHandle<K, P>, AssetError>; ... }`
- `type MeshRange = | {attribute: Exclude<keyof VertexAttributeMap, 'skinIndex' | 'tangentFrame'>; first: number; values: Float32Array } | {attribute: 'skinIndex'; first: number; values: Uint16Array } | {attribute: 'tangentFrame'; first: number; values: Uint32Array } | {first: number; indices: Uint16Array | Uint32Array } | {first: number; vertices: Float32Array }`

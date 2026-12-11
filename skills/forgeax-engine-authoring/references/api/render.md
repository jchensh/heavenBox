# Rendering: camera, lights, sky, fog, materials

> Source-generated. [API index](../api-index.md).

## Gotchas

- Camera data: `{ ...perspective({ fov: Math.PI / 4, aspect: 16 / 9 }), tonemap: TONEMAP_ACES_FILMIC }`; `fov` is radians. Sky: bind a generated HDR equirect asset to `SkyboxBackground` and `Skylight`; an opaque `clearColor` is tone-mapped. `DirectionalLight.direction` points from the light (opposite of Three.js).
- Exposure is manual (keep it for a fixed sun). Auto (`CAMERA_EXPOSURE_MODE_AUTO`) meters within `rangeEv` (`[min, max]` EV) at `rates` (`[up, down]` EV/s), offset by `compensationEv`; `exposure` is then the fallback multiplier until the meter commits. It restarts on camera changes; judge a settled frame.
- Light units: `PointLight` / `SpotLight` `intensity` is candela, `DirectionalLight` `intensity` is illuminance (lux-like). A point light of I cd lights a surface d m away with I/d^2. Bloom starts at `bloomThreshold` (after exposure); the default -1 blooms the whole frame, 1 keeps only above-white highlights.
- `Atmosphere` draws the sky and a sun disc opposite `DirectionalLight.direction` and reddens a low sun itself. The first shadow-casting `DirectionalLight` (else the first) is both sky sun and key light. Under `Atmosphere`, `Fog` already scatters sky and sun light and adds `color` on top: leave its black default (as Unreal), or haze turns the horizon white.
- Under `Atmosphere` a `Skylight` without `equirect` is the sky radiance times `intensity`, so the ambient follows the sun.
- No `opacity` field: use `baseColor` alpha plus `renderState: { blend, depthWriteEnabled: false }` and `queue: RenderQueue.Transparent`; per entity: bind an `assets.copy`, `assets.update` its `baseColor`. Additive: `color: { srcFactor: 'src-alpha', dstFactor: 'one' }`.
- `SpotLight` takes its position from `Transform` but aims by its world `direction` field (not Transform rotation); cone angles are half-angles in degrees. Beam: `createConeGeometry(r, h, 48, 1, true)` (open-ended). Blended-only meshes cast no shadow unless `ShadowParticipation { cast: true }`.
- Particles (rain, snow, sparks, fire, dust): `point-list` mesh + `color`/`uv1` streams + `Points { size, sizeUnits: world, shape: soft }` + blended unlit material; `writeRange` per frame (see cookbook index). 10k+: VFX.
- Custom lit shader: `Materials.standard({ surfaceModule, parameters, values })` names an `assets/` `.wgsl` module (`#define_import_path`) exporting `evaluate_surface(input: SurfaceInput) -> SurfaceData` from `forgeax_material::surface_v1`; read parameters as `material.<name>` and seconds as `input.frameTime`. Feed a uniform per frame with `assets.update(handle, { values: { name } })`.

## `@forgeax/engine/render`
- `perspective(opts) { fov: number; aspect: number; near?: number; far?: number; autoAspect?: boolean; ... }`
- `orthographic(opts) { left: number; right: number; bottom: number; top: number; near?: number; far?: number; ... }`
- `Camera { clearColor: array<f32, 4> = [0, 0, 0, 0]; tonemap: f32 = 0; exposure: f32 = 1.0; exposureMode: f32; compensationEv: f32 = 0; rangeEv: array<f32, 2> = [-8, 8]; rates: array<f32, 2> = [3, 1]; antialias: f32 = 0; bloom: f32 = 0; bloomThreshold: f32 = -1; bloomIntensity: f32 = 0.5; ... }` component
- `DirectionalLight { direction: array<f32, 3>; color: array<f32, 3> = [1, 1, 1]; intensity: f32 = 1; castShadow: bool = false; ... }` component
- `PointLight { color: array<f32, 3> = [1, 1, 1]; intensity: f32 = 1; range: f32; ... }` component
- `SpotLight { direction: array<f32, 3>; color: array<f32, 3> = [1, 1, 1]; intensity: f32 = 1; range: f32; innerConeDeg: f32 = 0; outerConeDeg: f32 = 60; castShadow: bool = false; ... }` component
- `Skylight { color: array<f32, 3> = [1, 1, 1]; groundColor: array<f32, 3>; intensity: f32 = 1.0; ... }` component
- `Fog { color: array<f32, 3> = [0, 0, 0]; mode: enum FogModeValue = FogModeValue.exp; near: f32 = 0; far: f32 = 100; skyOpacity: f32 = 1; ... }` component
- `Atmosphere { backgroundOnly: bool = false; planetRadius: f32 = 6_360_000; atmosphereHeight: f32 = 60_000; rayleighScattering: array<f32, 3>; rayleighScaleHeight: f32 = 8_000; mieScattering: f32 = 3.996e-6; mieAbsorption: f32 = 0.444e-6; mieScaleHeight: f32 = 1_200; mieAnisotropy: f32 = 0.8; absorption: array<f32, 3>; absorptionPeakHeight: f32 = 25_000; absorptionHalfWidth: f32 = 15_000; groundAlbedo: array<f32, 3> = [0.4, 0.4, 0.4]; multipleScattering: f32 = 1; transmittanceMinLightElevationDegrees: f32 = -90; sunAngularRadius: f32 = 0.004675; aerialPerspectiveStart: f32 = 0; aerialPerspectiveDistanceScale: f32 = 1 }` component
- `ShadowParticipation { cast: bool = true; receive: bool = true; ... }` component
- `Visibility { state: enum VisibilityStateValue = VisibilityStateValue.inherited }` component
- `MeshFilter { assetHandle: asset<mesh> }` component
- `MeshRenderer { materials: array<asset<material>>; ... }` component
- `Materials.standard(options) { baseColor: MaterialColorInput4; metallic?: number; roughness?: number; emissive?: MaterialColorInput3; emissiveIntensity?: number; baseColorTexture?: MaterialValue; alphaCutoff?: number; renderState?: MaterialRenderState; queue?: number; surfaceModule: string; parameters: MaterialParameter[]; values: Readonly<Record<string, MaterialValue>>; ... }`
- `Materials.unlit(opts) { baseColorTexture?: MaterialValue; alphaTexture?: MaterialValue; alphaCutoff?: number; alphaMode?: 'preserve' | 'opaque' | 'premultiplied'; blendMode?: 'additive'; renderState?: MaterialRenderState; queue?: number; ... }`
- Also: `setActiveCamera`, `SkyboxBackground`, `CAMERA_EXPOSURE_MODE_AUTO = 1`, `CAMERA_EXPOSURE_MODE_MANUAL = 0`, `TONEMAP_ACES_FILMIC = 4`, `ANTIALIAS_FXAA = 1`, `BLOOM_ENABLED = 1`, `FogModeValue = { exp: 0, exp2: 1, linear: 2 }`, `VisibilityStateValue = { inherited: 0, hidden: 1, visible: 2 }`, `VolumetricFog`, `Lines`, `Points`, `Instances`, `CanvasTexture`, `PlanarReflection`

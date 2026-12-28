// 地面的表面着色（材质定义在 ground-material.ts，谁用它见 assets/game/ground-material-view.ts）。
//
// 它做两件事：
//  1. 照着原来那个地面材质的算法画：顶点色 × 一张手绘笔触图（按世界坐标从三个方向投下来）、粗糙度 0.95、法线不动。
//     细节权重是 0 的地方（或者 detail 调成 0）画出来就是加细节以前的样子。
//  2. 在朝上的面上叠四层细节（草 / 土 / 碎石 / 岩面，各一张贴图，从正上方投一次）：
//     贴图的 R、G 是坡度，拿去掰法线；B 是高低，凸处亮一点凹处暗一点，两层交界时谁高谁先露出来；A 是每层自己的第二种明暗，也管反光。
//     只改明暗、法线和粗糙度，不改色相——地面是什么颜色仍然由顶点色说了算。
//
// 这里是什么地表，是地形网格带进来的（assets/game/ground-weights.ts）：uv0 = (草, 土)，uv1 = (碎石, 岩面)，uv2.x = 有多湿。
// 网格上四个数全是 0 的东西（没带权重的，比如王庭的石板地）按 bare 给的那一组画。
//
// 数值参数（全部由 assets/game/ground-look.ts 经 ground-material-view.ts 写进来，这里一个数都不写死）：
//   paintScale 笔触图一米铺几张 · paintKeep 有细节的地方笔触图留几成 · baseRoughness 没有细节时的粗糙度 · detail 总开关（0～1）
//   maxSlope 坡度封顶 · occlusion 凹处少接多少天光
//   tiles 每层一米铺几张 · turnA / turnB 每层转多少（cos, sin 两两一组）· bump 每层的坡度倍数 · shade / tone 每层的高低 / 色调各让颜色差几成
//   rough 每层的粗糙度 · gloss 每层色调对粗糙度的影响 · lift 每层整体补亮多少（把平均亮度校回原样）· wet = (湿处的粗糙度, 压暗几成, 高度低于多少开始湿, 低于多少湿透)
//   fade = (多少米开始淡出, 多少米以外不画, 法线朝上不到多少不画, 到多少画足) · wideTile = (大尺度噪声一米铺几张, cos, sin, 0) · wideLook = (秃斑最多几成, 强弱浮动几成, 0, 0)
// 所有贴图都用带显式梯度的取样（textureSampleGrad）：细节只在一部分像素上算，写在分支里，隐式梯度的取样不许放进分支。
#define_import_path royale::ground_surface
#import forgeax_material::parameters::{material, paintMap, paintMap_sampler, grassMap, grassMap_sampler, soilMap, soilMap_sampler, stoneMap, stoneMap_sampler, rockMap, rockMap_sampler}
#import forgeax_material::surface_v1::{SurfaceData, SurfaceInput}
#import forgeax_view::common::{view}

fn turned(p : vec2<f32>, turn : vec2<f32>) -> vec2<f32> {
  return vec2<f32>(p.x * turn.x - p.y * turn.y, p.x * turn.y + p.y * turn.x);
}

// 取一层细节：返回 (世界方向的坡度 x, z, 高低, 色调)。贴图是转过再铺的，坡度要转回来。
fn detailLayer(map : texture_2d<f32>, smp : sampler, p : vec2<f32>, dx : vec2<f32>, dy : vec2<f32>, turn : vec2<f32>, tile : f32) -> vec4<f32> {
  let t = textureSampleGrad(map, smp, turned(p, turn) * tile, turned(dx, turn) * tile, turned(dy, turn) * tile);
  let s = t.rg * 2.0 - 1.0;
  return vec4<f32>(s.x * turn.x + s.y * turn.y, s.y * turn.x - s.x * turn.y, t.b, t.a);
}

// 两层交界时谁先露出来：权重 × 高度，再平方（高的更占上风，交界是一块块咬进去的，不是一片虚）。
fn claim(weight : f32, height : f32) -> f32 {
  let c = weight * (0.15 + height);
  return c * c;
}

fn evaluate_surface(input : SurfaceInput) -> SurfaceData {
  let p = input.positionWS;
  let n = normalize(input.vertexNormalWS);
  let lod = exp2(input.materialTextureMipBias);
  let dpx = dpdx(p) * lod;
  let dpy = dpdy(p) * lod;

  // ── 手绘笔触：和引擎标准材质的三向投影同一个算法（三个面的坐标、权重的四次方）。平地上侧面那两张几乎不占份量，就不取了。
  let power = pow(abs(n), vec3<f32>(4.0));
  let blend = power / max(power.x + power.y + power.z, 1e-6);
  let sideX = select(0.0, blend.x, blend.x > 0.004);
  let sideZ = select(0.0, blend.z, blend.z > 0.004);
  let ps = material.paintScale;
  var paint = textureSampleGrad(paintMap, paintMap_sampler, p.zx * ps, dpx.zx * ps, dpy.zx * ps).rgb * (1.0 - sideX - sideZ);
  if (sideX > 0.0) { paint += textureSampleGrad(paintMap, paintMap_sampler, p.zy * ps, dpx.zy * ps, dpy.zy * ps).rgb * sideX; }
  if (sideZ > 0.0) { paint += textureSampleGrad(paintMap, paintMap_sampler, p.xy * ps, dpx.xy * ps, dpy.xy * ps).rgb * sideZ; }

  // ── 这里是什么地表。
  var weights = vec4<f32>(input.uv0, input.uv1);
  var damp = clamp(input.uv2.x, 0.0, 1.0);
  if (weights.x + weights.y + weights.z + weights.w < 0.001) {
    weights = material.bare;
    damp = 0.0;
  }
  weights = max(weights, vec4<f32>(0.0));
  let cover = clamp(weights.x + weights.y + weights.z + weights.w, 0.0, 1.0);
  let near = 1.0 - smoothstep(material.fade.x, material.fade.y, distance(view.cameraPos.xyz, p));
  let level = smoothstep(material.fade.z, material.fade.w, n.y);
  let amount = near * level * cover * material.detail;

  var slope = vec2<f32>(0.0);
  var tint = 1.0;
  var roughness = material.baseRoughness;
  var occlusion = 1.0;
  if (amount > 0.004) {
    let q = p.xz;
    let dqx = dpx.xz;
    let dqy = dpy.xz;
    // 大尺度的深浅：把笔触图放大几十米再取一次（−1～1）。草地里按它露出几块秃斑（草的份量让给土），细节的强弱也跟着它浮动，一屏之内就不是到处一个样。
    let broad = textureSampleGrad(paintMap, paintMap_sampler, turned(q, material.wideTile.yz) * material.wideTile.x, turned(dqx, material.wideTile.yz) * material.wideTile.x, turned(dqy, material.wideTile.yz) * material.wideTile.x).g;
    let drift = clamp((broad - 0.9) / 0.3, -1.0, 1.0);
    let bald = weights.x * smoothstep(0.1, 0.7, -drift) * material.wideLook.x;
    weights = vec4<f32>(weights.x - bald, weights.y + bald, weights.z, weights.w);

    var sum = 0.0;
    var mixed = vec2<f32>(0.0);
    var bright = 0.0;
    var rough = 0.0;
    var high = 0.0;
    if (weights.x > 0.01) {
      let d = detailLayer(grassMap, grassMap_sampler, q, dqx, dqy, material.turnA.xy, material.tiles.x);
      let c = claim(weights.x, d.z);
      sum += c;
      mixed += d.xy * (material.bump.x * c);
      bright += ((d.z - 0.5) * material.shade.x + (d.w - 0.5) * material.tone.x + material.lift.x) * c;
      rough += (material.rough.x + (d.w - 0.5) * material.gloss.x) * c;
      high += d.z * c;
    }
    if (weights.y > 0.01) {
      let d = detailLayer(soilMap, soilMap_sampler, q, dqx, dqy, material.turnA.zw, material.tiles.y);
      let c = claim(weights.y, d.z);
      sum += c;
      mixed += d.xy * (material.bump.y * c);
      bright += ((d.z - 0.5) * material.shade.y + (d.w - 0.5) * material.tone.y + material.lift.y) * c;
      rough += (material.rough.y + (d.w - 0.5) * material.gloss.y) * c;
      high += d.z * c;
    }
    if (weights.z > 0.01) {
      let d = detailLayer(stoneMap, stoneMap_sampler, q, dqx, dqy, material.turnB.xy, material.tiles.z);
      let c = claim(weights.z, d.z);
      sum += c;
      mixed += d.xy * (material.bump.z * c);
      bright += ((d.z - 0.5) * material.shade.z + (d.w - 0.5) * material.tone.z + material.lift.z) * c;
      rough += (material.rough.z + (d.w - 0.5) * material.gloss.z) * c;
      high += d.z * c;
    }
    if (weights.w > 0.01) {
      let d = detailLayer(rockMap, rockMap_sampler, q, dqx, dqy, material.turnB.zw, material.tiles.w);
      let c = claim(weights.w, d.z);
      sum += c;
      mixed += d.xy * (material.bump.w * c);
      bright += ((d.z - 0.5) * material.shade.w + (d.w - 0.5) * material.tone.w + material.lift.w) * c;
      rough += (material.rough.w + (d.w - 0.5) * material.gloss.w) * c;
      high += d.z * c;
    }
    if (sum > 1e-6) {
      let inv = 1.0 / sum;
      let strength = amount * (1.0 + drift * material.wideLook.y);
      high *= inv;
      slope = mixed * inv * strength;
      // 太陡的削平：整面背光会出黑点。
      let steepness = length(slope);
      slope *= min(1.0, material.maxSlope / max(steepness, 1e-5));
      // 湿：只有低处湿（坑里积着水气），颜色略暗、略反光。
      let soaked = damp * (1.0 - smoothstep(material.wet.w, material.wet.z, high)) * amount;
      tint = (1.0 + bright * inv * strength) * (1.0 - soaked * material.wet.y);
      roughness = mix(mix(material.baseRoughness, rough * inv, amount), material.wet.x, soaked);
      occlusion = 1.0 - clamp(0.5 - high, 0.0, 0.5) * 2.0 * material.occlusion * amount;
    }
    // 有细节的地方，笔触图往它的平均值（0.9）收一点：两层明暗原样叠在一起会显脏。
    paint = mix(vec3<f32>(0.9), paint, mix(1.0, material.paintKeep, amount));
  }

  // 坡度是在水平面里量的：沿着地面自己的两个方向掰（地面有缓坡时也对）。
  let along = vec3<f32>(1.0, 0.0, 0.0) - n * n.x;
  let east = along / max(length(along), 1e-4);
  let south = cross(east, n);

  var out = SurfaceData();
  out.baseColor = input.vertexColor.rgb * paint * tint;
  out.normalWS = normalize(n - east * slope.x - south * slope.y);
  out.metallic = 0.0;
  out.roughness = clamp(roughness, 0.04, 1.0);
  out.emissive = vec3<f32>(0.0);
  out.occlusion = occlusion;
  out.opacity = 1.0;
  out.alphaClipThreshold = 0.0;
  return out;
}

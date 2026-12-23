// 河和湖的水面（材质定义在 water-material.ts，网格在 assets/game/water-view.ts）。
//
// 引擎自带一整套水（WaterZone / WaterBody），但它一条河至少要十几个材质，这个项目的材质预算只剩 1 个，所以自己写了这一个。
// 需要的信息都烘在网格里，这里不读场景深度、不用贴图：
//   顶点色 r = 水深（÷ 3 米）、g = 离岸多远（(米 + 2) ÷ 12，岸上是负的）、b = 有多急（0 = 湖，1 = 急流 / 瀑布）、a = 流速（÷ 4 米每秒）；
//   uv0 = 河自己的坐标：x = 沿河走了多少米、y = 离中线多少米（湖里没有意义，那里不画顺流的水纹）；
//   切线 = 水往哪个方向流。
// 岸线不是靠地面切出来的，是这里按“离岸多远”画的（地形是 3 米一格，直接相交全是锯齿）：水边外面一指宽画成打湿的泥，再往外透明。
// 时间用引擎每帧给的 frameTime，不用从外面写参数。
#define_import_path royale::water_surface
#import forgeax_material::parameters::{material}
#import forgeax_material::surface_v1::{SurfaceData, SurfaceInput}

fn hash21(p : vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(0.1031, 0.1197));
  q += dot(q, q.yx + 33.33);
  return fract((q.x + q.y) * q.x * 7.13);
}

// 平滑噪声：x = 值（0～1），yz = 坡度。
fn noised(p : vec2<f32>) -> vec3<f32> {
  let i = floor(p);
  let f = p - i;
  // 五次曲线：坡度在格子边上也是连续的，反光才不会露出一格格的方块。
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  let k = a - b - c + d;
  return vec3<f32>(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * vec2<f32>(b - a + k * u.y, c - a + k * u.x));
}

// 波纹：大小两种尺寸叠起来。返回 x = 高低，yz = 坡度。
fn ripples(p : vec2<f32>, t : f32) -> vec3<f32> {
  let big = noised(p * 0.5 + vec2<f32>(t * 0.19, -t * 0.15));
  // 小的一层转 37 度：两层的格子对不齐，看不出横平竖直。
  let q = vec2<f32>(p.x * 0.8 - p.y * 0.6, p.x * 0.6 + p.y * 0.8);
  let small = noised(q * 1.35 + vec2<f32>(-t * 0.31, t * 0.25) + big.yz * 0.22);
  let turned = vec2<f32>(small.y * 0.8 + small.z * 0.6, -small.y * 0.6 + small.z * 0.8);
  return vec3<f32>(big.x * 0.62 + small.x * 0.38, big.yz * 0.5 * 0.62 + turned * 1.35 * 0.38);
}

// 顺流拉长的水纹（河自己的坐标）。
fn streaks(q : vec2<f32>) -> f32 {
  let warp = noised(q * vec2<f32>(0.22, 0.5)).x * 1.4;
  return noised(vec2<f32>(q.x * 0.34, q.y * 1.25 + warp)).x * 0.62 + noised(vec2<f32>(q.x * 0.8 + 7.0, q.y * 2.6 + warp * 1.7)).x * 0.38;
}

fn evaluate_surface(input : SurfaceInput) -> SurfaceData {
  let t = input.frameTime;
  let p = input.positionWS.xz;
  let depth = input.vertexColor.r * 3.0;
  let shore = input.vertexColor.g * 12.0 - 2.0;
  let rapid = clamp(input.vertexColor.b, 0.0, 1.0);
  let speed = input.vertexColor.a * 4.0;
  let flow = input.tangentWS.xz * speed;

  // 顺着水流推波纹：两份错开半拍、轮流淡入淡出，推得再久也不会把图案扯烂。
  let beat = 1.6;
  let phaseA = fract(t / beat);
  let phaseB = fract(t / beat + 0.5);
  let mixAB = abs(phaseA * 2.0 - 1.0);
  let wave = mix(ripples(p - flow * (phaseA - 0.5) * beat, t), ripples(p - flow * (phaseB - 0.5) * beat + vec2<f32>(37.0, 91.0), t), mixAB);
  let run = vec2<f32>(speed * beat, 0.0);
  let streak = mix(streaks(input.uv0 - run * (phaseA - 0.5)), streaks(input.uv0 - run * (phaseB - 0.5) + vec2<f32>(53.0, 0.0)), mixAB);

  // 水色：岸边透出底色偏青绿，越深、离岸越远越暗越实；大片水面上再压几块深浅不一的云影似的斑。
  let off = shore + (wave.x - 0.5) * 0.5;
  let deep = smoothstep(0.15, material.depthRange, depth) * smoothstep(0.4, 5.5, off);
  let patches = noised(p * 0.09 + vec2<f32>(t * 0.012, -t * 0.009)).x;
  var color = mix(material.shallowColor.rgb, material.deepColor.rgb, deep * (0.72 + patches * 0.36));
  color *= 0.84 + wave.x * 0.34;
  var alpha = mix(material.opacity.x, material.opacity.y, smoothstep(0.0, material.depthRange * 0.8, depth));

  // 白沫：贴着岸的一条细碎边（跟着波纹一涨一退），外面再一道更淡的；急流里是顺流的一道道。
  let lap = off + sin(t * 0.8 + p.x * 0.31 + p.y * 0.23) * 0.1;
  let crumbs = noised(p * 2.1 + vec2<f32>(t * 0.15, -t * 0.1)).x;
  let edge = (1.0 - smoothstep(0.06, 0.34, lap)) * smoothstep(0.42, 0.78, crumbs);
  let second = (1.0 - smoothstep(0.0, 0.14, abs(lap - 1.05 - patches * 0.5))) * smoothstep(0.5, 0.8, crumbs) * 0.45;
  let rush = smoothstep(0.7 - rapid * 0.22, 0.92 - rapid * 0.16, streak + (wave.x - 0.5) * 0.12) * smoothstep(0.12, 0.6, rapid);
  // 平缓的河面上也有几丝顺流的亮纹，看得出往哪边流。
  let drift = smoothstep(0.7, 0.86, streak) * smoothstep(0.35, 1.1, speed) * (1.0 - rapid) * 0.16;
  let foam = clamp(max(max(edge * 0.5, second * 0.8), max(rush * 0.8, drift)), 0.0, 1.0);
  color = mix(color, material.foamColor.rgb, foam);
  alpha = max(alpha, foam * 0.85);

  // 水边：往里一指宽淡入；外面半米是打湿的泥（只压暗，不反光）。
  let water = smoothstep(-0.04, 0.1, off);
  let damp = (1.0 - smoothstep(0.0, 0.75, -off)) * 0.34;

  var out = SurfaceData();
  out.baseColor = mix(vec3<f32>(0.035, 0.03, 0.022), color, water);
  let steep = material.rippleStrength * (1.0 + rapid * 0.4) * water;
  out.normalWS = normalize(input.vertexNormalWS + vec3<f32>(-wave.y * steep, 0.0, -wave.z * steep));
  out.metallic = 0.0;
  // 急流是碎的，不是镜子：越急越糙。
  out.roughness = mix(0.9, mix(material.roughness + rapid * 0.3, 0.75, foam), water);
  out.occlusion = 1.0;
  out.opacity = mix(damp, alpha, water);
  out.alphaClipThreshold = 0.0;
  return out;
}

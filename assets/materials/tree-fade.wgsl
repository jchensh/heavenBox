// 树木“挡住人就开个洞”的表面着色（材质定义在 tree-fade-material.ts，谁用它见 assets/game/fade-materials.ts）。
//
// 它做两件事：
//  1. 照着引擎标准材质的算法画出套件自带材质的样子（底色 × 贴图、法线、ORM、双面、同一个透明裁剪线），没开洞的地方和原来的材质看不出差别；
//  2. 沿着“要看清的人 → 镜头”这条线，把挡在中间的叶子和枝干按网点抽掉一部分，边缘由稀到密，看起来就是半透明。
//
// 为什么用网点抽掉、不用真的半透明：真半透明要按远近排队、写不了深度，树冠自己叠自己会花；抽网点的树仍然是不透明物体，
// 深度、光照、影子的路子都不变。影子始终是整棵树的影子（见下面 pixel 那一行），不会因为开洞在地上闪。
//
// 开洞的公式和 assets/game/fade-cut.ts 里的 cutBy / keepAt 是同一套（测试用那一份在 CPU 上核对“人有没有露出来”），改一处必须改两处。
#define_import_path royale::tree_fade_surface
#import forgeax_material::parameters::{material, baseColorTexture, baseColorTexture_sampler, metallicRoughnessTexture, metallicRoughnessTexture_sampler, normalTexture, normalTexture_sampler, sprayTexture, sprayTexture_sampler}
#import forgeax_material::surface_v1::{SurfaceData, SurfaceInput}
#import forgeax_material::alpha_hash::{alphaHashTemporalSample, alphaHashInterleavedGradient}
#import forgeax_view::common::{view}
#import forgeax_pbr::tbn::{decodeTangentSpaceNormalRg, applyTBN}

// 一个保护点把这个像素抽掉多少（0 = 不动，1 = 抽到最稀）。
//   focus.xyz = 人的身体中点，focus.w = 完全清开的半径（米）；floorY = 这个高度以下不开（留住树根和树干底部：碰撞圆就在那里）；strength = 淡入淡出的进度；
//   inner = 看到的是背面：树干是空心的，前面的皮抽掉以后露出来的内壁晒不到太阳，是个黑坑，所以内壁不受 floorY 管、一直抽到底，直接看见地面。
fn cutBy(p : vec3<f32>, focus : vec4<f32>, floorY : f32, strength : f32, inner : bool) -> f32 {
  if (strength <= 0.0) { return 0.0; }
  let toEye = view.cameraPos.xyz - focus.xyz;
  let far = max(length(toEye), 0.0001);
  let axis = toEye / far;
  let rel = p - focus.xyz;
  // 离“人 → 镜头”这条线多远。
  let away = length(rel - axis * dot(rel, axis));
  // 挡在人前面多远：把人当成一块面朝镜头立着的纸板，从纸板顺着视线往镜头走多少米（负数 = 在人的背后）。
  let flat = max(length(toEye.xz), 0.0001);
  let ahead = dot(rel.xz, toEye.xz) / flat * (far / flat);
  // fadeShape：x = 边缘多宽，y = 最稀时还留几成，z / w = 前面多少米开始开 / 完全开（负数 = 从背后就开始）。
  let side = 1.0 - smoothstep(focus.w, focus.w + material.fadeShape.x, away);
  let front = smoothstep(material.fadeShape.z, material.fadeShape.w, ahead);
  let above = select(smoothstep(floorY, floorY + material.fadeRise, p.y), 1.0, inner);
  return strength * side * front * above;
}

fn evaluate_surface(input : SurfaceInput) -> SurfaceData {
  let bias = input.materialTextureMipBias;
  let base = textureSampleBias(baseColorTexture, baseColorTexture_sampler, input.uv0, bias);
  let orm = textureSampleBias(metallicRoughnessTexture, metallicRoughnessTexture_sampler, input.uv0, bias);
  let tangentNormal = decodeTangentSpaceNormalRg(textureSampleBias(normalTexture, normalTexture_sampler, input.uv0, bias).rg);
  // 枝叶图案（红 = 明暗，绿 = 有没有东西）。只有枝叶卡片用得上，但取样必须放在分支外面。
  let spray = textureSampleBias(sprayTexture, sprayTexture_sampler, input.uv0, bias).rg;
  // 一个像素盖住图案上多少个点：越远越大。
  let foot = 0.5 * (length(dpdx(input.uv0)) + length(dpdy(input.uv0))) * 1024.0;
  // 枝叶卡片的记号：顶点色的透明度是 0.5（tools/oak-cards.py 写的）；别的网格没有顶点色，读出来是 1。
  let card = input.vertexColor.a < 0.75;
  // 每棵树一个随机数（按这棵树栽在哪算）。
  let origin = input.positionWS - input.objectToWorld * input.positionOS;
  let pick = fract(sin(dot(floor(origin.xz * 2.0 + vec2<f32>(0.5)), vec2<f32>(12.9898, 78.233))) * 43758.5453);
  // 两头的偏色在 canopy-look.ts（tintCool / tintWarm），每棵树在两头之间取一个。
  let tint = mix(vec3<f32>(1.0), mix(material.tintCool.rgb, material.tintWarm.rgb, pick), material.canopyTone.z);

  var out = SurfaceData();
  out.baseColor = material.baseColor.rgb * base.rgb * input.vertexColor.rgb;
  out.normalWS = applyTBN(input.vertexNormalWS, input.tangentWS, tangentNormal) * select(-1.0, 1.0, input.frontFacing);
  out.metallic = clamp(material.metallic * orm.b, 0.0, 1.0);
  out.roughness = clamp(material.roughness * orm.g, 0.04, 1.0);
  out.occlusion = clamp(1.0 + (orm.r - 1.0) * material.occlusionStrength, 0.0, 1.0);

  // 树冠的三样加工（数值来自 assets/game/canopy-look.ts；canopy.x = 0 就是全关，和以前逐像素相同）：
  //   canopy = (强度, 树冠从多高开始, 树冠中心多高, 树冠半径)，单位是模型自己的米；canopyTone = (靠树心多暗, 枝梢多亮, 每棵树颜色差多少, 没用)。
  if (material.canopy.x > 0.0 && !card) {
    // 这个像素算不算树冠：按离地高度分，树干和板根不动。
    let leaf = material.canopy.x * smoothstep(material.canopy.y - 0.4, material.canopy.y + 0.4, input.positionOS.y);
    let rel = input.positionOS - vec3<f32>(0.0, material.canopy.z, 0.0);
    // 1. 受光方向往“从树心朝外”靠：一片片叶子不再各亮各的，整棵树像一个柔和的团。
    let outward = normalize(input.objectToWorld * (rel + vec3<f32>(0.0, 0.35 * material.canopy.w, 0.0)));
    out.normalWS = normalize(mix(out.normalWS, outward, 0.75 * leaf));
    // 2. 靠树心暗、枝梢亮。
    let reach = smoothstep(0.3, 1.0, clamp(length(rel) / material.canopy.w, 0.0, 1.0));
    out.baseColor *= mix(1.0, mix(material.canopyTone.x, material.canopyTone.y, reach), leaf);
    // 3. 每棵树偏青绿或偏黄褐。
    out.baseColor *= mix(vec3<f32>(1.0), tint, leaf);
  }

  var opacity = base.a * material.baseColor.a;
  if (card) {
    // 枝叶卡片：不看套件的贴图，只看枝叶图案。颜色 = 叶色 × 图案的明暗 × 顶点色（枝根暗枝梢亮）× 这棵树的偏色。
    // 拉远后叶片比像素还小，深浅再大就成了闪烁的噪点，收到中间调。
    let tone = mix(spray.x, 0.66, 0.35 * smoothstep(6.0, 26.0, foot));
    let bark = vec3<f32>(0.10, 0.075, 0.05);
    let leafColor = material.leafColor.rgb * mix(0.42, 1.0, smoothstep(0.3, 1.0, tone)) * tint;
    out.baseColor = mix(bark, leafColor, smoothstep(0.18, 0.36, tone)) * input.vertexColor.rgb;
    // 法线是“从树冠中心朝外”（模型里写好的），亮的叶子再往上抬一点。正反面一个样。
    out.normalWS = normalize(input.vertexNormalWS + vec3<f32>(0.0, (tone - 0.5) * 0.7, 0.0));
    out.metallic = 0.0;
    out.roughness = material.leafColor.a;
    out.occlusion = 1.0;
    // 越远一个像素盖住的叶子越多，覆盖率被平均变低，门槛跟着降，树冠才不会越远越秃。
    opacity = select(0.0, 1.0, spray.y >= mix(0.5, 0.3, smoothstep(1.0, 20.0, foot)));
  }
  // 画面像素的编号，只有主画面（和它的深度预画）会填；画影子、反射探头时它是 0，这时一律不开洞——影子始终是整棵树的。
  let pixel = alphaHashTemporalSample.xy;
  if (pixel.x + pixel.y > 0.0) {
    let p = input.positionWS;
    let inner = !input.frontFacing;
    var cut = cutBy(p, material.focus0, material.gate01.x, material.gate01.y, inner);
    cut = max(cut, cutBy(p, material.focus1, material.gate01.z, material.gate01.w, inner));
    cut = max(cut, cutBy(p, material.focus2, material.gate23.x, material.gate23.y, inner));
    cut = max(cut, cutBy(p, material.focus3, material.gate23.z, material.gate23.w, inner));
    cut = max(cut, cutBy(p, material.focus4, material.gate45.x, material.gate45.y, inner));
    cut = max(cut, cutBy(p, material.focus5, material.gate45.z, material.gate45.w, inner));
    cut = max(cut, cutBy(p, material.focus6, material.gate67.x, material.gate67.y, inner));
    cut = max(cut, cutBy(p, material.focus7, material.gate67.z, material.gate67.w, inner));
    // 留下来的那些网点按“朝天的一片”打光：树冠里头背光面和缝隙很黑，抽稀以后会变成人身上的一片黑芝麻；越稀越往这边靠，没抽的地方不动。
    out.normalWS = normalize(mix(out.normalWS, vec3<f32>(0.0, 1.0, 0.0), cut));
    out.occlusion = mix(out.occlusion, 1.0, cut);
    let keep = 1.0 - cut * (1.0 - material.fadeShape.y);
    // 网点用交错渐变噪声（引擎自带的），不用棋盘格那种规则网：规则网一眼就看得出格子，这个被抗锯齿一抹就是半透明。
    if (keep < 1.0 && keep <= alphaHashInterleavedGradient(pixel)) { opacity = 0.0; }
  }
  out.opacity = opacity;
  // 裁剪线不能是 0：引擎只在它大于 0 时才裁，等于 0 的话上面抽掉的网点就不会消失。
  out.alphaClipThreshold = max(material.alphaCut, 0.001);
  return out;
}

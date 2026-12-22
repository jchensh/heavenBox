/**
 * 树木淡化材质的参数名字和名额个数（纯数据，不引入引擎）。构建材质的一头、每帧写数值的一头、挑名额的一头都从这里拿，免得名字写岔。
 * 和着色器 tree-fade.wgsl 里的 focus0～focus7、gate01～gate67 是一一对应的，改这里必须同时改着色器。
 */

/** 一帧最多同时保护几个（主角、目标、附近的敌人和怪）。 */
export const FADE_SLOT_COUNT = 8;

/** 每个名额一个 focus 参数：[身体中点 x, y, z, 洞的半径]。 */
export const FADE_FOCUS_NAMES: readonly string[] = Array.from({ length: FADE_SLOT_COUNT }, (_, i) => `focus${i}`);

/** 每两个名额合用一个 gate 参数：[前一个的离地线, 前一个的进度, 后一个的离地线, 后一个的进度]。 */
export const FADE_GATE_NAMES: readonly string[] = Array.from({ length: FADE_SLOT_COUNT / 2 }, (_, i) => `gate${i * 2}${i * 2 + 1}`);

/** 从套件自带材质那里搬过来的三张贴图（名字和引擎标准材质的一样，搬的时候按名字对）。遮蔽图就是金属粗糙度那张的红通道。 */
export const FADE_TEXTURE_NAMES = ['baseColorTexture', 'metallicRoughnessTexture', 'normalTexture'] as const;
export type FadeTextureName = (typeof FADE_TEXTURE_NAMES)[number];

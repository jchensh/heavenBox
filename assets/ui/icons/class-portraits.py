"""选职业立绘的加工脚本（不进游戏）：把平台出的原图加工成 assets/ui/art/p-<职业>.webp。
   python assets/ui/icons/class-portraits.py <原图目录>            四张都重做
   python assets/ui/icons/class-portraits.py <原图目录> <输出目录>  写到别处（只想看一眼时用）
原图目录里要有 cleaver.png / bloodpact.png / gale.png / mist.png（1024 × 1536，近黑的底），
bloodpact 和 gale 另要一张 <职业>-cut.png（同一张图抠好的透明版：血契的深色皮甲和底一样黑，逐风身后有一圈光晕，都不能照明暗抠）。
原图在 AI 美术平台的素材库里（gpt-image-2.6-sunburst，2026-12-25），编号见下面的 SOURCES（cut = 用平台免费的“快速抠图”抠出来的那张）。
做四件事：
  1. 抠底：有抠好的就用抠好的；没有的，底是近黑的，照“比底亮多少”算透明度；人上半身里的暗处不算底，保持不透；
  2. 对齐：四张头一样大、眼睛一样高（量好的位置写在 SOURCES 里）；
  3. 压暗：左边和下半截压暗，那是卡片放字的地方；四边羽化到全透明，换什么颜色的底都没有灰边；
  4. 缩到 640 × 960，存成带透明的 WebP，每张不超过 110 KB。
只用 Pillow 和 numpy。
"""
import io
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H = 1024, 1536
OUT = (640, 960)
LIMIT = 110 * 1024
# 四张对齐到同一处：眼睛离顶多少、头（下巴到头顶）多高（占整张图高的比例）
EYE_Y, HEAD = 0.188, 0.180

# 职业 → 平台素材编号，和在原图里量到的：眼睛的位置（像素）、头高（像素）。
# x = 脸摆在离左边多少（逐风靠左一点，身后的飘带才看得见两条）；left / gain = 左侧和整体再压多少；
# eyes = 眼睛那一小条提亮几倍（雾影只露一双眼睛，缩到卡片大小以后要看得见）
SOURCES = {
    'cleaver': dict(asset='fababfa0-3178-40cb-88fe-2c993f03de3a', eye=(620, 368), head=262, x=0.595, left=0.6, gain=0.88),
    'bloodpact': dict(asset='f28fb887-310b-4855-bed9-040462b000a3', cut='a5c61151-385d-48fc-b0a0-dabb894af3ca', eye=(650, 305), head=288, x=0.60, left=0.8, gain=1.12),
    'gale': dict(asset='dc4cc1f9-ae3f-4794-88a6-cb8a3b60040b', cut='4efbd822-cd06-4d3e-9b51-b59341e59b33', eye=(500, 345), head=273, x=0.47, left=1.0, gain=1.0),
    'mist': dict(asset='23f3e467-f0ad-46d2-8545-8eeac432ed14', eye=(662, 318), head=318, x=0.60, left=0.85, gain=0.92, eyes=1.9),
}


def smooth(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def cut_out(rgb, cut):
    """透明度（0～1）。cut = 已经抠好的透明度；没有就照明暗抠。"""
    bg = np.median(np.concatenate([rgb[:40, :200].reshape(-1, 3), rgb[-40:].reshape(-1, 3)]), axis=0)
    light = np.clip(rgb - bg, 0, None).max(axis=2)
    if cut is None:
        # 从四边灌水：灌得到的才是底；灌不到的暗处是人身上的影子，保持不透
        calm = Image.fromarray(np.clip(light * 8, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2))
        dark = calm.point(lambda v: 255 if v < 56 else 0)
        pad = Image.new('L', (dark.width + 2, dark.height + 2), 255)
        pad.paste(dark, (1, 1))
        ImageDraw.floodfill(pad, (0, 0), 128)
        inside = pad.crop((1, 1, 1 + dark.width, 1 + dark.height)).point(lambda v: 0 if v == 128 else 255)
        inside = np.asarray(inside.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(2.5))) / 255
        alpha = np.maximum(smooth(3, 22, light), inside)
        reach = 1
    else:
        alpha = reach = cut
    # 胸口以下只留照得到的大块（糊开的亮度，不带笔触的麻点），人就自己化进黑里，不会剩一圈黑影的毛边
    low = smooth(0.38, 0.62, np.linspace(0, 1, H)[:, None])
    wide = np.asarray(Image.fromarray(np.clip(light * 4, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(14))) / 4
    return alpha * (1 - low) + smooth(2, 26, wide) * reach * low


def build(name, src):
    info = SOURCES[name]
    rgb = np.asarray(Image.open(src / f'{name}.png').convert('RGB').resize((W, H), Image.LANCZOS)).astype(np.float32)
    ready = src / f'{name}-cut.png'
    cut = np.asarray(Image.open(ready).convert('RGBA').resize((W, H), Image.LANCZOS))[:, :, 3] / 255 if ready.exists() else None
    if cut is None and 'cut' in info:
        raise SystemExit(f'缺 {ready.name}（平台素材 {info["cut"]}）')
    alpha = cut_out(rgb, cut)
    if 'eyes' in info:
        yy, xx = np.mgrid[0:H, 0:W]
        ex, ey = info['eye']
        spot = np.exp(-(((xx - ex) / 78) ** 4 + ((yy - ey) / 17) ** 4))
        rgb = np.clip(rgb * (1 + (info['eyes'] - 1) * spot[:, :, None]), 0, 255)
    # 原图右边是切断的，先化开，缩小以后才不会露出一条直边
    alpha = alpha * smooth(0, 0.03, np.linspace(1, 0, W)[None, :])
    # 对齐：先乘好透明度再缩放，边上才不会带出底色
    pre = np.dstack([rgb / 255 * alpha[:, :, None], alpha]).astype(np.float32)
    k = HEAD * H / info['head']
    ex, ey = info['eye']
    box = (1 / k, 0, ex - info['x'] * W / k, 0, 1 / k, ey - EYE_Y * H / k)
    pre = np.dstack([np.asarray(Image.fromarray(pre[:, :, c], 'F').transform((W, H), Image.AFFINE, box, Image.BICUBIC)) for c in range(4)])
    pre = np.clip(pre, 0, 1)
    x = np.linspace(0, 1, W)[None, :]
    y = np.linspace(0, 1, H)[:, None]
    # 压暗（只压颜色）和羽化（颜色、透明度一起）
    shade = info['gain'] * (info['left'] + (1 - info['left']) * smooth(0.30, 0.56, x)) * (1 - 0.55 * smooth(0.42, 0.72, y))
    fade = smooth(0, 0.10, x) * smooth(0, 0.035, 1 - x) * smooth(0, 0.03, y) * smooth(0.02, 0.36, 1 - y)
    pre[:, :, :3] = np.clip(pre[:, :, :3] * shade[:, :, None], 0, 1)
    pre *= fade[:, :, None]
    small = np.dstack([np.asarray(Image.fromarray(pre[:, :, c].astype(np.float32), 'F').resize(OUT, Image.LANCZOS)) for c in range(4)])
    small = np.clip(small, 0, 1)
    a = small[:, :, 3:4]
    color = np.where(a > 1e-3, small[:, :, :3] / np.maximum(a, 1e-3), 0)
    return Image.fromarray((np.clip(np.dstack([color, a]), 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA')


def save(image, path):
    for quality in range(94, 40, -3):
        buf = io.BytesIO()
        image.save(buf, 'WEBP', quality=quality, alpha_quality=85, method=6)
        if buf.tell() <= LIMIT:
            path.write_bytes(buf.getvalue())
            return quality, buf.tell()
    raise SystemExit(f'{path.name} 压不到 {LIMIT} 字节以内')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    source = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parent.parent / 'art'
    out.mkdir(parents=True, exist_ok=True)
    for cls in SOURCES:
        if not (source / f'{cls}.png').exists():
            print(f'{cls}：没有原图，跳过')
            continue
        q, size = save(build(cls, source), out / f'p-{cls}.webp')
        print(f'{cls}：质量 {q}，{size} 字节')

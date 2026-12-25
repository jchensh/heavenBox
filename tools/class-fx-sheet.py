"""把美术平台画的职业特效原图拼成一张总图 assets/fx/class-fx.png（灰度 = 明暗，透明 = 形状）。

用法：python tools/class-fx-sheet.py <原图目录> [预览图路径]
原图目录里要有 crack / wind / drip / vortex / fogdust / mist-figures / gale-figures / blades / sword 九张 .png（素材编号和花费记在
assets/fx/class-fx.report.md）。原图都是黑底白画：亮度就是形状，所以不用另外抠图。
格子的位置必须和 assets/game/class-ult-sheet.ts 的 CELL_PIXELS 一致，有测试核对。只依赖 Pillow 和 numpy。
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H = 2048, 1536
CELLS = {
    'crack': (0, 0, 1024, 256), 'core': (1024, 0, 1024, 256),
    'wind': (0, 256, 2048, 128), 'drip': (0, 384, 2048, 128),
    'vortex': (0, 512, 512, 512),
    'fog0': (512, 512, 256, 256), 'fog1': (768, 512, 256, 256), 'fog2': (512, 768, 256, 256), 'fog3': (768, 768, 256, 256),
    'mistStand': (1024, 512, 256, 256), 'mistRun': (1280, 512, 256, 256), 'mistStrike': (1024, 768, 256, 256), 'mistBack': (1280, 768, 256, 256),
    'galeSide': (1536, 512, 256, 256), 'galeAway': (1792, 512, 256, 256), 'galeToward': (1536, 768, 256, 256), 'galeDash': (1792, 768, 256, 256),
    'slash': (0, 1024, 1024, 128), 'blade': (1024, 1024, 512, 128), 'hook': (1536, 1024, 256, 128),
    'bead': (1792, 1024, 128, 128), 'soft': (1920, 1024, 64, 64), 'solid': (1984, 1024, 32, 32),
    'sword': (0, 1152, 1024, 256),
    'dust0': (1024, 1152, 256, 256), 'dust1': (1280, 1152, 256, 256), 'dust2': (1536, 1152, 256, 256), 'dust3': (1792, 1152, 256, 256),
    'feather': (0, 1408, 512, 128),
}


def ramp(v, a, b):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def gray(img, size=None):
    img = img.convert('L')
    if size is not None:
        img = img.resize(size, Image.LANCZOS)
    return np.asarray(img, dtype=np.float32) / 255


def as_image(v):
    return Image.fromarray(np.uint8(np.clip(v, 0, 1) * 255 + 0.5))


def filtered(v, f):
    return gray(as_image(v).filter(f))


def tile(v, overlap):
    """横向能接上：把右边多出来的一截叠化进左边。"""
    w = v.shape[1] - overlap
    out = v[:, :w].copy()
    k = ramp(np.arange(overlap, dtype=np.float32), 0, overlap - 1)[None, :]
    out[:, :overlap] = v[:, w:] * (1 - k) + v[:, :overlap] * k
    return out


def fade_edges(alpha, px):
    """四边淡到 0：缩小的图里不会渗出一个方框。"""
    h, w = alpha.shape
    x = np.minimum(np.arange(w), np.arange(w)[::-1]) / px
    y = np.minimum(np.arange(h), np.arange(h)[::-1]) / px
    return alpha * np.clip(np.minimum(x[None, :], y[:, None]), 0, 1)


def main():
    src = Path(sys.argv[1])
    load = lambda name: Image.open(src / f'{name}.png').convert('RGB')
    tone, mask = np.full((H, W), 0.6, np.float32), np.zeros((H, W), np.float32)

    def put(name, t, a):
        x, y, w, h = CELLS[name]
        assert t.shape == (h, w) and a.shape == (h, w), (name, t.shape, a.shape)
        tone[y:y + h, x:x + w], mask[y:y + h, x:x + w] = np.clip(t, 0, 1), np.clip(a, 0, 1)

    size = lambda name: CELLS[name][2:]

    # 裂缝：主缝和细枝是形状，外面再垫一圈很淡的松土。芯 = 主缝往里收一圈，只剩最宽的那条。
    crack = load('crack').crop((0, 96, 2304, 672))
    lum = gray(crack, size('crack'))
    around = filtered(ramp(lum, 0.5, 0.9), ImageFilter.GaussianBlur(9))
    put('crack', 0.75 + 0.25 * lum, np.maximum(ramp(lum, 0.12, 0.6), np.clip(around * 0.75, 0, 0.42)))
    big = as_image(ramp(gray(crack), 0.6, 0.95)).filter(ImageFilter.MinFilter(9)).filter(ImageFilter.GaussianBlur(4)).resize(size('core'), Image.LANCZOS)
    core = gray(big)
    glow = filtered(core, ImageFilter.GaussianBlur(7))
    put('core', 0.55 + 0.45 * ramp(core, 0.2, 0.9), np.maximum(ramp(core, 0.05, 0.5), glow * 0.8))

    # 横着能接的两条。
    wind = tile(gray(load('wind').crop((0, 96, 2304, 672)), (2304, 128)), 256)
    put('wind', 0.62 + 0.38 * ramp(wind, 0.1, 0.9), ramp(wind, 0.03, 0.62) * ramp(np.minimum(np.arange(128), np.arange(128)[::-1])[:, None] / 10, 0, 1))
    drip = tile(gray(load('drip').crop((0, 176, 2304, 768)), (2304, 128)), 256)
    put('drip', 0.5 + 0.9 * ramp(drip, 0.45, 1), ramp(drip, 0.08, 0.35))

    # 血涡。
    v = gray(load('vortex'), size('vortex'))
    yy, xx = np.mgrid[0:512, 0:512]
    r = np.hypot(xx - 255.5, yy - 255.5) / 256
    put('vortex', 0.5 + 0.85 * ramp(v, 0.35, 0.95), ramp(v, 0.06, 0.6) * (1 - ramp(r, 0.95, 1.0)))

    # 雾和土：每团按自己的范围裁出来、放大到占满一格。
    sheet = load('fogdust')
    cell_w, cell_h = sheet.width // 4, sheet.height // 2
    for row, kind in enumerate(('fog', 'dust')):
        for col in range(4):
            piece = gray(sheet.crop((col * cell_w, row * cell_h, (col + 1) * cell_w, (row + 1) * cell_h)))
            floor = (0.13, 0.13, 0.1, 0.09)[col] if kind == 'fog' else 0.17
            solid = piece > floor + 0.09
            rows, cols = np.where(solid.mean(1) > 0.01)[0], np.where(solid.mean(0) > 0.01)[0]
            cx, cy = (cols[0] + cols[-1]) / 2, (rows[0] + rows[-1]) / 2
            half = max(cols[-1] - cols[0], rows[-1] - rows[0]) / 2 * 1.08
            whole = as_image(np.pad(piece, 256))
            part = gray(whole.crop([int(cx + 256 - half), int(cy + 256 - half), int(cx + 256 + half), int(cy + 256 + half)]), (256, 256))
            if kind == 'fog':
                top = (0.36, 0.32, 0.26, 0.24)[col]
                soft = gray(as_image(part).filter(ImageFilter.GaussianBlur(3)))
                put(f'fog{col}', 0.45 + 0.55 * ramp(soft, 0.25, 0.7), fade_edges(0.5 * ramp(part, floor, top) + 0.5 * ramp(soft, floor - 0.02, top + 0.15), 30))
            else:
                put(f'dust{col}', 0.38 + 0.62 * ramp(part, 0.12, 0.68), fade_edges(ramp(part, floor, 0.4), 14))

    # 人影：四个姿势用同一个缩放，脚对齐格子的底边。身子里面要整片实的，所以透明度的门槛很低。
    for file, names, ground in (('mist-figures', ('mistStand', 'mistRun', 'mistStrike', 'mistBack'), 0.075), ('gale-figures', ('galeSide', 'galeAway', 'galeToward', 'galeDash'), 0.1)):
        img = load(file)
        q = img.width // 2
        parts = []
        for i in range(4):
            piece = gray(img.crop(((i % 2) * q, (i // 2) * q, (i % 2 + 1) * q, (i // 2 + 1) * q)))
            solid = piece > ground + 0.06
            rows, cols = np.where(solid.sum(1) > 3)[0], np.where(solid.sum(0) > 3)[0]
            parts.append((piece, rows[0], rows[-1], cols[0], cols[-1]))
        span = max(max(p[2] - p[1], p[4] - p[3]) for p in parts)
        for name, (piece, top, bottom, left, right) in zip(names, parts):
            s = 246 / span
            crop = as_image(piece[top:bottom + 1, left:right + 1])
            if file.startswith('mist'):
                # 原图的边线只有两三个像素宽，先描粗再缩小。
                crop = crop.filter(ImageFilter.MaxFilter(5))
            small = crop.resize((max(1, round(crop.width * s)), max(1, round(crop.height * s))), Image.LANCZOS)
            canvas = Image.new('L', (256, 256))
            canvas.paste(small, ((256 - small.width) // 2, 252 - small.height))
            f = gray(canvas)
            if file.startswith('mist'):
                # 身子压到很暗，只留一圈亮边和两把匕首；边线往里晕开一点，小腿以下化进雾里。
                line = ramp(f, 0.56, 0.74)
                halo = filtered(line, ImageFilter.GaussianBlur(5))
                legs = 1 - ramp(np.arange(256, dtype=np.float32), 205, 250)[:, None]
                put(name, 0.05 + 0.13 * np.clip(halo * 2, 0, 1) + line, ramp(f, ground, 0.4) * legs)
            else:
                put(name, 0.55 + 0.45 * ramp(f, 0.3, 0.8), ramp(f, ground, 0.45))

    # 刀光、雾刃、划痕、血珠、羽片。原图按 1536 像素画的四行。
    blades = load('blades')
    k = blades.width / 1000
    part = lambda box: blades.crop([round(v * k) for v in box])
    slash = gray(part((10, 86, 985, 200)), size('slash'))
    put('slash', 0.7 + 0.3 * slash, ramp(slash, 0.16, 0.7))
    x, y, w, h = CELLS['blade']
    box = (20, 303, 985, 448)
    blade = gray(part(box), (w, h))
    body = Image.new('L', (w * 4, h * 4))
    ImageDraw.Draw(body).polygon([((px - box[0]) / (box[2] - box[0]) * w * 4, (py - box[1]) / (box[3] - box[1]) * h * 4) for px, py in ((980, 375), (632, 314), (500, 375), (592, 435))], fill=255)
    inside = gray(body.filter(ImageFilter.GaussianBlur(5)), (w, h)) * ramp(np.arange(w, dtype=np.float32)[None, :] / w, 0.45, 0.72)
    put('blade', 0.2 + 0.95 * ramp(blade, 0.3, 0.85), fade_edges(np.maximum(ramp(blade, 0.06, 0.42), inside * 0.82), 3))
    # 划痕只要一道干净的弯钩：先糊一下再切，不然远看像一条虫。
    hook = filtered(ramp(gray(part((14, 510, 466, 736)), size('hook')), 0.5, 0.7), ImageFilter.GaussianBlur(5))
    put('hook', 0.6 + 0.4 * hook, fade_edges(ramp(hook, 0.38, 0.62), 3))
    drop = part((742, 500, 988, 746)).resize((128, 128), Image.LANCZOS)
    shell = gray(drop.filter(ImageFilter.MaxFilter(11)).filter(ImageFilter.MinFilter(11)))
    put('bead', 0.42 + 0.9 * ramp(gray(drop), 0.3, 0.85), fade_edges(ramp(np.maximum(shell, gray(drop)), 0.16, 0.3), 4))
    feather = gray(part((25, 800, 990, 940)), size('feather'))
    put('feather', 0.5 + 0.5 * ramp(feather, 0.2, 0.9), fade_edges(ramp(feather, 0.06, 0.5), 3))

    # 柔光和纯色。
    yy, xx = np.mgrid[0:64, 0:64]
    put('soft', np.ones((64, 64)), (1 - ramp(np.hypot(xx - 31.5, yy - 31.5) / 31, 0, 1)))
    put('solid', np.ones((32, 32)), np.ones((32, 32)))

    # 剑影：美术总监的裁锋武器参考图，只要剑身，转成剑尖朝右；边线亮、中间暗而透。
    sword = load('sword').crop((424, 50, 590, 992)).transpose(Image.Transpose.ROTATE_270)
    s = gray(sword, size('sword'))
    edge = ramp(s, 0.62, 0.82)
    frame = np.zeros((256, 1024), np.float32)
    frame[6:250, :1018] = 1
    frame = filtered(frame, ImageFilter.GaussianBlur(2))
    border = np.clip(frame - filtered(np.pad(np.ones((256 - 44, 1024 - 22), np.float32), ((22, 22), (0, 22))), ImageFilter.GaussianBlur(3)), 0, 1)
    solid = ramp(s, 0.27, 0.36) * frame
    rib = np.maximum(edge, border)
    put('sword', 0.03 + 0.07 * ramp(s, 0.3, 0.55) + 0.95 * rib, solid * (0.8 + 0.2 * rib))

    out = Path(__file__).resolve().parent.parent / 'assets' / 'fx' / 'class-fx.png'
    t = np.uint8(tone * 255 + 0.5)
    Image.fromarray(np.dstack([t, t, t, np.uint8(mask * 255 + 0.5)])).save(out, optimize=True)
    print(out.name, out.stat().st_size, 'bytes')
    if len(sys.argv) > 2:
        ground = np.array([0.52, 0.46, 0.22], np.float32)
        color = np.array([1.0, 0.95, 0.85], np.float32)
        view = ground * (1 - mask[..., None]) + tone[..., None] * color * mask[..., None]
        Image.fromarray(np.uint8(np.clip(view, 0, 1) * 255)).save(sys.argv[2])


if __name__ == '__main__':
    main()

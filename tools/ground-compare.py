# 把“改前 / 改后”两张同一场景的截图左右拼成一张对比图（给人看的，不量数）。
# 用法（在项目根目录）：
#   python tools/ground-compare.py <改前.png> <改后.png> <输出.png> [--crop x,y,w,h] [--title 说明]
# 做了什么：上半张是两张全图各缩到一半并排（左改前、右改后）；下半张是同一块地面按原始像素裁出来并排（不缩放，看细节用）。
# --crop 不写就裁画面正中偏下的一块（1272×560）。两张图必须一样大。需要 Pillow（和 tools/class-fx-sheet.py 一样）。
import argparse
from PIL import Image, ImageDraw

parser = argparse.ArgumentParser()
parser.add_argument('before')
parser.add_argument('after')
parser.add_argument('out')
parser.add_argument('--crop', default='')
parser.add_argument('--title', default='')
args = parser.parse_args()

before, after = Image.open(args.before).convert('RGB'), Image.open(args.after).convert('RGB')
if before.size != after.size:
    raise SystemExit(f'两张图不一样大：{before.size} 和 {after.size}')
w, h = before.size
gap, half_w, half_h = 8, w // 2, h // 2
crop_w, crop_h = half_w - gap // 2, 560
x, y = (w - crop_w) // 2, int(h * 0.58)
if args.crop:
    x, y, crop_w, crop_h = [int(v) for v in args.crop.split(',')]
    crop_w = min(crop_w, half_w - gap // 2)
# 裁的那一块不能伸到图外面去。
x, y = max(0, min(x, w - crop_w)), max(0, min(y, h - crop_h))
canvas = Image.new('RGB', (w, half_h + gap + crop_h), (20, 20, 20))
canvas.paste(before.resize((half_w - gap // 2, half_h), Image.LANCZOS), (0, 0))
canvas.paste(after.resize((half_w - gap // 2, half_h), Image.LANCZOS), (half_w + gap // 2, 0))
box = (x, y, x + crop_w, y + crop_h)
canvas.paste(before.crop(box), (0, half_h + gap))
canvas.paste(after.crop(box), (half_w + gap // 2, half_h + gap))
# 上半张里把下面放大的是哪一块框出来。
draw = ImageDraw.Draw(canvas)
for left in (0, half_w + gap // 2):
    draw.rectangle((left + x // 2, y // 2, left + (x + crop_w) // 2, (y + crop_h) // 2), outline=(255, 255, 255), width=2)
canvas.save(args.out)
print(f'{args.out}：左改前、右改后；上面是全图缩一半，下面是 ({x}, {y}) 起 {crop_w}×{crop_h} 的原始像素。{args.title}')

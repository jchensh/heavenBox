"""选职业 PV 的加工脚本（不进游戏）：把平台出的原片拼成 assets/ui/art/pv-<职业>.webm。
   python assets/ui/icons/class-pv.py <原片目录>                 四段都重做
   python assets/ui/icons/class-pv.py <原片目录> <输出目录> 职业…  写到别处 / 只做点名的
一段 PV = 两条原片首尾相接：A 从卡片上的立绘（K1）演到出招定格（K2），B 从定格收势回到立绘，所以整段能无缝循环，也能从立绘直接淡进来。
原片在 AI 美术平台的素材库里（seedance-2.5 图生视频，2026-12-28），编号、怎么截、放多快都写在下面的 CLIPS 里；K1 / K2 的来历见 class-pv.report.md。
做四件事：
  1. 按 cuts 截取，把站着不动的部分放快一点；
  2. 两条的接头叠化几帧；最后几帧叠回第一帧，循环时不跳；
  3. 缩到 640 × 640（2560 × 1440 的屏上卡片里正好 576 像素宽）；
  4. 两遍压成 VP9 的 WebM，没有声音。
要用 ffmpeg（带 libvpx-vp9）和 numpy。
"""
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

SIZE, FPS = 640, 24
LIMIT = 1536 * 1024

# cuts：(哪条, 从第几秒, 到第几秒, 放几倍速)。出招的部分一律 1 倍速：变速要把相邻两帧叠起来，动得快的地方会出重影，只能用在站着不动的部分。
# kbps = 目标码率；gain = 整体提亮几倍（血契的深皮甲太暗，立绘加工时也提过）
CLIPS = {
    'cleaver': dict(assets=dict(A='7affdc95-3efc-4a9c-a556-1f831b3f48f0', B='aa9c9c62-4be0-4719-8f7b-741bb6039be3'), kbps=1100, cuts=[
        ('A', 0, 1.7, 2.2), ('A', 1.7, 4.0, 1), ('B', 0, 2.8, 1), ('B', 2.8, 4.0, 1.4)]),
    'bloodpact': dict(assets=dict(A='71c914e3-2bb8-40ec-bf73-c07e8878e450', B='a634b554-2e16-42e9-b2b9-651c3edd18d2'), kbps=1100, gain=1.2, cuts=[
        ('A', 0, 1.7, 2.2), ('A', 1.7, 4.0, 1), ('B', 0, 0.8, 1), ('B', 0.8, 1.4, 1.5), ('B', 1.4, 3.0, 1), ('B', 3.0, 4.0, 1.4)]),
    'gale': dict(assets=dict(A='23f6a928-0b5b-4c0c-a208-a76897286d46', B='eec86867-c8c0-4873-a85c-b7f3e56e4982'), kbps=1000, cuts=[
        ('A', 0, 1.5, 2), ('A', 1.5, 4.0, 1), ('B', 0.3, 4.0, 1)]),
    'mist': dict(assets=dict(A='ba0092e5-6784-4390-beb9-bacc8b054945', B='e2998b87-d781-40d9-ad9d-d4749f158260'), kbps=1000, cuts=[
        ('A', 0, 1.4, 1.8), ('A', 1.4, 4.0, 1), ('B', 0, 0.9, 1), ('B', 0.9, 1.4, 1.5), ('B', 1.4, 3.2, 1), ('B', 3.2, 4.0, 1.4)]),
}


def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-vf', f'fps={FPS},scale={SIZE}:{SIZE}:flags=lanczos', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], check=True, capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, SIZE, SIZE, 3)


def cut(frames, start, end, speed):
    """截一段：两头都对齐到整帧；1 倍速原样拿，变速的取相邻两帧按远近叠一下。"""
    a, b = round(start * FPS), min(round(end * FPS), len(frames) - 1)
    if speed == 1:
        return frames[a:b].astype(np.float32)
    at = a + np.arange(max(1, round((b - a) / speed))) * speed
    lo = np.floor(at).astype(int)
    hi = np.minimum(lo + 1, len(frames) - 1)
    k = (at - lo)[:, None, None, None].astype(np.float32)
    return frames[lo] * (1 - k) + frames[hi] * k


def join(a, b, n):
    """b 的头 n 帧和 a 的尾 n 帧叠化。"""
    if n <= 0:
        return np.concatenate([a, b])
    k = (np.arange(1, n + 1) / (n + 1))[:, None, None, None].astype(np.float32)
    return np.concatenate([a[:-n], a[-n:] * (1 - k) + b[:n] * k, b[n:]])


def build(name, src):
    info = CLIPS[name]
    takes = {key: decode(src / f'{name}-{key}.mp4') for key in {c[0] for c in info['cuts']}}
    out = None
    last = None
    for key, start, end, speed in info['cuts']:
        part = cut(takes[key], start, end, speed)
        out = part if out is None else join(out, part, 4 if key != last else 0)
        last = key
    # 首尾：最后 8 帧慢慢叠到第一帧
    k = (np.arange(1, 9) / 9)[:, None, None, None].astype(np.float32)
    out[-8:] = out[-8:] * (1 - k) + out[:1] * k
    return np.clip(out * info.get('gain', 1) + 0.5, 0, 255).astype(np.uint8)


def encode(frames, path, kbps):
    with tempfile.TemporaryDirectory() as tmp:
        for step in (1, 2):
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{SIZE}x{SIZE}', '-r', str(FPS), '-i', '-',
                            '-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
                            '-c:v', 'libvpx-vp9', '-b:v', f'{kbps}k', '-maxrate', f'{kbps * 2}k', '-bufsize', f'{kbps * 3}k', '-row-mt', '1', '-tile-columns', '1', '-threads', '6',
                            '-g', '240', '-auto-alt-ref', '1', '-lag-in-frames', '25', '-deadline', 'good', '-cpu-used', '4' if step == 1 else '1',
                            '-pass', str(step), '-passlogfile', str(Path(tmp) / 'log'), '-an', *(['-f', 'null', '-'] if step == 1 else [str(path)])],
                           input=frames.tobytes(), check=True)
    if path.stat().st_size > LIMIT:
        raise SystemExit(f'{path.name} 超过 {LIMIT} 字节，把 kbps 调小')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    source = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parent.parent / 'art'
    out.mkdir(parents=True, exist_ok=True)
    for cls in sys.argv[3:] or CLIPS:
        frames = build(cls, source)
        target = out / f'pv-{cls}.webm'
        encode(frames, target, CLIPS[cls]['kbps'])
        seam = np.abs(frames[-1].astype(int) - frames[0].astype(int)).mean()
        print(f'{cls}：{len(frames)} 帧 / {len(frames) / FPS:.2f} 秒，{target.stat().st_size // 1024} KB，首尾差 {seam:.2f}')

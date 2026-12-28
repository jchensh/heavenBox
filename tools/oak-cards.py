#!/usr/bin/env python3
"""
橡树树冠换成“枝叶卡片”（样片，2026-12-28）。

读 古林套件 glb，把指定节点（默认 oak_a oak_b oak_c）里用 forest_leaf 材质的那一部分（一大堆平板叶片）
换成同样三角形数的小方片，每片以后贴一枝镂空的枝叶（图案见 assets/game/leaf-spray-texture.ts，着色见 assets/materials/tree-fade.wgsl）。
树干、别的节点、贴图一个字节都不动；新数据接在文件末尾。

每片怎么摆：在原来的叶片表面上按面积随机取一点当枝梢，往树冠那一团的中心拉回去一截当枝根；片子大体朝天（镜头是俯视的）再带一点随机倾斜。
所以新树冠的轮廓跟原来的一样，不会更高也不会更宽。
写进每个顶点的东西：位置；法线 = 从树冠中心朝外（整棵树受光像一个团）；贴图坐标 = 图案里的哪一格；
顶点色 = 枝根暗枝梢亮，透明度 0.5 是记号，着色器靠它认出“这是枝叶卡片”。

用法：python tools/oak-cards.py <原 glb> <新 glb> [节点名…]
同样的输入得到同样的字节（随机数种子固定）。
"""
import json
import math
import random
import struct
import sys

LEAF_MATERIAL = 'forest_leaf'
SEED = 4100


def read_glb(path):
    data = open(path, 'rb').read()
    magic, version, _ = struct.unpack_from('<III', data, 0)
    assert magic == 0x46546C67 and version == 2, '不是 glb 2.0'
    json_len, json_type = struct.unpack_from('<II', data, 12)
    assert json_type == 0x4E4F534A
    doc = json.loads(data[20:20 + json_len])
    at = 20 + json_len
    bin_len, bin_type = struct.unpack_from('<II', data, at)
    assert bin_type == 0x004E4942
    return doc, bytearray(data[at + 8:at + 8 + bin_len])


def write_glb(path, doc, blob):
    text = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    text += b' ' * (-len(text) % 4)
    blob = bytes(blob) + b'\0' * (-len(blob) % 4)
    total = 12 + 8 + len(text) + 8 + len(blob)
    with open(path, 'wb') as out:
        out.write(struct.pack('<III', 0x46546C67, 2, total))
        out.write(struct.pack('<II', len(text), 0x4E4F534A))
        out.write(text)
        out.write(struct.pack('<II', len(blob), 0x004E4942))
        out.write(blob)


def read_accessor(doc, blob, index):
    acc = doc['accessors'][index]
    view = doc['bufferViews'][acc['bufferView']]
    width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[acc['type']]
    fmt, size = {5126: ('f', 4), 5123: ('H', 2), 5125: ('I', 4), 5121: ('B', 1)}[acc['componentType']]
    stride = view.get('byteStride', width * size)
    start = view.get('byteOffset', 0) + acc.get('byteOffset', 0)
    rows = [struct.unpack_from('<' + fmt * width, blob, start + i * stride) for i in range(acc['count'])]
    return [r[0] for r in rows] if width == 1 else rows


def add_accessor(doc, blob, rows, kind, component, target=None, bounds=False):
    width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[kind]
    fmt = {5126: 'f', 5123: 'H', 5125: 'I'}[component]
    blob.extend(b'\0' * (-len(blob) % 4))
    offset = len(blob)
    flat = rows if width == 1 else [v for row in rows for v in row]
    blob.extend(struct.pack('<%d%s' % (len(flat), fmt), *flat))
    view = {'buffer': 0, 'byteOffset': offset, 'byteLength': len(blob) - offset}
    if target is not None:
        view['target'] = target
    doc['bufferViews'].append(view)
    acc = {'bufferView': len(doc['bufferViews']) - 1, 'componentType': component, 'count': len(rows), 'type': kind}
    if bounds:
        acc['min'] = [min(struct.unpack('<f', struct.pack('<f', r[i]))[0] for r in rows) for i in range(width)]
        acc['max'] = [max(struct.unpack('<f', struct.pack('<f', r[i]))[0] for r in rows) for i in range(width)]
    doc['accessors'].append(acc)
    return len(doc['accessors']) - 1


def sub(a, b): return (a[0] - b[0], a[1] - b[1], a[2] - b[2])
def add(a, b): return (a[0] + b[0], a[1] + b[1], a[2] + b[2])
def mul(a, k): return (a[0] * k, a[1] * k, a[2] * k)
def dot(a, b): return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
def cross(a, b): return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
def length(a): return math.sqrt(dot(a, a))


def unit(a, fallback=(0.0, 1.0, 0.0)):
    n = length(a)
    return mul(a, 1.0 / n) if n > 1e-6 else fallback


def base_color_image(doc, blob, material):
    """读出这个材质的底色贴图（Pillow 图像）。"""
    import io
    from PIL import Image
    tex = doc['textures'][material['pbrMetallicRoughness']['baseColorTexture']['index']]
    view = doc['bufferViews'][doc['images'][tex['source']]['bufferView']]
    start = view.get('byteOffset', 0)
    return Image.open(io.BytesIO(bytes(blob[start:start + view['byteLength']]))).convert('RGB')


def is_leaf(image, uvs):
    """这个三角形在贴图上是不是绿的（三个角和中心各看一眼，过半是绿的就算叶子）。棕的是枝干，留着不动。"""
    w, h = image.size
    points = list(uvs) + [tuple(sum(u[k] for u in uvs) / 3 for k in range(2))]
    green = 0
    for u, v in points:
        r, g, b = image.getpixel((min(w - 1, max(0, int((u % 1.0) * w))), min(h - 1, max(0, int((v % 1.0) * h)))))
        if g > r * 1.04 and g > b * 1.15:
            green += 1
    return green * 2 > len(points)


def lumps_of(tris):
    """按“有没有共用顶点”把叶片三角形分成一团一团（并查集）。太小的团并进最近的大团由调用方处理。"""
    parent = {}

    def find(x):
        while parent.setdefault(x, x) != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    for a, b, c in tris:
        ra, rb, rc = find(a), find(b), find(c)
        parent[rb] = ra
        parent[rc] = ra
    groups = {}
    for i, t in enumerate(tris):
        groups.setdefault(find(t[0]), []).append(i)
    return list(groups.values())


def dress(doc, blob, node_name, rnd):
    node = next(n for n in doc['nodes'] if n.get('name') == node_name)
    mesh = doc['meshes'][node['mesh']]
    prim = next(p for p in mesh['primitives'] if doc['materials'][p['material']]['name'] == LEAF_MATERIAL)
    pos = read_accessor(doc, blob, prim['attributes']['POSITION'])
    idx = read_accessor(doc, blob, prim['indices'])
    every = [tuple(idx[i:i + 3]) for i in range(0, len(idx), 3)]
    # 这一部分里混着上半截树干和粗枝（建模时按贴图块分的，不是按“是不是叶子”分的）：棕色的三角形挪到树干那一部分去，原样留着。
    uv = read_accessor(doc, blob, prim['attributes']['TEXCOORD_0'])
    image = base_color_image(doc, blob, doc['materials'][prim['material']])
    tris = [t for t in every if is_leaf(image, [uv[i] for i in t])]
    wood = [t for t in every if not is_leaf(image, [uv[i] for i in t])]
    trunk = next(p for p in mesh['primitives'] if p is not prim)
    # 两部分各存了一份顶点，内容必须一模一样，编号才能直接挪过去。
    assert all(read_accessor(doc, blob, trunk['attributes'][k]) == read_accessor(doc, blob, prim['attributes'][k]) for k in ('POSITION', 'TEXCOORD_0')), '树干和树冠不是同一批顶点，挪不过去'
    kept = read_accessor(doc, blob, trunk['indices']) + [i for t in wood for i in t]
    trunk['indices'] = add_accessor(doc, blob, kept, 'SCALAR', 5123 if max(kept) < 65535 else 5125, 34963)
    used = sorted({i for t in tris for i in t})
    lo = [min(pos[i][k] for i in used) for k in range(3)]
    hi = [max(pos[i][k] for i in used) for k in range(3)]
    crown = tuple((lo[k] + hi[k]) / 2 for k in range(3))
    crown_r = max(hi[0] - lo[0], hi[2] - lo[2]) / 2

    # 每个三角形属于哪一团、那一团的中心在哪（小于 12 个三角形的碎团算到整棵树冠的中心上）。
    centre_of = {}
    for group in lumps_of(tris):
        pts = [pos[i] for t in group for i in tris[t]]
        c = tuple(sum(p[k] for p in pts) / len(pts) for k in range(3)) if len(group) >= 12 else crown
        for t in group:
            centre_of[t] = c

    areas = [length(cross(sub(pos[b], pos[a]), sub(pos[c], pos[a]))) / 2 for a, b, c in tris]
    total = sum(areas)
    cards = len(tris) // 2
    P, N, T4, UV, COL, IDX = [], [], [], [], [], []
    clamp = lambda p: tuple(min(hi[k], max(lo[k], p[k])) for k in range(3))
    for _ in range(cards):
        # 按面积挑一个三角形，在上面随机取一点当枝梢。
        pick, t = rnd.random() * total, 0
        while t < len(tris) - 1 and pick > areas[t]:
            pick -= areas[t]
            t += 1
        a, b, c = (pos[i] for i in tris[t])
        u, v = rnd.random(), rnd.random()
        if u + v > 1:
            u, v = 1 - u, 1 - v
        tip = add(a, add(mul(sub(b, a), u), mul(sub(c, a), v)))
        centre = centre_of[t]
        back = 0.45 + rnd.random() * 0.3
        base = add(tip, mul(sub(centre, tip), back))
        d = sub(tip, base)
        # 太短的枝补到够长：一枝至少 0.7 米，不然叶子比像素还小。
        long = min(1.9, max(0.75, length(d) * 1.2)) * (0.9 + rnd.random() * 0.35)
        d = unit(d, unit(sub(tip, crown)))
        out = unit((tip[0] - crown[0], 0.0, tip[2] - crown[2]), (1.0, 0.0, 0.0))
        jitter = (rnd.random() - 0.5, rnd.random() - 0.5, rnd.random() - 0.5)
        n = unit(add((0.0, 0.9, 0.0), add(mul(jitter, 1.3), mul(out, 0.25))))
        s = sub(d, mul(n, dot(d, n)))
        s = unit(s, out)
        # 枝梢往上翘一点：枝条都是往外、往上长的。
        s = unit(add(s, (0.0, 0.12, 0.0)))
        side = unit(cross(s, n))
        half = long * 0.5
        root = sub(tip, mul(s, long * 0.85))
        corners = [add(root, mul(side, -half)), add(root, mul(side, half)), add(add(root, mul(s, long)), mul(side, half)), add(add(root, mul(s, long)), mul(side, -half))]
        cell = 0.5 if rnd.random() < 0.3 else 0.0
        flip = rnd.random() < 0.5
        height = (tip[1] - lo[1]) / max(0.1, hi[1] - lo[1])
        outer = min(1.0, length(sub(tip, crown)) / max(0.1, crown_r))
        shade = 0.62 + 0.38 * min(1.0, max(0.0, 0.55 * height + 0.55 * outer))
        first = len(P)
        for k, corner in enumerate(corners):
            p = clamp(corner)
            P.append(p)
            N.append(unit(add(sub(p, crown), (0.0, 0.35 * crown_r, 0.0))))
            T4.append((side[0], side[1], side[2], 1.0))
            left = k in (0, 3)
            x = (0.015 if left != flip else 0.985)
            UV.append((cell + 0.5 * x, 0.5 * (0.005 if k < 2 else 0.985)))
            tone = shade * (0.6 if k < 2 else 1.0)
            COL.append((tone, tone, tone, 0.5))
        IDX += [first, first + 1, first + 2, first, first + 2, first + 3]

    prim['attributes'] = {
        'POSITION': add_accessor(doc, blob, P, 'VEC3', 5126, 34962, bounds=True),
        'NORMAL': add_accessor(doc, blob, N, 'VEC3', 5126, 34962),
        'TANGENT': add_accessor(doc, blob, T4, 'VEC4', 5126, 34962),
        'TEXCOORD_0': add_accessor(doc, blob, UV, 'VEC2', 5126, 34962),
        'COLOR_0': add_accessor(doc, blob, COL, 'VEC4', 5126, 34962),
    }
    prim['indices'] = add_accessor(doc, blob, IDX, 'SCALAR', 5123, 34963)
    return {'node': node_name, 'woodKept': len(wood), 'leafTriangles': len(tris), 'cards': cards, 'newTriangles': len(IDX) // 3,
            'crown': [round(x, 2) for x in crown], 'radius': round(crown_r, 2), 'low': round(lo[1], 2), 'high': round(hi[1], 2)}


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    source, target = sys.argv[1], sys.argv[2]
    names = sys.argv[3:] or ['oak_a', 'oak_b', 'oak_c']
    doc, blob = read_glb(source)
    rnd = random.Random(SEED)
    report = [dress(doc, blob, name, rnd) for name in names]
    doc['buffers'][0]['byteLength'] = len(blob) + (-len(blob) % 4)
    write_glb(target, doc, blob)
    print(json.dumps(report, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())

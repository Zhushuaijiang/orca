# -*- coding: utf-8 -*-
"""把 151 壳对照验证的截图裁剪、遮罩患者信息后拼成证据图（只输出遮罩后的图）。"""
import os
import sys
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.path.join(HERE, '..', 'e2e', 'shots')
EVIDENCE = os.path.join(HERE, '..', 'e2e', 'evidence')

def font(size):
    for name in ('/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc', '/System/Library/Fonts/STHeiti Medium.ttc'):
        if os.path.exists(name):
            try:
                return ImageFont.truetype(name, size)
            except Exception:
                pass
    return ImageFont.load_default()

F = font(18)
FS = font(14)
W = 1000

def masked(src, box, masks):
    im = Image.open(os.path.join(SHOTS, src)).convert('RGB').crop(box)
    d = ImageDraw.Draw(im)
    for (x1, y1, x2, y2) in masks:
        d.rectangle([x1 - box[0], y1 - box[1], x2 - box[0], y2 - box[1]], fill=(32, 33, 36))
    return im

LIST_BOX = (10, 136, 890, 228)
LIST_MASKS = [(98, 168, 418, 228)]                    # 卡号、证书编号、患者姓名
DOC_BOX = (895, 150, 1620, 520)
DOC_MASKS_BASE = [                                    # 旧包截图：正文行距与修复包截图不同，各自标注
    (925, 196, 1300, 258),                             # 模板页眉（院名、院徽）
    (972, 373, 1002, 416), (1072, 373, 1118, 395), (972, 395, 1030, 416),   # 姓名（与输入同格，只遮姓名本身）
    (1248, 373, 1302, 394),                            # 年龄
    (1022, 428, 1618, 452),                            # 单位或地址
    (1570, 373, 1618, 418),                            # 门诊号
    (1022, 460, 1200, 484),                            # 诊断
]
DOC_MASKS_FIX = [
    (925, 196, 1300, 258),
    (972, 375, 1046, 398),
    (1248, 375, 1302, 394),
    (1022, 409, 1618, 431),
    (1570, 375, 1618, 394),
    (1022, 440, 1200, 464),
]
BTN_BOX = (895, 920, 1620, 964)

def panel(title, note, cells):
    ims = []
    h = 34
    for im in cells:
        scale = (W - 20) / im.width
        ims.append(im.resize((W - 20, int(im.height * scale)), Image.LANCZOS))
        h += ims[-1].height + 8
    h += 26
    out = Image.new('RGB', (W, h), (245, 246, 248))
    d = ImageDraw.Draw(out)
    d.rectangle([0, 0, W, 30], fill=(37, 99, 235))
    d.text((10, 4), title, fill='white', font=F)
    y = 38
    for im in ims:
        out.paste(im, (10, y)); y += im.height + 8
    d.rectangle([10, y, W - 10, y + 22], fill=(255, 244, 214))
    d.text((16, y + 2), note, fill=(120, 60, 0), font=FS)
    return out

def sheet(panels, name):
    H = sum(p.height for p in panels) + 12 * (len(panels) - 1)
    out = Image.new('RGB', (W, H), (200, 202, 206))
    y = 0
    for p in panels:
        out.paste(p, (0, y)); y += p.height + 12
    path = os.path.join(EVIDENCE, name)
    for q in (60, 52, 46, 40, 34, 28):
        out.save(path, quality=q, optimize=True)
        if os.path.getsize(path) <= 64000:
            break
    print(name, out.size, 'quality', q, os.path.getsize(path))

OLD = 'R-base-2-after-permission.png'
FIX = 'R-fix-2-after-permission.png'
PRE = 'R-fix-1-before-permission.png'

sheet([
    panel('旧包 8b568381e：三级权限已返回「无权限」之后',
          '完成、删除已置灰，但模板仍可输入：未保存的输入留在正文（姓名栏内的 PROBE）并进入打印稿，即重开评论所述现象',
          [masked(OLD, LIST_BOX, LIST_MASKS), masked(OLD, DOC_BOX, DOC_MASKS_BASE), masked(OLD, BTN_BOX, [])]),
], 'DFHIS-33201-reopen-1-old-build.jpg')

sheet([
    panel('修复包 hotfix-DFHIS-33201：三级权限返回「无权限」之后',
          '同一份证明只读：正文 26 个位置逐个打字均未进入正文，完成/删除置灰，打印可用，打印稿与打字前一致',
          [masked(FIX, LIST_BOX, LIST_MASKS), masked(FIX, DOC_BOX, DOC_MASKS_FIX), masked(FIX, BTN_BOX, [])]),
    panel('修复包 hotfix-DFHIS-33201：三级权限尚未返回期间（接口响应被扣住约 14 秒）',
          '整页不可操作：证明列表与编辑器不出现，新增/完成/审签/打印/删除全部置灰',
          [masked(PRE, (10, 136, 1620, 600), []), masked(PRE, BTN_BOX, [])]),
], 'DFHIS-33201-reopen-2-fixed-build.jpg')

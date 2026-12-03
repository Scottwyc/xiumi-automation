# 生成 examples/images 下的占位图（纯色渐变 + 编号），避免仓库里放真人照片。
# 需要 Pillow：pip install pillow
from PIL import Image, ImageDraw, ImageFont
import os

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "images")
os.makedirs(OUT, exist_ok=True)

FONT = r"C:\Windows\Fonts\msyh.ttc"
if not os.path.exists(FONT):
    FONT = None


def make(name, size, c1, c2, label):
    w, h = size
    img = Image.new("RGB", size)
    d = ImageDraw.Draw(img)
    for y in range(h):
        t = y / max(1, h - 1)
        d.line([(0, y), (w, y)], fill=(
            int(c1[0] + (c2[0] - c1[0]) * t),
            int(c1[1] + (c2[1] - c1[1]) * t),
            int(c1[2] + (c2[2] - c1[2]) * t),
        ))
    font = ImageFont.truetype(FONT, int(min(w, h) * 0.11)) if FONT else ImageFont.load_default()
    box = d.textbbox((0, 0), label, font=font)
    d.text(((w - (box[2] - box[0])) / 2, (h - (box[3] - box[1])) / 2 - box[1]), label,
           font=font, fill=(255, 255, 255))
    img.save(os.path.join(OUT, name), quality=88)
    print("wrote", name, size)


make("cover.jpg", (1080, 620), (66, 137, 239), (36, 96, 190), "示例封面图")
make("match-1.jpg", (1080, 720), (84, 160, 120), (40, 110, 80), "示例现场图 1")
make("match-2.jpg", (700, 500), (230, 150, 90), (190, 100, 60), "示例现场图 2")
make("match-3.jpg", (700, 500), (120, 130, 200), (70, 80, 150), "示例现场图 3")

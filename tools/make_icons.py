"""Draw the app icon (neon highway + gem) at 512 and scale to 192/180."""
import math, os
from PIL import Image, ImageDraw, ImageFilter
S = 512
im = Image.new('RGB', (S, S), (11, 3, 32))
d = ImageDraw.Draw(im)
for y in range(S):                       # background gradient
    f = y / S
    d.line([(0, y), (S, y)], fill=(int(40 + 60 * (1 - abs(f - .35) * 2)), 6, int(60 + 40 * f)))
glow = Image.new('RGB', (S, S), 0)
g = ImageDraw.Draw(glow)
top, bot = 70, 470
def x(u, y):                              # highway edges in perspective
    s = (y - top) / (bot - top)
    w = 70 + (230 - 70) * s
    return 256 + u * w
g.polygon([(x(-1, top), top), (x(1, top), top), (x(1, bot), bot), (x(-1, bot), bot)], fill=(40, 20, 70))
for u in (-1, 1):
    g.line([(x(u, top), top), (x(u, bot), bot)], fill=(255, 60, 180), width=12)
for y in (150, 240, 340):
    g.line([(x(-1, y), y), (x(1, y), y)], fill=(160, 120, 220), width=3)
cols = [(43, 234, 82), (255, 45, 68), (255, 224, 46), (47, 141, 255), (255, 138, 28)]
for i, c in enumerate(cols):
    u = -1 + (2 * i + 1) / 5
    cx, cy = x(u, 420), 420
    g.ellipse([cx - 34, cy - 16, cx + 34, cy + 16], outline=c, width=7)
for (i, y) in ((1, 200), (3, 290), (2, 360)):
    u = -1 + (2 * i + 1) / 5
    s = (y - top) / (bot - top); w = 26 + 22 * s
    cx = x(u, y)
    g.ellipse([cx - w, y - w * .5, cx + w, y + w * .5], fill=cols[i], outline=(230, 230, 240), width=4)
blur = glow.filter(ImageFilter.GaussianBlur(14))
im = Image.blend(im, blur, 0.6)
im.paste(glow, mask=glow.convert('L').point(lambda v: 255 if v > 30 else 0))
os.makedirs('img', exist_ok=True)
for n in (512, 192, 180):
    im.resize((n, n), Image.LANCZOS).save(f'img/icon-{n}.png', optimize=True)

"""Generate the extension's PNG icons with the standard library only (no dependencies).

The mark is the design system's thread: a vertical line with three ticks. The part above the
current (long) tick is solid, the part after it is faded, as in the panel.
"""
import os, struct, zlib, sys

BG = (61, 79, 214)       # cobalt, DESIGN.md colors.primary
FG = (255, 255, 255)

def rounded(u, v, x0, y0, x1, y1, r):
    if not (x0 <= u <= x1 and y0 <= v <= y1): return False
    cx = min(max(u, x0 + r), x1 - r); cy = min(max(v, y0 + r), y1 - r)
    return (u - cx) ** 2 + (v - cy) ** 2 <= r * r

def sample(u, v):
    """Returns (rgb, alpha) for a point in the unit square."""
    if not rounded(u, v, 0, 0, 1, 1, 0.23): return None, 0.0
    ink = None
    # ticks: (centre y, half length, half thickness, opacity)
    for y, hl, ht, a in ((0.27, 0.12, 0.034, 1.0), (0.50, 0.25, 0.062, 1.0), (0.73, 0.16, 0.034, 0.5)):
        if rounded(u, v, 0.5 - hl, y - ht, 0.5 + hl, y + ht, ht): ink = a
    if ink is None and rounded(u, v, 0.482, 0.15, 0.518, 0.85, 0.018):
        ink = 1.0 if v <= 0.5 else 0.5
    if ink is None: return BG, 1.0
    return tuple(round(BG[i] * (1 - ink) + FG[i] * ink) for i in range(3)), 1.0

def render(size, ss=8):
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            r = g = b = a = 0.0
            for sy in range(ss):
                for sx in range(ss):
                    c, al = sample((px + (sx + .5) / ss) / size, (py + (sy + .5) / ss) / size)
                    if al:
                        r += c[0]; g += c[1]; b += c[2]; a += 1
            n = ss * ss
            row += bytes([round(r / a), round(g / a), round(b / a), round(255 * a / n)]) if a else bytes(4)
        rows.append(bytes(row))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(b''.join(rows), 9)) + chunk(b'IEND', b''))

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
for s in (16, 32, 48, 128):
    with open(os.path.join(out, f'icon{s}.png'), 'wb') as f: f.write(render(s))
print('ok')

"""OKLCH design tokens -> sRGB hex, with WCAG contrast checks. Source of truth for the V1 palette."""
import math, json

def oklch_to_srgb(L, C, h):
    a, b = C * math.cos(math.radians(h)), C * math.sin(math.radians(h))
    l_ = L + 0.3963377774 * a + 0.2158037573 * b
    m_ = L - 0.1055613458 * a - 0.0638541728 * b
    s_ = L - 0.0894841775 * a - 1.2914855480 * b
    l, m, s = l_ ** 3, m_ ** 3, s_ ** 3
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    return r, g, bl

def in_gamut(rgb): return all(-0.0005 <= c <= 1.0005 for c in rgb)

def fit(L, C, h):
    """Reduce chroma until the colour is inside sRGB."""
    c = C
    while c > 0 and not in_gamut(oklch_to_srgb(L, c, h)):
        c -= 0.002
    return L, max(c, 0), h

def enc(c):
    c = min(max(c, 0), 1)
    return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055

def hexof(L, C, h):
    L, C, h = fit(L, C, h)
    return "#%02X%02X%02X" % tuple(round(enc(c) * 255) for c in oklch_to_srgb(L, C, h)), round(C, 3)

def lum(hx):
    v = [int(hx[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    v = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in v]
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]

def contrast(a, b):
    x, y = sorted((lum(a), lum(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)

NAVY, GILT = 262, 84
B0, V0, IMP = 245, 45, 168          # Okabe-Ito blue, vermillion, bluish green, re-expressed in OKLCH
T = {
 "light": {
  "bg": (0.985, 0.004, 255), "surface": (0.962, 0.007, 258), "raised": (1.0, 0, 0),
  "hair": (0.905, 0.012, 260), "hair-strong": (0.82, 0.018, 260), "control": (0.635, 0.026, NAVY),
  "ink": (0.215, 0.04, NAVY), "ink-2": (0.43, 0.035, NAVY), "ink-3": (0.535, 0.03, NAVY),
  "gilt": (0.70, 0.115, GILT), "gilt-ink": (0.50, 0.095, 80),
  "b0": (0.52, 0.135, B0), "v0": (0.56, 0.165, V0), "implied": (0.53, 0.115, IMP),
  "real": (0.215, 0.04, NAVY), "alert": (0.50, 0.17, 18),
 },
 "dark": {
  "bg": (0.165, 0.030, NAVY), "surface": (0.205, 0.034, NAVY), "raised": (0.245, 0.036, NAVY),
  "hair": (0.325, 0.034, NAVY), "hair-strong": (0.42, 0.034, NAVY), "control": (0.56, 0.032, NAVY),
  "ink": (0.955, 0.008, 255), "ink-2": (0.77, 0.022, 258), "ink-3": (0.63, 0.028, 260),
  "gilt": (0.79, 0.115, GILT), "gilt-ink": (0.82, 0.105, GILT),
  "b0": (0.74, 0.125, B0), "v0": (0.74, 0.15, V0), "implied": (0.78, 0.125, IMP),
  "real": (0.985, 0.004, 255), "alert": (0.74, 0.15, 18),
 },
}
# Sequential ramp for the implied-move heatmap (single hue, lightness-led, 5 steps from low to high).
RAMP = {
 "light": [(0.94, 0.025, IMP), (0.84, 0.055, IMP), (0.72, 0.085, IMP), (0.58, 0.105, IMP), (0.44, 0.095, IMP)],
 "dark":  [(0.27, 0.035, IMP), (0.39, 0.065, IMP), (0.53, 0.095, IMP), (0.68, 0.12, IMP), (0.84, 0.125, IMP)],
}
out = {}
for theme, toks in T.items():
    out[theme] = {}
    bg = hexof(*toks["bg"])[0]; sf = hexof(*toks["surface"])[0]
    print(f"\n{theme}")
    for name, (L, C, h) in toks.items():
        hx, c = hexof(L, C, h)
        out[theme][name] = {"oklch": f"oklch({L} {c} {h})", "hex": hx}
        print(f"  {name:12s} {hx}  oklch({L} {c} {h})   on bg {contrast(hx, bg):5.2f}  on surface {contrast(hx, sf):5.2f}")
for theme, steps in RAMP.items():
    print(f"\n{theme} ramp")
    for i, (L, C, h) in enumerate(steps):
        hx, c = hexof(L, C, h)
        out[theme][f"seq-{i}"] = {"oklch": f"oklch({L} {c} {h})", "hex": hx}
        print(f"  seq-{i}  {hx}")
json.dump(out, open("design/book/palette.json", "w"), indent=1)

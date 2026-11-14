"""Implied-move surface: builds the terrain from grid.json and renders the design-book plates.

Run (Blender 5.2, headless), from anywhere:
  /Applications/Blender.app/Contents/MacOS/Blender -b -P build_surface.py -- [options]

  --what all|dark|light|top|export   which outputs to make (default all)
  --variant fins|sheet               one fin per ticker (default), or a continuous sheet
  --preview                          small, fast renders into ./preview/ instead of the plates
  --samples N                        Cycles samples (default 256; preview 48)

Geometry (data-true, nothing decorative):
  x  time: the sessions in grid.json, SESSION_PITCH units apart; between sessions each ticker's
     profile is a monotone cubic (Fritsch-Carlson), which never overshoots the two values it joins
  y  tickers in grid.json order, ROW_PITCH apart (reported names in front, by report date; then the
     upcoming reporters; then everyone else, calmest at the back)
  z  h_norm * Z_SCALE: implied move per trading day, linear, zero-based
Each observed (ticker, session) value carries a small light tick on the fin's crest; a span that
had to be bridged across a missing cell has no tick and is drawn greyed, so interpolation is visible.
Colour is a lightness-led single-hue ramp on height (OKLab interpolation), baked into vertex colours
so the same mesh exports to glTF.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

HERE = Path(__file__).resolve().parent
ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name: str, default=None, flag=False):
    if flag:
        return name in ARGV
    return ARGV[ARGV.index(name) + 1] if name in ARGV else default


WHAT = arg("--what", "all")
VARIANT = arg("--variant", "fins")
PREVIEW = arg("--preview", flag=True)
SAMPLES = int(arg("--samples", 48 if PREVIEW else 256))

# ------------------------------------------------------------------------------------------ layout
SESSION_PITCH = float(arg("--xpitch", 2.3))   # x units between sessions
ROW_PITCH = float(arg("--ypitch", 0.14))       # y units between tickers
FIN = float(arg("--fin", 0.34))               # fin thickness as a share of the row pitch
Z_SCALE = float(arg("--zscale", 24.0))        # z units per 1.0 of h_norm (1 percentage point a day = 0.24 units)
Z_MIN = 0.012             # a ticker with no data still draws as a floor-level line
SUB = 16                  # curve samples per session interval
V_LEVELS = 6              # vertical subdivisions of a fin wall (for the colour gradient)
# Wall colour: ramp position = FACE_TOP * (z / z_ref), by the height of each point.
# Crest colour: ramp position = floor + (1 - floor) * (z / z_ref) ** CREST_GAMMA, so even the calmest
# ticker draws a visible line and the peaks sit at the end of the ramp. On the dark stage the crests
# are the light lines; on the light stage they are the dark lines over pale walls.
FACE_TOPS = {"dark": 0.78, "light": 1.0}
CREST_FLOORS = {"dark": 0.20, "light": 0.74}
FACE_TOP, CREST_FLOOR = FACE_TOPS["dark"], CREST_FLOORS["dark"]
CREST_GAMMA = 0.7
GROUP_GAP = 4             # empty rows between the three ticker groups
FRONT = arg("--front", "reporters")   # "calm": grid row 0 (first reporter) at the back; "reporters": at the front

STAGE = {"dark": "#0B1220", "light": "#F4F6F9"}
RAMP = {
    "dark": [(0.00, "#102A36"), (0.22, "#12504F"), (0.50, "#1A8F78"), (0.78, "#2FC79D"), (1.00, "#A6F2D8")],
    "light": [(0.00, "#D3E4E0"), (0.25, "#A5D2C5"), (0.55, "#4FAE98"), (0.80, "#1F8A72"), (1.00, "#0B6B55")],
}
TICK_LIFT = {"dark": 0.16, "light": -0.16}
LINE = {"dark": "#22304A", "light": "#C9D2DE"}
AMBIENT = {"dark": 0.20, "light": 0.62}
KEY_ENERGY = {"dark": 3.6, "light": 1.25}


# ------------------------------------------------------------------------------------------ colour
def srgb_to_lin(c):
    c = np.asarray(c, dtype=float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def hex_lin(h: str) -> np.ndarray:
    h = h.lstrip("#")
    return srgb_to_lin([int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)])


def lin_to_oklab(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    l = np.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    m = np.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    s = np.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return np.stack([0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
                     1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
                     0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s], axis=-1)


def oklab_to_lin(lab):
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    return np.clip(np.stack([4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
                             -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
                             -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s], axis=-1), 0, 1)


def ramp_colors(t: np.ndarray, theme: str) -> np.ndarray:
    """Linear RGB for ramp positions t in [0, 1], interpolated in OKLab."""
    stops = RAMP[theme]
    pos = np.array([p for p, _ in stops])
    lab = lin_to_oklab(np.array([hex_lin(h) for _, h in stops]))
    t = np.clip(t, 0, 1)
    out = np.stack([np.interp(t, pos, lab[:, k]) for k in range(3)], axis=-1)
    return oklab_to_lin(out)


# ------------------------------------------------------------------------------------------ data
def pchip(xs: np.ndarray, ys: np.ndarray, xq: np.ndarray) -> np.ndarray:
    """Monotone cubic interpolation (Fritsch-Carlson): passes through the points, never overshoots."""
    n = len(xs)
    if n == 1:
        return np.full_like(xq, ys[0], dtype=float)
    h = np.diff(xs)
    d = np.diff(ys) / h
    m = np.zeros(n)
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] > 0:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    idx = np.clip(np.searchsorted(xs, xq, side="right") - 1, 0, n - 2)
    t = (xq - xs[idx]) / h[idx]
    h00, h10 = 2 * t ** 3 - 3 * t ** 2 + 1, t ** 3 - 2 * t ** 2 + t
    h01, h11 = -2 * t ** 3 + 3 * t ** 2, t ** 3 - t ** 2
    return h00 * ys[idx] + h10 * h[idx] * m[idx] + h01 * ys[idx + 1] + h11 * h[idx] * m[idx + 1]


def load():
    g = json.loads((HERE / "grid.json").read_text())
    n_s = len(g["meta"]["sessions"])
    xs = np.arange(n_s) * SESSION_PITCH
    xq = np.linspace(0, xs[-1], (n_s - 1) * SUB + 1)
    rows = []
    y, prev_group = 0.0, None
    for t in g["tickers"]:
        if prev_group is not None and t["group"] != prev_group:
            y += GROUP_GAP * ROW_PITCH
        prev_group = t["group"]
        h = np.array([np.nan if v is None else v for v in t["h_norm"]], dtype=float)
        have = np.where(~np.isnan(h))[0]
        if len(have) == 0:
            z, est = np.full_like(xq, Z_MIN), np.ones_like(xq, dtype=bool)
        else:
            z = np.maximum(pchip(xs[have], h[have], np.clip(xq, xs[have[0]], xs[have[-1]])) * Z_SCALE, Z_MIN)
            # A sample is "estimated" when the session nearest to it has no value (its heatmap cell is empty).
            node = np.clip(np.round(xq / SESSION_PITCH).astype(int), 0, n_s - 1)
            est = np.isnan(h[node])
        rows.append({"ticker": t["ticker"], "group": t["group"], "y": y, "z": z, "est": est, "h": h})
        y += ROW_PITCH
    if FRONT == "calm":                                    # peaks at the back, like a mountain range
        top = rows[-1]["y"]
        for r in rows:
            r["y"] = top - r["y"]
        rows.sort(key=lambda r: r["y"])
    return g, xs, xq, rows


# ------------------------------------------------------------------------------------------ meshes
def fin_mesh(rows, xq, theme, z_ref):
    """One thin wall per ticker: front, back, crest and end caps, each with its own vertices."""
    verts, faces, cols, slots = [], [], [], []
    K = len(xq)
    th = ROW_PITCH * FIN / 2

    def colour(z, est, crest=False):
        t = np.clip(z / z_ref, 0, 1)
        t = CREST_FLOOR + (1 - CREST_FLOOR) * t ** CREST_GAMMA if crest else FACE_TOP * t
        c = ramp_colors(t, theme)
        if np.any(est):                                   # bridged spans: pulled toward a neutral grey
            lab = lin_to_oklab(c)
            lab[..., 1:] *= np.where(est, 0.2, 1.0)[..., None]
            lab[..., 0] = np.where(est, lab[..., 0] * 0.62 if theme == "dark" else lab[..., 0] * 0.3 + 0.64, lab[..., 0])
            c = oklab_to_lin(lab)
        return c

    for r in rows:
        z, est, y = r["z"], r["est"], r["y"]
        for side, yy in ((-1, y - th), (1, y + th)):       # front (-1) and back (+1) walls
            base = len(verts)
            for v in range(V_LEVELS + 1):
                f = v / V_LEVELS
                zz = z * f
                verts.extend(zip(xq, np.full(K, yy), zz))
                cols.extend(colour(zz, est))
            for v in range(V_LEVELS):
                for k in range(K - 1):
                    a, b = base + v * K + k, base + v * K + k + 1
                    c, d = b + K, a + K
                    faces.append((a, b, c, d) if side < 0 else (a, d, c, b))
                    slots.append(0)
        base = len(verts)                                    # crest
        verts.extend(zip(xq, np.full(K, y - th), z))
        verts.extend(zip(xq, np.full(K, y + th), z))
        crest = colour(z, est, crest=True)
        cols.extend(crest)
        cols.extend(crest)
        for k in range(K - 1):
            faces.append((base + k, base + k + 1, base + K + k + 1, base + K + k))
            slots.append(1)
        for k in (0, K - 1):                                 # end caps
            base = len(verts)
            verts.extend([(xq[k], y - th, 0), (xq[k], y + th, 0), (xq[k], y + th, z[k]), (xq[k], y - th, z[k])])
            cols.extend(colour(np.array([0, 0, z[k], z[k]]), np.full(4, est[k])))
            faces.append((base, base + 1, base + 2, base + 3) if k else (base, base + 3, base + 2, base + 1))
            slots.append(0)
    return verts, faces, np.array(cols), slots


def sheet_mesh(rows, xq, theme, z_ref):
    """The same profiles joined into one sheet (straight lines between neighbouring tickers)."""
    K = len(xq)
    verts, cols, faces = [], [], []
    for r in rows:
        verts.extend(zip(xq, np.full(K, r["y"]), r["z"]))
        cols.extend(ramp_colors(CREST_FLOOR * 0.5 + (1 - CREST_FLOOR * 0.5) * np.clip(r["z"] / z_ref, 0, 1) ** CREST_GAMMA, theme))
    for i in range(len(rows) - 1):
        for k in range(K - 1):
            a = i * K + k
            faces.append((a, a + 1, a + K + 1, a + K))
    return verts, faces, np.array(cols), None


def tick_mesh(rows, xs, theme, z_ref):
    """A short dash on the crest at every observed (ticker, session) value, a step lighter than the crest."""
    verts, faces, cols = [], [], []
    w, th, lift = 0.02, ROW_PITCH * FIN / 2 * 1.04, 0.003
    for r in rows:
        for j, x in enumerate(xs):
            if np.isnan(r["h"][j]):
                continue
            z = max(r["h"][j] * Z_SCALE, Z_MIN) + lift
            b = len(verts)
            verts.extend([(x - w, r["y"] - th, z), (x + w, r["y"] - th, z), (x + w, r["y"] + th, z), (x - w, r["y"] + th, z)])
            faces.append((b, b + 1, b + 2, b + 3))
            t = CREST_FLOOR + (1 - CREST_FLOOR) * min(z / z_ref, 1) ** CREST_GAMMA
            lab = lin_to_oklab(ramp_colors(np.array([min(t + 0.22, 1.0)]), theme))
            lab[..., 0] += TICK_LIFT[theme] * (0.35 + 0.65 * t)       # toward white (dark) or toward ink (light)
            lab[..., 1:] *= 0.7
            cols.extend(np.repeat(oklab_to_lin(lab), 4, axis=0))
    return verts, faces, np.array(cols)


def line_mesh(xs, y0, y1):
    """Hairlines on the floor at each session, running past the terrain front and back."""
    verts, faces = [], []
    w = 0.008
    for x in xs:
        b = len(verts)
        verts.extend([(x - w, y0, 0.002), (x + w, y0, 0.002), (x + w, y1, 0.002), (x - w, y1, 0.002)])
        faces.append((b, b + 1, b + 2, b + 3))
    return verts, faces


def new_object(name, verts, faces, cols=None, smooth=False, slots=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], faces)
    if slots is not None:
        me.polygons.foreach_set("material_index", slots)
    if cols is not None:
        ca = me.color_attributes.new(name="Col", type="FLOAT_COLOR", domain="POINT")
        rgba = np.concatenate([cols, np.ones((len(cols), 1))], axis=1).astype(np.float32)
        ca.data.foreach_set("color", rgba.ravel())
        me.color_attributes.active_color = ca
        me.color_attributes.render_color_index = 0
    if smooth:
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


# ------------------------------------------------------------------------------------------ materials
def mat_vertex(name, roughness, emission, flat=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    col = nt.nodes.new("ShaderNodeVertexColor")
    col.layer_name = "Col"
    if flat:                                              # heatmap view: exactly the ramp colour
        em = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(col.outputs["Color"], em.inputs["Color"])
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        return m
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    nt.links.new(col.outputs["Color"], bsdf.inputs["Base Color"])
    if emission > 0:
        nt.links.new(col.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emission
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return m


def mat_plain(name, hex_colour, roughness=0.6, emission=0.0, flat=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    rgba = (*hex_lin(hex_colour), 1.0)
    if flat:
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = rgba
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        return m
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Roughness"].default_value = roughness
    if emission > 0:
        bsdf.inputs["Emission Color"].default_value = rgba
        bsdf.inputs["Emission Strength"].default_value = emission
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return m


# ------------------------------------------------------------------------------------------ scene
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        sc.cycles.device = "GPU"
        print("Cycles devices:", [(d.name, d.type, d.use) for d in prefs.devices])
    except Exception as exc:                               # no GPU: CPU still renders the same image
        print("GPU not available, rendering on CPU:", exc)
    sc.cycles.samples = SAMPLES
    sc.cycles.use_denoising = True
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.01
    sc.cycles.max_bounces = 6
    sc.cycles.sample_clamp_indirect = 4.0
    sc.view_settings.view_transform = "Standard"           # palette colours come out as specified
    sc.view_settings.look = "None"
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_depth = "8"
    sc.render.image_settings.compression = 90
    sc.render.dither_intensity = 1.0                       # breaks up banding in the dark gradients
    sc.render.film_transparent = False
    return sc


def look_at(ob, target):
    ob.rotation_euler = (Vector(target) - ob.location).to_track_quat("-Z", "Y").to_euler()


def build(theme: str, flat: bool = False):
    global FACE_TOP, CREST_FLOOR, FIN
    FACE_TOP, CREST_FLOOR = FACE_TOPS[theme], CREST_FLOORS[theme]
    if flat:
        FIN = 0.9                                          # top view: rows nearly touch, like heatmap cells
        CREST_FLOOR = 0.0                                  # and the whole ramp is used, as a heatmap would
    sc = reset()
    g, xs, xq, rows = load()
    z_ref = max(float(r["z"].max()) for r in rows)
    if VARIANT == "sheet":
        v, f, c, slots = sheet_mesh(rows, xq, theme, z_ref)
    else:
        v, f, c, slots = fin_mesh(rows, xq, theme, z_ref)
    terrain = new_object("ImpliedSurface", v, f, c, smooth=True, slots=slots)
    dark = theme == "dark"
    terrain.data.materials.append(mat_vertex("Wall", 0.55, 0.10 if dark else 0.0, flat))
    terrain.data.materials.append(mat_vertex("Crest", 0.45, 0.85 if dark else 0.0, flat))
    y_max = max(r["y"] for r in rows)
    if VARIANT == "fins":
        tv, tf, tc = tick_mesh(rows, xs, theme, z_ref)
        ticks = new_object("SessionTicks", tv, tf, tc)
        ticks.data.materials.append(mat_vertex("Tick", 0.4, 1.0 if dark else 0.0, flat))
        ticks.visible_shadow = False
    lv, lf = line_mesh(xs, -1.6, y_max + 1.6)
    lines = new_object("SessionLines", lv, lf)
    lines.data.materials.append(mat_plain("Line", LINE[theme], 0.8, 0.0, True))
    lines.visible_shadow = False
    lines.visible_shadow = False

    # stage: one large floor in the stage colour; the world is the same colour so nothing else shows
    bpy.ops.mesh.primitive_plane_add(size=400, location=(xs[-1] / 2, y_max / 2, 0))
    floor = bpy.context.object
    floor.name = "Stage"
    floor.data.materials.append(mat_plain("Stage", STAGE[theme], 0.9, 0.0, flat))
    floor.is_shadow_catcher = not flat          # the stage stays exactly the stage colour; only shadows land on it
    # World: the camera sees the stage colour at full strength; the scene is lit by a dimmer copy of it.
    world = bpy.data.worlds.new("World")
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    seen, lit = nt.nodes.new("ShaderNodeBackground"), nt.nodes.new("ShaderNodeBackground")
    seen.inputs["Color"].default_value = (*hex_lin(STAGE[theme]), 1.0)
    seen.inputs["Strength"].default_value = 1.0
    lit.inputs["Color"].default_value = (*hex_lin("#9FB4D8" if theme == "dark" else "#FFFFFF"), 1.0)
    lit.inputs["Strength"].default_value = AMBIENT[theme]
    path, mix = nt.nodes.new("ShaderNodeLightPath"), nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(path.outputs["Is Camera Ray"], mix.inputs["Fac"])
    nt.links.new(lit.outputs["Background"], mix.inputs[1])
    nt.links.new(seen.outputs["Background"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    sc.world = world
    return sc, xs, rows, z_ref, y_max


def light(theme, xs, y_max):
    """One soft key raking in from the front left, low, so each ridge shades the rows behind it."""
    sun = bpy.data.lights.new("Key", "SUN")
    sun.energy = KEY_ENERGY[theme]
    sun.angle = math.radians(14)
    ob = bpy.data.objects.new("Key", sun)
    bpy.context.scene.collection.objects.link(ob)
    c = Vector((xs[-1] / 2, y_max / 2, 0))
    key = KEY or ("back" if theme == "dark" else "front")
    ob.location = c + (Vector((-9, 11, 11)) if key == "back" else Vector((-11, -8, 9)))
    look_at(ob, c)
    return ob


KEY = arg("--key")                     # back | front; default: back-lit on dark, front-lit on light
AZIMUTH = float(arg("--az", 20))       # degrees the camera stands to the left of straight-on
ELEVATION = float(arg("--el", 30))     # degrees above the floor
LENS = float(arg("--lens", 85))
MARGIN = float(arg("--margin", 1.0))


def camera_persp(xs, y_max, z_top):
    """Aim along a fixed direction and let Blender place the camera so the whole terrain fits."""
    sc = bpy.context.scene
    cam = bpy.data.cameras.new("Cam")
    cam.lens = LENS
    cam.sensor_width = 36
    cam.clip_end = 1000
    ob = bpy.data.objects.new("Cam", cam)
    sc.collection.objects.link(ob)
    sc.camera = ob
    az, el = math.radians(AZIMUTH), math.radians(ELEVATION)
    direction = Vector((-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    centre = Vector((xs[-1] / 2, y_max / 2, 0))
    ob.location = centre + direction * 60
    look_at(ob, centre)
    bpy.context.view_layer.update()
    corners = [c for x in (0, xs[-1]) for y in (0, y_max) for z in (0, z_top) for c in (x, y, z)]
    loc, _ = ob.camera_fit_coords(bpy.context.evaluated_depsgraph_get(), corners)
    ob.location = centre + (Vector(loc) - centre) * MARGIN
    cam.shift_y = -0.02                                    # sit the terrain slightly above centre
    return ob


def camera_top(xs, y_max):
    cam = bpy.data.cameras.new("Top")
    cam.type = "ORTHO"
    w = xs[-1] + 2.4
    cam.ortho_scale = max(w, (y_max + 1.0) * 1.6)
    ob = bpy.data.objects.new("Top", cam)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = (xs[-1] / 2, y_max / 2, 50)
    ob.rotation_euler = (0, 0, 0)
    bpy.context.scene.camera = ob
    return ob


def render(sc, name, res):
    out = HERE / ("preview" if PREVIEW else "") / name
    out.parent.mkdir(exist_ok=True)
    sc.render.resolution_x, sc.render.resolution_y = (res[0] // 3, res[1] // 3) if PREVIEW else res
    sc.render.resolution_percentage = 100
    sc.render.filepath = str(out)
    bpy.ops.render.render(write_still=True)
    print("rendered", out)


def main():
    if WHAT in ("all", "dark"):
        sc, xs, rows, z_ref, y_max = build("dark")
        light("dark", xs, y_max)
        camera_persp(xs, y_max, z_ref)
        render(sc, arg("--name", "surface_dark.png" if VARIANT == "fins" else "surface_dark_sheet.png"), (2400, 1500))
        if not PREVIEW and VARIANT == "fins":
            bpy.ops.wm.save_as_mainfile(filepath=str(HERE / "surface.blend"))
    if WHAT in ("all", "light"):
        sc, xs, rows, z_ref, y_max = build("light")
        light("light", xs, y_max)
        camera_persp(xs, y_max, z_ref)
        render(sc, "surface_light.png", (2400, 1500))
    if WHAT in ("all", "top"):
        sc, xs, rows, z_ref, y_max = build("dark", flat=True)
        camera_top(xs, y_max)
        sc.cycles.samples = 16
        render(sc, "surface_top.png", (1600, 1000))
    if WHAT in ("all", "export"):
        global SUB, V_LEVELS
        SUB, V_LEVELS = 4, 2                                # lighter mesh for the web
        sc, xs, rows, z_ref, y_max = build("dark")
        keep = {"ImpliedSurface", "SessionTicks", "SessionLines"}
        for ob in list(sc.collection.objects):
            ob.select_set(ob.name in keep)
        tris = sum(len(p.vertices) - 2 for ob in sc.collection.objects if ob.name in keep for p in ob.data.polygons)
        bpy.ops.export_scene.gltf(filepath=str(HERE / "surface.glb"), export_format="GLB", use_selection=True,
                                  export_yup=True, export_apply=True, export_vertex_color="MATERIAL",
                                  export_lights=False, export_cameras=False)
        print(f"exported surface.glb: {tris} triangles, {(HERE / 'surface.glb').stat().st_size / 1024:.0f} kB")


main()

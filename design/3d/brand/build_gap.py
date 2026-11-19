"""The Gap: the brand object. A horizontal ingot (the price path) sheared at 58% of its length; the
right part is lifted by the earnings-day move. Navy anodised skin, gilt only on the cut, a thin plane of
warm light in the seam.

Run headless (Blender 5.2):
  Blender -b --factory-startup -P build_gap.py -- --theme dark --out gap_dark.png --res 2400x1500
  Blender -b --factory-startup -P build_gap.py -- --shear 0 --out gap_whole_dark.png --res 1600x1000
  Blender -b --factory-startup -P build_gap.py -- --view front --out gap_mark.png --res 1200x1200
  Blender -b --factory-startup -P build_gap.py -- --no-render --save-blend gap.blend --export-glb gap.glb

--shear is the move as a fraction (0.168 = a 16.8% move). The lift in scene units is
shear * LENGTH * SHEAR_GAIN, so the default lifts the right part by a little over half the bar's height:
the cut faces still overlap and the seam light has somewhere to live.
"""
import argparse
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

# ----------------------------------------------------------------------------------------------- design
LENGTH, HEIGHT, DEPTH = 10.0, 1.15, 1.15      # 10 : 1.15 : 1.15
CUT = 0.58                                    # the shear plane, as a share of the length from the left
BEVEL, BEVEL_SEGMENTS = 0.022, 4              # precise edge: under 2% of the section
SHEAR_GAIN = 0.37                             # scene units of lift per unit of (shear * LENGTH)
SEAM = 0.05                                   # air between the cut faces once sheared

STAGE = {"dark": "#0B1220", "light": "#F4F6F9"}
BODY_HEX = "#1B2845"       # metal reflectance of the anodised skin (renders between #0E1524 and #17223A)
GILT_HEX = "#D2A950"
LIGHT = {"dark": 0.05, "light": 0.06}   # overall softbox gain per stage
CARDS = {"dark": 1.0, "light": 0.5}    # extra gain on the cards that only light the metal
CARD_GAIN = 1.0       # brushed gilt on the cut
SEAM_HEX = "#FFD7A1"       # the announcement: warm, low
VIEW, LOOK = "AgX", "AgX - Medium High Contrast"   # soft highlight roll-off on metal, enough contrast for a dark stage


# ----------------------------------------------------------------------------------------------- colour
def hex_srgb(h):
    h = h.lstrip("#")
    return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_linear(h):
    return [srgb_to_linear(c) for c in hex_srgb(h)]


def scene_linear_for_display(h):
    """The scene-linear colour that the view transform + look turn into exactly this sRGB hex on screen
    (so the stage is the brand colour, not AgX's idea of it). Falls back to plain sRGB decoding."""
    target = hex_srgb(h)
    lin = [srgb_to_linear(c) for c in target]
    try:
        import PyOpenColorIO as ocio
        cfg = ocio.Config.CreateFromFile(
            os.path.join(bpy.utils.system_resource("DATAFILES"), "colormanagement", "config.ocio"))
        pipe = ocio.LegacyViewingPipeline()
        pipe.setDisplayViewTransform(ocio.DisplayViewTransform(src=ocio.ROLE_SCENE_LINEAR, display="sRGB", view=VIEW))
        pipe.setLooksOverrideEnabled(True)
        pipe.setLooksOverride(LOOK)
        cpu = pipe.getProcessor(cfg).getDefaultCPUProcessor()
        for _ in range(200):
            shown = cpu.applyRGB(list(lin))
            lin = [max(1e-6, l * ((srgb_to_linear(t) + 1e-5) / (srgb_to_linear(max(s, 0.0)) + 1e-5)) ** 0.6)
                   for l, t, s in zip(lin, target, shown)]
    except Exception as exc:                                   # noqa: BLE001 - any OCIO problem: plain sRGB
        print("calibration fallback:", exc)
    return lin


# ----------------------------------------------------------------------------------------------- scene
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    return bpy.context.scene


def new_material(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    return m, nt, out


def brushed(nt, scale, target_socket, base, amount):
    """Roughness that varies in fine streaks along one axis (the brush direction is the small scale)."""
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = scale
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 1.0
    nz.inputs["Detail"].default_value = 3.0
    nz.inputs["Roughness"].default_value = 0.55
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = 0.25, 0.75
    mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = base - amount, base + amount
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], nz.inputs["Vector"])
    nt.links.new(nz.outputs["Fac"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], target_socket)


def body_material(procedural=True, name="gap_body_navy", anisotropic=True):
    m, nt, out = new_material(name)
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (*hex_linear(BODY_HEX), 1)
    b.inputs["Metallic"].default_value = 1.0
    b.inputs["Roughness"].default_value = 0.35
    b.inputs["Coat Weight"].default_value = 0.12          # the anodised layer: a neutral sheen over the tinted metal
    b.inputs["Coat Roughness"].default_value = 0.2
    if procedural and anisotropic:
        b.inputs["Anisotropic"].default_value = 0.4       # brushed along the length
        tg = nt.nodes.new("ShaderNodeTangent")
        tg.direction_type, tg.axis = "RADIAL", "X"
        nt.links.new(tg.outputs["Tangent"], b.inputs["Tangent"])
        brushed(nt, (0.35, 46.0, 46.0), b.inputs["Roughness"], 0.35, 0.02)
    nt.links.new(b.outputs["BSDF"], out.inputs["Surface"])
    return m


def gilt_material(procedural=True):
    m, nt, out = new_material("gap_cut_gilt")
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (*hex_linear(GILT_HEX), 1)
    b.inputs["Metallic"].default_value = 1.0
    b.inputs["Roughness"].default_value = 0.27
    if procedural:
        brushed(nt, (1.0, 0.5, 70.0), b.inputs["Roughness"], 0.27, 0.05)   # saw marks run across the face
    nt.links.new(b.outputs["BSDF"], out.inputs["Surface"])
    return m


def seam_material(strength, procedural=True):
    m, nt, out = new_material("gap_seam_light")
    e = nt.nodes.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = (*hex_linear(SEAM_HEX), 1)
    e.inputs["Strength"].default_value = strength
    if procedural:
        # Seen directly the sliver is held back to a warm amber; it lights the gilt at full strength.
        lp = nt.nodes.new("ShaderNodeLightPath")
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = strength, strength * 0.32
        nt.links.new(lp.outputs["Is Camera Ray"], mr.inputs["Value"])
        nt.links.new(mr.outputs["Result"], e.inputs["Strength"])
    nt.links.new(e.outputs["Emission"], out.inputs["Surface"])
    return m


def make_part(name, x0, x1, lift, cut_at, mats):
    """A bevelled box from x0 to x1; faces on the cut side (and their bevel ring) take the gilt slot."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x = x0 if v.co.x < 0 else x1
        v.co.y *= DEPTH
        v.co.z *= HEIGHT
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=BEVEL, offset_type="OFFSET", segments=BEVEL_SEGMENTS,
                    profile=0.5, affect="EDGES", clamp_overlap=True)
    bm.faces.ensure_lookup_table()
    for f in bm.faces:
        f.smooth = True
        cx = f.calc_center_median().x
        if abs(cx - cut_at) < BEVEL * 0.9:
            f.material_index = 1                          # the cut and its chamfer: gilt
        elif len(mats) > 2 and abs(f.normal.x) > 0.9:
            f.material_index = 2                          # the far end cap
        else:
            f.material_index = 0
    bm.to_mesh(mesh)
    bm.free()
    for m in mats:
        mesh.materials.append(m)
    obj = bpy.data.objects.new(name, mesh)
    obj.location = (0.0, 0.0, HEIGHT / 2 + lift)
    bpy.context.scene.collection.objects.link(obj)
    wn = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")   # flat faces stay flat, bevels blend
    wn.keep_sharp = False
    wn.weight = 100
    return obj


def make_seam(xc, lift, strength, procedural=True):
    """The announcement: a sliver of light standing in the seam, only where the two cut faces still overlap.
    It has a little thickness so it also reads edge-on, in elevation."""
    inset = BEVEL * 1.6
    z0, z1 = lift + inset, HEIGHT - inset
    if z1 <= z0:
        return None
    mesh = bpy.data.meshes.new("gap_seam")
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    y, t = DEPTH / 2 - inset, SEAM * 0.24
    for v in bm.verts:
        v.co.x = xc + (t / 2 if v.co.x > 0 else -t / 2)
        v.co.y = y if v.co.y > 0 else -y
        v.co.z = z1 if v.co.z > 0 else z0
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(seam_material(strength, procedural))
    obj = bpy.data.objects.new("gap_seam", mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.visible_shadow = False
    return obj


def build_object(shear, seam_strength, procedural=True):
    lift = max(0.0, shear) * LENGTH * SHEAR_GAIN
    gap = SEAM if lift > 0 else 0.0
    xc = -LENGTH / 2 + CUT * LENGTH
    mats = [body_material(procedural), gilt_material(procedural)]
    if procedural:
        mats.append(body_material(True, "gap_body_navy_end", anisotropic=False))
    left = make_part("gap_left", -LENGTH / 2, xc - gap / 2, 0.0, xc - gap / 2, mats)
    right = make_part("gap_right", xc + gap / 2, LENGTH / 2, lift, xc + gap / 2, mats)
    seam = make_seam(xc, lift, seam_strength, procedural) if lift > 0 else None
    return [o for o in (left, right, seam) if o], lift, xc


def make_floor(theme, stage_lin, centre):
    mesh = bpy.data.meshes.new("stage_floor")
    s = 400.0
    mesh.from_pydata([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)], [], [(0, 1, 2, 3)])
    obj = bpy.data.objects.new("stage_floor", mesh)
    bpy.context.scene.collection.objects.link(obj)
    m, nt, out = new_material("stage_floor")
    if theme == "light":
        d = nt.nodes.new("ShaderNodeBsdfDiffuse")
        d.inputs["Color"].default_value = (0.40, 0.42, 0.46, 1)   # only seen in the metal's reflections
        nt.links.new(d.outputs["BSDF"], out.inputs["Surface"])
        obj.is_shadow_catcher = True          # the porcelain stage is seamless: only the shadow is drawn
    else:
        # A satin floor near the object (light pool, contact shadow, a faint reflection) that dissolves
        # into the exact stage colour with distance, so there is no horizon.
        p = nt.nodes.new("ShaderNodeBsdfPrincipled")
        p.inputs["Base Color"].default_value = (0.014, 0.022, 0.050, 1)
        p.inputs["Roughness"].default_value = 0.5
        p.inputs["Specular IOR Level"].default_value = 0.04
        e = nt.nodes.new("ShaderNodeEmission")
        e.inputs["Color"].default_value = (*stage_lin, 1)
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        dist = nt.nodes.new("ShaderNodeVectorMath")
        dist.operation = "DISTANCE"
        dist.inputs[1].default_value = centre
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.interpolation_type = "SMOOTHERSTEP"
        mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = 5.5, 15.0
        mix = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(geo.outputs["Position"], dist.inputs[0])
        nt.links.new(dist.outputs["Value"], mr.inputs["Value"])
        nt.links.new(mr.outputs["Result"], mix.inputs["Fac"])
        nt.links.new(p.outputs["BSDF"], mix.inputs[1])
        nt.links.new(e.outputs["Emission"], mix.inputs[2])
        nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    mesh.materials.append(m)
    return obj


def make_world(theme, stage_lin):
    w = bpy.data.worlds.new("stage")
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    seen = nt.nodes.new("ShaderNodeBackground")            # what the camera sees: the exact stage colour
    seen.inputs["Color"].default_value = (*stage_lin, 1)
    light = nt.nodes.new("ShaderNodeBackground")           # what lights and reflects in the scene
    if theme == "light":
        # a soft dome, brighter overhead, so the metal has a gradient to reflect rather than flat white
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.interpolation_type = "SMOOTHSTEP"
        mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = -0.15, 0.75
        mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = 0.06, 0.30
        nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
        nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
        nt.links.new(mr.outputs["Result"], light.inputs["Strength"])
        light.inputs["Color"].default_value = (0.93, 0.96, 1.0, 1)
    else:
        light.inputs["Color"].default_value = (*stage_lin, 1)
    lp = nt.nodes.new("ShaderNodeLightPath")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
    nt.links.new(light.outputs["Background"], mix.inputs[1])
    nt.links.new(seen.outputs["Background"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])
    return w


def area(name, loc, target, size, energy, colour=(1, 1, 1), only=None, spread=math.radians(150)):
    """A softbox. `only` is a collection: when given, the light touches nothing else (light linking), so a
    card placed for the metal's reflection leaves no blob on the floor."""
    d = bpy.data.lights.new(name, "AREA")
    d.shape = "RECTANGLE"
    d.size, d.size_y = size
    d.energy = energy * (CARD_GAIN if only is not None else 1.0)
    d.color = colour
    d.spread = spread
    o = bpy.data.objects.new(name, d)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    o.visible_camera = False
    bpy.context.scene.collection.objects.link(o)
    if only is not None:
        o.light_linking.receiver_collection = only
    return o


def make_lights(theme, view, focus, bar, stage=None):
    """`bar` is the collection holding the object: cards marked only=bar light the metal and not the stage.
    `stage` holds the dark floor, which gets its own pool of light."""
    global CARD_GAIN
    CARD_GAIN = CARDS[theme]
    fx, fz = focus.x, focus.z
    k = LIGHT[theme]
    cool, warm, white = (0.88, 0.94, 1.0), (1.0, 0.94, 0.84), (1.0, 0.985, 0.96)
    if view == "front":
        # elevation: one broad card above the lens for the faces, strips above and below for the bevel lines
        area("key_front", (fx, -20.0, fz + 3.2), (fx, 0, fz), (22.0, 5.0), 15000 * k, cool, only=bar)     # the faces
        area("top_strip", (fx, -0.7, fz + 7.0), (fx, -0.575, fz), (16.0, 2.4), 5200 * k, white, only=bar)      # upper bevel lines
        area("under_strip", (fx, -0.7, fz - 7.0), (fx, -0.575, fz), (16.0, 2.4), 1300 * k, cool, only=bar)      # lower bevel lines
        area("seam_kiss", (fx + 0.0, -9.0, fz), (fx, 0, fz), (0.5, 3.0), 500 * k, warm, only=bar)         # a glint on the gilt chamfers
        return
    # three-quarter: the camera sits front-left and above. Each card sits where one family of faces
    # mirrors the lens, so every plane and every bevel has something to reflect.
    area("key", (-7.5, -8.5, 7.5), (0.2, 0, 0.7), (7.5, 4.5), 9000 * k, white)                        # soft key, lights the stage
    area("horizon", (5.5, 13.0, 4.6), (0.6, 0, 1.0), (15.0, 5.0), 3600 * k, cool, only=bar)           # sheen on the top faces
    area("edge_strip", (4.7, -3.0, 9.0), (4.7, -0.575, 1.4), (16.0, 3.5), 9000 * k, white, only=bar)  # top-front bevel lines
    area("corner_card", (-12.0, -6.6, 2.2), (-2.0, -0.575, 1.0), (7.0, 4.0), 5200 * k, white, only=bar)  # vertical bevel lines
    area("riser_card", (-4.2, 6.8, 1.6), (0.8, 0, 1.25), (5.0, 2.6), 4200 * k, warm, only=bar)        # what the gilt reflects
    area("rim", (8.5, 6.5, 6.0), (2.5, 0, 1.2), (1.2, 9.0), 2400 * k, cool, only=bar)                 # separation at the far end
    area("front_fill", (3.0, -10.0, 0.6), (0.5, 0, 0.6), (13.0, 1.8), 7000 * k, cool, only=bar)       # front face gradient
    area("end_card", (-7.6, 4.2, 0.9), (-5.0, 0, 0.6), (3.2, 1.6), 1500 * k, cool, only=bar)          # the near end cap
    if theme == "light":
        area("ground_shadow", (0.6, -1.5, 11.0), (0.6, 0.0, 0), (7.0, 5.0), 26000 * k, cool)              # soft, cool shadow on porcelain
    if stage is not None:
        area("stage_pool", (0.6, -0.5, 10.0), (0.6, 0.3, 0), (10.0, 6.5), 30000 * k, (0.80, 0.88, 1.0), only=stage)


def make_camera(view, focus, lift, res):
    cam = bpy.data.cameras.new("camera")
    obj = bpy.data.objects.new("camera", cam)
    bpy.context.scene.collection.objects.link(obj)
    if view == "front":
        cam.type = "ORTHO"
        cam.ortho_scale = 6.0                              # a crop on the cut: both parts run off the frame
        obj.location = (focus.x, -40.0, focus.z)
        target = Vector((focus.x, 0.0, focus.z))
    else:
        cam.lens, cam.sensor_width = 90.0, 36.0
        az, el, dist = math.radians(31.0), math.radians(15.0), 33.5
        target = Vector((0.25, 0.0, 0.62))
        obj.location = target + dist * Vector((-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
        cam.dof.use_dof = True
        cam.dof.focus_distance = dist
        cam.dof.aperture_fstop = 11.0
    obj.rotation_euler = (target - obj.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = obj
    return obj


def setup_render(scene, res, samples):
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        prefs.compute_device_type = "METAL"
        prefs.refresh_devices()
        for d in prefs.devices:
            d.use = d.type == "METAL"
        scene.cycles.device = "GPU"
    except Exception as exc:                                   # noqa: BLE001 - no GPU: render on the CPU
        print("GPU unavailable:", exc)
        scene.cycles.device = "CPU"
    c = scene.cycles
    c.samples = samples
    c.use_adaptive_sampling = True
    c.adaptive_threshold = 0.006
    c.use_denoising = True
    c.denoiser = "OPENIMAGEDENOISE"
    c.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    c.sample_clamp_indirect = 8.0
    c.blur_glossy = 0.6
    c.caustics_reflective = c.caustics_refractive = False
    c.max_bounces, c.glossy_bounces, c.diffuse_bounces = 8, 6, 3
    c.pixel_filter_type = "BLACKMAN_HARRIS"
    c.filter_width = 1.5
    w, h = (int(v) for v in res.lower().split("x"))
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = w, h, 100
    scene.render.film_transparent = False
    scene.render.dither_intensity = 1.5                         # no banding in the dark stage gradient
    scene.view_settings.view_transform = VIEW
    scene.view_settings.look = LOOK
    scene.view_settings.exposure, scene.view_settings.gamma = 0.0, 1.0
    ims = scene.render.image_settings
    ims.file_format, ims.color_mode, ims.color_depth, ims.compression = "PNG", "RGB", "8", 30


def triangle_count(objs):
    dg = bpy.context.evaluated_depsgraph_get()
    n = 0
    for o in objs:
        me = o.evaluated_get(dg).to_mesh()
        me.calc_loop_triangles()
        n += len(me.loop_triangles)
        o.evaluated_get(dg).to_mesh_clear()
    return n


# ----------------------------------------------------------------------------------------------- main
def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="Build and render The Gap.")
    p.add_argument("--shear", type=float, default=0.168, help="the move as a fraction; 0 = the whole bar")
    p.add_argument("--theme", choices=["dark", "light"], default="dark")
    p.add_argument("--view", choices=["three_quarter", "front"], default="three_quarter")
    p.add_argument("--out", default=None, help="PNG path (relative to this script's folder)")
    p.add_argument("--res", default="2400x1500")
    p.add_argument("--samples", type=int, default=320)
    p.add_argument("--seam", type=float, default=5.0, help="seam light strength")
    p.add_argument("--save-blend", default=None)
    p.add_argument("--export-glb", default=None)
    p.add_argument("--no-render", action="store_true")
    a = p.parse_args(argv)
    here = os.path.dirname(os.path.abspath(__file__))
    path = lambda f: f if os.path.isabs(f) else os.path.join(here, f)   # noqa: E731

    scene = reset()
    setup_render(scene, a.res, a.samples)
    stage_lin = scene_linear_for_display(STAGE[a.theme])
    objs, lift, xc = build_object(a.shear, a.seam)
    focus = Vector((0.0, 0.0, (HEIGHT + lift) / 2))
    stage = None
    if a.view != "front":
        floor = make_floor(a.theme, stage_lin, (xc, 0.0, 0.0))
        if a.theme == "dark":
            stage = bpy.data.collections.new("stage")
            stage.objects.link(floor)
    scene.world = make_world(a.theme, stage_lin)
    bar = bpy.data.collections.new("gap")
    for o in objs:
        bar.objects.link(o)
    make_lights(a.theme, a.view, Vector((xc, 0.0, (HEIGHT + lift) / 2)) if a.view == "front" else focus, bar, stage)
    if a.view == "front":
        focus = Vector((xc, 0.0, (HEIGHT + lift) / 2))
    make_camera(a.view, focus, lift, a.res)

    print(f"GAP shear={a.shear} lift={lift:.3f} theme={a.theme} view={a.view} tris={triangle_count(objs)}")
    if a.out and not a.no_render:
        scene.render.filepath = path(a.out)
        bpy.ops.render.render(write_still=True)
        print("GAP wrote", path(a.out))
    if a.save_blend:
        bpy.ops.wm.save_as_mainfile(filepath=path(a.save_blend), compress=True)
        print("GAP saved", path(a.save_blend))
    if a.export_glb:
        # glTF carries constants, not shader networks: rebuild the object with plain PBR materials.
        for o in objs:
            bpy.data.objects.remove(o, do_unlink=True)
        for block in (bpy.data.meshes, bpy.data.materials):          # free the names for the plain copies
            for d in [d for d in block if d.name.startswith("gap_")]:
                block.remove(d)
        plain, _, _ = build_object(a.shear, a.seam, procedural=False)
        bpy.ops.object.select_all(action="DESELECT")
        for o in plain:
            o.select_set(True)
        bpy.context.view_layer.objects.active = plain[0]
        bpy.ops.export_scene.gltf(filepath=path(a.export_glb), export_format="GLB", use_selection=True,
                                  export_apply=True, export_cameras=False, export_lights=False, export_yup=True)
        print(f"GAP glb {path(a.export_glb)} tris={triangle_count(plain)} bytes={os.path.getsize(path(a.export_glb))}")


if __name__ == "__main__":
    main()

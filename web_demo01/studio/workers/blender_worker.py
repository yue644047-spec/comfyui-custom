import json
import math
import re
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def clean_name(value, fallback="part"):
    value = re.sub(r"[^0-9A-Za-z_-]+", "_", str(value or "")).strip("_")
    return value[:80] or fallback


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def material_for(name, color):
    material = bpy.data.materials.new(name + "_material")
    material.diffuse_color = tuple(color[:4])
    material.metallic = 0.08
    material.roughness = 0.52
    return material


def add_primitive(spec, index):
    kind = spec["type"]
    if kind == "box":
        bpy.ops.mesh.primitive_cube_add(size=1)
    elif kind == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=0.5, depth=1)
    elif kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=0.5)
    elif kind == "cone":
        bpy.ops.mesh.primitive_cone_add(vertices=48, radius1=0.5, radius2=0.05, depth=1)
    elif kind == "torus":
        bpy.ops.mesh.primitive_torus_add(major_radius=0.35, minor_radius=0.15, major_segments=64, minor_segments=24)
    else:
        raise ValueError("unsupported primitive: " + kind)
    obj = bpy.context.active_object
    obj.name = clean_name(spec.get("name"), "part_%03d" % index)
    obj.location = tuple(spec["location"])
    obj.rotation_euler = tuple(math.radians(value) for value in spec["rotation_deg"])
    obj.dimensions = tuple(spec["size"])
    bpy.context.view_layer.update()
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(material_for(obj.name, spec["color"]))
    return obj


def export_glb(path, selection=False):
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", use_selection=selection, export_apply=True)


def model(payload, output_dir):
    clear_scene()
    for index, spec in enumerate(payload["plan"]["primitives"], 1):
        add_primitive(spec, index)
    blend_path = output_dir / "model.blend"
    glb_path = output_dir / "model.glb"
    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    export_glb(glb_path)
    return {"files": {"blend": str(blend_path), "glb": str(glb_path)}}


def import_source(path):
    clear_scene()
    suffix = path.suffix.lower()
    if suffix == ".blend":
        bpy.ops.wm.open_mainfile(filepath=str(path))
    elif suffix in {".glb", ".gltf"}:
        bpy.ops.import_scene.gltf(filepath=str(path))
    elif suffix == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(path))
    elif suffix == ".obj":
        if hasattr(bpy.ops.wm, "obj_import"):
            bpy.ops.wm.obj_import(filepath=str(path))
        else:
            bpy.ops.import_scene.obj(filepath=str(path))
    elif suffix == ".stl":
        if hasattr(bpy.ops.wm, "stl_import"):
            bpy.ops.wm.stl_import(filepath=str(path))
        else:
            bpy.ops.import_mesh.stl(filepath=str(path))
    else:
        raise ValueError("Blender worker cannot import " + suffix)


def meshes():
    return [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and not obj.hide_render]


def bounds(objects):
    points = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    if not points:
        raise ValueError("scene has no mesh geometry")
    low = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    high = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    return low, high, (low + high) * 0.5, high - low


def ensure_materials(objects):
    default = material_for("studio_default", [0.62, 0.65, 0.68, 1])
    for obj in objects:
        if not obj.data.materials:
            obj.data.materials.append(default)


def area_light(name, location, energy, size):
    data = bpy.data.lights.new(name=name, type="AREA")
    data.energy = energy
    data.shape = "DISK"
    data.size = size
    light = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(light)
    light.location = location
    return light


def point_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def render(payload, output_dir):
    source = Path(payload["source"])
    import_source(source)
    objects = meshes()
    ensure_materials(objects)
    low, high, center, size = bounds(objects)
    span = max(size.x, size.y, size.z, 0.1)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT" if hasattr(bpy.types, "EEVEE_NEXT") or bpy.app.version >= (4, 2, 0) else "BLENDER_EEVEE"
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = True
    scene.world.color = (0.055, 0.065, 0.07)
    for name, location, energy in (
        ("key", center + Vector((span * 2, -span * 2, span * 2.5)), 1100),
        ("fill", center + Vector((-span * 2, -span, span)), 700),
        ("rim", center + Vector((0, span * 2, span * 2)), 900),
    ):
        light = area_light(name, location, energy, span * 2)
        point_at(light, center)
    camera_data = bpy.data.cameras.new("orthographic_camera")
    camera_data.type = "ORTHO"
    camera = bpy.data.objects.new("orthographic_camera", camera_data)
    bpy.context.collection.objects.link(camera)
    scene.camera = camera
    view_light = area_light("view_fill", center + Vector((0, -span * 2, 0)), 650, span * 1.6)
    distance = span * 3 + 1
    views = {
        "front": (Vector((0, -distance, 0)), max(size.x, size.z)),
        "back": (Vector((0, distance, 0)), max(size.x, size.z)),
        "left": (Vector((-distance, 0, 0)), max(size.y, size.z)),
        "right": (Vector((distance, 0, 0)), max(size.y, size.z)),
        "top": (Vector((0, 0, distance)), max(size.x, size.y)),
        "bottom": (Vector((0, 0, -distance)), max(size.x, size.y)),
    }
    outputs = {}
    for name, (offset, projected_span) in views.items():
        camera.location = center + offset
        point_at(camera, center)
        view_light.location = camera.location
        point_at(view_light, center)
        camera.data.ortho_scale = max(projected_span * 1.24, 0.1)
        target = output_dir / (name + ".png")
        scene.render.filepath = str(target)
        bpy.ops.render.render(write_still=True)
        outputs[name] = str(target)
    return {"views": outputs}


def depth_nodes(scene, near, far):
    """把 Z 通道归一化后接到合成输出，给 ControlNet 当条件图。

    不用 AI 预处理器去估深度：几何体就在手边、相机也是自己摆的，
    读 Z 缓冲得到的是逐像素精确的深度，比估出来的可靠得多。
    近处映射成白、远处成黑，和常见 ControlNet 深度图的约定一致。
    """
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    layers = tree.nodes.new("CompositorNodeRLayers")
    mapper = tree.nodes.new("CompositorNodeMapRange")
    mapper.inputs["From Min"].default_value = near
    mapper.inputs["From Max"].default_value = far
    mapper.inputs["To Min"].default_value = 1.0
    mapper.inputs["To Max"].default_value = 0.0
    composite = tree.nodes.new("CompositorNodeComposite")
    tree.links.new(layers.outputs["Depth"], mapper.inputs["Value"])
    tree.links.new(mapper.outputs["Value"], composite.inputs["Image"])


def beauty(payload, output_dir):
    """效果图基准渲染：透视相机 + 三点光，给 AI 重绘当底图用。

    和正交六视图不是一回事：六视图是工程真值（平行投影、同一尺度，用来量结构），
    这里要的是「像一张产品图」，所以用透视、带光和背景 —— AI 需要看到光影才知道
    该往哪儿补材质。背景刻意用不透明的深灰，透明背景会让重绘出来的边缘发虚。
    """
    import_source(Path(payload["source"]))
    objects = meshes()
    ensure_materials(objects)
    low, high, center, size = bounds(objects)
    radius = max(size.length * 0.5, 0.1)

    scene = bpy.context.scene
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.view_layers[0].use_pass_z = True
    camera, distance, _angle = beauty_stage(scene, center, size, radius)

    views = {
        "three_quarter": (1.0, -1.25, 0.72),
        "front": (0.0, -1.0, 0.26),
        "side": (1.0, 0.0, 0.26),
    }
    outputs = {}
    for name, direction in views.items():
        place_camera(camera, center, distance, direction)
        # 一张外观图 + 一张同机位深度图：前者给 AI 当外观参考，后者给 ControlNet 锁结构
        scene.use_nodes = False
        scene.render.image_settings.color_mode = "RGB"
        view_path = output_dir / (name + ".png")
        scene.render.filepath = str(view_path)
        bpy.ops.render.render(write_still=True)
        outputs[name] = str(view_path)

        scene.render.image_settings.color_mode = "BW"
        depth_path = output_dir / (name + "_depth.png")
        depth_nodes(scene, max(0.01, distance - radius * 1.6), distance + radius * 1.6)
        scene.render.filepath = str(depth_path)
        bpy.ops.render.render(write_still=True)
        outputs[name + "_depth"] = str(depth_path)
    return {"views": outputs}


def beauty_stage(scene, center, size, radius):
    """三点光 + 透视相机 + 深灰底。

    效果图、逐零件展开、剖面展开三种渲染共用这一套布光与机位 —— 各写一份的话，
    改一处另外两处不会跟着变，几条链路的观感会慢慢跑偏。
    """
    scene.render.engine = "BLENDER_EEVEE_NEXT" if hasattr(bpy.types, "EEVEE_NEXT") or bpy.app.version >= (4, 2, 0) else "BLENDER_EEVEE"
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False
    if scene.world is None:
        scene.world = bpy.data.worlds.new("studio_world")
    scene.world.color = (0.05, 0.055, 0.062)

    for name, location, energy in (
        ("key", center + Vector((radius * 2.2, -radius * 2.2, radius * 2.8)), 1400),
        ("fill", center + Vector((-radius * 2.4, -radius * 1.2, radius * 1.1)), 800),
        ("rim", center + Vector((0, radius * 2.4, radius * 2.2)), 1100),
    ):
        light = area_light(name, location, energy, radius * 2.4)
        point_at(light, center)

    camera_data = bpy.data.cameras.new("beauty_camera")
    camera_data.type = "PERSP"
    camera_data.lens = 50
    camera = bpy.data.objects.new("beauty_camera", camera_data)
    bpy.context.collection.objects.link(camera)
    scene.camera = camera
    distance = radius / math.tan(camera_data.angle * 0.5) * 1.35
    return camera, distance, camera_data.angle


def place_camera(camera, center, distance, direction=(1.0, -1.25, 0.72)):
    camera.location = center + Vector(direction).normalized() * distance
    point_at(camera, center)


def assembly_axis(size, requested=-1):
    """装配轴：默认取包围盒最长的那根。机械与设备类基本都沿一个主轴排布，
    沿最长轴散开才有层次；挑错轴零件会挤在一起，看不出展开了什么。"""
    if requested in (0, 1, 2):
        return int(requested)
    return max(range(3), key=lambda index: size[index])


def ffmpeg_output(scene, path, fps):
    """让 Blender 直接吐 mp4，省掉一次外部合成。"""
    scene.render.image_settings.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "HIGH"
    scene.render.ffmpeg.ffmpeg_preset = "GOOD"
    scene.render.fps = max(8, min(30, int(fps)))
    scene.render.filepath = str(path)


def render_poses(scene, camera, distance, objects, poses, output_dir, prefix, radius):
    """同一套零件摆在几个姿态上各渲一张外观图 + 一张同机位深度图。

    相机固定不动、只挪零件，所以几帧的构图完全一致 —— 交给首尾帧生视频时，
    动起来的才是零件而不是镜头。深度图留给 ControlNet 锁结构。

    poses 是 [(姿态名, 取位置的函数)]，位置函数收一个零件返回它的新位置。
    """
    outputs = {}
    for name, placement in poses:
        for obj in objects:
            obj.location = placement(obj)
        bpy.context.view_layer.update()

        scene.use_nodes = False
        scene.render.image_settings.color_mode = "RGB"
        view_path = Path(output_dir) / ("%s_%s.png" % (prefix, name))
        scene.render.filepath = str(view_path)
        bpy.ops.render.render(write_still=True)
        outputs[name] = str(view_path)

        scene.render.image_settings.color_mode = "BW"
        depth_path = Path(output_dir) / ("%s_%s_depth.png" % (prefix, name))
        depth_nodes(scene, max(0.01, distance - radius * 1.6), distance + radius * 1.6)
        scene.render.filepath = str(depth_path)
        bpy.ops.render.render(write_still=True)
        outputs[name + "_depth"] = str(depth_path)
    return outputs


def frame_camera_on(scene, objects, restore, width, height):
    """把相机按「动作做完之后」的范围摆好，再把零件放回原位。

    按原始范围摆的话，展开/打开之后零件会跑出画面；而两帧必须共用同一台相机，
    所以只能按最大的那个范围定机位。
    """
    scene.render.resolution_x = int(width)
    scene.render.resolution_y = int(height)
    low, high, center, size = bounds(objects)
    restore()
    bpy.context.view_layer.update()
    radius = max(size.length * 0.5, 0.1)
    camera, distance, _angle = beauty_stage(scene, center, size, radius)
    place_camera(camera, center, distance)
    return camera, distance, center, size, radius


def explode(payload, output_dir):
    """逐零件展开：出「装配态」与「展开态」两张定帧，中间的运动交给工作流生成。

    走多远按「离装配中心多远」来定（远的走得多），零件的相对顺序不会乱，
    看得出谁装在谁旁边 —— 等距散开的话大小零件会挤成一团，分不出层次。

    只出定帧，不出视频：Blender 只负责几何姿态，动画交给 ComfyUI 的首尾帧工作流。
    """
    import_source(Path(payload["source"]))
    objects = meshes()
    ensure_materials(objects)
    if len(objects) < 2:
        raise ValueError("展开至少要两个可分离的零件，这个文件只有一个网格")
    low, high, center, size = bounds(objects)
    axis = assembly_axis(size, payload.get("axis", -1))
    span = max(size[axis], 0.1)
    spread = span * float(payload.get("spread", 1.15))

    base, steps = {}, {}
    for obj in objects:
        points = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
        middle = sum((point[axis] for point in points), 0.0) / max(1, len(points))
        offset = middle - center[axis]
        direction = 1.0 if offset >= 0 else -1.0
        step = Vector((0.0, 0.0, 0.0))
        step[axis] = direction * spread * (0.55 + abs(offset) / span)
        base[obj] = obj.location.copy()
        steps[obj] = step

    def apart():
        for obj in objects:
            obj.location = base[obj] + steps[obj]

    scene = bpy.context.scene
    camera, distance, _c, _s, radius = frame_camera_on(
        scene, objects, apart, payload.get("width", 1024), payload.get("height", 1024),
    )
    outputs = render_poses(
        scene, camera, distance, objects,
        [("assembled", lambda obj: base[obj]), ("apart", lambda obj: base[obj] + steps[obj])],
        output_dir, "explode", radius,
    )
    return {"views": outputs, "axis": axis, "parts": len(objects)}


def open_shell(payload, output_dir):
    """外壳打开：把外壳零件移开露出内部，出「闭合」与「打开」两张定帧。

    认外壳的办法是「谁的包围盒装得下最多别的零件的中心」—— 外壳天然包住内部件；
    只按体积挑的话，一块大底板会被误认成壳。一个别的零件都装不下时退回挑最大的那个。

    打开用平移不用旋转：铰链轴只能猜，猜错了壳会穿进零件里；沿远离内部重心的方向
    平移是能保证不穿模的最小动作。
    """
    import_source(Path(payload["source"]))
    objects = meshes()
    ensure_materials(objects)
    if len(objects) < 2:
        raise ValueError("打开外壳至少要两个零件（壳体 + 里面的东西）")

    boxes, centers = {}, {}
    for obj in objects:
        points = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
        low = Vector([min(point[i] for point in points) for i in range(3)])
        high = Vector([max(point[i] for point in points) for i in range(3)])
        boxes[obj] = (low, high)
        centers[obj] = (low + high) * 0.5

    def encloses(box, point):
        low, high = box
        return all(low[i] - 1e-4 <= point[i] <= high[i] + 1e-4 for i in range(3))

    shell, best = None, -1
    for obj in objects:
        count = sum(1 for other in objects if other is not obj and encloses(boxes[obj], centers[other]))
        if count > best:
            shell, best = obj, count
    if best <= 0:
        shell = max(objects, key=lambda obj: (boxes[obj][1] - boxes[obj][0]).length)

    inner = [obj for obj in objects if obj is not shell]
    core = sum((centers[obj] for obj in inner), Vector((0.0, 0.0, 0.0))) / max(1, len(inner))
    direction = centers[shell] - core
    if direction.length < 1e-4:
        direction = Vector((0.0, 0.0, 1.0))
    direction.normalize()

    low, high, center, size = bounds(objects)
    travel = max(size.length * float(payload.get("travel", 0.85)), 0.1)

    base = {obj: obj.location.copy() for obj in objects}
    step = {obj: Vector((0.0, 0.0, 0.0)) for obj in objects}
    step[shell] = direction * travel

    def opened():
        for obj in objects:
            obj.location = base[obj] + step[obj]

    scene = bpy.context.scene
    camera, distance, _c, _s, radius = frame_camera_on(
        scene, objects, opened, payload.get("width", 1024), payload.get("height", 1024),
    )
    outputs = render_poses(
        scene, camera, distance, objects,
        [("closed", lambda obj: base[obj]), ("opened", lambda obj: base[obj] + step[obj])],
        output_dir, "shell", radius,
    )
    return {"views": outputs, "shell": shell.name, "parts": len(objects)}



def section_cutter(center, size, axis, sign, material):
    """一把比模型大的切刀，切掉装配中心某一侧的那一半。"""
    bpy.ops.mesh.primitive_cube_add(size=1)
    cutter = bpy.context.active_object
    dimensions = [max(size[i] * 3.0, 0.2) for i in range(3)]
    dimensions[axis] = max(size[axis], 0.2)
    cutter.dimensions = tuple(dimensions)
    bpy.context.view_layer.update()
    location = list(center)
    location[axis] = center[axis] + sign * size[axis] * 0.5
    cutter.location = tuple(location)
    cutter.data.materials.append(material)
    return cutter


def section(payload, output_dir):
    """剖面渲染：沿装配轴切掉一半再渲，露出内部结构。

    切掉的是朝向相机的那一半，相机再从这一侧看回来 —— 这样必定看到切口与内部，
    而不是对着一层外壳。切面单独染色，一眼分得清「切开的截面」和「原表面」。

    只出静帧，不做动画：真正要的是"切开之后长什么样"，后面交给 ComfyUI 的工作流去画。
    和效果图一样出两张 —— 外观图给 AI 当参考，同机位深度图给 ControlNet 锁结构。
    """
    import_source(Path(payload["source"]))
    objects = meshes()
    ensure_materials(objects)
    if not objects:
        raise ValueError("文件里没有网格")
    low, high, center, size = bounds(objects)
    axis = assembly_axis(size, payload.get("axis", -1))
    radius = max(size.length * 0.5, 0.1)

    cut_material = bpy.data.materials.new("section_face")
    cut_material.diffuse_color = (0.82, 0.26, 0.22, 1.0)   # 截面用锈红，和外壳分得开
    cut_material.roughness = 0.55
    cut_material.metallic = 0.0

    cutter = section_cutter(center, size, axis, 1.0, cut_material)
    for obj in objects:
        modifier = obj.modifiers.new("section_cut", "BOOLEAN")
        modifier.operation = "DIFFERENCE"
        modifier.solver = "EXACT"
        modifier.object = cutter
        modifier.material_mode = "TRANSFER"
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    bpy.data.objects.remove(cutter)

    scene = bpy.context.scene
    scene.render.resolution_x = int(payload.get("width", 1024))
    scene.render.resolution_y = int(payload.get("height", 1024))
    scene.view_layers[0].use_pass_z = True
    camera, distance, _angle = beauty_stage(scene, center, size, radius)

    # 相机从被切掉的那一侧斜着看回来：切轴方向给足分量，保证切口正对镜头、内部露得出来；
    # 另外两个轴各留一部分，保住立体感 —— 正对切口会拍成一张平坦色块，看不出是什么东西。
    direction = list(Vector((1.0, -1.25, 0.72)).normalized() * 0.62)
    direction[axis] = 1.0
    place_camera(camera, center, distance, tuple(direction))

    scene.use_nodes = False
    scene.render.image_settings.color_mode = "RGB"
    view_path = Path(output_dir) / "section.png"
    scene.render.filepath = str(view_path)
    bpy.ops.render.render(write_still=True)

    scene.render.image_settings.color_mode = "BW"
    depth_path = Path(output_dir) / "section_depth.png"
    depth_nodes(scene, max(0.01, distance - radius * 1.6), distance + radius * 1.6)
    scene.render.filepath = str(depth_path)
    bpy.ops.render.render(write_still=True)

    return {"views": {"section": str(view_path), "section_depth": str(depth_path)},
            "axis": axis, "parts": len(objects)}


def split_scene(payload, output_dir):
    import_source(Path(payload["source"]))
    objects = meshes()
    parts_dir = output_dir / "parts"
    parts_dir.mkdir(parents=True, exist_ok=True)
    previews_dir = output_dir / "previews"
    previews_dir.mkdir(parents=True, exist_ok=True)

    # 先建一套相机与灯光，后面每个零件复用 —— 每个零件重建一次的话，
    # 十几个零件就会堆出十几个相机和几十盏灯，渲染越跑越慢
    scene = bpy.context.scene
    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    low, high, center, size = bounds(objects)
    camera, _distance, cam_angle = beauty_stage(scene, center, size, max(size.length * 0.5, 0.1))

    parts = []
    for index, obj in enumerate(objects, 1):
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        name = clean_name(obj.name, "part_%03d" % index)
        target = parts_dir / ("%03d_%s.glb" % (index, name))
        export_glb(target, selection=True)
        low, high, _, size = bounds([obj])

        # 每个零件单独出一张小图：看图模型靠它判断"这是个什么零件"。
        # 机位按这个零件自己的范围算，图里才看得清；用整体机位的话小零件会缩成一点。
        for other in objects:
            other.hide_render = other is not obj
        part_radius = max(size.length * 0.5, 0.05)
        place_camera(camera, (low + high) * 0.5, part_radius / math.tan(cam_angle * 0.5) * 1.35)
        preview = previews_dir / ("%03d_%s.png" % (index, name))
        scene.render.filepath = str(preview)
        bpy.ops.render.render(write_still=True)
        for other in objects:
            other.hide_render = False

        parts.append({
            "name": obj.name,
            "path": str(target),
            "preview": str(preview),
            "bounds": {"min": list(low), "max": list(high), "size": list(size)},
            "material_count": len(obj.data.materials),
        })
    return {"parts": parts}


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    manifest_path = Path(args[0])
    # utf-8-sig 而不是 utf-8：manifest 平常由工具生成（无 BOM），但手工用记事本改过之后
    # 会被加上 BOM，用 utf-8 读会直接抛 JSONDecodeError，报错还看不出是编码问题。
    payload = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    output_dir = Path(payload["output_dir"])
    result_path = Path(payload["result_path"])
    try:
        if payload["operation"] == "model":
            result = model(payload, output_dir)
        elif payload["operation"] == "render":
            result = render(payload, output_dir)
        elif payload["operation"] == "beauty":
            result = beauty(payload, output_dir)
        elif payload["operation"] == "explode":
            result = explode(payload, output_dir)
        elif payload["operation"] == "open_shell":
            result = open_shell(payload, output_dir)
        elif payload["operation"] == "section":
            result = section(payload, output_dir)
        elif payload["operation"] == "split":
            result = split_scene(payload, output_dir)
        else:
            raise ValueError("unknown operation: " + str(payload["operation"]))
        result["ok"] = True
    except Exception as exc:
        result = {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}
    result_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()

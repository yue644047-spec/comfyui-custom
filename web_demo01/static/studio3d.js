(function () {
  "use strict";

  var state = {
    open: false,
    projectId: "",
    studioProjectId: "",
    preferredDirectorAssetId: "",
    selectedAssetId: "",
    preview: "references",
    assets: [],
    jobs: [],
    capabilities: {},
    graph: { nodes: [], edges: [], loaded: false, loading: false, error: "" },
    parts: { assetId: "", rows: [], loaded: false, loading: false, error: "" },
    library: [],
    timer: null,
    loading: false,
    creating: false,
    pendingCreate: null,
  };

  function byId(id) { return document.getElementById(id); }
  function html(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function notify(message, type, duration) {
    if (typeof window.toast === "function") window.toast(message, type || "ok", duration || 3200);
  }
  function errorMessage(data, fallback) {
    if (!data) return fallback;
    if (typeof data.error === "string") return data.error;
    if (data.error && data.error.message) return data.error.message;
    return fallback;
  }
  async function request(path, options) {
    var response = await fetch(path, options || {});
    var data;
    try { data = await response.json(); }
    catch (e) { throw new Error("服务返回了无法解析的响应"); }
    if (!response.ok || data.ok === false) throw new Error(errorMessage(data, "请求失败（HTTP " + response.status + "）"));
    return data;
  }
  function selectedAsset() {
    for (var i = 0; i < state.assets.length; i++) if (state.assets[i].id === state.selectedAssetId) return state.assets[i];
    return null;
  }
  function statusMeta(status) {
    var map = {
      brief: ["待生产", "border-white/10 bg-white/[0.04] text-slate-400"],
      referenced: ["参考图就绪", "border-sky-400/25 bg-sky-400/10 text-sky-200"],
      planned: ["待生产", "border-white/10 bg-white/[0.04] text-slate-400"],
      model_queued: ["排队中", "border-amber-400/25 bg-amber-400/10 text-amber-200"],
      modeling: ["建模中", "border-amber-400/25 bg-amber-400/10 text-amber-200"],
      modeled: ["已建模", "border-sky-400/25 bg-sky-400/10 text-sky-200"],
      pending_review: ["待确认", "border-amber-400/25 bg-amber-400/10 text-amber-200"],
      confirmed: ["已确认", "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"],
      views_ready: ["六视图完成", "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"],
      concept_queued: ["出图中", "border-violet-400/25 bg-violet-400/10 text-violet-200"],
      concept_ready: ["效果图完成", "border-violet-400/25 bg-violet-400/10 text-violet-200"],
      blocked: ["能力缺失", "border-orange-400/25 bg-orange-400/10 text-orange-200"],
      failed: ["失败", "border-red-400/25 bg-red-400/10 text-red-200"],
    };
    return map[status] || [status || "待生产", "border-white/10 bg-white/[0.04] text-slate-400"];
  }
  function kindLabel(kind) {
    return ({ character: "角色", environment: "场景", equipment: "设备", prop: "道具", assembly: "装配体", part: "零件" })[kind] || kind || "资产";
  }
  function activeJob(assetId) {
    for (var i = 0; i < state.jobs.length; i++) {
      if (state.jobs[i].asset_id === assetId && (state.jobs[i].status === "queued" || state.jobs[i].status === "running")) return state.jobs[i];
    }
    return null;
  }

  function capabilityPill(label, capability) {
    var ok = !!(capability && capability.available);
    return '<span title="' + html((capability && capability.detail) || label) + '" class="rounded-md border px-2 py-1 text-[9px] font-bold tracking-wide ' +
      (ok ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300" : "border-white/10 bg-white/[0.03] text-slate-600") + '">' + html(label) + ' ' + (ok ? "READY" : "OFF") + '</span>';
  }
  function renderCapabilities() {
    var caps = state.capabilities || {};
    var cad = caps.cad || {};
    byId("studio3dCapabilities").innerHTML = capabilityPill("BLENDER", caps.blender) + capabilityPill("STEP", cad.step) + capabilityPill("3DS MAX", cad.max) + capabilityPill("IMAGE", caps.image);
  }

  function renderAssetTree() {
    var root = byId("studio3dAssets");
    byId("studio3dAssetCount").textContent = state.assets.length;
    byId("studio3dAssetsEmpty").classList.toggle("hidden", !!state.assets.length);
    if (!state.assets.length) { root.innerHTML = ""; return; }
    root.innerHTML = state.assets.map(function (asset) {
      var chosen = asset.id === state.selectedAssetId;
      var isPart = asset.kind === "part" || !!asset.parent_asset_id;
      var status = statusMeta(asset.status);
      var refs = (asset.references || []).length;
      var views = (asset.artifacts || []).filter(function (item) { return item.kind === "geometry_view"; }).length;
      return '<button data-studio-asset-id="' + html(asset.id) + '" class="group flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition ' +
        (chosen ? "border-cyan-400/30 bg-cyan-400/10" : "border-transparent hover:border-white/10 hover:bg-white/[0.035]") + (isPart ? " ml-4 w-[calc(100%-1rem)]" : "") + '">' +
        '<span class="grid h-7 w-7 shrink-0 place-items-center rounded-md ' + (isPart ? "bg-amber-400/10 text-amber-300" : "bg-white/[0.05] text-slate-400") + '"><iconify-icon icon="lucide:' + (isPart ? "component" : "box") + '" width="13"></iconify-icon></span>' +
        '<span class="min-w-0 flex-1"><span class="block truncate text-[11px] font-semibold ' + (chosen ? "text-cyan-100" : "text-slate-300") + '">' + html(asset.name) + '</span><span class="mt-0.5 block truncate text-[9px] text-slate-600">' + html(kindLabel(asset.kind)) + ' · ' + refs + ' 参考 · ' + Math.min(views, 6) + '/6 工程视图</span></span>' +
        '<span class="h-1.5 w-1.5 shrink-0 rounded-full ' + (status[0] === "六视图完成" ? "bg-emerald-400" : activeJob(asset.id) ? "bg-amber-400 animate-pulse" : "bg-slate-700") + '"></span></button>';
    }).join("");
  }

  function renderInspector() {
    var asset = selectedAsset();
    byId("studio3dInspectorEmpty").classList.toggle("hidden", !!asset);
    byId("studio3dInspector").classList.toggle("hidden", !asset);
    if (!asset) return;
    var status = statusMeta(asset.status);
    byId("studio3dAssetName").textContent = asset.name || "未命名资产";
    byId("studio3dAssetKind").textContent = kindLabel(asset.kind) + (asset.parent_asset_id ? " / 工程子资产" : " / 主资产");
    byId("studio3dAssetDescription").textContent = asset.description || "暂无描述；可先回到故事板补充资产形态、结构、材质和尺度。";
    var badge = byId("studio3dAssetStatus");
    badge.textContent = status[0];
    badge.className = "shrink-0 rounded-md border px-2 py-0.5 text-[10px] " + status[1];
    var job = activeJob(asset.id);
    var blenderReady = !!(state.capabilities.blender && state.capabilities.blender.available);
    var modelButton = byId("studio3dModelButton");
    modelButton.disabled = !!job || !blenderReady;
    modelButton.innerHTML = job
      ? '<iconify-icon icon="lucide:loader-circle" width="14" class="animate-spin"></iconify-icon>' + html(job.stage || "生产中") + ' ' + (job.progress || 0) + '%'
      : '<iconify-icon icon="lucide:play" width="14"></iconify-icon>' + (blenderReady ? "建模并生成工程六视图" : "Blender 未就绪");

    // 两个生图入口各自的前置条件不同：参考图生图要有一张参考图，模型生图要有 Blender 出基准图。
    // 两条都要 ComfyUI 在线，所以 IMAGE 能力缺失时一起禁用，并把原因写进 title。
    var imageReady = !!(state.capabilities.image && state.capabilities.image.available);
    var controlReady = !!((state.capabilities.image || {}).controlnet || {}).available;
    var hasReferences = (asset.references || []).length > 0;
    var conceptButton = byId("studio3dConceptButton");
    var renderButton = byId("studio3dRenderImageButton");
    conceptButton.disabled = !!job || !imageReady || !hasReferences;
    renderButton.disabled = !!job || !imageReady || !blenderReady || !controlReady;
    conceptButton.title = !imageReady ? "ComfyUI 未就绪" : (hasReferences ? "" : "这个资产还没有参考图，先在下面传一张");
    // 模型生图现在是「Blender 出深度图 → ControlNet 锁结构 → 重绘」，缺 ControlNet 就没有结构约束，
    // 与其画出一张结构对不上的图，不如直接禁用并把原因写在 title 上。
    renderButton.title = !imageReady ? "ComfyUI 未就绪"
      : !blenderReady ? "Blender 未就绪"
      : !controlReady ? "ControlNet 未就位，模型生图需要它来锁结构"
      : "先渲染结构基准图，再由 ControlNet 锁结构重绘";

    var sectionButton = byId("studio3dSectionButton");
    sectionButton.disabled = !!job || !imageReady || !blenderReady;
    sectionButton.title = !imageReady ? "ComfyUI 未就绪"
      : !blenderReady ? "Blender 未就绪"
      : "Blender 沿装配轴切开模型出剖面图，再交给工作流上材质";
  }

  function emptyPreview(icon, title, detail) {
    return '<div class="flex h-full min-h-56 flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-black/10 p-8 text-center"><iconify-icon icon="lucide:' + icon + '" width="32" class="text-slate-700"></iconify-icon><p class="mt-3 text-sm font-semibold text-slate-400">' + html(title) + '</p><p class="mt-1 max-w-md text-[11px] leading-5 text-slate-600">' + html(detail) + '</p></div>';
  }
  function renderReferences(asset) {
    var refs = asset.references || [];
    if (!refs.length) return emptyPreview("images", "还没有参考图", "右侧可手动上传；故事板底图与概念六视图也会自动同步到这里。参考越明确，建模规划越可靠。");
    var role = { appearance: "外观", shape: "形态", material: "材质", detail: "细节", scale: "尺度", orthographic: "正交", sketch: "草图" };
    return '<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">' + refs.map(function (item) {
      return '<figure class="overflow-hidden rounded-xl border border-white/10 bg-black/25"><div class="aspect-square bg-black/30"><img src="' + html(item.url) + '" class="h-full w-full object-contain" loading="lazy"></div><figcaption class="flex items-center justify-between gap-2 border-t border-white/[0.07] px-2.5 py-2"><span class="truncate text-[10px] text-slate-400">' + html(item.original_name) + '</span><span class="shrink-0 rounded bg-cyan-400/10 px-1.5 py-0.5 text-[9px] text-cyan-300">' + html(role[item.role] || item.role) + '</span></figcaption></figure>';
    }).join("") + '</div>';
  }
  function renderGeometry(asset) {
    var order = [["front", "前"], ["back", "后"], ["left", "左"], ["right", "右"], ["top", "顶"], ["bottom", "底"]];
    var latest = {};
    (asset.artifacts || []).forEach(function (item) {
      if (item.kind === "geometry_view" && item.metadata && item.metadata.direction) latest[item.metadata.direction] = item;
    });
    var count = Object.keys(latest).length;
    if (!count) return emptyPreview("scan", "还没有工程六视图", "点击右侧“建模并生成工程六视图”。这六张图来自同一个 Blender 几何体，不是六次独立生图。");
    return '<div class="mb-3 flex items-center justify-between rounded-lg border border-emerald-400/15 bg-emerald-400/[0.04] px-3 py-2 text-[10px] text-emerald-200"><span>同源几何 · 正交相机 · ' + count + '/6 已完成</span><span>Geometry verified</span></div><div class="grid grid-cols-2 gap-3 xl:grid-cols-3">' + order.map(function (entry) {
      var item = latest[entry[0]];
      return '<figure class="relative overflow-hidden rounded-xl border ' + (item ? "border-cyan-400/20" : "border-white/10") + ' bg-black/30"><div class="aspect-square">' + (item ? '<img src="' + html(item.url) + '" class="h-full w-full object-contain" loading="lazy">' : '<div class="grid h-full place-items-center text-xs text-slate-700">待生成</div>') + '</div><figcaption class="absolute inset-x-0 bottom-0 bg-black/70 px-2 py-1.5 text-center text-[10px] text-slate-300">' + entry[1] + '视图 · ' + entry[0] + '</figcaption></figure>';
    }).join("") + '</div>';
  }
  function renderFiles(asset) {
    var files = (asset.artifacts || []).filter(function (item) { return item.kind.indexOf("model") === 0 || item.kind.indexOf("source_") === 0; });
    if (!files.length) return emptyPreview("file-box", "还没有三维文件", "可从右侧导入白模，也可以让 Blender 根据描述与参考图生成 GLB / BLEND 资产。");
    return '<div class="space-y-2">' + files.slice().reverse().map(function (item) {
      var name = (item.metadata && item.metadata.original_name) || item.stored_path.split(/[\\/]/).pop();
      return '<a href="' + html(item.url) + '" download class="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.025] p-3 transition hover:border-cyan-400/30 hover:bg-cyan-400/[0.04]"><span class="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-cyan-400/10 text-cyan-300"><iconify-icon icon="lucide:file-box" width="18"></iconify-icon></span><span class="min-w-0 flex-1"><span class="block truncate text-xs font-semibold text-slate-300">' + html(name) + '</span><span class="mt-1 block truncate text-[10px] text-slate-600">' + html(item.kind) + ' · ' + html(item.stored_path) + '</span></span><iconify-icon icon="lucide:download" width="15" class="text-slate-500"></iconify-icon></a>';
    }).join("") + '</div>';
  }
  function renderConcepts(asset) {
    var artifacts = asset.artifacts || [];
    var concepts = artifacts.filter(function (item) { return item.kind === "concept_view"; });
    var renders = artifacts.filter(function (item) { return item.kind === "render_view" || item.kind === "section_view"; });
    if (!concepts.length && !renders.length) {
      return emptyPreview("sparkles", "还没有 AI 效果图", "右侧「参考图生图」拿已上传的参考图直接出图；「模型生图」先让 Blender 渲染结构基准图，再交给 Qwen-Image 补材质与光影。两条都会把产物留在这个资产下。");
    }
    var blocks = [];
    if (concepts.length) {
      blocks.push('<p class="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-violet-300/80">AI 效果图</p>');
      blocks.push('<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">' + concepts.slice().reverse().map(function (item) {
        var origin = (item.metadata && item.metadata.source) === "model" ? "模型渲染后重绘" : "参考图重绘";
        return '<figure class="overflow-hidden rounded-xl border border-violet-400/20 bg-black/25"><a href="' + html(item.url) + '" target="_blank" rel="noopener"><div class="aspect-square bg-black/30"><img src="' + html(item.url) + '" class="h-full w-full object-contain" loading="lazy"></div></a><figcaption class="border-t border-white/[0.07] px-2.5 py-2 text-[10px] text-slate-400">' + html(origin) + '</figcaption></figure>';
      }).join("") + '</div>');
    }
    if (renders.length) {
      // 基准图和效果图分开展示：这张是 Blender 从真实几何体渲出来的，结构可核对，
      // 效果图再好看也只是画出来的，两者不能混为一谈。
      blocks.push('<p class="mb-2 mt-5 text-[10px] font-bold uppercase tracking-[0.16em] text-cyan-300/80">结构基准图</p>');
      blocks.push('<div class="grid gap-3 sm:grid-cols-3">' + renders.map(function (item) {
        var view = (item.metadata && item.metadata.view) || "view";
        return '<figure class="overflow-hidden rounded-xl border border-white/10 bg-black/25"><a href="' + html(item.url) + '" target="_blank" rel="noopener"><div class="aspect-square bg-black/30"><img src="' + html(item.url) + '" class="h-full w-full object-contain" loading="lazy"></div></a><figcaption class="border-t border-white/[0.07] px-2.5 py-2 text-[10px] text-slate-400">' + html(view) + '</figcaption></figure>';
      }).join("") + '</div>');
    }
    return blocks.join("");
  }
  function clip(value, size) {
    var text = String(value == null ? "" : value);
    return text.length > size ? text.slice(0, size - 1) + "…" : text;
  }

  // 中心是资产，外圈是它的图和零件。形状照 Neo4j 里的真实关系画，不另外造一套。
  function renderGraph(asset) {
    if (!state.graph.loaded) {
      return emptyPreview("network", state.graph.loading ? "正在读取资产图谱" : "打开资产图谱", "从 Neo4j 读取这个资产的中心节点、七个子节点与零件层级。");
    }
    if (state.graph.error) {
      return emptyPreview("triangle-alert", "图谱读不到", state.graph.error);
    }
    var meta = asset.metadata || {};
    var centerId = meta.graph_id || meta.library_id || "";
    var byId = {};
    (state.graph.nodes || []).forEach(function (node) { byId[node.id] = node; });
    var center = centerId ? byId[centerId] : null;
    if (!center) {
      // 早于「写回 graph_id」那次改动的资产，元数据里没有 id，按名字兜底匹配
      center = (state.graph.nodes || []).filter(function (node) {
        return node.type === "entity" && node.label === asset.name;
      })[0] || null;
      if (center) centerId = center.id;
    }
    if (!center) {
      return emptyPreview("network", "这个资产还没进图谱", "跑一次生成作业（效果图、六视图或拆件）就会自动入库并建图。也可以去右下「从素材库复用」把别处做过的直接拿过来。");
    }

    var children = (state.graph.edges || []).filter(function (edge) { return edge.from === centerId; });
    var rank = { HAS_IMAGE: 0, HAS_PART: 1, HAS_TAG: 2 };
    var ordered = children.slice().sort(function (a, b) {
      return (rank[a.relation] === undefined ? 9 : rank[a.relation]) - (rank[b.relation] === undefined ? 9 : rank[b.relation]);
    });
    var palette = { image: "#22d3ee", part: "#fbbf24", tag: "#8b93a7" };
    var cx = 450, cy = 300, radius = 205;
    var svg = ['<svg viewBox="0 0 900 600" class="w-full" style="max-height:60vh">'];
    ordered.forEach(function (edge, index) {
      var node = byId[edge.to] || { label: edge.to, type: "image" };
      var angle = (Math.PI * 2 * index / Math.max(1, ordered.length)) - Math.PI / 2;
      var x = cx + Math.cos(angle) * radius;
      var y = cy + Math.sin(angle) * radius;
      var color = palette[node.type] || palette.image;
      svg.push('<line x1="' + cx + '" y1="' + cy + '" x2="' + x.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="' + color + '" stroke-opacity="0.3" stroke-width="1.5"/>');
      svg.push('<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="35" fill="#0d1019" stroke="' + color + '" stroke-opacity="0.55" stroke-width="1.5"/>');
      svg.push('<text x="' + x.toFixed(1) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="middle" font-size="11" fill="' + color + '">' + html(clip(node.label, 6)) + '</text>');
    });
    svg.push('<circle cx="' + cx + '" cy="' + cy + '" r="56" fill="#111520" stroke="#22d3ee" stroke-width="2"/>');
    svg.push('<text x="' + cx + '" y="' + (cy + 4) + '" text-anchor="middle" font-size="12" font-weight="600" fill="#a5f3fc">' + html(clip(center.label, 7)) + '</text>');
    svg.push('</svg>');

    var counts = { image: 0, part: 0, tag: 0 };
    ordered.forEach(function (edge) {
      var node = byId[edge.to] || {};
      counts[node.type] = (counts[node.type] || 0) + 1;
    });
    return '<div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">' +
      '<span class="rounded-md border border-cyan-400/20 bg-cyan-400/[0.07] px-2 py-0.5 text-cyan-200">中心节点 · ' + html(center.label) + '</span>' +
      '<span class="text-cyan-300">图 ' + counts.image + '</span>' +
      '<span class="text-amber-300">零件 ' + counts.part + '</span>' +
      '<span class="text-slate-400">标签 ' + counts.tag + '</span>' +
      '<span class="text-slate-600">零件挂在中心节点下，还能再往下拆子零件</span></div>' + svg.join("");
  }

  async function loadGraph(force) {
    if (state.graph.loading || !state.open) return;
    if (state.graph.loaded && !force) return;
    state.graph.loading = true;
    state.graph.error = "";
    renderPreview();
    try {
      var data = await request("/api/v2/library/graph");
      state.graph.nodes = data.nodes || [];
      state.graph.edges = data.edges || [];
      state.graph.loaded = true;
      if (data.available === false) state.graph.error = "Neo4j 未连接，图谱暂时读不到";
    } catch (error) {
      state.graph.loaded = true;
      state.graph.error = error.message;
    } finally {
      state.graph.loading = false;
      renderPreview();
    }
  }

  async function librarySearch() {
    var box = byId("studio3dLibraryQuery");
    var host = byId("studio3dLibraryResults");
    host.innerHTML = '<p class="px-1 py-2 text-[10px] text-slate-600">搜索中…</p>';
    try {
      var data = await request("/api/v2/library/search?q=" + encodeURIComponent(box ? box.value.trim() : "") + "&limit=12");
      state.library = data.entries || [];
      renderLibraryResults();
    } catch (error) {
      host.innerHTML = '<p class="px-1 py-2 text-[10px] text-red-300/80">' + html(error.message) + '</p>';
    }
  }

  function renderLibraryResults() {
    var host = byId("studio3dLibraryResults");
    var rows = state.library || [];
    if (!rows.length) {
      host.innerHTML = '<p class="px-1 py-2 text-[10px] text-slate-600">没有命中的素材。作业完成后会自动入库，先去出图或建模。</p>';
      return;
    }
    host.innerHTML = rows.map(function (row) {
      var file = String(row.file || "");
      var thumb = file.indexOf("assets/") === 0
        ? '<img src="/' + html(file) + '" class="h-9 w-9 shrink-0 rounded-md object-cover" loading="lazy">'
        : '<span class="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-white/[0.05] text-slate-600"><iconify-icon icon="lucide:image-off" width="13"></iconify-icon></span>';
      return '<div class="flex items-center gap-2 rounded-lg border border-white/[0.07] bg-black/20 px-2 py-1.5">' + thumb +
        '<span class="min-w-0 flex-1"><span class="block truncate text-[11px] font-semibold text-slate-300">' + html(row.name) + '</span>' +
        '<span class="block truncate text-[9px] text-slate-600">' + html(row.tags || "无标签") + ' · ' + ((row.images || []).length) + ' 张图</span></span>' +
        '<button data-studio-adopt="' + html(row.id) + '" class="shrink-0 rounded-md border border-emerald-400/25 bg-emerald-400/10 px-2 py-1 text-[10px] font-semibold text-emerald-200 transition hover:bg-emerald-400/20">复用</button></div>';
    }).join("");
  }

  async function libraryAdopt(entryId) {
    if (!state.studioProjectId) { notify("三维项目还没就绪", "err"); return; }
    try {
      var data = await request("/api/v2/library/adopt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: state.studioProjectId, entry_id: entryId }),
      });
      var asset = data.asset || {};
      notify("已复用「" + (asset.name || "") + "」到本项目");
      state.selectedAssetId = asset.id || state.selectedAssetId;
      await load(true);
    } catch (error) { notify(error.message, "err", 5500); }
  }

  var PART_KINDS = [
    ["part", "零件"], ["equipment", "设备"], ["prop", "道具"], ["assembly", "装配体"],
    ["product", "产品"], ["vehicle", "车辆"], ["character", "角色"], ["environment", "场景"],
  ];

  function renderParts(asset) {
    if (!state.parts.loaded || state.parts.assetId !== asset.id) {
      return emptyPreview("package", state.parts.loading ? "正在读取零件" : "打开零件确认", "读取这个装配体拆出来的零件。");
    }
    if (state.parts.error) {
      return emptyPreview("triangle-alert", "零件读不到", state.parts.error);
    }
    var rows = state.parts.rows || [];
    if (!rows.length) {
      return emptyPreview("package", "这个资产下面没有零件", "零件来自「导入白模并拆件」：上传装配体之后，拆出来的每一件都会出现在这里等你确认。");
    }
    var pending = rows.filter(function (row) { return row.status === "pending_review"; }).length;
    var head = '<div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">' +
      '<span class="rounded-md border border-amber-400/25 bg-amber-400/[0.07] px-2 py-0.5 text-amber-200">待确认 ' + pending + '</span>' +
      '<span class="text-slate-500">共 ' + rows.length + ' 件</span>' +
      '<span class="text-slate-600">确认前不入图谱：源文件里的对象名多是 Body1 / Solid003 这种，人工过一遍才是能用的零件名</span></div>';

    var body = rows.map(function (row) {
      var done = row.status !== "pending_review";
      var options = PART_KINDS.map(function (pair) {
        return '<option value="' + pair[0] + '"' + (row.kind === pair[0] ? " selected" : "") + ">" + pair[1] + "</option>";
      }).join("");
      var meta = row.metadata || {};
      var size = (meta.bounds && meta.bounds.size) ? meta.bounds.size.map(function (v) { return Math.round(v * 100) / 100; }).join(" × ") : "";
      var source = meta.source_object ? "源对象 " + meta.source_object : "";
      return '<div class="rounded-xl border ' + (done ? "border-emerald-400/20" : "border-amber-400/25") + ' bg-white/[0.025] p-3">' +
        '<div class="flex items-center gap-2">' +
        '<span class="shrink-0 rounded-md border px-2 py-0.5 text-[10px] ' + (done ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200" : "border-amber-400/25 bg-amber-400/10 text-amber-200") + '">' + (done ? "已确认" : "待确认") + "</span>" +
        '<input data-part-name="' + html(row.id) + '" value="' + html(row.name) + '" class="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#111119] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-cyan-400/50">' +
        "</div>" +
        '<div class="mt-2 flex items-center gap-2">' +
        '<select data-part-kind="' + html(row.id) + '" class="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#111119] px-2 py-1.5 text-[11px] text-slate-300 outline-none">' + options + "</select>" +
        '<button data-part-confirm="' + html(row.id) + '" class="shrink-0 rounded-lg border border-emerald-400/25 bg-emerald-400/10 px-3 py-1.5 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-400/20">' + (done ? "重新确认" : "确认这一件") + "</button>" +
        "</div>" +
        (size || source ? '<p class="mt-2 text-[10px] text-slate-600">' + html([size ? "尺寸 " + size : "", source].filter(Boolean).join(" · ")) + "</p>" : "") +
        "</div>";
    }).join("");

    return head + '<div class="space-y-2">' + body + "</div>";
  }

  async function loadParts(assetId, force) {
    if (!assetId || !state.open) return;
    if (state.parts.assetId === assetId && state.parts.loaded && !force) return;
    state.parts.assetId = assetId;
    state.parts.loading = true;
    state.parts.error = "";
    renderPreview();
    try {
      var data = await request("/api/v2/assets/" + encodeURIComponent(assetId) + "/parts");
      state.parts.rows = data.parts || [];
      state.parts.loaded = true;
    } catch (error) {
      state.parts.loaded = true;
      state.parts.error = error.message;
    } finally {
      state.parts.loading = false;
      renderPreview();
    }
  }

  async function confirmPart(assetId) {
    var nameBox = document.querySelector('[data-part-name="' + assetId + '"]');
    var kindBox = document.querySelector('[data-part-kind="' + assetId + '"]');
    var payload = {};
    if (nameBox) payload.name = nameBox.value.trim();
    if (kindBox) payload.kind = kindBox.value;
    try {
      await request("/api/v2/assets/" + encodeURIComponent(assetId) + "/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      notify("已确认「" + (payload.name || "零件") + "」，进图谱了");
      await loadParts(state.parts.assetId, true);
    } catch (error) { notify(error.message, "err", 5500); }
  }

  function renderPreview() {
    var asset = selectedAsset();
    document.querySelectorAll(".studio3d-tab").forEach(function (button) {
      var active = button.getAttribute("data-studio-preview") === state.preview;
      button.className = "studio3d-tab rounded-md px-3 py-1.5 text-[11px] font-semibold transition " + (active ? "bg-cyan-400 text-[#08101c]" : "text-slate-400 hover:text-slate-200");
    });
    byId("studio3dPreviewTitle").textContent = asset ? asset.name : "未选择资产";
    byId("studio3dPreviewMeta").textContent = asset ? kindLabel(asset.kind) + " · " + statusMeta(asset.status)[0] : "—";
    if (!asset) { byId("studio3dPreview").innerHTML = emptyPreview("mouse-pointer-2", "选择资产", "从左侧项目资产树选择一项。"); return; }
    byId("studio3dPreview").innerHTML = state.preview === "geometry" ? renderGeometry(asset) : state.preview === "files" ? renderFiles(asset) : state.preview === "concepts" ? renderConcepts(asset) : state.preview === "graph" ? renderGraph(asset) : state.preview === "parts" ? renderParts(asset) : renderReferences(asset);
  }

  function renderJobs() {
    var active = state.jobs.filter(function (job) { return job.status === "queued" || job.status === "running"; });
    byId("studio3dJobSummary").textContent = active.length ? active.length + " 个任务执行中" : (state.jobs.length ? "最近 " + state.jobs.length + " 个任务" : "暂无任务");
    byId("studio3dJobs").innerHTML = state.jobs.slice(0, 12).map(function (job) {
      var color = job.status === "succeeded" ? "bg-emerald-400" : job.status === "failed" || job.status === "blocked" ? "bg-red-400" : "bg-amber-400";
      var label = job.kind === "model_and_six_views" ? "建模 / 工程六视图" : job.kind === "reference_to_image" ? "参考图生图" : job.kind === "model_to_image" ? "模型生图" : "白模拆件";
      return '<div class="flex items-center gap-2 rounded-lg border border-white/[0.07] bg-black/20 px-2.5 py-2"><span class="h-1.5 w-1.5 shrink-0 rounded-full ' + color + (job.status === "running" ? " animate-pulse" : "") + '"></span><span class="min-w-0 flex-1"><span class="block truncate text-[10px] text-slate-300">' + label + ' · ' + html(job.stage || job.status) + '</span>' + (job.error ? '<span class="block truncate text-[9px] text-red-300/80" title="' + html(job.error) + '">' + html(job.error) + '</span>' : '') + '</span><span class="text-[9px] tabular-nums text-slate-600">' + (job.progress || 0) + '%</span></div>';
    }).join("");
  }
  function renderAll() {
    renderCapabilities(); renderAssetTree(); renderInspector(); renderPreview(); renderJobs();
  }
  function schedulePoll() {
    clearTimeout(state.timer);
    if (!state.open) return;
    var busy = state.jobs.some(function (job) { return job.status === "queued" || job.status === "running"; });
    state.timer = setTimeout(function () { load(false); }, busy ? 1800 : 10000);
  }

  async function load(showError) {
    if (state.loading) {
      // 首次同步要拉一遍项目资产（Neo4j / ComfyUI 没起时更慢）。这期间点刷新
      // 以前是直接 return —— 不发请求、不提示，用户以为按钮坏了。
      if (showError) notify("正在同步项目资产，稍等一下", "ok", 3000);
      return;
    }
    if (!state.open) return;
    state.loading = true;
    try {
      var query = state.projectId ? "?project_id=" + encodeURIComponent(state.projectId) : "";
      var data = await request("/api/studio/project" + query);
      state.studioProjectId = data.project.id;
      state.assets = data.assets || [];
      state.jobs = data.jobs || [];
      state.capabilities = data.capabilities || {};
      byId("studio3dProjectName").textContent = (data.project.name || "当前项目") + " · 与导演台项目同步";
      if (state.preferredDirectorAssetId) {
        var preferred = state.assets.find(function (asset) { return asset.director_asset_id === state.preferredDirectorAssetId; });
        if (preferred) state.selectedAssetId = preferred.id;
        state.preferredDirectorAssetId = "";
      }
      if (!selectedAsset() && state.assets.length && !state.creating) state.selectedAssetId = state.assets[0].id;
      renderAll();
      if (data.warnings && data.warnings.length && showError) notify(data.warnings[0], "err", 5000);
    } catch (error) {
      if (showError !== false) notify("三维资产台：" + error.message, "err", 5000);
      byId("studio3dPreview").innerHTML = emptyPreview("triangle-alert", "三维资产服务不可用", error.message);
    } finally {
      state.loading = false;
      schedulePoll();
    }
  }

  function open(projectId, directorAssetId) {
    state.open = true;
    state.projectId = projectId || window.currentProjectId || "";
    state.creating = false;
    state.preferredDirectorAssetId = directorAssetId || "";
    byId("studio3dPanel").classList.remove("hidden");
    byId("studio3dPreview").innerHTML = emptyPreview("loader-circle", "正在同步项目资产", "首次打开会把故事板底图与概念视图复制到项目的三维资产库中。");
    load(true);
  }
  function close() {
    state.open = false;
    clearTimeout(state.timer);
    byId("studio3dPanel").classList.add("hidden");
  }

  async function uploadReferences(files) {
    var asset = selectedAsset();
    if (!asset || !files.length) return;
    var role = byId("studio3dRefRole").value;
    try {
      for (var i = 0; i < files.length; i++) {
        await request("/api/v2/assets/" + encodeURIComponent(asset.id) + "/references?role=" + encodeURIComponent(role), {
          method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(files[i].name) }, body: files[i]
        });
      }
      notify("已上传 " + files.length + " 张参考图");
      await load(true);
    } catch (error) { notify(error.message, "err", 5000); }
  }
  function beginCreate() {
    state.creating = true;
    state.selectedAssetId = "";
    renderAll();
    setTimeout(function () { byId("studio3dCreateName").focus(); }, 0);
  }
  function chooseCreateImages() {
    var name = byId("studio3dCreateName").value.trim();
    if (!name) { notify("请先填写资产名称", "err"); byId("studio3dCreateName").focus(); return; }
    state.pendingCreate = {
      project_id: state.projectId || window.currentProjectId || "",
      name: name,
      kind: byId("studio3dCreateKind").value,
      description: byId("studio3dCreateDescription").value.trim(),
    };
    byId("studio3dRefInput").click();
  }
  async function createAssetAndUpload(files) {
    var payload = state.pendingCreate;
    state.pendingCreate = null;
    if (!payload || !files.length) return;
    try {
      var data = await request("/api/studio/assets", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
      });
      state.studioProjectId = data.project.id;
      state.assets = data.assets || [];
      state.jobs = data.jobs || [];
      state.capabilities = data.capabilities || {};
      state.selectedAssetId = data.created_studio_asset_id;
      state.creating = false;
      byId("studio3dCreateName").value = "";
      byId("studio3dCreateDescription").value = "";
      renderAll();
      if (typeof window.restoreState === "function") window.restoreState();
      await uploadReferences(files);
    } catch (error) { notify("新建资产失败：" + error.message, "err", 5500); }
  }
  async function importModel(file) {
    var asset = selectedAsset();
    if (!asset || !file || !state.studioProjectId) return;
    try {
      await request("/api/v2/projects/" + encodeURIComponent(state.studioProjectId) + "/imports?asset_id=" + encodeURIComponent(asset.id), {
        method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) }, body: file
      });
      notify("白模已进入拆件队列");
      await load(true);
    } catch (error) { notify(error.message, "err", 5500); }
  }
  async function modelAsset() {
    var asset = selectedAsset();
    if (!asset) return;
    try {
      await request("/api/v2/assets/" + encodeURIComponent(asset.id) + "/model", { method: "POST" });
      state.preview = "geometry";
      notify("Blender 生产任务已入队");
      await load(true);
    } catch (error) { notify(error.message, "err", 5500); }
  }

  function conceptPrompt() {
    var box = byId("studio3dConceptPrompt");
    return box ? box.value.trim() : "";
  }
  async function conceptImage() {
    var asset = selectedAsset();
    if (!asset) return;
    try {
      await request("/api/v2/assets/" + encodeURIComponent(asset.id) + "/concept_image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: conceptPrompt() }),
      });
      state.preview = "concepts";
      notify("参考图生图已入队");
      await load(true);
    } catch (error) { notify(error.message, "err", 5500); }
  }
  async function modelImage() {
    var asset = selectedAsset();
    if (!asset) return;
    try {
      await request("/api/v2/assets/" + encodeURIComponent(asset.id) + "/render_image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: conceptPrompt() }),
      });
      state.preview = "concepts";
      notify("模型生图已入队：先渲染结构基准图，再重绘成效果图");
      await load(true);
    } catch (error) { notify(error.message, "err", 5500); }
  }

  async function sectionImage() {
    var asset = selectedAsset();
    if (!asset) return;
    try {
      await request("/api/v2/assets/" + encodeURIComponent(asset.id) + "/section_image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: conceptPrompt() }),
      });
      state.preview = "concepts";
      notify("剖面生图已入队：先切开模型，再交给工作流上材质");
      await load(true);
    } catch (error) { notify(error.message, "err", 5500); }
  }

  byId("btnStudio3D").addEventListener("click", function () { open(window.currentProjectId || "", ""); });
  byId("studio3dClose").addEventListener("click", close);
  document.querySelector("[data-studio-close]").addEventListener("click", close);
  byId("studio3dRefresh").addEventListener("click", function () { load(true); });
  byId("studio3dNewAsset").addEventListener("click", beginCreate);
  byId("studio3dQuickUpload").addEventListener("click", function () {
    if (selectedAsset()) { state.pendingCreate = null; byId("studio3dRefInput").click(); }
    else beginCreate();
  });
  byId("studio3dCreateButton").addEventListener("click", chooseCreateImages);
  byId("studio3dAssets").addEventListener("click", function (event) {
    var button = event.target.closest("[data-studio-asset-id]");
    if (!button) return;
    state.creating = false;
    state.selectedAssetId = button.getAttribute("data-studio-asset-id");
    renderAll();
  });
  document.querySelectorAll("[data-studio-preview]").forEach(function (button) {
    button.addEventListener("click", function () {
      state.preview = button.getAttribute("data-studio-preview");
      if (state.preview === "graph") loadGraph(false);
      if (state.preview === "parts") loadParts(state.selectedAssetId, false);
      renderPreview();
    });
  });
  byId("studio3dRefButton").addEventListener("click", function () { byId("studio3dRefInput").click(); });
  byId("studio3dRefInput").addEventListener("change", function () {
    var files = Array.from(this.files || []);
    this.value = "";
    if (state.pendingCreate) createAssetAndUpload(files); else uploadReferences(files);
  });
  byId("studio3dImportButton").addEventListener("click", function () { byId("studio3dImportInput").click(); });
  byId("studio3dImportInput").addEventListener("change", function () { var file = (this.files || [])[0]; this.value = ""; importModel(file); });
  byId("studio3dModelButton").addEventListener("click", modelAsset);
  byId("studio3dConceptButton").addEventListener("click", conceptImage);
  byId("studio3dRenderImageButton").addEventListener("click", modelImage);
  byId("studio3dSectionButton").addEventListener("click", sectionImage);
  byId("studio3dLibrarySearch").addEventListener("click", librarySearch);
  byId("studio3dLibraryQuery").addEventListener("keydown", function (event) {
    if (event.key === "Enter") librarySearch();
  });
  byId("studio3dLibraryResults").addEventListener("click", function (event) {
    var button = event.target.closest("[data-studio-adopt]");
    if (!button) return;
    libraryAdopt(button.getAttribute("data-studio-adopt"));
  });
  byId("studio3dPreview").addEventListener("click", function (event) {
    var button = event.target.closest("[data-part-confirm]");
    if (!button) return;
    confirmPart(button.getAttribute("data-part-confirm"));
  });
  document.addEventListener("keydown", function (event) { if (event.key === "Escape" && state.open) close(); });

  window.DirectorAssetStudio = { open: open, close: close, refresh: function () { return load(true); } };
})();

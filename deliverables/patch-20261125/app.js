// 导演台前端逻辑（Tailwind 设计 + 真实后端功能）
var scenes = [];
var curIdx = -1;
var docxB64 = null;
var docxFilename = "";
var docxReading = null;
var genAllStop = false;
var needAudio = true;
var subtitleOn = true;
var chainFrames = false;
var bridgeOn = true;
var PAGE_SIZE = 1;
var curPage = 0;
var tagsMap = {};
var currentAssets = [];
var assetLibraryPickTarget = "";
var assetLibraryPickBusy = false;
var currentProjectId = "";
var character = { name: "", description: "", image: null };
var scene = { name: "", description: "", image: null };
var equipment = { name: "", description: "", image: null };   // 工业场景的主资产：设备/产品
// 素材池：角色/场景/设备不再是「每类一个」，而是任意条数的池子。上面三个单例保留为
// 「每类第一条」，全局设置面板继续编辑它们（见 restoreState 里的 fallbackAssets）。
// 每个镜头用 scene.refs 按顺序引用池子里的素材，顺序即 <Subject N> 的编号。
var assets = [];
var globalNeg = "";
var videoModel = "MiniMax H3";
var WAN_MODE_STEPS = { "标准": 30, "均衡": 20, "高清": 40, "极速": 10 };
var WAN14_MODE_STEPS = { "标准": 20, "均衡": 20, "高清": 30, "极速": 10 };
var S2V_MODE_STEPS = { "标准": 10, "均衡": 10, "高清": 15, "极速": 6 };

var DEFAULT_SETTINGS = {
  theme: "violet",
  deepseek_key: "",
  deepseek_url: "https://api.deepseek.com",
  deepseek_model: "deepseek-chat",
  qwen_key: "",
  qwen_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  qwen_model: "qwen3-vl-plus",
  // 会调 API 的三个 agent 各配各的（engine/model/api_key/base_url），渲染在「设置 → Agent 模型」
  agent_models: {},
  // 本地 ComfyUI 的出图 agent（文生图 / 资产出图）选的是哪个权重文件，可选值来自 /api/agents
  local_models: {},
  // 视频模型有自己那个顶部下拉，不跟出图模型混在一起
  video_model: "MiniMax H3",
  style_suffix: "电影质感，真实实拍风格，无字幕无水印。",
  script_prompt: "你是一名资深视频导演与编剧。根据用户主题生成一个 30 秒以内的短视频分镜脚本。必须输出 Markdown 表格，列名固定为：时间 | 画面 | 台词/文案 | 音效/BGM。5-8 个镜头，每镜 3-8 秒，时间连续（如 0-5s、5-10s）。画面描述要具体、有电影感；台词列用“画外音：…”或“字幕：…”。只输出分镜表本身，不要任何解释或多余文字。",
  tag_prompt: "用一句话描述这张画面，然后给出 4-6 个中文标签词（逗号分隔），格式：描述||标签1,标签2"
};
var settings = {};

function modelStepsFor() {
  if (videoModel === "Wan2.2 5B") return WAN_MODE_STEPS;
  if (videoModel === "Wan2.2 14B") return WAN14_MODE_STEPS;
  if (videoModel === "Wan2.2 S2V") return S2V_MODE_STEPS;
  return MODE_STEPS;
}

// 视频模型从 localStorage 挪进了「Agent 模型」表，旧键 director_video_model 不再读
var VIDEO_MODELS = ["MiniMax H3", "Wan2.2 5B", "Wan2.2 14B", "Wan2.2 S2V"];

function loadVideoModel() {
  videoModel = settings.video_model || "MiniMax H3";
  if (VIDEO_MODELS.indexOf(videoModel) < 0) videoModel = "MiniMax H3";
  var el = $("videoModelSel");
  if (el) el.value = videoModel;
}

function loadToggles() {
  try {
    needAudio = localStorage.getItem("director_need_audio") !== "0";
    subtitleOn = localStorage.getItem("director_subtitle") !== "0";
    chainFrames = localStorage.getItem("director_chain_frames") === "1";
    bridgeOn = localStorage.getItem("director_bridge") !== "0";
  } catch (e) {}
  if ($("gblNeedAudio")) $("gblNeedAudio").checked = needAudio;
  if ($("gblSubtitle")) $("gblSubtitle").checked = subtitleOn;
  if ($("gblChain")) $("gblChain").checked = chainFrames;
  if ($("gblBridge")) $("gblBridge").checked = bridgeOn;
}

function loadSettings() {
  try { settings = JSON.parse(localStorage.getItem("director_settings") || "{}"); } catch (e) { settings = {}; }
  for (var k in DEFAULT_SETTINGS) { if (settings[k] === undefined) settings[k] = DEFAULT_SETTINGS[k]; }
  // deepseek-flash 是思考型模型，拆镜/拆资产这类 JSON 任务会把 token 全花在推理上，
  // 最终 content 为空。旧配置里存过这个默认值的，迁到 deepseek-chat。
  if (settings.deepseek_model === "deepseek-flash") settings.deepseek_model = "deepseek-chat";
  Object.keys(settings.agent_models || {}).forEach(function (id) {
    var c = settings.agent_models[id];
    if (c && c.engine === "deepseek" && c.model === "deepseek-flash") c.model = "deepseek-chat";
  });
  applyTheme();
}
function saveSettings() {
  try { localStorage.setItem("director_settings", JSON.stringify(settings)); } catch (e) {}
}
var THEMES = [
  { id: "violet", name: "紫罗兰", c1: "#6d5cff", c2: "#a855f7" },
  { id: "ocean", name: "深海蓝", c1: "#0ea5e9", c2: "#22d3ee" },
  { id: "jade", name: "翡翠绿", c1: "#10b981", c2: "#2dd4bf" },
  { id: "ember", name: "熔岩橙", c1: "#f97316", c2: "#f59e0b" },
  { id: "rose", name: "蔷薇粉", c1: "#ec4899", c2: "#f43f5e" }
];
function applyTheme() {
  var t = settings.theme || "violet";
  if (!THEMES.some(function (x) { return x.id === t; })) t = "violet";
  settings.theme = t;
  document.documentElement.setAttribute("data-theme", t);
  syncThemePicker();
}
function syncThemePicker() {
  var picker = $("themePicker");
  if (!picker) return;
  picker.querySelectorAll("[data-theme]").forEach(function (b) {
    b.setAttribute("data-active", b.getAttribute("data-theme") === settings.theme ? "1" : "0");
  });
}
// 「Agent 模型」表：/api/agents 回来的注册表 + settings.agent_models 里的用户配置
var agentMeta = [];
var LLM_ENGINES = [["ollama", "本机 Ollama"], ["deepseek", "DeepSeek"], ["qwen", "通义千问"]];
var AM_INP = "w-full rounded-md border border-white/10 bg-[#111119] px-2 py-1 text-[11px] text-slate-200 outline-none focus:border-violet-400/60 disabled:opacity-30";

// 换引擎要把地址和模型一起带过去：留着上一家的地址，就会拿新 key 去敲旧端点，
// 报回来的 401/404 看不出是哪儿错了
var ENGINE_DEFAULTS = {
  ollama:   { url: "http://127.0.0.1:11434", model: "qwen3:8b" },
  deepseek: { url: "https://api.deepseek.com", model: "deepseek-chat" },
  qwen:     { url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen3-vl-plus" }
};

// 本机 Ollama 装了哪些模型。null = 还没问过，[] = 问过但一个都没有。
// loading 是防重复请求用的：切一次引擎下拉就重画一次表，不能每画一次都去打后端。
var ollamaModels = null;
var ollamaModelsErr = "";
var ollamaModelsLoading = false;

// 下拉里带上参数量和体积：qwen3:27b（27B / 15.4GB）比一个光秃秃的名字好认得多
function ollamaModelLabel(m) {
  var bits = [];
  if (m.params) bits.push(m.params);
  if (m.size) bits.push((m.size / 1073741824).toFixed(1) + "GB");
  if (m.quant) bits.push(m.quant);
  return bits.length ? m.name + "（" + bits.join(" / ") + "）" : m.name;
}

async function loadOllamaModels(force) {
  if (ollamaModelsLoading) return;
  if (!force && ollamaModels !== null) return;
  ollamaModelsLoading = true;
  var list = [];
  try {
    var r = await api("/api/ollama/models");
    list = (r && r.ok) ? (r.models || []) : [];
    ollamaModelsErr = (r && !r.ok) ? (r.error || "读不到本机模型列表") : "";
    ollamaModels = list;
    // 出厂默认 qwen3:8b 没装的时候还留着它，下拉里就只会显示「本机没装」，看着像坏了；
    // 换成本机第一个对话模型。用户自己改过的（不是出厂默认值）一律不动，
    // 哪怕它还没 pull 下来 —— 有人就是先填名字再去 pull。
    var names = list.map(function (m) { return m.name; });
    var firstChat = list.filter(function (m) { return !m.embedding; })[0];
    if (firstChat) {
      Object.keys(settings.agent_models || {}).forEach(function (id) {
        var c = settings.agent_models[id];
        if (c && c.engine === "ollama" && c.model === ENGINE_DEFAULTS.ollama.model
            && names.indexOf(c.model) < 0) {
          c.model = firstChat.name;
        }
      });
    }
  } catch (e) {
    ollamaModels = [];
    ollamaModelsErr = "读不到本机 Ollama：" + (e.message || "请求失败");
  }
  ollamaModelsLoading = false;
  syncAgentFields();          // 重画之前先把手上没保存的改动收回来，别让它们被覆盖
  renderAgentModelRows();
}

// 本机 Ollama 的模型一格：能下拉选，装了哪个就列哪个。
// 配置里存的名字本机没装时照样列出来并标注，绝不悄悄换成别的模型。
function ollamaModelSelect(a, cfg) {
  var cur = cfg.model || "";
  var names = (ollamaModels || []).map(function (m) { return m.name; });
  var opts = "";
  if (cur && names.indexOf(cur) < 0) {
    opts += '<option value="' + esc(cur) + '" selected>' + esc(cur) + '（本机没装）</option>';
  }
  (ollamaModels || []).forEach(function (m) {
    opts += '<option value="' + esc(m.name) + '"' + (m.name === cur ? " selected" : "") + '>'
      + esc(ollamaModelLabel(m)) + '</option>';
  });
  if (!opts) {
    var tip = ollamaModels === null ? "检测中…"
      : (ollamaModelsErr ? "读不到本机模型" : "本机没装模型，先 ollama pull 一个");
    opts = '<option value="' + esc(cur) + '">' + esc(tip) + '</option>';
  }
  return '<select data-agent="' + a.id + '" data-f="model" title="'
    + esc(ollamaModelsErr || "本机 Ollama 已装的模型") + '" class="' + AM_INP + '">' + opts + '</select>';
}

// 出图 agent（文生图 / 资产出图）现在选的权重名。可选值只列本机装了的；
// 存的这个名字要是不在列表里（换了机器、删了模型），退回服务端给的默认值，
// 不把跑不通的选项留在界面上。
function localModel(id) {
  var meta = (agentMeta || []).filter(function (a) { return a.id === id; })[0];
  var opts = (meta && meta.options) || [];
  var cur = (settings.local_models || {})[id];
  if (opts.indexOf(cur) >= 0) return cur;
  return (meta && meta.model) || "";
}

// 模型表统一走 agent_models 这一个 payload：对话模型带 key，出图模型只带权重名
function agentModelsPayload() {
  var out = {};
  Object.keys(settings.agent_models || {}).forEach(function (k) { out[k] = settings.agent_models[k]; });
  ["t2i", "assetimg"].forEach(function (id) {
    var m = localModel(id);
    if (m) out[id] = { model: m };
  });
  return out;
}

function agentModelCfg(id) {
  settings.agent_models = settings.agent_models || {};
  if (!settings.agent_models[id]) {
    // 老版本三个 agent 共用上面那张 DeepSeek 卡，第一次进来照着它起一份，不用重新填 key
    settings.agent_models[id] = { engine: "deepseek", model: settings.deepseek_model || "deepseek-chat",
      api_key: settings.deepseek_key || "", base_url: settings.deepseek_url || "https://api.deepseek.com" };
  }
  return settings.agent_models[id];
}

function renderAgentModelRows() {
  var box = $("agentModelRows");
  if (!box || !agentMeta.length) return;
  var needOllama = false;
  box.innerHTML = agentMeta.map(function (a) {
    var cfg = a.kind === "llm" ? agentModelCfg(a.id) : null;
    var head = '<td class="py-1.5 pr-3 whitespace-nowrap text-slate-300">'
      + '<iconify-icon icon="' + esc(a.icon || "lucide:box") + '" width="12" class="mr-1 align-[-2px] '
      + (a.kind === "llm" ? "text-violet-300" : "text-cyan-300") + '"></iconify-icon>'
      + esc(a.name) + '</td>';
    if (a.kind === "none") {
      // 不调模型的 agent：只查素材库、连引用线，没有可配的模型
      return '<tr class="border-t border-white/[0.06]">' + head
        + '<td class="py-1.5 pr-3 text-slate-500">不用模型</td>'
        + '<td class="py-1.5 pr-3 text-slate-400">只查全局素材、接连线</td>'
        + '<td class="py-1.5 pr-3 text-slate-600">—</td><td class="py-1.5 text-slate-600">—</td></tr>';
    }
    if (a.kind !== "llm") {
      // 本地 ComfyUI：权重文件工作是认名字的，装了几个就列几个，没得选就照实写出来。
      // 视频那一行绑的是顶部那个下拉（data-video-model），出图两行各存各的（data-local-model）。
      var cell;
      if (a.options && a.options.length) {
        var isVideo = a.id === "video";
        var cur = isVideo ? (settings.video_model || a.model) : localModel(a.id);
        cell = '<select ' + (isVideo ? "data-video-model" : 'data-local-model="' + esc(a.id) + '"') + ' class="' + AM_INP + '">'
          + a.options.map(function (o) {
              return '<option value="' + esc(o) + '"' + (cur === o ? " selected" : "") + '>' + esc(o) + '</option>';
            }).join("") + '</select>';
      } else {
        cell = '<span class="block truncate px-2 py-1 text-slate-400" title="' + esc(a.model) + '">' + esc(a.model) + '</span>';
      }
      return '<tr class="border-t border-white/[0.06]">' + head
        + '<td class="py-1.5 pr-3 text-slate-500">本地 ComfyUI</td>'
        + '<td class="py-1.5 pr-3">' + cell + '</td>'
        + '<td class="py-1.5 pr-3 text-slate-600">—</td><td class="py-1.5 text-slate-600">—</td></tr>';
    }
    // 本机 Ollama 不吃 key，也没必要填 URL（默认就是本机地址），置灰免得看着像没生效
    var off = cfg.engine === "ollama" ? " disabled" : "";
    // 本机 Ollama 的模型改成下拉：装了哪些就列哪些（连体积参数量一起），不用背名字。
    // 别的引擎是外网服务，模型名多到列不完，还是自由填。
    var modelCell = cfg.engine === "ollama"
      ? ollamaModelSelect(a, cfg)
      : '<input data-agent="' + a.id + '" data-f="model" value="' + esc(cfg.model || "") + '" class="' + AM_INP + '">';
    if (cfg.engine === "ollama") needOllama = true;
    return '<tr class="border-t border-white/[0.06]">' + head
      + '<td class="py-1.5 pr-3"><select data-agent="' + a.id + '" data-f="engine" class="' + AM_INP + '">'
        + LLM_ENGINES.map(function (e) {
            return '<option value="' + e[0] + '"' + (cfg.engine === e[0] ? " selected" : "") + '>' + e[1] + '</option>';
          }).join("") + '</select></td>'
      + '<td class="py-1.5 pr-3">' + modelCell + '</td>'
      + '<td class="py-1.5 pr-3"><input type="password" data-agent="' + a.id + '" data-f="api_key" value="' + esc(cfg.api_key || "") + '" placeholder="留空用环境变量" class="' + AM_INP + '"' + off + '></td>'
      + '<td class="py-1.5"><input data-agent="' + a.id + '" data-f="base_url" value="' + esc(cfg.base_url || "") + '" class="' + AM_INP + '"' + off + '></td></tr>';
  }).join("");
  box.querySelectorAll('select[data-f="engine"]').forEach(function (sel) {
    sel.addEventListener("change", function () { applyEngineDefault(sel.getAttribute("data-agent"), sel.value); });
  });
  // 有行选的是本机 Ollama 才去问模型清单；问过就缓存，切引擎时才强制刷新（可能刚 pull 了新模型）
  if (needOllama) loadOllamaModels(false);
}

function applyEngineDefault(id, engine) {
  var cfg = agentModelCfg(id);
  var d = ENGINE_DEFAULTS[engine];
  cfg.engine = engine;
  if (d) {
    cfg.base_url = d.url;
    // 模型只在它还停在别家默认值时才跟着换，用户自己填过的就留着他填的
    var isStock = !cfg.model || Object.keys(ENGINE_DEFAULTS).some(function (k) { return ENGINE_DEFAULTS[k].model === cfg.model; });
    if (isStock) cfg.model = d.model;
  }
  // 切到本机 Ollama 就重新拉一次清单：刚 ollama pull 完切过来要能看到新模型
  if (engine === "ollama") loadOllamaModels(true);
  renderAgentModelRows();
}

// 只把表里 [data-agent] 的值收回 settings，不碰别的（重画前用，不会顺带触发视频模型切换）
function syncAgentFields() {
  document.querySelectorAll("#agentModelRows [data-agent]").forEach(function (el) {
    var f = el.getAttribute("data-f");
    if (f) agentModelCfg(el.getAttribute("data-agent"))[f] = el.value.trim();
  });
}

function syncAgentModels() {
  syncAgentFields();
  var vm = document.querySelector("#agentModelRows [data-video-model]");
  if (vm) { settings.video_model = vm.value; loadVideoModel(); }   // 顶部那个下拉跟着走
  settings.local_models = settings.local_models || {};
  document.querySelectorAll("#agentModelRows [data-local-model]").forEach(function (el) {
    settings.local_models[el.getAttribute("data-local-model")] = el.value;
  });
}

function fillSettingsForm() {
  $("set_deepseek_key").value = settings.deepseek_key;
  $("set_deepseek_url").value = settings.deepseek_url;
  $("set_deepseek_model").value = settings.deepseek_model;
  $("set_qwen_key").value = settings.qwen_key;
  $("set_qwen_url").value = settings.qwen_url;
  $("set_qwen_model").value = settings.qwen_model;
  $("set_style_suffix").value = settings.style_suffix;
  $("set_script_prompt").value = settings.script_prompt;
  $("set_tag_prompt").value = settings.tag_prompt;
  syncThemePicker();
  if (agentMeta.length) renderAgentModelRows();
  else loadAgents();          // 拉回来之后 loadAgents 会自己把这张表渲染出来
}
function applySettings() {
  settings.deepseek_key = $("set_deepseek_key").value.trim();
  settings.deepseek_url = $("set_deepseek_url").value.trim();
  settings.deepseek_model = $("set_deepseek_model").value.trim();
  settings.qwen_key = $("set_qwen_key").value.trim();
  settings.qwen_url = $("set_qwen_url").value.trim();
  settings.qwen_model = $("set_qwen_model").value.trim();
  settings.style_suffix = $("set_style_suffix").value;
  settings.script_prompt = $("set_script_prompt").value;
  settings.tag_prompt = $("set_tag_prompt").value;
  syncAgentModels();
  saveSettings();
  $("settingsPanel").classList.add("hidden");
  toast("设置已保存", "ok");
}
function resetSettings() {
  settings = {};
  for (var k in DEFAULT_SETTINGS) { settings[k] = DEFAULT_SETTINGS[k]; }
  saveSettings();
  fillSettingsForm();
  applyTheme();
  toast("已恢复默认", "ok");
}
// 「测试连通」用输入框里当次填的值发，不读 settings —— 否则改完得先点保存才敢试。
// 通了只说明 HTTP 层通，思考型模型可能把预算花在思考上，回的内容是空的，所以答复可能为空。
async function testLlm(which) {
  var btn = $(which === "deepseek" ? "btnTestDeepseek" : "btnTestQwen");
  var body = which === "deepseek"
    ? { api_key: $("set_deepseek_key").value.trim(), base_url: $("set_deepseek_url").value.trim(), model: $("set_deepseek_model").value.trim() }
    : { api_key: $("set_qwen_key").value.trim(), base_url: $("set_qwen_url").value.trim(), model: $("set_qwen_model").value.trim() };
  var who = which === "deepseek" ? "DeepSeek" : "通义千问";
  var label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "测试中…";
  try {
    var r = await api("/api/llm_test", body);
    toast(r.ok ? (who + " 连通：" + body.model + "（" + r.ms + "ms" + (r.reply ? "，回：" + r.reply : "，无回复内容") + "）")
               : (who + " 不通：" + (r.error || "未知错误")), r.ok ? "ok" : "err", r.ok ? 4000 : 9000);
  } catch (e) {
    toast(who + " 测试请求发不出去：" + e, "err", 9000);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

var SHOTS = ["远景", "全景", "中景", "近景", "特写", "大特写"];
var CAMERAS = ["固定镜头", "缓慢推近", "缓慢拉远", "水平摇镜", "垂直摇镜", "跟随镜头", "手持晃动", "环绕运镜"];
var ANGLES = ["平视", "仰视", "俯视", "过肩", "鸟瞰"];
var FRAMINGS = ["三分法", "中心构图", "对称构图", "引导线", "框架构图", "对角线", "前景遮挡", "负空间", "重复构图", "深层调度"];
var director = {};   // 项目级导演块，随 /api/state 一起回来，只读不参与生成
var stateLoaded = false;  // /api/state 是否已经回来过：没回来之前空状态显示「读取中」而不是「没有分镜」
var ASPECTS = ["16:9", "9:16", "1:1", "21:9"];
var RESOLUTIONS = ["480p", "720p", "1080p", "2K", "4K"];
var ASPECT_RATIOS = { "16:9": [16, 9], "9:16": [9, 16], "1:1": [1, 1], "21:9": [21, 9] };
var RES_WH = { "480p": 480, "720p": 720, "1080p": 1080, "2K": 1440, "4K": 2160 };
var MODES = ["标准", "均衡", "高清", "极速"];
var MODE_STEPS = { "标准": 25, "均衡": 12, "高清": 32, "极速": 4 };

var SEL = "mt-1 w-full rounded-md border border-white/10 bg-[#111119] px-1.5 py-1.5 text-[11px] text-slate-300 outline-none";
var NUM = "mt-1 w-full rounded-md border border-white/10 bg-[#111119] px-2 py-1.5 text-[11px] text-slate-300 outline-none";
var INP = "mt-1 w-full rounded-md border border-white/10 bg-[#111119] px-2 py-1.5 text-[11px] text-slate-300 outline-none";
var LBL = "text-[10px] text-slate-500";

function $(id) { return document.getElementById(id); }

async function api(path, body) {
  return await uiFetch(path, body);
}

function toast(msg, type, dur) {
  var t = $("toast");
  var isErr = type === "err";
  t.textContent = msg;
  t.classList.remove("hidden");
  t.classList.toggle("border-red-400/40", isErr);
  t.classList.toggle("border-violet-400/30", !isErr);
  // 报错要给人时间读完，并且点一下就能关掉；普通提示保持轻快、不挡操作
  t.classList.toggle("pointer-events-auto", isErr);
  t.classList.toggle("cursor-pointer", isErr);
  t.setAttribute("role", isErr ? "alert" : "status");
  t.setAttribute("aria-live", isErr ? "assertive" : "polite");
  clearTimeout(t._tm);
  t._tm = setTimeout(function () { t.classList.add("hidden"); }, dur || (isErr ? 6000 : 2600));
}

function esc(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function pad2(n) { return (n < 10 ? "0" : "") + n; }
function fmtTC(sec) {
  var m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return pad2(m) + ":" + pad2(s);
}
function shotStartSec(i) {
  var acc = 0;
  for (var k = 0; k < i; k++) { acc += shotLength(scenes[k]) + (bridgeOn ? BRIDGE_SEC : 0); }
  return acc;
}
function opts(arr, cur) {
  var h = "";
  for (var i = 0; i < arr.length; i++) {
    h += '<option value="' + arr[i] + '"' + (arr[i] === cur ? " selected" : "") + '>' + arr[i] + '</option>';
  }
  return h;
}
function clampInt(v, lo, hi, dflt) {
  var n = parseInt(v);
  if (isNaN(n)) n = dflt;
  if (n < lo) n = lo;
  if (n > hi) n = hi;
  return n;
}
function shortTitle(p) {
  var s = String(p || "").trim();
  var m = s.split(/[。，、；;,.：:！？!?]/)[0];
  if (!m) m = s;
  if (m.length > 12) m = m.slice(0, 12) + "…";
  return m || "镜头";
}
function whOf(s) {
  var r = ASPECT_RATIOS[s.aspect] || [16, 9];
  var short = RES_WH[s.resolution] || RES_WH["480p"];
  var snap = videoModel === "Wan2.2 5B" ? 32 : (videoModel === "Wan2.2 14B" || videoModel === "Wan2.2 S2V" ? 16 : 8);
  var w, h;
  if (r[0] >= r[1]) { h = short; w = Math.round(short * r[0] / r[1]); }
  else { w = short; h = Math.round(short * r[1] / r[0]); }
  w = Math.floor(w / snap) * snap;
  h = Math.floor(h / snap) * snap;
  return [Math.max(w, snap), Math.max(h, snap)];
}
function statusInfo(s) {
  if (s.status === "busy") return { text: "生成中", badge: "bg-amber-400/10 text-amber-300", dot: "bg-amber-400 animate-pulse", border: "border-amber-400/25", num: "bg-amber-400/15 text-amber-300" };
  if (s.status === "ok") return { text: "已生成", badge: "bg-emerald-400/10 text-emerald-300", dot: "bg-emerald-400", border: "border-emerald-400/20", num: "bg-emerald-400/15 text-emerald-300" };
  if (s.status === "err") return { text: "失败", badge: "bg-red-400/10 text-red-300", dot: "bg-red-400", border: "border-red-400/25", num: "bg-red-400/15 text-red-300" };
  return { text: "待生成", badge: "bg-slate-500/10 text-slate-500", dot: "bg-slate-500", border: "border-white/[0.08]", num: "bg-white/[0.07] text-slate-400" };
}

function fieldVal(id, field) {
  var el = document.querySelector('[data-id="' + id + '"][data-field="' + field + '"]');
  return el ? el.value : "";
}
var saveTimer = null;

function cleanScene(s) {
  var o = {};
  for (var k in s) { if (k !== "status" && k !== "startedAt" && k !== "run") o[k] = s[k]; }
  return o;
}

function scheduleSaveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveStateNow, 800);
}

async function saveStateNow() {
  try {
    var r = await api("/api/save_scenes", { scenes: scenes.map(cleanScene) });
    if (r.ok) {
      applyLinkedScenes(r.scenes);     // 后端顺手重算的连线要抄回来，不然画布上的边是旧的
      var d = new Date();
      var el = $("lastSaved");
      if (el) el.textContent = "已保存 " + pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
    }
  } catch (e) {}
}

function syncScene(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  if (!document.querySelector('[data-id="' + id + '"][data-field="prompt"]')) return;
  s.prompt = fieldVal(id, "prompt");
  s.shot = fieldVal(id, "shot") || "中景";
  s.camera = fieldVal(id, "camera") || "固定镜头";
  s.angle = fieldVal(id, "angle");
  s.framing = fieldVal(id, "framing");
  s.setting = fieldVal(id, "setting");
  s.move_reason = fieldVal(id, "move_reason");
  s.subject = fieldVal(id, "subject");
  s.action = fieldVal(id, "action");
  s.environment = fieldVal(id, "environment");
  s.lighting = fieldVal(id, "lighting");
  s.sfx = fieldVal(id, "sfx");
  s.aspect = fieldVal(id, "aspect") || "16:9";
  s.resolution = fieldVal(id, "resolution") || "480p";
  s.mode = fieldVal(id, "mode") || "标准";
  s.seconds = clampInt(fieldVal(id, "seconds"), 4, 15, 5);   // 4 秒是 H3 训练域的下沿，3 秒会跑出模型见过的范围
  s.steps = clampInt(fieldVal(id, "steps"), 1, 50, 25);
  s.seed = String(fieldVal(id, "seed")).trim() !== "" ? parseInt(fieldVal(id, "seed")) : null;
  s.subtitle = fieldVal(id, "subtitle");
  s.negative_prompt = fieldVal(id, "negative_prompt");
  var cf = document.querySelector('[data-id="' + id + '"][data-field="use_character_frame"]');
  s.use_character_frame = cf ? cf.checked : !!s.use_character_frame;
  var am = document.querySelector('[data-id="' + id + '"][data-field="auto_match"]');
  s.auto_match = am ? am.checked : !!s.auto_match;
  var sp = document.querySelector('[data-id="' + id + '"][data-field="second_pass"]');
  s.second_pass = sp ? sp.checked : !!s.second_pass;
}

// 项目级导演块：五要素诊断、节拍图、Murch 切点、轴线检查、表演指导、风险建议。
// 整块是「拆分镜」那一步的模型一起交回来的，只给人读，不进提示词；没拆过镜的项目这里是空的。
function directorCardHTML() {
  var d = director || {};
  var beats = d.beats || [];
  var risks = d.risks || [];
  if (!d.diagnosis && !d.cuts && !d.axis && !d.performance && !beats.length && !risks.length) return "";
  var total = 0;
  beats.forEach(function (b) { total += b.seconds || 0; });
  var beatHtml = beats.map(function (b) {
    var pct = total ? Math.max(3, Math.round((b.seconds || 0) / total * 100)) : 0;
    return '<div class="min-w-0 flex-1"><div class="truncate text-[10px] text-slate-400">'
      + esc(b.beat) + (b.shots ? " · 镜" + esc(b.shots) : "") + '</div>'
      + '<div class="mt-1 h-1.5 rounded bg-cyan-400/40" style="width:' + pct + '%"></div>'
      + '<div class="mt-0.5 text-[10px] text-slate-600">' + (b.seconds || 0) + 's</div></div>';
  }).join("");
  function block(title, body) {
    if (!body) return "";
    return '<div class="mt-2"><p class="text-[10px] text-slate-500">' + title + '</p>'
      + '<p class="mt-0.5 whitespace-pre-line text-[11px] leading-5 text-slate-300">' + esc(body) + '</p></div>';
  }
  var riskHtml = risks.map(function (r) {
    var warn = r.level !== "tip";
    return '<p class="mt-1 whitespace-pre-line text-[11px] leading-5 ' + (warn ? "text-amber-200/90" : "text-slate-400") + '">'
      + (warn ? "风险 · " : "建议 · ") + esc(r.text) + '</p>';
  }).join("");
  return '<div class="mb-3 rounded-xl border border-white/10 bg-white/[0.02] p-3">'
    + '<div class="flex items-center justify-between"><span class="text-xs text-slate-400">项目级导演块</span>'
    + '<span class="text-[10px] text-slate-600">只读 · 由拆分镜那一步产出</span></div>'
    + (beatHtml ? '<div class="mt-2 flex gap-1.5">' + beatHtml + '</div>' : "")
    + block("五要素诊断", d.diagnosis)
    + block("Murch 切点", d.cuts)
    + block("轴线检查", d.axis)
    + block("表演指导", d.performance)
    + (riskHtml ? '<div class="mt-2"><p class="text-[10px] text-slate-500">风险与建议</p>' + riskHtml + '</div>' : "")
    + '</div>';
}

function renderScenes() {
  var box = $("scenes");
  box.innerHTML = directorCardHTML();
  var emptyEl = $("scenesEmpty");
  emptyEl.classList.toggle("hidden", scenes.length > 0);
  /* 首屏还没拿到 /api/state 时别急着说「没有分镜」——那会让有分镜的项目先闪一下空状态 */
  if (!scenes.length) {
    emptyEl.innerHTML = stateLoaded
      ? '<iconify-icon icon="lucide:clapperboard" width="42"></iconify-icon>'
        + '<p class="text-sm">点击顶部「导入脚本」粘贴脚本并解析，分镜将显示在这里</p>'
      : '<iconify-icon class="animate-spin" icon="lucide:loader-circle" width="42"></iconify-icon>'
        + '<p class="text-sm">正在读取项目…</p>';
  }
  var framesTotal = 0;
  scenes.forEach(function (s) { framesTotal += (s.states || []).length; });
  // 一次只铺当前这一镜：镜头一多，全部堆在一屏上谁也看不清；翻镜走上面那条分页条、
  // 监视器的上一镜/下一镜，或者下面的时间线。
  var cur = scenes[curIdx];
  if (cur) {
    var div = document.createElement("div");
    div.innerHTML = (cur.states || []).length ? shotGroupHTML(cur, curIdx) : shotCardHTML(cur, curIdx);
    box.appendChild(div.firstElementChild);
  }
  $("shotCount").textContent = scenes.length
    ? scenes.length + " 个镜头" + (framesTotal ? " · " + framesTotal + " 个变化帧" : "") : "";
  renderPager(scenes.length);
  renderTimeline();
  // 故事板默认就是打开的那一屏，所以场景一变它就得跟着重画；第一次还要自己摆正，
  // 否则新用户看到的是左上角一小块，以为什么都没生成出来。
  if (boardView === "board") {
    renderBoard();
    if (!boardInit) { boardInit = true; boardOpenView(); }
  }
}

// ---- 一个镜头算不算出完 ------------------------------------------------------------
//
// 镜头的产物有两种形态：没拆变化帧的是整镜成片（scene.output），拆过的是「相邻两帧一段」的
// 片段（states[i].clip，最后一段不需要）。判定、取片段、算时长三件事必须走同一套，
// 否则「生成全部」说完成了、进度条说还差镜头、合成又说还有镜头未生成。
function shotSegments(s) {
  var frames = s.states || [];
  var out = [];
  for (var i = 0; i < frames.length - 1; i++) out.push({ index: i, frame: frames[i] });
  return out;
}

function shotClips(s) {
  var segs = shotSegments(s);
  if (!segs.length) return s.output ? [s.output] : [];
  var out = [];
  for (var i = 0; i < segs.length; i++) {
    if (!segs[i].frame.clip) return [];
    out.push(segs[i].frame.clip);
  }
  return out;
}

function shotDone(s) {
  return shotSegments(s).length ? shotClips(s).length > 0 : !!s.output;
}

function shotLength(s) {
  var segs = shotSegments(s);
  if (!segs.length) return s.seconds || 5;
  var n = 0;
  segs.forEach(function (g) { n += (g.frame.seconds || 4); });
  return n || (s.seconds || 5);
}

function filmLenSec() {
  var acc = 0;
  scenes.forEach(function (s, i) {
    acc += shotLength(s);
    if (bridgeOn && i < scenes.length - 1) acc += BRIDGE_SEC;
  });
  return acc;
}

function renderTimeline() {
  var box = $("timeline");
  if (!box) return;
  if (!scenes.length) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  var film = filmLenSec();
  $("timelineTotal").textContent = fmtTC(film) + " · " + scenes.length + " 镜" + (bridgeOn && scenes.length > 1 ? " · 含过渡" : "");
  var gapW = bridgeOn ? (BRIDGE_SEC / film) * 100 : 0;
  function block(s, i, cls, title) {
    var w = Math.max(0.6, (shotLength(s) / film) * 100);
    var gap = bridgeOn && i < scenes.length - 1
      ? '<span class="shrink-0 bg-white/[0.04]" style="width:' + gapW.toFixed(2) + '%"></span>'
      : "";
    return '<button data-idx="' + i + '" class="' + cls + ' rounded-sm transition hover:brightness-125" style="width:' + w.toFixed(2) + '%" title="' + esc(title) + '"></button>' + gap;
  }
  $("trackVideo").innerHTML = scenes.map(function (s, i) {
    return block(s, i,
      s.status === "ok" ? "bg-emerald-400/80" : s.status === "busy" ? "bg-amber-400/80 animate-pulse" : s.status === "err" ? "bg-red-400/80" : "bg-slate-500/60",
      "镜头 " + (i + 1) + " · " + fmtTC(shotStartSec(i)) + "–" + fmtTC(shotStartSec(i) + shotLength(s)) + " · " + shotLength(s) + "s · " + shortTitle(s.prompt));
  }).join("");
  $("trackSub").innerHTML = scenes.map(function (s, i) {
    var t = String(s.subtitle || "").trim();
    return block(s, i, t ? "bg-amber-400/60" : "bg-white/[0.08]", t ? "字幕 · " + t : "无字幕");
  }).join("");
  renderTimelineRuler(film);
  highlightTimeline();
  movePlayhead(shotStartSec(curIdx >= 0 && curIdx < scenes.length ? curIdx : 0));
  syncTimelineShot();
}

function renderTimelineRuler(film) {
  var r = $("timelineRuler");
  if (!r) return;
  var step = film >= 180 ? 60 : 30;
  var h = "";
  for (var t = 0; t <= film; t += step) {
    h += '<span class="absolute top-0' + (t === 0 ? "" : " -translate-x-1/2") + '" style="left:' + Math.min(100, (t / film) * 100).toFixed(2) + '%">' + fmtTC(t) + '</span>';
  }
  if (film % step !== 0) h += '<span class="absolute top-0 -translate-x-full" style="left:100%">' + fmtTC(film) + '</span>';
  r.innerHTML = h;
}

function highlightTimeline() {
  document.querySelectorAll("#trackVideo [data-idx]").forEach(function (b) {
    var on = parseInt(b.getAttribute("data-idx")) === curIdx;
    b.classList.toggle("ring-1", on);
    b.classList.toggle("ring-white/80", on);
  });
}

function movePlayhead(sec) {
  var ph = $("timelinePlayhead");
  if (!ph) return;
  var film = filmLenSec() || 1;
  ph.style.left = Math.max(0, Math.min(100, (sec / film) * 100)).toFixed(2) + "%";
  var pos = $("timelinePos");
  if (pos) pos.textContent = fmtTC(sec);
}

function renderPager(pages) {
  var pager = $("scenePager");
  if (!pager) return;
  if (pages > 1) { pager.classList.remove("hidden"); pager.classList.add("flex"); }
  else { pager.classList.add("hidden"); pager.classList.remove("flex"); }
  $("pageInfo").textContent = "第 " + (curIdx + 1) + " / " + pages + " 镜";
  $("btnPagePrev").disabled = curIdx <= 0;
  $("btnPageNext").disabled = curIdx >= pages - 1;
}

function shotCardHTML(s, i) {
  var st = statusInfo(s);
  var title = shortTitle(s.prompt);
  // 有视频就用后端抽好首帧的静态图，不要直接挂 <video>：33 个视频一次要下几十 MB，
  // 而且不写 preload 时浏览器根本不渲染首帧，卡片就是一片空白（这正是"有片无图"的原因）。
  var vid = s.output
    ? '<img class="h-full w-full object-cover" loading="lazy" alt="" src="/api/clip_thumb?f=' + encodeURIComponent(s.output) + '" onerror="this.style.opacity=\'0\'">'
    : s.first_frame
      ? '<img class="h-full w-full object-cover" src="/input/' + encodeURI(s.first_frame) + '" alt="首帧">'
      : '<div class="flex h-full w-full items-center justify-center border border-dashed border-white/10 bg-black/30 text-slate-600"><iconify-icon icon="lucide:image" width="19"></iconify-icon></div>';
  var genBtn, genCls;
  if (s.status === "busy") {
    genBtn = '<iconify-icon class="animate-spin" icon="lucide:loader-circle" width="14"></iconify-icon>生成中…';
    genCls = "bg-amber-400/10 text-amber-200";
  } else if (s.status === "ok") {
    genBtn = '<iconify-icon icon="lucide:rotate-cw" width="14"></iconify-icon>重新生成';
    genCls = "border border-violet-400/30 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20";
  } else {
    genBtn = '<iconify-icon icon="lucide:play" width="14"></iconify-icon>生成';
    genCls = "border border-white/10 bg-white/[0.05] text-slate-300 hover:border-violet-400/40 hover:bg-violet-400/10";
  }
  return '<article class="shot rounded-xl border ' + st.border + ' bg-[#1b1b25] p-3.5 cursor-pointer transition hover:border-white/20" data-id="' + s.id + '" data-index="' + i + '">'
    + '<div class="flex items-center justify-between">'
    + '<div class="flex min-w-0 items-center gap-2.5"><span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ' + st.num + ' text-xs font-bold">' + pad2(i + 1) + '</span><h4 class="truncate text-sm font-semibold">' + esc(title) + '</h4><span class="shrink-0 rounded bg-black/40 px-1.5 py-0.5 font-mono text-[10px] text-slate-500" title="成片中的起始时间">' + fmtTC(shotStartSec(i)) + '</span></div>'
    + '<div class="flex shrink-0 items-center gap-1.5">'
    + '<span id="st_' + s.id + '" class="flex items-center gap-1.5 rounded-full ' + st.badge + ' px-2 py-1 text-[10px] font-semibold"><span class="h-1.5 w-1.5 rounded-full ' + st.dot + '"></span>' + st.text + '</span>'
    + '<button data-action="up" ' + (i === 0 ? "disabled" : "") + ' class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:text-white disabled:opacity-30" title="上移"><iconify-icon icon="lucide:chevron-up" width="14"></iconify-icon></button>'
    + '<button data-action="down" ' + (i === scenes.length - 1 ? "disabled" : "") + ' class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:text-white disabled:opacity-30" title="下移"><iconify-icon icon="lucide:chevron-down" width="14"></iconify-icon></button>'
    + '<button data-action="del" class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="删除"><iconify-icon icon="lucide:trash-2" width="14"></iconify-icon></button>'
    + '</div></div>'
    + '<div class="mt-3 grid grid-cols-[88px_1fr] gap-3">'
    + '<div class="relative aspect-video overflow-hidden rounded-lg bg-black" id="vid_' + s.id + '">' + vid + '</div>'
    + '<textarea data-id="' + s.id + '" data-field="prompt" class="h-[62px] resize-none rounded-lg border border-white/10 bg-black/20 p-2 text-xs leading-5 text-slate-300 outline-none focus:border-violet-400/60">' + esc(s.prompt) + '</textarea>'
    + '</div>'
    + '<div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">'
    + '<label class="' + LBL + '">景别<select data-id="' + s.id + '" data-field="shot" class="' + SEL + '">' + opts(SHOTS, s.shot) + '</select></label>'
    + '<label class="' + LBL + '">运镜<select data-id="' + s.id + '" data-field="camera" class="' + SEL + '">' + opts(CAMERAS, s.camera) + '</select></label>'
    + '<label class="' + LBL + '">角度<select data-id="' + s.id + '" data-field="angle" class="' + SEL + '">' + opts(ANGLES, s.angle) + '</select></label>'
    + '<label class="' + LBL + '">构图<select data-id="' + s.id + '" data-field="framing" class="' + SEL + '"><option value="">（不指定）</option>' + opts(FRAMINGS, s.framing) + '</select></label>'
    + '<label class="' + LBL + '">比例<select data-id="' + s.id + '" data-field="aspect" class="' + SEL + '">' + opts(ASPECTS, s.aspect) + '</select></label>'
    + '</div>'
    + '<input data-id="' + s.id + '" data-field="move_reason" type="text" value="' + esc(s.move_reason) + '" placeholder="运镜理由（这一镜为什么动；答不出就改固定镜头）" class="mt-2 w-full rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5 text-[11px] text-slate-400 outline-none focus:border-violet-400/60">'
    + '<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + '<label class="' + LBL + '">模式<select data-id="' + s.id + '" data-field="mode" class="' + SEL + '">' + opts(MODES, s.mode) + '</select></label>'
    + '<label class="' + LBL + '">清晰度<select data-id="' + s.id + '" data-field="resolution" class="' + SEL + '">' + opts(RESOLUTIONS, s.resolution) + '</select></label>'
    + '<label class="' + LBL + '">时长(秒)<input data-id="' + s.id + '" data-field="seconds" type="number" min="4" max="15" value="' + s.seconds + '" class="' + NUM + '"></label>'
    + '<label class="' + LBL + '">步数<input data-id="' + s.id + '" data-field="steps" type="number" min="1" max="50" value="' + (s.steps || 25) + '" class="' + NUM + '"></label>'
    + '</div>'
    + '<div class="mt-2 rounded-lg border border-white/[0.07] bg-black/20 p-2">'
    + '<p class="mb-1.5 text-[10px] text-slate-500">画面细节 · 交给语言模型编译成提示词</p>'
    + '<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + '<label class="' + LBL + '">主体<input data-id="' + s.id + '" data-field="subject" type="text" value="' + esc(s.subject) + '" placeholder="画面里是谁/什么" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">动作<input data-id="' + s.id + '" data-field="action" type="text" value="' + esc(s.action) + '" placeholder="在做什么" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">环境<input data-id="' + s.id + '" data-field="environment" type="text" value="' + esc(s.environment) + '" placeholder="在哪里" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">光线<input data-id="' + s.id + '" data-field="lighting" type="text" value="' + esc(s.lighting) + '" placeholder="光从哪来" class="' + INP + '"></label>'
    + '</div>'
    + '<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + '<label class="' + LBL + '">场景<input data-id="' + s.id + '" data-field="setting" type="text" value="' + esc(s.setting) + '" placeholder="外景 · 地点 · 黄昏" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">音效<input data-id="' + s.id + '" data-field="sfx" type="text" value="' + esc(s.sfx) + '" placeholder="现场声音" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">种子<input data-id="' + s.id + '" data-field="seed" type="number" value="' + (s.seed || "") + '" placeholder="随机" class="' + NUM + '"></label>'
    + '</div></div>'
    + '<div class="mt-2 rounded-lg border border-white/[0.07] bg-black/20 p-2">'
    + '<p class="mb-1.5 text-[10px] text-slate-500">参考图引用 · <b class="text-cyan-300">顺序即 &lt;Subject N&gt; 编号</b></p>'
    + '<div class="flex flex-wrap items-center gap-1.5">'
    + (refsHtml(s) || '<span class="text-[10px] text-slate-600">还没引用素材 —— 从下面加，顺序决定 &lt;Subject 1/2/3&gt; 是谁</span>')
    + '</div>'
    + '<select data-refadd="' + s.id + '" class="' + SEL + '" style="margin-top:6px">'
    + '<option value="">+ 从素材池添加参考图…</option>' + assetOptions()
    + '</select>'
    + (s.refs_manual ? '<button data-action="relink" class="mt-1.5 w-full rounded-md border border-white/10 py-1 text-[10px] text-slate-400 transition hover:border-cyan-400/40 hover:text-cyan-200">这一镜手动改过引用 · 点这里交回自动重连</button>' : '')
    + '</div>'
    + '<button data-action="compile" title="把上面填的字段交给语言模型，写回这段画面描述" class="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-400/30 bg-violet-400/10 py-1.5 text-[11px] text-violet-200 transition hover:bg-violet-400/20"><iconify-icon icon="lucide:sparkles" width="14"></iconify-icon>编译提示词</button>'
    + '<input data-id="' + s.id + '" data-field="subtitle" type="text" value="' + esc(s.subtitle) + '" placeholder="字幕（叠加在画面，可选）" class="mt-3 w-full rounded-lg border border-white/10 bg-black/20 px-2.5 py-2 text-xs text-slate-300 outline-none focus:border-violet-400/60">'
    + '<input data-id="' + s.id + '" data-field="negative_prompt" type="text" value="' + esc(s.negative_prompt) + '" placeholder="负向提示词（不想出现的元素，可选）" class="mt-2 w-full rounded-lg border border-white/10 bg-black/20 px-2.5 py-2 text-xs text-slate-400 outline-none focus:border-violet-400/60">'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="frame" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-cyan-400/40 hover:bg-cyan-400/10" title="上传一张图作为该镜头的第一帧，生成时图片+文字一起驱动">'
    + '<iconify-icon icon="lucide:image-plus" width="13"></iconify-icon>' + (s.first_frame ? '更换首帧' : '上传首帧（图+文生视频）') + '</button>'
    + (s.first_frame ? '<button data-action="frame-del" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="移除首帧">✕</button>' : '')
    + '</div>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="continue" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-sky-400/40 hover:bg-sky-400/10" title="上传一段视频，用它的尾帧作新镜头首帧接着往下拍（新镜头自动插在本镜之后，按本镜提示词生成）"><iconify-icon icon="lucide:film" width="13"></iconify-icon>续接视频（上传素材）</button>'
    + (s.output ? '<button data-action="continue-own" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-sky-400/40 hover:text-sky-200" title="续接本镜成片：用本镜视频的尾帧生成下一镜"><iconify-icon icon="lucide:redo-2" width="13"></iconify-icon></button>' : '')
    + '</div>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="ding" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-violet-400/40 hover:bg-violet-400/10' + (s.dingBusy ? ' opacity-50' : '') + '" title="按该镜提示词用选定的出图模型出 4 张定帧，挑一张作为首帧（解决提示词元素不出现在画面里的问题）">'
    + '<iconify-icon icon="lucide:sparkles" width="13"></iconify-icon>' + (s.dingBusy ? '定帧生成中…' : (shotDingCandidates(s).length ? '再定帧 4 张' : '文生图定帧（提示词出首帧）')) + '</button>'
    + '<button data-action="keyframe" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-sky-400/40 hover:bg-sky-400/10' + (s.kfBusy ? ' opacity-50' : '') + '" title="故事版关键帧：以「全局设置」里的角色/场景资产图作参考，用 Qwen-Image 2.1 按本镜提示词把画面改出来；需先生成资产图">'
    + '<iconify-icon icon="lucide:clapperboard" width="13"></iconify-icon>' + (s.kfBusy ? '关键帧生成中…' : '故事版关键帧（资产图参考）') + '</button>'
    + '</div>'
    + (shotDingCandidates(s).length
        ? '<div class="mt-2 flex items-center gap-1.5 overflow-x-auto">' + shotDingCandidates(s).map(function (f) {
            var picked = shotDingFrame(s) === f;
            return '<div data-action="ding-preview" data-file="' + esc(f) + '" title="点击放大查看" class="relative h-16 w-28 shrink-0 cursor-zoom-in overflow-hidden rounded-md border ' + (picked ? 'border-violet-400/60' : 'border-white/10') + ' bg-black/40">'
              + '<img class="h-full w-full object-cover" src="/input/' + encodeURI(f) + '">'
              + '<button data-action="ding-pick" data-file="' + esc(f) + '" class="absolute inset-x-0 bottom-0 bg-black/70 py-0.5 text-[10px] ' + (picked ? 'text-violet-300' : 'text-slate-300 hover:text-white') + '">' + (picked ? '已选用 ✓' : '选用') + '</button></div>';
          }).join("") + '</div>'
        : '')
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="voice" ' + (!needAudio && videoModel !== "Wan2.2 S2V" ? 'disabled ' : '') + 'class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-emerald-400/40 hover:bg-emerald-400/10 disabled:cursor-not-allowed disabled:opacity-40" title="' + (videoModel === "Wan2.2 S2V" ? "上传说话语音，S2V 由语音驱动人物说话与动作（必需）" : (!needAudio ? "已关闭「需要音频」，配音不会合入" : "上传配音/音乐文件，生成时合入视频音轨（Wan2.2 无原生音频，必须用此方式配音）")) + '"><iconify-icon icon="lucide:mic" width="13"></iconify-icon>' + (s.voice ? '更换配音' : (videoModel === "Wan2.2 S2V" ? '上传说话语音（S2V 必需）' : '上传配音（画外音/音乐）')) + '</button>'
    + (s.voice ? '<button data-action="voice-del" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="移除配音">✕</button>' : '')
    + '</div>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="guide" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-amber-400/40 hover:bg-amber-400/10" title="多图参考（H3）：参考图抠主体后作主体定义（<Subject>），不占首帧"><iconify-icon icon="lucide:images" width="13"></iconify-icon>' + (s.guides && s.guides.length ? '参考图 ' + s.guides.length + ' 张 — 再加一张' : '多图参考（H3）') + '</button>'
    + '</div>'
    + (s.guides && s.guides.length
        ? '<div class="mt-2 flex items-center gap-1.5 overflow-x-auto">' + s.guides.map(function (g, gi) {
            return '<div class="relative h-12 w-20 shrink-0 overflow-hidden rounded-md border border-white/10 bg-black/40">'
              + '<img class="h-full w-full object-cover" src="/input/' + encodeURI(g) + '">'
              + '<button data-action="guide-del" data-gi="' + gi + '" class="absolute right-0 top-0 flex h-4 w-4 items-center justify-center rounded-bl bg-black/70 text-[9px] text-white">✕</button></div>';
          }).join("") + '</div>'
        : '')
    // 白模参考：走的还是 guides 这条通道，只是入口单列出来 —— 用户想锁的是「空间关系」，
    // 不是「再传一张参考图」，混在「多图参考」按钮里没人知道三维台出的图能这么用
    + '<div class="mt-2">' + whiteboxRowHTML(s) + '</div>'
    + '<label class="mt-2 flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer"><input data-id="' + s.id + '" data-field="auto_match" type="checkbox" class="h-3.5 w-3.5 accent-cyan-400"' + (s.auto_match ? " checked" : "") + '>自动匹配素材图（抠主体后作参考，不占首帧；仅 H3，需 ref2va+BiRefNet 模型）</label>'
    + (videoModel === "MiniMax H3" ? '<label class="mt-2 flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer"><input data-id="' + s.id + '" data-field="second_pass" type="checkbox" class="h-3.5 w-3.5 accent-violet-400"' + (s.second_pass ? " checked" : "") + '>二采精炼（生成后抽首尾帧再精炼一遍，更稳更连贯，时间约翻倍）</label>' : '')
    + (shotCharacter(s) ? '<label class="mt-2 flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer"><input data-id="' + s.id + '" data-field="use_character_frame" type="checkbox" class="h-3.5 w-3.5 accent-pink-400"' + (s.use_character_frame ? " checked" : "") + '>角色出场（用角色参考图做首帧）</label>' : '')
    + '<button data-action="gen" id="gen_' + s.id + '" ' + (s.status === "busy" ? "disabled" : "") + ' class="mt-3 flex w-full items-center justify-center gap-2 rounded-lg ' + genCls + ' py-2 text-xs font-semibold transition disabled:cursor-not-allowed">' + genBtn + '</button>'
    + '</article>';
}

// ---- 变化帧卡片 -------------------------------------------------------------------
//
// 一个镜头拆过变化帧之后，卡片列表跟着拆：有几个变化帧就有几张卡。画布上那一列和卡片
// 列表本来就是同一件事，不这么拆的话，画布上选好的图在卡片里看不到、卡片上改的字在
// 画布上也不生效。镜头级的东西（参考图、定帧、音效、整镜出片…）收进第一张帧卡的
// 「整镜设置」，两层控制不混在同一张卡上。

function frameCardHTML(s, i, k) {
  var frames = s.states || [];
  var fr = frames[k] || {};
  var next = k < frames.length - 1 ? frames[k + 1] : null;
  var kf = fr.keyframe || "";
  var cands = fr.candidates || [];
  var segReady = !!(kf && next && next.keyframe);
  var IN = 'w-full rounded-lg border border-white/10 bg-black/20 p-2 text-xs leading-5 text-slate-300 outline-none focus:border-violet-400/50';
  return '<article class="shot rounded-xl border border-white/10 bg-[#1b1b25] p-3.5 cursor-pointer transition hover:border-white/20" data-id="' + s.id + '" data-index="' + i + '" data-frame="' + k + '">'
    + '<div class="flex items-center justify-between">'
    + '<div class="flex min-w-0 items-center gap-2.5">'
    + '<span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-xs font-bold text-slate-300">' + pad2(i + 1) + '</span>'
    + '<h4 class="truncate text-sm font-semibold">' + esc(shortTitle(fr.prompt)) + '</h4>'
    + '<span class="shrink-0 rounded bg-black/40 px-1.5 py-0.5 text-[10px] text-slate-400">变化帧 ' + (k + 1) + '/' + frames.length + '</span>'
    + '</div>'
    + '<div class="flex shrink-0 items-center gap-1.5">'
    + '<span class="rounded-full bg-white/[0.06] px-2 py-1 text-[10px] text-slate-400">' + esc(fr.shot || "") + ' · ' + (fr.seconds || 0) + 's</span>'
    + '<button data-action="board-frame-del" data-idx="' + k + '" class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="删掉这个变化帧">✕</button>'
    + '</div></div>'
    + '<div class="mt-3 grid grid-cols-[132px_1fr] gap-3">'
    + '<div class="relative aspect-video overflow-hidden rounded-lg bg-black">'
    + (kf ? '<img class="h-full w-full object-contain" src="/input/' + encodeURI(kf) + '" alt="关键帧">'
          : '<div class="flex h-full w-full items-center justify-center border border-dashed border-white/10 bg-black/30 text-[10px] text-slate-600">未定关键帧</div>')
    + '</div>'
    + '<div>'
    + '<textarea data-id="' + s.id + '" data-frame="' + k + '" data-field="prompt" class="h-[62px] resize-none ' + IN + '">' + esc(fr.prompt || "") + '</textarea>'
    + '<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + '<label class="' + LBL + '">景别<select data-id="' + s.id + '" data-frame="' + k + '" data-field="shot" class="' + SEL + '">' + opts(SHOTS, fr.shot) + '</select></label>'
    + '<label class="' + LBL + '">运镜<select data-id="' + s.id + '" data-frame="' + k + '" data-field="camera" class="' + SEL + '">' + opts(CAMERAS, fr.camera) + '</select></label>'
    + '<label class="' + LBL + '">角度<select data-id="' + s.id + '" data-frame="' + k + '" data-field="angle" class="' + SEL + '">' + opts(ANGLES, fr.angle) + '</select></label>'
    + '<label class="' + LBL + '">时长(秒)<input data-id="' + s.id + '" data-frame="' + k + '" data-field="seconds" type="number" min="4" max="15" value="' + (fr.seconds || 4) + '" class="' + NUM + '"></label>'
    + '</div>'
    + '<input data-id="' + s.id + '" data-frame="' + k + '" data-field="subtitle" type="text" value="' + esc(fr.subtitle) + '" placeholder="字幕（这一帧的台词，可选）" class="mt-2 w-full rounded-lg border border-white/10 bg-black/20 px-2.5 py-2 text-xs text-slate-300 outline-none focus:border-violet-400/50">'
    + '</div></div>'
    + '<div class="mt-3 flex items-center gap-2">'
    + '<button data-action="board-gen" data-scene="' + esc(s.id) + '" data-idx="' + k + '" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-sky-400/40 hover:bg-sky-400/10" title="用资产图当参考，出这一帧的关键帧"><iconify-icon icon="lucide:clapperboard" width="13"></iconify-icon>' + (boardBusy[boardKey(s.id, k)] ? '生成中…' : (cands.length ? '再出 4 张关键帧' : '生成关键帧')) + '</button>'
    + '<button data-action="board-seg" data-scene="' + esc(s.id) + '" data-idx="' + k + '" ' + (segReady ? '' : 'disabled ') + 'class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-violet-400/40 hover:bg-violet-400/10 disabled:opacity-40" title="' + (next ? '用这一帧和下一帧当首尾帧出这一段视频' : '最后一帧后面没有片段') + '"><iconify-icon icon="lucide:film" width="13"></iconify-icon>' + (boardBusy[boardKey(s.id, k) + "@seg"] ? '出片中…' : '出这一段') + '</button>'
    + '</div>'
    + (cands.length
        ? '<div class="mt-2 flex items-center gap-1.5 overflow-x-auto">' + cands.map(function (f) {
            var on = kf === f;
            return '<img data-action="board-pick" data-scene="' + esc(s.id) + '" data-idx="' + k + '" data-file="' + esc(f) + '" title="点这张定为这一帧的关键帧" class="h-12 w-20 shrink-0 cursor-pointer rounded-md border object-cover ' + (on ? 'border-violet-400/70' : 'border-white/10 hover:border-violet-400/40') + '" src="/input/' + encodeURI(f) + '">';
          }).join("") + '</div>'
        : '')
    + (fr.clip ? '<video class="mt-2 h-28 w-full rounded-lg bg-black object-contain" src="/output/' + encodeURI(fr.clip) + '" controls muted playsinline></video>' : '')
    + '</article>';
}

// 一个镜头一组：组头是镜头级信息与「整镜设置」，组内是它的变化帧。
// 高度由内容决定、整块面板滚 —— 以前是「卡片钉死在面板高、组内自己滚」，展开「整镜设置」时
// 那个 flex-1 + min-h-0 的下半区会被迫让出空间，变化帧被压成一条缝（用户报的就是这个）。
function shotGroupHTML(s, i) {
  var frames = s.states || [];
  var status = statusInfo(s);
  return '<section class="shot flex min-h-full flex-col rounded-xl border border-white/[0.10] bg-[#15151d] p-3 transition" data-id="' + s.id + '" data-index="' + i + '">'
    + '<div class="flex items-center gap-2">'
    + '<span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ' + status.num + ' text-xs font-bold">' + pad2(i + 1) + '</span>'
    + '<div class="min-w-0"><h4 class="truncate text-sm font-semibold">' + esc(shortTitle(s.prompt)) + '</h4>'
    + '<p class="truncate text-[10px] text-slate-500">' + esc(s.shot || "—") + ' · ' + (s.seconds || 0) + 's · '
    + frames.length + ' 个变化帧 · ' + fmtTC(shotStartSec(i)) + '</p></div>'
    + '<button data-action="board-split" data-scene="' + esc(s.id) + '" title="' + (frames.length ? "重新拆一遍变化帧（会整组替换，拆前先备份）" : "把这个镜头拆成变化帧") + '" class="ml-auto shrink-0 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] text-slate-300 transition hover:border-cyan-400/40 hover:text-cyan-200">' + (frames.length ? "重拆变化帧" : "拆变化帧") + '</button>'
    + '<button data-action="up" ' + (i === 0 ? "disabled" : "") + ' class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:text-white disabled:opacity-30" title="上移"><iconify-icon icon="lucide:chevron-up" width="14"></iconify-icon></button>'
    + '<button data-action="down" ' + (i === scenes.length - 1 ? "disabled" : "") + ' class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:text-white disabled:opacity-30" title="下移"><iconify-icon icon="lucide:chevron-down" width="14"></iconify-icon></button>'
    + '<button data-action="del" class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="删除这个镜头"><iconify-icon icon="lucide:trash-2" width="14"></iconify-icon></button>'
    + '<span id="st_' + s.id + '" class="flex shrink-0 items-center gap-1.5 rounded-full ' + status.badge + ' px-2 py-1 text-[10px] font-semibold"><span class="h-1.5 w-1.5 rounded-full ' + status.dot + '"></span>' + status.text + '</span>'
    + '</div>'
    + sceneExtraHTML(s, i)
    + '<div class="mt-3 flex flex-1 flex-col gap-3">'
    + frames.map(function (fr, k) { return frameCardHTML(s, i, k); }).join("")
    + '</div></section>';
}

// 镜头级控件：拆过帧的镜头收在组头的「整镜设置」里。data-* 和原来的镜头卡一样，
// 既有的输入/点击处理不用改。
function sceneExtraHTML(s, i) {
  var IN = 'w-full rounded-lg border border-white/10 bg-black/20 px-2.5 py-2 text-xs text-slate-300 outline-none focus:border-violet-400/50';
  var st = statusInfo(s);
  var genCls = s.status === "busy" ? "bg-amber-400/10 text-amber-200"
             : s.status === "ok" ? "border border-violet-400/30 bg-violet-400/10 text-violet-200 hover:bg-violet-400/20"
             : "border border-white/10 bg-white/[0.05] text-slate-300 hover:border-violet-400/40 hover:bg-violet-400/10";
  return '<details class="mt-3 rounded-lg border border-white/[0.07] bg-black/20">'
    + '<summary class="cursor-pointer list-none px-2.5 py-2 text-[11px] text-slate-400 transition hover:text-slate-200">整镜设置 · 参考图 / 定帧 / 音效 / 二采 / 续接 / 整镜出片</summary>'
    + '<div class="px-2.5 pb-2.5">'
    + '<div class="flex flex-wrap items-center gap-1.5">'
    + (refsHtml(s) || '<span class="text-[10px] text-slate-600">还没引用素材 —— 从下面加，顺序决定 &lt;Subject 1/2/3&gt; 是谁</span>')
    + '</div>'
    + '<select data-refadd="' + s.id + '" class="' + SEL + '" style="margin-top:6px"><option value="">+ 从素材池添加参考图…</option>' + assetOptions() + '</select>'
    + (s.refs_manual ? '<button data-action="relink" class="mt-1.5 w-full rounded-md border border-white/10 py-1 text-[10px] text-slate-400 transition hover:border-cyan-400/40 hover:text-cyan-200">这一镜手动改过引用 · 点这里交回自动重连</button>' : '')
    + '<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + '<label class="' + LBL + '">主体<input data-id="' + s.id + '" data-field="subject" type="text" value="' + esc(s.subject) + '" placeholder="画面里是谁/什么" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">动作<input data-id="' + s.id + '" data-field="action" type="text" value="' + esc(s.action) + '" placeholder="在做什么" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">环境<input data-id="' + s.id + '" data-field="environment" type="text" value="' + esc(s.environment) + '" placeholder="在哪里" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">光线<input data-id="' + s.id + '" data-field="lighting" type="text" value="' + esc(s.lighting) + '" placeholder="光从哪来" class="' + INP + '"></label>'
    + '</div>'
    + '<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + '<label class="' + LBL + '">比例<select data-id="' + s.id + '" data-field="aspect" class="' + SEL + '">' + opts(ASPECTS, s.aspect) + '</select></label>'
    + '<label class="' + LBL + '">模式<select data-id="' + s.id + '" data-field="mode" class="' + SEL + '">' + opts(MODES, s.mode) + '</select></label>'
    + '<label class="' + LBL + '">清晰度<select data-id="' + s.id + '" data-field="resolution" class="' + SEL + '">' + opts(RESOLUTIONS, s.resolution) + '</select></label>'
    + '<label class="' + LBL + '">步数<input data-id="' + s.id + '" data-field="steps" type="number" min="1" max="50" value="' + (s.steps || 25) + '" class="' + NUM + '"></label>'
    + '</div>'
    + '<div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + '<label class="' + LBL + '">场景<input data-id="' + s.id + '" data-field="setting" type="text" value="' + esc(s.setting) + '" placeholder="外景 · 地点 · 黄昏" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">构图<select data-id="' + s.id + '" data-field="framing" class="' + SEL + '"><option value="">（不指定）</option>' + opts(FRAMINGS, s.framing) + '</select></label>'
    + '<label class="' + LBL + '">音效<input data-id="' + s.id + '" data-field="sfx" type="text" value="' + esc(s.sfx) + '" placeholder="现场声音" class="' + INP + '"></label>'
    + '<label class="' + LBL + '">种子<input data-id="' + s.id + '" data-field="seed" type="number" value="' + (s.seed || "") + '" placeholder="随机" class="' + NUM + '"></label>'
    + '</div>'
    + '<input data-id="' + s.id + '" data-field="move_reason" type="text" value="' + esc(s.move_reason) + '" placeholder="运镜理由（这一镜为什么动；答不出就改固定镜头）" class="mt-2 ' + IN + '">'
    + '<input data-id="' + s.id + '" data-field="negative_prompt" type="text" value="' + esc(s.negative_prompt) + '" placeholder="负向提示词（不想出现的元素，可选）" class="mt-2 ' + IN + '">'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="frame" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-cyan-400/40 hover:bg-cyan-400/10"><iconify-icon icon="lucide:image-plus" width="13"></iconify-icon>' + (s.first_frame ? '更换首帧' : '上传首帧（图+文生视频）') + '</button>'
    + (s.first_frame ? '<button data-action="frame-del" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="移除首帧">✕</button>' : '')
    + '</div>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="ding" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-violet-400/40 hover:bg-violet-400/10"><iconify-icon icon="lucide:sparkles" width="13"></iconify-icon>' + (s.dingBusy ? '定帧生成中…' : (shotDingCandidates(s).length ? '再定帧 4 张' : '文生图定帧（提示词出首帧）')) + '</button>'
    + '<button data-action="voice" ' + (!needAudio && videoModel !== "Wan2.2 S2V" ? 'disabled ' : '') + 'class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-fuchsia-400/40 hover:bg-fuchsia-400/10 disabled:opacity-40"><iconify-icon icon="lucide:mic" width="13"></iconify-icon>' + (s.voice ? '更换配音' : '上传配音') + '</button>'
    + (s.voice ? '<button data-action="voice-del" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="移除配音">✕</button>' : '')
    + '</div>'
    + (shotDingCandidates(s).length
        ? '<div class="mt-2 flex items-center gap-1.5 overflow-x-auto">' + shotDingCandidates(s).map(function (f) {
            var picked = shotDingFrame(s) === f;
            return '<div data-action="ding-preview" data-file="' + esc(f) + '" title="点击放大查看" class="relative h-16 w-28 shrink-0 cursor-zoom-in overflow-hidden rounded-md border ' + (picked ? 'border-violet-400/60' : 'border-white/10') + ' bg-black/40">'
              + '<img class="h-full w-full object-cover" src="/input/' + encodeURI(f) + '">'
              + '<button data-action="ding-pick" data-file="' + esc(f) + '" class="absolute inset-x-0 bottom-0 bg-black/70 py-0.5 text-[10px] ' + (picked ? 'text-violet-300' : 'text-slate-300 hover:text-white') + '">' + (picked ? '已选用 ✓' : '选用') + '</button></div>';
          }).join("") + '</div>'
        : '')
    + '<textarea data-id="' + s.id + '" data-field="prompt" placeholder="整镜画面描述（拆变化帧之前的那条提示词）" class="mt-2 h-[62px] w-full resize-none ' + IN + '">' + esc(s.prompt || "") + '</textarea>'
    + '<button data-action="compile" title="把上面填的字段交给语言模型，写回整镜画面描述" class="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-violet-400/30 bg-violet-400/10 py-1.5 text-[11px] text-violet-200 transition hover:bg-violet-400/20"><iconify-icon icon="lucide:sparkles" width="14"></iconify-icon>编译提示词</button>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="keyframe" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-sky-400/40 hover:bg-sky-400/10' + (s.kfBusy ? ' opacity-50' : '') + '" title="故事版关键帧：用这一镜引用到的资产图作参考，Qwen-Image 2.1 按整镜描述把画面改出来（需先给资产补图）">'
    + '<iconify-icon icon="lucide:clapperboard" width="13"></iconify-icon>' + (s.kfBusy ? '关键帧生成中…' : '故事版关键帧（资产图参考）') + '</button>'
    + '<button data-action="continue" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-sky-400/40 hover:bg-sky-400/10" title="上传一段视频，用它的尾帧作新镜头首帧接着往下拍（新镜头自动插在本镜之后，按本镜提示词生成）"><iconify-icon icon="lucide:film" width="13"></iconify-icon>续接视频（上传素材）</button>'
    + (s.output ? '<button data-action="continue-own" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-sky-400/40 hover:text-sky-200" title="续接本镜成片：用本镜视频的尾帧生成下一镜"><iconify-icon icon="lucide:redo-2" width="13"></iconify-icon></button>' : '')
    + '</div>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="guide" class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-slate-300 transition hover:border-amber-400/40 hover:bg-amber-400/10" title="多图参考（H3）：参考图抠主体后作主体定义（<Subject>），不占首帧"><iconify-icon icon="lucide:images" width="13"></iconify-icon>' + (s.guides && s.guides.length ? '参考图 ' + s.guides.length + ' 张 — 再加一张' : '多图参考（H3）') + '</button>'
    + '</div>'
    + (s.guides && s.guides.length
        ? '<div class="mt-2 flex items-center gap-1.5 overflow-x-auto">' + s.guides.map(function (g, gi) {
            return '<div class="relative h-12 w-20 shrink-0 overflow-hidden rounded-md border border-white/10 bg-black/40">'
              + '<img class="h-full w-full object-cover" src="/input/' + encodeURI(g) + '">'
              + '<button data-action="guide-del" data-gi="' + gi + '" class="absolute right-0 top-0 flex h-4 w-4 items-center justify-center rounded-bl bg-black/70 text-[9px] text-white">✕</button></div>';
          }).join("") + '</div>'
        : '')
    // 白模参考：走的还是 guides 这条通道，只是入口单列出来 —— 用户想锁的是「空间关系」，
    // 不是「再传一张参考图」，混在「多图参考」按钮里没人知道三维台出的图能这么用
    + '<div class="mt-2">' + whiteboxRowHTML(s) + '</div>'
    + '<label class="mt-2 flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer"><input data-id="' + s.id + '" data-field="auto_match" type="checkbox" class="h-3.5 w-3.5 accent-cyan-400"' + (s.auto_match ? " checked" : "") + '>自动匹配素材图（抠主体后作参考，不占首帧；仅 H3，需 ref2va+BiRefNet 模型）</label>'
    + (videoModel === "MiniMax H3" ? '<label class="mt-2 flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer"><input data-id="' + s.id + '" data-field="second_pass" type="checkbox" class="h-3.5 w-3.5 accent-violet-400"' + (s.second_pass ? " checked" : "") + '>二采精炼（生成后抽首尾帧再精炼一遍，更稳更连贯，时间约翻倍）</label>' : '')
    + (shotCharacter(s) ? '<label class="mt-2 flex items-center gap-2 text-[11px] text-slate-400 cursor-pointer"><input data-id="' + s.id + '" data-field="use_character_frame" type="checkbox" class="h-3.5 w-3.5 accent-pink-400"' + (s.use_character_frame ? " checked" : "") + '>角色出场（用角色参考图做首帧）</label>' : '')
    + '<button data-action="gen" id="gen_' + s.id + '" ' + (s.status === "busy" ? "disabled" : "") + ' class="mt-3 flex w-full items-center justify-center gap-2 rounded-lg ' + genCls + ' py-2.5 text-sm font-semibold transition">' + (s.status === "busy" ? '整镜生成中…' : (s.status === "ok" ? '重新出整镜' : '整镜出片（按提示词）')) + '</button>'
    + '</div></details>';
}

function renderMonitor() {
  var mv = $("monitorVideo");
  var me = $("monitorEmpty");
  var s = scenes[curIdx];
  if (!s) {
    mv.pause(); mv.classList.add("hidden"); mv.removeAttribute("src"); mv.load();
    me.classList.remove("hidden");
    me.innerHTML = '<iconify-icon icon="lucide:clapperboard" width="42"></iconify-icon><p id="monitorEmptyText" class="px-6 text-center text-sm">解析脚本后，点选分镜在此预览</p>';
    $("monitorShot").textContent = "—";
    $("monitorSpec").textContent = "—";
    $("monitorRes").textContent = "—";
    return;
  }
  if (s.output) {
    mv.src = "/output/" + encodeURI(s.output);
    mv.classList.remove("hidden");
    me.classList.add("hidden");
    mv.play().catch(function () {});
  } else {
    mv.pause(); mv.classList.add("hidden"); mv.removeAttribute("src"); mv.load();
    me.classList.remove("hidden");
    if (s.first_frame) {
      me.innerHTML = '<img class="h-full w-full object-contain" src="/input/' + encodeURI(s.first_frame) + '" alt="首帧">';
    } else {
      me.innerHTML = '<iconify-icon icon="lucide:clapperboard" width="42"></iconify-icon><p id="monitorEmptyText" class="px-6 text-center text-sm">镜头 ' + (curIdx + 1) + ' 尚未生成</p>';
    }
  }
  $("monitorShot").textContent = "镜头 " + (curIdx + 1) + " · " + (s.shot || "中景");
  $("monitorSpec").textContent = (s.camera || "固定镜头") + " · " + s.seconds + " 秒";
  var w = whOf(s);
  $("monitorRes").textContent = w[0] + " × " + w[1];
}

function syncProgress() {
  var total = scenes.length;
  var done = scenes.filter(shotDone).length;
  var pct = total ? Math.round(done / total * 100) : 0;
  $("progressBar").style.width = pct + "%";
  $("progressText").textContent = done + " / " + total;
  var btn = $("btnConcat");
  var pending = total - done;
  btn.disabled = !(total > 0 && done === total);
  // 灰掉的时候也要说明为什么，否则用户只会觉得「按钮坏了」
  btn.title = total === 0
    ? "还没有镜头：先在上面「脚本输入」里拆成分镜"
    : (pending ? "还有 " + pending + " 个镜头没出片；缺片段请用「补齐并出片」"
               : "把所有镜头拼成一整片，不生成新片段");
  renderPipeline();
}

// ---- 右侧「生产流程」面板 -------------------------------------------------
// 五步：拆资产 → 出六视图 → 出关键帧 → 出片段 → 合成成品。数据全在本地 state 里，不用额外请求。
var filmState = { running: false, pct: 0, label: "", result: "", error: "" };

function pipelineStats() {
  var aDone = assets.filter(function (a) { return !!(a.file || (a.candidates || []).length); }).length;
  var aInLib = assets.filter(function (a) { return !!(a.in_library || a.from_library); }).length;
  // 六视图只算有底图的资产：没有底图就没有图生图的源，把它们算进分母只会让进度永远走不完
  var vDone = 0;
  var vAssets = assets.filter(function (a) { return !!a.file; });
  vAssets.forEach(function (a) {
    var v = a.views || {};
    VIEW_ORDER.forEach(function (x) { if (v[x[0]]) vDone++; });
  });
  var fTotal = 0, fDone = 0;
  scenes.forEach(function (sc) {
    var list = (sc.states && sc.states.length) ? sc.states : [sc];
    fTotal += list.length;
    list.forEach(function (x) {
      var kf = (x === sc) ? (sc.ding_frame || sc.first_frame) : x.keyframe;
      if (kf) fDone++;
    });
  });
  var cTotal = 0, cDone = 0;
  scenes.forEach(function (sc) {
    var segs = shotSegments(sc);
    if (!segs.length) { cTotal++; if (sc.output) cDone++; return; }
    segs.forEach(function (x) { cTotal++; if (x.frame.clip) cDone++; });
  });
  return {
    assets: { done: aDone, total: assets.length, lib: aInLib },
    views: { done: vDone, total: vAssets.length * VIEW_ORDER.length },
    frames: { done: fDone, total: fTotal },
    clips: { done: cDone, total: cTotal },
    scenes: scenes.length,
  };
}

function pipeRow(no, name, done, total, note, forceState) {
  var pct = total ? Math.round(done / total * 100) : 0;
  var cls = forceState || (total && done >= total ? "done" : (done ? "run" : "idle"));
  return '<div class="pstep ' + cls + '">'
    + '<div class="pstep-top"><span class="pstep-no">' + no + '</span>'
    + '<span class="pstep-name">' + name + '</span>'
    + '<span class="pstep-count">' + done + '/' + total + '</span></div>'
    + '<div class="pbar"><i style="width:' + pct + '%"></i></div>'
    + (note ? '<p class="pstep-note">' + note + '</p>' : '')
    + '</div>';
}

function renderPipeline() {
  var host = document.getElementById("pipelineSteps");
  if (!host) return;
  var st = pipelineStats();
  var html = "";

  html += pipeRow(1, "拆资产", st.assets.done, st.assets.total,
    st.assets.total
      ? (st.assets.done >= st.assets.total ? "都有底图了" + (st.assets.lib ? "，" + st.assets.lib + " 条已入库" : "")
        : "还差 " + (st.assets.total - st.assets.done) + " 条没底图 · 点右上角「资产补图」" + (st.assets.lib ? " · 已入库 " + st.assets.lib : ""))
      : "还没有资产：先拆成分镜");

  html += pipeRow(2, "出六视图", st.views.done, st.views.total,
    st.views.total
      ? (st.views.done >= st.views.total ? "每条资产都有六视图了"
        : "还差 " + (st.views.total - st.views.done) + " 张 · 点右上角「生成六视图」补齐")
      : (st.assets.total ? "资产还没底图：先「资产补图」，再点一张设为底图" : "还没有资产"));

  html += pipeRow(3, "出关键帧", st.frames.done, st.frames.total,
    st.frames.total
      ? (st.frames.done >= st.frames.total ? "全部帧都出了" : "还差 " + (st.frames.total - st.frames.done) + " 帧")
      : "还没有分镜");

  html += pipeRow(4, "出片段", st.clips.done, st.clips.total,
    st.clips.total
      ? (st.clips.done >= st.clips.total ? "每段都出了片" : "还差 " + (st.clips.total - st.clips.done) + " 段")
      : "还没有片段");

  // 第五步：成品（跟着 concat 的轮询走）
  var fNote, fState, fDone = 0, fTotal = 1;
  if (filmState.result) {
    fDone = 1; fState = "done"; fNote = "成片已就绪 · <button class=\"pipe-act\" data-pipe=\"final\">看成片</button>";
  } else if (filmState.running) {
    fState = "run"; fNote = (filmState.label || "合成中") + " " + Math.round(filmState.pct || 0) + "%";
  } else if (filmState.error) {
    fState = "idle"; fNote = filmState.error;
  } else if (st.clips.total && st.clips.done >= st.clips.total) {
    fNote = "可以合成了 · <button class=\"pipe-act\" data-pipe=\"concat\">直接合成</button>";
    fState = "idle";
  } else {
    fNote = "片段齐了才能合成"; fState = "idle";
  }
  html += '<div class="pstep ' + fState + '">'
    + '<div class="pstep-top"><span class="pstep-no">5</span><span class="pstep-name">合成成品</span>'
    + '<span class="pstep-count">' + fDone + '/' + fTotal + '</span></div>'
    + '<div class="pbar"><i style="width:' + (filmState.result ? 100 : (filmState.running ? Math.max(4, filmState.pct || 0) : 0)) + '%"></i></div>'
    + '<p class="pstep-note">' + fNote + '</p></div>';

  host.innerHTML = html;

  // 这几张表预置了 character/scene/equipment 三个键（值 false），不能直接数 key
  var countBusy = function (m) {
    return Object.keys(m || {}).filter(function (k) { return m[k]; }).length;
  };
  var busy = countBusy(assetBusy) + countBusy(assetViewBusy) + countBusy(boardBusy) + (concatBusy ? 1 : 0);
  var run = document.getElementById("pipelineRun");
  if (run) run.innerHTML = busy ? '运行中 · ' + busy + ' 个任务' : '空闲';
  var hint = document.getElementById("pipelineHint");
  if (hint) hint.textContent = filmState.running ? '合成中' : (busy ? '生成中' : '');
}

function openFilm() {
  if (!filmState.result) return;
  $("finalModalMeta").textContent = (scenes.length || 0) + " 个镜头 · 成片";
  $("finalModalVideo").src = "/output/" + filmState.result;
  $("finalModalDownload").href = "/output/" + filmState.result;
  $("finalModal").classList.remove("hidden");
  $("finalModalVideo").play().catch(function () {});
}

if (document.getElementById("pipelineSteps")) {
  document.getElementById("pipelineSteps").addEventListener("click", function (e) {
    var b = e.target.closest("[data-pipe]");
    if (!b) return;
    if (b.getAttribute("data-pipe") === "concat") concat();
    else if (b.getAttribute("data-pipe") === "final") openFilm();
  });
}
if (document.getElementById("btnPipelineToggle")) {
  document.getElementById("btnPipelineToggle").addEventListener("click", function () {
    var p = document.getElementById("pipelinePanel");
    p.classList.toggle("collapsed");
    this.textContent = p.classList.contains("collapsed") ? "展开" : "收起";
  });
}
if (document.getElementById("btnPipelineShow")) {
  document.getElementById("btnPipelineShow").addEventListener("click", function () {
    document.getElementById("pipelinePanel").classList.toggle("hidden");
  });
}
// 生产流程浮层贴在工具栏下面：窄屏工具栏会折成两三行，固定 top 会被压住
(function () {
  var panel = $("pipelinePanel");
  var bar = document.querySelector("#boardView .board-toolbar");
  if (!panel || !bar || !window.ResizeObserver) return;
  function place() {
    var bv = $("boardView").getBoundingClientRect();
    if (!bv.height) return;
    var br = bar.parentElement.getBoundingClientRect();
    panel.style.top = Math.max(12, Math.round(br.bottom - bv.top + 8)) + "px";
  }
  new ResizeObserver(place).observe(bar.parentElement);
  window.addEventListener("resize", place);
  place();
})();
setInterval(function () {
  var p = document.getElementById("pipelinePanel");
  if (p && !p.classList.contains("hidden")) renderPipeline();
}, 1500);

function selectScene(idx) {
  if (idx < 0 || idx >= scenes.length) return;
  if (idx !== curIdx) {
    // 列表一次只铺当前这一镜：换镜就得重画
    curIdx = idx;
    renderScenes();
    renderMonitor();
    return;
  }
  // 点的是当前这一镜（卡里的按钮）：只切高亮，不重画 —— 把正在操作的这张卡换掉会打断它
  var shown = document.querySelector("#scenes .shot");
  if (shown) shown.classList.add("ring-1", "ring-violet-500/60");
  renderMonitor();
  highlightTimeline();
  movePlayhead(shotStartSec(curIdx));
  syncTimelineShot();
}

function syncTimelineShot() {
  var tl = $("timelineShot");
  if (!tl) return;
  if (curIdx < 0 || curIdx >= scenes.length) { tl.textContent = "—"; return; }
  var cs = scenes[curIdx];
  tl.textContent = "镜头 " + (curIdx + 1) + " · " + fmtTC(shotStartSec(curIdx)) + "–" + fmtTC(shotStartSec(curIdx) + shotLength(cs));
}

function prevShot() { if (scenes.length) selectScene((curIdx - 1 + scenes.length) % scenes.length); }
function nextShot() { if (scenes.length) selectScene((curIdx + 1) % scenes.length); }

function recoverStuckBusy() {
  var now = Date.now();
  scenes.forEach(function (s) {
    if (s.status === "busy" && s.startedAt && now - s.startedAt > 120000) {
      s.status = "pending";
      s.startedAt = null;
      setSceneStatus(s.id);
    }
  });
}

function setSceneStatus(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  var st = statusInfo(s);
  var badge = $("st_" + id);
  var btn = $("gen_" + id);
  var vid = $("vid_" + id);
  if (badge) {
    badge.className = "flex items-center gap-1.5 rounded-full " + st.badge + " px-2 py-1 text-[10px] font-semibold";
    badge.innerHTML = '<span class="h-1.5 w-1.5 rounded-full ' + st.dot + '"></span>' + st.text;
  }
  // 内容没变就别重建元素：重建会让浏览器取消在途请求、把已经下好的图再下一次
  var mediaSrc = s.output ? "/output/" + encodeURI(s.output)
    : s.first_frame ? "/input/" + encodeURI(s.first_frame) : "";
  if (vid && mediaSrc && vid.getAttribute("data-src") !== mediaSrc) {
    vid.setAttribute("data-src", mediaSrc);
    vid.innerHTML = s.output
      ? '<video class="h-full w-full object-cover" src="' + mediaSrc + '" muted playsinline></video>'
      : '<img class="h-full w-full object-cover" src="' + mediaSrc + '" alt="首帧">';
  }
  var anyBusy = scenes.some(function (x) { return x.status === "busy"; });
  var bc = $("btnCancel");
  if (bc) { bc.classList.toggle("hidden", !anyBusy); bc.classList.toggle("flex", anyBusy); }
  syncProgress();
  if (scenes[curIdx] && scenes[curIdx].id === id) renderMonitor();
}

// 新镜头的默认值。编号取现有 sceneN 的最大值 +1（删除后不回收编号，免得和画布上的旧引用撞）。
function newSceneObj() {
  var max = 0;
  scenes.forEach(function (s) {
    var m = /^scene(\d+)$/.exec(s.id || "");
    if (m) max = Math.max(max, parseInt(m[1]));
  });
  return {
    id: "scene" + (max + 1),
    seconds: 5,
    prompt: "",
    subtitle: "",
    shot: "中景", camera: "固定镜头", angle: "平视", framing: "", setting: "", move_reason: "",
    aspect: "16:9", resolution: "480p",
    mode: "标准", steps: modelStepsFor()["标准"], seed: null, negative_prompt: "",
    first_frame: null, use_character_frame: false, second_pass: false, output: null,
  };
}

function addScene() {
  var s = newSceneObj();
  scenes.push(s);
  curIdx = scenes.length - 1;
  renderScenes(); renderMonitor(); syncProgress();
  scheduleSaveState();
  toast("已新增镜头 " + s.id.slice(5), "ok");
}

// 插到第 i 位（0 起）。画布上列与列之间的「+」走这里 —— 加在末尾之外的位置时，
// 后面的镜头整体后移，画布上那一列的位置也跟着重算。
// 「+」长在列头卡里（跟着列头走），点它就是"在这一镜后面插一镜"，新镜头落在这一列右边
function boardInsertAfter(sceneId) {
  var i = -1;
  scenes.forEach(function (s, k) { if (s.id === sceneId) i = k; });
  if (i < 0) return;
  var anchor = boardPosOf("@h" + sceneId);
  addSceneAt(i + 1);
  var fresh = scenes[i + 1];
  if (fresh) {
    boardPos[fresh.id] = { x: anchor.x + COL_W, y: anchor.y };
    boardSavePositions();
    renderBoard();
    boardFocus(boardCurrentKey());
  }
}

function addSceneAt(i) {
  var s = newSceneObj();
  i = Math.max(0, Math.min(i, scenes.length));
  scenes.splice(i, 0, s);
  curIdx = i;
  renderScenes(); renderMonitor(); syncProgress();
  scheduleSaveState();
  toast("已在第 " + (i + 1) + " 位插入镜头 " + s.id.slice(5), "ok");
}

async function optimize() {
  var text = $("script").value.trim();
  if (!docxB64 && !text && docxFilename) {
    toast("文档读取中，请稍候…", "ok");
    await docxReading;
  }
  if (!docxB64 && !text) { toast("请先粘贴脚本或上传文档", "err"); return; }
  var useAI = $("optAI") ? $("optAI").checked : true;
  var btn = $("btnOptimize");
  btn.disabled = true;
  btn.innerHTML = '<iconify-icon class="animate-spin" icon="lucide:loader-circle" width="16"></iconify-icon>' + (useAI ? "AI 解析中…" : "解析中…");
  // 本地大模型（尤其 27B）首次调用要先把它读进显存，1-2 分钟没有任何反馈，会让人以为卡死了。
  // 先把预期说清楚：这不是 bug，是在等模型。
  if (useAI) toast("正在拆镜。若本地大模型还没加载，首次要多等 1-2 分钟，出结果会自动刷新，别关页面。", "ok", 9000);
  try {
    var append = $("optAppend") ? $("optAppend").checked : false;
    if (!append && scenes.length && !confirm("拆成分镜会替换现有 " + scenes.length + " 个镜头。想保留请先勾「追加到现有分镜（不覆盖）」。继续？")) return;
    var payload = docxB64 ? { docx_b64: docxB64, filename: docxFilename, append: append, ai: useAI } : { text: text, append: append, ai: useAI };
    // 这里就是「拆分镜」agent，模型跟着「设置 → Agent 模型」里那一行走，不再单独配
    if (useAI) payload.agent_models = agentModelsPayload();
    var r = await api("/api/optimize", payload);
    if (!r.ok) { toast("解析失败：" + (r.error || "未知错误"), "err"); return; }
    var newScenes = (r.scenes || []).map(function (s) { s.output = s.output || null; s.status = "pending"; return s; });
    scenes = append ? scenes.concat(newScenes) : newScenes;
    // 拆镜这一步会通读全文把实体认出来塞进资产池：链接、画布上的资产卡要立刻用上
    if (r.assets) { assets = r.assets; refreshAssetSlots(); }
    docxB64 = null; docxFilename = "";
    $("docxName").textContent = "";
    $("btnReset").classList.remove("hidden");
    $("btnReset").classList.add("flex");
    curIdx = scenes.length ? (append ? scenes.length - newScenes.length : 0) : -1;
    $("lastSaved").textContent = (append ? "已追加 " : "已解析 ") + newScenes.length + " 个镜头";
    renderScenes(); renderMonitor(); syncProgress();
    $("importPanel").classList.add("hidden");
    var label = r.engine_name || (r.engine === "ai" ? "AI 分镜" : "规则拆分");
    if (r.images) label += "，自动带入 " + r.images + " 张分镜图";
    if (r.assets_added) label += "，认出 " + r.assets_added + " 个实体（已进资产池并自动重连）";
    toast((append ? "已追加 " : "解析完成，共 ") + newScenes.length + " 个镜头（" + label + "）", "ok", r.assets_added ? 9000 : 4000);
    if (r.note) toast("AI 拆镜没成功，已按格式规则拆分：" + r.note, "err", 9000);
  } catch (e) {
    toast("解析请求失败：" + e.message, "err");
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<iconify-icon icon="lucide:sparkles" width="16"></iconify-icon>拆成分镜';
  }
}

// 返回 {ok, error}：批量流程要拿真实原因说话，不能再把任何失败都归成「缺关键帧」。
async function generateScene(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return { ok: false, error: "镜头不存在" };
  if (s.status === "busy") { toast("该镜头正在生成中，请稍候；若长时间无变化请刷新页面", "err"); return { ok: false, error: "这一镜正在生成中" }; }
  if (videoModel === "Wan2.2 S2V" && !s.voice) { toast("S2V 需要说话语音：请先在镜头卡片上传配音（语音驱动画面与动作）", "err"); return { ok: false, error: "缺少说话语音" }; }
  syncScene(id);
  s.status = "busy";
  s.cancelled = false;
  s.startedAt = Date.now();
  s.run = (s.run || 0) + 1;
  var run = s.run;
  var res = { ok: false, error: "" };
  setSceneStatus(id);
  if (!window._hintShown) {
    window._hintShown = true;
    toast("已提交生成。速度档位：极速(4步)最快 · 均衡(12步)快约一倍、画质接近标准 · 标准(25步)最稳。5 秒视频按档位约 2~20 分钟，GPU 在跑就是在动", "ok", 12000);
  }
  try {
    syncScene(id);
    syncRefEntries(s);
    var r = await api("/api/generate", {
      scene: { id: s.id, prompt: s.prompt, seconds: s.seconds, subtitle: s.subtitle, shot: s.shot, camera: s.camera, angle: s.angle, framing: s.framing || "", aspect: s.aspect, resolution: s.resolution, mode: s.mode, steps: s.steps, seed: s.seed, negative_prompt: s.negative_prompt || "", first_frame: linkedFirstFrame(s), use_character_frame: !!s.use_character_frame, ref_images: s.ref_images || [], global_negative_prompt: globalNeg, model: videoModel, voice: s.voice || null, guides: s.guides || [], auto_match: !!s.auto_match, second_pass: !!s.second_pass, style_suffix: settings.style_suffix, need_audio: needAudio, chain_frames: chainFrames }
    });
    if (run !== s.run) return { ok: true, cancelled: true };   // 这一轮已被取消并重新提交，状态归新一轮管，别把它改回待生成
    if (s.cancelled) {
      s.cancelled = false;
      s.status = "pending";
      toast("镜头 " + s.id + " 已取消（可稍后重新生成）", "ok");
      res = { ok: true, cancelled: true };
    } else if (r.ok) {
      s.output = r.file; s.status = "ok";
      res = { ok: true };
      if (r.matched && r.matched.name) {
        toast("已自动匹配素材图：" + r.matched.name + "（已抠主体作参考）", "ok", 6000);
      } else if (r.matched && r.matched.error) {
        toast("自动匹配失败：" + r.matched.error, "err");
      } else if (r.chained) {
        toast("镜头 " + s.id + " 生成完成：已用上一镜尾帧作首帧续接", "ok");
      } else if (r.chain_skip) {
        toast("镜头 " + s.id + " 生成完成：" + r.chain_skip + "，未续接", "err", 8000);
      } else if (s.auto_match) {
        toast("未找到匹配的素材图，已按纯文字生成", "ok");
      } else {
        toast("镜头 " + s.id + " 生成完成", "ok");
      }
    }
    else if (r.blocked) { s.status = "pending"; toast(r.error, "err", 12000); res = { ok: false, error: r.error || "被生成前的检查拦下了" }; }
    else if (r.busy) { s.status = "pending"; toast(r.error, "err", 9000); res = { ok: false, error: r.error || "生成位被占" }; }
    else { s.status = "err"; toast("镜头 " + s.id + " 生成失败：" + r.error, "err"); res = { ok: false, error: r.error || "后端没给原因" }; }
  } catch (e) {
    if (run !== s.run) return { ok: true, cancelled: true };
    if (s.cancelled) {
      s.cancelled = false;
      s.status = "pending";
      toast("镜头 " + s.id + " 已取消（可稍后重新生成）", "ok");
      res = { ok: true, cancelled: true };
    } else {
      s.status = "err";
      toast("镜头 " + s.id + " 请求失败：" + e.message, "err");
      res = { ok: false, error: e.message };
    }
  }
  s.startedAt = null;
  setSceneStatus(id);
  return res;
}

function uploadFrame(id) {
  var inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "image/png,image/jpeg,image/webp";
  inp.onchange = function () {
    var f = inp.files && inp.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = async function () {
      var b64 = String(reader.result).split(",")[1] || "";
      var ext = (f.name.split(".").pop() || "png").toLowerCase();
      try {
        var r = await api("/api/upload_frame", { scene_id: id, data_b64: b64, ext: ext });
        if (!r.ok) { toast("上传失败：" + (r.error || ""), "err"); return; }
        var s = scenes.find(function (x) { return x.id === id; });
        if (s) { s.first_frame = r.file; renderScenes(); if (scenes[curIdx] && scenes[curIdx].id === id) renderMonitor(); }
        toast("首帧已就绪，生成时将按「图片+文字」出视频", "ok");
      } catch (e) { toast("上传失败：" + e.message, "err"); }
    };
    reader.readAsDataURL(f);
  };
  inp.click();
}

function clearFrame(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  s.first_frame = null;
  renderScenes();
  if (scenes[curIdx] && scenes[curIdx].id === id) renderMonitor();
  scheduleSaveState();
  toast("已移除首帧，恢复纯文字生成", "ok");
}

function pickVideoFile() {
  return new Promise(function (resolve) {
    var inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.mkv,.webm";
    inp.onchange = function () { resolve((inp.files && inp.files[0]) || null); };
    inp.click();
  });
}

function fileToB64(file) {
  return new Promise(function (resolve, reject) {
    var rd = new FileReader();
    rd.onload = function () { resolve(String(rd.result).split(",")[1] || ""); };
    rd.onerror = function () { reject(new Error("读取视频文件失败")); };
    rd.readAsDataURL(file);
  });
}

async function continueVideo(id, ownOutput) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  if (videoModel !== "MiniMax H3") { toast("续接视频走 H3 首帧链路，请先把顶部模型切到 MiniMax H3", "err", 6000); return; }
  if (s.status === "busy") { toast("该镜头正在生成中，请等它完成再续接", "err"); return; }
  syncScene(id);
  var video = ownOutput || null;
  try {
    if (!video) {
      var f = await pickVideoFile();
      if (!f) return;
      var up = await api("/api/upload_video", { data_b64: await fileToB64(f), ext: (f.name.split(".").pop() || "mp4").toLowerCase() });
      if (!up.ok) { toast("视频上传失败：" + (up.error || ""), "err", 8000); return; }
      video = up.file;
    }
    var r = await api("/api/continue_video", { scene_id: id, video: video, prompt: s.prompt, seconds: s.seconds, mode: s.mode, seed: s.seed });
    if (!r.ok) { toast("续接失败：" + (r.error || ""), "err", 9000); return; }
    var ns = r.scene;
    ns.output = ns.output || null;
    ns.status = "pending";
    var idx = scenes.findIndex(function (x) { return x.id === id; });
    scenes.splice(idx + 1, 0, ns);
    renderScenes(); syncProgress();
    toast("已插入续接镜头（首帧=原视频尾帧），开始生成…", "ok", 8000);
    generateScene(ns.id);
  } catch (e) {
    toast("续接请求失败：" + e.message, "err", 9000);
  }
}

async function dingFrame(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  if (s.dingBusy) { toast("定帧正在生成中，请稍候", "err"); return; }
  syncScene(id);
  s.dingBusy = true;
  renderScenes();
  var im = localModel("t2i");
  toast("文生图定帧生成中（" + (im || "本地模型") + " 出 4 张"
    + (im.indexOf("Qwen") >= 0 ? "，Qwen 实测一张约 3 分钟，4 张要等十几分钟" : "，约 1~3 分钟") + "）…", "ok", 8000);
  try {
    var r = await api("/api/ding_frame", {
      batch: 4,
      model: im,
      scene: { id: s.id, prompt: s.prompt, seconds: s.seconds, subtitle: s.subtitle, shot: s.shot, camera: s.camera, aspect: s.aspect, resolution: s.resolution, mode: s.mode, steps: s.steps, seed: s.seed, negative_prompt: s.negative_prompt || "", global_negative_prompt: globalNeg }
    });
    if (r.ok) {
      s.ding_candidates = r.files;
      renderScenes();
      toast("已出 " + r.files.length + " 张定帧图，点缩略图放大挑选，或直接点图下方「选用」", "ok", 8000);
      scheduleSaveState();
    } else {
      toast("定帧失败：" + (r.error || "未知错误"), "err", 9000);
    }
  } catch (e) {
    toast("定帧请求失败：" + e.message, "err");
  }
  s.dingBusy = false;
  renderScenes();
}

async function keyframeScene(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  if (s.kfBusy) { toast("关键帧正在生成中，请稍候", "err"); return; }
  syncScene(id);
  s.kfBusy = true;
  renderScenes();
  var refName = (character && character.image) ? "角色设定图" : ((scene && scene.image) ? "场景设定图" : "");
  toast(refName
    ? "故事版关键帧生成中（Qwen-Image 2.1 以" + refName + "为参考，约 1~4 分钟）…"
    : "故事版关键帧生成中（没有资产图，走纯文生图；建议先在全局设置里生成角色/场景设定图）…", "ok", 8000);
  try {
    var r = await api("/api/keyframe", {
      batch: 2,
      scene: { id: s.id, prompt: s.prompt, seconds: s.seconds, subtitle: s.subtitle, shot: s.shot, camera: s.camera, aspect: s.aspect, resolution: s.resolution, mode: s.mode, steps: s.steps, seed: s.seed, negative_prompt: s.negative_prompt || "", global_negative_prompt: globalNeg }
    });
    if (r.ok) {
      s.ding_candidates = r.files;
      renderScenes();
      toast("已出 " + r.files.length + " 张关键帧，点图下方「选用」定为首帧", "ok", 8000);
      scheduleSaveState();
    } else {
      toast("关键帧失败：" + (r.error || "未知错误"), "err", 9000);
    }
  } catch (e) {
    toast("关键帧请求失败：" + e.message, "err");
  }
  s.kfBusy = false;
  renderScenes();
}

async function pickDing(id, file) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  try {
    var r = await api("/api/pick_ding", { scene_id: id, file: file });
    if (!r.ok) { toast("选用失败：" + (r.error || ""), "err"); return; }
    s.first_frame = r.first_frame;
    s.ding_frame = r.first_frame;
    renderScenes();
    if (scenes[curIdx] && scenes[curIdx].id === id) renderMonitor();
    scheduleSaveState();
    toast("首帧已就绪：生成按这张定帧图走，合成过渡也会平滑落到这张图", "ok");
  } catch (e) { toast("选用失败：" + e.message, "err"); }
}

// ---- 大图查看器 --------------------------------------------------------------------
//
// 定帧候选条、画布上的关键帧、宫格里的每一格、资产底图，双击都进这一个查看器：左右翻页，
// 「用这一张」的动作随来源变（设为首帧 / 设为这一帧的关键帧 / 设为底图 / 设为当前版本），
// 没有动作就藏按钮。以前这套只服务定帧条，画布上的图只能缩在很小的卡片里看。
var previewState = null;   // { files, file, meta, onUse, useText }

function previewSrc(f) {
  return (/.(mp4|webm|mov|mkv)$/i.test(f) ? "/output/" : "/input/") + encodeURI(f);
}

function openImagePreview(files, file, meta, onUse, useText) {
  var list = (files || []).filter(Boolean);
  if (!file) file = list[0];
  if (!file) return;
  if (list.indexOf(file) < 0) list = [file].concat(list);
  previewState = { files: list, file: file, meta: meta || "",
                   onUse: onUse || null, useText: useText || "用这一张" };
  renderImagePreview();
  $("dingModal").classList.remove("hidden");
}

function closeImagePreview() {
  previewState = null;
  $("dingModal").classList.add("hidden");
  $("dingModalImg").removeAttribute("src");
}

function shiftImagePreview(step) {
  var st = previewState;
  if (!st || st.files.length < 2) return;
  st.file = st.files[(st.files.indexOf(st.file) + step + st.files.length) % st.files.length];
  renderImagePreview();
}

function renderImagePreview() {
  var st = previewState;
  if (!st) return;
  $("dingModalImg").src = previewSrc(st.file);
  $("dingModalMeta").textContent = st.meta;
  $("btnDingPrev").disabled = st.files.length < 2;
  $("btnDingNext").disabled = st.files.length < 2;
  $("btnDingUse").classList.toggle("hidden", !st.onUse);
  $("btnDingUseText").textContent = (typeof st.useText === "function") ? st.useText(st.file) : st.useText;
}

async function useImagePreview() {
  var st = previewState;
  if (!st || !st.onUse) return;
  await st.onUse(st.file);
  renderImagePreview();
}

function dingCandidatesOf(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  return s ? shotDingCandidates(s) : [];
}

function openDingPreview(id, file) {
  var s = scenes.find(function (x) { return x.id === id; });
  var list = dingCandidatesOf(id);
  if (!s || list.indexOf(file) < 0) return;
  openImagePreview(list, file,
    "第 " + (scenes.indexOf(s) + 1) + " 镜 · 第 " + (list.indexOf(file) + 1) + " / " + list.length + " 张",
    function (f) { return pickDing(id, f); },
    function (f) { return shotDingFrame(s) === f ? "已选用 ✓" : "选用为首帧"; });
}

// 画布上双击一张图 → 放大。翻页范围与「用这一张」按节点类型定：
// 资产卡＝设为底图，宫格＝设为当前版本，变化帧＝设为这一帧的关键帧，整镜＝设为首帧。
function openBoardPreview(node, rel) {
  if (node.batch) {
    var b = node.batch, files = (b.files || []).slice();
    if (!files.length) return;
    openImagePreview(files, rel,
      (BATCH_KIND_LABEL[b.kind || ""] || "生成") + " · 第 " + (files.indexOf(rel) + 1) + " / " + files.length + " 格",
      function (f) { return applyVersion(node.parent.scene.id, node.parent.idx === null ? "" : node.parent.idx, node.field, f); },
      "设为当前版本");
    return;
  }
  if (node.kind) {
    var a = node.asset || {};
    var alist = [a.file].concat(a.candidates || []).filter(Boolean);
    if (!alist.length) return;
    openImagePreview(alist, rel,
      ((ASSET_META[a.kind] || {}).label || "资产") + " · " + (a.name || "未命名") + " · 第 " + (alist.indexOf(rel) + 1) + " / " + alist.length + " 张",
      function (f) { return pickAssetImage(a.id, f); }, "设为底图");
    return;
  }
  var s = node.scene, x = node.state;
  var cur = x ? x.keyframe : (s.ding_frame || s.first_frame);
  var list = ((x ? x.candidates : s.ding_candidates) || []).slice();
  if (cur && list.indexOf(cur) < 0) list = [cur].concat(list);
  if (!list.length) return;
  var title = "镜" + (scenes.indexOf(s) + 1)
    + (node.idx === null ? " · 整镜" : " · 变化帧 " + (node.idx + 1) + "/" + (s.states || []).length);
  openImagePreview(list, rel,
    title + " · 第 " + (list.indexOf(rel) + 1) + " / " + list.length + " 张",
    function (f) { return boardPickKeyframe(s.id, node.idx === null ? "" : node.idx, f); },
    node.idx === null ? "设为首帧" : "设为这一帧的关键帧");
}

function boardNodeByKey(key) {
  var hit = null;
  boardAllNodes().forEach(function (n) { if (n.key === key) hit = n; });
  return hit;
}

function syncGlobalButton() {
  var b = $("btnGlobal");
  if (!b) return;
  b.title = "全局设置（音频 / 字幕 / 过渡 / 负面词）";
  b.classList.toggle("bg-cyan-400/15", !!globalNeg);
  b.classList.toggle("text-cyan-300", !!globalNeg);
}

function fillGlobalForm() {
  if ($("gblNeedAudio")) $("gblNeedAudio").checked = needAudio;
  if ($("gblSubtitle")) $("gblSubtitle").checked = subtitleOn;
  if ($("gblChain")) $("gblChain").checked = chainFrames;
  if ($("gblBridge")) $("gblBridge").checked = bridgeOn;
  $("gblNegPrompt").value = globalNeg || "";
}

async function saveGlobal() {
  needAudio = $("gblNeedAudio").checked;
  subtitleOn = $("gblSubtitle").checked;
  chainFrames = $("gblChain").checked;
  bridgeOn = $("gblBridge").checked;
  try {
    localStorage.setItem("director_need_audio", needAudio ? "1" : "0");
    localStorage.setItem("director_subtitle", subtitleOn ? "1" : "0");
    localStorage.setItem("director_chain_frames", chainFrames ? "1" : "0");
    localStorage.setItem("director_bridge", bridgeOn ? "1" : "0");
  } catch (e) {}
  globalNeg = $("gblNegPrompt").value.trim();
  try {
    var r = await api("/api/global", { negative_prompt: globalNeg });
    if (r.ok) { $("globalPanel").classList.add("hidden"); syncGlobalButton(); renderScenes(); toast("全局设置已保存", "ok"); }
    else toast("保存失败：" + (r.error || ""), "err");
  } catch (e) { toast("保存失败：" + e.message, "err"); }
}

// 资产分三类。工业场景里最先要锁住的是「设备」，角色是次要的
var ASSET_META = {
  equipment: { label: "设备资产", short: "设备/产品", icon: "factory", hint: "设备或产品的外形、结构、材质、颜色、铭牌等可辨识细节" },
  scene: { label: "场景资产", short: "场景", icon: "image", hint: "车间/产线/办公场所等空间：布局、设备摆位、材质、光源" },
  character: { label: "角色资产", short: "角色", icon: "user-round", hint: "人物外貌与服装（工业解说片里通常是出镜讲解者）" },
};
var ASSET_LABEL = { character: "角色设定图", scene: "场景设定图", equipment: "设备设定图" };
var ASSET_KINDS = Object.keys(ASSET_META);
var assetBusy = { character: false, scene: false, equipment: false };
// 资产六视图：上/下/前/后/左/右，由底图图生图得到；设备/产品用这个最合适，相当于六面图
var VIEW_ORDER = [["front", "前"], ["back", "后"], ["left", "左"], ["right", "右"], ["top", "上"], ["bottom", "下"]];
var assetViewBusy = { character: false, scene: false, equipment: false };
var assetViewLabel = { character: "", scene: "", equipment: "" };
var assetViewTimer = null;

async function genAssetViews(assetId, views) {
  var o = assetById(assetId);
  if (!o) { toast("资产不存在", "err"); return; }
  if (assetViewBusy[assetId]) { toast("六视图正在生成中", "err"); return; }
  if (!o.file) { toast("六视图是图生图：先给这条资产出一张底图，或点缩略图选一张", "err", 8000); return; }
  var one = (views && views.length === 1) ? views[0] : "";
  if (!confirm(one
      ? "只重出这一张（" + one + "）？约 1.5~2 分钟。"
      : "用当前底图生成六视图（上/下/前/后/左/右），每张约 1.5~2 分钟，共约 10 分钟。继续？")) return;
  assetViewBusy[assetId] = true;
  assetViewLabel[assetId] = "启动中…";
  renderBoard();
  try {
    var r = await api("/api/asset_views", { asset_id: assetId, steps: 20, views: views || null });
    if (!r.ok) { toast("启动失败：" + (r.error || ""), "err", 9000); assetViewBusy[assetId] = false; renderBoard(); return; }
  } catch (e) { toast("启动失败：" + e.message, "err"); assetViewBusy[assetId] = false; renderBoard(); return; }
  if (assetViewTimer) clearInterval(assetViewTimer);
  assetViewTimer = setInterval(async function () {
    try {
      var resp = await api("/api/asset_views_status");
      var s = (resp && resp.status) || {};
      var mine = String(s.asset_id || "") === String(assetId);
      assetViewLabel[assetId] = (s.running && mine) ? (s.current || "生成中") + " " + s.done + "/" + s.total : "";
      if (!s.running) {
        clearInterval(assetViewTimer);
        assetViewBusy[assetId] = false;
        if (mine) {
          o.views = Object.assign({}, o.views || {}, s.views || {});
          if (s.stage === "error") toast("六视图失败：" + (s.error || ""), "err", 12000);
          else toast("六视图完成，连线上的镜头已经用上新视图", "ok", 8000);
          scheduleSaveAssets();
        }
      }
      renderBoard();
    } catch (e) { clearInterval(assetViewTimer); assetViewBusy[assetId] = false; renderBoard(); }
  }, 5000);
}

// 画布右上角「生成六视图」：给每条有底图的资产补齐缺的机位。
// 后端同一时间只跑一组六视图，所以这里排队：一条跑完再开下一条，按钮上显示做到第几条。
var assetViewsAllBusy = false;

function pauseMs(ms) {
  return new Promise(function (res) { setTimeout(res, ms); });
}

async function assetViewsOnce(assetId, missing) {
  var r = await api("/api/asset_views", { asset_id: assetId, steps: 20, views: missing });
  if (!r.ok) return { ok: false, error: r.error || "启动失败" };
  var started = false;
  for (var i = 0; i < 900; i++) {           // 4 秒一轮，最多等一小时，六张怎么也跑完了
    await pauseMs(4000);
    var resp = await api("/api/asset_views_status");
    var s = (resp && resp.status) || {};
    if (s.running) { started = true; continue; }
    // 还没看到它开跑就再等一轮：否则会把上一轮留下的结束状态当成这一轮的结果
    if (!started && s.stage !== "error") continue;
    if (s.stage === "error") return { ok: false, error: s.error || "生成失败" };
    var a = assetById(assetId);
    if (a) a.views = Object.assign({}, a.views || {}, s.views || {});
    return { ok: true };
  }
  return { ok: false, error: "等太久，状态停住了" };
}

async function genAllAssetViews() {
  if (assetViewsAllBusy) return;
  var withImg = assets.filter(function (a) { return (a.file || "").trim(); });
  if (!withImg.length) {
    toast("画布上还没有资产底图：先点「资产补图」出图，再点一张设为底图，六视图才有源", "err", 8000);
    return;
  }
  var todo = withImg.filter(function (a) {
    var v = a.views || {};
    return VIEW_ORDER.some(function (x) { return !v[x[0]]; });
  });
  if (!todo.length) { toast("六视图都齐了", "ok"); return; }
  var missCount = todo.reduce(function (n, a) {
    var v = a.views || {};
    return n + VIEW_ORDER.filter(function (x) { return !v[x[0]]; }).length;
  }, 0);
  var noImg = assets.length - withImg.length;
  if (!confirm("给 " + todo.length + " 条资产补齐六视图，共 " + missCount + " 张，每张约 1 分钟"
      + "（合计约 " + missCount + " 分钟）" + (noImg ? "。另有 " + noImg + " 条没底图的会跳过" : "") + "，继续？")) return;
  assetViewsAllBusy = true;
  var btn = $("btnAssetViewsAll");
  var label = btn.textContent;
  btn.disabled = true;
  var failed = "";
  try {
    for (var i = 0; i < todo.length; i++) {
      var a = todo[i];
      var v = a.views || {};
      var missing = VIEW_ORDER.filter(function (x) { return !v[x[0]]; }).map(function (x) { return x[0]; });
      btn.textContent = "六视图 " + (i + 1) + "/" + todo.length + " · " + (a.name || "未命名");
      renderBoard();
      var r = await assetViewsOnce(a.id, missing);
      if (!r.ok) { failed = (a.name || "资产") + "：" + r.error; break; }
      renderBoard();
    }
  } finally {
    assetViewsAllBusy = false;
    btn.disabled = false;
    btn.textContent = label;
    renderBoard();
  }
  toast(failed ? ("六视图没跑完：" + failed) : "六视图补齐了，连线上的镜头已经拿它当参考图",
        failed ? "err" : "ok", failed ? 14000 : 6000);
}

// character/scene/equipment 三个老槽位还留着：资产池为空时靠它兜底（fallbackAssets），
// 故事版关键帧的提示语也读它。改完资产同步一下，别出现池子里是新图、别处还是旧图。
function refreshAssetSlots() {
  ["character", "scene", "equipment"].forEach(function (k) {
    var a = assetById(k) || {};
    var slot = { name: a.name || "", description: a.description || "", image: a.file || null,
                 candidates: a.candidates || [], views: a.views || {} };
    if (k === "character") character = slot;
    else if (k === "scene") scene = slot;
    else equipment = slot;
  });
}


async function genAssetImage(assetId) {
  var a = assetById(assetId);
  if (!a) { toast("资产不存在", "err"); return; }
  if (!a.description) { toast("请先填写" + (ASSET_META[a.kind] || {}).label + "的描述", "err"); return; }
  if (assetBusy[assetId]) return;
  assetBusy[assetId] = true;
  toast("先查素材库，没有再出图…", "ok", 5000);
  try {
    var r = await api("/api/asset_image", { asset_id: assetId, batch: 4, model: localModel("assetimg") });
    if (!r.ok) { toast("生成失败：" + (r.error || ""), "err", 9000); return; }
    if (r.from_library) {
      a.file = r.image;
      a.views = r.views || {};
      toast(r.notice || ("素材库里已有" + ASSET_LABEL[a.kind] + "，直接拿它当底图"), "ok", 9000);
    } else {
      a.candidates = r.files;
      toast(ASSET_LABEL[a.kind] + "已出 4 张，点缩略图选一张", "ok", 6000);
    }
  } catch (e) { toast("生成失败：" + e.message, "err", 9000); }
  assetBusy[assetId] = false;
  renderBoard();
}

async function pickAssetImage(assetId, file) {
  var a = assetById(assetId);
  if (!a) return;
  try {
    var r = await api("/api/pick_asset", { asset_id: assetId, file: file });
    if (!r.ok) { toast("选用失败：" + (r.error || ""), "err"); return; }
    a.file = r.image;
    applyLinkedScenes(r.scenes);
    refreshAssetSlots();
    renderScenes();
    toast(ASSET_META[a.kind].label + "已设为底图，连线上的镜头参考图同步更新", "ok");
  } catch (e) { toast("选用失败：" + e.message, "err"); }
}

function uploadVoice(id) {
  var inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "audio/*,.mp3,.wav,.flac,.ogg,.m4a,.aac";
  inp.onchange = function () {
    var f = inp.files && inp.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = async function () {
      var b64 = String(reader.result).split(",")[1] || "";
      var ext = (f.name.split(".").pop() || "mp3").toLowerCase();
      try {
        var r = await api("/api/upload_voice", { scene_id: id, data_b64: b64, ext: ext });
        if (!r.ok) { toast("上传失败：" + (r.error || ""), "err"); return; }
        var s = scenes.find(function (x) { return x.id === id; });
        if (s) { s.voice = r.file; renderScenes(); }
        toast("配音已就绪，生成时将合入视频音轨", "ok");
      } catch (e) { toast("上传失败：" + e.message, "err"); }
    };
    reader.readAsDataURL(f);
  };
  inp.click();
}

function clearVoice(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  s.voice = null;
  renderScenes();
  scheduleSaveState();
  toast("已移除配音", "ok");
}

function uploadGuide(id) {
  var inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "image/png,image/jpeg,image/webp";
  inp.onchange = function () {
    var f = inp.files && inp.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = async function () {
      var b64 = String(reader.result).split(",")[1] || "";
      var ext = (f.name.split(".").pop() || "png").toLowerCase();
      try {
        var r = await api("/api/upload_guide", { scene_id: id, data_b64: b64, ext: ext });
        if (!r.ok) { toast("上传失败：" + (r.error || ""), "err"); return; }
        var s = scenes.find(function (x) { return x.id === id; });
        if (s) { s.guides = s.guides || []; s.guides.push(r.file); renderScenes(); }
        toast("参考图已添加，共 " + (s ? s.guides.length : 0) + " 张（仅 H3 生效）", "ok");
      } catch (e) { toast("上传失败：" + e.message, "err"); }
    };
    reader.readAsDataURL(f);
  };
  inp.click();
}

function removeGuide(id, gi) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s || !s.guides || gi < 0 || gi >= s.guides.length) return;
  var f = s.guides[gi];
  s.guides.splice(gi, 1);
  renderScenes();
  scheduleSaveState();
  api("/api/remove_guide", { scene_id: id, file: f });
}

// ---- 白模参考：把三维台出的白模产物挂到镜头卡上 -------------------------------------
//
// 挂的其实是两样东西：一张复制进 input/frames 的图，和该镜头 guides 里的一条记录。
// guides 本来就是老界面的参考图通道（build_graph 里 refs += scene["guides"]），
// 所以不用另造出图链路 —— 复制、记账、完事。
//
// 账本 scene.whitebox_refs 记的是「这条 guides 是从三维台的哪张产物复制来的」：
// guides 里会混着用户手传的参考图，只靠文件名谁也认不出谁，幂等和「摘干净」都得靠它。

var whitebox = { sceneId: "", outputs: [], loading: false, error: "" };

// guides 里被用户用自己那排 ✕ 删掉的账本条目不算数 —— 卡片上不留指向空文件的死缩略图
function whiteboxRefsOf(s) {
  var gs = (s && s.guides) || [];
  return ((s && s.whitebox_refs) || []).filter(function (r) {
    return r && r.file && gs.indexOf(r.file) >= 0;
  });
}

// 镜头卡上的那一行：入口按钮 + 已挂的缩略图。画布卡和列表卡共用同一段 HTML。
function whiteboxRowHTML(s) {
  var refs = whiteboxRefsOf(s);
  var tip = "把三维台出的白模产物（渲染基准 / 六视图 / 深度图 / 剖面）复制进 input/frames，"
    + "再挂到这个镜头的参考图上；生成时它会当参考图锁构图与空间关系（仅 MiniMax H3 的多图参考生效）";
  var btn = '<button data-action="whitebox" data-scene="' + esc(s.id) + '" title="' + esc(tip) + '"'
    + ' class="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-cyan-400/25 bg-cyan-400/10 py-1 text-[10px] font-semibold text-cyan-200 transition hover:bg-cyan-400/20">'
    + '<iconify-icon icon="lucide:box" width="11"></iconify-icon>'
    + (refs.length ? "白模参考 " + refs.length + " 张 — 再挂一张" : "挂白模参考") + '</button>';
  var strip = refs.length
    ? '<div class="mt-1 flex gap-1 overflow-x-auto">' + refs.map(function (r) {
        var name = (r.asset_name ? r.asset_name + " · " : "") + (r.label || "白模产物");
        return '<div class="relative h-9 w-14 shrink-0 overflow-hidden rounded border border-cyan-400/30 bg-black/40" title="' + esc(name) + '">'
          + '<img class="h-full w-full object-cover" src="/input/' + encodeURI(r.file) + '" loading="lazy">'
          + '<button data-action="whitebox-del" data-scene="' + esc(s.id) + '" data-file="' + esc(r.file) + '" title="摘掉这张白模参考（同时会把复制进来的那份删掉）" class="absolute right-0 top-0 flex h-4 w-4 items-center justify-center rounded-bl bg-black/75 text-[9px] text-white">✕</button></div>';
      }).join("") + '</div>'
    : '';
  return '<div class="flex flex-col">' + btn + strip + '</div>';
}

function openWhiteboxPicker(sceneId) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s) return;
  whitebox.sceneId = sceneId;
  whitebox.outputs = [];
  whitebox.error = "";
  $("whiteboxShotNo").textContent = "镜 " + (scenes.indexOf(s) + 1) + " · " + (s.shot || "—");
  $("whiteboxPanel").classList.remove("hidden");
  loadWhiteboxOutputs();
}

function closeWhiteboxPicker() {
  $("whiteboxPanel").classList.add("hidden");
}

async function loadWhiteboxOutputs() {
  whitebox.loading = true;
  whitebox.error = "";
  renderWhiteboxList();
  try {
    var r = await api("/api/whitebox_outputs?project_id=" + encodeURIComponent(currentProjectId || ""));
    if (!r.ok) whitebox.error = r.error || "读不到白模产物";
    else whitebox.outputs = r.outputs || [];
  } catch (e) {
    whitebox.error = e.message;
  }
  whitebox.loading = false;
  renderWhiteboxList();
}

function renderWhiteboxList() {
  var host = $("whiteboxList");
  if (!host) return;
  if (whitebox.loading) { host.innerHTML = '<p class="py-8 text-center text-xs text-slate-500">正在读三维台的产物…</p>'; return; }
  if (whitebox.error) {
    host.innerHTML = '<p class="py-8 text-center text-xs text-red-300/80">' + esc(whitebox.error)
      + '</p><p class="py-1 text-center text-[10px] text-slate-600">先去「三维资产生产台」给资产建模 / 出六视图 / 出渲染基准图，这里才有东西可挂。</p>';
    return;
  }
  var rows = whitebox.outputs || [];
  if (!rows.length) {
    host.innerHTML = '<p class="py-8 text-center text-xs text-slate-500">本项目还没有白模产物。</p>'
      + '<p class="py-1 text-center text-[10px] text-slate-600">在故事板资产卡上点「3D生产」→ 建模并生成工程六视图 / 模型生图，产物会自动出现在这里。</p>';
    return;
  }
  var s = scenes.find(function (x) { return x.id === whitebox.sceneId; });
  var mounted = whiteboxRefsOf(s).map(function (r) { return r.source; });
  // 按资产分组：一个项目里往往好几条资产都建过模，混在一个长列表里挑不出是谁的
  var groups = [], byName = {};
  rows.forEach(function (r) {
    var key = r.asset_id;
    if (!byName[key]) { byName[key] = { name: r.asset_name, kind: r.asset_kind, items: [] }; groups.push(byName[key]); }
    byName[key].items.push(r);
  });
  host.innerHTML = groups.map(function (g) {
    var cells = g.items.map(function (r) {
      var on = mounted.indexOf(r.source) >= 0;
      return '<button data-action="whitebox-pick" data-scene="' + esc(whitebox.sceneId) + '" data-source="' + esc(r.source)
        + '" data-label="' + esc(r.label) + '" data-asset-name="' + esc(r.asset_name) + '"'
        + ' title="' + esc(r.label + " · " + r.created_at) + '"'
        + ' class="group relative overflow-hidden rounded-lg border bg-black/40 text-left transition '
        + (on ? "border-cyan-400/70" : "border-white/12 hover:border-cyan-400/50") + '">'
        + '<img class="h-24 w-full object-contain" src="' + esc(r.url) + '" loading="lazy">'
        + '<span class="block truncate px-1.5 py-1 text-[10px] ' + (on ? "text-cyan-200" : "text-slate-400") + '">' + esc(r.label) + '</span>'
        + (on ? '<span class="absolute left-1 top-1 rounded bg-cyan-400/90 px-1 text-[9px] font-bold text-[#08101c]">已挂</span>' : '')
        + '</button>';
    }).join("");
    return '<section class="mb-4"><div class="mb-2 flex items-center gap-2">'
      + '<iconify-icon icon="lucide:box" width="13" class="text-cyan-300"></iconify-icon>'
      + '<p class="truncate text-xs font-semibold text-slate-300">' + esc(g.name) + '</p>'
      + '<span class="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] text-slate-500">' + esc(g.kind || "") + ' · ' + g.items.length + ' 张</span></div>'
      + '<div class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">' + cells + '</div></section>';
  }).join("");
}

async function attachWhitebox(sceneId, source, label, assetName) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s) return;
  try {
    var r = await api("/api/whitebox_attach", { scene_id: sceneId, source: source, label: label, asset_name: assetName });
    if (!r.ok) { toast("挂白模参考失败：" + (r.error || ""), "err"); return; }
    // 后端已经落盘并写进 guides，这里只把同一份结果抄回内存，页面不用等下一次 /api/state
    s.guides = r.guides || s.guides || [];
    s.whitebox_refs = r.whitebox_refs || s.whitebox_refs || [];
    renderScenes();
    if (boardView === "board") renderBoard();
    scheduleSaveState();
    loadWhiteboxOutputs();      // 重刷一次列表，「已挂」标记才会跟着变
    toast(r.already ? "这张白模参考早就挂上了，没重复复制" : "白模参考已挂上，出片时会当参考图用", "ok");
  } catch (e) { toast("挂白模参考失败：" + e.message, "err"); }
}

async function detachWhitebox(sceneId, file) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s) return;
  try {
    var r = await api("/api/whitebox_detach", { scene_id: sceneId, file: file });
    if (!r.ok) { toast("摘白模参考失败：" + (r.error || ""), "err"); return; }
    s.guides = r.guides || [];
    s.whitebox_refs = r.whitebox_refs || [];
    renderScenes();
    if (boardView === "board") renderBoard();
    scheduleSaveState();
    if (!$("whiteboxPanel").classList.contains("hidden")) loadWhiteboxOutputs();
    toast("已摘掉这张白模参考", "ok");
  } catch (e) { toast("摘白模参考失败：" + e.message, "err"); }
}

var genAllPaused = false;

function waitResume() {
  return new Promise(function (resolve) {
    var tm = setInterval(function () {
      if (!genAllPaused) { clearInterval(tm); resolve(); }
    }, 500);
  });
}

function setPauseButton() {
  var b = $("btnPause");
  if (!b) return;
  if (genAllPaused) {
    b.innerHTML = '<iconify-icon icon="lucide:play" width="16"></iconify-icon>继续';
  } else {
    b.innerHTML = '<iconify-icon icon="lucide:pause" width="16"></iconify-icon>暂停';
  }
}

async function cancelCurrent() {
  var busy = scenes.filter(function (s) { return s.status === "busy"; });
  if (!busy.length) { toast("没有正在生成的任务", "ok"); return; }
  // 先在本页把镜头放回待生成，后端 /api/cancel 会中断 ComfyUI 里的 prompt 并立刻放开生成位，
  // 这样取消完就能重新点生成，不用等后台轮询线程收尾
  busy.forEach(function (s) {
    s.cancelled = true;
    s.status = "pending";
    s.startedAt = null;
    setSceneStatus(s.id);
  });
  try {
    var r = await api("/api/cancel", {});
    if (r && r.cancelled) {
      // stopped=false 说明 ComfyUI 那边没接受中断（连不上/被拒），别报「已取消」骗人
      toast(r.stopped ? "已取消「" + r.scene + "」的生成，可以重新点生成" : "已放开生成位，但没能让 ComfyUI 中断：去 8188 队列看一眼", r.stopped ? "ok" : "err", r.stopped ? 4000 : 7000);
    } else {
      toast(r && r.stopped ? "已中断 ComfyUI 里正在跑的生成" : "ComfyUI 里没有在跑的生成任务", "ok", 4000);
    }
  } catch (e) {
    toast("取消失败：" + e.message, "err");
  }
}

// 给一个镜头的每一帧补齐关键帧：从左到右，后一帧以上一帧为编辑源（脸和背景接得住），
// 每帧出图后自动取第一张 —— 批量流程不让人挑图，和「文生图」agent 一个口径。
// 没有变化帧的镜头补的是整镜那张（定帧/首帧）。
// 返回 {ok, reason}：reason 是第一处没补上的原因，批量流程原样带出去。
// 以前这里只返回 true/false，失败原因被吞掉，外层只能猜「多半缺关键帧」——
// 缺的可能是资产图、是显存、是磁盘，猜错了就把人指去点一个点了也白点的按钮。
async function ensureShotKeyframes(s) {
  var frames = s.states || [];
  if (!frames.length) {
    if (s.ding_frame || s.first_frame) return { ok: true, reason: "" };
    var made = await boardGenKeyframe(s.id, "");
    if (made && made.length) await boardPickKeyframe(s.id, "", made[0]);
    if (!(s.ding_frame || s.first_frame)) return { ok: false, reason: "整镜的关键帧没出成（看下面那行失败提示）" };
    return { ok: true, reason: "" };
  }
  for (var i = 0; i < frames.length; i++) {
    if (frames[i].keyframe) continue;
    var files = await boardGenKeyframe(s.id, i);
    if (files && files.length) await boardPickKeyframe(s.id, i, files[0]);
    if (!((s.states[i] || {}).keyframe)) {
      return { ok: false, reason: "第 " + (i + 1) + " 个变化帧的关键帧没出成（看下面那行失败提示）" };
    }
  }
  return { ok: true, reason: "" };
}

// 批量按钮点下去的第一句话：先说清后面一定会撞上的那堵墙。
// 资产没出图时后端每个生成请求都走同一道门（关键帧、分段、整镜生成全拦），
// 不提前说，用户看到的就是几十条失败和一句猜出来的原因，还会被指去点一个点了也没用的按钮。
function batchGateHint() {
  if (!scenes.length) return "还没有镜头";
  if (!assets || !assets.length) return "还没有资产：先跑「拆资产」，把场景、人物、物品列出来";
  var missing = assets.filter(function (a) { return !a.file; });
  if (!missing.length) return "";
  var names = missing.slice(0, 4).map(function (a) { return a.name || a.id; }).join("、");
  return "还有 " + missing.length + " 条资产没出图（" + names + (missing.length > 4 ? "…" : "") + "）：先跑「资产出图」。"
    + "这一步不过，生成关键帧和生成视频都会被后端拦下来。";
}

// 一键生成关键帧：所有镜头跑一遍 ensureShotKeyframes，不生成片段。
// 想先看静帧、再来决定哪一段要不要重出时用它。
// 判据只认 states 里的 keyframe 字段（和一键出片、分段生成读的是同一份），
// 但没写分镜词的镜头要单独点名：它们补不了关键帧，不能让一句「齐了」把人骗过去。
async function genAllKeyframes() {
  if (!scenes.length) { toast("还没有镜头", "err"); return; }
  var hint = batchGateHint();
  if (hint && !confirm(hint + "\n\n现在继续只会一批一批地失败。仍然要试吗？")) return;
  var need = [], noWord = [];
  scenes.forEach(function (s) {
    var frames = s.states || [];
    var gaps = frames.length ? frames.some(function (f) { return !f.keyframe; }) : !(s.ding_frame || s.first_frame);
    if (!gaps) return;
    if ((s.prompt || "").trim()) need.push(s); else noWord.push(s);
  });
  if (!need.length) {
    // 有镜头却没分镜词时别报「现在齐了」：真正缺的是词，用户会照着错误提示白找一轮
    if (noWord.length) {
      toast("有 " + noWord.length + " 个镜头缺关键帧，但还没有分镜词（镜 " + noWord.map(function (s) { return scenes.indexOf(s) + 1; }).slice(0, 8).join("、") + (noWord.length > 8 ? "…" : "") + "）：先跑「分镜提示词」，或在分镜卡片里写画面描述", "err", 12000);
    } else {
      toast("关键帧都齐了", "ok");
    }
    return;
  }
  if (noWord.length) toast("另有 " + noWord.length + " 个镜头没有分镜词，补不了关键帧，先跑「分镜提示词」", "err", 9000);
  if (!confirm("给 " + need.length + " 个镜头补齐关键帧？缺哪帧出哪帧，出的图自动取第一张，单张约 2~4 分钟。")) return;
  $("btnGenKfAll").disabled = true;
  $("btnStop").classList.remove("hidden");
  $("btnStop").classList.add("flex");
  $("btnPause").classList.remove("hidden");
  $("btnPause").classList.add("flex");
  genAllStop = false;
  genAllPaused = false;
  setPauseButton();
  var failed = 0, firstBad = "";
  try {
    for (var i = 0; i < need.length; i++) {
      if (genAllStop) break;
      while (genAllPaused) { await waitResume(); }
      var one = await ensureShotKeyframes(need[i]);
      if (!one.ok) {
        failed += 1;
        if (!firstBad) firstBad = "镜" + (scenes.indexOf(need[i]) + 1) + " " + one.reason;
      }
    }
    toast(genAllStop ? "已停止" : (failed ? "关键帧生成结束：" + failed + " 镜没出全（" + firstBad + "）" : "关键帧已补齐"),
          failed ? "err" : "ok", failed ? 12000 : 4000);
  } finally {
    $("btnGenKfAll").disabled = false;
    $("btnStop").classList.add("hidden");
    $("btnStop").classList.remove("flex");
    $("btnPause").classList.add("hidden");
    $("btnPause").classList.remove("flex");
    genAllStop = false;
    genAllPaused = false;
  }
}

async function generateAll() {
  var pending = scenes.filter(function (s) { return !shotDone(s); });
  if (!pending.length) { toast("没有待生成的镜头", "ok"); return; }
  var hint = batchGateHint();
  if (hint && !confirm(hint + "\n\n现在继续只会一批一批地失败。仍然要试吗？")) return;
  $("btnGenAll").disabled = true;
  $("btnStop").classList.remove("hidden");
  $("btnStop").classList.add("flex");
  $("btnPause").classList.remove("hidden");
  $("btnPause").classList.add("flex");
  genAllStop = false;
  genAllPaused = false;
  setPauseButton();
  try {
    var stuck = [];
    for (var i = 0; i < pending.length; i++) {
      if (genAllStop) break;
      while (genAllPaused) { await waitResume(); }
      var s = pending[i];
      var why = "";
      // 拆过变化帧的镜头按「相邻两帧一段」补齐，没拆的照旧整镜出片 —— 和画布、整板出片同一套账
      var segs = shotSegments(s);
      if (!segs.length) {
        var one = await generateScene(s.id);
        if (one && !one.ok) why = one.error || "";
      } else {
        // 「生成全部」= 把这一镜的帧全部连起来：先把缺的帧图补齐，再把相邻两帧连成一段
        var kf = await ensureShotKeyframes(s);
        if (!kf.ok) {
          why = kf.reason;
        } else {
          var frames = s.states || [];
          for (var k = 0; k < segs.length; k++) {
            if (genAllStop) break;
            while (genAllPaused) { await waitResume(); }
            if (!frames[k] || !frames[k + 1] || !frames[k].keyframe || !frames[k + 1].keyframe) {
              why = "第 " + (k + 1) + " 段的首尾帧缺关键帧";
              break;
            }
            if (frames[k].clip) continue;
            var seg = await boardGenSegment(s.id, k);
            if (seg && !seg.ok) { why = "第 " + (k + 1) + " 段没生成：" + (seg.error || "后端没给原因"); break; }
          }
        }
      }
      // 没出成就把「为什么」带上：以前不管什么原因都写「多半缺关键帧」，
      // 人照着去点关键帧按钮，那边说齐了，就卡成死循环
      if (!genAllStop && !shotDone(s)) {
        stuck.push("镜" + (scenes.indexOf(s) + 1) + (why ? "（" + why + "）" : ""));
      }
    }
    var needKf = stuck.some(function (x) { return x.indexOf("关键帧") >= 0; });
    toast(genAllStop ? "已停止"
          : (stuck.length
              ? ("批量生成结束：" + stuck.slice(0, 3).join("；") + (stuck.length > 3 ? " 等 " + stuck.length + " 镜" : "") + " 没出成" + (needKf ? "，先点「生成关键帧（全部）」" : ""))
              : "批量生成结束"),
          stuck.length ? "err" : "ok", stuck.length ? 16000 : 4000);
  } finally {
    $("btnGenAll").disabled = false;
    $("btnStop").classList.add("hidden");
    $("btnStop").classList.remove("flex");
    $("btnPause").classList.add("hidden");
    $("btnPause").classList.remove("flex");
    genAllStop = false;
    genAllPaused = false;
  }
}

var BRIDGE_SEC = 73 / 24;

// 合成中的按钮状态。单独记一位，是因为 syncProgress() 会在合成中途把 btnConcat 重新解禁，
// 光靠 disabled 挡不住第二次点击。
var concatBusy = false;

// 「直接合成」按钮自己当进度条：填充层按百分比从左往右长，文字浮在上面，按钮宽度不跟着字数甩。
// pct 传 null 收工，把禁用态和提示交回 syncProgress。
function concatBtn(pct, label) {
  var btn = $("btnConcat");
  var fill = $("btnConcatFill");
  var text = $("btnConcatText");
  if (pct == null) {
    concatBusy = false;
    btn.removeAttribute("data-busy");
    btn.removeAttribute("aria-busy");
    fill.style.width = "0%";
    text.dataset.label = "";
    text.innerHTML = '<iconify-icon icon="lucide:film" width="16"></iconify-icon>直接合成';
    syncProgress();
    return;
  }
  concatBusy = true;
  btn.setAttribute("data-busy", "");
  btn.setAttribute("aria-busy", "true");
  btn.disabled = true;
  fill.style.width = Math.max(0, Math.min(100, pct)) + "%";
  // 每 3 秒轮询一次，文字没变就别重写 DOM —— 否则转圈图标会一直从头转，看着像卡住
  if (text.dataset.label !== label) {
    text.dataset.label = label;
    text.innerHTML = '<iconify-icon class="animate-spin" icon="lucide:loader-circle" width="16"></iconify-icon>' + label;
  }
}

async function concat() {
  if (concatBusy) return;
  if (!scenes.length || !scenes.every(shotDone)) { toast("还有镜头未生成", "err"); return; }
  // 拆过变化帧的镜头按段拼（和整板出片一致），没拆的用整镜成片
  var clips = [];
  scenes.forEach(function (s) { clips = clips.concat(shotClips(s)); });
  var subtitles = [];
  var acc = 0;
  scenes.forEach(function (s, i) {
    if (subtitleOn && s.subtitle && String(s.subtitle).trim()) {
      subtitles.push({ text: String(s.subtitle).trim(), start: acc, end: acc + shotLength(s) });
    }
    acc += shotLength(s) + (bridgeOn && i < scenes.length - 1 ? BRIDGE_SEC : 0);
  });
  concatBtn(0, "准备中");
  filmState = { running: true, pct: 0, label: "准备中", result: "", error: "" };
  renderPipeline();
  try {
    var start = await api("/api/concat", { clips: clips, subtitles: subtitles, bridge: bridgeOn, subtitle: subtitleOn, need_audio: needAudio });
    if (!start.ok) {
      toast("合成失败：" + (start.error || "未知错误"), "err"); concatBtn(null);
      filmState = { running: false, pct: 0, label: "", result: "", error: "合成失败：" + (start.error || "未知错误") };
      renderPipeline(); return;
    }
    var misses = 0;
    var timer = setInterval(async function () {
      var d;
      try { d = await api("/api/concat_status"); misses = 0; }
      catch (e) {
        // 导播台被关掉或重启时状态查不到，别让按钮一直转圈显示"进行中"
        if (++misses >= 3) {
          clearInterval(timer);
          toast("查不到合成状态（导播台可能已重启或关闭），请刷新页面后重新合成", "err", 8000);
          concatBtn(null);
        }
        return;
      }
      var st = (d && d.status) || {};
      if (st.running) {
        var pct, label;
        if (st.stage === "concat") {
          // 转码这一段 ffmpeg 不报进度，填到 100% 只会让人以为卡死了：停在 92% 等 done
          pct = 92;
          label = "转码中";
        } else {
          // 补过渡片按段数走，留出后面转码的一段，最多到 90%
          pct = Math.min(90, Math.round((st.done || 0) / (st.total || 1) * 90));
          label = st.current || "准备过渡";
        }
        concatBtn(pct, label + " " + pct + "%");
        filmState.running = true; filmState.pct = pct; filmState.label = label;
      } else if (st.stage === "done" && st.result) {
        clearInterval(timer);
        var meta = scenes.length + " 个镜头 · " + acc.toFixed(1) + " 秒" + (bridgeOn ? "（含 " + (scenes.length - 1) + " 段补帧过渡）" : "（无补帧过渡）");
        $("finalModalMeta").textContent = meta;
        $("finalModalVideo").src = "/output/" + st.result;
        $("finalModalDownload").href = "/output/" + st.result;
        $("finalModal").classList.remove("hidden");
        $("finalModalVideo").play().catch(function () {});
        toast("合成完成，成片已弹出", "ok");
        concatBtn(null);
        filmState = { running: false, pct: 100, label: "完成", result: st.result, error: "" };
        renderPipeline();
      } else if (st.stage === "error") {
        clearInterval(timer);
        toast("合成失败：" + (st.error || "未知错误"), "err");
        concatBtn(null);
        filmState = { running: false, pct: 0, label: "", result: "", error: "合成失败：" + (st.error || "未知错误") };
        renderPipeline();
      } else {
        clearInterval(timer);
        toast("合成已中断（服务可能已重启），请重新点击「直接合成」", "err");
        concatBtn(null);
      }
    }, 3000);
  } catch (e) {
    toast("合成请求失败：" + e.message, "err");
    concatBtn(null);
  }
}

function moveScene(id, dir) {
  var i = scenes.findIndex(function (x) { return x.id === id; });
  var j = i + dir;
  if (i < 0 || j < 0 || j >= scenes.length) return;
  var tmp = scenes[i]; scenes[i] = scenes[j]; scenes[j] = tmp;
  if (curIdx === i) curIdx = j;
  else if (curIdx === j) curIdx = i;
  renderScenes(); renderMonitor(); syncProgress();
  scheduleSaveState();
}

function removeState(sceneId, idx) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s || !s.states || !s.states[idx]) return;
  var st = s.states[idx];
  var held = [];
  if (st.keyframe) held.push("关键帧");
  if (st.candidates && st.candidates.length) held.push("候选图");
  if (st.clip) held.push("这一段视频");
  if (held.length && !confirm("这个变化帧上已经挂了" + held.join("、")
      + "。删除后画布不再引用它们（文件仍留在磁盘上）。确定删除？")) return;

  // 段挂在起始帧上：第 idx 帧没了，它前面那帧到它的那一段也接不上了
  if (s.states[idx - 1]) delete s.states[idx - 1].clip;
  s.states.splice(idx, 1);

  // 位置是按「镜头#帧号」存的，后面的帧号整体前移一格；不搬位置，整列会跳号错位
  var pre = sceneId + "#";
  Object.keys(boardPos).forEach(function (k) {
    if (k.indexOf(pre) !== 0) return;
    var n = parseInt(k.slice(pre.length), 10);
    if (isNaN(n) || n < idx) return;
    var v = boardPos[k];
    delete boardPos[k];
    if (n > idx) boardPos[pre + (n - 1)] = v;
  });
  renderScenes(); renderMonitor(); syncProgress();
  scheduleSaveState();
  // 删到一帧不剩就等于撤销拆分：这一镜退回成单帧节点，随时可以重新拆
  toast(s.states.length ? "已删除变化帧 " + (idx + 1) + "，这一镜还剩 " + s.states.length + " 帧"
                        : "已撤销拆分，这一镜恢复成单帧", "ok", 5000);
}

function removeScene(id) {
  var i = scenes.findIndex(function (x) { return x.id === id; });
  scenes = scenes.filter(function (x) { return x.id !== id; });
  if (curIdx === i) curIdx = Math.min(curIdx, scenes.length - 1);
  else if (curIdx > i) curIdx -= 1;
  if (curIdx < 0) curIdx = scenes.length ? 0 : -1;
  renderScenes(); renderMonitor(); syncProgress();
  scheduleSaveState();
}

async function reset() {
  if (scenes.length && !confirm("清空当前 " + scenes.length + " 个镜头？项目存档会一起清掉（清之前先存一份 .bak）。")) return;
  scenes = []; curIdx = -1; curPage = 0; docxB64 = null; docxFilename = "";
  $("script").value = "";
  $("docxName").textContent = "";
  $("charCount").textContent = "0 字";
  $("btnReset").classList.add("hidden");
  $("btnReset").classList.remove("flex");
  $("lastSaved").textContent = "尚未解析脚本";
  renderScenes(); renderMonitor(); syncProgress();
  // 以前只清内存不落盘：刷新一下分镜全回来，而任何一次自动保存又会把空列表写进项目
  await saveStateNow();
}

// ---- 清理产物 ---------------------------------------------------------------------
// A 清产物 / B 连分镜一起清 / C 清磁盘孤儿。勾选项一变就重新统计，数字是后端按当前
// 存档实算出来的：某个文件只要还有别的项目或素材库引用，就不会进待删名单。
async function cleanupPreview() {
  var box = $("cleanupSummary");
  box.textContent = "统计中…";
  try {
    var r = await api("/api/cleanup_preview", { artifacts: $("ckArtifacts").checked, scenes: $("ckScenes").checked });
    if (!r.ok) { box.textContent = "统计失败：" + (r.error || "未知错误"); return; }
    box.innerHTML = "当前项目 <b class=\"text-slate-200\">" + r.scenes + "</b> 个镜头"
      + (r.artifacts ? "，已生成 <b class=\"text-slate-200\">" + r.artifacts + "</b> 个画面与片段" : "，还没有生成过") + "。";
    $("ckArtifactsNum").textContent = r.artifacts
      ? "将清掉 " + r.frames + " 张画面、" + r.videos + " 段成片，释放 " + fmtSize(r.frame_bytes + r.video_bytes)
      : "当前没有已生成的产物";
    $("ckScenesNum").textContent = r.scenes
      ? "将清掉全部 " + r.scenes + " 个镜头，分镜文字一起没"
      : "当前没有分镜";
    $("ckOrphansNum").textContent = r.orphans
      ? "将删掉 " + r.orphans + " 个没人引用的帧文件，释放 " + fmtSize(r.orphan_bytes)
      : "没有可回收的孤儿文件";
  } catch (e) {
    box.textContent = "统计失败：" + e.message;
  }
}

async function runCleanup() {
  var artifacts = $("ckArtifacts").checked, sc = $("ckScenes").checked, orph = $("ckOrphans").checked;
  if (!artifacts && !sc && !orph) { toast("一项都没勾", "err"); return; }
  if ((artifacts || sc) && !confirm("删掉的文件不进回收站，确定继续？")) return;
  var btn = $("btnCleanupRun");
  btn.disabled = true;
  try {
    var r = await api("/api/cleanup", { artifacts: artifacts, scenes: sc, orphans: orph });
    if (!r.ok) { toast("清理失败：" + (r.error || "未知错误"), "err", 6000); return; }
    $("cleanupPanel").classList.add("hidden");
    toast("已清理：删掉 " + r.frames + " 个帧文件、" + r.videos + " 段成片，释放 " + fmtSize(r.bytes), "ok", 6000);
    await restoreState();
    if (sc) {   // 分镜清空后 restoreState 不会覆盖本地列表，得手工清一遍
      scenes = []; curIdx = -1; curPage = 0;
      $("lastSaved").textContent = "分镜已清空";
      renderScenes(); renderMonitor(); syncProgress();
    }
  } catch (e) {
    toast("清理失败：" + e.message, "err", 6000);
  } finally { btn.disabled = false; }
}

// ---- 素材库 ----
function isVideo(p) { return /.(mp4|webm|mov|mkv|avi)$/i.test(p); }
function fmtSize(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}
function fmtTime(t) {
  var d = new Date(t * 1000);
  function p(x) { return (x < 10 ? "0" : "") + x; }
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

async function loadAssets() {
  try {
    var r = await api("/api/assets");
    if (!r.ok) { toast("读取素材库失败：" + (r.error || ""), "err"); return; }
    renderAssets(r.assets || []);
  } catch (e) { toast("读取素材库失败：" + e.message, "err"); }
}

function renderAssets(list) {
  currentAssets = list || [];
  if (assetLibraryPickTarget) {
    currentAssets = currentAssets.filter(function (item) { return /\.(png|jpe?g|webp)$/i.test(item.path || ""); });
    list = currentAssets;
  }
  var box = $("assets");
  box.innerHTML = "";
  $("assetsEmpty").classList.toggle("hidden", list.length > 0);
  $("assetCount").textContent = list.length ? list.length + " 个" : "";
  list.forEach(function (a) {
    var div = document.createElement("div");
    div.innerHTML = assetCardHTML(a);
    box.appendChild(div.firstElementChild);
  });
  // 统一资产库也开着的话，让它的网格跟着一起更新 —— 上传/删除/打标签/搜索
  // 全都汇到 renderAssets 这一个出口，不这样就得在每个调用点各补一次刷新。
  renderAssetHubLibraryIfNeeded();
}

function assetCardHTML(a) {
  var picking = !!assetLibraryPickTarget;
  var media = isVideo(a.path)
    ? '<video class="h-full w-full object-cover" src="/assets/' + encodeURI(a.path) + '" preload="metadata" muted playsinline></video>'
    : '<img class="h-full w-full object-cover" src="/assets/' + encodeURI(a.path) + '" loading="lazy">';
  return '<div class="asset-card overflow-hidden rounded-xl border bg-[#1b1b25] transition ' + (picking ? "border-cyan-400/25 hover:border-cyan-300" : "border-white/[0.08] hover:border-white/20") + '" data-path="' + esc(a.path) + '">'
    + '<div ' + (picking ? 'data-action="asset-pick" title="选为当前资产底图"' : '') + ' class="group relative aspect-video bg-black ' + (picking ? "cursor-pointer" : "") + '">' + media
    + '<div class="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end bg-gradient-to-t from-black/80 to-transparent p-1.5 text-[10px] text-white/70">' + fmtSize(a.size) + '</div>'
    + (picking ? '<div class="pointer-events-none absolute inset-0 grid place-items-center bg-cyan-950/20 opacity-0 transition group-hover:opacity-100"><span class="flex items-center gap-1.5 rounded-lg border border-cyan-300/30 bg-[#07141a]/90 px-3 py-2 text-xs font-semibold text-cyan-100 shadow-xl"><iconify-icon icon="lucide:check" width="14"></iconify-icon>选为底图</span></div>' : '') + '</div>'
    + '<div class="p-3">'
    + '<div class="truncate text-xs font-semibold" title="' + esc(a.path) + '">' + esc(a.name) + '</div>'
    + '<div class="mt-0.5 text-[10px] text-slate-500">' + fmtTime(a.mtime) + '</div>'
    + '<div class="mt-1 truncate text-[10px] text-violet-300/80" title="' + esc(tagsMap[a.path] || "") + '">' + esc(tagsMap[a.path] ? "🏷 " + tagsMap[a.path] : "") + '</div>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<button data-action="asset-tag" class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-violet-400/40 hover:text-violet-300" title="AI 打标签"><iconify-icon icon="lucide:brain" width="13"></iconify-icon></button>'
    + '<button data-action="asset-tag-manual" class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-amber-400/40 hover:text-amber-300" title="手动打标签（离线可用）"><iconify-icon icon="lucide:tag" width="13"></iconify-icon></button>'
    + '<a class="flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/10 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:bg-white/[0.06]" href="/assets/' + encodeURI(a.path) + '" download><iconify-icon icon="lucide:download" width="13"></iconify-icon>下载</a>'
    + '<button data-action="asset-del" class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="删除"><iconify-icon icon="lucide:trash-2" width="13"></iconify-icon></button>'
    + '</div></div></div>';
}

// 删的是「全局素材库」里的一个文件（assets/ 下的图），不是故事板资产池里的资产。
// 名字必须和 app.js 后面那个 deleteAsset(assetId)（删故事板资产）区分开：两者原先同名，
// 后声明的那个会把前者覆盖掉，于是素材库卡片的垃圾桶点了没反应 —— 这里改名修掉。
async function deleteLibraryAsset(path) {
  if (!confirm("确定删除素材 " + path + " ？")) return;
  try {
    var r = await api("/api/assets/delete", { path: path });
    if (r.ok) { toast("已删除", "ok"); loadAssets(); }
    else { toast("删除失败：" + (r.error || ""), "err"); }
  } catch (e) { toast("删除失败：" + e.message, "err"); }
}

// 保存区的卡片只在「列表真的变了」时重建。以前每次点开面板都重画一遍，
// 89 个 <video> 全被丢掉重建，每个都要重下一遍（实测开一次 78MB），
// 表现就是点一次刷一次。现在拿 path+size+mtime 当指纹，没变就不动 DOM，
// 视频停在原来的进度上，再打开是瞬时的。
var savedOutputsKey = null;

async function loadOutputs(manual) {
  try {
    var r = await api("/api/outputs");
    if (!r.ok) { toast("读取保存区失败：" + (r.error || ""), "err"); return; }
    renderOutputs(r.outputs || [], manual);
  } catch (e) { toast("读取保存区失败：" + e.message, "err"); }
}

function outputsKey(list) {
  return list.map(function (o) { return o.path + "|" + o.size + "|" + o.mtime; }).join("\n");
}

function renderOutputs(list, manual) {
  var key = outputsKey(list);
  if (key === savedOutputsKey) {
    if (manual) toast("保存区已是最新", "ok");
    return;
  }
  savedOutputsKey = key;
  var box = $("saved");
  box.innerHTML = "";
  $("savedEmpty").classList.toggle("hidden", list.length > 0);
  $("savedCount").textContent = list.length ? list.length + " 个" : "";
  list.forEach(function (o) {
    var div = document.createElement("div");
    div.innerHTML = outputCardHTML(o);
    box.appendChild(div.firstElementChild);
  });
}

function outputCardHTML(o) {
  return '<div class="saved-card overflow-hidden rounded-xl border border-white/[0.08] bg-[#1b1b25] transition hover:border-white/20" data-path="' + esc(o.path) + '">'
    + '<div class="relative aspect-video bg-black">'
    + '<video class="h-full w-full object-cover" src="/output/' + encodeURI(o.path) + '" preload="metadata" muted playsinline controls></video>'
    + '<div class="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end bg-gradient-to-t from-black/80 to-transparent p-1.5 text-[10px] text-white/70">' + fmtSize(o.size) + '</div></div>'
    + '<div class="p-3">'
    + '<div class="truncate text-xs font-semibold" title="' + esc(o.path) + '">' + esc(o.name) + '</div>'
    + '<div class="mt-0.5 text-[10px] text-slate-500">' + fmtTime(o.mtime) + '</div>'
    + '<div class="mt-2 flex items-center gap-2">'
    + '<a class="flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/10 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:bg-white/[0.06]" href="/output/' + encodeURI(o.path) + '" download><iconify-icon icon="lucide:download" width="13"></iconify-icon>下载</a>'
    + '<button data-action="saved-del" class="flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="删除"><iconify-icon icon="lucide:trash-2" width="13"></iconify-icon></button>'
    + '</div></div></div>';
}

async function deleteOutput(path) {
  if (!confirm("确定删除 " + path + " ？")) return;
  try {
    var r = await api("/api/outputs/delete", { path: path });
    if (r.ok) { toast("已删除", "ok"); loadOutputs(); }
    else { toast("删除失败：" + (r.error || ""), "err"); }
  } catch (e) { toast("删除失败：" + e.message, "err"); }
}

async function loadAssetsTags() {
  try {
    var r = await api("/api/assets/tags");
    if (r.ok) { tagsMap = r.tags || {}; renderAssets(currentAssets); }
  } catch (e) {}
}

async function searchAssets(q) {
  try {
    var r = await api("/api/assets/search?q=" + encodeURIComponent(q || ""));
    if (r.ok) renderAssets(r.assets || []);
    else toast("搜索失败：" + (r.error || ""), "err");
  } catch (e) { toast("搜索失败：" + e.message, "err"); }
}

async function tagAsset(path) {
  toast("素材大脑打标签中…", "ok");
  try {
    var r = await api("/api/assets/tag", { path: path, api_key: settings.qwen_key, base_url: settings.qwen_url, model: settings.qwen_model, prompt: settings.tag_prompt });
    if (r.ok) { toast("已打标签", "ok"); loadAssetsTags(); }
    else toast("打标签失败：" + (r.error || ""), "err");
  } catch (e) { toast("打标签失败：" + e.message, "err"); }
}

async function manualTagAsset(path) {
  var cur = tagsMap[path] || "";
  var v = prompt("给素材打标签（逗号分隔，用于自动匹配检索）：", cur);
  if (v === null) return;
  try {
    var r = await api("/api/assets/tag_manual", { path: path, tags: v.trim() });
    if (r.ok) { toast("标签已保存", "ok"); loadAssetsTags(); }
    else toast("保存失败：" + (r.error || ""), "err");
  } catch (e) { toast("保存失败：" + e.message, "err"); }
}

async function uploadAsset() {
  var input = $("assetFileInput");
  if (!input) { toast("上传控件未就绪", "err"); return; }
  input.value = "";
  input.click();
  input.onchange = async function () {
    var files = input.files;
    if (!files || !files.length) return;
    var okCount = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var ext = (f.name.split(".").pop() || "png").toLowerCase();
      if (["png", "jpg", "jpeg", "webp"].indexOf(ext) < 0) { toast("跳过不支持的格式：" + f.name, "err"); continue; }
      var b64 = await new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(String(fr.result).split(",")[1]); };
        fr.onerror = function () { reject(new Error("读取失败")); };
        fr.readAsDataURL(f);
      });
      try {
        var r = await api("/api/assets/upload", { data_b64: b64, filename: f.name, ext: ext });
        if (r.ok) { okCount++; toast("素材已入库：" + f.name, "ok"); }
        else toast("上传失败：" + (r.error || ""), "err");
      } catch (e) { toast("上传失败：" + e.message, "err"); }
    }
    if (okCount) loadAssets();
  };
}

function openAssetLibraryPicker(assetId) {
  var asset = assetById(assetId);
  if (!asset) { toast("资产不存在", "err"); return; }
  assetLibraryPickTarget = String(assetId);
  $("assetPickerName").textContent = asset.name || "未命名资产";
  $("assetPickerBanner").classList.remove("hidden");
  $("assetPickerBanner").classList.add("flex");
  $("assetLibraryHelp").classList.add("hidden");
  $("assetPanel").classList.remove("hidden");
  loadAssets();
  loadAssetsTags();
}

function closeAssetLibraryPicker() {
  assetLibraryPickTarget = "";
  assetLibraryPickBusy = false;
  $("assetPickerBanner").classList.add("hidden");
  $("assetPickerBanner").classList.remove("flex");
  $("assetLibraryHelp").classList.remove("hidden");
  $("assetPanel").classList.add("hidden");
  renderAssets(currentAssets);
}

async function pickLibraryAsset(path) {
  if (assetLibraryPickBusy) return;
  var asset = assetById(assetLibraryPickTarget);
  if (!asset) { closeAssetLibraryPicker(); return; }
  assetLibraryPickBusy = true;
  try {
    var r = await api("/api/pick_asset_library", { asset_id: asset.id, path: path });
    if (!r.ok) { toast("选用失败：" + (r.error || ""), "err"); return; }
    Object.assign(asset, r.asset || {}, { file: r.image });
    applyLinkedScenes(r.scenes);
    refreshAssetSlots();
    renderScenes();
    renderBoard();
    closeAssetLibraryPicker();
    toast(((ASSET_META[asset.kind] || {}).label || "资产") + "已从素材库选定底图", "ok", 5000);
  } catch (e) { toast("选用失败：" + e.message, "err"); }
  finally { assetLibraryPickBusy = false; }
}

async function aiScript() {
  var topic = ($("scriptTopic") ? $("scriptTopic").value : "").trim();
  if (!topic) { toast("请先输入一句话主题/创意", "err"); return; }
  var btn = $("btnScriptAI");
  btn.disabled = true;
  btn.innerHTML = '<iconify-icon class="animate-spin" icon="lucide:loader-circle" width="16"></iconify-icon>剧本大脑生成中…';
  try {
    // 模型跟「拆分镜」同一条配置（设置 → Agent 模型），没配就是本机 Ollama
    var r = await api("/api/script_ai", {
      topic: topic,
      agent_models: agentModelsPayload(),
      sys_prompt: settings.script_prompt
    });
    if (!r.ok) { toast("剧本大脑失败：" + (r.error || ""), "err"); return; }
    $("script").value = r.script;
    $("charCount").textContent = r.script.length + " 字";
    toast("剧本已生成（" + (r.engine || "本地模型") + "），点「拆成分镜」", "ok");
  } catch (e) { toast("剧本大脑请求失败：" + e.message, "err"); }
  finally {
    btn.disabled = false;
    btn.innerHTML = '<iconify-icon icon="lucide:brain" width="16"></iconify-icon>AI 写剧本';
  }
}

// 页面加载时记下这一页的前端版本；之后每半分钟对一次，服务端换了 app.js 就把徽标变成
// 「点这里刷新」。不然改完前端，界面上看到的还是旧的那一版，只能靠人记得刷新。
var pageBuild = null;

async function loadBuildTag() {
  try {
    var r = await api("/api/version");
    var el = $("buildTag");
    if (!el || !r.ok) return;
    if (!pageBuild) pageBuild = r.js;
    var bar = $("staleBar");
    if (r.js !== pageBuild) {
      el.className = "cursor-pointer rounded-md border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-[10px] text-amber-200 transition hover:bg-amber-400/20";
      el.textContent = "前端已更新 " + r.js + " · 点这里刷新";
      el.title = "这一页加载的是 " + pageBuild + " 的前端，服务端已经是 " + r.js;
      el.onclick = function () { location.reload(); };
      // 徽标太小、容易看不见：顶上再横一条横幅，跑着旧前端这件事不能靠人自己发现
      if (bar) {
        $("staleBarOld").textContent = pageBuild;
        $("staleBarNew").textContent = r.js;
        bar.classList.remove("hidden");
        bar.classList.add("flex");
        $("staleBarBtn").onclick = function () { location.reload(); };
      }
      return;
    }
    if (bar) { bar.classList.add("hidden"); bar.classList.remove("flex"); }
    el.textContent = "前端 " + r.js + " · 后端 " + r.py;
  } catch (e) {}
}

async function restoreState() {
  try {
    var r = await api("/api/state");
    if (r.ok) {
      character = r.character || { name: "", description: "", image: null };
      scene = r.scene || { name: "", description: "", image: null };
      equipment = r.equipment || { name: "", description: "", image: null };
      globalNeg = r.global_negative_prompt || "";
      boardPos = r.board || {};
      assets = r.assets || [];
      currentProjectId = (r.project && r.project.id) || "";
      // 后端已做过单例升级；这里再兜一次，保证老项目首次打开也有东西可引用
      if (!assets.length) { assets = fallbackAssets(); scheduleSaveAssets(); }
      refreshAssetSlots();
      boardDomMap = {};
      if ($("boardNodes")) $("boardNodes").innerHTML = "";
      if (r.project && r.project.name) {
        var pn = $("projectName");
        if (pn) { pn.textContent = r.project.name; pn.classList.remove("hidden"); }
        document.title = r.project.name + " · 导演台";
      }
      syncGlobalButton();
    }
    if (r.ok) director = r.director || {};
    if (r.ok && r.scenes && r.scenes.length) {
      scenes = r.scenes.map(function (s) {
        s.shot = s.shot || "中景";
        s.seconds = clampInt(s.seconds, 3, 15, 5);
        s.camera = s.camera || "固定镜头";
        s.aspect = s.aspect || "16:9";
        s.resolution = s.resolution || "480p";
        s.mode = s.mode || "标准";
        s.negative_prompt = s.negative_prompt || "";
        s.steps = s.steps || 25;
        s.seed = s.seed || null;
        s.negative_prompt = s.negative_prompt || "";
        s.output = s.output || null;
        s.first_frame = s.first_frame || null;
        s.use_character_frame = !!s.use_character_frame;
        s.voice = s.voice || null;
        s.guides = s.guides || [];
        s.auto_match = !!s.auto_match;
        s.second_pass = !!s.second_pass;
        // 逐镜引用：有序的素材 id 列表，下标即 <Subject N> 编号。
        // 显式 refs 非空时不再跑 auto_match，否则自动挑的图会插在用户排好的顺序中间。
        s.refs = s.refs || [];
        if (s.refs.length) s.auto_match = false;
        s.status = s.output ? "ok" : "pending";
        return s;
      });
      curIdx = 0;
      curPage = 0;
      $("btnReset").classList.remove("hidden");
      $("btnReset").classList.add("flex");
      $("lastSaved").textContent = "已恢复 " + scenes.length + " 个镜头";
      renderScenes(); renderMonitor(); syncProgress();
      resumeActiveGen();
    }
  } catch (e) {
    toast("读取项目失败：" + (e.message || e), "err", 6000);
  }
  /* 无论成功失败，都算「读过了」：失败时空状态显示正常的引导语，配一条 toast 说明原因 */
  stateLoaded = true;
  renderScenes();
}

var graphData = { nodes: [], edges: [] };
var GINP = "w-full rounded-md border border-white/10 bg-[#111119] px-2 py-1.5 text-[12px] text-slate-200 outline-none focus:border-violet-400/60";

async function loadGraph() {
  try {
    var r = await api("/api/knowledge");
    if (r.ok) graphData = r.graph || { nodes: [], edges: [] };
    else toast("读取剧本图谱失败：" + (r.error || ""), "err");
  } catch (e) { toast("读取剧本图谱失败：" + e.message, "err"); }
  try {
    var r2 = await api("/api/assets/graph");
    if (r2.ok) assetGraphData = r2.graph || { nodes: [], edges: [] };
  } catch (e) {}
  renderGraph();
}

var graphMode = "script";
var assetGraphData = { nodes: [], edges: [] };

function renderGraph() {
  if (graphMode === "assets") { renderAssetGraph(); return; }
  var box = $("graphNodes");
  box.innerHTML = "";
  graphData.nodes.forEach(function (n, i) {
    var div = document.createElement("div");
    div.innerHTML = graphNodeHTML(n, i);
    box.appendChild(div.firstElementChild);
  });
  $("graphEdges").value = graphData.edges.map(function (e) {
    return e.from + " -> " + e.to + " : " + (e.relation || "");
  }).join("\n");
  renderGraphVisual();
}

function renderAssetGraph() {
  var box = $("assetGraphNodes");
  box.innerHTML = "";
  var nodes = assetGraphData.nodes || [];
  var edges = assetGraphData.edges || [];
  var assets = nodes.filter(function (n) { return n.type === "asset"; });
  assets.forEach(function (n) {
    var tags = edges.filter(function (e) { return e.from === n.id && e.relation === "HAS_TAG"; }).map(function (e) { return e.to.replace(/^tag:/, ""); });
    var fits = edges.filter(function (e) { return e.from === n.id && e.relation.indexOf("FITS") === 0; }).map(function (e) { return e.to; });
    var div = document.createElement("div");
    div.innerHTML = '<div class="rounded-xl border border-white/[0.08] bg-[#1b1b25] p-3">'
      + '<div class="mb-1 truncate text-xs font-semibold text-violet-300" title="' + esc(n.path || "") + '">' + esc(n.id) + '</div>'
      + '<div class="mb-1 truncate text-[10px] text-slate-500">' + esc(n.path || "") + '</div>'
      + '<div class="flex flex-wrap gap-1">'
      + tags.map(function (t) { return '<span class="rounded-md border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[10px] text-amber-200">' + esc(t) + '</span>'; }).join("")
      + fits.map(function (f) { return '<span class="rounded-md border border-fuchsia-400/30 bg-fuchsia-400/10 px-1.5 py-0.5 text-[10px] text-fuchsia-200">FITS ' + esc(f) + '</span>'; }).join("")
      + '</div></div>';
    box.appendChild(div.firstElementChild);
  });
  if (!assets.length) box.innerHTML = '<p class="col-span-full py-6 text-center text-xs text-slate-600">暂无素材图谱，先上传素材并打标签</p>';
  renderAssetGraphVisual();
}

function renderAssetGraphVisual() {
  var container = $("graphCanvas");
  if (!container || !window.cytoscape) return;
  var elements = [];
  var ids = {};
  assetGraphData.nodes.forEach(function (n) {
    ids[String(n.id)] = 1;
    var color = n.type === "tag" ? "#f59e0b" : n.type === "kg" ? "#22d3ee" : "#6d5cff";
    elements.push({ data: { id: n.id, label: n.label, color: color } });
  });
  assetGraphData.edges.forEach(function (e, i) {
    // 悬空边（端点已不在节点表里）会让 cytoscape 直接抛错
    if (e.from && e.to && ids[String(e.from)] && ids[String(e.to)]) {
      elements.push({ data: { id: "ae" + i, source: e.from, target: e.to, label: e.relation || "" } });
    }
  });
  drawGraph(elements);
}

var cy = null;
var TYPE_COLORS = { "景别": "#6d5cff", "运镜": "#22d3ee", "风格": "#f472b6", "结构": "#fbbf24" };

function drawGraph(elements) {
  var container = $("graphCanvas");
  if (!container || !window.cytoscape) return;
  if (cy) { cy.destroy(); }
  cy = window.cytoscape({
    container: container,
    elements: elements,
    style: [
      { selector: "node", style: { "background-color": "data(color)", "label": "data(label)", "color": "#ececf4", "font-size": 11, "text-valign": "bottom", "text-margin-y": 5, "text-wrap": "wrap", "text-max-width": 70, "width": 40, "height": 40, "border-width": 2, "border-color": "#a855f7" } },
      { selector: "edge", style: { "width": 2, "line-color": "#3a3a50", "target-arrow-color": "#8f8fa3", "target-arrow-shape": "triangle", "curve-style": "bezier", "label": "data(label)", "font-size": 9, "color": "#8f8fa3", "text-rotation": "autorotate", "text-background-color": "#16161f", "text-background-opacity": 0.85, "text-background-padding": "2px" } }
    ],
    layout: { name: "cose", animate: false, padding: 30, nodeRepulsion: 8000, idealEdgeLength: 100 },
    wheelSensitivity: 0.2,
  });
}

function renderGraphVisual() {
  var elements = [];
  var ids = {};
  graphData.nodes.forEach(function (n) {
    ids[String(n.id)] = 1;
    elements.push({ data: { id: n.id, label: n.label, color: TYPE_COLORS[n.type] || "#6d5cff", type: n.type || "" } });
  });
  graphData.edges.forEach(function (e, i) {
    // 删节点后残留的边会让 cytoscape 抛错，这里按节点表过滤
    if (e.from && e.to && ids[String(e.from)] && ids[String(e.to)]) {
      elements.push({ data: { id: "e" + i, source: e.from, target: e.to, label: e.relation || "" } });
    }
  });
  drawGraph(elements);
}

function setGraphMode(mode) {
  graphMode = mode;
  var script = mode === "script";
  $("btnGraphScript").setAttribute("data-active", script ? "1" : "0");
  $("btnGraphAssets").setAttribute("data-active", script ? "0" : "1");
  $("graphNodes").classList.toggle("hidden", !script);
  $("assetGraphNodes").classList.toggle("hidden", script);
  $("graphScriptTools").classList.toggle("hidden", !script);
  $("graphEdgesLabel").classList.toggle("hidden", !script);
  renderGraph();
}

function graphNodeHTML(n, i) {
  return '<div class="graph-node rounded-xl border border-white/[0.08] bg-[#1b1b25] p-3" data-idx="' + i + '">'
    + '<div class="mb-2 flex items-center justify-between"><span class="text-xs font-semibold text-fuchsia-300">节点 ' + (i + 1) + '</span><button data-action="graph-del" class="flex h-6 w-6 items-center justify-center rounded-md border border-white/10 text-slate-400 transition hover:border-red-400/40 hover:text-red-300" title="删除">✕</button></div>'
    + '<div class="grid grid-cols-2 gap-2"><input data-f="label" value="' + esc(n.label) + '" placeholder="标签" class="' + GINP + '"><input data-f="type" value="' + esc(n.type) + '" placeholder="类型" class="' + GINP + '"></div>'
    + '<textarea data-f="text" rows="2" class="mt-2 ' + GINP + ' resize-y">' + esc(n.text) + '</textarea>'
    + '<input data-f="keywords" value="' + esc((n.keywords || []).join(",")) + '" placeholder="关键词（逗号分隔）" class="mt-2 ' + GINP + '">'
    + '</div>';
}

function addGraphNode() {
  graphData.nodes.push({ id: "n" + Date.now(), type: "风格", label: "新节点", text: "", keywords: [] });
  renderGraph();
}

function syncGraphFromForm() {
  document.querySelectorAll("#graphNodes .graph-node").forEach(function (el) {
    var idx = parseInt(el.getAttribute("data-idx"));
    var n = graphData.nodes[idx];
    if (!n) return;
    n.label = el.querySelector('[data-f="label"]').value.trim();
    n.type = el.querySelector('[data-f="type"]').value.trim();
    n.text = el.querySelector('[data-f="text"]').value;
    n.keywords = el.querySelector('[data-f="keywords"]').value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  });
  graphData.edges = $("graphEdges").value.split("\n").map(function (line) {
    line = line.trim();
    if (!line) return null;
    var arrow = line.indexOf("->");
    if (arrow < 0) return null;
    var from = line.slice(0, arrow).trim();
    var rest = line.slice(arrow + 2).trim();
    var colon = rest.indexOf(":");
    var to = colon >= 0 ? rest.slice(0, colon).trim() : rest;
    var relation = colon >= 0 ? rest.slice(colon + 1).trim() : "";
    return { from: from, to: to, relation: relation };
  }).filter(Boolean);
}

async function saveGraph() {
  syncGraphFromForm();
  try {
    var r = await api("/api/knowledge", { graph: graphData });
    if (r.ok) toast("图谱已保存", "ok");
    else toast("保存失败：" + (r.error || ""), "err");
  } catch (e) { toast("保存失败：" + e.message, "err"); }
}

// 把一个镜头填的字段交给语言模型，写回该镜的画面描述。
// 景别/运镜不参与正文：compose_prompt() 会在末尾自己追加它们，写了就会重复一遍。
async function compileShot(id) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  syncScene(id);
  var btn = document.querySelector('.shot[data-id="' + id + '"] [data-action="compile"]');
  if (btn) { btn.disabled = true; btn.textContent = "编译中…"; }
  try {
    var r = await api("/api/compile_shot", { scene: s, agent_models: agentModelsPayload() });
    if (r.ok && r.prompt) {
      s.prompt = r.prompt;
      var ta = document.querySelector('textarea[data-id="' + id + '"][data-field="prompt"]');
      if (ta) ta.value = r.prompt;
      scheduleSaveState();
      renderTimeline();
      toast("已编译 · 镜头 " + (scenes.indexOf(s) + 1), "ok");
    } else {
      toast("编译失败：" + (r.error || ""), "err");
    }
  } catch (e) {
    toast("编译失败：" + e.message, "err");
  } finally {
    var b = document.querySelector('.shot[data-id="' + id + '"] [data-action="compile"]');
    if (b) {
      b.disabled = false;
      b.innerHTML = '<iconify-icon icon="lucide:sparkles" width="14"></iconify-icon>编译提示词';
    }
  }
}

// ---- 素材池与逐镜引用 ------------------------------------------------------------
//
// scene.refs 是「哪些素材、什么顺序」。顺序是核心：_build_ref_prompt 按这个顺序生成
// <Subject 1>..<Subject N>，ref2va 也按同样顺序接 ref_images。所以下标就是引用编号，
// 和 LibTV「连线顺序即引用顺序」同构。

function fallbackAssets() {
  var out = [];
  [["character", character], ["scene", scene], ["equipment", equipment]].forEach(function (p) {
    var slot = p[1] || {};
    var name = (slot.name || "").trim(), desc = (slot.description || "").trim();
    if (slot.image || name || desc) {
      out.push({ id: p[0], kind: p[0], name: name, description: desc,
                 file: slot.image || null, tags: [] });
    }
  });
  return out;
}

function assetById(id) {
  return assets.filter(function (a) { return String(a.id) === String(id); })[0] || null;
}

function assetLabel(a) {
  return (ASSET_META[a.kind] ? ASSET_META[a.kind].label : a.kind) + (a.name ? " · " + a.name : "");
}

// 卡片上按顺序渲染引用徽章。<Subject N> 就是这条引用的编号，删一条后面的会自动重排。
function refsHtml(s) {
  var list = refEntries(s);
  if (!list.length) return "";
  var h = "";
  list.forEach(function (a, i) {
    h += '<span class="flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-1 text-[10px] text-slate-300">'
      + '<b class="text-cyan-300">&lt;Subject ' + (i + 1) + '&gt;</b>' + esc(a.name || a.id)
      + (a.file ? '' : ' <i class="text-amber-400" title="这个素材还没配图">无图</i>')
      + '<button data-ref="' + s.id + '" data-ri="' + i + '" data-act="up" class="ml-1 rounded px-0.5 text-slate-400 transition hover:bg-white/10 hover:text-white" title="上移（引用顺序就是 &lt;Subject N&gt; 的编号）">↑</button>'
      + '<button data-ref="' + s.id + '" data-ri="' + i + '" data-act="down" class="rounded px-0.5 text-slate-400 transition hover:bg-white/10 hover:text-white" title="下移">↓</button>'
      + '<button data-ref="' + s.id + '" data-ri="' + i + '" data-act="del" class="rounded px-0.5 text-red-400/80 transition hover:bg-red-400/15 hover:text-red-300" title="去掉这个引用">×</button>'
      + '</span>';
  });
  return h;
}

function assetOptions() {
  var h = "";
  assets.forEach(function (a) {
    h += '<option value="' + esc(a.id) + '">' + esc(assetLabel(a)) + '</option>';
  });
  return h;
}

// 按 refs 顺序解析出 [{file, kind}]，生成时原样交给后端，由它按这个顺序编号。
function syncRefEntries(s) {
  // description 必须带上：镜头提示词里的角色/场景段落就是从这里注入的（见 compose_prompt）
  s.ref_images = refEntries(s).map(function (a) {
    return { id: a.id, file: a.file, kind: a.kind, name: a.name || a.id,
             description: a.description || "" };
  });
}

function refEntries(s) {
  var out = [];
  (s.refs || []).forEach(function (id) {
    var a = assetById(id);
    if (a) out.push(a);
  });
  return out;
}

// 卡片上那排定帧候选 = 本镜自己出的 + 画布上第一个变化帧出的。画布上出的那几张本来就
// 是要选的一张，不该逼用户回卡片里再出一遍。
function shotDingCandidates(s) {
  if (!s) return [];
  var out = (s.ding_candidates || []).slice();
  var first = (s.states || [])[0];
  ((first && first.candidates) || []).forEach(function (f) { if (out.indexOf(f) < 0) out.push(f); });
  return out;
}

// 这一镜的定帧：卡片上单独选过就用选的；没选过就认画布上第一个变化帧的关键帧 ——
// 在画布上把第一帧的图选好，分镜卡片这边本来就该跟着变，不用再选第二遍。
function shotDingFrame(s) {
  if (!s) return "";
  if (s.ding_frame) return s.ding_frame;
  var first = (s.states || [])[0];
  return (first && first.keyframe) || "";
}

// 这一镜连到的角色资产：连了才谈得上「角色出场」。
function shotCharacter(s) {
  return refEntries(s).filter(function (x) { return x.kind === "character"; })[0] || null;
}

// 「用角色设定图当首帧」按连线取：换资产不用重新勾一遍。用户自己传过的首帧优先。
function linkedFirstFrame(s) {
  if (s.first_frame) return s.first_frame;
  if (!s.use_character_frame) return null;
  var a = shotCharacter(s);
  if (!a) return null;
  var views = a.views || {};
  return a.file || views.front || views.back || null;
}

function refMove(id, i, act) {
  var s = scenes.find(function (x) { return x.id === id; });
  if (!s) return;
  s.refs_manual = true;      // 手动排过顺序：自动连线让位，点「按名重连」才交回去
  var list = s.refs || [];
  if (act === "del") list.splice(i, 1);
  else if (act === "up" && i > 0) { var t = list[i - 1]; list[i - 1] = list[i]; list[i] = t; }
  else if (act === "down" && i < list.length - 1) { var d = list[i + 1]; list[i + 1] = list[i]; list[i] = d; }
  else return;
  syncRefEntries(s);
  scheduleSaveState();
  renderScenes();
}

var assetSaveTimer = null;
function scheduleSaveAssets() {
  clearTimeout(assetSaveTimer);
  assetSaveTimer = setTimeout(async function () {
    try {
      var r = await api("/api/save_assets", { assets: assets });
      if (r && r.ok) applyLinkedScenes(r.scenes);
    } catch (e) {}
  }, 600);
}

// 后端算完连线会把 scenes 送回来，把 refs/ref_images 抄回本地，画布上的连线立刻跟着动
function applyLinkedScenes(list) {
  if (!list || !list.length) return;
  list.forEach(function (rs) {
    var s = scenes.find(function (x) { return x.id === rs.id; });
    if (!s) return;
    s.refs = rs.refs || [];
    if (rs.ref_images) s.ref_images = rs.ref_images;
    if (rs.refs_manual) s.refs_manual = true; else delete s.refs_manual;
  });
  renderScenes();
  renderBoard();
  renderMinimap();
}

// 手工排过引用的镜头，这一下就是把它交回自动重连
async function linkAssets(sceneId) {
  if (!sceneId) {
    var manual = scenes.filter(function (s) { return s.refs_manual; }).length;
    if (manual && !confirm("按名字重连会把 " + manual + " 个手动改过引用的镜头交回自动匹配，确定？")) return;
  }
  try {
    var r = await api("/api/link_assets", { scene_id: sceneId || "" });
    if (!r.ok) { toast("按名重连失败：" + (r.error || ""), "err"); return; }
    applyLinkedScenes(r.scenes);
    toast("已按资产名字重新连线（" + r.linked + " 个镜头有改动）", "ok");
  } catch (e) { toast("按名重连失败：" + e.message, "err"); }
}

async function deleteAsset(assetId) {
  var a = assetById(assetId);
  if (!a) return;
  if (!confirm("删掉资产「" + (a.name || "未命名") + "」？用到它的镜头会断开这条连线。")) return;
  try {
    var r = await api("/api/delete_asset", { asset_id: assetId });
    if (!r.ok) { toast("删除失败：" + (r.error || ""), "err"); return; }
    assets = r.assets || assets.filter(function (x) { return String(x.id) !== String(assetId); });
    applyLinkedScenes(r.scenes);
    refreshAssetSlots();
    renderBoard();
    toast("资产已删除", "ok");
  } catch (e) { toast("删除失败：" + e.message, "err"); }
}

// 加一条资产：先落盘进池子（算当前故事素材，入不入全局库由使用者点），再让它自己去连需要它的镜头
async function addAsset(kind) {
  var id = "a" + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36);
  assets = assets.concat([{ id: id, kind: kind, name: "", description: "",
                            file: null, views: {}, candidates: [], tags: [] }]);
  try {
    var r = await api("/api/save_assets", { assets: assets });
    if (r && r.ok) {
      if (r.assets) assets = r.assets;
      applyLinkedScenes(r.scenes);
    }
  } catch (e) { toast("加资产失败：" + e.message, "err"); return; }
  boardEditKey = "@" + id;     // 直接进编辑态，接着填名字和描述
  renderBoard();
  toast(ASSET_META[kind].label + "已加入资产池，填好名称后会自动连到用它的镜头", "ok", 8000);
}

// 当前故事素材 -> 全局素材库。ids 为空就入全部还没入库的，传 id 就只入那一条。
// 后端 library_ingest：底图 + 六视图逐张进 assets/ 并各建一份索引 → 拼一张封面小图 →
// 描述拆成关键词标签 → 登记回 asset_library.json（下次按名字或提示词检索复用）。
async function ingestAssets(ids) {
  var one = !!(ids && ids.length);
  var list = assets.filter(function (a) {
    return one ? ids.indexOf(String(a.id)) >= 0 : !a.in_library;
  });
  if (!list.length) { toast(one ? "这条资产不在了" : "没有待入库的素材（都在库里了）", "ok"); return; }
  var ask = one ? "把「" + (list[0].name || "这条资产") + "」入全局素材库？"
                : "把 " + list.length + " 条当前故事素材入全局素材库？";
  if (!confirm(ask + "底图和六视图会逐张复制进 assets/ 各建一份索引，再拼一张封面小图、把描述拆成关键词标签；以后别的故事提示词一致就直接复用。")) return;
  try {
    var r = await api("/api/library/ingest", { ids: one ? ids : null });
    if (!r.ok) { toast("入库失败：" + (r.error || ""), "err", 9000); return; }
    var off = [];
    if (!r.mysql) off.push("MySQL");
    if (!r.graph) off.push("Neo4j");
    var imgs = 0;
    (r.done || []).forEach(function (x) { imgs += x.images || 0; });
    toast("已入库 " + r.done.length + " 条、共 " + imgs + " 张图（逐张建了索引，含封面拼图）"
      + (r.skipped && r.skipped.length ? "，跳过 " + r.skipped.length + " 条（" + r.skipped.join("；") + "）" : "")
      + (off.length ? "；" + off.join(" / ") + " 不在线，索引与图谱这次没写" : "，索引、标签、图谱都写好了"), "ok", 8000);
    await restoreState();
    renderBoard();
  } catch (e) { toast("入库失败：" + e.message, "err"); }
}

// ---- 一键出片 ----------------------------------------------------------------------
//
// 把界面里散着的步串成一条链：LLM 拆镜 -> 逐镜写分镜词 -> 逐镜文生图定帧 -> 落到故事板
// （可选再生成六维资产图、逐镜出视频）。后端 auto_direct 在后台线程里跑，这里只轮询
// 进度 —— 整条链要几分钟，阻塞式请求会把页面拖死。

var autoJob = null;
var autoTimer = null;

// Agent 流水线。注册表从 /api/agents 拉，所以后端加减 agent 前端不用改。
// 两种跑法：
//   单个「运行」   -> /api/agent_run，作用在当前项目里已有的分镜上
//   「串联执行」   -> /api/auto_direct，按勾选顺序跑，一个失败剩下的就不跑

function autoPayload() {
  var g = $("frameGranularity");
  // 模型/接口按 agent 各配各的，整张表随每次运行发过去（和 key 一样不落盘在后端）
  return {
    granularity: g ? g.value : "fine",
    agent_models: agentModelsPayload()
  };
}

async function loadAgents() {
  var r;
  try { r = await api("/api/agents"); } catch (e) { return; }
  if (r && r.ok) { agentMeta = r.agents || []; renderAgents(agentMeta); renderAgentModelRows(); }
}

function renderAgents(list) {
  var box = $("agentList");
  if (!box) return;
  box.innerHTML = "";
  // 前四步（拆分镜 / 拆资产 / 素材库 / 资产出图）默认串上：它们都是地基，跑一遍只多几秒；
  // 没有资产图就往下生成，同一个角色会在每一镜换一张脸
  var chainOn = ["split", "entity", "library", "assetimg"];
  list.forEach(function (a) {
    if (a.model_only) return;   // 写剧本这类只在「Agent 模型」里配模型，不进流水线
    var row = document.createElement("div");
    row.className = "flex items-center gap-2 rounded-lg border border-white/10 bg-black/20 px-2 py-1.5";
    row.innerHTML =
      '<input type="checkbox" class="align-middle" data-chain="' + a.id + '"' +
        (chainOn.indexOf(a.id) >= 0 ? " checked" : "") + ' title="加入串联">' +
      '<iconify-icon icon="' + (a.icon || "lucide:box") + '" width="14" class="shrink-0 text-violet-300"></iconify-icon>' +
      '<div class="min-w-0 flex-1">' +
        '<p class="truncate text-[11px] font-semibold text-slate-200">' + esc(a.name) + '</p>' +
        '<p class="truncate text-[10px] text-slate-500">' + esc(a.desc) + '</p>' +
      '</div>' +
      '<span data-st="' + a.id + '" class="shrink-0 text-[10px] text-slate-500">待运行</span>' +
      '<button data-run="' + a.id + '" class="shrink-0 rounded-md border border-white/10 px-2 py-1 text-[10px] text-slate-300 transition hover:border-violet-400/50 hover:text-violet-200">运行</button>';
    box.appendChild(row);
  });
  box.querySelectorAll("[data-run]").forEach(function (b) {
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      runAgent(b.getAttribute("data-run"));
    });
  });
}

function setAgentState(aid, text, kind) {
  var el = document.querySelector('[data-st="' + aid + '"]');
  if (!el) return;
  el.textContent = text;
  el.className = "shrink-0 text-[10px] " +
    (kind === "run" ? "text-amber-300" : kind === "ok" ? "text-emerald-300"
     : kind === "err" ? "text-red-300" : "text-slate-500");
}

function agentChain() {
  var out = [];
  document.querySelectorAll("[data-chain]").forEach(function (c) {
    if (c.checked) out.push(c.getAttribute("data-chain"));
  });
  return out;
}

async function runAgent(aid) {
  var r = await api("/api/agent_run", Object.assign({ agent: aid }, autoPayload()));
  if (!r.ok) { toast("启动失败：" + (r.error || ""), "err"); return; }
  autoJob = r.job;
  setAgentState(aid, "排队…", "run");
  $("autoPanel").classList.remove("hidden");
  $("importPanel").classList.add("hidden");
  autoTick();
}

async function startAuto() {
  var idea = ($("autoIdea").value || "").trim();
  if (!idea) { toast("先写一句你的想法或脚本", "err"); return; }
  var chain = agentChain();
  if (chain.indexOf("split") === -1) chain.unshift("split");   // 串联总得从拆镜开始
  var r = await api("/api/auto_direct", Object.assign({ idea: idea, chain: chain }, autoPayload()));
  if (!r.ok) { toast("启动失败：" + (r.error || ""), "err"); return; }
  autoJob = r.job;
  chain.forEach(function (a) { setAgentState(a, "排队…", "run"); });
  $("autoPanel").classList.remove("hidden");
  $("importPanel").classList.add("hidden");
  autoTick();
}

function autoTick() {
  clearTimeout(autoTimer);
  if (!autoJob) return;
  api("/api/auto_direct_status?job=" + encodeURIComponent(autoJob)).then(function (r) {
    if (!r.ok) { $("autoStatus").textContent = r.error || "任务没了"; return; }
    var pct = r.total ? Math.round(r.done / r.total * 100) : 5;
    $("autoBar").style.width = pct + "%";
    $("autoStatus").textContent = r.step
      + (r.total ? "  " + r.done + "/" + r.total : "")
      + (r.current ? "  " + r.current : "");
    if (r.agent) setAgentState(r.agent, r.step, "run");
    if (r.error) {
      if (r.agent) setAgentState(r.agent, "失败", "err");
      toast((r.agent ? _agentLabel(r.agent) : "流水线") + "失败：" + r.error, "err", 12000);
      return;
    }
    if (r.step === "完成") {
      if (r.agent) setAgentState(r.agent, "完成", "ok");
      $("autoStatus").textContent = (r.result || "完成")
        + " · 共 " + (r.scenes || []).length + " 镜";
      restoreState().then(function () {
        toast((r.result || "已完成") + "，已落到故事板", "ok", 6000);
      });
      return;
    }
    if (r.step === "失败" || r.step === "已取消") return;
    autoTimer = setTimeout(autoTick, 1500);
  }).catch(function (e) {
    $("autoStatus").textContent = "轮询失败：" + e.message;
  });
}

function _agentLabel(aid) {
  var el = document.querySelector('[data-st="' + aid + '"]');
  return el ? el.previousElementSibling.textContent : aid;
}

$("btnAuto").addEventListener("click", startAuto);
$("btnAutoCancel").addEventListener("click", async function () {
  if (autoJob) await api("/api/auto_direct_cancel", { job: autoJob });
  $("autoStatus").textContent = "已取消";
  clearTimeout(autoTimer);
});
loadAgents();

// 分镜台事件委托
$("scenes").addEventListener("click", function (e) {
  // 引用徽章的 ↑/↓/× 只有 data-ref、没有 data-action。这里必须一起匹配 —— 只找 [data-action]
  // 会返回 null，下面整段被跳过，三个按钮点了没反应（删不掉也调不了顺序）。
  var actionEl = e.target.closest("[data-action],[data-ref]");
  var card = e.target.closest(".shot");
  if (actionEl && card) {
    var id = card.getAttribute("data-id");
    var a = actionEl.getAttribute("data-action");
    e.stopPropagation();
    // 引用徽章上的 ↑/↓/×：改的是同一个 scene.refs 顺序，重排后 <Subject N> 跟着变
    if (actionEl.getAttribute("data-ref")) {
      refMove(actionEl.getAttribute("data-ref"),
              parseInt(actionEl.getAttribute("data-ri")),
              actionEl.getAttribute("data-act"));
      return;
    }
    if (a === "relink") linkAssets(id);
    // 帧卡上的按钮直接复用画布那套动作：同一个变化帧，同一份逻辑
    else if (a === "board-split") boardSplit(id);
    else if (a === "board-gen") boardGenKeyframe(id, actionEl.getAttribute("data-idx"));
    else if (a === "board-seg") boardGenSegment(id, actionEl.getAttribute("data-idx"));
    else if (a === "board-pick") boardPickKeyframe(id, actionEl.getAttribute("data-idx"), actionEl.getAttribute("data-file"));
    else if (a === "board-frame-del") removeState(id, parseInt(actionEl.getAttribute("data-idx"), 10));
    else if (a === "compile") compileShot(id);
    else if (a === "gen") generateScene(id);
    else if (a === "frame") uploadFrame(id);
    else if (a === "frame-del") clearFrame(id);
    else if (a === "continue") continueVideo(id, null);
    else if (a === "continue-own") {
      var cs = scenes.find(function (x) { return x.id === id; });
      if (cs && cs.output) continueVideo(id, cs.output);
    }
    else if (a === "ding") dingFrame(id);
    else if (a === "keyframe") keyframeScene(id);
    else if (a === "ding-pick") pickDing(id, actionEl.getAttribute("data-file"));
    else if (a === "ding-preview") openDingPreview(id, actionEl.getAttribute("data-file"));
    else if (a === "voice") uploadVoice(id);
    else if (a === "voice-del") clearVoice(id);
    else if (a === "guide") uploadGuide(id);
    else if (a === "guide-del") removeGuide(id, parseInt(actionEl.getAttribute("data-gi")));
    else if (a === "whitebox") openWhiteboxPicker(id);
    else if (a === "whitebox-del") detachWhitebox(id, actionEl.getAttribute("data-file"));
    else if (a === "up") moveScene(id, -1);
    else if (a === "down") moveScene(id, 1);
    else if (a === "del") removeScene(id);
    return;
  }
  if (card) selectScene(parseInt(card.getAttribute("data-index")));
});
$("scenes").addEventListener("input", function (e) {
  var t = e.target;
  if (t.dataset && t.dataset.id && t.dataset.field) {
    var s = scenes.find(function (x) { return x.id === t.dataset.id; });
    if (!s) return;
    var f = t.dataset.field, v = t.value;
    // 帧卡上的输入写进那一个变化帧，镜头卡上的写进镜头
    var target = (t.dataset.frame === undefined || t.dataset.frame === "")
      ? s : (s.states || [])[parseInt(t.dataset.frame, 10)];
    if (!target) return;
    if (f === "seconds") target.seconds = clampInt(v, 4, 15, 5);
    else if (f === "steps") target.steps = clampInt(v, 5, 50, 25);
    else if (f === "seed") target.seed = String(v).trim() !== "" ? parseInt(v) : null;
    else target[f] = v;
    if (f === "seconds" && scenes[curIdx] && scenes[curIdx].id === t.dataset.id) renderMonitor();
    if (f === "seconds" || f === "subtitle") renderTimeline();
    scheduleSaveState();
  }
});
$("scenes").addEventListener("change", function (e) {
  var addSel = e.target;
  if (addSel && addSel.getAttribute && addSel.getAttribute("data-refadd")) {
    var sid = addSel.getAttribute("data-refadd");
    var sv = scenes.find(function (x) { return x.id === sid; });
    var aid = addSel.value;
    if (sv && aid && assetById(aid)) {
      if ((sv.refs || []).some(function (x) { return String(x) === String(aid); })) {
        toast("这个素材已经引用了", "err");
      } else {
        sv.refs = (sv.refs || []).concat([aid]);
        sv.refs_manual = true;      // 手动加进来的引用：这一镜不再自动连线
        syncRefEntries(sv);
        scheduleSaveState();
        renderScenes();
      }
    }
    addSel.value = "";
    return;
  }
});
$("scenes").addEventListener("change", function (e) {
  var t = e.target;
  if (!(t.dataset && t.dataset.id && t.dataset.field)) return;
  var s = scenes.find(function (x) { return x.id === t.dataset.id; });
  if (!s) return;
  s[t.dataset.field] = t.type === "checkbox" ? t.checked : t.value;
  if (t.dataset.field === "mode") {
    var map = modelStepsFor();
    s.steps = map[t.value] || map["标准"];
    var stepsEl = document.querySelector('[data-id="' + t.dataset.id + '"][data-field="steps"]');
    if (stepsEl) stepsEl.value = s.steps;
  }
  if (scenes[curIdx] && scenes[curIdx].id === t.dataset.id) renderMonitor();
  if (t.dataset.field === "seconds" || t.dataset.field === "subtitle") renderTimeline();
  scheduleSaveState();
});

// 素材库事件委托
$("assets").addEventListener("click", function (e) {
  var el = e.target.closest("[data-action]");
  if (el) {
    var card = el.closest(".asset-card");
    if (!card) return;
    var a = el.getAttribute("data-action");
    if (a === "asset-pick") pickLibraryAsset(card.getAttribute("data-path"));
    else if (a === "asset-del") deleteLibraryAsset(card.getAttribute("data-path"));
    else if (a === "asset-tag") tagAsset(card.getAttribute("data-path"));
    else if (a === "asset-tag-manual") manualTagAsset(card.getAttribute("data-path"));
  }
});

$("saved").addEventListener("click", function (e) {
  var el = e.target.closest("[data-action]");
  if (el) {
    var card = el.closest(".saved-card");
    if (!card) return;
    var a = el.getAttribute("data-action");
    if (a === "saved-del") deleteOutput(card.getAttribute("data-path"));
  }
});

// 顶部/面板按钮
$("btnImport").addEventListener("click", function () {
  $("importPanel").classList.toggle("hidden");
  if (!$("importPanel").classList.contains("hidden")) $("script").focus();
});
$("btnImportClose").addEventListener("click", function () { $("importPanel").classList.add("hidden"); });
// 老的「全局素材库」弹窗：逻辑原样搬进这个函数，现在由统一资产库的
// 「完整素材库面板」按钮调用（左栏那个按钮改成开统一面板了）。
function openAssetLibraryPanel() {
  var p = $("assetPanel");
  assetLibraryPickTarget = "";
  assetLibraryPickBusy = false;
  $("assetPickerBanner").classList.add("hidden");
  $("assetPickerBanner").classList.remove("flex");
  $("assetLibraryHelp").classList.remove("hidden");
  renderAssets(currentAssets);
  p.classList.remove("hidden");
  loadAssets();
  loadAssetsTags();
}
// 左栏「资产库」按钮：开统一面板（老界面资产库重构 · 第一批）。
// 原来那个「全局素材库」弹窗没删，从新面板的「完整素材库面板」按钮照样进得去。
$("btnAssets").addEventListener("click", function () {
  if (assetHub.open) closeAssetHub();
  else openAssetHub("project");
});
$("btnAssetRefresh").addEventListener("click", loadAssets);
$("btnAssetPickerCancel").addEventListener("click", closeAssetLibraryPicker);
$("btnAssetUpload").addEventListener("click", uploadAsset);
$("btnSaved").addEventListener("click", function () {
  var p = $("savedPanel");
  p.classList.toggle("hidden");
  if (p.classList.contains("hidden")) {
    // 面板只是藏起来，卡片留着；但视频得停，不然关掉还在后台出声。
    Array.prototype.forEach.call(p.querySelectorAll("video"), function (v) { v.pause(); });
  } else {
    loadOutputs();
  }
});
$("btnSavedRefresh").addEventListener("click", function () { loadOutputs(true); });
$("btnOptimize").addEventListener("click", optimize);
$("btnAddScene").addEventListener("click", addScene);
// 监视器：桌面端不再占一列，改成浮在画布上的抽屉，默认收起 —— 画布才铺得满
if ($("btnMonitorToggle")) $("btnMonitorToggle").addEventListener("click", function () {
  var pane = $("monitorPane");
  if (!pane) return;
  pane.classList.toggle("monitor-off");
  toast(pane.classList.contains("monitor-off") ? "监视器已收起" : "监视器已打开（浮在画布上）", "ok", 2000);
});
$("btnConcat").addEventListener("click", concat);
$("toast").addEventListener("click", function () { $("toast").classList.add("hidden"); });
$("btnReset").addEventListener("click", reset);
$("btnCleanup").addEventListener("click", function () {
  $("cleanupPanel").classList.remove("hidden");
  cleanupPreview();
});
$("btnCleanupClose").addEventListener("click", function () { $("cleanupPanel").classList.add("hidden"); });
$("btnCleanupCancel").addEventListener("click", function () { $("cleanupPanel").classList.add("hidden"); });
$("btnCleanupRun").addEventListener("click", runCleanup);
$("ckArtifacts").addEventListener("change", cleanupPreview);
$("ckScenes").addEventListener("change", cleanupPreview);
$("btnPagePrev").addEventListener("click", function () { if (curIdx > 0) selectScene(curIdx - 1); });
$("timeline").addEventListener("click", function (e) {
  var el = e.target.closest("[data-idx]");
  if (el) selectScene(parseInt(el.getAttribute("data-idx")));
});
$("monitorVideo").addEventListener("timeupdate", function () {
  var s = scenes[curIdx];
  if (!s || !s.output) return;
  movePlayhead(shotStartSec(curIdx) + this.currentTime);
});
$("btnPageNext").addEventListener("click", function () { if (curIdx < scenes.length - 1) selectScene(curIdx + 1); });
$("btnFinalClose").addEventListener("click", function () {
  $("finalModal").classList.add("hidden");
  $("finalModalVideo").pause();
});
$("btnDingClose").addEventListener("click", closeImagePreview);
$("btnDingUse").addEventListener("click", useImagePreview);
$("btnDingPrev").addEventListener("click", function () { shiftImagePreview(-1); });
$("btnDingNext").addEventListener("click", function () { shiftImagePreview(1); });
document.addEventListener("keydown", function (e) {
  if ($("dingModal").classList.contains("hidden")) return;
  if (e.key === "Escape") closeImagePreview();
  else if (e.key === "ArrowLeft") shiftImagePreview(-1);
  else if (e.key === "ArrowRight") shiftImagePreview(1);
});
$("btnPrev").addEventListener("click", prevShot);
$("btnNext").addEventListener("click", nextShot);
$("btnGenAll").addEventListener("click", generateAll);
$("btnStop").addEventListener("click", function () { genAllStop = true; cancelCurrent(); });
$("btnCancel").addEventListener("click", cancelCurrent);
$("btnPause").addEventListener("click", function () {
  genAllPaused = !genAllPaused;
  setPauseButton();
  toast(genAllPaused ? "已暂停：当前镜头完成后不再继续" : "已继续生成", "ok");
});
$("btnDocx").addEventListener("click", function () { $("docx").click(); });
$("btnScriptAI").addEventListener("click", aiScript);
$("btnSettings").addEventListener("click", function () { fillSettingsForm(); $("settingsPanel").classList.remove("hidden"); });
$("btnSettingsClose").addEventListener("click", function () { $("settingsPanel").classList.add("hidden"); });
$("btnSettingsSave").addEventListener("click", applySettings);
$("btnSettingsReset").addEventListener("click", resetSettings);
$("btnTestDeepseek").addEventListener("click", function () { testLlm("deepseek"); });
$("btnTestQwen").addEventListener("click", function () { testLlm("qwen"); });
$("themePicker").addEventListener("click", function (e) {
  var b = e.target.closest("[data-theme]");
  if (!b) return;
  settings.theme = b.getAttribute("data-theme");
  saveSettings();
  applyTheme();
});
$("btnGraph").addEventListener("click", function () { $("graphPanel").classList.remove("hidden"); loadGraph(); });
$("btnGraphScript").addEventListener("click", function () { setGraphMode("script"); });
$("btnGraphAssets").addEventListener("click", function () { setGraphMode("assets"); });
$("btnGraphClose").addEventListener("click", function () { $("graphPanel").classList.add("hidden"); });
$("btnGraphAdd").addEventListener("click", addGraphNode);
$("btnGraphSave").addEventListener("click", saveGraph);
$("videoModelSel").addEventListener("change", function () {
  videoModel = this.value;
  settings.video_model = videoModel;
  saveSettings();
  var map = modelStepsFor();
  scenes.forEach(function (s) {
    s.steps = map[s.mode] || map["标准"];
    var el = document.querySelector('[data-id="' + s.id + '"][data-field="steps"]');
    if (el) el.value = s.steps;
  });
  if (scenes[curIdx]) renderMonitor();
  toast("模型已切换：" + videoModel + "（各镜头步数已按档位重算）", "ok");
});
$("btnGlobal").addEventListener("click", function () { fillGlobalForm(); $("globalPanel").classList.remove("hidden"); });
$("btnGlobalClose").addEventListener("click", function () { $("globalPanel").classList.add("hidden"); });
$("btnGlobalSave").addEventListener("click", saveGlobal);
// ---- 故事板画布（无限画布：每个镜头的「变化帧」按顺序连成链）----
var boardView = "board";   // 故事板画布是主视图，分镜卡片退成编辑单镜的备用视图
var boardPos = {};
var boardPan = { x: 40, y: 40 };
var boardZoom = 1;
var boardInit = false;          // 首次进画布时按标准视角展开，之后保留用户自己的视角
var assetOpen = {};             // 画布上哪张资产卡被展开了（收起的卡只占 232px）
var boardMiniView = null;       // 小地图的缩放/偏移，供点击换算坐标
var boardBusy = {};
var boardEditKey = null;   // 正在就地编辑的变化帧（卡片 key），null 表示没有
var boardDomMap = {};      // 卡片 key -> 已渲染的 DOM 元素，避免整块重绘

function boardOpts(list, cur) {
  return list.map(function (v) {
    return '<option value="' + esc(v) + '"' + (v === cur ? " selected" : "") + '>' + esc(v) + '</option>';
  }).join("");
}

function boardEditFormHtml(node) {
  // 没拆过变化帧的镜头 node.state 是 null，就地编辑镜头本身（和卡片列表里那条 shotCardHTML 同一套字段）
  var s = node.scene, x = node.state || node.scene, i = node.idx;
  var IN = "w-full rounded border border-white/10 bg-[#0f131b] px-1.5 py-1 text-[10px] text-slate-200 outline-none focus:border-violet-400/50";
  return '<div class="px-2.5 py-2">'
    + '<textarea data-field="prompt" class="' + IN + ' h-[62px] resize-none leading-4" placeholder="这一帧的画面描述">' + esc(x.prompt || "") + '</textarea>'
    + '<div class="mt-1 flex gap-1">'
    + '<select data-field="shot" class="' + IN + '">' + boardOpts(SHOTS, x.shot) + '</select>'
    + '<select data-field="camera" class="' + IN + '">' + boardOpts(CAMERAS, x.camera) + '</select>'
    + '<input data-field="seconds" type="number" min="3" max="15" value="' + (x.seconds || 4) + '" class="' + IN + ' w-14 shrink-0" title="' + (node.state ? "从这一帧推进到下一帧的秒数" : "这个镜头的时长") + '">'
    + '</div>'
    + '<input data-field="subtitle" value="' + esc(x.subtitle || "") + '" placeholder="台词字幕（可空）" class="' + IN + ' mt-1">'
    + '<div class="mt-1.5 flex gap-1.5">'
    + '<button data-action="board-edit-save" data-scene="' + esc(s.id) + '" data-idx="' + i + '" class="flex-1 rounded-md border border-emerald-400/30 bg-emerald-400/10 py-1 text-[10px] text-emerald-200 transition hover:bg-emerald-400/20">保存</button>'
    + '<button data-action="board-edit-cancel" class="rounded-md border border-white/10 px-3 py-1 text-[10px] text-slate-400 transition hover:text-slate-200">取消</button>'
    + '</div></div>';
}

// 画布坐标：故事主轴横着走（左→右），一个镜头占一列，列内变化帧往下叠；
// 资产栏在最左边。竖着排 29 个镜头会把画布拉到一万多像素高，横向才排得下。
var CARD_W = 252, CARD_H = 326;
var ASSET_CARD_H = 500; // 资产卡展开后的高度（含候选图与六视图网格）
var ASSET_COMPACT_H = 232;  // 收起时只留「头 + 底图 + 六视图进度」：29 个资产按网格排，不再是一条一万多像素的长线
var ASSET_COLS = 3;         // 资产区按 3 列网格铺，从 ASSET_X 往左长，不压到镜头列
var ASSET_GAP_X = 16, ASSET_GAP_Y = 18;
var PORT_Y = 26;        // 卡片左右端口的中心高度：连线从这里进出，和 LibTV 的节点端口一样
var COL_W = 300;        // 一个镜头占一列的列宽
var ROW_H = 384;        // 列内变化帧之间的行距（留出写运镜标签的缝）
var ASSET_X = -320;     // 资产区最右一列的 x
var HEADER_H = 46;      // 列头高度
var HEADER_GAP = 8;     // 列头与卡片之间的缝
// 衍生节点（宫格）：每次生成都在父节点下面挂一个，虚线连回，多版本并存 —— 照着 LibTV 的做法
var VERSION_GAP = 16, VERSION_H = 98, TILE = 40, BATCH_PITCH = 96, BATCH_MAX = 3;

// 一个节点下面挂了几个宫格衍生节点（每次生成一个）
function boardBatchesOf(node) {
  if (node.batch || node.kind || node.header) return [];
  var slot = node.idx === null ? node.scene : node.state;
  var field = node.idx === null ? "clip" : "keyframe";
  var all = slot[field + "_batches"] || [];
  return all.slice(-BATCH_MAX).map(function (b) {
    return { key: node.key + "@b" + b.n, parent: node, batch: b, field: field, slot: slot };
  });
}

// 各类节点的真实高度，供排布与包围盒计算使用
function boardNodeH(n) {
  if (n.batch) return VERSION_H;
  if (n.header) return HEADER_H;
  if (n.kind) return assetOpen[(n.asset || {}).id] ? ASSET_CARD_H : ASSET_COMPACT_H;
  return CARD_H;
}

// 列内累计高度：前面的节点如果挂了宫格，下面那个变化帧要往下让
function boardColumnY(s, upTo) {
  var y = 0;
  var list = boardNodesOf(s);
  for (var i = 0; i < upTo && i < list.length; i++) {
    y += ROW_H + (boardBatchesOf(list[i]).length ? VERSION_H : 0);
  }
  return y;
}
var MIN_ZOOM = 0.05, MAX_ZOOM = 2.5;
var READABLE_ZOOM = 0.45;   // 低于这个比例卡片就看不清了

// 资产节点：角色/场景/道具/设备，摆在最左边一栏，从它们长出真正被引用的连线。
// 以前是 ASSET_KINDS.map —— 每类一个节点，等于「整部片子只能有一个角色一个场景」；
// 现在素材池里有几条就出几个节点。
function boardAssetNodes() {
  return (assets || []).map(function (a) {
    return { key: "@" + a.id, kind: a.kind, label: a.name || "未命名资产", asset: a, obj: a };
  });
}
// 列头：缩到很小的时候也能认出哪一列是第几个镜头
function boardHeaderNodes() {
  return scenes.map(function (s) { return { key: "@h" + s.id, header: true, scene: s }; });
}
function boardHeaderPos(s) {
  return { x: scenes.indexOf(s) * COL_W, y: -(HEADER_H + HEADER_GAP) };
}

// 「+」跟着**列头卡**走：列头是这一列的招牌，拖到哪儿「+」就跟到哪儿。
// 关键是"实时跟"——卡片拖动过程中只重画连线、不重渲染节点，所以位置必须由 boardPlacePlus()
// 在每次 boardRenderEdges() 里重算一遍；否则拖动时「+」会落在原地，松手后才"飞"过去。
function boardHeaderPosOf(s) { return boardPosOf("@h" + s.id); }
// 末尾「+ 新增镜头」的位置：最后一列列头右边
function boardAddPos() {
  if (!scenes.length) return { x: 0, y: -(HEADER_H + HEADER_GAP) };
  var p = boardHeaderPosOf(scenes[scenes.length - 1]);
  return { x: p.x + CARD_W + 6, y: p.y };
}
// 只挪位置、不重建元素 —— 拖动列头时每帧调一次
function boardPlacePlus() {
  var box = $("boardNodes");
  var add = box.querySelector(".board-add");
  if (add) {
    var ap = boardAddPos();
    add.style.left = ap.x + "px";
    add.style.top = ap.y + "px";
  }
}
// 资产卡默认落位：按它在资产池里的次序排在左边一栏。
// 以前这里收的是 kind（@character 那三个旧槽位名），真实资产 id（@girl、@e1c0e5d2f）
// 落不进 ASSET_KINDS，整张卡就掉进 boardDefaultPos 的兜底 (0,0) —— 几张资产卡叠在原点、
// 压在第一个镜头上；按「整理布局」删掉位置后还会再叠一次。
function boardAssetDefaultPos(key) {
  var i = -1;
  for (var k = 0; k < assets.length; k++) {
    if ("@" + assets[k].id === key) { i = k; break; }
  }
  if (i < 0) i = ASSET_KINDS.indexOf(key.slice(1));
  if (i < 0) return null;
  // 从最右一列往左铺：镜头列仍然从 x=0 开始，资产区不会压到第一列镜头
  var cols = Math.min(ASSET_COLS, Math.max(1, assets.length));
  var col = i % cols, row = Math.floor(i / cols);
  return {
    x: ASSET_X - (cols - 1 - col) * (CARD_W + ASSET_GAP_X),
    y: row * (ASSET_COMPACT_H + ASSET_GAP_Y),
  };
}
function boardAllNodes() {
  var out = boardAssetNodes().concat(boardHeaderNodes());
  scenes.forEach(function (s) {
    boardNodesOf(s).forEach(function (n) {
      out.push(n);
      out = out.concat(boardBatchesOf(n));   // 宫格衍生节点也算画布上的节点
    });
  });
  return out;
}

// idx 用 null / "" 都表示「整个镜头」（没有变化帧）。卡片上的按钮对 idx===null 传的是空串，
// parseInt 之后是 NaN，所以这三种都要归一成"没有下标"，否则 boardKey 会拼出 "scene4#NaN"，
// 和卡片真实的 key "scene4" 对不上 —— 编辑态永远打不开（新增镜头无法编辑就是这个）。
function boardKey(sceneId, idx) {
  if (idx === null || idx === undefined || idx === "" || (typeof idx === "number" && isNaN(idx))) return sceneId;
  return sceneId + "#" + idx;
}

function boardNodesOf(s) {
  var st = (s.states && s.states.length) ? s.states : null;
  if (!st) return [{ key: boardKey(s.id, null), scene: s, idx: null, state: null }];
  return st.map(function (x, i) { return { key: boardKey(s.id, i), scene: s, idx: i, state: x }; });
}

function boardDefaultPos(key) {
  for (var k = 0; k < scenes.length; k++) {
    var s = scenes[k];
    if (key === "@h" + s.id) return boardHeaderPos(s);
    var list = boardNodesOf(s);
    for (var i = 0; i < list.length; i++) {
      var y = boardColumnY(s, i);
      if (list[i].key === key) return { x: k * COL_W, y: y };
      var bs = boardBatchesOf(list[i]);
      for (var j = 0; j < bs.length; j++) {
        if (bs[j].key === key) return { x: k * COL_W + j * BATCH_PITCH, y: y + CARD_H + VERSION_GAP };
      }
    }
  }
  return { x: 0, y: 0 };
}

function boardPosOf(key) {
  if (boardPos[key]) return boardPos[key];
  // 别把资产键写死成某几种：加一类资产（比如「设备」）就会掉进兜底分支、落到 (0,0) 跟镜头重叠
  if (key.charAt(0) === "@" && key.indexOf("@h") !== 0 && key !== "@add") {
    var ap = boardAssetDefaultPos(key);   // 列头和末尾的「+」另有归位逻辑，不走资产栏
    if (ap) return ap;
  }
  return boardDefaultPos(key);
}

function boardAssetCardHtml(node) {
  var o = node.obj || {};
  var aid = String((node.asset || {}).id || "");
  var busy = !!assetBusy[aid];
  var cands = o.candidates || [];
  var meta = ASSET_META[node.kind] || {};
  var views = o.views || {};
  var viewDone = VIEW_ORDER.filter(function (v) { return !!views[v[0]]; }).length;
  var viewBusy = !!assetViewBusy[aid];
  var viewLabel = assetViewLabel[aid];
  var open = !!assetOpen[aid];
  var tall = open || boardEditKey === node.key;   // 编辑态内容多，按展开高度画，不然会溢出
  var p = boardPosOf(node.key);
  // 素材库分两层：池子里的是「当前故事素材」，命中的全局素材直接复用
  var tag = o.from_library ? ["复用", "bg-cyan-400/15 text-cyan-300", "全局素材命中：同名同类的实体以前入过库，这里直接复用"]
    : (o.in_library ? ["已入库", "bg-cyan-400/15 text-cyan-300", "已经在全局素材库里，别的故事写到这个名字可以直接复用"]
      : ["待入库", "bg-amber-400/15 text-amber-300", "当前故事素材：还没进全局素材库，点「入库」才进"]);

  // 卡片是定高的，所以竖向按「头 / 图 / 描述 / 两行操作 / 六视图」分栏，六视图吃掉剩余高度。
  // 以前六视图写死两张 54px 的格子，剩下的空间全留在卡片底部 —— 现在把这块高度给六视图，图也看得清。
  var head = '<div class="board-card absolute flex flex-col rounded-xl border ' + (o.file ? "border-white/20" : "border-white/10")
    + ' bg-[#2b2b2b] shadow-lg shadow-black/40" data-key="' + esc(node.key)
    + '" data-asset="' + esc(aid) + '" style="left:' + p.x
    + 'px;top:' + p.y + 'px;width:' + CARD_W + 'px;height:' + (tall ? ASSET_CARD_H : ASSET_COMPACT_H) + 'px;z-index:' + (open ? 20 : 1) + '">'
    + '<span class="board-port" data-port="out" title="从这里拖到镜头卡左边的圆点，这一镜就引用它（也可以点一下拿起来，再点镜头卡）" style="right:-7px;top:' + (PORT_Y - 7) + 'px"></span>'
    + '<div class="flex h-9 shrink-0 cursor-move items-center gap-1.5 border-b border-white/[0.06] px-2.5">'
    + '<iconify-icon class="shrink-0 text-slate-500" icon="lucide:' + (meta.icon || "image") + '" width="12"></iconify-icon>'
    + '<span class="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-200" title="' + esc(node.label) + '">' + esc(node.label) + '</span>'
    + '<span class="shrink-0 rounded px-1 py-[1px] text-[9px] ' + tag[1] + '" title="' + tag[2] + '">' + tag[0] + '</span>'
    + '<button data-action="' + (open ? "board-asset-close" : "board-asset-open") + '" data-asset="' + esc(aid) + '" title="' + (open ? "收起（三列网格里只留底图）" : "展开：看描述、候选图和概念六视图") + '" class="grid h-5 w-5 shrink-0 place-items-center rounded text-slate-500 transition hover:bg-white/10 hover:text-white">' + (open ? "▾" : "▸") + '</button>'
    + '<button data-action="board-asset-del" data-asset="' + esc(aid) + '" title="删掉这条资产（用到它的镜头会断开这条连线）" class="grid h-5 w-5 shrink-0 place-items-center rounded text-slate-500 transition hover:bg-red-400/15 hover:text-red-300">✕</button></div>';

  // 底图：常显「点击更换」，不用 hover 才知道这里能点；没有图时直接说下一步该做什么
  var pick = '<button type="button" data-action="board-library" data-asset="' + esc(aid) + '" title="点击从素材库选择底图" class="group relative block h-[128px] w-full shrink-0 cursor-pointer overflow-hidden rounded-lg border ' + (o.file ? "border-white/[0.08]" : "border-dashed border-white/12") + ' bg-black/40 p-0 text-left">'
    + (o.file ? '<img data-file="' + esc(o.file) + '" alt="" class="h-full w-full object-contain" src="/input/' + encodeURI(o.file) + '" loading="lazy">'
      + '<span class="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[9px] text-slate-300">' + (o.from_library ? "素材库" : "AI生成") + '</span>'
      + '<span class="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-end gap-1 bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-3 text-[9px] text-slate-300 transition group-hover:opacity-0">点击更换</span>'
      : '<div class="flex h-full flex-col items-center justify-center gap-1 px-3 text-center text-slate-600"><iconify-icon icon="lucide:image" width="20"></iconify-icon><span class="text-[10px] leading-4">从素材库选一张，<br>或让 AI 出一张</span></div>')
    + (busy ? '<div class="absolute inset-0 flex items-center justify-center bg-black/70 text-[11px] text-slate-200">生成中…</div>' : '')
    + '<div class="pointer-events-none absolute inset-0 grid place-items-center bg-black/35 opacity-0 transition group-hover:opacity-100"><span class="flex items-center gap-1.5 rounded-md border border-white/15 bg-black/80 px-2.5 py-1.5 text-[10px] text-slate-100"><iconify-icon icon="lucide:images" width="12"></iconify-icon>从素材库选择</span></div>'
    + '</button>';

  var candsHtml = cands.length ? '<div class="mt-1.5 flex shrink-0 gap-1 overflow-x-auto">' + cands.map(function (f) {
    return '<img data-action="board-asset-pick" data-asset="' + esc(aid) + '" data-file="' + esc(f) + '" title="点这张设为底图" class="h-10 w-12 shrink-0 cursor-pointer rounded border bg-black/40 object-contain ' + (o.file === f ? "border-violet-400/70" : "border-white/10 hover:border-violet-400/40") + '" src="/input/' + encodeURI(f) + '">';
  }).join("") + '</div>' : '';

  if (!open && boardEditKey !== node.key) {
    return head
      + '<div class="flex min-h-0 flex-1 flex-col px-2.5 pb-2.5 pt-2">'
      + pick
      + '<p class="mt-1.5 line-clamp-1 text-[10px] leading-4 text-slate-500">' + esc(o.description || ("点▸展开写" + (meta.short || "资产") + "描述")) + '</p>'
      + '<div class="mt-auto flex items-center gap-1.5 pt-1">'
      + '<span class="text-[10px] ' + (viewDone === VIEW_ORDER.length ? "text-emerald-300" : viewDone ? "text-violet-300" : "text-slate-500") + '">六视图 ' + viewDone + '/' + VIEW_ORDER.length + '</span>'
      + (cands.length ? '<span class="text-[10px] text-slate-500">· 候选 ' + cands.length + '</span>' : '')
      + '<span class="ml-auto text-[10px] text-slate-600">' + esc((ASSET_META[node.kind] || {}).short || "") + '</span>'
      + '</div></div></div>';
  }

  if (boardEditKey === node.key) {
    var IN = "w-full rounded-md border border-white/10 bg-[#0f131b] px-1.5 py-1 text-[10px] text-slate-200 outline-none focus:border-cyan-400/50";
    return head
      + '<div class="flex min-h-0 flex-1 flex-col px-2.5 pb-2.5 pt-2">'
      + pick
      + '<input data-field="name" value="' + esc(o.name || "") + '" placeholder="名称，例：三号灌装线" class="' + IN + ' mt-2">'
      + '<textarea data-field="description" placeholder="' + esc(meta.hint || "描述") + '" class="' + IN + ' mt-1.5 min-h-[72px] flex-1 resize-none leading-4">' + esc(o.description || "") + '</textarea>'
      + '<div class="mt-2 flex shrink-0 gap-1.5">'
      + '<button data-action="board-asset-save" data-asset="' + esc(aid) + '" class="h-7 flex-1 rounded-md border border-emerald-400/30 bg-emerald-400/10 text-[11px] text-emerald-200 transition hover:bg-emerald-400/20">保存</button>'
      + '<button data-action="board-asset-cancel" class="h-7 rounded-md border border-white/10 px-3 text-[11px] text-slate-400 transition hover:text-slate-200">取消</button>'
      + '</div></div></div>';
  }

  var BTN = "flex h-7 items-center justify-center whitespace-nowrap rounded-md text-[11px] transition ";
  return head
    + '<div class="flex min-h-0 flex-1 flex-col px-2.5 pb-2.5 pt-2">'
    + pick
    + candsHtml
    // 描述整块可点，空态直接写出这一栏该填什么
    + '<div class="mt-2 min-h-[32px] shrink-0 cursor-text rounded-md px-1.5 py-1 transition hover:bg-white/[0.05]" data-action="board-asset-edit" data-key="' + esc(node.key) + '" title="' + esc((meta.hint || "") + " · 点这里改名称和描述") + '">'
    + '<p class="line-clamp-2 text-[11px] leading-[15px] text-slate-400">'
    + (o.description ? esc(o.description) : "点这里写" + (meta.short || "") + "描述") + '</p></div>'
    // 主操作一行、辅助操作一行：原来五个按钮挤在同一行，10px 字还要各自变形
    + '<div class="mt-2 flex shrink-0 gap-1.5">'
    + '<button data-action="board-asset-gen" data-asset="' + esc(aid) + '" class="' + BTN + 'flex-1 gap-1 border border-cyan-400/30 bg-cyan-400/12 font-medium text-cyan-100 hover:bg-cyan-400/20"><iconify-icon icon="lucide:sparkles" width="12"></iconify-icon>AI 生成底图</button>'
    + '<button data-action="board-asset-edit" data-key="' + esc(node.key) + '" title="改名称和描述" class="' + BTN + 'shrink-0 border border-white/12 bg-white/[0.04] px-2.5 text-slate-300 hover:border-white/25 hover:text-white">编辑</button>'
    + '</div>'
    + '<div class="mt-1.5 flex shrink-0 gap-1.5">'
    + '<button data-action="board-views" data-asset="' + esc(aid) + '" title="用底图生成图像概念稿；它不是由同一个三维模型渲染" class="' + BTN + 'flex-1 border border-white/12 bg-white/[0.04] text-slate-300 hover:border-violet-400/40 hover:text-white">概念六视图</button>'
    + '<button data-action="board-studio-3d" data-asset="' + esc(aid) + '" title="进入三维资产生产台：参考图、Blender 建模、工程六视图、白模拆件" class="' + BTN + 'shrink-0 border border-white/12 bg-white/[0.04] px-2 text-slate-300 hover:border-cyan-400/40 hover:text-white">3D生产</button>'
    + (o.file ? '<button data-action="board-asset-ingest" data-asset="' + esc(aid) + '" title="这条当前故事素材入库：复制进 assets/，建索引、打标签、建图谱，以后别的故事直接复用" class="' + BTN + 'shrink-0 border border-cyan-400/25 bg-cyan-400/10 px-2 text-cyan-200 hover:bg-cyan-400/20">入库</button>' : '')
    + '</div>'
    // 六视图：网格撑满剩余高度，空格子写方向 + 悬停提示「点这里只重出这一张」
    + '<div class="mt-2 flex min-h-0 flex-1 flex-col border-t border-white/[0.06] pt-2">'
    + '<div class="mb-1.5 flex shrink-0 items-center gap-1.5">'
    + '<span class="text-[10px] text-slate-400">概念六视图</span>'
    + '<span class="text-[10px] text-slate-400">' + (viewDone ? "图生图" : "点下面的按钮一次出六张") + '</span>'
    + '<span class="ml-auto text-[10px] ' + (viewDone === VIEW_ORDER.length ? "text-emerald-300" : "text-slate-500") + '">' + viewDone + '/' + VIEW_ORDER.length + '</span></div>'
    + (viewBusy ? '<div class="flex flex-1 items-center justify-center rounded-md bg-black/40 text-[10px] text-violet-200">' + esc(viewLabel || "生成中…") + '</div>'
      : '<div class="grid min-h-0 flex-1 grid-cols-3 grid-rows-2 gap-1.5">' + VIEW_ORDER.map(function (v) {
        var rel = views[v[0]];
        return '<div data-action="board-view-one" data-asset="' + esc(aid) + '" data-view="' + v[0] + '" class="group relative cursor-pointer overflow-hidden rounded-md border ' + (rel ? "border-violet-400/30" : "border-white/[0.07] bg-white/[0.015] hover:border-violet-400/45 hover:bg-white/[0.03]") + '" title="' + v[1] + '视图 · 点这里只重出这一张">'
          + (rel ? '<img class="h-full w-full object-cover" src="/input/' + encodeURI(rel) + '" loading="lazy">'
            : '<div class="flex h-full items-center justify-center gap-1 text-slate-400"><span class="text-[10px]">' + v[1] + '</span><iconify-icon class="opacity-0 transition group-hover:opacity-100" icon="lucide:refresh-cw" width="10"></iconify-icon></div>')
          + (rel ? '<span class="absolute inset-x-0 bottom-0 bg-black/60 text-center text-[9px] text-slate-300">' + v[1] + '</span>' : '')
          + '</div>';
      }).join("") + '</div>')
    + '</div>'
    + '</div></div>';
}

function boardApplyTransform() {
  $("boardWorld").style.transform = "translate(" + boardPan.x + "px," + boardPan.y + "px) scale(" + boardZoom + ")";
  $("boardZoomLabel").textContent = Math.round(boardZoom * 100) + "%";
  boardMiniViewport();
}

// 小地图：把整张画布缩成一小块，画出所有节点和当前视口，点哪跳哪
function renderMinimap() {
  var mini = $("boardMini");
  if (!mini || boardView !== "board" || !scenes.length) { if (mini) mini.innerHTML = ""; return; }
  var b = boardBounds();
  var W = mini.clientWidth || 180, H = mini.clientHeight || 118;
  // 横竖分开缩放：故事板又宽又扁，等比缩放会把小地图 2/3 的高度白白空掉，点起来只有几个像素
  var w = Math.max(1, b.maxX - b.minX), h = Math.max(1, b.maxY - b.minY);
  var sx = W / w, sy = H / h;
  var ox = -b.minX * sx, oy = -b.minY * sy;
  boardMiniView = { sx: sx, sy: sy, ox: ox, oy: oy };
  var html = boardAllNodes().map(function (n) {
    var p = boardPosOf(n.key);
    var color = n.header ? "#6a6a6a" : n.kind ? "#4f4f4f"
      : (n.state && n.state.keyframe ? "#9a9a9a" : "#383838");
    return '<i class="absolute block rounded-[2px]" style="left:' + (p.x * sx + ox).toFixed(1) + 'px;top:' + (p.y * sy + oy).toFixed(1)
      + 'px;width:' + Math.max(3, CARD_W * sx).toFixed(1) + 'px;height:' + Math.max(3, boardNodeH(n) * sy).toFixed(1)
      + 'px;background:' + color + ';opacity:.75"></i>';
  }).join("");
  mini.innerHTML = html + '<i id="boardMiniRect" class="pointer-events-none absolute border border-white/80 bg-white/10"></i>';
  boardMiniViewport();
}

// 只更新视口框，拖动时不重建整张小地图
function boardMiniViewport() {
  var mini = $("boardMini");
  if (!mini || boardView !== "board") return;
  var rect = $("boardMiniRect");
  if (!rect || !boardMiniView) return;
  var box = $("boardSurface").getBoundingClientRect();
  if (!box.width) return;
  var v = boardMiniView;
  rect.style.left = ((-boardPan.x / boardZoom) * v.sx + v.ox).toFixed(1) + "px";
  rect.style.top = ((-boardPan.y / boardZoom) * v.sy + v.oy).toFixed(1) + "px";
  rect.style.width = ((box.width / boardZoom) * v.sx).toFixed(1) + "px";
  rect.style.height = ((box.height / boardZoom) * v.sy).toFixed(1) + "px";
}

// 版本切换条：同一个节点上多次生成的结果可以来回切（LibTV 的「多版本并存」）
function boardVersionRowHtml(node) {
  var slot = node.idx === null ? node.scene : node.state;
  if (!slot) return "";
  var field = node.idx === null ? "clip" : "keyframe";
  var vers = slot[field + "_versions"] || [];
  if (vers.length < 2) return "";
  var vi = vers.indexOf(slot[field]);
  var btn = "h-5 w-5 shrink-0 rounded border border-white/10 text-slate-400 transition hover:text-emerald-200";
  return '<div class="mt-1.5 flex items-center gap-1 px-2.5">'
    + '<button data-action="board-ver" data-scene="' + esc(node.scene.id) + '" data-idx="' + (node.idx === null ? "" : node.idx)
    + '" data-field="' + field + '" data-step="-1" class="' + btn + '">‹</button>'
    + '<span class="flex-1 text-center text-[9px] text-emerald-300/80">版本 ' + (vi + 1) + ' / ' + vers.length + '</span>'
    + '<button data-action="board-ver" data-scene="' + esc(node.scene.id) + '" data-idx="' + (node.idx === null ? "" : node.idx)
    + '" data-field="' + field + '" data-step="1" class="' + btn + '">›</button></div>';
}

// 宫格衍生节点：一次生成 = 一个宫格，挂在父节点下面，虚线连回。
// 点其中一格就是「宫格切分 + 设为当前版本」——LibTV 里叫「选 N 个宫格 → 创建节点」，这里直接落成版本。
var BATCH_KIND_LABEL = { "": "生成", "segment": "重出", "edit": "换物体", "inpaint": "视频修补" };

function boardBatchNodeHtml(n) {
  var b = n.batch, p = boardPosOf(n.key);
  var cur = n.slot[n.field];
  var files = (b.files || []).slice(0, 4);
  var cols = files.length > 1 ? 2 : 1;
  var cells = files.map(function (f) {
    var on = f === cur;
    var isVid = /\.(mp4|webm|mov|mkv)$/i.test(f);
    return '<button data-action="board-setver" data-scene="' + esc(n.parent.scene.id)
      + '" data-idx="' + (n.parent.idx === null ? "" : n.parent.idx) + '" data-field="' + n.field
      + '" data-rel="' + esc(f) + '" title="点这一格：设为当前版本" class="relative overflow-hidden rounded border '
      + (on ? "border-white/70" : "border-white/12 hover:border-white/40") + ' bg-black/50" style="width:'
      + TILE + 'px;height:' + TILE + 'px">'
      + (isVid ? '<video class="h-full w-full object-cover" src="/output/' + encodeURI(f) + '" muted preload="metadata"></video>'
               : '<img class="h-full w-full object-cover" src="/input/' + encodeURI(f) + '" loading="lazy">')
      + (on ? '<span class="absolute inset-x-0 bottom-0 bg-white/85 text-center text-[9px] font-semibold text-black">当前</span>' : '')
      + '</button>';
  }).join("");
  // board-card 这个类不能少：画布上的拖动是挂在 .board-card 上的，少了它整块宫格就拖不动
  // （格子本身是 button，拖动要落在标题那一条上，所以标题给 cursor-move 提示）
  return '<div class="board-card absolute select-none" data-key="' + esc(n.key) + '" style="left:' + p.x + 'px;top:' + p.y
    + 'px;width:' + (cols * TILE + 12) + 'px">'
    + '<div class="rounded-lg border border-white/12 bg-[#242424] p-1">'
    + '<div class="mb-1 cursor-move px-0.5 text-[9px] text-slate-500">' + esc(BATCH_KIND_LABEL[b.kind || ""] || "生成")
    + ' · ' + files.length + ' 格</div>'
    + '<div class="grid gap-1" style="grid-template-columns:repeat(' + cols + ',minmax(0,1fr))">' + cells + '</div>'
    + '</div></div>';
}

function boardCardHtml(node) {
  var s = node.scene, x = node.state;
  var prompt = x ? x.prompt : s.prompt;
  var shot = x ? x.shot : s.shot;
  var camera = x ? x.camera : s.camera;
  var secs = x ? x.seconds : s.seconds;
  var kf = x ? x.keyframe : (s.ding_frame || s.first_frame);
  var cands = (x ? x.candidates : s.ding_candidates) || [];
  var busy = boardBusy[node.key];
  var clip = x ? x.clip : (s.output || null);
  var edit = (x ? x.edit : s.edit) || null;
  var nextKf = false;
  if (x && node.idx !== null && s.states[node.idx + 1]) nextKf = !!s.states[node.idx + 1].keyframe;
  var title = "镜" + (scenes.indexOf(s) + 1) + (node.idx === null ? "" : " · 变化帧 " + (node.idx + 1) + "/" + s.states.length);
  // 当前选中的镜头给一圈高亮：画布上卡片多的时候，光看监视器分不清哪张是正在预览的那一镜
  var isCur = scenes.indexOf(s) === curIdx;
  var cardBorder = isCur ? "border-cyan-400/55 ring-1 ring-cyan-400/20" : (kf ? "border-white/20" : "border-white/10");
  // 上下端口只在真的接得上时才画：首帧没有上一帧，末帧没有下一帧，单帧镜头上下都不接
  var stacked = node.idx !== null && s.states && s.states.length > 1;
  var hasPrev = stacked && node.idx > 0;
  var hasNext = stacked && node.idx < s.states.length - 1;
  // 不要写成 !!(x && boardEditKey === node.key)：没有变化帧的镜头 x 是 null，
  // 这一挡会让「编辑」点了没反应（boardEditKey 已经能和 node.key 对上了，不需要再要求有 state）
  var editing = boardEditKey === node.key;
  var head = '<div class="board-card absolute rounded-xl border ' + cardBorder
    + ' bg-[#2b2b2b] shadow-lg shadow-black/40" data-key="' + esc(node.key) + '" style="left:' + boardPosOf(node.key).x
    + 'px;top:' + boardPosOf(node.key).y + 'px;width:' + CARD_W + 'px;min-height:' + CARD_H + 'px">'
    + '<span class="board-port" data-port="in" title="引用入口：从资产卡右边的圆点拖过来，或先点资产圆点再点这里" style="left:-7px;top:' + (PORT_Y - 7) + 'px"></span>'
    + '<span class="board-port flow" title="故事主轴：连到下一个镜头（自动）" style="right:-7px;top:' + (PORT_Y - 7) + 'px"></span>'
    + (hasPrev ? '<span class="board-port flow" title="同一镜的变化帧链条（自动）" style="left:calc(50% - 7px);top:-7px"></span>' : '')
    + (hasNext ? '<span class="board-port flow" title="同一镜的变化帧链条（自动）" style="left:calc(50% - 7px);bottom:-7px"></span>' : '')
    + '<div class="flex cursor-move items-center gap-1.5 px-2.5 py-2" title="拖动移动 · 点击选中这一镜">'
    + '<iconify-icon class="shrink-0 ' + (isCur ? "text-cyan-300" : "text-slate-500") + '" icon="' + (clip ? "lucide:film" : "lucide:image") + '" width="12"></iconify-icon>'
    + '<span class="truncate text-[11px] ' + (isCur ? "font-semibold text-slate-100" : "text-slate-300") + '">' + esc(title) + '</span>'
    + '<span class="ml-auto shrink-0 text-[10px] text-slate-500">' + esc(shot || "—") + ' · ' + (secs || "—") + 's</span>'
    + (node.idx === null ? ''
        : '<button data-action="board-frame-del" data-scene="' + esc(s.id) + '" data-idx="' + node.idx
          + '" title="删除这个变化帧" class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-500 transition hover:bg-white/10 hover:text-red-300"><iconify-icon icon="lucide:x" width="11"></iconify-icon></button>')
    + '</div>'
    + '<div class="relative mx-2 h-[132px] overflow-hidden rounded-lg bg-black/40">'
    + (kf ? '<img data-file="' + esc(kf) + '" title="双击放大" class="h-full w-full object-cover" src="/input/' + encodeURI(kf) + '" loading="lazy">'
          : '<div class="flex h-full flex-col items-center justify-center gap-1 text-slate-600"><iconify-icon icon="lucide:image" width="22"></iconify-icon><span class="text-[10px]">未生成关键帧</span></div>')
    + (kf ? '<span class="absolute left-1.5 top-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[9px] text-slate-300">AI生成</span>' : '')
    + (busy ? '<div class="absolute inset-0 flex items-center justify-center bg-black/70 text-[11px] text-slate-200">生成中…</div>' : '')
    + '</div>';
  if (editing) return head + boardEditFormHtml(node) + '</div>';
  return head
    // 描述本身点一下就能改（和资产卡一样）：只靠右下角那个小「编辑」按钮，谁也找不到
    + '<div class="cursor-text px-2.5 pb-1 pt-2" data-action="board-edit" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" title="点这里改这一' + (node.idx === null ? "镜" : "帧") + '的描述">'
    + '<p class="line-clamp-3 h-[46px] overflow-hidden text-[11px] leading-4 transition ' + (prompt ? "text-slate-400 hover:text-slate-200" : "text-slate-600 hover:text-slate-400") + '">' + esc(prompt || "（点这里填描述）") + '</p>'
    + '<div class="mt-1.5 flex items-center gap-1.5 text-[10px] text-slate-500"><iconify-icon icon="lucide:video" width="11"></iconify-icon><span>' + esc(camera || "—") + '</span></div></div>'
    + '<div class="flex gap-1.5 px-2.5">'
    + '<button data-action="board-gen" data-key="' + esc(node.key) + '" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" class="flex-1 rounded-md border border-white/10 bg-white/[0.03] py-1 text-[10px] text-slate-300 transition hover:border-sky-400/40 hover:text-sky-200">生成关键帧</button>'
    + (node.idx === null
        ? '<button data-action="board-split" data-scene="' + esc(s.id) + '" class="rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] text-slate-300 transition hover:border-cyan-400/40 hover:text-cyan-200">拆变化帧</button>'
        : '')
    // 「编辑」对没拆过帧的镜头同样要有 —— 否则新增出来的镜头在画布上根本改不了描述
    + '<button data-action="board-edit" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" class="rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-[10px] text-slate-300 transition hover:border-violet-400/40 hover:text-violet-200">编辑</button>'
    + '</div>'
    // 白模参考只挂在整镜卡上：变化帧卡是「这一帧怎么画」，白模锁的是整镜的空间基准，
    // 挂在帧上会让人以为每帧可以各挂一套
    + (node.idx === null ? '<div class="mt-1.5 px-2.5">' + whiteboxRowHTML(s) + '</div>' : '')
    + (clip
        ? '<div class="mt-1.5 flex items-center gap-1.5 px-2.5"><button data-action="board-play" data-file="' + esc(clip) + '" class="flex flex-1 items-center justify-center gap-1 rounded-md border border-emerald-400/30 bg-emerald-400/10 py-1 text-[10px] text-emerald-200 transition hover:bg-emerald-400/20"><iconify-icon icon="lucide:play" width="11"></iconify-icon>播放</button>'
          + '<button data-action="board-edit-obj" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" class="flex flex-1 items-center justify-center gap-1 rounded-md border border-amber-400/30 bg-amber-400/10 py-1 text-[10px] text-amber-200 transition hover:bg-amber-400/20" title="改关键帧再重出：抽出首尾帧 → 按你的描述改 → 用改过的帧重出这一段"><iconify-icon icon="lucide:wand-2" width="11"></iconify-icon>换物体</button>'
          + '</div>'
          + '<div class="mt-1.5 flex items-center gap-1.5 px-2.5"><button data-action="board-inpaint" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" class="flex flex-1 items-center justify-center gap-1 rounded-md border border-rose-400/30 bg-rose-400/10 py-1 text-[10px] text-rose-200 transition hover:bg-rose-400/20" title="视频修补：SAM3 按文字圈出目标，VACE 只在那一块重画，其余画面一个像素都不动"><iconify-icon icon="lucide:eraser" width="11"></iconify-icon>视频修补</button>'
          + '<button data-action="board-seg" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" class="rounded-md border border-white/10 px-2 py-1 text-[10px] text-slate-400 transition hover:text-slate-200">重出</button></div>'
        : (nextKf
          ? '<div class="mt-1.5 px-2.5"><button data-action="board-seg" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" class="flex w-full items-center justify-center gap-1 rounded-md border border-white/10 bg-white/[0.03] py-1 text-[10px] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200"><iconify-icon icon="lucide:film" width="11"></iconify-icon>用这帧→下一帧出视频</button></div>'
          : ''))
    + (cands.length && !boardBatchesOf(node).length
        ? '<div class="mt-1.5 flex gap-1 overflow-x-auto px-2.5 pb-2">' + cands.map(function (f) {
            return '<img data-action="board-pick" data-scene="' + esc(s.id) + '" data-idx="' + (node.idx === null ? "" : node.idx) + '" data-file="' + esc(f) + '" title="点这张设为该变化帧" class="h-9 w-14 shrink-0 cursor-pointer rounded border ' + (kf === f ? "border-violet-400/70" : "border-white/10 hover:border-violet-400/40") + ' object-cover" src="/input/' + encodeURI(f) + '">';
          }).join("") + '</div>' : '')
    + boardVersionRowHtml(node)
    + boardEditBoxHtml(node, edit)
    + '</div>';
}

// 卡片内容指纹：只要指纹没变就复用已有 DOM，不重建 <img>/<video>
// ——整块 innerHTML 重绘会把在途的图片请求全部取消，一屏几十张 1MB 的图就变成「加载失败」
// 「换物体」的候选帧区：首帧必须选，片段的尾帧也要选（物体在动，只改首帧重出会弹回原样）
function boardEditBoxHtml(node, edit) {
  if (!edit || !edit.frames) return "";
  var s = node.scene, idxAttr = (node.idx === null ? "" : node.idx);
  var pick = edit.pick || {};
  function row(label, key, files) {
    if (!files || !files.length) return "";
    return '<div class="mt-2 px-2.5"><div class="mb-1 flex items-center justify-between text-[10px] text-slate-500">'
      + '<span>' + label + '</span><span>' + (pick[key] ? "已选" : "点一张选用") + '</span></div>'
      + '<div class="flex gap-1 overflow-x-auto">' + files.map(function (f) {
          return '<img data-action="board-edit-pick" data-scene="' + esc(s.id) + '" data-idx="' + idxAttr
            + '" data-slot="' + key + '" data-file="' + esc(f) + '" title="' + label + '：点这张选用" class="h-10 w-16 shrink-0 cursor-pointer rounded border '
            + (pick[key] === f ? "border-amber-400/80" : "border-white/10 hover:border-amber-400/50") + ' object-cover" src="/input/' + encodeURI(f) + '">';
        }).join("") + '</div></div>';
  }
  var need = ["first"].concat(edit.frames.last ? ["last"] : []);
  var ready = need.every(function (k) { return !!pick[k]; });
  return '<div class="mt-2 border-t border-amber-400/20 bg-amber-400/[0.04] pb-2.5 pt-1.5">'
    + '<div class="px-2.5 text-[10px] leading-4 text-amber-200/80">换物体：' + esc((edit.instruction || "").slice(0, 40)) + '</div>'
    + row("首帧（改过的）", "first", edit.frames.first)
    + row("尾帧（改过的）", "last", edit.frames.last)
    + '<div class="mt-2 px-2.5"><button data-action="board-apply-edit" data-scene="' + esc(s.id) + '" data-idx="' + idxAttr
    + '" class="w-full rounded-md border border-amber-400/40 bg-amber-400/15 py-1 text-[10px] font-semibold text-amber-100 transition hover:bg-amber-400/25'
    + (ready ? '' : ' opacity-40') + '">' + (ready ? '用这些帧重出这一段' : '先把上面要用的帧都选上') + '</button></div></div>';
}

function boardHeaderHtml(n) {
  var s = n.scene, p = boardPosOf(n.key);
  var i = scenes.indexOf(s);
  var n2 = i + 1;
  var nf = (s.states && s.states.length) ? s.states.length + " 帧" : "未拆帧";
  var isCur = scenes.indexOf(s) === curIdx;
  return '<div class="board-card absolute select-none" data-key="' + esc(n.key) + '" style="left:' + p.x + 'px;top:' + p.y
    + 'px;width:' + CARD_W + 'px;height:' + HEADER_H + 'px" title="拖动整列 · 点击选中这一镜">'
    + '<div class="flex h-full items-center gap-2 rounded-lg border px-2.5 ' +
      (isCur ? "border-cyan-400/45 bg-[#1b2830]" : "border-white/10 bg-[#2b2b2b]") + '">'
    + '<span class="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-bold ' +
      (isCur ? "bg-cyan-400/20 text-cyan-100" : "bg-white/10 text-slate-300") + '">' + n2 + '</span>'
    + '<span class="min-w-0 flex-1 truncate text-[11px] font-semibold ' + (isCur ? "text-slate-100" : "text-slate-300") + '">' + esc(s.shot || "—") + '</span>'
    + '<span class="shrink-0 text-[10px] text-slate-500">' + esc(nf) + '</span>'
    // 镜头级的三个操作：画布上原来一个都没有 —— 卡片列表里的 ↑/↓/🗑 属于 #scenes，
    // 画布用的是这个列头卡，所以「新增的镜头删不掉」。这里补齐，并带上 data-scene。
    + hdrBtn('ins-after', s.id, false, "lucide:plus", "在这一镜后面插入一镜")
    + hdrBtn('up', s.id, i === 0, "lucide:chevron-up", "上移这一镜")
    + hdrBtn('down', s.id, i === scenes.length - 1, "lucide:chevron-down", "下移这一镜")
    + hdrBtn('del', s.id, false, "lucide:trash-2", "删掉这一镜")
    + '</div></div>';
}

function hdrBtn(act, sid, disabled, icon, title) {
  return '<button data-action="' + act + '" data-scene="' + esc(sid) + '"' + (disabled ? " disabled" : "")
    + ' title="' + title + '" class="flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 transition'
    + ' hover:bg-white/10 hover:text-white disabled:opacity-25'
    + (act === "del" ? " hover:bg-red-400/15 hover:text-red-300" : "")
    + '"><iconify-icon icon="' + icon + '" width="12"></iconify-icon></button>';
}

function boardNodeSig(n) {
  if (n.batch) {
    return ["batch", n.key, (n.batch.files || []).join(","), n.batch.kind || "", n.slot[n.field] || ""].join("|");
  }
  if (n.header) return ["hdr", scenes.indexOf(n.scene), scenes.indexOf(n.scene) === curIdx, n.scene.shot, (n.scene.states || []).length].join("|");
  if (n.kind) {
    var o = n.obj || {};
    return ["asset", n.kind, o.file, o.name, o.description, (o.candidates || []).join(","),
            JSON.stringify(o.views || {}), assetBusy[o.id], assetViewBusy[o.id], assetViewLabel[o.id],
            assetOpen[o.id] ? "open" : "mini", boardEditKey === n.key].join("|");
  }
  var s = n.scene, x = n.state, nx = null;
  if (x && n.idx !== null && s.states[n.idx + 1]) nx = s.states[n.idx + 1].keyframe || "";
  // 注意三元的优先级：写成 (x ? x.candidates : s.ding_candidates || []) 时，
  // x 存在但 x.candidates 未定义就会 undefined.join() 抛错，整个画布渲染中断
  return ["scene", scenes.indexOf(s), scenes.indexOf(s) === curIdx, n.idx, x ? x.keyframe : (s.ding_frame || s.first_frame),
          (x ? (x.candidates || []) : (s.ding_candidates || [])).join(","),
          (x ? (x.keyframe_versions || []) : (s.clip_versions || [])).length,
          x ? x.prompt : s.prompt, x ? x.shot : s.shot, x ? x.camera : s.camera, x ? x.seconds : s.seconds,
          x ? x.clip : s.output, !!boardBusy[n.key], boardEditKey === n.key,
          JSON.stringify((x ? x.edit : s.edit) || null),
          // 挂了 / 摘了白模参考，卡片的指纹必须跟着变，否则 renderBoard 认为「没变化」
          // 直接复用旧 DOM，缩略图不会出现也不会消失
          (s.guides || []).join(","), JSON.stringify((s.whitebox_refs || []).map(function (r) { return r && r.file; })),
          n.idx === null ? "" : s.states.length + "/" + nx].join("|");
}

function renderBoard() {
  if (boardView !== "board") return;
  var box = $("boardNodes");
  var nodes = boardAllNodes();   // 含宫格衍生节点，别自己再拼一遍列表
  var seen = {};
  nodes.forEach(function (n) {
    seen[n.key] = 1;
    var p = boardPosOf(n.key);
    var el = boardDomMap[n.key];
    var sig = boardNodeSig(n);
    if (el && el.parentNode === box && el.getAttribute("data-sig") === sig) {
      el.style.left = p.x + "px";
      el.style.top = p.y + "px";
      return;
    }
    var tmp = document.createElement("div");
    tmp.innerHTML = n.header ? boardHeaderHtml(n) : n.kind ? boardAssetCardHtml(n)
      : n.batch ? boardBatchNodeHtml(n) : boardCardHtml(n);
    var fresh = tmp.firstElementChild;
    fresh.setAttribute("data-sig", sig);
    if (el && el.parentNode === box) box.replaceChild(fresh, el);
    else box.appendChild(fresh);
    boardDomMap[n.key] = fresh;
  });
  Object.keys(boardDomMap).forEach(function (k) {
    if (seen[k]) return;
    var e = boardDomMap[k];
    if (e && e.parentNode) e.parentNode.removeChild(e);
    delete boardDomMap[k];
  });
  boardSelApply();
  // 画布末尾的「+ 新增镜头」：直接在画布上加，不用回工具栏（工具栏那个只往列表末尾塞，
  // 加完还得自己找镜头在哪）。摆在下一列的列头行上，和列头并排。
  var addEl = box.querySelector(".board-add");
  if (!addEl) {
    addEl = document.createElement("div");
    addEl.className = "board-card board-add";
    addEl.setAttribute("data-key", "@add");
    addEl.title = "在这个位置新增一个镜头";
    addEl.innerHTML = '<iconify-icon icon="lucide:plus" width="15"></iconify-icon><span>新增镜头</span>';
    addEl.addEventListener("click", function (e) {
      e.stopPropagation();
      addScene();
      boardFocus(boardCurrentKey());     // 加完把视角带到新镜头上
    });
    box.appendChild(addEl);
  }
  addEl.style.width = CARD_W + "px";
  addEl.style.height = HEADER_H + "px";
  // 位置统一由 boardPlacePlus() 摆（它也会在拖动时被调用）

  // 插入号已经收进列头卡里了（跟着列头走），这里只剩末尾那个大的「+ 新增镜头」
  boardPlacePlus();

  boardRenderEdges();
  boardApplyTransform();
  renderMinimap();
  boardEdgesSoon();
}

// Tailwind 是运行时 JIT：刚插进 DOM 的节点要等它扫一遍才拿到样式，卡片高度到那时才定型。
// 端口长在卡片边缘，高度差几十像素线就落不到端口上，所以样式生效后再量一次重画连线。
var boardEdgesTimer = 0;
function boardEdgesSoon() {
  clearTimeout(boardEdgesTimer);
  boardEdgesTimer = setTimeout(boardRenderEdges, 80);
}

function boardBoxOf(n) {
  var p = boardPosOf(n.key);
  var el = boardDomMap[n.key];
  return { x: p.x, y: p.y, w: CARD_W, h: (el && el.offsetHeight) || boardNodeH(n) };
}

// 一个镜头 = 一个组：列头 + 它的全部变化帧（含宫格衍生节点）套一个圆角框，
// 一眼能看出"这一框里的帧都属于这一镜"。框画在连线层里 —— #boardEdges 在 #boardNodes 之前，
// 所以它在卡片下面；也因为是同一层，拖动卡片时每帧重画会自动跟着变。
function boardGroupBoxes() {
  var box = $("boardNodes");
  var out = [];
  var pad = 16;
  scenes.forEach(function (s) {
    var hEl = boardDomMap["@h" + s.id];
    if (!hEl || hEl.parentNode !== box) return;
    var hp = boardPosOf("@h" + s.id);
    // 框从列头"罩"下来：**顶边永远钉在列头上**，宽高再跟着这一镜的卡片自动伸缩。
    // 只取所有节点的最小 y 会出事 —— 把某张帧卡拖到列头上方，框顶就被拽上去了，不再是"从列头罩下来"。
    var x1 = hp.x, x2 = hp.x + hEl.offsetWidth, y2 = hp.y + hEl.offsetHeight;
    function eat(key) {
      var el = boardDomMap[key];
      if (!el || el.parentNode !== box) return;
      var p = boardPosOf(key);
      x1 = Math.min(x1, p.x);
      x2 = Math.max(x2, p.x + el.offsetWidth);
      y2 = Math.max(y2, p.y + el.offsetHeight);          // 只往下长，不往上
    }
    boardNodesOf(s).forEach(function (n) {
      eat(n.key);
      boardBatchesOf(n).forEach(function (b) { eat(b.key); });
    });
    out.push('<rect x="' + (x1 - pad) + '" y="' + (hp.y - pad) + '" width="' + (x2 - x1 + pad * 2)
      + '" height="' + (y2 - hp.y + pad * 2) + '" rx="18" fill="#38bdf8" fill-opacity="0.045"'
      + ' stroke="#38bdf8" stroke-opacity="0.22" stroke-width="1.5"/>');
    // 不另写标签：顶边就是列头卡，它自己已经写着「N 景别 N帧」，再写一遍是重复
  });
  return out.join("");
}

function boardRenderEdges() {
  var paths = [boardGroupBoxes()];
  // 列内：这一帧 → 下一帧，竖着往下走，标签写在两帧之间的缝里
  scenes.forEach(function (s) {
    var list = boardNodesOf(s);
    if (list.length < 2) return;
    for (var i = 0; i < list.length - 1; i++) {
      var ba = boardBoxOf(list[i]), bb = boardBoxOf(list[i + 1]);
      var x1 = ba.x + ba.w / 2, y1 = ba.y + ba.h;
      var x2 = bb.x + bb.w / 2, y2 = bb.y;
      var dy = Math.max(18, Math.abs(y2 - y1) * 0.4);
      paths.push('<path d="M' + x1 + ' ' + y1 + ' C' + x1 + ' ' + (y1 + dy) + ' ' + x2 + ' ' + (y2 - dy) + ' ' + x2 + ' ' + y2
        + '" fill="none" stroke="#4d4d4d" stroke-width="1.5"/>');
      paths.push('<text x="' + ((x1 + x2) / 2 + 10) + '" y="' + ((y1 + y2) / 2 + 4) + '" fill="#8a8a8a" font-size="10">'
        + esc((list[i].state && list[i].state.camera) || "") + " · " + ((list[i].state && list[i].state.seconds) || "") + 's</text>');
    }
  });
  // 镜头之间：上一镜的首帧 → 下一镜的首帧，横着连（故事主轴）
  for (var k = 0; k < scenes.length - 1; k++) {
    var la = boardNodesOf(scenes[k]), lb = boardNodesOf(scenes[k + 1]);
    var a = boardPosOf(la[0].key), b = boardPosOf(lb[0].key);
    var x1 = a.x + CARD_W, y1 = a.y + PORT_Y, x2 = b.x, y2 = b.y + PORT_Y;
    var dx = Math.max(30, Math.abs(x2 - x1) * 0.45);
    paths.push('<path d="M' + x1 + ' ' + y1 + ' C' + (x1 + dx) + ' ' + y1
      + ' ' + (x2 - dx) + ' ' + y2 + ' ' + x2 + ' ' + y2
      + '" fill="none" stroke="#555555" stroke-width="1.5"/>');
  }
  // 父节点 → 宫格衍生节点：绿色虚线，表示「这次生成是从它分叉出来的」（LibTV 的节点分叉）
  boardAllNodes().forEach(function (n) {
    if (!n.batch) return;
    var pp = boardPosOf(n.parent.key), bp = boardPosOf(n.key);
    var x1 = pp.x + 26, y1 = pp.y + CARD_H, x2 = bp.x + 26, y2 = bp.y;
    paths.push('<path d="M' + x1 + ' ' + y1 + ' C' + x1 + ' ' + (y1 + 14) + ' ' + x2 + ' ' + (y2 - 14) + ' ' + x2 + ' ' + y2
      + '" fill="none" stroke="#5a5a5a" stroke-width="1.5" stroke-dasharray="4 3" stroke-opacity="0.8"/>');
  });
  // 资产栏 → 第一个镜头：角色与场景设定会注入每个镜头的提示词，只画一条免得几十条线糊成一片
  // 素材 -> 引用了它的镜头。以前每个素材只画一条边、且只连到第一个镜头，画布上看不出
  // 「哪个角色被哪些镜头用了」；现在按 scene.refs 逐条画，并把引用顺序标在边上 —— 这就是
  // LibTV「连线顺序即引用顺序」落到画布上的样子。
  var usesByAsset = {};
  var subjectNo = {};        // "镜头id|资产id" -> 这条引用在该镜的 <Subject N> 编号
  scenes.forEach(function (s) {
    var n = 0;
    (s.refs || []).forEach(function (aid, order) {
      var a = assetById(aid);
      if (a && a.kind !== "scene") { n += 1; subjectNo[s.id + "|" + aid] = n; }
      var k = String(aid);
      (usesByAsset[k] = usesByAsset[k] || []).push({ scene: s, order: order });
    });
  });
  boardAssetNodes().forEach(function (an) {
    if (!an.asset) return;
    var uses = usesByAsset[String(an.asset.id)] || [];
    if (!uses.length) return;                      // 没被任何镜头引用的素材不画边
    // 没有底图的资产照样有引用：它的描述会注入提示词，只是没有参考图。
    // 以前这种边直接不画 —— 手动连上了却看不见线，像是没连上。改成虚线画出来。
    var dash = an.asset.file ? "" : ' stroke-dasharray="5 4"';
    var ap = boardPosOf(an.key);
    var ax = ap.x + CARD_W, ay = ap.y + PORT_Y;
    uses.sort(function (p, q) { return p.order - q.order; });
    uses.forEach(function (u, i) {
      var n = boardNodesOf(u.scene)[0];
      if (!n) return;
      var bp = boardPosOf(n.key);
      var ty = bp.y + PORT_Y + i * 12;   // 同一镜头的多条边按引用顺序自上而下排开
      var refD = 'M' + ax + ' ' + ay + ' C' + (ax + 40) + ' ' + ay
        + ' ' + (bp.x - 40) + ' ' + ty + ' ' + bp.x + ' ' + ty;
      // 加一条加粗透明的命中线：1.5px 的线本身太细，点不中
      paths.push('<g data-ref-asset="' + esc(String(an.asset.id)) + '" data-ref-scene="' + esc(u.scene.id) + '">'
        + '<path d="' + refD + '" fill="none" stroke="transparent" stroke-width="12" style="pointer-events:stroke;cursor:pointer"/>'
        + '<path d="' + refD + '" fill="none" stroke="#555555" stroke-width="1.5" stroke-opacity="'
        + (u.order === 0 ? "0.95" : "0.55") + '"' + dash + ' style="pointer-events:stroke;cursor:pointer"/>'
        + '</g>');
      // 标注要跟提示词里对得上：场景资产占的是 <Picture> 那个环境位，不占 <Subject N>
      // （见 build_graph_h3 的 ref_entries 分流），所以单独标「环境」。
      // 位置放在曲线中段：同一张资产连十几个镜头时，挤在资产口上会叠成一团。
      var label = an.asset.kind === "scene" ? "环境"
                                             : "Subject " + (subjectNo[u.scene.id + "|" + an.asset.id] || 1);
      paths.push('<text x="' + Math.round((ax + bp.x) / 2) + '" y="' + Math.round((ay + ty) / 2 - 4)
        + '" fill="#9a9a9a" font-size="10">' + esc(label) + '</text>');
    });
  });
  $("boardEdges").innerHTML = paths.join("");
  // 每次重画连线都顺手把「+」摆一遍：拖动列头时画布只重画连线、不重渲染节点，
  // 不在这里跟一下，「+」就会落在原地、松手后才跳过去（用户报的"飞了"）。
  boardPlacePlus();
  // 点一下「资产 -> 镜头」这条线 = 取消这条引用（其余三条边是数据推出来的，不给点）
  Array.prototype.slice.call($("boardEdges").querySelectorAll("g[data-ref-asset]")).forEach(function (g) {
    g.addEventListener("click", function (ev) {
      ev.stopPropagation();
      boardRefDisconnect(g.getAttribute("data-ref-asset"), g.getAttribute("data-ref-scene"));
    });
  });
}

function boardSavePositions() {
  clearTimeout(boardSavePositions._t);
  boardSavePositions._t = setTimeout(function () {
    api("/api/board", { positions: boardPos }).catch(function () {});
  }, 800);
}

function boardPortCenter(el) {
  var r = el.getBoundingClientRect();
  var box = $("boardSurface").getBoundingClientRect();
  return { x: (r.left + r.width / 2 - box.left - boardPan.x) / boardZoom,
           y: (r.top + r.height / 2 - box.top - boardPan.y) / boardZoom };
}

// ---- 画布上手动连线：资产 -> 镜头 ----
// 画布上四条边里三条是数据推出来的（列内帧链、故事主轴、宫格分叉），只有「这个资产被哪些镜头引用」
// 是用户真要排的东西 —— refs 的顺序就是提示词里 <Subject N> 的编号。以前只能在卡片列表用下拉框加，
// 画布上的端口纯装饰、线也点不动。这里让端口能拖、能点，线能点掉。
var boardWire = null;    // 正在拖的线
var boardArmed = null;   // 已「拿起」的资产 id

function sceneIdOfCard(card) {
  return (card.getAttribute("data-key") || "").split("#")[0];
}
function boardRefConnect(assetId, sceneId) {
  var sv = scenes.filter(function (x) { return x.id === sceneId; })[0];
  var a = assetById(assetId);
  if (!sv || !a) return false;
  if ((sv.refs || []).some(function (x) { return String(x) === String(assetId); })) {
    toast("这一镜已经引用了「" + (a.name || assetId) + "」", "err");
    return false;
  }
  sv.refs = (sv.refs || []).concat([assetId]);
  sv.refs_manual = true;      // 手动连的引用：自动连线让位，「自动连线」按钮能交回去
  syncRefEntries(sv);
  scheduleSaveState();
  renderScenes();
  boardRenderEdges();
  var n = refEntries(sv).filter(function (x) { return x.kind !== "scene"; }).length;
  toast("已引用：" + (a.name || assetId) + " → 镜头 " + (scenes.indexOf(sv) + 1)
        + (a.kind === "scene" ? "（环境位）" : "（Subject " + n + "）"), "ok");
  return true;
}
function boardRefDisconnect(assetId, sceneId) {
  var sv = scenes.filter(function (x) { return x.id === sceneId; })[0];
  if (!sv) return false;
  var before = (sv.refs || []).length;
  sv.refs = (sv.refs || []).filter(function (x) { return String(x) !== String(assetId); });
  if (sv.refs.length === before) return false;
  sv.refs_manual = true;
  syncRefEntries(sv);
  scheduleSaveState();
  renderScenes();
  boardRenderEdges();
  toast("已取消这条引用（这一镜改成手动排引用，点「自动连线」可交回自动）", "ok", 6000);
  return true;
}
function boardWireTemp(d) {
  var p = $("boardWireTemp");
  if (!d) { if (p) p.remove(); return; }
  if (!p) {
    p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("id", "boardWireTemp");
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "#22d3ee");
    p.setAttribute("stroke-width", "2");
    p.setAttribute("stroke-dasharray", "6 4");
    p.setAttribute("pointer-events", "none");
    $("boardEdges").appendChild(p);
  }
  p.setAttribute("d", d);
}
function boardHotInputs(on) {
  Array.prototype.slice.call(document.querySelectorAll('#boardNodes .board-port[data-port="in"]')).forEach(function (s) {
    s.classList.toggle("hot", !!on);
  });
}
function boardArm(assetId) {
  boardArmed = assetId;
  boardHotInputs(true);
  var a = assetById(assetId) || {};
  toast("已拿起「" + (a.name || assetId) + "」—— 点一下要引用它的镜头卡（Esc 取消）", "ok", 7000);
}
function boardDisarm() {
  boardArmed = null;
  boardHotInputs(false);
}
$("boardNodes").addEventListener("mousedown", function (e) {
  var port = e.target.closest(".board-port");
  if (!port || port.classList.contains("flow")) return;
  var card = port.closest(".board-card");
  if (!card) return;
  e.preventDefault();
  e.stopPropagation();
  if (port.getAttribute("data-port") === "in") {
    if (boardArmed) {
      if (boardRefConnect(boardArmed, sceneIdOfCard(card))) boardDisarm();
    } else {
      toast("先在资产卡右边的圆点上按一下（或点一下拿起来），再来点这里", "err");
    }
    return;
  }
  var c = boardPortCenter(port);
  boardWire = { asset: card.getAttribute("data-asset"), moved: false, sx: e.clientX, sy: e.clientY, ax: c.x, ay: c.y };
});
// 已经「拿起」资产时，点镜头卡任意位置就接上（用 click 而不是 mousedown：拖卡片移动不会被误当成连接）
$("boardNodes").addEventListener("click", function (e) {
  if (!boardArmed) return;
  var card = e.target.closest(".board-card");
  if (!card || card.getAttribute("data-asset")) return;
  if (boardRefConnect(boardArmed, sceneIdOfCard(card))) boardDisarm();
});
document.addEventListener("mousemove", function (e) {
  if (!boardWire) return;
  if (Math.abs(e.clientX - boardWire.sx) + Math.abs(e.clientY - boardWire.sy) > 6) boardWire.moved = true;
  var box = $("boardSurface").getBoundingClientRect();
  var w = { x: (e.clientX - box.left - boardPan.x) / boardZoom, y: (e.clientY - box.top - boardPan.y) / boardZoom };
  boardWireTemp("M" + boardWire.ax + " " + boardWire.ay + " C" + (boardWire.ax + 40) + " " + boardWire.ay
                + " " + (w.x - 40) + " " + w.y + " " + w.x + " " + w.y);
  var under = document.elementFromPoint(e.clientX, e.clientY);
  var card = under && under.closest ? under.closest(".board-card") : null;
  boardHotInputs(!!card && !card.getAttribute("data-asset"));
});
document.addEventListener("mouseup", function (e) {
  if (!boardWire) return;
  var w = boardWire;
  boardWire = null;
  boardWireTemp(null);
  boardHotInputs(false);
  if (!w.moved) { boardArm(w.asset); return; }        // 没拖动 = 当成「拿起来」
  var under = document.elementFromPoint(e.clientX, e.clientY);
  var card = under && under.closest ? under.closest(".board-card") : null;
  if (card && !card.getAttribute("data-asset") && boardRefConnect(w.asset, sceneIdOfCard(card))) return;
  toast("拖到要引用它的镜头卡上再松手（也可以点一下资产圆点拿起来，再点镜头卡）", "err", 7000);
});
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape" && boardArmed) boardDisarm();
});
document.addEventListener("keydown", function (e) {
  var tag = (document.activeElement || {}).tagName || "";
  var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (document.activeElement || {}).isContentEditable;
  if (e.code === "Space" && !typing) {
    boardSpace = true;
    $("boardSurface").style.cursor = "grabbing";
  }
  if (e.key === "Escape") { boardClearSel(); boardArmed && boardDisarm && boardDisarm(); }
  if (typing) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && boardView === "board") {
    e.preventDefault();
    if (e.shiftKey) boardRedo(); else boardUndo();
  }
});
document.addEventListener("keyup", function (e) {
  if (e.code === "Space") { boardSpace = false; $("boardSurface").style.cursor = ""; }
});

function boardBounds() {
  var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  boardAllNodes().forEach(function (n) {
    var p = boardPosOf(n.key);
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + CARD_W); maxY = Math.max(maxY, p.y + boardNodeH(n));
  });
  var ap = boardAddPos();                                    // 把末尾那个「+ 新增镜头」也算进来，适应全部别把它切掉
  maxX = Math.max(maxX, ap.x + CARD_W);
  return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
}

// 把某个节点摆到视口正中
function boardFocus(key, z) {
  var box = $("boardSurface").getBoundingClientRect();
  if (!box.width || !key) return;
  var p = boardPosOf(key);
  if (z) boardZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  boardPan = { x: box.width / 2 - (p.x + CARD_W / 2) * boardZoom,
               y: box.height / 2 - (p.y + CARD_H / 2) * boardZoom };
  boardApplyTransform();
}

function boardCurrentKey() {
  var s = scenes[curIdx];
  if (!s) return null;
  var list = boardNodesOf(s);
  return list.length ? list[0].key : null;
}

// 打开画布时的「标准格式」视角：资产栏贴最左，镜头列往右依次展开。
//
// 原来首屏是 100% 对准当前镜头，资产栏在 x=-320，直接落在屏幕外 —— 用户第一眼
// 只看到几张镜头卡，不知道它们引用了谁。这里改成从画布左上角展开：
// 横向取「资产栏 + 前 3 列」刚好放进一屏的缩放（0.7~1 之间，保证字看得清）。
function boardOpenView() {
  var box = $("boardSurface").getBoundingClientRect();
  if (!box.width) { boardFit(true); return; }
  var key = boardCurrentKey();
  if (!boardAssetNodes().length) {          // 没资产时「从左边展开」没有意义，按原来的对准当前镜头
    return key ? boardFocus(key, 1) : boardFit(true);
  }
  var b = boardBounds();
  var cols = Math.min(ASSET_COLS, Math.max(1, boardAssetNodes().length));
  var blockW = cols * CARD_W + (cols - 1) * ASSET_GAP_X;   // 资产网格块的总宽
  var spanX = blockW + 2 * COL_W;                          // 资产块 + 前 2 列镜头
  var z = Math.max(0.7, Math.min(1, (box.width - 80) / spanX));
  boardZoom = z;
  // 从画布左上角开始：列头、资产卡、前几列镜头一起露出来，和打开一张图一样，
  // 不跟着当前镜头跳动（当前镜头在哪儿用「定位当前镜头」或小地图去）。
  // 顶部那排悬浮工具条（右侧，约 41px 高）会盖住第一行列头，给他让开 64px。
  boardPan = { x: 28 - b.minX * z, y: 92 - b.minY * z };
  boardApplyTransform();
}

// 适应全部：缩到能装下为止，但不会缩到看不清（再小就只剩色块了）
//
// quiet=true 时**不弹那条提示**。为什么要有这个开关：
// 这条提示原本在页面一打开、自动摆正画布时就弹，而且挂 9 秒。它是个 fixed 浮层，
// 在 DOM 里排在各个弹窗后面、同样 z-50，所以画在弹窗上面 —— 用户一进来点「脚本输入」，
// 它就横在「Agent 流水线」那块上，看着像两个面板叠在一起。
// 提示本身有用（确实可能缩到看不清），但只该在用户**明确点了「适应窗口」**时出现。
// 自动摆正、拆帧、整理画布这些是程序自己触发的，弹它就是噪音。
function boardFit(quiet) {
  var nodes = boardAllNodes();
  if (!nodes.length) { boardPan = { x: 40, y: 40 }; boardZoom = 1; boardApplyTransform(); return; }
  var b = boardBounds();
  var box = $("boardSurface").getBoundingClientRect();
  var z = Math.min((box.width - 60) / Math.max(1, b.maxX - b.minX),
                   (box.height - 60) / Math.max(1, b.maxY - b.minY), 1.2);
  // 程序自己摆正时（quiet）如果只能缩到看不清，就别给一屏色块，直接把视角落到当前镜头。
  // 用户主动点「适应全部」还是照旧缩到底 —— 那是他自己要看全局。
  if (quiet && z < READABLE_ZOOM && boardCurrentKey()) { boardFocus(boardCurrentKey(), 1); return; }
  boardZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  boardPan = { x: 30 - b.minX * boardZoom, y: 30 - b.minY * boardZoom };
  boardApplyTransform();
  if (!quiet && z < READABLE_ZOOM) {
    toast("内容比可视区大得多，已缩到 " + Math.round(boardZoom * 100) + "%（再小就看不清了）；用右下角小地图或「定位当前镜头」跳转", "ok", 9000);
  }
}

function showBoardView(which) {
  boardView = which;
  // listView 里那层滚动容器靠的是 flex-1 + min-h-0。只切换 hidden 的话它是块级盒子，
  // 里层撑到内容那么高、外层 overflow-hidden 一剪，卡片多了就滚不动也翻不了页。
  $("listView").classList.toggle("hidden", which !== "list");
  $("listView").classList.toggle("flex", which === "list");
  $("boardView").classList.toggle("hidden", which !== "board");
  $("viewList").className = "rounded-md px-3 py-1.5 text-xs font-semibold transition " + (which === "list" ? "bg-white/[0.10] text-slate-100" : "text-slate-400 hover:text-slate-200");
  $("viewBoard").className = "rounded-md px-3 py-1.5 text-xs font-semibold transition " + (which === "board" ? "bg-white/[0.10] text-slate-100" : "text-slate-400 hover:text-slate-200");
  var mini = $("boardMini");
  if (mini) mini.classList.toggle("hidden", which !== "board");
  if (which !== "board") return;
  renderBoard();
  // 首次进来：按标准画布格式从左端展开（资产栏在最左，镜头列往右），
  // 而不是一上来就对准某个镜头、把资产栏甩到屏幕外；之后保留用户自己拖/缩的视角。
  if (!boardInit) { boardInit = true; boardOpenView(); }
  else boardApplyTransform();
  renderMinimap();
}

async function boardSplit(sceneId) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s) return;
  if (!s.prompt) { toast("这个镜头还没有画面描述，先在分镜卡片里写一句", "err"); return; }
  toast("正在把这个镜头拆成变化帧…", "ok", 4000);
  try {
    // 画布上这个按钮就是「分镜提示词生帧」agent，模型跟着全局设置里那一行走
    var r = await api("/api/split_states", { scene_id: sceneId, seconds: s.seconds, agent_models: agentModelsPayload() });
    if (!r.ok) { toast(r.error || "拆变化帧失败", "err", 9000); return; }
    var fresh = scenes.find(function (x) { return x.id === sceneId; });
    if (fresh) { fresh.states = r.states; delete boardPos[boardKey(sceneId, null)]; }
    renderBoard(); boardFit(true);   // 下面已经弹了「已拆成 N 个变化帧」，别再叠一条
    toast("已拆成 " + r.states.length + " 个变化帧（" + (r.engine || "") + "）", "ok", 6000);
  } catch (e) { toast("拆变化帧请求失败：" + e.message, "err"); }
}

async function boardGenKeyframe(sceneId, idx) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s) return [];
  var key = boardKey(sceneId, idx === "" || idx === null ? null : parseInt(idx, 10));
  if (boardBusy[key]) { toast("这一帧正在生成中", "err"); return []; }
  boardBusy[key] = true;
  renderBoard();
  toast("关键帧生成中（Qwen-Image 2.1 出 4 张 = 一个 2×2 宫格，约 3~5 分钟）…", "ok", 7000);
  var payload = { batch: 4, steps: 20, scene: { id: s.id, prompt: s.prompt, seconds: s.seconds, subtitle: s.subtitle, shot: s.shot, camera: s.camera, subject: s.subject, environment: s.environment, lighting: s.lighting, aspect: s.aspect, resolution: s.resolution, mode: s.mode, steps: s.steps, seed: s.seed, negative_prompt: s.negative_prompt || "", refs: s.refs || [], ref_images: s.ref_images || [], global_negative_prompt: globalNeg, states: s.states || [] } };
  if (idx !== "" && idx !== null) payload.state_index = parseInt(idx, 10);
  try {
    var r = await api("/api/keyframe", payload);
    if (!r.ok) { toast("关键帧失败：" + (r.error || ""), "err", 9000); }
    else {
      var fresh = scenes.find(function (x) { return x.id === sceneId; });
      if (fresh) {
        if (idx === "" || idx === null) fresh.ding_candidates = r.files;
        else if (fresh.states && fresh.states[parseInt(idx, 10)]) {
          fresh.states[parseInt(idx, 10)].candidates = r.files;
          // 第一个变化帧的图同时进分镜卡片的定帧候选，卡片那边不用再出一遍
          if (parseInt(idx, 10) === 0) fresh.ding_candidates = r.files;
        }
        renderScenes();
        if (scenes[curIdx] && scenes[curIdx].id === sceneId) renderMonitor();
      }
      toast("已出 " + r.files.length + " 张，点缩略图选用", "ok", 6000);
      scheduleSaveState();
      boardBusy[key] = false;
      renderBoard();
      return r.files;          // 批量流程（生成全部）要拿它自动选第一张
    }
  } catch (e) { toast("关键帧请求失败：" + e.message, "err"); }
  boardBusy[key] = false;
  renderBoard();
  return [];
}

async function boardSaveAsset(assetId) {
  var card = document.querySelector('.board-card[data-asset="' + assetId + '"]');
  if (!card) return;
  var val = function (f) { var el = card.querySelector('[data-field="' + f + '"]'); return el ? el.value : ""; };
  var o = assetById(assetId);
  if (!o) return;
  try {
    var r = await api("/api/asset_info", { asset_id: assetId, name: val("name").trim(),
                                           description: val("description").trim() });
    if (!r.ok) { toast("保存失败：" + (r.error || ""), "err", 9000); return; }
    o.name = r.asset.name;
    o.description = r.asset.description;
    applyLinkedScenes(r.scenes);     // 名字或描述改了，连线跟着重算
    refreshAssetSlots();
    boardEditKey = null;
    renderBoard();
    toast((ASSET_META[o.kind] || {}).label + "已保存，用到它的镜头自动连上了", "ok", 6000);
  } catch (e) { toast("保存失败：" + e.message, "err"); }
}

// 取到「这一镜的成片」或「这一段的片段」所在的那个对象
function boardClipSlot(sceneId, idx) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s) return null;
  var i = (idx === "" || idx === null) ? null : parseInt(idx, 10);
  var slot = i === null ? s : (s.states || [])[i];
  if (!slot) return null;
  return { scene: s, index: i, slot: slot, video: i === null ? s.output : slot.clip };
}

async function boardEditObject(sceneId, idx) {
  var t = boardClipSlot(sceneId, idx);
  if (!t) return;
  if (!t.video) { toast("这一镜还没有成片，先出视频再来改", "err"); return; }
  var old = (t.slot.edit && t.slot.edit.instruction) || "";
  var ins = prompt("要把画面里的什么换成什么？\n例如：把红色杯子换成蓝色玻璃瓶", old);
  if (!ins || !ins.trim()) return;
  var key = boardKey(sceneId, t.index) + "@edit";
  if (boardBusy[key]) { toast("编辑帧正在生成中", "err"); return; }
  boardBusy[key] = true;
  renderBoard();
  toast("正在抽帧并按描述改写（Qwen-Image 2.1，片段要改首尾两帧，约 2~4 分钟）…", "ok", 9000);
  try {
    var r = await api("/api/edit_frames", { scene_id: sceneId, index: t.index === null ? "" : t.index,
                                            instruction: ins.trim(), steps: 20 });
    if (!r.ok) { toast("换物体失败：" + (r.error || ""), "err", 12000); }
    else {
      t.slot.edit = { instruction: ins.trim(), prompt_en: r.prompt_en, video: r.video, frames: r.frames, pick: {} };
      toast("已出改好的帧：选首帧" + (r.frames.last ? "（片段还要选尾帧）" : "") + "，再点「用这些帧重出」", "ok", 10000);
    }
  } catch (e) { toast("换物体请求失败：" + e.message, "err"); }
  boardBusy[key] = false;
  renderBoard();
}

function boardPickEditFrame(sceneId, idx, slotName, file) {
  var t = boardClipSlot(sceneId, idx);
  if (!t || !t.slot.edit) return;
  t.slot.edit.pick = t.slot.edit.pick || {};
  t.slot.edit.pick[slotName] = file;
  renderBoard();
}

async function boardApplyEdit(sceneId, idx) {
  var t = boardClipSlot(sceneId, idx);
  if (!t || !t.slot.edit) { toast("先点「换物体」", "err"); return; }
  var pick = t.slot.edit.pick || {};
  if (!pick.first) { toast("先选一张改好的首帧", "err"); return; }
  if (t.slot.edit.frames && t.slot.edit.frames.last && !pick.last) {
    toast("片段要把尾帧也选上——物体在动，只改首帧重出会弹回原样", "err", 10000);
    return;
  }
  var key = boardKey(sceneId, t.index) + "@apply";
  if (boardBusy[key]) { toast("正在重出", "err"); return; }
  boardBusy[key] = true;
  renderBoard();
  toast("正在用改好的帧重出（约 3~5 分钟）…", "ok", 9000);
  try {
    var r = await api("/api/apply_edit", { scene_id: sceneId, index: t.index === null ? "" : t.index,
                                           first: pick.first, last: pick.last || "" });
    if (!r.ok) { toast("重出失败：" + (r.error || ""), "err", 12000); }
    else {
      if (t.index === null) { t.scene.output_prev = t.scene.output; t.scene.output = r.video; t.scene.edit = null; }
      else { t.slot.clip_prev = t.slot.clip; t.slot.clip = r.video; t.slot.edit = null; }
      toast("换好了。原片留在 clip_prev / output_prev，想回退可以说一声", "ok", 10000);
      scheduleSaveState();
    }
  } catch (e) { toast("重出请求失败：" + e.message, "err"); }
  boardBusy[key] = false;
  renderBoard();
}

// 视频修补：真·掩膜重绘。SAM3 按文字圈出目标 → VACE 只在掩膜里重画，掩膜外原样保留。
async function boardVideoInpaint(sceneId, idx) {
  var t = boardClipSlot(sceneId, idx);
  if (!t) return;
  if (!t.video) { toast("这一镜还没有成片，先出视频再来修补", "err"); return; }
  var oldT = (t.slot.inpaint && t.slot.inpaint.target) || "";
  var target = prompt("要修掉或换掉画面里的什么？\n用画面里看得见的东西描述，例如：画面右边穿蓝衣服的人 / 桌上那个红色杯子", oldT);
  if (!target || !target.trim()) return;
  var repl = prompt("那块地方要变成什么？\n留空 = 按背景自然补全（等于抹掉）", (t.slot.inpaint && t.slot.inpaint.prompt) || "");
  if (repl === null) return;
  var key = boardKey(sceneId, t.index) + "@inpaint";
  if (boardBusy[key]) { toast("修补正在跑", "err"); return; }
  boardBusy[key] = true;
  renderBoard();
  toast("正在修补（VACE 14B，5 秒片段约 5~15 分钟）…", "ok", 10000);
  try {
    var r = await api("/api/video_inpaint", { scene_id: sceneId, index: t.index === null ? "" : t.index,
                                              target: target.trim(), prompt: (repl || "").trim(), steps: 20 });
    if (!r.ok) { toast("修补失败：" + (r.error || ""), "err", 14000); }
    else {
      if (t.index === null) { t.scene.output_prev = t.scene.output; t.scene.output = r.video; }
      else { t.slot.clip_prev = t.slot.clip; t.slot.clip = r.video; }
      t.slot.inpaint = { target: target.trim(), prompt: (repl || "").trim(), frames: r.frames, seed: r.seed };
      toast("修补完成（" + r.frames + " 帧）。原片留在 clip_prev / output_prev", "ok", 10000);
      scheduleSaveState();
    }
  } catch (e) { toast("修补请求失败：" + e.message, "err"); }
  boardBusy[key] = false;
  renderBoard();
}

// 切版本：把某个衍生节点里的某一格设为「当前」。原片不丢，随时切回来。
async function boardSetVersion(sceneId, idx, field, rel) {
  await applyVersion(sceneId, idx, field, rel);
}

async function boardStepVersion(sceneId, idx, field, step) {
  var t = boardClipSlot(sceneId, idx);
  if (!t) return;
  var slot = t.index === null ? t.scene : t.slot;
  var vers = slot[field + "_versions"] || [];
  if (vers.length < 2) return;
  var i = vers.indexOf(slot[field]);
  await applyVersion(sceneId, idx, field, vers[((i < 0 ? 0 : i) + step + vers.length) % vers.length]);
}

async function applyVersion(sceneId, idx, field, rel) {
  if (!rel) return;
  try {
    var r = await api("/api/set_version", { scene_id: sceneId, index: idx === "" || idx === null ? "" : parseInt(idx, 10),
                                            field: field, rel: rel });
    if (!r.ok) { toast("切换版本失败：" + (r.error || ""), "err", 9000); return; }
    var t = boardClipSlot(sceneId, idx);
    if (t) {
      var slot = t.index === null ? t.scene : t.slot;
      if (field === "clip") slot.clip_prev = slot.clip;
      slot[field] = rel;
      if (t.index === null && field === "clip") { t.scene.output_prev = t.scene.output; t.scene.output = rel; }
      else if (t.index === null) { t.scene.ding_frame = rel; t.scene.first_frame = rel; }
    }
    renderBoard();
    toast("已切到该版本", "ok");
  } catch (e) { toast("切换版本失败：" + e.message, "err"); }
}

async function boardSaveEdit(sceneId, idx) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s) return;
  var i = parseInt(idx, 10);
  // 没有变化帧的镜头（刚新增的就是这种）：就地改镜头本身，走镜头级保存。
  // 以前这里第一句就是 if (!s.states) return —— 表单存了也白存、界面毫无反应。
  if (isNaN(i)) {
    var card0 = document.querySelector('.board-card[data-key="' + boardKey(sceneId, null) + '"]');
    if (!card0) return;
    var v0 = function (f) { var el = card0.querySelector('[data-field="' + f + '"]'); return el ? el.value : ""; };
    var sec0 = parseInt(v0("seconds"), 10);
    s.prompt = v0("prompt").trim();
    s.shot = v0("shot");
    s.camera = v0("camera");
    if (sec0 >= 3 && sec0 <= 15) s.seconds = sec0;
    s.subtitle = v0("subtitle").trim();
    boardEditKey = null;
    scheduleSaveState();          // 镜头级：POST /api/save_scenes
    renderScenes();
    toast("镜头已保存", "ok");
    return;
  }
  if (!s.states || !s.states[i]) return;
  var card = document.querySelector('.board-card[data-key="' + boardKey(sceneId, i) + '"]');
  if (!card) return;
  var val = function (f) { var el = card.querySelector('[data-field="' + f + '"]'); return el ? el.value : ""; };
  var next = s.states.slice();
  var sec = parseInt(val("seconds"), 10);
  next[i] = Object.assign({}, next[i], {
    prompt: val("prompt").trim(),
    shot: val("shot"),
    camera: val("camera"),
    seconds: (sec >= 3 && sec <= 15) ? sec : next[i].seconds,
    subtitle: val("subtitle").trim()
  });
  try {
    var r = await api("/api/save_states", { scene_id: sceneId, states: next });
    if (!r.ok) { toast("保存失败：" + (r.error || ""), "err", 9000); return; }
    s.states = r.states;
    boardEditKey = null;
    renderBoard();
    toast("变化帧已保存", "ok");
  } catch (e) { toast("保存失败：" + e.message, "err"); }
}

// 返回 {ok, error}：批量流程要知道这一段为什么没成，而不是回头猜。
async function boardGenSegment(sceneId, idx) {
  var s = scenes.find(function (x) { return x.id === sceneId; });
  if (!s || !s.states) return { ok: false, error: "镜头不存在" };
  var i = parseInt(idx, 10);
  var a = s.states[i], b = s.states[i + 1];
  if (!a || !b) { toast("这一段不存在", "err"); return { ok: false, error: "这一段不存在" }; }
  if (!a.keyframe || !b.keyframe) { toast("首尾两个变化帧都要先选定关键帧", "err"); return { ok: false, error: "首尾两个变化帧都要先选定关键帧" }; }
  var key = boardKey(sceneId, i) + "@seg";
  if (boardBusy[key]) { toast("这一段正在生成中", "err"); return { ok: false, error: "这一段正在生成中" }; }
  boardBusy[key] = true;
  renderBoard();
  toast("这一段生成中（" + (a.camera || "") + " · " + (a.seconds || 0) + " 秒，约 1~3 分钟）…", "ok", 8000);
  try {
    var r = await api("/api/segment", { scene_id: sceneId, index: i });
    if (!r.ok) { toast("这一段生成失败：" + (r.error || ""), "err", 9000); return { ok: false, error: r.error || "后端没给原因" }; }
    var fresh = scenes.find(function (x) { return x.id === sceneId; });
    if (fresh && fresh.states[i]) fresh.states[i].clip = r.clip;
    renderScenes();
    toast("这一段已生成", "ok", 6000);
    scheduleSaveState();
    return { ok: true, error: "" };
  } catch (e) {
    toast("这一段请求失败：" + e.message, "err");
    return { ok: false, error: e.message };
  } finally {
    boardBusy[key] = false;
    renderBoard();
    renderScenes();
  }
}

async function boardPickKeyframe(sceneId, idx, file) {
  try {
    var r;
    if (idx === "" || idx === null) {
      r = await api("/api/pick_ding", { scene_id: sceneId, file: file });
      if (r.ok) { var s = scenes.find(function (x) { return x.id === sceneId; }); if (s) { s.first_frame = r.first_frame; s.ding_frame = r.first_frame; } }
    } else {
      r = await api("/api/pick_state_keyframe", { scene_id: sceneId, state_index: parseInt(idx, 10), file: file });
      if (r.ok) {
        var s2 = scenes.find(function (x) { return x.id === sceneId; });
        if (s2 && s2.states) s2.states[parseInt(idx, 10)].keyframe = r.keyframe;
        // 第一帧选中的图就是这一镜的定帧/首帧：卡片与监视器立刻跟着换
        if (s2 && r.first_frame) { s2.first_frame = r.first_frame; s2.ding_frame = r.first_frame; }
        renderScenes();
        if (scenes[curIdx] && scenes[curIdx].id === sceneId) renderMonitor();
        scheduleSaveState();
      }
    }
    if (!r.ok) { toast("选用失败：" + (r.error || ""), "err"); return; }
    renderBoard();
    toast("已设为该变化帧的关键帧", "ok");
  } catch (e) { toast("选用失败：" + e.message, "err"); }
}

$("viewList").addEventListener("click", function () { showBoardView("list"); });
$("viewBoard").addEventListener("click", function () { showBoardView("board"); });
$("boardZoomIn").addEventListener("click", function () { boardZoom = Math.min(2.5, boardZoom * 1.2); boardApplyTransform(); });
$("boardZoomOut").addEventListener("click", function () { boardZoom = Math.max(0.2, boardZoom / 1.2); boardApplyTransform(); });
// 必须包一层：直接把 boardFit 当回调传，浏览器会把点击事件对象塞进第一个参数，
// 而第一个参数现在是 quiet —— 事件对象是真值，用户点这个按钮就永远看不到提示了。
$("boardFit").addEventListener("click", function () { boardFit(); });
$("board100").addEventListener("click", function () { boardFocus(boardCurrentKey(), 1); });
$("boardLocate").addEventListener("click", function () {
  var k = boardCurrentKey();
  if (!k) { boardFit(); return; }
  boardFocus(k, boardZoom < READABLE_ZOOM ? 1 : boardZoom);
});
// 视图菜单：点具体动作后收起；点菜单外面也收起，别一直浮在画布上
(function () {
  var menu = $("boardViewMenu");
  if (!menu) return;
  menu.addEventListener("click", function (e) {
    if (e.target.closest("button[data-menu-close]")) menu.removeAttribute("open");
  });
  document.addEventListener("click", function (e) {
    if (menu.open && !menu.contains(e.target)) menu.removeAttribute("open");
  });
})();
$("boardMini").addEventListener("click", function (e) {
  if (!boardMiniView) return;
  var r = $("boardMini").getBoundingClientRect();
  var wx = (e.clientX - r.left - boardMiniView.ox) / boardMiniView.sx;
  var wy = (e.clientY - r.top - boardMiniView.oy) / boardMiniView.sy;
  var box = $("boardSurface").getBoundingClientRect();
  boardPan = { x: box.width / 2 - wx * boardZoom, y: box.height / 2 - wy * boardZoom };
  boardApplyTransform();
});
$("boardSurface").addEventListener("dblclick", function (e) {
  if (e.target.closest(".board-card")) return;
  var k = boardCurrentKey();
  if (k) boardFocus(k, boardZoom < READABLE_ZOOM ? 1 : boardZoom);
});
var boardFilmTimer = null;
async function boardFilmPoll() {
  try {
    var resp = await api("/api/board_film_status");
    var r = (resp && resp.status) || {};
    var info = $("boardFilmInfo");
    if (r.running) {
      info.classList.remove("hidden");
      info.textContent = (r.current || r.stage || "进行中") + " · 已完成 " + (r.done || 0);
      return true;
    }
    info.classList.add("hidden");
    if (r.stage === "done") {
      toast("整板成片完成", "ok", 8000);
      var f = scenes.length ? scenes[0] : null;
      if (r.result) { $("monitorVideo").src = "/output/" + encodeURI(r.result); $("monitorVideo").classList.remove("hidden"); $("monitorEmpty").classList.add("hidden"); }
    } else if (r.stage === "error") {
      toast("补齐并出片失败：" + (r.error || ""), "err", 12000);
    }
    return false;
  } catch (e) { return false; }
}
$("boardFilm").addEventListener("click", async function () {
  var pending = 0;
  var kfGaps = [];
  scenes.forEach(function (s, si) {
    var st = s.states || [];
    // 整镜镜头（没拆变化帧）缺成片时后端也会现场生成，这里必须一起算，
    // 否则提示"缺 0 段"、真点下去却开始跑几十个镜头。
    if (!st.length) { if (!s.output) pending++; return; }
    for (var i = 0; i < st.length - 1; i++) {
      if (st[i].clip) continue;
      pending++;
      // 这一段要现场生成：首尾两帧都必须有关键帧。后端是跑到这一段才抛出
      // 「镜 X 第 Y 段还缺关键帧」，整批当场停下 —— 提前说，别让人等到那一步。
      var miss = [];
      if (!st[i].keyframe) miss.push("首帧");
      if (!st[i + 1].keyframe) miss.push("尾帧");
      if (miss.length) kfGaps.push("镜" + (si + 1) + " 第" + (i + 1) + "段缺" + miss.join("和"));
    }
  });
  if (kfGaps.length) {
    var gapMsg = "这些段落还缺关键帧，后端一跑到就会整批停下：\n"
      + kfGaps.slice(0, 6).join("\n")
      + (kfGaps.length > 6 ? "\n…还有 " + (kfGaps.length - 6) + " 段" : "")
      + "\n\n先去点「生成关键帧（全部）」，补齐再回来出片。";
    toast(gapMsg.replace(/\n+/g, " · "), "err", 16000);
    if (!confirm(gapMsg + "\n\n仍然要现在开始吗？")) return;
  } else if (!confirm("补齐并出片：缺 " + pending + " 段会现场生成（每段约 3~5 分钟），然后自动合成成片。继续？")) {
    return;
  }
  var r = await api("/api/board_film", { need_audio: needAudio });
  if (!r.ok) { toast("启动失败：" + (r.error || ""), "err", 9000); return; }
  toast("补齐并出片已启动", "ok", 5000);
  if (boardFilmTimer) clearInterval(boardFilmTimer);
  boardFilmTimer = setInterval(async function () { if (!(await boardFilmPoll())) clearInterval(boardFilmTimer); }, 4000);
});
$("btnAddAsset").addEventListener("click", function () {
  var sel = $("addAssetKind");
  addAsset(sel && sel.value ? sel.value : "character");
});
$("btnRelinkAssets").addEventListener("click", function () { linkAssets(""); });
// 全部出图：串一遍「资产出图」，给画布上还没底图的资产各出一张设定图（进度走自动面板）
$("btnAssetImgAll").addEventListener("click", function () { runAgent("assetimg"); });
$("btnAssetViewsAll").addEventListener("click", genAllAssetViews);
$("btnIngestAll").addEventListener("click", function () { ingestAssets(null); });
// 一键拆变化帧：给所有还没拆过、而且写了画面描述的镜头依次拆。（画布和分镜卡片共用这一份）
async function splitAllShots() {
  var todo = scenes.filter(function (s) { return (s.prompt || "").trim() && !(s.states && s.states.length); });
  if (!todo.length) { toast("没有需要拆的镜头（都拆过了）", "ok"); return; }
  if (!confirm("给 " + todo.length + " 个还没拆的镜头依次拆变化帧？")) return;
  for (var i = 0; i < todo.length; i++) await boardSplit(todo[i].id);
}
$("boardSplitAll").addEventListener("click", splitAllShots);
$("btnSplitAll").addEventListener("click", splitAllShots);
$("btnGenKfAll").addEventListener("click", genAllKeyframes);
$("btnGenKfAllBoard").addEventListener("click", genAllKeyframes);
var boardDrag = null, cardDrag = null;
var boardSel = {};            // 画布上选中的节点 key（框选/Shift 点选）
var boardBoxSel = null;       // 正在拉的框选矩形
var boardSpace = false;       // 空格按住 = 临时平移（和 Figma / tldraw 一样）
var boardHistory = [], boardFuture = [];   // 位置撤销栈

function boardClearSel() {
  if (!Object.keys(boardSel).length) return;
  boardSel = {};
  boardSelApply();
}
function boardSelApply() {
  // 只选一张时不画框：单击还是原来的手感（点镜头切镜头），
  // 只有真多选（框选/Shift 点选 ≥2 张）或者正在拉框时才描边。
  var many = Object.keys(boardSel).length > 1;
  Object.keys(boardDomMap).forEach(function (k) {
    var el = boardDomMap[k];
    if (!el) return;
    if (many && boardSel[k]) {
      el.style.outline = "2px solid rgba(34,211,238,.8)";
      el.style.outlineOffset = "2px";
    } else {
      el.style.outline = "";
      el.style.outlineOffset = "";
    }
  });
}
function boardPushHistory(before) {
  if (before == null) before = JSON.stringify(boardPos);
  boardHistory.push(before);
  if (boardHistory.length > 40) boardHistory.shift();
  boardFuture.length = 0;
}
function boardUndo() {
  if (!boardHistory.length) { toast("没有可撤销的画布操作", "ok", 2000); return; }
  boardFuture.push(JSON.stringify(boardPos));
  boardPos = JSON.parse(boardHistory.pop() || "{}");
  renderBoard(); boardSavePositions();
  toast("已撤销", "ok", 1500);
}
function boardRedo() {
  if (!boardFuture.length) { toast("没有可重做的画布操作", "ok", 2000); return; }
  boardHistory.push(JSON.stringify(boardPos));
  boardPos = JSON.parse(boardFuture.pop() || "{}");
  renderBoard(); boardSavePositions();
  toast("已重做", "ok", 1500);
}

$("boardSurface").addEventListener("contextmenu", function (e) { e.preventDefault(); });
$("boardSurface").addEventListener("mousedown", function (e) {
  if (e.target.closest(".board-card")) return;
  // 空白处左键拖 = 平移（一直是这样，别改）；Shift + 左键拖 = 框选；中键/右键/空格+左键也能平移
  if (e.button === 0 && e.shiftKey) {
    var box = $("boardSurface").getBoundingClientRect();
    boardBoxSel = {
      x0: e.clientX - box.left, y0: e.clientY - box.top,
      x1: e.clientX - box.left, y1: e.clientY - box.top, add: true,
      base: Object.assign({}, boardSel),
    };
    e.preventDefault();
    return;
  }
  if (e.button === 0 || e.button === 1 || e.button === 2) {
    boardDrag = { x: e.clientX, y: e.clientY, px: boardPan.x, py: boardPan.y };
    e.preventDefault();
  }
});
$("boardNodes").addEventListener("mousedown", function (e) {
  var card = e.target.closest(".board-card");
  // input/textarea/select 必须一起排除：下面那句 e.preventDefault() 是为了防止拖动时选中文字，
  // 但它也会**干掉表单控件的默认聚焦行为** —— 表现就是「编辑表单打得开、光标点不进去、字打不上」。
  // 之前只排除了 button/img/端口，所以画布上所有输入框都是死的（表单、资产名称描述、镜头描述全中招）。
  if (!card || e.target.closest("button, img, input, textarea, select, .board-port")) return;
  // 「+ 新增镜头」和缝里的「+」是按钮，不是可拖的节点（按 class 判，别按 data-key —— 资产键也是 @ 开头）
  if (card.classList.contains("board-add")) return;
  var key = card.getAttribute("data-key");
  var p = boardPosOf(key);
  // 点一下 = 选中这一张；Shift 加选/减选；已经选中一张再拖，整组一起走
  if (e.shiftKey) {
    if (boardSel[key]) delete boardSel[key]; else boardSel[key] = 1;
  } else if (!boardSel[key]) {
    boardSel = {}; boardSel[key] = 1;
  }
  boardSelApply();
  // 列头是整组的手柄：抓住列头拖 = 列头 + 这一镜的全部变化帧 + 宫格节点一起平移。
  // 先在按下时把成员和它们的初始位置记下来，移动时按同一个位移量推。
  var group = null;
  if (key.indexOf("@h") === 0) {
    var sid = key.slice(2);
    var hs = scenes.filter(function (x) { return x.id === sid; })[0];
    if (hs) {
      group = [];
      var take = function (k) {
        if (boardDomMap[k]) group.push({ key: k, el: boardDomMap[k], ox: boardPosOf(k).x, oy: boardPosOf(k).y });
      };
      boardNodesOf(hs).forEach(function (n) {
        take(n.key);
        boardBatchesOf(n).forEach(function (b) { take(b.key); });
      });
    }
  }
  var moveKeys = Object.keys(boardSel);
  if (group) group.forEach(function (g) { if (moveKeys.indexOf(g.key) < 0) moveKeys.push(g.key); });
  if (moveKeys.indexOf(key) < 0) moveKeys.push(key);
  var moveSet = [];
  moveKeys.forEach(function (k) {
    if (!boardDomMap[k]) return;
    var kp = boardPosOf(k);
    moveSet.push({ key: k, el: boardDomMap[k], ox: kp.x, oy: kp.y });
  });
  cardDrag = { key: key, el: card, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, set: moveSet,
               before: JSON.stringify(boardPos), moved: false,
               selectable: !e.target.closest("[data-action]") };
  e.preventDefault();
});
function boardBoxNode() {
  var el = document.getElementById("boardBoxSel");
  if (!el) {
    el = document.createElement("div");
    el.id = "boardBoxSel";
    el.style.cssText = "position:absolute;display:none;pointer-events:none;z-index:60;"
      + "border:1px dashed rgba(34,211,238,.9);background:rgba(34,211,238,.10);border-radius:4px";
    $("boardSurface").appendChild(el);
  }
  return el;
}
function boardBoxHits(box) {
  var sr = $("boardSurface").getBoundingClientRect();
  var left = sr.left + Math.min(box.x0, box.x1), right = sr.left + Math.max(box.x0, box.x1);
  var top = sr.top + Math.min(box.y0, box.y1), bottom = sr.top + Math.max(box.y0, box.y1);
  var hits = {};
  Object.keys(boardDomMap).forEach(function (k) {
    var el = boardDomMap[k];
    if (!el) return;
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (r.right < left || r.left > right || r.bottom < top || r.top > bottom) return;
    hits[k] = 1;
  });
  return hits;
}
document.addEventListener("mousemove", function (e) {
  if (boardBoxSel) {
    var sr = $("boardSurface").getBoundingClientRect();
    boardBoxSel.x1 = e.clientX - sr.left;
    boardBoxSel.y1 = e.clientY - sr.top;
    var el = boardBoxNode();
    var l = Math.min(boardBoxSel.x0, boardBoxSel.x1), t = Math.min(boardBoxSel.y0, boardBoxSel.y1);
    el.style.display = "block";
    el.style.left = l + "px"; el.style.top = t + "px";
    el.style.width = Math.abs(boardBoxSel.x1 - boardBoxSel.x0) + "px";
    el.style.height = Math.abs(boardBoxSel.y1 - boardBoxSel.y0) + "px";
    boardSel = Object.assign({}, boardBoxSel.base, boardBoxHits(boardBoxSel));
    boardSelApply();
  } else if (boardDrag) {
    boardPan = { x: boardDrag.px + (e.clientX - boardDrag.x), y: boardDrag.py + (e.clientY - boardDrag.y) };
    boardApplyTransform();
  } else if (cardDrag) {
    if (Math.abs(e.clientX - cardDrag.sx) > 4 || Math.abs(e.clientY - cardDrag.sy) > 4) cardDrag.moved = true;
    var dx = (e.clientX - cardDrag.sx) / boardZoom;
    var dy = (e.clientY - cardDrag.sy) / boardZoom;
    cardDrag.set.forEach(function (m) {
      var nx = m.ox + dx, ny = m.oy + dy;
      boardPos[m.key] = { x: nx, y: ny };
      m.el.style.left = nx + "px";
      m.el.style.top = ny + "px";
    });
    boardRenderEdges();
  }
});
document.addEventListener("mouseup", function () {
  if (boardBoxSel) {
    var boxEl = document.getElementById("boardBoxSel");
    if (boxEl) boxEl.style.display = "none";
    boardBoxSel = null;
  }
  if (cardDrag) {
    if (cardDrag.moved) { boardPushHistory(cardDrag.before); boardSavePositions(); }
    // 没拖动 = 一次点击：把这一镜选中，监视器和右栏跟着换。
    // 只认镜头 / 列头，资产卡和宫格节点没有 scene，点了不动。
    if (!cardDrag.moved && cardDrag.selectable) {
      var node = boardNodeByKey(cardDrag.key);
      if (node && node.scene) {
        var idx = scenes.indexOf(node.scene);
        if (idx >= 0) selectScene(idx);
      }
    }
  }
  boardDrag = null;
  cardDrag = null;
});
// 手工拖过之后，各镜的卡片会横向交错，镜头框（各镜节点的外接矩形）就必然互相压 —— 实测
// 9 镜里 4 对框重叠、19 张卡跑进别人的框。一键把位置清回网格：boardPos 一删，boardPosOf 会
// 自己按 index 算回默认列位（列头、变化帧、宫格节点、资产卡都各有默认位）。
function boardTidy() {
  boardPushHistory();
  var n = 0;
  scenes.forEach(function (s) {
    if (boardPos["@h" + s.id]) { delete boardPos["@h" + s.id]; n++; }
    boardNodesOf(s).forEach(function (nd) {
      if (boardPos[nd.key]) { delete boardPos[nd.key]; n++; }
      boardBatchesOf(nd).forEach(function (b) { if (boardPos[b.key]) { delete boardPos[b.key]; n++; } });
    });
  });
  boardAssetNodes().forEach(function (a) { if (boardPos[a.key]) { delete boardPos[a.key]; n++; } });
  boardSavePositions();
  renderBoard();
  boardOpenView();   // 回到标准画布视角：资产栏在最左，镜头列往右展开
  toast(n ? "已按网格重新排列（清掉 " + n + " 个手工拖过的位置）" : "本来就是整齐的", "ok", 6000);
}
$("boardTidy").addEventListener("click", boardTidy);

// 清理画布：把画布上的东西全删掉 —— 镜头、变化帧、资产、位置记录一起清，画布回到空白。
// 磁盘上的图不在这里删（那是「一键清理」的活），清完可以在那里回收空间。
async function boardClean() {
  var n = scenes.length, m = assets.length;
  if (!n && !m && !Object.keys(boardPos).length) { toast("画布本来就是空的", "ok"); return; }
  if (!confirm("清空画布？\n\n将删掉 " + n + " 个镜头、" + m + " 个资产和全部位置记录。\n"
             + "生成的图片、视频不会在这里删，之后可以在「一键清理」里回收磁盘。\n"
             + "项目存档会先存一份 .bak。")) return;
  try {
    var r = await api("/api/clear_board", {});
    if (!r.ok) { toast("清理失败：" + (r.error || "未知错误"), "err", 6000); return; }
  } catch (e) { toast("清理失败：" + e.message, "err", 6000); return; }
  scenes = []; assets = []; curIdx = -1; curPage = 0; boardPos = {};
  boardDomMap = {};
  $("boardNodes").innerHTML = "";
  refreshAssetSlots();
  renderScenes(); renderMonitor(); syncProgress(); renderBoard();
  $("lastSaved").textContent = "画布已清空";
  toast("画布已清空：删掉 " + n + " 个镜头、" + m + " 个资产", "ok", 6000);
}
$("boardClean").addEventListener("click", boardClean);

$("boardSurface").addEventListener("wheel", function (e) {
  e.preventDefault();
  var box = $("boardSurface").getBoundingClientRect();
  var mx = e.clientX - box.left, my = e.clientY - box.top;
  var nz = Math.max(0.2, Math.min(2.5, boardZoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
  boardPan = { x: mx - (mx - boardPan.x) * (nz / boardZoom), y: my - (my - boardPan.y) * (nz / boardZoom) };
  boardZoom = nz;
  boardApplyTransform();
}, { passive: false });
// 画布上双击一张图 → 放大看（左右可翻页，「用这一张」按节点类型走）
$("boardNodes").addEventListener("dblclick", function (e) {
  var img = e.target.closest("img");
  var card = e.target.closest("[data-key]");
  if (e.target.closest("[data-action='board-library']")) return;
  if (!img || !card) return;
  var rel = img.getAttribute("data-file") || img.getAttribute("data-rel") || "";
  var node = boardNodeByKey(card.getAttribute("data-key") || "");
  if (!rel || !node) return;
  openBoardPreview(node, rel);
});
$("boardNodes").addEventListener("click", function (e) {
  var el = e.target.closest("[data-action]");
  if (!el) return;
  var a = el.getAttribute("data-action");
  var sid = el.getAttribute("data-scene"), idx = el.getAttribute("data-idx");
  // 镜头卡上的 ↑/↓/🗑 只带 data-action（卡片列表那边是从 .shot 的 data-id 拿的），
  // 画布上没有 data-scene，得自己从卡片的 data-key 推 —— 以前没推，所以画布上删镜头、
  // 调顺序全是死的（用户报的「新增的不能删」就是这个）。
  if (!sid) {
    var host = el.closest("[data-key]");
    if (host) sid = (host.getAttribute("data-key") || "").split("#")[0];
  }
  if (a === "ins-after") boardInsertAfter(sid);
  else if (a === "del") removeScene(sid);
  else if (a === "up") moveScene(sid, -1);
  else if (a === "down") moveScene(sid, 1);
  else if (a === "board-gen") boardGenKeyframe(sid, idx);
  else if (a === "board-frame-del") removeState(sid, parseInt(idx, 10));
  else if (a === "board-split") boardSplit(sid);
  else if (a === "board-pick") boardPickKeyframe(sid, idx, el.getAttribute("data-file"));
  else if (a === "board-seg") boardGenSegment(sid, idx);
  else if (a === "board-asset-gen") genAssetImage(el.getAttribute("data-asset"));
  else if (a === "board-views") genAssetViews(el.getAttribute("data-asset"));
  else if (a === "board-library") openAssetLibraryPicker(el.getAttribute("data-asset"));
  else if (a === "board-studio-3d" && window.DirectorAssetStudio) window.DirectorAssetStudio.open(currentProjectId, el.getAttribute("data-asset"));
  else if (a === "board-view-one") genAssetViews(el.getAttribute("data-asset"), [el.getAttribute("data-view")]);
  else if (a === "board-edit") { boardEditKey = boardKey(sid, parseInt(idx, 10)); renderBoard(); }
  else if (a === "board-asset-edit") { boardEditKey = el.getAttribute("data-key"); renderBoard(); }
  else if (a === "board-asset-open") { assetOpen[el.getAttribute("data-asset")] = 1; renderBoard(); renderMinimap(); }
  else if (a === "board-asset-close") { delete assetOpen[el.getAttribute("data-asset")]; renderBoard(); renderMinimap(); }
  else if (a === "board-asset-cancel") { boardEditKey = null; renderBoard(); }
  else if (a === "board-asset-save") boardSaveAsset(el.getAttribute("data-asset"));
  else if (a === "board-asset-del") deleteAsset(el.getAttribute("data-asset"));
  else if (a === "board-asset-ingest") ingestAssets([el.getAttribute("data-asset")]);
  else if (a === "board-edit-obj") boardEditObject(sid, idx);
  else if (a === "board-edit-pick") boardPickEditFrame(sid, idx, el.getAttribute("data-slot"), el.getAttribute("data-file"));
  else if (a === "board-apply-edit") boardApplyEdit(sid, idx);
  else if (a === "board-inpaint") boardVideoInpaint(sid, idx);
  else if (a === "board-setver") boardSetVersion(sid, idx, el.getAttribute("data-field"), el.getAttribute("data-rel"));
  else if (a === "board-ver") boardStepVersion(sid, idx, el.getAttribute("data-field"), parseInt(el.getAttribute("data-step"), 10));
  else if (a === "whitebox") openWhiteboxPicker(sid);
  else if (a === "whitebox-del") detachWhitebox(sid, el.getAttribute("data-file"));
  else if (a === "whitebox-pick") attachWhitebox(el.getAttribute("data-scene"), el.getAttribute("data-source"),
                                                  el.getAttribute("data-label"), el.getAttribute("data-asset-name"));
  else if (a === "board-edit-cancel") { boardEditKey = null; renderBoard(); }
  else if (a === "board-edit-save") boardSaveEdit(sid, idx);
  else if (a === "board-asset-pick") pickAssetImage(el.getAttribute("data-asset"), el.getAttribute("data-file"));
  else if (a === "board-play") { $("monitorVideo").src = "/output/" + encodeURI(el.getAttribute("data-file")); $("monitorVideo").classList.remove("hidden"); $("monitorEmpty").classList.add("hidden"); $("monitorVideo").play().catch(function () {}); }
});
document.addEventListener("click", function (e) {
  var el = e.target.closest("[data-close]");
  if (el) {
    var target = el.getAttribute("data-close");
    $(target).classList.add("hidden");
    if (target === "assetPanel") {
      assetLibraryPickTarget = "";
      assetLibraryPickBusy = false;
      $("assetPickerBanner").classList.add("hidden");
      $("assetPickerBanner").classList.remove("flex");
      $("assetLibraryHelp").classList.remove("hidden");
      renderAssets(currentAssets);
    }
  }
});
$("graphNodes").addEventListener("click", function (e) {
  var el = e.target.closest("[data-action='graph-del']");
  if (el) {
    var node = el.closest(".graph-node");
    if (node) {
      var dead = graphData.nodes[parseInt(node.getAttribute("data-idx"), 10)];
      graphData.nodes.splice(parseInt(node.getAttribute("data-idx"), 10), 1);
      if (dead) graphData.edges = graphData.edges.filter(function (ed) { return ed.from !== dead.id && ed.to !== dead.id; });
      renderGraph();
    }
  }
});
$("btnAssetSearch").addEventListener("click", function () { searchAssets($("assetSearch").value); });
if ($("assetSearch")) $("assetSearch").addEventListener("keydown", function (e) { if (e.key === "Enter") searchAssets($("assetSearch").value); });

$("docx").addEventListener("change", function (e) {
  var f = e.target.files[0];
  e.target.value = "";
  if (f) readScriptFile(f);
});
var SCRIPT_EXTS = [".md", ".markdown", ".txt", ".doc", ".docx", ".xls", ".xlsx"];
function readScriptFile(f) {
  docxFilename = f.name;
  docxB64 = null;
  $("docxName").textContent = "正在读取：" + f.name + "…";
  docxReading = new Promise(function (resolve) {
    var reader = new FileReader();
    reader.onload = function () {
      docxB64 = reader.result.split(",")[1];
      $("docxName").textContent = "已选择：" + f.name;
      resolve(true);
    };
    reader.onerror = function () {
      docxFilename = "";
      $("docxName").textContent = "";
      toast("文档读取失败，请重新选择文件", "err");
      resolve(false);
    };
    reader.readAsDataURL(f);
  });
}
$("importPanel").addEventListener("dragover", function (e) { e.preventDefault(); });
$("importPanel").addEventListener("drop", function (e) {
  e.preventDefault();
  var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  var ext = "." + (f.name.split(".").pop() || "").toLowerCase();
  if (SCRIPT_EXTS.indexOf(ext) < 0) {
    toast("请上传脚本文档：" + SCRIPT_EXTS.join(" "), "err");
    return;
  }
  readScriptFile(f);
});

$("script").addEventListener("input", function () { $("charCount").textContent = $("script").value.length + " 字"; });
$("script").addEventListener("keydown", function (e) {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); optimize(); }
});

async function checkComfy() {
  var dot = $("comfyDot");
  var st = $("comfyStatus");
  try {
    var r = await api("/api/status");
    if (r.ok) {
      dot.className = "h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_10px_#34d399]";
      st.textContent = "ComfyUI 在线 · 运行 " + r.running + " / 排队 " + r.pending;
      st.className = "text-slate-400";
      if (!r.running && !r.pending) recoverStuckBusy();
    } else {
      dot.className = "h-2 w-2 rounded-full bg-red-400";
      st.textContent = "ComfyUI 未连接";
      st.className = "text-red-400";
    }
  } catch (e) {
    dot.className = "h-2 w-2 rounded-full bg-red-400";
    st.textContent = "ComfyUI 未连接";
    st.className = "text-red-400";
  }
}

// 生成进度：每秒向后端取一次 ComfyUI 当前阶段/采样步数，写到该镜头的状态徽标与预览条上
var liveProg = { stage: "", step: 0, steps: 0 };
var liveProgAt = 0;

async function fetchLiveProgress() {
  if (Date.now() - liveProgAt < 900) return;
  liveProgAt = Date.now();
  try {
    var r = await api("/api/progress");
    liveProg = r && r.ok ? r : { stage: "", step: 0, steps: 0 };
  } catch (e) {
    liveProg = { stage: "", step: 0, steps: 0 };
  }
}

// 刷新/返回上级/切换项目后重新进页面时，后台可能还在生成：按 /api/progress 把「生成中」接回来，
// 否则镜头一律按 state 显示成待生成，进度条消失，但 ComfyUI 还在跑
async function resumeActiveGen() {
  try {
    var r = await api("/api/progress");
    if (!r || !r.ok || !r.scene) return;
    var s = scenes.find(function (x) { return x.id === r.scene; });
    if (!s || s.output || s.status === "busy") return;
    s.resumed = true;
    s.status = "busy";
    s.startedAt = Date.now() - (r.gen_elapsed || 0) * 1000;
    setSceneStatus(s.id);
    toast("镜头 " + s.id + " 仍在后台生成，已接回进度显示", "ok", 8000);
  } catch (e) {}
}

function liveText(sec) {
  var t = Math.floor(sec / 60) + ":" + pad2(sec % 60);
  if (liveProg.steps > 0) return "采样 " + liveProg.step + "/" + liveProg.steps + " · " + t;
  if (liveProg.stage) return liveProg.stage + " · " + t;
  return "生成中 " + t;
}

function paintLiveBar(s, busy) {
  var box = $("vid_" + s.id);
  if (!box) return;
  var el = $("gp_" + s.id);
  if (!busy) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement("div");
    el.id = "gp_" + s.id;
    el.className = "pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-black/50";
    el.innerHTML = '<div class="h-full w-0 bg-amber-400 transition-all duration-500"></div>';
    box.appendChild(el);
  }
  var bar = el.firstElementChild;
  if (liveProg.steps > 0) {
    bar.className = "h-full bg-amber-400 transition-all duration-500";
    bar.style.width = Math.round(liveProg.step / liveProg.steps * 100) + "%";
  } else {
    bar.className = "h-full w-full animate-pulse bg-amber-400/50";
    bar.style.width = "";
  }
}

setInterval(async function () {
  var now = Date.now();
  if (scenes.some(function (s) { return s.status === "busy" && s.startedAt; })) await fetchLiveProgress();
  // 页面接回来的「生成中」没有本地 promise 收尾：后端不再占生成位就自己收掉，免得取消/结束后一直显示生成中
  if (liveProg.ok && typeof liveProg.scene === "string") {
    scenes.forEach(function (s) {
      if (s.resumed && s.status === "busy" && s.id !== liveProg.scene) {
        s.resumed = false;
        s.status = s.output ? "ok" : "pending";
        s.startedAt = null;
        setSceneStatus(s.id);
      }
    });
  }
  scenes.forEach(function (s) {
    var busy = s.status === "busy" && !!s.startedAt;
    if (busy) {
      var badge = $("st_" + s.id);
      if (badge) badge.innerHTML = '<span class="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse"></span>' + liveText(Math.floor((now - s.startedAt) / 1000));
    }
    paintLiveBar(s, busy);
  });
}, 1000);

loadSettings();
loadVideoModel();
loadToggles();
loadBuildTag();
setInterval(loadBuildTag, 30000);
restoreState();
checkComfy();
setInterval(checkComfy, 15000);

/* ───────────────────────── 画板 ─────────────────────────
   左栏画笔按钮打开的浮层：上传参考图 → 涂出要改的地方 → 写一句想要什么。

   三种画法自己判定，不用选：
     没上传图      从零画
     上传了没涂    整图轻描一遍
     上传了又涂了  只重画涂过的那块

   涂出来的那片叫遮罩；导出时把「有笔迹」的像素翻成白色、其余翻成黑色，交给 ComfyUI。
   屏幕上那片红只是为了让人看得见，真正送出去的是这张黑白图。 */

var paintUI = { hasImage: false, busy: false, tool: "brush", brush: 56, undo: [], last: null, drawing: false };

function paintHasInk() {
  var c = $("paintInk");
  var d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  // 每 16 个像素抽一个看就够：涂改总是成片出现，不会只有一个孤点。
  for (var i = 3; i < d.length; i += 64) { if (d[i] > 16) return true; }
  return false;
}

function paintSync() {
  var inked = paintHasInk();
  $("paintEmpty").classList.toggle("hidden", paintUI.hasImage);
  $("paintMeta").textContent = paintUI.hasImage
    ? $("paintBase").width + " × " + $("paintBase").height + " 像素"
    : "还没上传参考图";
  $("paintModeHint").textContent = !paintUI.hasImage
    ? "从零画：只按提示词生成一张新图"
    : inked
      ? "涂改：只重画你涂过的那块，其余原样保留"
      : "整图轻描：没涂任何地方，AI 会在原图基础上轻轻重画一遍";
  $("btnPaintUndo").disabled = paintUI.undo.length === 0;
  $("btnPaintWipe").disabled = !inked;
}

function paintReset(hard) {
  ["paintBase", "paintInk"].forEach(function (id) {
    var c = $(id);
    var x = c.getContext("2d");
    x.globalCompositeOperation = "source-over";
    x.clearRect(0, 0, c.width, c.height);
  });
  paintUI.undo = [];
  if (hard) {
    paintUI.hasImage = false;
    $("paintResult").classList.add("hidden");
    $("paintResultEmpty").classList.remove("hidden");
    $("btnPaintUse").classList.add("hidden");
    $("btnPaintSave").classList.add("hidden");
  }
  paintSync();
}

function paintPutImage(img) {
  // 最长边压到 1536：再大 SDXL 会爆显存，也慢到没法用。原图和遮罩同尺寸，一起缩。
  var scale = Math.min(1, 1536 / Math.max(img.naturalWidth, img.naturalHeight));
  var w = Math.max(64, Math.round(img.naturalWidth * scale));
  var h = Math.max(64, Math.round(img.naturalHeight * scale));
  ["paintBase", "paintInk"].forEach(function (id) {
    var c = $(id);
    c.width = w; c.height = h;
    c.getContext("2d").clearRect(0, 0, w, h);
  });
  $("paintBase").getContext("2d").drawImage(img, 0, 0, w, h);
  paintUI.hasImage = true;
  paintUI.undo = [];
  paintSync();
}

function paintLoadFile(file) {
  var fr = new FileReader();
  fr.onload = function () {
    var img = new Image();
    img.onload = function () { paintPutImage(img); };
    img.onerror = function () { toast("这张图读不出来，换一张试试", "err"); };
    img.src = fr.result;
  };
  fr.onerror = function () { toast("文件读不出来", "err"); };
  fr.readAsDataURL(file);
}

function paintPoint(e) {
  var c = $("paintInk");
  var r = c.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) };
}

function paintStroke(x, y, from) {
  var g = $("paintInk").getContext("2d");
  g.globalCompositeOperation = paintUI.tool === "eraser" ? "destination-out" : "source-over";
  g.strokeStyle = "rgba(240, 68, 56, 0.62)";
  g.fillStyle = "rgba(240, 68, 56, 0.62)";
  g.lineWidth = paintUI.brush;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.beginPath();
  if (!from) { g.arc(x, y, paintUI.brush / 2, 0, Math.PI * 2); g.fill(); return; }
  g.moveTo(from.x, from.y);
  g.lineTo(x, y);
  g.stroke();
}

function paintExportMask() {
  var c = $("paintInk");
  var d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  var out = document.createElement("canvas");
  out.width = c.width; out.height = c.height;
  var x = out.getContext("2d");
  var img = x.createImageData(c.width, c.height);
  var inked = 0;
  for (var i = 0; i < d.length; i += 4) {
    var on = d[i + 3] > 16;
    if (on) inked++;
    var v = on ? 255 : 0;
    img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  if (!inked) return "";
  x.putImageData(img, 0, 0);
  return out.toDataURL("image/png");
}

async function paintRun() {
  if (paintUI.busy) return;
  var prompt = $("paintPrompt").value.trim();
  if (!prompt) { toast("先写一句你想要什么", "err"); return; }
  var base = $("paintBase");
  var image = paintUI.hasImage ? base.toDataURL("image/png") : "";
  var mask = image ? paintExportMask() : "";
  var mode = !image ? "create" : (mask ? "paint" : "redraw");

  paintUI.busy = true;
  $("btnPaintRun").disabled = true;
  $("paintStatus").classList.remove("hidden");
  $("paintStatus").textContent = "已交给 ComfyUI，正在采样…（一张图几十秒）";
  try {
    var r = await api("/api/paint/generate", {
      mode: mode,
      prompt: prompt,
      negative: $("paintNegative").value.trim(),
      image_b64: image,
      mask_b64: mask,
      width: base.width,
      height: base.height,
      steps: parseInt($("paintSteps").value, 10) || 28,
      cfg: parseFloat($("paintCfg").value) || 6.5,
      denoise: parseFloat($("paintDenoise").value) || 0.75,
      seed: parseInt($("paintSeed").value, 10),
    });
    if (!r.ok) throw new Error(r.error || "生成失败");
    // 出图落在 output/video 下，所以走 /output/ 而不是 previewSrc（那个对图片给的是 /input/）。
    var src = "/output/" + encodeURI(r.file);
    $("paintResult").src = src;
    $("paintResult").classList.remove("hidden");
    $("paintResultEmpty").classList.add("hidden");
    $("btnPaintUse").classList.remove("hidden");
    $("btnPaintSave").href = src;
    $("btnPaintSave").classList.remove("hidden");
    $("paintStatus").textContent = "出图完成";
    toast("画板出图完成");
  } catch (err) {
    $("paintStatus").classList.add("hidden");
    toast(String((err && err.message) || err), "err", 5000);
  } finally {
    paintUI.busy = false;
    $("btnPaintRun").disabled = false;
  }
}

$("btnPaint").addEventListener("click", function () {
  var p = $("paintPanel");
  p.classList.toggle("hidden");
  if (!p.classList.contains("hidden")) { paintSync(); $("paintPrompt").focus(); }
});
$("btnPaintClose").addEventListener("click", function () { $("paintPanel").classList.add("hidden"); });

// 白模参考选择面板：它的按钮不在 #boardNodes / #scenes 里，那两个委托收不到，得单独挂。
// （关面板不用在这儿写 —— 遮罩和 ✕ 都带 data-close，document 上那条通用委托管了。）
$("whiteboxPanel").addEventListener("click", function (e) {
  var el = e.target.closest("[data-action='whitebox-pick']");
  if (!el) return;
  e.stopPropagation();
  attachWhitebox(el.getAttribute("data-scene"), el.getAttribute("data-source"),
                 el.getAttribute("data-label"), el.getAttribute("data-asset-name"));
});
$("whiteboxRefresh").addEventListener("click", function () { loadWhiteboxOutputs(); });
$("btnPaintPick").addEventListener("click", function () { $("paintFile").click(); });
$("paintFile").addEventListener("change", function (e) {
  var f = e.target.files && e.target.files[0];
  if (f) paintLoadFile(f);
  e.target.value = "";
});
$("btnPaintClear").addEventListener("click", function () { paintReset(true); });
$("btnPaintWipe").addEventListener("click", function () { paintReset(false); });
$("btnPaintBrush").addEventListener("click", function () {
  paintUI.tool = "brush";
  $("btnPaintBrush").className = "rounded-lg bg-cyan-400/20 px-2.5 py-1 text-[11px] text-cyan-200";
  $("btnPaintEraser").className = "rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-400";
});
$("btnPaintEraser").addEventListener("click", function () {
  paintUI.tool = "eraser";
  $("btnPaintEraser").className = "rounded-lg bg-cyan-400/20 px-2.5 py-1 text-[11px] text-cyan-200";
  $("btnPaintBrush").className = "rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-400";
});
$("btnPaintUndo").addEventListener("click", function () {
  var c = $("paintInk");
  var snap = paintUI.undo.pop();
  if (!snap) return;
  var g = c.getContext("2d");
  g.globalCompositeOperation = "source-over";
  g.putImageData(snap, 0, 0);
  paintSync();
});
$("btnPaintUse").addEventListener("click", function () {
  var src = $("paintResult").src;
  if (!src) return;
  var img = new Image();
  img.onload = function () { paintPutImage(img); };
  img.src = src;
});
$("btnPaintRun").addEventListener("click", paintRun);
$("paintBrush").addEventListener("input", function () {
  paintUI.brush = parseInt(this.value, 10) || 56;
  $("paintBrushVal").textContent = paintUI.brush;
});
$("paintSteps").addEventListener("input", function () { $("paintStepsVal").textContent = this.value; });
$("paintCfg").addEventListener("input", function () { $("paintCfgVal").textContent = this.value; });
$("paintDenoise").addEventListener("input", function () { $("paintDenoiseVal").textContent = this.value; });

$("paintInk").addEventListener("pointerdown", function (e) {
  if (!paintUI.hasImage) return;
  this.setPointerCapture(e.pointerId);
  var c = $("paintInk");
  paintUI.undo.push(c.getContext("2d").getImageData(0, 0, c.width, c.height));
  if (paintUI.undo.length > 24) paintUI.undo.shift();
  paintUI.drawing = true;
  paintUI.last = paintPoint(e);
  paintStroke(paintUI.last.x, paintUI.last.y, null);
});
$("paintInk").addEventListener("pointermove", function (e) {
  if (!paintUI.drawing) return;
  var p = paintPoint(e);
  paintStroke(p.x, p.y, paintUI.last);
  paintUI.last = p;
});
$("paintInk").addEventListener("pointerup", function () {
  if (!paintUI.drawing) return;
  paintUI.drawing = false;
  paintUI.last = null;
  paintSync();
});
$("paintInk").addEventListener("pointercancel", function () {
  paintUI.drawing = false;
  paintUI.last = null;
  paintSync();
});


// ---- 统一资产库（老界面资产库重构 · 第一批）------------------------------------------
//
// 原来资产相关的东西散在三处：全局素材库弹窗、知识图谱弹窗、三维资产生产台弹窗，
// 入口又铺在左栏三个按钮 + 画布资产卡两个按钮上。这一节把入口收成一个面板：
// 左侧树 / 右侧详情 / 顶部四页签。
//
// 第一批的范围（别的都还没做，别把这里当成已完成）：
//   · 项目资产   —— 接真实数据（/api/studio/project，含角色/场景/设备与父子零件树）
//   · 全局素材库 —— 接真实数据（/api/assets + /api/assets/tags + /api/assets/search）
//   · 知识图谱   —— 占位 + 一个「完整知识图谱面板」按钮，内嵌留到第二批
//   · 三维资产   —— 占位 + 一个「三维资产生产台」按钮，内嵌留到第三批
//
// 三个老弹窗（#assetPanel / #graphPanel / #studio3dPanel）原封不动，随时能退回去。

var assetHub = {
  open: false,
  tab: "project",
  raw: [],              // /api/studio/project 返回的资产扁平表
  groups: [],           // 按 kind 分组、父子关系挂好的树
  selectedId: "",
  loading: false,
  error: "",
  filter: "",           // 项目资产页签：客户端按名称筛选
  libList: [],
  libLoading: false,
  libError: "",
  libQuery: ""          // 全局素材库页签：服务端搜索
};

// 分组的固定顺序。零件不单独成组 —— 它挂在父资产下面。
var ASSET_HUB_GROUPS = [
  { kind: "character",   label: "角色" },
  { kind: "environment", label: "场景" },
  { kind: "equipment",   label: "设备" },
  { kind: "__other__",   label: "其他" }
];

// 文案与配色跟 studio3d.js 的 statusMeta 对齐：同一条资产在两个界面里
// 不能一个说「待生产」一个说「brief」，颜色也不能两套。
var ASSET_HUB_STATUS = {
  brief:          ["待生产",     "border-white/10 bg-white/[0.04] text-slate-400"],
  planned:        ["待生产",     "border-white/10 bg-white/[0.04] text-slate-400"],
  referenced:     ["参考图就绪", "border-sky-400/25 bg-sky-400/10 text-sky-200"],
  model_queued:   ["排队中",     "border-amber-400/25 bg-amber-400/10 text-amber-200"],
  modeling:       ["建模中",     "border-amber-400/25 bg-amber-400/10 text-amber-200"],
  modeled:        ["已建模",     "border-sky-400/25 bg-sky-400/10 text-sky-200"],
  pending_review: ["待确认",     "border-amber-400/25 bg-amber-400/10 text-amber-200"],
  confirmed:      ["已确认",     "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"],
  views_ready:    ["六视图完成", "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"],
  concept_queued: ["出图中",     "border-violet-400/25 bg-violet-400/10 text-violet-200"],
  concept_ready:  ["效果图完成", "border-violet-400/25 bg-violet-400/10 text-violet-200"],
  blocked:        ["能力缺失",   "border-orange-400/25 bg-orange-400/10 text-orange-200"],
  failed:         ["失败",       "border-red-400/25 bg-red-400/10 text-red-200"]
};
var ASSET_HUB_KIND_LABEL = { character: "角色", environment: "场景", equipment: "设备", prop: "道具", assembly: "装配体", part: "零件" };

function assetHubKindLabel(kind) { return ASSET_HUB_KIND_LABEL[kind] || kind || "资产"; }
function assetHubStatusMeta(status) {
  return ASSET_HUB_STATUS[status] || [status || "待生产", "border-white/10 bg-white/[0.04] text-slate-400"];
}
function assetHubFind(id) {
  var key = String(id || "");
  for (var i = 0; i < assetHub.raw.length; i++) if (String(assetHub.raw[i].id) === key) return assetHub.raw[i];
  return null;
}
// 故事板资产池里的 id（后端 metadata.director_asset_id 指回去的那个）
function assetHubDirectorId(asset) {
  return (asset && asset.metadata && asset.metadata.director_asset_id) || "";
}

function openAssetHub(tab) {
  assetHub.open = true;
  $("assetHubPanel").classList.remove("hidden");
  $("assetHubProjectName").textContent = "项目：" + (currentProjectId || "默认项目") + " · 与导演台项目同步";
  setAssetHubTab(tab || "project");
}

function closeAssetHub() {
  assetHub.open = false;
  $("assetHubPanel").classList.add("hidden");
}

function setAssetHubTab(tab) {
  assetHub.tab = tab;
  ["project", "library", "graph", "three"].forEach(function (t) {
    var btn = document.querySelector('#assetHubPanel [data-hub-tab="' + t + '"]');
    if (btn) btn.className = "asset-hub-tab rounded-md px-3 py-1.5 text-[11px] font-semibold transition "
      + (t === tab ? "bg-cyan-400 text-[#08101c]" : "text-slate-400 hover:text-slate-200");
  });
  $("assetHubPaneProject").classList.toggle("hidden", tab !== "project");
  $("assetHubPaneLibrary").classList.toggle("hidden", tab !== "library");
  $("assetHubPaneGraph").classList.toggle("hidden", tab !== "graph");
  $("assetHubPaneThree").classList.toggle("hidden", tab !== "three");
  $("assetHubTree").classList.toggle("hidden", tab !== "project");
  $("assetHubTags").classList.toggle("hidden", tab !== "library");
  $("assetHubNavHelp").classList.toggle("hidden", tab !== "graph" && tab !== "three");

  // 一个搜索框，按页签换语义：项目资产是客户端筛选，素材库是服务端检索
  var box = $("assetHubSearch");
  if (tab === "project") { box.disabled = false; box.placeholder = "在项目资产里按名称筛选"; box.value = assetHub.filter || ""; }
  else if (tab === "library") { box.disabled = false; box.placeholder = "按名字或标签搜索素材库，回车执行"; box.value = assetHub.libQuery || ""; }
  else { box.disabled = true; box.placeholder = "这个页签暂时不支持搜索"; box.value = ""; }
  box.classList.toggle("opacity-40", box.disabled);

  if (tab === "project") {
    $("assetHubTreeTitle").textContent = "Project assets";
    $("assetHubTreeSubtitle").textContent = "项目资产与拆分零件";
    $("assetHubTreeCount").textContent = String(assetHub.raw.length);
    if (!assetHub.raw.length && !assetHub.loading && !assetHub.error) loadAssetHubProject();
    else { renderAssetHubTree(); renderAssetHubDetail(); }
  } else if (tab === "library") {
    $("assetHubTreeTitle").textContent = "Library tags";
    $("assetHubTreeSubtitle").textContent = "素材库的标签";
    $("assetHubTreeCount").textContent = String(assetHub.libList.length);
    loadAssetHubLibrary(assetHub.libQuery || "");
  } else if (tab === "graph") {
    $("assetHubTreeTitle").textContent = "Graph legend";
    $("assetHubTreeSubtitle").textContent = "节点类型与数量";
    $("assetHubTreeCount").textContent = assetHubGraph.loaded ? String(assetHubGraphData().nodes.length) : "—";
    renderAssetHubNavHelp("graph");
    loadAssetHubGraph();
  } else {
    $("assetHubTreeTitle").textContent = "3D assets";
    $("assetHubTreeSubtitle").textContent = "三维资产入口";
    $("assetHubTreeCount").textContent = "—";
    renderAssetHubNavHelp(tab);
    renderAssetHubPlaceholder(tab);
  }
  renderAssetHubActions();
}

function renderAssetHubActions() {
  var host = $("assetHubActions");
  if (!host) return;
  function btn(act, icon, label, cls) {
    return '<button data-hub-act="' + act + '" class="flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ' + cls + '">'
      + '<iconify-icon icon="lucide:' + icon + '" width="14"></iconify-icon>' + label + '</button>';
  }
  var cyan = "border-cyan-400/25 bg-cyan-400/10 text-cyan-200 hover:bg-cyan-400/20";
  var plain = "border-white/10 text-slate-300 hover:bg-white/[0.06]";
  if (assetHub.tab === "library") {
    host.innerHTML = btn("upload", "upload", "上传素材", cyan) + btn("openlibrary", "images", "完整素材库面板", plain);
  } else if (assetHub.tab === "graph") {
    host.innerHTML = btn("graphrefresh", "refresh-cw", "重新读取", cyan) + btn("opengraph", "network", "完整知识图谱面板", plain);
  } else {
    host.innerHTML = btn("studio3d", "box", "三维资产生产台", cyan);
  }
}

// ---- 项目资产页签：数据、树、详情 ----

async function loadAssetHubProject() {
  assetHub.loading = true;
  assetHub.error = "";
  renderAssetHubTree();
  try {
    var r = await api("/api/studio/project?project_id=" + encodeURIComponent(currentProjectId || ""));
    if (!r.ok) assetHub.error = r.error || "读不到项目资产";
    else {
      assetHub.raw = r.assets || [];
      if (r.project && r.project.name) {
        $("assetHubProjectName").textContent = r.project.name + " · 与导演台项目同步";
      }
    }
  } catch (e) { assetHub.error = e.message; }
  assetHub.loading = false;
  buildAssetHubTree();
  renderAssetHubTree();
  renderAssetHubDetail();
  renderAssetHubActions();
  $("assetHubTreeCount").textContent = String(assetHub.raw.length);
}

// 把扁平表拼成「分组 → 主资产 → 零件」的树。
// 判父子只看 parent_asset_id：它在后端就是零件指向装配体的那条边
//（web/studio/application.py 的 assembly_parts 读的也是这个字段）。
function buildAssetHubTree() {
  var byId = {};
  assetHub.raw.forEach(function (a) { byId[String(a.id)] = a; });
  var roots = [], partsOf = {};
  assetHub.raw.forEach(function (a) {
    var pid = a.parent_asset_id ? String(a.parent_asset_id) : "";
    // 父资产这一轮不在列表里（被停用之类）就当它是主资产，
    // 不然整条会从树上消失，用户以为资产丢了
    if (pid && byId[pid]) {
      if (!partsOf[pid]) partsOf[pid] = [];
      partsOf[pid].push(a);
    } else {
      roots.push(a);
    }
  });
  var groups = ASSET_HUB_GROUPS.map(function (g) { return { kind: g.kind, label: g.label, items: [] }; });
  function bucketOf(kind) {
    for (var i = 0; i < ASSET_HUB_GROUPS.length; i++) if (ASSET_HUB_GROUPS[i].kind === kind) return i;
    return ASSET_HUB_GROUPS.length - 1;   // prop / assembly / 认不出来的 kind 都归「其他」
  }
  roots.forEach(function (r) {
    groups[bucketOf(r.kind)].items.push({ asset: r, parts: partsOf[String(r.id)] || [] });
  });
  assetHub.groups = groups.filter(function (g) { return g.items.length; });   // 空分组不画，不放假占位
}

function assetHubNodeHTML(asset, isPart) {
  var chosen = String(asset.id) === String(assetHub.selectedId);
  var st = assetHubStatusMeta(asset.status);
  var sub = assetHubKindLabel(asset.kind) + " · " + (asset.references || []).length + " 参考图 · " + (asset.artifacts || []).length + " 产物";
  return '<button data-hub-asset="' + esc(asset.id) + '" class="flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition '
    + (chosen ? "border-cyan-400/30 bg-cyan-400/10" : "border-transparent hover:border-white/10 hover:bg-white/[0.035]")
    + (isPart ? " ml-4 w-[calc(100%-1rem)]" : "") + '">'
    + '<span class="grid h-7 w-7 shrink-0 place-items-center rounded-md ' + (isPart ? "bg-amber-400/10 text-amber-300" : "bg-white/[0.05] text-slate-400") + '">'
    + '<iconify-icon icon="lucide:' + (isPart ? "component" : "box") + '" width="13"></iconify-icon></span>'
    + '<span class="min-w-0 flex-1"><span class="block truncate text-[11px] font-semibold ' + (chosen ? "text-cyan-100" : "text-slate-300") + '">'
    + esc(asset.name || "未命名") + '</span><span class="mt-0.5 block truncate text-[9px] text-slate-600">' + esc(sub) + '</span></span>'
    + '<span class="h-1.5 w-1.5 shrink-0 rounded-full ' + (st[0] === "六视图完成" ? "bg-emerald-400" : "bg-slate-700") + '"></span></button>';
}

function renderAssetHubTree() {
  var host = $("assetHubTree");
  var empty = $("assetHubTreeEmpty");
  if (!host || !empty) return;
  host.innerHTML = "";
  if (assetHub.loading) {
    empty.classList.remove("hidden");
    empty.innerHTML = '<p class="text-slate-400">正在读项目资产…</p>';
    return;
  }
  if (assetHub.error) {
    empty.classList.remove("hidden");
    empty.innerHTML = '<p class="text-red-300/80">读不到项目资产</p>'
      + '<p class="mt-1 break-words text-[10px] leading-4 text-slate-600">' + esc(assetHub.error) + '</p>'
      + '<p class="mt-2 text-[10px] leading-4 text-slate-600">这条链路要走后端 9081 和它里面的 Studio 运行时；服务没起的时候读不到是正常的。</p>';
    return;
  }
  if (!assetHub.raw.length) {
    empty.classList.remove("hidden");
    empty.innerHTML = '<p class="text-slate-400">这个项目还没有资产</p>'
      + '<p class="mt-1 text-[10px] leading-4 text-slate-600">在故事板画布最左一栏点「+」加角色 / 场景 / 设备，或者让「拆资产」从脚本里自动认出来。</p>';
    return;
  }
  var q = (assetHub.filter || "").trim().toLowerCase();
  var html = "", shown = 0;
  assetHub.groups.forEach(function (g) {
    var rows = g.items.filter(function (it) {
      if (!q) return true;
      if (String(it.asset.name || "").toLowerCase().indexOf(q) >= 0) return true;
      return it.parts.some(function (p) { return String(p.name || "").toLowerCase().indexOf(q) >= 0; });
    });
    if (!rows.length) return;
    html += '<p class="px-2 pb-1 pt-2 text-[9px] font-bold uppercase tracking-[0.16em] text-slate-500">' + esc(g.label) + ' · ' + rows.length + '</p>';
    rows.forEach(function (it) {
      shown++;
      html += assetHubNodeHTML(it.asset, false);
      it.parts.forEach(function (p) { html += assetHubNodeHTML(p, true); });
    });
  });
  if (!shown) {
    empty.classList.remove("hidden");
    empty.innerHTML = '<p class="text-slate-400">没有匹配「' + esc(assetHub.filter) + '」的资产</p>';
    return;
  }
  empty.classList.add("hidden");
  host.innerHTML = html;
}

function renderAssetHubDetail() {
  var host = $("assetHubPaneProject");
  if (!host) return;
  var a = assetHubFind(assetHub.selectedId);
  if (!a) {
    host.innerHTML = '<div class="rounded-xl border border-dashed border-white/10 py-16 text-center text-slate-600">'
      + '<iconify-icon icon="lucide:mouse-pointer-2" width="30" class="mx-auto mb-3 block"></iconify-icon>'
      + '<p class="text-sm">从左边选一条资产</p>'
      + '<p class="mt-1 text-[10px] text-slate-600">这里显示它的类型、状态、描述、参考图与三维产物。</p></div>';
    return;
  }
  var st = assetHubStatusMeta(a.status);
  var did = assetHubDirectorId(a);
  var inPool = did ? assetById(did) : null;
  var children = assetHub.raw.filter(function (x) { return String(x.parent_asset_id || "") === String(a.id); });
  var views = (a.artifacts || []).filter(function (x) { return x.kind === "geometry_view"; }).length;

  var html = '<div class="mb-4 flex items-start justify-between gap-3">'
    + '<div class="min-w-0"><h4 class="truncate text-base font-semibold text-slate-100">' + esc(a.name || "未命名资产") + '</h4>'
    + '<p class="mt-0.5 text-[10px] uppercase tracking-wider text-cyan-300/80">' + esc(assetHubKindLabel(a.kind))
    + (a.parent_asset_id ? " · 零件" : " · 主资产") + '</p></div>'
    + '<span class="shrink-0 rounded-md border px-2 py-0.5 text-[10px] ' + st[1] + '">' + esc(st[0]) + '</span></div>';

  html += '<p class="mb-4 text-[11px] leading-5 text-slate-400">'
    + (a.description ? esc(a.description) : '<span class="text-slate-600">暂无描述。描述会进提示词，建议回故事板补上形态、结构、材质与尺度。</span>') + '</p>';

  html += '<dl class="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">'
    + assetHubStat("参考图", (a.references || []).length + " 张")
    + assetHubStat("工程六视图", Math.min(views, 6) + " / 6")
    + assetHubStat("三维产物", (a.artifacts || []).length + " 个")
    + assetHubStat("零件", children.length + " 件")
    + '</dl>';

  html += '<div class="mb-4 flex flex-wrap items-center gap-2 border-t border-white/[0.08] pt-4">';
  if (inPool) {
    html += '<button data-hub-act="picklib" class="flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/[0.06]"><iconify-icon icon="lucide:images" width="14"></iconify-icon>从素材库选底图</button>';
    if (inPool.file) {
      html += '<button data-hub-act="ingest" class="flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-400/10 px-3 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-400/20"><iconify-icon icon="lucide:package-plus" width="14"></iconify-icon>入全局素材库</button>';
    }
    html += '<button data-hub-act="del" class="flex items-center gap-1.5 rounded-lg border border-red-400/25 bg-red-400/[0.08] px-3 py-2 text-xs font-semibold text-red-200 transition hover:bg-red-400/20"><iconify-icon icon="lucide:trash-2" width="14"></iconify-icon>删除这条资产</button>';
  } else if (did) {
    // 有回指的故事板资产 id，但当前画布的资产池里查不到它。
    // 这两种情况要分开说，不然用户会以为这条资产「不存在」，跑去三维台白找一遍。
    html += '<span class="text-[10px] leading-4 text-slate-600">这条对应故事板资产 <code>' + esc(did) + '</code>，'
      + '但当前故事板里没有它 —— 要么画布还没加载完，要么它已经从故事板删掉了。'
      + '选底图 / 入库 / 删除都得先在故事板里找到它，所以这里先不给按钮。</span>';
  } else {
    html += '<span class="text-[10px] leading-4 text-slate-600">这条还只在三维侧，没有对应的故事板资产，所以选底图 / 入库 / 删除都做不了'
      + (a.parent_asset_id ? '；零件也没有删除接口（后端 studio 服务没实现）。' : '。') + '</span>';
  }
  html += '</div>';

  if (children.length) {
    html += '<p class="mb-2 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">拆出来的零件 · ' + children.length + '</p>'
      + '<ul class="space-y-1">' + children.map(function (c) {
        var cs = assetHubStatusMeta(c.status);
        return '<li class="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.025] px-3 py-2">'
          + '<iconify-icon icon="lucide:component" width="13" class="shrink-0 text-amber-300"></iconify-icon>'
          + '<span class="min-w-0 flex-1 truncate text-[11px] text-slate-300">' + esc(c.name || "未命名零件") + '</span>'
          + '<span class="shrink-0 rounded-md border px-1.5 py-0.5 text-[9px] ' + cs[1] + '">' + esc(cs[0]) + '</span></li>';
      }).join("") + '</ul>';
  } else if (!a.parent_asset_id) {
    html += '<p class="text-[10px] leading-4 text-slate-600">这条主资产下面还没有零件。零件来自三维资产生产台的「导入白模并拆件」，拆出来的每一件都会挂在这里。</p>';
  }

  host.innerHTML = html;
}

function assetHubStat(label, value) {
  return '<div class="rounded-lg border border-white/[0.08] bg-white/[0.025] px-3 py-2">'
    + '<dt class="text-[9px] uppercase tracking-wider text-slate-500">' + esc(label) + '</dt>'
    + '<dd class="mt-0.5 text-xs font-semibold text-slate-200">' + esc(value) + '</dd></div>';
}

// ---- 全局素材库页签 ----

async function loadAssetHubLibrary(q) {
  assetHub.libLoading = true;
  assetHub.libError = "";
  renderAssetHubLibrary();
  try {
    var r = q ? await api("/api/assets/search?q=" + encodeURIComponent(q)) : await api("/api/assets");
    if (!r.ok) assetHub.libError = r.error || "读取素材库失败";
    else assetHub.libList = r.assets || [];
    // tagsMap 是两处共用的（老素材库面板也读它），这里顺手刷新一下
    var rt = await api("/api/assets/tags");
    if (rt && rt.ok) tagsMap = rt.tags || {};
  } catch (e) { assetHub.libError = e.message; }
  assetHub.libLoading = false;
  renderAssetHubLibrary();
  renderAssetHubTags();   // 它顺带更新左栏的标签计数与副标题
}

// 老素材库面板的流程（上传 / 删除 / 打标签 / 搜索）最后都汇到 renderAssets，
// 那个函数里会调这个，让统一面板的网格跟着更新，不用在每个调用点各补一次。
//
// 用延时代替直接重画：一是 renderAssets 在一轮操作里会被调两次（loadAssets 和
// loadAssetsTags 各一次），二是这样能保住页签里已有的关键词筛选，不会被未筛选的
// 列表覆盖掉，标签也跟着一起刷新。
var assetHubLibSyncTimer = null;
function renderAssetHubLibraryIfNeeded() {
  if (!assetHub || !assetHub.open || assetHub.tab !== "library") return;
  clearTimeout(assetHubLibSyncTimer);
  assetHubLibSyncTimer = setTimeout(function () {
    if (assetHub.open && assetHub.tab === "library") loadAssetHubLibrary(assetHub.libQuery || "");
  }, 120);
}

function renderAssetHubLibrary() {
  var grid = $("assetHubLibraryGrid");
  var empty = $("assetHubLibraryEmpty");
  var count = $("assetHubLibraryCount");
  if (!grid || !empty || !count) return;
  grid.innerHTML = "";
  if (assetHub.libLoading) { count.textContent = "正在读素材库…"; empty.classList.add("hidden"); return; }
  if (assetHub.libError) {
    count.textContent = "";
    empty.classList.remove("hidden");
    empty.innerHTML = '<iconify-icon icon="lucide:triangle-alert" width="30"></iconify-icon>'
      + '<p class="text-sm text-red-300/80">读不到全局素材库</p>'
      + '<p class="max-w-md break-words text-center text-[10px] text-slate-600">' + esc(assetHub.libError) + '</p>';
    return;
  }
  count.textContent = assetHub.libList.length
    ? assetHub.libList.length + " 个素材" + (assetHub.libQuery ? "（筛选：" + assetHub.libQuery + "）" : "")
    : "";
  empty.classList.toggle("hidden", !!assetHub.libList.length);
  if (!assetHub.libList.length) {
    empty.innerHTML = '<iconify-icon icon="lucide:folder-open" width="36"></iconify-icon>'
      + '<p class="text-sm">' + (assetHub.libQuery ? "没有匹配「" + esc(assetHub.libQuery) + "」的素材" : "全局素材库还是空的，点「上传素材」添加") + '</p>';
    return;
  }
  // 卡片直接复用老素材库那一套（含缩略图、标签、下载、删除），不另写一份
  assetHub.libList.forEach(function (a) {
    var div = document.createElement("div");
    div.innerHTML = assetCardHTML(a);
    if (div.firstElementChild) grid.appendChild(div.firstElementChild);
  });
}

// 标签串的真实格式（见 app.py:3622 的打标签提示词）是「描述||标签1,标签2」，
// 分隔符跟后端 _TAG_SPLIT 保持一致，免得同一串字两边切出来不一样。
// 左栏要的是一份能点的标签清单，不是「一条素材一行」—— 后者十几个文件就会刷满一屏，
// 而且每条都是又长又像的整串，根本选不中。
var ASSET_HUB_TAG_SPLIT = /[,，|。:：;；\/\s]+/;

function assetHubTagFacets() {
  var map = tagsMap || {};
  var counts = {};
  Object.keys(map).forEach(function (path) {
    var text = String(map[path] || "");
    if (!text) return;
    var bar = text.lastIndexOf("||");
    if (bar >= 0) text = text.slice(bar + 2);   // || 前面是描述，不是标签
    var seen = {};
    text.split(ASSET_HUB_TAG_SPLIT).forEach(function (t) {
      t = t.trim();
      // 超过 16 字的多半是描述碎片（打标签是自由文本，不保证一定守格式），扔掉
      if (!t || t.length > 16 || seen[t]) return;
      seen[t] = 1;
      counts[t] = (counts[t] || 0) + 1;
    });
  });
  return Object.keys(counts)
    .map(function (t) { return { tag: t, n: counts[t] }; })
    .sort(function (a, b) { return b.n - a.n || a.tag.localeCompare(b.tag, "zh"); });
}

function renderAssetHubTags() {
  var host = $("assetHubTags");
  if (!host) return;
  var facets = assetHubTagFacets();
  if (!facets.length) {
    host.innerHTML = '<p class="p-3 text-center text-[11px] leading-5 text-slate-600">还没有打过标签。'
      + '素材卡上点「AI 打标签」或手动打标签，这里就会出现可用标签，点一下按它筛选。</p>';
    return;
  }
  host.innerHTML = facets.map(function (f) {
    var on = assetHub.libQuery === f.tag;
    return '<button data-hub-tag="' + esc(f.tag) + '" title="按「' + esc(f.tag) + '」筛选，' + f.n + ' 条素材用到它（再点一下取消）"'
      + ' class="flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition '
      + (on ? "border-cyan-400/30 bg-cyan-400/10 text-cyan-100"
            : "border-transparent text-slate-400 hover:border-white/10 hover:bg-white/[0.035] hover:text-slate-200") + '">'
      + '<span class="min-w-0 flex-1 truncate">' + esc(f.tag) + '</span>'
      + '<span class="shrink-0 rounded-full bg-white/[0.06] px-1.5 text-[9px] text-slate-500">' + f.n + '</span></button>';
  }).join("");
  // 左栏这块的计数说的是「有多少个不同标签」，不是素材条数 —— 素材条数在原名和副标题里说
  if (assetHub.tab === "library") {
    $("assetHubTreeCount").textContent = String(facets.length);
    $("assetHubTreeSubtitle").textContent = "素材库的标签 · 共 " + assetHub.libList.length + " 条素材";
  }
}

// ---- 知识图谱 / 三维资产两个页签 ----
//
// 知识图谱真的搬进来了，但给它单独一套容器和实例：容器 #assetHubGraphCanvas、实例 assetHubCy。
// 老弹窗的 #graphCanvas 和全局 cy 一行没动，两边同时开着也不会互相 destroy。
// 这里只读（点节点看详情）；增删改节点仍然回老弹窗，一个图谱编辑器不该有两份实现。
// 三维资产这批仍只给入口，整体内嵌留到第三批（那边有任务轮询，搬 DOM 容易打断定时器）。

var assetHubGraph = {
  mode: "script",            // script | assets
  loading: false,
  loaded: false,
  scriptError: "",
  assetsError: "",
  script: { nodes: [], edges: [] },
  assets: { nodes: [], edges: [] },
  selectedId: ""
};
var assetHubCy = null;

var ASSET_HUB_SCRIPT_COLORS = { "景别": "#6d5cff", "运镜": "#22d3ee", "风格": "#f472b6", "结构": "#fbbf24" };
var ASSET_HUB_ASSET_COLORS = { asset: "#6d5cff", tag: "#f59e0b", kg: "#22d3ee" };

function assetHubGraphData() {
  return assetHubGraph.mode === "assets" ? assetHubGraph.assets : assetHubGraph.script;
}
function assetHubGraphError() {
  return assetHubGraph.mode === "assets" ? assetHubGraph.assetsError : assetHubGraph.scriptError;
}
function assetHubGraphColor(n) {
  if (assetHubGraph.mode === "assets") return ASSET_HUB_ASSET_COLORS[n.type] || "#6d5cff";
  return ASSET_HUB_SCRIPT_COLORS[n.type] || "#6d5cff";
}
function assetHubGraphTypeLabel(n) {
  if (assetHubGraph.mode === "assets") return n.type === "tag" ? "标签" : n.type === "kg" ? "图谱节点" : "素材";
  return n.type || "节点";
}
function assetHubGraphNode(id) {
  var key = String(id || "");
  var nodes = assetHubGraphData().nodes || [];
  for (var i = 0; i < nodes.length; i++) if (String(nodes[i].id) === key) return nodes[i];
  return null;
}

async function loadAssetHubGraph(force) {
  if (assetHubGraph.loading) return;
  if (assetHubGraph.loaded && !force) { renderAssetHubGraph(); return; }
  assetHubGraph.loading = true;
  renderAssetHubGraph();
  try {
    var r = await api("/api/knowledge");
    if (r.ok) { assetHubGraph.script = r.graph || { nodes: [], edges: [] }; assetHubGraph.scriptError = ""; }
    else assetHubGraph.scriptError = r.error || "读不到剧本图谱";
  } catch (e) { assetHubGraph.scriptError = e.message; }
  try {
    var r2 = await api("/api/assets/graph");
    if (r2.ok) { assetHubGraph.assets = r2.graph || { nodes: [], edges: [] }; assetHubGraph.assetsError = ""; }
    else assetHubGraph.assetsError = r2.error || "读不到素材图谱";
  } catch (e) { assetHubGraph.assetsError = e.message; }
  assetHubGraph.loading = false;
  assetHubGraph.loaded = true;
  renderAssetHubNavHelp("graph");
  renderAssetHubGraph();
  if (assetHub.tab === "graph") $("assetHubTreeCount").textContent = String(assetHubGraphData().nodes.length);
}

function setAssetHubGraphMode(mode) {
  if (assetHubGraph.mode === mode) return;
  assetHubGraph.mode = mode;
  assetHubGraph.selectedId = "";
  renderAssetHubNavHelp("graph");
  renderAssetHubGraph();
  if (assetHub.tab === "graph") $("assetHubTreeCount").textContent = String(assetHubGraphData().nodes.length);
}

function renderAssetHubGraph() {
  var host = $("assetHubPaneGraph");
  if (!host) return;
  var mode = assetHubGraph.mode;
  var d = assetHubGraphData();
  var err = assetHubGraphError();
  var count = assetHubGraph.loading ? "正在读取…" : (d.nodes.length + " 节点 · " + d.edges.length + " 关系");
  function modeBtn(m, label, icon) {
    var on = m === mode;
    return '<button data-hub-gmode="' + m + '" class="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[11px] font-semibold transition '
      + (on ? "bg-cyan-400 text-[#08101c]" : "text-slate-400 hover:text-slate-200") + '">'
      + '<iconify-icon icon="lucide:' + icon + '" width="12"></iconify-icon>' + label + '</button>';
  }
  var overlay = "";
  if (!assetHubGraph.loading && err) {
    overlay = '<div class="absolute inset-0 grid place-items-center p-6 text-center">'
      + '<div><p class="text-xs text-red-300/80">读不到' + (mode === "assets" ? "素材" : "剧本") + '图谱</p>'
      + '<p class="mt-1 max-w-sm break-words text-[10px] leading-4 text-slate-600">' + esc(err) + '</p>'
      + '<button data-hub-act="graphrefresh" class="mt-3 rounded-lg border border-white/10 px-2.5 py-1.5 text-[11px] text-slate-300 transition hover:bg-white/[0.06]">重试</button></div></div>';
  } else if (!assetHubGraph.loading && !d.nodes.length) {
    overlay = '<div class="absolute inset-0 grid place-items-center p-6 text-center">'
      + '<div><iconify-icon icon="lucide:network" width="26" class="text-slate-600"></iconify-icon>'
      + '<p class="mt-2 text-xs text-slate-500">'
      + (mode === "assets" ? "还没有素材图谱。上传素材并打标签后，这里会出现节点。"
                           : "剧本图谱还是空的。在完整面板里加节点，这里会同步显示。")
      + '</p></div></div>';
  }
  host.innerHTML =
    '<div class="mb-3 flex flex-wrap items-center justify-between gap-2">'
    + '<div class="flex items-center rounded-lg border border-white/10 bg-black/25 p-0.5">'
    + modeBtn("script", "剧本图谱", "file-text") + modeBtn("assets", "素材图谱", "images")
    + '</div>'
    + '<span class="text-[11px] text-slate-500">' + count + '</span>'
    + '</div>'
    + '<div class="grid gap-3 lg:grid-cols-[minmax(0,1fr)_264px]">'
    + '<div class="relative h-[52vh] min-h-[320px] overflow-hidden rounded-xl border border-white/[0.08] bg-black/40">'
    + '<div id="assetHubGraphCanvas" class="h-full w-full"></div>' + overlay + '</div>'
    + '<div id="assetHubGraphDetail" class="overflow-y-auto rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5 text-[11px] leading-5 text-slate-400 lg:h-[52vh]"></div>'
    + '</div>'
    + '<p class="mt-3 text-[10px] leading-4 text-slate-600">只读视图：拖动平移、滚轮缩放、点节点看详情。'
    + '增删改节点在右上角「完整知识图谱面板」里做，两边共用同一份数据。</p>';
  drawAssetHubGraph();
  renderAssetHubGraphDetail();
}

function drawAssetHubGraph() {
  var box = $("assetHubGraphCanvas");
  if (!box || !window.cytoscape) return;
  if (assetHubCy) { assetHubCy.destroy(); assetHubCy = null; }
  var d = assetHubGraphData();
  if (!d.nodes.length) return;
  var ids = {};
  var elements = [];
  d.nodes.forEach(function (n) { ids[String(n.id)] = 1; });
  d.nodes.forEach(function (n) {
    var label = String(n.label || n.path || n.id);
    elements.push({ data: { id: String(n.id), label: label.length > 24 ? label.slice(0, 23) + "…" : label, color: assetHubGraphColor(n) } });
  });
  d.edges.forEach(function (e, i) {
    // 悬空边会让 cytoscape 直接抛错，先按节点表过滤掉
    if (!e.from || !e.to || !ids[String(e.from)] || !ids[String(e.to)]) return;
    elements.push({ data: { id: "ge" + i, source: String(e.from), target: String(e.to), label: e.relation || "" } });
  });
  assetHubCy = window.cytoscape({
    container: box,
    elements: elements,
    style: [
      { selector: "node", style: {
        "background-color": "data(color)", "background-opacity": 0.9,
        "label": "data(label)", "color": "#cbd5e1", "font-size": 9,
        "text-valign": "bottom", "text-margin-y": 4, "text-wrap": "wrap", "text-max-width": 68,
        "width": 24, "height": 24, "border-width": 1, "border-color": "#0b0f18" } },
      { selector: "node:selected", style: { "border-width": 2.5, "border-color": "#22d3ee" } },
      // 素材图谱有上百条边，关系文字挂上去就糊成一片，选中再显示
      { selector: "edge", style: {
        "width": 1, "line-color": "#2b3346", "target-arrow-color": "#3d4761",
        "target-arrow-shape": "triangle", "arrow-scale": 0.7, "curve-style": "bezier", "opacity": 0.75 } },
      { selector: "edge:selected", style: {
        "width": 2, "line-color": "#22d3ee", "target-arrow-color": "#22d3ee", "opacity": 1,
        "label": "data(label)", "font-size": 8, "color": "#a5f3fc",
        "text-background-color": "#0b0f18", "text-background-opacity": 0.9, "text-background-padding": "2px" } }
    ],
    layout: { name: "cose", animate: false, padding: 26, nodeRepulsion: 9000, idealEdgeLength: 92, nodeOverlap: 8 },
    wheelSensitivity: 0.2, minZoom: 0.15, maxZoom: 3
  });
  assetHubCy.on("tap", "node", function (evt) {
    assetHubGraph.selectedId = evt.target.id();
    renderAssetHubGraphDetail();
  });
  assetHubCy.on("tap", function (evt) {
    if (evt.target !== assetHubCy) return;
    assetHubGraph.selectedId = "";
    assetHubCy.$(":selected").unselect();
    renderAssetHubGraphDetail();
  });
  // 从隐藏页签切回来时容器可能还是 0 尺寸，下一帧补一次测量
  requestAnimationFrame(function () {
    if (!assetHubCy) return;
    assetHubCy.resize();
    assetHubCy.fit(undefined, 26);
  });
}

function renderAssetHubGraphDetail() {
  var host = $("assetHubGraphDetail");
  if (!host) return;
  var n = assetHubGraphNode(assetHubGraph.selectedId);
  if (!n) {
    host.innerHTML = '<p class="text-slate-500">点图谱里的任意节点看详情。</p>'
      + '<p class="mt-2 text-[10px] leading-4 text-slate-600">拖动空白处平移，滚轮缩放。点边可以看两个节点之间的关系。</p>';
    return;
  }
  var d = assetHubGraphData();
  var color = assetHubGraphColor(n);
  var edges = d.edges.filter(function (e) { return String(e.from) === String(n.id) || String(e.to) === String(n.id); });
  function chip(text, cls) {
    return '<span class="rounded-md border px-1.5 py-0.5 text-[10px] ' + cls + '">' + esc(text) + '</span>';
  }
  var html = '<div class="flex items-center gap-1.5">'
    + '<span class="h-2 w-2 shrink-0 rounded-full" style="background:' + color + '"></span>'
    + '<span class="truncate text-[10px] text-slate-500">' + esc(assetHubGraphTypeLabel(n)) + '</span></div>'
    + '<p class="mt-1.5 break-words text-xs font-semibold text-slate-200">' + esc(n.label || n.path || n.id) + '</p>';
  if (n.path) html += '<p class="mt-1 break-all text-[10px] text-slate-500">' + esc(n.path) + '</p>';
  if (n.text) html += '<p class="mt-2 text-slate-400">' + esc(n.text) + '</p>';
  if (n.keywords && n.keywords.length) {
    html += '<div class="mt-2 flex flex-wrap gap-1">'
      + n.keywords.map(function (k) { return chip(k, "border-slate-400/25 bg-white/[0.04] text-slate-300"); }).join("")
      + '</div>';
  }
  if (edges.length) {
    html += '<p class="mt-3 text-[10px] font-semibold uppercase tracking-wider text-slate-600">关系 · ' + edges.length + '</p>'
      + '<ul class="mt-1 space-y-1">'
      + edges.slice(0, 14).map(function (e) {
          var out = String(e.from) === String(n.id);
          var other = out ? assetHubGraphNode(e.to) : assetHubGraphNode(e.from);
          var otherLabel = other ? (other.label || other.path || other.id) : (out ? e.to : e.from);
          return '<li class="flex items-start gap-1 text-[10px] leading-4 text-slate-500">'
            + '<span class="shrink-0 text-slate-600">' + (out ? "→" : "←") + '</span>'
            + '<span class="min-w-0"><span class="break-words text-slate-300">' + esc(otherLabel) + '</span>'
            + (e.relation ? ' <span class="text-slate-600">' + esc(e.relation) + '</span>' : "") + '</span></li>';
        }).join("")
      + '</ul>'
      + (edges.length > 14 ? '<p class="mt-1 text-[10px] text-slate-600">还有 ' + (edges.length - 14) + ' 条没列出</p>' : "");
  }
  html += '<p class="mt-3 break-all text-[10px] text-slate-600">id: ' + esc(n.id) + '</p>';
  host.innerHTML = html;
}

function renderAssetHubNavHelp(tab) {
  var host = $("assetHubNavHelp");
  if (!host) return;
  if (tab === "graph") {
    var d = assetHubGraphData();
    var byType = {};
    (d.nodes || []).forEach(function (n) { byType[n.type || "其他"] = (byType[n.type || "其他"] || 0) + 1; });
    var rows = Object.keys(byType).sort(function (a, b) { return byType[b] - byType[a]; }).map(function (t) {
      var color = assetHubGraph.mode === "assets" ? (ASSET_HUB_ASSET_COLORS[t] || "#6d5cff") : (ASSET_HUB_SCRIPT_COLORS[t] || "#6d5cff");
      return '<div class="flex items-center gap-2 rounded-lg px-2 py-1.5">'
        + '<span class="h-2 w-2 shrink-0 rounded-full" style="background:' + color + '"></span>'
        + '<span class="min-w-0 flex-1 truncate text-slate-300">' + esc(t) + '</span>'
        + '<span class="shrink-0 text-[10px] text-slate-500">' + byType[t] + '</span></div>';
    }).join("");
    host.innerHTML = '<p class="text-[10px] font-bold uppercase tracking-[0.16em] text-cyan-300/70">Graph legend</p>'
      + '<p class="mt-1 text-xs text-slate-400">' + (assetHubGraph.mode === "assets" ? "素材图谱 · 节点类型" : "剧本图谱 · 节点类型") + '</p>'
      + '<div class="mt-3 space-y-0.5">' + (rows || '<p class="px-2 py-1.5 text-slate-600">还没有节点。</p>') + '</div>'
      + '<p class="mt-4 border-t border-white/[0.06] pt-3 text-[10px] leading-4 text-slate-600">'
      + '数据来自 ' + (assetHubGraph.mode === "assets" ? "/api/assets/graph（后端读 Neo4j）" : "/api/knowledge（剧本图谱）")
      + '。这里只读，编辑请开完整面板。</p>';
    return;
  }
  host.innerHTML = '<p class="font-semibold text-slate-400">三维资产</p>'
    + '<p class="mt-2">白模、工程六视图、渲染基准图、深度图、剖面、零件确认这些逻辑全在 '
    + '<code class="text-slate-500">studio3d.js</code> 里，所有 DOM id 都硬编码成 <code class="text-slate-500">studio3d*</code>。</p>'
    + '<p class="mt-2">这批只把入口收到这里：点右边「三维资产生产台」开原来的完整面板。整体内嵌放第三批，避免打断它的任务轮询。</p>';
}

function renderAssetHubPlaceholder(tab) {
  if (tab === "graph") { renderAssetHubGraph(); return; }
  var host = $("assetHubPaneThree");
  if (!host) return;
  var mains = assetHub.raw.filter(function (a) { return !a.parent_asset_id; }).length;
  var parts = assetHub.raw.filter(function (a) { return !!a.parent_asset_id; }).length;
  var stats = assetHub.raw.length
    ? '<dl class="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">'
      + assetHubStat("主资产", mains + " 条")
      + assetHubStat("零件", parts + " 件")
      + assetHubStat("合计", assetHub.raw.length + " 条")
      + '</dl>'
    : '<p class="mb-4 text-[11px] leading-5 text-slate-500">还没读项目资产，所以这里没有统计数字。点下面的「读取项目资产」拿一次真实数据（会触发一次导演台 → 三维的同步）。</p>';
  host.innerHTML = '<div class="max-w-3xl rounded-xl border border-white/[0.08] bg-white/[0.025] p-5">'
    + '<div class="mb-2 flex items-center gap-2"><iconify-icon icon="lucide:box" width="16" class="text-cyan-300"></iconify-icon>'
    + '<p class="text-sm font-semibold text-slate-200">三维资产</p></div>'
    + stats
    + '<p class="text-[11px] leading-5 text-slate-500">白模、六视图、基准图、深度图、剖面、零件确认都在「三维资产生产台」里，本批只把入口收到这里。'
    + '整体内嵌放第三批 —— 那个面板里有任务轮询和文件上传，搬 DOM 容易打断定时器。</p>'
    + '<div class="mt-4 flex flex-wrap gap-2">'
    + '<button data-hub-act="studio3d" class="flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-400/10 px-3 py-2 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-400/20">'
    + '<iconify-icon icon="lucide:external-link" width="14"></iconify-icon>打开三维资产生产台</button>'
    + '<button data-hub-act="loadproject" class="flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/[0.06]">'
    + '<iconify-icon icon="lucide:refresh-cw" width="14"></iconify-icon>读取项目资产</button></div></div>';
}

// ---- 动作派发 ----

async function runAssetHubAction(act) {
  var a = assetHubFind(assetHub.selectedId);
  var did = assetHubDirectorId(a);

  if (act === "studio3d") {
    closeAssetHub();   // 旧弹窗在 DOM 里排在统一面板前面，不收起来会被压在底下
    if (window.DirectorAssetStudio) window.DirectorAssetStudio.open(currentProjectId || "", did || "");
    else toast("studio3d.js 没加载出来，三维资产生产台打不开", "err", 6000);
    return;
  }
  if (act === "openlibrary") { closeAssetHub(); openAssetLibraryPanel(); return; }
  if (act === "graphrefresh") { loadAssetHubGraph(true); return; }
  if (act === "opengraph") {
    closeAssetHub();
    $("graphPanel").classList.remove("hidden");
    loadGraph();
    return;
  }
  if (act === "upload") { uploadAsset(); return; }
  if (act === "loadproject") { await loadAssetHubProject(); if (assetHub.tab === "three") renderAssetHubPlaceholder("three"); return; }

  if (act === "picklib") {
    if (!did) { toast("这条资产还没有对应的故事板资产，选不了底图", "err", 6000); return; }
    closeAssetHub();
    openAssetLibraryPicker(did);
    return;
  }
  if (act === "ingest") {
    if (!did) { toast("这条资产还没有对应的故事板资产", "err", 6000); return; }
    await ingestAssets([did]);
    return;
  }
  if (act === "del") {
    if (!did) { toast("三维侧没有删除接口，这条删不了", "err", 6000); return; }
    await deleteAsset(did);          // 这个函数自带二次确认
    assetHub.selectedId = "";
    await loadAssetHubProject();
    return;
  }
}

// 统一面板上的点击全部走这一个委托：页签、关背景、动作按钮、选节点、点标签、素材卡
$("assetHubPanel").addEventListener("click", function (e) {
  var tabBtn = e.target.closest("[data-hub-tab]");
  if (tabBtn) { setAssetHubTab(tabBtn.getAttribute("data-hub-tab")); return; }
  if (e.target.closest("[data-hub-close]")) { closeAssetHub(); return; }

  var gmode = e.target.closest("[data-hub-gmode]");
  if (gmode) { setAssetHubGraphMode(gmode.getAttribute("data-hub-gmode")); return; }

  var act = e.target.closest("[data-hub-act]");
  if (act) { runAssetHubAction(act.getAttribute("data-hub-act")); return; }

  var node = e.target.closest("[data-hub-asset]");
  if (node) {
    assetHub.selectedId = node.getAttribute("data-hub-asset");
    renderAssetHubTree();
    renderAssetHubDetail();
    return;
  }

  var tag = e.target.closest("[data-hub-tag]");
  if (tag) {
    var t = tag.getAttribute("data-hub-tag") || "";
    assetHub.libQuery = assetHub.libQuery === t ? "" : t;   // 再点一下取消筛选
    $("assetHubSearch").value = assetHub.libQuery;
    loadAssetHubLibrary(assetHub.libQuery);
    return;
  }

  // 素材卡（缩略图 / 打标签 / 下载 / 删除）复用老素材库那套 data-action，动作名一样，
  // 所以处理逻辑直接照搬，只是挂在新的容器上
  var card = e.target.closest(".asset-card");
  var libAct = e.target.closest("[data-action]");
  if (card && libAct) {
    var name = libAct.getAttribute("data-action");
    if (name === "asset-pick") pickLibraryAsset(card.getAttribute("data-path"));
    else if (name === "asset-del") deleteLibraryAsset(card.getAttribute("data-path"));
    else if (name === "asset-tag") tagAsset(card.getAttribute("data-path"));
    else if (name === "asset-tag-manual") manualTagAsset(card.getAttribute("data-path"));
  }
});

$("assetHubClose").addEventListener("click", closeAssetHub);

// 面板宽度随窗口变，cytoscape 不会自己重算容器尺寸
window.addEventListener("resize", function () {
  if (assetHubCy && assetHub.open && assetHub.tab === "graph") assetHubCy.resize();
});
$("assetHubRefresh").addEventListener("click", function () {
  if (assetHub.tab === "project") loadAssetHubProject();
  else if (assetHub.tab === "library") loadAssetHubLibrary(assetHub.libQuery || "");
  else if (assetHub.tab === "graph") loadAssetHubGraph(true);
  else { renderAssetHubNavHelp(assetHub.tab); renderAssetHubPlaceholder(assetHub.tab); renderAssetHubActions(); }
});
// 项目资产页签是边打边筛（数据已经在手上）；素材库页签回车才发请求
$("assetHubSearch").addEventListener("input", function () {
  if (assetHub.tab !== "project") return;
  assetHub.filter = this.value;
  renderAssetHubTree();
});
$("assetHubSearch").addEventListener("keydown", function (e) {
  if (e.key !== "Enter" || assetHub.tab !== "library") return;
  assetHub.libQuery = this.value.trim();
  loadAssetHubLibrary(assetHub.libQuery);
});

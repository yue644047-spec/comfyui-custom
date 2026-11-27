# 代码审查报告 — gstack-preflight / 任务 #1

审查人：gstack-product-reviewer
审查对象：`D:/app/comfyui` 上线前全检（引擎层未提交改动 + 产品后端层 + 删除项断链）
基线：上游唯一提交 `5bdcb5f`；`web/` 为独立子仓库（最后提交 9-26）

---

## 0. 先纠正 brief 里的两处事实偏差

这两点会直接影响后续队友的严重度判断，先摆出来：

**0.1 `app/**` 与 `api_server/**` 不是"未跟踪的新代码"，是上游 tracked 代码。**

```
$ git ls-files app/ | wc -l          → 36
$ git ls-files api_server/ | wc -l   → 8
$ git status --short app/ api_server/
 M app/assets/api/routes.py
 M app/database/db.py
 M app/database/models.py
 D api_server/utils/file_operations.py
```

`app/assets/**` 是 ComfyUI 0.34 自带的素材系统（文件头注释自己写着
"The assets system is not yet fully implemented, do not rely on the code in /app/assets remaining the same"）。
`api_server/routes/internal/` 被 `server.py:59` 导入、`server.py:1258` 挂到 `/internal` 子应用。
所以这一层的审查口径应当是**"改上游代码有没有破坏上游契约"**，而不是"自研代码质量"。
下文 #11 就是按这个口径给出的发现。

**0.2 `api_server/services/terminal_service.py` 名字吓人，但不是命令执行。**
读完 60 行：只做终端**尺寸探测**（`os.get_terminal_size` / `shutil.get_terminal_size`）和
日志条目往 websocket 推。没有 `subprocess`、没有 `os.system`。不构成 RCE 面。

---

## 1. 审查范围与覆盖情况

### 1.1 已读（全部逐行）

| 范围 | 文件 | 规模 |
|---|---|---|
| 引擎层 diff | 18 文件全量 diff | 617+/171−，diff 1162 行，全文读完 |
| 新增模型 | `comfy/ldm/qwen_image21/model.py` | 385 行，逐行 |
| 新增 TE | `comfy/text_encoders/qwen_image21.py` | 89 行，逐行 |
| 改动节点 | `comfy_extras/nodes_model_patch.py` 新增段 :229-260 / :288-311 / :596-729 | 逐行 |
| 改动节点 | `comfy_extras/nodes_qwen.py` 新增段 :109-210 | 逐行 |
| 加载路径 | `comfy/sd.py:355-470`、`:800-870`、`:1120-1180` | 逐行 |
| 检测 | `comfy/model_detection.py:940-975` | 逐行 |
| Latent | `comfy/latent_formats.py:929-984` | 逐行 |
| LoRA | `comfy/lora.py:187-345` | 逐行 |
| VAE | `comfy/ldm/wan/vae2_2.py` 全量 | 逐行 |
| 缓存 | `comfy/ldm/wan/model_animate2.py:112-230` | 逐行 |
| Server | `server.py:620-680`、`:1069-1240`、`:1255-1320` | 逐行 |
| 产品层 | `app/assets/api/routes.py:1-110`、`:303-360`、`web/app.py:2962-2995`、`:6540-6590` | 逐行 |

### 1.2 运行时验证（用 `python_embeded/python.exe`，非 `.venv`）

| 验证项 | 方法 | 结果 |
|---|---|---|
| 新增模块可导入 | `import comfy.ldm.qwen_image21.model` | ✅ 无循环导入 |
| comfy_kitchen API | `ck.rms_rope` / `ck.adaln` / `ck.linear_input_act` | ✅ 均存在，签名匹配 |
| DiT 前向 | 微型配置 + refs + image_slots | ✅ 输出 `(1,8,4,4)` 正确 |
| `strip_apply` 数值 | strip vs 不 strip 全 VAE encode/decode | ✅ 最大误差 6.9e-08 / 3.7e-08 |
| Qwen2.1 VAE 判别 | 读真实 safetensors header | ✅ 命中新分支 |
| Qwen2.1 检测签名 | 读 `qwen_image_2.1_int8_convrot` header | ✅ 5 键全中，参数全对 |
| Fun ControlNet 块数 | 读真实 controlnet header | ✅ 16 块，与基座 32 块整除 |
| `_MaybePauseMalloc` | 真实导入顺序 | ✅ 可用（但见 #2） |
| `clone()` 是否泄漏 options | `deepcopy_list_dict` 实测 | ✅ 不泄漏 |

### 1.3 未看及原因

| 未看 | 原因 |
|---|---|
| `web/app.py` 其余 8000+ 行 | 8244 行，超出本次"引擎层+产品后端层"边界；只看了与 assets 契约相关的 30 行 |
| `web/static/app.js` 其余 6000+ 行 | 同上，只看了 `api()`/`loadAssets()`/`renderAssets()` 调用链 |
| `comfy/ldm/qwen_image21/model.py` 的 RoPE 数学正确性 | 需要参考实现对齐，无上游代码可比对，无法判定 → 标「待确认」 |
| `_deploy/`、`comfyui/`、`comfyui_browser/`、`ComfyUI-16后…/` | 见 §1.4 |
| `app/assets/**` 其余 30+ 文件 | 上游代码，本次改动只碰了 `routes.py` 的 6 行删除 |

### 1.4 打包/探针目录是否被运行时引用

```
$ grep -rn "api_server\|comfyui_browser\|_deploy" server.py main.py nodes.py comfy/ comfy_extras/ app/ web/app.py
server.py:59:  from api_server.routes.internal.internal_routes import InternalRoutes   ← api_server 在用
（_deploy / comfyui / comfyui_browser / ComfyUI-16后… 零引用）
```

结论：`_deploy/`、`comfyui/`、`comfyui_browser/`、`_cnet_probe/`、`_backup_cnet_20261014/`、
`ComfyUI-16后全部代码改动-20261020/`、`chrome-win64/`、`neo4j-comfyui/` 均为**死目录**，
运行时不引用。但它们让 `git status` 有 70+ 条未跟踪项，**上线前必须进 `.gitignore` 或移出仓库**，
否则任何人执行 `git add -A` 都会把 7MB 的 mp4、一个 chrome 分发、一份完整 ComfyUI 副本提交进去。
这不是代码 bug，但它是**发布流程的阻塞项**（见 §4）。

---

## 2. 发现清单

共 **19 条**：🔴 0 / 🟠 3 / 🟡 11 / 🟢 5。其中 #1-#16 为独立审查所得，#17-#19 由安全侧交叉核查触发，**#17 经安全侧反驳后由 🟠 更正为 🟢**（见 §7.4）。

严重度：🔴 阻塞 / 🟠 高 / 🟡 中 / 🟢 低

| # | 严重度 | 类别 | 文件:行 | 问题 | 建议 | 证据 |
|---|---|---|---|---|---|---|
| 1 | 🟠 | 兼容性/静默行为变更 | `comfy/sd.py:384` | `pooled_dict.update(o[2])` 加在**全局 CLIP 路径**上。`encode_from_tokens_scheduled` 此前丢弃编码器返回的第 3 个元素（`extra`），现在合并进 conditioning。`nodes.py:77` 的 `CLIPTextEncode` 走的正是这条路径，所以**所有返回 3 元组的编码器**的 conditioning 载荷都变了。已确认会读 `attention_mask` 的下游：`model_base.py` 有 10+ 处 `extra_conds` 读 `kwargs.get("attention_mask")`。<br>**今日不可触发**：Qwen Image v1 / MageFlow / JoyImage 在本机都没有权重，MiniMax H3 返回 `{}`，Wan/SDXL 返回 2 元组。属**潜伏项**——见 §3.2。 | 这个改动**是新功能的必需机制**（`image_slots` 靠它到达 `extra_conds`），不能回退。但必须：①单独成 commit 并在描述里写明这条语义变更；②将来引入 v1 系权重时先做 A/B 出图回归。 | 24 个编码器 `return out, pooled, extra`；`encode_from_tokens`（非 scheduled）在 `sd.py:417-419` **早已**合并 `o[2]`，所以这是修不一致，不是引入不一致。`nodes.py:77: return (clip.encode_from_tokens_scheduled(tokens), )` |
| 2 | 🟠 | 隐式依赖/崩溃 | `comfy_extras/nodes_model_patch.py:601` | `getattr(comfy.model_prefetch, "pause_malloc_graph", None)`——本文件**从未 import `comfy.model_prefetch`**。实测单独 import 该模块时 `comfy` 上没有这个属性，`getattr` 会抛 `AttributeError`（不是返回 None）。生产上被掩盖，只因为 `comfy.sd` → `comfy.model_base:23` → `comfy.ldm.lightricks.av_model:20` 恰好先 import 了它。任何脱离完整启动链的调用（单测、工具脚本、custom node 直接 import）都会崩。 | 在文件头加 `import comfy.model_prefetch`。若确认钩子永远不存在，则整个 `_MaybePauseMalloc` 删掉（见 #3）。 | `$ python -c "import comfy_extras.nodes_model_patch as n; import comfy; print(hasattr(comfy,'model_prefetch'))"` → `False`；`$ python -c "import comfy.sd; import comfy; print(hasattr(comfy,'model_prefetch'))"` → `True` |
| 3 | 🟡 | 死代码 | `comfy_extras/nodes_model_patch.py:596-611`（3 处调用 :657/:724/:727） | `_MaybePauseMalloc` 整个类为一个**不存在的钩子**而写。`comfy/model_prefetch.py` 只导出 `cleanup_prefetched_modules` / `_drop_graph` / `cleanup_prefetch_queues` / `prefetch_queue_pop` / `make_prefetch_queue`，**没有 `pause_malloc_graph`**。注释自己也承认"本地的 comfy.model_prefetch 还没有 pause_malloc_graph"。三个 call site 全部在 `with _MaybePauseMalloc():` 里包了个空操作。 | AGENTS.md 明令 "Do not leave dead branches, unreachable code" 且把 "defensive branches without a real failure mode" 列为自动拒收。建议整体删除，`with` 块直接展开。 | `$ grep -n "^def \|^class " comfy/model_prefetch.py` → 5 个符号，无 `pause_malloc_graph` |
| 4 | 🟡 | 健壮性/崩溃 | `comfy_extras/nodes_model_patch.py:708` | `injection_layers = list(range(0, num_base, num_base // len(control_blocks)))`——`range` 产出个数可以**超过** `control_blocks` 数量，随后 `after_block`（:692）用 `injection_layers.index(block_index)` 当索引去取 `self.control_blocks[index]` → `IndexError`。反方向 `len(control_blocks) > num_base` 时 `step=0` → `ValueError`。 | `step = max(1, num_base // len(cb))`，然后 `injection_layers = list(range(0, num_base, step))[:len(cb)]`；或直接 `[(i * num_base) // len(cb) for i in range(len(cb))]`。 | 实测：base=32/ctrl=12 → 16 层但只有 12 块 → `control_blocks[12]` 越界；base=28/ctrl=8 → 10 层 8 块。**当前发货的 controlnet 是 16 块、基座 32 块，整除，所以今天不触发**——这是个潜伏 bug，换一个 controlnet 就炸。 |
| 5 | 🟡 | 架构边界 | `comfy/ldm/qwen_image21/model.py:15` | 图像 DiT 直接 `from comfy.ldm.wan.model_animate2 import PoseBranchCache`。同一 diff 里还专门改了 `model_animate2.py:117-118` 的 docstring 去提"Qwen-Image 2.1 also stores its prefix K/V in it"。等于把 Wan Animate 2 变成 Qwen 图像模型的**硬依赖**：`comfy/model_base.py:63` 无条件 import 本模块 → 每个 ComfyUI 进程启动都要拉起整条 Wan 模型栈。 | 把 `PoseBranchCache` 上提到中立位置（如 `comfy/cache_utils.py` 或 `comfy/model_management`），两个模型族各自 import。符合 AGENTS.md "Shared core modules should depend only on lower-level primitives"。 | `model.py:15`；`model_base.py:63: import comfy.ldm.qwen_image21.model` |
| 6 | 🟡 | 死代码/dtype | `comfy/ldm/qwen_image21/model.py:145-146` | `if x.dtype == torch.float16: x = x.clip(-65504, 65504)` 是**不可达分支**：`supported_models.py:2031` 写着 `supported_inference_dtypes = [torch.bfloat16, torch.float32]`，fp16 永远不会被选中。 | 删除。AGENTS.md：dtype workaround 属于执行层，不属于模型代码；且不可达代码必须清。 | `supported_models.py:2031` 与 `model.py:145` |
| 7 | 🟡 | 规范违规/性能 | `comfy/ldm/qwen_image21/model.py:213-218` | `prefix_cache_key` 把 shape/长度/slot 这些**纯元数据**打成 `torch.tensor(header)`，再 `torch.cat` 上整份 `context.float().flatten(1)` 和所有 ref latent，作为 cache key 交给 `torch.equal` 每步比对。AGENTS.md 明确禁止："Do not use tensors as general-purpose Python data structures… Sequence lengths, cumulative offsets, split indices… should be kept as Python ints/lists"。附带成本：每个采样步一次 O(context) 的 fp32 拷贝。 | header 部分用 `tuple(...)` 的 Python 值做 key 前缀；context/ref 用轻量指纹（`id()` + 长度，或一次性算好的 hash）。 | `model.py:216-218` |
| 8 | 🟡 | 静默降级 | `comfy/ldm/qwen_image21/model.py:298-303` | `slots = (image_slots + [txt.shape[1]]*len(ref))[:len(ref)]` 后按 `bounds` 切片，`n = end - start`，`if n > 0` 才追加——**非单调或非法 `image_slots` 会静默丢掉 prompt token**，不报错。 | 在切片前校验 `slots` 单调递增且 `<= txt.shape[1]`，不满足就抛清晰错误。AGENTS.md："Let unsupported… bad states fail with clear errors instead of silently producing lower quality output." | `model.py:298-319` |
| 9 | 🟡 | 安全/死分支 | `server.py:1074` | `folder_paths.get_public_user_directory("default") or folder_paths.get_user_directory()`。`get_public_user_directory` 只在 `user_id` 为空/非字符串或以 `__` 开头时返回 None（`folder_paths.py:212-216`），`"default"` 两者都不是 → **`or` 右支永远不可达**。而右支返回的是 `user_directory` **根目录**——同层还有 `users.json` 和所有其他用户目录，比 `default/` 宽一整层。一旦将来逻辑变动让左支返回 None，就会**静默**退化到根目录。 | 去掉 `or` 回退，`None` 时直接 404。常量文件名不需要兜底。 | `folder_paths.py:212-216`；安全侧 F-07 独立复核确认恒返回 `.../user/default` |
| 10 | 🟡 | 契约冲突 | `web/app.py:6549` vs `app/assets/api/routes.py:305` | **同一 URL `/api/assets` 存在两套互不兼容的返回形状**：<br>· 自研（9081）：`{"ok": true, "assets": [{name,path,size,mtime}]}`（`web/app.py:6549` → `list_assets()` :2962）<br>· 上游（8188，`--enable-assets`）：`{"assets":[…], "total", "has_more", "next_cursor"}`，**没有 `ok` 字段**（`routes.py:305-358`）<br>前端 `loadAssets()` 判 `if (!r.ok)` → 一旦指到 8188 必然弹"读取素材库失败"且素材库恒空。 | 二选一：①自研路径改名（如 `/api/studio/assets`，与既有 `/api/studio/*` 一致）；②或在 `web/app.py` 显式声明"这是覆盖上游 assets 语义"，并在上游 `routes.py` 顶部加注释。别让两个实现共用一个 URL 命名空间。 | `web/static/app.js:2199-2203`：`var r = await api("/api/assets"); if (!r.ok) { toast("读取素材库失败…`；`routes.py:355-358` 的 payload 无 `ok` |
| 11 | 🟡 | 资源耗尽（**GET 可跨站放大**） | `web/app.py:2976` | `list_assets()` **每次 GET 都做三件重活**：①`os.walk(ASSETS_DIR)` 全量遍历（`:2968`，在起线程**之前**同步执行）；②建一个 daemon 线程；③线程体内才判 30s 节流（`:2984`）。所以节流只省掉了 DB/Neo4j 那段，遍历和建线程**每次照做**。更关键：这是 **GET**，`<img src>` 就能触发且无需读响应 → 任意网页可跨站放大：`for(let i=0;i<5000;i++){new Image().src='http://127.0.0.1:9081/api/assets?t='+i}`。 | ①把节流判断提到 `list_assets()` 里再决定是否 `start()`；②遍历结果做短 TTL 缓存；③线程改模块级单例 worker。跨站面需配合 F-02 的 CSRF 缺口修复才能根治。 | `web/app.py:2968` 的 `os.walk` 在 `:2976` 起线程之前；`_sync_asset_stores` 的 `if now - _LAST_ASSET_SYNC < 30: return` 在线程体内。安全侧已据此升级为 F-17 🟡 |
| 12 | 🟡 | 魔法数字 | `comfy_extras/nodes_qwen.py:179`、`nodes_model_patch.py:304` | `torch.zeros([1, 64, latent_h // 16, latent_w // 16], …)` 硬编码 64 通道与 16 倍下采样；`control_in_dim=129` 硬编码（实际含义是 `2*latent_channels+1`）。AGENTS.md："Keep model-native latent layout handling inside the model or latent-format owner, not in helper nodes." | 用 `comfy.latent_formats.QwenImage21().latent_channels` / `.spacial_downscale_ratio`；`control_in_dim = 2 * latent_channels + 1`。 | `nodes_qwen.py:179`；`nodes_model_patch.py:304`。真实权重 `control_img_in.weight = [4096, 129]` 印证 129 = 64+1+64 |
| 13 | 🟢 | 导入风格 | `comfy_extras/nodes_model_patch.py:294`、`:753` | 函数内 `from comfy.ldm.qwen_image21.model import QwenImage21FunControl`。注释解释了原因（模块级 `import comfy.x` 会让 `comfy` 变局部名），理由成立，但根因是本文件用 `import comfy.xxx` 逐模块风格又来了个新模块。 | 在文件头加 `import comfy.ldm.qwen_image21.model`，函数里用全限定名。 | `nodes_model_patch.py:288-294` 的注释自述 |
| 14 | 🟢 | 魔法字符串 | `comfy/text_encoders/qwen_image21.py:49` | `token_weight_pairs["qwen3vl_8b"]` 与 `:15`/`:32` 的 `model_type="qwen3vl_8b"` 三处重复硬编码。改 model_type 就 KeyError。 | 提成模块级 `MODEL_TYPE = "qwen3vl_8b"`。 | 同文件 :15、:32、:49 |
| 15 | 🟢 | 缺测试 | `comfy/ldm/wan/vae2_2.py:121-144` | `strip_apply` 用模块级全局 `STRIP_ELEMS = 2**24` 按张量大小**静默切换数学路径**，而 `n<=1` 时直接 `return fn(x)`——意味着小图走的那条路永远测不到大图那条路。数值我已验证正确（见 §1.2），但没有任何单测锁住它。 | 加一个单测：同一输入分别 `STRIP_ELEMS=2**40` 和 `=1000`，断言 `allclose`。 | 我跑的验证：conv 差 2.4e-07，upsample 差 0.0，全 VAE decode 差 6.9e-08，encode 差 3.7e-08 |
| 16 | 🟢 | 状态所有权 | `comfy/model_base.py:2513-2516` | `current_patcher` getter 直接 `return self._current_patcher`，但 `__init__` 未初始化该字段。框架保证 setter 先跑（`model_patcher.py:1314-1315`、`:1441-1442` 成对调用），所以目前安全；任何在 patcher 之外读它的代码会 `AttributeError`。 | `QwenImage21.__init__` 里 `self._current_patcher = None`，与父类 `model_base.py:173` 的写法一致。 | `model_base.py:173` 父类有 `self.current_patcher: 'ModelPatcher' = None`，子类覆盖成 property 后丢了默认值 |

---

## 3. 兼容性影响评估（既有 89 个 blueprint + 58 个生产工作流）

### 3.1 结论先说

**没有任何既有节点契约被改动，89 个 blueprint 的节点图不会因节点名/输入名/返回 shape 变化而失效。**

依据：`nodes_model_patch.py` 与 `nodes_qwen.py` 的改动**全部是新增**——
`ModelPatchLoader.INPUT_TYPES` 未改（只加了一个 `elif` 分支），`QwenImageDiffsynthControlnet.INPUT_TYPES` 未改（只加了前置判断），
`nodes_qwen.py` 只加了两个新节点 + 注册。没有改任何 `RETURN_TYPES` / 输出槽位 / 输入名。

### 3.2 真实风险集中在三处

**风险 A（🟠，即 #1）：`sd.py:384` 改变了所有模型族的 conditioning 载荷。**
这条在**代码层面**是唯一会改变既有出图结果的改动。但按磁盘实况逐个族核对后，**今天的爆炸半径是 0**：

| 模型族 | 磁盘上有权重？ | 编码器是否返回非空 `extra` | 实际影响 |
|---|---|---|---|
| Qwen Image v1（含 Edit） | ❌ **没有**（`find models -iname "*.safetensors" \| grep -i qwen` 只有 2.1 系） | 有参考图时 `extra={"attention_mask":…}`（`qwen_image.py:81-83`，全 1 时 pop） | **今日无法触发**；一旦引入 v1 权重，出图会变 |
| MageFlow | ❌ 没有 | `mage_flow.py:78-80` 同上 | 无法触发 |
| JoyImage | ❌ 没有 | `joyimage.py:84` | 无法触发 |
| Qwen Image 2.1（3 个工作流） | ✅ 有 | `qwen_image21.py:72-76` 产出 `attention_mask` + `image_slots` | **这是新功能的必需机制**——不回退就是对的 |
| MiniMax H3（11 个工作流） | ✅ 有 | `minimax_music.py:99` 返回 `{}` | 无影响 |
| Wan 2.1/2.2（4 个工作流） | ✅ 有 | 编码器返回 2 元组 | 无影响 |
| SDXL / RealVisXL（10 个工作流） | ✅ 有 | `sd1_clip` 返回 2 元组 | 无影响 |
| ACE / gpt_oss / hydit / hidream… | ❌ 没有 | 各自返回 `extra` | 无法触发 |

→ **结论修正**：这条改动今天**不会**改变任何能跑起来的工作流的出图结果。
它仍然是 🟠，因为它是**潜伏项**：谁哪天往 `models/diffusion_models/` 丢一个 Qwen Image v1 或 MageFlow 权重，
出图会静默变化且没有任何提示、没有测试拦得住。所以真正要处理的不是"回滚"，而是**把它单独成 commit 并在 PR 描述里写明这条语义变更**（见 §4 P4），
这样将来二分回滚时能一眼定位。

**风险 B（已排除）：`comfy/sd.py:820-828` 新增的 Qwen2.1 VAE 分支抢走 Wan 2.2 VAE。**
判别式是 `wan22_layout and head.ndim==5 and head.shape[2]==1`，即**时间核宽度**。
用真实权重验证：

```
qwen_image_2.1_vae_bf16.safetensors:
  decoder.head.2.weight -> [4, 144, 1, 3, 3]   → shape[2]=1 → 命中新分支 ✅
  encoder.conv1.weight  -> [96, 4, 1, 3, 3]    → dim=96, in_ch=4=image_channels(4)*patch(1)²  ✅
  decoder.head.0.gamma  -> [144, 1, 1, 1]      → dec_dim=144 ✅
  output_channels=4 (RGBA) ✅
```
Wan 2.2 VAE 的时间核是 3，`shape[2]=3`，落到原来的 `elif wan22_layout` 分支，**行为不变**。

> ⚠️ **待确认**：本机 `models/vae/wan2.2_vae.safetensors` 是个 **62 字节的占位文件**
> （内容 `Placeholder: wei…`），无法用它实证。我无法排除"存在时间核=1 且非 Qwen2.1 的 Wan-2.2-layout VAE"这一情形。
> 建议 QA 用真实 `wan2.2_vae.safetensors` 跑一次 `VAELoader` 冒烟，确认 `latent_channels` 仍是 16 而非 64。
> 若拿不到该文件，退一步的加固写法是把判别条件换成显式的 `decoder.head.2.weight.shape[0] == 4`（RGBA）或
> `encoder.conv1.weight.shape[1] == 4`，语义更直接。

**风险 C（已排除）：`lora.py:329` 的 gate_up 拆分。**
- `sd = model.state_dict()`（`lora.py:188`），所以 `sd[k].shape[0]` 是**基座融合权重**的输出维，`half` 正确；
- `(key, (dim, start, len))` 是**既有**约定，不是新发明（`lora.py:279` 早就这么写）；
- 分支被 `isinstance(model, comfy.model_base.QwenImage)` 包住，`QwenImage21` 继承它 → 两个族都覆盖；
- 58 个生产工作流里 `LoraLoader` / `LoraLoaderModelOnly` 出现 **0 次** → 爆炸半径为零。

### 3.3 已实证「正确」的部分（不要重复审）

| 项 | 结论 |
|---|---|
| 删除 `MageFlow.extra_conds_shapes` | **行为等价**。`MageFlow.latent_format = Flux2`（`supported_models.py:1970`），`Flux2.latent_channels = 128`（`latent_formats.py:197`），继承来的 `QwenImage.extra_conds_shapes` 现在用 `self.latent_format.latent_channels` = 128，与被删的硬编码 128 完全一致。`QwenImage` 自己 `latent_format = Wan21`（16 通道）也与旧硬编码 16 一致。这是干净的 DRY 重构。 |
| `model_detection.py:951` Qwen2.1 检测签名 | **对真实权重全中**：`txt_in.text_norm.weight [4096]`、`modulation.1.weight [16384,4096]`、`transformer_blocks.0.attn.norm_q.weight [128]`、`img_in.weight [4096,64]`、`proj_out.weight [64,4096]`、`img_mlp.gate_up.weight [24576,4096]`。推导出的 `in_channels=64`、`out_channels=64`、`num_heads=32`、`mlp_ratio=3`、`fused_mlp=True` 全部正确。签名比 Qwen Image v1 的 `txt_norm.weight` 更具体，不会抢 v1。 |
| `ModelPatchLoader` Qwen2.1 Fun ControlNet 分支 | 真实权重命中：`control_img_in.weight [4096,129]`、`control_blocks.0.img_mlp.out.weight` 存在、`gate_up [24576,4096]`、`attn.norm_q [128]`、`control_blocks` 计到 **16**。推导 `inner_dim=4096`、`mlp_ratio=3`、`fused_mlp=True`、`control_in_dim=129` 全对。 |
| `injection_layers`（当前发货件） | 基座 `qwen_image_2.1_int8_convrot` = **32** 块，controlnet = **16** 块 → `step=2` → 恰好 16 层，`max=30`。**今天不触发 #4**。 |
| `latent_formats.QwenImage21` | AST 解析：`latent_rgb_factors` **64 项 × 3**、`latents_mean` 64、`latents_std` 64，与 `latent_channels=64` 一致。 |
| `strip_apply` 数值正确性 | 全 VAE 单图 decode 最大误差 **6.9e-08**，encode **3.7e-08**；单独 conv 2.4e-07、upsample 0.0。`ResidualBlock` 用 `halo=2`（两层 3×3 卷积感受野半径 2，正确）；`Resample` 用默认 `halo=1`（upsample+3×3，正确）；`DupUp3D` 用 `halo=0`（纯 pixel-shuffle，逐像素独立，正确）。 |
| `Decoder3d.forward` 传 `first_chunk` | `self.upsamples` 全部是 `Up_ResidualBlock`，其 `forward` 签名（`vae2_2.py:409`）接受 `first_chunk`。不是 bug。 |
| `VAE.output_channels` 用于 `tiled_scale` | `sd.py:506` 在 `__init__` 里对所有分支统一初始化 `self.output_channels = 3`，新增分支在 :826 覆盖。不会 AttributeError。 |
| `QwenImage21Cache` 的 `model_options` 写入 | **不泄漏**。`clone()` 用 `deepcopy_list_dict`（`model_patcher.py:453`）递归复制 dict；实测 `parent leaked? False`。虽然写法不如 `nodes_minimax_h3.py:396` 显式 `.copy()` 干净，但无 bug。 |
| `nodes_qwen.py` 新节点的导入与 API | `math`、`node_helpers`、`torch`、`comfy.model_management` 均在文件头；`conditioning_set_values(append=True)` 存在（`node_helpers.py:9`）；`comfy.conds.CONDConstant` 存在（`conds.py:98`）。 |
| 删除项断链 | `FileSystemOperations` / `file_operations` / `walk_directory` / `disable_assets_routes` / `can_create_session` 在 `app/ api_server/ web/ blueprints/ tests-unit/ comfy/ comfy_extras/ server.py nodes.py main.py` 中**引用数全为 0**。`models.to_dict` 同样零引用（`app/assets/database/models.py:23` 只 import `Base`）。**删除是干净的。**<br>补充（经安全侧质疑后复核）：`disable_assets_routes` 在**基线 HEAD** 里也只有 `def` 一行、**零调用点**（`git grep -n ... HEAD -- '*.py'`），所以它是死代码清理而非能力回退——详见 §7.4。 |

---

## 4. 「不能上线」的阻塞项清单

**严格意义上的代码级 🔴 阻塞项：0 条。**
引擎层改动我逐条验证过，没有一条会在当前发货权重上直接崩溃或静默产出错误结果。

但下面 **4 条发布前置条件** 我认为必须满足才能上线，否则属于带病上线：

| # | 阻塞性质 | 内容 | 理由 |
|---|---|---|---|
| **P1** | 条件性（**今天不阻塞**） | 若上线前后会引入 Qwen Image v1 / MageFlow / JoyImage 权重，则必须先用带参考图的工作流在 `5bdcb5f` 与当前工作区各出一次图比对 | `sd.py:384` 是唯一会改变出图语义的改动（#1）。**磁盘上目前没有这些族的权重，所以今天跑不起来也就不会回归**——这条从"阻塞"降级为"引入权重前的前置条件"。 |
| **P2** | 回归验证（阻塞） | 用**真实** `wan2.2_vae.safetensors` 跑 `VAELoader`，确认 `latent_channels == 16` | 本机该文件是 62 字节占位符，我无法实证判别式不会误判（§3.2 风险 B）。这是 43 个 `VAELoader` 节点共用的热路径。**这是唯一一条我无法自行验证、且直接影响现有工作流的项。** |
| **P3** | 仓库卫生（阻塞） | 把 `_deploy/`、`comfyui/`、`comfyui_browser/`、`_cnet_probe/`、`_backup_cnet_20261014/`、`ComfyUI-16后全部代码改动-20261020/`、`chrome-win64/`、`neo4j-comfyui/`、`*.mp4`、`*.zip` 加入 `.gitignore` 或移出工作树 | 当前 `git status` 有 70+ 条未跟踪项，含 7MB mp4、一份完整 ComfyUI 副本、一个 chrome 分发。任何人 `git add -A` 都会污染仓库。这不是代码 bug，但它是"这个仓库现在还不能被安全地提交"的硬事实。 |
| **P4** | 提交纪律（阻塞） | 617+/171− 的改动**必须拆成多个 commit**，至少拆成：①Qwen Image 2.1 模型支持 ②`strip_apply` 显存优化 ③`server.py` JSON 校验 + `/user.css` ④删除项清理 | 现在是一个混杂体。AGENTS.md："Prefer one coherent behavioral change per commit." 拆不开就没法 review，也没法二分回滚——出问题时你无法单独回退 Qwen2.1 而保留 `strip_apply`。 |

**建议在 P1-P4 之外、但不阻塞上线的修复**：#2（加一行 import）、#4（改一行取整）、#6（删两行）、#9（删一个 `or`）、#11（改线程模型）。
这 5 条都是几行改动、零风险的确定性修复，值得在同一个发布窗口里做掉。

---

## 5. 证据附录（可复现命令）

```bash
# 0.1 app/ api_server/ 是 tracked 上游代码
git ls-files app/ | wc -l                 # 36
git ls-files api_server/ | wc -l          # 8

# 1. sd.py:384 是全局路径，CLIPTextEncode 走 scheduled
grep -n "encode_from_tokens_scheduled" nodes.py           # 77
grep -rn "return out, pooled, extra" comfy/text_encoders/ # 24 个文件
sed -n '415,420p' comfy/sd.py                             # 非 scheduled 路径早已合并 o[2]

# 2. comfy.model_prefetch 不在 nodes_model_patch 的导入图里
./python_embeded/python.exe -c "import comfy_extras.nodes_model_patch as n; import comfy; print(hasattr(comfy,'model_prefetch'))"
# -> False
./python_embeded/python.exe -c "import comfy.sd; import comfy; print(hasattr(comfy,'model_prefetch'))"
# -> True（生产被掩盖）

# 3. pause_malloc_graph 不存在
grep -n "^def \|^class " comfy/model_prefetch.py   # 5 个符号，无 pause_malloc_graph

# 4. injection_layers 可越界
./python_embeded/python.exe -c "
for nb,nc in [(32,8),(32,16),(32,6),(28,8),(32,12)]:
    s=nb//nc; l=list(range(0,nb,s)); print(nb,nc,'->',len(l),'layers, blocks=',nc,'OK' if len(l)==nc else 'MISMATCH')"

# 5-8. 模型/VAE 真实权重验证
./python_embeded/python.exe - <<'PY'
import json,struct
def hdr(p):
    with open(p,'rb') as f:
        n=struct.unpack('<Q',f.read(8))[0]; return json.loads(f.read(n))
h=hdr('models/vae/qwen_image_2.1_vae_bf16.safetensors')
print(h['decoder.head.2.weight']['shape'])   # [4,144,1,3,3] -> shape[2]=1 命中新分支
PY

# 9. server.py:1074 的 or 右支不可达
sed -n '205,214p' folder_paths.py

# 10. /api/assets 两套契约
sed -n '2199,2203p' web/static/app.js     # if (!r.ok)
sed -n '303,358p' app/assets/api/routes.py # payload 无 ok 字段
sed -n '6549,6551p' web/app.py             # {"ok": True, "assets": ...}

# 11. 每次 GET 起线程
sed -n '2962,2977p' web/app.py

# 15. strip_apply 数值一致
./python_embeded/python.exe -c "
import torch, comfy.ldm.wan.vae2_2 as v
torch.manual_seed(0); conv=torch.nn.Conv2d(8,8,3,padding=1).eval(); x=torch.randn(1,8,40,40)
v.STRIP_ELEMS=(8*40*40)//5; print((v.strip_apply(conv,x,halo=1)-conv(x)).abs().max().item())"  # 2.4e-07

# 删除项零残留
for s in FileSystemOperations file_operations walk_directory disable_assets_routes can_create_session; do
  grep -rn "$s" --include=*.py app/ api_server/ web/ blueprints/ tests-unit/ comfy/ comfy_extras/ server.py nodes.py main.py | wc -l
done   # 全 0
```

原始 diff 留在同目录：`_engine.diff`（1162 行）、`_product.diff`（113 行）。

---

## 6. 待确认清单（不猜结论）

| 项 | 为什么不能定论 |
|---|---|
| Wan 2.2 VAE 是否会被新分支误判 | 本机 `models/vae/wan2.2_vae.safetensors` 是 62 字节占位文件，无法读 header 实证。判别式逻辑上安全（时间核 3 ≠ 1），但缺真实文件验证。 |
| `qwen_image21/model.py` 的 RoPE / 位置编码数学 | `build_sequence` 里 `0.5 * (h % 2 - x.shape[-2] % 2)` 这类奇偶补偿、以及 `pos += max(h, w)` 的 id 推进方式，需要参考实现（diffusers Qwen-Image 2.1）对齐才能判定。仓库内无对照实现。**这是本报告唯一未覆盖的实质逻辑。** |
| `sd.py:384` 对 ACE / gpt_oss / hydit 等未使用族的实际影响 | 这些族在本仓库 58 个工作流里出现 0 次，无法实测。已按代码推断为"注入 attention_mask / conditioning_lyrics"，但未验证。 |
| `web/app.py` 全量（8000+ 行） | 超出本次边界。已建议 team-lead 分给 gstack-investigator 做分层越界专项。 |

---

## 7. 补充：gstack-security-officer 交叉核查触发的 3 条

收到安全侧回信后复核了 3 条，**全部自己重新取证据确认**，其中 #17 是我原报告漏判的、#18 比安全侧描述的更严重。

| # | 严重度 | 类别 | 文件:行 | 问题 | 建议 | 证据 |
|---|---|---|---|---|---|---|
| 17 | 🟢 | 死代码清理（**符合规范**） | `app/assets/api/routes.py:50/56/95/98` | 删掉 `disable_assets_routes()` 是**正确的死代码清理**，不是能力回退——`git grep HEAD` 显示基线里该函数**只有 `def` 这一行、零调用点**，即在本轮改动之前它从未被执行过一次。AGENTS.md:13-17 明确要求 "Do not leave dead branches, unreachable code, or **functions that are never called**"。<br>**残留的真实观察**（与删除无关）：`_ASSETS_ENABLED` 是**单向闩锁**——`:50` 初始化 False、`:98` 置 True，全仓无写 False 的路径，所以系统**从来没有过一个可用的**素材 API 开关。运行中 MySQL 挂掉时 `/api/assets/*` 会继续放行并逐个 500 而非整体 503。 | 不要恢复那个没人调用的函数。改为**新增** `--disable-assets` 启动参数，或 DB 健康检查失败时自动置 `False`。 | `git grep -n "disable_assets_routes" HEAD -- '*.py'` → **仅** `HEAD:app/assets/api/routes.py:102:def disable_assets_routes() -> None:`；`grep -c disable_assets_routes _product.diff` → **1**（只删了定义，无调用点被删）。<br>⚠️ **本条我最初误判为 🟠「能力回退」，由安全侧 §9.5 的 `git grep` 证据推翻，已更正。** 详见 §7.4。 |
| 18 | 🟡 | 系统性路由缺陷 | `web/app.py:6315-6576`（do_GET 全链） | do_GET 的 if/elif 链**混用两个变量**：`self.path`（原始 target，**含 query**）**30 处**，裸 `path`（= `urlparse(self.path).path`，已剥 query）**仅 6 处**（`:6318 :6328 :6341 :6343 :6349 :6515`），合计 36 个分支。后果分两种：<br>· `self.path == "/api/status"` 这类等值判断 → 带 query 直接不进入分支 → 落到末尾 404；<br>· `self.path.startswith("/static/")` 这类 → 进入分支但 `rel` 含 `?v=1` → `os.path.isfile` 失败 → 404。<br>**全部 fail-closed，无安全影响**（媒体路由的 `?` 在 Windows 下是非法文件名字符 → `isfile` 恒 False → 404）。真正的价值是 `:6344` 注释写着"带 `?v=` 的缓存刷新也要认"而实现做不到——**意图与实现相反**；且将来若有人在某个 `self.path` 分支里加安全判断，会**静默失效**。 | 全链统一改用已解析的 `path`，一处改动修 36 个分支。<br>**重构本身经安全侧逐例验证不改变攻击面**（`/assets/../../web/.env` 改前改后都 404；`/assets/x.png?/../../web/.env` 改后 `rel=x.png` 正常服务、无逃逸）。风险**不来自重构，而来自编辑窗口内的"顺手简化"**——这个区分很重要，否则本条会因"有安全风险"被误搁置。<br>**三条硬约束（安全侧 F-19 路线图，我同步采纳）**：<br>① `:6397`/`:6573` 的 `abspath(...).startswith(abspath(BASE) + os.sep)` **原样保留**，不得简化成 `p.startswith(BASE)`、不得改 `normpath`、**不得去掉 `+ os.sep`**；<br>② 回归测试锁死 4 条输入必须全 404：`/assets/../../web/.env`、`/assets/D:/windows/win.ini`、`/assets//attacker/share/x`、`/input/..%2f..%2fweb%2f.env`；<br>③ **正解：先把重复了十几遍的 containment 判断抽成 `_contained(base, rel)`，只实现一次、只测一次，再重构**——把"靠纪律守住"变成"结构上不可能碰坏"，比在 PR checklist 里写警告可靠。 | 独立计数（脚本遍历 `do_GET` 6315-6576）：`self.path` 30 处、裸 `path` 6 处，与安全侧 F-15 逐行数**完全一致**。<br>`web/app.py:6376` `rel = unquote(self.path[len("/static/"):])`。<br>**今日不可触发**：`grep -oE '/static/[^"]*\?v=' web/static/*.html` → 0 命中。 |
| 19 | 🟠 | 产品承诺冲突 | `web/app.py:1386-1387`、`:1392-1403`、`:3503-3521` | **"全本地、内网可迁移" 的承诺与实际默认行为不符**：`LLM_ENGINE_DEFAULTS` 硬编码 `api.deepseek.com` / `dashscope.aliyuncs.com`；`_default_llm()`（`:1398-1402`）在 `DEEPSEEK_API_KEY` 存在时**直接返回 deepseek 作为默认引擎**（不是兜底，是首选）；而 `web/.env` 里该 key **已配置且非空**。叠加 `_llm_urlopen()`（`:3503-3521`）在探测到环境代理不通时用 `ProxyHandler({})` **强制直连** —— 企业网里无法用代理白名单封堵这条外发。 | 三选一：①`_default_llm()` 默认改回 `ollama`，云引擎必须显式选择；②把 `LLM_ENGINE_DEFAULTS` 里的云地址改为空、只从 `.env` 读；③若确实需要云引擎，则在部署文档里明确"本产品会外发到 api.deepseek.com"，撤掉"全本地"表述。**至少要去掉 `ProxyHandler({})` 强制直连**，让网络层能封。 | `web/.env` 键长度实测（只取长度不打印值）：`DEEPSEEK_API_KEY len=35`、`QWEN_VL_API_KEY len=0`、`GLM_API_KEY len=0` → **只有 DeepSeek 是激活的**。`_default_llm()` docstring 自述"环境变量里的 DeepSeek，否则本机 Ollama"。<br>注：AGENTS.md 的 "No Internet Requests" 条款明确限定 "core ComfyUI"，`web/app.py` 是导演台不属于 core，**所以这条严格说不是 AGENTS.md 违规，而是产品承诺与交付物不一致** —— 判定口径交给 team-lead。 |

**安全侧另外两条我认同但不在我范围，不重复列**：F-02（9081 缺反 CSRF 中间件，`web/app.py:6311 _body()` 不看 Content-Type）与 F-04 的 SSRF 部分（`web/app.py:8129-8132 /api/llm_test` 的 `base_url` 全可控 + 回显响应体）。前者确实是"引擎层 `server.py:159-197` 做对了、产品层没做"的分层越界例证，建议并入 gstack-investigator 的分层专项结论。

### 7.1 复核过、判定**不成立**的疑点（防止后续有人去"修"正确的代码）

我向安全侧提过两个疑点，经其独立复核**均不成立**。列在这里是为了让后来者不要按"有漏洞"去改：

| 疑点 | 判定 | 依据 |
|---|---|---|
| `/internal` 子应用绕过了父应用中间件 | ❌ **不成立** | `aiohttp/web_app.py:74-84 _build_middlewares` 会把父应用中间件合并进子应用，`add_subapp` 不是绕过。安全侧在 aiohttp 3.14.3 上复刻 `server.py:1258` 的结构实测：`/internal/folder_paths` → **403 BLOCKED BY PARENT MIDDLEWARE**。<br>（顺带一个真问题，属安全侧 F-09：该 origin-only 中间件只挡浏览器——`server.py:162-169` 两个判断都以 header 存在为前提，`curl` 不带 `Sec-Fetch-Site`/`Origin` 直接跳过。所以 `/internal` 的真实屏障只有 loopback 绑定本身。） |
| `/assets/` 与 `/input/` 的 `unquote` 早于 `startswith` 校验 → 路径穿越 | ❌ **不成立** | `unquote` 在前、校验在后是**正确**顺序：校验对象是 `os.path.abspath(p)`，即 `..` 已归一化后的最终绝对路径；反过来（先校验再 unquote）才是洞。安全侧在目标 Windows 上穷举 12 组输入（盘符注入、根相对、UNC `//attacker/share`、`CON`/`NUL` 保留名、`..\..\web\.env`、驱动器相对），**全部 block**。 |

### 7.2 一个必须写进 review 结论的脆弱不变量

安全侧复核路径穿越时挖出的机制，比"有没有洞"更重要：

> **`os.path.join(BASE, "D:\\windows\\win.ini")` 在 Windows 上会直接丢弃第一个参数**，返回 `D:\windows\win.ini`——`join` 这一步**真的逃出了 base**。挡住它的**只有** `os.path.abspath(p).startswith(os.path.abspath(BASE) + os.sep)` 里的那个 **`+ os.sep`**。

所以 `web/app.py:6397`（`/assets/`）与 `:6573`（`/input/`）的安全性 **100% 依赖 `+ os.sep`**。漏掉 `+ os.sep` → 前缀匹配退化成"同前缀即可"（`assets_evil/` 也过）；改用 `normpath` 或 `p.startswith(BASE)` → 立刻出洞。UNC 那条尤其危险：漏了就是**服务器主动连攻击者 SMB**，泄露 NTLM 哈希。

→ 这直接约束了 #18 的修法。但要**精确区分两件事**（安全侧逐例验证后的结论，我采纳）：

- **重构本身不改变攻击面**：`/assets/../../web/.env` 改前改后 `rel` 都是 `../../web/.env`，containment 都失败 → 404；`/assets/x.png?/../../web/.env` 改后 `urlparse` 把 `?` 之后当 query，`rel = x.png` → 正常服务、无逃逸。
- **风险 100% 来自编辑窗口内的"顺手简化"**——有人觉得 `+ os.sep` 多余、或觉得 `normpath` 更"规范"，就在同一个 PR 里把它改掉了。

这个区分很关键：如果把它说成"重构有安全风险"，#18 会被搁置；实际上 #18 该做，只是要**带着结构约束**做。

→ 正解不是"在 PR checklist 里写警告"（靠纪律），而是**先把这段重复了十几遍的 containment 判断抽成 `_contained(base, rel)`，只实现一次、只测一次，再重构路由**。这样重构在结构上**碰不到**它，安全性从"靠人记住"变成"改不坏"。已并入 #18 的硬约束 ③。

### 7.3 交叉引用与一处我**否掉**的安全侧推断

我的 #9 / #10 / #11 与安全侧 F-07 / F-18 / F-17 是同一批问题的两侧视角，结论一致、无冲突。

但有一条我**没有采纳**，因为它不成立，写在这里防止两边都把它当结论传下去：

> 安全侧 F-18 提到"客户端可能把错误响应当成正常列表"。**实测否掉。**
> 两个 `/api/assets` 消费点都做了 `ok` 判定：
> · `web/static/app.js:2200`：`if (!r.ok) { toast("读取素材库失败…"); return; }` —— 直接 return，不会走到 `renderAssets`；
> · `web/static/app.js:5645-5646`：`if (!r.ok) assetHub.libError = r.error || "读取素材库失败"; else assetHub.libList = r.assets || [];` —— 错误写进 `libError` 并有独立渲染路径。
>
> 所以"错误被渲染成空列表、掩盖真实故障"这个次生危害**不存在**。#10 的契约歧义仍然成立（两套形状共用一个 URL），但它的危害只是**可维护性/将来出错的风险**，不是当前就会误导用户。严重度维持 🟡，不要按"会掩盖故障"去定优先级。

### 7.4 我的一条发现被推翻并更正（#17：🟠 → 🟢）

这条记录我的一次判断失误，留档以免同样的推理被重复使用。

**我的错误推理链**：看到 `disable_assets_routes()` 被删 → 看到 `_ASSETS_ENABLED` 无写 False 的路径 → 得出"删掉了运行时唯一的一键关停能力" → 记 🟠 能力回退。

**安全侧的推翻证据**（决定性，我独立复跑确认）：

```
$ git grep -n "disable_assets_routes" HEAD -- '*.py'
HEAD:app/assets/api/routes.py:102:def disable_assets_routes() -> None:      ← 仅 def 一行
$ grep -c "disable_assets_routes" _product.diff
1                                                                          ← diff 里只删了定义
```

**基线里这个函数零调用点**——在本轮改动之前它**从未被执行过一次**。所以它不是"一个可用的 kill-switch 被移除"，而是"一个从未接线的函数被清理"。「能力被回退」这个前提**不成立**。

而且 AGENTS.md:13-17 反过来**强制要求**删它：
> `Delete obsolete code aggressively… Do not leave dead branches, unreachable code, or **functions that are never called**.`

所以删掉它是**符合**规范。同文件 :18 讲的是"行为出问题时快速下线该行为"，与"清理从未接线的函数"不是一回事——我把 :18 套错了对象。

**我的具体失误**：我第一次的结论（§3.3「删除是干净的」）其实是对的。安全侧提出异议后，我复跑了 `grep -rn` 确认"无残留引用"，就接受了"能力被回退"这个**由别人给出的框架**，**没有自己去查基线里有没有调用点**。我验了"现在没有引用"，没验"以前有没有引用"——这两件事完全不同。

**保留的有效部分**：`_ASSETS_ENABLED` 是单向闩锁、系统从来没有过可用的素材 API 开关——这个观察成立，但它**与本次删除无关**，是既有的设计缺口。已作为 🟢 保留在 #17，建议改为**新增** `--disable-assets` 开关，而不是恢复那个没人调用的函数。

**教训记在这里**：评估"删除项影响"时，`grep` 当前工作区只能证明"没留下断链"，**不能证明"删掉的东西曾有用"**。必须再查一次基线（`git grep HEAD`）有没有调用点，才能判断是"能力回退"还是"死代码清理"。

> **分歧已收敛，无需裁定**：我撤回 🟠 后，我方 🟢 与安全侧 F-16 🟢 **一致**。team-lead 不必再为此项拍板。若合稿时看到任何一处仍写 🟠，那是过期版本。

---

## 8. 判据沉淀：本次审查最可复用的一条

这轮与安全侧交叉核查（4 轮往返）产出一条判据，我认为它比本报告任何单条发现都更值得留在 review 规范里：

> **凡安全/正确性属性依赖"人记得住"，就还有一次事故在里面；凡是结构性的（单一实现点、显式声明、编译期/构造期就确定），才是稳的。**

安全侧从他们的面给出的正反例：路径 containment 靠 `+ os.sep`（靠记性）最后成了隐患；`is_dangerous_content_type`（`folder_paths.py:289`，单一判定点、先归一化再匹配）和 `studio_server.py:280` 的 `if host not in {...}: raise`（构造期硬失败）都稳。

**我用这条反过来扫自己的 19 条，结论是它能直接给修复排优先级**：

| 我的发现 | 现在靠什么维持 | 改成结构性 |
|---|---|---|
| #2 `model_prefetch` 隐式依赖 | 靠**导入顺序**碰巧成立 | 文件头加一行显式 `import` —— 依赖变声明式 |
| #4 `injection_layers` 越界 | 靠**当前 checkpoint 块数恰好整除**（32/16） | 改用不依赖整除的公式 `(i * num_base) // len(cb)` |
| #9 `/user.css` 的 `or` 回退 | 靠**左支永远不返回 None** | 删掉回退，`None` 时 404 |
| #18 containment `+ os.sep` | 靠**下一个人别删它** | 抽 `_contained(base, rel)`，只实现一次、只测一次 |
| #7 `prefix_cache_key` 用 tensor 当 key | 靠**tensor 逐元素相等仍成立** | 元数据改 Python 值，结构性可比 |
| #15 `strip_apply` 全局 `STRIP_ELEMS` | 靠**张量大小不跨过阈值** | 加单测锁死 strip == full |

**反向验证（这条判据也解释了我为什么能"排除"掉一批疑点）**：
`sd.py:506` 把 `output_channels = 3` 放在 `__init__` 对所有分支统一初始化——所以新增 VAE 分支不会 AttributeError（**构造期确定，结构性**）；`model_detection.py:951` 用显式 key 列表而非按名字猜（**声明式**）；Qwen2.1 VAE 判别式基于**权重形状**而非文件名（**从产物本身判定，不靠约定**）。这三处我实测都安全，与判据预测一致。

→ **实操建议**：修 #2 / #4 / #9 时不要"加注释提醒"，直接改成结构性写法。这三条都是几行改动、零风险，属于"顺手做掉"就能永久消除一类隐患的项。

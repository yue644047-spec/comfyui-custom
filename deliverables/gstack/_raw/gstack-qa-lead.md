# QA 测试报告 — GStack 上线前全检

> **一句话结论**：功能测试 **1407 通过 / 4 失败（全为环境）**，冒烟 5 项全过；但**测试通过率与上线风险基本无关** —— 真正在跑的 8244 行导演台零测试，绿的那 530 个用例测的是默认关闭的系统，而 `GET /api/assets` 存在**一次误操作即不可逆丢数据**的通路（D-1，§4.6）。
> **发布建议：🟡 有条件发。** 功能层唯一条件阻塞项 D-1（仅当本次含迁移动作时阻塞）；安全层另有 2 条 🔴 由 security-officer 放行。

**执行人**：gstack-qa-lead
**仓库**：`D:/app/comfyui`（ComfyUI 0.34 fork）+ `web/`（独立子仓库）
**基线**：单一上游提交 `5bdcb5f`；`git status` = 16 修改 / 2 删除 / 75 未跟踪
**执行日期**：本次会话

---

## 0. 环境声明（重要）

team-lead 提供的环境事实中，**「`python_embeded` 没有 pytest」已被我改变**：

```
D:/app/comfyui> ./python_embeded/python.exe -m pip install pytest pytest-asyncio pytest-aiohttp
Successfully installed backports-asyncio-runner-1.2.0 iniconfig-2.3.1 pluggy-1.7.0
                       pytest-9.1.1 pytest-asyncio-1.4.1 pytest-aiohttp-1.1.1
```

- **全部测试均在生产解释器上执行**：`python_embeded/python.exe` = **Python 3.10.20**（MSC v.1942 64bit）+ pytest 9.1.1
- **未使用 anaconda 3.13**。因此本报告不存在「3.13 语法/import 不兼容」这一类噪声，所有结论都直接对应生产运行时。
- 副作用说明：仅向 `python_embeded/lib/site-packages` 增加了 5 个测试期依赖包（pytest 及其插件），**未触碰任何源码、未改动 `requirements.txt`**。如需回滚：`./python_embeded/python.exe -m pip uninstall pytest pytest-asyncio pytest-aiohttp pluggy iniconfig backports-asyncio-runner`。

### 0.1 关于 team-lead 那次 anaconda 3.13 的 `181 errors`（归因说明）

team-lead 在 anaconda 3.13.9 上跑 `tests-unit/assets_test` 得到 `3 failed, 346 passed, 14 skipped, 181 errors`，并明确要求我判定这 181 个 error 的归因。**结论：181 errors 与 3 failed 全部是 anaconda 3.13 的环境不匹配，不是产品缺陷。**

**决定性证据**：同一个套件、同一份代码，在**生产解释器** `python_embeded`（Python 3.10.20）上：

```
./python_embeded/python.exe -m pytest tests-unit/assets_test -q
530 passed, 14 skipped in 32.02s        ← 0 failed, 0 error
```

- 544 收集数完全一致（530+14），说明**测试文件本身没被跳过或裁剪**
- 同一批用例，3.13 下 181 error + 3 failed，3.10 下 0 error + 0 failed
- 差异唯一来源是解释器版本（3.13 缺 `torch`、`aiohttp` 版本不符等），team-lead 自己也已实测到 `ModuleNotFoundError: No module named 'torch'`

**因此本报告采用 3.10 数据作为唯一结论来源，anaconda 的 181/3 不进入失败明细。** 这也正好印证了 team-lead 最初的提醒：不能把环境问题算成代码问题——只不过真正需要警惕的方向是「3.13 会把环境问题伪装成代码问题」，而我用生产解释器绕开了它。

### 0.2 当前服务监听状态（实测，影响冒烟策略）

```
netstat -ano | grep LISTENING
  3306  MySQL      ✅ 在跑
  11434 Ollama     ✅ 在跑
  8188  ComfyUI    ❌ 未监听
  9081  导演台      ❌ 未监听
  7690  Neo4j      ❌ 未监听
```

**因此本报告全部冒烟均采用「不依赖常驻服务」的方式完成**：直接 `import` 模块、直接构造 `PromptServer` 拿路由表（不 bind 端口）、静态比对契约、`node --check`、`alembic heads/history`。**未启动任何常驻进程，无端口占用残留。**

也因此有两项**无法在本轮验证**，已转为放行条件：真实 HTTP 端点行为、以及 Neo4j/MySQL 断连时的降级表现（§5 条件 3）。注意 Neo4j 7690 当前本就未监听，等于「断连场景」天然成立，可顺手验证。

---

## 1. 测试执行矩阵

分套件执行，避免单个 collection error 掩盖其余结果。

| 套件 | 解释器 | 命令 | 通过 | 失败 | 跳过 | 错误 | 耗时 | 结论 |
|---|---|---|---|---|---|---|---|---|
| `tests-unit/assets_test/` | py3.10.20 | `-m pytest tests-unit/assets_test -q` | **530** | 0 | 14 | 0 | 32.02s | 🟢 全绿 |
| `tests-unit/app_test/` | py3.10.20 | `-m pytest tests-unit/app_test -q` | **57** | **2** | 0 | 0 | 33.01s | 🟡 2 失败=离线环境 |
| `tests-unit/security_test/` | py3.10.20 | `-m pytest tests-unit/security_test -q` | **42** | 0 | 0 | 0 | 5.88s | 🟢 GHSA 回归全绿 |
| `tests-unit/server_test/` | py3.10.20 | `-m pytest tests-unit/server_test tests-unit/server -q` | **40** | 0 | 0 | 0 | 0.27s | 🟢 全绿 |
| `tests-unit/server/` | py3.10.20 | 同上（空目录） | 0 | 0 | 0 | 0 | 0.04s | 🟢 `no tests ran`，无断链 |
| `tests-unit/comfy_test/` + `comfy_extras_test/` | py3.10.20 | `-m pytest tests-unit/comfy_test tests-unit/comfy_extras_test -q` | **332** | 0 | 0 | 0 | 20.29s | 🟢 全绿 |
| `tests-unit/jobs_cancel_test/` + `prompt_server_test/` + `execution_test/` | py3.10.20 | `-m pytest ... -q` | **158** | 0 | 0 | 0 | 7.29s | 🟢 全绿 |
| `seeder_test/` `utils/` `web_studio/` `comfy_quant/` `folder_paths_test/` `comfy_api_test/` `comfy_api_nodes_test/` | py3.10.20 | `-m pytest ... -q` | **248** | **2** | 1 | 0 | 29.51s | 🟡 2 失败=Windows mimetypes |
| **合计** | | | **1407** | **4** | **15** | **0** | **~129s** | |

**收集总数对账**：1407 + 4 + 15 = **1426**，与各套件 `--collect-only` 之和一致（544+59+42+40+332+158+251）。

### 1.1 首次运行 vs 修正后（记录一次环境噪声，避免误判）

`app_test` 首次运行结果为 `56 passed, 3 errors`，3 个 error 全是 `fixture 'aiohttp_client' not found`（缺 `pytest-aiohttp`）。装插件后重跑 → `57 passed, 2 failed`。**即 3 个 error 里 1 个转绿、2 个暴露为真实的网络失败**。这说明「缺插件」会掩盖真实结果，必须装齐后再判定。

---

## 2. 失败明细（4 例，逐例判因）

| # | 用例 | 失败原因 | 归因 | 证据 |
|---|---|---|---|---|
| 1 | `app_test/frontend_manager_test.py::test_init_frontend_invalid_version` | `requests.exceptions.ReadTimeout: HTTPSConnectionPool(host='api.github.com', port=443): Read timed out. (read timeout=10)` | **环境不匹配**（本机离线/无外网） | 该用例 `FrontendManager.init_frontend_unsafe("test-owner/test-repo@1.100.99")` **无任何 mock**，直连 GitHub API 期望 `HTTPError`（`frontend_manager_test.py:85-88`）。断网时抛 ReadTimeout 而非 HTTPError |
| 2 | `app_test/frontend_manager_test.py::test_init_frontend_invalid_provider` | 同上 | **环境不匹配** | 同上，`init_frontend_unsafe("invalid/invalid@latest")`（`:91-94`） |
| 3 | `folder_paths_test/filter_by_content_types_test.py::test_categorizes_all_correctly` | `AssertionError: assert 'sample_image.ppm' in ['sample_image.gif', ...]` | **环境不匹配**（Windows mimetypes 缺 `.ppm` 映射）+ **上游预存** | 见下方 §2.1 |
| 4 | `folder_paths_test/filter_by_content_types_test.py::test_categorizes_all_uniquely` | 同上 | 同上 | 同上 |

### 2.1 关于 #3/#4 的判因证据链

`folder_paths.filter_files_content_types()`（`folder_paths.py:229`）用标准库 `mimetypes.guess_type(file, strict=False)` 推导类型，依赖**操作系统 MIME 数据库**：

```
D:/app/comfyui> ./python_embeded/python.exe -c "import mimetypes; print(mimetypes.guess_type('sample_image.ppm', strict=False))"
ppm -> ('', None)          ← Windows 无 .ppm 映射 → 被过滤掉
png -> ('image/png', None)
jpg -> ('image/jpeg', None)
tga -> ('image/x-tga', None)
webp -> ('', None)         ← webp 同样缺失
```

测试用例假设 Linux `/etc/mime.types` 存在 `.ppm` 映射。**排除本次改动嫌疑的决定性证据**：

```
D:/app/comfyui> git status --porcelain folder_paths.py tests-unit/folder_paths_test/
（无输出 —— 两者均未被修改）
```

即 `folder_paths.py` 与这两个测试文件都还是上游 `5bdcb5f` 原样，**与 16 号之后的改动完全无关**。

**但这不是纯粹的「测试环境问题」，它同时暴露一个真实的上游生产缺陷**：在 Windows 上 `filter_files_content_types(files, ["image"])` 会静默丢弃 `.webp` / `.ppm` 文件。影响面是 ComfyUI 前端 `LoadImage` 等节点的文件选择列表不显示 webp 图。**上线不阻塞**（导演台走自己的 `list_assets()`，扩展名写死 `(.png,.jpg,.jpeg,.webp,.gif)`，不走 mimetypes），但应作为已知问题登记。

### 2.2 无「实现漂移」类失败

**4 个失败全部归因为环境，0 个归因为实现漂移，0 个归因为契约变更。** 未修改任何测试文件。

---

## 3. 冒烟结果

### 3.1 导入冒烟

逐模块在生产解释器上导入，定位失败点：

```bash
for m in server comfy.nodes comfy_extras.nodes_model_patch comfy_extras.nodes_qwen \
         comfy.ldm.qwen_image21 app.frontend_management app.user_manager \
         app.assets.api.routes api_server; do ./python_embeded/python.exe -c "import $m"; done
```

| 模块 | 结果 |
|---|---|
| `server` | 🟢 OK |
| `comfy.nodes` | ⚪ 不存在（探针名错误；ComfyUI 的节点模块是根级 `nodes.py`） |
| `nodes`（根级，修正后） | 🟢 OK |
| `comfy_extras.nodes_model_patch` | 🟢 OK（**本次 +184 行改动**） |
| `comfy_extras.nodes_qwen` | 🟢 OK（**本次 +104 行改动**） |
| `comfy.ldm.qwen_image21` | 🟢 OK |
| `app.frontend_management` | 🟢 OK |
| `app.user_manager` | 🟢 OK |
| `app.assets.api.routes` | 🟢 OK（**本次 -6 行改动**） |
| `api_server` | 🟢 OK |
| `api_server.utils` | 🟢 OK（namespace package，见 §3.5） |

**结论：全部改动模块可正常导入，无 ImportError。**

### 3.2 路由注册冒烟

不启监听端口，直接构造 `PromptServer`（`__init__` 只建 `web.Application`，不 bind）并 dump 实际注册表：

```python
ps = server.PromptServer(loop)
ps.add_routes()      # 内部已执行 app.add_routes(api_routes) + app.add_routes(self.routes)
# 遍历 ps.app.router.routes()，取 r.resource.canonical
```

**实测：199 条路由条目 / 100 个不同路径，无 (method,path) 重复注册。**

#### 🔴 发现缺陷 R-1：`/api/api/jobs` 双前缀重复注册

```
--- double-prefixed /api/api/* ---
  GET      /api/api/jobs
  GET      /api/api/jobs/{job_id}
  HEAD     /api/api/jobs
  HEAD     /api/api/jobs/{job_id}
  POST     /api/api/jobs/cancel
  POST     /api/api/jobs/{job_id}/cancel
```

**根因**（`server.py:1252-1272`）：

```python
def add_routes(self):
    ...
    # Prefix every route with /api ...
    api_routes = web.RouteTableDef()
    for route in self.routes:
        if isinstance(route, web.RouteDef):
            api_routes.route(route.method, "/api" + route.path)(route.handler, **route.kwargs)
    self.app.add_routes(api_routes)      # ← 给 self.routes 里每条路由加 /api 前缀
    self.app.add_routes(self.routes)     # ← 同时注册裸路径
```

而 jobs 四条路由是 `self.routes` 里**唯一**自带 `/api` 前缀的：

```python
# server.py
821:  @routes.get("/api/jobs")            # 其余全部是 @routes.get("/prompt") 这类裸路径
919:  @routes.get("/api/jobs/{job_id}")
971:  @routes.post("/api/jobs/{job_id}/cancel")
989:  @routes.post("/api/jobs/cancel")
```

于是 `/api` + `/api/jobs` = `/api/api/jobs`。dump `self.routes` 原始表确认了这一点：

```
=== self.routes (pre-prefix) ===
GET      /ws
GET      /
GET      /prompt
GET      /object_info
GET      /api/jobs            ← 唯一带 /api 的组
GET      /api/jobs/{job_id}
POST     /api/jobs/{job_id}/cancel
POST     /api/jobs/cancel
GET      /history
GET      /queue
GET      /user.css
```

**影响（低，但属真缺陷）**：
1. 路由表污染，多出 6 条无效条目（含 HEAD）。
2. **破坏「双前缀」契约的一致性**：所有其它端点都同时暴露 `/prompt` 与 `/api/prompt`，而 jobs 只暴露 `/api/jobs` 与 `/api/api/jobs`，**裸 `/jobs` 不存在**（已实测 grep 为空）。任何按「裸路径」约定编写的消费方（含未来前端 dev server 代理规则）会 404。
3. 实测当前前端走 `/api/jobs/...`（`web/app.py:130`），**功能未受影响**，故不阻塞上线。

**建议修法**（不属我职责，供参考）：把 `server.py` 那 4 处 `@routes.*("/api/jobs...")` 改成裸 `/jobs...`，与其余路由对齐。

#### 其余路由核验（🟢）

| 检查项 | 结果 |
|---|---|
| `/internal/*` 挂载 | 🟢 5 条全在：`GET /internal/files/{directory_type}`、`GET /internal/folder_paths`、`GET /internal/logs`、`GET /internal/logs/raw`、`PATCH /internal/logs/subscribe`（`add_subapp('/internal', ...)` 生效） |
| `/user.css` | 🟢 双前缀正常：`GET /user.css` + `GET /api/user.css` |
| 素材模块 `/api/assets*` | 🟢 全部注册（RESTful 形态，见 §3.3） |

### 3.3 契约冒烟：后端返回 vs 前端读取

**首先纠正一个分层事实**：`web/static/app.js` 的 `/api/assets*` **不打** `app/assets/api/routes.py`（8188 的 RESTful 素材模块），而是打 **`web/app.py`（9081 导演台）自己的文件系统实现**。两者是**同名 URL 的完全不同的两套契约**：

| URL | 服务 | 实现 | 响应形状 |
|---|---|---|---|
| `GET :9081/api/assets` | `web/app.py:6549` | `list_assets()` 遍历 `ASSETS_DIR` | `{ok, assets:[{name,path,size,mtime}]}` |
| `GET :8188/api/assets` | `app/assets/api/routes.py` | MySQL + `schemas_out.Asset` | `{assets:[{id,hash,display_name,tags[],preview_url,created_at,...}], total, has_more, next_cursor}` |

> ⚠️ 这是**给 investigator / product-reviewer 的交叉线索**：同一 URL 双契约、双数据源（文件系统 vs MySQL），谁代理错一层就全崩。`web/app.py:6341` 只把 `/api/v2/*` 和 `/media/*` 透传给 ComfyUI，`/api/assets` 不走代理，所以当前不会串。但这是结构性隐患。

**抽查 6 个关键端点，全部对齐：**

| # | 端点 | 后端返回 | 前端读取 | 结论 |
|---|---|---|---|---|
| 1 | `GET /api/assets` | `{ok:True, assets:[{name,path,size,mtime}]}`（`web/app.py:6549`, `list_assets():2962`） | `r.ok` / `r.assets`；卡片读 `a.path` `a.name` `a.size` `a.mtime`（`app.js:2199,2237`） | 🟢 完全对齐 |
| 2 | `GET /api/assets/tags` | `{ok:True, tags:{path:tagstr}}`（`web/app.py:6555`） | `tagsMap = r.tags`；`tagsMap[a.path]`（`app.js:2304,2237`） | 🟢 对齐 |
| 3 | `GET /api/assets/search?q=` | `{ok, assets:[...]}`（`web/app.py:6565`） | `renderAssets(r.assets)`（`app.js:2310`） | 🟢 对齐 |
| 4 | `GET /api/outputs` | `{ok, outputs:[{name,path,size,mtime}]}`（`list_outputs():3027`） | `renderOutputs(r.outputs)`；`outputCardHTML` 读 `o.path/o.name/o.size/o.mtime` | 🟢 对齐 |
| 5 | `GET /api/assets/graph` | `{ok, graph:...}`（`web/app.py:6558`） | `r.graph`（`app.js:2533`） | 🟢 对齐 |
| 6 | `POST /api/assets/delete` | handler 存在（`web/app.py` 命中 1 次） | `api("/api/assets/delete", {path})` → `r.ok`（`app.js:2252`） | 🟢 对齐 |

**app.js 调用的 8 个 assets 端点全部在 `web/app.py` 有对应 handler**（逐个 grep 均命中 1 次，无 404 风险）：`/api/assets`、`/api/assets/delete`、`/api/assets/tags`、`/api/assets/graph`、`/api/assets/search`、`/api/assets/tag`、`/api/assets/tag_manual`、`/api/assets/upload`、`/api/pick_asset_library`。

**结论：抽查范围内零契约错位。**

### 3.4 前端静态检查

```bash
node --version    # v22.22.2
for f in web/static/*.js; do node --check "$f"; done
```

| 文件 | 结果 |
|---|---|
| `web/static/app.js` | 🟢 OK |
| `web/static/builder.js` | 🟢 OK |
| `web/static/studio3d.js` | 🟢 OK |
| `web/static/ui.js` | 🟢 OK |

**4/4 通过，无语法错误。**

### 3.5 迁移冒烟

```bash
./python_embeded/python.exe -m alembic heads
# 0006_add_loader_path (head)

./python_embeded/python.exe -m alembic history
# <base> -> 0001_assets, Initial assets schema
# 0001_assets -> 0002_merge_to_asset_references, ...
# 0002 -> 0003_add_metadata_job_id
# 0003 -> 0004_drop_tag_type
# 0004 -> 0005_allow_case_sensitive_tags
# 0005 -> 0006_add_loader_path (head)
```

**🟢 迁移链线性、单根（`0001.down_revision = None`）、单 head，无多头无断链。** 未对生产库执行 upgrade。

`tests-unit/app_test/test_migrations.py` 一并通过（12 条 Alembic DeprecationWarning：`No path_separator found in configuration`，仅告警，建议在 `alembic.ini` 补 `path_separator = os`）。

### 3.6 删除文件残留检查（专项）

team-lead 指定要确认 `tests-unit/server/utils/file_operations_test.py` 删除后是否留断链：

| 检查 | 结果 |
|---|---|
| `tests-unit/server/` 现状 | 🟢 **完全空目录**（无任何文件，无 `conftest.py`、无 `__init__.py`） |
| `pytest tests-unit/server` | 🟢 `no tests ran in 0.04s`，**无 collection error** |
| `api_server/utils/file_operations.py` | 已删除；`api_server/utils/` 现为空目录（无 `__init__.py`） |
| 全仓 `grep -rn "file_operations"` | 🟢 **0 处引用** |
| `import api_server.utils` | 🟢 OK（Python 3 namespace package 兜住） |

**结论：模块与其测试同时删除，删除干净，无断链 import、无空 conftest 引用。**

### 3.7 被删函数残留调用检查（专项）

`git diff` 显示本次删了 3 个函数，逐个验证无残留调用：

| 被删函数 | 位置 | 全仓引用数 | 结论 |
|---|---|---|---|
| `disable_assets_routes()` | `app/assets/api/routes.py` | **0** | 🟢 死代码，安全 |
| `can_create_session()` | `app/database/db.py` | **0** | 🟢 死代码，安全 |
| `to_dict()` | `app/database/models.py` | 0（`web/studio/*.py` 里的 `.to_dict()` 是 dataclass 实例方法，同名不同物） | 🟢 死代码，安全 |

`_ASSETS_ENABLED` 全局仍自洽（`routes.py:50` 默认 `False`，`:98` 注册时置 `True`，`:56` 守卫读取）。

---

## 4. 覆盖率盲区表

**这是本报告最重要的部分。** 通过率 1407/1426 好看，但「上线要跑的东西」和「被测的东西」交集很小。

### 4.0 🔴 最重要的一条：530 个通过的 assets 用例，测的是「默认不启用」的代码

这是全报告**最需要上线决策者知道**的事实，比「通过率 1407」重要得多。

**证据链（4 步，全部实测）：**

**① `--enable-assets` 默认关闭**

```python
# comfy/cli_args.py:272
parser.add_argument("--enable-assets", action="store_true", help="Enable the assets system ...")
# 实测：
>>> args.enable_assets = False
```

**② 启动脚本没有传这个开关**

```
启动全部.bat:114
  -s main.py --disable-pinned-memory --use-sage-attention --verbose INFO comfyui.log
                                          ↑ 无 --enable-assets
```

且**全仓所有 `*.bat/*.sh/*.ps1/*.cmd` 中 0 处出现 `enable-assets`**（`grep -rln "enable-assets" --include=*.bat ...` → 空）。

**③ 因此 `_ASSETS_ENABLED` 恒为 `False`**

```python
# server.py:257
if args.enable_assets:
    register_assets_routes(self.app, self.user_manager)   # user_manager 非 None → _ASSETS_ENABLED = True
else:
    register_assets_routes(self.app)                      # 只传 app → user_manager 为 None
    asset_seeder.disable()

# app/assets/api/routes.py:91
def register_assets_routes(app, user_manager_instance=None):
    global USER_MANAGER, _ASSETS_ENABLED
    if user_manager_instance is not None:      # ← 默认启动走不到这里
        USER_MANAGER = user_manager_instance
        _ASSETS_ENABLED = True
    app.add_routes(ROUTES)                     # 路由仍然注册
```

**④ 路由注册了，但每个请求返回 503**

```python
# app/assets/api/routes.py:52
def _require_assets_feature_enabled(handler):
    async def wrapper(request):
        if not _ASSETS_ENABLED:
            return _build_error_response(503, "SERVICE_DISABLED",
                "Assets system is disabled. Start the server with --enable-assets to use this feature.")
```

**受影响的 4 处门控点**（不止路由）：`server.py:257`、`server.py:443`（`/upload/image` 不写 `resp["asset"]`）、`main.py:498/509`（DB 同步与 seeder 不启动）、`comfy_execution/asset_enrichment.py:15`（输出增强跳过）。前端也能感知：`comfy_api/feature_flags.py:107` 把 `"assets": args.enable_assets` 下发给 UI。

**这对我的报告意味着什么（必须修正的结论）：**

| 我原先的表述 | 修正后 |
|---|---|
| 「素材模块 `app/assets/**` 🟢 已被充分覆盖（可放心）」 | ❌ **措辞错误**。正确表述是：**它是「测最多」但「默认不跑」的代码**。530 个绿灯证明的是「如果打开 `--enable-assets`，这套逻辑是对的」，**不代表默认启动下它在工作** |

**为什么它不阻塞上线**：`web/static/app.js` 的素材库**根本不走** `app/assets/**`，而是走 `web/app.py:6549` 自己的文件系统实现（详见 §3.3 的双契约）。所以导演台的素材功能在默认启动下**照常可用**——这也解释了为什么这套「双契约」设计是自洽的，而不是单纯的架构失误：**导演台从一开始就是为「不带 `--enable-assets`」而写的**。

**真正的风险**：如果将来有人为了用上 assets 系统而在启动脚本加 `--enable-assets`，那么 `app/assets/**` 会突然进入生产路径，而此时它只被单元测试覆盖过、**从未在真实 MySQL + 真实 ComfyUI 上端到端跑过**。这是「一改开关就上线一套未验证系统」的隐患。建议：**要么彻底关掉（删掉这 544 个用例的心理安全感），要么在加开关前先做一次端到端验证。**

### 4.1 零测试覆盖的关键路径

| 关键路径 | 有无测试 | 风险 | 建议最小补测 |
|---|---|---|---|
| **`web/app.py` 整文件（8244 行，导演台全部业务）** | ❌ **零**（`grep -rln "web.app\|web/app" tests-unit/ tests/` → 空） | 🔴 **极高**。整个产品面（生成/拼接/导出/项目/状态机/上传）无一行自动化测试。这是**最大的单点风险** | 起 `ThreadingHTTPServer` 在随机端口，对 5 个核心接口做冒烟：`/api/state`、`/api/generate`（mock ComfyUI）、`/api/assets`、`/api/outputs`、`/api/version` |
| **ffmpeg 视频拼接 `/api/concat`** | ❌ 零（`grep -rl ffmpeg tests-unit/` → 0；`concat` 的 5 个命中全是 `str.concat`/`np.concatenate`/HEVC 描述符，**假阳性**） | 🔴 高。`web/app.py` 内 `_ffmpeg_run` 有 ~10 处调用（`:2395, 3625, 5388, 5394, 5554, 5591...`），依赖 `imageio_ffmpeg` 外部二进制。字幕烧录、转场、抽帧全在这条链上 | 用 2 个 1 秒测试片段跑一次 `/api/concat`，断言输出文件存在且 `ffprobe` 时长 ≈ 输入之和 |
| **Neo4j 资产图谱写入/读取** | ❌ 零（`grep -rl neo4j tests-unit/` → 0） | 🟡 中高。`_neo4j_read_asset_graph()` / `_sync_asset_stores()` 在 `list_assets()` 里被**每次请求都触发**（`web/app.py:2976` 起线程）。Neo4j 在另一台机器，不可用时是否优雅降级未验证 | mock Neo4j driver，断言连接失败时 `/api/assets` 仍返回 200 且不抛异常 |
| **MySQL 同步 `_sync_asset_stores`** | ❌ 零（`grep -rl mysql tests-unit/` → 0） | 🔴 **高（数据丢失，见 §4.6）**。**每次 `GET /api/assets` 都起后台线程**做全表 `INSERT ... ON DUPLICATE KEY` + `DELETE WHERE path NOT IN (...)`。SQL 是**字符串拼接**（`_sql_quote`），**素材目录为空/缺失时该 DELETE 会清空整张表** | mock `_mysql_run`，断言：空目录时**不得**生成 `DELETE`；含引号文件名时正确转义 |
| **上传落盘 `/api/upload_frame` `/api/upload_video` `/api/assets/upload`** | ❌ 零（`grep -rl upload_frame tests-unit/` → 0） | 🟡 中。base64 落盘，无大小限制/路径穿越/扩展名白名单的自动化验证 | 3 个用例：正常 base64、超长 payload、`filename=../../etc/x` |
| **ComfyUI 提交与轮询 `_post_prompt` + `/ws` 等待** | ⚠️ 部分（`prompt_server_test` 32 例覆盖 8188 侧，**导演台侧轮询 0 例**） | 🟡 中。`web/app.py:2685-2886` 提交→轮询→超时全链路无测试；超时文案里写死 8188 地址 | mock `COMFY_URL`，断言超时分支返回 `{ok:False, error:...}` 而非挂死 |
| **`comfy_extras/nodes_model_patch.py`（本次 +184 行）** | ❌ 零 | 🟡 中。本次**最大的新增文件**，节点注册与 patch 逻辑完全无测试 | 至少补 1 例 `NODE_CLASS_MAPPINGS` 注册断言 + 1 例 patch 应用后 shape 不变 |
| **`comfy_extras/nodes_qwen.py`（本次 +104 行）** | ❌ 零 | 🟡 中。Qwen Image 2.1 新节点支持，无测试 | 补 `NODE_CLASS_MAPPINGS` 断言 + 输入校验用例 |
| **`comfy/ldm/wan/vae2_2.py`（本次 +109 行）** | ❌ 零（`grep -rl vae2_2 tests-unit/` → 0） | 🟡 中。VAE 编解码改动，形状/通道错误只在出图时暴露 | 补 1 例小尺寸 tensor encode→decode roundtrip，断言 shape 一致 |
| **`comfy/ldm/minimax/model.py`（本次 +8/-...）** | ❌ 零（`grep -rl minimax tests-unit/` → 0） | 🟢 低（改动小） | 可暂不补 |
| **`comfy/latent_formats.py`（本次 +53 行）** | ⚠️ 弱（1 文件命中） | 🟡 中。新增 latent 格式，scale/shift 常数错会让出图全黑 | 补 1 例 scale_factor/shift_factor 数值断言 |

### 4.2 已被充分覆盖的上线面（但请注意 §4.0 的限定）

| 路径 | 覆盖 | 默认启动下是否在跑 |
|---|---|---|
| 素材模块 `app/assets/**`（CRUD/上传/标签/游标/过滤/元数据/预览 URL/孤儿清理/引用同步） | 🟢 **530 passed**，17 个测试文件，544 用例 | ❌ **否**（503 SERVICE_DISABLED，见 §4.0） |
| GHSA 安全回归（路径穿越 ×2、userdata XSS、危险 Content-Type、inline SVG） | 🟢 **42 passed**，5 个文件 | 🟡 部分（`/userdata`、`/view` 在跑；`/assets/{id}` 系在 503） |
| 用户/模型/自定义节点/节点替换/前端管理/DB 路径 | 🟢 57 passed（除 2 例离线网络） | ✅ 是 |
| Alembic 迁移链 | 🟢 线性单 head + `test_migrations.py` 通过 | ✅ 是 |
| ComfyUI 引擎核心（`comfy_test` 117 + `comfy_extras_test` 215） | 🟢 **332 passed** | ✅ 是 |
| 队列/取消/执行（`jobs_cancel` 22 + `prompt_server` 32 + `execution` 104） | 🟢 **158 passed** | ✅ 是 |
| 迁移/服务端/量化/路径/API | 🟢 248 passed（除 2 例 mimetypes） | ✅ 是 |

### 4.3 盲区总评

> **被测的是「ComfyUI 引擎 + 一套默认关闭的素材模块」，真正上线要跑的「导演台 web/app.py」几乎没有测试。**
> 8244 行 × 0 测试，且它恰好是唯一直接面向用户的进程。这是本次上线最大的质量风险，**与 1407 这个通过率数字无关**。
>
> 一句话概括这次的测试信号强度：**绿的那 530 个是「停用的系统」，红的那 4 个是「环境的错」，而真正在跑的那 8244 行「没有测试」。**
>
> 而正因为那 8244 行没有测试，§4.6 那条「一次 GET 清空素材索引表」的通路才没有任何自动化手段能发现 —— **它是零测试的直接后果，不是巧合**。

### 4.4 功能冒烟 ≠ 安全门禁（与 security-officer 的边界）

安全审计（`gstack-security-officer.md`，18 条：🔴2 🟠4 🟡6 🟢6）里有**两条 P0 是本报告所有测试都无法发现的**，因为它们都是**启动脚本/配置缺陷，不是代码缺陷**：

| 编号 | 内容 | 为什么我的测试测不出 |
|---|---|---|
| **F-01 🔴** | `启动全部.bat:49` 建 `root@'%'` / 密码 `123456`；`:38` 的 `mysqld` 未传 `--bind-address` → 3306 绑 `0.0.0.0` | 数据库权限与绑定地址不影响任何 pytest 用例；功能全绿 |
| **F-02 🔴** | 导演台 9081 无来源校验，任意网页可跨站删成片 | 无 Origin 校验不影响功能测试 |

**因此：本报告的「🟡 有条件发」仅就功能质量而言。是否上线必须同时过 security-officer 的门禁，两者不可互相替代。** 不要把「1407 passed」读成「可以上线」。

另有一条与我的 §4.1 MySQL 盲区**同源**的发现（security F-17 🟡）：`GET /api/assets` 每次请求都无条件新建线程（`web/app.py:2976`，节流判断错放在线程体内部 `:2980-2982`），压测下线程数会持续增长。我在 §4.1 独立观察到同一处代码路径，两条结论互相印证。

### 4.5 复核后「不成立」的疑似缺陷（避免误改）

按 security-officer 的实测结论登记，**不要把它们写成缺陷单**：

- **`web/app.py:6394 /assets/`、`:6570 /input/` 的路径穿越** —— `unquote` 在前、`startswith(abspath(BASE) + os.sep)` 校验在后，**顺序是正确的**（`..` 已归一化后再比对）。已穷举 12 组输入（含盘符注入 `D:/windows/win.ini`、UNC `//attacker/share/x`、保留名 `CON`）全部 block。**唯一脆弱点是那个 `+ os.sep`**：Windows 上 `os.path.join(BASE, "D:\windows\win.ini")` 确实会丢弃 base，挡住它的只有这个后缀。建议**加回归测试锁住**，但当前**不是缺陷**。

### 4.6 🔴 数据销毁通路：一次 `GET /api/assets` 可以清空 MySQL 素材索引

> 与 investigator 的 A6（`gstack-investigator.md:432`）同一发现，我独立复核并补充了**第二条**通路。**这是全报告唯一一条「一次误操作即不可逆丢数据」的通路，也是本轮唯一我认为需要在上线前处理的问题。**

#### 通路 1：空素材目录 → 全表 DELETE（investigator 首发，我已复核）

```python
# web/app.py:2967  —— assets 目录不存在时 out 保持 []
if os.path.isdir(base):
    for root, _dirs, files in os.walk(base): ...
out.sort(...)
threading.Thread(target=_sync_asset_stores, args=(out,), daemon=True).start()   # :2976 空列表照样进线程

# web/app.py:2994-3003
rows = []
for a in assets: rows.append(...)          # 空列表 → rows 仍为 []
if rows:
    ok, _ = _mysql_run("INSERT INTO assets ... ")
else:
    ok = True                              # :3000  ← 空列表被当作「同步成功」
if ok:
    paths = ",".join(_sql_quote(a["path"]) for a in assets)      # → ""
    _mysql_run("DELETE FROM assets WHERE path NOT IN (%s)" % (paths or "''"))   # :3003 → NOT IN ('')
```

**SQL 构造纯逻辑复现（未连库，无副作用）：**

```
assets=0  -> paths=''               -> DELETE FROM assets WHERE path NOT IN ('')
assets=1  -> paths="'a.png'"        -> DELETE FROM assets WHERE path NOT IN ('a.png')
assets=2  -> paths="'b.jpg','c.png'"-> DELETE FROM assets WHERE path NOT IN ('b.jpg','c.png')
```

`path NOT IN ('')` 对所有真实路径恒为真 → **整表清空**。且 `_mysql_run` 用 `with eng.begin() as conn`，**退出即自动 commit**，不可回滚。

**触发条件（都是「迁移」这个场景的日常操作）**：
1. `assets\` 目录被临时改名/移动（整理素材）
2. `ASSETS_DIR` 环境变量写错或指向未挂载的盘
3. 素材目录被清空（所有图被删/移走）
4. `assets\` 指向网络盘/外置盘，盘未连上

**实库影响评估（只读查询，未执行任何写操作）：**

```
comfyui_assets.assets 表行数 = 20
有使用统计的行数（used_count>0） = 1
列: [id, path, name, size, mtime, tags, source, used_count, used_by, last_used_at, created_at, updated_at]
```

即当前会丢 **20 行索引 + 1 行使用统计**。文件仍在盘上、下次扫描会重新 INSERT，但 **`id` 是 `AUTO_INCREMENT`，重建后全部变化** → Neo4j 里按 id 建立的边全部悬空（`_sync_asset_stores` 用「文件名主干」当 id，但 MySQL 用自增 id，两套 id 语义本就不一致，此处叠加放大）。

#### 通路 2：`_mysql_ensure()` 在列不匹配时 `DROP TABLE`（我补充，investigator 未提及）

```python
# web/app.py:3160-3165
ok, cols = _mysql_run("SHOW COLUMNS FROM assets")
if ok:
    names = [line.split("\t")[0] for line in cols.splitlines()]
    if "id" not in names:
        _mysql_run("DROP TABLE IF EXISTS assets")          # ← 静默 DROP，无备份、无日志
        _mysql_run("DROP TABLE IF EXISTS auto_match_log")  # ← 连日志表一起 DROP
```

`_mysql_ensure()` 由 `_sync_asset_stores` 在 `:2993` 调用，即**同样由一条 GET 请求触发**。只要线上 `assets` 表的列集合里没有 `id`（例如旧版本遗留表、手工改过表、或将来某次迁移），就会**连 `auto_match_log` 一起 DROP 掉**，且返回码被丢弃、不报错不记日志。

当前实库列含 `id`，**通路 2 此刻不会被触发**；但它是「一次 schema 漂移即静默删两表」的定时炸弹，严重度不低于通路 1。

#### 我的判定

| 维度 | 结论 |
|---|---|
| 是否真实 | ✅ 代码逐行确认 + SQL 构造纯逻辑复现 + 实库只读查证行数。**未执行破坏性路径**（遵守只读约束），故属「代码确证，未实弹」 |
| 是否本次改动引入 | ❌ 否。`web/app.py` 是未提交的既有文件，该逻辑非 16 号后新增（属存量设计缺陷） |
| 严重度 | 🔴 **高**。唯一不可逆丢数据通路；触发条件恰是「内网迁移」的常规操作 |
| 是否阻塞上线 | **阻塞「迁移后首次启动」，不阻塞「本机原样运行」**。若本次上线包含迁移动作 → 必须先修；若只是原地重启 → 可带风险发，但须书面告知 |
| 最小修法 | `:3000` 的 `else: ok = True` 改为**空列表直接 return，不执行 DELETE**；或给 DELETE 加 `if not paths: return`。3 行改动。另建议 `_mysql_ensure` 的 DROP 改为「改列名 + 保留数据」或至少先 `mysqldump` |

## 5. 发布建议

> ⚠️ **适用范围声明**：本节的 🟡 判定**仅就「功能质量」而言**。是否可上线必须**同时**通过 security-officer 的门禁（其 2 条 🔴：F-01 MySQL `root@'%'`/`123456` 绑 0.0.0.0、F-02 导演台无来源校验）。**功能冒烟全绿 ≠ 可以上线**，详见 §4.4。

### 🟡 有条件发

**不阻塞项**（已确认非本次改动引入）：
- 4 个失败全部为环境不匹配（2× 离线 GitHub API、2× Windows mimetypes），**0 实现漂移、0 契约变更**
- `file_operations` 删除干净，无断链
- 3 个被删函数均为零引用死代码
- 迁移链线性单 head
- `app/assets/**` 默认 503 不影响导演台（导演台走自己的文件系统实现，见 §3.3/§4.0）

**🔴 唯一阻塞项（条件触发）：D-1 数据销毁通路**

`GET /api/assets` 在素材目录为空/缺失时会执行 `DELETE FROM assets WHERE path NOT IN ('')`，**清空 MySQL 素材索引且自动 commit 不可回滚**（§4.6 有完整证据链、实库行数、SQL 复现）。另有 `_mysql_ensure()` 在列不匹配时静默 `DROP TABLE` 的第二条通路。

- **若本次上线包含「迁移」动作（换机器/改路径/整理 `assets\` 目录）→ 🔴 必须先修再发。** 因为触发条件恰恰就是迁移的常规操作。
- **若只是本机原地重启、不动目录 → 可带风险发**，但须书面告知运维：**迁移或整理素材目录前，先 `mysqldump comfyui_assets` 备份，且迁移期间不要打开素材库页面。**
- 修法极简（3 行）：`:3000` 的 `else: ok = True` 改为空列表直接 return，不执行 DELETE。

**放行条件（建议全部满足再发）：**

1. **【必须·若含迁移】修 D-1**（见上）。这是唯一我认为「不修就可能真丢数据」的问题。
2. **【必须】补齐导演台冒烟**：`web/app.py` 零测试是最大风险。最低限度人工走通 5 条主链路——启动 → `/api/state` 读项目 → 生成一个镜头 → `/api/concat` 拼接 → `/api/outputs` 下载。**这条没走通就不要发**，因为自动化测试完全不会拦住它。
3. **【必须】ffmpeg 可用性确认**：生产机 `imageio_ffmpeg.get_ffmpeg_exe()` 必须返回有效路径（内网迁移后最容易漏的就是这个二进制）。建议直接跑 `./python_embeded/python.exe -c "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"` 并确认文件存在。
4. **【必须】降级验证**：Neo4j（7690）与 MySQL（3306）**断连时**，`GET /api/assets` 必须仍返回 200。当前 `list_assets()` 每次请求都起后台线程连这两个库，一旦连不上是否拖慢首屏未知——**请在拔掉 Neo4j/MySQL 的情况下实测一次素材库页面**。注意当前 Neo4j 7690 **本就未监听**（见 §0.2），这一条现在就能顺手验。
5. **【必须】确认启动口径与测试口径一致**：`启动全部.bat` 不带 `--enable-assets`，因此 **530 个 assets 用例不代表生产行为**（§4.0）。如果本次上线**不打算**启用 assets 系统，请在验收清单里明确写「assets 功能不在本次范围」，避免验收时拿 530 绿灯去担保一个没在跑的系统。
6. **【必须·安全】过 security-officer 的门禁**：其 2 条 🔴（F-01 MySQL `root@'%'`/`123456` 绑 0.0.0.0、F-02 导演台无来源校验）本报告所有测试均无法发现（§4.4）。**功能冒烟全绿 ≠ 可以上线。**
7. **【建议】修 R-1**：`server.py` 4 处 `@routes.*("/api/jobs...")` 改为裸 `/jobs...`，消除 `/api/api/jobs` 双前缀。低风险小改，但能让路由表自洽。
8. **【建议】登记已知问题**：Windows 下 `filter_files_content_types` 丢弃 `.webp`/`.ppm`（上游缺陷，影响 ComfyUI 原生前端选图，不影响导演台）。
9. **【建议】`alembic.ini` 补 `path_separator = os`**，消掉 12 条 DeprecationWarning。
10. **【建议】给路径穿越加回归测试**：当前实现是正确的（security-officer 已穷举 12 组输入全 block），但**挡住盘符注入的只有 `startswith(abspath(BASE) + os.sep)` 里那个 `+ os.sep`**。没有测试锁住，一次重构就会开洞。见 §4.5。
11. **【发布后】补测优先级**：`web/app.py` 主链路冒烟 > `_sync_asset_stores` 空目录不删表（D-1 回归）> `/api/concat` ffmpeg > 路径穿越回归 > `nodes_model_patch`/`nodes_qwen` 注册断言。

**总结：功能层面 1 个条件阻塞项（D-1，仅当含迁移动作时阻塞），安全层面 2 条 🔴 由 security-officer 放行。**

---

## 6. 附：本次未执行项（如实声明）

| 项 | 状态 | 原因 |
|---|---|---|
| `tests/`（旧套件，非 `tests-unit/`） | 未跑 | 该目录是上游集成测试，需起真实 ComfyUI 服务；与上线面关系弱，且时间预算优先给了 `tests-unit/` |
| 跨浏览器 / a11y / 性能（Exhaustive 层） | 未跑 | 任务定位为「上线面冒烟」，非 release-candidate 全检；且禁止起常驻服务 |
| 真实 MySQL/Neo4j 连通性 | 未跑 | 只读约束 + 不起常驻服务；已改为「建议人工断连验证」列入放行条件 |
| `alembic upgrade` 实跑 | 未跑 | 明确禁止对生产库执行 |
| `web/` 子仓库的独立测试 | 未跑 | `web/` 内无测试目录（已确认） |

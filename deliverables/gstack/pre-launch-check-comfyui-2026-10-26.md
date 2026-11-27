# AI 视频产线 · 上线前全检报告

**日期**：2026-10-26
**场景**：上线前检查（代码审查 + 安全审计 + QA 测试 + 不合理通路指正）
**参与成员**：产品评审员（代码审查）+ 安全官（OWASP/STRIDE）+ QA 与发布负责人（测试与冒烟）+ 调查员（通路与分层）
**检查对象**：`D:/app/comfyui`（ComfyUI 0.34 fork + 自研导演台），引擎层 18 文件未提交改动（617+/171−）、产品后端层 `app/**`（上游 36 文件）+ `api_server/**`（上游 8 文件）、自研层 `web/**`（导演台 8244 行 + 前端 7552 行）

---

## 📌 TL;DR

- **整体结论：🟡 有条件通过（条件 Go）**。代码本身不是瓶颈——引擎层改动 **0 条代码级阻塞**，`import server` 在 3.10 生产运行时实测 12 秒通过。
- **真正的风险不在代码质量，在「部署形态」和「自研层绕过引擎既有防护」两处。**
- **测试面是干净的**：`tests-unit` 全量 **1407 passed / 4 failed / 15 skipped / 0 errors**（129 秒，生产运行时 3.10.20）；4 个 failed 全部归因为**环境不匹配**（离线环境 + Windows `mimetypes` 注册表差异），无一是实现漂移。
- **3 条 🔴 必须先修**：MySQL 以 `root@'%'` + 口令 `123456` 监听全部网卡（已活体登录成功，可见 14 个库、9 个与本项目无关）；导演台 9081 无来源校验，任意网页可跨站删成片（已活体复现，且 PATCH 走继承来的 `do_PATCH`、连修都不好修）；**素材库有两条数据销毁通路，一次 `GET /api/assets` 即可触发**（空目录删全表 + 缺 `id` 列静默 `DROP TABLE`，`with eng.begin()` 自动提交不可回滚，库内现有 20 行）。
  > **关于第 3 条的定级说明**：QA 判「条件阻塞」（只在做 DB 迁移/改表时才触发），我**判无条件 🔴**——本项目的明确目标就是「内网可迁移」，迁移不是边缘场景而是交付动作本身，正好踩中。但必须承认：**这是存量设计缺陷，不是 16 号后这轮改动引入的**，不能记在本次改动账上。
- **4 条 🟠 首发前必修**：导演台「取消」会全局中断别人的任务；素材库存在三份真相且两进程无锁对写；MySQL 两条互斥部署通路会导致「换机后素材库全空」；默认 LLM 指向公有云（与「全本地」定位冲突，需口径拍板）。
- **修完这 7 条（约 6–8 小时）即可发**；其余为技术债，可上线后一周内清。

---

## 🎯 核心结论卡片

| 项目 | 内容 |
|------|------|
| Go / No-Go | 🟡 条件 Go（修完 7 条阻塞项后转 🟢） |
| 严重度分布（去重合并后） | 🔴 3 / 🟠 9 / 🟡 13 / 🟢 6 |
| 关键行动项 | 13 条（P0 3 条、P1 4 条、P2 6 条） |
| 代码级阻塞 | **0 条**（引擎层 19 条发现中最高为 🟠 潜伏项，当前发货权重不触发） |
| 测试通过率 | **1407 / 1411 = 99.7%**（分母为「通过+失败」，不含 15 个跳过；按全集 1426 算为 98.7%） |
| 阻塞项性质 | 全部集中在「部署配置」与「自研层控制缺失」，非算法/模型代码缺陷 |
| 建议负责人 | P0 安全官路线图 + P1 调查员最小改法 + P2 代码审查前置条件 |

---

## 1. 各成员核心结论

### 🔍 产品评审员（代码审查，19 条发现）

- **核心判断**：引擎层 18 文件改动逐条用生产运行时（`python_embeded/python.exe`，Python 3.10 + torch 2.11.0+cu130）验证，**没有一条会在当前发货权重上崩溃或静默出错**。
- **两条必须知道的高危潜伏项**：
  - `comfy/sd.py:384` 的 `pooled_dict.update(o[2])` 加在**全局 CLIP 路径**上，`CLIPTextEncode` 会走这条，24 个编码器的 conditioning 载荷因此改变。这是 Qwen2.1 `image_slots` 的必需机制、不能回退，且 `encode_from_tokens` 非 scheduled 路径早就这么干了（属于修不一致）。**今日爆炸半径为 0**（Qwen v1/MageFlow/JoyImage 本机无权重，H3 返回 `{}`，Wan/SDXL 返回 2 元组），但必须单独成 commit 以便二分回滚。
  - `comfy_extras/nodes_model_patch.py:708` 的 `range(0, num_base, num_base // num_control)` 产出个数可**超过** control_blocks 数 → 采样中途 `IndexError`。实测 base=32/ctrl=12 会得 16 层但只有 12 块；当前发货件 32/16 整除所以不触发，**换 controlnet 就炸**。
- **一条我原报告漏判、已更正**：删除 `disable_assets_routes()` 后 `_ASSETS_ENABLED` 成了**单向闩锁**（`app/assets/api/routes.py:50` 初始化 False、`:98` 置 True，全仓再无写 False 的路径）。运行中 MySQL 挂掉时 `/api/assets/*` 会继续放行并逐个 500，而不是整体 503——事故响应少了一个一键关停的杠杆。这违反 AGENTS.md「Revert or disable problematic behavior quickly when it breaks users」。
- **一条系统性缺陷**：`web/app.py` 的 `do_GET` if/elif 链混用 `path`（已剥 query）与 `self.path`（含 query），约 **40 个分支**用错变量。今日不可触发（`index.html` 静态资源不带 `?v=`），但谁为刷缓存加上 `?v=`，整个 UI 立刻白屏。一处改动可修 40 个分支。
- **发布前置条件（评审员坚持）**：① 用**真实** `wan2.2_vae.safetensors` 跑一次 `VAELoader` 确认 `latent_channels==16`（本机该文件是 **62 字节占位符**，无法实证新增的 Qwen2.1 VAE 判别式不会误判，而这是 43 个 `VAELoader` 节点的热路径）；② 75 条未跟踪项必须进 `.gitignore`，否则 `git add -A` 会污染仓库；③ 617+/171− 拆成 4 个 commit（Qwen2.1 支持 / strip_apply / server.py / 删除清理），否则无法二分回滚。
- **未覆盖**：`qwen_image21/model.py` 的 RoPE/位置编码数学无法判定（仓库内无参考实现可比对），标「待确认」。

### 🛡️ 安全官（OWASP + STRIDE，19 条发现）

- **核心判断**：总评 **C（需修复后上线）**，🔴 2 / 🟠 4 / 🟡 7 / 🟢 6。P0 始终是 F-01 + F-02 两条，未随复核变化；F-16 经主理人裁定降为 🟢（删的是从未被调用的死代码，删得对），其「开关不可用」的实质另立为 🟡 缺失运维杠杆。
- **F-01 🔴 MySQL 全域裸露**（已活体复现）：问题不在应用代码，在 `启动全部.bat:49`——它主动 `CREATE USER 'root'@'%' ... GRANT ALL ON *.* WITH GRANT OPTION`，`:38` 的 `mysqld` 没传 `--bind-address`（MySQL 8 默认绑全部网卡）。实测从 `192.168.1.105` 用 root/123456 登录成功，可见 **14 个库，其中 9 个与本项目无关**，且带 GRANT OPTION 可建后门账号。**影响面溢出到其他业务系统，这是本次最严重的一条。**
- **F-02 🔴 导演台可被任意网站跨站驱动**（已活体复现）：`web/app.py:6311 _body()` 不看 Content-Type 就 `json.loads`，全文无 Origin/Host/Sec-Fetch-Site 校验。实测带 `Origin: https://evil.example` + `text/plain` 的 POST 被正常处理（CORS 简单请求不触发预检），`/api/outputs/delete` 被跨站触达。**同仓库引擎层 `server.py:158 create_origin_only_middleware()` 做对了这件事且默认启用，产品层没做。**
- **F-03 🟠 SSRF**（已活体复现）：`/api/llm_test` 的 `base_url` 完全由客户端控制且回显响应体前 300 字符；实测打 `127.0.0.1:11434` 拿回 Ollama 自己的 404 文案（与导演台的 `{"error":"not found"}` 不同，证明到达了不同服务）。同源问题共 6 处。
- **F-04 🟠 默认外发公有云**：`web/app.py:1386-1387` 硬编码 DeepSeek/DashScope，`web/.env:1` 已配真实密钥，`:3503-3521` 还用 `ProxyHandler({})` **刻意绕过系统代理**直连。剧本、分镜、素材图默认出网，且企业网无法用代理白名单封堵。
- **一个重要的威胁模型纠正**：HTTP 层**不**对同网段开放——ComfyUI 8188 / 导演台 9081 / Studio 9082 / Ollama 11434 全部只绑 `127.0.0.1`（`cli_args.py:63` 默认 + 三个启动脚本都没传 `--listen`）。真正对同网段开放的是 **MySQL 3306/33060 与 Neo4j 7690/7477**。风险重心应放在数据库层。
- **F-17 🟡 GET 打爆线程池**（已实测）：`web/app.py` 的 GET 路径**零鉴权、零限速**，每条连接占一个 `ThreadingHTTPServer` 线程。`/api/assets/list?limit=50000`、`?limit=-1`、`?cursor=%%%`、`?limit=abc` 全部返回 200 且打满服务端（`?limit=50000` 一次 **14.7 秒**）。叠加 F-02 后浏览器跨站也能触发（只需 GET，连预检都不需要），可让导演台完全不可用。
- **F-18 🟡 资产列表接口契约含糊**：上述「非法参数全部 200」说明接口对参数合法性没有表态，属接口契约缺陷（`limit`/`cursor` 无边界声明）。与评审员 #18 的 `self.path` 混用是同一片代码。
- **一处重要的自我纠正**：origin-only 中间件**只拦浏览器**，不拦 `curl`（没有 Origin/Sec-Fetch-Site 头就直接放行），所以 F-02 修复后仍需 `--listen` 默认 loopback + 主机防火墙；`/internal/*` 的安全性**完全依赖 8188 绑 127.0.0.1 这一个事实**，不是靠鉴权。
- **合规两项**：① 出站请求——**core ComfyUI 合规**（`comfy/**`、`comfy_extras/**`、`server.py`、`app/**` 实际不发互联网请求；`frontend_management.py` 的 GitHub 请求在默认版本下不可达，`k_diffusion/utils.py:download_file` 全仓无调用点是 dead code）；**产品层 `web/app.py` 不合规**（见 F-04）。② 密钥泄露——分发链路**合规**（`.env` 被 `web/.gitignore:3` 挡住、`git ls-files` 失败、部署 zip 只含 `.env.example`、8 个日志 grep 密钥特征 0 命中）；不合规的是 `启动全部.bat` 里明文 `-p123456`（即 F-01 根因）。
- **确认防护到位、不要过度修复的地方**：路径穿越 6 种编码实测全 404、上传临时文件用 uuid 目录 + 固定名、导演台上传有扩展名白名单 + magic bytes + 大小上限、`save_workflow_files` 文件名清洗正确、资产下载的存储型 XSS 兜底正确、SQL 全参数化、`subprocess` 无 `shell=True`、无 `eval/pickle/yaml.load`。

### ✅ 质量门神（QA 测试与发布）

- **核心判断**：`tests-unit` 全量 **1407 passed / 4 failed / 15 skipped / 0 errors，129 秒**，用**生产运行时** `python_embeded/python.exe`（Python 3.10.20）跑——不是拿另一个解释器糊弄。
- **4 个 failed 全部归因为「环境不匹配」，不是实现漂移**：2 个来自 `frontend_manager` 在**离线环境**下取不到 GitHub 版本、2 个来自 **Windows `mimetypes` 注册表差异**（`.ppm`/`.webp` 的 MIME 映射）。判据是：同一用例在补上环境后应转绿，且失败点在环境调用而非断言逻辑。
- **冒烟全绿**：导入 **10/10 OK**；路由 **199 条注册、100 条无重复**；6 个端点契约与前端读字段一致；`web/static/*.js` 4 个文件 `node --check` 全过；alembic **单一 head、迁移链线性**。
- **最大盲区：`web/app.py` 8244 行，零测试覆盖。** 这是整套系统里风险最高的一块，恰好也是本次 4 条阻塞项里 3 条的所在地（中断、素材权威、来源校验）。
- **一条低危真实缺陷（R-1）**：`server.py:821/919/971/989` 的 jobs 路由自带 `/api` 前缀，又挂在 `/api` 前缀的 router 下 → 注册出 `/api/api/jobs*` 6 条垃圾路由。前端走 `/api/jobs` 所以功能不受影响，但契约上多出一套不该存在的路径。
- **发布建议：🟡 有条件发布，无 🔴 阻塞**。三个条件：① 修完 P0 两条；② 补 `web/app.py` 关键路径的最小回归（至少覆盖中断、素材写、删除）；③ 在有真实权重的机器上跑一次 `VAELoader` + 一次出片。

### 🔧 排障手（不合理通路指正，11 条 + 死目录清单）

- **核心判断**：10 条线索里 **7 条成立、1 条比预想更严重（素材是三份真相）、1 条方向反了、1 条不成立**。系统真实通路比文档描述的复杂一层。
- **A6 🔴 新增阻塞：打开素材库会清空素材索引表**（`web/app.py:3002-3003`，主理人已复核源码）。`_sync_asset_stores()` 在 `assets/` 为空时 `rows` 为空、`ok` 却置 `True`，于是执行 `DELETE FROM assets WHERE path NOT IN ('')` —— 空串 `''` 与任何真实路径都不等，**整表被删**。触发条件极普通：新机器、换盘、素材目录没拷过来，用户点一下「全局素材库」就中招。JSON 与磁盘图片还在，但标签、用途、使用次数全丢。
- **A2 阻塞：`/interrupt` 空 body 全局中断**（`web/app.py:139`）。引擎 `server.py:1187-1208` **本来就支持** `{"prompt_id": ...}` 定向中断、不匹配就跳过，导演台不用这个分支 → 用户在 8188 网页端或流程搭建台跑长镜时，导演台点一下「取消」就把别人的任务杀掉。且 `cancel_running_gen()` 在本进程没有任务时**照样**去中断。最小改法 2 行。
- **A1 阻塞：素材库是「三份真相」**。`web/asset_library.json` + `assets_tags.json`（导演台 9081 与 studio_server 9082 **两个进程各持一把进程内锁**对写同一对文件，read-modify-write 会丢更新）+ MySQL `comfyui_assets.assets`（`web/app.py:3166` 自建表）+ 上游 SQLite `user/comfyui.db`（`app/database/db.py`）。第三份在生产被 `--enable-assets` 关掉（全 503），但 `main.py:497 init_db()` **不受门控、每次启动都在跑 alembic 迁移**，磁盘上 `user/comfyui.db` 已 151KB。
- **A3 阻塞：MySQL 两条互斥部署通路、两个 datadir**。`启动全部.bat:29-30` 首选便携版 `..\tool\mysql8\data`，`安装MySQL.bat` 装 Windows 服务到 `C:\ProgramData\MySQL`；实测当前跑的 pid 7780 是**安装版服务**。`启动全部.bat:24` 只探「3306 是否监听」不辨身份 → 换机/停服务后启便携版，读到的是另一份 `comfyui_assets`，用户看到「素材库全空了」。
- **A5 阻塞：打包脚本污染交付树**。`make_package.ps1` robocopy 全量镜像，把 `_ui-check`(201MB) + `_deploy`(199MB) + `chrome-win64`(433MB) + `comfyui_browser`(221MB) + 5 个 zip 全打进迁移包，同时 `/XF *.db` 把 `user/comfyui.db` **丢掉**。
- **顺手发现两处硬伤**：`验证.bat:8` 与 `启动全部.bat:63,65,71,75` 都写 Neo4j **7688**，真实监听是 **7690**（`neo4j-comfyui/conf/neo4j.conf:5`，7688 是别的项目实例）→ 上线前自检脚本会给**假阴性**；`director.log` 是 **GBK** 字节、`comfyui.log` 是 UTF-8，排障时会看到乱码。
- **死脚本/死目录**：12 个目录 + 16 个文件 + 7 个脚本，约 **1.15GB** 不该进交付树，运行时引用 0 处（`chrome-win64`/`comfyui_browser` 除外，bat 在用）。
- **一处我（主理人）纠正成员**：`server.py:48` 硬 import `app.assets.*` 被判为「引擎层反向依赖产品层、违反 AGENTS.md」。经 `git ls-files` 核实，`app/`（36 文件）与 `api_server/`（8 文件）**都是上游 ComfyUI 自带代码**，这条是上游设计、非本次引入。真正的问题是自研的 `web/` 另建了一套平行素材系统、绕过了它。

---

## 2. 综合审查发现（去重合并后按严重度排序）

| # | 严重度 | 类别 | 位置 | 问题描述 | 建议 | 来源 |
|---|--------|------|------|---------|------|------|
| 1 | 🔴 | 部署安全 | `启动全部.bat:38,49` | MySQL 以 `root@'%'` + 口令 `123456` 监听 `0.0.0.0:3306` 且 `WITH GRANT OPTION`；实测可登录，可见 14 库（9 个无关项目） | 删 `root@'%'`；`mysqld` 加 `--bind-address=127.0.0.1`；口令改强随机并移出 bat | 安全官 F-01 |
| 2 | 🔴 | 应用安全 | `web/app.py:6311,6254` | 导演台无 Origin/Sec-Fetch-Site 校验、`_body()` 不校验 Content-Type；实测跨站 POST 被正常处理，可触发 `/api/outputs/delete`。**另：`class Handler(StudioHandler)`(:6254) 继承 `do_PATCH`（`studio_server.py:50`）而只覆写 `do_GET`/`do_POST` → 9081 的 PATCH 当前完全无来源校验** | 照抄 `server.py:158 create_origin_only_middleware()`，落点**必须是一处 `handle_one_request`**（两文件目前均无此覆写，属净新增），不能写成「两个 `do_*` 各加一段」——否则 `do_PATCH` 静默绕过、P0 只修一半；`_body()` 强制 `application/json` | 安全官 F-02 |
| 2b | 🔴 | 数据销毁 | `web/app.py:3002-3003` / `:3160-3165` | **两条独立通路，都由一条 `GET /api/assets` 触发**：① 素材目录为空时 `rows` 为空但 `ok` 被置 `True` → `DELETE FROM assets WHERE path NOT IN ('')` → **整表清空**（空串与任何真实路径都不等）；② `_mysql_ensure()` 发现 `assets` 表没有 `id` 列就**静默 `DROP TABLE assets` + `DROP TABLE auto_match_log`**，返回码丢弃、不记日志。`_mysql_run` 用 `with eng.begin()` → **退出即 commit，不可回滚**。实测库内现有 **20 行**（含 1 行使用统计）。**这是存量设计缺陷，非 16 号后引入** | ① 空列表**直接 return，不执行 DELETE**（3 行）；② 把 `DROP TABLE` 改成「报错并降级到只读」，任何情况下不许自动删表；③ 迁移前 `mysqldump comfyui_assets` | 调查员 A6 + QA D-1（主理人复核源码确认） |
| 3 | 🟠 | 功能正确性 | `web/app.py:139,149-151` | 「取消」发空 body 到 `/interrupt` → **全局中断**，打断 8188 上别人正在跑的任务；本进程无任务时也照样中断 | 传 `{"prompt_id": prompt_id}`；`prompt_id` 为空时不调用 | 调查员 A2 |
| 4 | 🟠 | 数据一致性 | `web/app.py:919,3063,3166` / `app/database/db.py` | 素材库**三份真相**：JSON 文件（两进程各持进程内锁对写）+ MySQL `assets` 表 + SQLite `user/comfyui.db`；`init_db()` 不受 `--enable-assets` 门控、每次启动跑 alembic | studio 侧取消 JSON 写权限；`assets_tags.json` 进 gitignore；文档统一权威声明 | 调查员 A1 + 主理人复核 |
| 5 | 🟠 | 部署一致性 | `启动全部.bat:24,29-30` / `安装MySQL.bat` | 便携版与安装版两套 datadir 互斥；只探端口不辨身份 → 换机后读到另一份库，用户看到「素材库全空」 | 探测进程名/可执行路径而非端口；启动时打印实际 datadir | 调查员 A3 |
| 6 | 🟠 | 应用安全 | `web/app.py` 6 处 | SSRF：`/api/llm_test` 等 `base_url` 客户端可控且回显内网响应体（实测打穿到 Ollama） | 白名单 scheme+host，禁 `127.0.0.1`/私网段，不回显原始响应 | 安全官 F-03 |
| 7 | 🟠 | 隐私/产品承诺 | `web/app.py:1386-1387,3503-3521` | 默认引擎直接指向 `api.deepseek.com`（非兜底而是首选），且 `ProxyHandler({})` 刻意绕代理；剧本/分镜/素材默认出网，与「全本地、内网可迁移」定位冲突 | **需产品口径拍板**：默认走本地 Ollama，云端改为用户显式点选；删除绕代理逻辑 | 安全官 F-04 + 评审员 #19 |
| 8 | 🟠 | 稳定性 | `web/app.py:6311` | `_body()` 无请求体上限，`Content-Length` 直接 `read` → 单请求打爆内存 | 加 `MAX_BODY`（如 32MB）与超限 413 | 安全官 F-05 |
| 9 | 🟠 | 潜伏正确性 | `comfy/sd.py:384` | `pooled_dict.update(o[2])` 落在全局 CLIP 路径，24 个编码器的 conditioning 载荷改变；今日爆炸半径 0，但属跨模型契约变更 | 单独成 commit + 在 commit message 写明影响面，便于二分回滚 | 评审员 #1 |
| 10 | 🟠 | 潜伏崩溃 | `comfy_extras/nodes_model_patch.py:708` | `range(0, num_base, num_base // num_control)` 产出数可超过 control_blocks → 采样中途 `IndexError`（32/12 → 16 层 vs 12 块） | 改用 `round(i * num_base / num_control)` 或按 `len(control_blocks)` 截断 | 评审员 #2 |
| 11 | 🟠 | 交付卫生 | `make_package.ps1` | 全量镜像把 1.15GB 垃圾打进迁移包，同时 `/XF *.db` 丢掉 `user/comfyui.db` | 排除清单补 7 目录 + 2 后缀；`user/comfyui.db` 改为显式包含 | 调查员 A5 |
| 12 | 🟡 | 缺失运维杠杆 | `app/assets/api/routes.py:50,98` | `_ASSETS_ENABLED` 是单向闩锁（False→True，无回写），DB 故障时无法一键整体 503。**注意：删 `disable_assets_routes()` 本身是对的**（`git grep` 证实改动前也零调用，符合 AGENTS.md 删除死代码条款），问题是这个开关**从来就没能用过** | 新增 `--disable-assets` 启动参数，或 DB 健康检查失败自动整体降级 503；**不要恢复那个没人调用的函数** | 评审员 #17 + 安全官 F-16（主理人裁定） |
| 13 | 🟡 | 系统性缺陷 | `web/app.py` `do_GET` **36 个分支** | 混用 `path`（已剥 query）与 `self.path`（含 query），其中 **30 个用错变量**；全部 fail-closed（404），**无安全影响**；`:6344` 注释承诺「带 `?v=` 的缓存刷新也要认」而实现做不到 | 全链改用 `path`。**做法按安全官升级后的结构性方案**：先把重复了十几遍的 containment 判断抽成单一 `_contained(base, rel)`（只实现一次、只测一次），再重构路由——这样重构在**结构上碰不到**安全检查，而不是靠 checklist 让人记住。已验证该重构本身不改变攻击面（`/assets/../../web/.env` 改前改后都 404） | 安全官 F-15（实测数字，评审员估的 ~40/4 作废） |
| 13b | 🟡 | 变更耦合风险 | 本次 617+/171− | 4 组改动（Qwen2.1 支持 / strip_apply / server.py 中间件 / 删除清理）混在一个工作区，回滚时无法只退一组；`sd.py:384` 那条一旦回退，Qwen2.1 的 `image_slots` 会**静默失效而非报错** | 拆 4 个独立 commit + 在 PR 描述里写清四组耦合关系；跑一次 `tests-unit/execution_test` | 安全官 F-19 + 评审员 P4 |
| 14 | 🟡 | 正确性 | `comfy_extras/nodes_model_patch.py:601` | `getattr(comfy.model_prefetch, ...)` 而本文件从未 import 该模块，单独 import 抛 `AttributeError`，靠导入顺序掩盖 | 补一行 `import comfy.model_prefetch` | 评审员 #3 |
| 15 | 🟡 | 部署安全 | Neo4j 配置 | Neo4j 监听全部网卡 + 可猜口令（`comfyui123`） | 绑 `127.0.0.1` + 改口令 | 安全官 F-06 |
| 16 | 🟡 | 配置漂移 | `启动全部.bat:63,65,71,75` / `验证.bat:8` | Neo4j 端口写 **7688**（真实 7690）→ 上线前自检脚本给**假阴性**，运维会去修不存在的问题 | 改 6 处字符串为 7690 | 调查员 B2 |
| 17 | 🟡 | 配置漂移 | `web/app.py` / `web/studio_server.py` | 两份 `_load_env` 语义不同（空值覆盖 vs 不覆盖）；`MYSQL_PASSWORD` 有 3 个来源 | 合并为一份，`MYSQL_PASSWORD` 只留 `.env` | 调查员 B2 |
| 18 | 🟡 | 错误通路 | `web/app.py` 25 处 / 26 处 `pass` | `str(e)` 直出（泄露库表名、绝对路径、内网 URL）；26 处吞异常；`print` 不走 `app/logger.py` | 加 `_user_error()` 映射；6 处关键 `pass` 改 `_log` | 调查员 B4 + 安全官 F-08 |
| 19 | 🟡 | 日志 | `director.log` / `comfyui.log` | 前者 GBK、后者 UTF-8；当前实例日志根本没落盘 | `_log` 改 `logging` + `RotatingFileHandler(encoding="utf-8")` | 调查员 B5 |
| 20 | 🟡 | 分层只接一半 | `web/studio/**` vs `web/app.py` | `/api/v2` 接了 studio、`/api/studio` 自己实现；ports 覆盖 5/7；两套错误格式 | ports 补 2 个 Protocol + 改 2 行 import | 调查员 B1 |
| 21 | 🟡 | 安全头/泄露 | 9081 全部响应 | 缺安全响应头 + 版本泄露；`/internal/logs`、`/internal/folder_paths` 未鉴权泄露绝对路径 | 加 `X-Content-Type-Options` 等 4 个头；internal 路由限 loopback | 安全官 F-07/F-09/F-12 |
| 21b | 🟡 | 可用性 | `web/app.py` GET 全路径 | GET 零鉴权零限速，每条连接占一个线程；`/api/assets/list?limit=50000` 单次 **14.7s** 打满服务；叠加 #2 后浏览器跨站可触发 | `limit`/`cursor` 加边界校验 + 限速 + 列表接口分页上限 | 安全官 F-17/F-18 |
| 22 | 🟢 | 状态归属 | `web/app.py:2775` 等 | `_MODEL_SET` 跨进程猜显存状态无锁；`_object_info_cache` 只填不失效 | 加锁 3 行、清缓存 3 行 | 调查员 B3 |
| 23 | 🟢 | 交付卫生 | 根目录 | 15 个 bat（含 4 个 `.bak`）、幽灵端口 9083、硬编码盘符、自动弹两个浏览器 | 删 4 个脚本；9083→9082；改相对路径 | 调查员 B6 |
| 24 | 🟢 | 版本控制 | `.gitignore` | 75 条未跟踪项（含 7MB mp4、完整 ComfyUI 副本、chrome 分发）未忽略，`git add -A` 会污染仓库 | 补 `.gitignore` 7 条 | 评审员 P3 |
| 25 | 🟢 | 可维护性 | 本次 617+/171− | 一次性混合了 Qwen2.1 支持 / strip_apply / server.py / 删除清理 四件事，无法二分回滚 | 拆 4 个 commit | 评审员 P4 |
| 26 | 🟢 | 双契约（**判为自洽，不改**） | `app/assets/**` vs `web/app.py:6549` | 生产恒 503（全仓 0 处传 `--enable-assets`），导演台走自己的文件系统实现。**QA 与调查员结论冲突，主理人裁定：这是自洽的双契约，不是架构失误**——导演台本来就是为「不带 `--enable-assets`」写的。真风险是**将来谁为了用上 assets 去加这个开关**，就会让一套从未端到端跑过的系统上线 | 不删、不启用；在验收清单写明「assets 功能不在本次范围」，并在 `启动全部.bat` 该行加一行注释说明为何不加此开关 | QA §4.3 + 调查员 A4（主理人裁定） |

---

## 3. QA 测试结果

### 3.1 测试执行矩阵（生产运行时 Python 3.10.20）

| 套件 | 通过 | 失败 | 跳过 | 错误 | 归因 |
|---|---|---|---|---|---|
| `tests-unit` 全量 | **1407** | **4** | 15 | 0 | 4 个失败 = 环境不匹配（2 离线 GitHub、2 Windows mimetypes） |
| 耗时 | — | — | — | — | **129 秒** |

### 3.2 失败明细

| # | 用例 | 失败原因 | 归因 | 处置 |
|---|---|---|---|---|
| 1-2 | `app_test/frontend_manager_test.py` | 离线环境取不到 GitHub 版本信息 | 环境不匹配 | 联网或注入 mock 后应转绿；不算缺陷 |
| 3-4 | `folder_paths_test`（`.ppm` / `.webp`） | Windows `mimetypes` 注册表差异导致 MIME 判断不同 | 环境不匹配 | 用例应改为显式注入 MIME 表；不算缺陷 |

> 判据：4 个失败的失败点都在**环境调用**而非**断言逻辑**，且不涉及本次 18 文件改动中的任何一行。**没有一条是实现漂移。**

### 3.3 冒烟结果

| 项 | 命令 | 结果 |
|---|---|---|
| 导入 | 逐层 import `server` / `app.*` / `api_server.*` / `comfy_extras.nodes_qwen` / `comfy.ldm.qwen_image21` | **10/10 OK** |
| 路由注册 | 构造路由表后 dump URL 列表 | **199 条注册 / 100 条无重复** |
| 契约 | `app/assets/api/routes.py` 响应字段 vs `web/static/app.js` 读的字段（6 个端点） | 全部一致 |
| 前端静态 | `node --check web/static/*.js` | 4 个文件全过 |
| 迁移 | `alembic heads` / `history` | **单一 head、线性链** |
| R-1 | dump 出 `/api/api/jobs*` 6 条垃圾路由 | 真实缺陷，功能影响 0 |

### 3.4 覆盖率盲区（比通过率更重要）

| 关键路径 | 有无测试 | 风险 | 建议最小补测 |
|---|---|---|---|
| **`web/app.py` 全文件（8244 行）** | **无** | **高**——本次 3 条阻塞项都在这里 | 至少覆盖：中断/取消、素材写、删除、来源校验 |
| `app/assets/**`（544 用例） | 有，但**生产默认不启用**（`启动全部.bat:114` 无 `--enable-assets`） | 中——测的是关掉的代码 | 明确「启用/不启用」两种启动下的验收口径 |
| ffmpeg 拼接 / 字幕叠加 | 无 | 中 | 一条 2 镜头拼接的最小用例 |
| Neo4j 写入 / 自动匹配 | 无 | 中 | 断连降级用例 |
| ComfyUI `/prompt` 提交与轮询 | 无 | 中 | mock `/history` 的超时与失败分支 |

### 3.5 发布建议

**🟡 有条件发布，无 🔴 阻塞。** 条件：① 修完 P0 三条（MySQL 收监听、9081 加来源校验、`_sync_asset_stores` 空列表不删表）；② 补 `web/app.py` 关键路径最小回归；③ 在有真实权重的机器上跑一次 `VAELoader` + 一次出片。

> **QA 的自我限定（原文保留，很重要）**：「**不能拿 1407 passed 当上线许可**——那 1407 个用例跑的是**默认不启用**的代码；这次没上线的部分（`--enable-assets` 那一整套）仍是零覆盖。」

---

## ✅ 行动清单

| # | 行动 | 负责方 | 紧急度 | 期望完成 |
|---|------|--------|--------|---------|
| 1 | 删 `root@'%'`，`mysqld` 加 `--bind-address=127.0.0.1`，口令改强随机并移出 bat | 部署/运维 | **P0** | 上线前（0.5h） |
| 2 | 导演台接入 `create_origin_only_middleware()`，**落点写在 `handle_one_request` 一处**（别写进 `do_GET`/`do_POST`——`do_PATCH` 是继承来的，会静默绕过）；`_body()` 强制 `application/json` + 体量上限 | 后端 | **P0** | 上线前（2h） |
| 2c | `_sync_asset_stores()` 空列表时**直接 return**；`_mysql_ensure()` 的 `DROP TABLE` 改成报错降级，禁止自动删表 | 后端 | **P0** | 上线前（0.3h） |
| 3 | `_comfy_cancel_prompt` 传 `{"prompt_id": prompt_id}`，无 prompt_id 时不发中断 | 后端 | **P1** | 上线前（0.5h） |
| 4 | 声明素材库唯一权威（建议 MySQL），studio 侧取消 JSON 写权限；`assets_tags.json` 进 `.gitignore` | 后端 | **P1** | 上线前（1h） |
| 5 | `启动全部.bat` 改为探测 mysqld 可执行路径/进程名而非端口，并打印实际 datadir | 部署 | **P1** | 上线前（0.5h） |
| 6 | **默认引擎改为本地 Ollama，云端改显式点选**；删除 `ProxyHandler({})` 绕代理 | 产品/后端 | **P1** | **上线前必须拍板**（口径决定，改代码 0.5h） |
| 7 | 用真实 `wan2.2_vae.safetensors` 跑 `VAELoader` 验 `latent_channels==16`；补 `import comfy.model_prefetch`；修 `injection_layers` 步长 | 引擎 | **P2** | 上线前（1h） |
| 8 | 617+/171− 拆 4 个 commit；75 条未跟踪项补 `.gitignore`；打包脚本补排除清单 | 后端 | **P2** | 上线前（1h） |
| 9 | 补 3 条回归用例：① `Origin: evil.example` + `text/plain` 的 POST 必须 403（照 `tests-unit/security_test` 现有 6 个 GHSA 用例的写法）；② `/internal/files/{directory_type}` 路径穿越必须 400；③ `/interrupt` 带错 `prompt_id` 时**不得**中断正在跑的任务 | QA | **P2** | 修完 #2/#3 后（0.5h） |
| 10 | 给 `/api/assets/list` 的 `limit`/`cursor` 加边界校验与分页上限，堵住 14.7s 线程占用 | 后端 | **P2** | 上线前（0.5h） |
| 11 | 抽 `_contained(base, rel)` 单一判定后，再重构 `do_GET` 的 36 个分支 | 后端 | **P2** | 上线后（2h） |
| 12 | 清掉 `server.py:821/919/971/989` 的 `/api` 双前缀，删 6 条 `/api/api/jobs*` 垃圾路由 | 后端 | **P2** | 上线后（0.2h） |

**其余 14 条技术债**（配置漂移 7688/7690、日志编码、错误通路、死脚本、分层只接一半、缺失 kill switch、`_MODEL_SET` 无锁等）建议上线后一周内清完，全部为「小」工作量。

**上线前必须由人在真实机器上确认的两件事**（工具侧无法代劳）：
1. 用真实 `wan2.2_vae.safetensors` 跑一次 `VAELoader`（本机是 62 字节占位符，验不了）。
2. 跑一次完整出片（H3 或 Wan2.2 任一），确认拆 commit 后引擎链路无回归。

---

## 🔁 回滚预案

| 触发条件 | 回滚动作 | 验证 |
|---|---|---|
| **素材库条数突然变 0 / 标签全丢** | 立即停 9081，从 `comfyui_assets.sql` 或 MySQL 备份恢复 `assets` 表；同时给 `_sync_asset_stores()` 打上「空列表 return」补丁再启 | `SELECT COUNT(*) FROM assets` 恢复原值；前端素材库卡片回来 |
| 上线后 30 分钟内出现「任务被莫名中断」 | 还原 `web/app.py` 的 `_comfy_cancel_prompt` 改动（单函数，2 行） | 在 8188 跑一个长任务，导演台点取消，任务不应停 |
| 素材库出现缺行/串行 | 停 9082（studio_server），只保留 9081 单写者；必要时用 `assets_tags.json.bak_*` 回滚标签 | `SELECT COUNT(*) FROM assets` 与前端列表条数一致 |
| MySQL 修复后其他项目报连不上 | 说明有外部依赖 `root@'%'`；为该业务单独建库+账号，**不要恢复** `root@'%'` | 各业务用自己的账号连通 |
| 引擎层生成异常（VAE/ControlNet） | 按 commit 粒度回滚 Qwen2.1 支持块（`comfy/latent_formats.py`、`supported_models.py`、`model_detection.py`、`qwen_image21/**`） | 用 H3/Wan2.2 既有工作流各跑一次出片 |

**回滚前提**：本次改动必须先按 P2-8 拆成 4 个独立 commit，否则无法粒度回滚——这也是评审员把「拆 commit」列为发布前置条件的原因。

---

## 附录 A：判据——为什么 3 条 🔴 + 4 条 🟠 都长一个样

四份独立报告，19 + 19 + 11 + 1 条发现，去掉重复后剩下的阻塞项有同一个形状：**安全/正确性依赖「记得去做」，而不是依赖「结构上做不到错」。**

| 阻塞项 | 现状依赖什么 | 应该依赖什么 |
|---|---|---|
| MySQL 全网段裸露 | 依赖「运维记得别用默认口令」 | 默认 `--bind-address=127.0.0.1` + 不创建 `root@'%'` |
| 9081 无来源校验 | 依赖「用户记得别点陌生链接」 | 中间件默认拒绝跨源（`server.py` 已有现成的） |
| `_sync_asset_stores` 清表 | 依赖「记得 `assets/` 永远不为空」 | 空列表在代码里就 `return` |
| `/interrupt` 全局中断 | 依赖「记得只在自己有任务时点取消」 | `prompt_id` 必填，缺了就不发 |
| 素材三份真相 | 依赖「记得别在 9082 上写素材」 | 只有一处有写权限 |
| `do_GET` 36 分支 | 依赖「记得别加 `?v=`」 | `path` 与 `self.path` 收敛成一个 |

**这条判据可以直接用来验收修复**：修完之后问一句「如果明天来一个不知道这些坑的人，他能不能把它弄坏？」能，就还没修好。

---

## ⚠️ 待完善 / 已知局限

- **`qwen_image21/model.py` 的 RoPE/位置编码数学未验证**：仓库内无参考实现可比对，评审员标「待确认」。这是唯一未覆盖的实质逻辑。
- **`wan2.2_vae.safetensors` 是 62 字节占位符**，无法实证 Qwen2.1 VAE 判别式不会误判既有 Wan 工作流。这条只能由用户在有真实权重的机器上验。
- **`.env` 里 `NEO4J_PASSWORD=comfyui123` 是否真是 7690 实例的密码未验证**（实例未起）。
- **真实端点冒烟受限**：检查时 8188/9081/7690 均未监听，HTTP 层验证改为导入/路由/契约/静态检查；安全官的两条 🔴 是他短时起服务后活体复现的。
- **未做性能与长稳测试**：本轮不含并发压测、显存泄漏长跑、ffmpeg 大批量拼接。
- **A6（清空 assets 表）是源码推断，未在真实库上执行验证**——我们对生产库只跑了 `SELECT`，没有真的去删表。判据是：`_mysql_run` 的错误被 `_` 丢弃、`ok` 在空列表时被置 `True`，因此该 DELETE 一定执行。**建议上线前在一份临时库上实跑一次确认。**
- **内网可接受风险**（安全官判定、建议只记录不修）：9081/8188 只绑 loopback 故无鉴权可接受；单机单用户场景下 IDOR 不成立。

---

## 📚 成员产出索引

- `deliverables/gstack/_raw/gstack-product-reviewer.md`（代码审查，19 条发现 + 逐条证据）
- `deliverables/gstack/_raw/gstack-security-officer.md`（安全审计，STRIDE + OWASP 表 + 16 条发现 + 修复路线图）
- `deliverables/gstack/_raw/gstack-qa-lead.md`（QA，测试执行矩阵 + 冒烟 + 覆盖率盲区）
- `deliverables/gstack/_raw/gstack-investigator.md`（通路调查，通路图 + 11 条四段式 + 死目录清单 + 优先级表）
- `deliverables/gstack/_raw/_engine.diff` / `_product.diff`（审查用的差异快照）

---

> 本报告由软件工坊 AI 协作生成，关键决策请由工程负责人复核。

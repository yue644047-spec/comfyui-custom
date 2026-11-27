# 不合理通路指正 · GStack 上线前全检

- 调查人：gstack-investigator（任务 #4）
- 时间：2026-10-26
- 范围：`D:/app/comfyui`（ComfyUI 0.34 fork + 导演台 + 产品后端）
- 方法：只读静态调查 + 运行态探测（`netstat` / `Get-CimInstance` / 日志字节分析）。**未改源码、未删文件、未起服务。**
- 校准依据：`AGENTS.md`（Architecture Boundaries / Interface Contracts / State Ownership / Engineering Style）、`技术架构.md`
- 标注约定：**已证实** = 有 `文件:行号` 或运行态证据；**未证实** = 推断，需实测才能定论。

---

## 0. 运行态基线（调查时刻实测，不是文档抄来的）

```
netstat -ano
  0.0.0.0:3306      LISTENING  pid 7780
  127.0.0.1:9081    LISTENING  pid 38260
  127.0.0.1:11434   LISTENING  pid 23764
  (8188 / 7690 / 7688 均无监听)

Get-CimInstance Win32_Process
  pid 7780  mysqld.exe
    "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqld.exe"
    "--defaults-file=C:\ProgramData\MySQL\MySQL Server 8.0\my.ini" MySQL80
  pid 38260 python.exe
    D:\app\comfyui\python_embeded\python.exe -s -u web/app.py
```

两条立刻要注意的事实：

1. **MySQL 跑的是「安装版服务 MySQL80」，不是 `启动全部.bat` 首选的便携版**（见 §2.A3）。
2. **ComfyUI(8188) 和 Neo4j(7690) 都没在跑**，但导演台(9081) 活着 —— 也就是当前这个进程是在「引擎不在」的状态下启动的，`_object_info_cache` / `_MODEL_SET` 这类进程内缓存此刻全是空/脏的（见 §2.B3）。

---

## 1. 系统实际通路总图（当前真实存在的边，不是设计图）

```mermaid
flowchart TB
  subgraph user["用户"]
    U["浏览器 127.0.0.1:9081"]
    U2["浏览器 127.0.0.1:8188"]
  end

  subgraph orch["编排层（进程 1：web/app.py, 8244 行, ThreadingHTTPServer）"]
    H["Handler(StudioHandler)<br/>app.py:6254"]
    G["_GEN_LOCK / _GEN_ACTIVE<br/>app.py:68-69  ← 进程内单飞"]
    MS["_MODEL_SET<br/>app.py:2775 ← 猜 ComfyUI 显存状态"]
    OI["_object_info_cache<br/>app.py:2450 ← 只填不失效"]
    LIB["asset_library.json + assets_tags.json<br/>app.py:919 / 3063"]
    MY["MySQL comfyui_assets.assets<br/>app.py:3166-3180 自建表"]
    NEO["Neo4j 7690<br/>app.py:3289"]
    OLL["Ollama 11434<br/>app.py:3695"]
    ST["studio 包<br/>只接 /api/v2/* 与 /media/*"]
    SDB["web/studio_data/studio.sqlite3"]
  end

  subgraph eng["引擎层（进程 2：main.py → server.py, aiohttp）"]
    PS["PromptServer<br/>/prompt /interrupt /free /queue /history"]
    Q["comfy_execution 队列 + execution.py"]
    AL["app/logger.py  ← 只收本进程日志"]
  end

  subgraph prod["产品后端层（被引擎 import 进进程 2）"]
    AR["app/assets/api/routes.py<br/>--enable-assets 未开 ⇒ 全 503"]
    IR["api_server/routes/internal<br/>挂载 /internal"]
    SQL["SQLite user/comfyui.db<br/>alembic_db/0001..0006"]
  end

  subgraph infra["外部服务"]
    MYS[("MySQL 3306<br/>安装版 MySQL80<br/>C:\ProgramData\...\Data")]
    MYS2[("MySQL 3306<br/>便携版 ..\tool\mysql8\data<br/>当前未启动")]
    N4[("Neo4j 7690")]
  end

  U -->|HTTP| H
  U2 -->|HTTP| PS
  H --> ST --> SDB
  H -.->|"实际连不上/兜底"| MYS2
  H --> NEO --> N4
  H --> OLL
  H -->|"POST /prompt"| PS
  H -->|"POST /interrupt （空 body！）"| PS
  H -->|"POST /free"| PS
  H -->|"GET /object_info 一次"| PS
  G -.->|"只保护本进程"| H
  MS -.->|"看不见这个进程的换模型"| PS
  PS --> Q
  PS --> AL
  PS --> AR --> SQL
  PS --> IR

  %% A6：同名 URL 两条线 + GET 触发写
  U -->|"GET /api/assets（前端实际走这条）"| H
  H -->|"list_assets() 读目录"| LIB
  H ==>|"GET 里起线程：全表 INSERT + DELETE NOT IN + 建图"| MY
  MY --> MYS
  U -.->|"若加反代 / 改白名单 → 静默空列表"| AR

  classDef bad fill:#ffe0e0,stroke:#c00,stroke-width:2px
  classDef danger fill:#ffcccc,stroke:#900,stroke-width:3px
  class H,MS,OI,AR,MYS2 bad
  class MY danger
```

图里标红的是本次要指正的核心：**`Handler` 一手抓六种状态**、**`_MODEL_SET` 跨进程猜状态**、**`app/assets` 整层被开关关掉却还挂在 server.py 上**、**MySQL 有两个 datadir**；加粗箭头那条是 A6 —— **一条 `GET` 请求触发三层写，目录为空即整表清空**。

---

## 2. 不合理通路清单

按「阻塞上线 → 技术债」排序。

---

### A1【阻塞】素材库有**三份真相**，且两份 JSON 被两个进程无锁对写

#### ① 现状

```
        ┌────────────────────── 进程1 导演台 9081 ──────────────────────┐
        │                                                              │
  入库 →│ _index_library_asset(rel, tags)      app.py:1158-1176        │
        │   ├─ 写 web/assets_tags.json   (整文件读改写, json.dump)     │
        │   ├─ _mysql_set_asset(...)  → MySQL comfyui_assets.assets   │
        │   └─ _neo4j_index_assets(...) → Neo4j Asset-Tag 图           │
        │                                                              │
  复用 →│ library_seed(a) / _library_save()   app.py:993-999           │
        │   └─ 写 web/asset_library.json  (tmp + os.replace)           │
        │       锁 = LIBRARY_LOCK = threading.Lock()  ← 仅进程内       │
        └──────────────────────────────────────────────────────────────┘

        ┌────────────────────── 进程2 studio_server 9082（可独立起）────┐
        │ LocalAssetLibrary.publish()   studio/infrastructure/library.py│
        │   ├─ _save_library()  tmp + os.replace                       │
        │   └─ _save_tags()     tmp + os.replace                       │
        │       锁 = self.lock = threading.Lock()  ← 也是仅进程内      │
        └──────────────────────────────────────────────────────────────┘

        ┌────────────────────── 第三份（死）──────────────────────────┐
        │ app/assets/**  →  SQLite user/comfyui.db                     │
        │   表 assets / asset_references / tags  (alembic_db/0001..0006)│
        │   --enable-assets 未开 ⇒ 全 503，见 A4                        │
        └──────────────────────────────────────────────────────────────┘
```

证据：

| 位置 | 内容 |
|---|---|
| `web/app.py:919` | `LIBRARY_FILE = .../web/asset_library.json` |
| `web/app.py:3063` | `TAGS_FILE = .../web/assets_tags.json` |
| `web/app.py:1158-1176` | `_index_library_asset`：一次入库写**三处**（JSON 标签 / MySQL / Neo4j），注释自述「入库的三件事」 |
| `web/app.py:3166-3180` | `CREATE TABLE IF NOT EXISTS assets (id BIGINT AUTO_INCREMENT, path VARCHAR(512) UNIQUE, tags TEXT, ...)` |
| `web/app.py:993-999` | `with LIBRARY_LOCK: ... tmp ... os.replace(tmp, LIBRARY_FILE)` |
| `web/studio/runtime.py:37-39` | studio 共用**同一对** JSON：`library_file=web/asset_library.json`, `tags_file=web/assets_tags.json` |
| `web/studio/infrastructure/library.py:7` | 注释断言「**权威是本地文件**（asset_library.json 条目 + assets_tags.json 标签 + assets/ 下的图）」 |
| `web/studio/infrastructure/library.py:92` | `self.lock = threading.Lock()` |
| `app/assets/database/models.py:27` | `__tablename__ = "assets"`（同名的第三张表） |
| `app/database/db.py:63` | `db_path = .../user/comfyui.db` → `sqlite:///` |
| `web/.gitignore:3` | 忽略 `asset_library.json`，但 **`assets_tags.json` 被 git 跟踪**（`git status` 里是 `M assets_tags.json`） |

#### ② 为什么不合理

- **AGENTS.md `State Ownership`**：「Keep state and capability flags on the object that owns the behavior using them.」素材事实的所有者应是数据库，现在却是「JSON 是权威」（studio 注释）+ 「MySQL 是事实」（`技术架构.md:95`）两个互相矛盾的声明并存。
- **AGENTS.md `Architecture Boundaries`**：「Keep identity mapping, persistence bookkeeping ... in the layers that own those jobs.」素材 id 的生成规则被抄了两份：`web/app.py:905-911 _entity_id` 与 `web/studio/infrastructure/library.py:48 entity_id` —— 同一算法两处实现，改一处必然漂移。
- 两把锁都是 `threading.Lock()`，**只管自己进程**。导演台(9081) 和 studio_server(9082) 各自 `read → modify → os.replace`，中间没有任何跨进程互斥。

#### ③ 后果（用户能感知的现象）

1. **素材凭空消失**：用户在 9081 点「入库」写入实体 X（app.py 读全量→改→replace），与此同时 9082 侧 `publish()` 也在读全量→改→replace。后写的那份覆盖前一份，X 静默丢失，页面上「刚加的素材没了」。`os.replace` 只保证文件不损坏，**不保证不丢更新**。
2. **检索结果和界面对不上**：JSON 里有条目、MySQL 里没行（或反之）。`_mysql_load_assets()`（app.py:3226）返回 None 时调用方回退本地（见 3227 行注释），于是同一份素材在「MySQL 在线」和「MySQL 掉线」两种状态下**名字/id 不同**。
3. **`assets_tags.json` 是 git 跟踪文件**，每次运行都改它 → 工作区永远脏，且 `git checkout` 会把用户刚打的标签回滚掉。
4. 三份表都叫 `assets`（MySQL / SQLite / 无），排查时极易看错库。

#### ④ 最小改法

按 AGENTS.md「Keep changes small and direct」：

1. **删掉 studio 侧那份 JSON 写权限**：`web/studio/infrastructure/library.py` 的 `publish()` 改为「只读 + 调导演台已存在的写接口」，或直接把 `_save_library` / `_save_tags` 删掉，改为调用 `web/app.py` 暴露的 `library_save`。理由：`runtime.py:37-39` 已经刻意共用同一份文件，说明**设计意图就是单写者**，现在是两个写者。
2. **`assets_tags.json` 加进 `web/.gitignore`**（和 `asset_library.json` 对齐），停止版本化运行时数据。
3. **在 `技术架构.md:95` 与 `library.py:7` 之间只留一句权威声明**，另一处删掉。推荐留「MySQL 是事实，JSON 是缓存」，因为 `_record_asset_usage`（app.py:3212）只在 MySQL 里记使用信息，JSON 装不下。
4. `app/assets/**` 的处理见 A4，不在这里重复。

> 不建议现在做「统一到一个仓储层」的重构 —— 那违反 `Engineering Style`「Prefer practical fixes over broad architecture work」。

---

### A2【阻塞】`/interrupt` 用空 body 全局中断，会打断**别人的**任务；而引擎本来就支持定向

> ⚠️ 这条推翻了线索里的原假设：**`/free` 是安全的，`/interrupt` 才是凶手。**

#### ① 现状

```
导演台点「取消」
   ↓
cancel_running_gen()                        web/app.py:146-158
   ├─ 有本进程任务 → job["abort"].set()
   └─ 没本进程任务 → _comfy_cancel_prompt("")   ← 注意：prompt_id 传的是空串
                        ↓
        _comfy_cancel_prompt(prompt_id)      web/app.py:126-145
           ├─ POST /api/jobs/{id}/cancel      （id 为空时是 /api/jobs//cancel）
           └─ POST /interrupt  {"}"}          ← app.py:139，空 body，无条件执行
                        ↓
        server.py:1187-1208
           prompt_id = json_data.get('prompt_id')   → None
           if prompt_id: ... 定向中断 ...
           else:
               logging.info("Global interrupt (no prompt_id specified)")
               nodes.interrupt_processing()          ← 打断当前正在跑的**任何** prompt
```

证据：

| 位置 | 内容 |
|---|---|
| `web/app.py:139` | `_post(base + "/interrupt", {})` —— body 是空 dict，没带 `prompt_id` |
| `web/app.py:149-151` | `if not job: return {"ok": True, ..., "stopped": _comfy_cancel_prompt("")}` —— 导演台自己没任务时**照样**去中断 |
| `server.py:1187-1204` | 引擎**支持** `{"prompt_id": ...}` 定向：不匹配就 `logging.info("Prompt ... is not currently running, skipping interrupt")` 并跳过 |
| `server.py:1205-1208` | 没传 `prompt_id` 就走 `nodes.interrupt_processing()` 全局中断 |
| `server.py:1221-1227` | `/free` 只是 `prompt_queue.set_flag("unload_models"/"free_memory")`，**不改执行状态**，由队列在空闲时消费 → 安全 |

#### ② 为什么不合理

- **AGENTS.md `Interface Contracts`**：「Keep public methods aligned with the interface expected by their callers.」引擎已经把「定向中断」做出来了（`prompt_id` 参数），调用方却用最钝的那个分支。这是典型的「接口有能力、调用方不用」。
- 更根本的：`_GEN_ACTIVE`（app.py:69）是**导演台进程内的**单飞锁。它管不住另外三条提交通路：
  - ComfyUI 网页端(8188) 手动 Run
  - `流程搭建台` 的 `/api/wf/run`（app.py:2692）
  - studio 的 `ComfyImageGenerator`（`studio/infrastructure/comfy.py:44`）
  - 以及 `_submit_and_wait`（app.py:5504，**不经过 `_gen_acquire`**，见 B3）
- **AGENTS.md `Architecture Boundaries`**：「Do not leak ... queue, ... execution concerns into unrelated layers」—— 导演台在自己进程里维护一份「谁在占显卡」的影子状态，去猜引擎队列，正是这条禁止的事。

#### ③ 后果（用户能感知的现象）

1. 用户在 8188 手动跑一个 20 分钟的 H3 长镜，同时在 9081 里发现「生成」按钮是灰的，随手点了一下「取消」→ **8188 那个长镜被中断，进度全丢**，用户只会说「它自己停了」。
2. 流程搭建台正在出图，导演台有人点了取消 → 搭建台任务变成「已取消」，日志里是 `Global interrupt`，两边都对不上因果。
3. 反过来：导演台的任务被 8188 的中断杀掉后，`_comfy_prompt_state` 判定 `gone`，返回「ComfyUI 连接中断，任务已结束」（app.py:2848），用户看到的是连接问题，实际是被人中断。

#### ④ 最小改法

改 **1 行**：把 prompt_id 传下去。

```python
# web/app.py:139
_post(base + "/interrupt", {"prompt_id": prompt_id} if prompt_id else {})
```

并在 `app.py:149-151` 那个「本进程没任务」分支里**不要调 `_comfy_cancel_prompt`**（或只调 `/api/jobs/{id}/cancel`），因为此时导演台根本不知道要取消谁。共 2 处改动，`server.py` 一行不用动。

---

### A3【阻塞】MySQL 有两条互斥的部署通路，两个 datadir 各自持有一份 `comfyui_assets`

#### ① 现状

```
通路 1（启动全部.bat 首选，便携版）
  启动全部.bat:29-30
    MYSQLROOT=%~dp0mysql8          → 不存在
    MYSQLROOT=%~dp0..\tool\mysql8  → 存在（含 data\ 和 comfyui_assets.sql）
  启动全部.bat:42  mysqld --datadir="..\tool\mysql8\data" --port=3306
  启动全部.bat:56  mysql ... comfyui_assets < ..\tool\mysql8\comfyui_assets.sql

通路 2（安装MySQL.bat，Windows 服务）
  安装MySQL.bat:9-11
    BASEDIR=C:\Program Files\MySQL\MySQL Server 8.0
    DATADIR=C:\ProgramData\MySQL\MySQL Server 8.0\Data
  安装MySQL.bat:33  sc.exe ... --install MySQL80 --defaults-file=%CFGDIR%\my.ini
  修复启动MySQL.bat:7-8  net start MySQL80 / 修 my.ini

判定谁在跑：启动全部.bat:24
  powershell "exit [int][bool](Get-NetTCPConnection -LocalPort 3306 ...)"
  if errorlevel 1 ( echo MySQL: 已在运行 ; goto mysql_done )
  ← 只看 3306 有没有人监听，不看是谁、不看 datadir
```

运行态实测（§0）：**pid 7780 是通路 2 的安装版**，`--defaults-file=C:\ProgramData\MySQL\MySQL Server 8.0\my.ini`。

补充事实：`..\tool\mysql8\` 下确实有 `data\`、`comfyui_assets.sql`、`my.ini`、`server\` —— 便携版是**能起来的一套完整第二实例**。

#### ② 为什么不合理

- **AGENTS.md `Architecture Boundaries`**：「Keep each layer focused on the concepts it owns.」数据目录的所有者必须唯一；现在「同一逻辑库 `comfyui_assets`」有两个物理所有者。
- `启动全部.bat:24` 的探测语义是「端口占用 = 我的服务在跑」，这是**用副作用当身份**。3306 上的可能是安装版、便携版、别的项目 MySQL、Docker 映射 —— 代码分不清。
- 根目录 `my.ini`（`basedir=C:/Program Files/MySQL/...`）和 `..\tool\mysql8\my.ini`（便携版）描述**两个不同的 basedir**，`安装MySQL.bat:33` 在 `%SRC%\my.ini` 缺失时回退用根目录这份 —— 于是「哪份 ini 生效」取决于 `mysql8\server` 是否存在。

#### ③ 后果（用户能感知的现象）

1. **换台机器素材库就「空」了**：A 机器上跑的是安装版（数据在 `C:\ProgramData`），打包迁移到 B 机器，`启动全部.bat` 发现 3306 空闲 → 起便携版 → 读 `..\tool\mysql8\data` 里那份**旧的/空的** `comfyui_assets` → 用户看到「素材库全没了」，但文件其实在 `assets\` 目录里。
2. **同一台机器上两个实例可能同时存在**：先跑 `安装MySQL.bat`（服务自启），再手动停掉服务跑 `启动全部.bat` → 便携版占 3306，`C:\ProgramData` 那份数据「消失」，反之亦然。用户无从判断当前连的是哪一份。
3. `修复启动MySQL.bat` 只修通路 2，用户按它修完发现「素材还是不对」，因为实际在用的是通路 1（或反之）。
4. `启动全部.bat:45-52` 会把 root 密码**强改成 123456**（`ALTER USER ... BY '123456'`），对另一个项目的 MySQL 也照改。

#### ④ 最小改法

1. `启动全部.bat:24` 的探测从「3306 是否监听」改成「**是不是我们的 mysqld**」：
   ```bat
   powershell -NoProfile -Command "$c=Get-NetTCPConnection -LocalPort 3306 -State Listen -EA SilentlyContinue|Select -First 1; if($c){$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$c.OwningProcess); if($p.CommandLine -notmatch 'comfyui|tool.mysql8'){Write-Host '[警告] 3306 被非本项目 MySQL 占用：'; Write-Host $p.CommandLine; exit 2}}"
   ```
   命中 2 就**停下来报错**，不要静默 `goto mysql_done`。
2. 在 `启动全部.bat` 顶部把 `MYSQL_DATADIR` 打印出来（一行 `echo`），让用户一眼看到连的是哪个 datadir。
3. 把 `修复启动MySQL.bat` / `安装MySQL.bat` 合并成「只在便携版缺失时用一次」的安装器，并在文件头写死一句：「本项目的 MySQL 是 `..\tool\mysql8`，不要用 Windows 服务版」。

---

### A4【阻塞】`app/assets/**` 整层在生产**永远是 503**，但 `server.py` 仍硬 import 它

#### ① 现状

```
main.py（启动参数来自 启动全部.bat:114）
  '-s','main.py','--disable-pinned-memory','--use-sage-attention','--verbose','INFO','comfyui.log'
  ← 没有 --enable-assets
        ↓
server.py:257-260
  if args.enable_assets:
      register_assets_routes(self.app, self.user_manager)   # 真启用
  else:
      register_assets_routes(self.app)                      # 只挂路由
      asset_seeder.disable()
        ↓
app/assets/api/routes.py:91-99
  def register_assets_routes(app, user_manager_instance=None):
      global USER_MANAGER, _ASSETS_ENABLED
      if user_manager_instance is not None:
          USER_MANAGER = user_manager_instance
          _ASSETS_ENABLED = True        # ← 不传就永远 False
      app.add_routes(ROUTES)
        ↓
app/assets/api/routes.py:52-60
  @_require_assets_feature_enabled
  async def wrapper(request):
      if not _ASSETS_ENABLED:
          return _build_error_response(503, "SERVICE_DISABLED", ...)
```

同时 `server.py:443-459` 的上传钩子里，`if args.enable_assets:` 也恒假 → `register_file_in_place` 永不执行。

#### ② 为什么不合理

- **AGENTS.md `Architecture Boundaries`**：「Keep each layer focused on the concepts it owns. Do not leak ... persistence ... into unrelated layers.」`server.py`（引擎层）第 48 行直接 `from app.assets.api.routes import register_assets_routes`，把产品后端的素材域拉进引擎层；`server.py:59` 同理拉进 `api_server.routes.internal`。这是引擎层对产品层的**反向依赖**。
- **AGENTS.md `Engineering Style`**：「Delete obsolete code aggressively when newer infrastructure makes it useless. Remove dead fallbacks ... Do not leave dead branches, unreachable code, or functions that are never called.」这一整层（`app/assets/{api,services,database,scanner,seeder}.py` + `alembic_db/versions/0001..0006`）在默认启动下是**不可达代码**，却还在维护、还在跑 alembic 迁移。
- 更要紧的是：它和 `web/app.py` 的 MySQL 素材库是**两套完全不同的素材模型**（SQLite + blake3 hash + asset_references vs MySQL + path + tags TEXT），却都叫「素材库」。文档 `技术架构.md:95` 只提 MySQL 那套，`app/assets` 在文档里**一个字都没有** —— 说明它已经脱管。

#### ③ 后果（用户能感知的现象）

1. 任何代码/脚本若调用 `/api/assets/*`，得到 `503 {"error":{"code":"SERVICE_DISABLED"}}`，但错误信息是英文且提示 `--enable-assets`，与产品语言体系不一致。
2. **`alembic_db/` 迁移每次启动都会执行，即使 `--enable-assets` 没开** —— 已证实：

   ```python
   # main.py:494-500
   def setup_database():
       try:
           if dependencies_available():
               init_db()                                  # ← 不受 --enable-assets 门控
               if args.enable_assets:                     # ← 只有 seeder 受门控
                   if asset_seeder.start(roots=("models", "input", "output"), prune_first=True, ...):
   # main.py:554
   setup_database()
   ```

   于是每次 `启动全部.bat` 都会走 `app/database/db.py:173 _init_file_db()` → `command.upgrade(config, target_rev)` → 在 `user/comfyui.db` 上建/升级 `assets` / `asset_references` / `tags` 五张表，并留下 `user/comfyui.db.bkp` 与 `user/comfyui.db.lock`。实测该文件已存在 **151552 字节**（`user/comfyui.db`，2026-08-30），旁边确实有 `comfyui.db.lock`。
   **这是一个用户完全不知道存在的数据库文件**，且它的 schema 由 6 个 alembic 版本维护 —— 而它的全部读写入口（`app/assets/api/routes.py`）都是 503。
3. 未来有人「顺手打开 `--enable-assets`」→ 立刻多出第三套素材真相（A1 的第 3 份），且 `assets` 表名与 MySQL 那套撞名，排查成本爆炸。

#### ④ 最小改法

二选一，**不要留在中间态**：

- **方案 A（推荐，符合 `Engineering Style`）**：确认 `app/assets/**` 在本项目里没有产品价值（`技术架构.md` 完全没提），**整层删除**，同时删 `server.py:48`、`server.py:257-260`、`server.py:443-459` 三处引用与 `alembic_db/versions/0001..0006`。工作量：中（要确认没有外部调用方）。
- **方案 B（若确定要保留上游能力）**：在 `启动全部.bat:114` 加 `--enable-assets`，并在 `技术架构.md` 补一节说明它与 MySQL 素材库的分工。但这会**主动制造** A1 的第三份真相，不推荐。

无论哪个方案，`server.py:48` 那条 import 都该移出引擎层（改成 `main.py` 装配时注入），这是 AGENTS.md 明确的分层要求。

---

### A5【阻塞】打包脚本把 ~1.1GB 垃圾打进迁移包，同时**丢掉** `user/comfyui.db`

#### ① 现状

```
make_package.ps1
  $exclDirs = .venv .git _build temp input output
  robocopy $src $Target /E /MT:16 /R:1 /W:1 ... /XD $exclDirs __pycache__ /XF *.log *.pyc *.pyo *.db *.db.lock *.db-wal *.db-shm
```

排除清单之外、**会被打进包**的目录（实测大小）：

| 目录 | 文件数 | 体积 | 运行时引用 |
|---|---|---|---|
| `_ui-check/` | 364 | 201 MB | **0 处** |
| `_deploy/` | 863 | 199 MB | **0 处** |
| `chrome-win64/` | 310 | 433 MB | `启动全部.bat:142` |
| `comfyui_browser/` | 837 | 221 MB | `启动全部.bat:143` |
| `_cnet_probe/` | 48 | 10 MB | **0 处** |
| `_backup_cnet_20261014/` | 2 | 1 MB | **0 处** |
| `comfyui/chrome-win64/` | — | 5 MB | **0 处**（bat 用的是 `%~dp0chrome-win64`） |
| `.pytest_tmp_*` ×6 + `.tmp_split_ab` | — | — | **0 处** |
| 根目录 `*.zip` ×5 | — | ~50 MB | **0 处** |
| `Desktop 2026.09.26 - 09.05.13.01.mp4` | 1 | 7 MB | **0 处** |
| `neo4j-comfyui/`（含 data） | — | 大 | `neo4j-comfyui.bat` |
| `undefined/` | 1 | — | **0 处** |

同时 `/XF *.db` 意味着 **`user/comfyui.db` 不会进包**；而 `web/studio_data/studio.sqlite3` 后缀不是 `.db`，**会进包**（含用户项目数据）。

#### ② 为什么不合理

- **AGENTS.md `Architecture Boundaries`**：「A PR that spreads one feature across unrelated loaders, nodes, execution, server, and frontend code needs a clear architectural reason」—— 交付树同理：迁移包应该是「运行所需的最小闭包」，现在是「工作目录全量镜像 + 随意挑的几条排除」。
- 排除规则用后缀（`*.db`）而不是语义，导致**同类的两个数据文件命运相反**（`user/comfyui.db` 被丢、`studio.sqlite3` 被打包）。

#### ③ 后果（用户能感知的现象）

1. 迁移包体积多出 ~1.1GB，内网拷贝/刻盘时间翻倍；`_ui-check` 里还有整站 HTML 快照（`_ui-check/modao-download/whale-director/overview.html`），属于**设计稿泄露**。
2. 到了目标机器，`_deploy/` `_ui-check/` 里的 `.py` 会被 `启动全部.bat:109` 那个「扫描 `%~dp0` 下所有 `*.py` 看谁比进程新」的逻辑扫到 → 每次启动都提示「ComfyUI 运行中的代码早于磁盘最新修改，建议重启」，**假告警**。
3. `studio.sqlite3` 带着**开发机上的项目数据**到客户机器；`user/comfyui.db` 缺失则 A4 那套一旦启用会重新建空库。
4. 包里带 `neo4j-comfyui/data` 时，目标机若已有 Neo4j 数据目录会冲突。

#### ④ 最小改法

`make_package.ps1` 的 `$exclDirs` 补 8 项，`/XF` 补 2 条：

```powershell
$exclDirs = @(
  (Join-Path $src ".venv"), (Join-Path $src ".git"), (Join-Path $src "_build"),
  (Join-Path $src "temp"), (Join-Path $src "input"), (Join-Path $src "output"),
  # 新增
  (Join-Path $src "_deploy"), (Join-Path $src "_ui-check"), (Join-Path $src "_cnet_probe"),
  (Join-Path $src "_backup_cnet_20261014"), (Join-Path $src "comfyui_browser"),
  (Join-Path $src ".pytest_cache"), (Join-Path $src "undefined")
)
# /XF 追加 *.zip *.mp4 ；并去掉 *.db（改为显式排除 user\comfyui.db）
```

注意 `chrome-win64` **不要排除**（`启动全部.bat:142` 依赖它做便携浏览器兜底），但应在 `技术架构.md` 里写清它是可选的。

---

### A6【阻塞】`/api/assets` 同名 URL 两套契约、两个数据源；且 `GET` 会**删表**

> 线索来源：gstack-qa-lead 冒烟时发现（其报告 §3.3 / §4.1）。已逐条复核，并补出一个更严重的后果。

#### ① 现状

```
GET http://127.0.0.1:9081/api/assets        ← 前端唯一在用的一条
  web/app.py:6549
    self._send(200, {"ok": True, "assets": list_assets()})
        ↓
  web/app.py:2962-2977  list_assets()
    os.walk(ASSETS_DIR)  ← 直接读文件系统，不经任何数据库
    返回 [{"name","path","size","mtime"}]     ← 无 id、无 tags、无 hash
    末尾：threading.Thread(target=_sync_asset_stores, args=(out,), daemon=True).start()

GET http://127.0.0.1:8188/api/assets        ← 生产环境永远不会被前端请求到
  app/assets/api/routes.py:303  @ROUTES.get("/api/assets")
        ↓
  list_assets_page(owner_id=..., include_tags=..., limit=..., offset=..., sort=...)
        ↓
  SQLite user/comfyui.db  (assets / asset_references / tags)
    返回 {"assets":[{"id","hash","display_name","tags":[...],"preview_url","created_at"}],
          "total","has_more","next_cursor"}   ← 无 path、无 size、无 mtime
```

前端侧证据（全部指向 9081 那套）：

| 位置 | 内容 |
|---|---|
| `web/static/app.js:2199` | `var r = await api("/api/assets");` → `renderAssets(r.assets \|\| [])` |
| `web/static/app.js:2202` | `renderAssets` 里读 `item.path`（9081 契约才有 `path`） |
| `web/static/app.js:2252,2303,2310,2319,2330,2356,2533,5644,5648,5810` | 9 处 `/api/assets*`，全部是导演台自己实现的路径 |
| `app/assets/api/routes.py` 全文 | **0 处**被 `web/static/**` 引用 |

**当前为什么没串**：`web/app.py:6341` 的透传白名单只有 `("/api/v2/", "/media/")`，`/api/assets` 不在其中，所以两条线各在各的端口。但这层保护是**隐式的**：任何一条 nginx `location /api/ { proxy_pass 8188 }`、或前端 dev server 的 `/api` 整体转发，立刻变成「同一个 URL 返回完全不同的 JSON」，而 `renderAssets` 写的是 `r.assets || []`（app.js:2202），**不报错、静默渲染空列表**。

**更严重的一层（本次新增，QA 报告里没有）**：`GET /api/assets` 是一条**会删库的读请求**。

```python
# web/app.py:2976   每次 GET 都起线程（节流判断在子线程里，线程照起不误）
threading.Thread(target=_sync_asset_stores, args=(out,), daemon=True).start()

# web/app.py:2980-3015
def _sync_asset_stores(assets):
    global _LAST_ASSET_SYNC, _LAST_ASSET_FP
    now = time.time()
    if now - _LAST_ASSET_SYNC < 30:      # 2984  节流
        return
    ...
    ok2 = False
    if _mysql_ensure():
        rows = []
        for a in assets: rows.append(...)
        if rows:
            ok, _ = _mysql_run("INSERT INTO assets ... ON DUPLICATE KEY UPDATE ...")   # 2998
        else:
            ok = True                                                                   # 3000  ← 空列表也算成功
        if ok:
            paths = ",".join(_sql_quote(a["path"]) for a in assets)                     # 3002  ← 空列表 → ""
            _mysql_run("DELETE FROM assets WHERE path NOT IN (%s)" % (paths or "''"))   # 3003  ← 返回码被丢弃
            ok2, out = _mysql_run("SELECT path,name,tags FROM assets")
```

`list_assets()` 在 `os.path.isdir(base)` 为假时返回 `[]`（2967）。于是：

```
assets 目录暂时不可读 / 为空 / ASSETS_DIR 指错
        ↓
list_assets() 返回 []
        ↓
_sync_asset_stores([]) → rows == [] → ok = True（2999-3000）
        ↓
paths = "" → paths or "''" == "''"
        ↓
DELETE FROM assets WHERE path NOT IN ('')      ← 整张表全删
```

**节流还有竞态**：`_LAST_ASSET_SYNC` / `_LAST_ASSET_FP`（3074-3075）是模块级全局，由**每请求一个新线程**读改写，无锁。两个并发 GET 同时通过 2984 的 30s 判断 → 两个线程并发跑全表 `INSERT ... ON DUPLICATE KEY UPDATE` + `DELETE ... NOT IN`。

#### ② 为什么不合理

- **AGENTS.md `Architecture Boundaries`**：「Do not leak UI, API, workflow, queue, **persistence**, telemetry, model-loading, node, or execution concerns into unrelated layers just because it is convenient to pass data through them.」`list_assets()` 的职责是「列目录」，它现在**顺手写了 MySQL 和 Neo4j** —— 持久化关注点漏进了读路径。
- 同一条：「Keep identity mapping, persistence bookkeeping, ... in the layers that own those jobs.」`_sync_asset_stores` 做的事（文件系统 → MySQL → 再读回 MySQL → Neo4j）是**一个独立的对账作业**，应该有明确的触发点（定时任务 / 显式 `/api/assets/resync`），而不是挂在 `GET` 上。
- **HTTP 语义**：`GET` 必须是安全（safe）的。现在一次页面刷新 = 一次全表写 + 一次全表删 + 一次图重建。任何爬虫、任何预取、任何「刷新一下看看」都会触发。
- **`AGENTS.md Engineering Style`**：「Remove dead fallbacks ... defensive branches without a real failure mode.」这里正好相反：**有真实失败模式（空目录）但没有防御**，`ok = True`（3000）把「什么都没读到」当成「同步成功」。

#### ③ 后果（用户能感知的现象）

1. **素材库整表清空**：用户把 `assets\` 目录临时改名/移动（整理文件），或 `ASSETS_DIR` 环境变量写错，然后刷新页面 → `GET /api/assets` → `DELETE FROM assets WHERE path NOT IN ('')` → MySQL `comfyui_assets.assets` **全部行消失**（含 `used_count` / `used_by` / `last_used_at` 使用记录）。文件还在盘上，下次扫描会重新 `INSERT`，但**自增 id 全部变了**、**使用统计全丢**、**Neo4j 图里按 id 建的边全部悬空**。这是本报告里唯一一条「一次误操作即不可逆丢数据」的通路。
2. **`DELETE` 的返回码被丢弃**（3003），删失败也不报错、不记日志。
3. **素材页每次刷新都在写库**：打开素材库 → 后台线程跑 `INSERT` 全量 + `DELETE NOT IN` + Neo4j 图重建。素材多时（`assets\` 下几百个文件）每次刷新都有可感知的卡顿，MySQL 与 Neo4j 的写入量随页面刷新次数线性增长。
4. **并发刷新触发并发全表写**：节流无锁，多标签页同时刷新 → 两个线程同时 DELETE/INSERT，可能出现「A 线程删了 B 线程刚插的行」。
5. **契约漂移一旦暴露就是静默空列表**：将来任何人加反代/改透传白名单，`/api/assets` 变成 8188 的契约，前端 `r.assets || []` 拿到的是 `[{id,hash,display_name,...}]`，`item.path` 全是 `undefined` → 卡片全部渲染成空白，**没有任何报错**。
6. **544 个测试全绿但一行没在跑**：`app/assets/**` 的测试覆盖的是 8188 那套，生产前端走 9081 那套。这正是「测试很绿但代码没在跑」，也是 A4（整层 503）的另一面证据。

#### ④ 最小改法

分两步，都小：

1. **把写操作从 `GET` 里摘出来**（`web/app.py:2976` 删 1 行，新增 1 个接口）：
   ```python
   # list_assets() 末尾删掉这行
   # threading.Thread(target=_sync_asset_stores, args=(out,), daemon=True).start()

   # 新增：显式对账入口，前端在「入库/删除/重命名」之后调一次
   elif self.path == "/api/assets/resync":
       threading.Thread(target=_sync_asset_stores, args=(list_assets(),), daemon=True).start()
       self._send(200, {"ok": True}); return
   ```
   再在 `app.js` 的 4 个写操作（`/api/assets/delete` 2252、`/api/assets/tag` 2319、`/api/assets/tag_manual` 2330、`/api/assets/upload` 2356）之后各补一行 `api("/api/assets/resync")`。**共 6 行改动。**

2. **给 `DELETE` 加空集守卫 + 检查返回码**（`web/app.py:3001-3004`）：
   ```python
   if ok and assets:                                  # ← 空列表不删
       paths = ",".join(_sql_quote(a["path"]) for a in assets)
       ok3, _ = _mysql_run("DELETE FROM assets WHERE path NOT IN (%s)" % paths)
       if not ok3: _log("素材索引对账删除失败")
       ok2, out = _mysql_run("SELECT path,name,tags FROM assets")
   ```
   **4 行改动，这一条单独做也能挡住「一次误操作清库」。**

3. （可选，防契约漂移）把 `web/app.py:6341` 的透传白名单改成**显式拒绝**而不是显式放行：`/api/assets` 若被转发到 8188，前端应立刻炸而不是静默空列表 —— 在 `renderAssets`（app.js:2202）加一句 `if (list.length && list[0].path === undefined) { toast("素材接口契约不匹配", "err"); return; }`。**3 行。**

> 不建议现在把两条 `/api/assets` 合并成一条 —— 那要动 8188 那套的 544 个测试和 `app/assets/**` 整层，属 A4 的范畴，中改动。

---

### B1【技术债】编排层「建了分层包但只接了一半」

#### ① 现状

```
web/app.py:6254   class Handler(StudioHandler):        ← 继承
web/app.py:6337   if path.startswith(("/api/v2/", "/media/")): return super().do_GET()
web/app.py:6616   if path.startswith("/api/v2/"):       return super().do_POST()
        ⇒ studio 包只服务 /api/v2/* 与 /media/*

但同一个 studio 能力，app.py 自己又开了两个门：
web/app.py:6318   GET  /api/studio/project   → self.studio_bridge.sync(...)
web/app.py:6580   POST /api/studio/assets    → 改 st["assets"] → self.studio_bridge.sync(...)
        ⇒ 同一次 sync 有两条入口，一条在 studio 里，一条在 8244 行文件里

studio 内部的 ports 也只接了一半：
web/studio/application.py:30  from .ports import (BlenderAutomation, CadAutomation, FileStore, ImageGenerator, ProjectRepository)
web/studio/application.py:28  from .infrastructure.graph import Neo4jAssetGraph        ← 具体实现
web/studio/application.py:29  from .infrastructure.library import KIND_TO_LIBRARY, ...  ← 具体实现 + 常量表
        ⇒ 7 个协作者里 5 个走 ports，2 个硬绑实现
```

`web/studio/ports.py` 定义了 6 个 Protocol（`ProjectRepository` / `StructuredModel` / `FileStore` / `ImageGenerator` / `BlenderAutomation` / `CadAutomation`），**没有** `AssetGraph` 和 `AssetLibrary` 的 Protocol —— 所以 `application.py` 只能直接 import 实现。抽象不是「没接上」，而是**建到一半停了**。

#### ② 为什么不合理

- **AGENTS.md `Architecture Boundaries`**：「Shared core modules should depend only on lower-level primitives and their own domain concepts. Higher-level product concepts belong at the caller, adapter, service, or UI/API boundary.」`StudioService` 是 application 层，依赖 `Neo4jAssetGraph`（infrastructure）是**反向依赖**。
- **AGENTS.md `Engineering Style`**：「Add abstractions only when they remove real repeated logic or match an existing ComfyUI pattern.」`ports.py` 现在只覆盖 5/7，属于「加了一半的抽象」，比不加更贵 —— 读者要同时理解 Protocol 和具体类两条路径。
- `KIND_TO_LIBRARY` / `LIBRARY_TO_KIND` 这两个**领域映射表**放在 `infrastructure/library.py`（适配器）里，被 `application.py` import —— 领域知识落到了适配器层。

#### ③ 后果

1. 换素材后端（比如把 Neo4j 换成纯 MySQL）要改 `application.py`，而不是只改 `runtime.py` 的装配 —— 分层没起到隔离作用。
2. `/api/studio/*` 与 `/api/v2/*` 两套入口对同一份数据做 sync，参数校验/错误码不一致：`/api/studio/assets` 出错返回 `400 {"ok":false,"error":str(exc)}`（app.py:6614），`/api/v2/*` 返回 `{"error":{"code":...}}`（studio_server.py:265）。前端要写两套错误处理。
3. `_deploy/` 之外没有任何测试覆盖 `ports`，改坏不会被发现。

#### ④ 最小改法

1. `web/studio/ports.py` 补两个 Protocol（`AssetGraph`、`AssetLibrary`），`application.py:28-29` 改成 `from .ports import AssetGraph, AssetLibrary`。**不改任何实现类**，只改 import 来源 + 补 12 行 Protocol。工作量：小。
2. `KIND_TO_LIBRARY` / `LIBRARY_TO_KIND` 从 `infrastructure/library.py` 移到 `domain.py`（领域常量归领域）。工作量：小。
3. `/api/studio/project` 与 `/api/studio/assets` 这两个门：确认前端在用哪个，**删掉另一个**（`Engineering Style`：「remove ... duplicate nodes, legacy entry points」）。工作量：小（要先 grep `web/static/app.js`）。

> 不建议现在把 `web/app.py` 拆文件 —— 那违反 `Keep changes small and direct`，也不是本次上线阻塞项。

---

### B2【技术债】配置通路分裂：`.env` 两个 loader、端口三处不一致、密码三处不一致

#### ① 现状

**（a）`.env` 有两个独立加载器，语义不同**

| 位置 | 覆盖策略 |
|---|---|
| `web/app.py:42-57` | `if k and (k not in os.environ or not os.environ[k]): os.environ[k] = v` ← **空值也覆盖** |
| `web/studio_server.py:19-31` | `if key and key not in os.environ: os.environ[key] = value` ← **空值不覆盖** |

`web/studio/runtime.py` 自己**不加载** `.env`，完全依赖上面两个之一先跑过。若 `studio` 被独立 import（测试、脚本），所有 `STUDIO_*` / `NEO4J_*` / `OLLAMA_*` 都走代码默认值 → 静默连到不同的服务。

**（b）Neo4j 端口：5 处写，2 处对、3 处错**

| 位置 | 值 | 对错 |
|---|---|---|
| `neo4j-comfyui/conf/neo4j.conf:5` | `server.bolt.listen_address=:7690` | ✅ 真实监听 |
| `web/.env:4` | `NEO4J_URI=bolt://localhost:7690` | ✅ |
| `web/app.py:3289` | 默认 `bolt://localhost:7690` | ✅ |
| `启动全部.bat:63,65,71,75` | **7688** | ❌ 探测/启动/提示全是 7688 |
| `验证.bat:8` | **7688** | ❌ 上线前自检会给**假阴性** |
| `web/.env.example:16` | **7688** | ❌ 新机器照抄就错 |

`neo4j-comfyui.bat` 注释自己写明：「moved off 7688/7475, which the 'gllm' instance already owns」—— **7688 是另一个项目的 Neo4j**。

**（c）MySQL 密码：3 处写**

| 位置 | 值 |
|---|---|
| `启动全部.bat:120` | `$env:MYSQL_PASSWORD = '123456'` |
| `web/.env:8` | `MYSQL_PASSWORD=123456` |
| `web/app.py:3069` | 默认 `""`（注释还写着「默认 root 无密码」，3065 行） |

**（d）字体：两套来源**

`web/app.py:252` 默认 `C:/Windows/Fonts/simhei.ttf`；`启动全部.bat:120` 传 `$env:FONT = $root/web/fonts/simhei.ttf`。`web/fonts/` 存在 → 生产用仓库内字体，`web/run.bat` 启动时用系统字体。字幕渲染在两台机器上可能不一样。

**（e）`E:\fromD\model` 硬编码**

`启动全部.bat:96`：`if not defined OLLAMA_MODELS if exist "E:\fromD\model" set "OLLAMA_MODELS=E:\fromD\model"` —— 换机器必失效，且失败时**不报错**，Ollama 用默认目录起，模型全丢。

#### ② 为什么不合理

- **AGENTS.md `State Ownership`**：「Prefer direct attributes with clear defaults over implicit feature detection through arbitrary child attributes.」配置值应当有**唯一来源**；现在同一语义值有 3-5 个来源，且优先级靠「谁先写 `os.environ`」决定。
- **AGENTS.md `Engineering Style`**：「Remove dead fallbacks, migration paths, unused options, compatibility branches that are no longer needed.」`web/app.py:3281-3305` 的 `candidates` 兜底逻辑（配置地址连不上就试 7690）是**用代码兜配置 bug**，应当修配置而不是留兜底。
- 两个 `_load_env` 的语义差异（空值覆盖 vs 不覆盖）是隐形 bug 源：`.env` 里 `QWEN_VL_API_KEY=`（空）在 app.py 下会被写入 `os.environ["QWEN_VL_API_KEY"]=""`，在 studio_server 下不会。

#### ③ 后果

1. `验证.bat`（名字叫「验证」，是上线前自检脚本）永远打印「Neo4j 未运行 - 角色图功能不可用」，即使 7690 活得好好的 → **运维会去修一个不存在的问题**，或者干脆不信这个脚本。
2. `启动全部.bat` 每次都打印「Neo4j: console 模式启动 bolt://127.0.0.1:7688」，用户按这个地址连 → 连到 gllm 项目的库，看到一堆无关图。
3. 手动 `python web/app.py` 起服务（无 `.env` 场景，如干净 clone）→ `MYSQL_PASSWORD=""` → MySQL 认证失败 → `_mysql_ensure()` 返回 False → **素材库静默降级成 JSON**，用户以为入库成功了，其实 MySQL 一行没写。
4. 换台机器（无 `E:\fromD\model`）→ Ollama 起来但没模型 → AI 拆分镜全部回退正则，用户看到「AI 拆得很差」而不是「模型没加载」。

#### ④ 最小改法

1. **端口改 3 处字符串**：`启动全部.bat:63,65,71,75` 与 `验证.bat:8` 的 `7688` → `7690`；`web/.env.example:16` → `7690`。工作量：小（10 分钟）。
2. **合并 `_load_env`**：删掉 `web/studio_server.py:19-31` 的那份，改为 `from app import _load_env`（或抽到 `web/config.py` 20 行）。工作量：小。
3. **`web/app.py:3281-3305` 的 candidates 兜底删掉**，改成连不上就 `_log` 报错（配置已修，兜底不再需要）。工作量：小。
4. **`MYSQL_PASSWORD` 只留 `.env` 一处**，`启动全部.bat:120` 的 `$env:MYSQL_PASSWORD` 删掉（`.env` 由 `_load_env` 加载）。工作量：小。
5. `E:\fromD\model` 那行改成「找不到模型目录就 `echo [警告] 并 pause`」，不要静默。工作量：小。

---

### B3【技术债】状态归属错位：跨进程猜状态、只填不失效的缓存、5 个无界 job 表、`getattr` 探测

#### ① 现状

**（a）`_MODEL_SET` 缓存的是「另一个进程」的显存状态**

```python
# web/app.py:2775
_MODEL_SET = {"files": frozenset()}

# web/app.py:2790-2805
def _post_prompt(graph, client_id):
    files = _graph_models(graph)
    if files and _MODEL_SET["files"] and files != _MODEL_SET["files"]:
        q = _get(base + "/queue")
        if not (q.get("queue_running") or q.get("queue_pending")):
            _post(base + "/free", {"unload_models": True, "free_memory": True})
    _MODEL_SET["files"] = files          # ← 无锁写
    return _post(base + "/prompt", {...})
```

**（b）`_object_info_cache` 只填不失效**

```python
# web/app.py:2450, 2455-2461
_object_info_cache = {}
def _get_object_info():
    if not _object_info_cache:
        try:
            _object_info_cache.update(_get(COMFY_URL + "/object_info"))
        except Exception:
            pass
    return _object_info_cache
```

**（c）5 个无界、进程内、重启即丢的 job 表**

`app.py:69 _GEN_ACTIVE`、`717 _ASSET_STAGE_CACHE`、`755 AUTO_JOBS`、`2117 ASSET_VIEW_STATUS`、`2626 WF_JOBS`。全部是 `{}` 或 dict 字面量，无淘汰、无上限、无持久化。

**（d）`getattr` 探测子对象决定父级控制流**（AGENTS.md:79-82 明令禁止）

```python
# web/app.py:6209
repo = getattr(getattr(Handler, "studio_bridge", None), "repository", None)
if repo is None: return studio_pid, []
# web/app.py:6216
files = getattr(Handler.runtime, "files", None)
```

**（e）`_submit_and_wait` 绕过生成位**

```python
# web/app.py:5504-5506
def _submit_and_wait(graph, timeout=1500):
    r = _post_prompt(graph, "bridge")     # ← 没有 _gen_acquire
```
对比另两处：`app.py:2692`（流程搭建台）和 `app.py:2829`（`_submit_prompt`）都先 `_gen_acquire`。调用点：`app.py:5969`（整板/过渡帧）。

#### ② 为什么不合理

- **AGENTS.md `State Ownership`**：
  - 「Keep state and capability flags on the object that owns the behavior using them.」→ `_MODEL_SET` 描述的是 **ComfyUI 进程**的显存里有哪些权重，状态属于引擎，导演台不该缓存。
  - 「Avoid probing child objects with `getattr(child, "...", default)` to decide parent-level control flow. If parent code needs to branch on a capability, initialize an explicit parent-owned field when the child is constructed or attached.」→ (d) 是**逐字违反**。`Handler.studio_bridge = None`（6255）已经是父级字段，但代码又去 `getattr` 挖 `studio_bridge.repository` 和 `Handler.runtime.files`。
- **AGENTS.md `Interface Contracts`**：「Do not add compatibility parameters ... unless they are read by current code.」`getattr(..., None)` 的默认值就是兼容垫片。
- **AGENTS.md `Architecture Boundaries`**：「Treat `execution.py` as one example of this rule: it should consume the prompt graph and execution-relevant state ... and not know about workflow ids ...」反向同理：编排层不该维护执行队列的影子。

#### ③ 后果

1. **「换模型卸载」时灵时不灵**：用户在 8188 网页端手动换了个模型跑一次 → `_MODEL_SET` 不知道 → 导演台下次提交认为「模型没变」→ 不卸载 → 那个 214s 的慢速问题**原样复现**。日志里看不出原因（`_log` 只在卸载时打一行）。
2. **ComfyUI 重启后 `_object_info_cache` 是脏的**：新增的自定义节点（如 `TextEncodeQwenImage21`，`技术架构.md:85` 说这是手补的）如果是在导演台启动之后装上的，`build_graph` 用的还是旧 schema，可能拼出引擎不认识的图 → 提交被拒，错误信息是 `ComfyUI 拒绝这次提交`（app.py:2747），用户不知道该重启导演台。
3. **并发提交**：`_submit_and_wait` 不走 `_gen_acquire` → 整板出片期间用户点单镜生成 → 两个 prompt 同时在队列里，`_MODEL_SET` 被两个线程无锁交叉写 → 卸载判断随机。
4. **job 表只增不减**：跑一天批量生成后 `WF_JOBS` / `AUTO_JOBS` 里堆几百条，导演台内存单调上涨；重启后所有「进行中」的任务状态消失，前端看到的是永远转圈的进度条。
5. `getattr` 探测让 `whitebox_outputs` 在 `studio_bridge` 未装配时**静默返回空表**（6210-6211），前端显示「没有白模产物」，而不是「功能未就绪」。

#### ④ 最小改法

1. `app.py:2790-2805`：`_MODEL_SET` 的读改写放进 `_GEN_LOCK`（或新增一把 `_MODEL_LOCK`）。**3 行改动**。更彻底的做法是删掉这个缓存、改成每次提交都读 `/system_stats` 里的实际加载列表 —— 但那是中改动，本次建议先加锁。
2. `app.py:2455-2461`：`_get_object_info()` 加一个「失败时清空缓存」的分支（`except` 里 `_object_info_cache.clear()`），并把 2459 那个 `pass` 换成 `_log`。**3 行**。
3. `app.py:6209,6216`：改成父级显式字段。`main()` 里已经有 `Handler.runtime` 和 `Handler.studio_bridge`（8230-8231），在类定义处补 `runtime = None`，然后直接 `Handler.studio_bridge.repository`（不再 `getattr` 套娃）。**2 行**。
4. `app.py:5504`：`_submit_and_wait` 开头补 `err, job = _gen_acquire("整板")`，结束 `_gen_release`。**2 行**。
5. 5 个 job 表的淘汰：给 `AUTO_JOBS` / `WF_JOBS` 各加一句「超过 200 条就删最老的」（`collections.OrderedDict` + `popitem(last=False)`）。**每个 3 行**。

---

### B4【技术债】错误通路：25 处把系统异常原文回给前端，26 处吞异常，日志不走 `app/logger.py`

#### ① 现状

**（a）`str(e)` 直出前端** —— `web/app.py` 共 **25 处**：

```
2931  3552  3616  3651  3676  6129  6326  6339  6445  6614  6858  6879
6961  7017  7049  7108  7230  7408  7609  7684  7704  8110  8121  8189  8219
```

其中 3 处是真 500：`6326`、`6339`、`8219`（`self._send(500, {"ok": False, "error": str(e)})`）。

**（b）`except ...: pass`** —— `web/app.py` 共 **26 处**，典型：

```
56   except Exception: pass        ← _load_env 吞掉 .env 读取失败
240  except Exception: pass
1900 1919 1943 1958  except Exception: pass
2459 except Exception: pass        ← _get_object_info 吞掉 /object_info 失败
3367 3396 3407 3475  except Exception: pass   ← Neo4j 相关
3637 3670  except Exception: pass  ← LLM 调用
3962 except KeyError: pass
5370 except OSError: pass
5824 except Exception: pass
```

**（c）日志不走统一 logger**

```python
# web/app.py:72-73
def _log(msg):
    print("[%s] %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg), flush=True)
```

`app/logger.py` 是引擎层的统一日志（`main.py:20 setup_logger`、`main.py:610 print_startup_warnings`），被 `api_server` / `app/database` / `app/frontend_management` 使用，`/internal/logs`（`api_server/routes/internal/internal_routes.py:24,30`）读的就是它。**导演台一行都不进这个管道。**

#### ② 为什么不合理

- **AGENTS.md `Architecture Boundaries`**：「Keep identity mapping, persistence bookkeeping, history updates, telemetry, response shaping, and UI state in the layers that own those jobs.」`response shaping` 归 API 边界；把 `str(SQLAlchemyError)` 原样塞进 `{"error": ...}` 是**没有做 response shaping**。
- **AGENTS.md `Engineering Style`**：「Remove ... debug prints」+ 「Code must look hand-written for this repository. Changes that read like generic AI-generated code will be rejected automatically: ... defensive branches without a real failure mode」—— 26 个 `except: pass` 正是「没有真实失败模式的防御分支」的反面：**有真实失败模式，但被吞了**。
- `app/logger.py` 存在且完善（`ColoredFormatter`、`LogInterceptor`、`get_logs()` 环形缓冲），导演台却用 `print`。

#### ③ 后果

1. **素材删除失败**（线索里提到的已知问题）：`DELETE` 报错时前端弹 `error` 字段，内容可能是 `(pymysql.err.OperationalError) (1451, 'Cannot delete or update a parent row: a foreign key constraint fails ...')` —— 用户看不懂，且**泄露库名/表名/约束名**。
2. **26 个静默失败**：`.env` 读失败静默（app.py:56）→ 用户以为配了 `NEO4J_PASSWORD`，实际没生效；`/object_info` 失败静默（2459）→ 后面所有 `build_graph` 在空 schema 上工作，报错点离根因很远。
3. **导演台日志在 UI 里看不到**：用户在 ComfyUI 界面的日志面板（`/internal/logs`）里找不到任何导演台错误，只能去翻根目录 `director.log`（而这个文件还有编码问题，见 B5）。
4. `print` 到 stdout 在 `启动全部.bat:120` 被重定向到 `director.log`，**没有日志轮转**，`comfyui.log` 已经 510KB、`ollama.log` 53KB，长期运行会无限增长（`*.log` 虽在 gitignore 里，但磁盘会涨）。

#### ④ 最小改法

1. `web/app.py:72-73` 的 `_log` 改成同时进 `logging`：
   ```python
   import logging
   _LOGGER = logging.getLogger("director")
   def _log(msg):
       _LOGGER.info(msg)          # 由 main.py 的 setup_logger 统一接管（同进程时）
   ```
   导演台是独立进程，`app.logger` 不一定初始化，所以**最小改法**是 `logging.basicConfig(handlers=[RotatingFileHandler(...)])`。工作量：小。
2. **25 处 `str(e)` 只保留 `str(e)[:300]` 且加一层映射**：新增 8 行
   ```python
   def _user_error(e):
       _log("内部错误: %r" % (e,))
       if isinstance(e, (ValueError, KeyError)): return str(e)[:200]
       return "操作失败，请查看 director.log（%s）" % type(e).__name__
   ```
   然后把 `"error": str(e)` 换成 `"error": _user_error(e)`。工作量：小（25 处机械替换）。
3. **26 处 `except: pass` 里挑 6 处必须改的**（56, 2459, 3367, 3396, 3407, 3475），改成 `except Exception as e: _log(...)`。其余 OSError 类可保留。工作量：小。

---

### B5【技术债】日志双写 + 编码不一致：`director.log` 是 GBK，`comfyui.log` 是 UTF-8

#### ① 现状

```
启动全部.bat:114   ComfyUI → comfyui.log / comfyui.out.log / comfyui.err.log
启动全部.bat:120   导演台  → director.log / director.err.log

实测字节：
  director.log  = 73 63 72 69 70 74 2d 74 6f 2d 76 69 64 65 6f 20 b5 bc d1 dd cc a8 ...
                                                              └─ b5bc d1dd cca8 = 「导演台」的 GBK
  python -c "open('director.log','rb').read().decode('utf-8')"  → UnicodeDecodeError
  python -c "...decode('gbk')"  → "script-to-video 导演台 启动: http://127.0.0.1:9081"

另有两份并存的旧日志：
  web/server.out.log      305 B  2026-10-14   （web/run.bat 时代）
  web/server.err.log        0 B  2026-10-14
  web/server.*.log.20261009_204111       （已被手工轮转过）
  根 director.log          52 B  2026-10-20

当前 9081 进程 pid 38260 启动于 10-26，但 director.log 停在 10-20
  ⇒ 当前实例的 stdout 没有落盘（不是 启动全部.bat 起的）
```

#### ② 为什么不合理

- **AGENTS.md `Architecture Boundaries`**：「Do not leak ... telemetry ... into unrelated layers」—— 日志是运维边界的事，现在有三套互不相通的管道（`app/logger.py` 环形缓冲 / PowerShell 重定向到文件 / `print` 到无处可去）。
- 编码不一致本身是**已知坑的延伸**：线索里说「该 bat 必须 GBK+CRLF，用 UTF-8 写回会乱码」—— 现在这个坑从**脚本**蔓延到了**日志**。`Start-Process -RedirectStandardOutput` 在中文 Windows 上按 OEM(936) 写，而 Python 的 `print` 输出 UTF-8 字节，于是文件变成 GBK/UTF-8 混合体。
- `_log` 用 `print` 而不用 `logging`，直接导致编码问题不可控（`logging.FileHandler` 可以显式指定 `encoding='utf-8'`）。

#### ③ 后果

1. **`director.log` 用任何默认 UTF-8 的编辑器/`tail`/日志采集打开都是乱码** → 线上排障时运维第一反应是「日志坏了」，实际是编码。
2. 两份历史日志并存（`web/server.out.log` 与根 `director.log`），排障时**不知道该看哪份**；`web/server.err.log` 是 0 字节，会让人误以为「没有错误」。
3. 当前运行实例（pid 38260）的日志根本没落盘 → **现在这个 9081 进程出任何问题都无迹可查**。
4. `/internal/logs`（ComfyUI 界面的日志面板）只显示引擎日志，导演台的错误完全不在里面 → 用户在界面上看不到任何后端报错。

#### ④ 最小改法

1. `web/app.py` 顶部（`_log` 定义处）改成 `logging` + 显式 UTF-8：
   ```python
   import logging, logging.handlers
   _h = logging.handlers.RotatingFileHandler(
       os.path.join(_COMFY_ROOT, "director.log"),
       maxBytes=20*1024*1024, backupCount=3, encoding="utf-8")
   _h.setFormatter(logging.Formatter("[%(asctime)s] %(message)s", "%Y-%m-%d %H:%M:%S"))
   _LOGGER = logging.getLogger("director"); _LOGGER.setLevel(logging.INFO)
   if not _LOGGER.handlers: _LOGGER.addHandler(_h)
   def _log(msg): _LOGGER.info(msg)
   ```
   工作量：小（约 10 行）。**注意：这会改变日志写入方**，`启动全部.bat:120` 的 `-RedirectStandardOutput $log` 应改为 `$null`（否则 stdout 和文件双写）。
2. 删掉 `web/server.out.log*` / `web/server.err.log*` 四个文件，`web/.gitignore` 已忽略它们。工作量：小。
3. `启动全部.bat:120` 里 `-RedirectStandardError $errlog` 保留（崩溃栈还是需要），但 `-RedirectStandardOutput` 改成 `$null`。工作量：小。

---

### B6【技术债】启动通路：15 个 bat + 3 个 ps1，3 条 MySQL 路径，1 个幽灵端口

#### ① 现状

```
根目录 bat（15 个，含 2 个 .bak）：
  启动全部.bat          ← 唯一的生产入口
  启动全部.bat.bak      ← 9-14 的旧版
  停止全部.bat
  停止全部.bat.bak      ← 9-14 的旧版
  安装MySQL.bat         ← 通路 2（Windows 服务）
  修复启动MySQL.bat     ← 通路 2 的修理工
  验证.bat              ← 端口写错 7688（B2）
  检查界面.bat          ← 调 check_ui.ps1
  诊断启动.bat          ← 调 diag_start.ps1
  neo4j-comfyui.bat     ← 转发到 D:\app\neo4j\neo4j-project.bat
  run_h3.bat            ← 与 启动全部 重叠
  stop_comfyui.bat      ← 与 停止全部 重叠
web/ bat（3 个）：
  web/run.bat           ← 直接 python web\app.py，不设 MYSQL_PASSWORD/FONT
  web/启动ComfyUI.bat   ← 只起 ComfyUI
  web/停止服务.bat      ← 停 9081 和 **9083**
ps1（3 个）：
  make_package.ps1 / check_ui.ps1 / diag_start.ps1

幽灵端口：
  web/停止服务.bat:3   $ports = 9081,9083
  grep -rn "9083" 全项目 .py/.js/.json → 0 命中（只有 .venv 里的无关 JS 片段）
  web/studio_server.py:288  默认 STUDIO_PORT = 9082
  ⇒ 9083 不存在；9082 有代码但没有任何 bat 启动它

硬编码盘符：
  停止全部.bat:3  CommandLine -match 'D:.app.comfyui.(main|web.app).py'
  neo4j-comfyui.bat:2  home = D:\app\comfyui\neo4j-comfyui
  neo4j-comfyui.bat:18 call "D:\app\neo4j\neo4j-project.bat" comfyui
```

#### ② 为什么不合理

- **AGENTS.md `Engineering Style`**：「Delete obsolete code aggressively ... Do not leave dead branches, unreachable code, or functions that are never called.」`.bak` 文件、`run_h3.bat`、`stop_comfyui.bat` 都是「同功能的第二条路」。
- 「Preserve existing APIs ... unless the change is explicitly about replacing them」+ 「When compatibility is explicitly out of scope, remove compatibility-only aliases, duplicate nodes, legacy entry points, and preset wrappers instead of retaining parallel ways to perform the same operation.」—— 现在有 **3 条起 MySQL、3 条起 ComfyUI、3 条停服务** 的平行入口。
- `停止全部.bat:3` 用正则匹配**绝对路径**，迁移到别的盘/别的目录就静默失效（脚本打印「已停止」但没停）。

#### ③ 后果

1. 运维拿到交付包，面对 15 个 bat 不知道该点哪个；`修复启动MySQL.bat` 需要管理员权限、改的是 `C:\ProgramData`，而实际数据可能在 `..\tool\mysql8`。
2. `web/停止服务.bat` 停 9081/9083 —— 9083 永远「nothing listening」，用户以为脚本坏了；真正该停的 9082（如果起过）停不掉。
3. `停止全部.bat` 在非 D 盘部署时：8188/9081 端口 kill 生效（不依赖路径），但第二段正则匹配 `D:.app.comfyui` 失效 → **子进程残留**（例如 `Start-Process` 起的无窗口 python）。
4. `启动全部.bat:130` 打开 `http://127.0.0.1:9081`，`:143` 又打开 `http://127.0.0.1:8188` → 每次启动弹**两个浏览器窗口**，第二个还是 ComfyUI 原生界面（不是产品界面）。

#### ④ 最小改法

1. **删 2 个 `.bak`**（`启动全部.bat.bak`、`停止全部.bat.bak`）。工作量：小。
2. **`web/停止服务.bat:3` 的 `9083` → `9082`**。工作量：1 个字符。
3. **`停止全部.bat:3` 的盘符正则改成相对匹配**：
   ```powershell
   $_.CommandLine -match '(main|web[\\/]app)\.py'
   ```
   并加上 `-and $_.CommandLine -match [regex]::Escape($PSScriptRoot)` 之类的位置约束。工作量：小。
4. **`启动全部.bat:143` 删掉**（不要自动打开 8188 原生界面），或改成只在 9081 没起来时打开。工作量：小。
5. **`run_h3.bat` / `stop_comfyui.bat` 删掉**（与 `启动全部` / `停止全部` 功能重叠）。工作量：小。
6. `验证.bat:8` 的 7688 → 7690（与 B2 合并处理）。
7. `诊断启动.bat` / `检查界面.bat` + 对应 `.ps1` 移到 `tool/` 子目录（不作为交付面），并在 `技术架构.md` 注明。

---

## 3. 死脚本 / 死目录清单

`是否被引用` = 在运行时代码（`.py` / `.bat` / `.js` / `.html`）里能 grep 到路径或 import。

| 路径 | 类型 | 是否被引用 | 建议 |
|---|---|---|---|
| `启动全部.bat.bak` | 备份脚本 | 否 | **删** |
| `停止全部.bat.bak` | 备份脚本 | 否 | **删** |
| `run_h3.bat` | 脚本 | 否（与启动全部重叠） | **删** |
| `stop_comfyui.bat` | 脚本 | 否（与停止全部重叠） | **删** |
| `修复启动MySQL.bat` | 脚本 | 否（手动用） | 合并进 `安装MySQL.bat` 或**删** |
| `诊断启动.bat` + `diag_start.ps1` | 脚本对 | 仅 bat→ps1 内部 | **移出交付树**（→ `tool/`） |
| `检查界面.bat` + `check_ui.ps1` | 脚本对 | 仅 bat→ps1 内部 | **移出交付树**（→ `tool/`） |
| `验证.bat` | 脚本 | 否 | **修端口后留**（上线自检有价值） |
| `web/停止服务.bat` | 脚本 | 否 | **修 9083→9082 后留** |
| `_deploy/`（863 文件 / 199MB） | 目录 | **0 处** | **移出交付树** |
| `_ui-check/`（364 文件 / 201MB） | 目录 | **0 处**（含设计稿 HTML 快照） | **移出交付树** |
| `_cnet_probe/`（48 文件 / 10MB） | 目录 | **0 处** | **移出交付树** |
| `_backup_cnet_20261014/`（2 文件 / 1MB） | 目录 | **0 处** | **删** |
| `comfyui/`（内含 `chrome-win64/`，5MB） | 目录 | **0 处**（bat 用 `%~dp0chrome-win64`） | **删** |
| `undefined/`（`dsh_gen_active_test.py`） | 目录 | **0 处** | **删** |
| `api_server/utils/`（空目录） | 目录 | **0 处** | **删** |
| `.pytest_tmp_backend_audit_20261013` | 目录 | 否 | **删** |
| `.pytest_tmp_studio3d_20261013_01..05`（5 个） | 目录 | 否 | **删** |
| `.tmp_split_ab/` | 目录 | 否 | **删** |
| `ComfyUI-16后全部代码改动-20261020.zip` | 文件 | 否 | **移出交付树** |
| `ComfyUI-前端改动-20261020.zip` | 文件 | 否 | **移出交付树** |
| `导演台-旧版优化-20261020.zip` | 文件 | 否 | **移出交付树** |
| `补studio依赖-20261020.zip` | 文件 | 否 | **移出交付树** |
| `阅兵项目包-20261022.zip`（44MB） | 文件 | 否 | **移出交付树** |
| `ComfyUI-16后全部代码改动-20261020/`（目录版） | 目录 | 否 | **移出交付树** |
| `阅兵项目包-20261022/` | 目录 | 否 | **移出交付树** |
| `Desktop 2026.09.26 - 09.05.13.01.mp4`（7MB） | 文件 | 否 | **删** |
| `_dl_ref2va_int8.py` | 脚本 | 否（一次性下载脚本） | **移出交付树**（→ `tool/`） |
| `_serve_models.py` / `_serve_ref2va.py` | 脚本 | 否 | **移出交付树** |
| `_probe_vlm.py` | 脚本 | 否 | **移出交付树** |
| `_r.out` | 输出残留 | 否 | **删** |
| `hook_breaker_ac10a0.py` | 脚本 | ✅ `main.py:257,441,541,551` | **留** |
| `my.ini` | 配置 | ✅ `安装MySQL.bat:33` 回退源 | **留**（但需注明只服务安装版） |
| `chrome-win64/`（310 文件 / 433MB） | 目录 | ✅ `启动全部.bat:142` | **留，排除出迁移包** |
| `comfyui_browser/`（837 文件 / 221MB） | 目录 | ✅ `启动全部.bat:143`（浏览器 profile） | **留，排除出迁移包** |
| `neo4j-comfyui/`（含 data） | 目录 | ✅ `neo4j-comfyui.bat` | **留，排除出迁移包** |
| `mysql8/`（不存在） | — | — | 无需处理（`启动全部.bat:29` 的死分支，见 A3） |
| `..\tool\mysql8/`（便携 MySQL + data + sql） | 目录 | ✅ `启动全部.bat:30` | **留**，但需决策是否废弃（A3） |

**统计**：可删/可移出的目录 12 个、文件 16 个、脚本 7 个；合计 **约 1.15 GB** 不进入交付树。

---

## 4. 优先级表

| # | 通路问题 | 影响 | 最小改法 | 工作量 |
|---|---|---|---|---|
| **A6-2** | `GET /api/assets` 里 `DELETE FROM assets WHERE path NOT IN ('')`（`app.py:3003`），空目录即整表清空 | **一次误操作清空素材表**，自增 id 与使用统计不可逆丢失 | `if ok and assets:` 守卫 + 检查 DELETE 返回码 | **极小**（4 行） |
| **A2** | `/interrupt` 空 body 全局中断（app.py:139） | **打断别人正在跑的任务**，用户看到「它自己停了」 | 传 `{"prompt_id": prompt_id}`；无任务时不调 | **小**（2 行） |
| **A1** | 素材三份真相 + 两进程无锁对写 JSON | 素材静默丢失/串库；git 工作区永远脏 | studio 侧取消 JSON 写权限；`assets_tags.json` 进 gitignore；文档统一权威声明 | **小**（删 2 个函数 + 1 行 gitignore） |
| **A3** | MySQL 两条部署通路、两个 datadir | 换机器素材库「空了」；改 root 密码误伤别的项目 | `启动全部.bat:24` 探测进程名而非端口；打印 datadir | **小**（1 段 PowerShell） |
| **A6-1** | `/api/assets` 同名 URL 两套契约；`GET` 触发三层写 | 加反代即静默空列表；每次刷新都全表写库 | 写操作从 `GET` 摘到 `/api/assets/resync` | **小**（6 行） |
| **A4** | `app/assets/**` 生产恒 503，引擎仍硬 import | 死代码持续维护；544 个测试全绿但一行没在跑 | 整层删（含 `server.py` 3 处引用 + `alembic_db/0001..0006`） | **中** |
| **A5** | 打包脚本打 1.1GB 垃圾、丢 `user/comfyui.db` | 迁移包臃肿；假告警；开发数据外泄 | `make_package.ps1` 排除清单补 7 目录 + 2 后缀 | **小**（8 行） |
| **B2** | 端口 7688/7690 五处写三处错；密码三处 | `验证.bat` 假阴性；手动起服务素材静默降级 | 改 6 处字符串；合并 `_load_env` | **小**（10 分钟） |
| **B5** | `director.log` GBK、`comfyui.log` UTF-8；双份历史日志 | 排障时日志乱码/看错文件；当前实例无日志 | `_log` 改 `logging` + `RotatingFileHandler(encoding="utf-8")` | **小**（10 行） |
| **B4** | 25 处 `str(e)` 直出、26 处吞异常、`print` 不走 logger | 泄露库表名；静默失败无迹可查 | 加 `_user_error()` 映射；6 处关键 `pass` 改 `_log` | **小**（机械替换） |
| **B3** | `_MODEL_SET` 跨进程猜状态无锁；`_object_info_cache` 不失效；`getattr` 探测；`_submit_and_wait` 绕过生成位 | 「换模型慢」时灵时不灵；新节点装完不生效；并发提交 | 加锁 3 行；清缓存 3 行；`getattr`→父级字段 2 行；补 `_gen_acquire` 2 行 | **小** |
| **B6** | 15 个 bat / 幽灵端口 9083 / 硬编码盘符 / 弹两个浏览器 | 运维不知道点哪个；迁移后停不掉进程 | 删 4 个脚本；9083→9082；正则改相对；删自动开 8188 | **小** |
| **B1** | studio 分层只接一半（`/api/v2` 接了、`/api/studio` 自己实现；ports 覆盖 5/7） | 换后端要改 application 层；两套错误格式 | ports 补 2 个 Protocol + 改 2 行 import；领域常量移到 domain | **小** |

**阻塞上线的 6 条**：A6-2（一次误操作清库，**4 行就能挡**）、A2（打断任务）、A1（素材丢数据）、A3（换机素材丢）、A6-1（契约双份）、A4（死代码误开）、A5（交付包污染）。
**技术债 6 条**：B1–B6，全部是「小」工作量，可上线后一周内清完。

---

## 5. 明确标为「未证实」的一点

1. **`.env:6 NEO4J_PASSWORD=comfyui123` 是否真是 7690 实例的密码** —— `neo4j-comfyui.bat` 注释说「AUTH IS ENABLED on this instance」，但实例当前未启动（7690 无监听），无法验证。**需要启动 Neo4j 后 `cypher-shell -a bolt://127.0.0.1:7690 -u neo4j -p comfyui123` 试连才能定论。**
   若密码不对，`_neo4j_driver()`（app.py:3280-3305）会 `verify_connectivity()` 抛错 → 返回 `None` → 图谱检索全部静默返回空，用户看到「自动匹配素材图」永远匹配不到。

---

## 6. 与线索清单的逐条核对（含被推翻的假设）

| 线索 | 结论 |
|---|---|
| 1. 双份素材真相 | **成立且更严重** —— 是**三份**（JSON 对 / MySQL / SQLite），且两份 JSON 被两进程无锁对写。见 A1 |
| 2. 编排层两套 | **部分成立** —— `web/app.py` **确实**用了 studio 包（`class Handler(StudioHandler)`、`/api/v2/*` 全委托），不是「只 import 就另起一套」。问题在于**同能力两个门**（`/api/studio/*` vs `/api/v2/*`）+ studio 内部 ports 只覆盖 5/7。见 B1 |
| 3. 绕过引擎的提交通路 | **假设方向反了** —— `_post_prompt` 走的是**标准 HTTP `/prompt`**，没有绕过 `comfy_execution`/`execution.py`，也没重复实现队列。**`/free` 是安全的**（只 set_flag）。真正的凶手是 **`/interrupt` 空 body 全局中断**。见 A2 |
| 4. `file_operations.py` 重复实现 | **不成立** —— `api_server/utils/` 现在是**空目录**，功能没有被 `app/assets/helpers.py` 重新实现（后者只有 tag/hash/时间 5 个函数）。这是纯粹的残留空目录。见 §3 |
| 5. 状态归属错位 | **成立** —— `getattr` 探测 2 处（6209/6216）、`_MODEL_SET` 跨进程、`_object_info_cache` 不失效、5 个无界 job 表、7 处 `global`。见 B3 |
| 6. 配置通路 | **成立** —— 2 个 `_load_env`、Neo4j 端口 5 处写 3 处错、MYSQL 密码 3 处、字体 2 套、`E:\fromD\model` 硬编码。见 B2 |
| 7. 启动通路 | **成立** —— 15 个 bat（含 2 个 .bak）、3 个 ps1、3 条 MySQL 路径、幽灵端口 9083、硬编码 `D:\`、启动弹 2 个浏览器。见 B6 + A3 |
| 8. 打包/探针目录混入运行树 | **成立，且是「打包脚本没排除」而不是「运行时代码引用」** —— `_deploy`/`_ui-check`/`_cnet_probe`/`_backup` 全部 **0 处运行时引用**，但它们 **0 个被 git 跟踪**，所以问题是 `make_package.ps1` 用 robocopy 全量镜像时没排除。见 A5 |
| 9. 错误通路 | **成立** —— 25 处 `str(e)` 直出、26 处 `except: pass`、`_log` 用 `print` 不走 `app/logger.py`。见 B4 |
| 10. 日志双写 | **成立且更糟** —— 不只是双写，还**编码不一致**（`director.log` GBK / `comfyui.log` UTF-8），且当前运行实例的日志根本没落盘。见 B5 |
| **追加：`/api/assets` 双契约**（gstack-qa-lead 提供） | **成立，且比线索更严重** —— 不只是「同名 URL 两套契约」，`GET /api/assets` 本身会 `DELETE FROM assets WHERE path NOT IN (...)`，目录为空即**整表清空**。见 A6 |

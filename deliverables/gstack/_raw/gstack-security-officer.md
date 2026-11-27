# 安全审计报告 — GStack 上线前全检（任务 #2）

- **审计模式**：Comprehensive（全 14 阶段）
- **审计时间**：2026-10-26
- **审计对象**：`D:/app/comfyui`（ComfyUI 0.34 fork + 导演台 + 产品后端层）
- **威胁模型**：同网段内任意主机可发起攻击；同时按「本机浏览器可被恶意页面驱动」补一层
- **方法**：静态模式扫描（每条结论落到 `文件:行号`）+ 活体复现（起服务实测，跑完即停）
- **置信度门槛**：≥ 2（comprehensive 模式），每条标注 0–10

---

## 0. 一句话结论

**最严重的问题不在应用代码，在启动脚本**：`启动全部.bat` 把 MySQL 建成了 `root@'%'` / 口令 `123456` / `GRANT ALL ... WITH GRANT OPTION`，而 `mysqld` 未指定 `--bind-address` 因此监听 `0.0.0.0`。**已活体复现**：从本机网卡 IP 用 root/123456 登录成功，可见并完全控制 14 个库，其中 9 个与本项目无关（`brain_kg`、`chuanye_db`、`dsh_todo`、`equipment_governance`、`k12_learning`、`kg_brain`、`novel_kg`、`xiuxian` 等）。

应用层反而**比预期干净得多**：ComfyUI 8188 / 导演台 9081 / Studio 9082 / Ollama 11434 全部只绑 `127.0.0.1`，路径穿越做了正确的 `abspath + startswith(base + sep)` 校验（实测 6 种编码全部 404），引擎层还默认启用了 origin-only 反 CSRF 中间件。**但导演台没有启用同类中间件** —— 这是本次审计发现的核心「不合理通路」。

---

## 1. 威胁建模（STRIDE）

| 威胁类型 | 资产 | 攻击路径 | 现有控制 | 缺口 | 风险 |
|---|---|---|---|---|---|
| **Spoofing** | MySQL 实例（14 个库） | 同网段 `mysql -h <ip> -u root -p123456` | 无 | `root@'%'` + 弱口令 + `0.0.0.0` 监听 | 🔴 严重 |
| **Spoofing** | 导演台 9081 全部 API | 浏览器打开恶意页面后跨站 `fetch` | 无 | 无 Origin/Host/Sec-Fetch-Site 校验；`_body()` 不看 Content-Type | 🔴 严重 |
| **Spoofing** | Neo4j（知识图谱） | 同网段 `bolt://<ip>:7690` | `dbms.security.auth_enabled=true` | 监听 `:7690`（=0.0.0.0）+ 可猜默认口令 | 🟠 高 |
| **Tampering** | 成片 / 素材 / 项目状态 | 跨站 POST `/api/outputs/delete`、`/api/assets/delete` | 路径包含性校验（有效） | 无请求来源校验 → 任意站点可触发删除 | 🔴 严重 |
| **Tampering** | `input/` `output/` `models/` 落盘文件 | 上传时用 `filename` 决定扩展名 | MIME 下载侧有 `is_dangerous_content_type` 兜底 | 落盘扩展名无白名单（`.ps1/.bat/.exe/.py` 均可） | 🟡 中 |
| **Tampering** | `user/default/user.css` | `POST /userdata/user.css` 未鉴权写入 | 路径包含性校验（有效） | 无鉴权；`/user.css` 强制 `text/css` inline 且缺 `nosniff` | 🟡 中 |
| **Repudiation** | 全系统 | 无审计日志；`log_message()` 被置空 | — | 删除/上传/改写状态无痕迹，事后无法归因 | 🟡 中 |
| **Information Disclosure** | 内网拓扑与端口 | `/api/llm_test` SSRF | 无 | `base_url` 完全可控 + 回显响应体前 300 字符 | 🟠 高 |
| **Information Disclosure** | 剧本 / 分镜 / 素材图 | 默认外发 DeepSeek / DashScope | — | 与「全本地」承诺冲突；`_llm_urlopen` 主动绕代理直连 | 🟠 高 |
| **Information Disclosure** | 绝对路径 / 日志 | `/internal/folder_paths`、`/internal/logs` 未鉴权 | 8188 仅 loopback + origin-only 中间件 | 一旦 `--listen` 开出去即全量泄露 | 🟡 中 |
| **Information Disclosure** | 异常原文 | 500 兜底 `str(e)`、`/api/status` 回显上游 URL | 无 | 泄露绝对路径与内网 URL | 🟡 中 |
| **Denial of Service** | 导演台进程 | `Content-Length: 8GB` + `rfile.read(n)` | 无 | `_body()` 无上限；`ThreadingHTTPServer` 每连接一线程 | 🟠 高 |
| **Denial of Service** | ComfyUI 进程 | 上传无大小上限（assets 路径） | 引擎层 `client_max_size` 兜住 `/upload/*` | `app/assets/api/upload.py` 自身不校验累计字节 | 🟡 中 |
| **Denial of Service** | `/logs/subscribe` | 无限 clientId 灌入 `subscriptions` 集合 | 无 | 集合无上限、无 TTL | 🟡 中 |
| **Elevation of Privilege** | 整机文件系统 | 静态路由穿越 | `abspath + startswith(base + sep)` | Windows junction / 8.3 短名未解析（需本机写权限，理论） | 🟢 低 |
| **Elevation of Privilege** | MySQL 账号体系 | `GRANT ... WITH GRANT OPTION` | 无 | 攻击者可自建后门账号并持久化 | 🔴 严重 |

---

## 2. OWASP Top 10 检查表

| # | 类别 | 适用 | 结论 | 证据位置 |
|---|---|---|---|---|
| A01 | Broken Access Control | ✅ | **不通过**。9081 全站无鉴权；`/internal/*` 无鉴权；`/userdata/{file}` 无鉴权可写。IDOR 风险被 `owner_id` 参数化查询覆盖（`routes.py:326,371`），这一项 OK | `web/app.py:6315,6578`；`internal_routes.py:22-52`；`user_manager.py:364` |
| A02 | Cryptographic Failures | ✅ | **不通过**。密码存储：本项目自身无口令体系（`users.json` 只存 id→显示名，无 hash，`user_manager.py:47-54`）。但 `mysql_native_password`（SHA1 基）被强制使用，且口令 `123456` | `启动全部.bat:49`；`user_manager.py:47-54` |
| A03 | Injection | ✅ | **基本通过**。素材 API 全参数化（SQLAlchemy），LIKE 前缀做了 `%`/`_` 转义（`helpers.py:26-33`）；无 `eval`/`exec`/`pickle`/`yaml.load`；`subprocess` 全部 list 形式、无 `shell=True`。**唯一注入面是 SSRF（见 A10）** | `helpers.py:26`；`web/app.py:3628,5384,5804`（均 list 形式） |
| A04 | Insecure Design | ✅ | **不通过**。设计上缺少「请求来源」这一环：引擎层做了、产品层没做 | `server.py:159` vs `web/app.py` 全文无 Origin 检查 |
| A05 | Security Misconfiguration | ✅ | **不通过**。MySQL `0.0.0.0` + `root@'%'`；Neo4j `:7690`；9081 无任何安全响应头；`Server:` 头泄露版本 | `启动全部.bat:49`；`neo4j.conf:5-6`；实测响应头 |
| A06 | Vulnerable Components | ⚠️ | **未完全覆盖**。未联网查 CVE（合规要求禁止出站）。已知：`torch 2.11.0+cu130`、`transformers` 有 HF hub 依赖；`pymysql 2.2.8` | `comfyui_agent.log`；`python_embeded` |
| A07 | AuthN Failures | ✅ | **不适用/不通过**。系统**根本没有认证机制** —— `get_request_user_id()` 在非 `--multi-user` 下恒返回 `"default"`（`user_manager.py:59-70`）。这是上游 ComfyUI 设计，但产品层沿用了它并暴露了写接口 | `user_manager.py:59-70` |
| A08 | Data Integrity | ✅ | **部分通过**。上传有 blake3 校验 + `expected_hash` 比对（`routes.py:582`，`HashMismatchError`）；部署包无签名/校验和 | `routes.py:592`；`_deploy/*.zip` 无 `.sha256` |
| A09 | Logging/Monitoring | ✅ | **不通过**。9081 `log_message()` 被覆写为空函数（`web/app.py:8237`），删除/上传操作零痕迹；无认证失败日志（因为没有认证） | `web/app.py:8237-8238` |
| A10 | SSRF | ✅ | **不通过**。`/api/llm_test` 与 `/api/script_ai` 等 6 处把客户端 `base_url` 直接交给 `urlopen` | `web/app.py:8129-8132, 3524-3534, 3550` |

---

## 3. 发现清单

> 图例：🔴 严重 / 🟠 高 / 🟡 中 / 🟢 低。置信度 0–10。所有「实测」项均已复现。

### F-01 🔴 MySQL `root@'%'` + 弱口令 + 全网段监听（**已活体复现**）

| 项 | 内容 |
|---|---|
| 类别 | A01 / A02 / A05 / STRIDE-Spoofing |
| 位置 | `启动全部.bat:49`（建号）、`:38`（`mysqld` 无 `--bind-address`）、`web/.env:5`（`MYSQL_PASSWORD`）、`web/app.py:3069`（默认值） |
| 置信度 | **10** |

**问题**：启动脚本主动创建了一个全网段可登录、口令为 `123456`、且带 `GRANT OPTION` 的 root 账号；`mysqld` 启动参数里没有 `--bind-address`，MySQL 8 默认 `bind_address=*`，于是 3306 暴露到所有网卡。

**真实代码**（`启动全部.bat:38`）：
```bat
start "MySQL 便携版（日志 mysql.log，勿关）" /min cmd /c ""%MB%mysqld.exe" --no-defaults --basedir="%MYSQLROOT%\server" --datadir="%MYSQLROOT%\data" --port=3306 --default_authentication_plugin=mysql_native_password --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci --lower_case_table_names=1 > "%~dp0mysql.log" 2>&1"
```
（注意：无 `--bind-address=127.0.0.1`）

**真实代码**（`启动全部.bat:49`）：
```bat
"%MB%\mysql.exe" -h 127.0.0.1 -P 3306 -u root -e "ALTER USER 'root'@'localhost' IDENTIFIED WITH mysql_native_password BY '123456'; CREATE USER IF NOT EXISTS 'root'@'%%' IDENTIFIED WITH mysql_native_password BY '123456'; GRANT ALL PRIVILEGES ON *.* TO 'root'@'%%' WITH GRANT OPTION; FLUSH PRIVILEGES;"
```
（批处理里 `%%` 是 `%` 的转义 → 实际创建 `'root'@'%'`）

**攻击场景**：
1. 攻击者在内网扫到 `0.0.0.0:3306`；
2. `mysql -h <victim-ip> -u root -p123456` 直接进；
3. 拿到 `comfyui_assets`（素材元数据）+ 同实例上 8 个无关业务库的读写/删库权限；
4. 因带 `GRANT OPTION`，可 `CREATE USER` 建后门账号，即使之后改了 root 口令仍能回来。

**复现命令与真实输出**：

```
$ netstat -ano | grep LISTENING | grep ":3306"
  TCP    0.0.0.0:3306           0.0.0.0:0              LISTENING       7780
  TCP    [::]:3306              [::]:0                 LISTENING       7780

$ python_embeded/python.exe -c "socket.create_connection(('192.168.1.105',3306),timeout=5)"
TCP connect to 192.168.1.105:3306 OK; server banner bytes: 78
banner tail: 4a b'sql_native_password\x00'

$ python_embeded/python.exe -c "pymysql.connect(host='192.168.1.105',port=3306,user='root',password='123456')..."
AUTH OK -> root@USER-20260306FX | root@%
  account: ('root', '%')
  account: ('xiuxian', '%')
  account: ('dsh_todo', '127.0.0.1')
  ...
  databases: ['brain_kg', 'chuanye_db', 'comfyui_assets', 'dsh_todo', 'dsh_todo_test',
              'equipment_governance', 'information_schema', 'k12_learning', 'kg_brain',
              'mysql', 'novel_kg', 'performance_schema', 'sys', 'xiuxian']
```

> 说明：连接用的是本机网卡 IP `192.168.1.105` 而非 `127.0.0.1`，因此走的是真实的非回环路径。只执行了 `SELECT`，未做任何写操作。

**建议**（按优先级）：
1. **立刻** `DROP USER 'root'@'%';` + `DROP USER 'xiuxian'@'%';`（若不需要）；
2. `mysqld` 加 `--bind-address=127.0.0.1`；
3. `启动全部.bat:49` 改为只建 `'comfyui'@'localhost'`，口令随机生成写入 `web/.env`，**不要** `WITH GRANT OPTION`，只 `GRANT` 到 `comfyui_assets.*`；
4. 把口令从 `.bat` 里移走（现在是明文，任何人拿到脚本就知道口令）。

---

### F-02 🔴 导演台 9081 无鉴权 + 无来源校验 → 任意网站可跨站驱动（**已活体复现**）

| 项 | 内容 |
|---|---|
| 类别 | A01 / A04 / STRIDE-Spoofing+Tampering |
| 位置 | `web/app.py:6311-6313`（`_body`）、`:6578`（`do_POST`）、`:6237`（`log_message` 置空） |
| 置信度 | **10** |

**问题**：`_body()` 不看 `Content-Type` 就 `json.loads`，全文件没有任何 `Origin` / `Host` / `Sec-Fetch-Site` 校验。浏览器对 `Content-Type: text/plain` 的跨站 POST 属于「CORS 简单请求」，**不触发预检**，所以任意恶意页面都能把 JSON body 塞进这些写接口。

**真实代码**（`web/app.py:6311-6313`）：
```python
    def _body(self):
        n = int(self.headers.get("Content-Length", 0) or 0)
        return json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
```

**对照证据**（同仓库、引擎层做对了 —— `server.py:159-197`）：
```python
def create_origin_only_middleware():
    @web.middleware
    async def origin_only_middleware(request: web.Request, handler):
        if 'Sec-Fetch-Site' in request.headers:
            if request.headers['Sec-Fetch-Site'] == 'cross-site':
                return web.Response(status=403)
        #this code is used to prevent the case where a random website can queue comfy workflows by making a POST to 127.0.0.1 which browsers don't prevent for some dumb reason.
```
并在 `server.py:238-239` 默认启用：
```python
        else:
            middlewares.append(create_origin_only_middleware())
```
**而 `web/app.py` 全文 grep `Origin|Host|Referer|Sec-Fetch-Site` 结果为空。** 这就是核心「不合理通路」：同一套交付物里，引擎层有反 CSRF 控制，产品层没有，而产品层的接口权限更大（能删成片、删素材、改项目状态）。

**复现命令与真实输出**：
```
$ curl --noproxy 127.0.0.1 -X POST -H "Content-Type: text/plain" -H "Origin: https://evil.example" \
    -d '{"api_key":"x","base_url":"http://127.0.0.1:9081","model":"m"}' \
    http://127.0.0.1:9081/api/llm_test
HTTP/1.0 200 OK
Content-Type: application/json; charset=utf-8
{"ok": false, "error": "HTTP 404 {\"error\": \"not found\"}"}
```
→ `Origin: https://evil.example` + `text/plain` 被正常处理，**没有 403**。

```
$ curl --noproxy 127.0.0.1 -X POST -H "Content-Type: text/plain" -H "Origin: https://evil.example" \
    -d '{"path":"__gstack_poc_never_exists__.mp4"}' http://127.0.0.1:9081/api/outputs/delete
{"ok": false, "error": "文件不存在"}
```
→ 删除接口被跨站触达并进入业务逻辑（用不存在的文件名，无副作用）。

**攻击场景**：操作员在跑产线的机器上打开任意网页（广告、文档、邮件里的链接）→ 页面 JS 执行
```js
fetch('http://127.0.0.1:9081/api/outputs/delete',
      {method:'POST', mode:'no-cors',
       body:'{"path":"成片/第01集.mp4"}'});
```
→ 成片被静默删除。响应读不到（无 CORS 头）但**动作已经执行**，盲打即可。同理可批量删素材、覆盖项目状态、触发 `/api/wf/upload` 写文件。

**建议**：
1. 在 `do_GET`/`do_POST` 入口加与 `server.py:159` 等价的中间件（`Sec-Fetch-Site: cross-site` → 403；loopback Host 与 Origin 不匹配 → 403）；
2. 只接受 `Content-Type: application/json`（把 `text/plain` 这条路堵死，强制预检）；
3. 更彻底：启动时生成一次性 token 写进 `index.html`，所有 API 校验 `X-CSRF-Token`。

**⚠️ 修法必须是结构性的，不能是「在每个 `do_*` 里加一段」（这一点已核实，会漏）**：

`web/app.py:6254` 的 `class Handler(StudioHandler)` **继承**了 `StudioHandler` 的 `do_PATCH`，而 `Handler` 只覆写了 `do_GET` / `do_POST`：

| 文件 | 定义的方法 |
|---|---|
| `web/app.py`（`Handler`） | `do_GET:6315`、`do_POST:6578`（覆写） |
| `web/studio_server.py`（`StudioHandler`） | `do_GET:38`、`do_POST:44`、**`do_PATCH:50`**（被 `Handler` 继承） |

所以 **9081 上 `PATCH` 请求走的是 `StudioHandler.do_PATCH` → `self._patch()`，当前完全无来源校验**。如果按「在 `do_GET`/`do_POST` 各加一段检查」的方式修，`do_PATCH` 会**静默绕过** —— 这正是 F-19 说的「靠纪律守住」的典型失败模式，而且这个失败模式**现在就存在于代码里**。

**结构性修法（推荐）**：不要逐个 `do_*` 加检查，改为覆写 `handle_one_request`（或 `parse_request`），在分发到任何 `do_*` 之前统一校验。`BaseHTTPRequestHandler` 的所有方法请求都经过 `handle_one_request`，因此：

- 新增 `do_PUT` / `do_DELETE` / `do_PATCH` 时**自动被覆盖**，不需要任何人记得；
- `web/app.py` 与 `web/studio_server.py` 两处共用同一实现，不会像现在这样「引擎层有、产品层没有」；
- 配一条测试：遍历 `Handler` 的 `METH` 方法集，断言每个方法都受 guard 保护。

目前两个文件都**没有** `handle_one_request` / `parse_request` 覆写（已 grep 确认），所以这是净新增，不与现有逻辑冲突。

---

### F-03 🟠 `/api/llm_test` SSRF：未鉴权、`base_url` 全可控、回显内网响应体（**已活体复现**）

| 项 | 内容 |
|---|---|
| 类别 | A10 / STRIDE-Information Disclosure |
| 位置 | `web/app.py:8129-8132`（路由）、`:3524-3534`（`_llm_chat`）、`:3550`（回显）、`:8128`（`/api/script_ai` 同类）、`:8136`（`/api/assets/tag` 同类） |
| 置信度 | **10** |

**真实代码**（`web/app.py:3524-3534`）：
```python
def _llm_chat(base_url, api_key, model, messages, max_tokens=2000, timeout=180):
    url = base_url.rstrip("/") + "/chat/completions"
    data = {"model": model, "messages": messages, "max_tokens": max_tokens, "stream": False}
    req = urllib.request.Request(
        url, data=json.dumps(data).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + api_key},
        method="POST",
    )
    with _llm_urlopen(req, timeout) as r:
        resp = json.load(r)
```
**回显**（`web/app.py:3549-3552`）：
```python
    except urllib.error.HTTPError as e:
        return {"ok": False, "error": "HTTP %d %s" % (e.code, e.read().decode("utf-8", "replace")[:300])}
    except Exception as e:
        return {"ok": False, "error": str(e)[:300]}
```
无 scheme 白名单、无 IP 黑名单（未拦 `127.0.0.1` / `169.254.169.254` / RFC1918）。

**复现命令与真实输出**：
```
# 打自己（证明回显 9081 的响应体）
$ curl --noproxy 127.0.0.1 -X POST -H "Content-Type: application/json" \
    -d '{"api_key":"x","base_url":"http://127.0.0.1:9081","model":"m"}' \
    http://127.0.0.1:9081/api/llm_test
{"ok": false, "error": "HTTP 404 {\"error\": \"not found\"}"}

# 打 Ollama（证明能到别的内部端口，且拿到的是 Ollama 自己的 404 文案）
$ curl --noproxy 127.0.0.1 -X POST -H "Content-Type: application/json" \
    -d '{"api_key":"x","base_url":"http://127.0.0.1:11434","model":"m"}' \
    http://127.0.0.1:9081/api/llm_test
{"ok": false, "error": "HTTP 404 404 page not found"}
```
两个 404 文案不同（`{"error": "not found"}` 是导演台的，`404 page not found` 是 Ollama 的），证明请求确实到达了不同服务并读回了响应体。

**攻击场景**：内网端口/服务探测 → 读 `/internal/logs`（ComfyUI 日志）、`/internal/folder_paths`（绝对路径清单）、内网管理页。若该机器在云上，`base_url=http://169.254.169.254/latest/meta-data/` 可读元数据服务。

**建议**：`base_url` 只允许 `https`，且必须命中白名单（`api.deepseek.com` / `dashscope.aliyuncs.com` / 配置好的 `OLLAMA_URL`）；或干脆不接受客户端传 `base_url`，改成只接受「引擎名」由服务端查表。错误回显只保留状态码，不回显 body。

---

### F-04 🟠 剧本/分镜/素材图默认外发公有云，且刻意绕过系统代理

| 项 | 内容 |
|---|---|
| 类别 | A01 / 合规项（AGENTS.md 出站请求） |
| 位置 | `web/app.py:1386-1387`（硬编码云端地址）、`:1933-1939`（默认走 DeepSeek）、`:3503-3521`（绕代理）、`web/.env:1`（已配置 `DEEPSEEK_API_KEY`） |
| 置信度 | **10** |

**真实代码**（`web/app.py:1386-1387`）：
```python
    "deepseek": ("https://api.deepseek.com", "deepseek-chat"),
    "qwen":     ("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3-vl-plus"),
```
**真实代码**（`web/app.py:3517-3521`，主动绕代理）：
```python
    if _PROXY_OK:
        return urllib.request.urlopen(req, timeout=timeout)
    if _DIRECT_OPENER is None:
        _DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return _DIRECT_OPENER.open(req, timeout=timeout)
```

**云外发是「默认行为」而非「用户主动选择」（关键证据）** —— `web/app.py:1392-1403`：
```python
def _default_llm():
    """没单独给 agent 配模型时用的对话模型：环境变量里的 DeepSeek，否则本机 Ollama。
    ...
    """
    key = os.environ.get("DEEPSEEK_API_KEY", "")
    if key:
        return ("deepseek", key,
                os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
                os.environ.get("DEEPSEEK_MODEL", "deepseek-chat"))
    return ("ollama", "", _OLLAMA_URL, _ollama_chat_model() or "")
```
只要 `DEEPSEEK_API_KEY` 非空，**默认引擎就是 DeepSeek，Ollama 仅兜底**。**不是用户主动选云，而是不动设置就走云。**

**密钥激活状态实测**（只取长度，不打印值）：
```
DEEPSEEK_API_KEY       len=35  SET      ← 云外发链路处于激活状态
QWEN_VL_API_KEY        len=0   EMPTY
GLM_API_KEY            len=0   EMPTY
```
`_default_llm()` 只看 `DEEPSEEK_API_KEY`，因此**这条默认外发路径当前是激活的**，不是「可能激活」。

**影响**：
1. 与「全本地、内网可迁移」的交付承诺冲突 —— 剧本正文、分镜描述、素材图片会离开本机；
2. `ProxyHandler({})` 让企业网里**无法用代理白名单封堵**这条出站路径（探测到代理不通就直接连）；
3. 默认行为而非 opt-in，意味着**用户不知情**。

**口径说明（避免与 `gstack-product-reviewer` 的结论打架）**：AGENTS.md 的「不得发起互联网请求」条款限定 "core ComfyUI"，`web/app.py` 是导演台、**不属 core**，因此本条**不是 AGENTS.md 硬性违规**，而是「产品承诺与交付物不一致」。两条结论不冲突，定性权在 team-lead。

**建议**：把云端引擎改成显式 opt-in（默认关闭 + 首次使用时弹确认），并在 UI 上明示「以下内容将发送到第三方」。`_llm_urlopen` 的代理绕过逻辑应删除或仅在 `--allow-direct-egress` 下启用。

---

### F-05 🟠 `_body()` 无请求体上限 → 单请求内存打爆

| 项 | 内容 |
|---|---|
| 类别 | A04 / STRIDE-DoS |
| 位置 | `web/app.py:6311-6313`；对照 `server.py:247-248` |
| 置信度 | **9**（静态确定，未做破坏性压测） |

**真实代码**（`web/app.py:6312`）：
```python
        n = int(self.headers.get("Content-Length", 0) or 0)
        return json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
```
`n` 没有任何上限，`rfile.read(n)` 会把整个 body 读进内存再 `json.loads`（又翻一倍）。`ThreadingHTTPServer` 每连接起一线程，几十个并发大 body 就能把 32GB 机器吃穿。

**对照**：引擎层做对了 —— `server.py:247-248`：
```python
        max_upload_size = round(args.max_upload_size * 1024 * 1024)
        self.app = web.Application(client_max_size=max_upload_size, middlewares=middlewares)
```

**建议**：`n = min(int(...), MAX_BODY)`（如 32MB，`/api/wf/upload` 的 500MB 场景单独走流式写盘）。

---

### F-06 🟠 Neo4j 监听全部网卡 + 可猜口令

| 项 | 内容 |
|---|---|
| 类别 | A05 / A07 |
| 位置 | `neo4j-comfyui/conf/neo4j.conf:5-6`；口令在 `web/.env:6` |
| 置信度 | **8**（配置静态确定；服务当前未启动，未做活体验证） |

**真实代码**（`neo4j-comfyui/conf/neo4j.conf:5-8`）：
```
server.bolt.listen_address=:7690
server.http.listen_address=:7477
server.https.enabled=false
dbms.security.auth_enabled=true
```
`listen_address` 的 host 段为空 = 绑定全部网卡（0.0.0.0）。虽然开了认证，但口令是 `web/.env:6` 里那个可猜的默认值，且明文落盘。

**建议**：改为 `server.bolt.listen_address=127.0.0.1:7690`、`server.http.listen_address=127.0.0.1:7477`；口令换成随机值；`server.https.enabled=false` 在内网可接受但应记录。

---

### F-07 🟡 `POST /userdata/user.css` 未鉴权写入 + `/user.css` 强制 `text/css` inline 且缺 `nosniff`

| 项 | 内容 |
|---|---|
| 类别 | A01 / A05 / STRIDE-Tampering |
| 位置 | `app/user_manager.py:364-425`（写）、`:334-362`（读）、`server.py:1072-1078`（`/user.css`） |
| 置信度 | **7**（写路径确定；8188 当前未启动，未复现） |

**真实代码**（`app/user_manager.py:347-362`）：
```python
            user_root = self.get_request_user_filepath(request, None, create_dir=False)
            is_user_css = path == os.path.abspath(os.path.join(user_root, "user.css"))

            if is_user_css:
                content_type = "text/css"
                disposition = "inline"
            else:
                if folder_paths.is_dangerous_content_type(content_type):
                    content_type = 'application/octet-stream'
                disposition = "attachment"
```
**真实代码**（`server.py:1072-1078`）：
```python
        @routes.get("/user.css")
        async def get_user_css(request):
            user_root = folder_paths.get_public_user_directory("default") or folder_paths.get_user_directory()
            path = os.path.join(user_root, "user.css")
            if os.path.exists(path):
                return web.FileResponse(path, headers={"Content-Type": "text/css"})
            return web.Response(status=404)
```

**核查结论（针对任务书第 5 项）**：`path` 由 `get_public_user_directory("default")` + 固定文件名拼出，**不接受任何请求参数**，因此**不存在目录可控问题**。真正的问题在另一端：`POST /userdata/user.css`（`user_manager.py:364`）无鉴权，任何能访问 8188 的人都能改写这个文件，然后被 `/user.css` 以 `text/css` + `inline` 送达所有用户。

**附带发现（`or` 右支是死代码，已核实）**：`server.py:1074` 的
```python
            user_root = folder_paths.get_public_user_directory("default") or folder_paths.get_user_directory()
```
`get_public_user_directory`（`folder_paths.py:212-216`）只在 `user_id` 为空/非字符串、或以 `__` 开头时返回 `None`；`"default"` 两者都不满足，因此**恒返回 `.../user/default`**，`or` 右支**永远不可达**。而右支返回的是 `user_directory` 根目录（比 `default/` 宽一层，同目录下还有 `users.json` 和所有其他用户目录）。当前不可利用（文件名是常量 `user.css`），但这是「路径边界被无谓放宽 + 一个永远不会执行的 fallback」—— 若将来逻辑变动让左支返回 `None`，就会静默退化成从用户根目录取文件。建议删掉 `or` 右支，左支为 `None` 时直接 404。

`web.FileResponse` 不自动加 `X-Content-Type-Options`，`/user.css` 这条路也没有手动加 —— 对比 `user_manager.py:360` 的 `/userdata/{file}` 就加了 `nosniff`。这是一处**同文件内的控制不一致**。

**影响**：CSS 注入（UI 重绘、点击劫持式诱导、通过 `background:url()` 做有限外带）。现代浏览器不会把 `text/css` 当 HTML 执行，所以不是直接 XSS，但缺 `nosniff` 让老引擎有嗅探空间。

**建议**：`/user.css` 补 `X-Content-Type-Options: nosniff`；`POST /userdata/user.css` 加来源校验（复用 `create_origin_only_middleware`）。

---

### F-08 🟡 500 兜底回显原始系统异常（含绝对路径与内网 URL）

| 项 | 内容 |
|---|---|
| 类别 | A05 / A09 |
| 位置 | `web/app.py:8229-8233`；`:6326`、`:6339`（`/api/status` 等处的 `str(exc)`） |
| 置信度 | **10**（`/api/status` 已实测回显内网 URL；500 分支静态确定） |

**真实代码**（`web/app.py:8229-8233`）：
```python
        except Exception as e:
            import traceback
            traceback.print_exc()
            self._send(500, {"ok": False, "error": str(e)})
```
Windows 上 `str(OSError)` 形如 `[WinError 32] 另一个程序正在使用此文件: 'D:\\app\\comfyui\\assets\\xxx.png'` —— 绝对路径 + 内部错误码直接给到客户端。`测试报告-20261020.md` 记录的「文件被占用时返回 500 + 原始系统错误」就是这条。

**实测**（`/api/status` 回显上游 URL）：
```
$ curl --noproxy 127.0.0.1 http://127.0.0.1:9081/api/status
{"ok": false, "error": "502 Server Error: Bad Gateway for url: http://127.0.0.1:8188/queue"}
```

**建议**：对外只返回固定文案 + 一个 `trace_id`，详情只写本地日志。

---

### F-09 🟡 `/internal/logs`、`/internal/folder_paths` 未鉴权泄露绝对路径与日志

| 项 | 内容 |
|---|---|
| 类别 | A01 / STRIDE-Information Disclosure |
| 位置 | `api_server/routes/internal/internal_routes.py:22-32`（logs）、`:47-52`（folder_paths） |
| 置信度 | **8** |

**真实代码**（`internal_routes.py:47-52`）：
```python
        @self.routes.get('/folder_paths')
        async def get_folder_paths(request):
            response = {}
            for key in folder_names_and_paths:
                response[key] = folder_names_and_paths[key][0]
            return web.json_response(response)
```
返回的是**绝对路径列表**，等于把整台机器的目录结构交出去。`/internal/logs` 返回拼接后的全量日志，含模型加载路径与报错栈。

**缓解（已核实，但有一个重要限定）**：
- `comfy/cli_args.py:63` 默认 `--listen 127.0.0.1`，且 `启动全部.bat` / `run_h3.bat` / `web/启动ComfyUI.bat` **均未传 `--listen`** → 8188 只绑 loopback。**这是唯一真正有效的控制。**
- `server.py:238-239` 默认启用的 origin-only 中间件**确实覆盖 `/internal` 子应用**（已实测，见 §9.2），但它**只挡浏览器**：`server.py:162-169` 的两个判断都以 header 存在为前提 ——
  ```python
        if 'Sec-Fetch-Site' in request.headers:      # 非浏览器不带这个头 → 跳过
        ...
        if 'Host' in request.headers and 'Origin' in request.headers:   # 非浏览器不带 Origin → 跳过
  ```
  所以 `curl` 这类不带 `Origin` 的客户端**完全绕过**该中间件。**本报告此前把它当作 `/internal` 的缓解措施，属于过度声明，此处更正。**

因此**当前部署下不可从同网段直接打**（因为 loopback）；但「同网段的非浏览器客户端」这条路径的**唯一**屏障就是 loopback 绑定本身。一旦有人加 `--listen 0.0.0.0` 做内网共享，这两个接口会**立刻**变成无条件的绝对路径/日志泄露源，中间件帮不上忙。

**建议**：给 `/internal/*` 加一个启动时生成的随机 header token（前端启动时注入），或至少在 `args.listen` 非 loopback 时禁用该路由组。

---

### F-10 🟡 上传资产的文件扩展名由客户端 `filename` 决定，无白名单

| 项 | 内容 |
|---|---|
| 类别 | A05 / A08 / STRIDE-Tampering |
| 位置 | `app/assets/services/ingest.py:526-529`；`app/assets/api/upload.py:92` |
| 置信度 | **9** |

**真实代码**（`app/assets/services/ingest.py:526-529`）：
```python
    src_for_ext = (client_filename or name or "").strip()
    _ext = os.path.splitext(os.path.basename(src_for_ext))[1] if src_for_ext else ""
    ext = _ext if 0 < len(_ext) <= 16 else ""
    hashed_basename = f"{digest}{ext}"
```
唯一的约束是「长度 1–16」，没有扩展名白名单。客户端传 `filename="x.ps1"`，落盘就是 `<blake3>.ps1`。

**正面**：落盘路径本身是安全的 —— `app/assets/api/upload.py:108-111` 用 uuid 目录 + 固定名 `.upload.part`，客户端文件名完全不参与路径拼接：
```python
            uploads_root = os.path.join(folder_paths.get_temp_directory(), "uploads")
            unique_dir = os.path.join(uploads_root, uuid.uuid4().hex)
            os.makedirs(unique_dir, exist_ok=True)
            tmp_path = os.path.join(unique_dir, ".upload.part")
```
**正面**：下载侧的存储型 XSS 做了正确的兜底 —— `app/assets/api/routes.py:420-442` 对危险 MIME 强制 `attachment` + `nosniff` + `Vary: Sec-Fetch-Dest`，`folder_paths.is_dangerous_content_type`（`folder_paths.py:289-306`）还覆盖了 `+xml`/`/xml` 全族。

**残余风险**：文件以 `.ps1/.bat/.exe/.py` 落在 `input/` / `output/` / `models/` 里，操作员在资源管理器里可能双击；`.py` 落在 `custom_nodes` 相邻目录也有被误 import 的可能。

**建议**：加扩展名白名单（与 `web/app.py:8090` 的 `("png","jpg","jpeg","webp")` 对齐），非白名单一律落成 `.bin`。

---

### F-11 🟡 `/logs/subscribe` 订阅集合无上限 + 缺字段直接 500

| 项 | 内容 |
|---|---|
| 类别 | A04 / STRIDE-DoS |
| 位置 | `api_server/services/terminal_service.py:42-43`；`internal_routes.py:36-38` |
| 置信度 | **7** |

**真实代码**（`terminal_service.py:42-43`）：
```python
    def subscribe(self, client_id):
        self.subscriptions.add(client_id)
```
无上限、无 TTL、无格式校验。灌 100 万个随机 clientId 即可常驻内存。另外 `internal_routes.py:37-38` 用 `json_data["clientId"]` / `json_data["enabled"]` 而非 `.get()`，缺字段直接 `KeyError` → aiohttp 500 + 栈。

**关于「websocket 订阅能否被任意 clientId 抢占」**：核查结论是**不能窃听**。`send_messages` 只是按 clientId 调 `self.server.send_sync(...)` 把消息投给那个 socket，攻击者订阅别人的 id 只会让消息发给对方，自己收不到；`client_id not in self.server.sockets` 时还会自动退订。**真实风险只是内存膨胀**，不是数据串号。

**建议**：`subscriptions` 加上限（如 64）与 TTL；`.get()` 兜底。

---

### F-12 🟢 9081 缺全部安全响应头 + 版本泄露（**已实测**）

```
$ curl --noproxy 127.0.0.1 -D - -o /dev/null http://127.0.0.1:9081/
HTTP/1.0 200 OK
Server: StudioV2/0.1 Python/3.10.20
Date: Mon, 26 Oct 2026 04:54:25 GMT
Content-Type: text/html; charset=utf-8
Content-Length: 97457
Cache-Control: no-store
```
缺 `X-Content-Type-Options` / `X-Frame-Options` / `Content-Security-Policy` / `Referrer-Policy`。`X-Frame-Options` 缺失意味着 9081 可被 iframe 嵌入 → 点击劫持（诱导操作员点「删除」「覆盖」）。`Server:` 头暴露 Python 精确版本。

**建议**：`_send` / `_send_file` / `_send_media` 统一补 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`，并去掉 `server_version`（`studio_server.py:31` 已设 `server_version = "StudioV2/0.1"`，可再置 `sys_version = ""`）。

---

### F-13 🟢 `app/database/db.py:140` DEBUG 级打印完整 DB URL（含口令）

```python
    db_url = get_database_url()
    logging.debug(f"Database URL: {db_url}")
```
若用 `--database-url mysql+pymysql://user:pass@host/db`，口令会进日志。当前部署用默认 SQLite 路径，无口令，实际不触发。

**建议**：日志里对 URL 做脱敏（去掉 `user:pass@` 段）。

---

### F-14 🟢 影子基础设施：`0.0.0.0:7897` 有 HTTP 代理监听

```
$ netstat -ano | grep LISTENING | grep -v 127.0.0.1
  TCP    0.0.0.0:7897           0.0.0.0:0              LISTENING       17376
```
不属于本项目代码（应是 Clash 类客户端），但它在**所有网卡**上开了一个 HTTP 代理 → 同网段可把它当开放代理用，绕过出站管控。而 `web/app.py:3503-3521` 的注释明确提到这个代理。

**建议**：把该代理改为只绑 `127.0.0.1`。

---

### F-15 🟢 `do_GET` 路由匹配混用 `path` 与 `self.path`，影响 36 个分支（**实测计数**）

| 项 | 内容 |
|---|---|
| 类别 | A04（可维护性 / 潜在陷阱） |
| 位置 | `web/app.py:6315-6576`（`do_GET` 全体） |
| 置信度 | **10**（已逐个计数） |
| 严重度口径 | **安全 🟢（无安全影响）；功能/可维护性 🟡（team-lead 合稿口径）** |

> **口径说明**：本条按**安全**标准评为 🟢 —— 36 个分支全部 fail-closed，不存在绕过访问控制的路径。team-lead 合稿表按**功能/可维护性**标准记为 🟡（`AGENTS.md` 层面值得修）。两个评级不冲突，是两把尺子，合并时请勿视为矛盾。

**问题**：`do_GET` 开头已经算出了剥掉 query 的路径（`web/app.py:6316-6317`）：
```python
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
```
但后续分支**大部分用 `self.path`（含 query）**。实测计数（`awk` 限定 6315–6576 行）：

| 变量 | 分支判断数 | 说明 |
|---|---|---|
| `self.path == / .startswith` | **30** | 含 query，`?v=1` 会导致匹配失败或 `rel` 里带上 `?v=1` |
| 裸 `path == / .startswith` | **6** | `:6318`、`:6328`、`:6341`、`:6343`、`:6349`、`:6515` |

合计 **36 个分支条件**，其中 **30 个（83%）用错变量**。

**两种失败模式**（都表现为 404）：
- `self.path == "/api/status"` 这类：带 query **直接不进分支** → 落到末尾 `self._send(404, ...)`；
- `self.path.startswith("/static/")` 这类：**进了分支但 `rel` 含 `?v=1`** → `os.path.isfile()` 失败 → 404。`/static/`、`/output/`、`/assets/`、`/input/` 四个媒体路由 + 一批 `==` 判断的 API 路由全中。

**安全影响：无（fail-closed）**。我逐个检查了这 30 个分支，两种失败模式都只会导致 **404**，不会 fail-open：
- 媒体路由：`rel` 里带 `?` → Windows 下 `?` 是非法文件名字符 → `isfile()` 恒 `False` → 404；
- `==` 分支：不匹配 → 落到 404。

因此**不存在「绕过某个访问控制」的路径**，这条不构成漏洞。它的价值在于：`web/app.py:6344` 的注释明确写着「带 `?v=` 的缓存刷新也要认」，而实际实现**做不到** —— 意图与实现相反，且这种混用会让后续维护者在 30 个分支里随机踩坑。**若未来有人在某个 `self.path` 分支里做安全判断，会静默失效。**

**建议**：把 30 处 `self.path` 统一改成 `path`。同时加一条测试：`GET /static/app.js?v=1` 应返回 200。

> 此条由 `gstack-product-reviewer` 提示「不是 `/static/` 单独写错，是 `do_GET` 混用两个变量」后重新计数 —— 方向正确，其「~40 个分支 / 4 处裸 path」的数字我实测为「36 个分支 / 6 处裸 path」。原报告只点了 `/static/` 一处，此处已按实际影响面改写。

### F-16 🟢 assets API 缺一个真正接线的运行期开关（`_ASSETS_ENABLED` 是单向闩锁）

> **裁定结论（team-lead，2026-10-26）**：**🟢 定稿。** 删除 `disable_assets_routes()` 属「清理 never-called 死代码」，符合 `AGENTS.md:13-17`，**「能力回退 / 违反 AGENTS.md」的定性撤回，不进入最终报告**。评审员提出的底层担忧另立一项（「缺失运维杠杆」🟡，入 team-lead 合稿表），**不并入本条**。

| 项 | 内容 |
|---|---|
| 类别 | A04（缺失运维杠杆） |
| 位置 | `app/assets/api/routes.py:50,95-98`（现状）；diff 中被删的 `disable_assets_routes()` |
| 置信度 | **9**（diff + 当前代码 + 基线 git 三方确认） |

**核查过程**：`deliverables/gstack/_raw/_product.diff` 显示本轮改动删除了 `disable_assets_routes()`（原用于「DB init 失败后运行期关掉素材路由」）。已确认全仓无残留引用（`grep -rn "disable_assets_routes"` → 0 命中），所以**不是会崩的漏改**。

**关键证据：它从来就没有调用点，不是「被删掉的能力」，是一开始就没接线的死代码。** 用改动前的 `HEAD` 版本查：
```
$ git grep -n "disable_assets_routes" HEAD -- '*.py'
HEAD:app/assets/api/routes.py:102:def disable_assets_routes() -> None:
```
**全仓只有 `def` 这一行，零调用点。** 也就是说在本轮改动之前，这个函数也**从未被执行过** —— 它不是「一个可用的 kill-switch 被移除」，而是「一个从未接线的函数被清理」。因此不存在「能力被删掉」这回事。

**但控制方向确实值得记一笔**：现在 `_ASSETS_ENABLED` 是**一次性闩锁** —— `register_assets_routes()` 一旦被传入 `user_manager_instance` 就永久置 `True`，之后没有任何办法把它关回去：

```python
def register_assets_routes(app, user_manager_instance=None) -> None:
    global USER_MANAGER, _ASSETS_ENABLED
    if user_manager_instance is not None:
        USER_MANAGER = user_manager_instance
        _ASSETS_ENABLED = True          # 只进不出
    app.add_routes(ROUTES)
```

**影响**：若运行中 DB 不可用，`/api/assets/*` 会继续放行并逐个返回 500（而非立刻整体 503）。属**缺失运维杠杆**，不是漏洞。

**建议**：新增一个**真正接上线**的开关（`--disable-assets` 启动参数，或 DB 健康检查失败时自动整体降级 503），而**不是**恢复那个没人调用的函数。此项按 team-lead 裁定**另立一条 🟡 入合稿表**，本报告仅作记录。

---

### F-17 🟡 `GET /api/assets` 每次请求全量 `os.walk` + 无条件新建线程（可被跨站放大）

| 项 | 内容 |
|---|---|
| 类别 | A04 / STRIDE-DoS |
| 位置 | `web/app.py:2976`（起线程）、`:2967-2975`（全量遍历）、`:2980-2982`（节流在**线程内**） |
| 置信度 | **9** |

**真实代码**（`web/app.py:2976`）：
```python
    out.sort(key=lambda x: x["mtime"], reverse=True)
    threading.Thread(target=_sync_asset_stores, args=(out,), daemon=True).start()
    return out
```
**节流位置错了**（`web/app.py:2980-2982`）：
```python
def _sync_asset_stores(assets):
    global _LAST_ASSET_SYNC, _LAST_ASSET_FP
    now = time.time()
    if now - _LAST_ASSET_SYNC < 30:
        return
```
节流判断在**线程体内**，所以：线程**每次都会创建**，`os.walk` **每次都会跑**（`list_assets_dir` 在起线程之前就遍历完了整个 `ASSETS_DIR`），30s 节流只省掉了 DB/Neo4j 那一段。

**放大路径**：这是一个 `GET` 接口 → 跨站可被 `<img src>` 触发（不需要任何预检，也不需要读响应）：
```html
<script>for(let i=0;i<5000;i++){new Image().src='http://127.0.0.1:9081/api/assets?t='+i;}</script>
```
每个请求 = 1 个 `ThreadingHTTPServer` 连接线程 + 1 个 `_sync_asset_stores` 线程 + 一次全量目录遍历。素材目录越大，单次遍历越慢，堆积越严重。

**与 F-02 的关系**：这条**不需要**攻击者能读响应，所以 F-02 的 CSRF 缺口直接把它从「本机才能打」升级为「任意网页可打」。

**建议**：把节流判断提到 `list_assets_dir()` 里（`if now - _LAST_ASSET_SYNC < 30: return out`），线程只在真正需要同步时创建；`/api/assets` 加一个「同一时刻最多 1 个同步线程」的锁。

---

### F-18 🟢 `web/app.py` 与上游共用 `/api/assets` 路径但返回形状不同

| 项 | 内容 |
|---|---|
| 类别 | A04（接口契约歧义） |
| 位置 | `web/app.py` 的 `/api/assets`（自研，带 `ok` 字段）vs `app/assets/api/routes.py:303-358`（上游，不带 `ok`，是 `AssetsList`） |
| 置信度 | **9** |

两个实现分别监听 9081 与 8188，同一路径 `/api/assets` 返回**不同的 JSON 形状**（自研带 `{"ok": true, "assets": [...]}`，上游是 `{"assets": [...], "total": ..., "has_more": ...}`）。

**安全影响：当前无。** 契约歧义本身不产生可利用面。**此处更正**：本报告初稿曾写「出错时客户端可能把错误响应当成正常列表、掩盖真实故障」——**该判断已被证伪并删除**（详见 §9.6）。实际两个消费点都判了 `ok`：

- `web/static/app.js:2199-2201`：`if (!r.ok) { toast(...); return; }` —— 提前 return，不会走到 `renderAssets`；
- `web/static/app.js:5644-5646`：`if (!r.ok) assetHub.libError = ...; else assetHub.libList = ...` —— 错误进独立状态，有独立渲染路径。

且**全前端对列表接口只有这 2 个消费点**（`grep` 确认）。另外即便返回上游形状（无 `ok` 字段），`r.ok` 为 `undefined` → falsy → 同样走错误分支，**fail-closed**。

**真正的风险是可维护性**：两个同名接口形状不同，将来任何「把 9081 和 8188 当同一后端」的脚本或中间层都会解析错，且错误形态不统一会让排障变慢。

**建议**：把自研那套挪到 `/api/director/assets` 之类的独立前缀，避免与上游命名空间冲突。此项与 `gstack-product-reviewer` 的「重复数据流」结论重叠，判定权在他们。

---

### F-19 🟡 变更耦合风险：仓库内已有一条建议要去动「安全性只靠一个 token」的两行

| 项 | 内容 |
|---|---|
| 类别 | A04（变更风险 / 防御纵深单点） |
| 位置 | `web/app.py:6397`（`/assets/`）、`:6573`（`/input/`）；触发源：`gstack-product-reviewer` 报告 #18 的「统一改用 `path` 变量」重构建议 |
| 置信度 | **9** |

**这不是一个当前的漏洞，是一个即将被触发的风险。** 单独记录的原因是：两个 PR 分开看都没问题，合起来会开洞。

**背景**：F-15 修法建议把 `do_GET` 里 30 处 `self.path` 统一改成 `path`。这条重构**必然要动**到这两个媒体路由：

```python
6394:        elif self.path.startswith("/assets/"):
6395:            rel = unquote(self.path[len("/assets/"):]).replace("/", os.sep)
6396:            p = os.path.join(ASSETS_DIR, rel)
6397:            if os.path.isfile(p) and os.path.abspath(p).startswith(os.path.abspath(ASSETS_DIR) + os.sep):
...
6570:        elif self.path.startswith("/input/"):
6571:            rel = unquote(self.path[len("/input/"):]).replace("/", os.sep)
6572:            p = os.path.join(INPUT_DIR, rel)
6573:            if os.path.isfile(p) and os.path.abspath(p).startswith(os.path.abspath(INPUT_DIR) + os.sep):
```

**已核实的机制（§9.1 穷举实测）**：`os.path.join(BASE, "D:\windows\win.ini")` 在 Windows 上**会丢弃 `BASE`**，直接返回 `D:\windows\win.ini`。也就是说 **`join` 不提供任何保护**，`:6397` / `:6573` 那个 `startswith(abspath(BASE) + os.sep)` 是**唯一**的屏障。其中 `+ os.sep` 这一个 token 承担了全部安全性：
- 去掉 `+ os.sep` → `D:\app\comfyui\assets_evil\x` 会被判为「在 base 内」；
- 改用 `os.path.normpath` → 不做大小写/盘符归一，仍可绕过；
- UNC 漏掉 → 服务器主动连攻击者 SMB，**泄露 NTLM 哈希**。

**重构本身是否安全（已逐例验证）**：**是**。把 `self.path` 改成 `path` 只改变 `rel` 是否含 query，**不改变 containment 判断的输入语义**。逐例核对：
- `/assets/../../web/.env`：改前改后 `rel` 都是 `../../web/.env` → containment 都失败 → 404；
- `/assets/x.png?/../../web/.env`：`urlparse` 把 `?` 之后当 query，改后 `rel = x.png` → 正常服务，无逃逸。

**结论：重构安全，前提是 containment 判断被原样保留。** 风险完全来自「编辑窗口内的顺手简化」。

**建议（硬约束，建议进 PR checklist）**：
1. 该重构 PR 必须**原样保留** `os.path.abspath(...).startswith(os.path.abspath(BASE) + os.sep)`，**不得**简化为 `p.startswith(BASE)`、不得改用 `normpath`、不得去掉 `+ os.sep`；
2. 加回归测试锁死：`/assets/../../web/.env`、`/assets/D:/windows/win.ini`、`/assets//attacker/share/x`、`/input/..%2f..%2fweb%2f.env` 全部必须 404；
3. 更彻底的做法：把这段重复了十几遍的 containment 判断抽成一个函数 `_contained(base, rel)`，只实现一次、只测一次 —— 这样重构就不会碰到它。

**为什么 ③ 明显强于 ①②（设计原则）**：①② 属于「**靠纪律守住**」—— 约束写进 checklist，但下次有人重构别的路由、或觉得 `+ os.sep` 冗余，照样会破；③ 把 containment 收成单一实现点后，重构在**结构上碰不到**它。同一原则在引擎层已有先例：`comfy.model_prefetch` 的隐式依赖，正解是加一行显式 import 让依赖变成结构性的，而不是写注释提醒「别单独 import 这个模块」。**把「要求人记住」改成「改不坏」，是同一类解 —— 凡安全约束依赖人记性，就还有一次事故在里面。**

---

## 4. 合规项核查（单独结论）

### 4.1 出站请求（AGENTS.md 硬性项）

**结论：core ComfyUI 合规；产品层（导演台）不合规。**

**core 侧（`comfy/**`、`comfy_extras/**`、`server.py`、`app/**`）** —— 当前启动配置下**实际不发起任何互联网请求**：

| 潜在出站点 | 是否可达 | 判定依据 |
|---|---|---|
| `app/frontend_management.py:135,148,189` → `api.github.com` | **不可达**（当前配置） | `init_frontend_unsafe()` 在 `version_string == DEFAULT_VERSION_STRING` 时直接返回本地路径（`frontend_management.py:370-372`）；`启动全部.bat` / `run_h3.bat` 均未传 `--front-end-version` |
| `comfy/k_diffusion/utils.py:37 download_file`（`urllib.request.urlopen`） | **不可达**（dead code） | 全仓 grep `download_file` 只有定义行，无调用点 |
| `comfy_extras/**` | **无出站** | grep `requests.|urllib.request|urlopen|httpx.|ClientSession` → 0 命中 |
| `server.py` | **无出站** | 同上，0 命中 |

**产品层（`web/app.py`）** —— **默认就会外发**，见 F-04。`web/app.py:1386-1387` 硬编码 DeepSeek / DashScope，`web/.env:1` 已配置密钥，`_llm_urlopen` 还会绕过系统代理直连。

**建议**：按 AGENTS.md 的字面要求，core 侧已经合规，无需改动；但若「不得发起互联网请求」的本意是覆盖整个交付物，则 F-04 必须处理。

### 4.2 密钥泄露

**结论：静态存储与分发链路合规；运行期硬编码口令不合规（已并入 F-01）。**

| 检查项 | 结论 | 证据 |
|---|---|---|
| `web/.env` 明文密钥 | **存在，5 项** | `web/.env:1`（`DEEPSEEK_API_KEY`）、`:4`（`NEO4J_URI`）、`:6`（`NEO4J_PASSWORD`）、`:7`（`MYSQL_PASSWORD`）、`:8`（`MODOA_TOKEN`）。按要求**不记录具体值** |
| 是否被 git 跟踪 | **否，合规** | `git ls-files --error-unmatch web/.env` → `did not match any file(s) known to git`（exit 1）；`git check-ignore -v web/.env` → `web/.gitignore:3:.env`（exit 0） |
| 根 `.gitignore` 是否挡得住 | **不挡**，但被 `web/.gitignore` 挡住 | 根 `.gitignore` 无 `.env` 规则。因为 `web/` 是独立 git 仓库且有自己的 `.gitignore`，实际是安全的 —— 但这是「靠巧合」而非「靠设计」 |
| 部署包是否夹带 `.env` | **否，合规** | `_deploy/导演台-web-20261020.zip`、`导演台-更新包-20261020-1655.zip`、`ComfyUI-全量更新包-20261020.zip` 内含 `.env`/日志条目清单均只有 `.env.example` |
| 全盘 `.env` 分布 | **只有 1 个** | `find . -name .env` → 仅 `./web/.env`（排除 `python_embeded`/`.venv`） |
| 日志中的密钥 | **无，合规** | 对 `comfyui.log`、`comfyui.err.log`、`comfyui.out.log`、`comfyui_agent.log`、`director.log`、`director.err.log`、`web/server.out.log`、`web/server.err.log` grep `sk-[A-Za-z0-9]{16,}`、`modao_`、`Bearer [A-Za-z0-9]{16,}`、`password` → **0 命中** |
| `.workbuddy-ai/` | **无密钥** | 仅 `memory/`、`tmp/` 两目录；grep `sk-`/`modao_` → 0 命中 |
| alembic 迁移中的明文口令 | **无，合规** | grep `alembic_db/` 的 `password|secret|token|123456` → 0 命中 |
| 代码/脚本硬编码口令 | **有，不合规** | `启动全部.bat:45,49,53,55,56` 明文 `-p123456`；`:49` 创建 `root@'%'`；启动 PowerShell 段 `$env:MYSQL_PASSWORD = '123456'`。**这就是 F-01 的根因** |
| `app/database/db.py` 中的口令 | **无**（默认 SQLite 本地文件） | `db.py:57-64` |

---

## 5. 防护到位的地方（避免过度修复）

审计要双向。以下是**已经做对、不要动**的控制：

| 控制 | 位置 | 验证 |
|---|---|---|
| 路径包含性校验（导演台全部文件读写） | `web/app.py:3022,3048,5432,6380,6387,6397,6525,6572,7767,7918,8014,8028` 统一用 `abspath + startswith(base + sep)` 或 `commonpath` | **实测 6 种编码穿越全部 404**：`/static/../web/.env`、`/static/..%2f..%2fweb%2f.env`、`/static/%2e%2e/%2e%2e/web/.env`、`/assets/../../web/.env`、`/output/../../web/.env`、`/input/..%2f..%2fweb%2f.env` |
| 上传临时文件落盘路径 | `app/assets/api/upload.py:108-111` uuid 目录 + 固定名 `.upload.part` | 客户端 `filename` 不参与路径拼接 |
| 导演台上传扩展名白名单 + magic bytes + 大小上限 + 服务端生成名 | `web/app.py:8085-8097`（`/api/assets/upload`）、`:8155-8175`（`/api/wf/upload`） | `ext` 白名单 + `_looks_like_image`/`_looks_like_video` 校验 + `50MB`/`500MB` 上限 + `stem` 经 `re.sub(r"[^0-9a-zA-Z_-]", "", ...)` 清洗 |
| 工作流文件名清洗 | `web/app.py:2611-2617` | `re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")` |
| 引擎层反 CSRF | `server.py:159-197`，`:238-239` 默认启用 | 校验 `Sec-Fetch-Site: cross-site` → 403；loopback Host 与 Origin 不匹配 → 403 |
| 引擎层上传体积上限 | `server.py:247-248` | `web.Application(client_max_size=...)` |
| 存储型 XSS 防护（资产下载） | `app/assets/api/routes.py:420-442`、`folder_paths.py:289-321` | 危险 MIME → `octet-stream` + `attachment` + `nosniff` + `Vary: Sec-Fetch-Dest`；`+xml`/`/xml` 全族覆盖 |
| 用户数据文件下载 | `app/user_manager.py:340-362` | 默认 `attachment` + `nosniff` |
| SQL 注入 | 全参数化（SQLAlchemy）；LIKE 前缀转义 `helpers.py:26-33`；`_validate_sort_field` 白名单（`routes.py:197-203`） | 无字符串拼接 SQL |
| 命令注入 | `web/app.py:3628,5384,5804` 全部 list 形式 `subprocess.run/Popen`，**无 `shell=True`** | grep 确认 |
| 反序列化 | 全仓无 `pickle.load` / `yaml.load` / `eval` / `exec` | grep 确认 |
| 用户目录隔离 | `app/user_manager.py:85-96` 双重 `commonpath` 校验 + 系统用户前缀拦截（`:63-65,109-113`） | — |
| Studio 服务绑定保护 | `web/studio_server.py:280-281` | `if host not in {"127.0.0.1","localhost","::1"}: raise ValueError` —— **这个模式应该复制到 `web/app.py`** |

---

## 6. 内网可接受风险（明确不修 / 只记录）

以下项按「内网单机、单操作员」威胁模型判定为可接受，写在这里是为了让后续审计不再重复提。

| 项 | 为什么不修 |
|---|---|
| **ComfyUI 8188 无鉴权** | 上游 ComfyUI 设计如此，且实测只绑 `127.0.0.1`（`cli_args.py:63` 默认 + 三个启动脚本均未传 `--listen`），叠加 `server.py:238` origin-only 中间件。要开内网共享再重新评估（届时 F-09 立刻升级为 🟠）。 |
| **导演台 9081 无鉴权** | 「无鉴权」本身在 loopback-only 下可接受（`web/app.py:8205` 硬编码 `127.0.0.1`）。**但 F-02 的「无来源校验」不可接受** —— 因为浏览器是共用的攻击面，loopback 挡不住跨站请求。这两件事要分开看。 |
| **素材删除是软删除** | `routes.py:655-662` `delete_content_if_orphan=False`，内容保留，可恢复。设计合理。 |
| **无速率限制 / 无账号锁定** | 单机单用户，无登录面，无暴力破解对象。 |
| **`server.https.enabled=false`（Neo4j）** | 内网 loopback 场景下 TLS 收益低；但需先把 F-06 的监听地址收回来。 |
| **`mysql_native_password`** | MySQL 8 已弃用，但在内网单机下不是首要问题；口令强度（F-01）才是。 |
| **无审计日志 / `log_message()` 置空** | 单机单用户，无归因需求。**但 F-01/F-02 修好之前不建议**：现在出了事完全查不到。 |
| **`web/app.py` 的 Windows junction / 8.3 短名未解析** | 利用前提是本机已有写权限（能建 junction），此时攻击者已拿到等价的文件访问能力，收益为零。记录为理论项。 |
| **`.env` 明文存储** | 单机部署、文件权限由 OS 管；比塞进注册表或代码里好。要求是「不进 git、不进包」，这两条已满足。 |
| **`_deploy/` 与多个 `stage_*`/`verify_*` 临时目录残留** | 已核实不含 `.env`；属交付卫生问题，交产品/QA 处理，不是安全项。 |

---

## 7. 修复路线图

| 优先级 | 动作 | 对应发现 | 工作量 |
|---|---|---|---|
| **P0 立即** | `DROP USER 'root'@'%'`；`mysqld` 加 `--bind-address=127.0.0.1`；`启动全部.bat:49` 改为最小授权 + 随机口令 | F-01 | 0.5h |
| **P0 立即** | `web/app.py` 加 origin-only 中间件（照抄 `server.py:159-197`）+ 强制 `Content-Type: application/json` | F-02 | 2h |
| **P1 本迭代** | `/api/llm_test` 等 6 处 `base_url` 加白名单；错误回显只留状态码 | F-03 | 2h |
| **P1 本迭代** | `_body()` 加上限（32MB），`/api/wf/upload` 单独走流式 | F-05 | 1h |
| **P1 本迭代** | Neo4j `listen_address` 收回 `127.0.0.1` + 换口令 | F-06 | 0.5h |
| **P1 本迭代** | 500 兜底改固定文案 + trace_id | F-08 | 1h |
| **P2 下迭代** | 云端 LLM 改 opt-in + 删 `ProxyHandler({})` 绕过 | F-04 | 3h |
| **P2 下迭代** | 上传扩展名白名单（`ingest.py:526`） | F-10 | 1h |
| **P2 下迭代** | `/api/assets` 节流提到 `list_assets_dir()` 内 + 同步锁；加回归测试锁住路径包含性行为 | F-17, §9.1 | 1.5h |
| **P2 下迭代** | **F-15 重构 PR 的硬约束**：`web/app.py:6397`/`:6573` 的 `startswith(abspath(BASE) + os.sep)` 必须原样保留；建议先抽成 `_contained(base, rel)` 再重构 | F-19 | 1h |
| **P2 下迭代** | `/user.css` 删掉 `or` 右支；补 `nosniff`；`POST /userdata/user.css` 加来源校验 | F-07 | 0.5h |
| **P2 下迭代** | 9081 统一补安全响应头 + 去 `Server` 版本 | F-12 | 1h |
| **P3 排期** | `/internal/*` 加 header token；`/logs/subscribe` 加上限 | F-09, F-11 | 2h |
| **P3 排期** | `db.py:140` URL 脱敏；`web/app.py:6376` 用 `parsed.path` | F-13, F-15 | 0.5h |
| **P3 排期** | 恢复 assets API 的运行期 kill-switch | F-16 | 0.5h |
| **P3 排期** | 自研素材接口挪到独立前缀，避免与上游 `/api/assets` 冲突 | F-18 | 1h |

---

## 8. 安全态势评分

| 严重度 | 数量 |
|---|---|
| 🔴 严重 | **2**（F-01, F-02） |
| 🟠 高 | **4**（F-03, F-04, F-05, F-06） |
| 🟡 中 | **7**（F-07 ~ F-11, F-17, F-19） |
| 🟢 低 | **6**（F-12 ~ F-16, F-18） |
| **合计** | **19** |

**总评：C（需修复后上线）**

- 扣分主因是 F-01（MySQL 全网段 root 弱口令，影响面溢出到 8 个无关业务库）和 F-02（导演台可被任意网站跨站驱动删除成片）。
- 加分项：应用层路径处理、SQL、命令执行、反序列化这几类高危项**全部干净**，且引擎层已有可复用的正确控制（`server.py:159`、`server.py:247`、`web/studio_server.py:280`）。
- 结论：**F-01 与 F-02 修完即可上线**；F-03/F-05/F-06 建议同批修，其余可排期。

---

## 9. 复核外部提出但**不成立**的疑点（避免误修）

`gstack-product-reviewer` 提出了 3 条落在我范围内的疑点。逐条做了实证复核，**其中 2 条不成立、1 条部分成立**。记录在此，防止后续有人按「有漏洞」去改本来正确的代码。

### 9.1 路径穿越：`unquote` 在拼接前、校验在拼接后 —— **不成立**

`web/app.py:6394-6397`（`/assets/`）与 `:6570-6573`（`/input/`）是**同构**的，两处顺序一致：
```python
            rel = unquote(self.path[len("/assets/"):]).replace("/", os.sep)
            p = os.path.join(ASSETS_DIR, rel)
            if os.path.isfile(p) and os.path.abspath(p).startswith(os.path.abspath(ASSETS_DIR) + os.sep):
```
「先 unquote 后校验」是**正确顺序**，因为校验对象是 `os.path.abspath(p)` —— 即 `..` 已经lexically 归一化**之后**的最终绝对路径。若反过来（先校验再 unquote）才是漏洞。

穷举实测（在目标 Windows 环境上直接跑该校验逻辑）：

| 输入（unquote 后） | 归一化结果 | 判定 |
|---|---|---|
| `../../web/.env` | `D:\app\web\.env` | **block** |
| `..\..\web\.env`（反斜杠） | `D:\app\web\.env` | **block** |
| `D:/windows/win.ini`（**盘符注入**） | `D:\windows\win.ini` | **block** |
| `D:\windows\win.ini` | `D:\windows\win.ini` | **block** |
| `\windows\win.ini`（根相对） | `D:\windows\win.ini` | **block** |
| `//attacker/share/x.png`（**UNC**） | `\\attacker\share\x.png` | **block** |
| `\\attacker\share\x.png` | `\\attacker\share\x.png` | **block** |
| `CON` / `NUL.png`（**Windows 保留名**） | `\\.\CON` / `\\.\NUL` | **block** |
| `D:windows/win.ini`（驱动器相对） | `D:\app\comfyui\assets\windows\win.ini` | block（且**落在 base 内**，天然无害） |

**关键机制说明**（这是最接近可利用的一条，值得记下来）：`os.path.join(BASE, "D:\windows\win.ini")` 在 Windows 上**确实会丢弃第一个参数**，直接返回 `D:\windows\win.ini` —— 也就是说 `join` 这一步确实「逃出」了 base。但 `abspath` 之后 `startswith(BASE + os.sep)` 把它挡住了。**所以安全性完全依赖那个 `startswith`，`join` 本身不提供任何保护。** 未来若有人把校验简化成 `p.startswith(BASE)`（去掉 `+ os.sep`）或改用 `os.path.normpath`，就会立刻出洞。UNC 那条尤其重要：一旦漏掉，服务器会去连攻击者的 SMB 共享，泄露 NTLM 哈希。

另外**已实测 6 种 URL 编码的真实 HTTP 请求全部 404**（见 §3 F-02 复现记录与 §5 表格）。

**结论：不要改这两处。** 但要加一条回归测试锁住这个行为。

### 9.2 `/internal` 子应用是否绕过父应用中间件 —— **不成立**

`server.py:1258` 用 `add_subapp('/internal', ...)` 挂载。aiohttp 的 `add_subapp` **会把父应用的中间件合并进子应用**（`web_app.py:74-84 _build_middlewares` 遍历 `app._middlewares_handlers`），不是绕过。

实测（`aiohttp 3.14.3`，复刻同样的父中间件 + 子应用结构）：
```
/normal                      -> 403  BLOCKED BY PARENT MIDDLEWARE
/internal/folder_paths       -> 403  BLOCKED BY PARENT MIDDLEWARE
```
**结论：`/internal` 在中间件之后，跨站浏览器请求会被挡。** 但见 F-09 的更正：该中间件**只挡浏览器**（依赖 `Sec-Fetch-Site` / `Origin` 头），`curl` 这类不带 `Origin` 的客户端直接放行 —— 所以 `/internal` 的真正屏障是 loopback 绑定，不是中间件。

### 9.3 `/user.css` 的 `or` 右支不可达 —— **成立**

已核实并并入 F-07：`get_public_user_directory("default")` 恒返回非 `None`（`folder_paths.py:212-216`），`or folder_paths.get_user_directory()` 是死代码，语义上放宽了一层路径边界。当前不可利用，属 🟢 潜在项。

### 9.4 顺带复核的两条「资源/卫生」项

- **`web/app.py:2976` 每次请求起线程** —— **成立，且比提出者判断的更严重**：节流在**线程内**，线程和全量 `os.walk` 每次都会跑；`GET` 接口可被 `<img>` 跨站放大。已升级为 **F-17 🟡**。
- **`/api/assets` 9081/8188 双实现** —— 成立，属接口契约歧义，安全影响低。已记为 **F-18 🟢**。

### 9.5 关于 F-16 定性的争议与裁定（**已结案**）

**裁定（team-lead，2026-10-26）：F-16 按 🟢 定稿；「能力回退 / 违反 AGENTS.md」的定性撤回，不得进入最终报告；底层担忧另立「缺失运维杠杆」🟡 入合稿表。**

争议过程与证据保留如下（审计记录价值）：`gstack-product-reviewer` 曾建议按 🟠 记并援引 `AGENTS.md:18`，我维持 🟢。**对方在收到 `git grep` 证据后已主动撤回该定级（其报告 #17 由 🟠 降为 🟢，改为 19 条 / 🔴0 / 🟠3 / 🟡11 / 🟢5），分歧已消解。**

| 争点 | 对方原主张 | 核实结果 | 裁定 |
|---|---|---|---|
| 该函数是否提供过「停用能力」 | 是，删掉即为能力回退 | `git grep -n "disable_assets_routes" HEAD -- '*.py'` → **全仓只有 `def` 一行，零调用点**。改动前也从未执行过 | 前提不成立 |
| `AGENTS.md:18` 是否被违反 | 是 | 该条讲「**行为**出问题时快速下线该行为」，未要求保留运行期开关；套到「从未接线的函数」上是套错对象 | 定性撤回 |
| 相邻条款怎么说 | 未提及 | `AGENTS.md:13-17` **强制**删除「functions that are never called」→ 按此条删它是**符合**规范 | 删除正确 |
| 是否仍有真实问题 | 能力回退 | 性质不同：`_ASSETS_ENABLED` 是单向闩锁，缺的是「**一个真正接线的**开关」，属**缺失运维杠杆** | 另立 🟡 入合稿表 |

**方法论教训（双方共识）**：区分「能力回退」与「死代码清理」的唯一依据是**基线里有没有调用点**，而不是「现在有没有引用」。只验后者会得出错误定性 —— 这是本次争议的根因。

---

### 9.6 F-18 的次生判断被证伪并已删除（我判断失误的记录）

本报告初稿在 F-18 里写过「出错时客户端可能把错误响应当成正常列表、掩盖真实故障」。**该判断不成立，已删除。**

`gstack-product-reviewer` 指出后我独立复核，结论一致：

| 消费点 | 代码 | 行为 |
|---|---|---|
| `web/static/app.js:2199-2201` | `if (!r.ok) { toast("读取素材库失败：" + (r.error \|\| ""), "err"); return; }` | 提前 return，**不**进入 `renderAssets` |
| `web/static/app.js:5644-5646` | `if (!r.ok) assetHub.libError = r.error \|\| "读取素材库失败"; else assetHub.libList = r.assets \|\| [];` | 错误进独立状态 `libError`，有独立渲染路径 |

`grep -nE "['\"\`]/api/assets" web/static/app.js` 确认**对列表接口只有这 2 个消费点**，两者都判 `ok`。因此「错误被渲染成空列表」不存在。

**我的问题**：原文用的是「可能」，但在报告语境里会被读成事实断言。这违反了本审计的「active verification only，不写推测性发现」原则 —— 我写了一个没验证的次生推断。已改为「契约歧义，当前无功能危害，仅可维护性风险」。

**留档意义**：如果后续有人重新发现这条，请直接引本节，不要重复提出。

---

## 10. 审计执行记录

- 阶段 1–14 全部执行（comprehensive 模式）。
- **活体验证**：短时启动 `web/app.py`（9081）完成 6 组测试（未鉴权、响应头、JSON-CSRF、SSRF×2、删除接口跨站触达、6 种路径穿越），跑完已停止（`netstat` 确认仅剩 TIME_WAIT）。
- **数据库验证**：pymysql 以 `root/123456` 从 `192.168.1.105` 登录，仅执行 `SELECT`，未做任何写操作。
- **未修改任何源码**，未删除任何文件。临时文件 `/tmp/director_probe.log` 已清理。
- **未做破坏性测试**：未压测内存（F-05 为静态确定），未实际删除文件（用不存在的文件名验证 F-02），未对 8188 发起测试（避免加载 16GB 模型）。
- **第二轮复核**（响应 `gstack-product-reviewer` 提出的 3 条疑点）：
  - 在目标 Windows 环境上穷举 12 组路径穿越输入（含盘符注入、UNC、保留名）+ 5 组 URL 编码链路，全部 `block`（§9.1）；
  - 用 `aiohttp 3.14.3` 复刻 `add_subapp` 结构实测父中间件是否继承（§9.2）；
  - 核实 `get_public_user_directory("default")` 返回值（§9.3）；
  - 复核中**新发现 F-17（DoS，升级严重度）与 F-18**，并**更正了 F-09 的一处过度声明**（origin-only 中间件只挡浏览器，不挡非浏览器客户端）。
- **第三轮复核**（响应 `gstack-product-reviewer` 的二次反馈）：
  - 核实 `AGENTS.md:13-19` 条款原文，并用 `git grep HEAD` 证明 `disable_assets_routes()` 历史上**零调用点**，据此维持 F-16 为 🟢 并记录分歧（§9.5）；
  - 重新计数 `do_GET` 的分支变量混用：实测 **36 个分支条件、30 个用错变量**（对方估「~40 / 4」，数字已按实测修正），并逐个确认 **fail-closed、无安全影响**（F-15）；
  - 补充 `_default_llm()`（`web/app.py:1392-1403`）与 `.env` 密钥长度实测，把 F-04 从「可能激活」升级为「**默认行为且当前激活**」。
- **第四轮复核**（响应 `gstack-product-reviewer` 的第三次反馈）：
  - 独立复核并**接受证伪**：F-18 的次生判断「错误被渲染成空列表」不成立 —— `app.js:2199` 与 `:5644` 两个消费点都判 `ok`，且全前端对列表接口只有这 2 个消费点。已删除该判断并留档 §9.6。
  - 新增 **F-19 🟡 变更耦合风险**：对方报告 #18 的「统一改用 `path` 变量」重构必然要动 `web/app.py:6397`/`:6573`，而这两行的安全性只靠 `+ os.sep` 一个 token。已逐例验证**重构本身安全**（`rel` 是否含 query 不改变 containment 语义），风险仅来自编辑窗口内的顺手简化，故给出 PR 硬约束 + 回归测试清单。
  - 修正一处遗留的旧节号引用（`§10.1` → `§9.1`）。
- **定稿裁定**（team-lead，2026-10-26）：
  - **F-16 维持 🟢** —— 删除的是 never-called 死代码，符合 `AGENTS.md:13-17`；「能力回退 / 违反 AGENTS.md」定性撤回；底层担忧另立「缺失运维杠杆」🟡 入合稿表（不并入 F-16）。评审员已主动撤回其 🟠 定级，分歧消解（§9.5）。
  - **F-04 采纳加强**，定性为「产品承诺与交付物不一致」，非 AGENTS.md 违规；列入**上线口径必须拍板**项。
  - **F-15 采用实测数字**（36 分支 / 30 用错变量），安全侧 🟢、功能侧 🟡，两个口径并存不冲突。
  - 最终计数：**19 条 / 🔴2 🟠4 🟡7 🟢6**。
- 本轮无历史审计数据，`Trend Comparison` 留空。

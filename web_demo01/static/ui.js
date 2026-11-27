'use strict';
/* 三个页面共用的交互反馈小工具。只做「让用户知道正在发生什么」，不碰任何业务数据。
   必须在各页的 <body> 之后、页面脚本之前引入。 */

var _uiBusy = 0;
var _uiBarTimer = null;

/* 请求超过 250ms 才亮进度条：轮询 /api/status 这类几十毫秒的请求不该闪一下。
   计数而不是布尔，因为同一时刻可能有多个请求在飞（状态轮询 + 生成任务）。 */
function uiProgressStart() {
  _uiBusy++;
  if (_uiBusy === 1) {
    _uiBarTimer = setTimeout(function () {
      var bar = document.getElementById('uiProgress');
      if (bar && _uiBusy > 0) { bar.className = 'on'; }
    }, 250);
  }
}

function uiProgressDone() {
  _uiBusy = Math.max(0, _uiBusy - 1);
  if (_uiBusy > 0) return;
  clearTimeout(_uiBarTimer);
  var bar = document.getElementById('uiProgress');
  if (bar && bar.className === 'on') {
    bar.className = 'done';
    setTimeout(function () {
      if (_uiBusy === 0 && bar.className === 'done') { bar.className = ''; }
    }, 400);
  }
}

/* 把一段异步调用包成「按钮转圈 + 禁止重复点击」，结束无论成败都会复原。
   用法：await uiBusy(btn, function () { return api('/api/xxx', {...}); }, '创建中…') */
function uiBusy(el, fn, busyLabel) {
  if (!el) { return fn(); }
  var label = el.textContent;
  el.disabled = true;
  el.classList.add('ui-loading');
  el.setAttribute('aria-busy', 'true');
  if (busyLabel) { el.textContent = busyLabel; }
  return Promise.resolve()
    .then(fn)
    .finally(function () {
      el.disabled = false;
      el.classList.remove('ui-loading');
      el.removeAttribute('aria-busy');
      if (el.textContent !== label) { el.textContent = label; }
    });
}

/* 页面脚本一崩，按钮就「点了没反应」——用户完全看不出发生了什么。
   这里兜一层：只在第一次未捕获错误时提示一次（连环报错会刷屏），给一条能动手的建议。
   直接操作 toast 元素而不是调用各页的 toast()，因为 ui.js 要在三个页面通用。 */
window.addEventListener('error', function () {
  if (window._uiFatalShown) { return; }
  window._uiFatalShown = true;
  var t = document.getElementById('toast');
  console.error('页面脚本未捕获错误，已提示用户刷新');
  if (!t) { return; }
  t.textContent = '页面脚本出错了，部分按钮可能没反应。按 Ctrl+F5 强制刷新一次。';
  t.classList.remove('hidden');
  t.classList.add('border-red-400/40', 'pointer-events-auto', 'cursor-pointer');
  t.setAttribute('role', 'alert');
  clearTimeout(t._tm);
  t.onclick = function () { t.classList.add('hidden'); };
});

/* 把后端抛出来的系统异常翻成「用户能照着做」的一句话。
   后端很多时候是把 str(e) 直接回给前端：WinError 32、pymysql 2003、(2003, "Can't connect…")、
   TimeoutError 之类。原文对用户没有意义，但直接丢掉又会让排障没依据 —— 所以：
   认得的翻成人话，认不得的原样返回，绝不瞎猜。原文另外存在 error_raw 里。 */
var UI_ERR_RULES = [
  [/being used by another process|另一个程序正在使用此文件|WinError 32/i,
   '文件正被别的程序占用：关掉图片预览或资源管理器，再试一次'],
  [/Access is denied|Permission denied|WinError 5\b/i,
   '没有权限动这个文件：看下是否只读，或用管理员身份启动'],
  [/No such file or directory|FileNotFoundError|系统找不到指定的文件|WinError [23]\b/i,
   '文件已经不在了：可能被移动或删掉，刷新一下再看'],
  [/Can't connect to MySQL|\(2003,|pymysql|OperationalError/i,
   '素材库数据库（MySQL 3306）连不上：确认 MySQL 在运行'],
  [/neo4j|ServiceUnavailable|Unable to retrieve routing/i,
   '图谱服务（Neo4j）没连上：不影响出图和出片，只影响按语义检索素材'],
  [/Connection refused|ECONNREFUSED|Cannot connect to host/i,
   '目标服务没在运行：确认 ComfyUI（8188）已经启动'],
  [/timed out|timeout|TimeoutError/i,
   '等太久了，请求超时：任务可能还在后台跑，稍后刷新看结果'],
  [/CUDA out of memory|out of memory|MemoryError/i,
   '显存/内存不够：先停掉别的任务，或把分辨率调小'],
  [/No space left|Errno 28/i,
   '磁盘满了：清一些 output 里的旧成片再试'],
  [/path too long|文件名或扩展名太长|WinError 206/i,
   '路径太长：把项目或素材目录挪到浅一点的层级'],
  [/JSONDecodeError|Expecting value/i,
   '服务端返回的数据格式不对：可能是版本不匹配，重启导演台再试'],
];

/* 认不出来时不要把整段堆栈甩给用户：超过 120 字就截断，完整原文留给 error_raw。 */
function friendlyError(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) { return '出了点问题，但服务端没给原因（可以看 director.log）'; }
  for (var i = 0; i < UI_ERR_RULES.length; i++) {
    if (UI_ERR_RULES[i][0].test(s)) { return UI_ERR_RULES[i][1]; }
  }
  return s.length > 120 ? s.slice(0, 120) + '…（完整信息见 director.log）' : s;
}

/* 统一的请求封装：带进度条，并且把「服务端返回 HTML 错误页」这种脏数据变成本页面能显示的报错。
   成功时返回的对象和原来的 api() 完全一致，调用方不用改。 */
function uiFetch(path, body) {
  uiProgressStart();
  return fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  }).then(function (r) {
    return r.text().then(function (text) {
      var data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch (e) {
        throw new Error('服务端返回了非 JSON 内容（HTTP ' + r.status + '）');
      }
      if (!r.ok && data && data.error == null) { data.error = 'HTTP ' + r.status; }
      if (data && data.error != null) {
        data.error_raw = String(data.error);
        data.error = friendlyError(data.error);
      }
      return data;
    });
  }).catch(function (e) {
    /* fetch 只在请求没到达服务时抛 TypeError('Failed to fetch')：后端进程退出、
       端口没监听都算。原样抛给调用方会变成「删除失败：Failed to fetch」这种没法
       照着处理的提示，这里翻成用户能动手的一句话。 */
    if (e && e.name === 'TypeError' && /fetch/i.test(e.message)) {
      throw new Error('连不上导演台服务（127.0.0.1:9081），确认它还开着再重试');
    }
    throw e;
  }).finally(uiProgressDone);
}

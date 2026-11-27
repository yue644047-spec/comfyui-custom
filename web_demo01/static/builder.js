'use strict';
/* 流程搭建台画布：像 ComfyUI 的节点图，但只保留「拖模块 + 连线 + 在节点上改参数」三件事。
   端口只有 IMAGE / VIDEO，所以不存在 LATENT / CONDITIONING 那些中间类型；
   模块定义全部来自 GET /api/wf/modules，加流程只改 workflow.py。 */

var $ = function (s) { return document.querySelector(s); };
var S = { lib: [], byType: {}, inputs: [], videos: [], mods: [], links: [], sel: null, seq: 0, linkSeq: 0,
          timer: null, armed: null, temp: null };
var HINT = '拖右边圆点到左边圆点连线（也可以先点右边、再点左边）';
var V = { x: 60, y: 60, k: 1 };          // 视图：平移 + 缩放
var PORTS = {};                          // 节点 id -> {ins:[], outs:[]}，画线用
var NUMERIC = { int: 1, float: 1, seed: 1 };
var CAT_COLOR = { '输入': '#38bdf8', '生成': '#22d3ee', '视频': '#a78bfa', '处理': '#fbbf24', '输出': '#34d399' };

function api(path, body) {
  return uiFetch(path, body);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
function hexA(hex, a) {
  var n = parseInt(hex.slice(1), 16);
  return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
}
function modOf(id) { for (var i = 0; i < S.mods.length; i++) { if (S.mods[i].id === id) return S.mods[i]; } return null; }
function defOf(t) { return S.byType[t]; }
function defaults(def) { var p = {}; (def.fields || []).forEach(function (f) { p[f.key] = f.default; }); return p; }
function tip(msg) {
  var el = $('#tips');
  el.innerHTML = '<div>' + esc(msg) + '</div>' + el.innerHTML;
}
function jobSay(text, bad) {
  var el = $('#jobStep');
  el.textContent = text;
  el.className = bad ? 'text-[11px] text-rose-300' : 'text-[11px] text-cyan-300';
  var r = $('#result');
  if (bad) r.textContent = text;
}

/* ---------- 视图 ---------- */
function applyView() {
  $('#world').style.transform = 'translate(' + V.x + 'px,' + V.y + 'px) scale(' + V.k + ')';
  var st = $('#stage');
  st.style.backgroundSize = (24 * V.k) + 'px ' + (24 * V.k) + 'px';
  st.style.backgroundPosition = V.x + 'px ' + V.y + 'px';
}
function toWorld(cx, cy) {
  var r = $('#stage').getBoundingClientRect();
  return { x: (cx - r.left - V.x) / V.k, y: (cy - r.top - V.y) / V.k };
}
function fitView() {
  if (!S.mods.length) { V = { x: 60, y: 60, k: 1 }; applyView(); return; }
  measure();
  var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  Array.prototype.slice.call(document.querySelectorAll('#world .node')).forEach(function (el) {
    minX = Math.min(minX, el.offsetLeft); minY = Math.min(minY, el.offsetTop);
    maxX = Math.max(maxX, el.offsetLeft + el.offsetWidth); maxY = Math.max(maxY, el.offsetTop + el.offsetHeight);
  });
  var r = $('#stage').getBoundingClientRect();
  var k = Math.min((r.width - 110) / Math.max(1, maxX - minX), (r.height - 110) / Math.max(1, maxY - minY), 1.1);
  V.k = Math.max(0.3, k);
  V.x = (r.width - (maxX - minX) * V.k) / 2 - minX * V.k;
  V.y = (r.height - (maxY - minY) * V.k) / 2 - minY * V.k;
  applyView();
}

/* ---------- 节点 ---------- */
function hiddenField(fd, m) {
  return (fd.key === 'width' || fd.key === 'height') && m.params.size !== '自定义';
}

function widget(m, fd) {
  var v = m.params[fd.key];
  if (fd.kind === 'bool') {
    var lb = document.createElement('label');
    lb.className = 'chk';
    var cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = !!v; cb.className = 'h-3.5 w-3.5 accent-cyan-400';
    cb.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    cb.addEventListener('change', function () { m.params[fd.key] = cb.checked; updateChain(); });
    var sp = document.createElement('span'); sp.textContent = fd.label;
    lb.appendChild(cb); lb.appendChild(sp);
    return lb;
  }
  var wrap = document.createElement('div');
  var lab = document.createElement('span');
  lab.className = 'wl'; lab.textContent = fd.label;
  wrap.appendChild(lab);
  var inp;
  if (fd.kind === 'area') {
    inp = document.createElement('textarea'); inp.rows = 3; inp.className = 'wf-in';
  } else if (fd.kind === 'select' || fd.kind === 'image' || fd.kind === 'video') {
    inp = document.createElement('select'); inp.className = 'wf-in';
    var opts = fd.kind === 'image' ? S.inputs : fd.kind === 'video' ? S.videos : (fd.options || []);
    if (!opts.length) opts = [''];
    opts.forEach(function (o) {
      var op = document.createElement('option');
      op.value = o; op.textContent = o || '（还没有文件，先上传）';
      inp.appendChild(op);
    });
  } else if (fd.kind === 'text') {
    inp = document.createElement('input'); inp.type = 'text'; inp.className = 'wf-in';
  } else {
    inp = document.createElement('input'); inp.type = 'number'; inp.className = 'wf-in';
    if (fd.step) inp.step = fd.step;
    if (fd.min !== undefined) inp.min = fd.min;
    if (fd.max !== undefined) inp.max = fd.max;
  }
  inp.value = (v === undefined || v === null) ? '' : v;
  if (fd.kind === 'seed') inp.title = '-1 = 每次随机';
  inp.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  inp.addEventListener('change', function () {
    m.params[fd.key] = (fd.kind === 'int' || fd.kind === 'seed') ? (parseInt(inp.value, 10) || 0)
      : (fd.kind === 'float') ? (parseFloat(inp.value) || 0) : inp.value;
    if (fd.key === 'size') { renderNodes(); }   // 自定义画幅要露出宽高两个框
    updateChain();
  });
  inp.addEventListener('input', function () {
    if (fd.kind === 'area' || fd.kind === 'text') { m.params[fd.key] = inp.value; updateChain(); }
  });
  wrap.appendChild(inp);
  if (fd.kind === 'image' || fd.kind === 'video') {
    var up = document.createElement('input');
    up.type = 'file';
    up.accept = fd.kind === 'video' ? 'video/*' : 'image/*';
    up.className = 'mt-1 block w-full text-[10px] text-slate-500';
    up.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    up.addEventListener('change', function () {
      var file = up.files && up.files[0];
      if (!file) return;
      var fr = new FileReader();
      fr.onload = function () {
        api('/api/wf/upload', { kind: fd.kind === 'video' ? 'video' : 'image',
                                ext: (file.name.split('.').pop() || 'png').toLowerCase(),
                                data_b64: String(fr.result).split(',')[1] })
          .then(function (res) {
            if (!res.ok) { tip('上传失败：' + (res.error || '')); return; }
            api('/api/wf/modules').then(function (lib) {
              S.inputs = lib.inputs || []; S.videos = lib.videos || [];
              m.params[fd.key] = res.file;
              renderNodes(); measure(); renderWires();
            });
          });
      };
      fr.readAsDataURL(file);
    });
    wrap.appendChild(up);
  }
  if (fd.hint) {
    var h = document.createElement('span');
    h.className = 'wl'; h.style.marginTop = '3px'; h.textContent = fd.hint;
    wrap.appendChild(h);
  }
  return wrap;
}

function renderNodes() {
  var w = $('#world');
  Array.prototype.slice.call(w.querySelectorAll('.node')).forEach(function (e) { e.remove(); });
  S.mods.forEach(function (m) {
    var d = defOf(m.type);
    if (!d) return;
    var c = CAT_COLOR[d.cat] || '#22d3ee';
    var el = document.createElement('div');
    el.className = 'node' + (S.sel === m.id ? ' sel' : '');
    el.dataset.id = m.id;
    el.style.left = m.x + 'px';
    el.style.top = m.y + 'px';

    var hd = document.createElement('div');
    hd.className = 'node-hd';
    hd.style.background = 'linear-gradient(90deg,' + hexA(c, 0.32) + ',' + hexA(c, 0.05) + ')';
    hd.innerHTML = '<iconify-icon icon="' + esc(d.icon) + '" width="15" style="color:' + c + '"></iconify-icon>' +
      '<span class="ttl">' + esc(d.name) + '</span>';
    var x = document.createElement('div');
    x.className = 'node-x'; x.textContent = '×'; x.title = '删掉这个模块';
    x.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    x.addEventListener('click', function (e) { e.stopPropagation(); removeMod(m.id); });
    hd.appendChild(x);
    hd.addEventListener('pointerdown', function (e) { startNodeDrag(m, el, hd, e); });
    el.appendChild(hd);

    (d['in'] || []).forEach(function (p) {
      var row = document.createElement('div');
      row.className = 'node-in';
      row.dataset.port = p.key;
      row.dataset.type = p.type;
      row.innerHTML = '<i class="dot"></i><span>' + esc(p.label) + (p.optional ? '（可空）' : '') + '</span>';
      row.title = '点这里接上（先点上游模块右边的圆点）／拖动上游圆点也可以直接拖过来';
      row.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
        if (!S.armed) { setHint('先点一下上游模块右边的圆点，再点这里'); return; }
        if (S.armed.type !== p.type) { tip('接不上：' + S.armed.type + ' 不能接到 ' + p.type); return; }
        connect(S.armed.mod, S.armed.port, m.id, p.key);
        disarm();
      });
      el.appendChild(row);
    });

    var body = document.createElement('div');
    body.className = 'node-body';
    var fields = d.fields || [];
    var i = 0;
    while (i < fields.length) {
      var fd = fields[i];
      if (hiddenField(fd, m)) { i += 1; continue; }
      var nx = fields[i + 1];
      if (NUMERIC[fd.kind] && nx && NUMERIC[nx.kind] && !hiddenField(nx, m)) {
        var row2 = document.createElement('div');
        row2.className = 'row2';
        row2.appendChild(widget(m, fd));
        row2.appendChild(widget(m, nx));
        body.appendChild(row2);
        i += 2;
        continue;
      }
      body.appendChild(widget(m, fd));
      i += 1;
    }
    el.appendChild(body);

    (d.out || []).forEach(function (p) {
      var row = document.createElement('div');
      row.className = 'node-out' + (p.type === 'VIDEO' ? ' video' : '');
      row.dataset.port = p.key;
      row.dataset.type = p.type;
      row.innerHTML = '<span>' + (p.type === 'VIDEO' ? '视频' : '图片') + '</span><i class="dot"></i>';
      row.title = '从这里拖到左边能接的圆点；也可以点一下拿起来，再点目标';
      row.addEventListener('pointerdown', function (e) { e.stopPropagation(); startWire(m.id, p.key, e); });
      el.appendChild(row);
    });

    w.appendChild(el);
  });
  measure();
  renderWires();
  updateChain();
  updateEmpty();
}

function measure() {
  PORTS = {};
  Array.prototype.slice.call(document.querySelectorAll('#world .node')).forEach(function (el) {
    var id = el.dataset.id;
    function rows(sel) {
      return Array.prototype.slice.call(el.querySelectorAll(sel)).map(function (r) {
        return { x: sel === '.node-out' ? el.offsetLeft + el.offsetWidth : el.offsetLeft,
                 y: el.offsetTop + r.offsetTop + r.offsetHeight / 2,
                 port: r.dataset.port, type: r.dataset.type };
      });
    }
    PORTS[id] = { ins: rows('.node-in'), outs: rows('.node-out') };
  });
}
function portOf(id, side, port) {
  var p = PORTS[id];
  if (!p) return null;
  for (var i = 0; i < p[side].length; i++) { if (p[side][i].port === port) return p[side][i]; }
  return null;
}

/* ---------- 连线 ---------- */
function wirePath(a, b, col, dashed) {
  var dx = Math.max(40, Math.abs(b.x - a.x) * 0.5);
  return '<path class="wire" d="M' + a.x + ' ' + a.y + ' C' + (a.x + dx) + ' ' + a.y + ',' +
    (b.x - dx) + ' ' + b.y + ',' + b.x + ' ' + b.y + '" fill="none" stroke="' + col +
    '" stroke-width="2.5" opacity=".85"' + (dashed ? ' stroke-dasharray="6 4" pointer-events="none"' : '') + '></path>';
}
function renderWires() {
  var parts = [];
  S.links.forEach(function (l) {
    var a = portOf(l.from[0], 'outs', l.from[1]);
    var b = portOf(l.to[0], 'ins', l.to[1]);
    if (!a || !b) return;
    parts.push('<g data-link="' + esc(l.id) + '">' + wirePath(a, b, a.type === 'VIDEO' ? '#a78bfa' : '#22d3ee', false) + '</g>');
  });
  if (S.temp) parts.push(S.temp);
  $('#wires').innerHTML = parts.join('');
  Array.prototype.slice.call(document.querySelectorAll('#wires g[data-link]')).forEach(function (g) {
    g.addEventListener('click', function (ev) {
      ev.stopPropagation();
      S.links = S.links.filter(function (l) { return l.id !== g.dataset.link; });
      renderWires(); updateChain();
    });
  });
}
function startWire(fromId, fromPort, e) {
  var a = portOf(fromId, 'outs', fromPort);
  if (!a) return;
  var want = a.type;
  var col = want === 'VIDEO' ? '#a78bfa' : '#22d3ee';
  var sx = e.clientX, sy = e.clientY, moved = false;
  hotInputs(want, true);
  setHint('拖到左边发光的圆点上松手；或者直接在原地松手，再点目标圆点');
  function mv(ev) {
    if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 6) moved = true;
    var p = toWorld(ev.clientX, ev.clientY);
    S.temp = wirePath(a, p, col, true);
    renderWires();
  }
  function up(ev) {
    document.removeEventListener('pointermove', mv);
    document.removeEventListener('pointerup', up);
    S.temp = null;
    hotInputs(want, false);
    var hit = document.elementFromPoint(ev.clientX, ev.clientY);
    var row = hit && hit.closest ? hit.closest('.node-in') : null;
    if (row && row.closest('.node').dataset.id === fromId) row = null;      // 不能接自己
    if (!row && hit && hit.closest) {                     // 落在节点身上也算，取第一个能接的入口
      var node = hit.closest('.node');
      if (node && node.dataset.id !== fromId) {
        var cands = Array.prototype.slice.call(node.querySelectorAll('.node-in'));
        for (var i = 0; i < cands.length; i++) {
          if (cands[i].dataset.type === want) { row = cands[i]; break; }
        }
      }
    }
    if (row) {
      if (row.dataset.type !== want) {
        tip('接不上：' + want + ' 不能接到 ' + row.dataset.type + ' 上');
        setHint(HINT);
      } else {
        connect(fromId, fromPort, row.closest('.node').dataset.id, row.dataset.port);
        setHint('接好了 —— 点那条线可以删掉');
      }
    } else if (!moved) {
      arm(fromId, fromPort, want);          // 没拖动 = 当成「拿起来」，等下一次点击
    } else {
      setHint(HINT);
    }
    renderWires();
  }
  document.addEventListener('pointermove', mv);
  document.addEventListener('pointerup', up);
}
function hotInputs(type, on) {
  Array.prototype.slice.call(document.querySelectorAll('#world .node-in')).forEach(function (r) {
    r.classList.toggle('hot', on && r.dataset.type === type);
  });
}
function setHint(t) { var el = $('#hint'); if (el) el.textContent = t || HINT; }
function updateEmpty() {
  var el = $('#empty');
  if (el) el.style.display = S.mods.length ? 'none' : 'flex';
}
function isLinked(toId, toPort) {
  return S.links.some(function (l) { return l.to[0] === toId && l.to[1] === toPort; });
}
function isUsedOut(fromId, fromPort) {
  return S.links.some(function (l) { return l.from[0] === fromId && l.from[1] === fromPort; });
}
function connect(srcId, srcPort, dstId, dstPort) {
  if (srcId === dstId) return false;
  S.links = S.links.filter(function (l) { return !(l.to[0] === dstId && l.to[1] === dstPort); });
  S.linkSeq += 1;
  S.links.push({ id: 'l' + S.linkSeq, from: [srcId, srcPort], to: [dstId, dstPort] });
  renderWires(); updateChain();
  return true;
}
/* 两击式连线：先点输出圆点「拿起来」，再点目标输入圆点接上。
   比拖拽好按得多，也是「看不出怎么连」时最直接的一条路。 */
function arm(srcId, port, type) {
  S.armed = { mod: srcId, port: port, type: type };
  hotInputs(type, true);
  var d = defOf((modOf(srcId) || {}).type) || {};
  setHint('已拿起「' + (d.name || '') + '」的' + (type === 'VIDEO' ? '视频' : '图片') + '输出 —— 点一下左边发光的圆点就接上（Esc 取消）');
}
function disarm() {
  S.armed = null;
  hotInputs('', false);
  setHint(HINT);
}

/* ---------- 增删改 ---------- */
function autoConnect(nid) {
  var a = modOf(nid), da = defOf(a.type), cands = [];
  S.mods.forEach(function (b) {
    if (b.id === nid) return;
    var db = defOf(b.type);
    function pairs(src, dst, sDef, dDef) {
      (sDef.out || []).forEach(function (op) {
        (dDef['in'] || []).forEach(function (ip) {
          if (op.type !== ip.type) return;
          if (isLinked(dst.id, ip.key)) return;
          if (isUsedOut(src.id, op.key)) return;
          cands.push([src.id, op.key, dst.id, ip.key]);
        });
      });
    }
    pairs(a, b, da, db);        // 新模块 -> 已有模块
    pairs(b, a, db, da);        // 已有模块 -> 新模块
  });
  if (cands.length !== 1) return false;   // 只有唯一一种接法才自动接，避免瞎连
  connect(cands[0][0], cands[0][1], cands[0][2], cands[0][3]);
  tip('自动连上了一条（不想要就点那条线删掉）');
  return true;
}
function addModule(type, x, y) {
  var d = defOf(type);
  if (!d) return;
  S.seq += 1;
  S.mods.push({ id: 'n' + S.seq, type: type, x: Math.round(x), y: Math.round(y), params: defaults(d) });
  S.sel = 'n' + S.seq;
  renderNodes();
  autoConnect('n' + S.seq);
}
function removeMod(id) {
  S.mods = S.mods.filter(function (m) { return m.id !== id; });
  S.links = S.links.filter(function (l) { return l.from[0] !== id && l.to[0] !== id; });
  if (S.sel === id) S.sel = null;
  renderNodes();
}
function startNodeDrag(m, el, handle, e) {
  if (e.target.closest('.node-x')) return;
  S.sel = m.id;
  Array.prototype.slice.call(document.querySelectorAll('#world .node')).forEach(function (n) {
    n.classList.toggle('sel', n.dataset.id === m.id);
  });
  var sx = e.clientX, sy = e.clientY, ox = m.x, oy = m.y;
  handle.setPointerCapture(e.pointerId);
  function mv(ev) {
    m.x = ox + (ev.clientX - sx) / V.k;
    m.y = oy + (ev.clientY - sy) / V.k;
    el.style.left = m.x + 'px';
    el.style.top = m.y + 'px';
    measure(); renderWires();
  }
  function up(ev) {
    handle.removeEventListener('pointermove', mv);
    handle.removeEventListener('pointerup', up);
    try { handle.releasePointerCapture(ev.pointerId); } catch (err) { }
  }
  handle.addEventListener('pointermove', mv);
  handle.addEventListener('pointerup', up);
}

/* ---------- 流程摘要 ---------- */
function topo() {
  var byId = {}, deps = {}, out = [], seen = {};
  S.mods.forEach(function (m) { byId[m.id] = m; deps[m.id] = []; });
  S.links.forEach(function (l) { if (deps[l.to[0]]) deps[l.to[0]].push(l.from[0]); });
  function visit(id) {
    if (seen[id] === 2) return;
    if (seen[id] === 1) return;
    seen[id] = 1;
    deps[id].forEach(visit);
    seen[id] = 2;
    out.push(byId[id]);
  }
  S.mods.forEach(function (m) { visit(m.id); });
  return out;
}
function updateChain() {
  var order = topo();
  $('#chain').textContent = order.length
    ? order.map(function (m) { return (defOf(m.type) || {}).name || m.type; }).join('  →  ')
    : '（空）';
}

/* ---------- 一句话搭建 ---------- */
function parseNL() {
  var text = $('#nlText').value.trim();
  if (!text) return;
  api('/api/wf/parse', { text: text }).then(function (r) {
    if (!r.ok) { tip('没听懂：' + (r.error || '')); jobSay('没听懂', true); return; }
    S.mods = []; S.links = []; S.sel = null; S.seq = 0; S.linkSeq = 0;
    (r.modules || []).forEach(function (m, i) {
      S.seq += 1;
      // 白话文只给出它推断到的参数，其余用模块默认值补上 —— 否则节点上会出现一堆空框
      var d = defOf(m.type) || {};
      S.mods.push({ id: 'n' + S.seq, type: m.type, x: 80 + i * 300, y: 120,
                    params: Object.assign(defaults(d), m.params || {}) });
    });
    var byOld = {};
    (r.modules || []).forEach(function (m, i) { byOld[m.id] = 'n' + (i + 1); });
    S.links = (r.links || []).map(function (l, i) {
      return { id: 'l' + (i + 1), from: [byOld[l.from[0]], l.from[1]], to: [byOld[l.to[0]], l.to[1]] };
    });
    S.linkSeq = S.links.length;
    renderNodes();
    setTimeout(fitView, 30);
    tip('【' + r.intent_name + '】' + (r.read || []).map(function (kv) { return kv[0] + '：' + kv[1]; }).join(' · '));
    (r.notes || []).forEach(tip);
    jobSay('已搭好：' + r.intent_name);
  });
}

/* ---------- 运行 / 导出 ---------- */
function payload() {
  return {
    modules: S.mods.map(function (m) { return { id: m.id, type: m.type, params: m.params }; }),
    links: S.links.map(function (l) { return { from: l.from, to: l.to }; })
  };
}
function runGraph() {
  if (!S.mods.length) { jobSay('画布上一个模块都没有', true); return; }
  $('#btnRun').disabled = true;
  api('/api/wf/run', payload()).then(function (r) {
    if (!r.ok) { jobSay(r.error || '提交失败', true); $('#btnRun').disabled = false; return; }
    pollJob(r.job);
  });
}
function pollJob(jid) {
  if (S.timer) clearInterval(S.timer);
  S.timer = setInterval(function () {
    api('/api/wf/job?job=' + encodeURIComponent(jid)).then(function (r) {
      if (!r.ok) { jobSay(r.error || '任务丢了', true); clearInterval(S.timer); $('#btnRun').disabled = false; return; }
      var j = r.job;
      jobSay(j.step + (j.error ? '：' + j.error : ''), j.step === '失败');
      if (j.step === '完成') {
        clearInterval(S.timer);
        $('#btnRun').disabled = false;
        var box = $('#result');
        box.innerHTML = '';
        (j.files || []).forEach(function (f) {
          var url = '/output/' + f.split('/').map(encodeURIComponent).join('/');
          var el = /\.(mp4|webm|mov)$/i.test(f) ? document.createElement('video') : document.createElement('img');
          el.src = url;
          el.className = 'mb-2 w-full rounded-lg border border-white/10';
          if (el.tagName === 'VIDEO') el.controls = true; else el.loading = 'lazy';
          box.appendChild(el);
        });
        if (!(j.files || []).length) box.textContent = '跑完了，但没找到输出文件';
      }
      if (j.step === '失败' || j.step === '已取消') { clearInterval(S.timer); $('#btnRun').disabled = false; }
    });
  }, 3000);
}
function exportGraph() {
  if (!S.mods.length) { jobSay('画布上一个模块都没有', true); return; }
  var first = defOf(S.mods[0].type) || {};
  var name = prompt('存到 ComfyUI 工作流列表，叫什么名字？', '搭建台_' + (first.name || '流程'));
  if (!name) return;
  api('/api/wf/export', Object.assign({ name: name }, payload())).then(function (r) {
    jobSay(r.ok ? ('已存成 ' + r.name + '.json') : (r.error || '导出失败'), !r.ok);
    if (r.ok) tip('已存进 Workflows 列表：' + r.name + '.json（在 ComfyUI 里刷新就能看到）');
  });
}

/* ---------- 模块库 ---------- */
function renderPalette() {
  var box = $('#palette');
  box.innerHTML = '';
  var cats = [];
  S.lib.forEach(function (d) { if (cats.indexOf(d.cat) < 0) cats.push(d.cat); });
  cats.forEach(function (cat) {
    var t = document.createElement('p');
    t.className = 'mb-2 mt-3 flex items-center gap-1.5 text-[11px] font-medium tracking-wider text-slate-500';
    t.innerHTML = '<i style="width:7px;height:7px;border-radius:50%;background:' + (CAT_COLOR[cat] || '#22d3ee') + '"></i>' + esc(cat);
    box.appendChild(t);
    S.lib.filter(function (d) { return d.cat === cat; }).forEach(function (d) {
      var el = document.createElement('div');
      el.className = 'lib mb-2';
      el.draggable = true;
      el.title = d.desc;
      el.innerHTML = '<iconify-icon icon="' + esc(d.icon) + '" width="17" style="color:' +
        (CAT_COLOR[cat] || '#22d3ee') + '"></iconify-icon>' +
        '<div><div class="text-xs font-medium text-slate-200">' + esc(d.name) + '</div>' +
        '<div class="text-[10px] text-slate-500">' + esc(d.desc) + '</div></div>';
      el.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/plain', d.type); });
      el.addEventListener('dblclick', function () {
        var p = toWorld(window.innerWidth / 2, window.innerHeight / 2);
        addModule(d.type, p.x, p.y);
      });
      box.appendChild(el);
    });
  });
}

/* ---------- 启动 ---------- */
function checkStatus() {
  api('/api/status').then(function (r) {
    var el = $('#status');
    if (r.ok) {
      var n = r.running + r.pending;
      el.textContent = n ? ('ComfyUI 忙（' + n + ' 个任务）') : 'ComfyUI 就绪';
      el.className = n ? 'mr-2 text-xs text-amber-300' : 'mr-2 text-xs text-emerald-300';
    } else {
      el.textContent = 'ComfyUI 未启动';
      el.className = 'mr-2 text-xs text-rose-300';
    }
  });
}

var stage = $('#stage');
stage.addEventListener('dragover', function (e) { e.preventDefault(); });
stage.addEventListener('drop', function (e) {
  e.preventDefault();
  var t = e.dataTransfer.getData('text/plain');
  if (!t || !defOf(t)) return;
  var p = toWorld(e.clientX, e.clientY);
  addModule(t, p.x - 126, p.y - 18);
});
stage.addEventListener('wheel', function (e) {
  e.preventDefault();
  var r = stage.getBoundingClientRect();
  var mx = e.clientX - r.left, my = e.clientY - r.top;
  var k2 = Math.min(2.2, Math.max(0.3, V.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
  V.x = mx - (mx - V.x) * (k2 / V.k);
  V.y = my - (my - V.y) * (k2 / V.k);
  V.k = k2;
  applyView();
}, { passive: false });
stage.addEventListener('pointerdown', function (e) {
  if (e.target.closest('.node') || e.target.closest('#wires g')) return;
  if (e.target === stage || e.target === $('#world') || e.target.id === 'wires') S.sel = null;
  var sx = e.clientX, sy = e.clientY, ox = V.x, oy = V.y, moved = false;
  stage.classList.add('panning');
  stage.setPointerCapture(e.pointerId);
  function mv(ev) {
    if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 6) moved = true;
    V.x = ox + ev.clientX - sx; V.y = oy + ev.clientY - sy; applyView();
  }
  function up(ev) {
    if (!moved && S.armed) disarm();          // 点一下空白 = 取消「拿起」
    stage.classList.remove('panning');
    stage.removeEventListener('pointermove', mv);
    stage.removeEventListener('pointerup', up);
    try { stage.releasePointerCapture(ev.pointerId); } catch (err) { }
  }
  stage.addEventListener('pointermove', mv);
  stage.addEventListener('pointerup', up);
});
function loadDemo() {
  $('#nlText').value = '画一张雪中小木屋，1024x768，写实电影感';
  parseNL();
}
$('#btnParse').onclick = parseNL;
$('#btnDemo').onclick = loadDemo;
$('#btnRun').onclick = runGraph;
$('#btnExport').onclick = exportGraph;
$('#btnFit').onclick = fitView;
$('#btnClear').onclick = function () {
  S.mods = []; S.links = []; S.sel = null; S.linkSeq = 0;
  disarm(); renderNodes(); fitView();
};
document.addEventListener('keydown', function (e) {
  var tag = (document.activeElement || {}).tagName;
  if (e.key === 'Escape') { disarm(); return; }
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
    removeMod(S.sel);
  }
});

api('/api/wf/modules').then(function (r) {
  S.lib = r.modules || [];
  S.inputs = r.inputs || [];
  S.videos = r.videos || [];
  S.lib.forEach(function (d) { S.byType[d.type] = d; });
  renderPalette();
  $('#nlText').value = '画一张雪中小木屋，1024x768，写实电影感';
  if (location.search.indexOf('demo=1') >= 0) loadDemo();   // 截图自检/给新手的现成样例
});
applyView();
checkStatus();
setInterval(checkStatus, 10000);

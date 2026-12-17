/* store.js —— 统一事件流数据层（S1）
 设计原则（FR-6/FR-7）：
  1. 本地优先：wx Storage 按月分片（pm_events_YYYY-MM），弱网/未开云环境完全可用
  2. 云同步预留：config.cloud.enabled=true 时走云端模式（S1 仅接口，随云环境开通启用）
  3. 接口签名固定：换后端/加功能不改页面代码
 事件模型（所有记录统一为事件）：
  {
    id, ts, date("YYYY-MM-DD"),
    type: "expense" | "income" | "todo" | "habit" | "note",
    raw, text, amount, category,
    due, dueTs, done,                    // 待办类
    repeat: null | {type:"daily"} | {type:"weekly", days:[0-6]} | {type:"interval", hours:N, lastRun},  // S4 循环任务
    tags: []
  }
 */
var CONFIG = require("../config/config.js");
var DUE = require("./duedate.js");   /* 1.2.0：dueTs 校验与文字反解（见 buildEvent） */

var MONTH_INDEX_KEY = "pm_months";      // 已存在分片索引 ["2026-09", ...]
/* 1.2.0 真机 V1.1 A-04（2026-10-30）：回收站要"哪些分片里有已删记录"。
 原来它把**所有历史月份**都解一遍，只为了取几条 7 天内删的——数据存得越久，进回收站越慢。
 这里由 writeShard 单点维护：写完顺手记下该分片里已删记录的 id。
 选 writeShard 的原因很实际——它是所有写入的唯一出口，不容易漏；代价只是一次 O(n) 遍历。
 索引缺失时（老版本升级上来）回收站会回退全量扫并顺手补建，不会看不到记录。 */
var DELETED_IX_KEY = "pm_deleted_ix";   // { "2026-10": ["ev_...", ...] }
var listeners = [];
/* 「清空记录」要连根拔掉的设置项：它们是用户内容，不是偏好，不清就等于没清 */
var CONTENT_SETTINGS = ["habitRules", "nluHabitWords"];

/* ---------- 内部工具 ---------- */
function pad(n) { return n < 10 ? "0" + n : "" + n; }
/* 回收站保留期（改版3）：软删除满 7 天由 listEvents 顺手物理清除 */
var TRASH_MS = 7 * 24 * 3600 * 1000;
var _purgedAt = 0;
var _delCache = null;   /* F-10：回收站已删列表缓存；writeShard（唯一事件写出口）置脏 */
function purgeExpiredDeleted() {
  /* 2026-10-26：以前每次 listEvents 都把全部分片读一遍找过期软删，
     账单导入几千条后每刷一次页面都要全盘解一遍。
     改成 60 秒最多清一次；任何写入（writeShard）都会把计时清零，
     保证"刚软删的记录"下一次读就能被正确处理。 */
  if (Date.now() - _purgedAt < 60 * 1000) return;
  _purgedAt = Date.now();
  var now = Date.now();
  /* F-10（版本F 2026-10-31）：过期软删只可能存在于「删除索引登记过的月份」
   （syncDeletedIx 在每次写分片时维护）。索引已建时只扫这些月份——
   此前这里仍是全分片扫描，用户真机「回收站每次进入加载很久」的大头在此。
   索引未建（老版本升级首访）保持全扫一次，与 deletedEventsSync 建索引同批成本。 */
  var dix = wx.getStorageSync(DELETED_IX_KEY);
  var yms;
  if (dix && typeof dix === "object" && dix.__built) {
    yms = Object.keys(dix).filter(function (k) {
      return k !== "__built" && Array.isArray(dix[k]) && dix[k].length;
    });
  } else {
    yms = wx.getStorageSync(MONTH_INDEX_KEY) || [];
  }
  yms.forEach(function (ym) {
    var shard = readShard(ym);
    var next = shard.filter(function (e) {
      return !(e.deleted && e.deletedTs && now - e.deletedTs > TRASH_MS);
    });
    if (next.length !== shard.length) writeShard(ym, next);
  });
}
function monthKey(ts) {
  var d = new Date(ts);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1);
}
function dateKey(ts) {
  var d = new Date(ts);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
function uid() {
  return "ev_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}
function readShard(ym) {
  /* 1.2.0 多角度回归：存储被写坏时（同步写了一半、手工改缓存、旧版本遗留）这里可能
     读到字符串/对象，后面一 filter 就白屏。返回空数组是唯一不崩的选择，
     真正的兜底是「数据管理 → 体检修复」，但页面得先能打开。 */
  var v = wx.getStorageSync("pm_events_" + ym);
  return Array.isArray(v) ? v : [];
}
function writeShard(ym, arr) {
  wx.setStorageSync("pm_events_" + ym, arr);
  /* 有写入就把"刚清过"的计时清零：否则同一分钟内新软删的记录
     会因为缓存而清不掉，回收站里的过期数据也永远不回收 */
  _purgedAt = 0;
  _delCache = null;   /* F-10：所有事件写路径的必经点——回收站已删列表缓存置脏 */
  var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
  if (idx.indexOf(ym) < 0) { idx.push(ym); wx.setStorageSync(MONTH_INDEX_KEY, idx); }
  syncDeletedIx(ym, arr);
}

/* 维护「这个分片里哪些 id 是已删的」。只在集合真的变了才写存储，
   普通记账（新增/编辑未删的记录）不会产生任何额外写入。 */
function syncDeletedIx(ym, arr) {
  var ids = [];
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] && arr[i].deleted) ids.push(arr[i].id);
  }
  var map = wx.getStorageSync(DELETED_IX_KEY);
  if (!map || typeof map !== "object") map = {};
  var old = Array.isArray(map[ym]) ? map[ym] : null;
  var same = old && old.length === ids.length;
  if (same) {
    for (var k = 0; k < ids.length; k++) { if (old[k] !== ids[k]) { same = false; break; } }
  }
  if (same) return;
  if (ids.length) map[ym] = ids; else delete map[ym];
  wx.setStorageSync(DELETED_IX_KEY, map);
}

/* 读全部已删记录（回收站专用）。索引命中就只读涉及的分片；
   索引还没建过（老版本升级上来）时全量扫一次并把索引补建回来，之后不再全扫。
   F-10（版本F 2026-10-31）：结果加内存缓存——所有写路径都过 writeShard（置脏点唯一），
   二次进回收站（及同一会话内刷新）不再重读分片；返回数组浅拷贝防调用方污染缓存。 */
function deletedEventsSync() {
  if (_delCache) return _delCache.slice();
  var map = wx.getStorageSync(DELETED_IX_KEY);
  if (!map || typeof map !== "object") map = {};
  var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
  var out = [];
  if (map.__built) {
    for (var ym in map) {
      if (!map.hasOwnProperty(ym) || ym === "__built" || !map[ym] || !map[ym].length) continue;
      var want = {};
      for (var w = 0; w < map[ym].length; w++) want[map[ym][w]] = 1;
      var shard = readShard(ym);
      for (var j = 0; j < shard.length; j++) {
        if (shard[j] && shard[j].deleted && want[shard[j].id]) out.push(shard[j]);
      }
    }
  } else {
    /* 一次性：全量扫 + 建索引。之后进回收站只碰「删过东西的那几个月份」。 */
    for (var i = 0; i < idx.length; i++) {
      var s2 = readShard(idx[i]);
      for (var k2 = 0; k2 < s2.length; k2++) if (s2[k2] && s2[k2].deleted) out.push(s2[k2]);
      syncDeletedIx(idx[i], s2);
    }
    var m2 = wx.getStorageSync(DELETED_IX_KEY) || {};
    m2.__built = 1;
    wx.setStorageSync(DELETED_IX_KEY, m2);
  }
  out.sort(function (a, b) {
    /* 回收站按**删除时间**倒序（A-05）：最近删的在最上面，不是最近发生的。
       同毫秒删掉的多条（删习惯会一次删两条）用事件时间和 id 兜底，保证每次进页面顺序一致。 */
    var d = (b.deletedTs || b.ts || 0) - (a.deletedTs || a.ts || 0);
    if (d) return d;
    d = (b.ts || 0) - (a.ts || 0);
    if (d) return d;
    return String(a.id || "") < String(b.id || "") ? 1 : -1;
  });
  _delCache = out;
  return out.slice();
}
function notify() {
  for (var i = 0; i < listeners.length; i++) {
    try { listeners[i](); } catch (e) { /* 单个监听者异常不影响其他 */ }
  }
}

/* ---------- 写入规范化（2026-10-26） ----------
 用户真机反馈：导入回来的两条收入在账本里看得见，统计页却算不到。
 根因是外部数据（旧备份 / 别家软件 / 早期版本）里 amount 是字符串 "28.50"、
 ts 是字符串、date 没补零，而统计按 typeof number 过滤，整条被静默跳过。
 现在统一在写入口规范化：金额转数字、时间转毫秒、日期补零。 */
function toNum(v) {
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (typeof v === "string") {
    var n = parseFloat(v.replace(/[^0-9.\-]/g, ""));
    return isFinite(n) ? n : null;
  }
  return null;
}
function pad2s(n) { return n < 10 ? "0" + n : "" + n; }
function normDate(d) {
  var m = String(d || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return "";
  return m[1] + "-" + pad2s(+m[2]) + "-" + pad2s(+m[3]);
}
/* date 和 ts 打架时以 date 为准：账本按 date 显示、统计原先按 ts 归月，
 两边口径不一致就会出现「账本里有、统计里没有」。date 才是人看的那一份 */
function alignTs(ts, date) {
  var m = String(date || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  var d = new Date(ts);
  var tsOk = isFinite(ts) && ts > 0 && !isNaN(d.getTime());
  if (!m) return tsOk ? ts : NaN;
  if (!tsOk) return new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0).getTime();
  if (d.getFullYear() === +m[1] && d.getMonth() + 1 === +m[2] && d.getDate() === +m[3]) return ts;
  return new Date(+m[1], +m[2] - 1, +m[3], d.getHours(), d.getMinutes(), 0).getTime();
}

/* 同步读取全部事件（按 ts 倒序）——listEvents 与 exportAllSync 共用这一份口径，
 避免两处排序/过滤规则各写一遍后悄悄跑偏。 */
function allEventsSync(filter) {
  purgeExpiredDeleted();
  var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
  /* fromDate 是 "YYYY-MM-DD"，分片键是 "YYYY-MM"：早于该月的分片整块跳过。
     习惯卡片只看近 200 天，没必要为了它把所有历史月份都解一遍。 */
  var minYm = (filter && filter.fromDate) ? String(filter.fromDate).slice(0, 7) : "";
  var all = [];
  for (var i = 0; i < idx.length; i++) {
    if (minYm && String(idx[i]) < minYm) continue;
    var shard = readShard(idx[i]);
    for (var j = 0; j < shard.length; j++) shard[j]._seq = all.length + j;   /* 分片内写入序（同 ts 排序的次级键） */
    all = all.concat(shard);
  }
  /* 主键 ts 倒序；同毫秒（Date.now() 相同）时后写入的排前（_seq 越大越新）——稳定输出「新事件在最上」 */
  all.sort(function (a, b) { return (b.ts - a.ts) || (b._seq - a._seq); });
  if (!filter) return all.filter(function (e) { return !e.deleted; });
  return all.filter(function (e) {
    if (!filter.includeDeleted && e.deleted) return false;
    if (filter.type && e.type !== filter.type) return false;
    if (filter.fromDate && e.date < filter.fromDate) return false;
    if (filter.toDate && e.date > filter.toDate) return false;
    return true;
  });
}

/* ---------- 事件构造（addEvent 与 addEventsBatch 共用，避免两套字段白名单跑偏） ---------- */

/* 1.2.0（用户 10-28）：到期时间戳只认有效毫秒；缺失或非法时用 due 文字反解。
 旧实现是 `ev.dueTs || null`，于是任何一处没算出 dueTs 的入口都会留下空值，
 页面再按「有 dueTs 比 dueTs、没有就比创建日」判定 → 一律算今天。这是
 「明天/后天的待办全挤进今日待办」的根因。两处都不成立才算真的没排期。 */
function resolveDueTs(raw, due, base) {
  var n = Number(raw);
  if (isFinite(n) && n >= DUE.MIN_TS) return n;
  return DUE.dueTextToTs(due, base);
}

function buildEvent(ev) {
  ev = ev || {};
  var now = Date.now();
  var d0 = normDate(ev.date);
  var ts0 = alignTs(Number(ev.ts), d0);
  if (!isFinite(ts0) || ts0 <= 0) ts0 = now;
  var e = {
    id: ev.id || uid(),
    ts: ts0,
    date: d0 || dateKey(ts0),
    type: ev.type || "note",
    raw: ev.raw || "",
    text: ev.text || "",
    amount: toNum(ev.amount),
    category: ev.category || "",
    due: ev.due || "",
    dueTs: resolveDueTs(ev.dueTs, ev.due, ts0),
    done: !!ev.done,
    repeat: ev.repeat || null,
    /* 时间段任务（第一节课 08:00~09:40）与长期范围（学期/项目） */
    start: ev.start || "",
    end: ev.end || "",
    from: ev.from || "",
    to: ev.to || "",
    note: ev.note || "",   /* 改版3：待办备注 */
    remind: !!ev.remind,   /* A2：提醒开关（新建时直接带提醒的场景，如还款提醒；与 updateEvent patch 对齐） */
    tags: ev.tags || []
  };
  /* 1.2.0 真机 V1.1 B-04 收口（2026-10-30）：用户原话是「命中报销语义却没有报销标记」。
   第一版只在 parser 的「有金额即记账」分支里打了标，但真机上「晚饭28.5 明天报销」这类
   句子走的是另一条分支（先判成未来规划），标签照样丢——这就是报告里说的「引擎碎片化」。
   与其一条条分支补，不如在**唯一写入出口**做一次统一校验：只要是账目类事件、
   原文里说了「报销」、标签里还没有，就补上。幂等，重复写不会叠两个。 */
  if ((e.type === "expense" || e.type === "income") && e.tags.indexOf("报销") < 0
      && /报销/.test(String(e.raw || ""))) {
    e.tags = e.tags.concat(["报销"]);
  }
  /* A6：账户（不选则不写该字段——缺省即兼容，旧备份/旧账无 account 照常工作） */
  if (ev.account) e.account = ev.account;
  /* 习惯派生的待办标记（2026-10-25）：addEvent 是白名单复制，漏一行字段就没了，
   表现为"待办建出来了但没有习惯依据"，页面拿不到 habitName 就不会去查打卡记录 */
  if (ev.habitName) e.habitName = ev.habitName;
  /* 1.2.0 终轮封版 F45c（2026-10-29）：习惯规则的快照。BUG-03 修好之后，规则能靠它
   从回收站恢复，但白名单里一直没有这个字段——换机迁移、备份恢复照样把它丢掉，
   「快照跟着数据走」只兑现了半句。只在确实带快照时写，历史数据的形状一点不变。 */
  if (ev.habitMeta && ev.habitMeta.name) e.habitMeta = ev.habitMeta;
  /* 1.1.1 攒钱罐：账目与罐的关联。缺省不写 → 旧账、旧备份零影响。
   addEvent 是白名单复制，漏一行字段就没了（同 habitName 的坑），所以必须显式带走。
     fromSaving：这笔支出从哪个罐出    toSaving：这笔收入存进哪个罐
     savingId  ：攒钱待办指向的目标（「还差 ¥X」「每月存 ¥X」两种提醒用） */
  if (ev.fromSaving) e.fromSaving = ev.fromSaving;
  if (ev.toSaving) e.toSaving = ev.toSaving;
  if (ev.savingId) e.savingId = ev.savingId;
  /* 1.1.2 真机反馈（用户 10-28）：欠款提醒待办与「我的 → 欠款」那笔没有关联字段，
   完成待办后主页那笔欠账还挂着。debtId 指向 pm_setting_debts 里的条目，
   同 savingId 一样是白名单复制，漏这一行就整条链路断掉。 */
  if (ev.debtId) e.debtId = ev.debtId;
  /* 1.1.2-P0（用户 10-28「删了课表待办还在」）：课表派生的上课待办原本只带 courseId，
   但这个字段从来不在白名单里——写入那一刻就被丢掉，删课只能靠「课名+周几+时间」
   文本匹配，改个课名就清不掉。这里补上课程 id 与所属表 id，血缘才算真正落地。 */
  if (ev.courseId) e.courseId = ev.courseId;
  if (ev.scheduleId) e.scheduleId = ev.scheduleId;
  /* 1.2.0 深度穿透 S70（2026-10-29）：备份开始带回收站记录之后，白名单必须认识 deleted。
   原来这里没有这两个字段，导入那一刻标记被静默丢掉——已删的账会「复活」进主视图，
   统计跟着涨，用户看到的是「我明明删了的东西又回来了」。
   只在确实删除时写，存活记录不加这个键：历史数据的形状一点不变。 */
  if (ev.deleted) {
    e.deleted = true;
    e.deletedTs = Number(ev.deletedTs) || Date.now();
  }
  return e;
}

/* ---------- 结构化设置项的形状归一化（2026-10-26 全量体检） ----------
 背景：备份导入是「原样写回」，旧版本残留、别家软件改过的 JSON、手工编辑过的
 备份，都可能让结构型设置变形。页面把它们当结构体直接用，一处变形就整页崩：
   budget 缺 byCategory  → 记账页 refresh 抛错，整页白屏
   customCats 缺 income  → 记账页 refresh 抛错，整页白屏
   debts 变成对象/字符串 → 我的页、晨记页 forEach 抛错
 这些都是"用户什么都没做错、但页面打不开且无从恢复"的故障，所以在读取口
 统一兜一次形状。只归一化已经证实会把页面打崩的三个键，别的键保持原样，
 免得把用户数据"顺手修正"成另一种形态。
 注意：导出走 exportAllSync 的原始存储，不受这里影响——备份里仍是他本来的样子。 */
function numOr(v, dft) {
  var n = typeof v === "number" ? v : parseFloat(v);
  return isFinite(n) ? n : dft;
}
function arrOf(v) { return Array.isArray(v) ? v : []; }
function objOf(v) { return (v && typeof v === "object" && !Array.isArray(v)) ? v : {}; }
function normCustomCats(v) {
  var o = objOf(v), out = { expense: [], income: [] };
  ["expense", "income"].forEach(function (side) {
    out[side] = arrOf(o[side]).filter(function (c) {
      return c && typeof c === "object" && !Array.isArray(c) && typeof c.name === "string" && c.name;
    });
  });
  return out;
}
function normBudget(v) {
  var o = objOf(v), by = o.byCategory;
  return {
    monthly: numOr(o.monthly, 0),
    byCategory: (by && typeof by === "object" && !Array.isArray(by)) ? by : {}
  };
}
function normDebts(v) {
  return arrOf(v).filter(function (d) { return d && typeof d === "object" && !Array.isArray(d); });
}
/* 1.1.1 攒钱罐：非数组 → []，脏元素剔除，records 也兜一次形状。
 老备份没有这个键 → 默认 []（功能隐藏，不报错）。 */
function normSavings(v) {
  return arrOf(v).filter(function (s) {
    return s && typeof s === "object" && !Array.isArray(s) && typeof s.id === "string" && s.id;
  }).map(function (s) {
    var o = {};
    for (var k in s) { if (s.hasOwnProperty(k)) o[k] = s[k]; }
    o.records = arrOf(s.records).filter(function (r) {
      return r && typeof r === "object" && !Array.isArray(r) && typeof r.kind === "string";
    });
    return o;
  });
}
var SETTING_NORMS = {
  customCats: normCustomCats,
  budget: normBudget,
  debts: normDebts,
  savings: normSavings
};

/* ---------- 公开接口（签名固定，FR-7） ---------- */
var store = {

  /* 初始化：云模式则接管；本地模式灌示例数据。
   1.1.2：云初始化已收到 app.onLaunch 一处，这里不再 init 第二遍
   （原来两处都 init，控制台出现两条一模一样的 operateWXData:fail，看着像两个故障）。 */
  init: function () {
    if (!this.cloud.available()) this.seedIfEmpty();
  },

  onChange: function (fn) {
    listeners.push(fn);
    return function () {
      var i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  },

  /* 列出全部事件（按时间倒序）；filter: {type, fromDate, toDate, includeDeleted}
   改版3：软删除的事件默认不出现（includeDeleted 开关可读出，回收站用）；
   进入时顺手物理清除软删满 7 天的记录
   2026-10-26：实际读取抽成同步的 allEventsSync，listEvents 只是包一层 Promise。
   备份导出必须走同步版——否则 JSON.stringify 拿到的是 Promise 对象，
   备份里 events 会变成 {}，导入时一条都回不来（W42 当场揪出）。 */
  listEvents: function (filter) {
    return Promise.resolve(allEventsSync(filter));
  },

  /* 回收站专用（2026-10-30 真机 V1.1 A-04/A-05）：
   只返回已删记录、按**删除时间**倒序；读的范围收窄到「删过东西的那几个月份」，
   不再为了几条 7 天内删的记录把所有历史分片都解一遍。
   进入时顺手清一次过期（沿用 60 秒节流），保证 7 天外的记录不会一直挂在列表里。 */
  listDeleted: function () {
    purgeExpiredDeleted();
    return Promise.resolve(deletedEventsSync());
  },

  addEvent: function (ev) {
    var e = buildEvent(ev);
    var ym = monthKey(e.ts);
    var shard = readShard(ym);
    /* 1.2.0 多角度回归：id 冲突兜底。
       解析层用「毫秒时间戳 + 三位随机数」发 id，同一毫秒内连解析两次有 1/1000 概率撞车
       （用户连点两次「记一笔」就可能遇上）。两条同 id 进了同一个分片后，编辑 / 删除 /
       跳转详情都只会命中第一条 —— 用户会觉得"点这条删的是那条"，而且没有任何报错。
       这里发现重号就重发一个，成本只有一次数组遍历。 */
    if (shard.some(function (x) { return x && x.id === e.id; })) e.id = uid();
    shard.push(e);
    writeShard(ym, shard);
    notify();
    return Promise.resolve(e);
  },

  /* 批量写入（2026-10-26）：账单导入几千条时，逐条 addEvent 会退化成
   「每条都把整个月分片读出来再写回去」，2205 条要写几百万字节，真机上肉眼可见地卡。
   这里按月份分组，一个月只读一次、写一次。返回写入条数。 */
  addEventsBatch: function (list) {
    list = list || [];
    var byMonth = {}, order = [];
    for (var i = 0; i < list.length; i++) {
      var e = buildEvent(list[i]);
      var ym = monthKey(e.ts);
      if (!byMonth[ym]) { byMonth[ym] = []; order.push(ym); }
      byMonth[ym].push(e);
    }
    for (var j = 0; j < order.length; j++) {
      var y = order[j];
      writeShard(y, readShard(y).concat(byMonth[y]));
    }
    if (order.length) notify();
    return Promise.resolve(list.length);
  },

  /* 按 id 取一条（含已软删的，调用方自己看 deleted）。
   1.1.2-P0：欠款的 syncDebtTodo 原来直接 updateEvent(todoId)，而 updateEvent
   能找到「已软删」的记录并照样改成功——于是 todoId 一直指向一条用户看不见的
   待办，界面表现为「提醒开关是开的，但待办里没有」。更新前必须先确认它还活着。 */
  getEvent: function (id) {
    if (!id) return null;
    var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
    for (var i = 0; i < idx.length; i++) {
      var shard = readShard(idx[i]);
      for (var j = 0; j < shard.length; j++) {
        if (shard[j].id === id) return shard[j];
      }
    }
    return null;
  },

  updateEvent: function (id, patch) {
    var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
    for (var i = 0; i < idx.length; i++) {
      var shard = readShard(idx[i]);
      for (var j = 0; j < shard.length; j++) {
        if (shard[j].id === id) {
          for (var k in patch) { if (patch.hasOwnProperty(k)) shard[j][k] = patch[k]; }
          /* 1.1.2 体检：改日期跨月时，记录原来只改字段、留在旧月份分片里。
           页面按 date 过滤所以看着是对的，但分片本来就是「这个月的数据」，
           记在 10 月分片里而日期是 9 月，备份/清空/按分片查询迟早对不上。
           这里按新的 ts 归位；同月则原地写回。 */
          var want = monthKey(Number(shard[j].ts) || 0);
          if (want && isFinite(Number(shard[j].ts)) && want !== idx[i]) {
            var moved = shard[j];
            shard.splice(j, 1);
            writeShard(idx[i], shard);
            writeShard(want, readShard(want).concat([moved]));
            notify();
            return Promise.resolve(moved);
          }
          writeShard(idx[i], shard);
          notify();
          return Promise.resolve(shard[j]);
        }
      }
    }
    return Promise.reject(new Error("event not found: " + id));
  },

  /* 删除 → 软删除（改版3）：进回收站可撤销，7 天后由 listEvents 物理清除。
   签名不变（Promise<boolean>）；id 未命中 resolve(false)，调用方无需 catch */
  deleteEvent: function (id) {
    return this.updateEvent(id, { deleted: true, deletedTs: Date.now() })
      .then(function () { notify(); return true; })
      .catch(function () { return false; });
  },

  /* 撤销删除（回收站取回）；id 未命中 reject，调用方须 catch 兜底 */
  restoreEvent: function (id) {
    return this.updateEvent(id, { deleted: false, deletedTs: null })
      .then(function (ev) { notify(); return ev; });
  },

  /* 回收站「彻底删除」：物理移除，不可恢复；id 未命中 reject，调用方须 catch 兜底 */
  purgeEvent: function (id) {
    var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
    for (var i = 0; i < idx.length; i++) {
      var shard = readShard(idx[i]);
      for (var j = 0; j < shard.length; j++) {
        if (shard[j].id === id) {
          shard.splice(j, 1);
          writeShard(idx[i], shard);
          notify();
          return Promise.resolve(true);
        }
      }
    }
    return Promise.reject(new Error("event not found: " + id));
  },

  /* ---------- A6 账户（改版2） ----------
   极简口径：余额 = 期初(accountOpenings) + 该账户收入 − 支出；无转账（刻意边界）
   默认四账户、上限 8（防 chips 撑爆）；删除账户仅移除显示，记录保留 */
  DEFAULT_ACCOUNTS: ["微信", "支付宝", "现金", "银行卡"],

  accountsOf: function () {
    var acc = null;
    try { acc = this.getSetting("accounts", null); } catch (e) { acc = null; }
    if (!acc || !Array.isArray(acc) || !acc.length) acc = this.DEFAULT_ACCOUNTS.slice();
    return acc.slice(0, 8);
  },

  /* 账户改名：跨全部分月分片同步旧记录的 account 字段（改名后旧账仍归入新账户） */
  renameAccountEvents: function (oldName, newName) {
    var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
    var changed = 0;
    idx.forEach(function (ym) {
      var shard = readShard(ym);
      var hit = false;
      shard.forEach(function (e) {
        if (e.account === oldName) { e.account = newName; hit = true; changed++; }
      });
      if (hit) writeShard(ym, shard);
    });
    if (changed) notify();
    return Promise.resolve(changed);
  },

  /* 统计：sumAmount({type, fromDate, toDate}) → 总额；todayTodos() → 今日待办未完成数 */
  sumAmount: function (filter) {
    return this.listEvents(filter).then(function (list) {
      var s = list.reduce(function (a, e) {
        return a + (typeof e.amount === "number" ? e.amount : 0);
      }, 0);
      /* 归一到两位小数（2026-10-26 全量体检）：0.1 累加十次会得到
         1.0999999999999999，四个调用方目前都各自 Math.round 过一遍，
         但这属于"每个调用点都要记得取整"的隐性约定，漏一处就直接显示成
         ¥1.0999999999999999。金额口径统一在出口收口。 */
      return Math.round(s * 100) / 100;
    });
  },

  todayTodos: function (now) {
    /* 1.2.0（用户 10-29 真机）：原来按 e.date（**创建日**）筛 fromDate=toDate=今天，
     于是导入课表当天，首页公告「今日待办 6 项」——整张课表都算今天，跟星期几无关；
     而晨报「今日要事」按到期判定只显示当天的两节，两边对不上。
     现在与晨报、待办页「今日」同一个判定源：DUE.isDueOn。 */
    var d = now instanceof Date ? now : new Date(now || Date.now());
    return this.listEvents({ type: "todo" }).then(function (list) {
      return list.filter(function (e) { return !e.done && DUE.isDueOn(e, d); }).length;
    });
  },

  getSetting: function (key, fallback) {
    var v = wx.getStorageSync("pm_setting_" + key);
    if (v === "" || v === undefined || v === null) return fallback !== undefined ? fallback : null;
    var norm = SETTING_NORMS[key];
    return norm ? norm(v) : v;
  },
  setSetting: function (key, value) {
    wx.setStorageSync("pm_setting_" + key, value);
    notify();
    return Promise.resolve(value);
  },

  /* 全量导出（备份/迁移用）—— 改版1 升 v1.1：
   内容 = events + pm_profile（档案：编号/经验/签到/勋章，随备份走，换机导入即续号）
        + 全部 pm_setting_* 动态扫描（10 个既有键 + 未来新键全覆盖，换机不丢设置）
   旧版 v1 备份（无 profile）导入时跳过档案，不受影响 */
  exportAll: function () {
    return Promise.resolve(this.exportAllSync());
  },

  /* 同步版：数据全在 Storage 里，读它本就是同步操作，之前套 Promise 只是历史包袱。
   2026-10-26 用户真机「分享备份文件」失败 —— 导出链路里只要有一处异步，
   wx.shareFileMessage 就会脱离用户点击的调用栈，iOS 上直接 fail。
   所以给它一条全同步的路，让分享发生在点击的同一个执行轮里。 */
  exportAllSync: function () {
    var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
    /* 1.2.0 深度穿透 S67b（2026-10-29）：备份漏掉整回收站。
     原来走 allEventsSync() 的无参版本，那个版本第 127 行是 `filter(e => !e.deleted)`——
     于是「删了但还没彻底删」的记录根本不进备份。用户在这 30 天里换机，
     那批数据永久消失，而且备份还提示成功，无声无息。
     现在带 includeDeleted：回收站记录以 deleted:true 原样进备份，
     导入侧 buildEvent 认识这个字段，进来仍是垃圾桶里的一条（不会复活进主视图）。
     顺带两件事：
       · 存活的记录补 deleted:false —— 结构对齐，对账/回归工具不用再判「这个键有没有」；
       · 剔掉 _seq —— 那是 allEventsSync 给同毫秒排序用的运行时序号，不该落进用户的备份。 */
    var events = allEventsSync({ includeDeleted: true }).map(function (e) {
      var o = {};
      for (var k in e) if (k !== "_seq") o[k] = e[k];
      if (o.deleted === undefined) o.deleted = false;
      return o;
    });
    var settings = {};
    try {
      var keys = wx.getStorageInfoSync().keys || [];
      keys.forEach(function (k) {
        if (k.indexOf("pm_setting_") === 0) settings[k.slice(11)] = wx.getStorageSync(k);
      });
    } catch (e) { /* 存储信息不可读时 settings 留空，不阻断导出 */ }
    var profile = {};
    try { profile = wx.getStorageSync("pm_profile") || {}; } catch (e2) {}
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) profile = {};
    return {
      exportedAt: Date.now(), version: "1.1",
      months: idx, events: events, settings: settings, profile: profile
    };
  },

  /* 导入备份（改版1 新增，配合 exportAll）：
   格式错 reject；旧版 v1 备份（无 profile）跳过档案不崩；
   档案整体替换（换机续号语义）；设置按键覆盖（备份里有才写，不删本机多出的键）；
   记录按 id 合并（2026-10-26 起，原为整月覆盖，理由见函数内注释） */
  importAll: function (data) {
    if (!data || !Array.isArray(data.events)) return Promise.reject(new Error("备份格式不对：events 缺失"));
    /* 2026-10-26：以前只认「数字 ts」，备份里 ts 是字符串或只带 date 就整份拒绝；
       现在放宽到"ts 或 date 至少有一个"，逐条走 buildEvent 规范化后再落库 */
    var valid = data.events.every(function (ev) {
      if (!ev || typeof ev !== "object") return false;
      if (typeof ev.ts === "number" && isFinite(ev.ts)) return true;
      if (typeof ev.ts === "string" && ev.ts.trim()) return true;
      return typeof ev.date === "string" && !!ev.date.trim();
    });
    if (!valid) return Promise.reject(new Error("备份格式不对：有事件缺少时间"));
    if (data.profile && (typeof data.profile !== "object" || Array.isArray(data.profile))) {
      return Promise.reject(new Error("备份格式不对：profile 非对象"));
    }
    var byMonth = {};
    data.events.forEach(function (ev) {
      var e = buildEvent(ev);   /* 规范化：金额字符串→数字、ts→毫秒、date 补零且与 ts 对齐 */
      var ym = monthKey(e.ts);
      (byMonth[ym] = byMonth[ym] || []).push(e);
    });
    /* 按 id 合并（2026-10-26 用户确认，原为「整月覆盖」）：
     覆盖式实测会把本机同月记录整片删掉，而且只删备份里出现的月份——
     本机 10 月 3 条 + 11 月 1 条，导入只含 10 月的备份后，10 月归零、11 月还在，
     结果是新旧混杂，丢的数据连回收站都进不去。备份本是保命的，不能顺手删数据。
     现在：同 id 用备份版本覆盖（可救回误删），新 id 追加，本机其余记录一条不动；
     同一份备份重复导入也不会产生重复。想彻底回到旧状态，先「清空记录」再导入。 */
    var added = 0, replaced = 0;
    Object.keys(byMonth).forEach(function (ym) {
      var cur = readShard(ym);
      var pos = {}, i;
      for (i = 0; i < cur.length; i++) pos[cur[i].id] = i;
      byMonth[ym].forEach(function (e) {
        if (pos[e.id] !== undefined) { cur[pos[e.id]] = e; replaced++; }
        else { cur.push(e); added++; }
      });
      writeShard(ym, cur);
    });
    if (data.settings && typeof data.settings === "object" && !Array.isArray(data.settings)) {
      Object.keys(data.settings).forEach(function (k) {
        wx.setStorageSync("pm_setting_" + k, data.settings[k]);
      });
    }
    if (data.profile && typeof data.profile === "object") {
      wx.setStorageSync("pm_profile", data.profile);   /* 整体替换 = 换机续号 */
    }
    notify();
    return Promise.resolve({
      events: data.events.length, months: Object.keys(byMonth).length,
      added: added, replaced: replaced   /* 新增多少条 / 覆盖了多少条（提示文案用） */
    });
  },

  /* ---------- 清数据（2026-10-25 版本H · 用户真机反馈） ----------
   拆成两级，口径不同，别混为一谈：
     clearRecords —— 软删全部记录 + 清掉习惯设置，进回收站，7 天内可还原。档案/编号/偏好设置不动。
     resetAll     —— 硬删：记录 + 全部分片索引 + 全部 pm_setting_* + 档案，回到初装状态。
   为什么清空记录走软删：回收站是现成的兜底，一键清掉几百条却救不回来，
   这种"不可逆"的按钮在真机上害死人。留 7 天窗，误点也赔得起。
   resetAll 保留 pm_seeded（不再灌示例数据）——刚清空就冒出三条示例，最招人烦。
   2026-10-26 用户真机反馈「清空后习惯还在」：
   习惯不是事件，是 pm_setting_habitRules 里的**规则**——打卡记录删了，
   规则还在，习惯页照样列出来，等于没清干净。所以连规则一起清。
   学到的习惯词（nluHabitWords）同理，它也是用户内容，不是偏好。 */
  clearRecords: function () {
    var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
    var now = Date.now();
    var n = 0;
    idx.forEach(function (ym) {
      var shard = readShard(ym);
      var hit = false;
      shard.forEach(function (e) {
        if (!e.deleted) { e.deleted = true; e.deletedTs = now; hit = true; n++; }
      });
      if (hit) writeShard(ym, shard);
    });
    var habits = 0;
    CONTENT_SETTINGS.forEach(function (k) {
      var cur = wx.getStorageSync("pm_setting_" + k);
      if (k === "habitRules") habits = cur ? Object.keys(cur).length : 0;
      if (cur) wx.removeStorageSync("pm_setting_" + k);
    });
    /* 2026-10-31 真机反馈三①：清空全部记录漏了攒钱罐（pm_setting_savings）——
     它不在 CONTENT_SETTINGS 里，普通记录清完罐子照旧。业务记录口径应含罐：
     连罐带存取记录一起清，并在返回值/确认文案里如实告知（罐不进回收站，清前有确认）。 */
    var jars = 0;
    try {
      var sv = wx.getStorageSync("pm_setting_savings");
      if (Array.isArray(sv)) jars = sv.length;
      if (sv && sv.length) wx.removeStorageSync("pm_setting_savings");
    } catch (e) { /* 存储不可读时跳过，不阻断主流程 */ }
    notify();
    return Promise.resolve({ events: n, habits: habits, savings: jars });
  },

  resetAll: function () {
    var idx = wx.getStorageSync(MONTH_INDEX_KEY) || [];
    var n = 0;
    idx.forEach(function (ym) {
      n += readShard(ym).length;
      wx.removeStorageSync("pm_events_" + ym);
    });
    wx.removeStorageSync(MONTH_INDEX_KEY);
    try {
      var keys = wx.getStorageInfoSync().keys || [];
      keys.forEach(function (k) {
        if (k.indexOf("pm_setting_") === 0) wx.removeStorageSync(k);
      });
    } catch (e) { /* 存储信息不可读时跳过，记录已删完，不阻断 */ }
    wx.removeStorageSync("pm_profile");
    notify();
    return Promise.resolve({ events: n, months: idx.length });
  },

  /* 记录总数（清数据确认框用；只数未删的，和用户在列表里看到的一致） */
  countEvents: function () {
    return this.listEvents().then(function (list) { return list.length; });
  },

  /* 示例数据：仅首次启动且无数据时灌入，打「示例」标签便于识别删除 */
  seedIfEmpty: function () {
    var self = this;
    if (wx.getStorageSync("pm_seeded")) return Promise.resolve(false);
    wx.setStorageSync("pm_seeded", true);
    return this.listEvents().then(function (list) {
      if (list.length) return false;
      var now = new Date();
      var yest = new Date(now.getTime() - 86400000);
      var ym = dateKey(yest.getTime());
      return Promise.all([
        self.addEvent({ ts: yest.setHours(12, 20, 0, 0), type: "expense", raw: "午饭·楼下面馆", text: "面馆", amount: 28, category: "餐饮", tags: ["示例"] }),
        self.addEvent({ ts: yest.setHours(9, 5, 0, 0), type: "expense", raw: "地铁通勤", text: "地铁", amount: 6, category: "交通", tags: ["示例"] }),
        self.addEvent({ type: "todo", raw: "写周报", text: "写周报", due: "今天 18:00", dueTs: new Date(now).setHours(18, 0, 0, 0), tags: ["示例"] })
      ]).then(function () { return true; });
    });
  },

  /* ---------- 云同步接口（S1 预留，云环境开通后启用） ---------- */
  cloud: {
    available: function () {
      return !!(CONFIG.cloud.enabled && CONFIG.cloud.envId && typeof wx !== "undefined" && wx.cloud);
    },
    enable: function (envId) {
      wx.cloud.init({ env: envId, traceUser: true });
      return Promise.resolve(true);
    },
    /* 推/拉接口在云环境开通后实现（M 系列冲刺）；当前返回明确错误，不静默失败 */
    push: function () {
      return Promise.reject(new Error("云环境未开通：请在 config.js 填入 envId"));
    },
    pull: function () {
      return Promise.reject(new Error("云环境未开通：请在 config.js 填入 envId"));
    }
  }
};

module.exports = store;

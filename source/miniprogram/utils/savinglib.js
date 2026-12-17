/* utils/savinglib.js —— 攒钱罐数据层（1.1.1-F1/F2，用户 2026-10-27 定案）
 核心模型：**不搬钱，只给钱贴标签。**
   银行卡里 10,000 还是 10,000，其中 3,000 被贴上「买电脑」的标签，
   于是能自由花的是 7,000。这个标签就是罐子的 saved。
 因此余额算法（期初 + 收入 − 支出）、统计口径、CSV、备份格式全部不动。
 saved 为什么由流水派生、不落库：
   记了「从买电脑出 500」，后来把这笔账删了。若 saved 是存下的数字，就永远少 500。
   派生重算时发现该流水的 evId 在账目里找不到 → 自动剔除，额度自己回来。
   不需要改 deleteEvent，不需要补偿逻辑，天然自愈。
 存储：pm_setting_savings（数组）——exportAllSync 动态扫描 pm_setting_*，
   随备份自动走；换机导入后「还差 ¥X」待办 id 会失效，由 saving 页 onShow 重建。
 数据模型：
   sv = { id, name, target, deadline:"YYYY-MM-DD"|"", account:"银行卡"|"",
          icon:"ic-cat-x", color:"accent"|"green"|"gold"|"cyan",
          monthlyPlan:0, planDay:1, remind:true,
          dueTodoId:"", planTodoId:"", doneAt:null, createdAt,
          records:[{ id, ts, amount, kind:"in"|"out"|"take", note:"", evId:"" }] }
 账目可选字段：fromSaving（支出从哪个罐出）/ toSaving（收入存进哪个罐）。
   缺省不写 → 旧账、旧备份零影响。
 纯函数为主，页面只管渲染；派生/校验都能单独测。
 */
var Store = require("./store");
var KEY = "savings";

/* 上限 12：攒钱页是独立页面、列表可滚动，比账户上限 8 宽松；
 但「从攒钱罐出」的选择器要一屏列完，超过 12 个就得翻两屏，所以不放开 */
var MAX_TARGETS = 12;
/* 颜色只认这四支语义色（渲染时映射成 var(--accent/green/gold/cyan)），
 不新增色值——项目约定「页面禁止自定义色值，一律用 var(--*)」 */
var COLORS = ["accent", "green", "gold", "cyan"];
/* 新建目标的快捷模板：只预填名字+图标+颜色，名字随时可改 */
var TEMPLATES = [
  { key: "travel", name: "旅行基金", icon: "plane", color: "cyan", target: 5000 },
  { key: "emergency", name: "应急金", icon: "piggy-bank", color: "green", target: 10000 },
  { key: "bigitem", name: "买大件", icon: "laptop", color: "accent", target: 8000 },
  { key: "study", name: "学习投入", icon: "book-open", color: "gold", target: 3000 }
];

function pad2(n) { return n < 10 ? "0" + n : "" + n; }
function uid() { return "sv_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36); }
function recId() { return "rc_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36); }
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function num(v, dft) {
  var n = typeof v === "number" ? v : parseFloat(v);
  return isFinite(n) ? n : (dft === undefined ? 0 : dft);
}
function todayKey(now) {
  var d = now ? new Date(now) : new Date();
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

/* ---------- 存储读写 ---------- */
function list() {
  var arr = Store.getSetting(KEY, []);
  return Array.isArray(arr) ? arr : [];
}
function saveAll(arr) {
  return Store.setSetting(KEY, Array.isArray(arr) ? arr : []);
}
function get(id) {
  var arr = list();
  for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
  return null;
}

/* 新建/覆盖（同 id 覆盖，新 id 追加）——返回 Promise<保存后的 sv> */
function save(sv) {
  if (!sv || !String(sv.name || "").trim()) return Promise.reject(new Error("目标还没有名字"));
  var t = num(sv.target, 0);
  if (!(t > 0)) return Promise.reject(new Error("目标金额要大于 0"));
  var arr = list();
  var hit = false;
  if (!sv.id) {
    if (arr.length >= MAX_TARGETS) return Promise.reject(new Error("最多 " + MAX_TARGETS + " 个目标，可以先删掉已完成的"));
    sv.id = uid();
    sv.createdAt = Date.now();
    sv.records = Array.isArray(sv.records) ? sv.records : [];
    arr.push(sv);
  } else {
    arr = arr.map(function (x) { if (x.id === sv.id) { hit = true; return sv; } return x; });
    if (!hit) return Promise.reject(new Error("目标不存在或已删除"));
  }
  return saveAll(arr).then(function () { return sv; });
}

/* 删除目标：标签随之消失（saved 一起没），records 一并删除，账目本身保留。
 这就是「钱回可用」——因为可用 = 资产合计 − Σ罐，罐没了自然回来。 */
function remove(id) {
  return saveAll(list().filter(function (x) { return x.id !== id; }));
}

/* ---------- 流水与派生 ---------- */
function pushRecord(sv, rec) {
  sv.records = Array.isArray(sv.records) ? sv.records : [];
  sv.records.push(rec);
  return rec;
}
function makeRecord(amount, kind, note, evId, ts) {
  return {
    id: recId(), ts: ts || Date.now(), amount: round2(amount),
    kind: kind, note: note || "", evId: evId || ""
  };
}

/* 账目索引：{ id: true }。用于剔除「已被删掉的账目」关联的流水 */
function indexEvents(events) {
  var idx = {};
  (events || []).forEach(function (e) { if (e && e.id) idx[e.id] = true; });
  return idx;
}

/* 单罐已攒 = Σ存入 − Σ花掉 − Σ撤回；evId 失效的流水自动剔除（账目被删→额度回滚） */
function savedOf(sv, evIndex) {
  if (!sv) return 0;
  var s = 0;
  (sv.records || []).forEach(function (r) {
    if (!r) return;
    if (r.evId && evIndex && !evIndex[r.evId]) return;   /* 关联账目已删除 → 不计 */
    var a = num(r.amount, 0);
    if (r.kind === "in") s += a;
    else if (r.kind === "out" || r.kind === "take") s -= a;
  });
  return Math.max(0, round2(s));
}

/* 本月已存（卡片上「本月已存 ¥500 / 计划 ¥800」用） */
function monthIn(sv, evIndex, now) {
  if (!sv) return 0;
  var d = now ? new Date(now) : new Date();
  var y = d.getFullYear(), m = d.getMonth();
  var s = 0;
  (sv.records || []).forEach(function (r) {
    if (!r || r.kind !== "in") return;
    if (r.evId && evIndex && !evIndex[r.evId]) return;
    var rd = new Date(r.ts || 0);
    if (rd.getFullYear() === y && rd.getMonth() === m) s += num(r.amount, 0);
  });
  return round2(s);
}

/* 剩余天数（无截止日 → null） */
function daysLeft(sv, now) {
  if (!sv || !sv.deadline) return null;
  var p = String(sv.deadline).split("-").map(Number);
  if (p.length !== 3 || !p[0]) return null;
  var d0 = now ? new Date(now) : new Date();
  var base = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate());
  var tgt = new Date(p[0], p[1] - 1, p[2]);
  return Math.round((tgt - base) / 86400000);
}

/* 按剩余时间算的月供（不限期 → null） */
function monthlyNeed(sv, saved, now) {
  var dl = daysLeft(sv, now);
  if (dl === null) return null;
  var rest = round2(num(sv.target) - num(saved));
  if (rest <= 0) return 0;
  if (dl <= 0) return rest;                 /* 已过期：缺口全额 */
  var months = Math.max(1, Math.ceil(dl / 30));
  return Math.ceil(rest / months);
}

/* 达成判定：saved ≥ target（target 为 0 视为未达成，防脏数据） */
function isDone(sv, saved) {
  var t = num(sv && sv.target, 0);
  return t > 0 && num(saved) >= t;
}

/* ---------- 汇总（攒钱页 / 统计页 / 我的页共用一套口径） ---------- */
/* events 传进来（Store.listEvents 的结果）才能做 evId 失效剔除；
 不传就按 records 原样算（页面忘了传时的降级，不会崩） */
function summarize(events, now) {
  var arr = list();
  var idx = events ? indexEvents(events) : null;
  var rows = arr.map(function (sv) {
    var saved = savedOf(sv, idx);
    var target = num(sv.target, 0);
    var pct = target > 0 ? Math.min(999, Math.round(saved / target * 100)) : 0;
    var dl = daysLeft(sv, now);
    var done = isDone(sv, saved);
    return {
      sv: sv, id: sv.id, name: sv.name, target: target,
      saved: saved, pct: pct, done: done,
      deadline: sv.deadline || "", daysLeft: dl,
      monthlyNeed: monthlyNeed(sv, saved, now),
      monthIn: monthIn(sv, idx, now),
      color: sv.color || "accent", icon: sv.icon || "package",
      remain: Math.max(0, round2(target - saved))
    };
  });
  /* 排序：未达成按剩余天数升序（最紧的排最上面，不限期排最后），已达成沉底。
   不做手动拖拽 —— 少一类交互就少一类 bug。 */
  rows.sort(function (a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    var da = a.daysLeft === null ? 999999 : a.daysLeft;
    var db = b.daysLeft === null ? 999999 : b.daysLeft;
    if (da !== db) return da - db;
    return (a.sv.createdAt || 0) - (b.sv.createdAt || 0);
  });
  var totalSaved = 0, totalTarget = 0, openN = 0, doneN = 0;
  rows.forEach(function (r) {
    totalSaved += r.saved;
    totalTarget += r.target;
    if (r.done) doneN++; else openN++;
  });
  return {
    rows: rows,
    count: rows.length,
    openCount: openN,
    doneCount: doneN,
    totalSaved: round2(totalSaved),
    totalTarget: round2(totalTarget),
    /* 总进度用加权（Σ已攒 / Σ目标），不是各目标百分比的平均 ——
     否则一个 ¥500 的小目标攒满，会把 ¥8000 的大目标进度虚抬上去 */
    pct: totalTarget > 0 ? Math.round(totalSaved / totalTarget * 100) : 0
  };
}

/* 可用余额 = 资产合计 − Σ所有罐的 saved。
 不含在资产里的钱不能贴标签，所以这里只做减法，不碰资产算法本身。 */
function available(assetsTotal, events) {
  var s = summarize(events);
  return round2(num(assetsTotal) - s.totalSaved);
}

/* ---------- 资产口径（与「我的」页 loadAssets 同源，避免三处各写一遍） ----------
 余额 = 期初(accountOpenings) + 该账户收入 − 支出；无 account 字段的旧账不计入；
 已删除账户的旧账不显示（记录仍保留）。返回 { bal:{账户:余额}, total } */
function accountBalances(events) {
  var accounts = Store.accountsOf();
  var openings = Store.getSetting("accountOpenings", {}) || {};
  var bal = {};
  accounts.forEach(function (a) { bal[a] = num(openings[a], 0); });
  (events || []).forEach(function (e) {
    if (!e || (e.type !== "expense" && e.type !== "income") || !e.amount || !e.account) return;
    if (!(e.account in bal)) return;
    bal[e.account] += (e.type === "income" ? e.amount : -e.amount);
  });
  var total = 0;
  Object.keys(bal).forEach(function (k) { bal[k] = round2(bal[k]); total += bal[k]; });
  return { bal: bal, total: round2(total), accounts: accounts };
}

/* 「从攒钱罐出」选择器用：只列未达成，按剩余天数排序，带各罐余额 */
function spendOptions(events) {
  return summarize(events).rows.filter(function (r) { return !r.done; })
    .map(function (r) { return { id: r.id, name: r.name, saved: r.saved, color: r.color, icon: r.icon }; });
}
/* 「存入攒钱罐」选择器用：含已达成（允许继续攒，显示超额） */
function depositOptions(events) {
  return summarize(events).rows.map(function (r) {
    return { id: r.id, name: r.name, saved: r.saved, target: r.target, done: r.done, color: r.color, icon: r.icon };
  });
}

/* ---------- 校验 ---------- */
/* 存入：已达成允许（多攒点备用），但要提示；绑定账户时校验该账户「剩余可贴额度」。
 acctFree 由调用方算：账户余额 − 该账户上其他罐标签之和（同账户多罐时按总和） */
function checkDeposit(sv, amount, savedNow, acctFree) {
  var a = num(amount, 0);
  if (!(a > 0)) return { ok: false, msg: "存入金额要大于 0" };
  if (acctFree !== null && acctFree !== undefined && a > num(acctFree) + 1e-9) {
    return { ok: false, msg: (sv && sv.account ? sv.account : "这个账户") + "只剩 ¥" + round2(acctFree) + " 可以贴标签" };
  }
  var over = round2(num(savedNow) + a - num(sv && sv.target));
  return { ok: true, exceed: over > 0 ? over : 0 };
}
/* 支出从罐里出：不能超过罐内 saved */
function checkSpend(sv, amount, savedNow) {
  var a = num(amount, 0);
  if (!(a > 0)) return { ok: false, msg: "金额要大于 0" };
  var s = num(savedNow, 0);
  if (a > s + 1e-9) {
    return { ok: false, msg: "「" + ((sv && sv.name) || "这个目标") + "」只攒了 ¥" + round2(s) };
  }
  return { ok: true };
}

/* 账户级可贴额度：账户余额 − 该账户其他罐的标签之和（不含当前罐）
 events 用于派生各罐 saved；返回 null 表示该罐没绑账户（不做账户级校验） */
function accountFree(sv, accountBalance, events) {
  if (!sv || !sv.account) return null;
  var s = summarize(events);
  var used = 0;
  s.rows.forEach(function (r) {
    if (r.id === sv.id) return;
    if (r.sv && r.sv.account === sv.account) used += r.saved;
  });
  return round2(num(accountBalance) - used);
}

/* ---------- 记账联动：写入/移除关联流水 ----------
 注意：这些函数**改完就落库**（返回 Promise<sv>）。
 原因：Store.getSetting 每次读都会过形状归一化、返回的是新副本（真机上 storage 也
 是 JSON 序列化），只改内存对象不 save，页面上看到的就是「存了钱但进度没动」。 */
/* 往「存储里最新的那份」追加一条流水并落库。
 不直接用传进来的 sv 整条覆盖：页面手里的 sv 可能是上一步的副本，
 整条覆盖会把期间写进去的 dueTodoId / planTodoId 抹掉（表现为待办重复生成）。 */
function pushToLatest(sv, rec) {
  if (!sv || !sv.id) return Promise.resolve(null);
  var arr = list();
  var hit = null;
  arr = arr.map(function (x) { if (x.id === sv.id) { hit = x; return x; } return x; });
  if (!hit) return Promise.resolve(null);
  pushRecord(hit, rec);
  return saveAll(arr).then(function () { return hit; });
}

function applyExpense(sv, amount, evId, note, ts) {
  return pushToLatest(sv, makeRecord(amount, "out", note, evId, ts));
}
/* 收入「存进罐」 */
function applyIncome(sv, amount, evId, note, ts) {
  return pushToLatest(sv, makeRecord(amount, "in", note, evId, ts));
}
/* 手动存入（不关联账目：钱本来就在账户里，只是贴标签） */
function deposit(sv, amount, note) {
  return pushToLatest(sv, makeRecord(amount, "in", note, "", Date.now()));
}
/* 撤回标签（手动取出，钱回可用） */
function withdraw(sv, amount, note) {
  return pushToLatest(sv, makeRecord(amount, "take", note, "", Date.now()));
}

/* 一笔账的罐关联整体对齐：把这笔账从**所有罐**里摘掉，再按需挂到目标罐。
 为什么是全摘式、不按 fromId/toId 定点清：
   编辑弹层里「支出 → 切收入」时，旧关联在 fromSaving 上、新关联在 toSaving 上。
   只按当前侧清，旧罐会残留一条 out 流水（evId 还在，自愈逻辑不会剔除它），
   表现为「钱从罐里扣了两次但只存了一次」。全摘只用一次遍历，逻辑不会漏。
   目标罐最多 12 个，遍历成本可忽略。
 fromId 保留在签名里只作语义标注（要摘掉的那一侧），实现上不参与判断。
 ts 传账目自己的时间，别用 Date.now()——否则改 8 月的账会算进「本月已存」。 */
function rebindEvent(evId, amount, kind, fromId, toId, ts) {
  var arr = list();
  var target = toId || "";
  arr.forEach(function (sv) {
    sv.records = (Array.isArray(sv.records) ? sv.records : []).filter(function (r) { return r.evId !== evId; });
    if (target && sv.id === target) pushRecord(sv, makeRecord(amount, kind, "", evId, ts || Date.now()));
  });
  return saveAll(arr);
}

/* 删除目标时把账目上的关联字段清掉（账目保留，只是不再指向已删的罐）。
 不清的话账目会指向一个不存在的 id，账单里会显示一个空标签。 */
function detachEvents(targetId, events) {
  var hits = [];
  (events || []).forEach(function (e) {
    if (e && (e.fromSaving === targetId || e.toSaving === targetId)) hits.push(e.id);
  });
  return hits.reduce(function (p, id) {
    return p.then(function () {
      return Store.updateEvent(id, { fromSaving: "", toSaving: "" }).catch(function () {});
    });
  }, Promise.resolve());
}

/* ---------- 模板 ---------- */
function templates() {
  return TEMPLATES.map(function (t) { return { key: t.key, name: t.name, icon: "ic-cat-" + t.icon, color: t.color, target: t.target }; });
}
/* 新目标骨架：必填只有名称与金额，其余全有默认值 */
function blank(now) {
  return {
    id: "", name: "", target: 0, deadline: "", account: "",
    icon: "ic-cat-piggy-bank", color: "accent",
    monthlyPlan: 0, planDay: 1, remind: true,
    dueTodoId: "", planTodoId: "", doneAt: null,
    createdAt: 0, records: []
  };
}

module.exports = {
  MAX_TARGETS: MAX_TARGETS, COLORS: COLORS, KEY: KEY,
  list: list, get: get, save: save, saveAll: saveAll, remove: remove,
  indexEvents: indexEvents, savedOf: savedOf, monthIn: monthIn,
  daysLeft: daysLeft, monthlyNeed: monthlyNeed, isDone: isDone,
  summarize: summarize, available: available, accountBalances: accountBalances,
  spendOptions: spendOptions, depositOptions: depositOptions,
  checkDeposit: checkDeposit, checkSpend: checkSpend, accountFree: accountFree,
  applyExpense: applyExpense, applyIncome: applyIncome,
  deposit: deposit, withdraw: withdraw,
  rebindEvent: rebindEvent, detachEvents: detachEvents,
  templates: templates, blank: blank, round2: round2
};

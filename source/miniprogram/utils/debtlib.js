/* utils/debtlib.js —— 欠款清单读写与「还款待办 ⇄ 欠款」对账（1.1.2）
 背景（用户 2026-10-28 真机反馈）：
   建一笔欠款 → 开提醒 → 待办里出现「还款：花呗」；点完成待办后，
   「我的 → 欠款」里那笔还在，总额也没变。用户的感觉是「待办完成了，账没消」。
 为什么不在 tasks 页直接读 pm_setting_debts 改：
   ① 欠款清单的归一化口径（数组/脏元素）散在页面里迟早跑偏；
   ② 老版本建的待办没有 debtId，要按文案兜底认领，这套规则得和 profile 页共用。
 认领规则（顺序固定）：
   ① debtId 精确命中（新数据走这条）
   ② 文案去掉「还款：」前缀后与欠款名相等（老待办走这条）
   ③ 都不中 → 不动数据，只提示，让用户自己去欠款清单删
 */
var Store = require("./store");
var KEY = "debts";

function list() {
  var a = Store.getSetting(KEY, []);
  return Array.isArray(a) ? a : [];
}
function saveAll(a) {
  return Store.setSetting(KEY, Array.isArray(a) ? a : []);
}
function total(a) {
  var s = 0;
  (a || list()).forEach(function (d) { s += parseFloat(d && d.amount) || 0; });
  return Math.round(s * 100) / 100;
}
/* 待办文案 → 欠款名（「还款：花呗」→「花呗」） */
function nameOfTodo(ev) {
  return String((ev && ev.text) || "").replace(/^\s*还款\s*[:：]?\s*/, "").trim();
}
/* 这条待办是不是欠款还款待办 */
function isDebtTodo(ev) {
  if (!ev) return false;
  if (ev.debtId) return true;
  if ((ev.tags || []).indexOf("欠款") >= 0) return true;
  /* 老数据里 tags 可能没有，但文案是固定前缀 */
  return /^\s*还款\s*[:：]/.test(String(ev.text || ""));
}
/* 找这条待办对应的欠款下标；找不到返回 -1 */
function indexOfTodo(ev, arr) {
  var a = arr || list();
  if (!ev) return -1;
  if (ev.debtId) {
    for (var i = 0; i < a.length; i++) if (a[i] && a[i].id === ev.debtId) return i;
  }
  var nm = nameOfTodo(ev);
  if (!nm) return -1;
  for (var j = 0; j < a.length; j++) if (a[j] && String(a[j].name || "").trim() === nm) return j;
  return -1;
}
/* 还清：从清单移除那笔。返回 Promise<{removed, name, left}>
 不动待办本身——调用方刚把它打勾了，这里再删会连「已完成」的记录一起没掉。 */
function settleByTodo(ev) {
  var a = list();
  var i = indexOfTodo(ev, a);
  if (i < 0) return Promise.resolve({ removed: false, name: nameOfTodo(ev), left: a.length });
  var gone = a[i] || {};
  var next = a.filter(function (_, k) { return k !== i; });
  return saveAll(next).then(function () {
    return { removed: true, name: String(gone.name || nameOfTodo(ev)), amount: parseFloat(gone.amount) || 0, left: next.length };
  });
}

/* ---------- 删除侧：按血缘反查，而不是信宿主里的单个 todoId ----------
 用户 2026-10-28：「我把欠款删了，但是待办那里还有」。
 原实现只做 Store.deleteEvent(d.todoId)，而 todoId 会在这些情况下失效：
   ① 旧版本建的欠款从来没写过 todoId；
   ② 用户在待办页把那条待办长按删了，指针悬空，deleteEvent 返回 false 却没人看；
   ③ 同一笔欠款存在两条待办（一条带 debtId 的新记录 + 一条只有文案的老记录）。
 因此删除必须反查：debtId → todoId → 文案兜底（仅同名欠款唯一时才用文案，
 否则两笔都叫「花呗」时会误删另一笔的提醒）。
 */
function todosOf(debt, events) {
  var d = debt || {};
  var id = String(d.id || "");
  var nm = String(d.name || "").trim();
  var sameName = 0;
  list().forEach(function (x) {
    if (nm && String((x && x.name) || "").trim() === nm) sameName++;
  });
  var out = [];
  (events || []).forEach(function (e) {
    if (!e || e.type !== "todo" || e.deleted) return;
    var hit = false;
    if (id && e.debtId === id) hit = true;
    else if (d.todoId && e.id === d.todoId) hit = true;
    else if (nm && sameName <= 1 && /^\s*还款\s*[:：]/.test(String(e.text || "")) && nameOfTodo(e) === nm) hit = true;
    if (hit) out.push(e);
  });
  return out;
}
/* 删掉某笔欠款派生出来的全部待办；返回 {n: 实际删掉的条数} */
function removeByDebt(debt) {
  return Store.listEvents({ type: "todo" }).then(function (evs) {
    var hits = todosOf(debt, evs);
    if (!hits.length) return { n: 0, ids: [] };
    return Promise.all(hits.map(function (e) { return Store.deleteEvent(e.id); })).then(function (rs) {
      var ok = hits.filter(function (_, k) { return rs[k]; });
      return { n: ok.length, ids: ok.map(function (e) { return e.id; }) };
    });
  });
}
/* 预览：这笔欠款名下有几条待办（删除弹窗里报数用，不改数据） */
function countTodosOf(debt) {
  return Store.listEvents({ type: "todo" }).then(function (evs) {
    return todosOf(debt, evs).length;
  });
}

module.exports = {
  KEY: KEY,
  list: list, saveAll: saveAll, total: total,
  nameOfTodo: nameOfTodo, isDebtTodo: isDebtTodo, indexOfTodo: indexOfTodo,
  settleByTodo: settleByTodo,
  todosOf: todosOf, removeByDebt: removeByDebt, countTodosOf: countTodosOf
};

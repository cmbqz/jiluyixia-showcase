/* 数据体检（1.1.2-P2）：扫出「派生待办」与宿主对不上的残留。
 为什么需要它：10-28 的 P0 修的是「以后不再产生残留」，靠的是宿主删除时反查血缘。
 但手机上已经产生的那批没人触发清理——宿主已经没了，没有事件会去碰它们。
 用户只会看到「我删了欠款，待办里还挂着一条」，无法自救（他甚至不知道那条是派生出来的）。
 四类问题，全部按「能自证」的标准收：
   1. 孤儿派生：待办挂着 debtId/savingId/courseId/scheduleId/habitName，但宿主已不存在
   2. 重复派生：同宿主、同文案、同重复规则的多条未完成待办（并发同步的后遗症）
   3. 悬空指针：宿主体里存的 todoId 指向已删除的待办（下次开提醒会重建，属于脏数据）
   4. 老文案残留：文案是「还款：X」但没有 debtId，且欠款清单里已经没有 X
 纯函数，不碰存储——扫描结果由调用方决定怎么清，这样才能在 node 里验证规则。
 */

function setOf(arr, key) {
  var m = {};
  (arr || []).forEach(function (x) {
    var k = key ? x[key] : x;
    if (k) m[k] = 1;
  });
  return m;
}

/* 重复规则的指纹：单双周与结束周不一样，就算两回事，不能被判成重复 */
function repeatSig(ev) {
  var r = ev.repeat;
  if (!r || !r.type) return "once";
  var days = (r.days || []).join(",");
  return [r.type, days, r.parity || "", ev.from || "", ev.to || ""].join("|");
}

function isOpen(ev) {
  if (ev.repeat && ev.repeat.type) return !(ev.repeat.lastDone === todayKey());   /* 循环待办今天没打过就算未完成 */
  return !ev.done;
}

function todayKey() {
  var d = new Date();
  var m = d.getMonth() + 1;
  var day = d.getDate();
  return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
}

/* 主入口。input: { events, debts, savings, schedules }
 返回 { groups: [...], total, cleanable }
 每个 group: { key, title, desc, items: [{ id, text, why }], fix: "delete"|"clearPointer" } */
function scan(input) {
  var events = (input && input.events) || [];
  var debts = (input && input.debts) || [];
  var savings = (input && input.savings) || [];
  var schedules = (input && input.schedules) || [];

  var debtIds = setOf(debts, "id");
  var savingIds = setOf(savings, "id");
  var schIds = setOf(schedules, "id");
  var courseIds = {};
  schedules.forEach(function (s) {
    (s.items || []).forEach(function (it) { if (it.id) courseIds[it.id] = 1; });
  });
  var habitNames = {};
  events.forEach(function (e) {
    if (e.type === "habit" && e.habitName) habitNames[e.habitName] = 1;
  });

  var todos = events.filter(function (e) { return e.type === "todo"; });
  var todoIds = setOf(todos, "id");

  /* ---- 1. 孤儿派生 ---- */
  var orphans = [];
  todos.forEach(function (t) {
    var why = [];
    if (t.debtId && !debtIds[t.debtId]) why.push("欠款已经清掉");
    if (t.savingId && !savingIds[t.savingId]) why.push("攒钱目标已经删除");
    /* 整表删了报「课表已删」，单课删了报「这门课已删」——两种要说清，
       否则用户看着「课表还在啊」以为体检扫错了 */
    if (t.scheduleId && !schIds[t.scheduleId]) why.push("整张课表已删除");
    else if (t.courseId && !courseIds[t.courseId]) why.push("这门课已从课表删除");
    if (t.habitName && !habitNames[t.habitName]) why.push("这个习惯已经删除");
    if (!why.length) return;
    orphans.push({ id: t.id, text: t.text || t.raw || "（无标题）", why: why.join(" · ") });
  });

  /* ---- 2. 重复派生 ---- */
  var buckets = {};
  todos.forEach(function (t) {
    var src = t.debtId ? "debt:" + t.debtId
      : t.savingId ? "saving:" + t.savingId
      : t.courseId ? "course:" + t.courseId
      : t.habitName ? "habit:" + t.habitName : "";
    if (!src) return;
    if (!isOpen(t)) return;
    var k = src + "|" + (t.text || "") + "|" + repeatSig(t);
    (buckets[k] = buckets[k] || []).push(t);
  });
  var dups = [];
  Object.keys(buckets).forEach(function (k) {
    var arr = buckets[k];
    if (arr.length < 2) return;
    /* 留最新的一条（ts 最大），其余是多出来的 */
    arr.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    for (var i = 1; i < arr.length; i++) {
      dups.push({
        id: arr[i].id,
        text: arr[i].text || arr[i].raw || "（无标题）",
        why: "同一件事有 " + arr.length + " 条，保留最新那条"
      });
    }
  });

  /* ---- 3. 悬空指针 ---- */
  var dangling = [];
  debts.forEach(function (d) {
    if (d.todoId && !todoIds[d.todoId]) {
      dangling.push({ id: d.id + "|todoId", text: "欠款「" + (d.name || "未命名") + "」", why: "记着的还款待办已经不存在" });
    }
  });
  savings.forEach(function (s) {
    var FIELDS = ["planTodoId", "dueTodoId"];   /* 提到循环外：`{` 紧跟 `["` 会被 W13c 的计算属性键护栏误判 */
    FIELDS.forEach(function (f) {
      if (s[f] && !todoIds[s[f]]) {
        dangling.push({ id: s.id + "|" + f, text: "攒钱「" + (s.name || "未命名") + "」", why: "记着的进度待办已经不存在" });
      }
    });
  });

  /* ---- 4. 老文案残留 ---- */
  var debtNames = setOf(debts, "name");
  var legacy = [];
  todos.forEach(function (t) {
    if (t.debtId) return;                       /* 有血缘的归第 1 类判，不在这儿重复算 */
    var text = String(t.text || t.raw || "");
    if (text.indexOf("还款：") !== 0) return;
    var name = text.slice(3).trim();
    if (!name || debtNames[name]) return;
    legacy.push({ id: t.id, text: text, why: "欠款清单里已经没有「" + name + "」" });
  });

  var groups = [];
  if (orphans.length) {
    groups.push({
      key: "orphan", fix: "delete",
      title: "孤儿待办",
      desc: "来源（欠款/攒钱/课表/习惯）已经删了，待办还留着",
      items: orphans
    });
  }
  if (dups.length) {
    groups.push({
      key: "dup", fix: "delete",
      title: "重复待办",
      desc: "同一件事生成了多条，删掉多出来的那条",
      items: dups
    });
  }
  if (legacy.length) {
    groups.push({
      key: "legacy", fix: "delete",
      title: "旧版还款提醒",
      desc: "早期版本的还款提醒没有关联字段，对应的欠款已经没了",
      items: legacy
    });
  }
  if (dangling.length) {
    groups.push({
      key: "dangling", fix: "clearPointer",
      title: "失效的关联记录",
      desc: "欠款/攒钱里记着的待办编号已经失效，清掉编号即可（不影响账目）",
      items: dangling
    });
  }

  var total = 0;
  groups.forEach(function (g) { total += g.items.length; });
  return { groups: groups, total: total, cleanable: groups.length > 0 };
}

module.exports = { scan: scan, repeatSig: repeatSig };

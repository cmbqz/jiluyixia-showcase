/* morninglib.js —— 晨报数据组装纯函数库（无 wx 依赖，可 node 单测）
 输入全量事件 + 档案 → 今日要事（含循环任务）/ 昨日账务 / 本月概览 / 小合晨报语
 复用 utils/repeat.js 的到期判定（与日历页同一套引擎，口径一致）
 */
var Repeat = require("./repeat.js");
var Gaming = require("./gaming.js");
var Stats = require("./statslib.js");   /* 1.1.2-P2：月度收支口径唯一来源 */
var DUE = require("./duedate.js");      /* 1.2.0：到期判定唯一来源（与待办页「今日」同口径） */
var CONFIG = require("../config/config.js");

var REALMS = (CONFIG.gamification && CONFIG.gamification.realms) || ["炼气期"];
var REALM_STEP = (CONFIG.gamification && CONFIG.gamification.realmStep) || 9;

function pad2(n) { return n < 10 ? "0" + n : "" + n; }
function round2(n) { return Math.round(n * 100) / 100; }

function dateKeyOf(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }

/* 时辰问候（修仙腔，克制） */
function greetingOf(hour) {
  if (hour < 5) return "夜深了，宿主尚未安歇？";
  if (hour < 9) return "晨光初露，正宜修炼";
  if (hour < 12) return "日上午修炼时";
  if (hour < 14) return "午时小憩，养精蓄锐";
  if (hour < 18) return "日头渐斜，再接再厉";
  if (hour < 22) return "夜幕将至，宜复盘一日";
  return "夜阑人静，宜静心";
}

var WEEK_CN = ["日", "一", "二", "三", "四", "五", "六"];

/* 待办的时间展示：start 优先，其次 due，再次 dueTs */
function timeTextOf(ev) {
  if (ev.start) return ev.start + (ev.end ? "-" + ev.end : "");
  if (ev.due) return ev.due;
  if (ev.dueTs) {
    var d = new Date(ev.dueTs);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  return "";
}

/* 主入口 */
function build(events, opts) {
  opts = opts || {};
  var now = opts.now || new Date();
  var profile = opts.profile || { exp: 0 };
  var level = Gaming.levelOf(profile.exp || 0);
  var realm = REALMS[Math.min(REALMS.length - 1, Math.floor((level - 1) / REALM_STEP))] || REALMS[0];
  var host = (opts.host || "宿主").slice(0, 6);
  var today = dateKeyOf(now);
  var yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  var yKey = dateKeyOf(yesterday);

  /* ---- 今日要事：日期命中今日 + 循环任务今日到期且在区间内 ---- */
  /* 2026-10-26 用户 G：习惯在首页打过卡了，晨间页「今日要事」里那条派生待办
     还挂着"未完成"，非要点一下才消失。
     原因：习惯派生的长期待办（habitName）只是投影，done 永远是 false——
     真正的完成状态在当天的打卡记录里。这里先把今天的打卡集合捞出来。 */
  var habitDoneToday = {};
  (events || []).forEach(function (ev) {
    if (ev.type === "habit" && ev.date === today) {
      var hn = ev.category || ev.text || "";
      if (hn) habitDoneToday[hn] = 1;
    }
  });

  var todos = [];
  var todoAll = 0, todoDone = 0;
  (events || []).forEach(function (ev) {
    if (ev.type !== "todo") return;
    /* 2026-10-29 用户真机反馈：周四导入课表，「今日要事」把周二/周三的课也装了进来。
     根因：课表派生的循环待办不写 date/计划日（Store 落库时 date=创建日），
     旧判定第一条件 `ev.date === today` 先命中「创建日 = 今天」——
     导入当天，整张课表不管星期几全都算「今日要事」，次日又集体消失。
     改用 DUE.isDueOn（1.2.0 时间模型唯一判定源）：
     循环看周期规则命中、长期看窗口、单次看计划日——与待办页「今日」完全同口径。 */
    if (!DUE.isDueOn(ev, now)) return;
    var isLoop = !!(ev.repeat && ev.repeat.type);
    /* 循环任务「已完成」看引擎打卡记录；单次看自身 done 标记 */
    var done = isLoop ? Repeat.isDoneToday(ev, now) : !!ev.done;
    /* 习惯派生的待办：以当天有没有打卡记录为准 */
    if (ev.habitName && habitDoneToday[ev.habitName]) done = true;
    todoAll++;
    if (done) { todoDone++; return; }
    todos.push({
      id: ev.id,
      text: ev.text || "（无题）",
      time: timeTextOf(ev),
      repeatText: Repeat.describe(ev),
      isLoop: isLoop
    });
  });
  /* 未完成按时间排（无时间的排后） */
  todos.sort(function (a, b) { return (a.time || "99:99") < (b.time || "99:99") ? -1 : 1; });
  var todoTop = todos.slice(0, 5);

  /* ---- 昨日账务（晨报 B 三栏版：附支出分类 Top 与入账分类，供「昨日·账」小字） ---- */
  var yExp = 0, yInc = 0, yCount = 0, yCats = {}, yIncCats = {};
  (events || []).forEach(function (ev) {
    if (ev.date !== yKey) return;
    if (ev.type === "expense" && typeof ev.amount === "number") {
      yExp = round2(yExp + ev.amount); yCount++;
      var yc = ev.category || "其他";
      yCats[yc] = round2((yCats[yc] || 0) + ev.amount);
    }
    if (ev.type === "income" && typeof ev.amount === "number") {
      yInc = round2(yInc + ev.amount); yCount++;
      var yi = ev.category || "其他";
      yIncCats[yi] = round2((yIncCats[yi] || 0) + ev.amount);
    }
  });
  var yTopCats = Object.keys(yCats).map(function (n) { return { name: n, amount: yCats[n] }; })
    .sort(function (a, b) { return b.amount - a.amount; }).slice(0, 2);
  var yTopInc = Object.keys(yIncCats).sort(function (a, b) { return yIncCats[b] - yIncCats[a]; })[0] || "";

  /* ---- 前日账务（报告对比用）：与昨日同一口径 ---- */
  var dBefore = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2);
  var dKey = dateKeyOf(dBefore);
  var dExp = 0, dCount = 0;
  (events || []).forEach(function (ev) {
    if (ev.date !== dKey) return;
    if (ev.type === "expense" && typeof ev.amount === "number") { dExp = round2(dExp + ev.amount); dCount++; }
  });

  /* ---- 昨日要事完成度（报告对比用）：昨日到期（含循环昨日到期）与办结数；晨报 B 附未办清单 ----
   2026-10-29：与今日同一刀——DUE.isDueOn 判「昨天该不该有它」，不再看创建日 */
  var ytAll = 0, ytDone = 0, ytUndone = [];
  var yEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 1;
  (events || []).forEach(function (ev) {
    if (ev.type !== "todo") return;
    /* 今天才建的任务不进昨日统计：周四导入的周三课，DUE 判定会说「昨天该上」，
       但它昨天在系统里根本不存在，算成「昨日未办」是冤枉 */
    var createdTs = Number(ev.ts);
    if (isFinite(createdTs) && createdTs > yEnd) return;
    if (!DUE.isDueOn(ev, yesterday)) return;
    var loop = !!(ev.repeat && ev.repeat.type);
    ytAll++;
    if (loop ? Repeat.isDoneToday(ev, yesterday) : !!ev.done) { ytDone++; return; }
    ytUndone.push(ev.text || "（无题）");
  });
  ytUndone = ytUndone.slice(0, 2);

  /* ---- 本月概览 ----
   2026-10-28 P2：口径借 statslib.sumMonth，不在这里自己 slice(0,7)。
   原来自己写的版本只认 typeof amount === "number"，字符串金额的老账会被静默漏掉，
   于是同一笔钱统计页算、晨记不算——这种分叉靠肉眼永远发现不了。 */
  var monthSum = Stats.sumMonth(events, today);
  var mExp = monthSum.expense;
  var budget = typeof opts.monthlyBudget === "number" ? opts.monthlyBudget : (CONFIG.defaultMonthlyBudget || 0);
  var monthView = {
    expense: mExp,
    budget: budget,
    left: budget > 0 ? round2(Math.max(0, budget - mExp)) : null,
    pct: budget > 0 ? Math.min(100, Math.round(mExp * 100 / budget)) : 0
  };

  /* ---- 小合晨报语（本地模板，真实数据，不编数字） ---- */
  var lines = [];
  if (todoAll > 0) {
    lines.push("今日有 " + todoAll + " 件要事" + (todoDone >= todoAll ? "，俱已办结，甚好" : "，已毕 " + todoDone + " 件，余 " + todos.length + " 件待修"));
  } else {
    lines.push("今日无事缠身，宜自定一二目标");
  }
  if (yCount > 0) {
    lines.push("昨日支出 " + (yExp % 1 === 0 ? yExp : yExp.toFixed(2)) + " 灵石" + (yInc > 0 ? "，入账 " + (yInc % 1 === 0 ? yInc : yInc.toFixed(2)) : ""));
  } else {
    lines.push("昨日未记账目，灵石去向成谜");
  }
  if (budget > 0 && monthView.left !== null) {
    lines.push(monthView.pct >= 100 ? "本月灵石已透支，宜节流" : "本月尚余 " + monthView.left + " 灵石可用");
  }

  return {
    greeting: greetingOf(now.getHours()),
    host: host,
    dateText: (now.getMonth() + 1) + "月" + now.getDate() + "日 · 周" + WEEK_CN[now.getDay()],
    level: level,
    realm: realm,
    todos: todoTop,
    todoMore: todos.length - todoTop.length,
    todoDone: todoDone,
    todoAll: todoAll,
    yesterday: { expense: yExp, income: yInc, count: yCount, topCats: yTopCats, incomeTop: yTopInc },
    /* 报告化扩展：前日对比 + 昨日要事完成度（含未办清单，晨报 B 三栏用） */
    yesterdayPrev: { expense: dExp, count: dCount },
    yesterdayTodo: { done: ytDone, all: ytAll, undone: ytUndone },
    month: monthView,
    lines: lines
  };
}

module.exports = { build: build, greetingOf: greetingOf, dateKeyOf: dateKeyOf };

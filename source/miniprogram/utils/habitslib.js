/* 习惯计算共用库（2026-10-25 版本A · 用户选「首页卡片」方案）
*为什么抽出来：首页卡片和习惯页都要算「今天打了没 / 连击几天 / 30 天热力」。
*两处各写一份必然漂移——本项目为双实现漂移付出过代价（v1 的分段逻辑改一处漏一处）。
*所以口径只在这里定义一次，两个页面都调它。
*口径（沿用 habits 页原有定义，不改动）：
*· 分组键 = 事件的 category；泛打卡（没写习惯名）归到「打卡」
*· 连击 = 从今天起逐日回溯，某天没记录即停（断签归零，不做惩罚文案）
*· 热力 = 近 30 天，旧 → 新
 */
var Store = require("./store.js");
var Gaming = require("./gaming.js");
var CONFIG = require("../config/config.js");

function dayKey(d) {
  /* 2026-10-26 修：这里原来写的是 d.getMonth()，漏了 +1——十月的键记成 "2026-9-26"，
     跟九月撞车。后果是「再点一次取消打卡」永远删不掉：dayKey 出来的串喂回
     new Date(y, m-1, d) 会被当成上一个月，两边对不上，静默返回 0 条。
     注意本函数的产物是**内部键**，不做补零，别和事件的 date（2026-09-26）混用。 */
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

/* ============ 打卡频率（2026-10-25 用户第三条） ============
*背景：原来习惯只有名字，连击硬按「每天」算，想改成每周三次只能改代码。
*现在每个习惯带一条规则，存在 pm_setting_habitRules 里：
*{ "跑步": { type: "daily" } }                    每天
*{ "读书": { type: "weekly", days: [1,3,5] } }    每周一三五（1=周一 … 7=周日）
*{ "拉伸": { type: "every", n: 2 } }              每 n 天一次
*没有记录的旧习惯一律按 daily——已有数据表现完全不变。
*「每 n 天」的锚点取该习惯**第一次记录**的日期（没有记录就取今天）。
*不取自然日序数除以 n，是因为那样换台设备或改时区后「哪天该做」会漂。
 */
var RULE_KEY = "habitRules";

/* 频率预设：习惯页与待办页「习惯」段共用（2026-10-25，两处各存一份必然漂移）。
*只给常用组合，自由勾选星期等真有人需要「周二周五周日」再补。 */
var PRESETS = [
  { label: "每天", rule: { type: "daily" } },
  { label: "每周一三五", rule: { type: "weekly", days: [1, 3, 5] } },
  { label: "每周二四六", rule: { type: "weekly", days: [2, 4, 6] } },
  { label: "隔天一次（每 2 天）", rule: { type: "every", n: 2 } },
  { label: "隔两天一次（每 3 天）", rule: { type: "every", n: 3 } }
];

/* 弹一次频率选择（两页共用同一份交互，避免一处改了另一处忘） */
function pickRule(name, done) {
  var cur = freqLabel(ruleOf(getRules(), name));
  var labels = PRESETS.map(function (p) {
    return p.label === cur ? p.label + "（当前）" : p.label;
  });
  wx.showActionSheet({
    itemList: labels,
    success: function (res) {
      var pick = PRESETS[res.tapIndex];
      if (!pick) return;
      setRule(name, pick.rule).then(function () {
        wx.showToast({ title: name + "：" + pick.label, icon: "none" });
        if (done) done();
      });
    },
    fail: function () { /* 用户取消不提示 */ }
  });
}

function getRules() {
  try { return Store.getSetting(RULE_KEY, {}) || {}; } catch (e) { return {}; }
}

/* 一个习惯的全部设置（频率 + 起始日 + 目标天数 + 备注），存在同一个键下。
*2026-10-25 用户要「像待办一样能详细设置」，故从"只有频率"扩成完整元信息。 */
function metaOf(rules, name) {
  return (rules || {})[name] || {};
}

function ruleOf(rules, name) {
  var m = (rules || {})[name];
  if (!m) return { type: "daily" };
  return { type: m.type || "daily", days: m.days, n: m.n, start: m.start || "" };
}

/* 保存：频率与元信息合并，不互相覆盖。
*只有「每天 且 没有任何元信息」才删除条目——否则会把起始日/目标天数一起抹掉。 */
function saveHabit(name, patch, force) {
  var all = getRules();
  var cur = all[name] || {};
  /* at = 执行时刻 "HH:MM"（S08）。加进白名单，否则解析出来也会被这里悄悄丢掉。 */
  ["type", "days", "n", "start", "goal", "note", "at"].forEach(function (k) {
    if (patch && patch[k] !== undefined) cur[k] = patch[k];
  });
  var pure = (!cur.type || cur.type === "daily") && !cur.start && !cur.goal && !cur.note && !cur.at;
  /* force=true：即使"每天、无任何设置"也要留下条目——
*用户 B6 要求"添加习惯不再自动打卡"，那习惯就必须能靠设置本身存在，
*否则新建一个默认习惯会因为没有记录、又被当成"纯默认值"而直接消失。 */
  if (pure && !force) delete all[name];
  else all[name] = cur;
  Store.setSetting(RULE_KEY, all);
  /* 习惯改动 → 同步派生的长期待办（目标天数、起始日变了，区间也要跟着变） */
  return syncHabitTodo(name, cur).then(function () { return all; });
}

/* ============ 习惯 → 长期待办 投影（2026-10-25 用户） ============
*用户口径：习惯就是一个长期待办。建一个 30 天的「喝水」习惯，待办那边
*就出现一条「喝水」长期待办（起始日 ~ 起始日+29），每天出现在今日待办里，
*打完卡当天那条就算完成。
*关键设计：**待办不存完成状态**。它只是习惯记录的投影——
*某天是否完成，一律看那天有没有打卡记录（页面用 days 推导）。
*如果两边各存一个 done，迟早出现"待办显示已完成、热力图却是空的"。
 */
function pad2(n) { return n < 10 ? "0" + n : "" + n; }
function ymd(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function parseYmd(s) {
  var p = String(s).split("-");
  return new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1);
}
function addDays(d, n) {
  var x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

/* 把习惯的元信息同步成一条长期待办。
*没设目标天数 → 生成**无期限**长期待办（to 为空，一直出现）。
*不设成"不生成"：用户口径是"习惯就是长期待办"，没有期限不等于没有待办。 */
function syncHabitTodo(name, meta) {
  var goal = parseInt(meta && meta.goal, 10) || 0;
  return Store.listEvents({ type: "todo" }).then(function (list) {
    var found = (list || []).filter(function (e) { return e.habitName === name; })[0];
    var start = (meta && meta.start) || ymd(new Date());
    /* 1.2.0 审计 B11（2026-10-29）：派生待办原来只投影 from/to 窗口、不投影周期，
       于是「每周二、四跑步」的待办在**每一天**都满足 inRange → 天天挤进今日要事。
       把习惯的周期规则一起投过去，到期判定交回 DUE.isDueOn 单一出口。 */
    var rule = null;
    if (meta && meta.type === "weekly" && meta.days && meta.days.length) {
      rule = { type: "weekly", days: meta.days.slice() };
    } else if (meta && meta.type === "interval" && meta.n) {
      rule = { type: "interval", hours: meta.n };
    } else if (meta && meta.type === "monthly" && meta.n) {
      rule = { type: "monthly", day: meta.n };
    }
    var payload = {
      type: "todo", raw: "习惯：" + name, text: name,
      from: start,
      to: goal ? ymd(addDays(parseYmd(start), goal - 1)) : "",
      habitName: name,
      repeat: rule,
      tags: ["习惯"]
    };
    /* 1.2.0 真机 V1.1 B-08（2026-10-30）：用户原话「我点开编辑详细信息，里面默认就是 8 点，
*他没有把 10 点录进去」。规则里 at=22:00 一直在，但派生待办从来不带 start——
*待办列表上看不到时间，编辑弹层只能退回默认值。这里把时刻一并投影过去，
*列表、编辑弹层、提醒三处读的都是同一条待办上的同一字段，不再各猜一套。 */
    if (meta && meta.at) payload.start = meta.at;
    if (found) return Store.updateEvent(found.id, payload);
    return Store.addEvent(payload);
  }).catch(function () { return null; });   /* 投影失败不该让习惯保存失败 */
}

/* 兼容旧调用点：只改频率 */
function setRule(name, rule) {
  return saveHabit(name, rule || { type: "daily" });
}

/* 设置里登记过的习惯名（可能还没有任何打卡记录） */
function namesInRules(rules) {
  return Object.keys(rules || {});
}

function freqLabel(rule) {
  rule = rule || { type: "daily" };
  if (rule.type === "weekly") {
    var cn = ["", "一", "二", "三", "四", "五", "六", "日"];
    var ds = (rule.days || []).slice().sort();
    return ds.length === 7 ? "每天" : "周" + ds.map(function (d) { return cn[d] || ""; }).join("");
  }
  if (rule.type === "every") return rule.n === 2 ? "隔天" : "每" + rule.n + "天";
  return "每天";
}

/* JS 的 getDay：0=周日。本库内部统一用 1=周一 … 7=周日 */
function isoDay(d) {
  var w = d.getDay();
  return w === 0 ? 7 : w;
}

function isDue(rule, date, firstTs) {
  rule = rule || { type: "daily" };
  /* 起始日之前不算「该做」（用户 10-25 要的详细设置项之一）。
     start 是 "YYYY-MM-DD" 字符串，手工拆，避免 new Date("2026-10-01") 按 UTC 解析而差一天。 */
  if (rule.start) {
    var p = String(rule.start).split("-");
    if (p.length === 3) {
      var sd = new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1);
      var dd = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      if (dd < sd) return false;
    }
  }
  if (rule.type === "weekly") {
    var days = rule.days || [];
    return days.indexOf(isoDay(date)) >= 0;
  }
  if (rule.type === "every") {
    var n = Math.max(2, parseInt(rule.n, 10) || 2);
    var a = new Date(firstTs || date.getTime());
    var d0 = new Date(a.getFullYear(), a.getMonth(), a.getDate());
    var d1 = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    var diff = Math.round((d1 - d0) / 86400000);
    return diff >= 0 && diff % n === 0;
  }
  return true;
}

/* 纯计算：事件数组 → 习惯列表与今日统计。不读写存储，便于测试。
*rules 可外部传入（测试用）；不传则读本机设置。 */
function build(events, now, rules) {
  var today = now || new Date();
  var todayK = dayKey(today);
  var ruleMap = rules || getRules();
  var groups = {};

  (events || []).forEach(function (e) {
    var name = e.category || "打卡";
    var g = groups[name] || (groups[name] = { days: {}, total: 0, monthCount: 0, todayDone: false, firstTs: 0 });
    g.total++;
    if (!g.firstTs || e.ts < g.firstTs) g.firstTs = e.ts;
    var d = new Date(e.ts);
    var k = dayKey(d);
    g.days[k] = true;
    /* 2026-10-25：留一份「那天写了什么备注」，点热力格能看明细（查） */
    if (!g.notes) g.notes = {};
    if (e.note && !g.notes[k]) g.notes[k] = e.note;
    if (d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth()) g.monthCount++;
    if (k === todayK) g.todayDone = true;
  });

  /* 只在设置里登记过、还没有任何打卡记录的习惯也要出现（用户 10-25 要的详细设置
     允许「先建好、今天先不打」，所以习惯不能再只由记录定义） */
  namesInRules(ruleMap).forEach(function (n) {
    if (!groups[n]) groups[n] = { days: {}, total: 0, monthCount: 0, todayDone: false, firstTs: 0 };
  });

  var list = Object.keys(groups).map(function (name) {
    var g = groups[name];
    var rule = ruleOf(ruleMap, name);
    var meta = metaOf(ruleMap, name);
    var dueToday = isDue(rule, today, g.firstTs);

    /* 连击：从今天回溯，只数「该做」的日子。
*—— 不该做的日子不算断（每周一三五的习惯，周二不该算断签），直接跳过；
*—— 该做却没做，连击到此为止。
*以「第一次记录的日期」为下界，避免没有记录的空转。 */
    var streak = 0;
    var cur = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    var firstDay = g.firstTs ? new Date(g.firstTs) : null;
    var floor = firstDay ? new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate()) : null;
    var guard = 0;
    while (guard++ < 3700) {
      if (floor && cur < floor) break;
      if (isDue(rule, cur, g.firstTs)) {
        if (g.days[dayKey(cur)]) streak++;
        else break;
      }
      cur.setDate(cur.getDate() - 1);
    }

    var cells = [];
    for (var i = 29; i >= 0; i--) {
      var d30 = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      var k30 = dayKey(d30);
      cells.push({
        on: !!g.days[k30],
        date: ymd(d30),
        md: (d30.getMonth() + 1) + "/" + d30.getDate(),
        note: (g.notes && g.notes[k30]) || ""
      });
    }
    return {
      name: name, total: g.total, monthCount: g.monthCount,
      streak: streak, todayDone: g.todayDone, cells: cells,
      rule: rule, dueToday: dueToday, freqLabel: freqLabel(rule),
      /* 详细设置的回显（用户 10-25）：起始日 / 目标天数 / 备注 / 已完成天数 */
      start: meta.start || "", goal: meta.goal || 0, note: meta.note || "",
      doneDays: Object.keys(g.days).length,
      /* 内部数据（给 monthStats 用，页面不直接渲染） */
      firstTs: g.firstTs, days: g.days
    };
  }).sort(function (a, b) { return b.streak - a.streak || b.total - a.total; });

  return {
    list: list,
    hasAny: list.length > 0,
    /* 今日完成数 / 今日该做数：分母只算今天该做的，不是全部习惯 */
    todayCount: list.filter(function (h) { return h.dueToday && h.todayDone; }).length,
    dueCount: list.filter(function (h) { return h.dueToday; }).length
  };
}

/* 首页卡片用：只放今天该做的（不该做的不占位置），未完成的排前面。
*不截断条数——芯片条横向滚动，卡片高度恒定。 */
function forCard(result) {
  var r = result || { list: [], hasAny: false, todayCount: 0, dueCount: 0 };
  var due = r.list.filter(function (h) { return h.dueToday; }).sort(function (a, b) {
    if (a.todayDone !== b.todayDone) return a.todayDone ? 1 : -1;
    return b.streak - a.streak;
  });
  return {
    hasAny: r.hasAny,
    total: typeof r.dueCount === "number" ? r.dueCount : due.length,
    todayCount: r.todayCount,
    hasDue: due.length > 0,
    items: due
  };
}

/* 打卡：写一条 habit 事件（与解析器同构），加修为 + 轻振动。
*成功/失败都收口在这里，两个页面共用同一句提示，避免口径不一。 */
function checkin(name) {
  /* 1.2.5（第七轮）：名字为空时以前会落一条名叫「打卡」的记录（dataset 读错就会踩到）。
   *没名字的打卡没有意义，直接忽略。 */
  if (!String(name == null ? "" : name).trim()) return Promise.resolve(false);
  return Store.addEvent({
    ts: Date.now(),
    type: "habit",
    text: name,
    raw: "打卡：" + name,
    category: name === "打卡" ? "" : name,
    tags: ["打卡"]
  }).then(function () {
    var r = Gaming.addExp(CONFIG.gamification.expPerHabit);
    try { wx.vibrateShort({ type: "light" }); } catch (e) { /* 不支持则静默 */ }
    wx.showToast({
      title: CONFIG.callout + name + "打卡，修为 +" + CONFIG.gamification.expPerHabit
        + (r.leveledUp ? "，升级至 Lv." + r.level : ""),
      icon: "none"
    });
    return true;
  }).catch(function () {
    wx.showToast({ title: "打卡失败，请重试", icon: "none" });
    return false;
  });
}

/* 本月习惯统计（2026-10-25 用户选「只加统计页」）。
*完成率按「应做天数」算，不按自然天数——每周三次的习惯若按 30 天算，
*完成率永远只有 40%，看着像长期失败，其实是满勤。 */
function monthStats(events, now, rules) {
  var today = now || new Date();
  var r = build(events, today, rules);
  var y = today.getFullYear(), m = today.getMonth();
  var lastDay = new Date(y, m + 1, 0).getDate();
  var checkins = 0, dueDays = 0, doneDays = 0, maxStreak = 0, bestName = "";

  r.list.forEach(function (h) {
    checkins += h.monthCount || 0;
    if (h.streak > maxStreak) { maxStreak = h.streak; bestName = h.name; }
    for (var d = 1; d <= lastDay; d++) {
      var dt = new Date(y, m, d);
      if (dt > today) break;                        /* 还没到的日子不进分母 */
      if (!isDue(h.rule, dt, h.firstTs)) continue;  /* 不该做的日子也不进分母 */
      dueDays++;
      if (h.days && h.days[dayKey(dt)]) doneDays++;
    }
  });

  return {
    hasAny: r.hasAny,
    checkins: checkins,
    maxStreak: maxStreak,
    bestName: bestName,
    dueDays: dueDays,
    doneDays: doneDays,
    rate: dueDays ? Math.round(doneDays * 100 / dueDays) : 0
  };
}

/* ---------- 1.2.0 习惯回顾：按统计周期给区间口径 ----------
*用户 10-28：「目前日、周、月、年这四个统计里面，习惯回顾的数据是一样的。
*日数据应该就统计日数据，周数据就统计周数据，月就月数据，年就年数据」。
*原来四个 tab 都调 monthStats，所以四个数永远一样。
*与 monthStats 的唯一区别是「遍历哪段日子」，判定逻辑（isDue / days 集合）
*完全复用——不是新写一套算法，是同一个算法换个窗口。
*未来日期不进分母：周三看本周，周四五还没到，不该算成没做。
*from/to 接受 Date、毫秒时间戳或 "YYYY-MM-DD"（统计页给的是时间戳）。 */
function rangeStats(events, from, to, now, rules) {
  var today = now || new Date();
  var r = build(events, today, rules);
  var s = toDay(from), e = toDay(to);
  var checkins = 0, dueDays = 0, doneDays = 0, maxStreak = 0, bestName = "";

  r.list.forEach(function (h) {
    /* 连击是「纪录」不是「区间统计」：它是历史最长，不该随切周期变小。
       区间内的连击对日视图只有 0 或 1，没有信息量。 */
    if (h.streak > maxStreak) { maxStreak = h.streak; bestName = h.name; }
    for (var d = s; d < e; d = addDays(d, 1)) {
      if (d > today) break;                        /* 还没到的日子不进分母 */
      if (!isDue(h.rule, d, h.firstTs)) continue;  /* 不该做的日子也不进分母 */
      dueDays++;
      if (h.days && h.days[dayKey(d)]) { doneDays++; checkins++; }
    }
  });

  return {
    hasAny: r.hasAny,
    checkins: checkins,
    maxStreak: maxStreak,
    bestName: bestName,
    dueDays: dueDays,
    doneDays: doneDays,
    rate: dueDays ? Math.round(doneDays * 100 / dueDays) : 0
  };
}

/* 区间端点归一：Date / 毫秒 / "YYYY-MM-DD" 三形态都收（统计页传的是 periodRange 的毫秒） */
function toDay(x) {
  if (x instanceof Date) return new Date(x.getFullYear(), x.getMonth(), x.getDate());
  if (typeof x === "number") {
    var d = new Date(x);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  return parseYmd(String(x));
}

/* 解析结果里带目标天数（「习惯 喝水 30天」）→ 落进习惯设置并生成派生的长期待办。
*首页/待办页共用一个入口，避免两处各写一遍。 */
function applyGoal(ev) {
  if (!ev || ev.type !== "habit" || !ev.goal) return Promise.resolve(false);
  var name = ev.category || ev.text;
  if (!name) return Promise.resolve(false);
  return saveHabit(name, { goal: parseInt(ev.goal, 10) || 0, start: ymd(new Date()) })
    .then(function () { return true; });
}

/* 聊天入口建习惯的统一口径（2026-10-25 用户「统一」）：
***建习惯 ≠ 打卡**。只登记设置（名称/目标/备注）并投影出长期待办，
*当天打没打卡由用户自己在卡片上点。
*此前首页路径建完就替用户打今天的卡，待办页路径却不打——两副面孔。
*force=true：纯默认设置（每天/无目标）也要留条目，否则新建即消失。 */
function registerFromEvent(ev) {
  if (!ev || ev.type !== "habit") return Promise.resolve(false);
  var name = ev.category || ev.text || "";
  if (!name) return Promise.resolve(false);
  var patch = {};
  if (ev.goal) { patch.goal = parseInt(ev.goal, 10) || 0; patch.start = ymd(new Date()); }
  if (ev.note) patch.note = ev.note;
  /* 1.2.0 二次回归 BUG-02（2026-10-29）：「每周三跑步」建出来的习惯是「每天」。
*解析器已经把周期放进了 ev.repeat，但这里只读 goal/note，周期被整段丢掉，
*于是连击、完成率、「今日该做」全按天算。把 repeat 映射成规则字段补上。
*只在事件真的带 repeat 时写——手动建习惯（没有 repeat）不该覆盖用户已设的频率。 */
  var rp = ev.repeat;
  if (rp && rp.type) {
    if (rp.type === "weekly" && rp.days && rp.days.length) {
      patch.type = "weekly";
      patch.days = rp.days.map(function (d) { return parseInt(d, 10); })
        .filter(function (d) { return d >= 1 && d <= 7; });
      if (!patch.days.length) { patch.type = "daily"; delete patch.days; }
    } else if (rp.type === "interval") {
      var step = Math.round((parseInt(rp.hours, 10) || 48) / 24);
      if (step >= 2) { patch.type = "every"; patch.n = step; }
      else { patch.type = "daily"; }
    } else {
      patch.type = "daily";
    }
  }
  /* S08：执行时刻结构化。事件上带了就优先用（解析器算好的），
     没带就从备注/原文里再取一次——「每天晚上22点泡脚」的 22 点本来就写在句子里，
     不该只留一句中文备注。 */
  /* 顺序：事件带的 → 原句 raw（最完整，「早上6点半」只有它认得出）→ 备注 → 名字 */
  var at = (rp && rp.at) || atOf(ev.raw) || atOf(ev.note) || atOf(ev.text);
  if (at) patch.at = at;
  return saveHabit(name, patch, true).then(function () {
    /* 把投影出的长期待办带回给页面：tasks 的 afterAdd 要拿 id 做高亮，
       「含待办 N」的计数也靠它的 type。找不到（投影失败被兜住）时给个无 id 的占位。 */
    return Store.listEvents({ type: "todo" }).then(function (list) {
      var found = (list || []).filter(function (e) { return e.habitName === name; })[0];
      return found || { type: "todo", text: name, habitName: name, id: null };
    });
  });
}

/* 从一句话里拆出习惯的 名称 / 频率 / 时间（2026-10-25 用户）
*背景：输入「每天早上6点跑步」，此前整句被当成习惯名，列表里就多出一个
*叫「每天早上6点跑步」的习惯。名称该只是「跑步」，其余是设置。
*名称优先取内置/已学的习惯词（最长的那个），取不到才剥词兜底——
*剥词永远不如词表准，"用牙线"这种剥完就变了。
 */
var ParserRef = null;
function habitWords() {
  var base = [];
  try {
    if (!ParserRef) ParserRef = require("./parser.js");
    base = (ParserRef.HABIT_WORDS || []).slice();
  } catch (e) { base = []; }
  try {
    var Nl = require("./nlulearn.js");
    base = base.concat(Nl.words() || []);
  } catch (e2) { /* 没有个人词库就只用内置 */ }
  return base;
}

var CN_NUM = { "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
var WEEK_MAP = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7 };

/* 从「晚上22点」「下午3点半」「18:30」里取 24 小时制 HH:MM（2026-10-29 深度穿透 S08）。
*原来这个时刻只被拼成一句中文塞进 note（"晚上22点"），规则里没有机器可读的时间，
*将来要做习惯提醒还得再解析一遍中文。这里一次解析、两处使用。 */
/* 1.2.0 终轮封版 F19b（2026-10-29）：中文数字钟点本来完全结构化不了——
*「每晚十点刷牙」的 at 是空的，规则里只剩一句中文。用户写中文数字远比写「22点」自然，
*这里补上 1~24 的中文读法（十 / 十一 / 二十三 / 两），「十点半」的半点照样认。
*同时把「每晚/每早/每夜/每晨」归一成时段前缀，否则「每晚十点」读出来是上午 10 点。 */
var CN_NUM_H = { "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
function cnNum(x) {
  var t = String(x === undefined || x === null ? "" : x).trim();
  if (!t) return -1;
  if (/^\d+$/.test(t)) return parseInt(t, 10);
  if (t === "十") return 10;
  var m = t.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? CN_NUM_H[m[1]] : 1) * 10 + (m[2] ? CN_NUM_H[m[2]] : 0);
  if (t.length === 1 && CN_NUM_H[t] !== undefined) return CN_NUM_H[t];
  return -1;
}
var AT_H = "(\\d{1,2}|[零〇一二两三四五六七八九十]{1,3})";
/* 「一刻/两刻/三刻」必须排在数字前面：否则「十点一刻」的「一」会被读成 1 分。
*中文里「一刻」是 15 分，不是 1 分。 */
var AT_MI = "((?:[一二两三四五]刻)|\\d{1,2}|[一二两三四五六七八九十]{1,3})";
var AT_RE = new RegExp("(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)?\\s*" + AT_H + "\\s*[点:：时]\\s*" + AT_MI + "?\\s*(半)?");
function miOf(m) {
  if (!m) return 0;
  if (m[4] === "半") return 30;
  if (m[3] === "一刻") return 15;
  if (m[3] === "两刻") return 30;
  if (m[3] === "三刻") return 45;
  var mi = cnNum(m[3]);
  return (mi >= 0 && mi <= 59) ? mi : 0;
}
function atOf(s) {
  var str = String(s || "")
    .replace(/每晚|每夜/g, "晚上")
    .replace(/每早|每晨/g, "早上");
  var m = str.match(AT_RE);
  if (!m) return "";
  var h = cnNum(m[2]);
  if (!(h >= 0 && h <= 24)) return "";
  var mi = miOf(m);
  var p = m[1] || "";
  if ((p === "下午" || p === "傍晚" || p === "晚上") && h < 12) h += 12;
  /* 盲区①（2026-10-31 登记）：「晚上12点」= 午夜 00:00，不是中午 12:00。
*parser.js extractTime 早有这条（上线检查 P1-2），习惯投影的 atOf 漏了——
*「每天晚上12点睡觉」建出的习惯提醒时刻是中午 12 点。与 parser 口径对齐。 */
  if ((p === "晚上" || p === "夜里" || p === "半夜") && h === 12) h = 24;
  if (p === "中午" && h < 11) h += 12;
  if (p === "凌晨" && h === 12) h = 0;
  if (h >= 24) h = 0;
  return pad2(h) + ":" + pad2(mi);
}

function parseHabitText(raw) {
  var s = String(raw || "").trim();
  if (!s) return { name: "", rule: { type: "daily" }, note: "" };

  var rule = { type: "daily" };
  var cleaned = s;

  var mWeek = s.match(/(?:周|星期)([一二三四五六日天0-9、,，和]+)/);
  /* 2026-11-02 第七轮：「习惯 每周三次健身」的规则是 days:[3]——「三次」被下面那条
   * mWeek 当成了「周三」。w20b 早在 repeat.js 定过口径（每周三次 ≠ 周三，均分到一三五），
   * 但习惯这条路另有一套解析，于是同一句话在待办里是一周三次、在习惯里只剩周三。
   * 补一次次数形态，分布表与 repeat.js **完全同源**（1=周一…7=周日），必须判在 mWeek 之前。 */
  var mTimes = s.match(/(?:每|一)?\s*周\s*([0-9一二两三四五六七八九十]{1,2})\s*次/);
  if (mTimes && mTimes.index > 0 && /[上下这原本同]/.test(s.charAt(mTimes.index - 1))) mTimes = null;
  var timesDays = null, timesN = 0;
  if (mTimes) {
    timesN = /^[0-9]+$/.test(mTimes[1]) ? parseInt(mTimes[1], 10) : (CN_NUM[mTimes[1]] || 0);
    var SPREAD = { 1: [1], 2: [2, 5], 3: [1, 3, 5], 4: [1, 3, 5, 7], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6] };
    if (SPREAD[timesN]) timesDays = SPREAD[timesN].slice();
    else timesN = 0;
  }
  /* 「隔天」不带数字也要认（默认 2 天）；「隔两天」才是 2 天，别混 */
  var mEvery = s.match(/隔\s*(\d+|[一两二三四五六七八九十])?\s*天(?:一次)?/);
  /* 盲区②（2026-10-31 登记）：「工作日背单词」——习惯的周一到五形态。
     同 repeat.js 口径：「每」可选；负向断言避开「工作日报/工作日总结」词根用法；
     「非工作日」前字排除 */
  var mWorkday = s.match(/(?:每个?\s*)?工作日(?!\s*(?:报|总结|计划|安排|汇|清单|模式|制))/);
  if (mWorkday && mWorkday.index > 0 && s.charAt(mWorkday.index - 1) === "非") mWorkday = null;

  if (mWorkday) {
    rule = { type: "weekly", days: [1, 2, 3, 4, 5] };
    cleaned = s.replace(mWorkday[0], "");
  } else if (timesDays) {
    rule = { type: "weekly", days: timesDays, times: timesN };
    cleaned = s.replace(mTimes[0], "");
  } else if (mWeek) {
    var ds = [];
    String(mWeek[1]).split("").forEach(function (ch) {
      var d = WEEK_MAP[ch];
      if (d && ds.indexOf(d) < 0) ds.push(d);
    });
    if (ds.length) { rule = { type: "weekly", days: ds.sort(function (a, b) { return a - b; }) }; cleaned = s.replace(mWeek[0], ""); }
  } else if (mEvery) {
    /* 中文口径：「隔天」=每 2 天；「隔两天」=每 3 天（中间空出两天）。
       所以带数字时是 N+1，不带数字时是 2。 */
    var n = mEvery[1] ? ((CN_NUM[mEvery[1]] || parseInt(mEvery[1], 10) || 1) + 1) : 2;
    if (n >= 2) { rule = { type: "every", n: n }; cleaned = s.replace(mEvery[0], ""); }
  } else if (/每天|每日|天天|每晚|每早|每晨|每夜/.test(s)) {
    rule = { type: "daily" };
    /* 「每晚」「每早」本身就是每天（F19b）：「习惯 每晚十点刷牙」原来连周期都没认出来，
*名称还留着整句，因为这个词不在 每天|每日|天天 里。 */
    cleaned = s.replace(/每天|每日|天天|每晚|每早|每晨|每夜/g, "");
  }

  /* 时间：取"早上6点""十点半""18:30"这类，写进备注（习惯暂时没有闹钟字段） */
  var ms = s.replace(/每晚|每夜/g, "晚上").replace(/每早|每晨/g, "早上");
  var mt = ms.match(AT_RE);
  var note = "";
  if (mt) {
    var nh = cnNum(mt[2]);
    var nm = miOf(mt);
    if (nh >= 0) note = (mt[1] || "") + nh + "点" + (nm ? nm + "分" : "");
  }
  /* 时长远比时间少见，但「晚上9点冥想20分钟」两句信息都要留住 */
  var mDur = s.match(/(\d+(?:\.\d+)?)\s*(分钟|个小时|小时|公里|千米|米|杯|个|页|次|组|遍|步)/);
  if (mDur) note = note ? (note + "，" + mDur[0].replace(/\s+/g, "")) : mDur[0].replace(/\s+/g, "");

  /* 名称：先用习惯词表（最长匹配），再退回剥词 */
  var words = habitWords();
  var picked = "";
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    if (w && s.indexOf(w) >= 0 && w.length > picked.length) picked = w;
  }
  var name = picked || cleaned
    /* F19b：钟点要连中文数字一起剥，否则「十点」剥不掉，名称就成了「十点刷牙」 */
    .replace(new RegExp("(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)?\\s*" + AT_H + "\\s*[点:：时]\\s*" + AT_MI + "?\\s*(半)?", "g"), "")
    /* 时段词本身也是设置不是名字：「晚上买牛奶」→「买牛奶」 */
    .replace(/^(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|晚间)\s*/, "")
    .replace(/[，,、。；;：:\s]/g, "")
    .replace(/^(我|要|想|去|做|坚持)/, "")
    .trim();

  /* at 用整句取，不用 mt[0]：mt 的正则不认「半」，会停在「早上6点」，
     而后面那半句「半」正是 30 分。 */
  return { name: name || s, rule: rule, note: note, at: atOf(s) };
}

/* 补某一天的卡（2026-10-25）。
*用当天中午 12 点作为时间戳，避免 UTC/时区把记录挪到相邻的日子。
*同一天已有记录就跳过——打卡是追加型记录，重复写会让「累计次数」虚高。 */
function checkinOn(name, ymdStr) {
  var p = String(ymdStr || "").split("-");
  if (p.length !== 3) return Promise.resolve(false);
  var target = new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1, 12, 0, 0);
  var key = dayKey(target);
  var todayKey = dayKey(new Date());
  var ts = key === todayKey ? Date.now() : target.getTime();

  return Store.listEvents({ type: "habit" }).then(function (list) {
    var dup = (list || []).filter(function (e) {
      return (e.category || "打卡") === name && dayKey(new Date(e.ts)) === key;
    })[0];
    if (dup) return false;
    return Store.addEvent({
      ts: ts, type: "habit", text: name, raw: "补记：" + name,
      category: name, tags: ["打卡", "补记"]
    }).then(function () { return true; });
  });
}

/* 撤销某一天的打卡（2026-10-25 用户：习惯页要能增删改查）。
*打卡是追加型记录，撤销＝把那天那条软删（进回收站，7 天可恢复），
*不能"把时间戳改掉"——那样热力图与连击都会算错。 */
function removeCheckin(name, ymdStr) {
  var p = String(ymdStr || "").split("-");
  if (p.length !== 3) return Promise.resolve(0);
  var target = new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1);
  var key = dayKey(target);
  return Store.listEvents({ type: "habit" }).then(function (list) {
    var hits = (list || []).filter(function (e) {
      return (e.category || "打卡") === name && dayKey(new Date(e.ts)) === key;
    });
    return Promise.all(hits.map(function (e) { return Store.deleteEvent(e.id); })).then(function () {
      return hits.length;
    });
  });
}

/* 删除一个习惯（2026-10-25）。
*三样一起清：打卡记录、派生待办、设置条目。
*记录走 Store.deleteEvent（软删）→ 7 天内在回收站还能找回，
*所以这里可以放心做成"删除"而不是"归档"这种半吊子状态。 */
function removeHabit(name) {
  return Promise.all([
    Store.listEvents({ type: "habit" }),
    Store.listEvents({ type: "todo" })
  ]).then(function (res) {
    /* 1.2.0 二次回归 BUG-03（2026-10-29）：删习惯后从回收站恢复，打卡回来了、频率却回落「每天」。
*根因：频率存在 pm_setting_habitRules（这里是**物理删**），回收站只存事件，
*规则没有任何地方可回。恢复的是「一条打卡记录」，不是「习惯设置」。
*治法：删之前把这套设置写进每条打卡事件的 habitMeta 快照，恢复时回填（见 rehydrateOf）。
*快照跟着数据走，所以换机迁移、备份恢复也不会丢。 */
    var snap = getRules()[name];
    var ops = [];
    /* 快照形状统一在这里生成：打卡事件与投影待办挂的是同一份东西，
*恢复时 rehydrateOf 读的也是同一份，别写两套字段。 */
    var metaOfSnap = snap ? {
      name: name, type: snap.type, days: snap.days, n: snap.n,
      start: snap.start, goal: snap.goal, note: snap.note, at: snap.at
    } : null;
    var hits = (res[0] || []).filter(function (e) { return (e.category || "打卡") === name; });
    hits.forEach(function (e) {
      ops.push(metaOfSnap
        ? Store.updateEvent(e.id, { habitMeta: metaOfSnap }).then(function () { return Store.deleteEvent(e.id); })
        : Store.deleteEvent(e.id));
    });
    (res[1] || []).forEach(function (e) {
      if (e.habitName !== name) return;
      /* 1.2.0 终轮封版 F45c（2026-10-29）：建完习惯一次都没打卡就删，回收站恢复出来
*只有一条孤儿待办、规则永久丢失。原因是快照只挂在**打卡事件**上，
*而这时候根本没有打卡事件——设置项是物理删，规则没有任何地方可回。
*治法：把快照挂到投影待办上，而不是只在"没打卡"时才挂。
*1.2.0 真机 V1.1（2026-10-30）：回收站改成按**删除时间**倒序后暴露了另一半——
*打卡后删习惯会同时产生两条已删记录（打卡事件 + 投影待办），
*两条都在、时间也一样，用户先恢复哪条全看列表顺序。
*只有打卡事件带快照时，恢复投影待办就只回来一条空待办，规则照样丢。
*所以这里无条件挂：恢复任何一条都能把习惯设置带回来。 */
      ops.push(metaOfSnap
        ? Store.updateEvent(e.id, { habitMeta: metaOfSnap }).then(function () { return Store.deleteEvent(e.id); })
        : Store.deleteEvent(e.id));
    });
    var all = getRules();
    if (all[name]) { delete all[name]; Store.setSetting(RULE_KEY, all); }
    return Promise.all(ops);
  }).then(function () { return true; });
}

/* 从一条被恢复的事件里把习惯设置接回来（1.2.0 二次回归 BUG-03）。
*只在「规则里还没有这个习惯」时回填——用户删了习惯之后又重新建了一个同名，
*那新设置是他现在的选择，不能被旧快照盖掉。
*返回 true 表示确实回填了（页面可据此提示「频率也一起恢复了」）。 */
function rehydrateOf(ev) {
  /* F45c：快照也可能挂在**投影待办**上（建完没打卡就删的情况），
*所以这里不再只认 habit 事件——两个入口读的是同一份 habitMeta。 */
  if (!ev || !ev.habitMeta || !ev.habitMeta.name) return Promise.resolve(false);
  if (ev.type !== "habit" && !(ev.type === "todo" && ev.habitName)) return Promise.resolve(false);
  var m = ev.habitMeta;
  var name = String(m.name || ev.category || ev.habitName || "");
  if (!name) return Promise.resolve(false);
  var all = getRules();
  if (all[name]) return Promise.resolve(false);
  var patch = { type: m.type || "daily" };
  if (m.days) patch.days = m.days;
  if (m.n !== undefined) patch.n = m.n;
  if (m.start) patch.start = m.start;
  if (m.goal) patch.goal = m.goal;
  if (m.note) patch.note = m.note;
  if (m.at) patch.at = m.at;
  return saveHabit(name, patch, true).then(function () { return true; });
}

module.exports = {
  dayKey: dayKey,
  build: build,
  forCard: forCard,
  monthStats: monthStats,
  rangeStats: rangeStats,
  checkin: checkin,
  getRules: getRules,
  setRule: setRule,
  saveHabit: saveHabit,
  syncHabitTodo: syncHabitTodo,
  applyGoal: applyGoal,
  registerFromEvent: registerFromEvent,
  checkinOn: checkinOn,
  removeCheckin: removeCheckin,
  removeHabit: removeHabit,
  rehydrateOf: rehydrateOf,
  parseHabitText: parseHabitText,
  metaOf: metaOf,
  namesInRules: namesInRules,
  ruleOf: ruleOf,
  dayKey: dayKey,
  freqLabel: freqLabel,
  isDue: isDue,
  PRESETS: PRESETS,
  pickRule: pickRule
};

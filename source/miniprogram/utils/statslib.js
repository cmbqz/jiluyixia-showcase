/* statslib.js —— 统计页纯函数库（无 wx 依赖，可 node 单测）
*职责：周期区间计算、收支汇总、分类构成、预算预测、近 6 月趋势
*规则对齐：月份回退一律走 1 号锚点（规避 setMonth 月末进位陷阱）
 */
var CONFIG = require("../config/config.js");
var CatIcon = require("./caticon.js");   /* 分类图标：统一算出 ic 类名（老 emoji 也能换算） */
var DUE = require("./duedate.js");      /* 1.2.0：待办计划日判定（与今日/全部/周视图同源） */
var Repeat = require("./repeat.js");    /* 版本 J：循环待办「当天是否已打卡」（isDoneToday） */

/* 分类图标/颜色：AI 与规则引擎存的是中文名（"餐饮"），按 name 反查 config */
/* 1.2.0 配色定稿（用户 10-29 选「蜂蜜燕麦」）：环形图十色全部换成暖色系。
*骨架取自预览五色（蜂蜜橙/蜜黄/抹茶/烤杏/全麦），再补深浅变体与一支干玫瑰、
*一支灰蓝锚点凑满十色；明度压在 L≈50-65%，相邻两段色相隔开、一定分得清。
*「其他」仍走 --muted 灰（见下方 byCatView 特例），不占这十色。 */
var CAT_COLORS = [
  "#E0864E", /* 蜂蜜橙 */
  "#E8B54D", /* 蜜黄 */
  "#97A97C", /* 抹茶 */
  "#C77B5B", /* 烤杏 */
  "#8C7B5E", /* 全麦 */
  "#C86A2E", /* 深蜂蜜 */
  "#D9A344", /* 芥末蜜 */
  "#6E8B5E", /* 深抹茶 */
  "#B56576", /* 干玫瑰 */
  "#6D7C99"  /* 灰蓝锚点 */
];

function pad2(n) { return n < 10 ? "0" + n : "" + n; }

/* 把分类按占比铺成 conic-gradient 的 stops（1.2.0 新增分段间隙）。
*间隙用 var(--panel)：跟卡片底色一致，所以换主题也跟着变，不是写死白。
*只在扇区宽于 3% 时才切——1% 的扇区再切一刀就看不见了，反而像丢了一块。
*间隙宽度 0.7 个百分点，在 224rpx 的环上约 4rpx，正好是"看得出来但不抢眼"。 */
function pushSlices(stops, list, total, accStart) {
  var acc = accStart || 0;
  var GAP = 0.7;
  (list || []).forEach(function (c) {
    if (!c || c.amount <= 0) return;
    var to = acc + c.amount * 100 / (total || 1);
    var end = Math.min(100, to);
    if (end - acc > 3) {
      stops.push(c.color + " " + acc.toFixed(2) + "% " + (end - GAP).toFixed(2) + "%");
      stops.push("var(--panel) " + (end - GAP).toFixed(2) + "% " + end.toFixed(2) + "%");
    } else {
      stops.push(c.color + " " + acc.toFixed(2) + "% " + end.toFixed(2) + "%");
    }
    acc = to;
  });
  return acc;
}

/* ---------- 金额短写法（2026-10-26 用户 D：环形图中间的数字太大超标） ----------
*环形图里能放的宽度是固定的（224rpx 直径、中间只剩 ~124rpx 的白洞），
*「¥11933.03」这种 9 个字符无论怎么缩字号都会压到色环上。万元起换成
*「¥1.19万」，既放得下也更好读；万元以下保留原值（去尾零），
*由 WXSS 的 .dc-s1/.dc-s2/.dc-s3 三档字号兜底。 */
function moneyShort(n) {
  var v = Math.abs(Number(n) || 0);
  if (v >= 10000) {
    var w = v / 10000;
    var s = w >= 100 ? String(Math.round(w)) : String(Math.round(w * 100) / 100);
    return "¥" + s + "万";
  }
  var r = Math.round(v * 100) / 100;
  return "¥" + String(r);
}

/* 环形图中心金额的显示档位：字符数决定字号，避免撑破白洞 */
function donutSize(text) {
  var len = String(text || "").length;
  if (len <= 6) return "dc-s1";
  if (len <= 8) return "dc-s2";
  return "dc-s3";
}

function catMeta(name) {
  var cats = CONFIG.categories || {};
  var list = (cats.expense || []).concat(cats.income || []);
  for (var i = 0; i < list.length; i++) {
    if (list[i].name === name) return { icon: list[i].icon, ic: CatIcon.icOf(list[i]), name: name };
  }
  return { icon: "📦", ic: CatIcon.icOf({ name: name }), name: name || "其他" };
}

/* 周期 → [from, to) 毫秒区间；周从周一起算 */
function periodRange(p, ref) {
  var y = ref.getFullYear(), m = ref.getMonth(), d = ref.getDate();
  var s, e;
  if (p === "day") { s = new Date(y, m, d); e = new Date(y, m, d + 1); }
  else if (p === "week") {
    var dow = (ref.getDay() + 6) % 7;
    s = new Date(y, m, d - dow); e = new Date(y, m, d - dow + 7);
  }
  else if (p === "year") { s = new Date(y, 0, 1); e = new Date(y + 1, 0, 1); }
  else { s = new Date(y, m, 1); e = new Date(y, m + 1, 1); }
  return { from: s.getTime(), to: e.getTime() };
}

/* 上一同型周期（环比用）；月回退走 1 号锚点 */
function prevPeriodRange(p, ref) {
  var y = ref.getFullYear(), m = ref.getMonth(), d = ref.getDate();
  if (p === "day") return periodRange("day", new Date(y, m, d - 1));
  if (p === "week") return periodRange("week", new Date(y, m, d - 7));
  if (p === "year") return periodRange("year", new Date(y - 1, m, 1));
  return periodRange("month", new Date(y, m - 1, 1));
}

function round2(n) { return Math.round(n * 100) / 100; }

/* 单条账的「归月时间 + 金额」（2026-10-26）
*用户真机反馈：导入回来的两条收入在账本里看得见，统计页却算不到。两个原因：
*① 金额是字符串（旧备份 / 别家软件导的），老代码用 typeof === "number" 过滤，整条跳过；
*② 归月用 e.ts，账本显示用 e.date，两者打架时账本有、统计没有。
*这里统一：金额能转数字就用，归月优先按 date（人看的口径），date 不合法才退回 ts。 */
function evInfo(e) {
  if (!e) return null;
  if (e.type !== "expense" && e.type !== "income") return null;
  var amt = e.amount;
  if (typeof amt !== "number") {
    amt = parseFloat(String(amt == null ? "" : amt).replace(/[^0-9.\-]/g, ""));
  }
  if (!isFinite(amt) || !(amt > 0)) return null;
  var t = Number(e.ts);
  var m = String(e.date || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    var dTs = new Date(+m[1], +m[2] - 1, +m[3], 12, 0, 0).getTime();
    var d = new Date(t);
    var tsOk = isFinite(t) && t > 0 && !isNaN(d.getTime());
    if (!tsOk) t = dTs;
    else if (d.getFullYear() !== +m[1] || d.getMonth() + 1 !== +m[2] || d.getDate() !== +m[3]) t = dTs;
  }
  if (!isFinite(t) || t <= 0) return null;
  return { ts: t, amount: amt, type: e.type, category: e.category, text: e.text || e.raw || "" };
}

/* 主入口：events 全量列表 + 周期 → 视图模型
*opts.noFallback：手动选月（月份导航）时禁用空月回退，如实展示该月 0（W3b/P3-A①）
*opts.realNow：真实「今天」——用于今日高亮/日均已过天数（导航到历史月时与 now=所选月 解耦） */
function summarize(events, period, now, monthlyBudget, opts) {
  period = period || "month";
  now = now || new Date();
  var realNow = (opts && opts.realNow) || now;
  var range = periodRange(period, now);
  var prevRange = prevPeriodRange(period, now);

  var expense = 0, income = 0, prevExpense = 0;
  var byCat = {};
  var byCatStat = {};      // 分类明细：笔数 + 最大单笔（统计页环形图联动用）
  var monthExpense = {};   // key "YYYY-MM" → 总支出（趋势/回退用）
  var monthIncome = {};    // W19-R5-c：key "YYYY-MM" → 总收入（收入趋势）
  var byCatI = {};         // W19-R5-c：收入分类构成（支出构成可切换 income 视图）
  (events || []).forEach(function (e) {
    e = evInfo(e);                       /* 金额转数字 + 归月与账本对齐 */
    if (!e) return;
    var d = new Date(e.ts);
    var mk = d.getFullYear() + "-" + pad2(d.getMonth() + 1);
    if (e.type === "expense") {
      monthExpense[mk] = round2((monthExpense[mk] || 0) + e.amount);
      if (e.ts >= range.from && e.ts < range.to) {
        expense = round2(expense + e.amount);
        var c = e.category || "其他";
        byCat[c] = round2((byCat[c] || 0) + e.amount);
        var cst = byCatStat[c];
        if (!cst) cst = byCatStat[c] = { count: 0, max: 0, maxTs: 0, maxText: "" };
        cst.count++;
        if (e.amount > cst.max) { cst.max = e.amount; cst.maxTs = e.ts; cst.maxText = e.text || e.raw || ""; }
      }
      if (e.ts >= prevRange.from && e.ts < prevRange.to) prevExpense = round2(prevExpense + e.amount);
    } else {
      /* 收入按月累计必须在「区间判断」之外（2026-10-26）：
         原来这行写在 if 里，只有当前统计区间内的收入才进 monthIncome，
         于是「近 6 月收入趋势」除了当前月全是 0——用户切到收入看到的就是
         只有本月一根柱子。支出那边（monthExpense）本来就是全月累计，两边对齐。 */
      monthIncome[mk] = round2((monthIncome[mk] || 0) + e.amount);
      if (e.ts >= range.from && e.ts < range.to) {
        income = round2(income + e.amount);
        var ci = e.category || "其他";
        byCatI[ci] = round2((byCatI[ci] || 0) + e.amount);
      }
    }
  });

  /* 空月回退：月视图且无支出 → 最近有数据月（最多前溯 13 个月）
*W3b/P3-A①：手动选月（noFallback）时禁用——用户主动切到空月就如实显示 0，
*回退仅保留给「本月还没记账」的默认场景（此时文案「本月暂无支出」语义也正确） */
  var fallbackLabel = "";
  /* 回退条件必须是「本月一条都没有」，不能只判支出（2026-10-26）：
     用户本月只导进了两笔收入（15.3 / 0.3），支出为 0，老条件立刻回退到上月，
     结果「本月收入」被整段藏起来——他看到的正是"这个月的收入没显示"。
     有收入就说明本月有数据，如实展示，让用户自己点「上月」去看历史。 */
  if (period === "month" && expense === 0 && income === 0 && !(opts && opts.noFallback)) {
    for (var i = 1; i <= 13; i++) {
      var dd = new Date(now.getFullYear(), now.getMonth() - i, 1);
      var key = dd.getFullYear() + "-" + pad2(dd.getMonth() + 1);
      if ((monthExpense[key] || 0) > 0) {
        range = periodRange("month", dd);
        prevRange = prevPeriodRange("month", dd);
        expense = 0; prevExpense = 0; income = 0; var k;
        for (k in byCat) delete byCat[k];
        for (k in byCatStat) delete byCatStat[k];
        for (k in byCatI) delete byCatI[k];
        (events || []).forEach(function (e) {
          e = evInfo(e);
          if (!e) return;
          if (e.type === "expense") {
            if (e.ts >= range.from && e.ts < range.to) {
              expense = round2(expense + e.amount);
              var c2 = e.category || "其他";
              byCat[c2] = round2((byCat[c2] || 0) + e.amount);
              var st2 = byCatStat[c2];
              if (!st2) st2 = byCatStat[c2] = { count: 0, max: 0, maxTs: 0, maxText: "" };
              st2.count++;
              if (e.amount > st2.max) { st2.max = e.amount; st2.maxTs = e.ts; st2.maxText = e.text || e.raw || ""; }
            }
            if (e.ts >= prevRange.from && e.ts < prevRange.to) prevExpense = round2(prevExpense + e.amount);
          } else {
            if (e.ts >= range.from && e.ts < range.to) {
              income = round2(income + e.amount);
              var ci2 = e.category || "其他";
              byCatI[ci2] = round2((byCatI[ci2] || 0) + e.amount);
              /* 2026-10-26：这里原来写的是 monthIncome[mk]，而 mk 是上一个
                 forEach 里的局部变量，越界引用 → 只要触发「本月无支出 → 回退
                 到上月」且上月有收入就抛 ReferenceError，整个 compute 中断，
                 统计页于是停在上一屏（1.0.5 上表现为"月统计显示年数据/一片空白"）。
                 现在收入按月累计已经在第一遍里做完了，这里不用再算。 */
            }
          }
        });
        fallbackLabel = (dd.getMonth() + 1) + "月";
        break;
      }
    }
  }

  /* 环比 */
  var diffPct = null;
  if (prevExpense > 0 && expense > 0) diffPct = Math.round((expense - prevExpense) * 100 / prevExpense);

  /* 分类构成（Top6 + 其余聚合） */
  var slices = Object.keys(byCat).map(function (name, idx) {
    var meta = catMeta(name);
    return { name: name, icon: meta.icon, ic: meta.ic, amount: byCat[name] };
  }).sort(function (a, b) { return b.amount - a.amount; });
  var top = slices.slice(0, 6);
  var aggOther = null;
  if (slices.length > 6) {
    /* 第 7 名起聚合为「其他」桶：笔数/最大单笔须由成员分类聚合，
*不能读 byCatStat["其他"]（那是用户真实「其他」分类的统计，会与桶金额自相矛盾） */
    var members = slices.slice(6);
    var rest = members.reduce(function (s, x) { return round2(s + x.amount); }, 0);
    aggOther = { count: 0, max: 0, maxTs: 0, maxText: "" };
    members.forEach(function (x) {
      var ms = byCatStat[x.name];
      if (!ms) return;
      aggOther.count += ms.count;
      if (ms.max > aggOther.max) { aggOther.max = ms.max; aggOther.maxTs = ms.maxTs; aggOther.maxText = ms.maxText; }
    });
    top.push({ name: "其他", icon: "📦", ic: CatIcon.icOf({ name: "其他" }), amount: rest, isAgg: true });
  }
  var byCatView = top.map(function (s, idx) {
    var st = s.isAgg ? aggOther : (byCatStat[s.name] || { count: 0, max: 0, maxTs: 0, maxText: "" });
    var dMax = st.max > 0 ? new Date(st.maxTs) : null;
    return {
      name: s.name, icon: s.icon, ic: s.ic, amount: s.amount,
      color: s.name === "其他" ? "var(--muted)" : CAT_COLORS[idx % CAT_COLORS.length],
      pct: expense > 0 ? Math.round(s.amount * 100 / expense) : 0,
      count: st.count,
      maxAmount: st.max,
      maxText: dMax ? ((dMax.getMonth() + 1) + "/" + dMax.getDate() + " " + String(st.maxText || "").slice(0, 10)) : ""
    };
  });

  /* 环形图 conic-gradient 串（占比精确累加，末段自然到 100%） */
  var accPct = 0, stops = [];
  pushSlices(stops, byCatView, expense, accPct);
  var donutStyle = stops.length
    ? "background: conic-gradient(" + stops.join(",") + ");"
    : "background: conic-gradient(var(--panel-2) 0 100%);";

  /* W19-R5-c：收入构成视图（同构 slices/pct，分母 income） */
  var slicesI = Object.keys(byCatI).map(function (name) {
    var meta = catMeta(name);
    return { name: name, icon: meta.icon, ic: meta.ic, amount: byCatI[name] };
  }).sort(function (a, b) { return b.amount - a.amount; });
  var topI = slicesI.slice(0, 6);
  if (slicesI.length > 6) {
    var restI = slicesI.slice(6).reduce(function (s2, x) { return round2(s2 + x.amount); }, 0);
    topI.push({ name: "其他", icon: "📦", ic: CatIcon.icOf({ name: "其他" }), amount: restI, isAgg: true });
  }
  var byCatIncomeView = topI.map(function (s2, idx) {
    return {
      name: s2.name, icon: s2.icon, ic: s2.ic, amount: s2.amount,
      color: s2.name === "其他" ? "var(--muted)" : CAT_COLORS[idx % CAT_COLORS.length],
      pct: income > 0 ? Math.round(s2.amount * 100 / income) : 0,
      count: 0, maxAmount: 0, maxText: ""
    };
  });
  var accI = 0, stopsI = [];
  pushSlices(stopsI, byCatIncomeView, income, accI);
  var donutStyleIncome = stopsI.length
    ? "background: conic-gradient(" + stopsI.join(",") + ");"
    : "background: conic-gradient(var(--panel-2) 0 100%);";

  /* 预算 + 月速度预测（仅当前自然月、无回退时有意义） */
  var budget = { monthly: monthlyBudget || 0, used: expense, pct: 0, left: 0 };
  if (monthlyBudget > 0) {
    budget.pct = Math.min(100, Math.round(expense * 100 / monthlyBudget));
    budget.left = round2(Math.max(0, monthlyBudget - expense));
  }
  var forecast = null;
  if (period === "month" && !fallbackLabel && monthlyBudget > 0) {
    var daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    var projected = round2(expense / now.getDate() * daysInMonth);
    forecast = {
      projected: projected,
      over: projected > monthlyBudget ? round2(projected - monthlyBudget) : 0,
      left: projected <= monthlyBudget ? round2(monthlyBudget - projected) : 0
    };
  }
  /* W3b：预测只在「真实当前月」有意义——导航到历史/未来月时按当前节奏外推是误导 */
  if (forecast && (realNow.getFullYear() !== now.getFullYear() || realNow.getMonth() !== now.getMonth())) {
    forecast = null;
  }

  /* 近 6 月趋势（CSS 条形） */
  var trend = [], maxM = 0, maxI = 0, j;
  for (j = 5; j >= 0; j--) {
    var d6 = new Date(now.getFullYear(), now.getMonth() - j, 1);
    var k6 = d6.getFullYear() + "-" + pad2(d6.getMonth() + 1);
    var v = round2(monthExpense[k6] || 0);
    var vi = round2(monthIncome[k6] || 0);
    if (v > maxM) maxM = v;
    if (vi > maxI) maxI = vi;
    trend.push({ label: (d6.getMonth() + 1) + "月", total: v, totalI: vi });
  }
  trend.forEach(function (t) {
    t.pctH = maxM > 0 ? Math.max(4, Math.round(t.total * 100 / maxM)) : 4;
    t.pctHI = maxI > 0 ? Math.max(4, Math.round(t.totalI * 100 / maxI)) : 4;
  });

  return {
    expense: expense, income: income, balance: round2(income - expense),
    prevExpense: prevExpense, diffPct: diffPct,
    byCat: byCatView, donutStyle: donutStyle, byCatIncomeView: byCatIncomeView, donutStyleIncome: donutStyleIncome, budget: budget, forecast: forecast,
    trend: trend, fallbackLabel: fallbackLabel,
    dist: distribution(events, period, range, realNow, fallbackLabel)
  };
}

/* ---------- 每日分布（统计页柱状图）：月=31 桶 / 周=7 桶 / 年=12 桶；日视图无分布 ----------
*cells[i] = { expense, income, balance }；月视图附 日均/超日均天数/最贵一天/零花日（对标小小账本） */
function distribution(events, period, range, now, fallbackLabel) {
  if (period === "day") return null;
  var n, i;
  var from = range.from;
  /* 区间本身坏了（导航月份参数异常）就别画图，不要把 NaN 传下去 */
  if (!isFinite(from)) return null;
  var idxOf;
  if (period === "week") {
    n = 7;
    idxOf = function (ts) { return Math.floor((ts - from) / 86400000); };
  } else if (period === "year") {
    n = 12;
    idxOf = function (ts) { return new Date(ts).getMonth(); };
  } else {
    var d0 = new Date(from);
    n = new Date(d0.getFullYear(), d0.getMonth() + 1, 0).getDate();
    idxOf = function (ts) { return Math.floor((ts - from) / 86400000); };
  }
  var cells = [];
  for (i = 0; i < n; i++) cells.push({ expense: 0, income: 0, balance: 0 });
  (events || []).forEach(function (e) {
    if (e.type !== "expense" && e.type !== "income") return;
    if (typeof e.amount !== "number" || !(e.amount > 0)) return;
    if (e.ts < from || e.ts >= range.to) return;
    var idx = idxOf(e.ts);
    /* 防御（2026-10-26）：idx 只要不是「落在 0~n 的整数」就直接跳过。
       原判断 `idx < 0 || idx >= n` 对 NaN 两边都不成立（NaN 比谁都小、比谁都大），
       会让 cells[NaN] 变成 undefined，下一行 `.income` 直接 TypeError，
       整个统计页计算中断。这类脏事件（ts 缺失/非法）不该让整页挂掉。 */
    if (!isFinite(idx) || idx !== Math.floor(idx) || idx < 0 || idx >= n) return;
    if (e.type === "expense") cells[idx].expense = round2(cells[idx].expense + e.amount);
    else cells[idx].income = round2(cells[idx].income + e.amount);
  });
  cells.forEach(function (c) { c.balance = round2(c.income - c.expense); });

  /* 今日所在桶（回退到历史数据时不高亮；W3b：导航到非当前月也不高亮——
*此前传所选月 1 号当 now，历史月会把 1 号误标「今日」且后续日子全被标「未来」置灰） */
  var todayIdx = -1;
  if (!fallbackLabel) {
    if (period === "week") {
      var dow = (now.getDay() + 6) % 7;
      if (now.getTime() >= from && now.getTime() < range.to) todayIdx = dow;
    } else if (period === "year") {
      if (now.getFullYear() === new Date(from).getFullYear()) todayIdx = now.getMonth();
    } else {
      var fromD = new Date(from);
      if (fromD.getFullYear() === now.getFullYear() && fromD.getMonth() === now.getMonth()) {
        todayIdx = now.getDate() - 1;
      }
    }
  }

  /* 月视图附加指标（对标小小账本：日均额度 / 超支日复盘）
*W3b：passed=已过天数——仅真实当前月按今天截断；历史整月取全月；回退态取全月 */
  var avgExpense = 0, hotDays = 0, topDay = null, zeroDays = 0, passed = n;
  if (period === "month") {
    passed = fallbackLabel ? n : (todayIdx >= 0 ? Math.min(n, todayIdx + 1) : n);
    var sumP = 0, withSpend = 0;
    for (i = 0; i < passed; i++) {
      sumP = round2(sumP + cells[i].expense);
      if (cells[i].expense > 0) withSpend++;
    }
    avgExpense = passed > 0 ? round2(sumP / passed) : 0;
    zeroDays = Math.max(0, passed - withSpend);
    for (i = 0; i < passed; i++) {
      if (avgExpense > 0 && cells[i].expense > avgExpense) hotDays++;
      if (!topDay || cells[i].expense > topDay.amount) {
        topDay = { label: (new Date(from).getMonth() + 1) + "/" + (i + 1), amount: cells[i].expense };
      }
    }
  }

  var labels;
  if (period === "week") labels = ["一", "二", "三", "四", "五", "六", "日"];
  /* 上线检查 R1-2：labels 必须与 cells 等长（刻度位有字、其余空串）。
     2026-10-26 用户反馈「条形图位置错乱」：年视图这里原来只返回 5 个字
     （1/3/6/9/12月），而 cells 是 12 根柱子；轴行用 space-between 排布，
     5 个字被均匀摊到整行 → 「3月」落在第 4 根柱子下面、「12月」跑到最右边
     空白处，和柱子完全对不上。等长之后由 WXSS 按 1/12 等宽列渲染，刻度就在
     各自柱子正下方。 */
  else if (period === "year") labels = cells.map(function (_, idx) {
    return (idx === 0 || idx === 2 || idx === 5 || idx === 8 || idx === 11) ? (idx + 1) + "月" : "";
  });
  else labels = cells.map(function (_, idx) { var day = idx + 1; return (day === 1 || day % 5 === 0 || day === n) ? String(day) : ""; });

  return {
    n: n, cells: cells, labels: labels, todayIdx: todayIdx,
    avgExpense: avgExpense, hotDays: hotDays, topDay: topDay, zeroDays: zeroDays, passed: passed
  };
}

/* ---------- 待办完成率：全项目唯一口径（2026-10-28 收口，用户确认） ----------
*口径：**只算一次性待办，不含循环待办**。
*为什么排除循环待办：循环待办每天重生（Repeat.checkinPatch 只写当天的 done），
*把它算进分母，完成率会随日期漂；而它本质是「今天打了卡」，这件事已经在
*习惯 / 签到那块体现了，再算一次完成率是重复计量。
*为什么必须收口：`profile` 四格一直排除 repeat，`todoReview` 却包含，
*于是同一个「完成率」在两个页面上是两个百分比 —— 这正是用户说的
*「改了这边，另一边又没动静」。现在两处都从这里取数。 */
function todoRate(events) {
  var done = 0, total = 0;
  (events || []).forEach(function (e) {
    if (!e || e.type !== "todo" || e.repeat) return;
    total++;
    if (e.done) done++;
  });
  return { done: done, total: total, rate: total > 0 ? Math.round(done * 100 / total) : null };
}

/* ---------- A13 待办回顾（改版4） ----------
*完成率取 todoRate（唯一口径）；趋势为「每日新增待办数」——事件模型无 doneAt
*完成时间戳，完成数趋势不可得，诚实降级为新增数，不虚构完成数据 */
function todoReview(events, now) {
  var tr = todoRate(events);
  var done = tr.done, total = tr.total;
  var dayNew = {};
  var day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  var d7From = day0.getTime();
  (events || []).forEach(function (e) {
    if (!e || e.type !== "todo") return;
    if (typeof e.ts === "number" && e.ts >= d7From) {
      var dk = new Date(e.ts);
      var idx = Math.floor((new Date(dk.getFullYear(), dk.getMonth(), dk.getDate()).getTime() - d7From) / 86400000);
      if (idx >= 0 && idx < 7) dayNew[idx] = (dayNew[idx] || 0) + 1;
    }
  });
  var DOW = ["日", "一", "二", "三", "四", "五", "六"];
  var max7 = 0, trend7 = [];
  for (var t = 0; t < 7; t++) {
    var c = dayNew[t] || 0;
    if (c > max7) max7 = c;
    trend7.push({ label: DOW[new Date(d7From + t * 86400000).getDay()], count: c });
  }
  trend7.forEach(function (x) { x.pctH = max7 > 0 ? Math.max(8, Math.round(x.count * 100 / max7)) : 8; });
  return {
    rate: tr.rate,
    done: done, total: total, trend7: trend7
  };
}

/* ---------- 区间求和：全项目唯一的收支口径（2026-10-28 P2） ----------
*用户原话：「我本意是想将各页数据连接起来，一改都改，不用改了这边，另一边又没动静」。
*此前四处各算一遍本月支出：统计页走 summarize→evInfo，晨记自己 slice(0,7)，
*我的用 Store.sumAmount，首页只算昨日。差异不是理论风险，evInfo 做了两件别人没做的事：
*① 字符串金额转数字（"35.00" 也算）——晨记的 typeof === "number" 会直接漏掉这类老账
*② date 与 ts 打架时以 date 为准——「账本有、统计没有」的根因
*现在统一到 sumRange/sumMonth/sumDay，谁都不许再自己 slice 日期算总额。
*dateLike 接受 Date 或 "YYYY-MM-DD"；所有边界均为闭区间。 */
function dayKey(v) {
  if (v instanceof Date) return v.getFullYear() + "-" + pad2(v.getMonth() + 1) + "-" + pad2(v.getDate());
  var s = String(v == null ? "" : v).trim();
  return s.slice(0, 10);
}

function sumRange(events, opt) {
  opt = opt || {};
  var from = opt.fromDate ? dayKey(opt.fromDate) : "";
  var to = opt.toDate ? dayKey(opt.toDate) : "";
  var wantType = opt.type || "";
  var income = 0, expense = 0, count = 0;
  (events || []).forEach(function (e) {
    var v = evInfo(e);
    if (!v) return;
    if (wantType && v.type !== wantType) return;
    var k = dayKey(new Date(v.ts));
    if (from && k < from) return;
    if (to && k > to) return;
    if (v.type === "income") income = round2(income + v.amount);
    else expense = round2(expense + v.amount);
    count++;
  });
  return { income: income, expense: expense, count: count, net: round2(income - expense) };
}

/* 单月。上界用 -31 是刻意的：字符串比较下 "2026-02-28" <= "2026-02-31" 成立，
*不必判断当月到底几天（闰年 29 也照样覆盖）。 */
function sumMonth(events, dateLike) {
  var k = dayKey(dateLike).slice(0, 7);
  return sumRange(events, { fromDate: k + "-01", toDate: k + "-31" });
}

function sumDay(events, dateLike) {
  var k = dayKey(dateLike).slice(0, 10);
  return sumRange(events, { fromDate: k, toDate: k });
}

/* ---------- 1.2.0 待办回顾：改为「本周期计划」口径 ----------
*用户 10-28：「待办回顾与习惯回顾不能展示同一个数据，目前它们展示的都是长期数据」。
*原来 todoReview 是**全量累计**——日/周/月/年四个 tab 永远同一个数，切周期等于没切。
*现在按「计划日落在本周期内」统计，与习惯回顾形成互补：
*待办 = 这段时间该做的事办了多少（一次性事项，按计划日归桶）
*习惯 = 这段时间该打卡的日子打了多少（连续性，按打卡日归桶）
*计划日走 duedate.dueTsOf —— 与今日/全部/周视图同一套判定，不看创建时间。
*循环待办与长期待办不进来：它们不是「某一天的事」，落进来会让分母虚高
*（一条长期待办在每个周期都算一次，完成率永远上不去）。这与 todoRate
*「只算一次性」的口径一致。累计数另存 total/done，卡上用小字保留。 */
function todoPeriod(events, period, base, now) {
  var p = period || "month";
  var rg = periodRange(p, base || now || new Date());
  var scoped = 0, scopedDone = 0;
  var isYear = p === "year";
  var isDay = p === "day";
  var isMonth = p === "month";
  var baseDate = isDay ? new Date(rg.from) : null;
  (events || []).forEach(function (e) {
    if (!e || e.type !== "todo") return;
    /* 2026-10-31 真机反馈五：年视图「全年真实存量」口径——创建不在年内不计入。 */
    if (e.repeat || e.from || e.to) {
      if (isYear) {
        var cts = Number(e.ts) || 0;
        if (cts && (cts < rg.from || cts >= rg.to)) return;
        scoped++;
        /* 2026-11-01 真机（统计口径第三次对不上）：「周视图里每条都打了勾，
         * 年视图里完成数是 0」。原因就是这一行原来只认 e.done——
         * 循环待办的完成从来不写 done，打卡写的是 repeat.lastDone（interval 写 lastRun），
         * 于是年视图把它们全算成"没完成"，分母涨、分子不动，完成率被硬生生摊薄。
         * 现在与日/月视图同一套判据：循环看打卡日是否落在本年，长期（无 repeat）看主条目 done。 */
        var doneYear = false;
        if (e.repeat && e.repeat.type) {
          var ldStr = "";
          if (e.repeat.type === "interval") {
            var lr = Number(e.repeat.lastRun) || 0;
            if (lr > 0) { var lrd = new Date(lr); ldStr = lrd.getFullYear() + "-" + pad2(lrd.getMonth() + 1) + "-" + pad2(lrd.getDate()); }
          } else {
            ldStr = String(e.repeat.lastDone || "");
          }
          var lm = ldStr.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
          if (lm) {
            var lts = new Date(+lm[1], +lm[2] - 1, +lm[3]).getTime();
            if (lts >= rg.from && lts < rg.to) doneYear = true;
          }
        } else if (e.done) {
          doneYear = true;
        }
        /* 存量兼容：早期版本的循环待办曾经把「做完本次」写成主条目 done=true，
         * 这批数据没有 lastDone。只看打卡日会把它们从"已完成"里挤出去
         * （w77「去年那条不算进今年」当场打红），所以 done=true 依然算完成。 */
        if (e.done) doneYear = true;
        if (doneYear) scopedDone++;
        return;
      }
      /* 版本 J（2026-10-31 确认）：日/月按「本周期内实际发生」计入循环/长期
*（课表上课提醒不再隐形）；归属复用 DUE.isDueOn 唯一判据，完成循环看
*lastDone、长期看主条目 done。周视图维持排除口径不动。 */
      if (isDay) {
        if (!DUE.isDueOn(e, baseDate)) return;
        scoped++;
        if (e.repeat && e.repeat.type) {
          if (Repeat.isDoneToday(e, baseDate)) scopedDone++;
        } else if (e.done) scopedDone++;
        return;
      }
      if (isMonth || p === "week") {
        /* 版本K：周并入同口径（用户证实「今日6>本周4」倒挂） */
        var occurs = false, doneHit = false;
        /* 两个标志都齐才提前收——打卡日（lastDone）不一定是本月的第一个发生日 */
        for (var ts = rg.from; ts < rg.to && !(occurs && doneHit); ts += 86400000) {
          if (DUE.isDueOn(e, new Date(ts))) {
            occurs = true;
            if (Repeat.isDoneToday(e, new Date(ts))) doneHit = true;
          }
        }
        if (!occurs) return;
        scoped++;
        if (e.repeat && e.repeat.type) {
          if (doneHit) scopedDone++;
        } else if (e.done) scopedDone++;
        return;
      }
      return; /* week：维持现状 */
    }
    var ts = DUE.dueTsOf(e);
    if (ts == null || ts < rg.from || ts >= rg.to) return;
    scoped++;
    if (e.done) scopedDone++;
  });
  var all = todoRate(events);
  return {
    from: rg.from, to: rg.to,
    scoped: scoped,
    scopedDone: scopedDone,
    scopedRate: scoped > 0 ? Math.round(scopedDone * 100 / scoped) : null,
    total: all.total, done: all.done, rate: all.rate
  };
}

/* 待办在本周期内的分布（柱状趋势）。日视图返回 null——一天没什么可分布的，
*与其画一根孤零零的柱子，不如把位置留给主指标。
*week  → 7 根，周一到周日
*month → 4~5 根，按周（1-7 / 8-14 / …）
*year  → 12 根，按月 */
function todoBuckets(events, period, base, now) {
  var p = period || "month";
  if (p === "day") return null;
  var today = now || new Date();
  var rg = periodRange(p, base || today);
  var days = [];
  (events || []).forEach(function (e) {
    if (!e || e.type !== "todo" || e.repeat || e.from || e.to) return;
    var ts = DUE.dueTsOf(e);
    if (ts == null || ts < rg.from || ts >= rg.to) return;
    days.push(ts);
  });
  var items = [], cap = "", i;
  if (p === "week") {
    var DOW = ["一", "二", "三", "四", "五", "六", "日"];
    cap = "本周每天要做";
    for (i = 0; i < 7; i++) {
      var s0 = rg.from + i * 86400000;
      items.push({ label: DOW[i], count: countIn(days, s0, s0 + 86400000) });
    }
  } else if (p === "year") {
    cap = "今年每月要做";
    for (i = 0; i < 12; i++) items.push({ label: (i + 1) + "", count: 0 });
    days.forEach(function (t) {
      var m = new Date(t).getMonth();
      if (items[m]) items[m].count++;
    });
  } else {
    /* 月视图按周聚：柱子数稳定在 4~5 根，不会因为 31 天挤成一片 */
    var n = Math.ceil(new Date(rg.to - 86400000).getDate() / 7);
    cap = "本月各周要做";
    for (i = 0; i < n; i++) {
      var s1 = rg.from + i * 7 * 86400000;
      items.push({ label: (i + 1) + "", count: countIn(days, s1, s1 + 7 * 86400000) });
    }
  }
  var max = 0;
  items.forEach(function (x) { if (x.count > max) max = x.count; });
  items.forEach(function (x) {
    x.pctH = max > 0 ? Math.max(6, Math.round(x.count * 100 / max)) : 6;
  });
  return { cap: cap, items: items };
}

function countIn(list, from, to) {
  var n = 0;
  for (var i = 0; i < list.length; i++) if (list[i] >= from && list[i] < to) n++;
  return n;
}

module.exports = { summarize: summarize, periodRange: periodRange, prevPeriodRange: prevPeriodRange, catMeta: catMeta, todoReview: todoReview, todoRate: todoRate, todoPeriod: todoPeriod, todoBuckets: todoBuckets, distribution: distribution, moneyShort: moneyShort, donutSize: donutSize, sumRange: sumRange, sumMonth: sumMonth, sumDay: sumDay };

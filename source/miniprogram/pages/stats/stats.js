/* 统计页：周期切换（日/周/月/年）+ 总览（日均/预算预测）+ 每日柱状图（支出/收入/结余可切，
 日均参考线、超日均标红）+ 分类环形图（图例联动明细）+ 近 6 月趋势 + 待办回顾。
 聚合逻辑全部在 utils/statslib.js（纯函数、node 可测）；本页只做取数、视图模式与绑定 */
var Store = require("../../utils/store.js");
var Share = require("../../utils/share.js");
var StatsLib = require("../../utils/statslib.js");
var Habits = require("../../utils/habitslib.js");   /* 习惯回顾（与习惯页/待办页同一套口径） */
var S = require("../../utils/savinglib.js");        /* 1.1.1-F5：攒钱进度（与攒钱页/我的页同一套口径） */
var CONFIG = require("../../config/config.js");
var IconSkin = require("../../utils/iconskin.js");   /* 图标皮肤：彩绘/线稿，靠根节点 class 切换 */
var Theme = require("../../utils/theme.js");

/* 金额：整数不带小数点（统计卡版面窄，¥3000 比 ¥3000.00 好读） */
function money(n) {
  var v = Math.round((Number(n) || 0) * 100) / 100;
  return v % 1 === 0 ? String(v) : v.toFixed(2);
}
/* 剩余天数 → 人话。null = 没设截止日，不显示；负数 = 已过截止日 */
function dayText(d) {
  if (d === null || d === undefined) return "";
  if (d < 0) return "已过期 " + (-d) + " 天";
  if (d === 0) return "今天到期";
  return "剩 " + d + " 天";
}
/* 两位补零（深链日期用，2026-03-05 这种格式不能出现 2026-3-5） */
function p2n(n) { return (n < 10 ? "0" : "") + n; }

var PERIOD_META = {
  day:   { label: "今日", prevLabel: "较昨日" },
  week:  { label: "本周", prevLabel: "较上周" },
  month: { label: "本月", prevLabel: "较上月" },
  year:  { label: "今年", prevLabel: "较去年" }
};
var PERIODS = [
  { key: "day", label: "日" },
  { key: "week", label: "周" },
  { key: "month", label: "月" },
  { key: "year", label: "年" }
];
var CHART_MODES = [
  { key: "expense", label: "支出" },
  { key: "income", label: "收入" },
  { key: "balance", label: "结余" }
];

Page({
  data: {
    themeClass: Theme.pageClass(),
    iconSkin: "",                   // 图标皮肤作用域 class（line 时由 iconskin 给出 sk-line）
    periods: PERIODS,
    period: "month",
    periodLabel: "本月",
    dataLabel: "本月",
    prevLabel: "较上月",
    fallbackLabel: "",
    empty: false,
    /* 空态解释与出错兜底（2026-10-26） */
    lastRecText: "",             /* 「最近一笔是 10月3日」——解释日/周为什么空 */
    calcError: false,            /* true 时显示「统计算错了」，点一下可重试 */
    expense: 0, income: 0, balance: 0,
    diffPct: null,
    avgExpenseText: "",          /* 日均支出（月视图） */
    byCat: [],
    donutStyle: "",
    /* 环形图中心金额（2026-10-26 用户 D）：金额大时用「万」缩写 + 三档字号，
       原来是直接铺 ¥{{expense}}，一万多的数字会压到色环上 */
    donutAmt: "¥0",
    donutAmtCls: "dc-s1",
    selCat: 0,                   /* 环形图当前选中分类下标 */
    chartModes: CHART_MODES,
    chartMode: "expense",
    pieMode: "expense",
    /* 习惯回顾（2026-10-25 用户选「只加统计页」） */
    habit: { hasAny: false, checkins: 0, rate: 0, maxStreak: 0, dueDays: 0, doneDays: 0, bestName: "" },
    trendMode: "expense",
    chart: { show: false, cells: [], labels: [], avgPct: 0 },
    stats3: null,                /* 月视图三指标：超日均/最贵一天/零花日 */
    budget: { monthly: 0, used: 0, pct: 0, left: 0 },
    forecast: null,
    trend: [],
    /* 1.2.0：待办回顾改为「本周期计划」口径（原来全量累计，四个 tab 同一个数）。
       scoped = 本周期该做的件数，scopedDone = 其中已办结；total/done 是全量累计小字 */
    todo: { scoped: 0, scopedDone: 0, scopedRate: null, total: 0, done: 0, rate: null },
    todoBuckets: null,           /* 本周期待办分布：日视图为 null（一天没什么可分） */
    /* 1.1.1-F5：攒钱进度（周期无关——罐子不按月清零，与「待办回顾」同口径） */
    saving: { hasAny: false, pct: 0, savedText: "0", targetText: "0", rows: [] }
  },

  onLoad: function () {
    var n = new Date();
    this._sy = n.getFullYear(); this._sm = n.getMonth();   /* W3/P3-7：月视图月份导航 */
    this.offChange = Store.onChange(this.load.bind(this));
  },
  onUnload: function () { if (this.offChange) this.offChange(); },

  /* v1.0.1：分享入口——转发给朋友 + 朋友圈，path 落本页 */
  onShareAppMessage: function () { return Share.message("stats"); },
  onShareTimeline: function () { return Share.timeline("stats"); },

  onShow: function () {
    Theme.apply(this);
    if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });   /* 自查意见 P2-1：朋友圈菜单声明 */
    this.setData({ iconSkin: IconSkin.pageClass() });   // 图库切了皮肤，回到本页要重新挂 class
    this.load();
  },

  /* 习惯回顾（1.2.0 改为区间口径）：原来的 loadHabits 固定算「本月」，
     日/周/月/年四个 tab 数字一模一样——用户 10-28 直接点出来的问题。
     现在窗口跟着统计周期走，判定逻辑仍是 habitslib 那一套（不新写算法）。
     保留方法名：习惯数据并入 _compute 后，老调用点不会因为找不到函数而静默失败。 */
  loadHabits: function () {
    var self = this;
    var period = this.data.period || "month";
    var base = this._base || new Date();
    var rg = StatsLib.periodRange(period, base);
    /* _all 还没就绪（单独调 loadHabits 的场景，如测试或首屏竞态）时自己拉一次，
       不能拿空数组算出「没有习惯」——那会让卡片闪一下消失。 */
    if (this._all) {
      this.setData({ habit: this._habitOf(rg.from, rg.to, new Date()) });
      return;
    }
    Store.listEvents().then(function (list) {
      self._all = list;
      self.setData({ habit: self._habitOf(rg.from, rg.to, new Date()) });
    }).catch(function () {
      self.setData({ habit: { hasAny: false, checkins: 0, rate: 0, maxStreak: 0, dueDays: 0, doneDays: 0, bestName: "" } });
    });
  },

  _habitOf: function (from, to, now) {
    var list = (this._all || []).filter(function (e) { return e && e.type === "habit"; });
    return Habits.rangeStats(list, from, to, now);
  },

  load: function () {
    var self = this;
    Store.listEvents().then(function (list) {
      self._all = list;
      self.compute();    });
  },

  onPeriod: function (e) {
    var p = e.currentTarget.dataset.p;
    if (!p) return;
    /* 同周期也重算一次（2026-10-26）：上一次若中途异常，点同一个 tab 原本
       直接 return、什么都不做，等于没有自救入口。纯内存聚合，重算很便宜。 */
    if (p !== this.data.period) this.setData({ period: p, fallbackLabel: "", selCat: 0 });
    this.compute();
  },

  /* W3/P3-7（用户视角报告）：周期=月时补月份左右箭头，与记账页共用 _vy/_vm 口径
     （取数窗口同 store 分月桶：近 12 个月 ~ 下月，越界如实拦截） */
  onStatMonthPrev: function () { this._statStepMonth(-1); },
  onStatMonthNext: function () { this._statStepMonth(1); },
  _statStepMonth: function (d) {
    if (this.data.period !== "month") return;
    var m = this._sm + d, y = this._sy;
    if (m < 0) { m = 11; y--; } else if (m > 11) { m = 0; y++; }
    var now = new Date();
    var rel = (y - now.getFullYear()) * 12 + (m - now.getMonth());
    if (rel < -12 || rel > 1) { wx.showToast({ title: "只能查看近 12 个月至下月", icon: "none" }); return; }
    this._sy = y; this._sm = m;
    this.compute();
  },

  /* 计算入口（2026-10-26）：整段包 try/catch。
     _compute 里任何一处抛异常，后面的 setData 就不会执行，视图层会停在
     「上一次」的渲染结果——用户看到的就是"选项卡亮着月、数据却是年"。
     这种状态既难查也吓人，所以宁可摆一句明确的「统计算错了」，
     也不能把上一屏的旧数字留着骗人。 */
  compute: function () {
    try {
      this._compute();
      if (this.data.calcError) this.setData({ calcError: false });
    } catch (e) {
      console.error("[stats] 统计计算失败：", e);
      /* 标题/环比文案也要按当前选项卡重置——否则会出现「选项卡亮着月、
         标题还写着今年」这种自相矛盾的画面（正是用户这次截图的样子）。 */
      var m2 = PERIOD_META[this.data.period] || PERIOD_META.month;
      this.setData({
        calcError: true,
        empty: true,
        lastRecText: "",
        periodLabel: m2.label,
        prevLabel: m2.prevLabel,
        fallbackLabel: "",
        expense: 0, income: 0, balance: 0, diffPct: null,
        avgExpenseText: "", avgIncomeText: "", reportRows: [],
        byCat: [], donutStyle: "", donutAmt: "¥0", donutAmtCls: "dc-s1",
        byCatIncomeView: [], donutStyleIncome: "", selCat: 0,
        trend: [], forecast: null, stats3: null,
        todo: { scoped: 0, scopedDone: 0, scopedRate: null, total: 0, done: 0, rate: null },
        todoBuckets: null,
        chart: { show: false, cells: [], labels: [], avgPct: 0 }
      });
    }
  },

  /* 出错后的自救：点空态卡片重试 */
  onRetry: function () {
    if (!this.data.calcError) return;
    this.load();
  },

  /* 环形图中心金额：千分位太长就换「万」，再按字数挑字号档位 */
  _donutAmt: function (income, expense, isIncome) {
    var v = isIncome ? income : expense;
    var text = StatsLib.moneyShort(v);
    return { text: text, cls: StatsLib.donutSize(text) };
  },

  _compute: function () {
    var period = this.data.period || "month";
    var meta = PERIOD_META[period] || PERIOD_META.month;
    var now = new Date();
    /* W3/P3-7：月视图取数基準跟月份导航走；其他周期仍以今天为基准。
     W3b/P3-A①：手动导航到非当月时禁用空月回退（如实显示该月 0），回退仅保留「本月」默认视图 */
    var navMonth = period === "month" && (this._sy !== now.getFullYear() || this._sm !== now.getMonth());
    var base = navMonth ? new Date(this._sy, this._sm, 1) : now;
    this._base = base;   /* 深链取周期范围要用（翻月后「去记账」得跟着翻） */
    /* W-9 公共改造包：预算口径统一——ledger 写入 "budget"{monthly,byCategory}，
       历史遗留 "monthlyBudget" 兜底（stats/morning 此前只读后者，用户在记账页设的预算统计页看不到） */
    var bset = Store.getSetting("budget", null);
    var budget = parseFloat(bset && bset.monthly ? bset.monthly : Store.getSetting("monthlyBudget", CONFIG.defaultMonthlyBudget || 0)) || 0;
    var vm = StatsLib.summarize(this._all || [], period, base, budget,
      { noFallback: navMonth, realNow: now });   /* W3b/P3-A①：真实今天传给库，高亮/日均/预测跟真实月走 */
    var hasData = vm.expense > 0 || vm.income > 0 || vm.byCat.length > 0;
    this._vm = vm;
    /* 空态解释（2026-10-26）：用户在日/周看到「暂无收支数据」以为是 bug，
       其实是这天/这周真的没记账（导入的账单截止在上个月 10-03）。
       把最近一笔的日期直接说出来，比让人自己猜好。 */
    var lastRecText = "";
    if (!hasData) {
      var lastTs = 0;
      (this._all || []).forEach(function (e) {
        if (e.type !== "expense" && e.type !== "income") return;
        var t = Number(e.ts);
        if (isFinite(t) && t > lastTs) lastTs = t;
      });
      if (lastTs > 0) {
        var ld = new Date(lastTs);
        lastRecText = "最近一笔记账是 " + (ld.getMonth() + 1) + "月" + ld.getDate() + "日";
      }
    }
    /* 日均支出/日均收入（仅月视图，小小账本口径：当期合计 / 已过天数） */
    var avgExpenseText = "";
    var avgIncomeText = "";
    if (vm.dist && period === "month") {
      var passed = vm.dist.todayIdx >= 0 ? vm.dist.todayIdx + 1 : (vm.dist.cells ? vm.dist.cells.length : 0);
      if (vm.dist.avgExpense > 0) avgExpenseText = "¥" + vm.dist.avgExpense;
      /* 2026-10-30 真机 V1.1 A-03：日均收入公式多乘了 100。
         原式 `income * 100 / passed * 100`，5000 元 / 30 天 算出 16666.67（正确值 166.67）。
         支出侧走的是 dist.avgExpense（statslib 里算好的），所以只有收入这一侧错。 */
      if (passed > 0 && vm.income > 0) avgIncomeText = "¥" + Math.round(vm.income / passed * 100) / 100;
    }
    /* W-9 公共改造包：逐日报表（日期 × 支出/收入/结余，最新在前；对标参考5）
     1.1.2：每行带完整日期，才能点进那一天的流水——原来只有「10月3日」这种展示串，
     想进明细得自己回记账页翻月历。 */
    var reportRows = [];
    if (vm.dist && vm.dist.cells && vm.dist.labels && period === "month" && !vm.fallbackLabel) {
      var mon = base.getMonth() + 1;
      for (var i = vm.dist.cells.length - 1; i >= 0; i--) {
        var c = vm.dist.cells[i];
        if (c.expense <= 0 && c.income <= 0) continue;   /* 只列有发生的日子 */
        reportRows.push({
          label: mon + "月" + (i + 1) + "日",
          date: base.getFullYear() + "-" + p2n(mon) + "-" + p2n(i + 1),
          expense: c.expense, income: c.income, balance: c.balance
        });
      }
    }
    var review = StatsLib.todoPeriod(this._all, period, base, now);
    var todoBuckets = StatsLib.todoBuckets(this._all, period, base, now);
    /* 习惯回顾：窗口跟周期走（1.2.0）。原来固定「本月」，四个 tab 同一个数 */
    var hrg = StatsLib.periodRange(period, base);
    var habitView = this._habitOf(hrg.from, hrg.to, now);
    var dm = this._donutAmt(vm.income, vm.expense, this.data.pieMode === "income");
    /* 1.1.1-F5：攒钱进度。用全量事件算 saved（evId 失效的流水要能被剔除，
       否则删了账目罐里还挂着钱）。没有目标时不渲染整块 */
    var sv = S.summarize(this._all || []);
    var savingView = {
      hasAny: sv.count > 0,
      pct: Math.min(100, sv.pct),
      savedText: money(sv.totalSaved),
      targetText: money(sv.totalTarget),
      rows: sv.rows.map(function (r) {
        return {
          id: r.id, name: r.name, color: r.color,
          pct: Math.min(100, r.pct), done: r.done,
          savedText: money(r.saved), targetText: money(r.target),
          daysText: dayText(r.daysLeft)
        };
      })
    };
    /* 1.2.0 二次回归 BUG-08（2026-10-29）：本月没有数据时，钱的部分会自动回退到最近有数据的月份，
     但标签还写「本月」——页面上「本月支出 ¥77」其实是 9 月的，用户会直接读错。
     这里分出两个标签：
       periodLabel —— 导航用，表示「你现在选中的是哪个月」，不能跟着数据跑；
       dataLabel   —— 正文用，表示「下面这些数属于哪个月」，回退时用回退月份。
     待办 / 习惯两块不走回退（它们按选中的周期算），所以仍用 periodLabel。 */
    var dataLabel = vm.fallbackLabel || ((period === "month" && base !== now) ? (base.getMonth() + 1) + "月" : meta.label);
    var prevLabelText = meta.prevLabel;
    if (vm.fallbackLabel) {
      /* 环比也跟着回退月份走：显示「8月 ↑12%」而不是「上月 ↑12%」 */
      var fmN = parseInt(vm.fallbackLabel, 10);
      if (fmN >= 1) prevLabelText = (fmN === 1 ? 12 : fmN - 1) + "月";
    }
    this.setData({
      periodLabel: (period === "month" && base !== now) ? (base.getMonth() + 1) + "月" : meta.label,
      dataLabel: dataLabel,
      prevLabel: prevLabelText,
      fallbackLabel: vm.fallbackLabel,
      empty: !hasData,
      lastRecText: lastRecText,
      calcError: false,
      expense: vm.expense,
      income: vm.income,
      balance: vm.balance,
      diffPct: vm.diffPct,
      avgExpenseText: avgExpenseText,
      avgIncomeText: avgIncomeText,
      reportRows: reportRows,
      /* 2026-10-30 真机 V1.1 A-01/A-02：这里原来无条件写支出侧。
         停在「收入」tab 时任何一次 load（新增、删除、切周期、onChange 刷新）
         都会把 byCat 打回支出分类——用户看到的就是「图表变回支出的 / 占比是餐饮」。
         现在按当前 pieMode 写，视图只由 statslib 的同一份结果派生。 */
      byCat: this.data.pieMode === "income" ? (vm.byCatIncomeView || []) : (vm.byCat || []),
      donutStyle: this.data.pieMode === "income" ? (vm.donutStyleIncome || "") : (vm.donutStyle || ""),
      donutAmt: dm.text,
      donutAmtCls: dm.cls,
      byCatIncomeView: vm.byCatIncomeView || [],
      donutStyleIncome: vm.donutStyleIncome || "",
      selCat: this.data.selCat < vm.byCat.length ? this.data.selCat : 0,
      budget: vm.budget,
      forecast: vm.forecast,
      trend: vm.trend,
      todo: review,
      todoBuckets: todoBuckets,
      habit: habitView,
      saving: savingView
    });
    this.buildChart();
  },

  /* ---------- 每日柱状图（支出/收入/结余可切；日视图无分布则隐藏） ---------- */

  onChartMode: function (e) {
    var m = e.currentTarget.dataset.m;
    if (!m || m === this.data.chartMode) return;
    this.setData({ chartMode: m });
    this.buildChart();
  },
  /* W19-R5-c：支出构成/近6月趋势的 收入↔支出 切换 */
  onPieMode: function (e) {
    var m = e.currentTarget.dataset.m;
    if (!m || m === this.data.pieMode) return;
    var isI = m === "income";
    /* 2026-10-30 真机 V1.1 A-01/A-02：原来用 this._byCatE / this._donutE 缓存「另一侧」，
       而 `x = x || y` 一旦缓存到非空值就再也不会更新——删掉一笔支出再切回来，
       看到的还是那笔已删除的支出；切换次数多了就成了「要切好几下才对」。
       现在直接从最近一次 load 的结果 this._vm 取，不再自建一份缓存。 */
    var vm = this._vm || {};
    var dm = this._donutAmt(vm.income || 0, vm.expense || 0, isI);
    this.setData({
      pieMode: m, selCat: 0,
      donutAmt: dm.text, donutAmtCls: dm.cls,
      byCat: (isI ? vm.byCatIncomeView : vm.byCat) || [],
      donutStyle: (isI ? vm.donutStyleIncome : vm.donutStyle) || ""
    });
  },
  onTrendMode: function (e) {
    var m = e.currentTarget.dataset.m;
    if (!m || m === this.data.trendMode) return;
    this.setData({ trendMode: m });
  },

  buildChart: function () {
    var vm = this._vm;
    var dist = vm && vm.dist;
    if (!dist) { this.setData({ chart: { show: false, cells: [], labels: [], avgPct: 0 }, stats3: null }); return; }
    var mode = this.data.chartMode || "expense";
    var cells = dist.cells, n = cells.length;
    var maxV = 0, i, v;
    for (i = 0; i < n; i++) {
      v = cells[i][mode];
      if (v > maxV) maxV = v;
    }
    var view = [];
    for (i = 0; i < n; i++) {
      v = cells[i][mode];
      var hot = mode === "expense" && dist.avgExpense > 0 && v > dist.avgExpense;
      view.push({
        idx: i,
        pctH: maxV > 0 ? Math.max(v > 0 ? 4 : 0, Math.round(v * 100 / maxV)) : 0,
        hot: hot,
        today: i === dist.todayIdx,
        future: dist.todayIdx >= 0 && i > dist.todayIdx
      });
    }
    /* 日均参考线位置（仅支出模式） */
    var avgPct = (mode === "expense" && maxV > 0 && dist.avgExpense > 0)
      ? Math.max(2, Math.min(98, Math.round(dist.avgExpense * 100 / maxV))) : 0;
    /* 月视图三指标（超日均=支出口径，与图表模式解耦：dist.hotDays 恒为支出侧统计，
     切收入/结余后不得归零；柱上红色高亮仍仅支出模式渲染） */
    var stats3 = null;
    if (this.data.period === "month" && dist.topDay) {
      stats3 = {
        hotDays: dist.hotDays,
        topDayText: dist.topDay.amount > 0 ? dist.topDay.label + " · ¥" + dist.topDay.amount : "—",
        zeroDays: dist.zeroDays
      };
    }
    this.setData({
      chart: { show: true, cells: view, labels: dist.labels, avgPct: avgPct, avgText: dist.avgExpense > 0 ? String(dist.avgExpense) : "" },
      stats3: stats3
    });
  },

  /* ---------- 环形图图例联动：点分类看明细 ---------- */

  onCatTap: function (e) {
    var i = parseInt(e.currentTarget.dataset.i, 10);
    if (isNaN(i) || i < 0 || i >= this.data.byCat.length) return;
    this.setData({ selCat: i });
  },

  /* 1.1.2-P1：当前统计周期的起止日期。
   深链必须带它——否则从「今年」点进去落到记账页永远只有本月，
   用户会以为「点了没反应」。periodRange 是 statslib 的纯函数，与页面口径同源。 */
  _periodDateRange: function () {
    var period = this.data.period || "month";
    var base = this._base || new Date();
    var rg = StatsLib.periodRange(period, base);
    var f = new Date(rg.from);
    var t = new Date(rg.to - 86400000);   /* 区间右开，回推一天才是「最后一天」 */
    return { from: p2n(f.getFullYear()) + "-" + p2n(f.getMonth() + 1) + "-" + p2n(f.getDate()),
             to: p2n(t.getFullYear()) + "-" + p2n(t.getMonth() + 1) + "-" + p2n(t.getDate()) };
  },

  /* 回记账页调整预算（带上当前周期，落地看到的就是刚才统计的那批账） */
  goLedger: function () {
    var rg = this._periodDateRange();
    wx.navigateTo({ url: "/pages/ledger/ledger?from=" + rg.from + "&to=" + rg.to });
  },

  /* 分类构成 → 这类账的明细。原来点一下只在本页换选中态，
   想知道「餐饮这 1200 都吃了什么」没有出口。 */
  goCatDetail: function () {
    var c = this.data.byCat[this.data.selCat];
    if (!c) return;
    var rg = this._periodDateRange();
    wx.navigateTo({
      url: "/pages/ledger/ledger?cat=" + encodeURIComponent(c.name) + "&from=" + rg.from + "&to=" + rg.to
    });
  },

  /* 待办回顾 → 全部待办（与攒钱卡对称：能看数字就该能看明细） */
  goTasks: function () { wx.navigateTo({ url: "/pages/tasks/tasks?seg=all" }); },

  /* 逐日报表某一行 → 那一天的流水。日期校验不过就不跳，免得进到一张筛空的页 */
  goDayDetail: function (e) {
    var d = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.date) || "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) return;
    wx.navigateTo({ url: "/pages/ledger/ledger?date=" + d });
  },

  /* 习惯回顾 → 习惯页 */
  goHabits: function () { wx.navigateTo({ url: "/pages/habits/habits" }); },

  /* 1.1.2（用户 10-28）：攒钱进度卡整张可点，直达攒钱页。
   原来只能靠卡底那行小字告诉你「去我的·攒钱看详情」，等于把导航写成说明书。 */
  goSaving: function () { wx.navigateTo({ url: "/pages/saving/saving" }); }
});

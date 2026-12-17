/* 日历页（S4.4，用户需求）：月历 + 点当天看当天账本与任务
 - 月历格子：支出/收入/任务三种标记点
 - 点某天：下方展示当天账单流水（收入/支出合计）+ 当天任务（含循环/长期展开）
 - 周一起始，可切换上/下月
 */
var app = getApp();
var CONFIG = app.globalData.config;
var Store = require("../../utils/store.js");
var CatIcon = require("../../utils/caticon.js");
var Share = require("../../utils/share.js");
var Repeat = require("../../utils/repeat.js");
var IconSkin = require("../../utils/iconskin.js");   /* 图标皮肤：彩绘/线稿，靠根节点 class 切换 */
var Theme = require("../../utils/theme.js");

function pad(n) { return n < 10 ? "0" + n : "" + n; }
function dateKey(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }

var CAT_MAP = {};
(CONFIG.categories.expense || []).concat(CONFIG.categories.income || []).forEach(function (c) { CAT_MAP[c.key] = c; });

Page({
  data: {
    themeClass: Theme.pageClass(),
    iconSkin: "",                   // 图标皮肤作用域 class（line 时由 iconskin 给出 sk-line）
    ymLabel: "",
    weekHead: ["一", "二", "三", "四", "五", "六", "日"],
    weeks: [],
    selKey: "",
    dayIncome: 0,
    dayExpense: 0,
    dayBills: [],
    dayTasks: []
  },

  onLoad: function () {
    var now = new Date();
    this._all = [];
    this.buildMonth(now.getFullYear(), now.getMonth());
    this.selectDay(dateKey(now));
  },

  /* v1.0.1：分享入口——转发给朋友 + 朋友圈，path 落本页 */
  onShareAppMessage: function () { return Share.message("calendar"); },
  onShareTimeline: function () { return Share.timeline("calendar"); },

  onShow: function () {
    Theme.apply(this);
    this.setData({ iconSkin: IconSkin.pageClass() });   // 图库切了皮肤，回到本页要重新挂 class
    if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });   /* 自查意见 P2-1：朋友圈菜单声明与晨记页对齐 */
    var self = this;
    Store.listEvents().then(function (list) {
      self._all = list;
      self.buildMonth(self._y, self._m);
      if (self.data.selKey) self.selectDay(self.data.selKey);
    });
  },

  /* ---------- 月历构建 ---------- */
  buildMonth: function (y, m) {
    this._y = y; this._m = m;
    this.setData({ ymLabel: y + " 年 " + (m + 1) + " 月" });

    var first = new Date(y, m, 1);
    var offset = (first.getDay() + 6) % 7;           /* 周一起始 */
    var daysInMonth = new Date(y, m + 1, 0).getDate();
    var todayKey = dateKey(new Date());

    /* 当月每天的事件标记 */
    var markers = {};                                 /* key -> {e:bool, i:bool, t:bool} */
    var self = this;
    (this._all || []).forEach(function (ev) {
      if (ev.type === "expense" || ev.type === "income") {
        self.mark(markers, ev.date, ev.type === "expense" ? "e" : "i");
      } else if (ev.type === "todo") {
        var isRep = !!(ev.repeat && ev.repeat.type);
        if (isRep && ev.repeat.type !== "interval") {
          for (var d = 1; d <= daysInMonth; d++) {
            var dt = new Date(y, m, d);
            if (!Repeat.inRange(ev, dt)) continue;
            /* P3-1 修正：weekly 补单双周判定，与 selectDay/isDueToday 同口径 */
            if (ev.repeat.type === "weekly" && !Repeat.parityOk(ev, dt)) continue;
            /* W19-R2 修正 G2：monthly 按日号标记（缺则「每月10号」在日历上完全不显示） */
            if (ev.repeat.type === "monthly") {
              if (dt.getDate() === ev.repeat.day) self.mark(markers, dateKey(dt), "t");
              continue;
            }
            if (ev.repeat.type === "daily" || (ev.repeat.days || []).indexOf(dt.getDay()) >= 0) {
              self.mark(markers, dateKey(dt), "t");
            }
          }
        } else if (isRep && ev.repeat.type === "interval") {
          /* P3-2 修正：interval 只在开始日（date，缺省用 from）标记/列出，与 selectDay 同口径；
           滚动提醒的日常出现仍由「今日」面板（isDueToday）承担，不占日历 */
          var an = ev.date || ev.from || "";
          if (an && an.indexOf(y + "-" + pad(m + 1)) === 0) {
            var ap = an.split("-");
            if (Repeat.inRange(ev, new Date(+ap[0], +ap[1] - 1, +ap[2]))) self.mark(markers, an, "t");
          }
        } else if (!isRep) {
          var keys = {};
          if (ev.date) keys[ev.date] = 1;
          if (ev.dueTs) keys[dateKey(new Date(ev.dueTs))] = 1;
          if (ev.from) {                              /* 长期任务：范围内每天标记 */
            for (var d2 = 1; d2 <= daysInMonth; d2++) {
              var k2 = y + "-" + pad(m + 1) + "-" + pad(d2);
              if (Repeat.inRange(ev, new Date(y, m, d2))) self.mark(markers, k2, "t");
            }
          } else {
            for (var k in keys) self.mark(markers, k, "t");
          }
        }
      }
    });

    var cells = [];
    var i, d2;
    for (i = 0; i < offset; i++) cells.push({ blank: true });
    for (d2 = 1; d2 <= daysInMonth; d2++) {
      var key = y + "-" + pad(m + 1) + "-" + pad(d2);
      var mk = markers[key] || {};
      cells.push({
        key: key, day: d2, inMonth: true,
        isToday: key === todayKey,
        hasE: !!mk.e, hasI: !!mk.i, hasT: !!mk.t
      });
    }
    while (cells.length % 7 !== 0) cells.push({ blank: true });
    var weeks = [];
    for (i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    this.setData({ weeks: weeks });
  },

  mark: function (markers, key, tag) {
    if (!key || key.indexOf(this._y + "-" + pad(this._m + 1)) !== 0) return;
    markers[key] = markers[key] || {};
    markers[key][tag] = true;
  },

  onPrevMonth: function () {
    var y = this._y, m = this._m - 1;
    if (m < 0) { m = 11; y--; }
    this.buildMonth(y, m);
    this.setData({ selKey: "", dayBills: [], dayTasks: [], dayIncome: 0, dayExpense: 0 });
  },
  onNextMonth: function () {
    var y = this._y, m = this._m + 1;
    if (m > 11) { m = 0; y++; }
    this.buildMonth(y, m);
    this.setData({ selKey: "", dayBills: [], dayTasks: [], dayIncome: 0, dayExpense: 0 });
  },

  /* ---------- 点某天：当天账本 + 任务 ---------- */
  onDayTap: function (e) {
    var key = e.currentTarget.dataset.key;
    if (key) this.selectDay(key);
  },

  selectDay: function (key) {
    /* 内部方法（WXML 不绑 bindtap），但名字不带下划线，全量扫描器会拿假 event 调它。
     加一行类型闸门：既挡住工具噪音，也防以后有人误绑到 bindtap 上传进 event 对象。 */
    if (typeof key !== "string" || !key) return;
    var self = this;
    /* iOS 不认 "2026-11-01 12:00:00" 这种带空格的格式（得到 Invalid Date，
    *于是 getDay() 是 NaN、当天收支与待办全部归零）。tasks.js 的 dateFromKey
    *是同一口径；这里手工拆，两个平台结果一致。真机环境实测报过这条警告。 */
    var kp = String(key).split("-");
    var dt = kp.length === 3
      ? new Date(+kp[0], (+kp[1] || 1) - 1, +kp[2] || 1, 12, 0, 0)
      : new Date();
    var dow = dt.getDay();
    var income = 0, expense = 0;
    var bills = [];
    var tasks = [];

    (this._all || []).forEach(function (ev) {
      if (ev.type === "expense" || ev.type === "income") {
        if (ev.date !== key) return;
        var cat = CAT_MAP[ev.category] || {};
        bills.push({
          id: ev.id, icon: cat.icon || "💸", ic: cat.ic || CatIcon.icOf({ name: cat.name }), name: cat.name || "其他",
          text: ev.text || ev.raw, amount: ev.amount,
          income: ev.type === "income"
        });
        if (ev.type === "income") income += ev.amount || 0; else expense += ev.amount || 0;
        return;
      }
      if (ev.type !== "todo") return;
      var isRep = !!(ev.repeat && ev.repeat.type);
      var hit = false;
      if (isRep && ev.repeat.type === "weekly") {
        hit = (ev.repeat.days || []).indexOf(dow) >= 0 && Repeat.inRange(ev, dt) && Repeat.parityOk(ev, dt);
      } else if (isRep && ev.repeat.type === "daily") {
        hit = Repeat.inRange(ev, dt);
      } else if (isRep && ev.repeat.type === "interval") {
        /* P3-2 修正：与月历同口径——只在开始日（date，缺省用 from）列出 */
        var anchor = ev.date || ev.from || "";
        hit = !!anchor && Repeat.inRange(ev, dt) && key === anchor;
      } else if (ev.from || ev.to) {
        hit = Repeat.inRange(ev, dt);
      } else {
        hit = ev.date === key || (ev.dueTs && dateKey(new Date(ev.dueTs)) === key);
      }
      if (!hit) return;
      var done = isRep ? Repeat.isDoneToday(ev, dt) : !!ev.done;
      tasks.push({
        id: ev.id, text: ev.text || ev.raw,
        sub: Repeat.describe(ev) + (ev.start ? " · " + ev.start + (ev.end ? "~" + ev.end : "") : ""),
        done: done, repeat: isRep
      });
    });

    bills.sort(function (a, b) { return (b.amount || 0) - (a.amount || 0); });
    this.setData({
      selKey: key,
      selLabel: key.slice(5).replace("-", " 月 ") + " 日",
      dayIncome: Math.round(income * 100) / 100,
      dayExpense: Math.round(expense * 100) / 100,
      dayBills: bills,
      dayTasks: tasks
    });
  },

  /* 删账单（长按） */
  onBillDelete: function (e) {
    var self = this;
    var id = e.currentTarget.dataset.id;
    wx.showModal({
      title: "删除账单",
      content: "确定删除这笔账单吗？",
      success: function (r) {
        if (!r.confirm) return;
        Store.deleteEvent(id).then(function () {
          self.onShow();
          self.selectDay(self.data.selKey);
        });
      }
    });
  },

  /* 1.1.2-P1：日历只能看，点某天落不到账目——想知道「这天到底买了什么」得自己回记账页翻。
   带 date 进记账页，那边按单日筛并显示「10 月 12 日」的筛选条。 */
  goDayLedger: function () {
    var key = this.data.selKey;
    if (!key) return;
    wx.navigateTo({ url: "/pages/ledger/ledger?date=" + key });
  }
});

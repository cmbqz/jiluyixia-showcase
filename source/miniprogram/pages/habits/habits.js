/* 习惯打卡页（改版3）：习惯列表 + 连击 + 今日打卡态 + 30 天热力 + 统计
 2026-10-25 版本A：计算口径与打卡动作在 utils/habitslib.js（首页卡片/待办页/本页同源）。
 2026-10-25 晚：用户要求本页能"查看/新增/修改/删除"——原来只能看和打卡。
   卡片右上角「⋯」→ 编辑设置 / 撤销今日打卡 / 删除；编辑弹层里含补卡。
   所有写操作仍走 habitslib，页面只负责交互——避免同一套规则在两处各写一遍。
 */
var Store = require("../../utils/store.js");
var Habits = require("../../utils/habitslib.js");
var Share = require("../../utils/share.js");
var Theme = require("../../utils/theme.js");

/* 频率预设已挪到 utils/habitslib.js（PRESETS + pickRule）——
 待办页的「习惯」段也要改频率，两处各存一份必然漂移。 */

function todayStr() {
  var d = new Date();
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

Page({
  data: {
    themeClass: Theme.pageClass(),
    habits: [], todayCount: 0, hasAny: false, habitInput: "",
    /* 编辑弹层（2026-10-25 增删改查） */
    editing: false,
    eName: "", eOrig: "",
    eRule: { type: "daily" }, eFreqLabel: "每天",
    eStart: "", eGoal: "", eNote: "", eBackfill: ""
  },

  /* 弹层内点击不穿透到遮罩 */
  noop: function () { },

  onShow: function () {
    Theme.apply(this);
    /* v1.1.1 收尾：此前 habits 是唯一没有分享入口的页面（v1.0.1 六页扩面时漏下） */
    if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });
    this.load();
  },
  onShareAppMessage: function () { return Share.message("habits"); },
  onShareTimeline: function () { return Share.timeline("habits"); },

  load: function () {
    var self = this;
    Store.listEvents({ type: "habit" }).then(function (events) {
      var r = Habits.build(events);
      self.setData({ habits: r.list, hasAny: r.hasAny, todayCount: r.todayCount });
    }).catch(function () {
      self.setData({ habits: [], hasAny: false, todayCount: 0 });   /* 防御性收口 */
    });
  },

  onCheckin: function (e) {
    var self = this;
    var name = e.currentTarget.dataset.name;
    var h = (this.data.habits || []).filter(function (x) { return x.name === name; })[0];
    /* 1.2.0 审计 B11（2026-10-29）：每周二、四的习惯在非计划日点打卡，
       原来直接静默加一条记录，用户不知道自己打了计划外的一天。
       允许打（临时加练是真实需求），但必须说清楚。 */
    if (h && h.dueToday === false) {
      wx.showModal({
        title: "今天不是「" + name + "」的计划日",
        content: "这条习惯的频率是「" + (h.freqLabel || "每天") + "」。仍要记一次今天的打卡吗？",
        confirmText: "仍然打卡",
        success: function (m) {
          if (m.confirm) Habits.checkin(name).then(function () { self.load(); });
        }
      });
      return;
    }
    Habits.checkin(name).then(function () { self.load(); });
  },

  /* 新建习惯（用户 10-25）：整句拆成 名称/频率/备注 */
  onHabitInput: function (e) { this.setData({ habitInput: e.detail.value }); },

  onHabitAdd: function () {
    var self = this;
    var raw = String(this.data.habitInput || "").trim();
    var p = Habits.parseHabitText(raw);
    var name = String(p.name || "").trim().slice(0, 10);
    if (!name) { wx.showToast({ title: "先写个习惯名", icon: "none" }); return; }
    /* 用户 B6：只建习惯、不自动打卡；同名不重复建 */
    var exists = (this.data.habits || []).some(function (x) { return x.name === name; });
    if (exists) { wx.showToast({ title: "已经有「" + name + "」了", icon: "none" }); return; }
    Habits.saveHabit(name, { type: p.rule.type, days: p.rule.days, n: p.rule.n, note: p.note || "" }, true).then(function () {
      self.setData({ habitInput: "" });
      self.load();
      wx.showToast({ title: "已添加「" + name + "」，今天还没打卡", icon: "none" });
    });
  },

  /* 改频率：点「每天 ›」直接改（快捷入口，保留下拉选择） */
  onFreq: function (e) {
    var self = this;
    Habits.pickRule(e.currentTarget.dataset.name, function () { self.load(); });
  },

  /* ---------- 卡片右上「⋯」：改 / 撤销 / 删 ---------- */
  onMore: function (e) {
    var name = e.currentTarget.dataset.name;
    var self = this;
    var h = (this.data.habits || []).filter(function (x) { return x.name === name; })[0];
    var doneToday = !!(h && h.todayDone);

    wx.showActionSheet({
      itemList: ["编辑设置", doneToday ? "撤销今日打卡" : "撤销今日打卡（今天未打卡）", "删除这个习惯"],
      success: function (res) {
        if (res.tapIndex === 0) self.openEdit(name);
        else if (res.tapIndex === 1) {
          if (!doneToday) { wx.showToast({ title: "今天还没打卡", icon: "none" }); return; }
          self.confirmUndo(name, todayStr());
        } else if (res.tapIndex === 2) self.confirmDelete(name);
      },
      fail: function () { /* 用户取消 */ }
    });
  },

  /* ---------- 编辑弹层 ---------- */
  openEdit: function (name) {
    var h = (this.data.habits || []).filter(function (x) { return x.name === name; })[0];
    if (!h) return;
    this.setData({
      editing: true, eOrig: name, eName: name,
      eRule: h.rule || { type: "daily" }, eFreqLabel: h.freqLabel || "每天",
      eStart: h.start || "", eGoal: h.goal ? String(h.goal) : "", eNote: h.note || "",
      eBackfill: ""
    });
  },
  closeEdit: function () { this.setData({ editing: false }); },

  onEFreq: function () {
    var self = this;
    var cur = Habits.freqLabel(this.data.eRule);
    var labels = Habits.PRESETS.map(function (p) {
      return Habits.freqLabel(p.rule) === cur ? p.label + "（当前）" : p.label;
    });
    wx.showActionSheet({
      itemList: labels,
      success: function (res) {
        var pick = Habits.PRESETS[res.tapIndex];
        if (!pick) return;
        self.setData({ eRule: pick.rule, eFreqLabel: Habits.freqLabel(pick.rule) });
      },
      fail: function () { }
    });
  },
  onEStart: function (e) { this.setData({ eStart: e.detail.value }); },
  onEGoal: function (e) { this.setData({ eGoal: e.detail.value }); },
  onENote: function (e) { this.setData({ eNote: e.detail.value }); },

  onSaveEdit: function () {
    var self = this;
    var rule = this.data.eRule || { type: "daily" };
    Habits.saveHabit(this.data.eOrig, {
      type: rule.type || "daily", days: rule.days, n: rule.n,
      start: this.data.eStart || "",
      goal: parseInt(this.data.eGoal, 10) || 0,
      note: String(this.data.eNote || "").trim()
    }).then(function () {
      wx.showToast({ title: "已保存", icon: "none" });
      self.setData({ editing: false });
      self.load();
    });
  },

  /* 补卡：选一天即补。同一天已有记录会被 checkinOn 挡掉，不会刷虚高。
   1.2.0 审计 B15：补卡不计修为（防批量补 30 天刷分），文案如实说明——
   原来只提示「已补 X」，用户会以为和当日打卡一样有奖励。 */
  onBackfill: function (e) {
    var self = this;
    var day = e.detail.value;
    this.setData({ eBackfill: day });
    Habits.checkinOn(this.data.eOrig, day).then(function (ok) {
      wx.showToast({ title: ok ? "已补 " + day + "（补卡不计修为）" : "这天已经打过卡了", icon: "none" });
      if (ok) self.load();
    });
  },

  /* 撤销今日打卡：软删当天记录（回收站 7 天可恢复） */
  confirmUndo: function (name, day) {
    var self = this;
    wx.showModal({
      title: "撤销今天的打卡",
      content: "「" + name + "」今天这条记录会被移除，连击与热力图会跟着变。记录进回收站，7 天内可恢复。",
      confirmText: "撤销",
      confirmColor: "#E15D6E",
      success: function (m) {
        if (!m.confirm) return;
        Habits.removeCheckin(name, day).then(function (n) {
          wx.showToast({ title: n ? "已撤销" : "没有可撤销的记录", icon: "none" });
          self.load();
        });
      }
    });
  },

  confirmDelete: function (name) {
    var self = this;
    wx.showModal({
      title: "删除习惯「" + name + "」",
      content: "会一并移除它的打卡记录和派生的待办。记录进回收站，7 天内可恢复。",
      confirmText: "删除",
      confirmColor: "#E15D6E",
      success: function (m) {
        if (!m.confirm) return;
        Habits.removeHabit(name).then(function () {
          wx.showToast({ title: "已删除", icon: "none" });
          self.setData({ editing: false });
          self.load();
        });
      }
    });
  },

  /* 点热力格看那天的明细（查） */
  onCellTap: function (e) {
    var d = e.currentTarget.dataset;
    if (!d.on) { wx.showToast({ title: d.md + " 没有打卡", icon: "none" }); return; }
    wx.showToast({ title: d.md + " 已打卡" + (d.note ? "｜" + d.note : ""), icon: "none" });
  }
});

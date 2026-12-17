/* 回收站（改版3）：7 天内软删除记录的集中管理
 - 恢复：Store.restoreEvent（id 未命中 reject，已 catch 兜底）
 - 彻底删除：Store.purgeEvent（物理移除，二次确认）
 - 超 7 天旧账由 store.listEvents 内部自动清除，此处无需处理
 1.2.0 二次回归补两处联动（2026-10-29）：
   BUG-03 恢复习惯时，把那套频率/目标从事件的 habitMeta 快照里接回来；
   BUG-06 彻底删除时，扣回这条记录当年加过的经验（软删不动、恢复不补分）。
 */
var Store = require("../../utils/store.js");
var Habits = require("../../utils/habitslib.js");
var Gaming = require("../../utils/gaming.js");
var Theme = require("../../utils/theme.js");

var TRASH_MS = 7 * 24 * 3600 * 1000;   /* 与 store.js 同源（7 天） */
var TYPE_LABELS = { expense: "支出", income: "收入", todo: "待办", habit: "打卡", note: "备忘" };

function pad(n) { return n < 10 ? "0" + n : "" + n; }
function fmtTime(ts) {
  var d = new Date(ts);
  return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

Page({
  data: { items: [], count: 0, themeClass: Theme.pageClass() },

  onShow: function () {
    Theme.apply(this); this.load(); },

  load: function () {
    var self = this;
    /* 2026-10-30 真机 V1.1 A-04/A-05：
       A-04 慢——原来 listEvents({includeDeleted:true}) 把**所有历史月份**都读一遍再筛，
            数据存得越久进回收站越慢；改用 Store.listDeleted()，只碰删过东西的月份。
       A-05 乱——原来完全不排序，列表顺序跟着「事件发生时间」走，
            于是一个月前的事今天删了，会排在最下面。排序已收进 Store.listDeleted()。
     这里额外按 id 去重：索引与分片万一不同步，宁可少一条也不重复显示。 */
    Store.listDeleted().then(function (events) {
      var now = Date.now();
      var seen = {};
      var items = [];
      (events || []).forEach(function (e) {
        if (!e || seen[e.id]) return;
        seen[e.id] = 1;
        var left = e.deletedTs ? Math.max(0, Math.ceil((e.deletedTs + TRASH_MS - now) / 86400000)) : 7;
        var isMoney = e.type === "expense" || e.type === "income";
        items.push({
          id: e.id,
          typeLabel: TYPE_LABELS[e.type] || "记录",
          text: e.text || e.raw || "",
          amount: isMoney && e.amount ? e.amount : null,
          isIncome: e.type === "income",
          timeText: fmtTime(e.deletedTs || e.ts),
          leftDays: left,
          /* 习惯记录：恢复时会把频率一起接回来，列表里点明一句 */
          hasMeta: !!(e.habitMeta && e.habitMeta.name)
        });
      });
      self.setData({ items: items, count: items.length });
    }).catch(function () {
      self.setData({ items: [], count: 0 });   /* 防御性收口 */
    });
  },

  /* 恢复到原位置（事件流原样找回）。
   习惯记录额外把频率/目标接回来——原来只回打卡记录，习惯变回「每天」（BUG-03）。 */
  onRestore: function (e) {
    var id = e.currentTarget.dataset.id;
    var self = this;
    Store.restoreEvent(id).then(function (ev) {
      return Habits.rehydrateOf(ev).then(function (rehydrated) {
        wx.showToast({
          title: rehydrated ? "已恢复（频率一起回来了）" : "已恢复",
          icon: "none"
        });
        self.load();
      });
    }).catch(function () {
      wx.showToast({ title: "该记录已不存在，无法恢复", icon: "none" });
      self.load();
    });
  },

  /* 彻底删除（物理移除，不可恢复）：二次确认 */
  onPurge: function (e) {
    var id = e.currentTarget.dataset.id;
    var self = this;
    wx.showModal({
      title: "彻底删除",
      content: "彻底删除后无法恢复，确定？",
      confirmColor: "#E15D6E",
      success: function (res) {
        if (!res.confirm) return;
        /* 先取事件（purge 之后就读不到了），再删，最后扣经验 */
        var ev = null;
        try { ev = Store.getEvent(id); } catch (err) { ev = null; }
        Store.purgeEvent(id).then(function () {
          var back = 0;
          /* 1.2.0 二次回归 BUG-06：彻底删除扣回这条记录的经验。
           软删（下面 7 天内还能恢复）不扣，所以「删了又恢复」不会让分数漂移；
           只有用户明确点了「彻底删除」才扣——那是真的不要这条了。 */
          if (ev) {
            try {
              back = Gaming.expOfEvent(ev);
              if (back > 0) Gaming.addExp(-back);
              else back = 0;
            } catch (err2) { back = 0; }
          }
          wx.showToast({
            title: back > 0 ? "已彻底删除（修为 -" + back + "）" : "已彻底删除",
            icon: "none", duration: 2000
          });
          self.load();
        }).catch(function () {
          wx.showToast({ title: "该记录已不存在", icon: "none" });
          self.load();
        });
      }
    });
  }
});

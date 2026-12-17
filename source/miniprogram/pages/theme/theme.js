/* 主题子页（FR-T1）：主题列表 + 选择（未上架主题仅预览） */
var app = getApp();
var CONFIG = app.globalData.config;
var Store = require("../../utils/store.js");
var Theme = require("../../utils/theme.js");

Page({
  data: {
    themeClass: Theme.pageClass(),
    themes: [],
    curKey: "daybreak"
  },

  onShow: function () {
    Theme.apply(this);
    var key = "daybreak";
    try { key = Store.getSetting("theme", "daybreak") || "daybreak"; } catch (e) { key = "daybreak"; }
    this.setData({ themes: CONFIG.themes, curKey: key });
  },

  onThemeTap: function (e) {
    var key = e.currentTarget.dataset.key;
    var self = this;
    var picked = null;
    CONFIG.themes.forEach(function (t) { if (t.key === key) picked = t; });
    if (!picked) return;
    if (!picked.active) {
      wx.showToast({ title: "「" + picked.name + "」制作中，敬请期待", icon: "none" });
      return;
    }
    if (key === this.data.curKey) return;
    Store.setSetting("theme", key);
    this.setData({ curKey: key });
    /* 2026-10-30 星夜观星：换完主题当前页要立刻变。
       Theme.apply 会挂上作用域 class（暗色是 th-night）并联动导航栏/tabBar——
       不联动的话暗色页面顶上会压着一条白导航栏。 */
    try { Theme.apply(this); } catch (e) { /* 老基础库没有导航栏 API 时忽略 */ }
    wx.showToast({ title: "主题已切换为「" + picked.name + "」", icon: "none" });
  }
});

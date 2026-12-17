/* 图库（2026-10-29 用户：「把它在图库里分成两类，让用户自己选择用哪一类，
 默认是前面那个，在设置里面加个图库」；随后：「图库里只让选风格，
 不让单独改某个分类的图标，改分类图标仍然只在记账页的分类管理里」）
 只做两件事：预览两套图标、切换用哪一套。
 下方 179 个图标的格子**没有 bindtap**，是纯展示 —— 这里不能改任何单个图标。
 改「某个分类用哪个图标」全站只有一处：记账页 → 分类管理。
 两处都能改就会互相覆盖，谁也说不清最后一次是谁写的。
 ⚠️ 页面根节点**不加**皮肤 class：
   两张预览卡要同时展示「彩绘」和「线稿」，如果根节点已经是 sk-line，
   「彩绘」那张卡会被外层作用域覆盖成线稿，两张卡看起来一样。
   所以只在下方网格容器上挂当前皮肤，预览卡各自固定。
 */
var CatIcon = require("../../utils/caticon.js");
var IconSkin = require("../../utils/iconskin.js");
var Theme = require("../../utils/theme.js");

Page({
  data: {
    themeClass: Theme.pageClass(),
    skins: IconSkin.SKINS,
    cur: "hand",
    groups: [],
    gk: "food",
    list: [],
    iconSkin: "",
    total: 0
  },

  onShow: function () {
    Theme.apply(this);
    var cur = IconSkin.current();
    var groups = [];
    var total = 0;
    for (var i = 0; i < CatIcon.GROUPS.length; i++) {
      var g = CatIcon.GROUPS[i];
      groups.push({ key: g.key, name: g.name, icon: g.icon, count: g.list.length });
      total += g.list.length;
    }
    var gk = this.data.gk;
    var list = this._listOf(gk);
    this.setData({
      cur: cur,
      groups: groups,
      list: list,
      iconSkin: IconSkin.pageClass(),
      total: total
    });
  },

  _listOf: function (gk) {
    for (var i = 0; i < CatIcon.GROUPS.length; i++) {
      if (CatIcon.GROUPS[i].key === gk) return CatIcon.GROUPS[i].list;
    }
    return CatIcon.GROUPS[0].list;
  },

  onPickSkin: function (e) {
    var k = e.currentTarget.dataset.k;
    if (k === this.data.cur) return;
    var saved = IconSkin.set(k);
    var m = IconSkin.meta(saved);
    this.setData({ cur: saved, iconSkin: IconSkin.pageClass() });
    wx.showToast({ title: "已切换为「" + m.name + "」", icon: "none" });
  },

  onTab: function (e) {
    var gk = e.currentTarget.dataset.k;
    if (gk === this.data.gk) return;
    this.setData({ gk: gk, list: this._listOf(gk) });
  }
});

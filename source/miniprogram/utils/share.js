/* ============================================================
 share.js —— 全站分享唯一入口（2026-10-23 · v1.1.1 收尾）
 为什么要有这个文件：v1.0.1 给 6 个页面补分享时，标题与 path 是逐页手写复制的
 （「记录一夏账本 · ×××」写了 6 遍），改一次文案要改 6 处，漏一处就口径不一致。
 现统一收口到这里：页面只写 Share.message("ledger") 一行。
 为什么不把 wx.showShareMenu 也收进来：自查用例 audit-share-expand D 段按静态
 正则检查「每个页面是否自己调用了 showShareMenu」（官方默认 menus 只含
 shareAppMessage，必须显式声明才出朋友圈入口）。收进来会让该段 7 条全红，
 属于为整洁度牺牲既有护栏，不划算——故菜单声明仍留在各页 onShow。
 用法：
   var Share = require("../../utils/share.js");
   onShareAppMessage: function () { return Share.message("ledger"); },
   onShareTimeline:  function () { return Share.timeline("ledger"); },
   onShareAppMessage: function () { return Share.message("morning", 动态标题); },  // 需覆盖时传第二参
 ============================================================ */

/* 页面 → 分享标题（朋友圈与好友共用同一句，保证两处口径一致） */
var TITLES = {
  home:     "记录一夏账本 · 记账/待办/晨记，一个就够",
  ledger:   "记录一夏账本 · 记一笔只要一秒",
  tasks:    "记录一夏账本 · 待办/提醒不漏事",
  stats:    "记录一夏账本 · 钱花在哪，一眼看清",
  calendar: "记录一夏账本 · 日历看账，一目了然",
  schedule: "记录一夏账本 · 课程表 + 上课提醒",
  habits:   "记录一夏账本 · 打卡养出好习惯",
  morning:  "记录一夏账本 · 晨记"
};

/* 兜底标题：新增页面忘了登记 TITLES 时用它，不留空标题（空标题微信会取小程序名） */
var FALLBACK = "记录一夏账本 · 记账/待办/晨记，一个就够";

function titleOf(page, override) {
  if (override) return String(override);
  return TITLES[page] || FALLBACK;
}

/* 转发给好友：path 必须落到本页（转发出去点开不能白屏） */
function message(page, override) {
  return {
    title: titleOf(page, override),
    path: "/pages/" + page + "/" + page
  };
}

/* 朋友圈：只认 title（官方不支持 path），落点由默认入口承接 */
function timeline(page, override) {
  return { title: titleOf(page, override) };
}

module.exports = {
  TITLES: TITLES,
  titleOf: titleOf,
  message: message,
  timeline: timeline
};

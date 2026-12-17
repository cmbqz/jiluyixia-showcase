/* 主题（2026-10-30 用户：「就这个星夜观星」）
 与图标皮肤同一套机制：**不改类名、不改数据结构**，只在页面根节点挂一个作用域 class，
 由它覆盖 CSS 变量。所有颜色一律走 var(--*)，所以一套作用域就能换掉整页配色。
   daybreak 青空白昼 —— 蓝白亮色，默认。pageClass() 返回空字符串，不需要任何额外规则。
   starlit  星夜观星 —— 暗色星空。pageClass() 返回 "th-night"。
 用法（页面）：
   data: { themeClass: "" }
   onShow: Theme.apply(this)          // 内部已经 setData + 导航栏联动
   WXML 根节点：<view class="page-pad {{themeClass}}">
 注意 page 元素本身的底色：小程序里拿不到 page 元素的 class，所以深色时
 页面根节点必须自带背景并铺满（见 app.wxss 的 .th-night 与其 min-height），
 否则内容不满一屏时会从下面露出亮色底。
 */

var Store = require("./store.js");

var SETTING_KEY = "theme";
var DEFAULT = "daybreak";

var THEMES = [
  { key: "daybreak", name: "青空白昼", desc: "蓝白亮色 · 晨光图纸阵纹", cls: "" },
  { key: "starlit", name: "星夜观星", desc: "暗色星空 · 观星台氛围", cls: "th-night" }
];

/* 深色与浅色的对外观感差异（导航栏、tabBar 要跟着变，否则白底白字看不清） */
var LOOK = {
  "": { front: "#000000", nav: "#F2F6FC", tab: "#FFFFFF", tabBorder: "rgba(30,70,140,0.14)" },
  "th-night": { front: "#ffffff", nav: "#0A1018", tab: "#101927", tabBorder: "rgba(120,165,235,0.18)" }
};

function normalize(v) {
  var s = String(v || "");
  for (var i = 0; i < THEMES.length; i++) {
    if (THEMES[i].key === s) return s;
  }
  return DEFAULT;
}

function current() {
  var v = DEFAULT;
  try { v = Store.getSetting(SETTING_KEY, DEFAULT); } catch (e) { v = DEFAULT; }
  return normalize(v);
}

function classesOf(key) {
  var k = normalize(key);
  for (var i = 0; i < THEMES.length; i++) {
    if (THEMES[i].key === k) return THEMES[i].cls;
  }
  return "";
}

/* 当前主题该挂的 class（空字符串 = 默认亮色，无需规则） */
function pageClass() {
  return classesOf(current());
}

/* 一次性把页面接上主题：setData + 导航栏 + tabBar。
 导航栏/tabBar 是原生控件，样式表管不到，必须用 API 改——
 不联动的话暗色页面顶上会压着一条白导航栏，「星夜」直接破功。 */
function apply(page) {
  var cls = pageClass();
  if (page && page.setData) page.setData({ themeClass: cls });
  var look = LOOK[cls] || LOOK[""];
  if (wx.setNavigationBarColor) {
    try {
      wx.setNavigationBarColor({
        frontColor: look.front,
        backgroundColor: look.nav,
        fail: function () {}
      });
    } catch (e) { /* 某些基础库/非页面上下文会抛，忽略即可 */ }
  }
  if (wx.setTabBarStyle) {
    try {
      wx.setTabBarStyle({
        color: cls ? "#7C8BA3" : "#8593AC",
        selectedColor: cls ? "#4E8CF8" : "#3B7CF6",
        backgroundColor: look.tab,
        borderStyle: cls ? "white" : "black",
        fail: function () {}
      });
    } catch (e) {}
  }
  /* 下拉回弹露出的那条边是 window 的 backgroundColor，样式表管不到。
     不联动的话暗色页面往下一拉就从顶部冒出一条亮色，很扎眼。
     backgroundColorTop/Bottom 是 2.1.0 之后才有的，老基础库会 fail，忽略即可。 */
  if (wx.setBackgroundColor) {
    try {
      wx.setBackgroundColor({
        backgroundColor: look.nav,
        backgroundColorTop: look.nav,
        backgroundColorBottom: look.nav,
        fail: function () {}
      });
    } catch (e) {}
  }
  return cls;
}

function set(key) {
  var k = normalize(key);
  Store.setSetting(SETTING_KEY, k);
  return k;
}

function meta(key) {
  var k = normalize(key);
  for (var i = 0; i < THEMES.length; i++) {
    if (THEMES[i].key === k) return THEMES[i];
  }
  return THEMES[0];
}

/* 设置页/主题页展示用：把 CONFIG.themes 的条目补齐 cls */
function list() {
  return THEMES.map(function (t) { return { key: t.key, name: t.name, desc: t.desc, cls: t.cls }; });
}

module.exports = {
  SETTING_KEY: SETTING_KEY,
  DEFAULT: DEFAULT,
  THEMES: THEMES,
  current: current,
  pageClass: pageClass,
  classesOf: classesOf,
  apply: apply,
  set: set,
  meta: meta,
  list: list
};

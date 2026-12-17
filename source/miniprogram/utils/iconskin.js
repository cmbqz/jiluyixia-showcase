/* 图标皮肤（2026-10-29 用户：「在图库里分成两类，让用户自己选择用哪一类，
 默认是前面那个」；随后：「不要墨色，各有各的颜色，就保持这两套，
 一套有填充，一套无填充线条」）
 两类：
   hand —— 彩绘：墨线 + 物件常识色块。默认，也是线上现在这套。
   line —— 线稿：同一批图形去掉填充，描边换成该图标自己的颜色（不是墨色）。
           两套色相一致，差别只在「有没有填充」。
 关键设计：**类名不换**。
   cat.ic 里存的是 "ic-cat-coffee" 这种完整类名，而它是跟着用户的自定义分类
   一起存进 storage 的。换皮肤如果靠改类名（ic-cat-line-coffee），等于要求
   把所有人的历史分类数据都迁移一遍，任何一处漏掉就是空白图标。
   所以两套图共用一套类名，切换靠页面根节点上的 .sk-line 作用域覆盖：
     .sk-line .ic-cat-coffee { background-image: url(线稿) }
   CSS 优先级 (0,2,0) > (0,1,0)，天然盖住，WXML 与数据都不用动。
 用法（页面）：
   data: { iconSkin: "" }
   onShow: this.setData({ iconSkin: IconSkin.pageClass() })
   WXML 根节点：<view class="page-pad {{iconSkin}}">
 图库页自己在两张预览卡上分别加/不加 sk-line，就能一屏同时看到两套。
 */

var Store = require("./store.js");

var SETTING_KEY = "iconSkin";
var DEFAULT = "hand";

var SKINS = [
  {
    key: "hand",
    name: "彩绘",
    desc: "墨线 + 物件本来的颜色，像手帐贴纸",
    /* 预览卡里摆的 6 个（覆盖吃 / 行 / 住 / 玩 / 健康 / 钱） */
    demo: ["coffee", "bus", "house", "gamepad-2", "pill", "banknote"]
  },
  {
    key: "line",
    name: "线稿",
    desc: "只有线条、没有填色，每个图标保留自己的颜色",
    demo: ["coffee", "bus", "house", "gamepad-2", "pill", "banknote"]
  }
];

/* 校验并回落：storage 里可能是脏数据（老版本、手改、null） */
function normalize(v) {
  var s = String(v || "");
  for (var i = 0; i < SKINS.length; i++) {
    if (SKINS[i].key === s) return s;
  }
  return DEFAULT;
}

function current() {
  var v = DEFAULT;
  try { v = Store.getSetting(SETTING_KEY, DEFAULT); } catch (e) { v = DEFAULT; }
  return normalize(v);
}

/* 挂在页面根节点上的 class —— 空字符串表示彩绘（默认，无需额外规则） */
function pageClass() {
  return current() === "line" ? "sk-line" : "";
}

function set(key) {
  var k = normalize(key);
  Store.setSetting(SETTING_KEY, k);
  return k;
}

function meta(key) {
  var k = normalize(key);
  for (var i = 0; i < SKINS.length; i++) {
    if (SKINS[i].key === k) return SKINS[i];
  }
  return SKINS[0];
}

module.exports = {
  SETTING_KEY: SETTING_KEY,
  DEFAULT: DEFAULT,
  SKINS: SKINS,
  current: current,
  pageClass: pageClass,
  set: set,
  meta: meta
};

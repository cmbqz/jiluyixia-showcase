/* nlulearn.js —— 个人词库：从用户的显式纠正里学"这个词其实属于哪一类"
 （2026-10-25 用户批准：值得做）
 为什么需要：
   通用词表是有限的。往 HABIT_WORDS 里塞到几百个词，误判率反而会升——
   短词互相包含，「洗澡」和「洗」这种边界永远说不清。
   更靠谱的是记住用户自己纠正过什么：他连着两次把「吃饭」选成习惯，
   那就是他的用法，不该再由通用规则替他决定。
 只学「习惯」这一类，不学记账与待办：
   · 记账有金额锚点（数字+元/块），不需要学，学了反而会抢走金额判断；
   · 待办本来就是默认落点，学不学结果一样；
   · 只有习惯会在「词不认识 → 掉成笔记/待办」上吃亏，这才是真痛点。
 阈值 NEED=2：单次误点不该改变全站行为。同类纠正累加，改主意则重新计数
 （由调用方在类型变化时先清零——见 learn 的 reset 参数）。
 */
var Store = require("./store.js");

var KEY = "nluHabitWords";
var NEED = 2;

function all() {
  try { return Store.getSetting(KEY, {}) || {}; } catch (e) { return {}; }
}

/* 记一次"这是习惯"。word 从解析结果里的 category 取，不用原句——
 原句带时间/数量，学成词条反而匹配不上。 */
function learn(word) {
  var w = String(word || "").trim();
  if (!w || w.length < 2 || w.length > 8) return Promise.resolve(0);   /* 单字太容易误伤，过长不像习惯名 */
  var map = all();
  var rec = map[w] || { count: 0 };
  rec.count = (rec.count || 0) + 1;
  rec.last = Date.now();
  map[w] = rec;
  Store.setSetting(KEY, map);
  return Promise.resolve(rec.count);
}

/* 达到阈值的词才算"学会了"，解析器只认这些 */
function words() {
  var map = all();
  return Object.keys(map).filter(function (w) { return (map[w].count || 0) >= NEED; });
}

function isLearned(word) {
  return words().indexOf(String(word || "").trim()) >= 0;
}

/* 给页面显示用：learned=已生效，pending=还差几次 */
function stats() {
  var map = all();
  var ks = Object.keys(map);
  var ok = ks.filter(function (w) { return (map[w].count || 0) >= NEED; });
  return { learned: ok.length, pending: ks.length - ok.length, total: ks.length };
}

function reset() {
  Store.setSetting(KEY, {});
  return Promise.resolve(true);
}

module.exports = {
  learn: learn,
  words: words,
  isLearned: isLearned,
  stats: stats,
  reset: reset,
  NEED: NEED
};

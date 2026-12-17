/* 账户与余额：全项目唯一实现（数据 + 交互流程）。
 背景（用户 2026-10-28）：「资产编辑是否收归记账页」这一问，用户明确否决——
 「两个页面都可以进去，两个页面都可以改，数据统一」。所以这里不砍任何入口。
 而当时 profile.onAssetLongpress 与 ledger.onAccLongpress 是两份逐行相同的
 复制代码（连提示文案都一样），任何一处改口径另一处必漏——这才是
 「改了这边，另一边没动静」在代码层的来源。故收敛为一处实现、两页共用。
 交互流程（弹窗文案、菜单项、校验话术）也一并放这里：
 只要两页各写一套，哪怕逻辑相同，用户看到的措辞迟早会分叉。
 口径（两页必须完全一致，不许各自再算一套）：
   余额 = 期初(accountOpenings) + 该账户收入 − 该账户支出
   基数 = 全量流水，不按视图月过滤（否则切个月份余额就变了）
   无 account 字段的旧账不计入；已删账户的旧账不显示（记录仍保留）
 改余额走「反推期初」：期初 = 新余额 − 累计净流水。
 流水一条不改，总账恒平——这样改余额不会作弊式地补一笔假收入。
 */
var Store = require("./store.js");

var MAX_ACCOUNTS = 8;

function list() { return Store.accountsOf(); }

function openings() { return Store.getSetting("accountOpenings", {}) || {}; }

/* events 由调用方传入：页面本来就要读一次流水，没必要再读一遍。
 返回原始浮点值，取整与格式化交给调用方（各页展示精度不同）。 */
function balances(events) {
  var accs = list();
  var op = openings();
  var bal = {};
  accs.forEach(function (a) { bal[a] = parseFloat(op[a]) || 0; });
  (events || []).forEach(function (e) {
    if ((e.type !== "expense" && e.type !== "income") || !e.amount || !e.account) return;
    if (!(e.account in bal)) return;
    bal[e.account] += (e.type === "income" ? e.amount : -e.amount);
  });
  return bal;
}

/* 余额合计（净资产） */
function total(events) {
  var bal = balances(events);
  var sum = 0;
  Object.keys(bal).forEach(function (k) { sum += bal[k]; });
  return Math.round(sum * 100) / 100;
}

/* ---------- 写操作：一律返回 Promise<{ok, why?}>，不 reject ----------
 用 ok/why 而不是抛错，是因为调用方全在弹窗回调里，
 每种失败都要给用户一句人话（「最多 8 个账户」/「该账户已存在」），
 抛错会让这些提示变成 unhandled rejection 静默消失。 */

function setBalance(name, value, events) {
  var bal = balances(events);
  var cur = Math.round((bal[name] || 0) * 100) / 100;
  var op = openings();
  var netFlow = cur - (parseFloat(op[name]) || 0);   /* 累计净流水 = 旧余额 − 旧期初 */
  op[name] = Math.round((value - netFlow) * 100) / 100;
  return Store.setSetting("accountOpenings", op).then(function () {
    return { ok: true, name: name, balance: Math.round(value * 100) / 100 };
  });
}

function setOpening(name, value) {
  var op = openings();
  op[name] = Math.round(value * 100) / 100;
  return Store.setSetting("accountOpenings", op).then(function () {
    return { ok: true, name: name, opening: op[name] };
  });
}

function add(name) {
  var accs = list();
  if (accs.length >= MAX_ACCOUNTS) return Promise.resolve({ ok: false, why: "max" });
  if (accs.indexOf(name) >= 0) return Promise.resolve({ ok: false, why: "dup" });
  accs.push(name);
  return Store.setSetting("accounts", accs).then(function () {
    return { ok: true, name: name, count: accs.length };
  });
}

/* 改名：期初跟着改，旧流水的 account 字段跨分片同步改写（renameAccountEvents）。
 原文案没有重名校验——改成已有名字会出现两个同名账户，余额会平分，
 资产卡上两行一样、删一个另一个还在，纯属自找的坑，这里补上。 */
function rename(oldName, newName) {
  var accs = list();
  if (accs.indexOf(newName) >= 0) return Promise.resolve({ ok: false, why: "dup" });
  var next = accs.map(function (a) { return a === oldName ? newName : a; });
  var op = openings();
  if (oldName in op) { op[newName] = op[oldName]; delete op[oldName]; }
  return Store.setSetting("accountOpenings", op)
    .then(function () { return Store.setSetting("accounts", next); })
    .then(function () { return Store.renameAccountEvents(oldName, newName); })
    .then(function (n) {
      return { ok: true, from: oldName, to: newName, changed: n };
    });
}

/* 删除：仅从资产卡移除，已有记录保留（用户 1.1.1 口径）。
 期初不删——用户重新加同名账户时余额能回来。 */
function remove(name) {
  var accs = list().filter(function (a) { return a !== name; });
  if (!accs.length) return Promise.resolve({ ok: false, why: "last" });
  return Store.setSetting("accounts", accs).then(function () {
    return { ok: true, name: name, count: accs.length };
  });
}

/* ═══════════ 交互流程（两页共用，保证文案与校验完全一致） ═══════════ */

function toast(t) { wx.showToast({ title: t, icon: "none" }); }

function parseMoney(s) {
  var v = parseFloat(String(s || "").trim());
  return isNaN(v) ? null : Math.round(v * 100) / 100;
}

function cleanName(s) { return String(s || "").trim().slice(0, 6); }

/* 改当前余额：用户视角最常做的操作（「我这个卡现在有多少钱」） */
function promptBalance(name, opts, done) {
  var bal = balances(opts && opts.events);
  var cur = Math.round((bal[name] || 0) * 100) / 100;
  wx.showModal({
    title: "「" + name + "」当前余额（元）",
    editable: true,
    placeholderText: String(cur),
    success: function (m) {
      if (!m.confirm) return;
      var v = parseMoney(m.content);
      if (v === null) { toast("金额无效"); return; }
      setBalance(name, v, opts && opts.events).then(function () {
        toast("余额已更新，期初已同步调整");
        if (done) done();
      });
    }
  });
}

function promptOpening(name, done) {
  var op = openings();
  wx.showModal({
    title: "「" + name + "」期初余额（元）",
    editable: true,
    placeholderText: String(parseFloat(op[name]) || 0),
    success: function (m) {
      if (!m.confirm) return;
      var v = parseMoney(m.content);
      if (v === null) { toast("金额无效"); return; }
      setOpening(name, v).then(function () {
        toast("期初已更新");
        if (done) done();
      });
    }
  });
}

function promptRename(name, done) {
  wx.showModal({
    title: "改账户名",
    editable: true,
    placeholderText: name,
    success: function (m) {
      if (!m.confirm) return;
      var newName = cleanName(m.content);
      if (!newName || newName === name) return;
      rename(name, newName).then(function (r) {
        if (!r.ok && r.why === "dup") { toast("已有同名账户"); return; }
        toast(r.changed ? "已改名，旧账已归入新名" : "已改名");
        if (done) done();
      });
    }
  });
}

function promptRemove(name, done) {
  wx.showModal({
    title: "删除「" + name + "」？",
    content: "仅从资产卡移除，已有记账记录保留不变",
    success: function (m) {
      if (!m.confirm) return;
      remove(name).then(function (r) {
        if (!r.ok && r.why === "last") { toast("至少保留一个账户"); return; }
        toast("已删除");
        if (done) done();
      });
    }
  });
}

function promptAdd(done) {
  var accs = list();
  if (accs.length >= MAX_ACCOUNTS) { toast("最多 " + MAX_ACCOUNTS + " 个账户"); return; }
  wx.showModal({
    title: "新账户名（最多 6 字）",
    editable: true,
    placeholderText: "如：公积金、饭卡",
    success: function (m) {
      if (!m.confirm) return;
      var name = cleanName(m.content);
      if (!name) return;
      add(name).then(function (r) {
        if (!r.ok) { toast(r.why === "dup" ? "账户已存在" : "最多 " + MAX_ACCOUNTS + " 个账户"); return; }
        toast("已添加「" + name + "」");
        if (done) done();
      });
    }
  });
}

/* 点/长按账户 → 五项菜单。两页同一个菜单，顺序与措辞都不许改单页。 */
var MENU = ["改当前余额", "设期初余额", "看该账户流水", "改账户名", "删除账户"];

function menu(name, opts, done) {
  if (!name) return;
  wx.showActionSheet({
    itemList: MENU,
    success: function (res) {
      var i = res.tapIndex;
      if (i === 0) promptBalance(name, opts, done);
      else if (i === 1) promptOpening(name, done);
      else if (i === 2) openFlow(name, opts, done);
      else if (i === 3) promptRename(name, done);
      else if (i === 4) promptRemove(name, done);
    }
  });
}

/* 「看该账户流水」：记账页自己就在流水页，就地筛选即可；
 其他页（我的）需要跳过去。由调用方通过 opts.onFlow 决定。 */
function openFlow(name, opts, done) {
  if (opts && typeof opts.onFlow === "function") { opts.onFlow(name); return; }
  wx.navigateTo({ url: "/pages/ledger/ledger?acc=" + encodeURIComponent(name) });
}

module.exports = {
  MAX_ACCOUNTS: MAX_ACCOUNTS,
  MENU: MENU,
  list: list,
  openings: openings,
  balances: balances,
  total: total,
  setBalance: setBalance,
  setOpening: setOpening,
  add: add,
  rename: rename,
  remove: remove,
  promptBalance: promptBalance,
  promptOpening: promptOpening,
  promptRename: promptRename,
  promptRemove: promptRemove,
  promptAdd: promptAdd,
  menu: menu
};

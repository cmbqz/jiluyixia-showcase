/* billimport.js —— 账单导入页（2026-10-25 版本H · 用户选路线 A）
 三步：选文件 → 看预览 → 确认写入。
 解析全在 utils/billimport.js，本页只管取文件、显示、确认。
 一条硬规则：**只进记账**。导入的账单不生成待办、不生成习惯——
 习惯是长期待办的投影，被几百条外部账单污染就废了。
 */
var Bill = require("../../utils/billimport.js");
var Store = require("../../utils/store.js");
var Privacy = require("../../utils/privacy.js");
var Nav = require("../../utils/nav.js");   /* 1.1.2-P1：页栈只有一层时回首页，不死在「点了没反应」 */
var Theme = require("../../utils/theme.js");

/* 失败要看得见：errMsg 原样摆出来（2026-10-26 真机反馈修正） */
function errBox(title, e, hint) {
  var raw = String((e && (e.errMsg || e.message)) || "未知错误");
  var nice = Privacy.friendly(e);
  wx.showModal({
    title: title,
    content: (nice || raw) + "\n\n错误详情：" + raw + (hint ? "\n" + hint : ""),
    showCancel: false,
    confirmText: "知道了"
  });
}

Page({
  onShow: function () {
    Theme.apply(this); },
  data: {
    themeClass: Theme.pageClass(),
    stage: "pick",          /* pick → preview */
    helpOpen: false,
    busy: false,
    fileName: "",
    sourceLabel: "",
    accounts: [],
    accountIdx: 0,
    stats: { total: 0, skipped: 0, expense: 0, income: 0, from: "", to: "" },
    preview: [],
    skipReasons: [],
    notes: [],              /* 本次识别做了什么推断，直接讲给用户听 */
    diagText: "",           /* 表头与取列情况——出问题时这行就是证据 */
    failReason: "",         /* 一条都没解析出来时的原因 */
    diagOpen: false
  },

  onLoad: function () {
    this.setData({ accounts: Store.accountsOf() });
  },

  toggleHelp: function () { this.setData({ helpOpen: !this.data.helpOpen }); },
  toggleDiag: function () { this.setData({ diagOpen: !this.data.diagOpen }); },

  /* 选文件：小程序没有通用文件系统，只能从微信会话里挑。
   chooseMessageFile 是隐私接口（2026-10-26 真机反馈）：
   不先过授权，正式版/体验版里必然 fail，表现为"点了没反应"。 */
  onPickFile: function () {
    var self = this;
    if (this.data.busy) return;
    Privacy.ensure().then(function (ok) {
      if (!ok) {
        wx.showToast({ title: "需要先同意隐私授权才能选文件", icon: "none", duration: 2600 });
        return;
      }
      wx.chooseMessageFile({
        count: 1,
        type: "file",
        extension: ["csv", "txt"],
        success: function (r) {
          var f = (r.tempFiles && r.tempFiles[0]) || null;
          if (!f) return;
          self.setData({ busy: true });
          wx.showLoading({ title: "解析中", mask: true });
          Bill.readBillFile(f.path, function (err, text) {
            wx.hideLoading();
            self.setData({ busy: false });
            if (err) { errBox("文件读不出来", err); return; }
            self._analyze(text, f.name || "");
          });
        },
        fail: function (e) {
          /* 用户取消不打扰；其它原因一律摆出来 */
          if (/cancel/i.test(String((e && e.errMsg) || ""))) return;
          errBox("选文件失败", e);
        }
      });
    });
  },

  _analyze: function (text, name) {
    var res = Bill.analyze(text);
    if (!res.ok) {
      /* 解析不了也要停在"能看见原因"的地方，不能只弹个一闪而过的 toast */
      this.setData({
        stage: "preview", fileName: name, sourceLabel: "",
        stats: { total: 0, skipped: 0, expense: 0, income: 0, from: "", to: "" },
        preview: [], skipReasons: [], notes: [], skipSamples: [],
        diagText: "", failReason: res.reason || "解析失败", diagOpen: false
      });
      this._items = [];
      return;
    }

    var accounts = this.data.accounts.length ? this.data.accounts : Store.accountsOf();
    var idx = accounts.indexOf(res.account);
    if (idx < 0) { accounts = accounts.concat([res.account]); idx = accounts.length - 1; }

    /* 跳过原因汇总成「不计收支 12 条」这种一行话 */
    var reasons = {};
    res.skipped.forEach(function (s) { reasons[s.why] = (reasons[s.why] || 0) + 1; });

    /* 诊断行：表头长什么样、最后取的第几列。
       用户这次"2205 条全跳过"隔着屏幕根本没法猜，把这行摆出来就有据可查。 */
    var diagText = "";
    if (res.diag && res.diag.names) {
      var m = res.diag.columns || {};
      var col = function (i) { return i >= 0 && res.diag.names[i] !== undefined ? "「" + res.diag.names[i] + "」" : "未找到"; };
      diagText = "表头：" + res.diag.names.join(" | ")
               + "\n取用：日期" + col(m.date) + " · 金额" + col(m.amount) + " · 收支" + col(m.dir)
               + "\n　　　类别" + col(m.cat) + " · 备注" + col(m.desc) + " · 对方" + col(m.party);
    }

    /* 几千条明细不塞进 setData——视图层用不上，只会拖慢渲染 */
    this._items = res.items;

    this.setData({
      stage: "preview",
      fileName: name,
      sourceLabel: res.label,
      accounts: accounts,
      accountIdx: idx,
      stats: res.stats,
      notes: res.notes || [],
      diagText: diagText,
      failReason: res.reason || "",
      preview: res.items.slice(0, 5).map(function (it) {
        return {
          date: it.date, time: it.time, text: it.text,
          amount: (it.type === "income" ? "+" : "-") + it.amount.toFixed(2),
          income: it.type === "income",
          category: it.category
        };
      }),
      skipReasons: Object.keys(reasons).map(function (k) {
        return { why: k, n: reasons[k] };
      }),
      /* 被跳过的原始行长什么样，直接摆出来（2026-10-26）：
         之前只报「跳过 N 条」和原因分类，用户只能干看着"少了 1/4"。
         给出原文，一眼就能看出是哪种写法没认出来，截图即可定位。 */
      skipSamples: res.skipped.slice(0, 5).map(function (s) {
        return { raw: String(s.raw || "").slice(0, 100), why: s.why };
      })
    });
  },

  onPickAccount: function (e) {
    var i = e.currentTarget.dataset.idx;
    this.setData({ accountIdx: i });
  },

  onConfirm: function () {
    var self = this;
    var items = this._items || [];
    if (!items.length) { wx.showToast({ title: "没有可导入的记录", icon: "none" }); return; }
    var account = this.data.accounts[this.data.accountIdx] || "银行卡";

    wx.showModal({
      title: "确认导入",
      content: "将写入 " + items.length + " 条账目，账户统一记为「" + account + "」。\n已存在的记录会自动跳过，不会重复记账。确定吗？",
      confirmText: "导入",
      confirmColor: "#E15D6E",
      success: function (m) {
        if (!m.confirm) return;
        wx.showLoading({ title: "导入中", mask: true });
        Bill.apply(items, { account: account }).then(function (r) {
          wx.hideLoading();
          var msg = "新写入 " + r.added + " 条";
          if (r.dup) msg += "\n跳过重复 " + r.dup + " 条";
          if (r.fail) msg += "\n失败 " + r.fail + " 条";
          wx.showModal({
            title: "导入完成",
            content: msg,
            showCancel: false,
            success: function () { Nav.back(); }
          });
        }).catch(function () {
          wx.hideLoading();
          wx.showToast({ title: "导入失败", icon: "none" });
        });
      }
    });
  },

  onRepick: function () {
    this.setData({
      stage: "pick", fileName: "", sourceLabel: "", preview: [],
      skipReasons: [], notes: [], skipSamples: [], diagText: "", failReason: "", diagOpen: false
    });
    this._items = [];
    this.onPickFile();
  },

  goBack: function () { Nav.back(); }
});

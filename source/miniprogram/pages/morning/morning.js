/* 晨报页：完整报告式呈现——昨日小结（消费环比 + 要事完成度）→ 今日建议（天气/预算）
 → 今日打算（要事列表）→ 本月概览；附推送设置（内容自选 + 订阅消息）。
 数据组装在 utils/morninglib.js（纯函数、node 可测）；本页只做取数与绑定 */
var app = getApp();
var Store = require("../../utils/store.js");
var MorningLib = require("../../utils/morninglib.js");
var Weather = require("../../utils/weather.js");
var RemindLib = require("../../utils/remindlib.js");   /* D1：推送时间归一化 */
var Gaming = require("../../utils/gaming.js");         /* 规则⑥：档案读走唯一入口（首读即曲线迁移） */
var CONFIG = require("../../config/config.js");
var Schedule = require("../../utils/schedule.js");
var Share = require("../../utils/share.js");   /* W12：晨报「今日日程」区块 + 推送快照日程摘要 */
var Theme = require("../../utils/theme.js");

/* 推送内容默认态：config.pushContents 全开（用户可逐项取消，存 Store 设置 pushOpts） */
function defaultPushOpts() {
  var opts = {};
  (CONFIG.notify && CONFIG.notify.pushContents || []).forEach(function (c) { opts[c.key] = true; });
  return opts;
}

Page({
  data: {
    themeClass: Theme.pageClass(),
    greeting: "",
    host: "宿主",
    dateText: "",
    level: 1,
    realm: "",
    todos: [],
    todoMore: 0,
    todoDone: 0,
    todoAll: 0,
    yesterday: { expense: 0, income: 0, count: 0 },
    yesterdayPrev: { expense: 0, count: 0 },
    yesterdayTodo: { done: 0, all: 0 },
    /* 消费环比展示态：-1 前日无记录不可比；0 持平；1 增；2 降 */
    expenseTrend: -1,
    expenseDiff: 0,
    month: { expense: 0, budget: 0, left: null, pct: 0 },
    lines: [],
    /* 晨报 B 报纸头版：标题/副题/三栏（buildFront 组装，天气异步到达后重算） */
    headTitle: "",
    headSub: "",
    dueCount: 0,
    colAcc1: "", colAccS1: "", colAcc2: "", colAccS2: "",
    colThing1: "", colThingS1: "",
    colRem1: "", colRemS1: "", colRem2: "",
    weather: null,
    weatherLoading: true,
    weatherErr: "",
    city: "北京",
    /* 推送设置 */
    pushEnabled: false,
    pushOpts: {},
    pushContents: (CONFIG.notify && CONFIG.notify.pushContents) || [],
    pushSubscribing: false,
    renewHint: false,      /* W11e-R2（P3②）：续订提示条显式初始化 */
    renewAccepted: false,  /* accept 档（「总是允许」用户）用更轻文案 */
    pushTime: "07:00",   /* D1：推送时间（loadPushSettings 会用设置/config 覆盖） */
  },

  onLoad: function () {
    this.offChange = Store.onChange(this.load.bind(this));
    /* W19-R5：系统分享面板入口（收藏/朋友圈等），好友分享走 button open-type=share */
    if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });
  },
  /* ---------- W19-R5：分享四件套（第一批 ①③④；长图第二批） ---------- */
  onShareTap: function () { this.setData({ shareSheet: true }); },
  onShareCancel: function () { this.setData({ shareSheet: false }); },
  onShareClose: function () { this.setData({ shareSheet: false }); },
  shareText: function () {
    var w = this.data.weather;
    var lines = ["晨记 · " + this._mdDate()];
    if (w) lines.push("天气：" + (w.text || "--") + (w.current && w.current.temperature_2m !== null ? " " + w.current.temperature_2m + "℃" : "") + (w.suggestion ? "，" + w.suggestion : ""));
    var y = this.data.yesterday;
    if (y && y.count > 0) lines.push("昨日支出 " + y.expense + " 元（" + y.count + " 笔）");
    if (this.data.todoAll > 0) lines.push("今日待办 " + this.data.todoAll + " 件");
    if (this.data.schedBrief && this.data.schedBrief.all > 0) lines.push("今日日程 " + this.data.schedBrief.all + " 项");
    return lines.join("\n");
  },
  onShareCopy: function () {
    var self = this;
    wx.setClipboardData({
      data: this.shareText(),
      success: function () { self.setData({ shareSheet: false }); }
    });
  },
  /* W19-R5-b②：晨报长图（Canvas 2D，晨报卡同款浅色）——失败自动降级复制文字 */
  _fallbackCopy: function (tip) {
    var self = this;
    wx.setClipboardData({
      data: this.shareText(),
      complete: function () { wx.showToast({ title: tip, icon: "none" }); }
    });
  },
  _mdDate: function () {
    var d = new Date();
    return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  },
  onShareImage: function () {
    var self = this;
    this.setData({ shareSheet: false });
    wx.createSelectorQuery().in(this).select("#shareCanvas").fields({ node: true }).exec(function (res) {
      var canvas = res && res[0] && res[0].node;
      if (!canvas || !wx.canvasToTempFilePath) { self._fallbackCopy("长图生成失败，已复制文字版"); return; }
      var W = 600, dpr = 2;
      var d = self.data;
      var w = d.weather;
      var yd = d.yesterday || {};
      /* 预演算内容高度 → 定画布尺寸（resize 会清空画布，必须先算后画） */
      var yCalc = 176;
      if (w && w.text) yCalc += 56;
      yCalc += 48 + 64 + 48;
      if (d.todoAll > 0) yCalc += 44;
      if (d.schedBrief && d.schedBrief.all > 0) yCalc += 44;
      if (!(d.todoAll > 0) && !(d.schedBrief && d.schedBrief.all > 0)) yCalc += 44;
      var H = Math.max(920, yCalc + 180);
      canvas.width = W * dpr; canvas.height = H * dpr;
      var ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);
      /* 浅色晨报卡同款底 */
      ctx.fillStyle = "#f6f8fd"; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(28, 96, W - 56, H - 200);
      /* 报头 */
      ctx.fillStyle = "#2b3350"; ctx.font = "bold 40px sans-serif";
      ctx.fillText("晨记 · " + self._mdDate(), 56, 64);
      ctx.fillStyle = "#8a90a3"; ctx.font = "24px sans-serif";
      ctx.fillText("记录一夏账本 · 每日晨报", 56, 104);   /* 副标题在标题下方（右侧会与长标题重叠） */
      var y = 176;
      /* 天气行 */
      if (w && w.text) {
        ctx.fillStyle = "#4a5578"; ctx.font = "28px sans-serif";
        ctx.fillText("天气：" + w.text + (w.current && w.current.temperature_2m !== null ? " " + w.current.temperature_2m + "℃" : "") + (w.suggestion ? "，" + w.suggestion : ""), 60, y);
        y += 56;
      }
      /* 昨日账 */
      ctx.fillStyle = "#2b3350"; ctx.font = "bold 30px sans-serif";
      ctx.fillText("昨日", 60, y); y += 48;
      ctx.font = "26px sans-serif";
      ctx.fillStyle = "#c25b4e"; ctx.fillText("支出 ¥" + (yd.expense || 0), 60, y);
      ctx.fillStyle = "#3d7d5c"; ctx.fillText("收入 ¥" + (yd.income || 0), 240, y);
      ctx.fillStyle = "#4a5578"; ctx.fillText((yd.count || 0) + " 笔", 420, y);
      y += 64;
      /* 今日待办/日程 */
      ctx.fillStyle = "#2b3350"; ctx.font = "bold 30px sans-serif";
      ctx.fillText("今日", 60, y); y += 48;
      ctx.font = "26px sans-serif"; ctx.fillStyle = "#4a5578";
      if (d.todoAll > 0) { ctx.fillText("待办 " + d.todoAll + " 件", 60, y); y += 44; }
      if (d.schedBrief && d.schedBrief.all > 0) { ctx.fillText("日程 " + d.schedBrief.all + " 项" + (d.schedBrief.first ? " · 首项 " + d.schedBrief.first : ""), 60, y); y += 44; }
      if (!(d.todoAll > 0) && !(d.schedBrief && d.schedBrief.all > 0)) { ctx.fillText("今天没有安排，轻松的一天", 60, y); y += 44; }
      /* 分隔线 + 底部口号 */
      ctx.strokeStyle = "#e6e9f4"; ctx.beginPath(); ctx.moveTo(56, H - 130); ctx.lineTo(W - 56, H - 130); ctx.stroke();
      ctx.fillStyle = "#8a90a3"; ctx.font = "22px sans-serif";
      ctx.fillText("打开「记录一夏账本」，每天一本明白账", 56, H - 88);
      wx.canvasToTempFilePath({
        canvas: canvas,
        success: function (r) {
          wx.saveImageToPhotosAlbum({
            filePath: r.tempFilePath,
            success: function () { wx.showToast({ title: "已保存到相册", icon: "success" }); },
            fail: function (err) {
              if (err && err.errMsg && err.errMsg.indexOf("auth") >= 0) {
                wx.showModal({
                  title: "需要相册权限", content: "请在设置中允许保存图片后再试",
                  confirmText: "去设置",
                  success: function (mr) { if (mr.confirm) wx.openSetting(); }
                });
              } else { self._fallbackCopy("保存失败，已复制文字版"); }
            }
          });
        },
        fail: function () { self._fallbackCopy("长图生成失败，已复制文字版"); }
      });
    });
  },
  onShareMore: function () {
    /* 系统分享面板：菜单已在 onLoad 常开；此处收起面板并提示从右上角转发 */
    this.setData({ shareSheet: false });
    wx.showToast({ title: "点右上角「···」转发", icon: "none" });
  },
  onShareAppMessage: function () {
    /* 晨记标题带日期，动态生成后交给统一入口（path 仍由 Share 保证落在本页） */
    var d = new Date();
    return Share.message("morning", "晨记 · " + (d.getMonth() + 1) + "月" + d.getDate() + "日");
  },
  /* W19-R8R9 复审 P2：朋友圈入口（showShareMenu 声明了 shareTimeline 须配对） */
  onShareTimeline: function () {
    return Share.timeline("morning", "晨记 · " + this._mdDate());
  },
  onUnload: function () { if (this.offChange) this.offChange(); },

  onShow: function () {
    Theme.apply(this);
    this.loadScheduleBrief();   /* W12：先算日程简报（load 回调里的 syncPushSnapshot 要带上） */
    this.load();
    this.loadWeather();
    this.loadPushSettings();
    this.checkRenewHint();
  },

  /* ---------- 报告数据 ---------- */

  load: function () {
    var self = this;
    Store.listEvents().then(function (list) {
      var profile = Gaming.getProfile();   /* 规则⑥收敛：不再裸读 pm_profile（首读即迁移，境界显示与新曲线一致） */
      var host = (app && app.globalData && app.globalData.host) || "宿主";
      /* 预算口径统一（W-9）：优先记账页写入的 "budget".monthly，历史 "monthlyBudget" 兜底 */
      var bset = Store.getSetting("budget", null);
      var budget = parseFloat(bset && bset.monthly ? bset.monthly : Store.getSetting("monthlyBudget", CONFIG.defaultMonthlyBudget || 0)) || 0;
      var vm = MorningLib.build(list, {
        now: new Date(),
        profile: profile,
        host: host,
        monthlyBudget: budget
      });
      /* 消费环比：昨日 vs 前日（前日无记录则不可比） */
      var trend = -1, diff = 0;
      if (vm.yesterdayPrev.count > 0) {
        diff = Math.round((vm.yesterday.expense - vm.yesterdayPrev.expense) * 100) / 100;
        trend = diff > 0 ? 1 : (diff < 0 ? 2 : 0);
      }
      /* 还款将至：7 日内到期欠款笔数（debts 由资产页维护，随备份走） */
      var dueCount = 0;
      var horizon = Date.now() + 7 * 86400000;
      (Store.getSetting("debts", []) || []).forEach(function (dt) {
        if (!dt || !dt.due) return;
        var p = String(dt.due).split("-");
        var ts = new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1, 23, 59, 59).getTime();
        if (!isNaN(ts) && ts >= Date.now() && ts <= horizon) dueCount++;
      });
      self.setData({
        greeting: vm.greeting,
        host: vm.host,
        dateText: vm.dateText,
        level: vm.level,
        realm: vm.realm,
        todos: vm.todos,
        todoMore: vm.todoMore,
        todoDone: vm.todoDone,
        todoAll: vm.todoAll,
        yesterday: vm.yesterday,
        yesterdayPrev: vm.yesterdayPrev,
        yesterdayTodo: vm.yesterdayTodo,
        expenseTrend: trend,
        expenseDiff: diff,
        month: vm.month,
        lines: vm.lines,
        dueCount: dueCount
      });
      /* 晨报 B：头版标题/副题/三栏（天气异步到达后 buildFront 会重算） */
      self.buildFront();
      /* 已开启推送则静默刷新云端快照（每日打开晨报即更新，07:00 推送用的就是最新数据） */
      self.syncPushSnapshot(vm);
    });
  },

  /* ---------- 晨报 B · 报纸头版组装：标题 = 昨日消费结论，副题 = 天气/城市/要事/还款/预算，三栏分版 ---------- */
  buildFront: function () {
    var d = this.data;
    var fmt = function (n) { return (n % 1 === 0) ? String(n) : Number(n).toFixed(2); };
    var y = d.yesterday, yp = d.yesterdayPrev, w = d.weather;

    /* 头版标题：最重要的一句话（零消费/前日无记录时兜底，不编数字） */
    var hl;
    if (y.expense > 0) {
      if (d.expenseTrend === 2) hl = "昨天花了 ¥" + fmt(y.expense) + "，比前天省 ¥" + fmt(d.expenseDiff);
      else if (d.expenseTrend === 1) hl = "昨天花了 ¥" + fmt(y.expense) + "，比前天多花 ¥" + fmt(d.expenseDiff);
      else if (d.expenseTrend === 0) hl = "昨天花了 ¥" + fmt(y.expense) + "，与前天持平";
      else hl = "昨天花了 ¥" + fmt(y.expense);
    } else if (y.income > 0) {
      hl = "昨日入账 ¥" + fmt(y.income) + "，支出为零";
    } else if (yp.count > 0) {
      hl = "昨日零消费，账本很干净";
    } else if (d.todoAll > 0) {
      hl = "今日 " + d.todoAll + " 件要事待办";
    } else {
      hl = "新的一天，宜定一二目标";
    }

    /* 副题一行：天气 · 城市 · 要事 · 还款将至 · 预算剩 */
    var parts = [];
    if (w && w.current && typeof w.current.temperature_2m === "number") {
      parts.push(w.text + " " + w.current.temperature_2m + "℃");
    }
    parts.push(d.city);
    if (d.todoAll > 0) parts.push(d.todoAll + " 件要事待办");
    if (d.dueCount > 0) parts.push(d.dueCount + " 笔还款将至");
    if (d.month.budget > 0 && d.month.left !== null) parts.push("预算剩 ¥" + fmt(d.month.left));

    /* 三栏一：昨日 · 账（大字行 + 分类小字） */
    var c1 = "支出 ¥" + fmt(y.expense);
    var c1s = (y.topCats && y.topCats.length)
      ? y.topCats.map(function (t) { return t.name + " ¥" + fmt(t.amount); }).join(" · ")
      : "";
    var c2 = "", c2s = "";
    if (y.income > 0) { c2 = "入账 ¥" + fmt(y.income); c2s = y.incomeTop || ""; }

    /* 三栏二：昨日 · 事（完成度 + 未办首件） */
    var t1 = "办结 " + d.yesterdayTodo.done + "/" + d.yesterdayTodo.all + " 件";
    var t1s;
    if (!d.yesterdayTodo.all) t1s = "昨日无要事";
    else if (d.yesterdayTodo.undone && d.yesterdayTodo.undone.length) t1s = "未办：" + d.yesterdayTodo.undone[0];
    else t1s = "要事俱办结，甚好";

    /* 三栏三：今日 · 提醒（天气 + 带伞/穿衣建议 + 今日首件要事联动） */
    var r1, r1s, r2;
    if (w && w.current && typeof w.current.temperature_2m === "number") {
      r1 = w.text + " " + w.current.temperature_2m + "℃";
      r1s = (w.suggestion || "").split("；")[0] || "天气不错，适合出门";
    } else if (d.weatherLoading) {
      r1 = "天气加载中"; r1s = d.city;
    } else {
      r1 = d.city; r1s = "天气未取到，点右上角重设城市";
    }
    var first = (d.todos || [])[0];
    r2 = first ? ((first.time ? first.time + " " : "") + String(first.text || "").slice(0, 8)) : "今日无待办";

    this.setData({
      headTitle: hl, headSub: parts.join(" · "),
      colAcc1: c1, colAccS1: c1s, colAcc2: c2, colAccS2: c2s,
      colThing1: t1, colThingS1: t1s,
      colRem1: r1, colRemS1: r1s, colRem2: r2
    });
  },

  /* 天气：双数据源（中央气象台 → Open-Meteo 兜底），失败静默不阻塞晨报 */
  loadWeather: function () {
    var self = this;
    var city = Store.getSetting("city", "北京");
    this.setData({ city: city, weatherLoading: true, weatherErr: "" });
    Weather.fetchWeather(city).then(function (w) {
      self.setData({ weather: w, weatherLoading: false });
      self.buildFront();   /* 天气到达：副题与「今日·提醒」栏刷新 */
      /* W19 修正：天气到达后补报快照——修「订阅回调先于天气加载 syncPushSnapshot，
       快照里 suggestion 空/城市默认」的时序 bug（07:00 推送读的就是补报后的新快照） */
      if (Store.getSetting("pushEnabled", false) === true) self.syncPushSnapshot(null);
    }).catch(function () {
      self.setData({
        weatherLoading: false,
        weatherErr: "天气未取到（开发阶段请勾选「不校验合法域名」，上线前配置 request 域名）"
      });
    });
  },

  /* 点天气角标换城市：直接跳位置页（三级联动 + 确定自动落库）。
   版本G 修正：原来这里自带一套两列弹层，跟位置页的三级选择器长期两副面孔；
   现在只留位置页一个入口。返回时 onShow → loadWeather() 自动按新城市刷新。 */
  onCityChange: function () {
    wx.navigateTo({ url: "/pages/location/location" });
  },

  /* ---------- 推送设置（内容自选 + 订阅） ---------- */

  /* W11e-R2 修正（自查案①）：「总是保持以上选择」只是不弹窗，订阅次数**不会自动增加**，
   仍须再调用一次 requestSubscribeMessage 才续票（官方 Q&A 证实）。上版把 accept 用户排除在
   提示条外 → 最高意愿用户永久断票。现改为：所有 pushEnabled 用户都显示提示条——
   未授权用户点击弹窗授权；accept 用户点击微信不弹窗、静默 accept 完成续票（零打扰续票） */
  checkRenewHint: function () {
    var self = this;
    if (Store.getSetting("pushEnabled", false) !== true) { this.setData({ renewHint: false }); return; }
    var tmplId = (CONFIG.notify && CONFIG.notify.morningTemplateId) || "";
    if (!tmplId || typeof wx.getSetting !== "function") return;   /* 查询不了就不打扰（防御） */
    var d = new Date();
    var today = d.getFullYear() + "-" + (d.getMonth() < 9 ? "0" : "") + (d.getMonth() + 1) + "-" + (d.getDate() < 10 ? "0" : "") + d.getDate();
    if (Store.getSetting("pushAuthDate", "") === today) { this.setData({ renewHint: false }); return; }   /* 今天已处理：限频 */
    wx.getSetting({
      withSubscriptions: true,
      success: function (s) {
        var sub = (s && s.subscriptionsSetting) || {};
        /* 总开关关闭：不显示提示条（避免点了也必然失败），指引留在主开关流程 */
        if (sub.mainSwitch === false) { self.setData({ renewHint: false }); return; }
        var items = sub.itemSettings || {};
        /* R2：不再排除 accept 档——两种状态都给入口，仅文案轻重不同 */
        self.setData({ renewHint: true, renewAccepted: items[tmplId] === "accept" });
      },
      fail: function () { /* 查询失败不显示提示条（防御，不影响其他功能） */ }
    });
  },

  /* 用户点续订提示条（TAP 合法链路，复用主开关同款报错分诊）；accept 或显式拒绝都记当天日期 */
  onRenewTap: function () {
    var self = this;
    var tmplId = (CONFIG.notify && CONFIG.notify.morningTemplateId) || "";
    if (!tmplId || !wx.requestSubscribeMessage) return;
    wx.requestSubscribeMessage({
      tmplIds: [tmplId],
      success: function (res) {
        var d = new Date();
        var today = d.getFullYear() + "-" + (d.getMonth() < 9 ? "0" : "") + (d.getMonth() + 1) + "-" + (d.getDate() < 10 ? "0" : "") + d.getDate();
        Store.setSetting("pushAuthDate", today);
        if (res[tmplId] === "accept") {
          self.setData({ renewHint: false });
          self.syncPushSnapshot(null);   /* 补票成功顺手刷新快照 */
          wx.showToast({ title: "已续订，明早 " + self.data.pushTime + " 见", icon: "none" });
        } else {
          /* W11e-R2（P3①）：显式拒绝也立即收起提示条（日期已记，当天不再出现） */
          self.setData({ renewHint: false });
        }
      },
      fail: function (err) {
        /* 与主开关同口径：不吞 errMsg，可定位 */
        var raw = String((err && err.errMsg) || "");
        console.warn("[morning] renew requestSubscribeMessage fail:", raw);
        if (raw.indexOf("No template data") >= 0) {
          wx.showModal({
            title: "订阅模板失效",
            content: "小程序后台查不到该模板 ID 的有效数据（常见原因：模板依赖的服务类目被调整或模板已删除）。请到 mp.weixin.qq.com → 功能 → 订阅消息 → 我的模板，核对模板状态与所属类目。",
            showCancel: false
          });
          return;
        }
        var msg = raw.replace(/^requestSubscribeMessage:fail\s*/, "") || "未知原因";
        wx.showToast({ title: ("续订失败：" + msg).slice(0, 30), icon: "none" });
      }
    });
  },

  loadPushSettings: function () {
    var saved = Store.getSetting("pushOpts", null);
    var opts = defaultPushOpts();
    if (saved && typeof saved === "object") {
      /* 只接受已知 key，脏数据不进展示层 */
      var self = this;
      (CONFIG.notify.pushContents || []).forEach(function (c) {
        if (typeof saved[c.key] === "boolean") opts[c.key] = saved[c.key];
      });
      void self;
    }
    /* D1：推送时间（默认 config.notify.pushTime，随备份走） */
    var pushTime = RemindLib.normalizePushTime(
      Store.getSetting("pushTime", null),
      (CONFIG.notify && CONFIG.notify.pushTime) || "07:00"
    );
    this.setData({
      pushEnabled: Store.getSetting("pushEnabled", false) === true,
      pushOpts: opts,
      pushTime: pushTime
    });
  },

  /* D1：改推送时间——本地保存 + 开启中则随下次快照同步云端 */
  onPushTimeChange: function (e) {
    var v = RemindLib.normalizePushTime(e && e.detail && e.detail.value, this.data.pushTime);
    Store.setSetting("pushTime", v);
    this.setData({ pushTime: v });
    if (this.data.pushEnabled) {
      this.syncPushSnapshot(null);
      wx.showToast({ title: "推送时间已改为 " + v, icon: "none" });
    }
  },

  /* 主开关：开启时拉起订阅消息授权（模板 ID 未配置则给出明确提示） */
  onTogglePush: function () {
    var self = this;
    var turningOn = !this.data.pushEnabled;
    if (!turningOn) {
      /* 关闭：本地记录 + 云端注销，均静默容错 */
      Store.setSetting("pushEnabled", false);
      this.setData({ pushEnabled: false });
      this.callPush({ action: "unsubscribe" });
      wx.showToast({ title: "晨记推送已关闭", icon: "none" });
      return;
    }
    var tmplId = (CONFIG.notify && CONFIG.notify.morningTemplateId) || "";
    if (!tmplId || !wx.requestSubscribeMessage) {
      wx.showModal({
        title: "订阅消息未配置",
        content: "需先在小程序后台申领「订阅消息」模板，并把模板 ID 填入 config.js 的 notify.morningTemplateId，才能接收每日晨记推送。",
        showCancel: false
      });
      return;
    }
    this.setData({ pushSubscribing: true });
    /* W-10 修正①：订阅消息「接收总开关」被用户关掉时 requestSubscribeMessage 必 fail，
     先探一次给出可操作指引，不让用户对着「发起失败」干瞪眼。
     低版本基础库无 wx.getSetting / withSubscriptions → 跳过预检直接发起（防御） */
    if (typeof wx.getSetting !== "function") { self._requestSubscribe(tmplId); return; }
    wx.getSetting({
      withSubscriptions: true,
      success: function (s) {
        var sub = (s && s.subscriptionsSetting) || {};
        if (sub.mainSwitch === false) {
          self.setData({ pushSubscribing: false });
          wx.showModal({
            title: "订阅消息已关闭",
            content: "「接收订阅消息」总开关是关的：点右上角「…」→ 设置 → 打开「接收订阅消息」后再试。",
            showCancel: false
          });
          return;
        }
        self._requestSubscribe(tmplId);
      },
      fail: function () { self._requestSubscribe(tmplId); }   /* 探测本身失败不拦，照常发起订阅 */
    });
  },

  /* W-10 修正②：fail 不再吞错误对象——errMsg 透出到 toast + 控制台，真机可直接定位 */
  _requestSubscribe: function (tmplId) {
    var self = this;
    wx.requestSubscribeMessage({
      tmplIds: [tmplId],
      complete: function () { self.setData({ pushSubscribing: false }); },
      success: function (res) {
        if (res[tmplId] !== "accept") {
          wx.showToast({ title: "未授权订阅，暂不推送", icon: "none" });
          return;
        }
        Store.setSetting("pushEnabled", true);
        self.setData({ pushEnabled: true });
        wx.showToast({ title: "已开启，每天 " + self.data.pushTime + " 推送", icon: "none" });
        self.syncPushSnapshot(null);   /* 订阅成功立即上报首份快照 */
      },
      fail: function (err) {
        var raw = String((err && err.errMsg) || "");
        console.warn("[morning] requestSubscribeMessage fail:", raw);
        /* W-10 追加分诊（10-12 真机 errMsg = No template data return）：
         服务端查不到该模板的有效数据 —— 多见于模板依赖的服务类目被调整/删除，
         或模板已失效。代码侧无解，给出后台自查路径 */
        if (raw.indexOf("No template data") >= 0) {
          wx.showModal({
            title: "订阅模板失效",
            content: "小程序后台查不到该模板 ID 的有效数据（常见原因：模板依赖的服务类目被调整或模板已删除）。请到 mp.weixin.qq.com → 功能 → 订阅消息 → 我的模板，核对模板状态与所属类目；必要时删除后重新选用模板，把新模板 ID 填入 config.js 的 morningTemplateId。",
            showCancel: false
          });
          return;
        }
        var msg = raw.replace(/^requestSubscribeMessage:fail\s*/, "") || "未知原因";
        wx.showToast({ title: ("订阅失败：" + msg).slice(0, 30), icon: "none" });
      }
    });
  },

  /* 内容项开关：默认全开，取消即不再计入推送快照 */
  onToggleOpt: function (e) {
    var key = e.currentTarget.dataset.key;
    var known = (CONFIG.notify.pushContents || []).some(function (c) { return c.key === key; });
    if (!known) return;
    var opts = {};
    var self = this;
    (CONFIG.notify.pushContents || []).forEach(function (c) {
      opts[c.key] = (c.key === key) ? !self.data.pushOpts[c.key] : !!self.data.pushOpts[c.key];
    });
    Store.setSetting("pushOpts", opts);
    this.setData({ pushOpts: opts });
    if (this.data.pushEnabled) this.syncPushSnapshot(null);   /* 内容变化即刷新快照 */
  },

  /* 快照上报：本地算好的报告摘要同步到云集合，供 7:00 定时器推送。
   依赖 pushOpts：取消的项不进快照；失败静默（下次打开晨报会再试） */
  /* W12：今日日程简报——读第一张日程表的今天条目，按时间排序；
   同时供页面区块渲染与推送快照（opts.schedule 开） */
  loadScheduleBrief: function () {
    var sheets = Schedule.list();
    if (!sheets.length) { this.setData({ schedBrief: null }); return; }
    var sch = sheets[0];
    var week = Schedule.currentWeek(sch.termStart, sch.termWeeks);
    var today = new Date().getDay();
    var items = Schedule.expandDay(sch, week, today)
      .map(function (w) { return w.item; })
      .map(function (it) {
        var st = it.start || (sch.slots && sch.slots[it.slot] && sch.slots[it.slot].start) || "";
        return { time: st, text: it.text, min: Schedule.hhmmToMin(st) };
      })
      .filter(function (x) { return x.time; })
      .sort(function (a, b) { return a.min - b.min; });
    if (!items.length) { this.setData({ schedBrief: null }); return; }
    this.setData({
      schedBrief: {
        all: items.length,
        name: sch.name,
        items: items,
        first: items.length ? items[0].time + " " + items[0].text : ""
      }
    });
  },

  /* W12：从晨报跳日程页 */
  goSchedule: function () { wx.navigateTo({ url: "/pages/schedule/schedule" }); },

  syncPushSnapshot: function (vm) {
    if (Store.getSetting("pushEnabled", false) !== true) return;
    var self = this;
    var opts = this.data.pushOpts || defaultPushOpts();
    var w = this.data.weather;
    var snapshot = { updatedAt: Date.now() };
    if (opts.summary) snapshot.summary = {
      expense: this.data.yesterday.expense,
      income: this.data.yesterday.income,
      count: this.data.yesterday.count,
      prevExpense: this.data.yesterdayPrev.expense,
      prevCount: this.data.yesterdayPrev.count,
      todoDone: this.data.yesterdayTodo.done,
      todoAll: this.data.yesterdayTodo.all
    };
    if (opts.advice) snapshot.advice = {
      weatherText: w ? w.text : "",
      temperature: w && w.current ? w.current.temperature_2m : null,
      suggestion: w ? w.suggestion : "",
      city: this.data.city
    };
    if (opts.todos) snapshot.todos = {
      all: this.data.todoAll,
      done: this.data.todoDone,
      top: (this.data.todos || []).slice(0, 3).map(function (t) { return t.text; })
    };
    /* W12：今日日程摘要进快照（pushOpts.schedule 开且当天有日程才带） */
    if (opts.schedule && this.data.schedBrief) {
      var sb = this.data.schedBrief;
      snapshot.schedule = {
        all: sb.all,
        first: sb.first,
        top: sb.items.slice(0, 3).map(function (x) { return x.time + " " + x.text; })
      };
    }
    if (!wx.cloud || !wx.cloud.callFunction) return;   /* 基础库不支持云调用，静默 */
    var self2 = this;
    wx.cloud.callFunction({
      name: "morningPush",
      data: { action: "sync", snapshot: snapshot, pushOpts: opts, pushTime: this.data.pushTime }
    }).then(function () {
      /* W19-R5：sync 成功清失败标识 */
      if (self2.data.syncFail) self2.setData({ syncFail: false });
    }).catch(function () {
      /* W19-R5 修正：sync 失败可见化——此前静默失败，明早推送是旧数据用户无从知晓 */
      self2.setData({ syncFail: true });
    });
  },

  callPush: function (data) {
    if (!wx.cloud || !wx.cloud.callFunction) return;
    wx.cloud.callFunction({ name: "morningPush", data: data }).catch(function () { /* 静默 */ });
  },

  /* ---------- 交互 ---------- */

  /* 勾办一件要事（长短分价统一走 Gaming.taskExpOf：循环要事=长期 +30，单次今日要事=短期 +10） */
  onTodoTap: function (e) {
    var id = e.currentTarget.dataset.id;
    if (!id) return;
    var self = this;
    var item = (this.data.todos || []).filter(function (x) { return x.id === id; })[0];
    var Gaming = require("../../utils/gaming.js");
    var t = new Date();
    var key = t.getFullYear() + "-" + ("0" + (t.getMonth() + 1)).slice(-2) + "-" + ("0" + t.getDate()).slice(-2);
    var gain = Gaming.taskExpOf({ repeat: (item && item.isLoop) ? { type: "daily" } : null, date: key }, t);
    Store.updateEvent(id, { done: true })
      .then(function () {
        Gaming.addExp(gain);
        wx.showToast({ title: "办结，经验+" + gain, icon: "none" });
        self.load();
      })
      .catch(function () { wx.showToast({ title: "办理失败，重试一下", icon: "none" }); });
  },

  goTasks: function () { wx.navigateTo({ url: "/pages/tasks/tasks" }); },
  goStats: function () { wx.navigateTo({ url: "/pages/stats/stats" }); }
});

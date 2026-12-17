/* 系统流主页：中央角色 + 环形功能入口（数据驱动，FR-7 可增删入口） */
var app = getApp();
var CONFIG = app.globalData.config;
var GAMING = CONFIG.gamification;
var Store = require("../../utils/store.js");
var Share = require("../../utils/share.js");
var Parser = require("../../utils/parser.js");
var AIParser = require("../../utils/aiparse.js");   /* S3-AI：AI 优先解析，失败静默回落 Parser */
var Gaming = require("../../utils/gaming.js");
var Weather = require("../../utils/weather.js");    /* 系统公告天气（30 分钟缓存，失败静默） */
var Habits = require("../../utils/habitslib.js");   /* 今日习惯卡片（与习惯页同一套口径） */
var Nlulearn = require("../../utils/nlulearn.js");  /* 个人词库：记住用户纠正过的习惯词 */
var Stats = require("../../utils/statslib.js");     /* 1.1.2-P2：收支口径唯一来源（昨日支出） */
var DUE = require("../../utils/duedate.js");        /* 1.2.0：到期日判定与判重（同名不同日不算重复） */
var Theme = require("../../utils/theme.js");

/* 环形入口配置：angle 为数学角度，0°在右、逆时针；中心(375,430)rpx，半径225rpx */
var RING_CENTER = { x: 375, y: 430 };
var RING_RADIUS = 225;
var ENTRIES = [
  { key: "report", char: "晨", label: "晨记", angle: 120, type: "page", path: "/pages/morning/morning" },
  { key: "tasks",  char: "待", label: "待办", angle: 60,  type: "page", path: "/pages/tasks/tasks" },
  { key: "ledger", char: "账", label: "记账", angle: 0,   type: "page", path: "/pages/ledger/ledger" },
  { key: "stats",  char: "统", label: "统计", angle: 300, type: "page", path: "/pages/stats/stats" },
  { key: "me",     char: "我", label: "我的", angle: 240, type: "page", path: "/pages/profile/profile" },
  { key: "sign",   char: "签", label: "签到", angle: 180, type: "sign" }
];
ENTRIES.forEach(function (e) {
  var rad = e.angle * Math.PI / 180;
  e.x = Math.round(RING_CENTER.x + RING_RADIUS * Math.cos(rad));
  e.y = Math.round(RING_CENTER.y - RING_RADIUS * Math.sin(rad));
});

/* 星空背景：随机星点，约 1/3 会闪烁（d 为闪烁动画的随机延迟） */
function makeStars() {
  var stars = [];
  for (var i = 0; i < 46; i++) {
    stars.push({
      id: i,
      x: Math.round(Math.random() * 738),
      y: Math.round(Math.random() * 1500),
      s: Math.random() < 0.78 ? 3 : 5,
      o: (0.2 + Math.random() * 0.55).toFixed(2),
      tw: Math.random() < 0.33,
      d: (Math.random() * 3).toFixed(1)
    });
  }
  return stars;
}

function loadProfile() {
  var p = Gaming.getProfile();   /* 规则⑥收敛：不再裸读 pm_profile（首读即触发曲线迁移，显示与新曲线一致） */
  var level = Gaming.levelOf(p.exp);
  return {
    exp: p.exp, level: level,
    cur: p.exp - Gaming.expForLevel(level),   /* 当前级内已修（曲线化） */
    lastSign: p.lastSign || ""
  };
}
function todayStr(d) {
  var t = d || new Date();
  /* 补零对齐全库 "YYYY-MM-DD" 约定：旧实现不补零（"2026-10-5"）致连签判定串永不命中（自查 H6d/H6e） */
  return t.getFullYear() + "-" + ("0" + (t.getMonth() + 1)).slice(-2) + "-" + ("0" + t.getDate()).slice(-2);
}
/* 兼容旧档：lastSign/lastSignPrev 曾以不补零格式落库，比较前归一化（写入即自愈） */
function normDate(s) {
  var m = String(s || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return String(s || "");
  return m[1] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[3]).slice(-2);
}

/* 当前修炼形象：形象坊选择，存 Store 设置 figure（FR-F1/F2）。
*自定义分身（上传照片炼化，Store 设置 customFigure）存在则并入候选首位 */
function loadFigure() {
  var custom = Store.getSetting("customFigure", null);
  var figs = (custom && custom.img) ? [custom].concat(CONFIG.figures || []) : (CONFIG.figures || []);
  var key = Store.getSetting("figure", CONFIG.defaultFigure);
  return figs.filter(function (f) { return f.key === key; })[0] || figs[0] || { key: "", name: "小合", img: "", desc: "" };
}

Page({
  data: {
    themeClass: Theme.pageClass(),
    sysReply: "",   // P1 小合：首页输入框下方的人格回复气泡
    host: app.globalData.host,
    hostTitle: "",  // W-2：修行头衔（profile 页可自定义，留空不显示署名后缀）
    level: 1, cur: 0, expMax: GAMING.levelCostBase,
    gold: 12850,
    signed: false,
    notice: { date: "", ready: false, todos: 0, ymd: "", expense: 0, weather: "" },
    entries: ENTRIES,
    stars: makeStars(),
    input: "",
    /* 指令类型（1.2.1 用户 10-31 三改）：恢复「智能」为默认，选了类型才锁死专职。
       演进：1.2.0 前默认「全部（自动判断）」→ 1.2.0 用户 10-29 改为默认停「记账」恒强制
       → 1.2.1 用户 10-31 再改回：长语句场景下恒强制让记账受影响（「明天交方案」
       这类句子在记账口径里被改判来改判去），确认「默认全部拿回来」——
       默认=智能自判（引擎本地优先，各段自己归位）；用户点「记账/待办/习惯」
       = 明确指令，锁死专职口径，页面层不再做任何跨类改判。 */
    cmdTypes: ["智能", "记账", "待办", "习惯"],
    cmdHints: ["随便说，自动分账/待办/习惯", "如：奶茶 13", "如：明天交房租 2000", "如：喝水 30天"],
    cmdIdx: 0,
    cmdMenu: false,      /* 选项浮层是否展开（2026-10-25：改成自绘上弹，不再调系统 picker） */
    figure: loadFigure(),
    /* 今日习惯卡片（2026-10-25 版本A · 用户选「首页卡片」方案）。
       形态是横向芯片条：高度恒定，习惯再多也只是横向滑动，不会把环形顶下去。
       空态不再整块隐藏——藏着新用户就不知道有这个功能（用户 10-25 指出）。 */
    habit: { hasAny: false, total: 0, todayCount: 0, items: [] },
    habitSuggest: ["跑步", "读书", "喝水"]
  },

  onShow: function () {
    Theme.apply(this);
    if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });   /* 自查意见 P2-1：朋友圈菜单声明与晨记页对齐 */
    var p = loadProfile();
    this.setData({
      host: app.globalData.host,
      hostTitle: (function () { try { return Store.getSetting("hostTitle", "") || ""; } catch (e) { return ""; } })(),
      level: p.level, cur: p.cur,
      signed: normDate(p.lastSign) === todayStr(),
      figure: loadFigure()   // 形象坊改选后返回首页即时生效
    });
    this.refreshNotice();
    this.loadHabits();
  },

  /* 今日习惯卡片：口径全部来自 utils/habitslib.js，与习惯页同源。
*不截断条数——芯片条横向滚动，卡片高度恒定。
*2026-10-26：只取近 200 天。以前是全量读，导入几千条账单后
*每刷一次都要把所有月份分片解一遍，"点打卡半天才变色"就是这么来的。 */
  loadHabits: function () {
    var self = this;
    var since = new Date();
    since.setDate(since.getDate() - 200);
    var p2 = function (n) { return n < 10 ? "0" + n : "" + n; };
    /* 注意不能用 Habits.dayKey：那是习惯模块内部的短格式（2026-9-26），
       和事件的 date 字段（2026-09-26）不是一套，混用会一条都读不到。 */
    var from = since.getFullYear() + "-" + p2(since.getMonth() + 1) + "-" + p2(since.getDate());
    Store.listEvents({ type: "habit", fromDate: from }).then(function (events) {
      self.setData({ habit: Habits.forCard(Habits.build(events)) });
    }).catch(function () {
      /* 取不到就走空态（提示 + 示例芯片），首页不该因为一块卡片报错 */
      self.setData({ habit: { hasAny: false, total: 0, todayCount: 0, items: [] } });
    });
  },

  /* 卡片上直接打卡：打完就地刷新，不用进习惯页。
*2026-10-26 用户 B3「点了没反应或等很久」：
*① 落库要重读全部记录，等它回来才变色 → 先就地翻状态（乐观更新）
*② 已完成的再点 = 取消打卡（以前是再加一条记录，越打越多） */
  onHabitCheck: function (e) {
    var self = this;
    var name = e.currentTarget.dataset.name;
    if (!name) return;
    var cur = (this.data.habit.items || []).filter(function (x) { return x.name === name; })[0];
    var wasDone = !!(cur && cur.todayDone);

    this._flipHabit(name, !wasDone);   /* 立刻可见，不等存储 */
    var op = wasDone
      ? Habits.removeCheckin(name, Habits.dayKey(new Date()))
      : Habits.checkin(name);
    return op.then(function () { self.loadHabits(); });
  },

  /* 乐观翻状态：只改这一条 + 今日计数，其它字段原样带过 */
  _flipHabit: function (name, done) {
    var h = this.data.habit;
    if (!h || !h.items || !h.items.length) return;
    var items = h.items.map(function (it) {
      if (it.name !== name) return it;
      var copy = {};
      for (var k in it) { if (Object.prototype.hasOwnProperty.call(it, k)) copy[k] = it[k]; }
      copy.todayDone = done;
      return copy;
    });
    var today = 0;
    items.forEach(function (it) { if (it.todayDone) today++; });
    var next = {};
    for (var k2 in h) { if (Object.prototype.hasOwnProperty.call(h, k2)) next[k2] = h[k2]; }
    next.items = items;
    next.todayCount = today;
    this.setData({ habit: next });
  },

  /* 空态示例芯片：点一下 = 建习惯（只登记，不打卡，2026-10-25 用户「统一」口径）。
*建完立刻出现在卡片上（未完成态），用户再点一下才是打卡——
*和输入框建习惯一个行为，不再有"点示例就替你打了今天的卡"的暗门。 */
  onHabitSuggest: function (e) {
    var self = this;
    Habits.registerFromEvent({ type: "habit", category: e.currentTarget.dataset.name })
      .then(function () { self.loadHabits(); });
  },

  goHabits: function () { wx.navigateTo({ url: "/pages/habits/habits" }); },

  /* 公告条：真实数据（今日待办数 + 昨日支出 + 实时天气）。
*天气走 30 分钟缓存，与基础数据并行不阻塞公告先出；
*失败静默省略天气段（不再显示「天气接入中」占位）。
*_noticeSeq 防竞态：公告被刷新后，迟到的旧天气结果不得覆盖新公告 */
  refreshNotice: function () {
    var self = this;
    var seq = (this._noticeSeq = (this._noticeSeq || 0) + 1);
    var now = new Date();
    var yest = new Date(now.getTime() - 86400000);
    /* 1.1.2（用户 10-28「相关数据是否都加上链接」）：这条原来是整串纯文字，
       里面的「今日待办 N 项」「昨日支出 ¥X」都是别处的数据，却点不动。
       一行里三个数分属三个页面，整条点击没法决定去哪，所以拆成三段各带入口。 */
    var ymd = yest.getFullYear() + "-" + ("0" + (yest.getMonth() + 1)).slice(-2) + "-" + ("0" + yest.getDate()).slice(-2);
    function apply(notice) {
      if (seq !== self._noticeSeq) return;   /* 过期结果丢弃 */
      self.setData({ notice: notice });
    }
    Promise.all([
      Store.todayTodos(now),
      Store.listEvents()
    ]).then(function (r) {
      /* 2026-10-28 P2：昨日支出改走 statslib.sumDay——与统计页、晨记、我的同一口径。
*原来用 sumAmount 单独查一天，看似简单，实则是第四套手写边界。 */
      var yestSum = Stats.sumDay(r[1], yest);
      var base = {
        date: ("0" + (now.getMonth() + 1)).slice(-2) + "-" + ("0" + now.getDate()).slice(-2),
        todos: r[0],
        ymd: ymd,
        expense: Math.round(yestSum.expense),
        weather: "",
        ready: true
      };
      var city = Store.getSetting("city", "北京");
      Weather.fetchWeather(city).then(function (w) {
        var temp = w && w.current && w.current.temperature_2m;
        base.weather = (w && w.city ? w.city : city) + " " + (w && w.text ? w.text : "")
                + (typeof temp === "number" ? " " + Math.round(temp) + "℃" : "");
        apply(base);
      }).catch(function () {
        apply(base);   /* 静默降级：断网/域名校验时不占位 */
      });
    });
  },

  /* 公告条三段各自的去处（拆开之后才知道这一下点的是哪个数） */
  goTodayTodos: function () { wx.navigateTo({ url: "/pages/tasks/tasks?seg=today" }); },
  goYestLedger: function (e) {
    var d = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.ymd) || "";
    /* 日期严格校验：拿不到就是刷新时序问题，宁可不带参数也别拼出 ?date=undefined 把整页筛空 */
    wx.navigateTo({ url: "/pages/ledger/ledger" + (/^\d{4}-\d{2}-\d{2}$/.test(d) ? "?date=" + d : "") });
  },
  goLocation: function () { wx.navigateTo({ url: "/pages/location/location" }); },

  offStore: null,
  onUnload: function () { if (this.offStore) this.offStore(); },

  /* v1.0.1：首页分享入口——微信转发按页配置，此前只有晨记页可转发；
*补首页 onShareAppMessage（发给朋友）+ onShareTimeline（朋友圈），
*让任意用户停在首页即可随手转发拉新。path 落首页，新用户点开即见主界面 */
  onShareAppMessage: function () { return Share.message("home"); },
  onShareTimeline: function () { return Share.timeline("home"); },


  onEntryTap: function (e) {
    var key = e.currentTarget.dataset.key;
    var entry = ENTRIES.filter(function (x) { return x.key === key; })[0];
    if (!entry) return;
    if (entry.type === "page") { wx.navigateTo({ url: entry.path }); return; }
    if (entry.type === "sign") { this.doSign(); return; }
    /* future：后续冲刺上线的入口 */
    wx.showToast({ title: CONFIG.callout + "「" + entry.label + "」后续冲刺上线", icon: "none" });
  },

  /* 点头像/称呼进「我的」 */
  goProfile: function () {
    wx.navigateTo({ url: "/pages/profile/profile" });
  },

  /* 右上角齿轮进「设置」（2026-10-25 版本A · 用户 R1）
*注意：入口按钮必须用 catchtap——header 整块绑的是 goProfile，
*用 bindtap 会先冒泡到 header，点齿轮反而跳进「我的」页。 */
  goSettings: function () {
    wx.navigateTo({ url: "/pages/settings/settings" });
  },

  /* 点中央修炼形象进形象坊（FR-F1） */
  goFigure: function () {
    wx.navigateTo({ url: "/pages/figure/figure" });
  },

  doSign: function () {
    var host = this.data.host;
    /* 规则⑥收敛：整对象读（Gaming.getProfile 内含曲线迁移 + curveV 打标），杜绝直写旁路
*——原直写缺 curveV 会致新用户首读经验被迁移逻辑误放大（自查 P2-1） */
    var p = Gaming.getProfile();
    var today = todayStr();
    if (normDate(p.lastSign) === today) {
      wx.showToast({ title: "今天已经签过啦", icon: "none" });
      return;
    }
    var beforeLevel = Gaming.levelOf(p.exp || 0);
    p.exp = (p.exp || 0) + GAMING.expPerSign;
    p.lastSign = today;
    /* 连续签到：昨天签过则 +1，否则重新计 1（两侧日期串均补零，且兼容旧档不补零格式） */
    var ystr = todayStr(new Date(Date.now() - 86400000));
    p.streak = (normDate(p.lastSignPrev) === ystr) ? (p.streak || 0) + 1 : 1;
    p.lastSignPrev = today;
    Gaming.saveProfile(p);   /* 唯一写入口：curveV 打标 + 未知字段（uid/medals/gold）不丢 */
    var level = Gaming.levelOf(p.exp);
    var up = level > beforeLevel ? "，升级至 Lv." + level : "";
    this.setData({ signed: true, level: level, cur: p.exp - Gaming.expForLevel(level) });
    wx.showToast({ title: CONFIG.callout + host + "签到成功，经验+" + GAMING.expPerSign + up, icon: "none" });
  },

  onInput: function (e) { this.setData({ input: e.detail.value }); },

  /* 指令栏：回车即入库（S3.1 按用户反馈去掉预览步骤） */
  /* 类型选择（2026-10-25 用户）：点一下在输入框上方浮出选项，选中即收起。
*不用系统 picker 是因为它会盖住半屏、还得点"确定"，选一个词不值这个成本。 */
  toggleCmdMenu: function () { this.setData({ cmdMenu: !this.data.cmdMenu }); },
  closeCmdMenu: function () { this.setData({ cmdMenu: false }); },
  onCmdPick: function (e) {
    this.setData({ cmdIdx: parseInt(e.currentTarget.dataset.idx, 10) || 0, cmdMenu: false });
  },

  onSend: function () {
    var self = this;
    if (this.data.cmdMenu) this.setData({ cmdMenu: false });
    var text = String(this.data.input || "").trim();
    if (!text) { wx.showToast({ title: "向系统下达一条指令吧", icon: "none" }); return; }
    /* 1.2.0：只剩符号/表情（「……」「😀😀」）不算内容。
       默认「记账」会恒加前缀，前缀让句子看起来"有内容"，于是存进一条名叫「……」的笔记。
       这种一眼是误触的记录，不如当场提示。 */
    if (!/[0-9a-zA-Z\u4e00-\u9fa5]/.test(text)) {
      wx.showToast({ title: "说点具体的吧，比如「奶茶 13」", icon: "none", duration: 1600 });
      return;
    }
    /* 1.2.0 二次回归 BUG-04（2026-10-29）：「test@#$%^&*()_+」落成一条笔记。
       上面那条只拦「一个字母数字汉字都没有」的，敲键盘乱按几下总会带几个字母，于是放行 → 脏记录进库。
       乱码的特征是**没有中文、符号占大头**：正常输入（英文句子「buy coffee 13」、
       型号「iPhone15 5999」、金额）符号都很少，带中文的更不可能是乱码。 */
    var hanN = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    var symN = (text.match(/[^\s0-9a-zA-Z\u4e00-\u9fa5]/g) || []).length;
    var letterN = (text.match(/[a-zA-Z]/g) || []).length;
    if (hanN === 0 && symN >= 3 && letterN <= 6) {
      wx.showToast({ title: "这看起来像乱码，说点具体的吧", icon: "none", duration: 1600 });
      return;
    }
    /* W-bugfix(用户10-19)：防重锁——真机连点/事件双触发会重复落库（同一句话记 4 遍），上一次落库未完成前忽略点击 */
    /* 2026-10-25：上锁期间也要给可见反馈——静默 return 会让用户觉得"点了没反应" */
    if (this._saving) { wx.showToast({ title: "上一条还在处理", icon: "none", duration: 1200 }); return; }
    this._saving = true;
    /* 2026-10-31 真机复测「一直显示上一条还在处理」：两个真机因素叠加——
       ① 云 AI 解析 3~6 秒（P95≈4.5s），期间界面完全静默，用户以为没反应就再点，
          第二点起每次都弹锁提示；tab 页实例常驻，锁卡一次 = 整个会话每次点击都弹。
       ② 防御性兜底：发送期间给 loading 遮罩（用户看得见"在处理"，也点不出第二次）；
          锁加 10 秒自动释放定时器（远长于 AI 6s 前端超时）——真机上无论出现任何未知挂起，
          锁最多锁 10 秒，永远不会把会话锁死。 */
    var self2 = this;
    if (this._savingTimer) { clearTimeout(this._savingTimer); this._savingTimer = null; }
    this._savingTimer = setTimeout(function () {
      self2._saving = false;
      self2._savingTimer = null;
      if (wx.hideLoading) wx.hideLoading();
    }, 10 * 1000);
    var release = function () {
      self._saving = false;
      if (self._savingTimer) { clearTimeout(self._savingTimer); self._savingTimer = null; }
    };
    if (wx.showLoading) wx.showLoading({ title: "解析中…", mask: true });
    /* 1.2.0 二次回归 BUG-09（2026-10-29）：连点提交时后续输入被清空。
       旧实现在完成回调里无条件 setData({input:""})——第一次落库完成时，
       用户已经往里打了第三句，被一起清掉（同一 tick 连点必现）。
       现在只清「自己消费掉的那段」：输入框内容仍是这次提交的原文才清，
       已经被改写（用户又打了字）就保持不动。 */
    var sent = text;
    var clearSent = function (patch) {
      var p = patch || {};
      if (String(self.data.input || "").trim() === sent) p.input = "";
      self.setData(p);
    };
    /* 类型语义（1.2.1）：默认「智能」= 原文直传引擎自判；选三项 = 前缀锁死专职。
       1.2.0 B-02/B-03 跨类改判已随专职模式删除（选谁锁死谁）。 */
    var forced = this.data.cmdIdx;
    if (!(forced >= 0 && forced < this.data.cmdTypes.length)) forced = 0;
    var cmdName = forced > 0 ? this.data.cmdTypes[forced] : "";
    if (cmdName) text = cmdName + " " + text;
    /* 版本 K 兜底（修版本 J 两缺陷）：① reject 不再传播（J 的 race 只防挂起
       不防立刻失败，reject 直达页面 catch=「解析失败」toast），转本地直解兜底；
       ② 兜底用原文 sent 直解并过 biasEvents 归位（J 丢 goal 的根因）。
       解析错误写本地诊断日志（环形20条，设置页可复制） */
    var parseP;
    var parseT0 = Date.now();   /* 版本L2 埋点：真机「变慢」要有数据——每句记来源+耗时 */
    try { parseP = AIParser.parseMulti(text); }
    catch (eSync) { parseP = Promise.reject(eSync); }
    var fallbackLocal = function () {
      var fb = [];
      /* 用原文 sent 直解（不带我们加的前缀），归位交给 biasEvents——
         否则「习惯 习惯背单词30天」双重前缀、名称残渣 */
      try { fb = (Parser.localParseMulti ? Parser.localParseMulti(sent, new Date()) : null) || []; }
      catch (eW) { fb = []; }
      try { fb = AIParser.biasEvents(fb, cmdName, sent, new Date()) || fb; } catch (eB) {}
      return fb;
    };
    var logParseErr = function (err) {
      try {
        var logs = wx.getStorageSync("pm_parse_errlog") || [];
        if (!logs.push) return;
        logs.push({
          t: Date.now(),
          kind: "err",
          input: String(sent).slice(0, 60),
          mode: cmdName || "智能",
          err: String((err && (err.errMsg || err.message)) || err).slice(0, 200)
        });
        while (logs.length > 20) logs.shift();
        wx.setStorageSync("pm_parse_errlog", logs);
      } catch (eL) {}
    };
    var settled = false;
    var guarded = parseP.then(function (evs) {
      settled = true;
      /* 版本L2 埋点：成功也入环（kind=ok，带来源 ai/rule + 耗时 ms）。
         「智能越来越慢」靠这个定位：ms 大且 src=ai → 本地没接住掉云了，
         ms 小且 src=rule → 慢在别处（渲染/存储），一眼分流 */
      try {
        var lg = wx.getStorageSync("pm_parse_errlog") || [];
        if (lg.push) {
          lg.push({
            t: Date.now(), kind: "ok",
            input: String(sent).slice(0, 40),
            mode: cmdName || "智能",
            src: AIParser.lastSource ? AIParser.lastSource() : "?",
            ms: Date.now() - parseT0
          });
          while (lg.length > 20) lg.shift();
          wx.setStorageSync("pm_parse_errlog", lg);
        }
      } catch (eTelemetry) {}
      return evs;
    });
    parseP = Promise.race([
      guarded.catch(function (err) {
        logParseErr(err);
        return fallbackLocal();
      }),
      new Promise(function (resW) {
        setTimeout(function () {
          if (!settled) resW(fallbackLocal());
          else resW([]);
        }, 8000);
      })
    ]);
    parseP.then(function (evs) {
      /* 1.2.1：B-02/B-03 跨类改判已删；显式选「记账」就按记账口径落 */
      /* 发完回到默认「智能」：停在「习惯」上接着说下一句，很容易把一笔账记成习惯。
         类型栏一直显示当前值，复位不会让人意外。 */
      self.setData({ cmdIdx: 0 });
      /* P1 小合：闲聊/无法解析 → 展示人格回复气泡（而非生硬报错） */
      if (!evs.length) {
        var chat = AIParser.lastReply();
        if (chat) { clearSent({ sysReply: chat }); }
        else wx.showToast({ title: "没有需要记录的内容", icon: "none" });
        /* 该分支只有气泡没有 toast——toast 会自动顶掉 loading，气泡不会，必须手动收 */
        if (wx.hideLoading) wx.hideLoading();
        release();
        return;
      }
      return Store.listEvents({ type: "todo" }).then(function (todos) {
        /* 2026-10-26 用户 B4：重复收录没有生成新记录，却照样加了经验值。
           经验该按"真正新增了几条"给，不是按"解析出几条"给。
           记账不做去重——一天两杯一模一样的咖啡是真实存在的。 */
        var rules = {};
        try { rules = Habits.getRules() || {}; } catch (e) { rules = {}; }
        var isDup = function (ev) {
          if (!ev) return false;
          if (ev.type === "habit") {
            var nm = ev.category || ev.text || "";
            if (!nm) return false;
            if (ev.goal || ev.note) return false;   /* 带目标/备注 = 有意更新设置，不算重复 */
            return !!rules[nm];
          }
          if (ev.type === "todo") {
            var sig = JSON.stringify(ev.repeat || null);
            var st = ev.start || "";
            return (todos || []).some(function (x) {
              /* 1.2.0：到期日也参与判重。「10月29号拿快递」和「11月3号拿快递」
*内容一样但日期不同，是两个任务；原来只比内容 → 第二条被当成重复，
*用户看到的是「没录进去」。 */
              return !x.done && (x.text || x.raw || "") === (ev.text || "")
                && JSON.stringify(x.repeat || null) === sig && (x.start || "") === st
                && DUE.sameDue(x, ev);
            });
          }
          return false;
        };

        var fresh = [], dups = 0;
        evs.forEach(function (ev) { if (isDup(ev)) dups++; else fresh.push(ev); });

        /* 词库学习不能被去重挡掉：用户手动选「习惯」是一次明确纠正，
           重复建同一个习惯恰恰是最强的纠正信号（2026-10-26 回归）
           1.2.0：按类型名判断，不按下标（下标会随选项增删漂移） */
        if (cmdName === "习惯") {
          evs.forEach(function (ev) {
            if (ev.type === "habit" && ev.category) Nlulearn.learn(ev.category);
          });
        }

        if (!fresh.length) {
          clearSent();
          release();
          wx.showToast({ title: "这些都已经收录过了", icon: "none" });
          return null;
        }

        return Promise.all(fresh.map(function (ev) {
          /* A6（改版2）：首页一句话记账同样带账户——取 ledger 记住的 lastAccount（不选则不写该字段） */
          if ((ev.type === "expense" || ev.type === "income") && Store.getSetting("lastAccount", "")) {
            ev.account = Store.getSetting("lastAccount", "");
          }
          return (ev.type === "habit"
            /* 统一口径（2026-10-25 用户）：建习惯不打卡——只登记设置并投影长期待办，
               当天打没打卡由用户自己在卡片上点。跟待办页路径一个行为。
               手动选「习惯」= 一次明确纠正，记进个人词库（攒够 2 次下次就自动认）。 */
            ? Habits.registerFromEvent(ev).then(function (r2) {
                return r2;
              })
            : Store.addEvent(ev)
          );
        })).then(function () {
          var gain = GAMING.expPerRecord * fresh.length;
          var g = Gaming.addExp(gain);
          /* 1.1.1-N6：旧实现给每条都拼「¥金额」，待办（如「明天买书50」）也显示成
*「已记录：买书 ¥50」，看着像已经记了账。改为按类型说话：账目才带钱，
*待办/习惯用括号点明身份。 */
          var brief = fresh.map(function (e) {
            if (e.type === "todo") return e.text + "（待办）";
            if (e.type === "habit") return e.text + "（习惯）";
            if (typeof e.amount === "number") return e.text + (e.type === "income" ? " +¥" : " ¥") + e.amount;
            return e.text;
          }).join("，");
          var rep = AIParser.lastReply();
          clearSent({ level: g.level, cur: g.cur, sysReply: rep || "" });
          self.refreshNotice();
          /* 2026-10-26 用户 B2：建完习惯首页横条不出现，得切页回来才刷新 */
          self.loadHabits();
          var dupTip = dups ? "（跳过重复 " + dups + " 条）" : "";
          /* 1.2.0：没写金额的句子会被存成笔记（不猜金额，避免 0 元假账）。
             1.2.1：提示不再限定「记账」模式——智能模式下整句落笔记同样要点明，
             否则用户以为「记进去了」，月底对账才发现少了。 */
          var noAmt = (fresh.length
            && fresh.every(function (e) { return e.type === "note"; }))
            ? "（没看到金额，存成笔记了；要记成待办请切「待办」）" : "";
          wx.showToast({
            title: rep ? rep + "（经验+" + gain + (g.leveledUp ? "，升级至 Lv." + g.level : "") + "）"
                       : CONFIG.callout + "已记录：" + brief + "（经验+" + gain + (g.leveledUp ? "，升级至 Lv." + g.level : "") + "）" + dupTip + noAmt,
            icon: "none", duration: 2600
          });
          release();
        });
      });
    }).catch(function () { release(); wx.showToast({ title: "解析失败，换个说法试试", icon: "none" }); });
  }
});

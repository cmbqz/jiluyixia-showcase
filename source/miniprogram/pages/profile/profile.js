/* 我的 · 宿主档案（S2→S4.3 系统面板化 + 改版1 档案身份）
 小说系统风信息归类：
   档案行（微信头像授权/立绘 · 称呼 · Lv 徽标 · NO.专属编号——首进发号终身绑定）
   修行面板（境界 · 等级 · 连续签到 · 累计修为 + 成就图鉴 6 勋章，首亮日期永久存档）
   宿主足迹（本月记账笔数/支出/收入、待办完成数——来自统一事件流）
   数据管理（备份 v1.1 导出文件/导入，档案与全部设置随备份走）
   系统设置（称呼自定义 · AI 开关 · 主题入口）
 规则：pm_profile 读写一律走 gaming.js（唯一写入口）
 */
var app = getApp();
var CONFIG = app.globalData.config;
var GAMING = CONFIG.gamification;
var Store = require("../../utils/store.js");
var Gaming = require("../../utils/gaming.js");
var Privacy = require("../../utils/privacy.js");   /* 换头像/复制编号失败时把原因说人话 */
var S = require("../../utils/savinglib.js");       /* 1.1.1-F5：「我的」显示攒钱与可用余额 */
var Debt = require("../../utils/debtlib.js");      /* 1.1.2-P0：删欠款时按血缘反查待办，不再只信 todoId */
var Acc = require("../../utils/accountlib.js");    /* 1.1.2-P2：账户与期初的唯一实现，与记账页资产页共用 */
var Stats = require("../../utils/statslib.js");    /* 1.1.2-P2：本月收支口径唯一来源，与统计页/晨记共用 */
var Habits = require("../../utils/habitslib.js");  /* 1.2.0：成就「恒心」要最长习惯连击，与习惯页同源 */
var Theme = require("../../utils/theme.js");

function pad(n) { return n < 10 ? "0" + n : "" + n; }
function ymdOf(d) {
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

/* 成就图鉴的定义已整体迁到 utils/gaming.js（1.2.0）：页面原来自己存一份 MEDALS、
 自己比一遍阈值，别的页面想展示同一批成就要再抄一次。现在页面只提供指标。 */

Page({
  data: {
    themeClass: Theme.pageClass(),
    host: "",
    curTheme: "青空白昼",
    /* 档案行 */
    avatar: "",
    uid: "",                 /* 专属编号（首次进页发号，终身绑定随备份迁移） */
    level: 1, cur: 0, expMax: GAMING.levelCostBase,
    realm: Gaming.realmOf(1),
    /* 修行面板 */
    totalExp: 0, streak: 0, signedToday: false,
    stageCn: "前期一层", nextRealm: "", realmGap: 0,
    todoRate: "—", habitCount: 0, gold: 0,
    medalGroups: [], medalLit: 0, medalTotal: 0, medalDefs: 0,
    /* 宿主足迹 */
    stat: { bills: 0, expense: 0, income: 0, todosDone: 0, todosAll: 0 },
    /* A6（改版2）：资产总览（余额 = 期初 + 该账户收入 − 支出） */
    assets: { list: [], total: "0.00" },
    /* 欠款管理（用户 2026-10-04 23:59 确认）：pm_setting_debts 随备份走 */
    debtOpen: false,
    debts: [], debtTotal: "0.00",
    /* 1.1.1-F5：攒钱（罐里贴了标签的钱）与可用（资产合计 − Σ罐）。
       没有目标时整行不显示，不占版面 */
    saving: { has: false, savedText: "0.00", count: 0, availText: "0.00", text: "还没定目标 · 去建一个" }
  },

  onShow: function () {
    Theme.apply(this);
    /* 2026-10-25 版本A：「我的」页只留身份相关。数据管理 / 系统设置 / 主题
       已迁到「设置」页，故此处不再回显 aiOn 与主题名。
       直接打开「我的」时也要能改称呼与头衔，所以 host / hostTitle 仍在此回显。 */
    this.setData({
      host: app.globalData.host,
      hostTitle: Store.getSetting("hostTitle", ""),
      uid: Gaming.ensureUid(),
      avatar: this.resolveAvatar()
    });
    this.refresh();
  },

  /* 头像解析：avatarSrc 设置（微信授权/上传图）→ 当前修炼形象（自定义分身或预设立绘） */
  resolveAvatar: function () {
    var src = "";
    try { src = Store.getSetting("avatarSrc", "") || ""; } catch (e) {}
    if (src) return src;
    var custom = Store.getSetting("customFigure", null);
    if (custom && custom.img) return custom.img;
    var key = Store.getSetting("figure", CONFIG.defaultFigure);
    var hit = null;
    (CONFIG.figures || []).forEach(function (f) { if (f.key === key) hit = f; });
    return (hit && hit.img) || "";
  },

  refresh: function () {
    var self = this;
    var p = Gaming.getProfile();   /* 规则⑥：档案读写统一走 gaming */
    var view = Gaming.viewOf(p.exp);
    var info = Gaming.realmInfoOf(p.exp);   /* 境 · 层（1..9） · 距下一境 */
    var TIER_CN = ["前期", "中期", "后期"];           /* 一境三等 */
    var LAYER_CN = ["一", "二", "三"];                /* 每等三层 */
    var today = new Date();
    var todayStr = today.getFullYear() + "-" + pad(today.getMonth() + 1) + "-" + pad(today.getDate());

    /* 足迹统计：本月收支 + 全部事件分类统计。
     2026-10-28 P2：本月收支改走 statslib.sumMonth——与统计页、晨记同一口径。
     原来这里是两次 sumAmount + 一次 listEvents 并行，等于把同一个月读了第三遍，
     而且 sumAmount 与 statslib 对「字符串金额 / date 与 ts 打架」的处理并不一致。 */
    Store.listEvents().then(function (all) {
      all = all || [];
      var ms = Stats.sumMonth(all, today);
      var bills = all.filter(function (e) { return e.type === "expense" || e.type === "income"; });
      /* 2026-10-28 收口：完成率只走 statslib.todoRate（口径＝只算一次性待办）。
       原来这里自己 filter 一遍，与统计页的 todoReview 分母不同（那边含循环待办），
       同一个「完成率」两页显示两个数——用户说的「改了这边那边没动静」就是这类。 */
      var tr = Stats.todoRate(all);
      var todosDone = tr.done;
      self.setData({
        host: app.globalData.host,
        level: view.level,
        cur: view.cur,
        expMax: view.step,
        realm: view.realm,
        totalExp: p.exp,
        streak: view.streak,
        gold: p.gold || 0,
        signedToday: p.lastSign === todayStr,
        stageCn: (TIER_CN[Math.min(2, Math.floor((info.stage - 1) / 3))] || "前期") +
                 (LAYER_CN[(info.stage - 1) % 3] || "一") + "层",
        nextRealm: info.nextRealm,
        realmGap: info.gapExp,
        todoRate: tr.rate === null ? "—" : tr.rate + "%",
        habitCount: all.filter(function (e) { return e.type === "habit"; }).length,
        stat: {
          bills: bills.length,
          expense: ms.expense,
          income: ms.income,
          todosDone: todosDone,
          todosAll: tr.total
        }
      });
      /* 成就图鉴（1.2.0）：只在这里算指标，判定交给 Gaming.syncMedals。
       新增四个指标是这轮新成就需要的，全部从同一个 _all 事件流里算，不多读一次库：
         ledgerDays  —— 记账天数（不同日期数），区分「一笔大额」与「天天记账」
         habitStreak —— 最长习惯连击（与习惯页同一个 habitslib）
         savingIn    —— 累计攒进罐里的钱（与攒钱页同一个 savinglib）
         savingGoals —— 已达成目标个数 */
      var daySet = {}, habitEvs = [];
      all.forEach(function (e) {
        if (!e) return;
        if (e.type === "habit") habitEvs.push(e);
        if (e.type !== "expense" && e.type !== "income") return;
        var k = String(e.date || "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) {
          var t = Number(e.ts);
          k = (isFinite(t) && t > 0) ? ymdOf(new Date(t)) : "";
        }
        if (k) daySet[k] = 1;
      });
      var habitStreak = 0;
      try {
        Habits.build(habitEvs).list.forEach(function (h) {
          if (h && h.streak > habitStreak) habitStreak = h.streak;
        });
      } catch (err) { habitStreak = 0; }   /* 习惯数据异常不该连累整页刷新 */
      var svAll = S.summarize(all);
      self.judgeMedals({
        moneyCount: bills.length,
        ledgerDays: Object.keys(daySet).length,
        todoDone: all.filter(function (e) { return e.type === "todo" && e.done; }).length,
        habitCount: habitEvs.length,
        habitStreak: habitStreak,
        savingIn: svAll.totalSaved,
        savingGoals: svAll.rows.filter(function (r) { return r.done; }).length,
        monthBalance: ms.net,
        streak: view.streak,
        level: view.level
      });
      /* A6：资产总览随每轮刷新重算 */
      self.loadAssets();
    });
  },

  /* ---------- A6 资产总览（改版2）：余额 = 期初 + 该账户收入 − 支出 ----------
   1.1.2-P2（用户 10-28）：算法整体挪进 utils/accountlib.js，与记账页资产页
   调同一个 balances()。此前两页各存一份逐行相同的实现，改口径必漏一边。 */
  loadAssets: function () {
    var self = this;
    Store.listEvents().then(function (list) {
      var accounts = Acc.list();
      var bal = Acc.balances(list);
      var total = 0;
      var rows = accounts.map(function (a) {
        var v = Math.round(bal[a] * 100) / 100;
        total += v;
        return { name: a, bal: v.toFixed(2) };
      });
      self._assetEvents = list;        /* 改余额要拿同一批流水反推期初，不再重读 */
      self._assetsCtx = { bal: bal };  /* 只用于判断账户是否仍存在 */
      /* 1.1.1-F5：攒钱罐是「给钱贴标签」——罐里的钱仍在这张卡上，
         所以「合计」不动，另起一行说明「能动用多少」（可用 = 合计 − Σ罐）。
         口径与账目页/攒钱页共用 savinglib.summarize，三处不会各算一套 */
      var sum = S.summarize(list);
      var totalR = Math.round(total * 100) / 100;
      var avail = Math.round((totalR - sum.totalSaved) * 100) / 100;
      self.setData({
        assets: { list: rows, total: totalR.toFixed(2) },
        saving: {
          has: sum.count > 0,
          savedText: sum.totalSaved.toFixed(2),
          count: sum.count,
          availText: avail.toFixed(2),
          /* 1.1.2 入口修复（用户 10-28「找不到存钱罐入口」）：这一行原来按 has 决定
             是否渲染，而 has = 目标数 > 0 —— 没建过目标的用户永远看不到入口，
             建目标又只能在攒钱页里做，形成死循环。现在常显，文案由这里算好。 */
          text: sum.count > 0
            ? ("¥" + sum.totalSaved.toFixed(2) + " · " + sum.count + " 个目标")
            : "还没定目标 · 去建一个"
        }
      });
      self.loadDebts();
    });
  },

  /* 点账户 → 改当前余额（用户：用小程序前可能已有存款）。
   1.1.2-P2：流程与反推期初都在 accountlib，记账页资产页点账户走的是同一个函数，
   两页的能力、文案、校验从此不会各长一样。 */
  onAssetTap: function (e) {
    var self = this;
    var name = e.currentTarget.dataset.name;
    var ctx = this._assetsCtx;
    if (!name || !ctx || !(name in ctx.bal)) return;
    Acc.promptBalance(name, { events: this._assetEvents }, function () { self.loadAssets(); });
  },

  /* 长按账户：五项菜单（改当前余额 / 设期初 / 看流水 / 改名 / 删除） */
  onAssetLongpress: function (e) {
    var self = this;
    var name = e.currentTarget.dataset.name;
    if (!name) return;
    Acc.menu(name, { events: this._assetEvents }, function () { self.loadAssets(); });
  },

  /* 添加账户。原来写完存储没有回刷，资产卡要等下次进页才出现新账户——
   用户那句「改了这边，另一边没动静」最日常的一种。 */
  onAssetAdd: function () {
    var self = this;
    Acc.promptAdd(function () { self.loadAssets(); });
  },

  /* ---------- 欠款管理（用户 2026-10-04 23:59 确认）----------
   存 pm_setting_debts（exportAll 的 pm_setting_* 动态扫描原生覆盖 → 随备份迁移）。
   行内输入全部 bindblur 落库（避开 bindinput 逐键 setData 重渲染的光标重置坑）。
   还款提醒复用 A2 链路：提醒开 = 自动生成/更新「还款：X」待办（remind+dueTs），
   关 = 软删对应待办；变更后同步云端提醒清单（与 tasks.syncReminders 同款）。 */
  loadDebts: function () {
    var list = Store.getSetting("debts", []) || [];
    var total = 0;
    list.forEach(function (d) { total += parseFloat(d.amount) || 0; });
    this.setData({
      debts: list,
      debtTotal: (Math.round(total * 100) / 100).toFixed(2)
    });
  },

  /* 1.1.1-F5：攒钱行 → 攒钱页。1.1.2 起入口常显（不再要求先有目标），
     没有目标时点进去是攒钱页的空态 + 模板一键建目标。 */
  goSaving: function () {
    wx.navigateTo({ url: "/pages/saving/saving" });
  },

  onDebtOpen: function () { this.setData({ debtOpen: true }); },
  onDebtClose: function () { this.setData({ debtOpen: false }); },
  stopDebtBubble: function () { /* 弹层主体拦截冒泡（空串 catchtap 不可靠，用实名空函数） */ },

  /* 1.1.2-P1：欠款和还款待办是同一条链，界面却割在两处——开过提醒的欠款在待办里
   有一条「还款：X」，用户想核对只能自己翻。给一条直达。 */
  goDebtTodos: function () {
    this.setData({ debtOpen: false });
    wx.navigateTo({ url: "/pages/tasks/tasks?seg=all" });
  },

  /* 1.1.2（用户 10-28「相关数据是否都加上链接」）：修行面板四格里的数都在别处算，
   点了得能去看那些数怎么来的。支出/收入带 type 筛选——混排着看等于没筛。 */
  goMonthLedger: function (e) {
    var t = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.type) || "";
    var now = new Date();
    var y = now.getFullYear(), m = now.getMonth() + 1;
    var lastDay = new Date(y, now.getMonth() + 1, 0).getDate();   /* 本月最后一天，2 月也不会错 */
    var from = y + "-" + pad(m) + "-01";
    var to = y + "-" + pad(m) + "-" + pad(lastDay);
    var q = "?from=" + from + "&to=" + to + (t === "expense" || t === "income" ? "&type=" + t : "");
    wx.navigateTo({ url: "/pages/ledger/ledger" + q });
  },
  goAllTasks: function () { wx.navigateTo({ url: "/pages/tasks/tasks?seg=all" }); },
  goHabits: function () { wx.navigateTo({ url: "/pages/habits/habits" }); },
  /* 签到只在首页（六星里的「签」），从「我的」回去等于回根页，用 reLaunch 免得页栈越堆越深 */
  goHomeSign: function () { wx.reLaunch({ url: "/pages/home/home" }); },

  onDebtAdd: function () {
    var list = this.data.debts.concat([{ id: "debt_" + Date.now(), name: "", amount: "", due: "", remind: false, todoId: "" }]);
    this.saveDebts(list);
  },

  onDebtName: function (e) {
    var i = e.currentTarget.dataset.index;
    var list = this.data.debts.slice();
    list[i] = Object.assign({}, list[i], { name: String(e.detail.value || "").trim().slice(0, 12) });
    this.saveDebts(list);
  },

  onDebtAmount: function (e) {
    var i = e.currentTarget.dataset.index;
    var v = parseFloat(String(e.detail.value || "").trim());
    var list = this.data.debts.slice();
    list[i] = Object.assign({}, list[i], { amount: isNaN(v) ? 0 : Math.round(v * 100) / 100 });
    this.saveDebts(list);
  },

  onDebtDue: function (e) {
    var i = e.currentTarget.dataset.index;
    var list = this.data.debts.slice();
    list[i] = Object.assign({}, list[i], { due: e.detail.value || "" });
    this.saveDebts(list);
  },

  /* 还款提醒开关：开=生成/更新还款待办；关=软删待办 */
  onDebtRemind: function (e) {
    var i = e.currentTarget.dataset.index;
    var list = this.data.debts.slice();
    if (!list[i]) return;   /* 列表已刷新但点击事件还在飞（或下标越界）：别让 undefined.remind 崩整页 */
    var d = Object.assign({}, list[i], { remind: !list[i].remind });
    var self = this;
    this.syncDebtTodo(d).then(function (todoId) {
      d.todoId = todoId;
      list[i] = d;
      self.saveDebts(list);
      self.syncRemindersCloud();
    });
  },

  /* 还清移除（连带软删提醒待办） */
  /* 1.1.2-P0（用户 10-28「我把欠款删了，但是待办那里还有」）：
   原实现删除时只做 Store.deleteEvent(d.todoId)，信的是宿主里存的那个待办 id。
   但 todoId 会失效（从没写过 / 待办被用户长按删了 / 同一笔存在新旧两条），
   一失效就变成「欠款没了、提醒还在」。现在改为按血缘反查全删（debtlib.removeByDebt），
   并在弹窗里先报数，让用户知道会一起清掉几条提醒。 */
  onDebtDel: function (e) {
    var i = e.currentTarget.dataset.index;
    var self = this;
    var d = this.data.debts[i];
    if (!d) return;
    Debt.countTodosOf(d).then(function (n) {
      return new Promise(function (resolve) {
        wx.showModal({
          title: "还清「" + (d.name || "这笔欠款") + "」？",
          content: n
            ? "将从欠款清单移除，并清掉 " + n + " 条对应的还款提醒"
            : "将从欠款清单移除",
          confirmText: "还清了",
          success: function (m) { resolve(!!m.confirm); },
          fail: function () { resolve(false); }
        });
      });
    }).then(function (ok) {
      if (!ok) return;
      return Debt.removeByDebt(d).then(function (r) {
        /* 按 id 过滤而不是按下标：弹窗是异步的，这期间列表可能已经变过 */
        var list = self.data.debts.filter(function (x) { return !x || x.id !== d.id; });
        self.saveDebts(list);
        self.syncRemindersCloud();
        if (r.n) wx.showToast({ title: "已移除，同时清掉 " + r.n + " 条提醒", icon: "none" });
      });
    });
  },

  saveDebts: function (list) {
    Store.setSetting("debts", list);
    this.loadDebts();
  },

  /* 单笔欠款 ⇄ 还款待办 同步：返回 Promise<todoId>（未开提醒/未设还款日 = ""）
   1.1.2 真机反馈（用户 10-28）：「完成待办后主页那笔欠账还在」——
   待办上原来没记这笔欠款是谁，完成时无从对上号。现在建/改待办都带上 debtId，
   由 tasks 页在打勾时反查并移除（老待办没这个字段时按「还款：X」文案兜底，见 utils/debtlib）。 */
  syncDebtTodo: function (d) {
    var text = "还款：" + (d.name || "欠款");
    var create = function (dueTs) {
      return Store.addEvent({
        type: "todo", text: text, raw: text, due: d.due, dueTs: dueTs,
        remind: true, tags: ["欠款"], debtId: d.id
      }).then(function (ev) { return ev.id; });
    };
    if (d.remind && d.due) {
      /* iOS 安全解析：手动拆 Y-M-D，避免依赖 ISO 字符串 */
      var p = String(d.due).split("-");
      var dueTs = new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1, 9, 0, 0).getTime();
      /* 1.1.2-P0：todoId 可能指向一条已软删的记录——updateEvent 照样能改成功，
       于是开关看着是开的、待办列表里却一条都没有。先确认它还活着，不活就重建。 */
      var alive = d.todoId ? Store.getEvent(d.todoId) : null;
      if (alive && !alive.deleted) {
        return Store.updateEvent(d.todoId, { text: text, due: d.due, dueTs: dueTs, debtId: d.id })
          .then(function () { return d.todoId; })
          .catch(function () { return create(dueTs); });
      }
      return create(dueTs);
    }
    if (d.todoId) return Store.deleteEvent(d.todoId).then(function () { return ""; });
    return Promise.resolve("");
  },

  /* 与 tasks.syncReminders 同款：全量提醒清单推给 taskRemind 云函数（变更点触发，不挂 onShow） */
  syncRemindersCloud: function () {
    if (!wx.cloud || !wx.cloud.callFunction) return;
    var RemindLib = require("../../utils/remindlib.js");
    Store.listEvents().then(function (all) {
      wx.cloud.callFunction({
        name: "taskRemind",
        data: { action: "sync", items: RemindLib.collectReminders(all) }
      }).catch(function () { /* 静默：环境未部署时不断链 */ });
    });
  },

  /* ---------- 成就图鉴（1.2.0 扩为 5 维 × 12 成就 × 3 档） ----------
   判定与档位全在 Gaming.syncMedals：页面只把指标递进去，拿回分组视图。
   dLabel 由调用方传入（YYYY-MM-DD）；未传时 gaming 侧兜底成今天。 */
  judgeMedals: function (m, dLabel) {
    var v = Gaming.syncMedals(m, dLabel);
    this.setData({
      medalGroups: v.groups,
      medalLit: v.lit,
      medalTotal: v.total,
      medalDefs: v.defs
    });
  },

  onHostInput: function (e) {
    var v = String(e.detail.value || "").trim() || "宿主";
    app.setHost(v);
    this.setData({ host: v });
    wx.showToast({ title: CONFIG.callout + "称呼已更新为「" + v + "」", icon: "none" });
  },

  /* W-2（真机反馈）：修行头衔——首页 host 行署名后缀，随备份走（pm_setting_hostTitle）。
     留空 = 不显示后缀（铲掉旧硬编码「· 冬至」）；限 8 字防顶破首页行 */
  onTitleInput: function (e) {
    var v = String(e.detail.value || "").trim().slice(0, 8);
    Store.setSetting("hostTitle", v);
    this.setData({ hostTitle: v });
    wx.showToast({ title: v ? CONFIG.callout + "头衔已更新为「" + v + "」" : CONFIG.callout + "头衔已清空，首页不再显示署名", icon: "none" });
  },

  /* ---------- 档案行交互（改版1） ---------- */

  /* 点头像 = 换头像（2026-10-26 用户：点头像没反应）。
   原来靠 open-type="chooseAvatar" 的透明按钮，真机上不可靠且失败无声。
   现在点一下先给一个明确的三选一，再走 chooseMedia——每一步都有反馈。 */
  onAvatarTap: function () {
    var self = this;
    wx.showActionSheet({
      itemList: ["从相册选择", "拍照", "恢复修炼立绘"],
      success: function (res) {
        /* 部分安卓机型"划掉菜单"走的是 success 且 tapIndex = -1，
           不挡一下会直接弹相册——用户以为自己点错了 */
        if (res.tapIndex === undefined || res.tapIndex < 0) return;
        if (res.tapIndex === 2) {
          Store.setSetting("avatarSrc", "");
          self.setData({ avatar: self.resolveAvatar() });
          wx.showToast({ title: "已恢复立绘", icon: "none" });
          return;
        }
        self._pickAvatar(res.tapIndex === 1 ? ["camera"] : ["album"]);
      },
      fail: function (e) {
        /* 划掉不打扰；其它原因（极少见）要说出来，别再静默 */
        if (!/cancel/i.test(String((e && e.errMsg) || ""))) {
          wx.showToast({ title: "没能打开菜单：" + ((e && e.errMsg) || ""), icon: "none" });
        }
      }
    });
  },

  _pickAvatar: function (sourceType) {
    var self = this;
    if (this._pickingAvatar) return;
    this._pickingAvatar = true;
    /* 防重锁必须自带超时：万一 chooseMedia 既不 success 也不 fail
       （基础库异常时真的会这样），锁会一直卡着，之后每次点头像都是"没反应" */
    var guard = setTimeout(function () { self._pickingAvatar = false; }, 15000);
    var done = function () {
      clearTimeout(guard);
      self._pickingAvatar = false;
    };
    /* 版本K：先确保隐私授权——删小程序重进后授权记录清空，不预弹窗的话
     chooseMedia 直接 fail "privacy permission is not authorized"（真机证实）。
     弹窗本体由 app.js 的 onNeedPrivacyAuthorization 实现，ensure 只负责触发与等结果 */
    Privacy.ensure().then(function (ok) {
      if (!ok) {
        done();
        wx.showModal({
          title: "换头像需要授权",
          content: "还没同意《用户隐私保护指引》。重试并在弹窗里点「同意并继续」即可。",
          showCancel: false, confirmText: "知道了"
        });
        return;
      }
      wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sizeType: ["compressed"],
      sourceType: sourceType,
      success: function (r) {
        var tmp = r.tempFiles && r.tempFiles[0] && r.tempFiles[0].tempFilePath;
        if (!tmp) { done(); wx.showToast({ title: "没选到图片", icon: "none" }); return; }
        self._saveAvatar(tmp, done);
      },
      fail: function (e) {
        done();
        var msg = String((e && e.errMsg) || "");
        if (/cancel/i.test(msg)) return;
        /* 隐私未声明 / 未授权都在这里现形——以前这条路是静默的 */
        wx.showModal({
          title: "换头像失败",
          content: (Privacy.friendly(e) || "没能读取图片") + "\n\n错误详情：" + msg,
          showCancel: false, confirmText: "知道了"
        });
      }
      });
    });
  },

  _saveAvatar: function (tmp, done) {
    var self = this;
    var saved = wx.env.USER_DATA_PATH + "/avatar_" + Date.now() + ".png";
    wx.getFileSystemManager().saveFile({
      tempFilePath: tmp,
      filePath: saved,
      success: function () {
        Store.setSetting("avatarSrc", saved);
        self.setData({ avatar: saved });
        if (done) done();
        wx.showToast({ title: "头像已更新", icon: "none" });
      },
      fail: function (e) {
        /* 落盘失败退临时路径：当次会话仍能看到新头像，不至于"点了白点" */
        Store.setSetting("avatarSrc", tmp);
        self.setData({ avatar: tmp });
        if (done) done();
        wx.showToast({ title: "头像已换（未持久化：" + ((e && e.errMsg) || "存盘失败") + "）", icon: "none", duration: 2600 });
      }
    });
  },

  /* 旧接口保留成空实现：老版本 WXML 若被缓存还引用它，不至于直接报错 */
  onChooseAvatar: function () {},

  /* 长按头像 = 老入口，保留（与点按同一个菜单） */
  onAvatarLongpress: function () { this.onAvatarTap(); },

  /* 编号点按复制（2026-10-26 用户：点复制编号没反应）。
   原来只有 success 回调：setClipboardData 失败（隐私未授权/uid 为空）时
   一声不吭，用户看到的就是"没反应"。现在三条分支都给明确反馈。 */
  onCopyUid: function () {
    var uid = String(this.data.uid || "");
    if (!uid) {
      wx.showToast({ title: "编号还没生成，退出重进试试", icon: "none", duration: 2200 });
      return;
    }
    wx.setClipboardData({
      data: uid,
      success: function () { wx.showToast({ title: "编号已复制：" + uid, icon: "none" }); },
      fail: function (e) {
        if (/cancel/i.test(String((e && e.errMsg) || ""))) return;
        wx.showModal({
          title: "复制失败",
          content: (Privacy.friendly(e) || "剪贴板没能写入") + "\n\n编号： " + uid
            + "\n（长按上面的编号文字也能手动选中复制）",
          showCancel: false, confirmText: "知道了"
        });
      }
    });
  },

  /* ---------- 数据管理 / 系统设置 / 主题 已迁走（2026-10-25 版本A · 用户 R4） ----------
   onExport / onImport / onToggleAI / goTheme / goTrash / goHabits 六个方法整体
   搬到了 pages/data/data.js 与 pages/system/system.js，实现一字未改。
   「我的」页不再承载设置类入口，只留身份、资产、欠款、修行。 */
});

/* pages/saving/saving.js —— 「攒钱罐」页（1.1.1-F1/F2，用户 2026-10-27 定案）
 约定：攒钱罐不搬钱，只给钱贴标签。
   银行卡里 10,000 还是 10,000，其中 3,000 贴了「买电脑」，能自由花的是 7,000。
 所以本页只做三件事：显示「已攒 / 可用」两个口径、管多个目标、记标签流水。
 余额算法、统计口径、CSV、备份格式一律不动（见 utils/savinglib.js 顶部说明）。
 必填只有名称与目标金额，其余（截止日/图标/颜色/绑定账户/每月存/提醒）
 全部收在「更多设置」折叠区 —— 10 秒建完一个目标，否则用户根本不会建第二个。
 */
var Store = require("../../utils/store");
var S = require("../../utils/savinglib");
var Gaming = require("../../utils/gaming");
var CONFIG = require("../../config/config");
var IconSkin = require("../../utils/iconskin.js");   /* 图标皮肤：彩绘/线稿，靠根节点 class 切换 */
var Theme = require("../../utils/theme.js");

function pad(n) { return n < 10 ? "0" + n : "" + n; }
function fmt(n) {
  var v = Math.round((Number(n) || 0) * 100) / 100;
  return v % 1 === 0 ? String(v) : v.toFixed(2);
}

Page({
  data: {
    themeClass: Theme.pageClass(),
    iconSkin: "",                   // 图标皮肤作用域 class（line 时由 iconskin 给出 sk-line）
    loaded: false,
    rows: [], openRows: [], doneRows: [],
    totalSavedText: "0", totalTargetText: "0", pct: 0,
    availText: "0", assetText: "0",
    hasAny: false, full: false, maxTargets: S.MAX_TARGETS,
    colorList: S.COLORS,
    /* 新建/编辑表单 */
    formOpen: false, formEdit: false, moreOpen: false,
    f: null, templates: [], iconList: [], accountList: [], accountOpts: [],
    planDayOpts: [], planHint: "",
    /* 已达成折叠 */
    doneOpen: false,
    /* 详情 */
    detailOpen: false, detail: null, detailRows: [],
    /* 存入 */
    depOpen: false, depId: "", depName: "", depAmount: "", depHint: "",
    /* 庆祝 */
    celebrateOpen: false, celebrateName: "", celebrateGold: 0
  },

  onLoad: function (o) {
    /* 1.1.1-F3：从记账页「攒够了去看看」带 id 进来 → 载入后补放庆祝动画。
       达成只可能发生在「点存入 / 勾攒钱待办 / 记一笔存进罐」三处，
       前两处就在本页，第三处在记账页，靠这个参数把庆祝接回同一套动画。 */
    if (o && o.celebrate) this._pendingCelebrate = decodeURIComponent(o.celebrate);
    var icons = [];
    try {
      var cat = require("../../utils/caticon");
      /* 复用现有分类图标集（83 个 Lucide），只抽攒钱场景常用的一批，避免选择器过长 */
      ["piggy-bank", "laptop", "smartphone", "watch", "plane", "house", "car", "bike",
        "book-open", "graduation-cap", "gem", "gift", "camera", "headphones", "tv", "sofa",
        "gamepad-2", "shirt", "dumbbell", "heart-pulse"].forEach(function (n) {
        icons.push({ ic: cat.withPrefix(n), name: n });
      });
    } catch (e) { icons = [{ ic: "ic-cat-piggy-bank", name: "piggy-bank" }]; }
    this.setData({ templates: S.templates(), iconList: icons });
    /* 选择器的候选项必须在 JS 里算好：WXML 表达式不支持方法调用（concat/map 都会编译失败） */
    var days = [];
    for (var i = 1; i <= 28; i++) days.push(i + " 号");
    this.setData({ planDayOpts: days });
  },

  onShow: function () {
    Theme.apply(this);
    this.setData({ iconSkin: IconSkin.pageClass() });   // 图库切了皮肤，回到本页要重新挂 class
    var self = this;
    /* 先载入（算出 _sum），再同步待办——同步依赖刚算出的缺口，顺序不能反 */
    this.load().then(function () {
      return self.syncTodos();
    }).then(function () {
      /* 记账页带过来的庆祝请求：只在真的达成时才放，不达成就不放空炮 */
      var pend = self._pendingCelebrate;
      if (!pend) return;
      self._pendingCelebrate = "";
      var hit = (self.data.rows || []).filter(function (r) { return r.id === pend && r.done; })[0];
      if (hit) self.celebrate(hit.name);
    }).catch(function () {});
  },

  /* ---------- 载入 ---------- */
  load: function () {
    var self = this;
    return Store.listEvents().then(function (events) {
      var sum = S.summarize(events);
      var assets = S.accountBalances(events);
      var openRows = sum.rows.filter(function (r) { return !r.done; });
      var doneRows = sum.rows.filter(function (r) { return r.done; });
      var view = function (r) {
        return {
          id: r.id, name: r.name,
          icon: r.icon, color: r.color,
          savedText: fmt(r.saved), targetText: fmt(r.target), remainText: fmt(r.remain),
          pct: Math.min(100, r.pct), overPct: r.pct > 100,
          daysLeft: r.daysLeft, deadline: r.deadline,
          needText: r.monthlyNeed === null ? "" : fmt(r.monthlyNeed),
          monthInText: fmt(r.monthIn), planText: r.sv.monthlyPlan ? fmt(r.sv.monthlyPlan) : "",
          account: r.sv.account || "",
          done: r.done
        };
      };
      self.setData({
        loaded: true,
        rows: sum.rows.map(view),
        openRows: openRows.map(view),
        doneRows: doneRows.map(view),
        totalSavedText: fmt(sum.totalSaved),
        totalTargetText: fmt(sum.totalTarget),
        pct: Math.min(100, sum.pct),
        availText: fmt(assets.total - sum.totalSaved),
        assetText: fmt(assets.total),
        hasAny: sum.count > 0,
        full: sum.count >= S.MAX_TARGETS
      });
      self._events = events;
      self._sum = sum;
      return sum;
    });
  },

  /* ---------- 新建 / 编辑表单 ---------- */
  openNew: function () {
    if (this.data.full) {
      wx.showToast({ title: "最多 " + S.MAX_TARGETS + " 个目标，可以先删掉已完成的", icon: "none", duration: 2600 });
      return;
    }
    var f = S.blank();
    this._planAuto = "";
    this.setData({ formOpen: true, formEdit: false, moreOpen: false, f: f, planHint: "", accountList: Store.accountsOf(), accountOpts: ["不绑定"].concat(Store.accountsOf()) });
  },
  openEdit: function (id) {
    var sv = S.get(id);
    if (!sv) return;
    var f = JSON.parse(JSON.stringify(sv));
    f.target = fmt(sv.target);
    f.monthlyPlan = sv.monthlyPlan ? fmt(sv.monthlyPlan) : "";
    this._planAuto = "";
    this.setData({ formOpen: true, formEdit: true, moreOpen: false, f: f, planHint: "", accountList: Store.accountsOf(), accountOpts: ["不绑定"].concat(Store.accountsOf()) });
    /* 编辑已有目标时也把「每月需存」算出来，方便他对一下自己设的约定存够不够 */
    this._syncPlan();
  },
  closeForm: function () { this.setData({ formOpen: false }); },
  toggleMore: function () { this.setData({ moreOpen: !this.data.moreOpen }); },
  toggleDone: function () { this.setData({ doneOpen: !this.data.doneOpen }); },
  pickTemplate: function (e) {
    var key = e.currentTarget.dataset.key;
    var t = this.data.templates.filter(function (x) { return x.key === key; })[0];
    if (!t) return;
    var f = this.data.f;
    /* 模板只预填，名字随时可改；已经填过的名称不覆盖 */
    if (!String(f.name || "").trim()) f.name = t.name;
    if (!Number(f.target)) f.target = String(t.target);
    f.icon = t.icon; f.color = t.color;
    this.setData({ f: f });
  },
  onName: function (e) { this.setData({ "f.name": e.detail.value }); },
  onTarget: function (e) { this.setData({ "f.target": e.detail.value }); this._syncPlan(); },
  onDeadline: function (e) { this.setData({ "f.deadline": e.detail.value }); this._syncPlan(); },
  clearDeadline: function () { this.setData({ "f.deadline": "" }); this._syncPlan(); },

  /* 1.1.2 真机反馈（用户 10-28）：「定了总目标金额和时间之后，应当自动帮用户计算每月存多少」。
   填完金额与截止日就按月推月供，直接写进「每月存」——写了这个字段，
   攒钱页才有「每月 X 号存 ¥Y」的循环待办，否则目标只是个进度条，不会催人。
   只在用户没自己填过（或填的还是上一次自动值）时覆盖，不抢他的输入。 */
  _syncPlan: function () {
    var f = this.data.f;
    if (!f) return;
    var target = Number(String(f.target || "").replace(/[^\d.]/g, ""));
    var need = 0;
    if (target > 0 && f.deadline) {
      var v = S.monthlyNeed({ target: target, deadline: f.deadline }, 0);
      need = (v === null || v === undefined) ? 0 : v;
    }
    var cur = String(f.monthlyPlan || "");
    var auto = this._planAuto || "";
    var upd = { planHint: need > 0 ? ("按截止日算，每月需存 ¥" + fmt(need) + "（已帮你填上）") : "" };
    if (need > 0 && (!cur || cur === auto)) { upd["f.monthlyPlan"] = String(need); this._planAuto = String(need); }
    else if (need <= 0 && cur && cur === auto) { upd["f.monthlyPlan"] = ""; this._planAuto = ""; }
    this.setData(upd);
  },
  onIcon: function (e) {
    var ic = e.currentTarget.dataset.ic;
    this.setData({ "f.icon": ic });
  },
  onColor: function (e) {
    var c = e.currentTarget.dataset.c;
    this.setData({ "f.color": c });
  },
  onAccount: function (e) {
    var i = Number(e.detail.value);
    var opt = this.data.accountOpts[i] || "不绑定";
    this.setData({ "f.account": opt === "不绑定" ? "" : opt });
  },
  onPlan: function (e) { this.setData({ "f.monthlyPlan": e.detail.value }); },
  onPlanDay: function (e) { this.setData({ "f.planDay": Number(e.detail.value) + 1 }); },
  onRemind: function (e) { this.setData({ "f.remind": !!e.detail.value }); },

  saveForm: function () {
    var self = this;
    var f = this.data.f || {};
    var name = String(f.name || "").trim();
    if (!name) { wx.showToast({ title: "给目标起个名字，比如「买电脑」", icon: "none" }); return; }
    var target = Number(String(f.target).replace(/[^\d.]/g, ""));
    if (!(target > 0)) { wx.showToast({ title: "填一下目标金额", icon: "none" }); return; }
    /* 每月存：用户没填就按月供自动补上（截止日在表单里改过时 _syncPlan 已填，
     这里兜住「直接改了金额、没动截止日」以及老数据编辑的情况） */
    var monthlyPlan = Number(String(f.monthlyPlan || "").replace(/[^\d.]/g, "")) || 0;
    if (!monthlyPlan && f.deadline) {
      var needV = S.monthlyNeed({ target: target, deadline: f.deadline }, 0);
      monthlyPlan = (needV === null || needV === undefined || needV < 0) ? 0 : needV;
    }
    var sv = {
      id: f.id || "",
      name: name, target: target,
      deadline: f.deadline || "",
      account: f.account || "",
      icon: f.icon || "ic-cat-piggy-bank",
      color: f.color || "accent",
      monthlyPlan: monthlyPlan,
      planDay: f.planDay || 1,
      remind: f.remind !== false,
      dueTodoId: f.dueTodoId || "", planTodoId: f.planTodoId || "",
      doneAt: f.doneAt || null,
      createdAt: f.createdAt || 0,
      records: f.records || []
    };
    var wasEdit = !!f.id;
    S.save(sv).then(function (saved) {
      self.setData({ formOpen: false });
      return self.load().then(function () {
        self.syncTodos().catch(function () {});
        wx.showToast({
          title: monthlyPlan > 0
            ? (wasEdit ? "已保存" : "建好了") + "：每月存 ¥" + fmt(monthlyPlan)
            : (wasEdit ? "已保存" : "建好了"),
          icon: "none", duration: 2200
        });
      });
    }).catch(function (err) {
      wx.showToast({ title: (err && err.message) || "保存失败", icon: "none", duration: 2600 });
    });
  },

  /* ---------- 详情 ---------- */
  tapCard: function (e) {
    var id = e.currentTarget.dataset.id;
    var r = (this.data.rows || []).filter(function (x) { return x.id === id; })[0];
    if (!r) return;
    var sv = S.get(id) || {};
    var rows = [
      { k: "已攒", v: "¥" + r.savedText + " / ¥" + r.targetText },
      { k: "还差", v: "¥" + r.remainText }
    ];
    if (r.deadline) rows.push({ k: "截止", v: r.deadline + (r.daysLeft !== null ? "（还剩 " + r.daysLeft + " 天）" : "") });
    if (r.needText) rows.push({ k: "每月要存", v: "¥" + r.needText });
    if (r.planText) rows.push({ k: "约定存", v: "每月 " + (sv.planDay || 1) + " 号 · ¥" + r.planText });
    if (r.account) rows.push({ k: "钱在", v: r.account });
    this.setData({ detailOpen: true, detailId: id, detailRows: rows, detail: r });
  },
  closeDetail: function () { this.setData({ detailOpen: false }); },
  detailEdit: function () {
    var id = this.data.detailId;
    this.setData({ detailOpen: false });
    if (id) this.openEdit(id);
  },
  detailDeposit: function () {
    var id = this.data.detailId;
    this.setData({ detailOpen: false });
    if (id) this.openDeposit(id);
  },
  detailDel: function () {
    var self = this;
    var id = this.data.detailId;
    var sv = S.get(id);
    if (!sv) return;
    wx.showModal({
      title: "删除「" + sv.name + "」",
      content: "已攒的金额会释放回可用余额，攒钱流水一起删除；记账账目本身不受影响。确定？",
      confirmText: "删除", confirmColor: "#E2604C",
      success: function (r) {
        if (!r.confirm) return;
        S.detachEvents(id, self._events || []).then(function () {
          return S.remove(id);
        }).then(function () {
          self.setData({ detailOpen: false });
          return self.load();
        }).then(function () {
          self.syncTodos().catch(function () {});
          wx.showToast({ title: "已删除，额度已释放", icon: "none" });
        });
      }
    });
  },

  /* ---------- 存入 ---------- */
  /* 1.1.2 真机反馈（用户 10-28「按存入键没反应」）：
   这个函数原来只收 id 字符串，而 WXML 里是 catchtap="openDeposit" —— 传进来的是
   事件对象，S.get(事件对象) 得到 null 就直接 return，页面一点动静都没有；
   详情页能弹是因为它内部手动传了 id。现在两种入参都吃，不再靠调用方记着。 */
  openDeposit: function (e) {
    var id = (typeof e === "string") ? e
      : (e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.id : "");
    var sv = id ? S.get(id) : null;
    if (!sv) {
      wx.showToast({ title: "这个目标不在了，返回重进一次", icon: "none", duration: 2600 });
      return;
    }
    /* 预填一个「这次该存多少」：有约定额就补到本月约定额，没有就留空自己输。
     预填了才能「点开 → 存进去」两步完成，不用先想金额。 */
    var pre = "";
    var row = null;
    (this._sum ? this._sum.rows : []).forEach(function (x) { if (x.id === id) row = x; });
    if (row && Number(sv.monthlyPlan) > 0) {
      var leftIn = Math.round((Number(sv.monthlyPlan) - Number(row.monthIn || 0)) * 100) / 100;
      pre = String(leftIn > 0 ? leftIn : Number(sv.monthlyPlan));
    }
    this.setData({
      depOpen: true, depId: id, depName: sv.name, depAmount: pre,
      depHint: sv.account ? "钱在" + sv.account : ""
    });
  },
  closeDeposit: function () { this.setData({ depOpen: false }); },
  onDepAmount: function (e) { this.setData({ depAmount: e.detail.value }); },
  /* 快捷金额：按还差多少给几个常用值 */
  quickDep: function (e) {
    var v = e.currentTarget.dataset.v;
    this.setData({ depAmount: String(v) });
  },
  confirmDeposit: function () {
    var self = this;
    var id = this.data.depId;
    var sv = id ? S.get(id) : null;
    /* 1.1.2：找不到目标时原来只是静默关弹层，用户以为存进去了。现在明说。 */
    if (!sv) {
      this.setData({ depOpen: false });
      wx.showToast({ title: "目标不存在了，请重进攒钱页面", icon: "none", duration: 2600 });
      return;
    }
    var amount = Number(String(this.data.depAmount || "").replace(/[^\d.]/g, ""));
    var savedNow = 0;
    (this._sum ? this._sum.rows : []).forEach(function (r) { if (r.id === id) savedNow = r.saved; });
    /* 绑了账户 → 校验「账户余额 − 该账户其他罐标签之和」够不够贴 */
    var acctFree = null;
    if (sv.account) {
      var assets = S.accountBalances(this._events || []);
      acctFree = S.accountFree(sv, assets.bal[sv.account] || 0, this._events || []);
    }
    var chk = S.checkDeposit(sv, amount, savedNow, acctFree);
    if (!chk.ok) { wx.showToast({ title: chk.msg, icon: "none", duration: 2800 }); return; }
    var wasDone = S.isDone(sv, savedNow);
    S.deposit(sv, amount).then(function () {
      self.setData({ depOpen: false });
      return self.load();
    }).then(function () {
      var after = 0;
      (self._sum ? self._sum.rows : []).forEach(function (r) { if (r.id === id) after = r.saved; });
      if (!wasDone && S.isDone(sv, after)) self.celebrate(sv.name);
      else if (chk.exceed > 0) wx.showToast({ title: "已超出目标 ¥" + fmt(chk.exceed) + "，还继续攒吗", icon: "none", duration: 2600 });
      else wx.showToast({ title: "已存 ¥" + fmt(amount), icon: "none" });
      self.syncTodos().catch(function () {});
    }).catch(function (err) {
      wx.showToast({ title: (err && err.message) || "存入失败", icon: "none" });
    });
  },

  /* ---------- 达成庆祝（站内，不申请订阅消息） ---------- */
  celebrate: function (name) {
    var gain = 0;
    try { gain = (CONFIG.gamification && CONFIG.gamification.expPerTask) || 10; Gaming.addExp(gain); } catch (e) { gain = 0; }
    this.setData({ celebrateOpen: true, celebrateName: name, celebrateGold: gain });
    /* 「还差 ¥X」待办自动打勾（不删除，让用户看到「这事结了」） */
    this.closeDueTodo(name);
  },
  closeCelebrate: function () { this.setData({ celebrateOpen: false }); },

  /* ---------- 待办同步（复用欠款 ⇄ 还款待办那条链路，不新增云函数） ---------- */
  /* 两种待办：
     ① 「存「X」还差 ¥Y」——截止日前 3 天 09:00，remind:true
     ② 「存「X」¥800」——repeat:{type:"monthly", day:N}，点完成时问要不要真存
   每次 saved 变化都重写文案，用户看到的永远是最新缺口。 */
  /* 1.1.2 真机反馈（用户 10-28）：「存「X」¥Y」这条在达成后还留着；
   以及「存入」后同一目标会冒出两条一样的月度待办。
   根因不在某个分支写错，而在**入参是内存快照**：syncTodos 用 this._events / this._sum，
   那是上一次 load() 的副本。saveForm / confirmDeposit / onShow 三处都会调它，
   前一次刚在存储里建好待办、还没回写 planTodoId 时，后一次拿着旧快照就认为「没建过」，
   于是又建一条；反过来，达成后旧快照里 done 还是 false，也会把删掉的待办重建回来。
   所以每次同步都**重新读一遍存储**再算，去掉这类顺序依赖。 */
  syncTodos: function () {
    var self = this;
    if (this._syncBusy) return this._syncBusy;
    var run = Store.listEvents().then(function (events) {
      return self._syncWith(events, S.summarize(events));
    });
    this._syncBusy = run.then(function (r) {
      self._syncBusy = null;
      return r;
    }, function (e) {
      self._syncBusy = null;
      throw e;
    });
    return this._syncBusy;
  },
  _syncWith: function (events, sum) {
    if (!sum) return Promise.resolve();
    var jobs = [];
    /* todoId 的写回统一收集，最后一次 saveAll —— 两个 job 各自 save 同一个目标会互相覆盖 */
    var patch = {};
    var mark = function (svId, field, val) {
      if (!patch[svId]) patch[svId] = {};
      patch[svId][field] = val;
    };
    /* 找这条目标已有的待办：
       ① 按记下的 id 找（正常路径）
       ② id 失效（换机/导入备份）或并发重复时，按「同一目标 + 同类文案」捞一条
          —— 只认 id 的话 id 一丢就会无限重建，用户看到一堆同名待办。 */
    var todoOf = function (sv, idField, isPlan) {
      if (sv[idField]) {
        var byId = events.filter(function (e) { return e.id === sv[idField] && e.type === "todo"; })[0];
        if (byId) return byId;
      }
      var cand = events.filter(function (e) {
        if (e.type !== "todo" || e.deleted || !e.savingId || e.savingId !== sv.id) return false;
        if (isPlan) return !!(e.repeat && e.repeat.type === "monthly");
        return !e.repeat;
      });
      /* 优先复用还没打勾的那条 */
      var alive = cand.filter(function (e) { return !e.done; })[0];
      var hit = alive || cand[0] || null;
      if (hit && !sv[idField]) mark(sv.id, idField, hit.id);
      return hit;
    };
    sum.rows.forEach(function (r) {
      var sv = r.sv;
      if (!sv || !sv.id) return;
      /* ① 到期未达成 */
      var dueTodo = todoOf(sv, "dueTodoId", false);
      var wantDue = !r.done && sv.deadline && r.daysLeft !== null && r.daysLeft <= 3 && r.daysLeft >= 0 && sv.remind !== false;
      if (wantDue) {
        var text = "存「" + sv.name + "」还差 ¥" + fmt(r.remain);
        var d = new Date();
        d.setDate(d.getDate() + Math.max(0, r.daysLeft));
        d.setHours(9, 0, 0, 0);
        /* 截止日当天 09:00 已过 → 顺延到明天 09:00，别把提醒排到过去 */
        if (d.getTime() < Date.now()) { d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); }
        if (dueTodo && !dueTodo.done) {
          if (dueTodo.text !== text || dueTodo.dueTs !== d.getTime()) {
            jobs.push(Store.updateEvent(dueTodo.id, { text: text, raw: text, dueTs: d.getTime() }));
          }
        } else if (!dueTodo) {
          jobs.push(Store.addEvent({
            type: "todo", text: text, raw: text, due: "存钱", dueTs: d.getTime(), ts: Date.now(),
            tags: ["攒钱"], remind: true, savingId: sv.id
          }).then(function (e) { mark(sv.id, "dueTodoId", e.id); }));
        }
      } else if (dueTodo && !dueTodo.done) {
        /* 已经达标/不再提醒 → 打勾收尾（不删除，让用户看到「这事结了」） */
        jobs.push(Store.updateEvent(dueTodo.id, { done: true, doneTs: Date.now() }));
        mark(sv.id, "dueTodoId", "");
      }
      /* ② 每月约定存 */
      var planTodo = todoOf(sv, "planTodoId", true);
      /* 1.1.2 真机反馈（用户 10-28）：「把换手机完成了，但是『全部待办』里还有一个
       『存换手机1000，每月1号』的待办」。wantPlan 原来只看 monthlyPlan > 0，
       不看目标是否已达成 —— 目标攒满了，催款的循环待办还在，用户只会觉得「没做完」。
       达成即收摊：循环待办直接删（它没有「结案」的意义，留着每天碍眼）。 */
      var wantPlan = Number(sv.monthlyPlan) > 0 && !r.done;
      if (wantPlan) {
        /* 同一个目标只该有一条月度待办。老版本并发时可能已经塞了多条（真机上就出现过），
         这里顺手把多出来的收掉，不给用户留一堆「存「换手机」¥200」。 */
        events.forEach(function (e) {
          if (e.type !== "todo" || e.deleted || e.savingId !== sv.id) return;
          if (!e.repeat || e.repeat.type !== "monthly") return;
          if (planTodo && e.id === planTodo.id) return;
          jobs.push(Store.updateEvent(e.id, { deleted: true, deletedTs: Date.now() }));
        });
        var ptext = "存「" + sv.name + "」¥" + fmt(sv.monthlyPlan);
        var day = Math.min(28, Math.max(1, Number(sv.planDay) || 1));
        if (planTodo) {
          if (planTodo.text !== ptext || !planTodo.repeat || planTodo.repeat.day !== day) {
            jobs.push(Store.updateEvent(planTodo.id, {
              text: ptext, raw: ptext, repeat: { type: "monthly", day: day }, savingId: sv.id
            }));
          }
        } else {
          jobs.push(Store.addEvent({
            type: "todo", text: ptext, raw: ptext, due: "每月" + day + "号", ts: Date.now(),
            repeat: { type: "monthly", day: day }, tags: ["攒钱"], remind: sv.remind !== false, savingId: sv.id
          }).then(function (e) { mark(sv.id, "planTodoId", e.id); }));
        }
      } else if (planTodo) {
        jobs.push(Store.updateEvent(planTodo.id, { deleted: true, deletedTs: Date.now() }));
        mark(sv.id, "planTodoId", "");
      }
    });
    var run = Promise.all(jobs).then(function () {
      if (!Object.keys(patch).length) return null;
      var arr = S.list();
      arr.forEach(function (sv) {
        var p = patch[sv.id];
        if (p) { for (var k in p) { if (p.hasOwnProperty(k)) sv[k] = p[k]; } }
      });
      return S.saveAll(arr);
    });
    return run;
  },

  /* 达成后把「还差 ¥X」待办打勾（走 list→改→saveAll，避免用旧副本整条覆盖丢字段） */
  closeDueTodo: function (name) {
    var target = null;
    (this._sum ? this._sum.rows : []).forEach(function (r) { if (r.name === name) target = r.sv; });
    if (!target || !target.dueTodoId) return;
    Store.updateEvent(target.dueTodoId, { done: true, doneTs: Date.now() }).catch(function () {});
    var arr = S.list();
    arr.forEach(function (x) { if (x.id === target.id) x.dueTodoId = ""; });
    S.saveAll(arr).catch(function () {});
  },

  /* ---------- 空态示例芯片 ---------- */
  emptyPick: function (e) {
    var key = e.currentTarget.dataset.key;
    if (this.data.full) { this.openNew(); return; }
    var f = S.blank();
    var t = this.data.templates.filter(function (x) { return x.key === key; })[0];
    if (t) { f.name = t.name; f.target = String(t.target); f.icon = t.icon; f.color = t.color; }
    this.setData({ formOpen: true, formEdit: false, moreOpen: false, f: f, accountList: Store.accountsOf(), accountOpts: ["不绑定"].concat(Store.accountsOf()) });
  },

  onShareAppMessage: function () { return { title: "记录一夏 · 攒钱罐", path: "/pages/saving/saving" }; },
  noop: function () {}
});

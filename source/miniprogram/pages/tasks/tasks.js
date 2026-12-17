/* 待办页（S4 → S4.3，参考课程表App节次模型）：
*1. 今日面板：一次性待办 + 循环待办（打卡）+ 长期待办（学期/项目范围内每天出现）
*2. 时间段：待办支持 开始~结束 时刻（第一节课 08:00~09:40）
*3. 长期待办：from/to 日期区间（备考 9/1~12/20、学期），范围内每天到期
*4. 新建：一句话（循环意图/时间段识别）+ 详细表单
*5. 模板库：两级编辑——轻列表（点行进入）→ 单条编辑表单（名称/老师选填/教室备注/规则/周几/起止时间），可增删条目，改完导入
*6. 点待办进编辑弹层：内容/规则/周几/起止/长期范围/删除
*/
var app = getApp();
var CONFIG = app.globalData.config;
var Store = require("../../utils/store.js");
var Share = require("../../utils/share.js");
var Parser = require("../../utils/parser.js");
var AIParser = require("../../utils/aiparse.js");   /* 本地优先解析（config.ai.policy），AI 兜底 */
var Gaming = require("../../utils/gaming.js");
var Repeat = require("../../utils/repeat.js");
var Privacy = require("../../utils/privacy.js");   /* 版本K：拍课表前确保隐私授权 */
var LocalNLU = require("../../utils/localnlu.js");   /* 本地模型 v2：统一时段/节次解析（版本 C） */
var Habits = require("../../utils/habitslib.js");    /* 习惯段：与习惯页/首页卡片同一套口径 */
var Nlulearn = require("../../utils/nlulearn.js");
var Schedule = require("../../utils/schedule.js");    /* 1.1.1-N2：课表粘贴解析与日程页同源（不再各存一份副本） */
var DUE = require("../../utils/duedate.js");         /* 1.2.0：到期判定（今日归属、判重、行内日期文案） */
var S = require("../../utils/savinglib.js");         /* 1.1.1-F4：攒钱待办勾选时顺手存进罐 */
var Debt = require("../../utils/debtlib.js");        /* 1.1.2：还款待办打勾 → 欠款清单同步划掉 */
var Theme = require("../../utils/theme.js");
/* 1.1.1-F4：从攒钱待办文案里取金额。
*两种文案都由 savinglib 生成：月度约定「存「买电脑」¥800」、
*到期提醒「存「买电脑」还差 ¥4800」——金额都在末尾，取最后一个 ¥ 后面的数。 */
function savingAmtOf(text) {
var m = String(text || "").match(/¥\s*([\d.]+)\s*$/);
var v = m ? parseFloat(m[1]) : 0;
return isFinite(v) && v > 0 ? v : 0;
}
/* 2026-10-25：真机上 repeat.parseSentence 在某些输入下会抛异常，
一旦抛出，整个点击回调中断、防重锁不释放 —— 用户看到的就是"点收录没反应"。
凡是可能抛的解析调用一律走 safe()：解析挂了就当没解析出来，主流程继续。 */
/* iOS 不认 "2026-10-25 12:00:00" 这种格式（会得到 Invalid Date），
*必须手工拆。2026-10-25 真机报错 m is not defined 就是这条链引起的。 */
function dateFromKey(key, hour) {
var p = String(key || "").split("-");
if (p.length !== 3) return new Date();
return new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1, hour === undefined ? 12 : hour, 0, 0);
}
/* 时间戳 → picker 认的 YYYY-MM-DD（必须补零，否则 iOS 的 date picker 回显为空） */
function ymdOf(d) {
if (!(d instanceof Date) || isNaN(d.getTime())) return "";
var m = d.getMonth() + 1, day = d.getDate();
return d.getFullYear() + "-" + (m < 10 ? "0" + m : m) + "-" + (day < 10 ? "0" + day : day);
}
function safe(fn, fallback) {
try { return fn(); } catch (e) {
try { console.warn("[safe]", e && e.message); } catch (ignore) { /* 忽略 */ }
return fallback;
}
}   /* 个人词库（2026-10-25）：记住纠正过的习惯词 */
function pad(n) { return n < 10 ? "0" + n : "" + n; }
function todayStr(d) {
var t = d || new Date();
return t.getFullYear() + "-" + pad(t.getMonth() + 1) + "-" + pad(t.getDate());
}
var WEEK_CH = ["日", "一", "二", "三", "四", "五", "六"];
function ruleToRepeat(rule) {
if (!rule || rule === "none") return null;
if (rule === "daily") return { type: "daily" };
if (rule.indexOf("weekly:") === 0) return { type: "weekly", days: rule.slice(7).split(",").map(Number) };
if (rule.indexOf("interval:") === 0) return { type: "interval", hours: parseInt(rule.slice(9), 10) };
return null;
}
function repeatToRule(r) {
if (!r || !r.type) return "none";
if (r.type === "daily") return "daily";
if (r.type === "weekly") return "weekly:" + (r.days || []).join(",");
if (r.type === "interval") return "interval:" + r.hours;
/* 2026-11-01 真机 A8：月循环此前在这里落到兜底 "none" —— 打开编辑弹层
 * 看到的是「单次」高亮，什么都不改直接保存，repeat 就被清成 null，
 * 一条「每月交房租」静默变成单次待办（和版本L weekly 那个坑同一个形状）。
 * 月循环必须是它自己的一个选项，不能归到「单次」。 */
if (r.type === "monthly") return "monthly";
return "none";
}
function weekChipsOf(days) {
return WEEK_CH.map(function (c, i) { return { ch: c, val: i, on: (days || []).indexOf(i) >= 0 }; });
}
/* 事件的展示副标题：规则 + 起止时间 */
function subOf(ev) {
var t = "";
if (ev.start) t = " · " + ev.start + (ev.end ? "~" + ev.end : "");
/* 1.1.2（用户 10-28）：「导入课表生成的待办，在待办那里也看不到是星期几」。
*课表待办带着 from/to 整学期区间，Repeat.describe 会把「2026-09-07 ~ 2026-12-27」
*整段摊出来，行里挤成一团，反而看不见「每周三」。这里只留周几 + 时间 + 结课日。 */
if (ev.repeat && ev.repeat.type === "weekly" && ev.from && ev.to) {
var head = safe(function () { return Repeat.describe({ repeat: ev.repeat }); }, "");
return head + t + " · 到 " + ev.to.slice(5).replace("-", "/");
}
return safe(function () { return Repeat.describe(ev); }, "") + t;
}
/* 1.2.0 待办补强（2026-10-30 用户）：单次待办要把**日期**写在明面上。
*原来今日列表只给时刻（「· 14:00」），全部列表在没有时刻时才补日期——
*于是「带时间的单次待办」反而是唯一看不到日期的那一类，用户分不清是哪天的。
*现在统一：单次 = 「今天 14:00」/「11/03」；循环与长期沿用周期描述（本来就说清了哪天）。 */
function dueLineOf(ev, now) {
var isRep = !!(ev.repeat && ev.repeat.type);
var isLong = !isRep && !!(ev.from || ev.to);
if (isRep || isLong) return subOf(ev);
var dt = DUE.dueTextOf(ev, now);
/* 「没说哪天做 = 今天」在 w76 里已经定了口径：**落库不编造 dueTs**，
*判定时由 DUE.isDueOn 把创建日当计划日（第二天就不再占今日，不重复轰炸）。
*所以这里只在**显示**上把它说成「今天」，数据一个字节都不动。
*直接往 dueTs 里写今天会把它变成「第二天逾期 1 天」，天天挂在今日要事上。 */
if (dt === "未排期") dt = "今天";
var t = ev.start || "";
if (t && ev.end) t = ev.start + "~" + ev.end;
return t ? dt + " " + t : dt;
}
/* 1.2.0：全部列表的副标题。
*优先说到期日——在「全部」里用户最需要知道的就是「这条是几号的」；
*带周期/时段的任务本身已有说明，就接在后面，避免「每周三 · 每周三」。 */
function allSubOf(ev, now) {
var line = dueLineOf(ev, now);
/* 昨天到期的项 dueTextOf 给的是「昨天」，在「全部」里更希望看到「逾期 1 天」 */
var od = DUE.overdueDays(ev, now);
if (od > 0 && !/^逾期/.test(line)) {
line = "逾期 " + od + " 天" + (ev.start ? " " + ev.start : "");
}
return line;
}
/* 模板 item（弹层内规范化格式）→ 事件字段。
*rule 为基础类型 "none"/"daily"/"weekly"/"interval"（周几在 weekChips、间隔在 hours）；
*老师/教室备注合并写入 note：「老师：X · 教室备注」 */
function tplItemToEvent(it, tplName) {
var repeat = null;
if (it.rule === "daily") repeat = { type: "daily" };
else if (it.rule === "weekly") {
var days = (it.weekChips || []).filter(function (c) { return c.on; }).map(function (c) { return c.val; });
if (days.length) repeat = { type: "weekly", days: days };
} else if (it.rule === "interval") repeat = { type: "interval", hours: it.hours || 2 };
var ev = {
type: "todo", text: it.text || "未命名", raw: it.text || "未命名",
repeat: repeat, tags: ["模板", tplName]
};
if (repeat && repeat.type === "weekly" && it.parity) repeat.parity = it.parity;
if (it.start) { ev.start = it.start; ev.due = it.start; }
if (it.end) ev.end = it.end;
var noteBits = [];
if (it.teacher) noteBits.push("老师：" + it.teacher);
if (it.note) noteBits.push(it.note);
if (noteBits.length) ev.note = noteBits.join(" · ");
return ev;
}
/* 模板条目在轻列表里的一行副标题（termWeeks 用于省略全周期周次噪音） */
function tplItemSub(it, termWeeks) {
var s = "单次";
if (it.rule === "daily") s = "每天";
else if (it.rule === "weekly") {
var days = (it.weekChips || []).filter(function (c) { return c.on; }).map(function (c) { return c.ch; }).join("");
/* 1.1.2：一天都没选 ≠ 每周。这种条目在生成待办时会被过滤掉（repeat=null），
*旧实现却显示成「每周」——用户看到「每周」以为设好了，实际从来不提醒。
*识别缺星期时正是这个状态，所以这里必须说实话。 */
var base = it.parity === "odd" ? "单周" : it.parity === "even" ? "双周" : "每周";
s = days ? base + days : "未设星期（不会提醒）";
} else if (it.rule === "interval") s = "每隔" + (it.hours || 2) + "小时";
if (it.start) s += " · " + it.start + (it.end ? "~" + it.end : "");
if (it.teacher) s += " · " + it.teacher;
var sw = it.startWeek || 1, ew = it.endWeek || termWeeks;
if (termWeeks && (sw > 1 || (it.endWeek && it.endWeek < termWeeks))) {
s += " · " + (sw === ew ? "仅第" + sw + "周" : sw > 1 && it.endWeek && it.endWeek < termWeeks ? "第" + sw + "~" + ew + "周" : sw > 1 ? "第" + sw + "周起" : "上到第" + ew + "周");
}
return s;
}
/* "YYYY-MM-DD" + n 天 → "YYYY-MM-DD"（学期结课日推算用） */
function dateAddDays(ds, n) {
var p = String(ds).split("-").map(Number);
var d = new Date(p[0], p[1] - 1, p[2]);
d.setDate(d.getDate() + n);
return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
/* W8-2 课表粘贴通道：一行课表文字 → 编辑弹层条目（ocr 同构形态，复用 _applyScanItems）。
*1.1.1-N2：改为直接委托 utils/schedule.js 的 parseCourseLine——原实现是本文件的一份
*复制品，与日程页各改各的（课程名残渣「第 高数」只在一边修过）。现两页同源，
*解析口径只有一处。周次「1-16周」→ 起止周，单/双周 → parity，
*教室号（实一-C601.1 / 教1-839.1 / A504 / 三教A201）→ 备注，
*「王老师」→ teacher；解析不出周几+时间的行返回 null 交上层报数 */
function courseLineToItem(line) {
var parsed = Schedule.parseCourseLine(line);
if (!parsed) return null;
return parsed;
}
/* 时间段识别（版本 C 起委托 localnlu 统一实现）：
*覆盖 "8点到10点" / "8:15~9:25" / "第3大节" / "1-2节" → { start, end, text 去掉时间段 } */
function parseTimeRange(text) {
return LocalNLU.parsePeriodRange(text);
}
Page({
/* W-6 同源修法：实名空处理器拦弹层内点击冒泡（真机上 catchtap="" 不拦截） */
noop: function () { },
data: {
themeClass: Theme.pageClass(),
/* 分段（2026-10-25 用户选 A）：一屏只显示一段，避免 6 个区块纵向堆叠要一直下拉 */
seg: "today",
flashId: "",       /* 刚收录的那条，高亮 3 秒（2026-10-25 版本D-②） */
todayLabel: "",
todayList: [],
doneCount: 0,
doneStart: 0,
todayPercent: 0,
allCount: 0,
/* 2026-11-01 用户 A4：未完成的逾期待办条数。
「全部待办」默认收起（showAll=false），逾期项虽然都在 allList 里，
但用户不点开就以为「没有记录」——用户体验版首轮就是这么误判的。
把这个数字提到标题上，收起状态也能看见。只算未完成的：
已完成的不该再催，不然会天天挂着红字。 */
overdueCount: 0,
allList: [],
allDoneStart: 0,
showAll: false,
/* 用户 10-16 反馈：已完成与未完成不要全堆在一起——已完成区默认折叠，点分隔行展开/收起 */
showDone: false,
/* 一句话新建 */
input: "",
showForm: false,
sxMap: {},     /* C-08：左滑位移（id → rpx），只放展开的那条 */
formRepeat: "none",
weekChips: weekChipsOf([]),
formHours: "3",
formTime: "08:00",
formEndTime: "",
formFrom: "",
formTo: "",
formDate: "",   /* 1.2.0：单次的「哪一天」，空＝今天 */
formText: "",
/* 周视图 */
showWeek: false,
weekDays: [],
weekSelIdx: 0,
weekTasks: [],
/* 编辑弹层 */
edit: null,
/* 模板库 */
templates: CONFIG.taskTemplates,
activeTpl: null,
/* W8 课表粘贴通道：弹窗内 textarea + 按行解析 */
kcbPasteOpen: false,
kcbPasteText: "",
/* 习惯段（2026-10-25）：内嵌在待办页，不再跳独立页 */
habit: { list: [], hasAny: false, todayCount: 0, dueCount: 0 },
habitInput: "",
learned: { learned: 0, pending: 0, total: 0 },   /* 个人词库统计（2026-10-25） */
/* 习惯详细设置（用户：像待办一样能设信息、天数） */
habitForm: false,
hfName: "", hfOrig: "",
hfRule: { type: "daily" }, hfFreqLabel: "每天",
hfStart: "", hfGoal: "", hfNote: "",
hfBackfill: ""     /* 补卡日期（2026-10-25） */
},
/* 1.1.2-P1 深链：统计页「待办回顾」卡带 seg=all 进来，直接落到全部待办。
*只认三个合法分段，拼错的参数当没传——别让一个手抖的链接把页面切成空白段。
*habit 段的数据在 onShow 里按 seg 判断加载，所以这里只改 seg 就够。 */
onLoad: function (o) {
var seg = o && o.seg;
if (seg !== "today" && seg !== "all" && seg !== "habit") return;
/* 「全部」段默认折叠，带 seg=all 进来得同时展开——否则点进去是一片折叠，
*跟「点了没反应」长得一模一样（这一课 10-28 已经吃过一次） */
this.setData({ seg: seg, showAll: seg === "all" ? true : this.data.showAll });
},
/* v1.0.1：分享入口——转发给朋友 + 朋友圈，path 落本页 */
onShareAppMessage: function () { return Share.message("tasks"); },
onShareTimeline: function () { return Share.timeline("tasks"); },
onShow: function () {
Theme.apply(this); if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] }); this.refresh(); this.loadScheduleHint(); if (this.data.seg === "habit") this.loadHabits(); },   /* 自查意见 P2-1：朋友圈菜单声明 */
/* ---------- 收录后的可见性（2026-10-25 版本D-②） ----------
*用户最早的报障是「点收录没反应」。真因不是按钮坏了，而是：无日期、不循环的
*待办只会进「全部待办」，而那个区默认折叠，唯一反馈是 1.5 秒 toast。
*所以收录成功后要主动把人带到它面前：
*· 落在「今日」里 → 就地高亮
*· 只在「全部」里 → 自动切到「全部」段并展开 + 高亮
*/
afterAdd: function (ids) {
var self = this;
return this.refresh().then(function () {
var todayIds = (self.data.todayList || []).map(function (x) { return x.id; });
var inToday = (ids || []).filter(function (id) { return todayIds.indexOf(id) >= 0; })[0];
if (inToday) { self.flash(inToday); return; }
var first = (ids || [])[0];
if (!first) return;
self.setData({ seg: "all", showAll: true });
self.flash(first);
});
},
flash: function (id) {
var self = this;
if (!id) return;
self.setData({ flashId: id });
setTimeout(function () { self.setData({ flashId: "" }); }, 3000);
},
/* ---------- 分段切换（2026-10-25 用户选 A 方案） ---------- */
onSeg: function (e) {
var seg = e.currentTarget.dataset.seg;
if (seg === this.data.seg) return;
this.setData({ seg: seg });
/* 习惯段数据按需加载：不进这一段就不查 habit 事件，避免白跑一遍存储 */
if (seg === "habit") this.loadHabits();
},
/* ---------- 习惯段（内嵌，不跳页） ---------- */
loadHabits: function () {
var self = this;
Store.listEvents({ type: "habit" }).then(function (events) {
var r = Habits.build(events);
self.setData({
habit: { list: r.list, hasAny: r.hasAny, todayCount: r.todayCount, dueCount: r.dueCount },
learned: Nlulearn.stats()
});
}).catch(function () {
self.setData({ habit: { list: [], hasAny: false, todayCount: 0, dueCount: 0 } });
});
},
/* 清空个人词库：学错了要能反悔，否则用户会越用越怕 */
onClearLearned: function () {
var self = this;
wx.showModal({
title: "清除学到的词",
content: "清空后，你自己纠正过的习惯词不再被自动识别，会回到通用规则。",
success: function (m) {
if (!m.confirm) return;
Nlulearn.reset().then(function () {
wx.showToast({ title: "已清除", icon: "none" });
self.loadHabits();
});
}
});
},
/* 用户 10-25：习惯输入框的内容同步到「详细设置 → 名称」。
同时把整句拆开——「每天早上6点跑步」应该是 名称=跑步 / 频率=每天 / 备注=早上6点，
而不是把整句当名字（此前列表里就多出一个叫「每天早上6点跑步」的习惯）。 */
onHabitInput: function (e) {
var v = e.detail.value;
var p = Habits.parseHabitText(v);
this.setData({
habitInput: v,
hfName: p.name || v,
hfRule: p.rule,
hfFreqLabel: Habits.freqLabel(p.rule),
hfNote: p.note || ""
});
},
/* 添加习惯＝建习惯 + 打今天的卡。习惯在本项目里由「记录」定义，没有独立实体，
*所以「只建不打」这个概念不存在——这点在页面上用一行小字说明了。 */
onHabitAdd: function () {
var self = this;
var raw = String(this.data.habitInput || "").trim();
var p = Habits.parseHabitText(raw);
var name = String(p.name || "").trim().slice(0, 10);
if (!name) { wx.showToast({ title: "先写个习惯名", icon: "none" }); return; }
/* 2026-10-25 用户 B6：添加只建习惯、不自动打今天的卡；
同名已存在就提示，不再重复建一个。 */
var exists = (this.data.habit.list || []).some(function (x) { return x.name === name; });
if (exists) { wx.showToast({ title: "已经有「" + name + "」了", icon: "none" }); return; }
Habits.saveHabit(name, {
type: p.rule.type, days: p.rule.days, n: p.rule.n, note: p.note || ""
}, true).then(function () {
Nlulearn.learn(name);
self.setData({ habitInput: "" });
self.loadHabits();
wx.showToast({ title: "已添加「" + name + "」，今天还没打卡", icon: "none" });
});
},
onHabitToggle: function (e) {
var self = this;
var name = e.currentTarget.dataset.name;
var h = (this.data.habit.list || []).filter(function (x) { return x.name === name; })[0];
/* 已完成不允许再点：打卡是追加记录，重复点会把同一天写成多条 */
if (h && h.todayDone) { wx.showToast({ title: "今天已经打过卡了", icon: "none" }); return; }
Habits.checkin(name).then(function () { self.loadHabits(); });
},
onHabitFreq: function (e) {
var self = this;
Habits.pickRule(e.currentTarget.dataset.name, function () { self.loadHabits(); });
},
/* ---------- 习惯详细设置（2026-10-25 用户：像待办一样能设信息、天数） ---------- */
toggleHabitForm: function () {
var open = !this.data.habitForm;
if (!open) { this.setData({ habitForm: false }); return; }
/* 打开时用输入框那句话回填——此前直接 reset，导致"上面填了、下面空着"（用户 C6） */
var raw = String(this.data.habitInput || "").trim();
var p = Habits.parseHabitText(raw);
this.setData({
habitForm: true, hfOrig: "",
hfName: p.name || raw,
hfRule: p.rule, hfFreqLabel: Habits.freqLabel(p.rule),
hfStart: "", hfGoal: "", hfNote: p.note || "", hfBackfill: ""
});
},
resetHabitForm: function () {
this.setData({
hfName: "", hfOrig: "",
hfRule: { type: "daily" }, hfFreqLabel: "每天",
hfStart: "", hfGoal: "", hfNote: "", hfBackfill: ""
});
},
/* 点列表里某个习惯 → 把它的设置填回表单，改完保存即更新 */
onHabitDetail: function (e) {
var name = e.currentTarget.dataset.name;
var h = (this.data.habit.list || []).filter(function (x) { return x.name === name; })[0];
if (!h) return;
this.setData({
habitForm: true, hfOrig: name, hfName: name,
hfRule: h.rule || { type: "daily" }, hfFreqLabel: h.freqLabel || "每天",
hfStart: h.start || "", hfGoal: h.goal ? String(h.goal) : "", hfNote: h.note || "",
hfBackfill: ""
});
},
onHfName: function (e) { this.setData({ hfName: e.detail.value }); },
onHfGoal: function (e) { this.setData({ hfGoal: e.detail.value }); },
onHfNote: function (e) { this.setData({ hfNote: e.detail.value }); },
onHfStart: function (e) { this.setData({ hfStart: e.detail.value }); },
/* 表单里的频率选择只改内存，点「保存」才落库（与列表里那个即时生效的入口区分开） */
onHfFreq: function () {
var self = this;
var cur = Habits.freqLabel(this.data.hfRule);
var labels = Habits.PRESETS.map(function (p) {
return Habits.freqLabel(p.rule) === cur ? p.label + "（当前）" : p.label;
});
wx.showActionSheet({
itemList: labels,
success: function (res) {
var pick = Habits.PRESETS[res.tapIndex];
if (!pick) return;
self.setData({ hfRule: pick.rule, hfFreqLabel: Habits.freqLabel(pick.rule) });
},
fail: function () { }
});
},
onHabitSave: function () {
var self = this;
var rawName = String(this.data.hfName || "").trim();
var parsedName = Habits.parseHabitText(rawName).name || rawName;
var name;
if (this.data.hfOrig) {
/* 名称不可改：打卡记录按名称分组，改名等于和历史记录脱节。
与其悄悄建出一个"新习惯"、让老数据变成孤岛，不如直接告诉用户。 */
if (parsedName !== this.data.hfOrig) {
wx.showToast({ title: "名称暂不支持修改，请新建一个", icon: "none" });
return;
}
name = this.data.hfOrig;
} else {
name = String(parsedName).trim().slice(0, 10);
}
if (!name) { wx.showToast({ title: "先写个习惯名", icon: "none" }); return; }
var rule = this.data.hfRule || { type: "daily" };
Habits.saveHabit(name, {
type: rule.type || "daily", days: rule.days, n: rule.n,
start: this.data.hfStart || "",
goal: parseInt(this.data.hfGoal, 10) || 0,
note: String(this.data.hfNote || "").trim()
}).then(function () {
wx.showToast({ title: self.data.hfOrig ? "已保存修改" : "习惯已建立", icon: "none" });
Nlulearn.learn(name);          /* 详细设置里建的同样算一次信号 */
self.setData({ habitForm: false });
self.resetHabitForm();
self.loadHabits();
});
},
/* 补卡（2026-10-25）：原来只能跳去记账页说「昨天跑步」，现在就在习惯段补。
*同一天已有记录会被 Habits.checkinOn 挡掉，不会把累计次数刷虚高。 */
onHfBackfill: function (e) {
var name = this.data.hfOrig;
if (!name) { wx.showToast({ title: "先保存这个习惯再补卡", icon: "none" }); return; }
var day = e.detail.value;
var self = this;
this.setData({ hfBackfill: day });
Habits.checkinOn(name, day).then(function (ok) {
wx.showToast({ title: ok ? "已补 " + day : "这天已经打过卡了", icon: "none" });
if (ok) { self.loadHabits(); self.refresh(); }
});
},
/* 删除习惯：记录走软删（回收站 7 天可恢复），派生待办与设置条目一并清掉 */
onHabitDelete: function () {
var name = this.data.hfOrig;
if (!name) return;
var self = this;
wx.showModal({
title: "删除习惯「" + name + "」",
content: "会一并移除它的打卡记录和派生的待办。记录进回收站，7 天内可在那里恢复。",
confirmText: "删除",
confirmColor: "#E15D6E",
success: function (m) {
if (!m.confirm) return;
Habits.removeHabit(name).then(function () {
wx.showToast({ title: "已删除", icon: "none" });
self.setData({ habitForm: false });
self.resetHabitForm();
self.loadHabits();
self.refresh();
});
}
});
},
goHabits: function () { wx.navigateTo({ url: "/pages/habits/habits" }); },
goCalendar: function () { wx.navigateTo({ url: "/pages/calendar/calendar" }); },
/* 日程入口卡（日程方案第一批）：显示今日课概要，点进独立日程页 */
goSchedule: function () { wx.navigateTo({ url: "/pages/schedule/schedule" }); },
loadScheduleHint: function () {
var S = require("../../utils/schedule");
var sheets = S.list();
if (!sheets.length) {
this.setData({ schedName: "", schedHint: "建一张课表或班表，上课安排一目了然" });
return;
}
var sch = sheets[0];
var week = S.currentWeek(sch.termStart, sch.termWeeks);
var items = S.expandDay(sch, week, new Date().getDay()).map(function (w) { return w.item; });
var hint;
if (!items.length) {
hint = "今天没有安排，点击查看整周安排";
} else {
var nowMin = (function () { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); })();
var upcoming = null;
items.forEach(function (it) {
var st = it.start || (sch.slots && sch.slots[it.slot] && sch.slots[it.slot].start) || "";
if (!st) return;
var p = String(st).split(":").map(Number);
var m = (p[0] || 0) * 60 + (p[1] || 0);
if (m >= nowMin && (!upcoming || m < upcoming.m)) upcoming = { m: m, text: it.text, st: st };
});
hint = "今天 " + items.length + " 项" + (upcoming ? " · 下一项 " + upcoming.st + " " + upcoming.text : " · 今天的项目都已开始");
}
this.setData({ schedName: sch.name, schedHint: hint });
},
refresh: function () {
var self = this;
var today = todayStr();
/* P2-1 修正：返回 Promise（在 _all 赋值之后 resolve），
*供 syncReminders 串行等待，消除「云端提醒清单恒滞后一拍」 */
return Promise.all([Store.listEvents({ type: "todo" }), Store.listEvents({ type: "habit" })]).then(function (res) {
var list = res[0];
/* 习惯派生的待办：完成状态不存 todo.done，一律看今天有没有打卡记录。
*两份状态必然漂移（待办显示已完成、热力图却是空的）。 */
var doneToday = {};
(res[1] || []).forEach(function (h) {
if (todayStr(new Date(h.ts)) === today) doneToday[h.category || "打卡"] = true;
});
self._all = list;
var undone = [], fin = [];
var nowD = new Date();
list.forEach(function (e) {
var isRep = !!(e.repeat && e.repeat.type);
var isLong = !isRep && !!(e.from || e.to);
/* 1.2.0（用户 10-28）：今日归属只问一件事——今天该不该做它。
*单次：计划日 = 今天    长期：窗口含今天    周期：今天命中规则
*创建时间不参与。原来单次判的是 date === 今天，而 date 存的是创建日，
*于是「明天的事」建完就挤进今天；dueTs 为空时更是必然落今天。 */
if (!DUE.isDueOn(e, nowD)) return;
/* 长期待办：完成即退出（用户：会每天出现，直到完成为止）。
*单次与循环完成后仍沉底显示——勾错了要能当场取消回来。 */
if (isLong && e.done && !e.habitName) return;
if (isRep) {
var item = {
id: e.id, text: e.text || e.raw, sub: dueLineOf(e, nowD), note: e.note || "",
done: Repeat.isDoneToday(e), repeat: true
};
item.done ? fin.push(item) : undone.push(item);
} else if (isLong) {
var item2 = {
id: e.id, text: e.text || e.raw, sub: dueLineOf(e, nowD), note: e.note || "",
/* 习惯派生的待办：done 从打卡记录推导 */
done: e.habitName ? !!doneToday[e.habitName] : !!e.done,
repeat: false, habitName: e.habitName || ""
};
item2.done ? fin.push(item2) : undone.push(item2);
} else {
var item3 = {
id: e.id, text: e.text || e.raw, sub: dueLineOf(e, nowD), note: e.note || "",
done: !!e.done, repeat: false
};
item3.done ? fin.push(item3) : undone.push(item3);
}
});
/* 未完成在上，已完成沉底（参考滴答清单） */
var todayList = undone.concat(fin);
var doneCount = fin.length;
var doneStart = undone.length;
var todayPercent = todayList.length ? Math.round(doneCount * 100 / todayList.length) : 0;
self.setData({
todayLabel: today.slice(5).replace("-", "/"),
todayList: todayList, doneCount: doneCount,
doneStart: doneStart, todayPercent: todayPercent,
allCount: list.length
});
/* 全部待办列表：收录后立即可见，无论到期日是哪天；同样未完成在前 */
var undoneAll = [], doneAll = [];
list.forEach(function (e) {
var isRep = !!(e.repeat && e.repeat.type);
var row = {
id: e.id, text: e.text || e.raw,
/* 1.2.0（用户 10-28）：这里原来回落 e.date——那是**创建日**，
*所以「全部」里看到的日期跟「几号要做」完全不是一回事。
*现在一律说到期日（今天/明天/11/03/逾期 N 天/未排期）。 */
sub: allSubOf(e, nowD), note: e.note || "",
overdue: DUE.overdueDays(e, nowD) > 0,
done: e.habitName ? !!doneToday[e.habitName] : (isRep ? Repeat.isDoneToday(e) : !!e.done),
repeat: isRep, habitName: e.habitName || ""
};
row.done ? doneAll.push(row) : undoneAll.push(row);
});
/* 2026-11-01 用户 A4：逾期待办条数（只数未完成的）。
 *挂在「全部待办」标题上，收起状态也能看见——不然用户以为没有记录。 */
var odCount = 0;
undoneAll.forEach(function (r) { if (r.overdue) odCount++; });
self.setData({ allList: undoneAll.concat(doneAll), allDoneStart: undoneAll.length, overdueCount: odCount });
if (self.data.showWeek) self.updateWeek();
}).catch(function (err) {
console.error("refresh failed", err);
});
},
toggleAll: function () { this.setData({ showAll: !this.data.showAll }); },
/* 用户 10-16 反馈：已完成区默认折叠，点分隔行展开/收起 */
toggleDone: function () { this.setData({ showDone: !this.data.showDone }); },
/* ---------- 完成 / 打卡 / 撤销 ---------- */
onToggle: function (e) {
var id = e.currentTarget.dataset.id;
/* 用户 10-25：「全部待办」点圈圈没反应。根因——此处只查 todayList / weekTasks，
*唯独漏了 allList（全部待办的数据源），找不到 item 直接 return，静默吞掉点击。
*长按删除不走这个查找（只认 id），所以删除能用、圈圈不能点，症状正是「点圈没反应」。 */
var item = this.data.todayList.filter(function (x) { return x.id === id; })[0] ||
this.data.weekTasks.filter(function (x) { return x.id === id; })[0] ||
this.data.allList.filter(function (x) { return x.id === id; })[0];
if (!item) return;
var self = this;
/* 习惯派生的待办（2026-10-25 用户）：点圈不是给待办打勾，而是打卡。
*打卡记录才是唯一事实来源，待办的完成态是推导出来的，不能直接改 done。 */
if (item.habitName) {
if (item.done) { wx.showToast({ title: "今天已经打过卡了", icon: "none" }); return; }
Habits.checkin(item.habitName).then(function () {
self.refresh();
if (self.data.seg === "habit") self.loadHabits();
});
return;
}
/* 1.1.1-F4：攒钱待办勾选 —— 顺手问一句「存 ¥X 到「目标」？」，
*免得待办打勾了但罐里一分没进（下次数钱又冒出来）。
*分支条件收得极窄：只认 savingId + 「攒钱」tag，其他待办一律走下面的原路径。 */
var full = (this._all || []).filter(function (x) { return x.id === id; })[0] || item;
if (!item.done && full && full.savingId && (full.tags || []).indexOf("攒钱") >= 0) {
this._toggleSavingTodo(id, full);
return;
}
/* 1.1.2 真机反馈（用户 10-28）：「完成待办后，主页那个欠账还在，没有消失」。
*还款待办打勾 = 这笔还清了，顺手把「我的 → 欠款」里那条也划掉，
*否则待办清了账没清，欠款总额虚挂在那儿（见 utils/debtlib 的认领规则）。 */
if (!item.done && full && Debt.isDebtTodo(full)) {
this._toggleDebtTodo(id, full);
return;
}
/* 已完成 → 撤销（循环打卡不支持撤销当日打卡） */
if (item.done) {
if (item.repeat) return;
Store.updateEvent(id, { done: false }).then(function () {
self.refresh();
wx.showToast({ title: CONFIG.callout + "已撤销完成", icon: "none" });
});
return;
}
if (item.repeat) {
var ev = (this._all || []).filter(function (x) { return x.id === id; })[0];
if (!ev) return;
Store.updateEvent(id, Repeat.checkinPatch(ev)).then(function () {
var gain = CONFIG.gamification.expPerTaskLong;   /* 循环待办 = 长期待办 */
Gaming.addExp(gain);
self.refresh();
/* 1.1.2-P0：循环待办勾完不会从列表消失（明天还要用），
*但屏幕上看就是"勾了还在"，用户当成没同步。文案把这件事讲明白。 */
wx.showToast({
title: CONFIG.callout + "今日已打卡，明天还会出现（经验+" + gain + "）",
icon: "none", duration: 2400
});
});
} else {
Store.updateEvent(id, { done: true }).then(function () {
/* 分价须用 _all 原始事件：列表行不带 date/from，直接传 item 会永远拿短期 */
var ev = (this._all || []).filter(function (x) { return x.id === id; })[0];
var gain = Gaming.taskExpOf(ev || item);
var g = Gaming.addExp(gain);
self.refresh().then(function () { self.syncReminders(); });   /* A2：办结即出队，_all 就绪后再同步 */
wx.showToast({ title: CONFIG.callout + "待办完成，经验+" + gain + (g.leveledUp ? "，升级至 Lv." + g.level : ""), icon: "none" });
}.bind(this));
}
},
/* 攒钱待办：把「待办打勾」与「钱真的进了罐」对齐（方案 5.5）。
*取消 = 只打勾 —— 用户当天可能已经在攒钱页手动存过，替他做主反而多存一次。
*金额默认取文案末尾的钱（月度约定=约定额 / 到期提醒=缺口全额），弹窗里可改。 */
_toggleSavingTodo: function (id, ev) {
if (!ev || !ev.savingId) return;
var self = this;
var sv = S.get(ev.savingId);
/* 目标已删：没法对齐，按普通待办收尾（不能让人点不动） */
if (!sv) { this._finishSavingTodo(id, ev, 0); return; }
var amt = savingAmtOf(ev.text);
wx.showModal({
title: "存进「" + sv.name + "」",
content: amt > 0 ? String(amt) : "",
editable: true,
placeholderText: "存入金额",
confirmText: "存进去",
cancelText: "只打勾",
success: function (res) {
var v = parseFloat(res.content);
if (!res.confirm || !v || v <= 0) { self._finishSavingTodo(id, ev, 0); return; }
S.deposit(S.get(sv.id), v, "从待办存入").then(function () {
self._finishSavingTodo(id, ev, v);
}).catch(function () { self._finishSavingTodo(id, ev, 0); });
},
fail: function () { self._finishSavingTodo(id, ev, 0); }
});
},
/* 还款待办：打勾 = 还清。问一句再划掉欠款（用户可能只是想「今天先不提醒」）。
*取消 = 只打勾，不动欠款清单——跟攒钱待办「只打勾」同一个保守口径。 */
_toggleDebtTodo: function (id, ev) {
var self = this;
var nm = Debt.nameOfTodo(ev) || "这笔欠款";
var idx = Debt.indexOfTodo(ev);
var finish = function (removed) {
var patch = ev.repeat ? Repeat.checkinPatch(ev) : { done: true };
Store.updateEvent(id, patch).then(function () {
var gain = ev.repeat ? CONFIG.gamification.expPerTaskLong : Gaming.taskExpOf(ev);
var g = Gaming.addExp(gain);
self.refresh().then(function () { self.syncReminders(); });
wx.showToast({
title: removed ? "已还清，欠款已划掉 · 经验+" + gain : CONFIG.callout + "已打勾，经验+" + gain,
icon: "none", duration: 2000
});
}).catch(function () {
wx.showToast({ title: "没保存上，再点一次", icon: "none" });
});
};
wx.showModal({
title: "「" + nm + "」还清了？",
content: idx >= 0
? "点「还清了」会同时从「我的 → 欠款」里划掉这笔，欠款总额一起减掉。"
: "欠款清单里没找到这一笔，只能先打勾。",
confirmText: idx >= 0 ? "还清了" : "打勾",
cancelText: "只打勾",
success: function (res) {
if (!res.confirm) { finish(false); return; }
Debt.settleByTodo(ev).then(function (r) {
finish(!!(r && r.removed));
}).catch(function () { finish(false); });
}
});
},
/* 收尾：打勾（循环待办走打卡补丁）+ 经验 + 刷新 + 提醒出队 */
_finishSavingTodo: function (id, ev, saved) {
if (!ev || !id) return;
var self = this;
var donePatch = ev.repeat ? Repeat.checkinPatch(ev) : { done: true };
Store.updateEvent(id, donePatch).then(function () {
var gain = ev.repeat ? CONFIG.gamification.expPerTaskLong : Gaming.taskExpOf(ev);
var g = Gaming.addExp(gain);
self.refresh().then(function () { self.syncReminders(); });   /* A2：办结即出队 */
wx.showToast({
title: saved > 0
? "已存 ¥" + saved + "，经验+" + gain + (g.leveledUp ? "，升级至 Lv." + g.level : "")
: CONFIG.callout + "已打勾，经验+" + gain + (g.leveledUp ? "，升级至 Lv." + g.level : ""),
icon: "none", duration: 2000
});
});
},
/* 长按删除（列表与周视图通用） */
/* 1.1.2-P0（用户 10-28「待办完成了，可能哪里还有一个」）：
*反向链路原来只有「勾选回写宿主」，删除这条路什么都不说——
*用户把一条还款提醒删了，欠款清单里那笔还挂着，两边对不上却没有任何提示。
*这里不是替用户删欠款（他可能只是想关掉提醒），而是把话说清楚。 */
onDelete: function (e) {
var self = this;
var id = e.currentTarget.dataset.id;
var text = e.currentTarget.dataset.text;
var full = (this._all || []).filter(function (x) { return x.id === id; })[0];
var tail = "";
if (full && Debt.isDebtTodo(full)) {
tail = "。它同时是「" + (Debt.nameOfTodo(full) || "欠款") + "」的还款提醒，删掉只是不再提醒，欠款本身还在「我的 → 欠款」里。";
} else if (full && full.savingId) {
tail = "。它是攒钱目标的提醒，删掉只是不再提醒，目标本身不受影响。";
} else if (full && full.courseId) {
tail = "。它是课表生成的上课提醒，删掉后重进课表不会自动补回来。";
}
wx.showModal({
title: "删除待办", content: "删除「" + text + "」？" + tail,
confirmText: "删除",
success: function (res) {
if (res.confirm) Store.deleteEvent(id).then(function () {
self.refresh().then(function () { self.syncReminders(); });   /* A2：长按删除同样须出队（P2-1 补路径） */
});
}
});
},
/* ---------- C-08 左滑删除（2026-10-30 真机 V1.1） ----------
*用户预期「左滑露出删除」，原来只有长按菜单。长按保留，两条路都在。
*手势的三个坑，都在这里处理掉了：
*① 与竖向滚动打架 —— 方向锁：横向位移明显大于纵向（1.3 倍）才认成滑动，
*否则这个 touchmove 完全不拦，页面照常滚动；
*② 滑动松手会顺手触发 tap（打开编辑弹层）—— 滑动过就吞掉紧随的一次点击；
*③ 列表里同时开好几条 —— 每次吸附只保留一条展开，其余归零。 */
onSwipeStart: function (e) {
var t = e.touches && e.touches[0];
if (!t) return;
var id = e.currentTarget.dataset.id;
this._sw = {
x: t.clientX, y: t.clientY, id: id, dir: "", moved: false,
base: (this.data.sxMap || {})[id] || 0
};
},
onSwipeMove: function (e) {
var s = this._sw, t = e.touches && e.touches[0];
if (!s || !t) return;
var dx = t.clientX - s.x, dy = t.clientY - s.y;
if (!s.dir) {
if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;   /* 手抖不判定方向 */
s.dir = Math.abs(dx) > Math.abs(dy) * 1.3 ? "x" : "y";
}
if (s.dir !== "x") return;
s.moved = true;
var v = Math.max(-140, Math.min(0, s.base + dx));
var patch = {};
patch["sxMap." + s.id] = v;
this.setData(patch);
},
onSwipeEnd: function () {
var s = this._sw;
if (!s) return;
this._sw = null;
if (!s.moved) return;
var cur = (this.data.sxMap || {})[s.id] || 0;
var patch = {};
var open = this.data.sxMap || {};
for (var k in open) {
if (open.hasOwnProperty(k) && open[k]) patch["sxMap." + k] = 0;
}
/* 过半吸附到底，否则回弹 */
patch["sxMap." + s.id] = cur < -70 ? -140 : 0;
this.setData(patch);
var self = this;
this._swallowTap = true;
setTimeout(function () { self._swallowTap = false; }, 320);
},
/* ---------- 点待办 → 编辑弹层 ---------- */
onEditTap: function (e) {
/* 左滑松手后的那一次点击不算「打开编辑」：先把展开的条目收回去 */
if (this._swallowTap) {
this._swallowTap = false;
var open = this.data.sxMap || {};
var patch = {}, has = false;
for (var k in open) { if (open.hasOwnProperty(k) && open[k]) { patch["sxMap." + k] = 0; has = true; } }
if (has) this.setData(patch);
return;
}
var id = e.currentTarget.dataset.id;
var ev = (this._all || []).filter(function (x) { return x.id === id; })[0];
if (!ev) return;
var r = ev.repeat || {};
var mode = repeatToRule(r);
/* 版本L（2026-10-31 真机证实）：repeatToRule 返回 "weekly:1,3,5"/"interval:2"
*带参形态，而弹层 WXML 的高亮/周几圆圈条件全部是 edit.mode === 'weekly' 纯串
*比较——循环待办点开编辑，按钮全灰、周几丢失；更糟的是 onSaveEdit 各分支
*也匹配不上 "weekly:1,3,5"，落进单次分支 repeat 被清成 null——打开直接保存
*就会把循环静默改成单次。归一成纯类型，days 由 weekChips 带出（保存端本就
*从 weekChips 收集，两端口径一致）。 */
if (mode && mode.indexOf("weekly:") === 0) mode = "weekly";
else if (mode && mode.indexOf("interval:") === 0) mode = "interval";
if (!r.type && (ev.from || ev.to)) mode = "range";
var timeM = String(ev.start || ev.due || "").match(/(\d{1,2}:\d{2})/);
/* 1.2.0 真机 V1.1 B-08（2026-10-30）：「晚上10点刷牙」建出的习惯，点开编辑详情
*看到的是 8 点——原来这里恒兜底 "08:00"，而习惯派生的待办身上根本没有时刻字段
*（时刻记在习惯规则的 at 上）。用户一确认保存，22:00 就被静默改成 08:00，
*不只是显示错，是数据被改。顺序改为：待办自身的 HH:MM → 习惯规则的 at → 空。 */
var startTime = timeM ? timeM[1] : "";
if (!startTime && ev.habitName) {
try {
var hr = (Habits.getRules() || {})[ev.habitName];
if (hr && hr.at) startTime = hr.at;
} catch (e3) { /* 规则读不到就按未设置处理 */ }
}
this.setData({
edit: {
id: ev.id, text: ev.text || ev.raw, mode: mode,
note: ev.note || "",   /* 版本3：备注带出 */
remind: ev.remind === true,                              /* A2：提醒带出 */
canRemind: !r.type && !(ev.from || ev.to),               /* A2：仅单次待办可提醒（循环/长期无到点语义） */
weekChips: weekChipsOf(r.type === "weekly" ? (r.days || []) : []),   /* 版本L：days 直接从 repeat 带出，不再依赖 mode 字符串形态 */
hours: r.type === "interval" ? String(r.hours) : "3",
start: startTime,
end: ev.end || "",
from: ev.from || "", to: ev.to || "",
/* 1.2.0 审计 B03：把原计划日带上，保存时只改时刻、不改日期 */
dueTs: DUE.dueTsOf(ev),
/* 1.2.0 待办补强（2026-10-30 用户）：单次待办要能直接改日期。
*只认**真实存着的** dueTs，不走 DUE.dueTsOf —— 那个函数对空值会回落到创建日，
*于是「无日期」的待办一打开弹层就显示今天，用户只改个标题一保存就被写死成今天，
*第二天从「自动消失」变成「逾期 1 天」。这正是 w76/B03 要防的静默改数据。
*空串 = 这条没有日期，picker 显示提示语；用户不动它，保存时仍走原逻辑。 */
dateStr: (function () {
var raw = Number(ev.dueTs);
return (isFinite(raw) && raw > 0) ? ymdOf(new Date(raw)) : "";
})(),
/* dueTsOf 对空值会回落到创建日，用来「回显」没问题，用来判断
*「这条到底有没有日期」就会出错。单独留一个真假标记。 */
dueReal: (function () { var r = Number(ev.dueTs); return isFinite(r) && r > 0; })(),
/* 2026-11-01 真机 A8：月循环的原规则整份带出（day/days/lastDone 全留），
 * 保存时原样写回——用户只改标题时，几号和打卡记录都不该被动。
 * monthDay 只作输入框回显，改动后保存时合并进原规则。 */
monthRepeat: r.type === "monthly" ? JSON.parse(JSON.stringify(r)) : null,
monthDay: r.type === "monthly" ? String((r.days && r.days.length ? r.days[0] : r.day) || 1) : "1",
sub: subOf(ev)
}
});
},
closeEdit: function () { this.setData({ edit: null }); },
onEditText: function (e) { this.setData({ "edit.text": e.detail.value }); },
onEditNote: function (e) { this.setData({ "edit.note": e.detail.value }); },   /* 版本3：备注 */
/* A2：到点提醒开关（开启时拉订阅授权；循环/长期待办不展示该行） */
onEditRemind: function () {
var self = this;
if (!this.data.edit.canRemind) return;
if (this.data.edit.remind) { this.setData({ "edit.remind": false }); return; }
var tmplId = (CONFIG.notify && CONFIG.notify.remindTemplateId) || "";
if (!tmplId || !wx.requestSubscribeMessage) {
wx.showModal({
title: "提醒未配置",
content: "需先在小程序后台申领「订阅消息」模板，并把模板 ID 填入 config.js 的 notify.remindTemplateId，才能到点推送提醒。",
showCancel: false
});
return;
}
wx.requestSubscribeMessage({
tmplIds: [tmplId],
success: function (res) {
if (res[tmplId] === "accept") {
self.setData({ "edit.remind": true });
wx.showToast({ title: "已开提醒，保存后生效", icon: "none" });
} else {
wx.showToast({ title: "未授权订阅，暂不提醒", icon: "none" });
}
},
fail: function (err) {
/* W-10 同源修正：fail 不吞 errMsg，真机可定位（与 morning 页同口径） */
var raw = String((err && err.errMsg) || "");
console.warn("[tasks] requestSubscribeMessage fail:", raw);
if (raw.indexOf("No template data") >= 0) {
wx.showModal({
title: "订阅模板失效",
content: "小程序后台查不到该模板 ID 的有效数据。请到 mp.weixin.qq.com → 功能 → 订阅消息 → 我的模板，核对模板状态与所属类目；必要时重新选用模板，把新 ID 填入 config.js 的 remindTemplateId。",
showCancel: false
});
return;
}
var msg = raw.replace(/^requestSubscribeMessage:fail\s*/, "") || "未知原因";
wx.showToast({ title: ("订阅失败：" + msg).slice(0, 30), icon: "none" });
}
});
},
onEditRepeat: function (e) { this.setData({ "edit.mode": e.currentTarget.dataset.r }); },
onEditWeekChip: function (e) {
var val = e.currentTarget.dataset.val;
var chips = this.data.edit.weekChips.map(function (c) {
if (c.val === val) c.on = !c.on;
return c;
});
this.setData({ "edit.weekChips": chips });
},
onEditHours: function (e) { this.setData({ "edit.hours": e.detail.value }); },
/* 2026-11-01 真机 A8：月循环的「几号」——只改输入框，保存时才落库 */
onEditMonthDay: function (e) { this.setData({ "edit.monthDay": e.detail.value }); },
onEditStart: function (e) { this.setData({ "edit.start": e.detail.value }); },
onEditEnd: function (e) { this.setData({ "edit.end": e.detail.value }); },
onEditFrom: function (e) { this.setData({ "edit.from": e.detail.value }); },
onEditTo: function (e) { this.setData({ "edit.to": e.detail.value }); },
/* 单次待办改日期（1.2.0 待办补强，2026-10-30）：只改 picker 上的字符串，
*真正落到 dueTs 在 onSaveEdit —— 中途点「取消」不该动数据。 */
onEditDate: function (e) { this.setData({ "edit.dateStr": e.detail.value }); },
onSaveEdit: function () {
var self = this;
var edit = this.data.edit;
var text = String(edit.text || "").trim();
if (!text) { wx.showToast({ title: "内容不能为空", icon: "none" }); return; }
var patch = { text: text, raw: text, start: "", end: "", from: "", to: "", note: String(edit.note || "").trim(), remind: false };
var repeat = null;
if (edit.mode === "range") {
/* 长期待办：范围内每天出现 */
if (!edit.from) { wx.showToast({ title: "选一下开始日期", icon: "none" }); return; }
if (edit.to && edit.to < edit.from) { wx.showToast({ title: "结束日期不能早于开始", icon: "none" }); return; }
patch.from = edit.from; patch.to = edit.to;
if (edit.start) { patch.start = edit.start; patch.end = edit.end || ""; }
patch.repeat = null; patch.done = false;
} else if (edit.mode === "daily") {
repeat = { type: "daily" };
} else if (edit.mode === "weekly") {
var days = edit.weekChips.filter(function (c) { return c.on; }).map(function (c) { return c.val; });
if (!days.length) { wx.showToast({ title: "选一下周几", icon: "none" }); return; }
repeat = { type: "weekly", days: days };
} else if (edit.mode === "interval") {
var h = parseInt(edit.hours, 10);
if (!h || h <= 0) { wx.showToast({ title: "小时数需大于 0", icon: "none" }); return; }
repeat = { type: "interval", hours: h };
} else if (edit.mode === "monthly") {
/* 2026-11-01 真机 A8：月循环是自己的分支——原来没有它，落到下面的「单次」，
 * 打开→保存就把 repeat 清成 null。这里在原规则副本上只改几号，
 * day/days/lastDone 其余字段一律保留；多日期（每月1号15号）只改第一个。 */
var md = parseInt(edit.monthDay, 10);
if (!md || md < 1 || md > 31) { wx.showToast({ title: "几号要在 1~31 之间", icon: "none" }); return; }
var mrep = (edit.monthRepeat && edit.monthRepeat.type === "monthly")
  ? JSON.parse(JSON.stringify(edit.monthRepeat)) : {};
mrep.type = "monthly";
mrep.day = md;
if (mrep.days && mrep.days.length) mrep.days = [md].concat(mrep.days.slice(1));
repeat = mrep;
}
if (repeat) {
patch.repeat = repeat; patch.done = false;
if (edit.mode !== "interval" && edit.start) { patch.start = edit.start; patch.end = edit.end || ""; }
patch.due = patch.start || "";
/* 1.2.0 待办补强（2026-10-30 用户）：循环待办也能限定起止区间。
*不填就留空——空 from/to 的循环行为与以前完全一致，存量数据零影响。 */
if (edit.from && edit.to && edit.to < edit.from) {
wx.showToast({ title: "结束日期不能早于开始", icon: "none" }); return;
}
patch.from = edit.from || "";
patch.to = edit.to || "";
} else if (edit.mode !== "range") {
/* 单次待办 */
patch.repeat = null;
/* 1.2.0 审计 B03（2026-10-29）：原来这里 `var d = new Date()`，即「从今天重算」。
*于是改一条「后天体检」的文案/备注，保存后计划日被悄悄改成今天，
*它从「后天」跳进「今日要事」并进晨报——静默改写用户数据，改的正是"哪天做"。
*现在沿用原计划日的**日期**，只替换用户可见的时刻；原值缺失才落今天。 */
var baseTs = Number(edit.dueTs);
/* 只认「用户选了」或「本来就有」——dueTsOf 回落出来的创建日不算 */
var hasDate = !!edit.dateStr || edit.dueReal === true;
/* 1.2.0 待办补强（2026-10-30）：原来是「一律落一个新 dueTs，没原值就落今天」，
*于是「无日期」的待办只改个标题，就被写死成今天，第二天变成「逾期 1 天」。
*w76 定的口径是不编造时间——没日期也没时刻就什么都不写，让 patch 不带这个键，
*updateEvent 是纯 patch，不写就不会覆盖原值。 */
if (hasDate || edit.start) {
var d;
/* 用户在详情里选了日期，就以选的为准；否则回落到原计划日 */
if (edit.dateStr) {
var dp = String(edit.dateStr).split("-");
d = new Date(+dp[0] || 1970, (+dp[1] || 1) - 1, +dp[2] || 1);
} else if (hasDate) {
d = new Date(baseTs);
} else {
d = new Date();
}
var parts = (edit.start || "08:00").split(":");
d.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10), 0, 0);
patch.dueTs = d.getTime();
var dayLabel = DUE.dueTextOf({ dueTs: patch.dueTs });
/* 过期项 dueTextOf 给的是「逾期 N 天」，当日期文案不合适，换成 MM/DD */
if (/^(逾期|昨天)/.test(dayLabel)) {
dayLabel = (d.getMonth() + 1) + "/" + (d.getDate() < 10 ? "0" : "") + d.getDate();
}
patch.due = dayLabel + (edit.start ? " " + edit.start : "");
} else {
patch.due = "";   /* 无日期无时刻 → 保持「未排期」，不编造 */
}
/* 1.2.0 待办补强（2026-10-30）：单次待办原来只把时刻拼进 due 文案，
*start 字段被上面 patch 初始化的 "" 清掉了 —— 数据里其实没有时刻，
*列表要显示「今天 14:00」就得靠 due 这个字符串反解。现在显式落库。 */
patch.start = edit.start || "";
patch.remind = edit.remind === true;   /* A2：仅单次待办落 remind 字段 */
if (edit.end) patch.end = edit.end;
}
Store.updateEvent(edit.id, patch).then(function () {
self.setData({ edit: null });
self.refresh().then(function () { self.syncReminders(); });   /* A2：待办变更后同步（等 _all 就绪） */
wx.showToast({ title: CONFIG.callout + "待办已更新", icon: "none" });
});
},
/* A2：把「开了提醒的未完成单次待办」同步到云端（taskRemind 定时器扫描推送）。
*只在待办变更点调用，不在 onShow 里刷——避免每次进页都打云函数 */
syncReminders: function () {
if (!wx.cloud || !wx.cloud.callFunction) return;
var RemindLib = require("../../utils/remindlib.js");
var items = RemindLib.collectReminders(this._all || []);
wx.cloud.callFunction({
name: "taskRemind",
data: { action: "sync", items: items }
}).catch(function () { /* 静默：环境未部署时不断链，下次变更会再试 */ });
},
onDeleteEdit: function () {
var self = this;
var edit = this.data.edit;
wx.showModal({
title: "删除待办", content: "删除「" + edit.text + "」？",
confirmText: "删除",
success: function (res) {
if (!res.confirm) return;
Store.deleteEvent(edit.id).then(function () {
self.setData({ edit: null });
self.refresh().then(function () { self.syncReminders(); });   /* A2：删除后同步（等 _all 就绪再出队） */
});
}
});
},
/* ---------- 周视图（长期安排表） ---------- */
onWeekToggle: function () {
var show = !this.data.showWeek;
if (show && !this.data.weekDays.length) this.buildWeek();
this.setData({ showWeek: show });
if (show) this.updateWeek();
},
buildWeek: function () {
var now = new Date();
var offset = (now.getDay() + 6) % 7;   /* 周一为起点 */
var monday = new Date(now.getTime() - offset * 86400000);
var days = [], selIdx = 0;
for (var i = 0; i < 7; i++) {
var d = new Date(monday.getTime() + i * 86400000);
var key = todayStr(d);
days.push({
ch: WEEK_CH[d.getDay()], key: key,
date: key.slice(5).replace("-", "/"),
isToday: key === todayStr()
});
if (key === todayStr()) selIdx = i;
}
this.setData({ weekDays: days, weekSelIdx: selIdx });
},
onWeekSel: function (e) {
this.setData({ weekSelIdx: e.currentTarget.dataset.idx });
this.updateWeek();
},
updateWeek: function () {
var days = this.data.weekDays;
if (!days.length) { this.setData({ weekTasks: [] }); return; }
/* 兜底（2026-10-26 全量体检）：weekSelIdx 越界（周视图重建、跨周后旧下标残留）
时 days[idx] 为 undefined，sel.key 会抛错——refresh 里包着 catch，
表现是"列表不刷新"而不是崩溃，最难查。回落到第一天。 */
var sel = days[this.data.weekSelIdx] || days[0];
var selDate = dateFromKey(sel.key, 12);
/* 1.2.0（用户 10-28）：周视图原来自己又写了一套判定，末行还留着
*「e.date === 选中的那天」——date 是创建日，选中创建日就会把这条
*没排期的待办假阳性显示出来。改为与今日/全部共用同一个判据。 */
var tasks = (this._all || []).filter(function (e) {
return DUE.isDueOn(e, selDate);
}).map(function (e) {
var isRep = !!(e.repeat && e.repeat.type);
var done = isRep ? Repeat.isDoneToday(e, selDate) : !!e.done;
/* 周视图的「今天/明天」要相对**选中的那天**算，不是相对真实今天 */
return { id: e.id, text: e.text || e.raw, sub: dueLineOf(e, selDate), done: done, repeat: isRep };
});
this.setData({ weekTasks: tasks });
},
/* ---------- 一句话新建 ---------- */
/* 用户 10-25：输入即同步到「详细设置 → 内容」，免得同一句话打两遍。
只做单向同步（输入框 → 表单）；用户在表单里改了内容不会反向覆盖输入框，
否则会把"我要新建一句新的"变成"改上一句"。 */
onInput: function (e) {
var v = e.detail.value;
this.setData({ input: v, formText: v });
},
onQuickAdd: function () {
var self = this;
var text = String(this.data.input || "").trim();
if (!text) { wx.showToast({ title: "先说点什么", icon: "none" }); return; }
/* 2026-10-26 用户 C：详细设置面板开着时点「收录」，以前完全忽略表单——
手动补上的结束时间、周几照样丢，落库的却是原始整句。
表单开着就代表用户已经在这上面调过东西，直接按表单存。 */
if (this.data.showForm) { this.onFormSave(); return; }
/* W-bugfix(用户10-19)：防重锁——真机连点/事件双触发重复落库，上一次落库未完成前忽略点击。
*2026-10-25 用户反馈"点了没反应，还是没有任何反应"：
*锁一旦没被释放，之后每次点击都会静默 return，表现就是彻底没反应。
*所以这里补三件事，任何一条都不许再无声失败：
*① 上锁期间给可见提示，用户至少知道"点到了"；
*② 每条落库链都带 catch —— 失败也释放锁；
*③ 8 秒兜底超时，万一还有没覆盖到的异常，锁也会自己解开。 */
if (this._saving) {
wx.showToast({ title: "上一条还在处理，稍等一下", icon: "none", duration: 1200 });
return;
}
this._saving = true;
var released = false;
var release = function () {
if (released) return;
released = true;
self._saving = false;
if (self._lockTimer) { clearTimeout(self._lockTimer); self._lockTimer = null; }
};
self._lockTimer = setTimeout(function () { release(); }, 8000);
var fail = function (e) {
release();
try { console.warn("[onQuickAdd]", e && (e.message || e)); } catch (err) { /* 忽略 */ }
wx.showToast({ title: "收录失败，请重试", icon: "none" });
};
/* 重复判定（2026-10-25 用户 C2）：同一条内容重复收录会生成两条一模一样的待办 */
var dupOf = function (cand) {
var txt = (cand && cand.text) || "";
var sig = JSON.stringify((cand && cand.repeat) || null);
var st = (cand && cand.start) || "";
return (self._all || []).filter(function (x) {
/* 1.2.0：同内容不同到期日 = 两条（与首页判重同口径） */
return !x.done && ((x.text || x.raw || "") === txt)
&& JSON.stringify(x.repeat || null) === sig
&& ((x.start || "") === st)
&& DUE.sameDue(x, cand);
})[0];
};
try {
/* ① 课表文本优先（版本 D：粘贴「周一三五 1-2节 高数」→ 循环课节） */
var course = safe(function () { return LocalNLU.detectCourse(text); }, null);
if (course) {
course.raw = text;
if (dupOf(course)) { wx.showToast({ title: "这条已经收录过了", icon: "none" }); release(); return; }
Store.addEvent(course).then(function (added) {
self.setData({ input: "" });
release();                       /* 先解锁：刷新慢不该挡住下一次点击（用户 C4） */
safe(function () { self.afterAdd([added.id]); }, null);
wx.showToast({ title: CONFIG.callout + "循环待办已建立（" + safe(function () { return Repeat.describe(course); }, "") + "）", icon: "none" });
}).catch(fail);
return;
}
/* ② 循环意图（须带「每/逢」标记，版本 D 锚定）
*2026-10-25 用户：「周一、三、五早上8点到10点背单词」直接点收录时，
*因为少了「每」字，Repeat 认不出循环，结果收录成一条叫整句的普通待办。
*这里补一个归一化：**出现两个以上星期字**才当循环（「周一、三、五」），
*单个星期字仍按具体日期处理（「周一开会」= 这周一，不是每周一）。 */
var weekNorm = text;
if (!/每\s*(周|星期)/.test(text)) {
var mw = text.match(/(?:周|星期)\s*([一二三四五六日天0-9](?:[\s、,，和\/]*[一二三四五六日天0-9])*)/);
if (mw) {
var ds0 = mw[1].replace(/[\s、,，和\/]/g, "");
if (ds0.length >= 2) weekNorm = text.replace(mw[0], "每周" + ds0);
}
}
/* ② 循环意图——2026-10-31 真机反馈二（统一解析引擎·约束6.1）：优先走
*LocalNLU 周期引擎（与首页无前缀路径同一套），自带中文数字时刻归一
*（「下午两点」→14:00）、dueTs 下一次激活排期、时刻剥离命名。
*原双套解析（Repeat+本地parseTimeRange）曾给出「每下午两点例会/默认08:00」，
*保留为兜底（LocalNLU 没接住时行为不变）。 */
var cycEvs = safe(function () { return LocalNLU.parseMulti(weekNorm, new Date()); }, null) || [];
var cycEv = cycEvs.filter(function (e) { return e && e.repeat && e.type === "todo"; })[0];
if (cycEv) {
var evC = { type: "todo", raw: text, text: cycEv.text, repeat: cycEv.repeat };
if (cycEv.start) { evC.start = cycEv.start; evC.end = cycEv.end || ""; evC.due = cycEv.due || cycEv.start; }
if (cycEv.dueTs) evC.dueTs = cycEv.dueTs;
if (cycEv.category) evC.category = cycEv.category;
if (dupOf(evC)) { wx.showToast({ title: "这条已经收录过了", icon: "none" }); release(); return; }
Store.addEvent(evC).then(function (added) {
self.setData({ input: "" });
release();
safe(function () { self.afterAdd([added.id]); }, null);
wx.showToast({ title: CONFIG.callout + "循环待办已建立（" + safe(function () { return Repeat.describe(evC); }, "") + "）", icon: "none" });
}).catch(fail);
return;
}
var rep = safe(function () { return Repeat.parseSentence(weekNorm); }, null);
if (rep && rep.text) {
var range = safe(function () { return parseTimeRange(rep.text); }, null);
var ev = { type: "todo", raw: text, text: range ? range.text : rep.text, repeat: rep.repeat };
if (range) { ev.start = range.start; ev.end = range.end; ev.due = range.start; }
if (dupOf(ev)) { wx.showToast({ title: "这条已经收录过了", icon: "none" }); release(); return; }
Store.addEvent(ev).then(function (added) {
self.setData({ input: "" });
release();
safe(function () { self.afterAdd([added.id]); }, null);
wx.showToast({ title: CONFIG.callout + "循环待办已建立（" + safe(function () { return Repeat.describe(ev); }, "") + "）", icon: "none" });
}).catch(fail);
return;
}
/* ③ 时间段 → 限时待办。版本K：先解析日期词（明天/后天/大后天/周X）按对应日
落 dueTs，没有才落今天（真机「明天早上11点」落今天证实） */
var tr = safe(function () { return parseTimeRange(text); }, null);
if (tr && tr.text) {
var parts0 = tr.start.split(":");
var d0 = new Date();
var dueLabel = "今天";
var mDay = text.match(/^(?:周|星期|礼拜)([一二三四五六日天0-9])/);
if (/大后天/.test(text)) { d0.setDate(d0.getDate() + 3); dueLabel = "大后天"; }
else if (/后天/.test(text)) { d0.setDate(d0.getDate() + 2); dueLabel = "后天"; }
else if (/明天/.test(text)) { d0.setDate(d0.getDate() + 1); dueLabel = "明天"; }
else if (mDay) {
var dm = { "日": 0, "天": 0, "0": 0, "7": 0, "一": 1, "1": 1, "二": 2, "2": 2, "三": 3, "3": 3, "四": 4, "4": 4, "五": 5, "5": 5, "六": 6, "6": 6 }[mDay[1]];
if (dm !== undefined) {
var add = (dm - d0.getDay() + 7) % 7;
if (add === 0) add = 7;
d0.setDate(d0.getDate() + add);
dueLabel = "周" + mDay[1];
}
}
d0.setHours(parseInt(parts0[0], 10), parseInt(parts0[1], 10), 0, 0);
Store.addEvent({
type: "todo", raw: text, text: tr.text,
start: tr.start, end: tr.end,
due: dueLabel + " " + tr.start, dueTs: d0.getTime()
}).then(function (added) {
self.setData({ input: "" });
release();
safe(function () { self.afterAdd([added.id]); }, null);
wx.showToast({ title: CONFIG.callout + "已收录（" + dueLabel + " " + tr.start + (tr.end ? "~" + tr.end : "") + "）", icon: "none" });
}).catch(fail);
return;
}
/* ④ 其他交给智能解析器（AI 优先） */
AIParser.parseMulti(text).then(function (evs) {
if (!evs.length) {
var chat = AIParser.lastReply();
wx.showToast({ title: chat || "没有需要记录的内容", icon: "none", duration: chat ? 2600 : 1500 });
release();
return;
}
var fresh = evs.filter(function (ev) { return !dupOf(ev); });
if (!fresh.length) {
wx.showToast({ title: "这些都已经收录过了", icon: "none" });
release();
return;
}
return Promise.all(fresh.map(function (ev) {
/* 统一口径（2026-10-25 用户）：建习惯不打卡——只登记设置并投影长期待办，
与首页路径一个行为（applyGoal 的目标天数也由 registerFromEvent 一并落） */
if (ev.type === "habit") return Habits.registerFromEvent(ev);
return Store.addEvent(ev).then(function (r) { return r; });
})).then(function (added) {
var todos = added.filter(function (e) { return e.type === "todo"; }).length;
var rep2 = AIParser.lastReply();
self.setData({ input: "" });
release();
safe(function () { self.afterAdd(added.map(function (e) { return e.id; })); }, null);
wx.showToast({
title: rep2 ? rep2 + "（含待办 " + todos + "）"
: CONFIG.callout + "已收录 " + added.length + " 条（含待办 " + todos + "）",
icon: "none"
});
});
}).catch(function (e) {
fail(e);
});
} catch (err) {
/* 同步异常也不许让锁烂在那里。
而且解析层面挂了也不能把用户打的字丢掉——按普通待办先记下来，
总比"什么都没发生"强。 */
try { console.warn("[onQuickAdd] 回退普通待办", err && err.message); } catch (ignore) { /* 忽略 */ }
Store.addEvent({ type: "todo", raw: text, text: text }).then(function (added) {
self.setData({ input: "" });
self.afterAdd([added.id]);
wx.showToast({ title: "没能解析，已按普通待办记下", icon: "none" });
release();
}).catch(function (e2) { fail(e2); });
}
},
/* ---------- 详细表单新建 ---------- */
/* 打开详细设置时，把输入框那句话拆成字段（用户 10-25）：
「周一、三、五早上8点到10点背单词」→ 内容=背单词 / 模式=每周几 / 周一三五 / 08:00~10:00
此前只把整句塞进「内容」，时间和周期都没进对应字段。 */
parseToForm: function (raw) {
var t = String(raw || "").trim();
var out = { formText: t, formRepeat: "none" };
if (!t) return out;
var tr = safe(function () { return parseTimeRange(t); }, null);   /* 复用页面既有的时段解析 */
var base = (tr && tr.text) ? tr.text : t;
if (tr && tr.start) { out.formTime = tr.start; out.formEndTime = tr.end || ""; }
var WEEK = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 7, "天": 7, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7 };
/* 2026-10-26 语音输入会在字之间插空格（「周一 三 五」），
原来的字符集不含空格，只能抓到第一个「一」——周几就丢了。 */
var mWeek = base.match(/(?:周|星期)\s*([一二三四五六日天0-9](?:[\s、,，和\/]*[一二三四五六日天0-9])*)/);
var mHour = base.match(/每隔?\s*(\d+|[一两二三四五六七八九十])\s*小时/);
if (mWeek) {
var ds = [];
String(mWeek[1]).split("").forEach(function (ch) {
var d = WEEK[ch];
if (d && ds.indexOf(d) < 0) ds.push(d);
});
if (ds.length) {
out.formRepeat = "weekly";
out.weekChips = weekChipsOf(ds.sort(function (a, b) { return a - b; }));
base = base.replace(mWeek[0], "");
}
} else if (mHour) {
var CN = { "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
out.formRepeat = "interval";
out.formHours = String(CN[mHour[1]] || parseInt(mHour[1], 10) || 3);
base = base.replace(mHour[0], "");
} else if (/每天|每日|天天/.test(base)) {
out.formRepeat = "daily";
base = base.replace(/每天|每日|天天/g, "");
}
out.formText = String(base).replace(/[，,、\s]+$/g, "").replace(/^[，,、\s]+/g, "").trim() || t;
return out;
},
toggleForm: function () {
var open = !this.data.showForm;
if (!open) { this.setData({ showForm: false }); return; }
var pre = this.parseToForm(this.data.input);
pre.showForm = true;
this.setData(pre);
},
onFormText: function (e) { this.setData({ formText: e.detail.value }); },
onFormRepeat: function (e) { this.setData({ formRepeat: e.currentTarget.dataset.r }); },
onWeekChip: function (e) {
var val = e.currentTarget.dataset.val;
var chips = this.data.weekChips.map(function (c) {
if (c.val === val) c.on = !c.on;
return c;
});
this.setData({ weekChips: chips });
},
onFormHours: function (e) { this.setData({ formHours: e.detail.value }); },
onFormTime: function (e) { this.setData({ formTime: e.detail.value }); },
onFormEndTime: function (e) { this.setData({ formEndTime: e.detail.value }); },
onFormDate: function (e) { this.setData({ formDate: e.detail.value }); },   /* 1.2.0：单次日期 */
onFormFrom: function (e) { this.setData({ formFrom: e.detail.value }); },
onFormTo: function (e) { this.setData({ formTo: e.detail.value }); },
onFormSave: function () {
var self = this;
var text = String(this.data.formText || "").trim();
if (!text) { wx.showToast({ title: "待办内容不能为空", icon: "none" }); return; }
var r = this.data.formRepeat;
/* 长期待办 */
if (r === "range") {
if (!this.data.formFrom) { wx.showToast({ title: "选一下开始日期", icon: "none" }); return; }
if (this.data.formTo && this.data.formTo < this.data.formFrom) {
wx.showToast({ title: "结束日期不能早于开始", icon: "none" }); return;
}
var evR = { type: "todo", text: text, raw: text, from: this.data.formFrom, to: this.data.formTo };
if (this.data.formTime) { evR.start = this.data.formTime; evR.end = this.data.formEndTime || ""; evR.due = this.data.formTime; }
Store.addEvent(evR).then(function () {
self.setData({ formText: "", showForm: false });
self.refresh();
wx.showToast({ title: CONFIG.callout + "长期待办已建立", icon: "none" });
});
return;
}
var repeat = null;
if (r === "daily") { repeat = { type: "daily" }; }
else if (r === "weekly") {
var days = this.data.weekChips.filter(function (c) { return c.on; }).map(function (c) { return c.val; });
if (!days.length) { wx.showToast({ title: "选一下周几", icon: "none" }); return; }
repeat = { type: "weekly", days: days };
}
else if (r === "interval") {
var h = parseInt(this.data.formHours, 10);
if (!h || h <= 0) { wx.showToast({ title: "小时数需大于 0", icon: "none" }); return; }
repeat = { type: "interval", hours: h };
}
var ev = { type: "todo", text: text, raw: text };
if (repeat) {
ev.repeat = repeat;
/* 1.2.0（用户 10-28）：每天/每周几也允许限定起止，选填。
*不填＝不限期限（此前只有「长期」有日期框，其他类型想限个学期都做不到） */
if (this.data.formFrom) ev.from = this.data.formFrom;
if (this.data.formTo) ev.to = this.data.formTo;
if (ev.from && ev.to && ev.to < ev.from) {
wx.showToast({ title: "结束日期不能早于开始", icon: "none" }); return;
}
if (r !== "interval" && this.data.formTime) {
ev.start = this.data.formTime; ev.end = this.data.formEndTime || ""; ev.due = this.data.formTime;
}
Store.addEvent(ev).then(function () {
self.setData({ formText: "", showForm: false });
self.refresh();
wx.showToast({ title: CONFIG.callout + "循环待办已建立（" + safe(function () { return Repeat.describe(ev); }, "") + "）", icon: "none" });
});
} else {
/* 1.2.0（用户 10-28）：单次待办落到选定的那一天，不选＝今天。
*原来是「今天 + 时刻」写死，于是所有单次都只能排在今天。 */
var fm = this.data.formDate || DUE.ymd(new Date());
var fp = String(fm).split("-");
var tp = String(this.data.formTime || "00:00").split(":");
var d = new Date(parseInt(fp[0], 10), parseInt(fp[1], 10) - 1, parseInt(fp[2], 10),
parseInt(tp[0], 10) || 0, parseInt(tp[1], 10) || 0, 0, 0);
var isToday = fm === DUE.ymd(new Date());
ev.due = (isToday ? "今天" : (parseInt(fp[1], 10) + "月" + parseInt(fp[2], 10) + "日"))
+ (this.data.formTime ? " " + this.data.formTime : "");
ev.dueTs = d.getTime();
if (this.data.formEndTime) ev.end = this.data.formEndTime;
Store.addEvent(ev).then(function () {
self.setData({ formText: "", showForm: false, formDate: "" });
self.refresh();
wx.showToast({ title: CONFIG.callout + "待办已录入", icon: "none" });
});
}
},
/* ---------- 拍课表识别：图 → 裁剪(W8-1) → 云存储 → aiParse(ocrCourse) → 回填编辑弹层 ---------- */
onScanTpl: function () {
var self = this;
/* 1.1.1-N2：原实现静默 return，用户看到的是「点了没反应」 */
if (!this.data.activeTpl) {
wx.showToast({ title: "先打开课程表模板再拍课表", icon: "none", duration: 2600 });
return;
}
if (!wx.cloud) { wx.showToast({ title: "云能力未初始化，手动加一条吧", icon: "none" }); return; }
/* 版本K：先确保隐私授权（删小程序重进后授权记录清空，不预弹窗直接 fail） */
Privacy.ensure().then(function (ok) {
if (!ok) { wx.showToast({ title: "需要先同意隐私授权才能拍课表", icon: "none", duration: 2600 }); return; }
wx.chooseMedia({
/* 1.1.1-N2b：与日程页同源，取原图——压缩会糊掉课表小字 */
count: 1, mediaType: ["image"], sourceType: ["album", "camera"], sizeType: ["original"],
success: function (res) {
var f = res.tempFiles && res.tempFiles[0];
if (!f || !f.tempFilePath) {
wx.showToast({ title: "没读到这张图，换一张或粘贴课表文字", icon: "none", duration: 3000 });
return;
}
/* W8-1：先让用户裁剪到课表区域再上传（字占比大增，识别率显著提升）；
*低版本无 editImage、或裁剪器异常 → 按原图直传；用户取消裁剪 = 放弃本次 */
function go(p) { wx.showLoading({ title: "识别中…", mask: true }); self._scanCourse(p); }
if (wx.editImage && wx.canIUse && wx.canIUse("editImage")) {
wx.editImage({
src: f.tempFilePath,
success: function (ed) { go((ed && ed.tempFilePath) || f.tempFilePath); },
fail: function (err) {
if (err && String(err.errMsg || "").indexOf("cancel") >= 0) return;
go(f.tempFilePath);
}
});
return;
}
go(f.tempFilePath);
},
/* 1.1.1-N2：补 fail——权限被拒/选图失败时旧实现完全静默 */
fail: function (err) {
var msg = String((err && err.errMsg) || "");
if (msg.indexOf("cancel") >= 0) return;
if (msg.indexOf("auth") >= 0 || msg.indexOf("deny") >= 0 || msg.indexOf("permission") >= 0) {
wx.showModal({
title: "还没有相册/相机权限",
content: "拍课表需要访问相册或相机。可以点「去设置」打开权限，或改用粘贴课表文字。",
confirmText: "去设置", cancelText: "粘贴文字",
success: function (r) {
if (r.confirm) { if (wx.openSetting) wx.openSetting({}); }
else { self.setData({ kcbPasteOpen: true }); }
}
});
return;
}
wx.showToast({ title: "没打开相册？再试一次或粘贴课表文字", icon: "none", duration: 3200 });
}
});
});
},
_scanCourse: function (filePath) {
var cloud = wx.cloud;
var stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
cloud.uploadFile({ cloudPath: "course-scan/" + stamp + ".jpg", filePath: filePath })
.then(function (up) { return cloud.getTempFileURL({ fileList: [up.fileID] }); })
.then(function (r) {
var url = r.fileList && r.fileList[0] && r.fileList[0].tempFileURL;
if (!url) throw new Error("no-url");
return cloud.callFunction({ name: "aiParse", data: { action: "ocrCourse", imageUrl: url } });
})
.then(function (resp) {
wx.hideLoading();
var r = resp && resp.result;
if (!r || !r.ok || !r.items || !r.items.length) {
/* W11c（用户确认 C）：识别失败但 AI 转录到了文字稿 → 直接贴进粘贴框让用户改后导入 */
if (r && r.transcript) {
var txt = String(r.transcript).split(/\n+/).map(function (s) {
return s.split("|").map(function (x) { return x.trim(); }).filter(function (x) { return x; }).join(" ");
}).filter(function (s) { return s; }).join("\n");
if (txt) {
this.setData({ kcbPasteOpen: true, kcbPasteText: txt });
wx.showToast({ title: "AI 读到了表格文字，已贴在下方——核对修改后点导入", icon: "none", duration: 3600 });
return;
}
}
/* 1.1.1-N2：按 reason 说清失败原因，不再一律「没认出来」 */
wx.showToast({ title: Schedule.scanFailText(r && r.reason), icon: "none", duration: 3400 });
return;
}
this._applyScanItems(r.items, r.termStart, r.termWeeks);
}.bind(this))
.catch(function () {
wx.hideLoading();
wx.showToast({ title: "识别失败？点下方「粘贴课表文字」导入", icon: "none", duration: 3200 });
});
},
/* 识别结果 → 编辑弹层条目（追加到现有列表，人工核对后统一导入）
*extra.misses：粘贴通道解析时「看得出是课但没认出来」的行数。放在这条 toast 里
*一起说——1.1.2 自检时发现原来粘贴通道自己又弹了一条，把「N 条没认出周几」
*覆盖掉了，用户只看到「已填入 2 条」，以为全都认对了。 */
_applyScanItems: function (items, termStart, termWeeks, extra) {
var self = this;
/* 兜底（2026-10-26 全量体检）：识别是异步的，结果回来时模板弹层可能已被关掉
（activeTpl=null）。此时直接读 activeTpl.items 会抛错，识别结果白跑一趟。
与 schedule._applyScan 的处理保持一致：没有弹层就不落数据。 */
if (!this.data.activeTpl) {
wx.showToast({ title: "请先打开课程表模板再识别", icon: "none", duration: 2600 });
return;
}
var tw = termWeeks || this.data.activeTpl.termWeeks || 16;
var mapped = items.map(function (it) { return self._mapScanItem(it, tw); });
/* 1.2.2：识别成功 = 用户要的就是这份课表，模板自带的占位骨架先清掉。
*只清没被用户改过的骨架（_skeleton 标记），自己加的条目一条不动。 */
var base = (this.data.activeTpl.items || []).filter(function (x) { return !x._skeleton; });
var dropSkeleton = (this.data.activeTpl.items || []).length - base.length;
var upd = { "activeTpl.items": base.concat(mapped), tplEditIdx: null };
if (termStart) upd["activeTpl.termStart"] = termStart;
if (termWeeks) {
upd["activeTpl.termWeeks"] = tw;
upd["activeTpl.startWeekOpts"] = this.buildWeekOpts(tw, "");
upd["activeTpl.endWeekOpts"] = this.buildWeekOpts(tw, "（结课）");
}
this._tplSwitchAt = 0;
this.setData(upd);
/* 1.1.1-N2c：AI 读不准「这门课在周几」，缺星期时要说清楚补哪一项，
*只说「请逐条核对」用户会以为都对 */
var lackDay = 0;
items.forEach(function (it) { if (!(it.days && it.days.length)) lackDay++; });
var missTexts = (extra && extra.missTexts) || [];
var bits = ["填入 " + mapped.length + " 条"];
if (dropSkeleton) bits.push("清掉模板占位 " + dropSkeleton + " 条");
if (lackDay) bits.push(lackDay + " 条没认出周几，点开补上");
/* 回显原文比「N 处没认出」有用得多——用户扫一眼就知道是哪一行被跳过了 */
if (missTexts.length) {
var brief = missTexts.slice(0, 2).map(function (s) { return "「" + String(s).slice(0, 12) + "」"; }).join("、");
bits.push(brief + (missTexts.length > 2 ? " 等 " + missTexts.length + " 处" : "") + "没认出，需手动加");
}
if (!lackDay && !missTexts.length) bits.push("可逐条核对");
wx.showToast({
title: bits.join("；"),
icon: "none", duration: (lackDay || missTexts.length) ? 3600 : 2400
});
},
/* 单条识别/解析结果（ocr 同构形态）→ 弹层条目（W8-2 从 _applyScanItems 拆出，粘贴通道复用） */
_mapScanItem: function (it, tw) {
var days = Array.isArray(it.days) ? it.days : [];
var item = {
text: it.text, teacher: it.teacher || "", note: it.note || "",
/* 1.1.1-N2c：星期没认出来时**不能默认成「每天」**——那会天天提醒一门其实在周二的课。
*weekly + 空 chips 在生成待办时会被过滤掉（tplItemToEvent 里 repeat=null），
*等用户补上星期再生成，宁可这条暂时不提醒，也不产生一堆错提醒 */
rule: "weekly",
hours: 2, parity: it.parity || "",
weekChips: weekChipsOf(days),
start: it.start || "08:00", end: it.end || "",
startWeek: Math.min(Math.max(it.startWeek || 1, 1), tw),
endWeek: Math.min(it.endWeek || tw, tw)
};
item.sub = tplItemSub(item, tw);
return item;
},
/* ---------- W8-2 粘贴课表文字通道：textarea → 按行解析 → 回填编辑弹层 ---------- */
onKcbPasteToggle: function () { this.setData({ kcbPasteOpen: !this.data.kcbPasteOpen }); },
onKcbPasteInput: function (e) { this.setData({ kcbPasteText: e.detail.value }); },
onKcbPasteClear: function () { this.setData({ kcbPasteText: "" }); },
/* 1.1.1-N2b（与日程页同源）：课表 App 格子选不中文字，手机自带 OCR 才是正路——
*微信长按截图「提取文字」复制后，这里一键读进来，不用手动打 */
onKcbReadClip: function () {
var self = this;
if (!wx.getClipboardData) {
wx.showToast({ title: "这个微信版本读不了剪贴板，长按输入框粘贴", icon: "none", duration: 3000 });
return;
}
wx.getClipboardData({
success: function (r) {
var t = String((r && r.data) || "").trim();
if (!t) {
wx.showToast({ title: "剪贴板是空的：先长按课表截图 →「提取文字」→ 全选复制", icon: "none", duration: 3600 });
return;
}
if (t.length > 2000) t = t.slice(0, 2000);
self.setData({ kcbPasteText: t, kcbPasteOpen: true });
wx.showToast({ title: "已读入剪贴板文字，核对后点解析", icon: "none", duration: 2600 });
},
fail: function () { wx.showToast({ title: "没读到剪贴板，长按输入框也能直接粘贴", icon: "none", duration: 3000 }); }
});
},
/* 1.1.2：把「用你自己的 AI 读图」这条路也铺到这一页。用户常常一上来就在待办页
*想把课表设成提醒，不该为了拿一段提示词先跳去课表页绕一圈。
*提示词与课表页同源（utils/schedule.js 的 AI_OCR_PROMPT），不各存一份。 */
onKcbCopyPrompt: function () {
if (!wx.setClipboardData) {
wx.showToast({ title: "这个版本复制不了，长按输入框手打也行", icon: "none", duration: 3000 });
return;
}
wx.setClipboardData({
data: Schedule.AI_OCR_PROMPT,
success: function () {
wx.showToast({ title: "提示词已复制：发给你的 AI + 课表截图，把回复整段粘回来", icon: "none", duration: 4000 });
},
fail: function () {
wx.showToast({ title: "复制失败，长按输入框手打也行", icon: "none", duration: 3000 });
}
});
},
onKcbPasteParse: function () {
/* 1.1.1-N2：原实现静默 return，用户看到的是「点了没反应」 */
if (!this.data.activeTpl) {
wx.showToast({ title: "先打开课程表模板再粘贴", icon: "none", duration: 2600 });
return;
}
var raw = String(this.data.kcbPasteText || "");
if (!raw.trim()) { wx.showToast({ title: "先粘贴课表文字，每行一条", icon: "none" }); return; }
/* 1.1.2：严格版与宽松版都跑一遍，谁认出的条目多就用谁。
*严格版（parseCourseText，走 LocalNLU）擅长「每周二 08:00到11:40 软件项目综合实训
*（1-16周 实一-C601.1）」这种教务网页格式——它能剥掉括号尾巴、把周次单独抽出来；
*宽松版（parsePastedCourse）擅长 AI 转录那种「课名 | 教室 | 老师」缺字段的行。
*两种格式都真实存在，单走哪一条都会丢掉另一条的时间。
*原来这里只走严格版，AI 取的字一行都进不来，用户还得换页面重来一遍。
*放宽是安全的：没认出来的星期留空，weekChips 空的条目不会生成提醒
*（_mapScanItem 里 rule=weekly + 空 chips → repeat=null），副标题会明写
*「未设星期（不会提醒）」，用户点开补上就行。 */
var strict = Schedule.parseCourseText(raw);
var loose = Schedule.parsePastedCourse(raw);
var res = loose.items.length > strict.items.length ? loose : strict;
/* 1.2.2 真机：竖线格式被严格版吃掉列 → 课名带残渣。选中那份脏、另一份干净时才换。 */
function pipeDirty(r) {
return ((r && r.items) || []).some(function (it) { return String(it.text || "").indexOf("|") >= 0; });
}
if (pipeDirty(res)) {
var other = res === loose ? strict : loose;
if (!pipeDirty(other) && (other.items || []).length) res = other;
}
var mapped = res.items;
if (!mapped.length) {
wx.showToast({
title: "没认出课程：一行一门课，如「高等数学 周一 08:20-09:45 教1-302」",
icon: "none", duration: 4000
});
return;
}
this._applyScanItems(mapped, null, null, { missTexts: res.misses });
this.setData({ kcbPasteOpen: false, kcbPasteText: "" });
},
/* ---------- 模板库：两级编辑（轻列表 → 单条编辑表单） ---------- */
openTpl: function (e) {
var key = e.currentTarget.dataset.key;
var tpl = this.data.templates.filter(function (t) { return t.key === key; })[0];
var self = this;
/* 学期制（学生课表）：第一周开始日 + 总周数，记忆上次设置 */
var term = Store.getSetting("term", null) || { start: "", weeks: 16 };
this.setData({
tplEditIdx: null,
activeTpl: {
key: tpl.key, name: tpl.name, icon: tpl.icon, desc: tpl.desc,
termStart: term.start || "", termWeeks: term.weeks || 16,
startWeekOpts: this.buildWeekOpts(term.weeks || 16, ""),
endWeekOpts: this.buildWeekOpts(term.weeks || 16, "（结课）"),
items: tpl.items.map(function (it) {
var r = ruleToRepeat(it.rule);
var item = {
text: it.text, teacher: it.teacher || "", note: it.note || "",
rule: r ? r.type : "none",
hours: (r && r.type === "interval") ? r.hours : 2,
parity: it.parity || "",
weekChips: weekChipsOf(r && r.type === "weekly" ? r.days : []),
start: it.start || it.time || "", end: it.end || "",
startWeek: 1, endWeek: term.weeks || 16
};
item.sub = tplItemSub(item, term.weeks || 16);
/* 1.2.2（2026-11-02 用户确认）：模板自带的是「占位骨架」（早读/第一大节…晚自习），
*粘贴或拍课表成功后要自动清掉，否则 6 条骨架 + 识别出的课一起生成待办，
*用户看到「导入完还是原来那些」。打标记而不是按名字猜：用户改过名的不会被误删。 */
item._skeleton = true;
return item;
})
}
});
},
buildWeekOpts: function (weeks, lastSuffix) {
var opts = [];
for (var i = 1; i <= weeks; i++) opts.push("第" + i + "周" + (i === weeks ? lastSuffix : ""));
return opts;
},
closeTpl: function () {
if (Date.now() - (this._tplSwitchAt || 0) < 350) return;   /* 分支切换瞬间的同一次点击穿透不处理 */
this.setData({ activeTpl: null, tplEditIdx: null });
},
/* 弹层内空 catch：必须实名才能稳定拦截冒泡（catchtap="" 空串不可靠） */
stopTplBubble: function () {},
openTplEdit: function (e) {
this._tplSwitchAt = Date.now();
this.setData({ tplEditIdx: Number(e.currentTarget.dataset.index) });
},
backTplList: function () {
if (Date.now() - (this._tplSwitchAt || 0) < 350) return;   /* 吃掉切进来那一下的穿透点击 */
this._tplSwitchAt = Date.now();
this.setData({ tplEditIdx: null });
},
/* 单点更新条目字段并重算列表副标题（编辑表单统一走 tplEditIdx；整组写回，兼容路径 setData） */
updItem: function (idx, patch) {
if (idx == null) return;
/* 弹层没打开 / 被 setData 的路径写残（只有 termWeeks 没有 items）时直接退出。
*内部方法，静默即可——入口处（onTplAdd/onTplDel/importTpl）会给用户提示。 */
if (!this.data.activeTpl || !this.data.activeTpl.items) return;
var termWeeks = (this.data.activeTpl && this.data.activeTpl.termWeeks) || 16;
var items = this.data.activeTpl.items.map(function (it, i) {
if (i !== idx) return it;
var next = Object.assign({}, it, patch);
next.sub = tplItemSub(next, termWeeks);
return next;
});
this.setData({ "activeTpl.items": items });
},
/* ---------- 学期制设置（学生课表） ---------- */
onTermStart: function (e) {
this.setData({ "activeTpl.termStart": e.detail.value });
},
onTermWeeks: function (e) {
var w = Number(e.currentTarget.dataset.w);
this.setData({
"activeTpl.termWeeks": w,
"activeTpl.startWeekOpts": this.buildWeekOpts(w, ""),
"activeTpl.endWeekOpts": this.buildWeekOpts(w, "（结课）")
});
},
onTplStartWeek: function (e) {
this.updItem(this.data.tplEditIdx, { startWeek: Number(e.detail.value) + 1 });
},
onTplEndWeek: function (e) {
this.updItem(this.data.tplEditIdx, { endWeek: Number(e.detail.value) + 1 });
},
onTplText: function (e) { this.updItem(this.data.tplEditIdx, { text: e.detail.value }); },
onTplTeacher: function (e) { this.updItem(this.data.tplEditIdx, { teacher: e.detail.value }); },
onTplNote: function (e) { this.updItem(this.data.tplEditIdx, { note: e.detail.value }); },
onTplRule: function (e) {
var r = e.currentTarget.dataset.r;
var patch = { rule: r };
if (r === "weekly") {
var chips = this.data.activeTpl.items[this.data.tplEditIdx].weekChips;
if (!chips.some(function (c) { return c.on; })) patch.weekChips = weekChipsOf([1]);   /* 切到每周几默认勾周一 */
}
this.updItem(this.data.tplEditIdx, patch);
},
onTplWeekChip: function (e) {
var val = e.currentTarget.dataset.val;
var it = this.data.activeTpl.items[this.data.tplEditIdx];
this.updItem(this.data.tplEditIdx, {
weekChips: it.weekChips.map(function (c) { if (c.val === val) c.on = !c.on; return c; })
});
},
/* 单双周："" = 每周，"odd" = 单周，"even" = 双周 */
onTplParity: function (e) {
this.updItem(this.data.tplEditIdx, { parity: e.currentTarget.dataset.p });
},
onTplHour: function (e) { this.updItem(this.data.tplEditIdx, { hours: Number(e.currentTarget.dataset.h) }); },
onTplStart: function (e) { this.updItem(this.data.tplEditIdx, { start: e.detail.value }); },
onTplEnd: function (e) { this.updItem(this.data.tplEditIdx, { end: e.detail.value }); },
onTplDel: function () {
if (!this.data.activeTpl || !this.data.activeTpl.items) { wx.showToast({ title: "先选一个模板", icon: "none" }); return; }
var idx = this.data.tplEditIdx;
var items = this.data.activeTpl.items.filter(function (_, i) { return i !== idx; });
this._tplSwitchAt = Date.now();
this.setData({ "activeTpl.items": items, tplEditIdx: null });
},
onTplAdd: function () {
/* 模板弹层没打开时 activeTpl 是 null（openTpl 才初始化）；
*本方法用的是 .termWeeks，和 openTpl 那两处守卫一样先挡一下 */
if (!this.data.activeTpl || !this.data.activeTpl.items) { wx.showToast({ title: "先选一个模板", icon: "none" }); return; }
var item = {
text: "新事项", teacher: "", note: "", rule: "daily", hours: 2, parity: "",
weekChips: weekChipsOf([]), start: "08:00", end: "",
startWeek: 1, endWeek: this.data.activeTpl.termWeeks || 16
};
item.sub = tplItemSub(item, this.data.activeTpl.termWeeks);
var items = this.data.activeTpl.items.concat([item]);
this._tplSwitchAt = Date.now();
this.setData({ "activeTpl.items": items, tplEditIdx: items.length - 1 });
},
importTpl: function () {
if (!this.data.activeTpl || !this.data.activeTpl.items) { wx.showToast({ title: "先选一个模板", icon: "none" }); return; }
var self = this;
var tplName = this.data.activeTpl.name;
var termStart = this.data.activeTpl.termStart;
var termWeeks = this.data.activeTpl.termWeeks || 16;
var events = this.data.activeTpl.items.map(function (it) {
var ev = tplItemToEvent(it, tplName);
/* 选了每周几但一个都没勾：跳过 */
if (it.rule === "weekly" && !ev.repeat) return null;
/* 学期制：设了第一周开始日的循环待办，限定在 开始周 ~ 结课周 内出现 */
if (termStart && it.rule !== "none") {
var sw = Math.max(1, Math.min(it.startWeek || 1, termWeeks));
var ew = Math.max(sw, Math.min(it.endWeek || termWeeks, termWeeks));
ev.from = dateAddDays(termStart, (sw - 1) * 7);
ev.to = dateAddDays(termStart, ew * 7 - 1);
}
return ev;
}).filter(Boolean);
if (!events.length) { wx.showToast({ title: "没有可导入的事项", icon: "none" }); return; }
/* 记住学期设置，下次打开不用重填 */
Store.setSetting("term", { start: termStart, weeks: termWeeks });
Promise.all(events.map(function (ev) { return Store.addEvent(ev); })).then(function (added) {
self.setData({ activeTpl: null, tplEditIdx: null });
self.refresh();
Gaming.addExp(CONFIG.gamification.expPerTask);
wx.showToast({ title: CONFIG.callout + "「" + tplName + "」已导入 " + added.length + " 项", icon: "none", duration: 2200 });
});
}
});

/* pages/schedule/schedule.js —— 「日程」页（日程方案第一批）
*用户定案（2026-10-14/15）：表+待办双轨 · 任务页顶部卡片入口 · 课表模式（节次 1~15 自定义，
*对齐主流课程表）+ 常规模式（时间轴）· 生成本周待办联动修行 · 晨报联动（第二批）
*第一批范围：数据层 + 课表模式周网格 + 新建/预设 + 条目/节次编辑 + 粘贴导入 + 生成本周待办。
*常规模式第一批用逐日列表呈现（数据结构已就绪），时间轴视图第二批升级。 */
var S = require("../../utils/schedule");
var Store = require("../../utils/store");
var Share = require("../../utils/share.js");
var Gaming = require("../../utils/gaming");
var CONFIG = require("../../config/config");
var Theme = require("../../utils/theme.js");
var Privacy = require("../../utils/privacy.js");   /* 版本K：拍课表前确保隐私授权 */
var ROW_H = 48;               /* 课表模式每节行高 px（W11g-R8 对齐主流课程表紧凑行距，原 56 太疏） */
var DAY_ORDER = S.DAY_ORDER;  /* W18-R 修正：删局部副本，唯一来源 utils/schedule.js（老遗留「同源只做一半」第 4 次的清账） */
function pad(n) { return n < 10 ? "0" + n : "" + n; }
function nowHHMM() { var d = new Date(); return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
/* 1.1.2：提示词搬到 utils/schedule.js（AI_OCR_PROMPT），课表页与待办页共用一份。
*这里保留 AI_PROMPT 这个名字，页面内引用不用改。 */
var AI_PROMPT = S.AI_OCR_PROMPT;
/* 确认面板的一行。面板初次渲染与每次点选后都走这里（页面里再用 _relack 补「还差什么」），
*保证按钮高亮、节次文字、缺项提示三者永远同源，不会出现「按钮亮了但还提示没点」。 */
var PICK_DAYS = ["一", "二", "三", "四", "五", "六", "日"];
function pickRow(it, idx, isCourse, slotOpts, sch) {
var bits = [];
var p = it._period;
if (p) bits.push("第" + p + (it._periodEnd && it._periodEnd !== p ? "-" + it._periodEnd : "") + "节");
if (it.start) bits.push(it.start + (it.end ? "-" + it.end : ""));
if (it.note) bits.push(it.note);
if (it.teacher) bits.push(it.teacher);
/* 1.1.2：周次必须露出来。AI 把「1-8 周」读成「1-16 周」时，旧面板完全不显示
*周次，用户发现不了——导入后那门半学期的课在后半学期多出 8 周本不该有的课。
*面板里不给改（改周次要两个 picker，一屏放不下），但至少让用户看得见，
*导入后点色块进编辑弹层就能改。 */
if (it.startWeek || it.endWeek) {
var sw = it.startWeek || 1, ew = it.endWeek || 0;
if (ew && ew !== sw) bits.push(sw + "-" + ew + "周");
else if (sw) bits.push("第" + sw + "周");
}
if (it.parity) bits.push(it.parity === "odd" ? "单周" : "双周");
/* sel 是预算好的 7 位布尔（0=周一…6=周日）——WXML 不支持 indexOf，
*直接写 days.indexOf 会编译不过，所以判断一律在 JS 里做完 */
var sel = [false, false, false, false, false, false, false];
(it.days || []).forEach(function (d) {
var di = d === 0 ? 6 : d - 1;
if (di >= 0 && di < 7) sel[di] = true;
});
var slot = isCourse ? S.slotOfItem(it, sch) : -1;
var row = {
idx: idx,
text: it.text || "",
meta: bits.join(" · "),
dayLabels: PICK_DAYS,
sel: sel,
slot: slot,
slotIdx: slot < 0 ? 0 : slot + 1,
slotLabel: slot < 0 ? "选节次" : (slotOpts[slot + 1] || "选节次"),
start: it.start || "",
end: it.end || "",
note: it.note || "",
timeLabel: it.start ? (it.start + (it.end ? "-" + it.end : "")) : "选时间",
endLabel: it.end || "选下课",
lack: ""
};
var lack = [];
if (sel.indexOf(true) < 0) lack.push("点周几");
if (isCourse && slot < 0) lack.push("选节次");
if (!isCourse && !it.start) lack.push("选时间");
row.lack = lack.join(" · ");
return row;
}
function pickMiss(rows) {
var n = 0;
(rows || []).forEach(function (r) { if (r.lack) n++; });
return n;
}
Page({
data: {
themeClass: Theme.pageClass(),
sheets: [], activeId: "", schedule: null,
mode: "course",
week: 1, weekLabel: "", dateRow: [], todayIdx: -1,
slots: [], columns: [],
freeDays: [],          /* 常规模式：逐日列表 */
presets: [], presetsView: [],
/* 弹层 */
newOpen: false, newName: "", newPreset: "course",
itemOpen: false, itemEdit: false, item: null, itemDays: [], itemSlotIdx: 0, slotOpts: [],
itemSlotStart: "", itemSlotEnd: "",
slotsOpen: false, slotsEdit: [],
termOpen: false, termWeeksOpts: [], termEndVal: "",
pasteOpen: false, pasteText: "",
/* 1.1.1-N2c：识别后「点周几」确认面板（模型分不清哪一列，交给你点） */
scanPick: null,
/* W13：常规模式班次条（shifts 预设才有），shiftFilter -1=全部 */
shiftList: [], shiftFilter: -1,
/* W14 对齐主流课程表：回今天胶囊 + ＋/⋯ 工具组 + 更多宫格 + 已加课程列表 + 点块先看详情 */
showBack: false, curWeekNow: 1,
moreOpen: false,
listOpen: false, listRows: [],
detailOpen: false, detail: null,
/* W15：同课多时间段（同名分组）+ 编辑弹层历史课程名 chips */
nameChips: [],
/* W16 对齐主流课程表：修改当前周（⋮ 菜单周数滑杆）+ 条目备注 */
curWkOpen: false, curWkVal: 1, curWkMax: 20,
/* W17 对齐主流课程表第二批：表切换 chips / 表管理 / 周末显隐 / 详情复制 / 列表色卡网格 */
showSat: true, showSun: true,
sheetChips: [],
mgmtOpen: false, mgmtRows: []
},
/* v1.0.1：分享入口——转发给朋友 + 朋友圈，path 落本页 */
onShareAppMessage: function () { return Share.message("schedule"); },
onShareTimeline: function () { return Share.timeline("schedule"); },
onLoad: function () {
/* W11g-hotfix：颜色选择数据预生成——WXML 绑定不支持数组字面量下标访问（{{[...][i]}} 编译炸整页白屏） */
/* W17c：presetsView 收敛为两张主模板卡（课表/常规）——用户确认「进页面先二选一，像小说软件选男女频」 */
this.setData({
presets: S.presets(),
paletteList: S.PALETTE.map(function (p, i) { return { i: i, bg: p.bg }; }),
presetsView: S.presets().filter(function (p) { return p.key === "course" || p.key === "worker"; })
.map(function (p) { return { key: p.key, name: p.name, desc: p.desc, mode: p.mode }; })
});
},
onShow: function () {
Theme.apply(this);
if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });   /* 自查意见 P2-1：朋友圈菜单声明与晨记页对齐 */
var sheets = S.list();
var cur = this.data.activeId;
var activeId = cur && sheets.some(function (s) { return s.id === cur; }) ? cur : (sheets[0] && sheets[0].id || "");
this.setData({ sheets: sheets.map(function (s) { return { id: s.id, name: s.name, mode: s.mode }; }) });
if (activeId) this.selectSheet(activeId);
else this.setData({ schedule: null, mode: "course", columns: [], freeDays: [], slots: [] });
},
/* ---------- 表选择与周次 ---------- */
selectSheet: function (id) {
var sch = S.get(id);
if (!sch) return;
/* W17：周末显隐（课表级外观，老表缺字段默认全显示） */
this.setData({ activeId: id, schedule: sch, mode: sch.mode || "course", shiftList: (sch.shifts || []), shiftFilter: -1,
showSat: sch.showSat !== false, showSun: sch.showSun !== false });
var cw = S.currentWeek(sch.termStart, sch.termWeeks);
this.setData({ week: cw });
this.renderGrid();
},
/* W17：表切换 chips（主流课程表 ⋮ 菜单内嵌色卡切换同款）——点击即切，菜单不关体验更顺 */
pickSheet: function (e) {
var id = e.currentTarget.dataset.id;
this.selectSheet(id);
this.setData({ moreOpen: false, mgmtOpen: false });
},
/* W12：free 时间轴点空白格加事项（行索引 → 整点起止时间） */
addAtFree: function (e) {
var sch = this.data.schedule;
if (!sch || (sch.mode || "course") === "course") return;
var day = Number(e.currentTarget.dataset.day);
var ri = Number(e.currentTarget.dataset.slot);
if (isNaN(day) || isNaN(ri)) return;
var startH = 7 + ri;
var p2 = function (n) { return n < 10 ? "0" + n : "" + n; };
this.openItem({
id: "it_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
text: "", days: [day],       start: p2(startH) + ":00", end: p2(Math.min(startH + 1, 23)) + ":00",
parity: "", startWeek: this.data.week, endWeek: sch.termWeeks || 0,
place: "", teacher: "", note: "", shift: -1,
color: (sch.items || []).length % S.PALETTE.length
}, true);
},
/* W13：班次条切换（free 模式） */
onShiftFilter: function (e) {
var i = Number(e.currentTarget.dataset.i);
if (i !== this.data.shiftFilter) { this.setData({ shiftFilter: i }); this.renderGrid(); }
},
/* W14：回到今天（主流课程表标志交互）——浏览别周时一键回当前周 */
backToday: function () {
if (this.data.week === this.data.curWeekNow) return;
this.setData({ week: this.data.curWeekNow });
this.renderGrid();
},
prevWeek: function () {
if (this.data.week <= 1) return;
this.setData({ week: this.data.week - 1 });
this.renderGrid();
},
nextWeek: function () {
var max = this.data.schedule && this.data.schedule.termWeeks ? this.data.schedule.termWeeks : 52;
if (this.data.week >= max) return;
this.setData({ week: this.data.week + 1 });
this.renderGrid();
},
/* W11g-R8：点周次文本直接选周（主流课程表式，免连点箭头） */
onPickWeek: function (e) {
var w = Number(e.detail.value) + 1;
if (w !== this.data.week) { this.setData({ week: w }); this.renderGrid(); }
},
/* W11g-R8：点空白格在该节快速加课（主流课程表核心交互），预填星期与节次 */
addAt: function (e) {
var sch = this.data.schedule;
if (!sch || (sch.mode || "course") !== "course") return;
var day = Number(e.currentTarget.dataset.day);
var slot = Number(e.currentTarget.dataset.slot);
if (isNaN(day) || isNaN(slot)) return;
this.openItem({
id: "it_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
text: "", days: [day], slot: slot, span: 1,
parity: "", startWeek: this.data.week, endWeek: sch.termWeeks || 0,
place: "", teacher: "", note: "",
color: (sch.items || []).length % S.PALETTE.length
}, true);
},
/* ---------- 渲染 ---------- */
renderGrid: function () {
var sch = this.data.schedule;
if (!sch) return;
var week = this.data.week;
var dates = S.weekDates(sch.termStart, week);
var tStr = S.today();
/* W17：周末显隐——可见列 = DAY_ORDER 去掉被隐藏的周六/周日，todayCol 按可见序重算 */
var vOrder = DAY_ORDER.filter(function (d) {
if (d === 6 && sch.showSat === false) return false;
if (d === 0 && sch.showSun === false) return false;
return true;
});
var todayCol = -1;
for (var i = 0; i < vOrder.length; i++) if (dates[DAY_ORDER.indexOf(vOrder[i])] === tStr) todayCol = i;
var curSlot = todayCol >= 0 ? S.currentSlot(sch, nowHHMM()) : -1;
/* W14：回今天胶囊显隐——浏览周 ≠ 实际当前周时出现 */
var curWk = S.currentWeek(sch.termStart, sch.termWeeks);
var pal = S.PALETTE;
var self = this;
var weekLabel = sch.termStart
? "第 " + week + " 周"
: (this.data.mode === "course" ? "第 " + week + " 周" : "本周");
var weekSub = dates[0].slice(5).replace("-", "/") + " - " + dates[6].slice(5).replace("-", "/");
if (this.data.mode === "course") {
/* W11g-R9：左列起止两行时间（主流课程表式），色块文字加 @ 地点 */
var slots = (sch.slots || []).map(function (sl, i) {
return { no: String(i + 1), name: sl.name || "第" + (i + 1) + "节", time: sl.start || "", timeEnd: sl.end || "", cur: i === curSlot && todayCol >= 0 };
});
var columns = [];
for (var d = 0; d < vOrder.length; d++) {
var dIdx = DAY_ORDER.indexOf(vOrder[d]);
var dayIdx = vOrder[d];
/* W11g-R9：includeOff 附带非本周课，淡化显示（主流课程表「[非本周]」语义） */
var blocks = S.expandDay(sch, week, dayIdx, true).map(function (w) {
var it = w.item;
var slot = it.slot || 0, span = Math.max(1, it.span || 1);
var p = pal[(it.color || 0) % pal.length];
var onNow = !w.onWeek ? false : (d === todayCol && curSlot >= 0 && slot <= curSlot && curSlot < slot + span);
return {
id: it.id, text: it.text,
sub: [it.place ? "@" + it.place : "", it.teacher].filter(Boolean).join(" "),
top: slot * ROW_H + 2, height: span * ROW_H - 4,
bg: p.bg, tx: p.tx, now: onNow, off: !w.onWeek,
parity: it.parity === "odd" ? "单" : it.parity === "even" ? "双" : ""
};
});
columns.push({
dayIdx: dayIdx,
ch: S.DAY_CH[dayIdx],
date: dates[dIdx].slice(5).replace("-", "/"),
isToday: d === todayCol,
blocks: blocks
});
}
var wkMax = sch.termWeeks || 52;
var weekOpts = [];
for (var wi = 1; wi <= wkMax; wi++) weekOpts.push("第 " + wi + " 周");
var nowD = new Date();
this.setData({
columns: columns, slots: slots, freeDays: [],
weekLabel: weekLabel, weekSub: weekSub,
rowH: ROW_H,
gridH: Math.max(1, slots.length) * ROW_H,
todayIdx: todayCol,
weekOpts: weekOpts,
monthText: Number(dates[0].slice(5, 7)) + "月",
todayBig: nowD.getFullYear() + "/" + pad(nowD.getMonth() + 1) + "/" + pad(nowD.getDate()),
todayCh: S.DAY_CH[nowD.getDay()],
showBack: week !== curWk, curWeekNow: curWk
});
} else {
/* W12：常规模式升级为时间轴周网格（列=星期、行=小时轴，块高度=时长）；
*W13：按班次条筛选（shiftFilter -1=全部） */
var axis = S.freeTimeAxis(sch, week, dates, pal, this.data.shiftFilter);
var axCols = [];
for (var fd = 0; fd < vOrder.length; fd++) {
var fdx = DAY_ORDER.indexOf(vOrder[fd]);
var dayIdx2 = axis.byDay[fdx].dayIdx;
var blocks2 = axis.byDay[fdx].blocks.map(function (b) {
var laneN = axis.byDay[fdx].laneCount;   /* W18-R 修正 W17-D2：laneCount 必须取同一列（fd 是可见序，fdx 才是 byDay 原始索引），错取会把周日课块挤成半宽 */
return {
id: b.id, text: b.text, sub: b.sub,
top: b.top, height: b.height,
bg: b.bg, tx: b.tx, off: !b.onWeek,
left: laneN > 1 ? (b._left ? "1rpx" : "50%") : "2rpx",
right: laneN > 1 ? (b._left ? "50%" : "1rpx") : "2rpx"
};
});
axCols.push({
dayIdx: dayIdx2,
ch: S.DAY_CH[dayIdx2],
date: dates[fdx].slice(5).replace("-", "/"),
isToday: fd === todayCol,
blocks: blocks2
});
}
/* 当前时间红线（今天列） */
var nowMin2 = (function () { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); })();
var axis0 = axis.axisStart * 60;
var nowTop = (nowMin2 >= axis0 && nowMin2 <= axis.axisStart * 60 + axis.gridH / axis.rowH * 60)
? (nowMin2 - axis0) / 60 * axis.rowH : -1;
var fw = [];
for (var fi = 1; fi <= 52; fi++) fw.push("第 " + fi + " 周");
this.setData({
axCols: axCols, axRows: axis.rows, axRowH: axis.rowH, axGridH: axis.gridH,
axNowTop: nowTop, todayIdx: todayCol,
columns: [], slots: [], freeDays: [],
weekLabel: weekLabel, weekSub: weekSub,
weekOpts: fw, monthText: Number(dates[0].slice(5, 7)) + "月",
showBack: week !== curWk, curWeekNow: curWk
});
}
},
/* ---------- 新建（预设 → 起始样式） ---------- */
openNew: function () {
this.setData({
newOpen: true, newName: "", newPreset: "course",
presetsView: this.data.presetsView
});
},
/* 常规模式下的「新建课表」：直接进建表弹层（默认就选中课程表预设），
*并说清「建好后 ⋯ 里才会出现拍课表」——不然用户建完还是一头雾水 */
openNewCourse: function () {
this.openNew();
wx.showToast({ title: "点「课程表」预设即可创建，建好后 ⋯ 里就有拍课表", icon: "none", duration: 3000 });
},
/* W11g-hotfix（用户「预设选不了/空架子」反馈）：点预设卡直接创建（名称用输入框里
*的自定义名，没填就用预设名），不再两步「高亮→再点创建」；course 预设已预填骨架条目 */
pickPreset: function (e) {
var key = e.currentTarget.dataset.key;
var preset = this.data.presets.filter(function (p) { return p.key === key; })[0];
if (!preset) return;
this.setData({ newPreset: key, newName: (this.data.newName || "").trim() || preset.name });
this.confirmNew();
},
onNewName: function (e) { this.setData({ newName: e.detail.value }); },
confirmNew: function () {
var self = this;
var preset = this.data.presets.filter(function (p) { return p.key === self.data.newPreset; })[0];
if (!preset) { wx.showToast({ title: "选一个起始样式", icon: "none" }); return; }
var name = (this.data.newName || "").trim() || preset.name;
var sch = S.fromPreset(preset, name);
S.save(sch).then(function (saved) {
self.setData({ newOpen: false });
self.setData({ sheets: S.list().map(function (s) { return { id: s.id, name: s.name, mode: s.mode }; }) });
self.selectSheet(saved.id);
wx.showToast({ title: "日程已创建", icon: "success" });
}).catch(function (err) {
wx.showToast({ title: (err && err.message) || "创建失败", icon: "none" });
});
},
closeNew: function () { this.setData({ newOpen: false }); },
/* ---------- 条目：详情/编辑/删除/新增 ---------- */
/* W14 对齐主流课程表：点色块先看详情卡（两段式：详情 → 编辑），不再直蹦编辑表单 */
tapBlock: function (e) {
var id = e.currentTarget.dataset.id;
var it = (((this.data.schedule || {}).items) || []).filter(function (x) { return x.id === id; })[0];
if (it) this.showDetail(it);
},
tapFreeItem: function (e) {
var id = e.currentTarget.dataset.id;
var it = (((this.data.schedule || {}).items) || []).filter(function (x) { return x.id === id; })[0];
if (it) this.showDetail(it);
},
/* W14：条目时间摘要（列表行与详情卡共用）。days 0=周日，按周一→周日排序展示 */
_itemSum: function (it, sch) {
var days = (it.days || []).slice().sort(function (a, b) { return ((a + 6) % 7) - ((b + 6) % 7); });
var dch = days.map(function (d) { return "周" + S.DAY_CH[d]; }).join("·");
if ((sch.mode || "course") === "course") {
var slot = it.slot || 0, span = Math.max(1, it.span || 1);
var sl = (sch.slots || [])[slot] || {};
var seg = span > 1 ? "第" + (slot + 1) + "-" + (slot + span) + "节" : "第" + (slot + 1) + "节";
/* 1.1.2（用户 10-28）：「时间不对，而且无法修改」。
*原来这里只显示节次表的时间，导入时原表写的 08:20-11:30 明明存进条目了却看不见，
*用户只看到默认作息的 08:10。条目自己带时间就以条目为准。 */
var st = it.start || sl.start || "";
var en = it.end || (it.start ? "" : sl.end) || "";
return dch + " " + seg + (st ? " " + st + (en ? "-" + en : "") : "");
}
return dch + " " + (it.start || "") + (it.end ? "-" + it.end : "");
},
showDetail: function (it) {
var sch = this.data.schedule;
if (!sch || !it) return;
var self = this;
var p = S.PALETTE[(it.color || 0) % S.PALETTE.length];
var tw = sch.termWeeks || 0, sw = it.startWeek || 1, ew = it.endWeek || tw || 0;
var rows = [{ k: "时间", v: this._itemSum(it, sch) }];
rows.push({ k: "周次", v: tw ? "第 " + sw + " - " + ew + " 周" : "不限" });
rows.push({ k: "单双周", v: it.parity === "odd" ? "单周" : it.parity === "even" ? "双周" : "每周" });
if (it.place) rows.push({ k: "地点", v: it.place });
if (it.teacher) rows.push({ k: "老师", v: it.teacher });
if ((sch.mode || "course") !== "course" && (sch.shifts || []).length) {
rows.push({ k: "班次", v: it.shift == null || it.shift < 0 ? "不限" : (sch.shifts[it.shift] || "不限") });
}
if (it.note) rows.push({ k: "备注", v: it.note });   /* W16：备注展示 */
/* W15：同课多时间段——同名条目互为「时间段」，详情卡列出其他段可点切换 */
var t = (it.text || "").trim();
var segs = (sch.items || []).filter(function (x) { return (x.text || "").trim() === t && x.id !== it.id; })
.map(function (x) { return { id: x.id, sum: self._itemSum(x, sch) }; });
this.setData({ detailOpen: true, detail: { id: it.id, text: it.text, bg: p.bg, tx: p.tx, rows: rows, segments: segs } });
},
/* W15：详情卡内切换同课其他时间段 */
switchSeg: function (e) {
var id = e.currentTarget.dataset.id;
var it = (((this.data.schedule || {}).items) || []).filter(function (x) { return x.id === id; })[0];
if (it) this.showDetail(it);
},
closeDetail: function () { this.setData({ detailOpen: false }); },
detailEdit: function () {
var id = this.data.detail && this.data.detail.id;
var it = (((this.data.schedule || {}).items) || []).filter(function (x) { return x.id === id; })[0];
if (!it) return;
this.setData({ detailOpen: false });
this.openItem(it, false);
},
/* W17：复制本时间段（主流课程表详情卡「复制」同款）——预填同内容进编辑，改天/节次即成新段 */
detailCopy: function () {
var id = this.data.detail && this.data.detail.id;
var it = (((this.data.schedule || {}).items) || []).filter(function (x) { return x.id === id; })[0];
if (!it) return;
var cp = JSON.parse(JSON.stringify(it));
cp.id = "it_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
this.setData({ detailOpen: false });
this.openItem(cp, true);
},
detailDel: function () {
var self = this;
var id = this.data.detail && this.data.detail.id;
var sch = this.data.schedule;
if (!sch || !id) return;
var t = this.data.detail ? (this.data.detail.text || "").trim() : "";
var sameName = (sch.items || []).filter(function (x) { return (x.text || "").trim() === t; }).length;
sch.items = (sch.items || []).filter(function (x) { return x.id !== id; });
S.save(sch).then(function (saved) {
self.setData({ detailOpen: false, schedule: saved });
self.renderGrid();
/* W15：同名还有别的段 → 明确提示只删了这一段 */
if (sameName > 1) wx.showToast({ title: "已删该时间段（同课其他段保留）", icon: "none", duration: 2200 });
});
},
/* ---------- W14 更多宫格菜单（主流课程表 ⋮ 同款：工具收拢，页面清爽） ---------- */
openMore: function () {
/* W17：菜单内嵌表切换 chips（主流课程表色卡切换同款） */
var self = this;
var chips = this.data.sheets.map(function (s) { return { id: s.id, name: s.name, mode: s.mode, on: s.id === self.data.activeId }; });
this.setData({ moreOpen: true, sheetChips: chips });
},
closeMore: function () { this.setData({ moreOpen: false }); },
onMoreAct: function (e) {
var act = e.currentTarget.dataset.act;
this.setData({ moreOpen: false });
if (act === "slots") this.openSlots();
else if (act === "list") this.openList();
else if (act === "scan") this.onScanCourse();
else if (act === "paste") this.openPaste();
else     if (act === "term") this.openTerm();
else if (act === "curwk") this.openCurWeek();
else if (act === "gentodo") this._askGenTodos();
else if (act === "manage") this.openMgmt();
else if (act === "diag") this.checkCloud();
/* 常规模式的表里没有「拍课表」，想导课表的人会在这里卡住（用户 10-28 实况）。
*直接开建表弹层、预选课程表预设，少走「表管理 → 新建 → 选预设」三步。 */
else if (act === "newcourse") this.openNewCourse();
else if (act === "del") this.delSheet();
},
/* ---------- W17 周末列显隐（主流课程表「显示周六/周日」外观开关，课表级） ---------- */
toggleSat: function () { this._toggleWeekend("showSat", "周六"); },
toggleSun: function () { this._toggleWeekend("showSun", "周日"); },
_toggleWeekend: function (key, label) {
var self = this;
var sch = this.data.schedule;
if (!sch) return;
sch[key] = sch[key] === false;   /* 缺字段视为 true，翻转语义一致 */
S.save(sch).then(function (saved) {
var upd = { schedule: saved };
upd[key] = saved[key] !== false;
self.setData(upd);
self.renderGrid();
wx.showToast({ title: (saved[key] === false ? "已隐藏" : "已显示") + label, icon: "none", duration: 1500 });
});
},
/* ---------- W17 表管理（主流课程表「管理」页弹层化：改名/删除/新建） ---------- */
_refreshSheets: function () {
return S.list().map(function (s) { return { id: s.id, name: s.name, mode: s.mode }; });
},
openMgmt: function () {
var pal = S.PALETTE;
var rows = this.data.sheets.map(function (s, i) {
return { id: s.id, name: s.name, mode: s.mode, bg: pal[i % pal.length].bg };
});
this.setData({ mgmtOpen: true, mgmtRows: rows });
},
closeMgmt: function () { this.setData({ mgmtOpen: false }); },
mgmtRename: function (e) {
var self = this;
var id = e.currentTarget.dataset.id;
var sch = S.get(id);
if (!sch) return;
/* wx.showModal editable 需基础库 ≥2.17.1（以官方文档核实）；低版本退化为不可编辑提示 */
wx.showModal({
title: "修改表名",
editable: true,
placeholderText: sch.name,
content: sch.name,
success: function (r) {
if (!r.confirm) return;
var nv = String(r.content || "").trim();
if (!nv || nv === sch.name) return;
sch.name = nv;
S.save(sch).then(function () {
self.setData({ sheets: self._refreshSheets() });
if (id === self.data.activeId) self.setData({ schedule: sch });
self.openMgmt();
wx.showToast({ title: "已改名", icon: "none" });
});
}
});
},
mgmtDel: function (e) {
var self = this;
var id = e.currentTarget.dataset.id;
var row = this.data.mgmtRows.filter(function (m) { return m.id === id; })[0];
if (!row) return;
wx.showModal({
title: "删除日程",
content: "「" + row.name + "」整张表删除，已生成的待办不受影响。确定？",
confirmText: "删除",
confirmColor: "#E2604C",
success: function (r) {
if (!r.confirm) return;
S.remove(id).then(function () {
var rest = self._refreshSheets();
self.setData({ sheets: rest });
if (id === self.data.activeId) {
if (rest.length) self.selectSheet(rest[0].id);
else self.setData({ schedule: null, activeId: "", columns: [], freeDays: [], slots: [] });
}
self.openMgmt();
wx.showToast({ title: "已删除", icon: "none" });
});
}
});
},
mgmtAdd: function () {
this.setData({ mgmtOpen: false, moreOpen: false });
this.openNew();
},
/* ---------- W16 修改当前周（主流课程表 ⋮ 菜单「周数滑杆 + 修改当前周」同款） ----------
*语义：用户口述「这周其实是第 N 周」→ 反推 termStart = 本周一 - (N-1) 周。
*好处：不动条目周次范围、不用手算开学日期，周历/单双周/周次筛选全部自动对齐。 */
openCurWeek: function () {
var sch = this.data.schedule;
if (!sch) return;
var max = sch.termWeeks || 52;
this.setData({
curWkOpen: true,
termWkVal: sch.termWeeks || 20,
curWkMax: max,
curWkVal: Math.min(Math.max(1, S.currentWeek(sch.termStart, sch.termWeeks)), max)
});
},
onCurWkSlide: function (e) { this.setData({ curWkVal: Number(e.detail.value) }); },
onTermWkSlide: function (e) {
/* W19-R5-c：学期总周数编辑（第1周至N周的「截止」从此可调） */
var self = this;
var n = Number(e.detail.value);
var sch = this.data.schedule;
if (!sch || !(n >= 1)) return;
sch.termWeeks = n;
S.save(sch).then(function (saved) {
self.setData({ termWkVal: n, schedule: saved, curWkMax: Math.max(self.data.curWkVal, n) });
});
},
confirmCurWeek: function () {
var self = this;
var sch = this.data.schedule;
var n = this.data.curWkVal;
if (!sch || !(n >= 1)) return;
var base = S.mondayOf(S.today());                       /* 本周一 YYYY-MM-DD */
var d = new Date(base.replace(/-/g, "/"));              /* iOS 安全解析 */
d.setDate(d.getDate() - (n - 1) * 7);
sch.termStart = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
S.save(sch).then(function (saved) {
self.setData({ curWkOpen: false, schedule: saved, week: n });
self.renderGrid();
wx.showToast({ title: "已按第 " + n + " 周对齐日历", icon: "none", duration: 2000 });
/* 导入后第一次定学期：定完再问要不要生成上课提醒（两个弹窗不叠） */
if (self._pendingGenTodos) {
self._pendingGenTodos = false;
setTimeout(function () { self._askGenTodos(); }, 600);
}
});
},
closeCurWeek: function () {
this.setData({ curWkOpen: false });
/* 用户不想现在设学期：待办那一步照样问，别把它一起吞掉 */
if (this._pendingGenTodos) {
var self = this;
this._pendingGenTodos = false;
setTimeout(function () { self._askGenTodos(); }, 400);
}
},
/* ---------- W14/W15 已加课程列表：按课分组（同名条目=一门课的多个时间段） ---------- */
openList: function () {
var self = this;
var sch = this.data.schedule;
if (!sch) return;
var pal = S.PALETTE;
var groups = {}, order = [];
(sch.items || []).forEach(function (it) {
var t = (it.text || "").trim() || "（未命名）";
if (!groups[t]) { groups[t] = { name: t, count: 0, sums: [], firstId: it.id, firstColor: it.color || 0, bg: pal[(it.color || 0) % pal.length].bg }; order.push(t); }
var g = groups[t];
g.count++;
if (g.sums.length < 3) g.sums.push(self._itemSum(it, sch));
});
var rows = order.map(function (t) {
var g = groups[t];
/* W17b：色卡文字用条目字色（调色板已转淡彩+深字，白字在淡底看不清） */
return { id: g.firstId, text: g.name, bg: g.bg, tx: pal[(g.firstColor || 0) % pal.length].tx, count: g.count,
sum: g.sums.join(" · ") + (g.count > 3 ? " 等 " + g.count + " 段" : "") };
});
this.setData({ listOpen: true, listRows: rows });
},
closeList: function () { this.setData({ listOpen: false }); },
/* W15：点课程行 → 详情卡（卡内可切段/编辑/删段），不再直蹦编辑表单 */
listTap: function (e) {
var id = e.currentTarget.dataset.id;
var it = (((this.data.schedule || {}).items) || []).filter(function (x) { return x.id === id; })[0];
if (!it) return;
this.setData({ listOpen: false });
this.showDetail(it);
},
/* W17：清空全部条目（主流课程表课程管理「清空」同款，带确认） */
clearList: function () {
var self = this;
var sch = this.data.schedule;
if (!sch || !(sch.items || []).length) return;
wx.showModal({
title: "清空" + ((sch.mode || "course") === "course" ? "课程" : "事项"),
content: "把「" + sch.name + "」里的全部条目清空，确定？",
confirmText: "清空",
confirmColor: "#E2604C",
success: function (r) {
if (!r.confirm) return;
sch.items = [];
S.save(sch).then(function (saved) {
self.setData({ schedule: saved });
self.renderGrid();
self.openList();
wx.showToast({ title: "已清空", icon: "none" });
});
}
});
},
addItem: function () {
var sch = this.data.schedule;
if (!sch) return;
var it = {
id: "it_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
text: "", days: [1], parity: "", startWeek: 1,
endWeek: sch.termWeeks || 0, place: "", teacher: "", note: "",
color: (sch.items || []).length % S.PALETTE.length
};
if (this.data.mode === "course") { it.slot = 0; it.span = 1; }
else { it.start = "09:00"; it.end = "10:00"; it.shift = -1; }
this.openItem(it, true);
},
openItem: function (it, isEdit) {
var sch = this.data.schedule;
if (!sch) return;   /* 空态：onShow 显式把 schedule 置 null，此时别让按钮把 null 当对象用 */
var days = [0, 1, 2, 3, 4, 5, 6].map(function (d) {
return { val: d, ch: S.DAY_CH[d], on: (it.days || []).indexOf(d) >= 0 };
});
var slotOpts = (sch.slots || []).map(function (sl, i) { return sl.name || "第" + (i + 1) + "节"; });
var tw = sch.termWeeks || 0;
var weekOpts = [];
for (var i = 1; i <= (tw || 25); i++) weekOpts.push("第" + i + "周" + (tw && i === tw ? "（结课）" : ""));
var itemCopy = JSON.parse(JSON.stringify(it));
/* W13：班次归一化——未标过班次的老条目按「不限」处理 */
if (itemCopy.shift == null) itemCopy.shift = -1;
/* W18-R 修正 W17-D1：快照侧 days 归一化升序——closeItem 的比对基准必须与本侧同源，
*否则 days 非升序的条目（老数据/导入件）零改动也会误弹「离开/留下」 */
itemCopy.days = (itemCopy.days || []).slice().sort(function (a, b) { return a - b; });
/* W15：历史课程名 chips（主流课程表添加页同款）——一键填入并沿用该课配色 */
var seen = {}, nameChips = [];
(sch.items || []).forEach(function (x) {
var t = (x.text || "").trim();
if (t && !seen[t] && t !== (it.text || "").trim()) { seen[t] = true; nameChips.push(t); }
});
this.setData({
itemOpen: true, itemEdit: isEdit,
item: itemCopy,
itemDays: days, slotOpts: slotOpts,
itemSlotIdx: it.slot || 0,
/* 1.1.2（用户 10-28）：「时间不对，而且无法修改」——课程模式下编辑弹层
*原来只有「节次」下拉，时间只能去「节次设置」整体改，单门课改不了。
*这里给出这门课自己的起止时间：没填过就显示它所在节次的时间当占位。 */
itemSlotStart: ((sch.slots || [])[it.slot || 0] || {}).start || "",
itemSlotEnd: ((sch.slots || [])[it.slot || 0] || {}).end || "",
/* W18-R 修正老遗留「weekOpts 双源」：编辑弹层改用独立 itemWeekOpts
*（不再覆写顶部周条 picker 的 weekOpts，消除文案突变与 value 越界） */
itemWeekOpts: weekOpts,
itemStartWeekIdx: (it.startWeek || 1) - 1,
itemEndWeekIdx: Math.max(0, (it.endWeek || tw || 25) - 1),
/* F-9（版本F 2026-10-31）：编辑弹层补「跨几节」——导入的连堂课跨节数错了
*只能靠改时间间接改，时间又常对不上节次（applyItemTime 不动），改了等于没改。
*跨度上限 = 总节数 - 起始节。 */
itemSpanOpts: (function () {
var n = Math.max(1, ((sch.slots || []).length || 1) - (it.slot || 0)), a = [];
for (var x = 1; x <= n; x++) a.push("跨 " + x + " 节");
return a;
})(),
itemSpanIdx: Math.max(0, Math.min((it.span || 1) - 1, Math.max(1, ((sch.slots || []).length || 1) - (it.slot || 0)) - 1)),
nameChips: nameChips.slice(0, 8)
});
this._spanTouched = false;
/* W17：离开保护基线——关闭时与该快照比对，有改动才弹「离开/留下」 */
this._itemOrigin = JSON.stringify(itemCopy);
},
/* W15：点历史课程名 → 填名称并沿用该课配色/老师/地点（同课多段保持一致） */
onNameChip: function (e) {
var t = e.currentTarget.dataset.t;
var sch = this.data.schedule;
if (!sch) return;
var src = (sch.items || []).filter(function (x) { return (x.text || "").trim() === t; })[0];
if (!t) return;
var upd = { "item.text": t };
if (src && src.color != null) upd["item.color"] = src.color;
if (src && src.teacher && !this.data.item.teacher) upd["item.teacher"] = src.teacher;
if (src && src.place && !this.data.item.place) upd["item.place"] = src.place;
this.setData(upd);
},
onItemText: function (e) { this.setData({ "item.text": e.detail.value }); },
onItemPlace: function (e) { this.setData({ "item.place": e.detail.value }); },
onItemTeacher: function (e) { this.setData({ "item.teacher": e.detail.value }); },
/* W16：条目备注（主流课程表添加页「备注」字段，数据模型 note 早已预留） */
onItemNote: function (e) { this.setData({ "item.note": e.detail.value }); },
toggleDay: function (e) {
var val = Number(e.currentTarget.dataset.val);
var days = this.data.itemDays.map(function (c) { if (c.val === val) c.on = !c.on; return c; });
this.setData({ itemDays: days });
},
onItemSlot: function (e) {
var idx = Number(e.detail.value);
var sch = this.data.schedule || {};
var slots = sch.slots || [];
var upd = { itemSlotIdx: idx, "item.slot": idx };
/* 1.1.2：课程模式选了新节次，要把这门课的时间一起换成新节次的时间。
*不换的话，保存时 applyItemTime 会拿「条目里存的旧时间」把节次再拽回去，
*用户点半天节次没反应。跨度沿用条目原来的段数。 */
if ((sch.mode || "course") === "course") {
var span = Math.max(1, this.data.item && this.data.item.span || 1);
var sl = slots[idx] || {};
var last = slots[Math.min(idx + span - 1, slots.length - 1)] || sl;
upd.itemSlotStart = sl.start || "";
upd.itemSlotEnd = last.end || sl.end || "";
upd["item.start"] = sl.start || "";
upd["item.end"] = last.end || sl.end || "";
/* F-9（版本F）：起始节变了，跨度上限（总节数 - 起始节）跟着变，选idx防越界 */
var n = Math.max(1, slots.length - idx), sopts = [];
for (var x = 1; x <= n; x++) sopts.push("跨 " + x + " 节");
upd.itemSpanOpts = sopts;
upd.itemSpanIdx = Math.min(Math.max(0, (this.data.itemSpanIdx || 0)), n - 1);
upd["item.span"] = upd.itemSpanIdx + 1;
}
this.setData(upd);
},
onItemStart: function (e) { this.setData({ "item.start": e.detail.value }); },
onItemEnd: function (e) { this.setData({ "item.end": e.detail.value }); },
/* F-9（版本F）：「跨几节」picker——用户明确改跨度时以跨度为准（_saveItem 里 end 对齐到末节） */
onItemSpan: function (e) {
var idx = Number(e.detail.value) || 0;
this._spanTouched = true;
var upd = { itemSpanIdx: idx, "item.span": idx + 1 };
/* F-9 真机复测（2026-10-31 用户「修了一半」）：选完跨度，弹层里显示的起止时间
*要**立刻**对齐到末节下课时间——原来要到点保存才对齐，弹层里毫无变化，
*用户体感就是「选了 3 节时间不自动更新」。口径与 _saveItem 的跨度分支一致：
*start 对齐起始节上课时间、end 对齐末节下课时间。 */
var sch = this.data.schedule || {};
if ((sch.mode || "course") === "course") {
var slots = sch.slots || [];
var slotIdx = this.data.itemSlotIdx || 0;
var sl0 = slots[slotIdx] || {};
var slN = slots[Math.min(slotIdx + idx, slots.length - 1)] || sl0;
if (sl0.start) { upd.itemSlotStart = sl0.start; upd["item.start"] = sl0.start; }
if (slN.end) { upd.itemSlotEnd = slN.end; upd["item.end"] = slN.end; }
}
this.setData(upd);
},
onItemParity: function (e) { this.setData({ "item.parity": e.currentTarget.dataset.p }); },
/* W13：班次（常规模式，shifts 非空才出现） */
onItemShift: function (e) { this.setData({ "item.shift": Number(e.currentTarget.dataset.s) }); },
onItemStartWeek: function (e) {
var idx = Number(e.detail.value);
this.setData({ itemStartWeekIdx: idx, "item.startWeek": idx + 1 });
},
onItemEndWeek: function (e) {
var idx = Number(e.detail.value);
this.setData({ itemEndWeekIdx: idx, "item.endWeek": idx + 1 });
},
pickColor: function (e) { this.setData({ "item.color": Number(e.currentTarget.dataset.i) }); },
saveItem: function () { this._saveItem(false); },
/* W15：保存并再添一段——同课多时间段（主流课程表「添加更多时间段」同款交互） */
saveItemNext: function () { this._saveItem(true); },
_saveItem: function (next) {
var self = this;
var it = this.data.item;
if (!it || !(it.text || "").trim()) { wx.showToast({ title: "填一下名称", icon: "none" }); return; }
it.text = it.text.trim();
it.days = this.data.itemDays.filter(function (c) { return c.on; }).map(function (c) { return c.val; });
if (!it.days.length) { wx.showToast({ title: "勾一下周几", icon: "none" }); return; }
var sch = this.data.schedule;
/* 1.1.2：课程模式改了起止时间 → 节次和跨度按时间重算。
*时间是这个条目的事实，节次只是它在网格里占哪几行。
*如果填的时间落在两节之间（比如 08:00 早于第一节课），applyItemTime 不动它，
*保留用户填的原值，网格仍按原节次显示——总比悄悄挪到别处好。 */
var movedNote = "";
/* F-9（版本F）：用户明确改了「跨几节」→ 以跨度为准，end 对齐到末节节次时间；
*没动跨度才走原来的「时间才是事实」重算（改了时间自动重算节次与跨度） */
if ((sch.mode || "course") === "course" && this._spanTouched) {
this._spanTouched = false;
var span = Math.max(1, Number(it.span) || 1);
var slots = sch.slots || [];
var sl0 = slots[it.slot || 0] || {};
var slN = slots[Math.min((it.slot || 0) + span - 1, slots.length - 1)] || sl0;
if (it.start && sl0.start) it.start = sl0.start;
if (slN.end) it.end = slN.end;
} else if ((sch.mode || "course") === "course" && it.start) {
var beforeSlot = it.slot, beforeSpan = it.span;
S.applyItemTime(it, sch);
if (it.slot !== beforeSlot || it.span !== beforeSpan) {
movedNote = "已按时间挪到第 " + (it.slot + 1) + " 节" + (it.span > 1 ? "起 " + it.span + " 节" : "");
}
}
var items = (sch.items || []).filter(function (x) { return x.id !== it.id; }).concat([it]);
sch.items = items;
S.save(sch).then(function (saved) {
self.setData({ itemOpen: false, schedule: saved });
self.renderGrid();
if (movedNote) wx.showToast({ title: movedNote, icon: "none", duration: 2000 });
if (next) {
/* 再添一段：沿用课名/配色/老师/地点/周次，时间（节次或起止）由用户重选 */
var seg = {
id: "it_" + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
text: it.text, days: [], parity: it.parity, startWeek: it.startWeek || 1,
endWeek: it.endWeek, place: it.place, teacher: it.teacher, note: "", color: it.color
};
if ((saved.mode || "course") === "course") { seg.slot = it.slot || 0; seg.span = it.span || 1; }
else { seg.start = it.start; seg.end = it.end; seg.shift = it.shift == null ? -1 : it.shift; }
self.openItem(seg, true);
wx.showToast({ title: "已存一段，填下一个时间段", icon: "none", duration: 1800 });
}
});
},
delItem: function () {
var self = this;
var it = this.data.item;
var sch = this.data.schedule;
if (!it || !sch) return;
var goneName = String(it.text || "").trim();
sch.items = (sch.items || []).filter(function (x) { return x.id !== it.id; });
S.save(sch).then(function (saved) {
self.setData({ itemOpen: false, schedule: saved });
self.renderGrid();
/* 1.1.2-P0（用户 10-28「课删了，待办里还有」）：
*删一门课 = 它的上课提醒也该消失，否则用户得自己去待办页一条条找。
*按 courseId 精确命中，老数据按「日程」标签 + 课名兜底。 */
return S.dropTodosOf(sch, [it.id], { names: [goneName] }).then(function (r) {
if (r && r.n) wx.showToast({ title: "已删除，清掉 " + r.n + " 条上课提醒", icon: "none" });
});
}).catch(function () {
wx.showToast({ title: "删除没保存成功，请重试", icon: "none" });
});
},
/* W17：未保存离开保护（主流课程表「离开/留下」同款）——快照比对，有改动才拦截 */
/* W18-R 修正 W17-D1：比对侧 days 同样升序，与快照同源（itemDays 本就按 0..6 生成，排序为防御） */
closeItem: function () {
var it = this.data.item;
var cur = JSON.parse(JSON.stringify(it || {}));
cur.days = this.data.itemDays.filter(function (c) { return c.on; }).map(function (c) { return c.val; })
.sort(function (a, b) { return a - b; });
if (JSON.stringify(cur) === this._itemOrigin) { this.setData({ itemOpen: false }); return; }
var self = this;
wx.showModal({
title: "需要保存当前的编辑吗？",
content: "离开将不保存这次修改",
cancelText: "离开",
confirmText: "留下",
success: function (r) {
if (!r.confirm) self.setData({ itemOpen: false });
}
});
},
/* ---------- 节次设置（课表模式，1~15 节自定义） ---------- */
openSlots: function () {
var sch = this.data.schedule;
if (!sch || this.data.mode !== "course") return;
this.setData({
slotsOpen: true,
slotsEdit: (sch.slots || []).map(function (sl) { return { name: sl.name || "", start: sl.start || "", end: sl.end || "" }; })
});
},
/* W13-R3 白屏根因修复：不能用计算属性键字面量（方括号表达式作对象键）——es6→es5 增强编译会生成
*_defineProperty helper 依赖（require("../../@babel/runtime/helpers/defineProperty")），
*当前工具链没把该 helper 打进包 → 页面模块加载即 require 失败 → 整页白屏（真机+模拟器同炸）。
*改普通对象 + 成员赋值（成员赋值不触发 helper）， setData 语义不变。 */
onSlotName: function (e) { var i = e.currentTarget.dataset.i; var upd = {}; upd["slotsEdit[" + i + "].name"] = e.detail.value; this.setData(upd); },
onSlotStart: function (e) { var i = e.currentTarget.dataset.i; var upd = {}; upd["slotsEdit[" + i + "].start"] = e.detail.value; this.setData(upd); },
onSlotEnd: function (e) { var i = e.currentTarget.dataset.i; var upd = {}; upd["slotsEdit[" + i + "].end"] = e.detail.value; this.setData(upd); },
addSlot: function () {
if (this.data.slotsEdit.length >= S.MAX_SLOTS) { wx.showToast({ title: "最多 " + S.MAX_SLOTS + " 节", icon: "none" }); return; }
var n = this.data.slotsEdit.length + 1;
this.setData({ slotsEdit: this.data.slotsEdit.concat([{ name: "第" + n + "节", start: "08:00", end: "08:40" }]) });
},
delSlot: function (e) {
var i = e.currentTarget.dataset.i;
this.setData({ slotsEdit: this.data.slotsEdit.filter(function (_, j) { return j !== i; }) });
},
saveSlots: function () {
var self = this;
var sch = this.data.schedule;
if (!sch) return;
var slots = this.data.slotsEdit.map(function (sl) { return { name: (sl.name || "").trim(), start: sl.start, end: sl.end }; });
sch.slots = slots;
/* F-8（版本F 2026-10-31）：用户「手动改下课时间不延伸」——改节次作息后，
*带起止时间的条目按新节次表重算节次与跨度（时间才是事实，节次只是网格坐标；
*applyItemTime 对「时间落在两节之间」的条目原样不动，守卫保留） */
if ((sch.mode || "course") === "course") {
(sch.items || []).forEach(function (it) {
if (it && it.start) S.applyItemTime(it, sch);
});
}
S.save(sch).then(function (saved) {
self.setData({ slotsOpen: false, schedule: saved });
self.renderGrid();
wx.showToast({ title: "节次已保存", icon: "success" });
});
},
closeSlots: function () { this.setData({ slotsOpen: false }); },
/* ---------- 学期设置 ---------- */
/* 1.1.2（用户 10-28）：「应该让用户可以选择第一周是什么时候，以及到什么时候结课」。
*三个输入框互相联动，任何一处改动另外两处跟着算，避免「共 20 周」和两个日期自相矛盾：
*开学日 + 结课日 → 总周数
*开学日 + 总周数 → 结课日
*当前第几周不再让用户数，由开学日直接算出（currentWeek）。 */
openTerm: function () {
var sch = this.data.schedule;
if (!sch) return;
var opts = [];
for (var i = 4; i <= 30; i++) opts.push(i + " 周");
var tw = sch.termWeeks || 20;
this.setData({
termOpen: true, termWeeksOpts: opts,
termStart: sch.termStart || "",
termEndVal: sch.termStart ? S.termEnd(sch) : "",
termWeeksIdx: Math.max(0, Math.min(opts.length - 1, tw - 4))
});
},
/* 日期合法性闸门：picker 只会给 YYYY-MM-DD，但下面三处都会把字符串喂给
*S.mondayOf→parseDate，解析不出来会返回 null，紧接着 .getDay() 直接抛异常。
*把校验放在入口，比在 utils 里改返回值安全——mondayOf 还有七八个调用方
*都默认拿到合法 dateKey。2026-10-30 自检补。 */
onTermStart: function (e) {
var v = (e && e.detail && e.detail.value) || "";
if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
var upd = { termStart: v };
if (v && this.data.termEndVal) {
var n = S.weeksBetween(v, this.data.termEndVal);
if (n >= 1) upd.termWeeksIdx = Math.max(0, Math.min(26, n - 4));
}
this.setData(upd);
},
/* 选结课日 → 反推总周数（用户心里想的是「上到哪天放假」，不是「上几周」） */
onTermEnd: function (e) {
var end = (e && e.detail && e.detail.value) || "";
if (end && !/^\d{4}-\d{2}-\d{2}$/.test(end)) return;
var upd = { termEndVal: end };
var st = this.data.termStart;
if (end && st) {
var n = S.weeksBetween(st, end);
if (n >= 1) upd.termWeeksIdx = Math.max(0, Math.min(26, n - 4));
else wx.showToast({ title: "结课日要晚于开学日", icon: "none" });
}
this.setData(upd);
},
onTermWeeks: function (e) {
var idx = Number(e && e.detail && e.detail.value);
if (!isFinite(idx)) return;
idx = Math.max(0, Math.min(26, Math.floor(idx)));   /* 4~30 周，与滑杆量程一致 */
var upd = { termWeeksIdx: idx };
if (this.data.termStart) {
upd.termEndVal = S.termEnd({ termStart: this.data.termStart, termWeeks: idx + 4 });
}
this.setData(upd);
},
saveTerm: function () {
var self = this;
var sch = this.data.schedule;
if (!sch) return;
sch.termStart = this.data.termStart || "";
sch.termWeeks = (this.data.termWeeksIdx || 0) + 4;
sch.termEnd = sch.termStart ? S.termEnd(sch) : "";
/* 周次范围裁剪到新学期长度 */
sch.items = (sch.items || []).map(function (it) {
var ew = sch.termWeeks;
if (it.endWeek > ew || !it.endWeek) it.endWeek = ew;
return it;
});
S.save(sch).then(function (saved) {
self.setData({ termOpen: false, schedule: saved });
self.setData({ week: S.currentWeek(saved.termStart, saved.termWeeks) });
self.renderGrid();
if (saved.termStart && saved.termEnd) {
wx.showToast({ title: "共 " + saved.termWeeks + " 周，上到 " + saved.termEnd.slice(5).replace("-", "/"), icon: "none", duration: 2200 });
}
if (self._pendingGenTodos) {
self._pendingGenTodos = false;
setTimeout(function () { self._askGenTodos(); }, 700);
}
});
},
closeTerm: function () {
var self = this;
this.setData({ termOpen: false });
/* 用户不想现在设学期：待办那一步照样问，别把它一起吞掉 */
if (this._pendingGenTodos) {
this._pendingGenTodos = false;
setTimeout(function () { self._askGenTodos(); }, 400);
}
},
/* ---------- 粘贴导入（tasks 链路平移第一批：文字通道） ---------- */
openPaste: function () { this.setData({ pasteOpen: true, pasteText: "" }); },
onPasteInput: function (e) { this.setData({ pasteText: e.detail.value }); },
/* 1.1.1-N2b（用户实测反馈）：课表 App 的格子是图片，选不中文字，用户以为
*「粘贴导入」等于手打。实际手机自带 OCR：微信里长按截图就有「提取文字」。
*1.1.1-N2d：读进来直接解析弹面板——原来是塞进 textarea 后还要手动点「导入」，
*多一步不说，用户也不知道到底认成了什么。 */
readClipboard: function () {
var self = this;
if (!wx.getClipboardData) {
wx.showToast({ title: "这个微信版本读不了剪贴板，长按输入框粘贴", icon: "none", duration: 3000 });
return;
}
wx.getClipboardData({
success: function (r) {
var t = String((r && r.data) || "").trim();
if (!t) {
wx.showToast({
title: "剪贴板是空的：先长按课表截图 →「提取文字」→ 全选复制",
icon: "none", duration: 3600
});
return;
}
/* 剪贴板可能是别的长文（聊天记录等），截断避免撑爆解析与 textarea */
if (t.length > 4000) t = t.slice(0, 4000);
self.setData({ pasteText: t });
self._autoParse(t);
},
fail: function () {
wx.showToast({ title: "没读到剪贴板，长按输入框也能直接粘贴", icon: "none", duration: 3000 });
}
});
},
/* 1.1.1-N2d：粘贴/剪贴板文字 → 解析 → 确认面板（不再直接落库）。
*课表是「错一条就天天提醒错」的数据，让用户过一眼再进来，比事后去改便宜得多。 */
_autoParse: function (raw) {
var sch = this.data.schedule;
if (!sch) { wx.showToast({ title: "先在 ⋯ 里选一个模式建表", icon: "none", duration: 2600 }); return; }
if ((sch.mode || "course") === "course" && !(sch.slots || []).length) {
wx.showToast({ title: "先去「节次设置」定好每节时间，再导入课表", icon: "none", duration: 3200 });
return;
}
/* 原文留一份：面板取消要退回粘贴框给用户看，不能把粘错的文字一起吞掉 */
if (this.data.pasteText !== raw) this.setData({ pasteText: raw });
var res = S.parsePastedCourse(String(raw || ""));
if (!res.items.length) {
/* 停在文本框，让用户直接看原文哪里不对——把他自己粘的文字关掉是最糟的处理 */
wx.showToast({
title: "没认出课程：一行一门课，如「高等数学 周一 08:20-09:45 教1-302」",
icon: "none", duration: 3800
});
return;
}
this.setData({ pasteOpen: false });
this._openPick(res.items, { misses: res.misses.length }, "paste");
},
/* 1.1.1-N2d：把「用你自己的 AI 读图」这条路做成可复制的动作——
*用户手上往往已经有豆包/Kimi/元宝，它们读彩色课表截图比我们的免费视觉模型准。
*给一段固定格式的提示词，AI 吐出来的文字解析器能一次吃干净，基本不用返工。 */
copyAiPrompt: function () {
if (!wx.setClipboardData) {
wx.showToast({ title: "这个版本复制不了，长按下面输入框手打也行", icon: "none", duration: 3000 });
return;
}
wx.setClipboardData({
data: AI_PROMPT,
success: function () {
wx.showToast({ title: "提示词已复制：发给你的 AI + 课表截图，把它回的整段复制回来", icon: "none", duration: 4000 });
},
fail: function () {
wx.showToast({ title: "复制失败，长按输入框手打也行", icon: "none", duration: 3000 });
}
});
},
/* 1.1.1-N2：原实现静默跳过整行（认不出 / 贴不上节次都不吭声），用户只看到「没反应」。
*1.1.1-N2d：现在不再「解析完直接写库」，改为先进确认面板——用户能改课名、补节次、
*点周几、删掉认错的行，确认后才落库。解析器尽量宽松，判断留给用户。 */
confirmPaste: function () {
var raw = String(this.data.pasteText || "");
if (!raw.trim()) { wx.showToast({ title: "先粘贴课表文字", icon: "none" }); return; }
this._autoParse(raw);
},
closePaste: function () { this.setData({ pasteOpen: false }); },
/* ---------- W13 拍课表导入（tasks 链路平移第二批：图片通道） ----------
*图 → 裁剪(W8-1) → 云存储 → aiParse(ocrCourse) → 直接落日程网格；
*识别失败但 AI 转录到文字稿 → 贴进粘贴框（W11c 用户确认 C 同款兜底） */
onScanCourse: function () {
var self = this;
if (!this.data.schedule) { wx.showToast({ title: "先在 ⋯ 里选一个模式建表", icon: "none", duration: 2600 }); return; }
if (!wx.cloud) { wx.showToast({ title: "云能力未初始化，先用粘贴导入吧", icon: "none" }); return; }
/* 版本K：先确保隐私授权（删小程序重进后授权记录清空，不预弹窗直接 fail） */
Privacy.ensure().then(function (ok) {
if (!ok) { wx.showToast({ title: "需要先同意隐私授权才能拍课表", icon: "none", duration: 2600 }); return; }
wx.chooseMedia({
/* 1.1.1-N2b：原来传 compressed——课表截图字本来就小，微信再压一道后
*字边发糊，视觉模型读不出来（用户实测「很清晰的截图也认不出」）。
*识别场景要清晰度不要体积，改取原图 */
count: 1, mediaType: ["image"], sourceType: ["album", "camera"], sizeType: ["original"],
success: function (res) {
var f = res.tempFiles && res.tempFiles[0];
/* 1.1.1-N2：选到了图但拿不到路径——旧实现直接 return，用户看到的是「点了没反应」 */
if (!f || !f.tempFilePath) {
wx.showToast({ title: "没读到这张图，换一张或直接粘贴课表文字", icon: "none", duration: 3000 });
return;
}
/* 裁剪到课表区域再上传（字占比大增，识别率显著提升）；低版本/取消 → 按原图或放弃 */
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
/* 1.1.1-N2：原实现没有 fail 回调——相册/相机权限被拒、或用户选图失败时完全静默，
*这是「拍照没反应」最直接的一条原因 */
fail: function (err) {
var msg = String((err && err.errMsg) || "");
if (msg.indexOf("cancel") >= 0) return;                       /* 用户主动取消，不打扰 */
if (msg.indexOf("auth") >= 0 || msg.indexOf("deny") >= 0 || msg.indexOf("permission") >= 0) {
wx.showModal({
title: "还没有相册/相机权限",
content: "拍课表需要访问相册或相机。可以点「去设置」打开权限，或改用粘贴导入。",
confirmText: "去设置", cancelText: "粘贴导入",
success: function (r) {
if (r.confirm) {
if (wx.openSetting) wx.openSetting({});
} else {
self.openPaste();
}
}
});
return;
}
wx.showToast({ title: "没打开相册？再试一次或改用粘贴导入", icon: "none", duration: 3200 });
}
});
});
},
/* 1.1.1-N2：把云函数返回的 reason 翻成人话（两页同源，见 utils/schedule.js scanFailText） */
_scanReason: function (reason) { return S.scanFailText(reason); },
_scanCourse: function (filePath) {
var self = this;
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
self._applyScan(resp && resp.result);
})
.catch(function (err) {
wx.hideLoading();
var msg = String((err && (err.errMsg || err.message)) || "");
/* 上传/调云函数失败：区分「云环境没配好」与一般网络问题，别都推给「识别失败」 */
if (msg.indexOf("no-url") >= 0) {
self._scanFallback("bad-input");
} else if (msg.indexOf("FunctionName") >= 0 || msg.indexOf("not found") >= 0 || msg.indexOf("-501000") >= 0) {
self._scanFallback("no-key");
} else {
self._scanFallback("upstream-error");
}
});
},
/* 云端自检（1.1.2，用户 10-28）。返回 { state, line, tech }：
*line = 给用户的一句人话（不出现 Key/模型/秒数这类词）
*tech = 给我排障用的细节，默认不显示，连点 3 次自检才展开
*用户原话：「不需要提示那么多，不用把这些给客户看」——诊断信息对用户是噪音。 */
_diag: function () {
var cloud = wx.cloud;
if (!cloud || !cloud.callFunction) {
return Promise.resolve({ state: "offline", line: "连不上云端", tech: "wx.cloud 未初始化" });
}
return cloud.callFunction({ name: "aiParse", data: { action: "diag" } })
.then(function (resp) {
var d = (resp && resp.result) || {};
/* 旧版云函数没有 diag 这个动作，回包会是记账解析的 {ok:false} 之类。
*不认这一层就会把「函数是旧版」误判成「没配 Key」，比不查更误导。 */
if (typeof d.keyed !== "boolean") {
return { state: "old", line: "云函数还是旧版", tech: "回包无 keyed 字段，部署的是 diag 之前的版本" };
}
if (d.keyed) {
return {
state: "ok", line: "识别服务正常",
tech: "Key 末四位 " + (d.keyTail || "????") + "，模型 " + (d.ocrModel || "?") +
"，超时 " + (d.timeout || 60) + " 秒，OCR 预算 " + (d.ocrBudget || "?") + "ms"
};
}
return { state: "nokey", line: "云端没读到 Key", tech: "函数是通的，LLM_API_KEY 为空或没保存" };
})
.catch(function (err) {
var msg = String((err && (err.errMsg || err.message)) || "");
if (msg.indexOf("FunctionName") >= 0 || msg.indexOf("not found") >= 0 || msg.indexOf("-501000") >= 0) {
return { state: "missing", line: "云端没有这个函数", tech: "aiParse 未部署：" + msg.slice(0, 60) };
}
if (msg.indexOf("cloud") >= 0 && msg.indexOf("init") >= 0) {
return { state: "offline", line: "连不上云端", tech: "wx.cloud 未初始化：" + msg.slice(0, 60) };
}
return { state: "offline", line: "连不上云端", tech: msg.slice(0, 80) || "未知错误" };
});
},
checkCloud: function () {
var self = this;
var now = Date.now();
/* 连点 3 次（3 秒内）才展开技术细节：普通用户看到的是结论和下一步，
*我要排障时点三下就能拿到 Key 末四位/模型/超时，不用再改代码。 */
if (now - (this._diagAt || 0) > 3000) this._diagN = 0;
this._diagN = (this._diagN || 0) + 1;
this._diagAt = now;
var verbose = this._diagN >= 3;
wx.showLoading({ title: "检查中", mask: true });
this._diag().then(function (d) {
wx.hideLoading();
var body;
if (d.state === "ok") {
body = "拍课表可以用了。要是哪张图拍完有课没认出来，把截图发给豆包这类能读图的 AI，让它整理成一行一门，再点「粘贴导入」贴回来，比反复重拍快。";
} else if (d.state === "nokey") {
body = "先用「粘贴导入」把课表导进来，这条路不依赖云端。想修的话：云开发控制台 → 云函数 → aiParse → 配置 → 环境变量，加一行 LLM_API_KEY。";
} else if (d.state === "old") {
body = "先用「粘贴导入」把课表导进来。想修的话：重新上传部署 aiParse。";
} else {
body = "先用「粘贴导入」把课表导进来，这条路不依赖云端。";
}
if (verbose) body += "\n\n［调试］" + d.tech;
wx.showModal({
title: d.state === "ok" ? "识别服务正常" : "拍课表暂时用不了",
content: body,
showCancel: false,
confirmText: "知道了"
});
});
},
/* 1.1.2 真机反馈（用户 10-28）：「拍课表这个功能还是无法使用，显示无法读取」。
*用户第二次反馈：「不需要提示那么多，直接引导他去使用粘贴就行了」。
*所以这里只说「没读出来」+ 一条能立刻走的路，不再把云端诊断塞进用户视野。 */
_scanFallback: function (reason) {
var self = this;
wx.showModal({
title: "这张图没读出来",
content: this._scanReason(reason) + "。\n\n更稳的办法：点下面「去粘贴」，把截图发给豆包这类能读图的 AI，让它整理成一行一门，再贴回来。",
confirmText: "去粘贴",
cancelText: "再试一次",
success: function (r) {
if (r.confirm) self.openPaste();
else self.onScanCourse();
}
});
},
_applyScan: function (r) {
var self = this;
var sch = this.data.schedule;
/* 识别是异步的，回来时表可能已被删/切走——旧实现静默丢弃，改为明确告知 */
if (!sch) {
wx.showToast({ title: "这张表已经不在了，重新选一张表再识别", icon: "none", duration: 3000 });
return;
}
/* 失败兜底：转录稿 → 粘贴框 */
if (!r || !r.ok || !r.items || !r.items.length) {
if (r && r.transcript) {
var txt = String(r.transcript).split(/\n+/).map(function (s) {
return s.split("|").map(function (x) { return x.trim(); }).filter(function (x) { return x; }).join(" ");
}).filter(function (s) { return s; }).join("\n");
if (txt) {
this.setData({ pasteOpen: true, pasteText: txt });
wx.showToast({ title: "AI 读到了表格文字，已贴在下方——核对修改后点导入", icon: "none", duration: 3600 });
return;
}
}
if (r && r.reason === "risky") {
wx.showToast({ title: "图片内容未过安全检测，换张图试试", icon: "none", duration: 3000 });
return;
}
/* 没有转录稿时也把粘贴这条路摆到面前，而不是一句 toast 就结束 */
this._scanFallback((r && r.reason) || "invalid-items");
return;
}
/* course 模式且节次表为空 → 识别结果贴不上节次，引导先设节次 */
if ((sch.mode || "course") === "course" && !(sch.slots || []).length) {
wx.showToast({ title: "先在「节次设置」里定好节次时间，再拍课表", icon: "none", duration: 3200 });
return;
}
/* 1.1.1-N2c：模型分不清「这门课在周几」，它自己会给个全表同一天的假答案。
*云端检测到这种串列会把星期清空并置 needDay —— 这时不直接写，先让你点一遍。
*点完走同一条 _commitScan，不另写一套落库逻辑（两套必有一处漏改） */
var lackDay = false;
for (var li = 0; li < r.items.length; li++) {
if (!(r.items[li].days && r.items[li].days.length)) { lackDay = true; break; }
}
if (r.needDay || lackDay) { this._openScanPick(r); return; }
this._commitScan(r.items, { termStart: r.termStart, termWeeks: r.termWeeks });
},
/* 识别/粘贴结果 → 确认面板（拍课表与粘贴共用同一条路）。
*为什么非要多这一步：实测 your-vision-model / your-vision-model-pro / your-vision-model-2 对用户真实截图
*全部把 7 门课的星期写成同一天（表头里高亮加粗那一列），换 3 种提示词策略
*（数字星期 / 横向百分比 / 抄表头日期）结果一样 —— 模型没有横向列定位能力。
*其余字段（课名 7/7、教室 7/7、老师 7/7）都读对了，所以只让用户补星期。
*1.1.1-N2d：面板接管粘贴通道后多给了三件事——课名可改、节次可改、认错的行能删。 */
_openPick: function (items, meta, from) {
var sch = this.data.schedule || {};
var isCourse = (sch.mode || "course") === "course";
var slotOpts = ["不定节次"];
(sch.slots || []).forEach(function (sl, i) { slotOpts.push((sl && sl.name) || ("第" + (i + 1) + "节")); });
var rows = (items || []).map(function (it, i) { return pickRow(it, i, isCourse, slotOpts, sch); });
/* 「节次智能导入」常驻（版本 J 用户 10-31）：漂移时给「自动填写」，
一致时也给「生成作息」入口（重排幂等）。见 S.slotDrift / S.calibrateSlots */
var drift = null;
if (isCourse) {
var d = S.slotDrift(items, sch);
var cal = S.calibrateSlots(items, S.MAX_SLOTS || 15, (sch.slots || []).length);
if (d) {
drift = {
text: d.text + (cal
? "可以按这份课表自动填一套作息（约 " + cal.slots.length + " 节），不用手改。"
: "需要在「节次设置」里改成学校的作息。"),
canCal: !!cal,
btn: cal ? "自动填写" : "去改节次"
};
} else if (cal) {
drift = {
text: "作息和课表对得上。想按这份课表的时间重排一套作息也可以。",
canCal: true,
btn: "生成作息"
};
}
}
this._scanItems = (items || []).slice();
this._scanMeta = meta || {};
this._pickFrom = from || "scan";
/* 版本 J：AI 猜的星期必须人工过目，面板里点明 */
var aiDay = (rows || []).some(function (r) { return r.sel.indexOf(true) >= 0; }) && from === "scan";
this.setData({
scanPick: {
open: true, rows: rows, miss: pickMiss(rows),
isCourse: isCourse, slotOpts: slotOpts,
drift: drift,
aiDay: aiDay,
title: (from === "paste" ? "粘贴" : "识别") + "出 " + rows.length + " 门课，核对一下",
hint: (isCourse
? "课名能改，认错的行点 ✕ 删掉；周几、节次、时间、地点没认出来的点一下就好。"
: "课名能改，认错的行点 ✕ 删掉；周几、时间、地点没认出来的点一下就好。")
+ (aiDay ? "周几是 AI 判断的，导入前请逐条核对。" : "")
}
});
},
/* 拍课表通道沿用这个入口（w57 回归基线断言它存在，别删） */
_openScanPick: function (r) {
this._openPick(r.items, { termStart: r.termStart, termWeeks: r.termWeeks }, "scan");
},
/* 只重算一行的「还差什么」——sel / 节次 / 时间变了都要过这里，
*别让按钮状态和底部「还有 N 门待补」对不上 */
_relack: function (row, pick) {
var lack = [];
if (row.sel.indexOf(true) < 0) lack.push("点周几");
if (pick.isCourse && row.slot < 0) lack.push("选节次");
if (!pick.isCourse && !row.start) lack.push("选时间");
row.lack = lack.join(" · ");
return row;
},
onScanPickDay: function (e) {
var idx = Number(e.currentTarget.dataset.idx);
var di = Number(e.currentTarget.dataset.di);
var pick = this.data.scanPick;
if (!pick || !pick.rows[idx]) return;
var rows = pick.rows.slice();
var row = Object.assign({}, rows[idx]);
row.sel = row.sel.slice();
row.sel[di] = !row.sel[di];
rows[idx] = this._relack(row, pick);
this.setData({ "scanPick.rows": rows, "scanPick.miss": pickMiss(rows) });
},
/* 节次选择：picker 第 0 项是「不定节次」，其余对应 slots 下标 */
onPickSlot: function (e) {
var idx = Number(e.currentTarget.dataset.idx);
var pick = this.data.scanPick;
if (!pick || !pick.rows[idx]) return;
var v = Number(e.detail.value) || 0;
var rows = pick.rows.slice();
var row = Object.assign({}, rows[idx]);
row.slotIdx = v;
row.slot = v - 1;
row.slotLabel = v <= 0 ? "选节次" : (pick.slotOpts[v] || "选节次");
row.slotTouched = true; /* 用户手选的节次，作息以后怎么变都不许被重算覆盖 */
rows[idx] = this._relack(row, pick);
this.setData({ "scanPick.rows": rows, "scanPick.miss": pickMiss(rows) });
},
/* 开始时间编辑（版本 J：课表模式也可改，改后节次按 matchSlot 自动重对） */
onPickTime: function (e) {
var idx = Number(e.currentTarget.dataset.idx);
var pick = this.data.schedule || {};
var pickState = this.data.scanPick;
if (!pickState || !pickState.rows[idx]) return;
var rows = pickState.rows.slice();
var row = Object.assign({}, rows[idx]);
var newStart = e.detail.value || "";
/* 1.1.2：换了开始时间就丢掉原来的结束时间——否则「14:00」配着旧的
*「09:45」一起落库，跨节算不出来，条目只占一节还显示成跨时段 */
if (newStart !== row.start) row.end = "";
row.start = newStart;
if (pickState.isCourse && (pick.slots || []).length && newStart) {
var m = S.matchSlot(pick.slots, newStart);
row.slot = m;
row.slotIdx = m < 0 ? 0 : m + 1;
row.slotLabel = m < 0 ? "选节次" : (pickState.slotOpts[m + 1] || "选节次");
}
row.timeLabel = row.start ? (row.start + (row.end ? "-" + row.end : "")) : "选时间";
row.endLabel = row.end || "选下课";
rows[idx] = this._relack(row, pickState);
this.setData({ "scanPick.rows": rows, "scanPick.miss": pickMiss(rows) });
},
/* 结束时间编辑（版本 J） */
onPickEnd: function (e) {
var idx = Number(e.currentTarget.dataset.idx);
var pick = this.data.scanPick;
if (!pick || !pick.rows[idx]) return;
var rows = pick.rows.slice();
var row = Object.assign({}, rows[idx]);
row.end = e.detail.value || "";
if (row.end && row.end === row.start) row.end = "";   /* 零时长没意义 */
row.endLabel = row.end || "选下课";
row.timeLabel = row.start ? (row.start + (row.end ? "-" + row.end : "")) : "选时间";
rows[idx] = this._relack(row, pick);
this.setData({ "scanPick.rows": rows, "scanPick.miss": pickMiss(rows) });
},
/* 教室/地点编辑（版本 J） */
onPickNote: function (e) {
var idx = Number(e.currentTarget.dataset.idx);
var pick = this.data.scanPick;
if (!pick || !pick.rows[idx]) return;
var upd = {};
upd["scanPick.rows[" + idx + "].note"] = e.detail.value;
this.setData(upd);
},
onPickText: function (e) {
var idx = Number(e.currentTarget.dataset.idx);
var pick = this.data.scanPick;
if (!pick || !pick.rows[idx]) return;
var upd = {};
upd["scanPick.rows[" + idx + "].text"] = e.detail.value;
this.setData(upd);
},
/* 认错的行（表头残渣、串行的半截）直接删——不给删，用户只能取消重来 */
onPickDel: function (e) {
var idx = Number(e.currentTarget.dataset.idx);
var pick = this.data.scanPick;
if (!pick) return;
var rows = pick.rows.filter(function (r) { return r.idx !== idx; });
if (!rows.length) { wx.showToast({ title: "全删完了，取消重来吧", icon: "none" }); return; }
this.setData({ "scanPick.rows": rows, "scanPick.miss": pickMiss(rows) });
},
/* 版本 J：面板已改字段回写 _scanItems（生成作息重开面板时不丢用户改动） */
_flushPickRows: function () {
var pick = this.data.scanPick;
var src = this._scanItems;
if (!pick || !src) return;
pick.rows.forEach(function (r) {
var it = src[r.idx];
if (!it) return;
var txt = String(r.text || "").trim();
if (txt) it.text = txt.slice(0, 30);
var nt = String(r.note === undefined ? (it.note || "") : r.note).trim();
if (nt) it.note = nt.slice(0, 40);
else if (it.note) delete it.note;
if (r.start) { it.start = r.start; if (r.end) it.end = r.end; }
var days = [];
(r.sel || []).forEach(function (on, di) { if (on) days.push(di === 6 ? 0 : di + 1); });
if (days.length) it.days = days;
if (r.slotTouched) it._slotTouched = true;
if (r.slot >= 0) it._slot = r.slot;
});
},
/* 确认面板「自动填写」：按这份课表的起止时间推一套节次作息并落库，
*然后用新作息把面板重算一遍（节次名、每门课落在第几节都会变）。
*推不出来（只有一门课有时间 / 时间互相矛盾）就不动，退回「去改节次」那条路。 */
onCalibrateSlots: function () {
var self = this;
var sch = this.data.schedule || {};
this._flushPickRows();
var items = this._scanItems || [];
var res = S.calibrateSlots(items, S.MAX_SLOTS || 15, (sch.slots || []).length);
if (!res) {
wx.showToast({ title: "这份课表推不出作息，先手动改节次", icon: "none", duration: 2600 });
return;
}
var next = {};
for (var k in sch) if (Object.prototype.hasOwnProperty.call(sch, k)) next[k] = sch[k];
next.slots = res.slots;
S.remapPickSlots(items, sch.slots, res.slots);
S.save(next).then(function (saved) {
self.setData({ schedule: saved });
var meta = self._scanMeta || {};
self._openPick(items, meta, self._pickFrom || "paste");
wx.showToast({ title: "已按课表生成 " + res.slots.length + " 节作息", icon: "none", duration: 2400 });
});
},
/* 确认面板里「去改节次」：面板收起来、直接开节次设置。
*粘贴原文留着（_pickFrom === "paste" 时退回到文本框），改完作息能原地再点一次解析。
*1.1.2 真机反馈：课表贴错行时用户不知道去哪改，这里给一条直达的路。 */
goSlotsFromPick: function () {
this.setData({ scanPick: null });
this.openSlots();
},
cancelScanPick: function () {
var from = this._pickFrom;
this._scanItems = null;
this._scanMeta = null;
this._pickFrom = "";
/* 从粘贴进来的退回文本框：用户常常只是粘错了一段，直接关掉就得从头再走 */
this.setData({ scanPick: null, pasteOpen: from === "paste" });
},
confirmScanPick: function () {
var pick = this.data.scanPick;
var src = this._scanItems;
if (!pick || !src) return;
if (pick.miss > 0) {
wx.showToast({
title: "还有 " + pick.miss + " 门没填完" + (pick.isCourse ? "：点周几、选节次" : "：点周几、选时间"),
icon: "none", duration: 3000
});
return;
}
var out = [];
pick.rows.forEach(function (r) {
var it = src[r.idx];
if (!it) return;
var sel = r.sel;
var days = [];
sel.forEach(function (on, di) { if (on) days.push(di === 6 ? 0 : di + 1); });
it.days = days;   /* di 6 = 周日 → 0，与内部约定一致 */
var txt = String(r.text || "").trim();
if (txt) it.text = txt.slice(0, 30);
/* 面板里改过的教室/地点落回条目；清空 = 删掉原值（版本 J） */
var nt = String(r.note === undefined ? (it.note || "") : r.note).trim();
if (nt) it.note = nt.slice(0, 40);
else if (it.note) delete it.note;
if (r.slotTouched) it._slotTouched = true;   /* 手选节次：作息重排也不许覆盖 */
if (r.slot >= 0) it._slot = r.slot;   /* 用户点的节次优先于时间反推 */
if (r.start) { it.start = r.start; if (r.end) it.end = r.end; }
out.push(it);
});
if (!out.length) { this.setData({ scanPick: null }); return; }
var meta = this._scanMeta || {};
this._scanItems = null;
this._scanMeta = null;
this._pickFrom = "";
this.setData({ scanPick: null });
this._commitScan(out, meta);
},
/* 真正落库：识别结果（此时已带 days）→ 课表条目 → 存表 → 重画 */
_commitScan: function (items, meta) {
var self = this;
var sch = this.data.schedule;
if (!sch) {
wx.showToast({ title: "这张表已经不在了，重新选一张表再识别", icon: "none", duration: 3000 });
return;
}
var exist = (sch.items || []).slice();
/* 用户 10-28：默认作息 08:10，导入后 8:20 的课还显示 8:10。落库前按课表时间校准作息，
*成功就用新的；面板「自动填写」是推不出时的退路。 */
var plan = Object.assign({}, sch);
var calNote = "";
if ((sch.mode || "course") === "course") {
var drift = S.slotDrift(items, sch);
if (drift) {
/* 1.2.3：「以前那种导入是准的」——e87b879 之前的导入不动作息，用表里已有的节次。
*恢复旧语义：只有空表首次导入才自动对齐；表里已有课只提示不覆盖（想换点面板「自动填写」）。
*F-8：minCount=原表节数，别把刻度缩成 7 行。 */
var cal = S.calibrateSlots(items, S.MAX_SLOTS || 15, (sch.slots || []).length);
if (cal && cal.slots && cal.slots.length) {
if (!exist.length) {
plan.slots = cal.slots;
/* 面板节次号按旧作息算的，作息换掉要重找（否则 15:45 落到 14:45 那节） */
S.remapPickSlots(items, sch.slots, plan.slots);
calNote = "作息已按课表换成 " + cal.slots.length + " 节（" + cal.slots[0].start + " 开始）";
} else {
calNote = "课表时间和表里的节次对不上，可在「节次设置」改";
}
}
}
/* F-7/F-8（版本F）：晚课/连堂课超出节次表覆盖时按需补节（cap=MAX_SLOTS），
*否则 span 被 slots 边界截断——用户真机「1-4 节只合并到第 2 节」即此因 */
var ens = S.ensureSlots(plan.slots, items, S.MAX_SLOTS || 15);
if (ens.changed) {
plan.slots = ens.slots;
calNote = (calNote ? calNote + "；" : "") + "已按课时补到 " + ens.slots.length + " 节";
}
}
/* 1.1.2：「原表格里有些是 16 周的，导进去变成了 20 周」——20 是新建课表时的默认学期周数，
*条目 endWeek 兜底取的就是它。课表自己写了周次就以课表为准，别再用默认值盖掉。 */
var maxEnd = 0;
(items || []).forEach(function (it) {
var e = Math.floor(Number(it && it.endWeek));
if (e >= 1 && e <= 30) maxEnd = Math.max(maxEnd, e);
});
var tw = Math.floor(Number(plan.termWeeks)) || 0;
if (maxEnd > 0 && (!tw || tw > maxEnd)) plan.termWeeks = maxEnd;
/* AI 明确给了学期周数且比课表最大周更小时，取更小值（有的课只排到 8 周） */
if (meta && Number(meta.termWeeks) >= 1 && plan.termWeeks && Number(meta.termWeeks) < plan.termWeeks) {
plan.termWeeks = Math.floor(Number(meta.termWeeks));
}
var mapped = [], miss = 0;
(items || []).forEach(function (it) {
/* 色板轮转按「这次真正落库的条数」走（整张替换后旧条目不再参与） */
var item = S.ocrItemToScheduleItem(it, plan, mapped.length);
if (item) mapped.push(item); else miss++;
});
if (!mapped.length) {
wx.showToast({ title: "识别到了但都对不上节次，先补全「节次设置」里的时间", icon: "none", duration: 3400 });
return;
}
/* 1.2.2 真机（用户 2026-11-02 确认）：导入 = 用这次确认的课表**整张替换**。
*旧实现是判重合并（先按课名、后按格子）：只要用户同时改了课名和节次就匹配不上，
*旧条目原样留着、新条目再追加一条，网格上照旧是老的，用户结论只能是「导入没生效」。
*改成替换后语义唯一：你确认的那份就是最终课表。旧的条目数会在弹窗里写清楚。 */
var oldCount = exist.length;
var doWrite = function () {
/* 改副本再存：保存失败时不能把内存里的表也弄脏（旧实现直接改 sch.items，
*失败后 UI 与存储分叉，下次操作带着脏数据一起存） */
var next = plan;
next.items = mapped;
if (meta && meta.termStart) next.termStart = meta.termStart;
S.save(next).then(function (saved) {
self.setData({ schedule: saved });
if (meta && meta.termStart) self.setData({ week: S.currentWeek(saved.termStart, saved.termWeeks) });
self.renderGrid();
var tip = oldCount ? ("已覆盖为 " + mapped.length + " 门") : ("导入 " + mapped.length + " 门");
if (miss) tip += "，" + miss + " 门没对上节次";
/* 用户 10-28：「导入是可以导入的，但是万一有错误也无法修改」——
*导完直接告诉他去哪改，而不是让人自己找。 */
wx.showToast({ title: (calNote ? calNote + "；" : "") + tip + "，点色块可改", icon: "none", duration: calNote ? 3200 : 2800 });
/* 1.1.2 真机反馈（用户 10-28）：「应该让用户可以选择第一周是什么时候，以及到什么时候结课」。
*上一轮弹的是「当前第几周」——只能反推开学日、定不了结课日，单双周也没有权威锚点。
*改为第一次导入后直接开「学期设置」（开学日 + 结课日两个日期），
*当前第几周由开学日自动算出来，不再让用户自己数。 */
if (!saved.termStart) {
self._pendingGenTodos = !exist.length;
setTimeout(function () { self.openTerm(); }, calNote ? 1600 : 900);
} else if (!exist.length) {
setTimeout(function () { self._askGenTodos(); }, 1400);
}
}).catch(function (err) {
/* 1.1.2 自检：这里原来没有 catch。存储写失败（配额满 / 数据损坏）时
*用户看到的是「点了没反应」，而界面上的色块也没出来，只能反复重试。
*给固定人话，不把 "storage-full" 这种内部错误码甩给用户。 */
console.warn("[schedule] 导入落库失败:", (err && err.message) || err);
wx.showToast({
title: "保存失败，检查一下手机存储空间再试",
icon: "none", duration: 3400
});
});
};
if (oldCount > 0) {
/* 破坏性操作先问一句，写清「换成几门、原来几门」。取消就什么都不做，
*不会出现「点错了把旧课表弄没了」。 */
wx.showModal({
title: "覆盖现有课表",
content: "将用这次确认的 " + mapped.length + " 门课，替换课表里现有的 " + oldCount + " 门课，旧的不会保留。",
confirmText: "覆盖",
cancelText: "算了",
success: function (r) { if (r.confirm) doWrite(); }
});
} else {
doWrite();
}
},
/* 1.1.2（用户 10-28）：导入完问一句要不要生成上课提醒。
*原来只在空表首次导入时问，且生成的是「本周 7 天的一次性待办」——
*下周要再点一次，待办里也看不出星期几。现在改成每周循环，一条管到结课。 */
_askGenTodos: function () {
var self = this;
var sch = this.data.schedule;
if (!sch || (sch.mode || "course") !== "course") return;
var evs = S.toCourseTodoEvents(sch);
if (!evs.length) return;
var end = S.termEnd(sch);
wx.showModal({
title: "生成上课提醒",
content: "按课表生成 " + evs.length + " 条每周循环待办，每周该上课那天出现在待办里，一直排到"
+ (end ? end.slice(5).replace("-", "/") + " 结课" : "结课") + "。也可以稍后在「已加课程」里再生成。",
confirmText: "生成", cancelText: "先不用",
success: function (r) { if (r.confirm) self.genWeekTodos(); }
});
},
/* ---------- 生成上课待办（表+待办双轨联动，用户硬需求） ----------
*1.1.2：一门课一个时间段 = 一条 weekly 循环待办，from=开课周、to=结课周。
*重复生成时按「课名 + 周几 + 开始时间」判重；旧版生成的一次性待办顺手清掉，
*否则用户会在待办里看到「同一节课两条」。 */
genWeekTodos: function () {
var self = this;
var sch = this.data.schedule;
if (!sch) return;
var evs = S.toCourseTodoEvents(sch);
if (!evs.length) { wx.showToast({ title: "课表里还没有带时间的课", icon: "none" }); return; }
var names = {};
(sch.items || []).forEach(function (it) { names[String(it.text || "").trim()] = 1; });
Store.listEvents({ type: "todo" }).then(function (exist) {
var have = {};
exist.forEach(function (e) {
var rep = e.repeat || {};
have[(e.text || "") + "|" + (rep.days || []).join(",") + "|" + (e.start || "")] = true;
});
var fresh = evs.filter(function (ev) {
return !have[ev.text + "|" + ev.repeat.days.join(",") + "|" + (ev.start || "")];
});
/* 旧版留下的「本周单次上课待办」：非循环 + 带日程标签 + 课名在表里。
*不清掉的话，用户看到的是同一节课两条，只会认为又出了重复 bug。 */
var stale = exist.filter(function (e) {
if (e.repeat && e.repeat.type) return false;
if (e.done) return false;
if ((e.tags || []).indexOf("日程") < 0) return false;
return !!names[String(e.text || "").trim()];
});
var kill = stale.length ? Promise.all(stale.map(function (e) { return Store.deleteEvent(e.id); })) : Promise.resolve();
return kill.then(function () {
if (!fresh.length) {
wx.showToast({ title: "上课提醒已经生成过了", icon: "none" });
return;
}
return Promise.all(fresh.map(function (ev) { return Store.addEvent(ev); })).then(function (added) {
/* 1.2.0 深度穿透 S57（2026-10-29）：这里原本无条件 Gaming.addExp(expPerTask)。
*但「按课表生成上课提醒」是系统替用户批量派的活，用户没记任何东西，
*等级却自己涨了 15 点。经验的口径是「你主动记录才给」，课表导入属自动派生，
*不能算数；而且经验是累加器、不可重算，这种白送的分再也扣不回来。
*提示照给，分不给。 */
var tip = "已生成 " + added.length + " 条每周提醒";
if (stale.length) tip += "，清掉旧的 " + stale.length + " 条";
wx.showToast({ title: tip, icon: "none", duration: 2400 });
});
});
}).catch(function () {
wx.showToast({ title: "生成失败，稍后再试", icon: "none" });
});
},
/* ---------- 删除整张表 ---------- */
/* 1.1.2-P0：原来这里写的是「已生成的待办不受影响」，用户真机上就是「表都删了，
*待办里还挂着一整学期的课」。整表删除连带清掉它派生的待办，删之前要说清楚。 */
delSheet: function () {
var self = this;
var sch = this.data.schedule;
if (!sch) return;
wx.showModal({
title: "删除日程",
content: "「" + sch.name + "」整张表删除，它生成的上课提醒会一起清掉。确定？",
confirmText: "删除",
confirmColor: "#E2604C",
success: function (r) {
if (!r.confirm) return;
S.dropTodosOf(sch, null).then(function (res) {
return S.remove(sch.id).then(function () {
var rest = S.list();
self.setData({ sheets: rest.map(function (s) { return { id: s.id, name: s.name, mode: s.mode }; }) });
if (rest.length) self.selectSheet(rest[0].id);
else self.setData({ schedule: null, activeId: "", columns: [], freeDays: [], slots: [] });
wx.showToast({
title: res && res.n ? "已删除，清掉 " + res.n + " 条提醒" : "已删除",
icon: "none"
});
});
}).catch(function () {
wx.showToast({ title: "删除没保存成功，请重试", icon: "none" });
});
}
});
},
stopBubble: function () {}
});

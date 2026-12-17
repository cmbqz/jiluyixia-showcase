/* 记账页（S3 / FR-3 · 2026-10-04 简洁版改版）：
首页只留：记账总板块 + 预算总板块 + 四按钮（记账/快速记账/预算/设置）+ 今日记账卡；
流水明细、预算设置、分类管理收进子视图（页内 view 切换，带右滑入场），
快速记账为半屏弹层。原快记/表单/预算/自定义分类/流水/编辑/标签/账户能力全部保留。
*/
var app = getApp();
var CONFIG = app.globalData.config;
var Store = require("../../utils/store.js");
var Share = require("../../utils/share.js");
var Parser = require("../../utils/parser.js");
var AIParser = require("../../utils/aiparse.js");   /* S3-AI：AI 优先解析，失败静默回落 Parser */
var Gaming = require("../../utils/gaming.js");
var CatIcon = require("../../utils/caticon.js");   /* 分类图标（Lucide）：emoji/老数据统一换算成 ic 类名 */
var S = require("../../utils/savinglib.js");       /* 1.1.1-F3：攒钱罐联动（从罐出 / 存进罐） */
var Acc = require("../../utils/accountlib.js");    /* 1.1.2-P2：账户与期初的唯一实现，与「我的」资产卡共用 */
var IconSkin = require("../../utils/iconskin.js");   /* 图标皮肤：彩绘/线稿，靠根节点 class 切换 */
var Theme = require("../../utils/theme.js");
function pad(n) { return n < 10 ? "0" + n : "" + n; }
/* 1.1.2 体检（用户「输入还是发现那么多问题」）：手工填金额原来是裸 parseFloat，
「1,000」→ 记成 1 元（千分位被当成数字结束）
「28.999」→ 原样存三位小数（记账只到分，汇总、预算、导出全跟着飘）
「 28 」「２８」则靠 parseFloat 的宽容侥幸通过
统一在这里收口：全角转半角、去掉千分位与空格、四舍五入到分。 */
function parseAmount(v) {
var s = String(v == null ? "" : v)
.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
.replace(/[，,、\s]/g, "");
var n = parseFloat(s);
if (!isFinite(n)) return NaN;
return Math.round(n * 100) / 100;
}
var AMOUNT_MAX = 99999999;   /* 一亿以上基本是误输（多打几个零），拦一下别写进账本 */
/* 1.1.2 体检第四轮：改口句（「午饭改成35」「记错了不是30是25」）是**修改已有账目**的意思，
解析器按设计拒绝硬猜（W19-R 定过规则），但页面原来只回一句「没有需要记录的内容」，
用户会以为程序没听懂。这里识别出来，直接指到账单编辑。 */
var CORRECT_HINT = /改(?:成|为)\s*[¥￥\d一二三四五六七八九十]|记错|说错|不对[，,]?\s*(?:是|应该)/;
/* 金额展示：整数不带小数点，非整数保留两位（与攒钱页 fmt 同口径） */
function money(n) {
var v = Math.round((Number(n) || 0) * 100) / 100;
return v % 1 === 0 ? String(v) : v.toFixed(2);
}
function monthRange(now) {
var y = now.getFullYear(), m = now.getMonth();
return {
fromDate: y + "-" + pad(m + 1) + "-01",
toDate: y + "-" + pad(m + 1) + "-31"
};
}
/* 方案A（W-9 改版）：视图月份元信息（标签 + 日期范围展示） */
function monthMeta(y, m) {
return {
y: y, m: m,
label: y + "年" + (m + 1) + "月",
range: (m + 1) + "月1日 - " + (m + 1) + "月" + new Date(y, m + 1, 0).getDate() + "日"
};
}
/* W3③（图标美化方案 i，用户确认）：分类专属色渐变容器——8 色轮转，
emoji 装进彩底圆角容器，机型间观感一致、零包体成本 */
function tintOf(i) { return "tint-" + ((i % 8) + 1); }
var TYPE_META = {
expense: { label: "支出", cls: "t-expense" },
income:  { label: "收入", cls: "t-income" },
todo:    { label: "待办", cls: "t-todo" },
note:    { label: "备忘", cls: "t-note" },
habit:   { label: "打卡", cls: "t-habit" }
};
/* A12（改版2）：系统自动标签全集（parser 写入）——条目行不展示（防噪），筛选 chips 仍全量 */
var SYSTEM_TAGS = {
"每天": 1, "每周": 1, "每月": 1, "有时间": 1, "涉及金额": 1,
"收入": 1, "支出": 1, "打卡": 1, "补记": 1
};
/* 自定义分类的图标（2026-10-26 换 Lucide 细线，全站统一）：
候选池和换算逻辑都在 utils/caticon.js（CatIcon.GROUPS），这里不再单独维护一份。 */
/* 资金账户图标：原来四个账户共用同一张蓝卡，「微信/支付宝/现金/银行卡」长得一模一样。
现在按账户名匹配 —— 认得出来就给专属图标 + 专属浅色底，认不出来退回通用钱包。 */
var ACCT_RULES = [
{ re: /微信|零钱|wechat|weixin/i,        ic: "ic-wx",     tint: "tint-wx" },
{ re: /支付宝|余额宝|alipay/i,           ic: "ic-alipay", tint: "tint-pay" },  { re: /现金|钱包|cash/i,                 ic: "ic-cash",   tint: "tint-cash" },
/* 信用卡要排在「银行卡」前面，否则「招商信用卡」会被 /卡/ 抢去变成银行建筑 */
{ re: /信用|花呗|白条|credit/i,          ic: "ic-card",   tint: "tint-bank" },
{ re: /银行|储蓄|卡|bank/i,              ic: "ic-bank",   tint: "tint-bank" }
];
function acctMeta(name) {
var n = String(name || "");
for (var i = 0; i < ACCT_RULES.length; i++) {
if (ACCT_RULES[i].re.test(n)) return { ic: ACCT_RULES[i].ic, tint: ACCT_RULES[i].tint };
}
return { ic: "ic-acct", tint: "tint-bank" };
}
/* W6（对标小小账本 11 图改版）：明细升级为默认页（home），独立 detail 子视图取消；
资产 Tab 直达真资产（accounts），设置中心收进星空头卡 ⚙️。 */
var LEDGER_VIEWS = ["home", "form", "budget", "settings", "cats", "accounts"];
/* 深链筛选（1.1.2-P1）：统计页点「餐饮」、日历点某天，落到记账页得真的只剩那几条。
原来 onLoad 只认 acc，其余参数静默丢弃——点了没反应，用户以为没做这个功能。
这里只认严格格式，脏参数一律当没传，绝不让拼错的链接把整页筛空。 */
var DL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function dlTextOf(dl) {
var p = [];
if (!dl) return "";
if (dl.type === "expense") p.push("只看支出");
else if (dl.type === "income") p.push("只看收入");
if (dl.cat) p.push("分类「" + dl.cat + "」");
if (dl.date) p.push(dl.date.slice(5).replace("-", " 月 ") + " 日");
if (dl.from && dl.to) p.push(dl.from.slice(5).replace("-", "/") + " ~ " + dl.to.slice(5).replace("-", "/"));
else if (dl.from) p.push(dl.from.slice(5).replace("-", "/") + " 起");
else if (dl.to) p.push("截至 " + dl.to.slice(5).replace("-", "/"));
return p.join(" · ");
}
Page({
data: {
themeClass: Theme.pageClass(),
iconSkin: "",                   // 图标皮肤作用域 class（line 时由 iconskin 给出 sk-line）
view: "home",                  // home（=明细默认页）| form | budget | settings | cats | accounts（页内子视图）
typeFilter: "",                // W6：明细侧别筛选 "" = 全部 | expense | income
quickOpen: false,              // 快速记账半屏弹层
kbh: 0,                        // 键盘高度（C-01：弹层要抬到键盘之上）
sheetTab: "quick",             // W3①：弹层内双 Tab（quick=一句话 | manual=手动宫格），不跳页
undoN: 0,                      // W3/P3-6：入库后撤销横幅（笔数，0=隐藏）
input: "",
previews: [],                  // 快记解析预览
expenseCats: CONFIG.categories.expense,
incomeCats: CONFIG.categories.income,
form: { type: "expense", catKey: "food", amount: "", note: "", fromSaving: "", toSaving: "" },
month: { income: 0, expense: 0, balance: 0, budget: 0, pct: 0, budgetLeft: 0, label: "" },
/* 方案A（W-9）：星空头卡 + 可切月 + 预算环 + 按日分组全月流水 */
viewMonth: { y: 0, m: 0, label: "", range: "" },
ringStyle: "background: rgba(20,83,45,.12);",
canPrev: true, canNext: true,
/* 月份选择弹层（对标参考8：年列 + 月格，有账单的月份高亮） */
mpOpen: false, mpYears: [], mpYear: 0, mpMonths: [],
/* 资产账户（对标参考1：净资产头 + 各账户余额，点账户→流水筛选） */
acctRows: [], netTotal: 0,
budgetInput: "",
budgetRows: [],                // 分类预算行：{key,name,icon,value,spentStr,pct,hasBudget,over}
customCats: [],                // 自定义支出分类
incomeCustom: [],              // 自定义收入分类
customTab: "expense",          // 自定义分类当前侧
customList: [],                // 当前侧自定义分类
customRows: [],                // W3②：分类管理列表行（含本月笔数 + 图标彩底 tint）
newCatName: "",
newCatIcon: "",                // 新分类选中 emoji（空=默认）
catIcons: CatIcon.GROUPS[0].list,
catIconGroups: CatIcon.GROUPS,     // 分类图标分组页签（10 组 × 8 个）
catIconTab: CatIcon.GROUPS[0].key,
groups: [],                    // 账单按日分组（首页流水与明细共用）
editBill: null,                // 账单编辑弹层状态
/* A6（改版2）：账户 chips（"" = 不指定，不写 account 字段） */
accountList: [], activeAccount: "",
/* 1.1.1-F3：攒钱罐选择器（含各罐已攒金额）；两家（表单 / 编辑弹层）共用同一份数据 */
savingOpts: [], savingHint: "", editSavingHint: "",
accFilter: "",                /* 「我的·长按账户→看流水」带来的账户筛选（detail 视图生效） */
dlBar: "",                    /* 深链筛选的条件说明（分类/单日/账期），空 = 无深链筛选 */
/* A12：标签筛选 chips + 生效中标签 */
tagChips: [], activeTag: ""
},
/* 深链入口（1.1.2-P1）：acc 账户 / view 子视图 / cat 分类 / date 单日 / from-to 账期。
统计页、日历页、我的页都从这儿落进来，所以参数要能组合——
「3 月餐饮」= cat + from + to，「日历点 10/12」= date。 */
onLoad: function (o) {
var now = new Date();
this._vy = now.getFullYear();
this._vm = now.getMonth();
if (!o) return;
var patch = {};
if (o.acc) patch.accFilter = decodeURIComponent(o.acc);
if (o.view && LEDGER_VIEWS.indexOf(o.view) >= 0) patch.view = o.view;
var dl = { cat: "", date: "", from: "", to: "", type: "" };
if (o.cat) dl.cat = decodeURIComponent(o.cat);
if (o.date && DL_DATE_RE.test(o.date)) dl.date = o.date;
if (o.from && DL_DATE_RE.test(o.from)) dl.from = o.from;
if (o.to && DL_DATE_RE.test(o.to)) dl.to = o.to;
/* 1.1.2：只看支出 / 只看收入。「我的」四格里点「本月支出」进来，
要看的是支出的每一笔，不是收支混排——混排等于没筛。 */
if (o.type === "expense" || o.type === "income") dl.type = o.type;
/* 视图月跟随深链：从「3 月分类构成」进来还停在 10 月，看着像筛错了 */
var anchor = dl.date || dl.from;
if (anchor) {
this._vy = parseInt(anchor.slice(0, 4), 10);
this._vm = parseInt(anchor.slice(5, 7), 10) - 1;
}
var text = dlTextOf(dl);
if (text) {
this._dl = dl;
patch.dlBar = text;
}
if (Object.keys(patch).length) this.setData(patch);
},
/* v1.0.1：分享入口——转发给朋友 + 朋友圈，path 落本页 */
onShareAppMessage: function () { return Share.message("ledger"); },
onShareTimeline: function () { return Share.timeline("ledger"); },
onShow: function () {
Theme.apply(this);
this.setData({ iconSkin: IconSkin.pageClass() });   // 图库切了皮肤，回到本页要重新挂 class
if (wx.showShareMenu) wx.showShareMenu({ menus: ["shareAppMessage", "shareTimeline"] });   /* 自查意见 P2-1：朋友圈菜单声明与晨记页对齐 */
/* 2026-10-30 真机 V1.1 C-01：快速记账弹层是 position:fixed，键盘弹起时页面被顶上去、
弹层自己不动，于是底部分类区正好压在键盘下面，必须收起键盘才能点。
这里记下键盘高度，把弹层整体抬到键盘之上（见 wxml 的 mask style）。
监听器只在页面存活期间挂，onUnload 摘掉，避免重复注册。 */
var self = this;
if (wx.onKeyboardHeightChange && !this._kbBound) {
this._kbBound = true;
wx.onKeyboardHeightChange(function (res) {
var h = (res && res.height) || 0;
/* 高度取整再比较：同一次弹起会连发多个近似值，不比较会白 setData 十几次 */
if (Math.abs((self.data.kbh || 0) - h) < 2) return;
self.setData({ kbh: h });
});
}
/* A6：账户 chips——默认四账户，记住上次使用（lastAccount） */
this.setData({
accountList: Store.accountsOf(),
activeAccount: Store.getSetting("lastAccount", "") || ""
});
this.registerCustomCats();   /* 自定义分类接入 AI 快记（parser 关键词） */
this.refresh();
},
/* ---------- 视图切换（首页 ⇄ 子页，学「设置 → 分类」的点进去模式） ----------
W3b（自查观察项）：白名单校验——data-view 拼错时静默忽略，不再 setData 出空白页 */
goView: function (e) {
var v = e && e.currentTarget && e.currentTarget.dataset.view;
if (!v || LEDGER_VIEWS.indexOf(v) < 0) return;
this.setData({ view: v });
},
backHome: function () { this.setData({ view: "home" }); },
goCalendar: function () { wx.navigateTo({ url: "/pages/calendar/calendar" }); },
/* 1.1.2 入口修复：攒钱罐原来只有「我的」页一个入口且要已有目标才显示，
记账页这排（全部/支出/收入/攒钱罐/日历）是最自然的第二入口。 */
goSaving: function () { wx.navigateTo({ url: "/pages/saving/saving" }); },
goStats: function () { wx.navigateTo({ url: "/pages/stats/stats" }); },
/* W3②：设置中心网格入口（回收站 / 备份恢复跳对应页） */
goTrash: function () { wx.navigateTo({ url: "/pages/trash/trash" }); },
goProfile: function () { wx.navigateTo({ url: "/pages/profile/profile" }); },
onQuickOpen: function () { this.setData({ quickOpen: true, previews: [], sheetTab: "quick", undoN: 0 }); },
onQuickClose: function () {
/* kbh 一起归零：不收回去的话，下次打开弹层会先被上一次的键盘高度顶上去 */
this.setData({ quickOpen: false, previews: [], kbh: 0 });
},
onUnload: function () {
/* C-01 的键盘监听是全局的，页面走了必须摘掉，否则重复注册、且回调里 setData 会告警 */
if (this._kbBound && wx.offKeyboardHeightChange) {
try { wx.offKeyboardHeightChange(); } catch (e) {}
this._kbBound = false;
}
},
/* W3①：弹层内「快记 | 手动」双 Tab 切换（手动不再跳转表单页） */
onSheetTab: function (e) { this.setData({ sheetTab: e.currentTarget.dataset.t === "manual" ? "manual" : "quick" }); },
/* W-6（真机反馈）：空 catchtap="" 在真机上不拦截冒泡，弹层内点击会穿透遮罩触发关闭。
改用实名空处理器拦冒泡（ledger 两处弹层 + tasks 弹层同源修法） */
noop: function () { },
/* 记一笔宫格末格「＋添加」→ 跳设置中心的分类管理（对应侧） */
onFormAddCat: function () {
var side = this.data.form.type === "income" ? "income" : "expense";
this.setData({
view: "cats", customTab: side,
customList: side === "income" ? this.data.incomeCustom : this.data.customCats
});
},
/* 自定义分类注册为 parser 关键词：说「咖啡 30」自动归「咖啡」（仅本地解析回落路径，幂等） */
registerCustomCats: function () {
this._regCats = this._regCats || {};
var custom = Store.getSetting("customCats", { expense: [], income: [] });
var sides = ["expense", "income"];
for (var s = 0; s < sides.length; s++) {
var list = custom[sides[s]] || [];
for (var i = 0; i < list.length; i++) {
var name = list[i].name;
if (name && !this._regCats[name]) {
Parser.registerCategory(name, [name]);
this._regCats[name] = 1;
}
}
}
},
/* A6：切换记账账户（记忆偏好；"" = 不指定） */
onAccountChip: function (e) {
var a = e.currentTarget.dataset.a || "";
this.setData({ activeAccount: a });
if (a) Store.setSetting("lastAccount", a);
},
/* 账户/标签筛选清除（首页筛选条）：恢复全量 */
/* 清除筛选：账户 / 标签 / 侧别 / 深链条件一起清——用户点「✕ 清除」是想要全部流水，
只清一半等于怎么点都还在筛，比不给入口更难受 */
onAccFilterClear: function () {
this._dl = null;
this.setData({ accFilter: "", activeTag: "", typeFilter: "", dlBar: "" });
this.refresh();
},
/* W6：侧别筛选 chip（全部/支出/收入，对标参考图筛选行） */
onTypeChip: function (e) {
var t = e.currentTarget.dataset.tf || "";
this.setData({ typeFilter: this.data.typeFilter === t ? "" : t });
this.refresh();
},
/* A12：标签筛选 chip（再点取消） */
onTagChip: function (e) {
var t = e.currentTarget.dataset.t || "";
this.setData({ activeTag: this.data.activeTag === t ? "" : t });
this.refresh();
},
/* ---------- 方案A（W-9）：月份切换 + 月份选择弹层 ---------- */
onMonthPrev: function () { this._stepMonth(-1); },
onMonthNext: function () { this._stepMonth(1); },
_stepMonth: function (d) {
var m = this._vm + d, y = this._vy;
if (m < 0) { m = 11; y--; } else if (m > 11) { m = 0; y++; }
var now = new Date();
var rel = (y - now.getFullYear()) * 12 + (m - now.getMonth());
/* 取数窗口 = 当前月 -12 ~ +1（store 分月桶），边界外如实拦截 */
if (rel < -12 || rel > 1) { wx.showToast({ title: "只能查看近 12 个月至下月", icon: "none" }); return; }
this._vy = y; this._vm = m;
this.refresh();
},
onMonthPickerOpen: function () {
var now = new Date();
this._mpYear = this._vy;
this.setData({
mpOpen: true,
mpYears: [now.getFullYear() + 1, now.getFullYear(), now.getFullYear() - 1, now.getFullYear() - 2],
mpYear: this._mpYear
});
this._buildMpMonths();
},
_buildMpMonths: function () {
var now = new Date();
var has = this._monthHas || {};
var months = [];
for (var i = 1; i <= 12; i++) {
var rel = (this._mpYear - now.getFullYear()) * 12 + (i - 1 - now.getMonth());
months.push({
m: i,
has: !!has[this._mpYear + "-" + pad(i)],
on: this._mpYear === this._vy && (i - 1) === this._vm,
off: rel < -12 || rel > 1
});
}
this.setData({ mpMonths: months });
},
onMpYear: function (e) {
this._mpYear = parseInt(e.currentTarget.dataset.y, 10);
this.setData({ mpYear: this._mpYear });
this._buildMpMonths();
},
onMpMonth: function (e) {
if (e.currentTarget.dataset.off) { wx.showToast({ title: "该月不在可查范围", icon: "none" }); return; }
this._vy = this._mpYear;
this._vm = parseInt(e.currentTarget.dataset.m, 10) - 1;
this.setData({ mpOpen: false });
this.refresh();
},
onMpClose: function () { this.setData({ mpOpen: false }); },
/* 资产账户 → 点账户看该账户流水（复用 accFilter 桥，W6：明细即默认页） */
onAccTap: function (e) {
var name = e.currentTarget.dataset.name || "";
if (!name) return;
this.setData({ accFilter: name });
this.refresh();
},
/* W3/P2-2(a)（用户确认）：视图非当月时，新账默认落「所选月」（日号 = min(今天, 月末)），
返回 {date, ts, label}；当月视图返回 null = 记今天（store 缺省口径不变） */
_viewDatePatch: function () {
var now = new Date();
if (this._vy === now.getFullYear() && this._vm === now.getMonth()) return null;
var last = new Date(this._vy, this._vm + 1, 0).getDate();
var d = Math.min(now.getDate(), last);
return {
date: this._vy + "-" + pad(this._vm + 1) + "-" + pad(d),
ts: new Date(this._vy, this._vm, d, 12, 0, 0).getTime(),
label: (this._vm + 1) + "月" + d + "日"
};
},
/* W3/P3-6（用户视角报告）：入库后可撤销——横幅 8 秒自动消失 */
_showUndo: function (ids) {
var self = this;
this._undoIds = ids;
this.setData({ undoN: ids.length });
if (this._undoTimer) clearTimeout(this._undoTimer);
this._undoTimer = setTimeout(function () {
if (self._undoIds === ids) self.setData({ undoN: 0 });
}, 8000);
},
onUndo: function () {
var self = this;
var ids = this._undoIds || [];
if (!ids.length) { this.setData({ undoN: 0 }); return; }
Promise.all(ids.map(function (id) { return Store.deleteEvent(id); })).then(function () {
self._undoIds = [];
self.setData({ undoN: 0 });
self.refresh();
wx.showToast({ title: "已撤销", icon: "none" });
});
},
/* W3②/P3-3（用户视角报告）：资产页直接管理账户。
1.1.2-P2（用户 10-28）：账户的增删改查与弹窗流程全部收进 utils/accountlib，
本页与「我的 → 资产卡」调同一批函数——用户要的是「两个页面都能改、数据统一」，
不是砍掉一处入口。 */
_reloadAccounts: function () {
this.setData({ accountList: Store.accountsOf() });
this.refresh();
},
/* 点账户 = 改当前余额（与「我的」页同一手势、同一弹窗） */
onAccTap: function (e) {
var self = this;
var name = e.currentTarget.dataset.name;
if (!name) return;
Acc.promptBalance(name, { events: this._accEvents }, function () { self._reloadAccounts(); });
},
/* 长按账户 = 五项菜单（改余额 / 设期初 / 看流水 / 改名 / 删除） */
onAccLongpress: function (e) {
var self = this;
var name = e.currentTarget.dataset.name;
if (!name) return;
Acc.menu(name, {
events: this._accEvents,
/* 本页自己就是流水页：就地筛，不再 navigateTo 一层 */
onFlow: function (n) { self.setData({ accFilter: n }); self.refresh(); }
}, function () { self._reloadAccounts(); });
},
onAccAdd: function () {
var self = this;
Acc.promptAdd(function () { self._reloadAccounts(); });
},
refresh: function () {
var self = this;
var now = new Date();
var meta = monthMeta(this._vy, this._vm);   /* 方案A：取数跟随视图月份 */
var range = {
fromDate: meta.y + "-" + pad(meta.m + 1) + "-01",
toDate: meta.y + "-" + pad(meta.m + 1) + "-31"
};
var rel = (meta.y - now.getFullYear()) * 12 + (meta.m - now.getMonth());
var budget = Store.getSetting("budget", null) ||
{ monthly: CONFIG.defaultMonthlyBudget, byCategory: {} };
var custom = Store.getSetting("customCats", { expense: [], income: [] });
var expenseCats = CONFIG.categories.expense.concat(custom.expense).map(function (c, i) {
return { key: c.key, name: c.name, icon: c.icon, ic: CatIcon.icOf(c), tint: c.tint || tintOf(i) };
});
var incomeCats = CONFIG.categories.income.concat(custom.income).map(function (c, i) {
return { key: c.key, name: c.name, icon: c.icon, ic: CatIcon.icOf(c), tint: c.tint || tintOf(i) };
});
Promise.all([
Store.sumAmount({ type: "expense", fromDate: range.fromDate, toDate: range.toDate }),
Store.sumAmount({ type: "income", fromDate: range.fromDate, toDate: range.toDate }),
Store.listEvents()
]).then(function (r) {
var expense = Math.round(r[0] * 100) / 100;
var income = Math.round(r[1] * 100) / 100;
/* 1.1.1-F3：全量账目缓存——攒钱罐的 saved 由流水派生，算余额要能查 evId 是否还在 */
self._events = r[2];
/* 1.1.1-F3：罐 id → 名字，账单行要标「· 攒钱罐」。
放在这里（setData 之前）是因为下面构建 groups 时就要用 */
var savingOpts = S.depositOptions(r[2]);
var svName = {};
savingOpts.forEach(function (o) { svName[o.id] = o.name; });
/* 账单按日分组（收支一起），最多展示 60 条；同时建 id→事件映射供编辑用 */
var moneyEvents = r[2].filter(function (e) {
return (e.type === "expense" || e.type === "income") && typeof e.amount === "number";
});
self._accEvents = moneyEvents;   /* 改余额要拿同一批流水反推期初，不再重读一遍 */
var billMap = {};
moneyEvents.forEach(function (e) { billMap[e.id] = e; });
self._billMap = billMap;
/* W3/P1-1（用户视角报告）：流水/预算花费收敛到「视图月份」——此前 listEvents 全量
未按月过滤，切月后头卡与列表两套口径（头卡按月、列表=最近60笔全量） */
var viewYM = meta.y + "-" + pad(meta.m + 1);
var monthEvents = moneyEvents.filter(function (e) { return (e.date || "").slice(0, 7) === viewYM; });
/* 1.1.2-P1 深链筛选：账期（from/to）可能跨月，基底要从「视图月」换成「账期内」，
否则从「近 6 月」点进来看不到前几个月。分类与单日在这层之上再筛。 */
var dl = self._dl || {};
var baseEvents = monthEvents;
if (dl.from || dl.to) {
baseEvents = moneyEvents.filter(function (e) {
var d = e.date || "";
if (dl.from && d < dl.from) return false;
if (dl.to && d > dl.to) return false;
return true;
});
}
/* 分类名 → 图标 / 彩底 tint（首页流水 / 预算行 / 资产行用；含自定义分类） */
var catIcon = {}, catTint = {}, catIc = {};
expenseCats.concat(incomeCats).forEach(function (c) {
catIcon[c.name] = c.icon;
catIc[c.name] = CatIcon.icOf(c);
catTint[c.name] = c.tint || "tint-8";
});
/* 方案A：月份有无账单（月份选择弹层高亮用） */
var monthHas = {};
moneyEvents.forEach(function (e) { monthHas[e.date.slice(0, 7)] = 1; });
self._monthHas = monthHas;
/* A12：聚合标签筛选 chips（系统 + 用户同池，保证自动标签可筛）。
脏标签防护（版本 D）：餐次标签仅当账单分类确为「餐饮」时才进筛选列表——
「早上打车」误挂的「餐次:早餐」历史脏数据不再可筛（解析端已停止产出） */
var tagSeen = {};
moneyEvents.forEach(function (e) {
(e.tags || []).forEach(function (t) {
if (!t) return;
if (t.indexOf("餐次:") === 0 && e.category !== "餐饮") return;
tagSeen[t] = true;
});
});
var tagChips = Object.keys(tagSeen);
/* A12：生效标签筛选（再点取消）；循环任务实例不在账单流，天然不参与。
账户筛选（accFilter，来自「我的」看流水入口 / 资产页点账户）与标签筛选取交集。
W3/P1-1：基底改为 monthEvents（视图月内），60 条上限=本月内取 60 条 */
var activeTag = self.data.activeTag;
var accF = self.data.accFilter;
var tf = self.data.typeFilter;   /* W6：侧别筛选 */
var shown = baseEvents.filter(function (e) {
if (tf && e.type !== tf) return false;
if (activeTag && (e.tags || []).indexOf(activeTag) < 0) return false;
if (accF && e.account !== accF) return false;
/* 深链：分类 / 单日。账期已在 baseEvents 那里筛过 */
if (dl.cat && e.category !== dl.cat) return false;
if (dl.date && e.date !== dl.date) return false;
if (dl.type && e.type !== dl.type) return false;
return true;
});
var bills = shown.slice(0, 60);
var gmap = {}, groups = [];
bills.forEach(function (e) {
if (!gmap[e.date]) {
var dparts = e.date.split("-");
var wd = new Date(parseInt(dparts[0], 10), parseInt(dparts[1], 10) - 1, parseInt(dparts[2], 10)).getDay();
gmap[e.date] = {
date: e.date,
label: e.date.slice(5).replace("-", "/") + " 周" + "日一二三四五六".charAt(wd),
exp: 0, inc: 0, daySum: 0, items: []
};
groups.push(gmap[e.date]);
}
/* 1.1.2 编译体检：副标题原来在 WXML 里用「嵌套三元 + 字符串拼接」现算，
新版 Summer 编译器对模板内复杂表达式更敏感，一律挪到 JS 拼好。
「分类」只在它不等于账目名时出现（备注留空时 text 会回落成分类名）。 */
var uCat = (e.category && e.category !== (e.text || e.raw)) ? e.category : "";
var uAcc = e.account || "";
var uSv = svName[e.fromSaving] || svName[e.toSaving] || "";
var uTags = (e.tags || []).filter(function (t) { return !SYSTEM_TAGS[t]; });
var subParts = [];
if (uCat) subParts.push(uCat);
if (uAcc) subParts.push(uAcc);
if (uSv) subParts.push("攒钱罐");
gmap[e.date].items.push({
id: e.id, type: e.type,
icon: catIcon[e.category] || "🧾",
ic: catIc[e.category] || CatIcon.icOf({ name: e.category }),
tint: catTint[e.category] || "tint-8",
text: e.text || e.raw || "未命名",
category: e.category || "未分类",
subLine: (subParts.length || uTags.length) ? subParts.join(" · ") : "",
account: uAcc,                                                    /* A6：账户展示 */
/* 1.1.1-F3：这笔账挂在哪个罐上（指标「· 攒钱罐」，名字留给详情用） */
savingName: uSv,
tags: uTags,                                                      /* A12：只展示用户标签 */
amount: e.amount,
amountStr: (e.type === "income" ? "+" : "-") + e.amount
});
if (e.type === "income") { gmap[e.date].inc += e.amount; gmap[e.date].daySum += e.amount; }
else { gmap[e.date].exp += e.amount; gmap[e.date].daySum -= e.amount; }
});
groups.forEach(function (g) {
g.daySumStr = (g.daySum >= 0 ? "+" : "") + (Math.round(g.daySum * 100) / 100);
g.expStr = g.exp > 0 ? "支 " + (Math.round(g.exp * 100) / 100) : "";
g.incStr = g.inc > 0 ? (g.expStr ? " · " : "") + "收 " + (Math.round(g.inc * 100) / 100) : "";
});
/* 分类预算行（预算子视图）：视图月分类实际花费 + 笔数 + 超支红/剩余蓝 + 副文案（对标参考4/9） */
var spentMap = {}, spentCnt = {}, incCnt = {};
monthEvents.forEach(function (e) {
var k = e.category || "其他";
if (e.type === "expense") {
spentMap[k] = (spentMap[k] || 0) + e.amount;
spentCnt[k] = (spentCnt[k] || 0) + 1;
} else {
incCnt[k] = (incCnt[k] || 0) + 1;
}
});
var budgetRows = expenseCats.map(function (c) {
var v = budget.byCategory[c.key] || 0;
var spent = Math.round((spentMap[c.name] || 0) * 100) / 100;
var cnt = spentCnt[c.name] || 0;
var stateStr = "", stateCls = "";
if (v > 0 && spent > v) {
stateStr = "超支 " + (Math.round((spent - v) * 100) / 100) + " 元";
stateCls = "st-over";
} else if (v > 0) {
stateStr = "剩余 " + (Math.round((v - spent) * 100) / 100) + " 元";
stateCls = "st-ok";
}
var subline = v > 0
? "预算 " + v + " 元，已支出 " + cnt + " 笔共 " + spent + " 元"
: (cnt > 0 ? "未设预算，已支出 " + cnt + " 笔共 " + spent + " 元" : "未设预算");
return {
key: c.key, name: c.name, icon: c.icon, ic: CatIcon.icOf(c), tint: c.tint || "tint-8",
value: v > 0 ? String(v) : "",
spentStr: "¥" + spent,
pct: v > 0 ? Math.min(100, Math.round(spent * 100 / v)) : 0,
hasBudget: v > 0, over: v > 0 && spent > v,
stateStr: stateStr, stateCls: stateCls, subline: subline
};
});
/* 资产账户（对标参考1）：净资产 + 各账户余额。
1.1.2-P2（用户 10-28）：余额口径收归 utils/accountlib.balances，
与「我的 → 资产卡」是同一个函数。此前这里是第二份手写实现，
靠一句"口径与 profile.loadAssets 统一"的注释维系——靠注释的统一迟早分叉。 */
var balMap = Acc.balances(moneyEvents);
var net = 0;
var acctRows = (self.data.accountList || []).map(function (name) {
var b = Math.round((balMap[name] || 0) * 100) / 100;
net += b;
var am = acctMeta(name);
return { name: name, balStr: (b > 0 ? "+" : "") + b, isCur: name === self.data.activeAccount, ic: am.ic, tint: am.tint };
});
/* W3②：分类管理列表行（自定义分类 + 视图月笔数 + tint） */
var customRows = (self.data.customTab === "income" ? custom.income : custom.expense).map(function (c, i) {
var cnt = self.data.customTab === "income" ? (incCnt[c.name] || 0) : (spentCnt[c.name] || 0);
return { key: c.key, name: c.name, icon: c.icon, ic: CatIcon.icOf(c), cnt: cnt, tint: c.tint || tintOf(i) };
});
/* 预算剩余环（conic-gradient，与统计页环形图同技法） */
var pct = budget.monthly > 0 ? Math.min(100, Math.round(expense * 100 / budget.monthly)) : 0;
var ringStyle = budget.monthly > 0
? "background: conic-gradient(#F0A93C 0 " + pct + "%, rgba(20,83,45,.14) " + pct + "% 100%);"
: "background: rgba(255,255,255,.22);";
self.setData({
expenseCats: expenseCats,
incomeCats: incomeCats,
customCats: custom.expense,
incomeCustom: custom.income,
customList: self.data.customTab === "income" ? custom.income : custom.expense,
month: {
income: income, expense: expense,
balance: Math.round((income - expense) * 100) / 100,
budget: budget.monthly,
pct: pct,
budgetLeft: Math.max(0, Math.round((budget.monthly - expense) * 100) / 100),
label: (meta.m + 1) + "月"
},
viewMonth: meta,
ringStyle: ringStyle,
canPrev: rel > -12,
canNext: rel < 1,
budgetInput: String(budget.monthly),
budgetRows: budgetRows,
groups: groups,
tagChips: tagChips,
activeTag: activeTag,
customRows: customRows,
acctRows: acctRows,
netTotal: Math.round(net * 100) / 100,
/* 1.1.1-F3：罐子列表含已达成（达成后仍可继续存），未达成才能选「从罐出」 */
savingOpts: savingOpts
});
});
},
/* ---------- 快速记账半屏弹层：一句话解析 ---------- */
onInput: function (e) { this.setData({ input: e.detail.value }); },
/* 回车 = 直接入库（不经过预览，用户反馈减少步骤） */
onQuickAdd: function () {
var self = this;
var text = String(this.data.input || "").trim();
if (!text) { wx.showToast({ title: "先说点什么", icon: "none" }); return; }
if (CORRECT_HINT.test(text)) { wx.showToast({ title: "改账请点开那笔账单编辑", icon: "none", duration: 2600 }); return; }
AIParser.parseMulti(text).then(function (evs) {
if (!evs.length) {
var chat = AIParser.lastReply();
wx.showToast({ title: chat || "没有需要记录的内容", icon: "none", duration: chat ? 2600 : 1500 });
return;
}
return Promise.all(evs.map(function (ev) {
/* A6：记账类带当前账户（不选则不写该字段）；待办/备忘不带 */
if ((ev.type === "expense" || ev.type === "income") && self.data.activeAccount) ev.account = self.data.activeAccount;
/* W3/P2-2(a)：非当月视图新账落所选月 */
var vp = self._viewDatePatch();
if (vp && (ev.type === "expense" || ev.type === "income")) { ev.date = vp.date; ev.ts = vp.ts; }
if (!ev.id) ev.id = "ev_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
return Store.addEvent(ev).then(function () { return ev.id; });
})).then(function (ids) {
var gain = CONFIG.gamification.expPerRecord * evs.length;
var g = Gaming.addExp(gain);
var rep = AIParser.lastReply();
/* A-F1（用户 10-29 确认）：没识别到金额仍降为笔记——既有口径不动，
但必须点明，否则用户以为账已经记上了，月底对账才发现钱没进账本。
首页早就有这句提示（home.js 的 noAmt），账本页这边补齐。 */
var noAmt = evs.every(function (e) { return e.type === "note"; })
? "（没看到金额，存成笔记了）" : "";
self.setData({ input: "", previews: [], quickOpen: false });
self.refresh();
self._showUndo(ids);
wx.showToast({
title: (rep ? rep + "（" + evs.length + " 笔）" : CONFIG.callout + "已记录 " + evs.length + " 笔，经验+" + gain + (g.leveledUp ? "，升级至 Lv." + g.level : "")) + noAmt,
icon: "none", duration: 2400
});
});
}).catch(function () { wx.showToast({ title: "解析失败，换个说法试试", icon: "none" }); });
},
/* 「解析」按钮 = 先预览再确认 */
onParse: function () {
var self = this;
var text = String(this.data.input || "").trim();
if (!text) { wx.showToast({ title: "先说点什么", icon: "none" }); return; }
if (CORRECT_HINT.test(text)) { wx.showToast({ title: "改账请点开那笔账单编辑", icon: "none", duration: 2600 }); return; }
AIParser.parseMulti(text).then(function (evs) {
if (!evs.length) { wx.showToast({ title: AIParser.lastReply() || "没有需要记录的内容", icon: "none" }); return; }
self.setData({
previews: evs.map(function (ev) {
var meta = TYPE_META[ev.type] || TYPE_META.note;
return {
type: ev.type, tagLabel: meta.label, tagCls: meta.cls,
text: ev.text || ev.raw,
amount: typeof ev.amount === "number" ? ev.amount : null,
category: ev.category || "",
due: ev.due || "",
ev: ev
};
})
});
}).catch(function () { wx.showToast({ title: "解析失败，换个说法试试", icon: "none" }); });
},
onPreviewCancel: function () { this.setData({ previews: [], input: "" }); },
onPreviewConfirm: function () {
var self = this;
var previews = this.data.previews;
if (!previews.length) return;
Promise.all(previews.map(function (p) {
var ev = p.ev;
if ((ev.type === "expense" || ev.type === "income") && self.data.activeAccount) ev.account = self.data.activeAccount;
/* W3/P2-2(a)：非当月视图新账落所选月 */
var vp = self._viewDatePatch();
if (vp && (ev.type === "expense" || ev.type === "income")) { ev.date = vp.date; ev.ts = vp.ts; }
if (!ev.id) ev.id = "ev_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
return Store.addEvent(ev).then(function () { return ev.id; });
})).then(function (ids) {
var expGain = CONFIG.gamification.expPerRecord * previews.length;
var g = Gaming.addExp(expGain);
var up = g.leveledUp ? "，升级至 Lv." + g.level : "";
self.setData({ previews: [], input: "", quickOpen: false });
self.refresh();
self._showUndo(ids);
wx.showToast({ title: CONFIG.callout + "已记录 " + previews.length + " 笔，经验+" + expGain + up, icon: "none", duration: 2200 });
release();
}).catch(function () { release(); wx.showToast({ title: "保存失败", icon: "none" }); });
},
/* ---------- 记一笔（表单子视图） ---------- */
onFormType: function (e) {
var t = e.currentTarget.dataset.type;
/* 1.1.1-F3：支出只能「从罐出」、收入只能「存进罐」，切侧时把对侧选择清掉，
否则会写出 expense + toSaving 这种半边关联，罐余额永远对不上 */
this.setData({
"form.type": t,
"form.catKey": t === "expense" ? "food" : "salary",
"form.fromSaving": "", "form.toSaving": "", savingHint: ""
});
},
onCatTap: function (e) { this.setData({ "form.catKey": e.currentTarget.dataset.key }); },
onAmountInput: function (e) { this.setData({ "form.amount": e.detail.value }); },
onNoteInput: function (e) { this.setData({ "form.note": e.detail.value }); },
/* ---------- 1.1.1-F3：攒钱罐联动（支出从罐出 / 收入存进罐） ----------
模型是「贴标签」不是「搬钱」：账照常记、余额照常算，
罐的 saved 由关联流水派生，统计口径、CSV、备份格式一律不动。 */
/* 罐内余额说明——选完罐显示在下方，免得选了个不知道还剩多少的罐 */
_svHintOf: function (id) {
if (!id) return "";
var opts = this.data.savingOpts || [];
for (var i = 0; i < opts.length; i++) {
var o = opts[i];
if (o.id !== id) continue;
return "「" + o.name + "」已攒 ¥" + money(o.saved) + " / ¥" + money(o.target) + (o.done ? "（已达成，还能继续存）" : "");
}
return "";
},
/* 选罐：k = "from"（这笔支出从哪个罐出）| "to"（这笔收入存进哪个罐）
表单与编辑弹层共用一个入口——按 editBill 是否存在分派，少一套重复逻辑 */
onSavingPick: function (e) {
var ds = e.currentTarget.dataset;
var k = ds.k === "to" ? "to" : "from";
var id = ds.id || "";
var hint = this._svHintOf(id);
if (this.data.editBill) {
var p = { editSavingHint: hint };
p[k === "to" ? "editBill.toSaving" : "editBill.fromSaving"] = id;
this.setData(p);
} else {
var q = { savingHint: hint };
q[k === "to" ? "form.toSaving" : "form.fromSaving"] = id;
this.setData(q);
}
},
/* 补罐流水（账目侧已经由 buildEvent 白名单带走 fromSaving/toSaving 字段）。
传 ev 而非 id：流水要记 evId 才能做「账目删了→额度自动回滚」的自愈。 */
_linkSaving: function (fromId, toId, ev, amount) {
if (!ev || !ev.id || (!fromId && !toId)) return Promise.resolve([]);
var jobs = [];
if (fromId) jobs.push(S.applyExpense(S.get(fromId), amount, ev.id, ev.text, ev.ts));
if (toId) jobs.push(S.applyIncome(S.get(toId), amount, ev.id, ev.text, ev.ts));
return Promise.all(jobs);
},
/* 表单保存：表单子视图（toHome=true 存完回首页）与 W3① 弹层手动 Tab（存完关弹层）共用 */
onFormSave: function () { this._saveForm(true); },
onSheetFormSave: function () { this._saveForm(false); },
_saveForm: function (toHome) {
var f = this.data.form;
var amount = parseAmount(f.amount);
if (!amount || amount <= 0) { wx.showToast({ title: "请输入正确金额", icon: "none" }); return; }
if (amount > AMOUNT_MAX) { wx.showToast({ title: "金额太大，是不是多打了个零", icon: "none", duration: 2600 }); return; }
/* W-bugfix(用户10-19)：防重锁——落库未完成前忽略再次点击 */
if (this._saving) return;
this._saving = true;
var self = this;
var release = function () { self._saving = false; };
var cats = f.type === "expense" ? this.data.expenseCats : this.data.incomeCats;
/* 兜底（2026-10-26 全量体检）：分类可能在表单打开后被删掉（自定义分类删除、
异常存储被复位），此时按 key 查不到，cat.name 会抛错——用户看到的是
"点保存没反应且不报错"。改为回落到第一个分类，账照样能记。 */
var cat = cats.filter(function (c) { return c.key === f.catKey; })[0] || cats[0] || { key: "", name: "其他" };
var ev = { type: f.type, text: f.note || cat.name, raw: f.note || cat.name, amount: amount, category: cat.name };
if (this.data.activeAccount) ev.account = this.data.activeAccount;   /* A6：不选则不写 */
/* 1.1.1-F3：罐关联——支出只能 from、收入只能 to（互斥由侧别决定），
缺省不写字段，旧账与旧备份零影响 */
var fromId = f.type === "expense" ? (f.fromSaving || "") : "";
var toId = f.type === "income" ? (f.toSaving || "") : "";
if (fromId) ev.fromSaving = fromId;
if (toId) ev.toSaving = toId;
/* 支出从罐出：不能超过罐内已攒（罐余额会被 clamp 到 0，但那样账实不符，直接拦） */
if (fromId) {
var fsv = S.get(fromId);
if (!fsv) { release(); wx.showToast({ title: "这个攒钱目标已被删除", icon: "none" }); return; }
var ck = S.checkSpend(fsv, amount, S.savedOf(fsv, S.indexEvents(this._events || [])));
if (!ck.ok) { release(); wx.showToast({ title: ck.msg, icon: "none", duration: 2400 }); return; }
}
/* W3/P2-2(a)：非当月视图新账落所选月 */
var vp = this._viewDatePatch();
if (vp) { ev.date = vp.date; ev.ts = vp.ts; }
Store.addEvent(ev).then(function (saved) {
/* 先补罐流水再收尾：罐余额是派生的，刷新前写完才不会闪一下旧进度 */
return self._linkSaving(fromId, toId, saved, amount).then(function () {
var g = Gaming.addExp(CONFIG.gamification.expPerRecord);
var blank = { type: f.type, catKey: f.catKey, amount: "", note: "", fromSaving: "", toSaving: "" };
if (toHome) self.setData({ form: blank, view: "home", savingHint: "" });
else self.setData({ form: blank, quickOpen: false, sheetTab: "quick", savingHint: "" });
self.refresh();
/* 达成提示：这笔账正好把罐存满 → 告诉用户，别让人自己翻攒钱页才发现。
不能用 self._events：refresh 是异步的，此时还是旧快照（不含刚写的这笔），
拿它去剔除 evId 会把刚补的 in 流水当成「失效」剔掉，永远判不达成 */
var toSv = toId ? S.get(toId) : null;
var idx2 = S.indexEvents((self._events || []).concat([saved]));
var doneNow = toSv ? S.isDone(toSv, S.savedOf(toSv, idx2)) : false;
wx.showToast({
title: CONFIG.callout + "已入账" + (vp ? "（记入 " + vp.label + "）" : "") + "，经验+" + CONFIG.gamification.expPerRecord + (g.leveledUp ? "，升级至 Lv." + g.level : ""),
icon: "none"
});
if (doneNow) setTimeout(function () {
/* 达成要给「庆祝」，但记账的人正在这一页——不能把他拽走。
问一句，点了才跳，跳过去由攒钱页放同一套动画（不重复实现一份） */
wx.showModal({
title: "攒够了",
content: "「" + toSv.name + "」已经攒满，去看看？",
confirmText: "去看看", cancelText: "稍后",
success: function (m) {
if (m.confirm) wx.navigateTo({ url: "/pages/saving/saving?celebrate=" + encodeURIComponent(toSv.id) });
}
});
}, 1600);
release();
});
}).catch(function () {
release();
wx.showToast({ title: "保存失败", icon: "none" });
});
},
/* ---------- 预算子视图 ---------- */
onBudgetInput: function (e) { this.setData({ budgetInput: e.detail.value }); },
onBudgetSave: function () {
var v = parseFloat(this.data.budgetInput);
if (!v || v <= 0) { wx.showToast({ title: "预算需大于 0", icon: "none" }); return; }
var budget = Store.getSetting("budget", null) || { monthly: CONFIG.defaultMonthlyBudget, byCategory: {} };
budget.monthly = v;
Store.setSetting("budget", budget);
this.refresh();
wx.showToast({ title: CONFIG.callout + "月预算已设为 ¥" + v, icon: "none" });
},
onCatBudgetInput: function (e) {
var key = e.currentTarget.dataset.key;
var rows = this.data.budgetRows.map(function (r) {
if (r.key === key) r.value = e.detail.value;
return r;
});
this.setData({ budgetRows: rows });
},
onCatBudgetSave: function (e) {
var key = e.currentTarget.dataset.key;
var row = this.data.budgetRows.filter(function (r) { return r.key === key; })[0];
if (!row) return;
var budget = Store.getSetting("budget", null) || { monthly: CONFIG.defaultMonthlyBudget, byCategory: {} };
var v = parseFloat(row.value);
if (v > 0) budget.byCategory[key] = v; else delete budget.byCategory[key];
Store.setSetting("budget", budget);
this.refresh();
/* W3/P3-5：显式保存反馈（失焦即存的口径保留，另有「存」按钮兜底） */
wx.showToast({ title: v > 0 ? CONFIG.callout + "分类预算已保存" : "已清除该分类预算", icon: "none" });
},
/* ---------- 自定义分类（设置子视图；FR-3：大类固定，其余可自定义；支出/收入两侧均可） ---------- */
onCustomTab: function (e) {
var side = e.currentTarget.dataset.side;
this.setData({
customTab: side,
customList: side === "income" ? this.data.incomeCustom : this.data.customCats
});
},
onNewCatInput: function (e) { this.setData({ newCatName: e.detail.value }); },
onPickIcon: function (e) { this.setData({ newCatIcon: e.currentTarget.dataset.ic }); },
/* 切分组：只换当前这屏的图标，不重排整页 */
onIconTab: function (e) {
var key = e.currentTarget.dataset.k;
for (var i = 0; i < CatIcon.GROUPS.length; i++) {
if (CatIcon.GROUPS[i].key === key) {
this.setData({ catIconTab: key, catIcons: CatIcon.GROUPS[i].list });
return;
}
}
},
onAddCat: function () {
var self = this;
var name = String(this.data.newCatName || "").trim();
var side = this.data.customTab;
if (!name) { wx.showToast({ title: "先填分类名称", icon: "none" }); return; }
var custom = Store.getSetting("customCats", { expense: [], income: [] });
var base = side === "income" ? CONFIG.categories.income : CONFIG.categories.expense;
var exists = base.concat(custom[side]).some(function (c) { return c.name === name; });
if (exists) { wx.showToast({ title: "已有同名分类", icon: "none" }); return; }
var icon = this.data.newCatIcon ? CatIcon.withPrefix(this.data.newCatIcon) : (side === "income" ? "ic-cat-banknote" : "ic-cat-tag");
custom[side].push({ key: "c_" + Date.now().toString(36), name: name, icon: icon });
Store.setSetting("customCats", custom).then(function () {
/* 接入 AI 快记：分类名注册为解析关键词（说「咖啡 30」归「咖啡」） */
self._regCats = self._regCats || {};
if (!self._regCats[name]) { Parser.registerCategory(name, [name]); self._regCats[name] = 1; }
self.setData({ newCatName: "", newCatIcon: "" });
self.refresh();
wx.showToast({ title: CONFIG.callout + "分类「" + name + "」已开辟", icon: "none" });
});
},
onDelCat: function (e) {
var self = this;
var key = e.currentTarget.dataset.key;
var name = e.currentTarget.dataset.name;
var side = this.data.customTab;
wx.showModal({
title: "删除分类", content: "删除自定义分类「" + name + "」？已有记录保留原分类名。",
confirmText: "删除",
success: function (res) {
if (!res.confirm) return;
var custom = Store.getSetting("customCats", { expense: [], income: [] });
custom[side] = custom[side].filter(function (c) { return c.key !== key; });
var budget = Store.getSetting("budget", null);
if (budget && budget.byCategory) delete budget.byCategory[key];
Store.setSetting("customCats", custom);
if (budget) Store.setSetting("budget", budget);
self.refresh();
}
});
},
/* ---------- 账单编辑（明细/今日卡点任意一笔弹出修改面板） ---------- */
onBillTap: function (e) {
var id = e.currentTarget.dataset.id;
var ev = (this._billMap || {})[id];
if (!ev) return;
var cats = ev.type === "income" ? this.data.incomeCats : this.data.expenseCats;
var catKey = "";
cats.forEach(function (c) { if (c.name === ev.category) catKey = c.key; });
this.setData({
editBill: {
id: id,
type: ev.type,
amount: String(ev.amount),
note: ev.text || ev.raw || "",
date: ev.date || "",
catKey: catKey,
cats: cats,
account: ev.account || "",   /* A6：编辑态带出原账户 */
/* 1.1.1-F3：带出原罐关联——语音记账不现场选罐，事后就在这个弹层补 */
fromSaving: ev.fromSaving || "",
toSaving: ev.toSaving || "",
/* 历史账单可能带旧分类名（如「午餐」不在分类表）——保存时未另选分类则原样保留，
杜绝「点开再保存被静默改写成其他」的数据丢失（自查 D1 体检发现） */
origCategory: ev.category || ""
},
editSavingHint: this._svHintOf(ev.fromSaving || ev.toSaving || "")
});
},
/* A6：编辑弹层内切换账户 */
onEditAccount: function (e) {
var a = e.currentTarget.dataset.a || "";
this.setData({ "editBill.account": a });
},
onEditType: function (e) {
var t = e.currentTarget.dataset.type;
var cats = t === "income" ? this.data.incomeCats : this.data.expenseCats;
/* 切换收支类型时同步清空 origCategory（v2 复审 P2）：否则支出账单→切收入→不选分类保存
会跨侧带出 type=income + category=餐饮，污染统计切片。
1.1.1-F3：罐关联同理——支出改收入后 fromSaving 必须失效，否则这笔会同时挂两侧 */
this.setData({
"editBill.type": t, "editBill.cats": cats,
"editBill.catKey": "", "editBill.origCategory": "",
"editBill.fromSaving": "", "editBill.toSaving": "", editSavingHint: ""
});
},
onEditCat: function (e) { this.setData({ "editBill.catKey": e.currentTarget.dataset.key }); },
onEditAmount: function (e) { this.setData({ "editBill.amount": e.detail.value }); },
onEditNote: function (e) { this.setData({ "editBill.note": e.detail.value }); },
onEditDate: function (e) { this.setData({ "editBill.date": e.detail.value }); },
onEditCancel: function () { this.setData({ editBill: null }); },
onEditSave: function () {
var self = this;
var b = this.data.editBill;
if (!b) return;
var amount = parseAmount(b.amount);
if (!amount || amount <= 0) { wx.showToast({ title: "请输入正确金额", icon: "none" }); return; }
if (amount > AMOUNT_MAX) { wx.showToast({ title: "金额太大，是不是多打了个零", icon: "none", duration: 2600 }); return; }
var cat = b.cats.filter(function (c) { return c.key === b.catKey; })[0];
var note = String(b.note || "").trim();
/* 分类归属优先级：用户明确选择 > 原分类保留（查不到 key 时不丢） > 合法兜底「其他」。
v1 兜底「其他收入」不在 config.categories，本身也是幽灵名，一并修正。
跨侧守卫（v2 复审 P2）：原分类若属于「对侧」合法分类（说明切过类型）→ 不跨侧带出，
兜底「其他」；历史旧名（两侧都不在，如「午餐」）仍原样保留（D1 数据零丢失语义） */
var category;
if (cat) category = cat.name;
else if (b.origCategory) {
var opposite = b.type === "income" ? this.data.expenseCats : this.data.incomeCats;
var inOpposite = opposite.some(function (c) { return c.name === b.origCategory; });
category = inOpposite ? "其他" : b.origCategory;
}
else category = "其他";
var patch = {
type: b.type,
amount: amount,
text: note || (cat ? cat.name : (b.origCategory || (b.type === "income" ? "收入" : "支出"))),
category: category
};
if (b.date) {
patch.date = b.date;
/* W3/P3-8（用户视角报告）：改日期跨月时同步重算 ts（保留原时刻），否则排序按旧 ts
会把「9 月账」排到 9 月旧账之前，分月语义脱节 */
var orig = (this._billMap || {})[b.id] || {};
if ((orig.date || "") !== b.date) {
var dp = b.date.split("-");
var hh = 12, mi = 0;
if (orig.ts) { var od = new Date(orig.ts); hh = od.getHours(); mi = od.getMinutes(); }
patch.ts = new Date(parseInt(dp[0], 10), parseInt(dp[1], 10) - 1, parseInt(dp[2], 10), hh, mi).getTime();
}
}
patch.account = b.account || "";   /* A6：编辑同步账户（可清空为不指定） */
/* 1.1.1-F3：罐关联同步（空串=取消关联，updateEvent 会把字段清掉） */
var origEv = (this._billMap || {})[b.id] || {};
var oldFrom = origEv.fromSaving || "";
var oldTo = origEv.toSaving || "";
var newFrom = b.type === "expense" ? (b.fromSaving || "") : "";
var newTo = b.type === "income" ? (b.toSaving || "") : "";
patch.fromSaving = newFrom;
patch.toSaving = newTo;
/* 改金额后可能超过罐内已攒：支出侧先拦。同罐时要把「这笔账原来扣掉的那份」加回来再比，
否则把 100 改成 200 会因为「罐里只剩 150」被误拦 */
if (newFrom) {
var fsv = S.get(newFrom);
if (!fsv) { wx.showToast({ title: "这个攒钱目标已被删除", icon: "none" }); return; }
var fsaved = S.savedOf(fsv, S.indexEvents(this._events || []));
if (newFrom === oldFrom) {
(fsv.records || []).forEach(function (r) {
if (r && r.evId === b.id && r.kind === "out") fsaved += Number(r.amount) || 0;
});
}
var ck = S.checkSpend(fsv, patch.amount, fsaved);
if (!ck.ok) { wx.showToast({ title: ck.msg, icon: "none", duration: 2400 }); return; }
}
Store.updateEvent(b.id, patch).then(function () {
/* 关联对齐：关联没变就不动（免得无谓地把「本月已存」的时间戳刷成今天） */
if (oldFrom === newFrom && oldTo === newTo) return null;
var kind = b.type === "income" ? "in" : "out";
return S.rebindEvent(b.id, patch.amount, kind, oldFrom, newFrom || newTo, patch.ts || origEv.ts);
}).then(function () {
self.setData({ editBill: null, editSavingHint: "" });
self.refresh();
wx.showToast({ title: CONFIG.callout + "账目已修订", icon: "none" });
}).catch(function () { wx.showToast({ title: "保存失败", icon: "none" }); });
},
onEditDelete: function () {
var self = this;
var b = this.data.editBill;
if (!b) return;
wx.showModal({
title: "删除记录", content: "删除「" + b.note + "」？删除后 7 天内可在「我的 · 回收站」恢复。",
confirmText: "删除",
success: function (res) {
if (!res.confirm) return;
Store.deleteEvent(b.id).then(function () {
self.setData({ editBill: null });
self.refresh();
});
}
});
},
/* ---------- 流水长按（改版2 A12）：打标签 / 删除 ---------- */
onBillLongpress: function (e) {
var id = e.currentTarget.dataset.id;
var text = e.currentTarget.dataset.text;
var self = this;
wx.showActionSheet({
itemList: ["打标签", "删除记录"],
success: function (res) {
if (res.tapIndex === 0) self.onTagEdit({ currentTarget: { dataset: { id: id } } });
else self.onDelete({ currentTarget: { dataset: { id: id, text: text } } });
}
});
},
/* A12：打标签（toggle 双向：输入已有标签＝移除 / 新标签＝加入；最多 6 字） */
onTagEdit: function (e) {
var id = e.currentTarget.dataset.id;
var ev = (this._billMap || {})[id];
if (!ev) return;
var self = this;
var cur = (ev.tags || []).slice();
wx.showModal({
title: "打标签",
editable: true,
placeholderText: cur.length
? "输入已有标签（" + cur.slice(0, 3).join("、") + (cur.length > 3 ? "…" : "") + "）则移除"
: "如：工作、健康（最多 6 字）",
success: function (m) {
if (!m.confirm) return;
var t = String(m.content || "").trim().slice(0, 6);
if (!t) return;
var idx = cur.indexOf(t);
if (idx >= 0) cur.splice(idx, 1);
else cur.push(t);
Store.updateEvent(id, { tags: cur }).then(function () {
wx.showToast({ title: idx >= 0 ? "已移除标签" : "已加标签", icon: "none" });
self.refresh();
}).catch(function () { wx.showToast({ title: "操作失败，请重试", icon: "none" }); });
}
});
},
/* ---------- 流水删除 ---------- */
onDelete: function (e) {
var self = this;
var id = e.currentTarget.dataset.id;
var text = e.currentTarget.dataset.text;
wx.showModal({
title: "删除记录",
content: "删除「" + text + "」？删除后 7 天内可在「我的 · 回收站」恢复。",
confirmText: "删除",
success: function (res) {
if (!res.confirm) return;
Store.deleteEvent(id).then(function () { self.refresh(); });
}
});
}
});

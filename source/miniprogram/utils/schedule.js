/* utils/schedule.js —— 「日程」数据层。course=节次制周网格；free=自由时间轴+班次 shifts。
*表与待办双轨：表长期保存、可反复「生成本周待办」，删待办不影响表。存 pm_setting_schedules。
*schedule={id,name,mode,slots[{name,start,end}],shifts,activeShift,termStart,termWeeks,items[],...}
*item={id,text,days[0-6],slot(0基),span(跨几节),start,end,parity,startWeek,endWeek,place,teacher,color,note,shift(-1不限)}
*纯函数可独立测试；页面只做渲染与 setData。 */
var Store = require("./store");
var LocalNLU = require("./localnlu");
var KEY = "schedules";
/* 课目色板（6 色循环）——W11g-R9 真机对照主流课程表截图重调：高饱和底色 + 白字
*（此前两版淡底深字均被用户打回「没那味」），色相贴近主流课程表默认配色 */
/* W14（用户确认）：色块整体调轻一档——原色偏重显闷，换成提亮降饱和的柔和色调，
*仍保持白字可读（对齐主流课程表观感但更轻快） */
/* W17b 调色板第三版（用户「颜色太浓…要精简清淡」反馈）：淡彩底 + 深调字，
*比 W14 再降一档饱和；tx 换深色系保证淡底上可读（白字在淡底会看不清） */
var PALETTE = [
{ bg: "#F5C6CF", tx: "#9E5566" },
{ bg: "#BFE6D0", tx: "#3F7A58" },
{ bg: "#F8DAB4", tx: "#96683A" },
{ bg: "#DAD0F4", tx: "#6A5899" },
{ bg: "#C4DCF6", tx: "#4A6E9E" },
{ bg: "#F3E6B0", tx: "#85702F" }
];
var MAX_SLOTS = 15;
var DAY_CH = ["日", "一", "二", "三", "四", "五", "六"];
var DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];   /* 列序周一→周日（item.days 0=周日） */
function pad(n) { return n < 10 ? "0" + n : "" + n; }
function uid(p) { return (p || "s") + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36); }
/* ---------- 存储 ---------- */
function list() {
var arr = Store.getSetting(KEY, []);
return Array.isArray(arr) ? arr : [];
}
function get(id) {
return list().filter(function (s) { return s.id === id; })[0] || null;
}
function save(schedule) {
if (!schedule || !schedule.name) return Promise.reject(new Error("日程缺少名称"));
/* 1.1.2 自检：整个函数体包在 try 里。Store.setSetting 是**同步**写缓存，
*配额满 / 序列化失败时抛的是同步异常——原来它会直接冲出 save()，
*调用方的 .catch 根本接不到，页面表现成「点了没反应」甚至报错白屏。
*现在统一转成 rejected Promise，让每个调用方都能按失败处理。 */
try {
var arr = list();
var now = Date.now();
if (!schedule.id) {
schedule.id = uid("sc_");
schedule.createdAt = now;
schedule.updatedAt = now;
schedule.items = schedule.items || [];
arr.push(schedule);
} else {
schedule.updatedAt = now;
var hit = false;
arr = arr.map(function (s) { if (s.id === schedule.id) { hit = true; return schedule; } return s; });
if (!hit) return Promise.reject(new Error("日程不存在或已删除"));
}
return Promise.resolve(Store.setSetting(KEY, arr)).then(function () { return schedule; });
} catch (e) {
return Promise.reject(e || new Error("保存失败"));
}
}
function remove(id) {
var arr = list().filter(function (s) { return s.id !== id; });
return Promise.resolve(Store.setSetting(KEY, arr));
}
/* ---------- 日期/周次（纯函数） ---------- */
/* "YYYY-MM-DD" → Date（本地零点） */
function parseDate(ds) {
var p = String(ds || "").split("-").map(Number);
if (p.length !== 3 || !p[0]) return null;
return new Date(p[0], p[1] - 1, p[2]);
}
/* Date → "YYYY-MM-DD" */
function dateKey(d) {
return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
/* "YYYY-MM-DD" + n 天 */
function dateAddDays(ds, n) {
var d = parseDate(ds);
d.setDate(d.getDate() + n);
return dateKey(d);
}
/* 某周的周一（day 0=周日，周一是本周第 2 天：JS getDay() 0=日） */
function mondayOf(dateStr) {
var d = parseDate(dateStr);
var shift = (d.getDay() + 6) % 7;   /* 周一=0 … 周日=6 */
d.setDate(d.getDate() - shift);
return dateKey(d);
}
/* 今天（"YYYY-MM-DD"） */
function today() { return dateKey(new Date()); }
/* 第 week 周的 7 个日期（周一~周日），week 从 1 起。
*termStart 为空时以今天所在周为第 1 周（常规模式无学期概念） */
function weekDates(termStart, week) {
var base = termStart ? mondayOf(termStart) : mondayOf(today());
var out = [];
for (var i = 0; i < 7; i++) out.push(dateAddDays(base, (week - 1) * 7 + i));
return out;
}
/* 今天是第几周（termStart 为空恒 1；早于开学按第 1 周，超过 termWeeks 按最后一周） */
function currentWeek(termStart, termWeeks) {
if (!termStart) return 1;
var diff = Math.floor((parseDate(today()) - parseDate(mondayOf(termStart))) / 86400000 / 7) + 1;
var w = Math.max(1, diff);
if (termWeeks && w > termWeeks) w = termWeeks;
return w;
}
/* ---------- 条目判定（纯函数） ---------- */
/* 条目在某周某天是否上课：days 含该天 + 周次范围 + 单双周 */
function itemOn(item, week, dayIdx) {
if (!item || !Array.isArray(item.days) || item.days.indexOf(dayIdx) < 0) return false;
var sw = item.startWeek || 1, ew = item.endWeek || 9999;
if (week < sw || week > ew) return false;
if (item.parity === "odd" && week % 2 !== 1) return false;
if (item.parity === "even" && week % 2 !== 0) return false;
return true;
}
/* 课表模式：某天全部条目。返回结构恒为 { item, onWeek }[]（W11g-R9 起的新契约，勿按旧
*item[] 访问——ev.text 是 undefined）。includeOff=true 时附带「非本周」课（结构匹配但
*itemOn=false：起止周外或单双周错位），onWeek=false 供渲染层淡化（主流课程表「[非本周]」）。 */
function expandDay(schedule, week, dayIdx, includeOff) {
var out = [];
(schedule.items || []).forEach(function (it) {
if (!Array.isArray(it.days) || it.days.indexOf(dayIdx) < 0) return;
if (itemOn(it, week, dayIdx)) { out.push({ item: it, onWeek: true }); return; }
if (includeOff) {
var tw = schedule.termWeeks || 0;
if (tw && week > tw) return;   /* 学期已结束不再显示任何淡化块 */
out.push({ item: it, onWeek: false });
}
});
return out;
}
/* 当前时间落在哪一节（今天匹配才有效）：返回 slot 下标或 -1 */
function currentSlot(schedule, nowStr) {
if (!nowStr) return -1;
var slots = schedule.slots || [];
for (var i = 0; i < slots.length; i++) {
var s = slots[i];
if (s && s.start && s.end && nowStr >= s.start && nowStr < s.end) return i;
}
return -1;
}
/* "HH:MM" → 分钟数（时间轴布局/排序用） */
function hhmmToMin(t) {
var p = String(t || "").split(":").map(Number);
return (p[0] || 0) * 60 + (p[1] || 0);
}
/* ---------- 预设：旧 5 模板 → 新建日程起始样式（用户确认「模板转为日程预设」） ---------- */
/* 学生课表预设默认 12 节作息（可改；版本 J 用户确认「一天应分12节」，第 12 节
*21:30-22:20 为占位值，学校真实作息可发原文重排）。1.1.2：去掉早读（早读占
*第 1 行会让导入的课整体下移一格）；「第N节」对齐见 slotOfItem。 */
function presetSlots() {
return [
{ name: "第1节", start: "08:10", end: "08:50" },
{ name: "第2节", start: "09:00", end: "09:40" },
{ name: "第3节", start: "10:00", end: "10:40" },
{ name: "第4节", start: "10:50", end: "11:30" },
{ name: "第5节", start: "14:00", end: "14:40" },
{ name: "第6节", start: "14:50", end: "15:30" },
{ name: "第7节", start: "16:00", end: "16:40" },
{ name: "第8节", start: "16:50", end: "17:30" },
{ name: "第9节", start: "19:00", end: "19:40" },
{ name: "第10节", start: "19:50", end: "20:30" },
{ name: "第11节", start: "20:40", end: "21:20" },
{ name: "第12节", start: "21:30", end: "22:20" }
];
}
function presets() {
/* W17b：预设不预填骨架条目（用户 10-17「一建出来就填满、改着不方便」）——空表起步 +
*网格上方引导文案。W18-R：generic/baby/pet 暂未暴露于 UI（presetsView 只收前两个），
*保留作模板候选，勿当死数据误删。 */
return [
{ key: "course", name: "学生课表", mode: "course", desc: "节次网格 · 12 节默认作息可改，点空白格加课", slots: presetSlots(), termWeeks: 20, items: [] },
{ key: "worker", name: "上班作息", mode: "free", desc: "自由时间轴 · 早中晚班次，点时间格排班", shifts: ["早班", "中班", "晚班", "休"], items: [] },
{ key: "generic", name: "通用周计划", mode: "course", desc: "早中晚三段 · 点空白格安排", slots: [
{ name: "上午", start: "09:00", end: "11:30" },
{ name: "下午", start: "14:30", end: "17:00" },
{ name: "晚间", start: "19:30", end: "21:30" }
], termWeeks: 0, items: [] },
{ key: "baby", name: "喂养提醒", mode: "free", desc: "按时间段安排，点时间格添加", shifts: [], items: [] },
{ key: "pet", name: "宠物周计划", mode: "free", desc: "毛孩子日常，点时间格添加", shifts: [], items: [] }
];
}
/* 预设 → 可保存的新日程骨架 */
function fromPreset(preset, name) {
return {
name: name || preset.name,
mode: preset.mode,
slots: preset.slots ? JSON.parse(JSON.stringify(preset.slots)) : [],
shifts: preset.shifts || [],
activeShift: 0,
termStart: "",
termWeeks: preset.termWeeks || 0,
items: (preset.items || []).map(function (it) {
var item = JSON.parse(JSON.stringify(it));
item.id = uid("it_");
item.parity = item.parity || "";
item.startWeek = 1;
item.endWeek = preset.termWeeks || 0;
item.place = ""; item.teacher = ""; item.note = "";
item.color = item.color || 0;
if (preset.mode === "course") { item.slot = item.slot || 0; item.span = item.span || 1; }
return item;
})
};
}
/* ---------- 生成本周待办（表+待办双轨核心联动，用户硬需求） ---------- */
/* 把某周（默认本周）还没到的课/事项生成一次性待办事件；
*repeat 不用——表本身就是循环源，打勾不影响表。返回事件数组（调用方批量 Store.addEvent） */
function toWeekTodoEvents(schedule, week, nowTs) {
var dates = weekDates(schedule.termStart, week);
var now = nowTs || Date.now();
var out = [];
(schedule.items || []).forEach(function (it) {
for (var d = 0; d < 7; d++) {
if (!itemOn(it, week, d)) continue;
var dayStr = dates[d];
var start = it.start || (schedule.slots && schedule.slots[it.slot] && schedule.slots[it.slot].start) || "";
if (!start) continue;
var p = parseDate(dayStr);
var hp = String(start).split(":").map(Number);
p.setHours(hp[0] || 0, hp[1] || 0, 0, 0);
var dueTs = p.getTime();
if (dueTs <= now) continue;   /* 已过去的课不生成 */
var end = it.end || (schedule.slots && schedule.slots[it.slot] && schedule.slots[it.slot].end) || "";
out.push({
type: "todo",
/* W11g-R5：ts=dueTs——date 自动落上课日（日历当天详情列表按 ev.date 归位；
*月历标记 174 行 date/dueTs 双命中本就兼容，此处让两条路径语义一致） */
ts: dueTs,
raw: it.text,
text: it.text,
due: dayStr.slice(5).replace("-", "/") + " " + start,
dueTs: dueTs,
start: start,
end: end,
tags: ["日程", schedule.name],
note: [it.place ? "地点：" + it.place : "", it.teacher ? "老师：" + it.teacher : "", it.note || ""].filter(Boolean).join(" · ")
});
}
});
return out;
}
/* ---------- 1.1.2（用户 10-28）上课待办改成「循环待办」 ----------
*原来是本周 7 天的一堆单次待办，下周得再点一次，也看不出星期几。现在一门课一个时间段 =
*一条 weekly 循环：repeat { type, days, parity } + from/to（开课周周一 → 结课周日），
*副标题由 Repeat.describe 渲染「每周二」，过 to 后 Repeat.inRange 自动失效。 */
function termMonday(schedule) {
var ts = (schedule && schedule.termStart) || "";
return ts ? mondayOf(ts) : mondayOf(today());
}
/* 条目覆盖的周范围 → 起止日期（含首尾） */
function itemRange(schedule, it) {
var ts = termMonday(schedule);
var tw = Math.floor(Number(schedule && schedule.termWeeks)) || 20;
var sw = Math.max(1, Math.floor(Number(it && it.startWeek)) || 1);
var ew = Math.max(sw, Math.floor(Number(it && it.endWeek)) || tw);
return { from: dateAddDays(ts, (sw - 1) * 7), to: dateAddDays(ts, (ew - 1) * 7 + 6) };
}
function toCourseTodoEvents(schedule) {
var sch = schedule || {};
if ((sch.mode || "course") !== "course") return [];
var slots = sch.slots || [];
var out = [], seen = {};
(sch.items || []).forEach(function (it) {
var days = (it.days || []).slice();
if (!days.length) return;
var sl = slots[it.slot == null ? -1 : it.slot] || {};
var start = it.start || sl.start || "";
var end = it.end || sl.end || "";
if (!start) return;                    /* 没时间就没法提醒，也排不出待办 */
var range = itemRange(sch, it);
var text = String(it.text || "").trim() || "上课";
days.forEach(function (d) {
var key = text + "|" + d + "|" + start;
if (seen[key]) return;
seen[key] = 1;
var rep = { type: "weekly", days: [d] };
if (it.parity === "odd" || it.parity === "even") {
/* 单双周以「学期第 1 周」为锚点，from 必须落在第 1 周，
*否则从第 5 周起算会把双周算成单周 */
rep.parity = it.parity;
range = { from: termMonday(sch), to: range.to };
}
out.push({
type: "todo",
text: text, raw: text,
repeat: rep,
from: range.from, to: range.to,
start: start, end: end,
due: "周" + DAY_CH[d] + " " + start,
tags: ["日程", sch.name || "课表"],
note: [it.place ? "地点：" + it.place : "", it.teacher ? "老师：" + it.teacher : ""].filter(Boolean).join(" · "),
remind: true,
/* 1.1.2-P0：这两个字段是「删课要能清掉待办」的唯一依据。
*以前只写了 courseId，而 buildEvent 的白名单里没有它，写入即丢失。 */
courseId: it.id,
scheduleId: sch.id || ""
});
});
});
return out;
}
/* 删掉课表派生的上课待办（1.1.2-P0）。用户 10-28：「课表删了，待办里那节课还在」——
*两条删除路径都不碰待办，而 genWeekTodos 生成的待办又没有可靠归属字段。命中顺序：
*① courseId ∈ 被删课程 ② 整表删除按 scheduleId ③ 老数据兜底 tags 含「日程」且课名命中
*（只删未完成）。兜底刻意收得很窄：手写的同名待办不带「日程」标签，不会误删。
*@param {Object} sch 课表（含 id/items）  @param {Array} itemIds 只删这几门；不传=整表
*@param {Object} opts {names:[课名...]} 兜底名字集合  @return Promise<{n: 删掉的条数}>
*/
function dropTodosOf(sch, itemIds, opts) {
var o = opts || {};
var only = Array.isArray(itemIds) && itemIds.length ? itemIds : null;
var idSet = {};
(only || []).forEach(function (id) { if (id) idSet[id] = 1; });
var schId = String((sch && sch.id) || "");
var names = {};
var src = o.names || ((sch && sch.items) || []).map(function (it) { return it && it.text; });
src.forEach(function (t) { var s = String(t || "").trim(); if (s) names[s] = 1; });
return Store.listEvents({ type: "todo" }).then(function (evs) {
var hits = (evs || []).filter(function (e) {
if (!e || e.type !== "todo" || e.deleted || e.done) return false;
if (e.courseId && idSet[e.courseId]) return true;
if (!only && schId && e.scheduleId === schId) return true;
if ((e.tags || []).indexOf("日程") < 0) return false;
return !!names[String(e.text || "").trim()];
});
if (!hits.length) return { n: 0 };
return Promise.all(hits.map(function (e) { return Store.deleteEvent(e.id); })).then(function (rs) {
return { n: hits.filter(function (_, k) { return rs[k]; }).length };
});
});
}
/* 改了条目时间 → 节次与跨度跟着重算（时间才是事实，节次只是网格坐标）。
*matchSlot 找不到匹配节次时宁可不动，别把用户刚填的课挪到别的行。 */
function applyItemTime(it, schedule) {
if (!it || !it.start) return it;
var slots = (schedule && schedule.slots) || [];
if (!slots.length) return it;
var slot = matchSlot(slots, it.start);
if (slot < 0) return it;
it.slot = slot;
it.span = Math.max(1, Math.min(spanOfSlots(slots, it.start, it.end || "", slot), slots.length - slot));
return it;
}
/* 结课日期：第 1 周周一 + (总周数-1)*7 + 6 天 */
function termEnd(schedule) {
var ts = (schedule && schedule.termStart) || "";
var tw = Math.floor(Number(schedule && schedule.termWeeks)) || 0;
if (!ts || tw < 1) return "";
return dateAddDays(mondayOf(ts), (tw - 1) * 7 + 6);
}
/* 两个日期之间隔了几周（含首尾，按「周一为界」折算）——学期设置里选结课日反推总周数用 */
function weeksBetween(startStr, endStr) {
var a = mondayOf(startStr), b = mondayOf(endStr);
if (!a || !b) return 0;
var t0 = parseDate(a).getTime(), t1 = parseDate(b).getTime();
if (!(t1 >= t0)) return 0;
return Math.floor((t1 - t0) / (7 * 86400000)) + 1;
}
/* ---------- 粘贴导入：一行课表文字 → 结构化条目 ----------
*W11g-R2 复审修正：页面只负责取文本与渲染，解析、纠偏、去重全在这里。 */
function parseCourseLine(line) {
var raw = String(line || "");
var ev = null;
try { ev = LocalNLU.detectCourse(raw, { force: true }); } catch (e) { return null; }
if (!ev || !ev.repeat || ev.repeat.type !== "weekly") return null;
var days = ev.repeat.days || [];
if (!days.length || !ev.start) return null;
var text = String(ev.text || ""), note = "", teacher = "";
var startWeek = 1, endWeek = null;
var mWeek = text.match(/第?\s*(\d{1,2})\s*[-~～至到]\s*(\d{1,2})\s*周/);
if (mWeek) {
startWeek = parseInt(mWeek[1], 10);
endWeek = parseInt(mWeek[2], 10);
text = text.replace(mWeek[0], "");
}
/* 1.1.1-N5：名称残渣清理——文本里被抠掉时间/周次后常留下零碎字符
*（「第3-4节 高数」抠剩「第 高数」、「晚餐吃了15块3」抠剩「晚餐花」） */
text = text.replace(/(?:周|星期|礼拜)[一二三四五六日天]{1,7}/g, " ");
text = text.replace(/第(?![0-9一二三四五六七八九十])/g, " ");          /* 孤立「第」 */
text = text.replace(/(^|\s)[点分](\s|$)/g, " ");                       /* 被空格隔离的孤立「点/分」 */
/* 教室：先认「三教A201 / 实教-302 / 实一-C601.1」整串，再退到纯编号「A305」 */
var ROOM_PATTERNS = [
/[\u4e00-\u9fa5]{1,3}(?:教|楼|馆)\s*[-–—]?\s*[A-Za-z]?\d{2,4}(?:\.\d+)?/,
/[实教][\u4e00-\u9fa5\d]{1,3}\s*[-–—]\s*[A-Za-z]?\d+(?:\.\d+)?/,
/[A-Z]\d{3,}(?:\.\d+)?/
];
for (var ri = 0; ri < ROOM_PATTERNS.length; ri++) {
var mRoom = text.match(ROOM_PATTERNS[ri]);
if (mRoom) { note = mRoom[0].trim(); text = text.replace(mRoom[0], " "); break; }
}
/* 老师：只认「名称末尾、且前面有分隔」的「王老师」，避免把「数学老师」这类课名剥光 */
var mTeacher = text.match(/\s([\u4e00-\u9fa5]{1,2})\s*老师\s*$/);
if (mTeacher) { teacher = mTeacher[1]; text = text.replace(mTeacher[0], " "); }
text = text.replace(/[（）()【】\[\]、,，;；.]+/g, " ").replace(/\s+/g, " ").trim() || "课程";
return {
text: text, days: days.slice().sort(function (a, b) { return a - b; }),
start: ev.start, end: ev.end || "",
startWeek: startWeek, endWeek: endWeek, note: note, teacher: teacher,
parity: /单周/.test(text) ? "odd" : (/双周/.test(text) ? "even" : "")
};
}
/* 1.1.1-N2：整段课表文字 → 条目数组（粘贴通道唯一入口，schedule / tasks 两页同源）。
*先按「周几独占行」切块还原一格一行的教务复制格式，再逐块解析；
*返回 { items, misses }——misses 是认不出的原文，供页面提示「第几条没认出来」，
*不再像旧实现那样只在全部失败时给一句笼统提示。 */
function parseCourseText(text) {
var blocks = LocalNLU.splitCourseBlocks ? LocalNLU.splitCourseBlocks(text) : String(text || "").split(/\r?\n/);
var items = [], misses = [];
blocks.forEach(function (line) {
var one = parseCourseLine(line);
if (one) items.push(one); else misses.push(String(line || "").trim());
});
return { items: items, misses: misses };
}
/* ---------- 1.1.2 给用户自己那份 AI 的取字提示词 ----------
*课表格子是 Canvas 画的选不中文字，微信「提取文字」认彩色表格又常漏行；用户手上的
*豆包/元宝/Kimi 读截图更稳。每条要求都对着解析器的一个坑：一行一门课→按行切块；
*竖线分隔→不受空格误伤；中文星期→躲开「1 是周一还是第一节」；同课多天拆行→不漏；
*看不清写 - →宁可留空也别编。提到数据层是因为课表页与待办页共用，两份必然漂移。 */
var AI_OCR_PROMPT = [
"把这张课程表图片转成文字，一行一门课，正好 5 列，用竖线 | 分隔，顺序固定：",
"课名 | 星期 | 时间 | 教室 | 老师",
"要求：",
"1. 星期写成「周一」「周三」这种中文，不要写数字（同一门课在哪几天上，就重复写几行）",
"2. 时间写成 08:20-09:45，照左侧节次时间轴对照；没有就写第几节，如 第1-2节",
"3. 看不清的那一列写一个 -，不要编造",
"4. 只输出这些课行，不要表头、不要序号、不要解释、不要代码块"
].join("\n");
/* ---------- 1.1.1-N2d 粘贴文本宽松解析（自己的 AI / 微信提取文字 / 教务复制都能吃） ----------
*parseCourseText 走 LocalNLU，硬性要求「周几 + 时间」齐全，缺一样整行丢；而用户从自己的
*AI 粘回来的常是「课名 | 教室 | 老师」或「课名 08:20-09:45」，于是整段落空。
*这里的纪律：能认出课名就成一条，缺的字段交给确认面板点。输出与云端 OCR 同构，
*两边共用同一个确认面板与落库函数。 */
var PB_DAY_MAP = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 0, "天": 0,
"1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 0 };
var PB_TIME = /(\d{1,2})\s*[:：]\s*(\d{2})\s*[-~～—–至到]\s*(\d{1,2})\s*[:：]\s*(\d{2})/;
var PB_DAY_ONLY = /^(?:周|星期|礼拜)\s*([一二三四五六日天1-7])$/;
var PB_DAY_ANY = /(?:周|星期|礼拜)\s*([一二三四五六日天]{1,7})/g;
/* 教室：汉字楼名后可夹 0~2 个汉字和 0~2 位数字号，再接楼号
*——「教1-302」「教一B503」「实二c203」「外语楼B204」都是真实写法 */
var PB_ROOM = /(?:教|实|楼|馆|室|区|栋|堂|厅|场|中心)[\u4e00-\u9fa5]{0,2}\s*\d{0,2}\s*[-–—]?\s*[A-Za-z]?\d{2,4}|^[A-Za-z]{1,3}[-–—]?\d{2,4}$/;
var PB_HEAD = /^(?:课名|课程名称?|名称|科目|课程|星期|星期几|周几|时间|上课时间|节次|节数|教室|地点|上课地点|老师|教师|任课教师|周次|起止周|备注|序号|编号)$/;
var PB_NUM_RANGE = /^第?\s*(\d{1,2})\s*[-~～—–至到]\s*(\d{1,2})\s*(节|周)?$/;
/* 1.1.2：跟着课表一起粘进来的口语行（见 parsePastedCourse 尾部门槛）。
*只收最典型的几个开头——拦漏了顶多多一条空壳课，用户可以点 ✕ 删；
*拦错了却是把真课名吃掉，用户根本发现不了。 */
var PB_GARBAGE = /^(?:今天|明天|后天|昨天|前天|记得|别忘|顺便|另外|刚才|等会|一会儿)/;
function pbAddDay(arr, ch) {
var d = PB_DAY_MAP[String(ch || "").trim()];
if (d !== undefined && arr.indexOf(d) < 0) arr.push(d);
}
/* ---------- 1.1.2 真机反馈（用户 10-28）：单双周 / 中文周次 ----------
*「双周上课」导进来变成每周，「1-16 周」变成 20 周。单双周常和周次挤同一格
*（「1-16周(单)」「1-16周单周」「1-16双」），旧实现只认整格等于「单/双」；教务又爱用中文
*数字（「第一至十六周」）。处理顺序：先剥单双周标记（剩下仍是纯周次），再换阿拉伯数字。 */
var CN_DIGIT = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
function cnToInt(s) {
var t = String(s || "").trim();
if (!t) return 0;
if (/^\d+$/.test(t)) return Number(t);
var m = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(t);
if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
if (t.length === 1) return CN_DIGIT[t] || 0;
return 0;
}
/* 「第一至十六周」→「1-16周」；「十六周」→「16周」。认不出原样返回 */
function pbCnWeek(s) {
var t = String(s || "");
var m = t.match(/^第?\s*([一二三四五六七八九十]{1,3})\s*[-~～—–至到]\s*第?\s*([一二三四五六七八九十]{1,3})\s*周$/);
if (m) {
var a = cnToInt(m[1]), b = cnToInt(m[2]);
if (a > 0 && b >= a) return a + "-" + b + "周";
}
m = t.match(/^第?\s*([一二三四五六七八九十]{1,3})\s*周$/);
if (m) { var n = cnToInt(m[1]); if (n > 0) return n + "周"; }
return t;
}
/* 把单双周标记从格子里剥出来（写进 st.parity），返回剩下的文本 */
function pbPeelParity(s, st) {
var t = String(s || "");
if (st.parity) return t;
var m;
/* 括号形式：1-16周(单) / 1-16周（双） / 1-16周[单] / 【双】 */
m = t.match(/[（(【\[]\s*(单|双)\s*周?\s*[)）】\]]/);
if (m) {
st.parity = m[1] === "双" ? "even" : "odd";
return t.replace(m[0], " ").trim();
}
/* 尾部「单周 / 双周 / 单数周 / 双数周」，但要求前面确实有周次语境，
*免得把课名「单周训练」这类吃成标记（有「周」字才算是周次格） */
m = t.match(/(单|双)\s*(?:数)?\s*周\s*$/);
if (m && /[\d周]/.test(t.slice(0, m.index))) {
st.parity = m[1] === "双" ? "even" : "odd";
return t.slice(0, m.index).trim();
}
/* 尾部裸「单/双」但前面是周次区间：1-16双 / 第1-8周单 */
m = t.match(/^(.*(?:\d\s*[-~～—–至到]\s*\d+|周))\s*(单|双)$/);
if (m && /周|[-~～—–至到]/.test(m[1])) {
st.parity = m[2] === "双" ? "even" : "odd";
return m[1].trim();
}
return t;
}
/* 格子里常带「周一：高等数学」这种冒号，或者「高等数学，」的尾逗号——
*不剥掉就会写进课名（面板里显示「：高等数学」，用户还得手动删） */
function pbTrimPunc(s) {
return String(s || "").replace(/^[\s:：,，、。;；·]+|[\s:：,，、。;；·]+$/g, "").trim();
}
/* 教室判定：PB_ROOM 是「包含」匹配，混合串（「高等数学，，实二c203」）也会命中，
*所以额外要求整格没有空格和逗号——那才是「一格就是一个地点」 */
function pbIsRoom(s) {
return !!s && s.length <= 20 && !/[\s，,、;；]/.test(s) && PB_ROOM.test(s);
}
/* 1.1.2 自检：PB_ROOM 要求「楼名 + 门牌号」，可「操场」「体育馆」「图书馆」这类
*只写地点名、没有门牌的是真实课表常态。旧实现认不出 → 落到老师槽，于是
*「大学体育 | 周二 | 15:45-16:25 | 操场 | 赵六」解析成 教室=赵六、老师=操场。
*兜底按「建筑字结尾」认：操场/琴房/报告厅/实训楼/食堂/礼堂 全部覆盖。 */
var PB_PLACE_END = /^[\u4e00-\u9fa5]{1,5}(?:场|馆|楼|室|厅|堂|房|园|中心|基地|基地)$/;
function pbIsPlace(s) {
if (!s) return false;
var t = String(s).trim();
if (!t || t.length > 12) return false;
return pbIsRoom(t) || PB_PLACE_END.test(t);
}
/* 1.1.2 自检：AI / 教务爱用括号做分组标题——「【周一】」「[星期三]」「（周二）」。
*不剥掉的话整行认不出星期，还会把「【 】」当课名写进课表。 */
function pbUnwrap(s) {
var t = String(s || "").trim();
for (var i = 0; i < 3; i++) {
var n = t.replace(/^[【\[（(《「『]\s*/, "").replace(/\s*[】\]）)》」』]$/, "").trim();
if (n === t) break;
t = n;
}
return t;
}
/* 一个格子吃进上下文（时间/星期/节次/周次/教室/文本），不按位置猜 */
function pbEat(cell, st) {
var s = pbTrimPunc(String(cell || "").replace(/^@+/, ""));
if (!s || /^[-—–_/\s.．]+$/.test(s)) return;
/* 单双周先剥（「1-16周(单)」剥成「1-16周」），中文周次换成数字，
*否则下面 PB_NUM_RANGE 两头都匹配不上（1.1.2 用户：双周变每周、16 周变 20 周） */
s = pbPeelParity(s, st);
s = pbCnWeek(s);
if (!s) return;
var m;
if ((m = s.match(PB_TIME))) {
if (!st.start) { st.start = pad(Number(m[1])) + ":" + m[2]; st.end = pad(Number(m[3])) + ":" + m[4]; }
var left = s.replace(m[0], "").trim();
if (!left) return;
s = left;
}
if ((m = s.match(PB_DAY_ONLY))) { pbAddDay(st.days, m[1]); return; }
/* 「1,3」「1、3」这种多天写法：节次列表一般写成「1-3」或「第1、3节」，
*逗号分隔的裸数字几乎只在表示星期，所以无条件按星期收 */
if (/^[1-7](\s*[,，、]\s*[1-7])+$/.test(s)) {
s.split(/\s*[,，、]\s*/).forEach(function (x) { pbAddDay(st.days, x); });
return;
}
if ((m = s.match(PB_NUM_RANGE))) {
var a = Number(m[1]), b = Number(m[2]), unit = m[3];
if (unit === "周") { if (!st.startWeek) { st.startWeek = a; st.endWeek = b; } return; }
if (unit === "节") { if (!st.period) { st.period = a; st.periodEnd = b; } return; }
/* 1.1.2 自检修：「1-8」是「第 1-8 节」还是「第 1-8 周」，单看这格判不了——「1-16」几乎
*只能是周次，「1-2」几乎只能是节次。旧实现 b≤14 全按节次，于是「1-8 周」的半学期课被
*当成第 1-8 节，色块撑成八节高、周次还停在默认。现在先攒着，等整行吃完再统一判。 */
st.ranges.push({ a: a, b: b });
return;
}
if ((m = s.match(/^第?\s*(\d{1,2})\s*周$/))) {
if (!st.startWeek) { st.startWeek = Number(m[1]); st.endWeek = Number(m[1]); }
return;
}
if ((m = s.match(/^第\s*(\d{1,2})\s*节$/))) {
if (!st.period) { st.period = Number(m[1]); st.periodEnd = Number(m[1]); }
return;
}
/* 裸数字先攒着，等整行的其它格都认完再定它是星期还是节次——
*AI 转录里「星期」常写成裸 1~7（「课名 | 1 | 08:20-09:45」），
*直接当节次会让这门课贴错格，等上下文齐了才判得准（见 pbLine 的收尾） */
if ((m = s.match(/^(\d{1,2})$/))) { st.bare.push(Number(m[1])); return; }
if (/^(?:单周|双周|单|双)$/.test(s)) { st.parity = s.indexOf("双") >= 0 ? "even" : "odd"; return; }
/* 文本里夹带星期（「周一 高等数学」挤在一格）——抽走星期，剩下的继续当文本 */
var hit = [];
s = s.replace(PB_DAY_ANY, function (all, ch) {
for (var i = 0; i < ch.length; i++) pbAddDay(hit, ch.charAt(i));
return " ";
}).replace(/\s+/g, " ").trim();
if (hit.length) {
hit.forEach(function (d) { if (st.days.indexOf(d) < 0) st.days.push(d); });
s = pbTrimPunc(s);
if (!s) return;
}
if (pbIsPlace(s)) { if (!st.note) st.note = s; return; }
st.texts.push(s);
}
/* 一行 → { item } / { orphan }（只有时间或星期、没课名，可并到上一条）/ { skip } */
function pbLine(line) {
var raw = String(line || "").replace(/\u3000/g, " ").trim();
if (!raw) return { skip: true };
var s = raw.replace(/^[\s>*#•·]+/, "").replace(/^\d{1,2}[.、)）]\s*/, "").trim();
if (!s || /^[|\-—–_\s:：]+$/.test(s)) return { skip: true };
/* 课表软件给「非本周」课加的标记，不是课名的一部分 */
s = s.replace(/^[\[（(]\s*非本周\s*[\])）]\s*/, "").trim();
if (!s) return { skip: true };
var cells;
if (/[|｜]/.test(s)) cells = s.replace(/^\|+|\|+$/g, "").split(/\s*[|｜]\s*/);
else if (/\t/.test(raw)) cells = raw.split(/\t+/);
else {
cells = s.split(/\s+/);
/* 整行没有空格、只有中文逗号分隔（「周一，高等数学，08:20-09:45，实二c203」）
*—— 空格拆只剩一格，靠逗号再拆一次 */
if (cells.length === 1 && /[，,]/.test(s)) cells = s.split(/[，,]+/);
}
cells = cells.map(function (x) { return String(x || "").trim(); }).filter(function (x) { return x; });
if (!cells.length) return { skip: true };
/* 1.1.2 自检：分组标题行（「【周一】」「[星期三]」「周一：」）——整行只有一个星期。
*这是 AI 转录和教务系统最常见的排版（一天一组、组头写星期），旧实现把它当
*「没课名的碎片」并进上一条，于是**组里所有课全丢星期**，用户得挨个点。
*改为返回 group，由 parsePastedCourse 记住这一组，后面没写星期的一律继承。
*判据要求整行只有一个 token 且剥掉括号冒号后正好是「周X」——正常课程行
*至少还有课名，不会误判。 */
var solo = pbTrimPunc(pbUnwrap(s));
if (PB_DAY_ONLY.test(solo)) {
var gd = [];
pbAddDay(gd, solo.replace(/^(?:周|星期|礼拜)\s*/, ""));
if (gd.length) return { group: gd };
}
/* 表头行：两格以上是列名就整行跳过（AI 转录爱在开头重复一遍表头） */
var heads = 0;
cells.forEach(function (c) { if (PB_HEAD.test(c.replace(/[（(].*?[)）]/g, "").trim())) heads++; });
if (heads >= 2) return { skip: true };
var st = { days: [], texts: [], bare: [], ranges: [], start: "", end: "", note: "", teacher: "", parity: "",
startWeek: 0, endWeek: 0, period: 0, periodEnd: 0 };
for (var i = 0; i < cells.length; i++) pbEat(cells[i], st);
/* 裸数字定性质：本行还没有星期、也还没认出节次时，1~7 按星期收
*（「课名 | 1 | 08:20-09:45」的那种 1 是周一，不是第一节）；
*8~14 只能当节次；>14 当周次。判断顺序就是优先级，别调换。 */
for (var bn = 0; bn < st.bare.length; bn++) {
var num = st.bare[bn];
if (!st.days.length && !st.period && num >= 1 && num <= 7) { pbAddDay(st.days, String(num)); continue; }
if (!st.period && num >= 1 && num <= 14) { st.period = num; st.periodEnd = num; continue; }
if (!st.startWeek && num > 14 && num <= 30) { st.startWeek = num; st.endWeek = num; }
}
/* 1.1.2 裸区间定性（见 pbEat 里的说明）。三条判据按可信度排：
*① 本行已经写了具体时间 → 「1-8」只可能是周次（时间都写全了没人再用节次描述）
*② 跨度 > 3 节 → 周次（连堂四节以上不现实）
*③ 上限 > 14 → 周次（一天没有 15 节课）
*剩下的 1-2 / 3-4 / 5-6 短跨度且没时间，才按节次收。 */
for (var ri = 0; ri < st.ranges.length; ri++) {
var rg = st.ranges[ri];
var asWeek = !!st.start || (rg.b - rg.a) > 3 || rg.b > 14;
if (asWeek) {
if (!st.startWeek && rg.b <= 30) { st.startWeek = rg.a; st.endWeek = rg.b; }
} else if (!st.period) { st.period = rg.a; st.periodEnd = rg.b; }
}
var name = "", rest = [];
if (st.texts.length) {
name = st.texts[0];
rest = st.texts.slice(1);
/* 空格拆行会把「线性代数」拆成两格——首格太短且后面还有余量时拼回去，
避免把课名后半段误判成老师 */
if (name.length <= 2 && rest.length && /^[\u4e00-\u9fa5]{2,6}$/.test(rest[0]) && st.texts.length >= 3) {
name = name + rest.shift();
}
}
for (var k = 0; k < rest.length; k++) {
var t = rest[k];
/* 1.1.2：地点判定优先于人名判定。旧实现先试「2~4 汉字即老师」，「操场」正好
*命中，于是地点进了老师槽、真老师被挤进教室槽（「大学体育 … 操场 赵六」→
*教室=赵六、老师=操场）。地点词先认，剩下的短汉字才当人名。 */
if (!st.note && pbIsPlace(t)) { st.note = t; continue; }
if (!st.teacher && /^[\u4e00-\u9fa5·]{2,4}$/.test(t)) { st.teacher = t; continue; }
if (!st.note && t.length <= 30) { st.note = t; continue; }
}
var o = { days: st.days.slice(), start: st.start, end: st.end, note: st.note, teacher: st.teacher };
if (st.parity) o.parity = st.parity;
if (st.startWeek) { o.startWeek = st.startWeek; o.endWeek = st.endWeek; }
if (st.period) { o._period = st.period; o._periodEnd = st.periodEnd; }
if (!name) {
/* 没课名：带时间/星期/节次的是「这一格的碎片」，交给上一条；纯垃圾直接跳过 */
if (st.days.length || st.start || st.period) return { orphan: o };
return { skip: true };
}
if (PB_HEAD.test(name)) return { skip: true };
o.text = name.slice(0, 30);
/* 课表结构信号：有这几样才像课表。什么都没、名字又是长句的，八成是粘错了文字 */
o._sig = !!(st.days.length || st.start || st.period || st.startWeek || st.note || st.teacher);
return { item: o };
}
function pbSame(a, b) {
if (!a || !b) return false;
return a.text === b.text &&
(a.start || "") === (b.start || "") &&
(a.end || "") === (b.end || "") &&
(a.note || "") === (b.note || "") &&
(a._period || 0) === (b._period || 0);
}
/* 整段文字 → { items, misses }。misses 只收「看得出是课但没认出来」的行，
*表头/空行不计（否则提示里全是噪音，「6 处没认出」会把用户吓退）。 */
function parsePastedCourse(text) {
var blocks = LocalNLU.splitCourseBlocks ? LocalNLU.splitCourseBlocks(text) : String(text || "").split(/\r?\n/);
var items = [], misses = [], sigCount = 0;
/* 1.1.2：分组标题（【周一】/ Monday 式排版）记住的星期。后面没自己写星期的
*条目一律继承它——AI 转录「一天一组」时，旧实现让整组课全丢星期。 */
var group = null;
(blocks || []).forEach(function (line) {
var r = pbLine(line);
if (r.skip) return;
if (r.group) { group = r.group; return; }
if (r.orphan) {
var last = items[items.length - 1];
var o = r.orphan, filled = false;
if (last) {
if (o.days && o.days.length) {
o.days.forEach(function (d) { if (last.days.indexOf(d) < 0) { last.days.push(d); filled = true; } });
}
if (o.start && !last.start) { last.start = o.start; last.end = o.end; filled = true; }
if (o._period && !last._period) { last._period = o._period; last._periodEnd = o._periodEnd; filled = true; }
if (o.note && !last.note) { last.note = o.note; filled = true; }
if (o.teacher && !last.teacher) { last.teacher = o.teacher; filled = true; }
}
if (!filled) misses.push(String(line || "").trim().slice(0, 20));
return;
}
var it = r.item;
/* 1.2.1（用户真实课表截图）：「软件项目综合实训(非本周)」「[非本周] xxx」——
*课表上的「本周不上」标记被当成课名的一部分，落库后课表页和生成的待办都叫
*「xxx(非本周)」。剥出来放进备注，名字干净、信息也没丢。 */
var nonWk = String(it.text || "").match(/[（(\[]\s*(非本周|本周不上|停课)\s*[)）\]]/);
if (nonWk) {
var kept = String(it.text).replace(nonWk[0], "").replace(/\s+/g, " ").trim();
if (kept) {
it.text = kept;
if (!it.note) it.note = nonWk[1];
}
}
/* 继承分组标题的星期（自己写了星期的不会被覆盖） */
if (group && !(it.days && it.days.length)) {
it.days = group.slice();
it._sig = true;
}
if (it._sig) sigCount++;
/* 同一门课在好几行（AI 按天一行）→ 合并成一条多天，面板里少点几次 */
var prev = items[items.length - 1];
if (prev && pbSame(prev, it)) {
it.days.forEach(function (d) { if (prev.days.indexOf(d) < 0) prev.days.push(d); });
if (!prev.teacher) prev.teacher = it.teacher;
if (prev.parity === undefined && it.parity !== undefined) prev.parity = it.parity;
return;
}
items.push(it);
});
/* 一句闲聊粘进来也会被当成「一门课」。要求整段至少有一处课表特征（时间/星期/节次/周次/
*教室/老师），或条数够多像一张课表，否则返回空让页面提示。
*1.1.2：整段有课表特征时，没特征的条目按「没认出」上报、不进列表；全无特征但条数够多
*才按「纯课名列表」保留（用户就是想手工点星期）。 */
if (!sigCount) {
if (items.length < 3) items = [];
} else {
var keep = [];
items.forEach(function (it) {
/* 有课表特征的一律留；没特征但也不像口语的也留（「线性代数」这种纯课名列表，
*用户就是想手工点星期）；只有「没特征 + 一看是句人话」才当杂行上报。
*黑名单只收最常见的几种开头，宁可漏拦也不误杀——「交通工程概论」不能被「交」拦掉。 */
if (it._sig || !PB_GARBAGE.test(String(it.text || ""))) keep.push(it);
else misses.push(String(it.text || "").trim().slice(0, 20));
});
items = keep;
}
items = items.map(function (it) {
delete it._sig;
it.days = (it.days || []).slice().sort(function (a, b) { return a - b; });
if (!it.start) { delete it.start; delete it.end; }
if (!it.end) delete it.end;
if (!it.note) delete it.note;
if (!it.teacher) delete it.teacher;
if (!it.parity) delete it.parity;
if (!it._period) { delete it._period; delete it._periodEnd; }
if (!it.startWeek) { delete it.startWeek; delete it.endWeek; }
return it;
});
return { items: items, misses: misses };
}
/* "HH:MM" 分钟 → 命中最先开始的节次下标（无节次返回 -1） */
function matchSlot(slots, start) {
if (!start || !Array.isArray(slots) || !slots.length) return -1;
var min = hhmmToMin(start);
var best = -1, bestDiff = 1e9;
slots.forEach(function (sl, i) {
if (!sl || !sl.start) return;
var diff = Math.abs(hhmmToMin(sl.start) - min);
if (diff < bestDiff) { bestDiff = diff; best = i; }
});
return best;
}
/* W13：从某节起到 end 横跨几节。按重叠判据（这一节在课程结束前开始就算占用），
*相邻两节空档 > 90 分钟（午休）断开——旧判据要求整节落在课程内，作息差 10 分钟就少算一格。 */
function spanOfSlots(slots, start, end, slotIdx) {
if (!Array.isArray(slots) || !end || slotIdx < 0) return 1;
var sM = hhmmToMin(start), eM = hhmmToMin(end);
if (!(eM > sM)) return 1;
var span = 0, prevE = -1;
for (var i = slotIdx; i < slots.length; i++) {
var sl = slots[i];
if (!sl || !sl.start) continue;
var slS = hhmmToMin(sl.start), slE = hhmmToMin(sl.end || sl.start);
if (slS >= eM) break;
if (prevE >= 0 && slS - prevE > 90) break;
span++; prevE = Math.max(prevE, slE);
}
return Math.max(1, span);
}
/* 1.1.2 真机反馈（用户 10-28 课表粘贴导入）：
*导入的作息和当前节次表对不上时，提前说一声。
*不说的话，用户只会看到「课贴错行 / 少了半节」，根本想不到是「节次设置里的作息不是自己学校的」。
*判据只取「课程开始时间 vs 最近的节次开始时间」，差超过 8 分钟算一条；少于 2 条不提示
*（一门课抄错时间很正常，不值得弹提示）。返回 null 表示不用提示。 */
function slotDrift(items, schedule) {
var slots = (schedule && schedule.slots) || [];
if (!slots.length) return null;
var bad = [];
(items || []).forEach(function (it) {
if (!it || !it.start) return;
var sM = hhmmToMin(it.start);
var best = -1, bestDiff = 1e9;
for (var i = 0; i < slots.length; i++) {
var sl = slots[i];
if (!sl || !sl.start) continue;
var d = Math.abs(hhmmToMin(sl.start) - sM);
if (d < bestDiff) { bestDiff = d; best = i; }
}
if (best < 0 || bestDiff <= 8) return;
bad.push({ text: String(it.text || ""), at: it.start, slot: slots[best].start, name: slots[best].name || ("第" + (best + 1) + "节"), diff: bestDiff });
});
if (bad.length < 2) return null;
bad.sort(function (a, b) { return b.diff - a.diff; });
var top = bad[0];
return {
count: bad.length,
top: top,
text: "有 " + bad.length + " 门课的时间和你表的节次对不上（如「" + top.text + "」课表 " + top.at + "，你的" + top.name + "是 " + top.slot + "）。"
};
}
/* ---------- 1.1.2：按导入课表的时间「长出」节次作息 ----------
*课表的起止时间就是作息规律的证据：从最早一节起按「课长+课间」递推，遇到某门课的
*开始时间就对齐（大课间），空档只在饭点断开。判据是「回算」不是硬推——生成后拿每门
*课的起止去对节次起止，误差 ≤5 分钟算命中，命中率 ≥80% 才采用，否则换一组再试；
*全不中就返回 null（宁可不改，也不塞一份错的作息）。 */
function minToHHMM(m) {
m = Math.max(0, Math.round(m));
return pad(Math.floor(m / 60)) + ":" + pad(m % 60);
}
/* 饭点：午休 12-14 点、晚饭 17:10-19 点。只有落在饭点才算「本来就没课」。 */
function mealGap(m) {
return (m >= 12 * 60 && m < 14 * 60) || (m >= 17 * 60 + 10 && m < 19 * 60);
}
/* 1.2.4 真机「第 6 节应从 14:00 起」：算出来的下一节落进饭点就推到饭点末，
*否则顺着 12:05、12:50 排下去，下午整体早两小时且节次号还是对的，比跳号更难发现。
*L 非 0 时还管「跨进饭点」：11:45 起 45 分钟会吃到 12:30 的午休，这节不能排。
*只管算出来的时间，数据里真有的 12:30 课不动。 */
function mealGapEnd(m, L) {
if (m >= 12 * 60 && m < 14 * 60) return 14 * 60;
if (m >= 17 * 60 + 10 && m < 19 * 60) return 19 * 60;
/* 跨进饭点：课得在饭点前下课。午休边界留到 12:20——用户学校第 5 节 11:35-12:15，
*按 12:00 卡会把这节砍掉，上午只剩 4 节。 */
if (L) {
if (m < 12 * 60 && m + L > 12 * 60 + 20) return 14 * 60;
if (m < 17 * 60 + 10 && m + L > 17 * 60 + 10) return 19 * 60;
}
return m;
}
function buildSlotsFromSpans(spans, L, G, cap, minCount) {
var starts = [], i;
for (i = 0; i < spans.length; i++) if (starts.indexOf(spans[i].a) < 0) starts.push(spans[i].a);
starts.sort(function (a, b) { return a - b; });
var minStart = starts[0], maxEnd = 0;
for (i = 0; i < spans.length; i++) maxEnd = Math.max(maxEnd, spans[i].b);
/* 1.2.4：最早一门课在 08:40 之后（只识别到第 4 节，或整张表只有下午课）时往前回填上午，
*否则第 1 节写成 10:09、下午课全落进第 1-3 格，用户看着像「课表从第 4 节才开始」。
*跨饭点时退到饭点前，回填后节次数超过上限就放弃（宁可不回填，也不能把晚课挤掉）。 */
if (minStart > 8 * 60 + 40) {
var bf = minStart, gd = 0;
while (bf - (L + G) >= 8 * 60 && gd++ < 20) {
bf -= L + G;
if (bf >= 12 * 60 && bf < 14 * 60) bf = 12 * 60;
else if (bf >= 17 * 60 + 10 && bf < 19 * 60) bf = 17 * 60 + 10;
}
if (bf < minStart && Math.floor((maxEnd - bf) / (L + G)) + 1 <= cap) minStart = bf;
}
function covered(m) {
for (var j = 0; j < spans.length; j++) if (spans[j].a <= m && m < spans[j].b) return true;
return false;
}
var out = [], cursor = minStart, guard = 0;
while (cursor < maxEnd && out.length < cap && guard++ < 40) {
out.push({ name: "第" + (out.length + 1) + "节", start: minToHHMM(cursor), end: minToHHMM(cursor + L) });
var next = cursor + L + G;
if (next >= maxEnd) break;
var hit = -1;
for (i = 0; i < starts.length; i++) if (starts[i] >= next && starts[i] <= next + 20) { hit = starts[i]; break; }
if (hit > 0) { cursor = hit; continue; }
if (!covered(next) && !covered(next + 1)) {
var far = -1;
for (i = 0; i < starts.length; i++) if (starts[i] > next) { far = starts[i]; break; }
if (far > 0 && far - next > 20) {
var before = out.length;
/* 1.2.3 真机「早上五节变两节，第 3 节跳到 14:00」：旧实现在这里 cursor=far 跳过空档，
*识别到的课只覆盖上午前两节时，第 3 节就被搬到下午，节次号整段错位。节次必须连续：
*空档只能填不能跳，只在饭点断开。1.2.4：断在饭点≠丢节次，落进午休就推到 14:00 再填。 */
while (out.length < cap && next + L <= far) {
var mj = mealGapEnd(next, L);
if (mj + L > far) break;
next = mj;
out.push({ name: "第" + (out.length + 1) + "节", start: minToHHMM(next), end: minToHHMM(next + L) });
next += L + G;
}
/* 空档里只挤得出 1 节（多半是放学后的空堂，不是没识别到的课）：不填。
*填了会把它后面所有节次号顶后一位——课的时间没错，但用户在网格上会看到多一行空节。 */
if (out.length - before === 1) out.length = before;
cursor = far;
continue;
}
}
cursor = mealGapEnd(next, L);
}
/* F-8：识别到的课只到第 7 节，12 节刻度会缩成 7 行。minCount=原表节数，推完补到原节数。 */
var mn = Math.max(0, Math.floor(Number(minCount)) || 0);
if (out.length && out.length < mn && out.length < cap) {
cursor = Math.max(cursor + L, hhmmToMin(out[out.length - 1].end)) + G;
cursor = mealGapEnd(cursor, L);
while (out.length < mn && out.length < cap && cursor + L <= 24 * 60) {
out.push({ name: "第" + (out.length + 1) + "节", start: minToHHMM(cursor), end: minToHHMM(cursor + L) });
cursor = mealGapEnd(cursor + L + G, L);
}
}
return out;
}
function alignScore(slots, spans) {
if (!slots.length) return 0;
var hitS = 0, hitE = 0;
spans.forEach(function (sp) {
var okS = slots.some(function (sl) { return Math.abs(hhmmToMin(sl.start) - sp.a) <= 5; });
var okE = slots.some(function (sl) { return Math.abs(hhmmToMin(sl.end) - sp.b) <= 5; });
if (okS) hitS++;
if (okE) hitE++;
});
return (hitS + hitE) / (spans.length * 2);
}
function calibrateSlots(items, cap, minCount) {
var spans = [];
(items || []).forEach(function (it) {
if (!it || !it.start || !it.end) return;
var a = hhmmToMin(it.start), b = hhmmToMin(it.end);
if (b > a) spans.push({ a: a, b: b });
});
if (spans.length < 2) return null;
var cands = [[40, 5], [45, 5], [45, 10], [40, 10], [50, 10], [35, 5], [42, 5], [50, 5]];
/* 1.2.4：数据自证的一组排最前——最短一节课≈课长，相邻开始时间的众数差≈周期，相减即课间。
*作息千差万别（45+0 连排、40+5、50+10），硬试 8 组常漏，漏了就 null、整表贴错行。 */
var dmin = 1e9, dh = {}, pk = 0, pv = 0, kk, ii, st = [];
for (ii = 0; ii < spans.length; ii++) {
kk = spans[ii].b - spans[ii].a;
if (kk >= 25 && kk <= 60 && kk < dmin) dmin = kk;
if (st.indexOf(spans[ii].a) < 0) st.push(spans[ii].a);
}
st.sort(function (a, b) { return a - b; });
for (ii = 1; ii < st.length; ii++) { kk = st[ii] - st[ii - 1]; if (kk >= 25 && kk <= 70) dh[kk] = (dh[kk] || 0) + 1; }
for (kk in dh) if (dh[kk] > pv) { pv = dh[kk]; pk = +kk; }
/* 周期证据（相邻两节开始时间之差）够硬时，自证的那组排最前；只有课长没有周期证据时
*把连排 [课长,0] 放最后兜底——没有任何课间也能贴上，但误差会逐节累积。 */
if (dmin < 1e9 && pk >= dmin && pk - dmin <= 30) cands.unshift([dmin, pk - dmin]);
else if (dmin < 1e9) cands.push([dmin, 0]);
/* 取分数最高的候选。原来「第一个 ≥0.8 就返回」，50+10 的作息会被 45+5 以 0.83 抢先命中，
*下午第 2 节起偏 10 分钟并一路累积。同分再比总误差（比命中计数细），
*最后偏好正常课间（3-15 分钟）——课间 0 会把节次粘成一串，每节都差几分钟。 */
var best = null;
for (var i = 0; i < cands.length; i++) {
var slots = buildSlotsFromSpans(spans, cands[i][0], cands[i][1], cap || 15, minCount || 0);
if (slots.length < 2) continue;
var score = alignScore(slots, spans), err = 0;
spans.forEach(function (sp) {
var ds = 999, de = 999;
slots.forEach(function (sl) {
var a = Math.abs(hhmmToMin(sl.start) - sp.a), b = Math.abs(hhmmToMin(sl.end) - sp.b);
if (a < ds) ds = a;
if (b < de) de = b;
});
err += ds + de;
});
var cand = { slots: slots, lesson: cands[i][0], gap: cands[i][1], score: score, err: err, ok: cands[i][1] >= 3 && cands[i][1] <= 15 };
if (!best || score > best.score + 1e-9 ||
(score > best.score - 1e-9 && (err < best.err - 0.5 || (err < best.err + 0.5 && cand.ok && !best.ok)))) best = cand;
}
if (!best || best.score < 0.8) return null;
delete best.err;
delete best.ok;
return best;
}
/* ---------- F-7/F-8：按导入课时把节次表补齐到真正需要的高度 ----------
*条目算「真正需要几节」（取最大），不够按「末节时长+课间」递推补节：节次区间优先
*（_period~_periodEnd 最准），其次时间反推（空档>90 分钟视为午休）。超 cap 或 24:00 停。
*返回 { slots, changed, added }，没补就原样返回。 */
function ensureSlots(slots, items, cap) {
var base = (Array.isArray(slots) ? slots : []).filter(function (s) { return s && s.start; });
var C = cap || MAX_SLOTS;
if (!base.length) return { slots: slots, changed: false, added: 0 };
var last = base[base.length - 1];
var lastDur = Math.max(30, hhmmToMin(last.end || last.start) - hhmmToMin(last.start));
var gap = base.length >= 2
? hhmmToMin(base[base.length - 1].start) - hhmmToMin(base[base.length - 2].start) - lastDur
: 10;
if (!(gap > 0 && gap < 120)) gap = 10;
/* 虚拟第 n 节（n >= base.length）的开始分钟：按末节 + 课间递推 */
function virtStart(n) {
var m = mealGapEnd(hhmmToMin(last.end || last.start) + gap, lastDur);
for (var k = base.length; k < n; k++) m = mealGapEnd(m + lastDur + gap, lastDur);
return m;
}
function slotStart(n) { return n < base.length ? hhmmToMin(base[n].start) : virtStart(n); }
var need = base.length;
(items || []).forEach(function (it) {
if (!it) return;
var slot = slotOfItem(it, { slots: base });
if (slot < 0 && it._period) {
/* F-7（版本F）：节次号超出当前节次表（「第8节」但表只有 7 节）时 slotOfItem
*返回 -1——而这恰恰是最需要补节的场景。按序号虚拟定位（与 slotOfItem
*的 pIdx 兜底同口径），让下面的补节逻辑能算出需求。 */
var p = Math.floor(Number(it._period));
if (p >= 1 && p <= C) slot = p - 1;
}
if (slot < 0) return;
var want = 1;
/* 节次区间需求：pSlot 是「照节次号在表里找」的定位——表里查无该节名（pSlot<0，
*虚拟定位场景）也接受，只拒绝「表里有明确不同定位」的错位防呆 */
var pSlot = it._period ? slotOfItem({ _period: it._period }, { slots: base }) : -2;
if (it._period && it._periodEnd && it._periodEnd > it._period && (pSlot === slot || pSlot < 0)) {
want = it._periodEnd - it._period + 1;              /* ① 节次区间 */
} else if (it.start && it.end) {                       /* ② 时间反推 */
var sM = hhmmToMin(it.start), eM = hhmmToMin(it.end);
if (eM > sM) {
var n = 0, prevE = -1, idx = slot;
while (idx < C) {
var st = slotStart(idx);
if (st >= eM) break;
if (prevE >= 0 && st - prevE > 90) break;        /* 午休断开 */
var en = idx < base.length ? hhmmToMin(base[idx].end || base[idx].start) : st + lastDur;
n++; prevE = Math.max(prevE, en); idx++;
}
want = Math.max(1, n);
}
}
if (slot + want > need) need = slot + want;
});
if (need <= base.length) return { slots: slots, changed: false, added: 0 };
var out = base.slice();
var cursor = mealGapEnd(hhmmToMin(last.end || last.start) + gap, lastDur);
while (out.length < Math.min(need, C) && cursor + lastDur <= 24 * 60) {
out.push({ name: "第" + (out.length + 1) + "节", start: minToHHMM(cursor), end: minToHHMM(cursor + lastDur) });
cursor = mealGapEnd(cursor + lastDur + gap, lastDur);
}
return { slots: out, changed: out.length > base.length, added: out.length - base.length };
}
/* 条目的节次定位（确认面板预选与落库共用同一套规则，两处各写一套必然走偏）。
*1.1.2 自检：原注释写「节次比时间准」，代码却是 matchSlot(时间) 在前——而它有 start 就
*一定返回节次，_period 永远轮不到。现在按原意排：① _slot 面板点选 ② _period 照抄
*③ 时间反推。 */
function slotOfItem(it, schedule) {
var slots = (schedule && schedule.slots) || [];
if (!it || !slots.length) return -1;
var slot = -1;
if (it._slot !== undefined && it._slot !== null && it._slot >= 0 && it._slot < slots.length) slot = it._slot;
if (slot < 0 && it._period) {
/* 1.1.2 真机反馈：默认作息里第 1 行是「早读」，数组下标比节次号小 1，
*于是「第8节」落到第 7 行、「第1-2节」整体上移。改为先按名字找「第N节」，
*找不到（用户把节次名改成了「一二三」之类）才退回下标推算。 */
var p = Math.floor(Number(it._period));
for (var pi = 0; pi < slots.length; pi++) {
var nm = String((slots[pi] && slots[pi].name) || "");
if (nm === "第" + p + "节" || nm === p + "节" || nm === String(p)) { slot = pi; break; }
}
if (slot < 0) {
var pIdx = p - 1;
if (pIdx >= 0 && pIdx < slots.length) slot = pIdx;
}
}
if (slot < 0) slot = matchSlot(slots, it.start);
return slot;
}
/* W13 拍课表：OCR 识别条目（validateOcrItems 形状）→ 日程条目。
*course 模式按 start 贴最近节次 + 跨节 span；free 模式起止时间直用。
*缺 days / 贴不上节次 / 无起始时间 → null（调用方计数跳过）。 */
/* 作息被整张替换后，面板按旧作息算的节次号（_slot）会失效（15:45 的课落到 14:45 那节）。
*按条目自己的开始时间在新作息里重找。 */
function remapPickSlots(items, oldSlots, newSlots) {
(items || []).forEach(function (it) {
if (!it || it._slot === undefined || it._slot === null || it._slotTouched) return;
var o = (oldSlots || [])[it._slot];
var n = matchSlot(newSlots, it.start || (o && o.start) || "");
if (n >= 0) it._slot = n;
});
return items;
}
function ocrItemToScheduleItem(it, schedule, colorIdx) {
if (!it || !schedule) return null;
var days = Array.isArray(it.days) && it.days.length ? it.days.slice() : [];
if (!days.length) return null;
var sch = schedule;
var maxW = sch.termWeeks || 9999;
var item = {
id: uid("it_"),
text: String(it.text || "").trim().slice(0, 30) || "课程",
days: days,
parity: it.parity === "odd" || it.parity === "even" ? it.parity : "",
startWeek: Math.min(Math.max(Math.floor(Number(it.startWeek)) || 1, 1), maxW),
endWeek: Math.min(Math.floor(Number(it.endWeek)) || maxW, maxW),
place: String(it.note || "").slice(0, 30),
teacher: String(it.teacher || "").slice(0, 20),
note: "",
color: (colorIdx || 0) % PALETTE.length
};
if ((sch.mode || "course") === "course") {
var slot = slotOfItem(it, sch);
if (slot < 0) return null;
item.slot = slot;
/* 1.1.2 真机反馈（用户 10-28）：「系统遵循了默认的每节课时间，没有把原表格里
*每节课的开始和结束时间导进去」。网格位置靠 slot，但原表的起止时间是事实来源：
*存下来后面才能重算作息、也才能在详情里显示「这门课其实是 8:20-11:30」。 */
if (it.start) { item.start = it.start; if (it.end) item.end = it.end; }
/* 跨节：先按起止时间算，算不出来（没时间 / 时间对不上节次）再用节次区间，
*这样「只有第1-2节」的条目也能正确占两节，不会只占一格 */
var sp = spanOfSlots(sch.slots, it.start || "", it.end || "", slot);
/* F-7（版本F 2026-10-31）：节次区间优先——_period/_periodEnd 是照抄课表左列的节次号，
*比时间反推准（slotOfItem 注释同口径）。原实现只在时间反推 sp<=1 时才用节次，
*时间与作息部分重叠（sp=2）时连堂被截成 2 节（用户真机：1-4 节只合并到第 2 节）。
*时间反推只在没有节次号时兜底。 */
if (it._period && it._periodEnd && it._periodEnd > it._period &&
slotOfItem({ _period: it._period }, sch) === slot) {
sp = it._periodEnd - it._period + 1;
}
item.span = Math.max(1, Math.min(sp, Math.max(sch.slots.length - slot, 1)));
} else {
if (!it.start) return null;
item.start = it.start;
item.end = it.end || "";
}
return item;
}
/* 1.1.1-N2：云函数返回的 reason → 用户能看懂的一句话（两页同源）。
*旧实现所有失败都归成「识别失败？试试粘贴导入」，用户和我们都没法判断
*到底是没配 Key、图太大还是内容被拦。 */
var SCAN_FAIL_TEXT = {
"no-key": "云端还没配置识别服务，暂用粘贴文字导入",
"bad-input": "图片链接无效，重新选一张图或粘贴文字导入",
"invalid-items": "图里的文字没构成课程表，换张更正的截图或粘贴文字导入",
"upstream-timeout": "识别超时了（图太大或网络慢），重试或粘贴文字导入",
/* 1.1.1-N2b：总预算用完（三轮都没在云函数限额内跑完）——跟「超时」分开说，
因为这条是要用户「裁小一点」而不是「再等等」 */
"budget-out": "这张图格子太多、识别没跑完，试着只截半周，或粘贴文字导入",
"upstream-error": "识别服务暂时不可用，稍后再试或粘贴文字导入",
"upstream-fail": "识别服务暂时不可用，稍后再试或粘贴文字导入"
};
function scanFailText(reason) {
return SCAN_FAIL_TEXT[reason] || "没认出来，换张图或粘贴文字导入";
}
/* ---------- 常规模式时间轴布局（W12 版本，纯函数可测） ---------- */
var AXIS_START_H = 7;    /* 时间轴 07:00 起 */
var AXIS_END_H = 23;     /* 23:00 止 */
var AXIS_ROW_H = 44;     /* 每小时行高 px */
/* free 模式周时间轴：把某周条目映射到「列=星期、行=小时轴」的绝对定位块。
*shiftFilter（W13）：null/-1=全部；>=0 时只显示「不限班次」或该班次条目。返回
*{ rows:[{label,h}], gridH, byDay:[{dayIdx, blocks:[{id,text,sub,top,height,bg,tx,onWeek}]}] }。
*无 start 跳过；end 缺省 45 分钟；重叠时半宽并排（同列同槽第 2+ 条右移）。 */
function freeTimeAxis(schedule, week, dates, palette, shiftFilter) {
var rows = [];
for (var h = AXIS_START_H; h < AXIS_END_H; h++) rows.push({ label: pad(h) + ":00", h: h });
var gridH = (AXIS_END_H - AXIS_START_H) * AXIS_ROW_H;
var pal = palette || PALETTE;
var byDay = [];
for (var d = 0; d < 7; d++) {
var dayIdx = DAY_ORDER[d];
var blocks = [];
(schedule.items || []).forEach(function (it) {
/* W13 班次过滤：不限(-1/未标)恒显示，其余按所选班次筛 */
if (shiftFilter != null && shiftFilter >= 0) {
var sh = it.shift == null ? -1 : it.shift;
if (sh >= 0 && sh !== shiftFilter) return;
}
var matched = Array.isArray(it.days) && it.days.indexOf(dayIdx) >= 0;
var on = itemOn(it, week, dayIdx);
if (!matched) return;
if (!on && !it.start) return;
if (!it.start && !it.slot) { /* 无时间信息条目不进时间轴 */ }
if (!it.start) return;
var sM = hhmmToMin(it.start);
var eM = it.end ? hhmmToMin(it.end) : Math.min(sM + 45, AXIS_END_H * 60);
if (eM <= sM) eM = Math.min(sM + 45, AXIS_END_H * 60);
var axis0 = AXIS_START_H * 60;
var top = (sM - axis0) / 60 * AXIS_ROW_H;
var height = Math.max(26, (eM - sM) / 60 * AXIS_ROW_H - 3);
var p = pal[(it.color || 0) % pal.length];
blocks.push({
id: it.id, text: it.text,
sub: [it.place ? "@" + it.place : "", it.teacher].filter(Boolean).join(" "),
top: Math.max(0, top), height: height, bg: p.bg, tx: p.tx,
onWeek: on, start: it.start, end: it.end || ""
});
});
/* 同列重叠：按 start 排序，重叠的块半宽并排（奇数序左半、偶数序右半） */
blocks.sort(function (a, b) { return hhmmToMin(a.start) - hhmmToMin(b.start); });
var lanes = [];
blocks.forEach(function (b) {
var lane = lanes.findIndex(function (l) { return hhmmToMin(l.end) <= hhmmToMin(b.start); });
if (lane < 0) { lanes.push({ start: b.start, end: b.end, blocks: [b] }); b._lane = lanes.length - 1; }
else { lanes[lane].blocks.push(b); b._lane = lane; }
});
var laneCount = lanes.length;
blocks.forEach(function (b) {
if (laneCount > 1) {
b._half = true;
b._left = b._lane % 2 === 0;
}
delete b._lane;
});
byDay.push({ dayIdx: dayIdx, laneCount: laneCount, blocks: blocks });
}
return { rows: rows, gridH: gridH, byDay: byDay, rowH: AXIS_ROW_H, axisStart: AXIS_START_H };
}
module.exports = {
PALETTE: PALETTE, MAX_SLOTS: MAX_SLOTS, DAY_CH: DAY_CH, DAY_ORDER: DAY_ORDER,
list: list, get: get, save: save, remove: remove,
parseDate: parseDate, dateKey: dateKey, dateAddDays: dateAddDays,
mondayOf: mondayOf, today: today, weekDates: weekDates, currentWeek: currentWeek,
itemOn: itemOn, expandDay: expandDay, currentSlot: currentSlot, hhmmToMin: hhmmToMin,
presets: presets, presetSlots: presetSlots, fromPreset: fromPreset,
toWeekTodoEvents: toWeekTodoEvents,
toCourseTodoEvents: toCourseTodoEvents,
dropTodosOf: dropTodosOf,
applyItemTime: applyItemTime, termEnd: termEnd, weeksBetween: weeksBetween,
termMonday: termMonday, itemRange: itemRange,
parseCourseLine: parseCourseLine, matchSlot: matchSlot,
parseCourseText: parseCourseText, parsePastedCourse: parsePastedCourse,
spanOfSlots: spanOfSlots, slotOfItem: slotOfItem, remapPickSlots: remapPickSlots, slotDrift: slotDrift, calibrateSlots: calibrateSlots, ocrItemToScheduleItem: ocrItemToScheduleItem,
ensureSlots: ensureSlots, buildSlotsFromSpans: buildSlotsFromSpans,
AI_OCR_PROMPT: AI_OCR_PROMPT,
scanFailText: scanFailText,
freeTimeAxis: freeTimeAxis
};

/* ============================================================
 utils/remindlib.js —— A2 到点提醒（纯函数、node 可测）
 collectReminders(events)：从全量事件里收集「需要推送到云端」的提醒条目
   条件：todo 类型 + remind===true（用户明确开启）+ 未完成 + 有未来语义的时间点
   输出：[{ id, dueTs, text(≤20字) }] 按 dueTs 升序 —— 即 taskRemind 云函数 sync 的 items 契约
 ============================================================ */
var Repeat = require("./repeat.js");

/* 1.1.2（用户 10-28）：课表生成的待办改成了 weekly 循环，它们没有固定 dueTs。
 提醒是个「时刻」，循环待办是个「规则」，两者之间要算一次「下一次到期」。
 只处理带 start("HH:mm") 的规则；算不出来（没写时间）就不进提醒队列。 */
function nextDueTs(ev, now) {
  var r = ev && ev.repeat;
  if (!r || !r.type) return null;
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(ev.start || ""));
  if (!m) return null;
  var hh = Number(m[1]), mi = Number(m[2]);
  var base = now ? new Date(now) : new Date();
  for (var k = 0; k <= 14; k++) {
    var d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + k, hh, mi, 0, 0);
    if (d.getTime() <= base.getTime()) continue;
    if (!Repeat.inRange(ev, d)) continue;      /* 结课之后自然不再提醒 */
    if (!Repeat.isDueToday(ev, d)) continue;   /* 周几不对 / 单双周不对 */
    if (Repeat.isDoneToday(ev, d)) continue;   /* 今天已经打过卡，下一周再说 */
    return d.getTime();
  }
  return null;
}

function collectReminders(events) {
  return (events || [])
    .filter(function (e) {
      return e && e.type === "todo"
        && e.remind === true
        && e.done !== true;
    })
    .map(function (e) {
      var ts;
      if (e.repeat && e.repeat.type) {
        ts = nextDueTs(e);
        if (ts === null) return null;
      } else {
        if (typeof e.dueTs !== "number" || !isFinite(e.dueTs)) return null;
        /* 已经过去的一次性待办不再进队列。sync 是「按 OPENID 整体替换」，
         把过期时间戳传上去，下一轮扫描会立刻补发一条迟到的提醒。 */
        if (e.dueTs <= Date.now()) return null;
        ts = e.dueTs;
      }
      var text = String(e.text || e.raw || "").trim();
      if (text.length > 20) text = text.slice(0, 19) + "…";   /* 订阅消息 thing 字段 ≤20 字符 */
      return { id: e.id, dueTs: ts, text: text };
    })
    .filter(Boolean)
    .sort(function (a, b) { return a.dueTs - b.dueTs; });
}

/* D1：推送时间归一化——只接受 "HH:mm"（00:00~23:59），非法回落默认值 */
function normalizePushTime(v, fallback) {
  var fb = (typeof fallback === "string" && /^\d{2}:\d{2}$/.test(fallback)) ? fallback : "07:00";
  if (typeof v !== "string" || !/^\d{1,2}:\d{1,2}$/.test(v)) return fb;
  var parts = v.split(":");
  var h = parseInt(parts[0], 10), m = parseInt(parts[1], 10);
  if (h > 23 || m > 59) return fb;
  var pad = function (n) { return n < 10 ? "0" + n : "" + n; };
  return pad(h) + ":" + pad(m);
}

module.exports = { collectReminders: collectReminders, normalizePushTime: normalizePushTime, nextDueTs: nextDueTs };

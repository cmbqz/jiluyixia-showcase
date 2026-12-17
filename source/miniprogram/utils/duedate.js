/* duedate.js —— 待办的时间归一与到期判定（1.2.0）
*用户口径（2026-10-28）：「今日待办」只看今天是不是它该做的日子，
*不看它是什么时候建的。创建时间只排序，不判归属。
*一份实现，五处消费：今日列表、全部列表、周视图、日历、统计。
*页面里不许再各写一套「今天该不该出现」。
*三个量：
*计划日 due/dueTs   —— 单次的到期日
*执行窗口 from~to   —— 从哪天到哪天有效
*周期规则 repeat    —— 窗口内哪些日子激活（每天/每周几/隔N小时）
 */

var Repeat = require("./repeat.js");

var MIN_TS = 946684800000;   /* 2000-01-01：早于此的时间戳一律视为无效（老 bug 产物） */

function p2(n) { return n < 10 ? "0" + n : String(n); }

/* YYYY-MM-DD（本地时区，不用 toISOString——它会按 UTC 切日，东八区晚上会少一天） */
function ymd(d) {
  if (!(d instanceof Date)) d = new Date(d);
  if (!isFinite(d.getTime())) return "";
  return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
}

/* 当天零点 */
function dayStart(d) {
  if (!(d instanceof Date)) d = new Date(d);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/* ---------- 一、输入归一：数字与日期单位之间的空格 ----------
*「11 月 3 号」里的空格让 /(\d{1,2})月(\d{1,2})[号日]/ 整条失配：
*月份丢 → 只剩「3 号」→ 算成本月 3 号（可能已过去一个月）；
*「11 月」没被消费 → 变成待办名的一部分。
*输入法在数字后补空格、以及从微信聊天记录里复制，都会带出这种写法。
*归一放在解析入口最前面，下游所有正则一次性受益。 */
function normalizeDateSpace(s) {
  var t = String(s || "");
  /* 数字 + 空白 + 单位（空白含全角空格 \u3000、不换行空格，\s 已覆盖） */
  t = t.replace(/(\d)\s+([月日号点时])/g, "$1$2");
  /* 单位 + 空白 + 数字：「11月 3 号」 */
  t = t.replace(/([月日号])\s+(\d)/g, "$1$2");
  /* 点钟 + 空白 + 分钟：「8 点 30」 */
  t = t.replace(/([点时])\s+(\d)/g, "$1$2");
  return t;
}

/* ---------- 二、日期文字 → 时间戳 ----------
*用途：AI 链只回了一句中文（「11月3日」「明天 18:00」）而没给 ts，
*或老数据只有 due 文字没有 dueTs。旧实现此时 dueTs 留空，
*「今日」判定就退回创建日 = 今天 → 所有带日期的待办一起挤进今天。
*只认明确形态，认不出返回 null（走「未排期」），绝不猜成今天。 */
function dueTextToTs(text, baseTs) {
  var s = normalizeDateSpace(String(text || "")).trim();
  if (!s) return null;
  var base = new Date(baseTs || Date.now());
  if (!isFinite(base.getTime())) base = new Date();
  var d = dayStart(base);
  var hit = false;

  var m;
  /* ① 相对日 */
  if (/^(大后天)/.test(s)) { d.setDate(d.getDate() + 3); hit = true; }
  else if (/^(后天)/.test(s)) { d.setDate(d.getDate() + 2); hit = true; }
  else if (/^(明天|明日|听日)/.test(s)) { d.setDate(d.getDate() + 1); hit = true; }
  else if (/^(今天|今日)/.test(s)) { hit = true; }
  else if (/^(今晚|今夜)/.test(s)) { hit = true; }
  else if (/^(明晚)/.test(s)) { d.setDate(d.getDate() + 1); hit = true; }
  else if (/^(明早|明晨)/.test(s)) { d.setDate(d.getDate() + 1); hit = true; }
  else if (/^(周末)/.test(s)) {
    d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
    hit = true;
  } else if ((m = s.match(/^下(?:个)?周([一二三四五六日天])/))) {
    var CH = { "日": 0, "天": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6 };
    var target = CH[m[1]];
    var delta = (target - d.getDay() + 7) % 7;
    d.setDate(d.getDate() + delta + 7);   /* 「下周三」= 本周末之后那周的周三 */
    hit = true;
  } else if ((m = s.match(/^周([一二三四五六日天])/))) {
    var CH2 = { "日": 0, "天": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6 };
    var target2 = CH2[m[1]];
    d.setDate(d.getDate() + ((target2 - d.getDay() + 7) % 7));   /* 本周该日（已过则今天就是那天） */
    hit = true;
  }

  /* ② X月X日 / X月X号（带绝对年份优先——「2027年10月29日」不能被算成本年今天） */
  if (!hit && (m = s.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})月(\d{1,2})[号日]/))) {
    var yAbs = m[1] ? parseInt(m[1], 10) : 0;
    var mo = parseInt(m[2], 10), dy = parseInt(m[3], 10);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      /* 1.2.0 审计 B04：原来只按月日算当年，「2027年10月29日」落成今年今天。
         带 4 位年份就照年份来，且不再做「已过去→滚到明年」的修正。 */
      if (yAbs >= 2000 && yAbs <= 2100) {
        d = new Date(yAbs, mo - 1, dy);
      } else {
        var cand = new Date(d.getFullYear(), mo - 1, dy);
        /* 「12月」在 10 月看到 = 今年 12 月；「9月」在 10 月看到 = 已过去 → 明年 */
        if (cand.getTime() < d.getTime()) cand.setFullYear(cand.getFullYear() + 1);
        d = cand;
      }
      hit = true;
    }
  }
  /* ③ 上个月X号 / 上月X号（B10：此前整段落今日） */
  if (!hit && (m = s.match(/上(?:个)?月(?:的)?(\d{1,2})[号日]/))) {
    var dyU = parseInt(m[1], 10);
    if (dyU >= 1 && dyU <= 31) {
      d = new Date(d.getFullYear(), d.getMonth() - 1, dyU);
      hit = true;
    }
  }
  /* ④ 下个月X号 */
  if (!hit && (m = s.match(/下(?:个)?月(?:的)?(\d{1,2})[号日]/))) {
    var dy2 = parseInt(m[1], 10);
    if (dy2 >= 1 && dy2 <= 31) {
      d = new Date(d.getFullYear(), d.getMonth() + 1, dy2);
      hit = true;
    }
  }
  /* ⑤ 裸 X号（本月该日；已过去则算下月，避免刚建就显示逾期） */
  if (!hit && (m = s.match(/(\d{1,2})\s*[号日](?![分秒钟])/))) {
    var dy3 = parseInt(m[1], 10);
    if (dy3 >= 1 && dy3 <= 31) {
      var c2 = new Date(d.getFullYear(), d.getMonth(), dy3);
      if (c2.getTime() < d.getTime()) c2 = new Date(d.getFullYear(), d.getMonth() + 1, dy3);
      d = c2;
      hit = true;
    }
  }
  if (!hit) return null;

  /* ⑥ 时刻：HH:MM 优先，其次「下午3点」「8点半」 */
  var hh = -1, mi = 0;
  if ((m = s.match(/(\d{1,2})[:：](\d{2})/))) {
    hh = parseInt(m[1], 10); mi = parseInt(m[2], 10);
  } else if ((m = s.match(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里)?(\d{1,2})点(半|\d{1,2})?/))) {
    hh = parseInt(m[2], 10);
    if (m[3] === "半") mi = 30;
    else if (m[3]) mi = parseInt(m[3], 10);
    var seg = m[1] || "";
    if ((seg === "下午" || seg === "傍晚" || seg === "晚上" || seg === "夜里") && hh < 12) hh += 12;
    if (seg === "中午" && hh < 11) hh += 12;
    if (seg === "凌晨" && hh === 12) hh = 0;
  }
  if (hh < 0 || hh > 23 || mi < 0 || mi > 59) { hh = 0; mi = 0; }
  d.setHours(hh, mi, 0, 0);
  return d.getTime();
}

/* ---------- 三、取一条待办的到期时间戳 ----------
*优先存好的数字；没有就把 due 文字反解一次。两边都没有 → null（未排期） */
function dueTsOf(ev) {
  if (!ev) return null;
  var n = Number(ev.dueTs);
  if (isFinite(n) && n >= MIN_TS) return n;
  var t = dueTextToTs(ev.due, ev.ts);
  if (t != null) return t;
  /* 单次且完全没给日期 → 计划日按创建日（用户 10-28：「如果没给时间，默认就是今天」）。
*存量数据全是这一形态（老版本从不写 dueTs），不回落会让历史待办从「今日」集体消失。 */
  if (ev.date && /^\d{4}-\d{2}-\d{2}$/.test(ev.date)) {
    var pp = ev.date.split("-");
    return new Date(parseInt(pp[0], 10), parseInt(pp[1], 10) - 1, parseInt(pp[2], 10)).getTime();
  }
  return null;
}

/* ---------- 四、两个待办是不是「同一天」 ----------
*判重原来只比内容 + 规则 + 开始时间，于是「10月29号拿快递」和
*「11月3号拿快递」被判成重复，第二条直接录不进去。到期日必须参与。 */
function sameDue(a, b) {
  var ta = dueTsOf(a), tb = dueTsOf(b);
  if (ta != null && tb != null) return ymd(new Date(ta)) === ymd(new Date(tb));
  if (ta == null && tb == null) return true;   /* 都没排期：同内容同日期的确是同一条 */
  return false;
}

/* ---------- 五、这一天该不该出现 ----------
*唯一的归属判据。date 可传任意一天（周视图、日历都用它算）。 */
function isDueOn(ev, date) {
  if (!ev) return false;
  var d = date ? new Date(date) : new Date();
  if (!isFinite(d.getTime())) d = new Date();
  /* 循环（每天/每周几/隔N小时/每月X号）：引擎已含窗口与单双周判定 */
  if (ev.repeat && ev.repeat.type) return Repeat.isDueToday(ev, d);
  /* 长期（只有起止、无周期）：窗口内每天 */
  if (ev.from || ev.to) return Repeat.inRange(ev, d);
  /* 单次：计划日 = 当天 */
  var ts = dueTsOf(ev);
  if (ts == null) return false;   /* 未排期：只进「全部」 */
  return ymd(new Date(ts)) === ymd(d);
}

/* 已逾期天数（未完成且计划日已过）。当天以内返回 0 */
function overdueDays(ev, date) {
  var ts = dueTsOf(ev);
  if (ts == null || (ev && ev.done)) return 0;
  /* 2026-11-01 真机 A12：循环与长期待办永远没有「逾期」这回事。
   * 它们的 dueTs 是空的，dueTsOf 会回落到创建日，于是「每周一买菜」建完放两天，
   * 「全部待办」里就挂上「逾期 2 天」，副标题也从「每周一」被改写成「逾期 2 天」——
   * 一条正常的循环任务看起来像一条过期没做的事（用户当场以为它是单次待办）。
   * 循环有的是「今天该不该做」，由 Repeat.isDueToday 回答；长期看窗口。
   * 这两个类型直接归零，单次的逾期口径一个字节不动（w76/w84 基线）。 */
  if (ev && ((ev.repeat && ev.repeat.type) || ev.from || ev.to)) return 0;
  var today = dayStart(date ? new Date(date) : new Date());
  var due = dayStart(new Date(ts));
  var n = Math.round((today.getTime() - due.getTime()) / 86400000);
  return n > 0 ? n : 0;
}

/* 一行字用的到期文案：今天 / 明天 / 后天 / MM/DD / 未排期 */
function dueTextOf(ev, date) {
  /* 周期与长期先判：它们的「到期日」不是一个具体日子，写出来只会误导 */
  if (ev && ev.repeat && ev.repeat.type) {
    var de = "";
    try { de = Repeat.describe({ repeat: ev.repeat }); } catch (err) { de = ""; }
    return de ? String(de).split(" · ")[0] : "周期";
  }
  if (ev && (ev.from || ev.to)) return "长期";
  var ts = dueTsOf(ev);
  if (ts == null) return "未排期";
  var today = dayStart(date ? new Date(date) : new Date());
  var due = dayStart(new Date(ts));
  var diff = Math.round((due.getTime() - today.getTime()) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff === 2) return "后天";
  if (diff === -1) return "昨天";
  if (diff < -1) return "逾期 " + (-diff) + " 天";
  var d = new Date(ts);
  var md = (d.getMonth() + 1) + "/" + p2(d.getDate());
  return d.getFullYear() === today.getFullYear() ? md : d.getFullYear() + "/" + md;
}

/* 「全部」列表分段：today / tomorrow / week / later / unscheduled / overdue */
function periodOf(ev, date) {
  if (ev && (ev.repeat || ev.from || ev.to)) return "later";   /* 长期/周期不归单日段 */
  var ts = dueTsOf(ev);
  if (ts == null) return "unscheduled";
  var today = dayStart(date ? new Date(date) : new Date());
  var due = dayStart(new Date(ts));
  var diff = Math.round((due.getTime() - today.getTime()) / 86400000);
  if (diff < 0) return "overdue";
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  var weekEnd = new Date(today.getTime() + (6 - today.getDay()) * 86400000);   /* 本周日 */
  if (due.getTime() <= weekEnd.getTime()) return "week";
  return "later";
}

module.exports = {
  ymd: ymd,
  dayStart: dayStart,
  normalizeDateSpace: normalizeDateSpace,
  dueTextToTs: dueTextToTs,
  dueTsOf: dueTsOf,
  sameDue: sameDue,
  isDueOn: isDueOn,
  overdueDays: overdueDays,
  dueTextOf: dueTextOf,
  periodOf: periodOf,
  MIN_TS: MIN_TS
};

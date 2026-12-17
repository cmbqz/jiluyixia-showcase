/* billimport.js —— 账单导入内核（2026-10-25 版本H）
 用户确认走路线 A：CSV 文件导入。
 三条铁律，写死在架构里：
  1. **只进记账，绝不生成待办/习惯**。习惯是长期待办的投影（版本C 定的口径），
     外部账单要是也能生成习惯，待办列表会被几百条"2026-09-05 美团外卖"淹掉。
  2. **先预览，再落库**。任何自动识别都可能认错列，让用户看一眼再写，
     比事后一条条删强。
  3. **宁可跳过，不可瞎猜**。没日期、没金额、不计收支、未成交的行一律跳过，
     并如实报数——沉默地吞掉数据比报错更可怕。
 支持三种来源：微信 / 支付宝（列头固定，按签名认）/ 通用（银行，自动猜列 + 可手改）。
 */
var Gbk = require("./gbk.js");
var Parser = require("./parser.js");
var Store = require("./store.js");

var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64ToBytes(s) {
  s = String(s || "").replace(/[^A-Za-z0-9+/=]/g, "");
  var out = [], i = 0, n = s.length;
  while (i < n) {
    var c1 = B64.indexOf(s.charAt(i++));
    var c2 = B64.indexOf(s.charAt(i++));
    var c3 = B64.indexOf(s.charAt(i++));
    var c4 = B64.indexOf(s.charAt(i++));
    if (c1 < 0 || c2 < 0) break;
    out.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 >= 0) out.push(((c3 & 3) << 6) | c4);
  }
  return out;
}

/* ---------- CSV 解析：支持引号包裹的逗号与换行 ---------- */
/* 分隔符识别（2026-10-26）：不少记账软件/银行导出的「CSV」其实是 Tab 或分号分隔，
 只认逗号会把整份文件读成 1 列，直接判成"没表头"——整份导不进来。
 取前 8 行里出现次数最多的那个；一个都没有就还是逗号。 */
function guessDelim(s) {
  var head = s.split("\n").slice(0, 8).join("\n");
  var cands = [",", "\t", ";", "|"], best = ",", bestN = 0;
  for (var i = 0; i < cands.length; i++) {
    var n = head.split(cands[i]).length - 1;
    if (n > bestN) { bestN = n; best = cands[i]; }
  }
  /* 至少切出 2 列才算数；否则当逗号（单列文件后面会如实报"没表头"） */
  return bestN >= 2 ? best : ",";
}

function parseCSV(text) {
  var s = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  var DELIM = guessDelim(s);
  var rows = [], row = [], cur = "", q = false, i = 0, n = s.length;
  while (i < n) {
    var ch = s.charAt(i);
    if (q) {
      if (ch === '"') {
        if (s.charAt(i + 1) === '"') { cur += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      cur += ch; i++; continue;
    }
    if (ch === '"') { q = true; i++; continue; }
    if (ch === DELIM) { row.push(cur); cur = ""; i++; continue; }
    if (ch === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; i++; continue; }
    cur += ch; i++;
  }
  row.push(cur); rows.push(row);
  /* 整行全空的行丢掉（账单文件尾部常有空行）。
   2026-10-26：还要丢掉「只有分隔符」的垃圾行——切分符认成 Tab 时，
   一行 ",,," 会被当成 1 列非空数据，白白多报一条「跳过」。 */
  return rows.filter(function (r) {
    return r.join("").replace(/[\s,;|]/g, "") !== "";
  });
}

/* ---------- 找表头：账单文件头部有一堆元信息行 ----------
 微信约 8 行（"微信支付账单明细"/微信昵称/起止时间/导出类型/共 N 笔/分隔线…），
 支付宝更多（"支付宝交易记录明细查询"/账号/起始日期…约 24 行）。
 判定：一行里同时出现「金额」和（「时间」或「日期」），且非空列 ≥ 3。 */
function findHeaderRow(rows) {
  for (var i = 0; i < rows.length && i < 60; i++) {
    var r = rows[i];
    var filled = 0;
    r.forEach(function (c) { if (String(c).trim() !== "") filled++; });
    if (filled < 3) continue;
    var h = r.join(",");
    /* 2026-10-26：不少银行流水把金额列叫「发生额」/「借方发生额」，
       只认「金额」会把整份文件判成"没表头"，用户看着一头雾水。 */
    if (/(金额|发生额|借方|贷方|amount)/i.test(h) && /(时间|日期|date)/i.test(h)) return i;
  }
  return -1;
}

/* ---------- 判来源 ---------- */
function norm(s) { return String(s || "").replace(/\s/g, "").replace(/[（）]/g, "()"); }

function detectSource(cells) {
  var h = cells.map(norm).join(",");
  /* 2026-10-26 修：银行流水也有「当前状态」这一列（值写「交易成功」），
     老逻辑一见这四个字就判成微信账单，默修复户跟着记成"微信"。
     先把银行独有列（余额/借方/贷方/对方户名…）排除掉，再谈微信支付宝。 */
  var bankish = /余额|借方|贷方|对方户名|对方账号|凭证号|开户行|入账日期|币种/.test(h);
  if (!bankish && /交易号|商家订单号|交易来源地|资金状态|服务费/.test(h)) return "alipay";
  if (!bankish && /当前状态|交易单号|商户单号|支付方式|交易类型/.test(h)) return "wechat";
  return "generic";
}

var SOURCE_LABEL = { wechat: "微信账单", alipay: "支付宝账单", generic: "通用账单" };
var SOURCE_ACCOUNT = { wechat: "微信", alipay: "支付宝", generic: "银行卡" };

/* ---------- 认列：先精确匹配，再包含匹配 ---------- */
var COL_KEYS = {
  date:  ["交易时间", "付款时间", "交易创建时间", "交易日期", "记账日期", "入账日期",
          "发生日期", "交易发生时间", "日期", "时间"],
  amount:["金额(元)", "交易金额", "发生额", "金额"],
  /* 「类型」放最后：随手记/挖财这类记账软件导出的 CSV 用「类型」列装 支出/收入，
     没有「收/支」这种字眼。放前面会抢走微信的「交易类型」列（那列装的是"商户消费"）。 */
  dir:   ["收/支", "收支", "收付标志", "收支类型", "收付款类型", "收支标志",
          "资金流向", "借贷标志", "借贷", "方向", "类型"],
  desc:  ["商品名称", "商品说明", "商品", "交易内容", "摘要", "交易摘要", "备注"],
  /* 类目（2026-10-26）：记账软件导出的 CSV 通常带「父类别 / 子类别」，
     原来根本没有这一类键，用户那 1582 条于是全被关键词判成「其他」，
     统计页的支出构成只剩一个 100% 的「其他」，导入等于白导。
     子类别比父类别细，排前面。 */
  cat:   ["子类别", "二级分类", "父类别", "一级分类", "分类", "类别", "类目"],
  party: ["交易对方", "对方户名", "对方账户名", "收款方", "商户名称", "商户"],
  status:["当前状态", "交易状态", "状态"],
  /* 「不计入收支」标志列（2026-10-26）：记账软件用 1/是/Y 标记提现、零钱互转
     这类内部搬运。这类行没有收支语义，硬记进去会让支出虚高，
     用户那份 2205 行里就有 120 行属于此类。 */
  excl:  ["不计入收支"]
};

function pickCol(cells, keys) {
  var i, k;
  for (k = 0; k < keys.length; k++) {
    for (i = 0; i < cells.length; i++) {
      if (norm(cells[i]).indexOf(norm(keys[k])) === 0) return i;
    }
  }
  for (k = 0; k < keys.length; k++) {
    for (i = 0; i < cells.length; i++) {
      if (norm(cells[i]).indexOf(norm(keys[k])) >= 0) return i;
    }
  }
  return -1;
}

/* 部分银行（招行/中行等）不给收支标志列，而是「收入金额」「支出金额」两列，
 一行里只有一边有数。认出这两列就走双列模式，否则这些账单会整份被判"不计收支"。 */
var IN_KEYS  = ["收入金额", "存入金额", "收入", "存入", "贷方", "进账"];
var OUT_KEYS = ["支出金额", "支取金额", "支出", "支取", "借方"];

function mapColumns(cells, source) {
  var m = {};
  Object.keys(COL_KEYS).forEach(function (f) { m[f] = pickCol(cells, COL_KEYS[f]); });
  m.in = pickCol(cells, IN_KEYS);
  m.out = pickCol(cells, OUT_KEYS);
  /* 兜底：认不出日期就取第一列，认不出金额就取第二个含数字的列 */
  if (m.date < 0 && cells.length) m.date = 0;
  if (m.amount < 0) {
    for (var i = 1; i < cells.length; i++) {
      if (i !== m.date && /金额|amount/i.test(String(cells[i]))) { m.amount = i; break; }
    }
  }
  if (source === "alipay" && m.dir < 0 && m.amount >= 0) m.dir = -1;
  return m;
}

/* ---------- 单元格解析 ---------- */
function pad(n) { return n < 10 ? "0" + n : "" + n; }
function ymd(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function hms(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }

/* 日期：只认数字，绝不用 new Date(字符串) —— iOS 上会解析成 Invalid Date
 2026-10-26 用户真机反馈「导入只成功 3/4」：原来的正则只认「年在前」一种写法，
 其它常见写法整条记录连日期都拿不到，直接归到「无日期」被跳过。
 现在按下面 6 种依次尝试，命中即返回（不猜乱的，每种都有明确格式约束）：
   1. 2026-10-05 / 2026/10/5 / 2026.10.05 / 2026年10月5日
   2. 20261005（紧凑 8 位）
   3. 1759999999 / 1759999999000（秒 / 毫秒时间戳）
   4. 46300（Excel 日期序列号，1899-12-30 起算）
   5. 10/5/2026、5/10/2026（年在后；首段 >12 判为日在前）
   6. 10月5日、10-05（没年份，补当年；若落到明天以后则算去年）
 */
function parseDateCell(s) {
  s = String(s || "").trim();
  if (!s) return null;

  /* 时间部分先抠出来（三种写法共用），默认中午 12 点：
   用 0 点会在跨时区/夏令时边界上偶尔把日期挤到前一天，12 点最稳 */
  var tm = s.match(/(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*(\d{2}))?/);
  var hh = tm ? parseInt(tm[1], 10) : 12;
  var mi = tm ? parseInt(tm[2], 10) : 0;
  var ss = tm && tm[3] ? parseInt(tm[3], 10) : 0;
  if (hh > 23 || mi > 59 || ss > 59) { hh = 12; mi = 0; ss = 0; }

  function make(y, mo, dd) {
    if (!(y > 1900 && y < 2200)) return null;
    if (mo < 1 || mo > 12 || dd < 1 || dd > 31) return null;
    var d = new Date(y, mo - 1, dd, hh, mi, ss);
    if (isNaN(d.getTime())) return null;
    /* 2 月 30 日这种：Date 会自动进位，用回读校验挡住 */
    if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== dd) return null;
    return { ts: d.getTime(), date: ymd(d) };
  }

  /* 1. 年在前 */
  var m = s.match(/(\d{4})\s*[-\/\.年]\s*(\d{1,2})\s*[-\/\.月]\s*(\d{1,2})/);
  if (m) { var r1 = make(+m[1], +m[2], +m[3]); if (r1) return r1; }

  /* 2. 紧凑 8 位（前后不能紧挨数字，否则会切到时间戳中间） */
  m = s.match(/(?:^|[^\d])(\d{4})(\d{2})(\d{2})(?:[^\d]|$)/);
  if (m) { var r2 = make(+m[1], +m[2], +m[3]); if (r2) return r2; }

  /* 3. 时间戳（13 位毫秒 / 10 位秒） */
  m = s.match(/(?:^|[^\d])(\d{13}|\d{10})(?:[^\d]|$)/);
  if (m) {
    var ms = parseInt(m[1], 10);
    if (m[1].length === 10) ms *= 1000;
    var d3 = new Date(ms);
    if (d3.getFullYear() > 2000 && d3.getFullYear() < 2100) {
      return { ts: d3.getTime(), date: ymd(d3) };
    }
  }

  /* 4. Excel 序列号（整列只有这个数的场景；带小数的是同一天的时分） */
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    var days = Math.floor(parseFloat(s));
    if (days > 20000 && days < 80000) {
      var base = Date.UTC(1899, 11, 30) + days * 86400000;
      var dd4 = new Date(base);
      var r4 = make(dd4.getUTCFullYear(), dd4.getUTCMonth() + 1, dd4.getUTCDate());
      if (r4) return r4;
    }
  }

  /* 5. 年在后 */
  m = s.match(/(\d{1,2})\s*[-\/\.]\s*(\d{1,2})\s*[-\/\.]\s*(\d{4})/);
  if (m) {
    var a = +m[1], b = +m[2], y5 = +m[3];
    var r5 = a > 12 ? make(y5, b, a) : make(y5, a, b);
    if (r5) return r5;
    var r5b = a > 12 ? make(y5, a, b) : make(y5, b, a);   /* 两条路都试，别因为歧义整条丢掉 */
    if (r5b) return r5b;
  }

  /* 6. 没年份 */
  m = s.match(/(?:^|[^\d])(\d{1,2})\s*[月\-\/\.]\s*(\d{1,2})\s*日?/);
  if (m) {
    var mo6 = +m[1], day6 = +m[2], now6 = new Date();
    var r6 = make(now6.getFullYear(), mo6, day6);
    if (r6) {
      /* 落在明天以后 → 这份账单多半是去年的（导入历史账单常见） */
      if (r6.ts > now6.getTime() + 86400000) {
        var r6b = make(now6.getFullYear() - 1, mo6, day6);
        if (r6b) return r6b;
      }
      return r6;
    }
  }
  return null;
}

/* 金额：先剥掉 ¥ ￥ 千分位 空格 元，再从剩下的字符里抠出第一个数字。
 用「抠」而不是直接 parseFloat，是因为 GBK 里偶尔有解不出的字符（变「?」），
 卡在数字前面就会让整笔账被误判成"无金额"——这种沉默的丢数据最要命。 */
function parseAmountCell(s) {
  var t = String(s || "").replace(/[¥￥,，\s元]/g, "").replace(/[−–—]/g, "-");
  if (!t) return null;
  var m = t.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  var v = parseFloat(m[0]);
  if (isNaN(v) || !isFinite(v)) return null;
  return Math.round(v * 100) / 100;
}

/* 收支：支→支出，收→收入，"/"→不计收支（内部转账/提现） */
function parseDirCell(s) {
  var t = String(s || "").trim();
  if (!t || t === "/" || t === "／" || t === "-") return "";
  /* 2026-10-26：「不计收支」里也有个"支"字，先挡掉，否则转账/理财会被记成支出 */
  if (t.indexOf("不计") >= 0 || t.indexOf("其他") >= 0) return "";
  /* 银行流水常用「借/贷」或 DR/CR：个人账户里借方=钱出去，贷方=钱进来。
     必须在"支/收"之前判，否则「借方发生额」这种值直接被忽略，一律按支出记。 */
  if (t.indexOf("借") >= 0 || /^DR$/i.test(t)) return "expense";
  if (t.indexOf("贷") >= 0 || /^CR$/i.test(t)) return "income";
  if (t.indexOf("支") >= 0 || t.indexOf("付") >= 0 || t.indexOf("转出") >= 0) return "expense";
  if (t.indexOf("收") >= 0 || t.indexOf("转入") >= 0 || t.indexOf("入账") >= 0) return "income";
  return "";
}

/* 未成交的不记：交易关闭 / 支付失败 / 已撤销。
 注意「退款成功」不在此列——退款是真金白银回到账上，属于收入，
 与它在同一期账单里的那笔支出正好对上，跳过反而账对不平。 */
var BAD_STATUS = /(关闭|失败|撤销)/;
/* 「不计入收支」标志列的真值写法（1 / Y / 是 / √ 等） */
var EXCL_TRUE = /^(1|y|yes|true|是|√|✓)$/i;

function cleanText(s) {
  var t = String(s || "").trim();
  if (!t || t === "/" || t === "／" || t === "-") return "";
  return t.replace(/\s+/g, " ").slice(0, 40);
}

/* ---------- 用真实数据复核列映射 ----------
 用户真机反馈：2205 条全部跳过、收支合计都是 0。
 根因是「列名猜」太脆——不同软件列名千奇百怪，猜错一列就整份报废，
 而且报废得静悄悄（只报"跳过 N 条"）。
 这里改成：名字先猜一版，再拿前 60 行真实数据打分；
 分数太低就按内容重新找列，找不到就如实降级，绝不假装成功。 */
function colScore(rows, hi, idx, fn) {
  if (idx < 0) return 0;
  var hit = 0, tot = 0;
  for (var i = hi + 1; i < rows.length && tot < 60; i++) {
    var v = rows[i] ? rows[i][idx] : undefined;
    if (v === undefined || v === null) continue;
    var s = String(v).trim();
    if (!s) continue;
    tot++;
    if (fn(s)) hit++;
  }
  return tot ? hit / tot : 0;
}

function bestCol(rows, hi, skip, fn) {
  var width = 0, i;
  for (i = hi + 1; i < rows.length && i < hi + 40; i++) {
    if (rows[i] && rows[i].length > width) width = rows[i].length;
  }
  var best = -1, bestScore = 0;
  for (var c = 0; c < width; c++) {
    if (skip && skip.indexOf(c) >= 0) continue;
    var s = colScore(rows, hi, c, fn);
    if (s > bestScore) { bestScore = s; best = c; }
  }
  return { idx: best, score: bestScore };
}

var isAmount = function (s) { return parseAmountCell(s) !== null; };
var isDir = function (s) { return parseDirCell(s) !== ""; };

function refineMap(rows, hi, map) {
  var notes = [];

  if (colScore(rows, hi, map.date, parseDateCell) < 0.5) {
    var d = bestCol(rows, hi, [], parseDateCell);
    if (d.score >= 0.5) { map.date = d.idx; notes.push("日期列是按内容重新识别的"); }
  }
  if (colScore(rows, hi, map.amount, isAmount) < 0.5) {
    var a = bestCol(rows, hi, [map.date], isAmount);
    if (a.score >= 0.5) { map.amount = a.idx; notes.push("金额列是按内容重新识别的"); }
  }
  if (map.dir >= 0 && colScore(rows, hi, map.dir, isDir) < 0.5) {
    var dd = bestCol(rows, hi, [map.date, map.amount], isDir);
    if (dd.score >= 0.6) { map.dir = dd.idx; }
    else { map.dir = -1; notes.push("这份账单没有可用的「收/支」列"); }
  }
  return notes;
}

/* 千分位兜底（2026-10-26）：有的软件导出 "+3,000.00" 时不给字段加引号，
 CSV 切完就变成 "+3" 和 "000.00" 两列，金额直接缩水一千倍而且不报错。
 只在「列数刚好比表头多 1」且「金额列是 1~3 位整数、下一列正好 3 位数字」时合并，
 其余一律不动——宁可少猜，也不能把两列不相干的数拼起来。 */
function mergeThousand(r, headerLen, amountIdx) {
  if (amountIdx < 0 || r.length !== headerLen + 1) return r;
  var a = String(r[amountIdx] || "").trim();
  var b = String(r[amountIdx + 1] || "").trim();
  if (!/^[+-]?\d{1,3}$/.test(a)) return r;
  if (!/^\d{3}(?:\.\d+)?$/.test(b)) return r;
  var out = r.slice();
  out[amountIdx] = a + "," + b;
  out.splice(amountIdx + 1, 1);
  return out;
}

/* ---------- 主入口一：把原始文本拆成可预览的条目 ----------
 返回 { ok, source, label, header, map, items, skipped, stats, notes, diag }
 items: [{ ts, date, time, type, amount, text, category, party }] */
function analyze(rawText) {
  var rows = parseCSV(rawText);
  if (!rows.length) return { ok: false, reason: "文件是空的" };
  var hi = findHeaderRow(rows);
  if (hi < 0) {
    return { ok: false, reason: "没找到表头（需要有一行同时含「时间/日期」和「金额/发生额」两类列）。"
      + "如果这份文件是用 Tab 或分号分隔的，请先在 Excel 里另存为 CSV 再导入。" };
  }

  var header = rows[hi];
  var source = detectSource(header);
  var map = mapColumns(header, source);
  if (map.amount < 0) return { ok: false, reason: "认不出哪一列是金额" };

  var notes = refineMap(rows, hi, map);

  /* 预扫金额正负：有负数说明这份账单用正负号表达收支，
     没有「收/支」列时可以据此判方向，比一股脑判"不计收支"强得多。 */
  var negSeen = false, numSeen = false;
  for (var p = hi + 1; p < rows.length && p < hi + 300; p++) {
    var pv = parseAmountCell(rows[p][map.amount]);
    if (pv === null) continue;
    numSeen = true;
    if (pv < 0) { negSeen = true; break; }
  }
  var useSign = negSeen;

  var items = [], skipped = [];
  var sumOut = 0, sumIn = 0;
  var bySign = 0, byDefault = 0;
  var why = {};   /* 跳过原因分布，预览页直接展示，不再让人猜 */

  for (var i = hi + 1; i < rows.length; i++) {
    var r = mergeThousand(rows[i], header.length, map.amount);
    var raw = r.join(",").trim();
    var d = parseDateCell(r[map.date]);
    var amt = parseAmountCell(r[map.amount]);
    var dir = map.dir >= 0 ? parseDirCell(r[map.dir]) : "";
    var desc = cleanText(map.desc >= 0 ? r[map.desc] : "");
    var party = cleanText(map.party >= 0 ? r[map.party] : "");
    /* 文件里自带的类目（记账软件一般叫「子类别/父类别」），没有就空 */
    var catRaw = cleanText(map.cat >= 0 ? r[map.cat] : "");
    var status = map.status >= 0 ? String(r[map.status] || "").trim() : "";
    var excl = map.excl >= 0 ? String(r[map.excl] || "").trim() : "";

    /* 双列模式：哪边有数算哪边 */
    if (!dir && map.in >= 0 && map.out >= 0) {
      var vIn = parseAmountCell(r[map.in]);
      var vOut = parseAmountCell(r[map.out]);
      if (vIn && !vOut) { amt = vIn; dir = "income"; }
      else if (vOut && !vIn) { amt = vOut; dir = "expense"; }
    }
    /* 还是没有方向：正负号 → 退而求其次记支出 */
    if (!dir && amt !== null && amt !== 0) {
      if (useSign) { dir = amt < 0 ? "expense" : "income"; bySign++; }
      else if (map.dir < 0) { dir = "expense"; byDefault++; }
    }

    var skip = function (why1) {
      skipped.push({ raw: raw, why: why1 });
      why[why1] = (why[why1] || 0) + 1;
    };
    if (!d) { skip("无日期"); continue; }
    if (amt === null || amt === 0) { skip("无金额"); continue; }
    /* 记账软件用「不计入收支」列标记内部搬运（提现/零钱互转）。
       这类行看着有金额、有日期，但记进支出会直接虚增（2026-10-26）。 */
    if (excl && EXCL_TRUE.test(excl)) { skip("不计收支"); continue; }
    if (!dir) { skip("不计收支"); continue; }
    if (status && BAD_STATUS.test(status)) { skip("未成交"); continue; }

    var text = desc || party || catRaw || "导入记录";
    var type = dir;
    if (dir === "income") sumIn += Math.abs(amt);
    else sumOut += Math.abs(amt);

    /* 分类要连「交易对方」一起看：商品叫「快车」看不出是什么，
       但对方是「滴滴出行」就一眼是交通。只看商品会掉进「其他」。
       2026-10-26：把文件自带的类目也当线索一起喂进去。 */
    var catSrc = text + " " + (party || "") + " " + catRaw;
    /* 类目优先级（2026-10-26）：
       ① 能对上本 App 标准分类（餐饮/交通/购物…）就用标准词——统计页的
          图标与配色是按标准词配的，外来词进去只剩一个灰点；
       ② 对不上就保留文件里的原词——「餐饮美食」「日用百货」总比「其他」有用。 */
    var catGuess = type === "income" ? Parser.incomeCategory(catSrc) : Parser.guessCategory(catSrc);
    var category = catRaw && (!catGuess || catGuess === "其他") ? catRaw : catGuess;

    items.push({
      ts: d.ts, date: d.date, time: hms(new Date(d.ts)),
      type: type, amount: Math.abs(amt),
      text: text, party: party,
      category: category
    });
  }

  if (bySign) notes.push(bySign + " 条按金额正负判定收支");
  if (byDefault) notes.push(byDefault + " 条没有收支标记，按支出记录");

  var dates = items.map(function (it) { return it.date; }).sort();
  var res = {
    ok: true, source: source, label: SOURCE_LABEL[source] || "账单",
    account: SOURCE_ACCOUNT[source] || "银行卡",
    header: header, map: map, items: items, skipped: skipped,
    notes: notes,
    diag: {
      columns: map,
      names: header.map(function (c) { return String(c).trim(); }),
      why: why
    },
    stats: {
      total: items.length,
      skipped: skipped.length,
      expense: Math.round(sumOut * 100) / 100,
      income: Math.round(sumIn * 100) / 100,
      from: dates.length ? dates[0] : "",
      to: dates.length ? dates[dates.length - 1] : ""
    }
  };
  /* 一条都没成：把最主要的原因顶到 reason 上，页面直接能说人话 */
  if (!items.length && skipped.length) {
    var top = "", topN = 0;
    Object.keys(why).forEach(function (k) { if (why[k] > topN) { top = k; topN = why[k]; } });
    res.reason = skipped.length + " 行全部跳过，主要原因是「" + top + "」"
      + (top === "不计收支" ? "——没找到收/支列，也没有可用的正负号" : "");
  }
  return res;
}

/* ---------- 去重签名：日期 + 金额 + 摘要 + 收支 ----------
 2026-10-26 修：原来只按「日期+金额+摘要」判重，两个后果——
   ① 同一天两笔一样的消费（早晚各买一份同样的早餐）第二笔被当成重复吞掉，
      这是用户「导入只成功 3/4」的主因之一；
   ② 同一天一收一支金额相同、摘要又都叫「转账」时，收入被支出顶掉。
 现在分出收支方向；并且调用方改成「计数消耗」：库里同签名有 N 条，
 本次最多只能判 N 条为重复，超出的都是真实新增。 */
/* ---------- 去重签名：类型 + 日期 + 金额（**不含标题**） ----------
 2026-10-26 实测踩到的坑：签名里带上标题后，只要"标题"变了就会全部重复写一遍。
 而标题本来就会变——旧版把备注取不到时统一写「导入记录」，这一版改成用
 「子类别」兜底，于是老库里的 1582 条和新导入的 2020 条签名对不上，
 重导一次直接变 3602 条。
 标题/分类是"描述"，不该参与身份判定；能唯一标识一笔账的是
 「什么时间、多少钱、是收还是支」。同一天同金额同方向的多笔（早中晚各一杯
 一样的咖啡）靠下面的「计数消耗」按条数一一对应，不会互相吞掉。
 */
function sig(date, amount, type) {
  return String(type || "") + "|" + String(date || "") + "|"
    + (Math.round((Number(amount) || 0) * 100));
}

/* 库里每种签名各有多少条（不是「有没有」，是「有几条」） */
function existingSigs() {
  return Store.listEvents().then(function (list) {
    var s = {};
    (list || []).forEach(function (e) {
      if (e.type !== "expense" && e.type !== "income") return;
      var k = sig(e.date, e.amount, e.type);
      s[k] = (s[k] || 0) + 1;
    });
    return s;
  });
}

/* ---------- 主入口二：落库 ----------
 opts: { account } 统一指定账户；缺省用来源默修复户
 返回 { added, dup, fail } —— 逐条串行写，写失败计数不中断 */
function apply(items, opts) {
  opts = opts || {};
  return existingSigs().then(function (have) {
    var res = { added: 0, dup: 0, fail: 0 };
    var fresh = [];
    (items || []).forEach(function (it) {
      var k = sig(it.date, it.amount, it.type);
      /* 「计数消耗」而不是「有/没有」：库里同签名有 N 条，本次最多判 N 条重复。
       多出来的都是真实新增（同一天两笔一样的外卖本来就该记两笔） */
      if (have[k] > 0) { have[k]--; res.dup++; return; }
      fresh.push({
        ts: it.ts, date: it.date, type: it.type,
        amount: it.amount, text: it.text,
        raw: (it.party ? it.party + " · " : "") + it.text,
        category: it.category,
        account: opts.account || it.account || "银行卡",
        tags: ["导入"]
      });
    });
    if (!fresh.length) return res;
    return Store.addEventsBatch(fresh).then(function (n) {
      res.added = n;
      return res;
    }).catch(function () {
      /* 批量写失败（单月分片撑爆之类）退回逐条：能救回多少算多少，并如实报数 */
      var seq = Promise.resolve();
      fresh.forEach(function (ev) {
        seq = seq.then(function () {
          return Store.addEvent(ev)
            .then(function () { res.added++; })
            .catch(function () { res.fail++; });
        });
      });
      return seq.then(function () { return res; });
    });
  });
}

/* ---------- 读文件：base64 → 字节 → 文本（绕开 readFile 不支持 GBK 的限制） ----------
 用 base64 而不是 latin1/binary：base64 是所有基础库都保证支持的编码。
 cb(err, text) */
function readBillFile(filePath, cb) {
  wx.getFileSystemManager().readFile({
    filePath: filePath,
    encoding: "base64",
    success: function (r) {
      var text = Gbk.bytesToText(base64ToBytes(r && r.data));
      cb(null, text);
    },
    fail: function (e) { cb(e || new Error("读文件失败"), ""); }
  });
}

module.exports = {
  parseCSV: parseCSV,
  findHeaderRow: findHeaderRow,
  detectSource: detectSource,
  mapColumns: mapColumns,
  parseDateCell: parseDateCell,
  parseAmountCell: parseAmountCell,
  parseDirCell: parseDirCell,
  analyze: analyze,
  apply: apply,
  sig: sig,
  readBillFile: readBillFile,
  base64ToBytes: base64ToBytes,
  SOURCE_LABEL: SOURCE_LABEL,
  SOURCE_ACCOUNT: SOURCE_ACCOUNT
};

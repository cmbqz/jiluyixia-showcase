/* csvout.js —— 把账目导出成通用 CSV（2026-10-26 用户反馈）
 用户原话：「也不能单独导出记账的文件，来导入到其他的记账软件上」。
 备份那套是 JSON，只有本小程序认得；这里做的是一份**别人也认**的表。
 列头刻意选最常见的写法（日期 / 时间 / 类型 / 金额 / 分类 / 账户 / 备注），
 随手记、挖财、MoneyWiz、Excel 都能直接映射，不用先改表头。
 两个细节决定这份文件能不能被别的软件正常读：
  1) 开头加 UTF-8 BOM —— 不加的话 Excel 在中文 Windows 上会按 GBK 打开，
     整份变成乱码，用户第一反应是"导出坏了"。
  2) 金额一律正数，方向放在「类型」列 —— 负数金额在某些软件里会被二次取反。
 */

function esc(s) {
  var t = String(s === undefined || s === null ? "" : s);
  if (/[",\n\r]/.test(t)) return '"' + t.replace(/"/g, '""') + '"';
  return t;
}

function pad(n) { return n < 10 ? "0" + n : "" + n; }

var HEAD = ["日期", "时间", "类型", "金额", "分类", "账户", "备注"];

/* events → CSV 文本（不含 BOM，BOM 由调用方决定加不加）
 按时间**正序**输出：Store 里是倒序（列表页新在上），但导给别的软件对账时
 从早到晚看才顺，很多软件也是按行序推断时间轴的。 */
function ledgerCsv(events) {
  var rows = [HEAD.join(",")];
  var list = (events || []).filter(function (e) {
    return e && (e.type === "expense" || e.type === "income") && typeof e.amount === "number";
  }).slice().sort(function (a, b) { return a.ts - b.ts; });

  list.forEach(function (e) {
    var d = new Date(e.ts);
    rows.push([
      e.date || (d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate())),
      pad(d.getHours()) + ":" + pad(d.getMinutes()),
      e.type === "income" ? "收入" : "支出",
      Math.abs(e.amount).toFixed(2),
      e.category || "",
      e.account || "",
      e.text || e.raw || ""
    ].map(esc).join(","));
  });
  return rows.join("\r\n");   /* CRLF：Excel 与多数记账软件都认 */
}

function withBom(text) { return "\uFEFF" + text; }

function countOf(events) {
  var n = 0;
  (events || []).forEach(function (e) {
    if (e && (e.type === "expense" || e.type === "income") && typeof e.amount === "number") n++;
  });
  return n;
}

function fileName(now) {
  var d = now || new Date();
  return "ledger-" + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + ".csv";
}

module.exports = { ledgerCsv: ledgerCsv, withBom: withBom, fileName: fileName, countOf: countOf, HEAD: HEAD };

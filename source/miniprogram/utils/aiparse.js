/* aiparse.js —— S3-AI：一句话记录解析（本地优先裁决层，2026-10-05 用户批准）
*策略（config.ai.policy，一键回退）：
*"local-first"：本地模型（utils/localnlu.js，0.03ms/句）有把握 → 直接出结果不打云；
*本地判不了（疑问/闲聊/纯笔记兜底）→ 交 AI；AI 失败回落本地，永不断链
*"ai-first"  ：旧策略（AI 优先，规则兜底）
*来源追溯：AIParser.lastSource() → "ai" | "rule"；lastReply() → 小合人格化回复（仅 AI 路径） */
var Parser = require("./parser.js");
var Store = require("./store.js");
var LocalNLU = require("./localnlu.js");
var DUE = require("./duedate.js");   /* 1.2.0：AI 只回文字日期时反解 dueTs */
var CONFIG = require("../config/config.js");

var FRONT_TIMEOUT = 6000;   // 前端超时：6s（实测 AA 拆账链路 P95 ≈ 4.5s；云函数侧 6s×2 次最坏 12s，前端先到先落规则）

var _lastSource = "rule";
var _lastReply = "";      // 小合的人格化回复（P1）；规则引擎路径恒为空

function enabled() {
  try { return Store.getSetting("aiParseEnabled", true) !== false; } catch (e) { return true; }
}
function isLocalFirst() {
  return !CONFIG.ai || CONFIG.ai.policy !== "ai-first";   /* 缺省 = local-first */
}

/* 本地模型先行解析（同步，异常吞掉返回 null——本地任何失败都不能断链） */
function localTry(text, now) {
  try { return LocalNLU.parseMulti(text, now); } catch (e) { return null; }
}

/* ---------- 粘连试切（真机五缺口，前缀分支与原文路径共用） ----------
*三类「守卫认识、切段不认识」的分隔符句仍粘成 1 条（只留最后一笔金额）：
*① 纯粘连+尾标点「早餐15午餐35晚餐100。」；② 冷门分隔符夹在金额间
*「早餐15：午餐35：晚餐100」（冒号/问号不在切段表里）；③ 中文数字粘连
*「早餐十五午餐三十五晚餐一百」（金额通道只认半角数字）。全角数字见 parseMulti。
*旧口径「句内含任何分隔符就不试切」是防备注被撕（「打车18，明天报销」），但切太宽。
*放宽为：首尾标点剥掉后，**每个内部分隔符都必须夹在两笔金额之间**才允许试切——
*备注型分隔符（后面没金额）仍拒绝，w94/w96 基线不动；采纳条件不变（≥2 条真实事件）。 */
var GLUE_EDGE_SRC = "，,、；;。！!？?：:（）()「」『』“”‘’～~·•|｜—\\s";
var GLUE_SEP_SRC = "，,、；;。！!？?：:（）()～~·•|｜";
/* 中文数字串后随这些字（量词/时间/日期/单位）的不当金额读：
*「十二个」「十五号」「十二点」「三十岁」「五十楼」「一百公斤」…… */
var GLUE_UNIT_CH = "杯个只条遍次斤克公里页盒瓶包颗片滴桶罐枚听提沓双副部台份套位名章期集轮局场波年周天月日号点时分秒折成吨升米尺寸丈码层栋室座棵岁楼";

/* 中文数字串 → 半角数字（仅粘连试切路径内使用；「一百二」按口语 120 处理） */
function cnNumVal(s) {
  var D = { "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
  var total = 0, seg = 0, cur = -1, i, ch;
  for (i = 0; i < s.length; i++) {
    ch = s.charAt(i);
    if (D[ch] !== undefined) { cur = D[ch]; }
    else if (ch === "十") { seg += (cur < 0 ? 1 : cur) * 10; cur = -1; }
    else if (ch === "百") { seg += (cur < 0 ? 1 : cur) * 100; cur = -1; }
    else if (ch === "千") { seg += (cur < 0 ? 1 : cur) * 1000; cur = -1; }
    else if (ch === "万") { total = (total + seg + (cur >= 0 ? cur : 0)) * 10000; seg = 0; cur = -1; }
  }
  var v = total + seg + (cur >= 0 ? cur : 0);
  /* 口语「一百二」=120（不是 102）：X百Y 且全串无「十」时 Y 视作十位 */
  var m百 = s.match(/^([一二两三四五六七八九])百([一二两三四五六七八九])$/);
  if (m百 && s.indexOf("十") < 0) v = D[m百[1]] * 100 + D[m百[2]] * 10;
  return v;
}
/* 把句中像金额的中文数字串折成半角；没有任何转换返回 null（调用方据此跳过） */
function cnMoneyNormalize(s) {
  var touched = false;
  /* 版本K：餐次词+单字中文数字也是金额（「早餐五」=5元；{2,} 只认两字以上
     中文数漏了单字）。守卫：后接量词/时间字、「第X」不转 */
  var out = s.replace(
    /(早餐|午餐|晚餐|早饭|午饭|晚饭|夜宵|宵夜)([零一二两三四五六七八九十])(?![零一二两三四五六七八九十百千万])/g,
    function (m, meal, n, off, str) {
      if (off > 0 && str.charAt(off - 1) === "第") return m;
      var after = str.charAt(off + m.length);
      if (after && (GLUE_UNIT_CH.indexOf(after) >= 0 || "碗顿".indexOf(after) >= 0)) return m;
      var v = cnNumVal(n);
      if (!(v > 0)) return m;
      touched = true;
      return meal + String(v);
    });
  var out2 = out.replace(/[零一二两三四五六七八九十百千万]{2,}/g, function (m, off, str) {
    if (off > 0 && str.charAt(off - 1) === "第") return m;              /* 第十五 → 序数 */
    var after = str.charAt(off + m.length);
    if (after && GLUE_UNIT_CH.indexOf(after) >= 0) return m;            /* 十二个/十五号/十二点 */
    var v = cnNumVal(m);
    if (!(v > 0)) return m;
    touched = true;
    return String(v);
  });
  return touched ? out2 : null;
}
/* 粘连试切：能安全切出 ≥2 条真实事件返回事件数组，否则 null（维持原走向） */
function glueProbe(text, now) {
  var core = String(text || "").replace(new RegExp("^[" + GLUE_EDGE_SRC + "]+|[" + GLUE_EDGE_SRC + "]+$", "g"), "");
  if (!core) return null;
  /* 句内还有空格 → 空格句有自己的通道（spaceSplitOK 保守判定），这里绝不碰（「打车1 8」歧义基线） */
  if (/\s/.test(core)) return null;
  var norm = cnMoneyNormalize(core);
  if (norm !== null) core = norm;
  if (!/\d/.test(core)) return null;
  var moneys = [], mm, reM = /\d+(?:\.\d+)?/g;
  while ((mm = reM.exec(core))) moneys.push([mm.index, mm.index + mm[0].length]);
  var ss, reS = new RegExp("[" + GLUE_SEP_SRC + "]", "g");
  while ((ss = reS.exec(core))) {
    var before = false, after = false, k;
    for (k = 0; k < moneys.length; k++) {
      if (moneys[k][1] <= ss.index) before = true;
      if (moneys[k][0] > ss.index) after = true;
    }
    if (!(before && after)) return null;   /* 备注型分隔符（后面没有金额）→ 不试切 */
  }
  var evs = null;
  try { evs = Parser.localParseMulti(core, now); } catch (eG) { evs = null; }
  if (!Array.isArray(evs) || evs.length < 2) return null;
  var realN = 0, i, e;
  for (i = 0; i < evs.length; i++) {
    e = evs[i];
    if (e && (e.type === "expense" || e.type === "income" || e.type === "todo" || e.type === "habit")) realN++;
  }
  return realN > 1 ? evs : null;
}


/* 严格时次校验（v2 复审 P3）：HH:MM 形态且 HH≤23、MM≤59 才放行（拒 25:00 / 8:5） */
function okTime(s) {
  if (typeof s !== "string" || !/^\d{1,2}:\d{2}$/.test(s)) return false;
  var p = s.split(":");
  return parseInt(p[0], 10) < 24 && parseInt(p[1], 10) < 60;
}

/* AI 返回事件 → parser 事件结构（映射后再过一遍防线，不信任上游） */
function mapEvents(events, now, rawText) {
  var n = now instanceof Date ? now.getTime() : (now || Date.now());
  var out = [];
  events.forEach(function (ev) {
    if (!ev || !ev.type) return;
    var item = {
      type: ev.type,
      ts: (typeof ev.ts === "number" && ev.ts > 946684800000) ? ev.ts : n,
      raw: String(rawText || ""),
      text: String(ev.text || "").slice(0, 60),
      amount: typeof ev.amount === "number" ? ev.amount : null,
      category: String(ev.category || ""),
      due: ev.type === "todo" ? String(ev.dateText || "") : "",
      /* 1.2.0（用户 10-28）：AI 经常只回一句「11月3日」而不给 ts（prompt 允许「说不准就省略」）。
*旧实现此时 dueTs=null，「今日」判定就退回创建日 = 今天，于是所有带日期的待办一起
*挤进今天、第二天也不会自己出现。这里用 due 文字反解一次；反解不出才算真的没排期。 */
      dueTs: (function () {
        if (ev.type !== "todo") return null;
        /* 版本L 防线：AI 的 ts 与日期文字各算一次（云函数 UTC 环境算「明天」
*可能差一天），两者对不上时信文字反解——文字是模型按 baseTs 推的语义，
*ts 是它自己做的时区算术，历史上错的是后者。一致或文字反解不出才用 ts */
        var txt = String(ev.dateText || "");
        var tsFromText = txt ? DUE.dueTextToTs(txt, n) : null;
        if (typeof ev.ts === "number" && ev.ts > 946684800000) {
          if (tsFromText) {
            var dayTs = Math.floor(ev.ts / 86400000), dayTxt = Math.floor(tsFromText / 86400000);
            if (Math.abs(dayTs - dayTxt) <= 1) return ev.ts;   /* 同日（±跨时区边缘）以 ts 为准 */
            return tsFromText;
          }
          return ev.ts;
        }
        return tsFromText || null;
      })(),
      done: false,
      tags: [],
      /* S4 结构透传：时间段与循环规则（云函数已消毒，这里再设防；时次走 okTime 严格校验） */
      start: okTime(ev.start) ? ev.start : "",
      end: okTime(ev.end) ? ev.end : "",
      repeat: ev.repeat && typeof ev.repeat === "object" && (ev.repeat.type === "daily" || ev.repeat.type === "weekly") ? ev.repeat : null,
      from: typeof ev.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ev.from) ? ev.from : "",
      to: typeof ev.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ev.to) ? ev.to : ""
    };
    /* W-bugfix(用户10-19)：AI 链账目文本剥开头主语「我」（与 parser 清洗口径对齐）；「我们聚餐」不剥 */
    if (item.type === "expense" || item.type === "income") {
      item.text = item.text.replace(/^我(?!们)/, "") || item.text;
    }
    out.push(item);
  });
  return out;
}

function hostName() {
  try { var a = typeof getApp === "function" ? getApp() : null; return (a && a.globalData && a.globalData.host) || "宿主"; }
  catch (e) { return "宿主"; }
}

function callAI(text, now) {
  var baseTs = now instanceof Date ? now.getTime() : (now || Date.now());
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; reject(new Error("front-timeout")); }
    }, FRONT_TIMEOUT);
    wx.cloud.callFunction({
      name: "aiParse",
      data: { text: text, baseTs: baseTs, host: hostName() },
      success: function (res) {
        if (done) return;
        done = true; clearTimeout(timer);
        var r = res && res.result;
        if (r && r.ok && Array.isArray(r.events)) resolve({ events: r.events, reply: String(r.reply || "") });
        else reject(new Error((r && r.reason) || "ai-fail"));
      },
      fail: function (err) {
        if (done) return;
        done = true; clearTimeout(timer);
        reject(new Error((err && err.errMsg) || "call-fail"));
      }
    });
  });
}

/* 上线检查 P0-2（自查 W19-R8R9 复审）：出口统一 ask 闸——
*征询句（要不要/还剩多少/多少钱…）的 todo/note 一律不落库。
*此前在三条降级分支各写一遍仍漏 .catch 回退（第四条腿），收敛为单一出口闸 */
/* v1.0.1-g（批4b）：闸口扩面到「疑问句」与「否定句」——
*疑问：「要交作业吗」（句尾吗/嘛/呢）、「今晚吃啥」（啥/什么/咋）
*否定：「不想买东西」（不想/不用/不要/不买/没买/没花…）
*用户口径（2026-10-23 确认）：**不出事件 + 弹提示**，不静默吞掉也不硬记一条假的。
*只拦 todo/note —— 真花了钱的记账必须留：「买了什么零食35」照记 expense。 */
var ASK_RE = /(要不要|该不该|还剩|多少|够不够|能不能|可不可以|怎么样|啥|什么|咋)/;
var ASK_TAIL = /[吗嘛呢]\s*[?？!！。.~～]*\s*$/;      /* 句尾语气词才算问句：「呢子大衣」不算 */
var NEG_RE = /(不想|不用|不要|不买|不吃|不喝|不花|不去|别买|别再|没买|没花|没去|没有买)/;
/* 两个反向豁免（都是「看着像否定、其实user要记」）：
*① 提醒式否定「明天不要忘了交房租」——这是明确的待办诉求，不能拦；
*② 用户显式前缀「待办：」「笔记：」——他都说清要什么了，闸口不越权。 */
var NEG_EXCEPT = /(别忘|不要忘)/;
var FORCED_RE = /^(待办|任务|支出|消费|收入|进账|笔记|备忘)[：:，,\s]/;

/* 否定词紧挨在习惯词前面（「不跑步了」「不背单词」「别健身」）。
*NEG_RE 只列了「不想/不买/没花」这类常见搭配，覆盖不到「不 + 任意习惯词」，
*而这恰恰是最容易把打卡刷上去的说法：说一句「不跑步了」等于今天已经跑过。 */
function negBeforeHabit(s) {
  var words = Parser.HABIT_WORDS || [];
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    var idx = s.indexOf(w);
    if (idx > 0 && /(不|别|没)$/.test(s.slice(0, idx))) return true;
  }
  return false;
}
/* 版本 J 类型偏置（2026-10-31 用户确认「统一引擎+类型偏置」）：智能管线结果
*按所选专项类型归位（选谁锁死谁，不再跨类改判）。记账：金额项保留、带金额
*todo 折 expense、其余落 note；待办：todo（含循环）保留、其余折 todo（剥
*金额/账户）；习惯：habit 保留、其余折 habit（先试 parseCommand 拿周期）。 */
function biasEvents(evs, mode, body, now) {
  return (evs || []).map(function (ev) {
    if (!ev) return ev;
    if (mode === "记账") {
      if (ev.type === "expense" || ev.type === "income") return ev;
      if (ev.type === "todo" && Number(ev.amount) > 0) {
        var ex = Object.assign({}, ev);
        ex.type = "expense";
        delete ex.due; delete ex.dueTs; delete ex.repeat; delete ex.from; delete ex.to; delete ex.start;
        return ex;
      }
      var n = Object.assign({}, ev);
      n.type = "note";
      delete n.amount; delete n.account;
      delete n.due; delete n.dueTs; delete n.repeat; delete n.from; delete n.to; delete n.start;
      return n;
    }
    if (mode === "待办") {
      if (ev.type === "todo") return ev;
      var td = Object.assign({}, ev);
      td.type = "todo";
      delete td.amount; delete td.account;
      return td;
    }
    if (mode === "习惯") {
      /* 版本K：无 goal 的 habit（兜底产物）也试 parseCommand 增强，否则丢目标 */
      if (ev.type === "habit" && (ev.goal || ev.note)) return ev;
      var src = String(ev.text || ev.raw || body || "").trim();
      var he = null;
      try { he = Parser.parseCommand("习惯 " + src, now); } catch (eH) { he = null; }
      if (he && he.type === "habit") return he;
      var hb = Object.assign({}, ev);
      hb.type = "habit";
      hb.category = src;
      delete hb.amount; delete hb.account;
      return hb;
    }
    return ev;
  });
}

function gateAsk(text, evs) {
  var s = String(text || "");
  var arr = evs || [];
  if (FORCED_RE.test(s)) return arr;
  if (ASK_RE.test(s) || ASK_TAIL.test(s)) {
    /* 问句：todo / note / habit 都不落库（「今晚吃啥」不该变成一条笔记；
       「要跑步吗」更不该算今天打过卡）——2026-10-25 补 habit */
    /* 1.1.2：记账类也一并拦——但只拦「还没发生」的问句。
       「午饭要不要28」这句里没有任何已付痕迹，记成支出等于凭空多一笔账；
       而「买了奶茶要不要再买28」有「买了」，那笔真花掉的钱必须留下。 */
    var paid = /[¥￥]|花了|付了|买了|吃了|喝了|点了|消费|支出|交了|缴了/.test(s);
    return arr.filter(function (e) {
      if (e.type === "todo" || e.type === "note" || e.type === "habit") return false;
      if (!paid && (e.type === "expense" || e.type === "income")) return false;
      return true;
    });
  }
  if ((NEG_RE.test(s) || negBeforeHabit(s)) && !NEG_EXCEPT.test(s)) {
    /* 否定：拦「假待办」与「假打卡」。「不想买东西」不该生成任务；
       「不想跑步」「不跑步了」更不该记成今天打了卡（此前会，直接把连击刷上去）。
       但「今天没花钱」「别记了」是正常陈述，仍按笔记留下（I01/I02 语料） */
    return arr.filter(function (e) { return e.type !== "todo" && e.type !== "habit"; });
  }
  return arr;
}

/* 长句兜底切段（审计 B02）：80+ 字含三笔账的句子离线时整段落成 1 条 note，一分钱没记——
*v1 引擎既不切句也不认中文数字金额。只在**降级路径**切开逐段交本地引擎，
*切不出账目就返回 null 交回原路径，绝不比原来更差。
*切段判据（BUG-05 配套）：「长句」或「≥2 个分隔符 + ≥2 处金额」——
*后者正是多笔账的形状（「买菜35.5，打车20，房租3500」原来只取一个金额、
*名字糊成「菜，打车，房租」）。只有一处金额的（「午饭25，同事请的」）不切。 */
/* 一段文字像不像「要做的事」：借 Parser 的待办动词表（交/开会/提醒/预约…）。
*只喂**非金额段**的短句——「买菜32.5」带数字，根本走不到这里。 */
function isTaskSeg(p) {
  var hints = (Parser && Parser.TODO_HINTS) || [];
  for (var i = 0; i < hints.length; i++) {
    if (hints[i] && p.indexOf(hints[i]) >= 0) return true;
  }
  return false;
}

/* 「一笔账 + 一件待办」混排判定（缺口④）。抽成函数是因为 shouldSplit（要不要切）与
*splitLongClauses（按什么切）两处都用、口径必须完全一致——真机 A3 复测失败正是前者
*认顿号、后者不认，「买菜32.5、交方案」被判「不切」，整句落成一条「菜、交方案」。
*口子必须窄，否则「午饭25，同事请的」「打车18，明天报销」这些备注句会被拆开（明确回归）。
*判据：一段带金额 + 另一段命中待办动词，且非金额段不含「报销」、不以消费动词开头。 */
function mixedLedgerTodo(t) {
  var segs = String(t || "").split(/[，,。；;、]/).map(function (x) { return x.trim(); }).filter(Boolean);
  if (segs.length < 2) return false;
  var mN = 0, tN = 0;
  segs.forEach(function (p) {
    if (/\d/.test(p)) mN++;
    else if (!/报销/.test(p) && !/^(买|购|吃|喝|花|付|充|订|打车|坐车|租)/.test(p) && isTaskSeg(p)) tN++;
  });
  return mN >= 1 && tN >= 1;
}

function shouldSplit(s) {
  var t = String(s || "");
  if (t.length >= 40) return true;
  var moneyHits = (t.match(/[0-9]+(?:\.[0-9]+)?|[零一二两三四五六七八九十百千万]{2,}/g) || []).length;
  /* 1.2.0 引擎基线缺口①（2026-10-30 用户确认全修）：顿号原来不算分隔符，
*「打车18、买菜32.5、奶茶15」整段当一笔 ¥15。顿号是中文高频列举符，得算上。 */
  var sepN = (t.match(/[，,。；;、]/g) || []).length;
  /* 缺口②（2026-10-30）：「打车18 还有买菜32.5」没有标点，sepN=0 直接不切。
*连接词本身就是分隔信号，不该因为没有标点就失效。
*保护靠下面那句 moneyHits>=2：「我还有100块」只有一个金额，不会进来。 */
  var connN = (t.match(/然后|顺便|接着|后来|之后|还有/g) || []).length;
  /* 缺口③：纯空格句（「打车18 买菜32.5」）没有标点也没有连接词，得有自己的入口。
*这里只负责放行，真正的保守判定在 spaceSplitOK 里（含字母直接毙掉）。 */
  var spaceN = (t.match(/\d\s+(?=[\u4e00-\u9fa5])/g) || []).length;
  /* 缺口④：账 + 待办混排（「买菜32.5，交方案」）。
*这类句子只有**一个**金额，被下面的 moneyHits>=2 拦住，只能单独放行。
*判定抽在 mixedLedgerTodo 里——它同时被 splitLongClauses 用到，
*两处必须同一个口径（2026-10-30 真机 A3 失败就是两处不一致）。 */
  if (mixedLedgerTodo(t)) return true;
  /* 一个分隔符就够：「早饭8，午饭25」是最常见的两笔写法；
     一逗号一金额的句子（「午饭25，同事请的」）金额只有一个，不会进这里。
     ★ 这条 moneyHits>=2 同时也是**顿号与连接词的共同保护**：
       「苹果、香蕉、梨30块」「我还有100块」金额都只有 1 个，不进切分。
       改这个阈值前先想清楚顿号和连接词。 */
  return (sepN >= 1 || connN >= 1 || spaceN >= 1) && moneyHits >= 2;
}

/* 顿号专用切分（缺口①）。顿号和逗号不一样：它天然是**同类列举**，
*「苹果、香蕉、梨30块」里的顿号不是分句符，只有一个金额。
*所以规则是「两段以上带金额才切」，且无金额的碎段并到**后**一段：
*「苹果、香蕉、梨30块、橘子20块」→ 苹果+香蕉 并进「梨30块」→ 2 笔，不会切出孤零零的「苹果」。
*返回 null 表示「顿号不当分隔符」，把原串交回原有流程。 */
function splitByDunhao(s) {
  if (s.indexOf("、") < 0) return null;
  var parts = s.split("、").map(function (x) { return x.trim(); }).filter(Boolean);
  if (parts.length < 2) return null;
  var money = /[0-9]|[零一二两三四五六七八九十百千万]/;
  var hasMoney = parts.map(function (p) { return money.test(p); });
  var cnt = hasMoney.filter(Boolean).length;
  if (cnt < 2) return null;              /* 只有一段带金额 → 顿号是列举，不动 */
  var merged = [];
  var buf = "";
  for (var i = 0; i < parts.length; i++) {
    if (!hasMoney[i] && i < parts.length - 1) { buf += parts[i]; continue; }
    merged.push(buf + parts[i]);
    buf = "";
  }
  if (buf && merged.length) merged[merged.length - 1] += buf;
  if (merged.length < 2) return null;
  return merged;
}

/* 缺口③纯空格（2026-10-30 用户确认全修）：「打车18 买菜32.5 奶茶15」没有标点也不切。
*这条是本轮风险最高的一条：`打车18 买菜32.5` 和 `iPhone 15 手机壳 99`
*在字符层面几乎同形，切错了就是把商品名撕碎、金额算错。
*因此判定走两道硬闸：
*1. **整句含英文字母一律不切** —— iPhone / KFC / U盘 这些商品名几乎必带字母，
*一刀切掉这类句子，代价是「打车18 买KFC32.5」不拆（少见且保守无害）。
*2. 切完必须**至少两段带金额**，否则退回整句（「打车18 还不错」不会被切成两段）。
*切分点只认一种形状：数字 + 空格 + 汉字。 */
function spaceSplitOK(s) {
  if (/[a-zA-Z]/.test(s)) return false;
  if (!/\d\s+[\u4e00-\u9fa5]/.test(s)) return false;
  var parts = s.replace(/(\d)\s+(?=[\u4e00-\u9fa5])/g, "$1。")
    .split(/[。，,；;]/).map(function (x) { return x.trim(); }).filter(Boolean);
  var withMoney = parts.filter(function (p) { return /\d/.test(p); }).length;
  return withMoney >= 2;
}

function splitLongClauses(t) {
  var s = String(t || "");
  if (!shouldSplit(s)) return null;
  /* 缺口①：顿号先降级成句号，后面的通用切分就能一视同仁地处理它。
*放在最前面，是因为顿号的合并规则和其他分隔符不同，必须先算完再交给通用正则。 */
  var dh = splitByDunhao(s);
  if (dh) s = dh.join("。");
  /* 缺口④ × 顿号（2026-10-30 真机 A3）：「买菜32.5、交方案」只有**一个**金额，
*splitByDunhao 会判「这是列举，不动」把原串放回来（它的保护是对的，
*「苹果、香蕉、梨30块」就靠这条）。但这里确实是一笔账 + 一件待办。
*所以补一次：已经有 mixedLedgerTodo 认定是混排，才把顿号降级成逗号。
*不做这个 else 分支的话，shouldSplit 说「要切」、这里却找不到切点，
*结果是 null → 退回 parseCommand 整句吞成一条。 */
  else if (mixedLedgerTodo(s) && s.indexOf("、") >= 0) s = s.replace(/、/g, "，");
  /* 缺口③：纯空格。判定通过才改字符串，不通过一个字节都不碰。 */
  if (spaceSplitOK(s)) s = s.replace(/(\d)\s+(?=[\u4e00-\u9fa5])/g, "$1。");
  /* 「…打车回家二十块钱明天还要交房租…」中间没有任何连接词，只有金额接时间词，
     先在这里插一个断点，否则「二十块钱」和「交房租三千五」会粘成一段。 */
  s = s.replace(/((?:[0-9]+(?:\.[0-9]+)?|[零一二两三四五六七八九十百千万]+)\s*(?:块钱|块|元|毛))(?=(?:明天|后天|大后天|下周|下个?月|下下?周|今天|今晚|明早|明晚))/g, "$1。");
  /* 「记得提醒我」这类是元语句，切开后由 isMetaSeg 丢掉，不该粘在最后一笔账上 */
  s = s.replace(/(记得提醒我|记得提醒|别忘了|别忘记|记一下|提醒我)/g, "。$1");
  var parts = s.split(/(?:然后|顺便|接着|后来|之后|还有|，|,|。|；|;|！|!)/)
    .map(function (x) { return x.trim(); })
    .filter(function (x) { return x.length >= 2; });
  return parts.length >= 2 ? parts : null;
}

function longSegmentParse(t, now) {
  var parts = splitLongClauses(t);
  if (!parts) return null;
  var out = [];
  /* 2026-10-31 主动巡检 A1（根因三）：长句通道逐段独立解析，整句的过去日期词
*「昨天午饭28，晚饭30」第二段丢失上下文落到今天（parser.localParseMulti 同场景
*是两条都算昨天——设计意图见其 wholePast 注释）。取首段的过去日期作为
*上下文，后续无自带日期的记账段继承；段里自带日期词（今天/明天/上周…）不碰 */
  var ctxPast = null;
  try { ctxPast = parts.length > 1 ? Parser.pastDateOf(parts[0], now) : null; } catch (eC) { ctxPast = null; }
  parts.forEach(function (seg, pi) {
    /* 1.2.0 真机 V1.1 A-06 补漏（2026-10-30）：中文输入法/粘贴会把词拆开，
*「打车1 8」被当成金额 8、「奶 茶」带着空格进账本。
*Parser.squashInnerSpace 原本只挂在 Parser.localParseMulti 里，而首页长句走的是
*这条 longSegmentParse → LocalNLU 的路，压根没经过那里，于是 8 和「奶 茶」都留了下来。
*清洗放在**切段之后**：此时强制前缀已经由 parseMulti 剥掉，不会把「记账 打车18」
*粘成「记账打车18」而让前缀失效。 */
    seg = Parser.squashInnerSpace ? Parser.squashInnerSpace(seg) : seg;
    /* 切段后单独成段的元语句（「记得提醒我」）不带任何内容，丢掉 */
    if (/^(记得|提醒我|别忘了|别忘记|记一下|帮我记|麻烦)!?/.test(seg) && !/\d|块|元/.test(seg)) return;
    try { if (Parser.isMetaSeg && Parser.isMetaSeg(seg)) return; } catch (e) { /* 忽略 */ }
    var evs = null;
    try { evs = LocalNLU.parseMulti(seg, now); } catch (e2) { evs = null; }
    if (Array.isArray(evs) && evs.length) {
      if (ctxPast && pi > 0 && !/(今天|今日|明天|明日|后天|今晚|明晚|明早|本周|下周|上个?月|昨晚|昨早|前天|大前天|昨天|昨日)/.test(seg)) {
        evs.forEach(function (ev) {
          if (ev && (ev.type === "expense" || ev.type === "income") &&
              (!ev.tags || ev.tags.indexOf("补记") < 0)) {
            ev.date = ctxPast.date; ev.ts = ctxPast.ts;
            ev.tags = ev.tags || []; ev.tags.push("补记");
          }
        });
      }
      out = out.concat(evs);
    }
  });
  var hasReal = out.some(function (e) {
    return e && (e.type === "expense" || e.type === "income" || e.type === "todo" || e.type === "habit");
  });
  return hasReal ? out : null;
}

/* 版本L：首页待办/智能通道统一增强层。病因（2026-10-31 真机五连证实）：
*①「周一35背古诗」→ parser 把 35 当金额、周一当单次日期，「周X+数字=多周几」
*  只有 detectCourse（待办页收录/课表通道）认识——同一句话两端分裂；
*② 智能模式「学现代诗30天」→ 习惯通道有 N天目标识别，todo 通道没有，标题残留「30天」；
*③「八到10点」区间在首页通道完全丢失（待办页靠表单默认值 8 点掩盖）。
*三件事统一在本地解析产出后补一轮（本地优先，不依赖云）。 */
function enhanceTodos(evs, sent, now) {
  if (!Array.isArray(evs) || !evs.length) return evs;
  var body = String(sent || "").replace(/^(记账|待办|习惯)\s*[：:，,]?\s*/, "");
  var wd = null, tr = null, gM = null;
  try { wd = LocalNLU.weekDaysOf ? LocalNLU.weekDaysOf(body) : null; } catch (eW) { wd = null; }
  try { tr = LocalNLU.parsePeriodRange ? LocalNLU.parsePeriodRange(body) : null; } catch (eT) { tr = null; }
  try {
    gM = body.match(/([0-9]{1,4}|[一二两三四五六七八九十]{1,3})\s*天(?![内后以])/);
    /* 1.2.1：「隔两天」的 N 天是间隔频率不是目标——紧跟「隔/每」时不当 goal（否则显示 0/2 天）。 */
    if (gM && gM.index > 0 && /[隔每]/.test(body.charAt(gM.index - 1))) gM = null;
  } catch (eG) { gM = null; }
  var n = now instanceof Date ? now : new Date();
  function pad(k) { return k < 10 ? "0" + k : "" + k; }
  function ymd(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  var today = ymd(n);
  evs.forEach(function (ev) {
    /* 2026-11-01 阶段2：「N天目标」原来只在 ev.type==="todo" 时跑，于是同一句
    *「X30天」因为上游给它贴了什么类型而得到三种命运——
    *「学现代诗30天」被待办动词表认成 todo → 变成习惯+目标30（对）；
    *「背单词30天」被习惯词表认成 habit → 目标丢了；
    *「背古诗30天」两张表都不认 → 落成笔记，目标也没了。
    *用户的诉求是「30 天要成目标」，与上游贴的标签无关。所以把闸口下移：
    *整条循环不再按类型整条跳过，只有明确与类型相关的规则（①周X循环、③区间）
    *才要求 todo，②对三类都生效。 */
    if (!ev) return;
    /* ① 周X+数字 → 每周循环（days≥2 必是循环；单日须带「每」，否则保持单次）。
       数字同时被当金额的（「周一35背古诗」amount=35）一并清掉——35 已被解释成周几 */
    if (ev.type === "todo" && !ev.repeat && wd && wd.days && wd.days.length &&
        (wd.days.length >= 2 || /每/.test(body))) {
      ev.repeat = { type: "weekly", days: wd.days.slice().sort(function (x, y) { return x - y; }) };
      ev.due = ""; ev.dueTs = null;
      var dIn = (wd.hit.match(/([0-9]+)/) || [])[1];
      if (dIn && ev.amount !== null && String(ev.amount) === dIn) ev.amount = null;
      ev.text = String(ev.text || "")
        .replace(new RegExp("(?:周|星期|礼拜)[一二三四五六日天0-9]{1,7}"), "")
        .replace(new RegExp("^\\s*" + (dIn || "\\u0000") + "\\s*"), "")
        .replace(/^\s+|\s+$/g, "") || ev.text;
      ev.raw = String(sent || "");
    }
    /* ②「N天」目标 → **按模式分型**（版本L2，用户 11-01 确认）：
       · 智能/习惯（无「待办」前缀）→ type=habit + goal（习惯页要有这条记录，
         「学现代诗30天」落成待办在用户视角就是失败——习惯页里没这条）；
       · 显式「待办」前缀 → 保持期限待办（goal + from/to，用户：待办就成功）；
       「N天后/N天内」是日期偏移不是目标，已用 (?![内后以]) 排除；
       N 与金额相等时（「货款30天」这笔 30 是钱）不抢 */
    if (gM && !ev.from && !ev.goal) {
      var gv = /^[0-9]+$/.test(gM[1]) ? parseInt(gM[1], 10) : (LocalNLU._internals && LocalNLU._internals.cn2num ? LocalNLU._internals.cn2num(gM[1]) : 0);
      if (gv >= 2 && ev.amount !== gv) {
        var cleanText = String(ev.text || "").replace(gM[0], "").replace(/^\s+|\s+$/g, "") || ev.text;
        if (/^待办\s*[：:，,]?\s*/.test(String(sent || ""))) {
          ev.goal = gv;
          var end = new Date(n.getTime() + (gv - 1) * 86400000);
          ev.from = today; ev.to = ymd(end);
          ev.text = cleanText;
        } else if (ev.type === "note" &&
                   (!cleanText || cleanText.length > 12 || /[，,。；;？?！!：:]/.test(cleanText))) {
          /* 笔记转习惯要更保守：笔记的典型形状是长句/带标点，那是「记事」不是「打卡」。
             只有「短、干净、像个名字」的才升级成习惯，其余保持原样（宁可不升级） */
        } else {
          ev.type = "habit"; ev.goal = gv; ev.text = cleanText;
          ev.due = null; ev.dueTs = null;
        }
        ev.raw = String(sent || "");
      }
    }
    /* ③「X到Y点」区间 → 补 start/end（只在没解析出时刻时补，end 为空的单时刻不动——
       due 文案里已带时刻，补了会出现「明天 11:00 11:00」重复展示）。
       命中时把标题里的区间原文（含中文数字/时段词，「上午八到10点画画」）
       一并剥掉——tr.raw 是归一后的「8点到10点」，与标题不同源，直接替换会落空 */
    if (ev.type === "todo" && tr && tr.end && !ev.start) {
      ev.start = tr.start; ev.end = tr.end;
      /* 两步剥：完整区间形态 + parser 已剥走「Y点」后剩下的「(时段词)X到」残渣
         （真机证实「周一35上午八到10点画画」标题残留「上午八到」）。
         残渣步要求「到」前有数字/中文数字，不伤「到图书馆自习」这类正常标题 */
      ev.text = String(ev.text || "")
        .replace(/(?:早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)?\s*[0-9一二两三四五六七八九十]{1,3}\s*(?:到|至|~|～|—)\s*[0-9一二两三四五六七八九十]{1,3}\s*点(?:半)?/g, "")
        .replace(/(?:早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)?\s*[0-9一二两三四五六七八九十]{1,3}\s*(?:到|至|~|～|—)\s*/g, "")
        .replace(/^\s+|\s+$/g, "") || ev.text;
    }
  });
  return evs;
}

function parseMultiInner(text, now) {
  var t = String(text || "").trim();
  if (!t) return Promise.reject(new Error("empty"));
  /* 缺口⑤（2026-10-31 真机复测）：全角数字归一——语音/部分输入法产出
*「早餐１５」这类全角数字串，金额通道（[0-9]）完全失明，整句落成无金额笔记。
*入口统一折成半角，下游所有通道同享；事件 raw 随之为半角，属可接受的归一。 */
  if (/[０-９．]/.test(t)) {
    t = t.replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 65248); })
         .replace(/．/g, ".");
  }
  /* 2026-11-01 独立复核 FIX-1：输入法把金额打断（「打车1 8」）原来只在**带前缀**
  *那条路上被修（squashInnerSpace 只在 preM 分支里调）。而 1.2.1 起首页默认
  *「智能」= 原文直传、不拼前缀，于是同一句话真机读成 ¥8、用例里读成 ¥18。
  *口径统一到入口，但**只在真的出现「数字 空格 数字」时**才清洗——这个形状只会
  *由输入法分段上屏产生；没有它的句子一个字节不碰，避免 squashInnerSpace 里
  *「删汉字间空格」的行为波及「每周三 交周报」这类标题（w92）。 */
  if (/\d\s+\d/.test(t) && Parser.squashInnerSpace) t = Parser.squashInnerSpace(t);
  /* 2026-10-31 真机反馈四根因：首页 onSend 调 parseMulti(text) 不传 now，
*前缀分支里 Parser.localParseMulti(body, now) 收到 undefined 直接抛
*「Cannot read properties of undefined (reading 'getTime')」，被 try/catch
*吞掉后回落 parseCommand 粘成 1 笔——真机粘连退化、而所有直测用例都
*传了显式时间所以全绿。在入口统一补缺省 now，下游所有分支同享。 */
  /* number 型 now 也要接住（版本L：D5 用例证实 number 被静默换成当前时间，
     一切基于 now 的反解全部失准）；非法值才落当前时间 */
  if (!(now instanceof Date)) {
    now = (typeof now === "number" && isFinite(now)) ? new Date(now) : new Date();
  }

  /* 改口/否定/省钱必须按**原句**判一次，且要在切段之前：「不对，是28不是38 135」被
  *longSegmentParse 按「，」切开后第二段丢了「不对」，闸门失效 → 多记 ¥38135；
  *「这个不记 22」同理。判据复用 LocalNLU.silentVerdict（与本地通道同源）。
  *带冒号的「记账：」是用户明确指定类型，闸口不越权；单测里 Parser 可能是缺正则的桩，
  *抛异常一律当「不拦」——闸门不能因环境缺件把正常记账吃掉。 */
  var gBody = t, gPfx = t.match(/^(记账|待办|习惯)\s*([：:，,]?)\s*/);
  if (gPfx) gBody = t.slice(gPfx[0].length);
  var gQuiet = false;
  try {
    gQuiet = !(gPfx && /[：:]/.test(gPfx[2])) && !!gBody && !!LocalNLU.silentVerdict && !!LocalNLU.silentVerdict(gBody);
  } catch (eQ) { gQuiet = false; }
  if (gQuiet) { _lastSource = "rule"; _lastReply = ""; return Promise.resolve([]); }

  /* 1.2.0 审计 B12（2026-10-29）：只发指令词、不写内容（「记账」「待办」）时，
*parseCommand 因 rest 为空返回 null，兜底引擎把指令词本身收成一条记录——
*账本里出现一条名叫「记账」的习惯。没有内容就不该有事件。 */
  if (/^(记账|待办|习惯|任务|支出|消费|收入|进账|笔记|备忘|打卡)\s*[：:，,。.!！~～]*\s*$/.test(t)) {
    _lastSource = "rule";
    /* 1.2.0 真机 V1.1 B-06（2026-10-30）：只说了一个类型词、什么都没说，
*原来返回空数组且**不给任何提示** —— 用户看到的是「点了发送，什么都没发生」。
*要么产出记录、要么明确拒绝，不能静默。 */
    _lastReply = "只说「" + t.trim() + "」我不知道要记什么。补一句内容，比如「" + t.trim() + " 买菜 35」。";
    return Promise.resolve([]);
  }

  /* 带强制前缀的长句（1.2.0 审计 B02）：parseCommand 是「整句一个事件」的通道，
*一句 80 字里塞三笔账，它只能落一条 note。这里先剥前缀、逐段解析，
*各段自己归位（账目归账目、明天的房租归待办）——前缀只是场景提示，
*不该把「明天交房租」也强行记成支出。 */
  var preM = t.match(/^(记账|待办|习惯)\s*[：:，,]?\s*/);
  if (preM) {
    /* 1.2.0 真机 V1.1 A-06（2026-10-30）：前缀剥完就把输入痕迹清掉——中文输入法会把
*一个词拆成两段上屏（「打车1 8」「奶 茶」「喝 了」）。
*必须清在这里、而不是只清在分段函数里：清在分段里只能挡住「金额≥2 的长句」这一条路，
*而「喝 了杯 咖啡 28」这种只够一行的句子走不到分段，动词前缀因为断了剥不掉，
*账本上就留下「杯咖啡」。清完再往下，所有分支拿到的是同一份干净文本。 */
    var body = Parser.squashInnerSpace ? Parser.squashInnerSpace(t.slice(preM[0].length)) : t.slice(preM[0].length);
    /* 前缀 + 一个空格 + 干净内容 = 下游要看的完整句子。
*不把 t 换掉的话，本段里没提前 return 的分支（parseCommand / LocalNLU 兜底）
*拿到的还是带空格的原句，等于白洗了一遍。 */
    t = preM[1] + " " + body;
    /* 1.2.0 真机 V1.1 B-06 衍生（2026-10-30）：剥完前缀先问一句「这句是不是根本不打算记」。
*「别记了」「算了不记」「这个不记」在首页会被自动加上模式前缀（「记账 别记了」），
*而否定判定只认句首，加完前缀就永远命中不了，于是账本里多出一条名叫「别记了」的笔记。
*判定复用 LocalNLU.silentVerdict，不在两处各写一套正则。 */
    /* 但「待办：要不要问一下价格」这种带冒号的是**用户明确指定类型**，闸口不能越权替他删——
*带冒号就不判（首页自动加前缀用的是空格，与用户手打的冒号可区分）。 */
    var explicitType = /[：:]/.test(preM[0]);
    if (!explicitType && LocalNLU.silentVerdict && LocalNLU.silentVerdict(body)) {
      _lastSource = "rule"; _lastReply = "";
      return Promise.resolve([]);
    }
    /* 1.2.0 真机 V1.1 B-06 补漏（2026-10-30）：前缀之后什么都没说，或者只把类型词又念了一遍
*（「记账 记账」「待办 待办」「习惯 习惯」「记账 支出」），原来会照原样落一条名叫
*「记账」的笔记/待办——用户看到的是「我明明没说要记什么，账本里多了一条『记账』」。
*上面那条守卫只看「整句是不是只有类型词」，一旦带了模式前缀就永远匹配不上，所以补在这里。
*口径与 B-06 的诉求一致：要么产出记录，要么明确拒绝，不许静默落垃圾。 */
    if (!body || /^(记账|待办|习惯|任务|支出|消费|收入|进账|笔记|备忘|打卡)$/.test(body)) {
      _lastSource = "rule";
      /* 示例按类型给，别让习惯模式看到「买菜 35」这种示范 */
      var eg = preM[1] === "习惯" ? "习惯 每天喝水" : (preM[1] === "待办" ? "待办 交方案" : "记账 买菜 35");
      _lastReply = "只说「" + (body || preM[1]) + "」我不知道要记什么。补一句内容，比如「" + eg + "」。";
      return Promise.resolve([]);
    }
    /* 1.2.0 终轮封版 F12/F31（2026-10-29）：习惯的周期说不清就别建。
*原来「有空就运动」被下游默认成 daily，「每月31号交房租」也是 daily——
*用户看到的是言之凿凿的「每天」，而不是「我没听懂」。这里在**落库之前**拦掉，
*并且用 lastReply 给出可照抄的说法（首页会把它当小合的对话气泡显示）。 */
    if (preM[1] === "习惯" && body && Parser.cycleBlockOf) {
      var blk = Parser.cycleBlockOf(body);
      if (blk) {
        _lastSource = "rule";
        _lastReply = blk === "monthly"
          ? "按月重复（每月几号）我还没做，先建成每天会天天提醒你。要不要改成「每周几」？"
          : blk === "weekly-range"
            ? "「每周」后面只能跟周一到周日，这个数字读不出是星期几。"
            : "「" + body.slice(0, 8) + "」听上去是「没固定时间」。要么给我一个频率（「每天」「每周一三五」），要么我按每天建，你随时能改。";
        return Promise.resolve([]);
      }
    }
    /* 「待办 下周四」只给了时间没说要做什么，原来建出一条名叫「下周四」的待办；
*「下周四的代办」剥完只剩「的代办」（纯助词+类型词的空壳）也照样落进全部待办列表，
*「记账 下周四」更落成一条名叫「支出」的笔记。判据改成「清洗后还剩不剩内容」。
*必须拦在 preM 这一层：parseCommand 返回 null 之后还会落 LocalNLU 兜底，
*只在 parseCommand 里拒绝是拦不住的。 */
    if ((preM[1] === "待办" || preM[1] === "记账") && body) {
      var onlyT = Parser.isOnlyTimeText ? Parser.isOnlyTimeText(body) : false;
      if (!onlyT && preM[1] === "待办" && Parser.cleanTodoTitle) {
        onlyT = !Parser.cleanTodoTitle(body);
      }
      if (onlyT) {
        _lastSource = "rule";
        _lastReply = preM[1] === "待办"
          ? "只看到时间，没看到要做什么。补一句要做的事，比如「" + body.trim() + " 交方案」。"
          : "「" + body.trim() + "」只有时间没有内容，我没记。要记什么？";
        return Promise.resolve([]);
      }
    }
    /* 版本 J「统一引擎+类型偏置」：老 parseCommand 通道（备注并段/习惯目标/
*报销守卫等质量基线，w84/w102/w103/w24/w26）保留为第一优先（见下方 cmd
*通道）；都没接住、落到智能管线的由尾部 preMode 偏置归位。唯一退役的是
*B-05 跨类改判——1.2.1 确认「选谁锁死谁」后语义不成立。 */
    if ((preM[1] === "记账" || preM[1] === "待办") && body) {
      /* 带周期词、无金额 → 优先 LocalNLU 周期引擎（parseCommand 粗清洗会把
*「每周三下午2点例会」洗成残渣「每例会」）；只采纳恰 1 条带 repeat 的结果 */
      var hasAmtB = false;
      try { hasAmtB = !!Parser.moneyMatch(body); } catch (e3) { hasAmtB = false; }
      if (!hasAmtB && Parser.todoCycleOf && Parser.todoCycleOf(body)) {
        var luC = null;
        try { luC = LocalNLU.parseMulti(body, now); } catch (eL2) { luC = null; }
        var cycAdopt = (luC || []).filter(function (e) {
          return e && e.repeat && (e.type === "todo" || e.type === "habit");
        });
        if (cycAdopt.length === 1) {
          _lastSource = "rule"; _lastReply = "";
          return Promise.resolve([cycAdopt[0]]);
        }
      }
    }
    if (shouldSplit(body)) {
      var lgP = longSegmentParse(body, now);
      if (lgP && lgP.length > 1) {
        _lastSource = "rule"; _lastReply = "";
        return Promise.resolve(gateAsk(t, lgP));
      }
    }
    /* 粘连兜底 glueProbe：首尾标点剥除、分隔符必须夹在两笔金额间、切出 ≥2
*真实事件才采用；备注句保护（w94/w96）由「分隔符后无金额即拒绝」兜住 */
    if (body) {
      var glued = glueProbe(body, now);
      if (glued) {
        _lastSource = "rule"; _lastReply = "";
        return Promise.resolve(gateAsk(t, glued));
      }
    }
  }

  /* 缺口①②③④原文路径（无前缀）同样放行粘连试切（2026-10-31）：
*记账页/首页直传的「早餐15：午餐35：晚餐100」「早餐十五午餐三十五晚餐一百」
*此前在原文路径同样粘成 1 条/落成无金额笔记。glueProbe 自带备注句保护。 */
  if (!preM) {
    var gRaw = glueProbe(t, now);
    if (gRaw) {
      _lastSource = "rule"; _lastReply = "";
      return Promise.resolve(gateAsk(t, gRaw));
    }
  }

  /* 前缀指令优先（2026-10-25 用户）：开头写「记账 / 待办 / 习惯」直接指定归类。
*这是用户显式表达意图，与「待办：」同属强制通道，故不过 gateAsk 闸口
*（否则「习惯 不想跑步」这种会被否定规则吃掉，与用户明说相悖）。 */
  var cmd = Parser.parseCommand ? Parser.parseCommand(t, now) : null;
  if (cmd) {
    _lastSource = "rule"; _lastReply = "";
    return Promise.resolve([cmd]);
  }

  var localFirst = isLocalFirst();
  /* 本地优先（config.ai.policy 缺省）：本地有把握 → 0.03ms 出结果，不打云 */
  var localEvs = localFirst ? localTry(t, now) : null;
  /* 1.2.0 真机测试（多角度回归）：「本地跑通了」与「本地抛异常」必须分开。
*本地返回空数组是**一条明确的结论**（否定句/省钱语义/改口句/纯征询/噪声段 —— 就是不该记），
*旧实现把它当「本地没办成」，转手交给 v1 引擎兜底，于是离线时「别记了」「算了不记」
*「不用记这笔」全被 v1 收成笔记，「取消刚才那笔」甚至收成待办——用户明明说了不要记。
*现在只有 localEvs 为 null（本地抛异常）才回落 v1。 */
  var localDone = Array.isArray(localEvs);
  if (localFirst) {
    var verdict = localEvs ? LocalNLU.isLowConfidence(t) : { confident: false, reason: "local-throw" };
    /* 2026-11-01 真机环境实测（「背古诗30天」）：置信度判据看的是 LocalNLU 的**原始**产出
    *（note「背古诗30天」），而真正落库用的是过了 enhanceTodos 的结果（habit + 目标30）。
    *判据与落库不同源，这句于是被判"没有结构化意图"→ 去等云 6 秒 → 云不可达后回落
    *longSegmentParse，又把它变回待办、目标 30 天丢失。
    *这里用与出口同一份增强结果复核：增强后已经是结构化事件，就说明本地其实有结论。
    *只影响「原本无结构化、增强后才结构化」的句子（N天目标/周几/时段区间），
    *纯笔记与闲聊增强后仍是 note，照旧交给 AI。 */
    if (!verdict.confident && localDone && localEvs && localEvs.length) {
      var enhV = null;
      try { enhV = enhanceTodos(localEvs, t, now); } catch (eEnh) { enhV = null; }
      if (enhV && enhV.some(function (eE3) {
        return eE3 && (eE3.type === "expense" || eE3.type === "income" || eE3.type === "todo" || eE3.type === "habit");
      })) verdict = { confident: true, reason: "enhanced" };
    }
    if (verdict.confident) {
      _lastSource = "rule"; _lastReply = "";
      return Promise.resolve(gateAsk(t, localEvs));
    }
    /* 本地没把握（闲聊/疑问/纯笔记）：若无 AI 可用（开关关或无云），能收则收 */
    if (!enabled() || !Store.cloud.available()) {
      _lastSource = "rule"; _lastReply = "";
      var lg1 = longSegmentParse(t, now);
      if (lg1) return Promise.resolve(gateAsk(t, lg1));
      return localDone
        ? Promise.resolve(gateAsk(t, localEvs))
        : Parser.parseMulti(t, now).then(function (fb) { return gateAsk(t, fb); })
            .catch(function () { return []; });
    }
  } else if (!enabled() || !Store.cloud.available()) {
    /* ai-first 旧策略：无云直接落规则引擎（统一出口 ask 闸覆盖） */
    _lastSource = "rule";
    var lg2 = longSegmentParse(t, now);
    if (lg2) return Promise.resolve(gateAsk(t, lg2));
    return Parser.parseMulti(t, now).then(function (fb) { return gateAsk(t, fb); })
        .catch(function () { return []; });
  }

  var tailP = callAI(t, now).then(function (r) {
    var mapped = gateAsk(t, mapEvents(r.events, now, t));
    if (!mapped.length) {
      /* 小合闲聊回复：合法 AI 结果，原样上抛（lastReply 供页面展示），不走规则引擎 */
      if (r.reply) { _lastSource = "ai"; _lastReply = r.reply; return []; }
      throw new Error("mapped-empty");
    }
    _lastSource = "ai";
    _lastReply = r.reply || "";
    return mapped;
  }).catch(function () {
    /* AI 层任何失败：回落本地——本地优先路径有现成结果就直接用（AI 优先路径走 v1 规则引擎） */
    _lastSource = "rule";
    _lastReply = "";
    /* 上线检查 P0-2 第四条腿（自查 W19-R8R9 复审）：AI 调用失败也会走这里，
*v1 引擎不认识 ask——征询句的 todo/note 同样不落库。
*1.2.0：本地跑通（含「明确不记录」的空结论）就用本地的，别让 v1 把否定的句子又捡回来。 */
    /* AI 失败也要给长句一次切段机会，否则又回到「整句吞成一条笔记」。
       长句优先于整句结果：整句那条 note 就是我们要修的现象。 */
    var lg3 = longSegmentParse(t, now);
    if (lg3) return gateAsk(t, lg3);
    if (isLocalFirst() && localDone) return gateAsk(t, localEvs);
    return Parser.parseMulti(t, now).then(function (fb) {
      return gateAsk(t, fb);
    });
  });
  /* 版本 J：老通道没接住、落到智能兜底的结果按所选类型归位 */
  if (preM && preM[1]) {
    return tailP.then(function (evs) { return biasEvents(evs, preM[1], body, now); });
  }
  return tailP;
}

/* ---------- 阶段2「收敛入口」：单一出口结算层（2026-11-01 独立复核） ----------
*病因：同一句话在四条通道各有一套清洗——LocalNLU 剥时刻、parseCommand 不剥、
*Parser.localParseMulti 又是第三套。真机缺时刻、用例有时刻，就是「改了这条忘了那条」。
*治法：**不在通道里打补丁**，而是在 parseMulti 的唯一出口再做一轮结算，对所有通道
*（规则/本地/云/AI）产出的事件一视同仁。这样任何一条通道的遗漏都由出口兜住，
*也保证「同一句话换个入口，内容不再变」。
*原则：只做**能证明是重复表达**的清洗，判不出来就不动——宁可留残渣，不改错内容。 */

/* 中文数字 → 数值（仅时刻位，0-59 足够） */
var SETTLE_CN = { "零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
function settleNum(s) {
  if (/^[0-9]+$/.test(s)) return parseInt(s, 10);
  var m = String(s).match(/^([一二两三四五六七八九])?十([一二两三四五六七八九])?$/);
  if (m) return (m[1] ? SETTLE_CN[m[1]] : 1) * 10 + (m[2] ? SETTLE_CN[m[2]] : 0);
  if (String(s).length === 1 && SETTLE_CN[s] !== undefined) return SETTLE_CN[s];
  return null;
}
function tsMinutes(ts) {
  var d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes();
}

/* 购物句的头尾判据（结算层④）。两头都必须命中才合并，宁可少合不可错合。 */
var BUY_HEAD_RE = /^(买|购|花|付|充|订|点|吃|喝|打车|坐车|租|缴费|交费)/;
var PRICE_TAIL_RE = /^(价格|价钱|花了|付了|一共|共|合计|总共|总计|费用|多少钱|支出|消费)$/;

function settleEvents(evs, sent, now) {
  if (!Array.isArray(evs) || !evs.length) return evs;
  var bare = String(sent || "").replace(/^(记账|待办|习惯)\s*[：:，,]?\s*/, "");
  var wdS = null;
  try { wdS = LocalNLU.weekDaysOf ? LocalNLU.weekDaysOf(bare) : null; } catch (eW) { wdS = null; }
  /* 分句缓存：⑨ 这类"句子级判据"必须下沉到"分句级"，否则一句话里两件事会被同一把
   * 尺子量。「房租2500，每月交」= 本月交了 2500 + 以后每月要交，原实现因为整句含
   *「每月」而把两条都改判成循环待办，2500 当场消失。 */
  var moSegs = String(bare).split(/[，,、；;。\n]/)
    .map(function (s) { return String(s).replace(/^\s+|\s+$/g, ""); })
    .filter(function (s) { return s && /每\s*个?\s*月/.test(s); });
  evs.forEach(function (ev) {
    if (!ev) return;
    /* ① 标题里残留的时刻，而 dueTs 已经表达了同一件事 → 剥掉。
    *真机证实「下周一下午三点开会」→ 标题「三点开会」，dueTs 已是 15:00。
    *判据必须「两处同时成立」才动手：标题里有时刻、且该时刻与 dueTs 对得上
    *（裸数字 3 同时接受 03:00 与 15:00，因为用户可能省了「下午」）。
    *没有 dueTs 的句子一律不碰——「三点水」这类词不该被误伤。 */
    if (ev.type === "todo" && ev.dueTs && ev.text) {
      var mTime = String(ev.text).match(/^(?:凌晨|早上|上午|中午|下午|傍晚|晚上|夜里)?([0-9]{1,2}|[一二两三四五六七八九十]{1,3})点(半)?/);
      if (mTime) {
        var hv = settleNum(mTime[1]);
        var mv = tsMinutes(ev.dueTs);
        var half = mTime[2] ? 30 : 0;
        if (hv !== null) {
          var cands = [hv * 60 + half, (hv + 12) * 60 + half];
          if (cands.indexOf(mv) >= 0) {
            var rest = String(ev.text).slice(mTime[0].length).replace(/^[\s，,、的]+/, "");
            /* 剥完不能空——剥空了说明整条标题就是时刻，那它不是残渣，是内容 */
            if (rest.length >= 1) ev.text = rest;
          }
        }
      }
    }
    /* ② dueTs 的时刻与 start 自相矛盾 → 以 start 为准。
    *真机证实「明天八到10点看书」：start 08:00 / end 10:00，dueTs 却是 09:00（本地引擎的
    *默认钟点），同一条记录里两个开始时间。区间是用户明说的，默认钟点只是没话说时的占位，
    *所以统一到 start；日期部分保持不动。 */
    if (ev.start && ev.dueTs) {
      var sp = String(ev.start).split(":");
      var hh = parseInt(sp[0], 10), mm2 = parseInt(sp[1], 10);
      if (isFinite(hh) && isFinite(mm2)) {
        var d2 = new Date(ev.dueTs);
        d2.setHours(hh, mm2, 0, 0);
        if (Math.abs(d2.getTime() - ev.dueTs) > 60000) ev.dueTs = d2.getTime();
      }
    }
    /* ②-b 单点时刻回填（2026-11-01 真机环境实测 A6）：
    *「下周一下午三点开会」解析器把时刻算进了 dueTs 与到期文字（下周一 15:00），
    *但 start 是空的。待办页副标题只拼 start，于是用户看到的是「明天」——
    *他明明说了下午三点，界面上那个时间凭空消失。
    *判据收紧到「到期文字里明确写着 HH:MM」才回填：只有解析器真的算出了钟点才算数，
    *「明天开会」这类没提时间的（文字里没有 HH:MM）不会被编造出时间。 */
    if (ev.type === "todo" && !ev.start && ev.dueTs) {
      var dueTxt0 = String(ev.due || ev.dateText || "");
      var mt0 = dueTxt0.match(/([01]?\d|2[0-3]):([0-5]\d)/);
      if (mt0) {
        var hh0 = parseInt(mt0[1], 10), mi0 = parseInt(mt0[2], 10);
        ev.start = (hh0 < 10 ? "0" + hh0 : "" + hh0) + ":" + (mi0 < 10 ? "0" + mi0 : "" + mi0);
      }
    }
    /* ③ 同一个数字既被读成周几、又被读成金额 → 按周几算，金额清掉、标题剥残渣。
    *「每周一35」= 周一/三/五 是用户真机确认过的写法（w108/w109 基线），
    *但带「每」的句子走的是 parseCommand 通道，那条路把 35 同时当成了钱，
    *于是标题留下「每35背古诗」、账上多 35 元。同一句话不带「每」时是对的——
    *又是通道分裂。这里用「周几命中段里含这个数字」作为判据，两条通道一起收口。
    *守卫：数字后面跟「块/元/钱」的是真金额（「每周一35块买菜」），一个字节不碰。 */
    if (ev.type === "todo" && ev.repeat && ev.amount != null && ev.amount !== "" && wdS && wdS.hit) {
      var hitStr = String(wdS.hit), amtStr = String(ev.amount);
      var hitPos = bare.indexOf(hitStr);
      if (hitStr.indexOf(amtStr) >= 0 && hitPos >= 0) {
        var tailCh = bare.charAt(hitPos + hitStr.length);
        if (!/[块元钱]/.test(tailCh)) {
          ev.amount = null;
          var txt3 = String(ev.text || "")
            .replace(/^每\s*/, "")
            .replace(new RegExp("^\\s*" + amtStr + "\\s*"), "")
            .replace(/^\s+|\s+$/g, "");
          if (txt3) ev.text = txt3;
        } else {
          /* 2026-11-01 真机 A9/A12：数字后面跟着货币单位 = 它是钱，不是周几。
           * 周期词已由 repeat.js 正确判成「每周一」之后，剥完「每周一」的标题还剩
           * 「35块买菜」——钱对了、周几对了，标题却带着一串钱的残渣。
           * 这里只剥「金额+单位」这一个前缀片段，剥空不动（整条标题就是个金额时不是残渣）。 */
          var txt3m = String(ev.text || "")
            .replace(new RegExp("^\\s*" + amtStr + "\\s*(?:块|元|圆|毛|角|钱)"), "")
            .replace(/^\s+|\s+$/g, "");
          if (txt3m) ev.text = txt3m;
        }
      }
    }
    /* ⑩ 周几把金额吃掉了，而金额后面明明跟着「块/元/钱」→ 把那笔钱还回来。
    *「每周一35块买菜」：本地引擎按 weekDaysOf 把「一35」读成一/三/五，35 顺带被吞，
    *标题剩「块买菜」、金额为空——一条「每周一买菜」的循环待办，钱没了。
    *判据极窄，四条同时成立才动手，缺一条都不碰（③ 的守卫保住了「打车35块」这类）：
    *  ① 是循环待办；② 没有金额；③ 周几命中段里的数字后面紧跟「块/元/钱」；
    *  ④ 剥掉单位后标题还有内容（否则整条标题就是个金额，不是能用的待办）。
    *不动 repeat：用户说的是「每周一」，那就是每周一。 */
    if (ev.type === "todo" && ev.repeat && (ev.amount == null || ev.amount === "") &&
        wdS && wdS.hit) {
      var hit10 = String(wdS.hit), pos10 = bare.indexOf(hit10);
      if (pos10 >= 0) {
        var tail10 = bare.charAt(pos10 + hit10.length);
        var num10 = (hit10.match(/[0-9]+(?=[^\d]*$)/) || [])[0];
        if (/[块元钱]/.test(tail10) && num10 && parseInt(num10, 10) > 0) {
          /* 2026-11-01 真机 A9/A12：周几的判据已在 repeat.js 里改对（35 后面跟「块」
           * 就是钱，不再展开成周三+周五），于是标题里剩下的是「35块买菜」而不是
           * 原来的「块买菜」——补金额的这条规则要把「数字+单位」整段剥掉，
           * 而不是只剥一个光秃秃的单位。两种形态都剥，剥空不动。 */
          var t10 = String(ev.text || "")
            .replace(new RegExp("^\\s*" + num10 + "\\s*[块元钱]\\s*"), "")
            .replace(/^\s*[块元钱]\s*/, "")
            .replace(/^\s+|\s+$/g, "");
          if (t10) {
            ev.text = t10;
            ev.amount = parseInt(num10, 10);
          }
        }
      }
    }
    /* ⑪ 「周五前交报告」→ 标题「前交报告」：周几把「周五」吃掉，留下一个光秃秃的「前」。
    *判据两层，缺一不动：① 原句确实是「周X前 / 周X之前」这种期限写法；
    *② 标题正好以「前」开头。没有第一层就不碰——「前提方案」这种真以「前」开头的词
    *不会因为这条被削。日期已经算对了，这里只修名字。 */
    if (ev.text && /(周|星期|礼拜)[一二三四五六日天]\s*(之)?前/.test(bare) &&
        /^(之前|以前|前)\s*[^\s]/.test(String(ev.text))) {
      var t11 = String(ev.text).replace(/^(之前|以前|前)\s*/, "").replace(/^\s+|\s+$/g, "");
      if (t11) ev.text = t11;
    }
    /* ⑤ 有了开始时刻却没有日期 → 用今天补上。
    *同一条「上午八到10点画画」：智能入口给 11/1 08:00，待办入口 dueTs 是空的
    *（parseCommand 通道不算钟点）。用户在待办栏说「上午八到10点」，结果那条
    *待办没有日期，今天不出现、明天也不出现。区间既然是用户明说的，
    *就按今天那个时刻排期；有 dueTs 的不动。只对 todo——习惯靠 at，不占 dueTs。 */
    if (ev.type === "todo" && ev.start && !ev.dueTs) {
      var s5 = String(ev.start).split(":");
      var h5 = parseInt(s5[0], 10), m5 = parseInt(s5[1], 10);
      if (isFinite(h5) && isFinite(m5)) {
        var n5 = now instanceof Date ? now : new Date();
        var d5 = new Date(n5.getFullYear(), n5.getMonth(), n5.getDate(), h5, m5, 0, 0);
        ev.dueTs = d5.getTime();
        if (!ev.due) ev.due = "今天 " + ev.start;
      }
    }
    /* ⑥ 习惯带「N天」目标时，标题里不该再留「30天」。
    *带前缀走 parseCommand 会直接把 goal 填好，于是 enhanceTodos 的「!ev.goal」守卫
    *把整段跳过——目标拿到了、标题却还带着「背古诗30天」。这里只做标题剥离。 */
    if (ev.type === "habit" && ev.goal && ev.text) {
      var g6 = String(ev.text).match(/([0-9]{1,4}|[一二两三四五六七八九十]{1,3})\s*天(?![内后以])/);
      if (g6) {
        var t6 = String(ev.text).replace(g6[0], "").replace(/^\s+|\s+$/g, "");
        if (t6) ev.text = t6;
      }
    }
    /* ⑦ 新建的习惯必须带频率。同一条「背古诗30天」，智能入口产出 habit 但没有 repeat
    *（频率成了「未知」），显式「习惯」入口却带 daily——习惯页/日历投影要靠这个字段
    *判断「今天该不该做」，没有它就只能靠下游猜默认值。习惯的默认就是每天，
    *所以在出口统一补上；已有 weekly/monthly 的一律不动（那是用户明说的）。
    *注意只补缺、不改值：这条只管「新建这件事」，不覆盖用户已设的频率——
    *手动建习惯走的是别的入口，不经这里。 */
    if (ev.type === "habit" && !ev.repeat) {
      ev.repeat = { type: "daily" };
    }
    /* ⑧ 账目标题尾部的「，价格 / ，花了」是计量词，不是商品名。
    *带前缀的通道会把「买了一个U盘，价格99」并成一条标题「U盘，价格」——
    *账本上于是显示「U盘，价格 -¥99」，用户以为这笔账叫「价格」。
    *剥掉尾部计量词（只在它是**尾部**、且这条确实有金额时才剥）。 */
    if ((ev.type === "expense" || ev.type === "income") && ev.amount != null && ev.text) {
      var t8 = String(ev.text)
        .replace(/[，,、]\s*(价格|价钱|花了|付了|一共|共|合计|总共|总计|费用)\s*$/, "")
        .replace(/^\s+|\s+$/g, "");
      if (t8) ev.text = t8;
    }
    /* ⑨「每月交500房租」= 循环待办（用户 11-01 确认），不是这个月已花的钱：原来落成
    *一笔 ¥500 支出，账本凭空多一笔、「每月要交」还没有提醒。字段照抄「每月1号交房租」：
    *todo + repeat{monthly,day} + 金额清空 + 不带单次日期。三条判据同时成立才动手：
    *① 句里有「每月」；② 动词是定期支付类（交/缴/还/付/扣/充/续/订，所以「每月吃饭3000」
    *是预算不是账单）；③ 无已付痕迹（花了/买了/付了/交了/刚交/已交）。
    *账目、todo、前缀 parseCommand 三种落点都要收；已带 weekly/monthly 的一律不动。
    *判据下沉到分句：「房租2500，每月交」那条落在「房租2500」分句里，没有「每月」→ 不改判。 */
    var own9 = "";
    if (moSegs.length) {
      /* 比对前先去数字去空白：「每月交500房租」的产物标题是「每月交房租」，
       *和原句分句差一个 500，直接 indexOf 会失配，于是 ⑨ 整条哑火。 */
      var norm9 = function (s) { return String(s).replace(/[0-9０-９．.]+/g, "").replace(/\s+/g, ""); };
      var tx9raw = String(ev.text || "").replace(/^\s+|\s+$/g, "");
      var tx9n = norm9(tx9raw);
      for (var q9 = 0; q9 < moSegs.length; q9++) {
        var sg9 = norm9(moSegs[q9]);
        if (tx9n && sg9.indexOf(tx9n) >= 0) { own9 = moSegs[q9]; break; }
      }
      if (!own9 && !tx9n && moSegs.length === 1) own9 = moSegs[0];
    }
    if (!ev.repeat && own9 &&
        !/(花了|买了|付了|交了|缴了|扣了|刚交|已交|已经交|已经付)/.test(own9) &&
        /(交|缴|还|付|扣|充|续|订)/.test(own9) &&
        (ev.type === "expense" || ev.type === "income" || ev.type === "todo" || ev.type === "note")) {
      ev.type = "todo";
      ev.amount = null;
      ev.repeat = { type: "monthly", day: 1 };
      ev.due = ""; ev.dueTs = null;
      var t9 = String(ev.text || "")
        .replace(/每\s*个?\s*月(?:的)?\s*/, "")
        .replace(/^\s+|\s+$/g, "");
      if (t9) ev.text = t9;
    }
  });
  /* ④ 购物句被拆成「任务 + 价格」两条 → 合成一条账。
  *「买了一个U盘，价格99」被本地引擎切成 [todo 买了一个U盘][expense 价格 99]：
  *账本上多出一条永远打不完的待办，那 99 元则挂在一个叫「价格」的名下，
  *统计里查不到、想改也找不到东西改。两句本是一件事，不该拆成两条。
  *两头判据都窄——前条必须是消费动词开头的无金额条目，后条必须是纯计量词。
  *「打车18，明天报销」两条都不满足（前面有金额、后面不是计量词），不会被误合。 */
  var out = [];
  for (var i = 0; i < evs.length; i++) {
    var cur = evs[i], nxt = evs[i + 1];
    var headTxt = String((cur && cur.text) || "").replace(/^我(?!们)/, "").trim();
    var tailTxt = String((nxt && nxt.text) || "").trim();
    if (cur && nxt &&
        (cur.type === "todo" || cur.type === "note") && cur.amount == null &&
        BUY_HEAD_RE.test(headTxt) &&
        nxt.type === "expense" && nxt.amount != null && PRICE_TAIL_RE.test(tailTxt)) {
      var merged = Object.assign({}, cur);
      merged.type = "expense";
      merged.text = headTxt;
      merged.amount = nxt.amount;
      delete merged.due; delete merged.dueTs; delete merged.repeat;
      delete merged.from; delete merged.to; delete merged.start;
      merged.raw = String(sent || "");
      out.push(merged);
      i++;                       /* 消费掉价格那一条 */
      continue;
    }
    if (cur) out.push(cur);
  }
  /* ⑦「一块蛋糕10块」金额剥走后标题剩「一蛋糕」——量词被一起剥了，补回名词。 */
  for (var q = 0; q < out.length; q++) {
    var eq = out[q];
    if (!eq || eq.type !== "expense" || !eq.text) continue;
    var mq = String(eq.raw || "").match(/[一二两三四五六七八九十][块个只瓶条本盒袋箱杯张颗片桶包卷双副台部件套]\s*([\u4e00-\u9fa5]{1,})/);
    if (!mq || !mq[1]) continue;
    var naked = String(eq.text).match(/^[一二两三四五六七八九十][\u4e00-\u9fa5]+$/);
    if (naked && mq[1] && eq.text === naked[0] && eq.text.slice(1) === mq[1]) eq.text = mq[1];
  }
  return out;
}

/* 版本L：所有出口统一过 enhanceTodos（周几循环/N天目标/区间补全）。
*包装而非散改各 return——parseMulti 有十来个出口，漏一处就又一次两端分裂 */
function parseMulti(text, now) {
  var p;
  try { p = parseMultiInner(text, now); }
  catch (eSync) { p = Promise.reject(eSync); }
  return Promise.resolve(p).then(function (evs) {
    var out = evs;
    try { out = enhanceTodos(out, String(text || ""), now); } catch (eE) { out = evs; }
    try { out = settleEvents(out, String(text || ""), now); } catch (eS) { /* 结算层任何失败都不阻断落库 */ }
    return out;
  });
}

module.exports = {
  parseMulti: parseMulti,
  biasEvents: biasEvents,   /* 版本K：兜底路径也要类型归位 */
  enabled: enabled,
  lastSource: function () { return _lastSource; },
  lastReply: function () { return _lastReply; }
};

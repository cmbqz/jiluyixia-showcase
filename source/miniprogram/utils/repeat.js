/* repeat.js —— 循环任务引擎（S4 / FR-4，S4.3 增加长期范围）
*三种规则（与事件模型 repeat 字段对应）：
*{ type: "daily" }                                    每天
*{ type: "weekly", days: [0-6] }                      每周几（0=周日，可多选）
*{ type: "interval", hours: N, lastRun: ts }          每隔 N 小时
*任意任务（含不重复）可带长期范围字段（事件模型顶层）：
*from: "YYYY-MM-DD", to: "YYYY-MM-DD"                 生效日期区间（学期/项目/备考）
*repeat 任务本体只存一条，"今日是否到期/是否已打卡"由本引擎实时计算
 */
var DAY_CH = { "日": 0, "天": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6,
  /* 2026-10-26 用户语音输入反馈：「周一、三、五」被识别成「周一、3、5」，
     阿拉伯数字进不了 DAY_CH，整句循环就丢了。0 与 7 都按周日处理。 */
  "0": 0, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 0 };

function pad(n) { return n < 10 ? "0" + n : "" + n; }
function todayStr(now) {
  var d = now || new Date();
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

var engine = {

  /* 描述文本：列表展示用（参数为完整事件，兼容只传 repeat 对象的旧调用） */
  describe: function (ev) {
    var r = (ev && ev.repeat) || (ev && (ev.type === "daily" || ev.type === "weekly" || ev.type === "interval") ? ev : null);
    var range = "";
    if (ev && (ev.from || ev.to)) {
      range = " · " + (ev.from || "…") + " ~ " + (ev.to || "…");
    }
    if (!r || !r.type) return range ? range.replace(" · ", "期限 ") : "";
    if (r.type === "daily") return "每天" + range;
    if (r.type === "weekly") {
      var ch = ["日", "一", "二", "三", "四", "五", "六"];
      var ds = (r.days || []).slice().sort(function (a, b) { return a - b; });
      var parity = r.parity === "odd" ? "（单周）" : r.parity === "even" ? "（双周）" : "";
      /* 1.1.2：单双周标注原来插在「每周」和「三」之间，渲染成「每周（单周）三」，
*用户看不出是周三。改成「每周三（单周）」。 */
      return "每周" + ds.map(function (d) { return ch[d]; }).join("、") + parity + range;
    }
    if (r.type === "interval") {
      /* 2026-10-31 主动巡检 B3：每两周/每三周折算成天展示（336 小时没人看得懂） */
      if (r.hours % 24 === 0) return "每 " + (r.hours / 24) + " 天" + range;
      return "每 " + r.hours + " 小时" + range;
    }
    /* W19-R2 修正 G1：monthly 循环标签（缺则待办列表显示空标签）
*2026-10-31 主动巡检 B2：多日期月循环（每月1号15号 → days:[1,15]） */
    if (r.type === "monthly") {
      var mds = (r.days && r.days.length ? r.days : [r.day]).filter(function (x) { return x; });
      return "每月" + mds.join("、") + "号" + range;
    }
    return range ? range.replace(" · ", "期限 ") : "";
  },

  /* 日期是否落在长期范围内（无范围字段视为长期有效） */
  inRange: function (ev, now) {
    if (!ev.from && !ev.to) return true;
    var d = now || new Date();
    var s = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    if (ev.from && s < ev.from) return false;
    if (ev.to && s > ev.to) return false;
    return true;
  },

  /* 单双周判定：repeat.parity = "odd"(单周)/"even"(双周)，以 ev.from（第一周开始日）为第 1 周锚点。
*无 parity 或无锚点日期时视为每周都上。dt 为待判定的日期。 */
  parityOk: function (ev, now) {
    var r = ev && ev.repeat;
    if (!r || !r.parity || !ev.from) return true;
    var a = ev.from.split("-").map(Number);
    var d = now || new Date();
    var t0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var f0 = new Date(a[0], a[1] - 1, a[2]).getTime();
    var weekIdx = Math.floor((t0 - f0) / (7 * 86400000)) + 1;   /* 第 1 周 = 锚点所在 7 天 */
    if (weekIdx < 1) return false;
    return r.parity === "odd" ? weekIdx % 2 === 1 : weekIdx % 2 === 0;
  },

  /* 今日是否到期 */
  isDueToday: function (ev, now) {
    var r = ev.repeat;
    if (!this.inRange(ev, now)) return false;
    if (!r || !r.type) {
      /* 不重复任务：带 from/to 的长期任务，范围内每天到期 */
      if (ev.from || ev.to) return true;
      return false;
    }
    var d = now || new Date();
    if (r.type === "daily") return true;
    if (r.type === "weekly") {
      if ((r.days || []).indexOf(d.getDay()) < 0) return false;
      return this.parityOk(ev, d);
    }
    if (r.type === "interval") {
      if (!r.lastRun) return true;
      return d.getTime() - r.lastRun >= r.hours * 3600 * 1000;
    }
    /* W19-R2 修正 R7：monthly 按日号到期；B2：多日期（days 数组）任一命中即到期 */
    if (r.type === "monthly") {
      if (r.days && r.days.length) return r.days.indexOf(d.getDate()) >= 0;
      return d.getDate() === r.day;
    }
    return false;
  },

  /* 今日是否已打卡（daily/weekly 看 lastDone，interval 看 lastRun 是否在今天） */
  isDoneToday: function (ev, now) {
    var r = ev.repeat;
    if (!r || !r.type) return false;
    var today = todayStr(now);
    if (r.type === "interval") {
      return r.lastRun ? todayStr(new Date(r.lastRun)) === today : false;
    }
    return r.lastDone === today;
  },

  /* 打卡：更新 repeat 字段（返回传给 updateEvent 的 patch） */
  checkinPatch: function (ev, now) {
    var r = JSON.parse(JSON.stringify(ev.repeat));
    var d = now || new Date();
    if (r.type === "interval") r.lastRun = d.getTime();
    else r.lastDone = todayStr(d);
    return { repeat: r };
  },

  /* 从一句话提取循环意图（版本 D 锚定：循环意图必须带「每/逢/天天」标记——
*裸「周X」「上/下/这 + 周X」是绝对日期，走单次待办 + dueTs，不再误建每周循环）：
*"每天喝水" → { daily } ；"每周一三五背单词" → { weekly days[1,3,5] }
*返回 { repeat, text } 或 null（无循环意图则交给普通解析器）
   */
  parseSentence: function (text) {
    var t = String(text || "").trim();
    /* 版本 F（F-4，修 E-4）：变体等价改写——「每晚8点」→「每天晚上8点」（保留时段词）。
       版本 G（G-1）：改写不再限定句首——句中「提醒我每晚8点喝水」同样改写 */
    t = t.replace(/每(晚|夜)/g, "每天晚上").replace(/每(早|晨)/g, "每天早上");
    /* 版本 G（G-1，修循环词位置限制）：daily 词允许出现在句中（「提醒我每天晚上8点喝水」），
       匹配后从 text 剥离该词——与 weekly 分支（本就无 ^）能力对齐。
       版本 H（H-1 真正闭合，前边界约束）：「天天」是叠词，与「明天/今天/后天/昨天/晴天/聊天」
       拼出的「X天天Y」假阳性子串的 Y 是**开放集合**（天气/太/有/好/不/没…），后接黑名单必被
       表外击穿（复审实证 5/9）——改**前边界**：仅句首、标点/空白后，或前一字是主语/助词
       （封闭集合；「X天」时间字的明今前后昨早晚…全部不在集合内）才视为真「天天」。
       「每天/每日/逢天」自带「每/逢」标记、嵌词风险极低，保持无锚 */
    var DAILY_RE = /(?:每天|每日|天天|逢天)/g;
    /* 2026-11-01 独立复核 P0：m 必须在这里声明。
    *下面 161/173/187/205 行都直接 m = t.match(...)，而 m 从未声明。
    *微信真机 ES6→ES5 会注入 "use strict"，对未声明变量赋值直接抛
    *ReferenceError: m is not defined —— 于是整个本地识别引擎 100% 失效：
    *localnlu.detectCycle → aiparse.localTry 的 catch 吞掉 → 判定「本地没把握」
    *→ 等云端 6 秒超时 → 回落 v1 老引擎。真机上「转三圈」+「每35/每买菜/每月
    *不认」全是这一个变量引起的。Node 非严格模式下它会静默变成全局变量，
    *所以 147 套测试一直全绿也发现不了。 */
    var mm, hit = null, m = null;
    while ((mm = DAILY_RE.exec(t))) {
      var prev = mm.index === 0 ? "" : t.charAt(mm.index - 1);
      if (mm[0] === "天天") {
        /* 版本 I（I-2）：封闭集扩容（自查清单：会/说/惯/必/取/议/定/划/诺/始/懂/求/算/想/愿/能/爱）。
           自查推荐的「负向封闭（前一字非时间字）」经实测会击穿 H-1a 锚——「晴天天气热」「聊天天气」
           的前字「晴/聊」不在时间字集，会被放行成 daily；故维持白名单封闭集方案并扩容。
           版本 J（J-3，I-2 残余收尾）：补「持/续」——坚持/保持天天…、继续天天… 恢复 daily */
        if (mm.index !== 0 && !/[，,。！？；;：:\s、～()（）「」『』“”《》〈〉…—]/.test(prev) && !/[我咱你他她它您要得都也还就又再说会惯必取议定划诺始懂求算想愿能爱持续]/.test(prev)) continue;
      }
      /* 版本 I（I-1，修 P2）：「逢天」不得前接「每」——「每逢天气/每逢天下雨/每逢天黑」中
         「逢天」是「每逢+天X」的嵌词子串，命中即误建每日循环且任务名剥坏（「每气变化…」）。
         交替串保留「逢天」以兼容 pp7 结构锚；独立「逢天」用法（罕见）仍可命中 */
      if (mm[0] === "逢天" && prev === "每") continue;
      hit = mm; break;
    }
    if (hit) return { repeat: { type: "daily" }, text: (t.slice(0, hit.index) + t.slice(hit.index + hit[0].length)).replace(/^[，,、:\s]+/, "").trim() };
    /* 2026-10-31 主动巡检 B4：「每周末」= 每周六、日（周末频此前不识别，整句落普通待办） */
    m = t.match(/每个?\s*周末/);
    if (m) {
      return {
        repeat: { type: "weekly", days: [6, 0] },
        text: t.replace(/每个?\s*周末/, "").replace(/^[，,、:\s]+/, "").trim()
      };
    }
    /* 盲区②（2026-10-31 登记）：「工作日站会」——「工作日」是自带的周期语义
*（与裸「周X」不同，它不可能指某个特定星期几），此前整句落 note。
*口径 = 每周一到周五。「每」可选（裸「工作日」也认），但带负向断言避开复合词：
*「工作日报」「工作日总结」「工作日计划」里的「工作日」是词根不是频次；
*「非工作日」前字排除（lookbehind 兼容性差，用 index 手查）。 */
    m = t.match(/(?:每个?\s*)?工作日(?!\s*(?:报|总结|计划|安排|汇|清单|模式|制))/);
    if (m && m.index > 0 && t.charAt(m.index - 1) === "非") m = null;
    if (m) {
      return {
        repeat: { type: "weekly", days: [1, 2, 3, 4, 5] },
        text: t.replace(m[0], "").replace(/^[，,、:\s]+/, "").trim()
      };
    }
    /* 2026-10-31 主动巡检 B1：「每周五18点周报」——原字符类把「18」当周数吞掉
*（days 多出周一、时刻丢失、名字剩「点周报」）。修法：统一字符类照旧
*（兼容语音归一化的混合形态「每周一35」= 一三五，w44 基线），
*匹配后若 run 尾部是数字且紧跟「点/：」钟点——这段数字是时刻不是周几，
*从 run 里切掉还给时刻通道（text 保留「18点周报」让 detectCycle 提 18:00）。
*「每周18点开会」run 全是数字被切空 → 不识别循环（宁可不认也不认错） */
    m = t.match(/每?(?:每|逢)\s*周([一二三四五六日天0-9]{1,7})(?!次)/);
    if (m) {
      var run = m[1];
      /* 2026-11-01 真机 A9/A12：run 尾部的数字有两种身份，原来是按「后面是不是钟点」
       * 一刀切，只挡住了「每周五18点周报」，没能挡住**金额**——
       * 「每周一35块买菜」里的 35 被当成周三+周五，生成 days:[1,3,5]，
       * 买菜变成一周三次、金额还是 35（同一串数字既当钱又当日）。
       * 判据只补一条封闭用法：数字后面紧跟货币单位（块/元/毛/角/钱）→ 它是钱，不是周几。
       * 「每周一35背古诗」「每周一35」这类没有货币单位的保持原口径（= 一三五，w44 基线），
       * 一个字节都不动。 */
      var afterRun = t.slice(m.index + m[0].length);
      var ck = run.match(/([0-9]{1,2})$/);
      if (ck && /^\s*[点:：]/.test(afterRun)) {
        run = run.slice(0, run.length - ck[1].length);
      } else if (ck && /^\s*(?:块|元|圆|毛|角|钱)/.test(afterRun)) {
        run = run.slice(0, run.length - ck[1].length);
      }
      var days = [];
      for (var i = 0; i < run.length; i++) {
        var d = DAY_CH[run[i]];
        if (d !== undefined && days.indexOf(d) < 0) days.push(d);
      }
      if (days.length) {
        return {
          repeat: { type: "weekly", days: days },
          text: t.replace(new RegExp("每?(?:每|逢)\\s*周" + run), "").replace(/^[，,、:\s]+/, "").trim()
        };
      }
    }
    /* 1.2.1（用户确认）：「每周三次」是次数不是周三——均分到固定几天（3 次→一三五）。
    *「上周三次」这类前面是 上/下/这/本 的属于叙述，跳过。 */
    m = t.match(/(?:每|一)?\s*周\s*([0-9一二两三四五六七八九十]{1,2})\s*次/);
    if (m) {
      var prevW = m.index > 0 ? t.charAt(m.index - 1) : "";
      if (!/[上下这原本同]/.test(prevW)) {
        var tms = /^[0-9]+$/.test(m[1]) ? parseInt(m[1], 10) : ({ "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 })[m[1]] || 0;
        /* 分布表：1→周一；2→周二、五；3→周一、三、五；4→周一、三、五、日；5→工作日；6→除周日 */
        var SPREAD = { 1: [1], 2: [2, 5], 3: [1, 3, 5], 4: [1, 3, 5, 0], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6] };
        if (tms >= 1 && tms <= 6) {
          return {
            repeat: { type: "weekly", days: SPREAD[tms].slice(), times: tms },
            text: t.replace(m[0], "").replace(/^[，,、:\s]+/, "").trim()
          };
        }
        if (tms === 7) {
          return { repeat: { type: "daily" }, text: t.replace(m[0], "").replace(/^[，,、:\s]+/, "").trim() };
        }
      }
    }
    /* 2026-10-31 主动巡检 B3：每两/三…周 → interval（折算小时，复用 interval 到期与打卡）。
       放在星期分支之后——「每周三」不会落进来；末尾负向断言避开「每周末」 */
    m = t.match(/每个?\s*([0-9一二两三四五六七八九十]{1,3})\s*个?周(?!末|[一二三四五六日天0-9])/);
    if (m) {
      var wn = /^[0-9]+$/.test(m[1]) ? parseInt(m[1], 10) : ({ "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 })[m[1]] || 0;
      if (wn >= 2) {
        return {
          repeat: { type: "interval", hours: wn * 7 * 24 },
          text: t.replace(/每个?\s*[0-9一二两三四五六七八九十]{1,3}\s*个?周/, "").replace(/^[，,、:\s]+/, "").trim()
        };
      }
    }
    m = t.match(/每\s*(?:隔)?\s*(\d{1,2})\s*(?:个)?小时/);
    if (m) {
      return {
        repeat: { type: "interval", hours: parseInt(m[1], 10) },
        text: t.replace(/每\s*(?:隔)?\s*\d{1,2}\s*(?:个)?小时/, "").replace(/^[，,、:\s]+/, "").trim()
      };
    }
    /* 1.2.1：「隔N天」原来必须带「每」才认，漏了 → 整句落 note 交给 AI 兜成错结果。 */
    m = t.match(/(?:每\s*(?:隔)?|相?隔)\s*([0-9一二两三四五六七八九十]{1,3})\s*天/);
    if (m) {
      /* W19-R2 修正 R7：每隔N天/每N天 → interval（天折算小时，复用 interval 打卡与到期逻辑） */
      var dn = /^[0-9]+$/.test(m[1]) ? parseInt(m[1], 10) : ({ "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 })[m[1]] || 1;
      return {
        repeat: { type: "interval", hours: dn * 24 },
        text: t.replace(/(?:每\s*(?:隔)?|相?隔)\s*[0-9一二两三四五六七八九十]{1,3}\s*天/, "").replace(/^[，,、:\s]+/, "").trim()
      };
    }
    m = t.match(/每个?月(?:的)?\s*([0-9]{1,2}\s*[号日]\s*(?:[和跟与、，,]\s*)?)+/);
    if (m) {
      /* W19-R2 修正 R7：每个月的10号 → monthly（isDueToday 按「日 == day」判定）
*2026-10-31 主动巡检 B2：多日期「每月1号15号」→ days 数组（兼容保留 day=首个）。
*每个数字必须带 号/日——「每月交500」的 500 不会被误当日期 */
      var mdays = (m[0].match(/[0-9]{1,2}/g) || []).map(function (x) { return parseInt(x, 10); })
        .filter(function (x) { return x >= 1 && x <= 31; });
      if (mdays.length >= 2) {
        return {
          repeat: { type: "monthly", days: mdays, day: mdays[0] },
          text: t.replace(m[0], "").replace(/^[，,、:\s]+/, "").trim()
        };
      }
    }
    m = t.match(/每个?月(?:的)?\s*([0-9]{1,2})\s*[号日]?/);
    if (m) {
      /* W19-R2 修正 R7：每个月的10号 → monthly（isDueToday 按「日 == day」判定） */
      var mday = parseInt(m[1], 10);
      if (mday >= 1 && mday <= 31) {
        return {
          repeat: { type: "monthly", day: mday },
          text: t.replace(/每个?月(?:的)?\s*[0-9]{1,2}\s*[号日]?/, "").replace(/^[，,、:\s]+/, "").trim()
        };
      }
    }
    return null;
  }
};

module.exports = engine;

/* aiParse/lib.js —— AI 解析核心逻辑（纯函数，本地可测）
 * 职责：构造 prompt → 调模型服务商 大模型 → 严格校验返回 → 结构化事件数组
 * 设计规则：
 *  - Key 只从 deps.apiKey（云函数环境变量）注入，本文件零硬编码
 *  - deps.fetch 注入，本地测试 mock 模型服务商响应（正常/畸形/空/超时 4 类）
 *  - 「成功但空」必须判 ok:false（空 events 会污染降级链） */

var MODEL_DEFAULT = "your-chat-model";
var MODEL_FALLBACK = "your-chat-model-lite";   /* 主模型忙（1305 等）时自动降级 */
/* 拍课表视觉识别。免费模型 your-vision-model 对密集课表（一屏 30+ 格）识别率不稳定，
 * 用户可只改云函数环境变量换成 your-vision-model-pro 等更强模型，不必改代码重传 */
var OCR_MODEL = process.env.LLM_OCR_MODEL || "your-vision-model";
var UPSTREAM_TIMEOUT = 6000;   // 上游 6s×2次（主+备）最坏 12s，远低于云函数 60s 限额
/* 1.1.1-N2b：原为单次 12s、三次重试共 36s —— 当时的云函数限额是 15s，
 * 后两段必然被平台杀掉，用户看到的是「服务不可用」而不是真实原因。
 * 改为总预算制：预算内按剩余时间分配，不够就跳过后续尝试，至少保证第一段有结论。
 *
 * 1.1.2（用户 10-28「拍课表无法读取」）：config.json 的 timeout 从 15 抬到 60。
 * 15s 里塞不下「单次实测 9.3s × 最多三轮」，第一轮慢一点就只剩一次机会，
 * 密集课表几乎必然 budget-out。现在 60s 里给 OCR 28s，够两轮半；
 * 记账解析那条链（UPSTREAM_TIMEOUT 6s×2）不受影响。 */
var OCR_BUDGET = 28000;
/* 实测（2026-10-27，1080×1920 课表截图，your-vision-model）：单次识别 9.3 秒。
 * 所以单次上限必须 ≥10s 才可能成功，不能为了「多试几次」把每次压到 7s ——
 * 那样三轮全超时，用户反而永远拿不到结果。首轮拿满预算 + 提示词一次命中，
 * 才是这个模型下的正解；快失败（格式错等）时剩余预算还够再试一小轮 */
var OCR_CALL_TIMEOUT = 11500;
/* 1.1.1-N2b（实测）：your-vision-model 的 max_tokens 硬上限就是 1024，
 * 传 4096 会被直接拒绝（1210 max_tokens参数非法），整次识别必失败。
 * 所以不能靠抬 token 解决容量——改用「行式紧凑输出」把 40 门课压进 1024：
 * 一门课一行、竖线分隔，约 20 token，40 行 ≈ 600 token，留足余量。
 * 下面这个常量是模型硬限制，别再往上调 */
var OCR_MAX_TOKENS = 1024;

/* ---------- prompt 构造 ---------- */
function buildMessages(text, baseTs, cats, host) {
  var base = new Date(baseTs || Date.now());
  var dateStr = base.getFullYear() + "-" + (base.getMonth() + 1) + "-" + base.getDate();
  var expCats = (cats && cats.expense || []).join("、") || "餐饮、交通、购物、其他";
  var incCats = (cats && cats.income || []).join("、") || "工资、兼职、其他";
  var sys = [
    "你是个人管理小程序的记账与待办解析引擎。把用户的一句话解析为事件数组。",
    "只输出一个 JSON 对象：{\"events\":[...],\"reply\":\"...\"}，不要输出任何解释文字、不要 Markdown 代码块。",
    "人设：你是「小合」，" + (host || "宿主") + "的随身修仙系统。称呼用户「" + (host || "宿主") + "」，自称「小合」。reply 是你说的话：风格克制、干净、带一点系统腔的修仙味，不超过 18 个字，不用表情符号，不油腻。",
    "reply 规则：events 非空时 reply 简述办理结果；用户在闲聊/提问/下达非记录指令时 events 输出 []，reply 直接自然回应（能帮则帮，帮不了的温和说明）。reply 中严禁编造统计数据（如「第 N 笔」「今日共花 X」——你没有数据，一律不提数字）",
    "事件字段（无把握的字段省略，绝不编造）：",
    '- type: "expense"（支出）| "income"（收入）| "todo"（待办）',
    "- text: 事项简述，去掉金额和时间词后的主体，不超过 12 字",
    "- amount: 数字，仅 expense/income 有；口语金额（人均35、八十多块、二十来块）估成最接近的整数；无金额则省略",
    "- AA制规则（重要）：提到 AA/平摊/几个人分摊时是代付场景，只记用户自己承担的份额。这类事件不要输出 amount，改为输出两个字段：aaTotal（代付总额，数字）、aaPeople（总人数，数字，必须含用户自己——说「和N个人/同事/舍友」时总人数=N+1）；text 加「AA」字样。人均除法由程序完成，你绝不自己算",
    "- 非 AA 场景禁止输出 aaTotal/aaPeople",
    "- category: 从候选分类里选最贴近的一个，都不贴用「其他」",
    "- ts: 毫秒时间戳（数字）。相对日期按今天基准推算（明天/后天/大后天/周X/X月X号/今晚8点）；说不准就省略，交给用户确认",
    '- dateText: 与 ts 对应的中文日期短语（如「明天 18:00」「3月5日」），必有',
    '- 时间段规则：「8:15~9:25」「从A到B」是一件事的起止时间——只输出一条事件：start="HH:MM"、end="HH:MM"、ts=开始时刻；绝不允许把开始和结束拆成两条',
    '- 周期规则：「每天/每周几/工作日…持续N天/到某日为止」只输出一条事件，不逐日罗列：repeat={"type":"daily"} 或 {"type":"weekly","days":[0-6,0=周日]}，顶层 from="YYYY-MM-DD"（第一天）、to="YYYY-MM-DD"（最后一天）；ts=第一次的开始时刻',
    '- 复杂句解析失败时输出 {"events":[]}，让程序降级到规则引擎',
    "- 一句话包含多个动作时必须拆成多条 events；纯闲聊/无法构成事件时输出 {\"events\":[]}",
    "今天基准：baseTs=" + baseTs + "（" + dateStr + "）",
    "候选分类：支出=[" + expCats + "]；收入=[" + incCats + "]",
    "示例1：输入「午饭 28」→ {\"events\":[{\"type\":\"expense\",\"text\":\"午饭\",\"amount\":28,\"category\":\"餐饮\",\"dateText\":\"今天\"}]}",
    "示例2：输入「明天下午3点开会，后天交报告」→ {\"events\":[{\"type\":\"todo\",\"text\":\"开会\",\"dateText\":\"明天 15:00\",\"ts\":<算>},{\"type\":\"todo\",\"text\":\"交报告\",\"dateText\":\"后天\",\"ts\":<算>}]}",
    "示例3：输入「今天发工资8000，打车花了二十来块」→ {\"events\":[{\"type\":\"income\",\"text\":\"发工资\",\"amount\":8000,\"category\":\"工资\",\"dateText\":\"今天\"},{\"type\":\"expense\",\"text\":\"打车\",\"amount\":20,\"category\":\"交通\",\"dateText\":\"今天\"}]}",
    "示例4：输入「和三个同事聚餐花了400，AA」→ {\"events\":[{\"type\":\"expense\",\"text\":\"聚餐AA\",\"aaTotal\":400,\"aaPeople\":4,\"category\":\"餐饮\",\"dateText\":\"今天\"}]}（和3个同事=共4人，含自己）",
    "示例5：输入「上周和四个舍友出去吃饭总共450，AA制」→ {\"events\":[{\"type\":\"expense\",\"text\":\"吃饭AA\",\"aaTotal\":450,\"aaPeople\":5,\"category\":\"餐饮\",\"dateText\":\"上周\"}]}（四个舍友+自己=5人）",
    "示例6：输入「从今天开始往后15天，每天的8:15~9:25要上数学课」→ {\"events\":[{\"type\":\"todo\",\"text\":\"上数学课\",\"start\":\"08:15\",\"end\":\"09:25\",\"ts\":<今天8:15的毫秒>,\"dateText\":\"今天 08:15-09:25\",\"repeat\":{\"type\":\"daily\"},\"from\":\"<今天>\",\"to\":\"<今天+14天>\"}]}（一条循环任务，绝不拆成多条）",
    "示例7：输入「今天好累啊」→ {\"events\":[],\"reply\":\"修行亦有权柄之日，宿主早些歇息\"}（闲聊不硬拆事件）"
  ].join("\n");
  return [
    { role: "system", content: sys },
    { role: "user", content: String(text || "") }
  ];
}

/* ---------- 从模型回复中提取 JSON（剥 ``` 包裹 / 前后杂讯） ---------- */
function extractJson(content) {
  var s = String(content || "").trim();
  var m = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (m) s = m[1].trim();
  var l = s.indexOf("{"), r = s.lastIndexOf("}");
  if (l < 0 || r <= l) return null;
  var body = s.slice(l, r + 1);
  try { return JSON.parse(body); } catch (e) {}
  /* 括号自愈：模型偶发把 ]} 写成 }}（多写）或漏写右括号（少写）。
     两段式：候选 = 原文 / 剥掉结尾连续 }]/空白后；各自扫栈（字符串截断中则弃），按 LIFO 补齐闭合符。
     若自愈后仍解析失败 → null，交给降级链。绝不返回半截脏数据。 */
  var candidates = [body, body.replace(/[}\]\s]+$/, "")];
  for (var k = 0; k < candidates.length; k++) {
    var b = candidates[k], st2 = [], in2 = false, es2 = false, ok = true;
    for (var j = 0; j < b.length; j++) {
      var ch = b[j];
      if (in2) {
        if (es2) es2 = false;
        else if (ch === "\\") es2 = true;
        else if (ch === '"') in2 = false;
        continue;
      }
      if (ch === '"') in2 = true;
      else if (ch === "{" || ch === "[") st2.push(ch);
      else if (ch === "}" || ch === "]") { if (!st2.length) { ok = false; break; } st2.pop(); }
    }
    if (!ok || in2 || es2 || !st2.length) continue;
    var fixed = b;
    while (st2.length) fixed += st2.pop() === "{" ? "}" : "]";
    try { var v = JSON.parse(fixed); if (v && typeof v === "object") return v; } catch (e2) {}
  }
  return null;
}

/* ---------- 事件校验与净化（逐字段，可疑数据丢弃不猜） ---------- */
var TYPE_OK = { expense: 1, income: 1, todo: 1 };
var TS_MIN = 946684800000;   // 2000-01-01

function validateEvents(events) {
  if (!Array.isArray(events) || !events.length) return null;   // 空即失败，走降级
  var out = [];
  events.forEach(function (ev) {
    if (!ev || typeof ev !== "object") return;
    var type = ev.type;
    if (!TYPE_OK[type]) return;
    var text = String(ev.text || "").trim();
    if (!text || text.length > 60) return;
    var item = { type: type, text: text, dateText: String(ev.dateText || "").slice(0, 20) };
    if (type === "expense" || type === "income") {
      var amt;
      /* AA 拆账：总额÷人数在代码里算（模型算术不可靠）；人数含自己，下限 2 防除零/防糊弄 */
      var aaTotal = Number(ev.aaTotal);
      var aaPeople = Math.floor(Number(ev.aaPeople));
      if (isFinite(aaTotal) && aaTotal > 0 && aaPeople >= 2) {
        amt = aaTotal / aaPeople;
      } else {
        amt = Number(ev.amount);
      }
      if (!isFinite(amt) || amt <= 0 || amt > 10000000) return;   // 收支无金额 → 该条不可用
      item.amount = Math.round(amt * 100) / 100;
    }
    var ts = Number(ev.ts);
    if (isFinite(ts) && ts > TS_MIN && ts < TS_MIN + 200 * 365.25 * 86400000) item.ts = Math.round(ts);
    item.category = String(ev.category || "").slice(0, 12);
    /* 时间段（一条事件的起止） */
    var st = String(ev.start || ""), en = String(ev.end || "");
    if (/^\d{1,2}:\d{2}$/.test(st)) item.start = st;
    if (/^\d{1,2}:\d{2}$/.test(en)) item.end = en;
    /* 循环规则（S4 引擎结构）：daily / weekly(days 0-6)；from/to=YYYY-MM-DD 生效区间 */
    var rep = ev.repeat;
    if (rep && typeof rep === "object") {
      if (rep.type === "daily") item.repeat = { type: "daily" };
      else if (rep.type === "weekly" && Array.isArray(rep.days)) {
        var days = rep.days.filter(function (d) { return d === 0 || (d >= 1 && d <= 6); });
        if (days.length) item.repeat = { type: "weekly", days: days };
      }
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(ev.from || ""))) item.from = String(ev.from);
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(ev.to || ""))) item.to = String(ev.to);
    out.push(item);
  });
  return out.length ? out : null;
}

/* ---------- 调上游（deps.fetch 注入；timeout 可按场景放宽） ---------- */
function callUpstream(messages, deps, model, timeout, maxTokens) {
  var payload = JSON.stringify({
    model: model || deps.model || MODEL_DEFAULT,
    messages: messages,
    temperature: 0.2,
    /* 1.1.1-N2b：识别场景不能靠抬 max_tokens 扩容量——your-vision-model 硬上限 1024。
     * 详见 OCR_MAX_TOKENS 注释：改为行式紧凑输出省 token。
     * 记账场景同样按 1024 省额度 */
    max_tokens: maxTokens || 1024
  });
  var opts = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + deps.apiKey
    },
    body: payload
  };
  return Promise.race([
    deps.fetch("https://api.example.com/v1/chat/completions", opts),
    new Promise(function (_, rej) {
      setTimeout(function () { rej(new Error("upstream-timeout")); }, timeout || UPSTREAM_TIMEOUT);
    })
  ]).then(function (res) {
    var body = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    var data = null;
    try { data = JSON.parse(body); } catch (e) { return { ok: false, reason: "bad-upstream-body" }; }
    if (data && data.error) {
      /* 模型服务商 1305/1302/1301/429 = 限流或访问量过大，可降级模型重试 */
      var busy = [ "1305", "1302", "1301", "429" ].indexOf(String(data.error.code)) >= 0;
      return { ok: false, reason: busy ? "upstream-busy" : "upstream-fail" };
    }
    var content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!content) return { ok: false, reason: "no-content" };
    return { ok: true, content: content };
  });
}

/* ---------- 主流程（纯函数，index.js 只做壳） ---------- */
function handler(event, deps) {
  var text = String((event && event.text) || "").trim();
  if (!deps.apiKey) return Promise.resolve({ ok: false, reason: "no-key" });
  if (!text || text.length > 200) return Promise.resolve({ ok: false, reason: "bad-input" });
  var baseTs = Number(event.baseTs) || Date.now();
  var messages = buildMessages(text, baseTs, event.cats, String((event && event.host) || "").slice(0, 6));
  var model = deps.model || MODEL_DEFAULT;
  function process(r) {
    if (!r.ok) return { ok: false, reason: r.reason || "upstream-fail" };
    var parsed = extractJson(r.content);
    var reply = String((parsed && parsed.reply) || "").trim().slice(0, 40);
    var events = parsed && validateEvents(parsed.events);
    /* 闲聊回复：events 空但有人格 reply → 合法结果，前端直接展示（不降级规则引擎） */
    if (!events) {
      if (reply) return { ok: true, source: "ai", events: [], reply: reply };
      return { ok: false, reason: "invalid-events" };
    }
    return { ok: true, source: "ai", events: events, reply: reply };
  }
  function attempt(m) {
    return callUpstream(messages, deps, m).then(process).catch(function (err) {
      return { ok: false, reason: err && err.message === "upstream-timeout" ? "upstream-timeout" : "upstream-error" };
    });
  }
  /* 主模型「忙」或「挂起超时」→ 都换备用模型再试一次；仍失败才交给前端规则兜底 */
  return attempt(model).then(function (r) {
    if (r.ok !== true && model !== MODEL_FALLBACK &&
        (r.reason === "upstream-busy" || r.reason === "upstream-timeout")) {
      return attempt(MODEL_FALLBACK);
    }
    return r;
  });
}

/* ---------- 拍课表识别（your-vision-model 视觉，免费） ----------
 * 输入 imageUrl（云存储临时 https 链接，不塞 base64 避开 1MB 入参限制）。
 * 输出 { ok, items:[{text,teacher,note,days,parity,start,end,startWeek,endWeek}], termStart?, termWeeks? }
 * 识别结果只进编辑弹层供人工核对，绝不直接入库。 */
function buildOcrMessages(imageUrl) {
  var prompt = [
    "你是课程表识别引擎。读这张课程表图片，把每门课提取为一项。",
    "图片可能有两种版式，都按下面的规则读：",
    "① 教务系统网页截图：带「星期一~星期日」表头、左侧节次行的网格表。",
    "② 课表 App（如 WakeUp）截图：左侧是节次时间轴，顶部是周次/日期条，一天一列，",
    "   每个彩色方块里通常两三行字 = 课程名（可能折行）+ 教室（常带 @ 或括号）+ 老师。",
    "版式②的读法（重要）：",
    "- 一个方块就是一门课在这一天的时段，方块里的每一行分别可能是课名/教室/老师，不要整体当课名。",
    "- 同一个方块上下叠了两门课 → 拆成两条，各自带自己的时间。",
    "- 同一门课在好几列（好几天）出现 → 合并成一条，days 写全部星期，不要重复输出多条同名课。",
    "- 淡色/半透明的方块是「非本周」课，同样要识别，不要跳过。",
    "- 顶部日期条、周次数字、左侧节次时间、底部菜单栏都不是课程，不要输出。",
    "只输出一个 JSON 对象：{\"items\":[...],\"termStart\":null,\"termWeeks\":null}，不要解释文字、不要 Markdown 代码块。",
    "items 字段（无把握的字段省略，绝不编造）：",
    '- text: 课程名（如「高等数学」），必须，只要课名本身',
    "- teacher: 老师名（选填）；note: 教室/地点（选填）",
    "- days: 上课星期数组，0=周日、1~6=周一到周六，如 [1,3]；看不清省略",
    '- parity: 表里标「单周」→"odd"、"双周"→"even"，未标注省略',
    "- start/end: 起止时间 \"HH:MM\"（按表内节次时间换算，如第1-2节=08:00~09:40；App 截图直接读方块对应的节次时间）；看不清省略",
    "- startWeek/endWeek: 周次列的起止周数字；看不清省略",
    "- termStart: 第一周开始日期 \"YYYY-MM-DD\"（表头/周次推算，看不清输出 null）；termWeeks: 总周数数字（看不清输出 null）",
    "示例：{\"items\":[{\"text\":\"高等数学\",\"teacher\":\"王明\",\"note\":\"教1-302\",\"days\":[1,3],\"parity\":\"odd\",\"start\":\"08:00\",\"end\":\"09:40\",\"startWeek\":1,\"endWeek\":16}],\"termStart\":\"2026-09-07\",\"termWeeks\":16}"
  ].join("\n");
  /* 视觉模型不支持 system 角色，指令并入 user 消息的 text 段 */
  return [{
    role: "user",
    content: [
      { type: "text", text: prompt },
      { type: "image_url", image_url: { url: String(imageUrl) } }
    ]
  }];
}

/* 1.1.1-N2c 首轮提示词：行式紧凑输出（不是 JSON），且**不要求模型判断星期**
 * 两个硬约束叠在一起才这么写：
 *   ① your-vision-model 的 max_tokens 硬上限 1024，一门课写成 JSON 约 60 token只装得下 17 门；
 *      改成「一行一门课、竖线分隔」约 20 token，40 门满课表也一次输出完
 *   ② 实测（用户真实截图，7 个课块）：your-vision-model / your-vision-model-pro / your-vision-model-2 全都把
 *      整张表的星期写成同一天（表头里高亮加粗那一列），三种提示词策略（数字星期 /
 *      横向百分比 / 抄表头日期）全部塌缩到同一天 —— 模型没有「横向列」定位能力。
 *      与其让它猜错把课表写歪，不如让它只做它擅长的事：读字（课名/教室/老师/时间）。 */
function buildOcrLinesMessages(imageUrl) {
  var prompt = [
    "你是课程表识别引擎。把这张课程表里的每一门课，输出成一行。",
    "图片可能是教务系统网页截图（星期一~日表头 + 节次行），也可能是课表 App 截图",
    "（左侧节次时间轴 + 一天一列 + 彩色方块，方块内两三行分别是课名、教室、老师）。",
    "App 截图里：一个方块 = 一门课；方块上下叠两门就分两行；同一门课在好几列出现就合成一行；",
    "淡色/半透明的「非本周」课也要输出；顶部日期条、周次、底部菜单栏都不要输出。",
    "输出格式：一行一门课，正好 7 列，用竖线 | 分隔，顺序固定——",
    "课名 | 节次 | 起止时间 | 教室 | 老师 | 周次 | 星期",
    "- 节次：这门课占了左边第几节课，写成 1-2 这种；只占一节就写 3",
    "- 起止时间：HH:MM-HH:MM，看它对着左侧时间轴的哪几节（如第 1-2 节 08:20-09:45）",
    "- 周次：如 1-16；看不清写 -",
    "- 星期：看表头「星期一~星期日」和彩色方块所在列，给出你的最佳判断，输出「周一」「周三」这样。",
    "  这是猜测，允许出错（导入前用户会逐条核对）；完全看不出写 -，不要瞎编成同一天。",
    "极重要：最左边那列的「1-2 / 3-4 / 5-6 / 7-8 / 9-10」是第几节课，不是星期，不要写进任何地方当星期。",
    "看不清的字段一律写 -（一个减号），绝不编造。",
    "不要输出 JSON、不要表头、不要序号、不要解释、不要 Markdown。",
    "示例：",
    "高等数学 | 1-2 | 08:20-09:45 | 教1-302 | 王明 | 1-16 | 周一",
    "大学英语 | 3 | 10:05-10:45 | 外语楼B204 | 李娜 | - | 周三"
  ].join("\n");
  return [{
    role: "user",
    content: [
      { type: "text", text: prompt },
      { type: "image_url", image_url: { url: String(imageUrl) } }
    ]
  }];
}

/* 表头文字 → 星期。中文「一/周三/星期日」与英文 Mon/Tue 都认 */
function headToDay(s) {
  var t = String(s || "").trim().toLowerCase();
  if (!t) return null;
  var cn = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 0, "天": 0 };
  var m = t.match(/[一二三四五六日天]/);
  if (m) return cn[m[0]];
  var en = [["sun", 0], ["mon", 1], ["tue", 2], ["wed", 3], ["thu", 4], ["fri", 5], ["sat", 6]];
  for (var i = 0; i < en.length; i++) if (t.indexOf(en[i][0]) === 0) return en[i][1];
  return null;
}

/* 行式输出解析 v3：不按位置猜列，按**内容特征**认列。
 * 踩过的坑（用户真实截图实测）：提示词要「列号」，模型理解成「第几节课」，
 * 节次 8、9 时越过「1~7 才是列号」的判定被当成旧格式 → 教室列读到时间、
 * 老师列读到教室，7 条里 3 条错位。列序既然不可信，就只信内容。 */
var CELL_TIME = /(\d{1,2})\s*[:：]\s*(\d{2})\s*[-~～—–至到]\s*(\d{1,2})\s*[:：]\s*(\d{2})/;
var CELL_DAY_STRONG = /^(?:周|星期|礼拜)\s*([一二三四五六日天1-7])$/;
var CELL_DAY_HEAD = /^[一二三四五六日天]$/;
/* 教室特征：汉字楼名（教/实/楼/馆…）后允许夹 0~2 个汉字再跟楼号
 * ——「实二c203」「教一B503」「三教A201」都是真实截图里的写法，
 * 只认「实+数字」会把这两个最常见的写法漏成「老师」 */
var CELL_ROOMISH = /(?:教|实|楼|馆|室|区|栋|堂|厅|场|中心)[\u4e00-\u9fa5]{0,2}\s*[-–—]?\s*[A-Za-z]?\d{2,4}|^[A-Za-z]{1,3}[-–—]?\d{2,4}$/;

function pad2(n) { n = String(n); return n.length < 2 ? "0" + n : n; }

/* 一个格子的内容 → 它到底是时间 / 节次 / 周次 / 星期 / 教室 / 老师 / 空 */
function classifyCell(raw) {
  var s = String(raw === undefined || raw === null ? "" : raw).trim().replace(/^@+/, "").trim();
  if (!s || /^[-—–—_/\s]+$/.test(s)) return { kind: "empty" };
  var m;
  if ((m = s.match(CELL_TIME))) {
    return { kind: "time", start: pad2(m[1]) + ":" + m[2], end: pad2(m[3]) + ":" + m[4] };
  }
  if ((m = s.match(CELL_DAY_STRONG))) return { kind: "day", day: headToDay(m[1]) };
  if ((m = s.match(/^第?\s*(\d{1,2})\s*[-~～—–至到]\s*(\d{1,2})\s*周?$/))) {
    var a = Number(m[1]), b = Number(m[2]);
    if (a >= 1 && b <= 14 && a <= b) return { kind: "period", from: a, to: b };
    if (a >= 1 && a <= 30 && b >= 1 && b <= 30) return { kind: "week", from: a, to: b };
  }
  if ((m = s.match(/^第?\s*(\d{1,2})\s*节?$/))) {
    var n = Number(m[1]);
    if (n >= 1 && n <= 14) return { kind: "period", from: n, to: n };
  }
  if (CELL_DAY_HEAD.test(s)) return { kind: "dayweak", day: headToDay(s) };
  if (/(?:周|星期|礼拜)/.test(s)) {
    var d = headToDay(s);
    if (d !== null) return { kind: "day", day: d };
  }
  if (/^(?:单周|双周|单|双)$/.test(s)) return { kind: "parity", value: s.indexOf("双") >= 0 ? "even" : "odd" };
  if (CELL_ROOMISH.test(s) && s.length <= 30) return { kind: "room", value: s };
  return { kind: "text", value: s };
}

function parseOcrLines(text) {
  var lines = String(text || "").replace(/\r/g, "").split("\n");
  var out = [];
  var pad = pad2;
  for (var i = 0; i < lines.length; i++) {
    /* 实测：模型爱把行写成「| 课名 | … |」的表格样式（首尾各多一根竖线），
     * 不剥掉就会把空串当课名，整表判成 0 条 —— 「识别成功却提示没认出」的坑 */
    var line = lines[i].replace(/^[\s>*#•·]+/, "").trim().replace(/^\|+/, "").replace(/\|+$/, "").trim();
    if (!line || !/[|｜]/.test(line)) continue;
    var cols = line.split(/\s*[|｜]\s*/);
    if (cols.length < 2) continue;

    var name = String(cols[0] || "").trim().replace(/^[「『"'（(]|[」』"'）)]$/g, "").trim();
    /* 实测：模型常把「课名@教室老师」挤进第一列（如 软件项目综合实训@实二c203李卓），先按 @ 拆 */
    var tail = "";
    var at = name.indexOf("@");
    if (at > 0) { tail = name.slice(at + 1).trim(); name = name.slice(0, at).trim(); }
    if (!name || name.length > 30) continue;
    if (/^(课名|课程名?|名称|科目|时间|星期|星期几)$/.test(name)) continue;
    if (OCR_HEADER_RE.test(name)) continue;

    var o = { text: name };
    var daysStrong = [], daysWeak = [], texts = [], room = "", tch = "", start = "", end = "";

    function eat(cellRaw) {
      var c = classifyCell(cellRaw);
      if (c.kind === "time") { if (!start) { start = c.start; end = c.end; } return; }
      if (c.kind === "period") { if (o._period === undefined) { o._period = c.from; o._periodEnd = c.to; } return; }
      if (c.kind === "week") { if (o.startWeek === undefined) { o.startWeek = c.from; o.endWeek = c.to; } return; }
      if (c.kind === "day") { if (daysStrong.indexOf(c.day) < 0) daysStrong.push(c.day); return; }
      if (c.kind === "dayweak") { if (daysWeak.indexOf(c.day) < 0) daysWeak.push(c.day); return; }
      if (c.kind === "parity") { o.parity = c.value; return; }
      if (c.kind === "room") { if (!room) room = c.value; return; }
      if (c.kind === "text") texts.push(c.value);
    }

    for (var c2 = 1; c2 < cols.length; c2++) eat(cols[c2]);
    if (tail) eat(tail);

    /* 剩下的纯文本格：先认教室（含教/实/楼 + 数字），再认老师（2~4 个中文） */
    for (var k = 0; k < texts.length; k++) {
      var t = texts[k];
      if (!room && CELL_ROOMISH.test(t) && t.length <= 30) { room = t; continue; }
      if (!tch && /^[\u4e00-\u9fa5·]{2,4}$/.test(t)) { tch = t; continue; }
      if (!room && t.length <= 30) { room = t; continue; }
    }
    if (start) { o.start = start; o.end = end; }
    if (room) o.note = room;
    if (tch) o.teacher = tch.replace(/老师$/, "");

    var days = daysStrong.length ? daysStrong : daysWeak;
    if (days.length) {
      o.days = days.slice().sort(function (a, b) { return a - b; });
      if (!daysStrong.length) o._dayWeak = true;
    }
    if (o.startWeek !== undefined && (o.startWeek < 1 || o.startWeek > 30)) { delete o.startWeek; delete o.endWeek; }
    if (o._period !== undefined && (o._period < 1 || o._period > 14)) { delete o._period; delete o._periodEnd; }
    out.push(o);
  }
  return out.length ? dropSameDays(out) : null;
}

/* 星期「全同」= 模型没能定位列，整表塌缩到表头高亮那一天（实测三个模型都这样）。
 * 真实课表所有课挤在同一天的概率极低，所以 ≥3 条且星期完全一致时一律判为串列：
 * 清空星期交给用户点，宁可多一步也不把错课表写进去（错数据比没数据害处大）。 */
function dropSameDays(items) {
  if (!items || items.length < 3) return items;
  var first = (items[0].days || []).join(",");
  if (!first) return items;
  for (var i = 1; i < items.length; i++) {
    if ((items[i].days || []).join(",") !== first) return items;
  }
  for (var j = 0; j < items.length; j++) { delete items[j].days; delete items[j]._dayWeak; }
  return items;
}

/* W10 两段式兜底（用户提议）：直接读表两轮失败后启用——
 * 第一段 视觉大模型 只做「文字转录」（识别文字比理解表格结构容易得多），
 * 第二段文本模型把转录文字结构化为课程条目。仍守「绝不编造」纪律 */
function buildTranscribeMessages(imageUrl) {
  return [{
    role: "user",
    content: [
      { type: "text", text: "把这张图片里的所有文字完整转录出来，按表格的行列顺序，每行一条，同一行的各格文字之间用「 | 」分隔。空白格跳过。只输出转录文字，不加任何解释或标题。" },
      { type: "image_url", image_url: { url: String(imageUrl) } }
    ]
  }];
}
function buildStructurizeMessages(transcript) {
  var prompt = [
    "下面是从一张课程表图片转录出来的原始文字（可能乱序、夹杂表头和无关字）。把它还原为课程条目 JSON。",
    "只输出一个 JSON 对象：{\"items\":[...],\"termStart\":null,\"termWeeks\":null}，不要解释。",
    "items 字段：text=课程名（必须，原文照抄不编造），teacher=老师（选填），note=教室（选填），",
    "days=星期数组(0=周日,1~6=周一到周六，从「周一/周二/星期三/Wed」等词推断)，",
    "parity=单周odd/双周even（选填），start/end=起止时间\"HH:MM\"（选填，可由节次推算如第1-2节=08:00~09:40），",
    "startWeek/endWeek=起止周（选填）。看不清或推断不出的字段一律省略；与课程无关的行丢弃。",
    "转录文字：",
    String(transcript || "").slice(0, 3000)
  ].join("\n");
  return [{ role: "user", content: prompt }];
}
/* 1.1.1-N2b：兜底第三段也用行式输出，理由同 buildOcrLinesMessages——
 * 文本模型同样吃 1024 token，JSON 装不下一周满课 */
function buildStructurizeLinesMessages(transcript) {
  var prompt = [
    "下面是从一张课程表图片转录出来的原始文字（可能乱序、夹杂表头和无关字）。",
    "把其中的每一门课还原成一行，正好 6 列，竖线 | 分隔，顺序固定：",
    "课名 | 星期 | 起止时间 | 教室 | 老师 | 周次",
    "- 星期用数字，0=周日、1~6=周一到周六，多天用逗号，如 1,3",
    "- 起止时间 HH:MM-HH:MM，可由节次推算（第1-2节=08:00-09:40）",
    "- 周次如 1-16；看不清的列写 -",
    "课名必须原文照抄，绝不编造；与课程无关的行（表头、页码、学期、周五这种单个词）丢弃。",
    "只输出这些课行，不要 JSON、不要表头、不要序号、不要解释。",
    "转录文字：",
    String(transcript || "").slice(0, 3000)
  ].join("\n");
  return [{ role: "user", content: prompt }];
}
/* W-17 重试特化 prompt：常规识别失败后，改用「逐格扫描」强指令——
 * 教务截图常见难点：表格网格线密集、斜拍透视、屏幕反光、小字合并单元格。
 * 放宽到「只给课名+星期也可」，但仍不许编造 */
function buildOcrRetryMessages(imageUrl) {
  var prompt = [
    "这是一张课程表截图（可能是教务系统网页，也可能是课表 App 的手机截屏），字可能很小、格子很密。",
    "请一格一格逐行扫描：先找每一列的星期，再找该格对应的节次/时间，最后读格里的文字。",
    "App 截图里彩色方块常见的三行是「课程名 / 教室 / 老师」，请分开不要混成一个课名；",
    "同一个方块上下叠两门课就拆成两条；同一门课出现在多列时合并成一条并把星期都写进 days。",
    "把能确认的课程尽量多地列出来；某格看不清就省略那个字段，但课名和星期务必尝试给出。",
    "只输出一个 JSON 对象：{\"items\":[...],\"termStart\":null,\"termWeeks\":null}，不要解释、不要 Markdown 代码块。",
    "items 字段：text=课程名（必须），teacher=老师（选填），note=教室（选填），",
    "days=星期数组(0=周日,1~6=周一到周六)，parity=单周odd/双周even（选填），",
    "start/end=起止时间\"HH:MM\"（选填），startWeek/endWeek=起止周（选填）。",
    "看不清的字段一律省略，绝不编造数字或文字。"
  ].join("\n");
  return [{
    role: "user",
    content: [
      { type: "text", text: prompt },
      { type: "image_url", image_url: { url: String(imageUrl) } }
    ]
  }];
}

/* OCR 结果校验：逐字段净化，可疑数据丢弃不猜
 * W11b：表头/机构杂词过滤——真机实测 OCR 会把「AI工程师学院」等表头字样当课程条目返回；
 * 「学院/大学」等只做结尾匹配（真课名如「大学生职业发展与就业指导」含「大学」在句中不受影响） */
var OCR_HEADER_RE = /(学院|大学|中学|学校|课程表|时间表|作息)$|学期|学年|星期|周次|学分|绩点|打印|查询|导出|单周|双周|第?[0-9一二三四五]+节/;
function normTime(t) {
  var m = String(t || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  var h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return (h < 10 ? "0" + h : "" + h) + ":" + (mi < 10 ? "0" + mi : "" + mi);
}
function validateOcrItems(items) {
  if (!Array.isArray(items)) return null;
  var out = [];
  items.forEach(function (it) {
    if (!it || typeof it !== "object") return;
    var text = String(it.text || "").trim();
    if (!text || text.length > 30) return;
    if (OCR_HEADER_RE.test(text)) return;   /* 表头/机构/规则字样不是课程 */
    var o = { text: text };
    var tch = String(it.teacher || "").trim().slice(0, 20);
    if (tch) o.teacher = tch;
    var note = String(it.note || "").trim().slice(0, 30);
    if (note) o.note = note;
    if (Array.isArray(it.days)) {
      var days = it.days.map(Number).filter(function (d) { return d === 0 || (d >= 1 && d <= 6); });
      o.days = days.filter(function (d, i) { return days.indexOf(d) === i; }).sort(function (a, b) { return a - b; });
    }
    if (it.parity === "odd" || it.parity === "even") o.parity = it.parity;
    var st = normTime(it.start), en = normTime(it.end);
    if (st) o.start = st;
    if (en) o.end = en;
    var sw = Math.floor(Number(it.startWeek)), ew = Math.floor(Number(it.endWeek));
    if (sw >= 1 && sw <= 30) o.startWeek = sw;
    if (ew >= 1 && ew <= 30) o.endWeek = ew;
    out.push(o);
  });
  return out.length ? out : null;   // 空即失败：糊图/非课表交给前端提示手动补
}

function handlerOcr(event, deps) {
  var imageUrl = String((event && event.imageUrl) || "");
  if (!deps.apiKey) return Promise.resolve({ ok: false, reason: "no-key" });
  if (imageUrl.indexOf("https://") !== 0 || imageUrl.length > 1024) {
    return Promise.resolve({ ok: false, reason: "bad-input" });
  }
  /* 总预算：每次调用按「还剩多少秒」收紧，剩不到 2.5s 就不再发起新的尝试。
   * 这样最坏情况是「识别超时」，而不是被平台杀掉连接（用户会看到无线索的报错） */
  var deadline = Date.now() + OCR_BUDGET;
  function call(msgs, model, tokens) {
    var left = deadline - Date.now();
    if (left < 2500) return Promise.resolve({ ok: false, reason: "budget-out" });
    return callUpstream(msgs, deps, model, Math.min(OCR_CALL_TIMEOUT, left), tokens || OCR_MAX_TOKENS)
      .catch(function (err) {
        return { ok: false, reason: err && err.message === "upstream-timeout" ? "upstream-timeout" : "upstream-error" };
      });
  }
  /* 两种输出格式都吃：行式（首选，省 token）与 JSON（模型偶尔自作主张时兜住）。
   * 行式优先——只有它能在 1024 token 里装下一周满课 */
  function process(r) {
    if (!r.ok) return { ok: false, reason: r.reason || "upstream-fail" };
    var content = r.content || "";
    var out = { ok: true, source: "ai-ocr" };
    var items = parseOcrLines(content);
    if (!items) {
      var parsed = extractJson(content);
      items = parsed && validateOcrItems(parsed.items);
      if (items) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(parsed.termStart || ""))) out.termStart = String(parsed.termStart);
        var tw = Math.floor(Number(parsed.termWeeks));
        if (tw >= 1 && tw <= 30) out.termWeeks = tw;
      }
    }
    if (!items) return { ok: false, reason: "invalid-items" };
    out.items = items;
    /* 模型定位不了列时解析器会把星期清空（见 dropSameDays）——必须明确告诉前端
     * 「这批要用户补点星期」。不吭声写进一张「全在同一天」的错课表，比不识别更糟 */
    var noDay = 0;
    items.forEach(function (it) { if (!(it.days && it.days.length)) noDay++; });
    if (noDay > 0) { out.needDay = true; out.noDayCount = noDay; }
    return out;
  }
  /* 首轮：行式紧凑输出（1024 token 装得下满课表）
   * 次轮：完整 JSON 指令（模型对表格结构理解更好时用）
   * 第三轮：两段式兜底——转录全图文字 → 文本模型结构化（用户 W-17 提议） */
  return call(buildOcrLinesMessages(imageUrl), OCR_MODEL)
    .then(process)
    .then(function (first) {
      if (first && first.ok) { first.source = "ai-ocr-lines"; return first; }
      return call(buildOcrMessages(imageUrl), OCR_MODEL)
        .then(process)
        .then(function (second) {
          if (second && second.ok) { second.source = "ai-ocr-json"; return second; }
          return call(buildOcrRetryMessages(imageUrl), OCR_MODEL)
            .then(process)
            .then(function (third) {
              if (third && third.ok) { third.source = "ai-ocr-retry"; return third; }
              /* 第三段：两段式——转录（视觉）→ 结构化（文本），用户 W-17 提议 */
              var transcript = "";   /* W11c（用户确认 C）：转录稿随失败结果带回，前端贴进粘贴框供用户看/改 */
              return call(buildTranscribeMessages(imageUrl), OCR_MODEL)
                .then(function (tr) {
                  var raw = (tr && tr.ok && tr.content) || "";
                  if (!raw || raw.length < 4) return { ok: false, reason: "invalid-items" };
                  transcript = raw.slice(0, 3000);
                  return call(buildStructurizeLinesMessages(raw), deps.model || MODEL_DEFAULT, OCR_MAX_TOKENS).then(process);
                })
                .then(function (fourth) {
                  if (fourth && fourth.ok) { fourth.source = "ai-ocr-two-stage"; return fourth; }
                  fourth = fourth || { ok: false, reason: "upstream-error" };
                  if (!fourth.ok && transcript) fourth.transcript = transcript;
                  return fourth;
                });
            });
        });
    });
}

module.exports = { buildMessages: buildMessages, extractJson: extractJson, validateEvents: validateEvents, handler: handler, buildOcrMessages: buildOcrMessages, buildOcrRetryMessages: buildOcrRetryMessages, buildTranscribeMessages: buildTranscribeMessages, buildStructurizeMessages: buildStructurizeMessages, buildOcrLinesMessages: buildOcrLinesMessages, buildStructurizeLinesMessages: buildStructurizeLinesMessages, parseOcrLines: parseOcrLines, classifyCell: classifyCell, dropSameDays: dropSameDays, validateOcrItems: validateOcrItems, handlerOcr: handlerOcr, MODEL_DEFAULT: MODEL_DEFAULT, MODEL_FALLBACK: MODEL_FALLBACK, OCR_MODEL: OCR_MODEL, OCR_BUDGET: OCR_BUDGET, OCR_CALL_TIMEOUT: OCR_CALL_TIMEOUT, OCR_MAX_TOKENS: OCR_MAX_TOKENS };

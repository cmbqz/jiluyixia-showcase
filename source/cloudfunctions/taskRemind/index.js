/* 云函数 taskRemind：任务到点提醒（A2）+ 晨报定时推送（D1）
 * ── 客户端动作 ──
 *   action=sync   上传提醒清单 items:[{id, dueTs, text}]（按 OPENID 整体替换，未完成才在清单里）
 *   action=off    清空该用户提醒
 *   （晨报快照走 morningPush 云函数 sync，本函数定时器只读 morning_push 集合执行推送）
 * ── 定时器（config.json triggers，每分钟）──
 *   ① 任务提醒：遍历 task_remind，对 dueTs <= now 且未发送的条目调 subscribeMessage.send，
 *      成功置 sent=true；全部发完或 43101（未订阅）则停用该用户文档。
 *   ② 晨报推送（D1）：遍历 morning_push，匹配各用户 pushTime（北京时间 HH:mm）发送，
 *      lastPushDate 当天去重；43101 停用。
 *
 * TODO(上线前)：
 *   1. 小程序后台申领一次性订阅模板 ×2（任务提醒 / 晨报），模板 ID 填到下方
 *      TEMPLATE_ID 与 MORNING_TEMPLATE_ID（并同步填到 config.js 的 notify.remindTemplateId / morningTemplateId）
 *   2. 模板字段建议：任务=事项(thing,≤20字)+时间(time)；晨报=摘要(thing,≤20字)+日期(date)；
 *      字段编号不同时改 buildTemplateData() / buildMorningTemplateData()
 *   3. 开发者工具右键上传本云函数（依赖与 morningPush 相同：wx-server-sdk）
 */
var cloud = require("wx-server-sdk");
var https = require("https");
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

var db = cloud.database();
var COLLECTION = "task_remind";
var MORNING_COLLECTION = "morning_push";   // D1：晨报快照集合（morningPush sync 维护）
var TEMPLATE_ID = process.env.REMIND_TEMPLATE_ID || "";   // 用户已申领：待办事项提醒（提醒时间 time16 / 事项名称 thing10）
var MORNING_TEMPLATE_ID = process.env.MORNING_TEMPLATE_ID || ""; // 用户已申领：备忘事项提醒（备忘事项 thing3 / 开始时间 time2；2026-10-12 按后台复制件修正为 43 位）

/* W11g-R7 修正（自查 P2-1，遗留 5 轮修复）：task_remind 集合不存在时 sync 的
 * count/add 会 throw(-502005) → 任务提醒清单上传永远失败。与 morningPush 同构自举 */
async function ensureCollection() {
  try { await db.createCollection(COLLECTION); }
  catch (e) { /* 集合已存在 / 已有权限 → 忽略 */ }
}

function pad(n) { return n < 10 ? "0" + n : "" + n; }

/* 按提醒条目组装模板数据（字段编号 = 用户申领模板「待办事项提醒」：time16 提醒时间 / thing10 事项名称） */
function buildTemplateData(item) {
  var d = new Date(item.dueTs);
  var timeText = pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  return {
    thing10: { value: item.text },
    time16: { value: timeText }
  };
}

/* D1：按晨报快照组装模板数据（自 morningPush 移交；字段编号同上对齐） */
function buildMorningTemplateData(snapshot, pushOpts) {
  /* W19 重排：thing3 预算 20 字，天气建议升第一优先（用户：最主要的天气必须显示），
   * 其余按 支出摘要→待办→日程 依次装入，放不下的段丢弃；天气段本身超预算才截断 */
  var parts = [];
  if (pushOpts.advice && snapshot.advice) {
    /* v1.1.1 收尾：取不到天气时给占位，不再整段消失（原行为=静默回落，用户以为坏了） */
    if (snapshot.advice.weatherErr) parts.push("今日天气未取到，进晨记查看");
    else if (snapshot.advice.suggestion) parts.push("今日" + snapshot.advice.suggestion);
  }
  if (pushOpts.summary && snapshot.summary) {
    var s = snapshot.summary;
    var line = "昨日支" + s.expense + "元";
    if (s.prevCount > 0) {
      var diff = Math.round((s.expense - s.prevExpense) * 100) / 100;
      line += diff > 0 ? "（较前日多" + diff + "）" : (diff < 0 ? "（较前日省" + Math.abs(diff) + "）" : "（与前日持平）");
    }
    if (s.todoAll > 0) line += "，办结" + s.todoDone + "/" + s.todoAll + "件";
    parts.push(line);
  }
  if (pushOpts.todos && snapshot.todos && snapshot.todos.all > 0) {
    parts.push("今日待办" + (snapshot.todos.all - snapshot.todos.done) + "件");
  }
  /* W12：今日日程（pushOpts.schedule 开且快照带日程才拼；thing3 ≤20 字由下方预算统一裁） */
  if (pushOpts.schedule && snapshot.schedule && snapshot.schedule.all > 0) {
    parts.push("今日" + snapshot.schedule.all + "节课" + (snapshot.schedule.first ? " 首节" + snapshot.schedule.first : ""));
  }
  if (!parts.length) return null;

  var thing = parts[0];
  for (var i = 1; i < parts.length; i++) {
    if ((thing + "；" + parts[i]).length <= 20) thing += "；" + parts[i];
    else break;   /* 预算尽：低优先级段整段丢弃（保前文完整，不做半句截断） */
  }
  if (thing.length > 20) thing = thing.slice(0, 19) + "…";   /* 仅天气段独超预算时触发 */
  var bj = bjNow();
  return {
    thing3: { value: thing },
    time2: { value: bj.ymd + " " + bj.hhmm }
  };
}

/* D1：北京时间（云函数服务器时区不可靠，显式 UTC+8 计算） */
function bjNow() {
  var d = new Date(Date.now() + 8 * 3600 * 1000);
  return {
    hhmm: pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()),
    ymd: d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate())
  };
}

exports.main = async function (event) {
  var wxContext = cloud.getWXContext();
  var openid = wxContext.OPENID;

  /* 定时触发器调用：无 OPENID、无 action → 扫描推送（任务提醒 + 晨报）
   * W11g-hotfix：集合不存在（如 morning_push 尚未由 sync 创建）时 db 查询会 throw，
   * 旧写法两个 push 顺序 await、无兜底——第一个抛错整个定时器调用失败，第二个也执行不到。
   * 现各自 try-catch，失败以 err 透出到日志（云控制台可直接看到集合缺失原因） */
  if (!event || (!event.action && !openid)) {
    var task, morning;
    try { task = await pushDue(); }
    catch (e) { task = { ok: false, err: String((e && (e.errMsg || e.message)) || e).slice(0, 120) }; }
    try { morning = await pushMorning(); }
    catch (e) { morning = { ok: false, err: String((e && (e.errMsg || e.message)) || e).slice(0, 120) }; }
    return { task: task, morning: morning };
  }

  switch (event.action) {
    case "sync": {
      await ensureCollection();
      var items = Array.isArray(event.items) ? event.items
        .filter(function (it) { return it && it.id && typeof it.dueTs === "number" && it.text; })
        .map(function (it) { return { id: String(it.id), dueTs: it.dueTs, text: String(it.text).slice(0, 20), sent: false }; })
        : [];
      var doc = { openid: openid, items: items, enabled: true, updatedAt: Date.now() };
      var existed = await db.collection(COLLECTION).where({ openid: openid }).count();
      if (existed.total > 0) {
        await db.collection(COLLECTION).where({ openid: openid }).update({ data: doc });
      } else {
        await db.collection(COLLECTION).add({ data: doc });
      }
      return { ok: true, count: items.length };
    }
    case "off": {
      await ensureCollection();
      await db.collection(COLLECTION).where({ openid: openid }).update({
        data: { enabled: false, updatedAt: Date.now() }
      });
      return { ok: true };
    }
    default:
      return { ok: false, err: "unknown action" };
  }
};

/* 每分钟扫描：单用户失败不中断整体 */
async function pushDue() {
  if (!TEMPLATE_ID) {
    console.warn("[taskRemind] TEMPLATE_ID 未配置，跳过推送");
    return { ok: false, err: "template id missing" };
  }
  var now = Date.now();
  var MAX = 100;
  var users = await db.collection(COLLECTION).where({ enabled: true }).limit(MAX).get();
  var results = [];
  for (var i = 0; i < users.data.length; i++) {
    var u = users.data[i];
    var items = u.items || [];
    var allDone = true;
    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      if (it.sent || it.dueTs > now) { if (!it.sent) allDone = false; continue; }
      try {
        await cloud.openapi.subscribeMessage.send({
          touser: u.openid,
          templateId: TEMPLATE_ID,
          page: "pages/tasks/tasks",
          data: buildTemplateData(it)
        });
        results.push({ openid: u.openid, id: it.id, ok: true });
        var patch = {}; patch["items." + j + ".sent"] = true;
        await db.collection(COLLECTION).doc(u._id).update({ data: patch });
      } catch (e) {
        /* 43101 = 用户未订阅/授权过期：停用，避免每分钟无效重试 */
        if (e.errCode === 43101) {
          await db.collection(COLLECTION).doc(u._id).update({ data: { enabled: false } });
          allDone = true;
          break;
        }
        results.push({ openid: u.openid, id: it.id, ok: false, errCode: e.errCode });
        allDone = false;
      }
    }
    /* 清单全部发完 → 停用等待下次 sync 重新激活；超过 48h 的旧清单一并停用 */
    if (allDone || (u.updatedAt && now - u.updatedAt > 172800000)) {
      await db.collection(COLLECTION).doc(u._id).update({ data: { enabled: false } });
    }
  }
  return { ok: true, results: results };
}

/* D1：晨报推送——每分钟扫描 morning_push，匹配各用户 pushTime（北京时间）发送 */
/* W19：推送前直拉实时天气（治"快照陈旧"根因）——快照是用户上次打开 App 时上报的，
 * 天气/建议到 07:00 已过期。云函数出网走 open-meteo（geocoding 城市转坐标 → forecast 拉实况+全天），
 * 失败静默用旧快照兜底（端侧建议规则 buildSuggestion 的精简复刻，见 liteFirstTip） */
var GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
var FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

function httpGetJson(url, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var req = https.get(url, function (res) {
      var chunks = [];
      res.on("data", function (c) { chunks.push(c); });
      res.on("end", function () {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8"))); }
        catch (e) { reject(new Error("bad-json")); }
      });
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs || 3000, function () { req.destroy(new Error("timeout")); });
  });
}

/* W19-R 修正 P2：补全 WMO 有效码——56/57 冻毛毛雨、66/67 冻雨、77 雪粒、85/86 阵雪
 * （此前 fallback「多云」会让冻雨天不提示带伞，安全相关漏报） */
var WCODE_MAP = { 0: "晴", 1: "大致晴", 2: "多云", 3: "阴", 45: "雾", 48: "雾凇", 51: "小毛雨", 53: "毛雨", 55: "大毛雨", 56: "冻毛毛雨", 57: "冻毛毛雨", 61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "冻雨", 71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒", 80: "阵雨", 81: "阵雨", 82: "强阵雨", 85: "阵雪", 86: "阵雪", 95: "雷阵雨", 96: "雷阵雨伴冰雹", 99: "雷阵雨伴冰雹" };
function wcodeText(code) { return WCODE_MAP[code] || "多云"; }

/* 端侧 buildSuggestion 的精简复刻：只出第一条（thing3 总预算 20 字，天气必须完整进第一段）。
 *
 * 2026-10-25 版本C 对齐：端侧已把「天气不错，适合出门」那句万能兜底换成
 * 按危害等级排列的阶梯（冰雹 > 雷暴 > 暴雨 > 暴雪 > 雪 > 雨 > 沙尘 > 雾霾
 * > 高温 > 严寒/偏凉 > 降水概率 > 温差），这里必须同步——
 * 否则用户会看到「首页提醒带伞、推送说天气不错」，两处口径打架。
 * 云函数跑在独立进程里，没法 require miniprogram/utils/weather.js，
 * 所以是"复制一份"，但顺序与措辞保持一字对应；改一边必须改另一边。
 */
function isNum(v) { return typeof v === "number" && !isNaN(v); }

function liteFirstTip(text, temp, tMin, tMax, precipProb) {
  var t = String(text || "");
  if (/冰雹/.test(t)) return "有冰雹，尽量别外出";
  if (/雷暴|雷阵雨|雷电/.test(t)) return "有雷雨，避雨防雷";
  if (/暴雨|大雨/.test(t)) return "有大雨，带伞避积水";
  if (/暴雪|大雪/.test(t)) return "有大雪，路滑慢行";
  if (/雪|雨夹雪/.test(t)) return "有雪，路面滑当心";
  if (/中雨|小雨|阵雨|毛雨/.test(t)) return "有雨，出门带伞";
  if (/沙尘|扬沙|浮尘/.test(t)) return "有沙尘，戴口罩关窗";
  if (/雾|霾/.test(t)) return "能见度低，出行当心";
  if (isNum(tMax) && tMax >= 37) return "高温，防中暑多喝水";
  if (isNum(tMax) && tMax >= 33) return "天热，补水防晒";
  if (isNum(tMin) && tMin <= 0) return "天冷，注意防冻";
  if (isNum(tMin) && tMin <= 8) return "偏凉，穿厚一点";
  if (isNum(precipProb) && precipProb >= 50) return "降水概率" + precipProb + "%，备把伞";
  if (isNum(tMin) && isNum(tMax) && (tMax - tMin) >= 10) return "温差大，带件外套";
  if (/晴/.test(t)) return "晴天，适合出门走走";
  if (/多云/.test(t)) return "多云，气温舒服";
  if (/阴/.test(t)) return "阴天，光线一般";
  return "天气平稳，按计划来";
}

/* 拉新天气并就地刷新 snapshot.advice；任何一步失败都静默回落旧快照（不阻断推送） */
/* v1.1.1 收尾：单跳超时 3s→4s（open-meteo 偶发慢响应，3s 常在中转国家/弱网下误判失败） */
var HOP_MS = 4000;

function withDeadline(p, ms) {
  return Promise.race([p, new Promise(function (res) { setTimeout(function () { res(null); }, ms); })]);
}
async function refreshAdvice(snapshot) {
  var adv = snapshot && snapshot.advice;
  if (!adv || !adv.city) return snapshot;   /* 没设城市=本就没有天气，不算失败 */
  adv.weatherErr = false;
  try {
    var geo = await httpGetJson(GEO_URL + "?name=" + encodeURIComponent(adv.city) + "&count=1&language=zh&format=json", HOP_MS);
    var r = geo && geo.results && geo.results[0];
    if (!r) return snapshot;
    var w = await httpGetJson(FORECAST_URL
      + "?latitude=" + r.latitude + "&longitude=" + r.longitude
      + "&current=temperature_2m,weather_code"
      + "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max"
      + "&timezone=auto&forecast_days=1", HOP_MS);
    var daily = w.daily || {};
    var text = wcodeText((w.current || {}).weather_code);
    adv.weatherText = text;
    adv.temperature = (w.current || {}).temperature_2m;
    adv.suggestion = liteFirstTip(text,
      (w.current || {}).temperature_2m,
      (daily.temperature_2m_min || [])[0], (daily.temperature_2m_max || [])[0],
      (daily.precipitation_probability_max || [])[0]);
    adv.fresh = true;   /* 标记：本次推送用了实时天气（区别于旧快照兜底） */
  } catch (e) {
    /* v1.1.1 收尾：不再纯静默——标记 weatherErr，让推送改发占位文案 */
    adv.weatherErr = true;
    adv.fresh = false;
    console.warn("[taskRemind] refreshAdvice 失败，推送改占位", e && e.message);
  }
  return snapshot;
}

/* W19-R3：HH:mm → 分钟数（补发时限用） */
function toMin(hhmm) {
  var p = String(hhmm || "").split(":");
  return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0);
}

async function pushMorning() {
  if (!MORNING_TEMPLATE_ID) {
    console.warn("[taskRemind] MORNING_TEMPLATE_ID 未配置，跳过晨报推送");
    return { ok: false, err: "template id missing" };
  }
  var bj = bjNow();
  var MAX = 100;
  var users = await db.collection(MORNING_COLLECTION).where({ enabled: true }).limit(MAX).get();
  var results = [];
  for (var i = 0; i < users.data.length; i++) {
    var u = users.data[i];
    /* 当天已发过 → 跳过（lastPushDate 去重，防同一分钟重复触发） */
    if (u.lastPushDate === bj.ymd) { results.push({ openid: u.openid, skip: "sent" }); continue; }
    /* W19-R 修正 P1：时间窗口由「严格相等」改「包含」——上分钟超时没跑完的，这一分钟补发，
     * 不再当天永久漏推（lastPushDate 在发送成功后写入，当天余下分钟自然去重）。
     * W19-R3 修正：补发加 **60 分钟时限**——超窗当天作废（防「sync 重置 lastPushDate 后
     * 晚上突然弹晨报」，用户 20:09 实测复现；漏推损失 < 深夜扰人） */
    var pMin = toMin(u.pushTime), nowMin = toMin(bj.hhmm);
    if (nowMin < pMin) { results.push({ openid: u.openid, skip: "time" }); continue; }
    if (nowMin > pMin + 60) { results.push({ openid: u.openid, skip: "expired" }); continue; }
    /* W19-R 修正 P1：整体 deadline 6s——刷新超时用旧快照先发（refreshAdvice 内部已逐跳 3s 兜底） */
    var snapshot = await withDeadline(refreshAdvice(u.snapshot || {}), 8000);
    if (!snapshot) {
      snapshot = u.snapshot || {};
      /* 整体超时（promise 未完成，catch 不会跑）——同样打标记，否则又是静默 */
      if (snapshot.advice && snapshot.advice.city) snapshot.advice.weatherErr = true;
    }
    var data = buildMorningTemplateData(snapshot, u.pushOpts || {});
    if (!data) { results.push({ openid: u.openid, skip: "empty" }); continue; }
    try {
      await cloud.openapi.subscribeMessage.send({
        touser: u.openid,
        templateId: MORNING_TEMPLATE_ID,
        page: "pages/morning/morning",
        data: data
      });
      /* 发送成功：记当天日期，当日不再重复推 */
      await db.collection(MORNING_COLLECTION).doc(u._id).update({
        data: { lastPushDate: bj.ymd, updatedAt: Date.now() }
      });
      results.push({ openid: u.openid, ok: true });
    } catch (e) {
      /* 43101 = 用户未订阅/授权过期：停用，避免每分钟无效重试 */
      if (e.errCode === 43101) {
        await db.collection(MORNING_COLLECTION).doc(u._id).update({
          data: { enabled: false, updatedAt: Date.now() }
        });
      }
      results.push({ openid: u.openid, ok: false, errCode: e.errCode });
    }
  }
  return { ok: true, results: results };
}

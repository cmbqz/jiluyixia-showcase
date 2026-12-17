/* gaming.js —— 游戏化数值统一入口（FR-2，FR-7 配置化）
 改版0（方案 v2 规则⑥）：pm_profile 唯一写入口收敛到本文件 ——
   getProfile()      读档案（无则返回缺省形状；仅曲线迁移时会一次性回写 curveV 标记）
   saveProfile(p)    整对象写档案（保留未知新字段，调用方读改写）
   realmOf(level)    境界称号（realmStep 配置化，缺省 9）
   addExp(n)         加经验，内部走 getProfile/saveProfile（整对象读改写语义不变，新字段不丢）
   convertExpForCurve(oldExp)  旧曲线→新曲线一次性换算（用户 2026-10-05 确认的存量补偿）
 */
var CONFIG = require("../config/config.js");

var PROFILE_KEY = "pm_profile";

/* ---------- 曲线版本与一次性换算（P2-3 修正，用户确认「加一次性换算/补偿」） ----------
 旧曲线（冻结）：levelStep=100、realmStep=3；新曲线见 costOfLevel（基数×境数，一境 9 级）。
 换算规则：境界与「等」保持（旧一/二/三重 → 新前/中/后期），层取该等满层（补偿向，
 不让存量档案在境内倒退）；级内进度按新级价等比例折算；旧飞升（旧 Lv28+）→ 新飞升
 81000 修为（功德圆满）。落库标记 pm_profile.curveV=2，getProfile 读取时幂等执行。 */
var CURVE_VERSION = 2;
var OLD_LEVEL_STEP = 100;    /* 旧曲线冻结常量（历史口径，勿改） */
var OLD_REALM_STEP = 3;

function convertExpForCurve(oldExp) {
  var e = Math.max(0, Math.floor(oldExp || 0));
  if (e === 0) return 0;
  var oldLevel = Math.floor(e / OLD_LEVEL_STEP) + 1;
  var realmCount = (CONFIG.gamification.realms || []).length;
  var realmIdx = Math.min(Math.floor((oldLevel - 1) / OLD_REALM_STEP), realmCount - 1);
  if (realmIdx < 0) realmIdx = 0;
  var pos = (oldLevel - 1) % OLD_REALM_STEP;          /* 旧重位 0/1/2 */
  var newLevel;
  if (realmIdx === 0) {
    newLevel = pos + 1;                               /* 炼气期层位 1:1（新用户 0 修为不受影响） */
  } else {
    newLevel = realmIdx * 9 + pos * 3 + 3;            /* 对应等的满层（补偿向，境内不倒退） */
  }
  var frac = (e % OLD_LEVEL_STEP) / OLD_LEVEL_STEP;   /* 旧级内进度 0~1 */
  var converted = expForLevel(newLevel) + Math.round(frac * costOfLevel(newLevel));
  return Math.min(expForLevel(82), converted);   /* 封顶 = 新飞升修为 81000 */
}

function getProfile() {
  var p = wx.getStorageSync(PROFILE_KEY);
  if (!p || typeof p !== "object") return { exp: 0, lastSign: "" };
  if (p.curveV !== CURVE_VERSION) {
    /* 一次性曲线换算：换算 → 打版本标记 → 落盘（幂等，二次读取不再进此分支） */
    p.exp = convertExpForCurve(p.exp);
    p.curveV = CURVE_VERSION;
    wx.setStorageSync(PROFILE_KEY, p);
  }
  return p;
}

function saveProfile(p) {
  if (!p || typeof p !== "object") throw new Error("saveProfile: profile must be an object");
  p.curveV = CURVE_VERSION;   /* 新写入一律打曲线版本标记：防止新档案被误判为旧曲线再换算 */
  wx.setStorageSync(PROFILE_KEY, p);
  return p;
}

function realmOf(level) {
  var g = CONFIG.gamification;
  var arr = g.realms || [];
  if (!arr.length) return "";
  var step = g.realmStep || 9;
  var idx = Math.min(Math.floor((((typeof level === "number" && level > 0) ? level : 1) - 1) / step), arr.length - 1);
  if (idx < 0) idx = 0;
  return arr[idx];
}

/* ---------- 升级曲线（用户定稿方案A·问道档） ----------
 每级所需经验 = levelCostBase × 境数（该级所属境的序号，1 起），
 末境（飞升）后封顶不再涨价。曲线收口在此，页面零感知。 */
function costOfLevel(level) {
  var g = CONFIG.gamification;
  var step = g.realmStep || 9;
  var L = (typeof level === "number" && level > 0) ? level : 1;
  var idx = Math.min(Math.floor((L - 1) / step), (g.realms || []).length - 1);
  if (idx < 0) idx = 0;
  return (g.levelCostBase || 200) * (idx + 1);
}

/* 到达 level 级所需的累计修为（= 第 1..level-1 级费用之和） */
function expForLevel(level) {
  var L = Math.max(0, ((typeof level === "number" && level > 0) ? level : 1) - 1);
  var sum = 0;
  for (var i = 1; i <= L; i++) sum += costOfLevel(i);
  return sum;
}

function levelOf(exp) {
  var e = exp || 0;
  var L = 1, acc = 0;
  while (L < 9999) {
    var c = costOfLevel(L);
    if (acc + c > e) break;
    acc += c;
    L++;
  }
  return L;
}

/* 境界进度信息（版本1）：{ name, index, stage(1..realmStep 层), nextRealm, gapExp }
 stage 1..9 → 等 = 前期/中期/后期，层 = 一~三层（页面负责换算文案）
 飞升后 nextRealm=""、gapExp=0 */
function realmInfoOf(exp) {
  var g = CONFIG.gamification;
  var level = levelOf(exp);
  var step = g.realmStep || 9;
  var arr = g.realms || [];
  var idx = Math.min(Math.floor((level - 1) / step), arr.length - 1);
  if (idx < 0) idx = 0;
  var stage = ((level - 1) % step) + 1;
  if (idx >= arr.length - 1) {
    return { name: arr[idx] || "", index: idx, stage: stage, nextRealm: "", gapExp: 0 };
  }
  var nextLevelStart = (idx + 1) * step + 1;   /* 下一境的首级 */
  return {
    name: arr[idx],
    index: idx,
    stage: stage,
    nextRealm: arr[idx + 1],
    gapExp: expForLevel(nextLevelStart) - exp
  };
}

/* ---------- 待办经验分价（用户定稿）：短期 +10 / 长期 +30 ----------
 长期判定全自动：①带循环规则；②from/to 范围型长期任务；③单次待办到期日距 today ≥ taskLongDays(3) 天。
 逾期补办（date 早于 today）与无日期 → 一律按短期薄赏。
 注意：列表行（todayList/allList/weekTasks）不带 date，调用方必须传 _all 里的原始事件。 */
function taskExpOf(ev, now) {
  var g = CONFIG.gamification;
  var short = typeof g.expPerTaskShort === "number" ? g.expPerTaskShort : 10;
  var long = typeof g.expPerTaskLong === "number" ? g.expPerTaskLong : 30;
  ev = ev || {};
  if (ev.repeat) return long;
  if (ev.from || ev.to) return long;
  if (!ev.date) return short;
  var m = String(ev.date).split("-");
  var due = new Date(+m[0], (+m[1] || 1) - 1, +m[2] || 1);
  var n = now || new Date();
  var today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  var diff = Math.round((due - today) / 86400000);
  if (diff < 0) return short;
  return diff >= (g.taskLongDays || 3) ? long : short;
}

/* 修行面板视图数据（版本1）：等级/进度/境界/连击一屏齐 */
function viewOf(exp) {
  var e = exp || 0;
  var level = levelOf(e);
  var step = costOfLevel(level);
  var cur = e - expForLevel(level);
  return {
    level: level,
    cur: cur,
    step: step,
    percent: Math.min(100, Math.round(cur / step * 100)),
    realm: realmOf(level),
    streak: getProfile().streak || 0,
    gold: getProfile().gold || 0
  };
}

/* ---------- 专属编号（改版1）：纪元 2026-01-01 起秒级 8 位，越早用号越小。
 一次生成终身绑定，随备份档案迁移（换机导入即续号）；2029-03 后自然进位 9 位（用户已接受） */
var UID_EPOCH = new Date(2026, 0, 1).getTime();

function uidOf(ts) {
  var secs = Math.floor((ts - UID_EPOCH) / 1000);
  if (!(secs > 0)) secs = 1;   /* 纪元前/异常时钟 → 最小号 00000001 */
  var s = String(secs);
  while (s.length < 8) s = "0" + s;
  return "NO." + s;
}

function ensureUid() {
  var p = getProfile();
  if (p.uid) return p.uid;   /* 已发号：终身不变 */
  p.uid = uidOf(Date.now());
  saveProfile(p);
  return p.uid;
}

/* ---------- 成就图鉴：首亮日期永久存 pm_profile.medals，随备份迁移；已点亮不覆盖 ---------- */
function saveMedal(key, dateStr) {
  var p = getProfile();
  if (!p.medals || typeof p.medals !== "object") p.medals = {};
  if (p.medals[key]) return false;
  p.medals[key] = dateStr;
  saveProfile(p);
  return true;
}

/* ---------- 成就图鉴 v2（1.2.0，用户 10-28「成就图鉴增加和完善，构筑一个更好的体系」） ----------
 旧版：6 枚、单档、判定散在 profile.js 里（页面自己 filter 一遍再逐个比阈值）。
 三个问题：
   ① 只有"点亮/未点亮"，一旦点亮就再无追求——6 枚对小半年用户来说两天集齐；
   ② 判定写在页面，别的页面想展示同一批成就要再抄一遍；
   ③ 没有维度，记账的人和习惯的人看到的是同一批六个字。
 现在：
   · 5 个维度（记账 / 待办 / 习惯 / 攒钱 / 修行），12 个成就
   · 每个成就 3 档（铜 → 银 → 金），同一计数器递进，进度如实显示「当前 / 下一档」
   · 定义与判定全部收在本文件，页面只提供指标、只负责渲染
 兼容（关键）：原来 6 个 key 一个没删，全部作为各自成就的**铜档**保留。
 历史 pm_profile.medals 里那些 key 照旧生效，升级后不会出现"图鉴突然清空"。
 银/金档用 `key@2` / `key@3` 记录首亮日期，与旧 key 并存互不干扰。 */
var MEDAL_DIMS = [
  { key: "ledger",    name: "记账" },
  { key: "todo",      name: "待办" },
  { key: "habit",     name: "习惯" },
  { key: "saving",    name: "攒钱" },
  { key: "cultivate", name: "修行" }
];

/* metric 取自 profile 汇总出来的指标对象；unit 只影响进度文案（"元"要带 ¥ 与千分位） */
var MEDALS = [
  { key: "first_record", dim: "ledger", ch: "初", name: "初记", cond: "记下第一笔账",
    metric: "moneyCount", unit: "笔", tiers: [1, 50, 300] },
  { key: "record100", dim: "ledger", ch: "炼", name: "百炼", cond: "记账 100 笔",
    metric: "moneyCount", unit: "笔", tiers: [100, 500, 2000] },
  { key: "ledger_days", dim: "ledger", ch: "课", name: "日课", cond: "记账 7 天",
    metric: "ledgerDays", unit: "天", tiers: [7, 60, 240] },
  { key: "save1000", dim: "ledger", ch: "盈", name: "余粮", cond: "本月结余 ¥1,000",
    metric: "monthBalance", unit: "元", tiers: [1000, 5000, 20000] },

  { key: "todo_start", dim: "todo", ch: "启", name: "启程", cond: "完成第一件待办",
    metric: "todoDone", unit: "件", tiers: [1, 10, 100] },
  { key: "todo50", dim: "todo", ch: "勤", name: "拂尘", cond: "完成 50 件待办",
    metric: "todoDone", unit: "件", tiers: [50, 200, 1000] },

  { key: "habit30", dim: "habit", ch: "静", name: "修身", cond: "打卡 30 次",
    metric: "habitCount", unit: "次", tiers: [30, 200, 1000] },
  { key: "habit_streak", dim: "habit", ch: "恒", name: "恒心", cond: "习惯连击 3 天",
    metric: "habitStreak", unit: "天", tiers: [3, 21, 90] },

  { key: "save_in", dim: "saving", ch: "沙", name: "聚沙", cond: "攒进 ¥100",
    metric: "savingIn", unit: "元", tiers: [100, 2000, 20000] },
  { key: "save_goal", dim: "saving", ch: "愿", name: "如愿", cond: "达成 1 个目标",
    metric: "savingGoals", unit: "个", tiers: [1, 3, 10] },

  { key: "streak7", dim: "cultivate", ch: "钟", name: "晨钟", cond: "签到连击 7 天",
    metric: "streak", unit: "天", tiers: [7, 30, 100] },
  { key: "level_up", dim: "cultivate", ch: "进", name: "精进", cond: "修为到 Lv.5",
    metric: "level", unit: "级", tiers: [5, 20, 45] }
];

function medalYmd(d) {
  var x = d || new Date();
  var p2 = function (n) { return n < 10 ? "0" + n : "" + n; };
  return x.getFullYear() + "-" + p2(x.getMonth() + 1) + "-" + p2(x.getDate());
}

function medalMetric(metrics, name) {
  var v = metrics && metrics[name];
  return (typeof v === "number" && isFinite(v)) ? v : 0;
}

/* 这个成就在当前指标下能到第几档（0 = 未点亮） */
function medalTierOf(def, metrics) {
  var v = medalMetric(metrics, def.metric), t = 0;
  for (var i = 0; i < def.tiers.length; i++) if (v >= def.tiers[i]) t = i + 1;
  return t;
}

/* 档位在 medals 里的键：铜档沿用旧 key（兼容历史），银/金加 @2 / @3 */
function medalKeyAt(key, tier) {
  return tier <= 1 ? key : key + "@" + tier;
}

function medalAmountText(unit, n) {
  var v = Math.round((Number(n) || 0) * 100) / 100;
  var s = v % 1 === 0 ? String(v) : v.toFixed(2);
  return unit === "元" ? "¥" + s : s + " " + unit;
}

/* 视图：按维度分组，每组带 items；每项含最高档、档位类名、进度、点亮日期 */
function medalViewOf(metrics, medals) {
  medals = medals || {};
  var lit = 0, total = 0;
  var groups = MEDAL_DIMS.map(function (dim) {
    var items = [];
    MEDALS.forEach(function (def) {
      if (def.dim !== dim.key) return;
      var t = 0;
      for (var i = 1; i <= def.tiers.length; i++) {
        if (medals[medalKeyAt(def.key, i)]) t = i;
      }
      var cur = medalMetric(metrics, def.metric);
      var maxed = t >= def.tiers.length;
      var next = maxed ? 0 : def.tiers[t];
      var pct = maxed ? 100 : (next > 0 ? Math.min(100, Math.round(cur * 100 / next)) : 0);
      total += def.tiers.length;
      lit += t;
      items.push({
        key: def.key, ch: def.ch, name: def.name, cond: def.cond,
        tier: t,
        tierCn: t === 0 ? "" : (t === 1 ? "铜" : (t === 2 ? "银" : "金")),
        tierCls: t === 0 ? "" : "t" + t,   /* 视图直接用，省得在 wxml 里拼字符串 */
        nextTierCn: t >= def.tiers.length ? "" : (t === 0 ? "铜" : (t === 1 ? "银" : "金")),
        lit: t > 0,
        maxed: maxed,
        date: t > 0 ? String(medals[medalKeyAt(def.key, t)] || "").slice(5) : "",
        prog: maxed ? "" : (cur > 0 ? medalAmountText(def.unit, cur) + " / " + medalAmountText(def.unit, next)
                                         : "0 / " + medalAmountText(def.unit, next)),
        pct: pct
      });
    });
    return { key: dim.key, name: dim.name, items: items };
  });
  return { lit: lit, total: total, defs: MEDALS.length, groups: groups };
}

/* 达标即点亮（每档只记首亮日期，不覆盖）。一次算完再一次落盘——
 原来每点亮一枚就读写一次 Storage，12 枚成就 × 3 档会写 36 次。 */
function syncMedals(metrics, dateStr) {
  var d = dateStr || medalYmd(new Date());
  var p = getProfile();
  var medals = (p.medals && typeof p.medals === "object") ? p.medals : {};
  var changed = false;
  MEDALS.forEach(function (def) {
    var t = medalTierOf(def, metrics);
    for (var i = 1; i <= t; i++) {
      var k = medalKeyAt(def.key, i);
      if (!medals[k]) { medals[k] = d; changed = true; }
    }
  });
  if (changed) { p.medals = medals; saveProfile(p); }
  return medalViewOf(metrics, medals);
}

function addExp(n) {
  var p = getProfile();
  var oldLevel = levelOf(p.exp);
  p.exp += n;
  /* 1.2.0 二次回归 BUG-06：回收站「彻底删除」要扣回经验，n 会是负数。
   下限 0——历史数据（1.2.0 之前的事件不带 expGain）按类型估算可能多扣，
   扣成负经验会让修行面板出现「-120 / 200」这种看不懂的数。 */
  if (!(p.exp > 0)) p.exp = 0;
  saveProfile(p);
  var level = levelOf(p.exp);
  return { level: level, cur: p.exp - expForLevel(level), leveledUp: level > oldLevel };
}

/* 一条记录值多少经验（1.2.0 二次回归 BUG-06）。
 背景：原来经验只增不减——删一条记录，经验留着。单条无感，但删改多了以后
 等级与实际记录脱钩（用户能看到「一条记录没有，Lv.8」）。
 为什么不在 addExp 时记到事件上、而要在这里按类型反推：
   加分点散在 6 个页面（首页/记账/待办/习惯/攒钱/课表），逐个改漏一个就少扣一条，
   而「类型 → 分值」的口径本来就在 config 里定义着，反推和加分是同一份来源。
   ev.expGain 是留给将来精确记账的钩子：写了就用，没写按类型兜底。
 用途只有一个：回收站「彻底删除」时扣回。软删不动（恢复不用补分），
 7 天自动清理也不扣（用户没主动操作，分数不该突然掉）。
 */
function expOfEvent(ev) {
  if (!ev) return 0;
  if (typeof ev.expGain === "number" && isFinite(ev.expGain)) return Math.max(0, ev.expGain);
  var g = CONFIG.gamification;
  if (ev.type === "habit") return g.expPerHabit || 5;
  if (ev.type === "todo") return taskExpOf(ev, new Date());
  if (ev.type === "expense" || ev.type === "income" || ev.type === "note") return g.expPerRecord || 10;
  return g.expPerRecord || 10;
}

module.exports = {
  addExp: addExp,
  getProfile: getProfile,
  saveProfile: saveProfile,
  realmOf: realmOf,
  levelOf: levelOf,
  costOfLevel: costOfLevel,
  expForLevel: expForLevel,
  realmInfoOf: realmInfoOf,
  viewOf: viewOf,
  convertExpForCurve: convertExpForCurve,
  taskExpOf: taskExpOf,
  expOfEvent: expOfEvent,
  uidOf: uidOf,
  ensureUid: ensureUid,
  saveMedal: saveMedal,
  /* 成就图鉴 v2 */
  MEDALS: MEDALS,
  MEDAL_DIMS: MEDAL_DIMS,
  medalTierOf: medalTierOf,
  medalKeyAt: medalKeyAt,
  medalViewOf: medalViewOf,
  syncMedals: syncMedals
};

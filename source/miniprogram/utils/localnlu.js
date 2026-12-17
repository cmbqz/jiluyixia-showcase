/* ============================================================
*localnlu.js —— 本地智能模型 v2（版本 B，用户批准后落码）
*架构 = v1 规则引擎（parser.js）之上加 5 层：
*L0 归一化   口语金额 → 数字（二十来块 / 八十多 / 一百二 / 一块五）
*L1 意图直取 AA 代付拆账 · 课表文本→循环任务 · 周期任务（每天/每周X/每隔N小时）
*· 限时任务
*L2 掩码     H:MM、第N大节、N-M节 先摘出再解析，杜绝被 moneyMatch 误吞为金额
*L3 智能切分 无标点/空格多事件：金额锚点 + 段首词保守切分（5块一斤 不误切）
*L4 后处理   分类名归一到 config.categories + 餐次降级为标签（category=餐饮 + tags）
*导出：parseMulti(text,now) → event[]；isLowConfidence(text) → {confident,reason}
*（aiparse 本地优先裁决用）；parsePeriodRange(text) → {start,end,text}|null
*（任务页循环分支复用：HH:MM-HH:MM / X点到Y点 / 第N大节 / N-M节 统一时段解析）
*========================================================================== */
"use strict";
var Parser = require("./parser.js");
var Repeat = require("./repeat.js");
var DUE = require("./duedate.js");   /* 1.2.0：日期空格归一（「11 月 3 号」）与到期判定 */
var CONFIG = require("../config/config.js");
/* 习惯词沿用产品词表（FR-7 注册制），避免与习惯页/parser 双源 */
var HABIT_WORDS = Parser.HABIT_WORDS || [];
/* ==========================================================================
*词表：优先级序（医疗/学习/人情 先于 购物——修「药店买药36 → 购物」）
*键名与 config.categories 严格同源；最终还有合法分类守卫兜底（见 postFix）
*========================================================================*/
var CAT_KW = [
/* 1.1.2 体检第三轮：补眼科/牙科——「配眼镜800」原来落到「其他」 */
["医疗", ["药", "医院", "看病", "挂号", "体检", "门诊", "牙医", "诊所", "点滴", "疫苗", "洗牙", "洁牙", "正畸", "眼镜", "配镜", "验光", "拔牙", "补牙"]],
["学习", ["书", "教材", "资料", "打印", "复印", "文具", "网课", "培训", "考试报名", "四六级", "学费", "论文", "知网", "粉笔"]],
["人情", ["随礼", "份子", "礼金", "请客", "送礼", "伴手礼", "满月", "婚宴", "压岁"]],
["居住", ["房租", "房贷", "水电", "水费", "电费", "燃气", "物业", "话费", "网费", "宽带", "取暖", "暖气", "维修", "家电", "酒店", "宾馆", "民宿", "话非", "电fei", "fang租"]],
/* 1.1.2：还款类先于「购物」判定——「还京东白条300」原来被「京东」抢进购物。
房贷仍归居住（居住排在更前面）。 */
["其他", ["花呗", "信用卡", "白条", "借呗", "还款", "滞纳金"]],
/* 2026-10-31 语料缺口：「油卡」是交通预充值（充了200油卡→其他）；「打che」是
「打车」的拼音错字（用户真实语料）。注意「充电宝/充电器」是商品，由 guessCatV2
在交通扫描时掩掉，不让「充电」抢先归交通。 */
["交通", ["打车", "地铁", "公交", "出租", "滴滴", "加油", "加满油", "油费", "油钱", "油卡", "充电", "停车", "洗车", "修车", "didi", "taxi", "高铁", "火车", "机票", "车费", "单车", "骑行", "顺风车", "过路", "高速", "打che"]],
["娱乐", ["电影", "游戏", "K歌", "ktv", "旅游", "门票", "演出", "steam", "剧本杀", "密室", "演唱会", "会员"]],
/* 1.1.2 体检第三轮：删单字「酒/烟」——「酒店两晚600」被「酒」抢进餐饮（酒店已归居住） */
["餐饮", ["早饭", "早餐", "早点", "午饭", "午餐", "晚饭", "晚餐", "夜宵", "宵夜", "外卖", "吃饭", "聚餐", "下馆子", "咖啡", "奶茶", "奶查", "零食", "面条", "拉面", "米饭", "米线", "米粉", "炒面", "拌面", "汤面", "肠粉", "酸辣粉", "凉皮", "肉夹馍", "炒饭", "牛排", "水果", "买菜", "菜", "喝酒", "啤酒", "白酒", "红酒", "买烟", "香烟", "美团", "饿了么", "下午茶", "蜜雪", "雪王", "瑞幸", "库迪", "星巴克", "面", "粉", "米", "粥", "汉堡", "炸鸡", "烧烤", "火锅", "麻辣烫", "串", "寿司", "披萨", "便当", "食堂", "小吃", "面包", "酸奶", "螺蛳粉", "疙瘩汤", "饺子", "包子", "豆浆", "煎饼", "蛋糕", "麦当劳", "肯德基", "kfc", "m记", "汉堡王", "必胜客", "德克士", "华莱士", "卖当劳", "肯德鸡", "饮茶", "排骨", "牛肉", "猪肉", "鸡肉", "鸡蛋", "青菜", "土豆", "西红柿", "豆腐", "白菜"]],
["购物", ["衣服", "鞋", "淘宝", "京东", "拼多多", "化妆品", "快递", "邮费", "买", "网购", "旗舰店", "专柜", "水杯", "手机壳", "口红", "粉底", "面膜", "洗面奶", "眼影", "香水", "护肤品"]],
["其他", ["纸巾", "洗衣", "理发", "剪头发", "快递柜", "理发店", "牙膏", "洗发水", "毛巾", "垃圾袋"]]
];
/* 版本 D 精修：餐饮词表删单字歧义词「面/粉/米」（曾致「粉底液/面膜/洗面奶/粉笔→餐饮」），
*组合词（粉底/面膜/洗面奶→购物、粉笔→学习、牛排→餐饮、洗牙→医疗）已分别归位，
*「牛肉面/中午吃面」类由「炒面/拌面/面条」等双字词与 v1 餐次幽灵转正路径兜住 */
var MEAL_SUB = { "早餐": "早餐", "午餐": "午餐", "晚餐": "晚餐" };
/* v1 规则引擎可能产出的非法分类名 → config 合法名映射（用户确认：不新增「日用」分类，
*纸巾/理发等归「其他」、水电话费归「居住」；「理财」是收入侧分类，支出侧归「其他」） */
var CAT_FIX = { "日用": 1, "理财": 1, "退款": 1, "其他收入": 1 };
/* 合法分类名集合（config.categories 派生，运行时守卫用） */
function legalCats() {
var out = {};
((CONFIG.categories && CONFIG.categories.expense) || []).concat((CONFIG.categories && CONFIG.categories.income) || [])
.forEach(function (c) { out[c.name] = 1; });
return out;
}
/* 过去时间词（v1 只有 大前天/前天/昨天/昨晚/昨早/昨晨 —— 补 上周/上周末/上个月） */
var PAST_REL_V2 = [["寻日", 1], ["琴日", 1], ["上周末", -1], ["上周", -7], ["上个月", -30], ["上月", -30], ["大前天", 3], ["前天", 2], ["昨天", 1], ["昨晚", 1], ["昨早", 1]];
var _evSeq = 0;   /* 1.2.0：事件 id 的毫秒内序号（见 finish） */
function pad2(n) { n = Number(n); return n < 10 ? "0" + n : "" + n; }
function dkey(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function round2(n) { return Math.round(n * 100) / 100; }
function today0(now) { return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0); }
function dayOffset(now, off) { var d = today0(now); d.setDate(d.getDate() - off); return { date: dkey(d), ts: d.getTime() }; }
/* ==========================================================================
*L0 归一化：口语金额 → 阿拉伯数字
*========================================================================*/
var CN_D = { "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
var CN_U = { "十": 10, "百": 100, "千": 1000, "万": 10000, "亿": 100000000 };
var CN_CH = "零〇一二两三四五六七八九十百千万";
function cn2num(str) {
var s = String(str);
var total = 0, section = 0, cur = 0, lastUnit = 0, seenUnit = false, sawZero = false;
for (var i = 0; i < s.length; i++) {
var ch = s.charAt(i);
if (/[0-9]/.test(ch)) { cur = cur * 10 + parseInt(ch, 10); continue; }
if (ch === "零" || ch === "〇") { sawZero = true; cur = 0; continue; }
var u = CN_U[ch];
if (u) {
if (u === 10000 || u === 100000000) { section = (section + cur) * u; total += section; section = 0; cur = 0; }
else { if (cur === 0) cur = 1; section += cur * u; cur = 0; }
lastUnit = u; seenUnit = true;
} else if (CN_D[ch] !== undefined) {
cur = CN_D[ch];
}
}
var n = total + section + cur;
/* 口语省略：一百二 = 120、两千五 = 2500（末尾单数字 + 前有单位 + 中途无「零」） */
if (!sawZero && cur > 0 && cur < 10 && seenUnit && (lastUnit === 100 || lastUnit === 1000 || lastUnit === 10000)) {
n = total + section + cur * (lastUnit / 10);
}
return n;
}
function normalizeMoney(text) {
var t = String(text || "");
/* 1.2.5（第七轮）：千分位先粘回去——逗号是分段符，「工资 8,000」会被拆成 ¥8（与 parser 同源） */
for (var ti = 0; ti < 3; ti++) t = t.replace(/(\d),(\d{3})(?![0-9])/g, "$1$2");
/* 上线检查 P0-3：字母单位换算（2w→20000、1.2w→12000、5k→5000）——此前差 10000 倍且本地自信落库 */
t = t.replace(/(\d+(?:\.\d+)?)\s*[wW](?![a-zA-Z电灯瓦机波泡式])率?/g, function (m, a) { return String(parseFloat(a) * 10000); });
t = t.replace(/(\d+(?:\.\d+)?)\s*[kK](?![a-zA-Z])(?![\u4e00-\u9fa5]{0,6}(?:电视|显示器|屏幕|分辨率))/g, function (m, a) { return String(parseFloat(a) * 1000); });   /* 上线检查 P2：4K电视/2K屏 是分辨率，不参与千位换算 */
/* 全角 → 半角 */
t = t.replace(/[\uFF10-\uFF19]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
t = t.replace(/：/g, ":").replace(/￥/g, "¥");
/* x块y / x块y毛 → x.y（一块五 / 1块5；「5块一斤」的「一」是量词，不算尾数） */
t = t.replace(new RegExp("([0-9" + CN_CH + "]+)\\s*块\\s*([0-9" + CN_CH + "])(?=$|[^0-9\\u4e00-\\u9fa5]|毛)", "g"), function (m, a, b) {
var x = /^[0-9]+$/.test(a) ? parseInt(a, 10) : cn2num(a);
var y = /^[0-9]+$/.test(b) ? parseInt(b, 10) : (CN_D[b] !== undefined ? CN_D[b] : cn2num(b));
return (x + y / 10) + "块";
});
/* 1.1.2：上面的 x块y 会把「13块5毛」变成「13.5块毛」——「毛」字留在原地，
账单名就成了「奶茶毛」。这里收尾把「块毛/块角」并回「块」。 */
t = t.replace(/(\d+(?:\.\d+)?)\s*块\s*(?:毛|角)/g, "$1块");
/* 阿拉伯数字 + 口语后缀：20来块 / 80多 / 100左右 */
t = t.replace(/(\d+(?:\.\d+)?)\s*(来|多|左右|上下|约)\s*(块钱|块|元钱|元|钱)/g, "$1$3");
t = t.replace(/(\d+(?:\.\d+)?)\s*(来|多|左右|上下)(?![\u4e00-\u9fa5])/g, "$1");
/* 中文数字 + 货币单位：二十来块 → 20块 / 八十多块 → 80块 */
t = t.replace(new RegExp("([" + CN_CH + "]{1,8})\\s*(来|多|左右)?\\s*(块钱|块|元钱|元|钱)", "g"), function (m, a, b, u, offset, str) {
if (/^[0-9]+$/.test(a)) return m;
var n = cn2num(a);
if (!isFinite(n) || n <= 0) return m;
/* 1.2.1（真机实测）：「一块蛋糕」是量词不是 1 元——单字小数 +「块」+ 名词时跳过换算。
*「一块钱/一块五/三块买糖/二十块买菜」四种正常金额都不进本分支（详见 docs）。 */
if (a.length === 1 && "一二两三四五六七八九十".indexOf(a) >= 0 && u === "块") {
var ch = str.charAt(offset + m.length);
if (ch && /[\u4e00-\u9fa5]/.test(ch) && !/[钱毛角块元半零]/.test(ch) &&
!/[买卖给付花交兑换租借还收发吃喝看坐打洗修加充寄送剪烫做学报玩住停存取缴退赚]/.test(ch)) {
return m;
}
}
return n + u;
});
/* 中文数字 + 多/来（无单位）：花了八十多 → 80 */
t = t.replace(new RegExp("([" + CN_CH + "]{1,6})\\s*(多|来|左右)(?![\\u4e00-\\u9fa5])", "g"), function (m, a) {
if (a.length < 1) return m;
var n = cn2num(a);
return (isFinite(n) && n > 0) ? String(n) : m;
});
/* 上线检查 P1-3：费用名词语境的裸中文数字（房租三千五/工资一万二/书费一百五）——
*口语最高频形态，此前离线完全记不上；cn2num 自带口语省略（三千五=3500），
*含「千/百/万」高位才转，防「三点」类误转 */
if (/(房租|工资|奖金|水电|水费|电费|话费|书费|学费|费用|年终奖|压岁钱|补课费)/.test(t)) {
t = t.replace(new RegExp("([" + CN_CH + "]{2,6})(?![\u4e00-\u9fa5])", "g"), function (m, a) {
var n = cn2num(a);
return (isFinite(n) && n > 0 && n < 1000000 && /[千百万]/.test(a)) ? String(n) : m;
});
}
/* 消费语境下的裸中文数字：买奶茶花了一百二 → 120（无单位，靠「花了/付了/买了」定调）
*1.1.1-N4：补餐次词（「午饭五十」「晚饭三十五」）——餐饮是最高频的裸数字场景，
*此前要额外说「花了」才会记上。数字后紧跟中文一律不转（「八点」「两个人」「十个人」安全）。 */
/* 1.1.2 体检：「打车二十三」「坐车十五」这类没有「块/元」的中文数字，此前一句都记不上
（语境词表只收了「花了/午饭」这些，交通、缴费全在表外）。钱直接丢了，用户以为记上了。
安全性靠后面的负向断言：数字后紧跟任何汉字都不转，「三公里」「二十个人」「八点」都不会误伤。 */
if (/(花了|付了|消费|支出|一共|总共|合计|买单|早餐|早饭|早点|午餐|午饭|晚餐|晚饭|宵夜|夜宵|下午茶|打车|坐车|停车|加油|看病|挂号|缴费|充值|话费|水费|电费|燃气费|房租|地铁|公交|外卖|快递|理发|洗澡|学费|书费|补课费|买)/.test(t)) {
t = t.replace(new RegExp("([" + CN_CH + "]{2,6})(?![\\u4e00-\\u9fa5])", "g"), function (m, a) {
var n = cn2num(a);
return (isFinite(n) && n > 0 && n < 1000000) ? String(n) : m;
});
}
/* 「水果一百二」「手机三千五」这类没动词、也没费用名词的裸中文金额，上面两张表都够不着，
*整句掉成笔记——钱直接丢了，用户以为记上了。只放行**含高位单位（百/千/万）**的裸数字，
*两条负向断言兜底：① 数字后紧跟任何汉字都不转（三百人/三千步/两百分 全安全）；
*② 不含百/千/万的裸数字不转（「八十」「五十」保持原样）。 */
t = t.replace(new RegExp("([" + CN_CH + "]{2,6})(?![\\u4e00-\\u9fa5])", "g"), function (m, a) {
if (!/[百千万]/.test(a)) return m;
var n = cn2num(a);
return (isFinite(n) && n > 0 && n < 1000000) ? String(n) : m;
});
/* 1.2.1：「花了三十五买水果」——付款词打头 + 数字后紧跟动作词，此前整句落待办、钱丢了。 */
t = t.replace(new RegExp("(花了|付了|消费|支出|买单|结账)\\s*([" + CN_CH + "]{2,6})\\s*(?=(?:买|吃|喝|看|坐|打|洗|修|加|充|寄|送|剪|烫|做|报|玩|住|停|交|缴|租|借|还|给|请|订))", "g"), function (m, a, b) {
if (/^[0-9]+$/.test(b)) return m;
var n = cn2num(b);
return (isFinite(n) && n > 0 && n < 1000000) ? a + String(n) : m;
});
/* 1.2.0 二次回归 BUG-05（2026-10-29）：「中午和朋友吃了顿饭人均八十」——80 元整段落成笔记。
*分摊/合计语境（人均 / 每人 / 一共 / 总共 / 合计 / 均摊 / AA）后面的中文数字几乎必是钱，
*但上面那条通用规则只放行含「百/千/万」的（怕把「八十个」记成钱），「八十」就这么漏了。
*这里用语境词兜住：只有紧跟这些词才转，且数字后不许再跟汉字（「一共八十人」不转）。 */
t = t.replace(new RegExp("(人均|每人|一共|总共|合计|均摊|AA)\\s*(?:是|要|花|付|了)?\\s*([" + CN_CH + "]{2,6})(?![\\u4e00-\\u9fa5])", "g"), function (m, a, b) {
if (/^[0-9]+$/.test(b)) return m;
var n = cn2num(b);
return (isFinite(n) && n > 0 && n < 1000000) ? a + String(n) : m;
});
/* 1.2.0 多角度回归：阿拉伯数字 + 中文「百」（花了1百 → 100）。千/万 下面有、百 一直没做，
*于是「花了1百」被 moneyMatch 读成 **1 元**，差 100 倍，比丢钱更危险（数字看着像对的）。
*同样只在后面不是汉字时换算（1百块 / 1百 / 1百元 转；3百人 / 1百米 不转）。 */
t = t.replace(/([0-9]+(?:\.[0-9]+)?)\s*百(?![\u4e00-\u9fa5])/g, function (m, a) {
return String(parseFloat(a) * 100);
});
t = t.replace(/([0-9]+(?:\.[0-9]+)?)\s*百\s*(?=[块元钱毛])/g, function (m, a) {
return String(parseFloat(a) * 100);
});
/* 1.1.2 体检第四轮：「1亿」原来被 moneyMatch 抓成 1 元 */
t = t.replace(/([0-9]+(?:\.[0-9]+)?)\s*亿/g, function (m, a) { return String(parseFloat(a) * 100000000); });
/* W19-R2 修正 R1：高位单位与毛/角换算——3千5→3500、1.5万→15000、5毛→0.5、两千五→250。
*千/万后若跟「米/升/里/瓦」等非货币语素不转（3千米/1万米 是距离） */
t = t.replace(/([0-9]+(?:\.[0-9]+)?)(千|万)([0-9](?!\d))?(?![\u4e00-\u9fa5]*(?:米|升|克里|瓦|赫|转|位|岁|页|里|欧|克|斤|公斤|伏|安|帕|赫兹|牛|焦|帕斯卡))/g, function (m, a, u, tail) {
var base = parseFloat(a) * (u === "千" ? 1000 : 10000);
var extra = tail ? parseFloat(tail) * (u === "千" ? 100 : 1000) : 0;
return String(base + extra);
});
/* 1.1.2：「28元5角」= 28.5。此前角被拆成「0.5元」另算，金额只取到第一段 28，少记五毛。 */
t = t.replace(/(\d+(?:\.\d+)?)\s*(?:元|块)\s*(\d)\s*[角毛]/g, function (m, a, b) {
return (parseFloat(a) + parseInt(b, 10) / 10) + "元";
});
t = t.replace(/([0-9]+)(毛|角)/g, "0.$1元");
t = t.replace(new RegExp("([" + CN_CH + "]+)(毛|角)", "g"), function (m, a) {
var n = /^[0-9]+$/.test(a) ? parseInt(a, 10) : cn2num(a);
return (isFinite(n) && n > 0 && n < 10) ? "0." + n + "元" : m;
});
/* 纯中文数字短句（两百五/三千五）：仅含高位单位（百/千/万）才整体转，防「三点」被误转 */
if (/^[零〇一二两三四五六七八九十百千]{2,8}$/.test(t.replace(/\s/g, "")) && /[百千万]/.test(t)) {
var whole = cn2num(t.replace(/\s/g, ""));
if (isFinite(whole) && whole > 0) return String(whole);
}
/* W19-R3 修正 P0-2：标识符语境数字掩码（3号楼302/尾号8888/订单号12345/房间号502）——
*编号不是金额，掩掉防止多记一笔幽灵账单（金额可能 8888/12345 级别） */
t = t.replace(/(尾号|订单号|房号|房间号|门牌号?|工号|卡号|编号|车牌|座号|桌号)\s*[:：]?\s*[0-9]{2,}/g, "$1");
t = t.replace(/[0-9一二三四五六七八九十]{1,3}\s*号楼\s*[0-9]{1,4}(?:室|房)?/g, "号楼");
/* W19-R3 修正 P1-1：中文「零」复合金额（十块零八毛 → 10.8 / 十元零五毛 → 10.5）——
*输出统一「N块」（moneyMatch 先命中块段，若拆「10块0.8元」会取到 10 丢毛位） */
t = t.replace(/([0-9一二三四五六七八九十]+)(块|元)零([0-9一二三四五六七八九十])(?:毛|角)?/g, function (m, a, u, b) {
function d2(x) { return /^[0-9]$/.test(x) ? parseInt(x, 10) : (CN_D[x] !== undefined ? CN_D[x] : cn2num(x)); }
var x = d2(a), y = d2(b);
if (!isFinite(x) || !isFinite(y)) return m;
return (x + y / 10) + "块";
});
/* W19-R3 修正 P1-1 归并兜底：「十块零八毛」被上游拆成「10块0.8元」→ 合并 10.8块
*（零复合正则锚「零」，但毛分支先拆掉了「零八毛」，这里收尾） */
t = t.replace(/(\d+(?:\.\d+)?)\s*块\s*0\.(\d)(?:元|毛|角)?/g, function (m, a, b) {
return (parseFloat(a) + parseFloat(b) / 10) + "块";
});
/* 房型/规格：3室1厅 / 2卫 → 不是金额（v1 会把「1厅」的 1 当金额） */
/* W19-R2 修正 D2 残留：房型掩码加负向断言（房/居后接 租费水电燃网 = 费用语素非户型），
*修复「话费100房租2000」被掩成「话费#房租2000」吞掉金额锚点导致两笔并一笔 */
t = t.replace(/\d+\s*(?:室|厅|卫|厨|居|房)(?![租费水电燃网])/g, function (m) { return m.replace(/\d+/g, "#"); });
return t;
}
/* ==========================================================================
*L2 掩码：时间表达式先摘出（防 moneyMatch 把 8:15 当金额 8）
*========================================================================*/
/* W19-R2 修正 R4/R6：RE_TIME_EXPR 补「N点M / N点」整点式（含中文数字）——
*「早读7点20」的 20 此前被 moneyMatch 当金额、「晚上8点打电话」「中午12点吃饭」落 note */
var RE_TIME_EXPR = /[0-9零一二三四五六七八九十]{1,3}\s*点(?:[0-9一二三四五六七八九十]{1,2})?|\d{1,2}[:：]\d{2}|第\s*[一二三四五六七八九十\d]+\s*大?节|[一二三四五六七八九十\d]+\s*[-~～至到]\s*[一二三四五六七八九十\d]+\s*节/g;
function maskTime(t) {
var map = [];
/* 1.2.5（第七轮大数据回归）：「下周一9点开会」的标题曾变成「一9点开会」。
*RE_TIME_EXPR 的钟点允许中文数字，于是「周一9点」被整段当成「一9点」掩掉，
*掩码还原时周几的「一」跟着进了标题。判据：紧挨「周/星期/礼拜」的中文数字不是钟点，
*退回一格重扫，「9点」照样能被掩住。 */
var src = String(t), out = "", last = 0, re = new RegExp(RE_TIME_EXPR.source, "g"), m;
while ((m = re.exec(src))) {
var prev = src.charAt(m.index - 1);
if (/[周星期礼拜]/.test(prev) && /^[零一二三四五六七八九十]/.test(m[0])) { re.lastIndex = m.index + 1; continue; }
map.push(m[0]);
out += src.slice(last, m.index) + "\uE000" + String.fromCharCode(65 + map.length - 1) + "\uE001";
last = m.index + m[0].length;
}
out += src.slice(last);
return { text: out, map: map };
}
function unmask(s, map) {
return String(s == null ? "" : s).replace(/\uE000([A-Z])\uE001/g, function (_, c) {
var i = c.charCodeAt(0) - 65;
return map[i] !== undefined ? map[i] : "";
});
}
/* ==========================================================================
*统一时段解析（导出给任务页循环分支复用，版本 C）：
*HH:MM-HH:MM / X点到Y点(半) / 第N大节 / N-M节 → { start, end, text, raw }
*========================================================================*/
var CN = "[0-9" + CN_CH + "]";
/* 大节（config 学生课表口径）；小节 45 分钟一节，用于「1-2节」这类表述 */
var BIG_PERIOD = { "1": ["08:00", "09:40"], "2": ["10:00", "11:40"], "3": ["14:00", "15:40"], "4": ["16:00", "17:40"], "5": ["19:00", "21:00"] };
var SMALL_START = { 1: "08:00", 2: "08:55", 3: "09:50", 4: "10:45", 5: "14:00", 6: "14:55", 7: "15:50", 8: "16:45" };
function smallEnd(n) {
var st = SMALL_START[n]; if (!st) return "";
var p = st.split(":"), mm = parseInt(p[0], 10) * 60 + parseInt(p[1], 10) + 45;
return pad2(Math.floor(mm / 60)) + ":" + pad2(mm % 60);
}
function cn2int(s) { return /^[0-9]+$/.test(s) ? parseInt(s, 10) : cn2num(s); }
/* 时段词归一：「下午2点」→「14点」，区间两端都按 24 小时制换算。凌晨/早上/上午原样；
*中午 hour<11 则 +12；下午/傍晚/晚上/夜里 hour<12 则 +12。先做区间归一——
*「晚上7点到9点」裸端继承前缀 →「19点到21点」，保证与 tr.raw 同源（detectCourse 靠
*tr.raw 剔时间片段，不同源则替换落空、任务名被污染）；终点自带前缀的各按自己换算。 */
function cvtPeriodHour(p, h) {
var hour = parseInt(h, 10);
if ((p === "下午" || p === "傍晚" || p === "晚上" || p === "夜里") && hour < 12) hour += 12;
/* 盲区①（2026-10-31 登记）：「晚上12点」= 午夜 00:00（parser.js P1-2 同口径），
*此处漏了对齐 → 归一成「12点」被当中午。NLU 侧无跨天回卷，直接折 0。 */
else if ((p === "晚上" || p === "夜里" || p === "半夜") && hour === 12) hour = 0;
else if (p === "中午" && hour < 11) hour += 12;
else if (p === "凌晨" && hour === 12) hour = 0;
return hour;
}
var PERIOD_WORDS = "(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|半夜)";   /* 上线检查 P1-2：半夜入时段组 */
/* 2026-10-31 真机反馈二：中文数字时刻归一——「下午两点例会」「晚上十点半」原样
*传给只认 \\d 的时刻正则全丢（待办页默认填 08:00、首页丢 dueTs）。
*只在时段词后转换（保守）：裸「两点」有歧义（「多一点」「分两点走」）不动。 */
function cnClockToDigit(s) {
var M = { "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
function cnHour(num) {
if (num.length === 1) return num === "十" ? 10 : (M[num] || 0);
if (num.charAt(0) === "十") return 10 + (M[num.charAt(1)] || 0);
if (num.charAt(1) === "十") return (M[num.charAt(0)] || 0) * 10 + (num.length > 2 ? (M[num.charAt(2)] || 0) : 0);
return 0;
}
/* 版本L：无时段词的「八点/晚上10点半」之外的裸「X点」也要归一——
「八到10点画画」的起点「八」原来不带时段词不转，整段 null（真机证实） */
var r = String(s || "").replace(
/(早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)\s*([一二两三四五六七八九十]{1,2})\s*点(半)?/g,
function (m0, per, num, half) {
var h = cnHour(num);
return h >= 1 && h <= 23 ? per + h + "点" + (half || "") : m0;
});
r = r.replace(/([一二两三四五六七八九十]{1,3})\s*点(半)?/g, function (m0, num, half) {
var h = cnHour(num);
return h >= 1 && h <= 23 ? h + "点" + (half || "") : m0;
});
return r;
}
/* 版本L：时刻文本统一预归一入口——中文数字时刻（「八点」「八到10点」）与
开始端省「点」的区间（「8到10点」）都折成标准「N点」形态。
normPeriod 与 parseTimeRangeV2 共用，保证归一文本与 raw 同源
（detectCourse 名称清洗靠同源替换，不同源就会残留「八到10点」）。 */
function normalizeClockText(t) {
var s = cnClockToDigit(t);
return s.replace(/([0-9]{1,2}|[一二两三四五六七八九十]{1,2})\s*(?:到|至|~|～|—)\s*([0-9]{1,2})\s*点/g, function (m0, a, b) {
var aa = /^[0-9]+$/.test(a) ? a : String(cn2int(a));
return aa + "点到" + b + "点";
});
}
function normPeriod(t) {
var s = normalizeClockText(t).replace(new RegExp(PERIOD_WORDS + "?\\s*(\\d{1,2})\\s*点\\s*(?:到|至|~|～|—)\\s*" + PERIOD_WORDS + "?\\s*(\\d{1,2})\\s*点", "g"), function (m, p1, h1, p2, h2) {
var a = cvtPeriodHour(p1, h1);
var b = p2 ? cvtPeriodHour(p2, h2) : cvtPeriodHour(p1 || "", h2);   /* 裸端继承起点前缀 */
/* 2026-10-26 用户 C（语音「周一3、5早上8点到10点」只认到 8 点）：
时段词「早上」被吃掉后，前面的数字会和起点黏成一串——
「周一、3、5早上8点…」→「…5 8点…」→ 正则读成「58点」，
区间校验 s<24 直接失败，整段返回 null。这里补一个空格隔开。 */
return " " + a + "点到" + b + "点";
});
s = s.replace(new RegExp(PERIOD_WORDS + "\\s*(\\d{1,2})\\s*点", "g"), function (m, p, h) {
return " " + cvtPeriodHour(p, h) + "点";
});
return s.replace(/[ \t]{2,}/g, " ").replace(/\s+$/, "");
}
function parseTimeRangeV2(text) {
/* 版本L：预归一走 normalizeClockText（与 normPeriod 同源）——
中文数字时刻与开始端省「点」的区间都在入口折成标准形态。 */
var t = normalizeClockText(text);
var m = t.match(/(\d{1,2})[:：](\d{2})\s*(?:[-~～—到至])\s*(\d{1,2})[:：](\d{2})/);
if (m) return { start: pad2(m[1]) + ":" + m[2], end: pad2(m[3]) + ":" + m[4], text: t.replace(m[0], "").trim(), raw: m[0] };
/* 时段词先归一为 24 小时制（下午2点到4点 → 14点到16点），再走区间匹配 */
var t2 = normPeriod(t);
/* 区间裸端补偿：结束端数值小于开始端（「下午2点到4点」→14点到4点）时，
结束端按区间语义 +12（≤12）；「到凌晨X点」跨天场景不补偿 */
var dawnEnd = /(?:到|至|~|～|—)\s*凌晨/.test(t);
t2 = t2.replace(/([-~～—到至])\s*(\d{1,2})\s*点/, function (m, sep, h) {
var hh = parseInt(h, 10);
var startM = t2.match(/(\d{1,2})\s*点/);
var sh = startM ? parseInt(startM[1], 10) : 0;
if (!dawnEnd && hh < sh && hh <= 12 && hh + 12 <= 23) hh += 12;
return sep + hh + "点";
});
/* X点(半/M分)到Y点(半/M分)——支持「点半」与分钟（版本 D） */
m = t2.match(/(\d{1,2})\s*[点:：]\s*(半|\d{1,2})?\s*分?\s*(?:[-~～—到至])\s*(\d{1,2})\s*[点:：]?\s*(半|\d{1,2})?\s*分?/);
if (m) {
var s = parseInt(m[1], 10), e = parseInt(m[3], 10);
var sm = m[2] === "半" ? 30 : (m[2] ? parseInt(m[2], 10) : 0);
var em = m[4] === "半" ? 30 : (m[4] ? parseInt(m[4], 10) : 0);
if (s < 24 && e < 24 && sm < 60 && em < 60) {
var rawSeg = m[0];
return { start: pad2(s) + ":" + pad2(sm), end: pad2(e) + ":" + pad2(em), text: t2.replace(rawSeg, "").trim(), raw: rawSeg };
}
}
/* 第N大节 → 节次表映射（config 学生课表口径） */
m = t.match(new RegExp("第\\s*(" + CN + ")\\s*大?节"));
if (m) {
var bi = String(cn2int(m[1]));
if (BIG_PERIOD[bi]) return { start: BIG_PERIOD[bi][0], end: BIG_PERIOD[bi][1], text: t.replace(m[0], "").trim(), raw: m[0] };
}
/* N-M节 / 二三节（小节口径） */
m = t.match(new RegExp("(" + CN + ")\\s*(?:[-~～—到至])?\\s*(" + CN + ")\\s*节"));
if (m) {
var s1 = cn2int(m[1]), s2 = cn2int(m[2]);
if (s2 < s1) { var tmp = s1; s1 = s2; s2 = tmp; }
if (SMALL_START[s1]) return { start: SMALL_START[s1], end: smallEnd(s2), text: t.replace(m[0], "").trim(), raw: m[0] };
}
/* W11g-R2 复审补：单时间点（「周三 10:00 数据结构」）——区间/节次都匹配不到时，
*取冒号时刻为开始时间（end 空串），粘贴课表最常见形态之一；end 为空下游已兼容 */
m = t.match(/(\d{1,2})[:：](\d{2})/);
if (m) {
var sp = parseInt(m[1], 10), sm = parseInt(m[2], 10);
if (sp < 24 && sm < 60) return { start: pad2(sp) + ":" + m[2], end: "", text: t.replace(m[0], "").trim(), raw: m[0] };
}
return null;
}
/* ==========================================================================
*L1-a AA 代付拆账（本地纯算术，不该让 AI 做）
*========================================================================*/
function detectAA(text) {
var t = String(text || "");
if (!/(AA|aa|ＡＡ|平摊|均摊|分摊|代付|各付|各出|一起付)/.test(t)) return null;
/* W19-R3 修正 P0-1：幂等——「人均/各/每人」说明金额已是每人口径（AA人均85=记85），
*再按 AA 除会变 42.5（金额直接错一半）；只有「总额+人数」形态才除 */
if (/(?:^|[^0-9一二两三四五六七八九十])人均(?!摊)|各付|各出|各\s*(?=[0-9])|每\s*人/.test(t)) return null;   /* 上线检查 P1-1：收紧边界——「3人均摊」的「人均」是子串误命中 */
/* 人数：① 「一共N个人」② 「N个人」③ 「和/跟 N个 X」→ N+1 */
var people = null, m;
m = t.match(new RegExp("(?:一共|总共|合计|我们)\\s*(" + CN + ")\\s*(?:个|位|名)?\\s*人"));
if (m) people = cn2int(m[1]);
if (people === null) {
m = t.match(new RegExp("(" + CN + ")\\s*个\\s*人"));
if (m) people = cn2int(m[1]);
}
if (people === null) {
m = t.match(new RegExp("(?:和|跟|与|帮)\\s*(" + CN + ")\\s*(?:个|位|名)?\\s*(?:同事|舍友|室友|朋友|同学|伙伴|兄弟|姐妹|人)"));
if (m) people = cn2int(m[1]) + 1;
}
if (people === null && /(?:和|跟|与)\s*(?:同事|舍友|室友|朋友|同学|伙伴)/.test(t)) people = 2;
/* 「AA两个 / AA 2 / 我们仨 / 俩人 / 两位」等人数口语（版本 D，修 P2-4） */
if (people === null) {
m = t.match(/(?:AA|aa|ＡＡ|平摊|均摊|分摊|代付)\s*[：:]?\s*(\d{1,2}|俩|两|三|仨|四|五|六)\s*(?:个|人|位)?/);
if (m) people = /俩|两/.test(m[1]) ? 2 : /仨|三/.test(m[1]) ? 3 : m[1] === "四" ? 4 : m[1] === "五" ? 5 : m[1] === "六" ? 6 : parseInt(m[1], 10);
}
if (people === null) {
/* 上线检查 P1-1：人数藏在「N人均摊/N人一起/3人AA」形态（「3人均摊」此前 people=null 不除） */
m = t.match(/([0-9一二两三四五六七八九十]{1,3})s*人s*(?:均?摊|一起|AA|aa)/);
if (m) people = /^[0-9]+$/.test(m[1]) ? parseInt(m[1], 10) : cn2int(m[1]);
}
if (people === null) {
if (/(我们|咱|俺)?俩/.test(t) || /(两位|两个人|二人)/.test(t)) people = 2;
else if (/(我们|咱|俺)?仨/.test(t) || /(三个人|三人)/.test(t)) people = 3;
}
/* 总额：排除「个数词」后的最大金额；优先带「总共/一共/花了/付了/合计」的 */
var cands = [];
var re = /(\d+(?:\.\d+)?)(?!\s*(?:个|位|名|人|次|小时|分钟|天|周|月|年|号|日|点|节))/g, mm;
while ((mm = re.exec(t))) cands.push({ v: parseFloat(mm[1]), i: mm.index });
if (!cands.length) return null;
var marked = cands.filter(function (c) {
var pre = t.slice(Math.max(0, c.i - 4), c.i);
return /(总共|一共|合计|花了|付了|消费|总计|买单)/.test(pre);
});
var total = (marked.length ? marked : cands).sort(function (a, b) { return b.v - a.v; })[0].v;
if (!(total > 0) || !(people >= 2)) return null;
/* 主体：去掉数字/人数/AA 词，留「干了什么」 */
var body = t
.replace(/(总共|一共|合计|总计|我付了|付了|花了|消费|买单)/g, "")
.replace(new RegExp("(?:和|跟|与|帮)?\\s*" + CN + "\\s*(?:个|位|名)?\\s*(?:同事|舍友|室友|朋友|同学|伙伴|兄弟|姐妹)?\\s*人?", "g"), "")
.replace(/\d+(?:\.\d+)?/g, "")
.replace(/(AA制|AA|aa|平摊|均摊|分摊|代付|各付|各出|一起付|，|,|、|。)/g, "")
.replace(/(块钱|元钱|元|块|钱)/g, "")
.trim();
if (!body) body = "聚餐";
var sub = detectMealSub(t);
return {
type: "expense",
text: body + "AA",
amount: round2(total / people),
/* 主体词优先走分类词表（洗衣液→其他；拼外卖→餐饮），无命中回落「餐饮」（版本 D，修 P2-2） */
category: guessCatV2(body) || "餐饮",
tags: ["支出", "AA代付"].concat(sub ? ["餐次:" + sub] : []),
aaTotal: total,
aaPeople: people
};
}
function detectMealSub(t) {
if (/(早餐|早饭|早点|早上|早晨)/.test(t)) return "早餐";
if (/(午餐|午饭|中午|午间)/.test(t)) return "午餐";
if (/(晚餐|晚饭|宵夜|夜宵|晚上|晚间)/.test(t)) return "晚餐";
return "";
}
/* ==========================================================================
*L1-b 课表文本 → 循环任务（本地，节次表映射）
*========================================================================*/
/* 版本K 同步 w44：数字也是周几（0/7=周日，「每周一35」=一三五），汉字版只认到
「周一」、「35」残留课名（真机证实） */
var DAY_MAP = { "日": 0, "天": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6,
"0": 0, "7": 0, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6 };
/* 1.1.1-N2：「星期一 / 礼拜一」同样算周几——教务系统复制出来的课表几乎都是「星期一」，
*原实现只认「周一」，导致粘贴导入整体失效（用户真机反馈「粘贴录入不行」）。 */
var DAYW = "(?:周|星期|礼拜)";
/* 版本L：把「周X+数字」展开逻辑从 detectCourse 抽出为独立函数——
首页待办通道（aiparse 增强层）也要复用同一份展开（周一35=一三五），
两处各写一套迟早再次分叉（版本K真机教训）。 */
function weekDaysOf(text) {
var t = String(text || "");
var days = null, hit = null;
var rng = t.match(new RegExp(DAYW + "([一二三四五六日天])\\s*(?:到|至|-|~|～|—)\\s*" + DAYW + "?([一二三四五六日天])"));
if (rng) {
var a = DAY_MAP[rng[1]], b = DAY_MAP[rng[2]];
days = [];
for (var k = 0; k < 8; k++) {
var d = (a + k) % 7; days.push(d);
if (d === b) break;
}
if (days.indexOf(b) < 0) days = null;
if (days) hit = rng;
}
if (!days) {
var m1 = t.match(new RegExp(DAYW + "([一二三四五六日天0-9]{1,7})"));
if (m1) {
var runD = m1[1];
/* w44 同款钟点尾部回切：run 尾数字紧跟「点/：」是时刻不是周几 */
var ckD = runD.match(/([0-9]{1,2})$/);
if (ckD && /^\s*[点:：]/.test(t.slice(m1.index + m1[0].length))) {
runD = runD.slice(0, runD.length - ckD[1].length);
}
days = [];
for (var i = 0; i < runD.length; i++) {
var dd = DAY_MAP[runD.charAt(i)];
if (dd !== undefined && days.indexOf(dd) < 0) days.push(dd);
}
if (days.length) hit = m1;
}
}
if (!days || !days.length) return null;
return { days: days, hit: hit[0], index: hit.index };
}
function detectCourse(text, opts) {
var t = String(text || "");
var wd = weekDaysOf(t);
var days = wd ? wd.days : null;
if (!days || !days.length) return null;
var tr = parseTimeRangeV2(t);
/* 有周几 + 有节次/时刻 → 课表意图；只有周几没时间交给周期分支 */
if (!tr) return null;
/* 版本 D（修 P1-1 复合证据「周五下午2点到4点开组会」被误建循环）：
课表通道须有课表语境——节次/课名/「每」标记，或周几区间/多日（days≥2）；
单日且无语境（「周五下午2点到4点开组会」）放行为单次安排。
W8：粘贴课表通道（courseLineToItem）传 opts.force 跳过该门槛——弹窗内每行都
是课表意图，「就业指导二」这类无「课/节/每」字样的课名不该被拒 */
if (!(opts && opts.force) && days.length < 2 && !/节|课|每/.test(t)) return null;
/* 名称清洗用归一后文本：tr.raw 是 24 小时制片段（下午2点→14点），须同源才能剔除干净 */
var tNorm = normPeriod(t);
var name = tNorm
.replace(new RegExp(DAYW + "[一二三四五六日天0-9]{1,7}", "g"), "")
.replace(/每|每逢|上午|下午|晚上/g, "")
.replace(tr.raw, "")
.replace(/[，,、:：\s]+/g, " ")
.trim();
if (!name) name = "课程";
var rep = { type: "weekly", days: days.slice().sort(function (x, y) { return x - y; }) };
var sub = detectMealSub(name);
return {
type: "todo", text: name, repeat: rep, start: tr.start, end: tr.end,
tags: ["课表", "循环"].concat(sub ? ["餐次:" + sub] : [])
};
}
/* 1.1.1-N2：粘贴课表预处理——教务网页 / Excel 里选课表复制出来，常常是「一格一行」：
*星期一 / 1-2节 / 高等数学 / 实教-302 / 1-16周
*原实现按行解析，每行都缺周几或时间，全被跳过（用户真机反馈「粘贴录入不行」）。
*这里按「周几」独占行切块，块内其余行用空格并起来，还原成「星期一 1-2节 高等数学 实教-302 1-16周」。
*不含独占周几行时（常见的一行一课格式）原样返回，行为不变。 */
var DAY_HEAD = /^(?:周|星期|礼拜)[一二三四五六日天]{1,7}$/;
function splitCourseBlocks(text) {
var lines = String(text || "").split(/\r?\n/).map(function (s) {
return s.replace(/\t+/g, " ").replace(/\s+/g, " ").trim();
}).filter(Boolean);
var out = [], cur = null;
for (var i = 0; i < lines.length; i++) {
var l = lines[i];
if (DAY_HEAD.test(l)) {
if (cur) out.push(cur);
cur = l;
} else if (cur) {
cur += " " + l;
} else {
out.push(l);
}
}
if (cur) out.push(cur);
return out;
}
/* ==========================================================================
*L1-c 周期任务（每天 / 每周X / 每隔N小时）+ 时间段 + 长期范围
*========================================================================*/
function parseRangeV2(text, now) {
var t = String(text || ""), from = "", to = "", consumed = [];
function drop(m) { if (m) consumed.push(m); }
/* 版本 F（F-3，修 E-3）：字符串拼接的日期统一过 realize——滚到真实存在的日历日
（2027-02-29 不存在 → new Date 自动进位为 2027-03-01），杜绝非法日期串落库。
版本 G（G-2）：分量校验——月 ∉ [1,12] 判非法返回空串（13月45号不得滚出无意义日期）；
月合法时保留日溢出滚动（4月31号→5-1、闰年 2月29号→3-1） */
function realize(ds) {
var p = String(ds).split("-").map(Number);
if (p[1] < 1 || p[1] > 12) return "";
return dkey(new Date(p[0], p[1] - 1, p[2]));
}
/* 版本 E（F3，修 D3）：算出的日期已过 → +1 年，与 parser.extractTime 口径一致
（「9月30号前交房租」在 10 月说 → to=2027-09-30，提醒不再排到过去） */
function flipIfPast(ds) {
var p = ds.split("-").map(Number);
if (new Date(p[0], p[1] - 1, p[2]).getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) {
return (p[0] + 1) + "-" + pad2(p[1]) + "-" + pad2(p[2]);
}
return ds;
}
/* 「坚持/连续 N 天」= 起今往后 N 天（from + to 一对） */
var m = t.match(/(?:往后|之后|接下来|连续|持续|坚持)\s*(\d{1,3})\s*天/);
if (m) {
var n = parseInt(m[1], 10);
from = dkey(today0(now));
var d = today0(now); d.setDate(d.getDate() + n - 1);
to = dkey(d); drop(m[0]);
}
if (!to) {
/* 「X月X号 到/至 Y月Y号」= 完整区间（from + to）。
版本 E（F3）：跨年区间终点进一年；整段已过（to < 今天）→ 双双翻年；
进行中区间（from 已过、to 未过）保持今年。版本 F（F-3）：统一 realize 滚到合法日 */
m = t.match(/(\d{1,2})月(\d{1,2})(?:[号日])?\s*(?:到|至)\s*(\d{1,2})月(\d{1,2})(?:[号日])?/);
if (m) {
var y0 = now.getFullYear();
from = realize(y0 + "-" + pad2(parseInt(m[1], 10)) + "-" + pad2(parseInt(m[2], 10)));
to = realize(y0 + "-" + pad2(parseInt(m[3], 10)) + "-" + pad2(parseInt(m[4], 10)));
if (to < from) to = realize((parseInt(from.split("-")[0], 10) + 1) + "-" + pad2(parseInt(m[3], 10)) + "-" + pad2(parseInt(m[4], 10)));
else if (new Date(parseInt(to.split("-")[0], 10), parseInt(to.split("-")[1], 10) - 1, parseInt(to.split("-")[2], 10)).getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) {
from = flipIfPast(from); to = flipIfPast(to);
}
drop(m[0]);
}
}
if (!from) {
/* 「从X月X号开始 / 从这周开始」= 起始日（版本 F：realize 合法化） */
m = t.match(/从\s*(\d{1,2})月(\d{1,2})(?:[号日])?\s*开始/);
if (m) { from = flipIfPast(realize(now.getFullYear() + "-" + pad2(parseInt(m[1], 10)) + "-" + pad2(parseInt(m[2], 10)))); drop(m[0]); }
else if (/从\s*(?:这|本)(?:周|星期)\s*开始/.test(t)) { from = dkey(today0(now)); drop(t.match(/从\s*(?:这|本)(?:周|星期)\s*开始/)[0]); }
}
if (!to) {
/* 「X月X号 到/为止/截止/之前/以前/前」= 截止日（版本 D，修 P2-3）；已过 → 翻年（版本 E，F3）；realize 合法化（版本 F） */
m = t.match(/(\d{1,2})月(\d{1,2})(?:[号日])?\s*(?:到|至|为止|截止|之前|以前|前)(?![一天内])/);
if (m) { to = flipIfPast(realize(now.getFullYear() + "-" + pad2(parseInt(m[1], 10)) + "-" + pad2(parseInt(m[2], 10)))); drop(m[0]); }
}
if (!to) {
/* 「(月底|年末|周末)前」= 无「到/至」前缀的截止表达（版本 F，F-2，修 E-2）。
版本 J（J-1，I-5 同源收尾）：补任务动词起始门槛（与裸边界分支同源）——
「月底前考核要交」类复合事件名不再产 to；「月底前交房租」「月底前还清借款」锚保持 */
m = t.match(/(?:今年)?(月底|月末|年底|年末|周末)\s*(?:之前|以前|前)(?![一天内])(?=[，,、。！？\s]*(?:$|[交还付结缴退补续报税]))/);
if (m) {
if (m[1] === "年底" || m[1] === "年末") to = now.getFullYear() + "-12-31";
else if (m[1] === "月底" || m[1] === "月末") { var e2d = new Date(now.getFullYear(), now.getMonth() + 1, 0); to = dkey(today0(e2d)); }
else { var w2 = today0(now), gap2 = (6 - w2.getDay() + 7) % 7 || 7; w2.setDate(w2.getDate() + gap2); to = dkey(w2); }
drop(m[0]);
}
}
if (!to) {
/* 「到年底/到月底/到周末」= 边界日（版本 D）。
版本 J（J-2，I-5 同源收尾）：补任务动词起始门槛——「到月底考核要交」「直到月底考核要交」
不再产 to；「到月底交房租」「到月底还清借款」锚保持。
门槛兼容句尾形态（R2 锚「从这周开始到年底」后无内容 → 仍产 to） */
m = t.match(/(?:到|至|直到|直至)\s*(?:今年)?(年底|年末|月底|月末|周末)(?![\d点])(?=[，,、。！？\s]*(?:$|[交还付结缴退补续报税]))/);
if (m) {
if (m[1] === "年底" || m[1] === "年末") to = now.getFullYear() + "-12-31";
else if (m[1] === "月底" || m[1] === "月末") { var e = new Date(now.getFullYear(), now.getMonth() + 1, 0); to = dkey(today0(e)); }
else { var w = today0(now), gap = (6 - w.getDay() + 7) % 7 || 7; w.setDate(w.getDate() + gap); to = dkey(w); }
drop(m[0]);
}
}
if (!from && !to) {
/* 裸「(今年)?月底/月末/年底/年末」（版本 G）：无「到/至/前」前缀也产边界日。 */
m = t.match(/(?:今年)?(月底|月末|年底|年末)(?![\d点号日])(?![薪水电燃物话房费])(?=[，,、。！？\s]*[交还付结缴退补续报税])/);
if (m) {
if (m[1] === "年底" || m[1] === "年末") to = now.getFullYear() + "-12-31";
else { var e3d = new Date(now.getFullYear(), now.getMonth() + 1, 0); to = dkey(today0(e3d)); }
drop(m[0]);
}
}
if (!from && !to) return null;
var rest = t;
consumed.forEach(function (c) { rest = rest.replace(c, ""); });
return { from: from, to: to, text: rest.trim() };
}
/* detectCycle 需要 now：模块级 holder 传递，避免污染签名 */
var NOW_HOLDER = { now: new Date() };
function detectCycle(text) {
/* 版本 F（F-4，修 E-4）：「每晚/每夜/每早/每晨」等价改写为「每天+时段」——
须保留时段词（每晚8点 → 每天晚上8点），否则时段归一后 20:00 会错成 08:00 */
var t = String(text || "").replace(/每隔/g, "每").replace(/每个小时/g, "每1小时")
.replace(/每(晚|夜)/g, "每天晚上").replace(/每(早|晨)/g, "每天早上");
/* 2026-10-31 真机反馈二：「每周三下午两点例会」——时间段与 F5 单点正则都只认
数字，中文数字「两点」整个丢时刻。入口先归一（normPeriod 只覆盖 parseTimeRangeV2
内部，body 原文仍是汉字）。 */
t = cnClockToDigit(t);
var rep = Repeat.parseSentence(t);
if (!rep) return null;
var rest = rep.text || "";
var body = rest;
/* 长期范围 */
var range = parseRangeV2(body, NOW_HOLDER.now);
if (range) body = range.text;
/* 时间段 / 节次 */
var tr = parseTimeRangeV2(body);
if (tr) body = tr.text;
body = body.replace(/[，,、:：\s]+/g, " ").trim();
/* W19-R2 修正 R7：纯周期句（「每个月的10号」）任务名为空 → 给默认名，不再 return null 落 note */
if (!body) body = "循环任务";
/* 纯习惯语不进循环分支：交给 parser → 习惯打卡（+5 经验，习惯页可打卡）。
版本 E（F1+F5 规则 R，用户已批）：只有「纯泛循环」才退回习惯——
① 必须是 daily（weekly[含 days]/interval 是明确周期意图，不得短路，修 D1「每周一三五背单词」被降级单次）；
② 必须无长期范围（坚持N天/到年底等范围本身即任务意图，修「每天跑步，从这周开始到年底」被切碎）；
③ 句中有「提醒/记得」等任务动词仍建循环任务（「每天提醒我吃药」保持周期任务） */
var isHabitBody = false;
/* W19-R2 修正 R10：先剥「数词+量词」再查习惯词（每天喝8杯水 → 喝水）——数字夹心导致 habit 丢失 */
var bodyForHabit = body.replace(/[0-9零一二两三四五六七八九十]+\s*(?:杯|个|只|条|遍|次|斤|克|公里|里|页|盒|瓶|包|颗|片|滴|桶|罐|枚|听|提|沓|双|副|部|台|份|套|位|名|章|期|集|轮|局|场|波)/g, "");
for (var h = 0; h < HABIT_WORDS.length; h++) { if (bodyForHabit.indexOf(HABIT_WORDS[h]) >= 0) { isHabitBody = true; break; } }
/* W19-R2 修正：主语前缀 + 数量词（我每天背10个单词 → batchG 期望 daily 循环）不退习惯；
*无主语纯动作（每天喝8杯水 → R10 期望 habit）与主语无数词（我天天跑步 → batchH 期望 habit）退习惯 */
var hasSubjectPrefix = /^(?:我|你|他|她|它|咱|我们|你们|他们)/.test(body) && /[0-9零一二两三四五六七八九十]+\s*(?:杯|个|只|条|遍|次|斤|克|公里|里|页|盒|瓶|包|颗|片|滴|桶|罐|枚|听|提|沓|双|副|部|台|份|套|位|名|章|期|集|轮|局|场|波)/.test(body);
if (isHabitBody && rep.repeat.type === "daily" && !range && !/(提醒|记得|别忘|要去|要交|截止)/.test(body) && !hasSubjectPrefix) return null;
var ev = { type: "todo", text: body, repeat: rep.repeat, tags: ["循环"] };
if (tr) { ev.start = tr.start; ev.end = tr.end; }
else {
/* 版本 E（F5）：区间没有就取单点时刻（「每天早上7点跑步」→ start 07:00），
时段词归一 24 小时制，并把该时刻短语从任务名中剥离 */
var pm = body.match(/(早上|上午|中午|下午|晚上|夜里|半夜)?\s*(\d{1,2})\s*[点:：]\s*(半|(\d{1,2})\s*分?)?/);
if (pm) {
var hh = parseInt(pm[2], 10);
if ((pm[1] === "下午" || pm[1] === "晚上") && hh < 12) hh += 12;
/* 盲区①：单点时刻同口径——「晚上12点」= 午夜 00:00（parser.js P1-2 同口径）。
折 0 后落在今天已过去时刻，由下方「已过顺延」逻辑自然推到明天，无需显式回卷 */
if ((pm[1] === "晚上" || pm[1] === "夜里" || pm[1] === "半夜") && hh === 12) hh = 0;
var mm = pm[3] === "半" ? 30 : (pm[4] ? parseInt(pm[4], 10) : 0);
if (hh < 24 && mm < 60) {
ev.start = pad2(hh) + ":" + pad2(mm);
ev.text = body.replace(pm[0], "").replace(/[，,、:：\s]+/g, " ").trim() || body;
}
}
}
/* 2026-10-31 语料缺口（静默错）：「每周三下午2点例会」原来只写 start 不写 dueTs，
提醒排期、列表时刻判定（bjHM 读 dueTs）全部落空。补「下一次激活日 + start」：
daily = 今天；weekly 取本周内最近的激活日（含今天）。 */
if (ev.start && !ev.dueTs) {
var shC = ev.start.split(":");
var baseC = new Date(NOW_HOLDER.now.getFullYear(), NOW_HOLDER.now.getMonth(), NOW_HOLDER.now.getDate());
var addD = 0;
if (rep.repeat.type === "weekly" && Array.isArray(rep.repeat.days) && rep.repeat.days.length) {
addD = rep.repeat.days.map(function (dy) { return (dy - baseC.getDay() + 7) % 7; })
.sort(function (a, b) { return a - b; })[0];
}
var dC = new Date(baseC.getFullYear(), baseC.getMonth(), baseC.getDate() + addD,
parseInt(shC[0], 10), parseInt(shC[1], 10) || 0, 0, 0);
/* 2026-10-31 深度用例：今天就是激活日但时刻已过（周三16:00说「每周三下午2点例会」、
早上10点说「每天早上7点跑步」）→ 原来排到今天已过去的时刻，提醒永远不响。
顺延到下一次激活：weekly 取未来最近的激活日（只剩今天则 +7），daily +1 天。 */
if (!isNaN(dC.getTime()) && dC.getTime() <= NOW_HOLDER.now.getTime()) {
if (rep.repeat.type === "weekly" && Array.isArray(rep.repeat.days) && rep.repeat.days.length) {
var futD = rep.repeat.days.map(function (dy) { return (dy - baseC.getDay() + 7) % 7; })
.filter(function (x) { return x > 0; })
.sort(function (a, b) { return a - b; });
addD = futD.length ? futD[0] : 7;
} else {
addD = 1;
}
dC = new Date(baseC.getFullYear(), baseC.getMonth(), baseC.getDate() + addD,
parseInt(shC[0], 10), parseInt(shC[1], 10) || 0, 0, 0);
}
if (!isNaN(dC.getTime())) {
ev.dueTs = dC.getTime();
ev.due = addD === 0 ? "今天 " + ev.start : "周" + "日一二三四五六".charAt(dC.getDay()) + " " + ev.start;
}
}
if (range) { if (range.from) ev.from = range.from; if (range.to) ev.to = range.to; }
return ev;
}
/* ==========================================================================
*L3 智能切分：无标点/空格分隔的多事件（金额锚点 + 段首词，保守）
*W2 复审 P2-1：splitAtMoney 实现收敛至 parser.js（单一实现源），本文件委托调用；
*原本地 SEG_HEAD/CONNECTOR/splitAtMoney 已删除，防双实现漂移（v1 曾因
*「守卫注释引用不存在实现」吞金额，根因即两份实现不同步）
*========================================================================*/
function splitAtMoney(text) { return Parser.splitAtMoney(text); }
/* W-4（真机反馈）：无标点多餐句专用切分——「早餐15午餐35晚餐100」「早上15中午35晚上100」。
*金额锚点切分要求金额后的段首命中 SEG_HEAD，时段词此前缺失导致后半句粘成一坨丢金额；
*本通道直接按餐次/时段词边界切，每段各自带金额才拆（保守不误切），头部前缀并入首段。
*与 parser.js splitMealSegs 同源口径（v1 引擎兜底路径用） */
var MEAL_ANCHOR = /(早餐|早饭|早点|午餐|午饭|晚餐|晚饭|宵夜|夜宵|下午茶|早上|早晨|中午|晚上|晚间|(?:早|午|晚)(?=\d))/g;
function splitMealSegs(seg) {
var s = String(seg);
var hits = [], m;
var re = new RegExp(MEAL_ANCHOR.source, "g");
while ((m = re.exec(s))) hits.push(m.index);
if (hits.length < 2) return null;
var slices = [];
for (var k = 0; k < hits.length; k++) {
slices.push(s.slice(hits[k], k + 1 < hits.length ? hits[k + 1] : s.length));
}
/* 2026-10-31 主动巡检 A4：切片边界处的纯连接符号（~～等）剥掉，不进名字（与 parser.js 同源） */
slices = slices.map(function (sc) { return sc.replace(/[～~，,、]+$/, "").replace(/^[～~]+/, ""); });
/* 2026-10-31 主动巡检 A1（根因二，与 parser.js 同源）：段尾日期词归属下一笔
（只移过去/今天系，未来词保持原行为防「明天午餐35」掉进待办通道） */
for (var t = 0; t < slices.length - 1; t++) {
var dw = slices[t].match(/(大前天|前天|前晚|昨天|昨日|今天|今日|昨晚|昨早)$/);
if (dw && slices[t].length > dw[1].length) {
slices[t] = slices[t].slice(0, slices[t].length - dw[1].length);
slices[t + 1] = dw[1] + slices[t + 1];
}
}
var allMoney = slices.every(function (sc) { return !!Parser.moneyMatch(sc); });
if (!allMoney) return null;
/* W批复审 R-1（与 parser.js 同源）：某段含 ≥2 个金额（「晚饭30 咖啡15」）= 尾段混入
非餐次事件 ⇒ 整段退回金额锚点切分，防金额被静默吞掉（pp6 回归修） */
var multiMoney = slices.some(function (sc) { return (String(sc).match(/\d+(?:\.\d+)?/g) || []).length > 1; });
if (multiMoney) return null;
var head = s.slice(0, hits[0]);
/* 头部自带金额 = 它本身是独立事件，交给金额锚点切分，不在餐次通道里并段 */
if (head && Parser.moneyMatch(head)) return null;
if (head) slices[0] = head + slices[0];
return slices;
}
/* splitAtMoney 实现已收敛至 parser.js（见文件头注释），此处仅委托 */
/* ==========================================================================
*L4 后处理：分类归一（合法分类守卫）+ 餐次降级为标签 + 过去时间词扩充
*========================================================================*/
/* 餐饮单字歧义掩码（版本 D，修「粉底液/面膜/洗面奶/粉笔/小米手机→餐饮」）：
单字「面/粉/米」扫描前先掩掉组合词；其余分类仍扫原文 */
var CAT_SINGLE_MASK = /粉底|面膜|洗面奶|粉笔|面霜|面乳|小米/g;
function guessCatV2(text) {
var t = String(text || "").toLowerCase();
var tFood = t.replace(CAT_SINGLE_MASK, "@@");
/* 2026-10-31 语料缺口：「京东买了个充电宝79」被交通的「充电」抢走（充电宝是商品）。
交通分类扫描时掩掉「充电宝/充电器」，其余分类照常扫原文。 */
var tTrans = t.replace(/充电宝|充电器/g, "@@");
for (var i = 0; i < CAT_KW.length; i++) {
var kws = CAT_KW[i][1];
var scan = CAT_KW[i][0] === "餐饮" ? tFood : (CAT_KW[i][0] === "交通" ? tTrans : t);
for (var j = 0; j < kws.length; j++) {
if (scan.indexOf(kws[j].toLowerCase()) >= 0) return CAT_KW[i][0];
}
}
return "";
}
function fixIncomeCat(text, cat) {
var t = String(text || "");
if (cat === "工资" || /工资|薪水|薪资|发薪/.test(t)) return "工资";
if (/兼职|家教|稿费|提成|外快|接单|跑腿|奖学金|分红/.test(t)) return "兼职";
if (/收益|利息|基金|股票/.test(t)) return "理财";
if (/报销/.test(t)) return "报销";
if (/红包|压岁钱/.test(t)) return "红包";
return "其他";
}
function fixExpenseCat(text, cat) {
var t = String(text || "");
if (CAT_FIX[cat]) {
if (cat === "日用") return /水|电|燃气|物业|话费|网费|宽带|暖气/.test(t) ? "居住" : "其他";
return "其他";
}
return cat;
}
function postFix(ev, now, wholePast, segText) {
if (!ev || typeof ev !== "object") return ev;
var origCat = ev.category;
/* v1 幽灵餐次分类（早餐/午餐/晚餐）先转正为「餐饮」（用户确认方案 A）——
保住 UI 分类体系，否则点开再保存会被 ledger 静默改写为「其他」 */
if (MEAL_SUB[ev.category]) ev.category = "餐饮";
if (ev.type === "expense") {
/* ⚠ 只用本条事件的 text 判分类：用整句 raw 会把「咖啡15 地铁3 打印8」三段全判成学习 */
var g = guessCatV2(ev.text || "");
if (g) ev.category = g;
else ev.category = fixExpenseCat(ev.text || "", ev.category);
if (!ev.category) ev.category = "其他";
} else if (ev.type === "income") {
ev.category = fixIncomeCat(ev.text || "", ev.category);
}
/* 合法分类最终守卫：不允许产出 config.categories 之外的分类名（幽灵分类根源封死）。
*⚠ habit 例外（2026-10-25）：habit 的 category 是**习惯名**（跑步/喝水），不是消费分类；
*套白名单会被改写成「其他」，打字录入建的习惯全并进一个桶、连击与统计串味
*（芯片那条走 Habits.checkin，所以这个 bug 第一眼看不出来）。 */
if (ev.type !== "habit") {
var legal = legalCats();
if (ev.category && !legal[ev.category]) {
ev.category = fixExpenseCat(ev.text || "", ev.category) || "其他";
if (!legal[ev.category]) ev.category = "其他";
}
}
/* 餐次标签：只有定稿分类是「餐饮」时才追加（版本 D，修 P2-1 脱钩——
「早上打车」分类是交通，不再挂「餐次:早餐」脏标签污染筛选列表）。
text 里找不到餐次词时回看 v1 原判（如「中午吃面」text 被清洗成「面」） */
if (ev.category === "餐饮") {
/* 1.2.0 多角度回归：餐次词也要从**原句**里找。名称被清洗后「中午吃面」只剩「吃面」，
*单看名字已经没有「中午」了，餐次标签就丢了。原文优先补一把。 */
var sub = detectMealSub(ev.text || "") || detectMealSub(ev.raw || "") || (MEAL_SUB[origCat] ? MEAL_SUB[origCat] : "");
if (sub) {
ev.tags = ev.tags || [];
if (ev.tags.indexOf("餐次:" + sub) < 0) ev.tags.push("餐次:" + sub);
}
}
/* 过去时间词扩充（上周 / 上周末 / 上个月）。
*2026-10-31 主动巡检 A1：段里自带「今天/今日」的豁免（与 parser.js localParseMulti 同口径）——
*「昨天早餐15今天午餐35」第二段原来被整句「昨天」覆盖成昨天。 */
if (wholePast && (ev.type === "expense" || ev.type === "income") &&
!(segText && /(今天|今日)/.test(segText))) {
ev.tags = ev.tags || [];
if (ev.tags.indexOf("补记") < 0) {
ev.date = wholePast.date; ev.ts = wholePast.ts; ev.tags.push("补记");
}
}
return ev;
}
/* 过去时间（v1 + 扩充） */
function pastDateV2(text, now) {
var t = String(text);
/* W19-R3 修正 P0-3：上周X 精确定位（「上周五聚餐」→ 上周五，而非「上周」泛 +7 落到下周五） */
var pw = t.match(/上周([一二三四五六日天])/);
if (pw) {
var dch = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 0, "天": 0 };
var back = (now.getDay() - dch[pw[1]] + 7) % 7;
if (back === 0) back = 7;
/* 1.2.0 多角度回归（真机测试发现）：上面算的是「离今天最近的那个目标星期」，
*当它落在**本周**范围内时，其实是本周的那天，不是上周。
*今天周四说「上周三」→ back=1 得到昨天（本周三），但上周三应是 8 天前。
*判据：本周一距今 mondayBack 天；back ≤ mondayBack 说明落进本周 → 再往前 7 天。
*「上周五」不受影响（本周五还没到，最近的上周五本来就是 6 天前）。 */
var mondayBack = (now.getDay() + 6) % 7;
if (back <= mondayBack) back += 7;
return dayOffset(now, back);
}
/* 裸「N号 / N日」（不带月份）——补记最常用的说法。原来只有「9月28号」才认，裸号一律落
*今天：29 号说「3号买菜40」，钱记到 29 号，热力图与月度统计同时错。只认**已过去或就是
*今天**的号（N ≤ 今天）；未来的「30号交房租」是待办，走另一条路。负向断言挡住
*「3号楼/5号门/8号线」这类编号（normalizeMoney 已掩码的也进不来）。 */
var dno = t.match(/(?:^|[^0-9月])(\d{1,2}|[一二三四五六七八九十]{1,3})\s*[号日](?!楼|门|线|院|房|机|球|口|桌|床|柜)/);
if (dno) {
var dayN = /^[0-9]+$/.test(dno[1]) ? parseInt(dno[1], 10) : cn2num(dno[1]);
if (isFinite(dayN) && dayN >= 1 && dayN <= 31 && dayN <= now.getDate()) {
var lastD0 = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
var dCur = new Date(now.getFullYear(), now.getMonth(), Math.min(dayN, lastD0), 12, 0, 0);
return { date: dkey(dCur), ts: dCur.getTime() };
}
}
for (var i = 0; i < PAST_REL_V2.length; i++) {
if (t.indexOf("上月") >= 0) {
/* 上线检查 P2-1：上月=上个月同日（表项 -30 会走 dayOffset 变 +30 未来） */
var dmL = new Date(now.getFullYear(), now.getMonth() - 1, Math.min(now.getDate(), 28), 12, 0, 0);
return { date: dkey(dmL), ts: dmL.getTime() };
}
var w = PAST_REL_V2[i][0];
if (t.indexOf(w) >= 0) {
if (w === "上周末") {
/* 最近一个周六（不含今天） */
var d0 = today0(now), back = (d0.getDay() + 1) % 7; if (back === 0) back = 7;
return dayOffset(now, back);
}
if (w === "上周") return dayOffset(now, 7);
if (w === "上个月" || w === "上月") {
/* 1.1.2 体检第四轮：「上个月28号剪头发30」原来只按「上月同日」算（表项里 28 号被忽略），
落到 9-27 而不是 9-28。带日号时以日号为准，并按当月天数收敛（上个月31号 → 当月末日）。 */
var baseM = new Date(now.getFullYear(), now.getMonth() - 1, 1, 12, 0, 0);
var lastD = new Date(baseM.getFullYear(), baseM.getMonth() + 1, 0).getDate();
var dayM = now.getDate();
var dmM = t.match(/(?:上个月|上月)\s*(\d{1,2})\s*[号日]/);
if (dmM) dayM = parseInt(dmM[1], 10);
if (dayM > lastD) dayM = lastD;
if (dayM < 1) dayM = 1;
var d = new Date(baseM.getFullYear(), baseM.getMonth(), dayM, 12, 0, 0);
return { date: dkey(d), ts: d.getTime() };
}
return dayOffset(now, PAST_REL_V2[i][1]);
}
}
return Parser.pastDateOf(t, now);
}
/* ==========================================================================
*主入口
*========================================================================*/
/* 「这句不该产出任何记录」的统一判定（没买/别记了/算了）。原来写在 parseMulti 里，
*现在收成一处，本地与兜底两条路同口径。 */
function silentVerdict(raw) {
var s = String(raw || "").trim();
if (!s) return true;
if (Parser.SAVING_RE.test(s) && !/(付了|花了|实付|最后付)/.test(s)) return true;
if (Parser.CORRECT_RE.test(s)) return true;
/* R9 + P1-3：否定句开头（补裸「不」，排除 不用/不错/不是）；「别忘了/别忘记」是任务引导词（R6） */
if (/^(?:没|别|不(?!用|错|是)|不用|不要|算了|取消)/.test(s)
&& !/^(?:别|不要)?(?:忘了|忘记)/.test(s) && !/退款|退货|返现/.test(s)) return true;
/* 句尾撤销短语，避免误伤陈述（「记不住」「不记事」不是撤销指令） */
if (/(?:不|别|不用|不要|甭)\s*记(?:了|这个|这笔|这一笔|下|录)?\s*[。.!！]?$/.test(s)
&& !/记不住|不记事/.test(s)) return true;
/* 2026-11-02 第七轮：「这个不记 22」「这顿不用记 30」——否定词在**句中**、后面还跟着
*金额时，上面那条「必须在句尾」的判据漏了，账本多一条名叫「这个不记」的支出。
*放宽到任意位置，但排除陈述性用法（记不住/不记事/不记得/别记错/记事本，w81 反向用例）。 */
if (/(?:不|别|不用|不要|甭)\s*记(?!住|者|事|忆|得|错|本)/.test(s)
&& !/记不住|不记事|记事本|笔记本/.test(s)) return true;
/* 上线检查 P0-2/R2：纯征询句不产任何事件（离线降级时也不再凭空变待办） */
if (!/\d|块|元/.test(s) && ASK_HINT.test(s)) return true;
/* 纯符号 / 纯 emoji 不产笔记（想记就去写「笔记：😀」走前缀通道） */
if (!/[\u4e00-\u9fa5a-zA-Z0-9]/.test(s)) return true;
return false;
}
function parseMulti(text, now) {
var raw = String(text || "").trim();
if (!raw) return [];
var n = now || new Date();
NOW_HOLDER.now = n;
/* W19-R 修正 H2/N2 + W19-R2 修正 R12/R9：
*- 省钱语义（省下/优惠/满减…）本地拒绝转 AI，但句中真付了钱（付了/花了/实付/最后付）放行；
*- 改口纠正句（不是X是Y/不对/记错）转 AI；
*- 否定句开头（没买/没花/别/算了）不产事件（R9：没买只是看看 不再生成待办）；
*口径与 parser.js SAVING_RE/CORRECT_RE 一致；显式「支出：」前缀不受限 */
var forced = Parser.detectPrefix(raw);
if (!forced && silentVerdict(raw)) return [];
var norm = DUE.normalizeDateSpace(normalizeMoney(raw));
/* ① AA 代付拆账 */
var aa = detectAA(norm);
if (aa) return [finish(aa, raw, n)];
/* ② 课表文本 → 循环任务 */
var course = detectCourse(norm);
if (course) return [finish(course, raw, n)];
/* ③ 周期任务（每天 / 每周X / 每隔N小时）+ 范围 */
var cyc = detectCycle(norm);
if (cyc) return [finish(cyc, raw, n)];
/* ④ 纯时间段（无周期词、无金额）→ 限时任务；随附单次日期（「周五下午2点到4点开组会」→ 本周五） */
var tr = parseTimeRangeV2(norm);
/* 盲区①（2026-10-31 登记）：「每晚12点睡觉」——detectCycle 判定纯习惯语 return null 后，
*这里用「每天系 + 习惯词 + 无金额」抢先落成无周期的限时待办，与「每天晚上12点睡觉」
*（落 habit）走向分裂。现在与 detectCycle 的纯泛循环口径一致：跳过④，落到分段循环
*的习惯检测，建出带 repeat 的习惯；执行时刻由 habitslib 投影时从原文提取。 */
var habitDailyHit = tr && /(每天|每日|天天|逢天|每晚|每夜|每早|每晨)/.test(norm)
&& (HABIT_WORDS || []).some(function (w) { return norm.indexOf(w) >= 0; })
&& !Parser.moneyMatch(norm);
if (tr && !habitDailyHit && !/\d+(?:\.\d+)?\s*(?:块钱|块|元钱|元|钱)/.test(tr.text)) {
var bodyT = tr.text.replace(/[，,、:：\s]+/g, " ").trim();
if ((bodyT && Parser.looksLikeTodo(bodyT.slice(0, 4))) || (bodyT && !Parser.moneyMatch(bodyT))) {
var evT = { type: "todo", text: bodyT, start: tr.start, end: tr.end, tags: ["限时"] };
var tiT = Parser.extractTime(bodyT, n);
if (tiT.hit && tiT.ts) { evT.dueTs = tiT.ts; evT.due = tiT.label; if (tiT.text) evT.text = tiT.text; }
/* W19-R2 修正 R5：HH:MM 标准写法（15:30开会 / 8:00到10:00开会）——tr.start 是
「HH:MM」时直接换算当天时刻（extractTime 的钟点正则对裸冒号格式不覆盖） */
if (!evT.dueTs && tr.start && /^\d{1,2}[:：]\d{2}$/.test(tr.start)) {
var sHM = tr.start.split(":");
var d0 = new Date(n.getFullYear(), n.getMonth(), n.getDate(), parseInt(sHM[0], 10), parseInt(sHM[1], 10) || 0, 0, 0);
if (!isNaN(d0.getTime())) { evT.dueTs = d0.getTime(); evT.due = "今天 " + tr.start; }
}
return [finish(evT, raw, n)];
}
}
/* ⑤ 掩码时间表达式 → 分段 → 逐段本地解析 */
var base = Parser.splitSegments(norm);
var merged = [];
for (var k = 0; k < base.length; k++) {
if (Parser.isMetaSeg(base[k]) && merged.length) merged[merged.length - 1] += "，" + base[k];
/* v1.0.1-g（批4b A22）：纯金额碎段并入上一段（与 parser.localParseMulti 同源口径）——
「我买了杯奶茶，13块」是一笔账，不能拆成「待办 + 支出13」两条 */
else if (Parser.isPureMoneySeg(base[k]) && merged.length) merged[merged.length - 1] += "，" + base[k];
else merged.push(base[k]);
}
var segs = [];
merged.forEach(function (s) {
/* W-4：无标点多餐句先走餐次边界切分（更准），兜底再走金额锚点切分；
*W19-R 修正 N1：递归切分（深度≤4）——一刀切不完的长句（每段仍 ≥2 金额）继续切，
*禁止跨事件粘连（「…牛肉面18块然后又打车…23块中午…25块」→ 三段各自归位） */
var parts = (function splitDeep(x, depth) {
var sub = splitMealSegs(x);
if (sub && depth < 4) { var o1 = []; sub.forEach(function (p) { o1 = o1.concat(splitDeep(p, depth + 1)); }); return o1; }
sub = splitAtMoney(x);
if (sub && depth < 4) { var o2 = []; sub.forEach(function (p) { o2 = o2.concat(splitDeep(p, depth + 1)); }); return o2; }
/* 2026-10-31 主动巡检 A2：金额后跟「时段词+任务动词」是第二个意图（与 parser.js 同源） */
sub = Parser.splitTodoTail(x);
if (sub && depth < 4) { var o3 = []; sub.forEach(function (p) { o3 = o3.concat(splitDeep(p, depth + 1)); }); return o3; }
return [x];
})(s, 0);
segs = segs.concat(parts);
});
var wholePast = pastDateV2(norm, n);
var out = [];
segs.forEach(function (seg) {
var segClean = String(seg).trim();
if (!segClean) return;
/* 版本 D（修 P2-3）：无金额段先剥截止/长期范围表达（「10月1号到10月15号备考」），
剩余文本再进解析器；from/to 挂到待办上。
版本 E（F5 规则 R）：剥完范围后文本为空 = 纯范围短语段（「，从这周开始到年底」），
直接丢弃——不产事件、不升格，范围必须并入循环任务（见 detectCycle） */
var rangeInfo = null;
var segOrig = segClean;
if (!Parser.moneyMatch(segClean)) {
rangeInfo = parseRangeV2(segClean, n);
if (rangeInfo && (rangeInfo.from || rangeInfo.to)) {
segClean = (rangeInfo.text || "").trim();
if (!segClean) return;
}
}
var mk = maskTime(segClean);
var ev = Parser.localParse(mk.text, n);
ev.text = unmask(ev.text, mk.map);
/* 1.1.2：钟点是在清洗前被掩码藏起来的，还原之后名字里还留着「12点」——
账单上写着「12点吃饭」很别扭。记账类再过一刀，只剥名字首尾的钟点，不动中间。 */
/* 1.2.0 二次回归 BUG-10（2026-10-29）：待办名里的首尾钟点也剥。
「今天8点开会，10点吃饭」切段后第二段名字是「10点吃饭」——钟点被掩码藏过，
unmask 之后又还原到名字里。记账类早就过这一刀，待办一直没做。 */
if ((ev.type === "expense" || ev.type === "income" || ev.type === "todo") && Parser.stripTimeInName) {
ev.text = Parser.stripTimeInName(ev.text) || ev.text;
}
/* W19-R2 修正 R4/R5：掩码时段（7点20/15:30/8:00）还原后用原始段重算 due——
*原始段信息最全（掩码后「晚上␟A␟打电话」会被时段默认 19:00 兜底、
*「明天␟A␟开会」丢钟点），命中即用原始段结果覆盖 */
if (mk.map.length) {
var tiM = Parser.extractTime(segClean, n);
/* 2026-10-31 深度用例：习惯不参与 dueTs 重算（与 parser 779 行口径一致），
否则「每天早上7点跑步」早上10点说，dueTs 被重算回今天已过的 07:00 */
if (ev.type !== "habit" && tiM.hit && tiM.ts) {
ev.dueTs = tiM.ts;
ev.due = tiM.label;
if (ev.type === "note" && Parser.looksLikeTodo(unmask(ev.text, mk.map) || segClean)) {
ev.type = "todo";
if (Parser.stripMeta(tiM.text)) ev.text = Parser.stripMeta(tiM.text);
}
}
/* 2026-10-26：掩码把钟点藏进占位符，习惯分支那条「有钟点又没写每天 → 判待办」
的守卫就失效了——「晚上8点打球」被当成了习惯。
这里用原始段把守卫补回来：带钟点且没写周期词的，一律按待办。
2026-10-31 修正：守卫必须独立于上面的 dueTs 前置条件——habit 不重算 dueTs
不等于守卫不生效，嵌在里面会让「晚上12点睡觉」掉回习惯（w51/w33 抓到）。 */
/* 盲区①（2026-10-31 登记）：周期词表补「每晚/每夜/每早/每晨/工作日」——
「每晚12点睡觉」原来被判「有钟点无周期」转成待办，而「每天晚上12点睡觉」
落 habit，同一句话两种走向。与 parser.js 1080 行 hasCycle 口径对齐。
「晚上12点睡觉」（真无周期）仍转待办（w51/w33 基线不动）。 */
if (ev.type === "habit" && tiM.hit && tiM.ts && !/每天|每日|天天|每晚|每夜|每早|每晨|每周|每个?星期|每隔|逢|工作日/.test(segClean)) {
ev.type = "todo";
ev.category = "";   /* 习惯名是给打卡用的，转成待办后清掉，避免串味 */
if (Parser.stripMeta(tiM.text)) ev.text = Parser.stripMeta(tiM.text);
/* 转成待办后 due/dueTs 要补上（habit 期间上面那块没赋）——「晚上12点睡觉」明天 00:00 */
ev.dueTs = tiM.ts;
ev.due = tiM.label;
}
}
ev.raw = raw;
/* 双端范围（from+to）本身就是强任务意图：兜底段（note）升格为待办 */
if (ev.type === "note" && rangeInfo && rangeInfo.from && rangeInfo.to) {
ev.type = "todo"; ev.done = false;
}
/* 版本 H（H-3b，口径）：单端边界 + 兜底段（note）→ 范围词不消费、不产日期，
保留原文（「月底总结」是笔记，不该被剥成「总结」还丢日期）；
双端（强任务意图）已在上面的升格分支处理 */
if (ev.type === "note" && rangeInfo && (rangeInfo.from || rangeInfo.to) && !(rangeInfo.from && rangeInfo.to)) {
ev.text = segOrig;
}
if (ev.type === "todo" && rangeInfo && (rangeInfo.from || rangeInfo.to)) {
if (rangeInfo.from) ev.from = rangeInfo.from;
if (rangeInfo.to) ev.to = rangeInfo.to;
/* 截止日兜底 dueTs（无具体钟点取当日 09:00）：A2 提醒排期的依据 */
if (!ev.dueTs && ev.to) {
var dp = ev.to.split("-").map(Number);
ev.dueTs = new Date(dp[0], dp[1] - 1, dp[2], 9, 0, 0).getTime();
if (!ev.due) ev.due = "截止 " + ev.to;
}
}
ev.raw = raw;
/* D-3：多段场景下无金额、无意图动词、无日期的短噪声段（「押一付三」「晚饭自己煮的」）
不入库；单段输入不丢（真笔记走「笔记：」前缀或 AI 对话） */
if (segs.length >= 2 && isNoiseSeg(segClean, ev)) return;
/* W19-R 修正 N3：0 元不入账（多段路径同样过滤零金额脏数据）
1.1.2 体检第四轮：不足一分的也一并挡掉（「午饭0.001」原来会进账本，显示成 0 元） */
if (ev.amount != null) {
var amtR = Math.round(Number(ev.amount) * 100) / 100;
if (!(amtR > 0)) return;
/* 1.2.0 多角度回归：金额上限。用户误粘贴一串长数字（300 个 1）时，
金额会变成 1.1111111111111112e+299——科学计数法进账本，月统计直接变成
"1.11e+299"，整个页面数字全废，而且很难看出是哪条引起的。
10 亿元以上单笔个人记账不存在，按噪声丢弃（宁可少一条，不可毁全表）。 */
if (!(amtR <= 1e9)) return;
ev.amount = amtR;
}
ev = postFix(ev, n, wholePast, segClean);
/* 1.2.0：账单名/待办名最后过一道口语清洗（postFix 之后做，避免它改过的名字再被污染） */
if ((ev.type === "expense" || ev.type === "income" || ev.type === "todo") && ev.text) {
ev.text = washName(ev.text);
}
/* 1.2.0 多角度回归：单字残名兜底。
*「就是说我今天中午吃饭花了三十块钱」被动词剥离 + 时段清理夹击后只剩一个「饭」，
*账单上印着「饭 ¥30」——不像菜名，也搜不到。单字名且能在原句里找到它前一个字
*（通常是动词 吃/喝/买）就补回来；找不到就保持原样，不瞎猜。 */
if ((ev.type === "expense" || ev.type === "income") && ev.text && String(ev.text).length === 1) {
var atName = String(raw).indexOf(ev.text);
if (atName > 0) {
var prevCh = String(raw).charAt(atName - 1);
if (/[\u4e00-\u9fa5]/.test(prevCh) && "的了在去个顿点把给和与".indexOf(prevCh) < 0) {
ev.text = prevCh + ev.text;
}
}
}
out.push(ev);
});
return out;
}
/* 1.2.0 多角度回归：口语引导词/语气词污染账单名。
*用户真实输入「哎 打车花了23」「嗯嗯 今天买菜 56」「对了还有 停车费10块」「记一笔 咖啡 25」
*解析出的名字带着「哎 / 嗯嗯 / 对了还有 / 记一笔」—— 账单上就这么印着，很难看，
*更实际的问题是搜「打车」搜不到（名字成了「哎 打车」）。
*只剥**开头**的语气词/引导词，循环剥到不再变化；剥空了就保留原样（不能把名字清没）。 */
var FILLER_HEAD = /^(?:那个|就是说|就是|对了|还有|另外|然后|其实|所以|反正|话说|麻烦|帮我|帮忙|请|哎+|嗯+|呃|额|喏|哦+|噢+|诶+|唉+|记一笔|记一下|记个|记下|记录一下|记录|加上|再加|补充一下|补充|报一下|新增)[\s，,、。.！!？?~～·]*/;
function washName(s) {
var head = String(s || "").trim();
if (!head) return head;
var out = head, guard = 0;
while (guard++ < 8) {
var next = out.replace(FILLER_HEAD, "").trim();
if (next === out || !next) break;
out = next;
}
return out || head;
}
/* 噪声段判定（只对 note 型兜底段生效）：显式笔记前缀、含金额/意图动词/日期的段一律保留 */
function isNoiseSeg(seg, ev) {
if (!ev || ev.type !== "note") return false;
if (/^(笔记|备忘)/.test(seg)) return false;
if (seg.length > 8) return false;
if (Parser.moneyMatch(seg)) return false;
if (Parser.looksLikeTodo(seg)) return false;
if (Parser.pastDateOf(seg, NOW_HOLDER.now)) return false;
return true;
}
function finish(ev, raw, now) {
ev.raw = String(raw);
/* 1.2.0：同毫秒唯一。原来「时间戳 + 三位随机」在同一毫秒内连解析两次有 1/1000 概率撞号，
两条同 id 进账本后编辑/删除只会命中第一条（见 store.addEvent 的兜底）。
加单调序号，同毫秒内绝不重复。 */
_evSeq = (_evSeq + 1) % 1000000;
ev.id = "ev_" + now.getTime() + "_" + _evSeq;
ev.ts = ev.ts || now.getTime();
ev.date = ev.date || dkey(now);
ev.type = ev.type || "note";
/* 键位补齐（v2 复审 P3）：L1 直达分支（AA/课表/周期/限时）产出的事件统一带
amount/category 键，消费方无需判 undefined（Store 会归一，但结构先对齐） */
if (ev.amount === undefined) ev.amount = null;
if (ev.category === undefined) ev.category = "";
if (ev.type === "todo" && ev.done === undefined) ev.done = false;
ev.tags = ev.tags || [];
return ev;
}
/* 置信度裁决：本地「能不能自己办」，办不了才把话让给 AI（R8：「帮我」须后接
*看看/查/算/分析/推荐/找/说说 才算闲聊；P1-4：todo 含征询词即转 AI——「这个月还剩多少」
*是问余额；1.2.0 补「花在哪/花哪了/用在哪」，那是查账不是记账）。 */
var ASK_HINT = /(要不要|该不该|还剩|多少|够不够|能不能|可不可以|怎么样|几号|几号了|花在|花哪|用在哪|哪儿花|什么花)/;
/* W19-R2 修正 R8：「帮我」收窄为后接 看看/查/算/分析/推荐/找/说说 才算闲聊（裸「帮我」误伤记账） */
var CHAT_HINT = /(帮我(?:看看|查|算|分析|推荐|找|说说)|在吗|你是谁|你叫什么|天气(?:怎么样|如何|预报)?[?？]?怎么|心情不好|开心|难过|好累|无聊|想你|陪聊|讲个笑话|聊天|推荐个|建议)/;
function isLowConfidence(text) {
var t = String(text || "").trim();
if (!t) return { confident: false, reason: "empty" };
var evs;
try { evs = parseMulti(t, new Date()); } catch (e) { return { confident: false, reason: "parse-error" }; }
var hasStructured = (evs || []).some(function (e) { return e.type === "expense" || e.type === "income" || e.type === "todo" || e.type === "habit"; });
/* W19-R2 修正 R8（架构级）：结构化事件在手 + 非强询问 → 本地自信（CHAT_HINT 降为第二判据） */
if (hasStructured && !/[?？]/.test(t)) {
/* 天气/心情问答即使被「明天」造出待办壳也不自信（localnlu Q03：明天天气怎么样 → 转 AI） */
if (/天气|心情/.test(t) && /怎么|如何|吗/.test(t)) return { confident: false, reason: "chat" };
/* W19-R2 修正 §六：三条质量闸门——本地自信但可能做错的兜底（宁转 AI 不静默错） */
for (var gi = 0; gi < evs.length; gi++) {
var ge = evs[gi];
/* W19-R3 修正 P1-4：征询句的 todo 转 AI（只作用 todo，不误伤 expense） */
if (ge.type === "todo" && ASK_HINT.test(t)) return { confident: false, reason: "ask" };
if (ge.type === "todo" && !ge.dueTs && !ge.repeat && /[点号]|周|明天|后天|今晚|明晚|月底|上午|下午|晚上|分钟/.test(t)) {
return { confident: false, reason: "gate-time-lost" };
}
if (ge.type === "expense" || ge.type === "income") {
if (/[\d]|块|元|毛|万|千/.test(t) && ge.amount == null) return { confident: false, reason: "gate-amount-missing" };
if (/[万千]/.test(t) && ge.amount != null && ge.amount < 1000 && !/[点.]/.test(t)) return { confident: false, reason: "gate-amount-scale" };
}
if (/(退|返)/.test(t) && ge.type === "expense" && !/满减|优惠|折扣|花钱买/.test(t)) {
return { confident: false, reason: "gate-refund-conflict" };
}
}
return { confident: true, reason: "structured" };
}
if (/[?？]/.test(t)) return { confident: false, reason: "question" };
if (CHAT_HINT.test(t)) return { confident: false, reason: "chat" };
if (/^(笔记|备忘)[：:]/.test(t)) return { confident: true, reason: "explicit-note" };
if (!evs.length) return { confident: false, reason: "empty-result" };
var allNote = evs.every(function (e) { return e.type === "note"; });
if (allNote) return { confident: false, reason: "note-fallback（无结构化意图，交给 AI 对话更合适）" };
return { confident: true, reason: "structured" };
}
module.exports = {
parseMulti: parseMulti,
localParseMulti: parseMulti,
/* 2026-10-30：aiparse 剥完强制前缀后要再判一次「别记了」这类句子，共用同一份规则 */
silentVerdict: silentVerdict,
isLowConfidence: isLowConfidence,
parsePeriodRange: parseTimeRangeV2,   /* 版本 C：任务页循环分支复用统一时段解析 */
detectCourse: detectCourse,           /* 版本 D：任务页粘贴通道复用；W8 起 opts.force 跳过语境门槛 */
weekDaysOf: weekDaysOf,               /* 版本 L：「周X+数字」展开独立导出——首页待办通道与 detectCourse 共用同一份 */
splitCourseBlocks: splitCourseBlocks, /* 1.1.1-N2：粘贴课表预处理（一格一行 → 一行一课） */
/* 内部件（测试与调试用） */
_internals: { normalizeMoney: normalizeMoney, cn2num: cn2num, detectAA: detectAA, detectCourse: detectCourse, detectCycle: detectCycle, splitAtMoney: splitAtMoney, splitMealSegs: splitMealSegs, guessCatV2: guessCatV2, pastDateV2: pastDateV2, postFix: postFix, CAT_KW: CAT_KW }
};

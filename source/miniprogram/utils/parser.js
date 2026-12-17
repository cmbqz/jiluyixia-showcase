/* ============================================================
*parser.js —— 一句话解析器（统一事件流核心入口），分类优先级 v2.3：
*0 多事件拆分 → 1 过去式消费（吃了/花了/¥）→ 记账（餐饮按时段分早/午/晚餐）
*2 未来规划（明天/周末/打算）→ 待办（即使含金额）  3 无时间无金额但有钱数 → 记账
*4 习惯词（打卡/跑步/健身）→ 打卡   5 规划动词（记得/开会）→ 待办   6 兜底 → 笔记
*用法：parse("午饭 28") → 事件；parseMulti("早饭5块，晚饭30") → 事件数组（推荐入口）
*AI 链路在 utils/aiparse.js（云函数 aiParse 代理，Key 只存云函数环境变量）。
*下列 大模型_* / USE_LOCAL_PARSER 字段【已废弃勿用】：Key 填进前端会被打包进小程序、
*反编译即可提取，属安全事故。本文件永久作为规则引擎（AI 失败时的兜底层）。
*============================================================ */
/* ── 量词剥除词表（v1.0.1-f 结构性修法）──────────────────────────────────
*方向已反转：不枚举「哪些不能剥」，只剥「能确认该剥的」。旧黑名单是开放集合，
*必被表外说法击穿（「盒仔茶」「盘心」）。新法：每个量词配一份「它真会计量的品类
*名词」白名单。漏一个 = 账目名多带量词（观感）；不再啃坏商品名（数据损坏）。
*规则：只往白名单加词，禁止改回黑名单式负向断言。 */
/* 日期归一（用户 10-28）：输入法在数字后补空格写出「11 月 3 号」，而本地日期正则都是
*\d{1,2}月\d{1,2}号，整条失配 → 月份丢掉、算成本月 3 号。归一放在解析最前面，
*下游正则一次性受益，不必逐条改成 \s*（改漏一处就又坏一次）。 */
var DUE = require("./duedate.js");
var QW_NOUN = {
"杯": "咖啡|奶茶|水|豆浆|果汁|可乐|茶|酸奶|冰淇淋|酒|牛奶|珍珠奶茶",
"瓶": "水|饮料|可乐|啤酒|洗发水|沐浴露|牛奶|油|酱油|醋|矿泉水|酒",
"罐": "可乐|啤酒|奶粉|饮料|咖啡|红牛",
"盒": "牛奶|月饼|鸡蛋|饼干|巧克力|药|纸巾|酸奶|蛋糕|冰淇淋|草莓|蓝莓|车厘子|葡萄|寿司|便当|水果",
"碗": "面|牛肉面|拉面|饭|汤|粥|米饭|馄饨|饺子|粉|米线|麻辣烫",
"盘": "炒饭|菜|水果|饺子|虾|烤肉|凉菜|点心|炒面|炒粉",
"碟": "小菜|花生米|花生|咸菜|酱料",
"桶": "油|水|方便面|泡面|洗衣液|矿泉水|涂料",
"台": "电视|电脑|洗衣机|空调|冰箱|手机|笔记本|显示器|风扇|电动车|烤箱|微波炉|热水器",
"双": "鞋|鞋子|袜子|筷子|手套|拖鞋|球鞋|运动鞋|凉鞋|跑鞋|板鞋|帆布鞋|皮鞋|棉鞋|靴子|高跟鞋|雨靴",
"件": "衣服|外套|裤子|衬衫|毛衣|T恤|大衣|裙子|卫衣|羽绒服|短袖|背心",
"份": "饭|炒饭|面|菜|饺子|快餐|工作餐|鸡汤|凉皮|炒粉|外卖|水果|薯条",
"包": "烟|纸巾|米|糖|盐|薯片|饼干|瓜子|坚果|湿巾|方便面|泡面",
"袋": "米|面|面粉|盐|糖|水果|零食|洗衣粉|大米|猫粮|狗粮",
"串": "烧烤|葡萄|羊肉串|肉串|糖葫芦|烤翅|鸡翅",
"根": "冰棍|雪糕|冰激凌|香蕉|火腿肠|葱|黄瓜|玉米|充电线|数据线|跳绳",
"张": "电影票|票|纸|卡|桌子|床|椅子|门票|车票|显卡",
"套": "护肤品|化妆品|书|餐具|衣服|沙发|工具|茶具|玩具|教材",
"斤": "排骨|肉|苹果|香蕉|鸡蛋|菜|鱼|虾|牛肉|猪肉|羊肉|土豆|橘子|葡萄"
};
var QW_RE = {};
var QW_CHARS = "";
for (var _qk in QW_NOUN) {
if (!QW_NOUN.hasOwnProperty(_qk)) continue;
var _qn = QW_NOUN[_qk];          /* 取局部变量再拼：避免 audit-guard G2「下标直接拼接」误报 */
if (!_qn) continue;
QW_RE[_qk] = new RegExp("^(?:" + _qn + ")");
QW_CHARS += _qk;
}
var QW_CLS = "[" + QW_CHARS + "]";
var QW_NUM = "[0-9零一二两三四五六七八九十百千半几]+";
/* 消费动词（剥除后其后的量词槽才做判定——无动词时不碰量词，「台灯89」保持原样） */
var QW_VERB = "(?:吃了?|喝了?|点了?|买了?|花了?|用了?|消费|下单|点的|补餐|补记|补吃|补上|一顿|一碗|一份|一杯|食[咗左])";
/* 规格/度量单位（批5）：阿拉伯数字后面紧跟这些字，说明是规格不是钱，
清洗文本时数字要留着（42码的鞋 / 1.5匹 / 65英寸 / 32欧姆 / 1万毫安）。
长单位排在短单位前面，避免「英寸」被「寸」抢先匹配掉半个词。 */
var SPEC_UNIT_RE = /^(?:万毫安|毫安|英寸|厘米|毫米|毫升|公斤|欧姆|赫兹|寸|吋|码|匹|核|升|克|斤|米|GB|TB|MB|G|T|K|k|W|w|V|A|Hz|mAh|ml|mL|kg|cm|mm)/;
/* 分类出口收口：强制前缀（记账/习惯/支出）那条路绕过 localnlu 的 postFix，
*「记账 午饭28」的 category 会落成「午餐」——不在 config.categories 里，后果是图标退化、
*预算对不上、统计页多一个幽灵切片。口径同 localnlu.postFix：餐次 → 餐饮，非法 → 其他。 */
var CONFIG = require("../config/config.js");
var MEAL_CAT = { "早餐": "餐饮", "午餐": "餐饮", "晚餐": "餐饮" };
var LEGAL_CAT = (function () {
var out = {};
var c = CONFIG.categories || {};
(c.expense || []).concat(c.income || []).forEach(function (x) { out[x.name] = 1; });
return out;
})();
function normalizeCat(name, text) {
var n = String(name || "");
if (MEAL_CAT[n]) return "餐饮";
if (LEGAL_CAT[n]) return n;
if (n === "日用") return /水|电|燃气|物业|话费|网费|宽带|暖气/.test(String(text || "")) ? "居住" : "其他";
return "其他";
}
/* 1.2.0：事件 id 的毫秒内序号（同毫秒连续解析不再撞号） */
var _pSeq = 0;
var Parser = {
USE_LOCAL_PARSER: true,
LLM_API_KEY: "在此填入你的模型服务商APIKey",
LLM_API_URL: "https://api.example.com/v1/chat/completions",
LLM_MODEL: "your-chat-model",
/* 分类关键词表：新增分类只需在这里加一行。
*版本 D 精修：删单字歧义词「包/面/粉/菜」（曾致「粉底液/面膜/粉笔→餐饮」），
*补双字餐饮词与彩妆/口腔科词，与 localnlu CAT_KW 口径对齐 */
CAT_RULES: [
/* 1.1.2 体检第三轮：删单字「酒/烟」——「酒店两晚600」被「酒」抢进餐饮。改收组合词，
「酒店」另归居住（见下），烟酒仍靠「啤酒/白酒/红酒」「买烟/香烟」兜住。 */
["餐饮", ["午饭","晚饭","早饭","早餐","午餐","晚餐","外卖","吃饭","下馆子","咖啡","奶茶","宵夜","零食","面条","拉面","炒面","拌面","汤面","米饭","米粉","米线","肠粉","螺蛳粉","水果","买菜","菜","喝酒","啤酒","白酒","红酒","买烟","香烟","美团","饿了么","下午茶","饭","蜜雪冰城","蜜雪","雪王","瑞幸","库迪","星巴克","粥","汉堡","炸鸡","烧烤","火锅","牛排","蛋糕","面包","麦当劳","肯德基","kfc","m记","汉堡王","必胜客","德克士","华莱士","排骨","牛肉","猪肉","鸡肉","鸡蛋","青菜","土豆","西红柿","豆腐","白菜"]],
["其他", ["花呗","信用卡","白条","借呗","还款","滞纳金"]],
["交通", ["打车","地铁","公交","出租","滴滴","加油","加满油","油费","油钱","充电","停车","洗车","修车","高铁","火车","机票","车费","骑车","顺风车","过路","高速","didi","taxi"]],
["购物", ["衣服","鞋","淘宝","京东","拼多多","购物","化妆品","快递","邮费","买","口红","粉底","面膜","洗面奶","眼影","香水","护肤品"]],
["日用", ["纸巾","洗衣","水电","话费","网费","燃气","物业","日用品","理发","快递柜"]],
["娱乐", ["电影","游戏","K歌","ktv","旅游","门票","演出","娱乐","steam"]],
/* 1.1.2 体检第三轮：补眼科（配眼镜/验光）与牙科——「配眼镜800」原来落到「其他」 */
["医疗", ["药","医院","看病","挂号","体检","门诊","洗牙","洁牙","正畸","眼镜","配镜","验光","拔牙","补牙"]],
/* 1.1.2 体检第三轮：住宿归居住（「酒店两晚600」原来被判成餐饮） */
["居住", ["房租","房贷","水费","电费","燃气费","酒店","宾馆","民宿"]],
["理财", ["理财","基金","定投","收益","利息"]]
],
/* 2026-10-25 体检补词：晨跑/夜跑/游泳/瑜伽/拉伸/俯卧撑/跳绳/写日记此前全被判成笔记，
恰恰是最典型的日常习惯。早读没有加——它已作为课程/时段词被「8:15~9:25 早读」
这条用例占用，加进习惯词会把时段句抢走。 */
/* 2026-10-26 用户反馈：「首页输入‘看书’‘练习’只进待办，没进习惯」。
词表是习惯判定的唯一入口——不在表里的词，说得再像习惯也进不去。
这里补的是"没有金额、没有明确时间、本质是长期重复动作"的常见词。 */
/* 2026-10-31 语料口径：「每天晚上10点复盘」是**循环任务**不是打卡习惯（复盘有明确
*产出物，做没做不是打卡语义），「复盘」移出习惯词表，交 detectCycle 建每日待办。 */
HABIT_WORDS: ["跑步","慢跑","快走","健走","晨跑","夜跑","游泳","瑜伽","拉伸","俯卧撑","跳绳","写日记","读书","阅读","看书","听书","背单词","健身","早睡","早起","睡觉","午睡","喝水","冥想","锻炼","打卡","练习","学习","复习","预习","写字","练字","画画","弹琴","弹吉他","骑行","爬山","打球","羽毛球","乒乓球","篮球","足球","跳操","深蹲","平板支撑","泡脚","护肤","记账","存钱","日更","背诗","口语"],
/* 规划/动作动词——只在没有金额时才用于判断待办（金额优先入账）
*2026-10-25 体检补词：打球/踢球/见客户此前会让「晚上8点打球」这种带明确时间的句子
掉成笔记（有时间却没进待办，是最不该出现的一类漏判）。 */
TODO_HINTS: ["记得","提醒","要去做","开会","截止","约","面试","拜访","回复","交","汇报","写","做","准备","买","还","打算","计划","安排","想要","想去","预约","完成","处理","去","找","谈","学","复习","归还","取","送","接","修","参加","任务","打电话","电话","发消息","发微信","取快递","拿快递","快递","修理","续费","签到","检查","投稿","领","办","吃饭","下班","上班","看球","睡觉","睡","起床","出门","回家","散步","看书","早读","报销","打球","踢球","见客户"],
/* 未来时间词——命中即判为待办（除非是过去式消费句） */
TIME_HINTS: ["明年","后年","明天","明日","听日","后天","大后天","今晚","今夜","明晚","明早","明晨","周末","下周","下个月","下月","月底","年底","年末","下次","等会","待会","改天","回头","周一","周二","周三","周四","周五","周六","周日","周天","周后","月后","天内"],
/* 中性时间词（今天/今日）——只有同时出现规划动词或钟点才算「今天的安排」，避免「今天心情不错」被误判 */
TODAY_HINTS: ["今天","今日"],
/* 过去式消费标记——出现即强制走记账 */
PAST_MONEY_WORDS: ["花了","花费","用了","消费","支出","付了","买了","吃了","喝了","点了","下了单","充了","缴了","交了钱"],
/* 规划意图词——出现即视为未来计划（如「打算晚上吃30块的炒牛肉」归待办） */
PLAN_WORDS: ["打算","计划","想要","想去"],
/* 显式类型前缀：「待办：」「支出：」「收入：」——冒号/空格后的内容强制归入对应类别（用户反馈） */
PREFIX_MAP: { "待办":"todo","任务":"todo","支出":"expense","消费":"expense","收入":"income","进账":"income","笔记":"note","备忘":"note" },
/* 过去时间词——补记账用（用户反馈：说昨天就记昨天的账） */
PAST_REL: [["大前天",3],["前天",2],["昨天",1],["昨晚",1],["昨早",1],["昨晨",1]],
pad: function(n){ return String(n).padStart(2,"0"); },
/* ---------- 主入口：单句，返回 Promise<event> ---------- */
/* W19-R 修正：省钱语义（省下/优惠/满减…不该入账）与改口纠正句（不是X是Y/不对/记错）
*本地不硬猜 → 拒绝转 AI（自查 H2/N2）；显式「支出：」前缀不受限 */
SAVING_RE: /(省下|省了|优惠|满减|打折|立减|便宜[了0-9一二三四五六七八九十])/,
CORRECT_RE: /(不对|记错|其实是|改成|说错了|不是\s*[0-9一二三四五六七八九十百]+\s*是)/,
parse: function(text, now){
var t = String(text || "").trim();
if(!t) return Promise.reject(new Error("empty"));
if(!this.detectPrefix(t)){
/* W19-R2 修正 R12：SAVING_RE 加负向——句中出现 付了/花了/实付/最后付 说明确实花了钱
*（「凑单满减最后付了89」），不再按省钱语义拦下 */
if(this.SAVING_RE.test(t) && !/(付了|花了|实付|最后付)/.test(t)) return Promise.reject(new Error("saving-semantics"));
if(this.CORRECT_RE.test(t)) return Promise.reject(new Error("correction"));
}
/* W19-R 修正 N1：中文数字金额归一化（十八块→18块）——切分/金额锚点全按数字工作，
*口径与 localnlu.normalizeMoney 一致（仅锚定块/元单位，不动三公里/下周三） */
t = this.normalizeCnMoney(t);
t = DUE.normalizeDateSpace(t);   /* 1.2.0：「11 月 3 号」→「11月3号」，见文件头 */
var n = now || new Date();
if(this.USE_LOCAL_PARSER) return Promise.resolve(this.localParse(t, n)).then(function(ev){
/* W19-R 修正 N3：0 元不入账（「花了0元」记零元是脏数据）→ 拒绝转 AI 提示 */
if(ev && ev.amount != null && Number(ev.amount) <= 0) throw new Error("zero-amount");
return ev;
});
var self = this;
return this.remoteParse(t).catch(function(){ return self.localParse(t, n); });
},
/* ---------- 主入口：整段话（推荐），返回 Promise<event[]> ----------
*「早上吃了5块的包子，中午吃了20块的拉面，打算晚上吃炒牛肉」
*→ [支出/早餐, 支出/午餐, 待办/晚餐] 三条事件
*/
parseMulti: function(text, now){
var t = String(text || "").trim();
if(!t) return Promise.reject(new Error("empty"));
if(!this.detectPrefix(t)){
if(this.SAVING_RE.test(t) && !/(付了|花了|实付|最后付)/.test(t)) return Promise.reject(new Error("saving-semantics"));
if(this.CORRECT_RE.test(t)) return Promise.reject(new Error("correction"));
}
/* W19-R 修正 N1：中文数字金额归一化（同 parse 口径），切分才认得「十八块」 */
t = this.normalizeCnMoney(t);
t = DUE.normalizeDateSpace(t);   /* 1.2.0：「11 月 3 号」→「11月3号」，见文件头 */
var n = now || new Date();
if(this.USE_LOCAL_PARSER) return Promise.resolve(this.localParseMulti(t, n));
var self = this;
var segs = this.splitSegments(t);
var out = [];
var chain = Promise.resolve();
segs.forEach(function(seg){
chain = chain.then(function(){
return self.parse(seg, n).then(function(ev){ out.push(ev); }).catch(function(){});
});
});
return chain.then(function(){
if(!out.length) return Promise.reject(new Error("empty"));
return out;
});
},
/* ---------- 分段：按逗号/顿号/分号/句号/换行切开，滤掉纯连接词 ---------- */
splitSegments: function(text){
return String(text)
.split(/[，,；;、。\n]+/)
.map(function(s){ return s.trim(); })
.filter(function(s){
if(!s) return false;
if(/^(然后|接着|还有|而且|并且|另外|再|以及|和|跟)$/.test(s)) return false;
return true;
});
},
/* 分段后处理：把「今天早上」「明天下午」这类纯时段开头的碎段并入下一段 */
isPureTimeSeg: function(s){
return s.length <= 6 && /^(今天|今日|明天|明日|后天|昨天|昨晚|今早|早上|早晨|中午|下午|晚上|凌晨|今晚|今夜|明早|周末|周[一二三四五六日天])+$/.test(s);
},
/* W-4（真机反馈）：无标点多餐句二次拆分——「早餐15午餐35晚餐100」按餐次词边界切成三段，
*每段必须各自带金额才拆（「早餐和午餐一共50」不误切）；头部前缀（如「昨天」）并入首段 */
MEAL_ANCHOR: /(早餐|早饭|早点|午餐|午饭|晚餐|晚饭|宵夜|夜宵|下午茶|早上|早晨|中午|晚上|晚间|(?:早|午|晚)(?=\d))/g,
splitMealSegs: function(seg){
var s = String(seg);
var hits = [], m;
var re = new RegExp(this.MEAL_ANCHOR.source, "g");
while((m = re.exec(s))) hits.push(m.index);
if(hits.length < 2) return null;
var slices = [];
for(var k=0;k<hits.length;k++){
slices.push(s.slice(hits[k], k+1 < hits.length ? hits[k+1] : s.length));
}
/* 2026-10-31 主动巡检 A4：金额后的分隔符（~～）残留在段尾进名字（「早餐~」）——
切片边界处的纯连接符号剥掉，只动首尾不动中间 */
slices = slices.map(function(sc){ return sc.replace(/[～~，,、]+$/,"").replace(/^[～~]+/,""); });
/* 2026-10-31 主动巡检 A1（根因二）：段尾日期词归属下一笔——「昨天早餐15今天午餐35」
按餐次词边界切出来的第一段是「昨天早餐15今天」，「今天」粘在前段尾部，
后段「午餐35」丢了自己的日期，被整句「昨天」覆盖成昨天（账记错日，统计跟着错）。
段尾日期词移交给下一段开头（只动边界，段内日期不动）。
只移过去/今天系——未来词（明天/今晚…）跟金额段走时另有消费语义（预记账），
转移会让「明天午餐35」掉进待办通道（实测回归），保持原行为不碰 */
for (var t = 0; t < slices.length - 1; t++) {
var dw = slices[t].match(/(大前天|前天|前晚|昨天|昨日|今天|今日|昨晚|昨早)$/);
if (dw && slices[t].length > dw[1].length) {
slices[t] = slices[t].slice(0, slices[t].length - dw[1].length);
slices[t + 1] = dw[1] + slices[t + 1];
}
}
var self = this;
var allMoney = slices.every(function(sc){ return !!self.moneyMatch(sc); });
if(!allMoney) return null;
/* W批复审 R-1：某段含 ≥2 个金额（「晚饭30 咖啡15」）= 尾段混入非餐次事件，
餐次通道无法表达 ⇒ 返回 null 退回主链，由 localParseMulti 的金额锚点兜底
（splitAtMoney）切开——W2 复审 P2-1 修复：v1 此前缺该兜底步骤致金额被吞 */
var multiMoney = slices.some(function(sc){ return (String(sc).match(/\d+(?:\.\d+)?/g) || []).length > 1; });
if(multiMoney) return null;
var head = s.slice(0, hits[0]);
/* 头部自带金额 = 它本身是独立事件，交给金额锚点切分，不在餐次通道里并段 */
if(head && this.moneyMatch(head)) return null;
if(head) slices[0] = head + slices[0];
return slices;
},
/* 金额锚点切分（W2 复审 P2-1：从 localnlu.js 收敛为单一实现源）：按每个金额结束位切一刀，
*仅当刀口后文本以「新事件头部词」开头才成立——防止「买了苹果和梨50块」被误切。
*段首词表吞笔的根因是 rest 段首词不在表里（缴电费/两斤苹果/给爸爸），历轮补过动词、
*「数量词+品名」与第二笔小项（挂号/配送费：「买药86挂号15」原来并成一条、只记 86）。 */
MONEY_SEG_HEAD: new RegExp("^(?:早饭|早餐|早点|午餐|午饭|晚饭|晚餐|宵夜|夜宵|下午茶|早上|早晨|上午|中午|下午|傍晚|晚上|晚间|夜里|奶茶|咖啡|外卖|食堂|聚餐|买菜|水果|蔬菜|蛋糕|面包|鸡蛋|牛奶|饼干|面条|包子|馒头|零食|酒|烟|打车|地铁|公交|出租车|滴滴|加油|油费|充电|停车|高铁|火车|机票|车费|单车|房租|房贷|水电|水费|电费|话费|网费|燃气|物业|缴|充|转|给|还|汇|寄|超市|淘宝|京东|拼多多|网购|衣服|鞋|书|教材|打印|复印|电影|游戏|门票|旅游|药|药店|医院|挂号|配送费|派送费|打包费|餐盒费|包装费|服务费|跑腿费|小费|快递|理发|剪头发|买|吃|喝|充|交|花|付|请客|随礼|看|玩|订|工资|兼职|奖金|零花钱|红包|退款|到账|学费|书费|补课费|苹果|香蕉|梨|桃子|橘子|橙子|葡萄|西瓜|菠萝|芒果|草莓|柚子|柠檬|樱桃|车厘子|火龙果|猕猴桃|哈密瓜|荔枝|龙眼|杨梅|椰子|纸巾|抽纸|洗衣液|洗发水|沐浴露|牙膏|牙刷|垃圾袋|电池|雨伞|水杯|保温杯|毛巾|拖鞋|袜子|纯净水|矿泉水|饮料|酸奶|啤酒|(?:[0-9零一二两三四五六七八九十百千]+\\s*(?:斤|公斤|千克|克|个|只|瓶|条|本|盒|袋|箱|杯|张|颗|片|桶|包|卷|双|副|台|部|件|套|盒|提|沓|枚|罐|听)))"),
/* W19-R2 修正 D2：CONNECTOR 补叙事状语（回来路上/之后途中）——「打车18回来路上买水3块」
*旧版剥「回来」后剩「路上买水」不在段首词表 → 不切 → 打车 18 被吞 */
MONEY_CONNECTOR: /^(?:和|跟|与|还有|以及|再|又|另外|然后|接着|之后|后来|回来|路上|途中|再加上|加上|算上|再加)+/,
/* 1.2.5（第七轮大数据回归）：「10-01」「2026/10/1」这种日期形状的数字不是钱，也不是切点。
*真机复现：「10-01 聚餐 120」被切成「10-01」+「聚餐 120」，前段金额读成 1，
*账本凭空多一条 ¥1 的假账（还记在今天）。等长掩成「#」，位置不变、切点下标照旧对得上原文。 */
maskDates: function(s){
return String(s).replace(/(\d{4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2})|((?:^|[\s，,、])\d{1,2}\s*[-/]\s*\d{1,2}(?![\d:/]))/g, function(m){
return m.replace(/[0-9]/g, "#");
});
},
splitAtMoney: function(text){
var self = this;
var t = String(text);
/* W-bugfix v1.0.1-e（自查专项 P1/R8 下沉）：金额锚点排除「数字+单位」形态——
50公斤/打8折/4K/5k 的数字不是金额（与 moneyMatch 排除表同源；上轮教训：只修分支不修切点定义=两处漂移）。
排除用**回调式判断**——负向断言会让 \d+ 回溯把「50公斤」吃成「5」（256G 同款坑） */
var ANCHOR_SRC = "(\\d+(?:\\.\\d+)?)\\s*(?:块钱|块|元钱|元|钱)?";
var UNIT_RE = /^(?:\s{0,4})?(?:公斤|千克|毫升|厘米|吨|寸|吋|码|折|岁|号|日|月|点|时|分|秒|层|楼|线|克|G|GB|T|TB|M|MB|k|K|w|W)/;
function scanCuts(s0) {
var s = self.maskDates(s0);
var r = new RegExp(ANCHOR_SRC, "g"), mm, out = [];
while ((mm = r.exec(s))) {
if (UNIT_RE.test(s.slice(mm.index + mm[1].length))) continue;
/* 1.1.2：「5块钱一斤买了3斤苹果」——「一斤」是单价单位，不是新事件的开始。
在这里切一刀，一笔 15 元的账就被劈成「支出 5」+「一元买了3斤苹果」两条。 */
if (/^\s*钱?\s*(?:一|每|1)\s*(?:斤|公斤|千克|克|个|只|份|杯|瓶|袋|盒|条|张|双|包|串|碗|盘|桶)/.test(s.slice(mm.index + mm[0].length))) continue;
out.push(mm.index + mm[0].length);
}
return out;
}
var cuts = scanCuts(t);
if (cuts.length < 2) return null;
var hasMoney = function (s) { return scanCuts(s).length > 0; };   /* 与主锚点同口径（「12 点」不算） */
var segs = [], prev = 0;
for (var i = 0; i < cuts.length - 1; i++) {
var pos = cuts[i];
var rawRest = t.slice(pos);
var rest = rawRest.replace(/^[\s，,、]+/, "");
var restBare = rest.replace(this.MONEY_CONNECTOR, "");
/* W19-R3 修正：段首词命中，或段首是「未来时间词引导的第二意图」
（「午饭28 明天还信用卡」——单金额句 rest 以明天/下周等开头也要切，防混合句被降级成待办吞钱） */
var restIsHead = this.MONEY_SEG_HEAD.test(restBare) ||
/^(明天|明天早上|明天下午|明天晚上|后天|下周|下个月|每天)/.test(rest) ||
/* W-bugfix v1.0.1-e（自查专项 P1）：用户用空格显式分隔的多笔——
「咖啡18 蛋糕25 电影票45」「牛奶6 面包8 鸡蛋12」段首词不在表上也曾吞笔；
空格开头 + 剩余段含有效金额 + 段首非量词/单位字 → 直接切 */
(/^\s/.test(rawRest) && hasMoney(rest) && !/^[个只杯瓶条张颗片桶包卷双副台部件套盒袋提沓枚罐听块元钱公斤斤克升寸和跟与跟折]/.test(rest));
if (restIsHead) {
/* W19-R 修正 N1：中间段同样剥连接词（「然后又打车」不留「然后又」在文本里） */
segs.push(t.slice(prev, pos).replace(/^[\s，,、]+/, "").replace(this.MONEY_CONNECTOR, "").trim());
prev = pos;
}
}
if (!segs.length) return null;
segs.push(t.slice(prev).replace(/^[\s，,、]+/, "").replace(this.MONEY_CONNECTOR, "").trim());
segs = segs.filter(function (s) { return s; });
return segs.length >= 2 ? segs : null;
},
/* 无分隔符粘连「早餐15下午开会」= 两个意图，原实现整句进单事件通道，产出「早餐开会 ¥15」
*还丢待办。三道闸全过才切：① 整句无分隔符/空格；② 恰一个金额锚点（3斤/3点 不是钱）；
*③ 尾部以时段/日期词开头，其后是白名单任务动词且 ≤10 字。
*「打车18，明天报销」被①拦；「明天报销」无金额被②拦。 */
splitTodoTail: function(text){
var s = String(text || "");
if (!s || /[，,、；;。！!？?\s～~]/.test(s)) return null;
var am = s.match(/(?:[¥￥]\s*)?(\d+(?:\.\d+)?)(?:块钱|块|元钱|元|钱)?(?![0-9])(?!公斤|千克|毫升|厘米|吨|寸|吋|码|折|岁|号|日|月|点|时|分|秒|层|楼|线|克|G|GB|T|TB|M|MB|k|K|w|W)/);
if (!am) return null;
var headEnd = am.index + am[0].length;
if (am.index > 0 && !/[\u4e00-\u9fa5¥￥]/.test(s.charAt(am.index - 1))) return null;
var tm = s.slice(headEnd).match(/^(今天|今日|明天|明日|后天|大后天|今晚|今夜|明晚|明早|每天|每周[一二三四五六日天]?|早上|上午|中午|下午|傍晚|晚上)/);
if (!tm) return null;
var tailBody = s.slice(headEnd + tm[1].length);
if (!tailBody || tailBody.length > 10 || !/[一-龥]/.test(tailBody)) return null;
if (!/(开会|上课|上班|交|还|去|见|约|接|送|取|买|寄|领|办|跑|锻炼|考试|面试|体检|打卡|复查|复诊|写|做|复习|排班|值日|值周|查房|开组会)/.test(tailBody)) return null;
var head = s.slice(0, headEnd);
if (!this.moneyMatch(head)) return null;
return [head, s.slice(headEnd)];
},
/* 纯时段碎段合并用的判定见上；此处补「纯金额碎段」——
*v1.0.1-g（批4b A22）：「我买了杯奶茶，13块」被逗号切成两段，前段无金额→待办，
*后段只剩金额→账目名空成「支出」，一笔奶茶记成两条且钱记在「支出」名下。
*纯金额段（整段只有一个金额、没有别的字）不是独立事件，并入上一段。 */
isPureMoneySeg: function(s){
return /^\s*(?:[¥￥]\s*)?\d+(?:\.\d+)?\s*(?:块钱|块|元钱|元|钱)?\s*$/.test(String(s));
},
/* 延迟决策碎段：「然后再说截止时间」「时间再说」「以后再定预算」——
*不是独立事件，只是对上一段任务的补充说明，应并入上一段（用户反馈） */
isMetaSeg: function(s){
if(/(截止|时间|日期|地点)再(说|定|补充)/.test(s)) return true;
if(/^(然后|接着|再)?(再说|再定|再补充)(一下|吧|呗)?(截止时间|时间|日期|地点|预算|价格|细节|规则)?[。，]?$/.test(s)) return true;
if(/^(以后|回头|后面|到时候|待会儿)(再)?(说|定|补充|告诉|商量)(一下|吧|呗)?[^，。]{0,4}$/.test(s)) return true;
return false;
},
/* 输入法/粘贴会在词中间插空格（「打车1 8」「买 菜32.5」），三种形状分开治：
*· 汉字间空格 → 永远去（squashInnerSpace，只在整句入口用）；
*· 数字间空格 → 多笔句粘回 18，单句「苹果3 5」按 1.1.x 仍读 ¥5（3 是数量）；
*· parseCommand 通道只粘动作词后的数字（glueNumGap）——不能复用 squashInnerSpace，
*  它会删汉字间空格，「每周三 交周报」变「每周三交周报」（w92）。
*左邻是字母的不粘（iPhone15 5999）。 */
glueNumGap: function(text){
var ACT_MONEY = /(打车|买|购|吃|喝|花|付|充|订|租|坐|加油|缴费|寄|修|洗|剪|住|停|借|退)(\d)\s+(\d)/g;
return String(text || "").replace(ACT_MONEY, "$1$2$3");
},
squashInnerSpace: function(text){
var s = String(text || "");
var self = this;
function cjk(p){
return String(p).replace(/([\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, "$1");
}
/* 单句「打车1 8」同理（2026-10-30 真机 A2 复测失败）。上一版只在多笔句里粘数字，
*挡住了用户要的 ¥18。两句形状一样（汉字+数字+空格+数字），只能按语义分：动作词
*（打车/买/吃/付）紧跟两个数字 → 金额被打断，粘回去；名词后跟两个数字（苹果3 5）→
*前一个是数量，维持原口径。只认「动作词紧邻第一个数字」，宁可漏粘，不能把
*「买了3 5斤苹果」粘成 ¥35。规则本体在 glueNumGap。 */
function glueAct(p){ return self.glueNumGap(p); }
if (/[，,、；;]/.test(s)) {
return s.split(/([，,、；;])/).map(function(p){
if (/^[，,、；;]$/.test(p)) return p;
return glueAct(cjk(p)).replace(/(^|[^\dA-Za-z])(\d+)\s+(\d)/g, "$1$2$3");
}).join("");
}
return glueAct(cjk(s));
},
localParseMulti: function(text, now){
var self = this;
/* 1.2.5（第七轮大数据回归）：「不对，是28不是38」这类改口句在 v1 多段通道上没设闸——
*splitSegments 按逗号切成两段，第二段「是28不是38」被当成一笔 ¥38 的账（名「是不是」），
*账本多一条假账。单句 parse() 早就有 CORRECT_RE/SAVING_RE 闸门，多段通道漏了，
*这里对齐：没写显式前缀就先问一句「这句到底是不是在说钱」。 */
if (!this.detectPrefix(String(text || ""))) {
if (this.CORRECT_RE.test(text)) return [];
if (this.SAVING_RE.test(text) && !/(付了|花了|实付|最后付)/.test(text)) return [];
}
text = this.squashInnerSpace(text);
var segs = this.splitSegments(text);
/* 纯时段碎段并入下一段，避免产生「早上」这种无意义笔记；
*延迟决策碎段并入上一段，避免「先下一个任务，然后再说截止时间」被拆成两条 */
var merged = [];
for(var k=0;k<segs.length;k++){
if(this.isMetaSeg(segs[k]) && merged.length){
merged[merged.length - 1] += "，" + segs[k];
} else if(this.isPureMoneySeg(segs[k]) && merged.length){
/* v1.0.1-g（批4b A22）：纯金额碎段并入上一段——「我买了杯奶茶，13块」一笔账，
不能拆成「待办：我买了杯奶茶」+「支出 13」两条 */
merged[merged.length - 1] += "，" + segs[k];
} else if(this.isPureTimeSeg(segs[k]) && k < segs.length - 1){
merged.push(segs[k] + segs[k+1]);
k++;
} else {
merged.push(segs[k]);
}
}
var evs = [];
/* W-4：无标点多餐句按餐次词边界二次拆分（与 localnlu splitMealSegs 同源口径）；
*餐次通道返回 null 时再走金额锚点兜底（W2 复审 P2-1：v1 此前缺此步，
*「午饭28晚饭30 咖啡15」整段单事件解析吞掉 30/15——与 localnlu 主链同构） */
var expanded = [];
merged.forEach(function(sg){
/* W19-R 修正 N1：递归切分（深度≤4）——「打车23块中午火锅人均五十下午美式25块」
*一刀切不完，每段还有 ≥2 个金额就继续切，禁止跨事件粘连 */
var parts = (function splitDeep(x, depth){
var sub = self.splitMealSegs(x);
if(sub && depth < 4){ var o1 = []; sub.forEach(function(p){ o1 = o1.concat(splitDeep(p, depth + 1)); }); return o1; }
sub = self.splitAtMoney(x);
if(sub && depth < 4){ var o2 = []; sub.forEach(function(p){ o2 = o2.concat(splitDeep(p, depth + 1)); }); return o2; }
/* 2026-10-31 主动巡检 A2：金额后跟「时段词+任务动词」是第二个意图
（「早餐15下午开会」= 记账早餐15 + 待办开会），不再并进记账名 */
sub = self.splitTodoTail(x);
if(sub && depth < 4){ var o3 = []; sub.forEach(function(p){ o3 = o3.concat(splitDeep(p, depth + 1)); }); return o3; }
return [x];
})(sg, 0);
expanded = expanded.concat(parts);
});
merged = expanded;
/* 整句出现过日期词时，没带自己日期的记账事件跟着补到那天（「昨天午饭28，晚饭30」两条都算昨天）。
*2026-10-31 主动巡检 A1：段里自带「今天/今日」的豁免——「昨天早餐15今天午餐35」
*原来第二段被整句的「昨天」覆盖成昨天，今天那笔账落错日（统计跟着错）。
*段里是昨天/前天时 localParse 自己会打「补记」标签，已有豁免，这里只补今天系。 */
var wholePast = this.pastDateOf(text, now);
merged.forEach(function(seg, i){
var ev = self.localParse(seg, now);
if(wholePast && (ev.type === "expense" || ev.type === "income") && ev.tags.indexOf("补记") < 0 && !/(今天|今日)/.test(seg)){
ev.date = wholePast.date;
ev.ts = wholePast.ts;
ev.tags.push("补记");
}
ev.id = "ev_" + now.getTime() + "_" + i + "_" + (_pSeq = (_pSeq + 1) % 1000000);
/* 1.1.2 体检第四轮：「午饭0」「午饭0.001」这种等于零的金额不该入库——
记一笔 0 元的账既占位置又让统计多一条噪音（表单那条路已经拦了，本地解析这条也得拦）。 */
if ((ev.type === "expense" || ev.type === "income") && ev.amount != null) {
var amt2 = Math.round(Number(ev.amount) * 100) / 100;
if (!(amt2 > 0)) return;
ev.amount = amt2;
}
evs.push(ev);
});
return evs;
},
/* ---------- 本地规则引擎 ---------- */
/* 金额匹配：货币单位（¥/块/元）优先；裸数字需排除时间表达与量词（下午3点/9月/30号/50公斤/3小时），
*并用 (?!\d) 禁止贪婪回溯的部分匹配（「30号」不许拆出「3」） */
/* W19-R 修正 N1：中文数字 → 阿拉伯数字（口径同 localnlu.cn2num；支持 一百二=120/三千五=3500 口语省略） */
CN_D: { "零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 },
CN_U: { "十": 10, "百": 100, "千": 1000, "万": 10000, "亿": 100000000 },
cn2num: function (cn) {
var M = this.CN_D, U = this.CN_U;
var total = 0, section = 0, cur = 0, lastUnit = 0, seenUnit = false, sawZero = false;
var s = String(cn);
for (var i = 0; i < s.length; i++) {
var ch = s.charAt(i);
if (/[0-9]/.test(ch)) { cur = cur * 10 + parseInt(ch, 10); continue; }
if (ch === "零" || ch === "〇") { sawZero = true; cur = 0; continue; }
var u = U[ch];
if (u) {
/* 1.1.2 体检第四轮：「午饭1亿」原来按 1 元入账（亿 不在换算表里） */
if (u === 10000 || u === 100000000) { section = (section + cur) * u; total += section; section = 0; cur = 0; }
else { if (cur === 0) cur = 1; section += cur * u; cur = 0; }
lastUnit = u; seenUnit = true;
} else if (M[ch] !== undefined) { cur = M[ch]; }
}
var n = total + section + cur;
if (!sawZero && cur > 0 && cur < 10 && seenUnit && (lastUnit === 100 || lastUnit === 1000 || lastUnit === 10000)) {
n = total + section + cur * (lastUnit / 10);
}
return n;
},
/* 仅锚定「块/元」单位做归一化——不动「三公里/下周三/五月」等非金额中文数字 */
normalizeCnMoney: function (t) {
var self = this;
/* 1.2.5（第七轮大数据回归）：千分位「8,000」必须先粘回去。逗号是分段符，
*「工资 8,000」会被 splitSegments 切成「工资 8」+「000」，金额直接读成 ¥8；
*「房租 3,500」读成 ¥500。循环三次够一万亿，够用且不必递归。 */
t = String(t);
for (var ti = 0; ti < 3; ti++) t = t.replace(/(\d),(\d{3})(?![0-9])/g, "$1$2");
/* 1.1.2 体检第四轮：阿拉伯数字 + 万/亿（「1亿」「2.5万」）——这类写法不跟「块/元」，
原来直接被 moneyMatch 抓成 1 元、2 元。 */
var withUnit = String(t).replace(/(\d+(?:\.\d+)?)\s*(亿|万)(?![\d元块]|[\u4e00-\u9fa5]*(?:毫安|安|米|升|公斤|千克|克|斤|瓦|赫|伏|帕|吨|公里|岁|页|转))/g, function (m, a, u) {
return String(parseFloat(a) * (u === "亿" ? 100000000 : 10000));
});
return withUnit.replace(/([零〇一二两三四五六七八九十百千]{1,8})(?=块钱|块|元钱|元|钱)/g, function (m) {
var n = self.cn2num(m);
return (n != null && isFinite(n) && n > 0) ? String(n) : m;
});
},
moneyMatch: function(s){
/* W19-R3 修正 P0-2：标识符数字先剥（3号楼302/尾号8888/订单号12345/房间号502）——编号不是金额 */
/* 1.2.5：日期形状先掩（与 splitAtMoney 同源）——「10-01 聚餐」没有金额时不能读成 ¥1 */
var t = this.maskDates(String(s))
.replace(/(尾号|订单号|房号|房间号|门牌号?|工号|卡号|编号|车牌|座号|桌号)\s*[:：]?\s*[0-9]{2,}/g, "$1")
.replace(/[0-9一二三四五六七八九十]{1,3}\s*号楼\s*[0-9]{1,4}(?:室|房)?/g, " 号楼 ")
/* 2026-10-31 语料缺口：「拼多多9.9包邮」的 9.9 被排除表里的量词「包」（一包）
拦下 → 整句落 note、金额全丢。包邮是电商语义不是量词，先掩掉再过排除表。 */
.replace(/包邮/g, "@BY@");
var m = t.match(/[¥￥]\s*(\d+(?:\.\d+)?)/);
if(m) return m;
m = t.match(/(\d+(?:\.\d+)?)\s*(?:块|元)钱?/);
if(m) return m;
/* 「苹果3 5」→ ¥3 的根因：上面两条只认带 ¥/块/元 的写法，裸数字走这里，而旧实现取**第一个**
*候选，名字里紧贴的数字（型号/序号/数量）抢走了空格后真正的金额。中文口语是「东西在前、
*钱在后」，所以取**最后一个**合格候选——合格 = 后不跟度量单位（32欧姆）、量词（3个）、
*编号（3号楼，上面已掩）。单数字句（「午饭25」）只有一个候选，行为不变。 */
var reBare = /(\d+(?:\.\d+)?)(?!\d)(?!\.\d)(?!\s*(?:点半|公斤|千克|公里|毫升|匹|毫安|欧姆|赫兹|万|千|w|W|k|K|G|GB|T|TB|M|MB|码|寸|吋|英寸|核|小时|分钟|点|时|号|日|月|分|秒|%|岁|楼|层|室|栋|克|吨|升|米|斤|折|个|只|双|份|杯|张|本|次|遍|趟|台|件|套|支|条|节|页|步|级|位|名|人|期|集|章|颗|粒|片|瓶|盒|包|袋|箱|辆|部|顶|把|根|枝|朵|排|组|对|副|场|局|轮|圈|波|年|周|天))/g;
var bestBare = null, mb;
while ((mb = reBare.exec(t)) !== null) {
bestBare = mb;
if (mb.index === reBare.lastIndex) reBare.lastIndex++;   /* 空匹配防死循环 */
}
if(bestBare) return bestBare;
return null;
},
/* 显式前缀检测：「支出：午饭28」「待办 明天交报告」「支出50」→ 强制归类 */
detectPrefix: function(s){
var m = String(s).match(/^(待办|任务|支出|消费|收入|进账|笔记|备忘)(?:[：:，,\s]+(?=.))?(.*)$/);
if(!m || !m[2]) return null;
return { type: this.PREFIX_MAP[m[1]], prefix: m[1], rest: m[2] };
},
/* 过去日期抽取：昨天/前天/大前天/昨晚 + 已过去的「9月28号」→ 补记到那一天 */
pastDateOf: function(s, now){
var base = now || new Date();
/* W19-R3 修正 P0-3：上周X 精确回溯（上周五聚餐320 → expense 补记上周五，而非被 TIME_HINTS 抢成 todo） */
var pw = String(s).match(/上周([一二三四五六日天])/);
if(pw){
var dch = {"一":1,"二":2,"三":3,"四":4,"五":5,"六":6,"日":0,"天":0};
var back = (base.getDay() - dch[pw[1]] + 7) % 7;
if(back === 0) back = 7;
/* 1.2.0 多角度回归（与 localnlu.pastDateV2 同刀）：上面算的是「离今天最近的那个目标星期」，
落在本周范围内时其实是本周那天。今天周四说「上周三」→ back=1 得昨天（本周三），
但上周三应是 8 天前。back ≤ 本周一距今 → 说明落进本周 → 再往前 7 天。 */
var mondayBack0 = (base.getDay() + 6) % 7;
if(back <= mondayBack0) back += 7;
return this.pastDay(base, back);
}
for(var i=0;i<this.PAST_REL.length;i++){
if(String(s).indexOf(this.PAST_REL[i][0]) >= 0){
return this.pastDay(base, this.PAST_REL[i][1]);
}
}
/* 1.2.0 审计 B10（2026-10-29）：「上个月25号交房租1200」原来整段落成今天。
*localnlu 的 pastDateV2 认这个词，但走「记账」前缀会到 v1 的 localParse，
*这里不认就丢了日期。补上「上个月/上月」的 X 号，超出上月末日时收敛到末日。 */
var um = String(s).match(/上(?:个)?月(?:的)?(\d{1,2})\s*[号日]/);
if (um) {
var udy = parseInt(um[1], 10);
if (udy >= 1 && udy <= 31) {
var lastDayU = new Date(base.getFullYear(), base.getMonth(), 0).getDate();
if (udy > lastDayU) udy = lastDayU;
var du = new Date(base.getFullYear(), base.getMonth() - 1, udy, 12, 0, 0);
return {
date: du.getFullYear() + "-" + this.pad(du.getMonth() + 1) + "-" + this.pad(du.getDate()),
ts: du.getTime()
};
}
}
/* 1.1.2 体检第四轮：
① 「去年双十一」「前年3月」原来完全没认年份，一律按今年算；
② 「2月30号」这种不存在的日期，new Date 会静默滚到 3月2日，补记到错误的一天。
改为收敛到当月最后一天（用户写 2月30 的意思是「2月底」）。
③ 「明年1月1号」不是补记（是未来计划），这里返回 null，交给 todo 通道。 */
/* 1.2.5（第七轮）：横线/斜线日期——「10-01 聚餐 120」「2026/10/1 午饭 120」。
*从账单或日历抄日期常是这个写法。只认两种形态：完整的年-月-日，或「句首/空格 + 月-日」；
*小数点不参与（「3.5 元」不能被读成 3 月 5 日）。落在今天就当没说，落在未来交给待办通道。 */
var dash = String(s).match(/(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})(?![\d:])/);
var mdash = !dash && String(s).match(/(?:^|\s)(\d{1,2})\s*[-/]\s*(\d{1,2})(?![\d:/])/);
if (dash || mdash) {
var dy0 = dash ? parseInt(dash[1], 10) : base.getFullYear();
var dm0 = parseInt(dash ? dash[2] : mdash[1], 10);
var dd0 = parseInt(dash ? dash[3] : mdash[2], 10);
if (dm0 >= 1 && dm0 <= 12 && dd0 >= 1) {
var lastD0 = new Date(dy0, dm0, 0).getDate();
if (dd0 > lastD0) dd0 = lastD0;
var dObj = new Date(dy0, dm0 - 1, dd0, 12, 0, 0);
var today0 = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 12, 0, 0);
if (dObj.getTime() < today0.getTime()) {
return {
date: dObj.getFullYear() + "-" + this.pad(dObj.getMonth() + 1) + "-" + this.pad(dObj.getDate()),
ts: dObj.getTime()
};
}
}
}
var md = String(s).match(/(大后年|后年|明年|今年|去年|前年)?\s*(\d{1,2})月(\d{1,2})[号日]/);
if(md){
var yw = md[1] || "";
if(yw === "明年" || yw === "后年" || yw === "大后年") return null;
var adj = yw === "去年" ? -1 : (yw === "前年" ? -2 : 0);
var mo = parseInt(md[2],10), dy = parseInt(md[3],10);
if(mo < 1 || mo > 12) return null;
var lastDay = new Date(base.getFullYear() + adj, mo, 0).getDate();
if(dy < 1) return null;
if(dy > lastDay) dy = lastDay;
var d = new Date(base.getFullYear() + adj, mo - 1, dy, 12, 0, 0);
var today = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 12, 0, 0);
if(d.getTime() < today.getTime()) return this.pastDay(base, Math.round((today - d) / 86400000));
}
return null;
},
pastDay: function(base, offset){
var d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset, 12, 0, 0);
return {
date: d.getFullYear() + "-" + this.pad(d.getMonth()+1) + "-" + this.pad(d.getDate()),
ts: d.getTime()
};
},
/* 把过去日期写进事件（覆盖 date + ts，保证落对月份分片） */
applyPastDate: function(ev, s, now){
var p = this.pastDateOf(s, now);
if(p){ ev.date = p.date; ev.ts = p.ts; ev.tags.push("补记"); }
return ev;
},
/* ============ 前缀指令（2026-10-25 用户） ============
*开头写「记账 / 待办 / 习惯」直接指定归类，解决「吃饭」被归成待办、
*其实想记成习惯这类歧义。习惯里还能写「30天」当目标天数。
*返回 null 表示没写前缀，走常规解析。 */
COMMANDS: [
{ kw: "记账", type: "expense" },
{ kw: "待办", type: "todo" },
{ kw: "习惯", type: "habit" }
],
/* 1.2.0 封版 F12/F31：周期说不清时不瞎猜——「有空就运动」原被默认成 daily、
*「每月」被默认成 1 号。现在只认说得出的周期，说不清就留空（单次待办）。 */
cycleBlockOf: function(text){
var s = String(text || "");
/* ① 按月重复：产品 PRESETS 里没有 monthly，硬落成 daily 等于把月付改成日付 */
if (/每个?月/.test(s)) return "monthly";
/* ② 周数越界：「每周31号」不是「每周一 + 周三」，星期只可能是 1~7 */
if (/(?:每周|每星期|礼拜)\s*(?:[3-9]\d?|\d{3,})\s*[号日]/.test(s)) return "weekly-range";
/* ③ 用户明说了「没规律」：有空就 / 想起来就 / 偶尔 / 看情况…
*这正是「没周期」的正面表达，默认成每天是反着理解。 */
if (/(有空|想起来|偶尔|偶尔才|随便|看情况|有心情|不定时|没固定|不固定|什么时候想)/.test(s) &&
!/(每天|每日|天天|每晚|每早|每晨|每夜|每周|每个?星期|礼拜|每隔|隔天|隔\s*[0-9一二三四五六七八九十]+\s*天|逢)/.test(s)) {
return "vague-cycle";
}
return null;
},
/* 1.2.0 终轮封版 F02/F09（2026-10-29）：判定「这句话里只剩时间词了」。
*两个现场都栽在这上面：
*「20 明天」→ 钱和时间都剥掉后名字剩一个「明天」，账本上写着「明天 ¥20」
*「待办 下周四」→ 事项是空的，却生成一条名叫「下周四」的待办
*判法是一轮轮往下剥时间词，剥到什么都不剩才算——比写一条巨大的白名单正则稳，
*「明早八点」这种「日词+钟点」的组合也能剥干净。 */
isOnlyTimeText: function(s){
var t = String(s || "");
if (!/[0-9a-zA-Z\u4e00-\u9fa5]/.test(t)) return true;
var DAYW = "(?:周|星期|礼拜)[一二三四五六日天]";
var CLOCK = "(?:[0-9零〇一二两三四五六七八九十]{1,3})\\s*(?:[点:：时]\\s*(?:半|[0-9零〇一二两三四五六七八九十]{1,3}\\s*分?)?)";
var DATE = "(?:[0-9零〇一二两三四五六七八九十]{1,3}\\s*月\\s*[0-9零〇一二两三四五六七八九十]{1,3}\\s*[号日]|[0-9零〇一二两三四五六七八九十]{1,3}\\s*[号日])";
var WORD = "(?:大后天|大前天|后日|后天|明日|明天|今日|今天|明早|明晨|明晚|今早|今晨|今午|今晚|昨夜|昨晚|昨早|昨天|前晚|前天|寻日|琴日|听日|"
+ "凌晨|早上|早晨|上午|中午|午间|下午|傍晚|晚上|晚间|夜里|半夜|白天|"
+ "(?:(?:上上|下下|上|下|这|本)\\s*个?)?" + DAYW + "|" + DATE + "|" + CLOCK + "|"
+ "每天|每日|天天|每晚|每早|每晨|每夜|待办|代办|任务|事项|事情|提醒我|提醒|记得|到时候)";
var re = new RegExp(WORD, "g");
var prev;
do {
prev = t;
t = t.replace(re, "");
t = t.replace(/[\s，,。.；;、:：!！?？~～\-－—的]/g, "");
} while (t !== prev);
return !t;
},
/* 1.2.0 真机 V1.1 B-07/B-09（2026-10-30）：待办标题被切坏。
*根因是 extractTime 里「周X」那一段只吃前缀「下」（`(下{0,2})周`），
*于是「上周五 交方案」剩一个孤字「上」、「每周二四 看书」剩「每四」、
*「下周四的代办」剩「的代办」——日期解析是对的，标题被切碎了。
*这里只做**残留清理**（extractTime 已经消费掉的词不会再出现），
*所以对「明天交方案」这类正常句零影响。 */
cleanTodoTitle: function(s){
var t = String(s || "");
/* 循环前缀整段（含「每周一三五」这种多天连写），不能只剥「每周」留一串数字 */
t = t.replace(/每(?:周|星期|礼拜)\s*[一二三四五六日天]+/g, " ");
/* extractTime 先把「周二」摘走了，剩下「每四 看书」这种断头——把「每+星期字」的残段收掉。
限定在句首或分隔符之后，「每人」「每份」这类真词不动。 */
t = t.replace(/(^|[\s，,、。；;])每\s*[一二三四五六日天]+/g, "$1");
t = t.replace(/每(?:隔)?\s*\d{1,3}\s*天/g, " ");
t = t.replace(/每天|每日|天天|每晚|每早|每晨|每夜/g, " ");
/* 周X：上/下/这/本 一起吃掉——这正是「上 交方案」的来处 */
t = t.replace(/(?:上{1,2}|下{1,2}|这|本)?(?:周|星期|礼拜)[一二三四五六日天]/g, " ");
t = t.replace(/大后天|后天|明天|明日|今天|今日|昨天|昨日|昨晚|前天|前晚|今早|今晨|今午|今晚|明早|明晨|明晚|听日|寻日|琴日/g, " ");
/* 类型词：用户把「待办/代办」也念进句子里了（「下周四的代办」） */
t = t.replace(/待办|代办|任务|事项|事情/g, " ");
t = t.replace(/\s+/g, " ").trim();
/* 句首孤字与句尾助词。「上」「下」只在句首单字时才剥，
「上班」「下周」这类真词开头不能被吃掉（所以要求后面紧跟分隔符或已到句尾）。 */
t = t.replace(/^[这本的\s]+/, "");
t = t.replace(/^[上下每](?=[\s，,、。；;]|$)/, "");
return t.trim();
},
/* 待办侧的循环识别。原来只有习惯分支会认周期，于是「每周二四 看书」在待办模式下
*既丢了循环（repeat=null，变成单次待办），标题还被切成「每四 看书」。
*待办本来就有 repeat 结构（tasks 页表单能建每周几），这里只是把话说出来的周期认回来。 */
todoCycleOf: function(s){
var t = String(s || "");
/* 2026-11-01 独立复核 P0（第二处）：m 未声明，与 repeat.js:161 是同一个病。
这条在「带前缀」路径上（待办/记账/习惯），前缀一路 parseCommand → todoCycleOf。
真机严格模式下必抛 ReferenceError，被上层兜成 null，于是「待办 下周一开会」
「待办 交方案」「记账 交方案」在真机上提示成功、实际什么都没存（用户 C1-4）。 */
var m = null;
/* 2026-10-31 主动巡检 B4/B3/B2：与 repeat.parseSentence 同步扩频次词表——
「每周末」「每两/三…周」「每月X号Y号」此前不认，前缀采纳闸（aiparse）
和待办 repeat 认领（本文件 885 行）都会漏。只用于「有没有周期意图」判定，
精确解析仍由 repeat.parseSentence / LocalNLU 负责 */
if (/每个?\s*周末/.test(t)) return { type: "weekly", days: [6, 0] };
/* 周几（含语音混合形态「每周一35」与「每周五18点」钟点回切，与 repeat.js 同口径） */
m = t.match(/每(?:周|星期|礼拜)\s*([一二三四五六日天0-9]{1,7})/);
if (m) {
var MAP = { "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "日": 0, "天": 0, "0": 0, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 0 };
var runC = m[1];
var ckC = runC.match(/([0-9]{1,2})$/);
if (ckC && /^\s*[点:：]/.test(t.slice((m.index || 0) + m[0].length))) {
runC = runC.slice(0, runC.length - ckC[1].length);
}
var days = [], seen = {};
for (var i = 0; i < runC.length; i++) {
var v = MAP[runC[i]];
if (v === undefined || seen[v]) continue;
seen[v] = 1; days.push(v);
}
if (days.length) return { type: "weekly", days: days };
}
if (/每个?\s*[0-9一二两三四五六七八九十]{1,3}\s*个?周(?!末|[一二三四五六日天0-9])/.test(t)) return { type: "interval", hours: 336 };
if (/每个?月(?:的)?\s*[0-9]{1,2}\s*[号日]/.test(t)) return { type: "monthly", day: 1 };
if (/每天|每日|天天/.test(t)) return { type: "daily" };
var iv = t.match(/每(?:隔)?\s*(\d{1,3})\s*天/);
if (iv) {
var n = parseInt(iv[1], 10);
if (n >= 2) return { type: "interval", hours: n * 24 };
}
return null;
},
parseCommand: function(text, now){
now = now || new Date();   /* 调用方可能不传时间（首页 onSend 就是），不兜底会炸在 done() 里 */
var s = String(text || "").trim();
var hit = null;
for(var i = 0; i < this.COMMANDS.length; i++){
if(s.indexOf(this.COMMANDS[i].kw) === 0){ hit = this.COMMANDS[i]; break; }
}
if(!hit) return null;
var rest = s.slice(hit.kw.length).replace(/^[：:，,\s]+/, "").trim();
if(!rest) return null;
/* 2026-10-30 真机 A2 复测失败：parseCommand 是「整句一个事件」的通道，
*原来完全不过空格清洗——localParseMulti 洗过、这条没洗，同一句话两条入口两套口径。
*「记账 打车1 8」从这里出去就是 ¥8。
*只调 glueNumGap（只粘动作词后的数字），**不能**调 squashInnerSpace：
*那个会连汉字间空格一起删，「每周三 交周报」的标题就变成「每周三交周报」（w92 抓到了）。 */
if (this.glueNumGap) rest = this.glueNumGap(rest);
var ev = this.localParse(rest, now);
if(!ev) return null;
ev.raw = s;
ev.forced = hit.type;
if(hit.type === "habit"){
/* 1.2.0 终轮封版 F12/F31：周期不可用就不建——下游会默认 daily，
那是把「没听懂」包装成「每天」。拒绝的事由交给 aiparse 出提示语。 */
if (this.cycleBlockOf(rest)) return null;
/* 「30天」「三十天」都认；天数是目标天数，不是习惯名的一部分 */
var m = rest.match(/(\d{1,4})\s*天/);
if(m) ev.goal = parseInt(m[1], 10);
/* 1.2.0 审计 B06/B07（2026-10-29）：
*原来只剥「每天/每周/坚持」，于是「每周三跑步」剥成「三跑步」且 weekly 规则丢失，
*「每天晚上22点泡脚」名字里带着时间。
*习惯名与周期有专职解析器（habitslib.parseHabitText），直接复用，不在这里再写一套。
*延迟 require：habitslib → store，顶部 require 会成环。 */
var parsed = null;
try { parsed = require("./habitslib.js").parseHabitText(rest); } catch(e){ parsed = null; }
var name = (parsed && parsed.name ? String(parsed.name).trim() : "")
|| rest.replace(/(\d{1,4})\s*天/g, "")
.replace(/^(每天|每日|天天|每晚|每早|每晨|每夜|每周|坚持|打卡)/, "")
.replace(/^[的\s，,。]+|[的\s，,。]+$/g, "")
.trim();
/* 1.2.0 终轮封版 F15（2026-10-29）：「习惯 每天晚上买牛奶10」——
*10 是这句话里的金额，不是习惯名的一部分。习惯记的是「做没做」，
*名字里带钱数，列表里就成了一个叫「买牛奶10」的习惯。
*只剥**句尾那个等于金额的数字**，「喝水 30天」的 30 是天数（已转 goal），不碰。 */
var amtTxt = (ev.amount === null || ev.amount === undefined) ? "" : String(parseFloat(ev.amount));
if (amtTxt) {
name = name.replace(new RegExp("\\s*" + amtTxt.replace(/\./g, "\\.") + "\\s*$"), "").trim();
}
ev.type = "habit";
ev.category = name || rest;
ev.text = ev.category;
/* 周期规则：weekly → repeat.weekly；隔N天 → interval 小时数；每天 → daily。
名字里不带规则，规则只放 repeat，热力图与连击才有一致的判据。 */
var pr = (parsed && parsed.rule) || null;
if (pr && pr.type === "weekly" && pr.days && pr.days.length) {
ev.repeat = { type: "weekly", days: pr.days.slice() };
} else if (pr && pr.type === "every" && pr.n >= 2) {
ev.repeat = { type: "interval", hours: pr.n * 24 };
} else {
ev.repeat = { type: "daily" };
}
if (parsed && parsed.note) ev.note = parsed.note;
/* 习惯不是待办：due/dueTs 对它没有意义，留着会让「今日要事」误收 */
ev.due = ""; ev.dueTs = null;
ev.done = undefined;
/* 同上：习惯没有金额语义。金额与收支标签一律清掉，否则「今日要事」旁边
会挂着一个 ¥10，账本口径也会被这条记录污染。 */
ev.amount = null;
if (ev.tags && ev.tags.length) {
ev.tags = ev.tags.filter(function (t) { return t !== "支出" && t !== "收入" && t !== "涉及金额"; });
}
ev.tags = ev.tags || [];
if(ev.tags.indexOf("打卡") < 0) ev.tags.push("打卡");
return ev;
}
if(hit.type === "expense"){
/* 1.2.0（用户 10-29）：首页默认类型就是「记账」，这句话几乎每句都会走这里。
*「记账」= 记一笔账（收或支），不等于「记成支出」——「工资5000」「报销300」
*本地已经判成收入，强行改成支出就是把进账记成花销，且用户很难发现。
*判成收入的原样保留（金额/分类都已经算好）。 */
if(ev.type === "income"){ ev.forced = "income"; return ev; }
/* 明说「记账」但没写金额：记成钱会变成 0 元账，不如老实降为笔记 */
ev.type = (ev.amount !== null && ev.amount !== undefined) ? "expense" : "note";
/* 1.2.0 审计 B08（2026-10-29）：「记账 明天买水果20元」原来 date 落今天、
*还带着 due="明天" 这个账目不该有的字段。既然用户说了明天，就记到明天；
*due/dueTs 是待办的概念，账目一律清掉。 */
if (ev.type === "expense" && ev.dueTs) {
var dt = new Date(ev.dueTs);
if (isFinite(dt.getTime())) {
var dayTs = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(),
now.getHours(), now.getMinutes(), 0, 0).getTime();
if (dayTs > ev.ts) {
ev.ts = dayTs;
ev.date = dt.getFullYear() + "-" + this.pad(dt.getMonth() + 1) + "-" + this.pad(dt.getDate());
ev.tags = ev.tags || [];
if (ev.tags.indexOf("计划") < 0) ev.tags.push("计划");
}
}
}
ev.due = ""; ev.dueTs = null;
/* 从 todo 改判成账目时，名字里可能还带着金额与「明天报销」这类尾巴 */
if (ev.type === "expense" || ev.type === "income") this.scrubLedgerName(ev, rest);
/* 最后一层兜底（1.2.0 二次回归 BUG-01）：连原句都剥不出名字时，别把「，」写进账本。
餐次优先，其次沿用已判出的分类，最差退回「支出/收入」——总比一个标点强。 */
/* 1.2.0 终轮封版 F02（2026-10-29）：「20 明天」剥完金额与时间只剩一个「明天」，
账本上写着「明天 ¥20」。只剩时间词和只剩标点一样，都算没名字。 */
if (!ev.text || !/[0-9a-zA-Z\u4e00-\u9fa5]/.test(ev.text) || this.isOnlyTimeText(ev.text)) {
ev.text = (ev.type === "expense" ? this.mealCategory(rest) : "") || ev.category
|| (ev.type === "income" ? "收入" : "支出");
}
return ev;
}
ev.type = "todo";
/* 1.2.0 真机 V1.1 B-07/B-09：先收掉标题里的残留（「上 交方案」「每四 看书」「的代办」） */
ev.text = this.cleanTodoTitle(ev.text);
/* 1.2.0 真机 V1.1 B-09 后半：待办模式说「每周二四 看书」，循环语义连同标题一起丢了。
*待办本来支持 repeat（表单可建每周几），这里把说出来的周期认回来。 */
if (!ev.repeat) {
var cyc = this.todoCycleOf(rest);
if (cyc) { ev.repeat = cyc; ev.due = ""; ev.dueTs = null; }
}
/* 1.2.0 终轮封版 F09（2026-10-29）：「待办 下周四」剥完时间什么都没剩，
*却照样生成一条名叫「下周四」的待办——用户明天在清单里看到四个字，
*想不起自己要干什么。事项为空（或事项就是那个时间词）就不该有这条待办。
*提示语由 aiparse 出（这里只说「不建」）。 */
if (!ev.text || this.isOnlyTimeText(ev.text)
|| (ev.due && String(ev.text).trim() === String(ev.due).trim())) {
return null;
}
/* 1.2.0 审计 B09（2026-10-29）：「待办 奶茶13」改判成待办后还带着账目分类（餐饮）
*和「支出」标签——类型改了字段没跟着收敛。金额本身留着（「买书50」有用），
*账目分类与收支标签清掉。 */
ev.category = "";
if (ev.tags && ev.tags.length) {
ev.tags = ev.tags.filter(function (t) { return t !== "支出" && t !== "收入"; });
}
if(ev.done === undefined) ev.done = false;
return ev;
},
localParse: function(text, now){
var s = text;
/* 0. 显式前缀：「待办：」「支出：」「收入：」等强制归类（用户反馈） */
var forced = this.detectPrefix(text);
if(forced) return this.forcedParse(forced, now);
var ev = { type: "note", raw: text, text: "", amount: null, category: "", due: "", dueTs: null, tags: [] };
/* 1.1.2 体检：「5块钱一斤买了3斤苹果」原来被切成两条——一笔 5 元（名字还是「支出」）+ 一条待办。
*单价×数量是明确的算术，本地能直接算出来，不该丢给切分逻辑瞎猜。 */
var up = this.unitPriceOf(s);
if (up) {
ev.type = "expense";
ev.amount = up.amount;
ev.text = up.name || "支出";
ev.category = this.mealCategory(up.name) || this.guessCategory(up.name + " " + s);
ev.tags.push("支出");
return this.applyPastDate(this.done(ev, now), s, now);
}
var m = this.moneyMatch(s);
var hasAmount = !!m;
/* W19-R 修正 N3：0 元不入账——零金额事件由上层（parse/localnlu）过滤，见 zero 检查 */
/* 版本 E（F2，修 D2）：「二手」从无条件词表移除——须与收入动词共现（卖/出/转/回/收/变卖）
且无支出动词（买/购/花/付/充/订）才算收入；「买了个二手书桌200」应支出、「二手书卖了40」仍收入 */
/* W19-R 修正 H3 + W19-R2 修正 R2/R3：裸「卖」要求前一字符非「外/当」（外卖/卖当劳≠卖出）
*且「卖」后非「场/相」（卖场/卖相）；收入词补退款动词形态（退了/退还/退货/退给）——
*不用 lookbehind（老基础库 JS 引擎不支持会整文件炸） */
var income = /^[+＋]/.test(s) || /(工资|收入|红包|零花钱|退款|奖金|报销|到账|收益|利息|回款|收款|卖出|闲鱼|兼职|家教|稿费|奖学金|提成|分红|压岁钱|(?:^|[^外当])卖(?![场相当])了?|转卖|出手|回收|变现|年终奖|绩效|补贴|还我|归还|借我的|(?:同事|朋友|同学|老板|领导|室友|人家|他|她|哥|姐)借(?:给)?我|借给我|收回|提现|退(?:了|掉|回|给)|退还|退货|中奖|中了|彩票中|抽中|收到.{0,4}(?:还款|还的|转账|汇款|货款))/.test(s) || (/二手/.test(s) && /(卖|出|转|回|收|变卖)/.test(s) && !/(买|购|花|付|充|订)/.test(s));
/* 1.1.2 体检：「花呗还款500」「信用卡还款2000」「房贷还款3500」全被判成**收入**。
*根因是收入词表里有裸「还款」——而「还款」在中文里几乎总是自己往外掏钱。
*只有「收到还款」「收回还款」才是进账，其余一律按支出走。 */
if (income && /(还款|还了|还清|偿还|还贷)/.test(s) && !/收到.{0,4}(?:还款|还的)|收回.{0,4}还款/.test(s)) income = false;
/* 1.1.2 体检第三轮：「同事借我200」是我进账，「我借给同事200」是我往外掏——
方向看「借给」；只有「借给我」算进账，其余「借给」一律支出。 */
if (income && /借给/.test(s) && !/借给我/.test(s)) income = false;
/* 1.2.0 终轮封版 F05b（2026-10-29）：「赔我50」被判成支出「赔 ¥50」。
*赔/补偿和「借」一样，方向看**谁给谁**：「赔我 / 赔给 / 补偿我 / 保险赔」是钱进我口袋，
*「我赔 / 赔了 / 扣我 / 罚我」是往外掏。原词表里只有「退」「还我」，赔字一律按支出走。
*负向断言先判「我赔」，否则「我赔了50」会被这条捡成收入。 */
if (!income && /(?:赔|补偿|赔付|退款给|补给我)我/.test(s) && !/我(?:赔|补偿)/.test(s)) income = true;
if (!income && /保险(?:公司)?赔/.test(s) && !/我赔/.test(s)) income = true;
/* 1.2.0 审计 B01（2026-10-29）：「记账 晚饭 28.5 明天报销」被判成 income 28.5——
*一笔晚饭在账本里变进账，月度支出少 28.5、收入多 28.5，统计双错。
*「报销」在中文里更常是「这笔钱回头报销」的**垫付说明**，不是当期进账。
*判据用位置而不是词表：报销前面已经出现过数字（金额）或消费/餐次语义，
*说明它是在解释上一笔，按支出走。「报销300」「收到报销500」句首无金额，仍算收入。 */
if (income && /报销/.test(s)) {
var rIdx = s.indexOf("报销");
var before = rIdx > 0 ? s.slice(0, rIdx) : "";
/* 2026-11-02 第七轮：「10月1日 报销 4,584」被判成支出——下面那条判「报销前面有没有
*数字」，而补记日期本身就是数字。它本来防的是「晚饭 28.5 明天报销」（锚点是**金额**），
*所以先把日期形状从 before 里摘掉再判。只动这一条判据。 */
before = before
.replace(/\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*[日号]?/g, " ")
.replace(/\d{1,2}\s*月\s*\d{1,2}\s*[日号]?/g, " ")
.replace(/\d{1,2}\s*月(?:初|底|中|份)?/g, " ")
/* 分隔符只认横线/斜线：小数点不能碰，「晚饭 28.5 明天报销」的 28.5 是要判垫付的那个钱 */
.replace(/\d{1,2}\s*[-/]\s*\d{1,2}(?!\d)/g, " ")
.replace(/(?:今天|今日|昨天|昨日|前天|大前天|上周|本周|这周|下周|上个月|下个月|这个月)/g, " ");
var afterRep = s.slice(rIdx + 2);
var SPEND_CTX = /(饭|餐|吃|喝|打车|地铁|公交|买|购|花|付|住|房租|交通|车费|机票|火车|酒店|医药|挂号|加油|充电|话费|水费|电费|燃气)/;
if (/\d/.test(before) || SPEND_CTX.test(before)) income = false;
/* 1.2.0 真机 V1.1 E05（2026-10-30）：「报销打车25」被判成收入 ¥25。
*根因是上面这条判据只看「报销」**前面**，句首的报销 before 为空，永远拿不到上下文。
*补一条看**后面**的：后面紧跟数字 = 报销款到账（「报销300」「报销500」仍是收入）；
*后面先出现消费名再跟数字 = 用户在记垫付（「报销打车25」= 打车 25，回头报销）→ 支出。
*只加这一种形状，其余一律不动，避免把「公司报销500」这类真进账带偏。 */
else if (!before && !/^\s*[¥￥]?\d/.test(afterRep) && SPEND_CTX.test(afterRep)) income = false;
}
if (income && /(微信|QQ)?红包/.test(s)) {
/* W19-R3 修正 P0-4（二次收紧）：红包方向三态——
老板/领导/公司/收 到的 = income；我发/给某人 = expense；用例双例分治 */
var hasRecvCtx = /(老板|领导|公司|收到|领了?|抢了?|收)/.test(s);
var hasGiveCtx = /(发|给)(?:了|个)?(?:一个)?(?:微信|QQ)?红包|红包.{0,8}给(?:同事|朋友|他|她|大家|同学|群里)/.test(s);
if (!hasRecvCtx && hasGiveCtx) income = false;
if (hasRecvCtx && !hasGiveCtx) income = true;
}
/* W19-R3 修正 P0-5：X奖变体（季度奖/月奖/全勤奖/项目奖/销售奖）+ 发/拿/领 动词 → 收入（「发了季度奖3000」此前误判 expense） */
if (!income && /(?:季度|月度|全勤|项目|销售|年终|年度)(?:奖|奖金)/.test(s) && /(发|拿了?|领|得到|获得|到账)/.test(s)) income = true;
var pastMoney = this.isPastMoney(s);
/* W-3（真机反馈）：带过去日期的句子（「10月3号晚餐补20块」）禁止走未来规划——
hasPlanIntent 的「晚餐+金额」规则曾把它误判成待办，补记必须优先 */
var pastDateHit = !!this.pastDateOf(s, now);
/* 规划意图（打算/计划…）或未来时间词 → 待办；过去式消费句不算未来规划。
*W19-R3 修正 P0-3：今天/过去 + 金额 = 记账优先——「今天早上买早餐12」「上周五聚餐320」
*此前被 todo 分支抢先，钱不进账本；明天/未来的带金额计划仍归待办（「明天买书50」语义不变） */
var future = !income && !pastMoney && !pastDateHit && (this.hasFutureTime(s, now) || this.hasPlanIntent(s));
var cantonesePast = /食[咗左]/.test(s);   /* W19-R6 P2：粤语「食咗」=吃了，过去消费 */
var todayCtx = /(?:今天|今日|今早|今午|今晚|刚才)/.test(s);
if (future && cantonesePast) future = false;
if (future && hasAmount && !income && (pastMoney || pastDateHit || todayCtx)) {
future = false;
}
/* 1. 未来规划 → 待办（涉及金额也归待办，如「明天买书 50」） */
if(future){
var ti = this.extractTime(s, now);
ev.type = "todo";
ev.text = this.stripMeta(ti.text
.replace(/^(打算|计划|准备|想要|想去|安排)[，,\s]*/, "")
.replace(/\d+(?:\.\d+)?\s*(?:块|元)钱?的?/g, "")
.replace(/[¥￥]/g, "")
/* v1.0.1-g（批4a 待办文本）：「明天交房租2000」——无单位的裸金额也是金额，待办名不该带钱数。
只剥「三位以上且后面是句尾/标点」（12306 这类编号留在句中的不碰）+ 句尾任意位数 */
.replace(/\d{3,}(?:\.\d+)?(?=\s*$|[，,。；;！!？?])/g, "")
.replace(/\s*\d+(?:\.\d+)?\s*$/g, "")
.trim());
/* 1.1.1-N6：清洗后为空时旧实现回落整句，于是「明天晚饭30块」的待办名把
*日期和金额都抄了回来（看着像已经记了账）。改为回落到餐次名，再退回原句。 */
ev.text = ev.text || this.mealCategory(s) || s;
ev.due = ti.label;
ev.dueTs = ti.ts;
ev.category = this.mealCategory(s);   /* 餐饮计划标上午餐/晚餐等 */
if(ti.hit) ev.tags.push("有时间");
if(hasAmount){ ev.amount = parseFloat(m[1]); ev.tags.push("涉及金额"); }
return this.done(ev, now);
}
/* 2. 有金额 → 记账（支出/收入） */
if(hasAmount){
ev.type = income ? "income" : "expense";
ev.amount = parseFloat(m[1]);
/* W-bugfix v1.0.1-e（自查专项 P3）：收入侧文本对齐消费侧——变卖动词剥除（「卖了个旧手机500」→「旧手机」）；
只剥「卖/收了」系，「收入」的「收」负向保护；「卖了两箱苹果」箱不在量词集 → 数量词保留语义 */
var note = income ? this.cleanIncomeText(s, m[0])
: this.cleanExpenseText(s);
ev.text = note || (income ? "收入" : "支出");
this.scrubLedgerName(ev, s);
/* 餐饮优先按时间段归类：早上→早餐、中午→午餐、晚上→晚餐 */
ev.category = income ? this.incomeCategory(s)
: (this.mealCategory(s) || this.guessCategory(note + " " + s));
ev.tags.push(income ? "收入" : "支出");
/* 1.2.0 真机 V1.1 B-04（2026-10-30）：命中「报销」的记录原来只是方向判对了，
*标签里什么都没有，用户在账本里筛不出「哪些能报销」。
*垫付口径（「晚饭28.5 明天报销」）也打这个标——那笔钱确实等着报。
*只加标签，不动金额与方向。 */
if (/报销/.test(s) && ev.tags.indexOf("报销") < 0) ev.tags.push("报销");
return this.applyPastDate(this.done(ev, now), s, now);
}
/* 3. 习惯打卡（取最长匹配词作为分类，泛词「打卡」仅兜底）。
*W19-R2 修正 R10：匹配前剥「数词+量词」（每天喝8杯水 → 喝水）——否则数字夹心导致 habit 丢失
*2026-10-25 体检：补两类词形——
*① 「跑了5公里」这类动词完成式：跑[了完] → 跑步、游了泳 → 游泳
*② 习惯句也要走 applyPastDate：「昨天跑步」此前被记到今天，热力图会错一格 */
var habitSource = s.replace(/跑[了完]/g, "跑步").replace(/游了泳/g, "游泳")
.replace(/[0-9零一二两三四五六七八九十]+\s*(?:杯|个|只|条|遍|次|斤|克|公里|里|页|盒|瓶|包|颗|片|滴|桶|罐|枚|听|提|沓|双|副|部|台|份|套|位|名|章|期|集|轮|局|场|波|年|周|天|月|日|号|点|时|分|秒|折|成)/g, "");
var habitWord = "";
/* 个人词库（2026-10-25）：用户连着两次纠正成"习惯"的词，和内置词表同等对待。
内置词优先（长度相同时取先出现的），避免学习词把「跑步」这类标准词挤掉。 */
var habitCands = this.HABIT_WORDS;
try {
var learned = require("./nlulearn.js").words();
if (learned && learned.length) habitCands = this.HABIT_WORDS.concat(learned);
} catch (e) { /* 取不到就当没有个人词库，不影响通用解析 */ }
for(var i=0;i<habitCands.length;i++){
var w = habitCands[i];
if(habitSource.indexOf(w)>=0 && w.length > habitWord.length) habitWord = w;
}
if(habitWord){
/* 2026-10-25 边界：**有具体钟点、又没写「每天/每周」的，按待办处理**。
「睡觉」→ 习惯；「晚上12点睡觉」→ 今晚的计划，应该进待办。
否则加进词表后，凡是带点的句子都会被习惯吞掉。 */
var hasClock = /\d{1,2}\s*[点:：]\s*\d{0,2}/.test(s)
|| /(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)?\s*[一二三四五六七八九十]{1,2}\s*点/.test(s);
/* 盲区①（2026-10-31 登记）：hasCycle 补「每晚/每夜/每早/每晨」——
「每晚12点睡觉」原来 hasCycle=false + hasClock=true → 被当成今晚的待办；
「每天晚上12点睡觉」却落 habit，同一句话两种走向。与 habitslib/parseCommand
的周期词表对齐（repeat.js 入口本就等价改写 每晚→每天晚上）。 */
var hasCycle = /每天|每日|天天|每晚|每夜|每早|每晨|每周|每个?星期|每隔|逢|工作日/.test(s);
if(!(hasClock && !hasCycle)){
ev.type = "habit";
ev.text = s;
ev.category = habitWord === "打卡" ? "" : habitWord;
ev.tags.push("打卡");
/* 2026-10-31 深度用例：与上方 keyword 分支 779 行同口径——习惯不是待办，
due/dueTs 清空。否则「每天早上7点跑步」在早上10点说，dueTs 排到今天
已过去的 07:00（提醒永不响），还会被「今日要事」误收。 */
ev.due = ""; ev.dueTs = null;
/* 时长/数量抽进备注（2026-10-25）：习惯名只留动作本身，
「跑步30分钟」「喝水8杯」的次数不该混进名字，但也不该丢掉。 */
var qty = String(s).match(/(\d+(?:\.\d+)?)\s*(秒|分钟|个小时|小时|公里|千米|米|杯|个|页|次|组|遍|步)/);
if(qty) ev.note = qty[0].replace(/\s+/g, "");
return this.applyPastDate(this.done(ev, now), s, now);
}
}
/* 4. 规划动词 → 待办（无具体时间） */
if(this.looksLikeTodo(s)){
ev.type = "todo";
ev.text = this.stripMeta(s) || s;
/* W19-R2 修正 D3：任务动词分支补钟点抽取——「下午三点开会」此前 due 空且
*本地 confident:true 不转 AI（静默做错比转 AI 失败更危险） */
var ti4 = this.extractTime(s, now);
if(ti4.hit){
ev.due = ti4.label;
ev.dueTs = ti4.ts;
if(ti4.text && this.stripMeta(ti4.text)) ev.text = this.stripMeta(ti4.text);
}
return this.done(ev, now);
}
/* 5. 兜底：普通笔记 */
ev.type = "note";
ev.text = s;
return this.done(ev, now);
},
/* 账目名字清洗（1.2.0 审计 B01 配套）：账单名字里不该有金额和垫付说明。
*「晚饭 28.5 明天报销」→ text「晚饭」、note「明天报销」。
*⚠️ 只剥**这一笔的金额**——「32欧姆耳机200」里的 32 是规格，
*一律去数字会变成「欧姆耳机」（w20b 那 12 条断言当场红）。 */
scrubLedgerName: function(ev, src){
if (!ev) return ev;
var t = String(ev.text || "");
var amt = ev.amount;
if (amt !== null && amt !== undefined && isFinite(parseFloat(amt))) {
var a = String(parseFloat(amt));
var reAmt = new RegExp("(^|[^0-9.])" + a.replace(/\./g, "\\.") + "(?![0-9])", "g");
t = t.replace(reAmt, "$1").replace(/\s{2,}/g, " ").trim();
/* 1.2.0 终轮封版 F04b（2026-10-29）：「奶茶15r」剥掉 15 之后剩「奶茶r」。
*英文首字母单位（r=元 / k=千 / w=万）是**金额单位**，不是商品名的一部分，
*金额已经剥走了，这个尾巴也该走。只在金额确实剥掉后收，且只收句尾，
*「4K电视」「256G」这类规格（字母在词中间/后面还有字）不受影响。 */
t = t.replace(/(?:rmb|yuan|kuai|块钱|元钱)$/i, "").replace(/[rRkW]$/, "").trim();
}
/* 「报销」只在支出侧是垫付说明；收入侧它本身就是款项名（「报销300」） */
var repM = ev.type === "expense" ? t.match(/(?:明天|后天|下周|下个?月|回头|改天|到时候|之后)?\s*报销/) : null;
if (repM) {
ev.note = (ev.note ? ev.note + "；" : "") + repM[0].replace(/\s+/g, "").trim();
t = t.replace(repM[0], "").trim();
}
/* 1.2.0 二次回归 BUG-01（2026-10-29）：「晚饭28.5，明天报销」剥完只剩一个「，」。
*判「剥空了」不能只判 `!t`——中文里剥掉「28.5 / 明天报销」之后常常剩一个分隔符，
*于是兜底没触发，账单名就成了「，」。这里改成「不含任何字母数字汉字」都算空。 */
if (!t || !/[0-9a-zA-Z\u4e00-\u9fa5]/.test(t)) {
/* 剥空了就退回原句里的消费名（「晚饭 28.5 明天报销」→「晚饭」） */
t = String(src || "")
.replace(/\d+(?:\.\d+)?/g, "")
.replace(/[¥￥]|块钱|元钱|元|块/g, "")
.replace(/(?:明天|后天|下周|下个?月|回头|改天|到时候|之后)?\s*报销/g, "")
.replace(/\s{2,}/g, " ")
/* 兜底本身也会留标点（「晚饭，」），一起收干净，否则下一轮又变成名字 */
.replace(/^[\s，,。.；;、:：!！?？]+|[\s，,。.；;、:：!！?？]+$/g, "")
.trim();
}
/* 首尾标点统一收干净（1.2.0 二次回归）：「打车15,报销」剥掉「报销」后留了个逗号在末尾，
*「打车,」这种名字在账单里看着像没写完。只清首尾，句中分隔符不动。
*1.2.0 深度穿透 S03（2026-10-29）：「退款-50」剥掉金额后剩「退款-」，
*那个减号是「支出转收入」的方向符号，不该留在名字里，一起收掉。 */
t = t.replace(/^[\s，,。.；;、:：!！?？\-－—]+|[\s，,。.；;、:：!！?？\-－—]+$/g, "").trim();
/* 1.2.0 真机 V1.1 A-06 后半（2026-10-30）：中文输入法会把词拆开上屏，
*「奶 茶」带着一个空格进了账本，而「买 菜」却正常——同一个句子里两种结果，
*因为上面的 \s{2,} 只收连续空格，单词间的单空格留了下来。
*只在**两个汉字之间**收空格：英文/数字之间的空格有含义（「iPhone 15」「KFC 套餐」），
*汉字之间的空格没有。 */
t = t.replace(/([\u4e00-\u9fa5]) +(?=[\u4e00-\u9fa5])/g, "$1").trim();
if (t) ev.text = t;
return ev;
},
done: function(ev, now){
/* 1.1.2：记账类分类在出口统一收口（见 normalizeCat 注释） */
if (ev && (ev.type === "expense" || ev.type === "income")) ev.category = normalizeCat(ev.category, ev.text || ev.raw);
ev.id = "ev_" + now.getTime() + "_" + (_pSeq = (_pSeq + 1) % 1000000);
ev.ts = now.getTime();
ev.date = now.getFullYear() + "-" + this.pad(now.getMonth()+1) + "-" + this.pad(now.getDate());
ev.done = ev.type==="todo" ? false : undefined;
return ev;
},
/* 显式前缀的强制归类（「支出：」「收入：」「待办：」「笔记：」） */
forcedParse: function(forced, now){
var s = forced.rest;
var ev = { type: forced.type, raw: text0(forced, s), text: "", amount: null, category: "", due: "", dueTs: null, tags: [] };
function text0(f, rest){ return f.prefix + (rest ? "：" + rest : ""); }
if(forced.type === "todo"){
var ti = this.extractTime(s, now);
ev.text = this.stripMeta(ti.text) || s;
ev.due = ti.label;
ev.dueTs = ti.ts;
ev.category = this.mealCategory(s);
if(ti.hit) ev.tags.push("有时间");
var m = this.moneyMatch(s);
if(m){ ev.amount = parseFloat(m[1]); ev.tags.push("涉及金额"); }
return this.done(ev, now);
}
if(forced.type === "note"){
ev.text = s;
return this.done(ev, now);
}
/* expense / income：有金额走记账清洗，没金额也收下（留待流水里补） */
var m2 = this.moneyMatch(s);
if(m2){
ev.amount = parseFloat(m2[1]);
var note = forced.type === "income"
? s.replace(/^[+＋]/,"").replace(m2[0],"").replace(/[¥￥]|块钱|元(?!钱)|块(?!钱)/g,"").trim()
: this.cleanExpenseText(s);
ev.text = note || (forced.type === "income" ? "收入" : "支出");
ev.category = forced.type === "income"
? this.incomeCategory(s)
: (this.mealCategory(s) || this.guessCategory(note + " " + s));
ev.tags.push(forced.type === "income" ? "收入" : "支出");
} else {
ev.text = s;
ev.tags.push("待补金额");
}
return this.applyPastDate(this.done(ev, now), s, now);
},
isPastMoney: function(s){
if(/[¥￥]/.test(s)) return true;
for(var i=0;i<this.PAST_MONEY_WORDS.length;i++){
if(s.indexOf(this.PAST_MONEY_WORDS[i])>=0) return true;
}
return false;
},
/* 规划意图：打算/计划类动词，或「明确要吃」的餐饮计划。旧规则「(晚上|晚饭|晚餐|宵夜)+金额」
*把刚吃完的「晚餐15块3」也判成计划、记进今日待办并补 19:00（真机 10-26 反馈）。现在只认
*未发生语气（要吃/去吃/想吃/准备吃）：「晚上打算吃火锅200块」→ 待办；
*「晚餐15块3」「晚饭30块」→ 记账；「明天晚饭30块」→ 待办（靠 hasFutureTime）。 */
hasPlanIntent: function(s){
for(var i=0;i<this.PLAN_WORDS.length;i++){
if(s.indexOf(this.PLAN_WORDS[i])>=0) return true;
}
if(/(?:晚上|晚饭|晚餐|宵夜|午饭|午餐|早饭|早餐)[^，,。；;]{0,8}(?:要吃|去吃|想吃|准备吃|要去吃|出去吃)/.test(s)
&& /(\d+(?:\.\d+)?)\s*(?:块|元)/.test(s)) return true;
/* 「晚上吃30块的炒牛肉」：金额带「的」当定语（在描述吃什么），仍算计划；
*「晚上吃饭30块」金额独立（在结算这顿花了多少），归记账 */
if(/(?:晚上|晚饭|晚餐|宵夜|午饭|午餐)[^，,。；;]{0,4}吃[^，,。；;]{0,8}\d+(?:\.\d+)?\s*(?:块|元)的/.test(s)) return true;
return false;
},
/* 餐饮时段归类：早餐/午餐/晚餐（无命中返回空串） */
mealCategory: function(s){
if(/(早餐|早饭|早点|早上|早晨)/.test(s)) return "早餐";
if(/(午餐|午饭|中午|午间)/.test(s)) return "午餐";
if(/(晚餐|晚饭|宵夜|晚上|晚间)/.test(s)) return "晚餐";
return "";
},
/* 1.1.2 体检第三轮：收入侧文本清洗独立成方法。
*原来是一行超长链式 replace，改不动也看不清；体检发现「工资5号发8000」把日期和动词都留在名字里
*（「工资5号发」），「退了20块」洗干净只剩一个「退」字。 */
cleanIncomeText: function(s, amountStr){
var t = String(s || "").replace(/^[+＋]/, "");
if (amountStr) t = t.replace(amountStr, "");
/* 1.2.0 深度穿透 S76b（2026-10-29）：加号和减号一样是**金额的正负号**，不是款项名。
「工资+5000」剥掉金额后剩「工资+」，账单上就挂着一个加号。首尾一起收，
句中不动（「A+B」这类名字里真有加号的保留）。 */
t = t.replace(/^[\s+＋]+|[\s+＋]+$/g, "");
t = t.replace(/[¥￥]|块钱|元(?!钱)|块(?!钱)/g, "");
t = t.replace(/(?:支付宝|微信支付|云闪付)/g, "");
t = t.replace(/\d{1,2}\s*月\s*\d{1,2}\s*[号日]?/g, "");
t = t.replace(/\d{1,2}\s*[号日]/g, "");
t = t.replace(/^我(?!们)/, "");
t = t.replace(/^卖(?:了个|了|出个|出)?(?![收])/, "");
t = t.replace(/^收了个|收了(?=红包|退款|工资|奖金)/, "");
t = t.replace(/(?:到账|入账|已到账|已入账)$/, "");
/* 句首/句尾的「发工资」「工资到账」类动词剥除；「发票/开发/发布」不当动词 */
t = t.replace(/^(?:发|开|领|打了?)(?!票|展|布)/, "");
t = t.replace(/(?:发|开|到|进)$/, "");
t = t.replace(/(?:了|啦|咯)$/, "");
t = t.trim();
/* 只剩一个字时按语义补全（「退了20」→「退款」），否则账单上是看不懂的「退」「卖」 */
if (t.length <= 1) {
if (/退/.test(s)) t = "退款";
else if (/卖/.test(s)) t = "卖出";
}
/* F05b 配套：「赔我50」剥完金额剩「赔我」，账本上是个半截词。
赔偿类剥空了就统一叫「赔款」（补偿我的算「补偿款」）。 */
if (/^(?:他|她|对方|人家|公司|保险(?:公司)?|商家)?\s*(?:赔|赔偿|赔付)(?:偿|付)?我?$/.test(t)) t = "赔款";
else if (/^(?:他|她|对方|人家|公司|单位)?\s*补偿我?$/.test(t)) t = "补偿款";
return t;
},
/* 清洗消费描述：去掉金额、时段词、动词，只留「买了什么」 */
cleanExpenseText: function(s){
var t = String(s);
t = t.replace(/^[+＋]/, "");
/* 1.1.2 体检第三轮（用户：「你之前说没问题，但我输入还是有问题」）：
「支付宝买水果35」被下面的 `支付了?` 剥成「宝买水果」——支付渠道不是账目名，
先把渠道（连同紧跟的支付动词）整段摘掉再走常规清洗。
只收真正的渠道名，不收「花呗/信用卡/白条」——那三个是账目本身（「花呗还款」要留着）。 */
/* 1.1.2 体检第四轮：「午饭1e5」的「1e」会留在名字里、「午饭-30」留个负号——
两样都不是账目名。科学计数法整体摘掉，负号连带摘掉（金额本身按正数记）。 */
t = t.replace(/\d+(?:\.\d+)?e\d+/gi, "");
t = t.replace(/^[-－—]\s*/, "");
t = t.replace(/^(?:用|通过|走|刷)?\s*(?:支付宝|微信支付|云闪付|银联)\s*(?:支付|付款|付|扫码|转账|买|充|缴)?\s*/, "");
t = t.replace(/(?:支付宝|微信支付|云闪付)/g, "");
/* 1.1.2 体检第三轮：「超市买了牛奶面包鸡蛋一共58」洗成「超市买了牛奶面包鸡蛋」——
地点词 + 买了 是场景前缀，不是账目名（地点本身另有分类词兜）。 */
t = t.replace(/(?:在)?(?:超市|商店|便利店|菜市场|商场|网上|店里|楼下|食堂)\s*买了?/g, "");
/* 1.1.2 体检第四轮：「微信付午饭28」「现金买菜35」「银行卡扣了房贷3500」「刷信用卡买衣服399」
账目名带着支付方式和动作。只在后面紧跟消费动词时摘，所以「花呗还款」「信用卡还款」不受影响。 */
t = t.replace(/^(?:用|刷|拿|走|通过)?\s*(?:微信|支付宝|现金|银行卡|储蓄卡|信用卡|花呗|白条|云闪付|刷卡)\s*(?!\s*[¥￥]?\d)(?:(?:付|支付|付款|扣|刷|扫码|转账|充|交|缴|花了?)\s*(?:了)?)?\s*/, "");
/* W-3（真机反馈）：完整日期先整体剥（「10月28号」），再兜底剥残留骨架「月号/月日」——
否则裸数字清洗会把 10/28 吃掉留下「月号早餐」这种残文本 */
t = t.replace(/\d{1,2}\s*月\s*\d{1,2}\s*[号日]?/g, "");
t = t.replace(/月\s*[号日]/g, "");
t = t.replace(/\d+(?:\.\d+)?\s*(?:块|元)钱?的?/g, "");  /* 5块钱的 / 20块 */
/* 1.1.2 体检第三轮：句中的「花了/付了/交了」也要摘——「看病花了300挂了专家号」
原来清洗成「看病花了挂了专家号」。这些都是带「了」的完成式，不会是商品名的一部分。 */
t = t.replace(/(?:花了|付了|支付了|交了|缴了)/g, "");
/* 1.1.2 体检（用户「输入还是有那么多问题」）：钱数后面常跟着消费动词，
「买菜花了47」剥掉金额后剩「买菜花了」，下面句首动词一剥就变「菜花」。
先把句尾的消费动词整段剥掉，句首的「买」才有机会被后面的保护规则留住。 */
t = t.replace(/(?:花了|用了|付了|支付了|买单|结账)$/, "");
/* 数量+量词整体剥：「咖啡2杯50」剥掉金额后剩「咖啡2杯」，只剥数字会留一个孤零零的「杯」。
只收明确的计数单位，号/码/匹/寸/楼 这些是名称的一部分，不收（否则 3号线、42码 会被啃）。 */
t = t.replace(/\d+(?:\.\d+)?\s*(?:杯|瓶|盒|袋|桶|碗|盘|份|串|根|张|套|双|斤|克|升|公斤|个|只|条|颗|片|箱|提|沓|罐|听|包|支|把|顶|辆|部|台|件)/g, "");
/* v1.0.1-g（批4a 日期残字）：「3号买菜」的「3号」整体剥，否则只剩「号买菜」。
「3号线/5号楼/3号病房」里的数字是名称的一部分，不在日期语境 → 保护不剥。
保护清单取「量词后接建筑/交通/房间类名词」这一开放集合的常见成员，漏了只影响观感。 */
t = t.replace(/\d{1,2}\s*[号日](?!\s*(?:线|楼|院|房|厅|馆|门|床|位|口|窗|室|桌|站|机|车|柜|箱|库|仓|栋|座|店|铺|区))/g, "");
t = t.replace(/\d+(?:\.\d+)?(?:[a-zA-Z]+)?/g, function (m2, off, whole) {
if (/[a-zA-Z]/.test(m2)) return m2;                                 /* 带字母单位的数字段（256G/4K）整体保留 */
var tail = String(whole).slice(off);            /* 含数字本身 */
var after = tail.slice(m2.length);              /* 数字之后 */
/* v1.0.1-g（批5 规格数字）：数字后面紧跟度量单位 → 是规格不是钱
（42码的鞋 / 空调1.5匹 / 65英寸 / 32欧姆 / 1万毫安），连同单位一起保留，
否则「42码的鞋399」会被啃成「码的鞋」。长单位在前，避免「英寸」被「寸」截胡。 */
if (SPEC_UNIT_RE.test(after)) return m2;
/* 1.2.0 深度穿透 S76b（2026-10-29）：「A-1型耳机200」的 1 是型号，不是钱。
紧贴在字母后面（可隔一个连字符/空格）的数字属于型号号段，整段保留：
A-1 / iPhone 15 / M2 / 华为P50。只认「字母打头」，所以「打车15」「咖啡2杯」
这类数字照旧按金额剥——它们的左边是汉字。 */
if (/[A-Za-z]-?\s*$/.test(String(whole).slice(0, off))) return m2;
/* 数字属于名称（3号线/5号楼）→ 保留；纯数字（金额）才剥
——负向断言有回溯吃字陷阱（台6G），故按「后面接什么」判断而非向前断言 */
if (/^[0-9]+[号日](?:线|楼|院|房|厅|馆|门|床|位|口|窗|室|桌|站|机|车|柜|箱|库|仓|栋|座|店|铺|区)/.test(tail)) return m2;
return "";
});
/* v1.0.1-g（批4a 时间残留）：补 前天/昨早/前晚/今早 与粤语 寻日·琴日·听日，以及 上周X/下周X */
/* 1.1.2 体检第三轮：「下午3点买咖啡28」→「点买咖啡」——掩码只藏了「3点」里的一半，
「点」留在句首，还会让后面的动词位错一格。只在「点/时/分」后紧跟消费动词时摘，
不碰「点心」「时分」这类真词。 */
t = t.replace(/^(?:点|时|分)\s*(?=(?:买|吃|喝|花|用|付|打|坐|去|看|玩|订|充|交|缴|还|转|给))/, "");
/* 1.1.2 体检第三轮：「下午茶28」被此处的「下午」剥成只剩「茶」——下午茶是一个词，不能拆。
负向断言只挡「下午茶」这一种组合，其余下午照剥。 */
t = t.replace(/(大前天|大后年|前年|去年|今年|明年|后年|前天|前晚|昨早|昨天|昨晚|今天|今日|今早|今午|今晚|明天|明日|明早|明晚|早上|早晨|上午|中午|午间|下午(?!茶)|傍晚|晚上|晚间|凌晨|寻日|琴日|听日|上(?:个)?周[一二三四五六日天]|下(?:个)?周[一二三四五六日天])/g, "");
/* 1.1.2：裸金额（不带「块/元」）是在上面那条通用数字规则里才剥掉的，
所以句尾消费动词必须在这里再剥一次——「买菜花了47」到这一步才变成「买菜花了」。 */
t = t.replace(/(?:花了|用了|付了|支付了|买单|结账)$/, "");
/* v1.0.1-f（自查意见-量词返工复审-20261020）：废除 19 组黑名单，改「白名单 + 单层量词」。
① 先剥主语「我」——否则动词不在句首匹配不到；
② 剥消费动词；
③ 量词槽单层，三选一：`个` / `数词+量词` / `量词+该量词的品类白名单`；
④ 无动词时整段不动（「台灯89」保持「台灯」，不当量词剥）； */
t = t.replace(/^我(?!们)/, "");
/* v1.0.1-g（批4a 副词残留）：「刚买了杯咖啡」的「刚」不剥则消费动词不在句首、量词槽进不去。
只收明确的句首副词，不收「都」（「都市…」类商品名会误伤） */
t = t.replace(/^(?:刚刚|刚|刚才|才|一共|总共|共|又)\s*/, "");
/* 1.1.2 体检第四轮：「半斤牛肉32」「一斤半排骨45」「三公斤大米42」——句首数量+单位
是买多少，不是买的什么，摘掉才是账目名。只认中文数词/阿拉伯数字打头，后面必须是单位。 */
t = t.replace(/^(?:[0-9零〇一二两三四五六七八九十半]+)\s*(?:斤半|公斤|千克|毫升|斤|克|升|两)(?=[\u4e00-\u9fa5])/, "");
/* 1.1.2 体检第三轮：「还差300块房租」洗成「还差房租」、「交了三个月房租6000」洗成「三个月房租」——
欠款引导词与时长前缀都不是账目名，句首整体摘掉（只在名词前摘，避免「月饼」被当「月」啃）。 */
t = t.replace(/^(?:还差|还欠|还缺|欠着)\s*(?=[\u4e00-\u9fa5])/, "");
/* 1.1.2 体检第四轮：方言「整了顿火锅260」——「整」= 吃/弄，句首动词要摘。 */
t = t.replace(/^整(?:了)?(?:一|两|几)?顿/, "");
t = t.replace(/^(?:这个|本|上|下)(?:个)?月(?!饼|份|底|末)/, "");
t = t.replace(/^(?:一|两|二|三|四|五|六|七|八|九|十|半|\d+)\s*(?:个)?\s*(?:年|月|季度|周|星期|天)(?!饼|份|底|末)/, "");
/* 1.1.2：「交了水电费230」清洗后是「交了水电费」——「交了」是动词前缀，剥掉才是账目名。
只收「动词+了」的完成式，裸「交」不动（「交通」「公交」是名词）。 */
t = t.replace(/^(?:交了|缴了|付了|充了|还了|转了|支付了?)\s*/, "");
var hadVerb = false;
var verbHit = "";
t = t.replace(new RegExp("^\\s*" + QW_VERB), function (m0) { hadVerb = true; verbHit = m0; return ""; });
/* 1.1.2：「买菜」「花束」「点心」——动词字恰好在词首，剥完只剩一个字，说明它本来就是词的组成部分，
保住原词（「买菜」不该只剩「菜」）。只对**不带「了」的裸动词**生效：
「买了水」是明确动词，照剥；「花呗」的「花」也不是动词，靠下面的「呗」兜住。
只收 买/花/点 这三个——「吃」「喝」后面剩一个字时该退回餐次名（「吃饭」→ 晚餐），不能留成「吃饭」。 */
/* 1.2.0 多角度回归：把「吃 / 喝」也纳入「单字回升」。原注释期望「吃饭」退回餐次名，
但 mealCategory 算不出餐次（句里没时段词）时返回空，于是账单名就剩一个「饭」——
用户看到的是「饭 ¥30」，既不像菜名也没法搜。回升成「吃饭 / 喝水 / 吃面」信息不丢。 */
if (hadVerb && /^\s*(?:买|花|点|吃|喝)$/.test(verbHit) && /^[\u4e00-\u9fa5]$/.test(t.trim())) {
t = String(verbHit).trim() + t.trim();
hadVerb = false;
}
if (hadVerb && /^呗/.test(t)) {
t = String(verbHit).trim() + t;
hadVerb = false;
}
/* 促销语「买一送一T恤」里的「买」不是消费动词，剥掉会变成「一送一T恤」 */
if (hadVerb && /^[一二三四五六七八九]送[一二三四五六七八九]/.test(t)) {
t = "买" + t;
hadVerb = false;
}
if (hadVerb) {
t = t.replace(/^个/, "");
/* 1.1.2 体检第四轮：「买了二两茶叶」——数量前缀在动词后面，剥完动词要再摘一次 */
t = t.replace(/^(?:[0-9零〇一二两三四五六七八九十半]+)\s*(?:斤半|公斤|千克|毫升|斤|克|升|两)(?=[\u4e00-\u9fa5])/, "");
t = t.replace(new RegExp("^" + QW_NUM + "\\s*(?:" + QW_CLS + "|个)"), "");
if (new RegExp("^" + QW_CLS).test(t)) {
var q0 = t.charAt(0);
/* 1.1.2 体检第三轮：「买了台二手笔记本2500」剩「台二手笔记本」——量词后面隔了「二手/全新」
这类修饰语，QW_RE 的品类词就匹配不上了。修饰语先跳过再判品类，「二手笔记本」本身保留。 */
var restQ = t.slice(1).replace(/^(?:二手|全新|进口|国产|新的?)/, "").replace(/^\d+[A-Za-z]+\s*/, "");   /* 「台4K电视」：允许型号前缀 */
if (QW_RE[q0] && QW_RE[q0].test(restQ)) t = t.slice(1);
}
}
/* v1.0.1-g（批4a 句中我）：主语不在句首时（「早餐我吃了28」「奶茶我买的13」）旧逻辑漏剥，
残留「早餐我吃」「奶茶我买」。先按「我+消费动词」整段剥，再兜底剥裸「我」（「我们」不剥）。
只在此处剥「我+动词」而不做「句尾动词」剥离——否则「爆米花」会被啃成「爆米」 */
t = t.replace(/我(?:吃了?|喝了?|点了?|买了?|花了?|用了?)(?:的|了)?/g, "");
t = t.replace(/我(?!们)/g, "");
/* W批复审 R-2：餐次词后裸「补」（「晚餐补20块」→ 清洗残留「晚餐补」）——只剥紧跟餐次词的补，不碰「补贴/补习」 */
t = t.replace(/(早餐|早饭|午餐|午饭|晚餐|晚饭|宵夜|夜宵|下午茶)补(?![贴习发])/g, "$1");
/* 1.1.1-N5：餐次词后紧跟消费动词（「晚餐吃了15块3」→「晚餐吃」、「晚餐花了20」→「晚餐花」），
*钱数剥掉后这些动词只剩残字；动词前有餐次词时整体退回餐次名 */
t = t.replace(/(早餐|早饭|午餐|午饭|晚餐|晚饭|宵夜|夜宵|下午茶)\s*(?:吃了?|喝了?|用了?|花了?|点了?|要了?|买了?)/g, "$1");
t = t.replace(/了个/g, "");
t = t.replace(/(打算|计划|准备|想要|想去)/g, "");
/* 1.2.5（第七轮）：「钱」不再无脑删——「存钱」「还钱」「零钱」「压岁钱」里的钱是内容，
*删了会变成「存」「还」「零」「压岁」。只删货币符号与「N块钱」里的单位（上面已处理）。 */
t = t.replace(/[¥￥]/g, "").replace(/(\d)\s*钱/g, "$1");
/* W-bugfix(用户10-19)：动词剥除后残留开头主语「我」（「我早餐28」→「我早餐」、「我买了杯咖啡」→「我杯咖啡」）——账目文本不带主语；「我们聚餐」不剥 */
t = t.replace(/^我(?!们)/, "");
/* 1.1.2：句尾残留清一遍（体检抓到的实例）——
「午饭28元整」→「午饭整」、「午饭不到30」→「午饭不到」、「给妈妈转了500」→「给妈妈转」、
「满减凑单最后付了89」→「满减凑单最后」。
只剥口语修饰词与「动词+了」，不剥单字动词/名词末字（「爆米花」「公交」「首付」都得保住）。 */
/* 1.1.2 体检第三轮：句尾时间跨度残留——
「网费一年1200」→「网费一年」、「酒店两晚600」→「酒店两晚」。
只看句尾，且必须有数词，所以「晚饭」「今晚」这类词不会被啃。 */
t = t.replace(/(?:一|两|二|三|四|五|六|七|八|九|十|半|\d+)\s*(?:个)?\s*(?:年|季度|周|星期|天|晚|夜|小时|分钟|钟头)(?:的)?$/, "");
t = t.replace(/(?:整|不到|差不多|大概|大约|左右|上下|一共|总共|合计|共|最后|之后|然后|人均)$/, "");
t = t.replace(/(?:转|付|交|充|存|还|花|用|发)了$/, "");
/* v1.0.1-g（批4a）：「个税500」被此处开头的「个」剥成「税」——「个」的清理由上面的量词槽负责，
此处不再收「个」；句尾仍保留（「买了个」类残留） */
/* 1.1.2：标点也要算残留——「午饭：28」「午饭28.」原来留下「午饭:」「午饭.」 */
t = t.replace(/^[的顿了\s，,。.:：;；!！?？、\-－—/]+|[的顿了个\s，,。.:：;；!！?？、\-－—/]+$/g, "");
t = t.replace(/[了啦咯哦呀]$/, "");
/* 1.1.1-N5：「晚上吃饭30块」清洗后只剩一个字「饭」——名称残到无法辨认时回落到餐次名 */
var mealName = this.mealCategory(s);
if (mealName && t.length <= 1) t = mealName;
return t.trim();
},
/* 1.1.2：账目名里的钟点残留。
*「8点吃早饭15」「中午12点吃饭25」——时段词被剥了，钟点却留在名字里，账单上写着
*「12点吃饭」很难看。钟点是在解析前被掩码藏起来的（见 localnlu.maskTime），
*清洗阶段看不见，所以只能在掩码还原之后补一刀。 */
stripTimeInName: function(s){
var t = String(s || "");
var ONE = "(?:凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里)?\\s*\\d{1,2}\\s*[点:：]\\s*(?:半|\\d{1,2})?\\s*分?";
t = t.replace(new RegExp("^" + ONE + "\\s*"), "");
t = t.replace(new RegExp("\\s*" + ONE + "\\s*$"), "");
/* 钟点剥掉后「8点吃早饭」变成「吃早饭」——餐次词前面的「吃」是动词残留，一并收掉。
只认「吃/喝 + 餐次词」，不碰裸「吃饭」（它会走餐次名回落）。 */
t = t.replace(/(?:吃|喝)(早餐|早饭|早点|午餐|午饭|晚餐|晚饭|宵夜|夜宵|下午茶)/g, "$1");
return t.trim();
},
/* 1.1.2：单价 × 数量。
*「5块钱一斤买了3斤苹果」原来被当成两笔（一笔 5 元「支出」+ 一条待办「一斤买了3斤苹果」），
*金额和名称全错。这里识别「单价 + 数量」形态，直接算总价、留品名。
*只认「A块/元 一|每 单位 … 数字+同一单位」这一种明确结构，其余一律返回 null 走原路。 */
unitPriceOf: function(s){
var t = String(s || "");
var UNIT = "斤|公斤|千克|克|个|只|份|杯|瓶|袋|盒|桶|碗|盘|条|张|双|包|串|提|罐|箱";
var m = t.match(new RegExp("(\\d+(?:\\.\\d+)?)\\s*(?:块|元)\\s*钱?\\s*(?:一|每|1)\\s*(" + UNIT + ")"));
if (!m) return null;
var price = parseFloat(m[1]), unit = m[2];
var rest = t.slice(m.index + m[0].length);
var q = rest.match(new RegExp("(\\d+(?:\\.\\d+)?)\\s*(" + UNIT + ")"));
if (!q || q[2] !== unit) return null;
var qty = parseFloat(q[1]);
if (!(price > 0) || !(qty > 0)) return null;
var name = (t.slice(0, m.index) + rest.slice(0, q.index) + rest.slice(q.index + q[0].length))
.replace(m[0], "")
.replace(/[，,、。\s]+/g, " ")
.replace(/^(?:一共|总共|买了?|称了?|要了?|来了?)/, "")
.trim();
return { amount: Math.round(price * qty * 100) / 100, price: price, qty: qty, unit: unit, name: name };
},
hasFutureTime: function(s, now){
for(var i=0;i<this.TIME_HINTS.length;i++) if(s.indexOf(this.TIME_HINTS[i])>=0) return true;
/* 今天/今日：需搭配规划动词或钟点才算「今天的安排」。
*W19-R2 修正：兼容时间掩码（\uE000A\uE001）——localnlu L2 掩走「8点」后
*钟点正则失效，「今天晚上8点跑步」会从 todo 掉成 habit */
var MASK_T = "\uE000[A-Z]\uE001";
for(var t=0;t<this.TODAY_HINTS.length;t++){
if(s.indexOf(this.TODAY_HINTS[t])>=0){
if(this.looksLikeTodo(s)) return true;
if(new RegExp("\\d{1,2}\\s*[点:：]|" + MASK_T).test(s)) return true;
}
}
if(/\d{1,2}月\d{1,2}[号日]/.test(s)){
/* 只有「还没到」的日期才算未来规划；已过去的日期走补记账（用户反馈） */
var base2 = now || new Date();
var md2 = s.match(/(\d{1,2})月(\d{1,2})[号日]/);
var dd = new Date(base2.getFullYear(), parseInt(md2[1],10)-1, parseInt(md2[2],10));
var t0 = new Date(base2.getFullYear(), base2.getMonth(), base2.getDate());
if(dd.getTime() >= t0.getTime()) return true;
}
/* 1.2.1（真机实测）：「3号体检」只写日不写月，此前整段落 note。口径同 duedate：本月该日，已过按下月。
*边界：不紧挨「月」、后面不跟 楼栋院线门房区分秒钟（3号楼/3分钟 不是日期）、只认 1~31。 */
var mn2 = s.match(/(?:^|[^\d月])(\d{1,2})\s*[号日](?![楼栋院线门房区分秒钟号\d])/);
/* 有金额的句子不因「X号」升格：那是「3号电池10块」这类型号，或「15号交房租2500」这类
*预记账（金额通道原本会处理）。裸号只用来救「没有金额、只写了日」的待办。 */
if (mn2 && !this.moneyMatch(s)) {
var dN = parseInt(mn2[1], 10);
if (dN >= 1 && dN <= 31) {
var baseN = now || new Date();
var tdN = new Date(baseN.getFullYear(), baseN.getMonth(), baseN.getDate());
var candN = new Date(baseN.getFullYear(), baseN.getMonth(), dN);
if (candN.getTime() < tdN.getTime()) candN = new Date(baseN.getFullYear(), baseN.getMonth() + 1, dN);
return true;
}
}
/* 截止表达（版本 D，修 P2-3）：「9月30号前/之前/截止」是未来规划意图，
即使日期数字已过（年份缺失按明年算，见 extractTime）也算待办 */
if(/(\d{1,2})月(\d{1,2})(?:[号日])?\s*(?:之前|以前|为止|截止|前)/.test(s)) return true;
if(/\d{1,2}\s*[点:：]/.test(s) && this.TODO_HINTS.some(function(w){ return s.indexOf(w)>=0; })) return true;
return false;
},
looksLikeTodo: function(s){
if(/[¥￥]/.test(s)) return false;
for(var i=0;i<this.TODO_HINTS.length;i++) if(s.indexOf(this.TODO_HINTS[i])>=0) return true;
return false;
},
/* 去掉句尾的延迟决策短语：「先下一个任务，然后再说截止时间」→「先下一个任务」
*两种形态：…，(然后)再说截止时间 / …，时间再说（名词在前的先剥，防止被短模式截胡） */
stripMeta: function(s){
return String(s)
.replace(/[，,]?\s*(截止时间|时间|日期|地点|预算|价格)(再)?(说|定|补充|商量)(一下|吧|呗)?[。！!]?$/,"")
.replace(/[，,]?\s*(然后|接着)?(再说|再定|再补充)(一下|吧|呗)?(截止时间|时间|日期|地点|预算|价格|细节|规则)?[。！!]?$/,"")
.replace(/[，,]\s*$/,"")
.trim();
},
guessCategory: function(note){
var low = note.toLowerCase();
for(var i=0;i<this.CAT_RULES.length;i++){
var kws = this.CAT_RULES[i][1];
for(var j=0;j<kws.length;j++){
if(low.indexOf(kws[j].toLowerCase())>=0) return this.CAT_RULES[i][0];
}
}
return "其他";
},
incomeCategory: function(s){
if(/工资|薪|年终奖|奖金|绩效|补贴/.test(s)) return "工资";
if(/兼职|家教|稿费|奖学金|提成|外快/.test(s)) return "兼职";
if(/零花钱/.test(s)) return "其他";   /* W19-R5-c：零花钱=收入（父母给的），归其他收入 */
if(/理财|收益|利息|基金/.test(s)) return "理财";
if(/红包/.test(s)) return "红包";
if(/报销/.test(s)) return "报销";
/* 退款/退货/无主收入 → 「其他」（config.income 合法名；v1 的「退款」「其他收入」是幽灵分类） */
return "其他";
},
/* ---------- 时间抽取：今天/明天/大后天/今晚/明晚/明早/周末/周X/下周X/下个月/月底/X月X号/HH:MM/时段默认（晚上≈19点） ---------- */
extractTime: function(s, now){
/* W19-R 修正 H1：剥引导词（提醒我/记得/记一下…）——下方相对日词全部头部锚定，
*「提醒我明天买牛奶」不剥前缀则 ^明天 匹配不到 → 日期静默丢失。
*W19-R2 修正 D4：循环剥到无可剥（「提醒我记得明天开会」嵌套两层） */
var stripped = String(s || "");
for (var si = 0; si < 3; si++) {
var next = stripped.replace(/^(?:请|麻烦)?(?:帮我|帮忙)?(?:提醒我|提醒|记得|记一下|记下|记着|别忘了|别忘记|不要忘记|要记得)\s*/, "").trim();
if (!next || next === stripped) break;
stripped = next;
}
/* 「这/本周X」要按**本周**折算，不是「未来最近的周X」（周六说「这周五」≠ 下周五）：
*先记下「这/本」语境，剥「这/本」但保留「周」（孤字「这」不留在名字里），裸周X 分支里再折算。
*lookahead 限定后接星期/末，避免「这周去爬山」被剥成「去爬山」丢语义。 */
var thisWeekCtx = /^[这本](?=周[一二三四五六日天])/.test(stripped);
stripped = stripped.replace(/^[这本](?=周[一二三四五六日天末])/, "");
if (stripped && stripped !== s) { s = stripped; }
var base = new Date(now.getTime());
var d = new Date(base.getFullYear(), base.getMonth(), base.getDate());  /* 当天零点 */
var label = "", hit = false, text = s;
var day = null;            /* 相对天数偏移 */
var dateSet = false;       /* 已直接设定日期 */
var defaultHour = null;    /* 今晚/明早等隐含时刻 */
var eveningCtx = false;    /* W19-R2 修正 G3：今晚/明晚语境——「今晚八点」的八点是 20:00 不是 08:00 */
/* 头部相对日词 */
/* 2026-10-31 语料缺口：「一周后复查」「三天内交材料」整句落 note、日期全丢。
消费「N周后 / N天后 / N天内 / N个月后」（N 支持阿拉伯与中文数字），
产出截止日 = 今天 + N（周×7 / 月按日历翻） */
var relF = s.match(/^(?:([0-9]{1,3})|[一二两三四五六七八九十]{1,3})\s*(个?月|周|星期|天|日)\s*(之?后|内)/);
if(relF && day === null && !dateSet){
var nStr = relF[1] || s.slice(0, relF.index + relF[0].length).match(/[一二两三四五六七八九十]{1,3}/)[0];
var nNum = /^[0-9]+$/.test(nStr) ? parseInt(nStr, 10) : this.cn2num(nStr);
if(!(nNum > 0)) nNum = 1;
if(nNum > 365) nNum = 365;   /* 防误粘长数字 */
if(relF[2] === "个月" || relF[2] === "月"){
/* 2026-10-31 深度用例：JS setMonth 溢出——1月31日说「2个月后」滚到 4-3。
钳制：月内日期溢出时回落到目标月最后一天（setDate(0)）。 */
var dayB = d.getDate();
d.setMonth(d.getMonth() + nNum);
if(d.getDate() !== dayB) d.setDate(0);
label = nNum + "个月后";
} else {
/* 直接在日期上偏移，不借道 day——应用相对天数块会把 label 覆盖成「今天/明天/大后天」 */
d.setDate(d.getDate() + (relF[2] === "周" || relF[2] === "星期" ? nNum * 7 : nNum));
label = nNum + relF[2] + relF[3];
}
hit = true; dateSet = true;
text = text.replace(relF[0], "").trim();
}
else if(/^(大后天)/.test(s)) { day = 3; text = text.replace(/^大后天/,"").trim(); }
else if(/^(后天)/.test(s)) { day = 2; text = text.replace(/^后天/,"").trim(); }
/* v1.0.1-g（批4a）：粤语「听日」= 明天——TIME_HINTS 认得它（判为待办），但 extractTime 不消费，
于是待办名残留「听日买菜」。补进头部相对日词，day=1 → label 统一成「明天」 */
else if(/^(明天|明日|听日)/.test(s)) { day = 1; text = text.replace(/^(明天|明日|听日)/,"").trim(); }
else if(/^(今天|今日)/.test(s)) { day = 0; text = text.replace(/^(今天|今日)/,"").trim(); }
else if(/^(今晚|今夜)/.test(s)) { day = 0; defaultHour = 20; eveningCtx = true; text = text.replace(/^(今晚|今夜)/,"").trim(); }
else if(/^(明晚)/.test(s)) { day = 1; defaultHour = 20; eveningCtx = true; text = text.replace(/^明晚/,"").trim(); }
else if(/^(明早|明晨)/.test(s)) { day = 1; defaultHour = 8; text = text.replace(/^(明早|明晨)/,"").trim(); }
else if(/^周末/.test(s)){
var toSat = (6 - d.getDay() + 7) % 7;
d.setDate(d.getDate() + toSat); dateSet = true; hit = true; label = "周末";
text = text.replace(/^周末/,"").trim();
}
else if(/^(下个月|下月)/.test(s)){
/* 2026-10-31 深度用例：1月31日说「下个月交房租」→ 3月3日（溢出）。
同上钳制到目标月最后一天（应为 2-28）。 */
var dayN = d.getDate();
d.setMonth(d.getMonth() + 1);
if(d.getDate() !== dayN) d.setDate(0);
dateSet = true; hit = true; label = "下个月";
text = text.replace(/^(下个月|下月)/,"").trim();
/* 2026-10-31 语料缺口：「下个月初报销」原来「初」不消费，落到下月同日（11-17）
且名字残留「初报销」。补「月初/月中/月底/月末」三个锚点。
注意「月」字可能已被头部消费（「下个月初」text=「初报销」），所以「月」要可选。 */
var dmRel = text.match(/^(?:的)?\s*(?:月)?(月中|初|底|末)/);
if(dmRel){
if(dmRel[1] === "初"){ d.setDate(1); label = "下个月初"; }
else if(dmRel[1] === "月中"){ d.setDate(15); label = "下个月中"; }
else { d = new Date(d.getFullYear(), d.getMonth() + 1, 0); label = "下个月底"; }
text = text.replace(dmRel[0], "").trim();
}
/* W19-R2 修正 R12：补消费「(的)?X号」（下个月5号交房租 → 11-05，此前得 11-17） */
else {
var dmN = text.match(/^(?:的)?\s*(\d{1,2})\s*[号日]/);
if(dmN && parseInt(dmN[1],10) >= 1 && parseInt(dmN[1],10) <= 31){
d.setDate(parseInt(dmN[1],10));
label = "下个月" + dmN[1] + "号";
text = text.replace(dmN[0], "").trim();
}
}
}
/* 2026-10-31 语料缺口：「明年1月交年费」日期整条丢失（md 分支要求带日号）。
「明年X月」不带日号 → 明年该月 1 号；带日号（明年1月1号）仍走下方 md+ywM 分支。 */
else if(/^明年\s*(\d{1,2})\s*月(?!\s*\d{1,2}\s*[号日])/.test(s)){
var nyM = s.match(/^明年\s*(\d{1,2})\s*月/);
if(parseInt(nyM[1],10) >= 1 && parseInt(nyM[1],10) <= 12){
d = new Date(base.getFullYear() + 1, parseInt(nyM[1],10) - 1, 1);
dateSet = true; hit = true; label = "明年" + nyM[1] + "月";
text = text.replace(/^明年\s*\d{1,2}\s*月/, "").trim();
}
}
else if(/^(月底)(?:最后一天)?(?![薪水电燃物话房费])(?=[，,、。！？\s]*(?:之?前)?\s*(?:[交还付结缴退补续报税]|最后))/.test(s)){
/* 版本 H： 「月底薪5000元」「月底水费50」里的「月底」是费用定语不是日期边界，
*负向断言排除费用语素。 */
if(!hit){
d = new Date(d.getFullYear(), d.getMonth() + 1, 0); dateSet = true; hit = true; label = "月底";
text = text.replace(/^月底(?:最后一天|之前|前)?/,"").trim();
}
}
else if(/^(今年)?(年底|年末)(?=[，,、。！？\s]*[交还付结缴退补续报税])/.test(s)){
/* 版本 G（G-3）：裸「年底/年末」= 12月31日；版本 I（I-5）：同源加动词起始门槛 */
d = new Date(d.getFullYear(), 11, 31); dateSet = true; hit = true; label = "年底";
text = text.replace(/^(今年)?(年底|年末)/,"").trim();
}
/* 1.2.0 终轮封版 F14（2026-10-29）：「买奶茶18明天」的计划日整条丢失——
*上面那一整串相对日词全是 `^` 头部锚定的（只有「周X」是非锚定分支），
*于是同一类词写到句尾就失效，而「明天买奶茶18」完全正常。
*这里补一条**只认句尾**的兜底：限定在句末，避免把「晚饭28.5明天报销」里的
*「明天」当成消费日期（那句的明天是报销时间，账还是今天花的）。 */
if (day === null && !dateSet) {
/* 相对日词后面常常还跟着钟点（「交方案 今晚八点」「交方案 明天九点」），
所以匹配到词为止、后面的钟点留给下面的显式钟点分支去解析，不能整段切掉。 */
var TAIL_HM = "(?:[0-9零〇一二两三四五六七八九十]{1,3})\\s*[点:：]\\s*(?:半|[0-9]{1,2})?\\s*分?";
var relTail = text.match(new RegExp("(大后天|后天|明天|明日|听日)\\s*(?:" + TAIL_HM + ")?\\s*$"));
if (relTail) {
var relMap = { "大后天": 3, "后天": 2, "明天": 1, "明日": 1, "听日": 1 };
day = relMap[relTail[1]];
/* 只摘走日词本身，保留后面的钟点 */
text = (text.slice(0, relTail.index) + text.slice(relTail.index + relTail[1].length)).replace(/\s{2,}/g, " ").trim();
} else {
var evTail = text.match(new RegExp("(今晚|今夜|明晚|明早|明晨)\\s*(?:" + TAIL_HM + ")?\\s*$"));
if (evTail) {
day = /^明/.test(evTail[1]) ? 1 : 0;
defaultHour = /晚|夜/.test(evTail[1]) ? 20 : 8;
eveningCtx = /晚|夜/.test(evTail[1]);
text = (text.slice(0, evTail.index) + text.slice(evTail.index + evTail[1].length)).replace(/\s{2,}/g, " ").trim();
}
}
}
/* X月X号/X日 */
var md = text.match(/(\d{1,2})月(\d{1,2})[号日]/);
/* 日期合法性校验（版本 F，F-3，修 E-3）：2月29号这类不存在的日历日，
new Date 会静默进位到下月——显式判出并顺延，label 注明（与 localnlu parseRangeV2 realize 同源口径）。
版本 H（H-2）：正则捕获组是字符串、Date getter 是数字，比较前统一 Number()（否则恒 false） */
function isRealDate(y, mo, dy){
mo = Number(mo); dy = Number(dy);
if(mo < 1 || mo > 12 || dy < 1) return false;
var dt = new Date(y, mo - 1, dy);
return dt.getFullYear() === Number(y) && dt.getMonth() === mo - 1 && dt.getDate() === dy;
}
/* 截止表达（版本 D）：「9月30号前/之前/为止/截止」——[号日] 可省略（「9月30前」）。
版本 G（G-2）：月 ∉ [1,12] 判非法不赋日期（与 localnlu realize 同源）；
月合法时保留日溢出滚动 + isRealDate 标注（4月31号→5月1日） */
var dl = text.match(/(\d{1,2})月(\d{1,2})(?:[号日])?\s*(?:之前|以前|为止|截止|前)/);
if(day === null && !dateSet && dl && parseInt(dl[1],10) >= 1 && parseInt(dl[1],10) <= 12){
var dyy = new Date(base.getFullYear(), parseInt(dl[1],10)-1, parseInt(dl[2],10));
if(dyy.getTime() < new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime()){
dyy.setFullYear(dyy.getFullYear() + 1);  /* 年份缺失：已过日期视为明年 */
}
d = dyy; dateSet = true; hit = true;
label = dl[1] + "月" + dl[2] + "日前" + (isRealDate(d.getFullYear(), dl[1], dl[2]) ? "" : "（原日期不存在，顺延至" + (d.getMonth()+1) + "月" + d.getDate() + "日）");
text = text.replace(dl[0], "")
.replace(/^(?:大后年|后年|明年|今年|去年|前年)\s*/, "")
.replace(/\s*(?:大后年|后年|明年|今年|去年|前年)$/, "")
.trim();
}
else if(day === null && !dateSet && md && parseInt(md[1],10) >= 1 && parseInt(md[1],10) <= 12){
d = new Date(base.getFullYear(), parseInt(md[1],10)-1, parseInt(md[2],10));
/* 1.1.2 体检第四轮：「明年1月1号」原来算成今年 1/1（已过 → 判成补记）。显式年份词优先。 */
var ywM = s.match(/(大后年|后年|明年|今年|去年|前年)\s*\d{1,2}月/);
/* 1.2.0 审计 B04（2026-10-29）：「2027年10月29日交论文」年份被吞，
按月日算成今年 10-29 = 今天，直接挤进「今日要事」。先认绝对年份。 */
var ywAbs = s.match(/(\d{4})\s*年\s*\d{1,2}\s*月/);
if(ywAbs){
var absY = parseInt(ywAbs[1], 10);
if(absY >= 2000 && absY <= 2100) d.setFullYear(absY);
}
else if(ywM && ywM[1] === "明年") d.setFullYear(d.getFullYear() + 1);
else if(ywM && ywM[1] === "后年") d.setFullYear(d.getFullYear() + 2);
else if(ywM && ywM[1] === "大后年") d.setFullYear(d.getFullYear() + 3);
else if(ywM && ywM[1] === "去年") d.setFullYear(d.getFullYear() - 1);
else if(ywM && ywM[1] === "前年") d.setFullYear(d.getFullYear() - 2);
else if(d.getTime() < new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime()){
d.setFullYear(d.getFullYear() + 1);  /* 已过日期视为明年 */
}
dateSet = true; hit = true;
label = md[1] + "月" + md[2] + "日" + (isRealDate(d.getFullYear(), md[1], md[2]) ? "" : "（原日期不存在，顺延至" + (d.getMonth()+1) + "月" + d.getDate() + "日）");
/* 1.1.2 真机清单自查：「明年1月1号交房租」剥掉日期后名称残留「明年交房租」——
年份词和日期是一个整体，一起摘。只摘首尾，避免误伤「去年会报告」这类词中命中。 */
text = text.replace(md[0], "")
.replace(/^(?:大后年|后年|明年|今年|去年|前年)\s*/, "")
.replace(/^(\d{4})\s*年\s*/, "")
.replace(/\s*(?:大后年|后年|明年|今年|去年|前年)$/, "")
.trim();
}
/* W19-R2 修正 R12：裸「X号/X日」（30号交房租/25号还花呗）→ 本月该日；
*「下个月5号」→ 下月该日（此前「下个月」分支只翻月不消费日号，得 11-17）。
*排除「X月X号」（md 已处理）与「第N号」（编号语境）；
*句中存在「N月」形态时跳过（13月5号 的 13 月非法应整体不赋日期，5号 不得单独消费——batchG G-2 契约） */
if(day === null && !dateSet && !/(\d{1,2})月/.test(text)){
var dmNext = text.match(/下(?:个)?月(?:的)?(\d{1,2})\s*[号日]/);
if(dmNext && parseInt(dmNext[1],10) >= 1 && parseInt(dmNext[1],10) <= 31){
d = new Date(base.getFullYear(), base.getMonth() + 1, parseInt(dmNext[1],10));
dateSet = true; hit = true;
label = "下个月" + dmNext[1] + "号";
text = text.replace(dmNext[0], "").trim();
} else {
var dm = text.match(/(\d{1,2})\s*[号日](?![分秒钟])/, "");
if(dm && parseInt(dm[1],10) >= 1 && parseInt(dm[1],10) <= 31){
d = new Date(base.getFullYear(), base.getMonth(), parseInt(dm[1],10));
dateSet = true; hit = true;
label = dm[1] + "号";
text = text.replace(dm[0], "").trim();
}
}
}
/* 周X / 下周X（可在句中任意位置）。W19-R 修正 H4：下周X 定位到「下一自然周」——
*旧逻辑 +7 天，周六说下周一会偏到再下周（差 7 天）。
*W19-R3 修正 P1-2：裸「下周」（不带星期）= 下周一——此前不解析，被闸门拦转 AI */
if (day === null && !dateSet && /下周/.test(text) && !/下周[一二三四五六日天]/.test(text)) {
var nm0 = (8 - base.getDay()) % 7;
if (nm0 === 0) nm0 = 7;
d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
d.setDate(d.getDate() + nm0);
dateSet = true; hit = true; label = "下周";
text = text.replace(/下周/, "").trim();
}
/* v1.0.1-g（批5）：「每周三次」的「三」是次数不是星期三 —— `(?!次)` 防止被周X 分支吃掉。
频次排期（N 次/周）需要 repeat 结构扩 times 字段，属结构性改动，留 v2.0 方案先行；
本轮先做到「不误判」：不产 due、不产 repeat，整句原样留在待办名里，用户可见可改。
1.2.0 真机 V1.1 B-07 补漏（2026-10-30）：原来只认「下」不认「上」——
「上周五 交方案」被拆成「周五」+「上 交方案」，日期算成了**下周五**（未来一周），
标题还多出一个「上」（「上交方案」）。上开头的同样是明确日期，必须整体消费掉。 */
var wd = text.match(/(上|下{0,2})?周([一二三四五六日天])(?!次)/);
if(wd){
var map = {"一":1,"二":2,"三":3,"四":4,"五":5,"六":6,"日":0,"天":0};
var target = map[wd[2]];
var cur = base.getDay();
if(wd[1] === "上"){
/* 2026-11-01 阶段2（独立复核 FIX-4）：这里原来自己算一遍「往回找最近的那个周X」，
 *却漏掉了 pastDateOf 里那条「算出来的日子落在本周内 → 其实不是上周，再退 7 天」的修正。
 *后果：周日说「上周五」，back=2 得到本周五（10-30），比真值（10-23）晚一整周；
 *同一句话走 pastDateOf / pastDateV2 都是对的，只有走 extractTime 的这条路错。
 *判据不该有第二份——直接问 pastDateOf（唯一实现），它返回 {date:"YYYY-MM-DD", ts}。 */
var pd = this.pastDateOf(wd[0], base);
if(pd && pd.date){
var pdArr = String(pd.date).split("-");
d = new Date(parseInt(pdArr[0], 10), parseInt(pdArr[1], 10) - 1, parseInt(pdArr[2], 10));
dateSet = true; hit = true; label = "上周" + wd[2];
text = text.replace(wd[0], "").trim();
}
} else if(wd[1] === "下下"){
/* W19-R6 遗留 P2：下下周X = 下周X 再 +7 天 */
var toMon2 = (8 - cur) % 7; if(toMon2 === 0) toMon2 = 7;
var off2 = toMon2 + 7 + (target === 0 ? 6 : target - 1);
d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
d.setDate(d.getDate() + off2);
dateSet = true; hit = true; label = "下下周";
text = text.replace(/下下周[一二三四五六日天]/, "").trim();
} else if(wd[1] === "下"){
var toNextMon = (8 - cur) % 7;          /* 距下一周一的天数（周一说下周一=7） */
if(toNextMon === 0) toNextMon = 7;
var off = toNextMon + (target === 0 ? 6 : target - 1);   /* 周一=次日0，周日=次日+6 */
d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
d.setDate(d.getDate() + off);
} else {
var diff = (target - cur + 7) % 7;
if (thisWeekCtx) {
/* 2026-10-31：「这周X/本周X」= 本周的那天（周一为界，已过也指本周不跳下周）。
周六说「这周五」= 昨天；说「本周三」= 本周三。 */
var monThis = (cur + 6) % 7;   /* 距本周一 */
diff = (target === 0 ? 6 : target - 1) - monThis;
}
/* 1.2.0 真机 V1.1 E04（2026-10-30 用户确认）：当天说「周X」就算今天。
*原来 `if(diff === 0) diff = 7;` 把「周五交方案」在今天（周五）说成下周五 11-06。
*不会「刚建就逾期」：duedate 对 diff=0 给的是「今天」，只有 diff < -1 才判「逾期 N 天」。
*注意「上周X」分支的 back===0→7 是往回找，语义不同，保持不动。 */
d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
d.setDate(d.getDate() + diff);
}
/* wd[1] 是可选分组，裸「周五」时为 undefined——直接拼会得到「undefined周五」。
*这个字符串会作为 due 文案显示在待办列表上，不能漏。 */
hit = true; label = (wd[1] || "") + "周" + wd[2];
/* 1.2.0 审计 B05（2026-10-29）：「周五下午3点交报告」due 存成「今天 15:00」，
而 dueTs 是周五——文案与 dueTs 各写一套，用户看到的是「今天」。
根因：周X 分支只改了 d，没标记 dateSet，于是下方「有钟点无日期 → day=0」
又把 label 覆盖成「今天」。周X 本身就是日期，必须落 dateSet。 */
dateSet = true;
/* 1.2.0 二次回归 BUG-10（2026-10-29）：「周五下午3点交报告」待办名叫「周五交报告」。
*旧注释说这是 W19-R2 D1 的用例口径（周X 词保留在名字里），但用户看到的是一条
*名字里带日期的任务，而日期本来就在 due/到期日里——同一个信息写了两遍，
*待办列表按日期分组时显得更乱。周X 与前面的相对日词（明天/后天）现在一致：
*都从名字里消费掉，只留在 due 上。 */
text = text.replace(wd[0], "").trim();
}
/* 显式钟点。W19-R2 修正 D3：小时支持中文数字（下午三点=15:00、两点半=02:30）——
*此前中文时刻 due=null 且本地 confident:true 不转 AI（静默做错） */
var hm = text.match(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|半夜)?\s*(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*[点:：]\s*(半|\d{1,2})?\s*分?/);
var hour = null, minute = 0, nightRollover = false;   /* nightRollover：晚上12点/1点 = 次日凌晨 */
if(hm){
hour = /^[0-9]+$/.test(hm[2]) ? parseInt(hm[2],10) : this.cn2num(hm[2]);
if(hour == null || isNaN(hour) || hour < 0 || hour > 24) hour = null;
}
if(hm && hour !== null){
if(hm[3] === "半") minute = 30;
else if(hm[3]) minute = parseInt(hm[3],10);
var p = hm[1] || "";
if((p==="下午"||p==="傍晚"||p==="晚上"||p==="夜里") && hour<12) hour += 12;
if(p==="中午" && hour<11) hour += 12;
if(p==="凌晨" && hour===12) hour = 0;   /* 上线检查 P1-2：凌晨12点=00:00（今天） */
/* 上线检查 P1-2：夜间跨零点——晚上/夜里/半夜 12 点=00:00、13 点（1点+12）回卷 01:00
*1.1.1-N3：回卷后必须跳到「明天」。此前只改小时不改日期，落到「今天 00:00」
*（已经过去的一天起点），待办/提醒全都排到了过去——用户实测「晚上12点睡觉」。 */
if((p==="晚上"||p==="夜里"||p==="半夜") && hour===12) { hour = 0; nightRollover = true; }
if((p==="晚上"||p==="夜里"||p==="半夜") && hour===13) { hour = 1; nightRollover = true; }
/* W19-R2 修正 G3：今晚/明晚语境的小时补正（八点→20:00）——「今晚」被头部消费后
*显式钟点失去「晚上」前缀，hour<12 会错成早上 */
if(eveningCtx && hour<12 && p!=="凌晨" && p!=="早上" && p!=="早晨" && p!=="上午") hour += 12;
/* 2026-10-31 语料缺口（静默错）：「3点半开会」没说上午下午，落成凌晨 03:30。
凌晨 1-6 点不是人安排事情的时间；无任何时段限定词时按下午折算（+12）。
有「凌晨/早上/晚上」等限定词的走上方各自规则，不受影响。 */
if(!p && hour >= 1 && hour <= 6) hour += 12;
hit = true;
text = text.replace(hm[0], "").trim();
} else if(defaultHour !== null){
hour = defaultHour; minute = 0;
}
/* 时段默认钟点（「晚上吃」≈19点、「中午交」≈12点、「早上交」≈8点、「下午」≈15点） */
if(hour === null){
var period = text.match(/(晚上|晚饭|晚餐|宵夜|中午|午间|午饭|午餐|早上|早晨|早饭|早餐|早点|下午|傍晚)/);
if(period){
var pw = period[1];
if(/(晚上|晚饭|晚餐|宵夜|傍晚)/.test(pw)) hour = 19;
else if(/(中午|午间|午饭|午餐)/.test(pw)) hour = 12;
else if(/(早上|早晨|早饭|早餐|早点)/.test(pw)) hour = 8;
else hour = 15;
text = text.replace(pw, "").trim();
}
}
/* 时段隐含「今天」（如「晚上交报告」= 今天 19:00） */
if(hour !== null && day === null && !dateSet) day = 0;
/* 1.1.1-N3：晚上12点/晚上1点 回卷后属次日——不改日期会排到已经过去的「今天 00:00」 */
if(nightRollover && day === 0) day = 1;
/* 应用相对天数 */
if(day !== null){
d.setDate(d.getDate() + day);
label = day===0 ? "今天" : day===1 ? "明天" : day===2 ? "后天" : "大后天";
hit = true;
}
if(hour !== null){
d.setHours(hour, minute, 0, 0);
label += (label ? " " : "") + this.pad(hour) + ":" + this.pad(minute);
} else if(hit){
/* 1.2.0 二次回归 BUG-11（2026-10-29）：「后天体检」的 dueTs 落在 00:00。
*到期判定按日期不受影响，但订阅消息提醒、待办排序都读这个时刻——
*凌晨零点提醒「体检」等于不提醒，排在当天最前面也不对。
*没写钟点的时间一律按上午 9 点（人类处理事情的默认时段），label 不变——
*用户没说过几点，界面上就别编一个「09:00」给他看。 */
d.setHours(9, 0, 0, 0);
}
text = text.replace(/^[，,。\s]+|[，,。\s]+$/g,"");
return { hit: hit, label: label, ts: hit ? d.getTime() : null, text: text };
},
/* ---------- 扩展接口（扩展入口 ④） ----------
*后续加自定义分类/习惯词/待办动词，调用这些方法即可，
*不用改内部规则表。例如：
*Parser.registerCategory("宠物", ["猫粮","狗粮","宠物医院"]);
*Parser.registerHabitWords(["弹吉他","背诗"]);
*/
registerCategory: function(name, keywords){
for(var i=0;i<this.CAT_RULES.length;i++){
if(this.CAT_RULES[i][0] === name){ this.CAT_RULES[i][1] = this.CAT_RULES[i][1].concat(keywords); return; }
}
this.CAT_RULES.push([name, keywords]);
},
registerHabitWords: function(words){ this.HABIT_WORDS = this.HABIT_WORDS.concat(words); },
registerTodoHints: function(words){ this.TODO_HINTS = this.TODO_HINTS.concat(words); },
/* ---------- 远端解析（模型服务商 大模型） ---------- */
remoteParse: function(text){
var key = this.LLM_API_KEY;
var self = this;
var prompt = "你是记录一夏的事件解析器。把用户的一句话解析为JSON，字段："
+ "type(expense/income/todo/habit/note), text(简短描述), amount(数字或null), category(分类), "
+ "due(形如'明天 15:00'或空), dueTs(毫秒时间戳或null), tags(字符串数组)。只输出JSON。用户输入：" + text;
return new Promise(function(resolve, reject){
wx.request({
url: self.LLM_API_URL,
method: "POST",
header: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
data: {
model: self.LLM_MODEL,
messages: [{ role: "user", content: prompt }],
temperature: 0.1
},
success: function(res){
try {
var content = res.data.choices[0].message.content.replace(/```json|```/g,"").trim();
var ev = JSON.parse(content);
ev.raw = text;
ev.id = "ev_" + Date.now() + "_" + Math.floor(Math.random()*1000);
ev.ts = Date.now();
if(ev.type==="todo" && ev.done===undefined) ev.done = false;
resolve(ev);
} catch(e){ reject(e); }
},
fail: reject
});
});
}
};
module.exports = Parser;

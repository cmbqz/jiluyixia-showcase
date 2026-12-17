/* 分类图标（Lucide · ISC 许可）
 2026-10-26 用户选型：「Lucide 细线，全站统一」。
 2026-10-29 用户选型更新：加选「版本 1」Oreo Doodle 涂鸦（MIT）——
   · 现有 Lucide 图标全部保留，继续留在选择池里（用户「现在已经有的那些，可以保留一下」）；
   · 涂鸦版以两种方式加入：同名/近义替换（类名不变，SVG 在烘焙脚本里换源，本文件无感知）；
     新增涂鸦图标追加到各组 list 尾部（与 tools/build_cat_icons.py 的 OREO_ADD 逐字对应）；
   · Oreo 没有合适图的（正餐/公交/医疗/钱币等）继续用 Lucide；
   · 首页环形修炼的 6 个图标走 icons.wxss / 首页样式，不在本套体系里。
 图标本体在 wxss/caticons.wxss（由 tools/build_cat_icons.py 生成）。
 这里只管一件事：给一个分类，算出该用哪个 ic 类名。
 需要兼容三种历史数据，所以查询顺序是固定的：
   1. 分类对象上已经有 ic 字段（新写的）        → 直接用
   2. key 是内置分类（food/traffic/...）        → 内置映射表
   3. icon 字段里存的是 emoji（老的自定义分类）  → emoji 映射表
   4. icon 字段里存的已经是 ic-cat-xxx         → 直接用
   5. 以上都没有，按分类名字猜（「咖啡」→ 咖啡杯）→ 关键词表
   6. 还是猜不到                                → 通用包裹图标
 第 3 步是关键：老用户已经建好的自定义分类不用迁移数据，读的时候就自动换算了。
 */

/* 内置分类 key → 图标名 */
var KEY_IC = {
  /* 支出 9 类 */
  food: "utensils", traffic: "bus", shop: "shopping-bag", home: "house",
  fun: "gamepad-2", medical: "pill", study: "book-open", social: "gift",
  other: "package",
  /* 收入 6 类 */
  salary: "banknote", parttime: "briefcase", invest: "trending-up",
  refund: "receipt", redpack: "hand-coins", iother: "sparkles"
};

/* 老数据里可能存的 emoji → 图标名（覆盖我们提供过的所有候选） */
var EMOJI_IC = {
  /* 吃喝 */
  "🍜": "utensils", "☕️": "coffee", "☕": "coffee", "🍱": "utensils", "🍰": "cake",
  "🥤": "coffee", "🍺": "beer", "🍎": "apple", "🍞": "pizza", "🥗": "salad",
  "🍲": "utensils", "🧋": "coffee", "🍦": "cake", "🍕": "pizza", "🥩": "beef",
  "🍒": "apple", "🥪": "cake-slice", "🍳": "utensils",
  /* 出行 */
  "🚇": "bus", "🚗": "car", "🚌": "bus", "✈️": "plane", "✈": "plane", "🚲": "bike",
  "⛽": "fuel", "🚕": "car", "🛵": "bike", "🚄": "train-front", "🚢": "ship",
  "🎫": "tag", "🏔": "mountain", "⛰": "mountain",
  /* 购物 */
  "🛒": "shopping-cart", "🛍": "shopping-bag", "🛍️": "shopping-bag", "👕": "shirt",
  "👟": "footprints", "💄": "palette", "📱": "smartphone", "💍": "gem",
  "🧴": "spray-can", "🎁": "gift", "👜": "shopping-bag", "💻": "laptop",
  "🕶": "glasses", "⌚": "watch",
  /* 居家 */
  "🏠": "house", "💡": "lightbulb", "🛋": "sofa", "🛋️": "sofa", "🧹": "spray-can",
  "🔧": "wrench", "🚿": "shower-head", "🔑": "key", "🪴": "flower-2",
  "🛏": "sofa", "🧺": "washing-machine", "📺": "tv", "🪟": "house",
  "🧊": "refrigerator", "🍳️": "utensils",
  /* 玩乐 */
  "🎮": "gamepad-2", "🎬": "clapperboard", "🎵": "music", "🎤": "mic",
  "🎲": "dice-5", "🏖": "mountain", "🎨": "palette", "📷": "clapperboard",
  "🎳": "dice-5", "🎪": "users", "🎧": "headphones", "🏕": "mountain",
  /* 健康 */
  "💊": "pill", "🏥": "hospital", "🏋️": "dumbbell", "🏋": "dumbbell",
  "🦷": "stethoscope", "💉": "syringe", "🧘": "heart-pulse", "🩺": "stethoscope",
  "😷": "cross", "👓": "glasses", "🩹": "syringe", "🫀": "heart-pulse",
  /* 学习 */
  "📚": "book-open", "✏️": "pencil", "✏": "pencil", "🎓": "graduation-cap",
  "📖": "book-open", "🖊": "pencil", "🧪": "flask-conical", "🏫": "school",
  "📝": "notebook-pen", "🗂": "file-text", "🔬": "flask-conical", "📐": "ruler",
  /* 人情 */
  "🧧": "gift", "💐": "flower", "💌": "mail", "🤝": "handshake",
  "👨‍👩‍👧": "users", "🎊": "sparkles", "🍻": "beer", "🎂": "cake",
  "💒": "users", "🕊": "bird",
  /* 宠物 */
  "🐱": "cat", "🐶": "dog", "🐾": "paw-print", "🐟": "fish", "🦴": "bone",
  "🐰": "rabbit", "🐦": "bird", "🐢": "turtle", "🦜": "bird", "🐹": "rabbit",
  "🐕": "dog", "🐈": "cat",
  /* 其它 */
  "📦": "package", "🔖": "tag", "⭐": "star", "💰": "banknote",
  "💳": "credit-card", "🧾": "receipt", "📊": "chart-column", "🔔": "mail",
  "✂️": "scissors", "✂": "scissors", "🎈": "sparkles", "🧸": "users",
  "❓": "tag", "🏷": "tag", "🏷️": "tag", "✨": "sparkles", "💼": "briefcase",
  "📈": "trending-up", "💵": "banknote", "🐷": "piggy-bank", "🏦": "hospital"
};

/* 名字关键词 → 图标名（自建分类没挑图标时也能落到像样的图标上）
 顺序有意义：越具体的排越前，「咖啡」不能被「餐」抢走。 */
var NAME_RULES = [
  { re: /咖啡|奶茶|茶饮|饮品|星巴克|瑞幸/, ic: "coffee" },
  { re: /外卖|早餐|午餐|晚餐|夜宵|聚餐|饭|餐|食堂|吃/, ic: "utensils" },
  { re: /水果|苹果|零食|生鲜/, ic: "apple" },
  { re: /面包|烘焙|吐司/, ic: "croissant" },
  { re: /蛋糕|甜点|生日/, ic: "cake" },
  { re: /牛奶|酸奶|豆浆|乳制/, ic: "milk" },
  { re: /汤|粥|火锅|煲/, ic: "soup" },
  { re: /冰淇淋|雪糕|甜品/, ic: "ice-cream-bowl" },
  { re: /酒|酒吧|烧烤|串/, ic: "beer" },
  { re: /地铁|公交|巴士/, ic: "bus" },
  { re: /打车|出租|滴滴|网约|油|加油|停车|车/, ic: "car" },
  { re: /高铁|火车|动车|火车票/, ic: "train-front" },
  { re: /机票|飞机|航班|旅行|旅游|出差/, ic: "plane" },
  { re: /单车|骑行|共享/, ic: "bike" },
  { re: /淘宝|京东|拼多多|网购|电商|快递|日用|超市/, ic: "shopping-cart" },
  { re: /衣服|服装|鞋|裤|穿搭/, ic: "shirt" },
  { re: /化妆|护肤|口红|美妆/, ic: "palette" },
  { re: /数码|手机|电脑|电子产品/, ic: "smartphone" },
  { re: /房租|房贷|水费|电费|燃气|物业|住宿|家/, ic: "house" },
  { re: /电费|水费|网费|话费|宽带/, ic: "lightbulb" },
  { re: /家具|家居|沙发|收纳/, ic: "sofa" },
  { re: /洗衣|干洗|洗衣服/, ic: "washing-machine" },
  { re: /冰箱|食材|冷链/, ic: "refrigerator" },
  { re: /床|床垫|被褥|枕/, ic: "bed" },
  { re: /理发|剪发|美发/, ic: "scissors" },
  { re: /打印|复印|彩印/, ic: "printer" },
  { re: /玩具|积木|乐高/, ic: "puzzle" },
  { re: /气球|庆典|周年/, ic: "balloon" },
  { re: /展览|展票|博物馆|景点/, ic: "ticket" },
  { re: /爆米花|观影|影院/, ic: "popcorn" },
  { re: /写真|拍照|摄影/, ic: "camera" },
  { re: /维修|修理|五金/, ic: "wrench" },
  { re: /电影|影票|演出|演唱会|门票/, ic: "clapperboard" },
  { re: /游戏|点卡|充值|steam/i, ic: "gamepad-2" },
  { re: /音乐|会员|视频会员|订阅/, ic: "music" },
  { re: /健身|运动|球|游泳|瑜伽|跑步/, ic: "dumbbell" },
  { re: /药|看病|医院|门诊|挂号|体检|医疗/, ic: "pill" },
  { re: /眼镜|牙|口腔/, ic: "glasses" },
  { re: /书|教材|培训|课程|学费|考试|学习/, ic: "book-open" },
  { re: /文具|笔|本子/, ic: "pencil" },
  { re: /教育|学校|幼儿园/, ic: "school" },
  { re: /红包|礼金|份子|随礼/, ic: "gift" },
  { re: /鲜花|花/, ic: "flower" },
  { re: /请客|聚会|人情/, ic: "users" },
  { re: /猫|狗|宠物|铲屎|猫粮|狗粮|宠物医院/, ic: "paw-print" },
  { re: /工资|薪水|薪资|月薪/, ic: "banknote" },
  { re: /兼职|外快|副业|劳务/, ic: "briefcase" },
  { re: /理财|基金|股票|收益|利息|分红/, ic: "trending-up" },
  { re: /报销|发票|退款/, ic: "receipt" },
  { re: /存钱|储蓄|攒钱/, ic: "piggy-bank" },
  { re: /保险|社保|医保/, ic: "cross" },
  { re: /投资|股票|基金|理财|收益/, ic: "landmark" }
];

function withPrefix(name) {
  if (!name) return "";
  return name.indexOf("ic-cat-") === 0 ? name : "ic-cat-" + name;
}

/* 按名字猜图标名（返回不带前缀的图标名） */
function guessByName(text) {
  var t = String(text || "");
  if (!t) return "";
  for (var i = 0; i < NAME_RULES.length; i++) {
    if (NAME_RULES[i].re.test(t)) return NAME_RULES[i].ic;
  }
  return "";
}

/* 主入口：给分类对象（或分类名），返回 ic 类名，保证一定非空 */
function icOf(cat) {
  if (!cat) return "ic-cat-package";
  if (typeof cat === "string") {
    /* 传进来的是纯名字 */
    var byName = guessByName(cat);
    return byName ? withPrefix(byName) : "ic-cat-package";
  }
  /* 1. 已经算好的 */
  if (cat.ic) return cat.ic;
  /* 2. 内置 key */
  if (cat.key && KEY_IC[cat.key]) return withPrefix(KEY_IC[cat.key]);
  /* 3/4. icon 字段：可能是 emoji，也可能已经是 ic-cat-xxx */
  var raw = String(cat.icon || "");
  if (raw) {
    if (raw.indexOf("ic-cat-") === 0) return raw;
    if (EMOJI_IC[raw]) return withPrefix(EMOJI_IC[raw]);
  }
  /* 5. 名字猜 */
  var guess = guessByName(cat.name || "");
  if (guess) return withPrefix(guess);
  /* 6. 兜底 */
  return "ic-cat-package";
}

/* 选择器用的候选池：原有 12 个/组保留 + Oreo 涂鸦追加在尾部（自建分类可选图标更多）
 与 tools/build_cat_icons.py 的 GROUPS + OREO_ADD 逐字对应——两边不一致会出现
 「选到了但显示空白」，tools/check-icons.js 会当场报出来。 */
var GROUPS = [
  { key: "food",   name: "吃喝", icon: "utensils",     list: ["utensils", "coffee", "pizza", "beef", "salad", "cake-slice", "beer", "apple", "soup", "ice-cream-bowl", "croissant", "milk", "cupcake", "corn", "pie-slice", "candy-cane", "pumpkin-pie"] },
  { key: "move",   name: "出行", icon: "bus",          list: ["bus", "car", "bike", "plane", "train-front", "ship", "fuel", "mountain", "car-taxi-front", "map-pin", "navigation", "luggage", "map", "globe", "umbrella", "rain"] },
  { key: "shop",   name: "购物", icon: "shopping-bag", list: ["shopping-bag", "shopping-cart", "shirt", "footprints", "gem", "smartphone", "laptop", "watch", "glasses", "backpack", "store", "tag", "tablet", "stamp", "bookmark"] },
  { key: "home",   name: "居家", icon: "house",        list: ["house", "lightbulb", "sofa", "spray-can", "wrench", "shower-head", "key", "lamp", "bed", "armchair", "washing-machine", "plug", "potted-plant", "daisy", "tulip", "phone", "leaf"] },
  { key: "fun",    name: "玩乐", icon: "gamepad-2",    list: ["gamepad-2", "clapperboard", "dice-5", "palette", "headphones", "music", "mic", "tv", "ticket", "popcorn", "camera", "balloon", "party-hat", "confetti", "balloons", "play", "player", "videocam", "ghost", "jack-o-lantern"] },
  { key: "health", name: "健康", icon: "pill",         list: ["pill", "hospital", "dumbbell", "syringe", "heart-pulse", "stethoscope", "cross", "flower-2", "activity", "brain", "thermometer", "bandage", "hearts", "sparkle-heart", "heart-arrow", "shield", "shield-check"] },
  { key: "study",  name: "学习", icon: "book-open",    list: ["book-open", "pencil", "graduation-cap", "notebook-pen", "flask-conical", "school", "file-text", "ruler", "library", "languages", "calculator", "presentation", "book", "notebook", "pen", "highlighter", "eraser"] },
  { key: "social", name: "人情", icon: "gift",         list: ["gift", "flower", "mail", "handshake", "cake", "users", "star", "sparkles", "heart", "party-popper", "user-round", "bell-ring", "love-letter", "love-lock", "ring", "rose", "birthday-candle", "chat", "smile"] },
  { key: "pet",    name: "宠物", icon: "paw-print",    list: ["paw-print", "cat", "dog", "fish", "bone", "rabbit", "bird", "turtle", "bug", "squirrel", "snail", "egg", "butterfly"] },
  { key: "other",  name: "其它", icon: "package",      list: ["package", "banknote", "credit-card", "receipt", "chart-column", "scissors", "piggy-bank", "wallet", "coins", "landmark", "printer", "puzzle", "doc", "file", "folder", "sticky-note", "archive", "inbox", "search", "gear", "star-medal", "moon-stars", "clouds", "snowflake"] }
];

module.exports = {
  icOf: icOf,
  guessByName: guessByName,
  withPrefix: withPrefix,
  KEY_IC: KEY_IC,
  EMOJI_IC: EMOJI_IC,
  GROUPS: GROUPS
};

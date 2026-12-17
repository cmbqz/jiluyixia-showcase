/* 全局配置（FR-7：数值与文案配置化，改这里即可调整，不动页面代码） */
module.exports = {
  /* 版本号基准。2026-11-01 用户：设置页不再显示版本号（显示的号与上传的包号
     对不上，像读不到），故此处**当前无任何代码引用**，仅作改版记录。
     真要恢复版本号显示时从这里取，并记得跟微信后台「版本管理」的号保持一致 */
  appVersion: "1.2.1",
  /* 云开发：用户在开发者工具开通云环境后，把环境 ID 填到 envId 并将 enabled 改为 true，
     数据层自动从本地引擎切换到云同步模式 */
  cloud: {
    enabled: false,   // 本地模式（默认）。要启用云同步：填入自己的云环境 ID 并把这里改为 true
    envId: ""          // 云开发环境 ID（在开发者工具「云开发」控制台可见）
  },

  gamification: {
    expPerRecord: 10,      // 记账一次经验
    expPerTask: 15,        // 课表导入等一次性创建奖励经验
    expPerTaskShort: 10,   // 短期待办（到期日在 taskLongDays 内的单次待办）完成经验
    expPerTaskLong: 30,    // 长期待办（到期日在 taskLongDays 以外或带循环）完成经验
    taskLongDays: 3,       // 长短待办分界（天）：到期日距今 ≥3 天算长期；逾期补办一律按短期薄赏
    expPerSign: 10,        // 每日签到经验
    expPerHabit: 5,        // 习惯打卡经验（改版3）
    goldPerSign: 10,       // 每日签到灵石（版本1起接入，先占位配置化）
    levelCostBase: 200,    // 问道档：每级所需经验 = levelCostBase × 境数（越往后每级越贵）
    realmStep: 9,          // 每境 9 级 = 前期/中期/后期三等 × 一~三层（用户定稿：十境 × 三等 × 三级 = 90 级）
    /* 境界称号：每 realmStep 级晋一境（修仙世界观，FR-2） */
    realms: ["炼气期", "筑基期", "金丹期", "元婴期", "化神期", "炼虚期", "合体期", "大乘期", "渡劫期", "飞升"]
  },
  /* 人格信息双源裁决（改版0）：称呼沿用本项目既有 app.globalData.host（profile 页可改），
     系统腔沿用 config.callout —— 不新增 persona 节点，避免双源（迁移方案 v2 规则⑥配套决策） */
  callout: "叮!",         // 系统腔前缀，全站共用
  defaultReportTime: "07:30",

  /* 收支分类（FR-3，S3）：数据驱动，用户自定义分类后续在此基础上扩展
     W7：tint = 分类专属马卡龙底色类名（账单/分类/统计同源色），自定义分类无 tint 回退轮转色 */
  categories: {
    expense: [
      { key: "food",    name: "餐饮", icon: "🍜", tint: "tint-food" },
      { key: "traffic", name: "交通", icon: "🚇", tint: "tint-traffic" },
      { key: "shop",    name: "购物", icon: "🛍", tint: "tint-shop" },
      { key: "home",    name: "居住", icon: "🏠", tint: "tint-home" },
      { key: "fun",     name: "娱乐", icon: "🎮", tint: "tint-fun" },
      { key: "medical", name: "医疗", icon: "💊", tint: "tint-med" },
      { key: "study",   name: "学习", icon: "📚", tint: "tint-study" },
      { key: "social",  name: "人情", icon: "🎁", tint: "tint-social" },
      { key: "other",   name: "其他", icon: "📦", tint: "tint-other" }
    ],
    income: [
      { key: "salary",  name: "工资", icon: "💰", tint: "tint-inc" },
      { key: "parttime",name: "兼职", icon: "💼", tint: "tint-inc" },
      { key: "invest",  name: "理财", icon: "📈", tint: "tint-inc" },
      { key: "refund",  name: "报销", icon: "🧾", tint: "tint-inc" },
      { key: "redpack", name: "红包", icon: "🧧", tint: "tint-inc" },
      { key: "iother",  name: "其他", icon: "✨", tint: "tint-inc" }
    ]
  },
  defaultMonthlyBudget: 2000,  // 默认月预算，用户可在记账页修改

  /* 一句话解析策略（用户 2026-10-05 批准「本地优先」）：
     "local-first" = 本地模型（utils/localnlu.js）有把握就 0.03ms 出结果、不打云（省 ~93% 云调用）；
     本地判不了才交 AI 对话，AI 失败回落本地，永不断链。
     "ai-first"    = 旧策略一键回退开关（AI 优先、规则兜底） */
  ai: { policy: "local-first" },

  /* 场景模板库（FR-4，S4.1 按用户反馈重做）：参考课表类 App 的节次/时段模式
     rule 格式："daily" | "weekly:1,3,5" | "interval:3"；time 为 24h 时刻 */
  /* 场景模板库（FR-4，S4.3 节次化）：一键套用生成循环任务；加模板只需添一条
     rule 格式："daily" | "weekly:1,3,5" | "interval:3" | "none"
     item 字段：text 内容 / rule 循环规则 / start 开始时刻 / end 结束时刻（可空=不定时） */
  taskTemplates: [
    {
      key: "course", name: "学生课表（节次版）", icon: "🎓",
      desc: "参照课程表App的节次模型：每节有起止时间，导入后可逐条改课名与时间",
      items: [
        { text: "早读", rule: "weekly:1,2,3,4,5", start: "07:20", end: "07:50" },
        { text: "第一大节", rule: "weekly:1,2,3,4,5", start: "08:00", end: "09:40" },
        { text: "第二大节", rule: "weekly:1,2,3,4,5", start: "10:00", end: "11:40" },
        { text: "第三大节", rule: "weekly:1,2,3,4,5", start: "14:00", end: "15:40" },
        { text: "第四大节", rule: "weekly:1,2,3,4,5", start: "16:00", end: "17:40" },
        { text: "晚自习", rule: "weekly:1,2,3,4", start: "19:00", end: "21:00" }
      ]
    },
    {
      key: "generic", name: "通用周计划", icon: "🗓",
      desc: "任何人群都能用的早中晚三段骨架，时间可改",
      items: [
        { text: "上午安排", rule: "weekly:1,2,3,4,5,6,0", start: "09:00", end: "11:30" },
        { text: "下午安排", rule: "weekly:1,2,3,4,5,6,0", start: "14:30", end: "17:00" },
        { text: "晚间安排", rule: "weekly:1,2,3,4,5,6,0", start: "19:30", end: "21:30" }
      ]
    },
    {
      key: "worker", name: "打工人工作周", icon: "💼",
      desc: "通勤打卡与日报节奏",
      items: [
        { text: "早会站会", rule: "weekly:1,2,3,4,5", start: "09:30", end: "10:00" },
        { text: "午休", rule: "weekly:1,2,3,4,5", start: "12:00", end: "13:30" },
        { text: "写日报", rule: "weekly:1,2,3,4,5", start: "18:00", end: "18:30" },
        { text: "整理周报", rule: "weekly:5", start: "17:00", end: "18:00" }
      ]
    },
    {
      key: "baby", name: "新生儿喂养", icon: "🍼",
      desc: "按小时循环的喂养提醒",
      items: [
        { text: "喂奶", rule: "interval:3", start: "", end: "" },
        { text: "拍嗝", rule: "interval:3", start: "", end: "" },
        { text: "维生素D", rule: "daily", start: "10:00", end: "" }
      ]
    },
    {
      key: "pet", name: "宠物周计划", icon: "🐾",
      desc: "毛孩子的日常与周期护理",
      items: [
        { text: "遛狗（早）", rule: "daily", start: "08:00", end: "08:30" },
        { text: "遛狗（晚）", rule: "daily", start: "19:00", end: "19:30" },
        { text: "洗澡", rule: "weekly:0", start: "15:00", end: "16:00" }
      ]
    }
  ],

  /* 形象库（FR-F1）：首页中央修炼形象，形象坊独立子页选择，结果存 Store 设置 figure。
     图为透明底 WebP（assets/figures/），首页叠加 CSS 修炼动效（气息呼吸 + 灵气粒子） */
  figures: [
    { key: "taoist",  name: "小道士",   img: "/assets/figures/taoist.png",  desc: "拈桃枝的双丫髻道童，飘立云端" },
    { key: "scholar", name: "小书童",   img: "/assets/figures/scholar.png", desc: "托腮苦读的小方巾，书页翻飞" },
    { key: "cat",     name: "小猫道童", img: "/assets/figures/cat.png",     desc: "趴在书卷上打盹的橘斑白猫" },
    { key: "fox",     name: "小灵狐",   img: "/assets/figures/fox.png",     desc: "白毛绿眼的小灵狐" }
  ],
  defaultFigure: "taoist",

  /* 晨报推送（订阅消息）：模板 ID 需用户在小程序后台「订阅消息」申领后填入；
   推送内容项默认全开，用户可在晨报页「推送设置」逐项取消（存 Store 设置 pushOpts） */
  notify: {
    morningTemplateId: "",  // 订阅消息模板 ID：在小程序后台「订阅消息」申领后填入
    pushTime: "07:00",       // D1：晨报推送默认时间（用户可在晨报页自选，随备份走）
    remindTemplateId: "",   // 订阅消息模板 ID：在小程序后台「订阅消息」申领后填入
    pushContents: [
      { key: "summary", name: "昨日小结" },
      { key: "advice",  name: "今日建议" },
      { key: "todos",   name: "今日要事" },
      { key: "schedule", name: "今日日程" }
    ]
  },

  /* 主题库（FR-T1）：首页形象已定稿为 Q 版修炼小人（与主题无关）；
     新主题在这里添一条（active: true 即开放选择），切换结果存 Store 设置 theme */
  themes: [
    { key: "daybreak", name: "青空白昼", desc: "蓝白亮色 · 晨光图纸阵纹", active: true },
    { key: "starlit", name: "星夜观星", desc: "暗色星空 · 观星台氛围", active: true },
    { key: "cinnabar", name: "宣纸朱砂", desc: "暖纸古卷 · 丹朱批注", active: false }
  ]
};

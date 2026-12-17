/* 云函数 morningPush：晨报订阅消息——快照上报与注销（D1 起）
 * ── 客户端动作 ──
 *   action=sync        上报晨报快照（含 pushOpts + pushTime），存 morning_push 集合（按 OPENID upsert）
 *   action=unsubscribe 注销推送（置 enabled=false）
 * ── 推送执行（D1 起移交 taskRemind 每分钟扫描器）──
 *   本函数只负责客户端 sync / unsubscribe；实际推送在 taskRemind
 *   （遍历 morning_push，匹配各用户 pushTime 发送，无定时触发器）。
 *
 * TODO(上线前)：
 *   1. 在小程序后台「订阅消息」申领一次性模板，把模板 ID 填到 taskRemind/index.js
 *      的 MORNING_TEMPLATE_ID（并同步填到 miniprogram/config/config.js 的 notify.morningTemplateId）
 *   2. 模板字段建议：摘要(thing, ≤20字) + 日期(date)；字段编号不同时改 taskRemind
 *      里 buildMorningTemplateData() 的键名与 openapi 报错对齐
 *   3. 云控制台确认集合 morning_push 已建（首次 sync 会自动创建）
 */
var cloud = require("wx-server-sdk");
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

var db = cloud.database();
var COLLECTION = "morning_push";

/* W11g-hotfix：云开发数据库不会自动创建集合——旧写法对不存在的集合 count/add 会直接
 * throw（-502005 collection not exists），sync 永远失败 → 集合永远建不起来（鸡生蛋）。
 * 首次 sync 先 createCollection（已存在时吞掉错误），保证链路自举。
 * （用户也可在云控制台手动建集合，效果等同） */
async function ensureCollection() {
  try {
    await db.createCollection(COLLECTION);
  } catch (e) { /* 集合已存在 / 已有权限 → 忽略 */ }
}

exports.main = async function (event) {
  var wxContext = cloud.getWXContext();
  var openid = wxContext.OPENID;

  switch (event && event.action) {
    case "sync": {
      await ensureCollection();
      /* W19-R3 修正：sync 的 update **不得携带 lastPushDate**——旧版写死 ""，
       * 白天每次 sync 都会清掉当日「已推送」标记，配合窗口包含会在当晚立即补发
       * （用户 2026-10-17 20:09 实测复现：晨报晚上弹）。update 只 set 指定字段，
       * lastPushDate 保留原值；add（新用户）才初始化 "" */
      var doc = {
        openid: openid,
        snapshot: event.snapshot || {},
        pushOpts: event.pushOpts || {},
        pushTime: /^\d{2}:\d{2}$/.test(event.pushTime || "") ? event.pushTime : "07:00",
        enabled: true,
        updatedAt: Date.now()
      };
      var existed = await db.collection(COLLECTION).where({ openid: openid }).count();
      if (existed.total > 0) {
        await db.collection(COLLECTION).where({ openid: openid }).update({ data: doc });
      } else {
        await db.collection(COLLECTION).add({ data: Object.assign({ lastPushDate: "" }, doc) });
      }
      return { ok: true };
    }
    case "unsubscribe": {
      await ensureCollection();   /* W11g-R3：集合不存在时 update 会 throw，与 sync 同样自举 */
      await db.collection(COLLECTION).where({ openid: openid }).update({
        data: { enabled: false, updatedAt: Date.now() }
      });
      return { ok: true };
    }
    default:
      return { ok: false, err: "unknown action" };
  }
};

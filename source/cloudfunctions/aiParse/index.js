/* aiParse —— 一句话记录 AI 解析（S3-AI，模型服务商 大模型）
 * 部署：开发者工具右键本目录「上传并部署：云端安装依赖」
 * Key 配置：云开发控制台 → 云函数 → aiParse → 配置 → 环境变量
 *   LLM_API_KEY = <模型服务商 API Key>      （必须）
 *   LLM_MODEL   = your-chat-model       （可选，默认 your-chat-model）
 * 1.1.2：本目录的 config.json **不再写 envVariables**（那等于把 Key 明文入库，
 * 且已进过 git 历史）。Key 只放在云开发控制台的环境变量里，代码仍读
 * process.env.LLM_API_KEY，行为不变；缺失时 handlerOcr 返回 reason:"no-key"，
 * 前端提示「云端还没配置识别服务」。
 * Key 绝不写入小程序端代码。任何失败返回 { ok:false }，前端静默回落本地规则引擎。 */
const cloud = require("wx-server-sdk");
const https = require("https");
const lib = require("./lib.js");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

/* Node https → Promise fetch 适配（不引第三方依赖，云端安装零风险） */
function fetchNode(url, opts) {
  return new Promise(function (resolve, reject) {
    var u = new URL(url);
    var req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: opts.method || "GET",
      headers: opts.headers || {}
    }, function (res) {
      var chunks = [];
      res.on("data", function (c) { chunks.push(c); });
      res.on("end", function () { resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks).toString("utf-8") }); });
    });
    req.on("error", reject);
    req.setTimeout(15000, function () { req.destroy(new Error("socket-timeout")); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

exports.main = async (event) => {
  var ev = event || {};
  var deps = {
    fetch: fetchNode,
    apiKey: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || lib.MODEL_DEFAULT
  };
  /* 自检（1.1.2，用户 10-28）：Key 是否读到、模型是谁、函数超时多少。
   * 起因是「拍课表无法读取」这句话既可能是没配 Key，也可能是超时或被拦，
   * 前端猜、用户描述、我远程推断，三方都在猜。让它自己报一次，一次定案。
   * 只回 Key 的末 4 位与长度——够判断「是不是同一个 Key」，又不足以被冒用。 */
  if (ev.action === "diag") {
    return {
      ok: true,
      keyed: !!deps.apiKey,
      keyLen: deps.apiKey ? deps.apiKey.length : 0,
      keyTail: deps.apiKey ? deps.apiKey.slice(-4) : "",
      model: deps.model,
      ocrModel: lib.OCR_MODEL,
      ocrBudget: lib.OCR_BUDGET,
      timeout: 60,
      ts: Date.now()
    };
  }
  /* 拍课表识别（your-vision-model）：结果只进编辑弹层供人工核对 */
  if (ev.action === "ocrCourse") {
    var ocr = await lib.handlerOcr(ev, deps);
    if (ocr && ocr.ok) {
      /* AIGC 合规：识别出的课程名/老师属 AI 生成内容，过内容安全检测；risky 整体拒绝 */
      try {
        var joined = ocr.items.map(function (it) { return it.text + " " + (it.teacher || "") + " " + (it.note || ""); }).join("；").slice(0, 800);
        var chk = await cloud.openapi.security.msgSecCheck({ content: joined });
        if (chk && chk.errCode === 87014) return { ok: false, reason: "risky" };
      } catch (e) {
        if (e && (e.errCode === 87014 || String(e.errMsg || "").indexOf("87014") >= 0)) return { ok: false, reason: "risky" };
        /* 其余异常（权限未开等）不阻断主流程 */
      }
    }
    return ocr;
  }
  var r = await lib.handler(ev, deps);
  /* AIGC 合规：人格 reply 属 AI 生成内容，过微信内容安全检测（risky → 剥离 reply，事件不受影响） */
  if (r && r.reply) {
    try {
      var chk2 = await cloud.openapi.security.msgSecCheck({ content: r.reply });
      if (chk2 && chk2.errCode === 87014) r.reply = "";
    } catch (e) {
      if (e && (e.errCode === 87014 || String(e.errMsg || "").indexOf("87014") >= 0)) r.reply = "";
      /* 其余异常（权限未开等）保留 reply，不阻断主流程 */
    }
  }
  return r;
};

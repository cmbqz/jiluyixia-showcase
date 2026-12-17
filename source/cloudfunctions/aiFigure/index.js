/* aiFigure —— 上传照片生成专属 Q 版分身（形象坊 FR-F2）
 * 链路：照片(imgSecCheck 合规) → 视觉大模型 提取人物特征(JSON)
 *      → 文生图模型 文生图(水墨 Q 版) → 图片下载 → 云存储 → 返回 fileID
 * 部署：开发者工具右键本目录「上传并部署：云端安装依赖」
 * Key 配置：云开发控制台 → 本云函数 → 环境变量 LLM_API_KEY（与 aiParse 共用）
 * Key 绝不写入小程序端代码。任何失败返回 { ok:false, err }，前端提示重试。 */
const cloud = require("wx-server-sdk");
const https = require("https");

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const VISION_MODEL = "your-vision-model";
const IMAGE_MODEL = "your-image-model";
const CHAT_URL = "https://api.example.com/v1/chat/completions";
const IMAGE_URL = "https://api.example.com/v1/images/generations";

function fetchNode(url, opts) {
  return new Promise(function (resolve, reject) {
    var u = new URL(url);
    var req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: opts.method || "GET",
      headers: opts.headers || {}
    }, function (res) {
      var chunks = [];
      res.on("data", function (c) { chunks.push(c); });
      res.on("end", function () { resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks) }); });
    });
    req.on("error", reject);
    req.setTimeout(60000, function () { req.destroy(new Error("socket-timeout")); });
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function jsonPost(url, apiKey, payload) {
  return fetchNode(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + apiKey
    },
    body: JSON.stringify(payload)
  }).then(function (res) {
    var text = res.body.toString("utf-8");
    if (res.statusCode !== 200) throw new Error("http-" + res.statusCode + ": " + text.slice(0, 200));
    try { return JSON.parse(text); } catch (e) { throw new Error("bad-json"); }
  });
}

/* ① UGC 合规：用户照片必须过图片安全检测 */
async function secCheck(imageBuf) {
  try {
    await cloud.openapi.security.imgSecCheck({
      media: { contentType: "image/png", value: imageBuf }
    });
    return true;
  } catch (e) {
    if (e && (e.errCode === 87014 || String(e.errMsg || "").indexOf("87014") >= 0)) {
      throw new Error("risky-content");
    }
    /* 权限未开等异常：不阻断主流程（与 aiParse 口径一致），但记录 */
    console.warn("[aiFigure] imgSecCheck 异常放行", e && e.errCode);
    return false;
  }
}

/* ② 视觉大模型 看照片 → 人物特征 JSON（只提取外观，不评判长相）
 * W7d：新增 person 字段——照片里是否有人物。没有人物时主流程直接拒绝，
 * 防止对无人照片（鱼缸/静物/食物）硬提特征把生图带偏（真机 W-13 教训） */
async function extractFeatures(apiKey, imageBase64) {
  /* W10：person → subject 门禁放宽（用户确认：动物/植物/吉祥物也可炼），仅拒纯风景杂物；
   * 特征新增 faceShape（脸型）/outfit（衣着类型+颜色）——用户反馈生成图与本人相似度不足，
   * 特征描述越具体，文生图模型 还原度越高 */
  var prompt = "观察这张照片中的主体，只输出一个 JSON 对象（不要任何其他文字），字段："
    + '{"subject":"照片中是否有明确的可描绘主体：人物、动物、植物、玩偶或卡通吉祥物形象都可以；纯风景、空场景、无主体杂物不算。(是/否)","kind":"主体类型：人物/动物/植物/卡通形象","kindName":"主体的具体名称（如 小猫/小狗/兔子/绿萝/玩偶熊，≤4字，非人物必填）","gender":"人物性别：男/女/未知（非人物填 无）","faceShape":"脸型（圆脸/方脸/瓜子脸/婴儿肥等，≤6字）","hairstyle":"发型：长度+刘海+造型（如 齐刘海波波头/中分齐肩发/高马尾/寸头，≤10字）","hairColor":"发色（如 蓝色/黑褐色/亚麻色，单色，≤4字）","glasses":"有无眼镜","features":"最有辨识度的1-2个外观特征(≤16字)","outfit":"衣着描述：类型+颜色（如 蓝色连帽卫衣，≤12字）","palette":"适合的1-2个服装主色"}';
  var r = await jsonPost(CHAT_URL, apiKey, {
    model: VISION_MODEL,
    messages: [{
      role: "user",
      content: [
        { type: "image_url", image_url: { url: "data:image/jpeg;base64," + imageBase64 } },
        { type: "text", text: prompt }
      ]
    }]
  });
  var text = r && r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content || "";
  var m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("vision-parse-fail");
  try {
    /* W7d 实测：your-vision-model 会输出尾逗号（{"person":"否",}），严格 parse 必炸，先剥离 */
    return JSON.parse(m[0].replace(/,\s*([}\]])/g, "$1"));
  } catch (e) { throw new Error("vision-json-fail"); }
}

/* ③ 特征 → 水墨 Q 版 prompt（与定稿四款同画风，形象坊风格统一）
 * W15：纯正向、主体第一、精简（文生图模型 无负面词能力，负面清单会概念泄漏）。
 * W10：非人物主体（动物/植物/吉祥物）走专属分支；人物织入 faceShape/outfit 提升相似度 */
function buildImagePrompt(f, variant) {
  var v = variant || 0;
  var kind = f.kind || "";
  /* 非人物：直接以主体作画（保留云朵底座与水墨风，画风统一）
   * W10 对照实验结论（猫照端到端实测）：风格前缀「中国水墨水彩插画」+ 主体具体化（kindName，
   * 如「小猫」而非泛类「动物」）+「Q版卡通…玩偶」措辞能稳定锚定 文生图模型 出图；
   * 旧措辞「Q版可爱动物，大眼圆润呆萌…」连续生成不相关图（真人抱猫写实照/古建筑） */
  if (kind && kind !== "人物") {
    var name0 = f.kindName || (kind === "植物" ? "小植物" : kind === "卡通形象" ? "卡通形象" : "小动物");
    var subj0 = f.features ? "，" + f.features : "";
    if (v === 1) return "一幅中国水墨水彩插画作品，画面中是一只Q版卡通" + name0 + "玩偶，圆圆的大眼睛" + subj0
      + "，坐在一朵洁白的云朵上，浅米色纯色背景，居中构图，可爱";
    if (v === 2) return "中国水墨水彩插画，一只Q版卡通" + name0 + "玩偶，圆圆的大眼睛" + subj0
      + "，坐在一朵洁白的云朵上，浅米色纯色背景，居中构图，Q版大头比例，画面中只有这一个玩偶";
    return "中国水墨水彩插画，一只Q版卡通" + name0 + "玩偶，圆圆的大眼睛" + subj0
      + "，坐在一朵洁白的云朵上，浅米色纯色背景，居中构图，可爱";
  }
  /* W11 实测（蓝发角色照 3 连跑对照）：人物分支旧结构（主体词第一、风格词垫底）3 连跑 2 次整体
   * 跑偏成写实照片；与猫照实验同一条规律——风格前缀必须置顶 + 「一个Q版可爱XX玩偶」锚定，
   * 特征词全部后置，出图稳定（蓝发/紫瞳/黑皮衣蓝毛领全命中） */
  /* W11b 实测教训：发色与发型必须连写成「蓝色短发」——拆成「短发，蓝色」文生图模型 会把
   * 颜色词粘到衣服上（蓝毛领出现而头发回黑）。视觉大模型 有时把颜色写进 hairstyle（如「短蓝发」），
   * 此时不再重复拼 hairColor，防「蓝色短蓝发」冗余 */
  var g = f.gender === "女" ? "小女孩" : "小男孩";
  var face = f.faceShape ? "，" + f.faceShape : "";
  var hs = f.hairstyle || "短发";
  var hc = f.hairColor || "";
  var hair = hc && hs.indexOf(hc.replace(/色$/, "")) < 0 ? hc + hs : hs;
  var extra = f.glasses === "有" || f.glasses === "有眼镜" ? "，戴圆框眼镜" : "";
  var feat = f.features ? "，" + f.features : "";
  var outfit = f.outfit ? "，穿" + f.outfit : (f.palette ? "，穿" + String(f.palette).replace(/色$/, "") + "色交领汉服" : "，穿交领汉服");
  /* W11f 验证（5 连跑+骨架对照+原版复跑）：文生图模型 存在服务端间歇性时段漂移，
   * 同 prompt 时好时坏。重炼时换措辞变体提高跨漂移窗口命中率：
   * v1 = 风格句强化版（"一幅…作品，画面中是"）；v2 = 主体唯一性强化版（大头比例+只有这一个） */
  if (v === 1) return "一幅中国水墨水彩手绘插画作品，画面中是一个Q版可爱" + g + "玩偶，大头圆眼" + face + "，" + hair + extra + feat + outfit
    + "，坐在一朵白云上，浅米色纯色背景，居中构图，可爱";
  if (v === 2) return "中国水墨水彩手绘插画，一个Q版可爱" + g + "玩偶，大头圆眼" + face + "，" + hair + extra + feat + outfit
    + "，坐在一朵白云上，浅米色纯色背景，居中构图，Q版大头比例，画面中只有这一个玩偶";
  return "中国水墨水彩手绘插画，一个Q版可爱" + g + "玩偶，大头圆眼" + face + "，" + hair + extra + feat + outfit
    + "，坐在一朵白云上，浅米色纯色背景，居中构图，可爱";
}

/* ④ 文生图模型 生图 → 校验（W11d）→ ⑤ 下载 → ⑥ 存云存储 */
async function generateOnce(apiKey, prompt) {
  var r = await jsonPost(IMAGE_URL, apiKey, {
    model: IMAGE_MODEL, prompt: prompt, size: "1024x1024"
  });
  var url = r && r.data && r.data[0] && r.data[0].url;
  if (!url) throw new Error("no-image-url");
  var img = await fetchNode(url, { method: "GET" });
  if (img.statusCode !== 200) throw new Error("download-fail-" + img.statusCode);
  return img.body;
}

/* W11d 生成结果自动校验（用户确认「做」）：文生图模型 单次低概率整体跑偏
 * （真机实证：蓝发角色照炼出「信纸+花+木桌」静物；同照片本地复现 3/3 命中 = 非代码回归）。
 * 生成后把成图喂回 视觉大模型 核对「主体是否为预期 Q 版形象、发色是否吻合」，
 * 不吻合自动重炼一次；第二次结果无论如何都采纳（不无限循环，成本封顶）。
 * 校验器自身故障（网络/解析失败）宁可放过不误杀 → 视为通过 */
function verifyPrompt(f) {
  var isPerson = (f.kind || "人物") === "人物";
  var subjectTxt = isPerson ? "Q版卡通人物" : "Q版卡通" + (f.kindName || (f.kind === "植物" ? "植物" : f.kind === "卡通形象" ? "形象" : "动物")) + "形象";
  /* W11e-P2 修正：上轮自查指出 figure 值缺闭合引号产出非法 JSON 示例（模型照抄则解析必炸，
   * fail-open 会把坏图放行）——补齐引号，w10 有「模板串必须 JSON.parse 通过」的行为断言防回归 */
  var fields = '{"figure":"画面主体是否为' + subjectTxt + '插画（是/否）"';
  if (isPerson && f.hairColor) fields += ',"hair":"人物头发颜色是否为' + f.hairColor + '（是/否）"';
  fields += "}";
  return "看这张图片，只输出一个 JSON 对象（不要任何其他文字）：" + fields;
}
async function verifyGeneration(apiKey, imageBase64, f) {
  try {
    var r = await jsonPost(CHAT_URL, apiKey, {
      model: VISION_MODEL,
      messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: "data:image/jpeg;base64," + imageBase64 } },
        { type: "text", text: verifyPrompt(f) }
      ] }]
    });
    var text = r && r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content || "";
    var m = text.match(/\{[\s\S]*\}/);
    if (!m) return true;
    var j = JSON.parse(m[0].replace(/,\s*([}\]])/g, "$1"));
    if (String(j.figure || "") !== "是") return false;
    if (f.hairColor && (f.kind || "人物") === "人物" && String(j.hair || "是") !== "是") return false;
    return true;
  } catch (e) { return true; }
}

/* W11f 修正（用户确认 A+B）：
 * A. 重炼升级——最多 3 次尝试（原版 + 2 个措辞变体），跨服务端漂移窗口提高命中；
 *    每次生成后仍走 视觉大模型 校验（W11d），校验器故障 fail-open 不误杀
 * B. 全部失败明确报错——3 次校验都不通过 throw figure-verify-failed，
 *    前端映射为「炼制拥堵」提示；绝不采纳最后一张坏图展示给用户
 * （旧逻辑只重炼一次且第二张无论如何都采纳——漂移期内第二张大概率还是坏图） */
var GENERATE_MAX_TRIES = 3;

/* 重炼循环（io 可注入：测试传 fake generate/verify 做行为断言，生产用真实 HTTP 实现）。
 * 返回通过的 buffer；f 缺失不校验只生成一次；全部不通过返回 null（由上层报错，不采纳坏图） */
async function generateWithVerify(apiKey, prompt, f, io) {
  var gen = (io && io.generate) || function (p) { return generateOnce(apiKey, p); };
  var ver = (io && io.verify) || function (buf) { return verifyGeneration(apiKey, buf.toString("base64"), f); };
  var tries = f ? GENERATE_MAX_TRIES : 1;
  for (var attempt = 0; attempt < tries; attempt++) {
    var vPrompt = f ? buildImagePrompt(f, attempt) : prompt;
    var candidate = await gen(vPrompt);
    if (!f) return candidate;
    var passed = await ver(candidate);
    console.warn("[aiFigure] W11f 第 " + (attempt + 1) + "/" + tries + " 次炼制，校验" + (passed ? "通过" : "不通过"));
    if (passed) return candidate;
  }
  return null;
}

async function generateAndStore(apiKey, prompt, openid, f, io) {
  var buf = await generateWithVerify(apiKey, prompt, f, io);
  if (!buf) throw new Error("figure-verify-failed");
  var up = await cloud.uploadFile({
    cloudPath: "figures/" + openid + "-" + Date.now() + ".png",
    fileContent: buf
  });
  return up.fileID;
}

exports.extractFeatures = extractFeatures;     /* W11：测试行为断言用 */
exports.buildImagePrompt = buildImagePrompt;   /* W9d：测试行为断言用（云函数运行时只用 main） */
exports.verifyPrompt = verifyPrompt;           /* W11d：测试行为断言用 */
exports.verifyGeneration = verifyGeneration;   /* W11d：测试行为断言用 */
exports.generateWithVerify = generateWithVerify; /* W11f：重炼循环行为断言用（io 注入） */
exports.generateAndStore = generateAndStore;   /* W11f：全失败报错行为断言用（io 注入） */
/* W18-R 修正 P3（归属校验的缓解项）：verify 轻量限流——单实例内存计数，每 openid 每分钟 ≤30 次。
 * 多实例部署下上限会放宽，属"简单限流"口径（自查 P3 建议项）；完整 openid 归属目录需打通客户端
 * login 链路，列后续版本（见修正登记三态答复）。 */
var _rlMap = {};
function rateLimit(openid, max, windowMs) {
  var now = Date.now();
  var arr = (_rlMap[openid] || []).filter(function (t) { return now - t < windowMs; });
  if (arr.length >= max) return false;
  arr.push(now);
  _rlMap[openid] = arr;
  return true;
}

exports.main = async (event) => {
  /* W18：verify 分支——「直接使用原图」只做内容安全检查，不过 AI、不依赖 API Key，
   * 所以必须放在 not-configured 拦截之前 */
  if (event && event.action === "verify") {
    /* 防御：getWXContext 在部分测试沙箱/旧 sdk 里缺失，缺省按 anonymous 限流 */
    var vx = (typeof cloud.getWXContext === "function") ? (cloud.getWXContext() || {}) : {};
    var vOpenid = vx.OPENID || "anonymous";
    if (!rateLimit(vOpenid, 30, 60000)) return { ok: false, err: "rate-limited" };
    try {
      var vbuf = null;
      if (event.fileID) {
        var vdl = await cloud.downloadFile({ fileID: event.fileID });
        vbuf = vdl.fileContent;
      } else if (event.imageBase64) {
        vbuf = Buffer.from(event.imageBase64, "base64");
      }
      if (!vbuf) return { ok: false, err: "no-image" };
      /* W18-R 修正 P2：透出 checked 状态——imgSecCheck 服务不可用时 fail-open 放行（既有口径，
       * 与 aiParse 一致），但不再无声：前端据此轻声提示"未经检测" */
      var vChecked = await secCheck(vbuf);
      return { ok: true, checked: vChecked === true };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || "unknown").slice(0, 120) };
    }
  }

  var apiKey = process.env.LLM_API_KEY || "";
  if (!apiKey) return { ok: false, err: "not-configured" };

  var wxContext = cloud.getWXContext();
  var openid = wxContext.OPENID || "anonymous";

  /* W5b：入参双通道——fileID（主，云存储中转，绕开 callFunction 请求体大小限制）
   * 优先；imageBase64（兼容旧入参）兜底 */
  var imageBuf = null;
  if (event && event.fileID) {
    try {
      var dl = await cloud.downloadFile({ fileID: event.fileID });
      imageBuf = dl.fileContent;
    } catch (e) {
      return { ok: false, err: "file-download-fail: " + String((e && (e.errMsg || e.message)) || "unknown").slice(0, 80) };
    }
  } else if (event && event.imageBase64) {
    imageBuf = Buffer.from(event.imageBase64, "base64");
  }
  if (!imageBuf) return { ok: false, err: "no-image" };
  /* W15 实测：1MB 上限把真机 compressed 照片（常 1~4MB）直接拒之门外；
   * 视觉大模型 base64 图上限 5MB——fileID 主路径放宽到 5MB（base64 兜底路径仍受
   * callFunction 1MB 请求体限制，由前端压缩保障，这里维持 1MB） */
  var maxBytes = event && event.fileID ? 5 * 1024 * 1024 : 1024 * 1024;
  if (imageBuf.length > maxBytes) return { ok: false, err: "image-too-large" };

  try {
    await secCheck(imageBuf);
    var features = await extractFeatures(apiKey, imageBuf.toString("base64"));
    /* W7d：人物门禁——照片里没有人物/角色就不进生图（视觉模型可能返回布尔或中文，
     * 统一归一化判断；字段缺失按无人处理，宁可误拒不产出怪图） */
    /* W10 门禁放宽：person/subject 双字段兼容（旧模型回 person、新 prompt 回 subject），
     * 人物/动物/植物/吉祥物均可；缺失按无主体处理 */
    var s = features && (features.subject !== undefined ? features.subject : features.person);
    var hasSubject = s === true || s === 1 || s === "true" || s === "是" || s === "有" || s === "有人物" || s === "有主体";
    if (!hasSubject) return { ok: false, err: "no-subject" };
    var prompt = buildImagePrompt(features);
    var fileID = await generateAndStore(apiKey, prompt, openid, features);
    return { ok: true, fileID: fileID, features: features };
  } catch (e) {
    return { ok: false, err: String(e && e.message || "unknown").slice(0, 120) };
  }
};

/* privacy.js —— 隐私授权统一入口（2026-10-26 真机反馈修正）
*背景：用户真机测试「数据管理的导入导出只有剪贴板导出能用，其余全不行」。
*根因是隐私机制——app.json 开着 __usePrivacyCheck__（如今默认强制），
*而下面这些全是隐私接口：
*写剪贴板 wx.setClipboardData   —— 不限制（所以只有它"能用"）
*读剪贴板 wx.getClipboardData   —— 需授权
*选文件   wx.chooseMessageFile  —— 需授权
*用户没同意《用户隐私保护指引》时，后两个会直接 fail，而且
*之前每个 fail 分支都只写了一句空注释，错误被吞得干干净净。
*这个模块干两件事：
*1) ensure()：调用隐私接口前先确保授权，未授权时触发同意弹窗
*（弹窗由 app.js 的 onNeedPrivacyAuthorization 实现；这里只负责等结果）
*2) 让调用方拿到明确结论，而不是靠 API 静默失败去猜
*注意：代码这层只能解决"用户没点同意"；如果公众平台的
*「用户隐私保护指引」里压根没声明「剪贴板」「选中的文件」，
*API 会直接报 scope is not declared —— 那是配置问题，代码救不了，
*所以 errBox 会把这个指引原样摆给用户看。
 */

/* 是否已授权（不弹窗，只查）。老基础库没有该 API → 视为可用。 */
function status() {
  return new Promise(function (resolve) {
    if (!wx.getPrivacySetting) { resolve({ ok: true, need: false }); return; }
    wx.getPrivacySetting({
      success: function (r) { resolve({ ok: true, need: !!(r && r.needAuthorization) }); },
      fail: function () { resolve({ ok: true, need: false }); }
    });
  });
}

/* 确保授权：已同意瞬时过；未同意/状态不同步 → requirePrivacyAuthorize 拉起弹窗。
*版本L2（2026-11-01）：自定义 onNeedPrivacyAuthorization 已从 app.js 摘除，
*未同意时由微信官方默认弹窗接管（自定义 showModal 在真机回调里不展示，
*两轮复测弹窗链路全断）。ensure 只负责预触发弹窗 + **把失败原因记进诊断环**：
*"scope is not declared"=后台指引没声明对应权限项（配置问题，代码救不了），
*这条日志是区分「代码链路断」和「后台配置缺」的唯一证据。 */
function ensure() {
  return new Promise(function (resolve) {
    if (!wx.requirePrivacyAuthorize) { resolve(true); return; }   /* 老基础库：交给 API 自己判 */
    wx.requirePrivacyAuthorize({
      success: function () { resolve(true); },
      fail: function (e) {
        try {
          var logs = wx.getStorageSync("pm_parse_errlog") || [];
          if (logs.push) {
            logs.push({ t: Date.now(), kind: "privacy", err: String((e && e.errMsg) || e).slice(0, 200) });
            while (logs.length > 20) logs.shift();
            wx.setStorageSync("pm_parse_errlog", logs);
          }
        } catch (eL) {}
        resolve(false);
      }
    });
  }).catch(function () { return true; });   /* 隐私判断本身出错不该阻断正常功能 */
}

/* 把失败原因转成人话。返回空串表示"不用提示"（用户主动取消）。 */
function friendly(e) {
  var msg = String((e && (e.errMsg || e.message)) || "");
  if (/cancel/i.test(msg)) return "";
  /* scope 未声明要先判：错误文案里常带 privacy agreement 字样，
     若先走下面的"未授权"分支，会把配置问题误报成"没点同意"。 */
  if (/scope|not declared|declare|errno.*112/i.test(msg)) {
    /* 真机原文：chooseMessageFile:fail api scope is not declared in the privacy agreement
*不写死某一项——同样的错也可能是相册/摄像头没声明，一律指向同一条配置路径。 */
    return "公众平台的《用户隐私保护指引》里还没声明本次操作需要的权限项。\n"
         + "请在 mp.weixin.qq.com → 设置 → 服务内容声明 → 用户隐私保护指引 中补上"
         + "「选中的文件」「剪贴板」「相册(仅写入)」「摄像头」「选中的照片或视频信息」，"
         + "提交并通过审核后才生效（仅保存不提交、或还在审核中，都算没生效）。";
  }
  if (/privacy.*(authorize|agreement)|not authorized/i.test(msg)) {
    return "还没同意隐私授权。请重试并在弹窗里点「同意并继续」。";
  }
  return "";   /* 认不出的错误交给调用方原样展示 */
}

module.exports = { ensure: ensure, status: status, friendly: friendly };

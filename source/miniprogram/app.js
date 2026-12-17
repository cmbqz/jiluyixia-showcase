/* 记录一夏 · 系统流
 全局配置集中在 config，后续改动不动页面代码（FR-7 扩展原则）
 */
var CONFIG = require("./config/config.js");
var Store = require("./utils/store.js");

App({
  globalData: {
    config: CONFIG,
    /* 用户档案：称呼默认「宿主」，可在设置中自定义（v1.1 FR-1） */
    host: wx.getStorageSync("pm_host") || "宿主",
    avatar: wx.getStorageSync("pm_avatar") || "/assets/avatar.jpg",
    cloudErr: ""   /* 1.1.2：云初始化失败的原始信息（自检/排障用，不在界面上直接展示） */
  },

  setHost: function (host) {
    this.globalData.host = host;
    wx.setStorageSync("pm_host", host);
  },

  setAvatar: function (src) {
    this.globalData.avatar = src;
    wx.setStorageSync("pm_avatar", src);
  },

  onLaunch: function () {
    Store.init();   /* 数据层初始化：本地模式灌示例数据；云模式在 config 配置后自动接管 */
    this.watchPrivacy();
    /* 云能力初始化（晨报推送快照上报用）：环境 ID 取自 config，未配置则静默跳过。
       1.1.2（用户 10-28 控制台出现两条一模一样的 operateWXData:fail）：原来 store.init
       和这里各 init 一次，一次故障被打印成两个。现在只在这里做一次，且失败不再抛裸
       Promise——控制台一条人话，说清影响面；本机记账不依赖云，不该看着像整个应用挂了。 */
    if (CONFIG.cloud && CONFIG.cloud.envId && wx.cloud) {
      var self = this;
      try {
        var p = wx.cloud.init({ env: CONFIG.cloud.envId, traceUser: true });
        if (p && typeof p.catch === "function") {
          p.catch(function (err) {
            self.globalData.cloudErr = String((err && (err.errMsg || err.message)) || err);
            console.warn("[cloud] 初始化失败 " + self.globalData.cloudErr
              + "：AI 识别 / 形象坊出图 / 晨报上报不可用；本机记账、待办、课表不受影响。"
              + "请到云开发控制台确认环境 " + CONFIG.cloud.envId + " 是否仍在（免费版会到期停用）");
          });
        }
      } catch (e) {
        this.globalData.cloudErr = String((e && e.message) || e);
      }
    }
  },

  /* 隐私授权同意入口（2026-10-26 用户真机反馈：导入导出只有剪贴板导出能用）
   读剪贴板 / 选文件都是隐私接口，用户没同意就直接 fail。
   自定义同意弹窗：任一隐私接口首次被调用 → 弹说明 →「同意并继续」放行，
   「暂不」则本次失败但状态可恢复。文案覆盖全部四类（弹窗全局唯一，
   换头像/存长图也会走到这里，不能只写导入导出） */
  /* 1.1.2 编译体检：全项目统一 ES5 写法（这里曾是唯一要 babel 转译的文件） */
  /* 版本L2（2026-11-01 真机证实）：**自定义隐私弹窗处理器整个摘除**。
*两轮真机复测（删小程序重进）官方弹窗一次都没出现过，而处理器注册明明
*是通的——自定义 wx.showModal 在 onNeedPrivacyAuthorization 回调里真机上
*不展示（fail 分支静默 resolve disagree），提示→重试→再提示死循环。
*官方行为：开发者**不注册** onNeedPrivacyAuthorization 时，未同意状态下
*调隐私接口由微信客户端弹**官方默认弹窗**（带《用户隐私保护指引》入口和
*「同意」按钮）——正是用户一直期待的「官方弹窗」。自定义层是唯一嫌疑变量，
*摘掉它，弹窗链路完全交给微信官方，我们只负责 ensure() 预触发和失败后的人话提示。 */
  watchPrivacy: function () {
    /* 有意留空：不再注册 onNeedPrivacyAuthorization，官方默认弹窗接管 */
  }
});

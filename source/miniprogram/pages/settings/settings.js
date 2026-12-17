var Theme = require("../../utils/theme.js");
/* 2026-11-01 用户：设置页的版本号读不出来（他上传的包号与这里显示的号对不上），
*干脆去掉这个显示。核实结论：resolveVersion 逻辑本身没坏——普通/严格模式下
*正式/体验/开发三种环境都能正确返回；真正的原因是 config.appVersion 这个
***手写基准号**停在 1.2.1，没人跟着上传版本走，于是「显示的号」和「包的号」
*永远对不上，看起来就像读不到。这类「维护者要记得改常量」的设计是坑，
*去掉比修好更可靠：版本号本来在微信后台「版本管理」里就能查，不受本机数据影响。
*
*影响面（已逐条核实）：
*· appVersion 全仓只有 3 处引用（config 定义 / 本页 data / 本页 wxml 一行文字），
*  删掉后没有任何测试或业务逻辑依赖它（tests/ 与 tools/ 里 0 引用）。
*· 「关于」这一行**保留**——它是全站唯一能打开《用户隐私保护指引》的入口，
*  只去掉右侧那行版本文字，onAbout 的弹窗与隐私政策跳转一字未动。
*· .set-ver 样式保留，因为「解析诊断」那行还在用它回显条数。 */

/* 设置总览（2026-10-25 版本A · 用户 R1 + R4）
*为什么要有这一页：原先「数据管理」「系统设置」挤在「我的」页里，主题还藏在
*系统设置内部，位置设置则只在晨记页点天气角标才进得去——三处设置散三个地方。
*现在统一收到首页入口下，五项一条一行：
*位置 / 数据管理 / 系统设置 / 主题 / 图库
*用户 10-25 追加要求：
*· 第一项就叫「位置」两个字，行内不写当前值（当前值进位置页里看）
*· 不要「应用」这种分组标题，也不要每行下面的说明文字，一条条列出来就行
*故本页不再读任何设置值，纯导航——少一层回显就少一处会和实际不同步的地方。
*（图库这行同理：当前用的是彩绘还是线稿，进图库页看选中态，不在行内回显）
 */
Page({
  // 纯导航页，没有业务数据；themeClass 为的是暗色主题下首帧就是对的底色（不闪白）
  data: { themeClass: Theme.pageClass(), diagCount: "" },

  onShow: function () {
    Theme.apply(this);
    /* 版本K：解析诊断条数回显 */
    var n = 0;
    try { var lg = wx.getStorageSync("pm_parse_errlog"); if (lg && lg.length) n = lg.length; } catch (e) {}
    this.setData({ diagCount: n ? n + " 条" : "" });
  },
  goLocation: function () { wx.navigateTo({ url: "/pages/location/location" }); },
  goData: function () { wx.navigateTo({ url: "/pages/data/data" }); },
  goSystem: function () { wx.navigateTo({ url: "/pages/system/system" }); },
  goTheme: function () { wx.navigateTo({ url: "/pages/theme/theme" }); },
  /* 2026-10-29 用户：图标分两类（彩绘 / 线稿）让用户自己选，入口放在设置里 */
  goIcons: function () { wx.navigateTo({ url: "/pages/icons/icons" }); },

  /* 解析诊断（版本K）：解析失败根因日志（环形20条）一键复制发开发者。
     版本L2：**写剪贴板本身也是隐私接口**——隐私没同意时它静默 fail，
     用户真机「点了没反应」。补 fail 分支：剪贴板失败改用 showModal 展示
     （弹窗不受隐私限制），保证任何状态下点这一行都有可见产出 */
  onParseDiag: function () {
    var logs = [];
    try { logs = wx.getStorageSync("pm_parse_errlog") || []; } catch (e) { logs = []; }
    if (!logs.length) {
      wx.showToast({ title: "暂无解析失败记录", icon: "none" });
      return;
    }
    wx.setClipboardData({
      data: JSON.stringify(logs),
      success: function () {
        wx.showToast({ title: "已复制 " + logs.length + " 条，发给开发者即可", icon: "none", duration: 2600 });
      },
      fail: function () {
        /* 剪贴板被隐私拦住（未同意）：弹窗展示原文，用户截图发回即可 */
        var text = JSON.stringify(logs);
        if (text.length > 900) text = text.slice(0, 900) + "…(截断)";
        wx.showModal({
          title: "解析诊断（" + logs.length + " 条，截图发我）",
          content: text,
          confirmText: "再试复制",
          cancelText: "知道了",
          success: function (m) {
            if (m.confirm) {
              wx.setClipboardData({
                data: JSON.stringify(logs),
                success: function () { wx.showToast({ title: "已复制", icon: "success" }); },
                fail: function () { wx.showToast({ title: "复制仍被拦，请截图", icon: "none", duration: 2400 }); }
              });
            }
          }
        });
      }
    });
  },

  /* 关于（2026-10-30 上线自检补）
*原来全站没有版本号，也没有任何地方能打开《用户隐私保护指引》——
*用户在隐私弹窗点了「暂不」之后，再想改主意就无路可走。
*不新建页面：微信 2.32.3 起有 wx.openPrivacyContract，打开的就是后台配置
*的那一份，比自建一页 html 更不容易和备案内容对不上。
*2026-11-01：标题里不再带版本号（用户要求去掉，见文件头说明），
*弹窗内容与隐私政策跳转保持不变。 */
  onAbout: function () {
    wx.showModal({
      title: "记录一夏",
      content: "一个本机优先的记录工具：记账、待办、习惯、课表。\n数据默认只存在你这台手机上，不上传、不共享。",
      confirmText: "隐私政策",
      cancelText: "知道了",
      success: function (m) {
        if (!m.confirm) return;
        if (!wx.openPrivacyContract) {
          wx.showToast({ title: "微信版本过低，升级后可查看", icon: "none", duration: 2200 });
          return;
        }
        wx.openPrivacyContract({
          fail: function () {
            /* 常见原因：小程序后台还没填《用户隐私保护指引》，接口无内容可开 */
            wx.showToast({ title: "隐私指引尚未配置，请联系开发者", icon: "none", duration: 2500 });
          }
        });
      }
    });
  }
});

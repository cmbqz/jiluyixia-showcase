/* 系统设置子页（2026-10-25 版本A · 用户 R4 迁移）
 只放「一句话记录是否走 AI 解析」这一个开关——原样从「我的」页搬来。
 刻意不放进来的两项（用户 10-25 确认）：
   · 推送提醒 → 留在「晨记」页。它和订阅消息授权绑在一起，挪走容易把授权
     流程弄断（订阅次数不会自动续，必须在该页再调一次 requestSubscribeMessage）。
   · 主题     → 用户要求单独成链接，直接进主题页，不塞进系统设置。
 */
var Store = require("../../utils/store.js");
var Theme = require("../../utils/theme.js");

Page({
  data: { aiOn: true, themeClass: Theme.pageClass() },

  onShow: function () {
    Theme.apply(this);
    var aiOn = true;
    try { aiOn = Store.getSetting("aiParseEnabled", true) !== false; } catch (e) { aiOn = true; }
    this.setData({ aiOn: aiOn });
  },

  /* AI 解析开关（关 = 只用本地规则引擎；AI 失败时无论开关都会自动兜底） */
  onToggleAI: function () {
    var v = !this.data.aiOn;
    this.setData({ aiOn: v });
    Store.setSetting("aiParseEnabled", v);
    wx.showToast({ title: v ? "AI 解析已开启" : "已切回本地解析", icon: "none" });
  }
});

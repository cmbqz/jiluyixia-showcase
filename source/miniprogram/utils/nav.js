/* 返回兜底（1.1.2-P1）：不引入 tabBar，用「一个家」代替导航层。
 问题：首页是唯一稳定返回点，但 wx.navigateBack 在页栈只有一层时会失败——
 从分享卡片、扫码、订阅消息直接进二级页，点返回就是「没反应」，用户只能杀进程。
 这类现象在真机上会被记成「功能坏了」，其实是页栈里没有上一页。
 规则很简单：有上一页就正常回；没有就回首页（reLaunch，栈里只剩首页，不会越积越深）。
 */
function back(fallback) {
  var pages = (typeof getCurrentPages === "function" && getCurrentPages()) || [];
  if (pages.length > 1) { wx.navigateBack(); return; }
  wx.reLaunch({ url: fallback || "/pages/home/home" });
}

function home() {
  wx.reLaunch({ url: "/pages/home/home" });
}

module.exports = { back: back, home: home };

/* 数据管理子页（2026-10-25 版本A · 用户 R4 迁移）
 内容从「我的」页整块搬来——只换了所在页面。
 2026-10-25 版本H（用户真机反馈，三处改）：
   1) A2「点导出备份没反应」——根因：showActionSheet 被放在
      exportAll()（Promise）+ writeFile（异步）之后才调，早已脱离用户点击的
      调用栈；iOS 上这类"非手势上下文"的原生弹层会静默失败，
      用户看到的就是"点了没反应"。改法：把 ActionSheet 提到 tap 的第一行同步弹出，
      用户先选"分享 / 剪贴板"，再去做打包和写文件。
      顺带修了第二个坑：shareFileMessage 的 fail 原本是空函数，
      用户取消分享就彻底没反馈——现在自动改存剪贴板并提示。
   2) H「没有清数据功能」——新增两级：清空记录（软删，进回收站，7 天可还原）
      与恢复出厂（硬删，含设置与档案，两次确认）。
   3) H「导入只能读剪贴板，且说剪贴板没内容」——改成双通道：
      优先「从聊天里选备份文件」(wx.chooseMessageFile)，剪贴板退居备选；
      剪贴板读取失败也给出明确提示，不再一句"剪贴板里没有备份"糊过去。
 备份口径：含编号/修为/勋章/头像与全部设置，换机导入即续号。
 */
var Store = require("../../utils/store.js");
var Privacy = require("../../utils/privacy.js");
var CsvOut = require("../../utils/csvout.js");
var Checkup = require("../../utils/checkup.js");
var S = require("../../utils/savinglib.js");
var Sch = require("../../utils/schedule.js");
var Theme = require("../../utils/theme.js");

function pad(n) { return n < 10 ? "0" + n : "" + n; }

/* 失败要看得见（2026-10-26 用户真机反馈修正）：
 之前每个 fail 分支都只写一句"读不到剪贴板"甚至空注释，
 真正的 errMsg（隐私未授权 / scope 未声明 / 无权限）全被吞掉，
 用户看到的就是"点了没反应"，开发者也无从下手。 */
function errBox(title, e, hint) {
  var raw = String((e && (e.errMsg || e.message)) || "未知错误");
  var nice = Privacy.friendly(e);
  wx.showModal({
    title: title,
    content: (nice || raw) + "\n\n错误详情：" + raw + (hint ? "\n" + hint : ""),
    showCancel: false,
    confirmText: "知道了"
  });
}
function isCancel(e) { return /cancel/i.test(String((e && e.errMsg) || "")); }

/* 从任意文本里抠出 JSON 对象：
 剪贴板常带前后空行、BOM，甚至是从聊天里复制来的多余文字，
 直接 JSON.parse 会失败得莫名其妙。先按首个 { 到最后一个 } 截一段再解析。 */
function extractJson(text) {
  var s = String(text || "").replace(/^\uFEFF/, "").trim();
  if (!s) return null;
  var a = s.indexOf("{");
  var b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) {
    try { return JSON.parse(s); } catch (e2) { return null; }
  }
}

Page({
  onShow: function () {
    Theme.apply(this); },
  data: {
    themeClass: Theme.pageClass(),
    ckOpen: false,          /* 体检结果弹层 */
    ckGroups: [],
    ckTotal: 0,
    ckScanned: false,       /* 区分「还没扫」与「扫了但很干净」——两种都要给话 */
    ckBusy: false
  },

  goTrash: function () { wx.navigateTo({ url: "/pages/trash/trash" }); },
  goBillImport: function () { wx.navigateTo({ url: "/pages/billimport/billimport" }); },
  /* 习惯打卡已从这里迁走（2026-10-25 版本A）：它是个每天要用的功能，
     不该待在「数据管理」这种备份页面里。现挂在首页「今日习惯」卡片上。 */

  /* ---------- 数据体检（1.1.2-P2） ----------
   用户 10-28 举的例子是「欠款删了，待办里还有一条」。P0 修的是「以后不再产生」，
   靠宿主删除时反查血缘；但已经产生的那批没人会去清——宿主已经没了，
   没有任何事件能触发清理。用户既看不懂那条待办从哪来，也不知道能不能删。
   这里给一次性出口：扫 → 说清每条为什么对不上 → 一键清。 */
  _collect: function () {
    return Store.listEvents().then(function (events) {
      return {
        events: events,
        debts: Store.getSetting("debts", []) || [],
        savings: S.list(),
        schedules: Sch.list()
      };
    });
  },

  onCheckup: function () {
    var self = this;
    if (this.data.ckBusy) return;
    this.setData({ ckBusy: true });
    this._collect().then(function (input) {
      var r = Checkup.scan(input);
      self.setData({ ckBusy: false, ckScanned: true, ckGroups: r.groups, ckTotal: r.total });
      if (!r.total) {
        /* 干净也要给话——只弹「没发现问题」比什么都不弹好，
           否则用户不知道是扫过了还是没扫 */
        wx.showModal({
          title: "检查完了",
          content: "没有发现对不上的记录。待办和欠款、攒钱、课表、习惯的关联都是通的。",
          showCancel: false, confirmText: "好"
        });
        return;
      }
      self.setData({ ckOpen: true });
    }).catch(function (e) {
      self.setData({ ckBusy: false });
      errBox("体检失败", e);
    });
  },

  onCheckupClose: function () { this.setData({ ckOpen: false }); },
  /* 弹层主体拦冒泡（空串 catchtap 在真机上不拦，10-28 已吃过这个亏） */
  noop: function () { },

  /* 清悬空指针：只清编号，不动欠款/攒钱记录本身——用户看到的是钱，不是内部 id */
  _clearPointers: function (groups) {
    var ids = {}, any = false;
    (groups || []).forEach(function (g) {
      if (g.fix !== "clearPointer") return;
      g.items.forEach(function (it) { ids[it.id] = 1; any = true; });
    });
    if (!any) return;
    var debts = Store.getSetting("debts", []) || [];
    var dChanged = false;
    var nextD = debts.map(function (d) {
      if (d.todoId && ids[d.id + "|todoId"]) { dChanged = true; return Object.assign({}, d, { todoId: "" }); }
      return d;
    });
    if (dChanged) Store.setSetting("debts", nextD);

    var svChanged = false;
    var SVP = ["planTodoId", "dueTodoId"];   /* 不写成 `{` 后紧跟 `["` —— W13c 护栏会误判成计算属性键 */
    var nextS = S.list().map(function (s) {
      var o = Object.assign({}, s);
      SVP.forEach(function (f) {
        if (o[f] && ids[s.id + "|" + f]) { o[f] = ""; svChanged = true; }
      });
      return o;
    });
    if (svChanged) S.saveAll(nextS);
  },

  onCheckupClean: function () {
    var self = this;
    if (this.data.ckBusy) return;
    var groups = this.data.ckGroups || [];
    var total = this.data.ckTotal || 0;
    if (!groups.length) return;
    wx.showModal({
      title: "清理 " + total + " 条",
      content: "只会清掉这些对不上的关联，账目和正常待办都不动。清完不可撤销。",
      confirmText: "清理",
      confirmColor: "#E2604C",
      success: function (m) {
        if (!m.confirm) return;
        self.setData({ ckBusy: true });
        var jobs = [];
        groups.forEach(function (g) {
          if (g.fix !== "delete") return;
          g.items.forEach(function (it) { jobs.push(Store.deleteEvent(it.id)); });
        });
        Promise.all(jobs).then(function () {
          self._clearPointers(groups);
          return self._collect();
        }).then(function (input) {
          var r = Checkup.scan(input);
          self.setData({ ckBusy: false, ckGroups: r.groups, ckTotal: r.total, ckOpen: r.total > 0 });
          wx.showToast({ title: "已清理 " + total + " 条", icon: "none" });
        }).catch(function (e) {
          self.setData({ ckBusy: false });
          errBox("清理失败", e);
        });
      }
    });
  },

  /* 导出：先问「分享文件 / 复制剪贴板」，再打包。
   顺序不能反——ActionSheet 必须留在点击的调用栈里，否则 iOS 上不弹。 */
  onExport: function () {
    var self = this;
    var canShare = !!(wx.canIUse && wx.canIUse("shareFileMessage"));
    var items = canShare ? ["分享备份文件", "复制到剪贴板"] : ["复制到剪贴板"];
    wx.showActionSheet({
      itemList: items,
      success: function (res) {
        var wantShare = canShare && res.tapIndex === 0;
        /* 全同步链路（2026-10-26）：打包 → 写文件 → 分享，全在点击的这一轮里走完。
           以前 exportAll() 返回 Promise，_dump 落在微任务里，wx.shareFileMessage
           脱离用户手势上下文，iOS 上共享面板不弹、只报 fail。 */
        var data;
        try {
          data = Store.exportAllSync();
        } catch (e) {
          errBox("导出失败", e);
          return;
        }
        self._dump(data, wantShare);
      },
      fail: function () { /* 用户划掉，不提示 */ }
    });
  },

  /* 写本地 JSON 文件 → 分享；任何一步掉链子都兜回剪贴板，导出不断链。
   2026-10-26 修正：改用 writeFileSync —— 异步写成功后回调里再调
   shareFileMessage 已经脱离用户点击栈，iOS 上会直接 fail。 */
  _dump: function (data, wantShare) {
    var text = JSON.stringify(data);

    /* 只要剪贴板就没必要落文件——省一次磁盘写入，也少一个失败点 */
    if (!wantShare) { this._toClip(text, "备份已复制到剪贴板"); return; }

    var self = this;
    var d = new Date();
    /* 用 .txt 而不是 .json：微信「转发文件」对扩展名有限制，
       .json 不在常见可转发类型里，会在分享阶段直接失败；
       内容仍是 JSON，导入时按内容解析，跟扩展名无关。 */
    var name = "backup-" + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
             + "-" + pad(d.getHours()) + pad(d.getMinutes()) + ".txt";
    var filePath = wx.env.USER_DATA_PATH + "/" + name;

    try {
      wx.getFileSystemManager().writeFileSync(filePath, text, "utf8");
    } catch (e) {
      errBox("备份文件写入失败", e, "已改为复制到剪贴板，内容不会丢。");
      this._toClip(text, "已存剪贴板");
      return;
    }
    wx.shareFileMessage({
      filePath: filePath,
      fileName: name,
      success: function () { wx.showToast({ title: "已发送", icon: "success" }); },
      fail: function (e) {
        /* 用户划掉分享：只说一句，不打搅 */
        if (isCancel(e)) { self._toClip(text, "分享取消，已存剪贴板"); return; }
        errBox("分享文件失败", e, "已改为复制到剪贴板，内容不会丢。");
        self._toClip(text, "已存剪贴板");
      }
    });
  },

  /* 导出账目 CSV（2026-10-26 用户：要能导进别的记账软件）
   和「导出备份」是两件事：备份是 JSON，只有本小程序认；
   这份是通用表头 + UTF-8 BOM，随手记/挖财/Excel 都能直接读。
   全程同步——shareFileMessage 必须留在点击的调用栈里，否则 iOS 不弹。 */
  onExportCsv: function () {
    var self = this;
    var data;
    try { data = Store.exportAllSync(); } catch (e) { errBox("导出失败", e); return; }
    var evs = (data && data.events) || [];
    var n = CsvOut.countOf(evs);
    if (!n) { wx.showToast({ title: "还没有账目可以导出", icon: "none" }); return; }

    var name = CsvOut.fileName();
    var filePath = wx.env.USER_DATA_PATH + "/" + name;
    var text = CsvOut.withBom(CsvOut.ledgerCsv(evs));

    try {
      wx.getFileSystemManager().writeFileSync(filePath, text, "utf8");
    } catch (e) {
      errBox("账目文件写入失败", e, "已改为复制到剪贴板，粘贴到表格里一样能用。");
      this._toClip(text, "已存剪贴板");
      return;
    }
    if (!(wx.canIUse && wx.canIUse("shareFileMessage"))) {
      this._toClip(text, "已存剪贴板（" + n + " 条）");
      return;
    }
    wx.shareFileMessage({
      filePath: filePath,
      fileName: name,
      success: function () { wx.showToast({ title: "已发送（" + n + " 条）", icon: "none" }); },
      fail: function (e) {
        if (isCancel(e)) { self._toClip(text, "分享取消，已存剪贴板"); return; }
        errBox("分享 CSV 失败", e, "已改为复制到剪贴板，粘贴到表格里一样能用。");
        self._toClip(text, "已存剪贴板");
      }
    });
  },

  /* 剪贴板兜底：导出链路的最后一道，失败也要说人话 */
  _toClip: function (text, tip) {
    wx.setClipboardData({
      data: text,
      success: function () { wx.showToast({ title: tip, icon: "none" }); },
      fail: function (e) { errBox("复制到剪贴板失败", e); }
    });
  },

  /* 导入：先选来源，再各自读取 → 统一走 _confirmImport */
  onImport: function () {
    var self = this;
    wx.showActionSheet({
      itemList: ["从聊天里选备份文件", "从剪贴板导入"],
      success: function (res) {
        if (res.tapIndex === 0) self._importFromFile();
        else self._importFromClipboard();
      },
      fail: function () { /* 取消 */ }
    });
  },

  /* 通道一：从微信会话里挑文件。
   小程序没有通用文件系统，这是唯一能拿到用户自己导出的文件的口子：
   用户需先把账单/备份文件发到「文件传输助手」，再回这里选。
   chooseMessageFile 是隐私接口 —— 先确保授权，否则真机上必然 fail。 */
  _importFromFile: function () {
    var self = this;
    Privacy.ensure().then(function (ok) {
      if (!ok) {
        wx.showToast({ title: "需要先同意隐私授权才能选文件", icon: "none", duration: 2600 });
        return;
      }
      wx.chooseMessageFile({
        count: 1,
        type: "file",
        extension: ["json", "txt", "csv"],
        success: function (r) {
          var f = (r.tempFiles && r.tempFiles[0]) || null;
          if (!f) { wx.showToast({ title: "没选到文件", icon: "none" }); return; }
          wx.showLoading({ title: "读取中", mask: true });
          wx.getFileSystemManager().readFile({
            filePath: f.path,
            encoding: "utf8",
            success: function (rr) {
              wx.hideLoading();
              self._confirmImport(String((rr && rr.data) || ""));
            },
            fail: function (e) {
              wx.hideLoading();
              errBox("文件读不出来", e);
            }
          });
        },
        fail: function (e) {
          if (isCancel(e)) return;
          errBox("选文件失败", e);
        }
      });
    });
  },

  /* 通道二：剪贴板。iOS 16+ 首次读会弹「允许粘贴」，用户拒了就走 fail。
   getClipboardData 同样是隐私接口，先过授权。 */
  _importFromClipboard: function () {
    var self = this;
    Privacy.ensure().then(function (ok) {
      if (!ok) {
        wx.showToast({ title: "需要先同意隐私授权才能读剪贴板", icon: "none", duration: 2600 });
        return;
      }
      wx.getClipboardData({
        success: function (res) { self._confirmImport(String((res && res.data) || "")); },
        fail: function (e) {
          if (isCancel(e)) return;
          errBox("读不到剪贴板", e, "可以改用「从聊天里选备份文件」。");
        }
      });
    });
  },

  /* 解析 → 体检 → 二次确认 → 落库（三个来源共用） */
  _confirmImport: function (text) {
    var data = extractJson(text);
    if (!data || !Array.isArray(data.events)) {
      wx.showToast({ title: "没找到备份内容", icon: "none" });
      return;
    }
    wx.showModal({
      title: "确认导入备份",
      /* 2026-10-26：导入已从「整月覆盖」改为「按 id 合并」（用户确认），
         文案必须跟着改口径——原来写的"整月替换"会让用户误以为本机数据会没。 */
      content: "将导入 " + data.events.length + " 条记录"
        + (data.profile ? "，并恢复档案（编号/修为/勋章）" : "")
        + "。\n\n本机已有的记录不会被删除，同一份备份重复导入也不会产生重复。"
        + "\n想彻底回到这份备份的状态，请先「清空记录」再导入。",
      confirmText: "确认导入",
      cancelText: "先不导入",
      confirmColor: "#E15D6E",
      success: function (m) {
        if (!m.confirm) return;
        Store.importAll(data).then(function (r) {
          /* 合并式导入要讲清「新增几条 / 更新几条」，否则用户看不出本机数据还在不在 */
          var msg = "导入完成：新增 " + (r.added || 0) + " 条";
          if (r.replaced) msg += "，更新 " + r.replaced + " 条";
          wx.showToast({ title: msg, icon: "none", duration: 2400 });
          /* 回首页，让全局数据（经验/昵称）重新走一遍 onShow 回显 */
          setTimeout(function () { wx.navigateBack({ delta: 2 }); }, 600);
        }).catch(function (e) {
          wx.showToast({ title: (e && e.message) ? e.message : "备份格式不对", icon: "none" });
        });
      }
    });
  },

  /* 清空记录：软删全部 → 进回收站，7 天内可还原。
   习惯设置一起清（2026-10-26 用户反馈：只清事件不清规则，习惯页照样列着） */
  onClear: function () {
    var self = this;
      Store.countEvents().then(function (n) {
        var hn = 0, jars = 0;
        try { hn = Object.keys(Store.getSetting("habitRules", {}) || {}).length; } catch (e) {}
        try { jars = (Store.getSetting("savings", []) || []).length; } catch (e2) {}
        if (!n && !hn && !jars) { wx.showToast({ title: "本来就没有记录", icon: "none" }); return; }
        wx.showModal({
          title: "清空全部记录",
          content: "将把 " + n + " 条记录移入回收站，并清掉 " + hn + " 个习惯设置"
            + (jars ? "、" + jars + " 个攒钱罐（罐与存取记录不进回收站）" : "")
            + "（7 天内可还原）；编号、修为与档案不受影响。\n建议先导出一份备份。确定吗？",
        confirmText: "清空",
        confirmColor: "#E15D6E",
        success: function (m) {
          if (!m.confirm) return;
          Store.clearRecords().then(function (r) {
            var msg = "已清空 " + r.events + " 条 / " + (r.habits || 0) + " 个习惯";
            if (r.savings) msg += " / " + r.savings + " 个攒钱罐";
            wx.showToast({ title: msg, icon: "none" });
          }).catch(function () {
            wx.showToast({ title: "清空失败", icon: "none" });
          });
        }
      });
    });
  },

  /* 恢复出厂：硬删。两次确认——这种按钮按下去就没了 */
  onReset: function () {
    var self = this;
    wx.showModal({
      title: "恢复出厂",
      content: "将删除全部记录、设置与档案（编号/修为/勋章），且无法还原。确定吗？",
      confirmText: "继续",
      confirmColor: "#E15D6E",
      success: function (m) {
        if (!m.confirm) return;
        wx.showModal({
          title: "最后确认",
          content: "真的清空所有数据？这一步之后就救不回来了。",
          confirmText: "全部删除",
          confirmColor: "#E15D6E",
          success: function (m2) {
            if (!m2.confirm) return;
            Store.resetAll().then(function (r) {
              wx.showToast({ title: "已恢复出厂", icon: "none" });
              setTimeout(function () { wx.navigateBack({ delta: 2 }); }, 600);
            }).catch(function () {
              wx.showToast({ title: "清空失败", icon: "none" });
            });
          }
        });
      }
    });
  }
});

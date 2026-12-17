/* 形象坊（FR-F1/F2）：修炼形象选择 + 上传照片炼化专属 Q 版分身。
 数据源 config.figures + 自定义分身（Store 设置 customFigure，云存储 fileID）；
 选择结果存 Store 设置 figure，首页 onShow 即时生效 */
var app = getApp();
var CONFIG = app.globalData.config;
var Store = require("../../utils/store.js");
var Theme = require("../../utils/theme.js");
var Privacy = require("../../utils/privacy.js");   /* 版本K：选图前确保隐私授权（删小程序重进后记录清空，不弹窗直接fail） */

/* 列表组装：自定义分身置顶（存在则优先展示），后接形象库四款 */
function buildFigures(custom) {
  var base = CONFIG.figures || [];
  return (custom && custom.img) ? [custom].concat(base) : base;
}

Page({
  data: {
    themeClass: Theme.pageClass(),
    figures: buildFigures(null),
    selectedKey: CONFIG.defaultFigure,
    uploading: false,
    hasCustom: false,
    /* W18：圆形裁剪层（拖动定位 + 滑杆缩放，用户确认方案）
     disp = 照片在屏幕上的适配矩形（contain），circle = 圆心/半径（屏幕坐标 px） */
    cropOpen: false, cropSrc: "",
    disp: { x: 0, y: 0, w: 0, h: 0 },
    circle: { cx: 0, cy: 0, r: 80 },
    cropMin: 30, cropMax: 200,
    cropBusy: false
  },

  onShow: function () {
    Theme.apply(this);
    this.refresh();
  },

  refresh: function () {
    var custom = Store.getSetting("customFigure", null);
    var key = Store.getSetting("figure", CONFIG.defaultFigure);
    this.setData({
      figures: buildFigures(custom),
      selectedKey: key,
      hasCustom: !!(custom && custom.img)
    });
  },

  onPick: function (e) {
    var key = e.currentTarget.dataset.key;
    if (!key || key === this.data.selectedKey) return;
    /* 输入校验：key 必须命中当前列表，否则静默忽略（脏数据不落存储） */
    var fig = this.data.figures.filter(function (f) { return f.key === key; })[0];
    if (!fig) return;
    Store.setSetting("figure", key);
    this.setData({ selectedKey: key });
    wx.showToast({ title: CONFIG.callout + "已换上「" + fig.name + "」", icon: "none" });
  },

  /* ---------- 上传照片炼化专属 Q 版（FR-F2） ----------
   选照片（压缩图，≤1MB 交给云函数）→ aiFigure 云函数：
   imgSecCheck 合规 → 视觉大模型 提特征 → 文生图模型 水墨 Q 版 → 云存储 fileID */
  onUpload: function () {
    if (this.data.uploading) return;
    if (!wx.cloud || !wx.cloud.callFunction) {
      wx.showToast({ title: "基础库过低，不支持云炼化", icon: "none" });
      return;
    }
    var self = this;
    /* 版本K：先确保隐私授权——未同意时弹授权窗（app.js onNeedPrivacyAuthorization），
     拒绝则止步于此，不再让 chooseMedia 静默 fail "privacy permission is not authorized" */
    Privacy.ensure().then(function (ok) {
      if (!ok) { wx.showToast({ title: "需要先同意隐私授权才能选照片", icon: "none", duration: 2600 }); return; }
      wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sizeType: ["compressed"],
      sourceType: ["album", "camera"],
      success: function (res) {
        var tempFile = res.tempFiles && res.tempFiles[0];
        if (!tempFile) return;
        /* W9d 复审 P2 修复：前端守卫与云函数上限对齐（5MB）——原 1MB 守卫把云函数
         的 5MB 放宽架空（用户选 1.4MB 照片在前端即被拒，根本走不到上传） */
        if (tempFile.size > 5 * 1024 * 1024) {
          wx.showToast({ title: "照片请小于 5MB", icon: "none" });
          return;
        }
        /* W18：不再直传 AI——先进圆形裁剪层（拖动定位 + 滑杆缩放），完成后再二选一 */
        self.openCrop(tempFile.tempFilePath);
      }
      });
    });
  },

  /* ---------- W18 圆形裁剪（拖动定位 + 滑杆缩放） ----------
   disp：照片 contain 适配屏幕后的显示矩形；circle：屏幕坐标圆心+半径。
   完成 → 反算原图裁剪方区 → canvas 2d 离屏 clip 圆形导出 PNG（≤1024px）→ 云存储 */
  openCrop: function (src) {
    var self = this;
    var win = wx.getSystemInfoSync();
    var maxW = win.windowWidth, maxH = win.windowHeight * 0.72;   /* 底部留滑杆/按钮区 */
    wx.getImageInfo({
      src: src,
      success: function (info) {
        var iw = info.width, ih = info.height;
        var k = Math.min(maxW / iw, maxH / ih);
        var w = Math.max(40, Math.floor(iw * k)), h = Math.max(40, Math.floor(ih * k));
        var disp = { x: Math.floor((maxW - w) / 2), y: Math.floor((maxH - h) / 2), w: w, h: h };
        var r = Math.floor(Math.min(w, h) * 0.35);
        self._imgW = iw; self._imgH = ih;
        self.setData({
          cropOpen: true, cropSrc: src,
          disp: disp,
          circle: { cx: Math.floor(disp.x + w / 2), cy: Math.floor(disp.y + h / 2), r: r },
          cropMin: 30,
          cropMax: Math.max(40, Math.floor(Math.min(w, h) / 2))
        });
      },
      fail: function () { self.uploadFail("照片读取失败"); }
    });
  },
  /* 圆心钳制：整圆必须落在照片显示矩形内 */
  _clampCircle: function (cx, cy, r) {
    var d = this.data.disp;
    cx = Math.min(Math.max(cx, d.x + r), d.x + d.w - r);
    cy = Math.min(Math.max(cy, d.y + r), d.y + d.h - r);
    if (d.w < 2 * r) cx = d.x + d.w / 2;
    if (d.h < 2 * r) cy = d.y + d.h / 2;
    return { cx: cx, cy: cy };
  },
  onCropTouchStart: function (e) {
    var t = e.touches && e.touches[0];
    if (!t) return;
    this._drag = { sx: t.clientX, sy: t.clientY, cx: this.data.circle.cx, cy: this.data.circle.cy };
  },
  onCropTouchMove: function (e) {
    var t = e.touches && e.touches[0];
    var d = this._drag;
    if (!t || !d) return;
    var c = this._clampCircle(d.cx + (t.clientX - d.sx), d.cy + (t.clientY - d.sy), this.data.circle.r);
    this.setData({ "circle.cx": Math.round(c.cx), "circle.cy": Math.round(c.cy) });
  },
  onCropTouchEnd: function () { this._drag = null; },
  onCropSlide: function (e) {
    var r = Number(e.detail.value) || this.data.circle.r;
    var c = this._clampCircle(this.data.circle.cx, this.data.circle.cy, r);
    this.setData({ circle: { cx: Math.round(c.cx), cy: Math.round(c.cy), r: r } });
  },
  cancelCrop: function () { if (!this.data.cropBusy) this.setData({ cropOpen: false, cropSrc: "" }); },
  /* 完成：反算原图方区 → canvas 圆形导出 → 上传 → 二选一 */
  finishCrop: function () {
    var self = this;
    if (this.data.cropBusy) return;
    var disp = this.data.disp, c = this.data.circle;
    var k = this._imgW / disp.w;                       /* 显示 → 原图 缩放比 */
    var sw = 2 * c.r * k;
    var sx = (c.cx - disp.x - c.r) * k, sy = (c.cy - disp.y - c.r) * k;
    /* 方区越界则平移回图内（圆已钳制，正常不触发；防御性兜底） */
    sx = Math.min(Math.max(0, sx), Math.max(0, this._imgW - sw));
    sy = Math.min(Math.max(0, sy), Math.max(0, this._imgH - sw));
    var out = Math.min(1024, Math.round(sw));          /* 输出 ≤1024px，省存储省流量 */
    this.setData({ cropBusy: true });
    var query = this.createSelectorQuery();
    query.select("#cropCanvas").fields({ node: true, size: true }).exec(function (res) {
      var node = res && res[0] && res[0].node;
      if (!node) { self.setData({ cropBusy: false }); self.uploadFail("裁剪组件初始化失败"); return; }
      node.width = out; node.height = out;
      var ctx = node.getContext("2d");
      var img = node.createImage();
      img.onload = function () {
        ctx.clearRect(0, 0, out, out);
        ctx.save();
        ctx.beginPath();
        ctx.arc(out / 2, out / 2, out / 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(img, sx, sy, sw, sw, 0, 0, out, out);
        ctx.restore();
        wx.canvasToTempFilePath({
          canvas: node,
          fileType: "png",
          destWidth: out, destHeight: out,
          success: function (r2) { self._uploadCropped(r2.tempFilePath); },
          fail: function (e2) {
            self.setData({ cropBusy: false });
            self.uploadFail("裁剪导出失败", (e2 && e2.errMsg) || "");
          }
        }, self);
      };
      img.onerror = function () {
        self.setData({ cropBusy: false });
        self.uploadFail("照片加载失败");
      };
      img.src = self.data.cropSrc;
    });
  },
  _uploadCropped: function (tempPath) {
    var self = this;
    wx.cloud.uploadFile({
      cloudPath: "figures/custom-" + Date.now() + "-" + Math.floor(Math.random() * 10000) + ".png",
      filePath: tempPath,
      success: function (up) { self._afterCropUpload(up.fileID); },
      fail: function (err) {
        self.setData({ cropBusy: false });
        self.uploadFail("照片上传失败", (err && err.errMsg) || "");
      }
    });
  },
  /* W18：来源二选一（用户确认）——AI 炼化（现有链路，输入换成裁剪图）或 直接使用 */
  _afterCropUpload: function (fileID) {
    var self = this;
    self.setData({ cropBusy: false, cropOpen: false, cropSrc: "" });
    wx.showActionSheet({
      itemList: ["AI 炼化成水墨 Q 版", "直接使用这张图"],
      success: function (r) {
        if (r.tapIndex === 0) {
          self.setData({ uploading: true });
          self.refine(fileID);                      /* 现有炼化链路全保留；成功后清理中转图 */
        } else {
          self._useDirect(fileID);
        }
      },
      fail: function () {
        /* 用户取消二选一：裁剪图已是上传态，删掉防垃圾文件（best-effort） */
        self._delCloud(fileID);
      }
    });
  },
  /* 直接使用：安全检查（verify 分支不依赖 API Key）→ 存为分身 */
  _useDirect: function (fileID) {
    var self = this;
    this.setData({ uploading: true });
    wx.cloud.callFunction({
      name: "aiFigure",
      data: { action: "verify", fileID: fileID },
      success: function (res) {
        var r = res && res.result;
        self.setData({ uploading: false });
        if (r && r.ok) {
          /* W18-R 修正 P2：checked=false 说明 imgSecCheck 服务不可用被放行（fail-open 既有口径），
           不阻断使用，但轻声提示让用户知情，不再无声无息 */
          if (r.checked === false) {
            wx.showToast({ title: "安全服务暂不可用，本图未经检测", icon: "none", duration: 2600 });
          }
          var custom = { key: "custom", name: "专属分身", img: fileID, desc: "自定义圆形分身（原图直用）" };
          Store.setSetting("customFigure", custom);
          Store.setSetting("figure", "custom");
          self.refresh();
          wx.showToast({ title: CONFIG.callout + "分身已换上！", icon: "success" });
        } else if (r && (r.err === "risky-content" || String(r.err || "").indexOf("risky") >= 0)) {
          self.uploadFail("照片内容不适合做分身，换一张试试");
          self._delCloud(fileID);
        } else {
          self.uploadFail("检查未通过：" + ((r && r.err) || "未知原因"));
          self._delCloud(fileID);
        }
      },
      fail: function (err) {
        self.setData({ uploading: false });
        self.uploadFail("检查服务无响应，稍后再试", (err && err.errMsg) || "");
        self._delCloud(fileID);
      }
    });
  },

  /* W18-R 修正 P3：删除死参数 base64Fallback（W18 起唯一调用点只传 fileID，base64 分支不可达；
   云函数侧 imageBase64 入参保留未动）。同时补齐失败路径的中转图清理（此前仅成功路径清理）。 */
  refine: function (fileID) {
    var self = this;
    var data = { action: "create" };
    if (fileID) data.fileID = fileID;             /* W5b 主路径：云存储 fileID */
    wx.cloud.callFunction({
      name: "aiFigure",
      data: data,
      success: function (res) {
        var r = res && res.result;
        if (r && r.ok && r.fileID) {
          var custom = {
            key: "custom",
            name: "专属分身",
            img: r.fileID,
            desc: "由照片炼化的水墨 Q 版分身"
          };
          Store.setSetting("customFigure", custom);
          Store.setSetting("figure", "custom");
          self.refresh();
          self._delCloud(fileID);   /* 中转图清理（best-effort） */
          wx.showToast({ title: CONFIG.callout + "分身炼成！", icon: "success" });
        } else if (r && (r.err === "no-subject" || r.err === "no-person")) {
          /* W7d/W10：照片没有可炼化主体（纯风景/杂物），不进生图；人物/宠物/植物均可 */
          self.uploadFail("照片里没有找到可炼化的主体，人物、宠物、植物都可以");
          self._delCloud(fileID);
        } else if (r && r.err === "risky-content") {
          self.uploadFail("照片内容不适合炼化，换一张试试");
          self._delCloud(fileID);
        } else if (r && r.err === "not-configured") {
          self.uploadFail("炼化炉未点火（云函数未配 Key）");
          self._delCloud(fileID);
        } else if (r && r.err === "figure-verify-failed") {
          /* W11f B：3 次炼制全被校验拦截（文生图模型 服务端间歇性漂移）——
           明确告知稍后再试，绝不展示坏图 */
          self.uploadFail("炼制拥堵，这会儿画不像，过一会儿再试试");
          self._delCloud(fileID);
        } else if (r && r.err) {
          /* 诊断透传：云函数真实错误码随弹窗可见，真机截图即可定位 */
          self.uploadFail("炼化失败：" + String(r.err).slice(0, 20), String(r.err).slice(0, 120));
          self._delCloud(fileID);
        } else {
          self.uploadFail("炼化失败，稍后再试");
          self._delCloud(fileID);
        }
      },
      fail: function (err) {
        /* 诊断透传：callFunction fail 的 errMsg（超时/未部署/网络）不再吞掉 */
        self.uploadFail("炼化炉无响应，检查网络", (err && err.errMsg) || "");
        self._delCloud(fileID);
      },
      complete: function () { self.setData({ uploading: false }); }
    });
  },
  /* W18-R 修正 P3：统一中转图清理入口（best-effort，失败静默） */
  _delCloud: function (fileID) {
    if (fileID && wx.cloud && wx.cloud.deleteFile) wx.cloud.deleteFile({ fileList: [fileID] });
  },

  uploadFail: function (msg, detail) {
    this.setData({ uploading: false });
    wx.showToast({ title: msg, icon: "none" });
    if (detail) {
      console.warn("[figure] refine fail detail:", detail);
      wx.showModal({ title: "炼化失败详情", content: String(detail), showCancel: false });
    }
  }
});

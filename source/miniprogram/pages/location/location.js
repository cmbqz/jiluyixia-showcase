/* 设置位置（2026-10-25 版本B · 用户 R1）
 三级：省 → 市 → 区县，数据来自内嵌的 utils/regiondata.js（离线、免密钥）。
 关键设计：**区县只用于选择，天气必须落到中央气象台的站点上**。
 全国 2978 个区县，官方站表只有 2000 多站，不是每个区县都有独立站。
 所以取数按四层回退，并把实际用的站点明示在页面上：
   ① 区县名与站名一致        → 用区县站，「实时取数：番禺」
   ② 区县无站、市名能对上     → 用市站，并注明「番禺无独立气象站」
   ③ 站名包含区县名（模糊）   → 用该站
   ④ 都落空                  → 用省内第一站兜底
 不明示的话，用户选了「番禺」却看到全市天气，会以为定位坏了。
 */
var Region = require("../../utils/regiondata.js");
var Weather = require("../../utils/weather.js");
var Store = require("../../utils/store.js");
var Nav = require("../../utils/nav.js");   /* 1.1.2-P1：无上一页时回首页 */
var Theme = require("../../utils/theme.js");

/* 去掉行政区划后缀，便于「广东省 / 广东」「番禺区 / 番禺」互相对上 */
function norm(s) {
  return String(s || "").replace(/省|市|区|县|自治区|自治州|地区|盟|特别行政区|回族|维吾尔|壮族|自治/g, "");
}

Page({
  onShow: function () {
    Theme.apply(this); },
  data: {
    themeClass: Theme.pageClass(),
    current: "北京",      /* 页头大字：当前生效的位置 */
    loading: true,
    err: "",
    range: [[], [], []],
    idx: [0, 0, 0],
    picked: "",           /* 选择器里当前选中的组合 */
    stationHint: "",      /* 实际取数站点说明 */
    manual: ""
  },

  onLoad: function () {
    var saved = null;
    try { saved = Store.getSetting("location", null); } catch (e) { saved = null; }
    var city = "北京";
    try { city = Store.getSetting("city", "北京") || "北京"; } catch (e2) { city = "北京"; }

    var sel = (saved && saved.province)
      ? { province: saved.province, city: saved.city, district: saved.district }
      : this.guessFromCity(city);

    var cols = Region.columns(sel);
    this.setData({
      current: (saved && saved.province) ? Region.label(saved) : city,
      range: cols.range,
      idx: cols.idx,
      picked: Region.label({
        province: cols.range[0][cols.idx[0]],
        city: cols.range[1][cols.idx[1]],
        district: cols.range[2][0]
      }),
      loading: false
    });
    this._sel = {
      province: cols.range[0][cols.idx[0]],
      city: cols.range[1][cols.idx[1]],
      district: cols.range[2][0] || ""
    };
    this.loadDirectory();
  },

  /* 老用户只存了城市名（"广州"）：反查出省/市，让选择器停在合理位置。
   查不到就用第一个省打头，不影响手动输入。 */
  guessFromCity: function (city) {
    var p = Region.provinces();
    for (var i = 0; i < p.length; i++) {
      var cs = Region.citiesOf(p[i]);
      for (var j = 0; j < cs.length; j++) {
        if (norm(cs[j]) === norm(city)) return { province: p[i], city: cs[j], district: (Region.districtsOf(p[i], cs[j])[0] || "") };
      }
      if (norm(p[i]) === norm(city)) {
        var c0 = cs[0] || "";
        return { province: p[i], city: c0, district: (Region.districtsOf(p[i], c0)[0] || "") };
      }
    }
    return { province: p[0], city: Region.citiesOf(p[0])[0], district: "" };
  },

  loadDirectory: function () {
    var self = this;
    Weather.getStationDirectory().then(function (dir) {
      self._dir = dir;
      self.refreshStation();
    }).catch(function () {
      /* 站表拿不到：不阻断保存，但明确告诉用户"位置存了、天气可能仍按城市名取" */
      self.setData({ err: "气象站表没取到（可能是网络或域名未配置），位置仍可保存，天气会按城市名兜底" });
    });
  },

  /* 区县 → 气象站（四层回退），并把结果明示出来 */
  refreshStation: function () {
    var sel = this._sel;
    if (!sel) return;
    if (!this._dir) { this.setData({ stationHint: "正在匹配气象站…" }); return; }
    var dir = this._dir;
    var prov = (dir.provinces || []).filter(function (p) { return norm(p.name) === norm(sel.province); })[0];
    if (!prov) {
      this.setData({ stationHint: "该省不在官方站表内，天气将按城市名兜底" });
      this._station = "";
      return;
    }
    var cands = prov.cities || [];
    var d = norm(sel.district);

    var exactD = d ? cands.filter(function (c) { return norm(c) === d; })[0] : null;
    if (exactD) { this._station = exactD; this.setData({ stationHint: "实时取数：" + exactD }); return; }

    var byCity = cands.filter(function (c) { return norm(c) === norm(sel.city); })[0];
    if (byCity) {
      this._station = byCity;
      this.setData({ stationHint: "实时取数：" + byCity + (sel.district ? "（" + sel.district + "无独立气象站）" : "") });
      return;
    }

    var fuzzy = d ? cands.filter(function (c) { return c.indexOf(sel.district) >= 0 || (norm(c) && sel.district.indexOf(norm(c)) >= 0); })[0] : null;
    if (fuzzy) { this._station = fuzzy; this.setData({ stationHint: "实时取数：" + fuzzy }); return; }

    this._station = cands[0] || "";
    this.setData({ stationHint: this._station ? "实时取数：" + this._station + "（按全省首站兜底）" : "" });
  },

  /* 三列联动：改哪一列，就把后面的列重建并归零 */
  onCol: function (e) {
    var col = e.detail.column;
    var val = e.detail.value;
    var idx = this.data.idx.slice();
    var range = this.data.range;
    idx[col] = val;

    if (col === 0) {
      var cs = Region.citiesOf(range[0][val]);
      range = [range[0], cs, Region.districtsOf(range[0][val], cs[0])];
      idx = [val, 0, 0];
    } else if (col === 1) {
      range = [range[0], range[1], Region.districtsOf(range[0][idx[0]], range[1][val])];
      idx = [idx[0], val, 0];
    }
    this.setData({ range: range, idx: idx });
  },

  /* 2026-10-25 用户 F2：选番禺区却显示「荔湾区无独立气象站」。
   根因：确定时用的是旧 range 的第 2/3 列（列还没重建完），索引对上了、名字却错位。
   现在按 v 重新取名字，并把三列一起重建，保证"看到的就是选中的"。
   另外：选完即保存（用户要求），底部按钮只留给手动输入用。 */
  onPick: function (e) {
    var v = e.detail.value || [0, 0, 0];
    var provs = this.data.range[0] || Region.provinces();
    var prov = provs[v[0]] || "";
    var cs = Region.citiesOf(prov);
    var city = cs[v[1]] || "";
    var ds = Region.districtsOf(prov, city);
    var sel = { province: prov, city: city, district: ds[v[2]] || "" };

    this._sel = sel;
    this.setData({
      range: [provs, cs, ds],
      idx: [v[0], v[1], 0],
      picked: Region.label(sel)
    });
    this.refreshStation();
    this.persist(sel);
  },

  /* 选完直接落库：location（三级）+ city（晨记与推送仍按城市名取数，必须一起写） */
  persist: function (sel) {
    if (!sel || !sel.province) return;
    var station = this._station || sel.city;
    Store.setSetting("location", {
      province: sel.province, city: sel.city, district: sel.district, station: station
    });
    Store.setSetting("city", station);
    this.setData({ current: Region.label(sel) });
    wx.showToast({ title: "已保存：" + (station || sel.city), icon: "none" });
  },

  onManual: function (e) { this.setData({ manual: e.detail.value }); },

  onSave: function () {
    var manual = String(this.data.manual || "").trim().slice(0, 12);
    if (manual) {
      /* 手动输入优先：存城市名，清掉三级结构（否则设置页会回显旧结构） */
      Store.setSetting("city", manual);
      try { Store.setSetting("location", null); } catch (e) {}
      wx.showToast({ title: "已保存：" + manual, icon: "none" });
      setTimeout(function () { Nav.back(); }, 500);
      return;
    }

    /* 列表里选中的项在 onPick 时已经自动保存过了，这里只管手动输入 */
    if (!this._sel || !this._sel.province) { wx.showToast({ title: "先选一个位置，或手动输入", icon: "none" }); return; }
    this.persist(this._sel);
    setTimeout(function () { Nav.back(); }, 500);
  }
});

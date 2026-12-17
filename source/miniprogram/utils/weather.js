/* ============================================================
 weather.js v2.2 —— 天气服务（双数据源 + 截止时间 + 缓存防毒化 + 解包双形状兼容）
  v2.2（2026-10-02）：fetchNMC 解包双形状兼容（第二十六轮 P1 修正）——
        真实接口为信封 {msg,code,data:{real,...}}（curl + Node 真实 HTTP 双验证），
        取 .data 为内层；裸 payload {real,...} 直接用（自查用例形状）。两种形状
        统一收敛，空/缺 real 一律 throw 走降级。详见 fetchNMC 内注释。
        顺带：pm_geo_cache 命中前校验坐标结构（垃圾 geo 会令 forecast URL
        带 undefined 坐标 → 400 → 备用源失效至 TTL）。
  v2.1（2026-10-01）：站码表换 _v2 键逃逸旧毒化缓存、空表不落缓存、
        缓存命中前校验结构、34 省限并发 6 拉取、双源加截止时间
        （修复：官方源慢/卡时首页天气长时间空白）
 ★ 默认源：中央气象台（中国气象局官方，www.nmc.cn）
    链路：省市站码列表 → 官方实时+预报
    实测接口：
      /f/rest/province              省列表（code + name）
      /f/rest/province/{code}       省内城市站码
      /rest/weather?stationid={xx}  官方天气（real + predict）
    省市站码全表本地缓存 7 天，天气缓存 30 分钟。
 ★ 备用源：Open-Meteo（免密钥），官方源失败时自动兜底。
 对外签名：
   fetchWeather(city)            → Promise<weather>   按城市名
   fetchWeatherByLocation()      → Promise<weather>   按定位（先 wx.getLocation）
 返回结构（两个源统一）：
   { city, source, publishTime, current:{temperature_2m}, text, suggestion }
 上线合规口径（W-7 真机修正 2026-10-11）：
   request 合法域名只需配 https://www.nmc.cn（国内、有 ICP 备案）。
   Open-Meteo / bigdatacloud 为境外源，无 ICP 备案无法加入白名单——
   真机/正式版上这两个备用源必然被拦（fail 静默走完降级链），仅开发者工具
   「不校验合法域名」时可用。页面实际调用只有 fetchWeather(city)，主源 NMC
   命中后不触达境外源；W-7 症状（晨报/首页天气空）根因即合法域名未配置。
 ============================================================ */

var NMC = "https://www.nmc.cn";
var GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
var FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
var REVERSE_URL = "https://api.bigdatacloud.net/data/reverse-geocode-client";

function request(url){
  return new Promise(function(resolve, reject){
    wx.request({
      url: url, method: "GET", timeout: 15000,
      success: function(res){ res.statusCode === 200 ? resolve(res.data) : reject(new Error("HTTP " + res.statusCode)); },
      fail: function(){ reject(new Error("网络请求失败")); }
    });
  });
}

function readCache(key){
  try { return wx.getStorageSync(key) || null; } catch(e){ return null; }
}
function writeCache(key, val){
  try { wx.setStorageSync(key, val); } catch(e){}
}
function fresh(entry, ttlMs){
  return entry && (Date.now() - entry.at) < ttlMs ? entry.data : null;
}

/* 规则（2026-10-01 第二十三轮）：「成功但空」不得当成功。
 天气缓存命中前必须校验内容非空且结构正确，否则当作未命中走重拉/降级 */
function validWeather(w){
  return !!(w && w.current && typeof w.text === "string");
}

/* 限并发执行（NMC 站码表 34 省串行太慢，DevTools 代理下首载可达 10s+） */
function pool(items, limit, fn){
  var idx = 0, out = [];
  function worker(){
    if(idx >= items.length) return Promise.resolve();
    var i = idx++;
    return Promise.resolve().then(function(){ return fn(items[i], i); })
      .then(function(r){ out[i] = r; }, function(){ out[i] = null; })
      .then(worker);
  }
  var workers = [];
  for(var k = 0; k < Math.min(limit, items.length || 1); k++) workers.push(worker());
  return Promise.all(workers).then(function(){ return out; });
}

/* 截止时间：NMC 链路整体超过 deadline 直接判失败走备用源，
 避免用户长时间卡在「天气…」无任何显示 */
function deadline(ms, promise, tag){
  return new Promise(function(resolve, reject){
    var done = false;
    var t = setTimeout(function(){
      if(!done){ done = true; reject(new Error("超时:" + tag)); }
    }, ms);
    promise.then(function(v){
      if(!done){ done = true; clearTimeout(t); resolve(v); }
    }, function(e){
      if(!done){ done = true; clearTimeout(t); reject(e || new Error("失败:" + tag)); }
    });
  });
}

/* ============ 通用：出行建议 ============
 2026-10-25 重写（用户：不能一直是「天气不错，适合出门」）。
 参照口径：中国气象局公共气象服务中心的公众生活气象指数（国家级 34 个，
 含穿衣指数、感冒指数、中暑指数、晨练指数等）。本文件**不搬体感温度模型**
 （那需要湿度/风速/辐射多要素），只借它的分类思路与"危害优先"的排序，
 用已有的字段（天气文本、当前温度、最高/最低温、降水量、昨日最高温）落成规则。
 输出形态改了：从「；」堆一串参数，改成**一句话主提示 + 最多一条补充**。
 命中即停，避免「有雨…；温差大…；注意防晒…」这种播报腔。
 */

var HIST_KEY = "pm_weather_history";

function isNum(v) { return typeof v === "number" && !isNaN(v); }

function dayKeyOf(d) {
  var t = d || new Date();
  return t.getFullYear() + "-" + (t.getMonth() + 1) + "-" + t.getDate();
}

/* 只留最近 7 天的最高温，够判断"今天比昨天冷多少" */
function readHist() {
  try { return wx.getStorageSync(HIST_KEY) || {}; } catch (e) { return {}; }
}

function recordTodayMax(tMax) {
  if (!isNum(tMax)) return;
  var h = readHist();
  h[dayKeyOf()] = Math.round(tMax);
  var keys = Object.keys(h).sort();
  while (keys.length > 7) { delete h[keys.shift()]; }
  try { wx.setStorageSync(HIST_KEY, h); } catch (e) { /* 存不进就算了，只是少一条提醒 */ }
}

/* 今天最高温比昨天低多少（没有昨天数据就返回 null，宁可不提醒也不能乱说） */
function tempDrop(tMax) {
  if (!isNum(tMax)) return null;
  var h = readHist();
  var y = new Date();
  y.setDate(y.getDate() - 1);
  var prev = h[dayKeyOf(y)];
  if (!isNum(prev)) return null;
  return prev - tMax;
}

function buildSuggestion(text, temp, tMin, tMax, precipitation) {
  var t = String(text || "");
  var main = "";
  var extra = "";

  /* 主提示：按危害等级从高到低，命中即停 */
  if (/冰雹/.test(t)) main = "有冰雹，尽量别出门，注意护住头部";
  else if (/雷暴|雷阵雨|雷电/.test(t)) main = "有雷雨，别在树下和空旷处停留";
  else if (/暴雨|大雨/.test(t)) main = "有大雨，带伞，避开低洼路段";
  else if (/暴雪|大雪/.test(t)) main = "有大雪，路滑，出门穿防滑鞋";
  else if (/雪|雨夹雪/.test(t)) main = "有雪，路面滑，注意脚下";
  else if (/中雨|小雨|阵雨|毛雨/.test(t)) main = "有雨，出门带伞";
  else if (/沙尘|扬沙|浮尘/.test(t)) main = "有沙尘，戴口罩，关好窗";
  else if (/雾|霾/.test(t)) main = "能见度低，开车慢一点";
  else if (isNum(tMax) && tMax >= 37) main = "高温，防中暑，多喝水少暴晒";
  else if (isNum(tMax) && tMax >= 33) main = "天热，注意补水和防晒";
  else if (isNum(tMin) && tMin <= 0) main = "天冷，注意防冻";
  else if (isNum(tMin) && tMin <= 8) main = "偏凉，穿厚一点";

  /* 降温：需要昨日最高温。没有历史数据就跳过，不猜 */
  var drop = tempDrop(tMax);
  if (!main && drop !== null && drop >= 6) main = "降温明显，出门加件衣服";

  /* 2026-10-29 用户真机反馈：刚下了一场小雨，提示还停在「阴天」。
   当日降水量 > 0 而天气文本里又没有雨雪字样（NMC 实况对短时小雨常滞后成
   「阴/多云」）——降水是已经发生的事实，按主提示级别说，别缩成尾巴一句。 */
  if (!main && isNum(precipitation) && precipitation > 0 && !/雨|雪/.test(t)) {
    main = "今天有降水，出门可备把伞";
  }

  /* 兜底：按天气文本给具体说法，不再用一句万能的「天气不错」 */
  if (!main) {
    if (/晴/.test(t)) main = "晴天，适合晒东西或出门走走";
    else if (/多云/.test(t)) main = "多云，气温舒服";
    else if (/阴/.test(t)) main = "阴天，光线一般";
    else main = "天气平稳，按原计划来就好";
  }

  /* 补充：最多一条（降水提示已升为主提示，这里只管温差） */
  if (isNum(tMin) && isNum(tMax) && (tMax - tMin) >= 10) {
    extra = "早晚温差大，带件外套";
  }

  return extra ? main + "，" + extra : main;
}

/* ============ 数据源 1：中央气象台（官方默认） ============ */

/* 官方接口用 9999/-9999 表示缺测，转 null 避免出现「19~9999℃」 */
function num(v){
  var n = parseFloat(v);
  return isNaN(n) || n >= 9000 || n <= -9000 ? null : n;
}

/* 省/市站码全表：首次构建拉 34 个省（限并发 6），缓存 7 天。
 缓存键带 _v2：旧版本曾写入坏结构，换键一次性逃逸毒化缓存 */
function nmcStationMap(){
  var cached = fresh(readCache("pm_nmc_map_v2"), 7 * 86400000);
  if(cached && Array.isArray(cached) && cached.length) return Promise.resolve(cached);

  return request(NMC + "/f/rest/province").then(function(provs){
    if(!Array.isArray(provs) || !provs.length) throw new Error("省列表为空");
    var flat = [];
    return pool(provs, 6, function(p){
      return request(NMC + "/f/rest/province/" + p.code).then(function(cities){
        if(Array.isArray(cities)){
          cities.forEach(function(c){
            flat.push({ code: c.code, city: c.city, province: p.name });
          });
        }
      }).catch(function(){ /* 单省失败跳过 */ });
    }).then(function(){
      /* 规则：全站码为空时不落缓存（否则空表被缓存 7 天，之后永远找不到城市） */
      if(!flat.length) throw new Error("站码表为空");
      writeCache("pm_nmc_map_v2", { at: Date.now(), data: flat });
      return flat;
    });
  });
}

/* 按城市名找官方站码 */
function nmcFindStation(cityName){
  return nmcStationMap().then(function(flat){
    var name = String(cityName || "").trim().replace(/市$/, "");
    if(!name) throw new Error("城市名为空");
    for(var i=0;i<flat.length;i++){
      var c = flat[i].city;
      if(c === name || c === cityName || c.replace(/市$/,"") === name) return flat[i];
    }
    /* 模糊：输入包含站名，或站名包含输入（如「海淀」匹配「海淀区」） */
    for(var j=0;j<flat.length;j++){
      var c2 = flat[j].city.replace(/市|区|县/g,"");
      if(c2 && (name.indexOf(c2) >= 0 || c2.indexOf(name) >= 0)) return flat[j];
    }
    throw new Error("未找到城市: " + cityName);
  });
}

/* 按坐标找官方站码：反查省市 → 站码 */
function nmcFindStationByLocation(lat, lon){
  return request(REVERSE_URL + "?latitude=" + lat + "&longitude=" + lon + "&localityLanguage=zh")
    .then(function(geo){
      var province = (geo.principalSubdivision || "").replace(/省|市|自治区|特别行政区|壮族|回族|维吾尔/g, "");
      var district = geo.locality || geo.city || "";
      return nmcStationMap().then(function(flat){
        /* 优先：同省内先匹配区县，再匹配省内第一个站（多为省会上报站） */
        var inProv = flat.filter(function(s){
          return s.province.replace(/省|市|自治区|特别行政区|壮族|回族|维吾尔/g, "").indexOf(province) >= 0 && province;
        });
        if(!inProv.length) throw new Error("定位省份不在官方站表: " + province);
        var dName = String(district).replace(/市|区|县/g,"");
        for(var i=0;i<inProv.length;i++){
          if(inProv[i].city.replace(/市|区|县/g,"") === dName && dName) return inProv[i];
        }
        return inProv[0];
      });
    });
}

/* 拉官方天气并归一化（带 15 分钟缓存，自查修正：此前仅备用源有缓存）
 2026-10-29：30→15 分钟——用户真机反馈「刚下的小雨没提示」，实况更新滞后
 叠加半小时缓存，短时降雨最长 45 分钟都看不到；官方源请求量翻倍仍可接受 */
function fetchNMC(station){
  var cache = readCache("pm_weather_cache") || {};
  var key = "nmc_" + station.code;
  var hit = fresh(cache[key], 15 * 60000);
  if(validWeather(hit)) return Promise.resolve(hit);

  return request(NMC + "/rest/weather?stationid=" + station.code).then(function(res){
    /* 解包兼容（v2.2）：nmc 真实 HTTP 响应体是外层信封 {"msg","code","data":{real,...}}
     （curl 2026-10-01 实测），request() resolve 的即该信封 → 内层取 res.data；
     若上游直喂内层 {real,...}（无信封），则直接用 res。两种形状统一收敛，
     避免单一口径在真实/测试环境错配（自查 p3a 喂内层形状，据此兼容） */
    var d = (res && res.data && res.data.real) ? res.data : res;
    if(!d || !d.real) throw new Error("官方数据为空");
    var real = d.real.weather || {};
    var detail = (d.predict && d.predict.detail) || [];
    /* 取今天（含夜间兜底）与明天的日预报 */
    var today = detail[0] || null;
    var dayW = (today && today.day && today.day.weather) || {};
    var nightW = (today && today.night && today.night.weather) || {};
    var tMax = num(dayW.temperature);
    var tMin = num(nightW.temperature);
    var precip = today ? (today.precipitation || 0) : 0;
    var text = real.info || "暂无";
    if(dayW.info && dayW.info !== "9999" && /雨|雪/.test(dayW.info)) text = dayW.info;
    /* 2026-10-29：夜间有雨也升级——实况「阴」+ 白天「阴」+ 夜里「小雨」时，
     旧实现 text 一直是「阴」，用户晚上出门看不到任何雨的痕迹 */
    if(text.indexOf("雨") < 0 && text.indexOf("雪") < 0 && nightW.info && nightW.info !== "9999" && /雨|雪/.test(nightW.info)) text = nightW.info;
    var temp = num(real.temperature);
    /* 2026-10-29 用户真机反馈「刚下小雨只提示阴天」：出行建议原来只看白天/夜间
     预报，实况（real.info）根本没参与——此刻正下着雨，建议却可能说「阴天，
     光线一般」。实况排最前：正下着的雨就是最该提示的事。 */
    var liveInfo = (real.info && real.info !== "9999" && real.info !== "暂无") ? real.info : "";
    var dayInfo = (dayW.info && dayW.info !== "9999") ? dayW.info : "";
    var nightInfo = (nightW.info && nightW.info !== "9999") ? nightW.info : "";

    var out = {
      city: station.city,
      province: station.province,
      source: "nmc",
      publishTime: d.real.publish_time || "",
      current: { temperature_2m: temp, humidity: num(real.humidity) },
      text: text,
      suggestion: buildSuggestion(
        [liveInfo, dayInfo, nightInfo].filter(Boolean).join(" "),
        temp, tMin, tMax, precip
      )
    };
    cache[key] = { at: Date.now(), data: out };
    writeCache("pm_weather_cache", cache);
    recordTodayMax(tMax);   /* 留档：明天判断"降温多少"要用 */
    return out;
  });
}

/* ============ 数据源 2：Open-Meteo（备用兜底） ============ */

function codeText(code){
  var map = { 0:"晴", 1:"大致晴", 2:"多云", 3:"阴", 45:"雾", 48:"雾凇", 51:"小毛雨", 53:"毛雨", 55:"大毛雨", 61:"小雨", 63:"中雨", 65:"大雨", 71:"小雪", 73:"中雪", 75:"大雪", 80:"阵雨", 81:"阵雨", 82:"强阵雨", 95:"雷阵雨", 96:"雷阵雨伴冰雹", 99:"雷阵雨伴冰雹" };
  return map[code] || "多云";
}

function fetchOM(geoPromise, cityLabel){
  return geoPromise.then(function(g){
    var cache = readCache("pm_weather_cache") || {};
    var hit = fresh(cache[g.key], 30 * 60000);
    if(validWeather(hit)) return hit;

    var url = FORECAST_URL
      + "?latitude=" + g.lat + "&longitude=" + g.lon
      + "&current=temperature_2m,weather_code"
      + "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max"
      + "&timezone=auto&forecast_days=1";
    return request(url).then(function(data){
      var daily = data.daily || {};
      var out = {
        city: g.name || cityLabel,
        source: "open-meteo",
        publishTime: "",
        current: data.current || {},
        text: codeText((data.current || {}).weather_code),
        suggestion: buildSuggestion(codeText((data.current||{}).weather_code),
          (data.current||{}).temperature_2m,
          (daily.temperature_2m_min||[])[0], (daily.temperature_2m_max||[])[0],
          (daily.precipitation_probability_max||[])[0] >= 50 ? 1 : 0)
      };
      cache[g.key] = { at: Date.now(), data: out };
      writeCache("pm_weather_cache", cache);
      recordTodayMax((daily.temperature_2m_max || [])[0]);
      return out;
    });
  });
}

function omGeocode(city){
  var cache = readCache("pm_geo_cache") || {};
  var hit = fresh(cache[city], 7 * 86400000);
  /* 缓存命中前校验坐标结构：垃圾/残缺命中（缺 lat/lon）若被采纳，
   forecast URL 会带 undefined 坐标 → Open-Meteo 400 → 备用源对该城市失效直至 TTL */
  if(hit && typeof hit.lat === "number" && typeof hit.lon === "number") return Promise.resolve(hit);
  return request(GEO_URL + "?name=" + encodeURIComponent(city) + "&count=1&language=zh&format=json")
    .then(function(data){
      if(!data.results || !data.results.length) throw new Error("找不到城市: " + city);
      var r = data.results[0];
      var g = { key: city, lat: r.latitude, lon: r.longitude, name: r.name };
      cache[city] = { at: Date.now(), data: g };
      writeCache("pm_geo_cache", cache);
      return g;
    });
}

/* 省/站点目录（R-2 城市级联选择器用，2026-10-12）：
 NMC 站码表本就含区县级站点（实测广东 91 站含顺德/南海/番禺），
 按省分组返回，第二列 =「市/区县」站点点位，免定位权限即可精确到区县 */
function getStationDirectory(){
  return nmcStationMap().then(function(flat){
    var provs = [], byName = {}, seen = {};
    flat.forEach(function(s){
      var p = s.province || "其他";
      if(!byName[p]){ byName[p] = { name: p, cities: [] }; provs.push(byName[p]); }
      if(s.city && !seen[p + "|" + s.city]){   /* 同省同名站去重 */
        seen[p + "|" + s.city] = true;
        byName[p].cities.push(s.city);
      }
    });
    return { provinces: provs };
  });
}

/* ============ 对外入口 ============ */

function readSource(){
  try {
    var s = wx.getStorageSync("pm_settings") || {};
    return s.weatherSource || "nmc";
  } catch(e){ return "nmc"; }
}

/* 主入口：按城市名取天气（官方优先，失败/超时兜底）。
 NMC 全链路 8s 截止、OM 10s 截止——任一源卡死都不会让首页天气一直空着 */
var NMC_DEADLINE = 8000;
var OM_DEADLINE = 10000;

function fetchWeather(city){
  city = city || "北京";
  if(readSource() !== "nmc"){
    return deadline(OM_DEADLINE, fetchOM(omGeocode(city), city), "open-meteo");
  }
  return deadline(NMC_DEADLINE, nmcFindStation(city).then(fetchNMC), "nmc")
    .catch(function(err){
      console.warn("[weather] 官方源失败，走备用源:", err && err.message);
      return deadline(OM_DEADLINE, fetchOM(omGeocode(city), city), "open-meteo");
    });
}

/* 按定位取天气（设置页「自动获取」用） */
function fetchWeatherByLocation(lat, lon){
  return nmcFindStationByLocation(lat, lon).then(function(station){
    return fetchNMC(station).then(function(w){
      w.resolvedCity = station.city;
      return w;
    });
  });
}

/* 定位 → 城市名（不含天气，设置页展示用） */
function locateCity(lat, lon){
  return request(REVERSE_URL + "?latitude=" + lat + "&longitude=" + lon + "&localityLanguage=zh")
    .then(function(geo){
      return { province: geo.principalSubdivision || "", district: geo.locality || geo.city || "" };
    });
}

module.exports = {
  fetchWeather: fetchWeather,
  fetchWeatherByLocation: fetchWeatherByLocation,
  locateCity: locateCity,
  getStationDirectory: getStationDirectory,
  codeText: codeText,
  /* 2026-10-25 版本C：暴露给测试（判据要能被逐条验，不靠肉眼看页面） */
  buildSuggestion: buildSuggestion,
  tempDrop: tempDrop,
  recordTodayMax: recordTodayMax
};

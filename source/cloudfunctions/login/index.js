/* login —— 获取 openid，建立用户身份（S1）
 * 部署：开发者工具左下角「云开发」开通环境后，右键本目录「上传并部署：云端安装依赖」
 */
const cloud = require("wx-server-sdk");
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async (event, context) => {
  const { OPENID, APPID } = cloud.getWXContext();
  const db = cloud.database();
  const users = db.collection("users");

  /* 首次登录建档 */
  const existed = await users.where({ openid: OPENID }).count();
  if (existed.total === 0) {
    await users.add({
      data: {
        openid: OPENID,
        createdAt: Date.now(),
        host: "宿主",           // 称呼（v1.1 可自定义）
        avatarKey: "cultivatorM", // 形象库默认
        level: 1,
        exp: 0
      }
    });
    return { openid: OPENID, isNew: true };
  }
  return { openid: OPENID, isNew: false };
};

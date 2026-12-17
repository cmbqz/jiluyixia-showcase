# 记录一夏 · 个人生活管理小程序

一款基于 **微信原生小程序框架 + 微信云开发** 的个人生活管理工具：把记账、待办、习惯、日程、统计、晨报收进一个入口。首页输入一句话（如「午饭28 咖啡15 打车18」），即可一次完成多笔记账或创建待办；数据默认保存在本机（本地优先），开启云开发后自动同步到云端，并可接入第三方大模型做自然语言解析。

> 课程实验作品，源码已做脱敏处理（AppID、云环境 ID、消息模板 ID、模型接口与 API Key 均为占位符或通过环境变量读取），可直接导入、本地运行。

## 功能一览

- **一句话记账**：规则引擎 + 大模型解析双通道，支持多笔、金额、分类、时间、待办混合输入，解析失败自动回落本地引擎
- **账本与统计**：月度/年度汇总、趋势图、支出构成、预算环、账户/欠款/攒钱罐
- **任务系统**：待办、循环规则、到期日、到点订阅消息提醒
- **习惯打卡**：连击、30 天热力视图
- **日程课表**：时间轴周网格、文本导入与图片识别（可选）
- **晨报与天气**：每日简报、天气取数（公开接口）
- **成长体系**：经验、境界、成就图鉴
- **形象坊**：上传照片生成专属 Q 版分身（可选，需配置模型服务）
- **数据管理**：本地备份恢复、账单导入、CSV 导出、回收站

## 技术栈

- 前端：WXML / WXSS / JavaScript（原生小程序，无第三方 UI 库）
- 后端：微信云开发（5 个云函数 + 云数据库 + 云存储）
- 数据策略：本地存储优先，云同步可开关
- 规模：19 个页面，5 个云函数，135 个文件

## 目录结构

```
.
├── README.md
├── LICENSE
├── project.config.json       工程配置（AppID 为占位值 touristappid）
├── miniprogram/              小程序前端
│   ├── app.js / app.json / app.wxss / sitemap.json
│   ├── config/config.js      全局配置（云环境、分类、主题等）
│   ├── pages/                19 个页面
│   ├── utils/                业务与算法模块
│   ├── styles/               全局样式变量
│   ├── wxss/                 图标字体与组件样式
│   └── assets/               默认头像与插图
└── cloudfunctions/
    ├── login/                获取 openid 并建档
    ├── aiParse/              一句话解析 / 课表识别（大模型代理）
    ├── aiFigure/             形象坊：照片生成 Q 版分身
    ├── morningPush/          晨报快照上报与注销
    └── taskRemind/           待办到点提醒扫描与推送
```

## 快速开始

1. 安装微信开发者工具，「导入项目」选择本目录。
2. **AppID**：`project.config.json` 中为占位值 `touristappid`（游客模式），请替换为自己的小程序 AppID（或直接使用测试号）。
3. **本地模式（默认，无需云环境）**：`miniprogram/config/config.js` 中 `cloud.enabled = false`，数据全部写入本机存储，记账、待办、统计、习惯、课表等页面可直接使用。
4. **启用云开发（可选）**：
   - 在开发者工具「云开发」控制台新建环境，把环境 ID 填入 `config.js` 的 `cloud.envId`，并将 `cloud.enabled` 改为 `true`；
   - 分别右键 `cloudfunctions/` 下 5 个目录，选择「上传并部署：云端安装依赖」；
   - 在云开发控制台为相关云函数配置环境变量（见下表）；
   - 订阅消息推送需在小程序后台「订阅消息」申领模板，把模板 ID 填入 `config.js` 的 `notify.morningTemplateId`、`notify.remindTemplateId`。
5. 云开发数据库集合：`users`、`morning_push`、`task_remind`。其中 `morning_push`、`task_remind` 由云函数首次调用时自动创建；`users` 请在云开发控制台「数据库 → 新建集合」先行创建。

## 云函数与环境变量

| 云函数 | 作用 | 环境变量 |
|---|---|---|
| `login` | `cloud.getWXContext()` 取 OPENID，首次登录建用户档案 | 无 |
| `aiParse` | 一句话解析、课表图片识别（代理第三方大模型） | `LLM_API_KEY`（必需）、`LLM_MODEL`、`LLM_OCR_MODEL`（可选） |
| `aiFigure` | 形象坊：校验照片 → 提特征 → 生图 → 存云存储 | `LLM_API_KEY`（必需） |
| `morningPush` | 晨报快照上报/注销（`action=sync/unsubscribe`） | 无 |
| `taskRemind` | 定时扫描待办与晨报并发送订阅消息 | `REMIND_TEMPLATE_ID`、`MORNING_TEMPLATE_ID` |

### 接入大模型（可选）

源码中的模型服务地址、模型名均为占位符，默认不可直接调用。如需启用 AI 解析 / 课表识别 / 形象坊：

1. 选择任意兼容 OpenAI Chat Completions 协议的大模型服务；
2. 将 `cloudfunctions/aiParse/lib.js`、`cloudfunctions/aiFigure/index.js` 中的 `https://api.example.com/v1/...` 替换为实际接口地址；
3. 将模型名占位符（`your-chat-model`、`your-vision-model`、`your-image-model` 等）替换为实际模型名，或通过环境变量 `LLM_MODEL` / `LLM_OCR_MODEL` 覆盖；
4. 在云函数环境变量中配置 `LLM_API_KEY`（不要把 Key 写入代码）。

未配置时，一句话记账会自动回落到本地规则引擎（`utils/parser.js` + `utils/localnlu.js`），核心功能不受影响。

## 主要模块（miniprogram/utils）

| 文件 | 作用 |
|---|---|
| `store.js` | 数据层：本地存储读写、云同步、备份恢复 |
| `parser.js` / `localnlu.js` | 一句话解析：规则引擎分词、金额/时间/分类抽取 |
| `aiparse.js` | 云端解析结果校验与降级 |
| `statslib.js` | 统计口径：月/年汇总、趋势、构成、预算 |
| `accountlib.js` / `debtlib.js` / `savinglib.js` | 账户余额、欠款、攒钱罐计算 |
| `habitslib.js` / `repeat.js` / `duedate.js` / `remindlib.js` | 习惯打卡、循环规则、到期日、提醒清单 |
| `schedule.js` | 课表/日程解析与时间轴布局计算 |
| `gaming.js` | 成长体系：经验、境界、成就图鉴 |
| `theme.js` / `iconskin.js` / `nav.js` / `privacy.js` / `share.js` | 主题、图标皮肤、导航兜底、隐私授权、分享 |
| `morninglib.js` / `weather.js` / `checkup.js` | 晨报内容、天气取数、自查 |
| `billimport.js` / `csvout.js` / `gbk.js` | 账单导入导出、GBK 解码 |

## 说明

- 代码中不含任何 API Key、AppSecret；敏感配置均通过云函数环境变量读取。
- 第三方接口仅用于天气取数（公开气象服务）、位置编码（公开地理编码服务）与大模型文本/图像生成（云函数代理）。
- 图标字体文件内的 base64 字符串为矢量图标数据，非密钥。
- 本项目为课程实验作品，仅用于学习交流。

## License

[MIT](./LICENSE)

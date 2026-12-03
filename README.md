# Tampermonkey Scripts

个人维护的油猴（Tampermonkey / Violentmonkey）脚本合集仓库。

所有脚本的 `@updateURL` 与 `@downloadURL` 均通过 **jsDelivr 全球 CDN** 分发，并拆分独立的 `.meta.js` 检查版本更新，避免直连 GitHub Raw 触发限流。

---

## 脚本列表

### 1. 1000亿分之一 - 自动开卡助手 (`100bcards-helper`)

- **适用网站**：`https://100bcards.com/*`
- **当前版本**：`1.6.2`
- **一键安装（jsDelivr CDN）**：[点击安装 100bcards-helper.user.js](https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-helper/100bcards-helper.user.js)

#### 主要功能
- **纯模拟 UI 挂机**：自动前往市场领取免费包与货架包、自动开启升级宝箱、自动拆包翻卡、前世/同名包自动填入预设名称（不修改任何游戏存档数据）。
- **原生极速动画**：通过游戏内置 `prefers-reduced-motion` 通道加速动画，彻底避免卡包堆积，支持面板随时开关。
- **高等级卡片实时统计**：面板实时统计本次挂机开出的 `SR / SSR / UR` 数量。
- **数据层图鉴跨页搜索**：无缝融入原网页视觉风格，直接调用游戏只读数据层全库检索（姓名、英文名、国家、朝代、职业、年龄、编号），零模拟翻页、零闪屏。
- **一键导出 / 导入存档**：将浏览器 `localStorage` 存档导出为 `.json` 备份或一键恢复。
- **长期挂机内存优化**：轻量索引缓存、离开图鉴 60 秒自动释放数据引擎，以及可选的每开 500 卡主页空闲安全刷新机制。

### 2. 1000亿分之一 - 商城 6 格随机卡位漏领补领助手 (`100bcards-catchup`)

- **适用网站**：`https://100bcards.com/*`
- **当前版本**：`1.0.0`
- **一键安装（jsDelivr CDN）**：[点击安装 100bcards-catchup.user.js](https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-catchup/100bcards-catchup.user.js)
- **功能说明**：在页面加载前捕获最近一次 `market.slot`（15 分钟货架时间片），统计离线期间漏领的 6 格随机卡位数量，在商城最底部提供**一键补领**，严格按原版 `60% / 24% / 12% / 4%` 概率与 88 种货架池发放卡包。

### 3. 1000亿分之一 - 中国历史名人全时期一键收录 (`100bcards-cn-famous`)

- **适用网站**：`https://100bcards.com/*`
- **当前版本**：`1.0.0`
- **一键安装（jsDelivr CDN）**：[点击安装 100bcards-cn-famous.user.js](https://cdn.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-cn-famous/100bcards-cn-famous.user.js)
- **功能说明**：在图鉴页添加一键按钮，动态调用游戏只读数据层提取全部 **173 位中国历史名人** 的 **323 个独立人生时期**，作为自己开卡获得写入图鉴（不记入 `gifted`，支持正常分享）。

---

## 发版与防限流说明

1. 每次更新脚本时，请同步修改 `.user.js` 与 `.meta.js` 中的 `@version`。
2. 推送到 `main` 分支后，如需立即让 jsDelivr 生效最新版本（无需等待 CDN 缓存自然过期），可访问以下链接手动刷新缓存：
   - 刷新元数据缓存：`https://purge.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-helper/100bcards-helper.meta.js`
   - 刷新脚本缓存：`https://purge.jsdelivr.net/gh/EvenSix66/tampermonkey-scripts@main/scripts/100bcards-helper/100bcards-helper.user.js`

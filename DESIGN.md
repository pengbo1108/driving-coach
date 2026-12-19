# 驾驶风格评估 — 设计文档（交接给后续 Agent）

> 版本：**v1.10.0**（构建 2026-12-20） · 状态：已实现并测试（引擎 29 + GitHub 12 + 命名/画像 32 + 集成 81 = **154 项全过**）
> 线上地址：`https://pengbo1108.github.io/driving-coach/`（GitHub Pages，需先推送最新提交）
> 相关文档：[README.md](README.md)（使用/部署指南）、[RESEARCH.md](RESEARCH.md)（市场对标与优化依据）

---

## 1. 项目概览

一个**免安装的网页 App（PWA）**，用手机的 **GPS + 加速度计 + 陀螺仪** 记录驾驶数据，在同一条路线上对比两位司机，从 **舒适 / 干脆 / 平稳安全 / 效率 / 一致性** 五个维度评判驾驶风格。所有分析在手机端完成，数据默认本地存储，可选同步到用户自己的 GitHub 私有仓库。

**核心特点**
- 手机任意固定姿态（斜放/竖放/平放）自动标定，无需特定安装方向。
- 实时赛车 G 值球（摩擦圆）+ X 横向 / Y 纵向 / Z 颠簸度。
- 对比时按 **GPS 地理最近邻** 匹配，只比较真正共同的路段，不同道路自动排除。
- 街道底图（Leaflet+OSM，本地打包库）与离线轨迹简图可切换。
- 司机画像：按司机名称聚合该司机所有记录（只显示不同司机的画像，不按单条记录拆分）；支持多司机画像对比。
- 多记录趋势曲线、一键演示数据、可执行改进建议。

**技术约束**：纯静态站点、**零运行依赖**（仅本地打包的 Leaflet 供地图用）；Android Chrome 目标；离线可用的 Service Worker（module 类型，缓存名跟随版本号）。

---

## 2. 目录结构

```
driving-coach/
├── index.html                 # 单页应用（6 个页面：记录/历史/对比/趋势/画像/设置）
├── css/
│   ├── app.css                # 全部样式（深色移动端）
│   └── vendor/leaflet.css     # 本地打包 Leaflet 样式
├── js/
│   ├── analysis.js            # ★ 核心引擎（纯函数）：标定/滤波/指标/评分/对比/建议/BumpMeter
│   ├── sensors.js             # 采集层：Recorder、Wake Lock、实时 G 值/颠簸/轨迹
│   ├── store.js               # IndexedDB 本地存储 + 设置 + 导出/导入
│   ├── github.js              # GitHub 私有仓库同步（Git Data API）
│   ├── naming.js              # 命名规则：司机名不带时间戳；线路名+时间戳后缀；去后缀/记录标签
│   ├── profile.js             # 司机画像聚合 + 多司机画像对比（纯函数）
│   ├── charts.js              # Canvas 图表：雷达/热力条/速度曲线/G值球/轨迹图/趋势
│   ├── demo.js                # 浏览器端演示数据生成（对比/趋势/画像）
│   ├── version.js             # ★ 单一版本源（APP_VERSION / BUILD_DATE / APP_NAME）
│   ├── vendor/leaflet.js      # 本地打包 Leaflet 1.9.4
│   └── ui.js                  # ★ 界面主控（入口，无导出；DOM 事件与页面渲染）
├── sw.js                      # Service Worker（module，缓存壳 follow 版本号）
├── manifest.webmanifest       # PWA 清单
├── icons/                     # 应用图标 192/512
├── server.js                  # 零依赖本地静态服务器（node server.js）
├── deploy.ps1                 # 一键部署到 GitHub Pages（ASCII-only，PS5.1 兼容）
├── .github/workflows/deploy.yml  # Pages 自动发布（复制静态文件到 dist 后发布）
├── README.md / RESEARCH.md    # 使用指南 / 市场对标
├── package.json               # 仅测试用 devDependencies（jsdom、fake-indexeddb）
└── test/
    ├── gen.mjs                # 固定地理路径仿真生成器（供 simulate/smoke/demo 参考）
    ├── simulate.mjs           # 引擎仿真测试（29 项）
    ├── github.mjs             # GitHub 纯函数测试（12 项）
    ├── profile.mjs            # 命名与画像测试（20 项）
    └── smoke.mjs              # jsdom 浏览器级集成测试（54 项）
```

---

## 3. 数据模型

### 3.1 单次记录（session）

```js
{
  id: string,                 // `${driver}-${route}-${startedAt}`（唯一）
  driver: string,             // 司机名称（不带时间戳）：如 "张三"
  route: string,              // 线路名：基础名 + 时间戳后缀，如 "上班路线-20261220-0430"
  driverBase: string,         // 司机名称："张三"；缺省/旧记录用 baseName(driver) 去后缀回退
  routeBase: string,          // 线路基础名："上班路线"
  note: string,                 // 线路备注（可选，可为空）；每条记录由司机名称 + 线路名称 + 时间戳构成
  demo?: boolean,             // 演示数据标记（设置页可一键清除）
  startedAt: number,          // 毫秒时间戳
  endedAt: number,
  motion: [                   // 约 50Hz，行内数字紧凑存储
    [tMs, ax, ay, az, rx, ry, rz], ...
    // tMs 相对开始；ax/ay/az = accelerationIncludingGravity (m/s²，设备系)
    // rx/ry/rz = rotationRate (deg/s，设备系) = [beta, gamma, alpha]
  ],
  gps: [                      // 约 1Hz
    [tMs, lat, lon, speed, heading, acc], ...
    // speed: m/s（可 null，优先多普勒速度）；heading: 度（可 null）；acc: 米
  ],
  meta: {                     // 记录完成后写入（用于列表/趋势/画像快速展示）
    duration, distance,
    overall, confidence, scores,   // scores = 五维分数字典
    driverBase, routeBase
  }
}
```

### 3.2 IndexedDB（`store.js`）

- 数据库 `driving-coach` v1，对象仓库 `sessions`（keyPath `id`），索引 `route/driver/startedAt`。
- `getAllMeta()` 返回轻量元信息：`{id, driver, route, driverBase, routeBase, note, startedAt, endedAt, duration, distance, overall, confidence, scores, demo, samples}`。
- 设置存 `localStorage['driving-coach-settings']`：`{weights, lastDriverBase, lastRouteBase, gh:{owner,repo,token,branch,auto}}`。

### 3.3 GitHub 数据仓库（可选）

- 应用代码在**公开** Pages 仓库；记录数据写入用户**私有**仓库的 `sessions/<id>.json`（`sessionPath(id)` 保留 Unicode 字母数字，其它字符→`_`）。
- 令牌为细粒度 PAT（Contents 读写），只存手机 `localStorage`，绝不进公开代码。
- 上传用 **Git Data API**：blobs → trees → commits → ref（支持大文件、冲突重试）；拉取用 contents 列表 + blobs API（base64 解码）。

---

## 4. 引擎流程（`analysis.js`）

### 4.1 预处理 `preprocess(session) → { series }`

1. **重采样**：IMU 与 GPS 插值到 **20Hz 网格**（`FS=20`）；IMU 允许最大间隙 0.6s，GPS 3s；大间隙标记无效。
2. **GPS 速度**：优先 `speed` 字段（多普勒），缺省用位置差分兜底；1.5s 平滑，求导得 `dvdt`。
3. **累计距离**：GPS 逐点 haversine，剔除跳点（>60m/s 或精度>80m），单调化；同时保留**经纬度序列** `lat/lon`。
4. **姿态标定**（`Aligner` 类，实时与离线共用）：
   - 静止 1s 样本平均得重力向上向量 `u`（或运行 8s 后兜底）；
   - 门控 EMA 持续校正（仅当接近匀速直线时更新）；
   - 前向轴 `f`：`Σ h·dvdt` 归一化（加速/刹车都沿车头），`conf=|Σh·dvdt|/Σ|h||dvdt|`；PCA 主轴兜底；
   - 安装移位检测（与初始 `u` 夹角持续 >20° 重置）；
   - 分解 `aLon = h·f`、`aLat = h·(u×f)`（左转为正）；侧向符号由 `aLat` 与 `v·yaw` 相关性校正。
5. **滤波**：`aLon/aLat` 2.5Hz 零相位低通（`filtfilt`）→ `aLonS/aLatS`；`aLonCausal` 为因果 3 点平滑（专供刹停点头测量，避免非因果涂抹）；jerk 由平滑后求导 + 5 点滑动平均；`vib` 为水平加速度 3Hz 低通残差。
6. **停车区间**：`speedStop`（0.5s 平均）< 0.6 m/s 持续 ≥2s。
7. **距离分箱**（`BIN_M=10`）：每箱累计 `movN/stopN/jerkRMS/latPeak/hard/meanSpeed/meanLat/meanLon/cost`，`cost = jerkRMS + 0.7·latPeak + 2·hard`（越小越好）。
8. **质量**：`confidence = high/medium/low`，依据方向置信度、丢帧率、时长、里程、GPS 精度、移位次数。

### 4.2 指标与评分 `computeMetrics(series, mask, weights)`

`mask` 允许只统计共同路段（对比模式）。

**维度与默认权重**（`DEFAULT_WEIGHTS`，可在设置页调，自动归一化）：

| key | 名称 | 默认权重 | 主要子项 |
|---|---|---|---|
| comfort | 舒适 | 30 | jerkLon（RMS+P90）、jerkLat（RMS+P90）、latP95、stopNod、vibration、**ISO 加权** |
| crisp | 干脆 | 20 | busy（油门反复率）、pump（点刹比例）、sustain（加速持续度）、hesitation（温和犹豫）、cornerExit（出弯延迟） |
| safety | 平稳安全 | 25 | hardEvents/km、latMax、speedSteady、**aggressiveTime（激进时间占比）** |
| efficiency | 效率 | 15 | wasted（无谓加减速耗能）、cycles、idle |
| consistency | 一致性 | 10 | 单程内每公里综合分变异系数（对比时再叠加跨记录 σ） |

- `scoreMap(x, good, bad)`：分段线性映射 `good→100, bad→0`，`bad` 可大于 `good` 表示越大越好。
- **刹停点头** `nodAt(stop)`：停稳前最后一段明显制动（`aLonCausal < -0.8`）的减速度，锚定制动信号避开速度平滑滞后。
- **ISO 2631 近似**：竖直 Wk 带通（~5Hz, Q0.8）加权 RMS、**VDV**`(mean(a⁴)·T)^0.25`、水平 Wf 带通（0.3Hz, Q0.7）**晕车剂量** `msDose`；`comfort = 0.75·基础 + 0.25·ISO`。
- **参考指标**：`macc`（平均绝对纵向加速度）、`mjerk`（平均绝对 jerk）、`aggressiveTimeFrac`（|纵向|>0.94·g 或 |横向|>3.43 的时间占比）。
- **事件阈值**（`THRESHOLDS`）：急刹 −3.0、急加速 2.8、急弯 3.2、点头 1.2 m/s²；事件含 `t/dist/speed/severity`。

### 4.3 改进建议 `generateSuggestions(result)`

基于 `metrics/scores` 规则命中生成 `{dim, priority, tip}`，按优先级取前 5（无问题则给正向反馈）。

### 4.4 单条分析 `analyzeSession(session, weights)`

返回 `{ series, result, quality }` 或 `{ error }`；`result = { scores, overall, subscores, metrics, events, episodes, stops }`。

### 4.5 双记录对比 `compareSessions(sessionA, sessionB, weights, allSessions)`

1. 分别 `preprocess`。
2. **地理最近邻匹配**：对 A 的移动箱与 B 的移动箱按 `haversine(meanLat,meanLon)` 配对，距离 ≤ `GEO_TOL_M=45m` 才入选；按距离从小到大**贪心一对一**；`matched` 同时记 `bA/bB`。→ 抗里程漂移、抗不同起点、排除不同道路。
3. `maskA/maskB`：只保留匹配箱；在共同路段上重算指标（`km` 也按共同段计）。
4. 跨记录一致性：同 `driver` + `route` 的其他记录总分 σ（`allSessions` 可选），与单程一致性各半。
5. 返回 `{A:{session,result,quality,series}, B:{...}, matched, off, winsA, winsB, fairness}`；`fairness` 含 `overlapPct`（匹配数/较长路线移动箱数）、`matchedKm`、`offsetM`（中位箱差）、`stopBins`、`confidence`、`crossA/crossB`、`singleRun`。

> 注：对比资格由 **UI 按 `routeBase` 校验**（同路线基础名）；引擎本身不做路线名校验。

### 4.6 颠簸度 `BumpMeter`

竖直运动加速度去慢变基线（EMA τ=0.5s）后的高频残差 1s 窗 RMS，实时与离线共用。

---

## 5. 命名与分组规则（`naming.js`）

- `formatTs(date)` → `YYYYMMDD-HHmm`（如 `20261220-0430`）。
- `driverName(input, fallback)` → 司机名称原样（留空 fallback），**系统内不带时间戳**：留空 → `司机`，输入「张三」→ `张三`。
- `makeName(input, fallback)` → `(input.trim() || fallback) + '-' + formatTs()`（用于线路名）：路线留空 → `线路-<ts>`；输入「上班路线」→ `上班路线-<ts>`。
- `baseName(name)` 去掉尾部 `-YYYYMMDD-HHmm`（兼容旧 12 位 `-YYYYMMDDHHmm` 与 `-MMDD-HHMMSS-mmm`）。
- `recordLabel(session)` → `司机名称 · 线路基础名 · YYYYMMDD-HHmm`，用于历史/对比等记录标记。
- **分组一律用司机名称/线路基础名**：`driverBase` 用于画像/趋势/历史筛选/datalist；`routeBase` 用于对比资格/趋势/历史筛选；`store.getAllMeta` 用 `baseName` 归一化以兼容旧记录。
- 记录页必须录入司机名称、线路名称；**线路备注可选**（不填也可开始记录）；司机/线路输入默认显示上次输入内容，右侧下拉按钮展示历史输入的司机/线路项供直接选择；司机 `driver/driverBase` 不带时间戳，线路 `route = 线路名-<ts>`、`routeBase = 线路基础名`；每条记录由司机名称 + 线路名称 + 时间戳构成。
- 历史页路线筛选选项只显示线路基础名（不含时间戳），选择后按**前缀匹配**显示该名称开头的所有记录（如选「上班」显示「上班…」的全部记录）。

---

## 6. 司机画像（`profile.js` + 画像页）

- **画像只针对同一个司机**：按司机名称聚合该司机所有线路的所有记录，只显示不同司机的画像，不按单条记录拆分。
- `buildProfile(driver, runs, weights)`：`runs = [{session, result, quality}]`（同名司机所有记录）。
  - 聚合：五维平均 `scores`、加权 `overall`、`totalKm/totalTime`、`perRun[]`（按时间排序，含每次 scores/overall）、`consistencySD`（历次总分标准差）、按里程加权的 `metrics`、事件累计 `evCount` 与 `eventsPerKm`、`suggestions`、`best/worst`。
- `compareProfiles(pa, pb)`：五维胜负、综合胜者、分差、各维度胜者列表。
- 画像页（`#page-profile`）：司机卡片列表（次数/总里程/平均分，可勾选 2 位对比）→「查看画像」单人详情（平均总分、雷达、五维、事件表、建议、历次趋势）→「对比所选画像」双人对比（胜者、卡片、雷达、拉锯条、双方建议）。
- 分析结果在 `ui.js` 的 `analysisCache` 按 session id 缓存。

---

## 7. 界面层（`ui.js` + `index.html` + `css/app.css`）

**底部 6 页签**：记录 / 历史 / 对比 / 趋势 / 画像 / 设置。底部固定版本号 `#version-stamp`（`v版本 · 日期`）。

- **记录页**：基础名输入 → 开始记录 → 实时视图（标定状态、速度、G 值球 canvas `#gball`、X/Y/Z 卡片 `#g-x/#g-y/#g-z`、颠簸条、统计、警告）→ 结束分析 → 迷你结果（五维 + 建议）→ 自动上传（若配置）。
  - 标定前 `provisional=true` 时用重力水平面临时坐标显示原始水平加速度（晃动有反应）。
- **记录页输入**：司机名称与线路名称必填，线路备注可选；司机/线路默认显示上次输入，右侧下拉展示历史项可直接选择；每条记录以「司机名 · 线路名 · 时间戳」构成。
- **历史页**：管理每一条生成的记录（以 `recordLabel` = 司机名 · 线路名 · 时间戳 显示）；司机/路线筛选（下拉默认项为「司机」「路线」，路线选项不含时间戳并按前缀匹配）、datalist、勾选两条同 `routeBase` 对比、删除、导出/导入、☁ 拉取。
- **对比页**：顶部 `#compare-picker` 提供「记录 A / 记录 B」两个下拉框（选项为 `recordLabel`），可直接选择两条同一线路记录点击「开始对比」；「生成演示对比」；报告含结论横幅/胜者色块、冠军卡、雷达、五维拉锯条、地图（街道/简图切换 `#leafletmap` + `#routemap`）、热力图、速度曲线、显著事件、**改进建议**、**参考指标**、公平性数据网格、粘性操作栏。
- **趋势页**：只针对**同一司机、同一线路**（按 `driverBase+routeBase` 分组）的多次记录画成绩趋势（≥2 条记录才显示）；「载入趋势演示数据」。
- **画像页**：见第 6 节；只按不同司机名称聚合展示画像（不按单条记录拆分）；「载入画像演示数据」。
- **设置页**：权重滑块、GitHub 同步配置（测试连接/保存）、数据管理（导出/清空/清除演示数据）、关于（版本+原理）。

**图表函数**（`charts.js`）：`drawRadar`、`drawLegend`、`drawHeatmap`、`drawSpeedProfile`、`drawGBall`、`drawRouteMap`、`drawTrend`、`DIM_COLORS`、`COLORS`。街道底图在 `ui.js` 的 `buildStreetMap(rp)` 用 Leaflet 绘制（OSM 瓦片）；无 `window.L` 自动回退离线轨迹简图。

**演示数据**（`demo.js`）：`makeDemoSessions()`（演示·平顺 / 演示·激进，同线路）、`makeDemoTrend()`（演示·平顺同一线路 5 次）、`makeDemoProfile()`（演示·平顺 4 次跨 2 条线路 / 演示·激进 3 次）。均按最新记录构成生成：司机名称不带时间戳、线路名 `线路名-YYYYMMDD-HHmm`、`id = 司机-线路-startedAt`、带线路备注与 `demo:true`。载入任一类演示数据前会先清除旧演示数据（`clearDemoSessions`），App 启动时还会清理旧版 `demo-*` 或旧时间戳格式的演示记录（`purgeLegacyDemo`）。

---

## 8. 部署与发布

- **GitHub Pages**：仓库 `pengbo1108/driving-coach`，Source 设为 **GitHub Actions**。`.github/workflows/deploy.yml` 在 push 到 `main` 时把 `index.html / manifest / sw.js / css / js / icons` 复制到 `dist` 并发布（含 `js/vendor/`、`css/vendor/`）。
- **本地一键**：`.\deploy.ps1 -Username pengbo1108 -Repo driving-coach [-Token ghp_xxx]`（ASCII-only 避免 PowerShell 5.1 GBK 乱码；若脚本被禁先 `Set-ExecutionPolicy -Scope Process Bypass`）。
- **本地调试**：`node server.js`（默认 8080）。局域网手机访问需安全上下文（Pages 已解决）。
- **Service Worker**：`sw.js` 为 module，`import { APP_VERSION } from './js/version.js'`，缓存名 `driving-coach-v<版本>`；应用壳预缓存列表 `SHELL` 需包含所有 js/css（含 vendor）。修改 `js/` 后要确认 `SHELL` 已含新文件，否则离线不可用。

---

## 9. 版本管理约定

- **唯一版本源**：`js/version.js` 的 `APP_VERSION`（语义化）+ `BUILD_DATE`。页面底部与设置页「关于」显示，SW 缓存名自动跟随。
- **每次改动流程**：改 `js/version.js` → 跑测试 → `git add -A && git commit` → `git push`（Actions 发布）→ 手机彻底关闭重开。
- 当前版本 **1.10.0**。新功能请递增（如 1.10.1 / 1.11.0）。

---

## 10. 测试

```bash
node test/simulate.mjs   # 引擎仿真 29 项（标定/排序/姿态不变性/对比/地理聚焦/ISO/建议）
node test/github.mjs     # GitHub 纯函数 12 项
node test/profile.mjs    # 命名规则 + 画像聚合/对比 + 演示数据结构 32 项
node test/smoke.mjs      # jsdom 集成 81 项（记录回放→分析→入库→历史→对比→趋势→画像→设置）
```

- 测试依赖开发安装：`pnpm install`（jsdom、fake-indexeddb）；**App 运行零依赖**。
- `smoke.mjs` 环境桩：jsdom 无 canvas（用 Proxy 桩 `getContext`）、`fake-indexeddb`、`scrollIntoView`/`scrollTo` 桩、`performance` 用 Node 原生（**不要覆盖成 jsdom 的 performance**，会自递归）、geolocation 回调捕获、可控时钟回放 devicemotion/GPS 事件。
- `test/gen.mjs` 为固定地理路径仿真生成器（smooth/jerky/hesitant），`test/profile.mjs` 与 `test/smoke.mjs` 复用 `js/demo.js`。
- 断言概览：引擎排序（激进舒适最低、犹豫干脆最低、平顺>激进总分）、前向轴误差<12°、姿态不变性、横向 950m 偏移后共同路段趋零、ISO 指标存在、建议生成、命名往返、画像 6 次聚合、画像对比。

---

## 11. 开发约定与“坑”

1. **改动模块后同步 `sw.js` 的 `SHELL`**（新增 js/css 文件必须加入，否则离线加载失败）。
2. **版本号只改 `js/version.js`**；发版后提醒手机彻底关闭重开刷新缓存（旧 SW 可能先命中缓存）。
3. `analysis.js` 是纯函数、无 DOM、可在 Node 直接跑；新增指标请放进 `computeMetrics` 并**同步 metrics 返回对象与测试**；注意它会改变 `scores`，要回归 `simulate` 排序断言。
4. **分组/匹配用司机名称与线路基础名**（`driverBase/routeBase`）；司机名不带时间戳，线路 `route` 仍带时间戳后缀，不能用于分组；对比页记录标记用 `recordLabel`（司机名 · 线路名 · 时间戳）。
5. 对比必须同 `routeBase`（UI 校验）；引擎的 `compareSessions` 不做路线名校验。
6. `ui.js` 中所有静态 DOM id 必须在 `index.html` 存在；对比报告内动态 id（`radar/heatmap/speedprofile/routemap/leafletmap/...`）由 `renderReport` 生成。
7. 地图：街道底图需联网加载 OSM 瓦片；`window.L` 不存在时自动回退离线轨迹图（smoke 环境即为该路径）。
8. 所有数据本地优先；GitHub 同步失败不影响本地保存（toast 提示）。
9. `deploy.ps1` 保持 ASCII-only（中文会被 Windows PowerShell 5.1 按 GBK 读乱码）。
10. 演示数据带 `demo:true`；设置页「清除演示数据」会删掉所有 `demo` 记录；载入对比/趋势/画像演示数据前也会先清除旧演示数据，启动时清理旧格式演示记录。

---

## 12. 已知限制与路线图

**限制**
- PWA 采样约 50–60Hz；需屏幕常亮、页面在前台（切后台丢帧会警告并降低置信度）。
- 面向 Android Chrome；iOS Safari 限制更严。
- GPS 隧道/高楼峡谷漂移；已剔除跳点并按置信度提示。
- 街道底图需联网 + 国内 OSM 瓦片速度不稳定（可切离线简图）。
- 画像对比/趋势基于缓存 `meta.scores`，权重改变后 `overall` 会按当前权重重算（维度分不受权重影响，一致性除外）。
- ISO 加权为近似双二阶带通（20Hz 网格，奈奎斯特 10Hz），非计量级。

**路线图（未实现）**
- 超速维度（需 OSM 限速/地图匹配数据）
- 手机分心检测、司机/乘客判别
- OBD / 车机数据融合
- 实时语音提醒
- 报告导出图片/分享
- 原生封装（Capacitor）支持熄屏后台记录与更高采样率
- 云端聚合统计与账号

---

## 13. 新 Agent 接手步骤

1. 读本文件 + `README.md` + `RESEARCH.md`。
2. `node test/simulate.mjs && node test/github.mjs && node test/profile.mjs && node test/smoke.mjs` 确认基线（应为 29/12/32/81 全过）。
3. 改代码：按“开发约定”注意 `SHELL`、版本号、基础名分组、测试回归。
4. 升级 `js/version.js` → 跑全部测试 → `git add -A && git commit && git push` → 等 Actions → 手机验证底部版本号。
5. 若需扩展引擎，优先在 `analysis.js` 纯函数中实现并补充 `test/simulate.mjs` 断言；若扩展 UI，先加 `index.html` 结构与 `css/app.css` 样式，再在 `ui.js` 接线，并更新 `test/smoke.mjs`。

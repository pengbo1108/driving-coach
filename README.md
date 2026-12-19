# 驾驶风格评估 · 同路线驾驶技术对比

一个**免安装的网页 App（PWA）**，用手机的 **GPS + 加速度计 + 陀螺仪**，在同一条路线上记录两位司机的驾驶数据，从 **舒适 / 干脆 / 平稳安全 / 效率 / 一致性** 五个维度评判谁开得更好。

- 📱 手机固定车上即可，**斜放/竖放/平放都行**，自动标定方向。
- 🏎️ 记录时实时显示**赛车 G 值球**（摩擦圆）：一个点随加速/刹车/拐弯移动，并显示 **X 横向、Y 纵向、Z 颠簸度**。
- 🗺️ 对比页含**街道底图**（Leaflet + OpenStreetMap，需联网）与离线轨迹简图可切换；一键**生成演示对比**；**多记录趋势曲线**。
- ☁️ 部署到 **GitHub Pages** 后手机 anywhere 可访问；记录数据可同步到你的**私有 GitHub 仓库**。
- 🔒 数据默认存手机本地；云同步用你自己的令牌，GPS 隐私不公开。

---

## 一、部署到 GitHub Pages（推荐）

Pages 自带 HTTPS，手机在任何地方都能打开，**无需 Chrome flag、无需局域网、无需管防火墙**。

### 1. 准备
- 一个 GitHub 账号；本机安装 [git](https://git-scm.com)。
- 在本目录打开终端（PowerShell）。

### 2. 一键部署
```powershell
.\deploy.ps1 -Username 你的用户名 -Repo driving-coach
# 或提供令牌自动创建公开仓库：
.\deploy.ps1 -Username 你的用户名 -Repo driving-coach -Token ghp_xxxxxxxx
```
脚本会：初始化 git → 提交 → 创建/关联公开仓库 → 推送。

> 若执行策略限制，先运行 `Set-ExecutionPolicy -Scope Process Bypass`。
> 也可手动：`git init -b main && git add -A && git commit -m init && git remote add origin https://github.com/你的用户名/driving-coach.git && git push -u origin main`

### 3. 启用 Pages（仅首次）
1. 打开 `https://github.com/你的用户名/driving-coach/settings/pages`
2. **Build and deployment → Source** 选 **「GitHub Actions」**。
3. 等仓库 **Actions** 标签页里的 `Deploy to GitHub Pages` 跑完（约 1 分钟）。

### 4. 访问
```
https://你的用户名.github.io/driving-coach/
```
手机浏览器打开即可（建议「添加到主屏幕」）。以后每次 `git push`，Actions 自动重新发布。

---

## 二、GitHub 数据同步（私有仓库 + 令牌）

应用代码在**公开**仓库（不含个人数据）；你的记录数据写入**另一个私有仓库**，GPS 轨迹不公开。

### 1. 创建私有数据仓库
GitHub → New repository → 名如 `driving-data` → 选 **Private** → 创建（可空仓库）。

### 2. 创建细粒度令牌（PAT）
GitHub → Settings → Developer settings → **Personal access tokens → Fine-grained tokens → Generate new token**：
- **Repository access** → Only select repositories → 选 `driving-data`
- **Permissions → Repository permissions → Contents** → **Read and write**（Metadata 会自动只读）
- 生成并复制令牌（`github_pat_…`）。

### 3. 在 App 里配置
打开 App → **设置页 → GitHub 数据同步**：填用户名、`driving-data`、令牌、分支 `main` → **测试连接** → **保存配置**。
- 令牌**只存在手机浏览器本地**，绝不写入公开代码。
- 勾选「记录结束后自动上传」：每次记录结束自动写入私有仓库。
- 历史页 **☁ 拉取**：换设备时把云端记录拉回本地。

> 上传用 GitHub Git Data API，支持大文件；每条记录存为 `sessions/<id>.json`。

---

## 三、本地运行（可选，局域网调试）

```bash
node server.js          # 默认 8080，零依赖
```
电脑自测 `http://127.0.0.1:8080`。手机局域网访问需安全上下文：
- **Chrome flag 法**：手机 Chrome 开 `chrome://flags/#unsafely-treat-insecure-origin-as-secure`，右侧选 Enabled，在出现的输入框填 `http://电脑IP:8080`，Relaunch，再访问。
- 若手机访问不到，多为 **Windows 防火墙**拦截入站：管理员 PowerShell 运行
  `netsh advfirewall firewall add rule name="Driving Coach 8080" dir=in action=allow protocol=TCP localport=8080`。
- 部署到 Pages 后无需以上任何步骤。

---

## 四、使用流程

1. **记录页**：司机名默认是**不重复的时间戳**（如 `司机-1219-021817-123`），可改；路线名**沿用上一次**（首次为时间戳），便于两位司机跑同一路线对比。
2. 点「开始记录」→ **静止约 3 秒**标定竖直方向 → 正常出发，加减速几次完成车头方向标定（显示「标定完成 ✓」）。
3. 看着 **G 值球**正常开完整条路线 → 「结束并分析」→ 自动评分、存本地（配置后自动上传 GitHub）。
4. 换另一位司机，**同一路线名**再记一次。
5. **历史页**勾选两条同路线记录 →「对比所选两条」。
6. **对比页**：总分胜负、五维雷达图、分段热力图、速度-距离曲线、显著事件、公平性说明。

> 建议每位司机同路线**多跑几次**：一致性维度会纳入多次记录波动，单次对比受路况影响较大。

---

## 五、实时可视化（赛车 G 值球）

- **G 值球（摩擦圆）**：中心为 0，点的位置 = (横向 G, 纵向 G)。加速向上、刹车向下、左弯向左、右弯向右；带尾迹与 0.3/0.6/0.9/1.2g 环，点颜色随 G 值由绿到红。**标定前晃动手机也有实时反应**（用重力定义的水平面显示原始水平加速度，行驶后自动切换车头坐标）。
- **X/Y/Z 显眼卡片**：三张带色条卡片横排，实时显示 X 横向、Y 纵向（m/s²）与 Z 颠簸度。
- **Z 颠簸度**：竖直加速度去慢变基线后的高频残差 RMS（m/s²），量化路面颠簸/抖动，配进度条与「平稳/轻微/明显/颠簸」标签。

---

## 六、五维评分

| 维度 | 衡量什么 | 关键指标 |
|---|---|---|
| **舒适** | 乘客是否难受、晕车 | 纵/横向 jerk 的 RMS 与 P90、过弯横向加速度、**刹停点头**、细碎振动 |
| **干脆** | 动作果断利落 | 油门反复率、点刹比例、加速持续度、犹豫（温和的油门↔刹车交替）、出弯给油延迟 |
| **平稳安全** | 急动作少、速度稳 | 急刹/急加速/急转弯次数（每公里）、最大横向加速度、速度波动 |
| **效率** | 少无谓加减速 | 加速-刹车循环耗能（每公里）、循环次数、怠速占比 |
| **一致性** | 表现稳定 | 单程内每公里得分变异系数 + 同司机同路线多次记录总分波动 |

- 总分 = 加权和，**权重设置页可调**（自动归一化）。默认：舒适 30 / 干脆 20 / 安全 25 / 效率 15 / 一致性 10。
- **舒适与干脆有时冲突**，故用雷达图分维度呈现而非单一排名。
- 事件阈值：急刹 < −3.0 m/s²，急加速 > 2.8 m/s²，急弯 > 3.2 m/s²。
- **刹停点头**：锚定停稳前最后一段明显制动的减速度（因果滤波，避免零相位滤波把松刹车动作向前涂抹）。
- **ISO 2631 风格舒适**（v1.6.0）：竖直 Wk 频率加权 RMS、水平 0.1–0.5Hz **晕车剂量**、冲击 **VDV（四次方）**；并报告 **Macc/Mjerk** 与**激进时间占比**。详见 [RESEARCH.md](RESEARCH.md)。
- **可执行改进建议**（v1.6.0）：按优先级给出针对性改进话术（对标 Volvo Safety Coach / Nexar）。

---

## 七、任意安装姿态原理

1. **定「上」**：静止时用重力向量定竖直方向；行驶中门控 EMA 持续校正（只在接近匀速直线时更新）。
2. **定「车头」**：水平加速度与 GPS 速度变化率相关解出前向轴；陀螺仪横摆角速度交叉校验侧向符号。
3. **分解**为纵向（油门/刹车）与横向（拐弯）。
4. **移位检测**：手机被碰动（夹角持续 >20°）自动重标定并警告。

记录中请勿移动手机，两位司机最好同一安装方式。

---

## 八、公平对比与置信度

- **地理最近邻匹配**：两条记录按真实 GPS 位置把靠近的路段（10m 分箱）配成「共同路段」，抗里程漂移、抗不同起点；只有地理上靠近（阈值 45m）的路段才计入对比，**不同道路自动排除**，真正聚焦一致路线。
- **路线轨迹地图**：对比页提供两种视图可切换——**街道底图**（Leaflet + OpenStreetMap 瓦片，需联网，本地打包 Leaflet 库）与**离线轨迹简图**（自绘 Canvas，零依赖）。叠加两位司机真实路径，共同路段加粗并按胜负着色，偏离段淡化，含起点/终点/比例尺/指北。
- **演示数据**：对比页「生成演示对比」一键造两条同路线记录（平顺 vs 激进）看完整报告；趋势页「载入趋势演示数据」造 5 次记录看趋势。设置页可「清除演示数据」。
- **多记录趋势**：趋势页按司机+路线分组，≥2 条记录即绘总分（粗）+五维（细）随时间曲线。
- 红绿灯/拥堵段尽量剔除。报告给出重叠率、共同里程、分段胜负、用时差、置信度。
- 路况/天气/胎压差异仍会影响结果；本工具用于驾驶风格自评对比，非专业安全鉴定。

---

## 九、隐私

- 数据默认仅存手机浏览器（IndexedDB）。
- 云同步写入**你的私有仓库**，令牌仅存本机；应用公开代码不含任何个人数据或令牌。
- 设置页可导出 JSON 备份 / 导入 / 清空。

---

## 十、测试

```bash
node test/simulate.mjs   # 引擎仿真：3 风格 × 任意姿态 + 颠簸度 + 地理聚焦 + ISO/建议，29 项
node test/github.mjs     # GitHub 同步纯函数（Base64/路径/树体），12 项
node test/smoke.mjs      # 浏览器级集成（jsdom）：记录→历史→对比→趋势→演示→G值球→地图→建议，49 项
```
冒烟测试需开发依赖：`pnpm install`（或 `npm install`）。**App 运行零依赖**。

---

## 十一、已知限制

- PWA 采样约 50–60Hz；需屏幕常亮、页面在前台（切后台丢帧会警告）。
- 面向 Android Chrome；iOS Safari 限制更严。
- GPS 在隧道/高楼峡谷可能漂移，App 剔除跳点并降低置信度。
- GitHub 同步需联网；未配置时仍纯本地可用。

---

## 十二、项目结构

```
driving-coach/
├── index.html            # 单页应用
├── css/app.css
├── js/
│   ├── analysis.js       # 核心引擎 + BumpMeter（纯函数）
│   ├── sensors.js        # GPS+IMU 采集、Wake Lock、实时标定、G值/颠簸输出
│   ├── store.js          # IndexedDB 本地存储 + 导出/导入 + 设置
│   ├── github.js         # GitHub 私有仓库同步（Git Data API）
│   ├── demo.js           # 浏览器端演示数据生成（对比/趋势）
│   ├── charts.js         # Canvas 雷达图/热力条/速度曲线/G值球/轨迹图/趋势
│   ├── version.js        # 单一版本源（界面版本号 + SW 缓存名都引用它）
│   ├── vendor/leaflet.js # 本地打包的 Leaflet 街道底图库
│   └── ui.js             # 界面主控
├── sw.js / manifest.webmanifest / icons/
├── server.js             # 本地静态服务器（零依赖）
├── deploy.ps1            # 一键部署到 GitHub Pages
├── RESEARCH.md           # 市场/技术对标研究与优化依据（含来源）
├── .github/workflows/deploy.yml   # Pages 自动发布
└── test/                 # gen / simulate / github / smoke
```

---

## 十三、后续可扩展

- 实时语音提醒、多次记录趋势聚合、地图轨迹回放
- 原生封装（Capacitor）以支持熄屏后台记录与更高采样率
- 云端聚合统计与分享报告

---

## 十四、版本管理

- **单一版本源**：`js/version.js` 里的 `APP_VERSION` 与 `BUILD_DATE`。
- 页面**底部始终显示** `v版本号 · 构建日期`，设置页「关于」也有完整版本，便于在手机上确认当前加载的是哪个版本。
- **Service Worker 缓存名自动跟随版本**（`driving-coach-v<APP_VERSION>`），版本一变即清理旧缓存、拉取新资源。
- **每次更新流程**：改 `js/version.js` 的 `APP_VERSION`（语义化版本，如 1.3.0 → 1.4.0）和 `BUILD_DATE` → `git push` → 等 Actions 发布 → 手机彻底关闭页面重开。
- 若手机底部版本号没变，说明仍在用旧缓存：彻底关闭页面/PWA 重开，或清该站点缓存。

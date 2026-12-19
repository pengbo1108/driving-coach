# 对标研究与技术优化依据

本文件汇总市面上同类软件/技术方案，以及本方案据此做的优化。所有外部结论均标注来源。

## 一、市场同类方案

### 车险 UBI / telematics 评分
- **Volvo Safety Coach**（2026，瑞典/挪威首发）：车机或手机运行，分析刹车/加速/过弯，生成动态评分**并给出改进建议**，可对接保险 Volvia 换取费率。→ 本方案采纳：**可执行改进建议**。[Automotive World](https://www.automotiveworld.com/news/volvo-debuts-safety-coach-app-in-sweden-and-norway/) · [网通社](https://www.cpcaauto.com/newslist.php?types=news&id=14373)
- **Nexar Drive Score**：加速度计+GPS，急刹阈值 **0.3–0.4g**，强调「如何改进」。→ 印证本方案 −3.0 m/s²（≈0.31g）阈值合理。[Nexar](https://www.getnexar.com/blog/nexar-drive-score-explained-how-to-improve)
- **Zego Sense**：手机传感器监测急刹/急加速/急弯，**长时间平均**避免单次偏差，能区分司机/乘客。→ 本方案采纳：多记录趋势/一致性。[Zego](https://mobileapi.zego.com/blog/how-to-improve-your-driver-score-for-a-better-price-at-renewal/)
- **DriveWell**：百分制总分+子分（手机分心、急刹、超速、急加速、过弯），按**近两周滚动**计算。[DriveWell FAQ](https://www.modot.org/sites/default/files/documents/MO%20Drivewell%20FAQs.pdf)
- **中国 UBI**：手机 App 或 OBD 盒子；维度含急加速/急刹/急弯/**超速/深夜驾驶/里程**；ML 关联出险概率。[科普中国](https://cloud.kepuchina.cn/newSearch/imgText?id=7457913555839283200)

### 赛车遥测 / DAQ
- **Harry's LapTimer / RaceChrono**：手机变数据采集仪，G 值、刹车点、油门犹豫、转向平顺度；**稳固支架**保证加速度计参考系一致。→ 印证本方案 G 值球 + 安装姿态标定 + 移位检测。[Grassroots Motorsports](https://grassrootsmotorsports.com/articles/phone-data-acquisition-apps/) · [Race Watch](https://eathealthy365.com/using-race-watch-software-for-performance-data/)

### 学术 / 开源
- **TU Delft + CBR（Transportation Letters 2024）**：手机加速度+GPS 可区分谨慎/正常/激进；指标 **Macc（平均绝对加速度）、Mjerk（平均绝对加加速度）、HarshA 率、均速、超速**；车型与路线影响指标→需归一化。→ 本方案采纳 Macc/Mjerk，并按共同路段归一对比。[论文](https://www.tandfonline.com/doi/full/10.1080/19427867.2024.2352198)
- **insurance-telematics（HMM）**：用隐马尔可夫把驾驶分成谨慎/正常/激进潜状态，**「激进状态时间占比」比原始计数更能预测风险**。→ 本方案采纳：激进时间占比指标。[PyPI](https://pypi.org/project/insurance-telematics/0.1.7/)
- **CBANet（arXiv）**：纵向 ±0.3g、横向阈值来自文献，保守可复现的事件检测。[arXiv](https://ar5iv.labs.arxiv.org/html/2605.23471)
- **TelemetryAnalyzer**：**必须用接收机多普勒速度，不能用位置差分求加速度**（Δ位置/Δt² 把 GPS 噪声平方放大→停车也报急刹）；宁缺勿假。→ 本方案优先 GPS speed 字段，事件用 IMU 加速度。[pub.dev](https://pub.dev/documentation/nativ_maps_flutter/latest/nativ_maps_flutter/TelemetryAnalyzer-class.html)
- **西南交大学报 2022**：重力矫正垂向 + 横纵向正交性矫正水平 + 极大似然估计角度，实测偏差 0.25°。→ 与本方案重力+相关性标定思路一致。[论文](https://opaj.napstic.cn/periodicalArticle/0120220800911824)
- **US9936358 专利**：加速度计+陀螺仪求旋转矩阵，手机系→车体系对齐。[专利](http://patentimages.storage.googleapis.com/bd/46/42/64d9703e89521c/US9936358.pdf)

### 舒适 / 振动标准
- **ISO 2631-1:1997**：舒适/健康/感知 **0.5–80Hz** 频率加权（竖直 Wk、水平 Wd）；**晕车 0.1–0.5Hz（Wf）**；crest factor>9 判冲击，改用 **MTVV（移动 RMS）或 VDV（四次方剂量）**。[ETH Genser](https://www.research-collection.ethz.ch/bitstream/handle/20.500.11850/488820/Genser_EtAl_SVTWP_2021.pdf) · [NASA HUDH](https://www.nasa.gov/wp-content/uploads/2015/03/human_integration_design_handbook_revision_1.pdf) · [INSST](https://www.insst.es/documents/94886/203536/Gu%C3%ADa+t%C3%A9cnica+para+la+evaluaci%C3%B3n+y+prevenci%C3%B3n+de+los+riesgos+relacionados+con+las+vibraciones+mec%C3%A1nicas+2025.pdf)
- **VDV 公式**：`VDV = (∫a⁴dt)^{1/4}`（m/s^1.75）；`eVDV = 1.4·a_rms·t^{0.25}`（crest<6）。[Polito  thesis](https://webthesis.biblio.polito.it/secure/7093/1/tesi.pdf)

## 二、本方案据此做的优化（v1.6.0）

1. **ISO 2631 风格频率加权舒适**：竖直 Wk 近似带通（~4–8Hz）加权 RMS；水平 Wf 近似（0.1–0.5Hz）**晕车剂量**；冲击用 **VDV（四次方）** 与 crest factor。融入舒适评分（25% 权重）。
2. **激进状态时间占比**（|纵向|>0.3g 或 |横向|>0.35g 的时间比例）融入安全评分；并报告 **Macc / Mjerk**（TU Delft）。
3. **可执行改进建议**（Volvo/Nexar 式）：按优先级针对刹停点头、顿挫、晕车晃动、点刹、油门反复、急动作、无谓加减速等给出具体改进话术。
4. **阈值与工程实践对齐**：急刹 −3.0 m/s²≈0.31g（Nexar 0.3–0.4g 区间）；优先多普勒速度、事件用 IMU（避免位置差分假阳性）。

## 三、与商业方案的差异 / 局限

- 本方案**纯本地隐私优先**、零运行依赖、任意安装姿态自动标定、同路线**地理最近邻**聚焦共同路段对比——这是多数消费 App 不强调的。
- **未实现**（路线图）：超速（需限速地图数据）、手机分心检测、司机/乘客判别、OBD 深度融合、云端 ML 风险模型。这些依赖额外数据源或标注，超出当前纯传感器范围。
- ISO 加权用**近似双二阶带通**实现（分析网格 20Hz，奈奎斯特 10Hz），非标准精确加权曲线；VDV/晕车剂量为相对评分服务，非计量级绝对值。

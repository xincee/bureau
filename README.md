# 文枢 · Bureau

**本地优先的个人文件管家、可溯源个人知识库、AI 双色语义看板与公章行政工作台**  
**Local-first Desktop File Workbench, Grounded KB, AI Semantic Canvas & E-Seal Admin Registry**

[中文说明](#中文简介) · [English](#english) · [Releases](../../releases)

---

<a id="中文简介"></a>
## 中文简介

**文枢 · Bureau** 是一款基于 Electron + React + TypeScript + SQLite 构建的本地优先 Windows 桌面应用。它把“混乱文件夹的智能梳理”、“带原文出处的个人知识库”、“激发洞察的双色语义看板”与“轻量化行政资产及公章用印台账”融为一体——所有索引、印章底图与知识资产默认保存在本机，支持直接接入本机 **Ollama** 多模态视觉模型（如 `qwen2.5vl:7b`）全离线运行。

### 核心特性

1. **安全文件索引与自动整理**
   - **只读 / 托管双模式**：只读目录仅建索引与缩略图、绝不改动原文件；托管目录才允许规范化移动与重命名。
   - **预览确认 & 一键整批撤销**：所有移动与改名均先预览「原路径 → 新路径」清单，执行后支持整批一键精准还原；**文枢从不删除文件**。
   - **版本组 & 重复查重**：自动归拢相似名称与多版文稿，识别完全重复副本。

2. **本机多模态 AI 文件分析**
   - 直连本机 **Ollama** 等 OpenAI 兼容接口，支持视觉模型离线看图识别画面、读取文档摘要。
   - 自动识别文件用途、分类归属、建议标签与规范目录文件名，审核确认后一键入队联动「自动整理」真实归档。

3. **可溯源个人知识库**
   - **原文片段级出处**：每条知识条目绑定源文件路径、摘录片段与行号，点击即可定位原始材料。
   - **改动过期提醒**：底层原文件更新或缺失时，对应知识条目自动高亮提示核查。
   - **AI 起草与循证问答**：从选中文件、目录或分类批量提炼知识草稿，问答严格依据已有条目并标注出处。

4. **自由画布看板 & 双色语义连线引擎**
   - **青蓝「两两关联线」**：连接任意两张卡片并选择分析视角（`通用洞察`、`找商业机会`、`复盘找原因`、`对比优劣`、`提炼成SOP`、`给以后自己生意复用` 或自定义问题），自动在连线旁生成**关联分析卡**。
   - **金橙「多点汇流线」**：选取 3 张及以上卡片，用金色汇流曲线聚合为一张**综合洞察卡**，支持**衍生卡继续作为源节点递归综合**，以及**一键升格进知识库**带齐完整上游证据链。
   - **发现隐藏关联 & 批量摘取整合**：AI 扫描画布用虚线推荐潜在关联与聚簇；批量摘取看板要点时自动与已有知识库比对为 **新建 / 合并补充 / 口径冲突对照**。

5. **公章软件盖章与行政台账（v0.4.7 增强）**
   - **软件内视觉盖章工作台**：支持从**文枢库或电脑直接选择** `PDF` 合同/报价单/PI 及图片在线拖拽放章、设置毫米尺寸/角度/浓淡，印章下方支持**可选红色日期**，多页 PDF 一键加盖右侧**【骑缝章】**；内置**白底红章自动抠图**与可选**用印口令保护**。导出不破坏原文字排版、不覆盖原文件的 `-已盖章` 副本并自动归入同文件版本组。（注：视觉电子章不含第三方 CA 司法数字签名。）
   - **公章、证照到期与用印双模式台账**：同时记录「软件盖章」「在柜用印」「外带借出/归还」，每笔流水直接绑定留档扫描件/审批图；支持按印章筛选流水，一键导出《用印台账》Markdown 与 **Excel CSV**。证照/资产支持到期/年检日自动进入「到期提醒」，首页新增**行政公章汇总卡**一键直达待关注事项。
   - **物料盘点、展会打包借还与达人寄样**：支持供应商与参考单价记录、展会多件「批量打包借出 / 整批核对归还」、报损/现场赠出 `adjust` 平账、外部收件方与快递单号隔离登记，以及物料台账一键导出 **Excel CSV**。
   - **工作手机号 → 社媒账号矩阵 & 交接清单**：每张手机卡下挂载跨平台社媒账号、所属品牌、保险箱索引与「社媒素材」排期联动；一键生成按人汇总的 Markdown 离职/调岗交接清单。

6. **日常入口与三套主题**
   - 全局快捷键搜索浮窗（`Alt+Space`）、系统托盘、Windows 右键菜单、每日工作日志与「10 分钟首次理顺」向导；内置 `标准`、`EVA·深色`、`EVA·白色`。

### 快速开始（Windows）

- **直接运行便携版**：前往 [**Releases**](../../releases) 下载最新 `文枢-v0.4.7-win-x64.zip`，解压后双击 `文枢.exe` 即可使用。
- **开启全离线视觉 AI（可选）**：安装 [Ollama](https://ollama.com/) 并执行 `ollama pull qwen2.5vl:7b`，然后在文枢右上角 **设置 → AI 模型 → Ollama 视觉版 (qwen2.5vl:7b) → 检测本机模型 → 保存并开启**。

---

<a id="english"></a>
## English

**WenShu · Bureau** is a local-first Windows desktop workspace (Electron + React + TypeScript + SQLite) uniting **safe folder indexing & organization**, a **source-grounded personal KB**, an **AI dual-color semantic canvas**, and an **offline e-seal stamping & administrative registry**. Everything stays locally on your machine with native offline support for **Ollama** vision-language models (such as `qwen2.5vl:7b`).

### Key Capabilities

- **Safe Indexing & Reversible Organization**: Dual `readonly` / `managed` modes, full `before → after` move/rename preview, batch **Undo**, and a strict guarantee that **Bureau never deletes your files**.
- **Local Multimodal File Analysis**: Offline image/document classification, tag extraction, and smart filing queue via Ollama or any OpenAI-compatible endpoint.
- **Grounded Personal Knowledge Base**: Citation-linked Q&A, snippet-level file provenance, and automatic staleness alerts when source documents change.
- **Freeform Canvas & Dual-Color Semantic Links**: Cyan pairwise relation analysis cards, amber-gold multi-node synthesis hubs with recursive linking, AI link discovery, and batch harvest into KB (**Create / Merge / Conflict**).
- **Offline Visual E-Seal Stamping & Admin Registry (`v0.4.7`)**:
  - Interactive PDF & image visual stamp placement (picking files from the library or directly from your PC) with millimeter sizing, optional **red stamp date** below the seal, rotation/opacity controls, multi-page right-edge **cross-page seam stamping (骑缝章)**, built-in white-paper red-seal PNG cutout, and optional PIN protection—preserving original files, creating suffixed version-grouped copies, and logging every impression with linked evidence files. *(Visual e-seal only; does not replace CA-certified legal digital signatures.)*
  - Seal-filtered ledger & supplies stocktake (`adjust` / loss write-off), batch event kit checkout/return, supplier/MOQ metadata, external influencer sample tracking (`counterparty` & `trackingNo`), **Excel-ready CSV export** for seal & supplies ledgers, **certificate/asset expiry reminders**, **Home admin & seal summary card**, phone SIM → multi-account social matrix, and per-person handover checklists.
- **Daily Workbench & 3 Switchable Themes**: Global quick-search (`Alt+Space`), system tray, Explorer context menu, Daily Work Log, 10-minute Onboarding Wizard, and three themes (`Standard`, `EVA Dark`, `EVA Light`).

### Quick Start

1. **Portable Windows Build**: Download `文枢-v0.4.7-win-x64.zip` from [**Releases**](../../releases), extract it, and run `文枢.exe`.
2. **Offline Local AI (Optional)**: Install [Ollama](https://ollama.com/), run `ollama pull qwen2.5vl:7b`, and configure it under **Settings → AI Model**.
3. **Build from Source (Node.js 20+)**:

```bash
npm install
npm run build
npm test
npm start
```

---

## Project Structure / 项目结构

```text
├── src/
│   ├── core/        # SQLite store, auto-organize, KB, semantic canvas, admin & PDF e-seal engine
│   ├── main/        # Electron main process, IPC, quick-search, tray & shell menu
│   └── renderer/    # React UI, stamp studio modal, canvas editor & 3 themes
├── test/            # Vitest unit tests & theme/schema/stamp/admin regression suites
├── e2e/             # Playwright Electron end-to-end UI tests & mock AI server
└── scripts/         # esbuild bundler & portable ZIP packager
```

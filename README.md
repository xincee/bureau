# 素库 (Suku)

**本地优先的个人文件管家、可溯源个人知识库与 AI 双色语义看板**  
**Local-first Desktop File Manager, Grounded Personal Knowledge Base & AI Semantic Canvas**

[中文说明](#中文简介) · [English](#english) · [Releases](../../releases)

---

<a id="中文简介"></a>
## 中文简介

**素库 (Suku)** 是一款基于 Electron + React + TypeScript + SQLite 构建的本地优先 Windows 桌面应用。它把“混乱文件夹的智能梳理”、“带原文出处的个人知识库”与“激发洞察的双色语义看板”融为一体——所有索引与知识资产默认保存在本机，支持直接接入本机 **Ollama** 多模态视觉模型（如 `qwen2.5vl:7b`）全离线运行。

### 核心特性

1. **安全文件索引与自动整理**
   - **只读 / 托管双模式**：只读目录仅建索引与缩略图、绝不改动原文件；托管目录才允许规范化移动与重命名。
   - **预览确认 & 一键整批撤销**：所有移动与改名均先预览「原路径 → 新路径」清单，执行后支持整批一键精准还原；**素库从不删除文件**。
   - **版本组 & 重复查重**：自动归拢相似名称与多版文稿，识别完全重复副本。

2. **本机多模态 AI 文件分析**
   - 直连本机 **Ollama** 等 OpenAI 兼容接口，支持视觉模型离线看图识别画面、读取文档摘要。
   - 自动识别文件用途、分类归属、建议标签与规范目录文件名，审核确认后一键入队联动「自动整理」真实归档。

3. **可溯源个人知识库**
   - **原文片段级出处**：每条知识条目绑定源文件路径、摘录片段与行号，点击即可定位原始材料。
   - **改动过期提醒**：底层原文件更新或缺失时，对应知识条目自动高亮提示核查。
   - **AI 起草与循证问答**：从选中文件、目录或分类批量提炼知识草稿，问答严格依据已有条目并标注出处。

4. **自由画布看板 & 双色语义连线引擎**
   - **青蓝「两两关联线」**：连接任意两张卡片并选择分析视角（`通用洞察`、`找商业机会`、`复盘找原因`、`对比优劣`、`提炼成SOP`、`给以后自己生意复用` 或自定义问题），自动在连线旁生成**关联分析卡**（`因果` / `对比差异` / `互补组合` / `矛盾冲突` / `前置条件` / `可迁移复用`、依据与建议动作）。
   - **金橙「多点汇流线」**：选取 3 张及以上卡片，用金色汇流曲线聚合为一张**综合洞察卡**，提炼底层规律、盲区风险与衍生机会；支持追加新卡片「重新综合」、把**衍生卡继续作为源节点递归综合**，以及**一键升格进知识库**带齐完整上游证据链。
   - **发现隐藏关联 & 批量摘取整合**：AI 扫描画布用虚线推荐潜在关联与聚簇；批量摘取看板要点时自动与已有知识库比对为 **新建 / 合并补充 / 口径冲突对照**，避免知识碎片化。
   - **画布降噪视图**：衍生卡支持收起/展开折叠态、按连线类型过滤与「链路聚焦」高亮上下游推导链；支持手工锁定防 AI 覆盖，及上游资料变更后的「源资料已变 · 可重算」提醒。

5. **行政台账与日常工作台**
   - **物料登记与领用归还**：登记工作手机、拍摄器材、样品与办公耗材；支持借出、分批/全量归还、补货、低库存预警及归还期限自动进入「到期提醒」。
   - **工作手机号 → 社媒账号矩阵**：在每个工作手机号名下集中管理绑定的 TikTok / Instagram / YouTube / 小红书 / 微信等社媒账号、所属品牌、恢复邮箱与保险箱索引提示，关联插卡的实体手机，并与「社媒素材」排期自动联想；支持按人一键导出资产与社媒交接清单。
   - **快速入口与三套主题**：全局快捷键搜索浮窗（`Alt+Space`）、系统托盘、Windows 右键「放进素库」、每日工作日志与「10 分钟首次理顺」向导；内置 `标准`、`EVA·深色`、`EVA·白色`。

### 快速开始（Windows）

- **直接运行便携版**：前往 [**Releases**](../../releases) 下载最新 `suku-v0.4.5-win-x64.zip`（或 `素库-v0.4.5-win-x64.zip`），解压后双击 `素库.exe` 即可使用（无需安装）。
- **开启全离线视觉 AI（可选）**：安装 [Ollama](https://ollama.com/) 并执行 `ollama pull qwen2.5vl:7b`，然后在素库右上角 **设置 → AI 模型 → Ollama 视觉版 (qwen2.5vl:7b) → 检测本机模型 → 保存并开启**。

---

<a id="english"></a>
## English

**Suku (素库)** is a local-first Windows desktop workspace (Electron + React + TypeScript + SQLite) that combines **safe messy-folder organization**, a **source-grounded personal knowledge base**, and an **AI-powered dual-color semantic canvas**. Your index, thumbnails, vault, and knowledge base stay on your own machine, and Suku integrates natively with local **Ollama** vision-language models (such as `qwen2.5vl:7b`) for 100% offline inference.

### Key Capabilities

- **Safe Indexing & Reversible Organization**: Dual `readonly` / `managed` folder modes, full `before → after` move/rename preview, full batch **one-click Undo**, and a strict guarantee that **Suku never deletes your files**. Automatically detects version groups and exact duplicates.
- **Local Multimodal File Analysis**: Sends thumbnails/images and safe text excerpts to local Ollama or any OpenAI-compatible endpoint to explain unknown files, suggest categories/tags/filenames, and queue confirmed renames straight into Auto-Organize.
- **Grounded Personal Knowledge Base**: Links every KB entry back to exact source files, quotes, and line numbers, flags potentially stale entries when source files change, and supports AI drafting and citation-grounded Q&A.
- **Freeform Canvas & Dual-Color Semantic Links**:
  - **Cyan Pairwise Relation Edge**: Connects two cards under a chosen analytical perspective (`Business Opportunity`, `Root Cause`, `Pros/Cons`, `SOP`, `Reusable Playbook`, or custom prompt) to spawn a bound **Relation Card** with relation type, evidence points, and action hints.
  - **Amber-Gold Multi-Node Synthesis Edge**: Connects 3+ cards via converging hub curves into a single **Synthesis Insight Card** highlighting underlying patterns, blindspots/tensions, and new ideas—supporting incremental append + re-synthesis, **recursive linking** (derived cards feeding higher-level synthesis), and **one-click Promote to KB** with the full recursive evidence chain.
  - **AI Hidden-Link Discovery & Batch KB Harvest**: Suggests dashed candidate connections to accept/dismiss, and extracts insights from whole boards, frames, or selections—automatically classifying them as **Create**, **Merge**, or **Conflict** against your existing KB.
  - **Noise & Freshness Controls**: Collapsible pill mode, edge-type filters, focus-chain dimming, manual lock protection, and upstream `sourceHash` stale detection.
- **Administrative Registry (Supplies & Phone-Bound Social Matrix)**: Track reusable equipment loans (partial/full return & overdue alerts in Reminders) and consumables restock; manage work phone numbers linked to physical devices with nested multi-platform social media accounts underneath each SIM, autocompleting in Social Scheduling and generating 1-click Markdown handover checklists per staff member.
- **Daily Workbench & 3 Switchable Themes**: Global quick-search overlay (`Alt+Space`), system tray, Windows Explorer `"Send to Suku"` context menu, automatic Daily Work Log, 10-minute Onboarding Wizard, and three themes (`Standard`, `EVA Dark`, `EVA Light`).

### Quick Start

1. **Portable Windows Build**: Download `suku-v0.4.5-win-x64.zip` from [**Releases**](../../releases), extract it, and launch `素库.exe`.
2. **Offline Local AI (Optional)**: Install [Ollama](https://ollama.com/), pull a multimodal model (`ollama pull qwen2.5vl:7b`), and configure it under **Settings → AI Model**.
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
│   ├── core/        # Core engine: SQLite store, auto-organize, KB, semantic canvas & AI
│   ├── main/        # Electron main process, IPC, global quick-search, tray & shell menu
│   └── renderer/    # React UI, canvas editor, dual-color AI modals & 3 themes
├── test/            # Vitest unit tests & theme/schema regression suites
├── e2e/             # Playwright Electron end-to-end UI tests & mock AI server
├── scripts/         # Build, icon generation & portable zip packagers
└── build/           # Release assets & portable README
```

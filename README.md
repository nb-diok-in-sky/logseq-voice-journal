# 🎙️ Voice Journal — Logseq 语音日记插件

> 对着麦克风说，AI 整理成笔记，一键写入今日日记。

**工作流：录音 → 语音转写 → AI 润色 → 人工复核 → 写入 Logseq 日记 → Git 推送**

---

## 功能

- **一键录音**：工具栏点击或快捷键（默认 `Ctrl/Cmd + Shift + V`）开始录音，再按一次停止
- **语音转写**：通过 OpenAI 兼容的 ASR 接口（推荐通义千问 `qwen3-asr-flash`）转写音频
- **AI 润色**：调用对话模型修正错别字、整理口语，保留原意
- **人工复核**：润色结果可在面板中直接编辑，满意后再插入
- **灵活插入**：选择插入**今日 Journal** 或**当前光标所在块**的下方
- **Git 同步**：确认面板预览待提交改动，可编辑远程地址和分支后再推送

---

## 安装

在 Logseq 插件市场搜索 **Voice Journal** 安装，或从 [Releases](../../releases) 下载 zip 手动加载。

---

## 使用前配置

点击工具栏 ⚙️ 图标打开设置：

| 设置项 | 说明 |
|---|---|
| API 地址 | OpenAI 兼容接口地址，如 `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| API Key | 对应服务的 Key |
| 润色模型 | 用于润色的对话模型，如 `qwen-plus` |
| 语音转写模型 | ASR 模型，如 `qwen3-asr-flash` |
| 润色提示词 | 可选，自定义润色风格 |
| Git 远程仓库 | 可选，配置后工具栏 🔼 可推送至该仓库 |

> **推荐服务**：[通义千问（阿里云）](https://dashscope.aliyun.com) — 同一个 URL + Key 同时支持转写和润色。

---

## 截图

![设置面板](screenshots/settings.png)

![录音面板](screenshots/recording.png)

---

## 快捷键

默认键位：`Ctrl + Shift + V`（Mac 为 `Cmd + Shift + V`）

在 Logseq **设置 → 快捷键(Keymap)** 中搜索「Voice Journal」可自定义键位。

---

## 支持的 API 服务

任何兼容 OpenAI 协议的服务均可使用：

- **通义千问**（推荐，同时支持 ASR 转写和润色）
- DeepSeek（不支持 ASR，仅润色）
- OpenAI
- Ollama 本地模型（不支持 ASR）

---

## 已知限制

- 仅支持 **Logseq 桌面版**，移动版不支持插件
- 语音转写需要支持 `input_audio` 的 ASR 接口（OpenAI Whisper / 通义千问等）
- Git 推送作用于**当前打开的图谱目录**，笔记目录与 Git 仓库须为同一个

---

## License

AGPL-3.0

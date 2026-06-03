# Voice Journal 维护文档

本文档面向插件的开发者与维护者，描述项目架构、构建流程、扩展方式与发布规范。终端用户的使用说明请参阅 `README`（如有）。

---

## 1. 项目概述

Voice Journal 是一个 Logseq 插件，提供「语音录入 → 实时转写 → AI 润色 → 人工确认 → 写入日记 → Git 推送」的学习日记工作流。插件完全在本地运行，底层数据为 Logseq 的 Markdown 文件，对 Git 友好。

- **运行环境**：Logseq 桌面版（基于 Electron / Chromium）
- **许可证**：AGPL-3.0
- **数据存储**：Logseq 当前 graph 的 `journals/` 目录（Markdown）

---

## 2. 技术栈

| 项目 | 选型 | 说明 |
| --- | --- | --- |
| 语言 | TypeScript | 严格模式（`strict: true`） |
| 构建工具 | Vite 5 | 产物为单页静态资源，输出至 `dist/` |
| 插件 SDK | `@logseq/libs` | Logseq 官方插件接口 |
| 语音录制 | MediaRecorder | Electron 原生可用，在父窗口取麦克风 |
| 语音转写 | 服务端 ASR（qwen3-asr-flash） | OpenAI 兼容 `/chat/completions` + `input_audio` |
| AI 润色 | OpenAI 兼容 `/v1` 接口 | provider 无关，支持任意兼容端点 |

---

## 3. 目录结构

```
logseq-voice-journal/
├── index.html          # 插件入口 HTML，加载 src/main.ts
├── package.json        # 包元数据 + logseq 字段（id/title/icon）
├── tsconfig.json       # TypeScript 编译配置
├── vite.config.ts      # 构建配置（base: "./" 保证相对路径）
├── logo.svg            # 插件图标
├── dist/               # 构建产物（加载插件时指向 dist/index.html）
└── src/
    ├── main.ts         # 组合根：接线 UI / 工具栏 / provideModel，编排业务流程
    ├── ui.ts           # UI 渲染层：面板 HTML 注入与 DOM 读写
    ├── speech.ts       # MediaRecorder 录音封装
    ├── ai.ts           # AI 连接层：模型拉取、转写、润色、连通性测试
    ├── journal.ts      # 日记写入 + Git 操作适配层
    ├── settings.ts     # 配置读写适配层（封装 logseq.settings）
    ├── types.ts        # 共享类型（Settings / RecordState / Preset）
    └── icons.ts        # 工具栏 SVG 图标
```

### 模块职责

- **`src/main.ts`** — 组合根（composition root），只负责接线：注册工具栏与 `provideModel` 动作，把 UI 事件连到 settings / ai / journal / speech，并编排「录音 → 转写 → 润色 → 复核 → 写入」与「Git 确认 → 推送」流程。持有录音会话状态（`recorder / timer`）。
- **`src/speech.ts`** — 导出 `isRecordingSupported()`、`startRecording(): Promise<AudioRecorder>`。基于 MediaRecorder，在父窗口上下文取麦克风以绕过 iframe 权限策略；`stop()` 产出 `{ dataUrl, mimeType, durationMs }`。
- **`src/ai.ts`** — 导出 `PRESETS`（预设端点）、`fetchModels`（拉取并过滤模型）、`transcribeAudio`（音频转写）、`polishText`（润色）、`testChat`（真实调用验证链路）。
- **`src/journal.ts`** — 导出 `insertVoiceNote`（按 `preferredDateFormat` 定位/创建当日 journal 并写入）、`gitStatus`、`gitPush`。封装所有 `logseq.Editor` / `logseq.Git` 调用。
- **`src/ui.ts`** — 渲染设置 / 录音 / Git 三类面板，提供 DOM 读写辅助；交互一律走 `data-on-click` + `provideModel`。
- **`src/settings.ts`** — 强类型 `Settings` 与 `logseq.settings` 之间的读写映射。

---

## 4. 本地开发与构建

### 安装依赖

```powershell
cd D:\logseq-voice-journal
npm install
```

### 构建（生产）

```powershell
npm run build      # 等价于 vite build，产物输出至 dist/
```

### 在 Logseq 中加载

1. Logseq → 设置 → 高级设置 → 打开 **开发者模式**
2. 插件面板 → **加载无包插件（Load unpacked plugin）** → 选择项目根目录
3. 修改代码后执行 `npm run build`，再在插件面板点 **刷新** 即可生效

> 说明：插件加载的是 `dist/index.html`（见 `package.json` 的 `main` 字段），因此每次改动 `src/` 后必须重新 `build`。

---

## 5. 关键实现要点与约束

### 5.1 UI 注入与挂载点

插件 UI 通过 `logseq.provideUI({ key, template })` 注入到 Logseq 主文档（`parent.document`），而非插件自身的 iframe。

**重要约束（与早期文档相反）**：关闭面板**必须**用 `provideUI({ template: "" })` 渲染空模板，交由 Logseq 自己的渲染器管理。**切勿**手动 `element.remove()`——那会摘掉 Logseq 渲染器仍在跟踪的节点，下次 `provideUI` 往一个已脱离文档的节点上打补丁，面板就再也开不出来了（这正是早期「关一次就再也打不开」的根因）：

```ts
export function closePanel() {
  mount(""); // mount 内部调用 provideUI({ key, template: "" })
}
```

此外，Logseq 对**相同 key + 相同 template** 会去重不重绘，导致「关闭后再开同一面板」内容不刷新。`mount()` 在模板尾部追加 `<!--vj:${Date.now()}-->` nonce 强制每次都视为新内容。

### 5.2 事件绑定

交互一律使用 `data-on-click="<methodName>"`，对应方法在 `logseq.provideModel({...})` 中注册（Logseq 官方机制）。**不**使用跨 iframe 的 `addEventListener`，避免事件绑定丢失或插件崩溃。

### 5.3 录音与转写

录音基于 MediaRecorder，在**父窗口上下文**取麦克风（`host()` 返回 `parent` 窗口）以绕过 iframe 麦克风权限策略。停止后产出音频 data URL，送 `transcribeAudio` 走服务端 ASR（OpenAI 兼容 `/chat/completions` + `input_audio`）。

> 历史说明：早期版本用 Web Speech API（`SpeechRecognition`），但它在 Logseq/Electron 中始终抛 `network` 错误（Google 云识别在真实 Chrome 外被屏蔽），已彻底弃用。

### 5.4 AI 接口

- 端点遵循 OpenAI 兼容协议：`{baseUrl}/models`（GET）与 `{baseUrl}/chat/completions`（POST）。
- `baseUrl` 由用户填写或从 `presets` 选择，**应包含 `/v1`**（预设已内置）。
- `fetchModels` 默认过滤非对话模型（embedding / 语音 / 图像 / rerank / moderation 等），过滤规则见 `ai.ts` 的 `NON_CHAT_PATTERNS`。若过滤后为空则回退完整列表。
- 润色的 System Prompt 可由用户在设置中覆盖，留空时使用 `DEFAULT_SYSTEM_PROMPT`。

### 5.5 日记写入

写入目标为当前 journal 页；若当前不在 journal 页，则按 Logseq 的 `preferredDateFormat`（读 `logseq.App.getUserConfigs()`，date-fns token，默认 `MMM do, yyyy`）定位 / 创建当日 journal。`formatJournalName` 用单次正则替换覆盖全部日期 token，避免串扰。内容以一个带时间戳的标题块（`🎙️ 语音笔记 (HH:MM)`）为父块（用页面 `uuid` 调 `appendBlockInPage`），逐行作为子块插入。

### 5.6 Git 推送

通过 `logseq.Git.execCommand([...])` 调用 Logseq 内置 Git 能力。该 API 只作用于**当前打开的图谱目录**——这就是为什么「笔记文件夹」与「git 仓库」在插件内必然是同一个（合一架构）。未在 `@logseq/libs` 类型中导出，调用处使用 `(logseq as any).Git`。

工具栏 🔼 先打开**确认面板**（`gitStatus()` 预览待提交改动 + 可编辑远程/分支），用户确认后才执行 `add → commit → push -u origin <branch>`，并自动 `remote add/set-url origin`。远程地址/分支留空则只本地提交不上传。首次推送可能需在系统 Git 凭据管理里登录。

---

## 6. 常见维护任务

### 新增一个 AI 预设端点

编辑 `src/ai.ts` 的 `presets` 对象：

```ts
export const presets = {
  // ...
  新厂商: { url: "https://api.example.com/v1", hint: "简要说明" },
};
```

### 调整非对话模型过滤规则

编辑 `src/ai.ts` 的 `NON_CHAT_PATTERNS` 数组，增删正则。注意避免误伤含 `vision` 等关键字的对话模型。

### 修改默认润色提示词

编辑 `src/ai.ts` 顶部的 `DEFAULT_SYSTEM_PROMPT` 常量。

### 修改语音识别语言

默认 `zh-CN`，由设置项 `speechLang` 控制，最终传入 `createSpeechSession(lang)`。

---

## 7. 已知限制

- **转写依赖外部服务**：语音转写走服务端 ASR（默认通义千问 `qwen3-asr-flash`），需配置可用的 URL/Key，且 provider 必须支持 `input_audio`（如 DeepSeek 不支持，需换支持语音的服务）。识别误差预期由后续 AI 润色环节修正。
- **Git API 无类型**：`logseq.Git` 未公开类型定义，升级 `@logseq/libs` 时需关注其可用性。
- **DB 版兼容性**：Logseq 正由 Markdown 版向 SQLite DB 版迁移，部分 Editor / 文件相关 API 行为可能在 DB 版下不同，升级宿主前需回归测试日记写入与 Git 流程。

---

## 8. 发布流程

1. 在 `package.json` 中递增 `version`（遵循语义化版本）。
2. 执行 `npm run build`，确认 `dist/` 产物更新。
3. 更新本文件第 9 节「变更记录」。
4. 提交并打 tag：`git tag v<version>`。
5. 若发布到 Logseq Marketplace，参照官方 marketplace 仓库的 PR 流程提交。

---

## 9. 变更记录

### v0.2.0

**语音识别（重大调整）**

- 弃用 Web Speech API：在 Logseq（Electron）中它始终抛 `network` 错误（Google 云识别服务在真实 Chrome 之外被屏蔽），无法修复。
- 改用 **MediaRecorder 录音 + 服务端 ASR 转写**：录音在父窗口上下文进行以绕过 iframe 麦克风权限策略，录得音频转 base64 data URL 后送转写接口。
- 接入 **通义千问 `qwen3-asr-flash`**：走 OpenAI 兼容的 `/chat/completions`，以 `input_audio` 形式提交音频，`extra_body.asr_options` 指定语言与 ITN。与润色对话模型共用同一 URL/Key。

**AI 连接**

- 模型下拉改为**动态拉取**：点「测试连接」从 `{baseUrl}/models` 实时获取并填充，不再硬编码。
- 新增「🧪 真实测试」按钮：真正调用一次对话接口验证「地址 + Key + 模型」整条链路可用，结果直接写回面板。
- 新增独立的「语音转写模型」设置项（`asrModel`，默认 `qwen3-asr-flash`）。
- 预设端点调整：通义千问置顶，提示其支持语音转写。

**日记写入**

- 页名按 Logseq 的 `preferredDateFormat` 生成（读 `logseq.App.getUserConfigs()`，date-fns token，默认 `MMM do, yyyy`），不再硬编码 `YYYY-MM-DD`——修复「无法在日记创建块」。
- 写入改用页面 `uuid`（而非页名）调用 `appendBlockInPage`，更稳。

**Git 同步**

- 工具栏 🔼 **不再一点就推**：改为打开确认面板，展示 `git status --short` 待提交改动，可在面板内编辑远程仓库地址与分支，点「确认提交并推送」才执行，另有「取消」。
- 远程地址/分支纳入设置（`gitRemote` / `gitBranch`），确认推送时一并保存。
- `gitPush` 重写：`add → commit → push -u origin <branch>`；自动 `remote add/set-url origin`；无改动时正常跳过；push 非零退出抛出可读错误（提示可能需登录凭据）。

**录音前配置预检**

- 「开始录音」前先检查 API 地址 + 转写模型，缺了直接拦下并弹出设置面板——不再让用户对着麦说完一大段、才在转写时被告知「未配置」。录音启动逻辑抽成 `beginRecording()`，由按钮与快捷键共用。

**请求超时**

- `ai.ts` 的 `request()` 加 `AbortController` 超时（默认 60s，转写因上传慢给 120s）。超时抛可读错误并回到可重试态，避免网络卡死时 UI 永远停在「识别中…」无法脱身。

**全局快捷键**

- 新增「开始 / 停止录音」全局快捷键（`registerCommandPalette` + 默认键位 `mod+shift+v`），录音中再按一次即停止。带默认键位故自动出现在 Logseq 的 Keymap 设置里，用户可自由改键。设置面板加了「⌨️ 如何自定义快捷键」按钮（`openKeymapHelp`）说明改键路径。
- 快捷键场景下在处理器内 `captureOriginBlock()`（没经过打开面板那一步），保证「插入到光标处」仍可用。

**插入位置可选**

- 复核面板可选插入目标：捕获到光标块时给出「✓ 今日日记 / ✓ 光标处」两个按钮，否则只显示「✓ 插入到日记」。
- 「光标处」= 插到光标所在块的**下方（同级）**，语音内容作为新标题块的子块，不打乱原层级。光标块在**打开录音面板的那一刻**捕获（`getCurrentBlock`，存 `originBlockUuid`），因为面板弹出后编辑器会失焦。
- `insertVoiceNote(text, { blockUuid? })` 重构：传 `blockUuid` 走 `insertBlock(..., {sibling:true})` 插到块下方，否则走原 journal 逻辑；返回插入位置说明供提示。

**录音健壮性**

- 转写/润色失败**不再丢音频**：录得的音频暂存在内存（`lastAudio`），转写失败进入新增的 `error` 态，可点「↻ 重试识别」一键重发，无需重录；润色失败降级到可编辑复核态并提供「↻ 重试润色」。流水线抽成 `runPipeline()`，重试即重跑。音频在成功插入 / 重录 / 取消时清空。
- 长录音护栏：录音超过 5 分钟（`RECORD_WARN_MS`）在面板内显示偏长提醒（不强制停止）；若超长录音转写失败，错误态额外提示「可能超出模型单次上限，建议分段」。

**修复**

- 关闭面板后无法再次打开：**根因是旧版的 `element.remove()`**——它摘掉了 Logseq 渲染器仍在跟踪的节点。改为用 `provideUI` 渲染空模板，并在模板尾部追加时间戳 nonce 强制重绘（解决相同 key+模板被去重不刷新）。

### v0.1.0

- 初始版本。
- 工具栏三按钮：录音、设置、Git 推送（纯点击交互，无需输入命令）。
- 录音面板：实时转写显示、停止后自动 AI 润色、结果可编辑后写入当日 journal。
- 设置面板：预设端点选择、测试连接并拉取模型、非对话模型自动过滤（可切换显示全部）、模型下拉 / 手动输入、自定义润色提示词。
- 修复：关闭面板后无法再次打开的挂载点销毁问题。

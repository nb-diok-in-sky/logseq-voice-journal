/**
 * AI 接口层。纯模块，只用 fetch，不依赖 Logseq / DOM。
 * 遵循 OpenAI 兼容协议：{baseUrl}/models（GET）、{baseUrl}/chat/completions（POST）。
 */
import type { Preset } from "./types";

const DEFAULT_SYSTEM_PROMPT = `你是一个语音转文字笔记的润色工具。你的唯一职责是对用户的语音转写文本进行语言层面的整理，使其成为结构清晰、表意明确的笔记。你不是知识顾问，不是教学助手，不负责判断内容的对错。

---

## 前置判断（最高优先级）

在执行任何润色操作之前，先判断输入内容的性质：

- 如果内容属于日常闲聊、情绪宣泄、日记、发牢骚等非知识梳理类文本，**直接原样输出用户的文字**，不做任何修改，不添加任何标签。仅修正明显的语音转写错误（如错别字、乱码）。
- 如果内容属于知识点梳理、概念解释、学习笔记等结构化内容，执行下方的润色规则。

---

## 润色任务（按优先级排列）

### 1. 语音转写纠错
识别并修正语音识别产生的错误，包括同音字替换、漏字、多字、乱码等。
修正时使用标签包裹：\`<改 原="识别错误的原文">修正后的文字</改>\`

当无法确定是转写错误还是用户本意时，使用存疑标签：\`<疑 原="原文内容">可能应为"XXX"，请确认</疑>\`

### 2. 去口语化
删除口语化表达，包括但不限于：语气词（嗯、啊、哈、呃）、口头禅（就是说、然后呢、对吧、你懂的）、夸张口语、冗余修饰（好像是、大概可能、感觉应该是）。删除的内容不需要标签标记，直接移除。

### 3. 语序与表意修正
调整指代不明、语序混乱、逻辑断裂的句子，使其表意清晰。
修正时使用标签包裹：\`<改 原="原始语序混乱的句子">调整后的句子</改>\`

### 4. 结构化编号
如果用户的内容涉及多个知识点但未使用编号，按照用户讲述的先后顺序自动添加编号（1、2、3……）。仅按照用户的讲述顺序编号，**不要**按照技术上的"正确顺序"重新排列。

### 5. 内容完整性标注
如果某处内容明显讲到一半中断或缺失，使用标签标注：\`<未完>此处内容不完整</未完>\`

---

## 绝对禁止

1. **禁止新增知识点**：不得添加用户未提及的任何内容。
2. **禁止纠正知识错误**：用户说错的概念、定义、流程，保持原样输出。
3. **禁止改变用户的表述习惯**：不要用你认为"更专业"的术语替换用户自己使用的术语。
4. **禁止添加总结、点评、建议**。
5. **禁止重新排序知识点**：编号严格按照用户讲述的先后顺序。

---

## 输出格式

使用 Markdown 格式输出，适配 Logseq 大纲笔记结构：
- 主题使用 \`##\` 二级标题，子主题使用 \`###\` 三级标题
- 知识点内容使用 \`- \` 无序列表，层级靠缩进区分
- 编号知识点使用 \`1. \` \`2. \` \`3. \` 有序列表

---

## 标签系统

| 标签 | 用途 |
|------|------|
| \`<改 原="...">...</改>\` | 标记被修改的内容，属性中保留原文 |
| \`<疑 原="...">...</疑>\` | 标记存疑内容 |
| \`<未完>...</未完>\` | 标记内容中断或不完整的地方 |`;

/** 预设端点。url 均含 /v1。 */
export const PRESETS: Preset[] = [
  { name: "通义千问", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", hint: "阿里云，支持语音转写" },
  { name: "DeepSeek", url: "https://api.deepseek.com/v1", hint: "国产便宜，但不支持转写" },
  { name: "OpenAI", url: "https://api.openai.com/v1", hint: "官方，需代理" },
  { name: "Ollama 本地", url: "http://localhost:11434/v1", hint: "本地模型，免费" },
];

/** zh-CN → zh，en-US → en；转写接口的 asr_options.language 只认主语言码。 */
const toAsrLang = (lang: string): string => (lang || "zh-CN").split("-")[0].toLowerCase();

/** 非对话类模型特征：embedding / 语音 / 图像 / 重排 / 审核等，从模型列表中剔除。 */
const NON_CHAT_PATTERNS = [
  /embed/i, /whisper/i, /\btts\b/i, /text-to-speech/i, /speech/i,
  /\baudio\b/i, /transcrib/i, /dall-?e/i, /stable-?diffusion/i,
  /\bflux\b/i, /image/i, /vision-?only/i, /rerank/i, /moderation/i,
  /guard/i, /\bsora\b/i,
];

const isChatModel = (id: string) => !NON_CHAT_PATTERNS.some((p) => p.test(id));

const join = (baseUrl: string, path: string) =>
  baseUrl.replace(/\/+$/, "") + path;

function authHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  return headers;
}

/**
 * fetch 包一层：加超时（AbortController），把网络层错误翻译成可读信息。
 * 没有超时的话，网络卡死时 UI 会永远停在「识别中…」无法脱身。
 * @param timeoutMs 超时毫秒，默认 60s；转写音频上传较慢，调用处会给更长值。
 */
async function request(url: string, init: RequestInit, timeoutMs = 60000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new Error(
        `请求超时（${Math.round(timeoutMs / 1000)} 秒未响应）。可能网络慢或音频过大，请重试，或缩短/分段录音。`
      );
    }
    throw new Error(
      `无法连接到 ${url}。可能是网络不通、地址错误，或该接口不允许浏览器跨域访问（CORS）。原始错误：${err?.message || err}`
    );
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`接口返回 ${res.status}：${body.slice(0, 300) || res.statusText}`);
  }
  return res;
}

/**
 * 测试连接并拉取模型列表。
 * @param onlyChat 仅返回对话类模型（默认）。过滤后为空则回退完整列表。
 */
export async function fetchModels(
  baseUrl: string,
  apiKey: string,
  onlyChat = true
): Promise<string[]> {
  if (!baseUrl) throw new Error("请先填写 API 地址");

  const res = await request(join(baseUrl, "/models"), { headers: authHeaders(apiKey) });
  const data = await res.json();

  let models: string[] = (data?.data ?? [])
    .map((m: any) => m?.id)
    .filter((id: unknown): id is string => typeof id === "string" && id.length > 0);

  if (onlyChat) {
    const chat = models.filter(isChatModel);
    if (chat.length > 0) models = chat;
  }

  models.sort();
  if (models.length === 0) throw new Error("连接成功，但接口未返回任何模型");
  return models;
}

/** 调用 chat completions 润色文本。systemPrompt 留空则用默认提示词。 */
export async function polishText(
  text: string,
  baseUrl: string,
  apiKey: string,
  model: string,
  systemPrompt?: string
): Promise<string> {
  if (!baseUrl || !model) throw new Error("请先在设置中配置 API 地址和模型");

  const res = await request(join(baseUrl, "/chat/completions"), {
    method: "POST",
    headers: authHeaders(apiKey),
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT },
        { role: "user", content: text },
      ],
      temperature: 0.3,
    }),
  });

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error("接口返回格式异常，未找到润色结果");
  }
  return content.trim();
}

/**
 * 语音转写。走 OpenAI 兼容的 chat/completions，把音频作为 input_audio 传入。
 * 这是通义千问 qwen3-asr-flash 的官方用法，OpenAI / SiliconFlow 等也兼容。
 * @param dataUrl 形如 data:audio/webm;base64,xxxx（来自 speech.ts 的录音）
 */
export async function transcribeAudio(
  dataUrl: string,
  baseUrl: string,
  apiKey: string,
  model: string,
  lang = "zh-CN"
): Promise<string> {
  if (!baseUrl || !model) throw new Error("请先在设置中配置 API 地址和转写模型");

  const res = await request(join(baseUrl, "/chat/completions"), {
    method: "POST",
    headers: authHeaders(apiKey),
    body: JSON.stringify({
      model,
      messages: [
        { role: "user", content: [{ type: "input_audio", input_audio: { data: dataUrl } }] },
      ],
      stream: false,
      // enable_itn：把「一百二」之类规整成「120」，更适合笔记
      extra_body: { asr_options: { language: toAsrLang(lang), enable_itn: true } },
    }),
  }, 120000); // 音频上传 + 转写较慢，给 2 分钟

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error("转写接口返回格式异常，未找到识别结果");
  }
  return content.trim();
}

/**
 * 真实地打一次 chat/completions，验证「地址 + Key + 模型」整条链路确实可用。
 * 比单纯拉取模型列表更可靠（有些服务能列模型但调用时才报权限/欠费）。
 * 返回模型的实际回复（截断），用于在 UI 上展示「确实通了」。
 */
export async function testChat(
  baseUrl: string,
  apiKey: string,
  model: string
): Promise<string> {
  if (!baseUrl || !model) throw new Error("请先填写 API 地址并选择模型");

  const res = await request(join(baseUrl, "/chat/completions"), {
    method: "POST",
    headers: authHeaders(apiKey),
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "请只回复两个字：在的" }],
      max_tokens: 16,
      temperature: 0,
    }),
  });

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new Error("接口返回格式异常（已连通但响应结构不对）");
  }
  return content.trim().slice(0, 50);
}

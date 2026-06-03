/** 插件配置。语音识别语言独立存储于 logseq 的 speechLang 字段。 */
export interface Settings {
  apiBaseUrl: string;
  apiKey: string;
  /** 润色用的对话模型，如 qwen-plus。 */
  model: string;
  /** 语音转写模型，如 qwen3-asr-flash。与对话模型共用同一 URL/Key。 */
  asrModel: string;
  systemPrompt: string;
  lang: string;
  /** Git 远程仓库地址（https 或 ssh）；留空则只本地提交、不上传。 */
  gitRemote: string;
  /** 推送分支，默认 main。 */
  gitBranch: string;
}

/**
 * 录音面板的有限状态。
 * transcribing = 录音结束、正在把音频转成文字；
 * error = 转写失败但音频还在内存里，可一键重试（不必重录）。
 */
export type RecordState =
  | "idle"
  | "recording"
  | "transcribing"
  | "polishing"
  | "review"
  | "error";

/** 一次预设端点。 */
export interface Preset {
  name: string;
  url: string;
  hint: string;
}

/** 配置读写适配层。封装对 logseq.settings 的访问，对外暴露强类型 Settings。 */
import type { Settings } from "./types";

const DEFAULTS: Settings = {
  apiBaseUrl: "",
  apiKey: "",
  model: "",
  asrModel: "qwen3-asr-flash",
  systemPrompt: "",
  lang: "zh-CN",
  gitRemote: "",
  gitBranch: "main",
};

export function getSettings(): Settings {
  const s = (logseq.settings ?? {}) as Record<string, unknown>;
  return {
    apiBaseUrl: (s.apiBaseUrl as string) || DEFAULTS.apiBaseUrl,
    apiKey: (s.apiKey as string) || DEFAULTS.apiKey,
    model: (s.model as string) || DEFAULTS.model,
    asrModel: (s.asrModel as string) || DEFAULTS.asrModel,
    systemPrompt: (s.systemPrompt as string) || DEFAULTS.systemPrompt,
    lang: (s.speechLang as string) || DEFAULTS.lang,
    gitRemote: (s.gitRemote as string) || DEFAULTS.gitRemote,
    gitBranch: (s.gitBranch as string) || DEFAULTS.gitBranch,
  };
}

export function saveSettings(patch: Partial<Settings>): void {
  const mapped: Record<string, unknown> = {};
  if (patch.apiBaseUrl !== undefined) mapped.apiBaseUrl = patch.apiBaseUrl;
  if (patch.apiKey !== undefined) mapped.apiKey = patch.apiKey;
  if (patch.model !== undefined) mapped.model = patch.model;
  if (patch.asrModel !== undefined) mapped.asrModel = patch.asrModel;
  if (patch.systemPrompt !== undefined) mapped.systemPrompt = patch.systemPrompt;
  if (patch.lang !== undefined) mapped.speechLang = patch.lang;
  if (patch.gitRemote !== undefined) mapped.gitRemote = patch.gitRemote;
  if (patch.gitBranch !== undefined) mapped.gitBranch = patch.gitBranch;
  logseq.updateSettings(mapped);
}

/** 注册到 Logseq 设置面板的 schema（仅语言项，其余走插件自带的设置面板）。 */
export const SETTINGS_SCHEMA = [
  {
    key: "speechLang",
    type: "string" as const,
    title: "语音识别语言",
    description: "默认 zh-CN，可改为 en-US 等",
    default: "zh-CN",
  },
];

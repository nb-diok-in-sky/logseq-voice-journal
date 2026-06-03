/**
 * 组合根（composition root）。只负责接线：
 * 注册工具栏 / provideModel 动作，把 UI 事件连到 settings / ai / journal / speech。
 * 不包含具体的渲染或网络逻辑。
 */
import "@logseq/libs";

import { isRecordingSupported, startRecording, AudioRecorder, RecordedAudio } from "./speech";
import { fetchModels, polishText, transcribeAudio, testChat, PRESETS } from "./ai";
import { getSettings, saveSettings, SETTINGS_SCHEMA } from "./settings";
import { insertVoiceNote, gitPush, gitStatus } from "./journal";
import * as ui from "./ui";
import { RECORD_ICON, SETTINGS_ICON, GIT_ICON } from "./icons";

// ---------- 录音会话状态 ----------
let recorder: AudioRecorder | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let startedAt = 0;
/** 最近一次录得的音频：转写/润色失败时留着它，好让用户一键重试而不必重录。 */
let lastAudio: RecordedAudio | null = null;
/**
 * 打开录音面板时光标所在块的 uuid。面板弹出后编辑器会失焦，拿不到光标，
 * 所以必须在「点录音按钮的那一刻」捕获，供复核时「插入到光标处」使用。
 */
let originBlockUuid: string | null = null;

/** 录音超过此时长就提示「偏长可能超限」，不强制停止。 */
const RECORD_WARN_MS = 5 * 60 * 1000;

function stopTimer() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** 每 0.5s 刷新录音计时；面板被关掉（计时元素消失）则自动停表。 */
function startTimer() {
  stopTimer();
  startedAt = Date.now();
  timer = setInterval(() => {
    if (!ui.updateRecordTimer(Date.now() - startedAt, RECORD_WARN_MS)) stopTimer();
  }, 500);
}

/** 放弃当前录音并释放麦克风，同时丢弃暂存的音频。 */
function cancelRecorder() {
  stopTimer();
  recorder?.cancel();
  recorder = null;
  lastAudio = null;
}

/**
 * 捕获当前光标所在块，供「插入到光标处」。必须在面板弹出/失焦前调用。
 */
async function captureOriginBlock(): Promise<void> {
  try {
    const blk = await logseq.Editor.getCurrentBlock();
    originBlockUuid = blk?.uuid ?? null;
  } catch {
    originBlockUuid = null;
  }
}

/**
 * 真正开始录音。会做**配置预检**——缺 API 地址/转写模型就直接拦下并打开设置，
 * 免得用户对着麦说完一大段，才在转写时被告知「未配置」。
 * 由「开始录音」按钮与快捷键共用（光标块需调用方在此之前先捕获）。
 */
async function beginRecording(): Promise<void> {
  if (recorder) return; // 已在录音，避免重复开启
  if (!isRecordingSupported()) {
    toast("当前环境不支持录音（需麦克风权限）", "error");
    return;
  }
  const { apiBaseUrl, asrModel } = getSettings();
  if (!apiBaseUrl || !asrModel) {
    toast("请先在设置里填写 API 地址和语音转写模型", "warning");
    ui.renderSettings(getSettings(), PRESETS);
    return;
  }
  recorder = await startRecording();
  ui.renderRecord("recording");
  startTimer();
}

/**
 * 转写 → 润色 的核心流水线。从 lastAudio 出发，所以转写失败后可重复调用重试。
 * 任一步失败都进入「保留音频」的错误/复核态，绝不丢掉已录的音频或已转写的文字。
 */
/** 统一渲染复核态：自动带上「是否可插入光标处」标志，避免各处遗漏。 */
function showReview(data: { transcript?: string; error?: string; canRetryPolish?: boolean }): void {
  ui.renderRecord("review", { ...data, hasCursorTarget: Boolean(originBlockUuid) });
}

/**
 * 执行插入。blockUuid 为空则插今日日记，否则插到该块下方。
 * 成功后清掉暂存音频并关闭面板。toast 用 insertVoiceNote 返回的位置说明。
 */
async function doInsert(blockUuid?: string): Promise<void> {
  const text = ui.readReviewText();
  if (!text) {
    toast("内容为空", "warning");
    return;
  }
  const where = await insertVoiceNote(text, { blockUuid });
  lastAudio = null;
  toast(`✅ 已插入到${where}`, "success");
  ui.closePanel();
}

async function runPipeline(): Promise<void> {
  if (!lastAudio) {
    ui.renderRecord("idle");
    return;
  }

  const { apiBaseUrl, apiKey, asrModel, model, systemPrompt, lang } = getSettings();
  if (!apiBaseUrl || !asrModel) {
    toast("未配置语音转写模型，请点 ⚙️ 在设置里填写", "warning");
    ui.renderRecord("error", { error: "未配置 API 地址或转写模型。" });
    return;
  }

  const longHint = lastAudio.durationMs >= RECORD_WARN_MS;

  // 1) 音频 → 文字
  ui.renderRecord("transcribing");
  let transcript: string;
  try {
    transcript = await transcribeAudio(lastAudio.dataUrl, apiBaseUrl, apiKey, asrModel, lang);
  } catch (err: any) {
    ui.renderRecord("error", { error: `语音识别失败：${err?.message || err}`, longHint });
    return;
  }
  if (!transcript) {
    ui.renderRecord("error", { error: "没有识别到语音内容。", longHint });
    return;
  }

  // 2) 文字 → 润色（未配置润色模型则直接进复核）
  if (!model) {
    showReview({ transcript, error: "未配置润色模型，已跳过润色。" });
    return;
  }
  ui.renderRecord("polishing");
  try {
    const polished = await polishText(transcript, apiBaseUrl, apiKey, model, systemPrompt);
    showReview({ transcript: polished });
  } catch (err: any) {
    // 润色失败不丢原始转写，降级到可编辑的复核态，并允许重试润色
    showReview({ transcript, error: `润色失败：${err?.message || err}`, canRetryPolish: true });
  }
}

// ---------- 错误包装：任何动作出错都弹 Toast，绝不静默崩溃 ----------
const toast = (msg: string, status: "success" | "warning" | "error" = "success") =>
  logseq.UI.showMsg(msg, status, { timeout: status === "error" ? 8000 : 3000 });

function guard<A extends any[]>(label: string, fn: (...args: A) => unknown) {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err: any) {
      const message = err?.message || String(err);
      toast(`${label}：${message}`, "error");
      console.error(`[VoiceJournal] ${label} 失败:`, err);
    }
  };
}

// ============================================================
//  动作处理器
// ============================================================
const actions = {
  // —— 面板开关 ——
  openVoicePanel: guard("打开录音面板", async () => {
    cancelRecorder();
    // 趁编辑器还没失焦，记下光标所在块，供复核时「插入到光标处」
    await captureOriginBlock();
    ui.renderRecord("idle");
  }),
  openSettings: guard("打开设置", () => {
    ui.renderSettings(getSettings(), PRESETS);
  }),
  closePanel: guard("关闭面板", () => {
    cancelRecorder();
    ui.closePanel();
  }),

  // —— 设置面板 ——
  applyPreset: guard("应用预设", () => ui.applyPresetToUrl()),
  syncModelFromSelect: guard("选择模型", () => ui.syncModelToManual()),

  testConnection: guard("测试连接", async () => {
    const { url, key, showAll } = ui.readConnInputs();
    if (!url) {
      ui.setTestResult('<span style="color:#e74c3c;">❌ 请先填写 API 地址</span>');
      return;
    }
    ui.setTestResult('<span style="color:#999;">⏳ 连接中…</span>');
    const models = await fetchModels(url, key, !showAll);
    ui.setTestResult(
      `<span style="color:#27ae60;">✅ 连接成功，找到 ${models.length} 个模型${showAll ? "（全部）" : "（仅对话）"}</span>`
    );
    ui.setModelOptions(models);
  }),

  // 真实地打一次对话接口，验证「地址 + Key + 模型」整条链路可用。
  // 不用 guard：失败信息直接写回结果区，比弹 Toast 更直观。
  testChat: async () => {
    const { url, key } = ui.readConnInputs();
    const model = ui.readCurrentModel();
    if (!url || !model) {
      ui.setChatTestResult('<span style="color:#e74c3c;">❌ 请先填地址并选择/输入模型</span>');
      return;
    }
    ui.setChatTestResult('<span style="color:#999;">⏳ 正在真实调用模型…</span>');
    try {
      const reply = await testChat(url, key, model);
      ui.setChatTestResult(`<span style="color:#27ae60;">✅ 调用成功，模型回复：「${reply}」</span>`);
    } catch (err: any) {
      ui.setChatTestResult(`<span style="color:#e74c3c;">❌ ${err?.message || err}</span>`);
    }
  },

  saveSettingsForm: guard("保存设置", () => {
    const form = ui.readSettingsForm();
    saveSettings(form);
    toast("✅ 设置已保存", "success");
    ui.closePanel();
  }),

  // —— 录音流程 ——
  // 光标块已在打开面板时捕获，这里只管开始录音（含配置预检）。
  startRecording: guard("开始录音", () => beginRecording()),

  // 在设置面板里提示如何自定义快捷键（Logseq 原生 Keymap 负责改键）。
  openKeymapHelp: guard("快捷键设置", () => {
    toast("在 Logseq 设置 → 快捷键(Keymap) 中搜索「Voice Journal」即可改键", "success");
  }),

  stopRecording: guard("停止录音", async () => {
    if (!recorder) return;
    stopTimer();
    const rec = recorder;
    recorder = null;

    ui.renderRecord("transcribing");
    try {
      lastAudio = await rec.stop();
    } catch (err: any) {
      lastAudio = null;
      toast(`录音失败：${err?.message || err}`, "error");
      ui.renderRecord("idle");
      return;
    }

    await runPipeline();
  }),

  // 转写/润色失败后重试：音频仍在 lastAudio，直接重跑流水线，不必重录。
  retryTranscribe: guard("重试识别", async () => {
    if (!lastAudio) {
      ui.renderRecord("idle");
      return;
    }
    await runPipeline();
  }),

  // 仅重跑润色：拿当前复核框里的文字（可能用户已手改）再润色一次。
  retryPolish: guard("重试润色", async () => {
    const text = ui.readReviewText();
    if (!text) {
      toast("没有可润色的内容", "warning");
      return;
    }
    const { apiBaseUrl, apiKey, model, systemPrompt } = getSettings();
    if (!model) {
      toast("未配置润色模型，请点 ⚙️ 在设置里填写", "warning");
      return;
    }
    ui.renderRecord("polishing");
    try {
      const polished = await polishText(text, apiBaseUrl, apiKey, model, systemPrompt);
      showReview({ transcript: polished });
    } catch (err: any) {
      showReview({ transcript: text, error: `润色失败：${err?.message || err}`, canRetryPolish: true });
    }
  }),

  retryRecording: guard("重录", () => {
    cancelRecorder();
    ui.renderRecord("idle");
  }),

  insertNote: guard("插入日记", async () => {
    await doInsert();
  }),

  insertAtCursor: guard("插入到光标处", async () => {
    if (!originBlockUuid) {
      // 理论上没有该按钮就不会触发；兜底退回日记
      await doInsert();
      return;
    }
    await doInsert(originBlockUuid);
  }),

  // —— Git ——
  // 点工具栏 🔼 不再直接推送，而是打开确认面板（展示改动 + 可改地址/分支）。
  openGitPanel: guard("打开 Git 面板", async () => {
    const settings = getSettings();
    let changes = "";
    try {
      changes = await gitStatus();
    } catch {
      /* 拿不到状态不影响打开面板 */
    }
    ui.renderGit(settings, changes);
  }),

  // 面板里点「确认推送」才真正执行；顺手把地址/分支存进设置。
  confirmGitPush: guard("Git 推送", async () => {
    const { remote, branch } = ui.readGitForm();
    saveSettings({ gitRemote: remote, gitBranch: branch });
    const result = await gitPush({ remote, branch });
    toast(`✅ ${result}`, "success");
    ui.closePanel();
  }),
};

// ============================================================
//  插件入口
// ============================================================
function registerToolbar(key: string, action: string, title: string, icon: string) {
  logseq.App.registerUIItem("toolbar", {
    key,
    template: `<a class="button" data-on-click="${action}" title="${title}">${icon}</a>`,
  });
}

function main() {
  logseq.useSettingsSchema(SETTINGS_SCHEMA);
  logseq.provideModel(actions);
  ui.injectStyles();

  registerToolbar("vj-record", "openVoicePanel", "语音录入", RECORD_ICON);
  registerToolbar("vj-settings", "openSettings", "Voice Journal 设置", SETTINGS_ICON);
  registerToolbar("vj-git", "openGitPanel", "Git 推送", GIT_ICON);

  // 全局快捷键：一键开始/停止录音。带默认键位，用户可在 Logseq 的
  // 设置 → 快捷键(Keymap) 里搜「Voice Journal」自由改键。
  logseq.App.registerCommandPalette(
    {
      key: "vj-toggle-record",
      label: "Voice Journal: 开始 / 停止录音",
      keybinding: { binding: "mod+shift+v", mode: "global" },
    },
    guard("快捷录音", async () => {
      if (recorder) {
        await actions.stopRecording();
        return;
      }
      // 快捷键场景下要在这里捕获光标块（没经过打开面板那一步）
      await captureOriginBlock();
      await beginRecording();
    })
  );

  console.log("[VoiceJournal] 插件已加载");
}

logseq.ready(main).catch(console.error);

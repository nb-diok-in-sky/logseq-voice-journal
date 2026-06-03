/**
 * UI 渲染层。负责把面板 HTML 注入 Logseq 主文档，并提供读取/更新 DOM 的辅助函数。
 *
 * 设计要点：
 * - 所有交互通过 data-on-click 触发 provideModel 注册的方法（Logseq 官方机制），
 *   不使用跨 iframe 的 addEventListener，避免事件绑定丢失 / 插件崩溃。
 * - 关闭面板只移除 #vj-panel 自身，保留 provideUI 的挂载容器，否则面板无法再次打开。
 */
import type { RecordState, Preset, Settings } from "./types";

const PANEL_KEY = "voice-journal-panel";
const PANEL_ID = "vj-panel";

const ID = {
  url: "vj-url",
  key: "vj-key",
  showAll: "vj-show-all",
  testResult: "vj-test-result",
  modelSelect: "vj-model-select",
  modelManual: "vj-model-manual",
  asrModel: "vj-asr-model",
  chatTestResult: "vj-chat-test-result",
  prompt: "vj-prompt",
  preset: "vj-preset",
  gitRemote: "vj-git-remote",
  gitBranch: "vj-git-branch",
  result: "vj-result",
} as const;

const doc = () => parent.document;
const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  doc().getElementById(id) as T | null;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!)
  );

// ---------- 可复用样式片段 ----------
const S = {
  field: "font-size:13px;font-weight:600;display:block;margin-bottom:4px;",
  control:
    "width:100%;padding:8px 10px;border:1px solid var(--ls-border-color,#ddd);border-radius:6px;" +
    "font-size:14px;margin-bottom:12px;box-sizing:border-box;" +
    "background:var(--ls-secondary-background-color,#f8f8f8);color:var(--ls-primary-text-color,#333);",
  primaryBtn:
    "width:100%;padding:12px;border:none;border-radius:8px;color:white;" +
    "font-size:15px;font-weight:600;cursor:pointer;",
};

// ---------- 通用面板外壳 ----------
function shell(title: string, bodyHtml: string, width = 420): string {
  return `
<div id="${PANEL_ID}" style="
  position:fixed;top:60px;right:20px;width:${width}px;max-height:85vh;
  background:var(--ls-primary-background-color,#fff);color:var(--ls-primary-text-color,#333);
  border:1px solid var(--ls-border-color,#ddd);border-radius:12px;padding:18px;z-index:9999;
  box-shadow:0 8px 32px rgba(0,0,0,0.18);overflow-y:auto;
  font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
">
  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
    <span style="font-weight:700;font-size:15px;">${title}</span>
    <button data-on-click="closePanel" style="border:none;background:none;cursor:pointer;font-size:18px;color:var(--ls-primary-text-color,#666);">✕</button>
  </div>
  ${bodyHtml}
</div>`;
}

function mount(html: string) {
  // 末尾追加一个随每次渲染变化的注释：Logseq 对相同 key + 相同 template 会去重不重绘，
  // 这会导致「关闭后再开同一个面板」时内容不刷新。加 nonce 强制每次都视为新内容。
  const template = html ? `${html}<!--vj:${Date.now()}-->` : "";
  logseq.provideUI({ key: PANEL_KEY, template, style: { position: "fixed", zIndex: 999 } });
}

/**
 * 关闭面板：通过 provideUI 渲染空模板来清空，交由 Logseq 自己的渲染器管理。
 * ⚠️ 不要手动 element.remove()——那会摘掉 Logseq 渲染器仍在跟踪的节点，
 * 导致下次 provideUI 往一个已脱离文档的节点上打补丁，面板就再也开不出来了。
 */
export function closePanel() {
  mount("");
}

// ============================================================
//  设置面板
// ============================================================
export function renderSettings(settings: Settings, presets: Preset[]) {
  const presetOptions = [
    `<option value="">— 选择预设 —</option>`,
    ...presets.map((p) => `<option value="${esc(p.url)}">${esc(p.name)}（${esc(p.hint)}）</option>`),
  ].join("");

  const modelOption = settings.model
    ? `<option value="${esc(settings.model)}" selected>${esc(settings.model)}</option>`
    : `<option value="">点击上方「测试连接」拉取</option>`;

  const body = `
  <label style="${S.field}">快速预设</label>
  <div style="display:flex;gap:6px;margin-bottom:12px;">
    <select id="${ID.preset}" style="${S.control}margin-bottom:0;flex:1;">${presetOptions}</select>
    <button data-on-click="applyPreset" style="padding:8px 12px;border:1px solid var(--ls-border-color,#ddd);border-radius:6px;background:var(--ls-secondary-background-color,#f8f8f8);color:var(--ls-primary-text-color,#333);cursor:pointer;white-space:nowrap;">应用</button>
  </div>

  <label style="${S.field}">API 地址</label>
  <input id="${ID.url}" type="text" value="${esc(settings.apiBaseUrl)}" placeholder="https://api.deepseek.com/v1" style="${S.control}"/>

  <label style="${S.field}">API Key</label>
  <input id="${ID.key}" type="password" value="${esc(settings.apiKey)}" placeholder="sk-..." style="${S.control}"/>

  <button data-on-click="testConnection" style="${S.primaryBtn}background:#3b82f6;font-size:14px;margin-bottom:8px;">🔌 测试连接 & 拉取模型</button>
  <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:#999;margin-bottom:8px;cursor:pointer;">
    <input id="${ID.showAll}" type="checkbox" style="cursor:pointer;"/> 显示全部模型（默认隐藏 embedding/语音/图像等）
  </label>
  <div id="${ID.testResult}" style="font-size:13px;margin-bottom:12px;min-height:18px;"></div>

  <label style="${S.field}">润色模型（对话）</label>
  <div style="display:flex;gap:6px;margin-bottom:6px;">
    <select id="${ID.modelSelect}" data-on-click="syncModelFromSelect" style="${S.control}margin-bottom:0;flex:1;">${modelOption}</select>
    <input id="${ID.modelManual}" type="text" value="${esc(settings.model)}" placeholder="或手动输入" style="${S.control}margin-bottom:0;flex:1;font-size:13px;"/>
  </div>
  <button data-on-click="testChat" style="${S.primaryBtn}background:#8b5cf6;font-size:13px;padding:8px;margin-bottom:6px;">🧪 真实测试（发一条消息验证可用）</button>
  <div id="${ID.chatTestResult}" style="font-size:13px;margin-bottom:12px;min-height:0;"></div>

  <label style="${S.field}">语音转写模型</label>
  <input id="${ID.asrModel}" type="text" value="${esc(settings.asrModel)}" placeholder="qwen3-asr-flash" style="${S.control}"/>
  <p style="font-size:12px;color:#999;margin:-6px 0 12px;">通义千问用 <code>qwen3-asr-flash</code>；DeepSeek 不支持转写，需换支持语音的服务。</p>

  <label style="${S.field}">自定义润色提示词（可选）</label>
  <textarea id="${ID.prompt}" placeholder="留空使用默认：修错别字、保原意、纠技术术语..." style="${S.control}min-height:70px;resize:vertical;font-family:inherit;line-height:1.5;">${esc(settings.systemPrompt)}</textarea>

  <div style="border-top:1px solid var(--ls-border-color,#eee);margin:6px 0 14px;"></div>
  <label style="${S.field}">快捷键</label>
  <p style="font-size:12px;color:#999;margin:-2px 0 8px;line-height:1.5;">
    默认 <code>Ctrl/Cmd + Shift + V</code> 开始 / 停止录音。键位可自定义。
  </p>
  <button data-on-click="openKeymapHelp" style="width:100%;padding:9px;border:1px solid var(--ls-border-color,#ddd);border-radius:8px;background:var(--ls-secondary-background-color,#f8f8f8);color:var(--ls-primary-text-color,#333);font-size:13px;cursor:pointer;margin-bottom:14px;">⌨️ 如何自定义快捷键</button>

  <div style="border-top:1px solid var(--ls-border-color,#eee);margin:6px 0 14px;"></div>
  <label style="${S.field}">Git 远程仓库（可选）</label>
  <input id="${ID.gitRemote}" type="text" value="${esc(settings.gitRemote)}" placeholder="https://github.com/用户名/仓库.git" style="${S.control}"/>
  <label style="${S.field}">推送分支</label>
  <input id="${ID.gitBranch}" type="text" value="${esc(settings.gitBranch)}" placeholder="main" style="${S.control}"/>
  <p style="font-size:12px;color:#999;margin:-6px 0 12px;line-height:1.5;">
    点工具栏 🔼 时会在<b>当前图谱目录</b>执行 <code>add → commit → push</code>。留空仓库地址则只本地提交不上传。
    首次推送可能需要 GitHub 登录凭据（在系统的 Git 凭据管理里完成）。
  </p>

  <button data-on-click="saveSettingsForm" style="${S.primaryBtn}background:#27ae60;">💾 保存设置</button>`;

  mount(shell("⚙️ AI 连接设置", body, 440));
}

/** 把预设下拉选中的 URL 填入地址框。 */
export function applyPresetToUrl() {
  const preset = $<HTMLSelectElement>(ID.preset);
  const url = $<HTMLInputElement>(ID.url);
  if (preset?.value && url) url.value = preset.value;
}

/** 把模型下拉选中的值同步到手动输入框。 */
export function syncModelToManual() {
  const sel = $<HTMLSelectElement>(ID.modelSelect);
  const manual = $<HTMLInputElement>(ID.modelManual);
  if (sel && manual && sel.value) manual.value = sel.value;
}

export function readConnInputs() {
  return {
    url: $<HTMLInputElement>(ID.url)?.value.trim() ?? "",
    key: $<HTMLInputElement>(ID.key)?.value.trim() ?? "",
    showAll: $<HTMLInputElement>(ID.showAll)?.checked ?? false,
  };
}

/** 读出当前选中/输入的润色模型（手动优先），供「真实测试」即时使用。 */
export function readCurrentModel(): string {
  const manual = $<HTMLInputElement>(ID.modelManual)?.value.trim() ?? "";
  const selected = $<HTMLSelectElement>(ID.modelSelect)?.value ?? "";
  return manual || selected;
}

export function readSettingsForm() {
  return {
    apiBaseUrl: $<HTMLInputElement>(ID.url)?.value.trim() ?? "",
    apiKey: $<HTMLInputElement>(ID.key)?.value.trim() ?? "",
    model: readCurrentModel(),
    asrModel: $<HTMLInputElement>(ID.asrModel)?.value.trim() ?? "",
    systemPrompt: $<HTMLTextAreaElement>(ID.prompt)?.value ?? "",
    gitRemote: $<HTMLInputElement>(ID.gitRemote)?.value.trim() ?? "",
    gitBranch: $<HTMLInputElement>(ID.gitBranch)?.value.trim() || "main",
  };
}

export function setTestResult(html: string) {
  const el = $(ID.testResult);
  if (el) el.innerHTML = html;
}

export function setChatTestResult(html: string) {
  const el = $(ID.chatTestResult);
  if (el) el.innerHTML = html;
}

export function setModelOptions(models: string[]) {
  const sel = $<HTMLSelectElement>(ID.modelSelect);
  const manual = $<HTMLInputElement>(ID.modelManual);
  if (sel) sel.innerHTML = models.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
  // 清空手动覆盖框，让下拉选择默认生效（手动框仅作为可选覆盖）
  if (manual) manual.value = "";
}

// ============================================================
//  录音面板
// ============================================================
export interface RecordViewData {
  /** 复核态显示的文本。 */
  transcript?: string;
  /** 错误/警告信息。 */
  error?: string;
  /** 复核态：是否提供「重试润色」（仅当配了润色模型且是润色失败时）。 */
  canRetryPolish?: boolean;
  /** 复核态：是否提供「插入到光标处」（打开面板时捕获到了光标所在块）。 */
  hasCursorTarget?: boolean;
  /** error 态：是否提示「录音偏长，可能超限」。 */
  longHint?: boolean;
}

export function renderRecord(state: RecordState, data?: RecordViewData) {
  const d = data ?? {};
  let body = "";

  if (state === "idle") {
    body = `
  <button data-on-click="startRecording" style="${S.primaryBtn}background:#e74c3c;">● 开始录音</button>
  <p style="text-align:center;margin-top:8px;font-size:12px;color:#999;">点击开始，对着麦克风说出你的学习内容</p>`;
  } else if (state === "recording") {
    body = `
  <div style="text-align:center;padding:18px 0 8px;">
    <div style="font-size:40px;animation:vj-pulse 1.5s infinite;">🎙️</div>
    <div id="vj-rec-timer" style="margin-top:6px;font-size:22px;font-weight:700;font-variant-numeric:tabular-nums;color:#e74c3c;">00:00</div>
    <p style="margin-top:4px;font-size:12px;color:#999;">正在录音，说完点下方停止</p>
    <div id="vj-rec-hint" style="margin-top:6px;font-size:12px;color:#e67e22;line-height:1.4;"></div>
  </div>
  <button data-on-click="stopRecording" style="${S.primaryBtn}background:#e74c3c;">■ 停止并识别</button>
  <style>@keyframes vj-pulse{0%,100%{opacity:1}50%{opacity:.5}}</style>`;
  } else if (state === "transcribing" || state === "polishing") {
    const label = state === "transcribing" ? "语音识别中…" : "AI 润色中…";
    body = `
  <div style="text-align:center;padding:28px;">
    <div style="font-size:26px;animation:vj-spin 1s linear infinite;display:inline-block;">⏳</div>
    <p style="margin-top:8px;color:#999;">${label}</p>
  </div>
  <style>@keyframes vj-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}</style>`;
  } else if (state === "error") {
    // 转写失败：音频还在内存里，主推「重试」，不必重录
    body = `
  <div style="text-align:center;padding:10px 0 6px;">
    <div style="font-size:34px;">⚠️</div>
    <p style="margin-top:8px;font-size:13px;color:#e74c3c;line-height:1.5;">${esc(d.error ?? "识别失败")}</p>
    ${d.longHint ? `<p style="margin-top:6px;font-size:12px;color:#e67e22;line-height:1.5;">本次录音较长，可能超出转写模型的单次上限或上传超时；可重试，或重录时分多段。</p>` : ""}
    <p style="margin-top:6px;font-size:12px;color:#999;">录音还在，可直接重试，无需重录。</p>
  </div>
  <div style="display:flex;gap:8px;margin-top:6px;">
    <button data-on-click="retryTranscribe" style="${S.primaryBtn}background:#3b82f6;flex:1;font-size:14px;">↻ 重试识别</button>
    <button data-on-click="retryRecording" style="padding:10px 16px;border:1px solid var(--ls-border-color,#ddd);border-radius:8px;background:none;font-size:14px;cursor:pointer;color:var(--ls-primary-text-color,#666);">重新录音</button>
  </div>`;
  } else if (state === "review") {
    // 插入按钮：捕获到光标块时给「今日日记 / 光标处」两个；否则只给一个
    const insertRow = d.hasCursorTarget
      ? `
    <button data-on-click="insertNote" style="${S.primaryBtn}background:#27ae60;flex:1;font-size:14px;">✓ 今日日记</button>
    <button data-on-click="insertAtCursor" style="${S.primaryBtn}background:#16a085;flex:1;font-size:14px;">✓ 光标处</button>`
      : `<button data-on-click="insertNote" style="${S.primaryBtn}background:#27ae60;flex:1;font-size:14px;">✓ 插入到日记</button>`;
    const retryPolishBtn = d.canRetryPolish
      ? `<button data-on-click="retryPolish" style="padding:10px 14px;border:1px solid var(--ls-border-color,#ddd);border-radius:8px;background:none;font-size:13px;cursor:pointer;color:var(--ls-primary-text-color,#666);">↻ 重试润色</button>`
      : "";
    body = `
  <div style="margin-bottom:6px;font-size:12px;color:#999;">润色结果（可编辑）：</div>
  <textarea id="${ID.result}" style="${S.control}min-height:130px;max-height:300px;resize:vertical;font-family:inherit;line-height:1.6;">${esc(d.transcript ?? "")}</textarea>
  ${d.error ? `<p style="color:#e67e22;font-size:12px;margin:4px 0;">⚠️ ${esc(d.error)}</p>` : ""}
  <div style="display:flex;gap:8px;margin-top:6px;">${insertRow}</div>
  <div style="display:flex;gap:8px;margin-top:8px;justify-content:flex-end;">
    ${retryPolishBtn}
    <button data-on-click="retryRecording" style="padding:10px 16px;border:1px solid var(--ls-border-color,#ddd);border-radius:8px;background:none;font-size:13px;cursor:pointer;color:var(--ls-primary-text-color,#666);">重录</button>
  </div>`;
  }

  mount(shell("🎙️ Voice Journal", body));
}

/**
 * 录音计时：直接更新 #vj-rec-timer，不重渲染面板。返回是否更新成功（面板还在）。
 * 超过 warnMs 时在 #vj-rec-hint 显示偏长提醒（不强制停止，只提示）。
 */
export function updateRecordTimer(elapsedMs: number, warnMs = 0): boolean {
  const el = $("vj-rec-timer");
  if (!el) return false;
  const total = Math.floor(elapsedMs / 1000);
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  el.textContent = `${mm}:${ss}`;

  const hint = $("vj-rec-hint");
  if (hint) {
    hint.textContent =
      warnMs > 0 && elapsedMs >= warnMs
        ? `⚠️ 已录 ${Math.floor(warnMs / 60000)} 分钟以上，过长可能超出转写模型限制或上传较慢，建议适时停止。`
        : "";
  }
  return true;
}

export function readReviewText(): string {
  return $<HTMLTextAreaElement>(ID.result)?.value.trim() ?? "";
}

// ============================================================
//  Git 同步确认面板
// ============================================================
/**
 * 点工具栏 🔼 时打开的确认面板：先展示待提交改动 + 可编辑远程/分支，
 * 用户确认后才真正执行 add/commit/push。绝不一点就推。
 */
export function renderGit(settings: Settings, changes: string) {
  const clean = !changes.trim();
  const changesBlock = clean
    ? `<div style="font-size:13px;color:#27ae60;padding:8px 0;">✓ 工作区干净，没有待提交的改动</div>`
    : `<pre style="
        background:var(--ls-secondary-background-color,#f8f8f8);border:1px solid var(--ls-border-color,#eee);
        border-radius:6px;padding:8px 10px;font-size:12px;line-height:1.5;max-height:160px;overflow:auto;
        white-space:pre-wrap;word-break:break-all;margin:0 0 12px;color:var(--ls-primary-text-color,#333);
      ">${esc(changes.trim())}</pre>`;

  const body = `
  <p style="font-size:13px;color:#666;margin:0 0 12px;line-height:1.5;">
    将在<b>当前图谱目录</b>执行 <code>add → commit → push</code>。请先确认下方改动。
  </p>

  <label style="${S.field}">待提交改动</label>
  ${changesBlock}

  <label style="${S.field}">Git 远程仓库</label>
  <input id="${ID.gitRemote}" type="text" value="${esc(settings.gitRemote)}" placeholder="https://github.com/用户名/仓库.git（留空则只本地提交）" style="${S.control}"/>

  <label style="${S.field}">推送分支</label>
  <input id="${ID.gitBranch}" type="text" value="${esc(settings.gitBranch)}" placeholder="main" style="${S.control}"/>

  <p style="font-size:12px;color:#999;margin:-6px 0 14px;line-height:1.5;">
    地址/分支会一并保存到设置。首次推送可能需要 GitHub 登录凭据（在系统的 Git 凭据管理里完成）。
  </p>

  <div style="display:flex;gap:8px;">
    <button data-on-click="confirmGitPush" style="${S.primaryBtn}background:#27ae60;flex:1;font-size:14px;">⬆️ 确认提交并推送</button>
    <button data-on-click="closePanel" style="padding:10px 16px;border:1px solid var(--ls-border-color,#ddd);border-radius:8px;background:none;font-size:14px;cursor:pointer;color:var(--ls-primary-text-color,#666);">取消</button>
  </div>`;

  mount(shell("🔼 Git 同步", body, 440));
}

/** 读出 Git 面板里的远程/分支。分支留空回落到 main。 */
export function readGitForm() {
  return {
    remote: $<HTMLInputElement>(ID.gitRemote)?.value.trim() ?? "",
    branch: $<HTMLInputElement>(ID.gitBranch)?.value.trim() || "main",
  };
}

// ---------- 全局样式 ----------
export function injectStyles() {
  logseq.provideStyle(`
    #${PANEL_ID} button:hover { filter: brightness(1.08); }
    #${PANEL_ID} textarea:focus,
    #${PANEL_ID} input:focus,
    #${PANEL_ID} select:focus { outline: 2px solid #3b82f6; border-color: transparent; }
  `);
}

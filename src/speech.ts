/**
 * 录音封装。纯模块，不依赖 Logseq。
 *
 * 为什么不用 Web Speech API：Logseq 桌面端基于 Electron，而 Chromium 的
 * SpeechRecognition 依赖 Google 云端语音服务（自带的 Chrome 专属密钥），
 * 在 Electron 里一律抛 "network" 错误，无法使用（已知且无解的限制）。
 *
 * 因此改为用 MediaRecorder 采集麦克风音频（Electron 支持），录完后把音频
 * 交给 OpenAI 兼容的转写接口（见 ai.ts 的 transcribeAudio）转成文字。
 */

/** 转写所需的音频：以 data URL 形式（base64），可直接塞进接口请求。 */
export interface RecordedAudio {
  /** 形如 data:audio/webm;base64,xxxx，可直接作为 input_audio.data。 */
  dataUrl: string;
  mimeType: string;
  /** 录音时长（毫秒），仅用于提示。 */
  durationMs: number;
}

export interface AudioRecorder {
  /** 停止录音并返回音频；若没录到任何数据会 reject。 */
  stop(): Promise<RecordedAudio>;
  /** 放弃本次录音，释放麦克风，不返回数据。 */
  cancel(): void;
}

/**
 * 取宿主窗口：插件运行在沙箱 iframe 里，麦克风权限常被 iframe 的 permission
 * policy 拦掉；而顶层 Logseq 窗口（Electron 主窗口）拥有媒体权限。
 * 因此在 parent 上下文里调用 getUserMedia / MediaRecorder，绕开 iframe 限制。
 * 取不到 parent（如独立调试）时回退到当前 window。
 */
function host(): Window & typeof globalThis {
  try {
    if (window.parent && (window.parent as any).navigator?.mediaDevices) {
      return window.parent as Window & typeof globalThis;
    }
  } catch {
    /* 跨域取不到 parent，回退 */
  }
  return window;
}

export function isRecordingSupported(): boolean {
  const h = host();
  return Boolean(
    typeof h.MediaRecorder !== "undefined" && h.navigator?.mediaDevices?.getUserMedia
  );
}

/** 挑一个 Chromium 能编码、且转写接口能识别的容器格式。 */
function pickMimeType(MediaRecorderCtor: typeof MediaRecorder): string {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];
  for (const c of candidates) {
    if (MediaRecorderCtor.isTypeSupported(c)) return c;
  }
  return ""; // 交给浏览器默认
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取录音数据失败"));
    reader.onload = () => {
      // reader.result 形如 "data:audio/webm;codecs=opus;base64,xxxx"
      const result = String(reader.result);
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * 开始录音。会向用户申请麦克风权限。
 * 返回一个录音句柄，调用 stop() 拿到音频、cancel() 放弃。
 */
export async function startRecording(): Promise<AudioRecorder> {
  if (!isRecordingSupported()) {
    throw new Error("当前环境不支持录音（缺少 MediaRecorder / 麦克风权限）");
  }

  const h = host();
  let stream: MediaStream;
  try {
    stream = await h.navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err: any) {
    throw new Error(
      `无法访问麦克风：${err?.message || err}。请确认已授予麦克风权限。`
    );
  }

  const mimeType = pickMimeType(h.MediaRecorder);
  const recorder = new h.MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: BlobPart[] = [];
  const startedAt = Date.now();

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const releaseMic = () => stream.getTracks().forEach((t) => t.stop());

  recorder.start();

  return {
    stop() {
      return new Promise<RecordedAudio>((resolve, reject) => {
        recorder.onerror = (e: any) => {
          releaseMic();
          reject(new Error(`录音出错：${e?.error?.message || e?.error || e}`));
        };
        recorder.onstop = async () => {
          releaseMic();
          try {
            const type = recorder.mimeType || mimeType || "audio/webm";
            const blob = new Blob(chunks, { type });
            if (blob.size === 0) {
              reject(new Error("没有录到音频，请检查麦克风"));
              return;
            }
            const base64 = await blobToBase64(blob);
            // 去掉 codecs 等参数，只保留主类型，避免转写接口不识别
            const cleanMime = type.split(";")[0];
            resolve({
              dataUrl: `data:${cleanMime};base64,${base64}`,
              mimeType: cleanMime,
              durationMs: Date.now() - startedAt,
            });
          } catch (err) {
            reject(err);
          }
        };
        try {
          recorder.stop();
        } catch (err) {
          releaseMic();
          reject(err);
        }
      });
    },
    cancel() {
      try {
        recorder.onstop = null;
        recorder.stop();
      } catch {
        /* 忽略 */
      }
      releaseMic();
    },
  };
}

/** 日记写入与 Git 操作适配层。封装所有 logseq.Editor / logseq.Git 调用。 */

const pad = (n: number) => String(n).padStart(2, "0");

const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** 1→1st、2→2nd、3→3rd、其余→th。 */
function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * 按 Logseq 的 preferredDateFormat（date-fns 语法）格式化日记页名。
 * 用单次正则替换，避免「先替换 MMM 再替换 M 把月份名里的字母也改掉」之类的串扰。
 * 覆盖 Logseq 设置里可选的全部日期格式 token。
 */
function formatJournalName(d: Date, fmt: string): string {
  const map: Record<string, string> = {
    yyyy: String(d.getFullYear()),
    yy: String(d.getFullYear()).slice(-2),
    MMMM: MONTHS[d.getMonth()],
    MMM: MONTHS[d.getMonth()].slice(0, 3),
    MM: pad(d.getMonth() + 1),
    M: String(d.getMonth() + 1),
    do: ordinal(d.getDate()),
    dd: pad(d.getDate()),
    d: String(d.getDate()),
    EEEE: WEEKDAYS[d.getDay()],
    EEE: WEEKDAYS[d.getDay()].slice(0, 3),
  };
  // 长 token 在前，保证 MMMM 优先于 MMM 优先于 MM 等
  return fmt.replace(/yyyy|yy|MMMM|MMM|MM|M|do|dd|d|EEEE|EEE/g, (t) => map[t] ?? t);
}

/** 取今日日记页名：用户当前就在某篇 journal 上则用它，否则按偏好格式生成今天。 */
async function resolveTargetPage(now: Date): Promise<string> {
  const current = await logseq.Editor.getCurrentPage();
  if (current && (current as any).journalDay) {
    return (current as any).originalName || (current as any).name;
  }
  // 默认 "MMM do, yyyy"，与 Logseq 新库默认一致
  let fmt = "MMM do, yyyy";
  try {
    const cfg = (await logseq.App.getUserConfigs()) as any;
    if (cfg?.preferredDateFormat) fmt = cfg.preferredDateFormat;
  } catch {
    /* 取不到配置就用默认 */
  }
  return formatJournalName(now, fmt);
}

export interface InsertOptions {
  /**
   * 目标块 uuid：传了就把笔记插到这个块的下方（同级），笔记行作为新块的子块；
   * 不传则插入到今日 journal。
   */
  blockUuid?: string;
}

/**
 * 把润色后的文本写入：以带时间戳的标题块为父，每行作为子块。
 * @returns 插入位置的简短说明（用于给用户的提示）。
 */
export async function insertVoiceNote(text: string, opts: InsertOptions = {}): Promise<string> {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return "内容为空";

  const now = new Date();
  const header = `🎙️ 语音笔记 (${pad(now.getHours())}:${pad(now.getMinutes())})`;

  let headerBlock: { uuid: string } | null;
  let where: string;

  if (opts.blockUuid) {
    // 插入到光标所在块的下方（同级），语音内容作为标题块的子块
    headerBlock = await logseq.Editor.insertBlock(opts.blockUuid, header, { sibling: true });
    if (!headerBlock) {
      throw new Error("无法在当前块下方插入（光标所在的块可能已不存在）");
    }
    where = "当前光标处";
  } else {
    const pageName = await resolveTargetPage(now);
    // 确保日记页存在；createPage 在页已存在时返回该页，故可直接用其结果
    let page = await logseq.Editor.getPage(pageName);
    if (!page) {
      page = await logseq.Editor.createPage(pageName, {}, { journal: true, redirect: false });
    }
    if (!page) {
      throw new Error(`无法创建/找到日记页「${pageName}」。请确认 Logseq 日期格式设置。`);
    }
    // 用页面的 uuid 而非名字，最稳妥
    headerBlock = await logseq.Editor.appendBlockInPage((page as any).uuid, header);
    if (!headerBlock) throw new Error(`无法在日记页「${pageName}」创建块`);
    where = `今日日记「${pageName}」`;
  }

  for (const line of lines) {
    await logseq.Editor.insertBlock(headerBlock.uuid, line, { sibling: false });
  }
  return where;
}

/** 返回当前图谱目录的 `git status --short`（待提交改动），供推送前预览。 */
export async function gitStatus(): Promise<string> {
  const git = (logseq as any).Git;
  if (!git?.execCommand) return "";
  const res = await git.execCommand(["status", "--short"]);
  return ((res?.stdout as string) ?? "").trim();
}

export interface GitPushOptions {
  /** 远程仓库地址；留空则只本地提交、不推送。 */
  remote?: string;
  /** 推送分支，默认 main。 */
  branch?: string;
  /** 自定义提交信息；留空用带时间戳的默认信息。 */
  message?: string;
}

/**
 * 在「当前图谱根目录」提交并（可选）推送。logseq.Git 未公开类型，故 as any。
 *
 * 关键约束：logseq.Git.execCommand 只能作用于当前打开的图谱目录，无法操作别的文件夹——
 * 这就是为什么「笔记文件夹」与「git 仓库」在插件内必然是同一个。
 *
 * 配了 remote 时会自动把 origin 指向它（add 或 set-url），再 push -u 到指定分支。
 * @returns 给用户看的简短结果说明。
 */
export async function gitPush(opts: GitPushOptions = {}): Promise<string> {
  const git = (logseq as any).Git;
  if (!git?.execCommand) {
    throw new Error("当前 Logseq 不支持 Git API");
  }

  const branch = (opts.branch || "main").trim() || "main";
  const remote = (opts.remote || "").trim();
  const message = opts.message || `voice journal: ${new Date().toLocaleString("zh-CN")}`;

  const run = async (args: string[]) => {
    const res = await git.execCommand(args);
    return (res ?? { exitCode: 0, stdout: "", stderr: "" }) as {
      exitCode?: number;
      stdout?: string;
      stderr?: string;
    };
  };
  const text = (r: { stdout?: string; stderr?: string }) => `${r.stdout ?? ""}${r.stderr ?? ""}`;

  // 1) 暂存 + 提交（无改动时 commit 会非零退出，属正常，忽略）
  await run(["add", "."]);
  const commit = await run(["commit", "-m", message]);
  const nothing = /nothing to commit|无文件要提交/i.test(text(commit));

  // 2) 未配置远程：到此为止，只本地提交
  if (!remote) {
    return nothing ? "没有新改动，本地已是最新" : "已本地提交（未配置远程仓库，未上传）";
  }

  // 3) 确保 origin 指向配置的地址
  const remotes = await run(["remote"]);
  const hasOrigin = text(remotes).split(/\s+/).includes("origin");
  await run(hasOrigin ? ["remote", "set-url", "origin", remote] : ["remote", "add", "origin", remote]);

  // 4) 推送并设上游
  const push = await run(["push", "-u", "origin", branch]);
  if (typeof push.exitCode === "number" && push.exitCode !== 0) {
    throw new Error(`git push 失败：${text(push).slice(0, 300) || "未知错误（可能需要登录凭据）"}`);
  }
  return nothing ? `没有新改动，已与 origin/${branch} 同步` : `已推送到 origin/${branch}`;
}

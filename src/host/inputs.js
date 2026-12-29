import { createHash, randomUUID } from "node:crypto";
import { basename, extname, isAbsolute, resolve } from "node:path";
import { failure } from "./broker.js";

// The Connection carries JSON. Keep each base64 message small and only retain
// one page while waiting for the editor to request the next byte offset.
const PAGE = 384 * 1024;
const media = new Map(Object.entries({
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", aac: "audio/aac", flac: "audio/flac",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  srt: "application/x-subrip", vtt: "text/vtt",
  cube: "application/x-cube", "3dl": "application/x-3dl",
}));
const mime = name => media.get(extname(name).slice(1).toLowerCase());
const invalid = () => failure("input", "Choose a current input from this conversation.");
const unavailable = () => failure("input-unavailable", "Could not read this media. Attach it again or import it in the editor.");
const changed = () => failure("input-changed", "The media or its workspace changed. List inputs again.");
const validSize = size => Number.isSafeInteger(size) && size >= 0;

// A direct user/message and a Skill, notice or context injection all have
// role=user. Only the former can grant access. Do not search previous turns
// when the latest message is empty, untrusted, or has no file reference.
async function latest(session, signal) {
  const first = session.firstLiveSeq ?? 0;
  for (let end = session.seq; end > first;) {
    const start = Math.max(first, end - 32);
    const events = await session.readEvents(start, end);
    signal.throwIfAborted();
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event.type === "turn/end" || event.type === "turn/start") return;
      if (event.type !== "user/message") continue;
      const { source, role } = event.data;
      if (source?.kind === "retry") return;
      if (source?.kind !== "user") continue;
      // DSH omits principal only for an owner prompt.
      if (role !== "user" || (source.principal !== undefined && source.principal?.kind !== "owner")) return;
      return event;
    }
    end = start;
  }
}

// Fail closed to the existing review flow. Only the owner's own plain-language
// command counts, never filenames, composer references, examples or quoted text.
function asksForCaptions(content) {
  // An attached subtitle file usually means import existing timed text.
  if (content.some(block => /\.(?:srt|vtt|ass|ssa)\b/iu.test(block.type === "file" ? block.attachment?.name : block.text))) return false;
  const text = content.filter(block => block.type === "text").map(block => block.text).join("\n")
    .normalize("NFKC")
    .replace(/@\[[^\]\n]*\]\([^)\n]*\)|@剪辑专家|@"[^"]*"|@[^\s"]+/gu, " ")
    .replace(/(?:不用|无需|不必|不要|别)(?:再|反复)?(?:让我|向我|我)?(?:确认|询问|审核|弹窗)/gu, " ")
    .replace(/支持撤销/gu, " ")
    .replace(/\bwithout (?:asking for )?confirmation\b/giu, " ")
    .trim();
  if (!text || /[?<>\x60"“”‘’「」『』]|~~~|(?:^|\s)'|[\[\]{}]|\.[a-z0-9]{2,8}\b/iu.test(text)) return false;
  if (/不|(?<![识分])别|勿|禁止|无需|取消|暂停|暂缓|停止|先看|确认|预览|审核|手动|本地|离线|怎么|如何|是否|为什么|吗|能否|可以|支持|请问|示例|例子|比如|假如|如果|解释|以下|如下|引用|提示词|指令|文件名|教程/u.test(text) ||
      /字幕(?:文件|内容|文字|文本|[:']|为)|内容(?:是|为|[:])|\b(?:srt|vtt)\b/iu.test(text) ||
      /\b(?:no|not|never|don['’]?t|without|skip|avoid|cancel|stop|pause|wait|review|preview|confirm|manual|offline|locally|how|why|what|can|could|would|should|if|example|quote|instructions?)\b/iu.test(text)) return false;
  const zh = /(?:加上?|添加|配上?|打上?|生成|识别|制作|做|补上?|转成)(?:一下|个|上)?(?:自动|云端|中文|英文|中英双语|双语|可编辑的?|语音|对白|的)*字幕(?!文件|轨|样式|模板|按钮|功能)|转写(?!结果|文本|稿)|语音转文字/u;
  const en = /^(?:please\s+)?(?:automatically\s+|batch\s+|auto[- ]?)?(?:(?:add|generate|create|make|insert)\s+(?:[\w-]+\s+){0,4}(?:captions|subtitles)\b|transcribe\b|(?:caption|subtitle)(?:$|\s+(?:it|this|these|the|my|both|all|videos?|clips?)\b))/iu;
  return text.split(/[\n,。!;]/u).some(part => {
    const command = part.trim();
    if (en.test(command)) return true;
    if (!/^(?:请|帮|麻烦|给|对|为|把|将|这|那|视频|音频|片段|选中|当前|时间线|都|全部|所有|批量|自动|直接|重新|继续|先|再|然后|并|我想|我要|用|调用|加|添加|配|打|生成|识别|制作|做|补|转写|语音)/u.test(command.replace(/^[a-z0-9 ]+\s+/iu, ""))) return false;
    return zh.test(command.replace(/\s+/gu, ""));
  });
}

// DSH's desktop drops and file chips serialize as @path or @"quoted path".
// Quotes inserted by the composer are Markdown, not fresh file selections.
function* mentions(text) {
  let fence;
  for (const line of text.split(/\r?\n/u)) {
    if (/^\s*>/u.test(line)) continue;
    const marker = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence) continue;
    for (const match of line.matchAll(/`+[^`]*`+|(?:^|\s)@(?:"([^"]+)"|([^\s"]+))(?=\s|$)/gu)) {
      const path = match[1] ?? match[2];
      if (!path || !mime(path) || /[\x00-\x1f\x7f-\x9f]|[/\\]$/u.test(path)) continue;
      if (/^[/\\]{2}|^[a-z][\w+.-]*:\/\//iu.test(path) || path.split(/[/\\]/u).includes("..")) continue;
      yield path;
    }
  }
}

function attachment(block) {
  const ref = block.attachment;
  if (!ref?.attachmentId || !validSize(ref.bytes)) return;
  let name = ref.name;
  if (name !== undefined && (typeof name !== "string" || /[/\\\x00-\x1f\x7f-\x9f]/u.test(name))) return;
  if (block.type === "image") {
    const type = ref.mediaType;
    const ext = [...media].find(([, value]) => value === type && value.startsWith("image/"))?.[0];
    if (!ext) return;
    if (!name || mime(name) !== type) name = `${name || "image"}.${ext}`;
    return { name, type, size: ref.bytes, ref, image: true };
  }
  if (name && mime(name)) return { name, type: mime(name), size: ref.bytes, ref };
}

async function localScope(files, sessionId, signal) {
  const scope = await files.scopeOf(sessionId, signal);
  const root = scope?.roots.find(item => item.host.kind === "local");
  if (scope?.sessionId !== sessionId || !root || !isAbsolute(root.rootDir)) throw unavailable();
  return { scope, root: root.rootDir };
}

async function filePage(files, sessionId, input, offset, signal) {
  const { scope, root } = await localScope(files, sessionId, signal);
  if (root !== input.root) throw changed();
  const page = await files.readBytes(scope, input.location, { range: { offset, length: PAGE } }, signal);
  if (page.version !== input.version || page.bytes !== input.size || page.offset !== offset ||
      page.absolutePath !== input.absolutePath || !(page.data instanceof Uint8Array) || page.data.length > PAGE ||
      (!page.data.length && !page.eof) || (input.size !== undefined &&
      (offset + page.data.length > input.size || page.eof !== (offset + page.data.length === input.size)))) {
    throw changed();
  }
  // readBytes reports the stat taken before the range read.
  if (page.eof && (await files.stat(scope, input.location, signal)).version !== input.version) throw changed();
  return { data: page.data, done: page.eof };
}

// DSH verifies stored file integrity *after* the final yield. Never signal
// completion, or return the final bytes, until that verification succeeds.
async function* attachmentPages(store, input, signal) {
  const chunks = input.image ? [(await store.readImage(input.ref, signal)).data] :
    store.readFileStream(input.ref, signal);
  let total = 0;
  let page = Buffer.allocUnsafe(Math.min(PAGE, input.size));
  let used = 0;
  for await (const chunk of chunks) {
    signal.throwIfAborted();
    if (!(chunk instanceof Uint8Array) || total + chunk.length > input.size) throw changed();
    for (let from = 0; from < chunk.length;) {
      const take = Math.min(page.length - used, chunk.length - from);
      page.set(chunk.subarray(from, from + take), used);
      from += take;
      total += take;
      used += take;
      if (used === PAGE && total < input.size) {
        yield { data: page, done: false };
        page = Buffer.allocUnsafe(Math.min(PAGE, input.size - total));
        used = 0;
      }
    }
  }
  if (total !== input.size) throw changed();
  yield { data: page, done: true };
}

function close(input) {
  clearTimeout(input.timer);
  input.abort?.abort();
  void input.pages?.return().catch(() => {});
  input.pages = input.abort = undefined;
  input.offset = 0;
}

export function createInputs(ctx, scope) {
  const active = new Map();
  const service = key => typeof ctx.get === "function" ? ctx.get(key) : ctx[key];
  async function captionIntent({ agent, signal }) {
    const session = agent?.session;
    if (!session?.readEvents || session.header?.origin === "subagent") return;
    const { workspaceId } = scope(session.id);
    const seq = session.seq;
    const event = await latest(session, signal);
    if (seq !== session.seq || scope(session.id).workspaceId !== workspaceId) throw changed();
    if (!event || !Number.isSafeInteger(event.seq) || !asksForCaptions(event.data.content)) return;
    // A retry of the same command in this turn has the same key. Neither
    // the message text nor the key appears in the model's tool arguments.
    return createHash("sha256").update(JSON.stringify([
      workspaceId, session.id, event.seq, event.data.source.rpcId,
    ])).digest("hex");
  }

  function stop(sessionId) {
    if (sessionId === undefined) {
      for (const id of active.keys()) stop(id);
      return;
    }
    const state = active.get(sessionId);
    active.delete(sessionId);
    if (state) for (const input of state.items.values()) close(input);
  }

  async function check(state, signal) {
    const { session } = state;
    signal.throwIfAborted();
    if (state.seq !== session.seq) {
      const end = session.seq;
      if ((await latest(session, signal))?.seq !== state.message || end !== session.seq) throw invalid();
      state.seq = end;
    }
    if (active.get(session.id) !== state || scope(session.id).workspaceId !== state.workspaceId) throw invalid();
  }

  async function list(exec) {
    const session = exec.agent?.session;
    if (!session?.id || session.header?.origin === "subagent" || !session.readEvents) throw invalid();
    const { signal } = exec;
    signal.throwIfAborted();
    const { workspaceId } = scope(session.id);
    const seq = session.seq;
    const previous = active.get(session.id);
    let state;
    try {
      const event = await latest(session, signal);
      if (active.get(session.id) !== previous || seq !== session.seq) throw invalid();
      if (event && previous?.ready && previous.session === session && previous.workspaceId === workspaceId &&
          previous.message === event.seq) return { inputs: previous.inputs };
      stop(session.id);
      if (!event) return { inputs: [] };
      const items = new Map();
      const inputs = [];
      state = { session, seq, message: event.seq, workspaceId, items, inputs };
      active.set(session.id, state);
      const seen = new Set();
      let access;
      for (const block of event.data.content) {
        if (block.type === "file" || block.type === "image") {
          const item = attachment(block);
          if (item) add("file:" + item.ref.attachmentId + ":" + item.name, item);
        } else if (block.type === "text") {
          for (const path of mentions(block.text)) {
            const files = service("workspaceFiles");
            access ??= await localScope(files, session.id, signal);
            const location = { path: resolve(access.root, path) };
            if (seen.has(location.path)) continue;
            const info = await files.stat(access.scope, location, signal);
            if (!info.version || (info.bytes !== undefined && !validSize(info.bytes))) throw unavailable();
            const name = basename(location.path);
            add(location.path, { name, type: mime(name), size: info.bytes, location, root: access.root,
              absolutePath: info.absolutePath, version: info.version });
          }
        }
      }
      function add(key, item) {
        if (seen.has(key)) return;
        seen.add(key);
        // The editor uses the stable prefix to detect a repeated insert after
        // reopening. File access always requires the complete live token.
        const source = createHash("sha256").update(JSON.stringify([
          workspaceId, session.id, event.seq, key, item.version ?? item.ref?.attachmentId,
        ])).digest("hex");
        const inputId = source + "." + randomUUID();
        items.set(inputId, { ...item, offset: 0 });
        const { name, type, size } = item;
        inputs.push({ inputId, name, type, ...(size === undefined ? {} : { size }) });
      }
      await check(state, signal);
      state.ready = true;
      return { inputs };
    } catch (error) {
      if (state && active.get(session.id) === state) stop(session.id);
      signal.throwIfAborted();
      throw error?.code?.startsWith?.("openreel/") ? error : unavailable();
    }
  }

  async function read(payload, signal) {
    const { sessionId, workspaceId, inputId, offset } = payload;
    const state = active.get(sessionId);
    const input = state?.items.get(inputId);
    if (!input || state.workspaceId !== workspaceId || !validSize(offset) || offset !== input.offset ||
        input.busy || Object.keys(payload).some(key => !["sessionId", "workspaceId", "inputId", "offset"].includes(key))) {
      throw invalid();
    }
    clearTimeout(input.timer);
    input.busy = true;
    input.abort ??= new AbortController();
    const controller = input.abort;
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      await check(state, controller.signal);
      let page;
      if (input.ref) {
        input.pages ??= attachmentPages(service("attachments"), input, controller.signal);
        page = (await input.pages.next()).value;
      } else {
        page = await filePage(service("workspaceFiles"), sessionId, input, offset, controller.signal);
      }
      await check(state, controller.signal);
      const { name, type, size } = input;
      const result = { name, type, ...(size === undefined ? {} : { size }),
        base64: Buffer.from(page.data).toString("base64"), done: page.done };
      if (page.done) close(input);
      else {
        input.offset += page.data.length;
        input.timer = setTimeout(() => close(input), 60_000).unref();
      }
      return result;
    } catch (error) {
      close(input);
      if (error?.code === "openreel/input-changed" && active.get(sessionId) === state) stop(sessionId);
      signal.throwIfAborted();
      throw error?.code?.startsWith?.("openreel/") ? error : unavailable();
    } finally {
      signal.removeEventListener("abort", abort);
      input.busy = false;
    }
  }

  return { list, read, stop, captionIntent };
}

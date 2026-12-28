import { useEffect, useRef, useState } from "react";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { useTimelineStore } from "../stores/timeline-store";
import { generateCaptions, matchesTask, type CaptionReview, type Language, type Settings, type Cue,
  type Preview } from "./caption-batches";
import { captionBatchCount } from "./caption-limits";

const label = (chinese: string, english: string) => zh() ? chinese : english;

const errors: Record<string, [string, string]> = {
  "caption-endpoint": ["请输入有效的局域网或 HTTPS 服务地址，仅支持根地址或 /transcribe。", "Use a LAN or HTTPS address with no path or /transcribe."],
  "caption-connection": ["无法连接字幕服务，请检查地址、局域网或 VPN。", "Check the service address, local network or VPN."],
  "caption-timeout": ["字幕服务超时，请稍后重试。", "Caption generation timed out."],
  "caption-busy": ["已有字幕任务正在运行，请稍后重试。", "Another caption request is in progress."],
  "caption-settings": ["无法保存字幕服务设置。", "Could not save caption settings."],
  "caption-backup": ["无法创建草稿恢复副本，请检查本机存储并保存草稿后重试。", "Could not back up this draft. Check local storage and save the draft first."],
  "caption-storage": ["无法保存识别进度。请检查本机空间或重新载入草稿。", "Could not save progress. Check local storage or reload the draft."],
  "caption-progress": ["识别进度无效，请清除进度后重新生成。", "Invalid progress. Clear it and generate again."],
  "caption-stale": ["草稿已变更，请重新打开云端自动字幕。", "Draft changed. Reopen cloud captions."],
  "caption-changed": ["字幕服务设置已变更，请重新打开云端自动字幕。", "Settings changed. Reopen cloud captions."],
  "caption-cancelled": ["已停止请求，请重新打开云端自动字幕。", "Request stopped. Reopen cloud captions."],
  "caption-redirect": ["服务返回了重定向，请填写直连地址。", "Enter the direct service address without redirects."],
  "caption-http-400": ["服务拒绝了上传格式，请检查接口。", "The service rejected the upload format."],
  "caption-http-422": ["服务无法识别此音频或语种。", "The service rejected the audio or language."],
  "caption-http-500": ["字幕服务处理失败，请稍后重试。", "The service could not process this audio."],
  "caption-empty": ["未识别到对白，原字幕已保留。", "No speech detected. Existing captions were kept."],
  "caption-srt": ["服务返回的字幕格式、大小或时间码无效。", "Invalid subtitle format, size or timing."],
  "caption-audio": ["请检查片段是否有可解码的音频。", "Check that this clip has readable audio."],
};

const audioErrors: Record<string, string> = {
  "Choose the separated audio clip for automatic captions.": "请选中分离出的音频片段生成字幕。",
  "Automatic captions need forward clips with a constant speed and primary audio.": "请使用正向恒速片段的主音轨，暂不支持倒放、曲线变速和定格。",
  "Could not read audio from this clip.": "无法读取片段音频，请检查音轨和素材文件。",
};

function errorMessage(error: unknown) {
  if (error instanceof Error && Object.hasOwn(audioErrors, error.message)) {
    return label(audioErrors[error.message], error.message);
  }
  const code = String((error as { code?: string })?.code).replace(/^openreel\//, "");
  if (Object.hasOwn(errors, code)) return label(...errors[code]);
  return label("云端字幕请求失败，请检查服务和编辑器连接。", "Caption request failed. Check the service and editor connection.");
}

function downloadSrt(source: string, srt: string) {
  const anchor = document.createElement("a");
  anchor.download = source.replace(/\.[^.]+$/, "") + ".srt";
  anchor.href = URL.createObjectURL(new Blob([srt], { type: "application/x-subrip;charset=utf-8" }));
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 30_000);
}

export function CloudCaptions({ review, dirty }: { review: CaptionReview; dirty: boolean }) {
  const { clip, media, bridge, signal, finish, replaceCount, keptCount } = review;
  const dialog = useRef<HTMLDialogElement>(null);
  const stop = useRef<(() => void) | undefined>(undefined);
  const [language, setLanguage] = useState(review.language);
  const [settings, setSettings] = useState<Settings>();
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [message, setMessage] = useState("");
  const [phase, setPhase] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [task, setTask] = useState(review.task);
  const [failed, setFailed] = useState(false);
  const total = captionBatchCount(clip.outPoint - clip.inPoint);
  const resumable = task && settings && matchesTask(task, clip, media, language, settings.endpoint);
  const done = resumable ? task.completed.length : 0;
  const action = !resumable
    ? task ? label("重新识别", "Start over") : label("生成云端字幕", "Generate cloud captions")
    : done === total ? label("查看字幕", "Review captions")
    : failed ? label("重试第 " + (done + 1) + " 批", "Retry batch " + (done + 1))
    : label("继续识别", "Resume transcription");

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    bridge.settings(signal).then(value => {
      setSettings(value);
      setAddress(value.endpoint ?? value.suggestedEndpoint ?? "");
    }).catch(error => setMessage(errorMessage(error)));
    return () => {
      stop.current?.();
      modal.close();
    };
  }, [bridge, signal]);

  async function configure(endpoint: string | null) {
    if (!settings || phase) return;
    setPhase(label("正在保存设置…", "Saving settings…"));
    setMessage("");
    try {
      const value = await bridge.configure(settings.version, endpoint, signal);
      setSettings(value);
      setAddress(value.endpoint ?? "");
      setEditing(false);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setPhase("");
    }
  }

  async function clearProgress() {
    if (phase || !task || !window.confirm(label("清除这个片段的识别进度？已保存的字幕会保留。",
      "Clear progress for this clip? Previously saved captions will be kept."))) return;
    setPhase(label("正在清除进度…", "Clearing progress…"));
    try {
      await review.persist();
      setTask(undefined);
      setFailed(false);
      setMessage("");
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setPhase("");
    }
  }

  async function generate() {
    if (!settings?.endpoint || phase) return;
    setMessage("");
    setFailed(false);
    setPhase(total === 1 ? label("正在提取音频并识别…", "Extracting and transcribing audio…")
      : label("正在准备分批识别…", "Preparing batches…"));
    try {
      const result = await generateCaptions(review, settings, language, task, value => {
        setTask(value);
        if (value && value.completed.length < total) {
          const index = value.completed.length + 1;
          setPhase(label("正在识别第 " + index + " 批…", "Transcribing batch " + index + "…"));
        }
      });
      if (!signal.aborted) setPreview(result);
    } catch (error) {
      if (!signal.aborted) {
        setFailed(true);
        setMessage(errorMessage(error));
      }
    } finally {
      setPhase("");
    }
  }

  function listen(cue: Cue) {
    stop.current?.();
    const { pause, seekTo, play } = useTimelineStore.getState();
    pause();
    seekTo(clip.startTime + cue.startTime);
    const off = useTimelineStore.subscribe(state => {
      if (state.playbackState !== "playing" || state.playheadPosition >= clip.startTime + cue.endTime) stop.current?.();
    });
    stop.current = () => { stop.current = undefined; off(); pause(); };
    play();
    if (useTimelineStore.getState().playbackState !== "playing") stop.current?.();
  }

  const time = (seconds: number) => (clip.startTime + seconds).toFixed(3);
  return <dialog className="dsh-review dsh-captions" ref={dialog} aria-labelledby="caption-title"
    onCancel={event => { event.preventDefault(); finish(); }} onKeyDown={event => event.stopPropagation()}>
    <h2 id="caption-title">{label("云端自动字幕", "Cloud auto-captions")}</h2>
    <strong>{media.name}</strong>
    <small>{time(0)} – {time(clip.duration)} s</small>
    {settings && (!settings.endpoint || editing) && <>
      <label>{label("字幕服务地址", "Caption service address")}
        <input type="url" maxLength={2048} value={address} disabled={!!phase} spellCheck={false}
          onChange={event => setAddress(event.target.value)} />
      </label>
      {settings.suggestedEndpoint && !settings.endpoint &&
        <small>{label("已填入原 OpenReel 的字幕服务地址。", "Address suggested from OpenReel Preview.")}</small>}
      <p>{label("仅在你点击生成后发送所选片段的音频。", "Only the selected clip audio is sent when you click Generate.")}</p>
      <div className="caption-row">
        <button className="dsh-save" disabled={!address.trim() || !!phase} onClick={event => {
          if (event.isTrusted) void configure(address.trim());
        }}>{label("保存并启用字幕服务", "Save and enable caption service")}</button>
        {settings.endpoint && <button disabled={!!phase} onClick={() => void configure(null)}>
          {label("停用字幕服务", "Disable service")}</button>}
      </div>
    </>}
    {settings?.endpoint && !editing && !preview && <>
      <div className="caption-row">
        <label>{label("对白语种", "Spoken language")}
          <select value={language} disabled={!!phase} onChange={event => setLanguage(event.target.value as Language)}>
            <option value="auto">{label("自动检测", "Auto-detect")}</option>
            <option value="zh">{label("中文", "Chinese")}</option>
            <option value="en">{label("英文", "English")}</option>
          </select>
        </label>
        <button disabled={!!phase} onClick={() => setEditing(true)}>{label("字幕服务设置", "Service settings")}</button>
      </div>
      <p>{label("仅将所选片段的原始音频发送至 ", "Only the selected source audio will be sent to ")}{settings.endpoint}</p>
      {settings.endpoint.startsWith("http:") && <small>{label("此地址使用未加密的 HTTP 连接。", "This address uses unencrypted HTTP.")}</small>}
    </>}
    {!editing && !preview && settings && <>
      {resumable ? <div className="caption-progress">
        <strong>{label("已完成 " + done + "/" + total + " 批", done + " of " + total + " batches complete")}</strong>
        <progress max={total} value={done} aria-label={label("识别进度", "Transcription progress")} />
        {!phase && <small>{done === total
          ? label("已保存在本机，可直接预览。", "Saved locally and ready for review.")
          : label("进度已保存在本机。继续时仅发送未完成的批次。", "Progress saved locally. Only unfinished batches will be sent.")}</small>}
      </div> : task ? <p>{label("素材、裁切范围、语种或服务已变更。重新识别将替换原进度。",
        "The source, trim, language or service changed. Starting over replaces saved progress.")}</p>
        : total > 1 && <p>{label("将分为 " + total + " 批，每批最多 5 分钟。识别进度会保存在本机。",
          "The clip will be sent in " + total + " batches of up to five minutes. Progress is saved locally.")}</p>}
    </>}
    {phase && <p role="status">{phase}</p>}
    {message && <p role="alert">{message}</p>}
    {preview && <>
      <p>{zh() ? "共 " + preview.cues.length + " 条字幕，按时间线显示" : preview.cues.length + " captions in timeline time"}</p>
      <ol aria-label={label("字幕预览", "Caption preview")}>
        {preview.cues.map((cue, index) => <li key={index}>
          <button type="button" onClick={() => listen(cue)} aria-label={label("试听字幕 ", "Listen to caption ") + (index + 1)}>
            {label("试听", "Listen")}</button>
          <small>{time(cue.startTime)} – {time(cue.endTime)} s</small>
          <div>{cue.text}</div>
        </li>)}
      </ol>
      {keptCount > 0 && <p>{zh() ? "保留重叠的其他字幕 " + keptCount + " 条。" : "Other overlapping captions kept: " + keptCount}</p>}
      {dirty && <p>{label("确认后会一并保存当前草稿中的修改。", "This also saves current draft edits.")}</p>}
      <small>{label("下载的 SRT 使用片段原音频的相对时间码。", "The SRT uses the original clip audio timecodes.")}</small>
    </>}
    <footer>
      {task && !phase && !preview && !editing && <button onClick={() => void clearProgress()}>
        {label("清除进度", "Clear progress")}</button>}
      <button onClick={() => finish()}>{label("取消", "Cancel")}</button>
      {settings?.endpoint && !editing && !preview && !phase &&
        <button className="dsh-save" onClick={event => { if (event.isTrusted) void generate(); }}>
          {action}</button>}
      {preview && <>
        <button onClick={() => downloadSrt(media.name, preview.srt)}>{label("保存片段 SRT", "Save clip SRT")}</button>
        <button className="dsh-save" onClick={event => { if (event.isTrusted) finish(preview); }}>
          {replaceCount ? (zh() ? "替换 " + replaceCount + " 条自动字幕" : "Replace " + replaceCount + " automatic captions")
            : label("保存可编辑字幕", "Save editable captions")}</button>
      </>}
    </footer>
  </dialog>;
}

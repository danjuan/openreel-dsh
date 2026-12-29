import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { useTimelineStore } from "../stores/timeline-store";
import { captionControls, generateCaptions, matchesTask, type CaptionReview, type Language, type Settings, type Cue,
  type Preview } from "./caption-batches";
import { captionBatchCount } from "./caption-limits";

import { captionError } from "./caption-error";

const label = (chinese: string, english: string) => zh() ? chinese : english;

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
  const [failure, setFailure] = useState<ReturnType<typeof captionError>>();
  const [phase, setPhase] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [task, setTask] = useState(review.task);
  const [failed, setFailed] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const compact = !!review.jobId && transcribing;
  const total = captionBatchCount(clip.outPoint - clip.inPoint);
  const resumable = task && settings && matchesTask(task, clip, media, language, settings.endpoint);
  const done = resumable ? task.completed.length : 0;
  const current = resumable ? task.batches[done] : undefined;
  const offset = resumable && task.partial ? task.partial.nextStart : 0;
  const inBatch = current ? offset / (current.end - current.start) : 0;
  const action = !resumable
    ? task ? label("重新识别", "Start over") : label("生成云端字幕", "Generate cloud captions")
    : done === total ? label("查看字幕", "Review captions")
    : failed ? label("重试第 " + (done + 1) + " 批", "Retry batch " + (done + 1))
    : label("继续识别", "Resume transcription");

  useLayoutEffect(() => {
    const modal = dialog.current!;
    if (compact) modal.show();
    else modal.showModal();
    return () => modal.close();
  }, [compact]);

  useEffect(() => {
    let mounted = true;
    bridge.settings(signal).then(value => {
      if (!mounted || signal.aborted) return;
      setSettings(value);
      setAddress(value.endpoint ?? value.suggestedEndpoint ?? "");
    }).catch(error => { if (mounted && !signal.aborted) setFailure(captionError(error)); });
    return () => {
      mounted = false;
      stop.current?.();
    };
  }, [bridge, signal]);

  async function configure(endpoint: string | null) {
    if (!settings || phase) return;
    setPhase(label("正在保存设置…", "Saving settings…"));
    setFailure(undefined);
    try {
      const value = await bridge.configure(settings.version, endpoint, signal);
      setSettings(value);
      setAddress(value.endpoint ?? "");
      setEditing(false);
    } catch (error) {
      setFailure(captionError(error));
    } finally {
      setPhase("");
    }
  }

  async function clearProgress(stillActive?: () => Promise<boolean>, current?: () => boolean) {
    if (phase || !task || !window.confirm(label("清除这个片段的识别进度？已保存的字幕会保留。",
      "Clear progress for this clip? Previously saved captions will be kept."))) return false;
    if (stillActive && !await stillActive()) throw new Error("The clear request has expired.");
    signal.throwIfAborted();
    setPhase(label("正在清除进度…", "Clearing progress…"));
    try {
      await review.persist(undefined, current);
      setTask(undefined);
      setFailed(false);
      setFailure(undefined);
      return true;
    } catch (error) {
      setFailure(captionError(error));
      return false;
    } finally {
      setPhase("");
    }
  }

  async function generate(previewOnly = false) {
    if (!settings?.endpoint || phase) return;
    setFailure(undefined);
    setFailed(false);
    setTranscribing(true);
    setPhase(total === 1 ? label("正在提取音频并识别…", "Extracting and transcribing audio…")
      : label("正在准备分批识别…", "Preparing batches…"));
    try {
      const result = await generateCaptions(review, settings, language, task, value => {
        setTask(value);
        if (value && value.completed.length < total) {
          const index = value.completed.length + 1;
          setPhase(label("正在识别第 " + index + " 批…", "Transcribing batch " + index + "…"));
        }
      }, previewOnly);
      if (!signal.aborted) setPreview(result);
    } catch (error) {
      if (!signal.aborted) {
        setFailed(true);
        setFailure(captionError(error));
      }
    } finally {
      setTranscribing(false);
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

  useLayoutEffect(() => {
    const requirePreview = () => {
      signal.throwIfAborted();
      if (!preview) throw new Error("Wait for the caption preview before listening or downloading.");
      return preview;
    };
    captionControls.set(review, {
      language, configured:!!settings?.endpoint,
      settings() {
        if (!settings || phase || preview) throw new Error("Open settings before starting transcription.");
        setEditing(true);
      },
      status: preview ? "review" : transcribing ? "running" : failure ? "retry" : !settings || phase ? "loading"
        : !settings.endpoint || editing ? "settings_required" : resumable && done === total ? "preview_ready" : "awaiting_upload",
      completedBatches: preview ? total : done, totalBatches: total,
      ...(failure && { failure: failure.code }),
      ...(preview && { captionCount: preview.cues.length }),
      listen(index) {
        const cue = requirePreview().cues[index - 1];
        if (!cue) throw new Error("Choose a caption number from 1 through captionCount.");
        listen(cue);
      },
      download() { downloadSrt(media.name, requirePreview().srt); },
      resume() {
        // A saved preview needs no new audio. In all other cases the owner
        // must click the visible Generate/Resume button themselves.
        if (resumable && done === total && !preview && !phase) void generate(true);
        else dialog.current?.querySelector<HTMLElement>(".dsh-save")?.focus();
      },
      async clear(stillActive, current) {
        if (!task || phase || preview) throw new Error("Clear a paused checkpoint before previewing it.");
        return clearProgress(stillActive, current);
      },
    });
    return () => { captionControls.delete(review); };
  });

  const time = (seconds: number) => (clip.startTime + seconds).toFixed(3);
  return <dialog className="dsh-review dsh-captions" ref={dialog} aria-labelledby="caption-title"
    style={compact ? { position: "fixed", inset: "auto 12px 12px auto", zIndex: 50, width: "min(320px, 90vw)", padding: 12 } : undefined}
    onCancel={event => { event.preventDefault(); finish(); }} onKeyDown={event => event.stopPropagation()}>
    <h2 id="caption-title">{label("云端自动字幕", "Cloud auto-captions")}</h2>
    <div hidden={compact}>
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
        {settings.endpoint && <button disabled={!!phase} onClick={event => { if (event.isTrusted) void configure(null); }}>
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
        {offset > 0 && <small>{label("本批已识别 " + offset.toFixed(1) + " 秒", offset.toFixed(1) + " seconds processed in this batch")}</small>}
        <progress max={total} value={done + inBatch} aria-label={label("识别进度", "Transcription progress")} />
        {!phase && <small>{done === total
          ? label("已保存在本机，可直接预览。", "Saved locally and ready for review.")
          : label("进度已保存在本机。继续时仅发送未完成的部分。", "Progress saved locally. Only unfinished audio will be sent.")}</small>}
      </div> : task ? <p>{label("素材、裁切范围、语种或服务已变更。重新识别将替换原进度。",
        "The source, trim, language or service changed. Starting over replaces saved progress.")}</p>
        : total > 1 && <p>{label("将分为 " + total + " 批，每批最多 5 分钟。识别进度会保存在本机。",
          "The clip will be sent in " + total + " batches of up to five minutes. Progress is saved locally.")}</p>}
    </>}
    </div>
    {phase && <p role="status">{phase}</p>}
    {failure && <p role="alert">{failure.message}</p>}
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

import { validateRequest } from "../../../../../src/edits/request.js";
import { assertRippleTarget, clipMediaType } from "../../../../../src/edits/index.js";
import { useProjectStore } from "../stores/project-store";
import { useUIStore } from "../stores/ui-store";
import { keyboardShortcuts } from "../services/keyboard-shortcuts";
import { validCanvasColor } from "../services/draft-fields";
import { getTabIdsForClipType } from "../components/editor/inspector/clip-tabs.config";
import { getTimelineItemRanges } from "../utils/timeline-item-actions";
import { reviewTitle, reviewMode } from "./operation-review";
import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";
import { createAgentJobs } from "./agent-jobs";
import { captionControls } from "./caption-batches";
import { createControls } from "./agent-controls";
import { createFileOperations } from "./agent-files";
import { createMcpOperations } from "./mcp-operations";
import { editOperations } from "./edit-operations";
import { overlayOperations } from "./overlay-operations";
import { audioOperations } from "./audio-operations";
import { assertSpeedEditable, speedOperations } from "./speed-operations";
import { isAudioDuckingSettings } from "../components/editor/inspector/audio-ducking";
import { viewOperations, viewState } from "./view-operations";
import { checkParams, operation, type Operation, type Args } from "./operation-schema";
import { serializeDraft } from "./draft";
import type { createSession } from "./session";
import type { Call } from "./review";

type Editor = Awaited<ReturnType<typeof createSession>>;
type Command = {
  action: string; operation?: string; params?: Args; expectedRevision?: number; requireSelected?: boolean;
  offset?: number; query?: string; clipId?: string; trackId?: string;
};
const store = useProjectStore.getState;
const snapshot = () => store().getFullProject();

function page(items: unknown[], command: Command) {
  const { offset = 0, query } = command;
  const filtered = query ? items.filter(item => JSON.stringify(item).toLowerCase().includes(query.toLowerCase())) : items;
  const rows = filtered.slice(offset, offset + 40);
  return { entries: rows, total: filtered.length, ...(offset + rows.length < filtered.length && { nextOffset: offset + rows.length }) };
}

// Never serialize Clip, MediaItem, checkpoint or history objects wholesale.
// Caption text, provider settings and source handles stay inside the editor.
function timelineItems(command: Command) {
  const project = snapshot();
  const rows = new Map(project.timeline.tracks.map(t => [t.id,t]));
  const media = new Map(project.mediaLibrary.items.map(m => [m.id,m.type]));
  const clips = new Map(project.timeline.tracks.flatMap(t => t.clips).map(c => [c.id,c]));
  const texts = new Map(project.textClips?.map(t => [t.id,t]));
  const shapes = new Map(project.shapeClips?.map(t => [t.id,t]));
  const stickers = new Map(project.stickerClips?.map(t => [t.id,t]));
  const vectors = new Map(project.svgClips?.map(t => [t.id,t]));
  const items = getTimelineItemRanges(project)
    .filter(item => (!command.clipId || item.id === command.clipId) && (!command.trackId || item.trackId === command.trackId))
    .map(({ id, trackId, startTime, duration, kind }) => {
      const clip = clips.get(id), text = texts.get(id), row = rows.get(trackId);
      const shape = shapes.get(id), sticker = stickers.get(id), svg = vectors.get(id);
      const owner = clip ?? shape ?? sticker ?? svg ?? text;
      const duck = clip?.metadata?.audioDucking;
      const type = clip ? clipMediaType(clip, media.get(clip.mediaId)) : kind === "media" ? null : kind;
      const fx = (items: NonNullable<typeof clip>["effects"] = []) => items.map(({ id,type,enabled,params,metadata }) => ({
        id,type,enabled,previewBypass:metadata?.previewBypass === true, settings:Object.fromEntries(Object.entries(params ?? {}).filter(([,v]) =>
          typeof v === "boolean" || typeof v === "number" || typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v))),
      }));
      return { id,trackId,startTime,duration,type,locked:row?.locked,tabs:getTabIdsForClipType(type ?? null),
        ...(owner && { effects:fx(owner.effects), blendMode:owner.blendMode ?? "normal",blendOpacity:owner.blendOpacity ?? 100,
          transform: { position:owner.transform?.position, rotation:owner.transform?.rotation, scale:owner.transform?.scale,
            opacity:owner.transform?.opacity, crop:owner.transform?.crop, fitMode:owner.transform?.fitMode },
          motionPath:owner.transform?.motionPath && {enabled:owner.transform.motionPath.enabled,
            pathType:owner.transform.motionPath.pathType,points:owner.transform.motionPath.points.length},
          keyframes:owner.keyframes?.length, emphasis:owner.emphasisAnimation?.type }),
        ...(shape && { shapeType:shape.shapeType, fill:shape.style.fill.type, color:shape.style.fill.color,shaderId:shape.style.fill.shader?.shaderId,
          stroke:shape.style.stroke.color,strokeWidth:shape.style.stroke.width,cornerRadius:shape.style.cornerRadius }),
        ...(svg && { colorMode:svg.colorStyle?.colorMode,tintColor:svg.colorStyle?.tintColor,tintOpacity:svg.colorStyle?.tintOpacity,
          entry:svg.entryAnimation?.type,exit:svg.exitAnimation?.type }),
        ...(sticker && { sticker:sticker.type,name:sticker.name,category:sticker.category }),
        ...(clip && { mediaId:clip.mediaId, inPoint:clip.inPoint, outPoint:clip.outPoint,
          speed:clip.speed ?? 1, reversed:!!clip.reversed, pitchCorrection:clip.pitchCorrection,
          speedKeyframes:clip.speedKeyframes?.map(({id,time,speed,easing})=>({id,time,speed,easing})),
          freezeFrames:clip.freezeFrames?.map(({id,sourceTime,startTime,duration})=>({id,sourceTime,startTime,duration})),
          smoothSlowMo:clip.smoothSlowMo,interpolationQuality:clip.interpolationQuality,
          applications:clip.metadata?.appliedTemplates?.map(({applicationId,templateId})=>({applicationId,templateId})),
          audioDetached:clip.metadata?.audioDetached, separatedFromClipId:clip.metadata?.separatedFromClipId,
          volume:clip.volume, fade:clip.fade, audioEffects:fx(clip.audioEffects),volumePoints:clip.automation?.volume?.length,
          ...(isAudioDuckingSettings(duck) && {ducking:{enabled:duck.enabled,sourceTrackId:duck.sourceTrackId,
            threshold:duck.threshold,reduction:duck.reduction,attack:duck.attack,release:duck.release,holdTime:duck.holdTime}}),
          wheels:clip.colorGrading?.colorWheels,hsl:clip.colorGrading?.hsl,curves:clip.colorGrading?.curves,
          lutIntensity:clip.colorGrading?.lut?.intensity,
          temperature:clip.colorGrading?.temperature, tint:clip.colorGrading?.tint }),
        ...(text && { caption:!!text.metadata?.captionSource, sourceClipId:text.metadata?.captionSourceClipId,
          length:text.text.length, fontSize:text.style.fontSize, color:text.style.color,
          animation:text.animation?.preset,shaderId:text.style.shader?.shaderId,behindSubject:!!text.behindSubject }),
      };
    });
  return page(items,command);
}

function assertTargets(name: string, params: Args, op: Operation) {
  if (op.mode === "view") return;
  const project = snapshot(), tracks = project.timeline.tracks;
  const targets = [params.trackId,params.partnerTrackId].filter(Boolean);
  const ids = name === "color.copy" || name === "effect.batch" ? (params.ids as string[] ?? []) : [];
  for (const id of [params.clipId,params.rightClipId,...ids]) {
    if (id === undefined) continue;
    const item = getTimelineItemRanges(project).find(c => c.id === id);
    if (!item) throw new Error("Clip not found. Inspect items again.");
    targets.push(item.trackId);
  }
  if (params.transitionId) {
    const track = tracks.find(t=>t.transitions.some(v=>v.id === params.transitionId));
    if (!track) throw new Error("Transition not found.");
    targets.push(track.id);
  }
  if (params.mediaId) {
    if (!store().getMediaItem(String(params.mediaId))) throw new Error("Media not found.");
    if (name === "media.remove") targets.push(...tracks.filter(t=>t.clips.some(c=>c.mediaId===params.mediaId)).map(t=>t.id));
  }
  if (op.mode === "control") targets.push(...useUIStore.getState().selectedItems.map(i=>i.trackId).filter(Boolean));
  for (const target of targets) {
    const track = tracks.find(t=>t.id===target);
    if (!track) throw new Error("Track not found.");
    if (track.locked && !["track.lock","track.mute","track.solo","track.hide"].includes(name)) {
      throw new Error("Target track is locked.");
    }
  }
  if (params.clipId && (name.startsWith("speed.") || name === "clip.speed" || name === "clip.reverse")) {
    assertSpeedEditable(String(params.clipId));
  }
  if (name === "clip.rippleTrim" && params.clipId) return assertRippleTarget(project, String(params.clipId));
}

function checkOutcome(result: unknown) {
  for (const x of Array.isArray(result) ? result : [result]) {
    if (x === false || x === null || (x && typeof x === "object" && "success" in x && !x.success)) {
      throw new Error("The editor rejected this operation. Check target, locks, timing and parameters.");
    }
  }
}

export function createAgentEditor(editor: Editor) {
  const jobs = createAgentJobs(editor);
  const controls = createControls();
  let activeCall: Call | undefined;
  const operations: Record<string, Operation> = {
    ...editOperations, ...viewOperations, ...controls.operations,
    ...overlayOperations, ...audioOperations, ...speedOperations,
    ...createFileOperations(editor, () => activeCall),
    ...createMcpOperations(editor.mcp, () => activeCall),
    "draft.reload": operation("review",{},() => editor.reload()),
    "draft.legacy": operation("review",{},() => editor.saveLegacy()),
    "draft.save": operation("review",{},() => editor.save()),
    "draft.recovery": operation("view",{},() => {
      if (!editor.getState().recoveryDetails) throw new Error("No recovery copy to review.");
      document.querySelector<HTMLElement>(".dsh-review .dsh-save")?.focus();
    }),
  };
  function inspect(command: Command) {
    const { revision,busy,dirty,recoveryDetails } = editor.getState();
    const basic = { action:"inspect",revision,busy,dirty,recovery:!!recoveryDetails };
    if (command.operation === "operations") {
      const entries = Object.entries(operations).flatMap(([operation,op]) => {
        if (operation.startsWith("mcp.") && !editor.mcp.active()) return [];
        const { mode,params } = op;
        if ((command.clipId && !params.clipId) || (command.trackId && !params.trackId && !params.clipId)) return [];
        let disabledReason: string | undefined;
        let minimumRemainingSeconds: number | undefined;
        if (busy || dirty || recoveryDetails) {
          if (busy || !(recoveryDetails ? operation === "draft.recovery" : ["draft.reload","draft.save"].includes(operation))) {
            disabledReason = "Resolve pending edits or a recovery choice in this workbench.";
          }
        } else if (command.clipId || command.trackId) {
          try { minimumRemainingSeconds = assertTargets(operation,{ clipId:command.clipId,trackId:command.trackId },op); }
          catch (e) { disabledReason = e instanceof Error ? e.message : "Unavailable target."; }
        }
        return [{ operation,mode,params,requiresRevision:true,...(disabledReason && {disabledReason}),
          ...(minimumRemainingSeconds && { minimumRemainingSeconds }) }];
      });
      return { ...basic,...page(entries,command) };
    }
    if (dirty || recoveryDetails || busy) return { ...basic, status:"resolve_pending_edits" };
    const p = store();
    switch(command.operation) {
      case "controls": return { ...basic,...page(controls.list(!!command.offset)
        .filter(item=>!command.clipId || item.clipId === command.clipId),command) };
      case "shortcuts": return { ...basic,...page(keyboardShortcuts.availableCommands().map(s =>
        ({ action:s.action, name:s.name, key:s.currentKey })),command) };
      case "history": return { ...basic,...page([
        ...p.actionHistory.getDisplayHistory().map(({entry,isCurrent}) =>
          ({ type:entry.action.type, timestamp:entry.timestamp, isCurrent })),
        ...p.clipUndoStack.map(e=>({ type:e.op, timestamp:e.timestamp, id:e.clipId })),
        ...p.templateUndoStack.map(e=>({ type:"template", timestamp:e.timestamp })),
      ].sort((a,b)=>b.timestamp-a.timestamp),command) };
      case "items": return { ...basic,...timelineItems(command) };
      case "media": return { ...basic,...page(p.project.mediaLibrary.items.map(({id,name,type,metadata,isPlaceholder,blob})=>({
        id,name,type,missing:!!isPlaceholder || !blob,duration:metadata.duration,width:metadata.width,height:metadata.height,
        hasAudio:metadata.hasAudio,hasVideo:metadata.hasVideo,channels:metadata.channels,frameRate:metadata.frameRate,
      })),command) };
      case "tracks": return { ...basic,...page(p.project.timeline.tracks.map(t=>({
        id:t.id,name:t.name,type:t.type,role:t.role,locked:t.locked,hidden:t.hidden,muted:t.muted,solo:t.solo,groupId:t.groupId,
        transitions:t.transitions.map(({id,type,duration,clipAId,clipBId,edge,params})=>({
          id,type,duration,clipAId,clipBId,edge,
          ...(typeof params?.audioFade === "boolean" && { audioFade:params.audioFade }),
          ...(Number.isFinite(params?.intensity) && { intensity:params.intensity }),
          ...(typeof params?.curve === "string" && ["linear","ease","ease-in","ease-out","ease-in-out"].includes(params.curve)
            && { curve:params.curve }),
        })),
      })),command) };
      case "markers": return { ...basic,...page(p.project.timeline.markers.map(({id,time,label,color})=>({id,time,label,color})),command) };
      default: {
        const project = p.project;
        const { backgroundFillMode, layoutBackgroundColor } = project.timeline;
        return { ...basic,...viewState(), settings:project.settings,canUndo:p.canUndo(),canRedo:p.canRedo(),
          backgroundFillMode:backgroundFillMode === "color" || backgroundFillMode === "blur" ? backgroundFillMode : "none",
          ...(backgroundFillMode === "color" && validCanvasColor(layoutBackgroundColor) && {layoutBackgroundColor}),
          markers:project.timeline.markers.slice(0,100).map(({id,time,label,color})=>({id,time,label,color})),
          tracks:project.timeline.tracks.slice(0,100).map(t=>({ id:t.id, name:t.name, type:t.type,
            locked:t.locked, hidden:t.hidden, muted:t.muted, solo:t.solo, groupId:t.groupId,
            transitions:t.transitions.slice(0,40).map(({id,type,duration})=>({id,type,duration})) })),
          textPresets:p.getAvailableAnimationPresets(), captionPresets:["classic","modern","cinematic","bold","minimal"],
          recipes:p.getEditingTemplates().map(({id,name})=>({id,name})),
        };
      }
    }
  }

  async function operate(command: Command, call: Call) {
    const name = command.operation!, params = command.params ?? {};
    const managesMcp = name.startsWith("mcp.");
    if (managesMcp && !editor.mcp.active()) throw new Error("Unknown operation. Inspect operations again.");
    if (!Object.hasOwn(operations,name)) throw new Error("Unknown operation. Inspect operations again.");
    const op = operations[name];
    checkParams(op.params,params);
    const revision = command.expectedRevision!;
    const current = () => {
      if (managesMcp && !editor.mcp.active()) throw new Error("The editing session has ended.");
      const state = editor.getState();
      const reviewing = state.captionReview && captionControls.get(state.captionReview)?.status !== "running";
      if (state.busy || (state.recoveryDetails && name !== "draft.recovery") || reviewing || useUIStore.getState().exportState.isExporting ||
          (state.dirty && !["draft.reload","draft.save"].includes(name)) || state.revision !== revision ||
          call.signal.aborted || Date.now() >= call.deadline) throw new Error("Draft changed or busy. Read again before editing.");
    };
    current();
    assertTargets(name,params,op);
    const before = serializeDraft(snapshot());
    const destructiveKey = name === "shortcut" && ["editing.cut","editing.delete","editing.rippleDelete"].includes(String(params.action));
    if ((op.mode === "review" && name !== "draft.legacy") || destructiveKey) {
      const targets = [params.clipId,params.trackId,params.transitionId,params.markerId,params.keyframeId,
        params.freezeId,params.effectId,params.applicationId,zh() && destructiveKey ? undefined : params.action].filter(Boolean);
      if (Array.isArray(params.ids)) targets.push(reviewMode(params.mode),...params.ids);
      const otherFiles = Array.isArray(params.additional) ? params.additional : [];
      for (const file of [params, ...otherFiles]) {
        if (!file?.mediaId) continue;
        const refs = store().project.timeline.tracks.flatMap(t=>t.clips.filter(c=>c.mediaId===file.mediaId));
        targets.push(store().getMediaItem(file.mediaId)?.name, file.mediaId, file.inputId, ...refs.map(c=>c.id));
      }
      if (!window.confirm([reviewTitle(name,params.action),...targets.filter(Boolean)].join("\n"))) throw new Error("User cancelled.");
    }
    if (!await call.isActive()) throw new Error("Request expired.");
    current();
    if (serializeDraft(snapshot()) !== before) throw new Error("Draft changed during review.");
    if (op.mode !== "control") controls.reset();
    const selfSaving = ["draft.reload","draft.save","draft.legacy"].includes(name);
    const run = async () => {
      activeCall = call;
      try {
        const result = await op.run(params);
        if (name === "effect.batch" || name === "color.copy") editor.markOperationChange();
        checkOutcome(result);
        return result;
      } finally {
        activeCall = undefined;
      }
    };
    const result = selfSaving || op.mode === "view" || op.mode === "control"
      ? await run() : (await editor.runOperation(run,revision,call)).result;
    if (op.mode === "control") await new Promise(resolve=>setTimeout(resolve,0));
    const changed = before !== serializeDraft(snapshot());
    if (op.mode === "view" && changed) throw new Error("Unexpected draft change. Review before saving.");
    if (op.mode === "control" && changed && editor.getState().revision === revision) await editor.commitOperation(revision,call);
    const state = editor.getState();
    if (state.dirty) throw new Error("Changes are not saved. Review the editor before retrying.");
    const status = name === "draft.recovery" ? "awaiting_user" : name === "draft.reload" ? "reloaded" :
      state.revision > revision ? "saved" :
      op.mode === "control" ? "dispatched" : op.mode === "view" ? "view" : "unchanged";
    return { action:"operate", operation:name, revision:state.revision, status, ...viewState(),
      ...(managesMcp && { mcp:editor.mcp.readback() }),
      ...(result && typeof result === "object" && "skipped" in result && typeof result.skipped === "number" ? {skipped:result.skipped} : {}),
      ...(result && typeof result === "object" && "captionCount" in result && typeof result.captionCount === "number" ? {captionCount:result.captionCount} : {}),
      ...(result && typeof result === "object" && "id" in result && typeof result.id === "string" ? {id:result.id} : {}) };
  }

  function dispatch(command: Command, call: Call) {
    switch(command.action) {
      case "inspect": return inspect(command);
      case "operate": return operate(command,call);
      case "auto_caption": return call.captionIntent ? jobs.execute(command,call) : editor.execute(command,call);
      case "caption_start": case "job": case "export": return jobs.execute(command,call);
      default: controls.reset(); return editor.execute(command,call);
    }
  }

  return {
    async execute(raw: unknown, call: Call) {
      const command = structuredClone(raw) as Command;
      validateRequest(command);
      if (!command.requireSelected) return dispatch(command, call);
      // Selection is a view change, so the draft revision alone cannot protect
      // a request about "this clip". Invalidate it even if the user switches back.
      const target = command.action === "operate" ? command.params?.clipId : command.clipId;
      const matches = () => {
        const selected = useUIStore.getState().selectedItems;
        return selected.length === 1 && selected[0].id === target;
      };
      const changed = new Error("Selection changed. Inspect the selection again before editing.");
      if (!matches()) throw changed;
      const guard = new AbortController();
      const signal = AbortSignal.any([call.signal, guard.signal]);
      const unsubscribe = useUIStore.subscribe(() => { if (!matches()) guard.abort(); });
      try {
        return await dispatch(command, { ...call, signal });
      } catch (error) {
        throw guard.signal.aborted ? changed : error;
      } finally {
        unsubscribe();
      }
    },
    dispose() { jobs.dispose(); controls.reset(); },
  };
}

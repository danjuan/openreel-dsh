import { toast } from "../../stores/notification-store";
import { useProjectStore, type ProjectState } from "../../stores/project-store";

export const CAPTION_FORMATS = ".srt,.vtt,text/srt,text/vtt,text/plain";

export async function importCaptionFile(
  input: HTMLInputElement, options?: Parameters<ProjectState["importSRT"]>[1],
) {
  const file = input.files?.[0];
  if (!file) return;
  input.value = "";
  const { actionExecutor, importSRT } = useProjectStore.getState();
  try {
    const content = await file.text();
    if (actionExecutor !== useProjectStore.getState().actionExecutor) return;
    const result = await importSRT(content, options);
    if (actionExecutor !== useProjectStore.getState().actionExecutor) return;
    if (!result.success) {
      toast.error("Caption import failed", result.errors[0] || "No valid captions found.");
    } else if (result.errors.length) {
      toast.warning(
        "Captions imported with warnings",
        `${result.errors.length} subtitle segment(s) were skipped.`,
      );
    } else {
      toast.success(
        "Captions imported",
        "Each cue is now an editable text clip on the Captions track.",
      );
    }
  } catch {
    toast.error("Caption import failed", "Could not read the selected subtitle file.");
  }
}

import { usesChinesePiEditorCopy as zh } from "../pi/editor-copy-runtime";

const label = (chinese: string, english: string) => zh() ? chinese : english;

const errors: Record<string, [string, string]> = {
  "caption-intranet": ["请先在字幕服务设置中配置内网地址。", "Configure an intranet caption service first."],
  "caption-locked": ["请先解锁片段和字幕轨道。", "Unlock the clip and caption tracks first."],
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

export function captionError(error: unknown) {
  if (error instanceof Error && Object.hasOwn(audioErrors, error.message)) {
    return { code: "caption-audio", message: label(audioErrors[error.message], error.message) };
  }
  const code = String((error as { code?: string })?.code).replace(/^openreel\//, "");
  if (Object.hasOwn(errors, code)) return { code, message: label(...errors[code]) };
  return { code: "caption-unavailable",
    message: label("云端字幕请求失败，请检查服务和编辑器连接。", "Caption request failed. Check the service and editor connection.") };
}

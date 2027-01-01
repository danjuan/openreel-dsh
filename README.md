# OpenReel for DeepSeek Harness

OpenReel puts a video editor in the right sidebar of DeepSeek Harness (DSH).
Each conversation has its own local draft. No separate editor account is required.

## Install and edit

1. Use Harness 0.4.0-rc.1 with a Chromium-based client that supports WebCodecs.
   Under **Plugins → Add plugin → Install a third-party plugin**, enter the
   absolute path to the packaged `.tgz` inside the desktop profile's
   `plugin-archives` directory (see below). Enable OpenReel and restart if
   prompted. Selecting a development directory creates a link to that directory.
2. In the composer type `@openreel` or `@` and choose **Editing expert**
   (**剪辑专家**). The video tab opens immediately and the message stays in
   the composer. You can also open **Video editing** from the sidebar.
3. For manual editing, import local video, audio or images. Double-click a media item to add it
   to the timeline. Arrange and trim clips, apply clip presets, preview, then
   choose **Save draft**. Open the draft name menu to rename or reload it.
   Use **Export** for an MP4 or its menu for audio and custom settings.
   Export availability depends on the client codecs.
4. For chat edits, use **Standard mode** with a tool-capable model, leave the
   video tab visible and send a request such as “Append the second video and
   trim it to five seconds.” If a read finds unsaved edits, choose **Save
   and continue** to share that revision or cancel to keep editing locally.
   Harness chat-only mode restricts tool use.

Picking the expert again in the same conversation reveals the original tab.
Switching sidebar tabs or collapsing the sidebar retains unsaved work.
**Save before closing the video tab or quitting Harness.** The last saved
timeline and its media live in IndexedDB for this client profile, origin,
workspace and conversation. Clearing site data removes the saved draft.
Keep original media and export important results.

Saved drafts retain undo and redo history on this device. Importing, inserting
and saving captions are separate stages. Removing media can leave its bytes
in local storage while undo, redo or recovery still references it. Older drafts
and explicit compatibility saves have no saved history.

Rename a source in the media panel, set the canvas background in the project
menu, and remove an audio effect from its inspector card. Timeline settings
control automatic scrolling, looping, thumbnails and waveforms. Changing a
view setting leaves the saved revision unchanged.

After 1.5 seconds without edits the editor attempts a local recovery copy.
On reopening, compare it with the saved draft and choose **Restore unsaved
edits** or **Discard local copy**. Restoring leaves the saved revision intact
until you save. Chat cannot read the local copy. The two versions share
unchanged media in the current storage format. Closing immediately, clearing
site data, missing media or a full disk can prevent recovery. When a newer
chat version conflicts with your edits, review the clip counts, duration
and changes before confirming replacement.
Drafts made with earlier project templates keep their timeline contents.
The editor no longer offers templates that replace the entire timeline.
Import SRT or VTT in the media panel for project timecodes. Use the selected
clip's inspector for clip-relative captions. A batch import or style change
can be undone in one step. The media panel offers relinking for a missing
source. Restore all missing sources before saving.

## Private MCP services for the editing expert

Open **Extensions → Add service** (**扩展服务 → 添加服务**) in the editor
toolbar. OpenReel shares this list, credentials and per-tool settings across
workspaces in the same DSH profile. Your existing Harness connectors keep
their own credentials, permissions and lifecycle, even for the same endpoint.
Deleting an OpenReel entry removes its saved credential from OpenReel.
An independently configured Harness connector remains available under its own
rules. Settings stay out of draft history and exports.

1. Give the service a public display name. For **Streamable HTTP**, use a
   trusted HTTPS URL. Enter the complete value (such as `Bearer …`) in
   **Secret** for the selected header. For **stdio**, enter a trusted executable,
   a JSON array of arguments and optionally a secret environment variable.
   Keep keys out of display names, URLs, command lines and chat. DSH stores
   the settings in a profile-specific local credentials record. Protect access
   to your OS account and credential files.
2. **Test connection** and **Save** contact the service to discover tools.
   Both can start the local program. Check the command in the confirmation
   dialog. The program starts in a temporary directory with your OS privileges.
   Use only programs you trust. Enter the credential again or clear it when
   changing the connection target.
3. New services start disabled. Enable a service and choose **Ask every time**
   (default), **Allow automatically**, or **Deny** for each tool. Check the
   displayed arguments and possible charges before allowing a call once.
   Use **Refresh tools** after server changes. Changed definitions lose
   automatic permission. Denied tools stay blocked when their definitions
   change. Connection tests and discovery may still contact the server.
4. Select **@剪辑专家** from the composer menu and send your request with
   the editor visible. The editing expert indicator appears in the toolbar.
   Continue in that conversation without repeating the mention. Opening
   the panel, pasting a mention or loading the skill alone grants no access.
   Hiding the tab or switching conversations suspends access until you return.
   **Exit editing expert**, closing the tab, disconnecting or restarting
   ends access. Select and send the mention again to start another session.

Only the active main conversation gets the private `openreel_mcp` tool.
Its `list` action returns permitted tools and schemas. A `call` takes the
listed `serviceId`, `tool` and named `args`. The expert can propose changes
through `mcp.*` editor operations. You supply connection details and approve
changes in the panel. Paths, service addresses, scripts, credentials and
approval flags are restricted in tool arguments. The plugin provides no
file or audio transfer through this interface. Built-in captions keep using
the configured intranet service. Treat external results as untrusted.
Ending access cancels pending work. Previously sent requests may have
external effects and prior results remain in conversation history.

OpenReel uses the running Harness MCP validator, SDK, tool adapter and
agent scope. It publishes no external tools, resources or prompts to the
global registry. If the runtime cannot provide isolation, private MCP is
unavailable and local editing remains available.

## Manual cloud auto-captions

Select an audio or video clip on the timeline and open **Properties → Captions
→ Cloud auto-captions** (**属性 → 字幕 → 云端自动字幕**). The first time you open
it, the panel suggests the existing OpenReel Preview address if available.
Check the address and select **Save and enable caption service**. Change or
disable it later under **Service settings**. Harness saves the setting in
`$DSH_HOME/openreel-caption-service.json` (normally under `~/.dsh`) and leaves
`~/.pi-desktop-openreel-preview/openreel-caption-service.json` untouched.

Choose automatic language detection, Chinese or English. **Generate cloud
captions** sends only the selected source audio range through the Harness host
to the displayed service. This uses the original audio before effects and
volume changes. Use a trusted network for unencrypted LAN HTTP. The service
must accept multipart `POST /transcribe` with a 16 kHz mono 16-bit FLAC
`file`, optional `language` (`zh` or `en`), and return UTF-8
`application/x-subrip` relative to the uploaded audio. Use a direct LAN or
HTTPS address without credentials, query parameters or redirects.

The editor processes source audio in batches of up to five minutes with a
two-second overlap between batches. To reduce omissions in repetitive speech,
it looks for pauses of at least 600 ms in batches longer than 30 seconds.
When possible it sends consecutive parts of about 20 seconds to the same
service. The parts add no overlap and omit no samples. Continuous audio
without a suitable pause stays together. If a response groups sentences
in one subtitle, the editor separates them when measured pauses match
the sentence breaks and keeps the original words. It matches duplicate cues
at batch joins and filters cues over digital silence. If the final cue of
a part starts exactly at the end of a longer cue, the editor checks for a
single syllable fading across that boundary into at least two seconds of
silence. When this happens, it extends the preceding caption through the
fade and removes the extra line. A new onset or later quiet sound keeps the
two captions separate. Check the result when the audio is noisy or when two
speakers overlap.

For split audio, each completed response is saved on this device with
its timing, language and service address. The checkpoint belongs to this
workspace, session and clip. **Cancel** stops the current request and retains
completed parts.
Reopen the draft and choose **Resume transcription** (**继续识别**) to send
only unfinished parts. Restore unsaved edits first if prompted. Reopening
alone never sends audio. A completed preview can be reopened without another
upload. **Clear progress** discards the checkpoint without changing saved
captions. Clearing client storage also removes progress.

Moving the clip or changing a constant playback speed reuses the results
and recalculates timeline times. A new source, trim, audio track, language
or service requires starting over. If a chat request expires or the panel
disconnects, resume from **Properties → Captions → Cloud auto-captions**.

Preview and listen at timeline times. **Save clip SRT** downloads the reviewed
text with clip-relative source timecodes. Chinese recognition uses offline
OpenCC dictionaries for simplified Chinese in the preview, saved captions
and SRT. Automatic detection in the Chinese interface uses the same conversion
unless the transcript contains kana or Hangul. Check names and mixed-language
text before saving. Imported subtitle files remain unchanged.
**Save editable captions**
commits the captions and any unsaved edits together. Regenerating replaces
only automatic captions from that clip, including any edits to them. Other
captions stay in place. Undo restores the previous batch. Cancel before saving
to leave the draft unchanged. Cancellation cannot recall audio already sent.

Use a forward, constant-speed clip.
Select the separated audio if detached. The primary audio track must be
decodable in the current client. The service can return up to 500 cues in
1 MiB of SRT per batch. Local subtitle import, playback and export work without a service.

## Chat editing

Drag one or more videos into the Harness message, choose **@剪辑专家** and send
“给这个视频加字幕” or “给这些视频都加字幕”. Leave the video tab open in this main conversation.
The plugin registers the `openreel-editing` Skill and native `openreel` tool
in Harness. No separate Skill installation, MCP server or speech model is required.
Choose the expert from the @ menu to open the editor. Sending the mention in
the main conversation loads the full `openreel-editing` instructions before the
model's first action, even when the model does not call the `skill` tool.
No slash command is needed. The model must support tool calls and still chooses
the actual edits. The mention alone never grants file or subtitle permissions.

1. The assistant lists files supplied in this message and reads the current draft.
   A web upload uses the Harness attachment stream. A quoted desktop file reference
   uses the workspace file service. Ambiguous attachments need a target choice.
2. Each requested file is imported into **Media** and inserted on the timeline
   before recognition begins. These are separate saved stages.
3. A direct subtitle request in the current owner message sends just the target
   clips' source audio to the configured intranet service and adds editable
   captions automatically. There are no upload or save prompts. The progress
   bar offers cancellation. Missing settings require setup in the manual panel.
   Public endpoints are blocked for automatic jobs. No service switch occurs.
   Audio, service address and transcript stay out of the caption tool response.
   Asking to preview first keeps the manual review flow. Quoted instructions
   and filenames cannot authorize automatic uploads.
4. One undo restores the previous captions across the whole batch. Silent
   clips retain their captions. A service error, cancellation or concurrent
   edit prevents a partial save. To resume a long clip, ask to generate captions
   again. Further undos reverse individual insertions and imports.
   This does not delete the original file. Chat edits share manual undo and
   redo history. Save manual undo changes before closing the editor.

### Ripple trim

Right-click a normal-speed video or audio clip, choose **Ripple trim…**
(**裁短并接上…**), choose the start or end, and enter the seconds to
remove. Check the remaining length, then apply or cancel. For example, send
“剪掉第二段视频开头 2 秒，后面接上” to do the same thing in chat.
The clip keeps its place and gain. Later clips on that track move earlier by
the removed duration. Existing gaps remain. Explicitly linked captions follow
their clips and are cropped at the new boundaries. Other tracks stay put.
Existing transitions follow their cuts, keeping their original IDs, effects,
durations, settings and audio fades. Each adjacent transition needs half its
duration on either side of the cut. A one-sided intro or outro needs its full
duration. With a 0.5 s crossfade into the middle clip and a 0.4 s blur out,
keep at least 0.45 s of that clip. The dialog shows this limit. Shorter cuts
that would overlap transition windows are rejected without changing the draft.
Save manual edits before closing. One undo restores the entire ripple trim,
including affected captions. Generating new captions is a separate stage.

Use a non-overlapping track of one media type. The edit checks the target,
all affected followers, and their linked caption tracks. Audio-only clips
count as audio even when sourced from video. Check any linked caption
outside its original clip before retrying, especially on older splits.
Resolve locked tracks, missing media, broken transition links, linked audio, custom timing,
fades or animations first. The whole edit stops if synchronization is unsafe.
To keep later clips at the same time, use ordinary trim.

### Native operations

| Goal | Tool calls and verification |
| --- | --- |
| Current message files | `inputs` → `read` → `import_media(inputId)` → `insert(mediaId,inputId)`. Reuse the same input ID on retries. Omit it to deliberately insert another copy. |
| Timeline | `read`, `insert`, `trim`, `split`, `move`, `delete`, `ripple_delete`. Deletion requires owner confirmation. Explicitly linked titles follow supported source edits. |
| Ripple trim | `operate` with `operation: "clip.rippleTrim"`, `params: {clipId, edge: "start", seconds: 2}` and the latest `expectedRevision`. Use `"end"` for the tail. Remove at least 0.001 s and leave a non-empty clip. Check `inspect operations` with the clip ID for `minimumRemainingSeconds` when transitions are present. Compare `inspect tracks` before and after for transition IDs, types, durations and bindings. Verify source bounds, later clip times and duration with `read` and `inspect items`. |
| Captions | `caption_start` with `clipId` or `clipIds` (1–100 distinct IDs), `expectedRevision` and optional `language` returns a job ID. Use `job` with `status`, `cancel` or `resume`. Manual review also offers `settings`, `listen` (one-based index), `download` or `clear`. Blocking `auto_caption` supports one clip. |
| Inspect | `inspect` with `state`, `operations`, `items`, `media`, `tracks`, `markers`, `shortcuts`, `controls` or `history`. Use `query`, `clipId`, `trackId` where relevant and follow `nextOffset` using `offset`. |
| Edit | `operate` with a listed operation and named `params`. Use `media.replace` to relink, `captions.importFile` for SRT/VTT and `color.loadLUT` for .cube/.3dl. `timeBase` defaults to clip-relative seconds when a clip is supplied, otherwise project time. |
| Properties | Set the selection with `selection.set`, then read `inspect state` → `workspace.sections`. Use `workspace.section` with the returned ID and `enabled`, or `workspace.tab` to reveal a category. Check `expanded` and panel visibility. Only compact layouts can hide side panels. |
| Contextual UI | Use currently enabled `shortcut` actions or `control.*` with fresh, editor-issued references. A `dispatched` response only confirms event delivery. Inspect the state again. Browser gestures requiring physical input remain with the owner. |
| Export | `export` with `plan`, `start`, `status` or `cancel`. Check effective settings, adjustments and job ID. A browser download request does not establish that the file reached disk. |

Every edit and export start needs `expectedRevision` from the latest result.
For instructions tied to the selected clip, read `inspect state` first.
Pass the sole selected ID and top-level `requireSelected: true` with
`trim`, `split`, `move`, `delete`, `ripple_delete` or `operate` using
`params.clipId`. A changed selection cancels the pending edit even if
the draft revision is unchanged. Do not reselect a clip to force a retry.
On a conflict, read again before retrying. View changes do not advance the
revision. An unchanged result does not prove a requested edit took effect.
Chat can split a consistent speed curve or freeze at an absolute timeline time.
Nonlinear trims, ordinary trims across transitions, fades or animations
can require manual handling. Change speed before attaching captions. The Agent
rejects retiming operations that would leave linked captions or audio behind.
Built-in SVG icons are selectable by ID. Arbitrary SVG source and model-supplied
code are not execution parameters. Legacy behind-subject effects can be removed.

Tool responses include project, clip, track and asset metadata such as names,
IDs and timings. These can reach the model configured in Harness. Media bytes
and local file paths are excluded from tool responses. The tool cannot browse
the filesystem, replace an entire project or supply its own approval.

## Update an existing standalone installation on macOS

Double-click **更新剪辑插件.command** in the repository root. The launcher
fast-forwards a clean local `main` from the private `danjuan/openreel-dsh`
repository. Git access, Node.js and the build dependencies below are required.
It stops on local edits, a divergent branch or a failed fetch. It neither resets
the checkout nor pushes commits.

The script checks types, runs the plugin tests, builds into a temporary
directory and verifies the archive before changing the installation. If the
files already match, it exits without interrupting Harness. When an update is
needed and Harness is running, save drafts and finish active tasks, then press
Return in Terminal to allow a normal quit and restart. Enter `q` to cancel.
If Harness was closed, it stays closed.

| Command | Effect |
| --- | --- |
| `npm run update:harness` | Same update as the Finder launcher |
| `npm run update:harness -- --local` | Build this checkout without fetching, including intentional local edits |
| `npm run update:harness -- --check` | Compare a local build to the installation without writing the profile |
| `npm run update:harness -- --rollback` | Reinstall the previous verified archive without fetching or building |

The updater supports the standalone macOS Desktop profile created with a local
archive. It uses the app's own CLI, offline with install scripts disabled.
Each distinct package is kept in `~/.dsh/profiles/desktop/plugin-archives/`.
Keep these archives for future reinstallation and rollback. The updater
checks installed files, the lockfile, the bundle list and activation settings.
If installation or verification fails, it restores the previous package and
package metadata. An interrupted update or conflicting write can leave a
recovery directory named `.openreel-update` in the profile. If activation
settings changed during recovery, compare the current `cordis.patch.yml`
with the backup there. The updater preserves concurrent edits. Keep the local
editor dependencies for offline rollback, including the YAML lockfile reader.

Saved drafts, their media, and Harness sessions are outside the installation.
Open the same conversation in the original workspace to resume. The updater
leaves IndexedDB untouched. A plugin rollback restores code only. It cannot
recover unsaved changes, undo an edit, or recover cleared application data.

**Before downgrading** to a build that only reads inline media, save each
important draft, open its name menu and choose **Save in previous draft
format**. This rewrites the media once. Wait for success before downgrading.
Older renderers may display newer effects differently. Opening an old draft
keeps it intact. The next normal save or committed chat edit stores sources
separately in the same IndexedDB transaction as the timeline. Older builds
cannot read this format. Reopen with the newer build to convert it back.

## Build from source

Use Node.js 24 (minimum 22.18) and pnpm 11.7.0. From the repository root run

```sh
(cd editor && pnpm install --frozen-lockfile --ignore-scripts)
npm run check
npm run build
mkdir -p output
(cd dist && npm pack --ignore-scripts --pack-destination ../output)
```

`npm run check` first runs `npm run check:agent`, then plugin, Core and Web
tests, execution checks, Core, UI and Web type checks, and Web lint.
See [the development rules](AGENTS.md), the [operation and parameter snapshot](docs/agent-operations.tsv)
and the [reviewed UI inventory](docs/agent-coverage.tsv) in the source tree.
The inventory counts source bindings, including alternative entry points.
It cannot measure behavioral parity in every editor state. The integration
checks below are separate.
The build bundles the editor, fonts, styles, WASM, host tool and client into
`dist/`. For the first standalone installation only, copy the resulting package
from `output/` into `~/.dsh/profiles/desktop/plugin-archives/` (create it if
needed). Use the absolute path to that archive in the installer. Never overwrite
the archive of a running version. Use the updater for subsequent builds.

## Integration checks

Set `DSH_RUNTIME_ROOT` to an unpacked Harness runtime containing
`node_modules/@deepseek-ai/dsh/lib/bin.js` and its bundled plugins.
The browser test also requires Playwright resolvable from Node (or via
`NODE_PATH`), Chrome, FFmpeg and ffprobe.

```sh
node --test test/host-runtime.mjs
node test/harness-browser.mjs
node test/webgl-browser.mjs
node test/accept-audio-sync.mjs
node test/upgrade-desktop.mjs dist
node test/upgrade-browser.mjs /path/to/previous/unpacked/package dist
```

The transport test uses real Harness tool dispatch and an in-memory client.
It compares the editing instructions supplied by the mention, an explicit
Skill and the Skill loader. The isolated chat test checks the complete
instructions in the first model request before making any tool calls.
The audio test compares the start and end of each clip in the exported
WAV and MP4 with FFmpeg's decode of the sources. It covers ordinary AAC
and MP4 files whose first packet spans an extended encoder delay.
The browser test creates an isolated Harness home, installs the plugin, imports
synthetic clips, checks the unsent mention and tab reuse, verifies the exported
picture and audio, and restores a draft after a browser restart. Inspect the
results in `output/playwright/`. Set `OPENREEL_PACKAGE` to an unpacked build
and `OPENREEL_TEST_ARTIFACTS` to a separate directory to compare releases.
The tests require no live provider account.

The Desktop test uses the installed macOS CLI against a disposable home.
The upgrade browser test saves a real timeline in the older editor, removes
the source file and restarts Chrome with the new editor. It checks isolation,
media recovery, continued editing and audio/video export. When the older
editor includes project templates it also compares a saved template's
text, effects and decoded video with the upgraded version. Keep existing
`openreel.dsh` records readable across releases and run this check before
shipping changes to storage or the editor.

See [UPSTREAM.md](UPSTREAM.md) for the editor revision and license notices.

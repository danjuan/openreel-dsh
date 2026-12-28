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
3. Import local video, audio or images. Double-click a media item to add it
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

## Cloud auto-captions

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

The editor sends up to five minutes of source audio at a time. Longer clips
are processed sequentially, with a two-second overlap and cuts near pauses
where possible. The editor uses the overlap to match repeated dialogue,
filters lines over digital silence and combines the results. Review the joins
if the service transcribed a phrase differently in each batch.

Each completed batch is saved on this device with the cut points, language
and service address. The checkpoint belongs to this workspace, session and
clip. **Cancel** stops the current request and retains completed batches.
Reopen the draft and choose **Resume transcription** (**继续识别**) to send
only unfinished batches. Restore unsaved edits first if prompted. Reopening
alone never sends audio. A completed preview can be reopened without another
upload. **Clear progress** discards the checkpoint without changing saved
captions. Clearing client storage also removes progress.

Moving the clip or changing a constant playback speed reuses the results
and recalculates timeline times. A new source, trim, audio track, language
or service requires starting over. If a chat request expires or the panel
disconnects, resume from **Properties → Captions → Cloud auto-captions**.

Preview and listen at timeline times. **Save clip SRT** downloads the original
single response or the merged SRT with clip-relative source timecodes.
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

The native `openreel` tool reads a saved timeline and applies one edit per
revision. Insert, trim, split and move apply directly. Delete and ripple delete
require a click in the editor. Ripple delete closes a gap on the same track.
Ask the editing expert to caption a clip with `auto_caption`. The editor asks
you to start the upload and review the result before saving. Chat receives
the revision and caption count. The service address, audio and transcript
are excluded from the tool result.
The plugin rejects stale revisions, conflicts, locked tracks and unsupported
linked edits. Chat can split a consistent speed curve or freeze at an absolute
timeline time. Use the editor to trim a retimed clip or split clips with
dependent transitions, fades or animation. Audio separated from a clip stays linked for moves
until you explicitly unlink it. Chat edits share manual undo and redo history.
Save after undoing a chat edit to keep the restored timeline across restarts.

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

`npm run check` runs plugin, Core and Web tests, checks types in Core, UI and
Web and lints the Web source. The integration checks below are separate.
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
node test/upgrade-desktop.mjs dist
node test/upgrade-browser.mjs /path/to/previous/unpacked/package dist
```

The transport test uses real Harness tool dispatch and an in-memory client.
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

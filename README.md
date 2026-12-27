# OpenReel for DeepSeek Harness

OpenReel puts a video editor in the right sidebar of DeepSeek Harness (DSH).
The editor runs inside Harness and works independently of Mailang Studio.
This release starts a new project per conversation. It does not import existing
Mailang projects.

## Install and edit

1. Use Harness 0.4.0-rc.1 with a Chromium-based client that supports WebCodecs.
   Under **Plugins → Add plugin → Install a third-party plugin**, enter the
   absolute path to the built **dist** directory. Enable OpenReel and restart
   Harness if prompted. The source repository root is a development workspace.
2. In the composer type `@openreel` or `@` and choose **Editing expert**
   (**剪辑专家**). The video tab opens immediately and the message stays in
   the composer. You can also open **Video editing** from the sidebar.
3. Import local video, audio or images. Double-click a media item to add it
   to the timeline. Arrange and trim clips, preview, then choose **Save draft**.
   Use **Export** for an MP4. Export availability depends on the client codecs.
4. For chat edits, use **Standard mode** with a tool-capable model, leave the
   video tab visible and send a request such as “Append the second video and
   trim it to five seconds.” Save manual changes before making a request.
   Harness chat-only mode restricts tool use.

Picking the expert again in the same conversation reveals the original tab.
Switching sidebar tabs or collapsing the sidebar retains unsaved work.
**Save before closing the video tab or quitting Harness.** The last saved
timeline and its media live in IndexedDB for this client profile, origin,
workspace and conversation. Clearing site data removes the saved draft.
Keep original media and export important results.

## Chat editing

The native `openreel` tool reads a saved timeline and applies one edit per
revision. Insert, trim, split and move apply directly. Delete and ripple delete
require a click in the editor. Ripple delete closes a gap on the same track.
The plugin rejects stale revisions, conflicts, locked tracks and unsupported
linked or retimed edits. Use the manual controls for complex edits.

Tool responses include project, clip, track and asset metadata such as names,
IDs and timings. These can reach the model configured in Harness. Media bytes
and local file paths are excluded from tool responses. The tool cannot browse
the filesystem, replace an entire project or supply its own approval.

## Build from source

Use Node.js 24 (minimum 22.18) and pnpm 11.7.0. From the repository root run

```sh
(cd editor && pnpm install --frozen-lockfile --ignore-scripts)
npm run typecheck
npm test
npm run build
mkdir -p output
(cd dist && npm pack --ignore-scripts --pack-destination ../output)
```

The build bundles the editor, fonts, styles, WASM, host tool and client into
`dist/`. To use the archive elsewhere, extract it and select the resulting
`package/` directory in the Harness plugin installer.

## Integration checks

Set `DSH_RUNTIME_ROOT` to an unpacked Harness runtime containing
`node_modules/@deepseek-ai/dsh/lib/bin.js` and its bundled plugins.
The browser test also requires Playwright resolvable from Node (or via
`NODE_PATH`), Chrome, FFmpeg and ffprobe.

```sh
node --test test/host-runtime.mjs
node test/harness-browser.mjs
```

The transport test uses real Harness tool dispatch and an in-memory client.
The browser test creates an isolated Harness home, installs the plugin, imports
synthetic clips, checks the unsent mention and tab reuse, verifies the exported
picture and audio, and restores a draft after a browser restart. Inspect the
results in `output/playwright/`. The tests require no live provider account.

See [UPSTREAM.md](UPSTREAM.md) for the editor revision and license notices.

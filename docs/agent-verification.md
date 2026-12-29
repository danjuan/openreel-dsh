# OpenReel 在 DeepSeek Harness 中的 Agent 验收

## 0.1.8 · 裁短并接上时保留转场

基于 `c7febb6`，DSH Runtime `0.4.0-rc.1`。[插件归档](../output/agent-build/dsh-plugin-openreel-0.1.8-50eaf981d3b7c975.tgz)共 12 个文件，2,687,787 字节，SHA-256 为 `50eaf981d3b7c975d73b3dd46ee4b48203c534ab56e7ee4d6079e6b4919aefa9`。[包校验](../output/acceptance/package-proof.json)核对 `dist`、归档及解包目录。只使用合成素材和临时草稿。

### 用户说“把第二段结尾裁掉 2 秒，后面接上，保留原来的转场”

[隔离 DSH Web 真实聊天](../output/acceptance/final/live-three/results.json)先在三段合成视频间添加 0.5 秒交叉淡化和 0.4 秒模糊叠化。重开 v12，通过聊天裁尾并接上，[v13](../output/acceptance/final/live-three/05-transition-trim.png) 中第二段短了 2 秒，第三段提前了 2 秒。重开后核对两个转场的标识、绑定、类型、时长及全部已保存参数。聊天撤销一次恢复原位置和时长，v14 仍保留两个转场。

[打包后的 Chrome 对照](../output/acceptance/final/ripple-transitions/results.json)另用三段各 5 秒的红、绿、蓝视频。中段裁头 2 秒，前一处交叉淡化仍在第 5 秒，后一处模糊叠化从第 10 秒移到第 8 秒。线性曲线、模糊强度 1.25 和音频淡化保留。核对时间线按钮、绑定字幕和重开后的撤销、重做。

- 手动与 Agent 在 4.6、5、5.4、7.6、8、8.4、10 秒的预览画布完整哈希相同。用颜色和白线锐度区分两种效果，检查旧切点已回到纯蓝画面。
- [手动 MP4](../output/acceptance/final/ripple-transitions/manual.mp4) 与 [Agent MP4](../output/acceptance/final/ripple-transitions/agent.mp4) 均为 13 秒、390 帧。完整解码视频与 PCM 分别一致，5 秒、8 秒处有音频淡化，10 秒处没有残留淡化。
- [裁剪规则](../src/edits/index.js)按相邻转场各占一半、单侧入场或出场占完整时长计算。此例中段最短为 0.25 + 0.20 = 0.45 秒。手动弹窗和 Agent 都能查到限制。试裁 4.7 秒或取消均未改变草稿。[边界测试](../editor/apps/web/src/dsh/agent-acceptance.test.tsx)另查剩余 0.45 秒能保存，0.449 秒被拒绝，转场自定义字段原样保存，读取时只展示允许的参数。

[裁尾对照](../output/acceptance/final/ripple-tail/results.json)把中段最后 2 秒设为红色。独立解码确认源片第 89 帧为绿、第 90 帧为红（从 0 计数）。裁掉红色部分后，两种操作各从 7.55、8.01 秒以 0.25 倍速播放，采到 14、7 个不同的颜色值。检查每个观测画面的红色通道都为 0，且看到了转场后半段的绿蓝混合及其后的蓝色。另查[手动导出](../output/acceptance/final/ripple-tail/manual.mp4)与 [Agent 导出](../output/acceptance/final/ripple-tail/agent.mp4)第 234–246 帧固定位置均无红色闪回，整段 390 帧和 PCM 各自一致。

### 用户说“剪掉第二段开头 2 秒，后面接上”

主会话读取当前草稿和目标，调用 `operate` 的 `clip.rippleTrim`，在 `params` 中提供 `clipId`、`edge: "start"`、`seconds: 2`，并在顶层提供最新 `expectedRevision`。裁尾选择 `"end"`。手动从片段右键菜单打开[裁短并接上](../output/acceptance/final/timeline/ripple-dialog.png)。两条路径共用[变更计算](../src/edits/index.js)和[历史提交](../editor/apps/web/src/dsh/ripple-trim.ts)。明确要求“后面不动”时仍用普通裁剪。

| 隔离 Chrome 中的三段素材 | 裁剪前 | 裁剪后 |
| --- | --- | --- |
| 第一段 | 时间线 0–5 秒 | 位置、内容不变 |
| 第二段 | 时间线 5–10 秒，原片 3–8 秒，手动音量 63% | 时间线 5–8 秒，原片 5–8 秒，音量 63% |
| 第三段 | 时间线 10–15 秒 | 提前到 8–13 秒，原片区间不变 |
| 绑定字幕 | 5.5–6 秒、6.5–8 秒、11–13 秒 | 第一条随裁掉的内容移除，另两条为 5–6 秒和 9–11 秒 |

- [时间线对照](../output/acceptance/final/timeline/timeline.json)从同一草稿执行手动和 Agent 操作。取消不写入，保存只增加一个版本。重开后一次撤销恢复 15 秒，重做恢复 13 秒。预览检查 4.8、5.2、7.8、8.2 秒切点两侧的实际画面。
- [手动导出](../output/acceptance/final/timeline/ripple-manual.mp4)与 [Agent 导出](../output/acceptance/final/timeline/ripple-agent.mp4)各 390 帧。对每帧检查画面颜色和字幕出现区间，再核对整段视频和音频的[解码结果](../output/acceptance/decoded-streams.json)。用合成音频分窗测量中段和末段音量。
- [真实模型三视频聊天](../output/acceptance/final/live-three/results.json)另用三个有对白的附件。重开 v8 后发指令，v9 保存第二段入点后移 2 秒、第三段提前 2 秒的[实际草稿](../output/acceptance/final/live-three/04-ripple.png)。重开后通过聊天撤销到 v10，核对原位置、时长、素材和片段。13 秒的固定样例通过浏览器调用打包后的 Agent 接口，聊天样例独立验收。

### 保护手动修改和关联字幕

- [选区和取消](../editor/apps/web/src/dsh/agent-acceptance.test.tsx)覆盖 `requireSelected`、错误目标、异步等待中换选再选回、旧版本重试和保存取消。[手动弹窗](../editor/apps/web/src/dsh/agent-timeline-parity.test.tsx)覆盖中英文、非法范围、裁头裁尾、取消和并发手改。选区限定操作仅接受唯一选中的目标，按 ID 指定的操作可以作用于未选中的片段。[同名素材测试](../test/edits.test.mjs)中，普通裁剪按时间线找到第二段并使用原片入点，后续片段和字幕保持原位。
- [预检](../test/edits.test.mjs)要求同轨为单一类型的普通媒体。目标与后续片段必须等速，保留原有间隙和独立轨道。锁轨、重叠、关联音频、变速、转场绑定断裂或转场区间重叠等情形会中止。解除关联的纯音频按音频识别。禁止借裁短删除整段。
- 带字幕片段从右键或 Agent 分割时，跨切点字幕拆成两条，右侧字幕重新绑定。Chrome 在第 7 秒分割并重开，对照左右两段的字幕归属和一次撤销。对旧稿中已超出来源片段的关联字幕，裁短前停止并提示检查，避免误删。
- [60 秒中断恢复](../output/acceptance/final/ripple-resume/results.json)用 Chrome、实际音频提取和模拟识别。第二次请求失败后，关闭并重开。只改变片段位置时，续传原声 20–40 和 40–60 秒。裁掉开头 2 秒后，重新要求加字幕才从原声第 2 秒开始。逐段解码 FLAC 对照 PCM，字幕均落在 8–10、28–30、48–50 秒。先撤销字幕再撤销剪辑，随后重做两次。每次重开核对版本与内容，均无额外传输。

### 验收范围

| 证据 | 结果与边界 |
| --- | --- |
| [完整检查](../output/acceptance/check-summary.log) | `npm run check` 通过 2,184 项，含 Node 71、Core 1,140、Web 973。类型检查和 Web ESLint 通过。jsdom 跳过的 23 项在 [Chrome](../output/acceptance/ore-webgl.log) 另行运行，54 项通过，含 WebGL2 23 项 |
| [执行记录](../output/acceptance/operations/summary.json) | 402 项 Vitest、48 项 Node 定向复核，含 31 个快捷键。153 个具名操作、15 个顶层动作均执行。定向用例与完整检查存在重叠 |
| [界面清单](agent-coverage.tsv)及[参数清单](agent-operations.tsv) | 1,143 条静态绑定用于检测接线变化。多个入口可以共用一个操作，未逐一验证全部参数和条件组合 |
| [实际对照](agent-acceptance.tsv) | 153 个具名操作均有独立对照。144 项触发 React 控件、键盘或 Chrome 界面，9 项调用已有处理函数。顶层动作 11 项有手动对照，`inputs`、`read`、`inspect`、`operate` 4 项只验证结果 |
| [浏览器](../output/acceptance/final/inspector/comparison.json) | 属性面板 38 组在同一播放器区域逐像素一致。时间线与画布 13 个场景通过。[中英界面](../output/acceptance/manual-50eaf981d3b7c975d73b3dd46ee4b48203c534ab56e7ee4d6079e6b4919aefa9/results.json)在两种宽度核对 6 组控件 |
| [升级](../output/acceptance/upgrade.log)和[导出](../output/acceptance/final/audio-sync/results.json) | 旧稿升级、重开、兼容另存和恢复通过。对照 3 秒、7 秒和三组 13 秒用例的整段导出。普通和首包异常的 AAC 另与原片逐段对照，共 5 段、30 个音频窗口 |
| [回环模型](../output/acceptance/harness.log) | 在隔离 Harness 检查菜单提及后的首个模型请求只注入一次完整 Skill，另查重复导入、过期版本、手动审核、失败恢复、取消、批量撤销和重做 |
| 真实模型与内网字幕 | Web [单片段](../output/acceptance/final/live/results.json)、[双片段](../output/acceptance/final/live-batch/results.json)、[三片段](../output/acceptance/final/live-three/results.json)分别写入 3、6、9 条字幕。每组发送和保存弹窗均为 0。多段先上轨再一次写入，重开后撤销字幕保留素材和片段 |
| [隔离桌面](../output/acceptance/final/desktop-live/results.json) | 脚本模型驱动真实桌面，内网服务识别合成素材。核对聊天拖放、素材库缩略图、上轨和 3 条可编辑字幕，确认窗口为 0。桌面和 Web 均核对日常凭据文件的修改时间未变 |

仅对照处理函数的 9 项为 `audio.unlink`、`effect.copy`、`effect.paste`、`overlay.remove`、`overlay.split`、`overlay.timing`、`overlay.trim`、`preview.rate`、`preview.stop`。详见[严格检查](../output/acceptance/parity.json)和[真实链路核验日志](../output/acceptance/parity.log)。

### 内网字幕与测试隔离

[中英文短音频](../output/acceptance/speech/results.json)覆盖指定语言和自动识别。直接调用服务的中文结果为繁体，和简体参考有 11/27 个字形差异，与繁体参考完全匹配。英文结果与参考文本一致。另用三组合成的 320 秒普通话音频，在隔离浏览器中使用插件生产客户端和真实内网服务。长片夹具替代外层聊天通信。每轮解码请求并比对原始 PCM，核对已保存字幕、重开、撤销及重做。下表每行各轮复用相同素材，逐句覆盖不代表逐字准确。

| 测试素材 | 独立运行记录 | 每轮逐句覆盖 | 每轮文字编辑距离 |
| --- | --- | --- | --- |
| 不同对白 | [审核](../output/acceptance/final/long-varied/results.json)、[自动](../output/acceptance/final/long-varied-automatic/results.json) | 32/32 | 8/348 |
| 固定节奏 | [审核](../output/acceptance/final/long/results.json)、[自动](../output/acceptance/final/long-automatic/results.json)、[自动检测语言](../output/acceptance/final/long-automatic-detect/results.json) | 96/96 | 6/864 |
| 不规则停顿 | [审核](../output/acceptance/final/long-irregular/results.json)、[自动](../output/acceptance/final/long-irregular-automatic/results.json)、[自动检测语言](../output/acceptance/final/long-irregular-automatic-detect/results.json) | 96/96 | 2/864 |

首轮在变色素材上复现了裁尾后的[红帧闪回](../output/transition-debug/held/play-black/results.json)。原生播放器把切点前 2 微秒的请求取到了下一帧。改用按帧时间戳合成后，从转场后半段起播仍会漏掉几帧。最终包预先解码两侧画面后再启动时钟。[原速复测](../output/transition-debug/held/warm/play-normal/results.json)从第 6.65、7.55、8.01 秒起播，分别记录 14、14、7 个不同的采样值，红色通道始终为 0。前两份候选包及其未完成、超时或失败的用例均不计入最终通过数。

最终包首次验收中，位置微调的两次保存都为 X = 1、Y = 0。Agent 截图仍显示文件名占位画面，[首次对照](../output/acceptance-50eaf981d3b7c975/final/inspector/comparison.json)有 181,545 个像素不同，未计为通过。[属性测试](../test/accept-inspector.mjs)增加了手动与 Agent 两侧的解码检查，要求紫色素材连续两帧可见。使用相同归档独立重跑全部 38 组并校验客户端哈希，保留 574 × 323 的原始对比区域和选区手柄。

0.1.7 的[插件归档](../output/agent-build/dsh-plugin-openreel-0.1.7-46f069f3eecd765a.tgz)与[验收记录](../output/acceptance-46f069f3eecd765a-verified/parity.json)单独保留，供回滚和版本对照。本次所有计入验收的浏览器与聊天结果均来自同一 0.1.8 归档。

## 复跑 0.1.8

准备 Node、Chrome、Playwright、FFmpeg、ffprobe、macOS Harness CLI 及解包的 `DSH_RUNTIME_ROOT`。`OPENREEL_PACKAGE` 指向验收包解开的 package 目录，`ARCHIVE` 和 `PREVIOUS_PLUGIN` 分别指向归档和只读旧插件目录。检查失败时先保留日志，修复后再重跑。

```sh
npm run check
npm run accept:operations
npm run accept:package -- "$ARCHIVE" "$PREVIOUS_PLUGIN"
npm run check:parity
```

以下命令产生真实模型或内网请求。只在已授权环境下使用合成素材执行。最后一行只核对已有证据。

```sh
export OPENREEL_ACCEPT_DIR="$PWD/output/acceptance/final"
node test/accept-speech.mjs --live
node test/accept-long.mjs --live --varied
node test/accept-long.mjs --live --varied --automatic
node test/accept-long.mjs --live
node test/accept-long.mjs --live --automatic
node test/accept-long.mjs --live --irregular
node test/accept-long.mjs --live --irregular --automatic
node test/accept-long.mjs --live --automatic --detect
node test/accept-long.mjs --live --irregular --automatic --detect
node test/accept-live.mjs --live
node test/accept-live.mjs --live --batch
node test/accept-live.mjs --live --three
node test/accept-desktop.mjs --live
npm run check:parity -- --live
```

多轮测试每轮用独立的 `OPENREEL_ACCEPT_DIR`。如需旧版对照，单独将 `OPENREEL_PACKAGE` 指向 0.1.5 的解包目录并运行 `node test/accept-long.mjs --live --baseline`。旧包断言恰好两次上传，保留相同的逐句核验和失败记录。严格检查拒绝旧包及带 `--baseline` 的结果。

验收包、截图、视频和运行日志留在本机的 `output/`，未纳入 Git。逐项入口与参数、验收矩阵及本记录保存在 `docs/`。

## 0.1.6 历史验收

下列记录对应基线 `bd7014c` 到 `4da28b3` 的变更。上一版包的[归档校验](../output/acceptance-20774308d7d124ed/package-proof.json)和 12 轮长音频结果单独保留，不计入 0.1.8 的测试次数。

**在 Harness 直接要求加字幕时，单视频、双视频、三视频实测均无发送或保存弹窗。多段字幕一次写入，重开后可一次撤销。** 152 个具名操作均有执行记录和独立手动对照。其中 143 项对照真实 React 控件、键盘或 Chrome 操作，9 项对照编辑器已有的处理函数。15 个顶层动作均实际执行。验收仅使用合成素材与隔离草稿。

[上一版逐项矩阵](../output/acceptance-20774308d7d124ed/parity.tsv) · [严格检查](../output/acceptance-20774308d7d124ed/parity.json) · [含真实服务的核验日志](../output/acceptance-20774308d7d124ed/parity.log) · [本地验收包](../output/agent-build/dsh-plugin-openreel-0.1.6-20774308d7d124ed.tgz)

### 用户路径实测

#### @剪辑专家 与 Skill

从主会话的 @ 菜单选择剪辑专家时，编辑器打开并保留未发送的消息。发送后，插件在 DSH 的 `agent/pre-step` 阶段提供完整的 `openreel-editing` 指令。模型仍负责根据目标选择原生工具和参数。单纯提及、历史消息、引用示例和文件名不会授予自动上传或保存权限。

- [宿主测试](../test/host-runtime.mjs)把插件提及、显式 `/openreel-editing` 和原生 `skill` 工具载入的内容逐项比较。并用两种入口时只加载一次，卸载后不再注入。另有[宿主单测](../test/host.test.mjs)覆盖同名 Skill、示例与指令混排、子会话、非所有者、取消及引用。带附件的预览请求仍须手动授权。
- [隔离 Web 测试](../output/acceptance-20774308d7d124ed/harness.log)在时间线操作、单片段和批量字幕三次请求中，检查模型收到的首个请求包含且只包含一份本轮完整指令。回环模型直接请求编辑工具，不先调用 `skill`。测试只保留断言结果。
- [隔离桌面测试](../output/acceptance-20774308d7d124ed/final/desktop-live/results.json)同样检查首个请求，随后核对已保存的素材、片段和字幕。真实模型测试单独核查实际草稿和确认窗口，未记录模型请求全文。

使用已配置的内网字幕服务。自动模式只发送目标片段的原始音频，拒绝公网地址。未配置时任务会报告需要设置。用户手动打开面板或要求先预览时，仍可以试听、下载 SRT 和确认保存。插件从当前主会话用户消息判断是否直接要求加字幕，工具参数不能授予自动发送权限。未识别的表述可能回到手动审核。

#### macOS 桌面版

在单独的 Harness 桌面实例里，自动化向实际聊天框发送系统文件拖放事件，选择 **@剪辑专家** 后发送加字幕指令。文件名为 `桌面 拖放.mp4`，使用合成普通话和纯色画面。桌面测试由回环脚本模型按工具实际返回的 ID 逐步调用，语音识别使用已配置的内网服务。没有直接向编辑器注入素材或字幕。

- 草稿 v2 有 1 项素材和 1 个片段，字幕为 0。重复插入同一附件未生成副本。持续监测编辑器 DOM，发送和保存期间出现的字幕弹窗均为 0。
- 自动保存后，在本地数据库里查到 v3 有 3 条绑定原片段的可编辑字幕。简体文本的 27 个字与固定参考一致。窄屏将素材库收在「素材」按钮内。展开后实际找到 1 张同名视频缩略图，核对其素材 ID 与时间线片段的引用一致。
- 这是在实际桌面应用内执行的自动化拖放。未模拟 Finder 的物理鼠标操作。桌面脚本模型和 Web 真实模型两条链路分别验证。

[拖放](../output/acceptance-20774308d7d124ed/final/desktop-live/desktop.png) · [已上轨](../output/acceptance-20774308d7d124ed/final/desktop-live/desktop-inserted.png) · [素材库](../output/acceptance-20774308d7d124ed/final/desktop-live/desktop-library.png) · [保存后的时间线](../output/acceptance-20774308d7d124ed/final/desktop-live/desktop-saved.png) · [桌面记录](../output/acceptance-20774308d7d124ed/final/desktop-live/results.json)

#### Harness Web 主会话

在隔离浏览器中使用桌面配置选中的真实模型和原有内网服务。依靠插件内置的 `openreel-editing` Skill 和原生 `openreel` 工具完成，无需额外 MCP 或本地识别模型。把合成视频拖入聊天，选中 **@剪辑专家**，发送“给这个视频加字幕”。

| 版本 | 根据实际草稿和界面核对的结果 |
| --- | --- |
| 0 → 1 | 空项目新增 1 项素材，尚未上轨 |
| 1 → 2 | 同一素材新增 1 个片段，长度约 9.73 秒，自动识别 |
| 2 → 3 | 上轨后查到自动写入的 3 条字幕，弹窗 0 次。简体参考 27 字完全一致 |
| 3 → 4 | 关闭并重新启动浏览器后，项目与保存时一致。聊天指令裁去开头 1 秒，时长变成 约 8.73 秒，3 条字幕随片段同步裁剪 |
| 4 → 5 | 聊天撤销裁剪，片段来源、长度、字幕内容及时间恢复 |

[聊天记录](../output/acceptance-20774308d7d124ed/final/live/results.json) · [上轨](../output/acceptance-20774308d7d124ed/final/live/01-inserted.png) · [保存](../output/acceptance-20774308d7d124ed/final/live/03-saved.png) · [裁剪](../output/acceptance-20774308d7d124ed/final/live/04-trimmed.png)

#### 多段视频一次撤销

| 同一条消息 | 入库与上轨 | 一次提交 | 重开后执行一次撤销 |
| --- | --- | --- | --- |
| [双视频「给这两个视频都加字幕」](../output/acceptance-20774308d7d124ed/final/live-batch/results.json) | v4，2 项素材、2 个片段 | v5，6 条字幕，每段 3 条 | v6，字幕 0 条，保留 2 项素材、2 个片段 |
| [三视频「添加字幕」](../output/acceptance-20774308d7d124ed/final/live-three/results.json) | v6，3 项素材、3 个片段 | v7，9 条字幕，每段 3 条 | v8，字幕 0 条，保留 3 项素材、3 个片段 |

两组均用真实模型。每段对白排列不同，逐段核对顺序、简体参考、片段归属和时间区间。识别和保存全程检测到 0 个字幕确认窗口。另用回环服务验证批量重做，手动预览时同一检测器成功捕获弹窗。

[三段上轨](../output/acceptance-20774308d7d124ed/final/live-three/01-inserted.png) · [写入字幕](../output/acceptance-20774308d7d124ed/final/live-three/02-batch-saved.png) · [撤销后](../output/acceptance-20774308d7d124ed/final/live-three/03-batch-undone.png)

自动任务可取消。遇到服务错误或草稿变更，禁止部分写入。无对白的片段保留原字幕，继续处理其他片段。重开不会自动上传。项目保留原有手动和 Agent 共用的历史，在本设备按阶段持久化。已保存的历史可以引用原始素材，撤销入库后为支持重做仍会占用本地存储。旧版草稿没有可追溯的历史，显式另存为旧版格式也不保留这部分数据。

### 7 个手动入口

| 操作 | 手动位置 | 验证 |
| --- | --- | --- |
| `media.rename` | 素材面板，素材卡片的重命名按钮 | 取消不写入，名称和片段标签同步，原素材 ID 不变。重开后可撤销、再重开可重做 |
| `draft.background` | 顶栏项目名菜单 → 画布背景 | 可选无填充、纯色、模糊。纯色对照的预览边带为绿色、中心为紫色。重开后导出帧的边带 RGB 为 (0, 254, 0)，中心为 (125, 0, 125) |
| `audio.remove` | 选中片段 → 属性 → 音频效果，效果卡片的移除按钮 | 取消保留压缩器，确认后去掉效果，撤销后恢复。移除后的 WAV 解码采样与添加前逐字节一致 |
| `timeline.autoScroll` | 时间线设置 → 跟随播放头 | 播放中分别核对跟随和不跟随时的实际横向位置 |
| `timeline.loop` | 时间线设置 → 循环播放 | 填写起止秒数，验证错误提示、回绕和关闭后越过原终点 |
| `timeline.thumbnails` | 时间线设置 → 显示缩略图 | 同步核对复选框、视图状态与视频轨缩略图 |
| `timeline.waveforms` | 时间线设置 → 显示音频波形 | 同步核对复选框、视图状态与分离后的音频轨波形 |

前 3 项在 390×844 中文、1500×900 英文两套 Chrome 界面共做 6 组控件对照，核查可点击位置、边界、弹窗、取消、手动撤销及 Agent 编辑重载后撤销。改名、背景对话框的浅色标题和错误信息对比度分别为 17.93∶1 和 11.35∶1。后 4 项为视图操作，草稿版本不变。修复循环播放菜单在浅色模式下标题、空白提示和报错文字偏淡的问题。

[双语手动对照](../output/acceptance-20774308d7d124ed/manual-20774308d7d124ed7eaba93b728f674a015373e692a3adcb4fec0da9c9c6e5d7/results.json) · [时间线结果](../output/acceptance-20774308d7d124ed/final/timeline/timeline.json) · [窄屏设置](../output/acceptance-20774308d7d124ed/final/timeline/timeline-loop-invalid-compact.png) · [重开与导出](../output/acceptance-20774308d7d124ed/final/extra/results.json) · [背景视频](../output/acceptance-20774308d7d124ed/final/extra/background.mp4) · [原始声音](../output/acceptance-20774308d7d124ed/final/extra/original.wav) · [压缩后](../output/acceptance-20774308d7d124ed/final/extra/compressed.wav) · [移除后](../output/acceptance-20774308d7d124ed/final/extra/removed.wav)

### 验收范围与结果

| 项目 | 结果 |
| --- | --- |
| [完整检查](../output/acceptance-20774308d7d124ed/check-summary.log) | `npm run check` 通过 2,150 项。Node 60、Core 1,136、Web 954。Core、UI、Web 类型检查及 Web ESLint 通过 |
| [Chrome 着色器](../output/acceptance-20774308d7d124ed/ore-webgl.log) | jsdom 缺少 WebGL2，Core 跳过 19 项、Web 跳过 4 项。在实际 Chrome 运行 54 项通过，含上述 23 项。各轮计数不相加 |
| [操作执行](../output/acceptance-20774308d7d124ed/operations/summary.json) | 387 项 Vitest、37 项 Node 定向复核，含 31 个快捷键。记录每个操作的实际调用、断言和测试位置，验证源码与证据指纹 |
| [操作对照](../output/acceptance-20774308d7d124ed/parity.json) | 152/152 有独立对照。15 个顶层动作中 11 个有手动对照。`read`、`inputs`、`inspect`、`operate` 分别用于读取、枚举、检查或分派，不计作手动入口 |
| [界面清单](agent-coverage.tsv) | 1,131 条静态绑定检测接线变化。多个入口可能指向同一操作，未穷举每个入口、所有参数组合、设备和选区 |
| [属性面板](../output/acceptance-20774308d7d124ed/final/inspector/comparison.json) | 38 组对照覆盖 20 个具名操作。保存值与撤销一致。修复文字选框锁定按钮合成后，同一 574×323 播放器区域的 38 组截图逐像素一致，原 39 个差异像素消失 |
| [时间线与画布](../output/acceptance-20774308d7d124ed/final/timeline/timeline.json) | 12 个真实浏览器场景通过。含移动、剪切、边缘拖动、空隙、移除确认与取消、播放、锁轨、画布、分离音频及新开关 |
| [导出](../output/acceptance-20774308d7d124ed/media.txt) | 480×270 手动与 Agent 样本、320×180 自定义样本均为 7 秒 210 帧，360×640 竖屏为 1 秒 30 帧。WAV 为 48 kHz 双声道、24 位 |
| [画面](../output/acceptance-20774308d7d124ed/final/render/results.json) | 对照 [手动](../output/acceptance-20774308d7d124ed/final/render/manual.mp4) 和 [Agent](../output/acceptance-20774308d7d124ed/final/render/agent.mp4) 加下划线的画面，第 1 秒解码帧逐通道差异为 0。相对无下划线版增加 272 个亮像素。[整段解码检查](../output/acceptance-20774308d7d124ed/decoded-streams.json)核实 3 秒下划线样本的全部 90 帧、7 秒导出样本的全部 210 帧及两对音频。手动与 Agent 的解码流分别相同。7 秒 MP4 的文件字节存在差别 |

仅对照编辑器处理函数的 9 项为 `audio.unlink`、`effect.copy`、`effect.paste`、`overlay.remove`、`overlay.split`、`overlay.timing`、`overlay.trim`、`preview.rate`、`preview.stop`。这些用例没有计入直接触发控件的 143 项。每项结论限于实际执行的断言，例如 `draft.recovery` 涉及用户决策时仅核对聚焦行为。

#### 恢复、导出与升级

- [AAC 首包回归](../test/accept-audio-sync.mjs)独立解码合成原片，在每段的开头、末段和最后可听的 20 毫秒分别对照 WAV 和 MP4。只比较两种导出文件会漏掉导入时产生的共同偏移。测试同步逐帧核对画面切换、总时长和声道。
- [0.1.4 对照](../output/acceptance-db23c252b21d2548/audio-sync-before.json)使用三段 1280×720、30 帧/秒的 MP4。44.1 kHz AAC 首包时长及剪辑表跳过量均为 2,940 个采样点，而这个包只解出 1,024 个采样点。每段的前后两个检测位置在 WAV、MP4 中均实测晚 43.4375 毫秒。修复在源采样率下计算剩余的 1,916 个采样点，保持时间线和原有字幕时码不变。
- [0.1.6 对照](../output/acceptance-20774308d7d124ed/final/audio-sync/results.json)覆盖上述三段视频以及两段普通 44.1 kHz、48 kHz AAC 视频。在 48 kHz 检测精度下，5 个片段 × 3 处 × 2 种导出共 30 个窗口均测得 0 毫秒偏移。两条时间线共 1,356 帧。结果限于已验证的音频编码和时间戳组合。
- [升级回归](../output/acceptance-20774308d7d124ed/upgrade.log)使用 34,636,425 字节附件，分 89 页传输。中途断线没有部分写入，重连重试未重复导入。入库、上轨在同页与每次重开两种条件下分别撤销和重做。修复仅由重做历史持有的视频恢复时缺少缩略图的问题。核查了普通旧稿升级、恢复副本、旧版兼容另存、35 个面板分区和 8 个分类。
- [桌面 CLI](../output/acceptance-20774308d7d124ed/ore-desktop.log)在临时目录验证重装、同版本重建、升级、回退和禁用状态。[脚本模型的 Harness 浏览器测试](../output/acceptance-20774308d7d124ed/harness.log)验证重复请求、过期版本、手动审核确认前零上传、自动模式批量写入及一次撤销和重做、取消，以及第二批失败重开后只补传缺少的 22 秒。
- MP4 AAC 导出在 WebCodecs 可用时校准编码预延迟及尾部补齐，按统一采样时钟处理分块。修复此前 7 秒视频多出 82.667 毫秒、1 秒视频多出 66.667 毫秒的问题。FFprobe 核查容器、视频和音频时长。完整 PCM 解码分别得到 336,000 与 48,000 个采样点，每份都校验了首尾声音。7 秒样本另对照 WAV 的分窗相关性。结果限于实测的编码环境。

#### 内网字幕

- [中英文短音频](../output/acceptance-20774308d7d124ed/speech/results.json)在指定语言及自动模式下共 4 次返回有效时序。服务直出中文与繁体参考一致，与简体有 11/27 字差异。英语忽略大小写及标点后与 75 字母参考一致。
- 插件仅使用原内网服务识别。中文输出离线按 OpenCC 词组、单字转换为简体，预览、保存及导出 SRT 共用结果。中文界面的自动识别遇到假名或韩文保留原文。未改用户导入的字幕文件。姓名和混合语言仍需校对。

#### 320 秒长视频重复对白排查

**0.1.6 同一归档的 [12 轮长音频验收](../output/acceptance-20774308d7d124ed/caption-rounds.json)全部通过。** 每轮在独立草稿中生成 320 秒合成普通话。每类样本各轮使用相同音频，用于检测服务波动。下表中的覆盖和字错数按每轮统计，重复测试不能当作独立语料。

| 测试素材 | 轮次 | 服务原始条数 → 最终字幕 | 逐句覆盖 | 字错率 |
| --- | --- | --- | --- | --- |
| [固定节奏重复](../output/acceptance-20774308d7d124ed/final/long/results.json) | 手动 3，自动 3，[自动检测语种](../output/acceptance-20774308d7d124ed/final/long-automatic-detect/results.json) 1 | 97 → 96，剔除交叠处重复片段 | 96/96 | 6/864，0.69% |
| [停顿不规则](../output/acceptance-20774308d7d124ed/final/long-irregular/results.json) | 手动 1，自动 1，[自动检测语种](../output/acceptance-20774308d7d124ed/final/long-irregular-automatic-detect/results.json) 1 | 72 → 96，按实际停顿分句 | 96/96 | 2/864，0.23% |
| [不同对白](../output/acceptance-20774308d7d124ed/final/long-varied/results.json) | 手动 1，[自动](../output/acceptance-20774308d7d124ed/final/long-varied-automatic/results.json) 1 | 32 → 32 | 32/32 | 8/348，2.30% |

每轮仍为两大批，合计 16 个顺序请求，上传共 322 秒，仅原两批交界处交叠 2 秒。各轮逐请求解码音频与选定源范围完全一致，无额外漏传。服务已覆盖的语音中点在时间线上均保留，最终没有跨句、重复或无对应中点的字幕。7 轮自动路径全部零确认，5 轮手动路径均保留审核。各轮重开、撤销、再次重开和重做通过。连续背景声可能让停顿检测失效。旧版已完成的断点和已保存字幕不会被自动重新识别。

**已在内网服务返回的原始时码中复现缺口。** 0.1.5 的五轮历史记录中，漏掉的 21 个语音中点分布在 27.604 至 231.636 秒。第一批和第二批仅在 292.219 至 294.219 秒交叠。原报告的 `rawCues` 实际取自入轨结果，故另做了下列对照。

- [直连对照](../output/diagnose-long/raw.json)使用相同合成语音、插件的 FLAC 编码器和生产字幕客户端，绕过编辑器的静音过滤、拼接和保存。首批 294.21875 秒 FLAC 两次 SHA-256 均以 `dbabd4f346b79ab4` 开头，与历史第三至第五轮相同。第一次服务返回 88 条，缺少 37.604 和 44.602 秒处的对白，第二次返回 89 条，无缺口。连同尾批，分别覆盖 94/96 和 96/96。将同一份原声单独按 20 秒分段对照，16 次请求覆盖 96/96。服务端源码及解码日志不可用，不能确定模型内部漏识别的具体原因。
- [旧版隔离浏览器复测](../output/diagnose-long/baseline/long/results.json)用 `--baseline` 加载 0.1.5。两次请求都与原始 PCM 相符，本轮服务、预览及入轨均覆盖 96/96，字错 60/864。此轮与旧报告中的五轮分开统计。
- 0.1.6 保留原有的 300 秒批次上限和 2 秒交叠。在较长批次内，尽量在约 20 秒附近找至少 600 毫秒的停顿。批内短段连续，不重复上传或删减采样。找不到安全停顿时保留连续音频，不强行切句。每个成功小段独立保存进度。中断后重算切点并验证断点，只发送剩余部分。全部完成后再整体写入时间线。
- 另有独立的[接缝问题](../editor/apps/web/src/dsh/caption-merge.test.ts)。两句相同对白各 1.5 秒、只重叠 0.3 秒，旧实现会将其合并。现在相同文本须重叠至少较短句的三分之一才能按重复内容匹配。该问题无法解释远离接缝的历史缺口。

[验收脚本](../test/accept-long.mjs)使用合成 WAV 和隔离浏览器，测试桥替代外层通信，复用生产字幕客户端及真实内网服务。自动路径模拟主会话已授权的调用上下文，真实聊天链路另行核验。逐请求解码 FLAC 并核对 PCM，核查服务返回的原始时码、人工预览、实际保存的字幕、重开撤销和重做。计数同时要求每条最终字幕只覆盖一个参考语音中点、每个中点只被一条字幕覆盖。字错率按文本编辑距离另算。长音频报告只保留时码、计数、评分和校验值。

**分句复测。** [分段后的初版](../output/acceptance-54928e6ed0671f69/controls/long-irregular/results.json)未通过不规则停顿用例。把每组三句话前后移动 −375 至 +625 毫秒后，服务覆盖了所有 96 个中点，却把其中 36 句放进 12 条长字幕，只有 72 条入轨。初版整段文本仅错 2 字，但单句最差编辑距离达到该句长度的 3.5 倍。只核对中点或总字数会漏报。

[修复后的手动审核](../output/acceptance-20774308d7d124ed/final/long-irregular/results.json)与初版逐请求的 FLAC 校验值和服务原始时码一致。插件仅在句末标点与句内至少 600 毫秒的停顿逐一匹配、拆出的各句均不少于 0.5 秒时分句，保留原文字词与首尾时间。无法匹配时保留原句，禁止根据重复规律填词。手动和[自动路径](../output/acceptance-20774308d7d124ed/final/long-irregular-automatic/results.json)均入轨 96 条，逐句对应 96/96。文本仍有 2/864 字差异。

#### 隔离与重跑记录

0.1.6 初版在检查中发现 TypeScript 闭包内服务配置的类型收窄错误，修复后重新打包。随后增加不规则停顿用例，发现上文的合句失败。两个中间版本的结果均未纳入最终 12 轮统计。另有一次本机沙箱禁止模拟服务监听回环端口，调整运行环境后重新执行完整检查。未更改服务配置或日常草稿。

0.1.5 的 320 秒重复对白用例暴露了内网识别结果波动。五轮预览和入轨的条数均一致，前四轮因未覆盖所有预期语音中点而失败。第三、四、五轮的两批合成音频逐批校验值相同，但服务在保存前返回的条数已不同。第五轮完整覆盖并通过重开、撤销和重做。此用例 5 次中仅 1 次达到完整覆盖，服务对重复对白的稳定性仍有限。保留原始结果，未修改 96 处的验收标准，插件也不会自动重传用户音频。

| 独立运行 | 服务两批返回条数 | 合并后覆盖 | 结果 |
| --- | --- | --- | --- |
| [第一轮](../output/acceptance-db23c252b21d2548/long-first-incomplete/results.json) | 77、8 | 84/96 | 未通过 |
| [第二轮](../output/acceptance-db23c252b21d2548/long-second-incomplete/results.json) | 85、8 | 92/96 | 未通过 |
| [第三轮](../output/acceptance-db23c252b21d2548/long-third-incomplete/results.json) | 88、8 | 95/96 | 未通过 |
| [第四轮](../output/acceptance-db23c252b21d2548/long-fourth-incomplete/results.json) | 85、8 | 92/96 | 未通过 |
| [第五轮](../output/acceptance-db23c252b21d2548/final/long/results.json) | 89、8 | 96/96 | 通过 |

0.1.4 初次真实模型测试期间，日常 `~/.dsh/.credentials.yaml` 的修改时间发生变化，无法据此确定写入方或内容，未回写或恢复。后续 Web 测试启动器只读解析选定的模型引用，通过进程环境交给临时服务。macOS 沙箱禁止该服务读取日常 DSH 目录或写入用户主目录。复测出现访问受限的 `EACCES` 提示。桌面应用叠加外部沙箱时会导致 Chromium 无法初始化，改用自身的渲染器沙箱、独立 HOME、DSH_HOME、Electron 数据目录和测试代理，记录了非放行连接的代理失败提示。两条真实服务测试均核对了日常凭据文件的修改时间未变。

0.1.4 首次并行包验收时，跟随测试在截图期间播完 3 秒素材而自然暂停。改用循环段保持连续播放并验证播放头范围。另一次并行运行在导入仍忙时提前等待「未保存」超时。现在先等编辑器完成解码，再断言未保存状态。两次失败记录均未计入通过结果。

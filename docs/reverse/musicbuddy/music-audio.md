# MusicBuddy music 类模型与音频通道（实测 2026-12-08、2026-12-09）

范围：`tme-standard`、`mureka_9.5`、`mureka_8` 三个 `category=music` 模型能否走 `/api/agui/chat`，音频以什么形式返回，从提交到拿到音频 URL 的完整调用链，以及插件 `POST /v1/audio/speech` 的实现（§10）。

原始样本：`captures/50`～`captures/55`。token 只进进程内存，不落盘、不打印。2026-12-08 轮积分预算 200，实际消耗 56（9796 → 9740），全程未冻结积分；2026-12-09 轮提交成曲，合计 433 点（§5）。

## 0. 结论

| 模型 | 走 chat 是否可用 | chat 内音频形式 | 关键事件 / 接口 | 扣费（实测） | 证据等级 |
|---|---|---|---|---|---|
| `tme-standard` | 可用，HTTP 200 | 无音频；仅文本 + 工具调用 | `ask_questionnaire`；确认后 `prepare_song_content` → `generate_song` | 4；追问后 17 | 抓包实证 |
| `mureka_9.5` | 可用，HTTP 200 | 无音频；仅工具调用 | `skill_load` → `prepare_song_content` → `generate_song` → `render.generate_song` | 16 | 抓包实证 |
| `mureka_8` | 可用，HTTP 200 | 无音频；仅文本或工具调用 | 首轮仅 `skill_load`；追问后 `prepare_song_content` → `generate_song` | 3；追问后 16 | 抓包实证 |
| 最终音频（三条共用） | 不在 chat SSE 里 | 任务 id → 轮询得到 `song_url` / `stream_url` / `mp3_file_id` / `wav_file_id` | `render.musicbuddy_card_state` + `POST /api/agui/generation-status` | 300 / 首 | 实测（`mureka_9.5`，2026-12-09） |
| `mureka_9.5` 成曲（2026-12-09） | HTTP 200，返回 `audio/mpeg` | 4,261,809 字节、147.5 s、ID3 v2.4 / MPEG ADTS layer III 48 kHz stereo | `generation-status` 的 `songs[].song_url`（`cdn-yp.tencentmusic.com`） | 300 / 首 | 实测 |

要点：

1. 三个 music 模型都能作为 `state.model_id` 发 `/api/agui/chat`，均 HTTP 200，事件序列正常。它们不是“只返回音频”的端点：SSE 里没有二进制、没有 base64、没有 data URL、没有音频类事件（5 份样本 grep `data:audio|base64|.mp3|.wav|song_url` 全部 0 命中）。插件按「仅输出音频」声明（§9），音频走 `POST /v1/audio/speech`（§10）。
2. chat 的回复是文本 + 客户端工具调用。真正产出音频只有一个能力：`generate_song`。它先返回确认卡，报价 **300 积分/首**，确认后不可撤销（`_billing_quote.point_cost=300`，`billing_tool_code=generate_song`）。2026-12-08 轮次受 200 点预算限制未提交；2026-12-09 轮次提交并取到真实音频（§4）。
3. 三次进入报价（`mureka_9.5`、`tme-standard`、`mureka_8`）的确认卡里 `model_provider` 全部是 `TME_STANDARD`。`state.model_id` 没有改变歌曲引擎。静态代码同向：前端模型选择只允许 `text` 与 `lyrics`（`zu=[rc.Text,rc.Lyrics]`），`music` 分类不在 chat 选择范围；模型目录里 music 三条的 `description_detail` 是“这是一个占位的详细说明”。
4. `mureka_*` 真正生效的位置是创建页的独立 REST 通道 `POST /openapi/musicbuddy/ai/song/submit` 的 `modelProvider` 字段（反编译实证）。该组 GET 接口实测可用（`code=0`），但 POST 提交会扣 300 点，本轮未执行。
5. lyrics 类（`versea` / `wenqu`）只输出文本（既有实测，`captures/2x-c-lyrics-models-via-chat.txt`）。在 `/api/agui/chat` 通道里，音频的唯一来源是 `generate_song`。

## 1. chat 实测明细

统一做法：先 `POST /api/agui/sessions/create`（body `{"state":{}}`）取 `session.id`，再 `POST /api/agui/chat`，`state.model_id` 指定模型，`messages` 一条 user。

| # | 模型 | prompt | HTTP | SSE 字节 | 事件数 | 工具调用 | CUSTOM 事件 | chargedPoints | 耗时 |
|---|---|---|---|---|---|---|---|---|---|
| 50 | `tme-standard` | 生成一段 5 秒的简单钢琴旋律 | 200 | 100,490 | 720 | `skill_load`, `ask_questionnaire` | `assistant_reply`, `render.ask_questionnaire`, `run_billing_summary`, `session_title_generated`, `context_usage_updated` | 4（agent 4） | 14.1s |
| 51 | `mureka_9.5` | 同上 | 200 | 126,939 | 862 | `skill_load`, `prepare_song_content`, `generate_song` | `assistant_reply`, `song_content_preview`×2, `render.generate_song`, `run_billing_summary`, `session_title_generated`, `context_usage_updated` | 16（agent 2 + tool 14） | 23.6s |
| 52 | `mureka_8` | 同上 | 200 | 267,779 | 1,976 | `skill_load` | `assistant_reply`, `run_billing_summary`, `session_title_generated`, `context_usage_updated` | 3（agent 3） | 17.6s |
| 53 | `tme-standard` | 同一 thread 回答「选第一个方案：先做纯音乐钢琴小品，再裁到 5 秒」 | 200 | 59,506 | 375 | `prepare_song_content`, `generate_song` | `assistant_reply`, `render.ask_questionnaire`(cancelled), `song_content_preview`×2, `render.generate_song`, `run_billing_summary`, `context_usage_updated` | 17（agent 1 + tool 16） | 21.7s |
| 54 | `mureka_8` | 同一 thread「按你的建议走：先做一段完整的钢琴纯音乐，用默认配置，先把方案和费用给我看」 | 200 | 57,801 | 374 | `prepare_song_content`, `generate_song` | `assistant_reply`, `song_content_preview`×2, `render.generate_song`, `run_billing_summary`, `context_usage_updated` | 16（agent 3 + tool 13） | 15.5s |

行为差异全部来自 Agent 自己的决策，不是模型能力差异：同一个 prompt 下，`tme-standard` 先问意图（`ask_questionnaire`），`mureka_9.5` 直接准备内容并给报价，`mureka_8` 给出简谱与和弦（文本 521 字符）。三条都能在追问后进入 `generate_song` 报价。

`render.ask_questionnaire` 的客户端答案可以走两条路：发新消息（本轮实测），或 `state.questionnaire_answer`（反编译实证）。发新消息时旧问卷自动变成 `status:"cancelled"`。

## 2. `generate_song` 确认卡（抓包实证）

`CUSTOM name=render.generate_song`，`value.props.pending_confirmation`：

| 字段 | 值（实测） |
|---|---|
| `action` | `generate_song` |
| `status` | `pending_confirmation` |
| `requires_user_input` | `false`（按钮确认，不是问卷） |
| `message` | `本次需要 300 积分，确认提交后不可撤销；将先冻结积分并开始创作《本次创作》` |
| `values.model_provider` | `TME_STANDARD`（三个模型都是） |
| `values.gen_mode` | `ADVANCED` |
| `values.vocal_mode` | `INSTRUMENTAL`（纯音乐） |
| `values._billing_quote` | `{policy_version:"PRICE_RULE", billing_mode:"POINTS", point_cost:300, billing_tool_code:"generate_song"}` |

同一次运行里还有 `CUSTOM name=musicbuddy.song_content_preview`，携带 `song_content.lyrics` 与 `song_content.style`（风格文本、`vocalMode=INSTRUMENTAL`）以及对应 `TOOL_CALL_RESULT`。这是生成前的歌词/曲风预览，不是音频。

## 3. 完整调用链

### 3.1 chat 路径（2026-12-08 实测到确认页；2026-12-09 实测确认到成曲）

1. `POST /openapi/musicbuddy/api/agui/sessions/create`，body `{"state":{}}` → `{"ok":true,"session":{"id":"<uuid>"}}`。
2. `POST /openapi/musicbuddy/api/agui/chat`，body `{threadId, runId, state:{model_id}, messages:[...], tools:[], context:[], forwardedProps:{}}`，`Accept: text/event-stream`。
3. SSE 返回 `TOOL_CALL_START name=prepare_song_content` → `musicbuddy.song_content_preview` → `TOOL_CALL_START name=generate_song` → `CUSTOM render.generate_song`（300 点报价）→ `run_billing_summary` → `RUN_FINISHED`。
4. 用户点确认：插件发 `POST /openapi/musicbuddy/api/agui/chat`，`messages` 带一条 `role:"tool"` 消息：`{ toolCallId:<render_id>, content: JSON.stringify({confirmed:true, values}) }`，`threadId` 与 `state.model_id` 沿用（`src/audio.mjs` 的 `toolResultMessage`、`submitSongGeneration`）。`values` 必须裁到确认卡 `fields[].key`（`submittableValues`）；多带键整单被拒，上游回 `musicbuddy.confirmation_submission_rejected`。取消时为 `{"confirmed":false}`。
   - 原结论「客户端把 AG-UI 工具结果发到 `POST /api/agui/tool-call`（`tool_name:"agent_tool_confirmation"`、`tool_call_id`、`args`）」已推翻（2026-12-09 实测）：确认走 chat 的 `role:"tool"` 消息，不再调 `tool-call`。
5. 服务端在新的 SSE run 里返回生成任务标识。客户端解析两种载体（反编译实证）：
   - `CUSTOM name=render.musicbuddy_card_state`，`value = {card_type:"song_generation", task_id, state:{generation_task:{...}}}`；
   - `render.*` 组件的 `props.generation_task` / `props.taskInfo` 里的 `task_id`。
6. 客户端默认每 5 秒（`lD=5e3`；可从场景配置项覆盖）轮询：`POST /openapi/musicbuddy/api/agui/generation-status`，body `{task_id, threadId, state}`。
7. 响应 `{"ok":true,"generation_task":{...}}`，音频字段见 §4。任务完成（`task_status=SUCCESS` 且每首 `song_status` 完成）后停止轮询。

### 3.2 创建页 REST 路径（`modelProvider` 在这里生效；未执行 POST）

1. `GET /openapi/musicbuddy/ai/song/checkGenerationAdmission` → `{"code":"0","data":{"limitEnabled":true,"canSubmit":true,"maxConcurrentTasks":2,"currentTaskCount":0}}`（实测）。
2. `POST /openapi/musicbuddy/ai/song/submit`，body（反编译实证）：
   ```
   {creationScene:"FORM_SONG", requestId:"<uuid>", genMode:"ADVANCED"|"SONG_COVER",
    modelProvider:"<music model id>",        // tme-standard / mureka_9.5 / mureka_8
    lyricMode:"USER_INPUT"|"AI_GEN", lyricContent, lyricAdvancedSettings:{sections},
    styleMode, styleCustomText, styleCustomTextEn, styleSettings,
    songName?, timbreMode:"RANDOM"|"HISTORY", timbreId?, randomTimbreGender?, randomTimbreFeatures?,
    modelWeirdness, modelStyleInfluence, referenceAudio?, modelAudioInfluence?}
   ```
   返回 `{"code":"0","data":"<taskId>"}`；另有关闭计费的业务码 `FORM_SONG_BILLING_CLOSED`。
3. `GET /openapi/musicbuddy/ai/song/task/result?taskId=<id>` 轮询，返回 `data.{taskId,taskStatus,creationScene,genMode,failReason,retryable,expectedSongCount,songName,cover,songs[]}`；`songs[]` 字段见 §4。
4. 下载：`POST /openapi/musicbuddy/api/asset/createDownload`（body `{downloadTarget,maxPoints,requestId}` → `data.files[]`），或 `GET /openapi/musicbuddy/api/asset/audioContent?fileId=`（前端按二进制 blob 接收），或 `POST /openapi/musicbuddy/api/song/asset/audio/prepare`。

路径规则必须注意：`/ai/song/*` 前面只加一次 `/openapi/musicbuddy`。重复拼成 `/openapi/musicbuddy/openapi/musicbuddy/...` 会命中网关禁用路由，返回 `090013 该接口禁用`。

## 4. 音频字段（反编译实证 + 2026-12-09 实测值）

`POST /api/agui/generation-status` 响应：

```
{"ok":true,
 "generation_task":{
   "task_status":"SUCCESS|RUNNING|FAILED|...",
   "generation_mode":"ADVANCED|...",
   "create_time_ms":<ms>,
   "fail_reason":"...",
   "songs":[{
     "song_id":"...", "song_status":"SUCCESS|GENERATING|...",
     "song_name":"...", "version_index":1, "duration_seconds":123.4,
     "song_url":"https://...",     // 成品音频直链（完成后才有）
     "stream_url":"https://...",   // 试听/流式地址（生成中即可有）
     "cover_url":"https://...",
     "mp3_file_id":"...", "wav_file_id":"...",  // 下载授权用
     "lyrics":"...", "song_prompt":"...", "can_retry":true,
     "is_deleted":false, "is_published":false, "publish_status":"..."
   }]}}
```

`GET /ai/song/task/result?taskId=` 的 `songs[]` 同族字段：`songUrl`、`audioWavUrl`、`streamUrl`、`cosKey`、`mp3FileId`、`wavFileId`、`duration`、`versionIndex`、`customSongName`、`isPublished`、`publishAlbumId`、`createTime`。

音频形态结论（证据等级：反编译实证）：

- 不是 base64，不是 SSE 二进制帧。音频是 HTTPS URL（`song_url` / `songUrl` / `stream_url`）。
- 生成中可先拿到 `stream_url` 试听；完成后才有 `song_url`。
- 下载不走 URL 猜测，走 `mp3_file_id` / `wav_file_id` 换授权（`/api/asset/createDownload`）。

三模型实测（2026-12-09，纯音乐；`captures/56`、`captures/57`；均 HTTP 200、`audio/mpeg`，`file` / `ffprobe` 判定 ID3 v2.4 + MPEG layer III 48 kHz stereo VBR）：

| 模型 | 字节 | 音频时长 | 网关耗时 | 码率 | 扣费 |
|---|---|---|---|---|---|
| `mureka_9.5` | 4,261,809 | 147.5 s | 未记 | 未记 | 433（含诊断） |
| `tme-standard` | 3,888,705 | 171.79 s | 137.67 s | 181 kbps | 约 340 |
| `mureka_8` | 4,059,489 | 172.82 s | 135.24 s | 188 kbps | 329（首次 502 扣 3） |

- `mureka_9.5` 任务 `songs[]` 2 首（186 s 与 147.5 s），插件取最后一首可下载曲（`pickSong`）；下载源 `generation_task.songs[].song_url`（`cdn-yp.tencentmusic.com`）。
- `mureka_8` 第 1 次尝试 62.06 s、502 `quote_missing`（3 轮内没有报价，未扣 300）；第 2 次改用「先做一段完整的钢琴纯音乐，用默认配置，先把方案和费用给我看」后成曲（`captures/57`）。

## 5. 计价（实测）

| toolCode | points | 说明 |
|---|---|---|
| `generate_song` | 300 | 生成/重新生成一首 |
| `regenerate_song` | 300 | 同上（`itemCode` 回 `generate_song`） |
| `extend_song` | 120 | 续写 |
| `download_audio` | 4800 | 下载计价接口返回值 |
| `create_timbre` | 600 | 音色 |
| `master_audio` | 0 | 未配置，按 0 计 |
| `mureka_9.5` | 0 | 作为 toolCode 未配置，`TOOL_FALLBACK` |

`itemCode` 参数被忽略（响应里的 `itemCode` 仍是 `generate_song`）。传 `MUREKA_9.5` / `mureka_9.5` / `TME_STANDARD`，`generate_song` 单价都还是 300。当前人群下歌曲生成价格不随 provider 变化。

本轮 chat 实测扣费合计 56 点：4 + 16 + 3 + 17 + 16。余额 9796 → 9740，`frozenPoints` 全程 0。

2026-12-09 成曲一轮合计 433 点：成曲 300 点（`_billing_quote.point_cost`），其余 133 点为追问、报价与诊断请求。

## 6. 与 lyrics 类的关系

| 类别 | 走 chat 输出 | 是否出音频 | 依据 |
|---|---|---|---|
| `music`（tme-standard / mureka_9.5 / mureka_8） | 文本 + 工具调用 + 确认卡 | 是，但只在 `generate_song` 确认后，经任务轮询给 URL | 本轮实测 + 反编译 |
| `lyrics`（versea / wenqu / text 系 id） | 纯文本 | 否 | 既有实测 `captures/2x-c-lyrics-models-via-chat.txt` |

在 `/api/agui/chat` 通道里，`generate_song` 是唯一音频产出能力。其他音频来源（`ai/song/submit`、`ai/video/submit`、`ai/timbre/*`、`singing-avatar`）都不经过 chat。

## 7. 未决项

| # | 未决 | 原因 | 成本 |
|---|---|---|---|
| 1 | `mureka_*` 作为 `modelProvider` 走 `POST /ai/song/submit` 出歌 | 未执行 POST；chat 报价卡 `model_provider` 恒为 `TME_STANDARD` | 300 点 |
| 2 | 试听地址（`stream_url`）是否可匿名播放 | 插件未实现试听，未取到样本 | 300 点 |
| 3 | 下载授权接口 `/api/asset/createDownload` | 4800 点/次，未执行；插件直接下 `song_url` | 4800 点 |
| 4 | 任务总耗时（确认到 `task_status=SUCCESS`） | 只记了成品时长与网关耗时，未记任务墙钟 | 300 点 |

## 8. 原始样本

| 文件 | 内容 |
|---|---|
| `captures/50-chat-music-tme-standard.txt` | tme-standard 首轮，意图问卷，4 点 |
| `captures/51-chat-music-mureka-9.5.txt` | mureka_9.5 首轮，prepare + generate + 300 点报价，16 点 |
| `captures/52-chat-music-mureka-8.txt` | mureka_8 首轮，文本简谱，3 点 |
| `captures/53-chat-music-tme-standard-quote.txt` | tme-standard 追问，300 点报价，17 点 |
| `captures/54-chat-music-mureka-8-quote.txt` | mureka_8 追问，300 点报价，16 点 |
| `captures/55-tools-price-and-song-rest-probes.txt` | 计价、`ai/song/*` 只读接口、`generation-status` 的 GET/POST 形态 |
| `captures/56-audio-speech-tme-standard.txt` | tme-standard 宿主 `/v1/audio/speech` 成曲，200 / 3,888,705 字节 / 137.67 s |
| `captures/57-audio-speech-mureka-8.txt` | mureka_8 第 1 次 502 `quote_missing`、第 2 次成曲，200 / 4,059,489 字节 / 135.24 s |

`mureka_9.5` 成曲轮未单独存样本，数值见 §4；56、57 是宿主网关经插件的真实请求与响应头，音频字节未入库。

## 9. 插件声明与宿主识别（magpie 0.1.5945 实测 2026-12-08）

三条模型在 `src/models.mjs` 按「仅输出音频」声明，`chat` 路径返回 400（§9.3）；音频走 `POST /v1/audio/speech`（§10）。

| 项 | 取值 | 依据 |
|---|---|---|
| id | `tme-standard`、`mureka_9.5`、`mureka_8` | `captures/13-models-authenticated.json` |
| name | `未音`、`Mureka 9.5`、`Mureka 8` | 同上（上游 `label`） |
| 输入 | `modalities.input = ["text"]`，`capabilities.input = { text: true, image: false }` | 走 chat 只收文本 |
| 输出 | `modalities.output = ["audio"]`，`capabilities.output = { audio: true, text: false }` | 本节 §9.1 |
| reasoning / toolcall / attachment | 全 `false` | `music-audio.md` §0：SSE 无推理事件、工具为客户端工具 |
| 倍率 | `tme-standard` `rate = 1`（`costMultiplier: 1.0`）；两个 mureka 无倍率，写 `tag = "300 积分/首"` | §5 计价 |
| limit | 不写 | §9.2 |
| chat 请求 | `400`、`code = "audio_only_model"`、文案「该模型只输出音频，当前插件尚未实现音频下载」 | `src/chat.mjs`、实测见 §9.3 |

### 9.1 宿主读哪个字段（实测矩阵）

逐项改成不同声明后起独立网关（`MAGPIE_ADDR=127.0.0.1:<port> magpie serve`），读 `GET /v1/models` 的 musicbuddy 条数：

| # | modalities.output | capabilities.output | 宿主列出条数 | 列出的 output |
|---|---|---|---|---|
| A | `["audio"]` | `{audio:true, text:false}` | 7（三条被隐藏） | — |
| B | 不写 | `{audio:true, text:false}` | 7 | — |
| C | `["audio"]` | 不写 | 7 | — |
| E | 不写 | 不写 | 10 | `output` 缺失 |
| F | `["audio","text"]` | 不写 | 10 | `["text","audio"]` |
| I | `["audio"]` | `{text:true}` | 10 | `["text"]` |
| J | `["audio"]` | `{audio:true, text:true}` | 10 | `["audio","text"]` |

结论：

1. 宿主读 `capabilities.output` 优先；`capabilities.output` 缺失时才用 `modalities.output`（I 与 J 两条的宿主取值只跟 `capabilities`）。
2. 判据是「输出是否含 `text`」。只出音频的模型不进 `/v1/models`，也不进 `magpie models` 的 agent 列表；含 `text` 的模型照常列出，音频种类保留在 `modalities.output` 里。
3. 宿主把三条音频模型记为语音类：`magpie plugin list` 显示 `musicbuddy (MusicBuddy, 10 models)`，`plugin-providers.json` 存 10 条，其中三条 `outputs: ["audio"]`、`outputsSaid: true`；`magpie models` 只列 7 条文本模型。

### 9.2 limit 不写的依据

宿主内嵌 JS（`magpie.exe`，`info()`）对缺失 limit 填 `{ context: 0, output: 0 }`：

```
limit: { ...(was?.limit ?? { context: 0, output: 0 }), ...(m.limit ?? {}) },
```

`hooked()` 只搬 `capabilities` 与 `modalities`，不改 `limit`。实测 E 组：不写 limit 的三条照常入库，`/v1/models` 里不出现 `context_window` / `max_output_tokens` 字段；写 1048576/32768 会把不存在的 token 容量说成事实。

### 9.3 chat 请求实测

```
curl -X POST http://127.0.0.1:<port>/v1/chat/completions -d '{"model":"musicbuddy/tme-standard","messages":[{"role":"user","content":"生成一首钢琴曲"}]}'
{"error":{"message":"MusicBuddy: 该模型只输出音频，当前插件尚未实现音频下载 (HTTP 400, audio_only_model)","type":"invalid_request_error","code":"audio_only_model","status":400}}
```

请求在插件内被拦下，未发到 `/api/agui/chat`，未触发 `generate_song`（0 积分）。文案「当前插件尚未实现音频下载」已过时（`src/models.mjs:13`），待改码；chat 仍不给音频，音频入口是 §10。

## 10. 插件实现（`POST /v1/audio/speech`）

宿主对 §9.1 判定的语音模型不看 chat 路由，改走 OpenAI TTS 形状 `{model,input,voice,response_format}`（`src/audio.mjs` 的 `handleAudioSpeech`，`index.mjs:84`、`index.mjs:98` 分流）。插件只读 `model` 与 `input`；`voice`、`response_format` 被忽略，一律返回 mp3。其它路径返回 404 `not_implemented`。

| 步骤 | 上游调用 | 代码 |
|---|---|---|
| 建会话 | `POST /api/agui/sessions/create`，body `{"state":{}}` | `createSession`（`src/chat.mjs:163`） |
| 报价 | `POST /api/agui/chat`；首轮只回 `ask_questionnaire` 时追问「请按你的建议直接生成完整歌曲，使用默认配置，不要再提问。」，最多 3 轮 | `requestSongConfirmation`、`FOLLOW_UP_TEXT`、`MAX_SONG_TURNS` |
| 确认 | `POST /api/agui/chat`，`messages` 带 `role:"tool"`（`toolCallId=render_id`），响应里取 `task_id` | `submitSongGeneration`、`toolResultMessage` |
| 轮询 | `POST /api/agui/generation-status`，body `{task_id,threadId,state:{model_id}}`，默认 5 s | `awaitGeneratedSong`、`DEFAULT_POLL_INTERVAL_MS` |
| 下载 | `song_url` 直链（`http` 改 `https`），失败回退 `/api/asset/audioContent?songId=` | `downloadSongAudio` |
| 返回 | `audioMime` 按首字节识别 ID3 / MPEG / RIFF / OggS / fLaC，识别失败按 `audio/mpeg` | `audioMime` |

完成判据（`generationOutcome`）：`task_status ∈ {SUCCESS, COMPLETED, DONE}`，且每首非删除曲 `song_status ∈ {SUCCESS, DONE, COMPLETED, SUCCEEDED, PARTIAL_SUCCESS}` 且 `song_url` 非空；`is_deleted && GENERATING && song_id` 含 `_PLACEHOLDER_` 的占位曲剔除。失败态 `{AUDITING_FAIL, CANCELED, CANCELLED, ERROR, FAIL, FAILED}` 或任务失败时回 502，带上游 `fail_reason`。

未实现：`stream_url` 试听、`POST /api/asset/createDownload`（4800 点/次）、`wav_file_id`。真实成曲只跑通 `mureka_9.5`（§4、§7）；`tme-standard`、`mureka_8` 由单测与探针覆盖，真实成曲未测。


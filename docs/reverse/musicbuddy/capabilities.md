# MusicBuddy 对话能力实测：视觉 / 客户端工具 / 附件

- 站点 `https://www.musicbuddy.cn/`（腾讯音乐 TME，MusicBuddy）；通道 `POST /openapi/musicbuddy/api/agui/chat`（AG-UI SSE）；实测 2026-12-08，已登录（账号 M_934697），token 未写入任何产物。
- 证据等级：抓包实证（真实请求/SSE）/ 反编译实证（压缩 JS，附文件与字节偏移）/ 配置实证 / 推断。关联 `protocol.md` §3（聊天）、§4（模型）、§10（通道）与 `js/06-agui-run-input.js`、`js/04-agui-event-types.js`。

| 能力 | 结论 | 证据等级 |
|---|---|---|
| 图片输入（视觉） | **不支持**。AG-UI schema 允许 `image` / `binary` part，但服务端要求 user 消息 `content` 为非空字符串，数组型 content 一律 HTTP 400「当前用户消息 content 必须是非空字符串」，未到达模型；7 个对话模型逐个实测一致，0 点扣费（`captures/7x-01`～`7x-07`、`captures/40`） | 抓包 |
| 客户端工具（AG-UI tools / TOOL_CALL） | **机制存在，但只有平台自有工具会被模型调用**。`tools:[{name,description,parameters}]` + `state.agent_id="music"` 下 `ask_questionnaire` 实测触发 `TOOL_CALL_START`（`captures/66`）；调用方自定义的 `get_server_time` 与产品自己注册的 `external_source.open` 都被静默丢弃，模型明确回答「工具列表里没有」（`captures/7x-01`～`7x-07`、`41`、`42`、`66`） | 抓包 + 反编译 |
| 附件（图片/音频/视频/文件作为对话输入） | **不支持**。chat 通道 content 仅接受字符串；前端对话输入框无附件入口；图片上传 UI 属于「问题反馈」表单 | 反编译 + 抓包 |
| music 类模型输出 | 音频由生成接口（`ai/song/*`）产出，chat 通道不承载音频输出 | 反编译 + 配置 |

视觉能力字段来源：无（接口无字段、前端无常量），只能实测（§1.4）。

## 1. 视觉（图片输入）

### 1.1 AG-UI schema 允许的 content part

来源 `main-B_K3Ttqf.js`（`js/06-agui-run-input.js`），偏移指 2026-12-08 拉取的压缩文件：

- part 定义：文本 `f1e {type:"text", text}`（偏移 965888）、data `p1e {type:"data", value, mimeType}`（965924）、url `m1e {type:"url", value, mimeType?}`（965975）、media source 联合 `u_=Qm("type",[p1e,m1e])`（966036）、图片 `g1e {type:"image", source:u_, metadata?}`（966060）、音频 `h1e`、视频 `v1e`、文档 `b1e`、二进制 `dG {type:"binary", mimeType, id?, url?, data?, filename?}`（966311，`superRefine` 要求 `id`/`url`/`data` 至少一个）。
- 联合与消息：part 判别联合 `y1e=Qm("type",[f1e,g1e,h1e,v1e,b1e,dG])`（966625）、`x1e=y1e.superRefine(...)`（966665）、基础消息 `l_ {id, role, content?, name?, encryptedValue?}`（965785）、user 消息 `E1e=l_.extend({role:"user", content:c_([ie(), ns(x1e)])})`（966912，`content` 是 `string` 或 `part[]` 联合）、消息联合 `pG=Qm("role",[...])`（967244）。
- 结论：AG-UI 客户端 schema 明确允许 `image`（`source.data` 带 base64 + mimeType）与 `binary`（`data` 带 base64）作为 user 消息 part。

### 1.2 前端聊天是否有图片入口

- 对话消息只构造字符串 content：`JDe(e)` → `{id:Is("message"), role:"user", content:e, createdAt:eNe()}`，`QDe(e,t)` → `{threadId, runId, messageId, content:t.content, ...}`，原样透传字符串。
- 前端唯一「上传图片」UI 属于问题反馈表单：`placeholder:"请简单描述你遇到的问题，能帮助我们更快定位。"`、`alt:"反馈图片缩略图"`、`input accept:"image/jpeg,image/png,image/webp", type:"file", multiple:!0`（`main-B_K3Ttqf.js`，`accept` 无第二处命中）。反馈图片上传到 COS 资产，不是给 Agent 的对话输入。

### 1.3 实测：图片 / 工具逐模型

图片请求（`POST /openapi/musicbuddy/api/agui/chat`）的 user `content` 用 schema 允许的数组：`[{"type":"text","text":"这张图是什么颜色？只回答颜色词"}, {"type":"image","source":{"type":"data","value":"<64x64 纯红 PNG base64>","mimeType":"image/png"}}]`，另发 `binary` part 兜底与纯文本数组对照；工具请求见 §2.2。`state.model_id` 逐模型替换，样本 `captures/7x-01`～`7x-07`。

| 模型 | 图片 | 工具 | 工具轮 chargedPoints |
|---|---|---|---|
| `ds-v4.1-flash-official` | 400 | 无 `TOOL_CALL` | 2 |
| `glm-5.3` | 400 | 无 | 12 |
| `tokenhub-glm-5.3-flash-conversation` | 400 | 无 | 5 |
| `kimi-k2.8-preview` | 400 | 无 | 27 |
| `tokenhub-kimi-k3.1-pro` | 400 | 无 | 64 |
| `versea` | 400 | 无 | 2 |
| `wenqu` | 400 | 无 | 1 |

- 图片 7/7 不支持：`image`+base64 与 `binary`+base64 两种合法 part 均 400「当前用户消息 content 必须是非空字符串」，0 点扣费；纯文本数组对照同样 400（`versea`、`wenqu`），证明拒绝点是数组型 content，不是 image 类型（`captures/40`）。
- 工具 7/7 不调用：`tools:[get_server_time]` 被接受但静默丢弃，SSE 无 `TOOL_CALL_*`，模型均答「没有该工具」；工具轮扣费 1–64 点，与倍率相关（`captures/41`）。

### 1.4 视觉能力字段来源

**结论：无。接口无该字段，前端常量也没有，只能靠实测。**

- 模型归一化 `zMe`（偏移 1336873）只白名单读取 `id / label / category / isDefault / availability / description / description_detail / iconUrl / costMultiplier / tags / metrics`，**不读** `capabilities/modalities/vision/multimodal`。
- `GET /api/agui/models` 真实响应每模型字段只有上述列表（`captures/13-models-authenticated.json`）；`?include=capabilities` 返回与不带参数完全相同（均 4774 字节），参数被忽略。
- 其它来源也无能力标记：`/api/mv/models`（只有 `config_version` + 视频模型）、`/api/config/public-options`（`scene_code` + `groups`）、`/api/points/tools/price`（本账号 HTTP 400）。前端模型选择器徽标来自 `tags`（`type` ∈ value/expensive/new）与 `metrics`（`{label,value}`，如「推理能力/生成质量」），没有视觉/多模态徽标。

## 2. 客户端工具（AG-UI tools / TOOL_CALL）

### 2.1 前端 tools 如何构造

来源 `main-B_K3Ttqf.js`：`fI(e)`（偏移 1177663）把工具映射为 `{name, description, parameters:kx(parameters)}`；`BU(e)` 按名字集合 `HO=new Set(mD)`（523358）把名字在 `mD` 的归 `clientToolNames`、其余归 `tools`；`gN(e,t)`（1177865）把 `clientToolNames` 放进 `state.daw_context.client_tool_names`（仅当有 `daw_context`），剩余工具经 `fI` 作为 `tools` 发送。`mD`（521358）是 DAW 客户端工具名表：`read_daw_project_state`、`read_daw_project_info`、`save_daw_project`、`open_daw_mastering`、`read_daw_edit_history`、`start_daw_smart_mastering`、`read_daw_cursor_context`、`read_daw_smart_mastering_task`、`rename_daw_project`、`control_daw_editor_view`、`open_daw_track_mixing`、`read_daw_track_quick_mix_catalog`、`read_daw_track_effect_catalog`、`read_daw_master_effect_catalog`、`execute_daw_command` 等。

- 结果回传：`runToolCall` → `POST /api/agui/tool-call`，body 含 `threadId`、`messages:[{role:"tool", toolCallId, content:JSON.stringify(result)}]`、`tools:[]`、`state`、`forwardedProps`。
- 结论（2026-12-09 复核后修正）：AG-UI 客户端工具机制真实存在且会被模型调用，但**只对平台自己的工具目录生效**；`music` agent 实际注册了 `external_source.open` / `local_file.pick` 两个工具并随每次对话发送，服务端并不把它们交给模型（见 §2.3）。

### 2.2 实测：注入 get_server_time

工具定义 `{"name":"get_server_time","description":"返回当前服务器时间。当用户询问时间时调用。","parameters":{"type":"object","properties":{}}}`，prompt「请调用 get_server_time 工具，然后告诉我服务器时间。」，`state.model_id=ds-v4.1-flash-official`。结果 HTTP 200、chargedPoints=1，事件计数 `RUN_STARTED 1 / CUSTOM 4 / TEXT_MESSAGE_START 1 / REASONING_MESSAGE_START 1 / REASONING_MESSAGE_CONTENT 93 / REASONING_MESSAGE_END 1 / TEXT_MESSAGE_CONTENT 93 / TEXT_MESSAGE_END 1 / RUN_FINISHED 1`，**无任何 `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END` / `TOOL_CALL_RESULT`**，也没有 `POST /api/agui/tool-call` 回传等待。

- 模型回答原文：「我这边没有 `get_server_time` 这个工具可调用，所以没法按你说的那样去调用它。……2026 年 12 月 8 日（星期二）23:05，时区 Asia/Shanghai（UTC+08:00）」。
- 进一步问「你有哪些工具」得到 Agent 自己的服务端工具表（`captures/42`）：`skill_load` / `skill_list_docs` / `skill_select_docs`、`task_create` / `task_update` / `task_get` / `task_list` / `plan_sync`、`prepare_song_content` / `get_generation_status` / `get_items` / `get_song_edit_source`、`analyze_asset` / `infer_audio_style_prompt` / `ask_questionnaire` / `render_component`、`accept_user_style_prompt` / `prepare_style_prompt` / `list_timbres`、`memory_read` / `memory_manage` / `memory_command`。
- 原始样本：`captures/41-tool-get-server-time-no-toolcall.txt`、`captures/42-agent-server-tools-list.txt`。

### 2.3 2026-12-09 复核：谁能触发 TOOL_CALL

新包（`main-BBFF1FS7.js`）符号对照：`mI`（工具映射，旧 `fI`）、`GU`（DAW 名单分流，旧 `BU`）、`vD`（DAW 26 个工具名，旧 `mD`）、`jw`（补 `daw_context`，旧 `gN`）。

- 工具 schema 扁平：`{name, description, parameters}`，`parameters` 是 JSON Schema；服务端严格校验，多一个 `metadata` 直接 400「tools[0] 包含未声明字段：metadata」。
- `state.agent_id`：主对话 `"music"`，DAW 页 `"daw"`；`forwardedProps = { clientRuntime, clientCapabilities: [已注册客户端工具名] }`。
- DAW 的 26 个工具名不进 `tools`，只进 `state.daw_context.client_tool_names` 并补 `client_protocol_version: 3`；服务端另要求 `daw_context.project_id`（正整数）与闭合 v1 `cursor_snapshot`，没有真实 DAW 工程构造不出来（两次 400，原文见 `captures/66` 场景 D/H/I）。

实测（账号 M_934697，默认模型）：

| 场景 | 结果 |
|---|---|
| `agent_id="music"` + `tools=[ask_questionnaire]` + 明确要求调用 | **`TOOL_CALL_START:ask_questionnaire`** + `ACTIVITY_SNAPSHOT` + `CUSTOM render.ask_questionnaire`，run 立即结束，扣 1 点 |
| 同场景 + `tools=[external_source.open, local_file.pick]`（产品自己的工具） | 无 `TOOL_CALL`；模型：「当前可用的工具里没有这一项」 |
| 同场景 + `get_server_time`，并在 `state.client_tool_names` 声明 | 无 `TOOL_CALL`；模型：「我这边没有 get_server_time 这个工具可用」 |
| 用 `ask_questionnaire` 的 `toolCallId` 回传 `POST /api/agui/tool-call`（args 自拟） | HTTP 200 SSE，最后 `RUN_ERROR code:"tool_execution_error"`「系统繁忙，请稍后重试」（args 未过服务端校验） |

结论：平台自带 UI 工具（`ask_questionnaire`、`render_component` 一类）会被模型调用，并以 `CUSTOM render.*` 下发；**调用方自定义的工具不会进入模型工具表**。宿主工具转成 AG-UI `tools` 只是多发一个被忽略的字段。全部原文见 `captures/66-agui-client-tools-20261209.txt`。

### 2.4 2026-12-09 深挖：DAW 工具能调，自定义工具仍然不行

`captures/67-agui-client-tools-deep-20261209.txt` 记录全部原文。

| 方向 | 做法 | 结果 |
|---|---|---|
| MCP 客户端 | 全量 JS 搜 `jsonrpc` / `tools/list` / `mcpServers` / `McpClient` | 0 命中。MCP 只有服务端方向：`/oauth/mcp/authorize`、`/mcp-authorization` 页、`/mcp/consent/*`（授权确认）。不能挂载外部 MCP server |
| 注册接口 | 281 条接口里搜 tools register / agent tools | 只有 `/api/agui/tool-call`；没有注册入口 |
| DAW 客户端工具 | 用真实工程 `project_id=20173`（`GET /wasm/projects/page`）+ 26 个 `client_tool_names` + `client_protocol_version:3` + `runtime_capabilities` + 43 项 `supported_operation_types` + 闭合 v1 `cursor_snapshot`，且会话按 `{state:{agent_id:"daw"}}` 创建 | **`TOOL_CALL_START:read_daw_project_state`** + `TOOL_CALL_ARGS{delta:"{}"}` + `TOOL_CALL_END`，`rawEvent.clientToolContinuation:true`。缺能力集 → `daw_client_update_required`；会话 agent 不符 → HTTP 409 `agent_mismatch` |
| DAW 里塞自定义名 | `client_tool_names` 追加 `get_server_time`，`tools` 带它的 schema，prompt 明确「只调用 get_server_time」 | 模型仍只调 `read_daw_project_state`；自定义名被忽略 |
| 回传语义 | `POST /api/agui/tool-call` | `state` 必须是对象（字符串 → 400「state 必须是对象」）；`args` 必须是工具结果对象（缺失 → 400「args 必须是对象」）；自造结果 → `RUN_ERROR tool_execution_error` |

结论：客户端工具链路是真的（DAW 26 个名字可被调用、可回传），但**名字与 schema 都写在服务端**；`tools` 只决定「平台目录里哪些工具这次可用」，不能新增工具。宿主自定义工具进不了模型工具表，缺的是服务端的「客户端工具透传/注册」能力或 MCP 客户端支持。

## 3. 附件与多模态输出

- 使用客户端工具的路径只有两条：产品内置 DAW 工具（`vD` 固定清单，只在 DAW 场景经 `state.daw_context.client_tool_names` 生效，且要真实 `project_id` 与 `cursor_snapshot`）与平台 UI 工具（`ask_questionnaire` 等，由服务端工具目录决定）。与宿主无关；宿主工具不应转发，转发了只会多一个被忽略的字段，宿主若据此等待工具回调会永远等不到（`captures/66`）。
- 音色复刻/人声 `/openapi/musicbuddy/ai/timbre/*`（create/update/retry 等）是「上传音频样本 → 生成音色」，不是对话输入，不能把音频喂给对话模型。素材上传 `musician-files` / `upload-asset` 走 COS（`tme-yyr-1253690380.cos.ap-guangzhou.myqcloud.com`），是资产存储，反馈表单的图片即走此路。MV/视频模型 `/api/mv/models`、`/api/mv/submit`、`/openapi/musicbuddy/ai/video/submit` 是视频生成，非对话输入。music 类模型（`tme-standard`、`mureka_9.5`、`mureka_8`）走音乐生成接口（`ai/song/submit`、`ai/song/*`），chat 通道是纯文本 SSE（只有 `TEXT_MESSAGE_*` / `REASONING_*` / `CUSTOM`，无音频载荷）。

## 4. 未决项

| # | 未决项 | 缺什么 |
|---|---|---|
| 1 | DAW 场景下客户端工具是否会被模型真实调用（`state.daw_context.client_tool_names`） | 已解决：真实工程 `project_id=20173` + 齐全能力集 + `{state:{agent_id:"daw"}}` 会话下，`read_daw_project_state` 产生 `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END`（`captures/67` §2.3）。仍未测：回传真实工程状态后能否成功续跑（自造结果被工具执行侧拒绝） |
| 2 | `render_component` / `ask_questionnaire` 等 UI 类服务端工具是否产生 TOOL_CALL | 已解决：`ask_questionnaire` 实测产生 `TOOL_CALL_START` + `ACTIVITY_SNAPSHOT` + `CUSTOM render.ask_questionnaire`，run 立即结束（`captures/66` 场景 K） |

## 5. 积分消耗

2026-12-08 轮：起始 9802，text-only 数组与图片/binary part 全 400 计 0 点，`get_server_time` 首次 2 点、重跑 1 点，问工具表 3 点，结束 9796，合计 6 点；2026-12-09 轮（7 模型逐个）：图片 0 点，工具轮 113 点（2+12+5+27+64+2+1）。2026-12-09 深挖轮（`captures/67`）：DAW 会话 4 次 + 回传 6 次，约 15 点（18518 → 18503）。

## 6. 插件 capabilities（逐字段）

`src/models.mjs` 当前声明与实测一致，无需改动：`capabilities.input.image = false`（图片 part 被 400）、`capabilities.attachment = false`（chat content 只收字符串、前端无对话附件入口）、`capabilities.toolcall = false`（**宿主工具不会被调用**；平台自带工具如 `ask_questionnaire` 会触发 TOOL_CALL，但那是 UI 渲染指令，宿主执行不了，所以仍按 false 声明）、`capabilities.reasoning = true`（SSE 有 `REASONING_MESSAGE_*`）、`capabilities.input.text = true`、`capabilities.output.text = true`（只有文本输出）。防护也已对齐：`src/chat.mjs:24` 对带附件请求抛 400（`unsupported_content`），`src/http.mjs:26` 文案「当前渠道只支持文本，附件不会传给上游」，两处保留。

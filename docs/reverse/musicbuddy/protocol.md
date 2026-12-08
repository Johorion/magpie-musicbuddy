# MusicBuddy 协议逆向报告

- 站点 `https://www.musicbuddy.cn/`；产品 MusicBuddy（腾讯音乐 TME）「音乐人的智能创作平台」；逆向日期 2026-12-08。
- 来源：本轮只有 URL，无桌面端与安装包，前端 JS 为辅助证据（skill 2.1），协议以真实 HTTP/SSE 为准；抓取首页 HTML + 72 个业务 JS（4.5 MB），来自 `https://cdn-y.tencentmusic.com/fe/musicbuddy/base/assets/`。
- 证据等级：抓包实证 / 反编译实证（附文件与字节偏移）/ 配置实证 / 推断 / 未决。产物：本文件、`endpoints.json`（211 条路径 + 28 条实测记录）、`captures/`（28 份原始响应，已去 cookie）、`js/`（15 份关键片段）。
- 已登录实测：本机 Chrome localStorage 的 `musicBuddyHeaderToken`（账号 `M_934697` / accountId `5491211`），只做只读接口与每模型一次最小对话（prompt=`1`），积分 10000→9911（89 点）；令牌值未写入任何产物；已停，不再发付费请求。

## 0. 十项结论摘要

| # | 项 | 结论 | 证据等级 |
|---|---|---|---|
| 1 | 站点性质 | 腾讯音乐（TME）旗下 MusicBuddy，AI 音乐创作平台；核心是「AI 对话 Agent」+ 音乐/歌词/MV/人声/编曲生成；产品名与标题均 `MusicBuddy` | 抓包 + 反编译 |
| 2 | 后端域名与接口 | 同源 `www.musicbuddy.cn` 反代；生产网关 `y.tencentmusic.com`（pre `ypre`、dev/test `ysit`）；211 条 API 路径，5 组：agent-chat / generation / quota-plan / login / other | 抓包 + 反编译 |
| 3 | 聊天接口 | AG-UI（@ag-ui/client `HttpAgent`）走 HTTP SSE，必须先建会话再发；主发送 `POST /api/agui/chat`，恢复 `/api/agui/run-stream`，工具回传 `/api/agui/tool-call`；无 WebSocket；真实 SSE 已抓（含 `RUN_STARTED` / `TEXT_MESSAGE_*` / `REASONING_MESSAGE_*` / `CUSTOM` / `RUN_FINISHED`） | 抓包 |
| 4 | 模型目录 | `GET /api/agui/models` 返回 15 条：music 3、text 5、lyrics 7（5 个 text 同款 + `versea` / `wenqu`）；5 个 text 模型全部实测 200；上下文预算只在 SSE `context_usage_updated.contextWindowTokens` 上报 1048576，模型对象无该字段 | 抓包 |
| 5 | 额度/套餐 | 积分制。`GET /api/points/current` → `{availablePoints,frozenPoints,totalPoints,productId}`（真实 `10000/0/10000/null`）；`productId=null` 即免费版；`totalPoints` 恒等于 `availablePoints + frozenPoints`，是「总量=剩余」，不能当配额上限（§5.3）；套餐走 `/api/products/list?transactionType=SVIP\|POINT_PACKAGE` | 抓包 |
| 6 | 登录态 | 入口 `https://www.musicbuddy.cn/`（200）；方式 QQ、微信（小程序码 + 快速登录）、手机验证码，无邮箱密码；令牌存 `localStorage['musicBuddyHeaderToken']`，请求头 `tme-header-token`；无刷新接口；显示名取 `/openapi/musicbuddy/user/info` 的 `displayName` | 抓包 + 反编译 |
| 7 | 签名与必需头 | 无 sign/nonce/timestamp 签名；必需头只有 `Content-Type` + `tme-header-token`；无 token `090001`、错 token `100010`、缺参 `010001`；`tme-header-trace/herf/feferer/source-platform` 浏览器会发但不校验 | 抓包 |
| 8 | system prompt 首行 | 前端 JS 内未找到官方首行，服务端下发（§8），未核实 | 未核实 |
| 9 | 会话行为 | 新建/列表/历史/改名/删除/标记已读/反馈/取消/编辑均 `POST /api/agui/sessions/*`，body 带 `state`；状态 `Generating/Unread/Failed/PendingConfirm/Read` | 反编译 |
| 10 | 通道清单 | 模型请求入口 = 1 个主 Agent SSE 通道 + 各类直达生成接口（音乐/歌词/音色/MV/数字人/提示词优化）+ MCP OAuth 外链面（§10） | 反编译 + 抓包 |

## 1. 站点性质与产品形态

- 首页标题 `MusicBuddy`，og:title `MusicBuddy 音乐人的智能创作平台`，description `面向音乐人的智能创作平台，灵感创作、精修发行、宣推经营，AI对话全程搞定`，keywords `AI音乐, AI写歌, AI编曲, AI歌词, AI歌曲生成, 音乐生成, 原创音乐, 歌曲创作, 智能编曲, 音乐Agent, 腾讯音乐, 腾讯音乐人`（`captures/01-home.html`）。
- 形态：Vite SPA（`#app` 空壳 + modulepreload），静态资源腾讯云 COS（`x-cos-request-id`、`Server: nginx`），CDN `cdn-y.tencentmusic.com`；前端模块名暴露功能域：`qq-login`、`auth-token-storage`、`musicbuddy-agent-core-generated-client`、`musician-api-generated-client`、`musicbuddy-service-generated-client`、`passport-authorization`、`musician-mini-program-host`、`web-debug-tools`。
- 路由（`js/13-routes.js`，偏移 0）：`/` Guide；`/app` 主应用（`?entry=invite-code`、`?entry=invite-activity`）；`/creation`、`/creation/new`、`/creation/lyrics`、`/creation/:sessionId` 创作；`/song-promotion`、`/business-analysis`、`/inspiration`、`/inspiration/more`、`/toolbox`、`/daw`（`?open=new-project`）、`/works`、`/tutorials`（`/tutorials/category/:categoryCode`、`/tutorials/:tutorialId`）、`/rewards`；`/pages/invite-activity`、`/pages/share/:songId`、`/pages/video-download`、`/pages/singing-avatar-face-result`、`/pages/message-popup-renderer`、`/pages/musicbuddy-wx-fast-login`、`/pages/oauth`、`/pages/oauth/callback`、`/oauth/authorize`、`/oauth/mcp/authorize`、`/pages/mcp-authorization`、`/pages/qq-login`。
- 功能→后端：音乐生成 `/openapi/musicbuddy/ai/song/*`，歌词 `/openapi/musicbuddy/lyric/*`、`/api/creation/lyrics/*`，音色/人声 `/openapi/musicbuddy/ai/timbre/*`，MV/视频 `/api/mv/*`、`/openapi/musicbuddy/ai/video/*`，演唱数字人 `/openapi/musicbuddy/singing-avatar/*`，发行签约 `/openapi/musicbuddy/signing/*`、`/openapi/musicbuddy/song/publish`，DAW `/api/agui/daw/*`。

## 2. 全部后端域名与接口
### 2.1 域名清单

来源：全量 JS 的 `https?://` / `wss://` 字面量，加 `js/11-login-flows.js`、`js/12-qq-login.js`、`js/15-agent-core-path-rewrite.js`。

- 同源反代（抓包）：`https://www.musicbuddy.cn` 前端站点 + `/openapi/*`、`/api/*`、`/passport/*`。
- 网关（配置 + 抓包）：`https://y.tencentmusic.com` 生产 `_se.prod`；`https://ypre.tencentmusic.com` 预发 `_se.pre`；`https://ysit.tencentmusic.com` 开发/测试 `_se.dev` / `_se.test`；映射原文（`main-B_K3Ttqf.js`，偏移约 `_se=`）`_se={dev:"https://ysit.tencentmusic.com",pre:"https://ypre.tencentmusic.com",prod:"https://y.tencentmusic.com",test:"https://ysit.tencentmusic.com"}`。
- 静态资源（抓包）：`https://cdn-y.tencentmusic.com`。
- 第三方（抓包 / 反编译）：`https://graph.qq.com` QQ OAuth（302→200「QQ帐号安全登录」）；`https://mp.weixin.qq.com` 小程序码 `cgi-bin/showqrcode`；`https://ssl.captcha.qq.com` `TCaptcha.js`；`https://authing.tencentmusic.com`（sit `authing-sit`、pre `authing-pre`）OAuth passport 源；`https://open.music.qq.com/imgshare/`（测试 `imgshare-test.y.qq.com`）图片分享上传；`https://y.qq.com/m/download.html` QQ 音乐 App 下载深链。
- `*.invalid`（`musicbuddy.invalid`、`operation.invalid`、`fe-activity.invalid`）是 `new URL(relative, base)` 的占位 base，不是真实服务。
### 2.2 路径前缀重写

来源 `js/14-path-rewrite.js`、`js/15-agent-core-path-rewrite.js`。`musicbuddy-service` 客户端 `baseURL:"/"`，凡 `/api/*` 前置 `/openapi/musicbuddy`；`agent-core` 客户端把集合 `E`（`/api/agui/*`、`/api/asset/*`、`/api/config/*`、`/api/mv/models`）加同一前缀，集合 `k`（`/mcp/consent/*`）加 `/agent/api`，其余原样；`musician-api` 客户端 `baseURL` 为空，`/openapi/musician/*` 原样。结论：`$l("/api/agui/chat")` 实际请求 `https://www.musicbuddy.cn/openapi/musicbuddy/api/agui/chat`，curl 已验证命中网关（`090001`）。
### 2.3 接口全量

`endpoints.json` 收录 211 条路径（去掉两个裸前缀），方法已知 174 条，其余按代码补全；分组：`agent-chat(AGUI)` 22（`/api/agui/*` 聊天/模型/会话/历史/工具/DAW）、`generation` 60+（音乐/歌词/音色/MV/视频/数字人/发行）、`quota-plan` 11（`/api/points/*`、`/api/products/list`、`/api/point-pay/*`）、`login` 20+（`/passport/*`、`/oauth/*`、`/v2/v2/*`、短信、手机登录）、`other` 其余（素材、消息、邀请、NPS、敏感词、wasm 工程）。

## 3. 聊天接口（AG-UI / SSE）

来源 `js/04-agui-event-types.js`、`js/05-agui-sse-parser.js`、`js/06-agui-run-input.js`。
### 3.1 端点

| 用途 | 方法 | 真实 URL | 证据 |
|---|---|---|---|
| 主发送（每轮） | POST | `/openapi/musicbuddy/api/agui/chat` | 反编译（`run()`，偏移 1296131） |
| 恢复运行（断线续跑） | POST | `/openapi/musicbuddy/api/agui/run-stream` | 反编译（`resumeRun()`） |
| 工具结果回传 | POST | `/openapi/musicbuddy/api/agui/tool-call` | 反编译 |
| 编辑消息后重发 | POST | `/openapi/musicbuddy/api/agui/sessions/message/edit` | 反编译 |
| 取消运行 | POST | `/openapi/musicbuddy/api/agui/sessions/cancel` | 反编译 |

三个 AG-UI 入口是同一个 `HttpAgent`（类 `wIe`）实例，行为一致。必须先建会话：对未创建的 `threadId` 发 chat 返回 HTTP 404 `{"ok":false,"error":{"type":"unknown_session","message":"会话不存在、已过期或不属于当前用户"}}`（抓包）；正确顺序是 `POST /api/agui/sessions/create`（body `{"state":{}}`）→ `{"ok":true,"session":{"id":"<uuid>"}}`，再以该 id 作 `threadId`。
### 3.2 请求头

```
Content-Type: application/json · Accept: text/event-stream
tme-header-token: <localStorage['musicBuddyHeaderToken']>
tme-header-herf: <location.href> · tme-header-feferer: <sessionStorage['lastrefer'] 或 referrer> · tme-header-trace: <32 位 hex> · tme-source-platform: 10
X-MusicBuddy-Client-Version: 20261204T111152301Z · Origin: https://www.musicbuddy.cn · Referer: https://www.musicbuddy.cn/
```

来源 `js/01-request-client-interceptor.js`（偏移 47498）。只有 `tme-header-token` 是关键鉴权头，其余浏览器发但服务端不校验（§7.2）。
### 3.3 请求体（AG-UI RunAgentInput）

来源 `js/06-agui-run-input.js`（zod 模型 `N1e` 偏移 938300，`prepareRunAgentInput` 偏移 1068799）。

```
threadId, runId, parentRunId?, state: { getRunState() + agent_id }, messages: [过滤 role=activity],
tools, context: [], forwardedProps: { clientRuntime, clientCapabilities }, resume: [{ interruptId, status, payload }]
```

`messages` 角色集合 `developer/system/assistant/user`（另含 tool），编译期枚举 `gG`。模型选择在 `state.model_id`：实测 `{"model_id":"glm-5.3"}` 生效（答案风格改变、按该倍率计费：默认 ds-v4.1 扣 2 点，glm-5.3 扣 15 点）；前端由 `model_selection[text]` 解析成 `model_id`（`QDe`，偏移 1148650）。实测请求 HTTP 200 走 SSE，完整 9108 字节流见 `captures/14-chat-sse-default-model.txt`。
### 3.4 SSE 帧格式

来源 `js/05-agui-sse-parser.js`（偏移 1050200）。流按 `\n\n` 切帧；帧内每行以 `data:` 开头则去掉开头 5 字节、再去一个可选空格，多行 `data:` 用 `\n` 拼接后 `JSON.parse` 成 `{type, ...}`，解析失败即抛错。无 `event:` 字段，无 `[DONE]` 结束标记，流在 HTTP 连接关闭时结束。实测每帧还带一行 `id: <毫秒时间戳>-<序号>`，客户端只取 `data:` 行、忽略 `id:`。

```
id: 1796736504716-0
data: {"type":"RUN_STARTED","timestamp":1796736504720,"threadId":"...","runId":"..."}
```

### 3.5 事件类型（AG-UI @ag-ui/core）

来源 `js/04-agui-event-types.js`（偏移 940560）。全集：

```
TEXT_MESSAGE_START/CONTENT/END/CHUNK · TOOL_CALL_START/ARGS/END/CHUNK/RESULT · THINKING_START/END · THINKING_TEXT_MESSAGE_START/CONTENT/END
STATE_SNAPSHOT/STATE_DELTA/MESSAGES_SNAPSHOT · ACTIVITY_SNAPSHOT/ACTIVITY_DELTA · RAW/CUSTOM · RUN_STARTED/RUN_FINISHED/RUN_ERROR · STEP_STARTED/STEP_FINISHED
REASONING_START/REASONING_MESSAGE_START/CONTENT/END/CHUNK/REASONING_END/REASONING_ENCRYPTED_VALUE
```

应用自定义 `CUSTOM`：`musicbuddy.plan_state`（`schemaVersion:1`，含 `agentId/planId/revision/changeType/goal/status/activeStepKey`），同步「创作计划」状态。全量 JS 无 `new WebSocket`、无 `wss://`，长连接只有 HTTP SSE。未登录实测 `POST /openapi/musicbuddy/api/agui/run-stream`（空 token）→ HTTP 200 `{"code":"090001","message":"数据异常，请稍候重试"}`：端点存在、方法正确、只缺鉴权（`captures/03-agui-run-stream-noauth.txt`）。
### 3.6 真实一次对话的事件序列

prompt=`你好，请用一句话介绍你自己`，默认模型，HTTP 200，SSE 9108 字节（`captures/14-chat-sse-default-model.txt`）：

```
RUN_STARTED → CUSTOM musicbuddy.assistant_reply → TEXT_MESSAGE_START → REASONING_MESSAGE_START → REASONING_MESSAGE_CONTENT×15 → REASONING_MESSAGE_END
→ TEXT_MESSAGE_CONTENT×42 → TEXT_MESSAGE_END → CUSTOM musicbuddy.run_billing_summary{status:"settled", chargedPoints:2, frozenPoints:0, breakdown{agentModelPoints:2, toolModelPoints:0, toolPoints:0}}
→ CUSTOM session_title_generated{title:"助手自我介绍"} → CUSTOM context_usage_updated{usedInputTokens:26065, contextWindowTokens:1048576, revision:1} → RUN_FINISHED
```

思考走 `REASONING_MESSAGE_*`、正文走 `TEXT_MESSAGE_*`，都是 delta 流式；计费、标题、上下文用量都以 `CUSTOM` 下发（`musicbuddy.assistant_reply`、`musicbuddy.run_billing_summary`、`session_title_generated`、`context_usage_updated`）；标题由服务端自动生成，插件无需管；`contextWindowTokens = 1048576`，`usedInputTokens` 含系统提示与历史（本例 26065 token，说明服务端注入较大系统上下文）。

### 3.7 客户端工具（AG-UI tools / TOOL_CALL）

来源 `main-BBFF1FS7.js`（旧包对应 `fI` / `BU` / `mD` / `gN`），实测 `captures/66`、`captures/67`。

| 项 | 结论 |
|---|---|
| 工具形状 | `RunAgentInput.tools[] = {name, description, parameters}`，`parameters` 是 JSON Schema；**不是** OpenAI 的 `function` 包装。多带 `metadata` 等服务端返回 400「tools[0] 包含未声明字段：metadata」 |
| 放哪 | 非 DAW 的客户端工具进 `tools`；26 个 DAW 工具名（`vD`）不进 `tools`，只进 `state.daw_context.client_tool_names` 并补 `client_protocol_version: 3` |
| 场景键 | `state.agent_id`：主对话 `"music"`，DAW 页 `"daw"`。**会话必须按同一 agent 创建**：用 `{state:{}}` 建的会话再发 daw 请求 → HTTP 409 `agent_mismatch`「当前会话属于 music Agent，不能切换为 daw」。`forwardedProps = {clientRuntime, clientCapabilities:[已注册客户端工具名]}`，`clientRuntime` web 端为 `"web"` |
| 谁会被调用 | 只有平台自己的工具：music 场景 `ask_questionnaire` 触发 `TOOL_CALL_START`；DAW 场景（真实 `project_id` + 齐全能力集）`read_daw_project_state` 触发。产品自己注册的 `external_source.open`、自定义 `get_server_time` 都不进模型工具表；把 `get_server_time` 塞进 DAW 的 `client_tool_names` 也无效，模型仍只调 `read_daw_project_state`（`captures/67` §2.4） |
| 帧形态 | UI 工具（`ask_questionnaire`）：`TOOL_CALL_START` → `ACTIVITY_SNAPSHOT` → `TOOL_CALL_END` → `CUSTOM render.<tool>`，无 `TOOL_CALL_ARGS`，run 立即结束。DAW 工具：`TOOL_CALL_START{rawEvent.clientToolContinuation:true}` → `TOOL_CALL_ARGS{delta:"{}"}` → `TOOL_CALL_END`，run 结束等待客户端回传 |
| 结果回传 | `POST /api/agui/tool-call`，body `{threadId, runId, tool_name, tool_call_id, args, state, user_message}`。`state` **必须是对象**（字符串 → 400「state 必须是对象」）；`args` **必须是工具结果对象**（缺失 → 400「args 必须是对象」）；`runId` 用 toolCallId 或原 runId 都接受 |
| DAW 门槛 | `daw_context` 必须 `project_id`（正整数）+ `client_protocol_version: 3` + 26 个 `client_tool_names` + `runtime_capabilities`（`daw.runtime-control@1` / `daw.cursor-read@1` / `daw.ai-confirmed-source@1`）+ `supported_operation_types`（43 项 `xxx@1`）+ 闭合 v1 `cursor_snapshot`；缺项返回 `daw_client_update_required`。`project_id` 从 `GET /openapi/musicbuddy/wasm/projects/page` 取 |
| MCP | MusicBuddy 只做 MCP **服务端**（`/oauth/mcp/authorize` + `/mcp/consent/*` 授权页）；全量 JS 无 `jsonrpc` / `tools/list` / `mcpServers`，不能挂载外部 MCP server |
| 注册接口 | 不存在。281 条接口里与工具相关的只有 `/api/agui/tool-call`；没有 tools 注册入口，服务端不为未知名字生成 schema |
| 对插件的含义 | 宿主自定义工具转成 `tools` 只会被静默丢弃，宿主等不到工具回调；不要把 TOOL_CALL 映射成 OpenAI `tool_calls` |

## 4. 模型目录
### 4.1 接口与对象

来源 `js/07-agui-models.js`（加载器 `GMe` 偏移约 1301200，归一化 `zMe`；分类枚举偏移 1143400）。`GET /openapi/musicbuddy/api/agui/models`，`cache:"no-store"`，响应 `{ "models": [ ModelObject ] }`；ModelObject 字段 `id`、`label`、`category`（`music`/`text`/`lyrics`）、`isDefault`、`availability`（`"unavailable"` 不可选）、`description` / `description_detail`、`iconUrl`、`costMultiplier`、`tags`、`metrics`；分类显示名 `music→"音乐"`、`text→"对话"`、`lyrics→"作词"`（`dI`），用户可选 `zu=[text, lyrics]`；倍率即 `costMultiplier`，对应 magpie 的 `rate`。
### 4.2 其它模型/生成配置接口
`GET /api/mv/models`（MV/视频模型）、`GET /openapi/musicbuddy/ai/song/creation-config`（音乐创作配置）、`GET /openapi/musicbuddy/aigc/platform/listConfig`（AIGC 平台配置）、`GET /api/points/tools/price`（各工具积分单价）。
### 4.3 真实模型目录

`GET /api/agui/models` 已登录实测返回 15 条（`captures/13-models-authenticated.json`），`availability` 全部 `available`。

| category | id | label | 默认 | 倍率 | tags |
|---|---|---|---|---|---|
| music | `tme-standard` | 未音 | 是 | 1.0 | value |
| music | `mureka_9.5` | Mureka 9.5 | 否 | — | new |
| music | `mureka_8` | Mureka 8 | 否 | — | — |
| text | `ds-v4.1-flash-official` | DeepSeek V4.1 Flash | 是 | 0.1 | value(性价比最高) |
| text | `glm-5.3` | GLM-5.3 | 否 | 0.6 | expensive(限时优惠) |
| text | `tokenhub-glm-5.3-flash-conversation` | GLM-5.3 Flash | 否 | 0.12 | expensive(限时优惠) |
| text | `tokenhub-kimi-k3.1-pro` | Kimi-K3.1 Pro | 否 | 1.86 | — |
| text | `kimi-k2.8-preview` | Kimi-K2.8 Preview | 否 | 0.9 | — |
| lyrics | `versea` | 词海 | 是 | 0.1 | value(华语更强) |
| lyrics | `wenqu` | 文曲 | 否 | 0.1 | value(妙笔生花) |

5 个 text id 在 `lyrics` 分类重复出现，label、倍率、tags 与 text 行相同；去重后独立 id 共 10 个（music 3、text/lyrics 共用 5、lyrics 独有 `versea` / `wenqu`）。

### 4.4 每模型最小请求实测

对 5 个 text 模型各发一次 `prompt="1"` 的最小对话（`state.model_id=<id>`），均 HTTP 200（`captures/15-model-probe-summary.txt`）：

| model_id | HTTP | chargedPoints | contextWindowTokens | SSE 字节 |
|---|---|---|---|---|
| `ds-v4.1-flash-official`（0.1x） | 200 | 2 | 1048576 | 9108 |
| `glm-5.3`（0.6x） | 200 | 15 | 1048576 | 6113 |
| `tokenhub-glm-5.3-flash-conversation`（0.12x） | 200 | 5 | 1048576 | 5878 |
| `kimi-k2.8-preview`（0.9x） | 200 | 5 | 1048576 | 8496 |
| `tokenhub-kimi-k3.1-pro`（1.86x） | 200 | 62 | 1048576 | 8984 |

- 5 个 text 模型全部可用，无 4xx/5xx，无需特殊参数；`contextWindowTokens` 恒 1048576，是 Agent 上下文预算而不是各模型声明的上下文，`limit.context` 按 1M 记。失败的归因规则：先建基线（同接口 + 已知可用模型），按错误体分类，不用单一错误码判死（skill 4.5）。
- `limit.output` 不可按 API 定值：body 顶层 `max_tokens` / `max_completion_tokens` 被忽略（设 8 仍输出 1060 / 1755 / 1942 / 1211 字符完整长文），bundle 内无输出长度参数；自然输出实测下界 28,892 字符（1..6000 每行一个整数，6000 行无缺、`RUN_FINISHED`、无截断，约 1.2–1.3 万 token），更大任务由模型自限拒答，清单取 32768 保守值（`measurements.md` §2）。
- 计费按倍率浮动（2 / 5 / 15 / 62 点），`run_billing_summary.breakdown.agentModelPoints` 即文本模型消耗；lyrics 类 `versea` / `wenqu` 已实测可走 `/api/agui/chat`（均 200、有 `TEXT_MESSAGE_CONTENT` 与 `RUN_FINISHED`、扣 2 / 1 点，`measurements.md` §4），music 类未发对话请求（走音乐生成接口，会触发音乐生成计费，`measurements.md` §7）。

## 5. 额度 / 套餐

### 5.1 接口

来源 `js/09-points-products.js`、`js/10-products-list.js`。

| 接口 | 方法 | 返回 |
|---|---|---|
| `/api/points/current` | GET | `data.availablePoints`、`data.frozenPoints`、`data.totalPoints`、`data.productId` |
| `/api/points/upcoming-expirations` | GET | `{items:[{expireDate, daysRemaining, ...}], windowDays, totalExpiringPoints}` |
| `/api/points/rules`、`/api/points/reward-rules`、`/api/points/consumptions`、`/api/points/tools/price` | GET（部分带 params） | 积分规则、奖励规则、积分流水、各工具单价 |
| `/api/products/list?transactionType=SVIP\|POINT_PACKAGE` | GET | 会员套餐列表、积分包列表 |
| `/api/point-pay/orders` | POST `{productId}` | `{orderNo, amount(分), payUrl, productName}` |
| `/api/point-pay/orders/detail?orderNo` | GET | `{orderNo, payStatus, deliverStatus, completed}` |

### 5.2 套餐对象字段

`/api/products/list` 对象：`id, productCode, productName, description, transactionType, productTier, displayPrice, durationMonths, billingMode, billingCycleDays, currentlyInUse, giftPoints, discountText, benefits[]`；`benefits[]` 为 `{benefitName, iconUrl, subBenefit, badgeName, highlightText, tooltipText}`；`billingMode` 含 `Recurring`（连续包）。

### 5.3 额度语义（对额度卡片的含义）

- 消耗前样本（本轮 curl）：`{"code":"0","message":"success","data":{"availablePoints":10000,"frozenPoints":0,"totalPoints":10000,"productId":null}}`；消耗后 `9911/0/9911`（`captures/16-points-current-authenticated.txt`）。
- `totalPoints` 恒等于 `availablePoints + frozenPoints`，是「总量 = 剩余」而不是配额上限；拿它当 `limit` 画进度条会让使用率恒 0%。额度卡片只用余额：`availablePoints` 进 `balance`，`frozenPoints > 0` 加冻结窗口，`totalExpiringPoints > 0` 加 `aside` 过期窗口（`src/quota.mjs` 的 `pointsWindows`）；余额随消耗递减见 `measurements.md` §1（9904 → 9823）。
- `productId=null` = 免费版，非空时匹配 `/api/products/list` 得套餐名；过期响应 `{windowDays:31, totalExpiringPoints:0, calculatedAt, items:[]}`，积分有 31 天过期窗口（`captures/17-points-expirations-authenticated.txt`）；真实额度随对话递减，本轮 10000→9911（`captures/15-model-probe-summary.txt`）。

### 5.4 账号字段（`/openapi/musicbuddy/user/info`）

样本 `captures/18-user-info-authenticated.txt`：`{"code":"0","data":{"accountId":5491211,"blacklisted":false,"hasLogo":false,"userStatus":50,"phone":"+86*<masked>","displayName":"M_934697","featureKeys":["MUSICBUDDY_ACCESS"],"phoneBound":true}}`。显示名取 `displayName`；其余 `accountId`、`phone`（服务端已脱敏）、`phoneBound`、`blacklisted`、`hasLogo`、`userStatus`、`featureKeys`。`/v2/v2/account/userInfo` 在 `www.musicbuddy.cn` 返回 SPA HTML（不在 `/openapi` 前缀下），不能作账号接口。

### 5.5 每日登录奖励（`POST /api/session/bootstrap`）

- 接口：`POST /api/session/bootstrap`，body `{}`，响应 `{"code":"0","message":"success","data":null}`。
- 发放：当天第一次 bootstrap 时，服务端自动发 `DAILY_LOGIN`（`rewardPoints=1000`、`validityDays=1`、`frequencySummary=每个账号每天奖励一次`）。`captures/65` 实测：bootstrap 前余额 17518 / 流水 158 条，调用后 3 秒内变成 18518 / 159 条，新增 `2026-12-09 15:37:30 GRANT +1000 每日登录MusicBuddy赠送`。
- 去重：同一业务日再调一次 bootstrap，余额与流水都不变（`captures/65` 实验 B）；服务端按业务日判重。
- 资格：当天新注册的账号不另发每日登录（`captures/65` 实验 C，账号 M_469465）。资格由服务端判定，客户端不判断。
- 业务日：Asia/Shanghai。前端 `Qa(e)` 用 `Zr=480`（分钟）与 `cn=1440*6e4` 取当天 00:00 的毫秒值，`bootstrapSession()` 以它为键，同一天只发一次。
- 触发点：`Sst` 传 `bootstrapOncePerBusinessDay: true`，会话建立时调一次；`e0e()` 在 `visibilitychange` / `focus` 时若跨了业务日再调一次（长时间开着的页面也会补发）。
- 没有签到：157 个 JS 全量提取 246 条接口，points 域只有 `current` / `consumptions` / `reward-rules` / `rules` / `tools/price` / `upcoming-expirations`；全 bundle「签到」0 命中，也没有 checkin / sign / daily-login / task / claim 接口。`/api/points/checkin`、`/api/points/daily-login`、`/api/reward/daily-login` 等一律返回 `090013 该接口禁用`（未知路由的统一回答）。
- 对插件的含义：登录或读额度时发一次 bootstrap（每业务日每账号一次）即可拿到当日份额；没有任何需要用户点击的领取动作。

## 6. 登录态

### 6.1 登录入口

curl -iL 实测：`https://www.musicbuddy.cn/` 200（SPA 首页，Set-Cookie `tgw_l7_route`）；`/pages/qq-login`、`/oauth/authorize`、`/login` 均 200（SPA 路由）；`https://y.tencentmusic.com/oauth/authorize` 404（`/oauth/*` 是前端路由）。登录入口用 `https://www.musicbuddy.cn/`，SPA 内部跳转各渠道。
### 6.2 登录方式（全部）

来源 `js/11-login-flows.js`、`js/12-qq-login.js`：

1. QQ（配置 + 抓包）：弹窗 `https://graph.qq.com/oauth2.0/authorize?response_type=code&client_id=1905540601&state=13ad78adakdrf4r90fdg&display=pc&redirect_uri=https://www.musicbuddy.cn/pages/qq-login`（窗口名 `musicbuddy-qq-login`，720×620）；curl 实测 302 → `graph.qq.com/oauth2.0/show?which=Login&...` → 200「QQ帐号安全登录」；回调换令牌 `POST /passport/v1/qqunion/login` body `{code, redirectUri, namespace:"musicbuddy"}`。
2. 微信小程序码扫码（抓包，公开）：`GET /passport/v1/common/getReqId?businessType=wxlogin` → `data="wxlogin_<32hex>"`；`POST /passport/v1/wx/createMpQRCode` body `{action_info:{scene:{scene_str:"<reqId>"}}, action_name:"QR_STR_SCENE"}` → `https://mp.weixin.qq.com/cgi-bin/showqrcode?ticket=...`；轮询 `POST /passport/v1/qrCode/login` body `{reqId}` → token。
3. 微信小程序快速登录（配置）：`GET /passport/v1/wx/quickAppLogin?code=&loginType=1&tenant=musician&namespace=musicbuddy` → token。
4. 手机验证码（反编译 + 抓包）：先过腾讯验证码 `https://ssl.captcha.qq.com/TCaptcha.js`（appid 按域名：`musicbuddy.cn`→`25204103`、pre→`25205111`、sit→`25204654`）；`POST /openapi/musicbuddy/sms/verifycode/sendByPhoneVerify`（空 body 实测 `010001 请求参数不能为空`）、`POST /openapi/musicbuddy/check/phone`、`POST /openapi/musicbuddy/mobile/login` body `{phone, identifycode}` → token、`POST /openapi/musicbuddy/mobile/loginBind`（换绑/绑定）。
5. 无邮箱/密码登录：登录相关 JS 中 `email` / `password` grep 无命中。

### 6.3 令牌与存储

令牌 `localStorage['musicBuddyHeaderToken']`（`auth-token-storage-2R4niJDx.js`，常量 `w="musicBuddyHeaderToken"`）；账号 `localStorage['musicBuddyHeaderToken:account']` = `JSON {token, accountId}`；请求头常量 `A="tme-header-token"`；草稿 referrer `sessionStorage['lastrefer']`；Cookie 只有 `tgw_l7_route`（网关负载路由，非鉴权，`sameSite=None; Secure`）。

### 6.4 令牌刷新

未发现刷新接口：`/oauth/token` 是 MCP OAuth 的授权码换令牌（`grant_type=authorization_code` + PKCE），不是登录态续期。token 失效时客户端按 `100007/040003/090001`（`Wt` 集合）清 session 并 `onUnauthorized`；magpie 侧无 refresh，靠浏览器重新登录取新令牌。

## 7. 签名与必需头

### 7.1 无签名
全量 JS 无请求签名（`sign`/`nonce`/`timestamp` 均不参与鉴权；命中的 `sign` 是分享链接参数、`nonce` 是 CSP、`signature` 是分享预览），鉴权只靠 `tme-header-token`。
### 7.2 用错误码区分（实测）

- 公开接口不带自定义头 → `{"ok":true,...}`（自定义头非必需）；`GET /api/agui/models` 无 token → `090001`（缺 token）；`GET /api/points/current` 带 `tme-header-token: BOGUS` → `100010`（token 无效）；`POST .../run-stream` 无头 → `090001`；`POST .../sms/...` 空参数 → `010001`（参数错误）。

无「签名错误」类失败，只有「缺/错 token」与「参数错误」；`tme-header-trace/herf/feferer/source-platform/X-MusicBuddy-Client-Version` 是浏览器行为头，服务端不强制。magpie 必发头：`Content-Type: application/json`、`tme-header-token: <token>`、`X-MusicBuddy-Client-Version: 20261204T111152301Z`（可选，建议带）、`Accept: text/event-stream`（仅 SSE）。

## 8. system prompt 首行

- 前端 bundle 内未找到官方首行，服务端在 `/api/agui/chat` 处理时注入、前端不可见。已查：`main-B_K3Ttqf.js` 全量 `You are` / `你是` / `systemPrompt` / `system_prompt` 只命中 React Router 报错文案与「你是否已填写过邀请码」；72 个 JS 内无 `system` role 身份句常量；`config/public-options?scene_code=guide_prompt` 返回「创作提示词模板」（`extra_config.prompt`，描述歌曲风格），不是对话 system prompt（`captures/05-public-options-guide_prompt.json`）。
- 结论：未核实。拿到登录态后可在 `MESSAGES_SNAPSHOT` / `REASONING_*` 或首帧尝试捕获，不保证下发；不编造首行。

## 9. 会话行为

来源 `js/08-agui-sessions.js`。

| 动作 | 方法 | URL | Body |
|---|---|---|---|
| 新建会话 | POST | `/api/agui/sessions/create` | `{"state":{}}` → `{"ok":true,"session":{"id":"<uuid>"}}` |
| 会话列表 | POST | `/api/agui/sessions` | `{limit(默认10), state, title?, cursor?}` → `{ok, sessions[], total}` |
| 会话历史 | POST | `/api/agui/history` | `{threadId, limit, state, cursor?}` → `{ok, session, events, ...}` |
| 改名 / 删除 / 标记已读 / 消息反馈 / 取消运行 / 编辑重发 | POST | `/api/agui/sessions/rename`、`/delete`、`/read`、`/sessions/message/feedback`、`/sessions/cancel`、`/sessions/message/edit` | `{threadId, title?, state, readUntil?}`；messageId + reaction；`{task_id, threadId, state}`；threadId + 消息 |

- 会话条目 `{id, title, preview, updatedAt, status}`，`status` 枚举 `Generating` / `Unread` / `Failed` / `PendingConfirm` / `Read`；`GET /api/agui/sessions` 返回 `090013 该接口禁用`，列表必须用 POST；建会话 `state.agent_id` 只接受 `daw` / `music` / `mv`（传 `default` 报错），文本对话不传 agent_id（`captures/19-session-create.txt`）。
- 标题由服务端自动生成（`session_title_generated`），插件不需要生成。每轮在已有 `threadId` 上继续；流式中再发（steer / queue / 中断）代码有 `queryActiveRun`、`resumeRun`、`cancelRun`，语义未决（§11 第 3 项）。

## 10. 通道清单（所有可能发模型请求的入口）

| # | 入口（前缀 `https://www.musicbuddy.cn/openapi/musicbuddy`） | 鉴权 | 模型来源 | 调用方 | 实测状态 |
|---|---|---|---|---|---|
| 1 | `POST /api/agui/chat` | `tme-header-token` | `/api/agui/models`（text） | 网页 Agent 对话 | 200（§3.6） |
| 2 | `POST /api/agui/run-stream` | 同上 | 同上 | 断线恢复/续跑 | 未登录 `090001`（`captures/03`） |
| 3 | `POST /api/agui/tool-call` | 同上 | — | 客户端工具结果回传 | 端点确认 |
| 4 | `POST /ai/song/submit`、`/ai/song/prompt/optimize`、`/lyric/generate`、`/api/creation/lyrics/submit`、`/api/creation/lyrics/audioStyle/submit` | 同上 | 音乐/作词 | 创作与音乐生成 | 未测 |
| 5 | `POST /ai/timbre/*`（create/update/retry/…）、`/api/lyrics/refine`、`/api/lyrics/polish` | 同上 | 音色/人声、LLM | 人声复刻、提示词优化 | 未测 |
| 6 | `POST /ai/video/submit`、`/api/mv/submit`、`/singing-avatar/*`、`/ai/video/singingAvatar/*` | 同上 | MV/视频/数字人 | MV 与演唱数字人 | 未测 |
| 7 | `GET/POST /oauth/*`、`/agent/api/mcp/consent/*` | OAuth（PKCE） | — | 第三方 MCP 客户端接入 Agent | `/oauth/authorize` 200；`y.tencentmusic.com/oauth/authorize` 404 |

- 所有生成请求最终进同一个后端 Agent（`/api/agui/*`）或各生成微服务，鉴权统一 `tme-header-token`；文本聊天插件只需 #1，恢复用 #2。MCP（#7）是 MusicBuddy 作为 OAuth+MCP Provider 的对外面（`/oauth/authorize`→`/oauth/authorize/confirm`→`/oauth/token`，PKCE `authorization_code`），不是网页内部通道。

## 11. 未决项

已解决：模型目录与 id、计费与上下文、额度字段与样本、`totalPoints` 语义、账号显示名、真实 SSE 帧、模型选择落点（`state.model_id`）、建会话流程、`limit.output` 不可设（下界 28,892 字符）、lyrics 类走 chat。

| # | 未决项 | 缺什么 | 下一步 |
|---|---|---|---|
| 1 | system prompt 首行 | 服务端注入，前端与 SSE 都不下发原文（SSE 只有模型自述，属生成内容） | 保持未核实 |
| 2 | `limit.output` 硬上限 token 数 | 协议不接受输出长度参数，只能给自然输出下界 28,892 字符，更大任务模型拒答 | 保留 32768 并注明下界 |
| 3 | 流式中再发消息语义（steer/queue/中断） | 需专门场景 | 运行中再发一条并观察 |
| 4 | music 类模型（`tme-standard`、`mureka_9.5`、`mureka_8`）的对话表现 | 走音乐生成接口，发请求触发音乐生成计费，未测 | 纯文本对话不需要；接音乐生成另建 `ai/song/submit` 协议 |
| 5 | 各模型单独的真实上下文（是否都为 1M） | `contextWindowTokens` 恒 1048576，疑似 Agent 预算 | 需上游文档或长文本压测 |

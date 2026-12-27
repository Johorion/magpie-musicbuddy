# MusicBuddy 协议与错误处理

逆向结论见 `docs/reverse/musicbuddy/protocol.md`。本文记录当前实现的行为契约与未补齐项。

## 状态码与错误体

| 上游情况 | 插件返回 |
|---|---|
| 非 2xx（含 401/403/404/429/5xx） | 原状态码、原始响应正文、`content-type`、`Retry-After` 原样透传，不改写状态码，不替换为本地文案 |
| 401 且业务码或正文有登录失效证据（`090001` / `100010` 或登录失效原文） | 401，加 `X-Magpie-Sign-In: expired`，正文仍为上游原对象 |
| 裸 401（无登录失效证据） | 401，不加 `X-Magpie-Sign-In` |
| 402 | 402，加 `X-Magpie-Sign-In: kept` |
| 403 / 404 / 429 / 5xx | 原状态原样透传，不添加登录头；404 `unknown_session` 仍触发重建会话重试一次 |

HTTP 200 但响应体是业务错误时按语义转码，文案保留上游 `error.message` / `message` / `msg` 原文（截断）：

| 业务码 / 语义 | 状态 |
|---|---|
| `090001` / `100010` 登录失效 | 401 + `X-Magpie-Sign-In: expired` |
| `010001` 参数错误 | 400 |
| `unknown_session` | 404（并保留内部 `sessionMissing` 标记用于重建会话） |
| `090037` 网关路由超时 | 503 |
| 上游原文命中积分/额度不足 | 402 + `X-Magpie-Sign-In: kept` |
| 其他业务错误 | 502，文案用上游原文；上游 HTTP 429/5xx 时保留原状态 |

## 用量

上游 AG-UI SSE 不返回 token `usage` 字段；插件响应不写 `usage`，也不填固定 `{prompt_tokens:0, completion_tokens:0, total_tokens:0}`。流式与非流式均省略 `usage` 字段。

## 模型限额

- `limit.context = 1048576`：来源是真实 SSE `CUSTOM context_usage_updated.contextWindowTokens = 1048576`（`docs/reverse/musicbuddy/protocol.md` §4.4、抓包实证）；这是 Agent 上下文预算，5 个 text 模型实测上报均为此值。
- `limit.output = 32768`：**保守值，未实测**。上游不接受 `max_tokens` / `max_completion_tokens` 参数，自然输出实测下界约 28,892 字符（1.2–1.3 万 token），更大任务由模型拒答；未测到 32768 上限（`docs/reverse/musicbuddy/protocol.md` §4.4、`measurements.md` §2）。宿主需要 `limit`，故保留该保守值，不作为实测结果。

## 套餐名

- `productId` 为空 / `null` / `undefined` 时，`resolvePlanName` 返回 `undefined`，`readUsage` 与登录 metadata 都不写 `plan`。
- 逆文档 `protocol.md` §5.3 的「`productId=null` = 免费版」是对抓包的推断说明，不是上游 `productName` 字段；`/api/products/list` 只返回付费商品 `productName`，没有官方免费版显示名证据，因此不编造「免费版」。
- `productId` 非空时从 `/api/products/list?transactionType=SVIP|POINT_PACKAGE` 取 `currentlyInUse=true` 的 `productName`；两次接口失败或没有 active 产品时返回 `undefined`，不写 `plan`。

## 视频 / MV 缺口

`/openapi/musicbuddy/ai/video/*`、`/api/mv/*` 出现在前端 JS 与 `endpoints.json` 清单（`protocol.md` §10），2026-12-16 复核 `endpoints.json`：`/api/mv/models`、`/api/mv/submit`、`/openapi/musicbuddy/ai/video/submit` 等条目只有 path/method/group/auth，没有请求体、响应字段、轮询或计费契约；宿主 `/v1/videos` 对接形状也未验证。按「不编造接口/字段」保留缺口：不实现视频端点、不猜字段；缺口说明留在本节与 `docs/parity.md`。

## 本地策略

- 不支持的端点返回 404（`ERROR_TEXT.unsupportedEndpoint`）。
- 空消息、非文本附件、只输出音频模型直接走 chat 返回 400（参数校验 / 能力边界）。
- 未登录（无 token）返回 401 + `expired`，不发送上游请求。


## 模型能力字段（2026-12-16）

- 文本模型：`modalities={input:["text"],output:["text"]}`，`tool_call=false`、`reasoning=true`、`attachment=false`，`capabilities` 同值；`limit={context:1048576,output:32768}`（output 为保守值）。
- 音频模型（`tme-standard`、`mureka_9.5`、`mureka_8`）：`modalities={input:["text"],output:["audio"]}`，`output.audio=true`、`output.text=false`，`tool_call=false`，不写 `limit`；`/v1/audio/speech` 走 `generate_song`（300 积分/首）。
- 工具：`capabilities.toolcall=false` 有实测依据；`ds-v4.1-flash-official` 带 `get_server_time` tools 返回 200 `finish_reason=stop`、无 `tool_calls`（2026-12-16）。

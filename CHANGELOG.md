# CHANGELOG

## 0.4.0 — 2026-12-27 模型命名、提示词工具桥接、零产出安全误拦截重试

### 模型公共标识
- 公开 id 与上游 raw id 分离：`ds-v4.1-flash-official` → `deepseek-v4.1-flash-1214`，`tokenhub-kimi-k3.1-pro` → `kimi-k3.1-pro`，`tokenhub-glm-5.3-flash-conversation` → `glm-5.3-flash`；旧 raw id 仍可请求。
- 公开 id、旧别名、raw id 都可请求；发往上游统一用 raw id，响应回显统一为公开 id。
- 未知新模型自动去掉 `tokenhub-` 前缀与 `-conversation` 后缀，并从实时目录记住 raw id。
- 文本/歌词模型上限按展示标准归一为 `1,000,000`；显示名包含公开 id 字母数字指纹，方便宿主去重；去掉「（作词）」后缀。
- 文本/歌词模型声明支持工具与推理；音频/音乐模型保持只输出音频。

### 提示词工具桥接
- 请求携带 `tools` 或工具历史时默认开启：把工具清单写进第一条用户消息的 `<client_tools>` 块，发往上游的 `tools` 仍为空数组。
- 模型正文中的 `<client_tool_call>` 转成标准 OpenAI `tool_calls`（流式跨 chunk 与整段非流式都支持），工具历史改写为 `<client_tool_call>` / `<client_tool_result>` 文本；结束原因用 `tool_calls`。
- 提示词预算 48,000 字符，只桥接放得下的工具，避免宿主超大工具清单再次触发上游 `invalid_body`；桥接请求跳过人格清洗，避免改坏工具调用块。
- 这是提示词模拟，不是上游原生执行客户端工具。

### 安全重试与错误归因
- 流开头零产出的 `safety_revoke` 用同一 thread、新 run 重试一次；已产出正文后的拦截不重试。
- 连续 `safety_revoke` 仍拦截时报 `400 audit_blocked`，不再误报为上游 5xx。
- 非 2xx、业务错误、流内错误与流式错误帧都带发往上游的 raw model id：响应头 `x-magpie-error-model`、`error.model`，错误消息带 `model_id=…`。
- 保留未发布的 0.3.13：上游 501 / `invalid_body` 等换新会话重试；0.3.14：长 system 提示词裁剪、整段误判音乐内容不再拦截。

### 怎么验证
```bash
node --test "tests/**/*.test.mjs"
node scripts/check.mjs
```
- 209 项测试通过；静态检查通过。

## 0.3.14

### 长 system 提示词裁剪 + 上游错误原文透出

DSH 的宿主 system 提示词实测有 60 万字符级、tools 另有一百多万字节；MusicBuddy 上游不需要这些，过长还有概率直接回 501 invalid_body。

- system 消息只保留前 8000 字符，整段消息总量压到 10 万字符内；
- 仍失败时，把上游返回的原文片段（最多 160 字）带进错误信息，便于定位是内容风控还是参数问题。

## 0.3.13

### 修复上游 501 invalid_body：自动换新会话重试

现象：`MusicBuddy 上游返回错误 (HTTP 501, invalid_body)`。

原因：插件会复用上游 threadId；当上游把该会话作废、或边缘节点抖动时，chat 会回一个非 JSON 的 501，旧逻辑直接把它抛给调用方。

修复：把 5xx / 429 / invalid_body / network_error 都当作可重试错误——清掉缓存会话、最多重试 3 次（带退避）；重试仍失败则按 503「上游临时异常」返回，不再把 501 原样透出。


## 0.3.12 — 2026-12-16 模型能力字段补齐与真实聊天复测

- 模型条目：文本模型补顶层 `modalities: {input:["text"],output:["text"]}`、`tool_call:false`、`reasoning:true`、`attachment:false`；音频模型补顶层 `tool_call:false`、`reasoning:false`、`attachment:false`；与 `capabilities` 保持一致。
- 文档：`docs/protocol.md` 视频/MV 缺口补 2026-12-16 复核结论（逆向 `endpoints.json` 只有路径/方法/分组/鉴权，无请求与响应字段；不猜字段、不实现）；`docs/parity.md` 同步模型字段。
- 真实账号复测（musicbuddy / M_934697，余额 19518 积分）：`ds-v4.1-flash-official` 带 `get_server_time` tools 的 chat 返回 200 `finish_reason=stop`，无 `tool_calls`，模型答「没有可调用的 get_server_time 工具」；确认客户端工具不会被执行，`capabilities.toolcall=false` 成立。
- 未验证：`/v1/audio/speech` 2026-12-16 未再提交（每首 300 积分，沿用 2026-12-09 真实成曲记录，见 `docs/reverse/musicbuddy/music-audio.md`）；MV/视频生成仍保持缺口（无字段契约）。
- 验证：`node --test "tests/**/*.test.mjs"` 181 项通过；`node scripts/check.mjs` 100 项通过；skill `check.mjs` 通过。

> 状态（2026-12-09）：宿主端到端已验证（证据见 0.1.0 的验证段）；0.2.0 邀请活动只读部分已用真实令牌实测；0.3.0 音乐生成在 `mureka_9.5` 上真实成曲；0.3.1 邀请链补上「旧账号无码」与「自己没码先领取」两条，真实 bind 已成功一次；0.3.2 起达标账号登录时会自动兑换里程碑；0.3.3 额度卡片加邀请进度并按宿主反馈去重，0.3.4 余额窗口改成纯文字窗口（显示「积分 10,996」），0.3.5 做三处性能优化，0.3.6 复用上游会话（多轮对话每轮省 1 次往返）并给模型目录缓存加 16 条上限，0.3.7 查明每日登录奖励来自 `POST /api/session/bootstrap` 并接上，0.3.8 把 AG-UI 客户端工具机制测清（平台自有工具会触发 TOOL_CALL，宿主工具不会），0.3.9 深挖 DAW 与 MCP 两条路：DAW 客户端工具确能调用，宿主自定义工具仍无入口，0.3.10 余额窗口改用 `balance` + `balanceText`（显示仍为「积分 10,996」），0.3.11 按宿主契约收口：附加窗口补 `aside`、缺失额度走判定表、`balanceText` 去千分位。登录判定要求 token 与账号同时可用，原因见 `README.md` 已知限制 11。

## 0.3.11 — 2026-12-12

额度窗口按宿主契约收口。只改 `src/quota.mjs` 的 `pointsWindows`，不改登录、聊天、邀请请求。

### 改了什么
- 「冻结」窗口补 `aside: true`：`{ name: "冻结", aside: true, display: "<数字>" }`。原来既没标 `aside`，`display` 还由插件自己带单位词。
- 「即将过期」的 `display` 只写数量：`31 天内 200 积分`；没有天数时写 `200 积分`。原来写成 `31 天内过期 200 积分`，复述窗口名。
- `availablePoints` 缺失或不是有限数字时，走判定表第 6 行给 `{ name: "积分", unit: "积分", display: "未提供额度数据" }`。原来 `Number(...) || 0` 把缺失按 0 显示。
- `balanceText` 改用纯数字文本，不再 `toLocaleString("en-US")`：宿主原样显示，插件不该自己加千分位。
- 新增属性测试：600 例随机额度字段，断言「缺失不按 0」「`balanceText` 纯数字且等于 `balance`」「`aside` 窗口不带 `balance`/`limit`/`amount`/`used`」「窗口名不重复」。

### 怎么验证
```bash
node scripts/check.mjs
node --test "tests/**/*.test.mjs"
magpie quota musicbuddy --json
```

- `scripts/check.mjs`：100 项通过、0 失败。
- `node --test`：179 个用例通过、0 失败。
- 真机：`magpie quota musicbuddy --json` 原文见交付回报；「积分」窗口带 `balance` + `balanceText`，「冻结」「即将过期」窗口带 `aside: true` 且不带数值字段。

## 0.3.10 — 2026-12-11
余额窗口改用 `balance` + `balanceText`。宿主 0.1.6037 起原样显示 `balanceText`，不加「剩余」前缀。

### 改了什么
- `pointsWindows` 的「积分」窗口：`display` 换成 `balance`（数字）+ `unit` + `balanceText`（千分位文本）。
- 余额恢复排序与账号停用判断；显示不变。
- 测试断言检查 `balance`、`unit`、`balanceText`，并保留「不给 limit / amount / used」的断言。

### 怎么验证
```bash
node scripts/check.mjs
node --test "tests/**/*.test.mjs"
magpie quota | grep musicbuddy
curl -s http://127.0.0.1:3425/v1/magpie/quotas
```
- 99 项检查通过、0 失败。
- 176 个用例通过、0 失败。
- 真机：`musicbuddy ... 积分 11,852`、`积分 19,518`，与改动前一致。
- `/v1/magpie/quotas` 的「积分」窗口带 `balance` 与 `balanceText`。


## 0.3.9 — 2026-12-09
AG-UI 客户端工具深挖。只改文档，不改代码：宿主自定义工具依然没有入口，四条路逐条排除。

### 逐方向结果（原文 `captures/67`）
- MCP：MusicBuddy 只做 MCP 服务端（`/oauth/mcp/authorize`、`/mcp-authorization`、`/mcp/consent/*`）；全量 JS 无 `jsonrpc` / `tools/list` / `mcpServers`，不能挂载外部 MCP server。
- 服务端白名单：DAW 场景用真实工程 `project_id=20173` + 26 个 `client_tool_names` + `client_protocol_version:3` + `runtime_capabilities` + 43 项 `supported_operation_types` + 闭合 v1 `cursor_snapshot`（且会话按 `{state:{agent_id:"daw"}}` 创建）时，`read_daw_project_state` 真实产生 `TOOL_CALL_START` / `TOOL_CALL_ARGS` / `TOOL_CALL_END`；把 `get_server_time` 塞进 `client_tool_names` 并带 schema，模型仍只调 DAW 工具。缺能力集 → `daw_client_update_required`；会话 agent 不符 → 409 `agent_mismatch`。
- 回传语义：`POST /api/agui/tool-call` 的 `state` 必须是对象、`args` 必须是工具结果对象（两条 400 原文），自造工程状态回传得到 `RUN_ERROR tool_execution_error`。
- 注册接口：281 条接口里与工具相关的只有 `/api/agui/tool-call`，没有 tools 注册入口。

### 结论
- 客户端工具链路是真的（DAW 26 个名字可被调用、可回传），但名字与 schema 都在服务端；`tools` 只能筛选平台目录，不能新增工具。
- 因此仍不实现 tools 透传与 `tool_calls` 映射：宿主会等一个永远不来的回调。缺的是服务端的「客户端工具透传/注册」能力或 MCP 客户端支持。

### 怎么验证
```bash
node scripts/check.mjs --allow-untracked
node --test "tests/**/*.test.mjs"
```
- 第 1 条 99 项通过、0 失败；第 2 条 176 个用例通过、0 失败（只改文档）。

## 0.3.8 — 2026-12-09
AG-UI 客户端工具机制复核。只改文档，不改代码：结论是宿主工具不能透传。

### 查了什么
- 157 个前端 JS 全量下载（12,084,084 字节），定位工具注册表与请求构造：`mI`（工具映射）、`GU`（DAW 名单分流）、`vD`（26 个 DAW 工具名）、`jw`（补 `daw_context`）、`QDe`（run 输入）、`JDe`（tool-call 续跑）、`IC`（`/api/agui/tool-call` 传输）。
- 工具 schema 是扁平 `{name, description, parameters}`；`parameters` 为 JSON Schema；服务端严格校验，多带 `metadata` 直接 400。
- 放置：非 DAW 工具进 `RunAgentInput.tools`；DAW 名字只进 `state.daw_context.client_tool_names` + `client_protocol_version: 3`，并要求 `project_id`（正整数）与闭合 v1 `cursor_snapshot`。
- 真实逐场景实测 11 次（`captures/66`）：`ask_questionnaire` 触发 `TOOL_CALL_START` + `ACTIVITY_SNAPSHOT` + `CUSTOM render.ask_questionnaire`；产品自己的 `external_source.open`、自定义 `get_server_time` 都被静默丢弃，模型明确回答「工具列表里没有」；`/api/agui/tool-call` 接受调用但 args 不过校验时以 `RUN_ERROR tool_execution_error` 结束。

### 结论
- 机制真实存在，但只对平台自己的工具目录生效；宿主自定义工具永远不会被调用。
- 因此不实现 tools 透传，也不把 `TOOL_CALL_*` 映射成 OpenAI `tool_calls`：宿主会等一个永远不来的回调。`capabilities.toolcall = false` 保持。

### 怎么验证
```bash
node scripts/check.mjs --allow-untracked
node --test "tests/**/*.test.mjs"
```
- 第 1 条 99 项通过、0 失败；第 2 条 176 个用例通过、0 失败（本次只改文档，用例未增减）。

## 0.3.7 — 2026-12-09
每日登录奖励：查明发放机制，接上登录与额度刷新。

### 改了什么
- `src/http.mjs` 的 `ENDPOINTS` 增加 `sessionBootstrap: "/api/session/bootstrap"`。
- `src/quota.mjs` 新增 `shanghaiBusinessDayStart`（UTC+8、24 小时，对齐前端 `Qa()` 的 `Zr=480`、`cn=1440*6e4`）与 `ensureDailyLogin`：按账号 id 记当天业务日，命中就跳过；调用 `POST /api/session/bootstrap`（body `{}`），失败返回 `{status:"failed", reason}`、不写当天标记，下次重试。
- `readUsage` 尾部调用 `ensureDailyLogin`，所以登录后读额度与每次额度卡片刷新都会走到，每业务日每账号最多一次；`completeLogin` 把结果写进 `metadata.dailyLogin = { status, reason? }`。
- 没有新增任何「领取」接口调用：站点不存在签到、任务或领取接口。

### 怎么查清的
- 157 个前端 JS 全量下载（12,084,084 字节），提取 246 条接口路径；points 域只有 `current` / `consumptions` / `reward-rules` / `rules` / `tools/price` / `upcoming-expirations`，全 bundle「签到」0 命中。
- 客户端机制：`Ya=e=>Te({url:"/api/session/bootstrap",method:"POST"},e)`，`Xa({bootstrapOncePerBusinessDay})` 用业务日键去重，`Sst` 传 `bootstrapOncePerBusinessDay:!0`，`e0e()` 在 `visibilitychange` / `focus` 跨业务日时补发。
- 真实调用（`captures/65`）：账号 M_934697 bootstrap 前余额 17518 / 流水 158，调用后 18518 / 159，新增 `2026-12-09 15:37:30 GRANT +1000 每日登录MusicBuddy赠送`；同日再调一次无变化；当天新注册的 M_469465 调了不发（服务端判资格）。
- 规则原文（`/api/points/reward-rules`）：`DAILY_LOGIN`「每日登录MusicBuddy赠送 / 1000积分，当日有效 / 每个账号每天奖励一次」。

### 怎么验证
```bash
node scripts/check.mjs --allow-untracked
node --test "tests/**/*.test.mjs"
```
- 第 1 条 99 项通过、0 失败。
- 第 2 条 176 个用例通过、0 失败；新增 6 个：业务日按 Asia/Shanghai 划分、同业务日只发一次、跨业务日再发、失败不记天且重试、`readUsage` 带 `dailyLogin`、登录 metadata 带 `dailyLogin`。

### 未验证
- 跨天后的真实补发（需要在另一个业务日再跑一次 bootstrap；今天已用掉 12-09 的份额）。
- 服务端判资格的具体规则（新账号首日不发、其他限制未知）。

## 0.3.6 — 2026-12-09
复用上游会话，多轮对话不再每轮建会话。

### 改了什么
- `src/chat.mjs` 的 `openRunWithSession` 加会话缓存：按 `token + 对话指纹` 记 `{threadId, sentCount, prefixHash, tail}`，64 条 LRU。对话指纹取首条消息与首条 user 消息（各截 200 字符）的哈希，跨轮稳定。
- 命中条件：缓存存在、消息条数增长、前 `sentCount` 条逐条角色+内容哈希一致、末条哈希一致、增量首条是 `user`。上游已生成的上一条 assistant 回复由服务端保留，所以跳过它再发（`knownCount = sentCount + 1`），增量从 user 开始。
- 命中即只发 `messages.slice(knownCount)`；未命中（历史被编辑、重试、新对话）新建会话并全量发送；`unknown_session` 清该条缓存、新建、全量、重试一次。
- `src/models.mjs` 的 `CATALOG_CACHE` 加 16 条 LRU：命中移到队尾，写入超限淘汰最旧。
- 并发互斥：`SESSION_INFLIGHT` 记录正在复用的 key。同一 key 有请求在飞时不复用，直接新建会话并全量发送，多花 1 次上游请求换正确性；复用结束（成功、失败、abort）在 `finally` 释放。
- 导出 `clearSessionCache()`（`src/chat.mjs`）供测试隔离。

### 请求数对比（同一段对话）
| 轮次 | 0.3.5 | 0.3.6 |
|---|---|---|
| 首轮 | 2 次（`sessions/create` + `chat`） | 2 次 |
| 后续每轮 | 2 次 | 1 次（只 `chat`，发增量） |
| 历史被编辑 / 新对话 | 2 次 | 2 次（新建 + 全量） |

### 怎么验证
```bash
node scripts/check.mjs
node --test "tests/**/*.test.mjs"
```
- 第 1 条 95 项通过、0 失败。
- 第 2 条 162 个用例通过、0 失败。新增 8 个：两轮复用只 1 次建会话且第二轮只发 1 条、历史被改后新建并全量、`unknown_session` 清缓存后新建全量成功、多账号同内容不串 `threadId`、会话缓存超 64 条淘汰最旧、模型目录缓存超 16 个 token 淘汰最旧、并发同对话第二路新建、复用失败后释放 in-flight。

### 未验证
- 真实账号两轮对话已实测：1 次 `sessions/create`、两次 `chat` 同一 `threadId`、第二轮只发 1 条消息（临时脚本包裹 fetch 计数，2 点，`M_934697` 9,520 → 9,518）；`usedInputTokens` 增量未取。
- 并发同对话时第二路新建会话（已处理）：同一 key 有请求在飞时 `SESSION_INFLIGHT` 拦住复用，第二路新建并全量发送，多花 1 次上游请求。

## 0.3.5 — 2026-12-09
三处热点的本地开销。

### 改了什么
- `src/models.mjs`：`catalogFor` 按 token 缓存模型目录 60 秒（模块级 `Map`，导出 `clearCatalogCache` 供测试）。失败与 401 不缓存，仍走静态回退。`provider.models` 命中缓存直接返回。
- `src/chat.mjs`：`createAguiEventReader` 不再每块重建整串。只对新块做 `\r\n` → `\n`（跨块 `\r` 用标志位接续），未成帧的块 push 进数组，见到 `\n\n` 才 join 一次并按段切分。切帧规则、空帧丢弃、尾帧保留不变。
- `src/audio.mjs`：音频不再整块读入。`requestBinaryStream`（`src/http.mjs`）只发请求并返回上游 `Response`；`peekAudioStream` 读前 12 字节判 MIME，再用 `ReadableStream` 把头部与上游剩余体顺序转发；宿主取消时 `cancel()` 会取消上游 reader。

### 基准（Node v24.22.3；脚本放 %TEMP%，不提交；`createAguiEventReader` 单次解析，5 次取中位）
| 场景 | 0.3.4 | 0.3.5 |
|---|---|---|
| 2 MB 单帧，1 KB 切片 | 454.44 ms | 2.02 ms |
| 2 MB 多帧，1 字节切片 | 332.62 ms（P95 343.77） | 139.32 ms（P95 142.31） |
| 2 MB 多帧，4 KB 切片 | 16.58 ms（P95 19.10） | 14.56 ms（P95 16.38） |
| 64 KB 多帧，1 字节切片 | 10.83 ms | 5.56 ms |
| 模型目录，60 秒内 10 次拉列表 | 10 次上游 GET | 1 次上游 GET（16.39 → 15.25 ms） |
| 4 MB 音频首字节（本地假上游） | 4.04 ms（整块 4,194,316 字节驻内存） | 0.63 ms（只驻 12 字节 + 流转发） |

### 怎么验证
```bash
node scripts/check.mjs
node --test "tests/**/*.test.mjs"
```
- 第 1 条 95 项通过、0 失败。
- 第 2 条 154 个用例通过、0 失败。新增：模型目录缓存 4 个（60 秒内 1 次请求、不同 token 各 1 次、失败不缓存、`provider.models` 命中缓存）、SSE 1 字节切片 100 轮与整块一致、2 MB 单帧 1 KB 切片 < 150 ms 且不快于 4 KB 的 8 倍、音频按流转发（先出头再读剩余）、宿主取消传导到上游。

### 未验证
- 真实 4 MB 音频流经宿主网关的端到端首字节：只本地假上游测过。
- 缓存未做容量上限：按 token 长期累积，账号数有限（本机 2 个）。

## 0.3.4 — 2026-12-09
余额窗口改成纯文字窗口：宿主给带 `balance` 的窗口自动加「剩余」前缀。

### 改了什么
- `src/quota.mjs` 主窗口从 `{name:"", balance:N}` 改为 `{name:"积分", display:"10,996"}`；冻结从 `{name:"冻结", balance:N}` 改为 `{name:"冻结", display:"300"}`；即将过期窗口同样去掉 `balance`（同类缺陷，它的 `display` 已带完整文字）。
- 千分位由插件补（`Number(...).toLocaleString("en-US")`）：宿主只对带 `balance`/`limit` 的窗口做格式化，文字窗口原样输出。
- 邀请窗口不变（`name` + `display` + `aside`）。

### 怎么验证
```bash
node scripts/check.mjs
node --test "tests/**/*.test.mjs"
magpie quota | grep musicbuddy
```
- 第 1 条 95 项通过、0 失败。
- 第 2 条 146 个用例通过、0 失败（`tests/quota.test.mjs` 18 个：主窗口断言无 `balance`、`name === "积分"`、`display === "9,911"`）。
- 第 3 条原文：`musicbuddy · 免费版 · M_469465  subscription  积分 10,996  邀请 0 / 10`、`musicbuddy · 免费版 · M_934697  subscription  积分 9,520  邀请 1 / 10`；`GET /v1/magpie/quotas` 的窗口是 `{"name":"积分","display":"10,996","text":true,"aside":true}`，没有 `balance`，不再有「剩余」。

### 代价与未验证
- 文字窗口被宿主标成 `text: true` 且 `aside: true`（实测；显式写 `aside:false` 会被覆盖），主余额窗口不参与账号停用判断与按余额排序。
- 宿主 GUI 卡片未直接观察，结论来自 `magpie quota` 与 `/v1/magpie/quotas`；冻结与即将过期窗口仍只有假 fetch 覆盖。

## 0.3.3 — 2026-12-09
额度卡片去掉重复文字，账号卡片加邀请进度。

### 改了什么
- `src/quota.mjs` 主窗口从 `{name:"积分", display:"剩余 N 积分"}` 改为 `{name:"", balance:N, display:String(N)}`；卡片由「积分 剩余 10,996」变成 `10,996`（宿主自己加千分位），不再重复。
- 冻结窗口 `name` 从「冻结积分」改为「冻结」，`display` 只写数字；`frozenPoints === 0` 时不出现。
- 新增邀请窗口 `{name:"邀请", display:"<invitedCount> / <campaign.inviteLimit>", aside:true}`：`readUsage` 与余额请求并行取 `GET /api/referral/overview?campaignKey=`（key 来自清单），按 token 缓存 60 秒；overview 失败、活动关闭或字段缺失时不加这一行，额度整体不受影响。
- `src/invite.mjs` 的 `referralState` 增加 `inviteLimitPresent`、`invitedCountPresent`，用于区分「字段缺失」与「值为 0」。
- 邀请进度受 `invite` 选项控制：`index.mjs` 的 `usage` 在调用时读选项。构造插件时宿主还没装载选项，那时读到 false，卡片就没有邀请行（实测），所以不能在构造时定值。
- `docs/parity.md` 第 8 行与无效请求审计同步；`README.md` 额度章节补余额显示规则、冻结含义与邀请进度。

### 怎么验证
```bash
node scripts/check.mjs
node --test "tests/**/*.test.mjs"
magpie quota | grep musicbuddy
```
- 第 1 条 95 项通过、0 失败。
- 第 2 条 146 个用例通过、0 失败（`tests/quota.test.mjs` 18 个，新增 6 个；`tests/contract.test.mjs` 的额度用例从 3 个请求改为 4 个）。
- 第 3 条原文：`musicbuddy · 免费版 · M_469465  subscription   10,996 left  邀请 0 / 10`、`musicbuddy · 免费版 · M_934697  subscription   9,520 left  邀请 1 / 10`；余额行无「积分」「剩余」，邀请行独立成窗口。

### 未验证
- 宿主 GUI 卡片（只核了 `magpie quota` 与 `GET /v1/magpie/quotas` 的 JSON：`name:""`、`display:"10996"`、`balance:10996`）。
- 冻结窗口与即将过期窗口的真实渲染：两个账号当前 `frozenPoints=0`、`totalExpiringPoints=0`，只有假 fetch 覆盖。

## 0.3.2 — 2026-12-09
里程碑自动兑换：站点唯一还能自动领的奖励。依据 `docs/reverse/musicbuddy/tasks.md` §5、§6 与 `captures/61`、`captures/63`。

### 改了什么
- `src/invite.mjs` 的 `referralState` 增加 `canClaimMilestone`、`hasMilestoneReward`（`data.milestoneReward` 非空即视为已领）。
- 新增 `claimMilestone` / `milestoneMetadata`：overview 之后，`open && canClaimMilestone && milestoneReward === null` 时调一次 `POST /api/referral/milestone/claim`（body `{campaignKey}`，从清单读）。成功要 `data.rewardStage === "MILESTONE"`，写 `metadata.milestone = { status: "claimed", pointsAmount, promotionAmount, claimNo }`；`REFERRAL_MILESTONE_INELIGIBLE` 记 `skipped`，其它错误记 `failed`，都带 `reason`。
- 只领一次、不重试、不影响登录；与邀请共用 `invite` 开关，关闭时不发任何邀请/里程碑请求。已绑定或不能绑定的账号同样会兑换（兑换与绑定互不依赖）。
- `src/http.mjs` 的 `ENDPOINTS` 增加 `referralMilestoneClaim`。

### 验证
- 假 fetch 覆盖：达标兑换一次（`metadata.milestone.status = claimed`）、无资格零请求、`milestoneReward` 非空零请求、`REFERRAL_MILESTONE_INELIGIBLE` 登录仍成功且记 `skipped`、其它错误记 `failed` 且不重试、返回非 `MILESTONE` 阶段记 `failed`、选项关闭零请求。
- 真实领取未触发：两个账号当前 `canClaimMilestone=false`（`captures/61`），未为测试硬造资格；`captures/63` 的一次无资格调用证明接口会返回 `REFERRAL_MILESTONE_INELIGIBLE` 且不改状态。

### 怎么验证
```bash
node scripts/check.mjs --allow-untracked
node --test "tests/**/*.test.mjs"
```
- 第 1 条 94 项通过、0 失败。
- 第 2 条 140 个用例通过、0 失败，其中 `tests/invite.test.mjs` 44 个（新增 6 个里程碑用例）。
- 7 个聊天模型逐个实测：图片 7/7 400、工具 7/7 无 `TOOL_CALL`（`captures/7x-01`～`7x-07`）。

### 未验证
- 真实兑换成功路径（需要 `paidCount >= paidTargetCount` 且 `canClaimMilestone=true`，本机两账号都不满足）。
- 里程碑重复领取的服务端错误码（`tasks.md` §8 未决 3）。

## 0.3.1 — 2026-12-09
邀请活动健壮性：没存码的旧账号也能当邀请人；自己没码时先领取。

### 改了什么
- 候选链收录账号库里的每个账号，不再要求它存过 `metadata.inviteCode`（`src/invite.mjs:146-153` 的 `inviteCandidates`）。有码的直接用它预检名额；没码的用该账号令牌调一次 overview 现取码并预检（`peerInviteCodeWithRoom`），取不到码或满额才跳过。
- 去重改按「实际解析出来的码」做（`attemptedCodes`）：同一个码不会 bind 两次，包括两个账号解析出同一个码的情况。
- 自己还没有邀请码时自动领取（`src/invite.mjs` 的 `claimInviteCode`）：overview 之后、判断 `canBind` 之前，`data.inviteCode` 为空且 `data.open` 为 true 就 `POST /api/referral/code/claim`，body `{campaignKey}`（来自清单），返回的码写进 `metadata.inviteCode`。领码失败（活动关闭、已领、限流、参数错）只记 `invite.reason`，不影响登录，也不影响后续绑定流程。已有码的账号不领码；只替自己领，不替 peer 领。
- `src/http.mjs` 的 `ENDPOINTS` 增加 `referralClaimCode`。

### 验证
- 真实多账号（2026-12-09）：第 1 个账号 `M_934697`（码 `7WGAX9`，登录早于邀请功能，metadata 无 `inviteCode`）`invitedCount` 0→1；第 2 个账号 `M_469465` 登录时 bind 成功，`metadata.inviteCodeFrom = 7WGAX9`、`invite.status = bound`。本次绑定靠内置码（= 第 1 个账号的码）成立，但旧逻辑会因为第 1 个账号没有 `metadata.inviteCode` 而跳过它。
- 第 2 个账号登录时 overview 返回 `inviteCode: null`（新注册未领码）；`POST /api/referral/code/claim` 返回 200、`data.inviteCode = "0Z9J4U"`，绑定关系不变，说明领码安全。

### 怎么验证
```bash
node scripts/check.mjs --allow-untracked
node --test "tests/**/*.test.mjs"
```
- 第 1 条 94 项通过、0 失败。
- 第 2 条 134 个用例通过、0 失败，其中 `tests/invite.test.mjs` 38 个：新增 8 个覆盖「peer 无 metadata 时用 token 取码」「取码失败跳过」「取到码但满额跳过」「两 peer 同码只 bind 一次」「自动领码只领一次」「领码失败登录仍成功」「已有码不领」「活动关闭不领」，属性用例扩到 500 轮并加入「无 metadata 的 peer 用解析码」与「内置码只在没有可用账号码时才用」。

### 未验证
- 插件内的自动领码路径只有假 fetch 覆盖；真实 claim 是手动发的一次（`0Z9J4U`），插件没在真实登录里跑过领码。
- bind 的错误码分支（`REFERRAL_SELF_INVITE` / `CAPACITY_EXHAUSTED` / `ALREADY_BOUND` / `PHONE_REQUIRED`）仍只有假 fetch 覆盖。

## 0.3.0 — 2026-12-09
音乐生成：新增 `POST /v1/audio/speech`。协议依据 `docs/reverse/musicbuddy/music-audio.md` §3.1、§4、§10。

### 改了什么
- 新增 `src/audio.mjs`：`handleAudioSpeech` 走 sessions/create → chat 报价 → `role:"tool"` 确认 → `generation-status` 轮询 → `song_url` 下载，返回 mp3 字节；`index.mjs:84`、`index.mjs:98` 把 `/audio/speech` 与 `/chat/completions` 分流，其它路径 404 `not_implemented`。
- 确认方式按实测改为 chat 的 `role:"tool"` 消息（`toolCallId=render_id`，content `{"confirmed":true,"values":{…}}`），不再发 `POST /api/agui/tool-call`；`values` 裁到确认卡 `fields[].key`（`submittableValues`），多带键整单被拒（`musicbuddy.confirmation_submission_rejected`）。
- 首轮只回 `ask_questionnaire` 时追问「请按你的建议直接生成完整歌曲，使用默认配置，不要再提问。」，最多 3 轮（`requestSongConfirmation`、`MAX_SONG_TURNS`）。
- 完成判据（`generationOutcome`）：`task_status ∈ {SUCCESS, COMPLETED, DONE}`，且每首非删除曲 `song_status ∈ {SUCCESS, DONE, COMPLETED, SUCCEEDED, PARTIAL_SUCCESS}` 且 `song_url` 非空；`_PLACEHOLDER_` 占位曲剔除。
- 下载取 `song_url` 直链（`http` 改 `https`），失败回退 `/api/asset/audioContent?songId=`；`audioMime` 按首字节识别，识别失败按 `audio/mpeg`。
- 3 个 `music` 模型按 `music-audio.md` §9 声明：`capabilities.output {audio:true,text:false}` + `modalities.output ["audio"]`，不写 `limit`；宿主记为语音类，`magpie plugin list` 计 10 个模型。

### 验证
- 三模型成曲（2026-12-09；`captures/56`、`captures/57`）：均 HTTP 200、`audio/mpeg`、ID3 v2.4 + MPEG layer III 48 kHz stereo VBR。

| 模型 | HTTP | 字节 | 网关耗时 | 音频 | 扣费 |
|---|---|---|---|---|---|
| `mureka_9.5` | 200 | 4,261,809 | 未记 | 147.5 s | 433（含诊断） |
| `tme-standard` | 200 | 3,888,705 | 137.67 s | 171.79 s / 181 kbps | 约 340 |
| `mureka_8` | 200（第 2 次） | 4,059,489 | 135.24 s | 172.82 s / 188 kbps | 329（首次失败 3） |

- `mureka_8` 首轮只回文本、不主动报价：首测固定追问 3 轮内未触发，502 `quote_missing`（未扣 300）；改用「先做一段完整的钢琴纯音乐，用默认配置，先把方案和费用给我看」才出报价。插件改为递进追问（第 1 轮风格+费用、第 2 轮直接要求 `generate_song`，最多 3 轮）。
- 宿主识别：`/v1/models` 仍列 7 条文本模型，3 条音频模型不进；`magpie plugin list` 显示 10 models（`music-audio.md` §9.1）。

### 怎么验证
```bash
node scripts/check.mjs --allow-untracked
node --test "tests/**/*.test.mjs"
```
- 第 1 条 94 项通过、0 失败；第 2 条 126 个用例通过、0 失败，其中 `tests/audio.test.mjs` 16 个，覆盖报价、追问、轮询、取消、失败、直链回退与 `/v1/audio/speech` 分流。

### 未验证
- `voice`、`response_format` 被忽略，一律返回 mp3。
- `stream_url` 试听、`POST /api/asset/createDownload`（4800 点/次）、`wav_file_id` 未实现。
- 任务墙钟（确认到 `task_status=SUCCESS`）未单独记录。
- `package.json` 版本由 0.3.1 统一承载（0.3.0 的代码先落，版本号随后一并同步）。

## 0.2.0 — 2026-12-08
邀请活动：登录后自动填写邀请码。协议依据 `docs/reverse/musicbuddy/invite.md`，真实只读响应 `captures/36-referral-overview-for-invite.txt`。

### 改了什么
- 清单 `providers.musicbuddy` 新增 `inviteCode = "7WGAX9"`、`inviteCampaignKey = "musicbuddy-msl"`、`options = [{ key: "invite", label: "邀请活动", default: true }]`；`src/manifest.mjs` 导出 `PROVIDER_OPTIONS` / `INVITE_OPTION_KEY` / `PROVIDER_INVITE_CODE` / `PROVIDER_INVITE_CAMPAIGN_KEY`，代码不写死这三个值。
- `index.mjs` 把清单 `options` 原样交给 `auth.options`；插件用 `input.magpie.option(provider, "invite")` 读，无宿主时按 `default: true`。
- 新增 `src/invite.mjs` 的 `collectInviteMetadata`：登录后读 `GET /api/referral/overview` 并把本账号 `inviteCode` 写进 `metadata.inviteCode`；已绑定或 `canBind=false` 不提交；否则按链取候选（其他账号的 `metadata.inviteCode` 按账号库登录顺序在前，`REFERRAL_SELF_INVITE` / `REFERRAL_CAPACITY_EXHAUSTED` 换下一个，`REFERRAL_ALREADY_BOUND` 与其余错误停止），只 `POST /api/referral/bind` 一次，结果写 `metadata.invite = { code, status, reason }`；账号键 `accountKeysInStoreOrder` 按 `plugin-auth.json` 插入顺序取，不排序（`musicbuddy#<随机后缀>` 的字典序不等于登录顺序）。
- `src/login.mjs` 的 `completeLogin` / `browserLogin` 新增 `magpie` 参数，登录成功后调用邀请流程，失败只写 metadata；`src/http.mjs` 的 `ENDPOINTS` 增加 `referralOverview` / `referralBind`。
- `scripts/check.mjs` 增三项：`inviteCode` 6 位码、`options` 形状、`auth.options` 全部来自清单。

### 验证
- overview 字段路径全部存在，真实值 `7WGAX9` / `0` / `10` / `true` / `null` / `true`（`captures/36`，HTTP 200，`code:"0"`，2026-12-08 只读 GET）；本机账号的码即内置码，首个账号只走自我邀请跳过（`invite.md` §7）。
- 宿主 `input.magpie` 键为 `option`/`options`/`load`/`tag`/`usage`/`account`/`cardActions`/`askedOnlySearches`/`chatSearches`；`magpie.account("probe")` 返回当前作用域账号键（无请求作用域即 provider id）；`client.auth` 只有 `set`/`remove`/`lock`。

### 怎么验证
```bash
node scripts/check.mjs
node --test "tests/**/*.test.mjs"
magpie plugin list
magpie quota
node -e "import('./index.mjs').then(async m=>{const p=await m.MusicBuddyPlugin();const cfg={};await p.config(cfg);const mf=JSON.parse((await import('node:fs')).readFileSync('package.json','utf8'));const meta=mf.magpie.providers.musicbuddy;console.log(JSON.stringify({providerKeys:Object.keys(cfg.provider.musicbuddy),options:p.auth.options,inviteCode:meta.inviteCode,inviteCampaignKey:meta.inviteCampaignKey}))})"
```

- 第 1 条 87 项通过、0 失败（2026-12-08），本次新增三项即改动最后一条；第 2 条 108 个用例通过、0 失败，其中 `tests/invite.test.mjs` 30 个，含 500 轮随机属性用例。
- 第 4 条输出：`musicbuddy · 免费版 · M_934697 — 积分 9,802 left`。
- 第 5 条输出含 `invite` 选项与 `inviteCode`。

### 未验证
- 真实 `POST /api/referral/bind` 未执行（绑定不可逆）：绑定成功、`REFERRAL_ALREADY_BOUND`、`REFERRAL_CAPACITY_EXHAUSTED`、`REFERRAL_PHONE_REQUIRED` 等分支只有假 fetch 覆盖，真实 HTTP 状态码未知（`invite.md` §10 第 3 项）；「绑定即占一个名额」与多账号链式换码需第二个从未绑定过的账号，未测。

## 0.1.0 — 2026-12-08
首个版本。协议依据 `docs/reverse/musicbuddy/protocol.md`、`endpoints.json`、`captures/`；定向实测见 `docs/reverse/musicbuddy/measurements.md`。

### 改了什么
- 清单存渠道名、官网、API 前缀、图标、`clientVersion`、套餐目录与首行来源；`config` 写 `website`/`npm`/`api`/模型目录；`magpie.maxConcurrency` 与 `providers.musicbuddy.maxConcurrency` 同为 8，`auth.maxConcurrency` 从清单读（`src/manifest.mjs:27`、`index.mjs:31`）。`systemPrompt.firstLine` 留空，`source` 写明「未核实」与已查位置，代码不注入首行。
- 登录 `src/login.mjs`：一次性 profile Chromium，`src/browser-runtime.mjs` 启动浏览器，CDP `Runtime.evaluate` 读 `localStorage['musicBuddyHeaderToken']` 与同键 `:account`，origin 必须是 `https://www.musicbuddy.cn`，`try/finally` 回收浏览器与临时 profile；判定要求 token 与 `/user/info` 的 `accountId` 同时有效（`README.md` 已知限制 11）。
- 聊天 `src/chat.mjs`：每请求先 `POST /api/agui/sessions/create` 再 `POST /api/agui/chat`（`state.model_id` 透传）；`stream === true` 走 SSE，缺省与 `false` 走非流式 JSON；`TEXT_MESSAGE_CONTENT` → 正文，`REASONING_MESSAGE_CONTENT` → `reasoning_content`，只有 `RUN_FINISHED` 才发 `finish_reason: "stop"` 与 `[DONE]`，缺失按失败返回、不返回半篇。
- 错误 `src/http.mjs`：`090001`/`100010` → 401 + `X-Magpie-Sign-In: expired`；`010001` → 400；`unknown_session` → 404 并内部重建会话重试一次；`090037` → 503（建会话内重试一次，`src/chat.mjs:166`、`src/http.mjs:72`）；文案含「积分不足/额度不足/points」→ 402 + `kept`；429 与 5xx 透传。
- 模型 `src/models.mjs`：`text` + `lyrics` 共 7 条，`rate` 取 `costMultiplier`，`tag` 取 `tags[].text`（≤16 字符），`limit.context = 1048576`，`limit.output = 32768` 保守值，远程失败回落 7 条并标 `Symbol.for("magpie.fellBack")`。
- 额度 `src/quota.mjs`：只给余额窗口，不用 `totalPoints` 当 `limit`；`frozenPoints > 0` 加冻结窗口，`totalExpiringPoints > 0` 加 `aside` 窗口；`productId` 空即「免费版」，非空按 `/api/products/list` 的 `currentlyInUse` 取。

### 验证
- `versea` / `wenqu` 能走 chat：均 HTTP 200、有 `TEXT_MESSAGE_CONTENT` 与 `RUN_FINISHED`，扣 2 / 1 点 → 列为对话模型并加「（作词）」。
- `limit.output` API 不可设：`max_tokens` / `max_completion_tokens` 被忽略（4 次对照 1060–1942 字符），自然输出最长 28,892 字符（1..6000 每行一个、6000 行无缺、约 1.2–1.3 万 token），更大任务模型自限拒答 → 保留 32768。
- 并发：8 档 24 次全成功，单发均值 6.89s，8 并发 7.85–8.24s，尾延迟 12.62s 一次；2 档 12 次里 1 次失败是建会话瞬间 `090037`（非 429）→ `maxConcurrency = 8`，建会话重试一次。
- `products/list`：SVIP 4 条，键含 `currentlyInUse`（本账号全 `false`）；`POINT_PACKAGE` 返回 400 `INVALID_ARGUMENT` → 只认 `currentlyInUse`，取不到回落「免费版」。
- 多轮会话：同一 `threadId` 第 2 轮答出 `7319`，插件仍按需求每轮新建。
- 修正 `protocol.md` §5.3：`totalPoints` 恒等于 `availablePoints + frozenPoints`，是「总量 = 剩余」，不能当 `limit`，额度只用 `balance`（已加回归测试）；修正 `protocol.md` §4.4：`limit.output` 不可按 API 设值，只能给自然输出下界，`versea` / `wenqu` 实测可走 chat。
- 计数：自检 63 项通过、0 失败，38 个用例通过（0.1.0 计数，当前见 0.2.0）；测试四个文件含 1225 例属性随机输入，网络全部假化。`chat.test.mjs` 用 `captures/14` 真实 SSE 做夹具，断言正文等于 42 段拼接、一次 `finish_reason: "stop"`、有 `[DONE]`、`stream` 缺省返回 JSON、`090037` 重试一次与重试后 503；`properties.test.mjs` 600 + 600 例随机切块验证前缀不变量与「缺失 `RUN_FINISHED` 必失败」。
- 真实宿主：`magpie provider test musicbuddy` → `✓ chat 462 ms · glm-5.3`；`magpie quota` → `musicbuddy · 免费版 · M_934697 — 积分 9,802 left`；网关非流式 POST `http://127.0.0.1:3425/v1/chat/completions` → HTTP 200、`finish_reason: stop`、正文「收到」；流式首 chunk `delta.role=assistant`，随后 `reasoning_content` 增量。
- 积分消耗：逆向 89 点、上一轮开发 6 点、本轮定向实测 81 点（59 次模型请求），累计 176 点。

### 未验证
- `POINT_PACKAGE` 在有 SVIP 时的返回结构：免费账号被 400 前置条件挡住。
- `music` 分类（`tme-standard` / `mureka_*`）走 chat：未测，且会触发音乐生成计费。

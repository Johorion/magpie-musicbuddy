# MusicBuddy 原生行为对齐（11 维）

桌面端依据 `docs/reverse/musicbuddy/protocol.md`（按节号）、`endpoints.json`、`captures/`；插件依据本仓库源码（证据写函数名）。结论四值：已对齐 / 不适用 / 宿主限制 / 未对齐。

| # | 维度 | 桌面端行为 | 插件行为 | 差距 | 结论 |
|---|---|---|---|---|---|
| 1 | 会话生命周期 | 一段对话一个 `threadId`，后续轮次在同一会话继续（`protocol.md` §9） | 每请求先 `POST /api/agui/sessions/create` 取新会话再 chat（`src/chat.mjs` 的 `openRunWithSession`、`createSession`） | 上游不保留跨轮状态；上下文由宿主全量 `messages` 每轮重建 | 未对齐（按需求主动每轮新建，见 `CHANGELOG.md`） |
| 2 | 流式中发消息 | 代码有 `queryActiveRun` / `resumeRun` / `cancelRun`；运行中再发的语义未决（`protocol.md` §9） | 不支持 steer / queue；宿主取消信号中止上游连接（`src/chat.mjs` 的 `handleChatCompletion`） | 无排队与打断语义 | 宿主限制 |
| 3 | 会话标题 | 服务端下发 `session_title_generated`（`protocol.md` §9） | 不解析、不生成标题 | 无 | 不适用（标题不由插件管） |
| 4 | 历史与上下文 | 服务端保存历史，另有 `POST /api/agui/history` 拉取（`protocol.md` §9） | 每轮把宿主 `messages` 全量转换发送：`system`/`developer` → `system`，数组 content 拼文本，空内容过滤（`src/chat.mjs` 的 `textOfContent`、`toUpstreamMessages`） | 不裁剪，长度控制交给宿主 | 已对齐（语义等价） |
| 5 | 附件 | 桌面端有图片、音频、工具等生成入口（`protocol.md` §10） | `capabilities.attachment = false`，只透传文本（`src/models.mjs` 的 `modelEntry`）；文件块由宿主拍平成占位文本 | 宿主 Chat 协议不传文件内容 | 宿主限制 |
| 6 | thinking | `REASONING_MESSAGE_START/CONTENT/END` 增量（`protocol.md` §3.5） | `REASONING_MESSAGE_CONTENT` → `delta.reasoning_content`，不进正文（`src/chat.mjs` 的 `createAguiStreamDecoder`） | 展示与否由宿主决定 | 已对齐 |
| 7 | 模型目录 | 15 条，分类 `music` / `text` / `lyrics`（`protocol.md` §4.3） | 列 7 条对话 + 3 条语音模型（`text` + `lyrics` 7 条、`music` 3 条）；同 id 两类都有时保留 `text` 名字与倍率（`src/models.mjs` 的 `catalogFromModels`、`audioModelEntry`）；文本与语音都有顶层 `modalities`/`tool_call`/`reasoning`/`attachment` 与 `capabilities` 一致；语音三条 `output.audio`、不写 `limit`，语音走 `/v1/audio/speech`（`src/audio.mjs` 的 `handleAudioSpeech`） | 语音模型不进 `/v1/models`；`voice` / `response_format` 忽略，试听与下载授权接口未接 | 已对齐（成曲跑通 `mureka_9.5`） |
| 8 | 额度 | `{availablePoints, frozenPoints, totalPoints, productId}`（`protocol.md` §5.3） | 主窗口 `{name:"积分", balance:N, unit:"积分", balanceText:"<纯数字>"}`（宿主原样显示 `balanceText`，不加前缀）；`availablePoints` 缺失给 `{name:"积分", unit:"积分", display:"未提供额度数据"}`，不按 0；冻结走 `{name:"冻结", aside:true, display:"<N>"}`；过期积分走 `aside` 窗口，`display` 只写数量；`/api/referral/overview` 给 `aside`「邀请 N / 上限」窗口，按 token 缓存 60 秒（`src/quota.mjs` 的 `pointsWindows`、`readInviteState`） | `totalPoints` 恒等于 `availablePoints + frozenPoints`，不能当 `limit`（`captures/16`：`9911/0/9911`）；`aside` 窗口不参与停用判断 | 已对齐（实渲染 `积分 9911  邀请 1 / 10`） |
| 9 | 错误与重试 | `090001` 缺令牌、`100010` 错令牌、`010001` 缺参；未建会话发 chat 返回 404 `unknown_session`；建会话偶发 `090037 网关路由超时`（`protocol.md` §7.2、§3.1；`measurements.md` §3） | 非 2xx 原状态、原对象、`content-type`、`Retry-After` 透传；401 有登录失效证据才 `expired`、裸 401 不写头、402 加 `kept`、403/404/429/5xx 不改写；200 业务错误按语义映射（登录 401、额度 402、缺参 400、会话不存在 404、网关超时 503）并保留上游 message 原文；404 `unknown_session` 重建会话重试一次、`090037` 建会话内重试一次（`src/http.mjs` 的 `errorFromHttpResponse`、`failureFromPayload`，`src/chat.mjs` 的 `openRunWithSession`） | 其它错误不自动重试（宿主换账号） | 已对齐（见 `docs/protocol.md`） |
| 10 | 会话管理 | 列表 / 改名 / 删除 / 已读 / 反馈 / 取消 / 编辑（`protocol.md` §9） | 全部不做 | 插件只发对话 | 不适用 |
| 11 | 未用到的网关方法 | `POST /api/agui/run-stream`（断线恢复）、`POST /api/agui/tool-call`、`POST /api/agui/history`、音乐/歌词/MV/音色生成接口（`protocol.md` §3.1、§10）；`tool-call` 形态已被 chat 的 `role:"tool"` 消息取代（`music-audio.md` §3.1） | 实现 `/api/agui/sessions/create`、`/api/agui/chat`、`/api/agui/generation-status`、`/api/asset/audioContent`（`src/http.mjs` 的 `ENDPOINTS`） | 断线不续跑、`tool-call` 不调、音色不接；`/openapi/musicbuddy/ai/video/*` 与 `/api/mv/*` 未接：协议只确认路径在 JS/`endpoints.json` 中，请求与响应字段未实测、未核实，宿主 `/v1/videos` 形状未验证，保留缺口不猜不实现（`docs/protocol.md`「视频 / MV 缺口」） | 未对齐（`docs/protocol.md` 已记） |

## 其它对齐项

| 项 | 结论 | 证据 |
|---|---|---|
| 模型限额 | `limit.context=1048576` 来自 SSE `contextWindowTokens` 实测；`limit.output=32768` 为保守值，未实测 | `docs/protocol.md`「模型限额」；逆文档 `protocol.md` §4.4 只测到自然输出下界约 28,892 字符（1.2–1.3 万 token），上游不接受 `max_tokens` 参数，32768 未实测到该档 |
| 套餐名 | 无产品名时不写 `plan` | `productId` 为空或无 active 产品返回 `undefined`；逆文档 `protocol.md` §5.3 的「免费版」是推断不是上游 `productName`，不编造（`docs/protocol.md`「套餐名」） |
| system prompt 首行 | 不注入 | 官网 72 个 bundle、`config/public-options`、真实 SSE 都没有身份句（`protocol.md` §8）；`package.json` 的 `systemPrompt.firstLine` 为空，`source` 写「未核实」 |
| 令牌与鉴权头、续期 | 已对齐 | `tme-header-token` + `X-MusicBuddy-Client-Version` + `Origin`/`Referer`（`src/http.mjs` 的 `requestHeaders`，`protocol.md` §3.2、§6.3）；上游无刷新接口（§6.4），插件 `auth.refresh` 返回 `undefined` 且 `keepAlive:false`（`index.mjs`） |
| 登录方式 | 已对齐 | 令牌落在 `localStorage['musicBuddyHeaderToken']`（`protocol.md` §6.3）；插件只给「浏览器登录」（`index.mjs` 的 `auth.methods`），CDP 读 localStorage 且要求 origin 一致（`src/login.mjs` 的 `readLoginValues`、`sameOrigin`），`try/finally` 回收窗口 |
| SSE 帧格式与结束标记 | 已对齐（结束更严格） | 按 `\n\n` 切帧、只取 `data:` 行、忽略 `id:` 行（`src/chat.mjs` 的 `createAguiStreamDecoder`，`protocol.md` §3.4）；上游没有 `[DONE]`，插件只在 `RUN_FINISHED` 后发 `stop` 与 `[DONE]`（`chunkFrame`），断流按失败处理（`consumeRun`） |
| CUSTOM 事件（计费/标题/上下文用量） | 未对接 | 上游下发 `musicbuddy.run_billing_summary`、`context_usage_updated`（`captures/14:191`）；插件不发 usage，也不篡改 |
| 邀请活动与里程碑 | 已对齐（bind 真实成功一次；里程碑领取路径未真实触发） | 桌面端先 `GET /api/referral/overview` 读自己的码与绑定状态，没码时 `POST /api/referral/code/claim` 领取，`canClaimMilestone` 为真且 `milestoneReward` 为 null 时 `POST /api/referral/milestone/claim`，再 `POST /api/referral/bind {inviteCode}`（`invite.md` §1.3、§2、§4.2、§7；`tasks.md` §5、§6）；插件 `collectInviteMetadata` 读 overview、自己没码且活动开放时先领码、达标时自动兑换里程碑（`milestoneMetadata`）、按「账号库账号（含没存码的旧账号，用其令牌现取）→ 内置码」取候选、每码先查名额、同一个码只 bind 一次（`src/invite.mjs`）；真实结果与样本见 `CHANGELOG.md` 0.3.1 / 0.3.2 |
| 图标来源 | 已对齐 | 官网 `apple-touch-icon` `sizes="180x180"`（`captures/01-home.html`）：`https://cdn-y.tencentmusic.com/fe/musicbuddy/base/app-install/apple-touch-icon.png` 实测 HTTP 200 `image/png` 9286 字节、PNG 头 180×180，data URI 12406 字符（≤1MB），写进 `package.json` 的 `magpie.icon` 与 `providers.musicbuddy.icon` |
| 每日登录奖励 | 已对齐 | 桌面端当天第一次 `POST /api/session/bootstrap` 时服务端自动发 `DAILY_LOGIN` +1000（`protocol.md` §5.5、`captures/65`）；客户端 `bootstrapOncePerBusinessDay` + 焦点跨天补发；插件 `ensureDailyLogin` 按 Asia/Shanghai 业务日每账号发一次，登录与额度刷新都会走到（`src/quota.mjs`）；站点无签到页与领取接口 |
## 性能分解（`measurements.md` §2–§3；单账号，`ds-v4.1-flash-official`，prompt=`1`）

| 段 | 实测 | 说明 |
|---|---|---|
| 单发端到端 | 均值 6.89s（6.40 / 6.90 / 7.32s，3 次） | 上游推理 + 网络，不可压缩 |
| 8 并发端到端 | 均值 7.85–8.24s，尾延迟 12.62s 一次；24 次里 1 次 `090037`，7.13s 后失败 | 相对单发 +14%～+20%，未翻倍；无 429 / 5xx / `RUN_ERROR`；插件同请求重试一次（`src/chat.mjs` 的 `openRunWithSession`）；上限取 8，`package.json` 两处一致 |
| 长输出 | 28,892 字符 154.1s，10 点 | 17,000 个 `TEXT_MESSAGE_CONTENT` 增量，约 2.1MB SSE |
| 本地开销 | 9108 字节 SSE 整条解析：中位数 0.65 ms、P95 1.28 ms（3 次重复 0.57–0.65 / 1.10–1.28）；0.3.5 起 2 MB 单帧按 1 KB 切片 2.02 ms（改造前 454.44 ms），2 MB 多帧按 1 字节切片 139.32 ms（改造前 332.62 ms）；0.3.6 起同一对话首轮 2 次上游、后续每轮 1 次（只发增量） | 会话复用按 token + 对话指纹缓存 `threadId`，缓存 64 条 LRU，前缀不一致或 `unknown_session` 才新建并全量重发（`src/chat.mjs` 的 `openRunWithSession`、`recallSession`）；模型目录按 token 缓存 60 秒、16 条 LRU（`src/models.mjs` 的 `catalogFor`），命中不再打上游；不设本地超时，只跟随宿主取消信号（`handleChatCompletion`）。基准脚本放 %TEMP%，不提交（Node v24.22.3） |
## 无效请求审计（同一对话首轮 2 个调用、后续轮 1 个；额度卡片 4 个并行 GET，其中 `/api/referral/overview` 按 token 缓存 60 秒；模型目录按 token 缓存 60 秒、16 条 LRU；音频按流转发，不整块读入；前缀均为 `https://www.musicbuddy.cn/openapi/musicbuddy`）

| 调用 | 用途 | 是否被使用 | 处置 |
|---|---|---|---|
| `POST /api/agui/sessions/create` + `POST /api/agui/chat` | 取 `threadId`，主对话流 | 是：`threadId` 传给 chat，正文/推理/结束标记来自 chat（`src/chat.mjs` 的 `createSession` → `openRunWithSession`）；同一 token 同一对话第二次起复用缓存 `threadId`，只发 `messages[knownCount..]` 增量 | 保留。缓存 64 条 LRU；前缀不一致、总条数不增长或 `unknown_session`（404 `protocol.md` §3.1）才新建会话并全量重发，不猜上游历史 |
| `GET /api/agui/models` | 宿主拉模型列表 | 是：`rate` / `name` / `tag` 进模型行（`src/models.mjs` 的 `catalogFromModels`） | 保留。只在拉列表时发，失败回落内置 7 条并标 `fellBack`（`catalogFor`） |
| `GET /api/points/current` + `upcoming-expirations` + `/user/info` + `/api/referral/overview` + `/api/products/list` | 余额、冻结、过期积分、账号名、邀请进度、套餐名 | 是：`availablePoints` 走余额窗口（`balance` + `balanceText`），`frozenPoints` 走 `aside` 窗口（`display` 只写数字），`totalExpiringPoints > 0` 才生成过期窗口，`displayName` 进卡片，`invitedCount` / `campaign.inviteLimit` 生成 `aside`「邀请 N / 上限」窗口（`src/quota.mjs` 的 `pointsWindows`、`readInviteState`、`readUsage`）；`productId` 空直接回「免费版」，非空最多 2 次（`SVIP`、`POINT_PACKAGE`）取 `currentlyInUse`（`resolvePlanName`） | 前三个保留，失败静默跳过；overview 失败/活动关闭/字段缺失都不加邀请窗口，结果按 token 缓存 60 秒；套餐名按 `productId` 缓存、同一账号只查一次 |
| `GET /api/referral/overview` + `POST /api/referral/code/claim` + `POST /api/referral/milestone/claim` + `POST /api/referral/bind` | 登录后取自己的码与绑定状态；没码时领取；达标时兑换里程碑；候选名额预检；提交邀请码 | 是：`metadata.inviteCode`（含领取结果）、`metadata.invite`、`metadata.milestone` 与链式换码（`src/invite.mjs` 的 `inviteMetadataOf`、`claimInviteCode`、`milestoneMetadata`、`peerInviteCodeWithRoom`）；领码只在自己没码且活动开放时发一次；里程碑只在真资格时发一次；bind 未绑定且 `canBind` 为 true 时最多成功一次，仅 `SELF_INVITE` / `CAPACITY_EXHAUSTED` 换下一个码（`bindInviteCode`） | 保留。只在登录成功且选项开启时发；每个 peer 一次 overview 兼作取码与名额预检；bind 不可逆，其它错误不重试 |

## 生图能力（2026-12-09 核查）

结论：无生图能力。

- 全量接口清单 `docs/reverse/musicbuddy/endpoints.json` 只有音乐、歌词、视频与唱歌数字人相关路径（`/openapi/musicbuddy/ai/song/*`、`/lyric/*`、`/ai/video/*`、`/singing-avatar/person-images/*`），没有 image / draw / t2i / images 路由。
- 模型目录 10 条，全部是 text / lyrics / music 类别（`src/models.mjs`），没有图像输出模型。
- 唱歌数字人 `person-images/face/start` 是照片人脸上传与检测，不是文字生图。

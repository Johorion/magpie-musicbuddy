# MusicBuddy 定向实测记录（2026-12-08）

本轮只做「未决数据」实测，不改插件代码；原始样本 `captures/2x-*.txt`。token 取自本机 Chrome `localStorage`（`musicBuddyHeaderToken:account`，长度 315，只进进程内存，未落盘、未打印）。

| 项目 | 结论 | 证据等级 | 积分 |
|---|---|---|---|
| 每个 text 模型的 `limit.output` 是否可由参数控制 | **不能**。body 顶层 `max_tokens`、`max_completion_tokens` 被完全忽略（设 8 仍输出 1060 / 1755 / 1942 / 1211 字符，四次对照全部完整长文），前端 bundle 内也无输出长度参数（`js/` 全量 grep `max_tokens/maxTokens/maxOutput/temperature/top_p` 零命中） | 抓包（4 次对照）+ 静态实证 | 7 |
| 真实输出上限 | **API 不暴露、不可设**。实测单次完整输出最长 **28,892 字符**（1..6000 每行一个整数，6000 行无缺、`RUN_FINISHED`、计 10 点、154.1 秒），约合 1.3 万 completion token，未见服务端截断；更大任务模型自限拒答（1..20000、1..15000 均拒），硬上限未定 | 实测（完整性与终止事件均有证据；硬上限只能给下界） | 19 |
| 并发阶梯 1/2/4/8 | **8 并发可用**：8 档 24 次全部成功，平均延迟 8.2s（单发 6.9s，+19%），最高 12.6s；2 档 11/12，唯一失败是建会话时网关瞬时超时 `090037`（复测两轮 8/8 全过） | 实测 | 49 |
| `versea` / `wenqu` 能否走 `/api/agui/chat` | **能**：均 HTTP 200、返回 `TEXT_MESSAGE_CONTENT`、`RUN_FINISHED`、正常计费（2 点 / 1 点），可作为 chat 模型列出 | 实测 | 3 |
| `/api/products/list` 带 token 的真实结构与 `currentlyInUse` | **字段存在但本账号全为 false**（免费账号，`points/current.productId=null`）；`POINT_PACKAGE` 档 400 `INVALID_ARGUMENT 购买积分包前需先成功购买SVIP商品`，取不到积分包结构 | 实测（免费账号视角；有 SVIP 时的 `true` 形态未取到） | 0 |
| 同一 `threadId` 多轮是否生效 | **生效**。第 2 轮（只带新 user 消息）正确答出 `7319`；`context_usage_updated.revision` 由 1 升 2，`usedInputTokens` 26070→26127 | 实测 | 3 |

报告口径：`limit.output` 的可用结论是「不可按 API 值确定」，能写进清单的是「实测下界 + 建议声明值」。

## 1. 方法与预算
- 请求基线完全按 `protocol.md` §3：先 `POST /api/agui/sessions/create` 取 `session.id`，再 `POST /api/agui/chat`，`state.model_id` 选模型。
- 每步前后读 `GET /api/points/current`；并发/长任务期间余额差会把别处结算算进来，所以单请求成本以流内 `musicbuddy.run_billing_summary.chargedPoints` 为准，总账以余额差为准。积分起点 **9904**（开工前另有他人在 9911→9905 花掉 6 点，不计入本轮），终点 **9823**，本轮消耗 **81 点**（预算 600，停止线 520，全程未接近）。
- 计费观察：短 prompt（`1`）每次 1 点（旧采集 `chargedPoints=2`，本轮多次为 1，按量浮动，不是固定 2）；长输出按量，28,892 字符那次 10 点。
- 明细：A 输出上限（参数对照 4 + 拒答与完整性 5）9 请求 26 点；B 并发阶梯首轮 19 + 复测 24 = 43 请求 49 点；C `versea` / `wenqu` 2 请求 3 点；D `products` / `user/info` 只读 3 请求 0 点；E 两轮会话 2 请求 3 点；合计 **59 次模型请求、81 点**。

## 2. A：输出上限
### 2.1 参数是否被接受
- prompt=`请详细解释量子纠缠，至少 800 字`，模型 `ds-v4.1-flash-official`，body 顶层分别加 `"max_tokens": 8` 与 `"max_completion_tokens": 8`，各测两轮，四次均 HTTP 200 + `RUN_FINISHED`：拼接字符数 1060 / 1755 / 1942 / 1211，`TEXT_MESSAGE_CONTENT` 事件数 604 / 1026 / 1122 / 717，reasoning 字符 1920 / 735 / 2571 / 1455，chargedPoints 1 / 1 / 2 / 3，耗时 12.32 / 15.68 / 22.84 / 11.18s（复测样本 `captures/2x-a1-output-length-params.txt`）。
- 四次都是完整长文（结尾完整收尾句，非截断），字符数只随 prompt 与采样波动、与参数值 8 无关；若 8 token 生效，输出应是十几个字符。结论：**参数被忽略，协议不接受输出长度控制**，A2 二分因此不适用。

### 2.2 自然最长输出
- 2000 个用户对象 JSON：200、334 字符、模型拒答（不编造用户数据）、3 点、19.0s。
- 1..2000 单行 JSON 数组：200、8933 字符、1..2000 完整、4 点、36.9s。
- 1..20000 单行 JSON 数组：200、194 字符、模型自述「2 万整数约 10 万字符，单条放不下」并建议每次 5000、1 点、6.5s。
- **1..6000 每行一个整数：200、28892 字符、6000 行 1..6000 无缺无跳、10 点、154.1s。**
- 1..15000 每行一个整数：200、130 字符、模型拒答、1 点、5.2s。以上全部 `RUN_FINISHED`、无 `RUN_ERROR`。
- 28892 字符那条有 17,000 个 `TEXT_MESSAGE_CONTENT` 增量，末尾是 `5999`、`6000`，随后 `TEXT_MESSAGE_END` → `run_billing_summary` → `RUN_FINISHED`；按「每行一个 4 位数」估算约 1.3 万 completion token，说明 8192 token 一类常见上限不成立。
- 继续加大时拦住我们的是**模型自己**（明确说单条发不出 10 万字符），不是服务端错误，硬上限无法用「逼满」法测出。清单口径：`limit.output` 无法按 API 值确定，实测单次完整输出 ≥28,892 字符（≈1.3 万 token）、无服务端截断，上报值取 32768，备注「不可设、实测下界 28892 字符」。
- 副作用：长输出不影响上下文窗口（`contextWindowTokens` 恒 1,048,576，`usedInputTokens` 只随输入增长 26,059～26,127）；流内每帧约 130 字节 SSE 开销，6000 行任务产生 2.1MB SSE，插件侧不要按字节数估算输出长度。

## 3. B：并发阶梯
模型 `ds-v4.1-flash-official`，prompt=`1`，每路各自「建会话 → 聊天」，同时发起：
- 1 档 3/3：墙钟 7.43s，平均 6.89s，最小 6.40s，最大 7.32s。
- 2 档 11/12（轮 1 3/4，轮 2、3 各 4/4）：墙钟 7.56 / 9.26 / 7.81s，平均 6.92 / 7.20 / 6.84s，最小 6.41 / 6.06 / 6.26s，最大 7.51 / 9.16 / 7.81s。
- 4 档 4/4：墙钟 8.14s，平均 6.68s，最小 6.16s，最大 8.10s。
- 8 档 24/24：墙钟 10.60 / 12.67 / 9.08s，平均 8.21 / 8.24 / 7.85s，最小 5.67 / 6.07 / 5.70s，最大 10.59 / 12.62 / 9.07s。
- 唯一失败：`POST /api/agui/sessions/create` 返回 `{"code":"090037","message":"网关路由超时","success":false}`，7.13s 后失败，**不是 429，也不是额度问题**；同档位复测两轮 8/8 全过，判为网关瞬时抖动。全程无 429 / 5xx / `RUN_ERROR`。
- 8 档平均 7.85～8.24s，对比单发 6.89s 是 +14%～+20%，**没有翻倍**；尾延迟 12.6s 出现过 1 次。结论：建议 `maxConcurrency = 8`；留余量取 4 也几乎无损（平均 6.68s，与单发持平）；建会话阶段必须带重试（`090037` 重试一次即可）。

## 4. C：lyrics 模型能否走 chat
- `versea`：200、84 个 `TEXT_MESSAGE_CONTENT` 增量、133 字符、`RUN_FINISHED`、2 点、5.74s，正常对话口吻并反问用户意图。
- `wenqu`：200、53 个增量、84 字符、`RUN_FINISHED`、1 点、4.67s，形态同上。
- 事件序列与 text 模型一致（`RUN_STARTED → assistant_reply → TEXT_MESSAGE_START → REASONING_* → TEXT_MESSAGE_CONTENT → TEXT_MESSAGE_END → run_billing_summary → RUN_FINISHED`；`wenqu` 该次无 `session_title_generated`，不影响）。结论：`versea` / `wenqu` 可以作为对话模型列出，不需要单独通道。

## 5. D：套餐与账号结构
- `GET /api/products/list?transactionType=SVIP` → 200，4 条，`currentlyInUse` 全 `false`：`mb_svip_year_recurring_005aeac1d4f744bbb45bbea89cb0bb98`（连续包年，YEAR，678.0，giftPoints 211200，RECURRING）、`mb_svip_quarter_recurring_6151ce788396400c9b0cd584af9dde15`（连续包季，QUARTER，218.0，52800，RECURRING）、`mb_svip_month_recurring_692ff37ddacf468fb997d0bebb1a1441`（连续包月，MONTH，88.0，17600，RECURRING）、`mb_svip_month_once_6bfc8397bf324b77832f8104d558cf5a`（单次月卡，MONTH，110.0，17600，ONE_TIME）。
- 对象键（真实）：`id, productCode, productName, description, testProduct, transactionType, productTier, purchaseMode, displayPrice, durationMonths, grantCycleDays, pointValidityDays, billingMode, billingCycleDays, giftPoints, benefits[], commerceProductId, skuId, discountText, currentlyInUse`。`currentlyInUse` 确实存在，但与「当前在用套餐」一致的是 `points/current.productId`（本账号 `null`）；免费账号下 4 条全 `false`，所以不能用它判断免费版，只能判断「买过的那个套餐」。
- `GET /api/products/list?transactionType=POINT_PACKAGE` → 400 `{"code":"INVALID_ARGUMENT","message":"购买积分包前需先成功购买SVIP商品"}`（业务前置条件，不是鉴权问题）。`GET /openapi/musicbuddy/user/info` → 200：`displayName=M_934697`、`accountId=5491211`、`phone=+86*<masked>`（服务端已脱敏）、`phoneBound=true`、`blacklisted=false`、`userStatus=50`、`featureKeys=["MUSICBUDDY_ACCESS"]`、`hasLogo=false`。

## 6. E：两轮会话
同一 `threadId=8eaab00d-4898-4a46-8b08-aefdda749838`：第 1 轮 `[user: 记住数字 7319，只回复「已记住」]` → 200、回答 `已记住`、1 点、`usedInputTokens` 26070、`revision` 1；第 2 轮 `[user 7319 那句, assistant 上轮回答, user: 我刚才让你记的数字是多少？]` → 200、回答 `7319`、2 点、26127、2。
- 第 2 轮命中 `7319`（4 字符）；`usedInputTokens` 只涨 57，说明服务端用的是自己保存的 thread 状态，多轮靠 `threadId`，不靠客户端拼 messages。结论：同一 `threadId` 多轮生效，插件侧可以只发新消息 + 正确 `threadId`。

## 7. 未做项
- A2 二分找 `limit.output`（A1 已证参数被忽略，二分无意义）；输出硬上限的具体 token 数（模型自限，超过约 6000 行就拒答，只能给下界）。
- `POINT_PACKAGE` 真实结构（免费账号被 400 前置条件挡住）；`currentlyInUse=true` 的形态（账号没有 SVIP）。
- 12/16 档并发（任务范围只到 8，8 档已全部成功且延迟未翻倍）；music 分类模型（`tme-standard`/`mureka_*`）走 chat（不在本轮范围，且会触发音乐生成计费）。

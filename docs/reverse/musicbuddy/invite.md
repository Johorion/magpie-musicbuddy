# MusicBuddy 邀请活动逆向（invite）

- 站点 `https://www.musicbuddy.cn/`；活动 `MusicBuddy码上见-活动激励`，campaignKey `musicbuddy-msl`，campaign id `9`，configVersion `9`；活动期 `2026-11-19T16:00:00Z` 至 `2026-12-31T15:59:59Z`（`captures/30-referral-overview-authenticated.txt`）；逆向日期 2026-12-08。
- 边界：只做只读 GET 与静态分析，未执行任何 POST 绑定/领码/领取；因此「绑定错误码」是反编译实证（前端枚举 + 分支），不是实测触发。
- 证据等级：抓包实证 / 反编译实证 / 配置实证 / 推断 / 未决。产物：`captures/30`~`35`（已脱敏，不含 token / 手机号）；前端 chunk 均 2026-12-08 从 `https://cdn-y.tencentmusic.com/fe/musicbuddy/base/assets/` 下载，偏移为 minified 文本的字符偏移，文件字节数见 §9。

## 0. 七项结论

| # | 问题 | 结论 | 证据等级 |
|---|---|---|---|
| 1 | 自己的邀请码来自哪里、字段名、格式 | `GET /api/referral/overview` 的 `data.inviteCode`；`user/info` 不返回邀请码；字段名统一 `inviteCode`（不是 invite_code / referralCode / invitationCode）；6 位 `[A-Z0-9]`，服务端与前端都用 `^[A-Z0-9]{6}$` 校验；`null` 表示未生成，由 `POST /api/referral/code/claim`（body `{campaignKey}`）领取后返回 | 抓包 + 反编译 |
| 2 | 被邀请人提交邀请码的接口 | `POST /api/referral/bind`，body `{"inviteCode":"ABC123"}`，必须带 `tme-header-token`；成功条件 `code==="0"`、`data.bindingStatus==="BOUND"`、`data.inviteCode` 为 6 位码或 null、`data.rewards[]` 为本次发放奖励 | 反编译（接口/字段/错误码）；未实测绑定 |
| 3 | 邀请上限 | 活动级 `campaign.inviteLimit=10`，每码可绑 10 个被邀请人（UI「您的邀请码可分享给 10 位用户」）；名额在提交绑定成功时由服务端扣减，满额返回 `REFERRAL_CAPACITY_EXHAUSTED`；付费不占名额，是独立第二档：`paidTargetCount=5`、`paidCount`、`/api/referral/paidInvitees` | 抓包（10/5 配置）+ 反编译（满额错误）+ 推断（绑定即占名额） |
| 4 | 奖励领取 | `/api/referral/rewards` 是奖励流水（分页），不是待领取列表；绑定奖励（邀请人/被邀请人各 1000 积分，语义推断）随绑定自动发放，无领取接口；唯一主动领取是里程碑 `POST /api/referral/milestone/claim`（body `{campaignKey}`），返回 `rewardStage:"MILESTONE"`、`pointsAmount`、`promotionAmount`、`claimNo` | 抓包（流水空列表结构）+ 反编译（字段与接口） |
| 5 | 页面完整流程 | 进 `/pages/invite-activity` → `GET overview` → 并行 `GET invitees`（pageSize=100）+ `GET rewards`（pageSize=20）→ 付费模块再 `GET paidInvitees`；未领码点「获取专属邀请码」→ `POST code/claim`；提交邀请码 → `POST bind`；里程碑兑换 → `POST milestone/claim` | 反编译 + 抓包 |
| 6 | 新用户是否自动带邀请参数 | 有 URL 参数机制，无 localStorage 持久化；`?entry=invite-code&inviteCode=XXXXXX` 在 `/app` 打开邀请码弹窗并预填，`/pages/invite-activity?inviteCode=XXXXXX` 预填活动页；打开 `entry=invite-activity` Drawer 或从 Guide 进 `/app` 时从地址栏删除 `entry` 与 `inviteCode`；未登录点提交先拉起登录，登录 + 绑手机后自动提交该码；未发现 `__mbFreshLogin` 类标记 | 反编译 |
| 7 | 每个账号的邀请码是否稳定 | 稳定：同一账号连续两次 overview 返回同一 `inviteCode`（`7WGAX9`），码由服务端按账号持久化，前端只读 | 抓包 |

## 1. 自己的邀请码（字段、来源、格式）

- 字段：overview `data.inviteCode`（string(6) | null，当前账号的专属码）；overview `data.binding.inviteCode`（已绑定的别人的码，客户端改名 `redeemedCode`）；`code/claim` 与 `bind` 的 `data.inviteCode`（领取结果 / 绑定回显）。
- `GET /openapi/musicbuddy/user/info` 字段只有 `accountId / blacklisted / hasLogo / userStatus / phone / displayName / featureKeys / phoneBound`，**没有邀请码字段**（抓包，`user/info` 已核对）；邀请码唯一来源是 referral 域。
- 格式（`electron-platform-adapter-VhhiwS3N.js`（6,563 字节）开头常量 `A=6`，`post-login-account-identity-flow-Be6uzCwz.js`（142,745 字节）的 `jn` 解析器）：6 位大写字母+数字；输入去所有空白并把 `a-z` 转 `A-Z`；校验文案「邀请码最多为6位，无法继续输入」（长度 > 6）、「邀请码仅支持英文字母和数字」（非 `^[A-Z0-9]*$`）、「请输入完整的6位邀请码」（长度 < 6）；服务端响应校验 `/^[A-Z0-9]{6}$/u`；无 0/O、1/I 排除规则，字符集就是完整 `[A-Z0-9]`。
- 领码：`POST /openapi/musicbuddy/api/referral/code/claim`，`Content-Type: application/json` + token，body `{"campaignKey":"musicbuddy-msl"}` → `data.inviteCode`；前端 `Nr()` 只在 `overview.inviteCode === null` 且用户点「获取专属邀请码」时调用，返回必须匹配 6 位，否则报「暂时无法确认邀请码，请重试」（反编译，`invite-activity-page-CaheuRmh.js` 偏移 95,917）。

## 2. 提交邀请码（bind）与错误码

- 请求 `POST /openapi/musicbuddy/api/referral/bind`，`Content-Type: application/json` + token，body 只有 `{"inviteCode":"7WGAX9"}`（路径与字段来自 `post-login-account-identity-flow-Be6uzCwz.js` 偏移 80,960 的 `qc`/`je`）；未登录在网关层返回 `090001`（同域 overview 无 token 同为 090001，bind 走同一鉴权）；手机号未绑定返回 `REFERRAL_PHONE_REQUIRED`，前端在登录后、提交前由 `cn` 状态机拦截并拉起绑定。
- 成功响应前端消费：`code === "0"`、`data.bindingStatus === "BOUND"`、`data.inviteCode === null || /^[A-Z0-9]{6}$/.test(...)`，`acceptedPoints = data.rewards.reduce((s, r) => s + r.pointsAmount, 0)`（`reg-obs` 偏移约 8,000 的 `tt()`）；成功后展示「接头成功！送你 N 积分」，并把 `overview.binding` 更新为已绑定码。

服务端错误用响应体 `code`（字符串）返回，前端 `BusinessApiError.code = String(body.code)`，`Retry-After` 转 `retryAfterMs`（`request-client-rtEVPRrz.js`）：

| `code` | 前端文案 | 说明 |
|---|---|---|
| `REFERRAL_CODE_INVALID` / `INVALID_ARGUMENT` / `REFERRAL_INVALID_ARGUMENT` | 邀请码错误，请检查后重新输入 / 提交信息不正确，请检查后重试 | 码不存在或参数错误 |
| `REFERRAL_SELF_INVITE` | 不能填写自己的邀请码 | 自己的码；已知自己码时前端本地拦截 |
| `REFERRAL_ALREADY_BOUND` | 无（按已绑定处理） | 已绑定过；前端重拉 overview，展示 `binding.inviteCode` |
| `REFERRAL_CAPACITY_EXHAUSTED` | 该邀请码的邀请额度已用尽，请更换邀请码后重试 | 达到邀请上限 |
| `REFERRAL_CAMPAIGN_CLOSED` | 活动未开放或已结束，暂时无法绑定 | 活动关闭/过期 |
| `REFERRAL_PHONE_REQUIRED` | 请先绑定手机号后再试 | 未绑手机 |
| `REFERRAL_VERSION_CONFLICT` | 活动信息已更新，请确认后重试 | 活动配置版本冲突 |
| `REFERRAL_BUSY` / `GROWTH_BUSY` | 操作过于频繁或服务繁忙，请稍后重试 | 带 `retryAfterMs` |
| `GROWTH_UNAVAILABLE` / `INTERNAL_ERROR` | 服务暂时不可用，请稍后使用同一码重试 | 服务端异常 |
| `MUSICBUDDY_ACCESS_DENIED` / `MUSICBUDDY_ACCESS_UNAVAILABLE` | 当前账号暂无法参与活动，请确认账号状态或切换账号 | 无内测权限/被限制，或账号状态查询失败 |

- 证据：`electron-platform-adapter-VhhiwS3N.js` 的枚举 `G`（错误码）与 `se`（文案）、`reg-obs.js` 的 `nt()` 映射，均反编译实证；本轮未触发真实 bind 错误。
- 客户端预检查（发 POST 前）：已登录、账号 Ready、非受限（`MUSICBUDDY_ACCESS`）、已绑手机；`overview.open === true` 且无 `binding`；输入等于自己的码则本地判 self-invite 不发请求；同一码请求在飞行中则拒绝并发（「正在绑定，请稍候」）；结果为 Reward / CampaignClosed / VersionConflict 时 `load(true)` 强刷 overview。

## 3. 邀请上限与名额

- 配置（`captures/30`）：`campaign.inviteLimit = 10`、`paidTargetCount = 5`、`milestoneLimit = 99`；`data.invitedCount = 0`、`paidCount = 0`、`songQualifiedCount = 0`、`milestoneRemaining = 99`。
- UI（反编译）：标题「您的邀请码可分享给${shareLimit}位用户」（`shareLimit = campaign.inviteLimit`）；付费模块「激励二：成功邀请${paidTargetCount}人订阅得限量荣誉」；槽位数 `Math.max(shareLimit, invitees.length)`。
- 名额按绑定计（推断）：`inviteLimit` 管被邀请人提交邀请码成功后的名额，绑定成功即进 `/api/referral/invitees` 列表、`invitedCount` 增加；付费不计入。付费是独立第二档，由 `/api/referral/paidInvitees` 的 `totalPaidCount` 统计，只有被邀请人完成付费订阅才计入 `paidCount`。`songQualifiedCount` / `songQualifiedAt` 是作歌激励的单独计数（对应 `songPoints=0` / `songPromotion=1000`），也不是名额条件。
- 判断位置：服务端 bind 接口；前端没有本地名额预检查（只查格式、自己的码、活动开关、账号资格）。满额时 bind 返回 `REFERRAL_CAPACITY_EXHAUSTED`。邀请人侧 overview 无 `full` / `remaining` 字段，满额时预计 `invitedCount == inviteLimit`、10 个槽全满（推断，未实测）；满额不影响邀请人打开活动页、分享或查历史，只影响新被邀请人绑定。
- `overview.data.canBind` 表示当前账号是否还能提交别人的邀请码（未绑定 + 资格满足），不是自己码的剩余名额；已绑定或受限时预计 false（推断；本轮 `canBind=true`、`binding=null`）。
- 证据拆分：`inviteLimit` / `paidTargetCount` / `invitedCount` / `paidCount` / `songQualifiedCount` 相互分离（抓包 + 反编译）；「绑定成功立即占用 1 个名额」为推断（`CAPACITY_EXHAUSTED` 在 bind 分支返回、invitees 只含已绑定用户、`invitedCount` 与名额同源），本轮无法在不绑定真实账号的前提下实测。

## 4. 奖励与领取

- `GET /api/referral/rewards?campaignKey=musicbuddy-msl&pageSize=20[&afterId=<id>]` → `data.items[] = { rewardId, behaviorText, invitee: { displayName, avatarUrl } | null, pointsAmount, promotionAmount }`、`data.nextAfterId`、`data.hasMore`。它是奖励流水（「邀请好友奖励」历史），不是待领取清单：bind 成功响应直接带 `data.rewards[]`，说明绑定奖励随绑定发放（字段语义推断，流水结构反编译实证）；`overview.pointsAmount` / `promotionAmount` 是累计值；没有「领取绑定奖励」的接口。
- 里程碑 `POST /api/referral/milestone/claim`，body `{"campaignKey":"musicbuddy-msl"}` → `data.rewardStage === "MILESTONE"`、`pointsAmount >= 0`、`promotionAmount >= 0`、`claimNo`（可选，限量称号编号）；前置 `overview.canClaimMilestone === true` 且 `milestoneReward === null`。
- 奖励配置（`captures/30`，数值实证、语义推断）：`inviterBindPoints=1000` / `inviterBindPromotion=0` / `inviterBindValidDays=7`；`inviteeBindPoints=1000` / `inviteeBindPromotion=0` / `inviteeBindValidDays=7`；`songPoints=0` / `songPromotion=1000` / `songValidDays=1`；`milestonePoints=5000` / `milestonePromotion=5000` / `milestoneValidDays=30`。推断：邀请人/被邀请人各 1000 积分（7 天有效），被邀请人作歌给 1000 音乐推，邀请满 5 个付费订阅可领 5000 积分 + 5000 音乐推，前 99 名有称号。
- `GET /api/points/reward-rules` 只返回「首次登录 10000 / 每日登录 1000」，不含邀请奖励；邀请奖励配置在 overview 的 campaign 对象里（`captures/34-points-reward-rules.txt`）。
- 里程碑错误（`invite-activity-page-CaheuRmh.js` 偏移 101,553 的 `Pr()`）：`REFERRAL_MILESTONE_INELIGIBLE` →「暂未获得兑换资格，请刷新进度后重试」；`REFERRAL_CAMPAIGN_CLOSED` →「活动已结束，暂时无法兑换」；`REFERRAL_BUSY` / `REFERRAL_VERSION_CONFLICT` →「当前兑换人数较多，请稍后重试」；其他 →「兑换结果暂时无法确认，请刷新进度后重试」。

## 5. 页面流程

- 入口：`/pages/invite-activity` 独立活动页；`/app?entry=invite-activity` 主壳打开 Drawer 并删除地址栏 `entry` 与 `inviteCode`；`/app?entry=invite-code&inviteCode=XXXXXX` 自动开码弹窗并预填；`/pages/invite-activity?inviteCode=XXXXXX` 预填；`/pages/invite-activity?entry=my-invite-code` 滚动到「我的邀请码」。
- 调用顺序：读 `location.search` 解析 `invitedCodeFromUrl`（`entry` 必须为空或 `invite-code`）→ `GET overview`（`open == false` 显示「活动未开放或已结束」并结束）→ 已登录且 `inviteCode == null` 且点「获取专属邀请码」则 `POST code/claim` 取 `ownCode` → 已登录时并行 `GET invitees`（pageSize=100）与 `GET rewards`（pageSize=20），两个列表都按 `nextAfterId` 翻页，付费模块可见时再 `GET paidInvitees`。
- 提交：`normalize`（去空白 + 大写）→ 格式不合法显示输入错误；等于 `ownCode` 显示「不能填写自己的邀请码」；`binding != null` 显示已绑定；否则 `POST bind`，`code != "0"` 显示映射文案，成功显示「接头成功！送你 {sum(pointsAmount)} 积分」并重拉 overview。里程碑：`canClaimMilestone` 为真时 `POST milestone/claim`，之后刷新 overview + invitees + paidInvitees。
- 刷新：`visibilitychange` 变可见时 `refresh()`，先 `GET overview(true)` 成功后再并行 `GET invitees` 与 `GET paidInvitees`；奖励流水只在「展开更多奖励」时按 `afterId` 翻页（pageSize=20），邀请进度列表按 `afterId` 翻页（pageSize=100）直到 `hasMore=false`。

## 6. 新用户带邀请参数的机制

- URL 解析（`reg-obs.js` 偏移 24,986）：参数名 `inviteCode`；有效形式 `?entry=invite-code&inviteCode=ABC123` 与 `?inviteCode=ABC123`（无 entry 也行）；`entry` 为其它值时该弹窗逻辑不读 `inviteCode`；`?entry=invite-activity` Drawer 打开时主壳 `delete("entry")`、`delete("inviteCode")`（`main-B_K3Ttqf.js` 偏移 2,374,336），Guide 点「去创作」进 `/app` 也删除这两个参数；首页码弹窗只预填，不立即改写地址栏。
- 弹窗与自动提交：首页码弹窗（`web-debug-tools-Cx7FeK6X.js` 的 `qr`，偏移 11,506）解析到 URL 码且账号不受限时 `open:true`、`initialCode:code`，只预填不自动提交；用户点提交进入 `cn` 状态机 `confirm(code)`（`reg-obs.js` 偏移约 33,800）：未登录先把码存内存 `pendingCode` 并 `openLogin()`，登录完成、账号 Ready、非受限、已绑手机后自动 `submitCode(pendingCode)`，不需用户再输。
- 只有内存保存，没有 `localStorage` / `sessionStorage` 持久化邀请码（主 bundle 的 localStorage 只用于 `musicbuddy.account-onboarding.profile-draft.v1`）；相关 chunk 中未发现 `__mbFreshLogin` / `mbFreshLogin` / `freshLogin`（全量 138 chunk 未逐个扫描）。
- 结论：链路是「带 `inviteCode` 的分享链接 → 打开首页/活动页 → 弹窗预填 → 用户点提交 → 未登录先登录 → 登录成功后自动提交绑定」；无「注册接口直接携带邀请码」或「服务端按首登自动绑定」的证据。

## 7. 接口清单与错误码

统一前缀：浏览器侧 `/openapi/musicbuddy` + 下表路径；同源 `https://www.musicbuddy.cn` 反代，生产网关 `https://y.tencentmusic.com`。

| 方法 | 路径 | 鉴权 | 参数 / body | 响应关键字段 | 证据 |
|---|---|---|---|---|---|
| GET | `/api/referral/overview` | token | query `campaignKey`（必填，缺失 HTTP 400 `INVALID_ARGUMENT`） | `campaign{inviteLimit,paidTargetCount,milestoneLimit,inviterBindPoints,inviteeBindPoints,songPoints,songPromotion,milestonePoints,milestonePromotion,...}`, `open`, `inviteCode`, `invitedCount`, `paidCount`, `songQualifiedCount`, `pointsAmount`, `promotionAmount`, `milestoneRemaining`, `canBind`, `canClaimMilestone`, `binding{inviteCode}`, `milestoneReward`, `badge` | 抓包 + 反编译 |
| POST | `/api/referral/code/claim` | token | `{campaignKey}` | `data.inviteCode` | 反编译 |
| POST | `/api/referral/bind` | token | `{inviteCode}` | `data.bindingStatus="BOUND"`, `data.inviteCode`, `data.rewards[]{pointsAmount,...}` | 反编译 |
| GET | `/api/referral/invitees` | token | query `campaignKey`, `pageSize`, `afterId?` | `items[]{invitationId,displayName,avatarUrl,songQualifiedAt}`, `nextAfterId`, `hasMore` | 抓包 + 反编译 |
| GET | `/api/referral/paidInvitees` | token | query `campaignKey` | `totalPaidCount`, `displayInvitees[]{invitationId,displayName,avatarUrl}` | 抓包 + 反编译 |
| GET | `/api/referral/rewards` | token | query `campaignKey`, `pageSize`, `afterId?` | `items[]{rewardId,behaviorText,invitee{displayName,avatarUrl},pointsAmount,promotionAmount}`, `nextAfterId`, `hasMore` | 抓包 + 反编译 |
| POST | `/api/referral/milestone/claim` | token | `{campaignKey}` | `data.rewardStage="MILESTONE"`, `pointsAmount`, `promotionAmount`, `claimNo` | 反编译 |
| GET | `/api/points/reward-rules` | token | — | `items[]{scene,sceneName,ruleName,incentiveRule,rewardPoints,validityDays,frequencySummary}` | 抓包 |

- 响应包络：`{code:"0", message:"success", data, requestId, traceId}`；错误为 `{code:"<字符串错误码>", message, data:null, requestId, traceId}`。
- 错误码补充（`captures/35-referral-overview-errors.txt`、`captures/12-userinfo-noauth.txt`）：overview 缺 `campaignKey` → HTTP 400 `INVALID_ARGUMENT`（`message: campaignKey: must not be blank`）；无 token → 200 `090001`；错误/过期 token → 200 `100010`；错误 `campaignKey` → 200 `code:"0"` 且 `data.campaign=null`、`open=false`、`inviteCode=null`、`canBind=false`。

## 8. 当前账号的邀请数据（抓包）

账号 `M_934697` / accountId `5491211`：

| 字段 | 值 |
|---|---|
| 自己的邀请码 | `7WGAX9`（两次连续请求相同） |
| 活动状态 | `open=true`，campaignStatus `OPEN` |
| 计数 `invitedCount` / `paidCount` / `songQualifiedCount` | 0 / 0 / 0 |
| 上限 `inviteLimit` / 剩余可邀请 | 10 / 10（`inviteLimit - invitedCount`，推断） |
| 付费目标 `paidTargetCount` | 5 |
| `binding` / `canBind` | null / true（未绑定别人的码） |
| 累计 `pointsAmount` / `promotionAmount` | 0 / 0 |
| 里程碑 | `milestoneRemaining=99`，`canClaimMilestone=false` |
| 列表 | 邀请列表、奖励流水、付费邀请列表全空（`items=[]`、`hasMore=false`、`totalPaidCount=0`） |

## 9. 证据来源（chunk 与偏移）

所有 chunk 均为 2026-12-08 下载：

| 文件（下载字节） | 用途与关键偏移 |
|---|---|
| `main-B_K3Ttqf.js`（2,477,359） | 路由表、主壳入口、`?entry=invite-activity` Drawer、删除 URL 参数：2,373,834（`Dlt`）、2,374,336（delete entry/inviteCode） |
| `invite-activity-page-CaheuRmh.js`（121,934） | 活动页、进度/奖励/付费模块、提交与领奖：95,917（code claim `Nr`）、96,143（invitees `Sr`）、96,725（rewards `Ir`）、100,664（paid `Fr`）、101,144（milestone `Rr`）、106,031（`submitCode`） |
| `post-login-account-identity-flow-Be6uzCwz.js`（142,745） | referral API 声明、overview 解析：80,777（7 个 API）、81,595（`jn`）、82,837（`Wc` 完整解析） |
| `register-web-observability-user-BeA3iWP2.js`（36,910） | 邀请码校验、bind、URL 参数、自动提交状态机：9,822（`Bn` bind）、24,986（`inviteCode` 参数 + `Ln`）、33,800（`cn` 自动提交） |
| `electron-platform-adapter-VhhiwS3N.js`（6,563）、`web-debug-tools-Cx7FeK6X.js`（50,906）、`request-client-rtEVPRrz.js`（49,780） | 码长度/字符集、错误码枚举与文案（开头常量区 `A=6`、`G`、`se`、`le`）；首页码弹窗 `qr` 偏移 11,506；`BusinessApiError`（`code`、`retryAfterMs`） |

静态片段未单独落到 `js/`：本文件已引用文件名与偏移，复核时用同一 CDN URL 重新下载即可。

## 10. 未决项

| # | 未决项 | 现状 | 需要什么才能确认 |
|---|---|---|---|
| 1 | 「绑定成功即占用 1 个邀请名额」 | 推断（`CAPACITY_EXHAUSTED` 在 bind 分支；`invitedCount` 与名额同源） | 用从未绑定过的测试账号绑定一个还有名额的码，再查邀请人的 `invitedCount` / `invitees` 是否 +1 |
| 2 | 满额时邀请人 overview 的确切表现 | 推断（`invitedCount == inviteLimit`，槽位全满，无 full 字段） | 把测试码绑定到 10 个一次性账号，观察 overview 与页面 |
| 3 | bind 错误码的真实 HTTP 状态码 | 未决（前端只读 body.code，不依赖状态码） | 对测试账号提交不存在/已满的码，抓状态与 body |
| 4 | `code/claim` 是否幂等、邀请码是否永久不变 | 已实测一次（2026-12-09）：新账号未领码时 `POST code/claim` 返回 200、`data.inviteCode = "0Z9J4U"`，绑定关系不变；重复 claim 的返回值与错误码仍未测 | 对新账号先 claim 两次比较返回值，再等配置版本变更后复查 |
| 5 | 绑定关系是否可解除 | 未发现任何 unbind 接口 | 只能看服务端/客服能力，前端无入口 |
| 6 | `__mbFreshLogin` 是否存在 | 相关 chunk 未发现，全量未扫 | 全量 138 chunk 扫描，或真实新账号首登抓包 |
| 7 | 付费档 `paidInvitees` 的完整字段与分页 | 只看到 `totalPaidCount` 与 `displayInvitees`，空账号无样本 | 需要一个已付费被邀请人的账号 |
| 8 | 邀请奖励 `rewards[]` 的真实条目结构 | 只从代码看到 `pointsAmount` 求和，空账号无样本 | 成功绑定一次后读 bind 响应或 rewards 流水 |

- 实测绑定的前提（绑定不可逆：成功后 `binding` 永久指向该码，前端无解绑接口）：一次性被邀请账号（从未绑定、已登录、已绑手机、有 `MUSICBUDDY_ACCESS`、未受限，不能用主账号）；一个可牺牲的码（最好用测试账号新领的码）；先记录邀请人 `overview.invitedCount` / `invitees` / `pointsAmount` 与被邀请人 `overview` / `points` / `expirations` 基线；只做一次 bind 并记录 HTTP 状态、body、`data.rewards`、invitees 是否 +1、双方积分变化；满额测试需 10 个一次性账号或用 `ysit` / `ypre` 的独立 campaign，不要在生产活动刷满真实邀请人的码；错误码测试用一次性账号分别提交不存在/自己的/活动关闭的码，每次确认账号仍未绑定。
- 禁止：用主账号提交任何别人的码；用真实用户的码做满额测试；把测试账号的绑定关系留给真实活动统计。

## 11. 本轮新增样本

`captures/30-referral-overview-authenticated.txt`（已登录 overview 完整响应，含 campaign 配置、inviteCode、计数）、`31-referral-invitees-authenticated.txt`（邀请进度空列表）、`32-referral-paid-invitees-authenticated.txt`（付费邀请空列表）、`33-referral-rewards-authenticated.txt`（奖励流水空列表）、`34-points-reward-rules.txt`（积分奖励规则）、`35-referral-overview-errors.txt`（缺参 / 错 campaignKey / 无 token 三种错误）。所有样本不含 token、手机号、完整昵称，`displayName` / `phone` 已截断为前两位 + `***`。

## 12. 插件实现位置（0.3.2）

| 项 | 位置 |
|---|---|
| 内置码与活动 key | `package.json` 的 `magpie.providers.musicbuddy.inviteCode = "7WGAX9"`、`inviteCampaignKey = "musicbuddy-msl"`，由 `src/manifest.mjs` 的 `PROVIDER_INVITE_CODE` / `PROVIDER_INVITE_CAMPAIGN_KEY` 读出 |
| 选项 `invite`（默认开） | `providers.musicbuddy.options` → `index.mjs` 的 `auth.options`；代码用 `input.magpie.option(provider, "invite")` 读（`src/invite.mjs` 的 `inviteEnabled`） |
| overview 与候选链 | `src/invite.mjs` 的 `readReferralOverview` / `referralState`；`inviteCandidates` 收录账号库里每个账号（按 `plugin-auth.json` 插入顺序，内置码最后兜底），`peerInviteCodeWithRoom` 用该账号令牌取码并预检名额（`invitedCount >= campaign.inviteLimit` 跳过）；账号没存 `metadata.inviteCode` 时用 overview 现取，去重按实际解析出来的码做 |
| 自己没码时领取 | §1.3 的 `POST /api/referral/code/claim`（body `{campaignKey}`）；`src/invite.mjs` 的 `claimInviteCode` 只在 `data.inviteCode` 为空且 `data.open` 为 true 时调一次，返回码写进 `metadata.inviteCode`；失败只记 `invite.reason`，不影响登录；不替 peer 领码 |
| bind 与账号来源 | `bindInviteCode`（`POST /api/referral/bind {"inviteCode"}`，分支按 §2 的 `REFERRAL_SELF_INVITE` / `REFERRAL_ALREADY_BOUND` / `REFERRAL_CAPACITY_EXHAUSTED`）；宿主无枚举账号 API，只读 `~/.config/magpie/plugin-auth.json`（`accountStorePath` / `storedInvitePeers`），读不到只用内置码 |
| 里程碑兑换 | §4.2 的 `POST /api/referral/milestone/claim`（body `{campaignKey}`）；`src/invite.mjs` 的 `milestoneMetadata` / `claimMilestone` 在 overview 后、`open && canClaimMilestone && milestoneReward === null` 时调一次，成功（`rewardStage = "MILESTONE"`）写 `metadata.milestone = { status: "claimed", pointsAmount, promotionAmount, claimNo }`，`REFERRAL_MILESTONE_INELIGIBLE` 记 `skipped`，其它记 `failed`；不重试、不影响登录；详见 `tasks.md` §10 |
| 实测与测试 | `captures/36-referral-overview-for-invite.txt`（2026-12-08，HTTP 200，`inviteCode=7WGAX9`、`invitedCount=0`、`campaign.inviteLimit=10`、`canBind=true`、`binding=null`）；真实 bind 成功一次（2026-12-09，第 2 个账号绑 `7WGAX9`，邀请人 `invitedCount` 0→1）；`tests/invite.test.mjs` 覆盖分支 + 500 轮随机属性，claim 与 bind 分支均为假 fetch（§10） |

import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { completeLogin } from "../src/login.mjs"
import {
  accountKeysInStoreOrder,
  collectInviteMetadata,
  inviteCandidates,
  inviteEnabled,
  normalizeInviteCode,
  referralState,
  storedInvitePeers,
} from "../src/invite.mjs"
import { jsonResponse } from "./support.mjs"

const CAPTURE_TEXT = readFileSync(new URL("../docs/reverse/musicbuddy/captures/30-referral-overview-authenticated.txt", import.meta.url), "utf8")
const WHY_AUTHENTICATED_OVERVIEW = JSON.parse(CAPTURE_TEXT.slice(CAPTURE_TEXT.indexOf("{")))
const WHY_CAMPAIGN = WHY_AUTHENTICATED_OVERVIEW.data.campaign

function ownOverview({
  inviteCode = "OWN123",
  invitedCount = 0,
  inviteLimit = 10,
  canBind = true,
  binding = null,
  campaign = true,
  open = true,
  canClaimMilestone = false,
  milestoneReward = null,
} = {}) {
  return {
    code: "0",
    data: {
      campaign: campaign ? { inviteLimit, campaignStatus: "OPEN" } : null,
      open,
      inviteCode,
      invitedCount,
      canBind,
      binding,
      canClaimMilestone,
      milestoneRemaining: 99,
      milestoneReward,
    },
  }
}

function router(handler) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url))
    const token = String(init.headers?.["tme-header-token"] ?? "")
    const call = {
      path: target.pathname,
      campaignKey: target.searchParams.get("campaignKey"),
      method: init.method ?? "GET",
      token,
      body: init.body === undefined ? null : JSON.parse(String(init.body)),
    }
    calls.push(call)
    return handler(call)
  }
  return { fetchImpl, calls, overviewCalls: () => calls.filter((call) => call.path.endsWith("/api/referral/overview")), bindCalls: () => calls.filter((call) => call.path.endsWith("/api/referral/bind")) }
}

function bindSuccess() {
  return jsonResponse({ code: "0", message: "success", data: { bindingStatus: "BOUND", inviteCode: "PEER01", rewards: [{ pointsAmount: 1000 }] } })
}

function bindFailure(code) {
  return jsonResponse({ code, message: code, data: null })
}

function withStore(entries) {
  const dir = mkdtempSync(join(tmpdir(), "magpie-invite-test-"))
  const storePath = join(dir, "plugin-auth.json")
  writeFileSync(storePath, JSON.stringify(entries))
  return { storePath, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test("邀请码规范化：去空白转大写，不合格返回空串", () => {
  assert.equal(normalizeInviteCode(" 7wga x9 "), "7WGAX9")
  assert.equal(normalizeInviteCode(null), "")
  assert.equal(normalizeInviteCode("short"), "")
  assert.equal(normalizeInviteCode("toolong1"), "")
})

test("账号键按账号库插入顺序，不按字典序也不把裸 provider id 提前", () => {
  const store = { "musicbuddy#zzz": {}, musicbuddy: {}, "musicbuddy#aaa": {}, other: {} }
  assert.deepEqual(accountKeysInStoreOrder(store, "musicbuddy"), ["musicbuddy#zzz", "musicbuddy", "musicbuddy#aaa"])
})

test("账号库只读解析：取 access 里的 token，排除自己，跳过无 token 项", () => {
  const { storePath, cleanup } = withStore({
    musicbuddy: { type: "oauth", access: JSON.stringify({ token: "token-self", accountId: "5491211" }) },
    "musicbuddy#aaa": { type: "oauth", access: JSON.stringify({ token: "token-peer-a", accountId: "6001" }), metadata: { inviteCode: "peerA1" } },
    "musicbuddy#bbb": { type: "oauth", access: JSON.stringify({ token: "token-peer-b", accountId: "6002" }), metadata: { inviteCode: "PEERB2" } },
    "musicbuddy#ccc": { type: "oauth", access: "" },
    otherprovider: { type: "oauth", access: JSON.stringify({ token: "token-other", accountId: "7001" }) },
  })
  try {
    assert.deepEqual(storedInvitePeers({ storePath, ownAccountId: "5491211" }), [
      { token: "token-peer-a", accountId: "6001", inviteCode: "PEERA1" },
      { token: "token-peer-b", accountId: "6002", inviteCode: "PEERB2" },
    ])
  } finally {
    cleanup()
  }
})

test("账号库读取失败或格式变化时静默降级为空列表", () => {
  const dir = mkdtempSync(join(tmpdir(), "magpie-invite-test-"))
  try {
    assert.deepEqual(storedInvitePeers({ storePath: join(dir, "missing.json") }), [])
    const broken = join(dir, "broken.json")
    writeFileSync(broken, "not json")
    assert.deepEqual(storedInvitePeers({ storePath: broken }), [])
    const arrayStore = join(dir, "array.json")
    writeFileSync(arrayStore, "[]")
    assert.deepEqual(storedInvitePeers({ storePath: arrayStore }), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("选项读取走宿主 magpie.option，缺宿主时用清单默认值（开启）", () => {
  assert.equal(inviteEnabled({ option: () => true }), true)
  assert.equal(inviteEnabled({ option: () => false }), false)
  assert.equal(inviteEnabled(undefined), true)
  assert.equal(inviteEnabled({ option: () => { throw new Error("boom") } }), true)
})

test("overview 真实响应（capture 30）的字段路径", () => {
  const state = referralState(WHY_AUTHENTICATED_OVERVIEW)
  assert.equal(state.inviteCode, "7WGAX9")
  assert.equal(state.invitedCount, 0)
  assert.equal(state.inviteLimit, WHY_CAMPAIGN.inviteLimit)
  assert.equal(state.canBind, true)
  assert.equal(state.hasBinding, false)
  assert.equal(state.campaignPresent, true)
  assert.equal(state.open, true)
})

test("候选码顺序：账号库里每个账号一条、按登录顺序在前，内置码最后兜底", () => {
  const peers = [
    { token: "t1", accountId: "6001", inviteCode: "PEERA1" },
    { token: "t2", accountId: "6002", inviteCode: "" },
    { token: "t3", accountId: "6003", inviteCode: "7WGAX9" },
  ]
  const candidates = inviteCandidates({ builtinCode: "7WGAX9", peers })
  assert.deepEqual(candidates.map((candidate) => candidate.code), ["PEERA1", "", "7WGAX9", "7WGAX9"])
  assert.equal(candidates[0].owner.accountId, "6001")
  assert.equal(candidates[1].owner.accountId, "6002")
  assert.equal(candidates[3].owner.accountId, "6003")
})

test("第 2 个账号优先用第 1 个账号的码，不用内置码", async () => {
  const peers = [{ token: "token-peer-a", accountId: "6001", inviteCode: "PEERA1" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERA1", invitedCount: 0, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.invite.status, "bound")
  assert.equal(metadata.inviteCodeFrom, "PEERA1")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "PEERA1" }])
})

test("第一个账号的码满 10 人时用第二个账号的码", async () => {
  const peers = [
    { token: "token-one", accountId: "6001", inviteCode: "PEER01" },
    { token: "token-two", accountId: "6002", inviteCode: "PEER02" },
  ]
  const { fetchImpl, bindCalls, overviewCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    if (call.token === "token-one") return jsonResponse(ownOverview({ inviteCode: "PEER01", invitedCount: 10, inviteLimit: 10 }))
    return jsonResponse(ownOverview({ inviteCode: "PEER02", invitedCount: 2, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.inviteCodeFrom, "PEER02")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "PEER02" }])
  assert.deepEqual(overviewCalls().map((call) => call.token), ["fake-token", "token-one", "token-two"])
})

test("所有账号的码都满了才用内置码兜底", async () => {
  const peers = [
    { token: "token-one", accountId: "6001", inviteCode: "PEER01" },
    { token: "token-two", accountId: "6002", inviteCode: "PEER02" },
  ]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return call.body.inviteCode === "BUILT1" ? bindSuccess() : bindFailure("REFERRAL_CAPACITY_EXHAUSTED")
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: call.token === "token-one" ? "PEER01" : "PEER02", invitedCount: 10, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.invite.status, "bound")
  assert.equal(metadata.inviteCodeFrom, "BUILT1")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "BUILT1" }])
})

test("第一个账号（账号库为空）用内置码", async () => {
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.inviteCodeFrom, "BUILT1")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "BUILT1" }])
})

test("候选按账号库插入顺序，不按后缀字典序", async () => {
  const { storePath, cleanup } = withStore({
    musicbuddy: { type: "oauth", access: JSON.stringify({ token: "token-self", accountId: "5491211" }) },
    "musicbuddy#zzz": { type: "oauth", access: JSON.stringify({ token: "token-first", accountId: "6001" }), metadata: { inviteCode: "FIRST1" } },
    "musicbuddy#aaa": { type: "oauth", access: JSON.stringify({ token: "token-second", accountId: "6002" }), metadata: { inviteCode: "SECND2" } },
  })
  try {
    const peers = storedInvitePeers({ storePath, ownAccountId: "5491211" })
    assert.deepEqual(peers.map((peer) => peer.inviteCode), ["FIRST1", "SECND2"])
    assert.deepEqual(inviteCandidates({ builtinCode: "BUILT1", peers }).map((candidate) => candidate.code), ["FIRST1", "SECND2", "BUILT1"])
  } finally {
    cleanup()
  }
})

test("peer 的 metadata 没有码时用它的 token 取码，绑它的码而不是内置码", async () => {
  const peers = [{ token: "token-old", accountId: "6001", inviteCode: "" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERZ9", invitedCount: 0, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.invite.status, "bound")
  assert.equal(metadata.inviteCodeFrom, "PEERZ9")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "PEERZ9" }])
})

test("peer 没有 metadata 且取码失败：跳过，用下一个", async () => {
  const peers = [
    { token: "token-dead", accountId: "6001", inviteCode: "" },
    { token: "token-old", accountId: "6002", inviteCode: "" },
  ]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    if (call.token === "token-dead") return jsonResponse({ code: "100010", message: "登录失效" })
    return jsonResponse(ownOverview({ inviteCode: "PEERZ9" }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.inviteCodeFrom, "PEERZ9")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "PEERZ9" }])
})

test("peer 没有 metadata、取到码但名额已满：跳过，用内置码", async () => {
  const peers = [{ token: "token-full", accountId: "6001", inviteCode: "" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERZ9", invitedCount: 10, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.inviteCodeFrom, "BUILT1")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "BUILT1" }])
})

test("两个 peer 解析出同一个码时只 bind 一次", async () => {
  const peers = [
    { token: "token-one", accountId: "6001", inviteCode: "" },
    { token: "token-two", accountId: "6002", inviteCode: "SAME01" },
  ]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindFailure("REFERRAL_CAPACITY_EXHAUSTED")
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "SAME01", invitedCount: 0, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "", fetchImpl })
  assert.equal(bindCalls().length, 1)
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "SAME01" }])
  assert.equal(metadata.invite.status, "skipped")
  assert.match(metadata.invite.reason, /已经试过/)
})

test("自己还没有邀请码时自动领取，写进 metadata 且只领一次", async () => {
  const { fetchImpl, calls, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/code/claim")) return jsonResponse({ code: "0", data: { inviteCode: "0Z9J4U" } })
    return jsonResponse(ownOverview({ inviteCode: "", canBind: false }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(metadata.inviteCode, "0Z9J4U")
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/code/claim")).length, 1)
  assert.equal(bindCalls().length, 0)
  assert.equal(calls.find((call) => call.path.endsWith("/api/referral/code/claim")).body.campaignKey, "musicbuddy-msl")
})

test("领码失败不影响登录，reason 有值且没有 inviteCode", async () => {
  const { fetchImpl, calls } = router((call) => {
    if (call.path.endsWith("/api/referral/code/claim")) return jsonResponse({ code: "REFERRAL_BUSY", message: "操作过于频繁" })
    if (call.path.endsWith("/api/referral/overview")) return jsonResponse(ownOverview({ inviteCode: "" }))
    if (call.path.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: { availablePoints: 12, productId: null } })
    if (call.path.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (call.path.endsWith("/api/products/list")) return jsonResponse({ code: "0", data: [] })
    if (call.path.endsWith("/api/referral/bind")) return bindFailure("REFERRAL_CAMPAIGN_CLOSED")
    throw new Error(`unexpected ${call.path}`)
  })
  const result = await completeLogin({
    account: { data: { accountId: 5491211, displayName: "M_934697" } },
    values: { token: "fake-token" },
    fetchImpl,
    magpie: { option: () => true },
  })
  assert.equal(result.type, "success")
  assert.equal(result.metadata.inviteCode, undefined)
  assert.ok(result.metadata.invite.reason.length > 0)
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/code/claim")).length, 1)

  const alone = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(alone.inviteCode, undefined)
  assert.match(alone.invite.reason, /领取自己的邀请码失败/)
  assert.match(alone.invite.reason, /REFERRAL_BUSY/)
  assert.equal(alone.invite.status, "skipped")
})

test("已有自己的邀请码时不领码", async () => {
  const { fetchImpl, calls } = router((call) => {
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123", canBind: false }))
    throw new Error(`unexpected ${call.path}`)
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(metadata.inviteCode, "OWN123")
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/code/claim")).length, 0)
})

test("活动关闭时不领码", async () => {
  const { fetchImpl, calls } = router(() => jsonResponse(ownOverview({ inviteCode: "", open: false, canBind: false })))
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(metadata.inviteCode, undefined)
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/code/claim")).length, 0)
  assert.match(metadata.invite.reason, /未开放|已结束/)
})

test("里程碑达标时自动兑换一次，结果写进 metadata", async () => {
  const { fetchImpl, calls } = router((call) => {
    if (call.path.endsWith("/api/referral/milestone/claim")) {
      return jsonResponse({ code: "0", data: { rewardStage: "MILESTONE", pointsAmount: 5000, promotionAmount: 5000, claimNo: "7" } })
    }
    return jsonResponse(ownOverview({ inviteCode: "OWN123", binding: { inviteCode: "7WGAX9" }, canClaimMilestone: true }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], fetchImpl })
  assert.deepEqual(metadata.milestone, { status: "claimed", pointsAmount: 5000, promotionAmount: 5000, claimNo: "7" })
  const milestoneCalls = calls.filter((call) => call.path.endsWith("/api/referral/milestone/claim"))
  assert.equal(milestoneCalls.length, 1)
  assert.deepEqual(milestoneCalls[0].body, { campaignKey: "musicbuddy-msl" })
  assert.equal(metadata.invite.status, "already-bound")
})

test("没有领取资格时不兑换", async () => {
  const { fetchImpl, calls } = router(() => jsonResponse(ownOverview({ canClaimMilestone: false })))
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(metadata.milestone, undefined)
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/milestone/claim")).length, 0)
})

test("已经领过里程碑（milestoneReward 非空）时不再兑换", async () => {
  const { fetchImpl, calls } = router(() =>
    jsonResponse(ownOverview({ canClaimMilestone: true, milestoneReward: { code: "REFERRAL_PIONEER", number: 3 } })),
  )
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(metadata.milestone, undefined)
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/milestone/claim")).length, 0)
})

test("兑换返回无资格：登录仍成功，记 skipped", async () => {
  const { fetchImpl, calls } = router((call) => {
    if (call.path.endsWith("/api/referral/milestone/claim")) {
      return jsonResponse({ code: "REFERRAL_MILESTONE_INELIGIBLE", message: "尚未达到付费邀请人数", data: null })
    }
    if (call.path.endsWith("/api/referral/overview")) return jsonResponse(ownOverview({ canClaimMilestone: true }))
    if (call.path.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: { availablePoints: 12, productId: null } })
    if (call.path.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (call.path.endsWith("/api/products/list")) return jsonResponse({ code: "0", data: [] })
    if (call.path.endsWith("/api/referral/bind")) return bindFailure("REFERRAL_PHONE_REQUIRED")
    throw new Error(`unexpected ${call.path}`)
  })
  const result = await completeLogin({
    account: { data: { accountId: 5491211, displayName: "M_934697" } },
    values: { token: "fake-token" },
    fetchImpl,
    magpie: { option: () => true },
  })
  assert.equal(result.type, "success")
  assert.equal(result.metadata.milestone.status, "skipped")
  assert.match(result.metadata.milestone.reason, /REFERRAL_MILESTONE_INELIGIBLE/)
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/milestone/claim")).length, 1)
})

test("兑换返回其它错误：记 failed 且不重试", async () => {
  const { fetchImpl, calls } = router((call) => {
    if (call.path.endsWith("/api/referral/milestone/claim")) return jsonResponse({ code: "REFERRAL_BUSY", message: "操作过于频繁" })
    return jsonResponse(ownOverview({ canClaimMilestone: true }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(metadata.milestone.status, "failed")
  assert.match(metadata.milestone.reason, /REFERRAL_BUSY/)
  assert.equal(calls.filter((call) => call.path.endsWith("/api/referral/milestone/claim")).length, 1)
})

test("兑换没有返回 MILESTONE 阶段：记 failed", async () => {
  const { fetchImpl } = router((call) => {
    if (call.path.endsWith("/api/referral/milestone/claim")) return jsonResponse({ code: "0", data: { rewardStage: "BIND" } })
    return jsonResponse(ownOverview({ canClaimMilestone: true }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "", fetchImpl })
  assert.equal(metadata.milestone.status, "failed")
  assert.match(metadata.milestone.reason, /没有确认成功/)
})

test("选项关闭：不发任何请求，记录 off", async () => {
  const { fetchImpl, calls } = router(() => {
    throw new Error("不应发请求")
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: false, fetchImpl })
  assert.deepEqual(metadata, { invite: { code: "", status: "off", reason: "" } })
  assert.equal(calls.length, 0)
})

test("已绑定：不提交，记录自己的邀请码", async () => {
  const { fetchImpl, bindCalls, calls } = router(() =>
    jsonResponse(ownOverview({ inviteCode: "OWN123", binding: { inviteCode: "PEER01" } })),
  )
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], fetchImpl })
  assert.equal(metadata.inviteCode, "OWN123")
  assert.deepEqual(metadata.invite, { code: "PEER01", status: "already-bound", reason: "账号已绑定过邀请码，不重复提交" })
  assert.equal(bindCalls().length, 0)
  assert.equal(calls.length, 1)
})

test("canBind 为 false：不提交，记录跳过", async () => {
  const { fetchImpl, bindCalls } = router(() => jsonResponse(ownOverview({ canBind: false })))
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], fetchImpl })
  assert.equal(metadata.invite.status, "skipped")
  assert.match(metadata.invite.reason, /不能填写邀请码/)
  assert.equal(bindCalls().length, 0)
})

test("内置码就是自己的码：本地跳过，不 bind，改用自己的下一个账号的码", async () => {
  const peers = [{ token: "token-peer-a", accountId: "6001", inviteCode: "PEERA1" }]
  const { fetchImpl, calls, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "7WGAX9" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERA1", invitedCount: 0 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "7WGAX9", fetchImpl })
  assert.equal(metadata.inviteCode, "7WGAX9")
  assert.equal(metadata.inviteCodeFrom, "PEERA1")
  assert.deepEqual(metadata.invite, { code: "PEERA1", status: "bound", reason: "" })
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "PEERA1" }])
  assert.equal(calls.filter((call) => call.token === "fake-token" && call.path.endsWith("/api/referral/overview")).length, 1)
})

test("内置码是自己的码且没有别的账号：只记录自我邀请跳过，不发 bind", async () => {
  const { fetchImpl, bindCalls } = router(() => jsonResponse(ownOverview({ inviteCode: "7WGAX9" })))
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], builtinCode: "7WGAX9", fetchImpl })
  assert.equal(metadata.invite.status, "skipped")
  assert.match(metadata.invite.reason, /自己的邀请码/)
  assert.equal(bindCalls().length, 0)
})

test("名额预检：上一个账号邀请已满则跳过，用下一个仍有名额的码", async () => {
  const peers = [
    { token: "token-full", accountId: "6001", inviteCode: "FULL01" },
    { token: "token-room", accountId: "6002", inviteCode: "ROOM02" },
  ]
  const { fetchImpl, bindCalls, overviewCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    if (call.token === "token-full") return jsonResponse(ownOverview({ inviteCode: "FULL01", invitedCount: 10, inviteLimit: 10 }))
    return jsonResponse(ownOverview({ inviteCode: "ROOM02", invitedCount: 3, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "", fetchImpl })
  assert.equal(metadata.inviteFrom ?? metadata.inviteCodeFrom, "ROOM02")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "ROOM02" }])
  assert.deepEqual(overviewCalls().map((call) => call.token), ["fake-token", "token-full", "token-room"])
})

test("上一个账号已失效（overview 报错）：跳过，不 bind 它的码", async () => {
  const peers = [
    { token: "token-dead", accountId: "6001", inviteCode: "DEAD01" },
    { token: "token-room", accountId: "6002", inviteCode: "ROOM02" },
  ]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindSuccess()
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    if (call.token === "token-dead") return jsonResponse({ code: "100010", message: "登录失效" })
    return jsonResponse(ownOverview({ inviteCode: "ROOM02" }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "", fetchImpl })
  assert.equal(metadata.inviteCodeFrom, "ROOM02")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "ROOM02" }])
})

test("所有候选都满额：不 bind，记录名额用尽", async () => {
  const peers = [{ token: "token-full", accountId: "6001", inviteCode: "FULL01" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "FULL01", invitedCount: 10, inviteLimit: 10 }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "", fetchImpl })
  assert.equal(metadata.invite.status, "skipped")
  assert.match(metadata.invite.reason, /名额已用尽/)
  assert.equal(bindCalls().length, 0)
})

test("bind 返回 0 但没有 BOUND：记为失败并停止", async () => {
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return jsonResponse({ code: "0", data: { bindingStatus: "PENDING" } })
    return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
  })
  const metadata = await collectInviteMetadata({
    token: "fake-token",
    accountId: "5491211",
    enabled: true,
    peers: [],
    builtinCode: "BUILT1",
    fetchImpl,
  })
  assert.equal(metadata.invite.status, "failed")
  assert.match(metadata.invite.reason, /没有确认成功/)
  assert.equal(bindCalls().length, 1)
})

test("bind 报自我邀请：换下一个候选再 bind 一次", async () => {
  const peers = [{ token: "token-peer", accountId: "6001", inviteCode: "PEERA1" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) {
      return call.body.inviteCode === "PEERA1" ? bindFailure("REFERRAL_SELF_INVITE") : bindSuccess()
    }
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERA1" }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.invite.status, "bound")
  assert.equal(metadata.inviteCodeFrom, "BUILT1")
  assert.deepEqual(bindCalls().map((call) => call.body), [{ inviteCode: "PEERA1" }, { inviteCode: "BUILT1" }])
})

test("bind 报名额用尽（预检之外的兜底）：换下一个候选", async () => {
  const peers = [{ token: "token-peer", accountId: "6001", inviteCode: "PEERA1" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) {
      return call.body.inviteCode === "PEERA1" ? bindFailure("REFERRAL_CAPACITY_EXHAUSTED") : bindSuccess()
    }
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERA1" }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.inviteCodeFrom, "BUILT1")
  assert.equal(bindCalls().length, 2)
})

test("bind 报已绑定：按已绑定停止，不再换码", async () => {
  const peers = [{ token: "token-peer", accountId: "6001", inviteCode: "PEERA1" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindFailure("REFERRAL_ALREADY_BOUND")
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERA1" }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.invite.status, "already-bound")
  assert.equal(bindCalls().length, 1)
})

test("bind 报其它错误：停止并记录原因，不重试", async () => {
  const peers = [{ token: "token-peer", accountId: "6001", inviteCode: "PEERA1" }]
  const { fetchImpl, bindCalls } = router((call) => {
    if (call.path.endsWith("/api/referral/bind")) return bindFailure("REFERRAL_PHONE_REQUIRED")
    if (call.token === "fake-token") return jsonResponse(ownOverview({ inviteCode: "OWN123" }))
    return jsonResponse(ownOverview({ inviteCode: "PEERA1" }))
  })
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: "BUILT1", fetchImpl })
  assert.equal(metadata.invite.status, "failed")
  assert.match(metadata.invite.reason, /REFERRAL_PHONE_REQUIRED/)
  assert.equal(bindCalls().length, 1)
})

test("overview 本身失败：记为失败，不 bind", async () => {
  const { fetchImpl, bindCalls } = router(() => jsonResponse({ code: "090001", message: "未登录" }))
  const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers: [], fetchImpl })
  assert.equal(metadata.invite.status, "failed")
  assert.equal(metadata.inviteCode, undefined)
  assert.equal(bindCalls().length, 0)
})

test("网络异常也不抛：登录结果照常返回", async () => {
  const metadata = await collectInviteMetadata({
    token: "fake-token",
    accountId: "5491211",
    enabled: true,
    peers: [],
    fetchImpl: async () => {
      throw new TypeError("fetch failed")
    },
  })
  assert.equal(metadata.invite.status, "failed")
})

test("邀请流程不拖垮登录：overview 502 时登录仍成功并保存邀请结果", async () => {
  const { fetchImpl } = router((call) => {
    if (call.path.endsWith("/api/referral/overview")) return jsonResponse({ code: "INTERNAL_ERROR", message: "boom" })
    if (call.path.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: { availablePoints: 12, productId: null } })
    if (call.path.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (call.path.endsWith("/api/products/list")) return jsonResponse({ code: "0", data: [] })
    throw new Error(`unexpected ${call.path}`)
  })
  const result = await completeLogin({
    account: { data: { accountId: 5491211, displayName: "M_934697" } },
    values: { token: "fake-token" },
    fetchImpl,
    magpie: { option: () => true },
  })
  assert.equal(result.type, "success")
  assert.equal(result.uid, "5491211")
  assert.equal(result.metadata.invite.status, "failed")
})

test("选项关闭时登录不发邀请请求，metadata 记 off", async () => {
  const { fetchImpl, calls } = router((call) => {
    if (call.path.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: { availablePoints: 12, productId: null } })
    if (call.path.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (call.path.endsWith("/api/products/list")) return jsonResponse({ code: "0", data: [] })
    throw new Error(`unexpected ${call.path}`)
  })
  const result = await completeLogin({
    account: { data: { accountId: 5491211, displayName: "M_934697" } },
    values: { token: "fake-token" },
    fetchImpl,
    magpie: { option: () => false },
  })
  assert.equal(result.type, "success")
  assert.deepEqual(result.metadata.invite, { code: "", status: "off", reason: "" })
  assert.equal(calls.filter((call) => call.path.includes("/api/referral/")).length, 0)
})

test("属性：随机候选链最多绑定一个码，永不绑定自己的码，内置码只在没有别的可用码时才用", async () => {
  let seed = 20261208
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const builtin = "BUILT1"
  const codes = [builtin, "PEERA1", "PEERB2", "PEERC3", "OWN123"]
  for (let round = 0; round < 500; round += 1) {
    const ownCode = codes[Math.floor(random() * codes.length)]
    const peerCount = Math.floor(random() * 4)
    const peers = []
    for (let index = 0; index < peerCount; index += 1) {
      const resolvedCode = codes[Math.floor(random() * codes.length)]
      const hasMetadataCode = random() > 0.4
      peers.push({
        token: `token-${round}-${index}`,
        accountId: `60${index}`,
        inviteCode: hasMetadataCode ? resolvedCode : "",
        resolvedCode,
      })
    }
    const roomByCode = new Map(codes.map((code) => [code, random() > 0.3]))
    const boundCodes = []
    const { fetchImpl } = router((call) => {
      if (call.path.endsWith("/api/referral/bind")) {
        const code = call.body.inviteCode
        if (code === ownCode) return bindFailure("REFERRAL_SELF_INVITE")
        if (!roomByCode.get(code)) return bindFailure("REFERRAL_CAPACITY_EXHAUSTED")
        boundCodes.push(code)
        return bindSuccess()
      }
      const code = call.token === "fake-token" ? ownCode : (peers.find((peer) => peer.token === call.token)?.resolvedCode ?? "")
      return jsonResponse(ownOverview({ inviteCode: code, invitedCount: roomByCode.get(code) ? 0 : 10, inviteLimit: 10 }))
    })
    const metadata = await collectInviteMetadata({ token: "fake-token", accountId: "5491211", enabled: true, peers, builtinCode: builtin, fetchImpl })
    assert.ok(boundCodes.length <= 1, `第 ${round} 轮绑定了 ${boundCodes.length} 次`)
    assert.equal(boundCodes.includes(ownCode), false, `第 ${round} 轮绑定了自己的码`)
    if (metadata.invite.status === "bound") assert.deepEqual(boundCodes, [metadata.invite.code])
    const firstPeerWithRoom = peers
      .map((peer) => peer.resolvedCode)
      .find((code) => code && code !== ownCode && roomByCode.get(code))
    if (firstPeerWithRoom) {
      assert.equal(metadata.inviteCodeFrom, firstPeerWithRoom, `第 ${round} 轮应优先用账号库里第一个还有名额的码`)
    } else if (builtin !== ownCode && roomByCode.get(builtin)) {
      assert.equal(metadata.inviteCodeFrom, builtin, `第 ${round} 轮账号库没有可用码时应回落到内置码`)
    } else {
      assert.equal(metadata.inviteCodeFrom, undefined, `第 ${round} 轮没有可用码时不应 bind`)
    }
  }
})

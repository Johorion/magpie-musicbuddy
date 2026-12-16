import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { clearDailyLoginCache, clearInviteSummaryCache, ensureDailyLogin, pointsWindows, readUsage, resolvePlanName, shanghaiBusinessDayStart } from "../src/quota.mjs"
import { installFetch, jsonResponse } from "./support.mjs"

const POINTS_WITH_MATCHING_TOTAL = { availablePoints: 9911, frozenPoints: 0, totalPoints: 9911, productId: null }

let restoreFetch = () => {}

afterEach(() => {
  restoreFetch()
  restoreFetch = () => {}
  clearInviteSummaryCache()
  clearDailyLoginCache()
})

function routeFetch(routes) {
  return async (url) => {
    const target = new URL(String(url))
    const match = routes.find(([suffix]) => target.pathname.endsWith(suffix))
    if (!match) throw new Error(`unexpected request ${target.pathname}`)
    return match[1](target)
  }
}

test("余额窗口给 balance + unit + balanceText：显示不带「剩余」前缀", () => {
  const windows = pointsWindows(POINTS_WITH_MATCHING_TOTAL)
  assert.equal(windows.length, 1)
  const main = windows[0]
  assert.equal(main.name, "积分")
  assert.equal(main.balance, 9911)
  assert.equal(main.unit, "积分")
  assert.equal(main.balanceText, "9911")
  assert.equal(/^\d+$/.test(main.balanceText), true)
  assert.equal(main.limit, undefined)
  assert.equal(main.amount, undefined)
  assert.equal(main.used, undefined)
})

test("余额字段缺失时给文字窗口，不按 0 处理", () => {
  for (const points of [{}, { availablePoints: null }, { availablePoints: undefined }, { availablePoints: "" }]) {
    const windows = pointsWindows(points)
    assert.equal(windows.length, 1)
    assert.equal(windows[0].name, "积分")
    assert.equal(windows[0].unit, "积分")
    assert.equal(windows[0].balance, undefined)
    assert.equal(windows[0].balanceText, undefined)
    assert.equal(windows[0].display, "未提供额度数据")
  }
})

test("冻结积分单独成窗口，不伪造总量", () => {
  const windows = pointsWindows({ availablePoints: 100, frozenPoints: 40, totalPoints: 140, productId: null })
  assert.equal(windows.length, 2)
  assert.equal(windows[1].name, "冻结")
  assert.equal(windows[1].aside, true)
  assert.equal(windows[1].balance, undefined)
  assert.equal(windows[1].limit, undefined)
  assert.equal(windows[1].display, "40")
  assert.equal(/积分|冻结|,/.test(windows[1].display), false)
})

test("即将过期只做 aside 窗口", () => {
  const windows = pointsWindows(POINTS_WITH_MATCHING_TOTAL, { windowDays: 31, totalExpiringPoints: 200, items: [] })
  assert.equal(windows.length, 2)
  assert.equal(windows[1].name, "即将过期")
  assert.equal(windows[1].aside, true)
  assert.equal(windows[1].balance, undefined)
  assert.equal(windows[1].display, "31 天内 200 积分")
})

test("过期窗口没有天数时只写数量", () => {
  const windows = pointsWindows(POINTS_WITH_MATCHING_TOTAL, { totalExpiringPoints: 200, items: [] })
  assert.equal(windows[1].display, "200 积分")
})

test("没有过期积分时不加窗口", () => {
  const windows = pointsWindows(POINTS_WITH_MATCHING_TOTAL, { windowDays: 31, totalExpiringPoints: 0, items: [] })
  assert.equal(windows.length, 1)
})

test("邀请窗口：1 / 10 只显示文字并 aside", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/api/points/current", () => jsonResponse({ code: "0", data: POINTS_WITH_MATCHING_TOTAL })],
    ["/api/points/upcoming-expirations", () => jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })],
    ["/user/info", () => jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })],
    ["/api/referral/overview", () => jsonResponse({ code: "0", data: { open: true, campaign: { inviteLimit: 10 }, invitedCount: 1 } })],
  ]))
  const usage = await readUsage({ token: "invite-token-ok", includeInvite: true })
  const invite = usage.windows.find((window) => window.name === "邀请")
  assert.ok(invite)
  assert.equal(invite.display, "1 / 10")
  assert.equal(invite.aside, true)
  assert.equal(invite.balance, undefined)
  assert.equal(invite.limit, undefined)
  assert.equal(invite.amount, undefined)
  assert.equal(usage.windows[0].balanceText, "9911")
  assert.equal(usage.windows[0].name, "积分")
  assert.equal(usage.windows[0].balance, 9911)
})

test("邀请 overview 失败时不加邀请窗口，其它窗口正常", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/api/points/current", () => jsonResponse({ code: "0", data: { availablePoints: 500, frozenPoints: 20, productId: null } })],
    ["/api/points/upcoming-expirations", () => jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })],
    ["/user/info", () => jsonResponse({ code: "0", data: { accountId: 1, displayName: "M" } })],
    ["/api/referral/overview", () => jsonResponse({ code: "090001", message: "数据异常" })],
  ]))
  const usage = await readUsage({ token: "invite-token-failed", includeInvite: true })
  assert.equal(usage.windows.some((window) => window.name === "邀请"), false)
  assert.equal(usage.windows.length, 2)
  assert.equal(usage.windows[0].balanceText, "500")
  assert.equal(usage.windows[1].name, "冻结")
  assert.equal(usage.windows[1].display, "20")
})

test("活动关闭或字段缺失时不加邀请窗口", () => {
  assert.equal(pointsWindows(POINTS_WITH_MATCHING_TOTAL, null, { open: false, campaignPresent: true, invitedCount: 1, invitedCountPresent: true, inviteLimit: 10, inviteLimitPresent: true }).length, 1)
  assert.equal(pointsWindows(POINTS_WITH_MATCHING_TOTAL, null, { open: true, campaignPresent: false, invitedCount: 1, invitedCountPresent: true, inviteLimit: 10, inviteLimitPresent: true }).length, 1)
  assert.equal(pointsWindows(POINTS_WITH_MATCHING_TOTAL, null, { open: true, campaignPresent: true, invitedCount: 1, invitedCountPresent: false, inviteLimit: 10, inviteLimitPresent: true }).length, 1)
  assert.equal(pointsWindows(POINTS_WITH_MATCHING_TOTAL, null, { open: true, campaignPresent: true, invitedCount: 1, invitedCountPresent: true, inviteLimit: 0, inviteLimitPresent: true }).length, 1)
  assert.equal(pointsWindows(POINTS_WITH_MATCHING_TOTAL, null, { open: true, campaignPresent: true, invitedCount: 1, invitedCountPresent: true, inviteLimit: 10, inviteLimitPresent: true }).length, 2)
})

test("60 秒内第二次 readUsage 不重复请求 overview", async () => {
  let overviewCalls = 0
  restoreFetch = installFetch(async (url) => {
    const target = new URL(String(url))
    if (target.pathname.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: POINTS_WITH_MATCHING_TOTAL })
    if (target.pathname.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (target.pathname.endsWith("/user/info")) return jsonResponse({ code: "0", data: { accountId: 1, displayName: "M" } })
    if (target.pathname.endsWith("/api/referral/overview")) {
      overviewCalls += 1
      return jsonResponse({ code: "0", data: { open: true, campaign: { inviteLimit: 10 }, invitedCount: 3 } })
    }
    throw new Error(`unexpected ${target.pathname}`)
  })
  const first = await readUsage({ token: "invite-token-cache", includeInvite: true })
  const second = await readUsage({ token: "invite-token-cache", includeInvite: true })
  assert.equal(overviewCalls, 1)
  assert.equal(first.windows.find((window) => window.name === "邀请").display, "3 / 10")
  assert.equal(second.windows.find((window) => window.name === "邀请").display, "3 / 10")
})

test("不同 token 各查一次 overview", async () => {
  let overviewCalls = 0
  restoreFetch = installFetch(async (url) => {
    const target = new URL(String(url))
    if (target.pathname.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: POINTS_WITH_MATCHING_TOTAL })
    if (target.pathname.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (target.pathname.endsWith("/user/info")) return jsonResponse({ code: "0", data: { accountId: 1, displayName: "M" } })
    if (target.pathname.endsWith("/api/referral/overview")) {
      overviewCalls += 1
      return jsonResponse({ code: "0", data: { open: true, campaign: { inviteLimit: 10 }, invitedCount: 0 } })
    }
    throw new Error(`unexpected ${target.pathname}`)
  })
  await readUsage({ token: "invite-token-a", includeInvite: true })
  await readUsage({ token: "invite-token-b", includeInvite: true })
  assert.equal(overviewCalls, 2)
})

test("默认不请求邀请 overview（邀请选项关闭时零请求）", async () => {
  let overviewCalls = 0
  restoreFetch = installFetch(async (url) => {
    const target = new URL(String(url))
    if (target.pathname.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: POINTS_WITH_MATCHING_TOTAL })
    if (target.pathname.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (target.pathname.endsWith("/user/info")) return jsonResponse({ code: "0", data: { accountId: 1, displayName: "M" } })
    if (target.pathname.endsWith("/api/referral/overview")) {
      overviewCalls += 1
      return jsonResponse({ code: "0", data: { open: true, campaign: { inviteLimit: 10 }, invitedCount: 2 } })
    }
    throw new Error(`unexpected ${target.pathname}`)
  })
  const usage = await readUsage({ token: "invite-token-off" })
  assert.equal(overviewCalls, 0)
  assert.equal(usage.windows.some((window) => window.name === "邀请"), false)
})

test("productId 为空不写 plan", async () => {
  assert.equal(await resolvePlanName({ token: "fake", productId: null }), undefined)
  assert.equal(await resolvePlanName({ token: "fake", productId: "" }), undefined)
})

test("productId 非空时按 currentlyInUse 取套餐名", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/api/products/list", () => jsonResponse({
      code: "0",
      data: [
        { productCode: "mb_svip_year", productName: "连续包年", transactionType: "SVIP", currentlyInUse: false },
        { productCode: "mb_svip_month", productName: "连续包月", transactionType: "SVIP", currentlyInUse: true },
      ],
    })],
  ]))
  assert.equal(await resolvePlanName({ token: "fake", productId: 42 }), "连续包月")
})

test("积分包接口报错且无 active 产品时不写 plan", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/api/products/list", (target) => {
      if (target.searchParams.get("transactionType") === "SVIP") {
        return jsonResponse({ code: "0", data: [{ productName: "连续包年", currentlyInUse: false }] })
      }
      return jsonResponse({ code: "INVALID_ARGUMENT", message: "购买积分包前需先成功购买SVIP商品", data: null })
    }],
  ]))
  assert.equal(await resolvePlanName({ token: "fake", productId: 7 }), undefined)
})

test("readUsage 组装 plan / user / windows", async () => {  restoreFetch = installFetch(routeFetch([
    ["/api/points/current", () => jsonResponse({ code: "0", data: POINTS_WITH_MATCHING_TOTAL })],
    ["/api/points/upcoming-expirations", () => jsonResponse({ code: "0", data: { windowDays: 31, totalExpiringPoints: 0, items: [] } })],
    ["/user/info", () => jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })],
  ]))
  const usage = await readUsage({ token: "fake" })
  assert.equal("plan" in usage, false)
  assert.equal(usage.user, "M_934697")
  assert.equal(usage.accountId, "5491211")
  assert.equal(usage.windows.length, 1)
  assert.equal(usage.windows[0].limit, undefined)
})

test("额度接口 401 时抛出登录失效", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/api/points/current", () => jsonResponse({ code: "100010", message: "数据异常" })],
    ["/api/points/upcoming-expirations", () => jsonResponse({ code: "090001", message: "数据异常" })],
    ["/user/info", () => jsonResponse({ code: "090001", message: "数据异常" })],
  ]))
  await assert.rejects(() => readUsage({ token: "fake" }), (error) => {
    assert.equal(error.status, 401)
    assert.equal(error.signIn, "expired")
    return true
  })
})

test("productId 非空且两次 products/list 都失败时不给 plan", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/api/products/list", () => jsonResponse({ code: "080001", message: "服务异常", data: null })],
  ]))
  assert.equal(await resolvePlanName({ token: "fake", productId: 77 }), undefined)
})

test("套餐名取不到时 readUsage 不带 plan", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/api/points/current", () => jsonResponse({ code: "0", data: { availablePoints: 10, frozenPoints: 0, productId: 78 } })],
    ["/api/points/upcoming-expirations", () => jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })],
    ["/user/info", () => jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })],
    ["/api/products/list", () => jsonResponse({ code: "080001", message: "服务异常", data: null })],
  ]))
  const usage = await readUsage({ token: "fake" })
  assert.equal("plan" in usage, false)
  assert.equal(usage.windows.length, 1)
})

test("同一 productId 的套餐名只查一次 products/list", async () => {
  let productRequests = 0
  restoreFetch = installFetch(async (url) => {
    const target = new URL(String(url))
    if (target.pathname.endsWith("/api/points/current")) {
      return jsonResponse({ code: "0", data: { availablePoints: 10, frozenPoints: 0, productId: 909 } })
    }
    if (target.pathname.endsWith("/api/points/upcoming-expirations")) {
      return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    }
    if (target.pathname.endsWith("/user/info")) return jsonResponse({ code: "0", data: { accountId: 1, displayName: "M" } })
    if (target.pathname.endsWith("/api/products/list")) {
      productRequests += 1
      return jsonResponse({ code: "0", data: [{ productName: "连续包月", currentlyInUse: true }] })
    }
    throw new Error(`unexpected ${target.pathname}`)
  })
  const first = await readUsage({ token: "fake" })
  const second = await readUsage({ token: "fake" })
  assert.equal(first.plan, "连续包月")
  assert.equal(second.plan, "连续包月")
  assert.equal(productRequests, 1)
})

test("业务日按 Asia/Shanghai 划分：UTC 15:59:59 仍属前一天", () => {
  assert.equal(shanghaiBusinessDayStart(Date.parse("2026-12-09T15:59:59.000Z")), Date.parse("2026-12-08T16:00:00.000Z"))
  assert.equal(shanghaiBusinessDayStart(Date.parse("2026-12-09T16:00:00.000Z")), Date.parse("2026-12-09T16:00:00.000Z"))
})

test("每日登录：同一业务日只发一次 session/bootstrap，第二次跳过", async () => {
  let bootstrapCalls = 0
  restoreFetch = installFetch(routeFetch([
    ["/api/session/bootstrap", () => {
      bootstrapCalls += 1
      return jsonResponse({ code: "0", message: "success", data: null })
    }],
  ]))
  const now = Date.parse("2026-12-09T10:00:00.000Z")
  const first = await ensureDailyLogin({ token: "fake", accountKey: "5491211", now })
  const second = await ensureDailyLogin({ token: "fake", accountKey: "5491211", now: now + 3600_000 })
  assert.deepEqual(first, { status: "ok" })
  assert.equal(second.status, "skipped")
  assert.equal(bootstrapCalls, 1)
})

test("每日登录：跨业务日再发一次", async () => {
  let bootstrapCalls = 0
  restoreFetch = installFetch(routeFetch([
    ["/api/session/bootstrap", () => {
      bootstrapCalls += 1
      return jsonResponse({ code: "0", message: "success", data: null })
    }],
  ]))
  const now = Date.parse("2026-12-09T10:00:00.000Z")
  await ensureDailyLogin({ token: "fake", accountKey: "5491211", now })
  const next = await ensureDailyLogin({ token: "fake", accountKey: "5491211", now: now + 24 * 3600_000 })
  assert.equal(next.status, "ok")
  assert.equal(bootstrapCalls, 2)
})

test("每日登录：bootstrap 失败不抛错，也不记成当天已做，下次重试", async () => {
  let bootstrapCalls = 0
  restoreFetch = installFetch(routeFetch([
    ["/api/session/bootstrap", () => {
      bootstrapCalls += 1
      return jsonResponse({ code: "INTERNAL_ERROR", message: "boom", data: null })
    }],
  ]))
  const now = Date.parse("2026-12-09T10:00:00.000Z")
  const first = await ensureDailyLogin({ token: "fake", accountKey: "5491211", now })
  const second = await ensureDailyLogin({ token: "fake", accountKey: "5491211", now: now + 60_000 })
  assert.equal(first.status, "failed")
  assert.ok(first.reason.length > 0)
  assert.equal(second.status, "failed")
  assert.equal(bootstrapCalls, 2)
})

test("readUsage 带 dailyLogin，第二次读额度不再发 bootstrap", async () => {
  let bootstrapCalls = 0
  restoreFetch = installFetch(routeFetch([
    ["/api/points/current", () => jsonResponse({ code: "0", data: POINTS_WITH_MATCHING_TOTAL })],
    ["/api/points/upcoming-expirations", () => jsonResponse({ code: "0", data: { windowDays: 31, totalExpiringPoints: 0, items: [] } })],
    ["/user/info", () => jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })],
    ["/api/session/bootstrap", () => {
      bootstrapCalls += 1
      return jsonResponse({ code: "0", message: "success", data: null })
    }],
  ]))
  const first = await readUsage({ token: "fake" })
  const second = await readUsage({ token: "fake" })
  assert.deepEqual(first.dailyLogin, { status: "ok" })
  assert.equal(second.dailyLogin.status, "skipped")
  assert.equal(bootstrapCalls, 1)
})

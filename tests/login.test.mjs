import test from "node:test"
import assert from "node:assert/strict"
import { awaitAccountReady, browserLogin, completeLogin, fetchReadyAccount, loginIdentity, probeLoginWindow } from "../src/login.mjs"
import { forwardAbortSignal } from "../index.mjs"
import { jsonResponse } from "./support.mjs"

const LOGIN_PAGE = { token: "fake-token", href: "https://www.musicbuddy.cn/app", account: "" }

function routeFetch(routes) {
  return async (url) => {
    const path = new URL(String(url)).pathname
    const match = routes.find(([suffix]) => path.endsWith(suffix))
    if (!match) throw new Error(`unexpected request ${path}`)
    return match[1]()
  }
}

function usageRoutes() {
  return [
    ["/api/points/current", () => jsonResponse({ code: "0", data: { availablePoints: 12, frozenPoints: 0, productId: null } })],
    ["/api/points/upcoming-expirations", () => jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })],
  ]
}

test("有昵称时用昵称", () => {
  assert.deepEqual(loginIdentity({ accountId: "5491211", user: "M_934697" }, ""), { accountId: "5491211", displayName: "M_934697" })
})

test("昵称缺失时用 accountId 前 8 位", () => {
  assert.deepEqual(loginIdentity({ accountId: "5491211999" }, ""), { accountId: "5491211999", displayName: "54912119" })
})

test("usage 缺失时用本地存储的 accountId", () => {
  assert.deepEqual(loginIdentity(null, JSON.stringify({ accountId: "1234567890" })), { accountId: "1234567890", displayName: "12345678" })
})

test("账号名与 accountId 都没有时返回 null", () => {
  assert.equal(loginIdentity(null, ""), null)
  assert.equal(loginIdentity({}, "not-json"), null)
})

test("账号接口先失败后成功：轮询继续，登录成功，user/info 不重复请求", async () => {
  let userInfoCalls = 0
  const fetchImpl = routeFetch([
    ["/user/info", () => {
      userInfoCalls += 1
      if (userInfoCalls === 1) return jsonResponse({ code: "090001", message: "数据异常" })
      return jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })
    }],
    ...usageRoutes(),
  ])

  const outcome = await awaitAccountReady({
    readPage: async () => LOGIN_PAGE,
    checkAccount: ({ token }) => fetchReadyAccount({ token, fetchImpl }),
    intervalMs: 5,
    timeoutMs: 2000,
  })
  assert.equal(outcome.done, true)
  assert.equal(userInfoCalls, 2)

  const result = await completeLogin({ account: outcome.account, values: outcome.values, fetchImpl, magpie: { option: () => false } })
  assert.equal(result.type, "success")
  assert.equal(result.accountId, "M_934697")
  assert.equal(result.uid, "5491211")
  assert.equal(JSON.parse(result.access).accountId, "5491211")
  assert.equal("plan" in result.metadata, false)
  assert.equal(userInfoCalls, 2)
})

test("账号接口一直失败：短超时内返回 failed，且提示可能还要绑定手机号", async () => {
  let userInfoCalls = 0
  const fetchImpl = routeFetch([
    ["/user/info", () => {
      userInfoCalls += 1
      return jsonResponse({ code: "100010", message: "数据异常" })
    }],
  ])

  const started = Date.now()
  const outcome = await awaitAccountReady({
    readPage: async () => LOGIN_PAGE,
    checkAccount: ({ token }) => fetchReadyAccount({ token, fetchImpl }),
    intervalMs: 5,
    timeoutMs: 80,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /^登录超时：/)
  assert.match(outcome.reason, /账号还没有完成登录/)
  assert.match(outcome.reason, /绑定手机号/)
  assert.ok(userInfoCalls >= 2, `应多次轮询，实际 ${userInfoCalls}`)
  assert.ok(Date.now() - started < 3000)
})

test("user/info 成功但没有 accountId 视为账号未就绪", async () => {
  let userInfoCalls = 0
  const fetchImpl = routeFetch([
    ["/user/info", () => {
      userInfoCalls += 1
      if (userInfoCalls === 1) return jsonResponse({ code: "0", data: { displayName: "M_934697" } })
      return jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })
    }],
    ...usageRoutes(),
  ])

  const outcome = await awaitAccountReady({
    readPage: async () => LOGIN_PAGE,
    checkAccount: ({ token }) => fetchReadyAccount({ token, fetchImpl }),
    intervalMs: 5,
    timeoutMs: 2000,
  })
  assert.equal(outcome.done, true)
  assert.equal(outcome.account.data.accountId, 5491211)
  assert.equal(userInfoCalls, 2)
})

test("账号接口网络错误也继续轮询", async () => {
  let userInfoCalls = 0
  const fetchImpl = routeFetch([
    ["/user/info", () => {
      userInfoCalls += 1
      if (userInfoCalls === 1) throw new Error("ECONNRESET")
      return jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "" } })
    }],
  ])

  const outcome = await awaitAccountReady({
    readPage: async () => LOGIN_PAGE,
    checkAccount: ({ token }) => fetchReadyAccount({ token, fetchImpl }),
    intervalMs: 5,
    timeoutMs: 2000,
  })
  assert.equal(outcome.done, true)
  assert.equal(userInfoCalls, 2)
})

test("账号就绪但没有昵称时，用 accountId 前 8 位做账号名", async () => {
  const fetchImpl = routeFetch([
    ["/user/info", () => jsonResponse({ code: "0", data: { accountId: 5491211999, displayName: "" } })],
    ...usageRoutes(),
  ])
  const outcome = await awaitAccountReady({
    readPage: async () => LOGIN_PAGE,
    checkAccount: ({ token }) => fetchReadyAccount({ token, fetchImpl }),
    intervalMs: 5,
    timeoutMs: 2000,
  })
  const result = await completeLogin({ account: outcome.account, values: outcome.values, fetchImpl, magpie: { option: () => false } })
  assert.equal(result.type, "success")
  assert.equal(result.accountId, "54912119")
})

test("取消信号让轮询立即结束", async () => {
  const controller = new AbortController()
  controller.abort()
  const outcome = await awaitAccountReady({
    readPage: async () => LOGIN_PAGE,
    checkAccount: () => jsonResponse({ code: "0" }),
    intervalMs: 5,
    timeoutMs: 5000,
    signal: controller.signal,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /取消/)
})

test("没有 token 时超时文案仍是登录令牌", async () => {
  const outcome = await awaitAccountReady({
    readPage: async () => ({ ...LOGIN_PAGE, token: "" }),
    checkAccount: () => jsonResponse({ code: "0" }),
    intervalMs: 5,
    timeoutMs: 40,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /还没有登录/)
})

test("账号信息缺失时组装结果返回 failed，且不再发请求", async () => {
  const result = await completeLogin({
    account: null,
    values: { token: "fake-token", account: "" },
    fetchImpl: async () => {
      throw new Error("不应发请求")
    },
  })
  assert.equal(result.type, "failed")
})

function fakeLoginWindow(stopCalls, port) {
  return async () => ({ port, profile: "fake-profile", stop: async () => { stopCalls.push(1) } })
}

function probeResult(reachable, pageCount = null) {
  return { reachable, pageCount }
}

test("调试端口连续不可达 3 次：立即结束并提示登录窗口已关闭", async () => {
  let probes = 0
  const started = Date.now()
  const outcome = await awaitAccountReady({
    probeBrowser: async () => {
      probes += 1
      return probeResult(false)
    },
    readPage: async () => {
      throw new Error("端口不可达时不应读取页面")
    },
    checkAccount: async () => null,
    intervalMs: 5,
    timeoutMs: 5000,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /登录窗口已关闭/)
  assert.equal(probes, 3)
  assert.ok(Date.now() - started < 1000, "不应等满总超时")
})

test("浏览器端口不可达：返回 failed 且只回收一次窗口", async () => {
  const stopCalls = []
  const result = await browserLogin({
    findBrowser: () => "fake-chrome",
    launchWindow: fakeLoginWindow(stopCalls, 9444),
    probeBrowser: async () => probeResult(false),
    readPage: async () => null,
    intervalMs: 5,
    timeoutMs: 5000,
  })
  assert.equal(result.type, "failed")
  assert.match(result.error, /登录窗口已关闭/)
  assert.equal(stopCalls.length, 1)
})

test("端口可达但页面目标连续 3 次为 0：立即结束并提示登录窗口已关闭", async () => {
  let probes = 0
  const started = Date.now()
  const outcome = await awaitAccountReady({
    probeBrowser: async () => {
      probes += 1
      return probeResult(true, 0)
    },
    readPage: async () => {
      throw new Error("没有页面目标时不应读取页面")
    },
    checkAccount: async () => null,
    intervalMs: 5,
    timeoutMs: 5000,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /登录窗口已关闭/)
  assert.equal(probes, 3)
  assert.ok(Date.now() - started < 1000, "不应等满总超时")
})

test("页面目标先空 2 次后出现 1 个（窗口重建）：继续等待，不误判关闭", async () => {
  let probes = 0
  let reads = 0
  const outcome = await awaitAccountReady({
    probeBrowser: async () => {
      probes += 1
      return probeResult(true, probes <= 2 ? 0 : 1)
    },
    readPage: async () => {
      reads += 1
      return { ...LOGIN_PAGE, token: "" }
    },
    checkAccount: async () => null,
    intervalMs: 5,
    timeoutMs: 120,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /还没有登录/)
  assert.ok(probes >= 4, `应继续探测，实际 ${probes}`)
  assert.ok(reads >= 1, "页面出现后应读取页面")
})

test("页面目标只有非 page 类型时视为 0 个页面目标", async () => {
  const probe = await probeLoginWindow(9446, {
    fetchImpl: async () => new Response(JSON.stringify([{ type: "service_worker", webSocketDebuggerUrl: "ws://fake" }])),
  })
  assert.deepEqual(probe, { reachable: true, pageCount: 0 })
})

test("页面目标接口失败不算 0 个页面目标，只按端口判定", async () => {
  const probe = await probeLoginWindow(9447, {
    fetchImpl: async () => new Response("boom", { status: 500 }),
  })
  assert.deepEqual(probe, { reachable: true, pageCount: null })
  const outcome = await awaitAccountReady({
    probeBrowser: async () => probeResult(true, null),
    readPage: async () => ({ ...LOGIN_PAGE, token: "" }),
    checkAccount: async () => null,
    intervalMs: 5,
    timeoutMs: 60,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /还没有登录/)
})

test("调试端口可达、页面存在但没有令牌时继续等待，不误判为关闭", async () => {
  let probes = 0
  const outcome = await awaitAccountReady({
    probeBrowser: async () => {
      probes += 1
      return probeResult(true, 1)
    },
    readPage: async () => ({ ...LOGIN_PAGE, token: "" }),
    checkAccount: async () => null,
    intervalMs: 5,
    timeoutMs: 60,
  })
  assert.equal(outcome.done, false)
  assert.match(outcome.reason, /还没有登录/)
  assert.ok(probes >= 2, `应持续探测，实际 ${probes}`)
})

test("宿主取消信号：立即结束等待且只回收一次窗口", async () => {
  const controller = new AbortController()
  const stopCalls = []
  const pending = browserLogin({
    signal: controller.signal,
    findBrowser: () => "fake-chrome",
    launchWindow: fakeLoginWindow(stopCalls, 9445),
    probeBrowser: async () => probeResult(true, 1),
    readPage: async () => null,
    intervalMs: 5,
    timeoutMs: 5000,
  })
  setTimeout(() => controller.abort(), 30)
  const result = await pending
  assert.equal(result.type, "failed")
  assert.match(result.error, /取消/)
  assert.equal(stopCalls.length, 1)
})

test("宿主信号已取消时，转发立即取消内部控制器", () => {
  const host = new AbortController()
  host.abort()
  const inner = new AbortController()
  forwardAbortSignal(host.signal, inner)
  assert.equal(inner.signal.aborted, true)
})

test("宿主信号随后取消时，转发给内部控制器", () => {
  const host = new AbortController()
  const inner = new AbortController()
  forwardAbortSignal(host.signal, inner)
  assert.equal(inner.signal.aborted, false)
  host.abort()
  assert.equal(inner.signal.aborted, true)
})

test("非信号形状一律忽略，不抛错", () => {
  for (const sourceSignal of [{}, null, undefined, "abort", 0, false, () => {}, { signal: {} }]) {
    const inner = new AbortController()
    assert.doesNotThrow(() => forwardAbortSignal(sourceSignal, inner), String(sourceSignal))
    assert.equal(inner.signal.aborted, false)
  }
})

test("只有 aborted 标记的裸对象：true 立即取消，false 不取消", () => {
  const abortedInner = new AbortController()
  assert.doesNotThrow(() => forwardAbortSignal({ aborted: true }, abortedInner))
  assert.equal(abortedInner.signal.aborted, true)

  const pendingInner = new AbortController()
  assert.doesNotThrow(() => forwardAbortSignal({ aborted: false }, pendingInner))
  assert.equal(pendingInner.signal.aborted, false)

  const missingInner = new AbortController()
  assert.doesNotThrow(() => forwardAbortSignal({ aborted: "true" }, missingInner))
  assert.equal(missingInner.signal.aborted, false)
})

test("登录后初始化当日会话：metadata 记 dailyLogin", async () => {
  let bootstrapCalls = 0
  const fetchImpl = routeFetch([
    ["/user/info", () => jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })],
    ["/api/session/bootstrap", () => {
      bootstrapCalls += 1
      return jsonResponse({ code: "0", message: "success", data: null })
    }],
    ...usageRoutes(),
  ])
  const result = await completeLogin({
    account: { data: { accountId: 5491211, displayName: "M_934697" } },
    values: { token: "fake-token" },
    fetchImpl,
    magpie: { option: () => false },
  })
  assert.equal(result.type, "success")
  assert.deepEqual(result.metadata.dailyLogin, { status: "ok" })
  assert.equal(bootstrapCalls, 1)
})

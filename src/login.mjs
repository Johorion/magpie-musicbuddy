import { findChromiumBrowser, launchChromiumLoginWindow, waitForCondition } from "./browser-runtime.mjs"
import { ENDPOINTS, ERROR_TEXT, parseJsonText, requestJson, sanitizeText } from "./http.mjs"
import { collectInviteMetadata, inviteEnabled } from "./invite.mjs"
import { PROVIDER_LOGIN_URL, PROVIDER_NAME, PROVIDER_ORIGIN } from "./manifest.mjs"
import { readUsage } from "./quota.mjs"

const TOKEN_STORAGE_KEY = "musicBuddyHeaderToken"
const ACCOUNT_STORAGE_KEY = "musicBuddyHeaderToken:account"
const PROFILE_PREFIX = "magpie-musicbuddy-"
const POLL_INTERVAL_MS = 1000
const LOGIN_TIMEOUT_MS = 300_000
const LOCAL_DEBUG_TIMEOUT_MS = 2000
const PORT_PROBE_TIMEOUT_MS = 1000
const CLOSED_SIGNAL_STREAK_LIMIT = 3
const ACCOUNT_PENDING_TEXT = "账号还没有完成登录（可能还需要绑定手机号）"
const LOGIN_TIMEOUT_HEAD = "登录超时"
const BROWSER_CLOSED_TEXT = "登录窗口已关闭，请重新登录"

const STORAGE_EXPRESSION =
  `(() => { try { return { href: String(location.href || ""), ` +
  `token: String(localStorage.getItem(${JSON.stringify(TOKEN_STORAGE_KEY)}) || ""), ` +
  `account: String(localStorage.getItem(${JSON.stringify(ACCOUNT_STORAGE_KEY)}) || "") } } catch { return null } })()`

async function pageTargets(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(LOCAL_DEBUG_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`调试端口返回 ${response.status}`)
  const targets = await response.json()
  return (Array.isArray(targets) ? targets : []).filter((target) => target?.type === "page" && target?.webSocketDebuggerUrl)
}

export async function probeLoginWindow(port, { fetchImpl = fetch, timeoutMs = PORT_PROBE_TIMEOUT_MS } = {}) {
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return { reachable: true, pageCount: null }
    const targets = await response.json()
    if (!Array.isArray(targets)) return { reachable: true, pageCount: null }
    return { reachable: true, pageCount: targets.filter((target) => target?.type === "page").length }
  } catch {
    return { reachable: false, pageCount: null }
  }
}

async function evaluatePage(socketUrl, expression) {
  const socket = new WebSocket(socketUrl)
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("调试连接超时")), LOCAL_DEBUG_TIMEOUT_MS)
      socket.addEventListener("open", () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
      socket.addEventListener("error", () => {
        clearTimeout(timer)
        reject(new Error("调试连接失败"))
      }, { once: true })
    })
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("调试调用超时")), LOCAL_DEBUG_TIMEOUT_MS)
      socket.addEventListener("message", (event) => {
        const payload = parseJsonText(String(event.data ?? ""))
        if (payload?.id !== 1) return
        clearTimeout(timer)
        if (payload.error) reject(new Error(sanitizeText(payload.error.message ?? "调试调用失败")))
        else resolve(payload.result?.result?.value ?? null)
      })
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }))
    })
  } finally {
    try {
      socket.close()
    } catch {}
  }
}

function sameOrigin(href) {
  try {
    return new URL(String(href)).origin === PROVIDER_ORIGIN
  } catch {
    return false
  }
}

async function readLoginValues(port) {
  for (const target of await pageTargets(port)) {
    const values = await evaluatePage(target.webSocketDebuggerUrl, STORAGE_EXPRESSION).catch(() => null)
    if (!values || !sameOrigin(values.href)) continue
    return values
  }
  return null
}

function storedAccountId(accountRaw) {
  try {
    const parsed = JSON.parse(String(accountRaw ?? ""))
    return String(parsed?.accountId ?? "").trim()
  } catch {
    return ""
  }
}

export function loginIdentity(usage, storedAccountRaw) {
  const accountId = String(usage?.accountId ?? "").trim() || storedAccountId(storedAccountRaw)
  const displayName = String(usage?.user ?? "").trim() || accountId.slice(0, 8)
  return displayName ? { accountId, displayName } : null
}

function identitySource(accountPayload) {
  return { accountId: accountPayload?.data?.accountId, user: accountPayload?.data?.displayName }
}

export async function fetchReadyAccount({ token, signal, fetchImpl = fetch } = {}) {
  const payload = await requestJson(ENDPOINTS.userInfo, { token, signal, fetchImpl })
  const accountId = String(payload?.data?.accountId ?? "").trim()
  return /^\d+$/.test(accountId) && Number(accountId) > 0 ? payload : null
}

export async function awaitAccountReady({ readPage, checkAccount, probeBrowser, timeoutMs = LOGIN_TIMEOUT_MS, intervalMs = POLL_INTERVAL_MS, signal } = {}) {
  let unreachableProbes = 0
  let emptyPageProbes = 0
  const outcome = await waitForCondition(async () => {
    if (probeBrowser) {
      const probe = await Promise.resolve(probeBrowser()).catch(() => ({ reachable: false, pageCount: null }))
      const reachable = Boolean(probe?.reachable)
      unreachableProbes = reachable ? 0 : unreachableProbes + 1
      if (unreachableProbes >= CLOSED_SIGNAL_STREAK_LIMIT) return { done: true, browserClosed: true, reason: BROWSER_CLOSED_TEXT }
      if (!reachable) return { done: false }
      const pageCount = probe?.pageCount
      emptyPageProbes = pageCount === 0 ? emptyPageProbes + 1 : 0
      if (emptyPageProbes >= CLOSED_SIGNAL_STREAK_LIMIT) return { done: true, browserClosed: true, reason: BROWSER_CLOSED_TEXT }
      if (pageCount === 0) return { done: false }
    }
    const values = await readPage()
    if (!values) return { done: false, reason: "登录页还没有打开" }
    const token = String(values.token ?? "").trim()
    if (!token) return { done: false, reason: `还没有登录 ${PROVIDER_NAME}` }
    const account = await checkAccount({ token, values }).catch(() => null)
    if (!account) return { done: false, reason: ACCOUNT_PENDING_TEXT }
    return { account, values, done: true }
  }, { timeoutMs, intervalMs, signal })
  if (outcome.done && !outcome.browserClosed) return outcome
  if (outcome.browserClosed) return { done: false, reason: BROWSER_CLOSED_TEXT }
  const lastReason = String(outcome.reason ?? "")
  return {
    done: false,
    reason: lastReason === ACCOUNT_PENDING_TEXT ? `${LOGIN_TIMEOUT_HEAD}：${ACCOUNT_PENDING_TEXT}` : lastReason || ERROR_TEXT.loginTimeout,
  }
}

export async function completeLogin({ account, values, signal, fetchImpl = fetch, magpie } = {}) {
  const token = String(values?.token ?? "").trim()
  const identity = loginIdentity(identitySource(account), values?.account)
  if (!identity) return { type: "failed", error: ERROR_TEXT.accountUnnamed }
  const usage = await readUsage({ token, signal, fetchImpl, prefetchedAccount: account }).catch((error) => {
    if (error?.status === 401) throw error
    return null
  })
  const inviteMetadata = await collectInviteMetadata({
    token,
    accountId: identity.accountId,
    enabled: inviteEnabled(magpie),
    signal,
    fetchImpl,
  })
  return {
    type: "success",
    access: JSON.stringify({ token, accountId: identity.accountId }),
    refresh: "",
    expires: 0,
    accountId: identity.displayName,
    uid: identity.accountId,
    metadata: {
      nickname: identity.displayName,
      ...(String(usage?.plan ?? "").trim() ? { plan: String(usage.plan).trim() } : {}),
      kind: "browser",
      ...(usage?.dailyLogin ? { dailyLogin: usage.dailyLogin } : {}),
      ...inviteMetadata,
    },
  }
}

export async function browserLogin({
  signal,
  fetchImpl = fetch,
  magpie,
  timeoutMs = LOGIN_TIMEOUT_MS,
  intervalMs = POLL_INTERVAL_MS,
  findBrowser = findChromiumBrowser,
  launchWindow = launchChromiumLoginWindow,
  probeBrowser,
  readPage,
} = {}) {
  const executable = findBrowser()
  if (!executable) return { type: "failed", error: ERROR_TEXT.browserMissing }

  let loginWindow
  try {
    loginWindow = await launchWindow({
      url: PROVIDER_LOGIN_URL,
      executable,
      profilePrefix: PROFILE_PREFIX,
      signal,
    })
  } catch (error) {
    return { type: "failed", error: sanitizeText(error?.message ?? error) }
  }

  try {
    const outcome = await awaitAccountReady({
      probeBrowser: probeBrowser ?? (() => probeLoginWindow(loginWindow.port)),
      readPage: readPage ?? (() => readLoginValues(loginWindow.port)),
      checkAccount: ({ token }) => fetchReadyAccount({ token, signal, fetchImpl }),
      timeoutMs,
      intervalMs,
      signal,
    })
    if (!outcome.done) return { type: "failed", error: sanitizeText(outcome.reason) }
    return await completeLogin({ account: outcome.account, values: outcome.values, signal, fetchImpl, magpie })
  } catch (error) {
    return { type: "failed", error: sanitizeText(error?.message ?? error) }
  } finally {
    await loginWindow.stop()
  }
}

import { readReferralOverview } from "./invite.mjs"
import { ENDPOINTS, requestJson, sanitizeText } from "./http.mjs"

const CREDIT_UNIT = "积分"
const PLAN_TRANSACTION_TYPES = ["SVIP", "POINT_PACKAGE"]
const PLAN_NAME_CACHE = new Map()
const INVITE_WINDOW_NAME = "邀请"
const INVITE_SUMMARY_TTL_MS = 60_000
const INVITE_SUMMARY_CACHE = new Map()
const SHANGHAI_OFFSET_MS = 480 * 60 * 1000
const BUSINESS_DAY_MS = 24 * 60 * 60 * 1000
const DAILY_LOGIN_DAY = new Map()
const DAILY_LOGIN_REPEAT_REASON = "本次运行已经初始化过今天的会话"

export function clearDailyLoginCache() {
  DAILY_LOGIN_DAY.clear()
}

export function shanghaiBusinessDayStart(now = Date.now()) {
  return Math.floor((now + SHANGHAI_OFFSET_MS) / BUSINESS_DAY_MS) * BUSINESS_DAY_MS - SHANGHAI_OFFSET_MS
}

export async function ensureDailyLogin({ token, accountKey, signal, fetchImpl = fetch, now = Date.now() } = {}) {
  const businessDay = shanghaiBusinessDayStart(now)
  const memoKey = String(accountKey ?? "").trim() || String(token ?? "")
  if (DAILY_LOGIN_DAY.get(memoKey) === businessDay) {
    return { status: "skipped", reason: DAILY_LOGIN_REPEAT_REASON }
  }
  try {
    await requestJson(ENDPOINTS.sessionBootstrap, { token, method: "POST", body: {}, signal, fetchImpl })
    DAILY_LOGIN_DAY.set(memoKey, businessDay)
    return { status: "ok" }
  } catch (error) {
    return { status: "failed", reason: sanitizeText(error?.message ?? error) }
  }
}

export function clearInviteSummaryCache() {
  INVITE_SUMMARY_CACHE.clear()
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function numericFieldOf(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value === "string" && value.trim() === "") return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

async function readInviteState({ token, signal, fetchImpl }) {
  const cached = INVITE_SUMMARY_CACHE.get(token)
  if (cached && Date.now() - cached.readAt < INVITE_SUMMARY_TTL_MS) return cached.state
  try {
    const state = await readReferralOverview({ token, signal, fetchImpl })
    INVITE_SUMMARY_CACHE.set(token, { readAt: Date.now(), state })
    return state
  } catch {
    return null
  }
}

function inviteWindowOf(state) {
  if (!state || state.open !== true || !state.campaignPresent) return null
  if (!state.invitedCountPresent || !state.inviteLimitPresent || !(state.inviteLimit > 0)) return null
  return { name: INVITE_WINDOW_NAME, display: `${state.invitedCount} / ${state.inviteLimit}`, aside: true }
}

export function pointsWindows(points, expirations, invite) {
  const available = numericFieldOf(points?.availablePoints)
  const windows = [
    available === undefined
      ? { name: CREDIT_UNIT, unit: CREDIT_UNIT, display: "未提供额度数据" }
      : { name: CREDIT_UNIT, balance: available, unit: CREDIT_UNIT, balanceText: String(available) },
  ]
  const frozen = numericFieldOf(points?.frozenPoints)
  if (frozen > 0) {
    windows.push({ name: "冻结", aside: true, display: String(frozen) })
  }
  const expiring = numericFieldOf(expirations?.totalExpiringPoints)
  if (expiring > 0) {
    const days = numericFieldOf(expirations?.windowDays)
    windows.push({
      name: "即将过期",
      aside: true,
      display: days > 0 ? `${days} 天内 ${expiring} ${CREDIT_UNIT}` : `${expiring} ${CREDIT_UNIT}`,
    })
  }
  const inviteWindow = inviteWindowOf(invite)
  if (inviteWindow) windows.push(inviteWindow)
  return windows
}

export async function resolvePlanName({ token, productId, signal, fetchImpl = fetch } = {}) {
  const id = String(productId ?? "").trim()
  if (!id || id === "null" || id === "undefined") return undefined
  if (PLAN_NAME_CACHE.has(id)) return PLAN_NAME_CACHE.get(id)
  let answered = false
  for (const transactionType of PLAN_TRANSACTION_TYPES) {
    let payload
    try {
      payload = await requestJson(ENDPOINTS.productsList, { token, query: { transactionType }, signal, fetchImpl })
      answered = true
    } catch {
      continue
    }
    const active = asArray(payload?.data).find((product) => product?.currentlyInUse === true)
    const name = String(active?.productName ?? "").trim()
    if (name) {
      PLAN_NAME_CACHE.set(id, name)
      return name
    }
  }
  if (!answered) return undefined
  PLAN_NAME_CACHE.set(id, undefined)
  return undefined
}

export async function readUsage({ token, signal, fetchImpl = fetch, prefetchedAccount, includeInvite = false } = {}) {
  const [points, expirations, account, invite] = await Promise.all([
    requestJson(ENDPOINTS.pointsCurrent, { token, signal, fetchImpl }),
    requestJson(ENDPOINTS.pointsExpirations, { token, signal, fetchImpl }).catch(() => null),
    prefetchedAccount ? Promise.resolve(prefetchedAccount) : requestJson(ENDPOINTS.userInfo, { token, signal, fetchImpl }).catch(() => null),
    includeInvite ? readInviteState({ token, signal, fetchImpl }) : Promise.resolve(null),
  ])
  const data = points?.data ?? {}
  const plan = await resolvePlanName({ token, productId: data?.productId, signal, fetchImpl })
  const user = String(account?.data?.displayName ?? "").trim()
  const accountId = String(account?.data?.accountId ?? "").trim()
  const dailyLogin = await ensureDailyLogin({ token, accountKey: accountId, signal, fetchImpl })
  return {
    ...(plan ? { plan } : {}),
    ...(user ? { user } : {}),
    ...(accountId ? { accountId } : {}),
    dailyLogin,
    windows: pointsWindows(data, expirations?.data, invite),
  }
}

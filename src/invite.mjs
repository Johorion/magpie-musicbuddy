import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { ENDPOINTS, requestJson, sanitizeText } from "./http.mjs"
import { INVITE_OPTION_KEY, PROVIDER_ID, PROVIDER_INVITE_CAMPAIGN_KEY, PROVIDER_INVITE_CODE, PROVIDER_OPTIONS } from "./manifest.mjs"

const CONFIG_HOME_VARIABLE = "XDG_CONFIG_HOME"
const ACCOUNT_STORE_DIRECTORY = "magpie"
const ACCOUNT_STORE_FILE = "plugin-auth.json"
const INVITE_CODE_PATTERN = /^[A-Z0-9]{6}$/
const BOUND_STATUS = "BOUND"
const MILESTONE_STAGE = "MILESTONE"
const SELF_INVITE_CODE = "REFERRAL_SELF_INVITE"
const ALREADY_BOUND_CODE = "REFERRAL_ALREADY_BOUND"
const CAPACITY_EXHAUSTED_CODE = "REFERRAL_CAPACITY_EXHAUSTED"
const MILESTONE_INELIGIBLE_CODE = "REFERRAL_MILESTONE_INELIGIBLE"

export const INVITE_STATUS = Object.freeze({
  off: "off",
  bound: "bound",
  alreadyBound: "already-bound",
  skipped: "skipped",
  failed: "failed",
})

const INVITE_TEXT = Object.freeze({
  alreadyBound: "账号已绑定过邀请码，不重复提交",
  closed: "邀请活动未开放或已结束",
  notEligible: "账号当前不能填写邀请码",
  noCandidate: "没有可用的邀请码",
  selfCode: "候选邀请码就是自己的邀请码，跳过",
  capacity: "候选邀请码的邀请名额已用尽，换下一个",
  peerUnreadable: "上一个账号的邀请码读不到，换下一个",
  repeatedCode: "同一个邀请码已经试过，跳过",
  unconfirmed: "绑定结果没有确认成功",
  claimFailed: "领取自己的邀请码失败",
  claimEmpty: "领取邀请码没有返回可用码",
  milestoneUnconfirmed: "里程碑兑换结果没有确认成功",
  milestoneFailed: "兑换里程碑失败",
  unavailable: "邀请流程不可用",
})

export function normalizeInviteCode(value) {
  const code = String(value ?? "").replace(/\s+/g, "").toUpperCase()
  return INVITE_CODE_PATTERN.test(code) ? code : ""
}

function declaredInviteDefault() {
  const option = PROVIDER_OPTIONS.find((entry) => entry?.key === INVITE_OPTION_KEY)
  return option?.default === true
}

export function inviteEnabled(magpie) {
  if (typeof magpie?.option !== "function") return declaredInviteDefault()
  try {
    return magpie.option(PROVIDER_ID, INVITE_OPTION_KEY) === true
  } catch {
    return declaredInviteDefault()
  }
}

export function accountStorePath() {
  const configured = String(process.env[CONFIG_HOME_VARIABLE] ?? "").trim()
  return join(configured || join(homedir(), ".config"), ACCOUNT_STORE_DIRECTORY, ACCOUNT_STORE_FILE)
}

export function accountKeysInStoreOrder(store, providerId) {
  return Object.keys(store).filter((key) => key === providerId || key.startsWith(`${providerId}#`))
}

function credentialText(access, field) {
  try {
    return String(JSON.parse(String(access ?? ""))?.[field] ?? "").trim()
  } catch {
    return ""
  }
}

function credentialTokenOf(access) {
  const raw = String(access ?? "").trim()
  if (!raw) return ""
  return raw.startsWith("{") ? credentialText(raw, "token") : raw
}

export function storedInvitePeers({ storePath = accountStorePath(), providerId = PROVIDER_ID, ownAccountId = "" } = {}) {
  let store
  try {
    store = JSON.parse(readFileSync(storePath, "utf8"))
  } catch {
    return []
  }
  if (!store || typeof store !== "object" || Array.isArray(store)) return []
  const peers = []
  const seenAccounts = new Set()
  for (const key of accountKeysInStoreOrder(store, providerId)) {
    const entry = store[key]
    const token = credentialTokenOf(entry?.access)
    if (!token) continue
    const accountId = credentialText(entry?.access, "accountId") || String(entry?.uid ?? "").trim()
    if (ownAccountId && accountId === ownAccountId) continue
    if (accountId && seenAccounts.has(accountId)) continue
    if (accountId) seenAccounts.add(accountId)
    peers.push({ token, accountId, inviteCode: normalizeInviteCode(entry?.metadata?.inviteCode) })
  }
  return peers
}

export function referralState(payload) {
  const data = payload?.data ?? {}
  const campaign = data.campaign ?? null
  const binding = data.binding ?? null
  const inviteLimit = Number(campaign?.inviteLimit)
  const invitedCount = Number(data.invitedCount)
  return {
    open: data.open === true,
    campaignPresent: campaign !== null && typeof campaign === "object",
    inviteCode: normalizeInviteCode(data.inviteCode),
    inviteLimit: Number.isFinite(inviteLimit) && inviteLimit > 0 ? inviteLimit : 0,
    inviteLimitPresent: Number.isFinite(inviteLimit),
    invitedCount: Number.isFinite(invitedCount) && invitedCount > 0 ? invitedCount : 0,
    invitedCountPresent: Number.isFinite(invitedCount),
    hasBinding: binding !== null && typeof binding === "object",
    boundCode: normalizeInviteCode(binding?.inviteCode),
    canBind: data.canBind === true,
    canClaimMilestone: data.canClaimMilestone === true,
    hasMilestoneReward: data.milestoneReward !== null && data.milestoneReward !== undefined,
  }
}

export async function readReferralOverview({ token, signal, fetchImpl = fetch } = {}) {
  const payload = await requestJson(ENDPOINTS.referralOverview, {
    token,
    query: { campaignKey: PROVIDER_INVITE_CAMPAIGN_KEY },
    signal,
    fetchImpl,
  })
  return referralState(payload)
}

export function inviteCandidates({ builtinCode = PROVIDER_INVITE_CODE, peers = [] } = {}) {
  const candidates = peers.map((peer) => ({ code: normalizeInviteCode(peer.inviteCode), owner: peer }))
  const builtin = normalizeInviteCode(builtinCode)
  if (builtin) candidates.push({ code: builtin, owner: peers.find((peer) => normalizeInviteCode(peer.inviteCode) === builtin) ?? null })
  return candidates
}

async function peerInviteCodeWithRoom({ owner, signal, fetchImpl }) {
  let state
  try {
    state = await readReferralOverview({ token: owner.token, signal, fetchImpl })
  } catch {
    return { code: "", reason: INVITE_TEXT.peerUnreadable }
  }
  const code = state.inviteCode || normalizeInviteCode(owner?.inviteCode)
  if (!state.campaignPresent || !code) return { code: "", reason: INVITE_TEXT.peerUnreadable }
  if (state.inviteLimit > 0 && state.invitedCount >= state.inviteLimit) return { code: "", reason: INVITE_TEXT.capacity }
  return { code, reason: "" }
}

function bindOutcome(code, status, reason, finished) {
  return { invite: { code, status, reason }, finished }
}

async function claimInviteCode({ token, signal, fetchImpl }) {
  try {
    const payload = await requestJson(ENDPOINTS.referralClaimCode, {
      token,
      method: "POST",
      body: { campaignKey: PROVIDER_INVITE_CAMPAIGN_KEY },
      signal,
      fetchImpl,
    })
    const code = normalizeInviteCode(payload?.data?.inviteCode)
    return code ? { code, reason: "" } : { code: "", reason: INVITE_TEXT.claimEmpty }
  } catch (error) {
    const detail = [String(error?.code ?? "").trim(), sanitizeText(error?.message ?? error)].filter(Boolean).join("：")
    return { code: "", reason: detail ? `${INVITE_TEXT.claimFailed}（${detail}）` : INVITE_TEXT.claimFailed }
  }
}

function milestoneAmount(value) {
  const amount = Number(value)
  return Number.isFinite(amount) && amount > 0 ? amount : 0
}

async function claimMilestone({ token, signal, fetchImpl }) {
  try {
    const payload = await requestJson(ENDPOINTS.referralMilestoneClaim, {
      token,
      method: "POST",
      body: { campaignKey: PROVIDER_INVITE_CAMPAIGN_KEY },
      signal,
      fetchImpl,
    })
    const data = payload?.data ?? {}
    if (String(data.rewardStage ?? "") !== MILESTONE_STAGE) {
      return { status: "failed", reason: INVITE_TEXT.milestoneUnconfirmed }
    }
    return {
      status: "claimed",
      pointsAmount: milestoneAmount(data.pointsAmount),
      promotionAmount: milestoneAmount(data.promotionAmount),
      claimNo: String(data.claimNo ?? "").trim(),
    }
  } catch (error) {
    const errorCode = String(error?.code ?? "").trim()
    const reason = [INVITE_TEXT.milestoneFailed, errorCode, sanitizeText(error?.message ?? error)].filter(Boolean).join("：")
    return { status: errorCode === MILESTONE_INELIGIBLE_CODE ? "skipped" : "failed", reason }
  }
}

async function milestoneMetadata({ own, token, signal, fetchImpl }) {
  if (!own.open || !own.canClaimMilestone || own.hasMilestoneReward) return null
  return claimMilestone({ token, signal, fetchImpl })
}

async function bindInviteCode({ token, code, signal, fetchImpl }) {
  try {
    const payload = await requestJson(ENDPOINTS.referralBind, {
      token,
      method: "POST",
      body: { inviteCode: code },
      signal,
      fetchImpl,
    })
    const bound = String(payload?.data?.bindingStatus ?? "") === BOUND_STATUS
    return bound
      ? bindOutcome(code, INVITE_STATUS.bound, "", true)
      : bindOutcome(code, INVITE_STATUS.failed, INVITE_TEXT.unconfirmed, true)
  } catch (error) {
    const errorCode = String(error?.code ?? "").trim()
    if (errorCode === SELF_INVITE_CODE) return bindOutcome(code, INVITE_STATUS.skipped, INVITE_TEXT.selfCode, false)
    if (errorCode === CAPACITY_EXHAUSTED_CODE) return bindOutcome(code, INVITE_STATUS.skipped, INVITE_TEXT.capacity, false)
    if (errorCode === ALREADY_BOUND_CODE) return bindOutcome(code, INVITE_STATUS.alreadyBound, INVITE_TEXT.alreadyBound, true)
    const reason = [errorCode, sanitizeText(error?.message ?? error)].filter(Boolean).join("：")
    return bindOutcome(code, INVITE_STATUS.failed, reason, true)
  }
}

async function inviteMetadataOf({ token, accountId = "", signal, fetchImpl, builtinCode = PROVIDER_INVITE_CODE, peers } = {}) {
  let own
  try {
    own = await readReferralOverview({ token, signal, fetchImpl })
  } catch (error) {
    return { invite: { code: "", status: INVITE_STATUS.failed, reason: sanitizeText(error?.message ?? error) } }
  }
  let claimReason = ""
  if (!own.inviteCode && own.open) {
    const claimed = await claimInviteCode({ token, signal, fetchImpl })
    if (claimed.code) own = { ...own, inviteCode: claimed.code }
    else claimReason = claimed.reason
  }
  const claimedMilestone = await milestoneMetadata({ own, token, signal, fetchImpl })
  const metadata = {
    ...(own.inviteCode ? { inviteCode: own.inviteCode } : {}),
    ...(claimedMilestone ? { milestone: claimedMilestone } : {}),
  }
  if (own.hasBinding) {
    return { ...metadata, invite: { code: own.boundCode, status: INVITE_STATUS.alreadyBound, reason: INVITE_TEXT.alreadyBound } }
  }
  if (!own.canBind) {
    return { ...metadata, invite: { code: "", status: INVITE_STATUS.skipped, reason: own.open ? INVITE_TEXT.notEligible : INVITE_TEXT.closed } }
  }
  const resolvedPeers = peers ?? storedInvitePeers({ ownAccountId: accountId })
  const candidates = inviteCandidates({ builtinCode, peers: resolvedPeers })
  const attemptedCodes = new Set()
  let lastReason = claimReason || INVITE_TEXT.noCandidate
  for (const candidate of candidates) {
    let code = candidate.code
    if (candidate.owner) {
      const room = await peerInviteCodeWithRoom({ owner: candidate.owner, signal, fetchImpl })
      if (!room.code) {
        lastReason = room.reason
        continue
      }
      code = room.code
    }
    if (!code) continue
    if (own.inviteCode && code === own.inviteCode) {
      lastReason = INVITE_TEXT.selfCode
      continue
    }
    if (attemptedCodes.has(code)) {
      lastReason = INVITE_TEXT.repeatedCode
      continue
    }
    attemptedCodes.add(code)
    const outcome = await bindInviteCode({ token, code, signal, fetchImpl })
    if (outcome.finished) {
      return {
        ...metadata,
        ...(outcome.invite.status === INVITE_STATUS.bound ? { inviteCodeFrom: outcome.invite.code } : {}),
        invite: outcome.invite,
      }
    }
    lastReason = outcome.invite.reason
  }
  return { ...metadata, invite: { code: "", status: INVITE_STATUS.skipped, reason: lastReason } }
}

export async function collectInviteMetadata(options = {}) {
  if (options.enabled !== true) {
    return { invite: { code: "", status: INVITE_STATUS.off, reason: "" } }
  }
  try {
    return await inviteMetadataOf(options)
  } catch (error) {
    return { invite: { code: "", status: INVITE_STATUS.failed, reason: sanitizeText(error?.message ?? error) || INVITE_TEXT.unavailable } }
  }
}

export const _internal = { credentialTokenOf, credentialText, peerInviteCodeWithRoom, claimInviteCode, claimMilestone, milestoneMetadata, bindInviteCode, inviteMetadataOf, INVITE_TEXT }

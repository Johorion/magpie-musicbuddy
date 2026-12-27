import { CLIENT_VERSION, PROVIDER_API, PROVIDER_NAME, PROVIDER_ORIGIN, PROVIDER_WEBSITE } from "./manifest.mjs"

export const ENDPOINTS = Object.freeze({
  chat: "/api/agui/chat",
  models: "/api/agui/models",
  sessionCreate: "/api/agui/sessions/create",
  sessionBootstrap: "/api/session/bootstrap",
  generationStatus: "/api/agui/generation-status",
  audioContent: "/api/asset/audioContent",
  pointsCurrent: "/api/points/current",
  pointsExpirations: "/api/points/upcoming-expirations",
  productsList: "/api/products/list",
  userInfo: "/user/info",
  referralOverview: "/api/referral/overview",
  referralBind: "/api/referral/bind",
  referralClaimCode: "/api/referral/code/claim",
  referralMilestoneClaim: "/api/referral/milestone/claim",
})

export const ERROR_TEXT = Object.freeze({
  signInMissing: `${PROVIDER_NAME} 未登录，请先登录`,
  signInExpired: `${PROVIDER_NAME} 登录已失效，请重新登录`,
  creditsExhausted: `${PROVIDER_NAME} 积分不足`,
  sessionMissing: `${PROVIDER_NAME} 会话不存在或已过期`,
  invalidRequest: `${PROVIDER_NAME} 请求参数不正确`,
  upstreamFailed: `${PROVIDER_NAME} 上游返回错误`,
  networkFailed: `${PROVIDER_NAME} 网络连接失败`,
  streamInterrupted: `${PROVIDER_NAME} 流式响应中断，没有收到结束标记`,
  streamMalformed: `${PROVIDER_NAME} 流式响应无法解析`,
  emptyMessages: `${PROVIDER_NAME} 没有可发送的消息`,
  textOnlyAttachments: `${PROVIDER_NAME} 当前渠道只支持文本，附件不会传给上游`,
  catalogEmpty: `${PROVIDER_NAME} 模型目录为空`,
  cancelled: "请求已取消",
  sessionCreateFailed: `${PROVIDER_NAME} 会话创建失败`,
  gatewayTimeout: `${PROVIDER_NAME} 网关路由超时`,
  unsupportedEndpoint: `${PROVIDER_NAME} 只支持 /chat/completions 与 /audio/speech`,
  audioModelRequired: `${PROVIDER_NAME} 只接受音频模型 tme-standard、mureka_9.5、mureka_8`,
  audioInputMissing: `${PROVIDER_NAME} 没有可生成歌曲的文本`,
  audioQuoteMissing: `${PROVIDER_NAME} 没有返回歌曲生成报价`,
  audioTaskMissing: `${PROVIDER_NAME} 没有返回歌曲生成任务`,
  audioMissing: `${PROVIDER_NAME} 任务已完成，但没有可下载的音频`,
  audioEmpty: `${PROVIDER_NAME} 音频内容为空`,
  browserMissing: "没有找到 Chromium 内核浏览器，请先安装 Chrome、Edge 或其它 Chromium 浏览器",
  loginTimeout: "登录超时：没有在登录页读到登录令牌",
  accountUnnamed: `没有读到 ${PROVIDER_NAME} 账号名，登录结果作废`,
})

const SIGN_IN_CODES = new Set(["090001", "100010"])
const INVALID_CODE = "010001"
const SESSION_MISSING_CODE = "unknown_session"
const GATEWAY_TIMEOUT_CODE = "090037"
const CREDITS_PATTERN = /积分不足|额度不足|余额不足|points|insufficient/i

export function sanitizeText(text, max = 400) {
  const cleaned = String(text ?? "")
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[token]")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned
}

export function parseJsonText(text) {
  try {
    const value = JSON.parse(String(text ?? ""))
    return value && typeof value === "object" ? value : null
  } catch {
    return null
  }
}

export function isSuccessEnvelope(payload) {
  if (!payload || typeof payload !== "object") return false
  if (typeof payload.ok === "boolean") return payload.ok === true
  if (payload.code === undefined || payload.code === null) return true
  return String(payload.code) === "0"
}

export function upstreamError(status, message, extra = {}) {
  return Object.assign(new Error(message), { status }, extra)
}

const LOGIN_EVIDENCE_PATTERN = /NEED_LOGIN|AUTH_FAILED|未登录|登录态|登录失效|登录过期|登录已过期|重新登录|token.*(?:失效|过期|无效|expired|invalid)/i

function payloadMessage(payload) {
  return String(payload?.error?.message ?? payload?.message ?? payload?.msg ?? "").trim()
}

function payloadCode(payload) {
  return String(payload?.code ?? payload?.error?.type ?? "").trim()
}

function hasLoginEvidence(code, message, raw) {
  return SIGN_IN_CODES.has(code) || LOGIN_EVIDENCE_PATTERN.test(`${code} ${message} ${raw}`)
}

export function errorFromHttpResponse(response, raw) {
  const payload = parseJsonText(raw)
  const code = payloadCode(payload)
  const message = payloadMessage(payload)
  const error = new Error(sanitizeText(message || raw, 400) || `HTTP ${response.status}`)
  error.status = response.status
  error.code = code
  error.upstreamBody = raw
  error.contentType = response.headers.get("content-type") || ""
  const retryAfter = response.headers.get("retry-after")
  if (retryAfter) error.retryAfter = retryAfter
  if (code === SESSION_MISSING_CODE) error.sessionMissing = true
  if (response.status === 401 && hasLoginEvidence(code, message, raw)) error.signIn = "expired"
  else if (response.status === 402) error.signIn = "kept"
  return error
}

export function failureFromPayload(payload, httpStatus) {
  const code = payloadCode(payload)
  const upstreamMessage = payloadMessage(payload)
  const message = sanitizeText(upstreamMessage) || ERROR_TEXT.upstreamFailed
  if (SIGN_IN_CODES.has(code)) return upstreamError(401, message, { code, signIn: "expired" })
  if (code === INVALID_CODE) return upstreamError(400, message, { code })
  if (code === SESSION_MISSING_CODE) return upstreamError(404, message, { code, sessionMissing: true })
  if (code === GATEWAY_TIMEOUT_CODE) return upstreamError(503, message, { code, gatewayTimeout: true })
  if (CREDITS_PATTERN.test(upstreamMessage)) return upstreamError(402, message, { code, signIn: "kept" })
  if (httpStatus === 429 || httpStatus >= 500) return upstreamError(httpStatus, message, { code })
  if (httpStatus >= 400) return upstreamError(httpStatus, message, { code })
  return upstreamError(502, message, { code })
}

export function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

export function errorResponse(status, message, { type = "upstream_error", code = "", signIn = "", model = "" } = {}) {
  const headers = {
    ...(signIn ? { "x-magpie-sign-in": signIn } : {}),
    ...(model ? { "x-magpie-error-model": model } : {}),
  }
  return jsonResponse({ error: { message: sanitizeText(message), type, code, status, ...(model ? { model } : {}) } }, status, headers)
}

export function responseForError(error, { model = "" } = {}) {
  const rawStatus = Number(error?.status) || 502
  // 上游 501（invalid_body 等）重试后仍失败，按 503 回，提示稍后重试
  const status = rawStatus === 501 ? 503 : rawStatus
  const headers = {}
  if (error?.contentType) headers["content-type"] = error.contentType
  if (error?.retryAfter) headers["retry-after"] = error.retryAfter
  if (error?.signIn) headers["x-magpie-sign-in"] = error.signIn
  if (model) headers["x-magpie-error-model"] = model
  if (error?.upstreamBody !== undefined) {
    let body = status === 204 || status === 304 || !error.upstreamBody ? null : error.upstreamBody
    if (model && typeof body === "string") {
      const upstream = parseJsonText(body)
      if (upstream) {
        const original = upstream.error
        const rawMessage = String(original?.message ?? (typeof original === "string" ? original : upstream.message ?? "") ?? "")
        const message = rawMessage.includes("model_id=") ? rawMessage : `${rawMessage}${rawMessage ? "（" : ""}model_id=${model}${rawMessage ? "）" : ""}`
        upstream.error = { ...(original && typeof original === "object" ? original : {}), message, model }
        body = JSON.stringify(upstream)
      }
    }
    return new Response(body, { status, headers })
  }
  const type = status === 401
    ? "authentication_error"
    : status === 400 || status === 404
      ? "invalid_request_error"
      : "upstream_error"
  const rawMessage = String(error?.message ?? error ?? "")
  const message = model && !rawMessage.includes("model_id=") ? `${rawMessage}（model_id=${model}）` : rawMessage
  return errorResponse(status, message, { type, code: error?.code ?? "", signIn: error?.signIn ?? "", model })
}

export function requestHeaders(token, accept = "application/json") {
  const headers = {
    "content-type": "application/json",
    "x-musicbuddy-client-version": CLIENT_VERSION,
    origin: PROVIDER_ORIGIN,
    referer: `${PROVIDER_WEBSITE.replace(/\/+$/, "")}/app`,
    accept,
  }
  if (token) headers["tme-header-token"] = token
  return headers
}

export function buildUrl(path, query) {
  const url = new URL(PROVIDER_API + path)
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value))
  return url.toString()
}

async function callFetch(url, init, fetchImpl) {
  try {
    return await fetchImpl(url, init)
  } catch (error) {
    if (error?.name === "AbortError") throw error
    throw upstreamError(502, `${ERROR_TEXT.networkFailed}：${sanitizeText(error?.message ?? error)}`, { code: "network_error" })
  }
}

export async function requestJson(path, { token = "", method = "GET", body, query, signal, fetchImpl = fetch, accept = "application/json" } = {}) {
  const response = await callFetch(buildUrl(path, query), {
    method,
    headers: requestHeaders(token, accept),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal,
  }, fetchImpl)
  const raw = await response.text()
  if (!response.ok) throw errorFromHttpResponse(response, raw)
  const payload = parseJsonText(raw)
  if (!payload) {
    const detail = sanitizeText(raw, 160)
    throw upstreamError(502, `${ERROR_TEXT.upstreamFailed}${detail ? `：${detail}` : ""}`, { code: "invalid_body" })
  }
  if (!isSuccessEnvelope(payload)) throw failureFromPayload(payload, response.status)
  return payload
}

export async function requestStream(path, { token = "", body, signal, fetchImpl = fetch } = {}) {
  return callFetch(buildUrl(path), {
    method: "POST",
    headers: requestHeaders(token, "text/event-stream"),
    body: JSON.stringify(body),
    signal,
  }, fetchImpl)
}

export async function requestBinaryStream(url, { headers, signal, fetchImpl = fetch } = {}) {
  const response = await callFetch(url, { method: "GET", headers, signal }, fetchImpl)
  if (response.ok) return response
  throw errorFromHttpResponse(response, await response.text())
}

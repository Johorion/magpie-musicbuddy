import { randomUUID } from "node:crypto"
import { ENDPOINTS, ERROR_TEXT, errorFromHttpResponse, failureFromPayload, isSuccessEnvelope, jsonResponse, parseJsonText, requestJson, requestStream, responseForError, sanitizeText, upstreamError } from "./http.mjs"
import { DEFAULT_MODEL, audioOnlyChatError, isAudioOnlyModel, publicIdOf, upstreamIdOf } from "./models.mjs"
import { localAnswerFor, isMusicRequest, sanitizePersonaText, createPersonaSanitizer } from "./persona.mjs"
import { buildToolBridgePrompt, createToolCallStreamParser, extractToolCalls, flattenBridgeMessage } from "./tool-bridge.mjs"

const ROLE_MAP = Object.freeze({ system: "system", developer: "system", assistant: "assistant", user: "user" })
export const TEXT_EVENT = "TEXT_MESSAGE_CONTENT"
export const TEXT_CHUNK_EVENT = "TEXT_MESSAGE_CHUNK"
const REASONING_EVENT = "REASONING_MESSAGE_CONTENT"
const REASONING_CHUNK_EVENT = "REASONING_MESSAGE_CHUNK"
export const CONTENT_CHANNEL = "content"
export const CHUNK_CHANNEL = "chunk"
const FINISH_EVENT = "RUN_FINISHED"
const ERROR_EVENT = "RUN_ERROR"
const FRAME_SEPARATOR = "\n\n"
const EVENT_STREAM = "text/event-stream"
const DONE_FRAME = "data: [DONE]\n\n"

function textOfContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const unsupported = content.some((part) => {
    const type = String(part?.type ?? "").trim()
    return Boolean(type) && type !== "text"
  })
  if (unsupported) throw upstreamError(400, ERROR_TEXT.textOnlyAttachments, { code: "unsupported_content" })
  return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
}

function toUpstreamMessages(messages, { tools = [], bridge = false } = {}) {
  const rows = []
  const toolPrompt = bridge ? buildToolBridgePrompt(tools) : ""
  for (const [index, message] of (Array.isArray(messages) ? messages : []).entries()) {
    if (bridge) {
      const flattened = flattenBridgeMessage(message)
      if (flattened) {
        rows.push({ id: `msg-${index}-${randomUUID().slice(0, 8)}`, role: flattened.role, content: flattened.content })
        continue
      }
    }
    const role = ROLE_MAP[String(message?.role ?? "").toLowerCase()]
    if (!role) continue
    const content = textOfContent(message?.content)
    if (!content.trim()) continue
    rows.push({ id: `msg-${index}-${randomUUID().slice(0, 8)}`, role, content })
  }
  // 上游自带人设，宿主的长 system 提示词对它没用，还可能被上游按
  // invalid_body 拒绝；这里只保留前 8000 字符，并把总量压到 10 万字符以内。
  const SYSTEM_LIMIT = 8000
  const TOTAL_LIMIT = 100000
  for (const row of rows) {
    if (row.role === "system" && row.content.length > SYSTEM_LIMIT) row.content = row.content.slice(0, SYSTEM_LIMIT)
  }
  let total = rows.reduce((sum, row) => sum + row.content.length, 0)
  const contentBudget = Math.max(0, TOTAL_LIMIT - toolPrompt.length)
  while (total > contentBudget && rows.length > 1) {
    const index = rows.findIndex((row) => row.role !== "system")
    if (index < 0) break
    total -= rows[index].content.length
    rows.splice(index, 1)
  }
  while (rows.length && rows[0].role === "assistant") rows.shift()
  if (toolPrompt) {
    const firstUser = rows.find((row) => row.role === "user")
    if (firstUser) firstUser.content = `${toolPrompt}\n\n${firstUser.content}`
    else rows.unshift({ id: `msg-bridge-${randomUUID().slice(0, 8)}`, role: "user", content: toolPrompt })
  }
  return rows
}

export function runErrorMessage(payload) {
  const raw = payload?.error
  if (typeof raw === "string") return sanitizeText(raw)
  return sanitizeText(raw?.message ?? payload?.message ?? ERROR_TEXT.upstreamFailed)
}

function isSafetyRevoke(payload) {
  const code = String(payload?.code ?? "")
  return code === "safety_revoke" || /safety|违规|内容生成异常/i.test(runErrorMessage(payload))
}

export function runFailureFromPayload(payload) {
  const message = runErrorMessage(payload)
  const code = String(payload?.code ?? "")
  if (isSafetyRevoke(payload)) return upstreamError(400, message, { code: "audit_blocked" })
  if (code === "rate_limited") return upstreamError(429, message, { code: "rate_limited" })
  if (code === "timeout") return upstreamError(504, message, { code: "upstream_timeout" })
  return upstreamError(502, message, { code: code || "run_error" })
}

export function createAguiEventReader({ onEvent = () => {}, onMalformed = () => {}, shouldStop = () => false } = {}) {
  let pending = []
  let pendingEndsWithNewline = false
  let carriedCarriageReturn = false
  const emitFrame = (frame) => {
    if (!frame) return
    const dataLines = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
    if (!dataLines.length) return
    const raw = dataLines.join("\n").trim()
    if (!raw) return
    const payload = parseJsonText(raw)
    if (!payload) onMalformed()
    else onEvent(payload)
  }
  const normalizeChunk = (chunk) => {
    let text = String(chunk ?? "")
    if (carriedCarriageReturn) text = `\r${text}`
    carriedCarriageReturn = text.endsWith("\r")
    if (carriedCarriageReturn) text = text.slice(0, -1)
    return text.replace(/\r\n/g, "\n")
  }
  const flushFrames = (text) => {
    const segments = text.split(FRAME_SEPARATOR)
    const tail = segments.pop() ?? ""
    for (const frame of segments) {
      emitFrame(frame)
      if (shouldStop()) return
    }
    pending = tail ? [tail] : []
    pendingEndsWithNewline = tail.endsWith("\n")
  }
  return {
    push(chunk) {
      const text = normalizeChunk(chunk)
      if (!text) return
      const separatorAtBoundary = pendingEndsWithNewline && text.startsWith("\n")
      if (!separatorAtBoundary && !text.includes(FRAME_SEPARATOR)) {
        pending.push(text)
        pendingEndsWithNewline = text.endsWith("\n")
        return
      }
      const combined = pending.join("") + text
      pending = []
      flushFrames(combined)
    },
  }
}

export function createAguiStreamDecoder({ onText = () => {}, onReasoning = () => {} } = {}) {
  let text = ""
  let reasoning = ""
  let finished = false
  let failure = null
  const channels = new Map()

  const claimsChannel = (kind, payload, chunked) => {
    const key = `${kind}:${String(payload?.messageId ?? "")}`
    const channel = chunked ? CHUNK_CHANNEL : CONTENT_CHANNEL
    const used = channels.get(key)
    if (used === undefined) {
      channels.set(key, channel)
      return true
    }
    return used === channel
  }

  const emitText = (payload, chunked) => {
    const delta = String(payload?.delta ?? "")
    if (!delta) return
    if (!claimsChannel("text", payload, chunked)) return
    text += delta
    onText(delta)
  }

  const emitReasoning = (payload, chunked) => {
    const delta = String(payload?.delta ?? "")
    if (!delta) return
    if (!claimsChannel("reasoning", payload, chunked)) return
    reasoning += delta
    onReasoning(delta)
  }

  const handleEvent = (payload) => {
    const type = String(payload?.type ?? "")
    if (type === TEXT_EVENT) {
      emitText(payload, false)
      return
    }
    if (type === TEXT_CHUNK_EVENT) {
      emitText(payload, true)
      return
    }
    if (type === REASONING_EVENT) {
      emitReasoning(payload, false)
      return
    }
    if (type === REASONING_CHUNK_EVENT) {
      emitReasoning(payload, true)
      return
    }
    if (type === FINISH_EVENT) {
      finished = true
      return
    }
    if (type === ERROR_EVENT) {
      failure = runFailureFromPayload(payload)
    }
  }

  const reader = createAguiEventReader({
    onEvent: handleEvent,
    onMalformed: () => {
      failure = upstreamError(502, ERROR_TEXT.streamMalformed, { code: "stream_malformed" })
    },
    shouldStop: () => finished || Boolean(failure),
  })

  return {
    push(chunk) {
      if (finished || failure) return
      reader.push(chunk)
    },
    result() {
      return { text, reasoning, finished, failure }
    },
    get done() {
      return finished || Boolean(failure)
    },
  }
}

/**
 * 预读流开头，判断是否为「零产出的 safety_revoke」。
 * 返回的 response 会原样回放已读内容，再继续读剩余上游流；retry=true 时缓冲流只用于重试失败后的原样报错。
 */
export async function prefetchAguiStart(response, { signal } = {}) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffered = ""
  let retry = false
  let stop = false
  let ended = false
  let readError = null
  const observer = createAguiEventReader({
    onEvent(payload) {
      const type = String(payload?.type ?? "")
      const produced = [TEXT_EVENT, TEXT_CHUNK_EVENT, REASONING_EVENT, REASONING_CHUNK_EVENT].includes(type)
        && typeof payload?.delta === "string" && payload.delta.length > 0
      if (produced || type === FINISH_EVENT) {
        stop = true
        return
      }
      if (type === ERROR_EVENT) {
        retry = isSafetyRevoke(payload)
        stop = true
      }
    },
    onMalformed() {
      stop = true
    },
    shouldStop: () => stop,
  })
  try {
    while (!stop) {
      if (signal?.aborted) throw abortError()
      const { value, done } = await reader.read()
      if (done) {
        ended = true
        break
      }
      const text = decoder.decode(value, { stream: true })
      buffered += text
      observer.push(text)
    }
  } catch (error) {
    readError = error
  }
  if (retry) {
    try {
      await reader.cancel()
    } catch {}
  }
  const stream = new ReadableStream({
    async pull(controller) {
      if (buffered) {
        const text = buffered
        buffered = ""
        controller.enqueue(encoder.encode(text))
        return
      }
      if (retry) {
        controller.close()
        return
      }
      if (readError) {
        const error = readError
        readError = null
        controller.error(error)
        return
      }
      if (ended) {
        const tail = decoder.decode()
        if (tail) controller.enqueue(encoder.encode(tail))
        controller.close()
        return
      }
      try {
        const { value, done } = await reader.read()
        if (done) {
          const tail = decoder.decode()
          ended = true
          if (tail) controller.enqueue(encoder.encode(tail))
          controller.close()
          return
        }
        const text = decoder.decode(value, { stream: true })
        if (text) controller.enqueue(encoder.encode(text))
      } catch (error) {
        controller.error(error)
      }
    },
    cancel() {
      try {
        return reader.cancel()
      } catch {}
    },
  })
  return {
    retry,
    response: new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers: new Headers(response.headers),
    }),
  }
}

export function abortError() {
  return upstreamError(499, ERROR_TEXT.cancelled, { code: "cancelled" })
}

export async function createSession({ token, signal, fetchImpl }) {
  const payload = await requestJson(ENDPOINTS.sessionCreate, { token, method: "POST", body: { state: {} }, signal, fetchImpl })
  const id = String(payload?.session?.id ?? "").trim()
  if (!id) throw upstreamError(502, ERROR_TEXT.sessionCreateFailed, { code: "session_missing" })
  return id
}

export async function openRun({ token, threadId, modelId, messages, signal, fetchImpl }) {
  const response = await requestStream(ENDPOINTS.chat, {
    token,
    signal,
    fetchImpl,
    body: {
      threadId,
      runId: `run-${randomUUID()}`,
      state: { model_id: modelId },
      messages,
      tools: [],
      context: [],
      forwardedProps: {},
    },
  })
  const contentType = String(response.headers.get("content-type") ?? "")
  if (response.ok && contentType.includes(EVENT_STREAM)) return response
  const raw = await response.text()
  if (!response.ok) throw errorFromHttpResponse(response, raw)
  const payload = parseJsonText(raw)
  if (payload) {
    if (isSuccessEnvelope(payload)) throw upstreamError(502, ERROR_TEXT.streamInterrupted, { code: "stream_missing" })
    throw failureFromPayload(payload, response.status)
  }
  const detail = sanitizeText(raw, 160)
  throw upstreamError(
    response.ok ? 502 : response.status,
    `${ERROR_TEXT.upstreamFailed}${detail ? `：${detail}` : ""}`,
    { code: "invalid_body" },
  )
}

export async function pumpEventStream({ response, signal, push, isDone }) {
  const textDecoder = new TextDecoder()
  const reader = response.body.getReader()
  try {
    while (!isDone()) {
      if (signal?.aborted) throw abortError()
      const { value, done } = await reader.read()
      if (done) break
      push(textDecoder.decode(value, { stream: true }))
    }
  } finally {
    try {
      await reader.cancel()
    } catch {}
  }
}

async function consumeRun({ response, signal, onText, onReasoning }) {
  const decoder = createAguiStreamDecoder({ onText, onReasoning })
  await pumpEventStream({ response, signal, push: (chunk) => decoder.push(chunk), isDone: () => decoder.done })
  const result = decoder.result()
  if (result.failure) throw result.failure
  if (!result.finished) throw upstreamError(502, ERROR_TEXT.streamInterrupted, { code: "stream_interrupted" })
  return result
}

const SESSION_AND_CHAT_ATTEMPTS = 2
const SESSION_CACHE_LIMIT = 64
const SESSION_CACHE = new Map()
const SESSION_INFLIGHT = new Set()

// 上游 5xx / 429 / 解析失败（invalid_body）/ 网络错误都当作可重试：
// 多半是复用了上游已失效的 threadId，或边缘节点抖动；换新会话重试即可。
function isRetryableUpstream(error) {
  const status = Number(error?.status) || 0
  const code = String(error?.code ?? "")
  return status === 501 || code === "invalid_body" || code === "network_error"
}
const HASH_OFFSET = 2166136261
const HASH_PRIME = 16777619

function hashText(value, seed = HASH_OFFSET) {
  let hash = seed
  const text = String(value ?? "")
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, HASH_PRIME) >>> 0
  }
  return hash
}

function messageHash(message) {
  return hashText(`${message.role}\u0000${message.content}`)
}

function prefixHashOf(messages, count) {
  let hash = HASH_OFFSET
  for (let index = 0; index < count; index += 1) {
    hash = hashText(`${messages[index].role}\u0000${messages[index].content}\u0000`, hash)
  }
  return hash
}

function conversationKeyOf(token, messages) {
  const first = messages[0] ?? { role: "", content: "" }
  const firstUser = messages.find((message) => message.role === "user") ?? first
  const seed = `${first.role}\u0000${String(first.content).slice(0, 200)}\u0000${String(firstUser.content).slice(0, 200)}`
  return `${token}\u0000${hashText(seed)}`
}

export function clearSessionCache() {
  SESSION_CACHE.clear()
  SESSION_INFLIGHT.clear()
}

function rememberSession(key, threadId, messages) {
  const record = {
    threadId,
    sentCount: messages.length,
    prefixHash: prefixHashOf(messages, messages.length),
    tail: messageHash(messages[messages.length - 1]),
  }
  SESSION_CACHE.delete(key)
  SESSION_CACHE.set(key, record)
  while (SESSION_CACHE.size > SESSION_CACHE_LIMIT) SESSION_CACHE.delete(SESSION_CACHE.keys().next().value)
}

function recallSession(key, messages) {
  const record = SESSION_CACHE.get(key)
  if (!record) return null
  if (messages.length <= record.sentCount) return null
  if (prefixHashOf(messages, record.sentCount) !== record.prefixHash) return null
  if (messageHash(messages[record.sentCount - 1]) !== record.tail) return null
  const start = messages[record.sentCount]?.role === "assistant" ? record.sentCount + 1 : record.sentCount
  if (messages.length <= start) return null
  if (messages[start]?.role !== "user") return null
  SESSION_CACHE.delete(key)
  SESSION_CACHE.set(key, record)
  return { threadId: record.threadId, start }
}

function claimReuse(key, messages) {
  if (SESSION_INFLIGHT.has(key)) return null
  const reused = recallSession(key, messages)
  if (!reused) return null
  SESSION_INFLIGHT.add(key)
  return reused
}

async function openRunWithSession({ token, modelId, messages, signal, fetchImpl }) {
  const key = conversationKeyOf(token, messages)
  const reused = claimReuse(key, messages)
  if (reused) {
    try {
      const response = await openRun({ token, threadId: reused.threadId, modelId, messages: messages.slice(reused.start), signal, fetchImpl })
      rememberSession(key, reused.threadId, messages)
      return { threadId: reused.threadId, response }
    } catch (error) {
      if (!error?.sessionMissing && !isRetryableUpstream(error)) throw error
      SESSION_CACHE.delete(key)
    } finally {
      SESSION_INFLIGHT.delete(key)
    }
  }
  let lastError
  for (let attempt = 0; attempt < SESSION_AND_CHAT_ATTEMPTS; attempt += 1) {
    let threadId
    try {
      threadId = await createSession({ token, signal, fetchImpl })
    } catch (error) {
      lastError = error
      if (!error?.gatewayTimeout && !isRetryableUpstream(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
      continue
    }
    try {
      const response = await openRun({ token, threadId, modelId, messages, signal, fetchImpl })
      rememberSession(key, threadId, messages)
      return { threadId, response }
    } catch (error) {
      lastError = error
      if (!error?.sessionMissing && !isRetryableUpstream(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)))
    }
  }
  throw lastError
}

function chunkFrame(id, model, delta, finishReason = null) {
  const payload = {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
  return `data: ${JSON.stringify(payload)}\n\n`
}

function errorFrame(error, model = "") {
  const rawStatus = Number(error?.status) || 502
  // 上游 501（invalid_body 等）重试后仍失败，按 503 回，提示稍后重试
  const status = rawStatus === 501 ? 503 : rawStatus
  const payload = {
    error: {
      message: sanitizeText(error?.message ?? error),
      type: rawStatus === 401 ? "authentication_error" : "upstream_error",
      code: error?.code ?? "",
      status,
      ...(model ? { model } : {}),
    },
  }
  return `data: ${JSON.stringify(payload)}\n\n`
}

export async function handleChatCompletion({ token, body, signal, fetchImpl = fetch, personaGuard = false, toolBridge = true } = {}) {
  if (!token) return responseForError(upstreamError(401, ERROR_TEXT.signInMissing, { signIn: "expired" }))
  const requestedModel = String(body?.model ?? "").trim()
  const model = publicIdOf(requestedModel) || DEFAULT_MODEL
  const upstreamModel = upstreamIdOf(model)
  const hasToolInput = (Array.isArray(body?.tools) && body.tools.length > 0)
    || (Array.isArray(body?.messages) && body.messages.some((message) =>
      message?.role === "tool" || (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0)))
  const bridgeActive = Boolean(toolBridge && hasToolInput)
  let messages
  try {
    messages = toUpstreamMessages(body?.messages, { tools: body?.tools, bridge: bridgeActive })
  } catch (error) {
    return responseForError(error, { model: upstreamModel })
  }
  if (!messages.length) return responseForError(upstreamError(400, ERROR_TEXT.emptyMessages, { code: "empty_messages" }), { model: upstreamModel })
  if (isAudioOnlyModel(requestedModel) || isAudioOnlyModel(model)) return responseForError(audioOnlyChatError(), { model: upstreamModel })

  // 人格抑制：非音乐请求里，问候/身份本地直答；输出再按句清洗掉音乐人格与歌词
  const guardActive = personaGuard && !bridgeActive && !isMusicRequest(body?.messages)
  if (guardActive) {
    const local = localAnswerFor(body?.messages)
    if (local) {
      const id = `chatcmpl-${randomUUID()}`
      if (body?.stream !== true) {
        return jsonResponse({
          id,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, message: { role: "assistant", content: local }, finish_reason: "stop" }],
        })
      }
      const payload = chunkFrame(id, model, { role: "assistant", content: local }) +
        chunkFrame(id, model, {}, "stop") + DONE_FRAME
      return new Response(payload, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
      })
    }
  }

  let opened
  try {
    opened = await openRunWithSession({ token, modelId: upstreamModel, messages, signal, fetchImpl })
  } catch (error) {
    return responseForError(error, { model: upstreamModel })
  }
  let prefetched
  try {
    prefetched = await prefetchAguiStart(opened.response, { signal })
  } catch (error) {
    return responseForError(error, { model: upstreamModel })
  }
  let response = prefetched.response
  if (prefetched.retry && !signal?.aborted) {
    try {
      const again = await openRun({ token, threadId: opened.threadId, modelId: upstreamModel, messages, signal, fetchImpl })
      const contentType = String(again.headers.get("content-type") ?? "")
      if (again.ok && contentType.includes(EVENT_STREAM)) {
        try {
          await response.body?.cancel()
        } catch {}
        response = again
      } else {
        try {
          await again.body?.cancel()
        } catch {}
      }
    } catch {}
  }

  if (body?.stream !== true) {
    try {
      const result = await consumeRun({ response, signal })
      let content = result.text
      let toolCalls = []
      if (bridgeActive) {
        const extracted = extractToolCalls(content)
        content = extracted.text
        toolCalls = extracted.toolCalls
      }
      if (guardActive) {
        const cleaned = sanitizePersonaText(content)
        // 整段被判成音乐内容时不再拦截，原样返回上游回复
        if (cleaned.trim()) content = cleaned
      }
      const message = { role: "assistant", content: toolCalls.length ? (content || null) : content }
      if (toolCalls.length) message.tool_calls = toolCalls
      return jsonResponse({
        id: `chatcmpl-${randomUUID()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message, finish_reason: toolCalls.length ? "tool_calls" : "stop" }],
      })
    } catch (error) {
      return responseForError(error, { model: upstreamModel })
    }
  }

  const completionId = `chatcmpl-${randomUUID()}`
  const encoder = new TextEncoder()
  const upstreamController = new AbortController()
  const forwardAbort = () => upstreamController.abort()
  if (signal) {
    if (signal.aborted) forwardAbort()
    else signal.addEventListener("abort", forwardAbort, { once: true })
  }

  const stream = new ReadableStream({
    async start(controller) {
      const sanitizer = guardActive ? createPersonaSanitizer() : null
      const push = (frame) => {
        try {
          controller.enqueue(encoder.encode(frame))
        } catch {}
      }
      const toolParser = bridgeActive
        ? createToolCallStreamParser({
            onText: (delta) => {
              if (delta) push(chunkFrame(completionId, model, { content: delta }))
            },
            onToolCall: (call) => push(chunkFrame(completionId, model, { tool_calls: [call] })),
          })
        : null
      push(chunkFrame(completionId, model, { role: "assistant" }))
      try {
        await consumeRun({
          response,
          signal: upstreamController.signal,
          onText: (delta) => {
            if (toolParser) {
              toolParser.push(delta)
              return
            }
            const out = sanitizer ? sanitizer.push(delta) : delta
            if (out) push(chunkFrame(completionId, model, { content: out }))
          },
          onReasoning: (delta) => push(chunkFrame(completionId, model, { reasoning_content: delta })),
        })
        if (toolParser) toolParser.flush()
        if (sanitizer) {
          const tail = sanitizer.finish()
          if (tail) push(chunkFrame(completionId, model, { content: tail }))
        }
        push(chunkFrame(completionId, model, {}, toolParser?.hasToolCalls ? "tool_calls" : "stop"))
        push(DONE_FRAME)
      } catch (error) {
        push(errorFrame(error, upstreamModel))
      } finally {
        signal?.removeEventListener("abort", forwardAbort)
        try {
          controller.close()
        } catch {}
      }
    },
    cancel() {
      upstreamController.abort()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  })
}

import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { clearSessionCache, createAguiEventReader, handleChatCompletion } from "../src/chat.mjs"
import {
  ANSWER_HEAD,
  CAPTURE_TEXT,
  captureAnswer,
  captureEvents,
  cutBeforeRunFinished,
  installFetch,
  jsonResponse,
  parseReasoningDeltas,
  sseResponse,
  streamedContentFrames,
  streamedErrors,
} from "./support.mjs"

let restoreFetch = () => {}

afterEach(() => {
  restoreFetch()
  restoreFetch = () => {}
  clearSessionCache()
})

function captureBody() {
  return { model: "ds-v4.1-flash-official", messages: [{ role: "user", content: "你好，请用一句话介绍你自己" }] }
}

function routeFetch(routes) {
  return async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    const match = routes.find(([suffix]) => path.endsWith(suffix))
    if (!match) throw new Error(`unexpected request ${path}`)
    return match[1](init)
  }
}

test("流式：把真实 SSE 转成 chat.completion.chunk", async () => {
  const requests = []
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      requests.push("session")
      return jsonResponse({ ok: true, session: { id: "thread-1" } })
    }],
    ["/api/agui/chat", (init) => {
      requests.push({ body: JSON.parse(String(init.body)), headers: init.headers })
      return sseResponse(CAPTURE_TEXT)
    }],
  ]))

  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /text\/event-stream/)

  const frames = streamedContentFrames(await response.text())
  assert.equal(frames.content, captureAnswer())
  assert.ok(frames.content.includes(ANSWER_HEAD))
  assert.equal(frames.chunks.length, captureEvents().filter((event) => event.type === "TEXT_MESSAGE_CONTENT").length)
  assert.equal(frames.finishReason, "stop")
  assert.equal(frames.sawDone, true)

  const chatRequest = requests.find((item) => typeof item === "object")
  assert.equal(chatRequest.headers["tme-header-token"], "fake-token")
  assert.equal(chatRequest.headers["x-musicbuddy-client-version"], "20261204T111152301Z")
  assert.equal(chatRequest.headers.origin, "https://www.musicbuddy.cn")
  assert.equal(chatRequest.body.threadId, "thread-1")
  assert.equal(chatRequest.body.state.model_id, "ds-v4.1-flash-official")
  assert.deepEqual(chatRequest.body.tools, [])
  assert.match(chatRequest.body.runId, /^run-/)
  assert.equal(requests.filter((item) => item === "session").length, 1)
})

test("流式：思考事件不进入正文", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => sseResponse(CAPTURE_TEXT)],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  const text = await response.text()
  const reasoningDeltas = parseReasoningDeltas(text)
  assert.deepEqual(reasoningDeltas, captureEvents().filter((event) => event.type === "REASONING_MESSAGE_CONTENT").map((event) => event.delta))
  assert.equal(streamedContentFrames(text).content.includes("User"), false)
})

test("非流式：返回完整 chat.completion", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => sseResponse(CAPTURE_TEXT)],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: false } })
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.object, "chat.completion")
  assert.equal(payload.choices[0].message.content, captureAnswer())
  assert.equal(payload.choices[0].message.role, "assistant")
  assert.equal(payload.choices[0].finish_reason, "stop")
  assert.equal(payload.model, "deepseek-v4.1-flash-1214")
})

test("stream 缺省时按非流式返回 JSON，不发 SSE", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => sseResponse(CAPTURE_TEXT)],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: captureBody() })
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /application\/json/)
  const text = await response.text()
  assert.equal(text.includes("data: "), false)
  const payload = JSON.parse(text)
  assert.equal(payload.object, "chat.completion")
  assert.equal(payload.choices[0].message.content, captureAnswer())
  assert.equal(payload.choices[0].finish_reason, "stop")
})

test("流式：缺少 RUN_FINISHED 必须失败", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => sseResponse(cutBeforeRunFinished())],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  const text = await response.text()
  const frames = streamedContentFrames(text)
  assert.equal(frames.finishReason, null)
  assert.equal(frames.sawDone, false)
  const errors = streamedErrors(text)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].status, 502)
  assert.match(errors[0].message, /中断/)
})

test("非流式：缺少 RUN_FINISHED 必须返回错误状态", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => sseResponse(cutBeforeRunFinished())],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: false } })
  assert.equal(response.status, 502)
  const payload = await response.json()
  assert.match(payload.error.message, /中断/)
})

test("unknown_session 重建会话后重试一次", async () => {
  let sessionCount = 0
  let chatCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessionCount += 1
      return jsonResponse({ ok: true, session: { id: `thread-${sessionCount}` } })
    }],
    ["/api/agui/chat", () => {
      chatCount += 1
      if (chatCount === 1) return jsonResponse({ ok: false, error: { type: "unknown_session", message: "会话不存在" } }, 404)
      return sseResponse(CAPTURE_TEXT)
    }],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  const frames = streamedContentFrames(await response.text())
  assert.equal(sessionCount, 2)
  assert.equal(chatCount, 2)
  assert.equal(frames.content, captureAnswer())
})

test("建会话遇到 090037 重试一次后继续", async () => {
  let sessionCount = 0
  let chatCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessionCount += 1
      if (sessionCount === 1) return jsonResponse({ code: "090037", message: "网关路由超时", success: false })
      return jsonResponse({ ok: true, session: { id: "thread-after-retry" } })
    }],
    ["/api/agui/chat", (init) => {
      chatCount += 1
      assert.equal(JSON.parse(String(init.body)).threadId, "thread-after-retry")
      return sseResponse(CAPTURE_TEXT)
    }],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  const frames = streamedContentFrames(await response.text())
  assert.equal(sessionCount, 2)
  assert.equal(chatCount, 1)
  assert.equal(frames.content, captureAnswer())
  assert.equal(frames.finishReason, "stop")
})

test("090037 重试后仍失败返回 503 且只重试一次", async () => {
  let sessionCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessionCount += 1
      return jsonResponse({ code: "090037", message: "网关路由超时", success: false })
    }],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 503)
  assert.equal(sessionCount, 2)
  const payload = await response.json()
  assert.match(payload.error.message, /网关路由超时/)
})

test("090037 与 unknown_session 共用同一重试预算，不出现第 3 次建会话", async () => {
  let sessionCount = 0
  let chatCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessionCount += 1
      if (sessionCount === 1) return jsonResponse({ code: "090037", message: "网关路由超时", success: false })
      return jsonResponse({ ok: true, session: { id: `thread-${sessionCount}` } })
    }],
    ["/api/agui/chat", () => {
      chatCount += 1
      return jsonResponse({ ok: false, error: { type: "unknown_session", message: "会话不存在" } }, 404)
    }],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 404)
  assert.equal(sessionCount, 2)
  assert.equal(chatCount, 1)
  const payload = await response.json()
  assert.match(payload.error.message, /会话不存在/)
})

test("预算用尽时按第 2 次失败的类型映射：第 2 次 chat 090037 返回 503", async () => {
  let sessionCount = 0
  let chatCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessionCount += 1
      return jsonResponse({ ok: true, session: { id: `thread-${sessionCount}` } })
    }],
    ["/api/agui/chat", () => {
      chatCount += 1
      if (chatCount === 1) return jsonResponse({ ok: false, error: { type: "unknown_session", message: "会话不存在" } }, 404)
      return jsonResponse({ code: "090037", message: "网关路由超时", success: false })
    }],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 503)
  assert.equal(sessionCount, 2)
  assert.equal(chatCount, 2)
  const payload = await response.json()
  assert.match(payload.error.message, /网关路由超时/)
})

test("chat 的 090037 不重试，第一次就返回 503", async () => {
  let sessionCount = 0
  let chatCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessionCount += 1
      return jsonResponse({ ok: true, session: { id: "thread-1" } })
    }],
    ["/api/agui/chat", () => {
      chatCount += 1
      return jsonResponse({ code: "090037", message: "网关路由超时", success: false })
    }],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 503)
  assert.equal(sessionCount, 1)
  assert.equal(chatCount, 1)
})

test("会话创建失败按状态码返回", async () => {
  let sessionCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessionCount += 1
      return jsonResponse({ code: "090001", message: "数据异常" })
    }],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 401)
  assert.equal(sessionCount, 1)
  assert.equal(response.headers.get("x-magpie-sign-in"), "expired")
  const payload = await response.json()
  assert.equal(payload.error.message, "数据异常（model_id=ds-v4.1-flash-official）")
})

test("积分不足转 402 且不标记登录失效", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => jsonResponse({ ok: false, error: { type: "insufficient", message: "积分不足，请充值" } }, 200)],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 402)
  assert.equal(response.headers.get("x-magpie-sign-in"), "kept")
  assert.equal((await response.json()).error.message, "积分不足，请充值（model_id=ds-v4.1-flash-official）")
})

test("上游 429 原样透传", async () => {
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => jsonResponse({ error: { message: "too many" } }, 429)],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  assert.equal(response.status, 429)
})

test("空消息直接 400", async () => {
  const response = await handleChatCompletion({ token: "fake-token", body: { model: "ds-v4.1-flash-official", messages: [{ role: "user", content: "   " }] } })
  assert.equal(response.status, 400)
})

test("非文本 part 返回 400，不静默丢弃附件", async () => {
  const response = await handleChatCompletion({
    token: "fake-token",
    body: {
      model: "ds-v4.1-flash-official",
      messages: [{ role: "user", content: [{ type: "text", text: "看看这张图" }, { type: "image", image: "https://example.invalid/a.png" }] }],
    },
  })
  assert.equal(response.status, 400)
  const payload = await response.json()
  assert.match(payload.error.message, /只支持文本/)
  assert.match(payload.error.message, /附件不会传给上游/)
  assert.equal(payload.error.code, "unsupported_content")
})

test("混发 CONTENT 与 CHUNK 时正文不重复", async () => {
  const stream = [
    `data: ${JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "甲" })}\n\n`,
    `data: ${JSON.stringify({ type: "TEXT_MESSAGE_CHUNK", messageId: "m1", delta: "甲" })}\n\n`,
    `data: ${JSON.stringify({ type: "TEXT_MESSAGE_CHUNK", messageId: "m2", delta: "乙" })}\n\n`,
    `data: ${JSON.stringify({ type: "TEXT_MESSAGE_CONTENT", messageId: "m2", delta: "乙" })}\n\n`,
    `data: ${JSON.stringify({ type: "TEXT_MESSAGE_CHUNK", messageId: "m3", delta: "丙" })}\n\n`,
    `data: ${JSON.stringify({ type: "RUN_FINISHED" })}\n\n`,
  ].join("")
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => sseResponse(stream)],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: false } })
  const payload = await response.json()
  assert.equal(payload.choices[0].message.content, "甲乙丙")
})

test("REASONING_MESSAGE_CHUNK 也进思考通道", async () => {
  const stream = [
    `data: ${JSON.stringify({ type: "REASONING_MESSAGE_CHUNK", messageId: "r1", delta: "想" })}\n\n`,
    `data: ${JSON.stringify({ type: "REASONING_MESSAGE_CONTENT", messageId: "r1", delta: "想" })}\n\n`,
    `data: ${JSON.stringify({ type: "RUN_FINISHED" })}\n\n`,
  ].join("")
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
    ["/api/agui/chat", () => sseResponse(stream)],
  ]))
  const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
  const text = await response.text()
  assert.deepEqual(parseReasoningDeltas(text), ["想"])
  assert.equal(streamedContentFrames(text).content, "")
})

function readEvents(chunks) {
  const events = []
  const reader = createAguiEventReader({ onEvent: (event) => events.push(event) })
  for (const chunk of chunks) reader.push(chunk)
  return events
}

test("SSE 1 字节切片 100 次与整块解析结果一致", () => {
  const whole = readEvents([CAPTURE_TEXT])
  const perByte = CAPTURE_TEXT.match(/[\s\S]/g)
  for (let round = 0; round < 100; round += 1) {
    assert.deepEqual(readEvents(perByte), whole, `第 ${round + 1} 轮`)
  }
  assert.ok(whole.length > 0)
})

test("SSE 解析耗时随块数近似线性：2 MB 单帧 1 KB 切片不比 4 KB 慢 8 倍", () => {
  const head = 'data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"m1","delta":"'
  const payload = "a".repeat(2 * 1024 * 1024)
  const text = `${head}${payload}"}\n\n`
  const slices = (size) => {
    const chunks = []
    for (let offset = 0; offset < text.length; offset += size) chunks.push(text.slice(offset, offset + size))
    return chunks
  }
  const measure = (chunks) => {
    const started = performance.now()
    readEvents(chunks)
    return performance.now() - started
  }
  const small = slices(1024)
  const large = slices(4096)
  measure(small)
  measure(large)
  const smallMs = Math.min(...[0, 1, 2].map(() => measure(small)))
  const largeMs = Math.min(...[0, 1, 2].map(() => measure(large)))
  assert.equal(readEvents(small).length, 1)
  assert.ok(smallMs < 150, `2 MB 单帧 1 KB 切片耗时 ${smallMs.toFixed(2)} ms`)
  assert.ok(smallMs <= largeMs * 8 + 5, `1 KB ${smallMs.toFixed(2)} ms vs 4 KB ${largeMs.toFixed(2)} ms`)
})

function conversation(messages) {
  return { model: "ds-v4.1-flash-official", messages }
}

function installConversationFetch() {
  const sessions = []
  const chats = []
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessions.push(sessions.length + 1)
      return jsonResponse({ ok: true, session: { id: `thread-${sessions.length}` } })
    }],
    ["/api/agui/chat", (init) => {
      chats.push(JSON.parse(String(init.body)))
      return sseResponse(CAPTURE_TEXT)
    }],
  ]))
  return { sessions, chats }
}

function turnOne() {
  return [{ role: "system", content: "宿主 system" }, { role: "user", content: "第一问" }]
}

test("同一对话两轮复用 threadId，第二轮只发增量", async () => {
  const { sessions, chats } = installConversationFetch()
  await handleChatCompletion({ token: "reuse-token", body: conversation(turnOne()) })
  await handleChatCompletion({
    token: "reuse-token",
    body: conversation([...turnOne(), { role: "assistant", content: "第一答" }, { role: "user", content: "第二问" }]),
  })
  assert.equal(sessions.length, 1)
  assert.equal(chats.length, 2)
  assert.equal(chats[0].threadId, "thread-1")
  assert.equal(chats[1].threadId, "thread-1")
  assert.equal(chats[0].messages.length, 2)
  assert.equal(chats[1].messages.length, 1)
  assert.equal(chats[1].messages[0].content, "第二问")
})

test("第二轮历史被改：新建会话并全量发送", async () => {
  const { sessions, chats } = installConversationFetch()
  await handleChatCompletion({ token: "edit-token", body: conversation(turnOne()) })
  await handleChatCompletion({
    token: "edit-token",
    body: conversation([{ role: "system", content: "宿主 system" }, { role: "user", content: "换成别的问题" }]),
  })
  assert.equal(sessions.length, 2)
  assert.equal(chats.length, 2)
  assert.equal(chats[1].threadId, "thread-2")
  assert.equal(chats[1].messages.length, 2)
  assert.equal(chats[1].messages[1].content, "换成别的问题")
})

test("unknown_session：清缓存、新建、全量、成功", async () => {
  const sessions = []
  const chats = []
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessions.push(sessions.length + 1)
      return jsonResponse({ ok: true, session: { id: `thread-${sessions.length}` } })
    }],
    ["/api/agui/chat", (init) => {
      const body = JSON.parse(String(init.body))
      chats.push(body)
      if (chats.length === 2) return jsonResponse({ ok: false, error: { type: "unknown_session", message: "会话不存在" } }, 404)
      return sseResponse(CAPTURE_TEXT)
    }],
  ]))
  await handleChatCompletion({ token: "stale-token", body: conversation(turnOne()) })
  const response = await handleChatCompletion({
    token: "stale-token",
    body: conversation([...turnOne(), { role: "assistant", content: "第一答" }, { role: "user", content: "第二问" }]),
  })
  assert.equal(response.status, 200)
  assert.equal(sessions.length, 2)
  assert.equal(chats.length, 3)
  assert.equal(chats[1].threadId, "thread-1")
  assert.equal(chats[1].messages.length, 1)
  assert.equal(chats[2].threadId, "thread-2")
  assert.equal(chats[2].messages.length, 4)
})

test("多账号同内容不串 threadId", async () => {
  const { sessions, chats } = installConversationFetch()
  await handleChatCompletion({ token: "account-a", body: conversation(turnOne()) })
  await handleChatCompletion({ token: "account-b", body: conversation(turnOne()) })
  assert.equal(sessions.length, 2)
  assert.equal(chats[0].threadId, "thread-1")
  assert.equal(chats[1].threadId, "thread-2")
})

test("会话缓存超过 64 条淘汰最旧", async () => {
  const { sessions, chats } = installConversationFetch()
  const oneTurn = (index) => conversation([{ role: "user", content: `问题 ${index}` }])
  for (let index = 0; index < 65; index += 1) {
    await handleChatCompletion({ token: "evict-token", body: oneTurn(index) })
  }
  assert.equal(sessions.length, 65)
  await handleChatCompletion({
    token: "evict-token",
    body: conversation([{ role: "user", content: "问题 0" }, { role: "assistant", content: "答" }, { role: "user", content: "追问" }]),
  })
  assert.equal(sessions.length, 66)
  assert.equal(chats[chats.length - 1].messages.length, 3)
})

test("并发同对话：第一路复用、第二路新建会话", async () => {
  const sessions = []
  const chats = []
  let releaseFirst
  const firstChatGate = new Promise((resolve) => {
    releaseFirst = resolve
  })
  let holdIncrement = true
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessions.push(1)
      return jsonResponse({ ok: true, session: { id: `thread-${sessions.length}` } })
    }],
    ["/api/agui/chat", async (init) => {
      const body = JSON.parse(String(init.body))
      chats.push(body)
      if (holdIncrement && body.messages.length === 1) {
        holdIncrement = false
        await firstChatGate
      }
      return sseResponse(CAPTURE_TEXT)
    }],
  ]))
  await handleChatCompletion({ token: "concurrent-token", body: conversation(turnOne()) })
  const turnTwo = conversation([...turnOne(), { role: "assistant", content: "第一答" }, { role: "user", content: "第二问" }])
  const first = handleChatCompletion({ token: "concurrent-token", body: turnTwo })
  await new Promise((resolve) => setImmediate(resolve))
  const second = handleChatCompletion({ token: "concurrent-token", body: turnTwo })
  await new Promise((resolve) => setImmediate(resolve))
  releaseFirst()
  await Promise.all([first, second])
  assert.equal(sessions.length, 2)
  assert.equal(chats.length, 3)
  assert.equal(chats[1].threadId, "thread-1")
  assert.equal(chats[1].messages.length, 1)
  assert.equal(chats[2].threadId, "thread-2")
  assert.equal(chats[2].messages.length, 4)
})

test("复用失败后释放 in-flight，下一轮仍复用同一 threadId", async () => {
  const sessions = []
  const chats = []
  let chatCount = 0
  restoreFetch = installFetch(routeFetch([
    ["/sessions/create", () => {
      sessions.push(1)
      return jsonResponse({ ok: true, session: { id: `thread-${sessions.length}` } })
    }],
    ["/api/agui/chat", (init) => {
      chatCount += 1
      chats.push(JSON.parse(String(init.body)))
      if (chatCount === 2) return jsonResponse({ error: { message: "too many" } }, 429)
      return sseResponse(CAPTURE_TEXT)
    }],
  ]))
  await handleChatCompletion({ token: "release-token", body: conversation(turnOne()) })
  const failed = await handleChatCompletion({
    token: "release-token",
    body: conversation([...turnOne(), { role: "assistant", content: "第一答" }, { role: "user", content: "第二问" }]),
  })
  assert.equal(failed.status, 429)
  const third = await handleChatCompletion({
    token: "release-token",
    body: conversation([
      ...turnOne(),
      { role: "assistant", content: "第一答" },
      { role: "user", content: "第二问" },
      { role: "assistant", content: "第二答" },
      { role: "user", content: "第三问" },
    ]),
  })
  assert.equal(third.status, 200)
  assert.equal(sessions.length, 1)
  assert.equal(chats[chats.length - 1].threadId, "thread-1")
  assert.equal(chats[chats.length - 1].messages.length, 3)
})

test("非 2xx 原状态、原正文、content-type 与 Retry-After 透传，401/402 头按证据", async () => {
  const cases = [
    { status: 401, body: "unauthorized", type: "text/plain", signIn: undefined },
    { status: 401, body: '{"code":"090001","message":"数据异常"}', type: "application/json", signIn: "expired" },
    { status: 402, body: '{"code":"PAY","message":"需要积分"}', type: "application/json", signIn: "kept" },
    { status: 403, body: '{"code":"090001","message":"数据异常"}', type: "application/json", signIn: undefined },
    { status: 404, body: '{"ok":false,"error":{"type":"unknown_session","message":"会话不存在"}}', type: "application/json", signIn: undefined },
    { status: 429, body: '{"message":"too many"}', type: "application/json", signIn: undefined, retryAfter: "9" },
    { status: 502, body: "<html>bad gateway</html>", type: "text/html", signIn: undefined },
  ]
  for (const item of cases) {
    restoreFetch = installFetch(routeFetch([
      ["/sessions/create", () => jsonResponse({ ok: true, session: { id: "thread-1" } })],
      ["/api/agui/chat", () => new Response(item.body, {
        status: item.status,
        headers: { "content-type": item.type, ...(item.retryAfter ? { "retry-after": item.retryAfter } : {}) },
      })],
    ]))
    const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
    assert.equal(response.status, item.status)
    const body = await response.text()
    if (item.type === "application/json") {
      const got = JSON.parse(body)
      const original = JSON.parse(item.body)
      assert.equal(got.error.model, "ds-v4.1-flash-official")
      assert.match(got.error.message, /model_id=ds-v4\.1-flash-official/)
      if (original.error) {
        assert.equal(got.error.type, original.error.type)
        assert.ok(got.error.message.startsWith(original.error.message))
      } else {
        assert.equal(got.code, original.code)
        assert.equal(got.message, original.message)
      }
    } else {
      assert.equal(body, item.body)
    }
    assert.equal(response.headers.get("content-type"), item.type)
    assert.equal(response.headers.get("x-magpie-sign-in"), item.signIn ?? null)
    assert.equal(response.headers.get("retry-after"), item.retryAfter ?? null)
    assert.equal(response.headers.get("x-magpie-error-model"), "ds-v4.1-flash-official")
  }
})

test("200 业务错误按语义转码并保留上游 message 原文", async () => {
  const cases = [
    { payload: { code: "010001", message: "请求参数不能为空" }, status: 400, signIn: undefined },
    { payload: { code: "100010", message: "数据异常" }, status: 401, signIn: "expired" },
    { payload: { code: "090037", message: "网关路由超时" }, status: 503, signIn: undefined },
  ]
  for (const item of cases) {
    restoreFetch = installFetch(routeFetch([
      ["/sessions/create", () => jsonResponse(item.payload)],
    ]))
    const response = await handleChatCompletion({ token: "fake-token", body: { ...captureBody(), stream: true } })
    assert.equal(response.status, item.status)
    assert.equal(response.headers.get("x-magpie-sign-in"), item.signIn ?? null)
    const payload = await response.json()
    assert.equal(payload.error.message, `${item.payload.message}（model_id=ds-v4.1-flash-official）`)
  }
})

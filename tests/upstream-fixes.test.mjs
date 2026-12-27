import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { clearSessionCache, handleChatCompletion } from "../src/chat.mjs"
import {
  MODEL_NAMES,
  PUBLIC_ID_BY_ALIAS,
  UPSTREAM_ID_BY_PUBLIC_ID,
  catalogFromModels,
  catalogPublicId,
  displayNameFor,
  idKey,
  publicIdOf,
  staticCatalog,
  upstreamIdOf,
} from "../src/models.mjs"
import { installFetch, jsonResponse, parseSseFrames, sseResponse, streamedErrors } from "./support.mjs"

let restoreFetch = () => {}

afterEach(() => {
  restoreFetch()
  restoreFetch = () => {}
  clearSessionCache()
})

function sse(events) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
}

function routed(onChat) {
  return installFetch(async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-fix" } })
    if (path.endsWith("/api/agui/chat")) return onChat(JSON.parse(String(init.body)))
    throw new Error(`unexpected request ${path}`)
  })
}

test("命名标准：公开 id、旧别名与上游 raw id 双向分离", () => {
  for (const [id, name] of Object.entries(MODEL_NAMES)) {
    assert.ok(!id.includes("/"), id)
    assert.ok(!/tokenhub-|-conversation/i.test(id), id)
    assert.ok(idKey(name).includes(idKey(id)), `${id} 显示名缺少 id 指纹: ${name}`)
    assert.ok(!/tokenhub-|-conversation/i.test(name), name)
  }
  for (const [publicId, rawId] of Object.entries(UPSTREAM_ID_BY_PUBLIC_ID)) {
    assert.equal(upstreamIdOf(publicId), rawId)
    assert.equal(publicIdOf(rawId), publicId)
    assert.equal(catalogPublicId(rawId), publicId)
  }
  for (const id of ["deepseek-v4.1-flash-1214", "kimi-k3.1-pro", "glm-5.3-flash"]) {
    assert.notEqual(id, UPSTREAM_ID_BY_PUBLIC_ID[id])
  }
  for (const [alias, publicId] of Object.entries(PUBLIC_ID_BY_ALIAS)) {
    assert.notEqual(alias, publicId)
    assert.equal(publicIdOf(alias), publicId)
    assert.equal(upstreamIdOf(alias), UPSTREAM_ID_BY_PUBLIC_ID[publicId])
  }
  for (const [id, model] of Object.entries(staticCatalog())) {
    if (model.capabilities.output.audio) continue
    assert.ok(MODEL_NAMES[id], `静态兜底 ${id} 缺少规范显示名`)
    assert.equal(model.api.id, UPSTREAM_ID_BY_PUBLIC_ID[id], id)
    assert.equal(model.limit.context, 1_000_000, id)
  }
  assert.equal(catalogPublicId("tokenhub-new-model-1-conversation"), "new-model-1")
  assert.equal(displayNameFor("new-model-1", "New Model 1"), "New Model 1")
  assert.equal(displayNameFor("new-model-1", "新模型"), "新模型 new-model-1")
})

test("命名标准：新模型 catalog 去渠道前后缀，并记住 raw id 供回落请求", () => {
  const rawId = "tokenhub-new-model-1-conversation"
  const catalog = catalogFromModels([{ id: rawId, label: "新模型", category: "text", costMultiplier: 0.5 }])
  assert.ok(catalog["new-model-1"])
  assert.equal(catalog["new-model-1"].name, "新模型 new-model-1")
  assert.equal(catalog["new-model-1"].api.id, rawId)
  assert.equal(upstreamIdOf("new-model-1"), rawId)
})

test("命名标准：公开 id、旧别名、raw id 发往上游都用 raw id，回显统一公开 id", async () => {
  const sent = []
  restoreFetch = routed((body) => {
    sent.push(body.state.model_id)
    return sseResponse(sse([{ type: "TEXT_MESSAGE_CONTENT", delta: "ok" }, { type: "RUN_FINISHED" }]))
  })
  const cases = [
    ["kimi-k3.1-pro", "kimi-k3.1-pro", "tokenhub-kimi-k3.1-pro"],
    ["tokenhub-glm-5.3-flash-conversation", "glm-5.3-flash", "tokenhub-glm-5.3-flash-conversation"],
    ["ds-v4.1-flash-official", "deepseek-v4.1-flash-1214", "ds-v4.1-flash-official"],
  ]
  for (const [requested, expectedPublic, expectedRaw] of cases) {
    clearSessionCache()
    const response = await handleChatCompletion({
      token: "fake-token",
      body: { model: requested, messages: [{ role: "user", content: "hi" }] },
    })
    assert.equal(response.status, 200)
    assert.equal(sent.at(-1), expectedRaw)
    assert.equal((await response.json()).model, expectedPublic)
  }
})

test("安全重试：零产出 safety_revoke 换新 run 同 thread 重试一次即恢复", async () => {
  const chatBodies = []
  restoreFetch = routed((body) => {
    chatBodies.push(body)
    if (chatBodies.length === 1) {
      return sseResponse(sse([
        { type: "RUN_STARTED" },
        { type: "RUN_ERROR", code: "safety_revoke", message: "当前内容生成异常，请调整后重新发起" },
      ]))
    }
    return sseResponse(sse([{ type: "TEXT_MESSAGE_CONTENT", delta: "恢复成功" }, { type: "RUN_FINISHED" }]))
  })
  const response = await handleChatCompletion({
    token: "fake-token",
    body: { model: "deepseek-v4.1-flash-1214", messages: [{ role: "user", content: "写一段代码" }] },
  })
  assert.equal(response.status, 200)
  assert.equal(chatBodies.length, 2)
  assert.notEqual(chatBodies[0].runId, chatBodies[1].runId)
  assert.equal(chatBodies[0].threadId, chatBodies[1].threadId)
  const payload = await response.json()
  assert.equal(payload.choices[0].message.content, "恢复成功")
  assert.equal(payload.choices[0].finish_reason, "stop")
  assert.equal(payload.model, "deepseek-v4.1-flash-1214")
})

test("安全重试：连续 safety_revoke 只重试一次，返回 400 audit_blocked 并带 raw model id", async () => {
  let chats = 0
  restoreFetch = routed(() => {
    chats += 1
    return sseResponse(sse([{ type: "RUN_ERROR", code: "safety_revoke", message: "当前内容生成异常，请调整后重新发起" }]))
  })
  const response = await handleChatCompletion({
    token: "fake-token",
    body: { model: "deepseek-v4.1-flash-1214", messages: [{ role: "user", content: "违规内容" }] },
  })
  assert.equal(chats, 2)
  assert.equal(response.status, 400)
  assert.equal(response.headers.get("x-magpie-error-model"), "ds-v4.1-flash-official")
  const payload = await response.json()
  assert.equal(payload.error.code, "audit_blocked")
  assert.equal(payload.error.model, "ds-v4.1-flash-official")
  assert.match(payload.error.message, /model_id=ds-v4\.1-flash-official/)
})

test("安全重试：流式连续 safety_revoke 只打两次上游，错误帧带 raw model id", async () => {
  let chats = 0
  restoreFetch = routed(() => {
    chats += 1
    return sseResponse(sse([{ type: "RUN_ERROR", code: "safety_revoke", message: "当前内容生成异常，请调整后重新发起" }]))
  })
  const response = await handleChatCompletion({
    token: "fake-token",
    body: { model: "deepseek-v4.1-flash-1214", stream: true, messages: [{ role: "user", content: "违规内容" }] },
  })
  const text = await response.text()
  assert.equal(response.status, 200)
  assert.equal(chats, 2)
  const errors = streamedErrors(text)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, "audit_blocked")
  assert.equal(errors[0].status, 400)
  assert.equal(errors[0].model, "ds-v4.1-flash-official")
  const done = parseSseFrames(text).includes("[DONE]")
  assert.equal(done, false)
})

test("安全重试：已经产出正文后的 safety_revoke 不重试", async () => {
  let chats = 0
  restoreFetch = routed(() => {
    chats += 1
    return sseResponse(sse([
      { type: "TEXT_MESSAGE_CONTENT", delta: "半句" },
      { type: "RUN_ERROR", code: "safety_revoke", message: "当前内容生成异常" },
    ]))
  })
  const response = await handleChatCompletion({
    token: "fake-token",
    body: { model: "glm-5.3", stream: true, messages: [{ role: "user", content: "继续写" }] },
  })
  const text = await response.text()
  assert.equal(chats, 1)
  assert.match(text, /半句/)
  const errors = streamedErrors(text)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, "audit_blocked")
  assert.equal(errors[0].model, "glm-5.3")
})

test("错误出口：上游非 2xx 带 raw model id 的头、字段与消息", async () => {
  const sent = []
  restoreFetch = routed((body) => {
    sent.push(body.state.model_id)
    return jsonResponse({ ok: false, error: { type: "invalid_request", message: "messages 参数不合法" } }, 400)
  })
  const response = await handleChatCompletion({
    token: "fake-token",
    body: { model: "deepseek-v4.1-flash-1214", messages: [{ role: "user", content: "hi" }] },
  })
  assert.equal(response.status, 400)
  assert.equal(sent[0], "ds-v4.1-flash-official")
  assert.equal(response.headers.get("x-magpie-error-model"), "ds-v4.1-flash-official")
  const payload = await response.json()
  assert.equal(payload.error.model, "ds-v4.1-flash-official")
  assert.match(payload.error.message, /model_id=ds-v4\.1-flash-official/)
})

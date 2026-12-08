import test from "node:test"
import assert from "node:assert/strict"
import { createAguiStreamDecoder } from "../src/chat.mjs"
import { handleChatCompletion } from "../src/chat.mjs"
import { installFetch, jsonResponse, sseResponse } from "./support.mjs"

const ALPHABET = ["a", "b", "7", "你", "好", "🎵", "\n", " ", '"', "{", "}", ":", "\\", "—", "。", "\t"]

function randomGenerator(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function frame(payload) {
  return `id: 0-0\ndata: ${JSON.stringify(payload)}\n\n`
}

function buildStream(random, { includeFinish }) {
  const deltaCount = Math.floor(random() * 14)
  const deltas = []
  for (let index = 0; index < deltaCount; index += 1) {
    const length = 1 + Math.floor(random() * 4)
    let delta = ""
    for (let position = 0; position < length; position += 1) {
      delta += ALPHABET[Math.floor(random() * ALPHABET.length)]
    }
    deltas.push(delta)
  }
  const parts = [frame({ type: "RUN_STARTED" }), frame({ type: "TEXT_MESSAGE_START", messageId: "m1" })]
  for (const delta of deltas) parts.push(frame({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta }))
  parts.push(frame({ type: "TEXT_MESSAGE_END", messageId: "m1" }))
  const finishFrame = frame({ type: "RUN_FINISHED" })
  if (includeFinish) parts.push(finishFrame)
  return { stream: parts.join(""), expected: deltas.join(""), deltas, finishFrame }
}

function decodeInRandomChunks(stream, random, { stopWhenDone = true } = {}) {
  const emitted = []
  const decoder = createAguiStreamDecoder({ onText: (delta) => emitted.push(delta) })
  let at = 0
  while (at < stream.length) {
    const size = 1 + Math.floor(random() * 37)
    decoder.push(stream.slice(at, at + size))
    at += size
    if (stopWhenDone && decoder.done) break
  }
  return { result: decoder.result(), emitted }
}

test("不变量①：输出是上游 TEXT_MESSAGE_CONTENT 拼接的前缀（600 例随机切块）", () => {
  const random = randomGenerator(20261208)
  for (let round = 0; round < 600; round += 1) {
    const includeFinish = random() < 0.5
    const { stream, expected, finishFrame } = buildStream(random, { includeFinish })
    const truncated = random() < 0.4
    const delivered = truncated ? stream.slice(0, Math.floor(random() * stream.length)) : stream
    const { result, emitted } = decodeInRandomChunks(delivered, random)
    assert.equal(expected.startsWith(result.text), true, `round ${round}: ${JSON.stringify(result.text)}`)
    assert.equal(emitted.join(""), result.text, `round ${round}: 重复或丢失事件`)
    assert.equal(result.text.length <= expected.length, true, `round ${round}`)
    const complete = delivered.includes(finishFrame)
    assert.equal(result.finished, complete, `round ${round}: finished 与 RUN_FINISHED 不一致`)
  }
})

test("不变量②：缺失 RUN_FINISHED 一律为失败（600 例）", () => {
  const random = randomGenerator(9167)
  for (let round = 0; round < 600; round += 1) {
    const { stream, finishFrame } = buildStream(random, { includeFinish: false })
    const delivered = random() < 0.5 ? stream.slice(0, Math.floor(random() * stream.length)) : stream
    const { result } = decodeInRandomChunks(delivered, random)
    assert.equal(delivered.includes(finishFrame), false, `round ${round}: 夹具不应含 RUN_FINISHED`)
    assert.equal(result.finished, false, `round ${round}: 缺失结束标记却标记成功`)
    assert.equal(result.failure, null, `round ${round}: 未收到结束标记不应产生解析错误`)
  }
})

test("不变量②：管线层面缺失 RUN_FINISHED 返回失败状态（25 例）", async () => {
  const random = randomGenerator(424242)
  for (let round = 0; round < 25; round += 1) {
    const { stream } = buildStream(random, { includeFinish: false })
    const restore = installFetch(async (url) => {
      const path = new URL(String(url)).pathname
      if (path.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: `thread-${round}` } })
      if (path.endsWith("/api/agui/chat")) return sseResponse(stream)
      throw new Error(`unexpected ${path}`)
    })
    try {
      const response = await handleChatCompletion({
        token: "fake-token",
        body: { model: "ds-v4.1-flash-official", stream: false, messages: [{ role: "user", content: "1" }] },
      })
      assert.equal(response.status, 502, `round ${round}`)
    } finally {
      restore()
    }
  }
})

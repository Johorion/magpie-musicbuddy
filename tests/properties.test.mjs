import test from "node:test"
import assert from "node:assert/strict"
import { createAguiStreamDecoder } from "../src/chat.mjs"
import { handleChatCompletion } from "../src/chat.mjs"
import { pointsWindows } from "../src/quota.mjs"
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

const POINTS_FIELD_POOL = [undefined, null, "", "abc", "1.2k", 0, 1, 240, 9911, "500", " 700 ", NaN, -5]

function randomField(random) {
  return POINTS_FIELD_POOL[Math.floor(random() * POINTS_FIELD_POOL.length)]
}

test("不变量③：额度窗口缺失不按 0、余额必带纯数字 balanceText、aside 不带数值（600 例）", () => {
  const random = randomGenerator(20261212)
  for (let round = 0; round < 600; round += 1) {
    const available = randomField(random)
    const frozen = randomField(random)
    const expiring = randomField(random)
    const windowDays = randomField(random)
    const windows = pointsWindows(
      { availablePoints: available, frozenPoints: frozen },
      { totalExpiringPoints: expiring, windowDays },
    )

    const names = windows.map((window) => window.name)
    assert.equal(new Set(names).size, names.length, `round ${round}: 窗口名重复 ${names.join(",")}`)

    const main = windows[0]
    const availableMissing = available === undefined || available === null || (typeof available === "string" && available.trim() === "")
    if (availableMissing) {
      assert.equal(main.balance, undefined, `round ${round}: 缺失的可用积分被按 0 处理`)
      assert.equal(main.balanceText, undefined, `round ${round}: 缺失余额不该有 balanceText`)
      assert.equal(main.display, "未提供额度数据", `round ${round}: ${main.display}`)
    }
    if (main.balance === undefined) {
      assert.equal(main.display, "未提供额度数据", `round ${round}: ${main.display}`)
    } else {
      assert.equal(Number.isFinite(main.balance), true, `round ${round}: balance 必须是有限数字`)
      assert.equal(main.balanceText, String(main.balance), `round ${round}: balanceText 必须与 balance 一致且不用千分位`)
      assert.match(main.balanceText, /^-?\d+(?:\.\d+)?$/, `round ${round}: balanceText=${main.balanceText}`)
      assert.equal(main.display, undefined, `round ${round}: 余额窗口不带 display`)
    }

    for (const window of windows) {
      if (window.aside !== true) continue
      assert.equal(window.balance, undefined, `round ${round}: aside 窗口带了 balance`)
      assert.equal(window.limit, undefined, `round ${round}: aside 窗口带了 limit`)
      assert.equal(window.amount, undefined, `round ${round}: aside 窗口带了 amount`)
      assert.equal(window.used, undefined, `round ${round}: aside 窗口带了 used`)
      assert.equal(typeof window.display, "string", `round ${round}: aside 窗口必须有 display`)
    }
  }
})

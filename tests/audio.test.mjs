import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { audioMime, generationOutcome, handleAudioSpeech } from "../src/audio.mjs"
import { MusicBuddyPlugin } from "../index.mjs"
import { installFetch, jsonResponse, sseResponse } from "./support.mjs"

const MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3c])
const AUDIO_MODEL = "mureka_9.5"

const QUOTE_VALUES = Object.freeze({
  gen_mode: "ADVANCED",
  song_name: "",
  model_provider: "TME_STANDARD",
  lyric_mode: "USER_INPUT",
  lyric_content: "（纯音乐，无歌词）",
  style_mode: "CUSTOM",
  style_custom_text: "极简主义古典，纯钢琴独奏",
  timbre_mode: "RANDOM",
  random_timbre_gender: "",
  timbre_id: 0,
  vocal_text: "",
  vocal_mode: "INSTRUMENTAL",
  vocal_gender: "",
  vocal_parts: {},
  _lyrics_source: "research",
  _billing_quote: { policy_version: "PRICE_RULE", billing_mode: "POINTS", point_cost: 300, billing_tool_code: "generate_song" },
})

const QUOTE_FIELDS = Object.freeze([
  { key: "gen_mode" },
  { key: "song_name" },
  { key: "lyric_mode" },
  { key: "lyric_content" },
  { key: "style_custom_text" },
  { key: "vocal_text" },
  { key: "timbre_mode" },
  { key: "vocal_gender" },
  { key: "timbre_id" },
])

const SUBMITTABLE_VALUES = Object.freeze({
  gen_mode: "ADVANCED",
  song_name: "",
  lyric_mode: "USER_INPUT",
  lyric_content: "（纯音乐，无歌词）",
  style_custom_text: "极简主义古典，纯钢琴独奏",
  vocal_text: "",
  timbre_mode: "RANDOM",
  vocal_gender: "",
  timbre_id: 0,
})

let restoreFetch = () => {}

afterEach(() => {
  restoreFetch()
  restoreFetch = () => {}
})

function frame(event) {
  return `data: ${JSON.stringify(event)}\n\n`
}

function sse(events) {
  return sseResponse(events.map(frame).join(""))
}

function quoteRun({ toolCallId = "call-gen", renderId = "render-1", values = QUOTE_VALUES } = {}) {
  return sse([
    { type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" },
    { type: "TOOL_CALL_START", toolCallId: "call-prep", toolCallName: "prepare_song_content" },
    { type: "TOOL_CALL_START", toolCallId, toolCallName: "generate_song", rawEvent: { confirmationPreparation: "song" } },
    {
      type: "CUSTOM",
      name: "render.generate_song",
      value: {
        render_id: renderId,
        schema_version: 1,
        props: {
          ok: true,
          pending_confirmation: {
            status: "pending_confirmation",
            action: "generate_song",
            requires_user_input: false,
            message: "本次需要 300 积分",
            values,
            fields: QUOTE_FIELDS,
          },
        },
      },
    },
    { type: "RUN_FINISHED", threadId: "thread-1", runId: "run-1" },
  ])
}

function textOnlyRun(text) {
  return sse([
    { type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" },
    { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: text },
    { type: "TEXT_MESSAGE_END", messageId: "m1" },
    { type: "RUN_FINISHED", threadId: "thread-1", runId: "run-1" },
  ])
}

function questionnaireRun() {
  return sse([
    { type: "RUN_STARTED", threadId: "thread-1", runId: "run-1" },
    { type: "TOOL_CALL_START", toolCallId: "call-ask", toolCallName: "ask_questionnaire" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "你想要哪种风格？" },
    { type: "RUN_FINISHED", threadId: "thread-1", runId: "run-1" },
  ])
}

function cardStateRun({ taskId = "task-1" } = {}) {
  return sse([
    { type: "RUN_STARTED", threadId: "thread-1", runId: "run-2" },
    { type: "CUSTOM", name: "render.musicbuddy_card_state", value: { card_type: "song_generation", task_id: taskId, state: {} } },
    { type: "RUN_FINISHED", threadId: "thread-1", runId: "run-2" },
  ])
}

function generatingTask() {
  return { ok: true, generation_task: { task_status: "RUNNING", songs: [{ song_id: "s1", song_status: "GENERATING" }] } }
}

function completedTask({ songUrl = "https://cdn.example/song.mp3" } = {}) {
  return {
    ok: true,
    generation_task: {
      task_status: "SUCCESS",
      songs: [{ song_id: "song-1", song_status: "SUCCESS", song_url: songUrl, stream_url: "https://cdn.example/stream.mp3", duration_seconds: 180.2 }],
    },
  }
}

async function speech(body = { model: AUDIO_MODEL, input: "一段轻快的钢琴旋律", voice: "alloy" }, options = {}) {  return handleAudioSpeech({ token: "fake-token", body: { ...body }, pollIntervalMs: 1, ...options })
}

test("正常出音频：报价确认、任务轮询、下载各一次", async () => {
  const chatCalls = []
  const polls = []
  const downloads = []
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      chatCalls.push(body)
      return body.messages.some((message) => message.role === "tool") ? cardStateRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) {
      polls.push(JSON.parse(String(init.body)))
      return jsonResponse(polls.length === 1 ? generatingTask() : completedTask())
    }
    if (target.startsWith("https://cdn.example/song.mp3")) {
      downloads.push(target)
      return new Response(MP3_BYTES, { status: 200, headers: { "content-type": "audio/mpeg" } })
    }
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "audio/mpeg")
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), MP3_BYTES)

  assert.equal(chatCalls.length, 2)
  assert.equal(chatCalls[0].messages[0].content, "一段轻快的钢琴旋律")
  assert.equal(chatCalls[0].state.model_id, AUDIO_MODEL)
  const confirmCalls = chatCalls.filter((call) => call.messages.some((message) => message.role === "tool"))
  assert.equal(confirmCalls.length, 1, "只确认一次")
  const confirmMessage = confirmCalls[0].messages[0]
  assert.equal(confirmMessage.toolCallId, "render-1")
  assert.deepEqual(JSON.parse(confirmMessage.content), { confirmed: true, values: SUBMITTABLE_VALUES })
  assert.equal(polls.length, 2)
  assert.deepEqual(polls[0], { task_id: "task-1", threadId: "thread-1", state: { model_id: AUDIO_MODEL } })
  assert.equal(downloads.length, 1, "只下载一次")
})

test("取消信号立刻中止轮询，不再下载", async () => {
  const controller = new AbortController()
  let polls = 0
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      return body.messages.some((message) => message.role === "tool") ? cardStateRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) {
      polls += 1
      if (polls === 2) controller.abort()
      return jsonResponse(generatingTask())
    }
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech({ model: AUDIO_MODEL, input: "钢琴" }, { signal: controller.signal })
  assert.equal(response.status, 499)
  assert.equal(polls, 2)
})

test("确认后上游 RUN_ERROR 返回 502 并带上游原话", async () => {
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      if (body.messages.some((message) => message.role === "tool")) {
        return sse([
          { type: "RUN_STARTED", threadId: "thread-1", runId: "run-2" },
          { type: "RUN_ERROR", message: "积分被冻结失败", code: "billing_failed" },
        ])
      }
      return quoteRun()
    }
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech()
  assert.equal(response.status, 502)
  const payload = await response.json()
  assert.match(payload.error.message, /积分被冻结失败/)
})

test("任务失败返回 502 并带上游失败原因", async () => {
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      return body.messages.some((message) => message.role === "tool") ? cardStateRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) {
      return jsonResponse({ ok: true, generation_task: { task_status: "FAILED", fail_reason: "版权校验未通过", songs: [] } })
    }
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech()
  assert.equal(response.status, 502)
  const payload = await response.json()
  assert.match(payload.error.message, /版权校验未通过/)
})

test("非音频模型直接 400，不发任何上游请求", async () => {
  let requests = 0
  restoreFetch = installFetch(async () => {
    requests += 1
    throw new Error("should not request")
  })
  const response = await speech({ model: "ds-v4.1-flash-official", input: "你好" })
  assert.equal(response.status, 400)
  const payload = await response.json()
  assert.equal(payload.error.code, "audio_model_required")
  assert.equal(requests, 0)
})

test("首轮只提问时追问一次并拿到报价", async () => {
  let chatCalls = 0
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      chatCalls += 1
      const body = JSON.parse(String(init.body))
      if (body.messages.some((message) => message.role === "tool")) return cardStateRun()
      return chatCalls === 1 ? questionnaireRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) return jsonResponse(completedTask())
    if (target.startsWith("https://cdn.example/song.mp3")) return new Response(MP3_BYTES, { status: 200 })
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech({ model: "tme-standard", input: "钢琴小品" })
  assert.equal(response.status, 200)
  assert.equal(chatCalls, 3)
})

test("没有报价时返回 502，消息带上游最后一条回复摘要", async () => {
  const contents = []
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      contents.push(JSON.parse(String(init.body)).messages[0].content)
      return textOnlyRun("我还需要更多信息才能开始创作")
    }
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech({ model: "mureka_8", input: "钢琴小品" })
  assert.equal(response.status, 502)
  const payload = await response.json()
  assert.equal(payload.error.code, "quote_missing")
  assert.match(payload.error.message, /我还需要更多信息才能开始创作/)
  assert.equal(contents.length, 3)
})

test("首轮纯文本、第 2 轮出报价：追问递进且每轮问句不同", async () => {
  const contents = []
  let chatCalls = 0
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      chatCalls += 1
      const body = JSON.parse(String(init.body))
      contents.push(body.messages[0].content)
      if (body.messages.some((message) => message.role === "tool")) return cardStateRun()
      return chatCalls === 1 ? textOnlyRun("你想做哪种风格的歌？") : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) return jsonResponse(completedTask())
    if (target.startsWith("https://cdn.example/song.mp3")) return new Response(MP3_BYTES, { status: 200 })
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech({ model: "mureka_8", input: "一段轻快的钢琴旋律" })
  assert.equal(response.status, 200)
  assert.equal(chatCalls, 3)
  assert.equal(contents[0], "一段轻快的钢琴旋律")
  assert.equal(contents[1], "先做一段完整的钢琴纯音乐，用默认配置，先把方案和费用给我看")
  assert.notEqual(contents[0], contents[1])
})

test("首轮直接出报价就不再追问", async () => {
  const contents = []
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      contents.push(body.messages[0].content)
      return body.messages.some((message) => message.role === "tool") ? cardStateRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) return jsonResponse(completedTask())
    if (target.startsWith("https://cdn.example/song.mp3")) return new Response(MP3_BYTES, { status: 200 })
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech({ model: "mureka_9.5", input: "一段轻快的钢琴旋律" })
  assert.equal(response.status, 200)
  assert.equal(contents.length, 2)
  assert.equal(contents[0], "一段轻快的钢琴旋律")
  assert.match(contents[1], /"confirmed":true/)
})

test("三轮仍无报价：第 2 轮换说法，第 3 轮点名 generate_song", async () => {
  const contents = []
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      contents.push(JSON.parse(String(init.body)).messages[0].content)
      return textOnlyRun("好的")
    }
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech({ model: "mureka_8", input: "随便来点音乐" })
  assert.equal(response.status, 502)
  const payload = await response.json()
  assert.match(payload.error.message, /好的/)
  assert.equal(contents.length, 3)
  assert.equal(contents[1], "先做一段完整的轻快纯音乐，用默认配置，先把方案和费用给我看")
  assert.equal(contents[2], "请直接调用 generate_song，把方案和费用确认卡给我")
  assert.notEqual(contents[1], contents[2])
})

test("直链失败时改走 audioContent", async () => {
  const seen = []
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    seen.push({ target, headers: init.headers ?? {} })
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      return body.messages.some((message) => message.role === "tool") ? cardStateRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) return jsonResponse(completedTask({ songUrl: "https://cdn.example/broken.mp3" }))
    if (target.startsWith("https://cdn.example/broken.mp3")) return jsonResponse({ error: { message: "forbidden" } }, 403)
    if (target.includes("/api/asset/audioContent")) return new Response(MP3_BYTES, { status: 200, headers: { "content-type": "audio/mpeg" } })
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech()
  assert.equal(response.status, 200)
  const fallback = seen.find((call) => call.target.includes("/api/asset/audioContent"))
  assert.ok(fallback)
  assert.match(fallback.target, /songId=song-1/)
  assert.equal(fallback.headers["tme-header-token"], "fake-token")
})

test("语音模型的 /v1/audio/speech 走插件 fetch", async () => {
  restoreFetch = installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      return body.messages.some((message) => message.role === "tool") ? cardStateRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) return jsonResponse(completedTask())
    if (target.startsWith("https://cdn.example/song.mp3")) return new Response(MP3_BYTES, { status: 200 })
    throw new Error(`unexpected request ${target}`)
  })
  const plugin = await MusicBuddyPlugin()
  const loader = await plugin.auth.loader(async () => ({ access: JSON.stringify({ token: "fake-token" }) }))
  const response = await loader.fetch("https://example.invalid/v1/audio/speech", {
    method: "POST",
    body: JSON.stringify({ model: AUDIO_MODEL, input: "钢琴", voice: "alloy" }),
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "audio/mpeg")
})

test("未知路径仍是 404", async () => {
  const plugin = await MusicBuddyPlugin()
  const loader = await plugin.auth.loader(async () => ({ access: JSON.stringify({ token: "fake-token" }) }))
  const response = await loader.fetch("https://example.invalid/v1/audio/transcriptions", { method: "POST", body: "{}" })
  assert.equal(response.status, 404)
})

test("没有 token 时 /v1/audio/speech 返回 401", async () => {
  const plugin = await MusicBuddyPlugin()
  const loader = await plugin.auth.loader(async () => ({ access: "" }))
  const response = await loader.fetch("https://example.invalid/v1/audio/speech", {
    method: "POST",
    body: JSON.stringify({ model: AUDIO_MODEL, input: "钢琴" }),
  })
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("x-magpie-sign-in"), "expired")
})

test("音频头识别", () => {
  assert.equal(audioMime(MP3_BYTES), "audio/mpeg")
  assert.equal(audioMime(new Uint8Array([0xff, 0xfb, 0x90, 0x64])), "audio/mpeg")
  assert.equal(audioMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0])), "audio/wav")
  assert.equal(audioMime(new Uint8Array([0x00, 0x01, 0x02, 0x03])), "")
})

test("任务判定：完成需 song_url，删除占位曲不算失败", () => {
  assert.equal(generationOutcome(generatingTask()).kind, "pending")
  assert.equal(generationOutcome(completedTask().generation_task).kind, "ready")
  const withoutUrl = { task_status: "SUCCESS", songs: [{ song_status: "SUCCESS" }] }
  assert.equal(generationOutcome(withoutUrl).kind, "pending")
  const placeholder = {
    task_status: "RUNNING",
    songs: [
      { song_id: "x_PLACEHOLDER_1", song_status: "GENERATING", is_deleted: true },
      { song_id: "song-1", song_status: "SUCCESS", song_url: "https://cdn.example/a.mp3" },
    ],
  }
  assert.equal(generationOutcome(placeholder).kind, "pending")
  const failed = { task_status: "SUCCESS", songs: [{ song_id: "s", song_status: "FAILED" }] }
  assert.equal(generationOutcome(failed).kind, "failed")
})

const STREAM_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 1, 2, 3, 4, 5, 6, 7, 8])

function routeAudioCase(handler) {
  return installFetch(async (url, init = {}) => {
    const target = String(url)
    if (target.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (target.endsWith("/api/agui/chat")) {
      const body = JSON.parse(String(init.body))
      return body.messages.some((message) => message.role === "tool") ? cardStateRun() : quoteRun()
    }
    if (target.endsWith("/api/agui/generation-status")) return jsonResponse(completedTask())
    return handler(target, init)
  })
}

test("音频按流转发：宿主先拿到头，上游剩余体稍后到达", async () => {
  let releaseRest
  const restGate = new Promise((resolve) => {
    releaseRest = resolve
  })
  const source = new ReadableStream({
    async start(controller) {
      controller.enqueue(STREAM_BYTES.slice(0, 14))
      await restGate
      controller.enqueue(STREAM_BYTES.slice(14))
      controller.close()
    },
  })
  restoreFetch = routeAudioCase(async (target) => {
    if (target.startsWith("https://cdn.example/song.mp3")) return new Response(source, { status: 200 })
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "audio/mpeg")

  const reader = response.body.getReader()
  const head = await reader.read()
  assert.equal(head.value.byteLength, 14)
  releaseRest()
  const rest = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    rest.push(...value)
  }
  assert.deepEqual([...head.value, ...rest], [...STREAM_BYTES])
})

test("音频流式转发：宿主取消时不读上游剩余", async () => {
  let upstreamCancelled = false
  const source = new ReadableStream({
    start(controller) {
      controller.enqueue(STREAM_BYTES.slice(0, 14))
    },
    cancel() {
      upstreamCancelled = true
    },
  })
  restoreFetch = routeAudioCase(async (target) => {
    if (target.startsWith("https://cdn.example/song.mp3")) return new Response(source, { status: 200 })
    throw new Error(`unexpected request ${target}`)
  })
  const response = await speech()
  assert.equal(response.status, 200)
  await response.body.cancel()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(upstreamCancelled, true)
})

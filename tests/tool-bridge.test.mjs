import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { clearSessionCache, handleChatCompletion } from "../src/chat.mjs"
import { buildToolBridgePrompt, createToolCallStreamParser, extractToolCalls } from "../src/tool-bridge.mjs"
import { installFetch, jsonResponse, parseSseFrames, sseResponse } from "./support.mjs"

let restoreFetch = () => {}

afterEach(() => {
  restoreFetch()
  restoreFetch = () => {}
  clearSessionCache()
})

function sse(events) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
}

function routeChat(onChat) {
  return installFetch(async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-tool" } })
    if (path.endsWith("/api/agui/chat")) return onChat(JSON.parse(String(init.body)))
    throw new Error(`unexpected request ${path}`)
  })
}

const WEATHER_TOOL = {
  type: "function",
  function: {
    name: "get_weather",
    description: "查天气",
    parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
  },
}

test("工具桥接：tools 写进第一条用户消息，上游 tools 保持为空", async () => {
  const sent = []
  restoreFetch = routeChat((body) => {
    sent.push(body)
    return sseResponse(sse([
      { type: "TEXT_MESSAGE_CONTENT", delta: "我来查一下" },
      { type: "TEXT_MESSAGE_CONTENT", delta: '\n<client_tool_call>{"name":"get_weather","arguments":{"city":"北京"}}</client_tool_call>' },
      { type: "RUN_FINISHED" },
    ]))
  })
  const response = await handleChatCompletion({
    token: "fake-token",
    body: {
      model: "deepseek-v4.1-flash-1214",
      messages: [{ role: "system", content: "你是助手" }, { role: "user", content: "北京天气怎么样" }],
      tools: [WEATHER_TOOL],
      stream: false,
    },
  })
  assert.equal(response.status, 200)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].tools, [])
  assert.equal(sent[0].state.model_id, "ds-v4.1-flash-official")
  const user = sent[0].messages.find((message) => message.role === "user")
  assert.ok(user.content.startsWith("<client_tools>"))
  assert.match(user.content, /get_weather/)
  assert.ok(user.content.includes("北京天气怎么样"))
  assert.equal(sent[0].messages.find((message) => message.role === "system").content, "你是助手")
  const payload = await response.json()
  const choice = payload.choices[0]
  assert.equal(payload.model, "deepseek-v4.1-flash-1214")
  assert.equal(choice.finish_reason, "tool_calls")
  assert.equal(choice.message.tool_calls.length, 1)
  assert.equal(choice.message.tool_calls[0].type, "function")
  assert.equal(choice.message.tool_calls[0].function.name, "get_weather")
  assert.deepEqual(JSON.parse(choice.message.tool_calls[0].function.arguments), { city: "北京" })
  assert.ok(!choice.message.content.includes("<client_tool_call>"))
  assert.match(choice.message.content, /我来查一下/)
})

test("工具桥接：工具历史改写成 client_tool_call 与 client_tool_result 文本", async () => {
  const sent = []
  restoreFetch = routeChat((body) => {
    sent.push(body)
    return sseResponse(sse([{ type: "TEXT_MESSAGE_CONTENT", delta: "完成" }, { type: "RUN_FINISHED" }]))
  })
  const response = await handleChatCompletion({
    token: "fake-token",
    body: {
      model: "glm-5.3",
      tools: [WEATHER_TOOL],
      messages: [
        { role: "user", content: "查北京天气" },
        { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"北京"}' } }] },
        { role: "tool", tool_call_id: "call_1", name: "get_weather", content: '{"temp":21}' },
      ],
    },
  })
  assert.equal(response.status, 200)
  const messages = sent[0].messages
  const assistant = messages.find((message) => message.role === "assistant")
  assert.ok(assistant.content.includes("<client_tool_call>"))
  assert.ok(assistant.content.includes("get_weather"))
  assert.ok(assistant.content.includes("北京"))
  const toolRow = messages.at(-1)
  assert.equal(toolRow.role, "user")
  assert.ok(toolRow.content.startsWith('<client_tool_result id="call_1" name="get_weather">'))
  assert.ok(toolRow.content.includes('{"temp":21}'))
  assert.deepEqual(sent[0].tools, [])
})

test("工具桥接：流式跨事件拼齐调用块并输出 tool_calls 增量", async () => {
  const block = '<client_tool_call>{"name":"get_weather","arguments":{"city":"北京"}}</client_tool_call>'
  const cut = block.indexOf("call>") + 2
  restoreFetch = routeChat(() => sseResponse(sse([
    { type: "TEXT_MESSAGE_CONTENT", delta: "好的" + block.slice(0, cut) },
    { type: "TEXT_MESSAGE_CONTENT", delta: block.slice(cut) },
    { type: "RUN_FINISHED" },
  ])))
  const response = await handleChatCompletion({
    token: "fake-token",
    body: {
      model: "glm-5.3",
      stream: true,
      tools: [WEATHER_TOOL],
      messages: [{ role: "user", content: "查北京天气" }],
    },
  })
  const frames = parseSseFrames(await response.text())
  assert.equal(frames.includes("[DONE]"), true)
  const payloads = frames.filter((frame) => frame !== "[DONE]").map((frame) => JSON.parse(frame))
  const texts = payloads.map((frame) => frame.choices?.[0]?.delta?.content).filter(Boolean).join("")
  assert.ok(texts.includes("好的"))
  assert.ok(!texts.includes("<client_tool_call>"))
  const toolDeltas = payloads.flatMap((frame) => frame.choices?.[0]?.delta?.tool_calls ?? [])
  assert.equal(toolDeltas.length, 1)
  assert.equal(toolDeltas[0].function.name, "get_weather")
  assert.deepEqual(JSON.parse(toolDeltas[0].function.arguments), { city: "北京" })
  assert.equal(payloads.at(-1).choices[0].finish_reason, "tool_calls")
})

test("工具桥接：解析器扣住半截标签，坏块原样吐回", () => {
  const texts = []
  const calls = []
  const parser = createToolCallStreamParser({ onText: (delta) => texts.push(delta), onToolCall: (call) => calls.push(call) })
  parser.push("前文 <client_tool_")
  assert.equal(texts.join(""), "前文 ")
  parser.push('call>{"name":"a","arguments":{}}</client_tool_call>后文')
  parser.flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].function.name, "a")
  assert.equal(texts.join(""), "前文 后文")
  const extracted = extractToolCalls('x <client_tool_call>not-json</client_tool_call> y')
  assert.equal(extracted.toolCalls.length, 0)
  assert.ok(extracted.text.includes("not-json"))
  assert.equal(buildToolBridgePrompt([]), "")
})

test("工具桥接：工具清单超出提示词预算时只保留放得下的工具", () => {
  const tools = Array.from({ length: 20 }, (_, index) => ({
    type: "function",
    function: { name: `tool_${index}`, description: "x".repeat(200), parameters: { type: "object", properties: {} } },
  }))
  const prompt = buildToolBridgePrompt(tools, { maxChars: 1200 })
  assert.ok(prompt.length <= 1200)
  assert.ok(prompt.includes("tool_0"))
  assert.ok(!prompt.includes("tool_19"))
  assert.ok(prompt.endsWith("</client_tools>"))
})

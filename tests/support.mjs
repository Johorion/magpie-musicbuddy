import { readFileSync } from "node:fs"

export const CAPTURE_TEXT = readFileSync(
  new URL("../docs/reverse/musicbuddy/captures/14-chat-sse-default-model.txt", import.meta.url),
  "utf8",
)

export const MODELS_CAPTURE = JSON.parse(
  readFileSync(new URL("../docs/reverse/musicbuddy/captures/13-models-authenticated.json", import.meta.url), "utf8")
    .split("\n")
    .slice(1)
    .join("\n"),
)

export const ANSWER_HEAD = "我是 MusicBuddy——腾讯音乐人的 AI 音乐创作助手"

export function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
}

export function sseResponse(text, status = 200) {
  return new Response(text, { status, headers: { "content-type": "text/event-stream" } })
}

export function installFetch(handler) {
  const original = globalThis.fetch
  globalThis.fetch = handler
  return () => {
    globalThis.fetch = original
  }
}

export function parseSseFrames(text) {
  return String(text ?? "")
    .split("\n\n")
    .map((frame) => frame.trim())
    .filter(Boolean)
    .map((frame) => (frame.startsWith("data: ") ? frame.slice(6) : frame))
}

export function captureEvents(text = CAPTURE_TEXT) {
  const events = []
  for (const frame of String(text).replace(/\r\n/g, "\n").split("\n\n")) {
    const line = frame.split("\n").find((item) => item.startsWith("data:"))
    if (!line) continue
    const payload = JSON.parse(line.slice(5).trim())
    events.push(payload)
  }
  return events
}

export function captureTextDeltas(text = CAPTURE_TEXT) {
  return captureEvents(text)
    .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => String(event.delta ?? ""))
}

export function captureAnswer(text = CAPTURE_TEXT) {
  return captureTextDeltas(text).join("")
}

export function cutBeforeRunFinished(text = CAPTURE_TEXT) {
  const at = text.indexOf('"type":"RUN_FINISHED"')
  const frameStart = text.lastIndexOf("\n\n", at)
  return text.slice(0, frameStart + 2)
}

export function streamedContentFrames(responseText) {
  const chunks = []
  let finishReason = null
  let sawDone = false
  for (const frame of parseSseFrames(responseText)) {
    if (frame === "[DONE]") {
      sawDone = true
      continue
    }
    const payload = JSON.parse(frame)
    if (payload.error) continue
    const choice = payload.choices?.[0] ?? {}
    if (typeof choice.delta?.content === "string") chunks.push(choice.delta.content)
    if (choice.finish_reason) finishReason = choice.finish_reason
  }
  return { chunks, content: chunks.join(""), finishReason, sawDone }
}

export function parseReasoningDeltas(responseText) {
  return parseSseFrames(responseText)
    .filter((frame) => frame !== "[DONE]")
    .map((frame) => JSON.parse(frame))
    .map((payload) => payload.choices?.[0]?.delta?.reasoning_content)
    .filter((delta) => typeof delta === "string")
}

export function streamedErrors(responseText) {
  return parseSseFrames(responseText)
    .filter((frame) => frame !== "[DONE]")
    .map((frame) => JSON.parse(frame))
    .filter((payload) => payload.error)
    .map((payload) => payload.error)
}

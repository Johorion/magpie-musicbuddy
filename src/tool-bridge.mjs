// 提示词工具桥接（默认开启）
//
// 上游只认平台自己的工具目录，客户端 tools 会被静默丢弃。
// 把工具清单写成 <client_tools> 文本放进第一条用户消息，模型按约定输出
//   <client_tool_call>{"name":"...","arguments":{...}}</client_tool_call>
// 这里把它解析回标准 OpenAI tool_calls；工具结果再包成 <client_tool_result>
// 作为 user 消息喂回模型。
import { randomUUID } from "node:crypto"

export const OPEN_TAG = "<client_tool_call>"
export const CLOSE_TAG = "</client_tool_call>"
const DEFAULT_PROMPT_BUDGET = 48_000

const emptySchema = () => ({ type: "object", properties: {} })

function contentText(content) {
  if (typeof content === "string") return content
  if (content == null) return ""
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === "string" ? p : (typeof p?.text === "string" ? p.text : "")))
      .filter(Boolean)
      .join("\n")
  }
  if (typeof content === "object" && typeof content.text === "string") return content.text
  return String(content)
}

const escapeAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")

/** OpenAI tools（裸函数或 {type:"function", function} 两种形状都认）→ 去重后的工具规格。 */
export function normalizeTools(tools) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(tools) ? tools : []) {
    const f = raw?.type === "function" && raw.function ? raw.function : raw
    const name = String(f?.name ?? "").trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push({
      name,
      ...(f?.description ? { description: String(f.description) } : {}),
      parameters: f?.parameters && typeof f.parameters === "object" ? f.parameters : emptySchema(),
    })
  }
  return out
}

/** 生成 <client_tools> 提示词；没有可用工具或首个工具已超出预算时返回空串。 */
export function buildToolBridgePrompt(tools, { maxChars = DEFAULT_PROMPT_BUDGET } = {}) {
  const specs = normalizeTools(tools)
  if (!specs.length) return ""
  const head = [
    "<client_tools>",
    "IMPORTANT: You have NO built-in tools in this chat. Do NOT emit native tool calls or function calls — the server does not know these tools and will answer TOOL_NOT_FOUND.",
    "External client tools can ONLY be invoked by writing plain assistant text in exactly this format:",
    '<client_tool_call>{"name":"<tool_name>","arguments":{...}}</client_tool_call>',
    "Write the <client_tool_call> block as ordinary text (not markdown code fences), then stop and wait for a <client_tool_result> message before continuing.",
    "Available tools:",
  ]
  const tail = "</client_tools>"
  const fixed = head.join("\n").length + tail.length + 2
  const selected = []
  let serialized = "[]"
  for (const spec of specs) {
    const next = JSON.stringify([...selected, spec])
    if (fixed + next.length > maxChars) break
    selected.push(spec)
    serialized = next
  }
  if (!selected.length) return ""
  return [...head, serialized, tail].join("\n")
}

function historyArgs(rawArgs) {
  if (rawArgs == null) return {}
  if (typeof rawArgs === "object") return rawArgs
  const s = String(rawArgs)
  try {
    const v = JSON.parse(s)
    return v && typeof v === "object" ? v : s
  } catch {
    return s
  }
}

/**
 * 把带工具的历史消息改写成上游认识的纯文本行：
 *   role=tool → user 行，内容是 <client_tool_result id name>结果</client_tool_result>
 *   assistant 带 tool_calls → assistant 行，正文后附 <client_tool_call> 块
 * 其它消息返回 null（走普通转换）。
 */
export function flattenBridgeMessage(m) {
  if (!m || typeof m !== "object") return null
  if (m.role === "tool") {
    const id = m.tool_call_id ? ` id="${escapeAttr(m.tool_call_id)}"` : ""
    const name = m.name ? ` name="${escapeAttr(m.name)}"` : ""
    return { role: "user", content: `<client_tool_result${id}${name}>${contentText(m.content) || "(空)"}</client_tool_result>` }
  }
  if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
    const base = contentText(m.content)
    const blocks = m.tool_calls
      .filter((c) => c?.function?.name)
      .map((c) => `${OPEN_TAG}${JSON.stringify({ name: String(c.function.name), arguments: historyArgs(c.function.arguments) })}${CLOSE_TAG}`)
    if (!blocks.length) return null
    return { role: "assistant", content: [base, ...blocks].filter(Boolean).join("\n") }
  }
  return null
}

function parseCallPayload(raw) {
  const payload = String(raw ?? "").trim()
  if (!payload) return null
  let obj
  try {
    obj = JSON.parse(payload)
  } catch {
    return null
  }
  const name = String(obj?.name ?? "").trim()
  if (!name) return null
  const args = obj.arguments ?? obj.input ?? {}
  const argStr = typeof args === "string" ? args : (() => { try { return JSON.stringify(args ?? {}) } catch { return "{}" } })()
  return {
    id: `call_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
    type: "function",
    function: { name, arguments: argStr },
  }
}

const stripFenceOnlyLines = (s) => s
  .split(/\r?\n/)
  .filter((l) => !/^\s*```[\w-]*\s*$/.test(l))
  .join("\n")
  .trim()

/** 非流式：从完整正文里抽出 <client_tool_call> 块 → { text, toolCalls }。 */
export function extractToolCalls(text) {
  const src = String(text ?? "")
  const calls = []
  let out = ""
  let i = 0
  while (i < src.length) {
    const open = src.indexOf(OPEN_TAG, i)
    if (open < 0) { out += src.slice(i); break }
    const close = src.indexOf(CLOSE_TAG, open + OPEN_TAG.length)
    if (close < 0) { out += src.slice(i); break }
    const inner = src.slice(open + OPEN_TAG.length, close)
    const call = parseCallPayload(inner)
    out += src.slice(i, open)
    if (call) calls.push(call)
    else out += src.slice(open, close + CLOSE_TAG.length)
    i = close + CLOSE_TAG.length
  }
  return { text: calls.length ? stripFenceOnlyLines(out) : out.trim(), toolCalls: calls }
}

/**
 * 流式解析器：边收边吐正文，遇到完整调用块就转成 tool_call 回调。
 * 标签可能被跨 chunk 切断：正文只保留「可能是开放标签前缀」的尾巴，其余立即吐出。
 */
export function createToolCallStreamParser({ onText = () => {}, onToolCall = () => {} } = {}) {
  let buf = ""
  let inTag = false
  let nextIndex = 0
  let count = 0
  let ended = false

  const emitText = (s) => { if (s) onText(s) }
  const drain = () => {
    while (true) {
      if (!inTag) {
        const open = buf.indexOf(OPEN_TAG)
        if (open >= 0) {
          emitText(buf.slice(0, open))
          buf = buf.slice(open + OPEN_TAG.length)
          inTag = true
          continue
        }
        let hold = 0
        for (let k = Math.min(buf.length, OPEN_TAG.length - 1); k > 0; k--) {
          if (OPEN_TAG.startsWith(buf.slice(buf.length - k))) { hold = k; break }
        }
        emitText(buf.slice(0, buf.length - hold))
        buf = buf.slice(buf.length - hold)
        return
      }
      const close = buf.indexOf(CLOSE_TAG)
      if (close < 0) return
      const inner = buf.slice(0, close)
      buf = buf.slice(close + CLOSE_TAG.length)
      inTag = false
      const call = parseCallPayload(inner)
      if (call) {
        count += 1
        onToolCall({ index: nextIndex++, ...call })
      } else {
        emitText(OPEN_TAG + inner + CLOSE_TAG)
      }
    }
  }

  return {
    push(delta) {
      if (ended) return
      buf += String(delta ?? "")
      drain()
    },
    flush() {
      if (ended) return
      ended = true
      if (inTag) emitText(OPEN_TAG + buf)
      else emitText(buf)
      buf = ""
      inTag = false
    },
    get hasToolCalls() { return count > 0 },
  }
}

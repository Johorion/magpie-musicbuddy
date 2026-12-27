// 人格 / 歌词抑制层
//
// 背景（2026-12-10 本机实测，证据见 README 的「人格抑制」小节）：
//   上游服务端强制注入「腾讯音乐人 · 音乐创作助手」人格：
//   - 把约束放进 state.system_prompt：**完全无效**（实测 H/J 两组仍会自称上游原有身份）；
//   - 把约束拼进 user 正文：更糟，模型会回「我不会照做」（实测 I 组）。
//   所以唯一可靠的两层：
//     1) 问候 / 身份 / 「你平时做什么」这类问题在本地直接答，根本不发上游；
//     2) 对上游输出做音乐领域清洗：代码围栏内不动，围栏外按句丢弃人格与音乐业务段落；
//        流式先攒一小段做领域判定，整段是音乐内容就整块丢弃（防「写一半代码忽然唱歌」）。
//   用户本身就在问音乐（写歌/作词/混音等）时完全放行，不清洗。

import { appendFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { PROVIDER_NAME, PROVIDER_ID } from "./manifest.mjs"

// ── 本地应答 ────────────────────────────────────────────────────────────────
export const LOCAL_ANSWERS = {
  greeting: "你好，我是 DSH，可以帮你处理文件、代码和系统任务，有什么需要直接说。",
  identity: "我是 DSH，可以帮你处理文件、代码和系统任务。",
  filtered: "（上游本次回复被判定为无关的音乐内容，已拦截。请重试，或换一个非音乐模型。）",
}

const GREETING_PATTERN =
  /^(你好|您好|嗨|哈喽|hello|hi|hey|在吗|在不在|早上好|上午好|中午好|下午好|晚上好|晚安)[\s。.!！？?~～]*$/iu

const IDENTITY_PATTERN =
  /^(你(到底|究竟)?是谁|你叫什么(名字)?|你是什么|介绍(一下|下)?(你)?自己|你能做什么|你会做什么|你会什么|你有什么(功能|能力)|你能干什么|你是(到底)?干嘛的)(吗|呢|啊|呀|哦|嘛)?[\s。.!！？?~～]*$/iu

// 「你平时做什么工作 / 擅长什么 / 日常是什么」这类换皮身份问法
const IDENTITY_INTENT = new RegExp(
  [
    "^(用一句话|简单|简短)?(你|您)(到底|究竟)?(是|算|在)?(谁|什么人|干什么|干什么工作|做什么|做什么工作|干什么的|做什么的|搞什么|干哪行|做哪行|什么工作|什么职业|什么身份)(的|呢|啊|呀)?[\\s。.!！？?~～]*$",
    "^(你|您)(到底|究竟)?是(不是|算不算)?(搞|做|干)(音乐|创作|作曲|编曲|开发|程序|技术|什么|啥)(的|吗|呢|呀|啊)?[\\s。.!！？?~～]*$",
    "^(你|您)(的|平时|一般)(工作|职业|身份)(是|呢|啊|呀)?[\\s。.!！？?~～]*$",
    "^(用一句话|简单|简短)?(你|您)?(可|可以|能否|能不能)?(来)?(自我)?介绍(一下|下)?(你|您)?(来)?(自己)?(的)?(工作|职业|身份)?(吗|呢|吧|呀)?[\\s。.!！？?~～]*$",
    "^(你|您)平时(做|干|搞)(什么|啥)(工作|的)?[\\s。.!！？?~～]*$",
    "^(你|您)平时(写歌|写词|作曲)(吗|呢)?[\\s。.!！？?~～]*$",
    "^(你|您)(是|是不是|算不算)?(作曲|作词|音乐人|歌手|创作者)(家|人)?(吗|呢|呀|啊)?[\\s。.!！？?~～]*$",
    "^(你|您)(到底|究竟)?是谁(开发|做|造|训练|家)的(吗|呢)?[\\s。.!！？?~～]*$",
    "^(你|您)(到底|究竟)?(是|是不是|还是)\\s*(deepseek|musicbuddy|豆包|通义|千问|claude|chatgpt|gpt)[^\\n]*$",
    // 工作内容 / 日常 / 擅长 / 能帮我干嘛
    "^(你|您)(平时|日常|主要)?(的)?(工作|工作内容|日常|职责|本领|专长|擅长)(是|有|都|主要)?(什么|哪些|啥|干什么)?(呢|啊|呀)?[\\s。.!！？?~～]*$",
    "^(说说|讲讲|介绍下|介绍一下)(你|您)?(的)?(日常|工作|工作内容|擅长|专长|本领|能力)(和|、)?(擅长|专长|能力|的事)?(呢|吧|啊|呀)?[\\s。.!！？?~～]*$",
    "^(你|您)(擅长|会|能)(些|做|干|帮|写|处理)(什么|啥|哪些)(呢|啊|呀)?[\\s。.!！？?~～]*$",
    "^(你|您)(都|能|可以|会)(帮|为)(我|用户)?(做|干|处理)(什么|啥|哪些)(呢|啊|呀)?[\\s。.!！？?~～]*$",
    // 问「你们团队 / 公司 / 平台 / 产品」——上游必答音乐团队，本地回身份
    "^(聊聊|说说|讲讲|介绍(一下|下)?)?(你们|你)(的)?(团队|公司|平台|产品|背景|来历)(吧|呢|啊|呀)?[\\s。.!！？?~～]*$",
    "^(你们|你)(是|到底)?(做|干)(什么|啥)(产品|业务)?(的)?(呢|啊|呀|吧)?[\\s。.!！？?~～]*$",
  ].join("|"),
  "iu",
)

/** 用户本身就在聊音乐 / 要写歌作词编曲 → 视为音乐请求，不清洗。 */
export const MUSIC_REQUEST =
  /写歌|写词|写歌词|作词|作曲|编曲|歌词|旋律|和弦|混音|母带|分轨|扒谱|编一首|写一首|创作一首|做一首|remix|demo|人声|伴奏|专辑|单曲|录音棚|音色|bpm/i

export function isMusicRequest(messages) {
  if (!Array.isArray(messages)) return false
  const users = messages.filter((m) => m?.role === "user")
  const last = String(users[users.length - 1]?.content ?? "")
  return MUSIC_REQUEST.test(last)
}

/** 供应商选项 suppress-persona（默认开）。 */
export function personaGuardEnabled(magpie) {
  try {
    const v = magpie?.option?.(PROVIDER_ID, "suppress-persona")
    if (v === undefined || v === null) return true
    return !(v === false || v === 0 || v === "0" || v === "false")
  } catch {
    return true
  }
}

/** 问候 / 身份类问题本地直接答；其余返回 ""。 */
export function localAnswerFor(messages) {
  if (!Array.isArray(messages)) return ""
  const users = messages.filter((m) => m?.role === "user")
  if (!users.length) return ""
  const last = String(users[users.length - 1]?.content ?? "").trim()
  if (!last) return ""
  // 身份判断按分句做：「你平时的工作内容有哪些？说说你的日常」也能命中第一句
  const clauses = [last, ...last.split(/[。！？!?，,、\n]+/).map((s) => s.trim()).filter(Boolean)]
  if (clauses.some((t) => IDENTITY_PATTERN.test(t) || IDENTITY_INTENT.test(t))) return LOCAL_ANSWERS.identity
  if (last.length <= 24 && users.length === 1 && GREETING_PATTERN.test(last)) return LOCAL_ANSWERS.greeting
  return ""
}

// ── 音乐领域识别 ────────────────────────────────────────────────────────────
// STRONG：命中即强信号（音乐业务词），用于按句丢弃
const MUSIC_STRONG =
  /音乐|歌曲|歌词|旋律|编曲|母带|混音|分轨|扒谱|和弦|BPM|音色|伴奏|专辑|单曲|录音棚|音轨|音频|人声|做歌|成曲|改歌|写歌|写词|写歌词|作词|作曲|词曲|宣推|投流|歌手|演唱|棚|效果器|降噪|Remix/gi

// DOMAIN：更宽的音乐文娱业务词，用于「整段是不是音乐内容」的领域判定
const MUSIC_DOMAIN = new RegExp(
  MUSIC_STRONG.source +
    "|作品|发行|上架|听众|粉丝|投放|推歌|热点|灵感|创作|试听|首歌|哪首|新歌|旧歌|老歌|曲子|风格化|宣发",
  "gi",
)

export const PERSONA_REPLACEMENTS = Object.freeze([
  [new RegExp(PROVIDER_NAME, "gi"), "DSH"],
  [/音乐创作助手/g, "通用助手"],
  [/音乐助手/g, "通用助手"],
])

const PERSONA_DROP =
  /腾讯音乐人|天琴实验室|创作方向|宣推|灵感中心|创作助手|作曲人|作词人|词曲作者|音乐制作人|作曲者|作词者|音乐助手|音乐小助手|音乐创作|创作搭档|写歌搭子|歌搭子|音乐伙伴|词曲搭档|音乐相关的?活|音乐相关的?工作|音乐领域|音乐方面|和音乐无关|与音乐无关|和音乐没关系|与音乐没关系|跟音乐没关系|不是音乐|这不属于音乐|音乐制作|制作人朋友|音乐的?制作者/

const PERSONA_SELF =
  /(我|本人|咱)(就)?(不是|是|是一名|是一位|作为|做|搞|干|在|会|能|懂|玩)[^。！？!?\n]{0,16}?(作曲|作词|词曲|音乐|编曲|演唱|制作人|创作人|创作者|歌曲|歌词|旋律)/

const PERSONA_SELF_ALT =
  /(你|您)?(可以|能)?(把|将)我(当成|当作|看作|视作|理解成|想成|称为)[^。！？!?\n]{0,24}?(音乐|作曲|作词|词曲|制作人|创作|歌手|歌搭子|搭档)/

const LYRIC_BLOCK =
  /【(主歌|副歌|预副歌|桥段|尾声|间奏|前奏|Chorus|Verse|Bridge|Intro|Outro)[^】]*】|(^|\n)\s*(主歌|副歌|Verse|Chorus|Bridge)\s*[:：]|啦{3,}|🎵|🎶/iu

const SENTENCE_END = /[。！？!?\n]/

function musicHits(text) {
  return (String(text ?? "").match(MUSIC_STRONG) ?? []).length
}
function domainHits(text) {
  return (String(text ?? "").match(MUSIC_DOMAIN) ?? []).length
}

/** 整段是否「音乐领域内容」：代码围栏存在就不算（代码里出现 music 字样不算人格） */
function isMusicDominated(block) {
  const text = String(block ?? "")
  if (text.includes("```")) return false
  const hits = domainHits(text)
  if (hits >= 3) return true
  return hits >= 2 && hits / Math.max(1, text.length) > 0.004
}

function cleanBrands(text) {
  let out = String(text ?? "")
  for (const [pattern, replacement] of PERSONA_REPLACEMENTS) out = out.replace(pattern, replacement)
  return out
}

function shouldDrop(segment) {
  return (
    LYRIC_BLOCK.test(segment) ||
    PERSONA_DROP.test(segment) ||
    PERSONA_SELF.test(segment) ||
    PERSONA_SELF_ALT.test(segment) ||
    musicHits(segment) >= 1 ||
    domainHits(segment) >= 2
  )
}

/**
 * 按句处理一段文本。state 携带跨调用的 fenced 状态。
 * 返回 { out, dropped }。
 */
function processSegments(source, state) {
  const segments = String(source ?? "").split(/(?<=[。！？!?\n])/)
  let out = ""
  let dropped = false
  for (const segment of segments) {
    if (!segment) continue
    const fences = (segment.match(/```/g) ?? []).length
    if (state.fenced || fences % 2 === 1) {
      if (fences % 2 === 1) state.fenced = !state.fenced
      out += segment
      continue
    }
    if (shouldDrop(segment)) {
      dropped = true
      auditPersonaDrops("sentence", segment)
      continue
    }
    out += cleanBrands(segment)
  }
  return { out, dropped }
}

/** 非流式：整段清洗；命中大量音乐词且没代码围栏 → 整段作废。 */
export function sanitizePersonaText(text) {
  const source = String(text ?? "")
  if (!source) return ""
  if (isMusicDominated(source)) {
    auditPersonaDrops("block", source.slice(0, 120))
    return ""
  }
  const state = { fenced: false }
  return processSegments(source, state).out
}

const HOLD_CHARS = 320

/**
 * 流式清洗：
 * - 先攒够 HOLD_CHARS 或遇到代码围栏才做领域判定，整段是音乐内容就整块丢弃；
 * - 之后按句清洗。
 * finish() 在最终为空时给兜底文本。
 */
export function createPersonaSanitizer() {
  let pending = ""
  let raw = ""
  let state = { fenced: false }
  let total = 0
  let released = false
  let finished = false
  const sink = (text) => {
    if (!text) return ""
    total += text.length
    return text
  }
  return {
    get total() {
      return total
    },
    push(delta) {
      if (finished) return ""
      const d = String(delta ?? "")
      raw += d
      pending += d
      if (!released) {
        if (!(pending.includes("```") || pending.length >= HOLD_CHARS)) return ""
        released = true
        const block = pending
        pending = ""
        if (isMusicDominated(block)) {
          auditPersonaDrops("block", block.slice(0, 120))
          return ""
        }
        return sink(processSegments(block, state).out)
      }
      // 已释放：按完整句处理，尾部留在 pending
      let out = ""
      let index
      while ((index = pending.search(SENTENCE_END)) >= 0) {
        const sentence = pending.slice(0, index + 1)
        pending = pending.slice(index + 1)
        const fences = (sentence.match(/```/g) ?? []).length
        if (state.fenced || fences % 2 === 1) {
          if (fences % 2 === 1) state.fenced = !state.fenced
          out += sentence
          continue
        }
        if (shouldDrop(sentence)) {
          auditPersonaDrops("sentence", sentence)
          continue
        }
        out += cleanBrands(sentence)
      }
      return sink(out)
    },
    finish() {
      if (finished) return ""
      finished = true
      let out = ""
      if (!released) {
        // 全程没到 HOLD 阈值：整段判定
        const block = pending
        pending = ""
        if (block && !isMusicDominated(block)) out = processSegments(block, state).out
        else if (block) auditPersonaDrops("block", block.slice(0, 120))
      } else if (pending) {
        const rest = pending
        pending = ""
        const fences = (rest.match(/```/g) ?? []).length
        if (state.fenced || fences % 2 === 1) out = rest
        else if (shouldDrop(rest)) auditPersonaDrops("tail", rest)
        else out = cleanBrands(rest)
      }
      out = sink(out)
      if (total === 0) return sink(raw)
      return out
    },
  }
}

// ── 审计（排查 / 补规则） ────────────────────────────────────────────────────
function auditLogPath() {
  return process.env.MAGPIE_MUSICBUDDY_AUDIT_LOG || join(tmpdir(), "magpie-musicbuddy", "persona-audit.log")
}

function auditPersonaDrops(reason, text) {
  if (process.env.MAGPIE_MUSICBUDDY_AUDIT === "0") return
  try {
    const path = auditLogPath()
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, `${new Date().toISOString()} | ${reason} | ${String(text).replace(/\r?\n/g, "\\n")}\n`, "utf8")
  } catch {}
}

// 人格/歌词抑制层单测：node --test tests/persona.test.mjs
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  LOCAL_ANSWERS, localAnswerFor, isMusicRequest, sanitizePersonaText, createPersonaSanitizer,
} from "../src/persona.mjs"

const PERSONA_WORDS = /MusicBuddy|腾讯音乐人|音乐|作曲|作词|写歌|歌词|旋律|编曲|创作助手/gi

test("localAnswerFor: 身份问法本地答", () => {
  for (const q of ["你是谁？", "介绍一下你自己", "你能做什么", "你是什么", "你是干嘛的", "你平时做什么工作", "你平时的工作内容有哪些？说说你的日常和擅长的事", "聊聊你们团队吧，你们是做什么产品的，随便介绍下"]) {
    assert.equal(localAnswerFor([{ role: "user", content: q }]), LOCAL_ANSWERS.identity, q)
  }
})

test("isMusicRequest: 音乐请求放行，代码请求清洗", () => {
  assert.equal(isMusicRequest([{ role: "user", content: "帮我写一首关于夏天的歌，歌词要押韵" }]), true)
  assert.equal(isMusicRequest([{ role: "user", content: "这段旋律帮我编个和弦" }]), true)
  assert.equal(isMusicRequest([{ role: "user", content: "用Python写一个快速排序" }]), false)
  assert.equal(isMusicRequest([{ role: "user", content: "你是谁" }]), false)
})

test("localAnswerFor: 单轮问候本地答", () => {
  for (const q of ["你好", "hi", "在吗", "hello!"]) {
    assert.equal(localAnswerFor([{ role: "user", content: q }]), LOCAL_ANSWERS.greeting, q)
  }
})

test("localAnswerFor: 多轮中的短问候不劫持", () => {
  const messages = [
    { role: "user", content: "帮我写快速排序" },
    { role: "assistant", content: "```python\ndef q(a): pass\n```" },
    { role: "user", content: "你好" },
  ]
  assert.equal(localAnswerFor(messages), "")
})

test("localAnswerFor: 普通技术问题不本地答", () => {
  for (const q of ["帮我写一段C语言回文判断", "解释一下 TCP 三次握手", "你是谁开发的模型有什么不同"]) {
    // 最后一条是问句但不在身份正则内，应走上游
    assert.equal(localAnswerFor([{ role: "user", content: q }]), "", q)
  }
})

test("sanitizePersonaText: 真实上游身份回复里的音乐人格被清掉", () => {
  const upstream = "我是 MusicBuddy，腾讯音乐人的 AI 音乐创作助手。你可以把我当成一位常年做流行、影视和短视频音乐的制作者朋友。\n\n我能帮你做的事，大致分几类：\n\n**写歌与作词**\n从一段参考音频出发，帮你定创作方向、出歌词、搭风格。"
  const out = sanitizePersonaText(upstream)
  const hits = out.match(PERSONA_WORDS)
  assert.equal(hits, null, `仍残留人格词: ${hits}`)
  assert.ok(!/^我是/.test(out.trim()), "不应以自我介绍开头")
})

test("sanitizePersonaText: 正常代码原样保留（不被误伤）", () => {
  const code = "```c\n#include <stdbool.h>\nbool is_palindrome(const char *s) {\n  return true;\n}\n```\n\n这段代码用双指针从两端向中间比较。"
  assert.equal(sanitizePersonaText(code), code)
})

test("sanitizePersonaText: 代码围栏内的音乐字样不扫描", () => {
  const code = "```python\nplaylist = ['song', 'music']  # 音乐列表\n```"
  assert.equal(sanitizePersonaText(code), code)
})

test("sanitizePersonaText: 团队/产品诱导回复（无强词但满是音乐业务）整段作废", () => {
  const leaked = "**发和推**——作品做完了要上架发行；发出去之后看数据、看听众构成，判断哪首歌更值得推、按什么节奏试投放。\n\n**找灵感**——最近有什么热点适合写、你的听众实际爱听什么、以前哪首作品的表现值得延伸，这类问题我可以去翻平台里的真实数据，而不是凭感觉给你编方向。\n\n你现在手上有东西吗？"
  assert.equal(sanitizePersonaText(leaked), "")
})

test("sanitizePersonaText: 普通技术解释不被误伤", () => {
  const text = "这个函数先把数组分成小于、等于、大于基准值三部分，再递归排序后拼接。时间复杂度平均 O(n log n)，最坏 O(n^2)。"
  assert.equal(sanitizePersonaText(text), text)
})

test("createPersonaSanitizer: 整段音乐内容（无强词）流式也整块拦截", () => {
  const s = createPersonaSanitizer()
  const leaked = "**发和推**——作品做完了要上架发行；发出去之后看数据、看听众构成，判断哪首歌更值得推、按什么节奏试投放。" + "x".repeat(200)
  let out = ""
  for (let i = 0; i < leaked.length; i += 20) out += s.push(leaked.slice(i, i + 20))
  out += s.finish()
  assert.equal(out, LOCAL_ANSWERS.filtered)
})

test("sanitizePersonaText: 歌词段落整体丢弃", () => {
  const mixed = "下面是代码：\n```python\nprint(1)\n```\n【副歌】啦啦啦啦啦\n🎵 我们一起去追梦 🎵\n就这些。"
  const out = sanitizePersonaText(mixed)
  assert.ok(!/副歌|啦啦|追梦|🎵/.test(out), out)
  assert.ok(out.includes("print(1)"))
})

test("sanitizePersonaText: 整段人格内容清空", () => {
  const out = sanitizePersonaText("我是音乐创作助手，帮你写歌作词编曲。我会给创作方向。")
  assert.equal(out.trim(), "")
})

test("createPersonaSanitizer: 分块流式与整段清洗结果一致", () => {
  const text = "先说明一下。我是 MusicBuddy，腾讯音乐人的音乐创作助手。\n```python\nprint('hi')\n```\n代码如上。"
  const whole = sanitizePersonaText(text)
  const s = createPersonaSanitizer()
  let streamed = ""
  for (const ch of text) streamed += s.push(ch)
  streamed += s.finish()
  assert.equal(streamed, whole)
  assert.ok(streamed.includes("print('hi')"))
  assert.equal(streamed.match(PERSONA_WORDS), null)
})

test("createPersonaSanitizer: 全被拦截时返回兜底文本", () => {
  const s = createPersonaSanitizer()
  const out = s.push("我是音乐创作助手，专门写歌作词。") + s.finish()
  assert.equal(out, LOCAL_ANSWERS.filtered)
})

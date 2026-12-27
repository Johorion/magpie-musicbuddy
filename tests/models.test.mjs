import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { MusicBuddyPlugin } from "../index.mjs"
import { handleChatCompletion } from "../src/chat.mjs"
import { PROVIDER_NAME } from "../src/manifest.mjs"
import { catalogFor, catalogFromModels, clearCatalogCache, markFellBack, staticCatalog } from "../src/models.mjs"
import { installFetch, jsonResponse, MODELS_CAPTURE } from "./support.mjs"

const FELLBACK_MARK = Symbol.for("magpie.fellBack")
const FELLBACK_REASON_MARK = Symbol.for("magpie.fellBackWhy")

let restoreFetch = () => {}

afterEach(() => {
  restoreFetch()
  restoreFetch = () => {}
  clearCatalogCache()
})

const AUDIO_MODEL_IDS = ["tme-standard", "mureka_9.5", "mureka_8"]

test("music 三个模型按仅输出音频声明，并保留上游真实 id", () => {
  const catalog = catalogFromModels(MODELS_CAPTURE.models)
  assert.deepEqual(new Set(Object.keys(catalog)), new Set([
    "deepseek-v4.1-flash-1214",
    "glm-5.3-flash",
    "glm-5.3",
    "kimi-k3.1-pro",
    "kimi-k2.8-preview",
    "mureka_8",
    "mureka_9.5",
    "tme-standard",
    "versea",
    "wenqu",
  ]))
  for (const id of AUDIO_MODEL_IDS) {
    const row = catalog[id]
    assert.ok(row, id)
    assert.deepEqual(row.modalities, { input: ["text"], output: ["audio"] }, id)
    assert.equal(row.capabilities.output.audio, true, id)
    assert.equal(row.capabilities.output.text, false, id)
    assert.equal(row.capabilities.input.text, true, id)
    assert.equal(row.capabilities.input.image, false, id)
    assert.equal(row.capabilities.reasoning, false, id)
    assert.equal(row.capabilities.toolcall, false, id)
    assert.equal(row.tool_call, false, id)
    assert.equal(row.reasoning, false, id)
    assert.equal(row.attachment, false, id)
    assert.equal(row.limit, undefined, `${id} 不是 token 模型，不写 limit`)
  }
  assert.equal(catalog["tme-standard"].name, "未音")
  assert.deepEqual(catalog["deepseek-v4.1-flash-1214"].modalities, { input: ["text"], output: ["text"] })
  assert.equal(catalog["deepseek-v4.1-flash-1214"].tool_call, true)
  assert.equal(catalog["deepseek-v4.1-flash-1214"].reasoning, true)
  assert.equal(catalog["tme-standard"].rate, 1)
  assert.equal(catalog["tme-standard"].tag, undefined)
  assert.equal(catalog["mureka_9.5"].name, "Mureka 9.5")
  assert.equal(catalog["mureka_8"].name, "Mureka 8")
  assert.equal(catalog["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
  assert.equal(catalog["deepseek-v4.1-flash-1214"].api.id, "ds-v4.1-flash-official")
  assert.equal(catalog["deepseek-v4.1-flash-1214"].limit.context, 1_000_000)
  assert.equal(catalog["deepseek-v4.1-flash-1214"].limit.output, 32_768)
  assert.equal(catalog["glm-5.3-flash"].api.id, "tokenhub-glm-5.3-flash-conversation")
  assert.equal(catalog["glm-5.3-flash"].name, "GLM-5.3 Flash glm-5.3-flash")
  assert.equal(catalog["kimi-k3.1-pro"].api.id, "tokenhub-kimi-k3.1-pro")
  assert.equal(catalog["kimi-k2.8-preview"].name, "Kimi K2.8 Preview kimi-k2.8-preview")
  for (const id of ["deepseek-v4.1-flash-1214", "glm-5.3-flash", "glm-5.3", "kimi-k3.1-pro", "kimi-k2.8-preview", "versea", "wenqu"]) {
    assert.equal(catalog[id].capabilities.toolcall, true, id)
    assert.equal(catalog[id].tool_call, true, id)
    assert.ok(catalog[id].name.toLowerCase().replace(/[^a-z0-9]/g, "").includes(id.toLowerCase().replace(/[^a-z0-9]/g, "")), id)
  }
  for (const id of ["mureka_9.5", "mureka_8"]) {
    assert.equal(catalog[id].rate, undefined, id)
    assert.equal(catalog[id].tag, "300 积分/首", id)
    assert.ok(catalog[id].tag.length <= 16, id)
  }
})

test("chat 请求只输出音频的模型时返回 400，不发给上游", async () => {
  let upstreamCalls = 0
  restoreFetch = installFetch(async () => {
    upstreamCalls += 1
    throw new Error("音频模型不应发到 AG-UI")
  })
  for (const id of AUDIO_MODEL_IDS) {
    const response = await handleChatCompletion({ token: "fake-token", body: { model: id, messages: [{ role: "user", content: "生成一首钢琴曲" }] } })
    assert.equal(response.status, 400, id)
    const payload = await response.json()
    assert.equal(payload.error.code, "audio_only_model", id)
    assert.match(payload.error.message, /只输出音频/, id)
    assert.match(payload.error.message, /请通过 \/v1\/audio\/speech 调用/, id)
  }
  assert.equal(upstreamCalls, 0)
})

test("availability 为 unavailable 的模型不进目录", () => {
  const catalog = catalogFromModels([
    { id: "keep-model", label: "可用", category: "text", costMultiplier: 0.5, availability: "available" },
    { id: "gone-model", label: "下线", category: "text", costMultiplier: 0.5, availability: "unavailable" },
    { id: "unknown-model", label: "未知", category: "text", costMultiplier: 0.5 },
  ])
  assert.deepEqual(Object.keys(catalog).sort(), ["keep-model", "unknown-model"])
})

test("没有任何模型同时写 rate 与 tag", () => {
  const catalog = catalogFromModels([
    { id: "rated", label: "有倍率", category: "text", costMultiplier: 1.2, tags: [{ text: "限时优惠" }] },
    { id: "unrated", label: "无倍率", category: "text", tags: [{ text: "能量计费" }] },
  ])
  assert.equal(catalog.rated.rate, 1.2)
  assert.equal(catalog.rated.tag, undefined)
  assert.equal(catalog.unrated.rate, undefined)
  assert.equal(catalog.unrated.tag, "能量计费")
})

test("没有 token 时拉目录抛 401 并标记登录失效", async () => {
  await assert.rejects(() => catalogFor({ token: "" }), (error) => {
    assert.equal(error.status, 401)
    assert.equal(error.signIn, "expired")
    return true
  })
})

test("远程失败时回退静态表并写具体原因", async () => {
  restoreFetch = installFetch(async () => jsonResponse({ code: "999999", message: "目录服务不可用" }, 500))
  const catalog = await catalogFor({ token: "fake-token" })
  assert.equal(Object.keys(catalog).length, 10)
  assert.deepEqual(Object.keys(catalog).sort(), Object.keys(staticCatalog()).sort())
  assert.equal(catalog[FELLBACK_MARK], true)
  const why = String(catalog[FELLBACK_REASON_MARK] ?? "")
  assert.ok(why.startsWith(PROVIDER_NAME), why)
  assert.match(why, /模型列表没有取到/)
  assert.match(why, /目录服务不可用/)
})

test("远程目录为空时回退静态表", async () => {
  restoreFetch = installFetch(async () => jsonResponse({ code: "0", models: [] }))
  const catalog = await catalogFor({ token: "fake-token" })
  assert.equal(catalog[FELLBACK_MARK], true)
  assert.match(String(catalog[FELLBACK_REASON_MARK]), /模型目录为空/)
})

test("markFellBack 写入两个宿主标记", () => {
  const catalog = markFellBack({}, "原因")
  assert.equal(catalog[FELLBACK_MARK], true)
  assert.equal(catalog[FELLBACK_REASON_MARK], "原因")
})

test("provider.models 无 token 时把 401 抛给宿主", async () => {
  const plugin = await MusicBuddyPlugin()
  await assert.rejects(() => plugin.provider.models({}, { auth: { access: "" } }), (error) => {
    assert.equal(error.status, 401)
    assert.equal(error.signIn, "expired")
    return true
  })
})

test("provider.models 远程失败时返回带标记的 10 条静态表", async () => {
  restoreFetch = installFetch(async () => jsonResponse({ code: "999999", message: "目录服务异常" }, 500))
  const plugin = await MusicBuddyPlugin()
  const catalog = await plugin.provider.models({}, { auth: { access: JSON.stringify({ token: "fake-token" }) } })
  assert.equal(Object.keys(catalog).length, 10)
  assert.equal(catalog[FELLBACK_MARK], true)
  assert.match(String(catalog[FELLBACK_REASON_MARK]), /目录服务异常/)
})

test("模型目录缓存：60 秒内两次调用只请求一次", async () => {
  let calls = 0
  restoreFetch = installFetch(async () => {
    calls += 1
    return jsonResponse(MODELS_CAPTURE)
  })
  const first = await catalogFor({ token: "cache-token" })
  const second = await catalogFor({ token: "cache-token" })
  assert.equal(calls, 1)
  assert.equal(Object.keys(second).length, Object.keys(first).length)
})

test("模型目录缓存：不同 token 各请求一次", async () => {
  let calls = 0
  restoreFetch = installFetch(async () => {
    calls += 1
    return jsonResponse(MODELS_CAPTURE)
  })
  await catalogFor({ token: "cache-token-a" })
  await catalogFor({ token: "cache-token-b" })
  assert.equal(calls, 2)
})

test("模型目录缓存：拉取失败不缓存，下次仍发请求", async () => {
  let calls = 0
  restoreFetch = installFetch(async () => {
    calls += 1
    return jsonResponse({ code: "999999", message: "目录服务异常" }, 500)
  })
  const first = await catalogFor({ token: "cache-token-failed" })
  const second = await catalogFor({ token: "cache-token-failed" })
  assert.equal(first[FELLBACK_MARK], true)
  assert.equal(second[FELLBACK_MARK], true)
  assert.equal(calls, 2)
})

test("provider.models 命中缓存不再打上游", async () => {
  let calls = 0
  restoreFetch = installFetch(async () => {
    calls += 1
    return jsonResponse(MODELS_CAPTURE)
  })
  const plugin = await MusicBuddyPlugin()
  const auth = async () => ({ access: JSON.stringify({ token: "models-cache-token" }) })
  await plugin.provider.models({}, { auth: await auth() })
  await plugin.provider.models({}, { auth: await auth() })
  assert.equal(calls, 1)
})

test("模型目录缓存超过 16 个 token 淘汰最旧", async () => {
  let calls = 0
  restoreFetch = installFetch(async () => {
    calls += 1
    return jsonResponse(MODELS_CAPTURE)
  })
  for (let index = 0; index < 17; index += 1) await catalogFor({ token: `catalog-${index}` })
  assert.equal(calls, 17)
  await catalogFor({ token: "catalog-16" })
  assert.equal(calls, 17)
  await catalogFor({ token: "catalog-0" })
  assert.equal(calls, 18)
})

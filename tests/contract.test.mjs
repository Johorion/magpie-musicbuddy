import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { MusicBuddyPlugin } from "../index.mjs"
import { MODEL_NAMES, catalogFromModels, staticCatalog } from "../src/models.mjs"
import { clearDailyLoginCache, clearInviteSummaryCache } from "../src/quota.mjs"
import { installFetch, jsonResponse, MODELS_CAPTURE } from "./support.mjs"

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const provider = manifest.magpie.providers[Object.keys(manifest.magpie.providers)[0]]
const BROWSER_NAME_PATTERN = /chrome|chromium|edge|firefox|safari|opera|brave|vivaldi|quark|夸克|360|搜狗|uc浏览器|qq浏览器/i

async function loadedConfig() {
  const plugin = await MusicBuddyPlugin()
  const cfg = {}
  await plugin.config(cfg)
  return cfg.provider.musicbuddy
}

async function fakeLoader(handler) {
  const restore = installFetch(handler)
  const plugin = await MusicBuddyPlugin()
  const loader = await plugin.auth.loader(async () => ({ access: JSON.stringify({ token: "fake-token", accountId: "5491211" }) }))
  return { loader, restore }
}

test("清单字段齐全", () => {
  assert.ok(provider.id && provider.website && provider.subscription && provider.systemPrompt)
  assert.equal(provider.id, "musicbuddy")
  assert.ok(provider.website.startsWith("https://"))
  assert.equal(provider.loginUrl, "https://www.musicbuddy.cn/app")
  assert.ok(provider.icon.startsWith("data:image/"))
  assert.ok(manifest.magpie.icon.startsWith("data:image/"))
  assert.ok(manifest.magpie.icon.length <= 1_048_576)
  assert.equal(manifest.type, "module")
  assert.equal(manifest.version, "0.4.0")
  assert.equal(manifest.magpie.name, "MusicBuddy")
  assert.equal(provider.name, "MusicBuddy")
  assert.deepEqual(provider.subscription.plans, ["免费版"])
})

test("清单写明并发，首行留空且标注未核实", () => {
  assert.equal(manifest.magpie.maxConcurrency, 8)
  assert.equal(provider.maxConcurrency, 8)
  assert.equal(provider.systemPrompt.firstLine, "")
  assert.match(provider.systemPrompt.source, /未核实/)
})

test("config 写入官网与模型目录", async () => {
  const configured = await loadedConfig()
  assert.equal(configured.website, provider.website)
  assert.equal(configured.api, provider.api)
  assert.equal(configured.npm, "@ai-sdk/openai-compatible")
  assert.equal(configured.maxConcurrency, undefined)
  const rows = Object.values(configured.models)
  assert.equal(rows.length, 10)
  assert.equal(configured.models.versea.name, MODEL_NAMES.versea)
  assert.equal(configured.models.wenqu.name, MODEL_NAMES.wenqu)
  assert.equal(configured.models.versea.rate, 0.1)
  assert.equal(configured.models.wenqu.rate, 0.1)
  assert.equal(configured.models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
  for (const row of rows) {
    assert.equal(row.api.npm, "@ai-sdk/openai-compatible")
    assert.equal(row.api.url, provider.api)
    assert.equal(row.free, undefined, row.id)
    if (row.capabilities.output.audio === true) {
      assert.equal(row.capabilities.toolcall, false, row.id)
      assert.equal(row.tool_call, false, row.id)
      assert.equal(row.limit, undefined, `${row.id} 语音模型不写 limit`)
      assert.equal(row.capabilities.output.text, false, row.id)
      assert.ok(row.rate > 0 || typeof row.tag === "string", row.id)
      continue
    }
    assert.equal(row.capabilities.toolcall, true, row.id)
    assert.equal(row.tool_call, true, row.id)
    assert.equal(row.limit.context, 1_000_000, row.id)
    assert.equal(row.api.id, row.id === "deepseek-v4.1-flash-1214" ? "ds-v4.1-flash-official"
      : row.id === "glm-5.3-flash" ? "tokenhub-glm-5.3-flash-conversation"
        : row.id === "kimi-k3.1-pro" ? "tokenhub-kimi-k3.1-pro" : row.id, row.id)
    assert.ok(row.limit.context > 0, row.id)
    assert.ok(row.limit.output > 0, row.id)
    assert.ok(row.rate > 0, row.id)
    assert.equal(row.tag, undefined, `${row.id} 有倍率就不再写 tag`)
  }
})

test("auth 形状与清单一致", async () => {
  const plugin = await MusicBuddyPlugin()
  assert.equal(plugin.auth.provider, provider.id)
  assert.equal(plugin.auth.keepAlive, false)
  assert.equal(plugin.auth.maxConcurrency, 8)
  assert.equal(await plugin.auth.refresh({}), undefined)
  assert.equal(plugin.provider.id, provider.id)
})

test("登录只有一个中性的浏览器登录", async () => {
  const plugin = await MusicBuddyPlugin()
  const methods = plugin.auth.methods
  assert.equal(methods.length, 1)
  for (const method of methods) assert.equal(BROWSER_NAME_PATTERN.test(method.label), false, method.label)
  assert.equal(methods[0].label, "浏览器登录")
  assert.equal(methods[0].type, "oauth")
})

test("邀请活动选项与内置邀请码来自清单", async () => {
  const plugin = await MusicBuddyPlugin()
  const options = plugin.auth.options
  assert.equal(options.length, 2)
  const invite = options.find((option) => option.key === "invite")
  assert.equal(invite.label, "邀请活动")
  assert.equal(invite.default, true)
  assert.match(invite.description, /内置邀请码/)
  const persona = options.find((option) => option.key === "suppress-persona")
  assert.equal(persona.default, true)
  assert.match(persona.label, /人格/)
  assert.equal(provider.inviteCode, "7WGAX9")
  assert.equal(provider.inviteCampaignKey, "musicbuddy-msl")
})

test("作词与作歌模型分类列入，重复 id 保留 text 条目", () => {
  const catalog = catalogFromModels(MODELS_CAPTURE.models)
  assert.equal(Object.keys(catalog).length, 10)
  assert.equal(catalog.versea.name, MODEL_NAMES.versea)
  assert.equal(catalog.wenqu.name, MODEL_NAMES.wenqu)
  assert.equal(catalog.versea.rate, 0.1)
  assert.equal(catalog.wenqu.rate, 0.1)
  assert.equal(catalog["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214")
  assert.equal(catalog["deepseek-v4.1-flash-1214"].rate, 0.1)
  assert.equal(catalog["deepseek-v4.1-flash-1214"].api.id, "ds-v4.1-flash-official")
  assert.equal(catalog["tme-standard"].name, "未音")
  assert.deepEqual(catalog["tme-standard"].modalities, { input: ["text"], output: ["audio"] })
  for (const row of Object.values(catalog)) {
    if (row.id === "mureka_9.5" || row.id === "mureka_8") continue
    assert.equal(row.tag, undefined, `${row.id} 有倍率就不写 tag`)
  }

  const duplicated = catalogFromModels([
    { id: "same-id", label: "歌词条目", category: "lyrics", costMultiplier: 9.9 },
    { id: "same-id", label: "对话条目", category: "text", costMultiplier: 0.6 },
  ])
  assert.equal(duplicated["same-id"].name, "对话条目 same-id")
  assert.equal(duplicated["same-id"].rate, 0.6)
})

test("静态回退目录与远程目录同为 10 个 id", () => {
  const remote = Object.keys(catalogFromModels(MODELS_CAPTURE.models)).sort()
  const fallback = Object.keys(staticCatalog()).sort()
  assert.deepEqual(fallback, remote)
})

test("聊天原样转发宿主 system，不注入首行", async () => {
  let sentBody = null
  const { loader, restore } = await fakeLoader(async (url, init = {}) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith("/sessions/create")) return jsonResponse({ ok: true, session: { id: "thread-1" } })
    if (path.endsWith("/api/agui/chat")) {
      sentBody = JSON.parse(String(init.body))
      return jsonResponse({ ok: false, error: { type: "invalid_request", message: "stop here" } }, 400)
    }
    throw new Error(`unexpected ${path}`)
  })
  try {
    const response = await loader.fetch("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "ds-v4.1-flash-official",
        messages: [
          { role: "system", content: "宿主 system 原文" },
          { role: "developer", content: "第二条" },
          { role: "user", content: [{ type: "text", text: "hi" }] },
        ],
      }),
    })
    assert.equal(response.status, 400)
    assert.deepEqual(sentBody.messages.map((message) => message.role), ["system", "system", "user"])
    assert.equal(sentBody.messages[0].content, "宿主 system 原文")
    assert.equal(sentBody.messages[2].content, "hi")
    assert.equal(sentBody.state.model_id, "ds-v4.1-flash-official")
  } finally {
    restore()
  }
})

test("loader 只接受 chat/completions", async () => {
  const plugin = await MusicBuddyPlugin()
  const loader = await plugin.auth.loader(async () => ({ access: JSON.stringify({ token: "fake-token" }) }))
  const response = await loader.fetch("https://example.invalid/models", { method: "GET" })
  assert.equal(response.status, 404)
})

test("没有 token 时 chat/completions 返回 401", async () => {
  const plugin = await MusicBuddyPlugin()
  const loader = await plugin.auth.loader(async () => ({ access: "" }))
  const response = await loader.fetch("https://example.invalid/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "ds-v4.1-flash-official", messages: [{ role: "user", content: "hi" }] }),
  })
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("x-magpie-sign-in"), "expired")
})

test("usage 把宿主 signal 传给额度请求", async () => {
  const controller = new AbortController()
  const received = []
  const restore = installFetch(async (url, init = {}) => {
    const target = new URL(String(url))
    received.push(init.signal === controller.signal)
    if (target.pathname.endsWith("/api/points/current")) return jsonResponse({ code: "0", data: { availablePoints: 1, frozenPoints: 0, productId: null } })
    if (target.pathname.endsWith("/api/points/upcoming-expirations")) return jsonResponse({ code: "0", data: { windowDays: 0, totalExpiringPoints: 0 } })
    if (target.pathname.endsWith("/user/info")) return jsonResponse({ code: "0", data: { accountId: 5491211, displayName: "M_934697" } })
    if (target.pathname.endsWith("/api/referral/overview")) return jsonResponse({ code: "0", data: { open: true, campaign: { inviteLimit: 10 }, invitedCount: 1 } })
    if (target.pathname.endsWith("/api/session/bootstrap")) return jsonResponse({ code: "0", message: "success", data: null })
    throw new Error(`unexpected ${target.pathname}`)
  })
  try {
    const plugin = await MusicBuddyPlugin()
    const usage = await plugin.auth.usage(async () => ({ access: JSON.stringify({ token: "fake-token" }) }), {}, { signal: controller.signal })
    assert.equal("plan" in usage, false)
    assert.equal(usage.user, "M_934697")
    assert.equal(received.length, 5)
    assert.equal(received.every(Boolean), true)
    assert.equal(usage.windows.find((window) => window.name === "邀请").display, "1 / 10")
  } finally {
    restore()
    clearInviteSummaryCache()
    clearDailyLoginCache()
  }
})

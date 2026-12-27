import { PROVIDER_API, PROVIDER_NAME } from "./manifest.mjs"
import { ENDPOINTS, ERROR_TEXT, requestJson, sanitizeText, upstreamError } from "./http.mjs"

export const SDK = "@ai-sdk/openai-compatible"

const CONTEXT_LIMIT_DISPLAY = 1_000_000
const OUTPUT_TOKENS = 32_768
const TEXT_CATEGORY = "text"
const LYRICS_CATEGORY = "lyrics"
const MUSIC_CATEGORY = "music"
const MUSIC_PRICE_TAG = "300 积分/首"
const AUDIO_ONLY_CHAT_TEXT = "该模型只输出音频，请通过 /v1/audio/speech 调用"
const UNAVAILABLE = "unavailable"
const CATALOG_TTL_MS = 60_000
const CATALOG_CACHE_LIMIT = 16
const CATALOG_CACHE = new Map()
const TAG_MAX_LENGTH = 16
const FALLBACK_MARK = Symbol.for("magpie.fellBack")
const FALLBACK_REASON_MARK = Symbol.for("magpie.fellBackWhy")

export const DEFAULT_MODEL = "deepseek-v4.1-flash-1214"

// 公开 id 给宿主和用户使用；上游 raw id 只放在 api.id 与 state.model_id。
// 显示名包含公开 id 的字母数字指纹，宿主就不会再把 raw id 追加在名字后面。
export const MODEL_NAMES = Object.freeze({
  [DEFAULT_MODEL]: "DeepSeek V4.1 Flash 1214",
  "kimi-k3.1-pro": "Kimi K3.1 Pro kimi-k3.1-pro",
  "kimi-k2.8-preview": "Kimi K2.8 Preview kimi-k2.8-preview",
  "glm-5.3": "GLM-5.3",
  "glm-5.3-flash": "GLM-5.3 Flash glm-5.3-flash",
  "versea": "词海 versea",
  "wenqu": "文曲 wenqu",
})

export const UPSTREAM_ID_BY_PUBLIC_ID = Object.freeze({
  [DEFAULT_MODEL]: "ds-v4.1-flash-official",
  "kimi-k3.1-pro": "tokenhub-kimi-k3.1-pro",
  "kimi-k2.8-preview": "kimi-k2.8-preview",
  "glm-5.3": "glm-5.3",
  "glm-5.3-flash": "tokenhub-glm-5.3-flash-conversation",
  "versea": "versea",
  "wenqu": "wenqu",
})

// 旧 raw id 继续作为请求别名；公开 id、别名、raw id 都归一为公开 id 回显。
export const PUBLIC_ID_BY_ALIAS = Object.freeze({
  "ds-v4.1-flash-official": DEFAULT_MODEL,
  "tokenhub-kimi-k3.1-pro": "kimi-k3.1-pro",
  "tokenhub-glm-5.3-flash-conversation": "glm-5.3-flash",
})

const LIVE_UPSTREAM_ID_BY_PUBLIC_ID = new Map()

export function idKey(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")
}

export function catalogPublicId(rawId) {
  const raw = String(rawId ?? "").trim()
  if (!raw) return ""
  if (PUBLIC_ID_BY_ALIAS[raw]) return PUBLIC_ID_BY_ALIAS[raw]
  for (const [publicId, upstreamId] of Object.entries(UPSTREAM_ID_BY_PUBLIC_ID)) {
    if (upstreamId === raw) return publicId
  }
  let id = raw.toLowerCase().startsWith("tokenhub-") ? raw.slice("tokenhub-".length) : raw
  if (id.endsWith("-conversation")) id = id.slice(0, -"-conversation".length)
  return id
}

export function publicIdOf(model) {
  const raw = String(model ?? "").trim()
  if (!raw) return ""
  if (MODEL_NAMES[raw]) return raw
  if (PUBLIC_ID_BY_ALIAS[raw]) return PUBLIC_ID_BY_ALIAS[raw]
  const lower = raw.toLowerCase()
  for (const id of Object.keys(MODEL_NAMES)) {
    if (id.toLowerCase() === lower) return id
  }
  for (const [alias, id] of Object.entries(PUBLIC_ID_BY_ALIAS)) {
    if (alias.toLowerCase() === lower) return id
  }
  return catalogPublicId(raw)
}

export function upstreamIdOf(model) {
  const raw = String(model ?? "").trim()
  const publicId = publicIdOf(raw)
  if (!publicId) return ""
  const live = LIVE_UPSTREAM_ID_BY_PUBLIC_ID.get(publicId)
  if (live) return live
  if (UPSTREAM_ID_BY_PUBLIC_ID[publicId]) return UPSTREAM_ID_BY_PUBLIC_ID[publicId]
  if (raw !== publicId && catalogPublicId(raw) === publicId) return raw
  return publicId
}

export function displayNameFor(publicId, upstreamLabel = "") {
  const id = String(publicId ?? "")
  if (MODEL_NAMES[id]) return MODEL_NAMES[id]
  const label = String(upstreamLabel ?? "").trim() || id
  return idKey(label).includes(idKey(id)) ? label : `${label} ${id}`.trim()
}

const CATEGORY_ORDER = Object.freeze([TEXT_CATEGORY, LYRICS_CATEGORY, MUSIC_CATEGORY])

const STATIC_CATALOG = Object.freeze([
  { id: DEFAULT_MODEL, raw: "ds-v4.1-flash-official", name: MODEL_NAMES[DEFAULT_MODEL], rate: 0.1, category: TEXT_CATEGORY },
  { id: "glm-5.3-flash", raw: "tokenhub-glm-5.3-flash-conversation", name: MODEL_NAMES["glm-5.3-flash"], rate: 0.12, category: TEXT_CATEGORY },
  { id: "glm-5.3", raw: "glm-5.3", name: MODEL_NAMES["glm-5.3"], rate: 0.6, category: TEXT_CATEGORY },
  { id: "kimi-k2.8-preview", raw: "kimi-k2.8-preview", name: MODEL_NAMES["kimi-k2.8-preview"], rate: 0.9, category: TEXT_CATEGORY },
  { id: "kimi-k3.1-pro", raw: "tokenhub-kimi-k3.1-pro", name: MODEL_NAMES["kimi-k3.1-pro"], rate: 1.86, category: TEXT_CATEGORY },
  { id: "versea", raw: "versea", name: MODEL_NAMES.versea, rate: 0.1, category: LYRICS_CATEGORY },
  { id: "wenqu", raw: "wenqu", name: MODEL_NAMES.wenqu, rate: 0.1, category: LYRICS_CATEGORY },
  { id: "tme-standard", name: "未音", rate: 1, category: MUSIC_CATEGORY },
  { id: "mureka_9.5", name: "Mureka 9.5", category: MUSIC_CATEGORY },
  { id: "mureka_8", name: "Mureka 8", category: MUSIC_CATEGORY },
])

const AUDIO_ONLY_IDS = new Set(
  STATIC_CATALOG.filter((model) => model.category === MUSIC_CATEGORY).map((model) => model.id),
)

function tagOf(tags) {
  const list = Array.isArray(tags) ? tags : []
  for (const tag of list) {
    const text = String(tag?.text ?? "").trim()
    if (text && text.length <= TAG_MAX_LENGTH) return text
  }
  return ""
}

function withBilling(entry, rate, tag) {
  const hasRate = Number.isFinite(rate) && rate > 0
  if (hasRate) entry.rate = rate
  else if (tag) entry.tag = tag
  return entry
}

function textModelEntry({ id, name, rate, tag, apiId }) {
  return withBilling({
    id,
    name,
    api: { id: apiId || upstreamIdOf(id), url: PROVIDER_API, npm: SDK },
    modalities: { input: ["text"], output: ["text"] },
    tool_call: true,
    reasoning: true,
    attachment: false,
    limit: { context: CONTEXT_LIMIT_DISPLAY, output: OUTPUT_TOKENS },
    capabilities: {
      reasoning: true,
      toolcall: true,
      attachment: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
  }, rate, tag)
}

function audioModelEntry({ id, name, rate }) {
  return withBilling({
    id,
    name,
    api: { id, url: PROVIDER_API, npm: SDK },
    modalities: { input: ["text"], output: ["audio"] },
    tool_call: false,
    reasoning: false,
    attachment: false,
    capabilities: {
      reasoning: false,
      toolcall: false,
      attachment: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { audio: true, text: false, image: false, video: false, pdf: false },
    },
  }, rate, MUSIC_PRICE_TAG)
}

function entryOf(model) {
  return model.category === MUSIC_CATEGORY ? audioModelEntry(model) : textModelEntry(model)
}

function categoryOf(model) {
  return String(model?.category ?? "").trim()
}

function idOf(model) {
  return String(model?.id ?? "").trim()
}

function isUnavailable(model) {
  return String(model?.availability ?? "").trim() === UNAVAILABLE
}

export function catalogFromModels(models) {
  const list = (Array.isArray(models) ? models : []).filter((model) => {
    const category = categoryOf(model)
    return idOf(model) && !isUnavailable(model) && CATEGORY_ORDER.includes(category)
  })
  const catalog = {}
  const add = (model) => {
    const rawId = idOf(model)
    const id = catalogPublicId(rawId)
    if (catalog[id]) return
    const label = String(model?.label ?? "").trim() || id
    const category = categoryOf(model)
    if (rawId !== id) LIVE_UPSTREAM_ID_BY_PUBLIC_ID.set(id, rawId)
    catalog[id] = entryOf({
      id,
      name: category === MUSIC_CATEGORY ? label : displayNameFor(id, label),
      category,
      rate: Number(model?.costMultiplier),
      tag: tagOf(model?.tags),
      apiId: rawId,
    })
  }
  for (const category of CATEGORY_ORDER) for (const model of list) if (categoryOf(model) === category) add(model)
  return catalog
}

export function staticCatalog() {
  const catalog = {}
  for (const model of STATIC_CATALOG) catalog[model.id] = entryOf({ ...model, apiId: model.raw })
  return catalog
}

export function isAudioOnlyModel(modelId) {
  return AUDIO_ONLY_IDS.has(String(modelId ?? "").trim())
}

export function audioOnlyChatError() {
  return upstreamError(400, AUDIO_ONLY_CHAT_TEXT, { code: "audio_only_model" })
}

export function markFellBack(catalog, why) {
  catalog[FALLBACK_MARK] = true
  catalog[FALLBACK_REASON_MARK] = why
  return catalog
}

function fallbackReason(error) {
  const head = `${PROVIDER_NAME} 模型列表没有取到，先用内置的 ${STATIC_CATALOG.length} 个模型`
  const detail = sanitizeText(error?.message ?? error)
  return detail ? `${head}：${detail}` : head
}

async function fetchCatalog({ token, signal, fetchImpl = fetch } = {}) {
  const payload = await requestJson(ENDPOINTS.models, { token, signal, fetchImpl })
  return catalogFromModels(payload?.models)
}

export function clearCatalogCache() {
  CATALOG_CACHE.clear()
}

function rememberCatalog(token, catalog) {
  CATALOG_CACHE.delete(token)
  CATALOG_CACHE.set(token, { readAt: Date.now(), catalog })
  while (CATALOG_CACHE.size > CATALOG_CACHE_LIMIT) CATALOG_CACHE.delete(CATALOG_CACHE.keys().next().value)
}

export async function catalogFor({ token, signal, fetchImpl = fetch } = {}) {
  if (!token) throw upstreamError(401, ERROR_TEXT.signInMissing, { signIn: "expired" })
  const cached = CATALOG_CACHE.get(token)
  if (cached && Date.now() - cached.readAt < CATALOG_TTL_MS) {
    CATALOG_CACHE.delete(token)
    CATALOG_CACHE.set(token, cached)
    return cached.catalog
  }
  try {
    const catalog = await fetchCatalog({ token, signal, fetchImpl })
    if (!Object.keys(catalog).length) throw upstreamError(502, ERROR_TEXT.catalogEmpty, { code: "catalog_empty" })
    rememberCatalog(token, catalog)
    return catalog
  } catch (error) {
    if (Number(error?.status) === 401) throw error
    return markFellBack(staticCatalog(), fallbackReason(error))
  }
}

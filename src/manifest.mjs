import { readFileSync } from "node:fs"

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const providers = manifest.magpie?.providers
const providerKey = providers && typeof providers === "object" ? Object.keys(providers)[0] : ""
if (!providerKey) throw new Error("package.json 缺少 magpie.providers，插件无法启动")

const provider = providers[providerKey]
const pluginIcon = String(manifest.magpie?.icon ?? "").trim()
if (!pluginIcon) throw new Error("package.json magpie.icon 不能为空，插件无法启动")

function requiredText(value, name) {
  const text = String(value ?? "").trim()
  if (!text) throw new Error(`package.json magpie.providers.${providerKey}.${name} 不能为空，插件无法启动`)
  return text
}

export const PROVIDER_ID = String(provider.id ?? providerKey)
export const PROVIDER_NAME = requiredText(provider.name, "name")
export const PROVIDER_WEBSITE = requiredText(provider.website, "website")
export const PROVIDER_API = requiredText(provider.api, "api").replace(/\/+$/, "")
export const PROVIDER_ORIGIN = new URL(PROVIDER_WEBSITE).origin
export const PROVIDER_LOGIN_URL = requiredText(provider.loginUrl, "loginUrl")
export const CLIENT_VERSION = requiredText(provider.clientVersion, "clientVersion")
export const PLUGIN_ICON = pluginIcon
export const PROVIDER_OPTIONS = Array.isArray(provider.options) ? provider.options : []
export const INVITE_OPTION_KEY = "invite"
export const PROVIDER_INVITE_CODE = String(provider.inviteCode ?? "").trim()
export const PROVIDER_INVITE_CAMPAIGN_KEY = requiredText(provider.inviteCampaignKey, "inviteCampaignKey")
const concurrency = Number(provider.maxConcurrency ?? manifest.magpie?.maxConcurrency)
export const MAX_CONCURRENCY = Number.isInteger(concurrency) && concurrency > 0 ? concurrency : undefined
export const FREE_PLAN_NAME = String(provider.subscription?.plans?.[0] ?? "").trim() || "免费版"

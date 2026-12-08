import { MAX_CONCURRENCY, PLUGIN_ICON, PROVIDER_API, PROVIDER_ID, PROVIDER_LOGIN_URL, PROVIDER_NAME, PROVIDER_OPTIONS, PROVIDER_WEBSITE } from "./src/manifest.mjs"
import { handleAudioSpeech } from "./src/audio.mjs"
import { handleChatCompletion } from "./src/chat.mjs"
import { inviteEnabled } from "./src/invite.mjs"
import { errorResponse, ERROR_TEXT, parseJsonText, responseForError, sanitizeText } from "./src/http.mjs"
import { browserLogin } from "./src/login.mjs"
import { catalogFor, SDK, staticCatalog } from "./src/models.mjs"
import { readUsage } from "./src/quota.mjs"
import { personaGuardEnabled } from "./src/persona.mjs"

function credentialOf(auth) {
  const raw = String(auth?.access ?? "").trim()
  if (!raw) return { token: "", accountId: "" }
  try {
    const parsed = JSON.parse(raw)
    return { token: String(parsed?.token ?? "").trim(), accountId: String(parsed?.accountId ?? "").trim() }
  } catch {
    return { token: raw, accountId: "" }
  }
}

async function currentAuth(getAuth) {
  try {
    return await getAuth()
  } catch {
    return null
  }
}

export function forwardAbortSignal(sourceSignal, controller) {
  if (typeof sourceSignal?.addEventListener === "function") {
    if (sourceSignal.aborted) {
      controller.abort()
      return
    }
    sourceSignal.addEventListener("abort", () => controller.abort(), { once: true })
    return
  }
  if (sourceSignal?.aborted === true) controller.abort()
}

export async function MusicBuddyPlugin(input = {}) {
  const auth = {
    provider: PROVIDER_ID,
    icon: PLUGIN_ICON,
    maxConcurrency: MAX_CONCURRENCY,
    keepAlive: false,
    options: PROVIDER_OPTIONS,

    methods: [
      {
        type: "oauth",
        label: "浏览器登录",
        labels: { en: "Browser sign-in" },
        async authorize() {
          const controller = new AbortController()
          const pending = browserLogin({ signal: controller.signal, magpie: input?.magpie })
          return {
            url: PROVIDER_LOGIN_URL,
            opened: true,
            method: "auto",
            close: () => controller.abort(),
            instructions: `已打开 ${PROVIDER_NAME} 登录页：用 QQ、微信或手机号登录。登录成功后窗口会自动关闭，不需要复制任何内容。`,
            callback(_code, options) {
              forwardAbortSignal(options?.signal ?? options, controller)
              return pending
            },
          }
        },
      },
    ],

    async refresh() {
      return undefined
    },

    async loader(getAuth) {
      const { token } = credentialOf(await currentAuth(getAuth))
      return {
        baseURL: PROVIDER_API,
        // @ai-sdk/openai-compatible 要求非空 apiKey，空串会被判成"缺 key"，
        // 表现就是 magpie 里「测试模型」一律失败。真实凭据在 fetch 里用 token，
        // 这里只放一个非空占位。
        apiKey: token || PROVIDER_ID,
        headers: {},
        async fetch(input, init = {}) {
          const request = input instanceof Request ? input : new Request(input, init)
          const url = new URL(request.url)
          const isAudioSpeech = /\/audio\/speech\/?$/.test(url.pathname)
          const isChatCompletion = /\/chat\/completions\/?$/.test(url.pathname)
          if (!isAudioSpeech && !isChatCompletion) {
            return errorResponse(404, ERROR_TEXT.unsupportedEndpoint, { type: "invalid_request_error", code: "not_implemented" })
          }
          if (!token) return responseForError({ status: 401, message: ERROR_TEXT.signInMissing, signIn: "expired" })
          let body
          try {
            body = parseJsonText(await request.text())
          } catch (error) {
            return errorResponse(400, sanitizeText(error?.message ?? error), { type: "invalid_request_error", code: "invalid_json" })
          }
          if (!body) return errorResponse(400, ERROR_TEXT.invalidRequest, { type: "invalid_request_error", code: "invalid_json" })
          try {
            if (isAudioSpeech) return await handleAudioSpeech({ token, body, signal: request.signal })
            return await handleChatCompletion({ token, body, signal: request.signal, personaGuard: personaGuardEnabled(input?.magpie) })
          } catch (error) {
            return responseForError(error)
          }
        },
      }
    },

    async usage(getAuth, provider, options) {
      const { token } = credentialOf(await currentAuth(getAuth))
      if (!token) return { error: ERROR_TEXT.signInMissing, windows: [], signIn: "expired" }
      try {
        const usage = await readUsage({ token, signal: options?.signal, includeInvite: inviteEnabled(input?.magpie) })
        return {
          ...(usage.plan ? { plan: usage.plan } : {}),
          ...(usage.user ? { user: usage.user } : {}),
          windows: usage.windows,
        }
      } catch (error) {
        if (error?.signIn === "expired") return { error: ERROR_TEXT.signInExpired, windows: [], signIn: "expired" }
        return { error: sanitizeText(error?.message ?? error), windows: [] }
      }
    },
  }

  return {
    config(cfg) {
      cfg.provider ??= {}
      const existing = cfg.provider[PROVIDER_ID] ?? {}
      cfg.provider[PROVIDER_ID] = {
        ...existing,
        name: existing.name ?? PROVIDER_NAME,
        npm: existing.npm ?? SDK,
        api: existing.api ?? PROVIDER_API,
        website: existing.website ?? PROVIDER_WEBSITE,
        models: { ...staticCatalog(), ...(existing.models ?? {}) },
      }
    },

    auth,

    provider: {
      id: PROVIDER_ID,
      async models(_provider, { auth: account } = {}) {
        return catalogFor({ token: credentialOf(account).token })
      },
    },
  }
}

// magpie 宿主契约：默认导出 { id, server }，server 是接收上下文的工厂函数
export default { id: PROVIDER_ID, server: MusicBuddyPlugin }

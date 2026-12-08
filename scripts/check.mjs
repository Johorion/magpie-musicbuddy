import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const args = process.argv.slice(2)
const flags = new Set(args.filter((arg) => arg.startsWith("--")))
const allowUntracked = flags.has("--allow-untracked")
const ROOT = resolve(args.find((arg) => !arg.startsWith("--")) ?? ".")
const BROWSER_NAME_PATTERN = /chrome|chromium|edge|firefox|safari|opera|brave|vivaldi|quark|夸克|360|sogou|搜狗|uc浏览器|qq浏览器/i
const BROWSER_LAUNCH_PATTERN = /spawn\(|taskkill|--remote-debugging-port|mkdtempSync/
const BROWSER_RUNTIME_FILE = join("src", "browser-runtime.mjs")
const ICON_MAX_BYTES = 1_048_576
const CHECK_COMMAND = "node scripts/check.mjs"
const TEST_COMMAND = "node --test"
const VERIFY_HEADING_PATTERN = /^#{1,6} .*怎么验证/
const failures = []
const checks = []

function expect(condition, label, reason) {
  checks.push({ label, ok: Boolean(condition) })
  if (!condition) failures.push(`${label} ｜ ${reason}`)
}

function isAudioRow(row) {
  return row?.capabilities?.output?.audio === true
}

function completeRow(row) {
  if (isAudioRow(row)) return Boolean(row?.rate) || Boolean(row?.tag) || row?.free === true
  return Boolean(row?.limit?.context) && Boolean(row?.limit?.output) && (Boolean(row?.rate) || row?.free === true)
}

function brandOf(displayName) {
  const text = String(displayName ?? "").trim()
  const leadingWord = text.match(/^[A-Za-z][A-Za-z0-9._-]*/)?.[0] ?? text
  return leadingWord.length >= 3 ? leadingWord : ""
}

function brandPattern(brand) {
  const escaped = brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`)
}

function untrackedEntries() {
  try {
    const output = execFileSync("git", ["status", "--porcelain"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
    return output.split("\n").filter((line) => line.startsWith("??"))
  } catch {
    return null
  }
}

function verifySectionOf(changelog) {
  const blocks = String(changelog ?? "").split(/\n(?=#{1,6} )/)
  return blocks.find((block) => VERIFY_HEADING_PATTERN.test(block.split("\n")[0])) ?? ""
}

const pkgPath = join(ROOT, "package.json")
expect(existsSync(pkgPath), "package.json 存在", "插件必须是 npm 包")
const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {}
const magpie = pkg.magpie ?? {}
const providers = magpie.providers ?? {}
const providerIds = Object.keys(providers)

expect(pkg.type === "module", "type 是 module", "magpie 用 import() 加载")
expect(/^\d+\.\d+\.\d+/.test(pkg.version ?? ""), "version 是语义化版本", "否则更新检测失效")
expect(Boolean(magpie.name), "magpie.name 存在", "已安装列表要显示")
expect(Buffer.byteLength(String(magpie.name ?? ""), "utf8") <= 80, "magpie.name ≤ 80 字节", "宿主列表会截断")
if (providerIds.length === 1) {
  const soleProviderName = String(providers[providerIds[0]]?.name ?? "")
  expect(String(magpie.name ?? "") === soleProviderName, "magpie.name 与唯一 provider 的 name 一致", `应为 ${soleProviderName}`)
}
expect(String(magpie.icon ?? "").startsWith("data:image/") || String(magpie.icon ?? "").startsWith("https://"), "magpie.icon 是 data URI 或 https", "其它形式会被丢弃")
expect(String(magpie.icon ?? "").length <= ICON_MAX_BYTES, "magpie.icon ≤ 1MB", `上限 ${ICON_MAX_BYTES} 字符`)
expect(magpie.carries === undefined, "无已作废的 magpie.carries", "宿主不读这个字段")
if (magpie.maxConcurrency !== undefined) {
  expect(Number.isInteger(magpie.maxConcurrency) && magpie.maxConcurrency >= 1 && magpie.maxConcurrency <= 1000, "magpie.maxConcurrency 是 1–1000 整数", "超出范围会被忽略")
}

expect(providerIds.length > 0, "有 magpie.providers", "渠道元数据唯一来源")
for (const id of providerIds) {
  const provider = providers[id]
  expect(provider.id === id, `providers.${id}.id 与键一致`, "id 要同时用于账号库与路由")
  const missing = ["name", "website", "loginUrl", "icon", "subscription", "systemPrompt"].filter((field) => !provider[field])
  expect(missing.length === 0, `providers.${id} 字段齐全`, `缺少 ${missing.join("、")}`)
  expect(String(provider.website ?? "").startsWith("https://"), `providers.${id}.website 是 https`, "官网不能填 API 网关")
  expect(String(provider.loginUrl ?? "").startsWith("https://"), `providers.${id}.loginUrl 是 https`, "登录页地址要在清单里写全")
  expect(String(provider.icon ?? "").startsWith("data:image/") || String(provider.icon ?? "").startsWith("https://"), `providers.${id}.icon 是 data URI 或 https`, "其它形式会被丢弃")
  expect(typeof provider.systemPrompt?.source === "string" && provider.systemPrompt.source.length > 0, `providers.${id}.systemPrompt.source 存在`, "首行必须写明来源或标注未核实")
  if (provider.inviteCode !== undefined) {
    expect(/^[A-Z0-9]{6}$/.test(String(provider.inviteCode)), `providers.${id}.inviteCode 是 6 位邀请码`, "内置邀请码格式不对")
  }
  if (provider.options !== undefined) {
    const wellFormed = Array.isArray(provider.options)
      && provider.options.every((option) => typeof option?.key === "string" && /^[a-z0-9_-]{1,40}$/.test(option.key) && typeof option.label === "string" && option.label.trim().length > 0)
    expect(wellFormed, `providers.${id}.options 形状符合宿主 auth.options`, "key 取 [a-z0-9_-]{1,40}，label 不能为空")
  }
}

const entry = pkg.main ?? pkg.exports?.["."]?.import ?? pkg.exports?.["."] ?? "index.mjs"
const entryPath = join(ROOT, String(entry))
expect(existsSync(entryPath), `入口存在：${entry}`, "加载不到插件")

let pluginFns = []
if (existsSync(entryPath)) {
  try {
    const loaded = await import(pathToFileURL(entryPath).href)
    pluginFns = Object.entries(loaded).filter(([, value]) => typeof value === "function" && /Plugin$/.test(value.name ?? ""))
    expect(pluginFns.length > 0, "至少导出一个 XxxPlugin 函数", "没有插件函数等于不加载")
  } catch (error) {
    expect(false, "入口能被 import", String(error?.message ?? error))
  }
}

for (const [name, factory] of pluginFns) {
  try {
    const hooks = await factory({ client: {} })
    const shape = ["config", "auth", "provider", "chat.headers"].filter((key) => hooks?.[key] !== undefined)
    expect(shape.length > 0, `${name} 返回钩子`, "一个都没有就不是插件")
    if (hooks?.config) {
      const config = {}
      await hooks.config(config)
      for (const [id, provider] of Object.entries(providers)) {
        if (config.provider?.[id]) expect(config.provider[id].website === provider.website, `${name}.config 写入 ${id} 官网`, `应为 ${provider.website}`)
        const models = config.provider?.[id]?.models ?? {}
        const rows = Object.values(models)
        if (rows.length) {
          const badRow = rows.find((row) => !completeRow(row))
          expect(!badRow, `${name}.config 模型行有 context/output 与 rate 或 free`, `不完整：${badRow?.id ?? ""}`)
          const mixedRow = rows.find((row) => row?.rate > 0 && row?.tag !== undefined)
          expect(!mixedRow, `${name}.config 模型行不同时写 rate 与 tag`, `有倍率就不写 tag：${mixedRow?.id ?? ""}`)
          const audioRow = rows.find((row) => isAudioRow(row) && (row?.capabilities?.output?.text !== false || row?.capabilities?.input?.text !== true))
          expect(!audioRow, `${name}.config 音频模型的 capabilities 已声明 input.text 与 output.text:false`, `不完整：${audioRow?.id ?? ""}`)
        }
      }
    }
    if (hooks?.auth) {
      expect(typeof hooks.auth.provider === "string" && hooks.auth.provider.length > 0, `${name}.auth.provider 存在`, "账号库要按 provider 存")
      expect(providers[hooks.auth.provider] !== undefined, `${name}.auth.provider 在清单里`, "清单与代码不一致")
      if (hooks.auth.options !== undefined) {
        const declaredKeys = new Set((providers[hooks.auth.provider]?.options ?? []).map((option) => option?.key))
        const strayKeys = (hooks.auth.options ?? []).filter((option) => !declaredKeys.has(option?.key)).map((option) => option?.key)
        expect(strayKeys.length === 0, `${name}.auth.options 全部来自清单`, `清单里没有：${strayKeys.join("、")}`)
      }
      const labels = (hooks.auth.methods ?? []).map((method) => method.label)
      expect(labels.length > 0, `${name} 至少一个登录方式`, "没有登录入口")
      expect(labels.every((label) => !BROWSER_NAME_PATTERN.test(label)), `${name} 登录 label 不含浏览器名`, "label 要中性")
    }
  } catch (error) {
    expect(false, `${name} 能在空参数上加载`, String(error?.message ?? error))
  }
}

const sources = []
const walk = (dir) => {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "native", "tests", "docs"].includes(item.name)) continue
    const full = join(dir, item.name)
    if (item.isDirectory()) walk(full)
    else if (/\.(mjs|js|cjs)$/.test(item.name) && !item.name.startsWith("check")) sources.push(full)
  }
}
walk(ROOT)

const browserRuntimePath = resolve(ROOT, BROWSER_RUNTIME_FILE)
const brands = Object.values(providers)
  .map((provider) => ({ display: provider.name, brand: brandOf(provider.name) }))
  .filter((item) => item.brand)
  .map((item) => ({ ...item, pattern: brandPattern(item.brand) }))

for (const file of sources) {
  const text = readFileSync(file, "utf8")
  const shortName = basename(file)
  expect(!/C:\\\\Users\\\\[A-Za-z0-9._-]+\\\\/.test(text), `${shortName} 无硬编码本机用户路径`, "换机器会失败")
  expect(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(text), `${shortName} 无硬编码 JWT`, "看起来像真的 token")
  expect(!/plugin-market\.json/.test(text), `${shortName} 不写 plugin-market.json 缓存`, "宿主自己维护该文件")
  if (resolve(file) !== browserRuntimePath) {
    expect(!BROWSER_LAUNCH_PATTERN.test(text), `${shortName} 不自建浏览器启动`, "浏览器启动只走 src/browser-runtime.mjs")
  }
  if (/login/i.test(shortName)) {
    const watchesExit = /once\(\s*["'`]exit["'`]/.test(text)
    const marksFailure = /\bfailed\b|\bthrow\b/.test(text)
    expect(!(watchesExit && marksFailure), `${shortName} 不以启动器退出码判定登录失败`, "退出码只表示窗口关闭，登录结果由页面状态决定")
  }
  for (const { display, brand, pattern } of brands) {
    expect(!pattern.test(text), `${shortName} 不写死渠道品牌「${brand}」`, `品牌词只能在清单（完整名「${display}」）`)
  }
}

const gitDir = join(ROOT, ".git")
if (!existsSync(gitDir)) {
  console.log("· 跳过未跟踪检查：仓库没有 .git")
} else {
  const untracked = untrackedEntries()
  if (untracked === null) {
    console.log("· 跳过未跟踪检查：git 不可用")
  } else if (allowUntracked) {
    console.log(`· 已按 --allow-untracked 跳过 ${untracked.length} 个未跟踪条目`)
  } else {
    const sample = untracked.slice(0, 5).join("、")
    expect(
      untracked.length === 0,
      "没有未跟踪的源码与测试文件",
      `${untracked.length} 个未跟踪条目（${sample}${untracked.length > 5 ? " …" : ""}）；先提交，或运行 node scripts/check.mjs --allow-untracked 跳过`,
    )
  }
}

const changelogPath = join(ROOT, "CHANGELOG.md")
const changelog = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : ""
const verifySection = verifySectionOf(changelog)
expect(Boolean(verifySection), "CHANGELOG 有「怎么验证」章节", "每条结论都要写清怎么复现")
const checkScript = join(ROOT, "scripts", "check.mjs")
expect(verifySection.includes(CHECK_COMMAND) && existsSync(checkScript), `CHANGELOG 的 ${CHECK_COMMAND} 与实际脚本一致`, "命令变了要同步改 CHANGELOG")
const testDir = join(ROOT, "tests")
const testFiles = existsSync(testDir) ? readdirSync(testDir).filter((name) => name.endsWith(".test.mjs")) : []
expect(verifySection.includes(TEST_COMMAND) && testFiles.length > 0, `CHANGELOG 的 ${TEST_COMMAND} 与实际测试一致`, "命令变了要同步改 CHANGELOG")

for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.label}`)
console.log(`\n通过 ${checks.filter((c) => c.ok).length} · 失败 ${failures.length}`)
if (failures.length) {
  console.log("\n失败明细：")
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}

import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MusicBuddyPlugin } from "../index.mjs"
import { EXPORT_ACTION, accountsPayloadOf, exportAccountsMessage, exportAccountsToFile, readProviderStore } from "../src/export-accounts.mjs"

const PROVIDERS = ["musicbuddy"]

const SAMPLE = {
  musicbuddy: {
    type: "oauth",
    access: "fake-access-primary",
    refresh: "fake-refresh-1",
    expires: 1_796_786_333_000,
    accountId: "first@example.com",
    uid: "1001",
    metadata: { source: "browser" },
  },
  "musicbuddy#abc123": {
    type: "oauth",
    access: "fake-access-second",
    refresh: "fake-refresh-2",
    expires: 1_796_786_333_000,
    accountId: "second@example.com",
    uid: "1002",
    metadata: { source: "desktop" },
  },
  other: { type: "oauth", access: "other-provider" },
}

function sandbox(store = SAMPLE) {
  const home = mkdtempSync(join(tmpdir(), "magpie-export-"))
  const configHome = join(home, ".config")
  mkdirSync(join(configHome, "magpie"), { recursive: true })
  writeFileSync(join(configHome, "magpie", "plugin-auth.json"), JSON.stringify(store))
  return { home, configHome, env: { XDG_CONFIG_HOME: configHome }, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

function blockedHome() {
  const home = mkdtempSync(join(tmpdir(), "magpie-export-blocked-"))
  writeFileSync(join(home, "Downloads"), "not a directory")
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test("导出动作的 id、label 与确认文案", async () => {
  assert.equal(EXPORT_ACTION.id, "export-accounts")
  assert.equal(EXPORT_ACTION.label, "导出账号")
  assert.equal(EXPORT_ACTION.confirm, "导出包含有效登录凭据，确认导出？")
  const plugin = await MusicBuddyPlugin({}, {})
  const usage = await plugin.auth.usage(async () => ({}))
  assert.equal(usage.actions.length, 1)
  assert.equal(usage.actions[0].id, "export-accounts")
})

test("usage 的每个返回都带导出按钮", async () => {
  const plugin = await MusicBuddyPlugin({}, {})
  const signedOut = await plugin.auth.usage(async () => ({}))
  assert.ok(Array.isArray(signedOut.windows))
  assert.equal(signedOut.actions[0].id, "export-accounts")
  const unavailable = await plugin.auth.usage(async () => { throw new Error("auth unavailable") })
  assert.equal(unavailable.actions[0].id, "export-accounts")
})

test("整渠道导出：只取该 provider 与它的 #* 键，字段原样", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: PROVIDERS, home: box.home, env: box.env })
    assert.equal(entries.length, 2)
    const payload = accountsPayloadOf(entries, PROVIDERS)
    assert.deepEqual(Object.keys(payload), ["musicbuddy"])
    assert.deepEqual(Object.keys(payload.musicbuddy).sort(), ["first@example.com", "second@example.com"])
    assert.deepEqual(payload.musicbuddy["first@example.com"], SAMPLE.musicbuddy)
    assert.equal(payload.musicbuddy["second@example.com"].metadata.source, "desktop")
  } finally {
    box.cleanup()
  }
})

test("导出文件：文件名、内容与权限", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: PROVIDERS, home: box.home, env: box.env })
    const now = () => new Date(2026, 11, 9, 14, 5, 6).getTime()
    const result = exportAccountsToFile({ entries, providers: PROVIDERS, home: box.home, now, platform: "linux" })
    assert.equal(result.count, 2)
    assert.match(result.file, /magpie-musicbuddy-accounts-20261209-140506\.json$/)
    const content = JSON.parse(readFileSync(result.file, "utf8"))
    assert.equal(Object.keys(content.musicbuddy).length, 2)
    assert.equal(content.musicbuddy["first@example.com"].access, "fake-access-primary")
    if (process.platform !== "win32") assert.equal(statSync(result.file).mode & 0o777, 0o600)
  } finally {
    box.cleanup()
  }
})

test("没有账号时返回提示，不写文件", () => {
  const box = sandbox({ other: { type: "oauth", access: "other" } })
  try {
    const message = exportAccountsMessage({ providers: PROVIDERS, home: box.home, env: box.env })
    assert.equal(message.message, "没有可导出的账号")
    assert.equal(existsSync(join(box.home, "Downloads")), false)
  } finally {
    box.cleanup()
  }
})

test("写失败抛错，卡片动作返回明确错误", async () => {
  const box = sandbox()
  const blocked = blockedHome()
  const previous = process.env.XDG_CONFIG_HOME
  try {
    const { entries } = readProviderStore({ providers: PROVIDERS, home: box.home, env: box.env })
    assert.throws(
      () => exportAccountsToFile({ entries, providers: PROVIDERS, home: box.home, writeFile: () => { throw new Error("EACCES: permission denied") } }),
      /permission denied/,
    )
    process.env.XDG_CONFIG_HOME = box.configHome
    const plugin = await MusicBuddyPlugin({}, { homeDirectory: blocked.home })
    const result = await plugin.auth.action(async () => ({}), "musicbuddy", { id: "export-accounts" })
    assert.match(result.message, /^导出失败：/)
    assert.ok(result.message.length <= 300)
  } finally {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = previous
    blocked.cleanup()
    box.cleanup()
  }
})

test("导出消息不超过 300 字符并提示凭据", () => {
  const box = sandbox()
  try {
    const message = exportAccountsMessage({ providers: PROVIDERS, home: box.home, env: box.env, platform: "win32" })
    assert.match(message.message, /^已导出 2 个账号到 /)
    assert.match(message.message, /含有效登录凭据/)
    assert.match(message.message, /Windows 下文件权限取决于 Downloads 目录 ACL/)
    assert.ok(message.message.length <= 300)
  } finally {
    box.cleanup()
  }
})

test("未知动作返回明确提示", async () => {
  const plugin = await MusicBuddyPlugin({}, {})
  const result = await plugin.auth.action(async () => ({}), "musicbuddy", { id: "nope" })
  assert.match(result.message, /未知动作/)
})

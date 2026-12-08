# MusicBuddy 本机客户端排查（Windows / <user>）

- 排查日期 2026-12-08；机器 Windows 10.0.26300，用户 <user>，盘符只有 `C:` 与 `D:`；用途：判断 magpie-musicbuddy 能否提供「从本机导入」登录方式。

## 1. 结论

1. **本机没有 MusicBuddy 桌面客户端**：未发现任何安装目录、exe、asar、安装包、快捷方式、卸载项、协议注册、启动项、系统凭据。
2. **本机没有 MusicBuddy 浏览器扩展，也没有安装 PWA**（Chrome 只有站点推广记录，`installed: false`）；官方有 Electron 桌面端代码路径（官网前端含 Electron 平台适配器与 `window.musicBuddyElectron` 桥），但本机未安装该客户端，无法取 asar。
3. **本机存在 MusicBuddy 网页登录态**：Chrome 默认 profile 的 localStorage，origin `https://www.musicbuddy.cn`，键 `musicBuddyHeaderToken` 与 `musicBuddyHeaderToken:account`，写入时间 2026-12-08 21:16（本地时间）。「从本机导入」不成立：该登录方式的前提（本机客户端数据目录或系统凭据里的账号态）不存在，可用的本机登录态只有浏览器 localStorage，属「浏览器登录」路径。

## 2. 逐项结果

| # | 排查范围 | 命令要点 | 结论 |
|---|---|---|---|
| 1 | 程序目录 | `ls` 顶层 + `find -maxdepth 3/4 -iname "*musicbuddy*"` 覆盖 `C:\Program Files`、`C:\Program Files (x86)`、`%LOCALAPPDATA%`、`%LOCALAPPDATA%\Programs`、`%APPDATA%`、`C:\ProgramData`、`D:\` 深度 2–4、`C:\` 深度 3 | 未命中，无 `musicbuddy` 命名的目录或 exe |
| 2 | 安装包与下载残留 | `find -maxdepth 2 -iname "*musicbuddy*"` 覆盖 `Downloads`、`Desktop`、`%TEMP%`、`Documents\Tencent Files`、`Documents\xwechat_files` | 未命中，无安装包 |
| 3 | 开始菜单与桌面快捷方式 | `find -iname "*.lnk"` 后按名筛选（桌面、用户开始菜单、公共开始菜单） | 未命中 |
| 4 | 注册表 | `reg query` 三个 Uninstall 键 + `HKCU\Software` + `HKLM\SOFTWARE` + `HKLM\SOFTWARE\WOW6432Node` + Run 键 + `HKCU\Software\Classes` + `App Paths` | 未命中（`buddy-app` 归属见 §4） |
| 5 | 浏览器扩展与 PWA | 遍历 `Extensions` 目录 grep，读 `Preferences` 的 `web_apps` | Chrome 1 个扩展（Chrome 支付组件），Edge 7 个扩展（ChatGPT 等），均与 MusicBuddy 无关；PWA 未安装：`web_app_ids` 为空、`installed: false` |
| 6 | 浏览器 cookie / localStorage | 全量扫 `%LOCALAPPDATA%` 与 `%APPDATA%` 下 181 个 Cookies 库（SQLite `host_key like '%musicbuddy%'`）+ grep leveldb | 所有可读 cookie 库 0 条 musicbuddy 记录；Chrome 主库被运行中的 Chrome 独占锁定；localStorage 命中 2 个 token 键（§3） |
| 7 | Electron 桌面端 | 搜 `app.asar`；核实官网前端 bundle | 本机 `app.asar` 只有 orca、Soda Music、QwenWork，未见 MusicBuddy |

## 3. 本机已存在的登录态（只记位置与键名，不记值）

- 位置 `<home>\AppData\Local\Google\Chrome\User Data\Default\Local Storage\leveldb\001578.log`；leveldb 键前缀 `_https://www.musicbuddy.cn\x00\x01`；键名 `musicBuddyHeaderToken`、`musicBuddyHeaderToken:account`；值本站不记录，`:account` 为 JSON `{token, accountId}`（来自官网 bundle 的 `src/auth-token-storage`）。
- Chrome 历史（`Default\History` 可读副本）：`2026-12-08 13:06:28 UTC` `https://www.musicbuddy.cn/app` visit_count=2；`13:04:11` `https://www.musicbuddy.cn/app?__mbFreshLogin=1` visit_count=1；`13:03:20` `http://musicbuddy.cn/`、`https://musicbuddy.cn/`、`https://www.musicbuddy.cn/`。UTC 13:03–13:06 即本机 21:03–21:06，`__mbFreshLogin=1` 表示一次新的登录跳转。
- PWA 记录：`web_apps.daily_metrics["https://www.musicbuddy.cn/app"]` = `{background_duration_sec:0, captures_links:false, effective_display_mode:3, foreground_duration_sec:0, installed:false, num_sessions:0, promotable:true}`，配合空 `web_app_ids` 说明没有安装成 PWA。

## 4. 排除项与原始证据

- 程序目录与安装包未命中：`find "/c/Program Files" "/c/Program Files (x86)" -maxdepth 3 -iname "*music*" -o -maxdepth 3 -iname "*buddy*"` → 只有 `/c/Program Files/NetEase/CloudMusic`；`find <home>/AppData -maxdepth 4 -iname "*musicbuddy*"` 空；`find /d -maxdepth 4 -iname "*musicbuddy*"` → `/d/AI/magpie/magpie-musicbuddy`（本插件仓库本身，不是客户端）；`find <home> -maxdepth 6 -iname "*musicbuddy*"` 空。
- 邻近名字但与本产品无关：`%LOCALAPPDATA%\Programs\Soda Music` 与 `%APPDATA%\SodaMusic`（汽水音乐，字节，Electron）、`%LOCALAPPDATA%\CodeBuddyExtension`（腾讯 CodeBuddy）、`%LOCALAPPDATA%\opencode-workbuddy-auth` 与 `HKCU\Software\WorkBuddy`（WorkBuddy）、`HKCU\Software\Classes\buddy-app` → `"C:\Program Files\WorkBuddy\WorkBuddy.exe" "%1"`（WorkBuddy 协议，不是 MusicBuddy）；`HKCU\Software\Classes\mswindowsmusic` 是 Windows 旧媒体播放器协议。
- 注册表：三个 Uninstall 键与 `HKLM\SOFTWARE` 的 `music|buddy` 均为空，`HKCU\Software` 只命中 `WorkBuddy`；启动项只有 Tuanjie Cowork、QwenWork、汽水音乐；`HKCU\Software\Tencent` 下只有 Androws、Marvis、QQBrowser、QQNT、QQProtect、WeChat、Weixin；`cmdkey /list` 无 music/buddy。
- Cookie 库：181 个候选全部 0 条（`[1203 cookies, 0 musicbuddy]` Edge Default，`[7 cookies, 0 musicbuddy]` `Cookies.magpie-broken`）；Chrome 主库 `PermissionError` / `ERROR_SHARING_VIOLATION`（err=32），`cp` 报 `Device or resource busy`，因为 Chrome 进程 21:03 启动并持有该库；同目录 `Cookies-journal` 为 0 字节；`Cookies.magpie-broken` 是 2026-11-13 旧副本。Edge 的 music/buddy 域名只有 codebuddy / workbuddy / music.163.com。
- 扩展清单：Chrome `nmmhkkegccagdldgiimedpiccmgmieda`（Chrome 支付组件）；Edge `bkpoijbobhmbglhjjmnoedomdoabilol`、`ghbmnnjooekpmoecnnnilnnbdlolhkhi`、`hehggadaopoacecdllhhajmbjkdcmajg`（ChatGPT）、`jmjflgjpcpepeafmmgdpfkogkghcpiha`、`lgkemdinjnjaphnbkmmcnejbefeapkfd`、`mjhlabbcmjflkpjknnicihkfnmbdfced`、`opkclndfcbafdaecbbaklefnaadopcln`。
- `app.asar`：`%LOCALAPPDATA%\Programs\orca`、`%LOCALAPPDATA%\Programs\Soda Music\3.9.0`、`%APPDATA%\SodaMusic\Packages\3.9.1`、`%APPDATA%\SodaMusic.bak.1208\Packages\3.9.0`、`C:\Program Files\QwenWork\2.0.0-26111901`、`C:\Program Files\QwenWork\2.1.0-26120204`。

## 5. 官方桌面端存在性（bundle 证据，辅助）

- 文件 `%LOCALAPPDATA%\Temp\mbjs\electron-platform-adapter-VhhiwS3N.js`；桥名 `window.musicBuddyElectron`；运行时判定 `const e = window.musicBuddyElectron; if (e) return { runtime:"electron", ... }`；同 bundle 另有 `web-platform-adapter-1URoK7QP.js`，两者导出同一组平台接口（下载、打开 PDF、打开外部链接、剪贴板）。
- 该 bundle 是网站资源，不是本机安装物，只证明「官方有桌面端」与「桌面端协议与网页同源」，不能当桌面端证据，也不能代替桌面端静态材料。按 skill 2.1：本机无桌面端，本项目按「只有 URL」处理，协议依据网站前端 JS 并标「辅助证据」。

## 6. 对「从本机导入」的判断

- 依据 skill 6.1：纯网站、无本机客户端的渠道只给「浏览器登录」；依据 skill 6.6：本机导入的路径根用 `desktopApplicationRoots()`，本机这些根下没有任何 MusicBuddy 目录，系统凭据也无相关条目，该导入方式在当前机器上只能返回「未安装客户端」。
- 若将来装了桌面端，可预期位置（未验证，仅作待查项）：Electron 的 `userData` 目录，登录态很可能仍在 localStorage 的 `musicBuddyHeaderToken`（与网页一致）；是否额外用 DPAPI / safeStorage 加密未决。

## 7. 复现命令

```bash
ls -1 "/c/Program Files" "/c/Program Files (x86)" "$LOCALAPPDATA" "$APPDATA" "$LOCALAPPDATA/Programs" | grep -iE "music|buddy"
find <home> -maxdepth 6 -iname "*musicbuddy*"
find /d -maxdepth 4 -iname "*musicbuddy*"
find <home>/AppData -maxdepth 6 -type f -name "Cookies"
reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall" | grep -iE "music|buddy"
cmd //c "cmdkey /list" | grep -iE "music|buddy"
grep -a -o "musicBuddyHeaderToken" "<home>/AppData/Local/Google/Chrome/User Data/Default/Local Storage/leveldb/001578.log"
```

Git Bash 会把 `/list`、`/s` 当成路径前缀，调用 Windows 工具时写成 `cmd //c "cmdkey /list"`、`reg query <key> //s`。

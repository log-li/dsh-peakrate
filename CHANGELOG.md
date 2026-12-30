# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.0] - 2026-12-30

### Changed

- `dsh-peakrate` now supports only DeepSeek Harness `0.4.x`: rate badges are added through the official inline model label, and the built-in model picker is no longer replaced.

### Removed

- DeepSeek Harness `0.3.x` and `0.1.7` support has been removed together with the legacy model-selector fork fallback. Users on those harness versions should stay on `dsh-peakrate@0.4.0`.

### Fixed

- The `cordis` and `schemastery` peer ranges now also cover the prerelease versions shipped with `@deepseek-ai/dsh@0.4.1-alpha.1`, while keeping `@deepseek-ai/dsh@0.4.0-rc.2` supported.

## [0.4.0] - 2026-12-29

### Changed

- Stable 0.4.0 release with full `@deepseek-ai/dsh@0.4.0-rc.2` support: mounts the official inline model label badge on `0.4.x` and automatically falls back on `0.3.x` to keep dual compatibility.

## [0.4.0-rc.1] - 2026-12-27

### Added

- **Support for `@deepseek-ai/dsh@0.4.0-rc.1` while keeping `0.3.x` compatibility.** Peer ranges cover both lines (including prerelease Cordis / Schemastery builds), the lockfile is in sync, and the client keeps a single `remote.session` inject key so both Cordis generations activate cleanly.
- **Native model-label integration on 0.4.x.** Rate badges render through the official `conversation.input.model.label` inline sub-slot alongside the official model name and any existing provider badge, so native search, Team, mobile and detail-pane features stay intact. On `0.3.x` the plugin automatically falls back to the existing full selector fork.
- **Dual-tag compatibility canary** probing both `alpha` and `next` in tag-isolated jobs and tracking issues, plus an offline coverage audit command (`npm run audit`).

### Changed

- **Prerelease publishing safety**: prereleases publish to npm's `next` dist-tag, GitHub Releases are marked as prereleases, and tag pushes are checked against `package.json` version.
- **Both READMEs were streamlined** into symmetric, end-user-focused guides with a compact compatibility table.

## [0.3.1] - 2026-09-30

### Fixed

- **Promotions and campaigns are now honoured.** The data source expresses limited-time pricing in several shapes (period names such as `promotion` / `campaign10`, plus all-day windows). The plugin recognised only one of them and silently dropped the rest, so a promotion covering a whole day could still be shown at the peak rate. Each activity now carries its own multiplier, and all-day windows are expanded correctly.
- **Public holidays are now billed as off-peak.** The data source has always published holiday dates, but the plugin dropped them while parsing, so a holiday landing on a weekday was shown as **peak** while the upstream charged the off-peak rate for the whole day. Holidays now override the regular weekday and window rules; nothing is hard-coded — both the holiday dates and the peak windows come from the data source, so upstream changes take effect on the next refresh.
- **DSH's *DeepSeek Account* provider now shows peak/off-peak rates.** It shares its adapter, model catalog and billing with `deepseek-official` (only the authentication differs), so it maps to the same rate profile. Previously it showed nothing at all.
- **The hover card no longer has a transparent background**, so its detail text stays readable when it overlaps the composer. It now uses the same surface token as the official hover-card primitive.

### Changed

- **The bundled offline snapshot was re-synced from the data source** (the previous copy was dated 2026-09-11). First installs and offline runs now see the current profile set, including holiday data.

## [0.3.0] - 2026-09-26

### Changed

- **Requires DeepSeek Harness 0.1.7-rc.2.** This release re-bases the plugin onto the 0.1.7 line; the previous release does not work there. On 0.1.7 the plugin's host half failed to load and the model selector could break, so if you are on 0.1.7 you need this version.
- **The configuration panel moved.** It now lives on this plugin's own page in the **Plugins** panel (sidebar → Plugins → `dsh-peakrate`) instead of *Settings → Plugins → Plugin configuration*, which no longer exists upstream. The background refresh interval is editable there; the coverage table and *Refresh now* moved with it.
- **The model selector was re-ported from the 0.1.7 upstream component.** Every interaction is preserved — keyboard navigation, aria wiring, menu positioning, loading / empty / error / retry states, the reasoning-effort submenu, and the in-flight spinner — with the per-row rates still on top.

### Fixed

- **A provider whose models genuinely have no time-of-day pricing could raise a false "matched nothing at all" warning.** Providers that serve several upstreams under one id (or a flat-priced gateway such as OpenCode Zen's chat channel) are now recorded with the reason they are not mapped, so the warning stays meaningful.
- **A selection that fails at the transport layer no longer leaves the model menu permanently unclickable.** The in-flight state now always settles, so the rows come back instead of staying disabled.


## [0.2.2] - 2026-09-12

### Changed

- **The README now says up front that this plugin replaces the official model selector.** It always did take over the `conversation.input.model` slot — that is the point, and the replacement is a functional superset — but the fact was only stated deep inside *Architecture → Surfaces*. Someone installing this is replacing a piece of their harness's UI and should know it before, not after. The disclosure now sits directly under the install command, together with the consequence: because the slot is replaced rather than extended, an upstream DSH release that restructures the picker can require re-porting.
- **Added a tested-with table** so the support boundary is stated rather than implied: `0.1.5-rc.1` on macOS, installed from the **published npm package into a freshly created profile** (bundle registration, catalog route, all three surfaces, clean console). Other DSH versions, Linux and Windows, and profiles that already customise the selector are listed as **not yet verified**. The selector takeover is called out as the most likely thing to break.

## [0.2.1] - 2026-09-12

### Fixed

- **The install command in this file was wrong.** It read `dsh plugin add dsh-peakrate`; `--profile` is a required option (`dsh` declares it as one and forwards the rest to pnpm inside that profile's directory), so the command failed before doing anything: `error: required option '--profile <name>' not specified`. It is now `dsh plugin --profile web add dsh-peakrate`. Found by installing the published package into a freshly created profile rather than the development checkout — every earlier verification had used a `link:` install, which never exercises this path.
- **The install section did not mention pnpm**, without which `dsh plugin` stops with `pnpm not found on PATH — install pnpm to manage profile plugins`.
- **Installing printed a peer-dependency warning.** `@deepseek-ai/cordis` and `@deepseek-ai/schemastery` are supplied by the host at runtime, not installed alongside the plugin, so pnpm reported them as missing peers — easy to misread as a failed install. Both are now declared `optional` in `peerDependenciesMeta`.
- `peerDependencies` tightened from `*` to explicit ranges (`cordis >=4 <5`, `schemastery >=3 <4`) so an incompatible host fails loudly instead of silently resolving.

## [0.2.0] - 2026-09-12

### Changed

- **The rate detail is now an in-page card, not an OS tooltip.** Hovering (or keyboard-focusing) the composer badge opens a card drawn by the plugin, so it follows the light/dark theme instead of the operating system's tooltip styling, appears without the native delay, and is reachable by keyboard. It is also part of the documentation now — an OS tooltip cannot be captured, an in-page card can.
- **The card leads with the model you hovered.** The first line is the current model's display name (`DeepSeek-V41-Flash`), matching the composer trigger. The matched profile's coverage — which can span several models that share one schedule, e.g. `V4.1 Flash + V4 Pro 0813` — is now a secondary line rather than the headline.
- **Documentation fix:** `customProfiles` was described as host-side only, "not affecting the badges". That stopped being true once the host began serving its merged catalog to the page — a custom profile now takes part in badge judgement exactly like a bundled one.

## [0.1.0] - 2026-09-12

First public release.

### Added

- **Live catalog with a fenced route.** The host refreshes the shared catalog at boot and every `refreshIntervalHours` (default 24h), validates it, caches it to disk, and serves it to the page over **`GET /peakrate/catalog`** (with **`POST`** to force a re-fetch — the *Refresh now* button). A data update therefore reaches the badges **without rebuilding or reinstalling the plugin**; the bundled snapshot remains as an offline fallback. The route applies the same browser-trust fence as the harness's own `/api` route (DNS-rebinding and cross-site defences).

- **Per-provider peak / off-peak rate badges.** Each provider is judged by its own IANA time zone and schedule — not by DeepSeek-only hours. A model shows the rate that actually applies to it right now.
- **Three rate states**, including a third `campaign` state for limited-time promotional windows (`schedule.overrides` with a date range and weekday filter), which takes precedence over the regular peak/off-peak cycle.
- **Switch countdown** next to every rate, so you can see when the current state ends.
- **Rate badges on every row of the model selector**, so providers can be compared before switching. The official selector is taken over as a deliberate, fully functional superset (upstream `@deepseek-ai/dsh-client-ui-model-selection`, MIT, `0.1.5-rc.1`).
- **Composer tool-row badge** showing the current model's rate at a glance.
- **Coverage panel** under *Settings → Plugins → Plugin configuration*, which lists every configured provider × model with what it matched, and raises a warning for any provider where **nothing at all** matched — the shape of a silent misconfiguration. `enabled` and `refreshIntervalHours` are editable there.
- **`npm run audit`** — an offline coverage sweep that enumerates the live provider × model set and flags providers that need a decision.
- Bundled catalog snapshot (`data/pricing.json`, schemaVersion 1) with a 24-hour background refresh and a disk cache.
- **A fenced route serving the live catalog to the page** (`GET`/`POST /peakrate/catalog`), so catalog updates reach the badges without a rebuild.

### Design notes

- **Zero runtime dependencies.** Time-zone and window arithmetic uses only the platform's `Intl.DateTimeFormat` and `Date`. No date library.
- Peak, off-peak and campaign windows are evaluated against real timestamps, so DST transitions and cross-midnight windows are correct rather than approximately correct.
- A cross-midnight window belongs to **the day it starts** — for overrides exactly as for regular peak windows.
- Campaign overrides reject zero-length windows and malformed dates at parse time, because the catalog is fetched at runtime.

[Unreleased]: https://github.com/log-li/dsh-peakrate/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/log-li/dsh-peakrate/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/log-li/dsh-peakrate/releases/tag/v0.4.0
[0.3.0]: https://github.com/log-li/dsh-peakrate/compare/v0.2.2...v0.3.0
[0.2.0]: https://github.com/log-li/dsh-peakrate/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/log-li/dsh-peakrate/releases/tag/v0.1.0

# 更新日志

本项目的所有重要变更都记录在此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)， 版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.5.0] - 2026-12-30

### 变更

- `dsh-peakrate` 现仅支持 DeepSeek Harness `0.4.x`：倍率徽章通过官方内联模型标签追加，不再替换自带模型选择器。

### 移除

- 移除对 DeepSeek Harness `0.3.x` 与 `0.1.7` 的支持，以及旧版模型选择器 fork 回退逻辑。仍停留在这些宿主版本的用户请继续使用 `dsh-peakrate@0.4.0`。

### 修复

- `cordis` 与 `schemastery` 的 peer 范围现在也覆盖 `@deepseek-ai/dsh@0.4.1-alpha.1` 携带的预发布版本，同时保持对 `@deepseek-ai/dsh@0.4.0-rc.2` 的支持。

## [0.4.0] - 2026-12-29

### 变更

- 发布 0.4.0 稳定版，完整支持 `@deepseek-ai/dsh@0.4.0-rc.2`：在 `0.4.x` 上挂载官方内联模型标签徽章，在 `0.3.x` 上自动回退保持双版本兼容。

## [0.4.0-rc.1] - 2026-12-27

### 新增

- **兼容 `@deepseek-ai/dsh@0.4.0-rc.1`，同时保留 `0.3.x` 兼容。** peer 范围覆盖两条线（含 Cordis / Schemastery 预发布版），锁文件已同步；客户端只声明单个 `remote.session` 注入键，两代 Cordis 都能正常激活。
- **0.4.x 接入官方模型标签内联子插槽。** 倍率徽章通过 `conversation.input.model.label` 与官方模型名、原有 provider badge 一起渲染，原生搜索、Team、移动端与详情面板全部保留；`0.3.x` 自动回退到现有完整选择器 fork。
- **双标签兼容巡检**同时探测 `alpha` 与 `next`，按 tag 隔离任务与 tracking issue；并提供离线覆盖审计命令 `npm run audit`。

### 变更

- **预发布保护**：预发布版本走 npm 的 `next` tag，GitHub Release 标记为预发布，并校验推送 tag 与 `package.json` 版本一致。
- **中英 README 精简**为对称的面向使用者指南，附紧凑兼容性表。

## [0.3.1] - 2026-09-30

### 修复

- **促销与活动价现在会被正确识别。** 数据源用多种形态表达限时定价（`promotion` / `campaign10` 这类 period 名，加上「全天」窗口）。插件只认其中一种、其余静默丢弃 —— 于是覆盖整天的促销仍可能显示成峰价。现在每个活动带自己的倍率，全天窗口也正确展开。
- **法定节假日现在按谷价计。** 数据源一直带着节假日日期，但插件在解析时把它丢弃了 —— 于是落在**工作日**的节假日会显示为**峰价**，而上游当天全天按谷价计费。现在节假日会压过常规的星期/窗口规则；插件内**不含任何硬编码日期**，峰谷时刻与节假日都来自数据源，上游改动后下次刷新即生效。
- **DSH 的「DeepSeek 账号」provider 现在会显示峰谷倍率。** 它与 `deepseek-official` 同适配器、同模型目录、同计费源（只有鉴权方式不同），因此映射到同一个费率 profile；此前它什么都不显示。
- **悬停卡片不再背景透明**，压在 composer 上时详情文字仍可读。改用与官方 hover 卡片原语相同的浮层底色 token。

### 变更

- **内置离线快照已重新从数据源同步**（旧副本是 2026-09-11 的）。首次安装与离线运行现在能看到当前的 profile 集合，含节假日数据。

## [0.3.0] - 2026-09-26

### 变更

- **要求 DeepSeek Harness 0.1.7-rc.2。** 本次把插件重基线到 0.1.7 这条线；上一个版本在 0.1.7 上**不可用** —— host 半边加载失败、模型选择器可能整块崩掉，所以跑 0.1.7 请务必升级到本版本。
- **配置面板换了位置。** 现在在**「插件」面板里本插件自己的详情页**（侧栏 Plugins → `dsh-peakrate`），不再是 *设置 → 插件 → 插件配置*（上游已删除该页签）。后台刷新间隔在那里编辑；覆盖表与「立即刷新」一并搬过去。
- **模型选择器按 0.1.7 的官方组件重新移植。** 交互一个不少：键盘导航、aria 接线、菜单定位、加载/空/错误/重试态、推理等级二级菜单、进行中的 spinner —— 每行倍率仍叠加在其上。

### 修复

- **「整组零命中」告警不再误报。** 同一 provider id 下混装多家上游、或本身平价结算（如 OpenCode Zen 的 chat 通道）的 provider，现在会写明「不映射的理由」，告警因此保持可信。
- **传输层失败的选择不再让模型菜单永久点不动。** 「进行中」状态现在一定会落定，行会恢复可点，而不是一直灰着。


## [0.2.2] - 2026-09-12

### 变更

- **README 现在会在开头就说明：本插件会替换官方的模型选择器。** 它一直如此 —— 接管 `conversation.input.model` 槽位正是本插件的设计，且替换版是功能超集 —— 但这个事实原先只写在「架构 → 三处呈现」的深处。安装它的人是在替换自己 harness 的一块 UI，应当在**安装前**就知道，而不是之后。该声明现在紧跟在安装命令下方，并写明其后果：由于是**替换**而非扩展，上游 DSH 一旦重构该选择器，就可能需要重新移植。
- **新增「已实测范围」表**，把支持边界写出来而不是让人去猜：macOS 上的 `0.1.5-rc.1`，以**已发布的 npm 包**安装到**新建 profile**（bundle 注册、目录路由、三处呈现、控制台零错误）。其他 DSH 版本、Linux 与 Windows、以及已经自定义过选择器的 profile 均标注为**尚未验证**。并点名**选择器接管**是最可能出问题的地方。

## [0.2.1] - 2026-09-12

### 修复

- **本文件里的安装命令是错的。** 原文为 `dsh plugin add dsh-peakrate`，而 `--profile` 是**必填**选项（`dsh` 把它声明为 requiredOption，其余参数转发给该 profile 目录里的 pnpm），所以这条命令**什么都还没做就失败了**：`error: required option '--profile <name>' not specified`。现为 `dsh plugin --profile web add dsh-peakrate`。该问题由「把已发布的包装进一个**新建 profile**」发现 —— 此前所有验证用的都是 `link:` 开发副本，从未走过这条路径。
- **安装节没有提 pnpm**，缺少它时 `dsh plugin` 会停在 `pnpm not found on PATH — install pnpm to manage profile plugins`。
- **安装会打印 peer 依赖警告。** `@deepseek-ai/cordis` 与 `@deepseek-ai/schemastery` 由宿主在运行时提供、不随插件安装，pnpm 因此报「missing peer」—— 容易被误读为安装失败。现已在 `peerDependenciesMeta` 中声明为 `optional`。
- `peerDependencies` 由 `*` 收紧为显式区间（`cordis >=4 <5`、`schemastery >=3 <4`），使不兼容的宿主**大声失败**而不是静默解析。

## [0.2.0] - 2026-09-12

### 变更

- **倍率详情改为页面内浮层，不再用系统 tooltip**：悬停（或键盘聚焦）composer 徽章时， 浮层由插件自己绘制 —— 跟随明暗主题、无原生延迟、键盘可达；而且**能被截图**， 系统 tooltip 做不到。
- **浮层第一行改为「你悬停的那个模型」**（如 `DeepSeek-V41-Flash`，与触发器一致）； 命中的 profile 覆盖范围（同一个 profile 常覆盖多个共用时段规则的模型， 如 `V4.1 Flash + V4 Pro 0813`）降为次要行。
- **文档修正**：`customProfiles` 原写「仅 host 侧生效、不影响徽章」。自 host 开始把合并后的 目录下发给页面起，该说法已不成立 —— 自定义 profile 与内置条目一样参与徽章判定。

## [0.1.0] - 2026-09-12

首次公开发布。

### 新增

- **按 provider 区分的峰谷倍率徽章**：每个 provider 用**自己的时区与时段规则**判定， 而不是套用 DeepSeek 的时段。模型显示的倍率是它此刻**真实适用**的那个。
- **三种时段态**，含第三种 `campaign`（限时活动窗口，来自 `schedule.overrides`， 带日期区间与星期过滤），优先级高于常规峰谷。
- **切换倒计时**：显示当前时段还有多久结束。
- **模型选择器每一行**都显示倍率，选型前就能比价。官方选择器是**有意的功能超集接管** （上游 `@deepseek-ai/dsh-client-ui-model-selection`，MIT，`0.1.5-rc.1`）。
- **composer 工具行徽章**：不用打开菜单就能看到当前模型的倍率。
- **覆盖面板**（设置 → 插件 → 插件配置）：逐 provider 列出「命中 / 总数 / 未收录的模型」； 对**整组零命中**的 provider 给出告警 —— 那正是静默漏配的形态。 `enabled` 与 `refreshIntervalHours` 可直接在界面里编辑。
- **`npm run audit`** —— 离线覆盖穷举：枚举运行时的 provider × model 集合， 挑出需要人工决策的 provider。
- 内置目录快照（`data/pricing.json`，schemaVersion 1），24 小时后台刷新 + 磁盘缓存。
- **把实时目录下发给页面的带围栏路由**（`GET`/`POST /peakrate/catalog`）， 目录更新无需重新构建即可到达徽章。

### 设计取舍

- **零运行时依赖**：时区与窗口计算只用平台自带的 `Intl.DateTimeFormat` 与 `Date`， 不引入任何日期库。
- 峰 / 谷 / 活动窗口都按**真实时间戳**换算，因此 DST 切换与跨午夜窗口是**正确**而非近似正确。
- 跨午夜窗口归属**它开始的那一天** —— override 与常规峰时窗口语义一致。
- 活动 override 在**解析期**就拒绝零长度窗口与非法日期，因为目录是运行时拉取的。

[Unreleased]: https://github.com/log-li/dsh-peakrate/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/log-li/dsh-peakrate/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/log-li/dsh-peakrate/releases/tag/v0.4.0
[0.2.0]: https://github.com/log-li/dsh-peakrate/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/log-li/dsh-peakrate/releases/tag/v0.1.0

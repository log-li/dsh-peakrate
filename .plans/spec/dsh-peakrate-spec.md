# dsh-peakrate — composer 工具行内的峰谷倍率指示插件

Status: implemented（**0.1.7-rc.2** 重基线完成并隔离实例端到端验证通过，2026-09-26）
创建于: 2026-09-11
最近更新: 2026-09-30
包名: `dsh-peakrate`

> **本文档为活文档**：描述本插件**现在是什么样**，随设计迭代滚动更新。
> 文件名不带日期、不搬家；历史靠 `git log --follow` 回溯，决策留痕见 `.plans/implemented/`。
> 结构：前半为「当前设计」（背景 / 数据源 / 模型 / 匹配 / 显示 / 配置 / 架构 / 边界），
> 后半为「变更历史」（按日期倒序）。
>
> 来源：本文档由 plan `.plans/proposed/2026-09-11-dsh-peakrate.md` 的设计真相转正而来
> （2026-09-12）。plan 中的探索过程与备选方案留在 plan 里，此处只保留结论与理由。

## 1. 背景与目标

DSH 生态里的「峰谷/时段」类插件（`dsh-peak-indicator`、`dsh-peak-status`、
`deepseek-time`、`dsh-cost-meter` 等 30+ 个）**全部硬编码 DeepSeek 官方时段规则**，
只对 DeepSeek 模型生效，换 provider 就失去意义。而实际使用中同一批模型可能通过
不同 provider 路由（官方直连、Ollama Cloud、Z.ai、腾讯云…），**各家时段与倍率
规则并不相同**（例如 DeepSeek 官方是北京时周一–五 09:00-12:00 / 14:00-18:00，
而 Ollama Cloud 的 DeepSeek V4 是 UTC 周一–五 12:00-18:00）。

本插件把「时段倍率」做成**按 provider + 模型分别判定**的能力，数据来自一个
多 provider 的公开时段数据源，显示在模型选择器里。

**成功标准**（2026-09-12 按实际载体修订）：**不用打开任何菜单**，在 composer
工具行就能看到当前模型的峰谷状态、倍率与切换倒计时；未收录的 provider/模型
不显示任何多余信息，**且绝不遮蔽任何自带 UI**。

> 原成功标准为「打开模型选择器，一眼看出哪些模型处于峰时」——那需要替换自带
> 选择器，已被 §5.1 的事故否决。现标准以「不破坏自带交互」为前提。

## 2. 数据源

**唯一数据源**：`https://offpeakclock.com/pricing.json`（DeepSeek Peak-Hour Clock）

- 结构：`{ schemaVersion: 1, updatedAt, defaultProfile, profiles: [...] }`
- 实测（2026-09-11 版）：14 个 profile；（2026-09-28 版）：**27 个 profile**
  （DeepSeek / Ollama / B.AI / Z.ai / Alibaba Cloud / Xiaomi MiMo / Qoder / Tencent Cloud / Swarms 等）
  > 2026-09-06 版为 12 个 profile；数据源随供应商调价持续增删，**数量不是契约**，
  > 插件按 profile id 匹配，不依赖总数。
- 每个 profile 携带：`id`、`provider`、`model`、`product`、`schedule`
  （`timeZone` / `peakDays` / `peakWindows` / `offDayName` / **`publicHolidayDates`** / `publicHolidayName`）、
  `periods`（`peak` / `offPeak`，各含 `badge` 倍率字符串与 `name`）、
  `source`（官方定价页链接）、`verifiedAt`（人工核验日期）
- 部分 profile 另有 `campaign` 活动窗口（见 §11 deferred）

> **`publicHolidayDates` 是 2026-09-30 才接上的字段**。数据源一直带着它（26/27 版里
> 4 个 DeepSeek 系 profile 各有 33 天，名称 `Chinese public holiday`），但
> `RawProfile.schedule` 当初没声明它 → `parseProfile` 是**显式挑字段**构造的 → 被静默丢弃。
> 语义与实现见 §3。
>
> **教训（本插件第二次犯同一类错）**：数据源新增字段时，插件侧必须**显式声明**才会带出来；
> 而漏掉的后果是静默的（界面照旧显示，只是少一层规则）。
> §4.4 的「防静默遗漏」机制只覆盖 provider/模型映射，**不覆盖 schedule 子字段** —— 待补。

**获取策略**：内置快照 + 后台刷新 + 本地缓存

1. 插件包内**打包一份 pricing.json 快照**（安装即用、离线可用）
2. Host 启动后按 `refreshIntervalHours` 后台拉取远端；成功后写入本地缓存
   （`$DSH_HOME/dsh-peakrate/pricing.json`），并记录 `fetchedAt`
3. 读取优先级：**本地缓存（未过期）→ 内置快照**；远端失败只记日志，不阻塞 UI
4. 校验：`schemaVersion` 必须为已支持版本，`profiles` 必须非空数组；
   校验失败则丢弃该次结果并沿用上一份可用数据
5. 手动刷新：选择器内的刷新入口触发一次强制拉取（§5）

## 3. 数据模型

插件内部把 profile 归一化为：

```ts
interface RateProfile {
  id: string                    // 如 ollama-deepseek-v4
  providerName: string          // profile 里的 provider 展示名，如 "Ollama"
  modelLabel: string            // profile 里的 model 描述，如 "DeepSeek V4 models"
  schedule: {
    timeZone: string            // IANA，如 "UTC" / "Asia/Shanghai"
    peakDays: number[]          // 0=周日 … 6=周六
    peakWindows: { start: string; end: string }[]   // "HH:mm" 本地于 timeZone
    offDayName?: string
    publicHolidayDates?: string[]   // 法定节假日（YYYY-MM-DD，本时区）；当天全天谷价
    publicHolidayName?: string      // 如 "Chinese public holiday"（目前仅透传，UI 未消费）
  }
  peakBadge: string             // 如 "2×" / "0.5× credits"
  offPeakBadge: string          // 如 "1×"
  source?: string
  verifiedAt?: string
}
```

时段判定（纯函数，参考 `dsh-peak-indicator` 的 `currentPeriod` 泛化而来）：

```ts
function currentPeriod(profile: RateProfile, now: Date): {
  period: 'peak' | 'offPeak'
  minutesUntilSwitch: number
}
```

- 用 `Intl.DateTimeFormat(..., { timeZone })` 取该 profile 时区下的星期与 `HH:mm`，
  **不引入任何日期库**
- 当天在 `peakDays` 且当前 `HH:mm` 落在任一 `peakWindows`（start 含、end 不含）
  → `peak`；否则 `offPeak`
- **法定节假日优先**：当天日期在 `publicHolidayDates` 里 → **全天 `offPeak`**
  （依据上游价目页「All other hours are off-peak, including weekends and Chinese public
  holidays **in full**」），常规星期/窗口判定一律作废
- 优先级序：**显式 `overrides`（活动窗口）> 法定节假日 > 常规 weekday+window**
  - `overrides` 是同一份数据源里日期/窗口级更具体的规则，故排最前
  - 跨午夜窗口两侧都要正确：①「非节假日傍晚起的窗口溢出到节假日凌晨」→ 被节假日判成谷价；
    ②「节假日当天的跨午夜窗口溢出到次日」→ 一并作废（`isPeakAt` 的 `prevDayIsHoliday` 参数），
    否则节假日次日凌晨会被错误地判成峰时
  - 当前数据源里 4 个带节假日的 profile **窗口都不跨午夜**，第二条属防御性实现（有用例覆盖）
- **节假日日历日**按 `publicHolidayTimeZone` 判定（若声明），而不是 profile 的 `timeZone` ——
  数据源允许「峰价按 UTC、节假日按 Asia/Shanghai」（`deepseek-v4` 即如此）。
  实现：`holidayDateFor()` 把候选时刻换算到该时区取日期；**倒计时扫描里先解析时间戳再判状态**，
  否则节假日边界的小时会整体偏移。
- **活动/促销态（`overrides`）的形态**（2026-09-30 重做）：
  - `period` 名**数据驱动**：只要该名字在 `periods` 里有定义就接受
    （当前数据有 `campaign` / `promotion` / `campaign10` / `campaign30` / `campaignBusy` / `campaignIdle`），
    状态统一归一化为三态里的 **`campaign`**；
  - **倍率取该活动自己的** `periods[<name>].badge`（`ScheduleOverride.badge`，
    经 `PeriodResult.activePromo` 外露给 UI）。profile 级的 `campaignBadge` 只是单一槽位的回落 ——
    同一 profile 可有多个促销态且倍率不同（zai 的 `campaign` 与 `promotion`），只靠它会显示错；
  - **倒计时指向的活动也用"那一刻那条"自己的倍率**（`PeriodResult.nextActivePromo`）：
    从常规态翻转**进**某条活动时，若仍取 profile 级回落槽位，会显示出**另一个**活动的倍率
    （两个不重叠的活动交替时必然串用）。
  - 窗口可写 `{start:'00:00', end:'00:00', allDay:true}` 表示**全天**（override 保留零长度窗，
    常规 `peakWindows` 仍丢弃 —— 后者是误输入）；
  - **`startAt`/`endAt`（ISO 带时刻）尚未消费**：带这两个字段的 override 会被显式跳过，
    见 §11。
- **形态守卫**（`test/catalog.test.ts`）：数据源的每个 `schedule` 子键、`override` 键、窗口键，
  以及每个 `overrides[].period` 取值，都必须**已被消费**或**在守卫里登记理由**；
  被 `parseCatalog` 整体丢弃的 profile 也必须在允许清单里。新增形态会直接让测试失败 ——
  见 §4.4。
- `minutesUntilSwitch`：向后找到下一个状态翻转点（跨日、跨周末、跨 DST 都要正确），
  用于倒计时显示。实现要点（2026-09-12 修订）：
  1. **扫描上界 10 天**（`dayOffset` 0..9）——已穷举 127 种非空 `peakDays` 子集验证其充分性（见 §13）；
     上界的依据是「**必须 > 最长连续常数状态段**」：连续多日节假日、连续多日促销会把状态
     恒定一段，上界不够就扫不到翻转点 → 倒计时变 `Infinity` → UI 只剩「此刻」行。
     当前数据最长常数段 ≈9 天（春节连假），**10 天已贴近边界**；若上游出现更长连假须同步上调
     （独立 review 2026-09-30 指出，已记入 §11）；
  2. **按真实时间差计算，不按固定 1440 分钟/天**——夏令时切换当天只有 1380/1500
     分钟，按固定日长累加会差 1 小时（见 §13）。

## 4. 匹配规则（严格）

**只有 provider 与模型同时匹配到同一 profile 才显示**；任一不符 → 不显示任何内容。

### 4.1 provider 别名（内置默认，config 可覆盖）

DSH 的 provider id 与数据源里的 provider 展示名不同名，需要显式别名：

| DSH provider id | 数据源 provider 名 | 命中的 profile |
|---|---|---|
| `ollama` | Ollama | `ollama-deepseek-v4` |
| `deepseek-official` | DeepSeek | `deepseek-v4` |
| `deepseek-account` | DeepSeek | `deepseek-v4` |
| `xiaomi-token-plan-cn` | Xiaomi MiMo | `xiaomi-mimo-v2-5-token-plan` |

**`deepseek-account`（2026-09-30 补）**：DSH 的「DeepSeek Account」provider（浏览器 PKCE 登录，
provider id `deepseek-account`，displayName `DeepSeek Account`）。它与 `deepseek-official`
**共用同一个适配器与同一份模型目录** —— `@deepseek-ai/dsh-llm-deepseek-account` 从
`@deepseek-ai/dsh-llm-deepseek` 导入 `Config` / `resolveAdapterOptions` / `registerDeepSeekProvider`，
`discoverModels` 直接返回 `connection.models`，**唯一差别是鉴权**（账号 token `x-dsh-auth-token`
vs API key）。因此计费与官网 API 同源，峰谷窗口同样适用。
依据：<https://api-docs.deepseek.com/quick_start/pricing/> 的 Deduction Rules（「deducted from your
topped-up balance or granted balance」+ off-peak 为 peak 一半、peak 为 UTC 01:00-04:00 / 06:00-10:00 周一至周五）。
**排查记录**：此前该 provider 既未映射、也未进 `UNMATCHED_BY_DESIGN` → 属漏项，改由本行补齐。

**OpenCode Go 系**（`ocg` / `ocg-1` / `opencode-go`）→ `deepseek-v4`。
依据其官方文档（<https://opencode.ai/docs/go/>）：

> DeepSeek V4.1 Flash / V4 Pro / V4 Flash / V4 Flash Vision Exp: **Peak hours are
> 01:00-04:00 and 06:00-10:00 UTC, Monday through Friday**; all other hours,
> including weekends, are Off-Peak.

即**与 DeepSeek 官方窗口完全一致**（转售上游定价，峰值同为 2×）。

**有意不映射**（每条必写理由，见 `src/matching.ts` 的 `UNMATCHED_BY_DESIGN`）：

| provider | 理由 |
|---|---|
| `ocg-1-chat` | 仅提供 omen-alpha 等非峰谷计价模型 |
| `openrouter` | 聚合网关，同一 baseURL 服务数十家厂商，「provider 级」时段规则不成立 |

> **2026-09-12 教训（本条曾写错）**：原文把 `ocg` / `opencode-go` 也列入「数据源没有 → 不显示」。
> 错误在于把「**数据源覆盖率**」当成了「**上游是否有峰谷定价**」——后者是上游服务的性质，
> 与我的数据源是否收录无关。**转售方继承上游规则**，而数据源只收录直连厂商。
> 更糟的是这个错误结论被写进了 spec，看起来像「已验证的设计」。
> 防范机制见 §4.4。

### 4.2 模型归一化

1. 去掉 provider 侧 tag 后缀（如 ollama 的 `deepseek-v4-flash:0731` → `deepseek-v4-flash`）
2. 小写化、统一分隔符
3. 归属规则（**宽松 V4 系**，已确认）：
   - `deepseek-v4*` 前缀（含 `deepseek-v4.1-flash`）→ 归 `deepseek-v4` / `ollama-deepseek-v4`
   - `deepseek-flash`（其实现为 DeepSeek-V41-Flash）→ 同归 V4 系
   - `deepseek-v4-flash-vision-exp` → 同归 V4 系（profile 自述含 Vision）

### 4.3 当前配置下的实际命中（实现后的预期）

| provider | 模型 | profile | 时段规则 |
|---|---|---|---|
| `deepseek-official` | deepseek-flash、deepseek-v4-flash、deepseek-v4-pro、deepseek-v4-flash-vision-exp | `deepseek-v4` | Asia/Shanghai 周一–五 09:00-12:00、14:00-18:00 · 2× / 1× |
| `deepseek-account` | 与 `deepseek-official` **同一份目录**（`connection.models`：deepseek-flash、deepseek-v4-pro 及其带 tag 变体） | `deepseek-v4` | 同上（UTC 01:00-04:00、06:00-10:00 ≡ 北京 09:00-12:00、14:00-18:00 · 2× / 1×） |
| `ollama` | deepseek-v4-flash:0731、deepseek-v4-pro:0813、deepseek-v4.1-flash | `ollama-deepseek-v4` | **UTC** 周一–五 12:00-18:00 · 2× / 1× |
| `xiaomi-token-plan-cn` | 该 provider 下的模型 | `xiaomi-mimo-v2-5-token-plan` | Asia/Shanghai 每天 08:00-00:00 · 1× / 0.8× credits |

> **`deepseek-account` 归入 `deepseek-v4` 的依据（2026-09-30 补）**：该 provider 是**鉴权包装层** ——
> 从 `@deepseek-ai/dsh-llm-deepseek` 导入 `Config` / `resolveAdapterOptions` / `registerDeepSeekProvider`，
> `discoverModels` 直接返回 `connection.models`，仅把鉴权头换成 `x-dsh-auth-token`。
> 计费为**余额充值制、非订阅配额制**：asar 内 `QUOTA_EXCEEDED_CODE="QUOTA"` 的注释为
> “exhausted account quota **or balance**”，`ACCOUNT_QUOTA_EXCEEDED_CODE` 指向 **billing page**；
> 官方价目 Deduction Rules 覆盖 topped-up / granted balance 且按峰谷倍率扣
> （<https://api-docs.deepseek.com/quick_start/pricing/>）。
> 曾属**漏项**：`src/client/ModelSelect.tsx:757` 早已特判该 provider 的排序与展示名，只有匹配层漏配。

> ✅ **已实现（2026-09-30）**：`publicHolidayDates` 现已接通 ——
> `catalog.ts`（声明 + `isIsoDate` 逐条校验真实日历日 + 去重升序）→ `matching.ts` / `schedule.ts`（类型）
> → `schedule.ts`（`isPublicHoliday`；`stateAt` 判全天 `offPeak`；跨午夜溢出由 `isPeakAt` 新参数作废）。
> **倒计时无需改搜索逻辑**：候选翻转点里本就含每天 00:00，节假日因此天然成为翻转点。
> 用例：`test/schedule.test.ts` 的「★ 法定节假日」一组（8 例）+ `test/catalog.test.ts` 的
> 「★ 法定节假日字段：白名单与校验」一组（5 例）。
> **不变量：插件不含任何硬编码日期** —— 节假日期与全部峰谷时刻都来自数据源，
> 上游改动后插件下次刷新即生效（`data/pricing.json` 随 release 重新同步，见 §2）。

**不显示**：`ollama` 下的 glm-5.3 / glm-5.3-flash / glm-5.2 / minimax-m3 / kimi-k3、
`ocg-1-chat` 的 omen-alpha、`opencode-go-chat` 的 MiMo / GLM / Space Bunny（Zen 平价结算，
无峰谷可继承 —— 2026-09-26 覆盖审计补记，依据 <https://opencode.ai/docs/zen/> 的 Pricing 表）、
`openrouter` 的 stealth/ox-alpha。

> 注意：`ocg`·`opencode-go`·`ocg-1` 的 **DeepSeek 系是显示**的（转售继承上游峰谷，见 §4.1）；
> 不显示的是它们的 **chat** 通道 —— 两者名字相近但定价模型完全不同。

### 4.4 防静默遗漏机制（2026-09-12 新增；2026-09-30 扩展到 schedule 子字段）

**根因**：漏掉 ocg 与之前的槽位遮蔽事故是**同一类 bug** —— 「缺少决策」被当成
「决策就是不做」：没注册 = 没 UI，不在数据源 = 不显示。两者都**静默退化**。

**2026-09-30 追加的教训**：同一个根因在**数据源形态**这一层又犯了两次 ——
`publicHolidayDates` 未声明被丢两周半（节假日的工作日误报峰价）、`promotion` 等新
period 名 + `allDay` 窗口未消费（已映射的 zai 系当场显示错倍率）。
**共同机制**：`parseProfile` 是**显式挑字段**构造的，数据源新增键/新取值不会报错，
只会悄无声息地少一层规则。原三层防护只管 provider/模型映射，**不管 schedule 子字段** —— 故补第 4 层。

四层防护：

1. **代码清单 + 守卫测试**：`UNMATCHED_BY_DESIGN`（`src/matching.ts`）要求每个
   已知 provider **要么有映射、要么写明理由**；`test/matching.test.ts` 断言清单
   理由非空、不与别名表冲突、且清单内的 provider 确实匹配不到。
   另有一条具名回归测试禁止 ocg 系再次静默消失。
   **已反向验证**：移除 `ocg` 映射后测试失败并提示「曾漏配」。

4. **★ 数据形态守卫**（`test/catalog.test.ts` 的「★ 形态守卫」一组，2026-09-30 新增）：
   直接遍历**包内快照**（`data/pricing.json`）做静态断言，把「静默丢弃」变成「必须登记」：
   - 每个 `schedule.*` 子键 ∈ 已消费集合 ∪ `IGNORED_SCHEDULE_KEYS`（每条附理由）；
   - 每个 `overrides[]` 键与窗口键同理（`startAt`/`endAt` 即在此登记为"已知未消费"）；
   - 每个 `overrides[].period` 取值必须能在该 profile 的 `periods` 里解析
     （解析不到 = `parseProfile` 会跳过该条 override，正是 zai promotion 的失败形态）；
   - 被 `parseCatalog` 整体丢弃的 profile id 必须在 `ALLOWED_DROPPED` 里附理由
     （当前 7 个：峰窗写成 `00:00-00:00` 的 base profile）。
   **已反向验证**：往快照里塞一个未知 schedule 键 → 该组立即失败并打印该怎么处理。
   与第 2 层互补：**这一层管「形态」，第 2 层管「映射」，两者都不靠人记得去看**。

2. **设置页实时覆盖表**：`settings.section` 的「模型峰谷倍率」页（§5.4）逐
   provider 列出模型与命中情况；**「整组零命中且无已知理由」的 provider 会被
   顶部告警高亮** —— 这正是 ocg 当初的形态。区分「整体零命中」（可疑）与
   「部分未命中」（正常，如同 provider 下混有非峰谷计价的模型），避免噪音。

3. **交付前穷举**（流程纪律，写入 AGENTS.md）：每次装机前打开设置页通读覆盖表，
   对每个「整体零命中」的 provider 逐一确认是「确实无峰谷定价」还是「漏配」。

> **为什么首选设置页而不是脚本**：它零依赖、读的是**运行时真实**的 provider×model
> （脚本只能读静态配置或依赖 Playwright 起浏览器），且用户自己也能随时查。

## 5. 显示规则

### 5.0 载体终案：**完整 fork 官方选择器 + 每行倍率徽章**（2026-09-12 二次修订）

**用户明确要求**在模型选择器**内部**看到各模型倍率。经技术核查：

- 官方 `@deepseek-ai/dsh-client-ui-model-selection`（**MIT**）注册
  `conversation.input.model` 时**不声明 `children`**，组件内 **0 处 `renderSlot`**
  → **内部没有任何扩展点**。
- 因此「在选择器里加一层」**只有一条路：完整重写该选择器**。

**决策**：采纳 fork 方案，但以**工程纪律**压制其风险：

| 风险 | 缓解 |
|---|---|
| 移植 402 行交互（键盘导航 / aria / portal 定位 / toast / effort / 加载与错误态）出错 → 又换不了模型 | **忠实移植**，不「简化」；逐项对照官方产物 |
| 依赖解析不出（图标 / react-dom） | 已核实官方 client 的 require 清单：`react` `react/jsx-runtime` `react-dom` `@deepseek-ai/dsh-client-ui-primitives` `@deepseek-ai/cordis` `@deepseek-ai/dsh-client-store` **均可解析**；图标名以官方实际使用为准 |
| 回归到「遮蔽自带 UI」 | 只替换**一个**槽位且**功能超集**；隔离实例逐条验证交互 |
| 官方后续更新不跟随 | 记录上游版本（`0.1.5-rc.1`）；升级时对照重移植 |

**保留** §5.1 的可加性徽章（`conversation.input.left`）：它是**免开菜单的随手可见**，
与本方案的「菜单内逐行对比」互补，不重复。

### 5.0.1 DSH 0.1.7-rc.2 适配审计（2026-09-25 审计 → 2026-09-26 实现并验证）

**审计基线**：DSH 源码 `dsh-v0.1.7-rc.2`（HEAD `477b4f4`）、官方 Desktop App `0.1.7-rc.2`，以及本机 `dsh-peakrate` `0.2.2` 的源码与构建产物。当前结论是：**Peakrate 的 host bundle 能被 Desktop inventory 看到并启用，但 client 选择器尚未证明兼容 0.1.7-rc.2；在完成本节的重基线与浏览器 E2E 前，不得把“bundle enabled”写成“UI verified”。**

#### 已确认的硬阻塞

| 位置 | 0.1.7-rc.2 事实 | Peakrate 0.2.2 现状 | 风险 |
|---|---|---|---|
| 客户端 primitive 导出 | 官方 selector 使用 `Icon*OutlineRegular`、`MenuSurface`、`StateDot`、`Toast`；安装的 `dsh-client-ui-primitives` 不再导出旧的 `Icon*Outline16/14` | `ModelSelect.tsx` 与 `SettingsSection.tsx` 仍 import 旧名称，`lib/client.js` 也保留旧引用 | client bundle 加载或首次渲染时得到 `undefined` 图标，核心选择器可能整块失败 |
| 模型目录状态 | `ModelDirectoryState` 新增/明确 `routable`、`retainedEffort`、`pending`；官方用 `pending !== null` 判定 busy，并在选中模型暂不可用时保留 effort 文案 | 本地 `DirectoryState` 只有较旧的字段；busy 主要看 `status === 'selecting'` | 选择中反馈、不可用模型的 effort、目录刷新边界与官方不一致 |
| 选择结果 | 官方 `select()` 返回 `Promise<RemoteResult<void> | undefined>`，错误保留 `error.code/message`，并处理 `session/writer-held` | 本地注入面把它压成 `Promise<boolean>`，再用目录错误文本兜底 | 丢失官方错误语义；可能把失败显示成普通 toast 或错误关闭菜单 |
| Provider 排序 | 官方对 `state.groups` 做 `toSorted`，固定 `deepseek-account`、`deepseek-official`、其他 provider 的顺序 | fork 直接按 `state.groups` 遍历 | Desktop/Web 的目录顺序可能与官方不同，回归对照无法成立 |
| 设置卡片 slot | 0.1.7-rc.2 的 Plugin Manager 使用 `plugins.item`、`plugins.bundle.config`、`plugins.row.config`；bundle 配置 key 是 npm 包名 | 仍注册 `settings.plugin.item`，且使用旧的 `settings.installSection` 契约 | 0.1.7 没有该旧 slot/安装 API 时，卡片不渲染或注册链断裂 |
| host 设置写入 | 当前设置面使用 `configForms` / `settings.mutate` 与 revision fencing | host 仍按旧 `installSection(setSource/onChange)` 形态维护 `live` | 配置编辑、保存、冲突处理不能直接沿用旧实现 |

#### 结论与目标实现

1. **不要在旧 fork 上做“换图标名 + 改几个字段”的增量修补。** 先以 0.1.7-rc.2 官方 `dsh-client-ui-model-selection` 的 `ModelSelect.tsx`、`directory.ts`、`slots.ts` 和 `index.ts` 为基线重做移植，再只叠加 Peakrate 的行内倍率/倒计时增量。这样才能保留官方的 `MenuSurface` 定位、键盘与焦点、`aria-*`、loading/error/retry、pending 行内 spinner、不可用模型处理、`RemoteResult` toast、`routable/retainedEffort` 和 provider 排序。
2. **状态与选择契约必须整体升级**：`DirectoryState` 对齐官方 `ModelDirectoryState`（至少补 `routable`、`retainedEffort`、`pending`）；`select()` 保留 `RemoteResult<void> | undefined`，不要转成 boolean；`busy` 以 `pending` 为准；effort 标签在当前模型暂时不在目录时使用 `retainedEffort`。
3. **重做设置载体**：把 `settings.plugin.item` / `installSection` 迁移到当前 Plugin Manager 的 `plugins.bundle.config`，key 使用 bundle 包名 `dsh-peakrate`（不是 host 配置 namespace `peakrate`）。页面按当前 `PluginConfigViewProps` 的 `view: 'summary' | 'page'` 与 `form` 契约渲染；Host 配置写入改走当前 `configForms`/`settings.mutate` 与 revision fence。`peakrate` namespace 仍可作为 host schema 的配置 id，但不能再把它误当成 UI slot key。
4. **保留 CJS loader，但重新核对 module graph**：当前 `dsh-client-modules` 仍以 `window.__ModuleLoader__.load({ id, factory })` 的 CJS factory 加载普通 client bundle，因此现有 wrapper 方向正确；重基线时必须逐项核对 `@deepseek-ai/*` baseline/external、chunk、factory 导出和 source map，不以 0.1.5 的 externals 清单为契约。
5. **区分 normal bundle 与 dynamic runner 的 priority 规则**：当前 `ui-slots` 的静态 slot core 仍支持显式 shadow priority，`conversation.input.model` 也仍是 `single` + `shadows-shipped-ui`；普通 `dsh-client-modules` bundle 应继续验证/保留 `priority: -1`。只有真正经 `cordis-client-runner` 动态装载的 package 才适用其“自动分配更低 priority、不要手传 priority”的规则，不能把两条 lane 混写。
6. **功能超集门禁**：重基线后的替换器必须逐项通过官方 0.1.7-rc.2 的模型选择、effort 选择、pending/失败 toast、键盘导航、portal/滚动/缩放定位、外部点击与失焦关闭、无 Session/子代理隐藏行为；在此之上再验证每个模型行的倍率徽章、当前模型倒计时、无匹配模型不渲染，以及 composer 工具行的追加徽章。

#### 迁移与验证顺序

1. 在隔离 profile 用 0.1.7-rc.2 官方包建立“官方 selector-only”基线，记录真实 DOM、键盘路径、网络请求与 console/pageerror。
2. 重基线 Peakrate client bundle；先跑 typecheck、构建产物契约和纯函数测试，再跑隔离浏览器 E2E；不通过前不写入 Desktop profile。
3. 迁移设置卡片到 `plugins.bundle.config`，验证 bundle 页面能打开、配置可保存、revision 冲突不会覆盖新值；再验证 `peakrate` host namespace 的 live config 与页面显示一致。
4. 最后才在 Web 与官方 Desktop profile 启用；两边都用独立 profile、独立锁文件/依赖图和可回滚备份。Desktop host inventory 通过不等于 client E2E 通过，必须分别记录。
5. 失败时优先退回只注册 `conversation.input.left` 的追加式徽章，暂时不注册 `conversation.input.model`；不得以一个残缺替换器继续遮蔽官方核心 UI。

**本节状态（2026-09-26 更新）：已实现并验证。**

- **六条硬阻塞全部证实为真**（逐条对照 `dsh-v0.1.7-rc.2` 源码），且**在上线前就已实际爆发**：
  用户 web profile（0.1.7-rc.2）的启动日志里是
  `TypeError: settings.installSection is not a function`（host fiber 加载失败），
  client 侧则因旧图标名在 render 期得到 `undefined`。旧版 `0.2.2` 在 0.1.7 上是**坏的**。
- **两处措辞需修正（审计结论仍是「要重基线」，只是理由更准确）**：
  1. 「安装的 `dsh-client-ui-primitives` 不再导出旧名」——该包**并不作为独立目录安装**：
     DSH 前端 shell（`dsh-web-frontend` 的产物）把它注册为 baseline 模块，client 插件在
     运行时按名 require。事实不变（`Icon*Outline16/14` 在 0.1.7 的导出面上为 0），
     但排查时不要去找那个目录。
  2. 「`DirectoryState` 至少补 `routable`」——**composer 座并不读 `routable`**（官方也只有
     `/model` 弹窗消费它）。本插件不 fork 弹窗，故只补 `retainedEffort` 与 `pending` 即可；
     声明用不到的字段只会掩盖真实依赖面。
- **验证证据（隔离 profile `peakrate-test`，0.1.7-rc.2，端口 3099，Playwright 无头）**：
  ① `pageerror` / `console error` **均为 0**；
  ② fork 的选择器正常渲染并打开（根面板两项 → 钻进模型列表）；
  ③ 每行倍率徽章正确（`DeepSeek-V41-Flash 1× · 1d 19h`、`MiMo-V2.5 1× credits · 10h 12m`、
     `GLM 5.3 Flash 0.5× · 9h 12m`），未匹配行（`ox-alpha` / `Kimi K3` / chat 通道模型）**什么都不显示**；
  ④ **真的切了模型**：点 `DeepSeek-V41-Flash` → 触发器由 `Space Bunny Free` 变为
     `DeepSeek-V41-Flash`，composer 工具行随即出现徽章 `1× · 1d 19h`（追加式呈现与 fork 互补，实测成立）；
  ⑤ 同一时刻不同时区的倒计时**各自不同**：DeepSeek（Asia/Shanghai）`1d 19h` vs
     Ollama（UTC）`2d 6h` vs xiaomi（北京时每日）`10h 12m` —— 这是本插件区别于 DeepSeek 专用插件的核心证据；
  ⑥ 配置页：`[data-plugin-config]` 区渲染、`#dsh-peakrate-refresh-interval` 字段可编辑、
     覆盖表 9 行且**无 ⚠ 告警**、`Save` / `Refresh now` 可用。
- **交付前「覆盖穷举」审计抓到一处真实缺口（已修）**：实机覆盖表把 `opencode-go-chat`
  标成「整组零命中且无理由」——即 2026-09-12 那条教训的同一形态（缺少决策 = 静默漏配）。
  查证 `https://opencode.ai/docs/zen/` 的 Pricing 表：Zen 按 token **平价**结算、没有
  peak/off-peak 条目（含限免 stealth 模型），即**上游本身没有时段倍率可继承** →
  按流程写入 `UNMATCHED_BY_DESIGN`（附依据链接与「与 `opencode-go` 的区别」说明），
  复查后告警归零。
- **仍属未跑/未证的边界**（如实记录，不默认没问题）：
  - 配置页的**保存写盘**未在本环境验证：隔离 profile 的首启告示 ack 写不进去
    （`The acknowledgement could not be saved`），说明该 profile 的配置文档写入受限；
    因此「改数值 → Save → 落盘 → 重载仍在」这条链**只验到字段可编辑与控件存在**。
  - Web 中文界面下的文案未在本次 E2E 截图取证（仅英文界面取证）；双语键集由
    `test/i18n.test.ts` 静态强制。
  - 官方 Desktop App（`0.1.7-rc.2`）与 Linux/Windows 未验证。

### 5.0.2 DSH 0.4.0-rc.1 兼容收尾（已定案，决议见下方）

- **基线核对**：npm dist-tag `next` = `@deepseek-ai/dsh@0.4.0-rc.1`（2026-12-26T16:31:22Z），依赖 `cordis@~4.3.0`（已发布 `4.3.0`）与 `schemastery@~3.21.0`（已发布 `3.21.0`）。相对 `0.4.0-alpha.1`（cordis `4.2.2-alpha.3` / schemastery `3.20.2-alpha.3`），这两个宿主键从 prerelease 转为稳定版，已被现有 `>=4 <5` / `>=3 <4` 双模式覆盖；`dsh-client-ui-model-selection@0.4.0-rc.1` 相对 `0.4.0-alpha.1` 仅 `index.ts` 4 行变化（CommandUi 类型包改名 + `scope.get('commandUi')` → `scope.commandUi`），`ModelSelect.tsx` / `slots.ts` / `directory.ts` 零变化。
- **peer 双兼容**：`package.json` 的 `peerDependencies` 追加 prerelease 分支 —— cordis `>=4 <5 || >=4.2.2-alpha.1 <5`、schemastery `>=3 <4 || >=3.20.2-alpha.1 <4`，并新增可选 peer `@deepseek-ai/dsh`：`>=0.1.7-rc.2 <0.4.0-0 || >=0.3.0-alpha.1 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0`（拒绝 `0.5.0-alpha.1`）。默认与 `includePrerelease: true` 双模式实测均通过。
- **`remote.session` 服务键**：0.4 的 cordis（`4.2.2-alpha.3` 与 `4.3.0` 均同）把注入名与提供方键中的 `.` 归一化成 `:`（官方 inject 改为 `remote:session`），而 0.3.x（cordis 4.0.2 / 4.2.1）无归一化且要求**每个** inject 键都有实现。实测双列 `remote.session` + `remote:session` 会让 0.3.x client fiber 静默停在 INACTIVE，故**保留单个 `remote.session`** 实现双兼容，并在 `test/bundle-contract.test.ts` 钉死禁止双列。
- **ModelSelect 差异（背景记录；最终采用下方方案 C，见 [issue #2](https://github.com/log-li/dsh-peakrate/issues/2)）**：官方 `0.4.0-rc.1` 的 `conversation.input.model` 新增 `label` / `teamIcon` / `options` / `pane` 四个子槽、`resolveText`、`useProjection` / `useMobile` / `useDocumentPortal`、`MenuGroup` 与菜单内模糊搜索（`@deepseek-ai/dsh-util-text-search`）、catalog badge 文案、详情面板与移动端紧凑触发；官方 `modelSelectable()` 也允许 `continuable` 子代理。本插件 fork 仍基于 `0.1.7-rc.2`（与 rc.1 官方 `ModelSelect.tsx` 差异约 1162 行增改），属破坏性重 fork 差异。
- **rc.1 无头 web shell 实测**：孤立 profile 加载零控制台/pageerror，`conversation.input.left` 徽章、`/peakrate/catalog`（200，20 profiles）与 `plugins.bundle.config` 设置卡片正常；根面板与菜单能打开、Escape 可关；与「禁用插件」对照组一致，隔离 profile 无模型目录时两边均显示「No models available.」。**仍需人工肉眼确认**的是：有真实模型目录时菜单内逐行倍率徽章、rc.1 四个子槽与搜索/Team/移动端视觉、以及实际切换模型。方案 A（以 rc.1 官方为基线完整重 fork，约千行级，功能超集最稳，需双版本分支或运行时适配器）与方案 B（现有 fork 补四子槽声明 + `renderSlot`/`resolveText` 透传，约几十至百行，保留 0.3.x，但仍缺搜索/Team/移动端，非完整超集）均未采纳；最终决议见下条。
- **后续决议（2026-12-27，PR #3）**：采用**方案 C** —— 通过官方 `conversation.input.model.label` 内联子插槽贡献倍率徽章，零遮蔽；`supportsModelLabelSlot()` 按 `slots.spec()` 确定性判定，无该子插槽的宿主才回退到 `0.1.7-rc.2` fork。

### 5.0.3 DSH 0.4.0-rc.2 兼容收尾与 0.4.0 稳定版（2026-12-29）

- **基线**：npm `next` = `@deepseek-ai/dsh@0.4.0-rc.2`（2026-12-29T11:51:58Z），`cordis@~4.3.0` / `schemastery@~3.21.0` 与 rc.1 相同；五个相关 `@deepseek-ai/dsh-client-*` 包相对 rc.1 **只有 `package.json` 版本号变化**，零代码差异。
- **隔离实测**：canary `next` 门禁全绿（双模式 peer、normal/legacy 安装、typecheck、build、221 项单测）；0.4.0-rc.2 隔离 web shell（独立 profile 与端口）零 console/pageerror，`conversation.input.model.label` 在 trigger / 根面板 / 选项行渲染官方名 + 原 badge + 倍率徽章，未匹配模型不追加徽章，composer 工具行徽章同在；0.1.7-rc.2 隔离 web shell 确认为 fork 回退路径且菜单逐行倍率正常。0.3.0-rc.2 已声明该子插槽，因此同样走官方 label 路径（非 fork）。
- **两个验证基础设施修复**：`scripts/dsh-canary.mjs` 改为按 npm 默认 semver 解析宿主范围、不再回退 `includePrerelease`（此前 `cordis@4.3.1-alpha.1` / `schemastery@3.21.1-alpha.1` 发布后，`includePrerelease: true` 会选中它们并让 normal peer install `ERESOLVE`；显式预发布范围仍按默认语义命中预发布）；`test/bundle-contract.test.ts` 的 ModelLabel 测试用假时钟钉死 Monday 13:00 UTC，避免峰时窗口下断言 `1×` 偶发失败。

### 5.1 载体（历史）：**可加性槽位，不遮蔽自带 UI**（2026-09-12 首次修订）

**原方案「替换模型选择器」已被否决并废弃。** 理由（实机事故）：

- `conversation.input.model` 是 **single + `replaceRisk: shadows-shipped-ui`** 槽位，
  注册即**遮蔽自带选择器**；而本插件当时的替换实现是残缺的（只有简单菜单，
  没有 effort 选择、没有加载/错误态），**直接导致用户无法切换模型**。
- 教训：**「能替换」不等于「应该替换」**。用残缺实现接管核心交互入口，
  是把测试风险转嫁给用户的日常工具。

**现方案**：注册到 **`conversation.input.left`**——list 槽位、`replaceRisk: none`、
composer 工具行左侧（紧邻模型选择器），用**自己的 id** 做纯追加，不碰任何自带 UI。

| | 原（废弃） | 现 |
|---|---|---|
| 槽位 | `conversation.input.model` | `conversation.input.left` |
| 类型 | single · shadows-shipped-ui | **list · replaceRisk: none** |
| 注册键 | `name` | **`id: 'peakrate'`**（自有 id = 追加） |
| 数据来源 | 构建期注入快照 | **只读共享 `ctx.modelDirectories`**（官方服务，与自带选择器同一实例） |

### 5.2 显示内容

| 位置 | 内容 |
|---|---|
| composer 工具行左侧（当前模型已匹配） | 倍率徽章 **+ 倒计时**，如 `⚡2× · 2h30m 后切换` |
| hover | 精简详情：**当前时段名 + 倍率对照（峰 x× / 谷 y×）+ 核验日期** |
| 当前模型未匹配 | **什么都不显示**（渲染 null，无占位、无灰字） |

补充约定：

- 徽章文案与倍率**原样取自数据源**（`2×`、`0.5× credits`、`1× credits` 等），
  插件不自行换算或改写单位
- 倒计时格式：`<1h` 用 `Xm`；`<24h` 用 `Xh Ym`；`≥24h` 用 `Xd Yh`

**涨跌方向（2026-09-12 新增）**：倒计时后附 `↑`（之后**变贵**）/ `↓`（之后**变便宜**）。
动机：单看倒计时只知道**何时**变，不知道**变成什么** —— `2×→1×`（降价）与
`1×→2×`（涨价）的数字没区别。实现：从两侧徽章抽数字倍率比较
（`parseMultiplier`，支持 `2×` / `0.5×` / `1× credits`）。

**不猜**：任一侧徽章不含数字（如活动态的 `Campaign`）→ **不显示箭头**。
完整目标态（`Xh 后切换，转为 <时段名>（<徽章>）`）放在 tooltip 里。
- 每 30 秒重算一次，保证倒计时新鲜

### 5.4 插件配置区（`plugins.bundle.config`，追加式，2026-09-26 随 0.1.7 重做）

**现方案（0.1.7-rc.2）**：配置区注册到 **`plugins.bundle.config`**，**key = npm 包名
`dsh-peakrate`**（不是 host 配置命名空间 `peakrate`）。它渲染在**本插件在「插件」面板里的
详情页**上（描述与行列表之间），内容为：可编辑的后台刷新间隔 + 实时覆盖表 + 目录来源与
「立即刷新」。

**为什么必须换**：0.1.5 时代用的 `settings.plugin.item` 槽位与
`ctx.settings.installSection(ctx, ns, schema, entry, hooks)` 安装 API 在 0.1.7 **已被删除**。
删除的后果**不是报错而是静默**：往不存在的槽位注册，`slots.inject` 只是等一个永不声明的
槽位 —— 卡片直接消失，看起来与「漏注册」一模一样。

**0.1.7 的两条新契约**（实机 + 源码确认，细节见 AGENTS.md 的「DSH 0.1.7 起…」条）：

| 事项 | 0.1.7 的做法 |
|---|---|
| settings 命名空间 | **模块导出 `Config`（schemastery schema）就是注册本身**；命名空间 = profile 里 loader entry 的 `id`（本项目 `peakrate`）。`settings.describe()` 取的是 `entry.fiber.runtime.Config` |
| 界面可编辑 | 字段必须标 `.volatile()`：校验时解析为**稳定引用**（`{ get() }`），用户在界面保存后由 loader 直接写入该引用并发 `ctx.on('loader/volatile-update', …)` → 本插件重读并即时生效，**无需重启** |
| 表单控件 | 官方 `@deepseek-ai/dsh-client-ui-primitives` 的 `SettingsForm` / `SettingsFormModel` / `SettingsValueField`（分阶段草稿，只有 Save 才写成一次 revision 围栏内的变更）；数据面用 client 服务 `configForms.get('peakrate')` |

**当前只暴露 `refreshIntervalHours`**：它 host 侧即时生效。`enabled` 仍可写在
`cordis.patch.yml`（改它需要重新装载，属「重挂」语义），而「停用插件」在界面上由
插件面板自身的开关承担 —— 因此不再重复做一个不会即时生效的开关。

**历史（0.1.5 时代，已废弃）**：曾注册 `settings.plugin.item`（key = settings 命名空间），
由 host 调 `installSection` 声明命名空间；其钩子契约是「`setSource` 只交接一次、`onChange`
才是变更信号」。该 API 与槽位在 0.1.7 均已不存在 —— 保留在此仅作决策留痕，**不要再照抄**。

### 5.3 功能取舍（诚实记录）

**已恢复**（2026-09-12 二次修订）：模型选择器**每一行**的倍率徽章——通过
§5.0 的 fork 方案实现。曾因「替换选择器导致换不了模型」而放弃，现以
忠实移植 + 隔离验证的方式重新采纳。

**两级呈现**：
- **工具行徽章**（`conversation.input.left`，追加式）：免开菜单即见当前模型倍率与倒计时；
- **菜单内逐行徽章**（fork 的选择器）：展开菜单时对比各模型当前峰谷，选型时直接可比价。

## 6. 配置（完整）

```yaml
- id: peakrate
  name: dsh-peakrate
  config:
    enabled: true                 # 总开关
    refreshIntervalHours: 24      # 后台刷新间隔（0 = 不自动刷新）
    cachePath: ~/.dsh/dsh-peakrate/pricing.json
    catalogUrl: https://offpeakclock.com/pricing.json   # 可换镜像/自建
    providerAliases:              # 覆盖/补充 provider 别名
      ocg: Ollama                 # 例：把自建聚合路由指到某个 profile provider
    modelMappings:                # 覆盖/补充模型归属
      - provider: ollama
        match: "^deepseek-v4"     # 正则或前缀
        profile: ollama-deepseek-v4
    customProfiles: []            # 自定义 profile（新增或按 id 覆盖内置快照条目）
```

`customProfiles` 条目结构与 §3 的 `RateProfile` 一致（可只给 id + 需要覆盖的字段）。

## 7. 技术架构

**形态**：DSH bundle 插件（`package.json` 声明 `dsh.bundle.patch: ./cordis.patch.yml`）
+ client 半边（`dsh.client.platform: web`），加入 profile 的 `dsh.profile.bundles` 即生效。

**零 npm 依赖**：时区与时段计算全部用原生 `Intl` + `Date` 实现（参考
`dsh-quota-panel` 的零依赖做法），不引入 luxon/date-fns 等。

模块划分（初步）：

```
dsh-peakrate/
├── package.json          # dsh.bundle.patch + dsh.client.platform
├── cordis.patch.yml      # 挂载自身
├── data/pricing.json     # 内置快照（构建期从数据源同步）
├── src/
│   ├── index.ts          # host：配置、拉取/缓存、对外提供 profile 数据
│   ├── schedule.ts       # 纯函数：currentPeriod / minutesUntilSwitch（可单测）
│   ├── matching.ts       # 纯函数：provider 别名 + 模型归一化 → profile（可单测）
│   └── client/
│       ├── index.tsx     # 替换模型选择器，渲染行内徽章 / 倒计时 / hover 详情
│       └── style.css     # 仅用 --dsw-* 设计 token
└── test/                 # 纯函数单测 + 匹配表快照测试
```

**关键 API**：模型目录走官方 `ctx.modelDirectories.directoryFor(sessionId)`
（与自带 `/model` 弹窗共享同一 `ModelDirectory`，参考 `dsh-model-picker`），
不自行枚举 provider 配置。

**host ↔ client 数据通路（2026-09-12 补记）**：DSH 的 host 树与 client 树是
**两套独立 cordis 实例**，client 侧**拿不到** host 的 `ctx.get('peakrate')`。
因此 profile 数据的供给方式是：

| 半边 | 职责 |
|---|---|
| host（`CatalogStore`） | 内置快照 / 本地缓存 / 远端刷新与降级；**权威数据源** |
| client | **自带一份构建期注入的快照**（`__PEAKRATE_PROFILES__`，由 `scripts/build-client.mjs` 烤进 bundle），保证 UI 立即可用 |

注册 slot 时必须传 `inject: () => ({ peakrate: DEFAULT_FACE })` 提供注入面，
否则组件读不到数据、**UI 一个徽章都不显示**（见 §13 的缺陷记录）。
若将来需要把 host 的刷新结果下发到 client，须另加 host↔client RPC 通道。

## 8. 边界与失败模式

| 场景 | 行为 |
|---|---|
| 首次安装、无网络 | 用内置快照，功能正常 |
| 远端拉取失败 / 超时 | 记日志，沿用缓存或快照；UI 不报错 |
| `schemaVersion` 不支持 / profiles 为空 | 丢弃本次结果，沿用上一份可用数据 |
| 模型匹配到多个 profile | 按 provider 别名精确命中；仍歧义时取 `defaultProfile` 之外**第一个匹配**并在日志告警（不猜） |
| 跨日 / 跨周末切换 | 由 `minutesUntilSwitch` 单测覆盖边界（周五末段、周日夜、窗口间隙） |
| 时区差异 | 一律按 profile 自带 `timeZone` 计算，与用户本地时区无关 |
| 子代理会话 | 与自带行为一致，不启用模型切换相关 UI |

## 9. 参考实现与许可

| 参考 | 借什么 | 许可 |
|---|---|---|
| `future007s/dsh-peak-indicator` | 峰谷判定 `currentPeriod`、倒计时格式化、徽标渲染思路 | MIT |
| `genius-alray/dsh-model-picker` | 模型选择器替换、`ctx.modelDirectories` 用法、行渲染结构 | MIT |
| `a1073097082/dsh-model-search` | 选择器增强的挂载方式（备选方案） | MIT |
| `wenzetan/dsh-quota-panel` | 零 npm 依赖 + provider 自动发现 + 双面插件结构 | MIT |
| `songoao25/dsh-bottom-info-bar` | provider/模型识别与三态展示思路 | MIT |

**不复制代码**：仅借鉴结构与算法思路；本项目自行实现，必要时在文件头注明灵感来源。

## 10. 测试与验收

**单测**（纯函数，不依赖 DSH 运行时）：

- `schedule.ts`：五类边界——两个峰时窗口内、窗口间隙、周末全天谷、
  周五末段跨周末、周日结束回峰时；以及 UTC 与 Asia/Shanghai 两种时区下的同一时刻判定
- `matching.ts`：provider 别名命中/未命中、`:` 后缀剥离、V4 系宽松归属、
  无匹配返回空、config 覆盖优先级

**构建产物契约**（`test/bundle-contract.test.ts`，从 `lib/client.js` 验证）：

- 三处注册齐备：`conversation.input.left` / `conversation.input.model` / `plugins.bundle.config`
- 旧槽位回归：**不得**再注册 0.1.7 已删除的 `settings.plugin.item`
- 组件归属：三处分别挂 `PeakrateChip` / `ModelSelect` / `PeakrateSettings`（防「注册对了但组件挂错」）
- primitives 取用名守卫：产物里从 `@deepseek-ai/dsh-client-ui-primitives` 取的每个名字都必须
  在 `src/client/primitives.d.ts` 里有声明，且不得出现 `Icon*Outline16/14` 旧名
- 遮蔽槽位纪律：除 `INTENTIONALLY_SHADOWED` 清单外不得注册 shadowing 槽位；清单项必须写理由；
  接管 single 槽位必须 `priority: -1`

**验收（隔离 profile + Playwright 无头；2026-09-26 全部通过）**：

1. 模型选择器**可用**：能打开、能钻进模型列表、能切换模型、切换后触发器更新
2. 菜单内每行显示该模型此刻的倍率与倒计时；**未匹配的模型什么都不显示**
   （`ox-alpha` / `Kimi K3` / Ollama 下的 GLM / chat 通道模型实测为空）
3. composer 工具行的当前模型徽章仍在（与菜单呈现互补；切换后实测出现）
4. 同一时刻**不同时区各自正确**：DeepSeek（北京时）`1d 19h` vs Ollama（UTC）`2d 6h`
   vs xiaomi（北京时每日）`10h 12m`
5. 配置区（插件面板 → 本插件详情页）：覆盖表正常、**无 ⚠ 告警**、刷新间隔字段可编辑、
   `Save` / `Refresh now` 可用
6. **通读完整渲染输出**（不只检查字段）：菜单分组顺序（DeepSeek → xiaomi → Z.ai →
   openrouter → Ollama → opencode-go 系）、无重复行、无残留占位
7. **控制台 `pageerror` 与 `console error` 均为 0**

**未验证（如实标注）**：配置保存的**落盘链**（隔离 profile 写入受限）、官方 Desktop App、
Linux/Windows、中文界面下的实机文案。

## 11. 已实现/未决项

### 11.1 campaign 活动窗口（2026-09-12 **已实现**，原为 deferred）

**数据形态**（原 spec 漏看了）：活动窗口不在顶层 `campaign` 字段，而在
**`schedule.overrides`**：

```json
"schedule": {
  "timeZone": "Asia/Shanghai",
  "peakDays": [1,2,3,4,5],
  "peakWindows": [{ "start": "14:00", "end": "18:00" }],
  "overrides": [{
    "period": "campaign",
    "startDate": "2026-09-03",
    "endDate": "2026-09-20",
    "days": [0,1,2,3,4,5,6],
    "windows": [{ "start": "23:00", "end": "09:00" }]
  }]
}
```

对应 `periods.campaign`（第三种时段态）：`name` / `status` / `badge`（如 `"Campaign"`）/
`detail` / `tone: "special"`。

**判定规则**：**override 优先于常规峰谷** —— 当「当前日期落在 `[startDate, endDate]`
（按 profile 时区，闭区间）**且** 当天星期在 `days` 内**且** 当前时间落在任一
`windows`（start 含、end 不含）内」时，状态为 `campaign`；否则退回常规判定。

**跨午夜窗口归属「开始日」**（2026-09-12 修正，独立 review 指出）：
`23:00-09:00` 这类跨午夜窗口，其**凌晨段 `[00:00, end)` 归属窗口的*开始日*** ——
日期区间与 `days` 都按开始日判定，与常规窗口的 `isPeakAt`（prev-day spill）语义一致。

原实现按**落点日**过滤，导致两个偏差（已修）：
- 真实 Z.ai 数据（23:00-09:00，09-03~09-20）实际生效成 `09-03 00:00 ~ 09-21 00:00`，
  即**两端各偏一天**：区间首日凌晨被误算作活动，末夜的凌晨段被午夜截断。
  修正后为 `09-03 23:00 ~ 09-21 09:00`。
- `days` 为子集时（如仅周五），跨午夜活动的**后半段静默失效**。

**数据校验约束**（`catalog.ts`，2026-09-12 加固）：
- override 窗口**丢弃 `start === end`** —— 否则跨午夜分支
  `minutes >= start || minutes < end` 恒真 → **24/7 全天生效**。
  （远端 pricing.json 是运行时拉的，属真实坏数据面。）
- `startDate` / `endDate` 必须是 `YYYY-MM-DD`（正则校验）—— schedule 层用字符串比较，
  非此格式会静默错判区间。

**为什么当初误判为「0 命中」**：只查了顶层 `campaign` 字段，没看 `schedule.overrides`。
又一次「**没找到 ≠ 不存在**」——与 §4.4 的 ocg 漏配是同一类错误。

### 11.2 明确不做

- **单价与花费计算**：本插件只显示倍率与倒计时，不显示金额。
- **非数据源覆盖的 provider**：不显示；若将来数据源扩充或用户用 `customProfiles`
  自建，可自然生效。

### 11.3 已知未消费的数据形态（2026-09-30 登记，均有守卫盯着）

这些形态**在数据源里存在但插件不消费**，且都已在 `test/catalog.test.ts` 的形态守卫里登记理由 ——
出现新形态会直接让测试失败，不致重演「静默丢两周半」。

| 形态 | 当前处理 | 理由 / 影响 |
|---|---|---|
| `overrides[].startAt` / `endAt`（ISO 带时刻） | 显式跳过该条 override | override 只按**日粒度**（`startDate`/`endDate` 字符串比较）生效；消费时刻粒度要连带改倒计时扫描的时间语义。 **⚠️ 修正（第三轮 review 2026-09-30）**：原文写「带此形态的 profile 均未映射 → 无用户影响」，**不准确** —— `bai` 别名已在 `DEFAULT_PROVIDER_ALIASES` 注册（`'bai': 'B.AI'`），用户自定义 `modelMappings` 即可命中 `bai-deepseek-v4`；且该 profile 的 `campaign30`（`0.3×`，`startAt: 2026-09-25T15:00+08:00`、**无 `endAt`**）在快照里**仍然生效**。准确表述：**默认映射不含 bai 系，故开箱无影响；但用户配置可达，届时该活动价会被漏掉**。完整消费（时刻粒度）列入待办。<br>**不要用「取日期部分」的半消费**：`startAt` 落在 15:00，按日粒度取会让活动**提前 15 小时**开始，属另一种错误显示 |
| `schedule.dayTimeZone` | 忽略 | 语义是「**星期几**按哪个时区判」，可与 `timeZone`（窗口时区）不同。当前仅 `above-deepseek-v4` 带（`Asia/Shanghai` vs `UTC`），该 provider 无别名 → 无用户影响。消费它需把 weekday 的来源时区参数化（触及 `stateAt` 与倒计时扫描） |
| `schedule.sourceWindows` / `windowName` / `sourceTitle` / `sourceNote` | 忽略 | 数据源自带 widget 的展示文案，插件自行渲染倍率，不需要 |
| `periods[].status` / `periods[].tone` | 忽略 | 同上：数据源 widget 的实时状态文案与配色提示（第三轮 review 补登记，原守卫只遍历 `schedule.*`，漏了 period 定义体） |
| profile 顶层 `title` / `subtitle` / `kicker` / `shortName` / `slug` / `product` / `temporary` | 忽略 | 同上：站点/widget 展示字段，插件不使用 |
| profile 顶层 `accountBenefit` | 忽略 | Z.ai 账号权益说明文案（原文明确 "this is not a price multiplier"）—— 不参与倍率判定 |
| `schedule.publicHolidaySource` | 忽略 | 节假日清单的出处链接（gov.cn）；profile 已有 `source`/`verifiedAt`，UI 未展示 |
| **跨时区「前一日节假日」的 ±1 天** | 按节假日时区取前一日 | `stateAt` 用 `addDays(holidayDate, -1)` 判「前一天是否节假日」，而 `holidayDate` 属于节假日时区、跨午夜窗口的溢出归属却按 **profile 时区**的前一日 —— 两时区日界错位时段内会差一天。当前**不可达**（`deepseek-v4` 的 UTC 窗口不跨午夜；另三家的节假日时区 = profile 时区），故未改代码，仅登记 |
| **多促销重叠时的裁决** | 取**数据序首条** | `zai-glm-5-3-flash` 的 `campaign`（23:00-09:00）与 `promotion`（全天）在夜间同时生效 → 取列表中靠前的那条（显示其自身 badge）。两种取义都成立（2× quota 与 0.5× credit 本就并行），策略在此登记，避免被误认为随机 |
| 扫描上界 10 天 | 固定值 | 当前最长连续常数状态段 ≈9 天（春节连假）。上游若出现更长连假须同步上调，否则倒计时退化为 `Infinity` → UI 只剩「此刻」行（不崩，只丢信息） |

## 12. 实现阶段

1. **骨架**：包结构、`cordis.patch.yml`、内置快照同步脚本、纯函数模块 + 单测
2. **数据层**：拉取/缓存/校验/降级，`customProfiles` 与覆盖配置
3. **匹配层**：别名表 + 归一化 + 命中表单测
4. **UI 层**：替换选择器、行内徽章、当前行倒计时、hover 详情、手动刷新
5. **验证**：装进 web profile 实机验收（§10），并按项目规则做独立模型家族 review

## 13. 变更历史

### 2026-12-29 — 0.4.0 稳定版（基于 rc.2 完整 E2E，双兼容 0.3.x）

- 全量 E2E 零跳过：221 项单测、canary `next` 全绿、覆盖穷举审计（兼容 0.3/0.4 新设置表与首启引导）；0.4.0-rc.2 / 0.3.0-rc.2（官方 label 子插槽）与 0.1.7-rc.2（fork 回退）隔离 web shell 均完成真实模型目录下的模型对话、徽章/悬停卡、设置页编辑保存、离线快照回退与中英 i18n 验证，控制台错误 0；版本升至 `0.4.0`，`release.yml` 稳定 tag 走 `npm publish --provenance`（`latest`）。

### 2026-12-29 — 0.4.0-rc.2 兼容验证与门禁修复（双兼容 0.3.x，未发布）

- 详见 §5.0.3：rc.2 相对 rc.1 无客户端代码变化；canary `next` 全绿、0.4.0-rc.2 与 0.1.7-rc.2 隔离无头 web shell 通过；修复 canary 预发布解析与时钟相关单测抖动；同步 README / CHANGELOG 并将版本置为 `0.4.0-rc.2`。

### 2026-12-27 — 0.4.0-rc.1 兼容收尾（双兼容 0.3.x，未发布）

- 详见 §5.0.2：核对 dist-tag `next` = `0.4.0-rc.1`（cordis `4.3.0` / schemastery `3.21.0`）；同步 `package-lock.json` 与文档；双环境全门禁 + Cordis 宿主探针 + 无头 web shell 对照组验证通过；`ModelSelect` 最终采用 `conversation.input.model.label` 内联贡献方案（PR #3，[issue #2](https://github.com/log-li/dsh-peakrate/issues/2)）。

### 2026-12-25 — 0.4.0-alpha.1 兼容分支草稿（双兼容 0.3.x，未发布）

- 扩展三个 peer 依赖范围并通过双模式 semver 矩阵实测；确认 `remote.session` 单键为正确双兼容写法、双列会破坏 0.3.x；同步 README / AGENTS.md / 契约测试；`ModelSelect` 0.4 差异最终采用 `conversation.input.model.label` 内联子插槽方案（见 §5.0.2 决议，PR #3）。

### 2026-09-30 — 补 `deepseek-account` 映射 + hover 卡背景 + 记录节假日缺口

- **决策 1（补映射）**：用户报 DSH 的「DeepSeek Account」provider 不显示峰谷。
  定位：`DEFAULT_PROVIDER_ALIASES` 只有 `deepseek-official`，而该 provider id 是 `deepseek-account`
  —— **provider 是精确匹配，不存在模糊匹配**（归一化只作用于模型 id）。
  按 §4.4 的纪律（依据必须是**上游是否有峰谷定价**）核实后判定为**应映射而非「有意不映射」**：
  它是 `dsh-llm-deepseek` 的鉴权包装层，同适配器、同模型目录、余额充值制。详见 §4.1 / §4.3。
  依据：<https://api-docs.deepseek.com/quick_start/pricing/>（Deduction Rules）+ asar 内
  `QUOTA_EXCEEDED_CODE` / `ACCOUNT_QUOTA_EXCEEDED_CODE` 的注释。
- **决策 2（hover 卡背景）**：用户报 hover 卡背景透明、压在 composer 文字上不可读。
  定位：`.dsh-peakrate-hover` 没有 background，且**官方 `dsh-client-ui-model-selection` 的 menu 规则里也没有**
  （逐字段核对），原注释「底色会从 ms-menu 继承」不成立。改取官方 **HoverCard 原语**用的
  `background: var(--dsw-specific-menu)`（macOS 下 94% 不透明）；**不动 `ms-menu`**，保持 fork 的菜单视觉一致。
- **决策 3（记录缺口）**：发现数据源的 `schedule.publicHolidayDates` 被 `catalog.ts` 丢弃 →
  节假日的**工作日**会被误标峰价（上游按谷价全天计费，故下一个真峰价日是 10/8）。
  **本轮只记录、未实现**，修复范围见 §4.3 的缺口说明。
- **独立模型家族 review**：无【严重】；两条【中等】（spec 同步不全、缺守卫测试）已按报告补齐，
  另采纳【轻微】的 CHANGELOG 条目。review 明确指出「账号侧是否实际应用峰谷倍率」属上游服务端行为，**静态不可证**，
  须留给隔离实例红绿对照 + `scripts/audit-coverage.mjs` 穷举。
- **后续结果**：待补守卫测试后 build → 隔离实例验证 → commit。

#### 同日续 —— 节假日接通 + 快照刷新 + 用例与易变数据解耦

- **决策 4（节假日接通）**：上面「决策 3」由用户要求从「记录」升级为「实现」。改动跨 3 处：
  `catalog.ts`（声明字段 + `isIsoDate` 校验真实日历日 + 去重升序）、`matching.ts` / `schedule.ts`（类型）、
  `schedule.ts`（`isPublicHoliday` + `stateAt` 全天 `offPeak`；`isPeakAt` 新增 `prevDayIsHoliday` 以作废
  节假日当天的跨午夜溢出）。**倒计时未改搜索逻辑** —— 候选点本就含每天 00:00。
  新增 13 个用例（schedule 8 + catalog 5）。语义与优先级见 §3，字段说明见 §2。
- **决策 5（刷新内置快照）**：`data/pricing.json` 仍是 2026-09-11 版（14 profiles，**无节假日**），
  而已在跑的运行时缓存（`~/.dsh/dsh-peakrate/pricing.json`）是当天拉的 2026-09-28 版（27 profiles，**带 33 天节假日**）。
  按 §2 既定流程「构建期从数据源同步」刷新快照，使**首次安装与离线**也带节假日。
  > 用户疑问「刷新也不好使」的真相：**host 的远端拉取一直是好的**（缓存里就有节假日数据），
  > 失效点只在 `catalog.ts` 的字段丢弃 —— 即决策 4。
- **决策 6（用例与易变数据解耦）**：刷新快照后 3 个 `store.test.ts` 用例翻转（`有合法缓存时优先用缓存`、
  `HTTP 非 2xx 时沿用旧数据`、`远端 schemaVersion 不支持时丢弃本次结果`）—— 原因是夹具写死
  `updatedAt: '2026-09-11'`，而 `load()` 的优先级是「缓存比内置快照旧 → 丢弃缓存」，
  快照一刷新这些「合法缓存」就变成了「过期缓存」。
  修法：`catalog()` 夹具默认取**快照同款 `updatedAt`**（并抽出 `snapshotUpdatedAt()` helper 复用），
  使「有效缓存」的语义与快照同步日期无关。**用户明确要求：不得把易变的峰谷/节假日数据写成断言**，
  故此轮所有节假日用例都用**本地夹具日期**（不引用上游当天数据），上游改时段不会引起假性失败。
- **独立模型家族 review（第二轮）**：针对决策 4/5/6 发起，见文件末尾 review 记录。
- **后续结果**：typecheck + 全量 182 用例通过；待第二轮 review 结论 → build → 隔离实例 E2E → release。

#### 同日三续 —— 第二轮 review 的修正（含 1 项【严重】）

第二轮独立模型家族 review（针对决策 4/5/6）结论 **需先修正**，逐条核验后全部采纳：

- **【严重】促销态新形态未消费 → 已映射模型显示错倍率**：快照里的 `promotion` /
  `campaign10` / `campaign30` 等 period 名 + `windows[].allDay` 被 `parseProfile` 静默丢弃，
  而 `zai-glm-5-3` / `zai-glm-5-3-flash` **是已映射 profile** → 促销窗期（当时有效）的工作日
  14:00-18:00 误报 `peak 1×`，实际是 promotion 全天 `0.5×`。
  **这是我刷新快照引入的**（旧快照无此形态）。
  修法（review 的建议②的加强版）：period 名改为**数据驱动**（`periods` 里有定义即接受）、
  状态归一化到 `campaign`、**倍率取该活动自己的 badge** 并经 `PeriodResult.activePromo`
  外露给 UI、`allDay` 全天窗保留；`startAt`/`endAt` 时刻粒度显式跳过并登记（§11.3）。
  新增 5 个用例（含"同一 profile 两个促销态各带自己 badge"）。
- **【中】`prevDayIsHoliday` 缺真红绿用例**：原跨午夜用例走的是**另一方向**
  （节假日是溢出的落点日），删掉该参数测试仍全绿。补了「节假日当天有跨午夜窗、次日非节假日」
  的一组（4 例），并**做变异测试确认**：把参数置 false → 恰好那 1 条变红，还原后全绿。
- **【中】§4.4 机制不覆盖 schedule 子字段** → 新增**数据形态守卫**（§4.4 第 4 层，5 例）：
  每个 schedule 子键 / override 键 / 窗口键 / period 名 / 被丢弃 profile 都要有归属或登记理由。
  **已反向验证**：往快照塞未知键 → 立即失败。
  该守卫还顺带查出数据源另有 `dayTimeZone`（**语义非平凡**：星期按哪个时区判）、
  `publicHolidaySource`、`sourceWindows`/`windowName`/`sourceTitle`/`sourceNote` 六个未登记键 → 全部登记（§11.3）。
- **【中】`publicHolidayTimeZone` 被静默丢弃** → 已声明**并消费**：`holidayDateFor()` 把候选时刻
  换算到节假日时区取日期，倒计时扫描改为**先解析时间戳再判状态**（否则节假日边界偏 8 小时）。
- **【轻】其余**：spec 的「扫描上界 8 天」改为实际的 **10 天**并补依据（§3）；
  override 的 `asDate` 改用 `isIsoDate`（同一校验纪律）；`matching.ts` 的「数据源只覆盖 8 家 provider」注释更新为随收录变化并补未登记 provider 的暴露路径。
- **未采纳/未核实**：DST 存量问题（非本次引入，当前 4 个节假日 profile 无 DST）；
  「上游对 promotion 与真实计费的最终意图」静态不可证，按既定流程留待实机核对。

**结果**：typecheck + 全量 **196 用例**通过（182 → +14）。

#### 同日四续 —— 自查补强（客户端层护栏 / 倒计时的活动归属 / 文档修正）

第二轮 review 落地后，我自己按「终版 diff 复核 + spec 一致性自查」又发现三处该补的：

- **客户端层缺护栏**：此前只验到 `currentPeriod`（schedule 层），没验 `rateFor` 实际取的那个
  badge（client 层）。补 2 例，夹具里 **profile 级槽位故意放另一个活动的倍率**（`2× quota`），
  取错必然失败；并做变异验证（让 `periodBadge` 忽略活动自己的 badge → 恰好那 1 条变红）。
- **倒计时指向的活动会串用倍率**：`nextBadge` 原走 profile 级单一槽位 —— 两个**不重叠**的活动
  交替时（活动 A 结束后接活动 B）必然显示成另一个的倍率。修法：`minutesUntilFlip` 在翻转点
  一并给出该处的 override（`PeriodResult.nextActivePromo`），客户端据此取 badge；三处判定
  抽成 `activeOverrideAt()` 共用，避免再次各写一遍。补 3 例（周六活动 A / 周日活动 B）。
  > 我第一版用例**前提就写错了**（两个 override 合并覆盖全天且同为 `campaign` 态 → 状态永不翻转 →
  > `nextPeriod` 本就该是 undefined）；是代码对、测试错，已重写为「从常规态翻转**进**某条活动」。
- **自己引入的孤儿注释**：插入 `activeOverrideAt` 时把 `stateAt` 的 JSDoc 留在了新函数头上
  （`stateAt` 反而没文档）。已各自归位，并把 `stateAt` 的文档更新为「override > 节假日 > 常规」。

**最终结果**：typecheck + 全量 **202 用例**通过（182 → +20）；形态守卫与两处护栏均做过变异验证。

#### 同日五续 —— 第三轮 review（促销态实现 / 守卫 / 节假日时区）的处置

第三轮独立模型家族 review 结论：**无【严重】**，4【中等】+ 3【轻微】，**可以进入验证**。
逐条独立核验后全部采纳（证据我都亲自复核过）：

- **L3（唯一的代码缺陷）**：`periods[<name>]` 为 JSON `null` 时 `periodDef.badge` 会抛 TypeError，
  而 `parseCatalog` 无 try/catch → 一个坏 profile 会让**整份**解析抛错而非降级。
  改为 `periodDef == null`。已修。
- **M1（守卫判据单向）**：原守卫只断言 override 的 period 名「能解析」，但 `peak`/`offPeak`
  恒在 `periods` 里 → 这类 override 会**过守卫又被静默跳过**（能解析 ≠ 被消费）。
  守卫补一条：不存在 period 为 `peak`/`offPeak` 的 override（当前 0 条，属预防）。
- **M3（守卫漏两层）**：只遍历 `schedule.*` / `overrides[]` / 窗口键，漏了 **period 定义体内键**
  （`status` 69 处、`tone` 15 处）与 **profile 顶层键**（`accountBenefit` 等 8 个）。
  两层都补上「已消费或登记理由」，并实测确认清单齐备。
- **M4（守卫只看键不看值）**：`publicHolidayDates` 的元素格式漂移会被逐条滤掉 →
  「全天谷价」保护无声消失（与本插件修掉的「静默丢两周半」同类）。守卫补**取值级**断言：
  声明了该字段就必须非空且全部为真实日历日；`publicHolidayTimeZone` 必须能被 Intl 解析。
  **已做变异验证**：注入 `2026-02-30` → 恰好那 1 条变红。
- **M2（spec 措辞不准确）**：§11.3 原写 startAt-only 的 profile「均未映射 → 无用户影响」，
  **不实** —— `bai` 别名已注册、用户配置可达，且 `bai-deepseek-v4` 的 `campaign30` 在快照里
  仍然生效。已改为准确表述（开箱无影响 / 用户配置可达时漏活动价），并**明确否决**了 review
  建议的「取日期部分」半消费（`startAt` 在 15:00，按日取会让活动提前 15 小时，是另一种错误显示）。
- **L1/L2**：跨时区「前一日节假日」的 ±1 天潜在偏差、多促销重叠取数据序首条的策略 ——
  均登记进 §11.3（当前不可达 / 策略性，未改代码）。

**结果**：typecheck + 全量 **206 用例**通过（202 → +4 条守卫加固）；`lib/` 已重建同步。

### 2026-09-26 — 重基线到 DSH 0.1.7-rc.2：选择器 fork 重做 + 配置载体迁移 + 交付前审计补漏

- **决策**：按 §5.0.1 的审计结论**整体重基线**（不是「换几个图标名」的增量修补）：
  ① `src/client/ModelSelect.tsx` 以官方 `0.1.7-rc.2` 的 `ModelSelect.tsx` 为基线重做移植
  （`MenuSurface` portal、`pending !== null` 的 busy 判据、行内/触发器 `StateDot` spinner、
  `retainedEffort` 回退、官方 provider 排序、`provider.account` 展示名、Tab 等同 Enter /
  Shift+Tab 等同 Escape、drill/back 的焦点交还、`RemoteResult` 语义与 `session/writer-held`
  专用文案），再叠加本插件唯一的增量（每行倍率徽章）；
  ② host 侧删掉已被删除的 `settings.installSection(...)`，改用 **`export const Config` +
  `volatile()` + `ctx.on('loader/volatile-update')`**；③ 配置页从被删除的
  `settings.plugin.item` 迁到 `plugins.bundle.config`（key = npm 包名），表单走官方
  `SettingsFormModel`/`SettingsForm` 与 client 服务 `configForms`。
- **理由**：旧版 `0.2.2` 在 0.1.7-rc.2 上是**真的坏的**（用户 profile 启动日志实测
  `TypeError: settings.installSection is not a function`；client 侧旧图标名取到 `undefined`
  会在 render 期崩掉整块选择器）。而这两类缺陷都属于「服务端产物正常、只有真实浏览器能暴露」，
  所以必须整体重基线 + 隔离实例 E2E，而不是照旧代码打补丁。
- **偏离与自定偏离**：相对官方组件只有三处、都已就地标注 —— 行内倍率徽章（本插件存在理由）、
  行 `title` 附加详情（纯增量信息）、`select()` 的 rejection 兜底（官方只 `.then()`，
  Promise 一旦拒绝 `pending` 永不落定 → 菜单持续 disabled，用户再也点不动模型）。
  另有两处**与 §5.0.1 措辞不同**的修正已写回该节：primitives 不是独立安装目录（由前端 shell
  作为 baseline 模块提供）；composer 座不读 `routable`，无需为它加字段。
- **交付前「覆盖穷举」审计抓到一处真实缺口**：实机覆盖表把 `opencode-go-chat`
  （Zen 网关模型 MiMo / GLM / Space Bunny）标为「整组零命中且无理由」。查证
  <https://opencode.ai/docs/zen/> 的 Pricing 表为**平价结算、无 peak/off-peak 条目**
  → 按流程补进 `UNMATCHED_BY_DESIGN`（附依据与「与 `opencode-go` 的区别」），复查后告警归零。
- **独立模型家族 review（写码后、验证前）**：结论为「选择器移植逐项对齐官方、host 迁移是 0.1.7
  的真实机制」，同时指出三处**中等**风险（`dsh.client.inject` 漏声明 `dsh-client-ui-settings`、
  覆盖表依赖的 `useSessions` 是否真会送达、新测试替身让真实导出名在离线测试中不可见）。
  → 三条**均已处置**：① 补声明（官方 cookbook §5 要求）；② 由隔离实例 E2E 证实
  `useSessions` 送达（覆盖表 9 行正常渲染）；③ 新增「primitives 取用名必须存在于声明」
  与「不得取旧图标名」两条守卫（并**反向验证**：把产物里的图标名改回旧名 → 两条测试如期失败）。
- **后续结果**：单测 168 项全绿（新增 6 项契约守卫）；隔离 profile（0.1.7-rc.2）E2E 通过：
  控制台零错误、菜单逐行徽章正确、**真的切换了模型**且工具行徽章随后出现、配置区渲染且无告警；
  README 三张截图按新界面重拍，market 语义分 117 / 116 / 103（均 ≥ 20，第三张较改前 85 提升）。

> 按日期倒序。每条记「决策 + 理由 + 后续结果」，供复盘。

### 2026-09-12 — 选择器 fork：两个只有真实浏览器能暴露的缺陷

用户要求「在模型选择器里一览各模型倍率」。官方组件无扩展点（不声明 children、
0 处 renderSlot），故完整移植（MIT）。隔离实例验证过程中捕获两个缺陷：

1. **`single` 槽位遮蔽必须给 `priority`，且要低于官方**
   - 现象：注册直接抛 `single slot "conversation.input.model" already has a
     registration at priority 0 (registered by Z8) — register at a different
     priority to shadow it (lowest renders)`
   - 语义（读 `dsh-web-frontend` 的 slots 实现确认）：条目按 priority **升序**排列，
     `entriesOfSlot` 对 single **只取第一个** → **优先级最低者渲染**。故用 `priority: -1`。

2. **CSS 从未生效**（`--loader:.css=text` 只产出字符串，不会自动注入）
   - 现象：菜单 `position: static`、`maxHeight: none`、`width: 1280`（占满整行）
     → 菜单跑到视口外，只露出底部一行
   - 根因：构建配了 `--loader:.css=text`，但**没有任何代码把它插入 `document.head`**
   - 修复：与官方同构的注入函数（`style[data-plugin-css=…]` 去重）
   - **顺带发现**：官方 CSS 用的设计 token（`--dsw-alias-interactive-bg-hover` /
     `label-tertiary` / `border-l3` / `dsw-specific-menu` / `elevation-prominent` 等
     共 16 个）**比 Theme Inspect 列出的更多**。改为直接采用官方 CSS
     （类名前缀 `_7KE1Ra_` → `dsh-peakrate-ms-`），视觉与官方完全一致。

- **验证**（与官方逐项对照，两种配置行为一致）：根面板两项 · 19 行分组 ·
  9 行带倍率 · 未匹配无徽章 · 点当前模型关菜单 · 点其它模型发出
  `POST /api/session/selectModel` → 200 · Escape 逐级返回 · 页面错误 0。

### 2026-09-12 — 实机验证通过并装入 web profile

- **最终验证**（线上 3080 实例，Playwright 无头浏览器实测）：
  - 徽章渲染正常：`🌙1× · 2d 11h`，hover 详情完整；
  - **自带模型选择器完好**：菜单展开、按 provider 分组列出全部模型、当前项带 ✓；
  - **控制台错误：0**。
- **实际呈现位置**：composer 卡片的**工具行**（输入框下方那一行）靠左，
  形如 `+ @ 请求批准 ⌄  🌙1× · 2d 11h  ……  DeepSeek-V41-Flash High ↑`。
  **不在模型选择器下拉列表内**——那是刻意取舍（见 §5.3）。
- **状态**：`Status: implemented`。已装入 `~/.dsh/profiles/web`
  （dependencies + `dsh.profile.bundles` 各一条 + node_modules 软链），
  单注册路径，无 `duplicate loader entry id` 风险。
- **待办（可选增强）**：若希望「选模型时能看到各模型的倍率」，可加
  `conversation.input.overlay`（同为 `replaceRisk: none`）做一个可展开面板，
  列出全部匹配模型的倍率——**仍不替换选择器**。

### 2026-09-12 — 隔离实例实机验证：捕获 `remote.session` 运行时报错

- **方法（重要实践）**：不再拿用户正在用的实例试错，而是用
  `dsh --profile peakrate-test --from-default-profile web` 新建**独立 profile**，
  逐项软链复用原 profile 的包（**原 profile 零改动**），在 **3099** 端口独立启动，
  再用 Playwright 无头浏览器截图 + 交互验证。
- **捕获的缺陷（纯函数单测无法发现）**：
  1. 页面报 `cannot get property "remote.session" without inject`，堆栈直指
     `modelDirectories.directoryFor()`。
  2. **根因**：`modelDirectories.directoryFor()` 内部要解析会话的模型选择投影，
     依赖 `remote.session`。官方 `dsh-client-ui-model-selection` 的插件级
     `inject` 是 `["commandUi","locale","sessions","slots","remote","remote.session"]`
     —— 含 **`remote.session`**；本插件只声明了 `["slots","modelDirectories"]`。
  3. **附带发现**：取服务必须用**属性访问**（`scope.slots`）而非 `scope.get('slots')`
     —— cordis 服务代理只在属性访问时把 `this.ctx` 绑定到调用方上下文。
- **修复**：插件级 `inject` 补为
  `['slots','sessions','modelDirectories','remote','remote.session']`；
  服务一律属性访问。并新增静态契约断言（inject 必须含这 5 项）防回归。
- **验证结果**（3099 隔离实例，Playwright 实测）：
  - 徽章渲染：`🌙1× · 2d 11h`，hover 详情正确；
  - **自带模型选择器完全可用**：菜单展开、按 provider 分组列出全部模型
    （DeepSeek 4 / xiaomi 2 / Ollama 若干）、当前项带 ✓；
  - **页面错误：0**（修复前为 1）。
  - 数值正确性核对：Fri 13:44 UTC 对 `deepseek-v4`（UTC 01:00-04:00 & 06:00-10:00）
    → 确为 offPeak，下一翻转点周一 01:00 = 2d 11h ✅
- **教训**：
  - **必须用真实浏览器验证 client 插件**——服务端「产物存在」不等于「运行时无错」。
  - **注入依赖要对照官方同类插件的 `inject` 清单**，不要凭需要猜。
  - **隔离实例验证**应成为 client 插件发布前的标准动作：不拿用户的日常工具试错。

### 2026-09-12 — 实机事故：遮蔽自带模型选择器致用户无法切换模型（载体方案推翻重做）

- **事故**：插件注册到 `conversation.input.model`（single +
  `replaceRisk: shadows-shipped-ui`）**遮蔽了自带模型选择器**，而替换实现残缺
  （无 effort 选择、无加载/错误态）→ **用户无法切换模型**，只能回滚并重启。
- **根因（三层）**：
  1. **技术误判**：把「槽位允许替换」当成「应该替换」，未意识到该槽位是
     `shadows-shipped-ui` 语义——注册即**取代**官方实现。
  2. **测试盲区**：旧契约测试只验证「产物格式 + inject 注入面」，**从未验证
     注册到了哪个槽位**。因此「遮蔽官方 UI」这个致命行为**没有任何测试覆盖**。
  3. **流程错误**：让用户用**日常核心工具**（模型选择器）承担实机测试风险。
- **决策**：**废弃「替换选择器」方案**，改为注册到 `conversation.input.left`
  （list · `replaceRisk: none` · 当前无占用者），用**自有 id** 做纯追加。
  数据来源同时改为**只读共享的 `ctx.modelDirectories`**（官方 client 服务，
  与自带选择器同一实例），当前模型判定天然与选择器一致。
- **功能取舍**（诚实记录，见 §5.3）：**放弃**「选择器内每一行的倍率徽章」
  （该能力必须替换 UI 才能实现）；**保留**核心价值——当前模型的峰谷状态 +
  倍率 + 切换倒计时。
- **新增守卫测试**（`test/bundle-contract.test.ts`）：维护 `SHADOWING_SLOTS`
  清单（`conversation.input.model` / `conversation.composer.bar` / `sidebar` /
  `main` / `root` 等 `replaceRisk: shadows-shipped-ui` 槽位），断言
  **插件绝不注册到其中任何一个**，并断言注册到 `conversation.input.left`
  且用 `id`（而非 single 槽位的 `name`）。
  **已反向验证**：临时回退为旧写法后 4 项测试失败，报
  「禁止注册到遮蔽槽位：conversation.input.model」，证明守卫有效。
- **后续结果**：单测 111 项全绿。**不再自动装入用户 profile**——插件装机必须
  由用户明确同意，且装机前先确认核心交互入口未被接管。

### 2026-09-12 — 独立模型家族 review 的发现与处置

外部独立模型对源码做了对抗性审查。**逐条独立核验后**的处置：

| # | 报告等级 | 核验结果 | 处置 |
|---|---|---|---|
| 1 | 【严重】跨午夜漏候选 | **误报**——审的是改到一半的旧树，其 5 个案例在当前代码全部通过 | **拒绝**，未改动 |
| 2 | 【中等】`24:00` 被静默丢弃 | 属实：`isClock` 放行 `24:00` 而 `parseMinutes` 判 NaN，窗口被丢 → 永久谷时且无倒计时 | **已修**：`isClock` 与 `parseMinutes` 统一边界 |
| 3 | 【中等】缓存无过期检查 | 属实：`updatedAt: 2020` 的缓存压过 14-profile 新快照 | **已修**：加 `isCacheStale`（先比 updatedAt，回退比 mtime） |
| 4 | 【中等】client 忽略全部用户配置 | 属实：`DEFAULT_FACE.config` 恒为 `{}`，`providerAliases`/`modelMappings`/`customProfiles` 对 UI 无效 | **已修（文档化）**：README 增「已知限制」，spec §6 标注 host 侧生效 |
| 5 | 【轻微】`inPeakWindow` 死代码 | 属实，且语义与 `isPeakAt` 分叉（有重引入风险） | **已删** |
| 6 | 【轻微】校验漏洞 | 属实：`start===end` 变全天峰时、重复 id 静默遮蔽、非法 peakDays 静默丢弃 | **已修**：拒零长度窗口 + 按 id 去重 |
| 7 | 【轻微】别名门使映射静默失效 | 属实，原注释「可指向任意 profile」夸大 | **已修**：注释改为准确表述 |
| 8 | 【轻微】`<div>` 嵌在 `<button>` 内 | 属实（无效 HTML 嵌套）+ 注释写「每分钟」实为 30 秒 | **已修**（该 UI 随载体方案一并重写） |

- **同时确认无误的项**（review 用执行证据验证，本 spec 采纳其结论）：DST 各切换
  场景、相邻/重叠窗口、9 天扫描上界、边界含/不含语义、降级路径、纯洁性与零依赖。
- **教训**：review 报告的【严重】项**可能是误报**（本例因审查期间源码在变）。
  必须**逐条独立核验**再决定，不可照单全收——这与全局「Review 收到后必须理性
  独立判断」规则一致。

### 2026-09-12 — DST 切换日倒计时差 1 小时

- **缺陷**：`minutesUntilFlip` 用 `dayOffset * 1440` 累加天数，**把每天都当成
  1440 分钟**。夏令时切换当天实际只有 1380（春季前跳）或 1500（秋季回拨）分钟，
  导致切换日的 `minutesUntilSwitch` **整整差 60 分钟**。
- **影响面（实测数据源）**：14 个 profile 用到 3 个时区——`UTC`、`Asia/Shanghai`
  （两者均无 DST）与 `America/Los_Angeles`（**有 DST**，即 `swarms-swarm-completions`）。
  因此该缺陷只影响 1 个 profile，且仅在切换日附近显现——**但确属真错**。
- **决策**：不采用「按日累加」的近似，改为**墙上坐标 → 真实时间戳**两段式：
  1. 在墙上坐标系定位候选翻转点（第几天 + 当天第几分钟），跨午夜窗口的 `end`
     归属到次日；
  2. 用 `wallClockToTimestamp` 把墙上坐标解析成真实时间戳（含 DST 偏移修正，
     必要时二次迭代处理「猜测点恰好落在切换另一侧」）；
  3. 用真实毫秒差求分钟数。
  仍只用原生 `Intl` + `Date`，未引入任何日期库（守住 §7 的零依赖约束）。
- **验证**（对照「逐分钟扫描」的真值实现）：

  | 场景 | 修复前 | 修复后 |
  |---|---|---|
  | 春季前跳 2026-03-08 | 6/6 案例差 60min | 6/6 一致 |
  | 秋季回拨 2026-11-01 | 6/6 案例差 −60min | 6/6 一致 |
  | 真实 profile `swarms`（America/Los_Angeles） | 偏差 | 全部一致 |

- **顺带验证（原 spec 未论证的假设）**：§3 称「最多 8 天足以覆盖任意 peakDays
  组合」——本次以**穷举 127 种非空 `peakDays` 子集 × 8 天采样**证实该上界充分，
  无一例返回 `Infinity`，已固化为回归测试。
- **后续结果**：单测 94 项全绿（+5）。两处新增测试均**反向验证过**（临时回退修复
  后测试失败），确保不是空转。

### 2026-09-12 — 客户端数据供给修复（UI 本会一个徽章都不显示）

- **缺陷**：client 半边用 `(props as { peakrate?: PeakrateFace }).peakrate` 读
  profile 数据，但注册 slot 时**没有传 `inject` 注入面**，`props.peakrate` 恒为
  `undefined` → `profiles` 恒为 `[]` → `rateFor()` 全返回 undefined →
  **UI 一个徽章都不会显示**。插件加载成功、host 正常、单测全绿，但功能实际是死的。
- **根因**：DSH 的 **host 树与 client 树是两套独立 cordis 实例**，client 侧拿不到
  host 的 `ctx.get('peakrate')`。spec §7 只写了「host 对外提供 profile 数据」，
  未说明**这份数据如何跨树到达 client**——实现时想当然地以为 props 里会有。
- **决策**：client 半边**自带一份构建期注入的快照**。
  - `scripts/build-client.mjs` 用 esbuild `define` 把 `data/pricing.json` 经
    `parseCatalog` 校验后的 profiles 注入为 `__PEAKRATE_PROFILES__` 常量，
    直接烤进 client bundle（当前 14 个 profile）。
  - `apply()` 注册时传 `inject: () => ({ peakrate: DEFAULT_FACE })`，与官方
    `dsh-client-ui-model-selection` 的注册写法同构（已对照其产物确认）。
  - host 侧仍负责远端刷新与缓存（`CatalogStore`）；**将来若需把刷新结果下发到
    client，须另加 host↔client 的 RPC 通道**，本次不做（当前快照足够）。
- **测试盲区与补救**：原 83 项单测**全部通过**却没发现此缺陷——因为它们都直接给
  `rateFor()` 传 profiles，绕过了「数据如何到达组件」这一环。新增
  `test/bundle-contract.test.ts`（6 项）从**构建产物**出发验证契约：
  产物是 `__ModuleLoader__` 包裹的 CJS、可被 classic script 解析、`register` 必须带
  `inject` 且注入面能给出非空 profiles、端到端能算出正确判定。
  **已反向验证**：临时回退 inject 后该测试 3 项失败，证明测试不是空转。
- **后续结果**：修复后端到端验证通过——客户端拿到 14 个 profile，同一时刻
  `ollama` 判 peak 2×、`deepseek-official` 判 offPeak 1×（核心证据成立），
  未匹配模型返回 undefined。单测 89 项全绿。

### 2026-09-12 — 首次实机加载修复（两个致命坑）

首次装进 web profile 后启动失败，暴露两个 spec 未预见的宿主约束。两者均已修复并
验证，并写入项目 `AGENTS.md` 的「DSH 插件通用坑」。

1. **host 服务注册必须用 `ctx.provide`，不能用 `ctx.set`**
   - 现象：启动即崩 `cannot set property "peakrate" without provide`。
   - 根因：cordis 里 `ctx.set(name, …)` **只能覆写已注册**的服务；首次注册必须
     `ctx.provide(name, …)`。spec §7 只写了「注册为服务」，未指定 API，实现时想当然
     用了 `ctx.set`。
   - 验证：在真实 `Context` 下复现——`app.set('nonexistent-svc', …)` 抛
     `cannot set property "nonexistent-svc" without provide`；改用 `ctx.provide` 后
     `app.get('peakrate')` 正常返回、14 个 profile 可读。

2. **client 包必须是 `window.__ModuleLoader__.load({ id, factory })` 包裹的 CJS**
   - 现象：浏览器报 `Failed to load plugins`（`client-modules: bundle script … failed
     to load`），**整批插件脚本**一起挂掉。
   - 根因：服务端把各插件的 client bundle **原样拼接**成 classic `<script>` 批量
     bundle。原构建用 esbuild `--format=esm --external:react`，产出里留有裸
     `import * as React from "react"` → 拼进 classic script 后整批 SyntaxError。
   - 修复：`scripts/build-client.mjs` 改为 esbuild 打 **CJS**，再手工包一层
     `window.__ModuleLoader__.load({ id: "dsh-peakrate", factory: (require) => {…} })`，
     与官方/第三方插件 `lib/client.js` 格式完全一致（已逐字对照
     `dsh-client-ui-model-selection/lib/client.js` 确认）。

- **后续结果**：两个修复落地后，插件成功加载——证据是 host 侧写出了本地缓存
  `$DSH_HOME/dsh-peakrate/pricing.json`（14984 字节 / 14 profiles），说明 `apply()`
  完整跑通。**§10 的 UI 实机验收仍待人工确认。**
- **教训（已入 AGENTS.md）**：DSH 插件有两套独立的打包/注册契约，host 侧是 cordis
  服务生命周期、client 侧是 `__ModuleLoader__` 的 CJS 工厂协议；两者都不能凭对
  ESM/常规插件生态的直觉推断，必须对照官方插件产物核实。

### 2026-09-12 — 阶段 1–4 实现完成（代码落地）

- **决策**：按 §12 完成阶段 1–4——纯函数核心、host 数据层、client UI、构建与文档。
  共 83 项单测全绿，typecheck 干净，两半边可构建。
- **实现中偏离 spec 并已修正的项**：
  1. **§2 profile 数 12 → 14**：数据源 2026-09-11 版实为 14 个 profile（新增 Qoder
     系 4 个、Tencent Cloud 2 个、Swarms 1 个）。已在 §2 更正并注明「数量不是契约」。
  2. **config.modelMappings 的优先级语义**：原实现把用户映射与内置规则放在同一
     循环里，用户映射仍受 provider 展示名候选集约束，导致「把某 provider 指到
     官方 profile」这类覆盖静默失效。已改为**用户映射不受候选集限制**（可指向任意
     profile），内置规则才受约束以防跨 provider 误配。
  3. **CSS token 名**：初版凭印象写了 `--dsw-color-*` 系列，实际不存在。经 Theme
     Inspect 核实后改用真实 token（`--dsw-alias-label-primary` / `bg-overlay` /
     `border-l2` / `state-warn-primary` / `bg-layer-1|2`）。
- **新增实现细节（spec 未及写明、现补记）**：
  - 时段判定用 `Intl.DateTimeFormat.formatToParts` 取墙上时间，逐日向后扫描最多 8 天
    求下一个翻转点，从而天然覆盖跨日 / 跨周末 / 跨午夜窗口。
  - `parseCatalog` 对坏 profile **逐条丢弃**而非整体拒绝；仅当 schemaVersion 不支持、
    profiles 非数组/为空、或全部条目非法时才整体返回 undefined（触发沿用旧数据）。
  - 无峰时天或无峰时窗口的 profile 一律丢弃——它永远不会有峰时，对用户无意义。
  - 构建用 esbuild（types 用 tsc 单独产出）；**零运行时依赖**，`@types/node` 等
    全部为 devDependencies。
- **后续结果**：已 link 安装进 web profile（`dsh.profile.bundles` 加入
  `dsh-peakrate`，`node_modules/dsh-peakrate` 为符号链接指向项目目录），
  等待重启后按 §10 实机验收。**验收未完成前本 spec 的 Status 保持 proposed。**

### 2026-09-12 — 文档体系：plan / spec 分离，spec 转正为活文档

- **决策**：本文件从 `.plans/proposed/2026-09-11-dsh-peakrate.md` 转正为活文档
  `.plans/spec/dsh-peakrate-spec.md`，文件名去掉日期、不再随生命周期搬家；
  日期信息移入文件内（`创建于` / `最近更新`）。
- **理由**：全局规则里「Spec 先行规则」与「Plan 模式落盘规则」历史上都指向
  `.plans/`，导致「spec 是一份滚到底还是按日期分片」的语义矛盾。真根因是两种
  不同文档共用了目录：**plan** 是一次性快照（记录「当时为什么这么定」），
  **spec** 是当前真相（记录「现在是什么样」）。拆开后两条规则各自自洽。
- **后续结果**：全局规则已同步拆分（新增「Spec 落盘规则」章节 + 在「Spec 先行
  规则」下加 plan ≠ spec 澄清）。本插件后续所有设计迭代直接更新本文件。

### 2026-09-11 — 设计定稿（首版）

- **决策**：完成本插件全部设计——唯一数据源 `offpeakclock.com/pricing.json`、
  严格 provider+model 双匹配、替换模型选择器为载体、零 npm 依赖。
- **理由**：现有 30+ 个同类插件全部硬编码 DeepSeek 官方时段规则，换 provider 即失效；
  而同一模型经不同 provider 路由时时段规则并不相同（DeepSeek 官方北京时 vs
  Ollama Cloud 的 UTC），这构成本插件的核心价值。
- **后续结果**：spec 落盘，代码未开工。

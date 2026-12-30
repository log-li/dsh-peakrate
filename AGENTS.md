# AGENTS.md — dsh-peakrate

DSH 生态插件：显示模型的峰谷倍率与切换倒计时，三处呈现（**全部纯追加，不遮蔽任何自带 UI**）：

1. **composer 工具行**（追加式，`conversation.input.left`）——免开菜单即见当前模型倍率；
2. **官方模型选择器内联标签**（追加式，`conversation.input.model.label`，`priority: 1`）——每行显示该模型此刻的峰谷， 选型时可直接比价；
3. **侧栏 Plugins（插件）→ 本插件详情页**（追加式，`plugins.bundle.config`，key = npm 包名
   `dsh-peakrate`）——实时覆盖面板 + 可界面编辑的 `refreshIntervalHours`。

目标宿主为 **`@deepseek-ai/dsh@0.4.x`**（`0.3.x` / `0.1.7` 兼容与旧 `ModelSelect` fork 已于 2026-12-30 移除）。

**三种时段态**：`peak`（峰）/ `offPeak`（谷）/ **`campaign`（限时活动，来自 `schedule.overrides`，带日期区间与星期过滤，优先级高于常规峰谷）**。

**设计真相见 spec**：`.plans/spec/dsh-peakrate-spec.md ` —— 改行为前先读它， 改行为后先更新它（全局「Spec 先行规则」）。

## 形态

DSH bundle 插件 + client 半边，加入 profile 的 `dsh.profile.bundles` 即生效：

- `dsh.bundle.patch: ./cordis.patch.yml`（host 侧挂载自身）
- `dsh.client.platform: web`（client 侧：工具行徽章 + 官方模型选择器内联标签 + 配置页）

## 硬约束（违反即偏离 spec）

1. **零 npm 依赖**：时区与时段计算只用原生 `Intl.DateTimeFormat` + `Date`。 **禁止**引入 luxon / date-fns / dayjs 等任何日期库。
2. **不复制参考实现的代码**：`dsh-peak-indicator`、`dsh-model-picker`、 `dsh-quota-panel` 等（均 MIT）只借结构与算法思路，本项目自行实现； 确有借鉴时在文件头注明灵感来源。
3. **样式只用 `--dsw-*` 设计 token**，不硬编码颜色。
4. **不显示金额**：本插件只显示倍率与倒计时，不做单价/花费计算。

## 结构

```
dsh-peakrate/
├── package.json          # dsh.bundle.patch + dsh.client.platform
├── cordis.patch.yml      # 挂载自身
├── data/pricing.json     # 内置快照（构建期从数据源同步）
├── src/
│   ├── index.ts          # host：配置、拉取/缓存、对外提供 profile 数据
│   ├── schedule.ts       # 纯函数：currentPeriod / minutesUntilSwitch（可单测）
│   ├── matching.ts       # 纯函数：provider 别名 + 模型归一化 → profile（可单测）
│   ├── coverage.ts       # 纯函数：覆盖率计算（设置页与审计共用）
│   ├── catalog-route.ts  # 带信任围栏的 /peakrate/catalog 路由
│   └── client/
│       ├── index.tsx     # 注册三处 + locale 文案
│       ├── live.ts       # 运行时目录拉取 + 内置快照回退
│       ├── ModelLabel.tsx # 官方模型选择器内联标签子插槽徽章
│       ├── Tooltip.tsx   # 页面内悬停详情卡
│       ├── SettingsSection.tsx # bundle 配置页（plugins.bundle.config）+ 分阶段设置表单
│       ├── rate.ts       # 倍率判定共享层
│       ├── icons.tsx     # DSH 风格单色描边 SVG 图标
│       └── style.css     # 仅用 --dsw-* 设计 token
└── test/                 # 纯函数单测 + 匹配表快照测试
```

**`schedule.ts` 与 `matching.ts` 必须保持纯函数**（不依赖 DSH 运行时）， 所有时段边界与匹配规则都靠它们的单测覆盖。

## 关键 API

模型目录走官方 `ctx.modelDirectories.directoryFor(sessionId)`（与自带 `/model` 弹窗共享同一 `ModelDirectory`），**不自行枚举 provider 配置**。

## DSH 插件通用坑（踩过的）

- **host 侧 `ctx.set` 必须先 `ctx.provide`**：cordis 里 `ctx.set(name, …)` 只能 **覆写已注册**的服务；首次注册必须 `ctx.provide(name, …)`，否则启动即崩 `cannot set property "X" without provide`（实测：dsh-peakrate 首发踩坑）。
- **client 包必须是 `window.__ModuleLoader__.load({ id, factory })` 包裹的 CJS**： 服务端把各插件 client bundle **原样拼接**成 classic `<script>` 批量 bundle， esbuild `--format=esm` + `--external:react` 会留下裸 `import * as React`， 整批 12.9MB 脚本 SyntaxError → 浏览器报 `Failed to load plugins`（`client-modules: bundle script … failed to load`）。正确做法：esbuild 打 CJS 后手工包一层 `window.__ModuleLoader__.load({ id, factory: (require) => { …return module.exports } })` （与官方/第三方插件 lib/client.js 格式一致）。
- **client 拿不到 host 的服务，且注册 slot 必须传 `inject`**：host 树与 client 树是 两套独立 cordis 实例，client 侧 `ctx.get('peakrate')` 拿不到 host 的服务。数据要靠 ① 构建期注入（`__PEAKRATE_PROFILES__` 烤进 bundle）+ ② 注册时传 `inject: () => ({ peakrate: … })` 提供注入面。**漏掉 inject 的后果极隐蔽**： 插件加载成功、host 正常、单测全绿，但组件读到的数据恒为空 → **UI 一个徽章都不显示**。 回归测试见 `test/bundle-contract.test.ts`（从构建产物验证，而非直接喂纯函数）。

- **★ 禁止遮蔽 `shadows-shipped-ui` 槽位**（2026-09-12 两次教训；2026-12-30 彻底移除 fork）：
  - **默认禁止**：只允许用 `replaceRisk: none` 的 **list/keyed/子插槽** 做纯追加。 查法：Client Slots Inspect `listSubTree` 给出 `kind` / `replaceRisk`。当前三处注册均为纯追加：`conversation.input.left`（`id: 'peakrate'`）、`conversation.input.model.label`（`name` + `priority: 1`）、`plugins.bundle.config`（`key: 'dsh-peakrate'`）。
  - **守卫测试**：`test/bundle-contract.test.ts` 断言**不得注册任何 shadowing 槽位**（含 `conversation.input.model`），也不得导出旧版 fork 接口（`ModelSelect` / `supportsModelLabelSlot` / `INTENTIONALLY_SHADOWED`）。**改 slot 必跑它**。
  - **血的教训**：本插件曾用**残缺的**替换实现接管 `conversation.input.model`（无 effort 选择、无加载/错误态）→ **用户无法切换模型**；后又移植 0.1.7 fork 作为 0.3.x 回退，维护成本与风险都高。**「槽位允许替换」≠「应该替换」**，现在只依赖官方 `conversation.input.model.label` 内联子插槽（宿主缺该子插槽时 `slots.inject` 静默等待，不报错、不影响工具行徽章与配置页）。

- **★ client 插件的 `inject` 必须含 `remote.session`，且不要双列 `remote:session`**（2026-09-12 实测；2026-12-30 复核）： `modelDirectories.directoryFor()` 内部要解析会话的模型选择投影，依赖 `remote.session`。缺了它会在**浏览器运行时**抛 `cannot get property "remote.session" without inject`——服务端产物、类型检查、 单测**全部正常**，只有真实浏览器能暴露。 0.4 的 cordis（`4.2.2-alpha.3` 与 `4.3.0` 均同）将服务键中的 `.` 归一化成 `:`（官方 inject 改为 `remote:session`）；**只列 `remote.session`** 即可匹配，同时兼容未归一化的旧解析路径。**绝不可同时列两个键**（多出的 `remote:session` 会让未归一化环境里整条 client fiber 静默停在 INACTIVE）。 **新增消费服务时，先对照官方同类插件的 inject 清单，不要凭需要猜。**

- **取服务用属性访问，不要用 `ctx.get()`**：cordis 的服务代理只在**属性访问** （`scope.slots`）时把 `this.ctx` 绑定到调用方上下文；`get()` 拿到未绑定实例， 其内部依赖解析不到。用 `scope.get('modelDirectories')` 实测会触发上面的报错。

- **★ `single` 槽位同一优先级只允许一个注册（历史记录）**（2026-09-12 实测）： `single` 槽位**同一优先级只允许一个注册**，官方占 `0`；不给 `priority` 会直接抛 `single slot "X" already has a registration at priority 0 ...`。 源码语义：条目按 priority **升序**排列，`entriesOfSlot` 对 single **只取第一个** → **优先级最低者渲染**。旧版遮蔽官方（0）曾用 `priority: -1`；现在插件不再注册任何 single 槽位，`conversation.input.model.label` 是官方选择器内部的追加子插槽（`priority: 1`，让出更高优先级），不涉及遮蔽。

- **★ esbuild 的 `--loader:.css=text` 只把 CSS 变成字符串，必须自己注入 DOM** （2026-09-12 实测）：缺了注入这一步，**所有 CSS 类名都没有样式** —— 表现为菜单 `position: static` 跑到视口外、`max-height` 失效、布局全乱。 做法与官方同构（**带去重**）： ```js const tagId = 'dsh-peakrate/style.css' if (document.querySelector(`style[data-plugin-css="${tagId}"]`) === null) { const tag = document.createElement('style') tag.dataset.plugin = 'dsh-peakrate' tag.dataset.pluginCss = tagId tag.textContent = css          // import css from './style.css' document.head.appendChild(tag) } ``` **契约测试与 DOM 断言都发现不了**——只有真实浏览器量 `getComputedStyle` 才暴露。

- **★ 防静默遗漏：新 provider 必须有明确归属**（2026-09-12 教训）： 匹配的默认行为是「匹配不到就什么都不显示」——**缺少决策会被当成决策就是不做**。 因此每个已知 provider 必须**要么在 `DEFAULT_PROVIDER_ALIASES` 有映射、 要么在 `UNMATCHED_BY_DESIGN` 写明理由**（守卫测试强制）。
  - **判断依据是上游是否有峰谷定价，不是数据源是否收录**：转售方（如 OpenCode Go 转售 DeepSeek）**继承上游规则**，而数据源只收录直连厂商。
  - 新增 provider 时：先查其文档/定价页 → 有峰谷则加映射（附依据链接进 spec §4.3）， 无则进 `UNMATCHED_BY_DESIGN` 写理由。
  - 交付前跑「覆盖穷举」审计（见下方验证节）。

- **★★ DSH 0.1.7 起（0.4.x 沿用）：settings 命名空间 = 模块导出的 `Config`，没有安装 API 了**（2026-09-26 实机踩到）：
  - **注册方式**：插件模块**导出 `Config`（schemastery schema）就是注册本身** —— `settings.describe()` 取的是 `entry.fiber.runtime.Config`，命名空间 = profile 里那条 loader entry 的 `id`（本项目 = `peakrate`）。0.1.5 时代的 `settings.installSection(ctx, ns, schema, entry, hooks)` **已被删除**，调用它会 `TypeError: settings.installSection is not a function`，**整条 host fiber 加载失败**。
  - **可界面编辑的字段必须标 `volatile()`**：schema 校验会把它解析成**稳定引用**（运行时是 `{ get() }`，不是标量！），用户保存后 loader 把新值写进引用并发 `ctx.on('loader/volatile-update', …)`（事件不带值 → 自己重读）。官方范例 `llm-deepseek`（`config.ts` + `host.ts`），逐字可抄。没标 volatile 的字段改它等于重新装载插件。
  - **界面载体**：配置页注册到 **`plugins.bundle.config`**，key = **npm 包名**（`dsh-peakrate`，**不是**配置命名空间 `peakrate`）；表单数据面用 client 服务 `configForms.get(ns)`，控件用官方 `@deepseek-ai/dsh-client-ui-primitives` 的 `SettingsForm` / `SettingsFormModel` / `SettingsValueField`（分阶段草稿 + revision 围栏保存）。`settings.plugin.item` 已删除，`dsh.client.inject` 要声明 `@deepseek-ai/dsh-client-ui-settings`（cookbook §5）。
  - **⚠ 失败形态是静默的**：往已删除的槽位注册**不报错**（`slots.inject` 只是等一个永不声明的槽位），卡片直接消失 —— 与「漏注册」同形。守卫测试因此同时断言「新槽位注册了」+「旧槽位没注册」。
  - **UI primitive 命名（0.1.7 起沿用）**：`Icon*Outline16/14` → **`Icon*OutlineRegular`**（尺寸改走 `size` prop）。旧名取到的是 `undefined` → render 期 React「Element type is invalid」。`src/client/primitives.d.ts` 的环境声明**必须与实际取用一致**，否则 tsc 会替旧名背书；守卫测试见 `test/bundle-contract.test.ts` 的「primitives 取用名」两条。

- **★ 请求处理路径上访问未 inject 的服务 → 抛错 → webserver 兜底成 HTTP 400** （2026-09-12 实测）：`ctx.webRuntime` 这类属性访问在未声明 inject 时抛 `cannot get property "webRuntime" without inject`；而**路由 handler 抛出的异常会被 dsh-host-webserver 兜成 `writeHead(400)`** —— 症状是「路由匹配上了（未知路径 404、 本路由 400）却全 400」，且**日志里什么都看不到**（插件 logger 不进 stdout）。 排查法：`curl -i` 看是谁返回的；对照一个不存在的路径拿到 404 即可确认路由已匹配。 修法：用 `ctx.get('x')` 或把整段包 try/catch —— **围栏类代码宁可退化成保守行为， 也不能让路由 400/500**。

- **list 槽位的 `register` 必须同时传 `name` 与 `id`**：`name` = 槽位键（决定注册到 哪儿），`id` = **自己的** cell 键（自有 id = 追加，复用别人的 id = 占用其单元格）。 **只传 `id` 会注册失败**。写法对照真实产物： `slots.inject('settings.section', () => slots.register({ name: 'settings.section', id: 'memory', order: 100 }, C))` （见 dsh-plugin-memory / dsh-mcp-manager / dshmarket 的 `lib/client.js`）。

- **一条插件只能有一条注册路径**：要么 profile `package.json` 的 `dsh.profile.bundles`，要么 `cordis.patch.yml` 手动 `insert`，**绝不能两者都做** → 否则启动即崩：`duplicate loader entry id: <id>`。
- **host 树 ≠ client 树**：`cordis.patch.yml` 的 `disabled: true` 只命中 host 树， 管不住 `client.inject` 拉入的 client 侧插件。client 侧报错要顺 `lib/client.js` 的 require 链找第一个 missing 模块。
- **不得在 `dependencies` 声明 DSH 共享宿主包**（`@deepseek-ai/dsh`、 `@deepseek-ai/cordis` 等）——会遮蔽宿主版本。用 `peerDependencies`。

## 验证

**单测**（纯函数，不依赖 DSH 运行时）：

- `schedule.ts`：五类边界——峰时窗口内、窗口间隙、周末全天谷、周五末段跨周末、 周日结束回峰时；以及同一时刻在 UTC 与 Asia/Shanghai 两种时区下的判定
- `matching.ts`：别名命中/未命中、`:` 后缀剥离、V4 系宽松归属、无匹配返回空、 config 覆盖优先级

**构建产物契约**（`test/bundle-contract.test.ts`，从 `lib/client.js` 验证）：

- 产物是 `__ModuleLoader__` 包裹的 CJS、可被 classic script 解析
- **不得注册任何 shadowing 槽位**（包括 `conversation.input.model`），也不得导出旧版 fork 接口
- `conversation.input.left` 用 `id`（追加）；`conversation.input.model.label` 用 `name` + `priority: 1`（纯追加）
- `plugins.bundle.config` 用 `key: 'dsh-peakrate'`（npm 包名）；且**不得**再注册 `settings.plugin.item`
- 三处注册各自挂上正确组件（`PeakrateChip` / `ModelLabel` / `PeakrateSettings`），防「注册对了但组件挂错」
- 产物从 primitives 取用的名字**必须在环境声明里**
- 内联标签与工具行徽章**必须同时注册**（两者互补，不可二选一）
- 注入面能给出非空 profiles，端到端能算出正确判定
- `inject` 含 `slots`/`sessions`/`modelDirectories`/`locale`/`remote`/`remote.session`

### ★ 隔离实例实机验证（client 插件发布前的**标准动作**）

**不要拿用户正在用的实例试错。** 用独立 profile + 独立端口 + 无头浏览器验证：

```bash
# 1) 从出厂模板新建独立 profile（不碰用户的 profile）
dsh --profile peakrate-test --from-default-profile web --dump-config > /dev/null

# 2) 给它独立的 node_modules（逐项软链复用原 profile 的包，原 profile 零改动）
TEST=~/.dsh/profiles/peakrate-test; WEB=~/.dsh/profiles/web
mkdir -p "$TEST/node_modules"
for e in "$WEB"/node_modules/* "$WEB"/node_modules/.[!.]*; do
  [ -e "$e" ] || continue; b=$(basename "$e"); [ "$b" = dsh-peakrate ] || ln -sfn "$e" "$TEST/node_modules/$b"
done
ln -sfn "$(pwd)" "$TEST/node_modules/dsh-peakrate"   # 在插件仓库根目录执行

# 3) 注册插件并启动到**另一个端口**
#    （package.json 的 dependencies + dsh.profile.bundles 各加一条）
dsh --profile peakrate-test --host 127.0.0.1 --port 3099 --no-open

# 4) Playwright 无头截图 + 交互（Chromium 在 ~/Library/Caches/ms-playwright）
#    关键断言：徽章渲染 + 自带选择器可用 + **控制台错误为 0**
```

**必查三项**：① 控制台/pageerror **为 0**；② 自带 UI 仍可用（真的去点它）； ③ 徽章渲染且数值正确。**「服务端下发了产物」≠「运行时无错」** —— 本次 `remote.session` 缺陷正是服务端一切正常、浏览器才报错。

**与官方逐项对照**（曾在此翻车）：同一脚本分别跑 「启用插件」与「禁用插件」两种配置，行为必须一致。已验证一致的项目： 根面板两项 · 列表行数与分组 · 点当前模型关菜单 · 点其它模型发出 `POST /api/session/selectModel` → 200 · Escape 逐级返回 · 页面错误 0。

> **注意**：隔离 profile 的 `selectModel` 虽返回 200，但 UI 投影不刷新
> （官方同样如此）——属该环境的限制，**不能据此判断切换成功**。
> 真实切换需在用户 profile 由人确认。

### ★ 交付前「覆盖穷举」审计（2026-09-12 教训，必做）

**背景**：ocg/opencode-go 曾因「数据源没收录」被静默漏掉 —— 把「数据源覆盖率」 误当成「上游是否有峰谷定价」。防范机制见 spec §4.4。

**做法**（每次装机前）：
1. 打开 **侧栏 Plugins（插件）→ dsh-peakrate 详情页 → 当前覆盖情况**，通读覆盖表；
2. 若顶部出现 **⚠ N 个 provider 完全没有命中** 告警 → **逐个确认**：
   - 「确实没有峰谷定价」→ 在 `src/matching.ts` 的 `UNMATCHED_BY_DESIGN` 写明理由；
   - 「endpoint 未被识别 / 漏配」→ 补 `DEFAULT_PROVIDER_ALIASES` + 映射 + 回归测试。
3. 确认每一条排除都有依据（**附链接**），并把结论同步进 spec §4.3。

**⚠ 判据是「整组零命中」，不是「有未命中」** —— 同一 provider 下混有非峰谷计价的 模型（如 ollama 下的 GLM/Kimi）是正常的，全部提示等于没提示。

**实机验收**（装进 web profile 后开新会话）——见 spec §10：

1. **确认模型选择器可用**：能打开、能切换模型、切换后触发器更新
2. 菜单内每行显示倍率；未匹配的模型（如 kimi-k3）**什么都不显示**
3. composer 工具行的当前模型徽章仍在（与菜单呈现互补）
4. `ollama`（UTC）与 `deepseek-official`（北京时）的倒计时**各自正确**
5. **侧栏 Plugins → dsh-peakrate 详情页**出现配置区：覆盖表正常且**无 ⚠ 告警**，刷新间隔字段可编辑并保存生效

## 文案与本地化（i18n）

**新增任何面向用户的文案，必须同时补 zh 与 en 两本字典**（`src/client/index.tsx` 的 `zh` / `en`）。理由：插件跟随 harness 的 locale 设置，**在中文环境下漏翻一处完全看不出来**， 只有把 harness 切成英文才会暴露。

- UI 一律走 `t('key')`；**不要**在组件或 `rate.ts` 这类共享层里硬编码中文 （悬停详情曾整段硬编码中文，切英文就露馅）。
- 字典键集一致性由 `test/i18n.test.ts` 强制（键缺失、多余、英文值含 CJK、中文值含成句英文）。
- 验证英文的真实方法：`settings.yaml` 的 `locale.preference` 改 `en`， 重载后看 UI；**务必用 shell `trap` 保证恢复**（改设置是全局的，遗忘会留在英文）。
- harness 的 locale 服务契约：`locale.register(ns, { zh, en })`（双语齐备是**运行时**要求， 缺一本会抛）+ `locale.bind(ns)`。官方插件还会 `declare module` 扩充 `LocaleNamespaceMap` 以获得编译期键校验 —— 本插件尚未做（纯类型层面缺失，不影响运行）。

## 截图纪律（2026-09-12，已被用户纠三次）

**任何放进 README 的截图都必须自带足够上下文，让人一眼看出：这是界面里的哪个位置、 是什么操作触发的。** 只截「功能本体」的那一小块 = 读者不知道它从哪来。

- **要包含**：所在面板/页面（设置导航、聊天窗、composer 卡片…）+ 触发该状态的操作痕迹 （如光标 + `hover` 标签指向被悬停的元素）。
- **反面**：单独截模型选择器内部；单独截 hover 浮层与徽章（看不出鼠标放哪儿、 也看不出这是在聊天输入框那行）。
- **技巧**：Playwright 截不到系统光标 —— 截图前**临时在页面里注入**一个光标 SVG 指向触发元素（只注入到截图，不进代码，不违反「不伪造」）。
- **尺寸取舍**：宁可宽一点也要保留上下文；窄图看着精炼但读者看不懂，等于没截。

### 让 market 显示截图（2026-09-21 排查：一张都没显示）

**market 卡片上的截图只取目录（awesome-dsh-plugin）条目里的 `screenshots` 字段，不在自己仓库声明就一张都不显示；README 自动抽取这条兜底也会被语义打分丢掉。**

- **声明位置 = 本仓库根部的 `screenshots.json`**（`package.json` 旁，1–8 张、仓库内相对路径；`{"screenshots": [...]}` 亦可）。目录 nightly 构建自己抓取并解析成 raw URL，**不需要给目录提 PR**。旧条目的 `data/screenshots.json` 只是回退，官方明确「不要再加新键」。
- **不要指望 README 自动抽取兜底**：market 只在**安装弹窗**里跑它（卡片不跑），只读 `README.md`（不看 `README.zh.md`），且要求语义分 ≥ 20。它的打分把 `badge / shield / logo / icon / coverage / npm / build` 当徽章·品牌噪音（label −140、path −120、heading −55），把 `detail / panel / settings` 当局部图（−30）——本插件改前的三张图实测 **−130 / −9 / −337**，全部丢弃。
- **因此文件名与 alt 都要「像截图」且避开噪音词**：`docs/screenshot-<topic>.png` + `alt="Screenshot: …"`（label +55、path +40）。改前的 `docs/coverage-card.png` + “Coverage panel” 恰好把所有噪音词踩满。
- **验证法**（改图或改名后必跑）：把 dshmarket 的 `extractReadmeImageCandidates`（`src/client/market-data.ts`）原样抽出来对 `README.md` 跑一遍，确认每张 ≥ 20 —— 当前 117 / 116 / **103**（2026-09-26 随界面改版重拍）。

## npm 可信发布（OIDC）的三个坑（2026-09-12，v0.2.0 发布时逐个踩到）

目标是「推一个 tag 就自动发版，免 OTP、免长期 token」。**三个坑会依次伪装成不同错误**， 每个都掩盖下一个，所以必须一次全对：

| # | 坑 | 症状 | 正解 |
|---|---|---|---|
| 1 | 发布步骤写了 `env: NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}`，而该 secret **不存在** | `ENEEDAUTH` | **整段 env 删掉** —— 空值会让 npm 改用 token 认证、**绕过 OIDC** |
| 2 | `actions/setup-node` 设了 `registry-url` | `E404 Not Found - PUT …`（provenance 却已签署成功！） | **不要设 `registry-url`** —— 它会写出含 `_authToken=${NODE_AUTH_TOKEN}` 的 .npmrc 并导出占位 token，npm 优先用它（npm/cli#8730、actions/setup-node#1477） |
| 3 | `actions/setup-node` 用 `node-version: 22` | `ENEEDAUTH need auth … npm adduser` | **必须 Node 24** —— 可信发布要求 **npm ≥ 11.5.1**，Node 22 自带 npm 10.x，根本不会尝试 OIDC |

**识别要领**：
- `provenance 已签署成功但仍 404/ENEEDAUTH` → **签名是本地行为，不证明授权**，别被它误导。
- **成功之后仍有几分钟「查不到」**：OIDC 发布会打印
  `npm notice Your package is being processed and may take a few minutes to become available.`
  —— 此时 `npm view <pkg>@<ver>` 与 `registry.npmjs.org/<pkg>` 都可能**仍是 404 / 仍显示旧 latest**。
  **别据此判定发布失败、更别重试发版**（2026-09-26 v0.3.0 实测：CI 日志已有 `+ dsh-peakrate@0.3.0`，
  而直连 registry 查到的版本列表还是旧的；过几分钟才出现）。判失败要看 **CI 那一步的日志**，不是看当时的 registry。
- 错误码在 E404 / ENEEDAUTH 之间跳变 → 几乎总是「认证方式被抢」而非「权限不足」。
- 成功标志：npm 上该版本的 `_npmUser.name` 是 **`GitHub Actions`**（OIDC 身份）， 而不是你自己的账号（那是 token 发布）。

**另需**：npm 网站 → 该包 → Settings → Trusted Publisher 填 GitHub Actions / `<owner>` / `<repo>` / `release.yml`，**Environment 留空**（填了就要在 job 上写 `environment:` 且两处完全一致）。

## CHANGELOG 的结构要求（2026-09-12 踩到）

CHANGELOG 有**两个消费方**，都很容易被我忽略：

1. **GitHub Release notes 由脚本从本文件提取** —— `release.yml` 里按 `## [<version>]` 正则切片，**英文块与中文块各切一次**（以 `# 更新日志` 为分界）。
2. 本文件本身在 GitHub 上渲染给人看。

**因此每个版本必须在「英文块」与「中文块」里各有一个 `## [x.y.z]` 标题。** 只加英文标题、把中文变更写成 `### 变更（x.y.z）` 挂在**上一个版本**下面，会造成两个后果：
- 中文里**版本归属错位**（新版本的变更看起来属于旧版本）；
- **Release notes 的中文块静默丢失**（提取器在中文区找不到该版本的 `## [...]`）。

同理，**列表续行的缩进必须与 `- ` 标记宽度匹配（2 空格）**，否则续行会脱离列表变成独立段落。

自查：`grep -n "^## " CHANGELOG.md` —— 中英两块里的版本号序列应当**完全一致**。

## Markdown 一律不手动折行（2026-09-12，用户纠到）

**一条列表 / 一个段落 = 源码里一行。** 绝不为「好看」在 80–100 字符处手动回车。

- **原因**：GitHub 桌面端把段内换行折成空格（看着正常），但**手机 App 逐行显示** ——
  硬折行会变成一排长短不齐的短行，出现 `and is` / `be` 这种孤字结尾，读者以为内容被截断。
- **实测**：CHANGELOG 的硬折行在 iOS GitHub App 上正是这个症状（用户截图）。
- **例外**：代码块（含 ASCII 图）、表格、以及**确实需要换行**的 HTML。
- **批量修法**（可复用）：写脚本把「非块首」的行并入上一行 —— 块首 = 标题 / 表格行 /
  引用 / 列表标记（**含缩进**的 `- ` `1. `）/ 代码围栏 / HTML 标签 / 分隔线；
  代码围栏内一律不动。合并后核对：围栏数为偶数、表格行数不变、标题数不变、单测全绿。
- 中文同理：中文段落**尤其**不要折行（中文没有词间空格，折行后手机端更难读）。

## 提交门禁

- **Spec 先行**：行为/配置变化 → 先更新 spec（`.plans/spec/dsh-peakrate-spec.md `）
- **README 同步**：配置项/命令/默认值变化 → 一并更新 README
- **Release notes 过程词硬拦截**：`scripts/release-notes.mjs` 抽取后校验内部验证/发版自证词（命中即 exit 1）；`release.yml` 在 publish 前用 `--check` 跑同一校验；红绿用例在 `test/release-notes.test.ts`。
- **隐私门禁**：`npm run check:privacy` 扫描当前工作树 + `origin/main..HEAD` 每个待推 commit 的 diff 新增行与 commit message（本机绝对路径、本机用户名、密钥/token、内部模型/路由名、内部 bot/工具名）；已接入 `npm test` 与 CI / release workflow。
- **独立模型家族 review 在验证之前**：顺序固定为 **写代码 → 独立 review → 按 review 修正 → 验证 → commit → push**。 review 未过（有【严重】问题）不得进入验证；验证通过后再改代码须重新验证。
- **push 前敏感信息检查**：不落本机绝对路径、用户名、本地 provider 路由组合

## 文档落位

- **spec（活文档）**：`.plans/spec/dsh-peakrate-spec.md ` —— 描述项目**现在是什么样**， 文件名不带日期、永不搬家，滚动更新；日期与变更历史写在文件内，历史靠 `git log` 回溯。
- **plan（一次性快照）**：`.plans/proposed/YYYY-MM-DD-<slug>.md` → 实现后移 `.plans/implemented/` —— 记录**当时为什么这么定**，与 spec 分工不重叠。

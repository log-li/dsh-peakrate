<div align="center">

# dsh-peakrate ⛰️

**给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的峰谷倍率徽章** —— 选模型前先看清它**此刻**什么价、多久后切换，按 provider、按模型分别判定。

> 🌐 **简体中文**: [README.zh.md](./README.zh.md) · **English**: [README.md](./README.md)

[![npm](https://img.shields.io/npm/v/dsh-peakrate)](https://www.npmjs.com/package/dsh-peakrate) [![license](https://img.shields.io/npm/l/dsh-peakrate)](./LICENSE) [![CI](https://github.com/log-li/dsh-peakrate/actions/workflows/ci.yml/badge.svg)](https://github.com/log-li/dsh-peakrate/actions/workflows/ci.yml)

<img src="docs/screenshot-model-selector.png" width="640" alt="截图：模型选择器，每一行都标出此刻的峰谷倍率" />

</div>

---

## 安装

```bash
dsh plugin --profile web add dsh-peakrate
```

从本地检出安装：`dsh plugin --profile web add ./path/to/dsh-peakrate`。`pnpm` 必须在 `PATH` 上（`dsh plugin` 会在 profile 目录里转发给 pnpm）。

**装完请重启 `dsh web`。** 然后在侧栏 **Plugins（插件）→ `dsh-peakrate`** 查看覆盖情况、编辑刷新间隔。

> 本插件接管了 `conversation.input.model` 槽位，你从 composer 打开的选择器是它自己的组件。各 DSH 版本下的具体表现见[兼容性](#兼容性)。

## 你会看到什么

- **模型选择器**：每一行都带该模型此刻适用的倍率 —— `2×` 峰时、`1×` / `0.5×` 谷时、`0.8× credits` 套餐，或限时 `campaign` 活动。没有时段计价的模型不显示徽章。
- **composer 工具行**：当前模型的倍率与倒计时常驻可见，不用开菜单。
- **悬停浮层**：此刻什么态、多久后变成什么；页面自绘、跟随主题，键盘聚焦也能唤出。

<img src="docs/screenshot-hover-rate-card.png" width="720" alt="截图：悬停浮层，显示此刻生效的倍率与切换时刻" />

| 态 | 含义 | 颜色 |
|---|---|---|
| `peak` | 标准价 | 橙 |
| `offPeak` | 折扣价 | 绿 |
| `campaign` | 限时活动（优先级高于常规峰谷） | 绿 |

每个 provider 用**自己的 IANA 时区**与**自己的时段规则**判定；所有窗口按真实时间戳计算，DST 切换、跨午夜窗口与法定节假日都算得准。全部文案经 harness 的 locale 服务，内置中文与英文两本字典。零运行时依赖，颜色只用 harness 的 `--dsw-*` 设计 token。

### 覆盖面板

**侧栏 Plugins（插件）→ `dsh-peakrate`**：逐 provider 列出「命中 / 未收录的模型」，对**整组零命中**的 provider 告警（静默漏配），可编辑刷新间隔并一键「立即刷新」。

<img src="docs/screenshot-settings-panel.png" width="760" alt="截图：插件面板里 dsh-peakrate 详情页 —— 可编辑的刷新间隔 + 各 provider 覆盖表" />

`npm run audit` 可在离线环境跑同一套覆盖检查。

## 配置

配置写在 profile 的 `cordis.patch.yml` 里：

```yaml
- id: peakrate
  config:
    # provider id → 目录里的 provider 名
    providerAliases:
      my-gateway: DeepSeek
    # 按 provider 限定模型模式；先匹配者胜
    modelMappings:
      - provider: my-gateway
        match: "^deepseek-v4"
        profile: deepseek-v4
      - provider: my-gateway
        match: "glm-5\\.3-flash"
        matchIsRegex: true
        profile: zai-glm-5-3-flash
    # 拉取间隔；0 表示关闭后台刷新
    refreshIntervalHours: 24
    catalogUrl: https://offpeakclock.com/pricing.json
    cachePath: ~/.dsh/peakrate/pricing.json
```

| 选项 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 后台刷新开关。也可在覆盖面板里改。 |
| `refreshIntervalHours` | `24` | 目录刷新间隔（小时）。`0` 关闭。也可在面板里改。 |
| `catalogUrl` | 公共目录 | 远端目录地址。 |
| `cachePath` | `~/.dsh/peakrate/pricing.json` | 最近一次成功拉取的磁盘缓存。 |
| `providerAliases` | 内置表 | 额外的 `provider id → 目录 provider` 映射，**覆盖内置**。 |
| `modelMappings` | 内置表 | 额外的 `provider + 模型模式 → profile` 映射，**先于内置尝试**。 |
| `customProfiles` | `[]` | 额外 profile：按 `id` 覆盖内置条目或新增；同样参与徽章判定。 |

`modelMappings` 默认是**前缀匹配**；写 `matchIsRegex: true` 则按正则。非法正则**不抛错**，只是永不命中。

## 数据来源

目录来自 [offpeakclock.com/pricing.json](https://offpeakclock.com/pricing.json)（`schemaVersion: 1`）。host 在启动时以及每 `refreshIntervalHours` 拉取、校验并缓存，再经带信任围栏的 `GET /peakrate/catalog` 下发；「立即刷新」走 `POST /peakrate/catalog`。连不上时客户端静默回退到内置快照，徽章不会因断网消失，数据更新也无需重新构建。

## 兼容性

| DeepSeek Harness | 状态 |
|---|---|
| `0.1.7-rc.2` / `0.3.x` | 支持。选择器接管对 `0.1.7-rc.2` 官方组件是完整超集；新 profile 安装已端到端验证。 |
| `0.4.0-rc.1`（`cordis@4.3.0`、`schemastery@3.21.0`） | 支持：双模式 peer 范围、构建与单测、宿主加载探针及隔离无头 web shell（零控制台/页面错误、工具行徽章、目录路由、设置卡片）均通过。 |

需要构建提供 `conversation.input.model` 与 `plugins.bundle.config` 槽位。插件只声明单个 `remote.session` 注入键，让 `0.3.x` 与 `0.4` 的 Cordis 都能正常激活。

**0.4 下的选择器限制**：移植版可正常使用、不崩溃，但仍基于 `@deepseek-ai/dsh-client-ui-model-selection@0.1.7-rc.2`，暂缺 0.4 新增的四个 `conversation.input.model.*` 子插槽（`label` / `teamIcon` / `options` / `pane`）与搜索 / 团队 / 移动端能力。后续可迁至官方 `conversation.input.model.label` 子插槽，见 [issue #2](https://github.com/log-li/dsh-peakrate/issues/2)。

[`.github/workflows/dsh-alpha-canary.yml`](./.github/workflows/dsh-alpha-canary.yml) 每 6 小时按 tag 隔离探测 `alpha` 与 `next` 两个 dist-tag 并各自维护 tracking issue。推 `v*` tag 即发版，预发布版本走 npm 的 `next` tag。提交遵循 [Conventional Commits](https://www.conventionalcommits.org/)；欢迎在 [github.com/log-li/dsh-peakrate](https://github.com/log-li/dsh-peakrate) 提 issue 与 PR。

## 许可

[MIT](./LICENSE) © Logan Lin

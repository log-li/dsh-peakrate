<div align="center">

# dsh-peakrate ⛰️

**Peak / off-peak rate badges for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)** — see each model's rate and switch countdown before you pick it, judged per provider and per model.

> 🌐 **简体中文**: [README.zh.md](./README.zh.md) · **English**: [README.md](./README.md)

[![npm](https://img.shields.io/npm/v/dsh-peakrate)](https://www.npmjs.com/package/dsh-peakrate) [![license](https://img.shields.io/npm/l/dsh-peakrate)](./LICENSE) [![CI](https://github.com/log-li/dsh-peakrate/actions/workflows/ci.yml/badge.svg)](https://github.com/log-li/dsh-peakrate/actions/workflows/ci.yml)

<img src="docs/screenshot-model-selector.png" width="640" alt="Screenshot: the model selector, with the current peak or off-peak rate on every row" />

</div>

---

## Install

```bash
dsh plugin --profile web add dsh-peakrate
```

Install from a local checkout with `dsh plugin --profile web add ./path/to/dsh-peakrate`. `pnpm` must be on your `PATH` (`dsh plugin` forwards to pnpm inside the profile directory).

**Restart `dsh web` after installing.** Then open **Plugins → `dsh-peakrate`** in the sidebar to see coverage and edit the refresh interval.

> On 0.4.x (and 0.3.x builds that declare it), the plugin keeps the official picker and adds rate badges through the inline `conversation.input.model.label` sub-slot; older builds fall back to its own full selector fork. See [Compatibility](#compatibility).

## What you see

- **Model selector**: every row shows the rate that applies to that model right now — `2×` peak, `1×` / `0.5×` off-peak, `0.8× credits`, or a limited-time `campaign`. Models without time-based pricing show no badge.
- **Composer tool row**: the current model's rate and countdown stay visible without opening a menu.
- **Hover card**: state now, countdown, and what it becomes next; themed in-page and reachable by keyboard focus.

<img src="docs/screenshot-hover-rate-card.png" width="720" alt="Screenshot: the hover card showing the rate in force now and when it switches" />

| State | Meaning | Colour |
|---|---|---|
| `peak` | Standard rate | amber |
| `offPeak` | Discounted rate | green |
| `campaign` | Limited-time promotion (outranks the regular cycle) | green |

Each provider is judged in **its own IANA time zone** against **its own schedule**. Windows are evaluated against real timestamps, so DST transitions, cross-midnight windows and public holidays come out right. Every string goes through the harness locale service; English and 简体中文 dictionaries are included. Zero runtime dependencies, and colours use the harness `--dsw-*` tokens.

### Coverage panel

**Plugins → `dsh-peakrate`** shows each provider's covered / uncovered models, warns when **nothing at all** matched a provider (silent misconfiguration), lets you edit the refresh interval, and offers **Refresh now**.

<img src="docs/screenshot-settings-panel.png" width="760" alt="Screenshot: the dsh-peakrate page in the Plugins view, with its editable refresh interval and the per-provider rate table" />

`npm run audit` runs the same coverage sweep offline.

## Configuration

Configuration lives in the profile's `cordis.patch.yml`:

```yaml
- id: peakrate
  config:
    # provider id → catalog provider name
    providerAliases:
      my-gateway: DeepSeek
    # provider-scoped model patterns; first match wins
    modelMappings:
      - provider: my-gateway
        match: "^deepseek-v4"
        profile: deepseek-v4
      - provider: my-gateway
        match: "glm-5\\.3-flash"
        matchIsRegex: true
        profile: zai-glm-5-3-flash
    # fetch interval; 0 disables the background refresh
    refreshIntervalHours: 24
    catalogUrl: https://offpeakclock.com/pricing.json
    cachePath: ~/.dsh/peakrate/pricing.json
```

| Option | Default | Description |
|---|---|---|
| `enabled` | `true` | Background refresh switch. Also editable in the coverage panel. |
| `refreshIntervalHours` | `24` | Hours between catalog refreshes. `0` disables it. Also editable in the panel. |
| `catalogUrl` | the public catalog | Remote catalog URL. |
| `cachePath` | `~/.dsh/peakrate/pricing.json` | On-disk cache of the last successful fetch. |
| `providerAliases` | built-in table | Extra `provider id → catalog provider` mappings. Yours win over the built-ins. |
| `modelMappings` | built-in table | Extra `provider + model pattern → profile` mappings. Yours are tried first. |
| `customProfiles` | `[]` | Additional profiles: override a bundled entry by `id`, or add a new one. They take part in badge judgement too. |

`modelMappings` entries are prefix matches by default; set `matchIsRegex: true` for a regular expression. Invalid regexes never match rather than throwing.

## Data source

The catalog is [offpeakclock.com/pricing.json](https://offpeakclock.com/pricing.json) (`schemaVersion: 1`). The host fetches it at boot and every `refreshIntervalHours`, validates it, and serves it over the fenced `GET /peakrate/catalog` route; **Refresh now** uses `POST /peakrate/catalog`. If the host is unreachable, the client silently falls back to the bundled snapshot, so badges never disappear offline. Data updates reach badges without rebuilding.

## Compatibility

| DeepSeek Harness | Status |
|---|---|
| `0.1.7-rc.2` / older `0.3.x` | Supported via the full `0.1.7-rc.2` selector fork (automatic fallback); fresh-profile install verified end-to-end. |
| `0.3.0-rc.2`+ | Supported via the official picker + our `conversation.input.model.label` inline contribution; build/tests and an isolated headless web shell pass. |
| `0.4.0-rc.1`–`0.4.0-rc.2` (`cordis@4.3.0`, `schemastery@3.21.0`) | Same inline contribution; dual-mode peer ranges, build/tests, host probe and an isolated headless web shell all pass. |

Requires a build providing `conversation.input.model` (0.3.x) or `conversation.input.model.label` (0.4.x) and `plugins.bundle.config`. The plugin keeps a single `remote.session` inject key so `0.3.x` and `0.4` Cordis both activate cleanly.

On 0.4.x the native search, Team, mobile and detail-pane features stay intact; the older fork remains only as an automatic 0.3.x fallback and can be removed when 0.3.x support ends ([issue #2](https://github.com/log-li/dsh-peakrate/issues/2)).

[`.github/workflows/dsh-alpha-canary.yml`](./.github/workflows/dsh-alpha-canary.yml) probes the `alpha` and `next` dist-tags every 6 hours in tag-isolated jobs: a red tag opens a tracking issue, recovery to green posts a comment and auto-closes it, and a later regression opens a new issue. Releases are cut by pushing a `v*` tag; prereleases go to npm's `next` tag. Commits follow [Conventional Commits](https://www.conventionalcommits.org/); issues and PRs are welcome at [github.com/log-li/dsh-peakrate](https://github.com/log-li/dsh-peakrate).

## License

[MIT](./LICENSE) © Logan Lin

/**
 * 0.4.x 官方 `conversation.input.model.label` 内联子插槽贡献。
 *
 * 官方模型选择器组件（`@deepseek-ai/dsh-client-ui-model-selection`）在 trigger / 根面板当前值 / 每个可选模型行调用
 * `renderSlot('conversation.input.model.label', { provider, model, placement, selected },
 * { fallback })`，并在外层包裹 `<span data-provider-id data-model-id>`。
 * 本组件只渲染**非交互内联标签**：官方模型名 + 原有 `model.badge`（如有）+ PeakRate
 * 倍率徽章（含内层 `title` 详情）。选择、搜索、Team、移动端与详情面板全部归官方所有。
 *
 * 与 composer 工具行徽章共用 `rateFor` 与 `detailText`，判定口径一致。
 */
import * as React from 'react'
import { formatCountdown } from '../schedule.js'
import { detailText, rateFor, type Translate } from './rate.js'
import { RateIcon } from './icons.js'
import type { MatchConfig, RateProfile } from '../matching.js'

/** 对齐官方 `ModelLabelOwner`（`@deepseek-ai/dsh-client-ui-model-selection`）。 */
export interface ModelLabelOwner {
  provider: { id: string; name: string }
  model: {
    id: string
    name: string
    badge?: { text: string | Record<string, string>; tone?: string }
  }
  placement: 'trigger' | 'menu' | 'option'
  selected: boolean
}

export interface ModelLabelProps extends ModelLabelOwner {
  profiles: () => RateProfile[]
  config: () => MatchConfig
  t: Translate
  resolveText?: (text: unknown) => string
}

/** 每 30 秒刷新一次倒计时；所有行共用一个定时器，卸载后自动停止。 */
let revision = 0
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined
function subscribeTick(fn: () => void): () => void {
  listeners.add(fn)
  if (timer === undefined) {
    timer = setInterval(() => {
      revision += 1
      for (const listener of listeners) listener()
    }, 30_000)
  }
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

function resolveBadgeText(
  text: string | Record<string, string>,
  resolveText?: (text: unknown) => string,
): string {
  if (typeof text === 'string') return text
  if (resolveText !== undefined) return resolveText(text)
  return text.en ?? ''
}

/**
 * 内联标签：官方模型名（+ 原有 badge）+ PeakRate 倍率徽章与悬停详情。
 * 未命中 profile 时只渲染官方内容，不追加任何东西。
 */
export function ModelLabel(props: ModelLabelProps): React.ReactElement {
  // 倒计时按共享心跳重算，避免长会话里数字停住
  React.useSyncExternalStore(subscribeTick, () => revision, () => revision)
  const rate = rateFor(
    props.provider.id,
    props.model.id,
    props.profiles(),
    props.config(),
    new Date(),
  )
  const officialBadge = props.model.badge === undefined
    ? null
    : React.createElement(
        'span',
        {
          className: 'dsh-peakrate-label-badge',
          'data-tone': props.model.badge.tone,
        },
        resolveBadgeText(props.model.badge.text, props.resolveText),
      )
  const peakrateBadge = rate === undefined
    ? null
    : React.createElement(
        'span',
        {
          className: `dsh-peakrate-chip dsh-peakrate-${rate.period}`,
        },
        React.createElement(
          'span',
          {
            className: 'dsh-peakrate-chip-badge',
            title: detailText(rate, formatCountdown, props.t, props.model.name),
          },
          React.createElement(RateIcon, { period: rate.period, size: 12 }),
          rate.badge,
          formatCountdown(rate.minutesUntilSwitch) === ''
            ? null
            : ` · ${formatCountdown(rate.minutesUntilSwitch)}`,
        ),
      )

  // 与官方 fallback 一致：trigger 上 badge 在名字前，菜单/选项行在名字后
  return React.createElement(
    'span',
    { className: 'dsh-peakrate-label' },
    props.placement === 'trigger' ? officialBadge : null,
    React.createElement('span', { className: 'dsh-peakrate-label-name' }, props.model.name),
    props.placement === 'trigger' ? null : officialBadge,
    peakrateBadge,
  )
}

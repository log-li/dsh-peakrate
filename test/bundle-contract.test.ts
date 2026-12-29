/**
 * 构建产物契约测试 —— 从**构建产物**出发验证 client 半边的注册契约。
 *
 * 背景（2026-09-12 两次实机事故）：
 * 1. client 注册 slot 时漏传 `inject` 注入面 → 组件拿不到数据 → UI 一个徽章都不显示；
 * 2. 注册到 `conversation.input.model`（single + replaceRisk: shadows-shipped-ui）
 *    → **遮蔽自带模型选择器**，且替换实现残缺 → **用户无法切换模型**。
 *
 * 两次都是「纯函数单测全绿、实机才炸」。本文件因此从构建产物出发验证**注册契约**，
 * 特别是**绝不允许注册到会遮蔽自带 UI 的槽位**。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const clientBundle = fileURLToPath(new URL('../lib/client.js', import.meta.url))

/**
 * 已知会**遮蔽自带 UI** 的槽位（replaceRisk: shadows-shipped-ui）。
 * 本插件必须**永不**注册到这些槽位——注册即替换官方实现。
 *
 * 来源：Client Slots Inspect Provider（listSubTree）实测。
 */
const SHADOWING_SLOTS = [
  'conversation.input.model', // single · 模型选择器（2026-09-12 事故槽位）
  'conversation.composer.bar',
  'conversation.composer',
  'conversation.session',
  'conversation.input.plan',
  'conversation.input.attachments',
  'sidebar',
  'main',
  'rightbar',
  'root',
]

/** 在模拟浏览器环境下执行 client bundle，返回其导出的模块。 */
/** 从**构建产物**读取「有意接管」清单（保证断言对象与线上一致）。 */
function intentionalShadowing(): Record<string, string> {
  return (loadBundle().INTENTIONALLY_SHADOWED ?? {}) as Record<string, string>
}

function loadBundle(): Record<string, unknown> {
  const code = readFileSync(clientBundle, 'utf8')
  const fakeReact = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) =>
      ({ type, props: { ...props, children } }),
    useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
    useEffect: () => {},
    useSyncExternalStore: (_s: unknown, get: () => unknown) => get(),
  }
  // UI primitive 面：本插件在 apply() 期**真的会用到**的是设置表单工具箱
  // （构造分阶段表单模型），所以这里必须给出可用替身；图标/Toast 等只在渲染期
  // 被取用，跳过即可。
  const fakePrimitives = {
    SettingsForm: () => null,
    SettingsValueField: () => null,
    settingsNumberField: (field: string) => ({ field }),
    SettingsFormModel: class {
      bind<S>(project: () => S): { getSnapshot: () => S; subscribe: (fn: () => void) => () => void } {
        return { getSnapshot: () => project(), subscribe: () => () => {} }
      }
      shell(): Record<string, unknown> {
        return {
          available: true,
          writable: true,
          dirty: false,
          invalid: false,
          saving: false,
          failed: false,
        }
      }
      field(name: string): Record<string, unknown> {
        return { field: name, text: '', overridden: false, invalid: false }
      }
      actions(): Record<string, unknown> {
        return { edit: () => {}, resetField: () => {}, save: () => {}, discard: () => {} }
      }
      dispose(): void {}
    },
  }
  let mod: Record<string, unknown> | undefined
  const win = {
    __ModuleLoader__: {
      load: ({ factory }: { factory: (r: (n: string) => unknown) => Record<string, unknown> }) => {
        mod = factory((name: string) => {
          if (name === 'react') return fakeReact
          if (name === '@deepseek-ai/dsh-client-ui-primitives') return fakePrimitives
          return null
        })
      },
    },
  }
  // eslint-disable-next-line no-new-func
  new Function('window', code)(win)
  if (mod === undefined) throw new Error('bundle 未调用 __ModuleLoader__.load')
  return mod
}

/** 记录 apply() 实际注册到的槽位与选项。 */
interface Registration {
  slot: string
  options: Record<string, unknown>
  /** register 的第二个实参：被挂上去的组件。 */
  component: unknown
}

/**
 * 用假的 client ctx 跑一遍 apply()，捕获注册行为。
 *
 * 复刻真实契约：`ctx.inject(deps, cb)` 会以「有属性访问的 scope」回调，
 * 并提供 slots / modelDirectories / sessions / locale / configForms 服务。
 */
function captureRegistration(): Registration[] {
  return captureWith({ subagentAddress: () => undefined }).regs
}

/** 完整捕获报告（注册表 + configForms 取过的命名空间）。 */
function captureReport(): {
  regs: Registration[]
  namespaces: string[]
} {
  const { regs, namespaces } = captureWith({ subagentAddress: () => undefined })
  return { regs, namespaces }
}

/** 可按需定制 sessions 服务与宿主是否声明 label 子插槽的捕获。 */
function captureWith(
  sessions: { subagentAddress: (sessionId: string) => unknown },
  labelSlot = false,
): { regs: Registration[]; opts: () => Record<string, unknown>; namespaces: string[] } {
  const mod = loadBundle() as { apply: (ctx: unknown) => void }
  const out: Registration[] = []
  const namespaces: string[] = []
  let pendingSlot = ''
  const declared = new Set([
    'conversation.input.left',
    'conversation.input.model',
    'plugins.bundle.config',
    ...(labelSlot ? ['conversation.input.model.label'] : []),
  ])

  const slots = {
    spec: (key: string) =>
      key === 'conversation.input.model.label' && labelSlot
        ? { kind: 'single', scope: 'session', inline: true }
        : key === 'conversation.input.model' || key === 'conversation.input.left'
          ? { kind: 'single' }
          : undefined,
    inject: (key: string, cb: () => (() => void) | void) => {
      pendingSlot = key
      if (!declared.has(key)) return () => {}
      const dispose = cb()
      return () => {
        dispose?.()
        for (let i = out.length - 1; i >= 0; i--) {
          if (out[i]!.slot === key) out.splice(i, 1)
        }
      }
    },
    register: (opts: Record<string, unknown>, component?: unknown) => {
      out.push({ slot: pendingSlot, options: opts, component })
      return () => {
        const i = out.findIndex((r) => r.options === opts)
        if (i >= 0) out.splice(i, 1)
      }
    },
  }
  const modelDirectories = {
    directoryFor: () => ({
      store: { getSnapshot: () => ({ current: null }), subscribe: () => () => {} },
    }),
  }
  // client 侧配置表单服务：entryId **就是** host 配置命名空间（0.1.7 起恒等）。
  const configForms = {
    get: (namespace: string) => {
      namespaces.push(namespace)
      return {
        getSnapshot: () => ({ status: 'ready', value: {}, writable: true, revision: 1 }),
        subscribe: () => () => {},
        mutate: async () => true,
      }
    },
  }
  const locale = {
    register: () => {},
    bind: () => (key: string) => key,
    resolveText: (text: unknown) =>
      typeof text === 'string' ? text : (text as Record<string, string>).en ?? '',
  }

  // 注入作用域：**以属性**暴露服务（cordis 的服务代理要求属性访问才绑定调用方
  // 上下文；实现里也因此不能用 get()，否则运行时抛 remote.session 缺 inject）。
  const fakeCtx = {
    inject: (
      _deps: string[],
      cb: (scope: {
        slots: unknown
        modelDirectories: unknown
        sessions: unknown
        configForms: unknown
        locale: unknown
      }) => void,
    ) => {
      cb({ slots, modelDirectories, sessions, configForms, locale })
    },
    effect: () => () => {},
  }
  mod.apply(fakeCtx)
  return { regs: out, opts: () => out[0]!.options, namespaces }
}

beforeAll(() => {
  if (!existsSync(clientBundle)) {
    execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'ignore' })
  }
}, 180_000)

describe('client bundle 格式契约', () => {
  it('是 __ModuleLoader__ 包裹的 CJS（无裸 ESM import）', () => {
    const code = readFileSync(clientBundle, 'utf8')
    expect(code.startsWith('window.__ModuleLoader__.load({')).toBe(true)
    expect(/^\s*import\s/m.test(code)).toBe(false)
    expect(/^\s*export\s/m.test(code)).toBe(false)
  })

  it('能被 classic script 语法解析', () => {
    const code = readFileSync(clientBundle, 'utf8')
    expect(() => new Function('window', code)).not.toThrow()
  })

  it('导出 apply 与 name', () => {
    const mod = loadBundle()
    expect(typeof mod.apply).toBe('function')
    expect(mod.name).toBe('dsh-peakrate-client')
  })

  /** ★ 回归：插件级 inject 必须包含 modelDirectories 运行所需的依赖。
   *
   * `modelDirectories.directoryFor()` 内部要解析会话的模型选择投影，依赖
   * `remote.session`。缺了它会在**浏览器运行时**抛
   * `cannot get property "remote.session" without inject`——纯函数单测抓不到，
   * 只有实机浏览器能暴露（2026-09-12 实测：徽章渲染 + 该错误同时出现）。
   * 这里把依赖固化成静态断言。
   */
  it('inject 列表含 slots / sessions / modelDirectories / remote.session，且不双列 remote:session', () => {
    const mod = loadBundle()
    const inject = mod.inject as string[]
    expect(Array.isArray(inject)).toBe(true)
    for (const dep of ['slots', 'sessions', 'modelDirectories', 'remote', 'remote.session']) {
      expect(inject, `inject 缺少 ${dep}`).toContain(dep)
    }
    // 0.4 alpha cordis 会把注入名和提供方的 `.` 统一归一化成 `:`，
    // 单个 `remote.session` 在 0.3.x 与 0.4 alpha 都匹配；
    // 而 0.3.x 要求每个 inject 键都有实现，双列 `remote:session` 会让插件
    // 静默停在 INACTIVE（4.0.2 / 4.2.1 实测）。
    expect(inject).not.toContain('remote:session')
  })
})

describe('★ 回归：绝不【意外】注册到会遮蔽自带 UI 的槽位', () => {
  it('除「有意接管」清单外，不得注册任何 shadowing 槽位', () => {
    const regs = captureRegistration()
    expect(regs.length).toBeGreaterThan(0)
    const allowed = Object.keys(intentionalShadowing())
    for (const r of regs) {
      if (allowed.includes(r.slot)) continue
      expect(SHADOWING_SLOTS, `禁止注册到遮蔽槽位：${r.slot}`).not.toContain(r.slot)
    }
  })

  it('「有意接管」的槽位必须写明理由（防止无理由遮蔽）', () => {
    for (const [slot, reason] of Object.entries(intentionalShadowing())) {
      expect(reason.length, `${slot} 必须写明接管理由`).toBeGreaterThan(20)
    }
  })

  it('注册三处：工具行徽章、模型选择器（有意接管）、bundle 配置页', () => {
    const regs = captureRegistration()
    expect(regs.map((r) => r.slot).sort()).toEqual([
      'conversation.input.left',
      'conversation.input.model',
      'plugins.bundle.config',
    ])
  })

  /** ★ 回归（2026-09-26，0.1.7-rc.2 适配）：
   * `settings.plugin.item` 在 0.1.7 已被**删除** —— 往它注册既不报错也不渲染
   * （`slots.inject` 只是等一个永远不会声明的槽位），卡片会静默消失。
   * 本插件的配置页因此迁到 `plugins.bundle.config`，这里把它钉死。
   */
  it('不得再注册到 0.1.7 已删除的 settings.plugin.item', () => {
    const regs = captureRegistration()
    expect(regs.map((r) => r.slot)).not.toContain('settings.plugin.item')
  })

  it('配置页注册到 plugins.bundle.config，key = npm 包名 dsh-peakrate', () => {
    const { regs, namespaces } = captureWith({ subagentAddress: () => undefined })
    const card = regs.find((r) => r.slot === 'plugins.bundle.config')
    expect(card, '缺少 bundle 配置页注册').toBeDefined()
    expect(card?.options.name).toBe('plugins.bundle.config')
    // keyed 槽位按 **bundle 的包名**派发 key（不是 host 配置命名空间），
    // 用错 key 会让「配置」区整块不渲染。
    expect(card?.options.key).toBe('dsh-peakrate')
    // 表单数据面取的是 host 配置命名空间（= profile entry id）
    expect(namespaces).toEqual(['peakrate'])
  })

  it('配置页注入面带表单快照（hooks.settings）与倍率数据面', () => {
    const { regs } = captureWith({ subagentAddress: () => undefined })
    const card = regs.find((r) => r.slot === 'plugins.bundle.config')
    const face = (card?.options.inject as () => Record<string, unknown>)()
    const hooks = face.hooks as { settings?: { getSnapshot: () => unknown } } | undefined
    expect(hooks?.settings?.getSnapshot()).toBeDefined()
    // 官方 SettingsForm 需要的分阶段表单动作
    for (const action of ['edit', 'resetField', 'save', 'discard']) {
      expect(typeof face[action], `配置页缺少表单动作 ${action}`).toBe('function')
    }
    expect(face.peakrate).toBeDefined()
  })

  it('同时传 name（槽位键）与 id（自有 cell 键）—— 只给 id 无法注册', () => {
    const regs = captureRegistration()
    const opts = regs[0]!.options
    // name 决定「注册到哪个槽位」，缺了它 register 无从归属
    expect(opts.name).toBe('conversation.input.left')
    // id 决定「是追加还是占用别人的单元格」——自有 id = 纯追加
    expect(opts.id).toBe('peakrate')
  })

  /** ★ 回归（AGENTS.md 一直声称有这条守卫，实际此前并不存在）：
   * single 槽位同一优先级只允许一个注册，官方占 0；不给更低 priority 会**直接抛错**，
   * 而给成 0 或更高则会静默换成官方实现（菜单内倍率全没了）。
   */
  it('接管 single 槽位必须给 priority: -1（官方占 0，最低者渲染）', () => {
    const regs = captureRegistration()
    const seat = regs.find((r) => r.slot === 'conversation.input.model')
    expect(seat, '缺少模型选择器接管').toBeDefined()
    expect(seat?.options.priority).toBe(-1)
  })

  it('三处注册各自挂上正确的组件（防止「注册对了但组件挂错」）', () => {
    const report = captureReport()
    const byName = (slot: string): string => {
      const reg = report.regs.find((r) => r.slot === slot)
      const component = reg?.component as { name?: string } | undefined
      return component?.name ?? ''
    }
    expect(byName('conversation.input.left')).toBe('PeakrateChip')
    expect(byName('conversation.input.model')).toBe('ModelSelect') // 0.3.x 回退路径
    expect(byName('plugins.bundle.config')).toBe('PeakrateSettings')
  })

  it('接管 conversation.input.model 时必须同时保留工具行徽章（两者互补）', () => {
    const regs = captureRegistration()
    expect(regs.some((r) => r.slot === 'conversation.input.model')).toBe(true)
    // 原显示不被替换：追加式徽章必须仍在
    expect(regs.some((r) => r.slot === 'conversation.input.left')).toBe(true)
  })
})

describe('★ 回归：primitives 取用的名字必须真实存在（0.1.5→0.1.7 图标改名事故）', () => {
  /** 环境声明的文件名（与 src/client/primitives.d.ts 一致）。 */
  const primitivesShim = fileURLToPath(new URL('../src/client/primitives.d.ts', import.meta.url))

  it('构建产物从 primitives 取的每个名字，都必须出现在环境声明里', () => {
    const code = readFileSync(clientBundle, 'utf8')
    const accessed = [...code.matchAll(/import_dsh_client_ui_primitives\d*\.([A-Za-z0-9_]+)/g)].map(
      (m) => m[1] as string,
    )
    expect(accessed.length, '产物里没找到 primitives 的取用点（探针失效）').toBeGreaterThan(5)
    const declared = new Set(
      [...readFileSync(primitivesShim, 'utf8').matchAll(/export (?:const|function|class) ([A-Za-z0-9_]+)/g)].map(
        (m) => m[1] as string,
      ),
    )
    const missing = [...new Set(accessed)].filter((name) => !declared.has(name))
    expect(missing, `产物取了声明里没有的名字（tsc 抓不到，运行时是 undefined）: ${missing}`).toEqual([])
  })

  it('不得再取 0.1.7 已删除的旧图标名 Icon*Outline16 / Icon*Outline14', () => {
    const code = readFileSync(clientBundle, 'utf8')
    const accessed = [
      ...new Set(
        [...code.matchAll(/import_dsh_client_ui_primitives\d*\.([A-Za-z0-9_]+)/g)].map(
          (m) => m[1] as string,
        ),
      ),
    ]
    // 旧名在 0.1.7 的导出面上不存在 → 取到 undefined → render 期抛
    // 「Element type is invalid」，整块模型选择器崩掉（用户换不了模型）。
    const legacy = accessed.filter((name) => /Outline(16|14)$/.test(name))
    expect(legacy, `这些图标名在 0.1.7 已不存在: ${legacy}`).toEqual([])
  })
})

describe('★ 回归：注册时必须提供 inject 注入面（否则 UI 无数据）', () => {
  it('options.name 必须与 slots.inject 的槽位键一致（否则注册错位）', () => {
    const regs = captureRegistration()
    for (const r of regs) {
      expect(r.options.name, 'options.name 应与 inject 的槽位键一致').toBe(r.slot)
    }
  })

  it('register 的 options 带 inject 函数，且能给出非空 profiles', () => {
    const regs = captureRegistration()
    const opts = regs[0]!.options

    expect(typeof opts.inject).toBe('function')
    const face = (opts.inject as (sessionId: string) => Record<string, unknown>)('session-1')
    expect(face.available).toBe(true)
    expect(face.directory).toBeDefined()

    const peakrate = face.peakrate as { profiles: () => unknown[] }
    expect(peakrate).toBeDefined()
    expect(peakrate.profiles().length).toBeGreaterThan(0)
  })

  it('注入的 profiles 覆盖本机三个关键 profile', () => {
    const regs = captureRegistration()
    const face = (regs[0]!.options.inject as (s: string) => Record<string, unknown>)('session-1')
    const ids = (face.peakrate as { profiles: () => { id: string }[] })
      .profiles()
      .map((p) => p.id)
    expect(ids).toContain('deepseek-v4')
    expect(ids).toContain('ollama-deepseek-v4')
    expect(ids).toContain('xiaomi-mimo-v2-5-token-plan')
  })

  it('子代理会话（subagentAddress 非空）时 available 为 false', () => {
    const { opts } = captureWith({ subagentAddress: () => 'agent-1' })
    const face = (opts().inject as (s: string) => Record<string, unknown>)('session-1')
    expect(face.available).toBe(false)
  })
})

describe('★ 端到端：仍能算出正确判定（ollama 峰 / 官方谷）', () => {
  it('同一模型经不同 provider 判定相反；未匹配返回 undefined', () => {
    const mod = loadBundle() as {
      rateFor: (
        p: string,
        m: string,
        profs: unknown[],
        cfg: unknown,
        now: Date,
      ) => { period: string } | undefined
    }
    const regs = captureRegistration()
    const face = (regs[0]!.options.inject as (s: string) => Record<string, unknown>)('session-1')
    const profiles = (face.peakrate as { profiles: () => unknown[] }).profiles()
    const now = new Date('2026-09-14T13:00:00Z') // 周一 13:00 UTC

    expect(mod.rateFor('ollama', 'deepseek-v4-flash:0731', profiles, {}, now)?.period).toBe('peak')
    expect(mod.rateFor('deepseek-official', 'deepseek-v4-flash', profiles, {}, now)?.period).toBe(
      'offPeak',
    )
    expect(mod.rateFor('ollama', 'glm-5.3', profiles, {}, now)).toBeUndefined()
  })
})

/* ------------------------------------------------------------------ *
 * 0.4.x 官方 conversation.input.model.label 子插槽路径
 * ------------------------------------------------------------------ */

/** 从假 React 元素树里收集所有文本与 title 属性。 */
function inspectTree(node: unknown): { text: string[]; titles: string[]; tones: string[] } {
  const text: string[] = []
  const titles: string[] = []
  const tones: string[] = []
  const walk = (n: unknown): void => {
    if (n === null || n === undefined || typeof n !== 'object') {
      if (n !== null && n !== undefined) text.push(String(n))
      return
    }
    if (Array.isArray(n)) {
      for (const item of n) walk(item)
      return
    }
    const el = n as { props?: Record<string, unknown> }
    const props = el.props ?? {}
    if (typeof props.title === 'string') titles.push(props.title)
    if (typeof props['data-tone'] === 'string') tones.push(props['data-tone'])
    if (props.children !== undefined) walk(props.children)
  }
  walk(node)
  return { text, titles, tones }
}

describe('★ 0.4.x：conversation.input.model.label 内联子插槽（不遮蔽官方选择器）', () => {
  it('导出 LABEL_SLOT 与 supportsModelLabelSlot，按 slots.spec 确定性判定宿主', () => {
    const mod = loadBundle() as {
      LABEL_SLOT: string
      supportsModelLabelSlot: (slots: { spec?: (key: string) => { kind?: string } | undefined }) => boolean
    }
    expect(mod.LABEL_SLOT).toBe('conversation.input.model.label')
    expect(mod.supportsModelLabelSlot({ spec: () => ({ kind: 'single' }) })).toBe(true)
    expect(mod.supportsModelLabelSlot({ spec: () => undefined })).toBe(false)
    expect(mod.supportsModelLabelSlot({})).toBe(false)
  })

  it('0.4.x 只追加 label 子插槽，绝不注册 conversation.input.model（零遮蔽）', () => {
    const regs = captureWith({ subagentAddress: () => undefined }, true).regs
    expect(regs.map((r) => r.slot).sort()).toEqual([
      'conversation.input.left',
      'conversation.input.model.label',
      'plugins.bundle.config',
    ])
    const label = regs.find((r) => r.slot === 'conversation.input.model.label')
    expect(label?.options.name).toBe('conversation.input.model.label')
    // priority: 1 让出更高优先级，避免与第三方 label 贡献发生 single 冲突
    expect(label?.options.priority).toBe(1)
    expect((label?.component as { name?: string })?.name).toBe('ModelLabel')
    expect((label?.options.inject as () => Record<string, unknown>)().resolveText).toBeTypeOf('function')
  })

  it('0.3.x 宿主自动回退 fork（priority: -1），不注册 label 子插槽', () => {
    const regs = captureWith({ subagentAddress: () => undefined }, false).regs
    expect(regs.map((r) => r.slot)).not.toContain('conversation.input.model.label')
    expect(regs.find((r) => r.slot === 'conversation.input.model')?.options.priority).toBe(-1)
  })

  it('ModelLabel 对 trigger / menu / option 三种 placement 均渲染官方名、原 badge 与倍率徽章', () => {
    // ModelLabel 按当前时刻判定倍率；钉死 Monday 13:00 UTC（ollama peak 2×），
    // 避免测试在真实峰时窗口里偶发失败。
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-14T13:00:00Z'))
    try {
      const regs = captureWith({ subagentAddress: () => undefined }, true).regs
      const label = regs.find((r) => r.slot === 'conversation.input.model.label')!
      const face = (label.options.inject as () => Record<string, unknown>)()
      const ModelLabel = label.component as (props: Record<string, unknown>) => unknown

      for (const placement of ['trigger', 'menu', 'option']) {
        const tree = ModelLabel({
          provider: { id: 'ollama', name: 'Ollama' },
          model: {
            id: 'deepseek-v4-flash:0731',
            name: 'DeepSeek-V41-Flash',
            badge: { text: { en: 'Free' }, tone: 'success' },
          },
          placement,
          selected: placement === 'trigger',
          profiles: face.profiles,
          config: face.config,
          t: face.t,
          resolveText: face.resolveText,
        })
        const out = inspectTree(tree)
        expect(out.text, placement).toContain('DeepSeek-V41-Flash')
        expect(out.text, placement).toContain('Free') // 保留原有 model.badge
        expect(out.tones, placement).toContain('success')
        expect(out.text.some((s) => s.includes('2×')), placement).toBe(true) // 倍率徽章
        expect(out.titles.some((s) => s.includes('DeepSeek-V41-Flash')), placement).toBe(true) // 内层 title 详情
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('未命中 profile 的官方模型只显示官方名与 badge，不追加倍率徽章', () => {
    const regs = captureWith({ subagentAddress: () => undefined }, true).regs
    const label = regs.find((r) => r.slot === 'conversation.input.model.label')!
    const face = (label.options.inject as () => Record<string, unknown>)()
    const ModelLabel = label.component as (props: Record<string, unknown>) => unknown
    const tree = ModelLabel({
      provider: { id: 'ollama', name: 'Ollama' },
      model: { id: 'glm-5.3', name: 'GLM 5.3' },
      placement: 'option',
      selected: false,
      profiles: face.profiles,
      config: face.config,
      t: face.t,
      resolveText: face.resolveText,
    })
    const out = inspectTree(tree)
    expect(out.text).toEqual(['GLM 5.3'])
    expect(out.titles).toEqual([])
  })
})

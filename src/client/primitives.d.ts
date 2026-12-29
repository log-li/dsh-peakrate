/**
 * `@deepseek-ai/dsh-client-ui-primitives` 的环境声明。
 *
 * 该包**不在本项目的 node_modules 里**：DSH 前端 shell 把它作为 baseline 模块
 * 注册进 `window.__ModuleLoader__`，client 插件批次在**运行时**按名 require 到它。
 * 因此这里只声明本插件实际用到的导出（对齐 DSH 0.4.x 的导出面）。
 */
declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type * as React from 'react'

  /* ------------------------------------------------------------------ *
   * 设置表单（`settings-form/`）—— 官方「插件配置」卡片的**分阶段表单**工具箱。
   * 用户编辑先落在草稿上，只有 save 才写成一次 revision 围栏内的文档变更。
   * ------------------------------------------------------------------ */

  /** 一个 host 配置命名空间的表单读数（ui-settings 的 ConfigForm 快照）。 */
  export interface SettingsFormScopeSnapshot<T> {
    status: 'loading' | 'ready' | 'unavailable'
    value: T | undefined
    base: unknown
    user: unknown
    writable: boolean
    revision: number | undefined
  }

  /** 一次保存要写的路径编辑。 */
  export type SettingsFormPathOp =
    | { op: 'set'; path: readonly string[]; value: unknown }
    | { op: 'unset'; path: readonly string[] }

  /** 表单要读写的那个命名空间（= `configForms.get(namespace)` 的返回值）。 */
  export interface SettingsFormScope<T> {
    getSnapshot: () => SettingsFormScopeSnapshot<T>
    subscribe: (listener: () => void) => () => void
    mutate: (
      ops: readonly SettingsFormPathOp[],
      expectedRevision?: number,
    ) => Promise<boolean>
  }

  /** 一个字段的草稿态。 */
  export interface SettingsFieldState {
    text: string
    overridden: boolean
    invalid: boolean
  }

  /** 卡片级表单状态。 */
  export interface SettingsFormShell {
    available: boolean
    writable: boolean
    dirty: boolean
    invalid: boolean
    saving: boolean
    failed: boolean
  }

  /** 每个卡片注入的写操作。 */
  export interface SettingsFormActions {
    edit: (field: string, text: string) => void
    resetField: (field: string) => void
    save: () => void
    discard: () => void
  }

  /** 表单框所需的文案。 */
  export interface SettingsFormLabels {
    unavailable: string
    readOnly: string
    saveFailed: string
    save: string
    saving: string
  }

  /** 数字字段的转换规则（`settingsNumberField()` 的返回值）。 */
  export interface SettingsFieldSpec {
    field: string
  }

  /** 整数/数字字段。 */
  export function settingsNumberField(field: string): SettingsFieldSpec

  /** 把某个命名空间的分阶段表单模型：草稿 → 一次 revision 围栏保存。 */
  export class SettingsFormModel<T> {
    constructor(scope: SettingsFormScope<T>, specs: SettingsFieldSpec[], secrets?: unknown[])
    bind<S>(project: () => S): { getSnapshot: () => S; subscribe: (fn: () => void) => () => void }
    shell(): SettingsFormShell
    field(field: string): SettingsFieldState
    actions(): SettingsFormActions
    dispose(): void
  }

  /** 表单框：只读/不可用提示 + 控件 + 保存。 */
  export const SettingsForm: React.ComponentType<{
    labels: SettingsFormLabels
    state: SettingsFormShell
    onSave: () => void
    onDiscard: () => void
    children?: React.ReactNode
  }>

  /** 一个分阶段的取值控件。 */
  export const SettingsValueField: React.ComponentType<{
    id: string
    label: string
    hint?: string
    text: string
    overridden: boolean
    invalid: boolean
    overriddenLabel: string
    resetLabel: string
    invalidLabel: string
    disabled: boolean
    numeric?: boolean
    placeholder?: string
    onEdit: (text: string) => void
    onReset: () => void
  }>
}

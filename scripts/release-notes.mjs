#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 抽取某个版本的 **双语** Release notes。
 *
 * 为什么是独立脚本（changelog-writing skill §5）：
 * 抽取逻辑**只此一份** —— workflow 与手动刷新都调它，不要在任何一方手写切片命令。
 * 手工切片曾把 Release 页切成只剩英文；`test/release-notes.test.ts` 用一条测试钉死
 * 「抽出的 notes 同时含中英两组标题」，防止再次退化。
 *
 * 用法：
 *   node scripts/release-notes.mjs v0.3.1      # 带不带前导 v 都行
 *   node scripts/release-notes.mjs 0.3.1 > notes.md
 *   node scripts/release-notes.mjs --check v0.3.1   # 只做过程词校验（发版前用）
 *   node scripts/release-notes.mjs --file path/to/CHANGELOG.md v0.3.1
 *
 * 输出：英文段 + `---` + 中文段（两段都缺时回落到一行提示）。
 * 抽取结果若含内部验证/发版自证词，直接退出码 1（门禁 2）。
 * `--check` 找不到对应版本段（提取结果为空）同样退出码 1，不再空转放行。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** 中英两个半区的分隔标记（与 CHANGELOG.md 的 `# 更新日志` 标题一致）。 */
const ZH_HEADING = '\n# 更新日志'

/**
 * 内部验证/发版自证词黑名单（大小写不敏感）。
 * Release notes 是给使用者看的；验证过程、测试计数与发版细节一律留在 spec / commit。
 */
const FORBIDDEN_NOTES_PATTERNS = [
  { label: 'isolated home', re: /isolated\s+home/i },
  { label: '隔离 home', re: /隔离\s*home/i },
  { label: 'route credential', re: /route\s+credential/i },
  { label: '路由凭据', re: /路由凭据/ },
  { label: 'no credential is bundled', re: /no\s+credential\s+is\s+bundled/i },
  { label: '不随包附带', re: /不随包附带/ },
  { label: 'published to npm', re: /published\s+to\s+npm/i },
  { label: '以 latest 标签发布', re: /以\s*`?latest`?\s*标签发布/i },
  { label: 'all N tests', re: /all\s+\d+\s+(?:unit\s+)?tests/i },
  { label: 'typecheck', re: /typecheck/i },
  { label: '### Notes', re: /^###\s+Notes\b/im },
  { label: '### 说明', re: /^###\s*说明/m },
]

/**
 * 返回 Release notes 中命中的过程词标签列表（空数组表示通过）。
 *
 * @param {string} notes - 抽取出的 Release notes 文本。
 * @returns {string[]} 命中的规则标签（不包含命中的原文，避免把敏感内容写进日志）。
 */
export function findForbiddenReleaseNotes(notes) {
  const text = String(notes ?? '')
  return FORBIDDEN_NOTES_PATTERNS.filter((rule) => rule.re.test(text)).map((rule) => rule.label)
}

/**
 * 校验 Release notes 不含内部验证/发版自证词；命中则抛错。
 *
 * @param {string} notes - 抽取出的 Release notes 文本。
 */
export function assertReleaseNotesClean(notes) {
  const hits = findForbiddenReleaseNotes(notes)
  if (hits.length > 0) {
    throw new Error(`Release notes contain internal process wording: ${hits.join(', ')}`)
  }
}

/**
 * 从 CHANGELOG 文本中抽出某版本的小节。
 *
 * @param {string} text - CHANGELOG.md 全文。
 * @param {string} version - 版本号（可带前导 `v`）。
 * @returns {string} 中英合并后的 notes（无匹配时为空字符串）。
 */
export function extractReleaseNotes(text, version) {
  const ver = String(version).replace(/^v/, '')
  const at = text.indexOf(ZH_HEADING)
  const en = at === -1 ? text : text.slice(0, at)
  const zh = at === -1 ? '' : text.slice(at + ZH_HEADING.length)

  // `## [x.y.z]` 起，到下一个 `## [` 或文末
  const grab = (block) => {
    if (block === '') return ''
    const start = block.search(new RegExp(`^## \\[${escapeRe(ver)}\\]`, 'm'))
    if (start === -1) return ''
    const rest = block.slice(start)
    const next = rest.slice(1).search(/^## \[/m)
    return (next === -1 ? rest : rest.slice(0, next + 1)).trim()
  }

  const enPart = grab(en)
  const zhPart = grab(zh)
  if (enPart === '' && zhPart === '') return ''
  return zhPart === '' ? enPart : `${enPart}\n\n---\n\n${zhPart}`
}

/** 用户输入不可信（版本号来自命令行）→ 做正则转义。 */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 作为脚本直接运行时才读文件 / 输出（被 import 时只导出纯函数，便于测试）
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  let version
  let file = fileURLToPath(new URL('../CHANGELOG.md', import.meta.url))
  let checkOnly = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--check') {
      checkOnly = true
    } else if (arg === '--file') {
      const next = argv[i + 1]
      if (next === undefined || next === '') {
        console.error('--file requires a path')
        process.exit(2)
      }
      file = next
      i += 1
    } else if (arg.startsWith('--')) {
      console.error(`unknown option: ${arg}`)
      process.exit(2)
    } else if (version === undefined) {
      version = arg
    } else {
      console.error(`unexpected argument: ${arg}`)
      process.exit(2)
    }
  }
  if (version === undefined || version === '') {
    console.error('用法: node scripts/release-notes.mjs [--check] [--file <CHANGELOG.md>] <version>')
    process.exit(2)
  }
  const text = readFileSync(file, 'utf8')
  const notes = extractReleaseNotes(text, version)
  if (checkOnly && notes.trim() === '') {
    console.error(`Release notes not found for ${version} in ${file}`)
    process.exit(1)
  }
  try {
    assertReleaseNotesClean(notes)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  if (checkOnly) {
    console.log(`release notes ok: ${version}`)
  } else {
    process.stdout.write(notes === '' ? `Release ${version} (see CHANGELOG.md)\n` : `${notes}\n`)
  }
}

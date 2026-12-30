/**
 * Release notes 抽取的护栏（changelog-writing skill §5）。
 *
 * 两条规矩必须被钉死，否则会悄悄退化：
 *   ① 抽出的 notes 同时含**中英两个半区**（手工切片曾把 Release 页切成只剩英文）；
 *   ② 抽取逻辑**只此一份** —— workflow 必须调 `scripts/release-notes.mjs`，
 *      不得再内联手写切片命令。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  assertReleaseNotesClean,
  extractReleaseNotes,
  findForbiddenReleaseNotes,
} from '../scripts/release-notes.mjs'

const changelog = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8')
const workflow = readFileSync(
  fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url)),
  'utf8',
)

/** 当前最新版本号（`## [x.y.z] - date` 的第一条）。 */
const latest = /^## \[(\d+\.\d+\.\d+)\] - /m.exec(changelog)?.[1] ?? ''
const script = fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url))

/** 临时目录清理：本机优先走 ~/bin/trash，CI 等无该工具的环境退回 rmSync。 */
function cleanup(dir: string): void {
  const trash = join(homedir(), 'bin', 'trash')
  if (existsSync(trash)) {
    spawnSync(trash, [dir], { stdio: 'ignore' })
  } else {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('★ release notes 抽取', () => {
  it('CHANGELOG 里能识别出最新版本号', () => {
    expect(latest).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('★ 最新版本的 notes 同时含英文与中文两个半区（只改一半会红）', () => {
    const notes = extractReleaseNotes(changelog, latest)
    expect(notes).not.toBe('')
    const parts = notes.split('\n\n---\n\n')
    expect(parts, '应恰好分成中英两段').toHaveLength(2)
    const [en = '', zh = ''] = parts
    expect(en.trim(), '英文半区为空').not.toBe('')
    expect(zh.trim(), '中文半区为空 —— 改了英文却忘了中文？').not.toBe('')
    // 中文半区必须**真的含中文**，而不是一份英文复制
    expect(zh, '中文半区不含中文字符').toMatch(/[\u4e00-\u9fa5]/)
    // 英文半区不得混进中文区的标题
    expect(en).not.toContain('# 更新日志')
    // 两段都要有本版本标题
    expect(en).toContain(`## [${latest}]`)
    expect(zh).toContain(`## [${latest}]`)
  })

  it('带 / 不带前导 v 的版本号结果一致（workflow 传的是 tag 名 vX.Y.Z）', () => {
    expect(extractReleaseNotes(changelog, `v${latest}`)).toBe(
      extractReleaseNotes(changelog, latest),
    )
  })

  it('不存在的版本返回空串（调用方据此回落到提示行）', () => {
    expect(extractReleaseNotes(changelog, '99.99.99')).toBe('')
    expect(extractReleaseNotes(changelog, 'v99.99.99')).toBe('')
  })

  it('★ 红：含任一内部验证/发版自证词的假 notes 必须报错', () => {
    const banned = [
      'Verified in an isolated home.',
      '已在隔离 home 中验证。',
      'route credential was injected at boot',
      '路由凭据由进程注入。',
      'No credential is bundled with the package.',
      '凭据不随包附带。',
      'Published to npm from CI.',
      '以 `latest` 标签发布。',
      'All 217 tests passed.',
      'typecheck and build are green.',
      '### Notes\n\nInternal details.',
      '### 说明\n\n内部细节。',
    ]
    for (const phrase of banned) {
      const fake = `## [9.9.9]\n\n${phrase}`
      expect(findForbiddenReleaseNotes(fake).length, phrase).toBeGreaterThan(0)
      expect(() => assertReleaseNotesClean(fake), phrase).toThrow()
    }
  })

  it('★ 绿：真实 v0.4.0 与 Unreleased notes 通过过程词校验', () => {
    for (const version of ['v0.4.0', 'Unreleased']) {
      const notes = extractReleaseNotes(changelog, version)
      expect(notes, version).not.toBe('')
      expect(findForbiddenReleaseNotes(notes), version).toEqual([])
      expect(() => assertReleaseNotesClean(notes), version).not.toThrow()
    }
  })

  it('★ CLI 对含违规词的假 CHANGELOG 退出 1，对真实版本退出 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-notes-'))
    try {
      const bad = join(dir, 'CHANGELOG.md')
      writeFileSync(bad, '# Changelog\n\n## [9.9.9]\n\n### Notes\n\nAll 12 tests passed.\n')
      const red = spawnSync(process.execPath, [script, '--file', bad, '--check', '9.9.9'], {
        encoding: 'utf8',
      })
      expect(red.status, red.stderr).toBe(1)
      expect(red.stderr).toContain('Release notes contain internal process wording')
      const green = spawnSync(process.execPath, [script, '--check', 'v0.4.0'], { encoding: 'utf8' })
      expect(green.status, green.stderr).toBe(0)
    } finally {
      cleanup(dir)
    }
  })

  it('★ 红：--check 找不到对应版本段时退出 1（不再空转放行）', () => {
    for (const version of ['99.99.99', 'v99.99.99']) {
      const missing = spawnSync(process.execPath, [script, '--check', version], {
        encoding: 'utf8',
      })
      expect(missing.status, `${version}: ${missing.stderr}`).toBe(1)
      expect(missing.stderr).toContain(version)
      expect(missing.stderr).toMatch(/not found/i)
    }
  })

  it('★ release.yml 调脚本抽取、发版前先做过程词校验，且不再内联手写切片', () => {
    expect(workflow).toContain('node scripts/release-notes.mjs')
    expect(workflow).toContain('node scripts/release-notes.mjs --check')
    expect(workflow.indexOf('--check')).toBeLessThan(workflow.indexOf('Publish to npm'))
    expect(workflow, 'workflow 里又出现了内联 python heredoc 切片').not.toContain("<<'PY'")
    expect(workflow).not.toContain('import re, sys')
  })
})

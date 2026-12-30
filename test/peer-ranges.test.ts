/**
 * peerDependencies 兼容矩阵：
 *   - 默认 `semver.satisfies` 语义（不传 `includePrerelease`）同时接受
 *     `@deepseek-ai/dsh@0.4.0-rc.2` 与 `0.4.1-alpha.1` 携带的 cordis / schemastery；
 *   - 保留 `0.4.0-alpha.1` 携带的预发布版本；
 *   - 仍拒绝 `0.3.x` / `0.1.7` 与下一 minor。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { satisfies } from 'semver'
import { describe, expect, it } from 'vitest'

const pkg = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { peerDependencies: Record<string, string> }

const peers = pkg.peerDependencies

function check(range: string, version: string): boolean {
  return satisfies(version, range)
}

describe('★ peerDependencies 兼容矩阵（默认 semver 语义）', () => {
  it('@deepseek-ai/dsh 接受 0.4.0-rc.2 / 0.4.0 / 0.4.1-alpha.1，拒绝 0.3.x / 0.1.7 / 0.5.x', () => {
    const range = peers['@deepseek-ai/dsh']!
    for (const v of ['0.4.0-alpha.1', '0.4.0-rc.2', '0.4.0', '0.4.1-alpha.1']) {
      expect(check(range, v), `${v} should satisfy ${range}`).toBe(true)
    }
    for (const v of ['0.3.0-rc.5', '0.3.1', '0.1.7-rc.2', '0.5.0-alpha.1']) {
      expect(check(range, v), `${v} should NOT satisfy ${range}`).toBe(false)
    }
  })

  it('cordis 覆盖 0.4.0-rc.2 (4.3.0) 与 0.4.1-alpha.1 (4.3.1-alpha.1)，并保留 0.4.0-alpha.1 (4.2.2-alpha.3)', () => {
    const range = peers['@deepseek-ai/cordis']!
    for (const v of ['4.2.2-alpha.3', '4.3.0', '4.3.1-alpha.1']) {
      expect(check(range, v), `${v} should satisfy ${range}`).toBe(true)
    }
    for (const v of ['3.21.0', '4.4.0-alpha.1']) {
      expect(check(range, v), `${v} should NOT satisfy ${range}`).toBe(false)
    }
  })

  it('schemastery 覆盖 0.4.0-rc.2 (3.21.0) 与 0.4.1-alpha.1 (3.21.1-alpha.1)，并保留 0.4.0-alpha.1 (3.20.2-alpha.3)', () => {
    const range = peers['@deepseek-ai/schemastery']!
    for (const v of ['3.20.2-alpha.3', '3.21.0', '3.21.1-alpha.1']) {
      expect(check(range, v), `${v} should satisfy ${range}`).toBe(true)
    }
    for (const v of ['2.21.0', '3.22.0-alpha.1']) {
      expect(check(range, v), `${v} should NOT satisfy ${range}`).toBe(false)
    }
  })

  it('includePrerelease 模式同样接受 0.4.0-rc.2 与 0.4.1-alpha.1 的 peer 版本', () => {
    const matrix: Array<[string, string[]]> = [
      ['@deepseek-ai/cordis', ['4.3.0', '4.3.1-alpha.1']],
      ['@deepseek-ai/schemastery', ['3.21.0', '3.21.1-alpha.1']],
      ['@deepseek-ai/dsh', ['0.4.0-rc.2', '0.4.1-alpha.1']],
    ]
    for (const [name, versions] of matrix) {
      const range = peers[name]!
      for (const v of versions) {
        expect(
          satisfies(v, range, { includePrerelease: true }),
          `${v} should satisfy ${range} with includePrerelease`,
        ).toBe(true)
      }
    }
  })
})

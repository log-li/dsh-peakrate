/**
 * 隐私门禁（门禁 3）的红绿回归：
 *   - 祖先 commit 带敏感路径、最新 commit 删掉后，仍必须由 `origin/main..HEAD`
 *     历史扫描检出失败（不能只看当前工作树 / 最新 diff）；
 *   - commit message 与当前 tracked 工作树同样受检；
 *   - 干净的仓库通过。
 *
 * 假敏感串由片段拼接，避免测试文件本身命中隐私规则。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = join(ROOT, 'scripts', 'privacy-check.mjs')
const SECRET_PATH = ['/Us', 'ers/alice/private.txt'].join('')
const SECRET_TOKEN = ['sk-', 'abcdefghijklmnop1234'].join('')

function cleanup(dir: string): void {
  const trash = join(homedir(), 'bin', 'trash')
  if (existsSync(trash)) {
    spawnSync(trash, [dir], { stdio: 'ignore' })
  } else {
    rmSync(dir, { recursive: true, force: true })
  }
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout.trim()
}

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-check-'))
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'test@example.invalid'])
  git(dir, ['config', 'user.name', 'Test'])
  writeFileSync(join(dir, 'README.md'), 'clean\n')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '-q', '-m', 'chore: init'])
  git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  return dir
}

/** 无 `.git` 的隔离目录（模拟 canary 复制出的目录 / npm pack 解包目录）。 */
function initNoGitDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'privacy-check-nogit-'))
  writeFileSync(join(dir, 'README.md'), 'clean\n')
  return dir
}

function runCheck(cwd: string) {
  return spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8' })
}

describe('★ 隐私门禁（工作树 + origin/main..HEAD 待推历史）', () => {
  it('★ 红：祖先 commit 带敏感路径、最新 commit 删掉后仍检出失败', () => {
    const dir = initRepo()
    try {
      writeFileSync(join(dir, 'README.md'), `contact ${SECRET_PATH}\n`)
      git(dir, ['add', 'README.md'])
      git(dir, ['commit', '-q', '-m', 'docs: add contact note'])
      const ancestor = git(dir, ['rev-parse', 'HEAD'])
      writeFileSync(join(dir, 'README.md'), 'clean again\n')
      git(dir, ['add', 'README.md'])
      git(dir, ['commit', '-q', '-m', 'docs: remove contact note'])
      const latest = git(dir, ['rev-parse', 'HEAD'])

      expect(readFileSync(join(dir, 'README.md'), 'utf8')).not.toContain(SECRET_PATH)

      const result = runCheck(dir)
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('privacy check failed')
      expect(result.stderr).toContain(ancestor.slice(0, 12))
      expect(result.stderr).not.toContain(latest.slice(0, 12))
      expect(result.stderr).toContain('local path')
    } finally {
      cleanup(dir)
    }
  })

  it('红：待推 commit message 含敏感词失败', () => {
    const dir = initRepo()
    try {
      writeFileSync(join(dir, 'README.md'), 'clean change\n')
      git(dir, ['add', 'README.md'])
      git(dir, ['commit', '-q', '-m', `chore: test ${SECRET_TOKEN}`])
      const result = runCheck(dir)
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('API key token')
      expect(result.stderr).toContain('message')
    } finally {
      cleanup(dir)
    }
  })

  it('红：当前工作树含敏感 token 失败', () => {
    const dir = initRepo()
    try {
      writeFileSync(join(dir, 'config.txt'), `key=${SECRET_TOKEN}\n`)
      git(dir, ['add', 'config.txt'])
      const result = runCheck(dir)
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('API key token')
      expect(result.stderr).toContain('config.txt')
    } finally {
      cleanup(dir)
    }
  })

  it('绿：工作树与待推历史干净时通过', () => {
    const dir = initRepo()
    try {
      writeFileSync(join(dir, 'README.md'), 'clean change\n')
      git(dir, ['add', 'README.md'])
      git(dir, ['commit', '-q', '-m', 'docs: clean update'])
      const result = runCheck(dir)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('privacy check passed')
    } finally {
      cleanup(dir)
    }
  })

  it('★ 绿：无 .git 的隔离目录改为文件系统扫描并通过（canary / tarball 场景）', () => {
    const dir = initNoGitDir()
    try {
      expect(existsSync(join(dir, '.git'))).toBe(false)
      const result = runCheck(dir)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('privacy check passed')
      expect(result.stdout).toContain('git history scan skipped')
    } finally {
      cleanup(dir)
    }
  })

  it('★ 红：无 .git 的隔离目录仍检出工作树里的敏感 token', () => {
    const dir = initNoGitDir()
    try {
      writeFileSync(join(dir, 'config.txt'), `key=${SECRET_TOKEN}\n`)
      const result = runCheck(dir)
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('privacy check failed')
      expect(result.stderr).toContain('API key token')
      expect(result.stderr).toContain('config.txt')
    } finally {
      cleanup(dir)
    }
  })

  it('当前仓库通过隐私检查（工作树 + origin/main..HEAD）', () => {
    const result = runCheck(ROOT)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('privacy check passed')
  })
})

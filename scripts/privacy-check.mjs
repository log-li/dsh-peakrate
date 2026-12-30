#!/usr/bin/env node
/**
 * 隐私门禁（门禁 3）：
 *   1) 扫描当前工作树（tracked 文件 + 未忽略的新文件）；
 *   2) 扫描 `origin/main..HEAD` 每一个待推 commit 的 commit message 与新增行。
 *
 * 只要任一位置命中本机绝对路径、本机用户名、密钥/token、内部模型/路由名或内部
 * bot/工具名，立即以退出码 1 失败。即使最新提交把敏感词删掉，只要祖先未推提交里
 * 还残留，也会在历史扫描中命中。
 *
 * 真实 git 工作区（被测目录自身就是工作区根）始终跑完整工作树 + 历史扫描，不降级。
 * 仅当被测目录确实不是 git 工作区（例如 canary 复制出的无 `.git` 隔离目录、解包后
 * 的 tarball 目录）时，改为递归扫描文件系统（跳过 `.git` 与 `node_modules`），并
 * 明确跳过 git 历史扫描、在通过输出中注明。
 *
 * 用法：
 *   node scripts/privacy-check.mjs [--base origin/main] [--root <dir>]
 *
 * 注意：脚本自身包含检测规则字面量，因此按相对路径排除自己（只排除规则定义文件，
 * 不排除任何业务代码或测试）。
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

const SELF_REL = 'scripts/privacy-check.mjs'
const GENERIC_CI_USERS = new Set([
  'runner',
  'root',
  'user',
  'ubuntu',
  'node',
  'ci',
  'github',
  'actions',
  'administrator',
  'vagrant',
  'ec2-user',
  'codespace',
  'vscode',
])

function argValue(argv, name) {
  const i = argv.indexOf(name)
  if (i === -1) return undefined
  const value = argv[i + 1]
  if (value === undefined || value === '') throw new Error(`${name} requires a value`)
  return value
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function localUsernames() {
  const names = new Set()
  try {
    const info = userInfo().username
    if (info) names.add(info)
  } catch {
    // 忽略：某些受限环境拿不到 userInfo
  }
  for (const value of [process.env.USER, process.env.USERNAME]) {
    if (value) names.add(value)
  }
  return [...names].filter(
    (name) => name.length >= 3 && !GENERIC_CI_USERS.has(name.toLowerCase()),
  )
}

function buildRules() {
  const rules = [
    { label: 'local path (/Users/)', re: /\/Users\//i },
    { label: 'local path (C:\\Users\\)', re: /[A-Za-z]:[\\/]Users[\\/]/i },
    { label: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
    { label: 'API key token', re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/ },
    { label: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { label: 'npm token', re: /\bnpm_[A-Za-z0-9]{20,}\b/ },
    { label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    { label: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    { label: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}/ },
    { label: 'internal route', re: /opencode-go\/(?:deepseek|glm|hy4|claude|gemini)/i },
    {
      label: 'internal model',
      re: /\b(?:deepseek-v4\.1-flash-sg|hy4-flash|gemini-helium|gemini-4-neon|gemini-4-carbon|claude-sonnet-5-5|claude-opus-5-5)\b/i,
    },
    {
      label: 'internal tool name',
      re: /\b(?:orca|codebuddy|openclaw|antigravity|gemini-cli|claude-code|codex-cli)\b/i,
    },
    { label: 'internal agent path', re: /(?:^|[\s"'`(])\.pi\/agent(?:\/|\b)/ },
  ]
  for (const name of localUsernames()) {
    rules.push({
      label: 'local username',
      re: new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRe(name)}(?![A-Za-z0-9_])`),
    })
  }
  return rules
}

function isBinary(buffer) {
  return buffer.subarray(0, 8192).includes(0)
}

function scanLine(line, where, rules, findings) {
  for (const rule of rules) {
    if (rule.re.test(line)) {
      findings.push({ where, rule: rule.label })
    }
  }
}

function scanText(text, where, rules, findings) {
  const lines = String(text).split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    scanLine(lines[i], `${where}:${i + 1}`, rules, findings)
  }
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function gitOk(root, args) {
  try {
    git(root, args)
    return true
  } catch {
    return false
  }
}

function resolveBase(root, base) {
  if (gitOk(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`])) return base
  if (base === 'origin/main' && gitOk(root, ['rev-parse', '--verify', '--quiet', 'main^{commit}'])) {
    return 'main'
  }
  throw new Error(`cannot resolve base ref ${base}; fetch full history (origin/main) first`)
}

/** 非 git 工作区递归扫描时跳过的目录（依赖与版本库元数据不属于本仓库源码）。 */
const NON_GIT_SKIP_DIRS = new Set(['.git', 'node_modules'])

/** 被测目录自身是否就是 git 工作区根（子目录不算，避免误用父仓库历史）。 */
function isGitWorktree(root) {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (!top) return false
    return realpathSync(top) === realpathSync(root)
  } catch {
    return false
  }
}

function scanWorkingTreeFs(root, rules, findings) {
  let scanned = 0
  const walk = (dir, relPrefix) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (NON_GIT_SKIP_DIRS.has(entry.name)) continue
        walk(join(dir, entry.name), rel)
        continue
      }
      if (!entry.isFile()) continue
      if (rel === SELF_REL) continue
      let buffer
      try {
        buffer = readFileSync(join(dir, entry.name))
      } catch {
        continue
      }
      if (isBinary(buffer)) continue
      scanned += 1
      scanText(buffer.toString('utf8'), rel, rules, findings)
    }
  }
  walk(root, '')
  return scanned
}

function scanWorkingTree(root, rules, findings) {
  const raw = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  const files = raw.split('\0').filter(Boolean)
  let scanned = 0
  for (const rel of files) {
    const normalized = rel.split('\\').join('/')
    if (normalized === SELF_REL) continue
    const full = join(root, rel)
    let stat
    try {
      stat = statSync(full)
    } catch {
      continue
    }
    if (!stat.isFile()) continue
    const buffer = readFileSync(full)
    if (isBinary(buffer)) continue
    scanned += 1
    scanText(buffer.toString('utf8'), normalized, rules, findings)
  }
  return scanned
}

function scanDiff(sha, diff, rules, findings) {
  const short = sha.slice(0, 12)
  let file = null
  let newLine = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = null
      continue
    }
    if (line.startsWith('+++ b/')) {
      file = line.slice(6)
      continue
    }
    if (line.startsWith('+++ ')) {
      file = null
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      newLine = Number(hunk[1])
      continue
    }
    if (file === null) continue
    if (line.startsWith('+') && !line.startsWith('+++')) {
      if (file !== SELF_REL) {
        scanLine(line.slice(1), `commit ${short} ${file}:${newLine}`, rules, findings)
      }
      newLine += 1
    } else if (line.startsWith(' ')) {
      newLine += 1
    }
  }
}

function scanHistory(root, base, rules, findings) {
  const resolved = resolveBase(root, base)
  const commits = git(root, ['rev-list', '--reverse', `${resolved}..HEAD`])
    .split('\n')
    .filter(Boolean)
  for (const sha of commits) {
    const message = git(root, ['show', '-s', '--format=%B', sha])
    scanText(message, `commit ${sha.slice(0, 12)} message`, rules, findings)
    const parents = git(root, ['rev-list', '--parents', '-n', '1', sha]).trim().split(' ').slice(1)
    const diff = parents.length === 0
      ? git(root, ['show', '--format=', '--no-color', '--no-ext-diff', '--unified=0', '--patch', sha])
      : git(root, ['diff', '--no-color', '--no-ext-diff', '--unified=0', parents[0], sha])
    scanDiff(sha, diff, rules, findings)
  }
  return commits.length
}

function main() {
  const argv = process.argv.slice(2)
  const root = argValue(argv, '--root') ?? process.cwd()
  const base = argValue(argv, '--base') ?? 'origin/main'
  const rules = buildRules()
  const findings = []

  const gitWorktree = isGitWorktree(root)
  const filesScanned = gitWorktree
    ? scanWorkingTree(root, rules, findings)
    : scanWorkingTreeFs(root, rules, findings)
  const commitsScanned = gitWorktree ? scanHistory(root, base, rules, findings) : 0

  if (findings.length > 0) {
    console.error(`privacy check failed: ${findings.length} finding(s)`)
    const seen = new Set()
    for (const finding of findings) {
      const key = `${finding.where}|${finding.rule}`
      if (seen.has(key)) continue
      seen.add(key)
      console.error(`  - ${finding.where}: ${finding.rule}`)
      if (seen.size >= 80) {
        console.error('  ... (more findings omitted)')
        break
      }
    }
    process.exit(1)
  }
  console.log(
    gitWorktree
      ? `privacy check passed (${filesScanned} working-tree files, ${commitsScanned} unpushed commits)`
      : `privacy check passed (${filesScanned} working-tree files, git history scan skipped: not a git worktree)`,
  )
}

try {
  main()
} catch (error) {
  console.error(`privacy check error: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

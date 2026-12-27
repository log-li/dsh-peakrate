/**
 * `scripts/dsh-canary.mjs issue` 的状态机回归：用本地 stub `gh` 替代 GitHub。
 *
 * 钉死四件事：恢复变绿发评论并只关本 tag 的 issue、持续变绿静默、
 * 再次变红新建 issue、alpha 与 next 严格按 tag 隔离。
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = join(ROOT, 'scripts', 'dsh-canary.mjs')

const GH_STUB = `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
const statePath = process.env.CANARY_TEST_STATE
const logPath = process.env.CANARY_TEST_LOG
const args = process.argv.slice(2)
const db = JSON.parse(readFileSync(statePath, 'utf8'))
const line = args.join(' ')
appendFileSync(logPath, line + '\\n')
const save = () => writeFileSync(statePath, JSON.stringify(db, null, 2) + '\\n')
const fail = (msg) => { console.error(msg); process.exit(1) }
const byNumber = (n) => db.issues.find((i) => i.number === Number(n))
const flag = (name) => args[args.indexOf(name) + 1]
const bodyOf = (name) => readFileSync(flag(name), 'utf8')
if (args[0] === 'api' && args[2] === 'GET') {
  process.stdout.write(JSON.stringify(db.issues.filter((i) => i.state === 'open')) + '\\n')
} else if (args[0] === 'issue' && args[1] === 'view') {
  const i = byNumber(args[2]); if (!i) fail('missing issue')
  process.stdout.write(JSON.stringify({ comments: i.comments.map((body) => ({ body })) }) + '\\n')
} else if (args[0] === 'issue' && args[1] === 'comment') {
  const i = byNumber(args[2]); if (!i) fail('missing issue')
  i.comments.push(bodyOf('--body-file')); save()
} else if (args[0] === 'issue' && args[1] === 'edit') {
  const i = byNumber(args[2]); if (!i) fail('missing issue')
  i.title = flag('--title'); i.body = bodyOf('--body-file'); save()
} else if (args[0] === 'issue' && args[1] === 'create') {
  const n = ++db.next
  db.issues.push({ number: n, title: flag('--title'), body: bodyOf('--body-file'), state: 'open', comments: [] })
  save()
  process.stdout.write('https://example.test/issues/' + n + '\\n')
} else if (args[0] === 'issue' && args[1] === 'close') {
  const i = byNumber(args[2]); if (!i) fail('missing issue')
  i.state = 'closed'; save()
} else if (args[0] === 'label' && args[1] === 'create') {
  // idempotent label create
} else {
  fail('unexpected gh args: ' + line)
}
`

type StubIssue = { number: number; title: string; body: string; state: 'open' | 'closed'; comments: string[] }

let temp: string
let work: string
let bin: string
let statePath: string
let logPath: string

const marker = (tag: string, version: string, status: string) =>
  `<!-- dsh-canary-state: ${JSON.stringify({ tag, version, status })} -->`

const db = () => JSON.parse(readFileSync(statePath, 'utf8')) as { next: number; issues: StubIssue[] }
const calls = () => readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean)

function runIssue(tag: string, version: string, status: string, dryRun = false) {
  writeFileSync(join(work, 'state.json'), JSON.stringify({
    tag, version, checkedAt: '2026-12-27T00:00:00.000Z',
    releaseUrl: `https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${version}`,
    runUrl: 'https://example.test/actions/runs/1',
  }) + '\n')
  writeFileSync(join(work, 'status.json'), JSON.stringify({ status, version, tag }) + '\n')
  writeFileSync(join(work, 'summary.md'), `${marker(tag, version, status)}\n## dsh canary (${tag}) · ${version} — ${status}\n`)
  const r = spawnSync(process.execPath, [SCRIPT, 'issue'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      CANARY_DIR: work,
      GH_TOKEN: 'stub-token',
      GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_SERVER_URL: 'https://example.test',
      GITHUB_RUN_ID: '1',
      DRY_RUN: dryRun ? 'true' : 'false',
      CANARY_TEST_STATE: statePath,
      CANARY_TEST_LOG: logPath,
      CANARY_TEST_GH: join(bin, 'gh-stub.mjs'),
      PATH: `${bin}:${process.env.PATH}`,
    },
  })
  expect(r.status, r.stderr || r.stdout).toBe(0)
  return r.stdout || ''
}

function seedIssue(tag: string, version: string, status: string, number: number) {
  const data = db()
  data.issues.push({
    number,
    title: `dsh canary (${tag}): @deepseek-ai/dsh@${version} (${status})`,
    body: `${marker(tag, version, status)}\n## dsh canary (${tag}) · ${version} — ${status}\n`,
    state: 'open',
    comments: [],
  })
  if (data.next <= number) data.next = number + 1
  writeFileSync(statePath, JSON.stringify(data, null, 2) + '\n')
}

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), 'dsh-canary-test-'))
  work = join(temp, 'work')
  bin = join(temp, 'bin')
  statePath = join(temp, 'gh-state.json')
  logPath = join(temp, 'gh-calls.log')
  mkdirSync(join(work, 'logs'), { recursive: true })
  mkdirSync(join(work, 'cache'), { recursive: true })
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'gh-stub.mjs'), GH_STUB)
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexec node "$CANARY_TEST_GH" "$@"\n')
  chmodSync(join(bin, 'gh'), 0o755)
  writeFileSync(statePath, JSON.stringify({ next: 1, issues: [] }, null, 2) + '\n')
})

afterAll(() => rmSync(temp, { recursive: true, force: true }))

beforeEach(() => {
  writeFileSync(statePath, JSON.stringify({ next: 1, issues: [] }, null, 2) + '\n')
  writeFileSync(logPath, '')
})

describe('canary issue 状态机', () => {
  it('dry-run 不读写 GitHub', () => {
    seedIssue('alpha', '0.4.0-alpha.1', 'incompatible', 1)
    runIssue('alpha', '0.4.0-alpha.2', 'green', true)
    expect(calls()).toEqual([])
  })

  it('red->green 发恢复评论、更新 marker、只关闭本 tag 的 issue', () => {
    seedIssue('alpha', '0.4.0-alpha.1', 'incompatible', 1)
    seedIssue('next', '0.4.0-next.1', 'incompatible', 2)
    const out = runIssue('alpha', '0.4.0-alpha.2', 'green')
    expect(out).toContain('closed recovered issue #1')
    expect(calls()).toContain('issue comment 1 --body-file ' + join(work, 'transition.md'))
    expect(calls()).toContain('issue edit 1 --title dsh canary (alpha): @deepseek-ai/dsh@0.4.0-alpha.2 (green) --body-file ' + join(work, 'issue-body.md'))
    expect(calls()).toContain('issue close 1')
    expect(calls()).not.toContain('issue close 2')
    const note = readFileSync(join(work, 'transition.md'), 'utf8')
    expect(note).toContain('alpha')
    expect(note).toContain('0.4.0-alpha.2')
    expect(db().issues[0]?.state).toBe('closed')
    expect(db().issues[0]?.body).toContain(marker('alpha', '0.4.0-alpha.2', 'green'))
    expect(db().issues[1]?.state).toBe('open')
  })

  it('green->green 已无 open issue 时保持静默，不重复开单', () => {
    seedIssue('alpha', '0.4.0-alpha.1', 'incompatible', 1)
    runIssue('alpha', '0.4.0-alpha.2', 'green')
    writeFileSync(logPath, '')
    const out = runIssue('alpha', '0.4.0-alpha.2', 'green')
    expect(out).toContain('no action')
    expect(calls()).toEqual(['api --method GET repos/owner/repo/issues?labels=dsh-canary&state=open&per_page=100&page=1'])
    expect(db().issues).toHaveLength(1)
  })

  it('red->green->red 再次变红时新建 open issue', () => {
    seedIssue('alpha', '0.4.0-alpha.1', 'incompatible', 1)
    runIssue('alpha', '0.4.0-alpha.2', 'green')
    writeFileSync(logPath, '')
    const out = runIssue('alpha', '0.4.0-alpha.3', 'incompatible')
    expect(out).toContain('created tracking issue')
    expect(calls()).toContain('label create dsh-canary --color d93f0b --description Upstream DSH canary compatibility tracking --force')
    expect(calls()).toContain('issue create --label dsh-canary --title dsh canary (alpha): @deepseek-ai/dsh@0.4.0-alpha.3 (incompatible) --body-file ' + join(work, 'issue-body.md'))
    expect(db().issues.filter((i) => i.state === 'open' && i.body.includes('"tag":"alpha"'))).toHaveLength(1)
  })

  it('alpha 与 next 各自独立，next 变绿不会碰 alpha 的 issue', () => {
    seedIssue('alpha', '0.4.0-alpha.1', 'incompatible', 1)
    seedIssue('next', '0.4.0-next.1', 'incompatible', 2)
    const out = runIssue('next', '0.4.0-next.2', 'green')
    expect(out).toContain('closed recovered issue #2')
    expect(calls()).toContain('issue close 2')
    expect(calls()).not.toContain('issue close 1')
    expect(db().issues[0]?.state).toBe('open')
    expect(db().issues[1]?.state).toBe('closed')
  })
})

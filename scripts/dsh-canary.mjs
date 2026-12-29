/**
 * Canary helper for .github/workflows/dsh-alpha-canary.yml.
 *
 * All external input (npm versions, log text) stays in files or argv passed as
 * fixed arrays to spawnSync — never interpolated into a shell command.
 * Usage: node scripts/dsh-canary.mjs <probe|peer|install|check|report|issue> [flags]
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)

const ROOT = process.cwd()
const WORK = process.env.CANARY_DIR
if (!WORK) throw new Error('CANARY_DIR is required')
const ISO = join(WORK, 'repo')
const LOGS = join(WORK, 'logs')
const CACHE = join(WORK, 'cache')
const SEMVER = join(WORK, 'tools', 'node_modules', 'semver')
const GATES = ['install_normal', 'install_legacy', 'typecheck', 'build', 'test']
/** Per-dist-tag state marker regex: never match another tag's tracking issue. */
const stateMarker = (tag) => new RegExp(`<!-- dsh-canary-state: (\\{[^}]*"tag"\\s*:\\s*"${safeTag(tag)}"[^}]*\\}) -->`)

const cmd = (file, args, opts = {}) =>
  spawnSync(file, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...opts })

const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const VALID_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const safeVersion = (v) => {
  if (typeof v !== 'string' || !VALID_VERSION.test(v)) throw new Error(`Invalid npm version: ${String(v)}`)
  return v
}
const TAG = /^[a-z][a-z0-9-]*$/
const safeTag = (t) => {
  if (typeof t !== 'string' || !TAG.test(t)) throw new Error(`Invalid dist-tag: ${String(t)}`)
  return t
}
const validResult = (results, key) => results[key] && typeof results[key].ok === 'boolean'

/** Sanitize log excerpts before they can reach a public issue body. */
function sanitize(text) {
  let s = String(text ?? '')
  const secrets = [process.env.HOME, process.env.USER, process.env.RUNNER_TEMP, process.env.GITHUB_WORKSPACE,
    process.env.GH_TOKEN, process.env.NODE_AUTH_TOKEN, process.env.NPM_TOKEN]
  for (const val of secrets) {
    if (val && val.length > 2) s = s.split(val).join('<redacted>')
  }
  s = s.replace(/(?:^|\s)\/Users\/[^\s:'"`]+/g, ' <redacted-home>')
    .replace(/(?:^|\s)\/private\/tmp\/[^\s:'"`]+/g, ' <redacted-tmp>')
    .replace(/(npm_token|auth[_ -]?token|password|secret)=[^\s&'"`]+/gi, '$1=<redacted>')
  return s
}
const excerpt = (text, limit = 3000) => {
  const s = sanitize(text).trim()
  return s.length > limit ? s.slice(-limit) + '\n... (truncated)' : s
}

function prepareWorkspace() {
  mkdirSync(ISO, { recursive: true })
  for (const name of readdirSync(ROOT)) {
    if (name === 'node_modules' || name === 'lib' || name === '.git') continue
    cpSync(join(ROOT, name), join(ISO, name), { recursive: true, force: true })
  }
  writeJson(join(WORK, 'results.json'), {})
}

function npmJson(args) {
  const out = execFileSync('npm', args, { encoding: 'utf8' })
  try {
    return JSON.parse(out)
  } catch {
    throw new Error(`Invalid JSON from npm ${args.slice(0, 2).join(' ')}`)
  }
}

function probe() {
  prepareWorkspace()
  const tag = safeTag(process.env.TARGET_TAG || 'alpha')
  const explicit = process.env.TARGET_VERSION?.trim()
  let version
  if (explicit) {
    version = safeVersion(explicit)
  } else {
    const tags = npmJson(['view', '@deepseek-ai/dsh', 'dist-tags', '--json'])
    if (!tags[tag]) throw new Error(`dist-tag ${tag} not published`)
    version = safeVersion(tags[tag])
    console.log(`dist-tags: ${JSON.stringify(tags)}`)
  }
  const deps = npmJson(['view', `@deepseek-ai/dsh@${version}`, 'dependencies', '--json'])
  if (!deps || typeof deps !== 'object' || !deps['@deepseek-ai/cordis'] || !deps['@deepseek-ai/schemastery']) {
    throw new Error('Upstream dsh no longer declares cordis / schemastery dependencies')
  }
  const semver = require(join(SEMVER, 'index.js'))
  // Match npm's own resolution: prefer a stable version when one satisfies the
  // range, and only fall back to prereleases for ranges that demand them.
  // Otherwise a newly published `next` alpha (e.g. cordis 4.3.1-alpha.1 for
  // `~4.3.0`) overrides the stable 4.3.0 and breaks the normal peer install.
  const resolveRange = (pkg, range) => {
    const versions = npmJson(['view', pkg, 'versions', '--json'])
    if (!Array.isArray(versions)) throw new Error(`No version list for ${pkg}`)
    const exact = semver.maxSatisfying(versions, range)
      ?? semver.maxSatisfying(versions, range, { includePrerelease: true })
    if (!exact) throw new Error(`No published version of ${pkg} satisfies ${range}`)
    return exact
  }
  const state = {
    tag,
    version,
    checkedAt: new Date().toISOString(),
    ranges: {
      '@deepseek-ai/cordis': deps['@deepseek-ai/cordis'],
      '@deepseek-ai/schemastery': deps['@deepseek-ai/schemastery'],
    },
    resolved: {
      '@deepseek-ai/dsh': version,
      '@deepseek-ai/cordis': resolveRange('@deepseek-ai/cordis', deps['@deepseek-ai/cordis']),
      '@deepseek-ai/schemastery': resolveRange('@deepseek-ai/schemastery', deps['@deepseek-ai/schemastery']),
    },
    dependencies: deps,
    releaseUrl: `https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${version}`,
    runUrl: `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${process.env.GITHUB_REPOSITORY || ''}/actions/runs/${process.env.GITHUB_RUN_ID || '0'}`,
  }
  writeJson(join(WORK, 'state.json'), state)
  console.log(`Probed @deepseek-ai/dsh@${version} (${tag}); cordis=${state.resolved['@deepseek-ai/cordis']}, schemastery=${state.resolved['@deepseek-ai/schemastery']}`)
}

function peer() {
  const semver = require(join(SEMVER, 'index.js'))
  const state = readJson(join(WORK, 'state.json'))
  const pkg = readJson(join(ROOT, 'package.json'))
  const peers = pkg.peerDependencies || {}
  if (Object.keys(peers).length === 0) throw new Error('package.json declares no peerDependencies')
  const rows = []
  for (const [name, range] of Object.entries(peers)) {
    let version = state.resolved?.[name]
    if (!version && state.dependencies?.[name]) {
      const versions = npmJson(['view', name, 'versions', '--json'])
      version = semver.maxSatisfying(versions, state.dependencies[name])
        ?? semver.maxSatisfying(versions, state.dependencies[name], { includePrerelease: true })
    }
    if (!version) {
      // Fallback to the *package's own* dist-tags (not the host dsh dist-tag).
      const tags = npmJson(['view', name, 'dist-tags', '--json'])
      version = tags[state.tag] || tags.latest
    }
    if (!version) throw new Error(`Cannot resolve a published version for peer ${name}`)
    safeVersion(version)
    rows.push({
      name,
      range,
      version,
      default: semver.satisfies(version, range),
      includePrerelease: semver.satisfies(version, range, { includePrerelease: true }),
    })
  }
  const result = { version: state.version, rows }
  writeJson(join(WORK, 'peer.json'), result)
  console.log(`peerDependencies (${state.version}):`, rows.map((r) =>
    `${r.name}@${r.version} vs ${r.range}: default=${r.default}, includePrerelease=${r.includePrerelease}`).join(' | '))
}

function install() {
  const mode = arg('--mode')
  if (mode !== 'normal' && mode !== 'legacy') throw new Error('install requires --mode normal|legacy')
  const state = readJson(join(WORK, 'state.json'))
  // --ignore-scripts: no lifecycle hook from upstream packages runs with any
  // workflow credentials present; esbuild's binary comes from its optional
  // platform package, so build/typecheck/test still work.
  const args = ['install', '--no-save', '--package-lock=false', '--no-audit', '--no-fund', '--ignore-scripts']
  if (mode === 'legacy') args.push('--legacy-peer-deps')
  // Client packages are injected by the DSH web shell; install the matching
  // upstream versions so typecheck sees the real exported surface.
  const specs = [
    `@deepseek-ai/dsh@${safeVersion(state.version)}`,
    `@deepseek-ai/cordis@${safeVersion(state.resolved['@deepseek-ai/cordis'])}`,
    `@deepseek-ai/schemastery@${safeVersion(state.resolved['@deepseek-ai/schemastery'])}`,
    `@deepseek-ai/dsh-client-ui-primitives@${safeVersion(state.version)}`,
    `@deepseek-ai/dsh-client-locale@${safeVersion(state.version)}`,
    `@deepseek-ai/dsh-client-ui-settings@${safeVersion(state.version)}`,
    `@deepseek-ai/dsh-client-ui-slots@${safeVersion(state.version)}`,
  ]
  const r = cmd('npm', [...args, ...specs], { cwd: ISO })
  const log = (r.stdout || '') + (r.stderr || '')
  writeFileSync(join(LOGS, `install-${mode}.log`), log)
  const results = readJson(join(WORK, 'results.json'))
  results[`install_${mode}`] = { ok: r.status === 0, exit: r.status, log }
  writeJson(join(WORK, 'results.json'), results)
  console.log(`npm install (${mode}, --ignore-scripts) exit=${r.status}`)
}

function check() {
  const step = arg('--step')
  if (!['typecheck', 'build', 'test'].includes(step)) throw new Error('check requires --step typecheck|build|test')
  const r = cmd('npm', ['run', step], { cwd: ISO })
  const log = (r.stdout || '') + (r.stderr || '')
  writeFileSync(join(LOGS, `${step}.log`), log)
  const results = readJson(join(WORK, 'results.json'))
  results[step] = { ok: r.status === 0, exit: r.status, log }
  writeJson(join(WORK, 'results.json'), results)
  console.log(`npm run ${step} exit=${r.status}`)
}

function report() {
  const statePath = join(WORK, 'state.json')
  const peerPath = join(WORK, 'peer.json')
  const resultsPath = join(WORK, 'results.json')
  for (const p of [statePath, peerPath, resultsPath]) {
    if (!existsSync(p)) throw new Error(`Missing prerequisite artifact: ${p}`)
  }
  const state = readJson(statePath)
  const peer = readJson(peerPath)
  const results = readJson(resultsPath)
  if (!Array.isArray(peer.rows) || peer.rows.length === 0) throw new Error('peer.json has no rows')
  const artifacts = ['lib/index.js', 'lib/client.js'].every((f) => existsSync(join(ISO, f)))
  const missing = GATES.filter((k) => !validResult(results, k))
  const peerDefaultOk = peer.rows.every((r) => r.default)
  const peerIncOk = peer.rows.every((r) => r.includePrerelease)
  const installOk = results.install_normal?.ok === true && results.install_legacy?.ok === true
  const coreOk = results.typecheck?.ok === true && results.build?.ok === true &&
    results.test?.ok === true && artifacts
  // green requires all four dimensions: both peer modes, both install modes,
  // all core gates, and both build artifacts. Any missing gate is incompatible.
  const status = missing.length === 0 && peerDefaultOk && peerIncOk && installOk && coreOk
    ? 'green'
    : missing.length > 0 || !coreOk ? 'incompatible' : 'needs-attention'
  const marker = `<!-- dsh-canary-state: ${JSON.stringify({ tag: state.tag, version: state.version, status })} -->`
  const gateCell = (k) => !validResult(results, k) ? 'NOT RUN' : (results[k].ok ? 'PASS' : 'FAIL')
  const lines = [
    marker,
    `## dsh canary (${state.tag}) · @deepseek-ai/dsh@${state.version} — ${status}`,
    '',
    `- Dist-tag: \`${state.tag}\` | Checked (UTC): \`${state.checkedAt}\``,
    `- Upstream release: ${state.releaseUrl}`,
    `- Actions run: ${state.runUrl}`,
    `- Resolved host packages: cordis \`${state.resolved['@deepseek-ai/cordis']}\`, schemastery \`${state.resolved['@deepseek-ai/schemastery']}\``,
    '',
    '### Dual-mode peerDependencies',
    '',
    '| package | range | resolved | default `semver.satisfies` | `includePrerelease: true` |',
    '| --- | --- | --- | --- | --- |',
    ...peer.rows.map((r) => `| \`${r.name}\` | \`${r.range}\` | \`${r.version}\` | ${r.default ? 'PASS' : 'FAIL'} | ${r.includePrerelease ? 'PASS' : 'FAIL'} |`),
    '',
    '### Gates',
    '',
    '| step | result |',
    '| --- | --- |',
    `| npm install (normal, --ignore-scripts) | ${gateCell('install_normal')} |`,
    `| npm install (--legacy-peer-deps, --ignore-scripts) | ${gateCell('install_legacy')} |`,
    `| typecheck | ${gateCell('typecheck')} |`,
    `| build (+ artifacts) | ${gateCell('build') === 'PASS' && artifacts ? 'PASS' : (gateCell('build') === 'PASS' ? 'FAIL (artifacts missing)' : gateCell('build'))} |`,
    `| test | ${gateCell('test')} |`,
    '',
    `Summary: default peer mode ${peerDefaultOk ? 'matches' : 'does not match'}, includePrerelease ${peerIncOk ? 'matches' : 'does not match'}; normal install ${results.install_normal?.ok ? 'passed' : 'failed'}, legacy install ${results.install_legacy?.ok ? 'passed' : 'failed'}.`,
    'This issue tracks upstream compatibility only; no source migration has been applied by the canary.',
  ]
  const failing = GATES.filter((k) => validResult(results, k) && !results[k].ok)
  for (const k of failing) {
    lines.push('', `### Failure excerpt: ${k}`, '', '```text', excerpt(results[k].log), '```')
  }
  const summary = lines.join('\n') + '\n'
  writeFileSync(join(WORK, 'summary.md'), summary)
  writeJson(join(WORK, 'status.json'), { status, version: state.version, tag: state.tag })
  console.log(`status=${status}`)
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
}

function gh(args) {
  const token = process.env.GH_TOKEN
  if (!token) throw new Error('GH_TOKEN is required for GitHub issue reporting')
  const r = cmd('gh', args, { env: { ...process.env, GH_TOKEN: token } })
  return r
}

/** Fail-closed paginated read of open tracking issues. */
function listTrackingIssues() {
  const repo = process.env.GITHUB_REPOSITORY
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '')) {
    throw new Error('GITHUB_REPOSITORY must be owner/repo')
  }
  const all = []
  for (let page = 1; page <= 10; page++) {
    const path = `repos/${repo}/issues?labels=dsh-canary&state=open&per_page=100&page=${page}`
    const r = gh(['api', '--method', 'GET', path])
    if (r.status !== 0) throw new Error(`gh issue list failed (page ${page}): ${sanitize(r.stderr || r.stdout)}`)
    let arr
    try { arr = JSON.parse(r.stdout || '[]') } catch { throw new Error(`Invalid JSON from gh issue list (page ${page})`) }
    if (!Array.isArray(arr)) throw new Error(`Unexpected payload from gh issue list (page ${page})`)
    for (const item of arr) {
      if (item && item.pull_request) continue
      all.push({
        number: Number(item.number),
        title: typeof item.title === 'string' ? item.title : '',
        body: typeof item.body === 'string' ? item.body : '',
      })
    }
    if (arr.length < 100) return all
  }
  throw new Error('More than 1000 open dsh-canary issues; refusing to guess the tracking issue')
}

function issueComments(number) {
  const r = gh(['issue', 'view', String(number), '--json', 'comments'])
  if (r.status !== 0) throw new Error(`gh issue view failed for #${number}: ${sanitize(r.stderr || r.stdout)}`)
  let data
  try { data = JSON.parse(r.stdout || '{}') } catch { throw new Error('Invalid JSON from gh issue view') }
  if (!Array.isArray(data.comments)) throw new Error('Unexpected comments payload from gh issue view')
  return data.comments.map((c) => (c && typeof c.body === 'string') ? c.body : '')
}

function issue() {
  const state = readJson(join(WORK, 'state.json'))
  const status = readJson(join(WORK, 'status.json')).status
  const tag = safeTag(state.tag)
  const version = safeVersion(state.version)
  if (process.env.DRY_RUN === 'true') {
    console.log('dry_run=true: no GitHub reads or writes')
    return
  }
  const prevPath = join(CACHE, 'state.json')
  const prev = existsSync(prevPath) ? readJson(prevPath) : null
  const issues = listTrackingIssues()
  // Strictly per-tag: never fall back to issues[0], which may belong to another tag.
  const marker = stateMarker(tag)
  const tracking = issues.find((i) => {
    const m = i.body.match(marker)
    if (!m) return false
    try { return JSON.parse(m[1]).tag === tag } catch { return false }
  })
  const markerMatch = tracking?.body.match(marker)
  let trackingState = null
  if (markerMatch) {
    try { trackingState = JSON.parse(markerMatch[1]) } catch { trackingState = null }
  }

  console.log(`previous=${prev?.version}/${prev?.status} tracking=${tracking?.number ?? 'none'}/${trackingState?.version ?? 'none'}/${trackingState?.status ?? 'none'} current=${version}/${status}`)

  const summary = readFileSync(join(WORK, 'summary.md'), 'utf8')
  const title = `dsh canary (${tag}): @deepseek-ai/dsh@${version} (${status})`
  const bodyPath = join(WORK, 'issue-body.md')
  writeFileSync(bodyPath, summary)

  // The issue body marker is authoritative for dedupe; run-specific URLs in
  // the summary must not cause an edit on every scheduled run.
  const bodyUpToDate = Boolean(tracking && trackingState &&
    trackingState.tag === tag && trackingState.version === version && trackingState.status === status)
  const prevStatus = trackingState?.status ?? null
  const prevVersion = trackingState?.version ?? null
  // A status change or a new version is a transition worth one notification
  // comment; repeated runs with the same version + status stay silent.
  const isTransition = Boolean(tracking) && (prevStatus !== status || prevVersion !== version)
  const transitionTag = `<!-- dsh-canary-transition: ${tag}:${version}:${status} -->`
  const comments = tracking ? issueComments(tracking.number) : []
  const alreadyCommented = comments.some((c) => c.includes(transitionTag))

  if (!tracking) {
    if (status === 'green') {
      // Recovered and already closed; stay silent until the next regression.
      console.log(`green with no open ${tag} tracking issue — no action`)
    } else {
      // gh 2.102.0 has no `gh label view`; --force creates or updates idempotently.
      const lr = gh(['label', 'create', 'dsh-canary', '--color', 'd93f0b', '--description', 'Upstream DSH canary compatibility tracking', '--force'])
      if (lr.status !== 0) throw new Error(`gh label create failed: ${sanitize((lr.stderr || lr.stdout))}`)
      const r = gh(['issue', 'create', '--label', 'dsh-canary', '--title', title, '--body-file', bodyPath])
      if (r.status !== 0) throw new Error(`gh issue create failed: ${sanitize(r.stderr || r.stdout)}`)
      console.log('created tracking issue')
    }
  } else {
    // Post the transition comment first: if body editing fails, the next run
    // sees the old marker, skips the already-posted comment by tag, and retries
    // the body edit without losing the notification.
    if (isTransition && !alreadyCommented) {
      const notePath = join(WORK, 'transition.md')
      const note = status === 'green'
        ? `${transitionTag}\nCanary recovered to green on \`${tag}\` at @deepseek-ai/dsh@${version} (${state.releaseUrl}). Closing this tracking issue; a new one will be created if it turns red again.`
        : `${transitionTag}\nCanary status is now \`${status}\` on @deepseek-ai/dsh@${version}. See the updated tracking issue body for details.`
      writeFileSync(notePath, note + '\n')
      const r = gh(['issue', 'comment', String(tracking.number), '--body-file', notePath])
      if (r.status !== 0) throw new Error(`gh issue comment failed: ${sanitize(r.stderr || r.stdout)}`)
      console.log(`posted transition comment on #${tracking.number}`)
    }

    if (!bodyUpToDate) {
      const r = gh(['issue', 'edit', String(tracking.number), '--title', title, '--body-file', bodyPath])
      if (r.status !== 0) throw new Error(`gh issue edit failed: ${sanitize(r.stderr || r.stdout)}`)
      console.log(`updated issue #${tracking.number} body and title`)
    } else {
      console.log(`same version, status and body already tracked — no duplicate write`)
    }

    // Close only this tag's tracking issue after the comment and body update
    // succeed; always retry the close on subsequent green runs if it failed.
    if (status === 'green') {
      const r = gh(['issue', 'close', String(tracking.number)])
      if (r.status !== 0) throw new Error(`gh issue close failed: ${sanitize(r.stderr || r.stdout)}`)
      console.log(`closed recovered issue #${tracking.number}`)
    }
  }

  mkdirSync(CACHE, { recursive: true })
  writeJson(prevPath, { version, status, tag, checkedAt: state.checkedAt })
}

const mode = process.argv[2]
mkdirSync(LOGS, { recursive: true })
mkdirSync(CACHE, { recursive: true })
if (mode === 'probe') probe()
else if (mode === 'peer') peer()
else if (mode === 'install') install()
else if (mode === 'check') check()
else if (mode === 'report') report()
else if (mode === 'issue') issue()
else throw new Error(`Unknown mode: ${mode}`)

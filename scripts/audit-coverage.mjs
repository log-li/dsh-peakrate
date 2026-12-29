#!/usr/bin/env node
/**
 * 覆盖穷举审计 —— 从**运行实例的设置页**读出「provider × model」覆盖表并汇总。
 *
 * ## 为什么需要它（2026-09-12 教训）
 *
 * `ocg` / `opencode-go` 曾因「数据源没收录」被静默漏掉：把「数据源覆盖率」
 * 误当成「上游是否有峰谷定价」。防范机制见 spec §4.4，本脚本是其中的
 * 「交付前穷举」一环。
 *
 * ## 用法
 *
 * ```bash
 * # 需要实例已在跑，并拿到它的 token（启动时打印）
 * node scripts/audit-coverage.mjs "http://127.0.0.1:3080/?token=<token>"
 * ```
 *
 * 依赖 Playwright（本机已全局安装；不在 package.json 里，因为这是开发工具，
 * 不是插件运行时依赖 —— **插件保持零 npm 运行时依赖**）。
 *
 * ## 判读
 *
 * - **整组零命中** → 必须确认：是「确实没有峰谷定价」（→ 写进
 *   `src/matching.ts` 的 `UNMATCHED_BY_DESIGN`）还是「漏配 / endpoint 未被识别」
 *   （→ 补别名与映射）。
 * - **部分未命中**属正常：同一 provider 下常混有非峰谷计价的模型
 *   （如 ollama 下的 GLM / Kimi），全部提示等于没提示。
 *
 * 退出码：0 = 无需确认的整组零命中；1 = 存在待确认项（或运行失败）。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/**
 * 解析 Playwright：先试本地，再试全局安装前缀。
 *
 * 不硬编码任何机器路径 —— 全局包位置用 `npm root -g` 自己问出来。
 */
function loadPlaywright() {
  const candidates = ['playwright']
  try {
    const { execSync } = require('node:child_process')
    const globalRoot = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (globalRoot !== '') candidates.push(`${globalRoot}/playwright`)
  } catch {
    /* 拿不到全局根目录就只试本地 */
  }
  for (const id of candidates) {
    try {
      return require(id)
    } catch {
      /* 继续尝试下一个 */
    }
  }
  throw new Error('未找到 Playwright。请先 `npm i -g playwright` 或 `npm i -D playwright`。')
}

const url = process.argv[2]
if (url === undefined) {
  console.error('用法: node scripts/audit-coverage.mjs "http://127.0.0.1:3080/?token=<token>"')
  process.exit(2)
}

const { chromium } = loadPlaywright()
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForTimeout(10_000)

  // 新 profile 首次进入会有「Get started / 新手引导」模态框挡住导航。
  for (const label of ['Configure later', 'Continue', '继续']) {
    const btn = page.getByRole('button', { name: label, exact: true })
    if (await btn.count() > 0) {
      await btn.first().click().catch(() => {})
      break
    }
  }
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  const mask = page.locator('[aria-hidden="true"][class*="mask"]')
  if (await mask.count() > 0) await mask.first().click({ force: true }).catch(() => {})
  await page.waitForTimeout(400)

  // 导航到本插件的配置面板。
  //
  // **0.3.0 起路径变了**：面板从「设置 → 模型峰谷倍率」搬到了
  // **「插件」面板里本插件自己的详情页**（侧栏 → 插件 → `dsh-peakrate`），
  // 上游已删掉旧的设置页签。此处按新路径走（2026-09-30 修）。
  //
  // 两个坑：
  //  1. 侧栏里也有同名的工作区条目（`dsh-peakrate` 仓库本身是个工作区），
  //     用 `page.click('text=插件')` / `text=dsh-peakrate` 会命中错元素 → 都在面板内按精确文本找。
  //  2. 插件卡片的 class 是 CSS module 哈希（0.1.7 为 `ZVcBiW_cardTitle`，0.4 为
  //     `xh_dMW_entry`），**不能写死哈希**，按语义片段 + 精确文本匹配。
  //  3. 设置表在 0.3/0.4 改为「Provider / Covered / Not covered」逐 provider 汇总行，
  //     与 0.1.7 的「provider × model」逐行表不同，两种列结构都要能读。
  const clickSidebarItem = async (labels, prefix = false) => {
    const ok = await page.evaluate(({ wants, allowPrefix }) => {
      const nodes = [...document.querySelectorAll('button,[role=button],a,[role=tab]')]
      const el = nodes.find((e) => {
        const text = (e.innerText || '').trim()
        return wants.includes(text) || (allowPrefix && wants.some((w) => text.startsWith(w)))
      })
      if (el === undefined) return false
      el.click()
      return true
    }, { wants: labels, allowPrefix: prefix })
    if (!ok) throw new Error(`侧栏里找不到「${labels.join(' / ')}」`)
    await page.waitForTimeout(2_500)
  }
  // 0.3/0.4 的覆盖表依赖当前会话的模型目录；不同宿主建立活跃会话的入口不同，
  // 因此先尝试首页模型触发器，若设置页仍无覆盖表则回首页切已有会话再重试一次。
  // 若两次都读不到表，下方解析失败检查会响亮退出，不会误报绿。
  const clickTrigger = async () => {
    const trigger = page.locator('.dsh-peakrate-label-name, .dsh-peakrate-ms-triggerLabel').first()
    if (!(await trigger.isVisible().catch(() => false))) return false
    await trigger.click({ timeout: 5_000 }).catch(() => {})
    await page.waitForTimeout(600)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(600)
    return true
  }
  const clickSessionRow = async () => {
    const rows = page.locator('[role="treeitem"]')
    for (let i = 0; i < await rows.count(); i++) {
      const row = rows.nth(i)
      if (!/sessionRow/i.test((await row.getAttribute('class')) ?? '')) continue
      const title = (await row.innerText())
        .split('\n')
        .map((s) => s.trim())
        .find((s) => s !== '' && !/^(New Session|新会话|Unread|未读|\d+m?in|\d+h)/.test(s))
      if (!title) continue
      await row.getByText(title, { exact: false }).first().click({ timeout: 5_000 }).catch(() => {})
      await page.waitForTimeout(1_200)
      if (await page.evaluate(() => !document.body.innerText.includes('Into the Unknown'))) return true
    }
    return false
  }
  const openSettings = async () => {
    await clickSidebarItem(['插件', 'Plugins'])
    const legacyCard = page.locator('button[class*="cardTitle"]:has-text("dsh-peakrate")')
    if (await legacyCard.count() === 0) {
      const ok = await page.evaluate(() => {
        const nodes = [...document.querySelectorAll('button,[role=button],a,[role=tab]')]
        const el = nodes.find((e) => (e.innerText || '').trim() === 'dsh-peakrate')
        if (el === undefined) return false
        el.click()
        return true
      })
      if (!ok) throw new Error('插件列表里找不到 dsh-peakrate 条目')
    } else {
      await legacyCard.first().click()
    }
    await page.waitForTimeout(3_000)
    return await page.locator('.dsh-peakrate-settings-table').count() > 0
  }
  await clickTrigger()
  if (!(await openSettings())) {
    await clickSidebarItem(['新会话', 'New Session'], true)
    await clickSessionRow()
    await clickTrigger()
    await openSettings()
  }

  const out = await page.evaluate(() => {
    const table = document.querySelector('.dsh-peakrate-settings-table')
    if (table === null) return { error: '未找到覆盖表（设置页未渲染？）' }
    const headers = [...(table.querySelectorAll('thead th') ?? [])]
      .map((th) => th.innerText.replace(/\s+/g, ' ').trim())
    const summaryRows = headers.some((h) => /Covered|覆盖/.test(h)) &&
      headers.some((h) => /Not covered|未收录/.test(h))
    const groups = []
    const parseErrors = []
    let cur = null
    for (const tr of table.querySelectorAll('tbody tr')) {
      const tds = [...tr.querySelectorAll('td')].map((td) =>
        td.innerText.replace(/\s+/g, ' ').trim(),
      )
      if (summaryRows) {
        const [prov, count] = tds
        const m = /^(\d+)\s*\/\s*(\d+)/.exec(count ?? '')
        if (!prov || m === null || Number(m[1]) > Number(m[2])) {
          parseErrors.push(`无法解析汇总行：${tds.join(' | ')}`)
          continue
        }
        groups.push({ name: prov, matched: Number(m[1]), total: Number(m[2]) })
        continue
      }
      if (tds.length < 3) {
        parseErrors.push(`逐模型行列数不足：${tds.join(' | ')}`)
        continue
      }
      const [prov, model, rate] = tds
      // 0.1.7 表：provider 名只出现在每组首行，需按序跟踪
      if (prov !== undefined && prov !== '') {
        cur = { name: prov, matched: 0, total: 0 }
        groups.push(cur)
      }
      if (cur !== null && model !== undefined && model !== '' && !/未提供模型/.test(model)) {
        cur.total += 1
        if (!/未收录/.test(rate ?? '')) cur.matched += 1
      }
    }
    if (groups.length === 0) parseErrors.push('覆盖表里没有任何可解析的 provider 行')
    const alert = document.querySelector('.dsh-peakrate-settings-alert')
    return { groups, parseErrors, alert: alert === null ? null : alert.innerText.replace(/\n/g, ' | ') }
  })

  // 解析失败必须响亮退出，绝不能把「没读出任何行」当成「无待确认项」而报绿。
  if (out.error !== undefined || (out.parseErrors?.length ?? 0) > 0) {
    console.error('❌', out.error ?? '覆盖表解析失败')
    for (const line of out.parseErrors ?? []) console.error('  -', line)
    process.exit(1)
  }

  console.log('=== 覆盖穷举（设置页实时数据）===')
  let unconfirmed = 0
  for (const g of out.groups) {
    const { matched: covered, total } = g
    const flag =
      covered === 0 ? '⚠ 整组零命中' : covered < total ? '部分未命中(正常)' : '全部命中'
    if (covered === 0) unconfirmed++
    console.log(`  ${g.name.padEnd(44)} ${covered}/${total}  ${flag}`)
  }
  console.log()
  console.log('设置页告警：', out.alert ?? '(无)')

  if (unconfirmed > 0) {
    console.log(
      `\n⚠ 有 ${unconfirmed} 组「整组零命中」——若其中某组未在 UNMATCHED_BY_DESIGN 写明理由，` +
        '设置页会给告警；此处仅作提示，请逐个确认是「确实无峰谷定价」还是「漏配」。',
    )
    process.exitCode = 1
  } else {
    console.log('\n✅ 无待确认项')
  }
} finally {
  await browser.close()
}

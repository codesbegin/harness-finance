import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createFinanceHost, type FinanceHost } from '../scripts/host.js'
import { createApiServer, type ApiServer } from '../server/http.js'

/**
 * HTTP 层契约测试。
 *
 * 目标不是重测 domain 逻辑（那些在 domain / host 测试里已覆盖），而是锁住：
 *   1. 静态页面和 API 同源可用
 *   2. HTTP 状态码与 agent-facing 错误码的映射正确（尤其审批闸门必须是 409 + 可重试）
 *   3. UI 走的路径与 agent 完全一致 —— 都调用同一个工具注册表
 */
describe('HTTP API', () => {
  let host: FinanceHost
  let api: ApiServer
  let base: string
  let cashId = ''
  let revenueId = ''

  before(async () => {
    host = await createFinanceHost({ storage: 'memory' })
    api = await createApiServer({ host, port: 0 })
    base = `http://127.0.0.1:${api.port}`
  })

  after(async () => {
    await api.close()
    await host.close()
  })

  const json = async (path: string, init?: RequestInit) => {
    const res = await fetch(base + path, init)
    return { res, body: await res.json() as any }
  }

  test('GET / 返回 SPA 首页', async () => {
    const res = await fetch(base + '/')
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/html/)
    const html = await res.text()
    assert.match(html, /Harness Finance/)
  })

  test('GET /style.css 与 /app.js 可直接加载', async () => {
    const css = await fetch(base + '/style.css')
    assert.equal(css.status, 200)
    assert.match(css.headers.get('content-type') ?? '', /text\/css/)

    const js = await fetch(base + '/app.js')
    assert.equal(js.status, 200)
    assert.match(js.headers.get('content-type') ?? '', /javascript/)
  })

  test('路径穿越被拒绝', async () => {
    const res = await fetch(base + '/../package.json')
    // Node 的 URL 解析会把 .. 归一化，这里至少不能返回 package.json 内容
    const text = await res.text()
    assert.ok(!text.includes('@codesbegin/harness-finance'))
  })

  test('GET /api/health 返回工具清单', async () => {
    const { res, body } = await json('/api/health')
    assert.equal(res.status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.tools.length, 9)
    assert.ok(body.tools.includes('post_entry'))
  })

  test('完整链路：建账户 → 过账 → 试算 → 查详情', async () => {
    const cash = await json('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '现金', category: 'asset' }),
    })
    assert.equal(cash.res.status, 201)
    assert.equal(cash.body.account.category, 'ASSET')
    cashId = cash.body.account.id

    const revenue = await json('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '工资', category: 'income' }),
    })
    revenueId = revenue.body.account.id

    const posted = await json('/api/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        description: '工资入账',
        postings: [
          { account_id: cashId, direction: 'debit', amount: 5000 },
          { account_id: revenueId, direction: 'credit', amount: 5000 },
        ],
      }),
    })
    assert.equal(posted.res.status, 201)
    assert.equal(posted.body.ok, true)
    assert.equal(posted.body.status, 'POSTED')
    assert.equal(posted.body.totalDebit, 5000)

    const trial = await json('/api/trial-balance')
    assert.equal(trial.body.balanced, true)
    assert.equal(trial.body.totalDebit, 5000)
    assert.equal(trial.body.totalCredit, 5000)

    const detail = await json(`/api/entries/${posted.body.id}`)
    assert.equal(detail.res.status, 200)
    assert.equal(detail.body.entry.postings.length, 2)
    assert.equal(detail.body.entry.postings[0].accountName, '现金')

    const summary = await json('/api/summary')
    assert.equal(summary.body.ontology.accounts.total, 2)
    assert.equal(summary.body.ontology.postings.balanced, true)
  })

  test('超过阈值返回 409，approved=true 后过账成功', async () => {
    const payload = {
      description: '大额采购',
      postings: [
        { account_id: cashId, direction: 'debit', amount: 20000 },
        { account_id: revenueId, direction: 'credit', amount: 20000 },
      ],
    }

    const blocked = await json('/api/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    assert.equal(blocked.res.status, 409)
    assert.equal(blocked.body.ok, false)
    assert.equal(blocked.body.code, 'FINANCE_APPROVAL_REQUIRED')
    assert.equal(blocked.body.needsApproval, true)
    assert.equal(blocked.body.threshold, 10000)

    const approved = await json('/api/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...payload, approved: true }),
    })
    assert.equal(approved.res.status, 201)
    assert.equal(approved.body.ok, true)
  })

  test('借贷不平返回 400 FINANCE_UNBALANCED_ENTRY', async () => {
    const { res, body } = await json('/api/entries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        description: '不平',
        postings: [
          { account_id: cashId, direction: 'debit', amount: 100 },
          { account_id: revenueId, direction: 'credit', amount: 200 },
        ],
      }),
    })
    assert.equal(res.status, 400)
    assert.equal(body.code, 'FINANCE_UNBALANCED_ENTRY')
  })

  test('未知分录返回 404', async () => {
    const { res, body } = await json('/api/entries/je-does-not-exist')
    assert.equal(res.status, 404)
    assert.equal(body.code, 'FINANCE_UNKNOWN_ENTRY')
  })

  test('分录筛选生效', async () => {
    const { body } = await json('/api/entries?description=' + encodeURIComponent('工资'))
    assert.ok(body.entries.length >= 1)
    assert.ok(body.entries.every((e: any) => e.description.includes('工资')))
  })

  test('非法 JSON 返回 400', async () => {
    const res = await fetch(base + '/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops',
    })
    assert.equal(res.status, 400)
  })
})
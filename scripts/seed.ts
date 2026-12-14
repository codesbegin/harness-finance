/**
 * 灌一套演示账本，方便第一次打开 UI 时有东西可看。
 *
 * 用法：
 *   pnpm serve        # 另开一个终端
 *   pnpm seed
 *
 * 只通过 HTTP API 写入，和 UI 走同一条路径；不会直接碰数据库文件。
 */

const base = process.env.API_BASE ?? process.argv[2] ?? 'http://127.0.0.1:5178'

interface AccountSpec {
  key: string
  name: string
  category: 'asset' | 'liability' | 'equity' | 'income' | 'expense'
}

const ACCOUNTS: AccountSpec[] = [
  { key: 'cash', name: '银行存款', category: 'asset' },
  { key: 'ar', name: '应收账款', category: 'asset' },
  { key: 'revenue', name: '主营业务收入', category: 'income' },
  { key: 'office', name: '办公费', category: 'expense' },
  { key: 'travel', name: '差旅费', category: 'expense' },
  { key: 'ap', name: '应付账款', category: 'liability' },
  { key: 'capital', name: '实收资本', category: 'equity' },
]

const ENTRIES: Array<{ description: string; debit: string; credit: string; amount: number }> = [
  { description: '股东注资', debit: 'cash', credit: 'capital', amount: 100000 },
  { description: '客户回款', debit: 'cash', credit: 'revenue', amount: 32000 },
  { description: '购买办公用品', debit: 'office', credit: 'cash', amount: 1280 },
  { description: '出差机票', debit: 'travel', credit: 'cash', amount: 4360 },
  { description: '采购笔记本电脑', debit: 'office', credit: 'ap', amount: 8600 },
]

async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json() as any
  if (!res.ok || data.ok === false) {
    throw new Error(`${path} 失败: ${data.code ?? res.status} ${data.message ?? ''}`)
  }
  return data
}

async function get(path: string): Promise<any> {
  const res = await fetch(base + path)
  const data = await res.json() as any
  if (!res.ok || data.ok === false) {
    throw new Error(`${path} 失败: ${data.code ?? res.status} ${data.message ?? ''}`)
  }
  return data
}

const health = await get('/api/health')
console.log(`连接 ${base} · ledger=${health.ledger} · ${health.tools.length} 个工具`)

const existing = await get('/api/accounts')
const accountsByName = new Map<string, string>(
  (existing.accounts as Array<{ id: string; name: string }>).map(a => [a.name, a.id]),
)

const ids = new Map<string, string>()
for (const account of ACCOUNTS) {
  const found = accountsByName.get(account.name)
  if (found) {
    ids.set(account.key, found)
    console.log(`账户  ${account.name.padEnd(8, ' ')} ${found}  (已存在)`)
    continue
  }
  const created = await post('/api/accounts', { name: account.name, category: account.category })
  ids.set(account.key, created.account.id)
  console.log(`账户  ${account.name.padEnd(8, ' ')} ${created.account.id}`)
}

for (const entry of ENTRIES) {
  const existingEntries = await get(`/api/entries?description=${encodeURIComponent(entry.description)}&limit=20`)
  const duplicate = (existingEntries.entries as Array<{ description: string }>)
    .some(e => e.description === entry.description)
  if (duplicate) {
    console.log(`分录  ${entry.description.padEnd(10, ' ')} 已存在，跳过`)
    continue
  }
  const posted = await post('/api/entries', {
    description: entry.description,
    approved: true,
    postings: [
      { account_id: ids.get(entry.debit), direction: 'debit', amount: entry.amount },
      { account_id: ids.get(entry.credit), direction: 'credit', amount: entry.amount },
    ],
  })
  console.log(`分录  ${entry.description.padEnd(10, ' ')} ${posted.id}  ${posted.status}`)
}

const summary = await get('/api/summary')
const trial = await get('/api/trial-balance')

console.log('')
console.log(`账户 ${summary.ontology.accounts.total} · 分录 ${summary.ontology.entries} · 三元组 ${summary.ontology.totalTriples}`)
console.log(`试算 借 ${trial.totalDebit} / 贷 ${trial.totalCredit} · balanced=${trial.balanced}`)
console.log('')
for (const account of summary.accounts) {
  console.log(`  ${String(account.name).padEnd(10, ' ')} ${String(account.category).padEnd(10, ' ')} ${String(account.balance).padStart(10, ' ')}`)
}
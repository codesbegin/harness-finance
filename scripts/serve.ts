import { resolve } from 'node:path'
import { createFinanceHost } from './host.js'
import { createApiServer } from '../server/http.js'

const port = Number(process.env.PORT ?? 5178)
const bind = process.env.BIND ?? '127.0.0.1'
const dbPath = process.env.DB_PATH ?? resolve(process.cwd(), 'harness-finance.db')
const approvalAbove = Number(process.env.APPROVAL_ABOVE ?? 10000)

const host = await createFinanceHost({ storage: 'sqlite', dbPath, requireApprovalAbove: approvalAbove })
const api = await createApiServer({ host, port, bind })

console.log('')
console.log('  Harness Finance — 复式记账台')
console.log('  ─────────────────────────────')
console.log(`  地址    ${api.url}`)
console.log(`  账本    ${dbPath}`)
console.log(`  宿主    Cordis 4.1.0 + dsh-tools 0.2.2-rc.5`)
console.log(`  工具    ${[...host.tools.keys()].join(', ')}`)
console.log(`  阈值    ${approvalAbove}（超过需人工确认）`)
console.log('')
console.log('  Ctrl+C 退出')
console.log('')

let closing = false
async function shutdown(signal: string): Promise<void> {
  if (closing) return
  closing = true
  console.log(`\n[serve] ${signal}，正在关闭…`)
  try {
    await api.close()
    await host.close()
  } finally {
    process.exit(0)
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
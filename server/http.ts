import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import type { FinanceHost } from '../scripts/host.js'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

export interface ApiServerOptions {
  /** 已启动的 Cordis 宿主，API 直接复用其中的 9 个工具，保证与 agent 走同一条路径。 */
  host: FinanceHost
  port?: number
  /** 监听地址，默认 127.0.0.1，不对外暴露账本。 */
  bind?: string
  /** 静态资源目录，默认 <cwd>/web。 */
  webRoot?: string
}

export interface ApiServer {
  server: Server
  port: number
  url: string
  close(): Promise<void>
}

class HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly explain?: string[][]
  readonly extra?: Record<string, unknown>

  constructor(
    status: number,
    code: string,
    message: string,
    extra?: Record<string, unknown>,
    explain?: string[][],
  ) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
    this.explain = explain
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
  })
  res.end(payload)
}

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    size += buf.length
    if (size > 1_000_000) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体超过 1MB')
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object')
    }
    return parsed as Record<string, any>
  } catch {
    throw new HttpError(400, 'INVALID_JSON', '请求体不是合法的 JSON 对象')
  }
}

/**
 * 把工具返回值翻译成 HTTP 语义。
 *
 * 工具层的错误是 agent-facing 的（{ isError, code, message, explain }），
 * 这里只做映射，不重新实现业务规则：UI 与 agent 看到的行为必须一致。
 */
function unwrap(result: any): any {
  if (result && result.isError) {
    const status = result.code === 'FINANCE_UNKNOWN_ENTRY'
      ? 404
      : result.code === 'FINANCE_UNKNOWN_ACCOUNT' ? 400 : 400
    throw new HttpError(status, result.code ?? 'FINANCE_ERROR', result.message ?? '操作失败', undefined, result.explain)
  }
  if (result && result.needsApproval) {
    throw new HttpError(409, result.code ?? 'FINANCE_APPROVAL_REQUIRED', result.message ?? '需要人工确认', {
      needsApproval: true,
      maxAmount: result.maxAmount,
      threshold: result.threshold,
    })
  }
  return result
}

function parseNumber(raw: string | null, field: string): number | undefined {
  if (raw === null || raw === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n)) throw new HttpError(400, 'INVALID_QUERY', `${field} 必须是数字`)
  return n
}

export async function createApiServer(options: ApiServerOptions): Promise<ApiServer> {
  const webRoot = resolve(options.webRoot ?? resolve(process.cwd(), 'web'))
  const bind = options.bind ?? '127.0.0.1'

  const tool = (name: string) => {
    const definition = options.host.tools.get(name)
    if (!definition) throw new HttpError(500, 'TOOL_MISSING', `工具 ${name} 未注册`)
    return definition
  }
  const call = async (name: string, args: Record<string, unknown> = {}) => unwrap(await tool(name).execute(args, {}))

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname
    const method = req.method ?? 'GET'

    if (method === 'GET' && path === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        ledger: options.host.ctx.finance.getLedger(),
        tools: [...options.host.tools.keys()],
        uptimeSec: Math.round(process.uptime()),
      })
      return
    }

    if (method === 'GET' && path === '/api/summary') {
      sendJson(res, 200, await call('ledger_summary'))
      return
    }

    if (method === 'GET' && path === '/api/accounts') {
      sendJson(res, 200, await call('list_accounts'))
      return
    }

    if (method === 'POST' && path === '/api/accounts') {
      const body = await readJson(req)
      const name = typeof body.name === 'string' ? body.name.trim() : ''
      const category = typeof body.category === 'string' ? body.category : ''
      if (!name) throw new HttpError(400, 'INVALID_ACCOUNT', '账户名称不能为空')
      if (!['asset', 'liability', 'equity', 'income', 'expense'].includes(category.toLowerCase())) {
        throw new HttpError(400, 'INVALID_ACCOUNT', 'category 必须是 asset/liability/equity/income/expense')
      }
      const args: Record<string, unknown> = { name, category: category.toLowerCase() }
      if (body.opening_balance !== undefined && body.opening_balance !== null && body.opening_balance !== '') {
        args.opening_balance = Number(body.opening_balance)
      }
      sendJson(res, 201, await call('create_account', args))
      return
    }

    if (method === 'POST' && path === '/api/entries') {
      const body = await readJson(req)
      const description = typeof body.description === 'string' ? body.description.trim() : ''
      if (!description) throw new HttpError(400, 'INVALID_ENTRY', '摘要不能为空')
      if (!Array.isArray(body.postings) || body.postings.length === 0) {
        throw new HttpError(400, 'INVALID_ENTRY', '至少需要一条分录行')
      }
      const postings = body.postings.map((p: any) => ({
        account_id: String(p?.account_id ?? ''),
        direction: p?.direction === 'credit' ? 'credit' : 'debit',
        amount: Number(p?.amount),
      }))
      const args: Record<string, unknown> = { description, postings }
      if (body.approved === true) args.approved = true
      sendJson(res, 201, await call('post_entry', args))
      return
    }

    if (method === 'GET' && path === '/api/entries') {
      const q = url.searchParams
      const args: Record<string, unknown> = {}
      if (q.get('description')) args.description = q.get('description') as string
      if (q.get('account_id')) args.account_id = q.get('account_id') as string
      if (q.get('category')) args.category = String(q.get('category')).toLowerCase()
      if (q.get('status')) args.status = String(q.get('status')).toUpperCase()
      const minAmount = parseNumber(q.get('min_amount'), 'min_amount')
      if (minAmount !== undefined) args.min_amount = minAmount
      const limit = parseNumber(q.get('limit'), 'limit')
      args.limit = limit !== undefined && limit > 0 ? Math.min(limit, 500) : 20
      sendJson(res, 200, await call('search_entries', args))
      return
    }

    const entryMatch = /^\/api\/entries\/([^/]+)$/.exec(path)
    if (method === 'GET' && entryMatch) {
      const id = decodeURIComponent(entryMatch[1])
      sendJson(res, 200, await call('get_entry', { entry_id: id }))
      return
    }

    if (method === 'GET' && path === '/api/trial-balance') {
      sendJson(res, 200, await call('trial_balance'))
      return
    }

    if (method === 'GET' && path === '/api/trial-balance/detail') {
      sendJson(res, 200, await call('trial_balance_detail'))
      return
    }

    throw new HttpError(404, 'NOT_FOUND', `接口不存在: ${method} ${path}`)
  }

  async function serveStatic(res: ServerResponse, url: URL): Promise<void> {
    const rel = url.pathname === '/' ? '/index.html' : url.pathname
    let decoded: string
    try {
      decoded = decodeURIComponent(rel)
    } catch {
      throw new HttpError(400, 'BAD_PATH', '路径编码错误')
    }
    const filePath = resolve(webRoot, '.' + decoded)
    if (filePath !== webRoot && !filePath.startsWith(webRoot + sep)) {
      throw new HttpError(403, 'FORBIDDEN', '禁止访问该路径')
    }

    let info
    try {
      info = await stat(filePath)
    } catch {
      throw new HttpError(404, 'NOT_FOUND', `资源不存在: ${decoded}`)
    }
    if (!info.isFile()) throw new HttpError(404, 'NOT_FOUND', `资源不存在: ${decoded}`)

    const content = await readFile(filePath)
    res.writeHead(200, {
      'content-type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'content-length': content.length,
      'cache-control': 'no-store',
    })
    res.end(content)
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
    try {
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url)
      } else {
        await serveStatic(res, url)
      }
    } catch (e) {
      if (e instanceof HttpError) {
        sendJson(res, e.status, {
          ok: false,
          code: e.code,
          message: e.message,
          ...e.extra ?? {},
          ...e.explain ? { explain: e.explain } : {},
        })
        return
      }
      console.error('[http] 未处理异常', e)
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, code: 'INTERNAL', message: e instanceof Error ? e.message : String(e) })
      } else {
        res.end()
      }
    }
  })

  const port = options.port ?? 0
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, bind, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port

  return {
    server,
    port: actualPort,
    url: `http://${bind}:${actualPort}`,
    close() {
      return new Promise<void>((resolveClose, rejectClose) => {
        server.close(err => (err ? rejectClose(err) : resolveClose()))
      })
    },
  }
}
const CATEGORY_LABEL = {
  ASSET: '资产', LIABILITY: '负债', EQUITY: '权益', INCOME: '收入', EXPENSE: '费用',
}
const CATEGORY_ORDER = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']
const CATEGORY_EDGE = {
  ASSET: '#0f766e', LIABILITY: '#b45309', EQUITY: '#3730a3', INCOME: '#2563eb', EXPENSE: '#9333ea',
}
const STATUS_LABEL = { POSTED: '已过账', DRAFT: '草稿', LOCKED: '已锁定', REJECTED: '已拒绝' }

const $ = (sel, root = document) => root.querySelector(sel)
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)]

const fmt = new Intl.NumberFormat('en-US')
const money = n => fmt.format(Math.round(Number(n) || 0))

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]))
}

const state = {
  ledger: 'default',
  summary: null,
  accounts: [],
  entries: [],
  trial: null,
  trialDetail: [],
  pendingApproval: null,
}

async function api(path, options = {}) {
  const init = { ...options }
  if (init.body !== undefined && typeof init.body !== 'string') {
    init.body = JSON.stringify(init.body)
  }
  if (init.body !== undefined) {
    init.headers = { 'content-type': 'application/json', ...init.headers || {} }
  }
  const res = await fetch(path, init)
  let data = {}
  try { data = await res.json() } catch { /* 空响应 */ }
  if (!res.ok || data.ok === false) {
    const err = new Error(data.message || `HTTP ${res.status}`)
    Object.assign(err, data, { status: res.status })
    throw err
  }
  return data
}

/* ── 渲染 ──────────────────────────────────────────────── */

function renderSidebar() {
  $('#ledgerName').textContent = state.ledger
  const total = category => state.accounts
    .filter(a => a.category === category)
    .reduce((sum, a) => sum + a.balance, 0)

  $('#sideMetrics').innerHTML = ['ASSET', 'LIABILITY', 'INCOME', 'EXPENSE'].map(category => `
    <div class="side-metric">
      <span>${CATEGORY_LABEL[category]}</span>
      <b>${money(total(category))}</b>
    </div>`).join('')

  if (state.accounts.length === 0) {
    $('#accountList').innerHTML = '<div class="empty-mini">还没有账户，先新建一个</div>'
    return
  }

  $('#accountList').innerHTML = CATEGORY_ORDER.map(category => {
    const rows = state.accounts.filter(a => a.category === category)
    if (rows.length === 0) return ''
    return `
      <div class="acc-group">
        <div class="acc-group-head">
          <span class="swatch" style="background:${CATEGORY_EDGE[category]}"></span>${CATEGORY_LABEL[category]}
        </div>
        ${rows.map(a => `
          <div class="acc-row" title="${esc(a.id)}">
            <span class="acc-name">${esc(a.name)}</span>
            <span class="acc-bal">${money(a.balance)}</span>
          </div>`).join('')}
      </div>`
  }).join('')
}

function renderChips() {
  const trial = state.trial
  const chip = $('#chipBalance')
  if (!trial) {
    chip.textContent = '—'
    chip.className = 'chip quiet'
  } else {
    chip.textContent = trial.balanced ? '借贷平衡' : '借贷不平'
    chip.className = trial.balanced ? 'chip' : 'chip bad'
  }

  const abox = state.summary?.ontology
  const aboxChip = $('#chipAbox')
  if (!abox) {
    aboxChip.textContent = 'ABox —'
  } else {
    aboxChip.textContent = `ABox ${money(abox.totalTriples)} 三元组 · ${abox.entries} 分录`
  }
}

function renderOverview() {
  const total = category => state.accounts
    .filter(a => a.category === category)
    .reduce((sum, a) => sum + a.balance, 0)

  const asset = total('ASSET')
  const liability = total('LIABILITY')
  const income = total('INCOME')
  const expense = total('EXPENSE')

  const stats = [
    { tone: 'ASSET', label: '资产总额', value: asset, foot: `净头寸 ${money(asset - liability)}` },
    { tone: 'LIABILITY', label: '负债总额', value: liability, foot: `${state.accounts.filter(a => a.category === 'LIABILITY').length} 个账户` },
    { tone: 'INCOME', label: '收入总额', value: income, foot: `${state.accounts.filter(a => a.category === 'INCOME').length} 个账户` },
    { tone: 'EXPENSE', label: '费用总额', value: expense, foot: `利润 ${money(income - expense)}` },
  ]

  $('#statGrid').innerHTML = stats.map(s => `
    <div class="stat" data-tone="${s.tone}">
      <div class="stat-label">${s.label}</div>
      <div class="stat-value">${money(s.value)}</div>
      <div class="stat-foot">${s.foot}</div>
    </div>`).join('')

  const abox = state.summary?.ontology
  if (!abox) {
    $('#aboxGrid').innerHTML = '<div class="empty">暂无数据</div>'
  } else {
    const cells = [
      { label: '三元组', value: money(abox.totalTriples) },
      { label: '账户实例', value: money(abox.accounts.total) },
      { label: '分录实例', value: money(abox.entries) },
      { label: '过账实例', value: money(abox.postings.total) },
      {
        label: '借贷流量',
        value: abox.postings.balanced ? '平衡' : '不平衡',
        tone: abox.postings.balanced ? 'good' : 'bad',
        foot: `${money(abox.postings.totalDebit)} / ${money(abox.postings.totalCredit)}`,
      },
    ]
    $('#aboxGrid').innerHTML = cells.map(c => `
      <div class="abox-cell ${c.tone ?? ''}">
        <span>${c.label}</span>
        <b>${c.value}</b>
        ${c.foot ? `<span>${c.foot}</span>` : ''}
      </div>`).join('')
  }

  $('#recentTable').innerHTML = entriesTableHtml(state.entries.slice(0, 8), { compact: true })
}

function entriesTableHtml(entries, opts = {}) {
  if (!entries || entries.length === 0) {
    return '<div class="empty">还没有分录。去「过账」记第一笔。</div>'
  }
  const head = `
    <thead><tr>
      <th>摘要</th><th>状态</th>
      <th class="num">借方</th><th class="num">贷方</th>
      <th class="num">行数</th>
      ${opts.compact ? '' : '<th>分录 ID</th>'}
    </tr></thead>`
  const body = entries.map(e => `
    <tr class="clickable" data-entry="${esc(e.id)}">
      <td class="desc">${esc(e.description)}</td>
      <td><span class="badge status-${esc(e.status)}">${STATUS_LABEL[e.status] ?? esc(e.status)}</span></td>
      <td class="num">${money(e.totalDebit)}</td>
      <td class="num">${money(e.totalCredit)}</td>
      <td class="num">${e.postingCount}</td>
      ${opts.compact ? '' : `<td class="mono">${esc(e.id)}</td>`}
    </tr>`).join('')
  return `<table class="grid">${head}<tbody>${body}</tbody></table>`
}

function renderEntries() {
  $('#entriesTable').innerHTML = entriesTableHtml(state.entries)
  $('#entriesCount').textContent = `${state.entries.length} 条`
}

function renderTrial() {
  const trial = state.trial
  if (!trial) {
    $('#trialTable').innerHTML = '<div class="empty">暂无数据</div>'
    $('#trialDetailTable').innerHTML = ''
    return
  }

  $('#trialHint').innerHTML = trial.balanced
    ? '<span class="badge status-POSTED">借贷平衡</span>'
    : '<span class="badge status-REJECTED">借贷不平</span>'

  const rows = trial.byCategory.map(c => `
    <tr>
      <td><span class="badge ${c.category}">${CATEGORY_LABEL[c.category] ?? c.category}</span></td>
      <td class="num">${money(c.debit)}</td>
      <td class="num">${money(c.credit)}</td>
    </tr>`).join('')

  $('#trialTable').innerHTML = `
    <table class="grid">
      <thead><tr><th>类别</th><th class="num">借方</th><th class="num">贷方</th></tr></thead>
      <tbody>${rows}
        <tr>
          <td><b>合计</b></td>
          <td class="num"><b>${money(trial.totalDebit)}</b></td>
          <td class="num"><b>${money(trial.totalCredit)}</b></td>
        </tr>
      </tbody>
    </table>`
  $('#trialTable').classList.add('trial-compact')

  if (state.trialDetail.length === 0) {
    $('#trialDetailTable').innerHTML = '<div class="empty">还没有账户</div>'
    return
  }

  $('#trialDetailTable').innerHTML = `
    <table class="grid">
      <thead><tr>
        <th>账户</th><th>类别</th><th>正常余额</th>
        <th class="num">余额</th><th class="num">signedBalance</th>
      </tr></thead>
      <tbody>${state.trialDetail.map(a => `
        <tr>
          <td class="desc">${esc(a.accountName)}</td>
          <td><span class="badge ${a.category}">${CATEGORY_LABEL[a.category] ?? a.category}</span></td>
          <td>${a.normalBalance === 'debit' ? '借方' : '贷方'}</td>
          <td class="num">${money(a.balance)}</td>
          <td class="num">${money(a.signedBalance)}</td>
        </tr>`).join('')}</tbody>
    </table>`
}

function renderAll() {
  renderSidebar()
  renderChips()
  renderOverview()
  renderEntries()
  renderTrial()
  syncAccountOptions()
}

/* ── 过账表单 ──────────────────────────────────────────── */

function accountOptionsHtml() {
  if (state.accounts.length === 0) {
    return '<option value="">（先新建账户）</option>'
  }
  return CATEGORY_ORDER.flatMap(category => {
    const rows = state.accounts.filter(a => a.category === category)
    if (rows.length === 0) return []
    return [`<optgroup label="${CATEGORY_LABEL[category]}">`,
      ...rows.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`),
      '</optgroup>']
  }).join('')
}

function addPostingRow(preset = {}) {
  const row = document.createElement('div')
  row.className = 'posting-row'
  row.innerHTML = `
    <select class="p-account">${accountOptionsHtml()}</select>
    <select class="p-direction">
      <option value="debit">借 debit</option>
      <option value="credit">贷 credit</option>
    </select>
    <input class="p-amount" type="number" min="1" step="1" placeholder="0" inputmode="numeric">
    <button type="button" class="row-del" title="删除这一行">×</button>`

  const [account, direction, amount] = [$('.p-account', row), $('.p-direction', row), $('.p-amount', row)]
  if (preset.account) account.value = preset.account
  if (preset.direction) direction.value = preset.direction
  if (preset.amount !== undefined) amount.value = preset.amount

  $('.row-del', row).addEventListener('click', () => {
    if ($$('#postingRows .posting-row').length <= 1) {
      amount.value = ''
      updateTotals()
      return
    }
    row.remove()
    updateTotals()
  })

  $('#postingRows').appendChild(row)
  updateTotals()
  return row
}

function resetPostingForm() {
  $('#entryDesc').value = ''
  $('#postingRows').innerHTML = ''
  addPostingRow({ direction: 'debit' })
  addPostingRow({ direction: 'credit' })
  hideApproval()
  updateTotals()
}

function syncAccountOptions() {
  const html = accountOptionsHtml()
  $$('#postingRows .p-account').forEach(select => {
    const value = select.value
    select.innerHTML = html
    if ([...select.options].some(o => o.value === value)) select.value = value
  })
}

function updateTotals() {
  let debit = 0
  let credit = 0
  $$('#postingRows .posting-row').forEach(row => {
    const amount = Number($('.p-amount', row).value) || 0
    const direction = $('.p-direction', row).value
    if (direction === 'debit') debit += amount
    else credit += amount
  })

  $('#sumDebit').textContent = money(debit)
  $('#sumCredit').textContent = money(credit)
  const diff = debit - credit
  $('#sumDiff').textContent = money(diff)

  const flag = $('#balanceFlag')
  if (debit === 0 && credit === 0) {
    flag.textContent = '等待输入'
    flag.className = 'total-flag'
  } else if (diff === 0) {
    flag.textContent = '借贷相等，可以过账'
    flag.className = 'total-flag good'
  } else {
    flag.textContent = `相差 ${money(Math.abs(diff))}`
    flag.className = 'total-flag bad'
  }
}

function showApproval(error) {
  state.pendingApproval = error
  $('#approvalMsg').textContent =
    `${error.message}（最大单笔 ${money(error.maxAmount)}，阈值 ${money(error.threshold)}）`
  $('#approvalBox').hidden = false
}

function hideApproval() {
  state.pendingApproval = null
  $('#approvalBox').hidden = true
}

function collectPostings() {
  return $$('#postingRows .posting-row')
    .map(row => ({
      account_id: $('.p-account', row).value,
      direction: $('.p-direction', row).value,
      amount: Number($('.p-amount', row).value),
    }))
    .filter(p => p.account_id && Number.isFinite(p.amount) && p.amount > 0)
}

async function submitEntry(approved) {
  const description = $('#entryDesc').value.trim()
  const postings = collectPostings()

  if (!description) return toast('请填写摘要', 'warn')
  if (postings.length < 2) return toast('至少需要两条有效分录行', 'warn')

  const button = $('#btnPost')
  button.disabled = true
  try {
    const result = await api('/api/entries', {
      method: 'POST',
      body: { description, postings, ...approved ? { approved: true } : {} },
    })
    toast(`已过账 ${result.id} · 借 ${money(result.totalDebit)} / 贷 ${money(result.totalCredit)}`, 'ok')
    resetPostingForm()
    await refresh()
  } catch (error) {
    if (error.code === 'FINANCE_APPROVAL_REQUIRED') {
      showApproval(error)
      toast('超过审批阈值，请确认后重试', 'warn')
      return
    }
    if (error.code === 'FINANCE_UNBALANCED_ENTRY') {
      toast('借贷不平，后端拒绝了这笔分录', 'err')
      return
    }
    toast(`${error.code ?? 'ERROR'} · ${error.message}`, 'err')
  } finally {
    button.disabled = false
  }
}

/* ── 分录详情 ──────────────────────────────────────────── */

async function openEntry(id) {
  try {
    const detail = await api(`/api/entries/${encodeURIComponent(id)}`)
    const entry = detail.entry
    $('#drawerBody').innerHTML = `
      <div class="detail-meta">
        <span class="badge status-${esc(entry.status)}">${STATUS_LABEL[entry.status] ?? esc(entry.status)}</span>
        <span class="badge dir-debit">借 ${money(entry.totalDebit)}</span>
        <span class="badge dir-credit">贷 ${money(entry.totalCredit)}</span>
      </div>
      <div class="detail-row"><span>分录 ID</span><b class="mono">${esc(entry.id)}</b></div>
      <div class="detail-row"><span>摘要</span><b>${esc(entry.description)}</b></div>
      <div class="detail-row"><span>过账行</span><b>${entry.postingCount}</b></div>
      <h4 class="drawer-sub">分录明细</h4>
      ${entry.postings.map(p => `
        <div class="posting-card">
          <div class="pc-main">
            <span class="pc-acc">${esc(p.accountName)}</span>
            <span class="pc-cat">${CATEGORY_LABEL[p.category] ?? p.category} · ${esc(p.accountId)}</span>
          </div>
          <div>
            <span class="badge dir-${p.direction}">${p.direction === 'debit' ? '借' : '贷'}</span>
            <span class="pc-amt">${money(p.amount)}</span>
          </div>
        </div>`).join('')}`
    $('#drawer').hidden = false
  } catch (error) {
    toast(`${error.code ?? 'ERROR'} · ${error.message}`, 'err')
  }
}

/* ── 通用 UI ───────────────────────────────────────────── */

let toastTimer = null
function toast(message, tone = '') {
  const el = $('#toast')
  el.textContent = message
  el.className = `toast ${tone}`
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el.hidden = true }, 4200)
}

function setLive(online, text) {
  const dot = $('#liveDot')
  dot.className = `live-dot ${online ? 'on' : 'off'}`
  $('#liveText').textContent = text ?? (online ? '已连接 · 本地 API' : '连接失败')
}

function switchTab(name, syncHash = true) {
  const known = ['overview', 'post', 'entries', 'trial']
  if (!known.includes(name)) name = 'overview'
  $$('#tabs .tab').forEach(tab => tab.classList.toggle('is-active', tab.dataset.tab === name))
  $$('.panel').forEach(panel => panel.classList.toggle('is-active', panel.dataset.panel === name))
  if (syncHash && location.hash.slice(1) !== name) {
    history.replaceState(null, '', `#${name}`)
  }
}

async function refresh() {
  const [summary, entries, trial, trialDetail] = await Promise.all([
    api('/api/summary'),
    api('/api/entries?limit=20'),
    api('/api/trial-balance'),
    api('/api/trial-balance/detail'),
  ])
  state.summary = summary
  state.ledger = summary.ledger ?? 'default'
  state.accounts = summary.accounts ?? []
  state.entries = entries.entries ?? []
  state.trial = trial
  state.trialDetail = trialDetail.accounts ?? []
  renderAll()
  setLive(true)
}

/* ── 事件绑定 ──────────────────────────────────────────── */

function bindEvents() {
  $('#tabs').addEventListener('click', event => {
    const tab = event.target.closest('.tab')
    if (tab) switchTab(tab.dataset.tab)
  })

  $$('[data-goto]').forEach(button => {
    button.addEventListener('click', () => switchTab(button.dataset.goto))
  })

  $('#postingRows').addEventListener('input', updateTotals)
  $('#postingRows').addEventListener('change', updateTotals)

  $('#btnAddRow').addEventListener('click', () => {
    const rows = $$('#postingRows .posting-row')
    const hasDebit = rows.some(r => $('.p-direction', r).value === 'debit')
    addPostingRow({ direction: hasDebit ? 'credit' : 'debit' })
  })

  $('#btnPost').addEventListener('click', () => void submitEntry(false))
  $('#btnApprove').addEventListener('click', () => void submitEntry(true))
  $('#btnReset').addEventListener('click', () => resetPostingForm())

  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      const active = $('.panel.is-active')?.dataset.panel
      if (active === 'post') {
        event.preventDefault()
        void submitEntry(false)
      }
    }
    if (event.key === 'Escape') {
      $('#modal').hidden = true
      $('#drawer').hidden = true
    }
  })

  $('#btnNewAccount').addEventListener('click', () => {
    $('#accountForm').reset()
    $('#modal').hidden = false
    $('#accName').focus()
  })
  $('#btnCloseModal').addEventListener('click', () => { $('#modal').hidden = true })
  $('#btnCancelModal').addEventListener('click', () => { $('#modal').hidden = true })
  $('#modal').addEventListener('click', event => {
    if (event.target === $('#modal')) $('#modal').hidden = true
  })

  $('#accountForm').addEventListener('submit', async event => {
    event.preventDefault()
    const name = $('#accName').value.trim()
    const category = $('#accCategory').value
    const opening = $('#accOpening').value
    if (!name) return toast('请填写账户名称', 'warn')
    try {
      const created = await api('/api/accounts', {
        method: 'POST',
        body: {
          name,
          category,
          ...opening !== '' ? { opening_balance: Number(opening) } : {},
        },
      })
      $('#modal').hidden = true
      toast(`已创建账户 ${created.account.name}`, 'ok')
      await refresh()
    } catch (error) {
      toast(`${error.code ?? 'ERROR'} · ${error.message}`, 'err')
    }
  })

  document.addEventListener('click', event => {
    const row = event.target.closest('[data-entry]')
    if (row) void openEntry(row.dataset.entry)
    if (event.target.closest('[data-close-drawer]')) $('#drawer').hidden = true
  })

  $('#btnFilter').addEventListener('click', () => void loadEntries())
  $('#fKeyword').addEventListener('keydown', event => {
    if (event.key === 'Enter') void loadEntries()
  })
}

async function loadEntries() {
  const params = new URLSearchParams()
  const keyword = $('#fKeyword').value.trim()
  const category = $('#fCategory').value
  const status = $('#fStatus').value
  const minAmount = $('#fMinAmount').value

  if (keyword) params.set('description', keyword)
  if (category) params.set('category', category)
  if (status) params.set('status', status)
  if (minAmount !== '') params.set('min_amount', minAmount)
  params.set('limit', '100')

  try {
    const result = await api(`/api/entries?${params.toString()}`)
    state.entries = result.entries ?? []
    renderEntries()
    setLive(true)
  } catch (error) {
    toast(`${error.code ?? 'ERROR'} · ${error.message}`, 'err')
  }
}

/* ── 启动 ──────────────────────────────────────────────── */

async function boot() {
  bindEvents()
  resetPostingForm()
  switchTab(location.hash.slice(1) || 'overview', false)
  window.addEventListener('hashchange', () => switchTab(location.hash.slice(1), false))
  try {
    await refresh()
  } catch (error) {
    setLive(false)
    toast(`启动失败：${error.message}`, 'err')
  }
}

void boot()
# harness-finance

**A DDD double-entry ledger built for agents. Natural-language bookkeeping for one-person companies, solopreneurs, and small teams.**

> 基于 Cordis 本体论与领域驱动设计（DDD）的财务系统。为 agent 设计，人用自然语言记账，子 agent 自动判断分录方向。个人财务只是试验场景，真正目标是建一个确定性的本体底座，让业务规则机器可验证。

## Why

Most accounting tools are built for accountants. This one is built for **agents**:

- OPC / solo first — you type "spent $42 on office supplies" and the agent books the right debits/credits
- Sub-agent judgment — the agent picks accounts, categories, and amounts; you only review exceptions
- Team-ready — when you outgrow solo, the same ledger works for a small team with approval thresholds
- Double-entry by default — every transaction balances; trial balance is a single tool call away
- Ontology-backed — OWL TBox defines business rules; the reasoner rejects inconsistent entries with an explain, not a guess
- Survives restarts — domain data lives in SQLite; the ABox is rebuilt from it on startup, so the ontology view never silently goes empty
- Cordis plugin — drops into any Cordis-based agent host as `ctx.finance`

## Run

Not published to npm yet. From a clone:

```bash
pnpm install

pnpm serve      # 打开 http://127.0.0.1:5178
pnpm seed       # 可选：灌一套演示账本（幂等）

pnpm dev        # 或只跑一遍终端 demo（不启动服务）
```

`pnpm serve` 启动真实 Cordis 宿主 + SQLite 账本 + 本地 HTTP 服务，浏览器里是一个四页签的记账台：概览、过账、分录、试算平衡。

`pnpm dev` boots a real Cordis host, installs the plugin (9 tools), then creates two accounts and posts a sample entry. `pnpm test` runs the full suite (53 tests).

The runtime is pinned to DeepSeek Harness `0.2.2-rc.5` (upstream `2e39e704`). `pnpm install` resolves the complete peer graph automatically; no manual peer patching. See `docs/dsh-runtime.md` for the exact package matrix.

## Web UI

![overview](docs/ui-overview.png)

UI 不是另一套实现：它调用宿主里那 9 个工具，因此审批阈值、借贷校验、本体一致性检查与 agent 完全相同。

- **概览** — 资产 / 负债 / 收入 / 费用、净头寸与利润、ABox 三元组与借贷流量、最近分录
- **过账** — 多行借贷实时合计，差额为 0 才可提交；超阈值弹人工确认，确认后带 `approved=true` 重试
- **分录** — 关键词 / 类别 / 状态 / 金额筛选，点击行看完整 postings
- **试算平衡** — 按类别汇总 + 按账户 `signedBalance` 明细

零构建、零前端依赖：`web/` 是原生 HTML/CSS/ESM，`server/http.ts` 用 `node:http`。接口与错误码映射见 [docs/web-ui.md](docs/web-ui.md)。

## Concepts

| Concept | What it means |
|---|---|
| Account | A ledger account (asset / liability / equity / income / expense). |
| Posting | One line of a journal entry: account + direction (debit/credit) + amount. |
| JournalEntry | A balanced set of postings. Must debit == credit before it posts. |
| Trial balance | Aggregated balances by category. `balanced=true` means the books are in order. |
| Approval threshold | Postings above `requireApprovalAbove` return `needsApproval=true` and wait for human confirmation. |
| Ontology TBox | Turtle axioms (account disjointness, etc.) enforced by the reasoner on every post. |
| ABox | Per-instance triples (accounts, entries, postings) synced to the N3 store; checked for consistency after each post; rebuilt from SQLite on startup. |
| ABox balanced | `aboxSummary().postings.balanced` — whether the ABox data layer projection is intact (debit flow == credit flow). |

## Agent tools

| Tool | Use case |
|---|---|
| `ledger_summary` | One-shot overview: ABox stats (incl. balanced flag), account counts, total debit/credit, per-account balances. Call this first for open-ended questions. |
| `create_account` | Add a new account (asset / liability / equity / income / expense). |
| `list_accounts` | See all accounts and their current balances. |
| `post_entry` | Post a balanced entry; over-threshold postings ask for human approval. |
| `trial_balance` | Check if the books balance, by category. |
| `trial_balance_detail` | Per-account signed balances ("how much cash do I have?"). |
| `list_entries` | Browse recent entries (newest first). |
| `search_entries` | Filter entries by keyword / account / category / status / min amount. |
| `get_entry` | Full detail of one entry, including all postings. |

## Error codes

These are **agent-facing** — each code tells the agent what to do next:

| Code | Meaning | Agent should |
|---|---|---|
| `FINANCE_UNKNOWN_ACCOUNT` | Account id not found | Call `create_account` first |
| `FINANCE_UNBALANCED_ENTRY` | Debits != credits | Recompute postings so they sum to zero |
| `FINANCE_INVALID_POSTING` | Amount <= 0 | Ask the user for the correct amount |
| `FINANCE_UNKNOWN_ENTRY` | Entry id not found | Call `list_entries` to find the right id |
| `FINANCE_APPROVAL_REQUIRED` | Largest posting exceeds threshold | Pause, ask the human, retry with `approved=true` |
| `FINANCE_LOCKED_LEDGER` | Ledger is closed / locked | Ask the user to reopen or create a new ledger |
| `FINANCE_ONTOLOGY_INCONSISTENT` | Entry violates OWL constraints | Read `explain`, do NOT retry blindly; figure out which account is wrong and ask the human |

## Status

Alpha. Currently shipping:

- Domain model: `Account` / `JournalEntry` / `Posting` with double-entry invariants
- `FinanceService` with 10 Remote methods: getLedger / createAccount / listAccounts / ledgerSummary / postEntry / trialBalance / trialBalanceDetail / listEntries / searchEntries / getEntry
- 9 Cordis tools exposed to agents, with approval-threshold guard and `ledger_summary` cold-start overview
- Ontology layer: TBox Turtle + N3 ABox store + lazy Konclude OWL reasoner + ABox summary (incl. balanced flag) / export-dot
- ABox rebuild on startup: `FinanceService` reconstructs the N3 instance store from SQLite repositories (accounts + entries + postings), so restarts do not zero out the ontology view
- SQLite persistence (better-sqlite3) with repository pattern; In-memory mode for dev/test
- Local web UI (`pnpm serve`) driving the same 9 tools: overview, posting, entries, trial balance
- Unit tests for domain invariants, repository CRUD, entry search, ABox↔domain sync consistency, ABox restart rebuild, and the HTTP API contract (53 tests)
- TBox/ABox CLI (`scripts/reason.ts`) with DOT export, sample ABox, `--dry-run` health-check, and reasoner-failure degradation

## Design notes

- [docs/abox-design.md](docs/abox-design.md) — ABox 设计
- [docs/reasoner-capabilities.md](docs/reasoner-capabilities.md) — reasoner 能力
- [docs/read-model-design.md](docs/read-model-design.md) — 读模型设计
- [docs/persistence-design.md](docs/persistence-design.md) — SQLite 持久化设计
- [docs/query-patterns.md](docs/query-patterns.md) — 查询模式
- [docs/ontology-visualization.md](docs/ontology-visualization.md) — 本体可视化路线
- [docs/fibo-integration-strategy.md](docs/fibo-integration-strategy.md) — FIBO 接入策略
- [docs/abox-domain-consistency.md](docs/abox-domain-consistency.md) — ABox 与 domain 层一致性契约
- [docs/web-ui.md](docs/web-ui.md) — Web UI 与 HTTP 接口

## License

All Rights Reserved. See [LICENSE](./LICENSE).

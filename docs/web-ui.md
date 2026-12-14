# Web UI

给人和 agent 用**同一套规则**的记账界面。UI 不直接碰 `FinanceService`，而是调用
Cordis 宿主里注册的那 9 个工具，因此审批阈值、借贷校验、本体一致性检查与 agent 完全一致。

## 运行

```bash
pnpm serve      # http://127.0.0.1:5178
pnpm seed       # 可选：灌一套演示账本（幂等，可重复执行）
```

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `5178` | 监听端口 |
| `BIND` | `127.0.0.1` | 监听地址；不要改成 `0.0.0.0`，界面无鉴权 |
| `DB_PATH` | `./harness-finance.db` | SQLite 账本文件 |
| `APPROVAL_ABOVE` | `10000` | 单笔超过该金额触发人工确认 |

## 结构

```
web/                 静态 SPA，无构建步骤
  index.html         四个页签：概览 / 过账 / 分录 / 试算平衡
  style.css          设计令牌 + 表格 + 表单 + 抽屉
  app.js             原生 ESM，状态与渲染
server/http.ts       node:http：REST API + 静态资源
scripts/serve.ts     启动宿主 + HTTP 服务
scripts/seed.ts      通过 HTTP API 灌演示数据
```

没有任何前端依赖：不需要 Vite，不需要 React，`pnpm install` 装的包和加 UI 之前完全一样。

## 数据流

```
浏览器 fetch
   → server/http.ts 路由
   → host.tools.get(name).execute(args)
   → FinanceService / OntologyService（真实实现）
   → SQLite + N3 Store
```

好处是 UI 不可能绕过业务规则：如果 agent 记账会被审批闸门拦住，人点按钮也一样被拦。

## 接口

| 方法 | 路径 | 对应工具 | 说明 |
|---|---|---|---|
| GET | `/api/health` | — | 账本名、已注册工具、进程运行时长 |
| GET | `/api/summary` | `ledger_summary` | ABox 统计 + 账户列表 + 余额 |
| GET | `/api/accounts` | `list_accounts` | 账户与余额 |
| POST | `/api/accounts` | `create_account` | `{ name, category, opening_balance? }` |
| GET | `/api/entries` | `search_entries` | `description` / `account_id` / `category` / `status` / `min_amount` / `limit` |
| POST | `/api/entries` | `post_entry` | `{ description, postings[], approved? }` |
| GET | `/api/entries/:id` | `get_entry` | 含全部 postings |
| GET | `/api/trial-balance` | `trial_balance` | 按类别 |
| GET | `/api/trial-balance/detail` | `trial_balance_detail` | 按账户，含 `signedBalance` |

## 错误映射

工具层返回的是 agent-facing 的 `{ isError, code, message, explain }`，HTTP 层只做状态码翻译：

| 工具结果 | HTTP | 前端行为 |
|---|---|---|
| 成功 | 200 / 201 | 渲染数据 |
| `FINANCE_APPROVAL_REQUIRED` | 409 | 显示确认条，点「确认并过账」后带 `approved:true` 重试 |
| `FINANCE_UNBALANCED_ENTRY` | 400 | 提示借贷不平 |
| `FINANCE_UNKNOWN_ACCOUNT` | 400 | 提示先建账户 |
| `FINANCE_UNKNOWN_ENTRY` | 404 | 提示分录不存在 |
| `FINANCE_ONTOLOGY_INCONSISTENT` | 400 | 把 `explain` 原样展示 |

审批流程刻意不做成"自动重试"：人必须看到金额和阈值，点一次确认，才能过账。

## 页面

![概览](ui-overview.png)

- **概览**：资产 / 负债 / 收入 / 费用四张卡，净头寸与利润；ABox 三元组、实例数、借贷流量是否平衡；最近 8 笔分录。

![过账](ui-post.png)

- **过账**：摘要 + 多行借贷，实时显示借方合计、贷方合计、差额；差额为 0 才能提交；超阈值弹确认。

![分录](ui-entries.png)

- **分录**：关键词 / 类别 / 状态 / 最小金额筛选；点任意行打开右侧抽屉看完整 postings。

![试算平衡](ui-trial.png)

- **试算平衡**：按类别汇总 + 按账户明细（`normalBalance`、`balance`、`signedBalance`）。

金额沿用后端的"最小单位"语义（如分），界面只做千分位格式化，不做元/分换算。

## 重置

```bash
# 停掉 serve 后
rm harness-finance.db          # Windows: Remove-Item harness-finance.db
pnpm serve && pnpm seed
```

`*.db` 已在 `.gitignore` 里，账本数据不会进仓库。
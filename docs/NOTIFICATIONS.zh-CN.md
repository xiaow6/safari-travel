# 邮件通知与发件箱

更新：2026-12-05（产品待办 E1；第 6 轮：审批超时提醒定时发送、变更/取消、资料不完整、代理审批的专用模板）

## 1. 工作方式

```
业务操作（审批、推进……）
  └─ db.tx 内追加审计记录
       └─ 提交前：本次新增的审计记录 → 映射规则（纯函数）→ 发件箱行
            └─ 与业务变更在同一次提交里写入（JSON 文件或同一个 Postgres 事务）
后台循环（进程内，每 2 秒）
  ├─ 每 60 秒一次：审批超时检查（lib/org 的 sendOverdueReminders，在 db.tx 内）→ 审计 + 发件箱行
  └─ 认领到期的待发项 → 发送（SMTP 或仅记录）→ 记录结果 / 退避重试 / 标记失败
```

- **审批超时提醒**：组织设置了审批时限（管理接口 `/api/admin/approval-sla`，按工作时间计）且开启提醒时，
  每个等人审批的关口超过到期时间后，审批人收到**一封**提醒（同一关口、同一轮、同一审批人只发一次）；
  不会自动批准、拒绝或升级。提醒由发送循环自带的定时器触发（`lib/notify/worker.ts`，`REMINDER_INTERVAL_MS` = 60 秒），
  不依赖有人打开审批收件箱；打开 `GET /api/approvals-inbox` 时也会顺便检查一次，两条路径写的是同一条审计、同一个通知编号，不会重复。
  定时器和发送循环一样只在服务进程里启动一次（`lib/server/start-store.ts`），测试和脚本里不会自己运行。

- **不丢**：发件箱行和引起它的审计记录在同一次提交里写入；业务事务回滚时通知一起消失，提交成功就一定在库里。进程重启后，循环继续发送未完成的项。
- **不重**：通知编号是 `<审计记录编号>:<收件人用户编号>`，同一事件对同一收件人只有一条；一次事务内同一行程、同一类、同一收件人也只保留一条（取最后一条触发记录）。投递是“至少一次”：只有在邮件服务器已接收、但结果还没记下时进程崩溃，才会重发一次；重发的邮件带相同的 `Message-ID`（`<审计编号.用户编号@notify.safiri>`），收件系统可据此去重。
- 业务代码（`lib/pipeline/`）里没有任何发信调用；通知完全由审计日志驱动。映射规则在 `lib/notify/rules.ts`，模板在 `lib/notify/render.ts`，都是纯函数。

## 2. 审计动作 → 通知

| 类型 | 触发的审计动作 | 条件 | 收件人 |
| --- | --- | --- | --- |
| 待审批 `approval-request` | `pipeline:start:booking`、`stage:plan:confirm`、`stage:approve:approve`、`approval:self-service:escalated`、`pipeline:reroute:reapproval`、`stage:pay:reroute-reapproval`、`admin:approval:reassign` | 事务结束时行程处于 `approve` 或 `finance-approve` 阶段且未取消 | 该阶段在 `approvalWorkflow` 里登记的审批人（转派后为新审批人） |
| 审批结果 `approval-result` | `approval:(approve\|approve-with-note\|decline):(manager\|dept-head\|cfo)` | 拒绝总是发；批准只在不再需要其他人审批时发（双人审批的第一步不发）；审批人就是所有者本人时不发 | 行程所有者 |
| 预订确认 `booking-confirmed` | `stage:pay:settled` | 行程状态为 `booked` | 所有者（含金额）和每位同行人（不含金额） |
| 需要处理 `action-needed` | `ai:stage:soft-fail:<阶段>`、`pipeline:reroute:reapproval`、`stage:pay:reroute-reapproval`、`payment:failed` | — | 行程所有者 |
| 审批超时 `approval-overdue` | `approval:sla:overdue`（载荷 `stage, round, approverId, dueAt, workingHoursWaited`） | — | 载荷里的审批人。标题 `Overdue approval: …`，正文写明应在何时（南非时间）前处理、已等待几个工作小时，并说明不会自动处理 |
| 变更/取消待审批 `change-request` | `trip:change:requested` | 事务结束时行程在审批关口、且有待处理的变更申请 | 该关口的审批人（代替普通的 `approval-request`）。正文：申请类型、理由、新日期、当前与拟定金额、模拟补收或退款金额 |
| 变更/取消结果 `change-result` | `trip:change:completed`、`trip:change:declined` | 审批人就是所有者本人时不发 | 行程所有者（代替普通的 `approval-result`）。完成时标题带 `[Simulated]`，写明模拟补收/退款金额和参考号（`CHG-`/`RFD-`）；拒绝时说明什么都没有改动 |
| 资料不完整 `profile-incomplete` | `profile:incomplete`、`profile:incomplete-notice`、`profile:reminder`（动作名待资料功能确定，暂时都接受；没有这些审计时不发） | — | 资料的本人（主体用户或载荷 `userId`）。只列出缺少哪些项，从不包含任何受保护的值 |
| 代理审批 `delegation` | `approval:delegation:created/set/revoked/ended`、`admin:approval:delegate`、`admin:approval:delegate:revoke`（代理审批功能尚未合入，名称按预期接受） | — | 代理人一封；被代理人也一封，除非是他自己设置的。开始（含起止日期）或结束 |

带 `changeRequestId` 的审批决定不再产生普通的 `approval-result`，由 `change-result` 代替。
其他动作（`tool:*`、`ai:stage:done:*`、`booking:reserved`、`auth:*`、`admin:*` 等）不产生通知。收件人必须是同一组织、未停用、有邮箱的用户。只处理预订流程的行程，费用流程暂不发信。

典型数量：单人审批（场景 03，五人同行）共 7 封：审批人 1、所有者 2（结果 + 确认）、同行人 4（确认）。双人审批：部门负责人 1、CFO 1、所有者 2。自助预订：所有者 1（确认）。

## 3. 邮件内容

- 英文，纯文本加简单 HTML，两者内容一致。
- 要点：行程号、路线、日期、申请人、人数、目的；审批人和所有者能看到金额，同行人看不到任何金额。
- 预订确认的标题以 `[Simulated]` 开头，正文第一段说明这是模拟预订（没有真实出票、订房或扣款），参考号标注 “simulated”。
- 直达链接 `<SAFIRI_PUBLIC_URL>/#trip/<行程号>`；未配置 `SAFIRI_PUBLIC_URL` 时不放任何链接，只提示去 Safiri 按行程号查找。
- 邮件里没有一键批准链接，审批必须登录后在页面里完成。不包含证件号码、出生日期等资料，也不含任何令牌。
- 内容在入队时生成并保存在发件箱里；之后再改行程不会改变已排队的邮件。

## 4. 投递与配置

| 变量 | 说明 |
| --- | --- |
| `SMTP_URL` | `smtp://user@host:587`（默认要求 STARTTLS）或 `smtps://user@host:465`。未设置 → “仅记录”：不发任何网络请求，日志里只记录通知编号、打码后的收件人和标题。 |
| `SMTP_PASSWORD` | SMTP 密码（推荐放这里而不是 URL 里；两处都给会报错）。 |
| `SMTP_FROM` | 设置 `SMTP_URL` 时必填，如 `Safiri <noreply@example.com>`。 |
| `SMTP_TLS` | `required`（默认）或 `none`（只用于本机开发邮箱，如 Mailpit）。 |
| `SAFIRI_NOTIFY_ALLOWLIST` | 逗号分隔的地址或 `@域名`；设置后只发给名单内地址，其余标为“已抑制”（`suppressed`），用于预发布环境。 |
| `SAFIRI_NOTIFY_MAX_ATTEMPTS` | 1–20，默认 8。 |
| `SAFIRI_PUBLIC_URL` | 邮件链接的站点地址，`http(s)://` 绝对地址，不带查询串和凭据。 |

- 所有变量在服务启动时严格校验，配置错误则拒绝启动；错误信息和日志不包含 SMTP 密码或连接串。
- 演示模式（`SAFIRI_AI_MODE=demo`）下只要没有显式设置 `SMTP_URL`，就是“仅记录”。注意 `npm run demo` 会读取 `.env.local`，那里写了 `SMTP_URL` 就会真发。
- 重试：失败后等待 30 秒、60 秒、2 分钟……每次翻倍，最长 1 小时；记录次数和最后一次错误；用完次数标为 `failed`。
- 发送在事务之外进行，慢的邮件服务器不会阻塞业务写入。
- 适配器：SMTP 使用 `nodemailer`（唯一新增的运行时依赖，无传递依赖，维护活跃，支持 STARTTLS、连接池和各类认证）；“仅记录”适配器不加载 nodemailer。

## 5. 可见性与操作

- `GET /api/admin/notifications?status=&page=&pageSize=`：仅管理员、仅本组织；返回各状态计数和列表（收件人、类型、状态、次数、最后错误、时间），不返回邮件正文。需要 `SAFIRI_AUTH_MODE=required`（与其他管理接口一致）。
- `POST /api/admin/notifications/{id}/retry`：把 `failed` 或 `suppressed` 的项重新排队（次数清零，记录手动重试次数），写一条审计 `admin:notification:retry`。被抑制的地址如果仍不在白名单里会再次被抑制。
- `GET /api/health` 增加 `notifications: { backlog, failed, suppressed, sent, oldestBacklogAt }`；`required` 模式下未登录时不返回这部分。

## 6. 本地联调（Mailpit）

```sh
SMTP_URL=smtp://mailpit:1025 SMTP_TLS=none SMTP_FROM="Safiri <noreply@safiri.local>" \
SAFIRI_PUBLIC_URL=http://127.0.0.1:3000 docker compose --profile mail up --build
# 收件箱：http://127.0.0.1:8025
```

不用 Docker 运行应用时，可以只起 Mailpit（`docker compose --profile mail up mailpit`），再用 `SMTP_URL=smtp://127.0.0.1:1025 SMTP_TLS=none` 启动 `npm run demo`。Postgres 版本见 `compose.yaml` 顶部说明。

## 7. 选择邮件服务商时需要知道的约束

- 需要标准 SMTP 提交（587 STARTTLS 或 465 TLS）和用户名密码（或 API 密钥作密码）。本版本不对接服务商专有的 HTTP API。
- 发件域名需要配置 SPF、DKIM、DMARC，否则审批邮件容易进垃圾箱；`SMTP_FROM` 必须是服务商验证过的地址或域名。
- 数据：邮件包含员工姓名、邮箱、行程目的地和日期、金额（只发给审批人和所有者）。服务商会存储邮件内容和日志，涉及 POPIA 跨境传输，优先选在南非或有明确数据处理协议的区域。
- 量级：每个行程约 2–8 封；没有营销邮件，不需要退订管理，但服务商可能要求事务邮件分类。
- 退信与投诉回调（bounce/complaint webhook）本版本未处理：被拒收的地址只会在重试用完后标为失败，需要人工在管理接口里查看。
- 预发布环境务必设置 `SAFIRI_NOTIFY_ALLOWLIST`，避免演示数据里的地址收到邮件。

## 8. 局限与后续

- 后台循环在应用进程内，单实例（与存储的单实例限制一致）。多实例时需要改为数据库行锁认领（`FOR UPDATE SKIP LOCKED`）。
- 只有 `db.tx` 内追加的审计记录会被映射；事务外追加的审计（目前只有种子）不产生通知。
- 映射或模板出错时不会阻塞业务事务：错误写入日志，该次通知缺失。
- 邮件语言固定为英文；没有用户级的通知偏好设置。
- 报价过期提醒仍属于 E2 后台任务（审批超时提醒已在第 6 轮完成，见第 1 节）。
- `lib/db/schema.ts` 的 `NotificationKind` 只列了最早的四类，新类型在发件箱里按字符串保存；管理界面的类型标签需要相应补上。

# Safiri AI 运维手册

更新：2026-12-05。本文把已有的部署、存储、备份、通知文档串成一条操作顺序；细节以各节链接的文档为准：
`docs/DEPLOY.zh-CN.md`（镜像、环境变量、HTTPS）、`docs/DATABASE.zh-CN.md`（Postgres、迁移、备份恢复）、
`docs/NOTIFICATIONS.zh-CN.md`（邮件）、`docs/INTEGRATIONS.zh-CN.md`（模拟与真实服务的边界）。

> 当前版本仍是试点形态：只能运行**一个**应用实例，业务交易全部是模拟的（第 9 节）。
> 不建议直接暴露到公网，见 `docs/DEPLOY.zh-CN.md` 第 7 节。

## 0. 一览

| 要做的事 | 命令（容器 / compose） | 不用容器 |
| --- | --- | --- |
| 迁移 Postgres 结构 | `docker compose --profile postgres run --rm migrate` | `npm run db:migrate` |
| 新建组织 | `node ops/create-org.mjs --name … --country ZA` | `npx tsx scripts/create-org.ts …` |
| 第一位管理员 | `node ops/create-admin.mjs --email … --org … --first-name … --last-name … --origin https://…` | `npx tsx scripts/create-admin.ts …` |
| 直接设置密码 | `node ops/set-password.mjs <email>`（需要 `-it`） | `npx tsx scripts/set-password.ts <email>` |
| 备份 | `docker compose --profile postgres --profile backup run --rm backup` | `npm run backup -- --out <目录>` |
| 恢复 | `… run --rm backup restore /backups/safiri-backup-<时间>` | `npm run restore -- <备份目录>` |
| 数据密钥轮换 | `docker compose --profile postgres --profile rotate run --rm reencrypt` | `npx tsx scripts/reencrypt-profiles.ts` |
| 示例试点数据（只用于演示库） | `docker compose --profile postgres --profile sample run --rm sample` | `npm run seed:sample` |

以上命令都要求**应用已停止**（同一份数据只能有一个进程；Postgres 由咨询锁强制，JSON 文件靠操作纪律）。
`ops/*.mjs` 在镜像里，是构建时由 `scripts/*.ts` 打包的独立文件。

## 1. 首次安装

1. **选存储。** JSON 文件（`SAFIRI_DATA_FILE`，默认镜像内 `/data/safiri.json`）适合单机试点；
   Postgres（`DATABASE_URL`）见 `docs/DATABASE.zh-CN.md`。两者不能同时设置。
   收据文件（照片、PDF）在 `SAFIRI_RECEIPT_FILE_DIR`（镜像内 `/receipts`），不在数据文件或数据库里：要给它一个持久卷。
2. **生成数据密钥**并存进密码管理器或平台密钥库（第 5 节）：
   ```sh
   openssl rand -base64 32
   ```
3. **构建镜像**：`docker build -t safiri-ai .`（或 `docker compose --profile postgres build`）。
4. **Postgres：迁移**，得到空库：`POSTGRES_PASSWORD=… docker compose --profile postgres run --rm migrate`。
   密码用 URL 安全的十六进制（`openssl rand -hex 16`），由 shell 环境传入，不写进任何文件。
5. **组织。** 空库第一次被打开时写入演示种子（演示组织 `ORG-stdbank` 和演示人员）。真实组织用 `create-org` 新建：
   ```sh
   docker compose --profile postgres run --rm app-postgres node ops/create-org.mjs \
     --name "Example (Pty) Ltd" --country ZA --cost-centre-code HQ --budget-zar 500000
   ```
   打印新组织的 ID（`ORG-…`），下一步要用。
6. **第一位管理员**（第 2 节）。
7. **以 required 登录模式启动**（镜像默认），并在前面放 HTTPS 反向代理（第 3 节）。
   第一次启动后确认 `GET /api/health` 为 200，登录后其中的 `auditChainOk` 为 true。
8. **组织配置**（管理员登录后，在管理页面或对应接口）：用户和角色、审批规则（`/api/admin/approval-policy`）、
   审批时限（`/api/admin/approval-sla`，工作时间小时数；开启后超时会给审批人发一封提醒）、
   酒店限价（`/api/admin/hotel-caps`）、出差补贴标准（`/api/admin/allowances`：按天补贴和里程费率，没有默认值，
   不配置就不能报补贴）、费用规则、限制目的地。
9. **邮件**（可选）：`SMTP_URL` / `SMTP_FROM` / `SMTP_PASSWORD`，预发布环境加 `SAFIRI_NOTIFY_ALLOWLIST`，
   见 `docs/NOTIFICATIONS.zh-CN.md`。未设置 `SMTP_URL` 时只记录、不发任何邮件。
10. **第一次备份**（第 4 节），并试一次恢复到另一个空实例。

## 2. 第一位管理员

种子里没有管理员，管理接口只在 required 模式下对管理员开放，所以第一位管理员在应用**停止时**用命令行创建：

```sh
docker compose stop app-postgres
docker compose --profile postgres run --rm app-postgres node ops/create-admin.mjs \
  --email admin@example.com --org ORG-… --first-name Ayanda --last-name Admin --origin https://travel.example.com
```

- 输出一次性的设置密码链接 `https://…/set-password#token=…`（72 小时、只能用一次），从私密渠道交给本人；
  不要把输出留在共享日志里。已有有效管理员时拒绝（退出码 2），确需补发加 `--force`（旧链接作废）。
- 或者直接设置密码（隐藏输入）：`docker compose … run --rm app-postgres node ops/set-password.mjs admin@example.com`。
- 每次执行都写审计记录（执行者 `SYSTEM`）。更多参数见 `docs/DEPLOY.zh-CN.md` 第 2 节。

## 3. HTTPS 反向代理

应用只讲 HTTP；TLS 在前置代理终止。生产构建的登录 Cookie 始终带 `Secure`，所以除 `localhost` 外必须经 HTTPS 访问。

- `SAFIRI_PUBLIC_URL=https://你的地址`：邮件里的链接和 Cookie 判断都用它。
- `SAFIRI_TRUSTED_PROXY_HOPS`：你运营的代理层数（只有一层反向代理时为 1；前面再有 CDN 为 2），决定登录限流取哪个客户端地址。
- 应用端口只绑定在代理能到达的地址上，不要让客户端绕过代理直连。
- compose 的 `https` profile 是一个本机可跑的样板（nginx + 本机生成的证书）：
  `sh ops/https/make-cert.sh && docker compose --profile https up --build -d proxy`。
  不要写成 `--profile https up`（会连带启动演示登录的 `app`）。细节和实测见 `docs/DEPLOY.zh-CN.md` 第 9 节。

## 4. 备份与恢复

一次备份 = 数据库（或数据文件）+ 收据文件目录 + 清单（`manifest.json`），三者是同一个时间点。**数据密钥不在备份里。**

```sh
# 备份（先停应用；运行中会被咨询锁拒绝；--online 可不停机，但收据文件可能与快照差几秒）
docker compose stop app-postgres
docker compose --profile postgres --profile backup run --rm backup
docker compose start app-postgres

# 恢复到新实例（空库：新卷 → migrate → restore → 启动）
export SAFIRI_DATA_KEY="$(cat /安全位置/safiri-data-key)"   # 与备份时相同的密钥
docker compose --profile postgres run --rm migrate
docker compose --profile postgres --profile backup run --rm backup restore /backups/safiri-backup-<时间>
docker compose --profile postgres up -d app-postgres
```

- 恢复后自动校验：审计 hash 链、各表行数、最后一个审计 hash、每个收据文件的 sha256；
  再用配置的密钥按密钥 id 各试读一个受保护的资料字段。读不出时打印
  `WARNING: … protected profile value(s) under data key id … cannot be read with the configured keys`：
  其他数据已恢复，但那些字段要等配置了正确的密钥（或放进 `SAFIRI_DATA_KEYS_PREVIOUS`）才能读出。
- 备份目录含个人数据和密码哈希（0700/0600），按数据库同等级别保管；**密钥和备份分开存放**，
  否则拿到备份的人也拿到了密钥。
- 目标库已有数据时拒绝恢复，除非 `--force`（会替换整个结构）。JSON 和 Postgres 之间不能交叉恢复。
- 示例数据不能就地删除（审计表只能追加）：要么一开始就放在单独的库里，要么在写入前备份、之后恢复。
- 详见 `docs/DATABASE.zh-CN.md` 第 7 节。

## 5. 数据密钥与轮换

`SAFIRI_DATA_KEY` 只加密出行人资料的受保护字段（证件号、出生日期、紧急联系人；AES-256-GCM，每个值绑定人员和字段）。

| 情况 | 结果 |
| --- | --- |
| required 模式未设置密钥 | 应用照常启动；保存这些字段时返回 503 `data_key_missing`，其余功能不受影响 |
| 密钥格式不对（不是 32 字节 base64/hex） | 读写这些字段时报错 `SAFIRI_DATA_KEY must be 32 random bytes …`，修正后重启 |
| 密钥丢失 | 这些字段永久无法解密（包括所有备份里的）；其他数据、审计、收据不受影响；只能请本人重新填写 |
| demo 登录模式且未设置密钥 | 使用公开的开发密钥（id `dev-not-secret`），切换到 required 后这些值不再可读 |

**轮换**（例如怀疑泄露，或定期更换）：

1. 生成新密钥（`openssl rand -base64 32`），存进密钥库；旧密钥先保留。
2. 停应用。
3. 以新密钥为 `SAFIRI_DATA_KEY`、旧密钥为 `SAFIRI_DATA_KEYS_PREVIOUS`（逗号分隔，可多把）运行：
   ```sh
   SAFIRI_DATA_KEY=<新> SAFIRI_DATA_KEYS_PREVIOUS=<旧> docker compose --profile postgres --profile rotate run --rm reencrypt
   # 不用容器：SAFIRI_DATA_KEY=<新> SAFIRI_DATA_KEYS_PREVIOUS=<旧> npx tsx scripts/reencrypt-profiles.ts
   ```
   输出 `Key <id>: N value(s) re-encrypted, M already current, K unreadable.`，只有数量，没有任何值。
   `K` 大于 0 时退出码 1，那些值保持原样：找到对应的旧密钥加进 `SAFIRI_DATA_KEYS_PREVIOUS` 再跑一次。
4. 用新密钥启动应用（`SAFIRI_DATA_KEYS_PREVIOUS` 暂时保留）。抽查一个人的资料能读出后，再删掉 `SAFIRI_DATA_KEYS_PREVIOUS`。
5. 轮换后立刻做一次备份。轮换**之前**的备份仍是旧密钥加密的：旧密钥要保留到这些备份过期为止。

每个被改写的人员会写一条审计 `profile:reencrypt`（只记密钥 id 和数量）。

## 6. 升级（含数据库迁移）

1. 读发布说明，确认是否带新的迁移（`db/migrations/NNNN_*.sql`，代码要求的版本是 `EXPECTED_SCHEMA_VERSION`）。
2. 备份（第 4 节），并确认数据密钥就在手边。
3. 停旧实例（单实例限制：不能新旧并存，不能滚动发布）。
4. 构建或拉取新镜像。
5. Postgres：`docker compose --profile postgres run --rm migrate`。每个迁移在自己的事务里执行；
   已执行过的迁移文件被改动、或库比代码新时，迁移器拒绝。JSON 文件没有迁移步骤。
6. 启动新实例，看日志里没有 `Refusing to start`，`/api/health` 为 200、`auditChainOk` 为 true。
7. 回退：停新实例，用升级前的备份恢复到空库，再启动旧镜像。**不要**用旧代码直接打开已迁移的库（会被拒绝启动）。

## 7. 应用拒绝启动时查什么

启动失败时日志打印 `[safiri] Refusing to start: <原因>` 后退出。不会打印连接串或密码。

| 日志 | 原因 | 处理 |
| --- | --- | --- |
| `Another Safiri process already holds this database (advisory lock taken)…` | 另一个应用实例、导入、迁移、备份或脚本正连着同一个库 | 找到并停掉它（`docker compose ps`，或在库里查 `pg_locks` 的 advisory 锁）；进程退出或连接断开后锁自动释放 |
| `The database has no Safiri schema. Run "npm run db:migrate" …` | 空库，还没迁移 | 运行 migrate |
| `Database schema version is X, this code needs Y. Back up the database, then run "npm run db:migrate"…` | 代码比库新 | 备份 → migrate |
| `Database schema version is X, newer than this code (Y)…` | 用旧代码打开了新库 | 部署匹配的新代码；或用旧备份恢复到空库 |
| `DBState collections without a table: …` | 代码加了集合但没有对应迁移（开发错误） | 不要上线这个版本 |
| `Both DATABASE_URL and SAFIRI_DATA_FILE are set…` | 两种存储都配置了 | compose 的 Postgres 服务里 `SAFIRI_DATA_FILE: ""`；不用容器时删掉其中一个 |
| SMTP / `SAFIRI_PUBLIC_URL` / `SAFIRI_NOTIFY_*` 校验错误 | 邮件配置不合法（启动时严格校验） | 按 `docs/NOTIFICATIONS.zh-CN.md` 第 4 节修正 |
| 数据库连接失败（已抹去连接串和密码的驱动错误） | 地址、密码、网络或 TLS | 检查 `DATABASE_URL`（不要贴到工单里）、`sslmode` |

**缺少数据密钥不会让应用拒绝启动**：应用照常运行，只有保存受保护资料字段时返回 503 `data_key_missing`；
已有的密文在没有对应密钥时显示为“无法读取”。检查环境里是否传入了 `SAFIRI_DATA_KEY`
（compose 只从启动它的 shell 透传，`docker compose config` 能看到是否为空，但会打印出值，不要在共享屏幕上运行）。

JSON 文件模式下数据文件无法解析、或目录不可写时，第一个请求报错；检查卷的属主（uid 1000）和权限。

## 8. 日常检查

- `GET /api/health`：`auditChainOk`、`persistence.kind`、`notifications`（积压、失败、被抑制、最早积压时间）。required 模式下要登录才返回这些。
- 管理员的通知列表（`/api/admin/notifications`）：失败的邮件可手动重试。
- 审批收件箱（`GET /api/approvals-inbox`）：每个待审批关口的到期时间和是否超时。
- 报表（`GET /api/reports/summary?from=YYYY-MM&to=YYYY-MM`，CSV 加 `&format=csv`）：花费按实际付款和退款的结算月统计（毛额、退款、净额），
  变更与取消、出差补贴（单独一类，无 VAT）、审批按时率（到期时间取自超时提醒或按当时有效的审批时限重算）。所有数字都基于模拟交易。
- 定期备份并实际恢复演练一次。

## 9. 仍是模拟的部分

以下能力在本版本中**没有接入真实服务**，界面、邮件和报表都标注为 simulated：

- **航班、酒店搜索与报价**：本地确定性库存（`lib/providers/demo/inventory.ts`）。
- **预订、出票、订房与取消**：本地状态和模拟参考号（`lib/providers/demo/reservation.ts`）；变更改期按同一供应商在本地库存重新查价。
- **支付、补收和退款**：本地模拟付款记录（`lib/providers/demo/payment.ts`）。卡号只存后四位，没有任何扣款；
  变更补收（`CHG-`）和取消退款（`RFD-`）同样是模拟的。
- **VAT 申报、总账过账、财务系统**：本地核对和演示凭证，不向 SARS 或任何会计系统提交。
- **证件识别（OCR）**：演示模式返回固定、明确标记的数据。
- **模型（GLM）**：默认关闭；只有显式 `SAFIRI_AI_MODE=live` 才调用，且即便开启也不会启用上面任何一项真实交易。
- **报表数字**：全部来自上述模拟交易（响应里 `dataBasis` / `simulated: true`）。
- **出差补贴标准**：由组织管理员录入，系统不内置 SARS 规定的费率；补贴行不含 VAT。
- **外部日历、消息、行程单推送**：没有；只有邮件通知（配置了 SMTP 时是真实发送）。
- **代理审批、资料不完整提醒**：通知模板已就绪，功能本身尚未合入。

真实的部分：登录与会话、角色权限、审批流程与审计链、数据存储与备份恢复、受保护资料字段的加密、
配置了 SMTP 时的邮件投递（含审批超时提醒）。

# 数据存储：JSON 文件与 Postgres

更新：2026-12-03

## 1. 总体结构

应用的读写方式没有变：所有代码同步读取内存里的 `db.state`（一组数组），写操作放在 `db.tx()` 里，由进程内互斥锁串行执行。变化在于“持久化到哪里”成了可替换的后端（`lib/db/backend.ts`）：

| 后端 | 选择方式 | 一次 `db.tx` 写入什么 |
| --- | --- | --- |
| 内存 | `SAFIRI_DATA_FILE=:memory:`；测试运行器默认 | 不写 |
| JSON 文件 | `SAFIRI_DATA_FILE=<路径>`，未配置时 `.local/safiri-demo.json` | 整份状态原子重写（临时文件 + rename） |
| Postgres | `DATABASE_URL=postgres://…` | 只写新增、修改、删除的行，加上变化了的 ID 序列，在同一个数据库事务里提交 |

`DATABASE_URL` 与 `SAFIRI_DATA_FILE` 同时设置是配置错误，应用拒绝启动，不做猜测。`DATABASE_URL` 必须是带主机和库名的 `postgres://` 或 `postgresql://` URL；错误信息、日志和健康检查都不包含连接串或密码。

`db.state`、`db.tx`、`appendAudit`、`verifyAuditChain`、`newId` 的签名和语义不变。事务失败（业务函数抛错，或者持久化失败）时，内存回滚到事务开始前，与原来 JSON 后端一致。

## 2. Postgres 表结构

迁移文件在 `db/migrations/`，当前结构版本 3（`0003_notification_outbox.sql` 新增邮件发件箱 `notification_outbox`，见 `docs/NOTIFICATIONS.zh-CN.md`）。版本 2：`0001_init.sql` 建立基础结构和 15 个集合，`0002_password_setup_tokens.sql` 新增 `password_setup_tokens`（只有一行 `safiri_create_collection`，后端代码未改）。

**集合表**：`DBState` 的每个集合一张表，按行存储：

| 列 | 说明 |
| --- | --- |
| `id text primary key` | 行的主键值。多数集合取记录的 `id` 字段；`collection_sessions` 取 `token`，`user_credentials` 取 `userId` |
| `pos double precision` | 行在内存数组里的位置，加载时按它排序，保证顺序不变 |
| `doc json` | 整条记录 |
| `org_id text` | 由 `doc->>'orgId'` 生成的列，带索引，便于以后按租户查询 |
| `created_at` / `updated_at` | 行的写入时间 |

集合与表的对应关系、主键字段登记在 `safiri_collections`。后端启动时读取这张表，代码里没有表名清单。

**为什么 `doc` 用 `json` 而不是 `jsonb`**：`jsonb` 会重排对象键顺序。审计日志的哈希是对记录 JSON 序列化文本计算的，键顺序一变，重启后的 `verifyAuditChain()` 就会失败。`json` 原样保存文本，读回来的记录与写入时逐字节相同（契约测试会检查这一点）。`json` 仍支持 `->`、`->>` 查询和表达式索引；以后需要 GIN 索引时，可以用一条迁移加一个 `jsonb` 生成列（`doc_b jsonb generated always as (doc::jsonb) stored`），不影响后端代码。

**元数据表 `safiri_meta`**：`next_id`（`newId()` 的序列）和 `schema_version`（结构版本）。

**迁移历史 `safiri_schema_migrations`**：已执行迁移的版本、名称、SHA-256 校验和与执行时间。

**审计日志只追加**：`audit_log` 上有触发器，任何 `UPDATE`、`DELETE`（逐行）和 `TRUNCATE`（语句级）都会报错 `audit_log is append-only`。这对应用和直接连库的人同样生效。应用如果在事务里改了一条已有审计记录，提交会被数据库拒绝，内存随之回滚。

## 3. 一次事务写什么

Postgres 后端记住自己上次持久化的每一行（序列化文本和位置）。每次 `db.tx` 成功执行后：

1. 逐个集合把当前数组和上次持久化的内容比对：新键 → 插入，文本变化 → 更新，消失的键 → 删除。
2. 位置：保持原有顺序的行不动；新行取前后邻居之间的位置（数组头部插入取更小的值，尾部追加取更大的值）。只有整体重排（例如原地 `sort`）或两个位置之间再也插不进新值时，才会重新编号该集合的所有行。
3. `next_id` 变了才写。
4. 以上全部在一个 `BEGIN … COMMIT` 里完成；没有任何变化时不访问数据库。
5. 提交成功后才更新“已持久化”的记录；提交失败时它保持原样，与回滚后的内存一致。

比对针对的是“当前状态 vs 上次持久化”，而不是“事务前 vs 事务后”，所以在 `db.tx` 之外改动 `db.state` 的代码（例如种子），在下一次事务或 `db.flush()` 时也会被写入，与 JSON 后端整份重写的效果一致。

**实测写入量**（真实 Postgres 17，种子 1,758 个用户）：引导演示场景 03 从发起到完成共 3 次事务，合计写入 `trips` 1 行插入 + 2 行更新、`audit_log` 22 行插入、`safiri_meta` 2 行更新；用户、成本中心等其他表零写入。审批这类典型事务写入 1 行行程 + 若干审计行 + 1 行序列。

**代价**：每次事务提交时要对全部行做一次 `JSON.stringify` 来比对（原来的 JSON 后端也要序列化全部状态，`db.tx` 本身也会 `structuredClone` 全部状态），按现在的数据量是毫秒级。数据量大很多以后，需要在写入点显式标记变更，或改成按需查询（见第 8 节）。

## 4. 启动

JSON 与内存模式保持原样：第一个请求时同步恢复，空库写种子。

Postgres 加载是异步的，所以在服务启动时完成：`instrumentation.ts` 的 `register()` 在服务器开始处理请求前执行 `bootStore()`：

1. 连接数据库（一个连接，供整个进程使用）。
2. 获取会话级咨询锁 `pg_try_advisory_lock(4207117151937621001)`。拿不到说明已有另一个实例（或导入、迁移）在用这个库，拒绝启动。
3. 检查 `schema_version` 是否等于代码要求的 `EXPECTED_SCHEMA_VERSION`（`lib/db/postgres/constants.ts`），并检查 `DBState` 的每个集合都有登记的表、库里没有代码不认识的集合。不符就拒绝启动并说明该做什么，**从不自动迁移**。
4. 读取全部行，恢复 `db.state` 和 `nextId`。
5. 所有集合都为空时写入演示种子（与原来一致），一次事务提交。

任何一步失败，进程打印 `[safiri] Refusing to start: …` 后退出。脚本（`create-admin`、`set-password`）调用 `await bootStore()` 走同一流程，结束时 `shutdownStore()` 释放连接和锁；应用运行时执行脚本会被咨询锁拒绝，所以先停应用（`create-admin` 已在真实 Postgres 上验证，见 `docs/DEPLOY.zh-CN.md` 第 2 节）。

不用容器启动时用 `npm run build && npm start`（standalone 服务，见 `docs/DEPLOY.zh-CN.md` 第 1 节）。设置了 `DATABASE_URL` 时启动器不会再补默认的 JSON 文件路径。

运行中连接断开时：之后所有写事务失败（内存回滚），读取继续用内存数据；需要重启应用重新加载。之所以不自动重连，是因为断线时刚发出的 `COMMIT` 结果未知，重启从数据库重新加载是唯一可靠的状态。

## 5. 迁移

```sh
DATABASE_URL=postgres://… npm run db:migrate
```

- 文件名 `NNNN_名称.sql`，从 0001 起连续编号。每个待执行迁移在自己的事务里执行，同时写入迁移历史和 `schema_version`。
- 已执行的迁移文件不得修改：执行器比对 SHA-256，不一致就拒绝。要改结构就加新迁移。
- 库里有代码没有的迁移（库比代码新）时拒绝。
- 执行器也要拿同一把咨询锁：应用在运行时不能迁移，先停应用。
- 生产库迁移前先备份（第 7 节）。

**新增一个集合**（例如给 `DBState` 加 `invoices`）：

1. 在 `lib/db/store.ts` 的 `DBState` 和 `empty()` 里加字段（原有做法）。
2. 加迁移 `db/migrations/0002_invoices.sql`：
   ```sql
   select safiri_create_collection('invoices', 'invoices');            -- 主键字段默认 id
   -- 主键不是 id 时：select safiri_create_collection('xxx', 'xxx', 'token');
   ```
3. 把 `EXPECTED_SCHEMA_VERSION` 改为 2（单元测试会检查它等于最新迁移编号）。

后端代码不用改。漏了迁移时应用会拒绝启动，并指出缺表的集合。

## 6. 从 JSON 数据文件导入

```sh
DATABASE_URL=postgres://… npm run db:migrate
DATABASE_URL=postgres://… npm run db:import -- .local/safiri-demo.json
```

- 先停应用（导入要拿咨询锁）。
- 只导入到刚迁移过的空库；任何集合表里有数据就拒绝，什么也不写。
- 导入前校验源文件的审计链，断了就拒绝。
- 全部数据在一个事务里写入，然后像重启一样重新读出并校验：每个集合逐字节相同且顺序一致、审计链完整、`next_id` 等于源文件的序列且大于所有已有数字 ID。
- 实测：本机演示数据文件 2,122 行（1,758 用户、248 条审计）导入约 0.5 秒。

导入后校验失败（理论上不应发生）时库已写入，按提示删除并重建库后重试；由于审计表禁止删除，不要尝试在原库里清理。

## 7. 备份与恢复

数据库（或 JSON 数据文件）和收据文件目录必须**成对**备份、成对恢复：收据的照片和 PDF 存放在
`SAFIRI_RECEIPT_FILE_DIR`（镜像内 `/receipts`，compose 里是卷 `safiri-pg-receipts`；不用容器时默认项目下
`.local/receipt-files`），数据库里的收据记录只保存文件键、类型、大小和 sha256。只恢复数据库时记录还在但下载返回 404；
只恢复文件时多出的文件不会被引用。`scripts/backup.ts` 把两者一起处理。

```sh
# 不用容器（npm start）：需要 PostgreSQL 17 客户端（pg_dump / pg_restore）在 PATH 上
npm run backup -- --out /srv/backups          # 写出 /srv/backups/safiri-backup-<UTC 时间>/
npm run restore -- /srv/backups/safiri-backup-20261205T101500Z

# compose（Postgres profile）：镜像已带 postgresql17-client 和 ops/backup.mjs
mkdir -p backups                               # Linux 上需对 uid 1000 可写：sudo chown 1000 backups
docker compose stop app-postgres
docker compose --profile postgres --profile backup run --rm backup
docker compose start app-postgres
# 恢复（空库：例如新建卷后先运行 migrate；再恢复；再启动应用）
docker compose --profile postgres --profile backup run --rm backup restore /backups/safiri-backup-<时间>
```

备份目录（权限 0700，内含个人数据和密码哈希，请按数据库同等级别保管）：

| 文件 | 内容 |
| --- | --- |
| `manifest.json` | 存储类型、结构版本、各表行数、审计链最后一个 hash、每个收据文件的大小和 sha256、备份时就缺失的文件、受保护资料字段按密钥 id 的数量 |
| `database.dump` | Postgres：`pg_dump --format=custom --no-owner --no-privileges` |
| `data.json` | JSON 文件模式：数据文件原样（原子写入，一次读取就是一个完整版本） |
| `receipts/` | 收据文件，目录结构与 `SAFIRI_RECEIPT_FILE_DIR` 相同，文件 0600 |

**咨询锁规则。** 应用运行时持有存储锁（`STORE_LOCK_KEY`）。备份先取同一把锁：取不到说明应用（或导入、迁移、另一个备份）
正在运行，备份拒绝执行；拿到锁后导出数据库并复制收据文件，期间没有任何写入，两者是同一个时间点。
`--online` 跳过取锁：`pg_dump` 仍是一致快照，但收据文件在导出之后复制，中间新增或删除的文件可能对不上
（清单会列出备份时被引用却不存在的文件）。恢复总是取锁（先停应用），目标库已有数据时拒绝，除非 `--force`；
恢复用 `pg_restore --clean --if-exists --single-transaction`，按 dump 重建结构（`DROP TABLE` 不受审计表禁止删改的触发器影响）。
收据目录非空时同样拒绝，`--force` 时已有文件保留、同名文件被替换。

**恢复后自动校验**：按应用的方式打开存储（检查结构版本、取锁、加载全部行），然后确认审计 hash 链完整、
各表行数和最后一个审计 hash 与清单一致、每个被引用的收据文件都能读出且 sha256 与记录一致。任何一项不符即报错退出。
恢复前还会先校验备份里每个收据文件的 sha256，损坏的备份不会改动任何东西。

**数据密钥。** 出行人资料的受保护字段（证件号、出生日期、紧急联系人）在库里是用 `SAFIRI_DATA_KEY` 加密的密文。
备份只含密文，既不需要也不包含密钥；没有密钥，这些字段从备份里读不出来。**密钥必须另外保管**（密码管理器或密钥库，
不放在备份旁边），恢复到新实例时配置同一把密钥（轮换过的话，把备份当时的密钥放进 `SAFIRI_DATA_KEYS_PREVIOUS`）。
清单的 `protectedValues.byKeyId` 记录备份里有多少个受保护值、各用哪把密钥（密钥 id，不是密钥）；
恢复校验时用当前配置的密钥逐个密钥 id 试读一个值，读不出时打印 `WARNING … cannot be read with the configured keys`
（其他数据照常恢复、退出码 0），不打印任何值。compose 的 `backup` 服务从 shell 环境透传密钥，只供恢复时的这一检查使用。
`tests/backup.test.ts` 覆盖：用密钥 A 写入 → 备份（清单只有密钥 id，文件里没有密钥和明文）→ 在全新实例上用同一密钥恢复，
本人通过 `GET /api/profile` 读回出生日期；换一把密钥恢复则出现警告且字段读不出，把密钥 A 放进 `SAFIRI_DATA_KEYS_PREVIOUS` 后又能读出。

- `SAFIRI_PG_DUMP` / `SAFIRI_PG_RESTORE` 可以换成别的命令（按空格切分），例如宿主机没有客户端时用
  `docker exec -i -e PGPASSWORD -e PGUSER -e PGDATABASE <容器> pg_dump`（注意此时 `PGHOST`/`PGPORT` 也按容器内的地址传）。
- 连接信息以 `PG*` 环境变量传给子进程，不出现在命令行（`ps` 看不到密码）；错误信息里的连接串和密码会被抹掉。
- JSON 文件和 Postgres 之间不能直接交叉恢复：恢复到同类存储后，用 `db:import` 把 JSON 导入空的 Postgres。
- 托管服务的时间点恢复（PITR）同样适用，但收据目录要另外按同一时间点备份。

**实测（2026-12-05）**：

- JSON 文件：示例数据 → 备份 → 删除数据文件和收据目录 → 恢复 → 校验通过，数据文件和每个收据文件逐字节相同
  （`tests/backup.test.ts` 在临时目录里自动执行同一循环，并覆盖“目标已有数据拒绝”“备份被篡改拒绝且不改动”）。
- Postgres（compose，postgres:17-alpine + 本镜像的 `ops/backup.mjs`，pg_dump 17.12）：`app-postgres` 运行时备份被拒绝（咨询锁）；
  停应用后 `sample` 服务写入示例数据（3,234 行、1,206 条审计、19 个收据文件）→ 备份 → `docker compose down -v`
  删除数据库卷和收据卷 → 重新 `migrate` 得到空库 → 恢复，自动校验通过；启动 `app-postgres`，财务用户登录后下载一张收据，
  sha256 与备份清单一致；报表接口在恢复后的库上与同一种子写入 JSON 文件时的数字完全相同。

## 8. 单实例限制

**现在只能运行一个应用实例写同一个库**，启动时的咨询锁会强制这一点（第二个实例、`db:migrate`、`db:import` 都会被拒绝）。

原因：应用的读取都来自进程内存，`db.tx` 的串行化也只在进程内有效，Postgres 后端写入的“变更”是相对本进程上次持久化的内容计算的。两个实例会各自持有一份内存状态，互相看不到对方的写入；它们的写入会在数据库里互相覆盖（例如同一行程被两个实例各自推进），审计链会分叉（两个实例各自追加 `AUDIT-n`，主键冲突或哈希链断裂），`newId()` 序列也会重复。这些都不是数据库能事后修复的。

所以水平扩展、滚动发布时新旧实例并存、蓝绿部署双写，现阶段都不支持。发布时应先停旧实例（释放锁）再启动新实例；锁在进程退出或连接断开时由 Postgres 自动释放。

## 9. 走向多实例需要做什么

1. **读取改为查询**：把 `db.state.xxx.find(...)` 换成按需的异步查询（按 `org_id`、`id` 等列），这是一次全项目重构，也是多实例的前提。内存状态只能作为带失效机制的缓存。
2. **事务改为数据库事务**：`db.tx` 内的读改写放进 Postgres 事务，用行锁（`SELECT … FOR UPDATE`）或乐观并发（版本列 + 条件更新）代替进程内互斥锁；阶段推进已有的 `expectedStage` 检查可以落到 SQL 条件上。
3. **ID 序列**：`newId()` 改用 Postgres `sequence`（或 UUID），不再由进程内计数器分配。
4. **审计链**：多个写入者需要串行化追加：用一张单行“链头”表加行锁，或改为每个租户一条链；`AUDIT-n` 编号改由序列生成。
5. **结构**：常用字段从 `doc` 提升为真实列并加约束和外键；`doc` 可改为 `jsonb`（审计表保留原文本或单独存储被哈希的规范化文本）。
6. **会话与登录**：`authSessions` 已在库里，多实例下天然共享；还需要清理过期会话的定时任务。
7. **部署**：去掉启动时的单实例锁，换成只在迁移时使用的锁；迁移变为发布流水线中的独立步骤。

## 10. 配置与安全

- `DATABASE_URL` 只从环境变量读取，不写进仓库。需要 TLS 时在 URL 上加 `sslmode=require`（或更严格的 `verify-full`）。
- 应用账号只需要对本库各表的 `SELECT/INSERT/UPDATE/DELETE` 和 `pg_advisory_lock`；迁移用单独的、有 DDL 权限的账号更稳妥。
- 应用不打印连接串和密码：驱动错误会经过脱敏（去掉 URL 和密码）再输出。

## 11. 测试

`npm test` 中的 `tests/store-backends.test.ts` 不需要本机安装 Postgres：

- 同一套契约测试依次跑 JSON 文件后端、嵌入式 Postgres（PGlite，开发依赖）直接接口、以及真实 `pg` 驱动经 PGlite 的协议套接字（`@electric-sql/pglite-socket`）。覆盖：提交与回滚（业务失败和存储失败两种）、重启后恢复（逐字节一致）、ID 序列恢复、审计链校验、顺序保持（头部插入、过滤、原地排序）、并发 `db.tx` 串行化、完整种子。
- Postgres 专项：只写变更行（用 `xmin` 证明未变的行没有被重写）、审计表拒绝 `UPDATE`/`DELETE`/`TRUNCATE`、结构版本不符和缺表时拒绝启动、迁移幂等与校验和、空库写种子且重启不重写、导入与导入校验、配置校验与脱敏。
- 设置 `SAFIRI_TEST_DATABASE_URL` 时，同一套契约测试还会在真实 Postgres 上运行（在临时 schema 里，结束后删除），并测试两个会话之间的咨询锁互斥。PGlite 只有一个会话，咨询锁互斥只能在真实 Postgres 上测到。

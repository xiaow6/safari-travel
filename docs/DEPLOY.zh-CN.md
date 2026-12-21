# Safiri AI 部署说明（与平台无关的基础）

本文只覆盖“能构建、能启动、数据能保留”的基础：容器镜像、本地 compose 和 CI。
具体云平台、域名/证书、数据库、密钥管理都尚未决定，不在这里。

> **任何非本机部署都必须使用 `SAFIRI_AUTH_MODE=required`（镜像默认值）。**
> 即便如此，当前版本仍不建议直接暴露到公网，原因见第 7 节。

## 1. 构建与启动

```bash
docker build -t safiri-ai .
```

第一次部署按第 2 节的步骤先创建管理员。本机评审可直接用 `compose.yaml` 一键启动
（只绑定 127.0.0.1，并显式使用 `SAFIRI_AUTH_MODE=demo` 演示登录）：

```bash
docker compose up --build -d
```

不用容器时：

```bash
npm run build
npm start                                      # http://127.0.0.1:3000
npm start -- --port 3100 --hostname 0.0.0.0    # 监听所有网卡（必须配合 SAFIRI_AUTH_MODE=required）
```

`npm start`（`scripts/start.mjs`）运行 standalone 产物 `.next/standalone/server.js`，
不再是 `next start`（后者在 `output: "standalone"` 下会告警且不该用于生产）。启动器（与
`npm run demo` 共用 `scripts/standalone.mjs`）会：

- 每次启动前把 `.next/static`（以及存在时的 `public/`）复制到 standalone 目录，字体、样式和脚本才能被访问；
- 按 `next start` 的规则读取项目根目录的 `.env*` 文件（已在进程环境里的变量优先）；
- 把相对的 `SAFIRI_DATA_FILE` 解析到项目根目录；未设置时默认 `.local/safiri-demo.json`，
  但设置了 `DATABASE_URL` 时不再补默认文件（两者同时设置会被拒绝启动）；
- 端口取 `--port`、其次 `PORT`，默认 3000；地址只取 `--hostname`，默认 `127.0.0.1`。
  与 `next start` 不同，不读取 shell 里常见的 `HOSTNAME`（通常是机器名），监听所有网卡必须显式写出；
- 不修改 `SAFIRI_AI_MODE`、`SAFIRI_AUTH_MODE`：两者按环境变量（默认 demo）生效。

还没有 `npm run build` 的产物时，`npm start` 直接报错退出并提示先构建。
`npm run demo` 等于“`next build` + 以 `SAFIRI_AI_MODE=demo`、`127.0.0.1` 运行同一个 standalone 服务”。

- 镜像使用 Next.js 的 standalone 输出（`next.config.ts` 中 `output: "standalone"`），
  运行时只包含 `server.js`、追踪出的 `node_modules` 子集和 `.next/static`。
- 以镜像自带的非 root 用户 `node`（uid 1000）运行。
- 不包含 `.env*`、`.local/`、`tests/`、`docs/`（见 `.dockerignore`）。
- 构建过程不访问字体或样式 CDN：字体在 `app/fonts/` 与 `geist` 包内。
  构建阶段只需要访问 npm registry 和基础镜像仓库。
- 拉取基础镜像卡住并报 `error getting credentials … signal: terminated` 时，是本机 Docker 凭据助手
  （Docker Desktop 的 `credsStore`）挂起，而不是 Docker Hub 不可达；公共镜像不需要凭据，可临时用一个
  不含 `credsStore` 的 `DOCKER_CONFIG` 目录构建。2026-12-04 用这种方式完成了 `docker compose --profile postgres`
  构建，并跑通 app-postgres + Postgres 17 + Mailpit（场景 03 共 7 封邮件、报表接口、容器内 `ops/create-admin.mjs`、重启后数据与发件状态保留）。
- 请保留 `--init`（compose 中为 `init: true`），让 `docker stop` 的 SIGTERM 被正确转发和回收。
- 镜像在 `/app/ops/` 带有运维命令 `create-admin.mjs`、`set-password.mjs` 和 `backup.mjs`（备份/恢复，
  见 `docs/DATABASE.zh-CN.md` 第 7 节）：构建时用 esbuild 把 `scripts/*.ts` 打成独立的 ESM 文件，
  运行时不需要 `tsx`、TypeScript 源码或额外依赖。镜像另装了 `postgresql17-client`（`pg_dump`/`pg_restore`，约 10 MB）。

## 2. 首次部署：创建组织管理员 → 设置密码 → 以 required 模式启动

种子数据里没有任何 `admin` 用户，而管理接口只在 `required` 模式下对管理员开放，
所以第一位管理员必须在应用**停止时**由命令行创建。下面以卷 `safiri-data`、
对外地址 `https://travel.example.com` 为例。

1. **（首次）初始化数据并确认组织。** 数据文件不存在时，任何一条命令都会先写入种子数据。
   目前组织只来自种子数据，组织 ID 为 `ORG-stdbank`；还没有创建新组织的办法。

2. **应用保持停止**（首次部署本来就没启动；以后补管理员前先 `docker stop safiri`）。
   一个数据文件同一时间只能有一个进程。

3. **创建管理员并取得一次性设置密码链接：**

   ```bash
   docker run --rm -v safiri-data:/data -v safiri-receipts:/receipts safiri-ai node ops/create-admin.mjs --email admin@example.com --org ORG-stdbank --first-name Ayanda --last-name Admin --origin https://travel.example.com
   ```

   - 邮箱已存在：把这个人提升为管理员（组织取自该用户，`--org` 可省略，给了就必须一致）。
   - 邮箱不存在：新建管理员，需要 `--org`、`--first-name`、`--last-name`；
     可选 `--department`（默认 Administration）、`--cost-centre`（默认该组织的第一个成本中心）。
   - 组织已有有效管理员时拒绝执行（退出码 2），确需新增或找回时加 `--force`。
   - 命令不接收也不打印密码，只打印 `https://…/set-password#token=…`：72 小时内有效、只能用一次，
     再次执行会作废旧链接。令牌在 `#` 之后，不会进入服务器访问日志。
     请通过私密渠道交给管理员本人；命令输出不要留在共享的 CI 日志里。
   - 每次执行都写审计记录（`admin:bootstrap:create` / `promote` / `reissue`，执行者 `SYSTEM`），
     并撤销该用户已有的会话。

4. **以 required 模式启动**（镜像默认就是 `required`，这里写出来是为了明确）：

   ```bash
   docker run --init -d --name safiri -p 127.0.0.1:3000:3000 -v safiri-data:/data -v safiri-receipts:/receipts -e SAFIRI_AUTH_MODE=required safiri-ai
   ```

   在它前面放一个提供 HTTPS 的反向代理（见第 7 节）。

5. **打开设置密码链接**，设置密码后到 `/login` 登录，即可使用 `/api/admin/*` 管理其他用户
   （新建、改角色、停用、生成邀请链接、审批配置）。
   - 注意：截至本文写作时，`/set-password` 页面尚未合入（接口 `POST /api/auth/set-password` 已存在）。
     页面合入前，可在第 4 步之前改用命令直接设置密码（隐藏输入，需要 `-it`）：

     ```bash
     docker run --rm -it -v safiri-data:/data safiri-ai node ops/set-password.mjs admin@example.com
     ```

   - 生产模式下登录 Cookie 带 `Secure`：除 `localhost`/`127.0.0.1` 外，必须经 HTTPS 访问才能登录。
     应用不看请求本身的协议（TLS 在代理处终止时它看到的是 http）；`SAFIRI_PUBLIC_URL` 是运营方声明的对外地址，
     为 `https://` 时开发模式（`next dev`）下 Cookie 也带 `Secure`。

不用容器时等价的命令是 `npx tsx scripts/create-admin.ts …` 和 `npx tsx scripts/set-password.ts …`，
同样要先停掉 `npm run demo` / `npm start`。

使用 Postgres（`DATABASE_URL`，见 `docs/DATABASE.zh-CN.md`）时步骤相同：先 `npm run db:migrate`，
再在应用停止时运行 `create-admin`（同一个 `DATABASE_URL`，`SAFIRI_DATA_FILE` 不设或为空）。
空库会先写种子；应用运行中执行会因咨询锁被拒绝（“Another Safiri process already holds this
database”），退出码 1。容器内用 `docker compose --profile postgres run --rm app-postgres node ops/create-admin.mjs …`。
2026-12-04 已在真实 Postgres 17 上验证：新建、重复执行被拒（退出码 2）、`--force` 重发（旧链接作废）、
提升已有用户、组织不存在、应用占用时被锁拒绝、密码错误与未迁移的库给出不含连接串的提示；
esbuild 打包后的 `ops/create-admin.mjs` 同样可用；链接设置密码后能登录并调用接口。

## 3. 环境变量

| 变量 | 镜像默认值 | 说明 |
| --- | --- | --- |
| `SAFIRI_AUTH_MODE` | `required` | `required`：必须登录，管理接口可用。`demo`：演示角色切换、不校验身份，**只允许本机使用**。任何非本机部署都必须是 `required`。 |
| `SAFIRI_AI_MODE` | `demo` | `demo` 为脚本化离线演示；只有显式设为 `live` 才会调用模型。启用模型**不会**启用真实库存、预订、支付、报税、通知或总账。 |
| `SAFIRI_DATA_FILE` | `/data/safiri.json` | JSON 数据文件路径。`:memory:` 表示不落盘（重启即丢）。 |
| `SAFIRI_DEMO_DATE` | 未设置（应用内默认 `2026-09-15`） | 演示业务日历，严格校验 `YYYY-MM-DD`。 |
| `PORT` | `3000` | 监听端口。 |
| `HOSTNAME` | `0.0.0.0` | 监听地址（容器内需要 0.0.0.0）。不用容器时 `npm start` 不读它，用 `--hostname`，默认 `127.0.0.1`。 |
| `SAFIRI_RECEIPT_FILE_DIR` | `/receipts` | 收据文件（照片、PDF）目录，请挂卷；不在 JSON 文件或数据库里。不用容器时默认项目下 `.local/receipt-files`（`npm start` / `npm run demo` 把它固定解析到项目根目录，不会落进会被构建覆盖的 `.next/standalone`）。`SAFIRI_DATA_FILE=:memory:` 且未设置时只存内存。 |
| `SAFIRI_PUBLIC_URL` | 未设置 | 对外地址：邮件链接；`https://` 时开发模式下登录 Cookie 也带 `Secure`（生产构建始终带）。 |
| `SAFIRI_TRUSTED_PROXY_HOPS` | 未设置（=1） | 应用前面由你运营的代理层数（1–10）。登录的按客户端限流取 `X-Forwarded-For` 从右数第 N 个地址；反向代理前再有 CDN 时设 2。设得比实际多，客户端就能自己填写限流键；没有代理时客户端控制整个头，只有按账号限流仍然有效。非法值会让登录报错。 |
| `SAFIRI_DATA_KEY` | 未设置 | 出行人资料受保护字段（证件号、出生日期、紧急联系人）的 AES-256-GCM 密钥：32 字节随机数，base64 或 hex，生成：`openssl rand -base64 32`。`required` 模式下未设置时这些字段不能保存（接口返回 503 `data_key_missing`），其余功能不受影响。**不要**写进镜像、compose 文件或仓库，由运行平台的密钥机制注入（compose 只从启动它的 shell 环境透传）。 |
| `SAFIRI_DATA_KEYS_PREVIOUS` | 未设置 | 轮换用：旧密钥（逗号分隔），只用于解密。轮换完成（`reencrypt-profiles` 报告 0 个无法读取）后删除。 |
| `NODE_ENV` | `production` | 不要修改。 |
| `NEXT_TELEMETRY_DISABLED` | `1` | 关闭 Next 遥测。 |
| `ZHIPU_API_KEY` | 未设置 | 仅 `live` 模式需要。**不要**写进镜像或 compose 文件，由运行平台的密钥机制注入。 |
| `ZHIPU_BASE_URL` / `ZHIPU_MODEL` / `ZHIPU_VISION_MODEL` | 未设置 | 仅 `live` 模式可选。 |

`.env.local` 不会进入镜像；容器只读取运行时注入的环境变量。

### 数据密钥（`SAFIRI_DATA_KEY`）

- **生成**：`openssl rand -base64 32`，保存到密码管理器或平台密钥库；与备份分开存放（不要放在备份目录、备份盘或同一个对象存储桶里）。
- **作用范围**：只加密出行人资料的三个受保护字段。每个密文带密钥 id（密钥 SHA-256 的前 12 个十六进制字符），
  可以看出用的是哪把密钥而不暴露密钥。管理界面和 `/api/profile` 只显示是否已配置，不显示密钥。
- **密钥丢失**：这三个字段无法解密，也无法从备份恢复（备份里只有密文）；其余数据、审计链和收据都不受影响。
  恢复办法只有让本人重新填写。所以密钥本身也要有备份（另一处安全保管）。
- **轮换**：停应用 → 新密钥设为 `SAFIRI_DATA_KEY`，旧密钥放 `SAFIRI_DATA_KEYS_PREVIOUS` →
  `npx tsx scripts/reencrypt-profiles.ts`（compose Postgres：`docker compose --profile postgres --profile rotate run --rm reencrypt`）→
  输出 `0 unreadable` 后启动应用；确认无误后再删除 `SAFIRI_DATA_KEYS_PREVIOUS`。脚本只打印数量，不打印任何值；
  有无法读取的值时退出码为 1，这些值保持原样不会被删除。轮换前的备份仍然需要旧密钥才能读出这三个字段。
- **演示模式**（`SAFIRI_AUTH_MODE=demo`）未设置密钥时使用一把公开的开发密钥（id `dev-not-secret`）；
  切换到 `required` 后这些值会被拒绝读取，需要本人重新填写。

完整的操作手册（首次安装、HTTPS、备份恢复、升级、启动失败排查）见 `docs/OPERATIONS.zh-CN.md`。

## 4. 数据卷

镜像有两个需要持久化的目录：`/data`（JSON 数据文件；用 Postgres 时不需要）和 `/receipts`（收据文件）。
`compose.yaml` 给 `app` 挂 `safiri-data` + `safiri-receipts`，给 `app-postgres` 挂 `safiri-pg-receipts`。
空的命名卷第一次挂载时继承镜像里的属主 `node` 和权限 0700；用 bind mount 时宿主目录需要对 uid 1000 可写。
收据文件按服务器生成的 UUID 存放（`/receipts/<前两位>/<uuid>`，0600），数据文件或数据库里只记文件键：
备份和恢复时两者必须成对，否则会出现“记录在、文件丢”（下载返回 404）。

- 应用把全部业务数据（用户、行程、审批、审计链等）保存在 **一个 JSON 文件** 中，
  通过“写临时文件 + rename”原子替换，文件权限 0600。
- 镜像中 `/data` 归 `node` 用户所有，权限 0700；请把持久卷挂到 `/data`。
  使用 bind mount 时，宿主目录需要对 uid 1000 可写。
- 备份：`node ops/backup.mjs backup --out <目录>`（不用容器时 `npm run backup`）把数据文件和收据目录一起保存并写清单，
  恢复后自动校验，见 `docs/DATABASE.zh-CN.md` 第 7 节。只复制 `/data/safiri.json` 会漏掉收据文件。
  备份里不含 `SAFIRI_DATA_KEY`：恢复到新实例时要配置同一把密钥，否则出行人资料的受保护字段读不出来。
- 首次启动（或首次运行 `create-admin`）时文件不存在，会写入演示种子数据。

## 5. 健康检查

- `GET /api/health` 始终公开返回 `ok` 和运行模式，镜像内置 `HEALTHCHECK` 每 30 秒请求一次，非 2xx 判为不健康。
  存储类型（`persistence.kind` 应为 `file`）、审计链校验结果和各表计数在 `demo` 模式下公开返回；
  `required` 模式下只对已登录的请求返回。
- `GET /api/demo` 返回当前模式和各外部能力的状态（均为 simulated / local）。
- 注意：`/api/health` 在审计链断裂时仍返回 200，只在 `auditChainOk: false` 中体现；
  如果平台需要据此告警，需要额外监控该字段。

## 6. 单进程限制（不能多副本）

当前存储是进程内内存 + 单个 JSON 文件：

- 每次写入都会把整个状态序列化落盘；读取只在进程启动时进行。
- 两个进程（多副本、滚动发布时新旧并存、`replicas > 1`、多个容器挂同一个卷）
  会各自持有一份内存状态并相互覆盖文件，**数据会丢失**。

因此部署时必须：副本数固定为 1；滚动发布采用“先停旧、再起新”（Recreate），
不要用会让新旧实例并存的策略；不要把同一个卷挂给两个容器。
改用 Postgres（`compose.yaml` 的 `postgres` profile）后同样只能有一个应用实例：启动时的咨询锁会拒绝第二个，见 `docs/DATABASE.zh-CN.md`。

## 7. 为什么不要直接暴露到公网

- **`SAFIRI_AUTH_MODE=demo` 下没有任何身份校验。** 界面中的角色切换是演示角色；
  任何能访问端口的人都能创建行程、执行审批、导出数据并读取审计记录。镜像因此默认 `required`，
  `compose.yaml` 改成 `demo` 的同时只绑定 `127.0.0.1`。
- `required` 模式刚完成第一版，尚未经过独立安全评审；登录失败限流保存在进程内存中，重启即清零。
- 业务数据仍是演示种子数据（演示用户、模拟库存和支付）。
- 没有安全响应头配置和整体的 CSRF 评审。
- `live` 模式下，已登录用户可以触发付费的模型调用。
- 没有 TLS：镜像只提供 HTTP，证书由前置反向代理负责（第 9 节有一个本机可跑的示例）；登录 Cookie 带 `Secure`，必须经 HTTPS 访问。

在这些完成并评审之前，只在本机、VPN 或带访问控制的反向代理之后使用此镜像。

## 8. CI

`.github/workflows/ci.yml` 在 push 和 pull request 时运行：

- `verify`：`npm ci` → `npm test` → `npm run build`，Node 版本读取 `.nvmrc`，启用 npm 缓存。
- `e2e`：安装 Playwright Chromium 后执行 `npm run test:e2e`（通过 `scripts/demo.mjs` 启动 standalone 产物），
  失败时上传报告。
- `image`：`docker build` 验证镜像可构建，不推送。

工作流权限为 `contents: read`，固定 `SAFIRI_AI_MODE=demo`，不配置也不引用任何密钥；
第三方 action 固定到提交 SHA。

## 9. HTTPS 反向代理（compose profile `https`）

用于在本机验证“TLS 终止在代理、应用只走 HTTP”的部署形态。证书由本机生成，不使用任何外部服务或真实域名。

```bash
sh ops/https/make-cert.sh                       # 本机 CA + localhost/127.0.0.1 证书，写入 ops/https/certs（已被 git/docker 忽略）
docker compose --profile https build
# 首次：在 app-https 自己的数据卷里创建管理员并设置密码（应用未运行时）
docker compose --profile https run --rm --no-deps app-https \
  node ops/create-admin.mjs --email you@example.org --org ORG-… --first-name … --last-name … --origin https://localhost:8443
docker compose --profile https run --rm --no-deps app-https node ops/set-password.mjs you@example.org
docker compose --profile https up -d proxy      # 只起 proxy 和它依赖的 app-https
curl --cacert ops/https/certs/ca.crt https://localhost:8443/api/health
```

（新 JSON 数据卷第一次启动时写入演示种子，组织 ID 可用
`docker compose --profile https run --rm --no-deps app-https node -e 'console.log(JSON.parse(require("fs").readFileSync("/data/safiri.json","utf8")).organizations.map(o=>o.id))'` 查看。
不要写成 `docker compose --profile https up`：那样还会启动没有 profile 的默认 `app`（3000 端口的演示登录副本）。）

组成：

- `proxy`：`nginx:1.27-alpine`，只发布 `127.0.0.1:8443`，配置在 `ops/https/nginx.conf`：TLS 1.2/1.3、HTTP/2、
  `client_max_body_size 6m`（收据上传上限 5 MB）、短期 HSTS，`X-Forwarded-For` 用 `$proxy_add_x_forwarded_for`
  在客户端发来的值后**追加**真实连接地址，`X-Forwarded-Proto https`。上游地址每次请求经 Docker DNS 解析，
  应用容器重建（新 IP）后代理不会持续 502。
- `app-https`：同一镜像，`SAFIRI_AUTH_MODE=required`、`SAFIRI_PUBLIC_URL=https://localhost:8443`、
  `SAFIRI_TRUSTED_PROXY_HOPS=1`，数据卷 `safiri-https-data` / `safiri-https-receipts` 与其它服务分开，不发布端口。

`SAFIRI_TRUSTED_PROXY_HOPS=1` 的含义：登录限流的客户端键取 `X-Forwarded-For` 的最后一项，也就是这一层代理追加的地址；
客户端自己写在前面的值不会被采用。代理前面再有一层你运营的负载均衡/CDN 时设 2；没有代理时不要让客户端直连应用端口。

**实测（2026-12-05，Docker Desktop，nginx 1.27 + 本镜像）：**

- `curl --cacert ca.crt` 校验证书通过（HTTP/2）；直接用明文 HTTP 访问 8443 返回 400。
- 经代理登录 200，`Set-Cookie: safiri_session=…; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200; Secure`，
  `/api/auth/me` 带 Cookie 返回该管理员。镜像是生产构建，`Secure` 本来就始终存在；“仅因 `SAFIRI_PUBLIC_URL`
  为 https 而加 `Secure`”这条分支（开发模式）由 `tests/auth.test.ts` 覆盖，没有在容器里单独验证。
- 限流：宿主机连续 30 次失败登录（每次不同的账号、每次伪造不同的 `X-Forwarded-For`）后第 31 次返回 429，
  随后用正确密码加伪造的两段 `X-Forwarded-For` 仍是 429，说明键是代理追加的地址（宿主在 Docker 网络里的地址），伪造值无效；
  另一个客户端（代理容器内，代理看到 127.0.0.1）失败登录 401、正确密码 200，即使它伪造成被封的宿主地址也不受影响。
- `docker compose up -d --force-recreate app-https` 后代理无需重启，健康检查恢复 200。
- 用后已删除容器、卷、网络、镜像和本机证书。


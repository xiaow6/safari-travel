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

不用容器时，`npm run demo` 会先 `next build`，再运行 standalone 产物
`.next/standalone/server.js`（而不是 `next start`）。启动器会把 `.next/static`
（以及存在时的 `public/`）复制到 standalone 目录，按 `next start` 的规则读取项目根目录的
`.env*` 文件，并把相对的 `SAFIRI_DATA_FILE` 解析到项目根目录，因此数据仍在
`.local/safiri-demo.json`。仓库里的 `npm start`（`next start`）在 standalone 模式下会告警，不再用于生产启动。

- 镜像使用 Next.js 的 standalone 输出（`next.config.ts` 中 `output: "standalone"`），
  运行时只包含 `server.js`、追踪出的 `node_modules` 子集和 `.next/static`。
- 以镜像自带的非 root 用户 `node`（uid 1000）运行。
- 不包含 `.env*`、`.local/`、`tests/`、`docs/`（见 `.dockerignore`）。
- 构建过程不访问字体或样式 CDN：字体在 `app/fonts/` 与 `geist` 包内。
  构建阶段只需要访问 npm registry 和基础镜像仓库。
- 请保留 `--init`（compose 中为 `init: true`），让 `docker stop` 的 SIGTERM 被正确转发和回收。
- 镜像在 `/app/ops/` 带有两个运维命令 `create-admin.mjs` 和 `set-password.mjs`：
  构建时用 esbuild 把 `scripts/*.ts` 打成独立的 ESM 文件（合计约 50 KB），
  运行时不需要 `tsx`、TypeScript 源码或额外依赖。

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
   docker run --rm -v safiri-data:/data safiri-ai node ops/create-admin.mjs --email admin@example.com --org ORG-stdbank --first-name Ayanda --last-name Admin --origin https://travel.example.com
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
   docker run --init -d --name safiri -p 127.0.0.1:3000:3000 -v safiri-data:/data -e SAFIRI_AUTH_MODE=required safiri-ai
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

不用容器时等价的命令是 `npx tsx scripts/create-admin.ts …` 和 `npx tsx scripts/set-password.ts …`，
同样要先停掉 `npm run demo`。

## 3. 环境变量

| 变量 | 镜像默认值 | 说明 |
| --- | --- | --- |
| `SAFIRI_AUTH_MODE` | `required` | `required`：必须登录，管理接口可用。`demo`：演示角色切换、不校验身份，**只允许本机使用**。任何非本机部署都必须是 `required`。 |
| `SAFIRI_AI_MODE` | `demo` | `demo` 为脚本化离线演示；只有显式设为 `live` 才会调用模型。启用模型**不会**启用真实库存、预订、支付、报税、通知或总账。 |
| `SAFIRI_DATA_FILE` | `/data/safiri.json` | JSON 数据文件路径。`:memory:` 表示不落盘（重启即丢）。 |
| `SAFIRI_DEMO_DATE` | 未设置（应用内默认 `2026-09-15`） | 演示业务日历，严格校验 `YYYY-MM-DD`。 |
| `PORT` | `3000` | 监听端口。 |
| `HOSTNAME` | `0.0.0.0` | 监听地址（容器内需要 0.0.0.0）。 |
| `NODE_ENV` | `production` | 不要修改。 |
| `NEXT_TELEMETRY_DISABLED` | `1` | 关闭 Next 遥测。 |
| `ZHIPU_API_KEY` | 未设置 | 仅 `live` 模式需要。**不要**写进镜像或 compose 文件，由运行平台的密钥机制注入。 |
| `ZHIPU_BASE_URL` / `ZHIPU_MODEL` / `ZHIPU_VISION_MODEL` | 未设置 | 仅 `live` 模式可选。 |

`.env.local` 不会进入镜像；容器只读取运行时注入的环境变量。

## 4. 数据卷

- 应用把全部业务数据（用户、行程、审批、审计链等）保存在 **一个 JSON 文件** 中，
  通过“写临时文件 + rename”原子替换，文件权限 0600。
- 镜像中 `/data` 归 `node` 用户所有，权限 0700；请把持久卷挂到 `/data`。
  使用 bind mount 时，宿主目录需要对 uid 1000 可写。
- 备份：停止容器后复制 `/data/safiri.json` 即可；运行中复制可能拿到旧快照，但不会是半截文件。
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
多副本需要等数据库改造完成（`compose.yaml` 中已预留注释掉的 Postgres 服务）。

## 7. 为什么不要直接暴露到公网

- **`SAFIRI_AUTH_MODE=demo` 下没有任何身份校验。** 界面中的角色切换是演示角色；
  任何能访问端口的人都能创建行程、执行审批、导出数据并读取审计记录。镜像因此默认 `required`，
  `compose.yaml` 改成 `demo` 的同时只绑定 `127.0.0.1`。
- `required` 模式刚完成第一版，尚未经过独立安全评审；登录失败限流保存在进程内存中，重启即清零。
- 业务数据仍是演示种子数据（演示用户、模拟库存和支付）。
- 没有安全响应头配置和整体的 CSRF 评审。
- `live` 模式下，已登录用户可以触发付费的模型调用。
- 没有 TLS：镜像只提供 HTTP，证书由前置反向代理负责；登录 Cookie 带 `Secure`，必须经 HTTPS 访问。

在这些完成并评审之前，只在本机、VPN 或带访问控制的反向代理之后使用此镜像。

## 8. CI

`.github/workflows/ci.yml` 在 push 和 pull request 时运行：

- `verify`：`npm ci` → `npm test` → `npm run build`，Node 版本读取 `.nvmrc`，启用 npm 缓存。
- `e2e`：安装 Playwright Chromium 后执行 `npm run test:e2e`（通过 `scripts/demo.mjs` 启动 standalone 产物），
  失败时上传报告。
- `image`：`docker build` 验证镜像可构建，不推送。

工作流权限为 `contents: read`，固定 `SAFIRI_AI_MODE=demo`，不配置也不引用任何密钥；
第三方 action 固定到提交 SHA。

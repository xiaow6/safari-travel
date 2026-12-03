# Safiri AI 部署说明（与平台无关的基础）

本文只覆盖“能构建、能启动、数据能保留”的基础：容器镜像、本地 compose 和 CI。
具体云平台、域名/证书、数据库、密钥管理都尚未决定，不在这里。

> **当前镜像只适合内网 / 本机评审，不要直接暴露到公网。** 原因见文末。

## 1. 构建与启动

```bash
docker build -t safiri-ai .
```

```bash
docker run --init -d --name safiri -p 127.0.0.1:3000:3000 -v safiri-data:/data safiri-ai
```

或者使用仓库根目录的 `compose.yaml` 一键启动（同样只绑定 127.0.0.1）：

```bash
docker compose up --build -d
```

- 镜像使用 Next.js 的 standalone 输出（`next.config.ts` 中 `output: "standalone"`），
  运行时只包含 `server.js`、追踪出的 `node_modules` 子集和 `.next/static`。
- 以镜像自带的非 root 用户 `node`（uid 1000）运行。
- 不包含 `.env*`、`.local/`、`tests/`、`docs/`（见 `.dockerignore`）。
- 构建过程不访问字体或样式 CDN：字体在 `app/fonts/` 与 `geist` 包内。
  构建阶段只需要访问 npm registry 和基础镜像仓库。
- 请保留 `--init`（compose 中为 `init: true`），让 `docker stop` 的 SIGTERM 被正确转发和回收。

## 2. 环境变量

| 变量 | 镜像默认值 | 说明 |
| --- | --- | --- |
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

## 3. 数据卷

- 应用把全部业务数据（用户、行程、审批、审计链等）保存在 **一个 JSON 文件** 中，
  通过“写临时文件 + rename”原子替换，文件权限 0600。
- 镜像中 `/data` 归 `node` 用户所有，权限 0700；请把持久卷挂到 `/data`。
  使用 bind mount 时，宿主目录需要对 uid 1000 可写。
- 备份：停止容器后复制 `/data/safiri.json` 即可；运行中复制可能拿到旧快照，但不会是半截文件。
- 首次启动时文件不存在，应用会写入演示种子数据。

## 4. 健康检查

- `GET /api/health` 返回运行模式、存储类型（`persistence.kind` 应为 `file`）、
  审计链校验结果和各表计数。镜像内置 `HEALTHCHECK` 每 30 秒请求一次，非 2xx 判为不健康。
- `GET /api/demo` 返回当前模式和各外部能力的状态（均为 simulated / local）。
- 注意：`/api/health` 在审计链断裂时仍返回 200，只在 `auditChainOk: false` 中体现；
  如果平台需要据此告警，需要额外监控该字段。

## 5. 单进程限制（不能多副本）

当前存储是进程内内存 + 单个 JSON 文件：

- 每次写入都会把整个状态序列化落盘；读取只在进程启动时进行。
- 两个进程（多副本、滚动发布时新旧并存、`replicas > 1`、多个容器挂同一个卷）
  会各自持有一份内存状态并相互覆盖文件，**数据会丢失**。

因此部署时必须：副本数固定为 1；滚动发布采用“先停旧、再起新”（Recreate），
不要用会让新旧实例并存的策略；不要把同一个卷挂给两个容器。
多副本需要等数据库改造完成（`compose.yaml` 中已预留注释掉的 Postgres 服务）。

## 6. 为什么不要直接暴露到公网

- **默认没有强制登录。** 界面中的角色切换是演示角色，不是经过认证的身份；
  任何能访问端口的人都能创建行程、执行审批、导出数据并读取审计记录。
- 数据文件中包含演示用户和业务记录，没有按租户或用户做访问隔离。
- 没有请求限流、CSRF 防护审查或安全响应头配置。
- `live` 模式下，任何访问者都能触发付费的模型调用。
- 没有 TLS：镜像只提供 HTTP，证书应由前置反向代理负责。

在认证与授权（另一项进行中的工作）完成并评审之前，只在本机、VPN 或带访问控制的
反向代理之后使用此镜像。`compose.yaml` 因此只绑定 `127.0.0.1`。

## 7. CI

`.github/workflows/ci.yml` 在 push 和 pull request 时运行：

- `verify`：`npm ci` → `npm test` → `npm run build`，Node 版本读取 `.nvmrc`，启用 npm 缓存。
- `e2e`：仅当 `package.json` 中存在 `test:e2e` 脚本时安装 Playwright Chromium 并执行；
  不存在时各步骤跳过，作业仍为成功。
- `image`：`docker build` 验证镜像可构建，不推送。

工作流权限为 `contents: read`，固定 `SAFIRI_AI_MODE=demo`，不配置也不引用任何密钥；
第三方 action 固定到提交 SHA。

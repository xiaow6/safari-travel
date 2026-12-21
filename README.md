# Safiri AI

面向非洲企业差旅的 AI 工作台。员工描述出差需求，系统准备行程、预算和审批材料；审批后推进模拟预订、付款、行程交付，再进入费用核对。

**当前定位：固定输出的纯本地演示版。** 助手文案、航班报价、证件识别、预订和支付均使用本地演示响应，不需要模型 API key。业务状态和审计实际保存在本地。原有 Zhipu GLM 工具调用路径保留，可显式启用。

- [项目阅读报告](docs/PROJECT-REVIEW.zh-CN.md)：架构、现状、已修复的问题、真实与模拟的边界、后续路线。
- [5 分钟演示脚本](docs/DEMO.zh-CN.md)：推荐场景和讲解顺序。
- [真实服务接入说明](docs/INTEGRATIONS.zh-CN.md)：模型和各供应商的替换位置。
- [原 AI 产品设计](docs/AI-PRD.md)：历史设计意图，部分内容尚未实现。

## 启动

仓库 `.nvmrc` 指定 Node 22.21.1。当前代码是根目录下的 Next.js 应用；早期 pnpm 多应用版本保留在 Git 历史中。

```sh
npm ci
npm run demo
```

打开 http://localhost:3000，点击 **Start guided demo**，开始 5 人开普敦固定场景。首页可展开操作步骤；每次创建新行程，报价始终为 R 29,860。三个主业务页面是 My Trips、Approvals、Expenses。Product reference 保留设计参考。

首页还有两条独立可操作路径：**Start self-service demo**（德班 R 1,840，政策通过后由员工确认），以及 **Start two-step approval**（拉各斯 R 41,240，部门负责人和 CFO 分别审批）。两级审批在一级通过后暂停，二级通过后才预订付款；页面展示当前演示角色和每级决策记录。

`npm run demo` 自动先构建再启动生产服务，并强制 `SAFIRI_AI_MODE=demo`，即使 `.env.local` 或 shell 中保存了 live 设置也不会启用模型。开发时使用：

```sh
npm run dev:demo
```

示例数据：`npm run seed:sample` 在一个**还没有行程**的存储里生成一个明确标注的示例组织（“Kopano Logistics (SAMPLE DATA)”，`sampleData.sample = true`，邮箱都在 `@kopano-sample.example`）约 6 个月的历史：约 50 个行程覆盖三种审批路线、超标并说明理由、驳回和取消，以及处于各个复核状态的费用收据。数据全部通过真实的路由和流水线生成（JSON 文件和 Postgres 都可用，同一 `--seed` 结果相同）。审计日志只能追加，示例数据不能就地删除：请写进一个单独的存储，或先 `npm run backup`，用完 `npm run restore` 回去。

备份与恢复：`npm run backup` / `npm run restore -- <目录>` 同时处理数据（JSON 文件或 Postgres）和收据文件目录，恢复后自动校验审计链和收据文件，见 `docs/DATABASE.zh-CN.md` 第 7 节。备份不含数据密钥 `SAFIRI_DATA_KEY`，密钥须另行保管。

运维手册（首次安装、第一位管理员、HTTPS、备份恢复、密钥轮换、升级迁移、启动失败排查、仍为模拟的能力清单）：`docs/OPERATIONS.zh-CN.md`。

生产方式启动：`npm run build && npm start`。`npm start` 运行 standalone 服务，默认只监听 `127.0.0.1:3000`；需要其他地址或端口时用 `npm start -- --hostname 0.0.0.0 --port 3100`（对外监听必须配合 `SAFIRI_AUTH_MODE=required`），见 `docs/DEPLOY.zh-CN.md`。

容器：`docker compose up --build`（JSON 文件，本机 127.0.0.1:3000）或 `--profile postgres`（见 `compose.yaml` 顶部）。若拉取基础镜像卡住并报 `error getting credentials`，是本机 Docker 凭据助手挂起而不是 Docker Hub 不可达；公共镜像不需要凭据，可临时换一个不含 `credsStore` 的 `DOCKER_CONFIG`，详见 `docs/DEPLOY.zh-CN.md`。

不要同时在同一数据文件上运行多份应用实例。当前持久化适合单进程本地演示。配置 `DATABASE_URL` 后改用 Postgres（同样只允许单实例，由咨询锁强制），见 `docs/DATABASE.zh-CN.md`。

纯演示无需配置密钥。`.env.example` 提供可选配置模板；真实密钥保存在本机 `.env.local`。运行数据、生成的文档、内部客户方案和本地备份副本不纳入 Git。

## 运行模式与数据

| 配置 | 默认行为 |
| --- | --- |
| `SAFIRI_AI_MODE` | `demo`；仅显式设为 `live` 时调用 GLM |
| `SAFIRI_DEMO_DATE` | `2026-09-15`；固定业务基准日，场景和相对日期以此计算 |
| `SAFIRI_DATA_FILE` | `.local/safiri-demo.json`，保存行程、费用、审计日志和 ID 序列 |
| `SAFIRI_DATA_FILE=:memory:` | 仅内存，用于隔离测试 |
| `DATABASE_URL` | 设置后使用 Postgres（先 `npm run db:migrate`）；与 `SAFIRI_DATA_FILE` 同时设置会拒绝启动 |
| `SMTP_URL` / `SMTP_FROM` | 设置后真实发送邮件通知；未设置时（包括演示模式）只记录、不发任何网络请求，见 `docs/NOTIFICATIONS.zh-CN.md` |
| `SAFIRI_PUBLIC_URL` | 站点对外地址：邮件里的直达链接（未设置时不带链接）；为 `https://` 时开发模式下登录 Cookie 也带 `Secure`（生产构建始终带） |
| `SAFIRI_TRUSTED_PROXY_HOPS` | 应用前面的代理层数，默认 1；登录限流按 `X-Forwarded-For` 从右数这一层的地址计数 |
| `SAFIRI_DATA_KEY` | 出行人资料受保护字段（证件号、出生日期、紧急联系人）的加密密钥，32 字节随机数（`openssl rand -base64 32`）；`required` 登录模式下未设置则这些字段不能保存。密钥另行保管：备份里只有密文，密钥丢失则这些字段无法恢复。轮换时旧密钥放 `SAFIRI_DATA_KEYS_PREVIOUS`（只解密），运行 `scripts/reencrypt-profiles.ts`，见 `docs/OPERATIONS.zh-CN.md` |
| `SAFIRI_RECEIPT_FILE_DIR` | 收据文件（照片、PDF）目录，默认 `.local/receipt-files`（镜像内 `/receipts`）；不在数据文件或数据库里，需一起备份 |
| `ZHIPU_API_KEY` | 仅 live 模式需要，保存在未跟踪的 `.env.local` |
| `ZHIPU_BASE_URL` / `ZHIPU_MODEL` | 沿用现有 GLM client 配置 |

`GET /api/demo` 返回不含密钥的模式信息、`modelCalls: disabled` 和固定业务日期；`GET /api/health` 返回审计链、数据数量和持久化状态。运行时不访问外部模型或供应商，字体已本地化；首次安装依赖仍需要网络。

预置场景的文案、航班、报价、收据和业务日期固定。行程 ID、操作时间、审计记录会变化，以区分每次演示；同一行程的模拟预订/支付参考号稳定。重复演示从首页重新开始即可，不清空已有结果。

演示助手使用有边界的中英文规则解析器。支持项目城市目录中的城市、ISO 日期、tomorrow/next Tuesday/明天/下周二等常见日期；缺少地点、出发或返回日期时追问。它用于演示业务流程，不能代表真实大模型的语言理解能力。真实模式未在本次修改中进行在线验证。

## 主要代码

```text
app/page.tsx                        应用入口
components/safiri/App.tsx           页面导航、行程 hash 地址和刷新恢复
components/safiri/hub.tsx           需求输入、场景启动、真实工作队列
components/safiri/live-trip-stage.tsx 阶段主页面与助手输出
components/safiri/stage-views.tsx   审批、费用、VAT、入账等业务页面
components/safiri/trip-itinerary.tsx 行程确认
app/api/trips/[id]/export/route.ts  TXT 行程 / ICS 日历下载
lib/pipeline/stages.ts              预订与费用的阶段、操作、转换
lib/pipeline/runner.ts              主流程、自动推进和人工确认关口
lib/pipeline/demo.ts                演示需求解析、真实本地工具调用和阶段摘要
lib/pipeline/scenarios.ts           六个演示场景数据
lib/agents/runner.ts                真实 GLM 的 tool-use 循环
lib/agents/tools.ts                 库存、政策、审批、预订、费用工具
lib/parser/dsl.ts                   SafiriDSL 解析与数据绑定
lib/db/store.ts                     内存数据、事务、哈希审计链；持久化后端可替换
lib/db/json-backend.ts              JSON 文件后端
lib/db/postgres/                    Postgres 后端、迁移执行、导入
db/migrations/                      带版本号的 SQL 迁移
lib/server/bootstrap.ts             恢复本地数据；空库才生成示例企业
```

早期原型路径（`lib/patterns`、`lib/agents/index.ts`、旧的 plan/agents/tasks/patterns/parser/approvals 接口及其组件）已于 2026-12-03 移除，可在 Git 历史中查阅。工作台只使用 `/api/trips/start` 与 `/api/trips/:id/advance` 的 pipeline，审批也只经由 `advance`。

## 验证

```sh
npm test
npm run build
```

`npm test` 依次执行类型检查、`test:unit`（DSL 解析与阶段契约）和 `test:demo`。`test:demo` 隔离运行实际 route 和状态机，放入假密钥并禁止网络请求，不修改本地演示数据。覆盖自然语言需求、中英文补问、全部场景的重复回放、固定业务日期、OCR、审批后的自动预订、重复操作防护、费用复用、VAT 去重和跨进程恢复。

历史 `test:pipeline` / `test:roles` / `test:ai-additive` 需要先启动服务，带有旧的手动逐步推进假设，并可能读取 `.env.local` 发起真实模型请求，不应作为默认验收命令。

浏览器点击回归：首次运行前执行 `npx playwright install chromium --no-shell`，之后 `npm run test:e2e`。它用 Playwright 自动构建并以演示模式在 `127.0.0.1:3101` 启动应用（不占 3000），数据写入系统临时目录里的新文件，不读写 `.local/safiri-demo.json`，不使用模型密钥，可完全离线运行。用例在 `tests/e2e/`，覆盖三条演示流程、拒绝、费用核对、刷新恢复等，并要求浏览器控制台无报错、无水合警告；已知应用缺陷以 `test.fail` 固定在 `tests/e2e/known-defects.spec.ts`。

保留的原型文件原先已有 `@ts-nocheck`，现已移到正确位置；新类型检查通过不等于所有历史 UI 都已完成类型改造。生产构建不再全局忽略 TypeScript 错误。

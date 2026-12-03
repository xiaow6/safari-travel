# Safiri AI 真实产品 v1：范围、顺序与前置条件

> 作者：产品经理（并行子对话）。初稿 2026-12-03；同日按负责人方向调整修订。
> 状态：**提案，等待负责人确认**（第 6 节）。本文只写结论和依据，不代表已实现。
> 负责人已定方向：**Amadeus 放到最后；前期用免费/开源数据接口把整个流程和页面跑通；支付继续用模拟。**
> 第 2 节各数据来源的条款均在 2026-12-03 查阅官方页面，附链接；查不到或条款不明确的标“未确认”。

## 0. 一页结论

**v1 是什么（一句话）：** 一个可部署的真实环境项目——真实登录与角色权限、真实数据库、CI 与浏览器回归、真实邮件通知，员工 → 审批人 → 财务的业务流程端到端可用；参考数据（机场、城市、酒店地点、汇率、节假日、时区、地图）来自免费/开源来源；**航班时刻与价格、出票、收款仍为模拟，并在界面上逐处标注。**

**数据来源调研里最影响计划的发现：**

1. **没有可免费商用的航班时刻/价格来源。** AviationStack、AeroDataBox 的免费档都写明“不可商用”，商用最低约 US$19/月（AeroDataBox Starter）；OpenFlights 的航线数据 2014 年起停更；OpenSky 是实际飞行轨迹而非时刻表，条款页面无法访问（未确认）。结论：**航班与票价继续本地生成**，但改为基于真实机场代码和人工维护的真实航线清单生成。
2. **静态参考数据有好的免费来源。** 机场/城市：OurAirports（公有领域，每晚更新）；酒店地点：Overture Maps Places（大部分为 CDLA-Permissive-2.0，可商用）；汇率：Frankfurter（无需密钥、允许商用、含 ZAR）；时区：IANA tz（公有领域，Node 内置）；地图底图：OpenFreeMap（无需密钥、允许商用，需署名）。建议全部 **离线导入或服务端缓存**，不在用户请求路径上实时调用免费接口。
3. **OSM 官方公共服务不能用于产品。** Nominatim 地理编码限每秒 1 次、禁止自动补全和系统性查询，且明确规定不得内置到 AI 生成代码类平台中；官方瓦片服务器不保证可用、可随时封禁；Overpass 主实例“几乎所有情况下”禁止商用 App 使用。要用 OSM 数据，只能用离线数据包或第三方服务。

**需要负责人确认（详见第 6 节）：** ① v1 是否接受“航班/价格模拟 + 参考数据真实”的组合；② 部署平台与数据库区域；③ 登录方式（邮箱魔法链接 / Google·Microsoft SSO）；④ 邮件服务商；⑤ 是否接受 AeroDataBox 等低价付费档作为“可选升级”而不是 v1 必需。

---

## 1. v1 定义：真实环境的项目

### 1.1 面向谁

v1 面向 **一家试点企业或内部团队**（数据模型按多租户设计），四类角色：

| 角色 | v1 要能做的事 |
| --- | --- |
| 员工（出行人/代订人） | 登录；用一句话或表单提出出差（南非国内为主，保留现有国际演示城市）；补全证件与联系方式；看到基于真实机场与航线的候选方案（价格模拟）；提交；收到确认邮件和 TXT/ICS 行程 |
| 审批人（主管 / 部门负责人 / CFO） | 登录后只看到待自己审批的单子；看金额、政策结果、报价剩余有效时间；批准/拒绝；收到待办邮件与超时提醒 |
| 财务 | 查看已“预订”订单、金额、币种、成本中心；按月导出对账清单；费用、VAT、入账流程可走通（数据来自模拟账单） |
| 管理员 | 邀请/停用用户、分配角色、维护成本中心与审批阈值；查看审计日志 |

### 1.2 真实与模拟的边界

| 部分 | v1 状态 |
| --- | --- |
| 登录、会话、角色权限、租户隔离 | **真实** |
| 数据库、迁移、备份 | **真实**（Postgres） |
| 业务状态机、审批关口、政策检查、审计链 | **真实**（已有逻辑，迁到数据库） |
| 邮件通知（审批待办、结果、预订确认、失败） | **真实** |
| 机场、城市、航司目录 | **真实开源数据**（第 2.1 节） |
| 航线 | **人工维护的真实航线清单**；航班号、时刻、座位、价格为 **模拟** |
| 酒店 | **真实地点**（名称、坐标、地址来自开源数据）；房型、房价、可订状态为 **模拟** |
| 汇率 | **真实参考汇率**（每日缓存，标注“参考汇率，非交易汇率”） |
| 节假日、时区 | **真实**（用于日期解析、审批 SLA、行程时间显示） |
| 地图 | **真实底图**（显示酒店与会场位置） |
| 出票、PNR、酒店确认号、收款、退款 | **模拟**，界面每处标注“模拟” |
| OCR、WhatsApp、SARS VAT 申报、ERP 入账 | **模拟**，标注 |
| 大模型 | 默认关闭；规则解析器为默认（第 6 节 Q6） |

### 1.3 v1 明确不做

- 接入任何真实交易供应商（Amadeus、TMC、consolidator、支付机构）——见第 7 节备忘。
- 平台内收卡或任何真实资金流。
- 多企业自助开户、计费、审批流可视化编辑器、预算页面（设计参考页不接真）。
- 应用内改签/退票（v1 只有“取消模拟预订”与“提交变更请求”记录）。
- 移动原生 App；WhatsApp/短信通知。
- 在用户请求路径上实时调用免费第三方接口（统一走离线导入或服务端缓存）。

### 1.4 完成标准（v1 Done）

1. 部署到一个公网可访问的预发布环境和一个生产环境，有域名和 HTTPS。
2. 新用户通过邀请登录；三种审批路径（自助 / 单级 / 部门 + CFO）由不同真实账号完成，越权操作被拒并记审计。
3. 一条完整链路：提需求 → 方案（真实机场/酒店/汇率 + 模拟价格）→ 审批 → 模拟预订与付款 → 确认邮件 → 费用核对 → 财务导出，全部数据保存在 Postgres。
4. 每个 PR 自动跑类型检查、单元/契约测试、demo 回归和 Playwright 浏览器回归；主干合并后自动部署预发布环境。
5. 所有模拟部分在界面上可见地标注；`/api/health` 报告每个数据来源与适配器的模式（真实 / 模拟 / 缓存时间）。
6. `npm run demo` 的纯离线演示继续可用，不依赖网络与数据库（现有约束保留）。

---

## 2. 免费 / 开源数据来源调研

通用原则：
- **离线导入优先。** 静态目录（机场、酒店地点、时区边界）由脚本定期下载、校验、导入数据库；运行时不依赖对方可用性。
- **在线接口只在服务端调用并缓存**（汇率、节假日），失败时回落到上次缓存值。
- **署名集中放在“数据来源”页和地图角落**；ODbL 数据注意“共享相同方式”义务（我们若对外公开发布由其派生的数据库，需同样以 ODbL 提供；仅在应用内展示通常按“生产作品”处理——具体以法务意见为准，未确认）。
- **演示模式不联网**：所有来源都要有随仓库提交的小型快照（如南非机场、30 家开普敦/约翰内斯堡/德班酒店），供 `npm run demo` 与测试使用。

### 2.1 机场 / 城市 / 航司目录

| 来源 | 授权 | 密钥 | 限额 | 商用 | 新鲜度 | 链接 |
| --- | --- | --- | --- | --- | --- | --- |
| **OurAirports** | 公有领域（“no permission required”）；GitHub 仓库标为 Unlicense | 不需要（直接下载 CSV） | 无（静态文件） | 公有领域，可商用（页面未专门写“commercial”） | 每晚生成；仓库 2026-12-03 有推送 | [数据页](https://ourairports.com/data/)、[关于](https://ourairports.com/about.html)、[GitHub](https://github.com/davidmegginson/ourairports-data) |
| OpenFlights airports/airlines | ODbL（内容 DbCL）；部分来自 Wikipedia 的航司数据可能受 GFDL 约束 | 不需要 | 无 | 需署名并以开放许可发布派生数据；“商用授权可申请” | 机场截至 2017-01；航司截至 2012-01；页面称 GitHub 为“偶尔更新的快照” | [data.php](https://openflights.org/data.php) |
| Wikidata（航司 IATA/ICAO 码等） | CC0（**本次未打开授权页核对，未确认**） | 不需要 | 查询服务有超时限制（具体未确认） | CC0 可商用（未确认） | 社区实时编辑 | [Wikidata 授权说明](https://www.wikidata.org/wiki/Wikidata:Licensing) |

**推荐：**
- 机场/城市：**OurAirports**。取 `airports.csv` 中有 `iata_code` 且 `scheduled_service=yes` 的记录，`municipality` 作城市名，坐标用于时区与地图。
- 航司：OurAirports 不含航司表。v1 只需南非及非洲常见航司约 20–30 家，**建议在仓库内人工维护一份航司清单**（代码、名称、BEE 等级等业务字段本来也需要人工维护）。OpenFlights 航司表过旧，不建议作为主来源；Wikidata 可作核对来源。

### 2.2 航班时刻 / 航线

| 来源 | 授权/条款 | 密钥 | 限额 | 商用 | 新鲜度 | 链接 |
| --- | --- | --- | --- | --- | --- | --- |
| OpenFlights routes | ODbL | 不需要 | 无 | 见上 | **2014-06 起停更** | [data.php](https://openflights.org/data.php) |
| OpenSky Network REST | 条款页 403，**未确认** | OAuth2 客户端凭据；匿名可用 | 匿名 400 / 标准用户 4,000 credits/天（按接口组计）；`/flights/all` 限 2 小时窗口；到发数据夜间批处理 | **未确认** | 实际飞行（ADS-B），非时刻表 | [REST 文档](https://openskynetwork.github.io/opensky-api/rest.html) |
| AviationStack | 商业服务 | 需注册 | 免费 100 次/月 | **免费档不可商用**；Basic US$49.99/月起可商用 | 延迟 30–60 秒；历史 3 个月 | [定价](https://aviationstack.com/pricing) |
| AeroDataBox | 商业服务，条款 2026-10-11 更新 | 需注册（API key） | 免费 400 单位/月、1 次/秒 | **免费档不可商用**，需署名；Starter US$19/月起可商用；数据只可缓存 7 天（高档位例外）；任何档位不得转售 | 未写明 | [定价](https://aerodatabox.com/pricing)、[条款](https://aerodatabox.com/terms) |
| Airlabs | 定价页 404，**未确认** | — | — | — | — | — |

**推荐：保留本地生成数据。** 没有既免费又可商用的时刻表来源。做法：
1. 在仓库维护一份 **真实航线清单**（如 JNB–CPT、JNB–DUR、CPT–DUR、JNB–PLZ、JNB–ELS、CPT–GRJ 等，以及现有演示的国际航线），字段：起降机场、承运航司、典型航程分钟数、日班次数量。清单由人工从航司公开信息整理，只记录“哪些航司飞哪些航线”这类事实，不复制时刻表。
2. 航班号、具体时刻、座位、价格由现有 `inventory-gen.ts` 按清单确定性生成，并标注“模拟”。
3. 可选升级（需负责人决定，Q5）：AeroDataBox Starter（US$19/月，可商用）用于“该航线近期真实航班号与时刻”的参考展示；价格仍模拟。

### 2.3 酒店 / 住宿地点

| 来源 | 授权 | 密钥 | 限额 | 商用 | 新鲜度 | 链接 |
| --- | --- | --- | --- | --- | --- | --- |
| **Overture Maps Places** | 按数据提供方：多数为 CDLA-Permissive-2.0；Foursquare 部分 Apache-2.0；AllThePlaces 部分 CC0；来自 OSM 的部分 ODbL | 不需要（公开数据集下载） | 无（离线文件） | 允许（按各提供方许可署名） | 定期发布（具体节奏本次未核对，未确认） | [署名与许可](https://docs.overturemaps.org/attribution/) |
| Foursquare OS Places | Apache-2.0 | **需要**在 Places Portal 注册并生成访问令牌（已不再提供公开 S3） | 未写明 | Apache-2.0 允许商用 | 未写明 | [访问说明](https://docs.foursquare.com/data-products/docs/access-fsq-os-places) |
| OpenStreetMap（`tourism=hotel` 等） | ODbL，需署名，派生数据库公开发布须同许可 | 离线数据包不需要 | — | 允许（遵守 ODbL） | 实时社区编辑 | [版权与许可](https://www.openstreetmap.org/copyright) |
| Overpass API 公共主实例 | 软件 AGPL-3.0；**使用政策：商用 App 和网站“几乎所有情况下”违反政策** | 不需要 | 未写明数值 | **不可用于产品** | 实时 | [Overpass 维基](https://wiki.openstreetmap.org/wiki/Overpass_API) |
| Geoapify Places | 商业服务 | 需注册 | 免费 3,000 credits/天、5 次/秒 | **免费档允许商用**，需“Powered by”署名 | 未写明 | [定价](https://www.geoapify.com/pricing/) |

**推荐：Overture Maps Places 离线导入。** 用脚本按类别（hotel、lodging 等）和南非边界筛选，导入名称、坐标、地址、来源 ID；每季度刷新一次。房型、房价、可订状态继续本地生成（价格可按星级/区域给出区间）。业务字段（BEE 等级、是否有备用电源）没有开放来源，保留人工维护或模拟并标注。若 Overture 南非覆盖不足（需导入后统计，未确认），再补 OSM 离线数据。

### 2.4 汇率

| 来源 | 授权/条款 | 密钥 | 限额 | 商用 | 新鲜度 | 链接 |
| --- | --- | --- | --- | --- | --- | --- |
| **Frankfurter** | 代码 MIT；汇率本身归各数据提供方（自称不能授予提供方未给的权利）；“混合汇率”为其自算 | **不需要** | 无日/月配额，有防滥用限速（数值未写明） | **允许**，含付费产品；不强制署名；允许长期缓存 | 日内多次更新；ZAR 自 1980 年起，有 62 个提供方 | [首页与 FAQ](https://frankfurter.dev/)、[币种](https://frankfurter.dev/currencies/)、[许可](https://frankfurter.dev/license/) |
| 欧洲央行参考汇率 | 版权归 ECB，复用条件见免责声明页（未打开，**未确认**）；页面称“强烈不建议用于交易” | 不需要 | — | 未确认 | 工作日约 16:00 CET；含 ZAR | [ECB 参考汇率](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html) |
| ExchangeRate-API 开放接口 | **须在使用页署名链接**；条款禁止用于“提供程序化或自动访问汇率数据”的产品，禁止再分发；免费档可随时停止 | 不需要 | 限速（数值未写明），建议 24 小时请求一次 | 个人或商用换算可以，但受上述限制 | 每日一次 | [免费接口](https://www.exchangerate-api.com/docs/free)、[条款](https://www.exchangerate-api.com/terms) |
| 南非储备银行（SARB） | 页面未写复用条款（**未确认**）；无 API，只有页面导出 | — | — | 未确认 | 月度历史汇率 | [Selected historical rates](https://www.resbank.co.za/en/home/what-we-do/statistics/key-statistics/selected-historical-rates) |

**推荐：Frankfurter，服务端每日拉取并入库缓存。** 指定单一提供方（如 ECB）而不用混合汇率，便于解释来源；所有换算结果保存“汇率、来源、取值时间”。界面标注“参考汇率，非交易汇率”。注意 Frankfurter 自己也提示：税务/会计用途应以提供方原始发布为准——VAT 和入账仍以 ZAR 原始金额为准。

### 2.5 地理编码与地图

| 来源 | 条款要点 | 密钥 | 限额 | 商用 | 链接 |
| --- | --- | --- | --- | --- | --- |
| Nominatim 公共实例 | 最多 1 次/秒；必须自定义 User-Agent；须缓存；**禁止自动补全、系统性查询、转售**；App 的周期性请求视为批量地理编码；主要依赖它的服务须自建；**并明确：不得内置于 AI 生成代码类平台，LLM 推荐时须提示其使用政策** | 不需要 | 1 次/秒 | 不适合 | [使用政策](https://operations.osmfoundation.org/policies/nominatim/) |
| OSM 官方瓦片 | 尽力而为、无 SLA、可随时封禁；禁止批量与离线；商用服务“尤其要注意随时可能撤销” | 不需要 | — | 不适合 | [瓦片政策](https://operations.osmfoundation.org/policies/tiles/) |
| **OpenFreeMap**（矢量瓦片） | MIT；数据 OSM（ODbL）；须署名（MapLibre 自动加）；无 SLA，靠捐赠运营 | **不需要** | 地图浏览与请求不限次数 | **允许** | [openfreemap.org](https://openfreemap.org/) |
| **Geoapify**（地理编码/自动补全/瓦片） | 需“Powered by”署名；限额为“软限制” | 需注册 | 免费 3,000 credits/天、5 次/秒 | **免费档允许商用，含生产环境** | [定价](https://www.geoapify.com/pricing/) |

**推荐：**
- 地图：**MapLibre GL + OpenFreeMap**（免密钥、可商用）；若需要 SLA，再换付费瓦片或自建。
- 地理编码：v1 业务上几乎不需要——机场、酒店来自离线数据已带坐标；城市名解析用 OurAirports 的 `municipality` 与本地别名表。若要支持“输入会场地址”，用 **Geoapify 免费档**（服务端调用并缓存）。**不使用 Nominatim 公共实例。**

### 2.6 公共假日 / 时区

| 来源 | 授权 | 密钥 | 限额 | 商用 | 新鲜度 | 链接 |
| --- | --- | --- | --- | --- | --- | --- |
| Nager.Date 公共 API | 代码 MIT；服务条款页未打开（**商用条款未确认**）；自托管 Docker / NuGet 需许可密钥 | 公共 API 不需要 | 页面写“无限制” | 未确认 | 南非可用（覆盖页标 92%）；仓库 2026-12-01 有更新 | [nagerholidays.com/Api](https://nagerholidays.com/Api)、[GitHub](https://github.com/nager/Nager.Date) |
| date-holidays（npm） | 代码 ISC；**节假日数据 CC BY-SA 3.0**（多来自 Wikipedia，共享相同方式） | 不需要（本地库） | 无 | 可用，但数据需署名并注意 SA 义务 | 随版本发布 | [GitHub](https://github.com/commenthol/date-holidays) |
| Calendarific | 商业服务 | 需注册 | 免费 500 次/月 | 允许，免费档需署名 | 免费档季度更新 | [定价](https://calendarific.com/pricing) |
| **IANA tz 数据库** | **公有领域**（少数 BSD 代码文件除外） | 不需要 | 无 | 允许 | 不定期发布；最新 2026f（2026-10-27） | [IANA](https://www.iana.org/time-zones)、[LICENSE](https://github.com/eggert/tz/blob/main/LICENSE) |
| timezone-boundary-builder | 代码 MIT；**输出数据 ODbL** | 不需要 | 无 | 允许（遵守 ODbL） | 随 tz 发布 | [GitHub](https://github.com/evansiroky/timezone-boundary-builder) |

**推荐：**
- 时区：**IANA tz**，Node 的 `Intl` 已内置，无需额外依赖。机场时区由坐标计算一次后入库（可用基于 timezone-boundary-builder 的库，ODbL 署名）；南非全境为 `Africa/Johannesburg`，v1 只做南非时也可直接按国家映射。
- 节假日：**南非只需约 12 个法定假日，建议本地维护一张表**（依据南非政府公布的公共假日，按《公共假日法》“周日顺延周一”规则生成），用 Nager.Date 公共 API 作为年度核对来源；不把 CC BY-SA 的 date-holidays 数据打包进产品。用途：审批 SLA 计算、“下周二”等日期解析、出行日提醒。

### 2.7 汇总：每类的推荐与“保留本地生成”判断

| 类别 | v1 推荐 | 是否保留本地生成 |
| --- | --- | --- |
| 机场/城市 | OurAirports 离线导入 | 否（只保留演示快照） |
| 航司 | 仓库内人工维护清单 | 是（清单是人工的，不是生成的） |
| 航线 | 人工维护真实航线清单 | 否 |
| 航班号、时刻、座位、票价 | — | **是，标注“模拟”**；可选升级 AeroDataBox 付费档 |
| 酒店地点 | Overture Places 离线导入 | 否 |
| 房型、房价、可订状态 | — | **是，标注“模拟”** |
| 酒店业务字段（BEE、备用电源） | 人工维护 | 是 |
| 汇率 | Frankfurter（指定 ECB）每日缓存 | 否；离线演示用固定快照 |
| 地理编码 | 不需要通用地理编码；地址输入用 Geoapify | 否 |
| 地图 | MapLibre + OpenFreeMap | 否 |
| 节假日 | 本地表 + Nager.Date 核对 | 本地表（真实数据） |
| 时区 | IANA tz（Node 内置） | 否 |

### 2.8 通知、部署、CI（未做条款调研）

真实邮件、部署平台、数据库托管、CI 都需要选型，但不属于“免费数据来源”，本次 **未调研**，由负责人和执行者决定（第 6 节 Q2–Q4）。仓库目前没有 `.github/workflows`，CI 需要从零建立。

---

## 3. 差距清单：现有数据结构 vs 真实数据与未来供应商

以下对照 `lib/db/schema.ts`（`Trip`、`BookingLeg`）与 `lib/agents/tools.ts` 的工具入参/返回，字段名为建议。

**v1 里怎么用这一节：** 即使 v1 的航班与价格仍由本地生成，也应让生成数据 **按真实供应商的形状输出**（offerId、有效期、币种、带时区的航段、订单号与票号分开、完整状态机）。这样 v1 的页面、审批和测试已经覆盖真实情况，第 7 节的供应商接入只换适配器。标注“v1”的条目在 v1 内完成（待办 C3/C4/D2/E2），其余在接真实供应商时完成。

### 3.1 搜索与报价（v1）

| 缺口 | 现状 | 需要 |
| --- | --- | --- |
| **搜索没有日期** | `search_flights` 入参只有 `from`、`to`、`paxCount`、`cabin`；`search_hotels` 只有 `city`、`nights`、`rooms` | 出发日期、返程日期、入住/离店日期；可选出发/到达时间窗（brief 里已有 `arriveByLocal`/`departByLocal` 但没传到搜索） |
| 报价标识 | 结果只有 `flightCode`、价格；`propose_cart` 把 `flightCode` 写进 `reference` | `offerId` + 原始报价快照（核价、下单都要带回原 offer） |
| **报价有效期** | 无；只有下单后的 `heldUntil`，固定 24h（`HOLD_TTL_MS`） | `quotedAt`、`priceValidUntil`（核价结果）、`lastTicketingDate`（航司出票时限）；`heldUntil` 应取供应商返回值，而不是常量 |
| 航段结构 | 一个 leg 只有 `from`、`to`、`depTime`、`arrTime`（HH:MM 字符串） | `segments[]`：承运/实际承运航司、航班号、出发/到达机场与航站楼、**带时区的出发/到达时间**、舱位代码、运价基础、经停 |
| 运价条款 | 无 | 行李额、品牌运价、可退/可改及费用、是否需要护照 |
| 旅客类型 | `paxCount` 一个数字 | 每位旅客类型（ADT/CHD/INF），与 `travellerIds` 一一对应 |

### 3.2 金额、币种、税（v1）

| 缺口 | 现状 | 需要 |
| --- | --- | --- |
| **币种** | 全部字段以 `Zar` 结尾，隐含 ZAR | `amount` + `currency`（ISO 4217）；供应商原币与结算币分开存；汇率与取值时间 |
| 价格构成 | 单一 `amountZar` | 基础票价、税费明细、附加服务、服务费（TMC/平台）分开 |
| **VAT 计算错误** | `propose_cart` 对所有项按 `amount * 0.13` 计算 VAT（`lib/agents/tools.ts:720/739/756`）；南非标准增值税率为 15%，国际机票通常零税率 | VAT 取自供应商/TMC 发票，或按税务规则表计算；不能写死比例。**这是演示里就存在的数据错误，建议尽快单独修正** |
| 审批基线 | `approvedCapZar` 一个数 | 审批时的报价快照（offerId、金额、币种、有效期），用于判断再审批 |

### 3.3 订单与票据标识（v1 定字段，值为模拟）

| 缺口 | 现状 | 需要 |
| --- | --- | --- |
| **PNR / 订单号** | 一个 `reference`，被依次当作航班号、模拟 PNR、酒店确认号 | 分开：`providerOrderId`（Flight Order ID）、`recordLocator`（6 位 PNR）、航司 locator、`ticketNumbers[]`（每位旅客每张票）、EMD 号、酒店确认号 |
| 供应商标识 | `vendor` 是显示名 | `provider`（amadeus / tmc-manual / demo）、`officeId`、`carrierCode` |
| 旅客资料 | `User` 只有姓名、邮箱；证件在 `CollectionSession` 和 `passportEnc`（mock） | PNR 必填：与证件一致的姓名、出生日期、性别、联系电话、邮箱；国内航线是否要求证件号 **未确认**，以航司/TMC 要求为准 |

### 3.4 状态（v1 定义完整状态；模拟适配器只走成功与可注入的失败分支）

现有 `BookingStatus = "draft" | "held" | "confirmed" | "cancelled"`，`Trip.status` 有 `booked`。真实流程需要（建议）：

```text
quoted → priced → (price-changed → 需再审批)
       → booking-pending → booked(PNR 已建, 未出票)
       → ticketing-pending(已入出票队列) → ticketed
       → failed(带原因：售罄/价格变化/超时/被拒)
出票后：void-pending → voided；refund-pending → refunded；exchange-pending → exchanged
酒店：quoted → booked → cancelled / no-show；记录免费取消截止时间
```

另需：每次状态变化保存供应商原始响应引用（脱敏），用于对账与申诉。

### 3.5 时区与日期（v1）

- `Trip.startDate/endDate` 是日期字符串，`depTime/arrTime` 是无日期、无时区的 HH:MM。真实航段必须存 **本地时间 + IANA 时区**（或 UTC + 机场时区）。
- 报价有效期、出票时限、酒店取消截止都是带时区的时间点；审批提醒和自动过期要基于它们，而不是 `getDemoNow()`。演示的固定业务日期只能留在 demo 模式。

### 3.6 改签 / 退票 / 取消（v1 只做“变更请求”记录）

- 现有阶段只有 `cancelled` 终态和 `cancel-booking`（审批前），没有出票后的变更路径。
- v1 建议：不在应用内执行改签退票，但要有 **“变更请求”记录**（谁提、原因、TMC 处理结果、费用、新票号），并能把行程状态更新为已变更/已退。

### 3.7 异步回调与重试（v1 只建后台任务框架；回调在接供应商时做）

- 现有工具全部同步返回，`charge_card` 立即成功。
- 真实出票可能异步（进入合作方队列，几分钟到几小时后出票）；航司会发航班时刻变更；TMC 线下处理的结果需要回写。
- 需要：后台任务（轮询订单/队列或接收 TMC 回调）、Webhook 签名校验、按事件 ID 去重、出票超时告警、人工介入入口。

### 3.8 工具与运行器的接口

| 工具 | 现在的入参 → 返回 | 缺 |
| --- | --- | --- |
| `search_flights` | from/to/pax/cabin → fares（价格、时刻、BEE 等级） | 日期、时间窗、offerId、有效期、币种、条款、时区 |
| `search_hotels` | city/nights/rooms → 酒店与总价 | 日期、地理坐标/hotelId、房型、取消与担保政策、币种 |
| `propose_cart` | 由模型填写航段与价格 | 只能引用搜索返回的 offerId，**不能允许模型自填价格** |
| `reserve_flight` | tripId/vendor → 模拟 PNR | 旅客资料、offerId、幂等键、返回 order ID/PNR/出票时限 |
| `reserve_hotel` / `reserve_ground` | tripId → 模拟确认号 | 同上 |
| `charge_card` / `runner.ts` 的 `set-payment` | tripId → 固定卡尾号 4242 | v1 保持模拟，但记录结算方式字段并在界面标注；将来改为真实结算引用 |
| `onEnterStage(book)` | 本地生成 PNR、24h 持有 | 改为调用适配器；持有期取供应商值；失败要回滚/补偿 |

（CLAUDE.md 已提醒：真实接入要同时替换工具 handler 和 `runner.ts` 中重复的本地预订/付款副作用。）

---

---

## 4. 非功能前置条件：什么时点必须到位

里程碑：**M1** 基础设施与身份（可部署、可登录、数据入库）；**M2** 参考数据与通知接入、流程端到端可用；**M3** v1 发布（试点用户正式使用）；**M4 以后** 真实交易供应商（第 7 节）。

| 条件 | 最晚时点 | 说明 |
| --- | --- | --- |
| 数据库（Postgres） | **M1** | store 接口不变，换实现；事务、迁移、种子分离；备份与恢复演练。JSON 文件只留给 `npm run demo` 与测试 |
| 登录 | **M1** | 邀请制；`actorId` 不再来自请求体。演示角色切换只在 demo 模式保留 |
| 服务端角色权限 | **M1** | 审批只能由指派审批人执行；代订授权服务端校验；管理员操作单独权限；越权记审计 |
| 多租户隔离 | M1 建模，**M3 前**有测试 | 所有表带 `orgId`，查询层强制过滤；跨租户访问测试 |
| 部署（预发布 + 生产） | **M1** | 环境变量与密钥分离；预发布环境自动部署主干 |
| CI | **M1** | 类型检查、单元/契约、demo 回归每个 PR 必跑；Playwright 在 M2 起成为门禁 |
| 幂等 | **M2** | 所有改变状态的接口带幂等键（现有 expectedStage 之外）；邮件发送按事件去重 |
| 后台任务 | **M2** | 报价过期、审批超时提醒、汇率每日刷新、参考数据定期导入；失败告警 |
| 补偿 | M4 前（真实交易） | v1 模拟预订无外部副作用，补偿逻辑可在接真实供应商前完成；但状态机要先留出 failed/补偿状态 |
| 审计外存 | M3 | 现有哈希链保留，另写只追加存储 |
| POPIA | **M1**（处理真实员工数据之时） | 指定信息官并登记；告知与目的限定；最小化收集；证件信息加密、访问留痕；保留期限；跨境传输（服务器或邮件服务在境外）需有合法依据；泄露通知流程。具体义务需法务确认 |
| PCI DSS | v1 不适用 | v1 不收卡、不存卡号；界面不得出现卡号输入框。M4 选定支付方式时再定范围 |
| 开源数据合规 | **M2** | “数据来源”页集中署名（OSM/ODbL、Overture 各提供方、OpenFreeMap、Frankfurter 等）；记录每份导入数据的来源、许可、下载时间 |
| 监控 | M2 | 错误率、外部数据刷新状态、邮件投递失败；`/api/health` 显示每个来源的模式与最后刷新时间 |
| 真实模型的数据外发 | 开启前 | 默认关闭；开启前做脱敏与供应商数据处理协议 |

---

## 5. 待办（按新方向重排，含并行与依赖）

规模：S ≈ 1–3 天，M ≈ 1–2 周，L ≈ 3 周以上（一名工程师，含测试）。
角色：**执行者**（可多名）、**测试**、**页面优化**。编号前缀是建议的并行工作线。

### 5.1 工作线与并行关系

```text
线 A 基础设施   A1 数据库 ──► A2 部署 ──► (A3 CI 可与 A1 并行)
线 B 身份权限            A1 ──► B1 登录 ──► B2 服务端权限 ──► B3 租户隔离
线 C 数据模型   C1 VAT 修正（独立） · C2 适配层(进行中) ──► C3 模型扩展 ──► C4 搜索补日期
线 D 参考数据   D1 机场/航司 ─┬─► D2 航线清单+生成器（需 C3）
                D3 酒店地点 ──┤   D4 汇率 · D5 节假日/时区（互相独立）
                              └─► D6 数据来源页与演示快照
线 E 通知/任务  A1 + B1 ──► E1 邮件 ──► E2 后台任务（也需 D4、C3）
线 F 页面       B2 ──► F1 角色化页面；F2 模拟标注（随时可做）；D3 ──► F3 地图；B1 ──► F4 旅客资料
线 G 测试       G1 Playwright 主流程（现在就可做）──► G2 权限/越权（需 B2）──► G3 CI 门禁（需 A3）
```

**现在就能并行开工（无前置）：** A1、A3、C1、C2（进行中）、D1、D3、D4、D5、F2、G1。
**硬依赖链（决定工期）：** A1 → B1 → B2 → B3 → M3 发布；C2 → C3 → C4 / D2 → 流程端到端。

### 5.2 待办清单

| # | 待办 | 目标 | 验收标准 | 依赖 | 可并行 | 规模 | 角色 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Postgres 持久化 | 多人并发、可备份 | `lib/db/store.ts` 接口不变；事务、迁移脚本、种子分离；备份恢复演练记录；`npm run demo` 与测试仍可用 JSON/内存 | Q2（托管商） | 是 | L | 执行者 |
| A2 | 预发布 + 生产部署 | 可访问的真实环境 | 主干合并自动部署预发布；生产手动发布；密钥只在平台密钥存储；健康检查可用 | A1、Q2 | 与 B 线并行 | M | 执行者 |
| A3 | CI 流水线 | 每个 PR 自动验证 | GitHub Actions 跑 `npm test` 与构建；失败阻止合并；不使用任何真实密钥、不访问外网 | — | 是 | S | 测试 |
| B1 | 登录 | 真实身份 | 邀请制注册、登录、登出、会话过期；未登录访问 API 返回 401；demo 模式保留角色切换 | A1、Q3 | — | M | 执行者 |
| B2 | 服务端角色权限 | 去掉请求体 actorId | 非指派审批人审批返回 403 并记审计；代订授权服务端校验；管理员接口独立权限 | B1 | — | M | 执行者 |
| B3 | 租户隔离 + 管理员用户管理 | 防串数据、可运营 | 所有查询带 orgId；跨租户 API 测试全部被拒；管理员可邀请/停用用户、改角色、维护成本中心和审批阈值 | B2 | 与 F1 并行 | M | 执行者 + 页面优化 |
| C1 | 修正 VAT 计算 | 去掉写死的 13% | 按规则表（南非标准 15%、国际机票零税率）计算；单元测试覆盖；演示金额更新并在 demo 回归中断言 | — | 是 | S | 执行者 |
| C2 | 供应商适配层（进行中） | 运行器只依赖接口 | `demo` 实现通过契约测试；`runner.ts` 不再直接生成 PNR/付款记录 | — | 是 | M | 执行者（当前会话） |
| C3 | 数据模型扩展 | 为真实数据和未来供应商定形 | 按第 3 节加入 offerId、有效期、币种、带时区的 segments、订单/PNR/票号分离、新状态；旧记录迁移；demo 回归全绿 | C2 | 与 A/B/D1/D3 并行 | M | 执行者 |
| C4 | 搜索补日期与时间窗 | 搜索能表达真实需求 | `search_flights`/`search_hotels` 必填日期；brief 的到达/出发约束传入并过滤；`propose_cart` 只接受搜索返回的 offerId | C3 | 与 D2 并行 | S | 执行者 |
| D1 | 机场/城市导入 + 航司清单 | 真实参考目录 | 导入脚本下载 OurAirports、校验、写库；南非与现有演示城市全部可解析；航司清单（人工）入仓库；演示快照随仓库提交 | 导入可先写独立表，入主库需 A1 | 是 | M | 执行者 |
| D2 | 真实航线清单 + 确定性生成器 | 航班基于真实航线 | 仓库内航线清单（南非国内主干 + 现有国际演示航线）；`inventory-gen.ts` 只为清单中的航线生成；生成结果带“模拟”标记；固定场景报价（如开普敦 R 29,860）不变 | D1、C3 | 与 C4 并行 | M | 执行者 |
| D3 | 酒店地点导入（Overture） | 真实酒店名称与坐标 | 南非主要城市酒店导入，记录来源 ID 与许可；统计覆盖量写入文档；房价模拟并标注 | — | 是 | M | 执行者 |
| D4 | 汇率（Frankfurter） | 真实参考汇率 | 服务端每日拉取（指定 ECB）入库；失败用上次值并告警；换算结果保存汇率/来源/时间；demo 用固定快照 | 入库需 A1 | 是 | S | 执行者 |
| D5 | 节假日与时区 | 正确的日期与 SLA | 南非法定假日本地表（含周日顺延）与 Nager.Date 年度核对脚本；机场时区入库；行程时间按机场本地时区显示；审批 SLA 跳过假日 | — | 是 | S | 执行者 |
| D6 | 数据来源页与署名 | 开源合规 | 页面列出每个来源、许可、更新时间；地图署名；`/api/health` 显示各来源模式与刷新时间 | D1、D3、D4 | — | S | 页面优化 |
| E1 | 邮件通知 | 真实通知 | 审批待办、审批结果、预订确认（标注模拟）、失败四类邮件；按事件去重；投递失败可查与重试；测试环境不真发 | A1、B1、Q4 | 与 D 线并行 | M | 执行者 |
| E2 | 后台任务 | 不靠人盯 | 报价过期、审批超时提醒、汇率刷新、参考数据定期导入；任务失败告警 | E1、D4、C3 | — | M | 执行者 |
| F1 | 角色化页面 | 每个角色只看到自己的工作 | 员工“我的行程”、审批人“待我审批”（含金额、政策、剩余时间）、财务“订单与导出”、管理员“用户与配置”；真实模式隐藏演示角色切换与设计参考页 | B2 | 与 B3 并行 | M | 页面优化 |
| F2 | 模拟部分标注 | 不误导用户 | 航班时刻/价格、预订号、付款、OCR、VAT 申报、入账每处有统一“模拟”标识；可由配置统一开关 | — | 是 | S | 页面优化 |
| F3 | 地图 | 酒店与会场位置 | MapLibre + OpenFreeMap；显示酒店与目的地；署名正确；离线演示时降级为静态图或列表 | D3 | — | S | 页面优化 |
| F4 | 旅客资料与证件 | 资料齐全且合规 | 姓名、出生日期、电话、邮箱、证件；敏感字段加密与访问留痕；POPIA 告知文案 | B1、C3 | — | M | 执行者 + 页面优化 |
| G1 | Playwright 主流程回归（进行中） | 防回退 | 三种审批路径、价格变化再审批、费用流程；demo 模式下稳定运行 | — | 是 | M | 测试（当前会话） |
| G2 | 权限与租户回归 | 证明越权被拒 | 多账号登录用例：越权审批、跨租户访问、未登录访问 | B2、B3 | — | M | 测试 |
| G3 | CI 门禁与预发布冒烟 | 合并即验证 | Playwright 接入 CI；预发布部署后自动冒烟（登录 + 一条完整链路） | A2、A3、G1 | — | S | 测试 |

**建议的人员分配（供架构师参考）：** 执行者 1：A1 → B1 → B2 → B3；执行者 2：C2（在做）→ C3 → C4 → D2；执行者 3：D1、D3、D4、D5（参考数据整条线，互不依赖）→ E1 → E2；测试：G1（在做）→ A3 → G2 → G3；页面优化：F2 → F1 → D6 → F3，F4 与执行者合作。C1 体量小，谁先空闲谁做。

---

## 6. 需要负责人决定的问题

**Q1. 是否接受“参考数据真实 + 航班时刻/价格模拟”作为 v1？**
建议：**接受。** 没有可免费商用的时刻与价格来源（第 2.2 节）。航线和机场真实已足以让流程可信；价格模拟并标注。

**Q2. 部署平台与数据库托管、区域。**
建议：选一个同时提供托管 Postgres 与自动预览部署的平台，**数据库优先放南非或就近区域**以降低 POPIA 跨境论证成本。具体托管商由执行者比较后报你决定（本次未调研，区域可用性未确认）。

**Q3. 登录方式。**
建议：**v1 用邮箱魔法链接 + 可选 Google/Microsoft SSO**，邀请制，不开放自助注册。企业客户通常要求 SSO，但魔法链接最快上线。

**Q4. 邮件服务商。**
建议：选一家有事务邮件 API、投递回执和南非/欧盟数据处理条款的服务商；预发布环境只发到白名单地址。本次未调研。

**Q5. 是否为航班参考数据付费（AeroDataBox Starter，约 US$19/月起可商用）？**
建议：**v1 不买。** 等试点反馈“需要看到真实航班号/时刻”再开；它只给时刻，不给价格。

**Q6. v1 是否开启真实大模型？**
建议：**默认关闭，规则解析器为主。** 开启前完成脱敏与数据处理协议。

**Q7. 试点对象。**
建议：先用 **内部团队或一家友好企业** 做 M3 试点，真实账号、真实审批，交易部分模拟。试点期间同步收集“真实交易最需要哪一块”的反馈，决定第 7 节的先后。

**Q8. 再审批阈值与报价有效期策略。**
建议：v1 改为企业级配置（默认 5%）；报价有效期由生成器给出，审批页显示剩余时间，为将来接供应商的真实有效期做准备。

---

## 7. 后期接入备忘：Amadeus（2026-12-03 已查到的结论）

负责人已决定 Amadeus 放到最后。以下保留已核实的结论，未查完的部分不再深入。

**接入方式。** Amadeus for Developers 首页公告：自助（Self-Service）门户已于 **2026-07-17** 下线，网站仅为 Enterprise API Portal（[首页](https://developers.amadeus.com/)）。Amadeus 声明 Enterprise Portal 和 API 继续完整提供（[声明](https://amadeus.com/en/industry-messaging/statement-regarding-amadeus-for-developers-portal)）。Enterprise 为申请制：经 [amadeus.com 联系表单](https://amadeus.com/en/contact) 申请，需实施费和月费，签 NDA 后报价（[官方 FAQ，已归档](https://github.com/amadeus4dev/developer-guides/blob/master/docs/faq.md)），获批后在 Enterprise 沙箱测试（[Enterprise 页](https://developers.amadeus.com/enterprise)）。官方指南仓库与 Node SDK 已在 GitHub 归档。获批周期未确认。

**机票接口。** 搜索 Flight Offers Search / Master Pricer（[Search & Shopping](https://developers.amadeus.com/enterprise/category/air/api/search-and-shopping)）；核价 Flight Offers Price；下单 Flight Order Create（REST，目录条目未找到）或 Air Sell From Recommendation + PNR Add Multi Elements（SOAP，[Booking Management](https://developers.amadeus.com/enterprise/category/booking-management)）；出票 Flight Order Issue / Issue e-Ticket；作废、退票、改签有对应 SOAP 接口（[Ticketing](https://developers.amadeus.com/enterprise/category/air/api/ticketing)）。Enterprise 目录以 SOAP 为主。

**出票资质。** 官方 FAQ：自行出票需 IATA（或 ARC）资质，仅 Enterprise 提供；否则须与 consolidator 签约由其出票，出票后改签退票由 consolidator 处理（[FAQ](https://github.com/amadeus4dev/developer-guides/blob/master/docs/faq.md)、[术语表](https://github.com/amadeus4dev/developer-guides/blob/master/docs/glossary.md)）。Enterprise 下能否经 consolidator 出票未确认。

**酒店。** Hotel Multi-Single Availability → Hotel Enhanced Pricing → Hotel Sell（SOAP，[Hotel](https://developers.amadeus.com/enterprise/category/hotel)）。

**支付。** Amadeus **不提供向企业/员工收款**：官方 FAQ 写明向客户收款不在 API 内，需第三方支付网关。Enterprise 的 Payments by Outpayce 只有生成虚拟卡（Generate Virtual Card、Get Virtual Credit Card，SOAP），用于向航司/酒店付款（[Payments by Outpayce](https://developers.amadeus.com/enterprise/category/payments-by-outpayce)）；另有 Create Form Of Payment 在 PNR 写入付款方式。因此“支付用 Amadeus”只能理解为 PNR 中由出票方处理的付款方式，收款仍需另选方案（企业月结 / TMC 发票、本地收单机构等）。

**南非覆盖（部分核实）。** Airlink 2020 年采用 Amadeus Altéa 系统并独立出票（[新闻稿](https://amadeus.com/en/newsroom/press-releases/airlink-and-amadeus-partner-to-boost-growth)，已核对）；FlySafair、LIFT、Tourvest 相关信息来自搜索摘要，未核对；SAA 等其他航司与南非酒店数量未确认。Amadeus 自有企业差旅产品 Cytric 经南非 TMC 销售，是潜在竞品。

**接入时的建议路线（留给 M4 决策）：** 先借南非 TMC/consolidator 的 Amadeus 接入与出票资质，企业与 TMC 月结、平台不收卡；同时以自身名义申请 Enterprise 沙箱。第 3 节的数据模型扩展（C3）在 v1 完成后，接入时主要工作集中在适配器、异步出票、补偿与对账。

---

## 附：本次查阅的来源

开源/免费数据：
- OurAirports：https://ourairports.com/data/ 、https://ourairports.com/about.html 、https://github.com/davidmegginson/ourairports-data
- OpenFlights：https://openflights.org/data.php
- OpenSky REST：https://openskynetwork.github.io/opensky-api/rest.html （条款页 403，未读）
- AviationStack：https://aviationstack.com/pricing
- AeroDataBox：https://aerodatabox.com/pricing 、https://aerodatabox.com/terms
- Overture Maps 署名与许可：https://docs.overturemaps.org/attribution/
- Foursquare OS Places：https://docs.foursquare.com/data-products/docs/access-fsq-os-places
- OpenStreetMap 版权：https://www.openstreetmap.org/copyright
- Overpass API：https://wiki.openstreetmap.org/wiki/Overpass_API
- Nominatim 使用政策：https://operations.osmfoundation.org/policies/nominatim/
- OSM 瓦片政策：https://operations.osmfoundation.org/policies/tiles/
- OpenFreeMap：https://openfreemap.org/
- Geoapify 定价：https://www.geoapify.com/pricing/
- Frankfurter：https://frankfurter.dev/ 、https://frankfurter.dev/currencies/ 、https://frankfurter.dev/license/
- ECB 参考汇率：https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html
- ExchangeRate-API：https://www.exchangerate-api.com/docs/free 、https://www.exchangerate-api.com/terms
- SARB 历史汇率：https://www.resbank.co.za/en/home/what-we-do/statistics/key-statistics/selected-historical-rates
- Nager.Date：https://nagerholidays.com/Api 、https://github.com/nager/Nager.Date
- date-holidays：https://github.com/commenthol/date-holidays
- Calendarific：https://calendarific.com/pricing
- IANA tz：https://www.iana.org/time-zones 、https://github.com/eggert/tz/blob/main/LICENSE
- timezone-boundary-builder：https://github.com/evansiroky/timezone-boundary-builder
- Wikidata 授权（未打开核对）：https://www.wikidata.org/wiki/Wikidata:Licensing

Amadeus 相关来源见第 7 节正文链接。

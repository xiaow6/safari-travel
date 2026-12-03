# Safiri AI 真实产品 v1：范围、顺序与前置条件

> 作者：产品经理（并行子对话）。日期：2026-12-03。
> 状态：**提案，等待负责人拍板**（第 7 节）。本文只写结论和依据，不代表已实现。
> 调研时点：Amadeus 相关内容均于 2026-12-03 在官方页面查阅，第 2 节逐条附链接；查不到的标“未确认”。

## 0. 一页结论

**v1 建议范围（一句话）：** 让一家南非试点企业的员工、审批人和财务，在真实登录与权限下，完成 **南非国内机票“搜索 → 审批 → 预订出票”** 这一条路径，由持有 Amadeus 接入与 IATA 出票资质的合作方（TMC / consolidator）出票并与企业月结；平台本身 **不收卡、不代收款**。酒店作为 v1 后段的可选项，费用/VAT/入账、通知、OCR 保持现有演示实现，不对外宣称“真实”。

**调研中最影响计划的三个发现：**

1. **Amadeus Self-Service 已经关闭。** developers.amadeus.com 首页公告：自助门户已于 **2026-07-17** 下线，网站现在只服务 Enterprise API Portal；官方指南仓库和 SDK 已在 GitHub 归档。现在新接入方只能走 **Enterprise**：通过 amadeus.com 联系表单申请、签 NDA 后才报价，有实施费和月费，审批通过后才拿到 Enterprise 沙箱。AI-PRD 里写的“v1 用 Amadeus self-service”已经不能走，接入时间从“几分钟拿 key”变成“商务谈判，周期未确认”。
2. **出票需要资质。** 官方 FAQ：自己出票需要 IATA（美国是 ARC）资质，且只在 Enterprise 提供；没有资质就要和 consolidator 签合同、由对方出票。我们目前两者都没有。这决定了 v1 的“预订”实际上是“我们建 PNR / 订单，合作方出票”。
3. **“支付用 Amadeus”只能部分成立。** Amadeus 没有向企业或员工收款的收单接口。官方 FAQ 写明：向客户收款“不在 API 内”，需要第三方支付网关；向 consolidator 付票款按双方约定结算。Enterprise 目录里的支付能力（Payments by Outpayce）是 **为向航司/酒店付款生成虚拟卡**（SOAP：Generate Virtual Card、Get Virtual Credit Card），以及在 PNR 里写入付款方式（Create Form Of Payment）。这需要单独的 Outpayce 商务协议和受监管的发卡合作方，适合 TMC 付供应商，而不是“企业付给我们”。

**需要负责人拍板（详见第 7 节）：** ① 自己申请 Amadeus Enterprise + IATA 资质，还是借用南非 TMC/consolidator 的 Amadeus 接入（建议后者）；② 收款方式（建议 v1 企业月结/TMC 发票，不在应用里收卡）；③ v1 是否包含酒店；④ v1 是否开启真实大模型；⑤ 试点客户与合作 TMC 由谁去谈。

---

## 1. v1 范围

### 1.1 面向谁

v1 只服务 **一家试点企业（单租户上线，但数据模型按多租户设计）**，四类角色：

| 角色 | v1 要能做的事 | v1 不做 |
| --- | --- | --- |
| 员工（出行人/代订人） | 登录；用一句话或表单提出国内出差；补全证件和联系方式；看到真实可订航班和价格；提交；收到确认的 PNR/票号和行程文件 | 自己改签退票（走 TMC 线下，系统记录结果）；国际行程 |
| 审批人（直属主管 / 部门负责人 / CFO） | 登录后只看到待自己审批的单子；看真实价格、政策结果和报价剩余有效时间；批准/拒绝；超时提醒 | 审批流可视化编辑器（v1 由管理员配置表/种子数据维护） |
| 财务 | 查看已出票订单、金额、币种、成本中心；导出月结对账清单（与 TMC 发票核对） | 真实 VAT 申报、ERP 入账、银行流水对账（保持演示） |
| 管理员 | 管理员工、角色、成本中心、审批阈值；查看审计日志 | SSO 以外的 HRIS 同步；多企业管理后台 |

### 1.2 先做真的业务线：为什么是“国内机票 搜索 → 审批 → 预订出票”

建议从任务里给的“搜索 → 审批 → 预订”单一路径开始，并把它收窄到 **南非国内航线、经济舱、1–9 人、单程/往返**。理由：

- **价值集中。** 审批关口、政策检查、审计链是现有代码里已经真实的部分，接上真实库存和出票之后，产品第一次形成“员工提需求 → 有人批 → 真的有票”的闭环。费用核对依赖真实账单，而账单依赖真实预订，先后顺序不能反。
- **外部依赖最少。** 国内机票只需 Amadeus 的搜索、核价、建 PNR 和合作方出票；不涉及签证、APIS 护照校验的跨境要求和多币种。南非国内主要航司在 Amadeus 上有内容（第 2.5 节）。
- **现金流风险最低。** 由 TMC 出票并月结，平台不垫资、不持卡，PCI 范围最小（第 4 节）。
- **酒店不放进第一个里程碑。** 酒店在 Enterprise 中是 SOAP 接口（Hotel Multi-Single Availability → Hotel Enhanced Pricing → Hotel Sell），担保/付款方式和取消政策每家不同，南非酒店覆盖量官方未给出数字（未确认）。建议作为 v1 第二阶段可选项，由负责人决定（第 7 节 Q3）。

### 1.3 v1 明确不做

| 不做 | 说明 / 现状处理 |
| --- | --- |
| 国际航线、多币种结算 | 保留演示场景（拉各斯等）；真实模式下只放开国内 |
| 平台内收卡、代收款、给员工报销打款 | 企业与 TMC 月结；不在应用中输入卡号 |
| 应用内改签、退票、作废 | 记录状态和 TMC 回传结果；操作在 TMC 线下完成 |
| 酒店（第一个里程碑） | 见 Q3；保持演示库存 |
| 地面交通、签证、保险、铁路 | 保持演示 |
| NDC、低成本航司直连、协议价/公司价 | Enterprise 合同谈定后再评估 |
| 真实 OCR、真实通知（WhatsApp/邮件以外的渠道） | 只发事务性邮件（确认、审批提醒）；OCR 维持演示 |
| VAT 申报（SARS）、ERP/总账入账、银行流水 | 保持演示，界面明确标注 |
| 多企业自助开户、计费、审批流编辑器、预算页面 | 设计参考页面不接真 |
| 移动原生 App | 响应式 Web |
| 大模型自动决策（下单、付款） | 模型最多用于需求解析与说明文字（Q4）；下单、出票只由状态机和人工关口驱动 |

---

## 2. Amadeus 能力对照（2026-12-03 查阅）

说明：自助（Self-Service）文档已从官网下线，以下“FAQ / 术语表”引用自官方仓库 `amadeus4dev/developer-guides`，该仓库于 2026-07-17 归档（只读），内容描述的是已关闭的 Self-Service 条件，**不能当作 Enterprise 的合同条款**，只用来理解行业惯例和接口分工。

### 2.1 接入方式

| 问题 | 结论 | 来源 |
| --- | --- | --- |
| 现在对新接入方开放哪种 | **只有 Enterprise。** 首页公告：自助门户已于 7 月 17 日下线，网站仅为 Enterprise API Portal | [developers.amadeus.com 首页](https://developers.amadeus.com/) |
| Amadeus 官方表态 | 2026-02-09 媒体报道后，Amadeus 声明 Enterprise Portal 和 Enterprise APIs 继续完整提供；声明未提及 Self-Service 的恢复 | [Statement regarding Amadeus for Developers portal](https://amadeus.com/en/industry-messaging/statement-regarding-amadeus-for-developers-portal) |
| 停止新注册的时间 | 二手来源称 2026 年 3 月暂停新注册、7 月 17 日停用全部自助 key；**官方页面未见注册暂停的具体日期，未确认** | [PhocusWire 报道](https://www.phocuswire.com/amadeus-shut-down-self-service-apis-portal-developers)（官方声明证实了 2 月 9 日报道存在）|
| SDK / 指南 | GitHub 上 `amadeus4dev/developer-guides` 已归档，最后推送 2026-07-17；`amadeus4dev/amadeus-node` 已归档 | [developer-guides](https://github.com/amadeus4dev/developer-guides)、[amadeus-node](https://github.com/amadeus4dev/amadeus-node) |
| 如何申请 Enterprise | 首页“Get started with enterprise APIs”指向 amadeus.com 联系表单，按业务领域（Travel Sellers 等）选择；顾问协助选型 | [amadeus.com/en/contact](https://amadeus.com/en/contact)、[Enterprise 页](https://developers.amadeus.com/enterprise) |
| 费用 | 需实施费和月费；签 NDA 后才披露价格；“有特殊要求，视市场和功能而定” | [官方 FAQ（已归档）](https://github.com/amadeus4dev/developer-guides/blob/master/docs/faq.md) “Self-Service vs Enterprise” 节 |
| 测试环境 | Enterprise 页面写“申请访问 100 多个 Enterprise API，并直接在 Enterprise APIs sandbox 中测试”。沙箱需在访问申请获批后开通；**获批周期、沙箱数据范围未确认** | [Enterprise 页](https://developers.amadeus.com/enterprise) |
| 接口形态 | Enterprise 目录以 **SOAP** 为主，少量 REST（Flight Offers Search / Price、Flight Order Issue 等） | 见下表各分类页 |

**影响：** 原 AI-PRD 第 11 节“GDS: Amadeus self-service for v1”作废。没有公开的自助沙箱可用于 PoC，执行者在拿到 Enterprise 沙箱之前只能按官方接口文档建模，不能联调。

### 2.2 机票：搜索、核价、下单、出票

| 环节 | Enterprise 接口（官方目录名称） | 形态 | 来源 |
| --- | --- | --- | --- |
| 搜索 | Flight Offers Search；或 Master Pricer Travelboard Search / Calendar Search / Expert Search | REST / SOAP | [Search & Shopping](https://developers.amadeus.com/enterprise/category/air/api/search-and-shopping) |
| 可售座位 | Flight Availabilities Search；Mult Availability | REST / SOAP | 同上 |
| 核价 | **Flight Offers Price**（“验证 Flight Offers Search 返回的票价，并提供附加服务和付款信息细节”）；品牌运价 Branded Fares Upsell | REST | 同上 |
| 下单（建 PNR） | REST 路线：Flight Order Create（Ticketing 页 Flight Order Issue 的描述中提到；**其独立目录条目本次未找到，未确认所在分类**）。SOAP 路线：Air Sell From Recommendation + PNR Add Multi Elements | REST / SOAP | [Ticketing](https://developers.amadeus.com/enterprise/category/air/api/ticketing)、[Booking Management](https://developers.amadeus.com/enterprise/category/booking-management) |
| 定价记录 | Create TST From Pricing；Display TST | SOAP | [Ticketing](https://developers.amadeus.com/enterprise/category/air/api/ticketing) |
| 付款方式写入 PNR | Create Form Of Payment（“在 PNR 或定价记录中加入 FP 元素，可选执行卡授权”） | SOAP | [Booking Management](https://developers.amadeus.com/enterprise/category/booking-management) |
| 出票 | **Flight Order Issue**（“对 Flight Order Create 建立的 PNR 为全服务航司出票”）；Issue e-Ticket；Issue combined e-ticket and EMD | REST / SOAP | [Ticketing](https://developers.amadeus.com/enterprise/category/air/api/ticketing) |
| 作废 / 退票 / 改签 | Void package；Init Refund / Process Refund / ATC Refund；Check Eligibility、ATC Master Pricer、Informative Repricing、Confirmed pricing（Amadeus Ticket Changer） | SOAP | 同上 |
| 订单查询 | Display Itinerary；E-document display and history display | SOAP | 同上 |

**出票资质：**

- 官方 FAQ：“IATA 或 ARC 资质（视市场）是自行出票的必要条件，且该选项只在 Enterprise 提供”；自助模式下必须与 consolidator 合作出票。——[FAQ “Do I need an IATA license?”](https://github.com/amadeus4dev/developer-guides/blob/master/docs/faq.md)
- 官方术语表：建 PNR 只是预留座位，“航司收到付款、出票后预订才完成”；与 consolidator 合作时需要 EOS 协议、Owner/Receiver Office ID 和队列号，部分 consolidator 要求特定备注触发自动出票。——[glossary.md](https://github.com/amadeus4dev/developer-guides/blob/master/docs/glossary.md)
- 官方 FAQ（自助条件）：出票后的改签、退票须联系 consolidator 处理，且收费；未出票前可取消。——同上 FAQ “How can I modify my booking once the ticket is issued?”
- **Enterprise 下没有 IATA 资质、通过 consolidator 出票是否被接受，未确认**，需在商务沟通中确认。南非 IATA 代理人认证要求见 [IATA 南非国家要求页](https://www.iata.org/en/services/travel-agency-program/accreditation-travel/country-requirements/a52w0000000fxohaaq/pax/)；具体财务担保门槛本次未核对，未确认。

### 2.3 酒店：搜索与预订

| 环节 | Enterprise 接口 | 来源 |
| --- | --- | --- |
| 搜索可订房 | Hotel Multi-Single Availability（多酒店 + 单酒店可用性） | [Hotel](https://developers.amadeus.com/enterprise/category/hotel) |
| 房价详情/核价 | Hotel Enhanced Pricing | 同上 |
| 预订 | Hotel Sell（“预订 Amadeus 及非 GDS 内容的客房”） | 同上 |

补充：已下线的自助 Hotel Booking API 当时“只支持信用卡付款”，各酒店接受的付款方式在 `acceptedPayments` 中返回（[FAQ](https://github.com/amadeus4dev/developer-guides/blob/master/docs/faq.md) “What type of payments are supported?”）。Enterprise 酒店的担保与付款规则 **未确认**。

### 2.4 支付：Amadeus 实际能提供什么

| 能力 | 结论 | 来源 |
| --- | --- | --- |
| 向企业/员工收款（收单） | **没有。** 官方 FAQ：应用方向客户收款“不包含在 API 中”，建议使用第三方支付网关 | [FAQ “How does payment work when I book a flight?”](https://github.com/amadeus4dev/developer-guides/blob/master/docs/faq.md) |
| 向 consolidator / 航司付票款 | 由应用方与 consolidator 自行约定 | 同上 |
| 自助接口中可直接用的支付接口 | **没有**（自助已下线；在下线前也没有独立支付 API，只有订单里的付款信息字段） | 同上；[首页公告](https://developers.amadeus.com/) |
| Enterprise：Payments by Outpayce | 目录列出 2 个 SOAP 接口：**Generate Virtual Card**（生成 Amadeus 提供的各类虚拟卡）、**Get Virtual Credit Card**（旅行社独立生成虚拟信用卡，不挂 PNR）；页面称面向 Travel Sellers 的支付编排 | [Payments by Outpayce](https://developers.amadeus.com/enterprise/category/payments-by-outpayce) |
| Payout B2B Wallet | 目录中有此分类，未登录访问提示“无权限查看”，**内容未确认** | [Enterprise 目录](https://developers.amadeus.com/enterprise) |
| B2B Wallet 的性质 | Amadeus 称 B2B Wallet 是技术方案，金融服务由各国受监管的金融机构提供；用于旅行社向航司、酒店付款 | [B2B Wallet 产品页](https://amadeus.com/en/business-function/payments/b2b-wallet) |
| 在 PNR 写入付款方式 | Create Form Of Payment，可选卡授权 | [Booking Management](https://developers.amadeus.com/enterprise/category/booking-management) |
| 是否支持南非发卡/ZAR 虚拟卡 | **未确认** | — |

**结论（要明确写给负责人）：** “支付用 Amadeus”在字面意义上走不通——Amadeus 不替我们向企业收钱。它能做的是：① 在 PNR 里登记付款方式（如企业的 lodged card / BTA，由出票方处理）；② 通过 Outpayce 生成虚拟卡去付航司/酒店。两者都要求 Enterprise 合同，虚拟卡还要求 Outpayce 协议和受监管发卡方，并把我们带进卡数据处理范围。

**备选（建议按顺序）：**

1. **企业月结 / TMC 发票（建议 v1 采用）。** 合作 TMC 用企业在其处登记的付款方式（BTA/lodged card 或授信）出票，月底向企业开票；Safiri 只记录订单与金额，提供对账清单。平台不接触卡数据。
2. **企业卡写入 PNR 的 FOP。** 卡由企业在 TMC 或发卡行侧登记，Safiri 只传引用（token / 卡档案 ID），不传卡号。需要 Enterprise 下 Create Form Of Payment 和 TMC 配合，**卡档案引用的具体机制未确认**。
3. **本地支付机构收单（Peach Payments / Stitch / Yoco 等，AI-PRD 原列）。** 适用于将来面向中小企业“先付后订”的模式；v1 不建议，因为会让平台成为商户、承担退款与拒付。各家与 Amadeus 的集成情况 **未调研，未确认**。
4. **Outpayce 虚拟卡。** 只在我们自己成为出票方（拿到 IATA + Enterprise）之后才有意义，放到 v2 以后。

### 2.5 南非 / 非洲覆盖

| 项 | 能查到的 | 来源 / 状态 |
| --- | --- | --- |
| Airlink（约翰内斯堡为基地） | 2020-11 采用 Amadeus Altéa 乘客服务系统（库存、出票、收益等），已独立出票 | [Amadeus 新闻稿](https://amadeus.com/en/newsroom/press-releases/airlink-and-amadeus-partner-to-boost-growth)（已打开核对）|
| FlySafair | 航司页面称以 FA 代码在 Amadeus、Galileo、Sabre 销售 | [FlySafair on the GDS](https://content.flysafair.co.za/travel-tools/travel-management-information/flysafair-on-the-gds)（搜索结果摘要，页面打开时被重定向，**未直接核对**）|
| LIFT | Amadeus 与 LIFT 签分销协议 | [Amadeus 新闻稿](https://amadeus.com/en/newsroom/press-releases/amadeus-inks-new-distribution-agreement-with-lift)（搜索结果摘要，未打开核对）|
| Mango | 曾与 Amadeus 签内容协议；该航司当前运营状态 **未确认**，不应计入覆盖 | 搜索结果 |
| SAA、Kenya Airways、Ethiopian 等 | 本次未找到官方说明，**未确认** | — |
| 南非酒店数量 | 官方未给出南非或非洲酒店数，**未确认**（二手来源称自助酒店预订覆盖全球 15 万家，不能代表 Enterprise） | — |
| 本地 TMC 生态 | Amadeus 与南非 TMC Tourvest 有合作（含 cytric）；Amadeus 在南部非洲设有办公室 | [Tourvest 新闻稿](https://amadeus.com/en/newsroom/press-releases/tourvest-and-amadeus-strengthen-partnership)（搜索结果摘要，年份较早）|
| 竞品提示 | Amadeus 自有企业差旅产品 **Cytric**（预订 + 报销），在南非经 TMC 提供 | [Cytric 产品页](https://amadeus.com/en/cytric/products/business-travel-booking) |

**建议：** 接入前请 Amadeus 南非或合作 TMC 提供一份国内主要航线（JNB–CPT、JNB–DUR、CPT–DUR）的承运人覆盖和可出票运价类型清单，作为 v1 验收基线。

---

## 3. 差距清单：现有数据结构 vs 真实供应商

以下对照 `lib/db/schema.ts`（`Trip`、`BookingLeg`）与 `lib/agents/tools.ts` 的工具入参/返回。执行者正在抽供应商适配层，本节只列“缺什么”，字段名为建议。

### 3.1 搜索与报价

| 缺口 | 现状 | 需要 |
| --- | --- | --- |
| **搜索没有日期** | `search_flights` 入参只有 `from`、`to`、`paxCount`、`cabin`；`search_hotels` 只有 `city`、`nights`、`rooms` | 出发日期、返程日期、入住/离店日期；可选出发/到达时间窗（brief 里已有 `arriveByLocal`/`departByLocal` 但没传到搜索） |
| 报价标识 | 结果只有 `flightCode`、价格；`propose_cart` 把 `flightCode` 写进 `reference` | `offerId` + 原始报价快照（核价、下单都要带回原 offer） |
| **报价有效期** | 无；只有下单后的 `heldUntil`，固定 24h（`HOLD_TTL_MS`） | `quotedAt`、`priceValidUntil`（核价结果）、`lastTicketingDate`（航司出票时限）；`heldUntil` 应取供应商返回值，而不是常量 |
| 航段结构 | 一个 leg 只有 `from`、`to`、`depTime`、`arrTime`（HH:MM 字符串） | `segments[]`：承运/实际承运航司、航班号、出发/到达机场与航站楼、**带时区的出发/到达时间**、舱位代码、运价基础、经停 |
| 运价条款 | 无 | 行李额、品牌运价、可退/可改及费用、是否需要护照 |
| 旅客类型 | `paxCount` 一个数字 | 每位旅客类型（ADT/CHD/INF），与 `travellerIds` 一一对应 |

### 3.2 金额、币种、税

| 缺口 | 现状 | 需要 |
| --- | --- | --- |
| **币种** | 全部字段以 `Zar` 结尾，隐含 ZAR | `amount` + `currency`（ISO 4217）；供应商原币与结算币分开存；汇率与取值时间 |
| 价格构成 | 单一 `amountZar` | 基础票价、税费明细、附加服务、服务费（TMC/平台）分开 |
| **VAT 计算错误** | `propose_cart` 对所有项按 `amount * 0.13` 计算 VAT（`lib/agents/tools.ts:720/739/756`）；南非标准增值税率为 15%，国际机票通常零税率 | VAT 取自供应商/TMC 发票，或按税务规则表计算；不能写死比例。**这是演示里就存在的数据错误，建议尽快单独修正** |
| 审批基线 | `approvedCapZar` 一个数 | 审批时的报价快照（offerId、金额、币种、有效期），用于判断再审批 |

### 3.3 订单与票据标识

| 缺口 | 现状 | 需要 |
| --- | --- | --- |
| **PNR / 订单号** | 一个 `reference`，被依次当作航班号、模拟 PNR、酒店确认号 | 分开：`providerOrderId`（Flight Order ID）、`recordLocator`（6 位 PNR）、航司 locator、`ticketNumbers[]`（每位旅客每张票）、EMD 号、酒店确认号 |
| 供应商标识 | `vendor` 是显示名 | `provider`（amadeus / tmc-manual / demo）、`officeId`、`carrierCode` |
| 旅客资料 | `User` 只有姓名、邮箱；证件在 `CollectionSession` 和 `passportEnc`（mock） | PNR 必填：与证件一致的姓名、出生日期、性别、联系电话、邮箱；国内航线是否要求证件号 **未确认**，以航司/TMC 要求为准 |

### 3.4 状态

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

### 3.5 时区与日期

- `Trip.startDate/endDate` 是日期字符串，`depTime/arrTime` 是无日期、无时区的 HH:MM。真实航段必须存 **本地时间 + IANA 时区**（或 UTC + 机场时区）。
- 报价有效期、出票时限、酒店取消截止都是带时区的时间点；审批提醒和自动过期要基于它们，而不是 `getDemoNow()`。演示的固定业务日期只能留在 demo 模式。

### 3.6 改签 / 退票 / 取消

- 现有阶段只有 `cancelled` 终态和 `cancel-booking`（审批前），没有出票后的变更路径。
- v1 建议：不在应用内执行改签退票，但要有 **“变更请求”记录**（谁提、原因、TMC 处理结果、费用、新票号），并能把行程状态更新为已变更/已退。

### 3.7 异步回调与重试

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
| `charge_card` / `runner.ts` 的 `set-payment` | tripId → 固定卡尾号 4242 | v1 改为“记录结算方式与 TMC 发票引用”，不扣卡 |
| `onEnterStage(book)` | 本地生成 PNR、24h 持有 | 改为调用适配器；持有期取供应商值；失败要回滚/补偿 |

（CLAUDE.md 已提醒：真实接入要同时替换工具 handler 和 `runner.ts` 中重复的本地预订/付款副作用。）

---

## 4. 非功能前置条件：什么时点必须到位

时点用第 5 节的里程碑表示：**M1** 试点可登录使用（仍用演示/人工履约）；**M2** 接入 Amadeus 沙箱的真实搜索核价；**M3** 生产环境建 PNR 并由合作方出票（第一笔真钱）。

| 条件 | 最晚时点 | 说明 |
| --- | --- | --- |
| 登录（SSO 或邮箱 + MFA） | **M1** | 一旦有试点企业的真实员工数据就必须有；`actorId` 不能再来自请求体 |
| 服务端角色权限 | **M1** | 审批只能由被指派的审批人执行；代订授权校验；管理员操作单独权限。演示角色切换只在 demo 模式保留 |
| 多租户隔离 | M1 建模，**M3 前**强制 | v1 只有一家企业，但所有表带 `orgId`，查询层强制过滤；第二家客户上线前必须有隔离测试 |
| 数据库（Postgres，南非区域优先） | **M1** | 单进程 JSON 文件不能承载多人并发与真实数据；需要迁移脚本、备份、恢复演练。`schema.ts` 注释原计划 Neon af-south-1，可作为候选，**区域可用性未确认** |
| 审计日志外存 | M1 | 现有哈希链保留；另写入只追加存储，保证管理员不可改 |
| 幂等 | **M3 前** | 建单、出票、取消、TMC 回调都带幂等键；重复点击、重试不产生第二个 PNR 或第二张票 |
| 补偿 / 失败恢复 | **M3 前** | 建 PNR 成功但出票失败 → 自动取消或转人工；价格变化 → 回到审批；超时 → 查询后再决定，不盲目重试 |
| 后台任务与告警 | M3 前 | 报价/出票时限、队列轮询、回调处理；出票失败、积压告警到值班人 |
| 密钥管理 | M2 | Amadeus 凭据、TMC 凭据只放服务端密钥存储；不同环境分离 |
| POPIA（南非个人信息保护法） | **M1**（处理真实员工数据之时） | 指定信息官并向信息监管机构登记；处理目的与告知；最小化收集；证件等敏感信息加密存储与访问日志；数据保留期限；跨境传输（如模型或服务器在境外）需有合法依据；数据泄露通知流程；与 TMC 的数据处理协议。具体义务需法务确认 |
| PCI DSS 范围 | **M3 前定案** | 按建议（企业月结、不收卡）可使平台不存储、处理、传输卡号；若选“企业卡写入 PNR”只传 token；若选平台收单，必须用托管支付页，并按收单机构要求完成自评问卷。由负责人在 Q2 中决定 |
| 真实模型的数据外发 | 开启前 | 若开启 GLM 或其他模型，员工姓名、证件不得发给模型；需要脱敏和供应商数据协议（Q4） |
| 浏览器回归 | M1 | 测试会话正在建 Playwright；M1 起作为合并门禁 |
| 运行监控 | M2 | 外部调用耗时、错误率、每笔订单状态看板 |

---

## 5. 排好优先级的待办

里程碑：**M0** 决策与商务（与开发并行）；**M1** 真实用户 + 真实数据 + 人工履约；**M2** Amadeus 沙箱搜索/核价；**M3** 生产出票；**M4** 酒店（视 Q3）。

规模：S ≈ 1–3 天，M ≈ 1–2 周，L ≈ 3 周以上（一名工程师，含测试）。

| # | 待办 | 目标 | 验收标准 | 依赖 | 规模 | 角色 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 负责人决策 Q1–Q5 | 定接入路线、收款方式、范围 | 第 7 节每题有书面结论，本文更新为“已定” | — | S | 负责人 + 产品 |
| 2 | 启动 Amadeus Enterprise / TMC 商务 | 拿到沙箱与生产路径 | 签 NDA；书面确认：沙箱开通时间、是否允许 consolidator 出票、国内航线覆盖、费用 | #1 | L（日历时间） | 负责人 |
| 3 | 修正 VAT 计算 | 去掉写死的 13% | 国内机票、酒店按规则表计算或取发票值；单元测试覆盖 15% 与零税率；演示场景金额更新并在 demo 回归中断言 | — | S | 执行者 |
| 4 | 供应商适配层与“人工履约”适配器 | 运行器只依赖接口；先用 TMC 人工出票跑通 | `demo`、`manual-tmc` 两个实现通过同一套契约测试；`runner.ts` 中不再直接生成 PNR/付款记录；人工适配器生成“待 TMC 处理”任务并可回填 PNR/票号 | 执行者当前工作 | M | 执行者 |
| 5 | 数据模型扩展 | 支撑真实订单 | 按第 3 节加入 offerId、有效期、币种、segments（带时区）、订单/PNR/票号分离、新状态机；旧记录迁移脚本；`test:demo` 仍全绿 | #4 | M | 执行者 |
| 6 | 搜索工具补日期与时间窗 | 搜索能表达真实需求 | `search_flights`/`search_hotels` 必填日期；brief 的到达/出发时间约束传入并过滤；`propose_cart` 只接受搜索返回的 offerId，拒绝自填价格 | #5 | S | 执行者 |
| 7 | Postgres 持久化 | 多人并发、可备份 | store 接口不变；事务、迁移、种子分离；备份恢复演练记录；JSON 模式只留给 demo | #1 | L | 执行者 |
| 8 | 登录与服务端权限 | 去掉请求体里的 actorId | 未登录 401；非指派审批人审批返回 403 并记审计；代订授权服务端校验；Playwright 覆盖三种审批路径的越权尝试 | #7 | L | 执行者 + 测试 |
| 9 | 租户隔离 | 防串数据 | 所有查询带 orgId 过滤；跨租户访问测试（API 级）全部被拒 | #7、#8 | M | 执行者 + 测试 |
| 10 | 角色化页面 | 每个角色只看到自己的工作 | 员工：我的行程；审批人：待我审批（含价格、政策、报价剩余时间）；财务：已出票清单与导出；真实模式下隐藏演示角色切换和设计参考页 | #8 | M | 页面优化 |
| 11 | 旅客资料与证件收集上线 | PNR 必填信息齐全 | 姓名与证件一致性提示；出生日期、电话、邮箱；敏感字段加密、访问留痕；POPIA 告知文案 | #7、#8 | M | 执行者 + 页面优化 |
| 12 | 幂等、补偿与后台任务 | 外部调用可靠 | 建单/出票/回调带幂等键；重复请求不产生第二单；出票失败触发取消或人工队列；报价/出票时限到期自动处理；故障注入测试通过 | #4、#5、#7 | L | 执行者 + 测试 |
| 13 | M1 试点上线（人工履约） | 真实用户走完全程 | 试点企业 ≥ 10 名员工、≥ 3 名审批人完成真实申请；TMC 回填 PNR；财务导出与 TMC 发票逐笔对上 | #3–#12 中 M1 项 | M | 全体 |
| 14 | Amadeus 搜索/核价适配器（沙箱） | 真实库存与价格 | 国内三条主干航线返回真实 offers；核价后价格变化能触发再审批；超时/空结果有可恢复提示；契约测试用录制的沙箱响应回放，不在 CI 中访问外网 | #2、#5、#6 | L | 执行者 |
| 15 | 建 PNR + 合作方出票（生产） | 第一笔真实出票 | 生产环境建 PNR 并进入合作方出票队列；票号回写；取消（未出票）可用；10 笔受控真实订单全部对账一致 | #12、#14、#2 商务完成 | L | 执行者 + 测试 |
| 16 | 变更/退票请求记录 | 出票后有闭环 | 员工可提变更请求；TMC 结果（费用、新票号或退款）回写；行程与财务清单同步 | #15 | M | 执行者 + 页面优化 |
| 17 | 通知（邮件） | 不靠人盯页面 | 审批待办、审批结果、出票确认、出票失败四类邮件；投递失败重试并可在后台查看 | #8、#12 | M | 执行者 |
| 18 | 演示/真实边界标识 | 不误导用户 | 真实模式页面上，费用/VAT/入账/OCR 等仍为演示的模块有显著标识；`/api/demo` 与健康检查报告各适配器的模式 | #4 | S | 页面优化 |
| 19 | 回归套件门禁 | 防回退 | Playwright 覆盖：三种审批路径、价格变化再审批、出票失败、越权；合并前必须通过 | 测试会话当前工作 | M | 测试 |
| 20 | 酒店（视 Q3） | 第二条真实业务 | Hotel Multi-Single Availability → Enhanced Pricing → Sell 走通沙箱；取消截止时间入库并在行程显示 | #15、Q3 | L | 执行者 |

建议执行顺序：#1、#2 立即开始（商务周期长）；#3 可立即单独修；#4 → #5 → #6 与 #7 → #8 → #9 两条线并行；#10、#11 跟随 #8；#12 在 M1 前完成核心部分；#13 上线后再接 #14、#15。

---

## 6. 风险与假设

- **最大风险是商务周期，不是代码。** Enterprise 申请、IATA 认证或 TMC 合同的周期都未确认；若 3 个月内拿不到沙箱，M2 以后整体顺延。M1 的人工履约方案正是为此设计：产品价值（审批、合规、审计、对账）可以先被试点验证。
- **假设试点企业愿意由指定 TMC 出票。** 南非大型企业通常已有 TMC 合约；若试点企业的 TMC 不在 Amadeus 上或不愿配合，需要重新评估。
- **与 Amadeus Cytric 的关系。** Amadeus 自有企业差旅产品已经通过南非 TMC 销售。我们的差异点需要明确（例如：AI 需求解析、BEE/本地政策、团体收集、对账透明度），否则 TMC 没有动力配合。
- **航司覆盖以官方确认为准。** 第 2.5 节多数条目来自新闻稿或搜索摘要，验收前必须由 Amadeus/TMC 书面确认。

---

## 7. 需要负责人决定的问题

**Q1. 接入路线：自己拿 Amadeus Enterprise + IATA，还是借合作 TMC/consolidator 的接入？**
建议：**v1 借合作方。** 与一家南非 TMC（或 consolidator）合作，由对方提供 Office ID、出票和售后，我们通过 Enterprise 接口或对方的接口建 PNR；同时以我们自己的名义申请 Enterprise 沙箱用于开发。自己申请 IATA BSP 认证涉及财务担保与持证人员，适合在有稳定订单量后（v2）再做。

**Q2. 收款与 PCI 范围：平台是否接触卡和资金？**
建议：**v1 不接触。** 企业与 TMC 月结（或企业卡档案由 TMC 持有），Safiri 只记录订单和对账。这样“支付用 Amadeus”的落地形式是：Amadeus PNR 中由出票方登记的付款方式。若坚持平台收款，需另选本地收单机构并接受 PCI 自评和退款/拒付责任。

**Q3. v1 是否包含酒店？**
建议：**包含在 v1 后段（M4），不阻塞 M3。** 机票出票稳定 1 个月后再接酒店；之前酒店可由 TMC 人工预订并回填。

**Q4. v1 是否开启真实大模型？**
建议：**只用于需求解析和说明文字，默认关闭，试点后再开。** 下单、出票、审批只由状态机驱动；开启前完成数据脱敏和模型供应商的数据处理协议（POPIA 跨境）。现有规则解析器在国内单程/往返场景已够用。

**Q5. 试点客户与合作 TMC 由谁去谈、何时谈？**
建议：**本周启动，由负责人牵头。** 先找一家已有 TMC 的南非中型企业做设计伙伴，用对方的 TMC 作为第一个合作方，避免两头分别谈。

**Q6. 是否接受 v1 只做南非国内航线？**
建议：**接受。** 国际航线涉及证件校验、多币种、签证，放到 v2；演示保留拉各斯等国际场景，但真实模式下不开放。

**Q7. 数据库与部署区域。**
建议：**Postgres，优先南非境内或就近区域，** 以减少 POPIA 跨境传输论证成本；具体托管商由执行者评估后报负责人（区域可用性未确认）。

**Q8. 再审批阈值与报价有效期策略是否改为按企业配置？**
建议：**v1 改为企业级配置（默认 5%）**，并以供应商返回的出票时限替代固定 24 小时；审批人页面显示剩余时间。

---

## 附：本次查阅的来源

- Amadeus for Developers 首页公告（Self-Service 已于 7 月 17 日下线）：https://developers.amadeus.com/
- Enterprise APIs 总览与沙箱说明：https://developers.amadeus.com/enterprise
- Air · Search & Shopping：https://developers.amadeus.com/enterprise/category/air/api/search-and-shopping
- Air · Ticketing：https://developers.amadeus.com/enterprise/category/air/api/ticketing
- Booking Management：https://developers.amadeus.com/enterprise/category/booking-management
- Hotel：https://developers.amadeus.com/enterprise/category/hotel
- Payments by Outpayce：https://developers.amadeus.com/enterprise/category/payments-by-outpayce
- Amadeus 关于开发者门户的声明：https://amadeus.com/en/industry-messaging/statement-regarding-amadeus-for-developers-portal
- 官方指南仓库（已归档）FAQ / 术语表：https://github.com/amadeus4dev/developer-guides/blob/master/docs/faq.md 、https://github.com/amadeus4dev/developer-guides/blob/master/docs/glossary.md
- Outpayce B2B Wallet：https://amadeus.com/en/business-function/payments/b2b-wallet
- Airlink 采用 Altéa：https://amadeus.com/en/newsroom/press-releases/airlink-and-amadeus-partner-to-boost-growth
- FlySafair GDS 说明（未直接核对）：https://content.flysafair.co.za/travel-tools/travel-management-information/flysafair-on-the-gds
- LIFT 分销协议（未直接核对）：https://amadeus.com/en/newsroom/press-releases/amadeus-inks-new-distribution-agreement-with-lift
- Tourvest 合作（未直接核对）：https://amadeus.com/en/newsroom/press-releases/tourvest-and-amadeus-strengthen-partnership
- Cytric 企业差旅预订：https://amadeus.com/en/cytric/products/business-travel-booking
- IATA 南非代理人认证要求：https://www.iata.org/en/services/travel-agency-program/accreditation-travel/country-requirements/a52w0000000fxohaaq/pax/
- PhocusWire 报道（二手，页面拒绝抓取，未直接核对）：https://www.phocuswire.com/amadeus-shut-down-self-service-apis-portal-developers

# Navan 产品研究：可借鉴的功能与界面模式

> 作者：产品经理（并行子对话）。日期：2026-12-04。
> 前提（负责人 2026-12-04 决定）：开放数据源暂不接入；库存、预订、支付长期模拟，等 Amadeus 接入后再接真实数据；前期只做桌面网页端。
> 对照基线：集成分支 `chore/remove-legacy-prototypes`（本工作区已合并到 `febcaa3`），已有真实登录与角色权限、管理员用户与审批配置页、Postgres、CI、两套浏览器回归、VAT 规则、带日期和有效期的报价。
> 方法：只看 **公开、无需登录** 的资料（官网产品页、官方博客、投资者关系新闻稿、公开帮助中心首页、第三方评测摘要）。没有注册或登录任何账号。**本次没有逐帧观看演示视频**，第 3 节的界面模式根据官方文字描述归纳，具体视觉形态标“未确认”。所有关于 Navan 的内容都是意译，不是原文。

## 0. 结论

**最值得做的五项（都能在“库存与交易模拟”的前提下做，对试点有说服力）：**

1. **把政策结果直接标在每个候选项上**：每个航班/酒店选项显示“符合政策 / 超出政策（超多少、哪条规则）/ 需要审批”，选超标项时必须写理由，理由原样带到审批页。
2. **审批页改成“一屏做决定”**：谁、去哪、为什么、多少钱、比政策上限多/少多少、报价还剩多久失效、有没有更便宜的合规替代，以及一键批准、拒绝时必须写原因。
3. **费用“只看异常”的队列**：合规项自动通过，财务只处理缺收据、超标、疑似个人消费的条目；每条给出建议动作和依据（按规则，不依赖大模型）；向员工要补充材料后，该条暂时移出队列，补齐后自动回来。
4. **城市级动态酒店上限 + 目标价**：管理员按城市（开普敦、约翰内斯堡、德班等）和季节设 ZAR 上限；搜索时显示低于上限的“建议目标价”，审批页和报表展示相对上限节省了多少。
5. **报表首页**：按成本中心、部门、供应商看支出，加上政策合规率、节省金额，以及我们独有的 **B-BBEE 供应商支出占比**，可导出 CSV。

**Navan 有而我们完全没有的能力：**
- 企业卡发卡、绑定现有企业卡并实时收到交易（Navan Connect），以及每笔预订生成虚拟卡自动对账；
- 员工自付报销打款（通过工资或银行账户）；
- 7×24 人工差旅顾问 + AI 客服（Ava）+ 致电酒店的语音代理 + 航司豁免政策监控；
- 常旅客积分累积、个人奖励（Navan Rewards，由 Navan 出资）、商务行程延伸休闲；
- 出行人实时定位与安全通知（duty of care）、碳排放计算与看板；
- HRIS 自动同步、ERP（NetSuite、QuickBooks Online、Xero）集成、日历/Slack 集成；
- 面向管理员的对话式分析与“假设”模拟（2026-05 发布，部分为 beta）。

**需要负责人决定的问题（详见第 8 节）：**
1. 是否做“目标价”机制？做的话，奖励是只展示节省、不发钱，还是给非现金认可？
2. 报表是否把 B-BBEE 支出占比作为首要指标？供应商 BEE 等级目前靠人工维护。
3. 审批邮件里能否直接点“批准”？还是必须登录后在页面里决定？
4. 是否展示每个航班的碳排放估算？
5. 是否需要一次合法的竞品体验：由负责人本人申请 Navan 演示，而不是由我们注册账号？

---

## 1. Navan 是什么（背景，信息日期见各条）

- Navan 原名 TripActions，2015 年成立，现为纳斯达克上市公司（代码 NAVN）。官网称服务超过 10,000 家企业；截至 2025-07-31 的 12 个月营收 6.13 亿美元。——[官网页脚“About Navan”](https://navan.com/product/expense-management)，2026-12-04 查阅；[2026-05-13 新闻稿](https://investors.navan.com/news-releases/news-release-details/navan-unveils-new-ai-powered-features-save-finance-teams-and)。
- 产品分两块：**Navan Travel**（差旅预订）和 **Navan Expense**（费用与企业卡），两者打通。另有 Advanced Analytics、Rewards、Events、Sustainability、Intelligence（AI）等模块。——[官网导航](https://navan.com/)，2026-12-04。
- G2 显示 4.7/5，约 9,100 条评价（第三方搜索摘要，2026-12-04）。——[G2 评价页](https://www.g2.com/products/navan/reviews)

---

## 2. 功能地图（按角色）

信息日期：未注明的均为 2026-12-04 查阅官网当前页面。“未确认”表示公开资料没有写清楚。

### 2.1 出差员工

| 功能 | Navan 公开描述（意译） | 来源 |
| --- | --- | --- |
| 统一库存 | 机票、酒店、火车、租车、专车；来自企业渠道、消费者网站和直连，含协议价 | [Business Travel](https://navan.com/product/business-travel) |
| 个性化排序 | 按出行历史、会员计划、团队趋势排序；AI 参考 35 个以上数据点给出合规选项，称 70% 的预订来自前 5 个结果（数据区间 2025-01-01 至 2025-10-31） | [Business Travel](https://navan.com/product/business-travel)、[Intelligence](https://navan.com/intelligence) |
| 政策内嵌在预订中 | 员工看到自己的个性化上限和选项；超标预订须填理由（第三方 FAQ 称至少 10 个字符），理由随邮件发给审批人 | [Business Travel](https://navan.com/product/business-travel)；理由细节来自 [Comparably FAQ](https://www.comparably.com/companies/navan/faqs)（第三方，日期未确认） |
| 预订中的辅助信息 | 预订时可看航班统计、酒店点评、酒店到办公室距离 | [Business Travel](https://navan.com/product/business-travel) |
| 对话式预订（Book with AI） | 一句话描述需求，聊天中给出合规选项（2026-05-13 发布，部分功能 beta） | [2026-05-13 新闻稿](https://investors.navan.com/news-releases/news-release-details/navan-unveils-new-ai-powered-features-save-finance-teams-and) |
| 结账时比价 | AI 在结账时扫描多个来源和拆分出票，给出同一选择的更低价或更好条件 | [Intelligence](https://navan.com/intelligence) |
| 代订与团体 | 为他人预订（保留其偏好和会员）；团体与活动预订；访客预订 | [Travel Managers](https://navan.com/solutions/travel-managers) |
| 自助改签/取消 | 大多数预订可自行改日期、加行李、取消 | [Business Travel](https://navan.com/product/business-travel) |
| 资料只填一次 | 个人信息、会员号、座位偏好一次填写，后续自动带入 | [Business Travel](https://navan.com/product/business-travel) |
| 日历与协作工具 | 与 Slack、Outlook、Gmail 和日历集成，行程自动写入日历 | [Business Travel](https://navan.com/product/business-travel) |
| 常旅客积分 | 按会员计划筛选，显示本次可得积分 | [Business Travel](https://navan.com/product/business-travel) |
| 奖励（Navan Rewards） | 酒店搜索时显示低于政策上限的“目标价”，订得更低可得个人旅行奖励，由 Navan 出资；代订人、团体预订人也可获得 | [Rewards](https://navan.com/rewards) |
| 商务延伸休闲 | 用个人卡延长住宿，费用分开 | [Business Travel](https://navan.com/product/business-travel) |
| 行中支持 | 7×24 自有差旅顾问（聊天或电话）；AI 客服 Ava 处理约 60% 请求（截至 2027 财年 Q2）；语音代理致电酒店确认晚到；豁免代理监控航司豁免政策并提醒改签 | [Intelligence](https://navan.com/intelligence)、[Business Travel](https://navan.com/product/business-travel) |
| 碳排放可见 | 每个航班选项显示碳排放；650 公里以内提示可选铁路；个人碳排放页 | [Sustainability](https://navan.com/resources/sustainability) |
| 费用对话 / 视频报销 | 把收据丢进聊天自动生成报销（2026-03 发布，仅限美国客户）；视频/语音报销（2026-05 发布） | [Intelligence](https://navan.com/intelligence)、[2026-05-13 新闻稿](https://investors.navan.com/news-releases/news-release-details/navan-unveils-new-ai-powered-features-save-finance-teams-and) |
| 收据自动匹配 | 从 Gmail 和手机相册找出可能匹配的收据，确认后导入（博客称 2026-12） | [博客：自动收据匹配](https://navan.com/blog/automated-receipt-matching)（标题与日期来自搜索摘要，未打开核对） |

### 2.2 审批人

| 功能 | Navan 公开描述（意译） | 来源 |
| --- | --- | --- |
| 预订前审批（Trip Proposals） | 员工先提交行程提案（名称、理由、交通/住宿需求、预估费用），经理一键批准或拒绝，可写拒绝理由；批准后再预订（2020-06-29 发布） | [博客：Trip Proposals](https://navan.com/blog/introducing-trip-proposals-for-seamless-approval-flow) |
| 按规则路由 | 按团队结构、出行类型、金额阈值决定哪些要审批、谁审批 | [Travel Managers](https://navan.com/solutions/travel-managers) |
| 超标后审批 | 第三方资料称：超标预订不一定要正式批准，审批人收到邮件后可取消或不处理（让其通过）；未设审批人时依次发给经理、管理员 | [Comparably FAQ](https://www.comparably.com/companies/navan/faqs)（第三方，日期未确认） |
| 费用审批建议 | 管理员看到“批准 / 拒绝 / 要求补充”的建议动作和理由，引用具体政策；一键生成补充信息请求；员工补齐后条目自动回到队列（2026-05-22） | [博客：清空费用异常队列](https://navan.com/blog/expense-exceptions-queue) |

### 2.3 差旅管理员 / 管理后台

| 功能 | Navan 公开描述（意译） | 来源 |
| --- | --- | --- |
| 细粒度政策 | 按角色、出行类型、成本中心任意组合设政策 | [Travel Managers](https://navan.com/solutions/travel-managers) |
| 动态政策 | 按角色、办公室、地点设上限，并按季节和市场自动调整；媒体报道 2026-08 新增“国家级夜间上限 + 城市例外” | [Finance](https://navan.com/solutions/finance)；[Business Travel News](https://www.businesstravelnews.com/Management/Navan-Adds-Deeper-Policy-Controls-for-Air-Rail-Hotel-Bookings)（搜索摘要，未打开核对） |
| 政策代理 | AI 根据实时市场数据设定合理上限 | [Intelligence](https://navan.com/intelligence) |
| HRIS 同步 | 连接人事系统，自动同步员工和政策分配 | [Travel Managers](https://navan.com/solutions/travel-managers) |
| 出行安全 | 限制目的地、屏蔽低评分酒店、实时定位、定向通知 | [Business Travel](https://navan.com/product/business-travel) |
| 分析 | 基于 ThoughtSpot 的交互式看板、筛选、指标告警与定时通知；同行对标 | [Advanced Analytics](https://navan.com/advanced-analytics)、[Travel Managers](https://navan.com/solutions/travel-managers) |
| 对话式管理助手 | 用自然语言问节省机会、成本上升原因、同行对标；规划中：在聊天里直接封锁目的地、改政策、做“假设”模拟（2026-05-13 发布） | [2026-05-13 新闻稿](https://investors.navan.com/news-releases/news-release-details/navan-unveils-new-ai-powered-features-save-finance-teams-and) |
| 可持续性 | DEFRA、ICAO、TREMOD 三种算法；碳排放看板；碳信用抵消 | [Sustainability](https://navan.com/resources/sustainability) |
| 高端服务 | Navan Pro（收购的 Reed & Mackay 提供） | [Business Travel](https://navan.com/product/business-travel) |

### 2.4 财务

| 功能 | Navan 公开描述（意译） | 来源 |
| --- | --- | --- |
| 企业卡 | Navan 自有企业卡（最高 1.5% 返现），发卡方为美、欧、英、澳的持牌机构 | [Expense](https://navan.com/product/expense-management) |
| 绑定现有卡 | Navan Connect：绑定 Visa、Mastercard、美国发行的 Amex，交易实时（Amex 按日）进入系统 | [Finance](https://navan.com/solutions/finance) |
| 差旅支付 | 每笔预订生成虚拟卡，支付与预订、发票自动匹配；员工不需要垫付 | [Business Travel](https://navan.com/product/business-travel) |
| 报销 | 拍收据，批准后经工资或银行账户几天内打款；支持每日补贴和里程 | [Expense](https://navan.com/product/expense-management) |
| 自动审计 | 审计代理按 45 条以上可配置规则检查每笔费用（2026-04 发布，反腐败检查当时为 beta）；称 73% 的费用无需人工即可批准和对账 | [Intelligence](https://navan.com/intelligence)；发布日期来自新闻稿搜索摘要 |
| 自动编码 | 交易自动映射到总账科目 | [Intelligence](https://navan.com/intelligence) |
| 对账代理 | 自动关联收据、支付和预订 | [Intelligence](https://navan.com/intelligence) |
| ERP 与导出 | NetSuite、QuickBooks Online、Xero；CSV、SFTP、API | [Finance](https://navan.com/solutions/finance) |

---

## 3. 界面与交互模式（描述模式和它解决的问题）

说明：以下根据官方产品页和博客的文字描述归纳。没有逐帧看演示视频，也没有进入产品，**具体布局、颜色和控件形态未确认**，也不应照搬。

| # | 模式 | 解决的问题 | 依据 |
| --- | --- | --- | --- |
| P1 | **政策状态跟着选项走**：结果列表里每个选项自带合规状态，员工在选择时就知道后果，而不是提交后被退回 | 减少来回退审；把政策从“事后检查”变成“选择时的信息” | 员工看到个性化上限与选项（[Business Travel](https://navan.com/product/business-travel)） |
| P2 | **超标必须说明理由，理由跟着单据走** | 审批人不用再追问“为什么”；理由成为审计记录 | [Comparably FAQ](https://www.comparably.com/companies/navan/faqs)（第三方） |
| P3 | **基准价锚点**：在上限之下再给一个“建议价”，并显示低于它能省多少 | 上限会被当作目标价花满；锚点把行为往下拉 | [Rewards](https://navan.com/rewards) |
| P4 | **决策所需信息一次给全**：审批请求带预估总额、理由、需求，一键批准或拒绝，拒绝写原因 | 审批人不用打开多个页面拼信息 | [Trip Proposals](https://navan.com/blog/introducing-trip-proposals-for-seamless-approval-flow) |
| P5 | **“只看例外”**：合规的自动通过，队列里只剩需要人看的；每条带建议动作和引用的政策条款 | 财务工作量和交易量脱钩 | [博客：费用异常队列](https://navan.com/blog/expense-exceptions-queue) |
| P6 | **等待别人时自动让位**：向员工要材料后，条目离开审核人的列表，补齐后自动回来 | 审核人不用反复查“他交了没有” | 同上 |
| P7 | **三方自动关联**：收据、支付、预订自动连起来，对账页显示关联关系，只把对不上的拿出来 | 月底手工对单 | [Intelligence](https://navan.com/intelligence) |
| P8 | **一次填写，处处带入**：资料与偏好放在个人档案，预订时自动填 | 团体出行时反复收集证件 | [Business Travel](https://navan.com/product/business-travel) |
| P9 | **行程即日历**：预订自动写入日历，变更同步 | 员工不用另外记 | 同上 |
| P10 | **按角色分门户**：员工、代订人、审批人、差旅经理、财务看到不同首页和功能 | 同一系统多角色不互相干扰 | 官网按角色分的方案页（[Travelers](https://navan.com/solutions/travelers)、[Delegates](https://navan.com/solutions/delegates)、[Finance](https://navan.com/solutions/finance)、[Travel Managers](https://navan.com/solutions/travel-managers)） |
| P11 | **看板 + 告警**：管理员看实时看板，并可对关键指标设阈值告警和定时推送 | 不用天天盯报表 | [Advanced Analytics](https://navan.com/advanced-analytics) |
| P12 | **地区能力地图**：按国家列出预订语言、库存类型、支付与报销能力，并注明“视配置而定” | 跨国客户在签约前就能看清楚哪些地方能用什么 | [Global](https://navan.com/global) |

**行程时间线、空状态与引导：** 公开资料没有找到对 Navan 行程时间线和空状态的具体描述，**未确认**。第 5 节相关建议基于我们自己的需求，不是借鉴。

---

## 4. 对照表

状态：**已有 / 部分 / 没有**。价值：对试点的说服力（高/中/低）。规模：S ≈ 1–3 天，M ≈ 1–2 周，L ≈ 3 周以上。“本地化”一列写南非与非洲的差异。

| 功能 / 模式 | 我们的现状 | 价值 | 规模 | 本地化与适用性 |
| --- | --- | --- | --- | --- |
| P1 选项上标政策状态 | **部分**：`evaluate_policy` 在后端算出逐条规则结果（`lib/agents/tools.ts`）；`stage-views.tsx` 的航班/酒店卡片只显示 BEE 等级与“Eskom backup”标签，没有合规状态 | 高 | M | 规则中应包含 B-BBEE 偏好（我们独有） |
| P2 超标理由随单据走 | **没有** | 高 | S | 适用 |
| P3 目标价 / 节省展示 | **没有** | 中 | M | 只展示节省，不发奖励（第 8 节 Q1） |
| 动态/城市级上限 | **部分**：`admin-policy.tsx` 只有自助额度、两级审批阈值、审批人配置；没有按城市/季节的酒店上限 | 高 | M | ZAR；城市少（开普敦、约翰内斯堡、德班、伊丽莎白港等），人工设表即可，不需要市场数据 |
| P4 审批页一屏决策 | **部分**：`ApprovalCardView` 显示出发地、目的地、人数、日期、成本中心、总额、发起人、再审批差额；缺政策逐条结果、员工理由、报价剩余时间、合规替代 | 高 | M | 报价有效期字段已在集成分支（`quoteExpiresAt`） |
| 审批收件箱 | **部分**：`live-approvals.tsx` 有队列和空状态；没有筛选、批量、超时标记 | 中 | S | SLA 应跳过南非公共假日 |
| 审批邮件 / 一键批准 | **没有**（邮件通知尚未接入） | 中 | M | 取决于第 8 节 Q3 |
| 预订前审批（提案） | **已有**：plan → approve → search/book，单人/自助/部门 + CFO 三条路径 | — | — | 我们的流程本来就是“先批后订” |
| P5/P6 费用只看异常 + 建议动作 | **部分**：`live-finance.tsx` 有“Flagged receipts”计数，`ReceiptResolveView` 可标业务/个人；没有建议动作、补充材料请求和自动回队 | 高 | M | 规则需含南非 VAT 有效发票要求（供应商 VAT 号、发票字段） |
| P7 收据-支付-预订三方匹配 | **部分**：`ExpenseTableView` 有匹配阶段（match），数据为模拟 | 中 | M | VAT 进项抵扣依赖有效税务发票，匹配结果直接决定可抵扣额 |
| 自动审计规则库 | **部分**：`lib/agents/tools.ts` 有 VAT 计算与去重；没有可配置审计规则 | 中 | M | 可加入南非常见规则：无 VAT 号的发票、周末消费、重复金额 |
| 自动总账编码 | **部分**：post-gl 阶段为模拟凭证 | 低 | M | 等 ERP 选型（南非常见 Sage、Xero，未调研） |
| P8 资料一次填写 | **部分**：`app/collect/[token]` 团体证件收集；没有个人档案页 | 中 | M | POPIA：证件属敏感信息，需加密与访问留痕 |
| P9 行程写入日历 | **已有**：TXT / ICS 下载（`app/api/trips/[id]/export`） | 低 | S | 可加“订阅日历”链接，但不急 |
| 行程时间线 | **部分**：`trip-itinerary.tsx` 是确认页列表；没有按时间顺序、按本地时区的时间线 | 中 | S | 南非全境同一时区，国际行程需时区 |
| 自助改签/取消 | **没有**（只有审批前取消） | 中 | M | 模拟：提交请求 → 模拟结果 → 更新行程 |
| P10 按角色首页 | **部分**：导航按 Work / Administration 分组；首页是统一的 AI Hub | 高 | M | — |
| 管理后台信息架构 | **部分**：Users、Approval policy 已真实；People、Policy、Reports、Integrations 是占位页（`App.tsx`）；设计参考区有 Budget、Approval Flows、Roles | 中 | M | — |
| P11 报表看板 | **没有**（Reports 为占位） | 高 | M–L | B-BBEE 支出占比、VAT 可抵扣额是南非客户关心的指标 |
| 指标告警 | **没有** | 低 | M | — |
| 出行安全 / 目的地限制 | **没有** | 中 | M | 南非与非洲出行的安全提示有实际需求；先做“管理员可设限制目的地 + 预订时警示” |
| 限电与基础设施提示 | **部分**：酒店卡片有备用电源标签 | 中 | S | Navan 没有这项，是我们的本地优势 |
| 对话式预订 | **部分**：AI Hub 一句话需求 + 规则解析器 + 补问 | — | — | Navan 2026-05 才推出；我们的“先补问再干活”是差异点 |
| 管理员对话助手 | **没有** | 低 | L | 现阶段不做 |
| 碳排放 | **没有**（Reports 占位文案提到 carbon） | 低 | M | 南非客户需求未确认；铁路替代提示基本不适用（南非城际铁路选择很少） |
| 企业卡 / 绑卡 / 虚拟卡 | **没有** | — | — | **不适用**：支付长期模拟；发卡依赖持牌机构 |
| 报销打款 | **没有** | — | — | **不适用**：无资金流 |
| 每日补贴 / 里程 | **没有** | 低 | S | 南非按 SARS 公布的标准额，可作为后期费用规则 |
| 常旅客积分 / 个人奖励 / 延伸休闲 | **没有** | — | — | **不适用**：库存模拟，没有资金承担奖励 |
| 7×24 人工客服、语音代理、豁免监控 | **没有** | — | — | **不适用**：需要运营团队与真实供应商 |
| HRIS / ERP / Slack 集成 | **没有**（Integrations 占位） | 低 | L | 后期；南非 HRIS/ERP 选型未调研 |
| P12 地区能力地图 | **没有** | 低 | S | 可在“数据来源/模拟说明”页用类似思路说明哪些是模拟 |

---

## 5. 建议采纳清单（按优先级）

前提：只挑在“库存和交易仍为模拟”时现在就能做、并且对试点有说服力的。规模同上。**角色**：执行者 / 页面优化 / 测试。

| # | 要做成什么样 | 验收标准 | 依赖 | 角色 | 规模 |
| --- | --- | --- | --- | --- | --- |
| R1 | **选项级政策状态**：每个航班/酒店选项显示“符合 / 超出（超多少 ZAR、哪条规则）/ 需审批”；B-BBEE 偏好作为一条规则显示 | 后端在搜索结果中返回每个选项的逐条政策结果（不另起状态机）；卡片上可见；Playwright 覆盖一个超标选项 | 现有 `evaluate_policy` | 执行者（接口）+ 页面优化（卡片） | M |
| R2 | **超标理由**：选择超标项或总额超上限时必须填写理由（不少于一句），理由存入行程并出现在审批页和审计日志 | 未填理由不能提交；审批页显示理由；审计记录包含理由 | R1 | 执行者 + 页面优化 | S |
| R3 | **审批页一屏决策**：顶部决策摘要（出行人、目的地、日期、目的、总额、相对上限差额、报价剩余时间、员工理由），中部逐条政策结果，下方“更便宜的合规替代”（若有），底部批准 / 拒绝（拒绝必填原因） | 审批人不用滚动就能看到摘要和按钮；报价过期时按钮不可用并提示重新报价；三条审批路径回归通过 | R1、R2；`quoteExpiresAt` 已有 | 页面优化 + 执行者 | M |
| R4 | **城市级酒店上限**：管理员在审批配置页旁新增“酒店上限”表（城市 × 淡旺季，ZAR）；政策检查按城市取上限 | 修改后新搜索立即生效；旧行程不受影响；有审计记录 | 管理后台已有 | 执行者 + 页面优化 | M |
| R5 | **费用异常队列**：财务页默认只显示需处理项；每条给出建议动作（批准 / 拒绝 / 要求补充）和触发的规则；“要求补充”后条目进入“等待员工”分组，员工补齐后自动回到待处理 | 合规项不出现在默认视图；状态流转有测试；建议动作基于规则（不依赖模型） | 现有 match/resolve 阶段 | 执行者 + 页面优化 | M |
| R6 | **审计规则库（第一版 8–10 条）**：缺收据、发票无 VAT 号、金额重复、周末消费、超日均标准、个人消费关键词等，管理员可开关 | 每条规则有单元测试；R5 队列显示命中规则 | R5 可并行开发 | 执行者 + 测试 | M |
| R7 | **报表首页（第一版）**：按月的总支出、按成本中心/部门/供应商分布、政策合规率、相对上限节省、B-BBEE 供应商支出占比、可抵扣 VAT；CSV 导出；数据标注“基于模拟交易” | 数字与数据库逐项一致（测试对账）；替换 Reports 占位页 | R1（合规率）、R4（节省） | 执行者（聚合接口）+ 页面优化 | M–L |
| R8 | **按角色首页**：登录后员工看“我的下一次出行 + 待办”，审批人看“待我审批（含超时）”，财务看“待处理异常 + 本月关账进度”，管理员看“配置完成度” | 四种角色登录各自落到正确首页；AI Hub 仍可从导航进入 | 已有登录与角色 | 页面优化 | M |
| R9 | **管理后台信息架构整理**：Administration 下分为 人员（Users）、政策（审批 + 上限 + 审计规则）、报表、设置；占位页要么接真、要么从导航移到“设计参考”区 | 导航中不再有点开是占位的真实入口；管理员配置完成度清单可点击跳转 | R4、R6、R7 的入口 | 页面优化 | S |
| R10 | **空状态与首次引导**：每个空页面一句说明 + 一个可执行的下一步；首次登录按角色显示 3–4 步上手清单，可关闭 | 所有主页面空状态有测试截图基线；清单进度保存在用户档案 | R8 | 页面优化 + 测试 | S |
| R11 | **行程时间线**：按时间顺序展示航段、入住、地面交通，使用机场/城市本地时间，显示每段状态（模拟）与报价/持有到期时间 | 国际演示行程时区显示正确；与 ICS 导出一致 | 集成分支已有带日期的报价 | 页面优化 | S |
| R12 | **出行人档案**：证件、联系方式、座位与饮食偏好、常旅客号一次填写；预订时自动带入；团体收集链接写回档案 | 敏感字段加密、访问留痕；POPIA 告知；回归覆盖 | 已有登录 | 执行者 + 页面优化 | M |
| R13 | **目的地限制与出行提示**：管理员可设限制或需额外审批的目的地；预订和审批页显示提示（含酒店备用电源情况） | 限制目的地的申请被拦截或升级审批；有审计 | R3 | 执行者 + 页面优化 | M |
| R14 | **变更 / 取消请求（模拟）**：已“预订”行程可提交变更或取消请求，经审批人确认后模拟执行，行程和费用同步更新 | 状态流转有回归；界面标注“模拟” | 现有状态机 | 执行者 + 测试 | M |

**并行关系（供架构师派活）：**

```text
第一批（可同时开工）：R1、R4、R5+R6、R8、R11、R12
第二批：R2（等 R1）→ R3（等 R1、R2）；R7（等 R1、R4，可先做 R5/R6 的数据部分）
第三批：R9（等 R4、R6、R7 入口）、R10（等 R8）、R13（等 R3）、R14（独立，排在最后）
测试贯穿：每项合并前补 Playwright 用例；R3、R5、R14 的状态流转需要专门的回归
```

---

## 6. 边界说明：能学什么，不能照搬什么

**可以借鉴：**
- 功能思路：例如“政策状态跟着选项走”“只看例外”“基准价锚点”“补材料后自动回队”。
- 信息架构：按角色分首页、管理后台按“人员 / 政策 / 报表 / 设置”分组等通用组织方式。
- 通用交互模式：拒绝必填原因、一键操作加二次确认、空状态给下一步、看板加告警。这些是行业通用做法，不属于某一家。

**不能复制：**
- 代码，以及任何从对方网页、应用或安装包中提取的资源。
- 界面素材：截图、插画、图标、配色方案、字体搭配、动效。
- 文案：标语、按钮文字、功能名称（如 Rewards、Trip Proposals、Ava、Navan Connect、“price to beat”的直译），以及帮助文章原文。
- 商标与品牌元素：名称、标志、吉祥物式的 AI 助手人格。
- 有辨识度的独特设计：对方特有的版式组合、地图交互的具体样式。即使逐项“只改一点”，整体相似也不可以。
- 需要登录才能看到的内容：不注册、不登录、不使用他人账号截图。

**给页面优化子对话的指引（可直接照做）：**
1. 先读本文第 3、5 节，只拿“要解决的问题”和“模式描述”，不要去对方网站找截图对照着画。
2. 所有界面元素一律用我们现有的设计体系：`app/globals.css` 主题变量、`components/safiri/atoms.tsx` 的 `Chip`、`Icon` 等组件（KPI 卡片参照 `live-finance.tsx` 中的 `Kpi`）和现有暖色品牌。不新增来源不明的图标或插画。
3. 文案自己写，用我们的语境：ZAR、B-BBEE、VAT、成本中心、“模拟”标识。不要翻译或改写对方的标语和功能名。
4. 政策状态的视觉表达沿用现有 `Chip` 色调体系（例如符合、警告、超标三档），不要用对方的颜色和图形。
5. 每完成一项，在 PR 描述中写一句：“本项参考了 NAVAN-STUDY 第 X 条的功能思路，界面与文案为自有设计。”
6. 遇到“对方怎么做的我们不清楚”的地方，按我们的用户需求设计，不要为了像而猜测对方的样子。

---

## 7. Navan 在非洲/南非，以及我们的差异化

### 7.1 覆盖情况（能查到的）

- **南非在 Navan 覆盖范围内，但由合作方服务。** Navan 全球能力地图在南非下标注出行服务方为“Trusted Navan Partner”（即非 Navan 自营），支持语言列出英语、南非荷兰语、祖鲁语、科萨语等，库存类型为机票、酒店、租车、铁路；“支付与费用”栏列出 Navan 卡、每日补贴、报销、里程，**这些在南非是否实际可用未确认**（页面注明能力和卡类型因客户配置和地区而异，需联系 Navan 确认）。——[Global](https://navan.com/global)，2026-12-04 查阅。
- 同一地图把“中东与非洲”列为 69 个国家/地区；在该区列表中，尼日利亚、卢旺达、塞拉利昂、津巴布韦、莫桑比克等也标为合作方服务，坦桑尼亚、赞比亚、乌干达等未标注（含义未确认）。——同上。
- **客户案例**：2026-10 报道 Investec（英国与南非双重上市）选用 Navan 统一全球差旅，是否覆盖其南非员工、是否以 ZAR 结算 **未确认**。——[FinancialContent 转载 Business Wire，2026-10-12](https://www.financialcontent.com/article/bizwire-2026-10-12-navan-selected-by-investec-to-modernize-global-travel-program)（搜索摘要，未打开核对）
- 没有找到 Navan 在非洲设立办公室、ZAR 定价或与南非本地航司直连的公开信息，**未确认**。

### 7.2 不应正面模仿、而应做出差异的三点

1. **本地合规作为内置能力，而不是可选报表。** B-BBEE 供应商偏好直接进政策和排序，报表首页展示 B-BBEE 支出占比；VAT 进项抵扣按南非有效税务发票规则判断；POPIA 下的证件处理透明可查。Navan 是全球通用产品，本地合规是我们的主场。
2. **为非洲出行现实设计，而不是做全球库存的广度。** 限电与备用电源、出行安全提示、团体出行（多人出差、证件收集）、“先补问再干活”的需求确认。我们不跟 Navan 比库存规模、积分和奖励（这些依赖资金和供应商规模，正面竞争没有胜算）。
3. **让管理员和审批人轻松，而不是只让出行人爽。** G2 上 Navan 被提及最多的缺点包括收据管理与交易审批繁琐、价格和客服；Capterra 也有评论称管理员端体验较差（第三方评价摘要，2026-12-04）。我们的差异是：审批人拿到的是“已准备好、可一屏决定”的单子，每一步都有可验证的审计链，财务只处理例外。——[G2](https://www.g2.com/products/navan/reviews)、[Capterra](https://www.capterra.com/p/169591/TripActions/reviews/)

---

## 8. 需要负责人决定的问题

**Q1. 是否做“目标价”机制，奖励怎么给？**
建议：**做目标价，但只展示节省，不发现金或旅行奖励。** 我们没有资金承担奖励，模拟库存下的“节省”也只是演示。可以在员工个人页显示“本年度为公司节省 R x”，作为非现金认可。

**Q2. 报表是否把 B-BBEE 支出占比作为首要指标？**
建议：**是。** 这是 Navan 没有的本地差异点。但供应商 BEE 等级目前在库存数据里是人工值，需要管理员可维护，报表注明数据来源。

**Q3. 审批邮件里是否允许一键批准？**
建议：**v1 不允许，邮件只带直达审批页的链接，必须登录后决定。** 一键批准的链接一旦被转发就能代人审批，安全风险大于便利。

**Q4. 是否展示航班碳排放？**
建议：**暂不做。** 南非试点客户的需求未确认；没有真实航班数据时，估算值的说服力有限。等 Amadeus 接入后再评估。

**Q5. 是否需要一次合法的竞品体验？**
建议：**如需深入，由负责人以本人身份向 Navan 申请销售演示，并做笔记。** 子对话不注册、不登录、不使用他人账号。本文基于公开资料已足以指导第 5 节的工作。

---

## 附：来源（2026-12-04 查阅，除另注）

Navan 官方：
- 首页与导航：https://navan.com/
- Business Travel：https://navan.com/product/business-travel
- Expense Management：https://navan.com/product/expense-management
- Navan Intelligence（AI）：https://navan.com/intelligence
- 面向差旅经理：https://navan.com/solutions/travel-managers
- 面向财务：https://navan.com/solutions/finance
- 面向出行人 / 代订人：https://navan.com/solutions/travelers 、https://navan.com/solutions/delegates （仅用作“按角色分页”的依据，正文未逐页摘录）
- Rewards：https://navan.com/rewards
- Sustainability：https://navan.com/resources/sustainability
- Global 能力地图：https://navan.com/global
- Advanced Analytics：https://navan.com/advanced-analytics
- 博客：Trip Proposals（2020-06-29）：https://navan.com/blog/introducing-trip-proposals-for-seamless-approval-flow
- 博客：费用异常队列（2026-05-22）：https://navan.com/blog/expense-exceptions-queue
- 博客：自动收据匹配（搜索摘要，未打开）：https://navan.com/blog/automated-receipt-matching
- 新闻稿：Navigate 大会 AI 功能（2026-05-13）：https://investors.navan.com/news-releases/news-release-details/navan-unveils-new-ai-powered-features-save-finance-teams-and
- 公开帮助中心首页（仅确认可公开访问，未读文章）：https://app.navan.com/app/helpcenter/home/travel/myself

第三方：
- G2 评价：https://www.g2.com/products/navan/reviews （搜索摘要）
- Capterra 评价：https://www.capterra.com/p/169591/TripActions/reviews/ （搜索摘要）
- Comparably 上的 Navan FAQ 转载：https://www.comparably.com/companies/navan/faqs （搜索摘要，日期未确认）
- Business Travel News 政策控制报道：https://www.businesstravelnews.com/Management/Navan-Adds-Deeper-Policy-Controls-for-Air-Rail-Hotel-Bookings （搜索摘要）
- Investec 选用 Navan（2026-10-12）：https://www.financialcontent.com/article/bizwire-2026-10-12-navan-selected-by-investec-to-modernize-global-travel-program （搜索摘要）

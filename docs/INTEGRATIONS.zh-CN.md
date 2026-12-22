# 从固定演示到真实服务

当前选择是：固定外部服务输出，真实运行本地业务状态机。这样可以先验证用户流程，后续逐层替换外部服务，而不是重做整套 UI。

## 当前结构

```text
AI Hub / 审批 / 行程 / 费用页面
                 ↓
/api/trips/start、advance、clarify 等业务 API
                 ↓
lib/pipeline/runner.ts + stages.ts
     ├─ 演示：demo.ts 的规则解析、固定工具顺序和 DSL 模板
     └─ 真实模型：agents/runner.ts → llm/glm.ts
                 ↓
工具及服务接口：agents/tools.ts、collect/sessions.ts
                 ↓
本地数据、审批结果、业务状态、审计记录
```

演示与模型模式使用相同的 Trip、StageOutput、工具参数、阶段合约和 DSL 渲染方式。人工审批仍由业务状态机约束，不能只写在提示词里。

## 可替换位置

| 能力 | 当前演示 | 将来的替换点 |
| --- | --- | --- |
| 需求理解、助手文案、工具选择 | 有边界的解析器、固定模板与工具顺序 | `lib/pipeline/demo.ts` 对应 `lib/agents/runner.ts` 和 `lib/llm/glm.ts` 的模型路径 |
| 航班与酒店搜索 | 固定场景报价、确定性本地库存（`lib/providers/demo/inventory.ts`） | 新增 `InventoryProvider`（`lib/providers/types.ts`）实现，在 `lib/providers/index.ts` 的 `getInventoryProvider()` 中选用；可单独替换（例如只读开放数据），预订与支付不受影响；搜索工具不变。查询必须带日期（航班 `departureDate`，酒店 `checkIn`/`checkOut`）；每个报价必须带 `offerId`、`quotedAt`、`quoteExpiresAt`、`source` 和带时区的时间；实现还要提供 `getOffer(offerId)`，`propose_cart` 只凭它取价 |
| 预订与出票 | 本地预订状态、稳定生成的模拟参考号（`lib/providers/demo/reservation.ts`） | 新增 `ReservationProvider` 实现的 `reserve` / `cancel`，在 `getReservationProvider()` 中选用。工具 `reserve_*` 与 `runner.ts` 进入 Book 阶段都只调用 `lib/providers/fulfilment.ts` 的 `reserveBookings`，无需再改两处；核价、订单和出票回执仍需独立状态 |
| 支付 | 本地模拟付款记录（`lib/providers/demo/payment.ts`） | 新增 `PaymentProvider` 实现的 `charge` / `getPayment`，在 `getPaymentProvider()` 中选用。工具 `charge_card` 与 `set-payment` 效果都只调用 `fulfilment.ts` 的 `settleTripPayment`；交易回调仍需补充 |
| 证件识别 | 固定、明确标记的 DEMO 字段 | `lib/collect/sessions.ts` 的显式 live OCR 路径 |
| 收据识别（费用录入预填） | 本地替身 `lib/providers/demo/receipt-reader.ts`：默认什么也不读，所有字段由人手填 | 新增 `ReceiptReader`（`lib/providers/types.ts`）实现，在 `getReceiptReader()` 中选用；见下文“收据识别接入” |
| 通知和行程交付 | 本地状态和文件下载 | 消息/邮件适配器、投递回执及重试 |
| 费用、VAT、总账 | 固定收据、本地核对、演示凭证 | 真实票据接入、企业会计规则和财务系统适配 |

搜索、预订和支付已收拢在 `lib/providers/` 的类型化接口之后，目前只有演示实现；`assertBookingAuthorised` 在 `fulfilment.ts` 中对预订和付款统一执行。尚未实现真实供应商适配器。实际集成可能需要补充供应商订单号、报价有效期、时区、币种、退款/改签和异步回调等字段。

## 收据识别接入

入口：`POST /api/expenses/receipts/read`（multipart：`data` = `{ tripId }`，`file` = PDF/JPEG/PNG，≤ 5 MB）。它只返回建议值，不保存收据，也不保存文件。用户核对、修改后提交 `POST /api/expenses/receipts`，带上同一文件和 `readFromFile: true`；保存的收据在 `receipt.entry` 中按字段记录来源：`read`（按识别值提交）、`corrected`（识别后被修改）或 `typed`（没有识别值，由人填写）。审计 `expense:receipt:add` 的 `entry` 为 `reader-assisted` 或 `manual`。

真实实现必须做到：

- 实现 `ReceiptReader.read(input)`：输入为文件字节、`contentType`、`sha256`、文件名和 `orgId`；返回 `{ reader, fields, note }`。
- 只能返回这些字段，每个都带 0–1 的 `confidence`：`vendor`（供应商名）、`date`（`YYYY-MM-DD`）、`amount`（单据币种的总额）、`currency`（ISO 4217）、`vatZar`（单据上的南非增值税，兰特）、`invoiceKind`（`full` / `abridged` / `none`）。不要猜测其他字段；读不出就不返回。
- 置信度低于 `PREFILL_MIN_CONFIDENCE`（0.5）的值只作为提示，不预填；格式不对的值被丢弃（`rejected`）；外币单据不预填增值税。这些检查在 `lib/providers/receipt-reading.ts`，实现不必重复。
- 不得保存文件或识别结果，不得把文件用于训练；按组织隔离（缓存键含 `orgId`）。服务的数据处理地、保留期和合同需由组织确认（POPIA）。
- 处理超时与失败：抛出错误时录入表单仍可手填；不要让识别失败阻止保存。识别结果在本进程缓存一小时（按 `orgId` + `sha256`），提交时不再重复识别；多实例部署时缓存不共享，会再识别一次，结果应稳定。
- 凭据只从服务端环境变量读取，演示与测试不使用凭据、不联网（`test:demo` 用替身或测试读者）。

## 模式与保障

- `npm run demo` 强制纯演示模式，覆盖 shell 和 `.env.local` 的模型模式设置。
- 默认 `SAFIRI_AI_MODE=demo`。即使留有模型密钥，也不会因此自动开启模型。
- `getGLM()` 在 demo 返回空；直接调用 `GLMClient.chat()` 也会在网络请求前被拒绝。
- OCR 在 demo 返回固定数据，不发送上传图片到外部服务。
- `SAFIRI_DEMO_DATE` 固定业务基准日。行程 ID、真实操作时间、审计行及其哈希仍会变化；同一行程的模拟参考号可稳定重建，不依赖随机数。
- `GET /api/demo` 提供模式、模型调用状态和业务基准日，不返回密钥。
- `test:demo` 会以禁止网络调用的方式检查业务链路。测试数据与正常工作区隔离。

## 接入顺序

1. 先保持库存、付款和通知为演示适配，单独验证真实模型对同一套阶段合约的输出。显式运行 `SAFIRI_AI_MODE=live npm run dev` 才进入模型模式；不要使用会强制 demo 的启动命令。
2. 接入只读航班/酒店搜索，统一返回格式，保留固定样例作为回归测试。
3. 接入供应商沙箱预订与支付，验证超时、重复点击、价格变化、失败恢复和回调。
4. 再补真实登录、企业权限、多人持久化和上线所需的运维保障。

“接入模型”可以复用当前流程；“接入真实差旅交易”还需要上述服务与状态处理。本次没有调用真实模型或真实供应商验证。

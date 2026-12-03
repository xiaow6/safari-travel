# Safiri AI · AI Layer PRD

> The AI **is** the product. This PRD scopes what the agents do, how they
> behave, what they're allowed to assume, and how a human interacts with
> the work they prepare. Infra/auth/billing are out of scope here.

---

## 1. Vision

The Safiri user types one sentence about a trip. The AI:

1. **Asks back** until it has enough to act (never guesses on time, dates, return).
2. **Goes off and works** — drafts a plan, picks flights/hotels/cars, computes
   cost, drafts the policy justification, primes the approver.
3. **Comes back with everything done** — the user lands on a page where the
   approval card, the cart, the budget, the receipts breakdown are all
   pre-filled.
4. The user's role is to **walk through and confirm.** Not to fill forms.

> Said by the user, verbatim:
> *"应该 AI 一直对话，一直问，等到他问完 就去工作了，然后返回来的时候，
> 其实他已经都干好了，包括 plan，审批，budget，预选结果其实都已经做好了，
> 只是人工走一遍确认一遍对不?"*

This shapes every design decision below.

---

## 2. Principles

1. **AI asks, never assumes.** Better one extra turn than a silent wrong default.
   The smoking-gun example: *"我明天要从杭州到北京，下午五点前到"* — arrival
   time given, no return mentioned. Defaulting to same-day return is logically
   impossible (you can't fly back before you arrive). The AI must ASK.

2. **One pipeline, fixtures as data.** Two pipelines (booking + expense),
   never parallel state machines. Solo vs group, in-policy vs over-cap,
   on-behalf, mid-trip change — all are configurations of the same stages.
   *(Per user direction: collapse abstraction layers, no PatternSpec
   forest.)*

3. **AI prepares, human confirms.** By the time the human lands on any page,
   the AI has already done the work. Approval page shows real numbers, not
   placeholders. Booking page shows AI-picked cart, not blank search.

4. **SafiriDSL is the contract.** Every AI turn ends in DSL the renderer
   understands. Each stage has a **required-tag contract**; missing tags =
   hard fail in dev, surfaced as a recoverable error in prod.

5. **Every action is auditable.** SHA-256 hash-chained log over assistant
   turns, tool calls, state transitions. Chain breaks → tests fail.

6. **Mocked layers are isolated.** Inventory, payments, WhatsApp delivery
   are mocked behind tool handlers. Swapping to Amadeus / Stitch /
   WhatsApp Business touches only `lib/agents/tools.ts` — no prompt or UI
   changes needed.

---

## 3. Architecture (what exists today)

```
lib/llm/glm.ts                 Zhipu GLM client (OpenAI-compatible)
lib/agents/runner.ts           Tool-use loop: prompt → GLM → tool → result → DSL
lib/agents/tools.ts            Tool registry (every API the LLM is allowed to call)
lib/agents/inventory-gen.ts    Procedural inventory (any city pair worldwide)
lib/agents/prompts.ts          SafiriDSL primer + personas
lib/pipeline/stages.ts         StageSpec for each pipeline stage
lib/pipeline/runner.ts         startTrip / clarifyTrip / advanceTrip
lib/parser/dsl.ts              SafiriDSL parser
components/safiri/             DSL renderer + stage-specific views
```

Model: **glm-4-flash** for everything (latency + cost wins). The contract
guarantees we can swap to glm-4-air or glm-4-plus per-stage if quality
demands it.

---

## 4. The two pipelines

### 4.1 Booking pipeline (6 stages)

```
BRIEF (clarification) → PLAN → APPROVE → SEARCH → BOOK → PAY → DISTRIBUTE
```

BRIEF is a sub-stage before PLAN — multi-turn until the parser has enough
to act. The user's chat with the AI happens here.

### 4.2 Expense pipeline (4 stages, post-trip)

```
MATCH → RESOLVE → VAT-BATCH → POST-GL
```

Runs after `trip.status === "completed"`. Same StageSpec contract, same
DSL renderer, same audit chain.

### 4.3 Re-entry

The pipeline isn't strictly linear:

- **Mid-trip change (schedule disruption, fare delta > 5% at PAY)** —
  re-enters at APPROVE with a `dynamicReapprovalDeltaZar`. Bookings carry
  over; only the delta is approved.
- **BOOK error (sold out, fare expired)** — re-runs BOOK with the
  second-ranked option from PLAN's cart.

---

## 5. Multi-turn clarification (BRIEF)

The behavior the user has explicitly flagged as the gate that prevents
"AI gets it wrong on turn 1."

### Inputs / outputs

- Input: `{prompt: string, conversation: BriefTurn[]}`
- Output:
  ```ts
  | { status: "complete", brief: BriefData }
  | { status: "needs-clarification", question: string, missing: string[], brief: PartialBriefData }
  ```

### Things the parser is FORBIDDEN to assume

| Situation | Wrong default | What to do |
| --- | --- | --- |
| Arrival time given, no return mentioned | Same-day return | **Ask:** "下午五点到北京，几号回？需要当晚住一晚吗？" |
| "下周" without a weekday | Monday | **Ask:** "下周哪一天出发？" |
| Origin missing | Initiator's office city | **Ask:** "从哪里出发？" |
| Traveller count ambiguous ("我和团队") | 1 | **Ask:** "团队几个人？" |
| Cabin class not stated | Economy | Default to economy + policy, but mention it |
| Budget not stated | None | Default to cost-centre cap + policy |

### Today's date awareness

The parser is given today's absolute date in its system prompt so
"tomorrow", "next Tuesday", "下周三" resolve correctly without asking.
Same for "in 2 weeks" / "下个月".

### Conversation persistence

`trip.brief.conversation: Array<{role, content, at}>` is preserved across
the multi-turn flow. The user can see the chat history on the Trip Brief
view and continue the conversation inline.

### Exit condition

Brief becomes `status: "complete"` when:
- destination resolved (city or IATA)
- origin resolved
- startDate resolved (absolute)
- endDate resolved (absolute) OR explicitly "same-day return"
- paxCount resolved
- purpose ≥ 1 sentence

The moment `complete` is reached, PLAN AI auto-runs.

---

## 6. Auto-cascade

> Goal: the human's first **prepared** view is APPROVE (or higher), not BRIEF
> or PLAN. The AI walks the trip through as many stages as it can without
> human input.

### Today

- BRIEF complete → PLAN auto-runs ✅
- PLAN cart proposed → APPROVE auto-advance ✅

### To build

- APPROVE approved → SEARCH auto-runs
- SEARCH cart confirmed (if in-cap and AI confidence ≥ threshold) → BOOK auto-runs
- BOOK all-held → PAY auto-runs
- PAY within cap → settle + DISTRIBUTE auto-runs
- DISTRIBUTE → trip status = "done"

### Hard gates (cascade stops, requires human)

| Gate | Why |
| --- | --- |
| BRIEF `needs-clarification` | Missing info |
| APPROVE awaiting approver | Compliance — humans approve |
| SEARCH if AI confidence < threshold OR price up > 5% from PLAN | Surface alternatives |
| BOOK leg fails (sold out, fare expired) | Need fallback choice |
| PAY delta > tolerance | Re-approval |

### Soft gates (cascade continues but renders a confirm-able snapshot)

- After BOOK: render PNR cards. User *can* click "send itinerary now"
  before PAY auto-runs, or just wait.
- After PAY: render receipt + itinerary preview. User *can* click
  "distribute" or wait for auto-advance.

### Design implication

The Live Trip Stage view needs to communicate "the AI is still working,
this isn't final" vs "this is awaiting your input." Today's UI doesn't
distinguish. **Open question** — see §11.

---

## 7. Per-stage AI specifications

Each stage has:
- **Persona** — voice/role (defined in `lib/agents/prompts.ts`)
- **Inputs** — what gets materialized into the prompt
- **Tools** — allowed tool calls (everything else is rejected)
- **Output contract** — required DSL tags + data bindings
- **Human gate** — when the cascade stops here

### 7.1 BRIEF (parser)

- **Persona:** Travel coordinator, precise, never assumes
- **Inputs:** prompt + conversation history + today's date + initiator profile
- **Tools:** *none* (pure JSON extraction)
- **Output:** JSON (see §5)
- **Human gate:** ASK if anything in the "forbidden assumptions" table applies

### 7.2 PLAN

- **Persona:** Senior corporate travel planner
- **Inputs:** complete brief, initiator profile, traveller IDs, cost centre cap
- **Tools:** `lookup_user`, `lookup_team`, `lookup_cost_centre`,
  `search_flights`, `search_hotels`, `search_ground`,
  `evaluate_policy` (preview), `propose_cart` *(REQUIRED final call)*
- **Output:**
  - SafiriDSL with: route banner, traveller list, AI-picked cart,
    total, policy preview, `<safiri:action key="confirm-plan">`
  - Required data bindings: `trip.bookings`, `trip.totalZar`
- **Why propose_cart is required:** Without it the trip's `bookings[]` is
  empty and the approver sees `R 0`. Hard contract failure.
- **Human gate:** none — auto-advances to APPROVE on success
- **maxToolLoops:** 8 (was 4; need headroom for outbound+return+hotel+propose)

### 7.3 APPROVE

- **Persona:** Compliance officer + manager assistant
- **Inputs:** trip with cart, applicable policies, ApprovalFlow
- **Tools:** `evaluate_policy`, `route_approval`, `draft_justification`
- **Output:**
  - Approval chain visual (manager → finance → CFO, with SLA chips)
  - Decision card: route banner, traveller list, cost breakdown vs cap,
    policy flags (pass/warn/fail), "Why this trip" memo,
    `<safiri:action key="approve">` + `<safiri:action key="decline">`
- **Human gate:** approver clicks (or re-approve flow for dynamic delta)

### 7.4 SEARCH

- **Persona:** Travel buyer with preferred-vendor expertise
- **Inputs:** approved trip + cap
- **Tools:** `search_flights`, `search_hotels`, `search_ground`, `propose_cart`
- **Output:**
  - Final cart with AI pick highlighted + 2-3 alternatives per leg
  - Total vs cap badge (green if under, amber if delta, red if over)
  - `<safiri:action key="confirm-cart">`, `<safiri:action key="browse-alternatives">`
- **Human gate:** cap exceeded OR AI confidence below threshold; else auto-advance

### 7.5 BOOK

- **Persona:** Reservations agent who handles errors gracefully
- **Inputs:** confirmed cart
- **Tools:** `reserve_flight`, `reserve_hotel`, `reserve_ground`
- **Output:**
  - Per-leg confirmation cards with PNRs, status="held"
  - `trip.bookings[].reference` set on each leg
- **Human gate:** none unless a reservation fails — then offer fallback
  from PLAN's ranked alternates
- **Side-effect:** writes PNRs back to trip, status → "booked"

### 7.6 PAY

- **Persona:** Treasury controller
- **Inputs:** held bookings, approved cap
- **Tools:** `total_cart`, `charge_card`, `record_payment`, `trigger_reapproval`
- **Logic:**
  - if `total ≤ cap * (1 + tolerance)` → `charge_card` → `record_payment`
  - if `total > cap * (1 + tolerance)` → `trigger_reapproval`, set
    `dynamicReapprovalDeltaZar`, return to APPROVE
- **Output:**
  - Receipt card with payment method, billed-to, breakdown, OR
  - Re-approval card with delta and "new total" prominent
- **Human gate:** only on re-approval

### 7.7 DISTRIBUTE

- **Persona:** Travel coordinator finalising
- **Inputs:** paid trip
- **Tools:** `notify` (WhatsApp/email/calendar; stub for v1)
- **Output:** per-traveller itinerary card + fan-out report
- **Human gate:** none — terminal stage

### 7.8 Expense E1 — MATCH

- **Persona:** Junior finance ops
- **Inputs:** trip + receipts + card transactions
- **Tools:** `list_receipts`, `fetch_card_transactions`, `match_receipts`
- **Output:** reconciliation table; flagged outliers as `<safiri:choice>`

### 7.9 Expense E2 — RESOLVE

- **Persona:** Same as E1
- **Inputs:** flagged receipts
- **Tools:** `categorize_receipt`
- **Output:** per-flag Business/Personal choice cards
- **Human gate:** user clicks per flag

### 7.10 Expense E3 — VAT BATCH

- **Persona:** SARS-aware bookkeeper
- **Inputs:** matched receipts
- **Tools:** `compute_vat_recovery`, `bundle_vat_batch`
- **Output:** VAT recovery summary (e.g., "R 1 198 recoverable, Q3 batch")

### 7.11 Expense E4 — POST GL

- **Persona:** Bookkeeper closing the trip
- **Tools:** `post_to_ledger`
- **Output:** GL post confirmation, trip status → "reconciled"

---

## 8. Tool registry

Tools are the only way the AI changes state or reads inventory. Each tool:

```ts
{
  schema: {
    function: {
      name: string,
      description: string,    // the model reads this to decide when to call
      parameters: JSONSchema, // enforced by GLM
    }
  },
  handler: (args, ctx: ToolContext) => unknown,
}
```

### Categories

| Category | Tools |
| --- | --- |
| Identity | `lookup_user`, `lookup_team`, `lookup_cost_centre`, `lookup_legal_entity` |
| Inventory | `search_flights`, `search_hotels`, `search_ground` |
| State | `create_trip`, `propose_cart`, `total_cart` |
| Policy | `evaluate_policy`, `route_approval`, `draft_justification` |
| Booking | `reserve_flight`, `reserve_hotel`, `reserve_ground` |
| Payment | `charge_card`, `record_payment`, `trigger_reapproval` |
| Distribution | `notify` |
| Expense | `list_receipts`, `fetch_card_transactions`, `match_receipts`, `compute_vat_recovery`, `bundle_vat_batch`, `post_to_ledger` |

### Procedural fallback

Inventory tools (`search_*`) try a curated mock (ZA preferred-vendor list)
first, then fall back to `lib/agents/inventory-gen.ts` — deterministic
PRNG over 38 cities × region airline rosters × great-circle distance.
Result: **any city pair worldwide produces realistic inventory** without
hitting external APIs.

### Audit per call

Every tool invocation writes `{action: "tool:call", payload: {tool, args, result, ms}}`
to the audit log. Chain hash includes args + result.

---

## 9. SafiriDSL output contract

### Tags

- `<safiri:action key="..." tone="primary|secondary|danger">Label</safiri:action>`
  — interactive button. Wired to `/api/trips/{id}/advance` with opKey.
- `<safiri:choice key="..." options='[{"id":"...","label":"..."}]' />`
  — picker (single-select) for things like fare alternatives.
- `<safiri:data path="trip.bookings" format="cart" />`
  — embed a live view of the trip's data field. Renderer picks the
  formatter by `format`.
- `<safiri:link href="..." />` — external link.
- `<safiri:badge tone="ok|warn|fail">text</safiri:badge>` — chip.

### Per-stage required tags

The contract validator (`lib/pipeline/contract.ts`) checks every stage
output against `StageSpec.outputContract.requiredTags` and
`requiredActions`. Missing → `ContractViolationError`, surfaced in dev as
a hard fail, in prod as a stage retry (1x) then human-visible error.

| Stage | Required tags | Required actions |
| --- | --- | --- |
| PLAN | `data[trip.bookings]` | `confirm-plan` |
| APPROVE | `data[trip.bookings]`, `data[trip.totalZar]` | `approve`, `decline` |
| SEARCH | `data[trip.bookings]` | `confirm-cart` |
| BOOK | `data[trip.bookings]` (with `.reference`) | (none — auto-advance) |
| PAY | `data[trip.paymentRecord]` OR `data[trip.dynamicReapprovalDeltaZar]` | (auto OR `re-approve`) |
| DISTRIBUTE | `data[trip.itineraries]` | (none) |

---

## 10. Audit & trust

- Every `assistant` message: audit row `{action: "ai:turn"}`
- Every tool call: audit row `{action: "tool:call"}`
- Every stage transition: audit row `{action: "trip:stage", payload: {from, to}}`
- Every human op: audit row `{action: "trip:op", payload: {opKey, actorId}}`
- Every cart write: audit row `{action: "trip:cart:proposed", payload: {bookings}}`

Chain: `hash_i = SHA256(hash_{i-1} ?? "GENESIS" || JSON.stringify(row_i_without_hash))`.

Tampering with any row breaks every downstream hash. Verified in:
- `tests/audit.test.ts` (unit, mocked rows)
- `tests/api.test.ts` (after a full pipeline run)
- `tests/glm.test.ts` (after a real-GLM trip planner run)

---

## 11. What's still mocked vs real

| Layer | Today | Production target |
| --- | --- | --- |
| LLM agent loop | **Real** GLM via OpenAI-compatible tools API | Same |
| Inventory (flights, hotels) | Mocked + procedural fallback | Amadeus / Travelport / direct supplier APIs (per tool handler) |
| GDS | Out of scope | Amadeus self-service for v1 |
| Payments | Mocked (`charge_card` returns success) | Stitch / Yoco / Peach |
| Policy engine | **Real** typed evaluator | Same; rules editor UI later |
| Approval routing | **Real**, ApprovalFlow seeded | Same |
| Audit log | **Real** SHA-256 chain | Same; ship to immutable log store |
| HRIS sync | CSV-shaped seed | Workday / Sage People / BambooHR |
| SARS eFiling | VAT201 shape only | eFiling API or partner |
| WhatsApp delivery | Stubbed | WhatsApp Business Cloud API |

---

## 12. Open questions (the discussion list)

> **Decisions locked & shipped (2026-05-25):**
> - **Q2 (cascade gates) → DONE.** Added a *fast-forwarding* confirm-cart soft
>   gate. If the SEARCH cart is within 0.5% of the approved estimate it
>   auto-advances; any larger drift stops at SEARCH so the traveller confirms
>   the actual itinerary once. APPROVE stays the hard gate; PAY is gated only by
>   the cap check. (`CONFIRM_CART_SOFT_THRESHOLD` in `runner.ts`.)
> - **Q4 (PNR hold timeout) → DONE.** Each held leg is stamped `heldUntil`
>   (`HOLD_TTL_MS`, 24h). `sweepExpiredHolds()` runs on PAY entry: expired holds
>   are released and the trip reroutes to SEARCH to re-quote. Catches the
>   "re-approval took 2 days, seats expired" case.
> - **Q11 (error recovery) → DONE.** Tool-level failures already feed the model
>   via `callTool` (it recovers in-loop). Stage-level failures now render a
>   graceful card + Retry action instead of a blank bubble (`stageFailureDsl`).
> - **Q8 (group info collection) → DONE (standalone feature).** Mobile-share
>   passport collection: organizer opens per-traveller links, traveller
>   photographs passport on their phone, glm-4v OCR (mock fallback) fills the
>   fields, they confirm. See `lib/collect/`, `app/collect/[token]`,
>   `app/api/collect/`, and the `CollectPanel` in `stage-views.tsx`.
> - **Q5 (re-approval threshold) → partial.** Extracted to a named constant
>   `REAPPROVAL_THRESHOLD` (5%); per-org override still TODO.
>
> Still open: Q1, Q3, Q6, Q7, Q9, Q10, Q13, Q14.

These are decisions I'd like your input on before we build further.

1. **Brief clarification scope** — where exactly to draw "ask vs assume"?
   - "after 10am" — assume any flight that arrives after 10am? or ask?
   - "for 2 nights" with no start date — ask for date?
   - Currently the parser leans heavily toward asking. We could tighten
     this to reduce friction.

2. **Auto-cascade gates** — which of these need a human OK?
   - PLAN → APPROVE: auto ✅ (already shipped)
   - APPROVE → SEARCH: auto (approval IS the OK)
   - SEARCH → BOOK: auto if cart didn't change from PLAN, ELSE confirm
   - BOOK → PAY: auto? or "review then pay"?
   - PAY → DISTRIBUTE: auto

3. **AI confidence thresholds** — should the AI ever say "I'd pick this
   but I'm not sure, please choose"? If so, how do we measure confidence?

4. **PNR hold timeout** — Amadeus held seats typically expire in 24h. If
   the approval chain (manager → director → CFO) takes 2 days, what
   happens? Re-quote at SEARCH each time we return to a stage? Hold and
   release? **This affects what SEARCH and BOOK do.**

5. **Re-approval threshold** — 5% delta hardcoded? Or per-org? Per-policy?
   Per-cost-centre?

6. **Cart freshness** — Plan's cart might be 2 days stale by the time
   approval comes back. Always re-search at SEARCH, or only if elapsed >
   N hours?

7. **Approver substitution** — if approver is OOO (HRIS-known), AI
   suggests fallback? Reverts to dept-head? Requires real HRIS integration.

8. **Group bookings** — when does the per-traveller info collection
   (passport, dietary, seat preference) happen? Sub-stage after BOOK?
   Parallel with APPROVE?

9. **Visa sub-quest** — Pattern 02 international over-cap mentioned a
   visa side-quest at SEARCH. Sub-stage of SEARCH? Or a separate
   parallel branch? How does it block BOOK?

10. **Multi-language UX** — brief parser is bilingual (zh-CN + en) by
    prompt design. Should the AI's *responses* match the user's
    language? Today it's English regardless. Per-org default + override?

11. **Error recovery** — when a tool fails (e.g., GLM 5xx, flight
    inventory empty), what's the user-facing message? Today we throw.
    Better: AI generates a graceful error DSL?

12. **"Edit my brief"** — should the user be able to go back and edit a
    completed brief (e.g., realize they meant Pretoria not Joburg)? If
    yes, does that re-trigger PLAN automatically?

13. **Trust visibility** — should the audit chain be visible to the user
    (debug drawer? "show AI's work" expand?), or only to admins?

14. **Confidence in DSL output** — should each AI pick include a
    confidence chip ("AI confidence: high" with reasoning)? Useful for
    enterprise trust signals; might be theatrical.

---

## 13. Out of scope for this PRD

- Auth, SSO, RBAC
- Billing
- Mobile native (web-first; mobile is responsive)
- Multi-org tenancy beyond seed orgs
- Reporting / dashboards beyond the trip-level views
- Real GDS integration
- SARS eFiling actual submission

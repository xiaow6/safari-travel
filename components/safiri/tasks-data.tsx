// @ts-nocheck
"use client";

import { Icon } from "./atoms";
import { stepViews } from "./step-views";
import { AutoApproveStamp, NotifyOutput, OutputCard, PageLink, RoutingCard, makePageLink } from "./step-output";

export const buildTasks = () => {
  const sv = stepViews;

  return [
    {
      id: "TASK-29481", pattern: "03",
      title: "Group trip · 5 people · Cape Town for FSCA",
      summary: "Step 5 of 6 · awaiting manager approval",
      state: "awaiting-approval",
      currentStep: 5, totalSteps: 6,
      time: "14:32 · 12m ago",
      user: "Sipho van Rooyen",
      userPrompt: "I need to take 5 of my Risk team to Cape Town for the FSCA quarterly review next Tuesday — back Thursday evening. We'll need to share a hotel near V&A.",
      steps: [
        { id: "s1", title: "Trip brief drafted", state: "done",
          aiSay: `Sawubona Sipho. I parsed that as a 3-day group trip for 5 people from your Risk team to Cape Town for the FSCA quarterly review, Tue 19 → Thu 21 May, V&A area.\n\nI've drafted the brief — please check it. The cost estimate is around R 42 500, but because that's over your Tier 3 self-approval cap (R 35k), this will route to L. Tshabalala once we have all the details. I'll handle that automatically at the right step.`,
          thought: "Parsed user message → group trip. Loaded Sipho's profile (Tier 3, RISK-OPS-2026). Detected 5 travellers from team. Flagged: total > self-cap.",
          tools: [
            { fn: "intent.parse", args: "(user_msg)", result: "group_trip_brief", done: true },
            { fn: "profile.lookup", args: "(Sipho v.R.)", result: "Tier 3, RISK-OPS-2026", done: true },
            { fn: "team.identify", args: "(Sipho's team)", result: "5 travellers", done: true },
          ],
          preview: { icon: "file", title: "Trip Brief · 5 pax · ~R 42 500", meta: "confirmed" },
          View: sv.Step1_TripBrief,
        },
        { id: "s2", title: "Passenger details from team", state: "running",
          aiSay: `Sending each colleague a short intake form via WhatsApp + email. They scan a QR or tap a link — takes ~40s to fill in.\n\n2 of 4 have submitted (Lerato, Thabo). Naledi opened the link but hasn't finished. Kgosi hasn't tapped yet — I'll re-nudge in 2h.\n\nI can proceed with provisional bookings now and update names when the last 2 come through. Want me to wait or proceed?`,
          thought: "Generated secure one-time intake link scoped to this trip. Sent via 4 channels.",
          tools: [
            { fn: "intake.create", args: "(trip=29481, pax=4)", result: "link issued", done: true },
            { fn: "whatsapp.send", args: "(4 numbers)", result: "delivered 4/4", done: true },
            { fn: "intake.poll", args: "()", result: "2/4 done · 1 viewed · 1 pending", done: false },
          ],
          preview: { icon: "qr", title: "2 of 4 received · auto-nudging", meta: "running" },
          View: sv.Step2_PassportCollect,
        },
        { id: "s3", title: "Search & shortlist", state: "done",
          aiSay: `Done searching. Here's my recommended combo:\n\n• FlySafair FA213 + FA216 return · 5 seats together, all morning, all economy · R 12 420\n• Radisson Red V&A · 3 rooms × 2 nights · within cap · R 16 080\n• Bolt corporate · 4 airport transfers · R 1 360\n\nTotal: R 38 240. R 4 260 saved vs. default rankings (FlySafair over SAA, V&A Red over Westin). Picked BEE L1 carrier (FlySafair) per your standing preference. Pick your overrides if any, or just confirm.`,
          thought: "Pulled 23 flight options + 18 hotels. Pre-filtered by team preferences (morning, BEE L1-2, V&A). Saved R 4 260 vs. unranked.",
          tools: [
            { fn: "fares.search", args: "(JNB-CPT, 5 pax)", result: "23 options", done: true },
            { fn: "hotels.search", args: "(CPT V&A, 3 rooms)", result: "18 options", done: true },
            { fn: "rate.lookup", args: "(corp:STDBANK)", result: "FlySafair -8%, Radisson -12%", done: true },
            { fn: "shortlist.rank", args: "(team_prefs)", result: "top 3 per category", done: true },
          ],
          preview: { icon: "plane2", title: "FlySafair + Radisson · R 38 240", meta: "confirmed" },
          View: sv.Step3_BookingSearch,
        },
        { id: "s4", title: "Policy & budget validation", state: "done",
          aiSay: `Checked 24 policy rules. All green:\n\n✓ Within team budget (R 184k of R 4.2m remaining on RISK-OPS-2026)\n✓ Within Domestic SA policy v2.4\n✓ FlySafair · BEE Level 1 (preferred)\n✓ R 4 982 VAT auto-claimable\n\nOne thing: group total R 38 240 > R 35k self-approval cap → routes to L. Tshabalala next. Standard.`,
          thought: "Evaluated 24 rules. Found 1 routing trigger (group over R 35k).",
          tools: [
            { fn: "policy.evaluate", args: "(v2.4)", result: "24/24 pass", done: true },
            { fn: "budget.check", args: "(RISK-OPS-2026)", result: "R 184k remaining", done: true },
            { fn: "vat.flag", args: "()", result: "R 4 982 recoverable", done: true },
          ],
          preview: { icon: "shield", title: "All checks passed · auto", meta: "compliance" },
          View: sv.Step4_PolicyCheck,
        },
        { id: "s5", title: "Route to manager", state: "needs-input",
          aiSay: `Routed to L. Tshabalala. I sent her a one-line summary with:\n\n• The booking cart (R 38 240)\n• My compliance check (all 24 rules pass)\n• Your team's faces (so she can spot her own reports)\n• A recommendation: Approve (I gave 87% confidence)\n\nShe typically replies in 47 min for group trips. I'll WhatsApp you the moment she decides — or you can nudge her now if it's urgent.`,
          thought: "Routed per ApprovalFlows v3.1 (group > R 35k → direct manager). Sent dual-channel notification.",
          tools: [
            { fn: "approval.route", args: "(rule=group_over_35k)", result: "→ L. Tshabalala", done: true },
            { fn: "notify.send", args: "(L.T., wa+email)", result: "delivered", done: true },
            { fn: "approval.poll", args: "()", result: "waiting 12m / avg 47m", done: false },
          ],
          preview: { icon: "shield", title: "→ L. Tshabalala · 12m / ETA 47m", meta: "waiting" },
          View: sv.Step5_Approval,
        },
        { id: "s6", title: "Confirm bookings · distribute", state: "pending",
          aiSay: `Once L. Tshabalala approves, I'll execute everything in one shot:\n\n(1) Book 5 FlySafair tickets, charge corporate card\n(2) Confirm 3 Radisson rooms\n(3) Pre-book 4 Bolt airport transfers\n(4) Send each teammate their own itinerary (WhatsApp + email + Google Calendar)\n(5) Add the dinner reservation I'll suggest on Tue night\n\nEstimated time to complete: ~90 seconds after approval.`,
          thought: "Queued — runs after Step 5 completes.",
          tools: [
            { fn: "fares.book", args: "(5 pax)", result: "pending", done: false },
            { fn: "hotel.confirm", args: "(3 rooms)", result: "pending", done: false },
            { fn: "itinerary.distribute", args: "(5)", result: "pending", done: false },
          ],
          preview: { icon: "check", title: "Ready to execute", meta: "queued" },
          View: sv.Step6_Distributed,
        },
      ],
    },

    {
      id: "TASK-29490", pattern: "01",
      title: "Day-trip to Durban · solo · self-approved",
      summary: "4 steps · zero human approval · 38 seconds",
      state: "completed",
      currentStep: 4, totalSteps: 4,
      time: "11:08 · today",
      user: "Lerato Mthembu",
      userPrompt: "Quick day-trip to Durban tomorrow for the customer meeting. Just me, want to be back same day.",
      steps: [
        { id: "p1s1", title: "Brief drafted", state: "done",
          aiSay: `Got it. Day trip Durban tomorrow Tue 25 May, just you. I see two viable round-trip combos — both FlySafair, both well under your Tier 2 self-cap of R 12k. Drafting brief for confirmation.`,
          thought: "Solo · domestic · same-day return. Tier 2 = self-cap R 12k. No approval needed.",
          tools: [
            { fn: "intent.parse", args: "()", result: "solo_day_trip", done: true },
            { fn: "profile.lookup", args: "(Lerato M.)", result: "Tier 2, PB-RETAIL-2026", done: true },
            { fn: "calendar.check", args: "()", result: "free 06:00-20:00", done: true },
          ],
          preview: { icon: "file", title: "Brief · solo · DUR · est. R 1 800", meta: "confirmed" },
          View: ({ onAdvance }) => (
            <PageLink pageIcon="file"
              pageTitle="Trip Brief · day trip · Durban"
              pageSub="Tue 25 May · 06:00 out, 19:30 back · cost centre PB-RETAIL-2026. Tier 2 self-cap of R 12k applies — no approval needed."
              onAdvance={onAdvance} advanceLabel="Confirm & search"/>
          ),
        },
        { id: "p1s2", title: "Best combo found", state: "done",
          aiSay: `Cheapest sensible combo:\n\n• FlySafair FA204 · JNB→DUR · 06:00 · R 920\n• FlySafair FA245 · DUR→JNB · 19:30 · R 920\n• Bolt corporate · 2 transfers · R 220 (included in corporate)\n\nTotal R 1 840. Within self-cap. I can book the moment you say yes.`,
          thought: "Sorted by your past 'morning out, evening back' pattern. FlySafair beats Mango by R 180 + BEE L1.",
          tools: [
            { fn: "fares.search", args: "(JNB-DUR, 1 pax, same-day)", result: "9 options", done: true },
            { fn: "shortlist.rank", args: "(L's history)", result: "top 3", done: true },
          ],
          preview: { icon: "plane2", title: "FA204 + FA245 · R 1 840", meta: "selected" },
          View: sv.Step3_BookingSearch,
        },
        { id: "p1s3", title: "Auto-approval stamped", state: "done",
          aiSay: `Auto-approved. The Approval Flow says: ≤ R 12k + within policy + Tier 2 = no human needed. Logged to the Audit Ledger so finance has the trail. Cost centre PB-RETAIL-2026 debited.`,
          thought: "Matched rule R02-domestic-self-cap. Stamped + ledger entry.",
          tools: [
            { fn: "policy.evaluate", args: "(v2.4)", result: "auto-pass", done: true },
            { fn: "approval.auto", args: "(R02-domestic-self-cap)", result: "stamped", done: true },
            { fn: "audit.log", args: "()", result: "entry #4129", done: true },
          ],
          preview: { icon: "shield", title: "Auto-approved · R02 rule", meta: "0.4s" },
          View: AutoApproveStamp,
        },
        { id: "p1s4", title: "Booked & distributed", state: "done",
          aiSay: `Done. Both flights booked, R 1 840 charged to your corporate card. Calendar invite sent. Boarding pass in your phone wallet. I'll watch tomorrow morning — if FA204 delays I'll WhatsApp you and find alternatives proactively.`,
          thought: "Booked, captured boarding pass PDFs, calendar updated, Care-02 trip watch activated.",
          tools: [
            { fn: "fares.book", args: "(2 segments)", result: "PNR Y8N4PE / K3MP21", done: true },
            { fn: "card.charge", args: "(R1840)", result: "settled", done: true },
            { fn: "calendar.push", args: "()", result: "added", done: true },
            { fn: "care.watch", args: "(FA204, FA245)", result: "monitoring", done: true },
          ],
          preview: { icon: "check", title: "Confirmed · R 1 840", meta: "done" },
          View: sv.Step6_Distributed,
        },
      ],
    },

    {
      id: "TASK-29479", pattern: "02",
      title: "Lagos · AfCFTA · business class (over policy)",
      summary: "Step 5 of 7 · manager approved · awaiting CFO",
      state: "awaiting-approval",
      currentStep: 5, totalSteps: 7,
      time: "yesterday 16:12",
      user: "Mandla Pieterse",
      userPrompt: "I need to fly business to Lagos for the AfCFTA Summit Wed → Fri — over my normal cap, but the conference justifies it.",
      steps: [
        { id: "p2s1", title: "Brief · with variance flag", state: "done",
          aiSay: `Understood. AfCFTA Summit Lagos, Wed → Fri, business class.\n\nHeads up before we go further: biz class on a 4h+ sector is allowed for Tier 3, but pricing will push the total over your R 35k cap. This will need manager sign-off (and CFO if total > R 38k). I'll search anyway and we'll see the real number.`,
          thought: "Tier 3, intl-Africa, biz allowed by class rule but likely over budget cap. Pre-flag visible.",
          tools: [
            { fn: "intent.parse", args: "()", result: "intl_biz_overcap", done: true },
            { fn: "policy.evaluate", args: "(class=biz, sector=4h+)", result: "class allowed", done: true },
            { fn: "policy.flag", args: "(over_cap)", result: "warn", done: true },
          ],
          preview: { icon: "file", title: "Brief · over-cap flagged", meta: "confirmed" },
          View: sv.Step1_TripBrief,
        },
        { id: "p2s2", title: "Best biz options", state: "done",
          aiSay: `Cheapest viable biz fare:\n\n• SAA SA60 14:55 · JNB→LOS · 4h 30m direct · R 29 880 (BEE L1, corporate rate -8%)\n• Lagos Continental · 2 nights · R 8 420\n• NG eVisa expedite · 48h fast-track · R 1 200 (next step)\n• Bolt corporate · 3 transfers · R 1 740\n\nTotal R 41 240. R 6 240 over your cap.\n\nAlternative I considered: KQ economy adds a 6h Nairobi stopover, saves R 18k, but you said biz is needed for working en-route. KQ would mean landing tired before 6 1-on-1s.`,
          thought: "Searched Amadeus + Travelport + direct. SAA dominates on direct/BEE/price. KQ economy considered but rejected per justification.",
          tools: [
            { fn: "fares.search", args: "(JNB-LOS, biz)", result: "12 options", done: true },
            { fn: "fares.search", args: "(JNB-LOS, eco)", result: "9 options", done: true },
            { fn: "rate.lookup", args: "(SAA corp)", result: "-8%", done: true },
            { fn: "hotel.search", args: "(Lagos, near venue)", result: "8 options", done: true },
          ],
          preview: { icon: "plane2", title: "SAA biz + Lagos Continental · R 41 240", meta: "selected" },
          View: sv.Step3_BookingSearch,
        },
        { id: "p2s3", title: "Visa expedite started", state: "done",
          aiSay: `Travel is Wed but standard NG eVisa needs 7 days lead — that won't fly. I started the diplomatic fast-track via SA High Commission (R 1 200, 48h turnaround).\n\nI need a clear photo of your passport biodata page. WhatsApp it to me when you can — I'll fill the form, submit, and update you.`,
          thought: "Detected visa lead-time conflict. Started expedite. Awaiting passport photo from traveller.",
          tools: [
            { fn: "visa.check", args: "(SA→NG, biz)", result: "eVisa · 7d lead · CONFLICT", done: true },
            { fn: "visa.expedite.start", args: "(SA HC channel)", result: "draft form", done: true },
            { fn: "whatsapp.send", args: "(M.P., 'send passport')", result: "delivered", done: true },
          ],
          preview: { icon: "shield", title: "Visa expedite draft · awaits passport", meta: "ok" },
          View: ({ onAdvance }) => (
            <PageLink pageIcon="shield"
              pageTitle="NG eVisa Application · 48h fast-track"
              pageSub="Diplomatic channel via SA High Commission. AI has filled all known fields. Awaiting passport photo from traveller (sent prompt 06:38 via WhatsApp)."
              onAdvance={onAdvance} advanceLabel="Continue · compliance check"/>
          ),
        },
        { id: "p2s4", title: "Compliance check", state: "done",
          aiSay: `Compliance summary: 1 line is over policy.\n\n✓ Class (biz) allowed for Tier 3 on 4h+ sectors\n✗ Total cost R 41 240 vs. cap R 35 000 (+R 6 240, +18%)\n✓ BEE Level 1 carrier\n✓ Hotel within cap\n✓ VAT-recoverable amounts identified\n\nI drafted a justification memo based on your past 2 AfCFTA trips (Dangote + Stanbic IBTC = R 18m fee revenue). You can edit it before it goes to the manager.`,
          thought: "Ran compliance. Drafted variance memo using ROI heuristic from past trips.",
          tools: [
            { fn: "policy.evaluate", args: "()", result: "1 fail (budget cap)", done: true },
            { fn: "compliance.draft_memo", args: "(M.P. history)", result: "184 words", done: true },
          ],
          preview: { icon: "shield", title: "1 variance · justification drafted", meta: "ready" },
          View: sv.Step4_PolicyCheck,
        },
        { id: "p2s5", title: "Routed to manager + CFO", state: "done",
          aiSay: `Routed.\n\nStep 1: L. Tshabalala (your manager) — approved 12m ago. Her note: "AfCFTA strategically important. Biz class fine this time."\n\nStep 2 (now): Routed automatically to S. Naidoo (Dept head · IB) for co-sign because total > R 38k. She's been notified — typical response time 47 min.\n\nStep 3 (if S. Naidoo OK): CFO M. Pieterse himself — wait, that's you. Self-approval blocked. I'll route to the deputy CFO instead.`,
          thought: "Multi-tier routing. Manager already done. Now at Dept Head. Detected self-approval conflict at CFO step, will re-route.",
          tools: [
            { fn: "approval.route", args: "(rule=overcap_intl)", result: "3-stage chain", done: true },
            { fn: "approval.poll[1]", args: "(L.T.)", result: "approved + note", done: true },
            { fn: "approval.detect_conflict", args: "(CFO=self)", result: "reroute deputy", done: true },
            { fn: "notify.send", args: "(S. Naidoo)", result: "delivered", done: true },
          ],
          preview: { icon: "shield", title: "1/2 done · S. Naidoo next", meta: "47m ETA" },
          View: sv.Step5_Approval,
        },
        { id: "p2s6", title: "S. Naidoo's decision", state: "needs-input",
          aiSay: `S. Naidoo is reviewing right now. She has:\n\n• Your full booking cart (R 41 240)\n• My compliance check (1 variance, justified)\n• Your history (22 trips, 94% compliance, 3 prior variances)\n• L. Tshabalala's approval note\n• 3 alternative options I prepared in case she wants to push back\n\nShe can: approve · approve-with-note · decline · or "negotiate with AI" (I'll then propose cheaper alternatives).`,
          thought: "S. Naidoo opened the Approval Decision page 3 min ago.",
          tools: [
            { fn: "approval.poll[2]", args: "(S.N.)", result: "viewing 3m", done: false },
          ],
          preview: { icon: "shield", title: "S. Naidoo deciding now", meta: "needs human" },
          View: ({ onAdvance }) => (
            <PageLink pageIcon="shield"
              pageTitle="Approval Decision · S. Naidoo's view"
              pageSub="The page where the dept head reviews. AI's recommendation, traveller history, budget impact, and 3 cheaper alternatives are all surfaced. → Click Approvals in left nav, then 'Lagos · AfCFTA biz class' to see this page."
              onAdvance={onAdvance} advanceLabel="Simulate · she approves"/>
          ),
        },
        { id: "p2s7", title: "Execute on approval", state: "pending",
          aiSay: `When S. Naidoo approves, I'll execute in order: book SAA, confirm hotel, submit visa application (need your passport photo first), pre-book Bolt, charge corporate card, push to your calendar, and notify the Lagos office that you're arriving Wed 19:30.`,
          thought: "Queued.",
          tools: [
            { fn: "fares.book", args: "()", result: "pending", done: false },
            { fn: "visa.submit", args: "()", result: "pending · awaits passport", done: false },
          ],
          preview: { icon: "check", title: "Ready to execute on approval", meta: "queued" },
          View: sv.Step6_Distributed,
        },
      ],
    },

    {
      id: "TASK-29501", pattern: "04",
      title: "Booking on behalf · M. Pieterse → London",
      summary: "4 steps · self-approved (EA permission) · done",
      state: "completed",
      currentStep: 4, totalSteps: 4,
      time: "10:14 today",
      user: "Naledi Khumalo",
      userPrompt: "Book Mandla to London next Tuesday, Claridge's, biz class.",
      steps: [
        { id: "p4s1", title: "Switching to Mandla's profile", state: "done",
          aiSay: `Switching context. You (Naledi) are listed as M. Pieterse's EA with a book-on-behalf grant — verified.\n\nWorking from Mandla's profile now: Tier 4, BA Executive Gold, prefers Window, Halal meals, no spice. I'll prep the booking under his policy, not yours. You'll see "Acting on behalf" badges on everything.`,
          thought: "Permission check passed. All subsequent actions in this task run under Mandla's policy + budget but logged with Naledi's identity.",
          tools: [
            { fn: "profile.switch", args: "(target=M.P.)", result: "loaded", done: true },
            { fn: "permission.check", args: "(grant=on-behalf, EA=Naledi)", result: "ok", done: true },
            { fn: "audit.log", args: "()", result: "context_switch entry", done: true },
          ],
          preview: { icon: "user", title: "Acting on behalf of M. Pieterse", meta: "Tier 4" },
          View: sv.Step1_TripBrief,
        },
        { id: "p4s2", title: "Searched with senior prefs", state: "done",
          aiSay: `Applied Mandla's preferences:\n\n• BA SA Express LHR direct · biz · seat 2A (window, Gold-priority boarding) · R 78 400\n• Claridge's · Standard King · 3 nights · R 37 200 (his preferred property, booked direct)\n• Heathrow Express + black cab vouchers · R 1 800\n\nTotal R 117 400. Within Tier 4 cap of R 180k. BA Gold points earned: 18 240.`,
          thought: "Strongly biased to BA + Claridge's based on his last 8 London trips.",
          tools: [
            { fn: "fares.search", args: "(JNB-LHR, biz, prefer=BA)", result: "3 options", done: true },
            { fn: "hotel.search", args: "(LON Mayfair, Claridge's)", result: "1 prop", done: true },
          ],
          preview: { icon: "plane2", title: "BA + Claridge's · R 117 400", meta: "Mandla's prefs" },
          View: sv.Step3_BookingSearch,
        },
        { id: "p4s3", title: "Auto-approved · on-behalf permission", state: "done",
          aiSay: `Auto-approved via your book-on-behalf permission for Mandla. No further sign-off needed under Tier 4 self-approval rules.\n\nAudit log: Booked at 10:18 SAST by N. Khumalo on behalf of M. Pieterse. Permission grant #PRM-1284. Reason for variance: none (within all caps).`,
          thought: "Two audit entries: (1) booker = Naledi, (2) traveller = Mandla. Both visible to compliance.",
          tools: [
            { fn: "approval.auto", args: "(on_behalf_grant=PRM-1284)", result: "stamped", done: true },
            { fn: "audit.log[booker]", args: "(N.K.)", result: "entry #4128", done: true },
            { fn: "audit.log[traveller]", args: "(M.P.)", result: "entry #4129", done: true },
          ],
          preview: { icon: "shield", title: "Auto-approved · grant PRM-1284", meta: "0.5s" },
          View: ({ onAdvance }) => (
            <div style={{padding: "20px 28px 40px", maxWidth: 900, margin: "0 auto"}}>
              <OutputCard
                kind="policy-stamp"
                title="Auto-approved · on-behalf grant"
                body="Two audit entries written: one under N. Khumalo (booker), one under M. Pieterse (traveller). Both are visible to Finance and Compliance. Either party can review or revoke within 6h."
                badges={[
                  { tone: "savanna", l: "Grant PRM-1284" },
                  { tone: undefined, l: "EA-of-Mandla" },
                  { tone: undefined, l: "Tier 4 self-cap rule" },
                ]}
                rows={[
                  { icon: "user", l: "Booker", v: "N. Khumalo (EA)" },
                  { icon: "user", l: "Traveller", v: "M. Pieterse (CFO)" },
                  { icon: "shield", l: "Permission", v: "PRM-1284 · valid until 2027" },
                  { icon: "clock", l: "Override window", v: "6 hours" },
                ]}
              />
              {onAdvance && (
                <div style={{marginTop: 18, display: "flex", justifyContent: "flex-end"}}>
                  <button className="btn btn--primary" onClick={onAdvance}>Continue <Icon name="arrow" size={12}/></button>
                </div>
              )}
            </div>
          ),
        },
        { id: "p4s4", title: "Booked · dual notify", state: "done",
          aiSay: `Done. R 117 400 charged. Tickets, hotel, transport confirmed.\n\nNotifications sent:\n\n• To Mandla (traveller): full itinerary via WhatsApp + email + calendar. Has 6h override window if anything's wrong.\n• To you (Naledi, EA): receipts cc'd, booking pack PDF in your inbox.\n\nThe Lagos diplomatic team has been pre-notified to coordinate his car at LHR.`,
          thought: "Dual notification fan-out. Override watcher armed for 6h.",
          tools: [
            { fn: "fares.book", args: "()", result: "PNR confirmed", done: true },
            { fn: "card.charge", args: "(R117400, corp)", result: "settled", done: true },
            { fn: "notify.dual", args: "(M.P., N.K.)", result: "delivered", done: true },
            { fn: "override.window.arm", args: "(6h)", result: "watching", done: true },
          ],
          preview: { icon: "check", title: "Booked · dual notify · done", meta: "completed" },
          View: sv.Step6_Distributed,
        },
      ],
    },

    {
      id: "TASK-29488", pattern: "05",
      title: "Trip change · CPT return moved to Sat",
      summary: "3 steps · auto-approved · executed",
      state: "completed",
      currentStep: 3, totalSteps: 3,
      time: "07:42 today",
      user: "Sipho van Rooyen",
      userPrompt: "My Wed FSCA meeting moved to Friday — push my return flight to Sat morning.",
      steps: [
        { id: "p5s1", title: "Existing trip pulled", state: "done",
          aiSay: `Found it: your CPT trip SF-29481, currently Tue → Thu. I need to:\n\n(1) Extend Radisson by 2 nights (Thu, Fri)\n(2) Cancel return flight FA216 (Thu 18:50)\n(3) Book new return for Saturday morning\n\nSame hotel ok? Same airline? Any time preference for Sat return?`,
          thought: "Pulled active trip. Identified the deltas. Asked clarifying Q.",
          tools: [
            { fn: "trips.get", args: "(SF-29481)", result: "loaded · 4 bookings", done: true },
            { fn: "change.scope", args: "(meeting Wed→Fri)", result: "+2 nights, return shift", done: true },
          ],
          preview: { icon: "edit", title: "Change scoped · +2 nights, return Sat", meta: "confirmed" },
          View: ({ onAdvance }) => (
            <PageLink pageIcon="plane"
              pageTitle="Trip Detail · SF-29481 · current itinerary"
              pageSub="Loaded the active trip. Diff highlighted: Thu return → Sat return + 2 extra nights. Same Radisson, same FlySafair preferred."
              onAdvance={onAdvance} advanceLabel="Search change options"/>
          ),
        },
        { id: "p5s2", title: "Three options ranked", state: "done",
          aiSay: `Three options. Recommended:\n\n• FlySafair FA218 · Sat 22 May · 14:25 · same airline\n• Radisson Red V&A · 2 extra nights · same room\n• Bolt times shifted, no extra cost\n\nTotal delta: +R 3 320. Under your auto-approve threshold of R 5k for changes → no re-approval needed.\n\nIf you'd rather save: Mango Sat 08:30 saves R 110 but is an early morning flight you usually avoid.`,
          thought: "Two viable options + one inferior. Within auto-approve delta cap.",
          tools: [
            { fn: "fares.search", args: "(CPT-JNB, Sat 22)", result: "12 options", done: true },
            { fn: "hotel.extend", args: "(2 nts)", result: "available, same rate", done: true },
            { fn: "change.cost", args: "()", result: "+R 3 320", done: true },
            { fn: "policy.evaluate", args: "(change_delta < R 5k)", result: "auto-approve eligible", done: true },
          ],
          preview: { icon: "refresh", title: "+R 3 320 · auto-approve eligible", meta: "selected" },
          View: ({ onAdvance }) => (
            <PageLink pageIcon="refresh"
              pageTitle="Change Options · 3 ranked alternatives"
              pageSub="The Change Flow page where you pick between options. AI ranked by total cost + your historical morning/evening preference. Option 1 wins."
              onAdvance={onAdvance} advanceLabel="Confirm option 1"/>
          ),
        },
        { id: "p5s3", title: "Executed in one shot", state: "done",
          aiSay: `Done. All in 4 seconds:\n\n✓ Cancelled FA216 · refunded R 480 to corporate card\n✓ Booked FA218 Sat 14:25 · seat 14C · R 1 480\n✓ Extended Radisson · 2 extra nights · R 5 800\n✓ Calendar updated · old Thu invite removed, Sat return added\n✓ Notified L. Mthembu (your Wed dinner) — moved to Fri 19:00\n\nTotal change: +R 3 320 (charged) net of refund.\n\nOne bonus: I noticed Test Kitchen Friday is fully booked. I held a 19:00 slot at Chef's Warehouse instead — declinable.`,
          thought: "Multi-step execution succeeded. Care-02 prompted with bonus dinner action.",
          tools: [
            { fn: "fares.cancel", args: "(FA216)", result: "refund R 480", done: true },
            { fn: "fares.book", args: "(FA218)", result: "PNR", done: true },
            { fn: "hotel.extend", args: "(+2 nts)", result: "confirmed", done: true },
            { fn: "calendar.update", args: "(Sipho)", result: "synced", done: true },
            { fn: "notify.send", args: "(L. Mthembu)", result: "delivered", done: true },
            { fn: "care.suggest", args: "(dinner Fri)", result: "Chef's Warehouse held", done: true },
          ],
          preview: { icon: "check", title: "Change executed · +R 3 320", meta: "done" },
          View: sv.Step6_Distributed,
        },
      ],
    },

    {
      id: "TASK-29395", pattern: "06",
      title: "Expense reconcile · Joburg trip · 14 receipts",
      summary: "4 steps · 1 flag pending your review",
      state: "needs-input",
      currentStep: 2, totalSteps: 4,
      time: "06:42 today",
      user: "Sipho van Rooyen",
      userPrompt: "Help me finalise the expenses from last week's Joburg trip.",
      steps: [
        { id: "p6s1", title: "Auto-matched 13/14", state: "done",
          aiSay: `Done a first pass on your Joburg trip SF-29384.\n\n14 receipts found · 13 matched automatically. R 9 184 total spend, R 9 108 on corporate card.\n\n1 receipt I'm unsure about: Truth Coffee R 76, charged 11 May 08:42 — this was on your personal card, the hotel breakfast was included, and there's no business meeting on your calendar at that time. Was this a business coffee?`,
          thought: "Pulled card statements + parsed receipts. One outlier on personal card with no meeting context.",
          tools: [
            { fn: "card.fetch", args: "(corp+personal, 10-11 May)", result: "14 txns", done: true },
            { fn: "receipts.match", args: "(SF-29384)", result: "13/14 ok · 1 flag", done: true },
            { fn: "vat.parse", args: "()", result: "11 SARS-valid", done: true },
          ],
          preview: { icon: "receipt", title: "13 of 14 matched · 1 needs you", meta: "0:32" },
          View: sv.Step1_TripBrief,
        },
        { id: "p6s2", title: "Awaiting your call on the flag", state: "needs-input",
          aiSay: `Tap "Yes, business" or "No, personal" and I'll handle the rest:\n\n• If business → it goes on the expense report, no VAT recovery (R 76 receipt under SARS threshold)\n• If personal → I'll flag it for next payroll deduction, no charge to your trip\n\nEither way takes me 2 seconds. Just need your answer.`,
          thought: "Blocked on user decision.",
          tools: [
            { fn: "user.ask", args: "(flag=Truth Coffee)", result: "waiting", done: false },
          ],
          preview: { icon: "alert", title: "Truth Coffee R 76 · business or personal?", meta: "needs you" },
          View: ({ onAdvance }) => (
            <div style={{padding: "20px 28px 40px", maxWidth: 900, margin: "0 auto"}}>
              <OutputCard
                kind="page-link"
                title="Expense Reconciliation page · open to the flag"
                body="The traveller sees a full receipt table on this page. The flagged row has a quick yes/no button to resolve."
                cta="Open page"
              />
              <div style={{display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 18}}>
                <button className="btn btn--secondary" style={{justifyContent: "center", padding: "12px 14px"}}>
                  <Icon name="x" size={12}/> No · personal
                </button>
                <button className="btn btn--primary" style={{justifyContent: "center", padding: "12px 14px"}} onClick={onAdvance}>
                  <Icon name="check" size={12}/> Yes · business
                </button>
              </div>
            </div>
          ),
        },
        { id: "p6s3", title: "VAT batch prepared", state: "pending",
          aiSay: `(After you resolve the flag) I'll bundle this trip's 11 SARS-valid invoices into the Q3 VAT recovery pack. R 1 198 to recover, going into Finance's next eFiling submission.`,
          thought: "Will run after Step 2.",
          tools: [
            { fn: "vat.batch.add", args: "(Q3 2026, 11 invoices)", result: "pending", done: false },
          ],
          preview: { icon: "wallet", title: "R 1 198 VAT into Q3 batch", meta: "queued" },
          View: ({ onAdvance }) => (
            <PageLink pageIcon="wallet"
              pageTitle="VAT Recovery Pack · Q3 2026 · finance view"
              pageSub="This trip's R 1 198 gets added to the company-wide Q3 batch (R 412 800 total). Finance reviews and submits to SARS eFiling."
              onAdvance={onAdvance} advanceLabel="Continue · submit to GL"/>
          ),
        },
        { id: "p6s4", title: "Posted to GL · done", state: "pending",
          aiSay: `(Final step) Submit the expense report. R 9 108 reconciled to corporate card, R 76 flagged for payroll if personal. VAT slot reserved for SARS Sep submission. Done.`,
          thought: "Final ledger post.",
          tools: [
            { fn: "ledger.post", args: "()", result: "pending", done: false },
            { fn: "payroll.flag", args: "()", result: "pending if personal", done: false },
          ],
          preview: { icon: "check", title: "Submit & post", meta: "queued" },
          View: sv.Step6_Distributed,
        },
      ],
    },
  ];
};

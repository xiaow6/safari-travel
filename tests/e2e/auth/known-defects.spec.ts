import { approvalSheet, humanPane, reviewerRow, watchConsole } from "../fixtures";
import { DURBAN_PROMPT, approvalsRow, expect, getTrip, planTrip, resourceStatus, signIn, startTile, test } from "./auth-fixtures";
import { PNG, addReceipt, emptyClaim, receiptEntry, soloClaim } from "./receipt-helpers";
import { withSiphoAsDepartmentHead } from "./policy-helpers";

/**
 * Defects specific to required sign-in that have been fixed, kept as
 * regression tests. A new defect is pinned here with `test.fail` until fixed.
 * Authorisation regressions at the API live in api-access.spec.ts.
 */

test("a setup link opens a page where the person can choose a password", async ({ page, newVisitor }) => {
  // Fixed: app/set-password/page.tsx now serves the link an administrator
  // generates with POST /api/admin/users/{id}/invite. Kept as a regression test.
  await signIn(page, "admin");
  const users = await (await page.request.get("/api/admin/users?status=active&pageSize=1&q=marais")).json();
  const invite = await page.request.post(`/api/admin/users/${users.users[0].id}/invite`, { data: {} });
  expect(invite.status()).toBe(201);
  const { path } = await invite.json() as { path: string };

  const visitor = await newVisitor();
  const response = await visitor.goto(path);
  expect(response?.status()).toBe(200);
  await expect(visitor.getByRole("heading", { name: /password/i })).toBeVisible();
  await expect(visitor.getByLabel(/password/i).first()).toBeVisible();
});

test("the sign-in page loads without console errors", async ({ newVisitor }) => {
  // Fixed: signed out, GET /api/auth/me answers 200 with user: null instead
  // of a 401 that Chrome logged on every visit. Kept as a regression test.
  const visitor = await newVisitor();
  const problems = watchConsole(visitor);
  await visitor.goto("/login");
  await expect(visitor.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(problems.filter((problem) => resourceStatus(problem) === 401)).toEqual([]);
});

/*
 * Round 6 defects, fixed in UI round 7. The stale second tab and the live
 * traveller page are now covered in live-refresh.spec.ts; this one stays as a
 * regression test.
 */

test.describe("fixed round 6 defects", () => {
  test("the finance Home counts reconciliations in the demo business month", async ({ signInAs }) => {
    // Low. Repro: sign in as finance (business date Tue 15 Sept 2026, shown in
    // the Home date line). The KPI reads "Reconciled in December 2026" — the
    // real month — so September's work never counts there. Likely:
    // components/safiri/role-home.tsx (new Date() instead of the demo date).
    const finance = await signInAs("finance");
    await expect(finance.getByRole("main")).toContainText("15 Sept 2026");
    await expect(finance.getByRole("region", { name: "Expense reconciliation" })).toContainText("Reconciled in September 2026", { timeout: 3_000 });
  });
});

/*
 * Defects found in round 7 (receipt entry, hotel caps, reports, navigation).
 * Each test states the correct behaviour and is expected to fail today.
 */

test.describe("round 7 defects", () => {
  test("the owner's delegate can enter receipts on the claim the server lets them change", async ({ signInAs }) => {
    // Medium (dead end). Repro: the CFO (Mandla) books the self-service trip and
    // opens reconciliation; his assistant Naledi, who holds his on-behalf grant,
    // opens the claim: the server serves it and accepts her receipts, but the
    // page shows no "Add a receipt". Likely: components/safiri/receipt-entry.tsx
    // useCanEnterReceipts (owner, finance, admin only; "a delegate is checked by the server").
    const cfo = await signInAs("cfo");
    const claimId = await soloClaim(cfo);
    const assistant = await signInAs("assistant");
    expect((await getTrip(assistant, claimId)).stage).toBe("match");
    await assistant.goto(`/#trip/${claimId}`);
    await expect(humanPane(assistant)).toBeVisible();
    await expect(receiptEntry(assistant).getByRole("button", { name: "Add a receipt" })).toBeVisible({ timeout: 5_000 });
  });

  test("a fellow traveller does not get a 'trip' view of the owner's expense claim", async ({ signInAs, allowResourceError }) => {
    // Medium (wrong information, privacy). Repro: Sipho's guided Cape Town trip
    // lists four colleagues as travellers; once he reconciles, any of them can
    // open his expense claim and reads "You are travelling on this trip … No
    // travel has been chosen for this trip yet." (Round 8: the party no longer
    // includes the manager, so the check uses the first companion.) Likely:
    // lib/auth/trip-view.ts / lib/auth/access.ts (traveller access carried over
    // to the expense claim) and components/safiri/traveller-trip.tsx.
    const employee = await signInAs("employee");
    const manager = await signInAs("manager");
    const claimId = await emptyClaim(employee, manager);
    await addReceipt(employee, { supplier: "Truth Coffee", amount: "76" });
    const companion = await signInAs("companion");
    allowResourceError(new RegExp(`^/api/trips/${claimId}$`), 404);
    await companion.goto(`/#trip/${claimId}`);
    await expect(companion.getByText("This trip doesn't exist, or it isn't shared with you.")).toBeVisible({ timeout: 5_000 });
  });

  test("the claim's assistant summary follows the receipts typed in", async ({ signInAs }) => {
    // Low (stale numbers). Repro: open an empty claim, add a receipt through the
    // form: the assistant still says "0 of 0 sample receipts matched; 0 need your
    // review" beside the list showing the new receipt. Likely: lib/pipeline/demo.ts
    // (match-stage narrative written once from the sample set, never refreshed).
    const employee = await signInAs("employee");
    await soloClaim(employee);
    await addReceipt(employee, { supplier: "Truth Coffee", amount: "76" });
    await employee.reload();
    await expect(employee.getByRole("button", { name: "Change Truth Coffee" })).toBeVisible();
    await expect(employee.getByText(/0 of 0 sample receipts matched/)).toHaveCount(0, { timeout: 3_000 });
  });

  test("one receipt is counted as '1 receipt'", async ({ signInAs }) => {
    // Cosmetic. The claim's list header reads "1 receipts".
    // Likely: components/safiri/stage-views.tsx ({receipts.length} receipts).
    const employee = await signInAs("employee");
    await soloClaim(employee);
    await addReceipt(employee, { supplier: "Truth Coffee", amount: "76" });
    await expect(humanPane(employee).getByText("1 receipt", { exact: true })).toBeVisible({ timeout: 3_000 });
  });

  test("the oversize message gives the file's real size, not one equal to the limit", async ({ signInAs }) => {
    // Cosmetic. A 5 MB + 70 bytes PNG is refused with "The document is 5.0 MB;
    // the limit is 5 MB." — the two numbers read the same. Likely:
    // components/safiri/receipt-entry.tsx (size rounded to one decimal).
    const employee = await signInAs("employee");
    await soloClaim(employee);
    const entry = receiptEntry(employee);
    await entry.getByRole("button", { name: "Add a receipt" }).click();
    const form = entry.getByRole("form", { name: "New receipt" });
    await form.getByLabel("Receipt document (optional)").setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]) });
    await form.getByLabel("Supplier").fill("Big scan");
    await form.getByLabel("Amount on the receipt").fill("10");
    await form.getByRole("button", { name: "Save receipt" }).click();
    const alert = form.getByRole("alert").filter({ hasText: "the limit is 5 MB" });
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText("is 5.0 MB", { timeout: 2_000 });
  });

  test("two administrators editing hotel caps at once: the second save does not silently undo the first", async ({ signInAs }) => {
    // Medium (lost update). Repro: two administrators open Hotel caps; one sets a
    // default of R 4 000 and saves; the other, still on the old page, adds a
    // Durban cap and saves: the default is gone, with no warning to either.
    // Likely: app/api/admin/hotel-caps/route.ts (PUT replaces the whole policy
    // with no version check) and components/safiri/admin-hotel-caps.tsx.
    const first = await signInAs("admin");
    const before = await (await first.request.get("/api/admin/hotel-caps")).json();
    try {
      await first.request.put("/api/admin/hotel-caps", { data: { defaultNightlyCapZar: null, seasons: [], cities: [] } });
      const second = await signInAs("admin");
      for (const page of [first, second]) {
        await page.getByRole("button", { name: "Hotel caps", exact: true }).click();
        await expect(page.getByRole("form", { name: "Hotel caps" })).toBeVisible();
      }
      await first.getByLabel("Default nightly cap (R)").fill("4000");
      await first.getByRole("button", { name: "Save hotel caps" }).click();
      await expect(first.getByTestId("hotel-caps-result")).toBeVisible();

      await second.getByLabel("Add a city").selectOption({ label: "Durban (DUR)" });
      await second.getByRole("button", { name: "Add city" }).click();
      await second.getByLabel("Durban Standard cap (R)").fill("1800");
      await second.getByRole("button", { name: "Save hotel caps" }).click();
      await expect(second.getByTestId("hotel-caps-result")).toBeVisible();
      // Either the second save is refused as out of date, or the first change survives.
      const after = await (await second.request.get("/api/admin/hotel-caps")).json();
      // Today it says "Saved: the default cap and the city caps changed." and the default is gone.
      const refused = (await second.getByTestId("hotel-caps-result").getAttribute("role")) === "alert";
      expect(refused || after.defaultNightlyCapZar === 4000).toBe(true);
    } finally {
      const view = before as { configured: boolean; defaultNightlyCapZar: number | null; seasons: unknown[]; rows: Array<{ city: string; caps: unknown }> };
      await first.request.put("/api/admin/hotel-caps", { data: view.configured
        ? { defaultNightlyCapZar: view.defaultNightlyCapZar, seasons: view.seasons, cities: view.rows.map((row) => ({ city: row.city, caps: row.caps })) }
        : { defaultNightlyCapZar: null, seasons: [], cities: [] } });
    }
  });
});

/*
 * Defects found in round 8 (destinations, conflict of interest, first run).
 * Each test states the correct behaviour and is expected to fail today.
 */

test.describe("round 8 defects", () => {
  test("a new organisation's pages carry its own name, not the example tenant's", async ({ signInAs }) => {
    // Medium (wrong organisation shown). Repro: create an organisation and its
    // first administrator with scripts/create-org.ts and create-admin.ts, sign
    // in: the sidebar says "Standard Bank Group", Home and the AI Hub say
    // "· Standard Bank". Likely: components/safiri/shell.tsx:83, hub.tsx:83 and
    // role-home.tsx:89 (the example tenant's name is hard-coded).
    // Fixed in UI round 9 (U2): the name is read from the session, never a fixed tenant.
    const page = await signInAs("freshAdmin");
    await expect(page.getByRole("main")).toContainText("Hello, Ayanda.");
    await expect(page.getByText(/Standard Bank/)).toHaveCount(0, { timeout: 2_000 });
  });

  test("the guided example in a one-person organisation is priced for the people on it", async ({ signInAs }) => {
    // Medium (wrong number). Repro: the new organisation's first administrator
    // selects Start guided demo: the brief says "Travellers 1 person" but the
    // cart is the five-traveller one (flight R 12 420, hotel R 16 080, total
    // R 29 860), and the request is held over budget and tier limit because of
    // it. Likely: lib/pipeline/scenarios.ts / lib/pipeline/demo.ts (fixed cart
    // kept when the party shrinks to the travellers the organisation has).
    test.fail();
    const page = await signInAs("freshAdmin");
    const id = await startTile(page, "Start guided demo");
    const trip = await getTrip(page, id);
    expect(trip.travellerIds).toHaveLength(1);
    await expect(page.getByRole("main")).toContainText(/\b1 person\b/);
    await expect(page.getByRole("main")).not.toContainText("R 29 860", { timeout: 2_000 });
  });

  test("a rerouted decision says why it went to someone else", async ({ signInAs }) => {
    // Low (missing explanation). Repro: make Sipho head of Risk & Compliance,
    // let him start the two-step request: the department decision goes to his
    // manager (conflict of interest, audited as approval:route:conflict-rerouted),
    // but neither his page nor the manager's sheet says why it is not the
    // department head's. Likely: components/safiri/stage-views.tsx (approval
    // route ignores approvalWorkflow.steps[].conflict).
    test.fail();
    const admin = await signInAs("admin");
    await withSiphoAsDepartmentHead(admin, async () => {
      const owner = await signInAs("employee");
      const id = await startTile(owner, "Start two-step approval");
      await expect(reviewerRow(owner, "Department head")).toBeVisible();
      await expect(owner.getByRole("main").getByText(/conflict of interest|own request|instead of/i).first()).toBeVisible({ timeout: 3_000 });
      const head = await signInAs("manager");
      await (await approvalsRow(head, "Lagos", id)).click();
      await expect(approvalSheet(head).getByText(/conflict of interest|instead of/i).first()).toBeVisible({ timeout: 3_000 });
    });
  });

  test("a manager whose own request cannot be routed is told the real reason", async ({ signInAs, allowResourceError }) => {
    // Low (misleading message). Repro: Lerato (department head and the
    // organisation's no-manager approver) starts the two-step request. The
    // server refuses: she is the department head and her manager is already
    // the CFO step. The Hub says "no approver is set up for it", which sends
    // her to an administrator to fix settings that are complete. Likely:
    // components/safiri/hub.tsx (one sentence for every
    // approval_routing_unresolved) and lib/pipeline/approval.ts.
    test.fail();
    allowResourceError(/^\/api\/trips\/start$/, 409);
    const manager = await signInAs("manager");
    await manager.getByRole("button", { name: "AI Hub", exact: true }).click();
    // Since round 9 (D3) the scenario tiles are not shown to a manager in required
    // sign-in mode, so this repro stops here, quickly, until it is rewritten.
    await manager.getByRole("button", { name: "Start two-step approval" }).click({ timeout: 3_000 });
    const alert = manager.getByRole("alert").filter({ hasText: "can't be sent for approval" });
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText("no approver is set up", { timeout: 2_000 });
  });

  test("a request to an extra-approval destination shows the two-step route while it is planned", async ({ signInAs }) => {
    // Low (contradictory). Repro: an administrator sets Nigeria to "Extra
    // approval"; Sipho plans a Lagos trip: the notice says it goes to a two-step
    // approval, but the trip header still reads "Workflow Manager approval" and
    // the progress shows "2. Manager". Likely: components/safiri/live-trip-stage.tsx
    // (workflow label from the draft route, not the destination rule).
    test.fail();
    const admin = await signInAs("admin");
    const before = await (await admin.request.get("/api/admin/destinations")).json() as { destinations: Array<{ code: string; level: string; note: string; advisory?: string | null }> };
    try {
      await admin.request.put("/api/admin/destinations", { data: { destinations: [{ code: "NG", level: "extra-approval", note: "Security review for Nigeria." }] } });
      const owner = await signInAs("employee");
      await planTrip(owner, "Fly me from Johannesburg to Lagos on 2026-10-06, returning 2026-10-07, for a client meeting.");
      await expect(owner.getByTestId("destination-notice")).toContainText("two-step approval");
      await expect(owner.getByRole("navigation", { name: "Trip progress" })).not.toContainText("Manager", { timeout: 3_000 });
    } finally {
      await admin.request.put("/api/admin/destinations", {
        data: { destinations: before.destinations.map(({ code, level, note, advisory }) => ({ code, level, note, ...(advisory ? { advisory } : {}) })) },
      });
    }
  });

  test("the report's default period with sign-in is twelve months", async ({ signInAs }) => {
    // Low (wrong period). Repro: finance opens Reports with sign-in required:
    // the period is 2025-10 to 2026-12 — fifteen months — while "Last 12 months"
    // is greyed out as if it were selected. The first month follows the business
    // calendar, the last the real clock. Likely: components/safiri/reports.tsx
    // (default period mixes the demo business month and new Date()).
    test.fail();
    const finance = await signInAs("finance");
    await finance.getByRole("button", { name: "Reports", exact: true }).click();
    const from = await finance.getByLabel("First month").inputValue();
    const to = await finance.getByLabel("Last month").inputValue();
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5)) + 1;
    expect(`${from}..${to}: ${months} months`).toBe(`${from}..${to}: 12 months`);
  });
});

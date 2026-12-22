import { type Page } from "@playwright/test";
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

const LAGOS_PROMPT = "Fly me from Johannesburg to Lagos on 2026-10-06, returning 2026-10-07, for a client meeting.";

/** Replace the restricted destinations for the length of `body`; restored in finally. */
async function withDestinations(admin: Page, destinations: Array<{ code: string; level: string; note: string }>, body: () => Promise<void>) {
  const before = await (await admin.request.get("/api/admin/destinations")).json() as { destinations: Array<{ code: string; level: string; note: string; advisory?: string | null }> };
  try {
    expect((await admin.request.put("/api/admin/destinations", { data: { destinations } })).status()).toBe(200);
    await body();
  } finally {
    await admin.request.put("/api/admin/destinations", {
      data: { destinations: before.destinations.map(({ code, level, note, advisory }) => ({ code, level, note, ...(advisory ? { advisory } : {}) })) },
    });
  }
}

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
    const page = await signInAs("freshAdmin");
    const id = await startTile(page, "Start guided demo");
    const trip = await getTrip(page, id);
    expect(trip.travellerIds).toHaveLength(1);
    await expect(page.getByRole("main")).not.toContainText("R 29 860", { timeout: 2_000 });
  });

  test("a manager whose own request cannot be routed is told the real reason", async ({ signInAs, allowResourceError }) => {
    // Round 8 pin, fixed in round 11 (Y3). Repro: an administrator sets Nigeria
    // to "Extra approval"; Lerato (department head; her manager Mandla is the
    // CFO step) types a Lagos trip. Since round 10 the refusal comes when she
    // submits it (409 approval_routing_unresolved on the advance call); the
    // page now gives the server's reason instead of "no approver is set up".
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 409);
    await withDestinations(await signInAs("admin"), [{ code: "NG", level: "extra-approval", note: "Security review for Nigeria." }], async () => {
      const manager = await signInAs("manager");
      const id = await planTrip(manager, LAGOS_PROMPT, { submit: false });
      const main = manager.getByRole("main");
      const reason = main.getByLabel("Reason for going outside travel policy");
      if (await reason.isVisible()) await reason.fill("Supplier audit that cannot be done remotely.");
      await main.getByRole("button", { name: "Submit for approval", exact: true }).click();
      const alert = manager.getByRole("alert").filter({ hasText: "You are the department head" }).first();
      await expect(alert).toBeVisible({ timeout: 30_000 });
      await expect(alert).toContainText("cannot decide your own request");
      await expect(manager.getByText("no approver is set up")).toHaveCount(0);
      expect((await getTrip(manager, id)).stage).toBe("plan");
    });
  });

  test("a request to an extra-approval destination shows the two-step route while it is planned", async ({ signInAs }) => {
    // Round 8 pin, fixed in round 9: the planned trip's progress no longer
    // shows the single "Manager" step when the destination needs two approvals.
    await withDestinations(await signInAs("admin"), [{ code: "NG", level: "extra-approval", note: "Security review for Nigeria." }], async () => {
      const owner = await signInAs("employee");
      await planTrip(owner, LAGOS_PROMPT);
      await expect(owner.getByTestId("destination-notice")).toContainText("needs two approvals");
      await expect(owner.getByRole("navigation", { name: "Trip progress" })).not.toContainText("Manager", { timeout: 3_000 });
    });
  });

  test("the report's default period with sign-in is the financial year to date", async ({ signInAs }) => {
    // Round 8 pin (fifteen months, mixing the demo month and the real clock),
    // fixed in round 11 (Y5): the server's financial year to date on the
    // business calendar, January to September 2026 under the demo calendar.
    const finance = await signInAs("finance");
    await finance.getByRole("button", { name: "Reports", exact: true }).click();
    await expect(finance.getByLabel("First month")).toHaveValue("2026-01");
    await expect(finance.getByLabel("Last month")).toHaveValue("2026-09");
    await expect(finance.getByRole("button", { name: "Financial year to date" })).toBeVisible();
  });
});

/*
 * Defects found in round 9 (the first-hour spec), fixed in round 10 (V2 and
 * the itinerary's owner-only finish); kept as regression tests.
 */
test.describe("fixed round 9 defects", () => {
  test("a foreign-currency receipt's rand amount is prefilled from the reference rate", async ({ signInAs }) => {
    // Medium (missing feature the server supports). Repro: an administrator
    // enters a KES reference rate for today (PATCH /api/admin/fx-rates); the
    // employee adds a receipt of KES 2 450 and picks KES: "Rand amount charged
    // (R)" stays empty and saving demands it, although GET /api/expenses/fx-rate
    // answers the amount (and the server would convert a receipt sent without
    // one). Likely: components/safiri/receipt-entry.tsx (never calls
    // /api/expenses/fx-rate; validate() requires amountZar for foreign receipts).
    const admin = await signInAs("admin");
    const rates = await (await admin.request.get("/api/admin/fx-rates")).json() as { updatedAt: string | null; rates: Array<{ currency: string; date: string }> };
    const added = !rates.rates.some((rate) => rate.currency === "KES" && rate.date === "2026-09-15");
    expect((await admin.request.patch("/api/admin/fx-rates", { data: { updatedAt: rates.updatedAt, set: [{ currency: "KES", date: "2026-09-15", zarPerUnit: 0.1368 }] } })).status()).toBe(200);
    try {
      const employee = await signInAs("employee");
      await emptyClaim(employee, await signInAs("manager"));
      const entry = receiptEntry(employee);
      await entry.getByRole("button", { name: "Add a receipt" }).click();
      const form = entry.getByRole("form", { name: "New receipt" });
      await form.getByLabel("Receipt date").fill("2026-09-15");
      await form.getByLabel("Amount on the receipt").fill("2450");
      await form.getByLabel("Currency").selectOption("KES");
      await expect(form.getByLabel("Rand amount charged (R)")).toHaveValue(/^335(\.16)?$/, { timeout: 3_000 });
    } finally {
      if (added) {
        const now = await (await admin.request.get("/api/admin/fx-rates")).json() as { updatedAt: string | null };
        await admin.request.patch("/api/admin/fx-rates", { data: { updatedAt: now.updatedAt, remove: [{ currency: "KES", date: "2026-09-15" }] } });
      }
    }
  });

  test("the approver of a booked trip is not offered the traveller's 'Mark as complete'", async ({ signInAs, allowResourceError }) => {
    // Low (a button that only fails). Repro: Lerato approves Sipho's in-policy
    // Durban request; under "Sipho van Rooyen's trip is booked." her page offers
    // "Mark as complete … so you can claim expenses", an owner's step the server
    // refuses her (advanceDenied → canOperateTrip, 403). Likely:
    // components/safiri/trip-itinerary.tsx:51 (shows `finish` to any viewer).
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 403);
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    await expect.poll(async () => (await getTrip(employee, id)).stage, { timeout: 30_000 }).toBe("approve");
    const manager = await signInAs("manager");
    await (await approvalsRow(manager, "Durban", id)).click();
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(manager.getByTestId("decision-done")).toContainText("Request approved", { timeout: 30_000 });
    await expect(manager.getByRole("button", { name: "Mark as complete" })).toHaveCount(0, { timeout: 3_000 });
  });
});

/*
 * Defects found in round 10.
 */
test.describe("round 10 defects", () => {
  test("the owner of a waiting request can withdraw it from the trip page", async ({ signInAs }) => {
    // Medium (feature unreachable). Repro: Sipho submits a Durban request; his
    // waiting view says "Withdrawing a request yourself is not available yet."
    // and has no "Withdraw request" button, although the approve stage offers
    // the withdraw operation and the server accepts it from him
    // (withdraw.spec.ts). Likely: components/safiri/live-trip-stage.tsx:594
    // drops every OWNER_OPS key (withdraw included) from the operations it
    // passes to the approval sheet, so stage-views.tsx:580 never finds one.
    const owner = await signInAs("employee");
    const id = await planTrip(owner, DURBAN_PROMPT);
    const main = owner.getByRole("main");
    await expect(main.getByRole("heading", { name: "Your request · waiting for approval" })).toBeVisible();
    await main.getByRole("button", { name: "Withdraw request" }).click({ timeout: 3_000 });
    await main.getByRole("button", { name: "Withdraw request" }).click();
    await expect.poll(async () => (await getTrip(owner, id)).stage, { timeout: 30_000 }).toBe("cancelled");
  });

  test("the audit trail's oldest entry does not ask for a person named by the organisation id", async ({ signInAs }) => {
    // Low (console error, 404). Repro: an administrator opens Audit trail; the
    // seed's "seed:tenant" entry is stored with subjectKind "user" and
    // subjectId ORG-stdbank, so the page requests /api/admin/users/ORG-stdbank
    // (404) to show a person's name. Likely: lib/seed/seed.ts:327 (subjectKind
    // should not be "user" for the organisation); the page could also skip ids
    // that are not USR- (components/safiri/admin-org.tsx:542).
    test.fail();
    const admin = await signInAs("admin");
    const failed: string[] = [];
    admin.on("response", (response) => { if (/\/api\/admin\/users\/ORG-/.test(response.url()) && response.status() === 404) failed.push(response.url()); });
    await admin.getByRole("button", { name: "Audit trail", exact: true }).click();
    await expect(admin.getByTestId("audit-entries")).toBeVisible();
    await admin.getByRole("form", { name: "Filter the audit trail" }).getByRole("textbox", { name: "Search" }).fill("seed");
    await expect(admin.getByTestId("audit-entries").locator("tbody tr").first()).toBeVisible();
    await admin.waitForLoadState("networkidle");
    expect(failed).toEqual([]);
  });

  test("the organisation's short name shows where space is short, as the Organisation page says", async ({ signInAs }) => {
    // Low (setting with no visible effect). Repro: on Organisation, save a
    // short name ("used where space is short, such as the sidebar"): the
    // sidebar still shows the full name and no page shows the short one; the
    // client reads shortName (auth-context orgIdentityOf) but never renders it.
    // Likely: components/safiri/shell.tsx:103. Fixed in UI round 11: the sidebar shows the short name.
    const admin = await signInAs("admin");
    const current = await (await admin.request.get("/api/admin/organisation")).json() as { organization: { shortName: string | null; updatedAt: string | null } };
    expect((await admin.request.patch("/api/admin/organisation", { data: { updatedAt: current.organization.updatedAt, shortName: "SB pin" } })).status()).toBe(200);
    try {
      await admin.reload();
      await expect(admin.getByTestId("workspace-org")).toContainText("SB pin", { timeout: 3_000 });
    } finally {
      const now = await (await admin.request.get("/api/admin/organisation")).json() as { organization: { updatedAt: string | null } };
      await admin.request.patch("/api/admin/organisation", { data: { updatedAt: now.organization.updatedAt, shortName: current.organization.shortName } });
    }
  });
});

/*
 * Defects found in round 12.
 */
test.describe("round 12 defects", () => {
  test("a traveller added by an answer is listed by name at once", async ({ signInAs }) => {
    // Low (stale list). Repro: Sipho plans a Lagos trip, selects Edit brief and
    // answers "Add Nomvula Ramaphosa": the brief reads "Travellers · 2" and the
    // cart is priced for two, but the list still names only Sipho until the
    // page is reloaded (same after answering an ambiguous first name). Likely:
    // components/safiri/stage-views.tsx brief-travellers (~638) keeps the
    // travellers enriched by the last GET; action responses carry only ids.
    test.fail();
    const owner = await signInAs("employee");
    await planTrip(owner, LAGOS_PROMPT, { submit: false });
    const main = owner.getByRole("main");
    await expect(main.getByRole("region", { name: "Your cart" })).toBeVisible({ timeout: 30_000 });
    await main.getByRole("button", { name: "Edit brief" }).click();
    await owner.getByRole("textbox", { name: "Your answer…" }).fill("Add Nomvula Ramaphosa");
    await owner.getByRole("button", { name: "Send", exact: true }).click();
    const list = owner.getByTestId("brief-travellers");
    await expect(list).toContainText("Travellers · 2", { timeout: 30_000 });
    await expect(list).toContainText("Nomvula Ramaphosa", { timeout: 3_000 });
  });

  test("the pilot readiness page opens at #admin-readiness", async ({ signInAs }) => {
    // Missing page (round 12, O4). GET /api/admin/pilot-readiness answers and the
    // test e-mail links to /#admin-readiness, but the hash opens the AI Hub; the
    // administration menu has no readiness entry. Likely: components/safiri
    // (App.tsx route table and admin navigation) — being built by the UI session.
    test.fail();
    const admin = await signInAs("admin");
    const api = await admin.request.get("/api/admin/pilot-readiness");
    expect(api.status()).toBe(200);
    const checks = (await api.json()).checks as Array<{ title: string }>;
    await admin.goto("/#admin-readiness");
    await expect(admin.getByRole("heading", { level: 1, name: /readiness/i })).toBeVisible({ timeout: 5_000 });
    for (const check of checks) await expect(admin.getByRole("main")).toContainText(check.title);
  });
});

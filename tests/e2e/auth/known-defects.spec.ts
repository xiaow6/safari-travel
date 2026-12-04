import { approvalSheet, humanPane, reviewerRow, watchConsole } from "../fixtures";
import { DURBAN_PROMPT, expect, getTrip, planTrip, resourceStatus, signIn, test } from "./auth-fixtures";
import { PNG, addReceipt, emptyClaim, receiptEntry, soloClaim } from "./receipt-helpers";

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
 * Defects found in round 6, pinned with test.fail (expected to fail today).
 */

test.describe("round 6 defects", () => {
  test("approving in a second tab after declining in the first explains the trip already changed", async ({ signInAs, allowResourceError }) => {
    // Medium. Repro: Sipho plans Durban; Lerato opens the trip in two tabs,
    // declines (with a note) in tab A, then clicks Approve in tab B. Tab B
    // says "You don't have access to this. Ask the trip owner or your
    // administrator if you need it." (a 403), keeps showing the Approve form
    // and never says the trip was declined. Expected: a conflict message
    // (the trip was already decided) and a refreshed page. Likely:
    // app/api/trips/[id]/advance/route.ts checks the acting reviewer before
    // expectedStage; components/safiri/live-trip-stage.tsx maps 403 to the
    // generic no-access message.
    test.fail();
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 403);
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 409);
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    const tabA = await signInAs("manager");
    const tabB = await tabA.context().newPage();
    await tabA.goto(`/#trip/${id}`);
    await tabB.goto(`/#trip/${id}`);
    await approvalSheet(tabA).getByLabel("Decision note").fill("Not this quarter.");
    await approvalSheet(tabA).getByRole("button", { name: "Decline", exact: true }).click();
    await expect(humanPane(tabA).getByText("Trip cancelled")).toBeVisible();
    await approvalSheet(tabB).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(tabB.getByText(/already (been )?(declined|decided|changed)|was declined|Trip cancelled/i).first()).toBeVisible({ timeout: 5_000 });
    await expect(tabB.getByText("You don't have access to this.", { exact: false })).toHaveCount(0);
  });

  test("the traveller's open trip page shows the manager's decision without a reload", async ({ signInAs }) => {
    // Low (state not refreshing between two signed-in people). Repro: Sipho
    // keeps his Durban request open; Lerato approves it in her browser.
    // Sipho's page keeps "Waiting on Lerato Tshabalala" until he reloads or
    // navigates; the finance Home "Receipts to decide" behaves the same after
    // an employee answers, and so does the Approvals queue — even clicking
    // "Approvals" while on it keeps the old list ("Inbox zero"). Likely: components/safiri/live-trip-stage.tsx and
    // role-home.tsx load once and never poll or refetch on focus.
    test.fail();
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    const manager = await signInAs("manager");
    await manager.goto(`/#trip/${id}`);
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(manager.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await employee.bringToFront();
    await expect(reviewerRow(employee, "Manager")).toContainText("Approved", { timeout: 15_000 });
  });

  test("the finance Home counts reconciliations in the demo business month", async ({ signInAs }) => {
    // Low. Repro: sign in as finance (business date Tue 15 Sept 2026, shown in
    // the Home date line). The KPI reads "Reconciled in December 2026" — the
    // real month — so September's work never counts there. Likely:
    // components/safiri/role-home.tsx (new Date() instead of the demo date).
    test.fail();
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
    test.fail();
    const cfo = await signInAs("cfo");
    const claimId = await soloClaim(cfo);
    const assistant = await signInAs("assistant");
    expect((await getTrip(assistant, claimId)).stage).toBe("match");
    await assistant.goto(`/#trip/${claimId}`);
    await expect(humanPane(assistant)).toBeVisible();
    await expect(receiptEntry(assistant).getByRole("button", { name: "Add a receipt" })).toBeVisible({ timeout: 5_000 });
  });

  test("a fellow traveller does not get a 'trip' view of the owner's expense claim", async ({ signInAs }) => {
    // Medium (wrong information, privacy). Repro: Sipho's guided Cape Town trip
    // lists Lerato as a traveller; once he reconciles, Lerato can open his
    // expense claim and reads "You are travelling on this trip … No travel has
    // been chosen for this trip yet." The owner's manager is meant not to see
    // the claim at all. Likely: lib/auth/trip-view.ts / lib/auth/access.ts
    // (traveller access carried over to the expense claim) and
    // components/safiri/traveller-trip.tsx.
    test.fail();
    const employee = await signInAs("employee");
    const manager = await signInAs("manager");
    const claimId = await emptyClaim(employee, manager);
    await addReceipt(employee, { supplier: "Truth Coffee", amount: "76" });
    await manager.goto(`/#trip/${claimId}`);
    await expect(manager.getByText("This trip doesn't exist, or it isn't shared with you.")).toBeVisible({ timeout: 5_000 });
  });

  test("the claim's assistant summary follows the receipts typed in", async ({ signInAs }) => {
    // Low (stale numbers). Repro: open an empty claim, add a receipt through the
    // form: the assistant still says "0 of 0 sample receipts matched; 0 need your
    // review" beside the list showing the new receipt. Likely: lib/pipeline/demo.ts
    // (match-stage narrative written once from the sample set, never refreshed).
    test.fail();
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
    test.fail();
    const employee = await signInAs("employee");
    await soloClaim(employee);
    await addReceipt(employee, { supplier: "Truth Coffee", amount: "76" });
    await expect(humanPane(employee).getByText("1 receipt", { exact: true })).toBeVisible({ timeout: 3_000 });
  });

  test("the oversize message gives the file's real size, not one equal to the limit", async ({ signInAs }) => {
    // Cosmetic. A 5 MB + 70 bytes PNG is refused with "The document is 5.0 MB;
    // the limit is 5 MB." — the two numbers read the same. Likely:
    // components/safiri/receipt-entry.tsx (size rounded to one decimal).
    test.fail();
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
    test.fail();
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

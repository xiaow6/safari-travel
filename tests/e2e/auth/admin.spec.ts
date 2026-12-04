import { randomBytes } from "node:crypto";
import { expect, fillLogin, loginAlert, signIn, test } from "./auth-fixtures";

/**
 * Administration main line. There is no administration page yet, so the
 * administrator acts through /api/admin/* with their real session (signed in
 * through /login); the new person uses the real sign-in page.
 */

test("admin creates a person, issues a setup link; the person sets a password, signs in, and is locked out on deactivation",
  async ({ page, newVisitor, allowResourceError }) => {
    const admin = await signIn(page, "admin");
    expect(admin.role).toBe("admin");

    const stamp = `${Date.now()}${randomBytes(3).toString("hex")}`;
    const email = `e2e.newhire.${stamp}@sb.co.za`;
    const created = await page.request.post("/api/admin/users", {
      data: { email, firstName: "Thandi", lastName: `Newhire${stamp.slice(-4)}`, role: "employee", department: "Operations", costCentreId: "CC-OPS-FACILITIES-2026" },
    });
    expect(created.status()).toBe(201);
    const user = (await created.json()).user as { id: string; firstName: string; lastName: string; hasPassword: boolean; status: string };
    expect(user).toMatchObject({ hasPassword: false, status: "active" });

    const invite = await page.request.post(`/api/admin/users/${user.id}/invite`, { data: {} });
    expect(invite.status()).toBe(201);
    const { path } = await invite.json() as { path: string };
    expect(path).toMatch(/^\/set-password#token=[\w-]+$/);
    const token = path.split("#token=")[1];

    // The person redeems the link. The /set-password page does not exist yet
    // (see known-defects.spec.ts), so the token goes straight to the API the
    // page is meant to call.
    const newcomer = await newVisitor();
    const password = randomBytes(24).toString("base64url");
    const redeemed = await newcomer.request.post("/api/auth/set-password", { data: { token, password } });
    expect(redeemed.status()).toBe(200);
    expect((await newcomer.request.post("/api/auth/set-password", { data: { token, password } })).status()).toBe(400);

    await fillLogin(newcomer, email, password);
    await expect(newcomer.getByTestId("signed-in-user")).toContainText(`${user.firstName} ${user.lastName}`);
    expect((await newcomer.request.get("/api/auth/me")).status()).toBe(200);

    // Once deactivated, anything the person's open page fetches on its own is
    // refused; that 401 in their console is the behaviour under test.
    allowResourceError(/^\/api\//, 401);
    const deactivated = await page.request.post(`/api/admin/users/${user.id}/deactivate`, { data: {} });
    expect(deactivated.status()).toBe(200);
    expect((await deactivated.json()).user.status).toBe("deactivated");

    // The open session stops working at once…
    expect(await (await newcomer.request.get("/api/auth/me")).json()).toMatchObject({ user: null });
    expect((await newcomer.request.get("/api/trips")).status()).toBe(401);
    // The page may already be leaving for /login on its own (it refreshes in the
    // background and gets a 401), so a reload that is interrupted is fine.
    await newcomer.reload().catch(() => undefined);
    await expect(newcomer).toHaveURL(/\/login$/);

    // …and the right password no longer signs in.
    allowResourceError(/^\/api\/auth\/login$/, 401);
    await fillLogin(newcomer, email, password);
    await expect(loginAlert(newcomer)).toContainText("Invalid email or password.");
    await expect(newcomer.getByTestId("signed-in-user")).toHaveCount(0);
  });

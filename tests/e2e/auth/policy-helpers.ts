import { type Page } from "@playwright/test";
import { expect, people } from "./auth-fixtures";

/**
 * Make Sipho (a director) head of his own department for the duration of
 * `body`, so his two-step requests meet the conflict-of-interest rule. The
 * approval policy is organisation-wide: restored in finally.
 */
const DEPARTMENT = "Risk & Compliance";

export async function withSiphoAsDepartmentHead(admin: Page, body: () => Promise<void>) {
  const before = (await (await admin.request.get("/api/admin/approval-policy")).json()).policy as { departmentHeads: Record<string, string> };
  try {
    const set = await admin.request.patch("/api/admin/approval-policy", { data: { departmentHeads: { ...before.departmentHeads, [DEPARTMENT]: people().employee.id } } });
    expect(set.status(), "department head set").toBe(200);
    await body();
  } finally {
    const restored = await admin.request.patch("/api/admin/approval-policy", { data: { departmentHeads: before.departmentHeads } });
    expect(restored.status(), "approval policy restored").toBe(200);
  }
}


import { type Page } from "@playwright/test";
import { expect, fullName, getTrip, people, planTrip, test } from "./auth-fixtures";

/*
 * Round 12: travellers understood by name and count (Z2), and the "Edit
 * brief" conversation (Z1/Z3), by clicks. Names are colleagues of Sipho in
 * Risk & Compliance whose full names are unique in the seeded organisation;
 * "Refilwe" alone is shared by dozens of people.
 */

const answer = async (page: Page, text: string) => {
  await page.getByRole("textbox", { name: "Your answer…" }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};
const travellers = (page: Page) => page.getByTestId("brief-travellers");
const submit = (page: Page) => page.getByRole("main").getByRole("button", { name: "Submit for approval", exact: true });

test("'Two of us … me and <colleague>' gives two named travellers", async ({ signInAs }) => {
  const owner = await signInAs("employee");
  const id = await planTrip(owner, "Two of us to Cape Town from 2026-10-20 to 2026-10-22 for a client workshop, me and Refilwe Khoza.", { submit: false });
  await expect(travellers(owner)).toContainText("Travellers · 2");
  await expect(travellers(owner)).toContainText(fullName(people().employee));
  await expect(travellers(owner)).toContainText("Refilwe Khoza");
  await answer(owner, "Johannesburg");
  await expect(owner.getByRole("region", { name: "Your cart" })).toBeVisible({ timeout: 30_000 });
  await expect(submit(owner)).toBeEnabled();
  const trip = await getTrip(owner, id) as unknown as { travellerIds: string[]; unnamedTravellers?: number };
  expect(trip.travellerIds).toHaveLength(2);
  expect(trip.unnamedTravellers ?? 0).toBe(0);
});

test("an ambiguous first name is asked back, and the full name answers it", async ({ signInAs }) => {
  const owner = await signInAs("employee");
  await planTrip(owner, "Two of us to Cape Town from 2026-10-20 to 2026-10-22 for a client workshop, me and Refilwe.", { submit: false });
  await expect(travellers(owner)).toContainText("Travellers · 1");
  await answer(owner, "Johannesburg");
  const pane = owner.getByTestId("human-pane");
  await expect(pane).toContainText(/Refilwe/);
  await expect(pane).toContainText(/full name|which Refilwe/i);
  await expect(owner.getByRole("textbox", { name: "Your answer…" })).toBeVisible();
  await answer(owner, "Refilwe Khoza");
  await expect(travellers(owner)).toContainText("Travellers · 2", { timeout: 30_000 });
  // The list names her after a reload (without one it is stale: pinned in known-defects.spec.ts, round 12).
  await owner.reload();
  await expect(travellers(owner)).toContainText("Refilwe Khoza");
});

test("seats counted but not named block submission until they are named in Edit brief", async ({ signInAs }) => {
  const owner = await signInAs("employee");
  const id = await planTrip(owner, "Take 3 of my team to Durban from 2026-10-20 to 2026-10-21 for a client meeting.", { submit: false });
  await answer(owner, "Johannesburg");
  const main = owner.getByRole("main");
  await expect(main).toContainText("2 travellers are still to be named", { timeout: 30_000 });
  await expect(main).toContainText("3 people · 2 to be named");
  await expect(submit(owner)).toBeDisabled();

  await main.getByRole("button", { name: "Edit brief" }).click();
  await answer(owner, "Add Refilwe Khoza and Nomvula Ramaphosa");
  await expect(main).not.toContainText("still to be named", { timeout: 30_000 });
  await expect(submit(owner)).toBeEnabled();
  const trip = await getTrip(owner, id) as unknown as { travellerIds: string[]; unnamedTravellers?: number; destination: string };
  expect(trip.travellerIds).toHaveLength(3);
  expect(trip.unnamedTravellers ?? 0).toBe(0);
  expect(trip.destination).toBe("Durban");
});

test("adding a colleague in Edit brief keeps the destination (Lagos stays Lagos)", async ({ signInAs }) => {
  // Regression: an "Add <name>" edit used to re-read the whole brief and could
  // move a Lagos trip to Addis Ababa.
  const owner = await signInAs("employee");
  const id = await planTrip(owner, "Fly me from Johannesburg to Lagos on 2026-10-06, returning 2026-10-07, for a client meeting.", { submit: false });
  const main = owner.getByRole("main");
  await expect(main.getByRole("region", { name: "Your cart" })).toBeVisible({ timeout: 30_000 });
  await main.getByRole("button", { name: "Edit brief" }).click();
  await answer(owner, "Add Nomvula Ramaphosa");
  await expect(travellers(owner)).toContainText("Travellers · 2", { timeout: 30_000 });
  await expect(main).toContainText("Johannesburg → Lagos");
  await expect(main).not.toContainText("Addis Ababa");
  const trip = await getTrip(owner, id) as unknown as { travellerIds: string[]; destination: string; startDate: string; endDate: string };
  expect(trip.destination).toBe("Lagos");
  expect(trip.travellerIds).toHaveLength(2);
  expect([trip.startDate.slice(0, 10), trip.endDate.slice(0, 10)]).toEqual(["2026-10-06", "2026-10-07"]);
  // Named after a reload; the stale list before it is pinned in known-defects.spec.ts (round 12).
  await owner.reload();
  await expect(travellers(owner)).toContainText("Nomvula Ramaphosa");
});

test("'Keep it as it is' closes Edit brief without changing the trip", async ({ signInAs }) => {
  const owner = await signInAs("employee");
  const id = await planTrip(owner, "Fly me from Johannesburg to Lagos on 2026-10-06, returning 2026-10-07, for a client meeting.", { submit: false });
  const main = owner.getByRole("main");
  await expect(main.getByRole("region", { name: "Your cart" })).toBeVisible({ timeout: 30_000 });
  const before = await getTrip(owner, id) as unknown as { totalZar: number; bookings: unknown[] };
  await main.getByRole("button", { name: "Edit brief" }).click();
  await expect(main).toContainText("What would you like to change?");
  await main.getByRole("button", { name: "Keep it as it is" }).click();
  await expect(main.getByRole("button", { name: "Keep it as it is" })).toHaveCount(0, { timeout: 30_000 });
  await expect(owner.getByRole("textbox", { name: "Your answer…" })).toHaveCount(0);
  await expect(submit(owner)).toBeEnabled();
  const after = await getTrip(owner, id) as unknown as { totalZar: number; bookings: unknown[]; stage: string };
  expect(after.stage).toBe("plan");
  expect(after.totalZar).toBe(before.totalZar);
  expect(after.bookings).toEqual(before.bookings);
});

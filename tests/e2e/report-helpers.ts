import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { rand } from "./fixtures";

/**
 * Reports → Travel spend: the page compared with GET /api/reports/summary for
 * the same period, and the CSV the page's download link returns.
 */

interface SplitRow { label: string; amountZar: number }
export interface Summary {
  dataBasis: { simulated: boolean; reason: string };
  period: { from: string; to: string };
  spend: { totalZar: number; tripCount: number; legCount: number; bySupplier: SplitRow[]; byCostCentre: SplitRow[]; byDepartment: SplitRow[] };
  vat: { claimableZar: number };
  bbee: { preferredSpendShare: number | null; reason: string | null };
  rows: Array<{ section: string; key: string; label: string; month: string; amountZar: number | null; count: number | null }>;
}

/** RFC 4180 parse (quoted cells, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; } else if (ch === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export async function openReports(page: Page) {
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Travel spend", level: 1 })).toBeVisible();
  await expect(page.getByTestId("report-total")).toBeVisible();
}

/**
 * Check the open Reports page against the API for the period it shows, then
 * download the CSV and compare it with the API's rows. `extraQuery` carries
 * the demo actor when there is no sign-in.
 */
export async function checkReportAgainstApi(page: Page, extraQuery = ""): Promise<Summary> {
  const from = await page.getByLabel("First month").inputValue();
  const to = await page.getByLabel("Last month").inputValue();
  const response = await page.request.get(`/api/reports/summary?from=${from}&to=${to}${extraQuery}`);
  expect(response.status()).toBe(200);
  const api = await response.json() as Summary;

  // Simulated-data label, headline figures.
  await expect(page.getByText("Based on simulated transactions").first()).toBeVisible();
  await expect(page.getByTestId("report-data-basis")).toContainText(api.dataBasis.reason);
  // The tile's text runs the amount into the trip count ("R 1 8401 trip"), so match the whole line.
  const total = rand(Math.round(api.spend.totalZar)).source.replace("(?!\\d)", "");
  await expect(page.getByTestId("report-total")).toContainText(new RegExp(`^Total spend${total}${api.spend.tripCount} trips? · ${api.spend.legCount} booking`));
  await expect(page.getByTestId("report-vat")).toContainText(rand(Math.round(api.vat.claimableZar)));
  const bbee = page.getByTestId("report-bbee");
  if (api.bbee.preferredSpendShare === null) {
    // Never a silent zero: the reason the API gives is on the tile.
    expect(api.bbee.reason).toBeTruthy();
    await expect(bbee).toContainText("Not available");
    await expect(bbee).toContainText(api.bbee.reason!);
  } else {
    await expect(bbee).toContainText(`${Math.round(api.bbee.preferredSpendShare * 100)}%`);
  }

  // Each supplier row on the page carries the API's amount.
  const suppliers = page.getByRole("region", { name: "By supplier" });
  for (const row of api.spend.bySupplier) {
    await expect(suppliers.getByRole("row", { name: new RegExp(`^${row.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) }).getByRole("cell").first()).toContainText(rand(Math.round(row.amountZar)));
  }

  // The CSV download: file name, columns, and the same rows as the API.
  const link = page.getByRole("link", { name: "Download CSV" });
  const href = new URL((await link.getAttribute("href")) ?? "", "http://safiri.test");
  expect(Object.fromEntries(href.searchParams)).toMatchObject({ format: "csv", from, to });
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toBe(`safiri-travel-summary-${from}-to-${to}-simulated.csv`);
  const [header, ...lines] = parseCsv(readFileSync((await download.path())!, "utf8")).filter((line) => line.some((cell) => cell !== ""));
  expect(header).toEqual(["section", "key", "label", "month", "amount_zar", "count", "share", "note", "simulated"]);
  expect(lines).toHaveLength(api.rows.length);
  lines.forEach((line, i) => {
    const row = api.rows[i];
    expect([line[0], line[1], line[3]]).toEqual([row.section, row.key, row.month]);
    expect(line[4] === "" ? null : Number(line[4])).toBe(row.amountZar === null ? null : Number(row.amountZar.toFixed(2)));
    expect(line[8]).toBe("true");
  });
  return api;
}

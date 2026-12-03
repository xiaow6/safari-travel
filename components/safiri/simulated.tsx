"use client";

/**
 * One marker for data that did not come from a real supplier, bank, tax
 * authority or OCR service. Shown in every auth mode.
 *
 * Inventory, booking and payment are simulated for now, so callers without a
 * `source` always get the badge. Once offers and cart items carry a `source`,
 * pass it through: a non-simulated source hides the badge.
 */

const SIMULATED_SOURCES = /^(sim|demo|local|fixture|scripted|mock)/i;

export function isSimulatedSource(source?: string | null): boolean {
  return !source || SIMULATED_SOURCES.test(source);
}

export function SimulatedBadge({
  source,
  label = "Simulated",
  detail = "Simulated data. No real supplier, booking, payment or filing is involved.",
}: {
  source?: string | null;
  label?: string;
  detail?: string;
}) {
  if (!isSimulatedSource(source)) return null;
  return (
    <span className="sim-badge" title={detail} data-testid="simulated-badge">
      <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
        <circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2 1.6" />
      </svg>
      {label}
      <span className="sr-only">: {detail}</span>
    </span>
  );
}

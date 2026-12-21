"use client";

/**
 * Administration → Policy → Hotel caps (GET/PUT /api/admin/hotel-caps).
 * Nightly hotel caps in rand by city and season. The table shows what is
 * set here and what applies (own cap → the city's standard cap → the
 * default). Saving replaces the whole document.
 */

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CITIES } from "@/lib/agents/inventory-gen";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { ApiError, apiJson } from "./demo-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { formatDateTime, fullName, useUsersById } from "./admin-shared";
import { putVersioned, SettingsChangedError, SettingsChangedPanel } from "./settings-version";
import { fmtZar } from "./format";

type Season = { id: string; label: string; from: string; to: string };
type Column = { id: string; label: string; from: string | null; to: string | null };
type Row = { city: string; cityName: string; caps: Record<string, number | null>; effective: Record<string, number | null> };
type CapsView = {
  configured: boolean; defaultNightlyCapZar: number | null; seasons: Season[]; columns: Column[]; rows: Row[];
  updatedAt: string | null; updatedBy: string | null; changed?: string[];
};

const STANDARD = "standard";
const MAX_CAP = 1_000_000;
const MAX_SEASONS = 12;

/** Seasons in the form: `key` is local; `id` is null for a season not saved yet. */
type DraftSeason = { key: string; id: string | null; label: string; from: string; to: string };
type DraftCity = { city: string; caps: Record<string, string> };
type Draft = { def: string; seasons: DraftSeason[]; cities: DraftCity[] };

const cityLabel = (code: string) => CITIES.find((c) => c.iata === code)?.name ?? code;
const capText = (n: number | null | undefined) => (typeof n === "number" ? String(n) : "");

/** What another administrator's saved version changed, compared with the one this page started from. */
function capsDifferences(from: CapsView, to: CapsView): string[] {
  const out: string[] = [];
  const rand = (n: number | null) => (n == null ? "no default" : fmtZar(n));
  if (from.defaultNightlyCapZar !== to.defaultNightlyCapZar) out.push(`Default nightly cap: ${rand(from.defaultNightlyCapZar)} → ${rand(to.defaultNightlyCapZar)}.`);
  const seasonText = (list: Season[]) => list.map((x) => `${x.label} ${x.from}–${x.to}`).join(", ") || "none";
  if (seasonText(from.seasons) !== seasonText(to.seasons)) out.push(`Seasons: ${seasonText(from.seasons)} → ${seasonText(to.seasons)}.`);
  const fromCities = new Map(from.rows.map((r) => [r.city, JSON.stringify(r.caps)]));
  const toCities = new Map(to.rows.map((r) => [r.city, JSON.stringify(r.caps)]));
  for (const [city] of toCities) if (!fromCities.has(city)) out.push(`${cityLabel(city)} added.`);
  for (const [city] of fromCities) if (!toCities.has(city)) out.push(`${cityLabel(city)} removed.`);
  for (const [city, caps] of toCities) if (fromCities.has(city) && fromCities.get(city) !== caps) out.push(`${cityLabel(city)}: caps changed.`);
  return out;
}

const toDraft = (v: CapsView): Draft => ({
  def: capText(v.defaultNightlyCapZar),
  seasons: v.seasons.map((s) => ({ key: s.id, id: s.id, label: s.label, from: s.from, to: s.to })),
  cities: v.rows.map((r) => ({ city: r.city, caps: Object.fromEntries(Object.entries(r.caps).map(([k, n]) => [k, capText(n)])) })),
});

/** "" → null; otherwise a rand amount above 0, or an error message. */
function parseCap(raw: string): { value: number | null } | { error: string } {
  const text = raw.replace(/[\s,]/g, "").replace(/^R/i, "");
  if (!text) return { value: null };
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_CAP || Math.round(n * 100) !== n * 100) return { error: `Enter an amount above 0 and up to R ${MAX_CAP.toLocaleString("en-ZA")}, or leave it empty.` };
  return { value: n };
}

const MONTH_DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function slug(label: string, taken: Set<string>): string {
  let base = label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(base)) base = `season-${base}`.replace(/-+$/, "");
  base = base.slice(0, 26) || "season";
  if (base === STANDARD) base = "standard-season";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

type Built = { body: { defaultNightlyCapZar: number | null; seasons: Season[]; cities: Array<{ city: string; caps: Record<string, number | null> }> }; problems: Record<string, string> };

/** PUT body from the form, or problems by field key ("default", "season:<key>", "cap:<city>:<key>"). */
function build(draft: Draft): Built {
  const problems: Record<string, string> = {};
  const def = parseCap(draft.def);
  if ("error" in def) problems.default = def.error;
  const taken = new Set(draft.seasons.map((s) => s.id).filter((id): id is string => Boolean(id)));
  const idOf = new Map<string, string>([[STANDARD, STANDARD]]);
  const seasons: Season[] = [];
  for (const s of draft.seasons) {
    const label = s.label.trim();
    if (!label || label.length > 60) problems[`season:${s.key}`] = "Give the season a name of up to 60 characters.";
    else if (!MONTH_DAY.test(s.from.trim()) || !MONTH_DAY.test(s.to.trim())) problems[`season:${s.key}`] = "Write the first and last day as month-day, for example 12-15 and 01-10.";
    let id = s.id;
    if (!id) { id = slug(label || "season", taken); taken.add(id); }
    idOf.set(s.key, id);
    seasons.push({ id, label, from: s.from.trim(), to: s.to.trim() });
  }
  const cities = draft.cities.map((row) => {
    const caps: Record<string, number | null> = {};
    for (const key of [STANDARD, ...draft.seasons.map((s) => s.key)]) {
      const parsed = parseCap(row.caps[key] ?? "");
      if ("error" in parsed) { problems[`cap:${row.city}:${key}`] = parsed.error; continue; }
      caps[idOf.get(key)!] = parsed.value;
    }
    return { city: row.city, caps };
  });
  return { body: { defaultNightlyCapZar: "value" in def ? def.value : null, seasons, cities }, problems };
}

/** What applies to a city in a season: its own cap, else its standard cap, else the default. */
function applies(row: DraftCity, key: string, def: number | null): number | null {
  const own = parseCap(row.caps[key] ?? "");
  if ("value" in own && own.value !== null) return own.value;
  const standard = parseCap(row.caps[STANDARD] ?? "");
  if ("value" in standard && standard.value !== null) return standard.value;
  return def;
}

const CHANGED_WORDS: Record<string, string> = { defaultNightlyCapZar: "the default cap", seasons: "the seasons", cities: "the city caps" };
const listWords = (items: string[]) => items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

export const AdminHotelCapsPage = () => {
  const [view, setView] = useState<CapsView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [conflict, setConflict] = useState<CapsView | null>(null);
  const [serverField, setServerField] = useState<{ field: string; message: string } | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const [addCity, setAddCity] = useState("");
  const lookup = useUsersById([view?.updatedBy, conflict?.updatedBy]);

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<CapsView>("/api/admin/hotel-caps").then((j) => { if (!dead) { setView(j); setDraft(toDraft(j)); } }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);

  const built = useMemo(() => (draft ? build(draft) : null), [draft]);
  const saved = useMemo(() => (view ? JSON.stringify(build(toDraft(view)).body) : ""), [view]);
  const dirty = Boolean(built && view && (JSON.stringify(built.body) !== saved || Object.keys(built.problems).length > 0));
  const defValue = built?.body.defaultNightlyCapZar ?? null;
  const problem = (key: string) => (showProblems ? built?.problems[key] : undefined);

  const touch = (next: (d: Draft) => Draft) => { setDraft((d) => (d ? next(d) : d)); setResult(null); setServerField(null); };
  const setCap = (city: string, key: string, value: string) => touch((d) => ({ ...d, cities: d.cities.map((c) => (c.city === city ? { ...c, caps: { ...c.caps, [key]: value } } : c)) }));
  const setSeason = (key: string, change: Partial<DraftSeason>) => touch((d) => ({ ...d, seasons: d.seasons.map((s) => (s.key === key ? { ...s, ...change } : s)) }));
  const addSeason = () => touch((d) => ({ ...d, seasons: [...d.seasons, { key: `new-${Date.now()}`, id: null, label: "", from: "", to: "" }] }));
  const removeSeason = (key: string) => touch((d) => ({
    ...d,
    seasons: d.seasons.filter((s) => s.key !== key),
    cities: d.cities.map((c) => { const { [key]: _gone, ...caps } = c.caps; return { ...c, caps }; }),
  }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!built) return;
    if (Object.keys(built.problems).length) { setShowProblems(true); setResult({ ok: false, message: "Fix the highlighted values, then save." }); return; }
    setSaving(true);
    setResult(null);
    setConflict(null);
    setServerField(null);
    try {
      const next = await putVersioned<CapsView>("/api/admin/hotel-caps", built.body as Record<string, unknown>, view?.updatedAt ?? null);
      setView(next);
      setDraft(toDraft(next));
      setShowProblems(false);
      const changed = (next.changed ?? []).map((c) => CHANGED_WORDS[c] ?? c);
      setResult({ ok: true, message: changed.length ? `Saved: ${listWords(changed)} changed. New searches and trips submitted from now on use these caps.` : "Saved. Nothing had changed." });
    } catch (err) {
      if (err instanceof SettingsChangedError) { setConflict(err.current as CapsView); return; }
      const message = err instanceof Error ? err.message : "The hotel caps could not be saved.";
      if (err instanceof ApiError && err.status === 400 && err.field) setServerField({ field: err.field, message });
      setResult({ ok: false, message });
    } finally {
      setSaving(false);
    }
  };

  const fieldError = (field: string) => (serverField?.field === field ? <div className="admin-field-error" role="alert">{serverField.message}</div> : null);
  const updatedBy = view?.updatedBy ? (lookup(view.updatedBy) ? fullName(lookup(view.updatedBy)!) : view.updatedBy) : null;
  const unused = CITIES.filter((c) => !draft?.cities.some((row) => row.city === c.iata));
  const columns: Array<{ key: string; label: string; range: string | null }> = draft
    ? [{ key: STANDARD, label: "Standard", range: "rest of the year" }, ...draft.seasons.map((s) => ({ key: s.key, label: s.label.trim() || "New season", range: s.from && s.to ? `${s.from} to ${s.to}` : null }))]
    : [];

  return (
    <div className="page">
      <PageHeader section="Administration · Policy" title="Hotel caps">
        {view && (view.configured ? <Chip tone="savanna" dot>{view.rows.length} cit{view.rows.length === 1 ? "y" : "ies"} with caps</Chip> : <Chip>No caps set</Chip>)}
      </PageHeader>
      <div className="page-scroll">
        <div className="page-content admin-content admin-policy">
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {view == null && error == null && <PageLoading label="Loading hotel caps…"/>}
          {view && draft && built && (
            <form onSubmit={save} aria-label="Hotel caps" className="caps-form">
              <p className="admin-intro">
                The most a hotel may cost per room per night, in rand. Hotel options above the cap that applies are shown as over policy, and a trip with one needs the traveller&apos;s reason before it goes for approval.
                {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{updatedBy ? ` by ${updatedBy}` : ""}.</>}
              </p>

              <section className="card caps-section" aria-labelledby="caps-default-title">
                <h2 id="caps-default-title" className="caps-title">Default nightly cap</h2>
                <p className="admin-help">Applies to every city without its own cap. Leave empty for no default.</p>
                <div className="caps-default">
                  <label htmlFor="hotel-cap-default">Default nightly cap (R)</label>
                  <input id="hotel-cap-default" className="input mono tnum" inputMode="decimal" value={draft.def} placeholder="No default"
                    onChange={(e) => touch((d) => ({ ...d, def: e.target.value }))} aria-invalid={Boolean(problem("default") || serverField?.field === "defaultNightlyCapZar")}/>
                </div>
                {problem("default") && <div className="admin-field-error" role="alert">{problem("default")}</div>}
                {fieldError("defaultNightlyCapZar")}
              </section>

              <section className="card caps-section" aria-labelledby="caps-seasons-title">
                <h2 id="caps-seasons-title" className="caps-title">Seasons</h2>
                <p className="admin-help">Named date ranges with their own caps, the same every year. A range may run over the new year (for example 12-15 to 01-10). Seasons may not overlap. Nights outside every season use the Standard cap.</p>
                {draft.seasons.length === 0 && <p className="admin-muted">No seasons: one cap per city all year.</p>}
                {draft.seasons.length > 0 && (
                  <table className="caps-seasons">
                    <thead><tr><th scope="col">Season name</th><th scope="col">First day (MM-DD)</th><th scope="col">Last day (MM-DD)</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody>
                      {draft.seasons.map((s, i) => (
                        <tr key={s.key}>
                          <td>
                            <input className="input" value={s.label} maxLength={60} aria-label={`Season ${i + 1} name`} placeholder="For example: Festive season" onChange={(e) => setSeason(s.key, { label: e.target.value })}/>
                            {s.id && <span className="caps-id mono">{s.id}</span>}
                            {problem(`season:${s.key}`) && <div className="admin-field-error" role="alert">{problem(`season:${s.key}`)}</div>}
                          </td>
                          <td><input className="input mono" value={s.from} maxLength={5} aria-label={`Season ${i + 1} first day`} placeholder="12-15" onChange={(e) => setSeason(s.key, { from: e.target.value })}/></td>
                          <td><input className="input mono" value={s.to} maxLength={5} aria-label={`Season ${i + 1} last day`} placeholder="01-10" onChange={(e) => setSeason(s.key, { to: e.target.value })}/></td>
                          <td><button type="button" className="btn btn--ghost" onClick={() => removeSeason(s.key)} aria-label={`Remove season ${s.label.trim() || i + 1}`}><Icon name="x" size={12}/> Remove</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {fieldError("seasons")}
                <button type="button" className="btn btn--secondary" onClick={addSeason} disabled={draft.seasons.length >= MAX_SEASONS}><Icon name="plus" size={12}/> Add season</button>
                {draft.seasons.length >= MAX_SEASONS && <span className="admin-muted"> At most {MAX_SEASONS} seasons.</span>}
              </section>

              <section className="card caps-section" aria-labelledby="caps-cities-title">
                <h2 id="caps-cities-title" className="caps-title">Caps by city</h2>
                <p className="admin-help">Type a cap where a city or season differs. An empty cell uses the city&apos;s Standard cap, then the default. &ldquo;Applies&rdquo; is what the policy check uses.</p>
                {draft.cities.length === 0 && <p className="admin-muted">No cities with their own cap{defValue !== null ? <>: every city uses the default of <Rand amount={defValue}/> a night</> : ""}.</p>}
                {draft.cities.length > 0 && (
                  <div className="caps-table-wrap">
                    <table className="caps-table" aria-label="Nightly caps by city and season">
                      <thead>
                        <tr>
                          <th scope="col">City</th>
                          {columns.map((c) => <th key={c.key} scope="col">{c.label}{c.range && <span className="caps-range">{c.range}</span>}</th>)}
                          <th scope="col"><span className="sr-only">Actions</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {draft.cities.map((row) => {
                          const name = cityLabel(row.city);
                          return (
                            <tr key={row.city}>
                              <th scope="row">{name}<span className="caps-id mono">{row.city}</span></th>
                              {columns.map((c) => {
                                const value = applies(row, c.key, defValue);
                                const bad = problem(`cap:${row.city}:${c.key}`);
                                return (
                                  <td key={c.key}>
                                    <input className="input mono tnum" inputMode="decimal" value={row.caps[c.key] ?? ""} placeholder="—"
                                      aria-label={`${name} ${c.label} cap (R)`} aria-invalid={Boolean(bad)} onChange={(e) => setCap(row.city, c.key, e.target.value)}/>
                                    <span className="caps-applies">{value !== null ? <>Applies <Rand amount={value}/></> : "No cap"}</span>
                                    {bad && <div className="admin-field-error" role="alert">{bad}</div>}
                                  </td>
                                );
                              })}
                              <td><button type="button" className="btn btn--ghost" aria-label={`Remove ${name}`} onClick={() => touch((d) => ({ ...d, cities: d.cities.filter((c) => c.city !== row.city) }))}><Icon name="x" size={12}/></button></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {fieldError("cities")}
                <div className="caps-add">
                  <label htmlFor="hotel-cap-add-city">Add a city</label>
                  <select id="hotel-cap-add-city" className="input" value={addCity} onChange={(e) => setAddCity(e.target.value)}>
                    <option value="">Choose a city…</option>
                    {unused.map((c) => <option key={c.iata} value={c.iata}>{c.name} ({c.iata})</option>)}
                  </select>
                  <button type="button" className="btn btn--secondary" disabled={!addCity}
                    onClick={() => { const code = addCity; setAddCity(""); touch((d) => ({ ...d, cities: [...d.cities, { city: code, caps: {} }] })); }}>
                    <Icon name="plus" size={12}/> Add city
                  </button>
                </div>
              </section>

              {serverField && !["defaultNightlyCapZar", "seasons", "cities"].includes(serverField.field) && fieldError(serverField.field)}
              <div className="policy-savebar">
                {conflict && view && (
                  <SettingsChangedPanel testId="hotel-caps-result" updatedAt={conflict.updatedAt}
                    updatedBy={conflict.updatedBy ? (lookup(conflict.updatedBy) ? fullName(lookup(conflict.updatedBy)!) : conflict.updatedBy) : null}
                    differences={capsDifferences(view, conflict)}
                    onReload={() => { setView(conflict); setDraft(toDraft(conflict)); setConflict(null); setShowProblems(false); setServerField(null); setResult({ ok: true, message: "Loaded the current hotel caps. Make your change again, then save." }); }}/>
                )}
                {result && !conflict && (
                  <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"} data-testid="hotel-caps-result">
                    <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
                  </div>
                )}
                <div className="admin-actions">
                  <button type="submit" className="btn btn--primary" disabled={!dirty || saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save hotel caps"}</button>
                  <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setDraft(toDraft(view)); setShowProblems(false); setResult(null); setServerField(null); }}>Discard</button>
                  {!dirty && !result && <span className="admin-muted">No unsaved changes.</span>}
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

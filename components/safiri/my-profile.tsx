"use client";

/**
 * My profile (GET/PUT /api/profile, DELETE /api/profile/protected): the
 * details a booking needs. Document number, date of birth and emergency
 * contact are protected: stored encrypted, saved only after the privacy
 * notice is accepted. The document number is never shown back, only masked,
 * with "Replace" to enter a new one.
 */

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Chip, Icon, RunDot } from "./atoms";
import { ApiError } from "./demo-context";
import { useAuth } from "./auth-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { formatDateTime } from "./admin-shared";
import { COUNTRIES } from "./countries";

/** Demo sign-in mode: the presenter's own traveller (the Hub scenarios' owner). */
export const DEMO_PROFILE_ACTOR = "USR-sipho";

type Seat = "window" | "aisle" | "no-preference";
type Meal = "none" | "vegetarian" | "vegan" | "halal" | "kosher" | "gluten-free" | "diabetic" | "other";
type Profile = {
  userId: string;
  legalName: { givenNames: string; surname: string } | null;
  document: { type: "passport" | "national-id"; country: string; expiresOn: string; number?: string | null; numberMasked: string | null } | null;
  dateOfBirth: string | null;
  nationality: string | null;
  mobile: string | null;
  emergencyContact: { name: string; relationship: string; phone: string } | null;
  seatPreference: Seat | null;
  mealPreference: Meal | null;
  frequentFlyer: Array<{ airline: string; number: string }>;
  consent: { noticeVersion: string; acceptedAt: string; withdrawnAt?: string; current: boolean } | null;
  complete: boolean;
  missing: string[];
  unreadable: string[];
  updatedAt: string | null;
};
type Notice = { version: string; reviewStatus?: string; text: string };
type ProfileResponse = { profile: Profile; notice: Notice; dataKey: { available: boolean; development?: boolean }; changed?: string[]; erased?: string[] };

export const MISSING_TEXT: Record<string, string> = {
  "legal-name": "Legal name as it appears on the travel document",
  "travel-document": "Travel document (type, issuing country, expiry, number)",
  "document-expired": "A travel document valid for the travel dates (the one on file has expired)",
  "date-of-birth": "Date of birth",
  "nationality": "Nationality",
};
const SEATS: Array<[Seat, string]> = [["no-preference", "No preference"], ["window", "Window"], ["aisle", "Aisle"]];
const MEALS: Array<[Meal, string]> = [["none", "No special meal"], ["vegetarian", "Vegetarian"], ["vegan", "Vegan"], ["halal", "Halal"], ["kosher", "Kosher"], ["gluten-free", "Gluten-free"], ["diabetic", "Diabetic"], ["other", "Other (tell the travel desk)"]];
const DATA_KEY_MESSAGE = "Protected details cannot be saved on this server yet: no data encryption key is configured (SAFIRI_DATA_KEY). This is for the people who run Safiri to fix; nothing protected was saved.";

type Draft = {
  givenNames: string; surname: string;
  docType: "" | "passport" | "national-id"; docCountry: string; docExpires: string; docNumber: string; replacingNumber: boolean;
  dateOfBirth: string; nationality: string; mobile: string;
  ecName: string; ecRelationship: string; ecPhone: string;
  seat: Seat | ""; meal: Meal | "";
  ff: Array<{ key: string; airline: string; number: string }>;
};

const toDraft = (p: Profile): Draft => ({
  givenNames: p.legalName?.givenNames ?? "", surname: p.legalName?.surname ?? "",
  docType: p.document?.type ?? "", docCountry: p.document?.country ?? "", docExpires: p.document?.expiresOn ?? "", docNumber: "", replacingNumber: !p.document?.numberMasked,
  dateOfBirth: p.dateOfBirth ?? "", nationality: p.nationality ?? "", mobile: p.mobile ?? "",
  ecName: p.emergencyContact?.name ?? "", ecRelationship: p.emergencyContact?.relationship ?? "", ecPhone: p.emergencyContact?.phone ?? "",
  seat: p.seatPreference ?? "", meal: p.mealPreference ?? "",
  ff: p.frequentFlyer.map((f, i) => ({ key: `ff-${i}-${f.airline}`, airline: f.airline, number: f.number })),
});

/** The PUT body: only what changed; a section emptied completely is cleared (null). */
function patchOf(p: Profile, d: Draft): { patch: Record<string, unknown>; protectedChange: boolean } {
  const patch: Record<string, unknown> = {};
  const t = (v: string) => v.trim();
  const name = t(d.givenNames) || t(d.surname) ? { givenNames: t(d.givenNames), surname: t(d.surname) } : null;
  if (JSON.stringify(name) !== JSON.stringify(p.legalName)) patch.legalName = name;
  const docFilled = d.docType || t(d.docCountry) || t(d.docExpires) || t(d.docNumber);
  const newNumber = d.replacingNumber && t(d.docNumber) ? t(d.docNumber) : undefined;
  if (!docFilled && p.document) patch.document = null;
  else if (docFilled) {
    const doc = { type: d.docType, country: t(d.docCountry).toUpperCase(), expiresOn: t(d.docExpires) };
    const before = p.document ? { type: p.document.type, country: p.document.country, expiresOn: p.document.expiresOn } : null;
    if (newNumber || JSON.stringify(doc) !== JSON.stringify(before)) patch.document = { ...doc, ...(newNumber ? { number: newNumber } : {}) };
  }
  const dob = t(d.dateOfBirth) || null;
  if (dob !== p.dateOfBirth) patch.dateOfBirth = dob;
  const nat = t(d.nationality).toUpperCase() || null;
  if (nat !== p.nationality) patch.nationality = nat;
  const mobile = t(d.mobile) || null;
  if (mobile !== p.mobile) patch.mobile = mobile;
  const ec = t(d.ecName) || t(d.ecRelationship) || t(d.ecPhone) ? { name: t(d.ecName), relationship: t(d.ecRelationship), phone: t(d.ecPhone) } : null;
  if (JSON.stringify(ec) !== JSON.stringify(p.emergencyContact)) patch.emergencyContact = ec;
  if ((d.seat || null) !== p.seatPreference) patch.seatPreference = d.seat || null;
  if ((d.meal || null) !== p.mealPreference) patch.mealPreference = d.meal || null;
  const ff = d.ff.filter((f) => t(f.airline) || t(f.number)).map((f) => ({ airline: t(f.airline).toUpperCase(), number: t(f.number).toUpperCase() }));
  if (JSON.stringify(ff) !== JSON.stringify(p.frequentFlyer)) patch.frequentFlyer = ff.length ? ff : null;
  const protectedChange = Boolean(newNumber) || ("dateOfBirth" in patch && patch.dateOfBirth !== null) || ("emergencyContact" in patch && patch.emergencyContact !== null);
  return { patch, protectedChange };
}

/** Which section a server field error belongs to. */
const sectionOf = (field?: string) => {
  if (!field) return "form";
  if (field.startsWith("legalName")) return "name";
  if (field.startsWith("document")) return "document";
  if (field.startsWith("emergencyContact")) return "contact";
  if (["dateOfBirth", "nationality", "mobile"].includes(field)) return "personal";
  if (["seatPreference", "mealPreference", "frequentFlyer"].includes(field)) return "preferences";
  if (field === "acceptNotice") return "notice";
  return "form";
};

async function call(url: string, init?: RequestInit): Promise<ProfileResponse> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(data?.error ?? `Request failed (${response.status}).`, response.status, data?.code, data?.field);
  return data as ProfileResponse;
}

const Section = ({ id, title, children, hint, error, badge }: { id: string; title: string; children: ReactNode; hint?: ReactNode; error?: string | null; badge?: ReactNode }) => (
  <section className="card profile-section" aria-labelledby={`profile-${id}-title`}>
    <div className="profile-section-head"><h2 id={`profile-${id}-title`}>{title}</h2>{badge}</div>
    {hint && <p className="profile-hint">{hint}</p>}
    {children}
    {error && <div className="admin-field-error" role="alert">{error}</div>}
  </section>
);

export const MyProfilePage = () => {
  const { sessionRequired, refreshMe } = useAuth();
  const base = sessionRequired ? "" : `?actorId=${DEMO_PROFILE_ACTOR}`;
  const [data, setData] = useState<ProfileResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [accept, setAccept] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string; section?: string } | null>(null);
  const [erasing, setErasing] = useState<"ask" | "busy" | null>(null);

  useEffect(() => {
    let dead = false;
    setError(null);
    call(`/api/profile${base}`).then((j) => { if (!dead) { setData(j); setDraft(toDraft(j.profile)); } }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload, base]);

  const pending = useMemo(() => (data && draft ? patchOf(data.profile, draft) : null), [data, draft]);
  const dirty = Boolean(pending && Object.keys(pending.patch).length);
  const consentCurrent = Boolean(data?.profile.consent?.current);
  const needsConsent = Boolean(pending?.protectedChange && !consentCurrent);
  const set = (change: Partial<Draft>) => { setDraft((d) => (d ? { ...d, ...change } : d)); setResult(null); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!data || !pending || !dirty) return;
    if (needsConsent && !accept) { setResult({ ok: false, section: "notice", message: "Read the privacy notice and tick the box to accept it before saving document, date-of-birth or emergency-contact details." }); return; }
    setSaving(true);
    setResult(null);
    try {
      const body = { ...pending.patch, ...(needsConsent && accept ? { acceptNotice: data.notice.version } : {}), ...(sessionRequired ? {} : { actorId: DEMO_PROFILE_ACTOR }) };
      const next = await call("/api/profile", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      setData(next);
      setDraft(toDraft(next.profile));
      setAccept(false);
      setResult({ ok: true, message: next.profile.complete ? "Saved. Your profile has everything a booking needs." : `Saved. Still needed for booking: ${next.profile.missing.length}.` });
      void refreshMe();
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.code === "data_key_missing") setResult({ ok: false, message: DATA_KEY_MESSAGE });
      else if (apiErr?.code === "consent_required") setResult({ ok: false, section: "notice", message: "Accept the privacy notice before these details are saved: tick the box above the Save button." });
      else if (apiErr?.code === "notice_version_mismatch") { setResult({ ok: false, section: "notice", message: "The privacy notice changed while this page was open. The current notice is now shown; read it and accept it again." }); setReload((n) => n + 1); }
      else setResult({ ok: false, section: sectionOf(apiErr?.field), message: err instanceof Error ? err.message : "Your profile could not be saved." });
    } finally {
      setSaving(false);
    }
  };

  const erase = async () => {
    setErasing("busy");
    try {
      const next = await call(`/api/profile/protected${base}`, { method: "DELETE" });
      setData(next);
      setDraft(toDraft(next.profile));
      setResult({ ok: true, message: next.erased?.length ? "Erased your document details, date of birth and emergency contact, and withdrew your acceptance of the notice. Bookings already made are not changed." : "There were no protected details to erase." });
      void refreshMe();
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : "Your details could not be erased." });
    } finally {
      setErasing(null);
    }
  };

  const errorFor = (section: string) => (result && !result.ok && result.section === section ? result.message : null);
  const p = data?.profile;
  const hasProtected = Boolean(p && (p.document?.numberMasked || p.dateOfBirth || p.emergencyContact));

  return (
    <div className="page">
      <PageHeader section="Account" title="My profile">
        {p && (p.complete ? <Chip tone="savanna" dot>Ready for booking</Chip> : <Chip tone="amber" dot>{p.missing.length} item{p.missing.length === 1 ? "" : "s"} missing</Chip>)}
      </PageHeader>
      <div className="page-scroll">
        <div className="page-content admin-content profile-page">
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {data == null && error == null && <PageLoading label="Loading your profile…"/>}
          {data && draft && p && (
            <form onSubmit={save} aria-label="My profile" noValidate>
              <p className="admin-intro">
                The details a booking needs. {sessionRequired ? "Only you see your document number and date of birth; administrators see only whether your profile is complete." : "Demonstration: this is the profile of Sipho van Rooyen, the presenter's traveller."}
                {p.updatedAt && <> Last changed {formatDateTime(p.updatedAt)}.</>}
              </p>
              {!data.dataKey.available && <div className="login-alert" role="alert" data-testid="profile-data-key"><Icon name="alert" size={14}/><div><strong>{DATA_KEY_MESSAGE}</strong></div></div>}
              {p.unreadable.length > 0 && <div className="login-alert" role="alert"><Icon name="alert" size={14}/><div><strong>Some saved details can no longer be read ({p.unreadable.join(", ")}): the encryption key changed. Enter them again.</strong></div></div>}

              <section className="card profile-section" aria-labelledby="profile-completeness-title" data-testid="profile-completeness">
                <div className="profile-section-head"><h2 id="profile-completeness-title">Ready for booking?</h2></div>
                {p.missing.length === 0
                  ? <p className="profile-hint"><Icon name="check" size={12} color="var(--savanna)"/> Everything a booking needs is here.</p>
                  : <ul className="profile-missing" aria-label="Still needed for booking">{p.missing.map((m) => <li key={m}><Icon name="alert" size={12} color="var(--amber)"/> {MISSING_TEXT[m] ?? m}</li>)}</ul>}
              </section>

              <Section id="name" title="Legal name" hint="Exactly as on your travel document; airlines check it." error={errorFor("name")}>
                <div className="profile-grid">
                  <label className="profile-field"><span>Given names</span><input className="input" value={draft.givenNames} maxLength={100} autoComplete="given-name" onChange={(e) => set({ givenNames: e.target.value })}/></label>
                  <label className="profile-field"><span>Surname</span><input className="input" value={draft.surname} maxLength={100} autoComplete="family-name" onChange={(e) => set({ surname: e.target.value })}/></label>
                </div>
              </Section>

              <Section id="document" title="Travel document" error={errorFor("document")} badge={<Chip tone="brand">Number protected</Chip>}
                hint="Passport for international travel; a national ID is enough for domestic flights.">
                <div className="profile-grid">
                  <label className="profile-field"><span>Document type</span>
                    <select className="input" value={draft.docType} onChange={(e) => set({ docType: e.target.value as Draft["docType"] })}>
                      <option value="">Not set</option><option value="passport">Passport</option><option value="national-id">National ID</option>
                    </select>
                  </label>
                  <label className="profile-field"><span>Issuing country</span><CountrySelect value={draft.docCountry} onChange={(code) => set({ docCountry: code })}/></label>
                  <label className="profile-field"><span>Expires on</span><input className="input" type="date" value={draft.docExpires} onChange={(e) => set({ docExpires: e.target.value })}/></label>
                  <div className="profile-field">
                    {draft.replacingNumber ? (
                      <label className="profile-field"><span>Document number</span>
                        <input className="input mono" value={draft.docNumber} maxLength={20} autoComplete="off" placeholder={p.document?.numberMasked ? "New number" : "A12345678"} onChange={(e) => set({ docNumber: e.target.value.toUpperCase() })}/>
                        {p.document?.numberMasked && <button type="button" className="btn btn--ghost profile-inline-btn" onClick={() => set({ replacingNumber: false, docNumber: "" })}>Keep the saved number</button>}
                      </label>
                    ) : (
                      <>
                        <span>Document number</span>
                        <div className="profile-masked"><span className="mono" data-testid="profile-document-masked">{p.document?.numberMasked}</span>
                          <button type="button" className="btn btn--secondary" onClick={() => set({ replacingNumber: true })}>Replace</button></div>
                      </>
                    )}
                  </div>
                </div>
              </Section>

              <Section id="personal" title="Personal details" error={errorFor("personal")} badge={<Chip tone="brand">Date of birth protected</Chip>}>
                <div className="profile-grid">
                  <label className="profile-field"><span>Date of birth</span><input className="input" type="date" value={draft.dateOfBirth} autoComplete="bday" onChange={(e) => set({ dateOfBirth: e.target.value })}/></label>
                  <label className="profile-field"><span>Nationality</span><CountrySelect value={draft.nationality} onChange={(code) => set({ nationality: code })}/></label>
                  <label className="profile-field"><span>Mobile (international format)</span><input className="input" value={draft.mobile} inputMode="tel" autoComplete="tel" placeholder="+27821234567" onChange={(e) => set({ mobile: e.target.value })}/></label>
                </div>
              </Section>

              <Section id="contact" title="Emergency contact" error={errorFor("contact")} badge={<Chip tone="brand">Protected</Chip>} hint="Someone we can call if something goes wrong while you travel.">
                <div className="profile-grid">
                  <label className="profile-field"><span>Contact name</span><input className="input" value={draft.ecName} maxLength={100} onChange={(e) => set({ ecName: e.target.value })}/></label>
                  <label className="profile-field"><span>Relationship</span><input className="input" value={draft.ecRelationship} maxLength={50} placeholder="Partner, parent…" onChange={(e) => set({ ecRelationship: e.target.value })}/></label>
                  <label className="profile-field"><span>Contact phone</span><input className="input" value={draft.ecPhone} inputMode="tel" placeholder="+27821234567" onChange={(e) => set({ ecPhone: e.target.value })}/></label>
                </div>
              </Section>

              <Section id="preferences" title="Travel preferences" error={errorFor("preferences")}>
                <div className="profile-grid">
                  <label className="profile-field"><span>Seat preference</span>
                    <select className="input" value={draft.seat} onChange={(e) => set({ seat: e.target.value as Seat | "" })}><option value="">Not set</option>{SEATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                  </label>
                  <label className="profile-field"><span>Meal preference</span>
                    <select className="input" value={draft.meal} onChange={(e) => set({ meal: e.target.value as Meal | "" })}><option value="">Not set</option>{MEALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
                  </label>
                </div>
                <div className="profile-ff">
                  <span className="profile-subhead">Frequent-flyer numbers</span>
                  {draft.ff.length === 0 && <p className="profile-hint">None added.</p>}
                  {draft.ff.map((f, i) => (
                    <div className="profile-ff-row" key={f.key}>
                      <input className="input mono" aria-label={`Frequent-flyer ${i + 1} airline code`} placeholder="SA" maxLength={2} value={f.airline} onChange={(e) => set({ ff: draft.ff.map((x) => (x.key === f.key ? { ...x, airline: e.target.value.toUpperCase() } : x)) })}/>
                      <input className="input mono" aria-label={`Frequent-flyer ${i + 1} number`} placeholder="Membership number" maxLength={20} value={f.number} onChange={(e) => set({ ff: draft.ff.map((x) => (x.key === f.key ? { ...x, number: e.target.value.toUpperCase() } : x)) })}/>
                      <button type="button" className="btn btn--ghost" aria-label={`Remove frequent-flyer ${i + 1}`} onClick={() => set({ ff: draft.ff.filter((x) => x.key !== f.key) })}><Icon name="x" size={12}/></button>
                    </div>
                  ))}
                  <button type="button" className="btn btn--secondary" onClick={() => set({ ff: [...draft.ff, { key: `ff-new-${Date.now()}`, airline: "", number: "" }] })}><Icon name="plus" size={12}/> Add a frequent-flyer number</button>
                </div>
              </Section>

              <section className="card profile-section profile-notice" aria-labelledby="profile-notice-title" data-testid="profile-notice">
                <div className="profile-section-head">
                  <h2 id="profile-notice-title">Privacy notice</h2>
                  {consentCurrent ? <Chip tone="savanna" dot>Accepted {data.profile.consent?.acceptedAt ? formatDateTime(data.profile.consent.acceptedAt) : ""}</Chip> : <Chip tone="amber" dot>Not accepted</Chip>}
                </div>
                {data.notice.reviewStatus && <p className="profile-hint"><strong>{data.notice.reviewStatus}</strong></p>}
                <div className="profile-notice-text">{data.notice.text.split("\n\n").map((para, i) => <p key={i}>{para}</p>)}</div>
                <p className="profile-hint">Notice version {data.notice.version}. {sessionRequired ? "It applies before document, date-of-birth or emergency-contact details are saved." : "In this demonstration the notice is shown but not enforced; with sign-in it must be accepted first."}</p>
                {needsConsent && (
                  <label className="profile-consent">
                    <input type="checkbox" checked={accept} onChange={(e) => { setAccept(e.target.checked); setResult(null); }}/>
                    <span>I have read this notice and accept that my document details, date of birth and emergency contact are stored as it describes.</span>
                  </label>
                )}
                {errorFor("notice") && <div className="admin-field-error" role="alert">{errorFor("notice")}</div>}
              </section>

              <div className="policy-savebar">
                {result && (result.ok || !result.section || result.section === "form") && (
                  <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"} data-testid="profile-result">
                    <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
                  </div>
                )}
                <div className="admin-actions">
                  <button type="submit" className="btn btn--primary" disabled={!dirty || saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save profile"}</button>
                  <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setDraft(toDraft(p)); setAccept(false); setResult(null); }}>Discard</button>
                  {!dirty && !result && <span className="admin-muted">No unsaved changes.</span>}
                </div>
              </div>

              <section className="card profile-section profile-erase" aria-labelledby="profile-erase-title" data-testid="profile-erase">
                <div className="profile-section-head"><h2 id="profile-erase-title">Erase my protected details</h2></div>
                <p className="profile-hint">Removes your document details, date of birth and emergency contact, and withdraws your acceptance of the notice. Your name, nationality and preferences stay. Bookings already made are not changed.</p>
                {erasing === null && <button type="button" className="btn btn--secondary profile-danger" disabled={!hasProtected} onClick={() => setErasing("ask")}>Erase my protected details</button>}
                {erasing !== null && (
                  <div className="profile-confirm" role="group" aria-label="Confirm erasing protected details">
                    <strong>Erase them now? This cannot be undone; you would enter them again for the next booking.</strong>
                    <div className="admin-actions">
                      <button type="button" className="btn btn--primary profile-danger-strong" disabled={erasing === "busy"} onClick={() => void erase()}>{erasing === "busy" ? "Erasing…" : "Yes, erase"}</button>
                      <button type="button" className="btn btn--secondary" disabled={erasing === "busy"} onClick={() => setErasing(null)}>Keep them</button>
                    </div>
                  </div>
                )}
                {!hasProtected && <p className="profile-hint">No protected details are saved.</p>}
              </section>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

/** Pick a country by name; type its first letters to jump (U19). Stores the three-letter code. */
function CountrySelect({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const known = COUNTRIES.some(([code]) => code === value);
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose a country</option>
      {value && !known && <option value={value}>{value}</option>}
      {COUNTRIES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
    </select>
  );
}

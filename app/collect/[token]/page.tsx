"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";

type Step = "loading" | "invalid" | "intro" | "scanning" | "review" | "done";

interface Fields {
  passportNumber?: string;
  surname?: string;
  givenNames?: string;
  nationality?: string;
  dateOfBirth?: string;
  sex?: string;
  expiryDate?: string;
}

interface Ctx {
  status: string;
  extracted?: Fields;
  dietary?: string;
  seatPreference?: "window" | "aisle" | "no-preference";
  traveller: { firstName: string; lastName: string };
  trip: { id: string; destination: string; startDate: string; endDate: string };
  orgName?: string;
  organizerName?: string;
  privacyNotice?: { version: string; reviewStatus?: string; text: string };
  consentRequired?: boolean;
}

const fieldRows: Array<{ key: keyof Fields; label: string; placeholder: string }> = [
  { key: "passportNumber", label: "Passport number", placeholder: "A12345678" },
  { key: "surname", label: "Surname", placeholder: "MOKOENA" },
  { key: "givenNames", label: "Given names", placeholder: "THABO" },
  { key: "nationality", label: "Nationality", placeholder: "ZAF" },
  { key: "dateOfBirth", label: "Date of birth", placeholder: "1990-05-21" },
  { key: "expiryDate", label: "Expiry date", placeholder: "2030-05-21" },
];

export default function CollectPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token as string;

  const [step, setStep] = useState<Step>("loading");
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [fields, setFields] = useState<Fields>({});
  const [dietary, setDietary] = useState("");
  const [seat, setSeat] = useState<"window" | "aisle" | "no-preference">("no-preference");
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let dead = false;
    fetch(`/api/collect/${token}`)
      .then((r) => r.json())
      .then((j) => {
        if (dead) return;
        if (j.error || !j.context) return setStep("invalid");
        setCtx(j.context);
        if (j.context.status === "collected") {
          setFields(j.context.extracted ?? {});
          setStep("done");
        } else if (j.context.status === "review" && j.context.extracted) {
          setFields(j.context.extracted);
          setStep("review");
        } else {
          setStep("intro");
        }
      })
      .catch(() => !dead && setStep("invalid"));
    return () => {
      dead = true;
    };
  }, [token]);

  const onCapture = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = reader.result as string;
        setPhoto(dataUrl);
        setStep("scanning");
        setError(null);
        try {
          const r = await fetch(`/api/collect/${token}/ocr`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ image: dataUrl }),
          });
          const j = await r.json();
          if (!r.ok) {
            setError(j.error || "Couldn't read that photo");
            setStep("intro");
            return;
          }
          // Hold the scan animation a beat so it doesn't flash.
          setTimeout(() => {
            setFields(j.extracted ?? {});
            setStep("review");
          }, 900);
        } catch {
          setError("Network hiccup — try again");
          setStep("intro");
        }
      };
      reader.readAsDataURL(file);
    },
    [token],
  );

  const submit = useCallback(async () => {
    setError(null);
    try {
      const r = await fetch(`/api/collect/${token}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fields, dietary: dietary || undefined, seatPreference: seat,
          ...(accepted && ctx?.privacyNotice ? { acceptNotice: ctx.privacyNotice.version } : {}),
        }),
      });
      const j = await r.json();
      if (!r.ok) {
        if (j.code === "consent_required") return setError("Tick the box to accept the privacy notice above, then send again.");
        if (j.code === "notice_version_mismatch") return setError("The privacy notice has changed. Reload this page to read the current one.");
        if (j.code === "data_key_missing") return setError("Your details cannot be stored right now: the service is not yet set up to encrypt them. Please let your organiser know; nothing was saved.");
        return setError(j.error || "Couldn't save");
      }
      setStep("done");
    } catch {
      setError("Network hiccup — try again");
    }
  }, [token, fields, dietary, seat, accepted, ctx]);

  return (
    <div style={shell}>
      <style>{KEYFRAMES}</style>
      <div style={card}>
        <Brand />
        {step === "loading" && <Centered>Loading…</Centered>}
        {step === "invalid" && (
          <Centered>
            <div style={{ fontSize: 40, marginBottom: 12 }}>🔗</div>
            <div style={h2}>This link isn&apos;t valid</div>
            <p style={muted}>It may have expired or already been used. Ask your organizer for a fresh one.</p>
          </Centered>
        )}

        {step === "intro" && ctx && (
          <div style={{ animation: "fadeUp .5s ease both" }}>
            <div style={{ fontSize: 34, marginBottom: 6 }}>✈️</div>
            <h1 style={h1}>Hi {ctx.traveller.firstName}</h1>
            <p style={lead}>
              {ctx.organizerName ?? "Your team"} is booking you to{" "}
              <strong style={{ color: "var(--text-strong)" }}>{ctx.trip.destination}</strong>
              {ctx.trip.startDate ? ` on ${fmt(ctx.trip.startDate)}` : ""}. We just need your
              passport to ticket the flights.
            </p>
            <div style={passportFrame}>
              <div style={passportInner}>
                <div style={{ fontSize: 28 }}>🛂</div>
                <div style={{ fontSize: 13, color: "var(--text-2)" }}>Snap the photo page</div>
              </div>
            </div>
            {error && <p style={errBox}>{error}</p>}
            <button style={primaryBtn} onClick={() => fileRef.current?.click()}>
              📸 Scan my passport
            </button>
            <p style={trust}>🔒 Encrypted and used only for this trip.</p>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={onCapture}
              style={{ display: "none" }}
            />
          </div>
        )}

        {step === "scanning" && (
          <div style={{ animation: "fadeUp .4s ease both" }}>
            <h2 style={h2}>Reading your passport…</h2>
            <div style={scanWrap}>
              {photo && <img src={photo} alt="passport" style={scanImg} />}
              <div style={scanLine} />
            </div>
            <p style={muted}>Lifting the details with on-device OCR.</p>
            <div style={dots}><i style={dot(0)} /><i style={dot(0.2)} /><i style={dot(0.4)} /></div>
          </div>
        )}

        {step === "review" && (
          <div style={{ animation: "fadeUp .4s ease both" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 2 }}>
              <span style={{ fontSize: 22 }}>✅</span>
              <h2 style={{ ...h2, margin: 0 }}>Got it — quick check</h2>
            </div>
            <p style={muted}>Tap any field to fix it before you send.</p>
            <div style={{ marginTop: 14 }}>
              {fieldRows.map((row) => (
                <label key={row.key} style={fieldWrap}>
                  <span style={fieldLabel}>{row.label}</span>
                  <input
                    value={fields[row.key] ?? ""}
                    placeholder={row.placeholder}
                    onChange={(e) => setFields((f) => ({ ...f, [row.key]: e.target.value }))}
                    style={input}
                  />
                </label>
              ))}
              <div style={{ height: 1, background: "var(--divider)", margin: "16px 0" }} />
              <label style={fieldWrap}>
                <span style={fieldLabel}>Dietary needs (optional)</span>
                <input
                  value={dietary}
                  placeholder="Halaal / vegetarian / none"
                  onChange={(e) => setDietary(e.target.value)}
                  style={input}
                />
              </label>
              <span style={fieldLabel}>Seat preference</span>
              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                {(["window", "aisle", "no-preference"] as const).map((s) => (
                  <button
                    key={s}
                    onClick={() => setSeat(s)}
                    style={seat === s ? seatBtnActive : seatBtn}
                  >
                    {s === "no-preference" ? "Either" : s[0].toUpperCase() + s.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            {ctx?.privacyNotice && (
              <section aria-labelledby="privacy-notice-title" data-testid="collect-privacy-notice" style={noticeBox}>
                <strong id="privacy-notice-title" style={{ display: "block", fontSize: 13, marginBottom: 6 }}>How your details are kept</strong>
                <div style={noticeText}>
                  {ctx.privacyNotice.text.split("\n\n").map((para, i) => <p key={i} style={{ margin: "0 0 8px" }}>{para}</p>)}
                </div>
                <span style={{ fontSize: 11, color: "var(--text-3)" }}>Notice version {ctx.privacyNotice.version}</span>
                {ctx.consentRequired ? (
                  <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 10, fontSize: 13 }}>
                    <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} style={{ marginTop: 3 }}/>
                    <span>I have read this notice and agree that my passport details, date of birth and seat and meal preferences are stored for my organisation&apos;s travel bookings.</span>
                  </label>
                ) : (
                  <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--text-2)" }}>You have already accepted this notice.</p>
                )}
              </section>
            )}
            {error && <p style={errBox} role="alert">{error}</p>}
            <button style={{ ...primaryBtn, marginTop: 20, ...(ctx?.consentRequired && !accepted ? { opacity: 0.55, cursor: "not-allowed" } : {}) }} onClick={submit} disabled={Boolean(ctx?.consentRequired && !accepted)}>
              Confirm &amp; send →
            </button>
            <button style={ghostBtn} onClick={() => { setPhoto(null); setStep("intro"); }}>
              Retake photo
            </button>
          </div>
        )}

        {step === "done" && ctx && (
          <Centered>
            <div style={checkRing}>
              <svg width="44" height="44" viewBox="0 0 44 44" fill="none">
                <path
                  d="M12 23 L19 30 L32 15"
                  stroke="var(--bg)"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ strokeDasharray: 40, strokeDashoffset: 40, animation: "draw .5s .2s ease forwards" }}
                />
              </svg>
            </div>
            <h1 style={{ ...h1, marginTop: 18 }}>You&apos;re all set</h1>
            <p style={lead}>
              Thanks {ctx.traveller.firstName} — {ctx.organizerName ?? "your organizer"} has been
              notified. Your {ctx.trip.destination} ticket can now be issued.
            </p>
            <p style={trust}>You can close this page. ✈️</p>
          </Centered>
        )}
      </div>
    </div>
  );
}

/* ---------- small components ---------- */
function Brand() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 18 }}>
      <div style={logoDot} />
      <span style={{ fontWeight: 600, letterSpacing: -0.2, color: "var(--text-strong)" }}>Safiri</span>
      <span style={{ color: "var(--text-3)", fontSize: 13 }}>· passport collection</span>
    </div>
  );
}
function Centered({ children }: { children: React.ReactNode }) {
  return <div style={{ textAlign: "center", padding: "20px 0", animation: "fadeUp .5s ease both" }}>{children}</div>;
}

function fmt(iso: string) {
  try {
    return new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short" });
  } catch {
    return iso;
  }
}

/* ---------- styles ---------- */
const shell: React.CSSProperties = {
  minHeight: "100dvh",
  background: "radial-gradient(120% 80% at 50% -10%, rgba(232,154,76,0.10), transparent 60%), var(--bg)",
  display: "flex",
  justifyContent: "center",
  alignItems: "flex-start",
  padding: "max(28px, env(safe-area-inset-top)) 16px 40px",
  fontFamily: "var(--font-sans)",
  color: "var(--text)",
};
const card: React.CSSProperties = {
  width: "100%",
  maxWidth: 440,
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: "var(--r-xl)",
  padding: 22,
  boxShadow: "0 20px 60px rgba(0,0,0,0.35)",
};
const logoDot: React.CSSProperties = {
  width: 22, height: 22, borderRadius: 7,
  background: "linear-gradient(135deg, var(--brand-500), var(--brand-700))",
};
const h1: React.CSSProperties = { fontFamily: "var(--font-serif)", fontSize: 30, fontWeight: 400, margin: "0 0 8px", color: "var(--text-strong)", letterSpacing: -0.3 };
const h2: React.CSSProperties = { fontSize: 18, fontWeight: 600, margin: "0 0 4px", color: "var(--text-strong)" };
const lead: React.CSSProperties = { fontSize: 15, lineHeight: 1.55, color: "var(--text-2)", margin: "0 0 18px" };
const muted: React.CSSProperties = { fontSize: 13.5, color: "var(--text-3)", margin: "4px 0 0" };
const trust: React.CSSProperties = { fontSize: 12.5, color: "var(--text-mute)", textAlign: "center", marginTop: 14 };
const primaryBtn: React.CSSProperties = {
  width: "100%", padding: "15px 18px", border: "none", borderRadius: "var(--r-lg)",
  background: "linear-gradient(135deg, var(--brand-500), var(--brand-600))",
  color: "#1a0f03", fontSize: 16, fontWeight: 600, cursor: "pointer",
  boxShadow: "0 8px 24px rgba(232,154,76,0.28)",
};
const ghostBtn: React.CSSProperties = {
  width: "100%", padding: "12px", marginTop: 10, border: "none", background: "transparent",
  color: "var(--text-3)", fontSize: 14, cursor: "pointer",
};
const noticeBox: React.CSSProperties = { marginTop: 16, padding: 12, borderRadius: 10, border: "1px solid var(--border)", background: "var(--surface-2)" };
const noticeText: React.CSSProperties = { maxHeight: 160, overflowY: "auto", fontSize: 12, lineHeight: 1.55, color: "var(--text-2)" };
const errBox: React.CSSProperties = { fontSize: 13.5, color: "var(--rose-500)", background: "var(--rose-50)", padding: "10px 12px", borderRadius: "var(--r-md)", margin: "14px 0 0" };
const passportFrame: React.CSSProperties = {
  border: "1.5px dashed var(--brand-border)", borderRadius: "var(--r-lg)",
  padding: 22, margin: "4px 0 20px", background: "var(--brand-tint)",
};
const passportInner: React.CSSProperties = { display: "flex", flexDirection: "column", alignItems: "center", gap: 6 };
const scanWrap: React.CSSProperties = { position: "relative", borderRadius: "var(--r-lg)", overflow: "hidden", margin: "14px 0", border: "1px solid var(--border-strong)", aspectRatio: "3 / 2", background: "var(--surface-3)" };
const scanImg: React.CSSProperties = { width: "100%", height: "100%", objectFit: "cover", display: "block", filter: "saturate(.9)" };
const scanLine: React.CSSProperties = {
  position: "absolute", left: 0, right: 0, height: 3,
  background: "linear-gradient(90deg, transparent, var(--brand-500), transparent)",
  boxShadow: "0 0 16px 3px rgba(232,154,76,0.6)",
  animation: "scan 1.6s ease-in-out infinite",
};
const dots: React.CSSProperties = { display: "flex", gap: 6, justifyContent: "center", marginTop: 14 };
const dot = (delay: number): React.CSSProperties => ({
  width: 7, height: 7, borderRadius: "50%", background: "var(--brand-500)",
  display: "inline-block", animation: `pulse 1s ${delay}s ease-in-out infinite`,
});
const fieldWrap: React.CSSProperties = { display: "block", marginBottom: 12 };
const fieldLabel: React.CSSProperties = { display: "block", fontSize: 12, color: "var(--text-3)", marginBottom: 5, fontWeight: 500 };
const input: React.CSSProperties = {
  width: "100%", padding: "11px 13px", borderRadius: "var(--r-md)",
  border: "1px solid var(--border-strong)", background: "var(--surface-2)",
  color: "var(--text-strong)", fontSize: 15, fontFamily: "var(--font-mono)", outline: "none",
};
const seatBtn: React.CSSProperties = {
  flex: 1, padding: "10px", borderRadius: "var(--r-md)", border: "1px solid var(--border-strong)",
  background: "var(--surface-2)", color: "var(--text-2)", fontSize: 13.5, cursor: "pointer",
};
const seatBtnActive: React.CSSProperties = {
  ...seatBtn, border: "1px solid var(--brand-border)", background: "var(--brand-tint-strong)", color: "var(--text-strong)", fontWeight: 600,
};
const checkRing: React.CSSProperties = {
  width: 76, height: 76, borderRadius: "50%", margin: "8px auto 0",
  background: "linear-gradient(135deg, var(--savanna-500), #2f9e57)",
  display: "flex", alignItems: "center", justifyContent: "center",
  animation: "pop .45s cubic-bezier(.2,1.3,.5,1) both",
  boxShadow: "0 10px 30px rgba(77,168,106,0.35)",
};

const KEYFRAMES = `
@keyframes scan { 0%{top:6%} 50%{top:90%} 100%{top:6%} }
@keyframes pulse { 0%,100%{opacity:.3;transform:scale(.8)} 50%{opacity:1;transform:scale(1)} }
@keyframes fadeUp { from{opacity:0;transform:translateY(10px)} to{opacity:1;transform:none} }
@keyframes pop { from{opacity:0;transform:scale(.5)} to{opacity:1;transform:scale(1)} }
@keyframes draw { to{stroke-dashoffset:0} }
`;

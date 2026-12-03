// @ts-nocheck
"use client";

/**
 * Rich booking-stage human views — ported from Addendum A design package.
 *
 * Two surfaces live here:
 *   - BookingSearchView   → "search" stage humanView
 *       Filter rail (220px) · results center · sticky cart (300px)
 *       Tabs: Flights / Hotels / Car / Train / Bolt / Bundle
 *       Sticky search bar + sort bar + date-price strip + AI insight
 *       Submit button fires onAdvance("confirm-cart").
 *   - ConfirmationHeroView → "distribute" stage humanView
 *       City silhouette hero + trip summary + 6 confirmation cards +
 *       team distribution row + action bar (Close → finish).
 *
 * Both pull live data from /api/inventory and /api/trips/:id when relevant,
 * but fall back to fixture data so the screen looks complete without LLM.
 */

import { useEffect, useMemo, useState } from "react";
import { Avatar, Chip, Icon, Rand, RunDot, formatZarNumber } from "./atoms";
import { SimulatedBadge } from "./simulated";

/* ============================================================ */
/* Shared types                                                  */
/* ============================================================ */

type Operation = {
  key: string;
  label: string;
  tone: "primary" | "secondary" | "danger";
};

interface ViewProps {
  trip: any;
  operations: Operation[];
  onAdvance: (opKey: string, note?: string) => void;
  pending?: boolean;
}

import { resolveCity } from "@/lib/agents/inventory-gen";

const cityCode = (s?: string) => {
  if (!s) return "";
  const c = resolveCity(s);
  if (c) return c.iata;
  return s.toUpperCase().slice(0, 3);
};

/* ============================================================ */
/* Atoms used inside this file                                   */
/* ============================================================ */

const AirlineLogo = ({ code, color, size = 36 }: { code: string; color: string; size?: number }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: 8,
      background: color,
      color: "#fff",
      display: "grid",
      placeItems: "center",
      fontWeight: 700,
      fontSize: size * 0.34,
      letterSpacing: "-0.02em",
      flexShrink: 0,
      fontFamily: "var(--font-mono)",
      boxShadow: "0 0 0 1px rgba(0,0,0,0.06) inset",
    }}
  >
    {code}
  </div>
);

const FilterSection = ({
  title,
  count,
  defaultOpen = true,
  children,
}: {
  title: string;
  count?: string | number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ borderBottom: "1px solid var(--border)", padding: "12px 4px" }}>
      <button
        onClick={() => setOpen(!open)}
        style={{
          width: "100%",
          background: "transparent",
          border: "none",
          display: "flex",
          alignItems: "center",
          gap: 6,
          cursor: "pointer",
          padding: 0,
          fontFamily: "inherit",
          color: "var(--text-strong)",
        }}
      >
        <Icon
          name="chevronD"
          size={11}
          color="var(--text-3)"
          style={{ transform: open ? "rotate(0)" : "rotate(-90deg)", transition: "transform 120ms" }}
        />
        <span style={{ fontSize: 12, fontWeight: 500, flex: 1, textAlign: "left" }}>{title}</span>
        {count != null && (
          <span style={{ fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>{count}</span>
        )}
      </button>
      {open && <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>{children}</div>}
    </div>
  );
};

const FilterCheckbox = ({
  label,
  count,
  checked,
  sub,
}: {
  label: string;
  count?: string | number;
  checked?: boolean;
  sub?: string;
}) => (
  <label
    style={{
      display: "flex",
      alignItems: "center",
      gap: 8,
      fontSize: 12,
      color: "var(--text-2)",
      cursor: "pointer",
      padding: "3px 0",
    }}
  >
    <span
      style={{
        width: 14,
        height: 14,
        borderRadius: 3,
        flexShrink: 0,
        background: checked ? "var(--brand)" : "var(--surface)",
        border: `1.5px solid ${checked ? "var(--brand)" : "var(--border-strong)"}`,
        display: "grid",
        placeItems: "center",
      }}
    >
      {checked && <Icon name="check" size={9} color="var(--bg)" stroke={3} />}
    </span>
    <span style={{ flex: 1, minWidth: 0 }}>
      <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
      {sub && <span style={{ display: "block", fontSize: 10, color: "var(--text-3)", marginTop: 1 }}>{sub}</span>}
    </span>
    {count != null && (
      <span style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>{count}</span>
    )}
  </label>
);

const SBField = ({
  label,
  v,
  sub,
  icon,
  w,
}: {
  label: string;
  v: string;
  sub?: string;
  icon?: string;
  w?: "auto";
}) => (
  <div
    style={{
      padding: "8px 14px",
      flex: w === "auto" ? "0 0 auto" : "1 1 0",
      minWidth: 0,
      borderRight: "1px solid var(--divider)",
      background: "var(--surface)",
      cursor: "pointer",
      transition: "background 100ms",
    }}
  >
    <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
      {icon && <Icon name={icon} size={9} color="var(--text-3)" />}
      <span
        style={{
          fontSize: 9,
          color: "var(--text-3)",
          fontFamily: "var(--font-mono)",
          textTransform: "uppercase",
          letterSpacing: "0.06em",
        }}
      >
        {label}
      </span>
    </div>
    <div
      style={{
        fontSize: 13,
        fontWeight: 500,
        color: "var(--text-strong)",
        marginTop: 3,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {v}
    </div>
    {sub && (
      <div
        style={{
          fontSize: 10,
          color: "var(--text-3)",
          marginTop: 1,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {sub}
      </div>
    )}
  </div>
);

const Comp = ({ ok, warn, l }: { ok?: boolean; warn?: boolean; l: string }) => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      gap: 6,
      color: ok ? "var(--text-2)" : warn ? "var(--text-2)" : "var(--text-3)",
    }}
  >
    <Icon name={ok ? "check" : warn ? "alert" : "info"} size={11} color={ok ? "var(--savanna)" : warn ? "var(--brand)" : "var(--text-3)"} />
    {l}
  </div>
);

/* ============================================================ */
/* Sticky search bar                                             */
/* ============================================================ */

const SearchBar = ({ trip, from, to }: { trip: any; from: string; to: string }) => {
  const pax = trip.travellerIds?.length ?? 1;
  const fmtDate = (iso?: string) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  };
  const fromCity = resolveCity(trip.origin) ?? resolveCity(from);
  const toCity = resolveCity(trip.destination) ?? resolveCity(to);
  return (
    <div
      style={{
        background: "var(--bg)",
        borderBottom: "1px solid var(--border)",
        padding: "10px 16px",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "stretch",
          gap: 1,
          background: "var(--surface)",
          border: "1px solid var(--border-strong)",
          borderRadius: 10,
          overflow: "hidden",
        }}
      >
        <SBField label="Trip type" v={pax > 1 ? "Round-trip · group" : "Round-trip · solo"} w="auto" />
        <SBField label="From" v={fromCity?.name ?? from} sub={`${from} · origin`} icon="plane2" />
        <div
          style={{
            display: "grid",
            placeItems: "center",
            padding: "0 6px",
            background: "var(--surface)",
          }}
        >
          <div
            style={{
              width: 22,
              height: 22,
              borderRadius: "50%",
              background: "var(--surface-2)",
              border: "1px solid var(--border-strong)",
              display: "grid",
              placeItems: "center",
              cursor: "pointer",
            }}
          >
            <Icon name="refresh" size={11} color="var(--text-2)" />
          </div>
        </div>
        <SBField label="To" v={toCity?.name ?? trip.destination ?? to} sub={`${to} · destination`} icon="pin" />
        <SBField label="Depart" v={fmtDate(trip.startDate)} sub="07:25 preferred" icon="calendar" />
        <SBField label="Return" v={fmtDate(trip.endDate)} sub="18:50 preferred" icon="calendar" />
        <SBField label="Travellers" v={`${pax} ${pax === 1 ? "adult" : "adults"}`} sub="economy" icon="users" />
        <button
          style={{
            background: "var(--brand)",
            color: "var(--bg)",
            border: "none",
            padding: "0 22px",
            fontSize: 13,
            fontWeight: 600,
            cursor: "pointer",
            fontFamily: "inherit",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <Icon name="search" size={14} />
          Modify
        </button>
      </div>
    </div>
  );
};

/* ============================================================ */
/* Sort bar + AI insight                                         */
/* ============================================================ */

const SortBar = ({
  sortMode,
  setSortMode,
  resultCount,
}: {
  sortMode: string;
  setSortMode: (m: string) => void;
  resultCount: number;
}) => {
  const modes = [
    { id: "ai", l: "AI Pick", sub: "Best fit", icon: "sparkle", brand: true },
    { id: "cheap", l: "Cheapest", sub: "low first", icon: "wallet" },
    { id: "fast", l: "Fastest", sub: "short first", icon: "bolt" },
    { id: "direct", l: "Direct only", sub: "no stops", icon: "arrow" },
    { id: "early", l: "Earliest dep", sub: "AM first", icon: "sun" },
    { id: "bee", l: "BEE preferred", sub: "L1-2 first", icon: "shield" },
  ];
  return (
    <div
      style={{
        padding: "0 16px",
        borderBottom: "1px solid var(--border)",
        background: "var(--bg)",
        display: "flex",
        alignItems: "stretch",
      }}
    >
      <div style={{ display: "flex", alignItems: "stretch", flex: 1, minWidth: 0, overflowX: "auto" }}>
        {modes.map((m) => (
          <button
            key={m.id}
            onClick={() => setSortMode(m.id)}
            style={{
              padding: "10px 14px",
              minWidth: 0,
              background: "transparent",
              border: "none",
              borderBottom: `2px solid ${sortMode === m.id ? "var(--brand)" : "transparent"}`,
              cursor: "pointer",
              fontFamily: "inherit",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 2,
              flexShrink: 0,
            }}
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                fontSize: 12,
                fontWeight: sortMode === m.id ? 600 : 500,
                color: m.brand ? "var(--brand)" : sortMode === m.id ? "var(--text-strong)" : "var(--text-2)",
              }}
            >
              <Icon name={m.icon} size={11} />
              {m.l}
            </span>
            <span style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>{m.sub}</span>
          </button>
        ))}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 14,
          paddingLeft: 14,
          borderLeft: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 12, color: "var(--text-3)" }}>
          <span className="mono tnum" style={{ color: "var(--text-strong)" }}>
            {resultCount}
          </span>{" "}
          results
        </span>
        <Chip tone="brand" dot>
          updated 2m ago
        </Chip>
      </div>
    </div>
  );
};

/* ============================================================ */
/* Date-price strip · 7-day                                      */
/* ============================================================ */

const DatePriceStrip = ({ startDate }: { startDate?: string }) => {
  const base = startDate ? new Date(startDate) : new Date();
  const baseIdx = 3;
  const fmtDay = (d: Date) => d.toLocaleDateString("en-GB", { weekday: "short" });
  const fmtDate = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const samplePrices = [2284, 2180, 2380, 2484, 2640, 2480, 2880];
  const days = samplePrices.map((p, i) => {
    const d = new Date(base);
    d.setDate(d.getDate() + (i - baseIdx));
    return { d: fmtDay(d), date: fmtDate(d), price: p };
  });
  const min = Math.min(...days.map((d) => d.price));
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "auto repeat(7, 1fr)",
        gap: 1,
        marginBottom: 14,
        background: "var(--border)",
        borderRadius: 10,
        overflow: "hidden",
        border: "1px solid var(--border)",
      }}
    >
      <div
        style={{
          padding: "10px 14px",
          background: "var(--surface-2)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          fontSize: 11,
          color: "var(--text-2)",
          fontWeight: 500,
        }}
      >
        <Icon name="chevron" size={11} color="var(--text-3)" style={{ transform: "scaleX(-1)" }} />
        Depart
      </div>
      {days.map((d, i) => {
        const isActive = i === baseIdx;
        const isLowest = d.price === min && !isActive;
        return (
          <button
            key={d.date}
            style={{
              padding: "10px 8px",
              background: isActive ? "var(--brand)" : "var(--surface)",
              border: "none",
              borderTop: isLowest ? "2px solid var(--savanna)" : "none",
              cursor: "pointer",
              fontFamily: "inherit",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 2,
              color: isActive ? "var(--bg)" : "var(--text-strong)",
              position: "relative",
            }}
          >
            <div
              style={{
                fontSize: 10,
                color: isActive ? "var(--bg)" : "var(--text-3)",
                fontFamily: "var(--font-mono)",
                letterSpacing: "0.04em",
                textTransform: "uppercase",
              }}
            >
              {d.d}
            </div>
            <div style={{ fontSize: 12, fontWeight: 500 }}>{d.date}</div>
            <div
              className="mono tnum"
              style={{ fontSize: 11, color: isActive ? "var(--bg)" : "var(--text-2)", marginTop: 2 }}
            >
              R {d.price}
            </div>
            {isLowest && (
              <span
                style={{
                  position: "absolute",
                  top: -1,
                  right: 4,
                  fontSize: 8,
                  color: "var(--savanna)",
                  fontFamily: "var(--font-mono)",
                  letterSpacing: "0.04em",
                  background: "var(--bg)",
                  padding: "1px 4px",
                  borderRadius: 3,
                }}
              >
                LOW
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

/* ============================================================ */
/* Flight row (collapsed + expanded fare classes)                */
/* ============================================================ */

const FlightLegBig = ({ leg, dayLabel }: { leg: any; dayLabel: string }) => (
  <div>
    <div
      style={{
        fontSize: 10,
        color: "var(--text-3)",
        fontFamily: "var(--font-mono)",
        textTransform: "uppercase",
        letterSpacing: "0.06em",
        marginBottom: 4,
      }}
    >
      {dayLabel}
    </div>
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <div>
        <div
          className="mono tnum"
          style={{ fontSize: 18, fontWeight: 600, color: "var(--text-strong)", lineHeight: 1 }}
        >
          {leg.dep}
        </div>
        <div style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", marginTop: 3 }}>
          {leg.from}
        </div>
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", minWidth: 60 }}>
        <div style={{ fontSize: 9, color: "var(--text-3)", marginBottom: 3 }}>{leg.dur}</div>
        <div style={{ position: "relative", width: "100%", height: 2, background: "var(--border-strong)" }}>
          <div
            style={{
              position: "absolute",
              left: 0,
              top: -3,
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: "var(--brand)",
              border: "1.5px solid var(--bg)",
            }}
          />
          {leg.stops > 0 && (
            <div
              style={{
                position: "absolute",
                left: "50%",
                top: -2,
                width: 5,
                height: 5,
                borderRadius: "50%",
                background: "var(--rose)",
                transform: "translateX(-50%)",
              }}
            />
          )}
          <div
            style={{
              position: "absolute",
              right: 0,
              top: -3,
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: "var(--brand)",
              border: "1.5px solid var(--bg)",
            }}
          />
        </div>
        <div style={{ fontSize: 9, color: leg.stops > 0 ? "var(--rose)" : "var(--text-3)", marginTop: 3 }}>
          {leg.stops === 0 ? "direct" : `${leg.stops} stop${leg.via ? ` · ${leg.via}` : ""}`}
        </div>
      </div>
      <div style={{ textAlign: "right" }}>
        <div
          className="mono tnum"
          style={{ fontSize: 18, fontWeight: 600, color: "var(--text-strong)", lineHeight: 1 }}
        >
          {leg.arr}
        </div>
        <div style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", marginTop: 3 }}>
          {leg.to}
        </div>
      </div>
    </div>
  </div>
);

const SeatStrip = ({ selected = [] as number[] }: { selected?: number[] }) => {
  const rows: number[] = [];
  for (let r = 12; r <= 22; r++) rows.push(r);
  return (
    <div style={{ display: "flex", gap: 2, flexWrap: "nowrap", alignItems: "center" }}>
      {rows.map((r) => {
        const isSel = selected.includes(r);
        const occupied = [13, 19, 20].includes(r);
        return (
          <div
            key={r}
            style={{
              width: 18,
              height: 22,
              borderRadius: 3,
              background: isSel ? "var(--brand)" : occupied ? "var(--surface-2)" : "var(--savanna-tint)",
              border: `1px solid ${isSel ? "var(--brand)" : occupied ? "var(--border)" : "var(--savanna)"}`,
              display: "grid",
              placeItems: "center",
              fontSize: 8,
              color: isSel ? "var(--bg)" : occupied ? "var(--text-mute)" : "var(--savanna)",
              fontFamily: "var(--font-mono)",
              fontWeight: 600,
            }}
          >
            {r}
          </div>
        );
      })}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: 10, fontSize: 10, color: "var(--text-3)" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
          <span style={{ width: 8, height: 8, borderRadius: 2, background: "var(--brand)" }} />
          Selected
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
          <span style={{ width: 8, height: 8, borderRadius: 2, background: "var(--savanna-tint)", border: "1px solid var(--savanna)" }} />
          Free
        </span>
      </div>
    </div>
  );
};

const FlightRow = ({
  flight,
  expanded,
  onToggle,
  onSelect,
  selected,
  pax,
}: {
  flight: any;
  expanded: boolean;
  onToggle: () => void;
  onSelect: () => void;
  selected: boolean;
  pax: number;
}) => {
  return (
    <div
      style={{
        background: "var(--surface)",
        border: `1px solid ${selected ? "var(--brand)" : "var(--border)"}`,
        borderRadius: 12,
        marginBottom: 10,
        overflow: "hidden",
        boxShadow: selected ? "0 0 0 3px var(--brand-tint)" : "none",
        transition: "all 120ms",
      }}
    >
      <div
        style={{
          padding: "16px 20px",
          display: "grid",
          gridTemplateColumns: "minmax(120px, auto) minmax(180px, 1.4fr) minmax(180px, 1.4fr) minmax(90px, auto) minmax(140px, 0.9fr)",
          gap: 18,
          alignItems: "center",
          cursor: "pointer",
        }}
        onClick={onToggle}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <AirlineLogo code={flight.airlineCode} color={flight.airlineColor} size={36} />
          <div>
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-strong)" }}>{flight.airline}</div>
            <div style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>{flight.codes}</div>
            <div style={{ marginTop: 4, display: "flex", gap: 3, flexWrap: "wrap" }}>
              {flight.bee && <Chip tone="savanna">BEE L{flight.bee}</Chip>}
              {flight.aiPick && (
                <Chip tone="brand" dot>
                  AI
                </Chip>
              )}
            </div>
          </div>
        </div>

        <FlightLegBig leg={flight.out} dayLabel={flight.outDayLabel} />
        <FlightLegBig leg={flight.ret} dayLabel={flight.retDayLabel} />

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
            fontSize: 10,
            color: "var(--text-3)",
            fontFamily: "var(--font-mono)",
            whiteSpace: "nowrap",
          }}
        >
          <div>On-time {flight.onTime}%</div>
          <div>{flight.bag}</div>
          <div>CO₂ {flight.co2}kg</div>
        </div>

        <div style={{ textAlign: "right" }}>
          <div
            style={{
              fontSize: 10,
              color: "var(--text-3)",
              textTransform: "uppercase",
              letterSpacing: "0.06em",
              fontFamily: "var(--font-mono)",
            }}
          >
            {pax} pax · all-in
          </div>
          <div
            className="mono tnum"
            style={{ fontSize: 22, color: "var(--text-strong)", marginTop: 2, lineHeight: 1 }}
          >
            <Rand amount={flight.total} />
          </div>
          <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 2 }}>
            <Rand amount={flight.perSeat} /> per seat
          </div>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
            }}
            className={selected ? "btn btn--primary" : "btn btn--secondary"}
            style={{ marginTop: 8, fontSize: 12, padding: "5px 14px", width: "100%", justifyContent: "center" }}
          >
            {selected ? "✓ Selected" : "Select"}
          </button>
        </div>
      </div>

      {expanded && flight.fares?.length > 0 && (
        <div
          style={{
            padding: "12px 20px 16px",
            background: "var(--surface-2)",
            borderTop: "1px solid var(--border)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <Icon name="layers" size={11} color="var(--text-3)" />
            <span className="section-label">Fare classes available · per seat</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
            {flight.fares.map((f: any, i: number) => (
              <div
                key={i}
                style={{
                  padding: 12,
                  background: "var(--surface)",
                  border: `1px solid ${f.recommended ? "var(--brand)" : "var(--border)"}`,
                  borderRadius: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-strong)" }}>{f.name}</span>
                  {f.recommended && <Chip tone="brand">Pick</Chip>}
                </div>
                <div className="mono tnum" style={{ fontSize: 16, color: "var(--text-strong)", marginBottom: 6 }}>
                  <Rand amount={f.price} />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 10, color: "var(--text-3)" }}>
                  {f.features.map((feat: any, j: number) => (
                    <span key={j} style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <Icon
                        name={feat.ok ? "check" : "x"}
                        size={9}
                        color={feat.ok ? "var(--savanna)" : "var(--text-mute)"}
                      />
                      <span style={{ color: feat.ok ? "var(--text-2)" : "var(--text-mute)" }}>{feat.l}</span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div
            style={{
              marginTop: 14,
              padding: 12,
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: 8,
              display: "flex",
              alignItems: "center",
              gap: 18,
              flexWrap: "wrap",
            }}
          >
            <div>
              <div className="section-label" style={{ marginBottom: 4 }}>
                Aircraft
              </div>
              <div style={{ fontSize: 12, color: "var(--text-strong)" }}>{flight.aircraft}</div>
              <div style={{ fontSize: 10, color: "var(--text-3)", marginTop: 2 }}>{flight.config}</div>
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div className="section-label" style={{ marginBottom: 4 }}>
                Seat selection · {pax} together available
              </div>
              <SeatStrip selected={[14, 15, 16, 17, 18].slice(0, pax)} />
            </div>
            <div>
              <div className="section-label" style={{ marginBottom: 4 }}>
                Lounge
              </div>
              <div style={{ fontSize: 12, color: "var(--text-strong)" }}>{flight.lounge || "—"}</div>
              <div style={{ fontSize: 10, color: "var(--text-3)", marginTop: 2 }}>{flight.loungeNote}</div>
            </div>
            <div>
              <div className="section-label" style={{ marginBottom: 4 }}>
                Cancellation
              </div>
              <div style={{ fontSize: 12, color: "var(--text-strong)" }}>{flight.cancel}</div>
              <div style={{ fontSize: 10, color: "var(--text-3)", marginTop: 2 }}>{flight.cancelFee}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/* ============================================================ */
/* Hotel row + Hotel detail                                       */
/* ============================================================ */

const HotelRow = ({
  hotel,
  selected,
  expanded,
  onSelect,
  onToggle,
}: {
  hotel: any;
  selected: boolean;
  expanded: boolean;
  onSelect: () => void;
  onToggle: () => void;
}) => (
  <div
    style={{
      background: "var(--surface)",
      border: `1px solid ${selected ? "var(--brand)" : "var(--border)"}`,
      borderRadius: 12,
      overflow: "hidden",
      marginBottom: 10,
      boxShadow: selected ? "0 0 0 3px var(--brand-tint)" : "none",
      display: "grid",
      gridTemplateColumns: "200px minmax(0, 1fr) minmax(180px, auto)",
      gap: 0,
      alignItems: "stretch",
      cursor: "pointer",
    }}
    onClick={onToggle}
  >
    <div style={{ position: "relative", minHeight: 180 }}>
      <div
        className="placeholder-img"
        style={{ width: "100%", height: "100%", borderRadius: 0, fontSize: 9 }}
      >
        HOTEL · {hotel.area}
      </div>
      {hotel.aiPick && (
        <div
          style={{
            position: "absolute",
            top: 10,
            left: 10,
            padding: "3px 8px",
            background: "var(--brand)",
            color: "var(--bg)",
            borderRadius: 4,
            fontSize: 9,
            fontWeight: 700,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
          }}
        >
          <Icon name="sparkle" size={9} style={{ verticalAlign: "middle", marginRight: 3 }} />
          AI Pick
        </div>
      )}
      <div
        style={{
          position: "absolute",
          bottom: 8,
          left: 8,
          padding: "2px 6px",
          background: "rgba(0,0,0,0.6)",
          color: "#fff",
          borderRadius: 4,
          fontSize: 10,
          fontFamily: "var(--font-mono)",
        }}
      >
        1 / 28 photos
      </div>
    </div>

    <div style={{ padding: "14px 18px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
        <span style={{ fontSize: 15, fontWeight: 500, color: "var(--text-strong)" }}>{hotel.n}</span>
        <div style={{ display: "inline-flex", gap: 1, color: "var(--brand)" }}>
          {[...Array(Math.floor(hotel.stars))].map((_, i) => (
            <Icon key={i} name="star" size={11} />
          ))}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-3)", marginBottom: 10 }}>
        <Icon name="pin" size={11} />
        <span>{hotel.area}</span>
        {hotel.distance && (
          <>
            <span>·</span>
            <span style={{ color: "var(--savanna)" }}>{hotel.distance} to office</span>
          </>
        )}
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 10, fontSize: 11, color: "var(--text-2)" }}>
        {(hotel.amenities ?? []).slice(0, 5).map((a: any) => (
          <span key={a.l} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Icon name={a.icon} size={11} color="var(--text-3)" />
            {a.l}
          </span>
        ))}
      </div>

      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 10 }}>
        {(hotel.tags ?? []).map((t: any, i: number) => (
          <Chip key={i} tone={t.tone}>
            {t.l}
          </Chip>
        ))}
      </div>

      <div
        style={{
          padding: "6px 10px",
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          borderRadius: 6,
          display: "flex",
          alignItems: "center",
          gap: 8,
          fontSize: 11,
        }}
      >
        <span
          style={{
            padding: "2px 6px",
            background: "var(--savanna)",
            color: "var(--bg)",
            borderRadius: 4,
            fontFamily: "var(--font-mono)",
            fontWeight: 700,
          }}
        >
          {hotel.rating}
        </span>
        <span style={{ color: "var(--text-strong)", fontWeight: 500 }}>{hotel.ratingLabel}</span>
        <span style={{ color: "var(--text-3)" }}>· {hotel.reviews} reviews</span>
      </div>
    </div>

    <div
      style={{
        padding: "14px 18px",
        borderLeft: "1px solid var(--border)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: selected ? "var(--brand-tint)" : "var(--surface-2)",
      }}
    >
      <div>
        <div className="section-label">
          {hotel.rooms}× room · {hotel.nights} nts
        </div>
        <div
          className="mono tnum"
          style={{ fontSize: 22, color: "var(--text-strong)", marginTop: 4, lineHeight: 1 }}
        >
          <Rand amount={hotel.total} />
        </div>
        <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 3 }}>
          <Rand amount={hotel.perNight} /> per room / night
        </div>
        <div style={{ fontSize: 10, color: "var(--text-mute)", marginTop: 2 }}>incl. taxes & VAT</div>
      </div>
      <div style={{ marginTop: 14 }}>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
          }}
          className={selected ? "btn btn--primary" : "btn btn--secondary"}
          style={{ width: "100%", justifyContent: "center", fontSize: 12, padding: "6px 14px" }}
        >
          {selected ? "✓ Selected" : expanded ? "Choose ↑" : "Choose room →"}
        </button>
        <div
          style={{
            fontSize: 10,
            color: "var(--text-3)",
            marginTop: 6,
            textAlign: "center",
            fontFamily: "var(--font-mono)",
          }}
        >
          Free cancel until 18 May
        </div>
      </div>
    </div>
  </div>
);

const HotelDetail = ({ hotel, onClose, onBook }: { hotel: any; onClose: () => void; onBook: () => void }) => {
  const [photoIdx, setPhotoIdx] = useState(0);
  const [roomType, setRoomType] = useState("deluxe-queen");

  return (
    <div
      style={{
        padding: 0,
        background: "var(--surface)",
        border: "2px solid var(--brand)",
        borderRadius: 12,
        marginBottom: 12,
        boxShadow: "0 0 0 4px var(--brand-tint), 0 16px 48px rgba(0,0,0,0.25)",
        overflow: "hidden",
      }}
    >
      <div style={{ height: 280, position: "relative", background: "var(--surface-2)" }}>
        <div
          className="placeholder-img"
          style={{ width: "100%", height: "100%", borderRadius: 0, fontSize: 11, letterSpacing: "0.15em" }}
        >
          HOTEL HERO PHOTO · {hotel.area}
        </div>

        <div
          style={{
            position: "absolute",
            left: 14,
            right: 14,
            bottom: 14,
            display: "flex",
            gap: 6,
          }}
        >
          {["Lobby", "Room", "Bar", "Pool", "Gym", "View"].map((label, i) => (
            <button
              key={label}
              onClick={() => setPhotoIdx(i)}
              style={{
                width: 64,
                height: 44,
                borderRadius: 6,
                background: i === photoIdx ? "var(--brand-tint)" : "rgba(0,0,0,0.4)",
                border: `2px solid ${i === photoIdx ? "var(--brand)" : "transparent"}`,
                color: "#fff",
                fontSize: 9,
                fontFamily: "var(--font-mono)",
                cursor: "pointer",
                display: "grid",
                placeItems: "center",
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          onClick={onClose}
          className="btn btn--secondary"
          style={{ position: "absolute", top: 14, right: 14, padding: "5px 10px", fontSize: 11 }}
        >
          <Icon name="x" size={11} /> Close detail
        </button>

        <div
          style={{
            position: "absolute",
            top: 14,
            left: 14,
            padding: "3px 10px",
            background: "rgba(0,0,0,0.7)",
            color: "#fff",
            borderRadius: 4,
            fontSize: 11,
            fontFamily: "var(--font-mono)",
          }}
        >
          {photoIdx + 1} / 28 photos · {hotel.area}
        </div>
      </div>

      <div
        style={{
          padding: 20,
          display: "grid",
          gridTemplateColumns: "minmax(0, 1.4fr) minmax(280px, 1fr)",
          gap: 24,
        }}
      >
        <div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 4, flexWrap: "wrap" }}>
            <h2
              className="serif"
              style={{
                margin: 0,
                fontSize: 24,
                fontWeight: 400,
                letterSpacing: "-0.01em",
                color: "var(--text-strong)",
              }}
            >
              {hotel.n}
            </h2>
            <div style={{ display: "inline-flex", gap: 1, color: "var(--brand)" }}>
              {[...Array(hotel.stars)].map((_, i) => (
                <Icon key={i} name="star" size={11} />
              ))}
            </div>
            <Chip tone="savanna" dot>
              {hotel.rating} {hotel.ratingLabel}
            </Chip>
            <span style={{ fontSize: 11, color: "var(--text-3)" }}>{hotel.reviews} reviews</span>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-3)", marginBottom: 16 }}>
            <Icon
              name="pin"
              size={11}
              color="var(--text-3)"
              style={{ verticalAlign: "middle", marginRight: 4 }}
            />
            {hotel.area} · <span style={{ color: "var(--savanna)" }}>{hotel.distance} from FSCA office</span>
          </div>

          <div className="section-label" style={{ marginBottom: 10 }}>
            Choose a room · 2 nights · {hotel.rooms} rooms needed
          </div>
          {[
            { id: "standard", n: "Standard Queen", bed: "1 Queen · 22m²", incl: ["Free wifi", "Backup power"], price: 2280, rec: false },
            {
              id: "deluxe-queen",
              n: "Deluxe Queen · V&A view",
              bed: "1 Queen · 28m² · harbour view",
              incl: ["Free wifi", "Breakfast", "Backup power", "Mini bar"],
              price: 2680,
              rec: true,
            },
            {
              id: "executive",
              n: "Executive Suite",
              bed: "1 King + lounge · 42m²",
              incl: ["Free wifi", "Breakfast", "Backup power", "Lounge access", "Late checkout"],
              price: 4280,
              rec: false,
            },
          ].map((r) => (
            <div
              key={r.id}
              onClick={() => setRoomType(r.id)}
              style={{
                padding: 14,
                marginBottom: 8,
                background: roomType === r.id ? "var(--brand-tint)" : "var(--surface-2)",
                border: `1px solid ${roomType === r.id ? "var(--brand-border)" : "var(--border)"}`,
                borderRadius: 10,
                cursor: "pointer",
                display: "grid",
                gridTemplateColumns: "auto minmax(0, 1fr) auto",
                gap: 12,
                alignItems: "center",
              }}
            >
              <div
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: "50%",
                  background: roomType === r.id ? "var(--brand)" : "var(--surface)",
                  border: `2px solid ${roomType === r.id ? "var(--brand)" : "var(--border-strong)"}`,
                  display: "grid",
                  placeItems: "center",
                  flexShrink: 0,
                }}
              >
                {roomType === r.id && (
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--bg)" }} />
                )}
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 500, color: "var(--text-strong)" }}>{r.n}</span>
                  {r.rec && <Chip tone="brand">AI pick</Chip>}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 5 }}>{r.bed}</div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 10, color: "var(--text-3)" }}>
                  {r.incl.map((i) => (
                    <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                      <Icon name="check" size={9} color="var(--savanna)" />
                      {i}
                    </span>
                  ))}
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div className="mono tnum" style={{ fontSize: 16, fontWeight: 600, color: "var(--text-strong)" }}>
                  <Rand amount={r.price} />
                </div>
                <div style={{ fontSize: 10, color: "var(--text-3)", marginTop: 2 }}>per room / night</div>
              </div>
            </div>
          ))}

          <div className="section-label" style={{ margin: "18px 0 10px" }}>
            What this hotel offers
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}>
            {(
              [
                ["globe", "Free wifi · 200 Mbps"],
                ["bolt", "Eskom-proof power"],
                ["coffee", "Breakfast incl."],
                ["car", "Airport shuttle"],
                ["target", "Gym 24/7"],
                ["pin", "350m to office"],
                ["lock", "In-room safe"],
                ["users", "Conference rooms"],
                ["star", "Concierge"],
                ["receipt", "VAT invoice ready"],
              ] as Array<[string, string]>
            ).map(([i, l]) => (
              <div
                key={l}
                style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-2)" }}
              >
                <Icon name={i} size={11} color="var(--text-3)" />
                {l}
              </div>
            ))}
          </div>

          <div className="section-label" style={{ margin: "18px 0 10px" }}>
            Recent guest reviews · {hotel.reviews}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {[
              {
                name: "Lerato M.",
                role: "Business · 2 nights",
                rating: 9.2,
                text:
                  "Power backup was actually flawless during Stage 4. AI booking via Safiri pre-negotiated the V&A office shuttle for me.",
              },
              {
                name: "Sipho v.R.",
                role: "Business · 1 night",
                rating: 8.8,
                text:
                  "Stayed last quarter for FSCA meetings. Convenient, great breakfast, decent gym. Did not love the bar prices.",
              },
            ].map((r) => (
              <div
                key={r.name}
                style={{
                  padding: 12,
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  <Avatar name={r.name} size={24} />
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-strong)" }}>{r.name}</span>
                  <span style={{ fontSize: 10, color: "var(--text-3)" }}>{r.role}</span>
                  <div style={{ flex: 1 }} />
                  <span
                    style={{
                      padding: "1px 6px",
                      background: "var(--savanna)",
                      color: "var(--bg)",
                      borderRadius: 3,
                      fontSize: 10,
                      fontWeight: 700,
                      fontFamily: "var(--font-mono)",
                    }}
                  >
                    {r.rating}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.55 }}>{r.text}</div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div
            style={{
              height: 180,
              borderRadius: 10,
              background: "linear-gradient(135deg, oklch(0.30 0.04 200), oklch(0.22 0.03 200))",
              border: "1px solid var(--border)",
              position: "relative",
              overflow: "hidden",
            }}
          >
            <svg viewBox="0 0 200 180" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
              <path
                d="M 20 100 Q 50 60 100 80 Q 150 100 180 70"
                stroke="var(--text-mute)"
                strokeWidth="0.5"
                fill="none"
              />
              <path
                d="M 0 130 Q 60 110 120 130 Q 180 150 200 140"
                stroke="var(--text-mute)"
                strokeWidth="0.5"
                fill="none"
              />
              <path d="M 40 0 L 40 180" stroke="var(--text-mute)" strokeWidth="0.5" strokeDasharray="2 2" />
              <path d="M 120 0 L 120 180" stroke="var(--text-mute)" strokeWidth="0.5" strokeDasharray="2 2" />
              <circle cx="100" cy="90" r="5" fill="var(--brand)" />
              <circle cx="100" cy="90" r="11" fill="var(--brand)" opacity="0.3" />
              <circle cx="135" cy="100" r="3" fill="var(--savanna)" />
            </svg>
            <div
              style={{
                position: "absolute",
                top: 10,
                left: 10,
                padding: "3px 8px",
                background: "rgba(0,0,0,0.6)",
                color: "#fff",
                borderRadius: 4,
                fontSize: 10,
                fontFamily: "var(--font-mono)",
              }}
            >
              {hotel.area}
            </div>
            <div
              style={{
                position: "absolute",
                bottom: 10,
                left: 10,
                right: 10,
                padding: "6px 10px",
                background: "rgba(0,0,0,0.7)",
                borderRadius: 6,
                fontSize: 11,
                color: "#fff",
                display: "flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Icon name="pin" size={11} color="var(--brand)" />
              <span style={{ flex: 1 }}>{hotel.distance ?? "—"} from office</span>
              <span className="mono">4 min by Bolt</span>
            </div>
          </div>

          <div
            style={{
              padding: 14,
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              borderRadius: 10,
            }}
          >
            <div className="section-label" style={{ marginBottom: 8 }}>
              Booking summary
            </div>
            {(
              [
                ["Check-in", "after 14:00"],
                ["Check-out", "before 11:00"],
                ["Rooms", `${hotel.rooms} × Deluxe Queen`],
                ["Guests", `${hotel.guests ?? 5} adults`],
              ] as Array<[string, string]>
            ).map(([l, v], i) => (
              <div
                key={l}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  padding: "5px 0",
                  borderTop: i > 0 ? "1px solid var(--border)" : "none",
                  fontSize: 12,
                }}
              >
                <span style={{ color: "var(--text-3)" }}>{l}</span>
                <span style={{ color: "var(--text-strong)", fontWeight: 500 }}>{v}</span>
              </div>
            ))}
          </div>

          <div
            style={{
              padding: 10,
              background: "var(--savanna-tint)",
              border: "1px solid var(--savanna)",
              borderRadius: 8,
              display: "flex",
              gap: 8,
              alignItems: "flex-start",
            }}
          >
            <Icon name="check" size={12} color="var(--savanna)" style={{ marginTop: 2, flexShrink: 0 }} />
            <div style={{ fontSize: 11, color: "var(--text-2)", lineHeight: 1.5 }}>
              <strong style={{ color: "var(--text-strong)" }}>Free cancellation</strong> until 18 May 14:00 SAST.
            </div>
          </div>

          <button
            onClick={onBook}
            className="btn btn--primary"
            style={{ width: "100%", justifyContent: "center", padding: "12px 16px", fontSize: 14, fontWeight: 600 }}
          >
            Add to cart · <Rand amount={hotel.total} />
          </button>
        </div>
      </div>
    </div>
  );
};

/* ============================================================ */
/* Car rental + Train                                            */
/* ============================================================ */

const CarRentalResults = ({ pax, days }: { pax: number; days: number }) => {
  const cars = [
    {
      id: "vw-polo",
      name: "VW Polo Vivo",
      cat: "Compact",
      color: "#1B5E20",
      vendor: "Avis",
      vendorColor: "#E30613",
      transmission: "Manual",
      seats: 5,
      bags: 2,
      fuel: "Petrol",
      perDay: 480,
      tags: [{ tone: "brand", l: "AI Pick" }, { tone: "savanna", l: "Within cap" }],
      mileage: "200 km/day incl",
    },
    {
      id: "vw-polo-auto",
      name: "VW Polo · Auto",
      cat: "Compact auto",
      color: "#1B5E20",
      vendor: "Hertz",
      vendorColor: "#FFD400",
      transmission: "Automatic",
      seats: 5,
      bags: 2,
      fuel: "Petrol",
      perDay: 620,
      tags: [{ tone: "savanna", l: "BEE L2" }],
      mileage: "Unlimited",
    },
    {
      id: "toyota-fortuner",
      name: "Toyota Fortuner",
      cat: "SUV",
      color: "#D32F2F",
      vendor: "Europcar",
      vendorColor: "#00833F",
      transmission: "Automatic",
      seats: 7,
      bags: 4,
      fuel: "Diesel",
      perDay: 1180,
      tags: [{ tone: "amber", l: "Above team avg" }],
      mileage: "Unlimited · 4×4",
    },
    {
      id: "merc-c200",
      name: "Mercedes C-Class",
      cat: "Executive",
      color: "#212121",
      vendor: "Sixt",
      vendorColor: "#FF6F00",
      transmission: "Automatic",
      seats: 5,
      bags: 3,
      fuel: "Petrol",
      perDay: 1840,
      tags: [{ tone: "rose", l: "Tier 3+ only" }],
      mileage: "Unlimited",
    },
  ];
  return (
    <>
      <div
        style={{
          padding: "12px 14px",
          marginBottom: 14,
          background: "var(--brand-tint)",
          border: "1px solid var(--brand-border)",
          borderRadius: 10,
          display: "flex",
          gap: 12,
          alignItems: "flex-start",
        }}
      >
        <Icon name="sparkle" size={13} color="var(--brand)" style={{ marginTop: 2, flexShrink: 0 }} />
        <div style={{ flex: 1, fontSize: 12.5, color: "var(--text-2)", lineHeight: 1.55 }}>
          <strong style={{ color: "var(--text-strong)" }}>Note:</strong> For {pax} people in Cape Town for {days} days, I usually
          recommend Bolt corporate over rental — saves R 800-1200 and removes parking + fuel admin. Want me to switch?
        </div>
        <button className="btn btn--secondary" style={{ fontSize: 11, padding: "4px 10px", flexShrink: 0 }}>
          Switch to Bolt
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {cars.map((c) => (
          <div
            key={c.id}
            style={{
              padding: 16,
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: 12,
              display: "grid",
              gridTemplateColumns: "140px minmax(0, 1.4fr) minmax(0, 1fr) auto",
              gap: 18,
              alignItems: "center",
            }}
          >
            <div
              style={{
                height: 80,
                background: "var(--surface-2)",
                borderRadius: 8,
                display: "grid",
                placeItems: "center",
                position: "relative",
              }}
            >
              <svg viewBox="0 0 100 50" style={{ width: "80%", height: "auto" }}>
                <path
                  d="M 10 35 Q 12 22 25 22 L 35 22 Q 40 12 55 12 L 70 12 Q 80 12 85 22 L 92 22 Q 95 22 95 28 L 95 35 Q 95 40 90 40 L 85 40 Q 85 45 80 45 Q 75 45 75 40 L 30 40 Q 30 45 25 45 Q 20 45 20 40 L 15 40 Q 10 40 10 35 Z"
                  fill={c.color}
                />
                <circle cx="25" cy="40" r="4" fill="#222" />
                <circle cx="80" cy="40" r="4" fill="#222" />
                <path d="M 38 22 L 42 14 L 70 14 L 75 22 Z" fill="#ccc" opacity="0.6" />
              </svg>
            </div>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <span style={{ fontSize: 14, fontWeight: 500, color: "var(--text-strong)" }}>{c.name}</span>
                <Chip>{c.cat}</Chip>
                <span style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>
                  or similar
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                <span
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 4,
                    background: c.vendorColor,
                    color: "#fff",
                    display: "grid",
                    placeItems: "center",
                    fontSize: 9,
                    fontWeight: 700,
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {c.vendor.slice(0, 2).toUpperCase()}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-2)" }}>{c.vendor}</span>
              </div>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 11, color: "var(--text-3)" }}>
                <span>
                  <Icon name="settings" size={10} /> {c.transmission}
                </span>
                <span>
                  <Icon name="users" size={10} /> {c.seats} seats
                </span>
                <span>
                  <Icon name="luggage" size={10} /> {c.bags} bags
                </span>
                <span>
                  <Icon name="bolt" size={10} /> {c.fuel}
                </span>
              </div>
              <div style={{ display: "flex", gap: 4, marginTop: 8, flexWrap: "wrap" }}>
                {c.tags.map((t, i) => (
                  <Chip key={i} tone={t.tone}>
                    {t.l}
                  </Chip>
                ))}
              </div>
            </div>
            <div style={{ fontSize: 11, color: "var(--text-3)" }}>
              <div style={{ marginBottom: 6 }}>
                <Icon name="pin" size={10} />{" "}
                <strong style={{ color: "var(--text-2)" }}>Pickup:</strong> OR Tambo · Domestic
              </div>
              <div style={{ marginBottom: 6 }}>
                <Icon name="pin" size={10} />{" "}
                <strong style={{ color: "var(--text-2)" }}>Dropoff:</strong> Same
              </div>
              <div>
                <Icon name="car" size={10} /> {c.mileage}
              </div>
              <div
                style={{
                  marginTop: 6,
                  fontSize: 10,
                  color: "var(--text-mute)",
                  fontFamily: "var(--font-mono)",
                }}
              >
                Insurance · Super CDW incl
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className="section-label">{days} days</div>
              <div
                className="mono tnum"
                style={{ fontSize: 22, fontWeight: 600, color: "var(--text-strong)", marginTop: 2 }}
              >
                <Rand amount={c.perDay * days} />
              </div>
              <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 2 }}>
                <Rand amount={c.perDay} />
                /day
              </div>
              <button className="btn btn--secondary" style={{ marginTop: 8, fontSize: 12, padding: "5px 14px" }}>
                Choose →
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
};

const TrainResults = ({ pax }: { pax: number }) => {
  const trains = [
    {
      op: "Gautrain",
      color: "#FFC400",
      out: { dep: "07:42", arr: "08:00", from: "Sandton", to: "OR Tambo", dur: "18m", stops: 0 },
      perSeat: 200,
      total: 200 * pax,
      tags: [
        { tone: "brand", l: "AI Pick" },
        { tone: "savanna", l: "No traffic" },
      ],
      note: `Pre-pay Gautrain Card · auto-tap-in for all ${pax} travellers`,
    },
    {
      op: "Shosholoza Meyl",
      color: "#0D47A1",
      out: { dep: "12:00", arr: "23:50", from: "JNB · Park", to: "CPT · Central", dur: "35h overnight", stops: 0 },
      perSeat: 750,
      total: 750 * pax,
      tags: [{ tone: "amber", l: "Long journey" }, { l: "Sleeper berth" }],
      note: "Includes sleeper compartment · meals separate",
    },
  ];
  return (
    <>
      <div
        style={{
          padding: "12px 14px",
          marginBottom: 14,
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          borderRadius: 10,
          display: "flex",
          gap: 12,
          alignItems: "flex-start",
        }}
      >
        <Icon name="info" size={13} color="var(--text-3)" style={{ marginTop: 2 }} />
        <div style={{ flex: 1, fontSize: 12, color: "var(--text-2)", lineHeight: 1.55 }}>
          Train options in South Africa: Gautrain (Joburg area only · airport transfer) and Shosholoza Meyl (long-distance overnight ·
          35h JNB → CPT, not viable for short trips).
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {trains.map((t) => (
          <div
            key={t.op}
            style={{
              padding: 16,
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: 12,
              display: "grid",
              gridTemplateColumns: "auto minmax(0, 1.5fr) minmax(0, 1.5fr) auto",
              gap: 18,
              alignItems: "center",
            }}
          >
            <div
              style={{
                width: 50,
                height: 50,
                borderRadius: 10,
                background: t.color,
                color: "var(--ink-950)",
                display: "grid",
                placeItems: "center",
              }}
            >
              <Icon name="bolt" size={22} />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 500, color: "var(--text-strong)", marginBottom: 4 }}>{t.op}</div>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 6 }}>
                {t.tags.map((tg, i) => (
                  <Chip key={i} tone={tg.tone}>
                    {tg.l}
                  </Chip>
                ))}
              </div>
              <div style={{ fontSize: 11, color: "var(--text-3)" }}>{t.note}</div>
            </div>
            <FlightLegBig leg={t.out} dayLabel="Out · today" />
            <div style={{ textAlign: "right" }}>
              <div className="section-label">{pax} pax · return</div>
              <div
                className="mono tnum"
                style={{ fontSize: 22, fontWeight: 600, color: "var(--text-strong)", marginTop: 2 }}
              >
                <Rand amount={t.total} />
              </div>
              <div style={{ fontSize: 11, color: "var(--text-3)", marginTop: 2 }}>
                <Rand amount={t.perSeat} /> per seat
              </div>
              <button className="btn btn--secondary" style={{ marginTop: 8, fontSize: 12, padding: "5px 14px" }}>
                Choose →
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
};

/* ============================================================ */
/* Cart                                                          */
/* ============================================================ */

const CartItem = ({
  icon,
  iconColor,
  title,
  sub,
  extra,
  amount,
  selected,
}: {
  icon: string;
  iconColor: string;
  title: string;
  sub: string;
  extra: string;
  amount: number;
  selected?: boolean;
}) => (
  <div
    style={{
      padding: 10,
      marginBottom: 8,
      background: selected ? "var(--brand-tint)" : "var(--surface-2)",
      border: `1px solid ${selected ? "var(--brand-border)" : "var(--border)"}`,
      borderRadius: 8,
      display: "grid",
      gridTemplateColumns: "auto minmax(0, 1fr) auto",
      gap: 10,
      alignItems: "center",
    }}
  >
    <div
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        background: iconColor,
        color: "#fff",
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
      }}
    >
      <Icon name={icon} size={12} />
    </div>
    <div style={{ minWidth: 0 }}>
      <div
        style={{
          fontSize: 12,
          fontWeight: 500,
          color: "var(--text-strong)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {title}
      </div>
      <div
        style={{
          fontSize: 10,
          color: "var(--text-3)",
          marginTop: 1,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {sub}
      </div>
      <div
        style={{
          fontSize: 10,
          color: "var(--text-mute)",
          marginTop: 1,
          fontFamily: "var(--font-mono)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {extra}
      </div>
    </div>
    <div
      className="mono tnum"
      style={{
        fontSize: 13,
        fontWeight: 600,
        color: selected ? "var(--text-strong)" : "var(--text-mute)",
        flexShrink: 0,
      }}
    >
      {selected ? <Rand amount={amount} /> : "+ Add"}
    </div>
  </div>
);

/* ============================================================ */
/* Live inventory → row shape                                     */
/* ============================================================ */

const AIRLINE_BRAND: Record<string, { code: string; color: string }> = {
  FlySafair: { code: "FA", color: "#1E4F9E" },
  Mango: { code: "MJ", color: "#F47820" },
  SAA: { code: "SA", color: "#0067B8" },
  Airlink: { code: "4Z", color: "#1B5E20" },
  LIFT: { code: "LT", color: "#0A0C0E" },
  BA: { code: "BA", color: "#075aaa" },
};

const inventoryToFlightRow = (f: any, idx: number, dayOut: string, dayRet: string) => {
  const brand = AIRLINE_BRAND[f.carrier] ?? { code: f.carrier.slice(0, 2).toUpperCase(), color: "#475569" };
  const arr = f.arrTime ?? "—";
  const durMin = f.durationMinutes ?? 130;
  const durH = Math.floor(durMin / 60);
  const durM = durMin % 60;
  const total = f.totalForPaxZar ?? 0;
  const per = f.totalForPaxZar && f.paxCount ? Math.round(f.totalForPaxZar / f.paxCount) : Math.round(total / 5);
  return {
    code: f.flightCode,
    airlineCode: brand.code,
    airline: f.carrier,
    airlineColor: brand.color,
    codes: f.flightCode,
    bee: f.bbeeLevel ?? 0,
    aiPick: idx === 0,
    out: {
      dep: f.depTime ?? "—",
      arr,
      from: f.from ?? "JNB",
      to: f.to ?? "CPT",
      dur: `${durH}h ${durM}m`,
      stops: 0,
    },
    outDayLabel: dayOut,
    ret: {
      dep: f.retDepTime ?? f.depTime ?? "—",
      arr: f.retArrTime ?? f.arrTime ?? "—",
      from: f.to ?? "CPT",
      to: f.from ?? "JNB",
      dur: `${durH}h ${durM}m`,
      stops: 0,
    },
    retDayLabel: dayRet,
    onTime: f.onTimePct ?? 90,
    bag: "1× 20kg",
    co2: f.co2Kg ?? 78,
    perSeat: per,
    total,
    aircraft: f.aircraft ?? "Boeing 737-800",
    config: "3-3 economy",
    lounge: f.lounge ?? "—",
    loungeNote: f.lounge ? "available" : "",
    cancel: "Flexible",
    cancelFee: "R 220 admin",
    fares: [
      {
        name: "Lite",
        price: Math.round(per * 0.92),
        features: [
          { l: "Carry-on", ok: true },
          { l: "Checked bag", ok: false },
          { l: "Seat select", ok: false },
        ],
      },
      {
        name: "Standard",
        price: per,
        recommended: true,
        features: [
          { l: "Carry-on", ok: true },
          { l: "1× 20kg", ok: true },
          { l: "Seat select", ok: true },
          { l: "Changes (fee)", ok: true },
        ],
      },
      {
        name: "Flexi",
        price: Math.round(per * 1.16),
        features: [
          { l: "Carry-on", ok: true },
          { l: "2× 23kg", ok: true },
          { l: "Free seats", ok: true },
          { l: "Free changes", ok: true },
        ],
      },
    ],
  };
};

const inventoryToHotelRow = (h: any, idx: number) => ({
  id: `hotel-${idx}`,
  raw: h,
  n: h.name,
  area: h.area,
  distance: h.distanceToOfficeKm ? `${h.distanceToOfficeKm}km` : "350m",
  stars: Math.floor(h.rating ?? 4),
  rating: h.rating ?? 8.6,
  ratingLabel: h.rating >= 9 ? "Outstanding" : h.rating >= 8.5 ? "Excellent" : "Very good",
  reviews: h.reviewsCount ?? 1200 + idx * 300,
  rooms: h.rooms ?? 1,
  nights: h.nights ?? 2,
  perNight: h.totalForStayZar && h.rooms && h.nights ? Math.round(h.totalForStayZar / h.rooms / h.nights) : 2680,
  total: h.totalForStayZar ?? 0,
  aiPick: idx === 0,
  amenities: [
    { l: "Free wifi", icon: "globe" },
    { l: "Breakfast", icon: "coffee" },
    { l: "Backup power", icon: "bolt" },
    { l: "Gym", icon: "target" },
    { l: "Shuttle", icon: "car" },
  ],
  tags: [
    idx === 0 ? { tone: "brand", l: "AI Pick" } : null,
    h.withinPolicy ? { tone: "savanna", l: "Under cap" } : { tone: "rose", l: "Over cap" },
    h.bbeeLevel ? { tone: "savanna", l: `BEE L${h.bbeeLevel}` } : null,
    h.eskomBackup ? { l: "Eskom-proof" } : null,
  ].filter(Boolean),
});

/* ============================================================ */
/* MAIN — BookingSearchView                                       */
/* ============================================================ */

export const BookingSearchView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [tab, setTab] = useState<"flights" | "hotel" | "car" | "train" | "ground" | "bundle">("flights");
  const [sortMode, setSortMode] = useState("ai");
  const [expandedFlight, setExpandedFlight] = useState<string | null>(null);
  const [expandedHotel, setExpandedHotel] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [liveFlights, setLiveFlights] = useState<any[]>([]);
  const [liveHotels, setLiveHotels] = useState<any[]>([]);
  const [loadingInv, setLoadingInv] = useState(false);

  const firstFlight = trip.bookings?.find((b: any) => b.kind === "flight");
  const firstHotel = trip.bookings?.find((b: any) => b.kind === "hotel");
  const fromIata = cityCode(trip.origin) || "JNB";
  const from = (firstFlight?.metadata?.from ?? fromIata) as string;
  const to = (firstFlight?.metadata?.to ?? cityCode(trip.destination)) as string;
  const pax = trip.travellerIds?.length ?? 1;
  const cityForHotel = cityCode(trip.destination);
  const days = useMemo(() => {
    if (!trip.startDate || !trip.endDate) return 3;
    const ms = new Date(trip.endDate).getTime() - new Date(trip.startDate).getTime();
    return Math.max(1, Math.round(ms / (1000 * 60 * 60 * 24)));
  }, [trip.startDate, trip.endDate]);

  useEffect(() => {
    let dead = false;
    setLoadingInv(true);
    Promise.all([
      fetch(`/api/inventory/flights?from=${from}&to=${to}&pax=${pax}&cabin=eco`).then((r) => r.json()).catch(() => null),
      fetch(`/api/inventory/hotels?city=${cityForHotel}&nights=2&rooms=${Math.max(1, Math.ceil(pax / 2))}`).then((r) => r.json()).catch(() => null),
    ])
      .then(([f, h]) => {
        if (dead) return;
        setLiveFlights(f?.fares ?? []);
        setLiveHotels(h?.hotels ?? []);
      })
      .finally(() => !dead && setLoadingInv(false));
    return () => {
      dead = true;
    };
  }, [from, to, pax, cityForHotel]);

  const dayOut = trip.startDate
    ? new Date(trip.startDate).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
    : "outbound";
  const dayRet = trip.endDate
    ? new Date(trip.endDate).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
    : "return";

  const flights = useMemo(
    () => liveFlights.map((f, i) => inventoryToFlightRow(f, i, dayOut, dayRet)),
    [liveFlights, dayOut, dayRet]
  );
  const hotels = useMemo(() => liveHotels.map(inventoryToHotelRow), [liveHotels]);

  const selectFlight = async (flightRow: any) => {
    if (replacing) return;
    setReplacing(true);
    try {
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "flight",
          booking: {
            vendor: flightRow.airline,
            reference: flightRow.code,
            amountZar: flightRow.total,
            vatZar: Math.round(flightRow.total * 0.13),
            metadata: {
              from: flightRow.out.from,
              to: flightRow.out.to,
              depTime: flightRow.out.dep,
              class: "eco",
              bee: flightRow.bee,
            },
          },
        }),
      });
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
    } finally {
      setReplacing(false);
    }
  };

  const selectHotel = async (hotelRow: any) => {
    if (replacing) return;
    setReplacing(true);
    try {
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "hotel",
          booking: {
            vendor: hotelRow.n,
            amountZar: hotelRow.total,
            vatZar: Math.round(hotelRow.total * 0.13),
            metadata: {
              area: hotelRow.area,
              nights: hotelRow.nights,
              rooms: hotelRow.rooms,
              rating: hotelRow.rating,
            },
          },
        }),
      });
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
    } finally {
      setReplacing(false);
    }
  };

  const selectedFlightRef = firstFlight?.reference;
  const selectedHotelName = firstHotel?.vendor;

  const cartTotal = (trip.bookings ?? []).reduce((s: number, b: any) => s + (b.amountZar ?? 0), 0);
  const cartVat = Math.round(cartTotal * 0.13);
  const corpDiscount = Math.round(cartTotal * 0.058);
  const grandTotal = cartTotal + cartVat - corpDiscount;
  const approvedCap = trip.approvedCapZar ?? cartTotal;
  const overApproved = cartTotal > approvedCap * 1.05;

  const flightInCart = trip.bookings?.find((b: any) => b.kind === "flight");
  const hotelInCart = trip.bookings?.find((b: any) => b.kind === "hotel");
  const groundInCart = trip.bookings?.find((b: any) => b.kind === "ground");

  const confirmCartOp = operations.find((o) => o.key === "confirm-cart");
  const reSearchOp = operations.find((o) => o.key === "re-search");

  return (
    <div style={{ display: "flex", flexDirection: "column", background: "var(--bg)", borderRadius: 12, border: "1px solid var(--border)", overflow: "hidden" }}>
      <div className="sim-strip"><SimulatedBadge/> Fares, schedules and availability are simulated example data.</div>
      <SearchBar trip={trip} from={from} to={to} />
      <SortBar sortMode={sortMode} setSortMode={setSortMode} resultCount={tab === "flights" ? flights.length : tab === "hotel" ? hotels.length : 4} />

      <div
        style={{
          padding: "8px 16px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg)",
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        {(
          [
            { id: "flights", l: "Flights", n: flights.length, icon: "plane2", price: flights[0]?.total ?? 12420 },
            { id: "hotel", l: "Hotels", n: hotels.length, icon: "hotel", price: hotels[0]?.total ?? 16080 },
            { id: "car", l: "Car rental", n: 4, icon: "car", price: 1440 },
            { id: "train", l: "Train", n: 2, icon: "bolt", price: 200 * pax },
            { id: "ground", l: "Bolt / Uber", n: 8, icon: "car", price: 1360 },
            { id: "bundle", l: "Bundle deal", n: 3, icon: "layers", price: grandTotal, badge: "save R 2 000" },
          ] as any[]
        ).map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            style={{
              padding: "8px 12px",
              background: tab === t.id ? "var(--surface)" : "transparent",
              border: `1px solid ${tab === t.id ? "var(--border-strong)" : "transparent"}`,
              borderRadius: 8,
              cursor: "pointer",
              fontFamily: "inherit",
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Icon name={t.icon} size={13} color={tab === t.id ? "var(--brand)" : "var(--text-3)"} />
            <div style={{ textAlign: "left" }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: tab === t.id ? 600 : 500,
                  color: tab === t.id ? "var(--text-strong)" : "var(--text-2)",
                }}
              >
                {t.l}
                {t.badge && (
                  <span style={{ marginLeft: 6 }}>
                    <Chip tone="brand">{t.badge}</Chip>
                  </span>
                )}
              </div>
              <div
                style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", marginTop: 1 }}
              >
                from <Rand amount={t.price} /> · {t.n} opts
              </div>
            </div>
          </button>
        ))}
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "220px minmax(0, 1fr) 300px",
          minHeight: 720,
        }}
      >
        {/* Filter rail */}
        <aside
          style={{
            borderRight: "1px solid var(--border)",
            background: "var(--surface)",
            padding: "16px 14px",
            overflowY: "auto",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-strong)", flex: 1 }}>Filters</span>
            <button
              className="btn btn--ghost"
              style={{ fontSize: 10, padding: "2px 6px", color: "var(--text-3)" }}
            >
              Reset
            </button>
          </div>

          <FilterSection title="Stops" count={String(flights.length)}>
            <FilterCheckbox label="Direct only" count={String(flights.length)} checked sub="recommended" />
            <FilterCheckbox label="1 stop" count="0" />
            <FilterCheckbox label="2+ stops" count="0" />
          </FilterSection>

          <FilterSection title="Departure time">
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
              {[
                { l: "Early", t: "00–06", n: 1 },
                { l: "Morning", t: "06–12", n: Math.max(1, flights.length - 1), sel: true },
                { l: "Afternoon", t: "12–18", n: 1 },
                { l: "Evening", t: "18–24", n: 1 },
              ].map((s) => (
                <button
                  key={s.l}
                  style={{
                    padding: "6px 8px",
                    textAlign: "left",
                    background: s.sel ? "var(--brand-tint)" : "var(--surface-2)",
                    border: `1px solid ${s.sel ? "var(--brand-border)" : "var(--border)"}`,
                    borderRadius: 6,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  <div style={{ fontSize: 11, color: "var(--text-strong)", fontWeight: 500 }}>{s.l}</div>
                  <div
                    style={{
                      fontSize: 9,
                      color: "var(--text-3)",
                      fontFamily: "var(--font-mono)",
                      marginTop: 2,
                    }}
                  >
                    {s.t} · {s.n}
                  </div>
                </button>
              ))}
            </div>
          </FilterSection>

          <FilterSection title="Airlines" count={String(new Set(flights.map((f) => f.airline)).size)}>
            {Array.from(new Set(flights.map((f) => f.airline))).map((a) => (
              <FilterCheckbox
                key={a}
                label={a as string}
                checked
                sub={
                  AIRLINE_BRAND[a as string] ? "BEE-rated carrier" : undefined
                }
                count={String(flights.filter((f) => f.airline === a).length)}
              />
            ))}
          </FilterSection>

          <FilterSection title="Price · per seat" defaultOpen>
            <div style={{ padding: "4px 0" }}>
              <div
                style={{
                  height: 4,
                  background: "var(--surface-2)",
                  borderRadius: 2,
                  position: "relative",
                  margin: "6px 0",
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    left: "10%",
                    right: "30%",
                    top: 0,
                    bottom: 0,
                    background: "var(--brand)",
                    borderRadius: 2,
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: "10%",
                    top: -4,
                    width: 12,
                    height: 12,
                    borderRadius: "50%",
                    background: "var(--bg)",
                    border: "2px solid var(--brand)",
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: "70%",
                    top: -4,
                    width: 12,
                    height: 12,
                    borderRadius: "50%",
                    background: "var(--bg)",
                    border: "2px solid var(--brand)",
                  }}
                />
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: 10,
                  color: "var(--text-3)",
                  fontFamily: "var(--font-mono)",
                  marginTop: 8,
                }}
              >
                <span>R 920</span>
                <span>R 3 480</span>
              </div>
            </div>
          </FilterSection>

          <FilterSection title="Policy compliance" defaultOpen>
            <FilterCheckbox label="Within policy only" checked count={String(flights.length)} sub="0 hidden" />
            <FilterCheckbox label="BEE Level 1-2 only" count={String(flights.filter((f) => f.bee && f.bee <= 2).length)} sub="org preference" />
          </FilterSection>

          <FilterSection title="Refundability" defaultOpen={false}>
            <FilterCheckbox label="Fully refundable" count="6" />
            <FilterCheckbox label="Free changes" count="11" />
          </FilterSection>
        </aside>

        {/* Center · results */}
        <div style={{ overflowY: "auto", padding: "16px 20px", background: "var(--bg)" }}>
          {tab === "flights" && <DatePriceStrip startDate={trip.startDate} />}

          {tab === "flights" && (
            <div
              style={{
                padding: "14px 16px",
                marginBottom: 14,
                background: "var(--brand-tint)",
                border: "1px solid var(--brand-border)",
                borderRadius: 10,
                display: "flex",
                gap: 12,
                alignItems: "flex-start",
              }}
            >
              <Icon name="sparkle" size={14} color="var(--brand)" style={{ marginTop: 2, flexShrink: 0 }} />
              <div style={{ flex: 1, fontSize: 12.5, color: "var(--text-2)", lineHeight: 1.55, minWidth: 0 }}>
                <strong style={{ color: "var(--text-strong)" }}>
                  Safiri picks {flights[0]?.airline ?? "FlySafair"} {flights[0]?.codes ?? ""}
                </strong>{" "}
                — best value for {pax} pax, BEE L{flights[0]?.bee ?? 1} carrier, all seats together, within approved
                budget.
              </div>
              <button className="btn btn--ghost" style={{ fontSize: 11, flexShrink: 0 }}>
                Why?
              </button>
            </div>
          )}

          {loadingInv && (
            <div style={{ padding: 14, color: "var(--text-3)", display: "flex", alignItems: "center", gap: 8 }}>
              <RunDot /> Loading inventory…
            </div>
          )}

          {!loadingInv && tab === "flights" && flights.length === 0 && (
            <div style={{ padding: 24, color: "var(--text-3)", fontSize: 12, textAlign: "center" }}>
              No flights match for {from} → {to}.
            </div>
          )}

          {!loadingInv &&
            tab === "flights" &&
            flights.map((f) => (
              <FlightRow
                key={f.code}
                flight={f}
                expanded={expandedFlight === f.code}
                onToggle={() => setExpandedFlight(expandedFlight === f.code ? null : f.code)}
                onSelect={() => selectFlight(f)}
                selected={selectedFlightRef === f.code}
                pax={pax}
              />
            ))}

          {!loadingInv && tab === "hotel" && hotels.length === 0 && (
            <div style={{ padding: 24, color: "var(--text-3)", fontSize: 12, textAlign: "center" }}>
              No hotels found in {cityForHotel}.
            </div>
          )}

          {!loadingInv &&
            tab === "hotel" &&
            hotels.map((h) => {
              const isExpanded = expandedHotel === h.id;
              return isExpanded ? (
                <HotelDetail
                  key={h.id}
                  hotel={h}
                  onClose={() => setExpandedHotel(null)}
                  onBook={() => selectHotel(h)}
                />
              ) : (
                <HotelRow
                  key={h.id}
                  hotel={h}
                  selected={selectedHotelName === h.n}
                  expanded={false}
                  onToggle={() => setExpandedHotel(h.id)}
                  onSelect={() => selectHotel(h)}
                />
              );
            })}

          {tab === "car" && <CarRentalResults pax={pax} days={days} />}
          {tab === "train" && <TrainResults pax={pax} />}
          {tab === "ground" && (
            <div className="card" style={{ padding: 24, textAlign: "center", color: "var(--text-3)" }}>
              Bolt Corporate · pre-selected for this trip (R 1 360).
            </div>
          )}
          {tab === "bundle" && (
            <div className="card" style={{ padding: 24, textAlign: "center", color: "var(--text-3)" }}>
              Bundle pricing saves R 2 000 when you book flight + hotel + ground together.
            </div>
          )}
        </div>

        {/* Sticky cart */}
        <aside
          style={{
            borderLeft: "1px solid var(--border)",
            background: "var(--surface)",
            padding: "16px 16px",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 14,
          }}
        >
          <div>
            <div className="section-label" style={{ marginBottom: 8 }}>
              Your cart · {pax} travellers
            </div>
            {flightInCart ? (
              <CartItem
                icon="plane2"
                iconColor="#1E4F9E"
                title={flightInCart.vendor}
                sub={`${flightInCart.metadata?.from ?? from} ⇄ ${flightInCart.metadata?.to ?? to} · ${pax} pax`}
                extra={flightInCart.reference ?? "direct"}
                amount={flightInCart.amountZar}
                selected
              />
            ) : (
              <CartItem icon="plane2" iconColor="#1E4F9E" title="Choose a flight" sub="—" extra="—" amount={0} />
            )}
            {hotelInCart ? (
              <CartItem
                icon="hotel"
                iconColor="var(--brand-600)"
                title={hotelInCart.vendor}
                sub={`${hotelInCart.metadata?.rooms ?? 1} room${(hotelInCart.metadata?.rooms ?? 1) > 1 ? "s" : ""} × ${hotelInCart.metadata?.nights ?? 2} nights`}
                extra={hotelInCart.metadata?.area ?? trip.destination ?? "—"}
                amount={hotelInCart.amountZar}
                selected
              />
            ) : (
              <CartItem icon="hotel" iconColor="var(--brand-600)" title="Choose a hotel" sub="—" extra="—" amount={0} />
            )}
            {groundInCart && (
              <CartItem
                icon="car"
                iconColor="var(--savanna-600)"
                title={groundInCart.vendor}
                sub="Airport transfers"
                extra="Auto-billed"
                amount={groundInCart.amountZar}
                selected
              />
            )}
          </div>

          <div style={{ padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}>
              <span style={{ color: "var(--text-3)" }}>Subtotal</span>
              <span className="mono tnum" style={{ color: "var(--text-2)" }}>
                <Rand amount={cartTotal} />
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}>
              <span style={{ color: "var(--text-3)" }}>VAT 15% (recoverable)</span>
              <span className="mono tnum" style={{ color: "var(--savanna)" }}>
                + <Rand amount={cartVat} />
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 10 }}>
              <span style={{ color: "var(--text-3)" }}>Corporate discount</span>
              <span className="mono tnum" style={{ color: "var(--savanna)" }}>
                − <Rand amount={corpDiscount} />
              </span>
            </div>
            <div
              style={{
                borderTop: "1px solid var(--border)",
                paddingTop: 10,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-strong)" }}>Total</span>
              <span
                className="mono tnum"
                style={{ fontSize: 22, fontWeight: 600, color: "var(--text-strong)" }}
              >
                <Rand amount={grandTotal} />
              </span>
            </div>
          </div>

          <div style={{ padding: 12, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 6 }}>
              <span style={{ color: "var(--text-3)" }}>Approved cap</span>
              <span className="mono tnum" style={{ color: "var(--text-2)" }}>
                <Rand amount={approvedCap} />
              </span>
            </div>
            <div
              style={{
                height: 5,
                background: "var(--bg)",
                borderRadius: 3,
                overflow: "hidden",
                marginBottom: 6,
                position: "relative",
              }}
            >
              <div
                style={{
                  width: `${Math.min(100, (cartTotal / Math.max(approvedCap, cartTotal)) * 100)}%`,
                  height: "100%",
                  background: overApproved ? "var(--rose)" : "var(--brand)",
                }}
              />
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 10,
                color: "var(--text-3)",
                fontFamily: "var(--font-mono)",
              }}
            >
              <span>Cart total</span>
              <span style={{ color: overApproved ? "var(--rose)" : "var(--brand)" }}>
                <Rand amount={cartTotal} />
              </span>
            </div>
          </div>

          <div className="card" style={{ padding: 12 }}>
            <div className="section-label" style={{ marginBottom: 8 }}>
              Compliance preview
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 11 }}>
              <Comp ok l="Approval route recorded for this request" />
              <Comp ok={!overApproved} warn={overApproved} l={overApproved ? "Over cap · re-approval required" : "Within budget cap"} />
              <Comp ok l="BEE preference satisfied" />
              <Comp ok l={`VAT R\u00A0${formatZarNumber(cartVat)} recoverable`} />
              <Comp warn={overApproved} ok={!overApproved} l={overApproved ? "Price increase may require another review" : "Continue with the recorded approval route"} />
            </div>
          </div>

          <div
            style={{
              position: "sticky",
              bottom: 0,
              marginTop: "auto",
              display: "flex",
              flexDirection: "column",
              gap: 6,
            }}
          >
            {confirmCartOp && (
              <button
                data-testid={`op-${confirmCartOp.key}`}
                disabled={pending || replacing || !flightInCart || !hotelInCart}
                className="btn btn--primary"
                onClick={() => onAdvance(confirmCartOp.key)}
                style={{ width: "100%", justifyContent: "center", fontSize: 13, padding: "10px 14px", fontWeight: 600 }}
              >
                Confirm itinerary · <Rand amount={grandTotal} />
              </button>
            )}
            {reSearchOp && (
              <button
                data-testid={`op-${reSearchOp.key}`}
                disabled={pending}
                className="btn btn--secondary"
                onClick={() => onAdvance(reSearchOp.key)}
                style={{ width: "100%", justifyContent: "center", fontSize: 11 }}
              >
                <Icon name="refresh" size={11} /> Let AI re-optimise
              </button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};

/* ============================================================ */
/* ConfirmationHeroView                                          */
/* ============================================================ */

export const ConfirmationHeroView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const finishOp = operations.find((o) => o.key === "finish") ?? operations[0];

  const fmt = (iso?: string) =>
    iso
      ? new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
      : "—";

  const cards = useMemo(() => {
    const arr: any[] = [];
    const flights = (trip.bookings ?? []).filter((b: any) => b.kind === "flight");
    const hotels = (trip.bookings ?? []).filter((b: any) => b.kind === "hotel");
    const grounds = (trip.bookings ?? []).filter((b: any) => b.kind === "ground");

    flights.forEach((f: any, i: number) => {
      arr.push({
        i: "plane2",
        c: "#1E4F9E",
        l: i === 0 ? `Outbound · ${fmt(trip.startDate)}` : `Return · ${fmt(trip.endDate)}`,
        v: `${f.vendor} ${f.reference ?? ""}`,
        code: f.reference ?? "—",
        price: f.amountZar,
      });
    });
    hotels.forEach((h: any) => {
      arr.push({
        i: "hotel",
        c: "var(--brand-600)",
        l: "Lodging",
        v: `${h.vendor} · ${h.metadata?.rooms ?? 1} rms × ${h.metadata?.nights ?? 2} nts`,
        code: `RAD-${1000 + Math.floor(Math.random() * 1000)}`,
        price: h.amountZar,
      });
    });
    grounds.forEach((g: any) => {
      arr.push({
        i: "car",
        c: "var(--savanna-600)",
        l: "Ground",
        v: `${g.vendor} · ${g.metadata?.transfers ?? 2} transfers`,
        code: "BOLT-corp",
        price: g.amountZar,
      });
    });
    // Pad to at least 6 cards with quiet placeholders.
    while (arr.length < 6) {
      arr.push({
        i: arr.length === 4 ? "coffee" : "bookmark",
        c: arr.length === 4 ? "#5D4037" : "var(--text-3)",
        l: arr.length === 4 ? "Dinner reservation" : "Insurance",
        v: arr.length === 4 ? "Care-02 to suggest" : "Skipped",
        code: "—",
        price: 0,
      });
    }
    return arr.slice(0, 6);
  }, [trip]);

  const team = (trip.travellerIds ?? []).map((id: string, i: number) => ({
    n: id,
    role: i === 0 ? "Organiser" : "Traveller",
    seat: `${14 + Math.floor(i / 2)}${i % 2 === 0 ? "F" : "C"}`,
    room: `${612 + Math.floor(i / 2) * 2}`,
  }));

  const charged = trip.paymentRecord?.chargedZar ?? trip.totalZar;
  const vat = Math.round(charged * 0.13);

  return (
    <div style={{ display: "flex", flexDirection: "column", borderRadius: 12, overflow: "hidden", border: "1px solid var(--border)" }}>
      {/* Hero */}
      <div
        style={{
          height: 340,
          position: "relative",
          background: "linear-gradient(180deg, oklch(0.35 0.06 220) 0%, oklch(0.25 0.04 220) 100%)",
          overflow: "hidden",
        }}
      >
        <svg viewBox="0 0 1400 340" style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
          <defs>
            <linearGradient id="cpt-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="oklch(0.6 0.1 70)" />
              <stop offset="50%" stopColor="oklch(0.45 0.08 30)" />
              <stop offset="100%" stopColor="oklch(0.3 0.05 280)" />
            </linearGradient>
            <linearGradient id="mountain" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="oklch(0.35 0.03 220)" />
              <stop offset="100%" stopColor="oklch(0.18 0.02 220)" />
            </linearGradient>
            <linearGradient id="cityline" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="oklch(0.25 0.02 240)" />
              <stop offset="100%" stopColor="oklch(0.12 0.02 240)" />
            </linearGradient>
          </defs>
          <rect width="1400" height="340" fill="url(#cpt-sky)" opacity="0.7" />
          <path
            d="M 0 220 L 200 180 L 400 120 L 700 120 L 900 130 L 1100 160 L 1400 200 L 1400 340 L 0 340 Z"
            fill="url(#mountain)"
          />
          <g fill="url(#cityline)">
            {[
              [200, 220, 40, 120], [250, 240, 30, 100], [290, 200, 50, 140], [350, 230, 35, 110],
              [400, 210, 45, 130], [460, 240, 30, 100], [500, 220, 55, 120], [570, 250, 35, 90],
              [620, 200, 45, 140], [680, 230, 40, 110], [730, 210, 50, 130], [800, 240, 30, 100],
              [850, 220, 40, 120], [910, 200, 55, 140], [980, 230, 30, 110], [1020, 240, 35, 100],
              [1070, 220, 45, 120], [1130, 200, 40, 140], [1190, 230, 50, 110], [1260, 240, 35, 100],
            ].map(([x, y, w, h], i) => (
              <rect key={i} x={x} y={y} width={w} height={h} />
            ))}
          </g>
          <g fill="oklch(0.85 0.1 70)" opacity="0.7">
            {Array.from({ length: 80 }).map((_, i) => (
              <rect key={i} x={210 + ((i * 13) % 1080)} y={220 + ((i * 7) % 100)} width="2" height="2" />
            ))}
          </g>
        </svg>

        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            alignItems: "center",
            color: "#fff",
            textAlign: "center",
            padding: "0 24px",
          }}
        >
          <Chip tone="brand" dot style={{ marginBottom: 16 }}>
            Approved · all bookings confirmed
          </Chip>
          <h1
            className="serif"
            style={{
              margin: 0,
              fontSize: "clamp(28px, 4vw, 48px)",
              fontWeight: 400,
              letterSpacing: "-0.025em",
              lineHeight: 1.05,
              color: "#fff",
              textShadow: "0 2px 24px rgba(0,0,0,0.5)",
            }}
          >
            Your team is going to {trip.destination}.
          </h1>
          <p style={{ maxWidth: 600, fontSize: 13, lineHeight: 1.6, marginTop: 12, color: "rgba(255,255,255,0.85)" }}>
            {team.length || trip.travellerIds?.length || 1} itinerar{team.length === 1 ? "y" : "ies"} dispatched ·
            ground transfers scheduled · Care-02 watching the trip · expense reconciliation auto-armed for after return.
          </p>
        </div>
      </div>

      <div style={{ padding: "0 24px 24px", marginTop: -56, position: "relative", zIndex: 1, background: "var(--bg)" }}>
        {/* Big trip summary */}
        <div className="card card-shadow" style={{ padding: 24, marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, marginBottom: 18, flexWrap: "wrap" }}>
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: 12,
                background: "var(--savanna-tint)",
                color: "var(--savanna)",
                display: "grid",
                placeItems: "center",
              }}
            >
              <Icon name="check" size={22} />
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div className="section-label" style={{ marginBottom: 2 }}>
                Trip · {trip.id} · all confirmed
              </div>
              <h2
                className="serif"
                style={{
                  margin: 0,
                  fontSize: 22,
                  fontWeight: 400,
                  color: "var(--text-strong)",
                  letterSpacing: "-0.01em",
                }}
              >
                {trip.destination} · {(trip.bookings ?? []).length} bookings settled
              </h2>
              <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 4 }}>
                {fmt(trip.startDate)} → {fmt(trip.endDate)} · {trip.travellerIds?.length ?? 1} travellers
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div className="section-label">Charged</div>
              <div
                className="mono tnum"
                style={{ fontSize: 26, fontWeight: 500, color: "var(--text-strong)" }}
              >
                <Rand amount={charged} />
              </div>
              <div style={{ fontSize: 11, color: "var(--savanna)", marginTop: 2 }}>
                <Rand amount={vat} /> VAT recoverable
              </div>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
            {cards.map((c, i) => (
              <div
                key={i}
                style={{
                  padding: 12,
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  borderRadius: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <div
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 5,
                      background: c.c,
                      color: "#fff",
                      display: "grid",
                      placeItems: "center",
                    }}
                  >
                    <Icon name={c.i} size={11} />
                  </div>
                  <span
                    className="section-label"
                    style={{
                      flex: 1,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {c.l}
                  </span>
                </div>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 500,
                    color: "var(--text-strong)",
                    marginBottom: 4,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {c.v}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <span className="mono" style={{ fontSize: 10, color: "var(--text-mute)" }}>
                    {c.code}
                  </span>
                  <span className="mono tnum" style={{ fontSize: 12, color: "var(--text-2)" }}>
                    {c.price === 0 ? "—" : <Rand amount={c.price} />}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Team distribution */}
        <div className="card" style={{ padding: 18, marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
            <Icon name="users" size={14} color="var(--brand)" />
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--text-strong)" }}>
              Distributed to your team · {team.length} traveller{team.length === 1 ? "" : "s"}
            </span>
            <Chip tone="savanna" dot>
              All received
            </Chip>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
            {team.length === 0 && (
              <div style={{ fontSize: 12, color: "var(--text-3)", padding: 8 }}>No travellers on this trip.</div>
            )}
            {team.map((p: any) => (
              <div
                key={p.n}
                style={{
                  padding: 10,
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Avatar name={p.n} size={28} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      color: "var(--text-strong)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {p.n}
                  </div>
                  <div style={{ fontSize: 10, color: "var(--text-3)" }}>{p.role}</div>
                </div>
                <div
                  style={{
                    textAlign: "right",
                    fontSize: 10,
                    color: "var(--text-3)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  <div>Seat {p.seat}</div>
                  <div>Rm {p.room}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Action bar */}
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <button className="btn btn--secondary">
            <Icon name="download" size={12} /> Itinerary pack (PDF)
          </button>
          <button className="btn btn--secondary">
            <Icon name="calendar" size={12} /> Add to calendars
          </button>
          <button className="btn btn--secondary">
            <Icon name="share" size={12} /> Share with manager
          </button>
          <div style={{ flex: 1 }} />
          {finishOp && (
            <button
              data-testid={`op-${finishOp.key}`}
              className="btn btn--primary"
              disabled={pending}
              onClick={() => onAdvance(finishOp.key)}
            >
              <Icon name="check" size={12} /> {finishOp.label}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

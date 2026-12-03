// @ts-nocheck
"use client";

import { useState } from "react";
import { Avatar, Chip, Icon, RunDot } from "./atoms";
import { OutputCard } from "./step-output";

export const STEP_STATES = {
  pending:        { color: "var(--text-mute)",  label: "Queued",   icon: "clock" },
  running:        { color: "var(--brand)",      label: "Working",  icon: "sparkle" },
  "needs-input":  { color: "var(--rose)",       label: "Needs you",icon: "alert" },
  done:           { color: "var(--savanna)",    label: "Done",     icon: "check" },
  blocked:        { color: "var(--rose)",       label: "Blocked",  icon: "x" },
};

const StepMessage = ({ step, idx, active, onClick }) => {
  const s = STEP_STATES[step.state] || STEP_STATES.pending;
  return (
    <div
      onClick={onClick}
      data-testid={`step-${idx}`}
      style={{
        display: "flex", gap: 14,
        padding: "14px 16px",
        cursor: "pointer",
        background: active ? "var(--surface-2)" : "transparent",
        borderLeft: `2px solid ${active ? s.color : "transparent"}`,
        transition: "background 120ms",
      }}
    >
      <div style={{display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0}}>
        <div style={{
          width: 24, height: 24, borderRadius: 8,
          background: step.state === "done" ? "var(--savanna-tint)" :
                      step.state === "running" ? "var(--brand-tint)" :
                      step.state === "needs-input" ? "var(--rose-tint)" :
                      "var(--surface-2)",
          color: s.color,
          display: "grid", placeItems: "center",
          fontSize: 10, fontWeight: 600, fontFamily: "var(--font-mono)",
          border: `1px solid ${step.state === "pending" ? "var(--border)" : s.color}`,
        }}>
          {step.state === "done" ? <Icon name="check" size={10}/> :
           step.state === "running" ? <RunDot color={s.color}/> :
           idx + 1}
        </div>
      </div>

      <div style={{flex: 1, minWidth: 0}}>
        <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 4}}>
          <span style={{
            fontSize: 13, fontWeight: 500,
            color: step.state === "pending" ? "var(--text-3)" : "var(--text-strong)",
          }}>{step.title}</span>
          {step.state !== "pending" && step.state !== "done" && (
            <span style={{
              fontSize: 9, padding: "1px 6px", borderRadius: 999,
              background: s.color, color: "var(--bg)",
              letterSpacing: "0.04em", textTransform: "uppercase", fontWeight: 600,
            }}>{s.label}</span>
          )}
        </div>

        {step.thought && (
          <div style={{
            fontSize: 12, color: "var(--text-2)", lineHeight: 1.5,
            marginBottom: step.tools || step.preview ? 8 : 0,
          }}>{step.thought}</div>
        )}

        {step.tools && step.state !== "pending" && (
          <div style={{display: "flex", flexDirection: "column", gap: 3, marginBottom: 8}}>
            {step.tools.map((t, i) => (
              <div key={i} style={{
                display: "flex", alignItems: "center", gap: 6,
                fontSize: 11, color: "var(--text-3)",
                fontFamily: "var(--font-mono)",
              }}>
                <Icon name={t.done ? "check" : "tool"} size={10} color={t.done ? "var(--savanna)" : "var(--brand)"}/>
                <span style={{color: "var(--brand)"}}>{t.fn}</span>
                <span style={{color: "var(--text-3)"}}>{t.args}</span>
                {t.result && <span style={{color: "var(--text-2)"}}>→ {t.result}</span>}
              </div>
            ))}
          </div>
        )}

        {step.preview && step.state !== "pending" && (
          <div style={{
            marginTop: 6,
            padding: "8px 10px",
            background: active ? "var(--surface)" : "var(--surface-2)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            display: "flex", alignItems: "center", gap: 10,
          }}>
            <Icon name={step.preview.icon} size={14} color="var(--brand)"/>
            <span style={{flex: 1, fontSize: 12, color: "var(--text-strong)"}}>{step.preview.title}</span>
            <span style={{fontSize: 10, color: "var(--text-3)"}}>{step.preview.meta}</span>
            <Icon name="chevron" size={12} color="var(--text-3)"/>
          </div>
        )}
      </div>
    </div>
  );
};

export const TaskPlanView = ({ task, onBack }) => {
  const [activeStepIdx, setActiveStepIdx] = useState(() => {
    const r = task.steps.findIndex(s => s.state === "needs-input" || s.state === "running");
    return r >= 0 ? r : 0;
  });

  const activeStep = task.steps[activeStepIdx];

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{
        height: 52, padding: "0 24px",
        borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "center", gap: 12,
        background: "var(--bg)", flexShrink: 0,
      }}>
        <button className="btn btn--ghost" onClick={onBack} style={{padding: "4px 8px"}}>
          <Icon name="arrowL" size={14}/>
        </button>
        <span className="section-label">{task.id}</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>{task.title}</span>
        <Chip tone={task.state === "running" ? "brand" : "savanna"} dot>{(STEP_STATES[task.state] && STEP_STATES[task.state].label) || task.state}</Chip>
        <div style={{flex: 1}}/>
        <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="share" size={12}/> Share</button>
        <button className="btn btn--secondary" style={{fontSize: 11}}><Icon name="pause" size={12}/> Pause task</button>
      </header>

      <div style={{
        flex: 1, display: "grid",
        gridTemplateColumns: "minmax(280px, 320px) minmax(0, 1fr)",
        overflow: "hidden",
      }}>
        <div style={{
          borderRight: "1px solid var(--border)",
          background: "var(--surface)",
          display: "flex", flexDirection: "column",
          overflow: "hidden",
        }}>
          <div style={{padding: "16px 18px 12px", borderBottom: "1px solid var(--border)"}}>
            <div className="section-label" style={{marginBottom: 6}}>Original request</div>
            <div style={{
              fontSize: 13, color: "var(--text-strong)", lineHeight: 1.5,
              background: "var(--surface-2)", padding: "10px 12px",
              borderRadius: 8, border: "1px solid var(--border)",
              fontStyle: "italic",
            }}>
              &ldquo;{task.userPrompt}&rdquo;
            </div>
            <div style={{display: "flex", alignItems: "center", gap: 8, marginTop: 10}}>
              <Avatar name={task.user} size={20}/>
              <span style={{fontSize: 11, color: "var(--text-3)"}}>{task.user} · {task.time}</span>
            </div>
          </div>

          <div style={{padding: "12px 18px 8px", display: "flex", alignItems: "center", gap: 8}}>
            <Icon name="sparkle" size={12} color="var(--brand)"/>
            <span className="section-label">Safiri&apos;s plan · {task.steps.length} steps</span>
            <div style={{flex: 1}}/>
            <button className="btn btn--ghost" style={{fontSize: 10, padding: "2px 6px"}}>
              <Icon name="edit" size={10}/> Edit plan
            </button>
          </div>

          <div style={{flex: 1, overflowY: "auto"}}>
            {task.steps.map((s, i) => (
              <StepMessage key={s.id} step={s} idx={i} active={i === activeStepIdx} onClick={() => setActiveStepIdx(i)}/>
            ))}
          </div>

          <div style={{padding: 12, borderTop: "1px solid var(--border)", background: "var(--surface-2)"}}>
            <div style={{
              display: "flex", alignItems: "center", gap: 8,
              padding: "8px 10px",
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: 22,
            }}>
              <Icon name="sparkle" size={13} color="var(--brand)"/>
              <span style={{flex: 1, fontSize: 12, color: "var(--text-3)"}}>Add a detail or change the plan…</span>
              <div style={{width: 22, height: 22, borderRadius: "50%", background: "var(--brand)", display: "grid", placeItems: "center"}}>
                <Icon name="arrow" size={10} color="var(--bg)"/>
              </div>
            </div>
          </div>
        </div>

        <div style={{overflow: "hidden", background: "var(--bg)", display: "flex", flexDirection: "column"}}>
          <div style={{
            padding: "12px 20px",
            borderBottom: "1px solid var(--border)",
            background: "var(--surface)",
            display: "flex", alignItems: "center", gap: 10,
            flexWrap: "wrap", rowGap: 6,
          }}>
            <div style={{
              width: 28, height: 28, borderRadius: 7,
              background: "var(--brand-tint)", color: "var(--brand)",
              display: "grid", placeItems: "center", flexShrink: 0,
            }}>
              <Icon name={(activeStep.preview && activeStep.preview.icon) || "sparkle"} size={14}/>
            </div>
            <div style={{flex: "1 1 280px", minWidth: 0}}>
              <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: 2}}>
                Step {activeStepIdx + 1} of {task.steps.length} · {(STEP_STATES[activeStep.state] || STEP_STATES.pending).label}
              </div>
              <div style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>{activeStep.title}</div>
            </div>
            {activeStep.state === "needs-input" && <Chip tone="rose" dot>Needs your input</Chip>}
            {activeStep.state === "running" && <Chip tone="brand" dot>AI working</Chip>}
            <button className="btn btn--ghost btn--icon"><Icon name="moreV" size={14}/></button>
          </div>

          <div data-testid="step-pane" style={{flex: 1, overflowY: "auto"}}>
            {activeStep.aiSay && (
              <div style={{padding: "20px 28px 0", maxWidth: 900, margin: "0 auto", width: "100%"}}>
                <div style={{
                  padding: "14px 18px",
                  background: "var(--brand-tint)",
                  border: "1px solid var(--brand-border)",
                  borderLeft: "3px solid var(--brand)",
                  borderRadius: 12,
                  display: "flex", gap: 14, alignItems: "flex-start",
                }}>
                  <div style={{
                    width: 30, height: 30, borderRadius: 8,
                    background: "var(--brand)", color: "var(--bg)",
                    display: "grid", placeItems: "center", flexShrink: 0,
                  }}>
                    <Icon name="sparkle" size={14}/>
                  </div>
                  <div style={{flex: 1, minWidth: 0}}>
                    <div style={{
                      fontSize: 10, color: "var(--brand)",
                      fontFamily: "var(--font-mono)", letterSpacing: "0.06em",
                      textTransform: "uppercase", marginBottom: 4,
                    }}>Safiri · message to you</div>
                    <div style={{
                      fontSize: 14, color: "var(--text-strong)",
                      lineHeight: 1.55, whiteSpace: "pre-wrap",
                    }}>{activeStep.aiSay}</div>
                  </div>
                </div>
              </div>
            )}

            {activeStep.View ? (
              <activeStep.View
                step={activeStep}
                task={task}
                onAdvance={() => setActiveStepIdx(i => Math.min(i + 1, task.steps.length - 1))}
              />
            ) : !activeStep.aiSay ? (
              <div style={{padding: 40, textAlign: "center", color: "var(--text-3)"}}>
                <Icon name="clock" size={28} color="var(--text-mute)" style={{marginBottom: 12}}/>
                <div style={{fontSize: 14, color: "var(--text-2)", marginBottom: 4}}>This step is queued.</div>
                <div style={{fontSize: 12}}>It will run after previous steps complete.</div>
              </div>
            ) : (
              <div style={{padding: "20px 28px 40px", maxWidth: 900, margin: "0 auto"}}>
                {activeStep.outputCard && <OutputCard {...activeStep.outputCard}/>}
                {activeStep.advance && (
                  <div style={{marginTop: 18, display: "flex", justifyContent: "flex-end"}}>
                    <button className="btn btn--primary" onClick={() => setActiveStepIdx(i => Math.min(i + 1, task.steps.length - 1))}>
                      {activeStep.advance} <Icon name="arrow" size={12}/>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

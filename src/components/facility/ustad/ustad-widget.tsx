"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslations } from "next-intl";
import {
  ArrowRight, BookOpen, Check, ChevronRight, FlaskConical, HelpCircle, Leaf, Loader2, Maximize2, Minimize2,
  Pill, RotateCcw, Search, ShieldAlert, Sparkles, Stethoscope, X,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/lib/store";
import { MedicineProfileInline } from "@/components/facility/views/medicine-info";
import { UstadAvatar } from "@/components/facility/ustad/ustad-avatar";

// ---------- data shapes (from /api/facility/ustad/*) ----------
type Group = "murakkab" | "mufrad" | "other" | "allo";
interface Med { id: string; label: string; kind: string; group: Group; category: string | null; alt: string[]; hasProfile: boolean }
interface Complaint { id: string; key: string; label: string; labelLocal: string | null; category: string; synonyms: string[] }
interface Question { id: string; text: string; helps: string[] }
interface Ranked {
  key: string; label: string; localName: string | null; category: string | null; verified: boolean; score: number;
  confidence: "strong" | "possible" | "weak"; mizaj: string[]; sabab: string[]; investigations: string[]; supporting: string[]; opposing: string[];
}
interface Step { next: Question | null; asked: number; maxQuestions: number; ranked: Ranked[]; dontMiss: { label: string; why: string }[] }
interface Result {
  complaints: string[];
  regimens: { id: string; code: string; name: string; description: string | null; matched: string[]; medicines: { tagId: string; name: string; dose: string; timing: string; duration: string }[] }[];
  medicines: { id: string; label: string; kind: string; group: Group; verified: boolean; covers: number }[];
}
type Answer = "yes" | "no" | "unsure";

// ---------- conversation ----------
type Msg =
  | { id: number; from: "ustad"; kind: "text"; text: string }
  | { id: number; from: "me"; kind: "text"; text: string }
  | { id: number; from: "ustad"; kind: "modes" }
  | { id: number; from: "ustad"; kind: "medicine"; med: { id: string; label: string; category: string | null } }
  | { id: number; from: "ustad"; kind: "question"; q: Question; n: number; max: number }
  | { id: number; from: "ustad"; kind: "result"; step: Step; result: Result }
  | { id: number; from: "ustad"; kind: "actions"; actions: ("medicine" | "consult" | "another" | "restart")[] }
  | { id: number; from: "ustad"; kind: "error"; retry: { complaints: Complaint[]; given: { id: string; answer: Answer }[] } };
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
type NewMsg = WithoutId<Msg>;

type Stage = "choose" | "medicine" | "complaints" | "questions" | "done";

const GROUPS: Group[] = ["murakkab", "mufrad", "other", "allo"];
const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\u0600-\u06ff\u0900-\u097f]+/g, " ").trim();
const NUDGE_KEY = "ustad-nudge-dismissed";

/** Best matches first: name starts with the text, then a word starts with it, then it appears anywhere (also in other names). */
function rank<T>(items: T[], q: string, names: (x: T) => string[]): T[] {
  const nq = norm(q);
  if (!nq) return items;
  const scored: { x: T; s: number }[] = [];
  for (const x of items) {
    let best = 0;
    names(x).forEach((name, i) => {
      const n = norm(name);
      const s = n.startsWith(nq) ? 3 : n.split(" ").some((w) => w.startsWith(nq)) ? 2 : n.includes(nq) ? 1 : 0;
      best = Math.max(best, s - (i > 0 ? 0.5 : 0));
    });
    if (best > 0) scored.push({ x, s: best });
  }
  return scored.sort((a, b) => b.s - a.s).map((r) => r.x);
}

/** Ustad — the clinic assistant: a floating button bottom-right that opens a chat for medicine information and a guided consult. */
export function UstadWidget() {
  const t = useTranslations("clinic.ustad");
  const facility = useAppStore((s) => s.facility);
  const staff = useAppStore((s) => s.staff);
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [nudge, setNudge] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [typing, setTyping] = useState(false);
  const [stage, setStage] = useState<Stage>("choose");
  const [lists, setLists] = useState<{ medicines: Med[]; complaints: Complaint[] } | null>(null);
  const [listsFailed, setListsFailed] = useState(false);
  // consult state
  const [chosen, setChosen] = useState<Complaint[]>([]);
  const [answers, setAnswers] = useState<{ id: string; answer: Answer }[]>([]);
  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const who = staff?.name || facility?.facilityName || "";

  // A one-time friendly nudge a few seconds after the clinic app opens.
  useEffect(() => {
    if (typeof window === "undefined" || localStorage.getItem(NUDGE_KEY)) return;
    const h = setTimeout(() => setNudge(true), 4000);
    return () => clearTimeout(h);
  }, []);
  const dismissNudge = () => { setNudge(false); try { localStorage.setItem(NUDGE_KEY, "1"); } catch { /* private mode */ } };

  const loadLists = useCallback(() => {
    setListsFailed(false);
    api.get<{ medicines: Med[]; complaints: Complaint[] }>("/api/facility/ustad/catalog").then(setLists).catch(() => setListsFailed(true));
  }, []);

  const push = useCallback((m: NewMsg | NewMsg[]) => {
    const arr = (Array.isArray(m) ? m : [m]).map((x) => ({ ...x, id: nextId.current++ })) as Msg[];
    setMsgs((prev) => [...prev, ...arr]);
  }, []);

  /** Ustad "types" for a moment before speaking — a little character, never long. */
  const say = useCallback((m: NewMsg | NewMsg[], delay = 550) => {
    setTyping(true);
    const h = setTimeout(() => { setTyping(false); push(m); }, delay);
    timers.current.push(h);
  }, [push]);

  const start = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setMsgs([]);
    setStage("choose");
    setChosen([]);
    setAnswers([]);
    say([{ from: "ustad", kind: "text", text: t("greet", { name: who }) }, { from: "ustad", kind: "text", text: t("ask_mode") }, { from: "ustad", kind: "modes" }], 450);
  }, [say, t, who]);

  const openPanel = () => {
    setOpen(true);
    dismissNudge();
    if (!lists) loadLists();
    if (!msgs.length) start();
  };

  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  // Follow the conversation; a long answer (a medicine profile or a consult result) is shown from its top.
  useEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const last = msgs[msgs.length - 1];
    const big = [...msgs].slice(-3).find((m) => m.kind === "medicine" || m.kind === "result");
    const el = big && last && last.from !== "me" ? box.querySelector<HTMLElement>(`[data-msg="${big.id}"]`) : null;
    if (el && !typing) box.scrollTo({ top: el.offsetTop - 12, behavior: "smooth" });
    else box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  }, [msgs, typing]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // ---------- flows ----------
  const chooseMedicine = () => {
    push({ from: "me", kind: "text", text: t("mode_medicine") });
    setStage("medicine");
    say({ from: "ustad", kind: "text", text: t("med_ask") });
  };
  const chooseConsult = () => {
    push({ from: "me", kind: "text", text: t("mode_consult") });
    setChosen([]);
    setAnswers([]);
    setStage("complaints");
    say({ from: "ustad", kind: "text", text: t("consult_ask") });
  };
  const pickMedicine = (m: { id: string; label: string; category?: string | null }) => {
    push({ from: "me", kind: "text", text: m.label });
    setStage("done");
    say([
      { from: "ustad", kind: "text", text: t("med_intro", { name: m.label }) },
      { from: "ustad", kind: "medicine", med: { id: m.id, label: m.label, category: m.category ?? null } },
      { from: "ustad", kind: "actions", actions: ["another", "consult", "restart"] },
    ], 650);
  };

  const runConsult = useCallback(async (complaints: Complaint[], given: { id: string; answer: Answer }[]) => {
    setTyping(true);
    try {
      const res = await api.post<{ step: Step; result?: Result }>("/api/facility/ustad/consult", { complaints: complaints.map((c) => c.key), answers: given });
      await new Promise((r) => setTimeout(r, 450));
      setTyping(false);
      if (res.step.next) {
        setStage("questions");
        push({ from: "ustad", kind: "question", q: res.step.next, n: given.length + 1, max: res.step.maxQuestions });
      } else if (res.result) {
        setStage("done");
        push([
          { from: "ustad", kind: "text", text: res.step.ranked.length ? t("result_intro") : t("no_candidates") },
          { from: "ustad", kind: "result", step: res.step, result: res.result },
          { from: "ustad", kind: "actions", actions: ["consult", "medicine", "restart"] },
        ]);
      }
    } catch {
      setTyping(false);
      push({ from: "ustad", kind: "error", retry: { complaints, given } });
    }
  }, [push, t]);

  const submitComplaints = () => {
    if (!chosen.length) return;
    push({ from: "me", kind: "text", text: t("complaints_chosen", { list: chosen.map((c) => c.label).join(", ") }) });
    say({ from: "ustad", kind: "text", text: t("q_intro") }, 350);
    setStage("questions");
    setTimeout(() => runConsult(chosen, []), 400);
  };

  const answer = (q: Question, a: Answer) => {
    const given = [...answers, { id: q.id, answer: a }];
    setAnswers(given);
    push({ from: "me", kind: "text", text: t(a) });
    runConsult(chosen, given);
  };

  const action = (a: "medicine" | "consult" | "another" | "restart") => {
    if (a === "restart") start();
    else if (a === "consult") chooseConsult();
    else if (a === "medicine") chooseMedicine();
    else { push({ from: "me", kind: "text", text: t("another_medicine") }); setStage("medicine"); say({ from: "ustad", kind: "text", text: t("med_ask") }); }
  };

  const lastQuestionId = [...msgs].reverse().find((m) => m.kind === "question")?.id;
  const lastActionsId = [...msgs].reverse().find((m) => m.kind === "actions" || m.kind === "modes")?.id;

  return (
    <>
      {/* Launcher + nudge */}
      <AnimatePresence>
        {!open && (
          <motion.div
            initial={{ opacity: 0, scale: 0.8, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.8, y: 10 }}
            className="fixed bottom-5 end-5 z-50 flex items-end gap-3 print:hidden"
          >
            <AnimatePresence>
              {nudge && (
                <motion.div
                  initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 12 }}
                  className="relative mb-2 max-w-[240px] rounded-2xl rounded-ee-sm border border-amber-500/30 bg-card px-4 py-3 text-sm shadow-xl"
                >
                  <button type="button" onClick={dismissNudge} aria-label={t("close_nudge")} className="absolute end-1.5 top-1.5 rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                    <X className="h-3.5 w-3.5" />
                  </button>
                  <p className="pe-4 font-serif font-semibold text-primary">{t("name")}</p>
                  <p className="mt-0.5 text-muted-foreground leading-snug">{t("nudge")}</p>
                </motion.div>
              )}
            </AnimatePresence>
            <button
              type="button"
              onClick={openPanel}
              aria-label={t("open")}
              title={t("open")}
              className="group relative flex items-center gap-2 rounded-full bg-gradient-to-br from-primary to-[#0b4d44] p-1.5 pe-4 text-primary-foreground shadow-[0_10px_30px_-8px_rgba(15,92,82,0.65)] transition-transform hover:scale-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 focus-visible:ring-offset-2"
            >
              <span className="absolute -inset-1 -z-10 animate-[ping_3s_ease-out_infinite] rounded-full bg-primary/25 motion-reduce:animate-none" />
              <UstadAvatar size={46} />
              <span className="text-start leading-tight">
                <span className="block font-serif text-[15px] font-semibold">{t("name")}</span>
                <span className="block text-[11px] text-primary-foreground/80">{t("open")}</span>
              </span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Panel */}
      <AnimatePresence>
        {open && (
          <motion.section
            role="dialog"
            aria-label={t("name")}
            initial={{ opacity: 0, y: 24, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 24, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 380, damping: 32 }}
            className={cn(
              "fixed z-50 flex flex-col overflow-hidden border border-border bg-background shadow-2xl print:hidden",
              "inset-0 sm:inset-auto sm:bottom-5 sm:end-5 sm:rounded-3xl",
              wide ? "sm:h-[min(760px,calc(100vh-2.5rem))] sm:w-[min(760px,calc(100vw-2.5rem))]" : "sm:h-[min(680px,calc(100vh-2.5rem))] sm:w-[min(440px,calc(100vw-2.5rem))]",
            )}
          >
            {/* Header */}
            <header className="relative shrink-0 overflow-hidden bg-gradient-to-br from-primary via-[#0f6b5f] to-[#0b4d44] px-4 py-3.5 text-primary-foreground">
              <div className="pattern-unani pointer-events-none absolute inset-0 opacity-15" />
              <div className="relative flex items-center gap-3">
                <UstadAvatar size={48} />
                <div className="min-w-0 flex-1">
                  <p className="font-serif text-lg font-semibold leading-tight">{t("name")}</p>
                  <p className="flex items-center gap-1.5 text-xs text-primary-foreground/85" title={t("ready")}>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-300 shadow-[0_0_0_3px_rgba(110,231,183,0.25)]" /> <span className="truncate">{t("tagline")}</span>
                  </p>
                </div>
                <HeaderButton label={t("restart")} onClick={start}><RotateCcw className="h-4 w-4" /></HeaderButton>
                <HeaderButton label={wide ? t("shrink") : t("expand")} onClick={() => setWide((w) => !w)} className="hidden sm:inline-flex">
                  {wide ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </HeaderButton>
                <HeaderButton label={t("close")} onClick={() => setOpen(false)}><X className="h-5 w-5" /></HeaderButton>
              </div>
            </header>

            {/* Conversation */}
            <div ref={scrollRef} className="relative flex-1 space-y-3 overflow-y-auto bg-gradient-to-b from-muted/40 to-background px-3 py-4 sm:px-4">
              {msgs.map((m) => (
                <motion.div key={m.id} data-msg={m.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
                  {m.from === "me" ? (
                    <div className="flex justify-end">
                      <p className="max-w-[85%] rounded-2xl rounded-ee-sm bg-primary px-3.5 py-2 text-[14px] text-primary-foreground shadow-sm">{m.text}</p>
                    </div>
                  ) : m.kind === "text" ? (
                    <UstadSays><p className="text-[14px] leading-relaxed">{m.text}</p></UstadSays>
                  ) : m.kind === "modes" ? (
                    <div className="grid gap-2 ps-10 sm:grid-cols-2">
                      <ModeCard icon={Pill} title={t("mode_medicine")} hint={t("mode_medicine_hint")} disabled={m.id !== lastActionsId} onClick={chooseMedicine} tone="teal" />
                      <ModeCard icon={Stethoscope} title={t("mode_consult")} hint={t("mode_consult_hint")} disabled={m.id !== lastActionsId} onClick={chooseConsult} tone="gold" />
                    </div>
                  ) : m.kind === "medicine" ? (
                    <MedicineCard med={m.med} />
                  ) : m.kind === "question" ? (
                    <QuestionCard q={m.q} n={m.n} max={m.max} active={m.id === lastQuestionId && stage === "questions" && !typing} onAnswer={(a) => answer(m.q, a)} />
                  ) : m.kind === "result" ? (
                    <ResultCard step={m.step} result={m.result} onMedicine={(x) => pickMedicine(x)} />
                  ) : m.kind === "actions" ? (
                    m.id === lastActionsId && (
                      <div className="flex flex-wrap gap-2 ps-10">
                        {m.actions.map((a) => (
                          <button key={a} type="button" onClick={() => action(a)}
                            className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-card px-3 py-1.5 text-[13px] font-medium text-primary shadow-sm transition hover:border-primary hover:bg-primary/5">
                            {a === "restart" ? <RotateCcw className="h-3.5 w-3.5" /> : a === "consult" ? <Stethoscope className="h-3.5 w-3.5" /> : <Pill className="h-3.5 w-3.5" />}
                            {a === "restart" ? t("restart") : a === "consult" ? (stage === "done" && msgs.some((x) => x.kind === "result") ? t("new_consult") : t("mode_consult")) : a === "another" ? t("another_medicine") : t("mode_medicine")}
                          </button>
                        ))}
                      </div>
                    )
                  ) : m.kind === "error" ? (
                    <UstadSays tone="error">
                      <p className="text-[14px]">{t("error")}</p>
                      <button type="button" onClick={() => runConsult(m.retry.complaints, m.retry.given)} className="mt-1.5 text-[13px] font-medium text-primary hover:underline">{t("retry")}</button>
                    </UstadSays>
                  ) : null}
                </motion.div>
              ))}
              {typing && (
                <div className="flex items-end gap-2" aria-live="polite" aria-label={t("thinking")}>
                  <UstadAvatar size={32} ring={false} />
                  <div className="flex gap-1 rounded-2xl rounded-es-sm border border-border/60 bg-card px-3.5 py-3 shadow-sm">
                    {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-primary/60" style={{ animationDelay: `${i * 0.15}s` }} />)}
                  </div>
                </div>
              )}
            </div>

            {/* Composer: depends on the step */}
            {stage === "medicine" && (
              <MedicineComposer lists={lists} failed={listsFailed} onRetry={loadLists} onPick={pickMedicine} />
            )}
            {stage === "complaints" && (
              <ComplaintComposer lists={lists} failed={listsFailed} onRetry={loadLists} chosen={chosen} setChosen={setChosen} onSubmit={submitComplaints} />
            )}
            <p className="shrink-0 border-t border-border/60 bg-muted/30 px-4 py-1.5 text-center text-[11px] text-muted-foreground">{t("disclaimer")}</p>
          </motion.section>
        )}
      </AnimatePresence>
    </>
  );
}

// ---------- pieces ----------
function HeaderButton({ label, onClick, children, className }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label}
      className={cn("inline-flex h-9 w-9 items-center justify-center rounded-full text-primary-foreground/90 transition hover:bg-white/15 hover:text-white", className)}>
      {children}
    </button>
  );
}

function UstadSays({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return (
    <div className="flex items-end gap-2">
      <UstadAvatar size={32} ring={false} />
      <div className={cn("max-w-[88%] rounded-2xl rounded-es-sm border bg-card px-3.5 py-2.5 shadow-sm", tone === "error" ? "border-destructive/40" : "border-border/60")}>{children}</div>
    </div>
  );
}

function ModeCard({ icon: Icon, title, hint, onClick, disabled, tone }: { icon: typeof Pill; title: string; hint: string; onClick: () => void; disabled?: boolean; tone: "teal" | "gold" }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={cn(
        "group flex items-start gap-3 rounded-2xl border bg-card p-3 text-start shadow-sm transition",
        disabled ? "opacity-60" : "hover:-translate-y-0.5 hover:shadow-md",
        tone === "teal" ? "border-primary/25 hover:border-primary/60" : "border-amber-500/30 hover:border-amber-500/70",
      )}>
      <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl", tone === "teal" ? "bg-primary/10 text-primary" : "bg-amber-500/15 text-amber-700 dark:text-amber-400")}>
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1 text-[14px] font-semibold">{title} {!disabled && <ChevronRight className="h-3.5 w-3.5 opacity-0 transition group-hover:opacity-100 rtl:rotate-180" />}</span>
        <span className="mt-0.5 block text-[12px] leading-snug text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

function MedicineCard({ med }: { med: { id: string; label: string; category: string | null } }) {
  const t = useTranslations("clinic.ustad");
  const [state, setState] = useState<"loading" | "profile" | "none" | "failed">("loading");
  return (
    <div className="ms-10 overflow-hidden rounded-2xl border border-primary/20 bg-card shadow-sm">
      <div className="flex items-center gap-3 border-b border-border/60 bg-primary/5 px-4 py-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary"><Leaf className="h-5 w-5" /></span>
        <div className="min-w-0">
          <p className="truncate font-serif text-[16px] font-semibold">{med.label}</p>
          {med.category && <p className="truncate text-[12px] text-muted-foreground">{med.category}</p>}
        </div>
      </div>
      <div className="max-h-[52vh] overflow-y-auto px-4 py-3">
        {state === "none" && <p className="text-[14px] text-muted-foreground">{t("med_no_profile", { name: med.label })}</p>}
        {state === "failed" && <p className="text-[14px] text-destructive">{t("med_failed")}</p>}
        <MedicineProfileInline tagId={med.id} onLoaded={setState} />
      </div>
    </div>
  );
}

function QuestionCard({ q, n, max, active, onAnswer }: { q: Question; n: number; max: number; active: boolean; onAnswer: (a: Answer) => void }) {
  const t = useTranslations("clinic.ustad");
  return (
    <UstadSays>
      <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <HelpCircle className="h-3.5 w-3.5" /> {t("q_progress", { n, max })}
      </p>
      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-gradient-to-r from-primary to-amber-500 transition-all" style={{ width: `${Math.min(100, (n / max) * 100)}%` }} />
      </div>
      <p className="mt-2 text-[13px] text-muted-foreground">{t("q_prefix")}</p>
      <p className="text-[15px] font-semibold leading-snug">{q.text}</p>
      {q.helps.length > 1 && <p className="mt-1 text-[12px] text-muted-foreground">{t("q_helps", { names: q.helps.join(" · ") })}</p>}
      {active && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {(["yes", "no", "unsure"] as const).map((a) => (
            <button key={a} type="button" onClick={() => onAnswer(a)}
              className={cn("rounded-full border px-4 py-1.5 text-[13px] font-medium transition",
                a === "yes" ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
                  : a === "no" ? "border-border bg-card hover:border-primary/50 hover:bg-muted"
                    : "border-dashed border-border bg-card text-muted-foreground hover:text-foreground")}>
              {t(a)}
            </button>
          ))}
        </div>
      )}
    </UstadSays>
  );
}

function ResultCard({ step, result, onMedicine }: { step: Step; result: Result; onMedicine: (m: { id: string; label: string }) => void }) {
  const t = useTranslations("clinic.ustad");
  const conf = { strong: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400", possible: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400", weak: "border-border bg-muted text-muted-foreground" };
  return (
    <div className="ms-10 space-y-3">
      {step.ranked.length > 0 && (
        <Block icon={Sparkles} title={t("likely")}>
          <ol className="space-y-2">
            {step.ranked.map((r, i) => (
              <li key={r.key} className={cn("rounded-xl border p-3", i === 0 ? "border-primary/30 bg-primary/5" : "border-border/60 bg-card")}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary/10 text-[12px] font-bold text-primary">{i + 1}</span>
                  <p className="min-w-0 flex-1 text-[14px] font-semibold leading-snug">{r.label}{r.localName && <span className="block text-[13px] font-normal text-muted-foreground"><bdi>{r.localName}</bdi></span>}</p>
                  <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", conf[r.confidence])}>{t(`conf_${r.confidence}`)}</span>
                </div>
                {!r.verified && <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">{t("unverified")}</p>}
                {r.supporting.length > 0 && <Line icon={Check} cls="text-emerald-700 dark:text-emerald-400" label={t("supports")} items={r.supporting} />}
                {r.opposing.length > 0 && <Line icon={X} cls="text-destructive" label={t("argues_against")} items={r.opposing} />}
                {r.mizaj.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">
                    <span className="text-[12px] text-muted-foreground">{t("mizaj")}:</span>
                    {r.mizaj.map((x) => <span key={x} className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">{x}</span>)}
                  </div>
                )}
                {i === 0 && r.sabab.length > 0 && <Line icon={BookOpen} cls="text-muted-foreground" label={t("causes")} items={r.sabab} />}
                {i === 0 && r.investigations.length > 0 && <Line icon={FlaskConical} cls="text-muted-foreground" label={t("tests")} items={r.investigations} />}
              </li>
            ))}
          </ol>
        </Block>
      )}

      {step.dontMiss.length > 0 && (
        <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-3">
          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-destructive"><ShieldAlert className="h-4 w-4" /> {t("dont_miss")}</p>
          <ul className="mt-1.5 space-y-1">
            {step.dontMiss.map((d) => <li key={d.label} className="text-[13px] leading-snug"><span className="font-medium">{d.label}</span> — <span className="text-muted-foreground">{d.why}</span></li>)}
          </ul>
        </div>
      )}

      <Block icon={BookOpen} title={t("regimens")}>
        {result.regimens.length === 0 ? <p className="text-[13px] text-muted-foreground">{t("regimens_none")}</p> : (
          <ul className="space-y-2">
            {result.regimens.map((r) => (
              <li key={r.id} className="rounded-xl border border-border/60 bg-card p-3">
                <p className="text-[14px] font-semibold">{r.name} <span className="font-normal text-muted-foreground">· {r.code}</span></p>
                {r.description && <p className="mt-0.5 text-[12px] text-muted-foreground">{r.description}</p>}
                <ul className="mt-1.5 space-y-1">
                  {r.medicines.map((m) => (
                    <li key={m.tagId} className="flex flex-wrap items-baseline gap-x-1.5 text-[13px]">
                      <button type="button" onClick={() => onMedicine({ id: m.tagId, label: m.name })} className="font-medium text-primary hover:underline">{m.name}</button>
                      <span className="text-muted-foreground">{[m.dose, m.timing, m.duration].filter(Boolean).join(" · ")}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block icon={Pill} title={t("medicines")}>
        {result.medicines.length === 0 ? <p className="text-[13px] text-muted-foreground">{t("medicines_none")}</p> : (
          <>
            <p className="mb-2 text-[12px] text-muted-foreground">{t("medicines_hint")}</p>
            <div className="flex flex-wrap gap-1.5">
              {result.medicines.map((m) => (
                <button key={m.id} type="button" onClick={() => onMedicine(m)} title={m.covers > 1 ? t("covers", { count: m.covers }) : undefined}
                  className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-medium transition hover:-translate-y-0.5 hover:shadow-sm",
                    m.kind === "medication" ? "border-sky-500/30 bg-sky-500/5 text-sky-800 dark:text-sky-300" : "border-primary/25 bg-primary/5 text-primary")}>
                  {m.kind === "medication" ? <Pill className="h-3 w-3" /> : <Leaf className="h-3 w-3" />}
                  {m.label}
                  {m.covers > 1 && <span className="rounded-full bg-amber-500/20 px-1.5 text-[10px] text-amber-800 dark:text-amber-300">×{m.covers}</span>}
                </button>
              ))}
            </div>
          </>
        )}
      </Block>
    </div>
  );
}

function Block({ icon: Icon, title, children }: { icon: typeof Pill; title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-border/60 bg-card/80 p-3 shadow-sm">
      <p className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground"><Icon className="h-3.5 w-3.5 text-primary" /> {title}</p>
      {children}
    </section>
  );
}

function Line({ icon: Icon, cls, label, items }: { icon: typeof Pill; cls: string; label: string; items: string[] }) {
  return (
    <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-snug">
      <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", cls)} />
      <span><span className="text-muted-foreground">{label}: </span>{items.join(" · ")}</span>
    </p>
  );
}

// ---------- composers ----------
function ListsState({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const t = useTranslations("clinic.ustad");
  return failed
    ? <p className="text-[13px] text-destructive">{t("error")} <button type="button" onClick={onRetry} className="font-medium text-primary hover:underline">{t("retry")}</button></p>
    : <p className="flex items-center gap-2 text-[13px] text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> {t("loading_lists")}</p>;
}

function MedicineComposer({ lists, failed, onRetry, onPick }: { lists: { medicines: Med[] } | null; failed: boolean; onRetry: () => void; onPick: (m: Med) => void }) {
  const t = useTranslations("clinic.ustad");
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Group | "all">("all");
  const [hi, setHi] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const pool = useMemo(() => (lists?.medicines ?? []).filter((m) => tab === "all" || m.group === tab), [lists, tab]);
  const matches = useMemo(() => rank(pool, q, (m) => [m.label, ...m.alt]), [pool, q]);
  const shown = matches.slice(0, 40);
  const counts = useMemo(() => Object.fromEntries(GROUPS.map((g) => [g, (lists?.medicines ?? []).filter((m) => m.group === g).length])), [lists]);
  const showList = !!q.trim() || tab !== "all";

  return (
    <div className="shrink-0 border-t border-border bg-card px-3 pb-3 pt-2">
      {!lists ? <ListsState failed={failed} onRetry={onRetry} /> : (
        <>
          <div className="mb-2 flex gap-1 overflow-x-auto pb-0.5">
            {(["all", ...GROUPS] as const).map((g) => (
              <button key={g} type="button" onClick={() => { setTab(g); setHi(0); inputRef.current?.focus(); }}
                className={cn("shrink-0 rounded-full border px-2.5 py-1 text-[12px] font-medium transition",
                  tab === g ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground hover:text-foreground")}>
                {g === "all" ? t("tab_all") : t(`g_${g}`)}{g !== "all" && <span className="ms-1 opacity-70">{counts[g]}</span>}
              </button>
            ))}
          </div>
          {showList && (
            <div className="mb-2 max-h-56 overflow-y-auto rounded-xl border border-border/70 bg-background">
              {shown.length === 0 ? <p className="px-3 py-3 text-[13px] text-muted-foreground">{t("no_match")}</p> : shown.map((m, i) => (
                <button key={m.id} type="button" onMouseEnter={() => setHi(i)} onClick={() => onPick(m)}
                  className={cn("flex w-full items-center gap-2 px-3 py-2 text-start text-[13px] transition", i === hi ? "bg-primary/10" : "hover:bg-muted")}>
                  {m.group === "allo" ? <Pill className="h-3.5 w-3.5 shrink-0 text-sky-600" /> : <Leaf className="h-3.5 w-3.5 shrink-0 text-primary" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{m.label}</span>
                    {m.alt[0] && <span className="block truncate text-[11px] text-muted-foreground">{m.alt.slice(0, 2).join(" · ")}</span>}
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{t(`g_${m.group}`)}</span>
                </button>
              ))}
              {matches.length > shown.length && <p className="border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">{t("more_results", { count: matches.length - shown.length })}</p>}
            </div>
          )}
          <div className="flex items-center gap-2 rounded-2xl border border-input bg-background px-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => { setQ(e.target.value); setHi(0); }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, shown.length - 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
                else if (e.key === "Enter" && shown[hi] && showList) { e.preventDefault(); onPick(shown[hi]); }
              }}
              placeholder={t("med_placeholder")}
              aria-label={t("med_placeholder")}
              className="h-11 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
            />
          </div>
        </>
      )}
    </div>
  );
}

function ComplaintComposer({ lists, failed, onRetry, chosen, setChosen, onSubmit }: {
  lists: { complaints: Complaint[] } | null; failed: boolean; onRetry: () => void;
  chosen: Complaint[]; setChosen: (c: Complaint[]) => void; onSubmit: () => void;
}) {
  const t = useTranslations("clinic.ustad");
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const matches = useMemo(() => {
    if (!q.trim()) return [];
    const ids = new Set(chosen.map((c) => c.id));
    return rank((lists?.complaints ?? []).filter((c) => !ids.has(c.id)), q, (c) => [c.label, c.labelLocal ?? "", ...c.synonyms]);
  }, [lists, q, chosen]);
  const shown = matches.slice(0, 30);
  const add = (c: Complaint) => { if (chosen.length < 10) setChosen([...chosen, c]); setQ(""); setHi(0); inputRef.current?.focus(); };

  return (
    <div className="shrink-0 border-t border-border bg-card px-3 pb-3 pt-2">
      {!lists ? <ListsState failed={failed} onRetry={onRetry} /> : (
        <>
          {q.trim() && (
            <div className="mb-2 max-h-52 overflow-y-auto rounded-xl border border-border/70 bg-background">
              {shown.length === 0 ? <p className="px-3 py-3 text-[13px] text-muted-foreground">{t("no_complaint")}</p> : shown.map((c, i) => (
                <button key={c.id} type="button" onMouseEnter={() => setHi(i)} onClick={() => add(c)}
                  className={cn("flex w-full items-center gap-2 px-3 py-2 text-start text-[13px] transition", i === hi ? "bg-primary/10" : "hover:bg-muted")}>
                  <Stethoscope className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate font-medium">{c.label}{c.labelLocal && <span className="ms-1.5 font-normal text-muted-foreground"><bdi>{c.labelLocal}</bdi></span>}</span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{c.category}</span>
                </button>
              ))}
            </div>
          )}
          {chosen.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {chosen.map((c) => (
                <span key={c.id} className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 py-0.5 pe-1 ps-2.5 text-[12px] font-medium text-primary">
                  {c.label}
                  <button type="button" onClick={() => setChosen(chosen.filter((x) => x.id !== c.id))} aria-label={`× ${c.label}`} className="rounded-full p-0.5 hover:bg-primary/20"><X className="h-3 w-3" /></button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-2xl border border-input bg-background px-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => { setQ(e.target.value); setHi(0); }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, shown.length - 1)); }
                  else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
                  else if (e.key === "Enter") { e.preventDefault(); if (shown[hi]) add(shown[hi]); else if (!q.trim() && chosen.length) onSubmit(); }
                  else if (e.key === "Backspace" && !q && chosen.length) setChosen(chosen.slice(0, -1));
                }}
                placeholder={t("complaint_placeholder")}
                aria-label={t("complaint_placeholder")}
                className="h-11 min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
              />
            </div>
            <button type="button" onClick={onSubmit} disabled={!chosen.length}
              className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-2xl bg-primary px-4 text-[14px] font-medium text-primary-foreground shadow-sm transition hover:bg-primary/90 disabled:opacity-40">
              {t("continue")} <ArrowRight className="h-4 w-4 rtl:rotate-180" />
            </button>
          </div>
        </>
      )}
    </div>
  );
}


// Ustad's clinical consult: a short, rule-based question-and-answer over the Amraz catalogue
// (Admin → Meta → Tashkhees & Ilaj → Amraz). Pure functions — the route loads the data.
//
// 1. Candidates: catalogue entries whose "applies to" complaints overlap the chosen complaints
//    (or whose categories match theirs).
// 2. Questions: the catalogue's own supporting / opposing signs, asked one at a time as yes / no,
//    choosing the sign that best tells the leading candidates apart. Signs already shown by the
//    chosen complaints count as "yes" without asking. Same wording across entries = one question.
// 3. Scoring: base overlap + sign weights (yes adds, no subtracts half; an opposing sign answered
//    yes subtracts). It stops after MAX_QUESTIONS, when nothing is left to ask, or when one
//    candidate clearly leads.
// Decision support only — the catalogue entries carry their review status to the screen.

import type { MarzSign } from "@/lib/amraz-seed";

export interface ConsultMarz {
  key: string; label: string; localName: string | null; category: string | null; reviewStatus: string;
  mizaj: string[]; sabab: string[]; investigations: string[]; dontMiss: { label: string; why: string }[];
  appliesTo: { complaints?: string[]; categories?: string[] };
  signs: MarzSign[]; against: MarzSign[];
}
export type Answer = "yes" | "no" | "unsure";
export interface ConsultQuestion { id: string; text: string; helps: string[] }
export interface RankedMarz {
  key: string; label: string; localName: string | null; category: string | null; verified: boolean;
  score: number; confidence: "strong" | "possible" | "weak";
  mizaj: string[]; sabab: string[]; investigations: string[];
  supporting: string[]; opposing: string[];
}
export interface ConsultStep {
  next: ConsultQuestion | null;
  asked: number;
  maxQuestions: number;
  ranked: RankedMarz[];
  dontMiss: { label: string; why: string }[];
}

export const MAX_QUESTIONS = 6;
const TOP = 4;

/** One question id per distinct wording, so the same sign on several entries is asked once. */
export const questionId = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

interface Cand { m: ConsultMarz; base: number }

function candidates(catalogue: ConsultMarz[], complaintKeys: string[], categories: string[]): Cand[] {
  const keys = new Set(complaintKeys);
  const cats = new Set(categories.map((c) => c.toLowerCase()));
  return catalogue.flatMap((m) => {
    const overlap = (m.appliesTo.complaints ?? []).filter((k) => keys.has(k)).length;
    const catHit = (m.appliesTo.categories ?? []).some((c) => cats.has(c.toLowerCase()));
    return overlap || catHit ? [{ m, base: overlap * 3 + (catHit ? 1 : 0) }] : [];
  });
}

/** A sign the chosen complaints already show (its match names one of them). */
const shownByComplaints = (s: MarzSign, keys: Set<string>) => (s.match.complaints ?? []).some((k) => keys.has(k));

function score(c: Cand, keys: Set<string>, answers: Map<string, Answer>) {
  let total = c.base;
  const supporting: string[] = [];
  const opposing: string[] = [];
  for (const s of c.m.signs) {
    const w = s.weight ?? 2;
    const a = shownByComplaints(s, keys) ? "yes" : answers.get(questionId(s.text));
    if (a === "yes") { total += w; supporting.push(s.text); }
    else if (a === "no") total -= w / 2;
  }
  for (const s of c.m.against) {
    const w = s.weight ?? 2;
    const a = shownByComplaints(s, keys) ? "yes" : answers.get(questionId(s.text));
    if (a === "yes") { total -= w; opposing.push(s.text); }
  }
  return { total, supporting, opposing };
}

export function consultStep(
  catalogue: ConsultMarz[],
  input: { complaintKeys: string[]; categories?: string[]; answers: { id: string; answer: Answer }[] },
): ConsultStep {
  const keys = new Set(input.complaintKeys);
  const answers = new Map(input.answers.map((a) => [a.id, a.answer]));
  const scored = candidates(catalogue, input.complaintKeys, input.categories ?? [])
    .map((c) => ({ c, ...score(c, keys, answers) }))
    .sort((a, b) => b.total - a.total || a.c.m.label.localeCompare(b.c.m.label));

  // Next question: an unasked sign of the leading candidates, worth most for telling them apart.
  const top = scored.slice(0, TOP);
  const pool = new Map<string, { text: string; value: number; helps: Set<string>; owners: number }>();
  top.forEach((row, rank) => {
    const rankFactor = 1 - rank * 0.2;
    for (const [s, opposing] of [...row.c.m.signs.map((s) => [s, false] as const), ...row.c.m.against.map((s) => [s, true] as const)]) {
      const id = questionId(s.text);
      if (!id || answers.has(id) || shownByComplaints(s, keys)) continue;
      const q = pool.get(id) ?? { text: s.text, value: 0, helps: new Set<string>(), owners: 0 };
      q.value += (s.weight ?? 2) * rankFactor * (opposing ? 0.7 : 1);
      q.helps.add(row.c.m.label);
      q.owners += 1;
      pool.set(id, q);
    }
  });
  // A sign every leading candidate shares doesn't separate them — ask it later.
  const ranked = [...pool.entries()].map(([id, q]) => ({ id, ...q, value: q.owners > 1 && q.owners === top.length ? q.value * 0.5 : q.value }))
    .sort((a, b) => b.value - a.value);

  const asked = input.answers.length;
  const lead = scored.length > 1 ? scored[0].total - scored[1].total : scored.length ? Infinity : 0;
  const done = asked >= MAX_QUESTIONS || !ranked.length || (asked >= 3 && lead >= 5);
  const next = done ? null : { id: ranked[0].id, text: ranked[0].text, helps: [...ranked[0].helps].slice(0, 3) };

  const best = scored[0]?.total ?? 0;
  const out: RankedMarz[] = scored.slice(0, 3).map((r, i) => ({
    key: r.c.m.key, label: r.c.m.label, localName: r.c.m.localName, category: r.c.m.category, verified: r.c.m.reviewStatus === "approved",
    score: Math.round(r.total * 10) / 10,
    confidence: i === 0 && r.total >= 8 && lead >= 3 ? "strong" : r.total >= Math.max(4, best * 0.6) ? "possible" : "weak",
    mizaj: r.c.m.mizaj, sabab: r.c.m.sabab, investigations: r.c.m.investigations,
    supporting: r.supporting, opposing: r.opposing,
  }));
  const seen = new Set<string>();
  const dontMiss = scored.slice(0, 3).flatMap((r) => r.c.m.dontMiss).filter((d) => !seen.has(d.label) && seen.add(d.label));
  return { next, asked, maxQuestions: MAX_QUESTIONS, ranked: out, dontMiss };
}

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUser } from "@/lib/api-auth";
import { loadCatalogue } from "@/lib/amraz";
import { consultStep, type Answer, type ConsultMarz } from "@/lib/ustad-consult";
import { matchRegimen, parseSnapshot } from "@/lib/mamool";
import { unaniGroup } from "@/lib/unani-groups";

/**
 * Ustad's clinical consult, one step at a time. Body { complaints: string[] (ChiefComplaint keys),
 * answers: { id, answer: "yes" | "no" | "unsure" }[] }. Answers the next question, or — when done —
 * the likely conditions with the matching approved Mamool-e-Matab regimens and catalogue medicines.
 * Rule-based on the admin catalogues; no AI is called.
 */
export async function POST(req: NextRequest) {
  const auth = await getAuthUser(req);
  if (!auth || auth.type !== "facility") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const keys: string[] = Array.isArray(body.complaints) ? body.complaints.filter((x: unknown) => typeof x === "string").slice(0, 10) : [];
  const answers: { id: string; answer: Answer }[] = Array.isArray(body.answers)
    ? body.answers.filter((a: any) => a && typeof a.id === "string" && ["yes", "no", "unsure"].includes(a.answer)).slice(0, 20)
    : [];
  if (!keys.length) return NextResponse.json({ error: "Choose at least one complaint" }, { status: 400 });

  const complaints = await db.chiefComplaint.findMany({ where: { key: { in: keys } }, select: { id: true, key: true, label: true, category: true } });
  const catalogue: ConsultMarz[] = (await loadCatalogue()).map((m) => ({
    key: m.key, label: m.label, localName: m.localName ?? null, category: m.category ?? null, reviewStatus: m.reviewStatus,
    mizaj: m.mizaj, sabab: m.sabab, investigations: m.investigations, dontMiss: m.dontMiss,
    appliesTo: m.appliesTo, signs: m.signs ?? [], against: m.against ?? [],
  }));
  const step = consultStep(catalogue, { complaintKeys: keys, categories: complaints.map((c) => c.category), answers });
  if (step.next) return NextResponse.json({ step });

  // Done: what the clinic's own catalogues hold for these complaints.
  const complaintIds = complaints.map((c) => c.id);
  const regimens = (await db.mamoolRegimen.findMany({
    where: { active: true, approvedVersion: { not: null } },
    select: { id: true, code: true, approvedVersion: true, versions: { select: { version: true, snapshot: true } } },
  })).flatMap((r) => {
    const snap = parseSnapshot(r.versions.find((v) => v.version === r.approvedVersion)?.snapshot ?? "");
    if (!snap) return [];
    const match = matchRegimen(snap, complaintIds);
    return match.suggested ? [{ id: r.id, code: r.code, name: snap.name, description: snap.description ?? null, matched: match.matched, medicines: snap.medicines.map((m) => ({ tagId: m.tagId, name: m.name, dose: m.dose, timing: m.timing, duration: m.duration })) }] : [];
  }).sort((a, b) => b.matched.length - a.matched.length).slice(0, 5);

  const links = await db.supplementComplaintLink.findMany({
    where: { complaintId: { in: complaintIds }, verificationStatus: { not: "rejected" }, relationType: { not: "not_recommended" }, profile: { tag: { active: true } } },
    select: { complaintId: true, verificationStatus: true, profile: { select: { herbType: true, tag: { select: { id: true, label: true, kind: true } } } } },
  });
  const byTag = new Map<string, { id: string; label: string; kind: string; group: string; matches: Set<string>; verified: boolean }>();
  for (const l of links) {
    const t = l.profile.tag;
    const row = byTag.get(t.id) ?? { id: t.id, label: t.label, kind: t.kind, group: t.kind === "medication" ? "allo" : unaniGroup(l.profile.herbType), matches: new Set<string>(), verified: false };
    row.matches.add(l.complaintId);
    row.verified ||= l.verificationStatus === "verified";
    byTag.set(t.id, row);
  }
  // Unani first, then most complaints covered, verified first, A–Z.
  const medicines = [...byTag.values()]
    .sort((a, b) => Number(a.kind === "medication") - Number(b.kind === "medication") || b.matches.size - a.matches.size || Number(b.verified) - Number(a.verified) || a.label.localeCompare(b.label))
    .slice(0, 12)
    .map(({ matches, ...m }) => ({ ...m, covers: matches.size }));

  return NextResponse.json({ step, result: { complaints: complaints.map((c) => c.label), regimens, medicines } });
}

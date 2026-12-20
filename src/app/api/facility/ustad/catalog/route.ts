import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUser } from "@/lib/api-auth";
import { unaniGroup } from "@/lib/unani-groups";
import { parseJson } from "@/lib/supplement-profile-store";

/**
 * Ustad's lists: every active medicine (grouped Murakkab / Mufrad / Other / Allopathic, the same
 * groups as the prescription) and every active chief complaint, for its type-ahead suggestions.
 */
export async function GET(req: NextRequest) {
  const auth = await getAuthUser(req);
  if (!auth || auth.type !== "facility") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const [tags, complaints] = await Promise.all([
    db.medicationTag.findMany({
      where: { active: true },
      select: { id: true, kind: true, label: true, synonyms: true, profile: { select: { herbType: true, unaniName: true, englishName: true, genericName: true, status: true } } },
    }),
    db.chiefComplaint.findMany({ where: { active: true }, select: { id: true, key: true, label: true, labelLocal: true, category: true, synonyms: true } }),
  ]);

  const medicines = tags.map((t) => ({
    id: t.id,
    label: t.label,
    kind: t.kind,
    group: t.kind === "medication" ? "allo" : unaniGroup(t.profile?.herbType),
    category: t.profile?.herbType ?? null,
    // Other names to search by (Unani / English / generic name and synonyms).
    alt: [t.profile?.unaniName, t.profile?.englishName, t.profile?.genericName, ...parseJson<string[]>(t.synonyms, [])].filter((x): x is string => !!x && x !== t.label),
    hasProfile: !!t.profile && t.profile.status !== "pending",
  })).sort((a, b) => a.label.localeCompare(b.label));

  return NextResponse.json({
    medicines,
    complaints: complaints.map((c) => ({ ...c, synonyms: parseJson<string[]>(c.synonyms, []) })).sort((a, b) => a.label.localeCompare(b.label)),
  });
}

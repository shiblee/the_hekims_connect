import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAdmin, logAdminActivity } from "@/lib/admin-auth";
import { getClientIp } from "@/lib/request-info";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import { SMS_PROVIDER, testSmsKey } from "@/lib/sms";

/**
 * Admin → Settings → SMS Gateway: the Renflair API key (stored encrypted, never sent back in full)
 * and its on/off switch. While off, phone codes are shown on screen as before; while on, they're texted.
 */
async function summary() {
  const row = await db.integrationConfig.findUnique({ where: { provider: SMS_PROVIDER } });
  const key = row?.keyEnc ? decryptSecret(row.keyEnc) : null;
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [sent, failed, lastFailure] = await Promise.all([
    db.notificationLog.count({ where: { templateKey: "sms_otp", status: "sent", createdAt: { gte: since } } }),
    db.notificationLog.count({ where: { templateKey: "sms_otp", status: "failed", createdAt: { gte: since } } }),
    db.notificationLog.findFirst({ where: { templateKey: "sms_otp", status: "failed" }, orderBy: { createdAt: "desc" }, select: { createdAt: true, error: true } }),
  ]);
  return {
    configured: !!key, active: !!row?.active && !!key, keyHint: key ? `•••• ${key.slice(-4)}` : null, updatedAt: row?.updatedAt ?? null,
    last30Days: { sent, failed }, lastFailure,
  };
}

export async function GET(req: NextRequest) {
  const session = await requireAdmin(req);
  if (!session) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  return NextResponse.json(await summary());
}

/** Body { active?: boolean, apiKey?: string, removeKey?: true }. */
export async function PUT(req: NextRequest) {
  const session = await requireAdmin(req);
  if (!session) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const data: { active?: boolean; keyEnc?: string | null } = {};
  const changes: string[] = [];
  if (body.removeKey === true) { data.keyEnc = null; data.active = false; changes.push("key removed, switched off"); }
  else if (typeof body.apiKey === "string") {
    const key = body.apiKey.trim();
    if (!/^[A-Za-z0-9]{16,64}$/.test(key)) return NextResponse.json({ error: "That doesn't look like a Renflair API key — copy it again from the Renflair SMS Gateway dashboard (Show → Copy Key)." }, { status: 400 });
    data.keyEnc = encryptSecret(key);
    changes.push(`key replaced (ends ${key.slice(-4)})`);
  }
  if (typeof body.active === "boolean" && body.removeKey !== true) { data.active = body.active; changes.push(`switched ${body.active ? "on" : "off"}`); }
  if (!changes.length) return NextResponse.json({ error: "Nothing to change" }, { status: 400 });
  const existing = await db.integrationConfig.findUnique({ where: { provider: SMS_PROVIDER } });
  if (data.active && !(data.keyEnc ?? existing?.keyEnc)) return NextResponse.json({ error: "Add a key before switching SMS on." }, { status: 400 });
  await db.integrationConfig.upsert({
    where: { provider: SMS_PROVIDER },
    create: { provider: SMS_PROVIDER, keyEnc: data.keyEnc ?? null, active: data.active ?? false },
    update: data,
  });
  await logAdminActivity(session.admin.id, "sms_gateway_updated", `SMS gateway (Renflair): ${changes.join("; ")}`, getClientIp(req));
  return NextResponse.json(await summary());
}

/** Body { phone, apiKey? } — texts a real test code (uses one SMS credit) with the given key, or the saved one. Works while off. */
export async function POST(req: NextRequest) {
  const session = await requireAdmin(req);
  if (!session) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  let key = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!key) {
    const row = await db.integrationConfig.findUnique({ where: { provider: SMS_PROVIDER } });
    key = row?.keyEnc ? decryptSecret(row.keyEnc) ?? "" : "";
  }
  if (!key) return NextResponse.json({ ok: false, message: "No key to test — enter one first." });
  const result = await testSmsKey(key, typeof body.phone === "string" ? body.phone : "");
  await logAdminActivity(session.admin.id, "sms_gateway_tested", `SMS gateway test: ${result.ok ? "sent" : "failed"}`, getClientIp(req));
  return NextResponse.json(result);
}

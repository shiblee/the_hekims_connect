import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUser } from "@/lib/api-auth";
import { getSetting } from "@/lib/settings";
import { PATIENT_PHONE_PURPOSE } from "@/lib/patient-phone-verify";

/** Confirms the code from phone-otp/send; registering or changing the patient's mobile then trusts it for 30 minutes. */
export async function POST(req: NextRequest) {
  const auth = await getAuthUser(req);
  if (!auth || auth.type !== "facility") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const phone = String(body.contact || "").trim();
  const code = String(body.code || "");
  if (!phone || !code) return NextResponse.json({ error: "Missing fields" }, { status: 400 });

  const otp = await db.otpCode.findFirst({
    where: { identifier: phone, purpose: PATIENT_PHONE_PURPOSE, facilityId: auth.id, used: false },
    orderBy: { createdAt: "desc" },
  });
  if (!otp) return NextResponse.json({ error: "No pending code found. Please request a new one." }, { status: 400 });
  if (new Date(otp.expiresAt).getTime() < Date.now()) {
    await db.otpCode.update({ where: { id: otp.id }, data: { used: true } });
    return NextResponse.json({ error: "Code expired. Please request a new one." }, { status: 410 });
  }
  const maxAttempts = parseInt(await getSetting("verification", "max_otp_attempts", "5"), 10);
  if (otp.attempts >= maxAttempts) {
    await db.otpCode.update({ where: { id: otp.id }, data: { used: true } });
    return NextResponse.json({ error: "Too many incorrect attempts. Please request a new code." }, { status: 429 });
  }
  if (otp.code !== code) {
    await db.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
    return NextResponse.json({ error: "Invalid code" }, { status: 400 });
  }
  await db.otpCode.update({ where: { id: otp.id }, data: { used: true, verifiedAt: new Date() } });
  return NextResponse.json({ verified: true, contact: phone });
}

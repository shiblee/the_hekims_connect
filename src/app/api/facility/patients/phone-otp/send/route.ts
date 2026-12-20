import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAuthUser } from "@/lib/api-auth";
import { generateOtp } from "@/lib/auth";
import { deliverCode } from "@/lib/otp-screen";
import { getSetting } from "@/lib/settings";
import { PATIENT_PHONE_PURPOSE } from "@/lib/patient-phone-verify";

const PHONE_PATTERN = /^[6-9]\d{9}$/;

/** Front-desk registration: texts a code to the patient's mobile. Body { contact, name? }. */
export async function POST(req: NextRequest) {
  const auth = await getAuthUser(req);
  if (!auth || auth.type !== "facility") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const phone = String(body.contact || "").trim();
  if (!PHONE_PATTERN.test(phone)) return NextResponse.json({ error: "Enter a valid 10-digit mobile number" }, { status: 400 });

  const cooldownSeconds = parseInt(await getSetting("verification", "otp_resend_cooldown_seconds", "30"), 10);
  const lastOtp = await db.otpCode.findFirst({ where: { identifier: phone, purpose: PATIENT_PHONE_PURPOSE }, orderBy: { createdAt: "desc" } });
  if (lastOtp && Date.now() - new Date(lastOtp.createdAt).getTime() < cooldownSeconds * 1000) {
    const waitSeconds = Math.ceil((cooldownSeconds * 1000 - (Date.now() - new Date(lastOtp.createdAt).getTime())) / 1000);
    return NextResponse.json({ error: `Please wait ${waitSeconds}s before requesting another code` }, { status: 429 });
  }
  await db.otpCode.updateMany({ where: { identifier: phone, purpose: PATIENT_PHONE_PURPOSE, used: false }, data: { used: true } });

  const otpValidityMinutes = await getSetting("verification", "otp_expiry_minutes", "10");
  const portalName = await getSetting("general", "portal_name", "The Hekim's Connect");
  const code = generateOtp();
  await db.otpCode.create({
    data: {
      identifier: phone, role: "patient", code, purpose: PATIENT_PHONE_PURPOSE, facilityId: auth.id,
      expiresAt: new Date(Date.now() + parseInt(otpValidityMinutes, 10) * 60 * 1000),
    },
  });
  const shown = await deliverCode({
    to: phone, code, event: "patient_phone_code",
    email: { templateKey: "patient_otp_verification", vars: { patient_name: (typeof body.name === "string" && body.name.trim()) || "there", otp_validity: otpValidityMinutes, portal_name: portalName } },
  });
  if (shown.error) return NextResponse.json({ error: shown.error }, { status: 503 });
  return NextResponse.json({ message: "Code sent to the patient's phone", contact: phone, devOtp: shown.devOtp });
}

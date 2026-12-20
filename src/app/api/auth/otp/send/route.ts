import { NextRequest, NextResponse } from "next/server";
import { codeDestination, deliverCode } from "@/lib/otp-screen";
import { db } from "@/lib/db";
import { generateOtp, normalizeContact } from "@/lib/auth";
import { getSetting } from "@/lib/settings";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { contact, role } = body;
    if (!contact) {
      return NextResponse.json({ error: "Contact is required" }, { status: 400 });
    }

    const { value: normalizedContact } = normalizeContact(contact);

    // A phone can belong to several patients (family members) — then the code isn't bound to one, and
    // verify asks which profile to open, same as login-send.
    const patientMatches = role === "patient"
      ? await db.patient.findMany({ where: { OR: [{ email: normalizedContact }, { phone: normalizedContact }] } })
      : [];
    const user = role === "facility"
      ? await db.facility.findFirst({ where: { OR: [{ email: normalizedContact }, { phone: normalizedContact }] } })
      : patientMatches[0] ?? null;
    if (!user) {
      return NextResponse.json({ error: "No account found" }, { status: 404 });
    }

    // Resend to the same place as the first code (see codeDestination).
    const identifier = await codeDestination(normalizedContact, patientMatches.length > 1 ? null : (user as { email: string | null }).email);

    const cooldownSeconds = parseInt(await getSetting("verification", "otp_resend_cooldown_seconds", "30"), 10);
    const lastOtp = await db.otpCode.findFirst({ where: { identifier }, orderBy: { createdAt: "desc" } });
    if (lastOtp && Date.now() - new Date(lastOtp.createdAt).getTime() < cooldownSeconds * 1000) {
      const waitSeconds = Math.ceil((cooldownSeconds * 1000 - (Date.now() - new Date(lastOtp.createdAt).getTime())) / 1000);
      return NextResponse.json({ error: `Please wait ${waitSeconds}s before requesting another OTP` }, { status: 429 });
    }

    // Invalidate any previous unused OTPs for this identifier before issuing a new one.
    await db.otpCode.updateMany({ where: { identifier, used: false }, data: { used: true } });

    const otpValidityMinutes = await getSetting("verification", "otp_expiry_minutes", "10");
    const code = generateOtp();
    await db.otpCode.create({
      data: {
        identifier,
        code,
        purpose: "resend",
        facilityId: role === "facility" ? user.id : undefined,
        patientId: role === "patient" && patientMatches.length === 1 ? user.id : undefined,
        expiresAt: new Date(Date.now() + parseInt(otpValidityMinutes, 10) * 60 * 1000),
      },
    });

    const portalName = await getSetting("general", "portal_name", "The Hekim's Connect");
    const nameVar = role === "facility" ? "facility_name" : "patient_name";
    const shown = await deliverCode({
      to: identifier,
      code,
      event: "otp_resent",
      email: {
        templateKey: role === "facility" ? "facility_otp_verification" : "patient_otp_verification",
        vars: { [nameVar]: role === "facility" ? (user as { facilityName: string }).facilityName : (user as { name: string }).name, otp_validity: otpValidityMinutes, portal_name: portalName },
      },
    });
    if (shown.error) return NextResponse.json({ error: shown.error }, { status: 503 });
    return NextResponse.json({
      message: "A fresh OTP has been sent",
      devOtp: shown.devOtp,
    });
  } catch (e) {
    console.error("OTP send error:", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

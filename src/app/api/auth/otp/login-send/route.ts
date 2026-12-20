import { NextRequest, NextResponse } from "next/server";
import { codeDestination, deliverCode } from "@/lib/otp-screen";
import { db } from "@/lib/db";
import { generateOtp, normalizeContact } from "@/lib/auth";
import { getSetting } from "@/lib/settings";

/** Passwordless login: sends an OTP straight to an existing account, no password required. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { contact } = body;
    let role = body.role;
    if (!contact || (role !== "facility" && role !== "patient" && role !== "staff")) {
      return NextResponse.json({ error: "Contact and role are required" }, { status: 400 });
    }

    const { value: normalizedContact } = normalizeContact(contact);

    // A phone can belong to multiple Patient rows (family members registered
    // under one mobile) — resolve all matches and only bind the OTP to a
    // specific patient when there's exactly one, same as every other role.
    const patientMatches = role === "patient"
      ? await db.patient.findMany({ where: { OR: [{ email: normalizedContact }, { phone: normalizedContact }] } })
      : [];

    // One clinic login page: a contact that isn't a facility but is a staff member signs in as staff.
    if (role === "facility") {
      const isFacility = await db.facility.findFirst({ where: { OR: [{ email: normalizedContact }, { phone: normalizedContact }] }, select: { id: true } });
      if (!isFacility && await db.staff.findFirst({ where: { OR: [{ email: normalizedContact }, { phone: normalizedContact }] }, select: { id: true } })) role = "staff";
    }

    const user = role === "facility"
      ? await db.facility.findFirst({ where: { OR: [{ email: normalizedContact }, { phone: normalizedContact }] } })
      : role === "patient"
      ? patientMatches[0] ?? null
      : await db.staff.findFirst({ where: { OR: [{ email: normalizedContact }, { phone: normalizedContact }] } });

    if (!user) {
      return NextResponse.json({ error: "No account found with this email or phone" }, { status: 404 });
    }
    if (!patientMatches.some((p) => p.active) && role === "patient") {
      return NextResponse.json({ error: "This account has been suspended. Contact support." }, { status: 403 });
    }
    if (role === "staff") {
      const clinic = await db.staff.findUnique({ where: { id: user.id }, select: { facility: { select: { active: true } } } });
      if (!clinic?.facility.active) return NextResponse.json({ error: "Your clinic's account is not active. Contact the clinic." }, { status: 403 });
    }
    if (role !== "patient" && !user.active) {
      return NextResponse.json({ error: "This account has been suspended. Contact support." }, { status: 403 });
    }

    // The code goes to what they typed (email, or phone by SMS) — see codeDestination for the SMS-off case.
    // A phone shared by several patients has no single email to fall back to, so it stays the phone.
    const identifier = await codeDestination(normalizedContact, role === "patient" && patientMatches.length > 1 ? null : (user as { email: string | null }).email);
    const displayName = role === "facility"
      ? (user as { facilityName: string }).facilityName
      : (user as { name: string }).name;
    const ambiguousPatient = role === "patient" && patientMatches.length > 1;

    const cooldownSeconds = parseInt(await getSetting("verification", "otp_resend_cooldown_seconds", "30"), 10);
    const lastOtp = await db.otpCode.findFirst({ where: { identifier, purpose: "login" }, orderBy: { createdAt: "desc" } });
    if (lastOtp && Date.now() - new Date(lastOtp.createdAt).getTime() < cooldownSeconds * 1000) {
      const waitSeconds = Math.ceil((cooldownSeconds * 1000 - (Date.now() - new Date(lastOtp.createdAt).getTime())) / 1000);
      return NextResponse.json({ error: `Please wait ${waitSeconds}s before requesting another code` }, { status: 429 });
    }

    const otpValidityMinutes = await getSetting("verification", "otp_expiry_minutes", "10");
    const code = generateOtp();
    await db.otpCode.create({
      data: {
        identifier,
        code,
        purpose: "login",
        facilityId: role === "facility" ? user.id : undefined,
        patientId: role === "patient" && !ambiguousPatient ? user.id : undefined,
        staffId: role === "staff" ? user.id : undefined,
        expiresAt: new Date(Date.now() + parseInt(otpValidityMinutes, 10) * 60 * 1000),
      },
    });

    const portalName = await getSetting("general", "portal_name", "The Hekim's Connect");
    const nameVar = role === "facility" ? "facility_name" : role === "staff" ? "staff_name" : "patient_name";
    const templateKey = role === "facility" ? "facility_otp_verification" : role === "staff" ? "staff_otp_verification" : "patient_otp_verification";
    const shown = await deliverCode({
      to: identifier,
      code,
      event: "otp_sent",
      email: { templateKey, vars: { [nameVar]: displayName, otp_validity: otpValidityMinutes, portal_name: portalName } },
    });
    if (shown.error) return NextResponse.json({ error: shown.error }, { status: 503 });
    return NextResponse.json({
      message: shown.channel === "email" ? "OTP sent to your registered email" : "OTP sent to your registered phone",
      contact: identifier,
      role,
      name: ambiguousPatient ? undefined : displayName,
      devOtp: shown.devOtp,
    });
  } catch (e) {
    console.error("OTP login-send error:", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

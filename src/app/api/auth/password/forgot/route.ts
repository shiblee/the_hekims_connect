import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { generateOtp, normalizeContact } from "@/lib/auth";
import { codeDestination, deliverCode } from "@/lib/otp-screen";
import { getSetting } from "@/lib/settings";

/**
 * Forgot password, step 1: sends a reset code to the email (by email) or phone (by SMS) the person typed.
 * Body { contact, role: "facility" | "patient" }. Staff have no password — they're told to use a one-time code.
 * Step 2 is /api/auth/password/reset.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { contact, role } = body;
    if (!contact || typeof contact !== "string" || (role !== "facility" && role !== "patient")) {
      return NextResponse.json({ error: "Contact and role are required" }, { status: 400 });
    }
    const { value: normalizedContact } = normalizeContact(contact);
    const where = { OR: [{ email: normalizedContact }, { phone: normalizedContact }] };

    let name: string;
    let accountId: string | undefined;
    let accountEmail: string | null = null;
    if (role === "facility") {
      const facility = await db.facility.findFirst({ where });
      if (!facility) {
        if (await db.staff.findFirst({ where, select: { id: true } })) {
          return NextResponse.json({ error: "Staff members don't have a password — sign in with a one-time code instead.", staff: true }, { status: 409 });
        }
        return NextResponse.json({ error: "No account found with this email or phone" }, { status: 404 });
      }
      if (!facility.active) return NextResponse.json({ error: "This account has been suspended. Contact support." }, { status: 403 });
      name = facility.facilityName;
      accountId = facility.id;
      accountEmail = facility.email;
    } else {
      // Family members can share one phone; the new password is then set on each of their profiles.
      const patients = (await db.patient.findMany({ where })).filter((p) => p.active);
      if (!patients.length) return NextResponse.json({ error: "No account found with this email or phone" }, { status: 404 });
      name = patients.length === 1 ? patients[0].name : "there";
      accountId = patients.length === 1 ? patients[0].id : undefined;
      accountEmail = patients.length === 1 ? patients[0].email : null;
    }

    // A typed phone gets the code by SMS only while SMS is on; otherwise an account with an email gets it there,
    // because a code shown on screen would let anyone who knows the phone reset the password.
    const identifier = await codeDestination(normalizedContact, accountEmail);

    const cooldownSeconds = parseInt(await getSetting("verification", "otp_resend_cooldown_seconds", "30"), 10);
    const lastOtp = await db.otpCode.findFirst({ where: { identifier, purpose: "password_reset", role }, orderBy: { createdAt: "desc" } });
    if (lastOtp && Date.now() - new Date(lastOtp.createdAt).getTime() < cooldownSeconds * 1000) {
      const waitSeconds = Math.ceil((cooldownSeconds * 1000 - (Date.now() - new Date(lastOtp.createdAt).getTime())) / 1000);
      return NextResponse.json({ error: `Please wait ${waitSeconds}s before requesting another code` }, { status: 429 });
    }

    // Only the newest reset code works.
    await db.otpCode.updateMany({ where: { identifier, purpose: "password_reset", role, used: false }, data: { used: true } });

    const otpValidityMinutes = await getSetting("verification", "otp_expiry_minutes", "10");
    const portalName = await getSetting("general", "portal_name", "The Hekim's Connect");
    const code = generateOtp();
    await db.otpCode.create({
      data: {
        identifier,
        role,
        code,
        purpose: "password_reset",
        facilityId: role === "facility" ? accountId : undefined,
        patientId: role === "patient" ? accountId : undefined,
        expiresAt: new Date(Date.now() + parseInt(otpValidityMinutes, 10) * 60 * 1000),
      },
    });

    const nameVar = role === "facility" ? "facility_name" : "patient_name";
    const shown = await deliverCode({
      to: identifier,
      code,
      event: "password_reset_code",
      email: {
        templateKey: role === "facility" ? "facility_otp_verification" : "patient_otp_verification",
        vars: { [nameVar]: name, otp_validity: otpValidityMinutes, portal_name: portalName },
      },
    });
    if (shown.error) return NextResponse.json({ error: shown.error }, { status: 503 });
    return NextResponse.json({
      message: shown.channel === "email" ? "Reset code sent to your email" : "Reset code sent to your phone",
      contact: identifier,
      channel: shown.channel,
      devOtp: shown.devOtp,
    });
  } catch (e) {
    console.error("Forgot password error:", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

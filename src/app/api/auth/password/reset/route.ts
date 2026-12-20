import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, isSecurePassword, normalizeContact } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { logClinicEventRaw } from "@/lib/clinic-audit";
import { getClientIp } from "@/lib/request-info";
import { maskPhone } from "@/lib/sms";

/**
 * Forgot password, step 2: checks the reset code from /api/auth/password/forgot and sets the new password.
 * Body { contact, role, code, password }. Clears any lockout; open sessions are recorded as ended.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const { contact, role, code, password } = body;
    if (!contact || !code || typeof password !== "string" || (role !== "facility" && role !== "patient")) {
      return NextResponse.json({ error: "Missing fields" }, { status: 400 });
    }
    if (!isSecurePassword(password)) {
      return NextResponse.json({ error: "Password must be at least 8 characters with one uppercase letter and one number" }, { status: 400 });
    }
    const { value: normalizedContact } = normalizeContact(String(contact));

    const otp = await db.otpCode.findFirst({
      where: { identifier: normalizedContact, purpose: "password_reset", role, used: false },
      orderBy: { createdAt: "desc" },
    });
    if (!otp) return NextResponse.json({ error: "No pending verification found. Please request a new OTP." }, { status: 400 });
    if (new Date(otp.expiresAt).getTime() < Date.now()) {
      await db.otpCode.update({ where: { id: otp.id }, data: { used: true } });
      return NextResponse.json({ error: "OTP expired. Please request a new one." }, { status: 410 });
    }
    const maxAttempts = parseInt(await getSetting("verification", "max_otp_attempts", "5"), 10);
    if (otp.attempts >= maxAttempts) {
      await db.otpCode.update({ where: { id: otp.id }, data: { used: true } });
      return NextResponse.json({ error: "Too many incorrect attempts. Please request a new OTP." }, { status: 429 });
    }
    if (otp.code !== String(code)) {
      await db.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      return NextResponse.json({ error: "Invalid verification code" }, { status: 400 });
    }

    const hash = hashPassword(password);
    const now = new Date();
    const ip = getClientIp(req);
    const where = { OR: [{ email: normalizedContact }, { phone: normalizedContact }] };

    if (role === "facility") {
      const facility = otp.facilityId ? await db.facility.findUnique({ where: { id: otp.facilityId } }) : null;
      if (!facility || !facility.active) return NextResponse.json({ error: "This account has been suspended. Contact support." }, { status: 403 });
      await db.facility.update({ where: { id: facility.id }, data: { password: hash, failedLoginAttempts: 0, lockedUntil: null } });
      await db.userSession.updateMany({ where: { facilityId: facility.id, staffId: null, logoutAt: null }, data: { logoutAt: now, logoutType: "password_reset" } });
      await logClinicEventRaw({ facilityId: facility.id, actorType: "facility", actorId: facility.id, actorName: `${facility.facilityName} (owner)`, action: "auth.password_reset", summary: "Password reset with a one-time code", ip });
    } else {
      const ids = otp.patientId ? [otp.patientId] : (await db.patient.findMany({ where, select: { id: true, active: true } })).filter((p) => p.active).map((p) => p.id);
      if (!ids.length) return NextResponse.json({ error: "This account has been suspended. Contact support." }, { status: 403 });
      await db.patient.updateMany({ where: { id: { in: ids } }, data: { password: hash, failedLoginAttempts: 0, lockedUntil: null } });
      await db.userSession.updateMany({ where: { patientId: { in: ids }, logoutAt: null }, data: { logoutAt: now, logoutType: "password_reset" } });
    }

    await db.otpCode.update({ where: { id: otp.id }, data: { used: true, verifiedAt: now } });
    await db.notificationLog.create({ data: { recipient: normalizedContact.includes("@") ? normalizedContact : maskPhone(normalizedContact), status: "verified", event: "password_reset" } });
    return NextResponse.json({ success: true, message: "Password changed — sign in with your new password." });
  } catch (e) {
    console.error("Reset password error:", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

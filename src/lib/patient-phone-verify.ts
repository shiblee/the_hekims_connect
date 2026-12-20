import { db } from "@/lib/db";

/**
 * Front-desk patient registration: the patient's mobile is confirmed with a one-time code
 * (purpose "patient_phone", sent by SMS) before a new patient is saved or a patient's mobile is changed.
 * A number that a verified patient already uses (e.g. a parent registering a child) needs no new code.
 */
export const PATIENT_PHONE_PURPOSE = "patient_phone";
/** How long a confirmed code lets the clinic save the patient. */
const VERIFIED_FOR_MS = 30 * 60 * 1000;

export async function phoneAlreadyVerified(phone: string): Promise<boolean> {
  return !!(await db.patient.findFirst({ where: { phone, verified: true }, select: { id: true } }));
}

/** True when this clinic confirmed a code for this phone in the last 30 minutes. */
export async function phoneRecentlyVerified(phone: string, facilityId: string): Promise<boolean> {
  const otp = await db.otpCode.findFirst({
    where: { identifier: phone, purpose: PATIENT_PHONE_PURPOSE, facilityId, verifiedAt: { not: null } },
    orderBy: { verifiedAt: "desc" },
    select: { verifiedAt: true },
  });
  return !!otp?.verifiedAt && Date.now() - otp.verifiedAt.getTime() <= VERIFIED_FOR_MS;
}

/** Either check passes — the number is proven to belong to this patient or their family. */
export async function phoneVerifiedForClinic(phone: string, facilityId: string): Promise<boolean> {
  return (await phoneAlreadyVerified(phone)) || (await phoneRecentlyVerified(phone, facilityId));
}

export const VERIFY_PHONE_FIRST = "Verify the patient's mobile number first — send the code and enter it.";

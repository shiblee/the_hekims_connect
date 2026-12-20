import { getSetting } from "@/lib/settings";
import { isEmailLike } from "@/lib/auth";
import { sendTemplatedEmail } from "@/lib/notifications";
import { getSmsKey, sendOtpSms } from "@/lib/sms";

/**
 * Sends a one-time code to an email address (templated email) or a phone (SMS gateway), and decides
 * whether the code may also be shown (and auto-filled) on screen:
 *  - Delivered by email or SMS: never shown — only whoever holds that inbox or phone knows it.
 *  - Phone, SMS gateway off or without a key (Admin → Settings → SMS Gateway): shown, as before.
 *  - Phone, SMS gateway on but the text failed: an error, never shown.
 *  - Email, NOT delivered: shown while "Email codes by email only" (Settings → General → Verification)
 *    is off; once it is on, the person gets an error instead. Turn it on after Amazon SES leaves
 *    sandbox mode, or unverified addresses can't sign in.
 */
export async function deliverCode(opts: {
  to: string;
  code: string;
  event: string;
  email: { templateKey: string; vars: Record<string, string> };
}): Promise<{ channel: "email" | "sms"; devOtp?: string; error?: string }> {
  if (!isEmailLike(opts.to)) {
    const sms = await sendOtpSms({ phone: opts.to, code: opts.code, event: opts.event });
    if (sms.delivery === "sent") return { channel: "sms" };
    if (sms.delivery === "not_configured") return { channel: "sms", devOtp: opts.code };
    return { channel: "sms", error: "We couldn't send the code to this phone number. Check it and try again, or contact support." };
  }
  const result = await sendTemplatedEmail({ templateKey: opts.email.templateKey, to: opts.to, vars: { ...opts.email.vars, otp: opts.code }, event: opts.event });
  if (result.delivery === "sent") return { channel: "email" };
  const strict = (await getSetting("verification", "email_code_only", "false")) === "true";
  return strict
    ? { channel: "email", error: "We couldn't send the code to this email address. Check it and try again, or contact support." }
    : { channel: "email", devOtp: opts.code };
}

/**
 * Where an existing account's code goes. A typed email gets it there. A typed phone gets it by SMS only
 * while the gateway is on; while it's off the code would be shown on screen, so an account that has an
 * email gets it by email instead (as before SMS existed) — otherwise anyone who knows the phone could sign in.
 */
export async function codeDestination(typed: string, accountEmail: string | null | undefined): Promise<string> {
  if (isEmailLike(typed) || !accountEmail) return typed;
  return (await getSmsKey()).active ? typed : accountEmail;
}

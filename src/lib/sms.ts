import { db } from "@/lib/db";
import { decryptSecret } from "@/lib/secret-crypto";
import { indianMobile, maskPhone } from "@/lib/phone";

export { indianMobile, maskPhone };

/**
 * SMS gateway (Renflair, India +91 only) for one-time codes. The API key lives encrypted in
 * IntegrationConfig (provider "renflair_sms"), set in Admin → Settings → SMS Gateway.
 * Renflair sends its own fixed OTP message; we only pass the number and the code.
 */
export const SMS_PROVIDER = "renflair_sms";
const ENDPOINT = "https://sms.renflair.in/V1.php";

export async function getSmsKey(): Promise<{ key: string | null; active: boolean }> {
  const row = await db.integrationConfig.findUnique({ where: { provider: SMS_PROVIDER } });
  const key = row?.keyEnc ? decryptSecret(row.keyEnc) : null;
  return { key, active: !!row?.active && !!key };
}

type RawResult = { ok: true } | { ok: false; reason: string };

/** One call to Renflair. Success is only what Renflair calls SUCCESS; anything else is a failure with its message. */
async function callGateway(key: string, mobile: string, code: string): Promise<RawResult> {
  const url = `${ENDPOINT}?${new URLSearchParams({ API: key, PHONE: mobile, OTP: code })}`;
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    let body: { status?: string; message?: string } = {};
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    if (String(body.status ?? "").toUpperCase() === "SUCCESS") return { ok: true };
    return { ok: false, reason: body.message || `Gateway answered HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ""}` };
  } catch (e) {
    return { ok: false, reason: e instanceof Error && e.name === "TimeoutError" ? "The SMS gateway didn't answer in time" : "Couldn't reach the SMS gateway" };
  }
}

export type SmsDelivery = "sent" | "not_configured" | "failed";

/**
 * Texts a one-time code. "not_configured" = no key or switched off (nothing is sent, nothing charged).
 * Every attempt is written to Notification History with the number masked and never the code.
 */
export async function sendOtpSms(opts: { phone: string; code: string; event?: string }): Promise<{ delivery: SmsDelivery; error?: string }> {
  const { key, active } = await getSmsKey();
  if (!key || !active) return { delivery: "not_configured" };
  const mobile = indianMobile(opts.phone);
  const result: RawResult = mobile ? await callGateway(key, mobile, opts.code) : { ok: false, reason: "Not a 10-digit Indian mobile number" };
  await db.notificationLog.create({
    data: {
      recipient: maskPhone(opts.phone),
      templateKey: "sms_otp",
      subject: "SMS one-time code",
      status: result.ok ? "sent" : "failed",
      event: opts.event,
      error: result.ok ? undefined : result.reason,
    },
  });
  return result.ok ? { delivery: "sent" } : { delivery: "failed", error: result.reason };
}

/** Admin "Test": sends a real code (one SMS credit) to the given number with the given or saved key. */
export async function testSmsKey(key: string, phone: string): Promise<{ ok: boolean; message: string }> {
  const mobile = indianMobile(phone);
  if (!mobile) return { ok: false, message: "Enter a 10-digit Indian mobile number to receive the test code." };
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const result = await callGateway(key, mobile, code);
  return result.ok
    ? { ok: true, message: `Test code ${code} sent to ${maskPhone(mobile)}. If it arrives with this number, SMS is working.` }
    : { ok: false, message: `Not sent: ${result.reason}` };
}

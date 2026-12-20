/** A stored phone ("98765 43210", "+91 98765-43210", "098765…") → the 10-digit Indian mobile, or null. */
export function indianMobile(phone: string): string | null {
  let d = phone.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

/** For logs and messages: "••••••3210". */
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, "");
  return d.length >= 4 ? `••••••${d.slice(-4)}` : "••••";
}

import { NextRequest, NextResponse } from "next/server";
import { getAuthUser } from "@/lib/api-auth";
import { phoneAlreadyVerified } from "@/lib/patient-phone-verify";

const PHONE_PATTERN = /^[6-9]\d{9}$/;

/** GET ?phone= — whether this mobile already belongs to a verified patient (then registration needs no new code). */
export async function GET(req: NextRequest) {
  const auth = await getAuthUser(req);
  if (!auth || auth.type !== "facility") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const phone = (req.nextUrl.searchParams.get("phone") || "").trim();
  if (!PHONE_PATTERN.test(phone)) return NextResponse.json({ alreadyVerified: false });
  return NextResponse.json({ alreadyVerified: await phoneAlreadyVerified(phone) });
}

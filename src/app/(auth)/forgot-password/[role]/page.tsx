import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ForgotPassword } from "@/components/auth/auth-screens";

export const metadata: Metadata = {
  title: "Reset Password | The Hekim's Connect",
  description: "Get a one-time code by email or SMS and choose a new password.",
};

export default async function ForgotPasswordPage({ params }: { params: Promise<{ role: string }> }) {
  const { role } = await params;
  if (role !== "facility" && role !== "patient") notFound();
  return <ForgotPassword role={role} />;
}

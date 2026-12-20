"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, KeyRound, Loader2, MessageSquare, Send, Trash2, XCircle } from "lucide-react";
import { adminApi } from "@/lib/admin-api";
import { cn, formatDateTime } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { FloatingField } from "@/components/shared/floating-field";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface State {
  configured: boolean; active: boolean; keyHint: string | null; updatedAt: string | null;
  last30Days: { sent: number; failed: number }; lastFailure: { createdAt: string; error: string | null } | null;
}

const USES = [
  "Clinic registration — verifying the clinic's phone",
  "Patient registration — verifying the patient's phone",
  "Clinic, staff and patient sign-in — the one-time code after the password, and “OTP only” sign-in",
  "Forgot password — the reset code",
  "Adding or changing a staff member's phone (clinic Team page and Admin → Staff)",
];

/** Admin → Settings → Notifications → SMS Gateway: the Renflair key, its switch, a test send and recent results. */
export function SmsGatewayTab() {
  const [s, setS] = useState<State | null>(null);
  const [key, setKey] = useState("");
  const [testPhone, setTestPhone] = useState("");
  const [busy, setBusy] = useState<"" | "toggle" | "save" | "test" | "remove">("");
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const load = useCallback(() => adminApi.get<State>("/api/admin/integrations/sms").then(setS).catch(() => toast.error("Couldn't load the SMS gateway settings")), []);
  useEffect(() => { load(); }, [load]);

  const put = async (body: Record<string, unknown>, kind: typeof busy, done: string) => {
    setBusy(kind);
    try { setS(await adminApi.put<State>("/api/admin/integrations/sms", body)); toast.success(done); return true; }
    catch (e) { toast.error(e instanceof Error ? e.message : "Not saved"); return false; }
    finally { setBusy(""); }
  };

  const runTest = async () => {
    setBusy("test"); setTest(null);
    try { setTest(await adminApi.post<{ ok: boolean; message: string }>("/api/admin/integrations/sms", { phone: testPhone, ...(key.trim() ? { apiKey: key.trim() } : {}) })); }
    catch { setTest({ ok: false, message: "The test couldn't run." }); }
    finally { setBusy(""); }
  };

  if (!s) return <Card className="p-6"><div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading SMS gateway…</div></Card>;
  const status = !s.configured ? { label: "No key", cls: "border-border bg-muted text-muted-foreground" } : s.active ? { label: "On", cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" } : { label: "Off", cls: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400" };

  return (
    <Card className="min-w-0 gap-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary"><MessageSquare className="h-5 w-5" /></div>
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 font-serif text-lg font-semibold">SMS Gateway (Renflair) <span className={cn("rounded-full border px-2 py-0.5 font-sans text-[11px] font-medium", status.cls)}>{status.label}</span></h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Texts one-time codes to Indian (+91) mobile numbers. Each code uses one SMS credit from your Renflair balance.</p>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium">
          Send codes by SMS
          <Switch checked={s.active} disabled={!s.configured || !!busy} onCheckedChange={(v) => put({ active: v }, "toggle", v ? "SMS switched on — phone codes are now texted" : "SMS switched off — phone codes show on screen again")} />
        </label>
      </div>

      <div className={cn("rounded-lg border px-3 py-2 text-sm", s.active ? "border-emerald-500/30 bg-emerald-500/5" : "border-amber-500/30 bg-amber-500/5")}>
        {s.active
          ? "On: codes for phone numbers are sent by SMS and never shown on screen. If a text can't be sent, the person sees an error and can try again."
          : "Off: codes for phone numbers are shown on screen (demo mode), so anyone who types a phone number can see its code. Switch on once the test below works."}
      </div>

      <div className="grid gap-3 border-t border-border pt-5 lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="space-y-1.5">
          <FloatingField id="smsKey" type="text" autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" style={{ WebkitTextSecurity: "disc" } as React.CSSProperties} label={s.configured ? `Replace API key (saved key ${s.keyHint})` : "Renflair API key"} value={key} onChange={(e) => { setKey(e.target.value); setTest(null); }} />
          <p className="text-xs text-muted-foreground">
            <KeyRound className="mb-0.5 mr-1 inline h-3 w-3" />
            {s.configured ? <>Stored encrypted; only the last 4 characters are ever shown.{s.updatedAt && ` Last changed ${formatDateTime(s.updatedAt)}.`}</> : "In the Renflair dashboard open SMS Gateway → API Key → Show → Copy Key, then paste it here."}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <Button disabled={!!busy || !key.trim()} onClick={async () => { if (await put({ apiKey: key.trim() }, "save", s.configured ? "API key replaced" : "API key saved")) setKey(""); }}>{busy === "save" && <Loader2 className="h-4 w-4 animate-spin" />} {s.configured ? "Replace key" : "Save key"}</Button>
          {s.configured && <Button variant="ghost" className="text-destructive hover:text-destructive" disabled={!!busy} onClick={() => setConfirmRemove(true)}><Trash2 className="h-4 w-4" /> Remove</Button>}
        </div>
      </div>

      <div className="space-y-2 border-t border-border pt-5">
        <p className="text-sm font-medium">Send a test code</p>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,320px)_auto]">
          <FloatingField id="smsTestPhone" type="tel" inputMode="numeric" label="Your mobile number (10 digits)" value={testPhone} onChange={(e) => { setTestPhone(e.target.value.replace(/[^\d+\s-]/g, "")); setTest(null); }} />
          <Button variant="outline" className="h-12" disabled={!!busy || (!key.trim() && !s.configured) || testPhone.replace(/\D/g, "").length < 10} onClick={runTest}>
            {busy === "test" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send test SMS{key.trim() ? " with this key" : ""}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Uses one SMS credit. Works while the switch is off, so you can check the key first.</p>
        {test && <p className={cn("flex items-start gap-1.5 text-sm", test.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>{test.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" />}{test.message}</p>}
      </div>

      <div className="space-y-1 border-t border-border pt-5 text-sm">
        <p className="font-medium">Last 30 days</p>
        <p className="text-muted-foreground">{s.last30Days.sent} code{s.last30Days.sent === 1 ? "" : "s"} texted · {s.last30Days.failed} failed (test sends not counted). Each send is listed in Notification History (number masked, code never stored there).</p>
        {s.lastFailure && <p className="text-xs text-destructive">Last failure {formatDateTime(s.lastFailure.createdAt)}: {s.lastFailure.error ?? "unknown reason"}</p>}
      </div>

      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground/80">Where codes are texted</summary>
        <ul className="mt-1.5 list-disc space-y-0.5 ps-5">{USES.map((u) => <li key={u}>{u}</li>)}</ul>
        <p className="mt-1.5">Codes for email addresses still go by email (Email Configuration).</p>
      </details>

      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the Renflair API key?</AlertDialogTitle>
            <AlertDialogDescription>The key is deleted from the platform and SMS switches off — phone codes show on screen again. You can add a key again at any time.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-white hover:bg-destructive/90" disabled={!!busy} onClick={async (e) => { e.preventDefault(); if (await put({ removeKey: true }, "remove", "API key removed — SMS switched off")) setConfirmRemove(false); }}>
              {busy === "remove" && <Loader2 className="h-4 w-4 animate-spin" />} Remove key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

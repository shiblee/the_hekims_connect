"use client";

import { useAppStore } from "@/lib/store";
import { useValueLabel } from "@/lib/i18n/use-date-locale";
import { useTranslations } from "next-intl";
import { FeeAmountFields, newPaymentKey, useFeesAndModes } from "@/components/facility/payments/payment-dialog";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { EntityAvatar } from "@/components/shared/entity-avatar";
import { cn } from "@/lib/utils";
import { formatAge, ageFromDob, daysAgo, estimateDobFromAgeValue, type AgeUnit } from "@/lib/age";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { SelectItem } from "@/components/ui/select";
import { FloatingField, FloatingSelect, FloatingSplitField, FieldError, FloatingMultiSelect, FloatingTextarea } from "@/components/shared/floating-field";
import { FloatingCombobox } from "@/components/shared/combobox";
import { PatientStageTracker, PATIENT_JOURNEY_STEPS } from "@/components/facility/views/patient-stage-tracker";
import { InlineNotice, NoticeSlot, useNotice, type Notice } from "@/components/shared/inline-notice";
import { searchEntries } from "@/lib/complaint-search";
import { canRequestNew, complaintResults, pickableComplaints, recordUnlistedTerm, requestNewComplaint, useComplaintPickerText, type ComplaintConfigResponse, type PickComplaint } from "@/components/facility/complaint-picker";
import { SectionHeading } from "@/components/shared/section-heading";
import { setFlash } from "@/lib/flash";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Search, Loader2, UserPlus, PartyPopper, ChevronLeft, X, History, IdCard, User, Contact, QrCode,
  BriefcaseMedical, Plus, TriangleAlert, Leaf, Pill, PersonStanding, Accessibility,
  Bookmark, ArrowRight, Save, RotateCw, ChevronRight, ShieldCheck, Check,
} from "lucide-react";
import { useInlineContactVerify, InlineVerifyBox } from "@/components/shared/inline-contact-verify";
import QRCode from "qrcode";

// 10-digit Indian mobile number, no leading 0/+91 — matches the backend's
// own validation on save so a bad number is caught here instead of round-tripping.
const PHONE_PATTERN = /^[6-9]\d{9}$/;

// A message shown in place on the form, optionally with a retry action.
// `kind` marks notices that resolve themselves as the form is corrected.
type ActionNotice = Notice & { retry?: () => void; retryLabel?: string; kind?: "fields" | "missing" };

const FIELD_LABELS: Record<string, string> = { name: "f_name", phone: "f_phone", emergencyContact: "f_emergency" };

/** Scrolls a field (or a section) into view and puts the cursor in it. */
function jumpTo(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  const target = el.matches("input, button, textarea, [tabindex]") ? el : el.querySelector<HTMLElement>("input, button, textarea");
  target?.focus({ preventScroll: true });
  // Brief highlight so the eye lands on the right spot after the scroll.
  const ring = ["ring-2", "ring-amber-500/60", "ring-offset-4", "ring-offset-card", "rounded-lg", "transition-shadow"];
  el.classList.add(...ring);
  setTimeout(() => el.classList.remove(...ring), 1800);
}

interface MetaSections {
  [key: string]: { label: string; options: string[] };
}

interface Candidate {
  id: string; patientCode: string | null; name: string; titlePrefix: string | null;
  relationship: string | null; gender: string | null; dob: string | null; dobApprox?: boolean;
  maritalStatus: string | null; phone: string | null; email: string | null; avatarColor: string; photo?: string | null;
  address: string | null; state: string | null; city: string | null;
  emergencyContact: string | null; emergencyContactName: string | null;
  lastVisitAt: string | null; matchScore?: number;
  /** Registered at another clinic — found by exact match; linkPass lets this clinic start a visit. */
  otherClinic?: boolean; linkPass?: string;
}

interface Doctor { id: string; name: string; staffCode: string; designation: string | null }

// `pending` = this clinic's own entry still waiting for Admin review (id "req:…").
interface AllergyOption { id: string; label: string; synonyms?: string; pending?: boolean }
interface MedicationOption { id: string; kind: string; label: string; synonyms?: string; pending?: boolean }
interface MedicationEntry { label: string; kind: "supplement" | "medication" }

const ONSET_OPTIONS = [
  { value: "<24h", key: "today" },
  { value: "1-7d", key: "week" },
  { value: ">1m", key: "long" },
];

interface Result {
  patientLabel: string;
  patientCode: string;
  visitId: string;
  visitCode: string;
  doctorName?: string;
  paymentRecorded: { amount: string; mode: string } | null;
}

const emptyFormFields = {
  titlePrefix: "", name: "", relationship: "Self", gender: "",
  approxAge: "", ageUnit: "Years", maritalStatus: "", phone: "",
  emergencyContact: "", emergencyContactName: "", address: "",
};

// Normalized fingerprint of every field the reopened edit flow can touch —
// compared against the snapshot taken right after load/save to drive the
// unsaved-changes guard. Pure/stateless so it can run both at prefill time
// (from the just-fetched values) and on every render (from live state).
interface RegistrationSnapshotFields {
  titlePrefix: string; name: string; relationship: string; gender: string; approxAge: string; ageUnit: string;
  maritalStatus: string; phone: string; emergencyContact: string; emergencyContactName: string; address: string;
  cityState: string; doctorId: string; chiefComplaintIds: string[]; narrative: string; onsetTimeline: string;
  allergies: string[]; medications: MedicationEntry[]; mobility: string; amount: string; paymentMode: string;
}
const buildRegistrationSnapshot = (f: RegistrationSnapshotFields) => JSON.stringify(f);

const MALE_RELATIONS = /\b(son|father|brother|husband|grand ?father|grand ?son|uncle|nephew|boy)\b/i;
const FEMALE_RELATIONS = /\b(daughter|mother|sister|wife|grand ?mother|grand ?daughter|aunt|niece|girl)\b/i;
/** The gender option a relationship implies (Son → Male, Mother → Female); null for Self, Spouse, Other and the like. */
function genderForRelationship(relationship: string, options: string[]): string | null {
  const want = FEMALE_RELATIONS.test(relationship) ? "female" : MALE_RELATIONS.test(relationship) ? "male" : null;
  return want ? options.find((o) => o.toLowerCase() === want) ?? null : null;
}

export function PatientRegistrationWizard({ visitId, patientId }: { visitId?: string; patientId?: string } = {}) {
  const router = useRouter();
  const t = useTranslations("clinic.register");
  const tc = useTranslations("common");
  const vl = useValueLabel();
  const goToPatients = () => router.push("/facility/patients");
  // Reopened either for one specific visit (doctor's "Edit Registration" link)
  // or for a patient (clicking them on the Patients list) — the latter
  // resolves to that patient's latest visit once loaded, below.
  const directEntry = !!visitId || !!patientId;
  const [resolvedVisitId, setResolvedVisitId] = useState<string | undefined>(visitId);
  const visitEditMode = !!resolvedVisitId;
  const [loadingVisit, setLoadingVisit] = useState(directEntry);

  const [meta, setMeta] = useState<MetaSections>({});
  const [defaults, setDefaults] = useState({ state: "", city: "" });
  const [doctors, setDoctors] = useState<Doctor[]>([]);

  // Identify
  const [searchMobile, setSearchMobile] = useState("");
  const [searchName, setSearchName] = useState("");
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);

  // Whether the Patient Details section is open at all, and whether it's
  // editing a pre-filled existing patient vs. a blank new one.
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [lastVisitAt, setLastVisitAt] = useState<string | null>(null);
  const [linkPass, setLinkPass] = useState<string | null>(null);

  // Patient details form
  const [titlePrefix, setTitlePrefix] = useState(emptyFormFields.titlePrefix);
  const [name, setName] = useState(emptyFormFields.name);
  const [relationship, setRelationship] = useState(emptyFormFields.relationship);
  const [gender, setGender] = useState(emptyFormFields.gender);
  const [approxAge, setApproxAge] = useState(emptyFormFields.approxAge);
  const [ageUnit, setAgeUnit] = useState(emptyFormFields.ageUnit);
  const [maritalStatus, setMaritalStatus] = useState(emptyFormFields.maritalStatus);
  const [phone, setPhone] = useState(emptyFormFields.phone);
  // The mobile is confirmed with a texted code before a new patient is saved or the number changes;
  // the saved number of an existing patient, or one a verified patient already uses, needs none.
  const [originalPhone, setOriginalPhone] = useState("");
  const [familyVerified, setFamilyVerified] = useState<string | null>(null);
  const phoneIv = useInlineContactVerify(api, "/api/facility/patients/phone-otp/send", "/api/facility/patients/phone-otp/verify");
  const [emergencyContact, setEmergencyContact] = useState(emptyFormFields.emergencyContact);
  const [emergencyContactName, setEmergencyContactName] = useState(emptyFormFields.emergencyContactName);
  const [address, setAddress] = useState(emptyFormFields.address);
  const [cityState, setCityState] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const clearFieldError = (key: string) => setFieldErrors((prev) => (prev[key] ? { ...prev, [key]: "" } : prev));
  // On-screen messages (no pop-ups): each sits next to what it's about.
  const [loadNotice, setLoadNotice] = useState<ActionNotice | null>(null);
  const [searchNotice, setSearchNotice] = useState<(ActionNotice & { empty?: boolean }) | null>(null);
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);
  const [printNotice, setPrintNotice] = useState<Notice | null>(null);

  // Doctor
  const [doctorId, setDoctorId] = useState("");

  // Chief Complaint (front-desk intake)
  const [complaintOptions, setComplaintOptions] = useState<PickComplaint[]>([]);
  const [frequentComplaints, setFrequentComplaints] = useState<string[]>([]);
  const complaintNotice = useNotice();
  const cp = useComplaintPickerText();
  const [chiefComplaintIds, setChiefComplaintIds] = useState<string[]>([]);
  const [complaintSearch, setComplaintSearch] = useState("");
  const [narrative, setNarrative] = useState("");
  const [onsetTimeline, setOnsetTimeline] = useState("");
  const [allergyOptions, setAllergyOptions] = useState<AllergyOption[]>([]);
  const [medicationOptions, setMedicationOptions] = useState<MedicationOption[]>([]);
  const [allergies, setAllergies] = useState<string[]>([]);
  const [allergyInput, setAllergyInput] = useState("");
  const [medications, setMedications] = useState<MedicationEntry[]>([]);
  const [medicationInput, setMedicationInput] = useState("");
  // Unani = Meta → Unani Medicine; Allopathic = Meta → Allopathic Medicine.
  const [medicationTab, setMedicationTab] = useState<"supplement" | "medication">("supplement");
  const [mobility, setMobility] = useState("");

  // Payment (optional)
  const [amount, setAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState("");
  // Fee list + reason when the amount differs; one-time key so a double submit can't charge twice.
  const [feeId, setFeeId] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [paymentKey, setPaymentKey] = useState(newPaymentKey);
  const { fees: feeList } = useFeesAndModes();
  const canCollect = useAppStore((st) => !(st.staff && st.permissions !== null) || (st.permissions ?? []).includes("payments"));
  const [existingPayment, setExistingPayment] = useState<{ amount: number; mode: string } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  // Unsaved-edits guard for the reopened edit flow (directEntry) — a doctor
  // reaching this page from the Clinical Record's stepper mid-visit must
  // never lose typed-but-unsaved changes by navigating away. `savedSnapshotRef`
  // holds the last loaded-or-saved field values; null until a prefill/save
  // has actually run, so the guard stays off until there's something to lose.
  const savedSnapshotRef = useRef<string | null>(null);
  const [unsavedDialogOpen, setUnsavedDialogOpen] = useState(false);
  const pendingNavRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    api.get<{ sections: MetaSections; patientDefaults: { state: string; city: string } }>("/api/facility/metadata")
      .then((res) => {
        setMeta(res.sections || {});
        const d = res.patientDefaults || { state: "", city: "" };
        setDefaults(d);
        setCityState((cs) => cs || (d.city && d.state ? `${d.city}, ${d.state}` : ""));
      })
      .catch(() => {});
    api.get<{ staff: Doctor[] }>("/api/facility/staff?employeeType=Hakim%20(Unani%20Physician)&active=true")
      .then((res) => setDoctors(res.staff || []))
      .catch(() => {});
    api.get<ComplaintConfigResponse>("/api/facility/screening/config")
      .then((res) => {
        const opts = pickableComplaints(res);
        // Keep any unlisted complaint already on this visit (it may have been loaded first).
        setComplaintOptions((prev) => [...opts, ...prev.filter((p) => p.pending && !opts.some((o) => o.id === p.id))]);
        setFrequentComplaints(res.frequent || []);
      })
      .catch(() => {});
    api.get<{ allergies: AllergyOption[]; pending?: { id: string; term: string }[] }>("/api/facility/allergies")
      .then((res) => setAllergyOptions([...(res.allergies || []), ...(res.pending || []).map((r) => ({ id: `req:${r.id}`, label: r.term, pending: true }))]))
      .catch(() => {});
    api.get<{ medications: MedicationOption[]; pending?: { id: string; term: string; kind: string | null }[] }>("/api/facility/medications")
      .then((res) => setMedicationOptions([...(res.medications || []), ...(res.pending || []).map((r) => ({ id: `req:${r.id}`, kind: r.kind || "supplement", label: r.term, pending: true }))]))
      .catch(() => {});
  }, []);

  // Shared prefill — pre-fills every field from a visit's existing
  // registration data, used by both re-entry paths below.
  const applyRegistrationPrefill = (res: {
    patient: {
      id: string; patientCode: string; name: string; titlePrefix: string | null; relationship: string | null;
      gender: string | null; dob: string | null; dobApprox: boolean; maritalStatus: string | null; phone: string | null;
      address: string | null; state: string | null; city: string | null;
      emergencyContact: string | null; emergencyContactName: string | null;
    };
    visit: { id: string; visitCode: string; doctorId: string | null; lastPayment: { amount: number; mode: string } | null };
    intake: {
      chiefComplaintIds: string[]; requestChips?: { id: string; label: string; status: string }[]; narrative: string | null; onsetTimeline: string | null;
      allergies: string; medications: string; mobility: string | null;
    } | null;
  }) => {
    const p = res.patient;
    setFormOpen(true);
    setEditingId(p.id);
    setEditingCode(p.patientCode);
    const nextTitlePrefix = p.titlePrefix || "";
    const nextRelationship = p.relationship || "Self";
    const nextGender = p.gender || "";
    const age = ageFromDob(p.dob);
    const nextApproxAge = age ? String(age.value) : "";
    const nextAgeUnit = age ? age.unit.charAt(0).toUpperCase() + age.unit.slice(1) : "Years";
    const nextMaritalStatus = p.maritalStatus || "";
    const nextPhone = p.phone || "";
    const nextEmergencyContact = p.emergencyContact || "";
    const nextEmergencyContactName = p.emergencyContactName || "";
    const nextAddress = p.address || "";
    const nextCityState = p.city && p.state ? `${p.city}, ${p.state}` : "";
    const nextDoctorId = res.visit.doctorId || "";
    const nextChiefComplaintIds = res.intake?.chiefComplaintIds || [];
    const nextNarrative = res.intake?.narrative || "";
    const nextOnsetTimeline = res.intake?.onsetTimeline || "";
    const nextAllergies: string[] = (() => { try { return JSON.parse(res.intake?.allergies || "[]"); } catch { return []; } })();
    const nextMedications: MedicationEntry[] = (() => { try { return JSON.parse(res.intake?.medications || "[]"); } catch { return []; } })();
    const nextMobility = res.intake?.mobility || "";

    setTitlePrefix(nextTitlePrefix);
    setName(p.name);
    setRelationship(nextRelationship);
    setGender(nextGender);
    setApproxAge(nextApproxAge);
    setAgeUnit(nextAgeUnit);
    setMaritalStatus(nextMaritalStatus);
    setPhone(nextPhone);
    setOriginalPhone(nextPhone);
    setEmergencyContact(nextEmergencyContact);
    setEmergencyContactName(nextEmergencyContactName);
    setAddress(nextAddress);
    setCityState(nextCityState);
    setDoctorId(nextDoctorId);
    setExistingPayment(res.visit.lastPayment);
    if (res.intake) {
      // Complaints on this visit that aren't in the master list yet (this clinic's requests).
      const chips = res.intake.requestChips || [];
      if (chips.length) setComplaintOptions((prev) => [...prev, ...chips.filter((c) => !prev.some((p) => p.id === c.id)).map((c) => ({ id: c.id, label: c.label, pending: true }))]);
      setChiefComplaintIds(nextChiefComplaintIds);
      setNarrative(nextNarrative);
      setOnsetTimeline(nextOnsetTimeline);
      setAllergies(nextAllergies);
      setMedications(nextMedications);
      setMobility(nextMobility);
    }

    // Baseline for the unsaved-edits guard — reflects exactly what was just
    // loaded, not stale pre-prefill state (setters above haven't flushed yet).
    savedSnapshotRef.current = buildRegistrationSnapshot({
      titlePrefix: nextTitlePrefix, name: p.name, relationship: nextRelationship, gender: nextGender,
      approxAge: nextApproxAge, ageUnit: nextAgeUnit, maritalStatus: nextMaritalStatus, phone: nextPhone,
      emergencyContact: nextEmergencyContact, emergencyContactName: nextEmergencyContactName, address: nextAddress,
      cityState: nextCityState, doctorId: nextDoctorId,
      chiefComplaintIds: res.intake ? nextChiefComplaintIds : [], narrative: res.intake ? nextNarrative : "",
      onsetTimeline: res.intake ? nextOnsetTimeline : "", allergies: res.intake ? nextAllergies : [],
      medications: res.intake ? nextMedications : [], mobility: res.intake ? nextMobility : "",
      amount: "", paymentMode: "",
    });
  };

  // Junior-doctor edit entry point ("Edit Registration" on Doctor Review) —
  // one specific visit is already known.
  useEffect(() => {
    if (!visitId) return;
    api.get(`/api/facility/visits/${visitId}/registration`)
      .then((res: any) => applyRegistrationPrefill(res))
      .catch((e: any) => setLoadNotice({
        tone: "error", title: t("load_visit_failed"),
        detail: t("incomplete", { error: e.message || tc("network_error") }),
        retry: () => window.location.reload(), retryLabel: tc("reload"),
      }))
      .finally(() => setLoadingVisit(false));
  }, [visitId]);

  // Patients-list entry point — only a patientId is known, so resolve it to
  // their latest visit first. A patient with no Visit yet (appointment-only,
  // never walked in) falls back to a plain editable profile instead, same
  // as picking them from the dedupe-search candidates below.
  useEffect(() => {
    if (!patientId || visitId) return;
    (async () => {
      try {
        const v = await api.get<{ visits: { id: string; visitDate: string }[] }>(`/api/facility/visits?patientId=${patientId}`);
        const latest = [...(v.visits || [])].sort((a, b) => new Date(b.visitDate).getTime() - new Date(a.visitDate).getTime())[0];
        if (latest) {
          setResolvedVisitId(latest.id);
          const res = await api.get(`/api/facility/visits/${latest.id}/registration`);
          applyRegistrationPrefill(res as any);
        } else {
          const res = await api.get<{ patient: Candidate }>(`/api/facility/patients/${patientId}`);
          selectCandidate({ ...res.patient, lastVisitAt: null });
        }
      } catch (e: any) {
        setLoadNotice({
          tone: "error", title: t("load_patient_failed"),
          detail: t("incomplete", { error: e.message || tc("network_error") }),
          retry: () => window.location.reload(), retryLabel: tc("reload"),
        });
      } finally {
        setLoadingVisit(false);
      }
    })();
  }, [patientId, visitId]);

  const toggleComplaint = (id: string) => {
    setChiefComplaintIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  };

  // Only meaningful in the reopened edit flow — a fresh registration has no
  // "previous saved state" to lose, so the guard stays inert for it.
  const formSnapshot = buildRegistrationSnapshot({
    titlePrefix, name, relationship, gender, approxAge, ageUnit, maritalStatus, phone,
    emergencyContact, emergencyContactName, address, cityState, doctorId,
    chiefComplaintIds, narrative, onsetTimeline, allergies, medications, mobility, amount, paymentMode,
  });
  const isDirty = directEntry && !!editingId && savedSnapshotRef.current !== null && savedSnapshotRef.current !== formSnapshot;

  // Search and form are shown one at a time. Remember the form as it was when
  // opened, so "Back to search" only asks for confirmation if something was
  // actually entered since.
  const openedSnapshotRef = useRef<string | null>(null);
  const [confirmBack, setConfirmBack] = useState(false);
  useEffect(() => {
    openedSnapshotRef.current = formOpen ? formSnapshot : null;
  }, [formOpen, editingId]);
  const enteredSinceOpen = formOpen && openedSnapshotRef.current !== null && openedSnapshotRef.current !== formSnapshot;
  const backToSearch = (force = false) => {
    if (!force && enteredSinceOpen) { setConfirmBack(true); return; }
    setConfirmBack(false);
    clearForm(); // keeps the search terms and results
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const guardedNavigate = (action: () => void) => {
    if (isDirty) {
      pendingNavRef.current = action;
      setUnsavedDialogOpen(true);
    } else {
      action();
    }
  };

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [isDirty]);

  // Searches English, classical Unani and local names, synonyms; typo-tolerant. Empty box: this clinic's usual complaints.
  const complaintSearchResults = complaintResults(complaintOptions, complaintSearch, (c) => chiefComplaintIds.includes(c.id), frequentComplaints);

  const addNewComplaint = async (term: string) => {
    const picked = await requestNewComplaint(term, complaintNotice, cp.t);
    if (!picked) return;
    setComplaintOptions((prev) => (prev.some((p) => p.id === picked.id) ? prev : [...prev, picked]));
    setChiefComplaintIds((ids) => (ids.includes(picked.id) ? ids : [...ids, picked.id]));
  };

  // The front-desk handover checklist — spans Sections 1 and 4. Emergency
  // Contact (Section 2), Doctor, and Payment are explicitly optional
  // elsewhere in the form, so they're excluded from this gate.
  const readiness = [
    { label: t("f_name"), ok: !!name.trim(), target: "name" },
    { label: t("f_phone"), ok: !!phone.trim(), target: "phone" },
    { label: t("r_gender"), ok: !!gender, target: "gender" },
    { label: t("r_age"), ok: !!approxAge, target: "approxAge" },
    { label: t("r_address"), ok: !!address.trim(), target: "address" },
    { label: t("r_symptoms"), ok: chiefComplaintIds.length > 0, target: "reg-complaints" },
    { label: t("r_onset"), ok: !!onsetTimeline, target: "reg-onset" },
    { label: t("r_mobility"), ok: !!mobility, target: "reg-mobility" },
  ];
  const mandatoryChecklist = readiness.map((r) => r.ok);

  // Required fields still empty — listed by name, each one jumps to its field.
  // Built live, so it shrinks as fields are filled and disappears when done.
  function missingNotice(): ActionNotice | null {
    const missing = readiness.filter((r) => !r.ok);
    if (!missing.length) return null;
    return {
      tone: "warning",
      title: t("missing", { count: missing.length }),
      detail: (
        <span className="flex flex-wrap items-center gap-1.5 mt-1">
          {missing.map((m) => (
            <button
              key={m.target}
              type="button"
              onClick={() => jumpTo(m.target)}
              className="inline-flex items-center gap-0.5 rounded-full border border-amber-500/40 bg-amber-500/5 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400 hover:bg-amber-500/15 transition-colors"
            >
              {m.label} <ChevronRight className="h-3 w-3" />
            </button>
          ))}
        </span>
      ),
    };
  }

  // Self-resolving notices update live and vanish once the form is fixed.
  const openFieldErrors = Object.entries(fieldErrors).filter(([k, v]) => v && k in FIELD_LABELS);
  const footerNotice: ActionNotice | null = !actionNotice ? null
    : actionNotice.kind === "fields"
      ? openFieldErrors.length
        ? {
          ...actionNotice,
          title: t("fix_fields", { count: openFieldErrors.length }),
          detail: (
            <span className="flex flex-wrap gap-x-3 gap-y-1">
              {openFieldErrors.map(([k, msg]) => (
                <button key={k} type="button" onClick={() => jumpTo(k)} className="underline underline-offset-2 hover:text-foreground">
                  {t(FIELD_LABELS[k])}: {msg}
                </button>
              ))}
            </span>
          ),
        }
        : null
      : actionNotice.kind === "missing"
        ? missingNotice()
        : actionNotice;
  const verifiedCount = mandatoryChecklist.filter(Boolean).length;
  const mandatoryDone = verifiedCount === mandatoryChecklist.length;

  const printWristband = async (data: { patientLabel: string; patientCode: string; visitCode: string }): Promise<Notice | null> => {
    const qrValue = `${data.patientCode}|${data.visitCode}`;
    let qrDataUrl = "";
    try {
      qrDataUrl = await QRCode.toDataURL(qrValue, { width: 220, margin: 1 });
    } catch {
      return { tone: "error", title: t("qr_failed"), detail: t("qr_failed_hint") };
    }
    const win = window.open("", "_blank", "width=420,height=640");
    if (!win) {
      return {
        tone: "warning", title: t("popup"),
        detail: t("popup_hint"),
      };
    }
    const escaped = data.patientLabel.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    win.document.write(`<!doctype html><html><head><title>Wristband — ${data.patientCode}</title>
      <style>
        body { font-family: system-ui, sans-serif; text-align: center; padding: 24px; }
        h1 { font-size: 16px; margin: 0 0 4px; }
        p { font-size: 13px; margin: 2px 0; color: #333; }
        img { margin-top: 16px; }
        .code { font-family: monospace; font-size: 14px; letter-spacing: 1px; margin-top: 8px; }
      </style></head>
      <body>
        <h1>${escaped}</h1>
        <p>Patient Code: ${data.patientCode}</p>
        <p>Visit: ${data.visitCode}</p>
        <img src="${qrDataUrl}" width="220" height="220" alt="QR code" />
        <p class="code">${qrValue}</p>
        <script>window.onload = () => window.print();</script>
      </body></html>`);
    win.document.close();
    win.focus();
    return null;
  };

  const addAllergy = (value?: string) => {
    const v = (value ?? allergyInput).trim();
    if (!v) return;
    setAllergies((a) => (a.some((x) => x.toLowerCase() === v.toLowerCase()) ? a : [...a, v]));
    setAllergyInput("");
  };

  // Listed (reviewed) names — anything else on the visit is the clinician's own words.
  const listedAllergy = (label: string) => allergyOptions.some((o) => !o.pending && o.label.toLowerCase() === label.toLowerCase());
  const listedMedication = (label: string, kind: string) => medicationOptions.some((o) => !o.pending && o.kind === kind && o.label.toLowerCase() === label.toLowerCase());
  const historyNotice = useNotice();

  // Not in the list: record it straight away (medicine safety reads it), then send it for review.
  const addUnlistedAllergy = async (text: string) => {
    const v = text.trim();
    if (!v) return;
    addAllergy(v);
    const r = await recordUnlistedTerm("allergy", v, historyNotice, cp.t);
    if (r.listed && r.label !== v) setAllergies((a) => [...new Set(a.map((x) => (x === v ? r.label : x)))]);
    else if (!r.listed && !allergyOptions.some((o) => o.label.toLowerCase() === v.toLowerCase())) setAllergyOptions((o) => [...o, { id: `req:new:${v}`, label: v, pending: true }]);
  };

  // Same search as complaints: synonyms, typos, ranking.
  const allergySearchResults = allergyInput.trim()
    ? searchEntries(allergyOptions.filter((a) => !allergies.some((x) => x.toLowerCase() === a.label.toLowerCase())), allergyInput, 6)
    : [];

  const addMedication = (label: string, kind: MedicationEntry["kind"]) => {
    const v = label.trim();
    if (!v) return;
    setMedications((m) => (m.some((x) => x.kind === kind && x.label.toLowerCase() === v.toLowerCase()) ? m : [...m, { label: v, kind }]));
    setMedicationInput("");
  };

  const addUnlistedMedication = async (text: string, kind: MedicationEntry["kind"]) => {
    const v = text.trim();
    if (!v) return;
    addMedication(v, kind);
    const r = await recordUnlistedTerm("medication", v, historyNotice, cp.t, kind);
    if (r.listed && r.label !== v) setMedications((m) => m.map((x) => (x.kind === kind && x.label === v ? { ...x, label: r.label } : x)).filter((x, i, all) => all.findIndex((y) => y.kind === x.kind && y.label === x.label) === i));
    else if (!r.listed && !medicationOptions.some((o) => o.kind === kind && o.label.toLowerCase() === v.toLowerCase())) setMedicationOptions((o) => [...o, { id: `req:new:${kind}:${v}`, kind, label: v, pending: true }]);
  };

  // One catalog per tab (Unani / allopathic), same search as complaints.
  const medicationSearchResults = medicationInput.trim()
    ? searchEntries(medicationOptions.filter((o) =>
      (o.kind === "medication" ? "medication" : "supplement") === medicationTab &&
      !medications.some((x) => x.kind === o.kind && x.label.toLowerCase() === o.label.toLowerCase())), medicationInput, 8)
    : [];
  const hasUnlistedHistory = allergies.some((a) => !listedAllergy(a)) || medications.some((m) => !listedMedication(m.label, m.kind));

  const clearForm = () => {
    setFormOpen(false);
    setEditingId(null); setEditingCode(null); setLastVisitAt(null); setLinkPass(null);
    setTitlePrefix(emptyFormFields.titlePrefix); setName(emptyFormFields.name);
    setRelationship(emptyFormFields.relationship); setGender(emptyFormFields.gender);
    setApproxAge(emptyFormFields.approxAge); setAgeUnit(emptyFormFields.ageUnit);
    setMaritalStatus(emptyFormFields.maritalStatus); setPhone(emptyFormFields.phone); setOriginalPhone(""); phoneIv.reset();
    setEmergencyContact(emptyFormFields.emergencyContact); setEmergencyContactName(emptyFormFields.emergencyContactName);
    setAddress(emptyFormFields.address);
    setCityState(defaults.city && defaults.state ? `${defaults.city}, ${defaults.state}` : "");
    setFieldErrors({});
    setActionNotice(null);
    setChiefComplaintIds([]); setComplaintSearch(""); setNarrative(""); setOnsetTimeline("");
    setAllergies([]); setAllergyInput("");
    setMedications([]); setMedicationInput("");
    setMobility("");
  };

  const resetAll = () => {
    setSearchMobile(""); setSearchName(""); setCandidates(null);
    clearForm();
    setDoctorId("");
    setAmount(""); setPaymentMode(""); setFeeId(""); setOverrideReason("");
    setResult(null);
    setPrintNotice(null);
    setSearchNotice(null);
  };

  const runSearch = async () => {
    if (!searchMobile && !searchName.trim()) {
      setSearchNotice({
        tone: "warning", empty: true,
        title: t("search_empty"),
        detail: t("search_empty_hint"),
      });
      document.getElementById("searchMobile")?.focus();
      return;
    }
    setSearchNotice(null);
    if (searchMobile && !PHONE_PATTERN.test(searchMobile)) {
      setFieldErrors((prev) => ({ ...prev, searchMobile: t("valid_mobile") }));
      return;
    }
    setFieldErrors((prev) => ({ ...prev, searchMobile: "" }));
    setSearching(true);
    try {
      const params = new URLSearchParams();
      if (searchMobile) params.set("mobile", searchMobile);
      if (searchName) params.set("name", searchName);
      const res = await api.get<{ candidates: Candidate[] }>(`/api/facility/patients/search?${params.toString()}`);
      setCandidates(res.candidates || []);
    } catch (e: any) {
      setCandidates(null);
      setSearchNotice({
        tone: "error", title: t("search_failed"),
        detail: t("nothing_changed", { error: e.message || tc("network_error") }),
        retry: () => runSearch(), retryLabel: t("search_again"),
      });
    } finally {
      setSearching(false);
    }
  };

  const openNewPatient = () => {
    clearForm();
    setConfirmBack(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
    setPhone(searchMobile);
    setName(searchName);
    setFormOpen(true);
  };

  const selectCandidate = (c: Candidate) => {
    setConfirmBack(false);
    if (!directEntry) window.scrollTo({ top: 0, behavior: "smooth" });
    setFormOpen(true);
    setEditingId(c.id);
    setEditingCode(c.patientCode);
    setLastVisitAt(c.lastVisitAt);
    setLinkPass(c.otherClinic ? c.linkPass ?? null : null);
    setTitlePrefix(c.titlePrefix || "");
    setName(c.name);
    setRelationship(c.relationship || "Self");
    setGender(c.gender || "");
    const age = ageFromDob(c.dob);
    setApproxAge(age ? String(age.value) : "");
    setAgeUnit(age ? age.unit.charAt(0).toUpperCase() + age.unit.slice(1) : "Years");
    setMaritalStatus(c.maritalStatus || "");
    setPhone(c.phone || "");
    setOriginalPhone(c.phone || "");
    setEmergencyContact(c.emergencyContact || "");
    setEmergencyContactName(c.emergencyContactName || "");
    setAddress(c.address || "");
    setCityState(c.city && c.state ? `${c.city}, ${c.state}` : "");
    setFieldErrors({});
  };

  const phoneValid = PHONE_PATTERN.test(phone.trim());
  const phoneUnchanged = !!originalPhone && phone.trim() === originalPhone;
  const phoneIsFamily = familyVerified === phone.trim();
  const phoneNeedsCode = phoneValid && !phoneUnchanged && !phoneIsFamily && phoneIv.stage !== "verified";
  useEffect(() => {
    const p = phone.trim();
    if (!PHONE_PATTERN.test(p) || p === originalPhone) return;
    let alive = true;
    api.get<{ alreadyVerified: boolean }>(`/api/facility/patients/phone-otp?phone=${p}`)
      .then((r) => { if (alive && r.alreadyVerified) setFamilyVerified(p); })
      .catch(() => {});
    return () => { alive = false; };
  }, [phone, originalPhone]);

  // Field-level messages sit under each field; this summary by the save
  // buttons says what's wrong and jumps straight to it.
  const showFieldErrors = (errs: Record<string, string>) => {
    setActionNotice({ tone: "error", title: "", kind: "fields" });
    jumpTo(Object.keys(errs)[0]);
  };

  const submitWith = async (mode: "hold" | "print" | "transfer") => {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = t("name_required");
    if (!phone.trim()) errs.phone = t("phone_required");
    else if (!PHONE_PATTERN.test(phone.trim())) errs.phone = t("valid_mobile");
    else if (phoneNeedsCode) errs.phone = t("verify_phone_first");
    if (emergencyContact.trim() && !PHONE_PATTERN.test(emergencyContact.trim())) errs.emergencyContact = t("valid_mobile");
    setFieldErrors(errs);
    if (Object.keys(errs).length) { showFieldErrors(errs); return; }
    if (mode === "transfer" && !mandatoryDone) {
      const missing = readiness.filter((r) => !r.ok);
      setActionNotice({ tone: "warning", title: "", kind: "missing" });
      jumpTo(missing[0].target);
      return;
    }

    setActionNotice(null);
    setSubmitting(true);
    try {
      const finalDob = approxAge ? estimateDobFromAgeValue(parseFloat(approxAge), ageUnit.toLowerCase() as AgeUnit) : null;
      const [city, state] = cityState.split(",").map((s) => s.trim());
      const payload = {
        name, titlePrefix, registrationFor: relationship, relationship: relationship !== "Self" ? relationship : null,
        gender, dob: finalDob, dobApprox: true,
        maritalStatus, phone,
        emergencyContact, emergencyContactName,
        address, state: state || null, city: city || null,
      };

      let pid = editingId;
      let pLabel = "";
      let pCode = "";
      let newPass: string | null = linkPass;
      if (pid && linkPass) {
        // Registered at another clinic: link first (the visit), then save only what was filled in here.
        pLabel = `${name} (${editingCode ?? ""})`;
        pCode = editingCode ?? "";
      } else if (pid) {
        const res = await api.patch<{ patient: { id: string; patientCode: string; name: string } }>(`/api/facility/patients/${pid}`, payload);
        pLabel = `${res.patient.name} (${res.patient.patientCode})`;
        pCode = res.patient.patientCode;
      } else {
        const res = await api.post<{ patient: { id: string; patientCode: string; name: string }; linkPass?: string }>("/api/facility/patients", payload);
        pid = res.patient.id;
        newPass = res.linkPass ?? null;
        // If a later step fails, a retry must update this patient rather than create a duplicate.
        setEditingId(res.patient.id); setEditingCode(res.patient.patientCode);
        pLabel = `${res.patient.name} (${res.patient.patientCode})`;
        pCode = res.patient.patientCode;
      }

      const visitRes = await api.post<{ visit: { id: string; visitCode: string } }>("/api/facility/visits", {
        patientId: pid, doctorId: doctorId || null, status: mode === "hold" ? "waiting" : "registered", linkPass: newPass,
      });
      if (editingId && linkPass) {
        const filled = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== null && v !== "" && v !== undefined));
        await api.patch(`/api/facility/patients/${pid}`, filled).catch(() => {});
        setLinkPass(null);
      }

      let paymentRecorded: { amount: string; mode: string } | null = null;
      if (amount && paymentMode) {
        await api.post("/api/facility/payments", {
          visitId: visitRes.visit.id, amount, mode: paymentMode, feeId: feeId || null, overrideReason: overrideReason || null, idempotencyKey: paymentKey,
        });
        setPaymentKey(newPaymentKey());
        paymentRecorded = { amount, mode: paymentMode };
      }

      const hasIntakeData = chiefComplaintIds.length > 0 || !!narrative.trim() || !!onsetTimeline
        || allergies.length > 0 || medications.length > 0 || !!mobility;
      if (hasIntakeData) {
        await api.post(`/api/facility/visits/${visitRes.visit.id}/intake`, {
          chiefComplaintIds, narrative, onsetTimeline, allergies, medications, mobility,
        });
      }

      const printProblem = mode === "print"
        ? await printWristband({ patientLabel: pLabel, patientCode: pCode, visitCode: visitRes.visit.visitCode })
        : null;

      if (mode === "transfer") {
        // Registration and the next stage (vitals, screening, doctor review…)
        // are frequently handled by different staff at different times, not
        // one continuous sitting — so hand control back to the patient list
        // rather than forcing whoever's at the desk into the Vitals page.
        setFlash({ tone: "success", title: t("registered", { label: pLabel }), detail: t("registered_hint") });
        router.push("/facility/patients");
        return;
      }

      setResult({
        patientLabel: pLabel,
        patientCode: pCode,
        visitId: visitRes.visit.id,
        visitCode: visitRes.visit.visitCode,
        doctorName: doctors.find((d) => d.id === doctorId)?.name,
        paymentRecorded,
      });
      setPrintNotice(printProblem);
    } catch (e: any) {
      setActionNotice({
        tone: "error", title: t("not_completed"),
        detail: t("still_here", { error: e.message || tc("network_error") }),
        retry: () => submitWith(mode), retryLabel: tc("retry"),
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Junior-doctor edit path — updates the existing patient/visit in place
  // (no new Visit, unlike submitWith) and returns to the Clinical Record.
  // This is a plain data save, independent of and never gating the visit's
  // own stage-completion ("Proceed to Mizaj Morphometry" on the record page
  // is still the only thing that advances the visit itself).
  const saveAndReturn = async () => {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = t("name_required");
    if (!phone.trim()) errs.phone = t("phone_required");
    else if (!PHONE_PATTERN.test(phone.trim())) errs.phone = t("valid_mobile");
    else if (phoneNeedsCode) errs.phone = t("verify_phone_first");
    if (emergencyContact.trim() && !PHONE_PATTERN.test(emergencyContact.trim())) errs.emergencyContact = t("valid_mobile");
    setFieldErrors(errs);
    if (Object.keys(errs).length) { showFieldErrors(errs); return; }
    if (!editingId || !resolvedVisitId) return;

    setActionNotice(null);
    setSubmitting(true);
    try {
      const finalDob = approxAge ? estimateDobFromAgeValue(parseFloat(approxAge), ageUnit.toLowerCase() as AgeUnit) : null;
      const [city, state] = cityState.split(",").map((s) => s.trim());
      await api.patch(`/api/facility/patients/${editingId}`, {
        name, titlePrefix, registrationFor: relationship, relationship: relationship !== "Self" ? relationship : null,
        gender, dob: finalDob, dobApprox: true,
        maritalStatus, phone,
        emergencyContact, emergencyContactName,
        address, state: state || null, city: city || null,
      });

      await api.patch(`/api/facility/visits/${resolvedVisitId}`, { doctorId: doctorId || null });

      const hasIntakeData = chiefComplaintIds.length > 0 || !!narrative.trim() || !!onsetTimeline
        || allergies.length > 0 || medications.length > 0 || !!mobility;
      if (hasIntakeData) {
        await api.post(`/api/facility/visits/${resolvedVisitId}/intake`, {
          chiefComplaintIds, narrative, onsetTimeline, allergies, medications, mobility,
        });
      }

      if (amount && paymentMode) {
        await api.post("/api/facility/payments", {
          visitId: resolvedVisitId, amount, mode: paymentMode, feeId: feeId || null, overrideReason: overrideReason || null, idempotencyKey: paymentKey,
        });
        setPaymentKey(newPaymentKey());
      }

      savedSnapshotRef.current = buildRegistrationSnapshot({
        titlePrefix, name, relationship, gender, approxAge, ageUnit, maritalStatus, phone,
        emergencyContact, emergencyContactName, address, cityState, doctorId,
        chiefComplaintIds, narrative, onsetTimeline, allergies, medications, mobility, amount, paymentMode,
      });
      setFlash({ tone: "success", title: t("updated"), detail: t("updated_hint", { name: name.trim() }) });
      router.push(`/facility/patients/${editingId}/record`);
    } catch (e: any) {
      setActionNotice({
        tone: "error", title: t("not_saved"),
        detail: t("save_try", { error: e.message || tc("network_error") }),
        retry: () => saveAndReturn(), retryLabel: t("save_again"),
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingVisit) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground text-sm py-12">
        <Loader2 className="h-4 w-4 animate-spin" /> {tc("loading")}
      </div>
    );
  }

  return (
    <div className="w-full">
      <button onClick={() => guardedNavigate(goToPatients)} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-3 transition-colors">
        <ChevronLeft className="h-4 w-4" /> {t("back")}
      </button>

      <div className="mb-4 flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="font-serif text-xl sm:text-2xl font-bold tracking-tight">
            {directEntry ? t("title_edit") : t("title_new")}
          </h1>
          {isDirty && (
            <Badge variant="outline" className="bg-amber-500/15 text-amber-600 border-amber-500/30 text-[10px] font-semibold uppercase tracking-wide">
              {t("unsaved_badge")}
            </Badge>
          )}
        </div>
        {editingId && directEntry && (
          <button
            onClick={() => guardedNavigate(() => router.push(`/facility/patients/${editingId}/record`))}
            className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
          >
            {t("view_record")} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <PatientStageTracker
        steps={PATIENT_JOURNEY_STEPS.map((s) => (s.key === "registration" && isDirty ? { ...s, variant: "warning" as const, variantLabel: t("unsaved_step") } : s))}
        activeKey="registration"
        completedKeys={[]}
        onNavigate={(href) => guardedNavigate(() => router.push(href))}
      />

      {loadNotice && (
        <InlineNotice
          {...loadNotice}
          className="mb-4"
          action={loadNotice.retry && (
            <Button size="sm" variant="outline" onClick={loadNotice.retry}>
              <RotateCw className="h-3.5 w-3.5" /> {loadNotice.retryLabel ?? tc("retry")}
            </Button>
          )}
        />
      )}

      <Card className="relative overflow-hidden p-6 sm:p-8 border-border/40 bg-card/95 shadow-xl shadow-black/5 rounded-2xl">
        <div className="absolute top-0 start-0 end-0 h-1 bg-gradient-to-r from-primary via-accent to-primary" />

        {result ? (
          <div className="text-center space-y-4 py-6">
            <PartyPopper className="h-10 w-10 text-primary mx-auto" />
            <div>
              <h3 className="font-serif text-lg font-semibold">{t("success")}</h3>
              <p className="text-sm text-muted-foreground mt-1">{result.patientLabel}</p>
            </div>
            <Card className="p-4 gap-1 border-border/50 bg-card/60 text-start text-sm max-w-sm mx-auto">
              <p><span className="text-muted-foreground">{t("visit_id")}</span> {result.visitCode}</p>
              {result.doctorName && <p><span className="text-muted-foreground">{t("doctor")}</span> {result.doctorName}</p>}
              {result.paymentRecorded ? (
                <p><span className="text-muted-foreground">{t("payment")}</span> ₹{result.paymentRecorded.amount} ({vl(result.paymentRecorded.mode)})</p>
              ) : (
                <p className="text-muted-foreground italic">{t("no_payment")}</p>
              )}
            </Card>
            {printNotice && (
              <InlineNotice
                {...printNotice}
                className="max-w-xl mx-auto text-start"
                action={
                  <Button size="sm" variant="outline" onClick={async () => {
                    setPrintNotice(await printWristband({ patientLabel: result.patientLabel, patientCode: result.patientCode, visitCode: result.visitCode }));
                  }}>
                    <QrCode className="h-3.5 w-3.5" /> {t("print_again")}
                  </Button>
                }
              />
            )}
            <div className="flex items-center justify-center gap-3 flex-wrap">
              <Button variant="outline" onClick={resetAll}>{t("another")}</Button>
              <Button variant="outline" onClick={goToPatients}>{t("view_patient")}</Button>
              <Button onClick={() => router.push(`/facility/visits/${result.visitId}/vitals`)}>
                {t("continue")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Identify — not applicable once reopened directly for a known visit/patient */}
            {!directEntry && !formOpen && (
            <section className="space-y-3 animate-in fade-in duration-200">
              <div>
                <h2 data-tour="register.search" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t("find")}</h2>
                <p className="text-sm text-muted-foreground mt-0.5">{t("find_hint")}</p>
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <FloatingField
                  id="searchName" label={t("patient_name")} value={searchName}
                  onChange={(e) => { setSearchName(e.target.value); if (searchNotice?.empty) setSearchNotice(null); }}
                  onKeyDown={(e) => { if (e.key === "Enter") runSearch(); }}
                  error={!!searchNotice?.empty}
                />
                <div>
                  <FloatingField
                    id="searchMobile" label={t("f_phone")} value={searchMobile}
                    onChange={(e) => {
                      setSearchMobile(e.target.value.replace(/\D/g, "").slice(0, 10));
                      clearFieldError("searchMobile");
                      if (searchNotice?.empty) setSearchNotice(null);
                    }}
                    onKeyDown={(e) => { if (e.key === "Enter") runSearch(); }}
                    error={!!fieldErrors.searchMobile || !!searchNotice?.empty}
                    type="tel" inputMode="numeric" maxLength={10}
                  />
                  <FieldError message={fieldErrors.searchMobile} />
                </div>
              </div>
              <div className="flex flex-wrap gap-3 justify-end">
                <Button onClick={runSearch} disabled={searching} variant="secondary">
                  {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} {t("search")}
                </Button>
                {/* One Add New Patient button; it's highlighted when the search found nobody. */}
                <Button
                  onClick={openNewPatient}
                  className={cn(candidates?.length === 0 && !formOpen && "ring-2 ring-primary/40 ring-offset-2 ring-offset-card animate-pulse [animation-iteration-count:2]")}
                >
                  <UserPlus className="h-4 w-4" /> {t("add_new")}
                </Button>
              </div>

              {searchNotice && (
                <InlineNotice
                  {...searchNotice}
                  onDismiss={() => setSearchNotice(null)}
                  action={searchNotice.retry && (
                    <Button size="sm" variant="outline" onClick={searchNotice.retry}>
                      <RotateCw className="h-3.5 w-3.5" /> {searchNotice.retryLabel ?? tc("retry")}
                    </Button>
                  )}
                />
              )}

              {candidates !== null && (
                <div>
                  {candidates.length === 0 ? (
                    <InlineNotice
                      tone="info"
                      title={t("no_match")}
                      detail={t("no_match_hint")}
                    />
                  ) : (
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {candidates.map((c) => (
                        <Card
                          key={c.id}
                          className={cn(
                            "p-4 gap-3 border-border/50 bg-card/60 flex flex-col cursor-pointer transition-colors hover:border-primary/40",
                            editingId === c.id && "border-primary/50 ring-1 ring-primary/30"
                          )}
                          onClick={() => selectCandidate(c)}
                        >
                          <div className="flex items-center gap-3">
                            <EntityAvatar name={c.name} photo={c.photo} avatarColor={c.avatarColor} size="sm" className="h-10 w-10 text-sm shadow-none ring-0" />
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium truncate">{c.name}</p>
                              {c.otherClinic && <p className="text-xs text-sky-700 dark:text-sky-400">{t("other_clinic")}</p>}
                              {c.patientCode && (
                                <Badge className="mt-0.5 bg-amber-400/15 text-amber-600 dark:text-amber-400 border-amber-400/30 font-mono text-sm">
                                  {c.patientCode}
                                </Badge>
                              )}
                            </div>
                          </div>
                          <p className="text-sm text-muted-foreground truncate">
                            {c.gender ? vl(c.gender) : "—"} · {formatAge(c.dob)} · {c.phone || "—"}
                          </p>
                          <p className="text-sm text-muted-foreground flex items-center gap-1 truncate">
                            <History className="h-3 w-3 shrink-0" />
                            {c.lastVisitAt ? t("last_visit", { when: daysAgo(c.lastVisitAt) }) : t("no_prior")}
                          </p>
                          <div className="flex items-center justify-between gap-2 mt-auto">
                            {typeof c.matchScore === "number" ? (
                              <Badge variant="outline" className="text-sm shrink-0">{t("match", { pct: c.matchScore })}</Badge>
                            ) : <span />}
                            <Button size="sm" variant={editingId === c.id ? "default" : "outline"} onClick={(e) => { e.stopPropagation(); selectCandidate(c); }}>
                              {editingId === c.id ? t("selected") : t("select")}
                            </Button>
                          </div>
                        </Card>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
            )}

            {formOpen && (
              <section className="space-y-4 animate-in fade-in slide-in-from-top-2 duration-200">
                {!directEntry && (
                  <div className="space-y-2 pb-4 border-b border-border/40">
                    <div className="flex items-center gap-3 flex-wrap">
                      <button
                        type="button"
                        onClick={() => backToSearch()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground hover:border-border transition-colors"
                      >
                        <ChevronLeft className="h-4 w-4" /> {t("back_search")}
                      </button>
                      {editingId ? (
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          <span className="text-sm text-muted-foreground">{t("existing")}</span>
                          <span className="text-sm font-semibold truncate">{name || "—"}</span>
                          <Badge className="bg-amber-400/15 text-amber-600 dark:text-amber-400 border-amber-400/30 font-mono flex items-center gap-1">
                            <IdCard className="h-3 w-3" /> {editingCode}
                          </Badge>
                          <Badge variant="outline" className="text-xs flex items-center gap-1">
                            <History className="h-3 w-3" /> {lastVisitAt ? t("last_visit_badge", { when: daysAgo(lastVisitAt) }) : t("first_here")}
                          </Badge>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="h-6 w-6 rounded-md bg-primary/10 text-primary flex items-center justify-center"><UserPlus className="h-3.5 w-3.5" /></span>
                          <span className="text-sm font-semibold">{t("new_reg")}</span>
                        </div>
                      )}
                    </div>
                    {confirmBack && (
                      <InlineNotice
                        tone="warning"
                        title={t("leave_q")}
                        detail={t("leave_hint")}
                        action={
                          <div className="flex gap-2">
                            <Button size="sm" variant="ghost" onClick={() => setConfirmBack(false)}>{t("keep_editing")}</Button>
                            <Button size="sm" variant="outline" onClick={() => backToSearch(true)}>{t("discard_back")}</Button>
                          </div>
                        }
                      />
                    )}
                  </div>
                )}
                <SectionHeading
                  icon={User}
                  title={t("details")}
                  right={directEntry && editingId && (
                    <Badge className="bg-amber-400/15 text-amber-600 dark:text-amber-400 border-amber-400/30 font-mono flex items-center gap-1">
                      <IdCard className="h-3 w-3" /> {editingCode}
                    </Badge>
                  )}
                />

                <div className="grid lg:grid-cols-10 gap-6 items-start">
                  <div className="lg:col-span-7 space-y-4">
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      <div className="lg:col-span-2">
                        <FloatingField
                          id="name"
                          label={t("patient_name")}
                          autoComplete="off"
                          value={name}
                          onChange={(e) => { setName(e.target.value); clearFieldError("name"); }}
                          error={!!fieldErrors.name}
                          required
                        />
                        <FieldError message={fieldErrors.name} />
                      </div>

                      {meta.relationship && (
                        <FloatingCombobox
                          id="relationship"
                          label={t("relationship")}
                          value={relationship}
                          onValueChange={(v) => {
                            setRelationship(v);
                            // A relationship that names a sex (Son, Mother…) sets Gender; it stays editable.
                            const g = genderForRelationship(v, meta.gender?.options || []);
                            if (g) { setGender(g); clearFieldError("gender"); }
                          }}
                          options={meta.relationship.options}
                          placeholder={t("relationship_ph")}
                        />
                      )}

                      {meta.gender && (
                        <FloatingSelect id="gender" label={t("r_gender")} value={gender} onValueChange={setGender} placeholder={t("select_ph")} required>
                          {meta.gender.options.map((o) => <SelectItem key={o} value={o}>{vl(o)}</SelectItem>)}
                        </FloatingSelect>
                      )}
                      {meta.marital_status && (
                        <FloatingSelect id="maritalStatus" label={t("marital")} value={maritalStatus} onValueChange={setMaritalStatus} placeholder={t("select_ph")}>
                          {meta.marital_status.options.map((o) => <SelectItem key={o} value={o}>{vl(o)}</SelectItem>)}
                        </FloatingSelect>
                      )}
                      <FloatingSplitField
                        label={t("r_age")}
                        inputId="approxAge"
                        type="number"
                        step="any"
                        min="0"
                        value={approxAge}
                        onChange={(e) => setApproxAge(e.target.value)}
                        selectPosition="right"
                        selectWidthClassName="w-28"
                        selectValue={ageUnit}
                        onSelectChange={setAgeUnit}
                        selectOptions={["Years", "Months", "Days"]}
                        selectLabel={(o) => t(`u_${o}`)}
                        required
                      />

                      <div>
                        <FloatingField
                          id="phone" label={t("f_phone")} value={phone}
                          onChange={(e) => { setPhone(e.target.value.replace(/\D/g, "").slice(0, 10)); clearFieldError("phone"); if (phoneIv.stage !== "idle") phoneIv.reset(); }}
                          error={!!fieldErrors.phone}
                          disabled={phoneIv.stage === "verified"}
                          type="tel" inputMode="numeric" maxLength={10}
                          required
                        />
                        <FieldError message={fieldErrors.phone} />
                        {phoneValid && (phoneUnchanged || phoneIsFamily) ? (
                          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-primary"><Check className="h-3.5 w-3.5" /> {t(phoneUnchanged ? "phone_unchanged" : "phone_family_verified")}</p>
                        ) : phoneValid && phoneIv.stage === "idle" ? (
                          <div className="mt-1.5">
                            <button
                              type="button"
                              onClick={() => { clearFieldError("phone"); phoneIv.send(phone.trim(), name.trim()); }}
                              disabled={phoneIv.sending}
                              className="text-sm font-medium text-primary hover:underline disabled:opacity-50 disabled:no-underline flex items-center gap-1.5"
                            >
                              {phoneIv.sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                              {t("phone_send_code")}
                            </button>
                            <p className="mt-0.5 text-xs text-muted-foreground">{t("phone_verify_hint")}</p>
                            <InlineVerifyBox iv={phoneIv} contact={phone.trim()} name={name} />
                          </div>
                        ) : phoneValid ? (
                          <InlineVerifyBox iv={phoneIv} contact={phone.trim()} name={name} />
                        ) : null}
                      </div>
                      <div className="lg:col-span-2">
                        <FloatingField id="address" label={t("r_address")} value={address} onChange={(e) => setAddress(e.target.value)} required />
                      </div>
                    </div>

                    <section className="space-y-3 pt-4 border-t border-border/50">
                      <SectionHeading icon={Contact} title={t("emergency")} />
                      <div className="grid sm:grid-cols-2 gap-4">
                        <FloatingField id="emergencyContactName" label={t("name")} value={emergencyContactName} onChange={(e) => setEmergencyContactName(e.target.value)} />
                        <div>
                          <FloatingField
                            id="emergencyContact" label={t("f_phone")} value={emergencyContact}
                            onChange={(e) => { setEmergencyContact(e.target.value.replace(/\D/g, "").slice(0, 10)); clearFieldError("emergencyContact"); }}
                            error={!!fieldErrors.emergencyContact}
                            type="tel" inputMode="numeric" maxLength={10}
                          />
                          <FieldError message={fieldErrors.emergencyContact} />
                        </div>
                      </div>
                    </section>

                    <section className="space-y-3 pt-4 border-t border-border/50">
                      <SectionHeading icon={QrCode} title={t("doctor_payment")} />
                      <FloatingSelect id="doctorId" label={t("pref_doctor")} value={doctorId} onValueChange={setDoctorId} placeholder={t("any_doctor")}>
                        {doctors.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}{d.designation ? ` — ${d.designation}` : ""}</SelectItem>)}
                      </FloatingSelect>
                    </section>

                    {canCollect && <section className="space-y-3">
                      <h2 data-tour="register.payment" className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{t("payment_opt")}</h2>
                      {existingPayment && (
                        <p className="text-sm text-muted-foreground">{t("already", { amount: existingPayment.amount, mode: vl(existingPayment.mode) })}</p>
                      )}
                      <FeeAmountFields fees={feeList} feeId={feeId} setFeeId={setFeeId} amount={amount} setAmount={setAmount} reason={overrideReason} setReason={setOverrideReason} />
                      {meta.payment_mode && (
                        <FloatingSelect id="paymentMode" label={t("mode")} value={paymentMode} onValueChange={setPaymentMode} placeholder={t("select_ph")}>
                          {meta.payment_mode.options.map((o) => <SelectItem key={o} value={o}>{vl(o)}</SelectItem>)}
                        </FloatingSelect>
                      )}
                    </section>}
                  </div>

                  <div className="lg:col-span-3">
                    <section className="space-y-4 lg:sticky lg:top-4">
                      <SectionHeading icon={BriefcaseMedical} title={t("reason")} />

                      <div id="reg-complaints" className="scroll-mt-24">
                        <FloatingMultiSelect
                          id="complaintSearch"
                          label={t("symptoms_q")}
                          required
                          selected={chiefComplaintIds.flatMap((cid) => complaintOptions.filter((o) => o.id === cid))}
                          onRemove={toggleComplaint}
                          query={complaintSearch}
                          onQueryChange={setComplaintSearch}
                          results={complaintSearchResults}
                          onPick={toggleComplaint}
                          keepOrder
                          openOnFocus
                          emptyHint={frequentComplaints.length ? cp.t("often_used") : undefined}
                          describe={(c) => cp.describe(c, complaintSearch)}
                          chipClassName={cp.pendingChip}
                          createOptions={(q) => canRequestNew(q, complaintOptions) ? [{ key: "new", label: cp.t("add_new", { q }), onCreate: () => { addNewComplaint(q); } }] : []}
                        />
                        <NoticeSlot state={complaintNotice} className="mt-2" />
                      </div>

                      <FloatingTextarea
                        id="narrative"
                        label={t("own_words")}
                        value={narrative}
                        onChange={(e) => setNarrative(e.target.value)}
                        rows={3}
                      />

                      <div id="reg-onset" className="scroll-mt-24">
                        <p className="text-sm font-medium text-muted-foreground mb-2">{t("when_start")} <span className="text-destructive">*</span></p>
                        <div className="grid grid-cols-3 gap-2">
                          {ONSET_OPTIONS.map((o) => (
                            <button
                              key={o.value}
                              type="button"
                              onClick={() => setOnsetTimeline(onsetTimeline === o.value ? "" : o.value)}
                              className={cn(
                                "rounded-lg border px-1.5 py-2 text-sm font-medium leading-tight text-center transition-colors",
                                onsetTimeline === o.value
                                  ? "bg-amber-400/15 border-amber-400/50 text-amber-600 dark:text-amber-400 font-medium"
                                  : "border-border/60 text-muted-foreground hover:border-border"
                              )}
                            >
                              <span className="block">{t(o.key)}</span>
                              <span className={cn("block text-[11px] mt-0.5", onsetTimeline === o.value ? "opacity-80" : "text-muted-foreground/70")}>{t(`${o.key}_hint`)}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <FloatingMultiSelect
                        id="allergySearch"
                        label={t("allergies")}
                        tone="destructive"
                        labelIcon={TriangleAlert}
                        itemIcon={TriangleAlert}
                        placeholder={t("allergy_ph")}
                        selected={allergies.map((a) => ({ id: a, label: a }))}
                        onRemove={(label) => setAllergies((cur) => cur.filter((x) => x !== label))}
                        query={allergyInput}
                        onQueryChange={setAllergyInput}
                        results={allergySearchResults}
                        onPick={(aid) => addAllergy(allergyOptions.find((o) => o.id === aid)?.label)}
                        describe={(o) => ((o as { pending?: boolean }).pending ? cp.t("pending_short") : null)}
                        keepOrder
                        chipClassName={(c) => (listedAllergy(c.label) ? undefined : "bg-destructive/10 border-destructive/40 text-destructive border-dashed")}
                        createOptions={(q) => canRequestNew(q, allergyOptions) ? [{ key: "allergy", label: cp.t("allergy_add_new", { q }), onCreate: () => { addUnlistedAllergy(q); } }] : []}
                      />

                      <div className="space-y-2">
                      <div role="tablist" aria-label={t("med_type")} className="inline-flex rounded-lg border border-border/60 bg-background/40 p-0.5">
                        {([["supplement", t("unani"), Leaf], ["medication", t("allopathic"), Pill]] as const).map(([k, l, Icon]) => (
                          <button key={k} type="button" role="tab" aria-selected={medicationTab === k}
                            onClick={() => { setMedicationTab(k); setMedicationInput(""); }}
                            className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
                              medicationTab === k
                                ? (k === "supplement" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" : "bg-primary/15 text-primary")
                                : "text-muted-foreground hover:text-foreground")}>
                            <Icon className="h-3.5 w-3.5" /> {l}
                          </button>
                        ))}
                      </div>
                      <FloatingMultiSelect
                        id="medicationSearch"
                        label={medicationTab === "supplement" ? t("unani_med") : t("allo_med")}
                        placeholder={medicationTab === "supplement" ? t("unani_ph") : t("allo_ph")}
                        selected={medications.map((m) => ({ id: `${m.kind}:${m.label}`, label: m.label, kind: m.kind }))}
                        onRemove={(mid) => setMedications((cur) => cur.filter((m) => `${m.kind}:${m.label}` !== mid))}
                        query={medicationInput}
                        onQueryChange={setMedicationInput}
                        results={medicationSearchResults.map((o) => ({ ...o, kind: o.kind === "medication" ? ("medication" as const) : ("supplement" as const) }))}
                        onPick={(oid) => { const o = medicationOptions.find((x) => x.id === oid); if (o) addMedication(o.label, o.kind === "medication" ? "medication" : "supplement"); }}
                        renderIcon={(m) => m.kind === "medication"
                          ? <Pill className="h-3 w-3 shrink-0 text-primary" />
                          : <Leaf className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />}
                        chipClassName={(m) => cn(m.kind === "medication"
                          ? "bg-primary/10 border-primary/30 text-primary"
                          : "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400",
                          !listedMedication(m.label, m.kind) && "border-dashed")}
                        describe={(o) => ((o as { pending?: boolean }).pending ? cp.t("pending_short") : null)}
                        keepOrder
                        createOptions={(q) => !canRequestNew(q, medicationOptions.filter((o) => o.kind === medicationTab)) ? [] : [medicationTab === "supplement"
                          ? { key: "supplement", label: cp.t("unani_add_new", { q }), icon: <Leaf className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />, onCreate: () => { addUnlistedMedication(q, "supplement"); } }
                          : { key: "medication", label: cp.t("allo_add_new", { q }), icon: <Pill className="h-3 w-3 shrink-0 text-primary" />, onCreate: () => { addUnlistedMedication(q, "medication"); } },
                        ]}
                      />
                      {hasUnlistedHistory && (
                        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                          <span className="mt-1 inline-block h-2.5 w-4 shrink-0 rounded-full border border-dashed border-current" />
                          {cp.t("item_unlisted")}
                        </p>
                      )}
                      <NoticeSlot state={historyNotice} />
                      </div>

                      <div id="reg-mobility" className="scroll-mt-24">
                        <p className="text-sm font-medium text-muted-foreground mb-2">{t("arrive_q")} <span className="text-destructive">*</span></p>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setMobility(mobility === "independent" ? "" : "independent")}
                            className={cn(
                              "flex flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2 text-xs leading-tight text-center transition-colors",
                              mobility === "independent"
                                ? "bg-emerald-400/15 border-emerald-400/50 text-emerald-600 dark:text-emerald-400 font-medium"
                                : "border-border/60 text-muted-foreground hover:border-border"
                            )}
                          >
                            <PersonStanding className="h-4 w-4" /> {t("walking")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setMobility(mobility === "wheelchair" ? "" : "wheelchair")}
                            className={cn(
                              "flex flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2 text-xs leading-tight text-center transition-colors",
                              mobility === "wheelchair"
                                ? "bg-amber-400/15 border-amber-400/50 text-amber-600 dark:text-amber-400 font-medium"
                                : "border-border/60 text-muted-foreground hover:border-border"
                            )}
                          >
                            <Accessibility className="h-4 w-4" /> {t("wheelchair")}
                          </button>
                        </div>
                      </div>

                    </section>
                  </div>
                </div>

                <div className="-mx-6 sm:-mx-8 -mb-6 sm:-mb-8 mt-2 px-6 sm:px-8 py-4 border-t border-border/50 bg-muted/20 rounded-b-2xl flex flex-wrap items-center justify-end gap-3">
                  {footerNotice && (
                    <InlineNotice
                      {...footerNotice}
                      className="w-full"
                      onDismiss={() => setActionNotice(null)}
                      action={footerNotice.retry && (
                        <Button size="sm" variant="outline" onClick={footerNotice.retry}>
                          <RotateCw className="h-3.5 w-3.5" /> {footerNotice.retryLabel ?? tc("retry")}
                        </Button>
                      )}
                    />
                  )}
                  {visitEditMode ? (
                    <>
                      {isDirty && (
                        <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5 me-auto">
                          <TriangleAlert className="h-3.5 w-3.5" /> {t("unsaved_leave")}
                        </p>
                      )}
                      <Button
                        size="lg"
                        onClick={saveAndReturn}
                        disabled={submitting}
                        className="bg-emerald-500 hover:bg-emerald-600 text-white disabled:opacity-50"
                      >
                        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                        {t("save_return")} <ArrowRight className="h-4 w-4" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center gap-2 flex-wrap me-auto">
                        <Button type="button" variant="outline" onClick={() => submitWith("hold")} disabled={submitting}>
                          <Bookmark className="h-4 w-4" /> {t("hold")}
                        </Button>
                        <Button type="button" variant="outline" onClick={() => submitWith("print")} disabled={submitting}>
                          <QrCode className="h-4 w-4" /> {t("print")}
                        </Button>
                      </div>
                      <Button
                        size="lg"
                        onClick={() => submitWith("transfer")}
                        disabled={submitting}
                        aria-disabled={!mandatoryDone}
                        className={cn("bg-emerald-500 hover:bg-emerald-600 text-white disabled:opacity-50", !mandatoryDone && "opacity-60")}
                      >
                        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                        {t("transfer")} <ArrowRight className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              </section>
            )}
          </div>
        )}
      </Card>

      <Dialog open={unsavedDialogOpen} onOpenChange={setUnsavedDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("unsaved_title")}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {t("unsaved_text")}
          </p>
          <DialogFooter className="flex-wrap gap-2">
            <Button variant="outline" onClick={() => setUnsavedDialogOpen(false)}>{t("keep")}</Button>
            <Button
              variant="outline"
              className="text-destructive border-destructive/30 hover:bg-destructive/10"
              onClick={() => {
                setUnsavedDialogOpen(false);
                const nav = pendingNavRef.current;
                pendingNavRef.current = null;
                nav?.();
              }}
            >
              {t("discard_leave")}
            </Button>
            <Button
              onClick={async () => {
                setUnsavedDialogOpen(false);
                pendingNavRef.current = null;
                await saveAndReturn();
              }}
              disabled={submitting}
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {t("save_leave")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

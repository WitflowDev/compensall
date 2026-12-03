"use client";

import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import ClaimReassurance from "@/components/claim/ClaimReassurance";
import { Link } from "@/i18n/routing";
import Step1Upload from "@/components/claim/Step1Upload";
import type { ClaimResumePrefill, ClaimSubmitPayload } from "@/components/claim/Step3Panel";

function loadStep2Panel() {
  return import("@/components/claim/Step2Panel");
}

function loadStep3Panel() {
  return import("@/components/claim/Step3Panel");
}

const Step2Panel = dynamic(loadStep2Panel, {
  loading: () => <div className="min-h-[28rem]" aria-hidden />,
});

const Step3Panel = dynamic(loadStep3Panel, {
  loading: () => <div className="min-h-[28rem]" aria-hidden />,
});
import { buildUploadMeta } from "@/lib/boarding-pass-file";
import { readClaimAttribution } from "@/lib/claim-attribution-client";
import { readClaimResumeTokenFromLocation } from "@/lib/claim-draft-token";
import {
  CLAIM_PROGRESS_OPEN_EVENT,
  CLAIM_PROGRESS_QUERY,
  claimProgressStarted,
  clearClaimProgress,
  peekClaimProgress,
  saveClaimProgress,
  stripClaimReminderQuery,
  type ClaimProgress,
} from "@/lib/claim-progress";
import {
  CLAIM_CONTINUE_PENDING_CLASS,
  clearClaimReturn,
  releaseClaimContinueHandoff,
  stripClaimContinueQuery,
  takeClaimContinue,
  type ClaimReturnSnapshot,
} from "@/lib/claim-return";
import { type Step2Issue } from "@/lib/claim-form-issues";
import {
  ClaimSubmitError,
  classifyClaimFailure,
  oversizedClaimFiles,
  readJsonSafe,
} from "@/lib/claim-upload-limits";
import {
  EMPTY_FLIGHT,
  isIneligibleForCompensation,
  normalizeFlightData,
  type ClaimEntryMode,
  type ClaimFlightData,
  type ClaimPassenger,
  type ClaimStatus,
  type ClaimUploadMeta,
} from "@/lib/claim-types";
import { isBrazilianLocale } from "@/lib/public-copy";

type ClaimStep = 1 | 2 | 3;

type ClaimHistoryState = {
  claimStep?: ClaimStep;
  claimDepth?: number;
};

function claimHistoryState(): ClaimHistoryState {
  if (typeof window === "undefined") return {};
  const state = window.history.state as ClaimHistoryState | null;
  return state && typeof state === "object" ? state : {};
}

function rememberClaimStep(next: ClaimStep) {
  if (typeof window === "undefined" || next === 1) return;
  const current = claimHistoryState();
  const claimDepth = next - 1;
  if (current.claimStep === next && current.claimDepth === claimDepth) return;
  window.history.pushState({ ...(window.history.state ?? {}), claimStep: next, claimDepth }, "");
}

function StepSeparators() {
  return (
    <div className="hidden md:flex gap-0.5 mx-1">
      {[...Array(6)].map((_, i) => (
        <div key={i} className="w-2 h-0.5 bg-[#d5e0f9] rounded-full" />
      ))}
    </div>
  );
}

function ClaimStepIndicator({
  step,
  onSelect,
}: {
  step: ClaimStep;
  onSelect: (target: ClaimStep) => void;
}) {
  const t = useTranslations("claim.steps");
  const steps = [
    { num: 1 as const, label: t("upload"), shortLabel: t("upload") },
    { num: 2 as const, label: t("assistantCheck"), shortLabel: t("assistantCheckShort") },
    { num: 3 as const, label: t("signSubmit"), shortLabel: t("signSubmit") },
  ];

  return (
    <div className="claim-stepper-steps flex min-w-0 flex-wrap items-center justify-end gap-y-2">
      {steps.map((s, i) => {
        const isComplete = s.num < step;
        const isActive = s.num === step;
        return (
          <div key={s.num} className="flex items-center gap-2">
            {i > 0 && <StepSeparators />}
            <button
              type="button"
              className="flex items-center gap-2 border-0 bg-transparent p-0 text-left"
              aria-current={isActive ? "step" : undefined}
              onClick={() => onSelect(s.num)}
            >
              <div
                className={`w-[30px] h-[30px] sm:w-[34px] sm:h-[34px] rounded-full flex items-center justify-center flex-shrink-0 text-sm sm:text-base font-bold leading-none ${
                  isComplete || isActive
                    ? "bg-[#2669f3] text-white"
                    : "border-2 border-[#d5e0f9] text-[#1f3664]"
                }`}
              >
                {isComplete && s.num === 1 && step > 1 ? (
                  <img src="/assets/claim/claim-checkmark.svg" alt="" aria-hidden="true" width={16} height={16} className="w-4 h-4 object-contain" />
                ) : (
                  s.num
                )}
              </div>
              <span className="text-[#1f3664] font-bold text-sm hidden md:inline 2xl:hidden">{s.shortLabel}</span>
              <span className="text-[#1f3664] font-bold text-sm hidden 2xl:inline">{s.label}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

function AssistantPill({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 bg-[#f1f5fe] rounded-full px-3 sm:px-4 py-1.5 sm:py-2">
      <img src="/assets/icons/stars.svg" alt="" aria-hidden="true" width={24} height={24} decoding="async" fetchPriority="low" className="w-5 h-5 sm:w-6 sm:h-6 object-contain" />
      <span className="text-blue-accessible font-bold text-sm sm:text-base">{label}</span>
    </div>
  );
}

function validateStep2(
  flight: ClaimFlightData,
  messages: {
    passengerRequired: string;
    flightRequired: string;
    departureRequired: string;
    arrivalRequired: string;
    dateRequired: string;
    typeRequired: string;
    connectingRequired: string;
    connectingDetailsRequired: string;
    delayRequired: string;
    noticeRequired: string;
    reasonRequired: string;
    ineligible: string;
  },
  locale?: string | null,
): Step2Issue | null {
  if (!flight.passenger.trim()) return { field: "passenger", message: messages.passengerRequired };
  if (!flight.flight.trim()) return { field: "flight", message: messages.flightRequired };
  if (!flight.routeFrom.trim()) return { field: "routeFrom", message: messages.departureRequired };
  if (!flight.routeTo.trim()) return { field: "routeTo", message: messages.arrivalRequired };
  if (!flight.date.trim()) return { field: "date", message: messages.dateRequired };

  if (flight.hadConnectingFlight === null || flight.hadConnectingFlight === undefined) {
    return { field: "connecting", message: messages.connectingRequired };
  }
  if (flight.hadConnectingFlight === true) {
    const first = flight.connectingFlights?.[0];
    if (!first?.airport.trim()) {
      return { field: "connectingAirport", message: messages.connectingDetailsRequired };
    }
    if (!first.flightNumber.trim()) {
      return { field: "connectingFlight", message: messages.connectingDetailsRequired };
    }
  }

  if (flight.status === "Unknown") return { field: "disruptionType", message: messages.typeRequired };
  if (!isBrazilianLocale(locale)) {
    if (flight.status === "Delayed" && !flight.delayDuration) return { field: "delay", message: messages.delayRequired };
    if (flight.status === "Cancelled" && !flight.cancellationNotice) {
      return { field: "notice", message: messages.noticeRequired };
    }
    if (isIneligibleForCompensation(flight, locale)) {
      return { field: "ineligible", message: messages.ineligible };
    }
  }
  if (!flight.disruptionReason) return { field: "reason", message: messages.reasonRequired };
  return null;
}

function prefillFromClaimReturn(snapshot: ClaimReturnSnapshot): ClaimResumePrefill {
  return {
    formSessionId: snapshot.formSessionId,
    odooLeadId: snapshot.odooLeadId,
    signedName: snapshot.signedName,
    contactEmail: snapshot.contactEmail,
    contactPhone: snapshot.contactPhone,
    additionalPassengers: snapshot.additionalPassengers,
    signingPassengerIndex: snapshot.signingPassengerIndex,
    signingDate: snapshot.signingDate,
    signaturePreview: snapshot.signaturePreview,
    documentSignatures: snapshot.documentSignatures,
  };
}

export default function HeroClaimForm() {
  const locale = useLocale();
  const tCommon = useTranslations("common");
  const tStep1 = useTranslations("claim.step1");
  const tStep2 = useTranslations("claim.step2");
  const tDisruption = useTranslations("claim.disruption");
  const tConnecting = useTranslations("claim.connecting");
  const tStep3 = useTranslations("claim.step3");
  const tResume = useTranslations("claim.resume");
  const tSteps = useTranslations("claim.steps");

  const [step, setStep] = useState<ClaimStep>(1);
  const [keepStep3, setKeepStep3] = useState(false);
  const stepRef = useRef<ClaimStep>(1);
  const ignoreNextPop = useRef(false);
  stepRef.current = step;
  const [entryMode, setEntryMode] = useState<ClaimEntryMode | null>(null);
  const [resumeToken, setResumeToken] = useState<string | null>(null);
  const [resumePrefill, setResumePrefill] = useState<ClaimResumePrefill | null>(null);
  const [resumeNotice, setResumeNotice] = useState<string | null>(null);
  const [isResuming, setIsResuming] = useState(false);
  const [upload, setUpload] = useState<ClaimUploadMeta | null>(null);
  const [flight, setFlight] = useState<ClaimFlightData>(EMPTY_FLIGHT);
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [step2Error, setStep2Error] = useState<Step2Issue | null>(null);
  const [boardingPassFile, setBoardingPassFile] = useState<File | null>(null);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const [stepHint, setStepHint] = useState<string | null>(null);
  const advancingRef = useRef(false);

  const resetClaim = useCallback(() => {
    clearClaimReturn();
    clearClaimProgress();
    if (upload?.previewUrl) {
      URL.revokeObjectURL(upload.previewUrl);
    }
    const depth = claimHistoryState().claimDepth ?? 0;
    if (depth > 0) {
      ignoreNextPop.current = true;
      window.history.go(-depth);
    }
    setKeepStep3(false);
    setStep(1);
    setEntryMode(null);
    setUpload(null);
    setFlight(EMPTY_FLIGHT);
    setIsExtracting(false);
    setExtractError(null);
    setStep2Error(null);
    setStepHint(null);
    setBoardingPassFile(null);
    setResumeToken(null);
    setResumePrefill(null);
    setResumeNotice(null);
  }, [upload?.previewUrl]);

  useEffect(() => {
    const token = readClaimResumeTokenFromLocation();
    if (!token) {
      return;
    }

    void loadStep3Panel();
    let cancelled = false;
    setIsResuming(true);
    setResumeNotice(tResume("loading"));

    void fetch(`/api/claim/resume/${token}`)
      .then(async (response) => {
        const data = (await response.json()) as {
          draft?: {
            formSessionId: string;
            odooLeadId: number | null;
            signedName: string;
            contactEmail: string;
            contactPhone: string;
            additionalPassengers: ClaimPassenger[];
            flight: ClaimFlightData;
          };
          error?: string;
        };

        if (cancelled) return;

        if (!response.ok || !data.draft) {
          setResumeNotice(response.status === 410 ? tResume("expired") : tResume("invalid"));
          return;
        }

        setFlight(normalizeFlightData(data.draft.flight));
        setEntryMode("manual");
        setResumeToken(token);
        setResumePrefill({
          formSessionId: data.draft.formSessionId,
          odooLeadId: data.draft.odooLeadId,
          signedName: data.draft.signedName,
          contactEmail: data.draft.contactEmail,
          contactPhone: data.draft.contactPhone,
          additionalPassengers: data.draft.additionalPassengers ?? [],
        });
        setKeepStep3(true);
        setStep(3);
        setResumeNotice(tResume("loaded"));
        document.getElementById("claim")?.scrollIntoView({ behavior: "smooth", block: "start" });
      })
      .catch(() => {
        if (!cancelled) {
          setResumeNotice(tResume("invalid"));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsResuming(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [tResume]);

  useLayoutEffect(() => {
    const snapshot = readClaimResumeTokenFromLocation() ? null : takeClaimContinue();
    stripClaimContinueQuery();
    document.documentElement.classList.remove(CLAIM_CONTINUE_PENDING_CLASS);
    if (!snapshot) return;

    setFlight(normalizeFlightData(snapshot.flight));
    setEntryMode(snapshot.entryMode);
    setResumePrefill(prefillFromClaimReturn(snapshot));
    setKeepStep3(true);
    setStep(3);
    void loadStep3Panel();
    document.getElementById("claim")?.scrollIntoView({ behavior: "auto", block: "start" });
    const handoffTimer = window.setTimeout(releaseClaimContinueHandoff, 0);
    return () => window.clearTimeout(handoffTimer);
  }, []);

  const restoreProgress = useCallback((progress: ClaimProgress | null) => {
    if (!progress || readClaimResumeTokenFromLocation()) return;
    setFlight(normalizeFlightData(progress.flight));
    setEntryMode(progress.entryMode ?? "manual");
    if (progress.step === 3) {
      setKeepStep3(true);
      void loadStep3Panel();
    } else if (progress.step === 2) {
      void loadStep2Panel();
    }
    setStep(progress.step);
    document.getElementById("claim")?.scrollIntoView({ behavior: "auto", block: "start" });
  }, []);

  useLayoutEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get(CLAIM_PROGRESS_QUERY) !== "1") return;
    restoreProgress(peekClaimProgress());
  }, [restoreProgress]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get(CLAIM_PROGRESS_QUERY) !== "1") return;
    stripClaimReminderQuery();
  }, []);

  useEffect(() => {
    const openSavedClaim = () => restoreProgress(peekClaimProgress());
    window.addEventListener(CLAIM_PROGRESS_OPEN_EVENT, openSavedClaim);
    return () => window.removeEventListener(CLAIM_PROGRESS_OPEN_EVENT, openSavedClaim);
  }, [restoreProgress]);

  useEffect(() => {
    if (!claimProgressStarted(step, flight)) return;
    const timer = window.setTimeout(() => {
      saveClaimProgress({ step, entryMode, flight });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [step, entryMode, flight]);

  const handleExtract = async (file: File) => {
    void loadStep2Panel();
    setExtractError(null);
    setIsExtracting(true);

    const advanceWithFile = () => {
      setEntryMode("upload");
      setBoardingPassFile(file);
      setUpload(buildUploadMeta(file));
      setStep(2);
      document.getElementById("claim")?.scrollIntoView({ behavior: "auto", block: "start" });
    };

    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/claim/extract-boarding-pass", {
        method: "POST",
        body: formData,
      });

      const { ok, status, data, raw } = await readJsonSafe(response);
      const flightData = data.flight as ClaimFlightData | undefined;
      const warning = typeof data.warning === "string" ? data.warning : null;
      const apiError = typeof data.error === "string" ? data.error : undefined;

      if (!ok) {
        const code = classifyClaimFailure(status, raw, apiError);
        if (code === "file_too_large" || code === "payload_too_large") {
          setExtractError(tStep1("errors.tooLarge"));
          return;
        }
        if (code === "unsupported_type") {
          setExtractError(tStep1("errors.unsupportedType"));
          return;
        }
        advanceWithFile();
        setFlight((current) => (current.status === "Unknown" ? EMPTY_FLIGHT : current));
        setExtractError(tStep1("errors.extractFailed"));
        return;
      }

      advanceWithFile();
      const read = { partial: false };
      try {
        const extracted = normalizeFlightData(flightData);
        const prefer = (next: string, current: string) => (next.trim() ? next : current);
        setFlight((current) => {
          const next = normalizeFlightData({
            ...current,
            passenger: prefer(extracted.passenger, current.passenger),
            flight: prefer(extracted.flight, current.flight),
            routeFrom: prefer(extracted.routeFrom, current.routeFrom),
            routeTo: prefer(extracted.routeTo, current.routeTo),
            date: prefer(extracted.date, current.date),
            status: extracted.status !== "Unknown" ? extracted.status : current.status,
            delay: extracted.delay || current.delay,
            delayDuration: extracted.delayDuration || current.delayDuration,
            cancellationNotice: extracted.cancellationNotice || current.cancellationNotice,
            disruptionReason: extracted.disruptionReason || current.disruptionReason,
            hadConnectingFlight: extracted.hadConnectingFlight ?? current.hadConnectingFlight ?? false,
            connectingFlights: extracted.connectingFlights?.length
              ? extracted.connectingFlights
              : current.connectingFlights,
            compensationEstimate: extracted.compensationEstimate ?? current.compensationEstimate,
          });
          const missingRoute = !next.routeFrom.trim() || !next.routeTo.trim();
          const missingDate = !next.date.trim();
          read.partial = Boolean(next.flight.trim() || next.passenger.trim()) && (missingRoute || missingDate);
          return next;
        });
      } catch (normalizeError) {
        console.error("[HeroClaimForm] normalizeFlightData failed:", normalizeError);
        setFlight((current) => (current.status === "Unknown" ? EMPTY_FLIGHT : current));
        setExtractError(tStep1("errors.extractFailed"));
        return;
      }
      setExtractError(read.partial ? tStep1("errors.extractPartial") : warning);
    } catch (error) {
      const technical = error instanceof Error ? error.message : "";
      if (/unexpected token|not valid json|request entity too large/i.test(technical)) {
        setExtractError(tStep1("errors.tooLarge"));
        return;
      }
      advanceWithFile();
      setFlight((current) => (current.status === "Unknown" ? EMPTY_FLIGHT : current));
      setExtractError(tStep1("errors.somethingWentWrong"));
    } finally {
      setIsExtracting(false);
    }
  };

  const handleDisruptionChoice = (status: "Delayed" | "Cancelled" | "Denied boarding") => {
    void loadStep2Panel();
    if (advancingRef.current) return;
    advancingRef.current = true;
    setIsAdvancing(true);
    startTransition(() => {
      setEntryMode((mode) => mode ?? "manual");
      setFlight((current) => {
        const same = current.status === status;
        return normalizeFlightData({
          ...current,
          status,
          delay: same ? current.delay : status === "Delayed" ? "" : "more_than_3",
          delayDuration: same || status === "Delayed" ? current.delayDuration : "",
          cancellationNotice: same || status === "Cancelled" ? current.cancellationNotice : "",
        });
      });
      setStep(2);
      rememberClaimStep(2);
      setIsAdvancing(false);
      advancingRef.current = false;
      document.getElementById("claim")?.scrollIntoView({ behavior: "auto", block: "start" });
    });
  };

  const handleContinueToStep3 = () => {
    const error = validateStep2(flight, {
      passengerRequired: tStep2("errors.passengerRequired"),
      flightRequired: tStep2("errors.flightRequired"),
      departureRequired: tStep2("errors.departureRequired"),
      arrivalRequired: tStep2("errors.arrivalRequired"),
      dateRequired: tStep2("errors.dateRequired"),
      typeRequired: tDisruption("errors.typeRequired"),
      connectingRequired: tConnecting("errors.connectingRequired"),
      connectingDetailsRequired: tConnecting("errors.connectingDetailsRequired"),
      delayRequired: tDisruption("errors.delayRequired"),
      noticeRequired: tDisruption("errors.noticeRequired"),
      reasonRequired: tDisruption("errors.reasonRequired"),
      ineligible: tDisruption("ineligibleTitle"),
    }, locale);
    if (error) {
      setStep2Error(error);
      return;
    }
    if (advancingRef.current) return;
    advancingRef.current = true;
    setIsAdvancing(true);
    void loadStep3Panel();
    startTransition(() => {
      setStep2Error(null);
      setKeepStep3(true);
      setStep(3);
      rememberClaimStep(3);
      setIsAdvancing(false);
      advancingRef.current = false;
      document.getElementById("claim")?.scrollIntoView({ behavior: "auto", block: "start" });
    });
  };

  useEffect(() => {
    setStepHint(null);
  }, [step]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      if (ignoreNextPop.current) {
        ignoreNextPop.current = false;
        return;
      }
      const next = (event.state as ClaimHistoryState | null)?.claimStep;
      if (next === 2 || next === 3) {
        if (next === 3) setKeepStep3(true);
        setStep(next);
        document.getElementById("claim")?.scrollIntoView({ behavior: "auto", block: "start" });
        return;
      }
      if (stepRef.current > 1) {
        setStep(1);
        document.getElementById("claim")?.scrollIntoView({ behavior: "auto", block: "start" });
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const handleStepSelect = (target: ClaimStep) => {
    if (isResuming || isAdvancing || target === step) return;
    if (target < step) {
      const history = claimHistoryState();
      if (history.claimStep === step && history.claimDepth) {
        const targetDepth = target === 1 ? 0 : target - 1;
        window.history.go(targetDepth - history.claimDepth);
        return;
      }
      setStep(target);
      return;
    }
    if (step === 2) {
      handleContinueToStep3();
      return;
    }
    setStepHint(tSteps("finishThisStep"));
  };

  const handleClaimSubmit = async (payload: ClaimSubmitPayload) => {
    if (!entryMode) {
      throw new Error(tStep3("errors.sessionExpired"));
    }

    const formData = new FormData();
    formData.append("entryMode", entryMode);
    formData.append("signedName", payload.signedName);
    formData.append("contactEmail", payload.contactEmail);
    formData.append("contactPhone", payload.contactPhone);
    formData.append("flight", JSON.stringify(flight));
    formData.append("acceptedDocuments", JSON.stringify(payload.acceptedDocuments));
    formData.append("documentSignatures", JSON.stringify(payload.documentSignatures));
    formData.append("additionalPassengers", JSON.stringify(payload.additionalPassengers));
    formData.append("userAgent", navigator.userAgent);
    formData.append("locale", locale);
    if (payload.odooLeadId) {
      formData.append("odooLeadId", String(payload.odooLeadId));
    }
    formData.append("formSessionId", payload.formSessionId);
    formData.append("attribution", JSON.stringify(readClaimAttribution()));
    if (resumeToken) {
      formData.append("resumeToken", resumeToken);
    }

    if (boardingPassFile) {
      formData.append("file", boardingPassFile);
    }
    if (payload.claimDocuments.passportCopy) {
      formData.append("passportCopy", payload.claimDocuments.passportCopy);
    }
    if (payload.claimDocuments.bookingConfirmation) {
      formData.append("bookingConfirmation", payload.claimDocuments.bookingConfirmation);
    }
    if (payload.claimDocuments.expensesReceipts) {
      formData.append("expensesReceipts", payload.claimDocuments.expensesReceipts);
    }
    for (const file of payload.claimDocuments.otherDocuments ?? []) {
      formData.append("otherDocuments", file);
    }
    if (payload.whatHappened?.trim()) {
      formData.append("whatHappened", payload.whatHappened.trim().slice(0, 4000));
    }

    const uploadFiles = [
      boardingPassFile ? { name: boardingPassFile.name, size: boardingPassFile.size } : null,
      payload.claimDocuments.passportCopy
        ? { name: payload.claimDocuments.passportCopy.name, size: payload.claimDocuments.passportCopy.size }
        : null,
      payload.claimDocuments.bookingConfirmation
        ? {
            name: payload.claimDocuments.bookingConfirmation.name,
            size: payload.claimDocuments.bookingConfirmation.size,
          }
        : null,
      payload.claimDocuments.expensesReceipts
        ? {
            name: payload.claimDocuments.expensesReceipts.name,
            size: payload.claimDocuments.expensesReceipts.size,
          }
        : null,
      ...(payload.claimDocuments.otherDocuments ?? []).map((file) => ({ name: file.name, size: file.size })),
    ].filter((file): file is { name: string; size: number } => Boolean(file));
    const oversized = oversizedClaimFiles(uploadFiles);
    if (oversized.length > 0) {
      throw new ClaimSubmitError(
        "payload_too_large",
        oversized.map((file) => file.name),
      );
    }

    const response = await fetch("/api/claim/submit", {
      method: "POST",
      body: formData,
    });

    const { ok, status, data, raw } = await readJsonSafe(response);
    const trackingNumber = typeof data.trackingNumber === "string" ? data.trackingNumber : undefined;
    const claimStatus = data.status as ClaimStatus | undefined;
    const apiError = typeof data.error === "string" ? data.error : undefined;

    if (!ok || !trackingNumber || !claimStatus) {
      const code = classifyClaimFailure(status, raw, apiError);
      throw new ClaimSubmitError(
        code,
        uploadFiles.map((file) => file.name),
      );
    }

    clearClaimReturn();
    clearClaimProgress();
    return {
      trackingNumber,
      status: claimStatus,
    };
  };

  const isExpanded = step > 1;

  return (
    <div
      data-clarity-unmask="true"
      data-expanded={isExpanded ? "true" : "false"}
      className={`claim-form-shell bg-[#fefefe] mx-auto text-left overflow-x-clip ${
        isExpanded
          ? "rounded-[24px] xl:rounded-[38px] shadow-[0_1px_1px_1px_rgba(0,0,0,0.05)] max-w-full lg:max-w-[960px] xl:max-w-[1550px] w-full"
          : "rounded-[24px] xl:rounded-[32px] max-w-full lg:max-w-[960px] xl:max-w-[1100px] w-full"
      }`}
    >
      <div className="claim-stepper sticky top-16 xl:top-[90px] z-20 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 sm:px-6 xl:px-8 pt-6 sm:pt-7 xl:pt-8 pb-3 sm:pb-4 bg-[#fefefe]">
        <AssistantPill label={tCommon("assistantName")} />
        <ClaimStepIndicator step={step} onSelect={handleStepSelect} />
      </div>

      {stepHint && (
        <p className="px-4 sm:px-6 xl:px-8 pb-3 text-sm text-[#1f3664] text-left" role="status">
          {stepHint}
        </p>
      )}

      {resumeNotice && (
        <p className="px-4 sm:px-6 xl:px-8 pb-3 text-sm text-[#1f3664] text-left">{resumeNotice}</p>
      )}

      {step === 1 && !isResuming && (
        <Step1Upload
          isAdvancing={isAdvancing}
          onChooseDisruption={handleDisruptionChoice}
        />
      )}

      {entryMode && (
        <div hidden={step === 1} className={step === 1 ? "hidden" : "px-4 pb-4 xl:px-6 xl:pb-6"}>
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[240px_minmax(0,1fr)] xl:items-start xl:gap-8">
            <ClaimReassurance />
            <div hidden={step !== 2} className={step === 2 ? undefined : "hidden"}>
              <Step2Panel
                flight={flight}
                isAdvancing={isAdvancing}
                isExtracting={isExtracting}
                validationError={step2Error}
                extractWarning={extractError}
                attachedName={upload?.fileName ?? boardingPassFile?.name ?? null}
                onFlightChange={(next) => {
                  setFlight(next);
                  setStep2Error(null);
                }}
                onExtract={handleExtract}
                onDelete={resetClaim}
                onContinue={handleContinueToStep3}
              />
            </div>
            {keepStep3 && (
              <div hidden={step !== 3} className={step === 3 ? undefined : "hidden"}>
                <Step3Panel
                  flight={flight}
                  entryMode={entryMode}
                  locale={locale}
                  resumePrefill={resumePrefill}
                  attachedUpload={
                    boardingPassFile
                      ? { name: boardingPassFile.name, size: boardingPassFile.size }
                      : null
                  }
                  onDelete={resetClaim}
                  onSubmit={handleClaimSubmit}
                />
              </div>
            )}
          </div>
        </div>
      )}
      <p className="px-4 pb-6 text-sm text-[#5a6d8f] sm:px-6 xl:px-8">
        {tStep3("anyQuestion")}{" "}
        <Link href="/faq" className="font-bold text-[#2669f3] hover:underline">
          {tStep3("seeFaq")}
        </Link>
      </p>
    </div>
  );
}

"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";

type ClaimFeesDialogProps = {
  locale: string;
  open: boolean;
  onClose: () => void;
};

export default function ClaimFeesDialog({ locale, open, onClose }: ClaimFeesDialogProps) {
  const t = useTranslations("claim.step3");

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center bg-[#1f3664]/40 p-3 sm:items-center sm:p-6"
      role="presentation"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("feesTitle")}
        className="flex h-[min(80vh,760px)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#d5e0f9] px-4 py-3">
          <p className="font-bold text-[#1f3664]">{t("feesTitle")}</p>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("closeFees")}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-xl leading-none text-[#1f3664] hover:bg-[#f4f7ff]"
          >
            ×
          </button>
        </div>
        <iframe title={t("feesTitle")} src={`/${locale}/prices?embed=1`} className="min-h-0 w-full flex-1 border-0 bg-white" />
      </div>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

const DISMISS_KEY = "compensall.europe-cancellations.dismissed";

export default function EuropeCancellationsNotice() {
  const t = useTranslations("common");
  const [cancelled, setCancelled] = useState<number | null>(null);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("embed") === "1") {
      return;
    }
    try {
      if (sessionStorage.getItem(DISMISS_KEY) === "1") {
        return;
      }
    } catch {
      // sessionStorage can be blocked.
    }

    const controller = new AbortController();
    fetch("/api/flights/europe-cancellations", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { cancelled?: number };
        if (typeof body.cancelled === "number" && Number.isFinite(body.cancelled)) {
          setCancelled(body.cancelled);
        }
      })
      .catch(() => {
        // Leave the notice hidden when the count is unavailable.
      });

    return () => controller.abort();
  }, []);

  if (cancelled === null) {
    return null;
  }

  const dismiss = () => {
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // Still hide it for this view.
    }
    setCancelled(null);
  };

  return (
    <div
      className="fixed left-4 z-30 max-w-[280px] rounded-2xl bg-white px-4 py-3 text-[#1f3664] shadow-[0_12px_32px_rgba(31,54,100,0.18)] sm:left-6"
      style={{
        bottom:
          "calc(var(--cookie-banner-offset, 0px) + 1.25rem + env(safe-area-inset-bottom, 0px))",
      }}
      role="status"
    >
      <div className="flex items-start gap-3">
        <p className="text-sm font-semibold leading-snug">{t("europeCancellations", { count: cancelled })}</p>
        <button
          type="button"
          className="shrink-0 text-lg leading-none text-[#5a6d8f]"
          aria-label={t("europeCancellationsDismiss")}
          onClick={dismiss}
        >
          ×
        </button>
      </div>
    </div>
  );
}

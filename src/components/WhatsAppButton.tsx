"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { parseAppLocale } from "@/i18n/routing";
import { gtmId } from "@/lib/gtm";
import { whatsAppHref } from "@/lib/whatsapp";
import WhatsAppIcon from "@/components/WhatsAppIcon";

export default function WhatsAppButton() {
  const t = useTranslations("common");
  const locale = parseAppLocale(useLocale());
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setVisible(new URLSearchParams(window.location.search).get("embed") !== "1");
  }, []);

  if (!visible) return null;

  return (
    <a
      href={whatsAppHref(locale, t("whatsAppGreeting"))}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t("whatsAppLabel")}
      className="fixed right-4 z-[45] flex h-14 w-14 items-center justify-center rounded-full bg-[#25D366] text-white shadow-[0_10px_28px_rgba(18,140,78,0.4)] hover:bg-[#1ebe5d] sm:right-6"
      style={{
        bottom:
          "calc(var(--cookie-banner-offset, 0px) + var(--floating-claim-offset, 0px) + 1.25rem + env(safe-area-inset-bottom, 0px))",
      }}
      {...gtmId("whatsapp_chat")}
    >
      <WhatsAppIcon className="h-7 w-7" />
    </a>
  );
}

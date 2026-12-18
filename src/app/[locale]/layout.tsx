import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import AttributionCapture from "@/components/AttributionCapture";
import ClaimProgressBanner from "@/components/ClaimProgressBanner";
import DeferredAnchorScroll from "@/components/DeferredAnchorScroll";
import DeferredCookieBanner from "@/components/DeferredCookieBanner";
import EarlyDocumentScripts from "@/components/EarlyDocumentScripts";
import GoogleTagManager from "@/components/GoogleTagManager";
import OpenAIPixel from "@/components/OpenAIPixel";
import EuropeCancellationsNotice from "@/components/EuropeCancellationsNotice";
import WebViewGuard from "@/components/WebViewGuard";
import WhatsAppButton from "@/components/WhatsAppButton";
import JsonLd from "@/components/seo/JsonLd";
import { routing, type AppLocale } from "@/i18n/routing";
import { buildOrganizationSchema, buildWebSiteSchema } from "@/lib/structured-data";
import { openSans } from "@/lib/site-fonts-next";
import { claimCriticalCss } from "@/lib/claim-critical-css";
import { getSiteMetadata, HTML_LANG_MAP } from "@/lib/site-metadata";
import "../globals.css";

type LocaleLayoutProps = {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const appLocale = locale as AppLocale;
  const t = await getTranslations({ locale: appLocale, namespace: "metadata.site" });

  return getSiteMetadata(appLocale, {
    title: t("title"),
    description: t("description"),
  });
}

export default async function LocaleLayout({ children, params }: LocaleLayoutProps) {
  const { locale } = await params;

  if (!routing.locales.includes(locale as AppLocale)) {
    notFound();
  }

  setRequestLocale(locale);
  const messages = await getMessages();
  const tMeta = await getTranslations("metadata.site");
  const siteDescription = tMeta("description");

  return (
    <html lang={HTML_LANG_MAP[locale as AppLocale]} className={openSans.variable} suppressHydrationWarning>
      <head>
        <style dangerouslySetInnerHTML={{ __html: claimCriticalCss }} />
      </head>
      <body className={openSans.className} suppressHydrationWarning>
        <EarlyDocumentScripts />
        <NextIntlClientProvider messages={messages}>
          <JsonLd data={[buildOrganizationSchema(siteDescription), buildWebSiteSchema(siteDescription)]} />
          <div className="site-viewport min-w-0 overflow-x-clip">
            <WebViewGuard />
            <AttributionCapture />
            <GoogleTagManager />
            <OpenAIPixel />
            <EuropeCancellationsNotice />
            <DeferredAnchorScroll />
            <DeferredCookieBanner />
            <ClaimProgressBanner />
            <WhatsAppButton />
            {children}
          </div>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}

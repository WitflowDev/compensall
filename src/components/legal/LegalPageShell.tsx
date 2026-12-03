import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import MarkdownDownloadButton from "@/components/MarkdownDownloadButton";
import { Link } from "@/i18n/routing";

type LegalPageShellProps = {
  title: string;
  breadcrumbLabel: string;
  summary: string;
  children: ReactNode;
  /** Prices opened from the claim form: the article only, without the site header. */
  embed?: boolean;
};

export default async function LegalPageShell({
  title,
  breadcrumbLabel,
  summary,
  children,
  embed = false,
}: LegalPageShellProps) {
  const t = await getTranslations("common");

  if (embed) {
    return (
      <div className="bg-white px-6 py-6 text-[#1f3664]">
        <h1 className="font-bold text-2xl text-[#1f3664] mb-2">{title}</h1>
        <p className="text-sm text-[#5a6d8f] mb-6 leading-relaxed">{summary}</p>
        {children}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f8faff] flex flex-col">
      <Header />

      <div className="max-w-[1100px] mx-auto px-6 py-16">
        <nav className="flex items-center gap-2 text-sm text-muted mb-8">
          <Link href="/" className="hover:text-[#2669f3] transition-colors">
            {t("home")}
          </Link>
          <span>/</span>
          <span className="text-[#1f3664] font-medium">{breadcrumbLabel}</span>
        </nav>

        <div className="bg-white rounded-2xl border border-[#d5e0f9] shadow-sm">
          <div className="rounded-t-2xl bg-gradient-to-r from-[#1f3664] to-[#2669f3] px-8 py-8">
            <p className="text-white/70 text-sm mb-1">{t("legal")}</p>
            <h1 className="font-bold text-white text-2xl md:text-3xl">
              {title}
              <MarkdownDownloadButton tone="onDark" />
            </h1>
            <p className="text-white/80 text-sm md:text-base mt-3 max-w-[640px] leading-relaxed">
              {summary}
            </p>
          </div>

          <div className="px-8 py-8 text-[#1f3664]">{children}</div>
        </div>
      </div>

      <Footer />
    </div>
  );
}

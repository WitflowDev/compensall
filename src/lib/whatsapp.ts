import type { AppLocale } from "@/i18n/routing";

/** Compensall WhatsApp Business number, digits only, for wa.me links. */
export const WHATSAPP_PHONE = "351923391980";

/** Meta template language code for the page locale. The chat greeting ends with `lang:<code>`. */
export function whatsAppLanguageCode(locale: AppLocale): string {
  switch (locale) {
    case "en":
      return "en";
    case "pt":
      return "pt_PT";
    case "pt-BR":
      return "pt_BR";
    case "fr":
      return "fr";
    case "es":
      return "es";
    case "ro":
      return "ro";
    case "hu":
      return "hu";
    case "sq":
      return "sq";
    case "de":
      return "de";
    case "nl":
      return "nl";
    default: {
      const exhaustive: never = locale;
      return exhaustive;
    }
  }
}

export function whatsAppHref(locale: AppLocale, greeting: string): string {
  const text = `${greeting.trim()}\nlang:${whatsAppLanguageCode(locale)}`;
  return `https://wa.me/${WHATSAPP_PHONE}?text=${encodeURIComponent(text)}`;
}

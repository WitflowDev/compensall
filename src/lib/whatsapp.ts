/** Compensall WhatsApp Business number, digits only, for wa.me links. */
export const WHATSAPP_PHONE = "351923391980";

export function whatsAppHref(greeting: string): string {
  return `https://wa.me/${WHATSAPP_PHONE}?text=${encodeURIComponent(greeting.trim())}`;
}

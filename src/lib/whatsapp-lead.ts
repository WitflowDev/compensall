import { isValidClaimPhone, toE164Phone } from "@/lib/phone";
import { toDateInputValue } from "@/lib/resolve-boarding-pass-references";

/** Odoo utm.source. The existing site lead uses "Compensall Website". */
export const WHATSAPP_LEAD_SOURCE = "WhatsApp";
/** Odoo utm.medium. */
export const WHATSAPP_LEAD_MEDIUM = "WhatsApp Flow";
/** Odoo utm.campaign. Kept off the website campaign so abandoned-form mail does not run. */
export const WHATSAPP_LEAD_CAMPAIGN = "WhatsApp Eligibility";
/** CRM tag. Not "Form Incomplete": that tag feeds the website recovery emails. */
export const WHATSAPP_LEAD_TAG = "WhatsApp";

export type WhatsAppLeadInput = {
  name: string;
  flightNumber: string;
  /** ISO date, YYYY-MM-DD. */
  flightDate: string;
  /** E.164, including the leading plus. */
  phone: string;
  email: string | null;
  /** Language code as sent by the Flow, such as pt_PT. */
  lang: string | null;
  /** Site locale used only to apply the Brazil tag. */
  locale: string | null;
};

export type WhatsAppLeadParseResult =
  | { ok: true; lead: WhatsAppLeadInput }
  | { ok: false; error: string };

const NAME_KEYS = ["name", "fullName", "full_name", "passenger"] as const;
const FLIGHT_KEYS = ["flightNumber", "flight_number", "flight"] as const;
const DATE_KEYS = ["flightDate", "flight_date", "date"] as const;
const PHONE_KEYS = ["phone", "phoneNumber", "phone_number", "wa_id"] as const;
const EMAIL_KEYS = ["email", "email_from"] as const;
const LANG_KEYS = ["lang", "language", "locale"] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function pickString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function leadRecord(raw: unknown): Record<string, unknown> | null {
  const record = asRecord(raw);
  if (!record) {
    return null;
  }
  if (pickString(record, NAME_KEYS) || pickString(record, FLIGHT_KEYS)) {
    return record;
  }
  return asRecord(record.data) ?? record;
}

export function normalizeWhatsAppPhone(raw: string): string {
  const compact = raw.trim().replace(/[^\d+]/g, "");
  if (!compact) {
    return "";
  }
  const international = compact.startsWith("+") ? compact : `+${compact.replace(/^00/, "")}`;
  if (!isValidClaimPhone(international)) {
    return "";
  }
  return toE164Phone(international);
}

export function normalizeWhatsAppFlightNumber(raw: string): string {
  const compact = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z]{1,3}\d{1,4}[A-Z]?$/.test(compact)) {
    return "";
  }
  return compact;
}

export function whatsAppLocale(lang: string | null): string | null {
  if (!lang) {
    return null;
  }
  const normalized = lang.trim().replace(/_/g, "-");
  if (/^pt-pt$/i.test(normalized)) {
    return "pt";
  }
  if (/^pt-br$/i.test(normalized)) {
    return "pt-BR";
  }
  return normalized.slice(0, 12) || null;
}

export function whatsAppLeadRef(input: Pick<WhatsAppLeadInput, "phone" | "flightNumber" | "flightDate">): string {
  return `WhatsApp ref: ${input.phone}|${input.flightNumber}|${input.flightDate}`;
}

export function buildWhatsAppLeadDescription(input: WhatsAppLeadInput): string {
  const lines = [
    "Source: WhatsApp",
    whatsAppLeadRef(input),
    "",
    "Flight details",
    `Passenger: ${input.name}`,
    `Flight: ${input.flightNumber}`,
    `Date: ${input.flightDate}`,
    `Phone: ${input.phone}`,
    input.email ? `Email: ${input.email}` : null,
    input.lang ? `Language: ${input.lang}` : null,
  ];
  return lines.filter((line) => line !== null).join("\n");
}

export function parseWhatsAppLeadBody(raw: unknown): WhatsAppLeadParseResult {
  const record = leadRecord(raw);
  if (!record) {
    return { ok: false, error: "Invalid JSON body." };
  }

  const name = pickString(record, NAME_KEYS).replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 120 || !/\p{L}/u.test(name)) {
    return { ok: false, error: "A passenger name is required." };
  }

  const flightNumber = normalizeWhatsAppFlightNumber(pickString(record, FLIGHT_KEYS));
  if (!flightNumber) {
    return { ok: false, error: "A flight number is required." };
  }

  const flightDate = toDateInputValue(pickString(record, DATE_KEYS));
  if (!flightDate) {
    return { ok: false, error: "A flight date is required." };
  }

  const phone = normalizeWhatsAppPhone(pickString(record, PHONE_KEYS));
  if (!phone) {
    return { ok: false, error: "A phone number is required." };
  }

  const emailRaw = pickString(record, EMAIL_KEYS);
  if (emailRaw && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
    return { ok: false, error: "Invalid email." };
  }

  const lang = pickString(record, LANG_KEYS).slice(0, 12) || null;

  return {
    ok: true,
    lead: {
      name,
      flightNumber,
      flightDate,
      phone,
      email: emailRaw || null,
      lang,
      locale: whatsAppLocale(lang),
    },
  };
}

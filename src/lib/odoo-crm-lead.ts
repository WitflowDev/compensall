import {
  DEFAULT_CLAIM_ATTRIBUTION,
  userDeviceFromUserAgent,
  type ClaimAttribution,
} from "@/lib/claim-attribution";
import type {
  ClaimEntryMode,
  ClaimFlightData,
  ClaimPassenger,
  ClaimVerification,
} from "@/lib/claim-types";

/** Helpdesk and CRM tag for a claim started on the Brazilian site. */
export const BRAZIL_CLAIM_TAG = "BR";
/** Average shown on the Brazilian site. One amount per case, in reais, not the European distance tariff. */
export const BRAZIL_AVERAGE_COMPENSATION_BRL = 9000;
import { estimateCompensationForFlight, euroAmountForDistanceBand } from "@/lib/compensation-estimate";
import { isBrazilianLocale } from "@/lib/public-copy";
import { lookupAirlineByCarrierCode } from "@/lib/lookup-airline";
import { formatRouteLabel, lookupAirportByIata, normalizeIata } from "@/lib/lookup-airport";
import { toDateInputValue } from "@/lib/resolve-boarding-pass-references";
import { isClaimResumeToken } from "@/lib/claim-draft-token";
import { generateTrackingNumber } from "@/lib/claim-tracking";
import { poaPdfFileName } from "@/lib/build-signed-poa-pdf";
import {
  WHATSAPP_LEAD_CAMPAIGN,
  WHATSAPP_LEAD_MEDIUM,
  WHATSAPP_LEAD_SOURCE,
  WHATSAPP_LEAD_TAG,
  buildWhatsAppLeadDescription,
  whatsAppLeadRef,
  type WhatsAppLeadInput,
} from "@/lib/whatsapp-lead";
import {
  getOdooConfig,
  isOdooConfigured,
  odooArchiveCrmLeads,
  odooAttachFilesToHelpdeskTicket,
  odooCreateCrmLead,
  odooCreateHelpdeskTicket,
  odooFindHelpdeskStageId,
  odooRemoveHelpdeskTagByName,
  odooReadHelpdeskTicketRef,
  odooWriteHelpdeskTicketFields,
  odooFindActiveCrmLeadsForArchive,
  odooFindHelpdeskTicketByTrackingNumber,
  odooFindActiveLeadByMarker,
  odooFindLeadBySessionId,
  odooFindOrCreatePartner,
  odooFindCurrencyIdByCode,
  odooResolveUtmIds,
  odooUpdateCrmLead,
  odooUpdateHelpdeskTicket,
  type OdooAttachmentInput,
  type OdooCrmLeadArchiveCandidate,
  type OdooCrmLeadSummary,
  type OdooHelpdeskTicketSummary,
} from "@/lib/odoo-client";

export type { OdooCrmLeadSummary, OdooHelpdeskTicketSummary };

export type OdooClaimLeadInput = {
  trackingNumber: string;
  signedName: string;
  contactEmail: string;
  contactPhone?: string | null;
  entryMode: ClaimEntryMode;
  flight: ClaimFlightData;
  verification: ClaimVerification;
  siteUrl: string;
  locale?: string | null;
  landingPage?: string | null;
  attribution?: ClaimAttribution | null;
  userAgent?: string | null;
  odooLeadId?: number | null;
  formSessionId?: string | null;
  resumeToken?: string | null;
  /** PNG signature as raw base64 (no data: prefix). */
  signaturePngBase64?: string | null;
  /** Signed PoA HTML as UTF-8 base64. */
  signedPoaHtmlBase64?: string | null;
  /** Signed PoA PDF as raw base64. Replaces the old Odoo report for this passenger. */
  signedPoaPdfBase64?: string | null;
  boardingPass?: {
    fileName: string;
    mimeType: string;
    base64: string;
  } | null;
  /** Extra supporting docs (legacy / misc attachments). */
  additionalDocuments?: Array<{
    fileName: string;
    mimeType: string;
    base64: string;
  }> | null;
  claimDocuments?: {
    passportCopy?: { fileName: string; mimeType: string; base64: string } | null;
    bookingConfirmation?: { fileName: string; mimeType: string; base64: string } | null;
    expensesReceipts?: { fileName: string; mimeType: string; base64: string } | null;
    otherDocuments?: Array<{ fileName: string; mimeType: string; base64: string }> | null;
  } | null;
  /** Passenger's free-text account. Stored in Helpdesk `x_studio_comentrio`. */
  whatHappened?: string | null;
  additionalPassengers?: Array<
    ClaimPassenger & {
      signaturePngBase64?: string | null;
      signedPoaHtmlBase64?: string | null;
      signedPoaPdfBase64?: string | null;
    }
  > | null;
};

/** Odoo URL widgets reject hashes and turn `/en/#claim` into `http:///en/#claim`. */
function toOdooLeadUrl(url: string | null | undefined): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) {
    return undefined;
  }

  const withoutHash = trimmed.replace(/#.*$/, "");
  if (!/^https?:\/\//i.test(withoutHash)) {
    return undefined;
  }

  return withoutHash;
}

export type OdooPartialClaimLeadInput = {
  formSessionId: string;
  signedName: string;
  contactEmail: string;
  contactPhone?: string | null;
  entryMode: ClaimEntryMode;
  flight: ClaimFlightData;
  siteUrl: string;
  locale?: string | null;
  landingPage?: string | null;
  resumeUrl?: string | null;
  odooWebsiteUrl?: string | null;
  attribution?: ClaimAttribution | null;
  odooLeadId?: number | null;
  step?: string;
  additionalPassengers?: ClaimPassenger[] | null;
};

export type OdooClaimSyncResult = {
  lead: OdooCrmLeadSummary | null;
  ticket: OdooHelpdeskTicketSummary | null;
};

function escapeOdooHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripNameTitle(value: string): string {
  return value.replace(/\b(MR|MRS|MS|MISS|DR|M|MME|MLLE)\b\.?/gi, "").replace(/\s+/g, " ").trim();
}

function splitPassengerName(fullName: string): { firstName: string; lastName: string } {
  const trimmed = fullName.trim();
  if (!trimmed) {
    return { firstName: "", lastName: "" };
  }

  if (trimmed.includes("/")) {
    const [lastName, firstName] = trimmed.split("/").map((part) => part.trim());
    return {
      firstName: stripNameTitle(firstName || trimmed),
      lastName: lastName || "",
    };
  }

  // Boarding-pass style: "COELHO, FERNANDO MR"
  if (trimmed.includes(",")) {
    const [lastName, firstPart = ""] = trimmed.split(",").map((part) => part.trim());
    return {
      firstName: stripNameTitle(firstPart) || firstPart,
      lastName: lastName || "",
    };
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) {
    return { firstName: stripNameTitle(parts[0]), lastName: "" };
  }

  return {
    firstName: stripNameTitle(parts[0]),
    lastName: parts.slice(1).join(" "),
  };
}

function toOdooDate(value: string): string | undefined {
  const iso = toDateInputValue(value);
  return iso || undefined;
}

function formatOdooAirportField(route: string): string {
  const iata = normalizeIata(route);
  const airport = iata ? lookupAirportByIata(iata) : null;
  if (airport?.name && airport.iata) {
    return `${airport.name} - ${airport.iata}`;
  }
  return formatRouteLabel(route);
}

function itineraryHasConnection(flight: ClaimFlightData): boolean {
  if (flight.hadConnectingFlight === true) {
    return true;
  }

  return (flight.connectingFlights ?? []).some(
    (leg) => Boolean(leg.airport.trim()) || Boolean(leg.flightNumber.trim()),
  );
}

function mapDisruptionType(flight: ClaimFlightData): string | undefined {
  if (itineraryHasConnection(flight)) {
    return "missed_connection";
  }

  switch (flight.status) {
    case "Delayed":
      return "delayed";
    case "Cancelled":
      return "cancelled";
    case "Denied boarding":
      return "denied_boarding";
    case "Unknown":
      return undefined;
    default: {
      const exhaustive: never = flight.status;
      return exhaustive;
    }
  }
}

function resolveAttribution(attribution?: ClaimAttribution | null): ClaimAttribution {
  return {
    source: attribution?.source.trim() || DEFAULT_CLAIM_ATTRIBUTION.source,
    medium: attribution?.medium.trim() || DEFAULT_CLAIM_ATTRIBUTION.medium,
    campaign: attribution?.campaign.trim() || "",
  };
}

function leadUtmOptions(attribution?: ClaimAttribution | null): {
  utmSourceName: string;
  utmMediumName: string;
  utmCampaignName?: string;
} {
  const resolved = resolveAttribution(attribution);
  return {
    utmSourceName: resolved.source,
    utmMediumName: resolved.medium,
    ...(resolved.campaign ? { utmCampaignName: resolved.campaign } : {}),
  };
}

function mapDelayDuration(flight: ClaimFlightData): string | undefined {
  if (flight.status === "Cancelled" || flight.status === "Denied boarding") {
    return "more_than_3";
  }

  if (flight.delayDuration === "more_than_3" || flight.delayDuration === "less_than_3") {
    return flight.delayDuration;
  }

  const delay = flight.delay;
  if (delay === "more_than_3" || delay === "less_than_3") {
    return delay;
  }

  const hoursMatch = delay.match(/(\d+(?:[.,]\d+)?)\s*h/i);
  const hours = hoursMatch ? Number.parseFloat(hoursMatch[1]!.replace(",", ".")) : Number.NaN;
  if (Number.isFinite(hours)) {
    return hours >= 3 ? "more_than_3" : "less_than_3";
  }

  const minutesMatch = delay.match(/(\d+)\s*m/i);
  const minutes = minutesMatch ? Number.parseInt(minutesMatch[1]!, 10) : Number.NaN;
  if (Number.isFinite(minutes)) {
    return minutes >= 180 ? "more_than_3" : "less_than_3";
  }

  return undefined;
}

function resolveAirlineName(flightNumber: string): string | undefined {
  const upper = flightNumber.trim().toUpperCase().replace(/\s+/g, "");
  const three = upper.match(/^([A-Z]{3})(\d+)/);
  if (three) {
    const named = lookupAirlineByCarrierCode(three[1]);
    if (named) return named;
  }

  const two = upper.match(/^([A-Z0-9]{2})(\d+)/);
  if (!two) {
    return undefined;
  }

  return lookupAirlineByCarrierCode(two[1]) ?? two[1];
}

export function helpdeskClaimValue(
  locale: string | null | undefined,
  flight: ClaimFlightData,
  passengerCount: number,
): { amount: number; currencyCode: "BRL" | "EUR" } | null {
  if (isBrazilianLocale(locale)) {
    return { amount: BRAZIL_AVERAGE_COMPENSATION_BRL, currencyCode: "BRL" };
  }

  const estimate = estimateCompensationForFlight(flight, locale);
  if (!estimate) return null;
  return {
    amount: passengerCount * euroAmountForDistanceBand(estimate.band),
    currencyCode: "EUR",
  };
}

export function claimTagNames(
  locale: string | null | undefined,
  base: Array<string | null | undefined>,
): Array<string | null | undefined> {
  return isBrazilianLocale(locale) ? [...base, BRAZIL_CLAIM_TAG] : base;
}

function buildHelpdeskTicketValues(input: OdooClaimLeadInput): Record<string, unknown> {
  const { firstName, lastName } = splitPassengerName(input.signedName || input.flight.passenger);
  const flightDate = toOdooDate(input.flight.date);
  const disruptionType = mapDisruptionType(input.flight);
  const delayDuration = mapDelayDuration(input.flight);
  const airline = resolveAirlineName(input.flight.flight);
  const trackUrl = `${input.siteUrl.replace(/\/$/, "")}/track/${input.trackingNumber}`;
  const phone = input.contactPhone?.trim() || "";
  const extraPassengers = (input.additionalPassengers ?? []).slice(0, 9);
  const passengerCount = Math.min(10, 1 + extraPassengers.length);

  const teamIdRaw = process.env.ODOO_HELPDESK_TEAM_ID?.trim();
  const teamId = teamIdRaw ? Number.parseInt(teamIdRaw, 10) : 2;

  const values: Record<string, unknown> = {
    name: `Compensall claim ${input.trackingNumber} — ${input.flight.flight}`,
    partner_name: input.signedName.trim(),
    partner_email: input.contactEmail.trim(),
    // Compensall Helpdesk team (not Aireclaim team_id 1).
    team_id: Number.isFinite(teamId) ? teamId : 2,
    x_studio_first_name: firstName,
    x_studio_last_name: lastName,
    x_studio_email: input.contactEmail.trim(),
    x_studio_flight_number: input.flight.flight.trim(),
    x_studio_departed_from: formatRouteLabel(input.flight.routeFrom),
    x_studio_final_destination: formatRouteLabel(input.flight.routeTo),
    x_studio_number_of_passengers: String(passengerCount),
    x_studio_poa_confirm: true,
    // Keep description empty of ops-email HTML — case data lives in studio fields.
    description: `<p><a href="${trackUrl}">Track ${input.trackingNumber}</a></p>`,
  };

  if (phone) {
    values.partner_phone = phone;
    values.x_studio_phone = phone;
  }

  const bookingReference = input.flight.bookingReference?.trim();
  if (bookingReference) {
    values.x_studio_booking_reference = bookingReference;
  }

  if (flightDate) {
    values.x_studio_flight_date = flightDate;
  }
  if (disruptionType) {
    values.x_studio_disruption_type = disruptionType;
  }
  if (delayDuration) {
    values.x_studio_delay_duration = delayDuration;
  }
  if (airline) {
    values.x_studio_airline = airline;
  }
  const hasConnection = itineraryHasConnection(input.flight);
  if (hasConnection) {
    values.x_studio_connecting_flights = true;
  } else if (typeof input.flight.hadConnectingFlight === "boolean") {
    values.x_studio_connecting_flights = input.flight.hadConnectingFlight;
  }

  const claimValue = helpdeskClaimValue(input.locale, input.flight, passengerCount);
  if (claimValue) {
    values.x_studio_montante = claimValue.amount;
  }

  const connectingLegs = (input.flight.connectingFlights ?? [])
    .filter((leg) => leg.airport.trim() || leg.flightNumber.trim())
    .slice(0, 4);
  if (connectingLegs.length > 0) {
    const connectingLines = connectingLegs
      .map((leg, index) => {
        const airport = formatOdooAirportField(leg.airport) || "—";
        const flightNumber = leg.flightNumber.trim() || "—";
        const field = `x_studio_connecting_flight_${index + 1}`;
        values[field] = [airport !== "—" ? airport : "", flightNumber !== "—" ? flightNumber : ""]
          .filter(Boolean)
          .join(" · ");
        return `<li>Connecting flight ${index + 1}: ${airport} / ${flightNumber}</li>`;
      })
      .join("");
    values.description = `${String(values.description ?? "")}<p><strong>Connecting flights</strong></p><ul>${connectingLines}</ul>`;
  }
  if (input.flight.cancellationNotice) {
    values.x_studio_information_days_before_departure = input.flight.cancellationNotice;
  }
  if (input.flight.disruptionReason) {
    values.x_studio_reason_detail = input.flight.disruptionReason;
    values.x_studio_did_airline_provide_a_reason = "yes";
  } else if (input.verification.summary.trim()) {
    values.x_studio_reason_detail = input.verification.summary.trim();
  }

  const whatHappened = input.whatHappened?.trim().slice(0, 4000) ?? "";
  if (whatHappened) {
    values.x_studio_comentrio = whatHappened;
    const html = escapeOdooHtml(whatHappened).replace(/\r\n|\r|\n/g, "<br>");
    values.description = `${String(values.description ?? "")}<p><strong>What happened</strong></p><p>${html}</p>`;
  }

  const signature = input.signaturePngBase64?.trim();
  if (signature) {
    values.x_studio_signature = signature;
    values.x_studio_signature_filename = `signature-${input.trackingNumber}.png`;
  }
  if (input.signedPoaHtmlBase64?.trim() && !input.signedPoaPdfBase64?.trim()) {
    values.x_studio_poa_report = input.signedPoaHtmlBase64.trim();
    values.x_studio_poa_report_filename = `Power-of-Attorney-${input.trackingNumber}.html`;
  }

  for (const [index, passenger] of extraPassengers.entries()) {
    const n = index + 2;
    const fullName = `${passenger.firstName} ${passenger.lastName}`.trim();
    values[`x_studio_name_passenger_${n}`] = fullName;
    if (passenger.email.trim()) {
      values[`x_studio_email_passenger_${n}`] = passenger.email.trim();
    }
    if (passenger.phone.trim()) {
      values[`x_studio_phone_passenger_${n}`] = passenger.phone.trim();
    }
    const passengerSignature = passenger.signaturePngBase64?.trim();
    if (passengerSignature) {
      values[`x_studio_signature_${n}`] = passengerSignature;
    }
    const passengerPoa = passenger.signedPoaHtmlBase64?.trim();
    if (passengerPoa && !passenger.signedPoaPdfBase64?.trim()) {
      values[`x_studio_poa_report_${n}`] = passengerPoa;
      values[`x_studio_poa_report_${n}_filename`] = `Power-of-Attorney-${input.trackingNumber}-pax${n}.html`;
    }
  }

  const passport = input.claimDocuments?.passportCopy;
  if (passport?.base64.trim()) {
    values.x_studio_passport_copy = passport.base64.trim();
    values.x_studio_passport_copy_filename = passport.fileName || "passport-copy";
    values.x_studio_passport_copy_send = true;
  }

  const bookingConfirmation = input.claimDocuments?.bookingConfirmation;
  if (bookingConfirmation?.base64.trim()) {
    values.x_studio_booking_confirmation = bookingConfirmation.base64.trim();
    values.x_studio_booking_confirmation_filename =
      bookingConfirmation.fileName || "booking-confirmation";
    values.x_studio_booking_confirmation_send = true;
  }

  const expenses = input.claimDocuments?.expensesReceipts;
  if (expenses?.base64.trim()) {
    values.x_studio_expenses_receipts = expenses.base64.trim();
    values.x_studio_expenses_receipts_filename = expenses.fileName || "expenses-receipts";
    values.x_studio_expenses_receipts_send = true;
  }

  const otherDocs = [
    ...(input.claimDocuments?.otherDocuments ?? []),
    ...(input.additionalDocuments ?? []),
  ].filter((doc) => doc.base64.trim());
  if (otherDocs[0]) {
    values.x_studio_other_documents = otherDocs[0].base64;
    values.x_studio_other_documents_filename = otherDocs[0].fileName || "supporting-document";
    values.x_studio_other_documents_send = true;
  }

  return values;
}

function buildTicketAttachments(input: OdooClaimLeadInput): OdooAttachmentInput[] {
  const attachments: OdooAttachmentInput[] = [];

  // Passport / booking / expenses / other stay on Studio DOCUMENTS fields only.
  // The primary signature and signed POA are stored there too, and also attached
  // here: the Witflow Power of Attorney button reads ticket attachments
  // (signature-CMP-*.png or signed POA HTML), not the Studio fields.
  const signature = input.signaturePngBase64?.trim();
  if (signature) {
    attachments.push({
      name: `signature-${input.trackingNumber}.png`,
      mimetype: "image/png",
      datas: signature,
    });
  }
  const signedPoa = input.signedPoaHtmlBase64?.trim();
  if (signedPoa) {
    attachments.push({
      name: `Power-of-Attorney-${input.trackingNumber}.html`,
      mimetype: "text/html",
      datas: signedPoa,
    });
  }

  if (input.boardingPass?.base64) {
    const original = input.boardingPass.fileName.trim() || "boarding-pass";
    const hasExtension = /\.[a-z0-9]+$/i.test(original);
    attachments.push({
      name: hasExtension ? original : `${original}.bin`,
      mimetype: input.boardingPass.mimeType,
      datas: input.boardingPass.base64,
    });
  }

  for (const [index, passenger] of (input.additionalPassengers ?? []).entries()) {
    const n = index + 2;
    if (passenger.signedPoaHtmlBase64?.trim()) {
      attachments.push({
        name: `Power-of-Attorney-${input.trackingNumber}-pax${n}.html`,
        mimetype: "text/html",
        datas: passenger.signedPoaHtmlBase64.trim(),
      });
    }
    if (passenger.signaturePngBase64?.trim()) {
      attachments.push({
        name: `signature-${input.trackingNumber}-pax${n}.png`,
        mimetype: "image/png",
        datas: passenger.signaturePngBase64.trim(),
      });
    }
  }

  return attachments;
}

export function normalizeClaimLeadEmail(value: string): string {
  const trimmed = value.trim();
  const angled = trimmed.match(/<([^>]+)>/);
  return (angled?.[1] ?? trimmed).trim().toLowerCase();
}

export type ClaimLeadArchiveIdentity = {
  email: string;
  odooLeadId?: number | null;
  formSessionId?: string | null;
  resumeToken?: string | null;
  trackingNumber?: string | null;
};

function emailsAreExactMatch(leadEmail: string | null | undefined, submitEmail: string): boolean {
  const left = leadEmail ? normalizeClaimLeadEmail(leadEmail) : "";
  const right = normalizeClaimLeadEmail(submitEmail);
  return Boolean(left && right && left === right);
}

function descriptionHasExactSession(description: string | null | undefined, sessionId: string): boolean {
  const needle = sessionId.trim();
  if (!description || !needle) {
    return false;
  }

  const matches = description.matchAll(/Session:\s*([A-Za-z0-9_-]+)/gi);
  for (const match of matches) {
    if (match[1] === needle) {
      return true;
    }
  }
  return false;
}

function isCompensallWebsiteLead(lead: Pick<OdooCrmLeadArchiveCandidate, "description" | "name">): boolean {
  const haystack = `${lead.description ?? ""}\n${lead.name ?? ""}`;
  return (
    /Form status:\s*(Incomplete|Submitted)/i.test(haystack) ||
    /Compensall incomplete/i.test(haystack) ||
    /^Compensall claim\s/i.test(lead.name)
  );
}

/**
 * Conservative CRM identity match after a successful submit.
 * Different emails never match (john@ vs jenna@). Flight / last name are not keys.
 */
export function claimLeadMatchesSubmitIdentity(
  lead: OdooCrmLeadArchiveCandidate,
  identity: ClaimLeadArchiveIdentity,
): boolean {
  const identityEmail = normalizeClaimLeadEmail(identity.email);
  if (!identityEmail) {
    return false;
  }

  const leadEmail = lead.emailFrom ? normalizeClaimLeadEmail(lead.emailFrom) : "";
  if (leadEmail && leadEmail !== identityEmail) {
    return false;
  }

  if (identity.odooLeadId && lead.id === identity.odooLeadId) {
    return true;
  }

  const sessionId = identity.formSessionId?.trim() ?? "";
  if (sessionId && descriptionHasExactSession(lead.description, sessionId)) {
    return true;
  }

  const resumeToken = identity.resumeToken?.trim() ?? "";
  if (resumeToken && isClaimResumeToken(resumeToken)) {
    const haystack = `${lead.website ?? ""}\n${lead.description ?? ""}`;
    if (haystack.includes(resumeToken)) {
      return true;
    }
  }

  const trackingNumber = identity.trackingNumber?.trim() ?? "";
  if (trackingNumber) {
    const hasTracking =
      lead.name.includes(trackingNumber) ||
      (lead.description?.includes(`Tracking number: ${trackingNumber}`) ?? false);
    if (hasTracking) {
      return true;
    }
  }

  return emailsAreExactMatch(lead.emailFrom, identity.email) && isCompensallWebsiteLead(lead);
}

function buildPartialLeadDescription(input: OdooPartialClaimLeadInput): string {
  const flight = input.flight;
  const extraPassengers = (input.additionalPassengers ?? [])
    .map((passenger) => `${passenger.firstName} ${passenger.lastName}`.trim())
    .filter(Boolean);
  const connecting = (flight.connectingFlights ?? [])
    .map((leg) => [leg.airport, leg.flightNumber].filter(Boolean).join(" · "))
    .filter(Boolean);

  const lines = [
    "Form status: Incomplete",
    `Session: ${input.formSessionId}`,
    `Step: ${input.step ?? "contact_confirmed"}`,
    input.contactPhone?.trim() ? `Phone: ${input.contactPhone.trim()}` : null,
    input.locale ? `Locale: ${input.locale}` : null,
    input.landingPage ? `Landing page: ${input.landingPage}` : null,
    `Resume claim: ${input.resumeUrl?.trim() || `${input.siteUrl.replace(/\/$/, "")}/#claim`}`,
    "",
    "Flight details",
    `Passenger: ${flight.passenger || input.signedName}`,
    `Flight: ${flight.flight}`,
    `Route: ${flight.routeFrom} → ${flight.routeTo}`,
    `Date: ${flight.date}`,
    `Status: ${flight.status}`,
    flight.delay ? `Delay: ${flight.delay}` : null,
    flight.delayDuration ? `Delay duration: ${flight.delayDuration}` : null,
    flight.cancellationNotice ? `Cancellation notice: ${flight.cancellationNotice}` : null,
    flight.disruptionReason ? `Disruption reason: ${flight.disruptionReason}` : null,
    flight.bookingReference ? `Booking reference: ${flight.bookingReference}` : null,
    `Connecting flights: ${flight.hadConnectingFlight === true ? "yes" : flight.hadConnectingFlight === false ? "no" : "unknown"}`,
    connecting.length > 0 ? `Connecting: ${connecting.join("; ")}` : null,
    extraPassengers.length > 0 ? `Additional passengers: ${extraPassengers.join(", ")}` : null,
  ].filter((line) => line !== null);

  return lines.join("\n");
}

async function syncHelpdeskTicket(
  input: OdooClaimLeadInput,
): Promise<OdooHelpdeskTicketSummary | null> {
  const config = getOdooConfig();
  if (!config) {
    return null;
  }

  const values = buildHelpdeskTicketValues(input);
  const attribution = resolveAttribution(input.attribution);
  const utmIds = await odooResolveUtmIds({
    source: attribution.source,
    medium: attribution.medium,
    campaign: attribution.campaign || null,
  });
  Object.assign(values, utmIds);
  values.user_device = userDeviceFromUserAgent(input.userAgent);

  const claimValue = helpdeskClaimValue(
    input.locale,
    input.flight,
    Number.parseInt(String(values.x_studio_number_of_passengers ?? "1"), 10) || 1,
  );
  if (claimValue) {
    try {
      const currencyId = await odooFindCurrencyIdByCode(claimValue.currencyCode);
      if (currencyId) {
        values.x_studio_currency_id = currencyId;
      }
    } catch (error) {
      console.error("Odoo currency sync for Montante failed:", error);
    }
  }

  try {
    const partnerId = await odooFindOrCreatePartner({
      name: input.signedName.trim(),
      email: input.contactEmail.trim(),
      phone: input.contactPhone,
    });
    values.partner_id = partnerId;
  } catch (error) {
    console.error("Odoo partner sync failed:", error);
  }

  const existingTicketId = await odooFindHelpdeskTicketByTrackingNumber(input.trackingNumber);

  const ticketTags = claimTagNames(input.locale, [config.submittedTagName]);
  const ticket = existingTicketId
    ? await odooUpdateHelpdeskTicket(existingTicketId, values, {
        extraTagNames: ticketTags,
      })
    : await odooCreateHelpdeskTicket(values, {
        extraTagNames: ticketTags,
      });

  try {
    await odooAttachFilesToHelpdeskTicket(ticket.id, buildTicketAttachments(input));
  } catch (error) {
    console.error("Odoo Helpdesk ticket attachments failed:", error);
  }

  try {
    await storeSignedPoaPdfs(ticket.id, input);
  } catch (error) {
    console.error("Odoo POA PDF store failed:", error);
  }

  return ticket;
}

/** The airline message includes POA PDFs whose names contain "pax". Passenger 1 has to use that name too. */
async function storeSignedPoaPdfs(ticketId: number, input: OdooClaimLeadInput): Promise<void> {
  const passengers = [
    { number: 1, pdf: input.signedPoaPdfBase64 },
    ...(input.additionalPassengers ?? []).map((passenger, index) => ({
      number: index + 2,
      pdf: passenger.signedPoaPdfBase64,
    })),
  ].filter((passenger): passenger is { number: number; pdf: string } => Boolean(passenger.pdf?.trim()));

  if (passengers.length === 0) return;

  const ticketRef = (await odooReadHelpdeskTicketRef(ticketId)) || String(ticketId);
  const values: Record<string, string> = {};
  const files: OdooAttachmentInput[] = [];

  for (const passenger of passengers) {
    const pdf = passenger.pdf.trim();
    const paxName = poaPdfFileName(ticketRef, passenger.number);
    if (passenger.number === 1) {
      values.x_studio_poa_report = pdf;
      values.x_studio_poa_report_filename = paxName;
    } else {
      values[`x_studio_poa_report_${passenger.number}`] = pdf;
      values[`x_studio_poa_report_${passenger.number}_filename`] = paxName;
    }
    files.push({ name: paxName, mimetype: "application/pdf", datas: pdf });
  }

  await odooWriteHelpdeskTicketFields(ticketId, values);
  await odooAttachFilesToHelpdeskTicket(ticketId, files);
}

export async function syncPartialClaimToOdoo(
  input: OdooPartialClaimLeadInput,
): Promise<OdooCrmLeadSummary | null> {
  if (!isOdooConfigured()) {
    return null;
  }

  const config = getOdooConfig();
  const leadName = `Compensall incomplete — ${input.flight.flight} — ${input.signedName.trim()}`;
  const phone = input.contactPhone?.trim() || "";
  const values: Record<string, unknown> = {
    name: leadName,
    contact_name: input.signedName.trim(),
    email_from: input.contactEmail.trim(),
    description: buildPartialLeadDescription(input),
    website:
      toOdooLeadUrl(input.odooWebsiteUrl) ||
      toOdooLeadUrl(input.resumeUrl) ||
      toOdooLeadUrl(`${input.siteUrl.replace(/\/$/, "")}${input.landingPage ?? "/#claim"}`) ||
      toOdooLeadUrl(input.siteUrl),
  };
  if (phone) {
    values.phone = phone;
  }

  const existingLeadId =
    input.odooLeadId ??
    (await odooFindLeadBySessionId(input.formSessionId));

  const leadTags = claimTagNames(input.locale, [config?.incompleteTagName]);
  if (existingLeadId) {
    return odooUpdateCrmLead(existingLeadId, values, {
      ...leadUtmOptions(input.attribution),
      extraTagNames: leadTags,
    });
  }

  return odooCreateCrmLead(values, {
    ...leadUtmOptions(input.attribution),
    extraTagNames: leadTags,
  });
}

function toArchivedLeadSummary(lead: OdooCrmLeadArchiveCandidate): OdooCrmLeadSummary | null {
  const config = getOdooConfig();
  if (!config) {
    return null;
  }

  return {
    id: lead.id,
    name: lead.name,
    contactName: null,
    emailFrom: lead.emailFrom,
    stageName: null,
    companyId: null,
    companyName: null,
    tagIds: [],
    crmUrl: `${config.url}/odoo/crm/${lead.id}`,
  };
}

async function archiveMatchingRecoveryLeads(
  input: OdooClaimLeadInput,
): Promise<OdooCrmLeadSummary | null> {
  const identity: ClaimLeadArchiveIdentity = {
    email: input.contactEmail,
    odooLeadId: input.odooLeadId,
    formSessionId: input.formSessionId,
    resumeToken: input.resumeToken,
    trackingNumber: input.trackingNumber,
  };

  const candidates = await odooFindActiveCrmLeadsForArchive({
    email: normalizeClaimLeadEmail(input.contactEmail),
    leadId: input.odooLeadId,
    formSessionId: input.formSessionId,
    resumeToken:
      input.resumeToken && isClaimResumeToken(input.resumeToken) ? input.resumeToken : null,
    trackingNumber: input.trackingNumber,
  });

  const matches = candidates.filter((lead) => claimLeadMatchesSubmitIdentity(lead, identity));
  const archivedIds = await odooArchiveCrmLeads(matches.map((lead) => lead.id));

  if (archivedIds.length > 0) {
    console.info("Odoo CRM recovery leads archived after claim submit:", {
      archivedLeadIds: archivedIds,
      email: normalizeClaimLeadEmail(input.contactEmail),
      trackingNumber: input.trackingNumber,
    });
  }

  const firstArchived = matches.find((lead) => archivedIds.includes(lead.id));
  return firstArchived ? toArchivedLeadSummary(firstArchived) : null;
}

export async function syncClaimToOdoo(input: OdooClaimLeadInput): Promise<OdooCrmLeadSummary | null> {
  const result = await syncClaimCaseToOdoo(input);
  return result.lead;
}

export async function syncClaimCaseToOdoo(input: OdooClaimLeadInput): Promise<OdooClaimSyncResult> {
  if (!isOdooConfigured()) {
    return { lead: null, ticket: null };
  }

  let ticket: OdooHelpdeskTicketSummary | null = null;
  try {
    ticket = await syncHelpdeskTicket(input);
  } catch (error) {
    console.error("Odoo Helpdesk ticket sync failed:", error);
  }

  // CRM Website is hot-lead recovery only. After Helpdesk is the case, archive
  // matching Form Incomplete leads and do not create a Claim Submitted CRM row.
  if (!ticket) {
    return { lead: null, ticket: null };
  }

  let lead: OdooCrmLeadSummary | null = null;
  try {
    lead = await archiveMatchingRecoveryLeads(input);
  } catch (error) {
    console.error("Odoo CRM recovery-lead archive failed:", error);
  }

  return { lead, ticket };
}

export async function safeSyncPartialClaimToOdoo(
  input: OdooPartialClaimLeadInput,
): Promise<OdooCrmLeadSummary | null> {
  try {
    return await syncPartialClaimToOdoo(input);
  } catch (error) {
    console.error("Odoo partial CRM lead sync failed:", error);
    return null;
  }
}

const WHATSAPP_LEAD_UTM = {
  utmSourceName: WHATSAPP_LEAD_SOURCE,
  utmMediumName: WHATSAPP_LEAD_MEDIUM,
  utmCampaignName: WHATSAPP_LEAD_CAMPAIGN,
} as const;

/** CRM lead for a WhatsApp eligibility check. Same model as the website lead, different origin. */
export async function syncWhatsAppLeadToOdoo(
  input: WhatsAppLeadInput,
): Promise<{ lead: OdooCrmLeadSummary; created: boolean } | null> {
  if (!isOdooConfigured()) {
    return null;
  }

  const values: Record<string, unknown> = {
    name: `Compensall WhatsApp — ${input.flightNumber} — ${input.name}`,
    contact_name: input.name,
    phone: input.phone,
    description: buildWhatsAppLeadDescription(input),
  };
  if (input.email) {
    values.email_from = input.email;
  }

  const tags = claimTagNames(input.locale, [WHATSAPP_LEAD_TAG]);
  const existingLeadId = await odooFindActiveLeadByMarker(whatsAppLeadRef(input));
  if (existingLeadId) {
    const lead = await odooUpdateCrmLead(existingLeadId, values, {
      ...WHATSAPP_LEAD_UTM,
      extraTagNames: tags,
    });
    return { lead, created: false };
  }

  const lead = await odooCreateCrmLead(values, {
    ...WHATSAPP_LEAD_UTM,
    extraTagNames: tags,
  });
  return { lead, created: true };
}

export async function createWhatsAppFlowTicket(input: {
  name: string;
  email: string;
  flightNumber: string;
  flightDate: string;
  phone: string;
}): Promise<OdooHelpdeskTicketSummary | null> {
  if (!isOdooConfigured()) {
    return null;
  }

  const config = getOdooConfig();
  const teamIdRaw = process.env.ODOO_HELPDESK_TEAM_ID?.trim();
  const teamId = teamIdRaw ? Number.parseInt(teamIdRaw, 10) : 2;
  const name = input.name.trim();
  const parts = name.split(/\s+/).filter(Boolean);
  const firstName = parts[0] ?? "";
  const lastName = parts.slice(1).join(" ");
  const flightNumber = input.flightNumber.trim().toUpperCase();
  const flightDate = toDateInputValue(input.flightDate);
  const email = input.email.trim();
  const phone = input.phone.trim();
  const trackingNumber = generateTrackingNumber();
  const carrier = flightNumber.match(/^[A-Z]{2,3}/)?.[0] ?? "";
  const airline = carrier ? lookupAirlineByCarrierCode(carrier) : null;

  const values: Record<string, unknown> = {
    name: `Compensall WhatsApp ${trackingNumber} — ${flightNumber || "flight"}`,
    partner_name: name,
    team_id: Number.isFinite(teamId) ? teamId : 2,
    description: [
      "Source: WhatsApp form",
      `Name: ${name}`,
      email ? `Email: ${email}` : null,
      phone ? `Phone: ${phone}` : null,
      flightNumber ? `Flight number: ${flightNumber}` : null,
      flightDate ? `Flight date: ${flightDate}` : null,
    ]
      .filter((line) => line !== null)
      .join("\n"),
  };

  if (email) {
    values.partner_email = email;
    values.x_studio_email = email;
  }
  if (firstName) values.x_studio_first_name = firstName;
  if (lastName) values.x_studio_last_name = lastName;
  if (phone) {
    values.partner_phone = phone;
    values.x_studio_phone = phone;
  }
  if (flightNumber) values.x_studio_flight_number = flightNumber;
  if (flightDate) values.x_studio_flight_date = flightDate;
  if (airline) values.x_studio_airline = airline;

  const stageId = await odooFindHelpdeskStageId("New", Number.isFinite(teamId) ? teamId : 2);
  if (stageId) values.stage_id = stageId;

  const ticket = await odooCreateHelpdeskTicket(values, {
    extraTagNames: [WHATSAPP_LEAD_TAG, config?.submittedTagName],
  });
  try {
    await odooRemoveHelpdeskTagByName(ticket.id, "email órfão");
  } catch (error) {
    console.error("Could not remove the orphan-email tag:", error instanceof Error ? error.message : error);
  }
  return ticket;
}

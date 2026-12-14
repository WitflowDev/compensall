import { POST } from "../src/app/api/whatsapp/lead/route";
import {
  buildWhatsAppLeadDescription,
  normalizeWhatsAppFlightNumber,
  normalizeWhatsAppPhone,
  parseWhatsAppLeadBody,
  whatsAppLeadRef,
} from "../src/lib/whatsapp-lead";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

const parsed = parseWhatsAppLeadBody({
  data: {
    full_name: "  Maria   Silva ",
    flight_number: "tp-1234",
    date: "1 March 2026",
    wa_id: "351912345678",
    lang: "pt_BR",
  },
});

assert(parsed.ok, "wrapped Flow payload should parse");
if (!parsed.ok) {
  throw new Error("unreachable");
}

assert(parsed.lead.name === "Maria Silva", "name should collapse spaces");
assert(parsed.lead.flightNumber === "TP1234", "flight number should be normalized");
assert(parsed.lead.flightDate === "2026-03-01", `date parsed as ${parsed.lead.flightDate}`);
assert(parsed.lead.phone === "+351912345678", `phone parsed as ${parsed.lead.phone}`);
assert(parsed.lead.locale === "pt-BR", "pt_BR should map to the Brazil locale");
assert(
  whatsAppLeadRef(parsed.lead) === "WhatsApp ref: +351912345678|TP1234|2026-03-01",
  "ref should be stable",
);
assert(buildWhatsAppLeadDescription(parsed.lead).includes("Source: WhatsApp"), "description marks the source");
assert(!buildWhatsAppLeadDescription(parsed.lead).includes("Incomplete"), "description must not look like an abandoned form");

assert(normalizeWhatsAppFlightNumber("EJU3897") === "EJU3897", "three-letter carrier codes are valid");
assert(normalizeWhatsAppFlightNumber("1234") === "", "digits alone are not a flight number");
assert(normalizeWhatsAppPhone("00351912345678") === "+351912345678", "00 prefix should become E.164");
assert(!parseWhatsAppLeadBody({ name: "Maria", flightNumber: "TP1", flightDate: "yesterday", phone: "+351912345678" }).ok, "bad date is rejected");
assert(!parseWhatsAppLeadBody({ name: "1", flightNumber: "TP1234", flightDate: "2026-03-01", phone: "+351912345678" }).ok, "nameless payload is rejected");

async function main(): Promise<void> {
  process.env.WHATSAPP_LEAD_WEBHOOK_SECRET = "";
  const unconfigured = await POST(
    new Request("http://localhost/api/whatsapp/lead", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Maria Silva",
        flightNumber: "TP1234",
        flightDate: "2026-03-01",
        phone: "+351912345678",
      }),
    }),
  );
  assert(unconfigured.status === 503, `unconfigured webhook should be 503, got ${unconfigured.status}`);
  console.log("whatsapp lead payload tests passed");
}

void main();

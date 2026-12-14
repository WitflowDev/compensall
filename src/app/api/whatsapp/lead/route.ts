import { timingSafeEqual } from "node:crypto";
import { isOdooConfigured } from "@/lib/odoo-client";
import { syncWhatsAppLeadToOdoo } from "@/lib/odoo-crm-lead";
import { parseWhatsAppLeadBody } from "@/lib/whatsapp-lead";

function webhookSecret(): string | null {
  return process.env.WHATSAPP_LEAD_WEBHOOK_SECRET?.trim() || null;
}

function isAuthorized(request: Request, expected: string): boolean {
  const provided = request.headers.get("x-whatsapp-webhook-secret")?.trim() ?? "";
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  if (providedBuffer.length !== expectedBuffer.length || providedBuffer.length === 0) {
    return false;
  }
  return timingSafeEqual(providedBuffer, expectedBuffer);
}

export async function POST(request: Request) {
  const secret = webhookSecret();
  if (!secret || !isOdooConfigured()) {
    console.error("WhatsApp lead webhook is not configured.");
    return Response.json({ error: "Webhook is not configured." }, { status: 503 });
  }

  if (!isAuthorized(request, secret)) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = parseWhatsAppLeadBody(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const result = await syncWhatsAppLeadToOdoo(parsed.lead);
    if (!result) {
      return Response.json({ error: "Could not create the Odoo lead." }, { status: 502 });
    }

    return Response.json({
      ok: true,
      leadId: result.lead.id,
      created: result.created,
    });
  } catch (error) {
    console.error("WhatsApp lead sync failed:", error);
    return Response.json({ error: "Could not create the Odoo lead." }, { status: 502 });
  }
}

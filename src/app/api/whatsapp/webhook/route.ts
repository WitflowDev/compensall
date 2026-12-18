import { replyToWhatsAppMessages, whatsAppVerifyChallenge } from "@/lib/whatsapp-flow-reply";

export async function GET(request: Request) {
  return whatsAppVerifyChallenge(request);
}

export async function POST(request: Request) {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    await replyToWhatsAppMessages(body);
  } catch (error) {
    console.error("[whatsapp-flow] webhook failed:", error instanceof Error ? error.message : error);
  }

  return Response.json({ ok: true });
}

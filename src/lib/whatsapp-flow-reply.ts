import { timingSafeEqual } from "node:crypto";

const GRAPH_VERSION = "v23.0";
const FLOW_NAME = "WhatsApp form Flight_7d08a";

type FlowReply = {
  body: string;
  cta: string;
};

const REPLIES: Array<{ test: (text: string) => boolean; reply: FlowReply }> = [
  {
    test: (text) => /indenização/i.test(text),
    reply: {
      body: "Verifique se o seu voo pode dar direito a indenização.",
      cta: "Ver meu voo",
    },
  },
  {
    test: (text) => /indemnização/i.test(text),
    reply: {
      body: "Verifique se o seu voo pode dar direito a indemnização.",
      cta: "Ver o meu voo",
    },
  },
  {
    test: (text) => /entschädigung/i.test(text),
    reply: {
      body: "Prüfen Sie, ob Ihr Flug Anspruch auf Entschädigung gibt.",
      cta: "Flug prüfen",
    },
  },
  {
    test: (text) => /indemnisation/i.test(text),
    reply: {
      body: "Vérifiez si votre vol peut donner droit à une indemnisation.",
      cta: "Vérifier mon vol",
    },
  },
  {
    test: (text) => /compensación/i.test(text),
    reply: {
      body: "Comprueba si tu vuelo puede dar derecho a compensación.",
      cta: "Ver mi vuelo",
    },
  },
  {
    test: (text) => /compensatie/i.test(text),
    reply: {
      body: "Controleer of uw vlucht recht geeft op compensatie.",
      cta: "Vlucht controleren",
    },
  },
  {
    test: (text) => /kártérítés/i.test(text),
    reply: {
      body: "Ellenőrizze, hogy a járata járhat-e kártérítéssel.",
      cta: "Járat ellenőrzése",
    },
  },
  {
    test: (text) => /compensație/i.test(text),
    reply: {
      body: "Verificați dacă zborul dvs. poate da dreptul la compensație.",
      cta: "Verifică zborul",
    },
  },
  {
    test: (text) => /kompensim/i.test(text),
    reply: {
      body: "Kontrolloni nëse fluturimi juaj mund të japë të drejtë kompensimi.",
      cta: "Kontrollo fluturimin",
    },
  },
];

const DEFAULT_REPLY: FlowReply = {
  body: "Check if your flight is entitled to compensation.",
  cta: "Check my flight",
};

const seenMessageIds = new Set<string>();

function secretsMatch(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length || left.length === 0) {
    return false;
  }
  return timingSafeEqual(left, right);
}

export function whatsAppVerifyChallenge(request: Request): Response {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge") ?? "";
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() ?? "";

  if (mode === "subscribe" && challenge && secretsMatch(token, expected)) {
    return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  }

  return new Response("Forbidden", { status: 403 });
}

function replyFor(text: string): FlowReply {
  return REPLIES.find((entry) => entry.test(text))?.reply ?? DEFAULT_REPLY;
}

function rememberMessage(id: string): boolean {
  if (seenMessageIds.has(id)) {
    return false;
  }
  seenMessageIds.add(id);
  if (seenMessageIds.size > 500) {
    const oldest = seenMessageIds.values().next().value;
    if (oldest) seenMessageIds.delete(oldest);
  }
  return true;
}

type InboundMessage = {
  from?: string;
  id?: string;
  type?: string;
  text?: { body?: string };
};

export async function replyToWhatsAppMessages(payload: unknown): Promise<void> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneNumberId || !payload || typeof payload !== "object") {
    return;
  }

  const entries = (payload as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) {
    return;
  }

  for (const entry of entries) {
    const changes = (entry as { changes?: unknown }).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const value = (change as { value?: { messages?: InboundMessage[]; metadata?: { phone_number_id?: string } } }).value;
      const incomingPhoneId = value?.metadata?.phone_number_id;
      if (incomingPhoneId && incomingPhoneId !== phoneNumberId) {
        continue;
      }
      for (const message of value?.messages ?? []) {
        if (message.type !== "text" || !message.from || !message.id) continue;
        if (!rememberMessage(message.id)) continue;
        await sendFlow(token, phoneNumberId, message.from, replyFor(message.text?.body ?? ""));
      }
    }
  }
}

async function sendFlow(token: string, phoneNumberId: string, to: string, reply: FlowReply): Promise<void> {
  const response = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "interactive",
      interactive: {
        type: "flow",
        body: { text: reply.body },
        action: {
          name: "flow",
          parameters: {
            flow_message_version: "3",
            flow_name: FLOW_NAME,
            flow_cta: reply.cta,
          },
        },
      },
    }),
  });

  if (!response.ok) {
    console.error("[whatsapp-flow] send failed:", response.status);
  }
}

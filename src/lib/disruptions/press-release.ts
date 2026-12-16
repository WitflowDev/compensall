import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText } from "ai";
import { getGeminiApiKey, isUnavailableGeminiModelError, resolveGeminiModel } from "@/lib/gemini";

const PRESS_MODEL = resolveGeminiModel(process.env.GEMINI_DISRUPTION_MODEL, "gemini-3.5-flash");
const PRESS_MODEL_FALLBACK = "gemini-3.6-flash";

type PressArticle = {
  slug: string;
  title: string;
  excerpt: string;
  contentMd: string;
};

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://www.compensall.com").replace(/\/$/, "");
}

function pressRecipient(): string {
  return (
    process.env.DISRUPTION_PRESS_EMAIL?.trim() ||
    process.env.CLAIM_OPS_EMAIL?.trim() ||
    "help@compensall.com"
  );
}

function articleUrl(slug: string): string {
  return `${siteUrl()}/en/disruptions/${slug}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildPrompt(article: PressArticle): string {
  return `Escreve um press release em português de Portugal a partir do artigo abaixo. O artigo já está publicado.

Title: ${article.title}
Excerpt: ${article.excerpt}
Article:
${article.contentMd.slice(0, 4000)}

Rules:
- Usa só factos que estejam no artigo. Não acrescentes números, causas ou lugares que o artigo não diga.
- 350 a 500 palavras.
- Começa com um título, depois a data-line "Porto, Portugal", e o corpo.
- Termina com este texto e nada depois: "A Compensall ajuda os passageiros a reclamar compensação por voos atrasados, cancelados ou em overbooking. No win, no fee."
- Não digas que isto é um rascunho.`;
}

async function draftPressRelease(article: PressArticle): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }
  const google = createGoogleGenerativeAI({ apiKey });
  const run = (modelId: string) =>
    generateText({
      model: google(modelId),
      prompt: buildPrompt(article),
      maxOutputTokens: 900,
      temperature: 0.2,
    });

  try {
    const { text } = await run(PRESS_MODEL);
    if (!text.trim()) throw new Error("Empty press release.");
    return text.trim();
  } catch (error) {
    if (PRESS_MODEL !== PRESS_MODEL_FALLBACK && isUnavailableGeminiModelError(error)) {
      const { text } = await run(PRESS_MODEL_FALLBACK);
      if (!text.trim()) throw new Error("Empty press release.");
      return text.trim();
    }
    throw error;
  }
}

async function sendPressEmail(article: PressArticle, release: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    console.warn("[disruption-press] RESEND_API_KEY is not configured.");
    return false;
  }

  const url = articleUrl(article.slug);
  const paragraphs = release
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => `<p style="margin:0 0 14px 0;line-height:1.5;">${escapeHtml(part).replaceAll("\n", "<br>")}</p>`)
    .join("");

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.RESEND_FROM_EMAIL?.trim() || "Compensall <help@compensall.com>",
      to: [pressRecipient()],
      subject: `Rascunho de press release: ${article.title}`,
      html: `<p style="margin:0 0 14px 0;">Rascunho para revisão. Ainda não foi enviado à imprensa.</p>${paragraphs}<p style="margin:18px 0 0 0;"><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`,
    }),
  });

  if (!response.ok) {
    console.error("[disruption-press] email failed:", response.status);
    return false;
  }
  return true;
}

/** Emails a review draft. Does not send the release to the media. */
export async function sendDisruptionPressRelease(article: PressArticle): Promise<boolean> {
  try {
    const release = await draftPressRelease(article);
    return await sendPressEmail(article, release);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("[disruption-press] draft failed:", message.slice(0, 300));
    return false;
  }
}

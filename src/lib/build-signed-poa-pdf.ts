import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage } from "pdf-lib";
import { parseAppLocale } from "@/i18n/routing";
import type { SignedPoaInput } from "@/lib/build-signed-poa-html";
import {
  formatPoaDate,
  formatPoaFlightNumbers,
  formatPoaRoute,
  getPoaCopy,
  POA_CONTACT_EMAIL,
  POA_CONTACT_PHONE_DISPLAY,
  POA_FOOTER_LINE,
} from "@/lib/poa-content";

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 48;
const NAVY = rgb(31 / 255, 54 / 255, 100 / 255);
const RULE = rgb(0.55, 0.62, 0.75);

/** WinAnsi fonts cannot draw every Unicode character. */
function pdfText(value: string): string {
  return value
    .replace(/\u2014|\u2013/g, "-")
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\u201c|\u201d/g, '"')
    .replace(/\u00a0/g, " ")
    .replace(/[^\u0000-\u00ff]/g, "");
}

function readPublicAsset(relativePath: string): Uint8Array | null {
  try {
    return readFileSync(resolve(process.cwd(), "public", relativePath.replace(/^\//, "")));
  } catch {
    return null;
  }
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = pdfText(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function signatureBytes(signatureBase64OrDataUrl: string): Uint8Array | null {
  const raw = signatureBase64OrDataUrl.includes(",")
    ? signatureBase64OrDataUrl.slice(signatureBase64OrDataUrl.indexOf(",") + 1)
    : signatureBase64OrDataUrl;
  if (!raw.trim()) return null;
  return Buffer.from(raw, "base64");
}

export async function buildSignedPowerOfAttorneyPdf(input: SignedPoaInput): Promise<Uint8Array> {
  const locale = parseAppLocale(input.locale);
  const copy = getPoaCopy(locale);
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logoBytes = readPublicAsset("assets/logo.png");
  const qrBytes = readPublicAsset("assets/documents/poa-qr.png");
  const logo = logoBytes ? await pdf.embedPng(logoBytes).catch(() => null) : null;
  const qr = qrBytes ? await pdf.embedPng(qrBytes).catch(() => null) : null;
  const signature = await embedSignature(pdf, input.signatureBase64OrDataUrl);

  let page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  const newPage = () => {
    page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = PAGE_HEIGHT - MARGIN;
  };

  const ensure = (space: number) => {
    if (y - space < MARGIN) newPage();
  };

  const drawWrapped = (text: string, size: number, font: PDFFont, maxWidth: number, x = MARGIN, gap = 3) => {
    for (const line of wrapText(text, font, size, maxWidth)) {
      ensure(size + gap);
      page.drawText(line, { x, y: y - size, size, font, color: NAVY });
      y -= size + gap;
    }
  };

  if (logo) {
    const height = 28;
    const width = (logo.width / logo.height) * height;
    ensure(height + 12);
    page.drawImage(logo, { x: MARGIN, y: y - height, width, height });
    y -= height + 10;
  }

  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE_WIDTH - MARGIN, y },
    thickness: 0.6,
    color: RULE,
  });
  y -= 28;

  const title = pdfText(copy.title);
  const titleSize = 18;
  const titleWidth = bold.widthOfTextAtSize(title, titleSize);
  ensure(titleSize + 16);
  page.drawText(title, {
    x: (PAGE_WIDTH - titleWidth) / 2,
    y: y - titleSize,
    size: titleSize,
    font: bold,
    color: rgb(0, 0, 0),
  });
  y -= titleSize + 18;

  drawWrapped(copy.body, 9, regular, PAGE_WIDTH - MARGIN * 2, MARGIN, 2);
  y -= 16;

  const drawField = (label: string, value: string) => {
    const size = 11;
    const labelWidth = bold.widthOfTextAtSize(pdfText(label), size);
    const valueX = MARGIN + labelWidth + 8;
    const lines = wrapText(value || " ", regular, size, PAGE_WIDTH - MARGIN - valueX);
    ensure(size + 14);
    page.drawText(pdfText(label), { x: MARGIN, y: y - size, size, font: bold, color: NAVY });
    page.drawText(lines[0] ?? "", { x: valueX, y: y - size, size, font: regular, color: NAVY });
    page.drawLine({
      start: { x: valueX, y: y - size - 3 },
      end: { x: PAGE_WIDTH - MARGIN, y: y - size - 3 },
      thickness: 0.5,
      color: RULE,
    });
    y -= size + 8;
    for (const line of lines.slice(1)) {
      ensure(size + 8);
      page.drawText(line, { x: valueX, y: y - size, size, font: regular, color: NAVY });
      y -= size + 4;
    }
    y -= 10;
  };

  drawField(copy.name, input.signedName);
  drawField(copy.flights, formatPoaFlightNumbers(input.flight));
  drawField(copy.route, formatPoaRoute(input.flight));
  drawField(copy.flightsDate, formatPoaDate(input.flight.date, locale));

  y -= 8;
  ensure(100);
  page.drawText(pdfText(copy.thePassenger), { x: MARGIN, y: y - 12, size: 11, font: bold, color: NAVY });
  if (signature) {
    const height = 48;
    const width = Math.min(180, (signature.width / signature.height) * height);
    page.drawImage(signature, { x: MARGIN, y: y - 68, width, height });
  }
  page.drawLine({
    start: { x: MARGIN, y: y - 72 },
    end: { x: MARGIN + 240, y: y - 72 },
    thickness: 0.5,
    color: RULE,
  });
  if (copy.europeanUnion.trim() && qr) {
    page.drawImage(qr, { x: PAGE_WIDTH - MARGIN - 78, y: y - 86, width: 72, height: 72 });
  }
  y -= 96;
  drawField(copy.date, formatPoaDate(input.signingDate, locale));

  y -= 8;
  ensure(36);
  page.drawLine({
    start: { x: MARGIN, y },
    end: { x: PAGE_WIDTH - MARGIN, y },
    thickness: 0.4,
    color: RULE,
  });
  y -= 16;
  drawWrapped(
    `${POA_FOOTER_LINE}    ${POA_CONTACT_EMAIL}    ${POA_CONTACT_PHONE_DISPLAY}    ${copy.claimLabel} ${input.trackingNumber}`,
    8,
    regular,
    PAGE_WIDTH - MARGIN * 2,
  );

  return pdf.save();
}

async function embedSignature(pdf: PDFDocument, signatureBase64OrDataUrl: string): Promise<PDFImage | null> {
  const bytes = signatureBytes(signatureBase64OrDataUrl);
  if (!bytes) return null;
  return pdf.embedPng(bytes).catch(() => null);
}

export function poaPdfFileName(ticketRef: string, passengerNumber: number): string {
  const safe = ticketRef.replace(/[^\w.-]+/g, "") || "claim";
  return `Power_of_Attorney_Compensall_${safe}_pax${passengerNumber}.pdf`;
}

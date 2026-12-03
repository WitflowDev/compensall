import { z } from "zod";
import { inferMimeType, isAllowedBoardingPassMime, MAX_BOARDING_PASS_SIZE } from "@/lib/boarding-pass-file";
import { consumeSignatureToken, getSignatureToken } from "@/lib/claim-signature-tokens";
import { CLAIM_DOCUMENTS } from "@/lib/claim-documents";
import { DUPLICATE_CLAIM_ERROR, findDuplicateClaim } from "@/lib/claim-duplicate";
import { saveClaim, updateClaimFields } from "@/lib/claim-store";
import { generateTrackingNumber } from "@/lib/claim-tracking";
import { buildSignedPowerOfAttorneyAttachment, type SignedPoaInput } from "@/lib/build-signed-poa-html";
import { buildSignedPowerOfAttorneyPdf } from "@/lib/build-signed-poa-pdf";
import { sendClaimEmails } from "@/lib/send-claim-email";
import { parseClaimAttribution } from "@/lib/claim-attribution";
import {
  consumeClaimDraft,
  consumeClaimDraftBySessionId,
  isClaimResumeToken,
} from "@/lib/claim-drafts";
import { syncClaimCaseToOdoo } from "@/lib/odoo-crm-lead";
import { normalizeFlightData, type ClaimRecord } from "@/lib/claim-types";
import { withCompensationEstimate } from "@/lib/compensation-estimate";
import { dataUrlToBase64, getClientIp, hasSignatureInk, hashSignature } from "@/lib/signature-utils";
import { isValidClaimPhone, toE164Phone } from "@/lib/phone";
import { verifyBoardingPassClaim } from "@/lib/verify-boarding-pass";
import { matchAppLocale } from "@/i18n/routing";

const MAX_FILE_SIZE = MAX_BOARDING_PASS_SIZE;

async function buildSignedPoaFiles(input: SignedPoaInput): Promise<{ html: string; pdf: string }> {
  const html = buildSignedPowerOfAttorneyAttachment(input).content;
  const pdf = Buffer.from(await buildSignedPowerOfAttorneyPdf(input)).toString("base64");
  return { html, pdf };
}

const REQUIRED_DOCUMENT_IDS = CLAIM_DOCUMENTS.map((doc) => doc.id);

const flightSchema = z.object({
  passenger: z.string().min(1),
  flight: z.string().min(1),
  routeFrom: z.string().min(1),
  routeTo: z.string().min(1),
  date: z.string().min(1),
  status: z.enum(["Delayed", "Cancelled", "Denied boarding", "Unknown"]),
  delay: z.string(),
  delayDuration: z.enum(["more_than_3", "less_than_3", ""]).optional(),
  hadConnectingFlight: z.boolean().nullable().optional(),
  connectingFlights: z
    .array(
      z.object({
        airport: z.string(),
        flightNumber: z.string(),
      }),
    )
    .max(2)
    .optional(),
  cancellationNotice: z.enum(["14 days or more", "Less than 14 days", ""]).optional(),
  disruptionReason: z
    .enum(["technical", "weather", "strike", "crew", "airport", "other", ""])
    .optional(),
  bookingReference: z.string().nullable().optional(),
});

const passengerSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.string().email().or(z.literal("")).optional().default(""),
  phone: z.string().optional().default(""),
});

const documentSignatureSchema = z.object({
  documentId: z.enum(REQUIRED_DOCUMENT_IDS as [string, ...string[]]),
  passengerIndex: z.number().int().min(0).max(9).optional().default(0),
  passengerName: z.string().optional().default(""),
  signatureDataUrl: z.string().min(1),
  signedAt: z.string().min(1),
  token: z.string().min(1),
  signatureHash: z.string().min(1),
});

function parseDocumentSignatures(raw: FormDataEntryValue | null): z.infer<typeof documentSignatureSchema>[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => documentSignatureSchema.safeParse(item))
      .filter((result): result is { success: true; data: z.infer<typeof documentSignatureSchema> } => result.success)
      .map((result) => result.data);
  } catch {
    return [];
  }
}

function parseAdditionalPassengers(raw: FormDataEntryValue | null): z.infer<typeof passengerSchema>[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => passengerSchema.safeParse(item))
      .filter((result): result is { success: true; data: z.infer<typeof passengerSchema> } => result.success)
      .map((result) => result.data)
      .slice(0, 9);
  } catch {
    return [];
  }
}

async function readOptionalUpload(
  entry: FormDataEntryValue | null,
): Promise<{ fileName: string; mimeType: string; base64: string } | null> {
  if (!(entry instanceof File) || entry.size <= 0) return null;
  if (entry.size > MAX_FILE_SIZE) {
    throw new Error("file_too_large");
  }
  const mimeType = inferMimeType(entry.name, entry.type);
  if (!isAllowedBoardingPassMime(mimeType)) {
    throw new Error("unsupported_type");
  }
  const buffer = Buffer.from(await entry.arrayBuffer());
  return {
    fileName: entry.name,
    mimeType,
    base64: buffer.toString("base64"),
  };
}

function getSiteUrl(request: Request): string {
  return (
    process.env.NEXT_PUBLIC_SITE_URL ??
    request.headers.get("origin") ??
    "https://compensall.com"
  );
}

function getRequestLocale(request: Request, formData: FormData): string | null {
  const localeRaw = formData.get("locale");
  const fromForm = matchAppLocale(typeof localeRaw === "string" ? localeRaw : null);
  if (fromForm) return fromForm;

  const referer = request.headers.get("referer");
  if (!referer) {
    return null;
  }

  try {
    const firstSegment = new URL(referer).pathname.split("/").filter(Boolean)[0];
    return matchAppLocale(firstSegment);
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();

    const entryModeRaw = formData.get("entryMode");
    const signedNameRaw = formData.get("signedName");
    const contactEmailRaw = formData.get("contactEmail");
    const contactPhoneRaw = formData.get("contactPhone");
    const userAgentRaw = formData.get("userAgent");
    const flightRaw = formData.get("flight");
    const documentSignatures = parseDocumentSignatures(formData.get("documentSignatures"));
    const file = formData.get("file");

    if (entryModeRaw !== "upload" && entryModeRaw !== "manual") {
      return Response.json({ error: "Invalid entry mode." }, { status: 400 });
    }

    if (typeof signedNameRaw !== "string" || !signedNameRaw.trim()) {
      return Response.json({ error: "Signed name is required." }, { status: 400 });
    }

    const parsedContactEmail = z.string().trim().email().safeParse(contactEmailRaw);
    if (!parsedContactEmail.success) {
      return Response.json({ error: "A valid email address is required." }, { status: 400 });
    }

    const contactPhoneRawValue =
      typeof contactPhoneRaw === "string" ? contactPhoneRaw.trim() : "";
    if (contactPhoneRawValue && !isValidClaimPhone(contactPhoneRawValue)) {
      return Response.json({ error: "Enter a valid phone number or leave it blank." }, { status: 400 });
    }
    const contactPhone = contactPhoneRawValue ? toE164Phone(contactPhoneRawValue) : "";

    if (typeof flightRaw !== "string") {
      return Response.json({ error: "Flight details are required." }, { status: 400 });
    }

    let flightJson: unknown;
    try {
      flightJson = JSON.parse(flightRaw);
    } catch {
      return Response.json({ error: "Invalid flight details." }, { status: 400 });
    }

    const flightResult = flightSchema.safeParse(flightJson);
    if (!flightResult.success) {
      return Response.json({ error: "Flight details are incomplete." }, { status: 400 });
    }

    const additionalPassengers = parseAdditionalPassengers(formData.get("additionalPassengers")).map(
      (passenger) => ({
        ...passenger,
        phone: passenger.phone.trim() ? toE164Phone(passenger.phone) : "",
      }),
    );
    if (
      additionalPassengers.some(
        (passenger) => passenger.phone && !isValidClaimPhone(passenger.phone),
      )
    ) {
      return Response.json({ error: "A valid passenger phone number is required." }, { status: 400 });
    }
    const expectedSignatureCount = 1 + additionalPassengers.length;
    if (documentSignatures.length !== expectedSignatureCount) {
      return Response.json(
        { error: "Every passenger must sign the Power of Attorney before submitting." },
        { status: 400 },
      );
    }
    const signedDocumentIds = new Set(documentSignatures.map((signature) => signature.documentId));
    const missingDocuments = REQUIRED_DOCUMENT_IDS.filter((id) => !signedDocumentIds.has(id));
    if (missingDocuments.length > 0) {
      return Response.json({ error: "Every document must be signed." }, { status: 400 });
    }

    const unsignedDocuments = documentSignatures.filter((signature) => !hasSignatureInk(signature.signatureDataUrl));
    if (unsignedDocuments.length > 0) {
      return Response.json(
        { error: "Draw a signature for every document before submitting." },
        { status: 400 },
      );
    }

    for (const signature of documentSignatures) {
      const storedToken = await getSignatureToken(signature.token);
      if (
        !storedToken ||
        storedToken.consumedByTrackingNumber ||
        storedToken.documentId !== signature.documentId ||
        storedToken.signatureHash !== signature.signatureHash ||
        storedToken.signatureHash !== hashSignature(signature.signatureDataUrl)
      ) {
        return Response.json(
          { error: "One of your signatures could not be verified. Please sign the documents again." },
          { status: 400 },
        );
      }
    }

    const contactEmail = parsedContactEmail.data;
    const userAgent = typeof userAgentRaw === "string" && userAgentRaw.trim() ? userAgentRaw.trim() : null;

    let boardingPassBuffer: Buffer | null = null;
    let boardingPassMime: string | null = null;
    let boardingPassFileName: string | null = null;

    if (file instanceof File && file.size > 0) {
      const mimeType = inferMimeType(file.name, file.type);
      if (!isAllowedBoardingPassMime(mimeType)) {
        return Response.json({ error: "unsupported_type" }, { status: 400 });
      }
      if (file.size > MAX_FILE_SIZE) {
        return Response.json({ error: "file_too_large" }, { status: 400 });
      }
      boardingPassBuffer = Buffer.from(await file.arrayBuffer());
      boardingPassMime = mimeType;
      boardingPassFileName = file.name;
    }

    if (entryModeRaw === "upload" && !boardingPassBuffer) {
      return Response.json({ error: "Boarding pass file is required for upload claims." }, { status: 400 });
    }

    let passportCopy = null;
    let bookingConfirmation = null;
    let expensesReceipts = null;
    const otherDocuments: Array<{ fileName: string; mimeType: string; base64: string }> = [];
    try {
      passportCopy = await readOptionalUpload(formData.get("passportCopy"));
      bookingConfirmation = await readOptionalUpload(formData.get("bookingConfirmation"));
      expensesReceipts = await readOptionalUpload(formData.get("expensesReceipts"));
      for (const entry of [...formData.getAll("otherDocuments"), ...formData.getAll("additionalDocuments")]) {
        if (!(entry instanceof File) || entry.size <= 0) continue;
        if (otherDocuments.length >= 8) break;
        const uploaded = await readOptionalUpload(entry);
        if (uploaded) otherDocuments.push(uploaded);
      }
    } catch (uploadError) {
      return Response.json(
        { error: uploadError instanceof Error ? uploadError.message : "Invalid document upload." },
        { status: 400 },
      );
    }
    const additionalDocuments = otherDocuments;

    const locale = getRequestLocale(request, formData);
    const flight = withCompensationEstimate(normalizeFlightData(flightResult.data), locale);
    const duplicate = await findDuplicateClaim({
      name: signedNameRaw.trim(),
      email: contactEmail,
      flightNumber: flight.flight,
      flightDate: flight.date,
    });
    if (duplicate) {
      return Response.json({ error: DUPLICATE_CLAIM_ERROR }, { status: 409 });
    }

    const verification = await verifyBoardingPassClaim(
      flight,
      boardingPassBuffer,
      boardingPassMime,
    );

    const trackingNumber = generateTrackingNumber();
    const createdAt = new Date().toISOString();

    const record: ClaimRecord = {
      trackingNumber,
      status: "received",
      entryMode: entryModeRaw,
      flight,
      signedName: signedNameRaw.trim(),
      contactEmail,
      contactPhone,
      acceptedDocuments: documentSignatures.map((signature) => signature.documentId),
      documentSignatures: documentSignatures.map((signature) => ({
        documentId: signature.documentId,
        signedAt: signature.signedAt,
        token: signature.token,
        signatureHash: signature.signatureHash,
      })),
      auditTrail: { ipAddress: getClientIp(request), userAgent },
      verification,
      createdAt,
      locale,
    };

    await saveClaim(record);
    await Promise.all(
      documentSignatures.map((signature) => consumeSignatureToken(signature.token, trackingNumber)),
    );

    const resumeTokenRaw = formData.get("resumeToken");
    const resumeToken =
      typeof resumeTokenRaw === "string" && isClaimResumeToken(resumeTokenRaw.trim())
        ? resumeTokenRaw.trim()
        : null;
    try {
      if (resumeToken) {
        await consumeClaimDraft(resumeToken, trackingNumber);
      } else {
        const sessionForDraft = formData.get("formSessionId");
        if (typeof sessionForDraft === "string" && sessionForDraft.trim()) {
          await consumeClaimDraftBySessionId(sessionForDraft.trim(), trackingNumber);
        }
      }
    } catch (error) {
      console.error("Claim draft consume failed:", error);
    }

    const siteUrl = getSiteUrl(request);
    const landingPage = locale ? `/${locale}/#claim` : "/#claim";

    const whatHappenedRaw = formData.get("whatHappened");
    const whatHappened =
      typeof whatHappenedRaw === "string" ? whatHappenedRaw.trim().slice(0, 4000) : "";

    const odooLeadIdRaw = formData.get("odooLeadId");
    const formSessionIdRaw = formData.get("formSessionId");
    const odooLeadId =
      typeof odooLeadIdRaw === "string" && odooLeadIdRaw.trim()
        ? Number.parseInt(odooLeadIdRaw, 10)
        : null;
    const formSessionId =
      typeof formSessionIdRaw === "string" && formSessionIdRaw.trim() ? formSessionIdRaw.trim() : null;
    let attribution = parseClaimAttribution(null);
    const attributionRaw = formData.get("attribution");
    if (typeof attributionRaw === "string" && attributionRaw.trim()) {
      try {
        attribution = parseClaimAttribution(JSON.parse(attributionRaw) as unknown);
      } catch {
        attribution = parseClaimAttribution(null);
      }
    }

    const poaSignatures = documentSignatures
      .filter((signature) => signature.documentId === "authority-to-act")
      .sort((a, b) => (a.passengerIndex ?? 0) - (b.passengerIndex ?? 0));
    const primarySignature = poaSignatures.find((signature) => (signature.passengerIndex ?? 0) === 0) ?? poaSignatures[0];
    const signaturePngBase64 = primarySignature ? dataUrlToBase64(primarySignature.signatureDataUrl) : null;
    const primaryPoa = signaturePngBase64
      ? await buildSignedPoaFiles({
          trackingNumber,
          signedName: signedNameRaw.trim(),
          flight,
          signingDate: primarySignature?.signedAt || flight.date,
          signatureBase64OrDataUrl: signaturePngBase64,
          locale,
        })
      : null;

    const odooAdditionalPassengers = await Promise.all(
      additionalPassengers.map(async (passenger, index) => {
        const signature = poaSignatures.find((item) => (item.passengerIndex ?? 0) === index + 1);
        const passengerSignature = signature ? dataUrlToBase64(signature.signatureDataUrl) : null;
        const passengerName = `${passenger.firstName} ${passenger.lastName}`.trim();
        const passengerPoa = passengerSignature
          ? await buildSignedPoaFiles({
              trackingNumber: `${trackingNumber}-pax${index + 2}`,
              signedName: passengerName,
              flight,
              signingDate: signature?.signedAt || flight.date,
              signatureBase64OrDataUrl: passengerSignature,
              locale,
            })
          : null;
        return {
          ...passenger,
          signaturePngBase64: passengerSignature,
          signedPoaHtmlBase64: passengerPoa?.html ?? null,
          signedPoaPdfBase64: passengerPoa?.pdf ?? null,
        };
      }),
    );

    const { lead: odooLead, ticket: odooTicket } = await syncClaimCaseToOdoo({
      trackingNumber,
      signedName: signedNameRaw.trim(),
      contactEmail,
      contactPhone,
      entryMode: entryModeRaw,
      flight,
      verification,
      siteUrl,
      locale,
      landingPage,
      attribution,
      userAgent,
      odooLeadId: Number.isFinite(odooLeadId) ? odooLeadId : null,
      formSessionId,
      resumeToken,
      signaturePngBase64,
      signedPoaHtmlBase64: primaryPoa?.html ?? null,
      signedPoaPdfBase64: primaryPoa?.pdf ?? null,
      boardingPass:
        boardingPassBuffer && boardingPassMime && boardingPassFileName
          ? {
              fileName: boardingPassFileName,
              mimeType: boardingPassMime,
              base64: boardingPassBuffer.toString("base64"),
            }
          : null,
      additionalDocuments,
      claimDocuments: {
        passportCopy,
        bookingConfirmation,
        expensesReceipts,
        otherDocuments,
      },
      additionalPassengers: odooAdditionalPassengers,
      whatHappened,
    });

    if (odooLead) {
      record.odooLeadId = odooLead.id;
      record.odooLeadName = odooLead.name;
    }
    if (odooTicket) {
      record.odooTicketId = odooTicket.id;
      record.odooTicketName = odooTicket.name;
    }

    if (record.odooLeadId || record.odooTicketId) {
      await updateClaimFields(trackingNumber, {
        odooLeadId: record.odooLeadId ?? null,
        odooTicketId: record.odooTicketId ?? null,
        locale,
      });
    }

    const emailResult = await sendClaimEmails(
      {
        trackingNumber,
        flight,
        signedName: signedNameRaw.trim(),
        contactEmail,
        contactPhone,
        entryMode: entryModeRaw,
        verification,
        auditTrail: record.auditTrail,
        locale,
        odooLead,
        boardingPass:
          boardingPassBuffer && boardingPassMime && boardingPassFileName
            ? {
                fileName: boardingPassFileName,
                mimeType: boardingPassMime,
                base64: boardingPassBuffer.toString("base64"),
              }
            : null,
        signatures: documentSignatures.map((signature) => ({
          documentId: signature.documentId,
          signedAt: signature.signedAt,
          token: signature.token,
          fileName: `signature-${signature.documentId}.png`,
          base64: dataUrlToBase64(signature.signatureDataUrl) ?? "",
        })),
      },
      siteUrl,
      // Never notify help@ by email — Odoo IMAP would create a duplicate ticket.
      // The Helpdesk ticket is created via API with the claim data and attachments.
      { skipOpsEmail: true },
    );

    return Response.json({
      trackingNumber,
      status: record.status,
      verificationResult: verification.result,
      odooLeadId: odooLead?.id ?? null,
      odooTicketId: odooTicket?.id ?? null,
      emailsSent: emailResult,
    });
  } catch (error) {
    console.error("Claim submission failed:", error);
    return Response.json(
      { error: "We could not submit your claim. Please try again." },
      { status: 500 },
    );
  }
}

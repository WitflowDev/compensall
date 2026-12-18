type JsonRpcResponse<T> = {
  result?: T;
  error?: { message: string; data?: { message?: string } };
};

export type OdooConfig = {
  url: string;
  db: string;
  login: string;
  password: string;
  companyId: number | null;
  companyName: string;
  brandName: string;
  brandTagName: string;
  utmSourceName: string;
  utmMediumName: string;
  utmCampaignName: string;
  utmMediumIncompleteName: string;
  incompleteTagName: string | null;
  submittedTagName: string | null;
};

type TagModel = "crm.tag" | "helpdesk.tag";

function cleanEnvSecret(value: string | undefined): string | undefined {
  if (value == null) return undefined;
  const cleaned = value.trim().replace(/^['"]|['"]$/g, "");
  return cleaned.length > 0 ? cleaned : undefined;
}

export function getOdooConfig(): OdooConfig | null {
  const url = process.env.ODOO_URL?.replace(/\/$/, "");
  const db = process.env.ODOO_DB?.trim();
  const login = process.env.ODOO_LOGIN?.trim();
  const password = cleanEnvSecret(process.env.ODOO_PASSWORD);

  if (!url || !db || !login || !password) {
    return null;
  }

  const companyIdRaw = process.env.ODOO_COMPANY_ID?.trim();
  const companyId = companyIdRaw ? Number.parseInt(companyIdRaw, 10) : null;

  return {
    url,
    db,
    login,
    password,
    companyId: Number.isFinite(companyId) ? companyId : null,
    companyName: process.env.ODOO_COMPANY_NAME?.trim() || "Compensall",
    brandName: process.env.ODOO_BRAND?.trim() || "Compensall",
    brandTagName: process.env.ODOO_BRAND_TAG?.trim() || "AA",
    utmSourceName: process.env.ODOO_UTM_SOURCE?.trim() || "Compensall Website",
    utmMediumName: process.env.ODOO_UTM_MEDIUM?.trim() || "Claim Form",
    utmCampaignName: process.env.ODOO_UTM_CAMPAIGN?.trim() || "Website Claim",
    utmMediumIncompleteName:
      process.env.ODOO_UTM_MEDIUM_INCOMPLETE?.trim() || "Claim Form - Incomplete",
    incompleteTagName: process.env.ODOO_TAG_INCOMPLETE?.trim() || "Form Incomplete",
    submittedTagName: process.env.ODOO_TAG_SUBMITTED?.trim() || "Claim Submitted",
  };
}

export function isOdooConfigured(): boolean {
  return getOdooConfig() !== null;
}

async function jsonRpc<T>(config: OdooConfig, service: string, method: string, args: unknown[]): Promise<T> {
  const response = await fetch(`${config.url}/jsonrpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "call",
      params: { service, method, args },
      id: Date.now(),
    }),
  });

  const payload = (await response.json()) as JsonRpcResponse<T>;
  if (payload.error) {
    throw new Error(payload.error.data?.message ?? payload.error.message);
  }

  return payload.result as T;
}

async function authenticate(config: OdooConfig): Promise<number> {
  const uid = await jsonRpc<number | false>(config, "common", "authenticate", [
    config.db,
    config.login,
    config.password,
    {},
  ]);

  if (!uid) {
    throw new Error("Odoo authentication failed.");
  }

  return uid;
}

async function executeKw<T>(
  config: OdooConfig,
  uid: number,
  model: string,
  method: string,
  args: unknown[] = [],
  kwargs: Record<string, unknown> = {},
): Promise<T> {
  return jsonRpc<T>(config, "object", "execute_kw", [
    config.db,
    uid,
    config.password,
    model,
    method,
    args,
    kwargs,
  ]);
}

async function companyKwargs(
  config: OdooConfig,
  uid: number,
  companyId: number | undefined,
): Promise<Record<string, unknown>> {
  if (!companyId) {
    return {};
  }

  const users = await executeKw<Array<{ company_ids: number[] }>>(
    config,
    uid,
    "res.users",
    "read",
    [[uid], ["company_ids"]],
  );

  const allowedCompanyIds = users[0]?.company_ids ?? [companyId];
  return {
    context: {
      allowed_company_ids: allowedCompanyIds,
      company_id: companyId,
      force_company: companyId,
    },
  };
}

async function resolveCompanyId(config: OdooConfig, uid: number): Promise<number | undefined> {
  if (config.companyId) {
    return config.companyId;
  }

  const matches = await executeKw<Array<{ id: number; name: string }>>(
    config,
    uid,
    "res.company",
    "search_read",
    [[["name", "ilike", config.companyName]]],
    { fields: ["id", "name"], limit: 1 },
  );

  return matches[0]?.id;
}

async function resolveAccessibleCompanyId(
  config: OdooConfig,
  uid: number,
): Promise<number | undefined> {
  const companyId = await resolveCompanyId(config, uid);
  if (!companyId) {
    return undefined;
  }

  const users = await executeKw<Array<{ company_ids: number[] }>>(
    config,
    uid,
    "res.users",
    "read",
    [[uid], ["company_ids"]],
  );

  const allowedCompanyIds = users[0]?.company_ids ?? [];
  if (!allowedCompanyIds.includes(companyId)) {
    console.warn(
      `Odoo user lacks access to company_id=${companyId} (${config.companyName}). ` +
        `Records will still be tagged with brand "${config.brandName}" and tag "${config.brandTagName}". ` +
        `Grant the integration user access to the Compensall company to populate company_id.`,
    );
    return undefined;
  }

  return companyId;
}

async function resolveUtmId(
  config: OdooConfig,
  uid: number,
  model: "utm.source" | "utm.medium" | "utm.campaign",
  name: string,
): Promise<number | undefined> {
  const matches = await executeKw<Array<{ id: number }>>(
    config,
    uid,
    model,
    "search_read",
    [[["name", "=", name]]],
    { fields: ["id"], limit: 1 },
  );

  if (matches[0]?.id) {
    return matches[0].id;
  }

  return executeKw<number>(config, uid, model, "create", [{ name }]);
}

async function resolveTagId(
  config: OdooConfig,
  uid: number,
  model: TagModel,
  name: string | null | undefined,
): Promise<number | undefined> {
  if (!name) {
    return undefined;
  }

  const matches = await executeKw<Array<{ id: number }>>(
    config,
    uid,
    model,
    "search_read",
    [[["name", "=", name]]],
    { fields: ["id"], limit: 1 },
  );

  if (matches[0]?.id) {
    return matches[0].id;
  }

  return executeKw<number>(config, uid, model, "create", [{ name }]);
}

async function applyCompensallIdentity(
  config: OdooConfig,
  uid: number,
  values: Record<string, unknown>,
  options: {
    tagModel: TagModel;
    extraTagNames?: Array<string | null | undefined>;
    includeBrand?: boolean;
  },
): Promise<Record<string, unknown>> {
  const companyId = await resolveAccessibleCompanyId(config, uid);
  const tagNames = [config.brandTagName, ...(options.extraTagNames ?? [])];
  const tagIds = (
    await Promise.all(tagNames.map((name) => resolveTagId(config, uid, options.tagModel, name)))
  ).filter((id): id is number => typeof id === "number");

  const identityValues: Record<string, unknown> = {
    ...values,
  };

  if (companyId) {
    identityValues.company_id = companyId;
  }

  if (options.includeBrand) {
    identityValues.brand = config.brandName;
  }

  if (tagIds.length > 0) {
    identityValues.tag_ids = [[6, 0, [...new Set(tagIds)]]];
  }

  return identityValues;
}

export type OdooCrmLeadSummary = {
  id: number;
  name: string;
  contactName: string | null;
  emailFrom: string | null;
  stageName: string | null;
  companyId: number | null;
  companyName: string | null;
  tagIds: number[];
  crmUrl: string;
};

export type OdooHelpdeskTicketSummary = {
  id: number;
  name: string;
  brand: string | null;
  companyId: number | null;
  companyName: string | null;
  tagIds: number[];
  ticketUrl: string;
  partnerName: string | null;
  partnerEmail: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  flightNumber: string | null;
  flightDate: string | null;
  departedFrom: string | null;
  finalDestination: string | null;
  disruptionType: string | null;
  delayDuration: string | null;
  airline: string | null;
};

async function readCrmLead(config: OdooConfig, uid: number, leadId: number): Promise<OdooCrmLeadSummary> {
  const rows = await executeKw<
    Array<{
      id: number;
      name: string;
      contact_name: string | false;
      email_from: string | false;
      stage_id: [number, string] | false;
      company_id: [number, string] | false;
      tag_ids: number[];
    }>
  >(
    config,
    uid,
    "crm.lead",
    "read",
    [[leadId], ["id", "name", "contact_name", "email_from", "stage_id", "company_id", "tag_ids"]],
  );

  const lead = rows[0];
  if (!lead) {
    throw new Error(`Odoo lead ${leadId} was not found after creation.`);
  }

  return {
    id: lead.id,
    name: lead.name,
    contactName: typeof lead.contact_name === "string" ? lead.contact_name : null,
    emailFrom: typeof lead.email_from === "string" ? lead.email_from : null,
    stageName: Array.isArray(lead.stage_id) ? lead.stage_id[1] : null,
    companyId: Array.isArray(lead.company_id) ? lead.company_id[0] : null,
    companyName: Array.isArray(lead.company_id) ? lead.company_id[1] : null,
    tagIds: Array.isArray(lead.tag_ids) ? lead.tag_ids : [],
    crmUrl: `${config.url}/odoo/crm/${lead.id}`,
  };
}

async function readHelpdeskTicket(
  config: OdooConfig,
  uid: number,
  ticketId: number,
): Promise<OdooHelpdeskTicketSummary> {
  const rows = await executeKw<
    Array<{
      id: number;
      name: string;
      brand: string | false;
      company_id: [number, string] | false;
      tag_ids: number[];
      partner_name: string | false;
      partner_email: string | false;
      x_studio_first_name: string | false;
      x_studio_last_name: string | false;
      x_studio_email: string | false;
      x_studio_flight_number: string | false;
      x_studio_flight_date: string | false;
      x_studio_departed_from: string | false;
      x_studio_final_destination: string | false;
      x_studio_disruption_type: string | false;
      x_studio_delay_duration: string | false;
      x_studio_airline: string | false;
    }>
  >(
    config,
    uid,
    "helpdesk.ticket",
    "read",
    [
      [ticketId],
      [
        "id",
        "name",
        "brand",
        "company_id",
        "tag_ids",
        "partner_name",
        "partner_email",
        "x_studio_first_name",
        "x_studio_last_name",
        "x_studio_email",
        "x_studio_flight_number",
        "x_studio_flight_date",
        "x_studio_departed_from",
        "x_studio_final_destination",
        "x_studio_disruption_type",
        "x_studio_delay_duration",
        "x_studio_airline",
      ],
    ],
  );

  const ticket = rows[0];
  if (!ticket) {
    throw new Error(`Odoo helpdesk ticket ${ticketId} was not found after creation.`);
  }

  const asString = (value: string | false): string | null =>
    typeof value === "string" && value.length > 0 ? value : null;

  return {
    id: ticket.id,
    name: ticket.name,
    brand: asString(ticket.brand),
    companyId: Array.isArray(ticket.company_id) ? ticket.company_id[0] : null,
    companyName: Array.isArray(ticket.company_id) ? ticket.company_id[1] : null,
    tagIds: Array.isArray(ticket.tag_ids) ? ticket.tag_ids : [],
    ticketUrl: `${config.url}/odoo/helpdesk/${ticket.id}`,
    partnerName: asString(ticket.partner_name),
    partnerEmail: asString(ticket.partner_email),
    firstName: asString(ticket.x_studio_first_name),
    lastName: asString(ticket.x_studio_last_name),
    email: asString(ticket.x_studio_email),
    flightNumber: asString(ticket.x_studio_flight_number),
    flightDate: asString(ticket.x_studio_flight_date),
    departedFrom: asString(ticket.x_studio_departed_from),
    finalDestination: asString(ticket.x_studio_final_destination),
    disruptionType: asString(ticket.x_studio_disruption_type),
    delayDuration: asString(ticket.x_studio_delay_duration),
    airline: asString(ticket.x_studio_airline),
  };
}

type CreateLeadOptions = {
  utmSourceName?: string;
  utmMediumName?: string;
  utmCampaignName?: string;
  extraTagNames?: Array<string | null | undefined>;
};

export async function odooResolveUtmIds(names: {
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
}): Promise<{ source_id?: number; medium_id?: number; campaign_id?: number }> {
  const config = getOdooConfig();
  if (!config) {
    return {};
  }

  const uid = await authenticate(config);
  const [sourceId, mediumId, campaignId] = await Promise.all([
    names.source ? resolveUtmId(config, uid, "utm.source", names.source) : undefined,
    names.medium ? resolveUtmId(config, uid, "utm.medium", names.medium) : undefined,
    names.campaign ? resolveUtmId(config, uid, "utm.campaign", names.campaign) : undefined,
  ]);

  return {
    ...(sourceId ? { source_id: sourceId } : {}),
    ...(mediumId ? { medium_id: mediumId } : {}),
    ...(campaignId ? { campaign_id: campaignId } : {}),
  };
}

export async function odooUpdateCrmLead(
  leadId: number,
  values: Record<string, unknown>,
  options: CreateLeadOptions = {},
): Promise<OdooCrmLeadSummary> {
  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }

  const uid = await authenticate(config);
  const utmValues = await odooResolveUtmIds({
    source: options.utmSourceName,
    medium: options.utmMediumName,
    campaign: options.utmCampaignName,
  });
  const identityValues = await applyCompensallIdentity(config, uid, { ...values, ...utmValues }, {
    tagModel: "crm.tag",
    extraTagNames: options.extraTagNames,
  });
  const companyId =
    typeof identityValues.company_id === "number" ? identityValues.company_id : undefined;

  await executeKw<boolean>(
    config,
    uid,
    "crm.lead",
    "write",
    [[leadId], identityValues],
    await companyKwargs(config, uid, companyId),
  );
  return readCrmLead(config, uid, leadId);
}

export async function odooFindLeadBySessionId(sessionId: string): Promise<number | null> {
  const config = getOdooConfig();
  if (!config) {
    return null;
  }

  const uid = await authenticate(config);
  const matches = await executeKw<number[]>(
    config,
    uid,
    "crm.lead",
    "search",
    [[["description", "ilike", `Session: ${sessionId}`]]],
    { limit: 1, order: "id desc", context: { active_test: false } },
  );

  return matches[0] ?? null;
}

/** Active CRM lead whose description contains this exact marker. */
export async function odooFindActiveLeadByMarker(marker: string): Promise<number | null> {
  const config = getOdooConfig();
  const needle = marker.trim();
  if (!config || !needle) {
    return null;
  }

  const uid = await authenticate(config);
  const matches = await executeKw<number[]>(
    config,
    uid,
    "crm.lead",
    "search",
    [[["active", "=", true], ["description", "ilike", needle]]],
    { limit: 1, order: "id desc" },
  );

  return matches[0] ?? null;
}

export type OdooCrmLeadArchiveCandidate = {
  id: number;
  name: string;
  emailFrom: string | null;
  description: string | null;
  website: string | null;
};

function optionalOdooText(value: string | false | null | undefined): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** AND of active=true with an OR of identity leaves. Empty leaves → no search. */
export function buildActiveCrmLeadArchiveDomain(input: {
  email?: string | null;
  leadId?: number | null;
  formSessionId?: string | null;
  resumeToken?: string | null;
  trackingNumber?: string | null;
}): unknown[] | null {
  const leaves: Array<[string, string, string | number]> = [];

  if (typeof input.leadId === "number" && Number.isInteger(input.leadId) && input.leadId > 0) {
    leaves.push(["id", "=", input.leadId]);
  }

  const email = input.email?.trim();
  if (email) {
    leaves.push(["email_from", "=ilike", email]);
  }

  const sessionId = input.formSessionId?.trim();
  if (sessionId) {
    leaves.push(["description", "ilike", `Session: ${sessionId}`]);
  }

  const resumeToken = input.resumeToken?.trim();
  if (resumeToken) {
    leaves.push(["website", "ilike", resumeToken]);
  }

  const trackingNumber = input.trackingNumber?.trim();
  if (trackingNumber) {
    leaves.push(["name", "ilike", trackingNumber]);
    leaves.push(["description", "ilike", `Tracking number: ${trackingNumber}`]);
  }

  if (leaves.length === 0) {
    return null;
  }

  const domain: unknown[] = [["active", "=", true]];
  if (leaves.length === 1) {
    domain.push(leaves[0]);
    return domain;
  }

  for (let index = 0; index < leaves.length - 1; index += 1) {
    domain.push("|");
  }
  for (const leaf of leaves) {
    domain.push(leaf);
  }
  return domain;
}

export async function odooFindActiveCrmLeadsForArchive(input: {
  email?: string | null;
  leadId?: number | null;
  formSessionId?: string | null;
  resumeToken?: string | null;
  trackingNumber?: string | null;
}): Promise<OdooCrmLeadArchiveCandidate[]> {
  const config = getOdooConfig();
  const domain = buildActiveCrmLeadArchiveDomain(input);
  if (!config || !domain) {
    return [];
  }

  const uid = await authenticate(config);
  const rows = await executeKw<
    Array<{
      id: number;
      name: string;
      email_from: string | false;
      description: string | false;
      website: string | false;
    }>
  >(
    config,
    uid,
    "crm.lead",
    "search_read",
    [domain],
    {
      fields: ["id", "name", "email_from", "description", "website"],
      limit: 40,
      order: "id desc",
    },
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    emailFrom: optionalOdooText(row.email_from),
    description: optionalOdooText(row.description),
    website: optionalOdooText(row.website),
  }));
}

/** Archive CRM leads (active=false). Does not unlink / hard-delete. */
export async function odooArchiveCrmLeads(leadIds: number[]): Promise<number[]> {
  const uniqueIds = [...new Set(leadIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (uniqueIds.length === 0) {
    return [];
  }

  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }

  const uid = await authenticate(config);
  const companyId = await resolveAccessibleCompanyId(config, uid);
  await executeKw<boolean>(
    config,
    uid,
    "crm.lead",
    "write",
    [uniqueIds, { active: false }],
    await companyKwargs(config, uid, companyId),
  );
  return uniqueIds;
}

export async function resolveOdooTagId(
  name: string | null | undefined,
  tagModel: TagModel = "crm.tag",
): Promise<number | undefined> {
  const config = getOdooConfig();
  if (!config || !name) {
    return undefined;
  }

  const uid = await authenticate(config);
  return resolveTagId(config, uid, tagModel, name);
}

export async function odooCreateCrmLead(
  values: Record<string, unknown>,
  options: CreateLeadOptions = {},
): Promise<OdooCrmLeadSummary> {
  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }

  const uid = await authenticate(config);

  const [sourceId, mediumId, campaignId, identityValues] = await Promise.all([
    resolveUtmId(config, uid, "utm.source", options.utmSourceName ?? config.utmSourceName),
    resolveUtmId(config, uid, "utm.medium", options.utmMediumName ?? config.utmMediumName),
    resolveUtmId(config, uid, "utm.campaign", options.utmCampaignName ?? config.utmCampaignName),
    applyCompensallIdentity(config, uid, values, {
      tagModel: "crm.tag",
      extraTagNames: options.extraTagNames,
    }),
  ]);

  const leadValues: Record<string, unknown> = {
    ...identityValues,
    type: "lead",
  };

  if (sourceId) {
    leadValues.source_id = sourceId;
  }
  if (mediumId) {
    leadValues.medium_id = mediumId;
  }
  if (campaignId) {
    leadValues.campaign_id = campaignId;
  }

  const leadId = await executeKw<number>(
    config,
    uid,
    "crm.lead",
    "create",
    [leadValues],
    await companyKwargs(
      config,
      uid,
      typeof leadValues.company_id === "number" ? leadValues.company_id : undefined,
    ),
  );
  return readCrmLead(config, uid, leadId);
}

export type OdooHelpdeskDuplicateCandidate = {
  id: number;
  name: string;
  partnerName: string | null;
  passengerName: string | null;
  email: string | null;
  flightNumber: string | null;
};

/** Compensall tickets with this email and flight date. Caller matches name and flight number. */
export async function odooSearchHelpdeskTicketsByEmailAndDate(
  email: string,
  flightDate: string,
): Promise<OdooHelpdeskDuplicateCandidate[]> {
  const config = getOdooConfig();
  const normalizedEmail = email.trim();
  const normalizedDate = flightDate.trim();
  if (!config || !normalizedEmail || !normalizedDate) {
    return [];
  }

  const uid = await authenticate(config);
  const rows = await executeKw<
    Array<{
      id: number;
      name: string;
      partner_name: string | false;
      partner_email: string | false;
      x_studio_first_name: string | false;
      x_studio_last_name: string | false;
      x_studio_email: string | false;
      x_studio_flight_number: string | false;
    }>
  >(
    config,
    uid,
    "helpdesk.ticket",
    "search_read",
    [
      [
        ["brand", "=", config.brandName],
        ["x_studio_flight_date", "=", normalizedDate],
        "|",
        ["x_studio_email", "=ilike", normalizedEmail],
        ["partner_email", "=ilike", normalizedEmail],
      ],
    ],
    {
      fields: [
        "id",
        "name",
        "partner_name",
        "partner_email",
        "x_studio_first_name",
        "x_studio_last_name",
        "x_studio_email",
        "x_studio_flight_number",
      ],
      limit: 20,
      order: "id desc",
    },
  );

  return rows.map((row) => {
    const firstName = typeof row.x_studio_first_name === "string" ? row.x_studio_first_name.trim() : "";
    const lastName = typeof row.x_studio_last_name === "string" ? row.x_studio_last_name.trim() : "";
    const passengerName = [firstName, lastName].filter(Boolean).join(" ");
    const emailValue =
      (typeof row.x_studio_email === "string" && row.x_studio_email.trim()) ||
      (typeof row.partner_email === "string" && row.partner_email.trim()) ||
      null;

    return {
      id: row.id,
      name: row.name,
      partnerName: typeof row.partner_name === "string" ? row.partner_name : null,
      passengerName: passengerName || null,
      email: emailValue,
      flightNumber: typeof row.x_studio_flight_number === "string" ? row.x_studio_flight_number : null,
    };
  });
}

export async function odooFindHelpdeskTicketByTrackingNumber(
  trackingNumber: string,
): Promise<number | null> {
  const config = getOdooConfig();
  if (!config) {
    return null;
  }

  const uid = await authenticate(config);
  const matches = await executeKw<number[]>(
    config,
    uid,
    "helpdesk.ticket",
    "search",
    [[["name", "ilike", `Compensall claim ${trackingNumber}`]]],
    { limit: 1, order: "id desc" },
  );

  return matches[0] ?? null;
}

export async function odooCreateHelpdeskTicket(
  values: Record<string, unknown>,
  options: { extraTagNames?: Array<string | null | undefined> } = {},
): Promise<OdooHelpdeskTicketSummary> {
  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }

  const uid = await authenticate(config);
  const ticketValues = await applyCompensallIdentity(config, uid, values, {
    tagModel: "helpdesk.tag",
    extraTagNames: options.extraTagNames,
    includeBrand: true,
  });
  const companyId =
    typeof ticketValues.company_id === "number" ? ticketValues.company_id : undefined;
  const kwargs = await companyKwargs(config, uid, companyId);

  const ticketId = await executeKw<number>(
    config,
    uid,
    "helpdesk.ticket",
    "create",
    [ticketValues],
    kwargs,
  );

  // Helpdesk defaults may inherit the team company; force Compensall when accessible.
  if (companyId) {
    await executeKw<boolean>(
      config,
      uid,
      "helpdesk.ticket",
      "write",
      [[ticketId], { company_id: companyId }],
      kwargs,
    );
  }

  return readHelpdeskTicket(config, uid, ticketId);
}

export async function odooFindHelpdeskStageId(name: string, teamId: number): Promise<number | undefined> {
  const config = getOdooConfig();
  const label = name.trim();
  if (!config || !label) return undefined;

  const uid = await authenticate(config);
  const rows = await executeKw<Array<{ id: number; team_ids: number[] }>>(
    config,
    uid,
    "helpdesk.stage",
    "search_read",
    [[["name", "=", label]]],
    { fields: ["id", "team_ids"], limit: 20 },
  );
  const forTeam = rows.find((row) => !row.team_ids?.length || row.team_ids.includes(teamId));
  return forTeam?.id ?? rows[0]?.id;
}

export async function odooRemoveHelpdeskTagByName(ticketId: number, tagName: string): Promise<void> {
  const config = getOdooConfig();
  const label = tagName.trim();
  if (!config || !label) return;

  const uid = await authenticate(config);
  const tags = await executeKw<Array<{ id: number }>>(
    config,
    uid,
    "helpdesk.tag",
    "search_read",
    [[["name", "=", label]]],
    { fields: ["id"], limit: 1 },
  );
  const tagId = tags[0]?.id;
  if (!tagId) return;

  const companyId = await resolveAccessibleCompanyId(config, uid);
  await executeKw<boolean>(
    config,
    uid,
    "helpdesk.ticket",
    "write",
    [[ticketId], { tag_ids: [[3, tagId]] }],
    await companyKwargs(config, uid, companyId),
  );
}

export async function odooUpdateHelpdeskTicket(
  ticketId: number,
  values: Record<string, unknown>,
  options: { extraTagNames?: Array<string | null | undefined> } = {},
): Promise<OdooHelpdeskTicketSummary> {
  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }

  const uid = await authenticate(config);
  const ticketValues = await applyCompensallIdentity(config, uid, values, {
    tagModel: "helpdesk.tag",
    extraTagNames: options.extraTagNames,
    includeBrand: true,
  });
  const companyId =
    typeof ticketValues.company_id === "number" ? ticketValues.company_id : undefined;

  await executeKw<boolean>(
    config,
    uid,
    "helpdesk.ticket",
    "write",
    [[ticketId], ticketValues],
    await companyKwargs(config, uid, companyId),
  );
  return readHelpdeskTicket(config, uid, ticketId);
}

export async function odooReadHelpdeskTicketRef(ticketId: number): Promise<string | null> {
  const config = getOdooConfig();
  if (!config) return null;
  const uid = await authenticate(config);
  const rows = await executeKw<Array<{ ticket_ref: string | false }>>(
    config,
    uid,
    "helpdesk.ticket",
    "read",
    [[ticketId], ["ticket_ref"]],
  );
  const ref = rows[0]?.ticket_ref;
  return typeof ref === "string" && ref.trim() ? ref.trim() : null;
}

/** Write the given fields only. Does not rebuild tags or the ticket identity. */
export async function odooWriteHelpdeskTicketFields(
  ticketId: number,
  values: Record<string, unknown>,
): Promise<void> {
  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }
  const uid = await authenticate(config);
  const companyId = await resolveAccessibleCompanyId(config, uid);
  await executeKw<boolean>(
    config,
    uid,
    "helpdesk.ticket",
    "write",
    [[ticketId], values],
    await companyKwargs(config, uid, companyId),
  );
}

export type OdooAttachmentInput = {
  name: string;
  mimetype: string;
  /** Raw base64 (no data: URL prefix). */
  datas: string;
};

/** Attach binary files to a helpdesk ticket (Chatter / Documents). */
export async function odooAttachFilesToHelpdeskTicket(
  ticketId: number,
  files: OdooAttachmentInput[],
): Promise<number[]> {
  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }
  if (files.length === 0) {
    return [];
  }

  const uid = await authenticate(config);
  const ids: number[] = [];
  const pending = files.filter((file) => file.datas.trim() && file.name.trim());
  if (pending.length === 0) {
    return [];
  }

  const existing = await executeKw<Array<{ name: string }>>(
    config,
    uid,
    "ir.attachment",
    "search_read",
    [
      [
        ["res_model", "=", "helpdesk.ticket"],
        ["res_id", "=", ticketId],
        ["name", "in", pending.map((file) => file.name)],
      ],
    ],
    { fields: ["name"] },
  );
  const existingNames = new Set(existing.map((row) => row.name));

  for (const file of pending) {
    if (existingNames.has(file.name)) continue;
    const attachmentId = await executeKw<number>(config, uid, "ir.attachment", "create", [
      {
        name: file.name,
        type: "binary",
        datas: file.datas,
        res_model: "helpdesk.ticket",
        res_id: ticketId,
        mimetype: file.mimetype,
      },
    ]);
    ids.push(attachmentId);
  }

  return ids;
}

const currencyIdCache = new Map<string, number | null>();

/** Resolve `res.currency` id by ISO code (EUR, GBP, …). Cached per process. */
export async function odooFindCurrencyIdByCode(code: string): Promise<number | null> {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return null;
  if (currencyIdCache.has(normalized)) {
    return currencyIdCache.get(normalized) ?? null;
  }

  const config = getOdooConfig();
  if (!config) {
    currencyIdCache.set(normalized, null);
    return null;
  }

  try {
    const uid = await authenticate(config);
    const matches = await executeKw<Array<{ id: number; name: string; active?: boolean }>>(
      config,
      uid,
      "res.currency",
      "search_read",
      [[["name", "=", normalized]]],
      { fields: ["id", "name", "active"], limit: 1, context: { active_test: false } },
    );
    let match = matches[0];
    if (!match && normalized === "BRL") {
      const createdId = await executeKw<number>(config, uid, "res.currency", "create", [
        {
          name: "BRL",
          symbol: "R$",
          rounding: 0.01,
          decimal_places: 2,
          position: "before",
          active: true,
        },
      ]);
      match = { id: createdId, name: "BRL", active: true };
    }
    if (match && match.active === false) {
      await executeKw<boolean>(config, uid, "res.currency", "write", [[match.id], { active: true }]);
    }
    const id = match?.id ?? null;
    currencyIdCache.set(normalized, id);
    return id;
  } catch (error) {
    console.error(`Odoo currency lookup failed for ${normalized}:`, error);
    currencyIdCache.set(normalized, null);
    return null;
  }
}

type PartnerCompanyRef = [number, string] | false;

function samePersonName(left: string, right: string): boolean {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const wanted = normalize(left);
  return wanted !== "" && wanted === normalize(right);
}

/** Partner usable on a ticket of this company. Another company's contact is not. */
export function pickPartnerForTicket(
  partners: Array<{ id: number; name: string; company_id: PartnerCompanyRef }>,
  companyId: number | undefined,
  signedName: string,
): number | null {
  const usable = partners.filter((partner) => {
    const partnerCompanyId = Array.isArray(partner.company_id) ? partner.company_id[0] : null;
    if (!companyId) return true;
    return partnerCompanyId === companyId || partnerCompanyId == null;
  });
  return usable.find((partner) => samePersonName(partner.name, signedName))?.id ?? null;
}

/** Find or create the passenger on the Compensall company. Never reuse another company's contact. */
export async function odooFindOrCreatePartner(input: {
  name: string;
  email: string;
  phone?: string | null;
}): Promise<number> {
  const config = getOdooConfig();
  if (!config) {
    throw new Error("Odoo is not configured.");
  }

  const uid = await authenticate(config);
  const email = input.email.trim();
  const name = input.name.trim() || email;
  const phone = input.phone?.trim() || "";

  if (!email) {
    throw new Error("Partner email is required.");
  }

  const companyId = await resolveAccessibleCompanyId(config, uid);
  const existing = await executeKw<
    Array<{ id: number; name: string; company_id: PartnerCompanyRef }>
  >(
    config,
    uid,
    "res.partner",
    "search_read",
    [[["email", "=ilike", email]]],
    { fields: ["id", "name", "company_id"], limit: 20, order: "id asc" },
  );

  const partnerId = pickPartnerForTicket(existing, companyId, name);
  if (partnerId) {
    if (phone) {
      try {
        await executeKw<boolean>(config, uid, "res.partner", "write", [[partnerId], { phone }]);
      } catch (error) {
        // Partners linked to portal/internal users can reject writes without Access Rights.
        console.error("Odoo partner update skipped:", error);
      }
    }
    return partnerId;
  }

  const values: Record<string, unknown> = {
    name,
    email,
    type: "contact",
  };
  if (phone) values.phone = phone;
  if (companyId) values.company_id = companyId;

  return executeKw<number>(
    config,
    uid,
    "res.partner",
    "create",
    [values],
    await companyKwargs(config, uid, companyId),
  );
}

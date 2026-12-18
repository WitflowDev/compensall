const DELAYS_URL = "https://prod.api.market/api/v1/aedbx/aerodatabox/airports/delays";

type DelayRow = {
  airportIcao?: string;
  departuresDelayInformation?: {
    numCancelled?: number;
  };
};

/** Departures cancelled at European airports in AeroDataBox's current delay window. */
export async function europeDepartureCancellations(): Promise<number | null> {
  const key = process.env.AERODATABOX_API_KEY?.trim();
  if (!key) {
    return null;
  }

  const response = await fetch(DELAYS_URL, {
    headers: {
      Accept: "application/json",
      "x-api-market-key": key,
    },
    next: { revalidate: 1800 },
  });
  if (!response.ok) {
    console.error("[europe-cancellations] AeroDataBox failed:", response.status);
    return null;
  }

  const rows = (await response.json()) as unknown;
  if (!Array.isArray(rows)) {
    return null;
  }

  let cancelled = 0;
  for (const row of rows as DelayRow[]) {
    const icao = row.airportIcao ?? "";
    if (!/^[EL]/.test(icao)) {
      continue;
    }
    const count = row.departuresDelayInformation?.numCancelled;
    if (typeof count === "number" && Number.isFinite(count) && count > 0) {
      cancelled += count;
    }
  }

  return cancelled;
}

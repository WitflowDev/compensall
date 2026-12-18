import { europeDepartureCancellations } from "@/lib/europe-cancellations";

export async function GET() {
  const cancelled = await europeDepartureCancellations();
  if (cancelled === null) {
    return Response.json({ error: "Unavailable." }, { status: 503 });
  }

  return Response.json(
    { cancelled },
    { headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=600" } },
  );
}

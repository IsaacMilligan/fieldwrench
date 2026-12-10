import { NextRequest, NextResponse } from "next/server";
import { submitInvoiceResponse } from "@/lib/db/queries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public accept/decline. The share token is the only credential. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  let raw = "";
  try {
    const form = await req.formData();
    raw = String(form.get("response") ?? "");
  } catch {
    return NextResponse.json({ error: "Accept or decline." }, { status: 400 });
  }
  const result = await submitInvoiceResponse(token, raw);
  if (!result.ok && result.reason === "invalid") {
    return NextResponse.json({ error: "Accept or decline." }, { status: 400 });
  }
  if (!result.ok && result.reason === "missing") {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  if (!result.ok && result.reason === "paid") {
    return NextResponse.json({ error: "Paid." }, { status: 409 });
  }
  const url = new URL(`/i/${encodeURIComponent(token)}`, req.nextUrl.origin);
  return NextResponse.redirect(url, 303);
}

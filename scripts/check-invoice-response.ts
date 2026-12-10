/**
 * Customer accept/decline on an invoice share link, against in-process PGlite.
 * Run: npx tsx scripts/check-invoice-response.ts
 *
 * Covers accept, decline, a rejected second submit, and reset then re-answer.
 * Stubs next/headers, next/cache, and next/navigation so the shop reset action
 * runs outside a Next request. Does not talk to production.
 */
import Module from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import postgres from "postgres";
import { SignJWT } from "jose";

const PORT = 54334;
const URL = `postgres://postgres:postgres@127.0.0.1:${PORT}/postgres`;

let failed = 0;
function check(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) {
    console.error(`FAIL ${name}: got ${g} want ${w}`);
    failed++;
  } else console.log(`ok   ${name}`);
}

const headersStub = {
  async cookies() {
    return {
      get(name: string) {
        if (name === "fw_session" && process.env.FW_CHECK_JWT) return { name, value: process.env.FW_CHECK_JWT };
        return undefined;
      },
      getAll() {
        return [] as { name: string; value: string }[];
      },
      set() {},
      delete() {},
    };
  },
  async headers() {
    return { get() { return null as string | null; } };
  },
};

const cacheStub = {
  revalidatePath() {},
  revalidateTag() {},
  updateTag() {},
};

const navStub = {
  redirect(url: string): never {
    const err = new Error("NEXT_REDIRECT") as Error & { digest?: string };
    err.digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
  permanentRedirect(url: string): never {
    return navStub.redirect(url);
  },
  notFound(): never {
    const err = new Error("NEXT_NOT_FOUND") as Error & { digest?: string };
    err.digest = "NEXT_HTTP_ERROR_FALLBACK;404";
    throw err;
  },
};

const origRequire = Module.prototype.require;
Module.prototype.require = function (this: NodeJS.Module, ...args: [string]) {
  const id = args[0];
  if (id === "next/headers" || id === "next/headers.js") return headersStub;
  if (id === "next/cache" || id === "next/cache.js") return cacheStub;
  if (id === "next/navigation" || id === "next/navigation.js") return navStub;
  return origRequire.apply(this, args);
} as typeof Module.prototype.require;

(async () => {
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, port: PORT, host: "127.0.0.1" });
  await server.start();
  process.env.DATABASE_URL = URL;
  process.env.SESSION_SECRET = "invoice-response-check-secret-not-used-in-prod";
  const sign = (email: string, isDemo: boolean) =>
    new SignJWT({ email, shopId: isDemo ? "demo" : "live", isDemo })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(email)
      .setIssuedAt()
      .setExpirationTime("30d")
      .sign(new TextEncoder().encode(process.env.SESSION_SECRET));
  const liveJwt = await sign("owner@fieldwrench.test", false);
  const demoJwt = await sign("wrench@fieldwrench.local", true);
  process.env.FW_CHECK_JWT = liveJwt;
  (globalThis as unknown as { fwSql: unknown }).fwSql = postgres(URL, {
    ssl: false,
    max: 1,
    prepare: false,
    fetch_types: false,
    onnotice: () => {},
  });

  const { db, getInvoiceByToken, listJobs, submitInvoiceResponse } = await import("../lib/db/queries");
  const { resetInvoiceResponseAction } = await import("../lib/actions");

  try {
    const sql = await db();
    const cols = await sql<{ column_name: string; data_type: string; is_nullable: string }[]>`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'invoices'
        AND column_name IN ('customer_response', 'customer_response_at')
      ORDER BY column_name
    `;
    check("response columns are nullable", cols, [
      { column_name: "customer_response", data_type: "text", is_nullable: "YES" },
      { column_name: "customer_response_at", data_type: "timestamp with time zone", is_nullable: "YES" },
    ]);

    const answer = async (token: string) => {
      const [r] = await sql<{ customer_response: string | null; customer_response_at: string | null }[]>`
        SELECT customer_response, customer_response_at::text AS customer_response_at
        FROM invoices WHERE token = ${token}
      `;
      return {
        customer_response: r?.customer_response ?? null,
        customer_response_at: r?.customer_response_at ?? null,
      };
    };

    const cust = crypto.randomUUID();
    const job = crypto.randomUUID();
    const inv = crypto.randomUUID();
    const token = crypto.randomUUID().replace(/-/g, "");
    await sql`INSERT INTO customers (id, name, phone, email, address, shop_id) VALUES (
      ${cust}, ${"Devon Ruiz"}, ${"801-555-0198"}, ${"devon.ruiz@example.com"}, ${"1887 Harvest Field Rd"}, ${"live"}
    )`;
    await sql`INSERT INTO jobs (id, customer_id, status, address, complaint, shop_id, customer_name) VALUES (
      ${job}, ${cust}, ${"completed"}, ${"1887 Harvest Field Rd"}, ${"Cabin filter"}, ${"live"}, ${"Devon Ruiz"}
    )`;
    await sql`INSERT INTO invoices (id, job_id, token, status) VALUES (${inv}, ${job}, ${token}, ${"unpaid"})`;

    check("new invoice answer is empty", await answer(token), {
      customer_response: null,
      customer_response_at: null,
    });
    check(
      "only accept or decline",
      await submitInvoiceResponse(token, "accepted"),
      { ok: false, reason: "invalid" },
    );
    check("invalid value is not stored", await answer(token), {
      customer_response: null,
      customer_response_at: null,
    });
    check(
      "unknown token",
      await submitInvoiceResponse("not-a-real-token", "accept"),
      { ok: false, reason: "missing" },
    );

    const accepted = await submitInvoiceResponse(token, " accept ");
    check("accept stores accept", accepted.ok ? accepted.response : null, "accept");
    const acceptedRow = await answer(token);
    check("accept stores a timestamp", Boolean(acceptedRow.customer_response_at), true);
    check("accept result has no customer name", JSON.stringify(accepted).includes("Devon"), false);
    if (accepted.ok) check("accept result fields", Object.keys(accepted).sort(), ["at", "ok", "response"]);

    const second = await submitInvoiceResponse(token, "decline");
    check("second submit is rejected", second, { ok: false, reason: "locked" });
    check("second submit leaves the first answer", await answer(token), acceptedRow);
    const third = await submitInvoiceResponse(token, "accept");
    check("repeat accept is rejected", third, { ok: false, reason: "locked" });
    check("repeat accept leaves the timestamp", await answer(token), acceptedRow);

    const reset = new FormData();
    reset.set("job_id", job);
    await resetInvoiceResponseAction(reset);
    check("reset clears the answer", await answer(token), {
      customer_response: null,
      customer_response_at: null,
    });
    await new Promise((r) => setTimeout(r, 30));
    const again = await submitInvoiceResponse(token, "decline");
    check("decline after reset", again.ok ? again.response : null, "decline");
    const declinedRow = await answer(token);
    check("decline stores decline", declinedRow.customer_response, "decline");
    check("decline stores a new timestamp", Boolean(declinedRow.customer_response_at) && declinedRow.customer_response_at !== acceptedRow.customer_response_at, true);
    const afterDecline = await submitInvoiceResponse(token, "accept");
    check("second submit after decline is rejected", afterDecline, { ok: false, reason: "locked" });
    check("decline timestamp stays", await answer(token), declinedRow);

    const demoJob = crypto.randomUUID();
    const demoToken = crypto.randomUUID().replace(/-/g, "");
    await sql`INSERT INTO jobs (id, status, shop_id, customer_name) VALUES (
      ${demoJob}, ${"scheduled"}, ${"demo"}, ${"Mara Ellison"}
    )`;
    await sql`INSERT INTO invoices (id, job_id, token, status, customer_response, customer_response_at) VALUES (
      ${crypto.randomUUID()}, ${demoJob}, ${demoToken}, ${"unpaid"}, ${"accept"}, NOW()
    )`;
    const liveReset = new FormData();
    liveReset.set("job_id", demoJob);
    await resetInvoiceResponseAction(liveReset);
    check("reset from another shop is ignored", (await answer(demoToken)).customer_response, "accept");
    const pub = await getInvoiceByToken(demoToken);
    check("share link loads the job for its own shop", pub?.bundle?.job.id, demoJob);
    check("share link shows the saved answer", pub?.invoice.customer_response, "accept");

    process.env.FW_CHECK_JWT = demoJwt;
    const demoReset = new FormData();
    demoReset.set("job_id", demoJob);
    await resetInvoiceResponseAction(demoReset);
    check("demo shop reset clears", (await answer(demoToken)).customer_response, null);
    const demoAgain = await submitInvoiceResponse(demoToken, "decline");
    check("demo can answer again", demoAgain.ok ? demoAgain.response : null, "decline");
    check("demo re-answer is decline", (await answer(demoToken)).customer_response, "decline");

    const paidJob = crypto.randomUUID();
    const paidToken = crypto.randomUUID().replace(/-/g, "");
    const openJob = crypto.randomUUID();
    const openToken = crypto.randomUUID().replace(/-/g, "");
    const bareJob = crypto.randomUUID();
    await sql`INSERT INTO jobs (id, customer_id, status, shop_id, customer_name) VALUES
      (${paidJob}, ${cust}, ${"completed"}, ${"live"}, ${"Devon Ruiz"}),
      (${openJob}, ${cust}, ${"scheduled"}, ${"live"}, ${"Priya Nandakumar"}),
      (${bareJob}, ${cust}, ${"scheduled"}, ${"live"}, ${"Mara Ellison"})
    `;
    await sql`INSERT INTO invoices (id, job_id, token, status) VALUES
      (${crypto.randomUUID()}, ${paidJob}, ${paidToken}, ${"paid"}),
      (${crypto.randomUUID()}, ${openJob}, ${openToken}, ${"unpaid"})
    `;
    const paidTry = await submitInvoiceResponse(paidToken, "accept");
    check("paid invoice rejects a response", paidTry, { ok: false, reason: "paid" });
    check("paid reject stores nothing", await answer(paidToken), {
      customer_response: null,
      customer_response_at: null,
    });
    await sql`UPDATE invoices SET customer_response = ${"accept"}, customer_response_at = NOW() WHERE token = ${paidToken}`;
    const paidKept = await answer(paidToken);
    const paidOverwrite = await submitInvoiceResponse(paidToken, "decline");
    check("paid invoice with an answer still rejects", paidOverwrite, { ok: false, reason: "paid" });
    check("paid answer is unchanged", await answer(paidToken), paidKept);

    process.env.FW_CHECK_JWT = liveJwt;
    const paidReset = new FormData();
    paidReset.set("job_id", paidJob);
    await resetInvoiceResponseAction(paidReset);
    check("reset on a paid invoice is rejected", await answer(paidToken), paidKept);
    const listed = await listJobs();
    const byId = (id: string) => listed.find((row) => String(row.id) === id) as { customer_response?: string | null } | undefined;
    check("jobs list badge matches a decline", byId(job)?.customer_response ?? null, "decline");
    check("jobs list badge matches an accept", byId(paidJob)?.customer_response ?? null, "accept");
    check("jobs list has no badge before an answer", byId(openJob)?.customer_response ?? null, null);
    check("jobs list has no badge without an invoice", byId(bareJob)?.customer_response ?? null, null);
  } catch (e) {
    console.error("FAIL threw:", e instanceof Error ? e.stack || e.message : e);
    failed++;
  }

  await (globalThis as unknown as { fwSql: { end: (opts?: { timeout?: number }) => Promise<void> } }).fwSql.end({ timeout: 1 });
  await server.stop();
  await pg.close();
  if (failed) {
    console.error(`${failed} failed`);
    process.exit(1);
  }
  console.log("invoice response ok");
  process.exit(0);
})();

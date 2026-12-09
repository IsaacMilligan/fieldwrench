/**
 * Invoice mark-paid / mark-unpaid, and loading a job whose invoice still has
 * square_* values, against in-process PGlite. Run: npx tsx scripts/check-invoice-paid.ts
 *
 * Stubs next/headers, next/cache, and next/navigation (tsx loads them via require)
 * so the real server actions run outside a Next request. Does not talk to production.
 */
import Module from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import postgres from "postgres";
import { SignJWT } from "jose";

const PORT = 54332;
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

type Snap = {
  square_invoice_id: string;
  square_order_id: string;
  square_public_url: string;
  square_status: string;
  square_kind: string;
  square_version: number;
  square_error: string;
  status: string;
  paid_method: string | null;
};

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
Module.prototype.require = function (this: NodeJS.Module, id: string) {
  if (id === "next/headers" || id === "next/headers.js") return headersStub;
  if (id === "next/cache" || id === "next/cache.js") return cacheStub;
  if (id === "next/navigation" || id === "next/navigation.js") return navStub;
  return origRequire.apply(this, arguments as unknown as [string]);
} as typeof Module.prototype.require;

(async () => {
  const pg = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pg, port: PORT, host: "127.0.0.1" });
  await server.start();
  process.env.DATABASE_URL = URL;
  process.env.SESSION_SECRET = "invoice-check-secret-not-used-in-prod";
  const jwt = await new SignJWT({ email: "owner@fieldwrench.test", shopId: "live", isDemo: false })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("owner@fieldwrench.test")
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(new TextEncoder().encode(process.env.SESSION_SECRET));
  process.env.FW_CHECK_JWT = jwt;
  (globalThis as unknown as { fwSql: unknown }).fwSql = postgres(URL, {
    ssl: false,
    max: 1,
    prepare: false,
    fetch_types: false,
    onnotice: () => {},
  });

  const { db, ensureInvoice, getJobBundle, getInvoiceByToken, getSettings } = await import("../lib/db/queries");
  const { markInvoicePaidAction, markInvoiceUnpaidAction, saveSettingsAction } = await import("../lib/actions");
  const { PAY_METHODS, payMethodLabel } = await import("../lib/status");

  const kept = {
    square_invoice_id: "sq-inv-kept",
    square_order_id: "sq-ord-kept",
    square_public_url: "https://example.test/pay/kept",
    square_status: "paid",
    square_kind: "invoice",
    square_version: 4,
    square_error: "",
  };

  try {
    check("square is not a mark-paid choice", (PAY_METHODS as readonly string[]).includes("square"), false);
    check("stored square paid_method still labels", payMethodLabel("square"), "Square");
    check("venmo label", payMethodLabel("venmo"), "Venmo");

    const sql = await db();
    const cols = await sql<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name LIKE 'square%'
      ORDER BY table_name, column_name
    `;
    check(
      "square columns still exist",
      cols.map((c) => `${c.table_name}.${c.column_name}`),
      [
        "invoices.square_error",
        "invoices.square_invoice_id",
        "invoices.square_kind",
        "invoices.square_order_id",
        "invoices.square_public_url",
        "invoices.square_status",
        "invoices.square_version",
        "settings.square_note",
      ],
    );

    const cust = crypto.randomUUID();
    const job = crypto.randomUUID();
    const inv = crypto.randomUUID();
    const token = crypto.randomUUID().replace(/-/g, "");
    await sql`INSERT INTO customers (id, name, phone, email, address, shop_id) VALUES (
      ${cust}, ${"Ada Lovelace"}, ${"801-555-0100"}, ${"ada@example.com"}, ${"1 Main"}, ${"live"}
    )`;
    await sql`INSERT INTO jobs (id, customer_id, status, address, complaint, shop_id, customer_name) VALUES (
      ${job}, ${cust}, ${"completed"}, ${"1 Main"}, ${"Brakes"}, ${"live"}, ${"Ada Lovelace"}
    )`;
    await sql`INSERT INTO invoices (
      id, job_id, token, status, paid_method, paid_at,
      square_invoice_id, square_order_id, square_public_url, square_status, square_kind, square_version, square_error
    ) VALUES (
      ${inv}, ${job}, ${token}, ${"paid"}, ${"square"}, NOW(),
      ${kept.square_invoice_id}, ${kept.square_order_id}, ${kept.square_public_url},
      ${kept.square_status}, ${kept.square_kind}, ${kept.square_version}, ${kept.square_error}
    )`;

    const snap = async (jobId: string): Promise<Snap> => {
      const [r] = await sql<Snap[]>`
        SELECT square_invoice_id, square_order_id, square_public_url, square_status, square_kind,
          square_version, square_error, status, paid_method
        FROM invoices WHERE job_id = ${jobId}
      `;
      return { ...r!, square_version: Number(r!.square_version), paid_method: r!.paid_method ?? null };
    };
    const squareOf = (s: Snap) => ({
      square_invoice_id: s.square_invoice_id,
      square_order_id: s.square_order_id,
      square_public_url: s.square_public_url,
      square_status: s.square_status,
      square_kind: s.square_kind,
      square_version: s.square_version,
      square_error: s.square_error,
    });

    const bundle = await getJobBundle(job);
    check("job with square invoice loads", bundle?.job.id, job);
    check("customer on that job loads", bundle?.customer.name, "Ada Lovelace");
    check("invoice status loads", bundle?.invoice?.status, "paid");
    check("invoice token loads", bundle?.invoice?.token, token);
    const pub = await getInvoiceByToken(token);
    check("public invoice loads job", pub?.bundle?.job.id, job);
    check("settings load beside invoice", typeof pub?.settings.shop_name, "string");
    check("ensureInvoice returns existing row", (await ensureInvoice(job)).id, inv);
    check("square values still stored", squareOf(await snap(job)), kept);

    const clear = new FormData();
    clear.set("job_id", job);
    await markInvoiceUnpaidAction(clear);
    let row = await snap(job);
    check("mark unpaid clears pay fields", { status: row.status, paid_method: row.paid_method }, { status: "unpaid", paid_method: null });
    check("mark unpaid leaves square columns", squareOf(row), kept);
    check("job still loads after unpaid", (await getJobBundle(job))?.invoice?.status, "unpaid");

    const pay = new FormData();
    pay.set("job_id", job);
    pay.set("method", "venmo");
    await markInvoicePaidAction(pay);
    row = await snap(job);
    check("mark paid venmo", { status: row.status, paid_method: row.paid_method }, { status: "paid", paid_method: "venmo" });
    check("mark paid leaves square columns", squareOf(row), kept);
    check("job still loads after paid", (await getJobBundle(job))?.invoice?.paid_method, "venmo");

    pay.set("method", "square");
    await markInvoicePaidAction(pay);
    row = await snap(job);
    check("unknown method is ignored", row.paid_method, "venmo");
    check("ignored method leaves square columns", squareOf(row), kept);

    const job2 = crypto.randomUUID();
    await sql`INSERT INTO jobs (id, customer_id, status, shop_id, customer_name) VALUES (
      ${job2}, ${cust}, ${"scheduled"}, ${"live"}, ${"Ada Lovelace"}
    )`;
    const created = await ensureInvoice(job2);
    check("ensureInvoice creates unpaid row", created.status, "unpaid");
    const fresh = await snap(job2);
    check("new invoice gets square column defaults", squareOf(fresh), {
      square_invoice_id: "",
      square_order_id: "",
      square_public_url: "",
      square_status: "",
      square_kind: "",
      square_version: 0,
      square_error: "",
    });
    check("new invoice loads on the job", (await getJobBundle(job2))?.invoice?.id, created.id);
    const pay2 = new FormData();
    pay2.set("job_id", job2);
    pay2.set("method", "cash");
    await markInvoicePaidAction(pay2);
    await markInvoiceUnpaidAction(pay2);
    const again = await snap(job2);
    check("new invoice mark paid then unpaid", { status: again.status, paid_method: again.paid_method }, { status: "unpaid", paid_method: null });

    await sql`UPDATE settings SET square_note = ${"keep-me"} WHERE shop_id = ${"live"}`;
    const before = await getSettings();
    check("settings load without square note field", "square_note" in before, false);
    const save = new FormData();
    save.set("shop_name", "Check Shop");
    save.set("labor_rate", "90");
    save.set("mileage_rate", "76");
    save.set("home_base", "1 Main St");
    save.set("home_lat", "40.1");
    save.set("home_lng", "-111.9");
    try {
      await saveSettingsAction(save);
      check("save settings redirects", false, true);
    } catch (e) {
      const digest = e && typeof e === "object" && "digest" in e ? String((e as { digest?: string }).digest) : "";
      check("save settings redirects", digest.includes("NEXT_REDIRECT"), true);
    }
    const [note] = await sql<{ square_note: string; shop_name: string }[]>`
      SELECT square_note, shop_name FROM settings WHERE shop_id = ${"live"}
    `;
    check("save settings keeps square_note", note?.square_note, "keep-me");
    check("save settings still writes shop name", note?.shop_name, "Check Shop");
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
  console.log("invoice mark paid ok");
  process.exit(0);
})();

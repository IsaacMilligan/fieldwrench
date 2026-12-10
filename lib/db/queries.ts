import { ensureReady, getSql, resetSql } from "./index";
import {
  laborLineCents,
  partCostCents,
  partCustomerCents,
} from "../profit";
import { denverDateISO } from "../format";
import { cleanDrainTqNote, cleanViscosityTemp, reconcileViscosityAlternates, type ViscosityAlt, oilBaseModel, oilYmmeKey, pickVerifiedOilRow, positiveNum, type OilSpecValues } from "../oil-specs";
import { computeInvoice, type DiscountInput, type InvoiceMath } from "../invoice";
import type { JobStatus, PayMethod } from "../status";
import { bookingShopId, readSession } from "../auth";
import { DEFAULT_CATALOG, lineLooksLikeLabor, mapCatalogRow, type CatalogItem } from "../catalog";
import {
  DEFAULT_JOB_TEMPLATES,
  TEMPLATE_CATALOG_EXTRAS,
  templateKind,
  templateServiceType,
  type JobTemplate,
  type JobTemplateLine,
} from "../job-templates";
import { seedBookableServices, type BookableService } from "../bookable-services";
import {
  DEFAULT_BUFFER_MIN,
  DEFAULT_HOME_BASE,
  DEFAULT_HOURS,
  DEFAULT_RADIUS_MI,
  DEFAULT_SLOT_STEP,
  parseHours,
  parseServiceDurations,
  clampSlotStep,
  type DayHours,
} from "../schedule";
import { DEFAULT_SERVICE_MINUTES, type ServiceId } from "../services";

export async function db() {
  await ensureReady();
  try {
    const sql = getSql();
    await sql`select 1 as n`;
    return sql;
  } catch (e) {
    if (!isConnErr(e)) throw e;
    await resetSql();
    await ensureReady();
    return getSql();
  }
}

function isConnErr(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  return /connection closed|ECONNRESET|timeout|terminat/i.test(msg);
}

export type Customer = {
  id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
};

export type Vehicle = {
  id: string;
  customer_id: string;
  year: number | null;
  make: string;
  model: string;
  plate: string;
  vin: string;
  mileage: number | null;
  engine: string;
  history_notes: string;
  oil_qt: number | null;
  oil_viscosity: string;
  oil_qt_without: number | null;
  oil_viscosity_alt: string;
  oil_saved: boolean;
  oil_drain_tq: number | null;
  oil_socket: string;
  trim: string;
  body: string;
  drive: string;
};

export type Job = {
  id: string;
  customer_id: string | null;
  vehicle_id: string | null;
  customer_name?: string;
  vehicle_year?: number | null;
  vehicle_make?: string;
  vehicle_model?: string;
  status: JobStatus;
  scheduled_at: string | null;
  address: string;
  complaint: string;
  diagnosis: string;
  work_performed: string;
};

export type LaborLine = {
  id: string;
  job_id: string;
  description: string;
  hours: number;
  rate_cents: number;
  is_flat: boolean;
  flat_cents: number;
};

export type PartLine = {
  id: string;
  job_id: string;
  description: string;
  qty: number;
  cost_cents: number;
  price_cents: number;
};

export type InvoiceResponse = "accept" | "decline";

export type Invoice = {
  id: string;
  job_id: string;
  token: string;
  status: "paid" | "unpaid";
  paid_method: PayMethod | null;
  paid_at: string | null;
  /** Customer answer on the public share link. Null until they accept or decline. */
  customer_response: InvoiceResponse | null;
  customer_response_at: string | null;
  created_at?: string;
};

export function parseInvoiceResponse(raw: unknown): InvoiceResponse | null {
  const v = String(raw ?? "").trim();
  return v === "accept" || v === "decline" ? v : null;
}

export type Settings = {
  shop_name: string;
  labor_rate_cents: number;
  mileage_rate_cents: number;
  lead_hours: number;
  theme: "light" | "dark";
  parts_tax_rate: number;
  oil_jug_qt: number;
  oil_jug_cents: number;
  home_base: string;
  home_lat: number | null;
  home_lng: number | null;
  service_radius_mi: number;
  job_buffer_min: number;
  hours: DayHours[];
  service_durations: Record<ServiceId, number>;
  slot_step_min: number;
};

export type DiscountPreset = {
  id: string;
  name: string;
  kind: "percent" | "amount";
  pct: number;
  amount_cents: number;
};

export type JobDiscount = DiscountPreset & { job_id: string };

function mapLabor(r: Record<string, unknown>): LaborLine {
  return {
    id: String(r.id),
    job_id: String(r.job_id),
    description: String(r.description),
    hours: Number(r.hours),
    rate_cents: Number(r.rate_cents),
    is_flat: Boolean(Number(r.is_flat)),
    flat_cents: Number(r.flat_cents),
  };
}

function mapPart(r: Record<string, unknown>): PartLine {
  return {
    id: String(r.id),
    job_id: String(r.job_id),
    description: String(r.description),
    qty: Number(r.qty),
    cost_cents: Number(r.cost_cents),
    price_cents: Number(r.price_cents),
  };
}

export function profitFor(lines: {
  labor: LaborLine[];
  parts: PartLine[];
  receiptCents: number;
  discounts?: DiscountInput[];
  partsTaxRate?: number;
}): InvoiceMath {
  const laborCents = lines.labor.reduce((s, l) => s + laborLineCents({
    isFlat: l.is_flat,
    flatCents: l.flat_cents,
    hours: l.hours,
    rateCents: l.rate_cents,
  }), 0);
  const partsCustomerCents = lines.parts.reduce((s, p) => s + partCustomerCents(p), 0);
  const partsCostCents = lines.parts.reduce((s, p) => s + partCostCents({
    qty: p.qty,
    costCents: p.cost_cents,
  }), 0);
  return computeInvoice({
    laborCents,
    partsCustomerCents,
    partsCostCents,
    receiptCents: lines.receiptCents,
    discounts: lines.discounts,
    partsTaxRate: lines.partsTaxRate,
  });
}

function mapDiscount(r: Record<string, unknown>): DiscountPreset {
  return {
    id: String(r.id),
    name: String(r.name),
    kind: r.kind === "amount" ? "amount" : "percent",
    pct: Number(r.pct) || 0,
    amount_cents: Number(r.amount_cents) || 0,
  };
}

export function discountToInput(d: { kind: string; pct: number; amount_cents: number; name: string; id?: string }): DiscountInput {
  return {
    id: d.id,
    name: d.name,
    kind: d.kind === "amount" ? "amount" : "percent",
    value: d.kind === "amount" ? Number(d.amount_cents) || 0 : Number(d.pct) || 0,
  };
}

async function invoiceTotalsByJob(): Promise<Record<string, number>> {
  const sql = await db();
  const rows = await sql<{ job_id: string; labor: number; parts: number }[]>`
    SELECT j.id AS job_id,
      COALESCE((
        SELECT SUM(CASE WHEN l.is_flat = 1 THEN l.flat_cents ELSE ROUND(l.hours * l.rate_cents) END)
        FROM labor_lines l WHERE l.job_id = j.id
      ), 0) AS labor,
      COALESCE((SELECT SUM(p.qty * GREATEST(COALESCE(p.price_cents, 0), COALESCE(p.cost_cents, 0))) FROM part_lines p WHERE p.job_id = j.id), 0) AS parts
    FROM jobs j
  `;
  const discRows = await sql`SELECT * FROM job_discounts`;
  const byJob = new Map<string, DiscountInput[]>();
  for (const r of discRows) {
    const d = mapDiscount(r as Record<string, unknown>);
    const jid = String((r as { job_id?: string }).job_id ?? "");
    const list = byJob.get(jid) ?? [];
    list.push(discountToInput(d));
    byJob.set(jid, list);
  }
  const tax = Number((await getSettings().catch(() => ({ parts_tax_rate: 0 }))).parts_tax_rate) || 0;
  const out: Record<string, number> = {};
  for (const r of rows) {
    out[String(r.job_id)] = computeInvoice({
      laborCents: Number(r.labor),
      partsCustomerCents: Number(r.parts),
      partsCostCents: 0,
      receiptCents: 0,
      discounts: byJob.get(String(r.job_id)) ?? [],
      partsTaxRate: tax,
    }).invoicedTotal;
  }
  return out;
}

async function shopId(): Promise<string> {
  const s = await readSession();
  if (s?.shopId) return s.shopId;
  return bookingShopId();
}

export async function getSettings(shopOverride?: string): Promise<Settings> {
  const sql = await db();
  const sid = shopOverride || (await shopId().catch(() => bookingShopId()));
  const [s] = await sql<
    (Settings & {
      parts_tax_rate?: number;
      hours_json?: string;
      service_durations_json?: string;
      slot_step_min?: number;
    })[]
  >`
    SELECT shop_name, labor_rate_cents, mileage_rate_cents, lead_hours, theme, parts_tax_rate, oil_jug_qt, oil_jug_cents,
      home_base, home_lat, home_lng, service_radius_mi, job_buffer_min, hours_json, service_durations_json, slot_step_min
    FROM settings WHERE shop_id = ${sid} LIMIT 1
  `;
  const theme = s?.theme === "dark" ? "dark" : "light";
  const tax = Number(s?.parts_tax_rate ?? 0) || 0;
  const oilJugQt = Number(s?.oil_jug_qt ?? 5) || 5;
  const oilJugCents = Math.round(Number(s?.oil_jug_cents ?? 0) || 0);
  const fallback: Settings = {
    shop_name: "FieldWrench",
    labor_rate_cents: 12500,
    mileage_rate_cents: 76,
    lead_hours: 24,
    theme: "light",
    parts_tax_rate: 0,
    oil_jug_qt: 5,
    oil_jug_cents: 0,
    home_base: DEFAULT_HOME_BASE,
    home_lat: null,
    home_lng: null,
    service_radius_mi: DEFAULT_RADIUS_MI,
    job_buffer_min: DEFAULT_BUFFER_MIN,
    hours: DEFAULT_HOURS,
    service_durations: { ...DEFAULT_SERVICE_MINUTES },
    slot_step_min: DEFAULT_SLOT_STEP,
  };
  if (!s) return fallback;
  const lat = s.home_lat == null ? null : Number(s.home_lat);
  const lng = s.home_lng == null ? null : Number(s.home_lng);
  return {
    ...s,
    theme,
    parts_tax_rate: tax,
    oil_jug_qt: oilJugQt,
    oil_jug_cents: oilJugCents,
    home_base: String(s.home_base || DEFAULT_HOME_BASE),
    home_lat: lat != null && Number.isFinite(lat) ? lat : null,
    home_lng: lng != null && Number.isFinite(lng) ? lng : null,
    service_radius_mi: Number(s.service_radius_mi) > 0 ? Number(s.service_radius_mi) : DEFAULT_RADIUS_MI,
    job_buffer_min: Math.max(0, Math.round(Number(s.job_buffer_min ?? DEFAULT_BUFFER_MIN) || DEFAULT_BUFFER_MIN)),
    hours: parseHours(s.hours_json),
    service_durations: parseServiceDurations(s.service_durations_json),
    slot_step_min: clampSlotStep(s.slot_step_min),
  };
}

export async function listDayLoads(fromISO: string): Promise<Map<string, number>> {
  const sql = await db();
  const sid = await shopId().catch(() => bookingShopId());
  const rows = await sql<{ day: string; n: number }[]>`
    SELECT day, SUM(n)::int AS n FROM (
      SELECT to_char(j.scheduled_at AT TIME ZONE 'America/Denver', 'YYYY-MM-DD') AS day, 1 AS n
      FROM jobs j
      WHERE j.shop_id = ${sid}
        AND j.status <> 'cancelled'
        AND j.scheduled_at IS NOT NULL
        AND to_char(j.scheduled_at AT TIME ZONE 'America/Denver', 'YYYY-MM-DD') >= ${fromISO}
      UNION ALL
      SELECT to_char(b.preferred_date, 'YYYY-MM-DD') AS day, 1 AS n
      FROM bookings b
      WHERE b.shop_id = ${sid}
        AND b.status = 'pending'
        AND b.preferred_date IS NOT NULL
        AND b.preferred_date >= ${fromISO}::date
    ) x
    GROUP BY day
  `;
  const m = new Map<string, number>();
  for (const r of rows) m.set(String(r.day), Number(r.n) || 0);
  return m;
}

export async function listDiscountPresets() {
  const sql = await db();
  const sid = await shopId();
  const rows = await sql`SELECT * FROM discount_presets WHERE shop_id = ${sid} ORDER BY name`;
  return rows.map((r) => mapDiscount(r as Record<string, unknown>));
}

export async function listCatalogItems(shopOverride?: string): Promise<CatalogItem[]> {
  const sql = await db();
  const sid = shopOverride || (await shopId());
  const [n] = await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM catalog_items WHERE shop_id = ${sid}`;
  if (!n?.n) {
    for (const item of DEFAULT_CATALOG) {
      await sql`INSERT INTO catalog_items (id, shop_id, name, category, cost_cents, price_cents, jug_qt, jug_cents, tag)
        VALUES (${crypto.randomUUID()}, ${sid}, ${item.name}, ${item.category}, 0, 0, 5, 0, ${item.tag})`;
    }
  }
  await migrateShopJugIntoCatalog(sid);
  const rows = await sql`SELECT * FROM catalog_items WHERE shop_id = ${sid} ORDER BY name`;
  return rows.map((r) => mapCatalogRow(r as Record<string, unknown>));
}

async function migrateShopJugIntoCatalog(sid: string) {
  const sql = await db();
  const oils = await sql<{ id: string; jug_cents: number }[]>`
    SELECT id, jug_cents FROM catalog_items WHERE shop_id = ${sid} AND (tag = 'oil' OR category = 'Oil')
  `;
  if (oils.some((o) => Number(o.jug_cents) > 0)) return;
  const [s] = await sql<{ oil_jug_qt: number; oil_jug_cents: number }[]>`
    SELECT oil_jug_qt, oil_jug_cents FROM settings WHERE shop_id = ${sid} LIMIT 1
  `;
  const jugCents = Math.round(Number(s?.oil_jug_cents) || 0);
  if (!jugCents) return;
  const jugQt = Number(s?.oil_jug_qt) || 5;
  if (oils[0]) {
    await sql`UPDATE catalog_items SET jug_cents = ${jugCents}, jug_qt = ${jugQt},
      cost_cents = CASE WHEN cost_cents = 0 THEN ${jugCents} ELSE cost_cents END
      WHERE id = ${oils[0].id} AND shop_id = ${sid} AND jug_cents = 0`;
    return;
  }
  await sql`INSERT INTO catalog_items (id, shop_id, name, category, cost_cents, price_cents, jug_qt, jug_cents, tag)
    VALUES (${crypto.randomUUID()}, ${sid}, ${"Oil (5 qt jug)"}, ${"Oil"}, ${jugCents}, ${jugCents}, ${jugQt}, ${jugCents}, ${"oil"})`;
}

export async function getCatalogItem(id: string): Promise<CatalogItem | null> {
  const sql = await db();
  const sid = await shopId();
  const [row] = await sql`SELECT * FROM catalog_items WHERE id = ${id} AND shop_id = ${sid}`;
  return row ? mapCatalogRow(row as Record<string, unknown>) : null;
}

function mapTemplateLine(r: Record<string, unknown>): JobTemplateLine {
  const price = r.unit_price_cents;
  return {
    id: String(r.id),
    template_id: String(r.template_id),
    kind: templateKind(r.kind),
    catalog_item_id: r.catalog_item_id ? String(r.catalog_item_id) : null,
    catalog_match: String(r.catalog_match ?? ""),
    label: String(r.label ?? ""),
    qty: Number(r.qty) || 1,
    unit_price_cents: price == null ? null : Math.round(Number(price) || 0),
    sort_order: Number(r.sort_order) || 0,
    optional: Number(r.optional) === 1,
  };
}

export async function listJobTemplates(opts?: { includeArchived?: boolean }): Promise<JobTemplate[]> {
  try {
    const sql = await db();
    const sid = await shopId();
    await ensureJobTemplates(sid);
    const rows = opts?.includeArchived
      ? await sql`SELECT * FROM job_templates WHERE shop_id = ${sid} ORDER BY sort_order, name`
      : await sql`SELECT * FROM job_templates WHERE shop_id = ${sid} AND active = 1 ORDER BY sort_order, name`;
    const ids = rows.map((r) => String((r as { id: string }).id));
    const lineRows = ids.length
      ? await sql`SELECT * FROM job_template_lines WHERE template_id IN ${sql(ids)} ORDER BY sort_order`
      : [];
    const byT = new Map<string, JobTemplateLine[]>();
    for (const ln of lineRows) {
      const line = mapTemplateLine(ln as Record<string, unknown>);
      const arr = byT.get(line.template_id) ?? [];
      arr.push(line);
      byT.set(line.template_id, arr);
    }
    return rows.map((r) => {
      const row = r as Record<string, unknown>;
      const id = String(row.id);
      return {
        id,
        name: String(row.name ?? ""),
        slug: String(row.slug ?? ""),
        service_type: templateServiceType(row.service_type),
        default_labor_cents: Math.round(Number(row.default_labor_cents) || 0),
        price_range_label: String(row.price_range_label ?? ""),
        notes: String(row.notes ?? ""),
        sort_order: Number(row.sort_order) || 0,
        active: Number(row.active) === 1,
        lines: byT.get(id) ?? [],
      };
    });
  } catch (e) {
    console.error("listJobTemplates", e instanceof Error ? e.message : e);
    return [];
  }
}

export async function getJobTemplate(id: string): Promise<JobTemplate | null> {
  const all = await listJobTemplates({ includeArchived: true });
  return all.find((t) => t.id === id) ?? null;
}

async function ensureJobTemplates(sid: string) {
  const sql = await db();
  const [n] = await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM job_templates WHERE shop_id = ${sid}`;
  if (n?.n) return;
  const catalog = await sql<{ id: string; name: string }[]>`SELECT id, name FROM catalog_items WHERE shop_id = ${sid}`;
  const have = new Set(catalog.map((c) => c.name.toLowerCase()));
  for (const extra of TEMPLATE_CATALOG_EXTRAS) {
    if (have.has(extra.name.toLowerCase())) continue;
    await sql`INSERT INTO catalog_items (id, shop_id, name, category, cost_cents, price_cents, jug_qt, jug_cents, tag)
      VALUES (${crypto.randomUUID()}, ${sid}, ${extra.name}, ${extra.category}, 0, 0, 5, 0, ${extra.tag})`;
    have.add(extra.name.toLowerCase());
  }
  const fresh = await sql<{ id: string; name: string }[]>`SELECT id, name FROM catalog_items WHERE shop_id = ${sid}`;
  const byName = new Map(fresh.map((c) => [c.name.toLowerCase(), c.id]));
  for (const t of DEFAULT_JOB_TEMPLATES) {
    const tid = crypto.randomUUID();
    await sql`INSERT INTO job_templates (id, shop_id, name, slug, service_type, default_labor_cents, price_range_label, notes, sort_order, active)
      VALUES (${tid}, ${sid}, ${t.name}, ${t.slug}, ${t.service_type}, ${t.default_labor_cents}, ${t.price_range_label}, ${t.notes}, ${t.sort_order}, 1)`;
    let i = 0;
    for (const ln of t.lines) {
      const match = (ln.catalog_match || "").toLowerCase();
      const catId = match ? byName.get(match) ?? null : null;
      await sql`INSERT INTO job_template_lines (id, template_id, kind, catalog_item_id, catalog_match, label, qty, unit_price_cents, sort_order, optional)
        VALUES (${crypto.randomUUID()}, ${tid}, ${ln.kind}, ${catId}, ${ln.catalog_match || ""}, ${ln.label}, ${ln.qty ?? 1}, ${null}, ${i * 10}, ${ln.optional ? 1 : 0})`;
      i += 1;
    }
  }
}

export async function listBookableServices(opts?: { activeOnly?: boolean }): Promise<BookableService[]> {
  try {
    const sql = await db();
    const sid = await shopId().catch(() => bookingShopId());
    await ensureBookableServices(sid);
    const rows = opts?.activeOnly
      ? await sql<{ id: string; name: string; duration_min: number; blurb: string; sort_order: number; active: number }[]>`
          SELECT id, name, duration_min, blurb, sort_order, active FROM bookable_services
          WHERE shop_id = ${sid} AND active = 1 ORDER BY sort_order, name
        `
      : await sql<{ id: string; name: string; duration_min: number; blurb: string; sort_order: number; active: number }[]>`
          SELECT id, name, duration_min, blurb, sort_order, active FROM bookable_services
          WHERE shop_id = ${sid} ORDER BY sort_order, name
        `;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      duration_min: Math.max(15, Math.round(Number(r.duration_min) || 45)),
      blurb: String(r.blurb || ""),
      sort_order: Number(r.sort_order) || 0,
      active: Number(r.active) === 1,
    }));
  } catch (e) {
    console.error("listBookableServices", e instanceof Error ? e.message : e);
    return [];
  }
}

async function ensureBookableServices(sid: string) {
  const sql = await db();
  const [n] = await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM bookable_services WHERE shop_id = ${sid}`;
  if (n?.n) return;
  const [s] = await sql<{ service_durations_json?: string }[]>`
    SELECT service_durations_json FROM settings WHERE shop_id = ${sid} LIMIT 1
  `;
  const leftover = parseServiceDurations(s?.service_durations_json);
  for (const row of seedBookableServices()) {
    const minutes = leftover[row.id as keyof typeof leftover] || row.duration_min;
    await sql`INSERT INTO bookable_services (shop_id, id, name, duration_min, blurb, sort_order, active)
      VALUES (${sid}, ${row.id}, ${row.name}, ${minutes}, ${""}, ${row.sort_order}, 1)
      ON CONFLICT (shop_id, id) DO NOTHING`;
  }
}

export async function bookableServiceInUse(shopId: string, id: string): Promise<boolean> {
  const sql = await db();
  const needle = `%"${id}"%`;
  const [b] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM bookings WHERE shop_id = ${shopId} AND services LIKE ${needle}
  `;
  if ((b?.n ?? 0) > 0) return true;
  const [j] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM jobs WHERE shop_id = ${shopId} AND services LIKE ${needle}
  `;
  return (j?.n ?? 0) > 0;
}

export async function listJobDiscounts(jobId: string) {
  const sql = await db();
  const rows = await sql`SELECT * FROM job_discounts WHERE job_id = ${jobId} ORDER BY name`;
  return rows.map((r) => ({ ...mapDiscount(r as Record<string, unknown>), job_id: jobId }));
}

export async function getShopTheme(): Promise<"light" | "dark"> {
  try {
    const s = await getSettings();
    return s.theme === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export async function dashboardStats() {
  const sql = await db();
  const sid = await shopId();
  const today = denverDateISO();
  const jobsToday = await sql`
    SELECT j.*, COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name, COALESCE(v.year, j.vehicle_year) AS vehicle_year, COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make, COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model
    FROM jobs j
    LEFT JOIN customers c ON c.id = j.customer_id
    LEFT JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.shop_id = ${sid}
      AND ((j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
       OR (j.status IN ('in_progress','waiting_parts') AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date <= ${today}::date))
    ORDER BY j.scheduled_at ASC NULLS LAST
  `;
  const unpaid = await sql`
    SELECT i.*, j.id AS job_id, COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name, COALESCE(v.year, j.vehicle_year) AS vehicle_year, COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make, COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model
    FROM invoices i
    JOIN jobs j ON j.id = i.job_id
    LEFT JOIN customers c ON c.id = j.customer_id
    LEFT JOIN vehicles v ON v.id = j.vehicle_id
    WHERE i.status = 'unpaid' AND j.shop_id = ${sid}
    ORDER BY i.created_at DESC
  `;
  const year = today.slice(0, 4);
  const trips = await sql<{ miles: string }[]>`
    SELECT miles::text FROM mileage_trips WHERE shop_id = ${sid} AND date >= ${year + "-01-01"}::date
  `;
  const ytdMiles = trips.reduce((s, t) => s + Number(t.miles), 0);

  const weekStart = await sql<{ d: string }[]>`
    SELECT (${today}::date - EXTRACT(DOW FROM ${today}::date)::int)::text AS d
  `;
  const ws = weekStart[0]?.d ?? today;

  const [weekRow] = await sql<{ profit: number }[]>`
    SELECT COALESCE((
      SELECT SUM(
        CASE WHEN l.is_flat = 1 THEN l.flat_cents ELSE ROUND(l.hours * l.rate_cents) END
      ) FROM labor_lines l
      JOIN jobs j ON j.id = l.job_id
      WHERE (j.scheduled_at AT TIME ZONE 'America/Denver')::date BETWEEN ${ws}::date AND ${today}::date
    ), 0)
    + COALESCE((
      SELECT SUM(p.qty * GREATEST(COALESCE(p.price_cents, 0), COALESCE(p.cost_cents, 0))) FROM part_lines p
      JOIN jobs j ON j.id = p.job_id
      WHERE (j.scheduled_at AT TIME ZONE 'America/Denver')::date BETWEEN ${ws}::date AND ${today}::date
    ), 0)
    - COALESCE((
      SELECT SUM(p.qty * p.cost_cents) FROM part_lines p
      JOIN jobs j ON j.id = p.job_id
      WHERE (j.scheduled_at AT TIME ZONE 'America/Denver')::date BETWEEN ${ws}::date AND ${today}::date
    ), 0)
    - COALESCE((
      SELECT SUM(r.amount_cents) FROM receipts r
      JOIN jobs j ON j.id = r.job_id
      WHERE (j.scheduled_at AT TIME ZONE 'America/Denver')::date BETWEEN ${ws}::date AND ${today}::date
    ), 0)
    AS profit
  `;
  const weekProfit = Number(weekRow?.profit ?? 0);

  const totalByJob = await invoiceTotalsByJob();

  const unpaidWithTotals: Array<{
    id: string;
    job_id: string;
    customer_name: string;
    vehicle_year: number | null;
    make: string;
    model: string;
    total: number;
  }> = unpaid.map((row) => ({
    id: String(row.id),
    job_id: String(row.job_id),
    customer_name: String(row.customer_name),
    vehicle_year: (row.vehicle_year as number | null) ?? null,
    make: String(row.make),
    model: String(row.model),
    total: totalByJob[String(row.job_id)] ?? 0,
  }));

  return { jobsToday, unpaid: unpaidWithTotals, ytdMiles, weekProfit, today };
}

export type HomeNext =
  | {
      kind: "job";
      id: string;
      href: string;
      customer: string;
      vehicleYear: number | null;
      make: string;
      model: string;
      services: string;
      scheduledAt: string | null;
      status: string;
    }
  | {
      kind: "booking";
      id: string;
      href: string;
      customer: string;
      vehicleYear: number | null;
      make: string;
      model: string;
      services: string;
      scheduledAt: null;
      preferredDate: string | null;
      status: string;
    };

export async function homeDashboard() {
  const sql = await db();
  const sid = await shopId();
  const today = denverDateISO();

  const [counts] = await sql<{ jobs: number; bookings: number }[]>`
    SELECT
      (SELECT COUNT(*)::int FROM jobs j
        WHERE j.shop_id = ${sid}
          AND j.status NOT IN ('cancelled','completed')
          AND (
            j.status IN ('in_progress','waiting_parts')
            OR (
              j.scheduled_at IS NOT NULL
              AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
            )
          )) AS jobs,
      (SELECT COUNT(*)::int FROM bookings b
        WHERE b.shop_id = ${sid} AND b.status = 'pending' AND b.preferred_date = ${today}::date) AS bookings
  `;
  const todayCount = Number(counts?.jobs ?? 0) + Number(counts?.bookings ?? 0);

  const nextJobs = await sql<
    {
      id: string;
      status: string;
      scheduled_at: Date | string | null;
      services: string;
      customer_name: string;
      vehicle_year: number | null;
      make: string;
      model: string;
    }[]
  >`
    SELECT j.id, j.status, j.scheduled_at, j.services,
      COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name, COALESCE(v.year, j.vehicle_year) AS vehicle_year, COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make, COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model
    FROM jobs j
    LEFT JOIN customers c ON c.id = j.customer_id
    LEFT JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.shop_id = ${sid}
      AND j.status = 'scheduled'
      AND j.scheduled_at IS NOT NULL
      AND j.scheduled_at >= now()
    ORDER BY j.scheduled_at ASC
    LIMIT 1
  `;

  let next: HomeNext | null = null;
  const nj = nextJobs[0];
  if (nj) {
    next = {
      kind: "job",
      id: String(nj.id),
      href: `/jobs/${nj.id}`,
      customer: String(nj.customer_name),
      vehicleYear: nj.vehicle_year,
      make: String(nj.make ?? ""),
      model: String(nj.model ?? ""),
      services: String(nj.services ?? ""),
      scheduledAt: nj.scheduled_at ? new Date(nj.scheduled_at as string | Date).toISOString() : null,
      status: String(nj.status),
    };
  } else {
    const nextBook = await sql<
      {
        id: string;
        name: string;
        vehicle_year: number | null;
        vehicle_make: string;
        vehicle_model: string;
        vehicle: string;
        services: string;
        preferred_date: Date | string | null;
        status: string;
      }[]
    >`
      SELECT id, name, vehicle_year, vehicle_make, vehicle_model, vehicle, services, preferred_date, status
      FROM bookings
      WHERE status = 'pending'
        AND preferred_date IS NOT NULL
        AND preferred_date >= ${today}::date
      ORDER BY preferred_date ASC
      LIMIT 1
    `;
    const nb = nextBook[0];
    if (nb) {
      next = {
        kind: "booking",
        id: String(nb.id),
        href: "/bookings",
        customer: String(nb.name),
        vehicleYear: nb.vehicle_year,
        make: String(nb.vehicle_make || ""),
        model: String(nb.vehicle_model || nb.vehicle || ""),
        services: String(nb.services ?? ""),
        scheduledAt: null,
        preferredDate: nb.preferred_date ? String(nb.preferred_date) : null,
        status: String(nb.status),
      };
    }
  }

  const [moneyRow] = await sql<{ revenue: number; profit: number }[]>`
    SELECT
      COALESCE((
        SELECT SUM(CASE WHEN l.is_flat = 1 THEN l.flat_cents ELSE ROUND(l.hours * l.rate_cents) END)
        FROM labor_lines l JOIN jobs j ON j.id = l.job_id
        WHERE j.shop_id = ${sid} AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
      ), 0)
      + COALESCE((
        SELECT SUM(p.qty * GREATEST(COALESCE(p.price_cents, 0), COALESCE(p.cost_cents, 0)))
        FROM part_lines p JOIN jobs j ON j.id = p.job_id
        WHERE j.shop_id = ${sid} AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
      ), 0)
      AS revenue,
      COALESCE((
        SELECT SUM(CASE WHEN l.is_flat = 1 THEN l.flat_cents ELSE ROUND(l.hours * l.rate_cents) END)
        FROM labor_lines l JOIN jobs j ON j.id = l.job_id
        WHERE j.shop_id = ${sid} AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
      ), 0)
      + COALESCE((
        SELECT SUM(p.qty * GREATEST(COALESCE(p.price_cents, 0), COALESCE(p.cost_cents, 0)))
        FROM part_lines p JOIN jobs j ON j.id = p.job_id
        WHERE j.shop_id = ${sid} AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
      ), 0)
      - COALESCE((
        SELECT SUM(p.qty * p.cost_cents)
        FROM part_lines p JOIN jobs j ON j.id = p.job_id
        WHERE j.shop_id = ${sid} AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
      ), 0)
      - COALESCE((
        SELECT SUM(r.amount_cents)
        FROM receipts r JOIN jobs j ON j.id = r.job_id
        WHERE j.shop_id = ${sid} AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date = ${today}::date
      ), 0)
      AS profit
  `;

  const unpaid = await sql<
    {
      id: string;
      job_id: string;
      customer_name: string;
      vehicle_year: number | null;
      make: string;
      model: string;
    }[]
  >`
    SELECT i.id, j.id AS job_id, COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name, COALESCE(v.year, j.vehicle_year) AS vehicle_year, COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make, COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model
    FROM invoices i
    JOIN jobs j ON j.id = i.job_id
    LEFT JOIN customers c ON c.id = j.customer_id
    LEFT JOIN vehicles v ON v.id = j.vehicle_id
    WHERE i.status = 'unpaid' AND j.shop_id = ${sid}
    ORDER BY i.created_at DESC
    LIMIT 8
  `;
  const totalByJob = await invoiceTotalsByJob();
  const unpaidRows = unpaid.map((row) => ({
    id: String(row.id),
    job_id: String(row.job_id),
    customer_name: String(row.customer_name),
    vehicle_year: row.vehicle_year,
    make: String(row.make),
    model: String(row.model),
    total: totalByJob[String(row.job_id)] ?? 0,
  }));
  const unpaidCents = unpaidRows.reduce((s, r) => s + r.total, 0);
  const [pendingRow] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM bookings WHERE shop_id = ${sid} AND status = 'pending'
  `;

  return {
    today,
    todayCount,
    next,
    todayRevenue: Number(moneyRow?.revenue ?? 0),
    todayProfit: Number(moneyRow?.profit ?? 0),
    unpaid: unpaidRows,
    unpaidCents,
    pendingBookings: Number(pendingRow?.n ?? 0),
  };
}

export async function listJobs() {
  const sql = await db();
  const sid = await shopId();
  return sql`
    SELECT j.*, COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name, COALESCE(v.year, j.vehicle_year) AS vehicle_year, COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make, COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model, v.plate,
      i.status AS invoice_status, i.token AS invoice_token, i.customer_response
    FROM jobs j
    LEFT JOIN customers c ON c.id = j.customer_id
    LEFT JOIN vehicles v ON v.id = j.vehicle_id
    LEFT JOIN invoices i ON i.job_id = j.id
    WHERE j.shop_id = ${sid}
    ORDER BY
      CASE j.status
        WHEN 'in_progress' THEN 0
        WHEN 'scheduled' THEN 1
        WHEN 'waiting_parts' THEN 2
        WHEN 'completed' THEN 3
        WHEN 'cancelled' THEN 4
        ELSE 5
      END,
      j.scheduled_at ASC NULLS LAST
  `;
}

export async function listShopVehicles() {
  const sql = await db();
  const sid = await shopId();
  return sql<{
    id: string;
    customer_id: string;
    year: number | null;
    make: string;
    model: string;
    engine: string;
    vin: string;
    name: string;
  }[]>`
    SELECT v.id, v.customer_id, v.year, v.make, v.model, v.engine, v.vin, c.name
    FROM vehicles v
    JOIN customers c ON c.id = v.customer_id
    WHERE v.shop_id = ${sid} AND c.shop_id = ${sid}
    ORDER BY c.name, v.year DESC
  `;
}

export async function listCustomers() {
  const sql = await db();
  const sid = await shopId();
  return sql`
    SELECT c.*, COUNT(v.id)::int AS vehicle_count,
      (SELECT MAX(j.scheduled_at) FROM jobs j WHERE j.customer_id = c.id) AS last_visit
    FROM customers c
    LEFT JOIN vehicles v ON v.customer_id = c.id
    WHERE c.shop_id = ${sid}
    GROUP BY c.id
    ORDER BY c.name
  `;
}

export async function getCustomer(id: string) {
  const sql = await db();
  const sid = await shopId();
  const [c] = await sql<Customer[]>`SELECT * FROM customers WHERE id = ${id} AND shop_id = ${sid}`;
  if (!c) return null;
  const vehicles = await sql<Vehicle[]>`SELECT * FROM vehicles WHERE customer_id = ${id} ORDER BY year DESC`;
  const jobs = await sql`
    SELECT j.*, COALESCE(v.year, j.vehicle_year) AS vehicle_year, COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make, COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model
    FROM jobs j LEFT JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.customer_id = ${id}
    ORDER BY j.scheduled_at DESC NULLS LAST
  `;
  const [unpaid] = await sql<{ n: number }[]>`
    SELECT COUNT(*)::int AS n
    FROM invoices i
    JOIN jobs j ON j.id = i.job_id
    WHERE j.customer_id = ${id} AND i.status = 'unpaid'
  `;
  return { customer: c, vehicles, jobs, unpaidInvoices: Number(unpaid?.n ?? 0) };
}

export async function getVehicle(id: string) {
  const sql = await db();
  const sid = await shopId();
  const [v] = await sql<Vehicle[]>`SELECT * FROM vehicles WHERE id = ${id} AND shop_id = ${sid}`;
  if (!v) return null;
  const [c] = await sql<Customer[]>`SELECT * FROM customers WHERE id = ${v.customer_id}`;
  const jobs = await sql`SELECT * FROM jobs WHERE vehicle_id = ${id} ORDER BY scheduled_at DESC NULLS LAST`;
  return { vehicle: v, customer: c, jobs };
}

export type ShopSpec = {
  id: string;
  year: number;
  make_label: string;
  model_label: string;
  engine_label: string;
  trim: string;
  body: string;
  drive: string;
  vin: string;
  oil_qt: number | null;
  oil_viscosity: string;
  oil_drain_tq: number | null;
  oil_drain_tq_note: string | null;
  /** Temperature range for oil_viscosity ("above 0°F"), null when none. */
  oil_viscosity_temp: string | null;
  /** Other acceptable grades besides oil_viscosity, with optional temps ([] when none). */
  oil_viscosity_alternates: ViscosityAlt[];
  /** Legacy text column; mirrors socket_mm for older readers. */
  oil_socket: string;
  socket_mm: number | null;
  verified: boolean;
  updated_at: string | null;
};

type ShopSpecRow = {
  id: string;
  year: number;
  make_label?: string | null;
  model_label?: string | null;
  engine_label?: string | null;
  trim?: string | null;
  body?: string | null;
  drive?: string | null;
  vin?: string | null;
  oil_qt: number | null;
  oil_viscosity: string;
  oil_drain_tq: number | null;
  oil_drain_tq_note?: string | null;
  oil_viscosity_alternates?: string[] | null;
  oil_viscosity_alternates_v2?: unknown;
  oil_viscosity_temp?: string | null;
  oil_socket: string;
  socket_size_mm?: number | string | null;
  verified?: boolean | null;
  updated_at?: Date | string | null;
};

const SPEC_COLS = `id, year, make_label, model_label, engine_label, trim, body, drive, vin,
      oil_qt, oil_viscosity, oil_drain_tq, oil_drain_tq_note,
      to_jsonb(oil_viscosity_alternates) AS oil_viscosity_alternates, oil_viscosity_alternates_v2, oil_viscosity_temp, oil_socket, socket_size_mm, verified, updated_at`;
// ^ text[] comes back as JSON: the driver runs with fetch_types: false, so a raw text[] would be the string "{...}".

function asSpec(row: ShopSpecRow): ShopSpec {
  const qt = positiveNum(row.oil_qt);
  const tq = positiveNum(row.oil_drain_tq);
  const socketMm = positiveNum(row.socket_size_mm) ?? positiveNum(row.oil_socket);
  return {
    id: String(row.id),
    year: Number(row.year),
    make_label: String(row.make_label ?? ""),
    model_label: String(row.model_label ?? ""),
    engine_label: String(row.engine_label ?? ""),
    trim: String(row.trim ?? "").trim(),
    body: String(row.body ?? "").trim(),
    drive: String(row.drive ?? "").trim(),
    vin: String(row.vin ?? "").trim(),
    oil_qt: qt,
    oil_viscosity: String(row.oil_viscosity ?? "").trim(),
    oil_drain_tq: tq,
    oil_drain_tq_note: cleanDrainTqNote(row.oil_drain_tq_note),
    oil_viscosity_temp: cleanViscosityTemp(row.oil_viscosity_temp),
    oil_viscosity_alternates: reconcileViscosityAlternates(row.oil_viscosity_alternates, row.oil_viscosity_alternates_v2),
    oil_socket: socketMm != null ? String(socketMm) : String(row.oil_socket ?? "").trim(),
    socket_mm: socketMm,
    verified: row.verified === true,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export function specValues(spec: ShopSpec | null | undefined): OilSpecValues | null {
  if (!spec) return null;
  return {
    viscosity: spec.oil_viscosity,
    qtWithFilter: spec.oil_qt,
    drainTq: spec.oil_drain_tq,
    drainTqNote: spec.oil_drain_tq_note,
    socketMm: spec.socket_mm,
    viscosityTemp: spec.oil_viscosity_temp,
    viscosityAlternates: spec.oil_viscosity_alternates,
  };
}

/**
 * Shop spec row for an exact Y/M/M/engine key (verified or not). Used for trim/body/drive facts.
 * `shopId` overrides the session shop (bearer-token reads from /api/oil/specs).
 */
export async function getShopSpec(q: {
  year?: number | null;
  make?: string | null;
  model?: string | null;
  engine?: string | null;
  shopId?: string | null;
}): Promise<ShopSpec | null> {
  const key = oilYmmeKey(q.year, q.make, q.model, q.engine);
  if (!key) return null;
  const sql = await db();
  const sid = q.shopId || (await shopId());
  const [row] = await sql.unsafe<ShopSpecRow[]>(
    `SELECT ${SPEC_COLS}
    FROM oil_defaults
    WHERE shop_id = $1 AND year = $2 AND make_key = $3 AND model_key = $4 AND engine_key = $5
    LIMIT 1`,
    [sid, key.year, key.make_key, key.model_key, key.engine_key],
  );
  return row ? asSpec(row) : null;
}

export async function getShopSpecById(id: string): Promise<ShopSpec | null> {
  const sql = await db();
  const sid = await shopId();
  const [row] = await sql.unsafe<ShopSpecRow[]>(
    `SELECT ${SPEC_COLS} FROM oil_defaults WHERE id = $1 AND shop_id = $2 LIMIT 1`,
    [id, sid],
  );
  return row ? asSpec(row) : null;
}

export type OilSpecMatch = "exact" | "displacement";

/**
 * THE verified shop oil spec lookup (job/vehicle/create-job fill, /api/oil, /api/oil/specs,
 * Tools VIN decode, job-template oil billing). No external source, no guessing.
 * Loads VERIFIED rows for shop + year + make_key + (model_key or base model_key, e.g.
 * "Corolla Hybrid" → "Corolla") and picks with pickVerifiedOilRow: exact engine key first
 * ("exact"), else same displacement when exactly one row or all such rows share the same
 * viscosity/qt/torque ("displacement"). Given model wins before the base model.
 */
export async function getShopOilDefault(q: {
  year?: number | null;
  make?: string | null;
  model?: string | null;
  engine?: string | null;
  shopId?: string | null;
}): Promise<(ShopSpec & { match: OilSpecMatch }) | null> {
  const key = oilYmmeKey(q.year, q.make, q.model, q.engine);
  if (!key) return null;
  const baseKey = oilYmmeKey(q.year, q.make, oilBaseModel(q.model), q.engine);
  const sql = await db();
  const sid = q.shopId || (await shopId());
  const rows = await sql.unsafe<(ShopSpecRow & { model_key: string; engine_key: string })[]>(
    `SELECT ${SPEC_COLS}, model_key, engine_key
    FROM oil_defaults
    WHERE shop_id = $1 AND year = $2 AND make_key = $3 AND model_key IN ($4, $5) AND verified = TRUE
    ORDER BY engine_key, id`,
    [sid, key.year, key.make_key, key.model_key, baseKey?.model_key ?? key.model_key],
  );
  const pick = pickVerifiedOilRow(rows, q);
  return pick ? { ...asSpec(pick.row), match: pick.match } : null;
}

export const getVerifiedOilSpec = getShopOilDefault;

export async function getJobBundle(jobId: string, shopOverride?: string) {
  const sql = await db();
  const sid = shopOverride || (await shopId());
  const [job] = await sql<Job[]>`SELECT * FROM jobs WHERE id = ${jobId} AND shop_id = ${sid}`;
  if (!job) return null;
  const [customer] = job.customer_id
    ? await sql<Customer[]>`SELECT * FROM customers WHERE id = ${job.customer_id}`
    : [];
  const [vehicle] = job.vehicle_id
    ? await sql<Vehicle[]>`SELECT * FROM vehicles WHERE id = ${job.vehicle_id}`
    : [];
  const displayCustomer: Customer = customer ?? {
    id: "",
    name: String(job.customer_name || "Deleted customer"),
    phone: "",
    email: "",
    address: "",
    notes: "",
  };
  const displayVehicle: Vehicle | null = vehicle
    ? vehicle
    : job.vehicle_make || job.vehicle_model || job.vehicle_year
      ? {
          id: "",
          customer_id: "",
          year: job.vehicle_year ?? null,
          make: String(job.vehicle_make ?? ""),
          model: String(job.vehicle_model ?? ""),
          plate: "",
          vin: "",
          mileage: null,
          engine: "",
          history_notes: "",
          oil_qt: null,
          oil_viscosity: "",
          oil_qt_without: null,
          oil_viscosity_alt: "",
          oil_saved: false,
          oil_drain_tq: null,
          oil_socket: "",
          trim: "",
          body: "",
          drive: "",
        }
      : null;
  const partRaw0 = await sql`SELECT * FROM part_lines WHERE job_id = ${jobId}`;
  const catalog = await listCatalogItems(sid).catch(() => [] as CatalogItem[]);
  for (const p of partRaw0) {
    const row = p as Record<string, unknown>;
    const desc = String(row.description ?? "");
    if (!lineLooksLikeLabor(desc, catalog)) continue;
    const mapped = mapPart(row);
    const cents = partCustomerCents(mapped);
    await sql`INSERT INTO labor_lines (id, job_id, description, hours, rate_cents, is_flat, flat_cents) VALUES (
      ${crypto.randomUUID()}, ${jobId}, ${desc}, 0, 0, 1, ${cents}
    )`;
    await sql`DELETE FROM part_lines WHERE id = ${String(row.id)}`;
  }
  const laborRaw = await sql`SELECT * FROM labor_lines WHERE job_id = ${jobId}`;
  const partRaw = await sql`SELECT * FROM part_lines WHERE job_id = ${jobId}`;
  const labor = laborRaw.map(mapLabor);
  const parts = partRaw.map(mapPart);
  const photos = await sql<{ id: string; url: string; content_type: string; kind: string }[]>`
    SELECT id, url, content_type, COALESCE(kind, '') AS kind FROM photos WHERE job_id = ${jobId} ORDER BY created_at
  `;
  const [invoice] = await sql<Invoice[]>`SELECT * FROM invoices WHERE job_id = ${jobId}`;
  const recs = await sql<{ amount_cents: number }[]>`SELECT amount_cents FROM receipts WHERE job_id = ${jobId}`;
  const receiptCents = recs.reduce((s, r) => s + Number(r.amount_cents), 0);
  const receipts = await sql`
    SELECT * FROM receipts WHERE job_id = ${jobId} ORDER BY date DESC
  `;
  const discountRows = await sql`SELECT * FROM job_discounts WHERE job_id = ${jobId} ORDER BY name`;
  const discounts = discountRows.map((r) => mapDiscount(r as Record<string, unknown>));
  const settings = await getSettings(sid).catch(() => ({ parts_tax_rate: 0 }));
  const profit = profitFor({
    labor,
    parts,
    receiptCents,
    discounts: discounts.map(discountToInput),
    partsTaxRate: Number(settings.parts_tax_rate) || 0,
  });
  return { job, customer: displayCustomer, vehicle: displayVehicle, labor, parts, photos, invoice, receipts, receiptCents, profit, discounts };
}

export async function ensureInvoice(jobId: string): Promise<Invoice> {
  const sql = await db();
  const [existing] = await sql<Invoice[]>`SELECT * FROM invoices WHERE job_id = ${jobId}`;
  if (existing) return existing;
  const inv: Invoice = {
    id: crypto.randomUUID(),
    job_id: jobId,
    token: crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8),
    status: "unpaid",
    paid_method: null,
    paid_at: null,
    customer_response: null,
    customer_response_at: null,
  };
  await sql`INSERT INTO invoices (id, job_id, token, status) VALUES (${inv.id}, ${inv.job_id}, ${inv.token}, 'unpaid')`;
  return inv;
}

export async function getInvoiceByToken(token: string) {
  const sql = await db();
  const [inv] = await sql<Invoice[]>`SELECT * FROM invoices WHERE token = ${token}`;
  if (!inv) return null;
  // The share token is the credential. Load that job's shop, not the visitor's session shop,
  // so a logged-out customer can open a demo (or live) link.
  const [owner] = await sql<{ shop_id: string }[]>`SELECT shop_id FROM jobs WHERE id = ${inv.job_id}`;
  const shop = owner?.shop_id;
  const bundle = shop ? await getJobBundle(inv.job_id, shop) : null;
  const settings = await getSettings(shop);
  return { invoice: inv, bundle, settings };
}

export type InvoiceResponseResult =
  | { ok: true; response: InvoiceResponse; at: string }
  | { ok: false; reason: "invalid" | "missing" | "locked" | "paid" };

/**
 * Record accept/decline once. A second submit does not overwrite:
 * `UPDATE ... WHERE customer_response IS NULL` is a single atomic statement.
 * Returns only the answer, never the rest of the invoice.
 */
export async function submitInvoiceResponse(token: string, raw: unknown): Promise<InvoiceResponseResult> {
  const response = parseInvoiceResponse(raw);
  if (!response) return { ok: false, reason: "invalid" };
  const t = String(token ?? "").trim();
  if (!t || t.length > 200) return { ok: false, reason: "missing" };
  const sql = await db();
  const saved = await sql<{ customer_response: InvoiceResponse; customer_response_at: string }[]>`
    UPDATE invoices
    SET customer_response = ${response}, customer_response_at = NOW()
    WHERE token = ${t} AND customer_response IS NULL AND status <> 'paid'
    RETURNING customer_response, customer_response_at
  `;
  const row = saved[0];
  if (row) return { ok: true, response: row.customer_response, at: String(row.customer_response_at) };
  const [existing] = await sql<{ status: string }[]>`SELECT status FROM invoices WHERE token = ${t}`;
  if (!existing) return { ok: false, reason: "missing" };
  if (existing.status === "paid") return { ok: false, reason: "paid" };
  return { ok: false, reason: "locked" };
}

export async function listReceipts() {
  const sql = await db();
  const sid = await shopId();
  return sql`
    SELECT r.*, COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name
    FROM receipts r
    LEFT JOIN jobs j ON j.id = r.job_id
    LEFT JOIN customers c ON c.id = j.customer_id
    WHERE r.shop_id = ${sid}
    ORDER BY r.date DESC
  `;
}

export async function listMileage() {
  const sql = await db();
  const sid = await shopId();
  const rows = await sql`
    SELECT m.*, COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name
    FROM mileage_trips m
    LEFT JOIN jobs j ON j.id = m.job_id
    LEFT JOIN customers c ON c.id = j.customer_id
    WHERE m.shop_id = ${sid}
    ORDER BY m.date DESC
  `;
  const today = denverDateISO();
  const year = today.slice(0, 4);
  const [sum] = await sql<{ n: number }[]>`
    SELECT COALESCE(SUM(miles), 0)::float AS n FROM mileage_trips WHERE shop_id = ${sid} AND date >= ${year + "-01-01"}::date
  `;
  const ytd = Number(sum?.n ?? 0);
  return { rows, ytd };
}

export async function listCalendarMonth(year: number, month: number) {
  const sql = await db();
  const sid = await shopId();
  const y = Number.isFinite(year) ? year : new Date().getFullYear();
  const m = Math.min(12, Math.max(1, Math.round(month) || 1));
  const start = `${y}-${String(m).padStart(2, "0")}-01`;
  const nm = m === 12 ? 1 : m + 1;
  const ny = m === 12 ? y + 1 : y;
  const end = `${ny}-${String(nm).padStart(2, "0")}-01`;
  const jobs = await sql<
    {
      id: string;
      day: string;
      customer_name: string;
      year: number | null;
      make: string;
      model: string;
      engine: string;
      services: string;
      status: string;
    }[]
  >`
    SELECT j.id,
      to_char((j.scheduled_at AT TIME ZONE 'America/Denver')::date, 'YYYY-MM-DD') AS day,
      COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name,
      COALESCE(v.year, j.vehicle_year) AS year,
      COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make,
      COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model,
      v.engine, j.services, j.status
    FROM jobs j
    LEFT JOIN customers c ON c.id = j.customer_id
    LEFT JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.shop_id = ${sid}
      AND j.scheduled_at IS NOT NULL
      AND j.status <> 'cancelled'
      AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date >= ${start}::date
      AND (j.scheduled_at AT TIME ZONE 'America/Denver')::date < ${end}::date
    ORDER BY j.scheduled_at
  `;
  const bookings = await sql<
    {
      id: string;
      day: string;
      name: string;
      vehicle: string;
      vehicle_year: number | null;
      vehicle_make: string;
      vehicle_model: string;
      vehicle_engine: string;
      services: string;
    }[]
  >`
    SELECT id,
      to_char(preferred_date, 'YYYY-MM-DD') AS day,
      name, vehicle, vehicle_year, vehicle_make, vehicle_model, vehicle_engine, services
    FROM bookings
    WHERE shop_id = ${sid}
      AND preferred_date IS NOT NULL
      AND preferred_date >= ${start}::date
      AND preferred_date < ${end}::date
    ORDER BY preferred_date
  `;
  return { jobs, bookings };
}

export async function listBookings() {
  const sql = await db();
  const sid = await shopId();
  return sql`SELECT * FROM bookings WHERE shop_id = ${sid} ORDER BY
    CASE status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END,
    created_at DESC`;
}

export async function listBookingsByEmail(email: string) {
  const sql = await db();
  const sid = await bookingShopId();
  const e = email.toLowerCase();
  return sql`SELECT * FROM bookings WHERE shop_id = ${sid} AND lower(customer_email) = ${e} ORDER BY created_at DESC`;
}

export async function listCustomerGarage(email: string) {
  const sql = await db();
  const sid = await bookingShopId();
  const e = email.toLowerCase();
  const customers = await sql<{ id: string; name: string }[]>`
    SELECT id, name FROM customers WHERE shop_id = ${sid} AND lower(email) = ${e}
  `;
  if (!customers.length) {
    return { vehicles: [] as Array<{
      id: string;
      year: number | null;
      make: string;
      model: string;
      mileage: number | null;
      jobs: Array<{
        id: string;
        status: string;
        scheduled_at: unknown;
        created_at: unknown;
        services: unknown;
        service_mileage: number | null;
        complaint: string;
        work_performed: string;
        diagnosis: string;
      }>;
    }> };
  }
  const ids = customers.map((c) => c.id);
  const vehicles = await sql<{
    id: string;
    year: number | null;
    make: string;
    model: string;
    mileage: number | null;
  }[]>`
    SELECT id, year, make, model, mileage FROM vehicles
    WHERE customer_id IN ${sql(ids)}
    ORDER BY year DESC NULLS LAST, make
  `;
  const jobs = await sql<{
    id: string;
    vehicle_id: string;
    status: string;
    scheduled_at: unknown;
    created_at: unknown;
    services: unknown;
    service_mileage: number | null;
    complaint: string;
    work_performed: string;
    diagnosis: string;
  }[]>`
    SELECT id, vehicle_id, status, scheduled_at, created_at, services, service_mileage,
           complaint, work_performed, diagnosis
    FROM jobs
    WHERE customer_id IN ${sql(ids)} AND status = 'completed'
    ORDER BY COALESCE(scheduled_at, created_at) DESC
  `;
  return {
    vehicles: vehicles.map((v) => ({
      ...v,
      jobs: jobs.filter((j) => j.vehicle_id === v.id),
    })),
  };
}

export async function listJobsLite() {
  const sql = await db();
  const sid = await shopId();
  return sql`
    SELECT j.id, COALESCE(NULLIF(c.name, ''), NULLIF(j.customer_name, ''), 'Deleted customer') AS customer_name,
      COALESCE(NULLIF(v.make, ''), j.vehicle_make) AS make,
      COALESCE(NULLIF(v.model, ''), j.vehicle_model) AS model, j.status
    FROM jobs j
    LEFT JOIN customers c ON c.id = j.customer_id
    LEFT JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.shop_id = ${sid}
    ORDER BY j.created_at DESC
  `;
}

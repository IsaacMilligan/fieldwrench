import postgres from "postgres";

const globalForSql = globalThis as unknown as {
  fwSql?: ReturnType<typeof postgres>;
};

export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set");
  }
  if (!globalForSql.fwSql) {
    globalForSql.fwSql = postgres(url, {
      ssl: { rejectUnauthorized: false },
      max: 5,
      idle_timeout: 20,
      connect_timeout: 20,
      prepare: false,
      fetch_types: false,
      onnotice: () => {},
      onclose: () => {
        if (globalForSql.fwSql) globalForSql.fwSql = undefined;
      },
    });
  }
  return globalForSql.fwSql;
}

function isConnErr(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  return /connection closed|ECONNRESET|timeout|terminat/i.test(msg);
}

export async function resetSql() {
  const old = globalForSql.fwSql;
  globalForSql.fwSql = undefined;
  if (old) {
    try {
      await old.end({ timeout: 1 });
    } catch {
      /* ignore */
    }
  }
}

const DDL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  shop_name TEXT NOT NULL,
  labor_rate_cents INTEGER NOT NULL,
  mileage_rate_cents INTEGER NOT NULL,
  lead_hours INTEGER NOT NULL DEFAULT 24,
  theme TEXT NOT NULL DEFAULT 'light',
  seeded INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS vehicles (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  year INTEGER,
  make TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  plate TEXT NOT NULL DEFAULT '',
  vin TEXT NOT NULL DEFAULT '',
  mileage INTEGER,
  engine TEXT NOT NULL DEFAULT '',
  history_notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  vehicle_id TEXT REFERENCES vehicles(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  vehicle_year INTEGER,
  vehicle_make TEXT NOT NULL DEFAULT '',
  vehicle_model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ,
  address TEXT NOT NULL DEFAULT '',
  complaint TEXT NOT NULL DEFAULT '',
  diagnosis TEXT NOT NULL DEFAULT '',
  work_performed TEXT NOT NULL DEFAULT '',
  services TEXT NOT NULL DEFAULT '[]',
  service_mileage INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS labor_lines (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  hours NUMERIC(8,2) NOT NULL DEFAULT 0,
  rate_cents INTEGER NOT NULL DEFAULT 0,
  is_flat INTEGER NOT NULL DEFAULT 0,
  flat_cents INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS part_lines (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  qty NUMERIC(8,2) NOT NULL DEFAULT 1,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  url TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT 'image/jpeg',
  bytes BYTEA,
  kind TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'unpaid',
  paid_method TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  amount_cents INTEGER NOT NULL,
  vendor TEXT NOT NULL,
  category TEXT NOT NULL,
  date DATE NOT NULL,
  job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS mileage_trips (
  id TEXT PRIMARY KEY,
  miles NUMERIC(8,1) NOT NULL,
  purpose TEXT NOT NULL,
  job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT NOT NULL,
  vehicle TEXT NOT NULL,
  vehicle_year INTEGER,
  vehicle_make TEXT NOT NULL DEFAULT '',
  vehicle_model TEXT NOT NULL DEFAULT '',
  vehicle_engine TEXT NOT NULL DEFAULT '',
  issue TEXT NOT NULL,
  services TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  preferred_time TEXT NOT NULL DEFAULT '',
  preferred_date DATE,
  status TEXT NOT NULL DEFAULT 'pending',
  customer_email TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vehicles_customer ON vehicles(customer_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_scheduled ON jobs(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_invoices_token ON invoices(token);
CREATE INDEX IF NOT EXISTS idx_bookings_email ON bookings(customer_email);
CREATE TABLE IF NOT EXISTS oil_defaults (
  id TEXT PRIMARY KEY,
  year INTEGER NOT NULL,
  make_key TEXT NOT NULL,
  model_key TEXT NOT NULL,
  engine_key TEXT NOT NULL DEFAULT '',
  oil_qt NUMERIC,
  oil_viscosity TEXT NOT NULL DEFAULT '',
  oil_drain_tq NUMERIC,
  oil_socket TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (year, make_key, model_key, engine_key)
);
`;

let ready: Promise<void> | null = null;

export function ensureReady(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const run = async () => {
        const sql = getSql();
        for (const stmt of DDL.split(";").map((s) => s.trim()).filter(Boolean)) {
          await sql.unsafe(stmt);
        }
        await sql.unsafe(
          `ALTER TABLE bookings ADD COLUMN IF NOT EXISTS customer_email TEXT NOT NULL DEFAULT ''`,
        );
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS services TEXT NOT NULL DEFAULT '[]'`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS services TEXT NOT NULL DEFAULT '[]'`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS service_mileage INTEGER`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS engine TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS vehicle_year INTEGER`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS vehicle_make TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS vehicle_model TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS vehicle_engine TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS lead_hours INTEGER NOT NULL DEFAULT 24`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS theme TEXT NOT NULL DEFAULT 'light'`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS preferred_date DATE`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS oil_qt NUMERIC`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS oil_viscosity TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS oil_qt_without NUMERIC`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS oil_viscosity_alt TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS oil_saved INTEGER NOT NULL DEFAULT 0`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS oil_drain_tq NUMERIC`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS oil_socket TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS trim TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS body TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS drive TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS oil_drain_tq NUMERIC`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS oil_socket TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS photo_url TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS photo_content_type TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS customer_name TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS vehicle_year INTEGER`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS vehicle_make TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS vehicle_model TEXT NOT NULL DEFAULT ''`);
        const tryAlter = async (stmt: string) => {
          try {
            await sql.unsafe(stmt);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (/identify your database|credentials are incorrect/i.test(msg)) throw e;
            console.error("ensureReady alter skipped", msg.slice(0, 180));
          }
        };
        await tryAlter(`ALTER TABLE jobs ALTER COLUMN customer_id DROP NOT NULL`);
        await tryAlter(`ALTER TABLE jobs ALTER COLUMN vehicle_id DROP NOT NULL`);
        await tryAlter(`
          DO $fk$
          DECLARE r record;
          BEGIN
            FOR r IN
              SELECT conname FROM pg_constraint
              WHERE conrelid = 'jobs'::regclass AND contype = 'f'
                AND (
                  pg_get_constraintdef(oid) ILIKE '%customer_id%'
                  OR pg_get_constraintdef(oid) ILIKE '%vehicle_id%'
                )
            LOOP
              EXECUTE 'ALTER TABLE jobs DROP CONSTRAINT ' || quote_ident(r.conname);
            END LOOP;
            ALTER TABLE jobs
              ADD CONSTRAINT jobs_customer_id_fkey
              FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
            ALTER TABLE jobs
              ADD CONSTRAINT jobs_vehicle_id_fkey
              FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL;
          END
          $fk$
        `);
        await sql.unsafe(`
          UPDATE jobs SET services = '["battery_test"]', service_mileage = COALESCE(service_mileage, 164000)
          WHERE work_performed LIKE 'Installed Group 35 AGM%' AND (services = '[]' OR services = '' OR services IS NULL)
        `);
        await sql.unsafe(`
          UPDATE jobs SET services = '["oil_change","cabin_filter"]', service_mileage = COALESCE(service_mileage, 86800)
          WHERE work_performed LIKE 'Oil, filter, cabin filter%' AND (services = '[]' OR services = '' OR services IS NULL)
        `);
        await sql.unsafe(`
          UPDATE jobs SET services = '["brake_job"]', service_mileage = COALESCE(service_mileage, 118050)
          WHERE work_performed LIKE 'Rear pads and hardware%' AND (services = '[]' OR services = '' OR services IS NULL)
        `);
        await tryAlter(`ALTER TABLE settings DROP CONSTRAINT IF EXISTS settings_id_check`);
        await sql.unsafe(`ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE users ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE vehicles ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE receipts ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE mileage_trips ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'demo'`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS trim TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS body TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS drive TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS vin TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS make_label TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS model_label TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS engine_label TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS parts_tax_rate NUMERIC NOT NULL DEFAULT 0`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS oil_jug_qt NUMERIC NOT NULL DEFAULT 5`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS oil_jug_cents INTEGER NOT NULL DEFAULT 0`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS home_base TEXT NOT NULL DEFAULT '9399 Spring Run Pkwy, Eagle Mountain, UT 84005'`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS home_lat NUMERIC`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS home_lng NUMERIC`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS service_radius_mi NUMERIC NOT NULL DEFAULT 12`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS job_buffer_min INTEGER NOT NULL DEFAULT 45`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS hours_json TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS service_durations_json TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS slot_step_min INTEGER NOT NULL DEFAULT 30`);
        await sql.unsafe(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS duration_minutes INTEGER NOT NULL DEFAULT 0`);
        await sql.unsafe(`ALTER TABLE settings ADD COLUMN IF NOT EXISTS square_note TEXT NOT NULL DEFAULT 'Ascent Auto Care — driveway service'`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS square_invoice_id TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS square_order_id TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS square_public_url TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS square_status TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS square_kind TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS square_version INTEGER NOT NULL DEFAULT 0`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS square_error TEXT NOT NULL DEFAULT ''`);
        // Customer accept/decline on the public share link. Nullable, no default, no backfill.
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS customer_response TEXT`);
        await sql.unsafe(`ALTER TABLE invoices ADD COLUMN IF NOT EXISTS customer_response_at TIMESTAMPTZ`);
        await sql.unsafe(`
          CREATE TABLE IF NOT EXISTS bookable_services (
            shop_id TEXT NOT NULL DEFAULT 'live',
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            duration_min INTEGER NOT NULL DEFAULT 45,
            blurb TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (shop_id, id)
          )
        `);
        await sql.unsafe(`CREATE INDEX IF NOT EXISTS idx_bookable_services_shop ON bookable_services(shop_id, sort_order)`);
        await sql.unsafe(`
          CREATE TABLE IF NOT EXISTS discount_presets (
            id TEXT PRIMARY KEY,
            shop_id TEXT NOT NULL DEFAULT 'live',
            name TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'percent',
            pct NUMERIC NOT NULL DEFAULT 0,
            amount_cents INTEGER NOT NULL DEFAULT 0
          )
        `);
        await sql.unsafe(`
          CREATE TABLE IF NOT EXISTS job_discounts (
            id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'percent',
            pct NUMERIC NOT NULL DEFAULT 0,
            amount_cents INTEGER NOT NULL DEFAULT 0
          )
        `);
        await sql.unsafe(`
          CREATE TABLE IF NOT EXISTS catalog_items (
            id TEXT PRIMARY KEY,
            shop_id TEXT NOT NULL DEFAULT 'live',
            name TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Part',
            cost_cents INTEGER NOT NULL DEFAULT 0,
            price_cents INTEGER NOT NULL DEFAULT 0,
            jug_qt NUMERIC NOT NULL DEFAULT 5,
            jug_cents INTEGER NOT NULL DEFAULT 0,
            tag TEXT NOT NULL DEFAULT 'part'
          )
        `);
        await sql.unsafe(`ALTER TABLE catalog_items ADD COLUMN IF NOT EXISTS tag TEXT NOT NULL DEFAULT 'part'`);
        await sql.unsafe(`UPDATE catalog_items SET tag = 'oil' WHERE category = 'Oil' AND tag = 'part'`);
        await sql.unsafe(`ALTER TABLE catalog_items ADD COLUMN IF NOT EXISTS labor_mode TEXT NOT NULL DEFAULT 'fixed'`);
        await sql.unsafe(`ALTER TABLE catalog_items ADD COLUMN IF NOT EXISTS labor_hours NUMERIC NOT NULL DEFAULT 1`);
        await sql.unsafe(`ALTER TABLE photos ADD COLUMN IF NOT EXISTS shop_id TEXT NOT NULL DEFAULT 'live'`);
        await sql.unsafe(`ALTER TABLE photos ADD COLUMN IF NOT EXISTS pathname TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`ALTER TABLE photos ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT ''`);
        await sql.unsafe(`
          CREATE TABLE IF NOT EXISTS job_templates (
            id TEXT PRIMARY KEY,
            shop_id TEXT NOT NULL DEFAULT 'live',
            name TEXT NOT NULL,
            slug TEXT NOT NULL,
            service_type TEXT NOT NULL DEFAULT 'custom',
            default_labor_cents INTEGER NOT NULL DEFAULT 0,
            price_range_label TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
        await sql.unsafe(
          `CREATE UNIQUE INDEX IF NOT EXISTS job_templates_shop_slug ON job_templates (shop_id, slug)`,
        );
        await sql.unsafe(`
          CREATE TABLE IF NOT EXISTS job_template_lines (
            id TEXT PRIMARY KEY,
            template_id TEXT NOT NULL REFERENCES job_templates(id) ON DELETE CASCADE,
            kind TEXT NOT NULL DEFAULT 'part',
            catalog_item_id TEXT,
            catalog_match TEXT NOT NULL DEFAULT '',
            label TEXT NOT NULL,
            qty NUMERIC NOT NULL DEFAULT 1,
            unit_price_cents INTEGER,
            sort_order INTEGER NOT NULL DEFAULT 0,
            optional INTEGER NOT NULL DEFAULT 0
          )
        `);
        await tryAlter(`ALTER TABLE oil_defaults DROP CONSTRAINT IF EXISTS oil_defaults_year_make_key_model_key_engine_key_key`);
        await sql.unsafe(
          `CREATE UNIQUE INDEX IF NOT EXISTS oil_defaults_shop_ymme ON oil_defaults (shop_id, year, make_key, model_key, engine_key)`,
        );
        // Shop-owned oil spec table (replaces Vehicle Finder Starter oil). Additive only:
        // existing rows stay unverified until someone saves the spec from a job/vehicle.
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS socket_size_mm NUMERIC`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS oil_drain_tq_note TEXT`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS oil_viscosity_alternates TEXT[] NOT NULL DEFAULT '{}'`);
        // Additive only (live main still reads the TEXT[] above): temp range of the preferred grade, and
        // alternates as [{grade, temp}]. Both nullable; no backfill (reads rebuild v2 from TEXT[]).
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS oil_viscosity_temp TEXT`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS oil_viscosity_alternates_v2 JSONB`);
        await sql.unsafe(`ALTER TABLE oil_defaults ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
        await sql.unsafe(`UPDATE users SET is_demo = 1, shop_id = 'demo' WHERE email = 'wrench@fieldwrench.local'`);
        await sql.unsafe(`UPDATE users SET shop_id = 'live', is_demo = 0 WHERE email <> 'wrench@fieldwrench.local'`);
        await sql.unsafe(`
          INSERT INTO settings (id, shop_name, labor_rate_cents, mileage_rate_cents, lead_hours, theme, seeded, shop_id)
          SELECT 2, 'FieldWrench', 12500, 76, 24, 'light', 0, 'live'
          WHERE NOT EXISTS (SELECT 1 FROM settings WHERE shop_id = 'live')
        `);
        const { seedIfEmpty } = await import("./seed");
        await seedIfEmpty(sql);
      };
      try {
        await run();
      } catch (e) {
        if (!isConnErr(e)) throw e;
        await resetSql();
        await run();
      }
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

export type Sql = ReturnType<typeof getSql>;

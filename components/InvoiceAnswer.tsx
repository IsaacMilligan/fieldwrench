import { formatDateTime } from "@/lib/format";

export function invoiceAnswerLabel(response: string | null | undefined): "ACCEPTED" | "DECLINED" | null {
  if (response === "accept") return "ACCEPTED";
  if (response === "decline") return "DECLINED";
  return null;
}

export function InvoiceAnswerBanner({
  response,
  at,
}: {
  response: string | null | undefined;
  at: string | null | undefined;
}) {
  const label = invoiceAnswerLabel(response);
  if (!label) return null;
  const accepted = response === "accept";
  return (
    <div className="panel" style={{ borderWidth: 2, borderColor: accepted ? "var(--green)" : "var(--red)" }}>
      <div className={`num text-4xl ${accepted ? "text-green" : "text-red"}`}>{label}</div>
      <div className="mt-1 text-sm text-muted">{formatDateTime(at)}</div>
    </div>
  );
}

/** Shop view: the customer's answer, and a reset that lets them answer again. */
export function InvoiceAnswer({
  jobId,
  response,
  at,
}: {
  jobId: string;
  response: string | null | undefined;
  at: string | null | undefined;
}) {
  const label = invoiceAnswerLabel(response);
  if (!label) {
    return (
      <div className="panel mt-4">
        <div className="text-[12px] font-extrabold uppercase tracking-[0.16em] text-muted">Customer answer</div>
        <p className="mt-2 text-sm text-muted">No answer yet.</p>
      </div>
    );
  }
  return (
    <div className="mt-4">
      <InvoiceAnswerBanner response={response} at={at} />
      <form action="/api/shop" method="post" className="mt-3">
        <input type="hidden" name="_op" value="reset_invoice_response" />
        <input type="hidden" name="job_id" value={jobId} />
        <button className="tap tap-ghost" type="submit">
          Reset answer
        </button>
      </form>
      <p className="mt-2 text-xs text-muted">Clears the answer so the customer can choose again.</p>
    </div>
  );
}

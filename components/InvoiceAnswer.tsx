import { formatDateTime } from "@/lib/format";
import { ResetAnswer } from "@/components/ResetAnswer";

export function invoiceAnswerLabel(response: string | null | undefined): "ACCEPTED" | "DECLINED" | null {
  if (response === "accept") return "ACCEPTED";
  if (response === "decline") return "DECLINED";
  return null;
}

/** Customer status line: "Accepted Dec 9, 3:42 PM". */
export function answerStatusLine(response: string | null | undefined, at: string | null | undefined): string | null {
  if (response === "accept") return `Accepted ${formatDateTime(at)}`;
  if (response === "decline") return `Declined ${formatDateTime(at)}`;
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

/** Shop view: the customer's answer. Reset stays hidden once the invoice is paid. */
export function InvoiceAnswer({
  jobId,
  response,
  at,
  paid = false,
}: {
  jobId: string;
  response: string | null | undefined;
  at: string | null | undefined;
  paid?: boolean;
}) {
  const label = invoiceAnswerLabel(response);
  if (!label) return null;
  return (
    <div className="mt-4">
      <InvoiceAnswerBanner response={response} at={at} />
      {paid ? null : <ResetAnswer jobId={jobId} />}
    </div>
  );
}

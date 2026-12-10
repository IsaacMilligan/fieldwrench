"use client";

import { useState } from "react";

/** Shop reset: ask first, then clear the customer's answer. */
export function ResetAnswer({ jobId }: { jobId: string }) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button className="tap tap-ghost mt-3 touch-manipulation" type="button" onClick={() => setConfirming(true)}>
        Reset answer
      </button>
    );
  }

  return (
    <form action="/api/shop" method="post" className="mt-3 space-y-3">
      <input type="hidden" name="_op" value="reset_invoice_response" />
      <input type="hidden" name="job_id" value={jobId} />
      <p className="text-lg font-extrabold">Reset answer? The customer can answer again.</p>
      <button className="tap touch-manipulation" type="submit">
        Reset
      </button>
      <button className="tap tap-ghost touch-manipulation" type="button" onClick={() => setConfirming(false)}>
        Cancel
      </button>
    </form>
  );
}

"use client";

import { useState } from "react";

/** Two taps: pick Accept or Decline, then confirm. The server stores it once. */
export function CustomerResponseForm({ token }: { token: string }) {
  const [choice, setChoice] = useState<"accept" | "decline" | null>(null);
  const [sending, setSending] = useState(false);

  if (!choice) {
    return (
      <div className="mt-4 space-y-3">
        <p className="text-sm font-bold text-muted">Accept or decline this estimate.</p>
        <button className="tap tap-green touch-manipulation" type="button" onClick={() => setChoice("accept")}>
          Accept
        </button>
        <button className="tap tap-red touch-manipulation" type="button" onClick={() => setChoice("decline")}>
          Decline
        </button>
      </div>
    );
  }

  const accept = choice === "accept";
  return (
    <form
      action={`/api/i/${encodeURIComponent(token)}`}
      method="post"
      className="mt-4 space-y-3"
      onSubmit={() => setSending(true)}
    >
      <input type="hidden" name="response" value={choice} />
      <p className="text-xl font-extrabold">{accept ? "Accept this estimate?" : "Decline this estimate?"}</p>
      <p className="text-sm text-muted">You can’t change this after you confirm.</p>
      <button
        className={`tap touch-manipulation ${accept ? "tap-green" : "tap-red"}`}
        type="submit"
        disabled={sending}
      >
        {accept ? "Yes, accept" : "Yes, decline"}
      </button>
      <button
        className="tap tap-ghost touch-manipulation"
        type="button"
        disabled={sending}
        onClick={() => setChoice(null)}
      >
        Back
      </button>
    </form>
  );
}

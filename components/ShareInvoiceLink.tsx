"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

function subscribe() {
  return () => {};
}

function shareNow() {
  return typeof navigator.share === "function";
}

function shareOnServer() {
  return false;
}

const HALF = { width: "auto", flex: "1 1 0%", minWidth: 0 } as const;

/** clipboard.writeText, then a hidden textarea for older iOS Safari. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator.clipboard?.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the textarea path */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.setAttribute("aria-hidden", "true");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.width = "1px";
  area.style.height = "1px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}

/** Copy and Share for the public /i/[token] link. Share renders only after mount. */
export function ShareInvoiceLink({ url, title }: { url: string; title: string }) {
  const canShare = useSyncExternalStore(subscribe, shareNow, shareOnServer);
  const [copied, setCopied] = useState(false);
  const [showUrl, setShowUrl] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  function flash() {
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  }

  async function onCopy() {
    const ok = await copyText(url);
    if (ok) {
      setShowUrl(false);
      flash();
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    setCopied(false);
    setShowUrl(true);
  }

  async function onShare() {
    try {
      await navigator.share({ url, title });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
    }
  }

  return (
    <div className="min-w-0">
      <div className={canShare ? "flex min-w-0 gap-2" : undefined}>
        <button type="button" className="tap touch-manipulation" style={canShare ? HALF : undefined} onClick={onCopy}>
          Copy link
        </button>
        {canShare ? (
          <button type="button" className="tap tap-ghost touch-manipulation" style={HALF} onClick={onShare}>
            Share
          </button>
        ) : null}
      </div>
      {showUrl ? (
        <p className="mt-2 break-all font-mono text-sm text-amber" style={{ userSelect: "text", WebkitUserSelect: "text" }}>
          {url}
        </p>
      ) : null}
      {copied ? (
        <p
          role="status"
          className="pointer-events-none fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-4 right-4 z-50 mx-auto w-fit max-w-[calc(100%-2rem)] border-2 border-amber bg-panel px-4 py-3 text-center text-sm font-extrabold text-ink"
        >
          Link copied
        </p>
      ) : null}
    </div>
  );
}

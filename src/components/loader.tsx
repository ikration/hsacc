"use client";
import { useEffect, useState } from "react";

/** Husaini Shop logo loader: logo in the centre, a soft pulse, a small moving bar, and a note if it takes long. */
export function BrandLoader({ full = false, skeleton = false }: { full?: boolean; skeleton?: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div role="status" aria-live="polite" className={full ? "flex min-h-dvh flex-col items-center justify-center bg-bg px-6" : "py-6"}>
      <div className="flex flex-col items-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/hs-logo.png" alt="Husaini Shop" width={180} height={87} className="hs-pulse h-auto w-[180px]" />
        <div className="mt-4 h-1 w-28 overflow-hidden rounded-full bg-line">
          <div className="hs-bar h-full w-1/3 rounded-full bg-brand" />
        </div>
        <p className="mt-3 text-sm text-mute">{slow ? "Still loading… your connection or the server is slow. Please wait." : "Loading…"}</p>
      </div>
      {skeleton && (
        <div className="mx-auto mt-8 w-full max-w-5xl space-y-3" aria-hidden>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <div key={i} className="hs-skel h-20 rounded-xl" />)}
          </div>
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="hs-skel h-10 rounded-lg" />)}
        </div>
      )}
    </div>
  );
}

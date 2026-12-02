"use client";
import { useEffect } from "react";
import Link from "next/link";
import { btnPrimary, btnGhost } from "@/components/ui";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <div className="mx-auto max-w-md rounded-xl border border-red-200 bg-white p-6 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/hs-logo.png" alt="Husaini Shop" width={140} height={68} className="mx-auto h-auto w-[140px]" />
      <h1 className="mt-4 text-lg font-semibold">This page could not be loaded</h1>
      <p className="mt-1 text-sm text-mute">Check your internet connection and try again. Nothing you saved earlier is lost.{error.digest ? ` (ref ${error.digest})` : ""}</p>
      <div className="mt-4 flex justify-center gap-2">
        <button type="button" className={btnPrimary} onClick={reset}>Try again</button>
        <Link className={btnGhost} href="/">Dashboard</Link>
      </div>
    </div>
  );
}

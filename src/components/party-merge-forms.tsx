"use client";
import { useState } from "react";
import { ActionForm, Submit } from "./forms";
import { mergeParties, undoMerge } from "@/lib/party-actions";
import { btnDanger, btnGhost, btnPrimary } from "./ui";

type P = { id: number; name: string };

/** Owner picks which record to keep, ticks the confirmation, and merges. Nothing happens without the tick. */
export function MergeForm({ a, b }: { a: P; b: P }) {
  const [open, setOpen] = useState(false);
  const [keep, setKeep] = useState(a.id);
  if (!open)
    return (
      <button type="button" className={btnGhost} onClick={() => setOpen(true)}>
        Same business? Merge…
      </button>
    );
  const into = keep === a.id ? a : b, from = keep === a.id ? b : a;
  return (
    <ActionForm action={mergeParties} className="space-y-2 rounded-[10px] bg-bg p-3 text-sm">
      <input type="hidden" name="from" value={from.id} />
      <input type="hidden" name="into" value={into.id} />
      <div className="font-medium">Keep which name?</div>
      {[a, b].map((x) => (
        <label key={x.id} className="flex items-center gap-2">
          <input type="radio" checked={keep === x.id} onChange={() => setKeep(x.id)} className="h-4 w-4" /> {x.name}
        </label>
      ))}
      <p className="text-mute">
        Every sale, purchase, receipt and payment of “{from.name}” will show under “{into.name}”, and the opening balances are added together. No entry is changed or deleted, and you can undo this from {into.name}&apos;s page.
      </p>
      <label className="flex items-start gap-2">
        <input type="checkbox" name="confirm" className="mt-0.5 h-5 w-5" /> I have checked: these are the same business.
      </label>
      <div className="flex gap-2">
        <Submit className={btnPrimary}>Merge</Submit>
        <button type="button" className={btnGhost} onClick={() => setOpen(false)}>Not now</button>
      </div>
    </ActionForm>
  );
}

export function UndoMergeButton({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className={`${btnDanger} min-h-8! px-2.5! text-xs!`} onClick={() => setOpen(true)}>
        Undo merge
      </button>
    );
  return (
    <ActionForm action={undoMerge} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <Submit className={`${btnDanger} min-h-8! px-2.5! text-xs!`}>Separate them again</Submit>
    </ActionForm>
  );
}

"use client";
import { useState } from "react";
import { ActionForm, Submit } from "./forms";
import { cancelVoucher, reopenDay } from "@/lib/actions";
import { btnDanger, inputCls } from "./ui";

export function CancelForm({ id }: { id: number }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className={btnDanger} onClick={() => setOpen(true)}>
        Cancel entry
      </button>
    );
  return (
    <ActionForm action={cancelVoucher} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="id" value={id} />
      <input name="reason" placeholder="Reason for cancelling" required minLength={3} className={`${inputCls} max-w-xs`} />
      <Submit className={btnDanger}>Confirm cancel</Submit>
    </ActionForm>
  );
}

export function ReopenForm({ date }: { date: string }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className={btnDanger} onClick={() => setOpen(true)}>
        Reopen day
      </button>
    );
  return (
    <ActionForm action={reopenDay} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="date" value={date} />
      <input name="reason" placeholder="Why reopen? e.g. late purchase bill" required minLength={3} className={`${inputCls} max-w-xs`} />
      <Submit className={btnDanger}>Reopen</Submit>
    </ActionForm>
  );
}

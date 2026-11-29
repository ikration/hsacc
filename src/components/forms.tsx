"use client";
import { useActionState, useEffect, useRef, startTransition, useCallback } from "react";
import { useFormStatus } from "react-dom";
import { useRouter } from "next/navigation";
import type { FormState } from "@/lib/actions";
import { btnPrimary } from "./ui";

export function Submit({ children, className = btnPrimary, name, value, busy }: { children: React.ReactNode; className?: string; name?: string; value?: string; busy?: boolean }) {
  const status = useFormStatus();
  const pending = busy ?? status.pending;
  return (
    <button type="submit" disabled={pending} className={className} name={name} value={value}>
      {pending ? "Saving…" : children}
    </button>
  );
}

export function FormMessage({ state }: { state: FormState }) {
  const router = useRouter();
  const goto = state?.goto;
  useEffect(() => {
    if (goto) router.push(goto);
    else if (state?.ok) router.refresh();
  }, [goto, state, router]);
  if (!state) return null;
  if (goto && !state.error) return <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-good">Saved. Opening…</div>;
  if (state.error) return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-bad">{state.error}</div>;
  if (state.ok) return <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-good">{state.ok}</div>;
  return null;
}

/** A simple form bound to a server action, with message display and optional reset on success. */
export function ActionForm({
  action,
  children,
  className = "",
  resetOnOk = false,
}: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  children: React.ReactNode;
  className?: string;
  resetOnOk?: boolean;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (resetOnOk && state?.ok) ref.current?.reset();
  }, [state, resetOnOk]);
  return (
    <form ref={ref} action={formAction} className={className}>
      <div className="mb-2 empty:hidden">
        <FormMessage state={state} />
      </div>
      {children}
    </form>
  );
}

/**
 * Submits a form to a server action without React's automatic form reset, so selects and inputs
 * keep what was typed when the server sends back an error.
 */
export function useKeepForm(action: (fd: FormData) => void) {
  return useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
      startTransition(() => action(fd));
    },
    [action],
  );
}

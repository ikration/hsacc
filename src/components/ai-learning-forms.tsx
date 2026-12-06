"use client";
import { ActionForm, Submit } from "./forms";
import { runLearningAction, approveSuggestionAction, rejectSuggestionAction, setCommandAction, saveLearningSettings } from "@/lib/ai-learning-actions";
import { Field, inputCls, btnGhost, btnDanger, btnPrimary } from "./ui";

/** The learning button: works only when a run is due (checked again on the server). */
export function RunLearningForm({ eligible, label }: { eligible: boolean; label: string }) {
  return (
    <ActionForm action={runLearningAction} className="flex flex-col items-start gap-1">
      {eligible ? (
        <Submit className={btnPrimary}>Analyse &amp; Improve Shop Agent</Submit>
      ) : (
        <button type="button" disabled className={`${btnPrimary} opacity-50`}>
          Analyse &amp; Improve Shop Agent
        </button>
      )}
      <span className="text-[12.5px] text-mute">{label}</span>
    </ActionForm>
  );
}

export function DecideForms({ id, canApprove }: { id: number; canApprove: boolean }) {
  return (
    <div className="flex gap-2">
      {canApprove && (
        <ActionForm action={approveSuggestionAction}>
          <input type="hidden" name="id" value={id} />
          <Submit className={btnPrimary}>Approve</Submit>
        </ActionForm>
      )}
      <ActionForm action={rejectSuggestionAction}>
        <input type="hidden" name="id" value={id} />
        <Submit className={btnGhost}>Reject</Submit>
      </ActionForm>
    </div>
  );
}

export function CommandToggle({ id, active }: { id: number; active: boolean }) {
  return (
    <ActionForm action={setCommandAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="active" value={active ? "0" : "1"} />
      <Submit className={active ? btnDanger : btnGhost}>{active ? "Switch off" : "Switch on (roll back)"}</Submit>
    </ActionForm>
  );
}

export function LearningSettingsForm({ auto, days, gap, instant }: { auto: boolean; days: number; gap: number; instant: boolean }) {
  return (
    <ActionForm action={saveLearningSettings} className="flex flex-wrap items-end gap-3">
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="instant" defaultChecked={instant} className="h-5 w-5" />
        Learn questions straight away: when Gemini understands a question, answer the same wording without AI next time
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" name="auto" defaultChecked={auto} className="h-5 w-5" />
        At each analysis, also approve question phrases that pass every check and were asked 3+ times
      </label>
      <Field label="Days between runs (0 = no wait)">
        <input name="gap" inputMode="numeric" defaultValue={gap} className={`${inputCls} w-28`} />
      </Field>
      <Field label="Keep transcripts for (days)">
        <input name="days" inputMode="numeric" defaultValue={days} className={`${inputCls} w-28`} />
      </Field>
      <Submit className={btnGhost}>Save</Submit>
    </ActionForm>
  );
}

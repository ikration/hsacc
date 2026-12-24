"use client";
import { ActionForm, Submit } from "./forms";
import { saveAiLimit, resetAiCount, setAiEnabled } from "@/lib/ai-limit-actions";
import { Field, inputCls, btnGhost, btnPrimary } from "./ui";

/** Owner: switch the Shop Agent's AI (Gemini) on or off. */
export function AiSwitch({ on }: { on: boolean }) {
  return (
    <ActionForm action={setAiEnabled}>
      <input type="hidden" name="enabled" value={on ? "0" : "1"} />
      <Submit className={on ? btnGhost : btnPrimary}>{on ? "Turn AI off" : "Turn AI on"}</Submit>
    </ActionForm>
  );
}

/** Owner: change the Shop Agent's daily AI limit, or reset today's count. */
export function AiLimitForm({ limit }: { limit: number }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <ActionForm action={saveAiLimit} className="flex items-end gap-2">
        <Field label="AI requests allowed a day">
          <input name="limit" inputMode="numeric" defaultValue={limit} required className={`${inputCls} w-28`} />
        </Field>
        <Submit>Save limit</Submit>
      </ActionForm>
      <ActionForm action={resetAiCount}>
        <Submit className={btnGhost}>Reset today&apos;s count</Submit>
      </ActionForm>
    </div>
  );
}

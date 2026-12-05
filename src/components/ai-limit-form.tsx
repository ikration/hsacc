"use client";
import { ActionForm, Submit } from "./forms";
import { saveAiLimit, resetAiCount } from "@/lib/ai-limit-actions";
import { Field, inputCls, btnGhost } from "./ui";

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

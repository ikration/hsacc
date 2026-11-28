"use client";
import { ActionForm, Submit } from "./forms";
import { saveNarration, saveLedger, saveGroupCount, deleteGroupCount } from "@/lib/actions";
import { Field, inputCls, btnGhost } from "./ui";

type Opt = { id: number; name: string };
const grid = "grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto_auto]";

function GroupChannel({ groups, groupId, channel }: { groups: Opt[]; groupId?: number | null; channel?: string | null }) {
  return (
    <>
      <Field label="Group (optional)">
        <select name="groupId" defaultValue={groupId ?? ""} className={inputCls}>
          <option value="">Any group</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </Field>
      <Field label="Used for">
        <select name="channel" defaultValue={channel ?? ""} className={inputCls}>
          <option value="">Retail and wholesale</option>
          <option value="RETAIL">Retail</option>
          <option value="WHOLESALE">Wholesale</option>
        </select>
      </Field>
    </>
  );
}

export function NarrationForm({ n, groups }: { n?: { id: number; text: string; groupId: number | null; channel: string | null; active: boolean; useCount: number }; groups: Opt[] }) {
  return (
    <ActionForm action={saveNarration} resetOnOk={!n} className={grid}>
      {n && <input type="hidden" name="id" value={n.id} />}
      <Field label={n ? `Narration (used ${n.useCount}×)` : "New narration"} className="col-span-2 sm:col-span-1"><input name="text" defaultValue={n?.text} required className={inputCls} /></Field>
      <GroupChannel groups={groups} groupId={n?.groupId} channel={n?.channel} />
      {n ? (
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="hidden" name="hasActive" value="1" /><input type="checkbox" name="active" defaultChecked={n.active} className="h-5 w-5" />Show</label>
      ) : <span />}
      <Submit className={btnGhost}>{n ? "Save" : "Add"}</Submit>
    </ActionForm>
  );
}

export function LedgerForm({ l, groups }: { l?: { id: number; name: string; groupId: number | null; channel: string | null; active: boolean }; groups: Opt[] }) {
  return (
    <ActionForm action={saveLedger} resetOnOk={!l} className={grid}>
      {l && <input type="hidden" name="id" value={l.id} />}
      <Field label={l ? "Ledger" : "New ledger"} className="col-span-2 sm:col-span-1"><input name="name" defaultValue={l?.name} required className={inputCls} /></Field>
      <GroupChannel groups={groups} groupId={l?.groupId} channel={l?.channel} />
      {l ? (
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="hidden" name="hasActive" value="1" /><input type="checkbox" name="active" defaultChecked={l.active} className="h-5 w-5" />Show</label>
      ) : <span />}
      <Submit className={btnGhost}>{l ? "Save" : "Add"}</Submit>
    </ActionForm>
  );
}

export function GroupCountForm({ groups, today }: { groups: Opt[]; today: string }) {
  return (
    <ActionForm action={saveGroupCount} resetOnOk className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)_auto]">
      <Field label="Group">
        <select name="groupId" required className={inputCls} defaultValue="">
          <option value="" disabled>Choose…</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </Field>
      <Field label="Counted on"><input type="date" name="date" defaultValue={today} max={today} required className={inputCls} /></Field>
      <Field label="Stock value ₹ (at cost)"><input name="value" inputMode="decimal" required className={`${inputCls} text-right`} /></Field>
      <Field label="Note (optional)"><input name="note" placeholder="e.g. full count after Diwali" className={inputCls} /></Field>
      <Submit className={btnGhost}>Save count</Submit>
    </ActionForm>
  );
}

export function DeleteCountForm({ id }: { id: number }) {
  return (
    <ActionForm action={deleteGroupCount}>
      <input type="hidden" name="id" value={id} />
      <Submit className="text-xs text-bad underline">Remove</Submit>
    </ActionForm>
  );
}

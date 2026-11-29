"use client";
import { useActionState, useState } from "react";
import { ActionForm, Submit, FormMessage } from "./forms";
import { saveGroup, assignGroups, importItems } from "@/lib/actions";
import { Field, inputCls, btnGhost } from "./ui";
import { SearchSelect } from "./search-select";
import { useGroups } from "./product-picker";

export function GroupForm({ g }: { g?: { id: number; name: string; active: boolean } }) {
  return (
    <ActionForm action={saveGroup} resetOnOk={!g} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
      {g && <input type="hidden" name="id" value={g.id} />}
      <Field label={g ? "Group name" : "New group"}><input name="name" defaultValue={g?.name} required className={inputCls} placeholder="e.g. Bags" /></Field>
      {g && (
        <Field label="Status" className="hidden sm:block">
          <select name="active" defaultValue={String(g.active)} className={inputCls}><option value="true">Active</option><option value="false">Inactive</option></select>
        </Field>
      )}
      <Submit className={btnGhost}>{g ? "Save" : "Add group"}</Submit>
    </ActionForm>
  );
}

export function AssignForm({ items, groups }: { items: { id: number; name: string; unit: string }[]; groups: { id: number; name: string }[] }) {
  const [state, action] = useActionState(assignGroups, undefined);
  const [sel, setSel] = useState<Record<number, string>>({});
  const groupList = useGroups(groups);
  const [all, setAll] = useState("");
  const rows = Object.entries(sel).filter(([, g]) => g).map(([p, g]) => ({ productId: Number(p), groupId: Number(g) }));
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="data" value={JSON.stringify(rows)} />
      <FormMessage state={state} />
      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-white p-3">
        <Field label="Put all items below in" className="w-56">
          <SearchSelect
            options={groupList}
            value={all === "" ? "" : Number(all)}
            onChange={(g) => (setAll(String(g)), setSel(Object.fromEntries(items.map((i) => [i.id, String(g)]))))}
            placeholder="Search group…"
            ariaLabel="Group for all"
            add={{ kind: "group", label: "group" }}
          />
        </Field>
        <Submit>Save groups ({rows.length})</Submit>
      </div>
      <div className="divide-y divide-line rounded-xl border border-line bg-white">
        {items.map((i) => (
          <div key={i.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className="min-w-0 truncate font-medium">{i.name} <span className="font-normal text-mute">{i.unit}</span></span>
            <SearchSelect
              className="w-52 shrink-0"
              ariaLabel={`Group for ${i.name}`}
              options={groupList}
              value={sel[i.id] ? Number(sel[i.id]) : ""}
              onChange={(g) => setSel((s) => ({ ...s, [i.id]: String(g) }))}
              placeholder="Group…"
              add={{ kind: "group", label: "group" }}
            />
          </div>
        ))}
      </div>
    </form>
  );
}

export function ImportForm() {
  return (
    <ActionForm action={importItems} resetOnOk className="space-y-3">
      <Field label="Paste rows from Excel: Item name, Group, Unit, Code (unit and code optional)">
        <textarea name="rows" rows={12} required className={`${inputCls} font-mono text-sm`} placeholder={"Duffle bag 18in\tBags\tpcs\tBG-01\nKhaad med\tKhaad\tdzn\nNet 4ft\tNet\tdzn"} />
      </Field>
      <p className="text-[13px] text-mute">Groups that don&apos;t exist yet are created. Items whose name or code already exists are skipped, so nothing is duplicated.</p>
      <Submit>Import items</Submit>
    </ActionForm>
  );
}

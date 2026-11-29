"use client";
import { useState } from "react";
import { inputCls, btnPrimary } from "./ui";
import { SearchSelectField } from "./search-select";
import { Icon } from "./icons";

const short = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(2, 4)}`;

/**
 * Date range and filters for a list. On phones it folds into one bar ("01-11-26 – 29-11-26 · Filters")
 * and opens on tap; on bigger screens it is always shown in one row.
 */
export function Filters({ from, to, q, parties, partyId, partyLabel = "Party", extra, hideSearch }: {
  from: string; to: string; q?: string; hideSearch?: boolean; parties?: { id: number; name: string }[]; partyId?: number; partyLabel?: string; extra?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const lbl = "flex flex-col text-[12.5px] font-medium text-mute";
  return (
    <div className="no-print mb-4">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-h-11 w-full items-center gap-2 rounded-[10px] border border-line bg-white px-3 text-sm md:hidden">
        <Icon name="calendar" className="size-[18px] text-mute" />
        <span className="num flex-1 text-left font-medium">{short(from)} – {short(to)}</span>
        <span className="font-semibold text-navy">{open ? "Close" : "Filters"}</span>
      </button>
      <form method="get" className={`${open ? "flex" : "hidden"} mt-2 flex-wrap items-end gap-2 rounded-xl border border-line bg-white p-3 md:mt-0 md:flex md:border-0 md:bg-transparent md:p-0 [&>label]:w-[calc(50%-4px)] md:[&>label]:w-auto`}>
        <label className={lbl}>From<input type="date" name="from" defaultValue={from} className={`${inputCls} mt-1 md:w-40!`} /></label>
        <label className={lbl}>To<input type="date" name="to" defaultValue={to} className={`${inputCls} mt-1 md:w-40!`} /></label>
        {parties && (
          <label className={lbl}>{partyLabel}
            <SearchSelectField name="party" defaultValue={partyId} options={parties} emptyLabel="All" placeholder="All" className="mt-1 md:w-48" ariaLabel={partyLabel} />
          </label>
        )}
        {extra}
        {!hideSearch && <label className={lbl}>Search<input name="q" defaultValue={q} placeholder="No., product, note" className={`${inputCls} mt-1 md:w-48!`} /></label>}
        <button className={`${btnPrimary} min-h-11 w-full md:w-auto`}>Show</button>
      </form>
    </div>
  );
}

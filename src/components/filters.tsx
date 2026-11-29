import { inputCls, btnGhost } from "./ui";
import { SearchSelectField } from "./search-select";

export function Filters({ from, to, q, parties, partyId, partyLabel = "Party", extra, hideSearch }: {
  from: string; to: string; q?: string; hideSearch?: boolean; parties?: { id: number; name: string }[]; partyId?: number; partyLabel?: string; extra?: React.ReactNode;
}) {
  return (
    <form className="no-print mb-3 flex flex-wrap items-end gap-2" method="get">
      <label className="flex flex-col text-[13px] text-mute">From<input type="date" name="from" defaultValue={from} className={`${inputCls} mt-1 w-40!`} /></label>
      <label className="flex flex-col text-[13px] text-mute">To<input type="date" name="to" defaultValue={to} className={`${inputCls} mt-1 w-40!`} /></label>
      {parties && (
        <label className="flex flex-col text-[13px] text-mute">{partyLabel}
          <SearchSelectField name="party" defaultValue={partyId} options={parties} emptyLabel="All" placeholder="All" className="mt-1 w-48" ariaLabel={partyLabel} />
        </label>
      )}
      {extra}
      {!hideSearch && <label className="flex flex-col text-[13px] text-mute">Search<input name="q" defaultValue={q} placeholder="No., product, note" className={`${inputCls} mt-1 w-48!`} /></label>}
      <button className={btnGhost}>Show</button>
    </form>
  );
}

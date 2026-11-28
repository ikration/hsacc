"use client";
import { useMemo, useRef, useState, memo } from "react";
import { inputCls } from "./ui";

export type ProductOpt = { id: number; name: string; code: string | null; unit: string; groupId: number | null; group: string | null; rate?: number; cost?: number; stock?: number };
export type GroupOpt = { id: number; name: string };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Group first, then item. Choosing a group shows only that group's items; typing searches within it
 * (or in all groups if none is chosen). Picking an item fills its group. Items without a group can't be picked.
 */
export const ProductPicker = memo(function ProductPicker({
  products,
  value,
  onChange,
  groups,
}: {
  products: ProductOpt[];
  value: number | "";
  onChange: (id: number | "") => void;
  groups?: GroupOpt[];
}) {
  const selected = value === "" ? undefined : products.find((p) => p.id === value);
  const [groupId, setGroupId] = useState<number | "">(selected?.groupId ?? "");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  const groupList = useMemo(() => {
    if (groups) return groups;
    const m = new Map<number, string>();
    for (const p of products) if (p.groupId) m.set(p.groupId, p.group ?? "");
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [groups, products]);

  const matches = useMemo(() => {
    const t = norm(q);
    const inGroup = groupId === "" ? products : products.filter((p) => p.groupId === groupId);
    const list = t ? inGroup.filter((p) => norm(p.name).includes(t) || (p.code && p.code.toLowerCase().startsWith(t))) : inGroup;
    // names that start with the search first
    return t ? [...list].sort((a, b) => Number(!norm(a.name).startsWith(t)) - Number(!norm(b.name).startsWith(t))).slice(0, 60) : list.slice(0, 60);
  }, [q, groupId, products]);
  const total = groupId === "" ? products.length : products.filter((p) => p.groupId === groupId).length;

  function pick(p: ProductOpt) {
    if (!p.groupId) return;
    setGroupId(p.groupId);
    setQ("");
    setOpen(false);
    onChange(p.id);
  }

  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2" ref={box}>
      <select
        aria-label="Group"
        value={groupId}
        onChange={(e) => {
          const g = e.target.value ? Number(e.target.value) : "";
          setGroupId(g);
          if (selected && selected.groupId !== g) onChange("");
          setOpen(true);
        }}
        className={`${inputCls} ${groupId === "" ? "text-mute" : ""}`}
      >
        <option value="">Group…</option>
        {groupList.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </select>
      <div className="relative">
        <input
          aria-label="Item"
          value={open ? q : selected ? selected.name : q}
          placeholder={groupId === "" ? "Search item…" : "Item in group…"}
          onFocus={() => {
            setOpen(true);
            setHi(0);
          }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setHi(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setHi((h) => Math.min(h + 1, matches.length - 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
            else if (e.key === "Enter" && open && matches[hi]) (e.preventDefault(), pick(matches[hi]));
            else if (e.key === "Escape") setOpen(false);
          }}
          className={`${inputCls} ${!selected && value === "" ? "" : "font-medium"}`}
        />
        {open && (
          <ul className="absolute z-30 mt-1 max-h-72 w-full min-w-56 overflow-auto rounded-lg border border-line bg-white py-1 shadow-lg">
            {matches.length === 0 && <li className="px-3 py-2 text-sm text-mute">No item found{groupId !== "" ? " in this group" : ""}.</li>}
            {matches.map((p, i) => (
              <li
                key={p.id}
                onMouseDown={(e) => (e.preventDefault(), pick(p))}
                className={`flex cursor-pointer items-baseline justify-between gap-2 px-3 py-2 text-sm ${i === hi ? "bg-tint" : ""} ${p.groupId ? "" : "cursor-not-allowed opacity-50"}`}
              >
                <span>
                  {p.name}
                  {p.code && <span className="ml-1 text-xs text-mute">{p.code}</span>}
                </span>
                <span className="shrink-0 text-xs text-mute">{p.groupId ? (groupId === "" ? p.group : p.unit) : "no group"}</span>
              </li>
            ))}
            {total > matches.length && !q && <li className="px-3 py-1.5 text-xs text-mute">Type to search {total} items…</li>}
          </ul>
        )}
      </div>
    </div>
  );
});

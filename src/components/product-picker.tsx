"use client";
import { useMemo, useState, memo } from "react";
import { GroupsProvider, SearchSelect, getCreated, useMerged, type QuickRecord, type SOpt } from "./search-select";

export type ProductOpt = { id: number; name: string; code: string | null; unit: string; groupId: number | null; group: string | null; rate?: number; cost?: number; stock?: number; purchasePrice?: number | null; salePrice?: number | null };
export type GroupOpt = { id: number; name: string };

/** A product added from a "+ Add" popup, in the shape the forms use (its typed selling price is the starting rate). */
export const productFromQuick = (r: QuickRecord): ProductOpt => ({
  id: r.id,
  name: r.name,
  code: r.code ?? null,
  unit: r.unit ?? "pcs",
  groupId: r.groupId ?? null,
  group: r.group ?? null,
  rate: r.salePrice ?? 0,
  cost: r.purchasePrice ?? 0,
  stock: 0,
  purchasePrice: r.purchasePrice ?? null,
  salePrice: r.salePrice ?? null,
});
/** The items from the server plus any added on this page. Forms that look items up by id use this. */
export const useProducts = (products: ProductOpt[]) => useMerged("item", products, productFromQuick);
/** Finds an item by id in the server list or among those just added (safe inside state updaters). */
export function findProduct(products: ProductOpt[], id: number | "") {
  if (id === "") return undefined;
  const p = products.find((x) => x.id === id);
  if (p) return p;
  const r = getCreated("item").find((x) => x.id === id);
  return r ? productFromQuick(r) : undefined;
}
export const useGroups = (groups: GroupOpt[]) => useMerged("group", groups, (r) => ({ id: r.id, name: r.name }));

/**
 * Group first, then item, both searchable. Choosing a group shows only that group's items; typing searches
 * within it (or in all groups if none is chosen). Picking an item fills its group. Items without a group
 * can't be picked. A name that isn't in the list can be added on the spot ("+ Add").
 */
export const ProductPicker = memo(function ProductPicker({
  products: fromServer,
  value,
  onChange,
  groups,
  noAdd,
}: {
  products: ProductOpt[];
  value: number | "";
  onChange: (id: number | "") => void;
  groups?: GroupOpt[];
  noAdd?: boolean;
}) {
  const products = useProducts(fromServer);
  const selected = value === "" ? undefined : products.find((p) => p.id === value);
  const [groupId, setGroupId] = useState<number | "">(selected?.groupId ?? "");
  // follow the item when it's set from outside (e.g. after "+ Add" picks a group of its own)
  const gid = selected?.groupId && selected.groupId !== groupId && value !== "" ? selected.groupId : groupId;

  const derived = useMemo(() => {
    if (groups) return groups;
    const m = new Map<number, string>();
    for (const p of products) if (p.groupId) m.set(p.groupId, p.group ?? "");
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [groups, products]);
  const groupList = useGroups(derived);

  const itemOpts: SOpt[] = useMemo(
    () =>
      (gid === "" ? products : products.filter((p) => p.groupId === gid)).map((p) => ({
        id: p.id,
        name: p.name,
        hint: [p.code, p.groupId ? (gid === "" ? p.group : p.unit) : "no group"].filter(Boolean).join(" · "),
        disabled: !p.groupId,
      })),
    [products, gid],
  );

  return (
    <GroupsProvider groups={groupList}>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
        <SearchSelect
          ariaLabel="Group"
          options={groupList}
          value={gid}
          emptyLabel="All groups"
          placeholder="Group…"
          onChange={(g) => {
            setGroupId(g);
            if (selected && selected.groupId !== g) onChange("");
          }}
          add={noAdd ? undefined : { kind: "group", label: "group" }}
        />
        <SearchSelect
          ariaLabel="Item"
          options={itemOpts}
          value={value}
          placeholder={gid === "" ? "Search item…" : "Item in group…"}
          onChange={(id) => {
            const p = products.find((x) => x.id === id);
            if (p?.groupId) setGroupId(p.groupId);
            onChange(id);
          }}
          add={noAdd ? undefined : { kind: "item", label: "item", defaults: gid === "" ? undefined : { groupId: gid }, onAdded: (r) => r.groupId && setGroupId(r.groupId) }}
        />
      </div>
    </GroupsProvider>
  );
});

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api, type Item } from "./api";
import { dateText, money, moneyShort, nice, qtyText } from "./format";
import { WhatsAppButton } from "./share";
import { Icon } from "./icons";
import { Empty, PullScroll, Spinner, useBack } from "./ui";

/** One item's stock in hand today, as /stock sends it (portals from app 1.0.31). */
type StockItem = { id: number; name: string; code: string | null; unit: string; groupId: number | null; group: string; stock: number; lowAt: number; value: number; low: boolean; active?: boolean };
type StockAnswer = { date: string; groups: { id: number; name: string }[]; items: StockItem[] };

const CACHE = "hs_stock_cache";
const STEP = 60; // rows drawn at a time; "Show more" adds the next lot, so long lists stay quick

export type Show = "all" | "low" | "short" | "out" | "in";
const SHOW: [Show, string][] = [
  ["all", "All"],
  ["low", "Low stock"],
  ["short", "Below zero"],
  ["out", "Out of stock"],
  ["in", "In stock"],
];
type Sort = "name" | "qty";

const isOut = (i: StockItem) => i.stock <= 0;
const isShort = (i: StockItem) => i.stock < 0;
const isLow = (i: StockItem) => i.low || i.stock < 0;
/** red below zero or at zero (out of stock), orange at or under the item's low-stock level */
const level = (i: StockItem) => (i.stock < 0 ? "short" : i.stock === 0 ? "zero" : i.low ? "low" : "ok");

function readCache(): StockAnswer | null {
  try {
    const v = localStorage.getItem(CACHE);
    return v ? (JSON.parse(v) as StockAnswer) : null;
  } catch {
    return null;
  }
}

/** Inventory: stock in hand for every item, with instant search, low / out-of-stock filters and groups. */
export function Inventory({ active, start = "all", onClose }: { active: boolean; start?: Show; onClose: () => void }) {
  // the last list is shown at once while the fresh one loads
  const [data, setData] = useState<StockAnswer | null>(readCache);
  const [fresh, setFresh] = useState(false);
  const [err, setErr] = useState("");
  // an older portal has no /stock yet: search the item list on the server instead (50 at a time)
  const [legacy, setLegacy] = useState(false);
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q);
  const [show, setShow] = useState<Show>(start);
  const [group, setGroup] = useState<number | null>(null);
  const [sort, setSort] = useState<Sort>(start === "all" ? "name" : "qty") // from the stock bar on Home: lowest first;
  const [limit, setLimit] = useState(STEP);
  const [open, setOpen] = useState<StockItem | null>(null);
  const seq = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  useBack(active && !open, onClose);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setErr("");
    try {
      const r = await api<StockAnswer>("/stock", { timeoutMs: 40000 });
      if (n !== seq.current) return;
      setData(r);
      setFresh(true);
      setLegacy(false);
      try {
        localStorage.setItem(CACHE, JSON.stringify(r));
      } catch {
        /* storage full: the list still shows */
      }
    } catch (e) {
      if (n !== seq.current) return;
      if ((e as { status?: number }).status === 404) setLegacy(true);
      else setErr((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  // older portal: server search through /items
  const [legacyItems, setLegacyItems] = useState<StockItem[] | null>(null);
  useEffect(() => {
    if (!legacy) return;
    let gone = false;
    api<{ items: Item[] }>(`/items?for=sale&q=${encodeURIComponent(dq.trim())}`)
      .then((r) => !gone && setLegacyItems(r.items.map((i) => ({ id: i.id, name: i.name, code: i.code, unit: i.unit, groupId: i.groupId, group: i.group, stock: i.stock, lowAt: 0, value: 0, low: false }))))
      .catch((e) => !gone && setErr((e as Error).message));
    return () => {
      gone = true;
    };
  }, [legacy, dq]);

  const items = legacy ? legacyItems : (data?.items ?? null);
  const groups = useMemo(() => {
    if (!legacy && data) return data.groups;
    const m = new Map<number, string>();
    for (const i of items ?? []) if (i.groupId != null) m.set(i.groupId, i.group);
    return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [legacy, data, items]);

  // counts for the figures and chips come from the whole list (or the chosen group)
  const inGroup = useMemo(() => (items ?? []).filter((i) => group === null || i.groupId === group), [items, group]);
  const counts = useMemo(() => {
    let low = 0, short = 0, out = 0, value = 0;
    for (const i of inGroup) {
      if (isLow(i)) low++;
      if (isShort(i)) short++;
      if (isOut(i)) out++;
      value += i.value;
    }
    return { all: inGroup.length, low, short, out, in: inGroup.length - out, value };
  }, [inGroup]);

  const shown = useMemo(() => {
    const words = legacy ? [] : dq.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out = inGroup.filter((i) => {
      if (show === "low" && !isLow(i)) return false;
      if (show === "short" && !isShort(i)) return false;
      if (show === "out" && !isOut(i)) return false;
      if (show === "in" && isOut(i)) return false;
      if (!words.length) return true;
      const hay = (i.name + " " + (i.code ?? "") + " " + i.group).toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    if (sort === "qty") out.sort((a, b) => a.stock - b.stock || a.name.localeCompare(b.name));
    return out;
  }, [inGroup, show, dq, sort, legacy]);
  useEffect(() => setLimit(STEP), [dq, show, group, sort]);

  const loading = !items && !err;
  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <div className="bar-t">
            <h1>Inventory</h1>
            <small>{legacy ? "Stock in hand" : fresh ? "Stock in hand now" : data ? "Updating…" : "Stock in hand"}</small>
          </div>
          <WhatsAppButton q={{ doc: "stock", group: group ?? undefined, q: dq.trim() || undefined, show: show === "low" ? "low" : undefined }} title="Stock report" />
          <button type="button" className="icon-btn" aria-label={sort === "qty" ? "Sort A to Z" : "Sort by lowest stock first"} title="Sort" onClick={() => setSort((s) => (s === "qty" ? "name" : "qty"))}>
            <span className="inv-sort">{sort === "qty" ? "Qty ↑" : "A–Z"}</span>
          </button>
        </header>
        <PullScroll onRefresh={load}>
          <div className="inv-search">
            <span className="inv-search-i" aria-hidden>
              <Icon name="search" size={19} />
            </span>
            <input ref={searchRef} className="input search" type="search" placeholder="Search item name or code" value={q} onChange={(e) => setQ(e.target.value)} enterKeyHint="search" aria-label="Search items" />
            {q && (
              <button type="button" className="inv-clear" aria-label="Clear search" onClick={() => (setQ(""), searchRef.current?.focus())}>
                <Icon name="close" size={18} />
              </button>
            )}
          </div>

          {items && !legacy && (
            <div className="panel figs inv-figs">
              <button type="button" className={"fig-btn" + (show === "all" ? " on" : "")} onClick={() => setShow("all")}>
                <div className="fig-l">Items</div>
                <div className="fig-v">{counts.all}</div>
              </button>
              <button type="button" className={"fig-btn" + (show === "low" ? " on" : "")} onClick={() => setShow("low")}>
                <div className="fig-l">Low stock</div>
                <div className={"fig-v" + (counts.low ? " t-warn" : "")}>{counts.low}</div>
              </button>
              <button type="button" className={"fig-btn" + (show === "out" ? " on" : "")} onClick={() => setShow("out")}>
                <div className="fig-l">Out of stock</div>
                <div className={"fig-v" + (counts.out ? " t-bad" : "")}>{counts.out}</div>
              </button>
              <div>
                <div className="fig-l">Stock value</div>
                <div className="fig-v">{moneyShort(Math.round(counts.value))}</div>
              </div>
            </div>
          )}

          <div className="pad inv-filters">
            <div className="chips scroll-x">
              {SHOW.map(([k, l]) => (
                <button key={k} type="button" className={"chip-btn" + (show === k ? " on" : "")} onClick={() => setShow(k)}>
                  {l}
                  {items && !legacy && <span className="inv-n">{counts[k]}</span>}
                </button>
              ))}
            </div>
            {groups.length > 1 && (
              <div className="chips scroll-x">
                <button type="button" className={"chip-btn" + (group === null ? " on" : "")} onClick={() => setGroup(null)}>
                  All groups
                </button>
                {groups.map((g) => (
                  <button key={g.id} type="button" className={"chip-btn" + (group === g.id ? " on" : "")} onClick={() => setGroup(group === g.id ? null : g.id)}>
                    {nice(g.name)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {legacy && <div className="pad"><div className="hint">Showing up to 50 items: search to find others. Update the portal for the full stock list with low-stock alerts.</div></div>}
          {err && (
            <div className="pad" style={{ marginTop: 12 }}>
              <div className="error-box">
                {err}{" "}
                <button type="button" className="link" onClick={load}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {loading && <Spinner />}
          {items && shown.length === 0 && (
            <Empty
              title={dq ? "No item found" : show === "low" ? "Nothing is low" : show === "short" ? "Nothing is below zero" : show === "out" ? "Nothing is out of stock" : "No items"}
              text={dq ? "Check the spelling, or try part of the name or the code." : show === "low" ? "Set a low-stock level on an item in the portal to see it here when it runs low." : undefined}
            />
          )}

          {shown.length > 0 && (
            <>
              <div className="inv-head">
                <span>{shown.length === 1 ? "1 item" : `${shown.length} items`}</span>
                <span>In stock</span>
              </div>
              <ul className="list inv-list">
                {shown.slice(0, limit).map((i) => {
                  const lv = level(i);
                  return (
                    <li key={i.id}>
                      <button type="button" className={"inv-row lv-" + lv} onClick={() => setOpen(i)}>
                      <div className="inv-main">
                        <b>{nice(i.name)}</b>
                        <small>
                          {[i.code, nice(i.group)].filter(Boolean).join(" · ")}
                          {lv === "low" && <span className="inv-tag low">Low{i.lowAt > 0 ? ` · min ${qtyText(i.lowAt)}` : ""}</span>}
                          {lv === "short" && <span className="inv-tag short">Below zero</span>}
                          {lv === "zero" && <span className="inv-tag zero">Out of stock</span>}
                        </small>
                      </div>
                      <div className="inv-qty">
                        <b>{qtyText(i.stock)}</b>
                        <small>{i.unit}</small>
                      </div>
                      <span className="inv-chev" aria-hidden>
                        <Icon name="chevron" size={16} />
                      </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {shown.length > limit && (
                <div className="pad" style={{ marginTop: 12 }}>
                  <button type="button" className="btn ghost block" onClick={() => setLimit((n) => n + STEP * 2)}>
                    Show more ({shown.length - limit} left)
                  </button>
                </div>
              )}
              <div className="foot-note">Pull down to refresh. Low stock uses each item's low-stock level from the portal.</div>
            </>
          )}
        </PullScroll>
      </div>
      {open && <ItemView item={open} active={active} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** One item, as /stock/:id sends it (portals from app 1.0.32). */
type ItemDetail = {
  id: number;
  name: string;
  code: string | null;
  unit: string;
  group: string;
  stock: number;
  value: number;
  avgCost: number;
  lowAt: number;
  low: boolean;
  lastPurchase: { rate: number; date: string; party: string | null } | null;
  lastSale: { rate: number; date: string; party: string | null } | null;
  entries: { id: number; number: string; type: string; label: string; date: string; party: string | null; change: number; rate: number | null }[];
};

/** Tapped item: stock now, value, prices and the latest entries that moved it. */
function ItemView({ item, active, onClose }: { item: StockItem; active: boolean; onClose: () => void }) {
  const [d, setD] = useState<ItemDetail | null>(null);
  const [err, setErr] = useState("");
  const [old, setOld] = useState(false);
  useBack(active, onClose);
  const load = useCallback(async () => {
    setErr("");
    try {
      setD(await api<ItemDetail>(`/stock/${item.id}`));
    } catch (e) {
      if ((e as { status?: number }).status === 404) setOld(true);
      else setErr((e as Error).message);
    }
  }, [item.id]);
  useEffect(() => {
    load();
  }, [load]);

  // the list's figures show at once; the detail fills in the rest
  const stock = d?.stock ?? item.stock;
  const lowAt = d?.lowAt ?? item.lowAt;
  const lv = level({ ...item, stock, low: d?.low ?? item.low });
  const unit = item.unit;
  return (
    <div className="layer">
      <div className="screen">
        <header className="bar">
          <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
            <Icon name="back" size={24} />
          </button>
          <div className="bar-t">
            <h1 className="ellipsis">{nice(item.name)}</h1>
            <small>{[item.code, nice(item.group)].filter(Boolean).join(" · ") || "Item"}</small>
          </div>
          <WhatsAppButton q={{ doc: "product", id: item.id }} title={`Stock movement: ${nice(item.name)}`} />
        </header>
        <PullScroll onRefresh={load}>
          <div className={"panel inv-hero lv-" + lv}>
            <div className="fig-l">In stock now</div>
            <div className="inv-hero-q">
              <b>{qtyText(stock)}</b> <span>{unit}</span>
            </div>
            <div className="inv-hero-s">
              {lv === "short" && <span className="inv-tag short">Below zero: count and adjust in the portal</span>}
              {lv === "zero" && <span className="inv-tag zero">Out of stock</span>}
              {lv === "low" && <span className="inv-tag low">Low stock</span>}
              {lv === "ok" && <span className="inv-tag ok">In stock</span>}
              <span>{lowAt > 0 ? `Low-stock level ${qtyText(lowAt)} ${unit}` : "No low-stock level set"}</span>
            </div>
          </div>

          {d && (
            <div className="panel figs" style={{ marginTop: 10 }}>
              <div>
                <div className="fig-l">Stock value</div>
                <div className="fig-v">{moneyShort(Math.round(d.value))}</div>
              </div>
              <div>
                <div className="fig-l">Avg cost / {unit}</div>
                <div className="fig-v">{money(d.avgCost)}</div>
              </div>
              <div>
                <div className="fig-l">Last purchase rate</div>
                <div className="fig-v">{d.lastPurchase ? money(d.lastPurchase.rate) : "–"}</div>
                {d.lastPurchase && <div className="fig-s">{[dateText(d.lastPurchase.date), d.lastPurchase.party && nice(d.lastPurchase.party)].filter(Boolean).join(" · ")}</div>}
              </div>
              <div>
                <div className="fig-l">Last sale rate</div>
                <div className="fig-v">{d.lastSale ? money(d.lastSale.rate) : "–"}</div>
                {d.lastSale && <div className="fig-s">{[dateText(d.lastSale.date), d.lastSale.party && nice(d.lastSale.party)].filter(Boolean).join(" · ")}</div>}
              </div>
            </div>
          )}

          {err && (
            <div className="pad" style={{ marginTop: 12 }}>
              <div className="error-box">
                {err}{" "}
                <button type="button" className="link" onClick={load}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {old && <div className="pad" style={{ marginTop: 12 }}><div className="hint">Update the portal to see this item's prices and entries.</div></div>}
          {!d && !err && !old && <Spinner />}

          {d && (
            <>
              <div className="inv-head">
                <span>Latest entries</span>
                <span>Stock change</span>
              </div>
              {d.entries.length === 0 ? (
                <Empty title="No entries yet" text="Purchases, sales and adjustments of this item will show here." />
              ) : (
                <ul className="list inv-list">
                  {d.entries.map((e, n) => (
                    <li key={e.id + "-" + n} className="inv-entry">
                      <div className="inv-main">
                        <b>
                          {e.label} <span className="inv-num">{e.number}</span>
                        </b>
                        <small>{[dateText(e.date), e.party && nice(e.party), e.rate != null && e.rate > 0 ? `@ ${money(e.rate)}` : null].filter(Boolean).join(" · ")}</small>
                      </div>
                      <div className={"inv-change " + (e.change > 0 ? "t-in" : e.change < 0 ? "t-out" : "")}>
                        {e.change > 0 ? "+" : ""}
                        {qtyText(e.change)}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <div className="foot-note">The latest 30 entries. The full day-by-day movement is on the portal's Stock page.</div>
            </>
          )}
        </PullScroll>
      </div>
    </div>
  );
}

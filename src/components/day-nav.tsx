"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useTransition } from "react";
import { Icon } from "./icons";

/** Previous day, date and next day in one control. Picking a date opens that day. */
export function DayNav({ base, date, prev, next, max }: { base: string; date: string; prev: string; next?: string; max: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const typing = useRef(false);
  const go = (v: string) => {
    if (v >= "2000-01-01" && v <= max && v !== date) start(() => router.push(`${base}/${v}`));
  };
  const arrow = "flex w-11 items-center justify-center text-mute transition-colors hover:bg-bg hover:text-ink";
  return (
    <div className={`flex h-11 overflow-hidden rounded-[10px] border border-line bg-white focus-within:border-navy ${busy ? "opacity-60" : ""}`}>
      <Link href={`${base}/${prev}`} aria-label="Previous day" title="Previous day" className={arrow}><Icon name="back" className="size-[18px]" /></Link>
      <input
        key={date}
        type="date"
        aria-label="Date"
        defaultValue={date}
        max={max}
        // a date picked from the calendar opens at once; one typed on the keyboard waits for Enter,
        // because every key press gives a different (half-typed) date
        onPointerDown={() => (typing.current = false)}
        onKeyDown={(e) => {
          typing.current = e.key !== "Enter";
          if (e.key === "Enter") go(e.currentTarget.value);
        }}
        onChange={(e) => {
          if (!typing.current) go(e.target.value);
        }}
        className="min-w-0 border-x border-line bg-white px-3 font-medium outline-none"
      />
      {next ? (
        <Link href={`${base}/${next}`} aria-label="Next day" title="Next day" className={arrow}><Icon name="chevron" className="size-[18px]" /></Link>
      ) : (
        <span aria-hidden className="flex w-11 items-center justify-center text-[#d0d5dd]"><Icon name="chevron" className="size-[18px]" /></span>
      )}
    </div>
  );
}

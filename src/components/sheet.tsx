"use client";
import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";

/** A popup: slides up from the bottom on phones, centred on bigger screens. Esc or tapping outside closes it. */
export function Sheet({ open, title, onClose, children, footer, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector("[data-qa-open]") && onClose();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="hs-fade fixed inset-0 z-40 flex items-end justify-center bg-black/35 sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`hs-sheet flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-white sm:rounded-2xl ${wide ? "sm:max-w-2xl" : "sm:max-w-lg"}`}>
        <div className="flex items-center justify-between px-5 pt-4 pb-2">
          <h2 className="text-[17px] font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="-mr-2 flex size-9 items-center justify-center rounded-full text-mute hover:bg-bg">
            <Icon name="close" className="size-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-5">{children}</div>
        {footer && <div className="border-t border-line px-5 pt-3 pb-[calc(12px+env(safe-area-inset-bottom,0px))]">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

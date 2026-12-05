import { createContext, useContext } from "react";
import { Icon } from "./icons";

/** Opens the More menu (secondary modules) from a screen header. */
export const MoreCtx = createContext<() => void>(() => {});

export function MoreButton({ label }: { label?: boolean }) {
  const open = useContext(MoreCtx);
  return (
    <button type="button" className={"icon-btn more-btn" + (label ? " labelled" : "")} aria-label="More: reports, parties, inventory and settings" title="More" onClick={open}>
      <Icon name="more" size={21} />
      {label && <span>More</span>}
    </button>
  );
}

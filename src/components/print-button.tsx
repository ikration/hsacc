"use client";
import { btnGhost } from "./ui";
export function PrintButton() {
  return <button type="button" className={btnGhost} onClick={() => window.print()}>Print / PDF</button>;
}

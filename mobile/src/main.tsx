import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { UiProvider } from "./ui";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <UiProvider>
      <App />
    </UiProvider>
  </StrictMode>,
);

// Hide the bottom bar while the keyboard is open, so it doesn't sit on top of the form.
const vv = window.visualViewport;
if (vv) {
  const full = { h: window.innerHeight };
  const check = () => {
    full.h = Math.max(full.h, vv.height);
    document.body.classList.toggle("kb", full.h - vv.height > 150);
  };
  vv.addEventListener("resize", check);
  window.addEventListener("orientationchange", () => (full.h = 0));
}

// Keep the field being typed in visible above the keyboard (forms, sheets, statement dates).
document.addEventListener("focusin", (e) => {
  const el = e.target as HTMLElement | null;
  if (!el || !el.matches("input, textarea, select")) return;
  // wait for the keyboard to open and the page to resize
  setTimeout(() => {
    if (document.activeElement === el) el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, 350);
});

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

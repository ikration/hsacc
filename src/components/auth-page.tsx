import Image from "next/image";

/*
  Login / setup page. A navy backdrop with the shop's goods drawn as thin line icons
  (bags, backpack, duffle, fabric roll, tiffin, price tag, rupee coin, bill) drifting
  slowly behind a white card. CSS-only (transform/opacity), so it stays light on phones;
  it stands still for people who ask for reduced motion. Styles: .auth-* in globals.css.
*/

const s = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const GOODS: Record<string, React.ReactNode> = {
  bag: (
    <g {...s}>
      <path d="M10 18h28l-2.5 24h-23z" />
      <path d="M17 18v-4a7 7 0 0 1 14 0v4" />
      <path d="M19 26h10" strokeDasharray="2 2.5" />
    </g>
  ),
  backpack: (
    <g {...s}>
      <rect x="12" y="13" width="24" height="29" rx="7" />
      <path d="M19 13v-2.5a5 5 0 0 1 10 0V13" />
      <rect x="17" y="27" width="14" height="10" rx="2.5" />
      <path d="M17 31h14" />
    </g>
  ),
  duffle: (
    <g {...s}>
      <path d="M7 22h34a3 3 0 0 1 3 3v10a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6V25a3 3 0 0 1 3-3z" />
      <path d="M16 22c0-6 3-9 8-9s8 3 8 9" />
      <path d="M4 30h40" strokeDasharray="2 2.5" />
      <circle cx="24" cy="30" r="2" />
    </g>
  ),
  roll: (
    <g {...s}>
      <ellipse cx="14" cy="20" rx="5" ry="9" />
      <path d="M14 11h20a5 9 0 0 1 0 18H14" />
      <ellipse cx="14" cy="20" rx="1.6" ry="3" />
      <path d="M34 29v11l-5-3-5 3V29" />
    </g>
  ),
  tiffin: (
    <g {...s}>
      <path d="M17 13a7 4 0 0 1 14 0" />
      <path d="M24 9V7" />
      <rect x="13" y="13" width="22" height="9" rx="2.5" />
      <rect x="13" y="22" width="22" height="9" rx="2.5" />
      <rect x="13" y="31" width="22" height="9" rx="2.5" />
      <path d="M11 17v20M37 17v20" />
    </g>
  ),
  tag: (
    <g {...s}>
      <path d="M24 6h16a2 2 0 0 1 2 2v16L23 43a2 2 0 0 1-2.8 0L5 27.8a2 2 0 0 1 0-2.8z" />
      <circle cx="34" cy="14" r="2.6" />
      <path d="M17 22h9M17 26h9M21 22c3 0 4 1.5 4 3s-1.5 3-4 3h-2l6 6" />
    </g>
  ),
  coin: (
    <g {...s}>
      <circle cx="24" cy="24" r="16" />
      <circle cx="24" cy="24" r="12" strokeDasharray="1.5 3" />
      <path d="M18 18h12M18 23h12M22 18c4 0 6 1.8 6 4.5S25.5 27 22 27h-3l8 8" />
    </g>
  ),
  bill: (
    <g {...s}>
      <path d="M12 6h24v36l-4-3-4 3-4-3-4 3-4-3-4 3z" />
      <path d="M17 14h14M17 20h14M17 26h8M28 32h3" />
    </g>
  ),
};

// Where each item sits, its size, drift duration/delay and tint. o = shown on phones too.
const ITEMS: { k: string; x: string; y: string; size: number; d: number; delay: number; r: number; orange?: boolean; o?: boolean }[] = [
  { k: "bag", x: "6%", y: "12%", size: 64, d: 15, delay: 0, r: -8, o: true },
  { k: "coin", x: "22%", y: "70%", size: 44, d: 11, delay: -3, r: 10, orange: true, o: true },
  { k: "roll", x: "12%", y: "42%", size: 70, d: 18, delay: -6, r: 6 },
  { k: "tiffin", x: "4%", y: "80%", size: 58, d: 16, delay: -9, r: -4 },
  { k: "tag", x: "30%", y: "18%", size: 46, d: 13, delay: -2, r: 14, orange: true, o: true },
  { k: "backpack", x: "82%", y: "8%", size: 66, d: 17, delay: -5, r: 7, o: true },
  { k: "duffle", x: "74%", y: "74%", size: 78, d: 19, delay: -1, r: -5, o: true },
  { k: "bill", x: "90%", y: "44%", size: 50, d: 14, delay: -7, r: 9 },
  { k: "coin", x: "66%", y: "30%", size: 34, d: 10, delay: -4, r: -12, orange: true },
  { k: "bag", x: "88%", y: "86%", size: 42, d: 12, delay: -8, r: 12, orange: true, o: true },
  { k: "tag", x: "70%", y: "52%", size: 36, d: 15, delay: -10, r: -16 },
  { k: "roll", x: "38%", y: "86%", size: 48, d: 17, delay: -12, r: -6 },
];

export function AuthPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="auth-scene flex min-h-screen items-center justify-center p-4">
      <div className="auth-glow" aria-hidden />
      <div className="auth-goods" aria-hidden>
        {ITEMS.map((it, i) => (
          <span
            key={i}
            className={`auth-good${it.orange ? " orange" : ""}${it.o ? "" : " wide"}`}
            style={{ left: it.x, top: it.y, width: it.size, height: it.size, animationDuration: `${it.d}s`, animationDelay: `${it.delay}s`, ["--r" as string]: `${it.r}deg` }}
          >
            <svg viewBox="0 0 48 48" width="100%" height="100%">{GOODS[it.k]}</svg>
          </span>
        ))}
      </div>
      <div className="auth-card relative w-full max-w-sm rounded-2xl bg-white p-6">
        <Image src="/hs-logo.png" alt="Husaini Shop" width={634} height={308} className="auth-logo mx-auto mb-4 h-auto w-48" priority />
        <h1 className="mb-4 text-center text-lg font-semibold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

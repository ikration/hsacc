// Approximate name matching for the Shop Agent: finds "Sada Medium" from "sada med", "saada medium",
// "sadamed", "medium sada" or "सादा मेड". Spelling, spacing, word order, short forms, double letters,
// Hindi script and small typos are all tolerated. Pure functions, no database.

const V: Record<string, string> = { "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u", "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o" };
const M: Record<string, string> = { "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o" };
const C: Record<string, string> = {
  "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "n", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "n",
  "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
  "प": "p", "फ": "f", "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh",
  "ष": "sh", "स": "s", "ह": "h", "ळ": "l",
};
const NUKTA: Record<string, string> = { "क": "q", "ख": "kh", "ग": "g", "ज": "z", "ड": "r", "ढ": "rh", "फ": "f" };
const DIGIT = "०१२३४५६७८९";

/** Hindi (Devanagari) to rough Roman letters: "सादा मेड" → "sada med". Other text is unchanged. */
export function translit(s: string): string {
  if (!/[ऀ-ॿ]/.test(s)) return s;
  let out = "";
  const ch = [...s];
  for (let i = 0; i < ch.length; i++) {
    const c = ch[i];
    if (C[c]) {
      let base = C[c];
      let j = i + 1;
      if (ch[j] === "़") {
        base = NUKTA[c] ?? base;
        j++;
      }
      out += base;
      const next = ch[j];
      if (next === "्") j++;
      else if (next && M[next]) {
        out += M[next];
        j++;
      } else if (next && (C[next] || next === "ं" || next === "ँ")) out += "a"; // inherent vowel inside a word
      // at the end of a word the inherent vowel is not said ("मेड" = "med")
      i = j - 1;
    } else if (V[c]) out += V[c];
    else if (M[c]) out += M[c];
    else if (c === "ं" || c === "ँ") out += "n";
    else if (c === "ः") out += "h";
    else if (DIGIT.includes(c)) out += String(DIGIT.indexOf(c));
    else if (c === "्" || c === "़") continue;
    else out += c;
  }
  return out;
}

/** A word as it sounds: "Saada" = "sada", "Bhai" = "bai", "Kharcha" = "karca", "Phenyl" = "fenil". */
export function sound(w: string): string {
  return translit(w)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/q/g, "k")
    .replace(/w/g, "v")
    .replace(/z/g, "j")
    .replace(/ee/g, "i")
    .replace(/oo/g, "u")
    .replace(/([bcdgjklmnprstv])h/g, "$1")
    .replace(/y$/g, "i")
    .replace(/(.)\1+/g, "$1");
}

// words that are said around a name but are not part of it
const FILLER = new Set(["wala", "wale", "wali", "vala", "vale", "vali", "ka", "ki", "ke", "the", "a", "an", "item", "maal", "mal", "saman", "samaan", "product", "naam", "name", "bhai", "ji", "sahab", "saab", "seth"]);
// short forms used on bills
const SHORT: Record<string, string> = { med: "medium", mdm: "medium", lg: "large", lrg: "large", sm: "small", sml: "small", xl: "extra large", pkt: "packet", pk: "pack", blk: "black", wht: "white", grn: "green", rd: "red", blu: "blue", ltr: "litre", lit: "litre", kg: "kg", gm: "gram", gms: "gram", pcs: "piece", pc: "piece", dz: "dozen", doz: "dozen", no: "number", sz: "size", reg: "regular", std: "standard", spl: "special", dbl: "double", sgl: "single" };

const wordsOf = (s: string) =>
  translit(s)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8);

function edit(a: string, b: string, max: number) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** A word's consonants, which survive the many ways Hindi vowels get written: "midiyam" and "medium" → "mdm". */
export const skeleton = (w: string) => (w ? w[0] + w.slice(1).replace(/[aeiouy]/g, "") : "");

/** How one said word matches one word of a name: 1 the same, less for a short form, a prefix or a typo, 0 none. */
function wordMatch(q: string, n: string): number {
  if (q === n) return 1;
  if (q.length >= 2 && n.startsWith(q)) return q.length >= 3 ? 0.85 : 0.6; // "med" → "medium"
  if (n.length >= 3 && q.startsWith(n)) return 0.7;
  const max = n.length >= 7 ? 2 : n.length >= 4 ? 1 : 0;
  if (max && edit(q, n, max) <= max) return 0.7;
  const sq = skeleton(q), sn = skeleton(n);
  if (sq === sn && sq.length >= 3) return 0.7;
  if (sq === sn && sq.length === 2 && q.length >= 3) return 0.6;
  return 0;
}

/**
 * 0 to 100: how well a name matches what was said. 100 for the same name; high when every said word
 * is in the name (in any order, spelled roughly); 0 when nothing matches.
 */
export function fuzzyScore(name: string, said: string): number {
  const qWords = wordsOf(said).filter((w) => !FILLER.has(w));
  if (!qWords.length) return 0;
  const nWords = wordsOf(name);
  const nSound = nWords.map(sound);
  const nKey = nSound.join("");
  const qKey = qWords.map(sound).join("");
  if (!qKey) return 0;
  if (nKey === qKey) return 100;
  let total = 0;
  for (const w of qWords) {
    const expanded = SHORT[w] ? SHORT[w].split(" ").map(sound) : null;
    const s = sound(w);
    let best = 0;
    for (const n of nSound) best = Math.max(best, wordMatch(s, n), expanded ? (expanded.every((e) => nSound.includes(e)) ? 0.95 : 0) : 0);
    if (!best && s.length >= 3 && nKey.includes(s)) best = 0.6; // "sadamed" style, words run together
    total += best;
  }
  if (!total && qKey.length >= 4 && nKey.includes(qKey)) return 55;
  const cover = total / qWords.length; // how much of what was said was found
  if (cover < 0.5) return 0;
  const extra = Math.max(0, nWords.length - qWords.length); // name words not said
  return Math.round(Math.min(95, cover * 80 + (cover === 1 ? 10 : 0) - extra * 2 + (nKey.startsWith(qKey) ? 5 : 0)));
}

/** Every number said is in the name as it is: "Traders 8" is not "Traders 80", "bag 24" is not "bag 240". */
export function numbersFit(name: string, said: string): boolean {
  const has: string[] = translit(name).match(/\d+/g) ?? [];
  return (translit(said).match(/\d+/g) ?? []).every((n) => has.includes(n));
}

/** Loose similarity (0 to 1) of whole names by letter pairs, for "did you mean" when nothing matches. */
export function looseSimilarity(a: string, b: string): number {
  return Math.max(dice(a, b, sound), dice(a, b, (w) => skeleton(sound(w))));
}

function dice(a: string, b: string, key: (w: string) => string): number {
  const pairs = (s: string) => {
    const k = wordsOf(s).map(key).join(" ");
    const out: string[] = [];
    for (let i = 0; i < k.length - 1; i++) if (k[i] !== " " && k[i + 1] !== " ") out.push(k.slice(i, i + 2));
    return out;
  };
  const x = pairs(a), y = pairs(b);
  if (!x.length || !y.length) return 0;
  const pool = [...y];
  let hit = 0;
  for (const p of x) {
    const i = pool.indexOf(p);
    if (i >= 0) {
      hit++;
      pool.splice(i, 1);
    }
  }
  return (2 * hit) / (x.length + y.length);
}

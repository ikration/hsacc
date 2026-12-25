// Reading a question without AI, part 1: spelling and dates. Pure functions, no database.
//   normalise(): common spellings and Hindi (Devanagari) question words as the one form the rules know;
//   takePeriod(): the dates a question asks about ("15 december", "1 se 10 tarikh", "pichhle 30 din",
//   "is saal", "parso"), and the question without them.
import { addDays, isDateStr, monthEnd, monthStart, todayStr } from "../dates";
import { translit } from "./match";

// Hindi words of shop questions; any other Hindi word (a name) is written in Roman letters by sound
const HINDI: Record<string, string> = Object.fromEntries(
  `आज:aaj कल:kal परसों:parso परसो:parso कितना:kitna कितनी:kitni कितने:kitne है:hai हैं:hain था:tha थी:thi थे:the हुआ:hua हुई:hui हुए:hue का:ka की:ki के:ke को:ko से:se ने:ne में:mein मे:mein पर:par पे:pe और:aur या:ya
  बिक्री:sale सेल:sale बिका:bika बिकी:biki बिके:bike बेचा:becha बेची:bechi बेचे:beche खरीद:kharid ख़रीद:kharid खरीदा:kharida खरीदी:kharidi खरीदारी:kharid परचेज:purchase
  माल:maal स्टॉक:stock स्टाक:stock बचा:bacha बचे:bache बची:bachi खत्म:khatam ख़त्म:khatam कम:kam ज्यादा:zyada ज़्यादा:zyada सबसे:sabse
  उधार:udhaar उधारी:udhaar बाकी:baaki बाक़ी:baaki लेना:lena लेने:lene देना:dena देने:dene दिया:diya दिए:diye दिये:diye लिया:liya लिए:liye मिला:mila मिले:mile आया:aaya आए:aaye आये:aaye आई:aayi गया:gaya गए:gaye जमा:jama
  पैसा:paisa पैसे:paise रुपये:rupaye रुपए:rupaye कैश:cash नकद:cash गल्ला:galla बैंक:bank यूपीआई:upi बैलेंस:balance हिसाब:hisaab खाता:khata
  मुनाफा:munafa मुनाफ़ा:munafa फायदा:fayda फ़ायदा:fayda प्रॉफिट:profit प्रोफिट:profit नुकसान:nuksan खर्चा:kharcha खर्च:kharcha ख़र्च:kharcha ख़र्चा:kharcha खर्चे:kharcha
  महीना:mahina महीने:mahine हफ्ता:hafta हफ्ते:hafte हफ़्ते:hafte साल:saal दिन:din इस:is पिछले:pichhle पिछला:pichhla पिछली:pichhle तारीख:tarikh तारीख़:tarikh तक:tak
  बताओ:batao बताइए:batao बताइये:batao बता:batao दिखाओ:dikhao दिखाइए:dikhao दिखा:dikhao कौन:kaun कौनसा:kaunsa कौनसे:kaunsa सा:sa सी:sa किसने:kisne किसको:kisko किसका:kiska किस:kis क्या:kya
  कुल:total टोटल:total पूरा:pura पूरी:puri सब:sab सभी:sab दुकान:dukaan ग्राहक:customer कस्टमर:customer पार्टी:party सप्लायर:supplier रेट:rate भाव:rate दाम:rate कीमत:rate नंबर:number बिल:bill रिपोर्ट:report पेमेंट:payment
  भाई:bhai जी:ji आखिरी:aakhri आख़िरी:aakhri रिटेल:retail थोक:wholesale होलसेल:wholesale`
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.split(":") as [string, string]),
);

// one spelling per word. Only words that aren't likely to be (part of) a name
const SPELL: Record<string, string> = Object.fromEntries(
  `aj:aaj aaaj:aaj tody:today todays:today today's:today yesterdays:yesterday yesterday's:yesterday kitana:kitna kitnaa:kitna kitani:kitni ktna:kitna ktni:kitni
  sel:sale sels:sales sell:sale salse:sales saels:sales bikree:sale vikri:sale bikari:sale
  purches:purchase purchese:purchase parchase:purchase purchas:purchase puchase:purchase kharidari:kharid khariddari:kharid
  stok:stock stoke:stock stocks:stock inventry:inventory
  udhari:udhaar udhaari:udhaar udhaaar:udhaar uddhar:udhaar udhr:udhaar baki:baaki bakaya:baaki baqi:baaki baaqi:baaki recievable:receivable recievables:receivables receivabel:receivable payble:payable paybles:payables
  expence:expense expences:expenses expens:expense kharch:kharcha kharche:kharcha karcha:kharcha kharca:kharcha
  munafaa:munafa munaafa:munafa profits:profit proffit:profit profet:profit fayeda:fayda faida:fayda nuqsan:nuksan nuksaan:nuksan ghata:loss ghaata:loss
  galle:galla cash-in-hand:cash balence:balance balanc:balance ballance:balance balace:balance
  hisab:hisaab  mahinay:mahine maheena:mahine maheene:mahine mahene:mahine mahiney:mahine hafta:hafte haftay:hafte
  zada:zyada ziyada:zyada jada:zyada jyada:zyada zyda:zyada sabsey:sabse
  bataye:batao bataiye:batao bataiyega:batao btao:batao btaye:batao btana:batao batana:batao batado:batao dikhaiye:dikhao dikhaye:dikhao dikha:dikhao dikhana:dikhao dikhado:dikhao
  recived:received recieved:received recevied:received receved:received pendng:pending pendig:pending
  custmer:customer costumer:customer custumer:customer customar:customer graahak:customer gahak:customer grahak:customer suplier:supplier supplyer:supplier
  konsa:kaunsa konsi:kaunsa kaunsi:kaunsa kaunse:kaunsa konse:kaunsa kon:kaun
  parson:parso parsoon:parso tarik:tarikh tareekh:tarikh tarekh:tarikh taarikh:tarikh
  pichle:pichhle pichla:pichhla pichhli:pichhle pichli:pichhle piche:pichhle akhri:aakhri aakhiri:aakhri akhiri:aakhri latest:aakhri recent:aakhri
  retel:retail khudra:retail thok:wholesale holsale:wholesale wholsale:wholesale holesale:wholesale
  avrage:average avg:average ausat:average statment:statement comparision:compare comparison:compare tulna:compare versus:vs muqabla:compare mukabla:compare
  online:upi gpay:upi phonepe:upi paytm:upi bhim:upi payement:payment paymnt:payment pement:payment transfered:transfer`
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.split(":") as [string, string]),
);

/** The question in the one spelling the rules know. Names keep their letters (Hindi ones in Roman). */
export function normalise(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    // 15/12/2026, 15-12-26, 15.12.2026 and 15/12 as one date word (the "/" is lost otherwise)
    .replace(/(^|[^\d])(\d{1,2})([/.-])(\d{1,2})\3(\d{4}|\d{2})(?!\d)/g, (all, pre, d, _s, m, y) => iso(Number(y.length === 2 ? "20" + y : y), Number(m), Number(d), pre) ?? all)
    .replace(/(^|[^\d])(\d{1,2})\/(\d{1,2})(?![\d/])/g, (all, pre, d, m) => {
      const x = dayMonth(Number(d), Number(m), todayStr());
      return x ? pre + x : all;
    })
    .replace(/[^\p{L}\p{M}\p{N}'\s-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => HINDI[w] ?? (/[ऀ-ॿ]/.test(w) ? translit(w) : (SPELL[w] ?? w)))
    .join(" ");
}

function iso(y: number, m: number, d: number, pre = ""): string | null {
  const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isReal(s) ? pre + s : null;
}
/** A date that exists (31-02 doesn't: JavaScript would quietly read it as 3 March). */
const isReal = (s: string) => isDateStr(s) && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;
/** A day and month without a year: the latest one that isn't in the future. */
function dayMonth(d: number, m: number, today: string) {
  const y = Number(today.slice(0, 4));
  const now = iso(y, m, d);
  return now && now <= today ? now : iso(y - 1, m, d);
}

const MONTHS: [RegExp, number][] = (
  [
    ["january|janvari|janwari|janauri|jan", 1],
    ["february|farvari|farwari|febuary|feb", 2],
    ["march|maarch", 3],
    ["april|aprail|apr", 4],
    ["may", 5],
    ["june|joon|jun", 6],
    ["july|julai|jul", 7],
    ["august|agast|aug", 8],
    ["september|sitambar|sept|sep", 9],
    ["october|aktubar|oct", 10],
    ["november|navambar|nov", 11],
    ["december|disambar|dicember|dec", 12],
  ] as [string, number][]
).map(([w, n]) => [new RegExp(`^(?:${w})$`), n]);
const monthNo = (w: string) => MONTHS.find(([re]) => re.test(w))?.[1] ?? null;
const MONTH_WORD = "january|janvari|janwari|janauri|jan|february|farvari|farwari|febuary|feb|march|maarch|april|aprail|apr|may|june|joon|jun|july|julai|jul|august|agast|aug|september|sitambar|sept|sep|october|aktubar|oct|november|navambar|nov|december|disambar|dicember|dec";
const ISO = "\\d{4}-\\d{2}-\\d{2}";

/** A period as the operations take it: one of the named ones, or from / to. */
export type AskedPeriod = { period: "today" | "yesterday" | "this_week" | "this_month" | "last_month" } | { from: string; to: string };
export type Asked = { rest: string; periods: AskedPeriod[] };

/** The Indian financial year (from 1 April) a date falls in, `back` years earlier. */
function finYear(today: string, back = 0) {
  const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) >= 4 ? 0 : 1) - back;
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` };
}

/** Takes the dates out of a normalised question. `rest` is the question without them. */
export function takePeriod(text: string, today = todayStr(), names: string[] = []): Asked {
  const found: { at: number; p: AskedPeriod }[] = [];
  let t = ` ${text} `;
  // a name that holds a date word ("Jan Mohammad") is not a date
  const kept = names.filter((n) => n && t.includes(` ${n} `));
  kept.forEach((n, i) => (t = t.replaceAll(` ${n} `, ` \u0002${i}\u0002 `)));
  // every match is cut out with the little words that belong to it ("15 dec ko", "aaj ki", "on 15 dec")
  const cut = (re: string, make: (m: RegExpMatchArray) => AskedPeriod | null) => {
    const full = new RegExp(` (?:(?:on|in|for|during|from|between|of|since) )?(?:${re})(?: (?:ko|ka|ki|ke|mein|me|main|wala|wale|wali|tak|dated))*(?= )`);
    for (let i = 0; i < 4; i++) {
      const m = t.match(full);
      if (!m) return;
      const p = make(m);
      if (!p) return;
      found.push({ at: m.index!, p });
      // blanked with the same length, so the positions of later matches stay comparable
      t = t.slice(0, m.index!) + " " + "\u0001".repeat(Math.max(0, m[0].length - 1)) + t.slice(m.index! + m[0].length);
    }
  };
  const span = (a: string, b: string): AskedPeriod => (a <= b ? { from: a, to: b } : { from: b, to: a });

  // "1 se 10 december", "1 to 10 dec 2026": both days get the month
  t = t.replace(new RegExp(` (\\d{1,2}) (se|to|till|-) (\\d{1,2}) (${MONTH_WORD})(?: (\\d{4}))?(?= )`, "g"), (_, a, w, b, m, y) => ` ${a} ${m}${y ? " " + y : ""} ${w} ${b} ${m}${y ? " " + y : ""}`);
  // "1 se 10 tarikh"
  t = t.replace(/ (\d{1,2}) (se|to|till) (\d{1,2}) (tarikh)(?= )/g, (_, a, w, b, x) => ` ${a} ${x} ${w} ${b} ${x}`);
  // "15 december (2026)", "15th dec", "december 15"
  t = t.replace(new RegExp(` (\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MONTH_WORD})(?: (\\d{4}))?(?= )`, "g"), (all, d, m, y) => {
    const x = y ? iso(Number(y), monthNo(m)!, Number(d)) : dayMonth(Number(d), monthNo(m)!, today);
    return x ? ` ${x}` : all;
  });
  t = t.replace(new RegExp(` (${MONTH_WORD}) (\\d{1,2})(?:st|nd|rd|th)?(?: (\\d{4}))?(?= )`, "g"), (all, m, d, y) => {
    const x = y ? iso(Number(y), monthNo(m)!, Number(d)) : dayMonth(Number(d), monthNo(m)!, today);
    return x ? ` ${x}` : all;
  });
  // "15 tarikh": this month, or last month when that day hasn't come yet
  t = t.replace(/ (\d{1,2})(?:st|nd|rd|th)? tarikh(?= )/g, (all, d) => {
    const own = iso(Number(today.slice(0, 4)), Number(today.slice(5, 7)), Number(d));
    if (own && own <= today) return ` ${own}`;
    const prev = addDays(monthStart(today), -1);
    const x = iso(Number(prev.slice(0, 4)), Number(prev.slice(5, 7)), Number(d));
    return x ? ` ${x}` : all;
  });

  cut(`(${ISO})(?: ko)? (?:se|to|till|until|and|-) (${ISO})(?: tak| ke beech)?`, (m) => span(m[1], m[2]));
  cut(`(${ISO}) (?:se|onwards)(?: (?:ab|aaj|abhi|today|till now)(?: tak)?)?`, (m) => (m[1] <= today ? { from: m[1], to: today } : null));
  cut(`since (${ISO})`, (m) => (m[1] <= today ? { from: m[1], to: today } : null));
  cut(`(${ISO})`, (m) => ({ from: m[1], to: m[1] }));

  const LAST = "last|past|pichhle|pichhla|previous";
  cut(`(?:${LAST}) (\\d{1,3}) (days?|din|dino|weeks?|hafte|months?|mahine)`, (m) => {
    const n = Number(m[1]) * (/^(week|hafte)/.test(m[2]) ? 7 : /^(month|mahine)/.test(m[2]) ? 30 : 1);
    return n >= 1 ? { from: addDays(today, -(n - 1)), to: today } : null;
  });
  cut("day before yesterday|parso", () => ({ from: addDays(today, -2), to: addDays(today, -2) }));
  cut(`(?:${LAST}) (?:year|saal|financial year)`, () => finYear(today, 1));
  cut("(?:this|is|current) (?:year|saal|financial year)|saal bhar|yearly", () => ({ from: finYear(today).from, to: today }));
  cut(`(?:${LAST}) (?:week|hafte)`, () => {
    const monday = addDays(today, -((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7));
    return { from: addDays(monday, -7), to: addDays(monday, -1) };
  });
  cut(`(?:${LAST}) (?:month|mahine|mahina)`, () => ({ period: "last_month" }));
  cut("all time|till date|till today|shuru se(?: (?:ab|aaj) tak)?|aaj tak|ab tak|abhi tak", () => ({ from: addDays(today, -400), to: today }));
  cut("aaj|today", () => ({ period: "today" }));
  cut("kal|yesterday", () => ({ period: "yesterday" }));
  cut("(?:this|is|current) (?:week|hafte)|weekly|7 days|7 din|saat din", () => ({ period: "this_week" }));
  // "month wise" and "har mahine" are a way of listing, not a period
  cut("(?:this|is|current) (?:month|mahine|mahina)|(?<!har |each |per |every )(?:monthly|month|mahine|mahina)(?: bhar)?(?! wise)(?!-)", () => ({ period: "this_month" }));
  cut(`(${MONTH_WORD})(?: month| mahine)?(?: (\\d{4}))?`, (m) => {
    const mo = monthNo(m[1])!;
    // "may" and "march" are also English words: a month only when nothing else could be meant
    const first = m[2] ? iso(Number(m[2]), mo, 1) : dayMonth(1, mo, today);
    return first && first <= today ? { from: first, to: monthEnd(first) < today ? monthEnd(first) : today } : null;
  });

  kept.forEach((n, i) => (t = t.replaceAll(`\u0002${i}\u0002`, n)));
  const rest = t.replace(/\u0001/g, "").replace(/\s+/g, " ").trim();
  return { rest, periods: found.sort((a, b) => a.at - b.at).map((x) => x.p) };
}

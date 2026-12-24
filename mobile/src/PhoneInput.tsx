import { useEffect, useState } from "react";
import { DEFAULT_CODE, joinPhone, parsePhone, showNum, typedPhone, waNumber } from "./phone";
import { WhatsAppIcon } from "./icons";

/**
 * Mobile number: country code (+91 unless changed) and the number as 00000-00000. A complete number can
 * be checked on WhatsApp: WhatsApp opens its chat, or says that the number isn't on WhatsApp.
 */
export function PhoneInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const p = parsePhone(value);
  const [codeText, setCodeText] = useState(p.code);
  const code = p.num ? p.code : codeText || DEFAULT_CODE;
  // another party was chosen on the form: show its country code
  useEffect(() => {
    if (p.num) setCodeText((c) => (c === "" ? c : p.code));
  }, [p.code, p.num]);
  const wa = waNumber(value);
  return (
    <div className="field">
      <span>{label}</span>
      <div className="phone-row">
        <input
          className="input phone-code"
          type="tel"
          inputMode="tel"
          aria-label="Country code"
          value={`+${codeText}`}
          onChange={(e) => {
            const c = e.target.value.replace(/\D/g, "").slice(0, 4);
            setCodeText(c);
            if (c) onChange(joinPhone(c, p.num));
          }}
          onBlur={() => setCodeText(code)}
        />
        <input
          className="input"
          type="tel"
          inputMode="tel"
          autoComplete="off"
          aria-label={label}
          placeholder={code === DEFAULT_CODE ? "00000-00000" : "Mobile number"}
          value={showNum(code, p.num)}
          onChange={(e) => {
            const t = typedPhone(code, e.target.value);
            setCodeText(t.code);
            onChange(joinPhone(t.code, t.num));
          }}
        />
      </div>
      {wa && (
        <a className="wa-check" href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer">
          <WhatsAppIcon size={17} /> Check on WhatsApp
        </a>
      )}
    </div>
  );
}

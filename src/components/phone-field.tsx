"use client";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_CODE, joinPhone, parsePhone, phoneError, showNum, typedPhone, waNumber } from "@/lib/phone";
import { WhatsAppIcon } from "./whatsapp-icon";
import { inputCls, labelCls } from "./ui";

/**
 * Mobile number box: country code (+91 unless changed) and the number as 00000-00000. Once the number
 * is complete, "Check on WhatsApp" opens it in WhatsApp, which says so if the number isn't on WhatsApp
 * (WhatsApp gives websites no way to look this up by themselves).
 * With `name` it posts the whole number ("+91 98260-12345") with the form it is in.
 */
export function PhoneField({ label, name, value, onChange, defaultValue = "" }: { label: string; name?: string; value?: string; onChange?: (v: string) => void; defaultValue?: string }) {
  const [own, setOwn] = useState(defaultValue);
  const v = value ?? own;
  const parsed = parsePhone(v);
  const [codeText, setCodeText] = useState(parsed.code);
  const code = parsed.num ? parsed.code : codeText || DEFAULT_CODE;
  const numRef = useRef<HTMLInputElement>(null);
  const put = (c: string, num: string) => {
    const next = joinPhone(c, num);
    setOwn(next);
    onChange?.(next);
  };
  // a number saved before this format, left as it is, never blocks saving
  const err = v === defaultValue ? "" : phoneError(v);
  useEffect(() => numRef.current?.setCustomValidity(err), [err]);
  const wa = waNumber(v);
  return (
    <div>
      <span className={labelCls}>{label}</span>
      <div className="flex gap-2">
        <input
          aria-label={`${label}: country code`}
          inputMode="tel"
          value={`+${codeText}`}
          onChange={(e) => {
            const c = e.target.value.replace(/\D/g, "").slice(0, 4);
            setCodeText(c);
            if (c) put(c, parsed.num);
          }}
          onBlur={() => setCodeText(code)}
          className={`${inputCls} w-[68px]! shrink-0 text-center`}
        />
        <input
          ref={numRef}
          aria-label={label}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          placeholder={code === DEFAULT_CODE ? "00000-00000" : "Mobile number"}
          value={showNum(code, parsed.num)}
          onChange={(e) => {
            const t = typedPhone(code, e.target.value);
            setCodeText(t.code);
            put(t.code, t.num);
          }}
          className={`${inputCls} num min-w-0`}
        />
      </div>
      {name && <input type="hidden" name={name} value={v} />}
      {wa && (
        <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" title="WhatsApp opens this number, or says it isn't on WhatsApp" className="mt-1.5 inline-flex min-h-8 items-center gap-1.5 text-[13px] font-semibold text-[#128C4B] hover:underline">
          <WhatsAppIcon className="size-4" /> Check on WhatsApp
        </a>
      )}
    </div>
  );
}

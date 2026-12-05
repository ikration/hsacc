import type { Decimal } from "decimal.js";
import { fmtMoney } from "@/lib/num";

/** "Net receivable ₹3,000.00" in green, "Net payable ₹6,000.00" in orange, or "Settled". */
export function NetBadge({ net, long = false }: { net: Decimal; long?: boolean }) {
  if (net.isZero()) return <span className="text-mute">Settled</span>;
  const recv = net.gt(0);
  return (
    <span className={recv ? "text-good" : "text-bad"}>
      {long && (recv ? "Net receivable " : "Net payable ")}
      {fmtMoney(net.abs())}
      {!long && <span className="ml-1 text-[11px] font-medium">{recv ? "Dr" : "Cr"}</span>}
    </span>
  );
}

/** The two big figures on a party: To receive and To pay, and the net under them. */
export function ReceivePay({ receive, pay, net }: { receive: Decimal; pay: Decimal; net: Decimal }) {
  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-line bg-white">
      <div className="grid grid-cols-2 divide-x divide-line">
        <div className="px-4 py-4">
          <div className="text-[12px] font-semibold uppercase tracking-wider text-mute">Receivable (In)</div>
          <div className="num mt-1 text-2xl font-semibold tracking-tight text-good md:text-[28px]">{fmtMoney(receive)}</div>
          <div className="text-[12.5px] text-mute">Money coming in</div>
        </div>
        <div className="px-4 py-4">
          <div className="text-[12px] font-semibold uppercase tracking-wider text-mute">Payable (Out)</div>
          <div className="num mt-1 text-2xl font-semibold tracking-tight text-bad md:text-[28px]">{fmtMoney(pay)}</div>
          <div className="text-[12.5px] text-mute">Money going out</div>
        </div>
      </div>
      <div className="border-t border-line bg-[#fafbfc] px-4 py-2.5 text-sm font-semibold">
        <NetBadge net={net} long />
      </div>
    </div>
  );
}

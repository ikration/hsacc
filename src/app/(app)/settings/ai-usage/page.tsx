import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { usageSummary } from "@/lib/ai/usage";
import { aiLimitStatus } from "@/lib/ai/limit";
import { aiEnabled } from "@/lib/ai/switch";
import { AiLimitForm, AiSwitch } from "@/components/ai-limit-form";
import { PageHead, Card, Stat, Stats, Table, th, thR, Tag, Empty } from "@/components/ui";

const ROUTE: Record<string, { label: string; tone: "good" | "navy" | "mute" }> = {
  rule: { label: "Direct query (no AI)", tone: "good" },
  followup: { label: "Follow-up answer (no AI)", tone: "good" },
  learned: { label: "Learned phrase (no AI)", tone: "good" },
  query: { label: "Approved query (no AI)", tone: "good" },
  unanswered: { label: "No query fits (AI off)", tone: "mute" },
  ai: { label: "Gemini (1 call)", tone: "navy" },
  limit: { label: "Stopped by the daily limit", tone: "mute" },
  old: { label: "Before this log", tone: "mute" },
};
const int = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const usd = (n: number) => "$" + (n > 0 && n < 0.01 ? n.toFixed(5) : n.toFixed(n < 1 ? 4 : 2));
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** Shop Agent usage (owner only): messages, how many needed Gemini, tokens, time and estimated cost. */
export default async function AiUsagePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const sp = await searchParams;
  const days = sp.days === "30" ? 30 : sp.days === "1" ? 1 : 7;
  const [u, lim, ai] = await Promise.all([usageSummary(days), aiLimitStatus(), aiEnabled()]);
  const pct = u.messages ? Math.round((u.noAi / u.messages) * 100) : 0;
  return (
    <>
      <PageHead
        title="Shop Agent usage"
        sub={`Every message to Shop Agent: whether it needed Gemini, tokens, time and estimated cost. Model ${u.model}; price per 1M tokens: input $${u.prices.input}, output $${u.prices.output}, cached $${u.prices.cached}.`}
        actions={
          <div className="flex gap-1">
            {[1, 7, 30].map((d) => (
              <Link key={d} href={`/settings/ai-usage?days=${d}`} className={`rounded-lg px-3 py-1.5 text-[13px] font-semibold ${d === days ? "bg-navy text-white" : "text-navy hover:bg-tint"}`}>
                {d === 1 ? "Today" : `${d} days`}
              </Link>
            ))}
          </div>
        }
      />
      <Card className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-[640px]">
            <h3 className="text-[14px] font-semibold">AI is {ai ? "on" : "off"}</h3>
            <p className="mt-1 text-[13px] text-mute">
              {ai
                ? "The app's own database queries answer first. Gemini reads voice messages and the questions they don't understand."
                : "Every question is answered straight from the database by the app's own queries. Nothing is sent to Gemini, and voice messages are off."}{" "}
              <Link href="/settings/question-log" className="font-semibold text-navy">See the question log</Link>
            </p>
          </div>
          <AiSwitch on={ai} />
        </div>
      </Card>
      <Card className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-[14px] font-semibold">Daily AI limit</h3>
            <p className="mt-1 text-[13px] text-mute">
              Used today: <b className={lim.left === 0 ? "text-danger" : "text-ink"}>{int(lim.used)} of {int(lim.limit)}</b> AI requests
              {lim.resetAt && lim.resetAt.getTime() === lim.since.getTime() ? ` (counted since the reset at ${when(lim.resetAt)})` : ""}.
              Only messages that need Gemini count. Questions and answers the app handles itself are free and keep working after the limit.
              The count starts again at midnight. Set 0 to turn Gemini off.
            </p>
          </div>
          <AiLimitForm limit={lim.limit} />
        </div>
      </Card>
      {!u.messages ? (
        <Empty>No Shop Agent messages in this period.</Empty>
      ) : (
        <div className="space-y-4">
          <Stats cols={4}>
            <Stat label="Messages" value={int(u.messages)} sub={`${int(u.voice)} voice · ${int(u.errors)} errors`} />
            <Stat label="Answered without Gemini" value={`${pct}%`} sub={`${int(u.noAi)} of ${int(u.messages)}`} tone="good" />
            <Stat label="Gemini tokens" value={int(u.inTokens + u.outTokens)} sub={`${int(u.aiCalls)} calls · in ${int(u.inTokens)} (cached ${int(u.cachedTokens)}) · out ${int(u.outTokens)}`} />
            <Stat label="Estimated cost" value={usd(u.costUsd)} sub={`${usd(u.messages ? u.costUsd / u.messages : 0)} a message · avg ${(u.avgMs / 1000).toFixed(1)} s`} />
          </Stats>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <h3 className="mb-2 text-[14px] font-semibold">How messages were handled</h3>
              <Table head={<tr><th className={th}>Route</th><th className={thR}>Messages</th><th className={thR}>Avg time</th></tr>}>
                {u.byRoute.map((r) => (
                  <tr key={r.route}>
                    <td><Tag tone={ROUTE[r.route]?.tone ?? "mute"}>{ROUTE[r.route]?.label ?? r.route}</Tag></td>
                    <td className="num text-right">{int(r.count)}</td>
                    <td className="num text-right">{(r.avgMs / 1000).toFixed(1)} s</td>
                  </tr>
                ))}
              </Table>
            </Card>
            <Card>
              <h3 className="mb-2 text-[14px] font-semibold">Most used operations</h3>
              <Table head={<tr><th className={th}>Operation</th><th className={thR}>Messages</th><th className={thR}>Cost</th></tr>}>
                {u.byIntent.map((r) => (
                  <tr key={r.intent}>
                    <td className="font-mono text-[12.5px]">{r.intent}</td>
                    <td className="num text-right">{int(r.count)}</td>
                    <td className="num text-right">{usd(r.cost)}</td>
                  </tr>
                ))}
              </Table>
            </Card>
          </div>
          <Card>
            <h3 className="mb-2 text-[14px] font-semibold">By day</h3>
            <Table head={<tr><th className={th}>Day</th><th className={thR}>Messages</th><th className={thR}>Gemini calls</th><th className={thR}>Tokens in</th><th className={thR}>Tokens out</th><th className={thR}>Cost</th></tr>}>
              {u.daily.map((d) => (
                <tr key={d.day}>
                  <td className="num">{d.day.split("-").reverse().join("-")}</td>
                  <td className="num text-right">{int(d.messages)}</td>
                  <td className="num text-right">{int(d.ai)}</td>
                  <td className="num text-right">{int(d.tin)}</td>
                  <td className="num text-right">{int(d.tout)}</td>
                  <td className="num text-right">{usd(d.cost)}</td>
                </tr>
              ))}
            </Table>
          </Card>
          <Card>
            <h3 className="mb-2 text-[14px] font-semibold">Latest messages</h3>
            <Table head={<tr><th className={th}>When</th><th className={th}>Who</th><th className={th}>Message</th><th className={th}>Handled by</th><th className={th}>Operation</th><th className={thR}>Tokens</th><th className={thR}>Cost</th><th className={thR}>Time</th></tr>}>
              {u.recent.map((r) => (
                <tr key={r.id}>
                  <td className="num whitespace-nowrap">{when(r.at)}</td>
                  <td>{r.user}</td>
                  <td className="max-w-[280px] truncate" title={r.heard ?? ""}>
                    {r.input === "voice" ? "Voice: " : ""}
                    {r.heard ?? "—"}
                    {r.error ? <span className="text-danger"> · {r.error}</span> : null}
                  </td>
                  <td><Tag tone={ROUTE[r.route ?? "old"]?.tone ?? "mute"}>{r.route === "ai" ? "Gemini" : r.route === "limit" ? "Limit" : r.route === "unanswered" ? "Not answered" : r.route ? "No AI" : "—"}</Tag></td>
                  <td className="font-mono text-[12px]">{r.intent ?? "—"}</td>
                  <td className="num text-right">{int(r.inTokens + r.outTokens + r.thinkTokens)}</td>
                  <td className="num text-right">{usd(r.costUsd)}</td>
                  <td className="num text-right">{(Number(r.ms ?? 0) / 1000).toFixed(1)} s</td>
                </tr>
              ))}
            </Table>
          </Card>
          <p className="text-[12.5px] text-mute">
            Cost is an estimate from the tokens Gemini reports and the prices above (GEMINI_PRICE_INPUT, GEMINI_PRICE_OUTPUT and GEMINI_PRICE_CACHED change them). Google&apos;s billing page is the final word.
          </p>
        </div>
      )}
    </>
  );
}

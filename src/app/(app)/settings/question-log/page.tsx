import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { aiEnabled } from "@/lib/ai/switch";
import { STATUSES, STATUS_LABEL, filterText, questionAnalysis, questionList, readFilter, type Status } from "@/lib/ai/question-log";
import { PageHead, Card, Stat, Stats, Table, th, thR, Tag, Empty, SubNav, btnGhost, inputCls } from "@/components/ui";

const int = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
const TONE: Record<Status, "good" | "bad" | "mute" | "navy"> = { answered: "good", unanswered: "bad", failed: "bad", asked: "navy", entry: "mute" };
const TAKE = 50;

/** Question log (owner only): what is asked in Shop Agent, which query answers it, and what isn't answered yet. */
export default async function QuestionLogPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const sp = await searchParams;
  const f = readFilter(sp);
  const tab = sp.tab === "list" ? "list" : "analysis";
  const page = Math.max(1, Math.min(10000, parseInt(sp.page ?? "1", 10) || 1));
  const url = (over: Record<string, string | number | undefined>, path = "/settings/question-log") => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ tab, days: f.days, status: f.status, op: f.op, q: f.q, ...over })) if (v !== undefined && v !== "") q.set(k, String(v));
    return `${path}?${q}`;
  };
  const ai = await aiEnabled();
  return (
    <>
      <PageHead
        title="Question log"
        sub={`Every question asked in Shop Agent, the database query that answered it, its filters, time and result. AI is ${ai ? "on: it reads only what these queries don't understand" : "off: only the app's own queries answer"}.`}
        actions={
          <>
            <div className="flex gap-1">
              {[1, 7, 30, 90].map((d) => (
                <Link key={d} href={url({ days: d, page: undefined })} className={`rounded-lg px-3 py-2 text-[13px] font-semibold ${d === f.days ? "bg-navy text-white" : "text-navy hover:bg-tint"}`}>
                  {d === 1 ? "Today" : `${d} days`}
                </Link>
              ))}
            </div>
            <a href={url({ tab: undefined, page: undefined }, "/settings/question-log/export")} className={btnGhost}>Download CSV</a>
          </>
        }
      />
      <SubNav items={[{ href: url({ tab: "analysis", page: undefined, status: undefined, op: undefined, q: undefined }), label: "Analysis" }, { href: url({ tab: "list", page: undefined }), label: "All questions" }]} active={tab === "analysis" ? url({ tab: "analysis", page: undefined, status: undefined, op: undefined, q: undefined }) : url({ tab: "list", page: undefined })} />
      {tab === "analysis" ? <Analysis f={f} url={url} /> : <List f={f} page={page} url={url} />}
    </>
  );
}

type Url = (over: Record<string, string | number | undefined>) => string;
const H = ({ children, sub }: { children: string; sub?: string }) => (
  <div className="mb-2">
    <h3 className="text-[14px] font-semibold">{children}</h3>
    {sub && <p className="text-[12.5px] text-mute">{sub}</p>}
  </div>
);

async function Analysis({ f, url }: { f: ReturnType<typeof readFilter>; url: Url }) {
  const a = await questionAnalysis({ days: f.days });
  if (!a.total) return <Empty>No questions in this period.</Empty>;
  return (
    <div className="space-y-4">
      <Stats cols={4}>
        <Stat label="Messages" value={int(a.total)} sub={`${int(a.count.entry)} were entries`} />
        <Stat label="Questions answered" value={a.answeredPct == null ? "—" : `${a.answeredPct}%`} sub={`${int(a.count.answered + a.count.asked)} answered`} tone="good" />
        <Stat label="Not answered" value={int(a.count.unanswered)} sub={`${int(a.count.failed)} failed with an error`} />
        <Stat label="Average time" value={secs(a.avgMs)} sub={`95% within ${secs(a.p95Ms)}`} />
      </Stats>
      <Card>
        <H sub="Questions no predefined query could answer, most asked first. These are the ones to add a query for, or where AI could help later.">Not answered yet</H>
        {a.gaps.length ? (
          <Table head={<tr><th className={th}>Kind of question</th><th className={th}>Latest wording</th><th className={thR}>Times</th><th className={th}>Last asked</th></tr>}>
            {a.gaps.map((g) => (
              <tr key={g.key}>
                <td className="font-medium">{g.key}</td>
                <td>{g.example}</td>
                <td className="num text-right">{int(g.count)}</td>
                <td className="num whitespace-nowrap">{when(g.last)}</td>
              </tr>
            ))}
          </Table>
        ) : (
          <p className="text-[13px] text-mute">Every question in this period got an answer.</p>
        )}
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <H sub="Names and dates are left out, so the same question counts once.">Most asked questions</H>
          <Table head={<tr><th className={th}>Question</th><th className={th}>Answered with</th><th className={thR}>Times</th></tr>}>
            {a.wordings.map((g) => (
              <tr key={g.key}>
                <td className="font-medium" title={g.example}>{g.key}</td>
                <td>{g.title}</td>
                <td className="num text-right">{int(g.count)}</td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card>
          <H sub="Which figures the shop wants most.">Most used queries</H>
          <Table head={<tr><th className={th}>Query</th><th className={thR}>Times</th><th className={thR}>Avg time</th><th className={thR}>Failed</th></tr>}>
            {a.types.map((g) => (
              <tr key={g.key}>
                <td className="font-medium">{g.title}</td>
                <td className="num text-right">{int(g.count)}</td>
                <td className="num text-right">{secs(g.avgMs)}</td>
                <td className="num text-right">{g.failed ? int(g.failed) : "—"}</td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
      <Card>
        <H>Slowest answers</H>
        <Table head={<tr><th className={th}>Question</th><th className={th}>Query</th><th className={thR}>Time</th><th className={th}>When</th></tr>}>
          {a.slowest.map((r) => (
            <tr key={r.id}>
              <td>{r.heard}</td>
              <td>{r.title || "—"}</td>
              <td className="num text-right">{secs(r.ms)}</td>
              <td className="num whitespace-nowrap">{when(r.at)}</td>
            </tr>
          ))}
        </Table>
      </Card>
      {a.capped && <p className="text-[12.5px] text-mute">Counted over the latest 5,000 messages of the period.</p>}
      <p className="text-[12.5px] text-mute"><Link href={url({ tab: "list", status: "unanswered" })} className="font-semibold text-navy">See every unanswered question</Link></p>
    </div>
  );
}

async function List({ f, page, url }: { f: ReturnType<typeof readFilter>; page: number; url: Url }) {
  const { total, rows } = await questionList(f, page, TAKE);
  return (
    <>
      <form className="mb-3 flex flex-wrap items-center gap-2">
        <input type="hidden" name="tab" value="list" />
        <input type="hidden" name="days" value={f.days} />
        <input name="q" defaultValue={f.q ?? ""} placeholder="Search the questions" aria-label="Search the questions" className={`${inputCls} max-w-[240px]`} />
        <div className="w-[170px]"><select name="status" defaultValue={f.status ?? ""} aria-label="Status" className={inputCls}>
          <option value="">All</option>
          {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select></div>
        <button className={btnGhost}>Show</button>
        <span className="text-[13px] text-mute">{int(total)} messages</span>
      </form>
      {!rows.length ? (
        <Empty>No questions match.</Empty>
      ) : (
        <Table head={<tr><th className={th}>When</th><th className={th}>Who</th><th className={th}>Question and answer</th><th className={th}>Query and filters</th><th className={thR}>Rows</th><th className={thR}>Query time</th><th className={thR}>Total</th><th className={th}>Result</th></tr>}>
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="num min-w-[96px]">{when(r.at)}</td>
              <td>{r.user}</td>
              <td className="min-w-[190px] max-w-[360px]">
                <details>
                  <summary className="cursor-pointer font-medium">{r.input === "voice" ? "Voice: " : ""}{r.heard ?? "—"}</summary>
                  <div className="mt-1 whitespace-pre-line text-[12.5px] text-mute">{r.reply ?? "No answer"}</div>
                </details>
              </td>
              <td className="min-w-[190px] max-w-[360px]">
                {r.runs.length ? r.runs.map((q, i) => (
                  <div key={i} title={q.source ? `Reads: ${q.source}` : undefined}>
                    <span className="font-medium">{q.title}</span> <span className="font-mono text-[11.5px] text-mute">{q.op}</span>
                    {filterText(q.filters) && <div className="text-[12.5px] text-mute">{filterText(q.filters)}</div>}
                  </div>
                )) : "—"}
              </td>
              <td className="num text-right">{r.runs.find((q) => q.rows != null)?.rows ?? "—"}</td>
              <td className="num whitespace-nowrap text-right">{r.queryMs == null ? "—" : secs(r.queryMs)}</td>
              <td className="num whitespace-nowrap text-right">{r.ms == null ? "—" : secs(r.ms)}</td>
              <td className="whitespace-nowrap">
                <Tag tone={TONE[r.status]}>{STATUS_LABEL[r.status]}</Tag>
                {r.aiCalls > 0 && <div className="mt-0.5 text-[12px] text-mute">read by AI</div>}
                {(r.error || r.runs.some((q) => !q.ok && q.error)) && <div className="mt-0.5 max-w-[200px] whitespace-normal text-[12px] text-danger">{r.error ?? r.runs.find((q) => q.error)?.error}</div>}
              </td>
            </tr>
          ))}
        </Table>
      )}
      <div className="mt-3 flex justify-between text-[13px]">
        {page > 1 ? <Link className="font-semibold text-navy" href={url({ page: page - 1 })}>← Newer</Link> : <span />}
        {page * TAKE < total && <Link className="font-semibold text-navy" href={url({ page: page + 1 })}>Older →</Link>}
      </div>
    </>
  );
}

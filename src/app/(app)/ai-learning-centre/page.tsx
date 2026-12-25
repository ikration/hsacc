import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { aiEnabled } from "@/lib/ai/switch";
import { centreStatus, maybeLearnInBackground, CENTRE_EVERY_HOURS } from "@/lib/ai/learning-centre";
import { describeSpec, type QuerySpec } from "@/lib/ai/query-engine";
import { learningStats, INSTANT_KEY } from "@/lib/ai/learning";
import { PageHead, Card, Stat, Stats, Table, th, thR, Tag, Empty, SubNav } from "@/components/ui";
import { SuggestionActions, QueryActions, SampleTable, KnowledgeAdd, KnowledgeToggle, GenerateNow, type Sample } from "@/components/ai-centre";
import { CommandToggle } from "@/components/ai-learning-forms";

// a check for new suggestions can run from this page
export const maxDuration = 60;

const int = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const when = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—");
const TABS = [
  { key: "history", label: "Learning history" },
  { key: "suggestions", label: "AI-generated suggestions" },
  { key: "active", label: "Active queries & knowledge" },
] as const;

// the accounting modules each Shop Agent operation reads
const MODULES: Record<string, string> = {
  get_sales_summary: "Sales", get_sales_list: "Sales, Parties", get_top_selling: "Sales", get_purchases: "Purchases", get_cash_bank: "Cash & bank", get_collections: "Receipts, Sales",
  get_money: "Receipts, Payments, Expenses", get_outstanding: "Parties, Outstanding", get_party_balance: "Parties, Statements", search_party: "Parties", get_stock: "Inventory", get_stock_movement: "Inventory, Sales",
  get_stock_value: "Stock valuation", get_item: "Inventory, Prices", approved_report: "Saved query", get_profit: "Profit & margins", get_report: "Daily report", get_entry: "Entries",
  create_sale: "Sales (entry)", create_purchase: "Purchases (entry)", record_receipt: "Receipts (entry)", record_payment: "Payments (entry)", record_expense: "Expenses (entry)", record_transfer: "Cash & bank (entry)",
  day_end_sale: "Sales (entry)", create_return: "Returns (entry)", save_party: "Parties (entry)", create_item: "Inventory (entry)", stock_adjustment: "Inventory (entry)", cancel_entry: "Entries", confirm_entry: "Entries", discard_entry: "Entries",
};

/** AI Learning Centre (owner only): what Shop Agent learned, the queries it proposes, and the ones in use. */
export default async function AiLearningCentre({ searchParams }: { searchParams: Promise<{ tab?: string; page?: string }> }) {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const sp = await searchParams;
  const tab = TABS.some((t) => t.key === sp.tab) ? sp.tab! : "suggestions";
  maybeLearnInBackground();
  const ai = await aiEnabled();
  const [st, stats, pendingCount, activeCount, knowledgePending] = await Promise.all([
    centreStatus(),
    learningStats(),
    db.aiQuerySuggestion.count({ where: { status: "pending" } }),
    db.aiQuery.count({ where: { active: true } }),
    db.aiKnowledge.count({ where: { status: "pending" } }),
  ]);
  const c = stats.current;

  return (
    <>
      <PageHead
        title="AI Learning Centre"
        sub={`Shop Agent learns from your questions and your shop's data. Every ${CENTRE_EVERY_HOURS} hours, in the background, it studies new messages and proposes useful queries, tried on your real data. Nothing proposed is used until you approve it, and queries can only read: they never change an entry.`}
        actions={<GenerateNow />}
      />
      {!ai && (
        <p className="mt-3 rounded-xl bg-[#fff6e5] px-3 py-2.5 text-[13.5px] text-[#9a5b00]">
          AI is switched off, so nothing new is learned by itself. Phrases and queries you approved still answer. See what is asked in the <a className="font-semibold underline" href="/settings/question-log">question log</a>.
        </p>
      )}
      <div className="mt-4 space-y-4">
        <Stats cols={4}>
          <Stat label="Questions recorded (15 days)" value={int(c.messages)} sub={`${int(c.noAi)} answered without AI`} />
          <Stat label="Suggestions to review" value={int(pendingCount)} tone={pendingCount ? "bad" : undefined} sub={knowledgePending ? `${knowledgePending} knowledge rule${knowledgePending === 1 ? "" : "s"} to approve` : undefined} />
          <Stat label="Active queries" value={int(activeCount)} />
          <Stat label="Last background check" value={st.running ? "Running…" : st.last ? when(st.last.at) : "Not yet"} sub={st.last ? `${st.last.created + st.last.fromQuestions} new suggestions · ${st.last.analysed} messages studied` : "Starts after the next Shop Agent message"} />
        </Stats>
        <SubNav items={TABS.map((t) => ({ href: `/ai-learning-centre?tab=${t.key}`, label: t.label }))} active={`/ai-learning-centre?tab=${tab}`} />
        {tab === "history" && <History page={Math.max(1, Number(sp.page) || 1)} />}
        {tab === "suggestions" && <Suggestions />}
        {tab === "active" && <Active />}
      </div>
    </>
  );
}

async function History({ page }: { page: number }) {
  const take = 50;
  const [turns, total] = await Promise.all([
    db.aiTurn.findMany({ orderBy: { id: "desc" }, skip: (page - 1) * take, take, select: { id: true, userId: true, input: true, heard: true, reply: true, route: true, intent: true, outcome: true, quality: true, qualityWhy: true, corrected: true, at: true } }),
    db.aiTurn.count(),
  ]);
  const people = new Map((await db.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const status = (t: (typeof turns)[number]) =>
    t.quality === "bad" ? { tone: "bad" as const, text: "Looked wrong: fix being learned" }
    : t.route === "query" ? { tone: "good" as const, text: "Answered by an approved query" }
    : t.route === "learned" ? { tone: "good" as const, text: "Answered by a learned phrase" }
    : t.route === "rule" || t.route === "followup" ? { tone: "good" as const, text: "Answered without AI" }
    : t.outcome === "not_understood" || t.outcome === "failed" ? { tone: "bad" as const, text: "Not answered: becomes a suggestion" }
    : t.route === "ai" ? { tone: "navy" as const, text: "Understood by AI: wording learned" }
    : { tone: "mute" as const, text: t.route === "limit" ? "Stopped by daily limit" : "—" };
  return (
    <Card>
      <p className="mb-2 text-[12.5px] text-mute">Every question to Shop Agent, from the app and the portal, newest first: what was asked, the answer, what it was about, any correction, and what Shop Agent learned from it.</p>
      {!turns.length ? (
        <Empty>No questions yet.</Empty>
      ) : (
        <div className="divide-y divide-line">
          {turns.map((t) => {
            const s = status(t);
            const ops = (t.intent ?? "").split(",").filter(Boolean);
            return (
              <details key={t.id} className="py-2 text-[13px]">
                <summary className="cursor-pointer list-none">
                  <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-mute">
                    <span>{when(t.at)}</span>
                    <span>· {people.get(t.userId) ?? "—"}</span>
                    {ops.map((o) => <Tag key={o} tone="mute">{o}</Tag>)}
                    {ops.map((o) => MODULES[o]).filter(Boolean).length > 0 && <span>· {[...new Set(ops.map((o) => MODULES[o]).filter(Boolean))].join(", ")}</span>}
                    <Tag tone={s.tone}>{s.text}</Tag>
                  </div>
                  <div className="mt-0.5"><span className="font-semibold">{t.input === "voice" ? "🎤 " : ""}Asked:</span> {t.heard ?? "—"}</div>
                </summary>
                <div className="mt-1 whitespace-pre-line pl-2 text-ink/80"><span className="font-semibold">Answer:</span> {t.reply ?? "—"}</div>
                {(t.qualityWhy && t.quality !== "good") || t.corrected ? (
                  <div className="mt-1 pl-2 text-[12.5px] text-danger">Correction: {t.corrected ? "the user changed the entry on screen. " : ""}{t.quality !== "good" ? t.qualityWhy : ""}</div>
                ) : null}
              </details>
            );
          })}
        </div>
      )}
      <div className="mt-3 flex items-center justify-between text-[13px]">
        <span className="text-mute">{int(total)} questions in all</span>
        <span className="flex gap-3">
          {page > 1 && <a className="font-semibold text-navy" href={`/ai-learning-centre?tab=history&page=${page - 1}`}>← Newer</a>}
          {page * take < total && <a className="font-semibold text-navy" href={`/ai-learning-centre?tab=history&page=${page + 1}`}>Older →</a>}
        </span>
      </div>
    </Card>
  );
}

async function Suggestions() {
  const [list, phrases] = await Promise.all([
    db.aiQuerySuggestion.findMany({ where: { status: "pending" }, orderBy: [{ confidence: "desc" }, { id: "desc" }], take: 50 }),
    db.aiSuggestion.findMany({ where: { status: "pending", kind: "needs_code" }, orderBy: { count: "desc" }, take: 10 }),
  ]);
  return (
    <div className="space-y-3">
      {!list.length ? (
        <Card>
          <Empty>No suggestions waiting. Shop Agent checks your data and the questions it couldn&apos;t answer in the background and adds new ones here.</Empty>
        </Card>
      ) : (
        list.map((s) => (
          <Card key={s.id}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold">{s.title}</h3>
                <p className="text-[13px] text-ink/80">{s.description}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                <Tag tone={s.confidence >= 75 ? "good" : s.confidence >= 60 ? "navy" : "mute"}>Confidence {s.confidence}%</Tag>
                <Tag tone="mute">{s.source === "questions" ? "From your questions" : "From your shop's data"}</Tag>
                <span className="text-mute">{when(s.createdAt)}</span>
              </div>
            </div>
            <div className="mt-2 grid gap-1 text-[12.5px]">
              <div><span className="font-semibold">Why:</span> {s.why}</div>
              <div><span className="font-semibold">Modules:</span> {s.modules.join(", ")}</div>
              <div><span className="font-semibold">Query logic:</span> {describeSpec(s.spec as unknown as QuerySpec)}</div>
              <div><span className="font-semibold">Answers questions like:</span> {s.phrases.slice(0, 4).map((p) => `“${p}”`).join(" · ")}</div>
            </div>
            <div className="mt-2">
              <div className="mb-1 text-[12.5px] font-semibold">Sample output from your data{s.sampleAt ? ` (${when(s.sampleAt)})` : ""}</div>
              <SampleTable sample={s.sample as unknown as Sample} />
            </div>
            <details className="mt-2 text-[12px]">
              <summary className="cursor-pointer text-navy">Definition (JSON)</summary>
              <pre className="mt-1 overflow-x-auto rounded-lg bg-bg p-2">{JSON.stringify(s.spec, null, 2)}</pre>
            </details>
            <div className="mt-3">
              <SuggestionActions q={{ id: s.id, title: s.title, description: s.description, phrases: s.phrases, spec: s.spec }} />
            </div>
          </Card>
        ))
      )}
      {phrases.length > 0 && (
        <Card>
          <h3 className="mb-1 text-[14px] font-semibold">Asked often, needs a new capability</h3>
          <p className="mb-2 text-[12.5px] text-mute">Shop Agent couldn&apos;t map these to anything the app has. If no query above covers them, they need a change to the app itself.</p>
          <ul className="space-y-1 text-[13px]">
            {phrases.map((p) => (
              <li key={p.id}>“{((p.examples as string[]) ?? [])[0] ?? p.pattern}” <span className="text-mute">· asked {p.count}×</span></li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

async function Active() {
  const [queries, knowledge, commands, instant] = await Promise.all([
    db.aiQuery.findMany({ orderBy: [{ active: "desc" }, { uses: "desc" }, { id: "asc" }] }),
    db.aiKnowledge.findMany({ orderBy: [{ status: "asc" }, { id: "desc" }], take: 50 }),
    db.aiCommand.findMany({ orderBy: [{ active: "desc" }, { uses: "desc" }], take: 60 }),
    db.setting.findUnique({ where: { key: INSTANT_KEY } }),
  ]);
  return (
    <div className="space-y-4">
      <Card>
        <h3 className="mb-1 text-[14px] font-semibold">Active queries</h3>
        <p className="mb-2 text-[12.5px] text-mute">Shop Agent answers matching questions with these straight away (no AI call), and Gemini can pick them too.</p>
        {!queries.length ? (
          <Empty>No approved queries yet. Approve one under AI-generated suggestions.</Empty>
        ) : (
          <div className="divide-y divide-line">
            {queries.map((q) => (
              <div key={q.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[14.5px] font-semibold">{q.title} <span className="text-[12px] font-normal text-mute">v{q.version}</span></div>
                    <div className="text-[13px] text-ink/80">{q.description}</div>
                    <div className="mt-0.5 text-[12px] text-mute">{describeSpec(q.spec as unknown as QuerySpec)}</div>
                  </div>
                  <Tag tone={q.active ? "good" : "mute"}>{q.active ? "Active" : "Off"}</Tag>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 text-[12.5px] text-mute">
                  <span>Activated {when(q.activatedAt)}</span>
                  <span>Last run {when(q.lastRunAt)}</span>
                  <span>Used {int(q.uses)}×</span>
                </div>
                <div className="mt-2">
                  <QueryActions q={{ id: q.id, title: q.title, description: q.description, phrases: q.phrases, spec: q.spec }} active={q.active} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <h3 className="mb-1 text-[14px] font-semibold">Business knowledge</h3>
        <p className="mb-2 text-[12.5px] text-mute">Rules about how your shop works that Shop Agent keeps in mind. When you tell it something like “always show wholesale separately” in chat, it appears here for approval.</p>
        <KnowledgeAdd />
        {knowledge.length > 0 && (
          <div className="mt-3 divide-y divide-line">
            {knowledge.map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13px]">
                <span className="min-w-0">
                  {k.text} <Tag tone={k.status === "active" ? "good" : k.status === "pending" ? "navy" : "mute"}>{k.status === "pending" ? "From chat, to approve" : k.status === "active" ? "Active" : "Off"}</Tag>
                </span>
                <KnowledgeToggle id={k.id} status={k.status} />
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <h3 className="mb-1 text-[14px] font-semibold">Learned wordings</h3>
        <p className="mb-2 text-[12.5px] text-mute">Wordings Shop Agent learned from questions it answered{instant?.value === "0" ? "" : " (learned straight away)"}, answered without AI next time. A wording that answers wrongly twice switches itself off.</p>
        {!commands.length ? (
          <Empty>None yet.</Empty>
        ) : (
          <Table head={<tr><th className={th}>Wording</th><th className={th}>Answer</th><th className={thR}>Used</th><th className={thR}>Wrong</th><th className={th}>Status</th><th className={th}></th></tr>}>
            {commands.map((cmd) => (
              <tr key={cmd.id}>
                <td className="font-mono text-[12.5px]">{cmd.pattern}</td>
                <td className="font-mono text-[12.5px]">{cmd.op}</td>
                <td className="num text-right">{int(cmd.uses)}</td>
                <td className="num text-right">{cmd.bad || "—"}</td>
                <td>{cmd.active ? <Tag tone="good">Active</Tag> : <Tag tone="mute">Off</Tag>}</td>
                <td><CommandToggle id={cmd.id} active={cmd.active} /></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}

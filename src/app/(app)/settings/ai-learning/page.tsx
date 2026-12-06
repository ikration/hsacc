import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { learningStatus, learningStats, LEARN_DAYS, LEARN_AUTO_KEY, LOG_DAYS_KEY, LOG_DAYS_DEFAULT } from "@/lib/ai/learning";
import { PageHead, Card, Stat, Stats, Table, th, thR, Tag, Empty, Notice } from "@/components/ui";
import { RunLearningForm, DecideForms, CommandToggle, LearningSettingsForm } from "@/components/ai-learning-forms";

const int = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const usd = (n: number) => "$" + (n > 0 && n < 0.01 ? n.toFixed(5) : n.toFixed(n < 1 ? 4 : 2));
const when = (d: Date | null | undefined) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—");
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

type Summary = {
  topOps?: { op: string; total: number; ai: number }[];
  topPhrases?: { pattern: string; op: string; total: number; ai: number }[];
  aiMessages?: number;
  noAiMessages?: number;
  notUnderstood?: number;
  corrected?: number;
  cancelled?: number;
  nameVariations?: { kind: string; said: string; targetId: number; uses: number }[];
};
type Validation = { ok?: boolean; checks?: { name: string; ok: boolean; detail: string }[] };

/** Shop Agent Learning (owner only): run the 15-day analysis, review suggestions, manage the phrase registry, see what changed. */
export default async function AiLearningPage() {
  const me = await getUser();
  if (me?.role !== "OWNER") redirect("/");
  const [st, stats, pending, decided, commands, runs, settings] = await Promise.all([
    learningStatus(),
    learningStats(),
    db.aiSuggestion.findMany({ where: { status: "pending" }, orderBy: [{ kind: "asc" }, { count: "desc" }], take: 50 }),
    db.aiSuggestion.count({ where: { status: { in: ["approved", "auto", "rejected"] } } }),
    db.aiCommand.findMany({ orderBy: [{ pattern: "asc" }, { version: "desc" }], take: 100 }),
    db.aiLearnRun.findMany({ orderBy: { id: "desc" }, take: 6 }),
    db.setting.findMany({ where: { key: { in: [LEARN_AUTO_KEY, LOG_DAYS_KEY] } } }),
  ]);
  const setting = (k: string) => settings.find((x) => x.key === k)?.value;
  const last = st.lastSuccess;
  const sum = (last?.summary ?? {}) as Summary;
  const label = st.running
    ? `Running since ${when(st.running.startedAt)}…`
    : !st.due
      ? `Next run allowed from ${when(st.nextEligibleAt)}`
      : st.newTurns
        ? `${int(st.newTurns)} new message${st.newTurns === 1 ? "" : "s"} to analyse`
        : "No new messages since the last analysis";
  const c = stats.current, p = stats.previous;

  return (
    <>
      <PageHead
        title="Shop Agent Learning"
        sub={`${st.gap ? `Every ${st.gap} days` : "Whenever you run it"}, Shop Agent studies how it was used and proposes phrases that can be answered without Gemini. Nothing changes until you approve it, and figures always come from the books, never from this log.`}
        actions={<RunLearningForm eligible={st.eligible} label={label} />}
      />
      {st.lastFailed && <Notice tone="bad">The last run ({when(st.lastFailed.startedAt)}) failed: {st.lastFailed.error}. Nothing was changed and you can run it again.</Notice>}

      <div className="mt-4 space-y-4">
        <Stats cols={4}>
          <Stat label="Conversations recorded" value={int(stats.totals.conversations)} sub={`${int(stats.totals.messages)} messages in all`} />
          <Stat label="Last analysis" value={last ? when(last.finishedAt) : "Not yet"} sub={last ? `${int(last.analysed)} messages · ${int(last.conversations)} conversations` : "Run it once to start"} />
          <Stat label="Next analysis" value={st.due ? "Any time" : when(st.nextEligibleAt)} sub={st.gap ? `At most once every ${st.gap} days` : "No waiting period (set one under Settings)"} />
          <Stat label="Pending approval" value={int(pending.length)} sub={`${int(decided)} decided so far`} tone={pending.length ? "bad" : undefined} />
        </Stats>

        <Card>
          <h3 className="mb-1 text-[14px] font-semibold">Is it getting better? (measured)</h3>
          <p className="mb-2 text-[12.5px] text-mute">From the message log: the last {LEARN_DAYS} days against the {LEARN_DAYS} days before.</p>
          <Table head={<tr><th className={th}></th><th className={thR}>Last {LEARN_DAYS} days</th><th className={thR}>{LEARN_DAYS} days before</th></tr>}>
            {(
              [
                ["Messages", int(c.messages), int(p.messages)],
                ["Answered without Gemini", `${int(c.noAi)} (${pct(c.noAi, c.messages)})`, `${int(p.noAi)} (${pct(p.noAi, p.messages)})`],
                ["…by approved learned phrases", int(c.learned), int(p.learned)],
                ["Gemini calls", int(c.aiCalls), int(p.aiCalls)],
                ["Gemini tokens in / out", `${int(c.inTokens)} / ${int(c.outTokens)}`, `${int(p.inTokens)} / ${int(p.outTokens)}`],
                ["Gemini cost (estimated from tokens)", usd(c.costUsd), usd(p.costUsd)],
                ["Not understood or failed", int(c.failed), int(p.failed)],
                ["Corrected by the user", int(c.corrected), int(p.corrected)],
                ["Average reply time", `${(c.avgMs / 1000).toFixed(1)} s`, `${(p.avgMs / 1000).toFixed(1)} s`],
                ["Average app time (without Gemini)", `${int(c.avgBackendMs)} ms`, `${int(p.avgBackendMs)} ms`],
              ] as const
            ).map(([k, a, b]) => (
              <tr key={k}>
                <td>{k}</td>
                <td className="num text-right">{a}</td>
                <td className="num text-right">{b}</td>
              </tr>
            ))}
          </Table>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg bg-tint p-3 text-[13px]">
              <b>Measured savings:</b> {int(stats.measured.learnedMessages)} message{stats.measured.learnedMessages === 1 ? "" : "s"} answered by approved learned phrases instead of Gemini. At the measured average of {usd(stats.measured.costPerAiMessage)} and {int(stats.measured.tokensPerAiMessage)} tokens per Gemini message, that is about {usd(stats.measured.costAvoided)} not spent.
            </div>
            <div className="rounded-lg bg-bg p-3 text-[13px]">
              <b>Projected (not yet real):</b> approving the pending, validated suggestions would have avoided about {int(stats.projected.calls)} Gemini call{stats.projected.calls === 1 ? "" : "s"} so far (~{int(stats.projected.tokens)} tokens, ~{usd(stats.projected.cost)}).
            </div>
          </div>
        </Card>

        {last && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <h3 className="mb-2 text-[14px] font-semibold">Last analysis</h3>
              <ul className="space-y-1 text-[13.5px]">
                <li>Messages analysed: <b>{int(last.analysed)}</b> ({int(sum.aiMessages ?? 0)} needed Gemini, {int(sum.noAiMessages ?? 0)} didn&apos;t)</li>
                <li>New phrase patterns: <b>{int(last.patternsNew)}</b> · patterns seen again: <b>{int(last.patternsUpdated)}</b></li>
                <li>New suggestions: <b>{int(last.suggestionsNew)}</b>{last.autoApproved ? ` · auto-approved: ${int(last.autoApproved)}` : ""}</li>
                <li>Not understood: <b>{int(sum.notUnderstood ?? 0)}</b> · corrected: <b>{int(sum.corrected ?? 0)}</b> · cancelled: <b>{int(sum.cancelled ?? 0)}</b></li>
              </ul>
              {!!sum.nameVariations?.length && (
                <>
                  <h4 className="mt-3 mb-1 text-[13px] font-semibold">Names learned from picks</h4>
                  <p className="text-[12.5px] text-mute">{sum.nameVariations.map((n) => `"${n.said}" (${n.kind}, used ${n.uses}×)`).join(" · ")}</p>
                </>
              )}
            </Card>
            <Card>
              <h3 className="mb-2 text-[14px] font-semibold">Most used commands</h3>
              <Table head={<tr><th className={th}>Operation</th><th className={thR}>Messages</th><th className={thR}>Needed Gemini</th></tr>}>
                {(sum.topOps ?? []).map((o) => (
                  <tr key={o.op}>
                    <td className="font-mono text-[12.5px]">{o.op}</td>
                    <td className="num text-right">{int(o.total)}</td>
                    <td className="num text-right">{int(o.ai)}</td>
                  </tr>
                ))}
              </Table>
            </Card>
          </div>
        )}

        <Card>
          <h3 className="mb-1 text-[14px] font-semibold">Suggestions to review</h3>
          <p className="mb-2 text-[12.5px] text-mute">Approved phrases only point to operations the app already has, and entries they start still need Confirm and the user&apos;s permissions. Anything that needs a new capability is marked as a code change.</p>
          {!pending.length ? (
            <Empty>No suggestions waiting.</Empty>
          ) : (
            <div className="space-y-3">
              {pending.map((s) => {
                const v = (s.validation ?? {}) as Validation;
                const params = s.params as Record<string, unknown>;
                return (
                  <div key={s.id} className="rounded-lg border border-line p-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[12.5px] text-mute">Original: &ldquo;{((s.examples as string[]) ?? [])[0] ?? "—"}&rdquo;</div>
                        <div className="font-mono text-[13.5px]">{s.pattern}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px]">
                          {s.kind === "command" ? <Tag tone="navy">{s.op}</Tag> : <Tag tone="mute">Needs a code change</Tag>}
                          {Object.keys(params).length > 0 && <span className="text-mute">values: {Object.entries(params).map(([k, x]) => `${k}=${String(x)}`).join(", ")}</span>}
                          {s.kind === "command" && <Tag tone={v.ok ? "good" : "bad"}>{v.ok ? "Passed all checks" : "Failed a check"}</Tag>}
                        </div>
                        <div className="mt-1 text-[12.5px]">{s.reason} {s.benefit}</div>
                      </div>
                      <DecideForms id={s.id} canApprove={s.kind === "command" && !!v.ok} />
                    </div>
                    <details className="mt-2 text-[12.5px]">
                      <summary className="cursor-pointer text-navy">View details</summary>
                      <ul className="mt-1 list-disc pl-5">
                        {((s.examples as string[]) ?? []).map((e) => (
                          <li key={e}>&ldquo;{e}&rdquo;</li>
                        ))}
                      </ul>
                      {!!v.checks?.length && (
                        <ul className="mt-2 space-y-0.5">
                          {v.checks.map((ch) => (
                            <li key={ch.name}>
                              {ch.ok ? "✓" : "✗"} {ch.name}: <span className="text-mute">{ch.detail}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </details>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card>
          <h3 className="mb-2 text-[14px] font-semibold">Phrase registry</h3>
          {!commands.length ? (
            <Empty>No learned phrases yet. Approved suggestions appear here, with every version kept.</Empty>
          ) : (
            <Table head={<tr><th className={th}>Phrase</th><th className={th}>Operation</th><th className={thR}>Version</th><th className={thR}>Used</th><th className={th}>Status</th><th className={th}></th></tr>}>
              {commands.map((cmd) => (
                <tr key={cmd.id}>
                  <td className="font-mono text-[12.5px]">{cmd.pattern}</td>
                  <td className="font-mono text-[12.5px]">{cmd.op}</td>
                  <td className="num text-right">v{cmd.version}</td>
                  <td className="num text-right">{int(cmd.uses)}</td>
                  <td>{cmd.active ? <Tag tone="good">Active{cmd.source === "auto" ? " (auto)" : ""}</Tag> : <Tag tone="mute">Off</Tag>}</td>
                  <td><CommandToggle id={cmd.id} active={cmd.active} /></td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <h3 className="mb-2 text-[14px] font-semibold">Runs</h3>
            {!runs.length ? (
              <Empty>No runs yet.</Empty>
            ) : (
              <Table head={<tr><th className={th}>Started</th><th className={th}>Status</th><th className={thR}>Messages</th><th className={thR}>New suggestions</th></tr>}>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="num whitespace-nowrap">{when(r.startedAt)}</td>
                    <td><Tag tone={r.status === "success" ? "good" : r.status === "failed" ? "bad" : "navy"}>{r.status}</Tag></td>
                    <td className="num text-right">{int(r.analysed)}</td>
                    <td className="num text-right">{int(r.suggestionsNew)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
          <Card>
            <h3 className="mb-2 text-[14px] font-semibold">Settings</h3>
            <LearningSettingsForm auto={setting(LEARN_AUTO_KEY) === "1"} days={Number(setting(LOG_DAYS_KEY) ?? LOG_DAYS_DEFAULT)} gap={st.gap} />
            <p className="mt-2 text-[12.5px] text-mute">Only the transcript text is kept (never the voice recording), and text that looks like a password or key is removed before saving. Older transcripts are blanked at the next run; counts stay.</p>
          </Card>
        </div>
      </div>
    </>
  );
}

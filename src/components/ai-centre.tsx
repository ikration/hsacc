"use client";
// The AI Learning Centre's buttons: Preview, Edit, Approve & Activate, Reject for suggestions;
// Preview, Edit, Deactivate / Reactivate for active queries; knowledge rules.
import { useState, useTransition } from "react";
import { ActionForm, Submit } from "./forms";
import { btnDanger, btnGhost, btnPrimary, inputCls, Field } from "./ui";
import { activateSuggestionAction, addKnowledgeAction, generateNowAction, previewQueryAction, previewSuggestionAction, rejectSuggestionAction, saveQueryEditAction, setKnowledgeAction, setQueryActiveAction, type CentreResult } from "@/lib/ai-centre-actions";

type Col = { key: string; label: string; type: string };
export type Sample = { columns: Col[]; rows: (string | number | boolean | null)[][]; total: number; period: { from: string; to: string; label: string } | null } | null;

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
function cell(v: string | number | boolean | null, type: string) {
  if (v == null || v === "") return "—";
  if (type === "money") return "₹" + inr.format(Number(v));
  if (type === "percent") return `${v}%`;
  if (type === "bool") return v ? "Yes" : "No";
  if (type === "number") return inr.format(Number(v));
  return String(v);
}

/** A query's output as a small table. */
export function SampleTable({ sample }: { sample: Sample }) {
  if (!sample) return <p className="text-[12.5px] text-mute">No sample yet: press Preview to run it on your data.</p>;
  if (!sample.rows.length) return <p className="text-[12.5px] text-mute">Ran on your data{sample.period ? ` (${sample.period.label})` : ""}: no rows right now.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full text-[12.5px]">
        <thead className="bg-bg text-mute">
          <tr>{sample.columns.map((c) => <th key={c.key} className={`px-2 py-1.5 font-medium ${["money", "number", "percent"].includes(c.type) ? "text-right" : "text-left"}`}>{c.label}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line">
          {sample.rows.map((r, i) => (
            <tr key={i}>{r.map((v, j) => <td key={j} className={`px-2 py-1 ${["money", "number", "percent"].includes(sample.columns[j].type) ? "num text-right" : ""}`}>{cell(v, sample.columns[j].type)}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <div className="px-2 py-1 text-[11.5px] text-mute">
        {sample.total > sample.rows.length ? `First ${sample.rows.length} of ${sample.total} rows` : `${sample.total} row${sample.total === 1 ? "" : "s"}`}
        {sample.period ? ` · ${sample.period.label} (${sample.period.from} to ${sample.period.to})` : " · as of now"}
      </div>
    </div>
  );
}

function ResultBox({ r }: { r: CentreResult }) {
  return (
    <div className={`mt-2 rounded-lg p-2.5 text-[12.5px] ${r.ok ? "bg-[#ecfdf3] text-[#05603a]" : "bg-[#fef3f2] text-[#b42318]"}`}>
      <div className="font-semibold">{r.message}</div>
      {r.review?.checks?.length ? (
        <ul className="mt-1 space-y-0.5 text-ink">
          {r.review.checks.map((c) => (
            <li key={c.name}>
              {c.ok ? "✓" : "✗"} {c.name}: <span className="text-mute">{c.detail}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {r.review?.sample !== undefined && r.review.sample && (
        <div className="mt-2">
          <SampleTable sample={r.review.sample as Sample} />
        </div>
      )}
    </div>
  );
}

type Editable = { id: number; title: string; description: string; phrases: string[]; spec: unknown };

function EditForm({ kind, q, onDone }: { kind: "suggestion" | "query"; q: Editable; onDone: (r: CentreResult) => void }) {
  const [title, setTitle] = useState(q.title);
  const [description, setDescription] = useState(q.description);
  const [phrases, setPhrases] = useState(q.phrases.join("\n"));
  const [spec, setSpec] = useState(JSON.stringify(q.spec, null, 2));
  const [busy, start] = useTransition();
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-line bg-bg p-3">
      <Field label="Title">
        <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="Description">
        <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Questions it answers (one per line; {party}, {item} or {group} for a name)">
        <textarea className={`${inputCls} min-h-20`} value={phrases} onChange={(e) => setPhrases(e.target.value)} />
      </Field>
      <Field label="Query definition (checked against the datasets before saving)">
        <textarea className={`${inputCls} min-h-48 font-mono text-[12px]`} value={spec} onChange={(e) => setSpec(e.target.value)} spellCheck={false} />
      </Field>
      <button type="button" className={btnPrimary} disabled={busy} onClick={() => start(async () => onDone(await saveQueryEditAction(kind, q.id, { title, description, phrases, spec })))}>
        {busy ? "Checking and testing…" : "Save and test"}
      </button>
    </div>
  );
}

/** Preview / Edit / Approve & Activate / Reject for one suggestion. */
export function SuggestionActions({ q }: { q: Editable }) {
  const [r, setR] = useState<CentreResult | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, start] = useTransition();
  const [what, setWhat] = useState("");
  const run = (label: string, f: () => Promise<CentreResult>) => {
    setWhat(label);
    start(async () => setR(await f()));
  };
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnGhost} disabled={busy} onClick={() => run("preview", () => previewSuggestionAction(q.id))}>{busy && what === "preview" ? "Running on your data…" : "Preview"}</button>
        <button type="button" className={btnGhost} disabled={busy} onClick={() => setEditing((x) => !x)}>{editing ? "Close edit" : "Edit"}</button>
        <button type="button" className={btnPrimary} disabled={busy} onClick={() => run("activate", () => activateSuggestionAction(q.id))}>{busy && what === "activate" ? "Validating and testing…" : "Approve & Activate"}</button>
        <button type="button" className={btnDanger} disabled={busy} onClick={() => run("reject", () => rejectSuggestionAction(q.id))}>Reject</button>
      </div>
      {editing && <EditForm kind="suggestion" q={q} onDone={(x) => { setR(x); if (x.ok) setEditing(false); }} />}
      {r && <ResultBox r={r} />}
    </div>
  );
}

/** Preview / Edit / Deactivate for one active query. */
export function QueryActions({ q, active }: { q: Editable; active: boolean }) {
  const [r, setR] = useState<CentreResult | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, start] = useTransition();
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnGhost} disabled={busy} onClick={() => start(async () => setR(await previewQueryAction(q.id)))}>{busy ? "Running…" : "Preview"}</button>
        <button type="button" className={btnGhost} onClick={() => setEditing((x) => !x)}>{editing ? "Close edit" : "Edit"}</button>
        <ActionForm action={setQueryActiveAction}>
          <input type="hidden" name="id" value={q.id} />
          <input type="hidden" name="active" value={active ? "0" : "1"} />
          <Submit className={active ? btnDanger : btnGhost}>{active ? "Deactivate" : "Reactivate"}</Submit>
        </ActionForm>
      </div>
      {editing && <EditForm kind="query" q={q} onDone={(x) => { setR(x); if (x.ok) setEditing(false); }} />}
      {r && <ResultBox r={r} />}
    </div>
  );
}

export function KnowledgeAdd() {
  return (
    <ActionForm action={addKnowledgeAction} className="flex flex-wrap items-end gap-2" resetOnOk>
      <Field label="Add a rule Shop Agent should keep in mind" className="min-w-[260px] flex-1">
        <input name="text" className={inputCls} placeholder='e.g. "Retail means sales without a party name"' maxLength={500} />
      </Field>
      <Submit>Add</Submit>
    </ActionForm>
  );
}

export function KnowledgeToggle({ id, status }: { id: number; status: string }) {
  return (
    <div className="flex gap-2">
      {status !== "active" && (
        <ActionForm action={setKnowledgeAction}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="status" value="active" />
          <Submit className={btnPrimary}>{status === "pending" ? "Approve" : "Switch on"}</Submit>
        </ActionForm>
      )}
      {status !== "off" && (
        <ActionForm action={setKnowledgeAction}>
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="status" value="off" />
          <Submit className={btnGhost}>{status === "pending" ? "Reject" : "Switch off"}</Submit>
        </ActionForm>
      )}
    </div>
  );
}

export function GenerateNow() {
  return (
    <ActionForm action={generateNowAction} className="flex flex-col items-start gap-1">
      <Submit className={btnGhost}>Check for new suggestions now</Submit>
    </ActionForm>
  );
}

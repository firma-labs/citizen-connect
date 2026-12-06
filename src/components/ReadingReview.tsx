"use client";

import type { ReactNode } from "react";
import { useI18n, type Locale, type MessageKey } from "@/lib/i18n";
import { CATEGORIES, LANGUAGES, PAGE_TYPES, PRIORITIES, dept, refLabel } from "@/lib/reference";
import { REVIEW_FIELDS, asSaved, differingFields, readingValues, verdictBasis, type ReviewField } from "@/lib/review";
import type { EvaluationView, ReviewVerdict, VerifiedFields } from "@/lib/types";
import { Icon } from "./ui/Icon";

// The screens of a test run (PRD §9) and of the blind comparison of two AI
// engines: the two unnamed tabs, the "acceptable / not acceptable" marks, and
// the second reading with a verdict on every detail that differs from the form.
// Nothing here says, or knows, which engine wrote which reading.

type Reading = EvaluationView["readings"][number];

/** A verdict on one field of Reading 2, with the pair of values it was given against. */
export type Verdicts = Partial<Record<ReviewField, { verdict: ReviewVerdict; basis: string }>>;
/** "<position>:<item>" → acceptable. */
export type Marks = Record<string, boolean>;
export const markKey = (position: number, item: "summary" | "recommendation") => `${position}:${item}`;

/** Two answers side by side; neither is chosen to begin with. */
export function TwoChoice<T extends string>({
  name,
  legend,
  value,
  onChange,
  options,
  note,
}: {
  name: string;
  legend: ReactNode;
  value: T | null;
  onChange: (v: T) => void;
  options: [{ value: T; label: string; tone?: "bad" }, { value: T; label: string; tone?: "bad" }];
  note?: ReactNode;
}) {
  return (
    <fieldset id={`choice-${name}`} className="scroll-mt-24">
      <legend className="font-semibold text-ink">{legend}</legend>
      {note && <p className="mt-0.5 text-[0.92rem] text-ink-2">{note}</p>}
      <div className="mt-2 grid grid-cols-2 overflow-hidden rounded-[var(--radius-button)] border border-line bg-surface">
        {options.map((o) => {
          const on = o.value === value;
          return (
            <label
              key={o.value}
              className={`flex min-h-12 cursor-pointer items-center justify-center gap-1.5 border-line px-2 text-center font-semibold leading-tight transition-colors [&:not(:first-child)]:border-l has-[:focus-visible]:outline has-[:focus-visible]:outline-[3px] has-[:focus-visible]:-outline-offset-4 has-[:focus-visible]:outline-ink ${
                on ? (o.tone === "bad" ? "bg-red-600 text-white" : "bg-primary text-on-primary") : "text-ink-2 hover:bg-primary/8"
              }`}
            >
              <input type="radio" name={name} value={o.value} checked={on} onChange={() => onChange(o.value)} className="sr-only" />
              {on && <Icon name={o.tone === "bad" ? "close" : "check"} size={18} />}
              {o.label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** "Acceptable / Not acceptable" on a summary or a department recommendation. */
export function MarkChoice({
  position,
  item,
  marks,
  setMark,
  note,
}: {
  position: number;
  item: "summary" | "recommendation";
  marks: Marks;
  setMark: (key: string, acceptable: boolean) => void;
  note?: ReactNode;
}) {
  const { t } = useI18n();
  const key = markKey(position, item);
  const value = key in marks ? (marks[key] ? "yes" : "no") : null;
  return (
    <div className="rounded-[var(--radius-panel)] bg-surface-container p-4">
      <TwoChoice
        name={`mark-${position}-${item}`}
        legend={t(item === "summary" ? "review.mark.summary" : "review.mark.recommendation")}
        note={note}
        value={value}
        onChange={(v) => setMark(key, v === "yes")}
        options={[
          { value: "yes", label: t("review.mark.acceptable") },
          { value: "no", label: t("review.mark.notAcceptable"), tone: "bad" },
        ]}
      />
    </div>
  );
}

/** The two unnamed tabs. `todo` puts a dot on a tab that still has something to judge. */
export function ReadingTabs({ tab, onChange, todo }: { tab: 0 | 1; onChange: (tab: 0 | 1) => void; todo: [boolean, boolean] }) {
  const { t, num } = useI18n();
  return (
    <div role="tablist" aria-label={t("review.tabs")} className="sticky top-14 z-[5] -mx-4 grid grid-cols-2 border-b border-rule bg-surface/95 px-4 backdrop-blur-md lg:top-16">
      {([0, 1] as const).map((i) => {
        const on = tab === i;
        return (
          <button
            key={i}
            type="button"
            role="tab"
            id={`tab-reading-${i + 1}`}
            aria-selected={on}
            aria-controls={`panel-reading-${i + 1}`}
            onClick={() => onChange(i)}
            className={`relative flex min-h-12 items-center justify-center gap-2 px-2 font-semibold transition-colors ${on ? "text-primary" : "text-ink-3 hover:bg-ink/5 hover:text-ink"}`}
          >
            {t("review.reading", { n: num(i + 1) })}
            {todo[i] && <span aria-hidden className="h-2 w-2 rounded-full bg-marigold-500" />}
            {on && <span aria-hidden className="absolute inset-x-6 bottom-0 h-[3px] rounded-t-full bg-primary" />}
          </button>
        );
      })}
    </div>
  );
}

/** A field's value as text, in the reader's language. Null when there is nothing. */
function shown(key: ReviewField, values: VerifiedFields, locale: Locale): string | null {
  const v = values[key];
  switch (key) {
    case "language":
      return refLabel(LANGUAGES.find((l) => l.code === v), locale) || String(v);
    case "category":
      return refLabel(CATEGORIES.find((c) => c.code === v), locale) || String(v);
    case "department":
      return refLabel(dept(v as string), locale) || String(v);
    case "priority":
      return refLabel(PRIORITIES.find((p) => p.code === v), locale) || String(v);
    case "secondary_departments":
      return (v as string[]).length ? (v as string[]).map((c) => refLabel(dept(c), locale) || c).join(", ") : null;
    case "prior_follow_ups":
    case "attachments":
    case "signatories":
      return (v as string[]).length ? (v as string[]).join("\n") : null;
    default:
      return typeof v === "string" && v.trim() ? v : null;
  }
}

/** What is still to judge on Reading 2: differing fields without a standing verdict. */
export function unjudged(reading: Reading, form: VerifiedFields, verdicts: Verdicts, forced: readonly string[]): ReviewField[] {
  const values = readingValues(reading.reader, reading.reasoner);
  const differing = new Set<ReviewField>(differingFields(values, form));
  for (const f of forced) if (REVIEW_FIELDS.some((x) => x.key === f)) differing.add(f as ReviewField);
  return [...differing].filter((f) => verdicts[f]?.basis !== verdictBasis(values, form, f));
}

/** The verdicts to send: only those still standing against the values now in the form. */
export function standingVerdicts(reading: Reading, form: VerifiedFields, verdicts: Verdicts): Record<string, ReviewVerdict> {
  const values = readingValues(reading.reader, reading.reasoner);
  const out: Record<string, ReviewVerdict> = {};
  for (const { key } of REVIEW_FIELDS) {
    const v = verdicts[key];
    if (v && v.basis === verdictBasis(values, form, key)) out[key] = v.verdict;
  }
  return out;
}

/**
 * Reading 2: read-only, beside the form of Reading 1. Every detail that is not
 * exactly what the form holds is shown with both values and asks for a verdict;
 * the rest are folded away. Then its summary and its department recommendation,
 * each with a mark.
 */
export function SecondReading({
  reading,
  form,
  verdicts,
  setVerdict,
  marks,
  setMark,
  forced,
}: {
  reading: Reading;
  form: VerifiedFields;
  verdicts: Verdicts;
  setVerdict: (field: ReviewField, verdict: ReviewVerdict, basis: string) => void;
  marks: Marks;
  setMark: (key: string, acceptable: boolean) => void;
  /** Fields the server said differ, whatever this screen worked out. */
  forced: readonly string[];
}) {
  const { t, num, locale } = useI18n();
  const values = readingValues(reading.reader, reading.reasoner);
  const saved = asSaved(form);
  const differing = new Set<ReviewField>(differingFields(values, form));
  for (const f of forced) if (REVIEW_FIELDS.some((x) => x.key === f)) differing.add(f as ReviewField);
  const different = REVIEW_FIELDS.filter((f) => differing.has(f.key));
  const same = REVIEW_FIELDS.filter((f) => !differing.has(f.key));
  const language = reading.reader.language;
  const nothing = <span className="text-ink-3">{t("review.empty")}</span>;

  return (
    <div className="space-y-8">
      <p className="text-ink-2">{t("review.second.hint")}</p>

      <section className="space-y-4" aria-labelledby="second-differs">
        <h2 id="second-differs" className="text-[1.15rem] font-bold">
          {t("review.second.differs", { n: different.length })}
        </h2>
        {different.map((f) => {
          const basis = verdictBasis(values, form, f.key);
          const standing = verdicts[f.key]?.basis === basis ? verdicts[f.key]!.verdict : null;
          return (
            <div key={f.key} id={`second-${f.key}`} className={`scroll-mt-24 rounded-[var(--radius-panel)] p-4 ${standing ? "bg-surface-container" : "bg-marigold-50"}`}>
              <p className="font-bold">{t(f.label)}</p>
              <dl className="mt-2 grid gap-3 sm:grid-cols-2">
                <div>
                  <dt className="text-[0.85rem] font-semibold text-ink-3">{t("review.second.thisReading")}</dt>
                  <dd className="mt-0.5 whitespace-pre-line break-words font-semibold">{shown(f.key, values, locale) ?? nothing}</dd>
                </div>
                <div>
                  <dt className="text-[0.85rem] font-semibold text-ink-3">{t("review.second.inForm")}</dt>
                  <dd className="mt-0.5 whitespace-pre-line break-words">{shown(f.key, saved, locale) ?? nothing}</dd>
                </div>
              </dl>
              <div className="mt-3">
                <TwoChoice<ReviewVerdict>
                  name={`verdict-${f.key}`}
                  legend={<span className="text-[0.92rem] font-semibold text-ink-2">{t("review.verdict.legend")}</span>}
                  value={standing}
                  onChange={(v) => setVerdict(f.key, v, basis)}
                  options={[
                    { value: "wrong", label: t("review.verdict.wrong"), tone: "bad" },
                    { value: "also_acceptable", label: t("review.verdict.alsoAcceptable") },
                  ]}
                />
              </div>
            </div>
          );
        })}
        {same.length > 0 && (
          <details className="card">
            <summary className="flex min-h-14 cursor-pointer items-center gap-2 px-4 font-semibold">
              <Icon name="check" className="text-mint-700" />
              {t("review.second.matching", { n: num(same.length) })}
            </summary>
            <dl className="grid gap-x-5 gap-y-3 border-t border-rule p-4 sm:grid-cols-2">
              {same.map((f) => (
                <div key={f.key}>
                  <dt className="text-[0.85rem] font-semibold text-ink-3">{t(f.label)}</dt>
                  <dd className="mt-0.5 whitespace-pre-line break-words">{shown(f.key, values, locale) ?? nothing}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </section>

      <section className="space-y-4" aria-labelledby="second-summary">
        <h2 id="second-summary" className="text-[1.15rem] font-bold">
          {t("review.summary")}
        </h2>
        <div className="card space-y-3 p-4">
          <p lang={language === "other" ? undefined : language} className="whitespace-pre-line leading-relaxed">
            {values.summary_local}
          </p>
          <p lang="en" className="whitespace-pre-line leading-relaxed text-ink-2">
            {values.summary_en}
          </p>
        </div>
        <MarkChoice position={reading.position} item="summary" marks={marks} setMark={setMark} />
      </section>

      <section className="space-y-4" aria-labelledby="second-recommendation">
        <h2 id="second-recommendation" className="text-[1.15rem] font-bold">
          {t("review.recommendation")}
        </h2>
        <dl className="card grid gap-x-5 gap-y-3 p-4 sm:grid-cols-2">
          {(["department", "secondary_departments", "category", "priority"] as const).map((k) => (
            <div key={k}>
              <dt className="text-[0.85rem] font-semibold text-ink-3">{t(REVIEW_FIELDS.find((f) => f.key === k)!.label as MessageKey)}</dt>
              <dd className="mt-0.5 font-semibold">{shown(k, values, locale) ?? nothing}</dd>
            </div>
          ))}
          {reading.reasoner.priority_reason && <p className="text-[0.92rem] text-ink-2 sm:col-span-2">{t("field.priority.reason", { r: reading.reasoner.priority_reason })}</p>}
        </dl>
        <MarkChoice position={reading.position} item="recommendation" marks={marks} setMark={setMark} />
      </section>

      <details className="card">
        <summary className="flex min-h-14 cursor-pointer items-center gap-2 px-4 font-semibold">
          <Icon name="doc" className="text-ink-2" />
          {t("verify.transcription")}
        </summary>
        <div className="space-y-4 border-t border-rule p-4">
          {reading.reader.pages.map((p) => (
            <div key={p.page_number}>
              <p className="text-[0.9rem] font-semibold text-ink-3">
                {t("capture.page", { n: p.page_number })} · {refLabel(PAGE_TYPES.find((x) => x.code === p.page_type), locale)}
              </p>
              <p className="mt-1 whitespace-pre-wrap leading-relaxed">{p.transcription}</p>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}

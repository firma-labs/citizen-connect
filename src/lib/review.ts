import type { MessageKey } from "@/lib/i18n";
import { normaliseMobile } from "@/lib/token";
import type { ReaderOutput, ReasonerOutput, VerifiedFields } from "@/lib/types";

// The review of a second AI reading (the blind comparison): which of its
// fields differ from the values in the form. The database decides this again
// when the verification is saved (record_secondary_review, with the same
// field list and the same exact comparison) and refuses a difference that has
// no verdict, so this file only has to agree with it, not replace it.

/** A field of the intake form that a second reading is judged on. The two summaries are judged by their mark instead. */
export type ReviewField = Exclude<keyof VerifiedFields, "summary_en" | "summary_local">;

export const REVIEW_FIELDS: { key: ReviewField; label: MessageKey }[] = [
  { key: "applicant_name_original", label: "field.nameOriginal" },
  { key: "applicant_name_roman", label: "field.nameRoman" },
  { key: "mobile", label: "field.mobile.label" },
  { key: "address", label: "field.address" },
  { key: "locality", label: "field.locality" },
  { key: "taluka", label: "field.taluka" },
  { key: "district", label: "field.district" },
  { key: "letter_date", label: "field.date" },
  { key: "language", label: "field.language" },
  { key: "subject", label: "field.subject" },
  { key: "category", label: "field.category" },
  { key: "department", label: "field.department" },
  { key: "secondary_departments", label: "field.secondary" },
  { key: "priority", label: "field.priority.label" },
  { key: "prior_follow_ups", label: "field.followUps" },
  { key: "attachments", label: "field.attachments" },
  { key: "signatories", label: "field.signatories" },
];

/** One reading's values for the form's fields: the same places as FIELD_SOURCES in the pipeline. */
export function readingValues(reader: ReaderOutput, reasoner: ReasonerOutput): VerifiedFields {
  const f = reader.fields;
  return {
    applicant_name_original: f.applicant_name_original,
    applicant_name_roman: f.applicant_name_roman,
    mobile: f.mobile,
    address: f.address,
    locality: f.locality,
    taluka: f.taluka,
    district: f.district,
    letter_date: f.letter_date,
    subject: f.subject,
    language: reader.language,
    summary_en: reasoner.summary_en,
    summary_local: reasoner.summary_local,
    category: reasoner.category,
    department: reasoner.department,
    secondary_departments: reasoner.secondary_departments,
    priority: reasoner.priority,
    prior_follow_ups: f.prior_follow_ups,
    attachments: f.attachments,
    signatories: f.signatories,
  };
}

/** The form's values as they will be saved (the mobile number is normalised on save). */
export const asSaved = (form: VerifiedFields): VerifiedFields => ({ ...form, mobile: normaliseMobile(form.mobile) });

/** A value as the database compares it: nothing is null, a missing list is empty. */
const canonical = (v: unknown) => JSON.stringify(v ?? null);

/** The fields where the reading's value is not exactly the value in the form. */
export function differingFields(reading: VerifiedFields, form: VerifiedFields): ReviewField[] {
  const saved = asSaved(form);
  return REVIEW_FIELDS.map((f) => f.key).filter((k) => canonical(reading[k]) !== canonical(saved[k]));
}

/** What a verdict was given against: it stands only while both values stay as they were. */
export const verdictBasis = (reading: VerifiedFields, form: VerifiedFields, field: ReviewField) =>
  `${canonical(reading[field])}\n${canonical(asSaved(form)[field])}`;

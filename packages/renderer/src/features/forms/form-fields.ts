import type { ClusterIconName } from "../../components/ClusterIcon";

export type FieldType = "short_text" | "long_text" | "number" | "date" | "email" | "url" | "select" | "multi_select" | "checkbox" | "radio" | "acknowledgement" | "initials" | "signature" | "timezone";
export type Condition = { fieldId: string; equals: string | boolean };
export type Field = { id: string; label: string; description: string; type: FieldType; required: boolean; options: string[]; profileMappingKey?: string | null; visibleWhen?: Condition | null };
/** A question that can be added: everything but its place in the form. */
export type Question = { label: string; type: FieldType; description?: string; required?: boolean; options?: readonly string[]; profileMappingKey?: string | null };

export const TYPES: ReadonlyArray<{ type: FieldType; label: string; icon: ClusterIconName }> = [
  { type: "short_text", label: "Short answer", icon: "minus" }, { type: "long_text", label: "Paragraph", icon: "text" },
  { type: "radio", label: "Multiple choice", icon: "circle" }, { type: "multi_select", label: "Checkboxes", icon: "check" }, { type: "select", label: "Dropdown", icon: "chevron-down" },
  { type: "checkbox", label: "Yes / no", icon: "square" }, { type: "number", label: "Number", icon: "type" }, { type: "date", label: "Date", icon: "calendar" },
  { type: "email", label: "Email", icon: "mail" }, { type: "url", label: "Link", icon: "link" }, { type: "timezone", label: "Time zone", icon: "clock" },
  { type: "acknowledgement", label: "Has to agree", icon: "lock" }, { type: "initials", label: "Initials", icon: "pen" }, { type: "signature", label: "Signature", icon: "pen" },
];
export const typeOf = (type: FieldType) => TYPES.find((item) => item.type === type) || TYPES[0];

/** Common questions, ready to drop in. The profile ones fill in the account when an applicant is hired. */
export const READY_QUESTIONS: readonly Question[] = [
  { label: "What should we call you?", type: "short_text", required: true, profileMappingKey: "displayName" },
  { label: "Email", type: "email", required: true, profileMappingKey: "email" },
  { label: "Discord username", type: "short_text" },
  { label: "Pronouns", type: "short_text", profileMappingKey: "pronouns" },
  { label: "Time zone", type: "timezone", required: true, profileMappingKey: "timezone" },
  { label: "Link to your work", type: "url" },
  { label: "How much experience do you have?", type: "radio", options: ["Just starting", "A year or two", "Three years or more", "It's my job"] },
  { label: "Which tools do you use?", type: "multi_select", options: ["Unreal Engine", "Unity", "Blender", "Maya", "Photoshop", "Substance", "Git", "Something else"] },
  { label: "Hours a week you can give", type: "radio", options: ["Under 5", "5 to 10", "10 to 20", "More than 20"] },
  { label: "Which days work for you?", type: "multi_select", options: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] },
  { label: "When could you start?", type: "date" },
  { label: "How would you rate it?", type: "radio", options: ["1", "2", "3", "4", "5"] },
  { label: "How did you hear about us?", type: "select", options: ["Discord", "YouTube", "A friend", "Search", "Somewhere else"] },
  { label: "I'm 18 or older", type: "checkbox" },
  { label: "I agree to the rules", type: "acknowledgement", required: true },
  { label: "Anything else?", type: "long_text" },
];

const CHOICE = new Set<FieldType>(["radio", "multi_select", "select"]);
const YES_NO = new Set<FieldType>(["checkbox", "acknowledgement"]);
export const isChoice = (type: FieldType) => CHOICE.has(type);
export const canDecide = (field: Field) => CHOICE.has(field.type) || YES_NO.has(field.type);
export const isYesNo = (type: FieldType) => YES_NO.has(type);

const keyOf = (label: string) => label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
const NEW = "new_";
let made = 0;
/** A stand-in until the question is saved and gets a name of its own. */
const newId = () => `${NEW}${Date.now().toString(36)}${(made += 1).toString(36)}`;

export const fieldFrom = (question: Question): Field => ({
  id: newId(), label: question.label, description: question.description || "", type: question.type, required: Boolean(question.required),
  options: question.options?.length ? [...question.options] : isChoice(question.type) ? ["Option 1", "Option 2"] : [], profileMappingKey: question.profileMappingKey || null, visibleWhen: null,
});
export const questionFrom = ({ label, type, description, required, options, profileMappingKey }: Field): Question => ({ label, type, description, required, options: [...options], profileMappingKey: profileMappingKey || null });
/** A template's questions, keeping "only ask if" between them. */
export function fieldsFrom(questions: ReadonlyArray<Question & { id?: string; visibleWhen?: Condition | null }>): Field[] {
  const added = questions.map((question) => fieldFrom(question));
  return added.map((field, index) => {
    const wanted = questions[index].visibleWhen, source = wanted ? questions.findIndex((question) => question.id === wanted.fieldId) : -1;
    return wanted && source >= 0 ? { ...field, visibleWhen: { ...wanted, fieldId: added[source].id } } : field;
  });
}

export const insertFields = (fields: Field[], index: number, added: Field[]) => [...fields.slice(0, index), ...added, ...fields.slice(index)];
/** Moves a question into a gap: 0 is above the first, `fields.length` is below the last. */
export function moveField(fields: Field[], id: string, gap: number) {
  const from = fields.findIndex((field) => field.id === id);
  if (from < 0 || gap === from || gap === from + 1) return fields;
  const rest = fields.filter((field) => field.id !== id);
  return insertFields(rest, gap > from ? gap - 1 : gap, [fields[from]]);
}

/** Drops an "only ask if" that can't come true: its question is gone, or that answer isn't offered. */
export const settle = (fields: Field[]) => fields.map((field) => {
  if (!field.visibleWhen) return field;
  const source = fields.find((item) => item.id === field.visibleWhen!.fieldId), { equals } = field.visibleWhen;
  const possible = source && source !== field && (isYesNo(source.type) ? typeof equals === "boolean" : isChoice(source.type) && typeof equals === "string" && source.options.includes(equals));
  return possible ? field : { ...field, visibleWhen: null };
});

/** Changing an answer's wording carries along the questions that depend on it. */
export function renameOption(fields: Field[], id: string, index: number, value: string) {
  const before = fields.find((field) => field.id === id)?.options[index];
  return fields.map((field) => field.id === id ? { ...field, options: field.options.map((option, at) => at === index ? value : option) }
    : field.visibleWhen?.fieldId === id && field.visibleWhen.equals === before ? { ...field, visibleWhen: { fieldId: id, equals: value } } : field);
}

/** Its question has to come first, or nobody has answered it yet. */
export const asksTooEarly = (fields: Field[], index: number) => Boolean(fields[index].visibleWhen) && fields.findIndex((field) => field.id === fields[index].visibleWhen!.fieldId) >= index;

/** What gets saved: tidy wording, and a lasting name for each new question. Saved questions keep theirs, so answers stay matched. */
export function finishFields(fields: Field[]): Field[] {
  const taken = new Set(fields.filter((field) => !field.id.startsWith(NEW)).map((field) => field.id.toLowerCase())), renamed = new Map<string, string>();
  const named = fields.map((field, index) => {
    const label = field.label.trim() || `Question ${index + 1}`;
    let id = field.id;
    if (id.startsWith(NEW)) {
      const base = keyOf(label) || `question_${index + 1}`;
      id = base;
      for (let count = 2; taken.has(id); count += 1) id = `${base}_${count}`;
      taken.add(id);
      renamed.set(field.id, id);
    }
    return { ...field, id, label, description: field.description.trim(), options: field.options.map((option) => option.trim()).filter(Boolean) };
  });
  return named.map((field) => field.visibleWhen ? { ...field, visibleWhen: { fieldId: renamed.get(field.visibleWhen.fieldId) || field.visibleWhen.fieldId, equals: typeof field.visibleWhen.equals === "string" ? field.visibleWhen.equals.trim() : field.visibleWhen.equals } } : field);
}

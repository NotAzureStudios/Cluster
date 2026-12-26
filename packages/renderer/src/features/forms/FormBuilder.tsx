import { useEffect, useRef, useState, type ReactNode } from "react";
import { DndContext, DragOverlay, MouseSensor, TouchSensor, useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import { STUDIO_FORM_TEMPLATES } from "@cluster/shared";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { useServerState } from "../../core/server-state";
import { asksTooEarly, canDecide, fieldFrom, fieldsFrom, insertFields, isChoice, isYesNo, moveField, questionFrom, READY_QUESTIONS, renameOption, settle, typeOf, TYPES, type Field, type FieldType, type Question } from "./form-fields";

export type FormTemplate = (typeof STUDIO_FORM_TEMPLATES)[number];
type Dragged = { label: string; icon: ClusterIconName; id?: string; question?: Question };

/** The questions: drag them into order, or drag new ones in from the list beside them. */
export function FormBuilder({ fields, onChange, onTemplate, children }: { fields: Field[]; onChange: (fields: Field[]) => void; onTemplate: (template: FormTemplate) => void; children: ReactNode }) {
  const [saved, setSaved] = useServerState<Question[]>("studio", "templates.form-questions", [], { merge: (value) => Array.isArray(value) ? value.filter((item) => item && typeof item.label === "string" && TYPES.some((type) => type.type === item.type)) : [] });
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [gap, setGap] = useState<number | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const focusNext = useRef<string | null>(null);
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }), useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }));

  const change = (next: Field[]) => onChange(settle(next));
  const patch = (id: string, value: Partial<Field>) => change(fields.map((field) => field.id === id ? { ...field, ...value } : field));
  function add(questions: Question[], at?: number) {
    const place = at ?? (current && fields.some((field) => field.id === current) ? fields.findIndex((field) => field.id === current) + 1 : fields.length);
    const added = fieldsFrom(questions);
    focusNext.current = added[0]?.id || null;
    change(insertFields(fields, place, added));
  }
  // A new question is ready to type in, and in view.
  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    focusNext.current = null;
    const card = list.current?.querySelector<HTMLElement>(`[data-question="${id}"]`);
    card?.scrollIntoView({ block: "nearest" });
    card?.querySelector<HTMLInputElement>(".fe-q__label")?.select();
  }, [fields]);

  // Where the pointer is, not where the dragged thing's middle is.
  useEffect(() => {
    if (!dragged) return;
    const track = (event: MouseEvent | TouchEvent) => {
      const point = "touches" in event ? event.touches[0] : event;
      if (!point) return;
      pointer.current = { x: point.clientX, y: point.clientY };
      findGap();
    };
    window.addEventListener("mousemove", track, true);
    window.addEventListener("touchmove", track, true);
    return () => { window.removeEventListener("mousemove", track, true); window.removeEventListener("touchmove", track, true); };
  }, [dragged]);
  function findGap() {
    const box = list.current?.getBoundingClientRect(), { x, y } = pointer.current;
    if (!box || x < box.left - 40 || x > box.right + 40) { setGap(null); return; }
    const cards = [...list.current!.querySelectorAll<HTMLElement>("[data-question]")];
    setGap(cards.filter((card) => { const rect = card.getBoundingClientRect(); return y > rect.top + rect.height / 2; }).length);
  }
  function drop() {
    if (dragged && gap !== null) {
      if (dragged.id) change(moveField(fields, dragged.id, gap));
      else if (dragged.question) add([dragged.question], gap);
    }
    setDragged(null); setGap(null);
  }

  const blank = (type: FieldType): Question => ({ label: "", type });
  const same = (question: Question, field: Field) => question.label === field.label.trim() && question.type === field.type;
  const palette = (id: string, question: Question, label: string, icon: ClusterIconName, onRemove?: () => void) => <PaletteItem key={id} id={id} dragged={{ label, icon, question }} onAdd={() => add([question])} onRemove={onRemove} />;
  const templates = STUDIO_FORM_TEMPLATES.map((template) => ({ id: template.key, label: template.title, onSelect: () => onTemplate(template) }));

  return <DndContext sensors={sensors} autoScroll onDragStart={(event) => setDragged(event.active.data.current as Dragged)} onDragMove={findGap} onDragEnd={drop} onDragCancel={() => { setDragged(null); setGap(null); }}>
    <div className="fb" data-dragging={dragged ? "" : undefined}>
      <aside className="fb-palette" aria-label="Add a question">
        <small>Blank</small>
        {TYPES.map((item) => palette(`type:${item.type}`, blank(item.type), item.label, item.icon))}
        {saved.length ? <><small>Saved</small>{saved.map((question, index) => palette(`saved:${index}`, question, question.label, typeOf(question.type).icon, () => setSaved((all) => all.filter((_, at) => at !== index))))}</> : null}
        <small>Ready-made</small>
        {READY_QUESTIONS.map((question) => palette(`ready:${question.label}`, question, question.label, typeOf(question.type).icon))}
      </aside>
      <div className="fe-doc">
        {children}
        {fields.length ? null : <section className="fb-start" aria-label="Start from a template">
          <small>Start from a template, or drag questions in</small>
          <div>{STUDIO_FORM_TEMPLATES.map((template) => <button type="button" key={template.key} onClick={() => onTemplate(template)}><b>{template.title}</b><span>{template.fields.length} questions</span></button>)}</div>
        </section>}
        <div ref={list} className="fb-list">
          {fields.map((field, index) => <div key={field.id}>
            {gap === index ? <i className="fb-drop" /> : null}
            <QuestionCard field={field} index={index} fields={fields} isSaved={saved.some((question) => same(question, field))} onFocus={() => setCurrent(field.id)}
              onPatch={(value) => patch(field.id, value)} onRenameOption={(at, value) => onChange(renameOption(fields, field.id, at, value))}
              onMove={(delta) => change(moveField(fields, field.id, delta < 0 ? index - 1 : index + 2))}
              onDuplicate={() => { const copy = { ...fieldFrom(questionFrom(field)), visibleWhen: field.visibleWhen || null }; focusNext.current = copy.id; change(insertFields(fields, index + 1, [copy])); }}
              onRemove={() => change(fields.filter((item) => item.id !== field.id))}
              onSave={() => setSaved((all) => all.some((question) => same(question, field)) ? all.filter((question) => !same(question, field)) : [...all, { ...questionFrom(field), label: field.label.trim() }].slice(-60))} />
          </div>)}
          {gap === fields.length ? <i className="fb-drop" /> : null}
        </div>
        <div className="fe-add">
          <ClusterButton onClick={() => add([blank("short_text")], fields.length)}><ClusterIcon name="plus" /> Add question</ClusterButton>
          <ClusterActionMenu label="More to add" triggerLabel="More" items={[
            { id: "types", label: "Blank", icon: "plus", items: TYPES.map((item) => ({ id: item.type, label: item.label, icon: item.icon, onSelect: () => add([blank(item.type)], fields.length) })) },
            { id: "ready", label: "Ready-made", icon: "star", items: [...saved, ...READY_QUESTIONS].map((question, index) => ({ id: `${index}`, label: question.label, icon: typeOf(question.type).icon, onSelect: () => add([question], fields.length) })) },
            { id: "templates", label: "A whole template", icon: "list", items: templates },
          ]} />
        </div>
      </div>
    </div>
    <DragOverlay dropAnimation={null}>{dragged ? <div className="fb-ghost"><ClusterIcon name={dragged.icon} />{dragged.label || "Question"}</div> : null}</DragOverlay>
  </DndContext>;
}

function PaletteItem({ id, dragged, onAdd, onRemove }: { id: string; dragged: Dragged; onAdd: () => void; onRemove?: () => void }) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id, data: dragged });
  return <div className="fb-item" data-dragging={isDragging || undefined}>
    <button ref={setNodeRef} type="button" title={dragged.label} {...listeners} onClick={onAdd}><ClusterIcon name={dragged.icon} /><span>{dragged.label}</span></button>
    {onRemove ? <button type="button" className="fb-item__x" aria-label={`Forget "${dragged.label}"`} title="Remove from saved" onClick={onRemove}><ClusterIcon name="close" /></button> : null}
  </div>;
}

function QuestionCard({ field, index, fields, isSaved, onFocus, onPatch, onRenameOption, onMove, onDuplicate, onRemove, onSave }: {
  field: Field; index: number; fields: Field[]; isSaved: boolean; onFocus: () => void; onPatch: (value: Partial<Field>) => void; onRenameOption: (at: number, value: string) => void;
  onMove: (delta: -1 | 1) => void; onDuplicate: () => void; onRemove: () => void; onSave: () => void;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `question:${field.id}`, data: { id: field.id, label: field.label || `Question ${index + 1}`, icon: typeOf(field.type).icon } satisfies Dragged });
  const options = useRef<HTMLDivElement | null>(null);
  const sources = fields.slice(0, index).filter(canDecide);
  const condition = field.visibleWhen, source = condition ? fields.find((item) => item.id === condition.fieldId) : null;
  const tooEarly = asksTooEarly(fields, index);
  const firstAnswer = (item: Field) => isYesNo(item.type) ? true : item.options[0];
  /** Enter adds the next answer; pasting a list adds them all. */
  function addOptions(at: number, texts: string[]) {
    onPatch({ options: [...field.options.slice(0, at), ...texts, ...field.options.slice(at)] });
    window.setTimeout(() => options.current?.querySelectorAll("input")[at + texts.length - 1]?.select());
  }
  const nextOption = () => { let count = field.options.length + 1; while (field.options.includes(`Option ${count}`)) count += 1; return `Option ${count}`; };

  return <section className="fe-card fb-card" data-question={field.id} data-dragging={isDragging || undefined} onFocusCapture={onFocus}>
    <button ref={setNodeRef} type="button" className="fb-grip" title="Drag to move" aria-label={`Move question ${index + 1}`} {...listeners}
      onKeyDown={(event) => { if (event.key === "ArrowUp" || event.key === "ArrowDown") { event.preventDefault(); if (event.key === "ArrowUp" ? index > 0 : index < fields.length - 1) onMove(event.key === "ArrowUp" ? -1 : 1); } }}><ClusterIcon name="drag" /></button>
    <div className="fe-q">
      <input className="fe-q__label" value={field.label} maxLength={200} onChange={(event) => onPatch({ label: event.target.value })} placeholder={`Question ${index + 1}`} aria-label={`Question ${index + 1}`} />
      <select className="fe-q__type" value={field.type} aria-label="Question type" onChange={(event) => { const type = event.target.value as FieldType; onPatch({ type, options: isChoice(type) ? field.options.length ? field.options : ["Option 1", "Option 2"] : [] }); }}>
        {TYPES.map((item) => <option key={item.type} value={item.type}>{item.label}</option>)}
      </select>
    </div>
    <input className="fe-q__help" value={field.description} maxLength={1000} onChange={(event) => onPatch({ description: event.target.value })} placeholder="Help text" aria-label="Help text" />
    {isChoice(field.type) ? <div className="fe-opts" ref={options}>
      {field.options.map((option, at) => <div key={at} className="fe-opt">
        <span className="fe-opt__mark" data-type={field.type} />
        <input value={option} maxLength={200} aria-label={`Answer ${at + 1}`} onChange={(event) => onRenameOption(at, event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addOptions(at + 1, [nextOption()]); } }}
          onPaste={(event) => { const lines = event.clipboardData.getData("text").split(/\r?\n/).map((line) => line.replace(/^\s*[-•*]\s+/, "").trim()).filter(Boolean); if (lines.length > 1) { event.preventDefault(); addOptions(at + 1, lines.filter((line) => !field.options.includes(line)).slice(0, 100 - field.options.length)); } }} />
        <button type="button" aria-label={`Remove answer ${at + 1}`} disabled={field.options.length < 2} onClick={() => onPatch({ options: field.options.filter((_, item) => item !== at) })}><ClusterIcon name="close" /></button>
      </div>)}
      <button type="button" className="fe-opt__add" onClick={() => addOptions(field.options.length, [nextOption()])}>Add answer</button>
    </div> : null}
    {condition && source ? <div className="fb-when" data-early={tooEarly || undefined}>
      <span>Only ask if</span>
      <select aria-label="Depends on" value={condition.fieldId} onChange={(event) => { const next = fields.find((item) => item.id === event.target.value)!; onPatch({ visibleWhen: { fieldId: next.id, equals: firstAnswer(next) } }); }}>
        {[...sources, ...(sources.includes(source) ? [] : [source])].map((item) => <option key={item.id} value={item.id}>{item.label || "Untitled question"}</option>)}
      </select>
      <span>is</span>
      <select aria-label="Answer" value={String(condition.equals)} onChange={(event) => onPatch({ visibleWhen: { fieldId: source.id, equals: isYesNo(source.type) ? event.target.value === "true" : event.target.value } })}>
        {isYesNo(source.type) ? <><option value="true">Yes</option><option value="false">No</option></> : source.options.map((option, at) => <option key={at} value={option}>{option}</option>)}
      </select>
      <button type="button" aria-label="Always ask" title="Always ask" onClick={() => onPatch({ visibleWhen: null })}><ClusterIcon name="close" /></button>
      {tooEarly ? <em role="alert">Move this below that question.</em> : null}
    </div> : null}
    <footer className="fe-q__foot">
      {!condition && sources.length ? <button type="button" className="fb-ask" onClick={() => { const last = sources[sources.length - 1]; onPatch({ visibleWhen: { fieldId: last.id, equals: firstAnswer(last) } }); }}>Only ask if…</button> : null}
      <button type="button" aria-label={isSaved ? "Remove from saved questions" : "Save question to use again"} title={isSaved ? "Saved. Click to remove" : "Save to use again"} aria-pressed={isSaved} disabled={!field.label.trim()} onClick={onSave}><ClusterIcon name={isSaved ? "star-filled" : "star"} /></button>
      <button type="button" aria-label="Duplicate question" title="Duplicate" onClick={onDuplicate}><ClusterIcon name="copy" /></button>
      <button type="button" aria-label="Delete question" title="Delete" onClick={onRemove}><ClusterIcon name="trash" /></button>
      <label className="fe-req"><input type="checkbox" checked={field.required} onChange={(event) => onPatch({ required: event.target.checked })} /> Required</label>
    </footer>
  </section>;
}

import { useEffect, useMemo, useRef, useState } from "react";
import type { User } from "../application/application-models";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterInput, ClusterNativeSelect, ClusterTextarea } from "../../components/ClusterNativeControls";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { api } from "../../core/api";
import { ClusterTimezoneSelect } from "../../components/ClusterTimezoneSelect";
import { ClusterToggle } from "../../components/ClusterToggle";
import { ColorField } from "../../components/ColorField";
import { ProfileMediaEditor, saveProfileMedia, type ProfileMedia } from "./ProfileHero";
import { PeopleRoleAssignmentPanel } from "./PeopleRoleAssignmentPanel";

import { changedPeopleEditorFields, preparePeopleEditorPatch, type PeopleEditorDraft, type PeopleEditorTextField } from "./people-user-editor-draft";

function fromProfile(profile: User): PeopleEditorDraft {
  return {
    username: profile.username || "",
    employeeNumber: profile.employeeNumber || "",
    displayName: profile.displayName || "",
    legalName: profile.legalName || "",
    preferredName: profile.preferredName || "",
    pronouns: profile.pronouns || "",
    email: profile.email || "",
    phoneNumber: profile.phoneNumber || "",
    timezone: profile.timezone || "",
    title: profile.title || "",
    department: profile.department || "",
    managerUserId: profile.managerUserId || (profile as User & { manager?: { id: string } | null }).manager?.id || "",
    workLocation: profile.workLocation || "",
    employmentType: profile.employmentType || "",
    startDate: profile.startDate?.slice(0, 10) || "",
    notes: profile.notes || "",
    capacityHours: profile.capacityHours == null ? "" : String(profile.capacityHours),
    minimumHours: profile.minimumHours == null ? "" : String(profile.minimumHours),
  };
}

type Card = { bio: string; accent: string; picturesLocked: boolean };
const cardOf = (profile: User): Card => ({ bio: profile.profileBio || "", accent: profile.personalAccentColor || "#57c1ff", picturesLocked: Boolean(profile.profilePicturesLocked) });
const EMPLOYMENT = ["Full time", "Part time", "Contract", "Freelance", "Intern", "Volunteer"];

/**
 * The admin editor is a bounded, revision-checked profile edit.
 * Lifecycle, role grants, credentials, access expiry, and recovery are kept in
 * the existing separately authorized flows, never mixed into a profile save.
 */
export function PeopleUserEditor({
  person, departmentNames, managerOptions, onSave, onRoleChange, actorId, onCancel, onOpenAccess, onDirtyChange,
}: {
  person: User;
  departmentNames: string[];
  managerOptions: Array<{ id: string; label: string }>;
  /** With no changes, only reads the person again. */
  onSave: (changes: Record<string, unknown> | null) => Promise<User>;
  onRoleChange: (role: string, expectedProfileRevision: number) => Promise<void>;
  actorId: string;
  onCancel: () => void;
  onOpenAccess: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [initial, setInitial] = useState<PeopleEditorDraft>(() => fromProfile(person));
  // The opened revision is the edit precondition. Do not adopt a newer
  // background-refreshed profileRevision while retaining an old draft.
  const openedRevision = useRef(person.profileRevision || 1);
  const [draft, setDraft] = useState<PeopleEditorDraft>(() => fromProfile(person));
  const [card, setCard] = useState<Card>(() => cardOf(person));
  const [openedCard, setOpenedCard] = useState<Card>(() => cardOf(person));
  const [media, setMedia] = useState<ProfileMedia>({});
  const [saving, setSaving] = useState(false);
  const [roleDirty, setRoleDirty] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const departmentOptions = useMemo(() => [...new Set([person.department || "", ...departmentNames].filter(Boolean))].sort((a, b) => a.localeCompare(b)), [person.department, departmentNames]);
  const changed = changedPeopleEditorFields(draft, initial);
  const cardChanges = Object.fromEntries((Object.keys(card) as Array<keyof Card>).filter((key) => card[key] !== openedCard[key]).map((key) => [key, card[key]]));
  const cardDirty = Object.keys(cardChanges).length > 0, mediaDirty = Object.values(media).some((file) => file !== undefined);
  const profileDirty = changed.length > 0 || cardDirty || mediaDirty;
  const dirty = profileDirty || roleDirty;
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  function update(key: keyof PeopleEditorDraft, value: string) { setDraft((old) => ({ ...old, [key]: value })); setError(""); setSuccess(""); }
  async function cancel() {
    if (saving) return;
    if (dirty && !(await confirmCluster({
      title: "Discard user changes?",
      message: "You have unsaved changes to this user. Discard them?",
      confirmLabel: "Discard changes",
      tone: "danger",
    }))) return;
    onCancel();
  }
  async function save() {
    if (saving || !profileDirty) return;
    let changes: Record<string, unknown> | null = null;
    try {
      if (changed.length) changes = preparePeopleEditorPatch(draft, initial, openedRevision.current, person.username);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid profile details.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      // Pictures and the profile card don't move the revision the details are checked against.
      const base = `/api/admin/users/${encodeURIComponent(person.id)}`;
      if (cardDirty) { await api(`${base}/profile-card`, { method: "PATCH", body: JSON.stringify(cardChanges) }); setOpenedCard(card); }
      if (mediaDirty) { await saveProfileMedia(base, media); setMedia({}); }
      const refreshed = await onSave(changes);
      if (refreshed.id !== person.id || !Number.isInteger(refreshed.profileRevision) || (refreshed.profileRevision || 0) < 1) {
        throw new Error("Details were saved, but the latest revision could not be confirmed. Reopen the editor before making another change.");
      }
      const latest = fromProfile(refreshed);
      openedRevision.current = refreshed.profileRevision!;
      setInitial(latest);
      setDraft(latest);
      setCard(cardOf(refreshed)); setOpenedCard(cardOf(refreshed));
      setSuccess("Saved.");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not save this user.";
      setError(/PROFILE_REVISION_CONFLICT|409|changed since it was opened/i.test(message)
        ? "This profile was changed elsewhere. Close the editor, reload the profile and review the newer values before retrying."
        : message);
    } finally { setSaving(false); }
  }
  const field = (key: PeopleEditorTextField, label: string, placeholder = "") => (
    <label className="people-user-editor-field-v106" key={key}>
      <span>{label}</span>
      <ClusterInput value={draft[key]} disabled={saving} placeholder={placeholder} maxLength={key === "username" ? 32 : key === "employeeNumber" ? 80 : key === "phoneNumber" ? 60 : 160} onChange={(event) => update(key, event.target.value)} />
    </label>
  );
  const hoursField = (key: "capacityHours" | "minimumHours", label: string) => (
    <label className="people-user-editor-field-v106" key={key}>
      <span>{label}</span>
      <ClusterInput type="number" value={draft[key]} disabled={saving} min={0} max={168} step={1} placeholder="Not set" onChange={(event) => update(key, event.target.value)} />
    </label>
  );
  const zone = <label className="people-user-editor-field-v106"><span>Time zone</span><ClusterTimezoneSelect ariaLabel="Time zone" value={draft.timezone} disabled={saving} onChange={(value) => update("timezone", value)} /></label>;
  return <section className="people-user-editor-v106" aria-label={`Edit user ${person.displayName || person.username}`}>
    <div className="people-user-editor-section-v106 people-user-editor-card">
      <ProfileMediaEditor person={person} accent={card.accent} value={media} canRemoveAvatar disabled={saving} onChange={(value) => { setMedia(value); setSuccess(""); }} />
      <div className="people-user-editor-grid-v106">
        {field("displayName", "Display name")}
        {field("preferredName", "Preferred name")}
        {field("username", "Username")}
        {field("pronouns", "Pronouns")}
        <label className="people-user-editor-field-v106 is-wide"><span>Bio</span><ClusterTextarea value={card.bio} disabled={saving} maxLength={600} rows={2} onChange={(event) => setCard({ ...card, bio: event.target.value })} /></label>
        <ColorField label="Accent" value={card.accent} onChange={(accent) => setCard({ ...card, accent })} />
        <div className="people-user-editor-lock"><span>Only admins change the picture and banner</span><ClusterToggle checked={card.picturesLocked} disabled={saving} aria-label="Only admins change the picture and banner" onCheckedChange={(picturesLocked) => setCard({ ...card, picturesLocked })} /></div>
      </div>
    </div>
    <div className="people-user-editor-columns">
      <div className="people-user-editor-section-v106">
        <h4>Work</h4>
        <div className="people-user-editor-grid-v106">
          {field("title", "Job title")}
          <label className="people-user-editor-field-v106">
            <span>Department</span>
            <ClusterNativeSelect value={draft.department} disabled={saving} onChange={(event) => update("department", event.target.value)}>
              <option value="">None</option>
              {departmentOptions.map((name) => <option key={name} value={name}>{name}</option>)}
            </ClusterNativeSelect>
          </label>
          <label className="people-user-editor-field-v106">
            <span>Reports to</span>
            <ClusterNativeSelect value={draft.managerUserId} disabled={saving} onChange={(event) => update("managerUserId", event.target.value)}>
              <option value="">Nobody</option>
              {draft.managerUserId && !managerOptions.some((entry) => entry.id === draft.managerUserId) && <option value={draft.managerUserId} disabled>Someone who left</option>}
              {managerOptions.filter((entry) => entry.id !== person.id).map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </ClusterNativeSelect>
          </label>
          <label className="people-user-editor-field-v106">
            <span>Employment</span>
            <ClusterNativeSelect value={draft.employmentType} disabled={saving} onChange={(event) => update("employmentType", event.target.value)}>
              <option value="">Not set</option>
              {[...new Set([...EMPLOYMENT, initial.employmentType].filter(Boolean))].map((kind) => <option key={kind} value={kind}>{kind}</option>)}
            </ClusterNativeSelect>
          </label>
          <label className="people-user-editor-field-v106">
            <span>Started</span>
            <ClusterInput type="date" value={draft.startDate} disabled={saving} onChange={(event) => update("startDate", event.target.value)} />
          </label>
          {field("employeeNumber", "Employee number")}
          {hoursField("capacityHours", "Hours a week, at most")}
          {hoursField("minimumHours", "Hours a week, at least")}
        </div>
      </div>
      <div className="people-user-editor-section-v106">
        <h4>Contact</h4>
        <div className="people-user-editor-grid-v106">
          {field("email", "Email", "name@example.com")}
          {field("phoneNumber", "Phone")}
          {field("workLocation", "Location")}
          {zone}
        </div>
        <h4>Only admins see</h4>
        <div className="people-user-editor-grid-v106">
          {field("legalName", "Legal name")}
          <label className="people-user-editor-field-v106 is-wide"><span>Notes</span>
            <ClusterTextarea value={draft.notes} disabled={saving} maxLength={4000} rows={3} onChange={(event) => update("notes", event.target.value)} /></label>
        </div>
      </div>
    </div>
    <PeopleRoleAssignmentPanel person={person} actorId={actorId} profileDirty={profileDirty || saving} onChange={onRoleChange} onDirtyChange={setRoleDirty} />
    {error && <p className="people-user-editor-error-v106" role="alert">{error}</p>}
    <footer className="people-user-editor-actions-v106">
      <span role="status">{profileDirty ? "Not saved yet" : roleDirty ? "The new role isn't applied yet" : success}</span>
      <ClusterButton type="button" variant="quiet" disabled={saving} onClick={onOpenAccess}>Password, sign-in and access</ClusterButton>
      <ClusterButton type="button" variant="secondary" disabled={saving} onClick={cancel}>Close</ClusterButton>
      <ClusterButton type="button" variant="primary" disabled={!profileDirty || saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</ClusterButton>
    </footer>
  </section>;
}

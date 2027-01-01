import SwiftUI

/// Forms you can fill in: assigned ones first, then the rest.
struct FormsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loader(load: { try await model.client.get("/api/forms/available", as: FormList.self).forms }) { forms, _ in
            let toDo = forms.filter(\.isToDo).sorted { ($0.dueAt ?? .distantFuture, $0.form.title) < ($1.dueAt ?? .distantFuture, $1.form.title) }
            let open = forms.filter { !$0.isToDo && $0.canSubmit }
            let done = forms.filter { !$0.canSubmit }
            List {
                if forms.isEmpty { EmptyNote(text: "No forms for you right now") }
                if !toDo.isEmpty {
                    Section("Assigned to you") { ForEach(toDo) { FormRow(form: $0) } }
                }
                if !open.isEmpty {
                    Section("Available") { ForEach(open) { FormRow(form: $0) } }
                }
                if !done.isEmpty {
                    Section("Submitted") { ForEach(done) { FormRow(form: $0) } }
                }
            }
        }
        .navigationTitle("Forms")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct FormRow: View {
    let form: AvailableForm

    var body: some View {
        RouteLink(value: Route.form(key: form.form.key)) {
            HStack(spacing: 12) {
                Image(systemName: form.canSubmit ? "doc.text" : "checkmark.circle.fill")
                    .foregroundStyle(form.canSubmit ? Color.clusterAccent : .green)
                    .frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(form.form.title).font(.cBody).lineLimit(2)
                    if let detail { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
                }
                Spacer(minLength: 0)
                if form.required && form.canSubmit { Pill(text: "Required", color: .orange) }
            }
        }
        .disabled(!form.canSubmit)
    }

    private var detail: String? {
        var parts: [String] = []
        if let submitted = form.lastSubmission?.submittedAt, !form.canSubmit { parts.append("Sent \(Format.relative(submitted))") }
        if form.canSubmit, let due = form.dueAt { parts.append(form.dueState == "overdue" ? "Overdue · \(Format.due(due))" : "Due \(Format.due(due))") }
        if form.canSubmit, form.savedDraft != nil { parts.append("Draft saved") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// Fills in one form. Answers autosave as a private draft when the form allows it.
struct FormRunnerView: View {
    @Environment(AppModel.self) private var model
    let key: String
    /// Runs with the new response's id once the form is sent, for flows like accepting a policy.
    var onSubmitted: ((String) async -> Void)? = nil

    var body: some View {
        Loader(load: load) { loaded, _ in
            FormRunner(form: loaded.form, version: loaded.version, draft: loaded.draft, onSubmitted: onSubmitted)
        }
        .navigationBarTitleDisplayMode(.inline)
    }

    private struct Loaded { let form: FormDocument; let version: FormVersion; let draft: FormDraft.Saved? }

    private func load() async throws -> Loaded {
        let path = "/api/forms/\(key.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? key)"
        let form = try await model.client.get(path, as: FormDocument.self)
        guard let version = form.versions?.first else { throw APIError(status: 404, code: "FORM_NOT_FOUND", message: "This form isn't published.") }
        let draft = version.settings?.allowDrafts == false ? nil : try? await model.client.get(path + "/draft", as: FormDraft.self).draft
        return Loaded(form: form, version: version, draft: draft)
    }
}

private struct FormRunner: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let form: FormDocument
    let version: FormVersion

    @State private var answers: [String: FormValue]
    @State private var revision: Int?
    @State private var savedAnswers: [String: FormValue]
    @State private var draftNote: String?
    @State private var blocked: String?
    @State private var error: String?
    @State private var sending = false
    @State private var confirmation: String?
    let onSubmitted: ((String) async -> Void)?

    init(form: FormDocument, version: FormVersion, draft: FormDraft.Saved?, onSubmitted: ((String) async -> Void)? = nil) {
        self.form = form
        self.version = version
        self.onSubmitted = onSubmitted
        let usable = draft.map { !$0.stale && $0.formVersionId == version.id } ?? false
        let restored = usable ? draft?.answers ?? [:] : [:]
        _answers = State(initialValue: restored)
        _savedAnswers = State(initialValue: restored)
        _revision = State(initialValue: draft?.revision)
        _blocked = State(initialValue: draft != nil && !usable ? "Your saved answers are for an older version of this form." : nil)
        _draftNote = State(initialValue: usable ? "Draft restored" : nil)
    }

    private var path: String { "/api/forms/\(form.key.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? form.key)" }
    private var drafts: Bool { version.settings?.allowDrafts != false && version.settings?.acceptingResponses != false }

    var body: some View {
        if let confirmation {
            ContentUnavailableView {
                Label("Submitted", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
            } description: {
                Text(confirmation)
            } actions: {
                Button("Done") { dismiss() }.glassButton(prominent: true)
            }
            .clusterScreen()
        } else {
            formBody
        }
    }

    private var formBody: some View {
        let shown = FormLogic.visible(version.fields, answers)
        return Form {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text(form.title).font(.cTitle)
                    if let text = form.description?.nonEmpty { Text(text).font(.cFootnote).foregroundStyle(.secondary) }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
            }
            if let blocked {
                Section {
                    Text(blocked).font(.cFootnote)
                    Button("Discard saved answers", role: .destructive) { Task { await discard() } }
                }
            }
            ForEach(version.fields.filter { shown.contains($0.id) }) { field in
                FormQuestion(field: field, value: binding(field.id))
                .disabled(blocked != nil || sending)
            }
            if let notice = version.settings?.privacyNotice?.nonEmpty {
                Section { Text(notice).font(.cCaption).foregroundStyle(.secondary) }
            }
            if let error {
                Section { Text(error).font(.cFootnote).foregroundStyle(.red) }
            }
        }
        .clusterScreen()
        .scrollDismissesKeyboard(.interactively)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if drafts, let draftNote { Text(draftNote).font(.cCaption).foregroundStyle(.secondary) }
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(sending ? "Sending…" : "Submit") { Task { await submit() } }
                    .disabled(sending || blocked != nil || version.fields.isEmpty)
            }
            if drafts, revision != nil, blocked == nil {
                ToolbarItem(placement: .secondaryAction) {
                    Button("Discard draft", systemImage: "trash", role: .destructive) { Task { await discard() } }
                }
            }
        }
        // Debounced autosave; a new edit cancels the pending save.
        .task(id: answers) {
            guard drafts, blocked == nil, answers != savedAnswers else { return }
            try? await Task.sleep(for: .milliseconds(900))
            guard !Task.isCancelled, !sending else { return }
            await saveDraft()
        }
    }

    private func binding(_ id: String) -> Binding<FormValue?> {
        Binding(get: { answers[id] }, set: { answers[id] = $0; error = nil })
    }

    private func saveDraft() async {
        let snapshot = answers
        draftNote = "Saving…"
        do {
            let body: [String: Any] = ["formVersionId": version.id, "expectedRevision": revision.map { $0 as Any } ?? NSNull(),
                                       "answers": snapshot.filter { $0.value.isPresent }.mapValues(\.json)]
            revision = try await model.client.call("PUT", path + "/draft", body, as: FormDraftSaved.self).revision
            savedAnswers = snapshot
            draftNote = "Draft saved"
        } catch let failure as APIError where ["FORM_DRAFT_CONFLICT", "FORM_VERSION_STALE"].contains(failure.code) {
            blocked = failure.message
            draftNote = nil
        } catch {
            draftNote = "Draft not saved"
        }
    }

    private func discard() async {
        do {
            if let revision { try await model.client.call("DELETE", path + "/draft", ["expectedRevision": revision]) }
            revision = nil
            answers = [:]
            savedAnswers = [:]
            blocked = nil
            draftNote = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func submit() async {
        if let missing = FormLogic.missing(version.fields, answers) {
            error = "\(missing.label) is required."
            return
        }
        sending = true
        defer { sending = false }
        do {
            struct Submitted: Decodable { let id: String? }
            let sent = try await model.client.call("POST", path + "/submissions", ["formVersionId": version.id, "answers": FormLogic.payload(version.fields, answers)], as: Submitted.self)
            if let onSubmitted, let id = sent.id { await onSubmitted(id) }
            confirmation = version.settings?.confirmationMessage?.nonEmpty ?? "Your response was recorded."
            await model.refreshBadges()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// A form as people fill it in, to try out. Nothing is kept.
struct FormPreview: View {
    let title: String
    let details: String
    let fields: [FormField]
    var notice: String?
    @State private var answers: [String: FormValue] = [:]

    var body: some View {
        let shown = FormLogic.visible(fields, answers)
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.cTitle)
                if let details = details.nonEmpty { Text(details).font(.cFootnote).foregroundStyle(.secondary) }
            }
            .listRowBackground(Color.clear)
        }
        if fields.isEmpty { EmptyNote(text: "No questions yet") }
        ForEach(fields.filter { shown.contains($0.id) }) { field in
            FormQuestion(field: field, value: Binding(get: { answers[field.id] }, set: { answers[field.id] = $0 }))
        }
        if let notice = notice?.nonEmpty { Section { Text(notice).font(.cCaption).foregroundStyle(.secondary) } }
    }
}

/// One question with what it asks around it.
private struct FormQuestion: View {
    let field: FormField
    @Binding var value: FormValue?

    var body: some View {
        Section {
            FormFieldInput(field: field, value: $value)
        } header: {
            if !["checkbox", "acknowledgement"].contains(field.type) { Text(field.label + (field.required == true ? " *" : "")).textCase(nil) }
        } footer: {
            if let text = field.description?.nonEmpty { Text(text) }
        }
    }
}

/// The native control for one field type.
private struct FormFieldInput: View {
    let field: FormField
    @Binding var value: FormValue?
    @State private var suggested = false

    var body: some View {
        switch field.type {
        case "long_text":
            TextField("Your answer", text: text, axis: .vertical).lineLimit(3...10)
        case "number":
            NumberInput(value: $value)
        case "email":
            TextField("name@example.com", text: text).keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
        case "url":
            TextField("https://", text: text).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        case "date":
            if value == nil {
                Button("Choose a date") { date.wrappedValue = .now }
            } else {
                HStack {
                    DatePicker("Date", selection: date, displayedComponents: .date).labelsHidden()
                    Spacer()
                    Button("Clear") { value = nil }.font(.cFootnote)
                }
            }
        case "select":
            Picker("Choose", selection: text) {
                Text("None").tag("")
                ForEach(field.options ?? [], id: \.self) { Text($0).tag($0) }
            }
            .pickerStyle(.menu)
        case "timezone":
            Picker("Choose", selection: text) {
                Text("None").tag("")
                ForEach(Self.zones) { Text($0.name).tag($0.id) }
            }
            .pickerStyle(.navigationLink)
            .onAppear {
                if value == nil, !suggested { value = .text(TimeZone.current.identifier) }
                suggested = true
            }
        case "radio":
            ForEach(field.options ?? [], id: \.self) { option in
                choice(option, on: text.wrappedValue == option) { text.wrappedValue = option }
            }
        case "multi_select":
            ForEach(field.options ?? [], id: \.self) { option in
                let selected = list.contains(option)
                choice(option, on: selected) {
                    let next = selected ? list.filter { $0 != option } : list + [option]
                    value = next.isEmpty ? nil : .list(next)
                }
            }
        case "checkbox", "acknowledgement":
            Toggle(isOn: Binding(get: { value == .flag(true) }, set: { value = .flag($0) })) {
                Text(field.label + (field.required == true ? " *" : ""))
            }
        case "signature":
            TextField("Type your full name", text: text).textContentType(.name).font(Brand.font(19, .medium)).italic()
        case "initials":
            TextField("Initials", text: text).textInputAutocapitalization(.characters).autocorrectionDisabled()
        default:
            TextField("Your answer", text: text)
        }
    }

    /// Every time zone by its city, with how far it is from UTC today.
    private struct Zone: Identifiable { let id: String; let name: String }
    private static let zones: [Zone] = TimeZone.knownTimeZoneIdentifiers.filter { $0.contains("/") }.compactMap { id in
        guard let zone = TimeZone(identifier: id) else { return nil }
        let minutes = zone.secondsFromGMT() / 60, rest = abs(minutes) % 60
        let offset = minutes == 0 ? "UTC" : "UTC\(minutes < 0 ? "−" : "+")\(abs(minutes) / 60)\(rest == 0 ? "" : ":\(rest)")"
        let city = id.split(separator: "/").dropFirst().reversed().joined(separator: ", ").replacingOccurrences(of: "_", with: " ")
        return Zone(id: id, name: "\(city) (\(offset))")
    }.sorted { $0.name < $1.name }

    private func choice(_ option: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(option).foregroundStyle(.primary)
                Spacer()
                if on { Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent).fontWeight(.semibold) }
            }
            .contentShape(Rectangle())
        }
        .tint(.primary)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var list: [String] { if case let .list(items) = value { items } else { [] } }

    private var text: Binding<String> {
        Binding(get: { if case let .text(text) = value { text } else { "" } },
                set: { value = $0.isEmpty ? nil : .text($0) })
    }

    private static let day: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    private var date: Binding<Date> {
        Binding(get: {
            if case let .text(raw) = value, let parsed = Self.day.date(from: raw) { parsed } else { .now }
        }, set: { value = .text(Self.day.string(from: $0)) })
    }
}

/// Keeps what was typed ("3.") while storing the parsed number.
private struct NumberInput: View {
    @Binding var value: FormValue?
    @State private var text = ""

    var body: some View {
        TextField("0", text: $text)
            .keyboardType(.decimalPad)
            .onAppear { if case let .number(number) = value { text = number.formatted(.number.grouping(.never)) } }
            .onChange(of: text) { _, raw in
                value = Double(raw.replacingOccurrences(of: ",", with: ".")).map(FormValue.number)
            }
    }
}

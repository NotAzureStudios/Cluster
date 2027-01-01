import SwiftUI

/// A question while it's being written. Saved ones keep their id, so answers stay matched.
struct FormDraftField: Codable, Identifiable, Equatable {
    struct Condition: Codable, Equatable { var fieldId: String; var equals: FormValue }
    var id: String
    var label: String
    var description: String
    var type: String
    var required: Bool
    var options: [String]
    var profileMappingKey: String?
    var visibleWhen: Condition?

    var isChoice: Bool { ["radio", "multi_select", "select"].contains(type) }
    var isYesNo: Bool { ["checkbox", "acknowledgement"].contains(type) }
}

extension FormField {
    /// A question as it stands in the builder, to try out.
    init(draft: FormDraftField) {
        self.init(id: draft.id, label: draft.label.nonEmpty ?? "Question", description: draft.description, type: draft.type, required: draft.required, options: draft.options, visibleWhen: draft.visibleWhen.map { Condition(fieldId: $0.fieldId, equals: $0.equals) })
    }
}

private struct FormParts: Decodable {
    struct Kind: Decodable, Identifiable { let type: String; let label: String; var id: String { type } }
    struct Question: Codable { var id: String?; let label: String; let type: String; var description: String?; var required: Bool?; var options: [String]?; var profileMappingKey: String?; var visibleWhen: FormDraftField.Condition? }
    struct Template: Decodable, Identifiable { let key: String; let title: String; let description: String; let purpose: String; let fields: [Question]; var id: String { key } }
    let types: [Kind]
    let ready: [Question]
    let templates: [Template]
    @MainActor static let all: FormParts? = Engine.read("formParts")

    static func icon(_ type: String) -> String {
        switch type {
        case "long_text": "text.alignleft"
        case "radio": "largecircle.fill.circle"
        case "multi_select": "checklist"
        case "select": "chevron.down.square"
        case "checkbox": "switch.2"
        case "number": "number"
        case "date": "calendar"
        case "email": "envelope"
        case "url": "link"
        case "acknowledgement": "checkmark.shield"
        case "timezone": "clock"
        case "initials", "signature": "signature"
        default: "textformat.abc"
        }
    }
}

/// A form to build: its questions in order, and how it collects answers.
struct FormBuilderView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let formId: String
    let title: String

    @State private var loaded = false
    @State private var error: String?
    @State private var message: String?
    @State private var form: [String: Any] = [:]
    @State private var name = ""
    @State private var details = ""
    @State private var purpose = "general"
    @State private var fields: [FormDraftField] = []
    @State private var settings: [String: Any] = [:]
    @State private var dirty = false
    @State private var busy = false
    @State private var editing: FormDraftField?
    @State private var tab = "questions"
    @State private var leaving = false
    @State private var starting = false
    @State private var mode = "all"
    @State private var targets: [AudienceTarget] = []
    @State private var audienceWas = Audience()

    private struct Audience: Equatable { var mode = "all"; var targets: [AudienceTarget] = [] }
    private var audience: Audience { Audience(mode: mode, targets: mode == "all" ? [] : targets) }
    private var version: [String: Any]? { (form["versions"] as? [[String: Any]])?.first }
    private var published: Bool { (form["versions"] as? [[String: Any]])?.contains { $0["status"] as? String == "published" } == true }
    private var application: Bool { purpose == "application" }

    var body: some View {
        NavigationStack {
            Group {
                if loaded { content } else if let error { ContentUnavailableView("Couldn't open this form", systemImage: "list.bullet.rectangle", description: Text(error)) } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .clusterScreen()
            .navigationTitle(name.nonEmpty ?? title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { if dirty { leaving = true } else { dismiss() } } }
                if loaded {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        // One button, so the title keeps its room: Publish, with Save
                        // as a draft in its menu.
                        if busy { ProgressView() } else {
                            Menu {
                                Button("Save as draft", systemImage: "tray.and.arrow.down") { Task { await save(publish: false) } }.disabled(!dirty)
                            } label: {
                                Text("Publish").fontWeight(.semibold)
                            } primaryAction: {
                                Task { await save(publish: true) }
                            }
                            .disabled(published && !dirty)
                            .accessibilityLabel(published ? "Publish changes" : "Publish")
                        }
                    }
                }
            }
        }
        .interactiveDismissDisabled(dirty)
        .task { await load() }
        .confirmationDialog("Leave without saving? Your changes to this form will be lost.", isPresented: $leaving, titleVisibility: .visible) { Button("Leave", role: .destructive) { dismiss() } }
        .sheet(item: $editing) { field in
            QuestionEditor(field: field, before: Array(fields.prefix { $0.id != field.id })) { next in
                guard let index = fields.firstIndex(where: { $0.id == field.id }), next != fields[index] else { return }
                if let next { renameAnswers(from: fields[index], to: next); fields[index] = next } else { fields.remove(at: index) }
                settle()
            }
        }
        .sheet(isPresented: $starting) { templates }
        .onChange(of: audience) { if audience != audienceWas { dirty = true } }
    }

    private var content: some View {
        List {
            Section {
                Picker("Show", selection: $tab) { Text("Questions").tag("questions"); Text("Preview").tag("preview"); Text("Settings").tag("settings") }.pickerStyle(.segmented)
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
            if let message { Text(message).font(.cFootnote).foregroundStyle(message.hasSuffix("ublished") || message == "Saved" ? Color.secondary : .red) }
            switch tab {
            case "questions": questions
            case "preview": FormPreview(title: name.nonEmpty ?? "Untitled form", details: details, fields: fields.map(FormField.init(draft:)), notice: application ? settings["privacyNotice"] as? String : nil)
            default: rules
            }
        }
    }

    // MARK: Questions

    @ViewBuilder private var questions: some View {
        Section {
            TextField("Form title", text: edit($name)).font(.cHeadline)
            TextField("What it's for", text: edit($details), axis: .vertical).lineLimit(1...5)
        }
        Section {
            if fields.isEmpty {
                Button("Start from a template", systemImage: "doc.on.doc") { starting = true }
            }
            ForEach(Array(fields.enumerated()), id: \.element.id) { index, field in
                Button { editing = field } label: { row(field, index) }
                    .buttonStyle(.plain)
                    .swipeActions {
                        Button("Delete", systemImage: "trash", role: .destructive) { fields.removeAll { $0.id == field.id }; settle() }
                        Button("Duplicate", systemImage: "plus.square.on.square") { duplicate(field, after: index) }.tint(.clusterAccent)
                    }
                    .contextMenu {
                        Button("Duplicate", systemImage: "plus.square.on.square") { duplicate(field, after: index) }
                        Button("Delete", systemImage: "trash", role: .destructive) { fields.removeAll { $0.id == field.id }; settle() }
                    }
            }
            .onMove { from, to in fields.move(fromOffsets: from, toOffset: to); settle() }
            Menu {
                ForEach(FormParts.all?.types ?? []) { kind in Button(kind.label, systemImage: FormParts.icon(kind.type)) { add(FormParts.Question(label: "", type: kind.type), open: true) } }
                Menu("Ready-made", systemImage: "sparkles") {
                    ForEach(Array((FormParts.all?.ready ?? []).enumerated()), id: \.offset) { _, question in Button(question.label, systemImage: FormParts.icon(question.type)) { add(question, open: false) } }
                }
                Button("From a template", systemImage: "doc.on.doc") { starting = true }
            } label: { Label("Add a question", systemImage: "plus") }
        } header: { Text(fields.isEmpty ? "Questions" : "\(fields.count) \(fields.count == 1 ? "question" : "questions")") }
            footer: { if fields.count > 1 { Text("Hold a question and drag to move it.") } }
    }

    private func row(_ field: FormDraftField, _ index: Int) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: FormParts.icon(field.type)).font(.system(size: 15)).foregroundStyle(Color.clusterAccent).frame(width: 22).padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                Text(field.label.nonEmpty ?? "Question \(index + 1)").font(.cBody).foregroundStyle(field.label.nonEmpty == nil ? .secondary : .primary)
                let about = [FormParts.all?.types.first { $0.type == field.type }?.label, field.isChoice ? field.options.joined(separator: ", ").nonEmpty : nil].compactMap { $0 }.joined(separator: " · ")
                Text(about).font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                if let condition = field.visibleWhen, let source = fields.first(where: { $0.id == condition.fieldId }) {
                    Label("Only if \(source.label.nonEmpty ?? "an earlier question") is \(condition.equals.shown)", systemImage: "arrow.turn.down.right").font(.cCaption).foregroundStyle(Color.clusterAccent).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
            if field.required { Image(systemName: "asterisk").font(.system(size: 10, weight: .bold)).foregroundStyle(.red).accessibilityLabel("Required") }
        }
        .contentShape(Rectangle())
    }

    private var templates: some View {
        NavigationStack {
            List(FormParts.all?.templates ?? []) { template in
                Button {
                    starting = false
                    use(template)
                } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(template.title).font(.cHeadline)
                        Text(template.fields.map(\.label).joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary).lineLimit(3)
                    }
                }
                .buttonStyle(.plain)
            }
            .navigationTitle("Templates")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { starting = false } } }
        }
    }

    // MARK: Settings

    @ViewBuilder private var rules: some View {
        if ["general", "application"].contains(purpose), !published {
            Section { Toggle("An application to join the studio", isOn: Binding(get: { application }, set: { purpose = $0 ? "application" : "general"; dirty = true })) }
        }
        Section("Responses") {
            Toggle("Accepting responses", isOn: flag("acceptingResponses"))
            if application { Toggle("Anyone can apply, without an account", isOn: flag("publicApplication")) }
            else { Toggle("More than one per person", isOn: flag("allowMultipleSubmissions")) }
            Toggle("Notify admins on each one", isOn: flag("notifyAdminsOnSubmission"))
            day("Closes on a date", "closesAt")
            Toggle("Closes after a number", isOn: Binding(get: { settings["maxResponses"] as? Int != nil }, set: { set("maxResponses", $0 ? 50 : nil) }))
            if let most = settings["maxResponses"] as? Int { Stepper("\(most) responses", value: Binding(get: { most }, set: { set("maxResponses", $0) }), in: 1...100_000, step: most >= 50 ? 10 : 1) }
        }
        if !application {
            Section {
                day("Due on a date", "dueAt")
                if settings["dueAt"] as? String != nil {
                    Picker("Remind people", selection: Binding(get: { settings["reminderDaysBefore"] as? Int ?? 0 }, set: { set("reminderDaysBefore", $0 == 0 ? nil : $0) })) {
                        Text("Never").tag(0)
                        ForEach([1, 2, 3, 7, 14], id: \.self) { Text($0 == 1 ? "The day before" : "\($0) days before").tag($0) }
                    }
                    Toggle("Again once it's late", isOn: flag("remindWhenOverdue"))
                }
            } footer: { Text("Late answers still count.") }
        }
        AudienceSection(title: "Who can fill it", mode: $mode, targets: $targets)
        Section("After sending") {
            TextField("Thanks, your response was recorded.", text: words("confirmationMessage"), axis: .vertical)
            if application { TextField("Privacy notice", text: words("privacyNotice"), axis: .vertical).lineLimit(2...6) }
        }
    }

    private func flag(_ key: String) -> Binding<Bool> { Binding(get: { settings[key] as? Bool == true }, set: { set(key, $0) }) }
    private func words(_ key: String) -> Binding<String> { Binding(get: { settings[key] as? String ?? "" }, set: { set(key, $0) }) }
    private func set(_ key: String, _ value: Any?) { settings[key] = value ?? NSNull(); dirty = true }
    @ViewBuilder private func day(_ label: String, _ key: String) -> some View {
        let date = (settings[key] as? String).flatMap(ClusterDate.parse)
        Toggle(label, isOn: Binding(get: { date != nil }, set: { on in
            set(key, on ? ClusterDate.string(WhenPicker.tomorrow.addingTimeInterval(6 * 86_400)) : nil)
            if key == "dueAt" && !on { set("reminderDaysBefore", nil); set("remindWhenOverdue", false) }
        }))
        if let date { DatePicker("Date", selection: Binding(get: { date }, set: { set(key, ClusterDate.string($0)) })) }
    }
    private func edit(_ text: Binding<String>) -> Binding<String> { Binding(get: { text.wrappedValue }, set: { if $0 != text.wrappedValue { text.wrappedValue = $0; dirty = true } }) }

    // MARK: Changing

    private func settle() { fields = Engine.read("formSettle", Engine.text(fields)) ?? fields; dirty = true }
    private func add(_ question: FormParts.Question, open: Bool) {
        guard let field: FormDraftField = Engine.read("formField", Engine.text(question)) else { return }
        fields.append(field)
        dirty = true
        if open { editing = field }
    }
    private func duplicate(_ field: FormDraftField, after index: Int) {
        guard let copy: FormDraftField = Engine.read("formCopy", Engine.text(field)) else { return }
        fields.insert(copy, at: index + 1)
        dirty = true
    }
    private func use(_ template: FormParts.Template) {
        guard let added: [FormDraftField] = Engine.read("formFields", Engine.text(template.fields)) else { return }
        let first = fields.isEmpty
        fields += added
        dirty = true
        guard first else { return }
        if name.nonEmpty == nil || name == "Untitled form" { name = template.title }
        if details.nonEmpty == nil { details = template.description }
        if template.purpose == "application", purpose == "general", !published { purpose = "application" }
    }
    /// A reworded answer carries along the questions that depend on it.
    private func renameAnswers(from old: FormDraftField, to new: FormDraftField) {
        guard old.options.count == new.options.count else { return }
        for (before, after) in zip(old.options, new.options) where before != after {
            for index in fields.indices where fields[index].visibleWhen == FormDraftField.Condition(fieldId: old.id, equals: .text(before)) { fields[index].visibleWhen?.equals = .text(after) }
        }
    }

    // MARK: Server

    private func load() async {
        do {
            let page = try await model.client.json("/api/studio-systems/forms")
            guard let found = (page["forms"] as? [[String: Any]])?.first(where: { $0["id"] as? String == formId }) else { error = "This form isn't here anymore."; return }
            take(found)
            loaded = true
        } catch let failure as APIError where failure.status == 403 {
            error = "Only admins change forms. The ones for you are under Tasks › Forms."
        } catch { self.error = error.localizedDescription }
    }
    private func take(_ found: [String: Any]) {
        form = found
        name = found["title"] as? String ?? ""
        details = found["description"] as? String ?? ""
        purpose = found["purpose"] as? String ?? "general"
        settings = version?["settings"] as? [String: Any] ?? [:]
        if settings["acceptingResponses"] as? Bool == nil { settings["acceptingResponses"] = true }
        let rows = (version?["schema"] as? [String: Any])?["fields"] as? [[String: Any]] ?? []
        let who = found["audience"] as? [String: Any]
        audienceWas = Audience(mode: who?["mode"] as? String ?? "all", targets: (who?["targets"] as? [[String: Any]] ?? []).compactMap { row in (row["kind"] as? String).flatMap { kind in (row["id"] as? String).map { AudienceTarget(kind: kind, id: $0) } } })
        mode = audienceWas.mode
        targets = audienceWas.targets
        fields = rows.enumerated().compactMap { index, row in
            var row = row
            row["id"] = row["id"] as? String ?? "question_\(index + 1)"
            row["description"] = row["description"] as? String ?? ""
            row["options"] = row["options"] as? [String] ?? []
            row["required"] = row["required"] as? Bool ?? false
            return (try? JSONSerialization.data(withJSONObject: row)).flatMap { try? JSONDecoder().decode(FormDraftField.self, from: $0) }
        }
        dirty = false
    }

    private func save(publish: Bool) async {
        struct Finished: Decodable { let fields: [FormDraftField]; let problem: String? }
        guard let done: Finished = Engine.read("formFinish", Engine.text(fields)) else { return }
        if let problem = done.problem { message = problem; return }
        if mode != "all", targets.isEmpty { message = "Choose who can fill it, or pick Whole studio."; tab = "settings"; return }
        busy = true
        defer { busy = false }
        let base = "/api/studio-systems/forms/\(formId)"
        do {
            if name != form["title"] as? String || details != form["description"] as? String ?? "" || purpose != form["purpose"] as? String || audience != audienceWas {
                var change: [String: Any] = ["title": name.nonEmpty ?? "Untitled form", "description": details, "audience": ["mode": audience.mode, "targets": audience.targets.map { ["kind": $0.kind, "id": $0.id] }] as [String: Any]]
                if let updated = form["updatedAt"] { change["expectedUpdatedAt"] = updated }
                if purpose != form["purpose"] as? String { change["purpose"] = purpose }
                try await model.client.call("PATCH", base, change)
            }
            guard let schema = try JSONSerialization.jsonObject(with: JSONEncoder().encode(done.fields)) as? [[String: Any]] else { return }
            var rules = settings
            if rules["allowDrafts"] == nil { rules["allowDrafts"] = true }
            rules["publicApplication"] = application && settings["publicApplication"] as? Bool == true
            var body: [String: Any] = ["schema": ["fields": schema], "settings": rules, "publish": publish]
            if version?["status"] as? String == "draft", let id = version?["id"] as? String, let updated = version?["updatedAt"] {
                body["expectedUpdatedAt"] = updated
                try await model.client.call("PATCH", "\(base)/versions/\(id)", body)
            } else {
                try await model.client.call("POST", "\(base)/versions", body)
            }
            message = publish ? "Published" : "Saved"
            await load()
        } catch { message = error.localizedDescription }
    }
}

extension FormValue {
    /// As a condition reads.
    var shown: String {
        switch self {
        case .text(let text): "“\(text)”"
        case .flag(let on): on ? "yes" : "no"
        case .number(let number): number.formatted()
        case .list(let list): list.joined(separator: ", ")
        }
    }
}

/// One question: its words, answers, and when it's asked.
private struct QuestionEditor: View {
    @Environment(\.dismiss) private var dismiss
    @State var field: FormDraftField
    /// The questions above it: the only ones it can depend on.
    let before: [FormDraftField]
    /// nil deletes it.
    let done: (FormDraftField?) -> Void
    @FocusState private var focused: Bool

    private var sources: [FormDraftField] { before.filter { $0.isChoice || $0.isYesNo } }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Question", text: $field.label, axis: .vertical).font(.cHeadline).focused($focused)
                    TextField("Help text (optional)", text: $field.description, axis: .vertical)
                    Picker("Answer", selection: $field.type) { ForEach(FormParts.all?.types ?? []) { Label($0.label, systemImage: FormParts.icon($0.type)).tag($0.type) } }
                    Toggle("Required", isOn: $field.required)
                }
                if field.isChoice {
                    Section("Answers to pick") {
                        ForEach(field.options.indices, id: \.self) { index in TextField("Answer \(index + 1)", text: Binding(get: { field.options.indices.contains(index) ? field.options[index] : "" }, set: { if field.options.indices.contains(index) { field.options[index] = $0 } })) }
                            .onDelete { field.options.remove(atOffsets: $0) }
                            .onMove { field.options.move(fromOffsets: $0, toOffset: $1) }
                        Button("Add an answer", systemImage: "plus") { field.options.append("Option \(field.options.count + 1)") }
                    }
                }
                if !sources.isEmpty { condition }
                Button("Delete question", role: .destructive) { done(nil); dismiss() }
            }
            .navigationTitle("Question")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // Cancel leaves the question as it was.
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { done(field); dismiss() } }
            }
            .onChange(of: field.type) { if field.isChoice && field.options.isEmpty { field.options = ["Option 1", "Option 2"] } else if !field.isChoice { field.options = [] } }
            .onAppear { if field.label.isEmpty { focused = true } }
        }
        .interactiveDismissDisabled()
    }

    private var condition: some View {
        Section("When to ask") {
            Picker("Ask", selection: Binding(get: { field.visibleWhen?.fieldId ?? "" }, set: { id in
                let source = sources.first { $0.id == id }
                field.visibleWhen = source.map { FormDraftField.Condition(fieldId: id, equals: $0.isYesNo ? .flag(true) : .text($0.options.first ?? "")) }
            })) {
                Text("Always").tag("")
                ForEach(sources) { Text("Only if: \($0.label.nonEmpty ?? "Untitled")").tag($0.id) }
            }
            if let picked = field.visibleWhen, let source = sources.first(where: { $0.id == picked.fieldId }) {
                Picker("Is", selection: Binding(get: { picked.equals }, set: { field.visibleWhen?.equals = $0 })) {
                    if source.isYesNo { Text("Yes").tag(FormValue.flag(true)); Text("No").tag(FormValue.flag(false)) }
                    else { ForEach(source.options, id: \.self) { Text($0).tag(FormValue.text($0)) } }
                }
            }
        }
    }
}

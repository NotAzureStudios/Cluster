import SwiftUI

struct CustomFieldDefinition: Identifiable {
    let id: String
    let label: String
    let entity: String
    let fieldType: String
    let options: [String]
    let placeholder: String?
    let helpText: String?
    let required: Bool
    let defaultValue: String?
    let showWhenFieldId: String?
    let showWhenValue: String?
}

private struct FieldRecords: Decodable {
    struct Record: Decodable {
        let id: String
        let revision: Int?
        let payload: [String: JSONValue]
    }
    let records: [Record]
    let visibleFieldIds: [String]?
    let editableFieldIds: [String]?
}

private struct FieldDefinitionPayload: Decodable {
    let id: String
    let label: String
    let entity: String
    let fieldType: String
    let options: [String]?
    let placeholder: String?
    let helpText: String?
    let required: Bool?
    let enabled: Bool?
    let archivedAt: String?
    let defaultValue: JSONValue?
    let showWhenFieldId: String?
    let showWhenValue: String?
}

private struct DefinitionRecords: Decodable {
    struct Record: Decodable { let payload: FieldDefinitionPayload? }
    let records: [Record]
}

/// The studio's own fields on a card or project, shown as rows; tap one you're allowed to edit to change it.
struct CustomFieldsSection: View {
    @Environment(AppModel.self) private var model
    let entity: String
    let entityId: String
    var projectId: String?

    @State private var definitions: [CustomFieldDefinition] = []
    @State private var values: [String: (value: String, revision: Int?)] = [:]
    @State private var editable: Set<String> = []
    @State private var visible: Set<String> = []
    @State private var editing: CustomFieldDefinition?
    @State private var error: String?

    var body: some View {
        let shown = definitions.filter { visible.contains($0.id) && isShown($0) }
        Group {
            if !shown.isEmpty || error != nil {
                Section("Fields") {
                    ForEach(shown) { field in
                        let value = values[field.id]?.value ?? field.defaultValue ?? ""
                        Button {
                            if editable.contains(field.id) { editing = field }
                        } label: {
                            LabeledContent(field.label) {
                                Text(Self.display(field, value)).foregroundStyle(value.isEmpty ? HierarchicalShapeStyle.tertiary : .secondary).lineLimit(2)
                            }
                        }
                        .tint(.primary)
                        .disabled(!editable.contains(field.id))
                    }
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
            }
        }
        .task(id: entityId) { await load() }
        .sheet(item: $editing) { field in
            CustomFieldEditor(field: field, value: values[field.id]?.value ?? field.defaultValue ?? "") { next in
                try await save(field, next)
            }
        }
    }

    private var scopeProject: String? { projectId ?? (entity == "project" ? entityId : nil) }

    private func isShown(_ field: CustomFieldDefinition) -> Bool {
        guard let other = field.showWhenFieldId else { return true }
        return (values[other]?.value ?? "").trimmingCharacters(in: .whitespaces).lowercased() == (field.showWhenValue ?? "").trimmingCharacters(in: .whitespaces).lowercased()
    }

    static func display(_ field: CustomFieldDefinition, _ value: String) -> String {
        if value.isEmpty { return field.placeholder?.nonEmpty ?? "Not set" }
        switch field.fieldType {
        case "boolean": return value == "true" ? "Yes" : "No"
        case "duration": return "\(value) min"
        default: return value
        }
    }

    private func load() async {
        var query = "entity=\(entity)&entityId=\(entityId)"
        if let scopeProject { query += "&projectId=\(scopeProject)" }
        do {
            async let defs = model.client.get("/api/custom-fields/definitions", as: DefinitionRecords.self)
            async let vals = model.client.get("/api/custom-fields/values?\(query)", as: FieldRecords.self)
            let (d, v) = try await (defs, vals)
            definitions = d.records.compactMap(\.payload).filter { $0.entity == entity && $0.enabled != false && $0.archivedAt == nil }.map {
                CustomFieldDefinition(id: $0.id, label: $0.label, entity: $0.entity, fieldType: $0.fieldType, options: $0.options ?? [], placeholder: $0.placeholder,
                                      helpText: $0.helpText, required: $0.required == true, defaultValue: Self.text($0.defaultValue),
                                      showWhenFieldId: $0.showWhenFieldId?.nonEmpty, showWhenValue: $0.showWhenValue)
            }
            var next: [String: (value: String, revision: Int?)] = [:]
            for record in v.records {
                guard let field = record.payload["fieldId"]?.string else { continue }
                next[field] = (Self.text(record.payload["value"]) ?? "", record.revision)
            }
            values = next
            visible = Set(v.visibleFieldIds ?? [])
            editable = Set(v.editableFieldIds ?? [])
            error = nil
        } catch let failure as APIError where failure.status == 403 {
            definitions = []
        } catch {
            self.error = error.localizedDescription
        }
    }

    private static func text(_ value: JSONValue?) -> String? {
        switch value {
        case let .string(text): text
        case let .bool(flag): flag ? "true" : "false"
        case let .number(number): number.rounded() == number ? String(Int(number)) : String(number)
        default: nil
        }
    }

    private func save(_ field: CustomFieldDefinition, _ value: String) async throws {
        if field.required && value.trimmingCharacters(in: .whitespaces).isEmpty { throw APIError(status: 400, code: "REQUIRED", message: "\(field.label) is required.") }
        if ["number", "duration"].contains(field.fieldType), !value.isEmpty, Double(value) == nil || (field.fieldType == "duration" && (Double(value) ?? 0) < 0) {
            throw APIError(status: 400, code: "NUMBER", message: "Enter a valid number.")
        }
        if field.fieldType == "url", !value.isEmpty, URL(string: value)?.scheme == nil { throw APIError(status: 400, code: "URL", message: "Enter a valid link.") }
        let sent: Any = field.fieldType == "boolean" ? (value == "true") : value
        let payload: [String: Any] = [
            "id": "\(entity):\(entityId):\(field.id)", "entity": entity, "entityId": entityId, "projectId": scopeProject.map { $0 as Any } ?? NSNull(),
            "fieldId": field.id, "value": sent, "updatedAt": Delivery.iso(.now),
        ]
        var body: [String: Any] = ["payload": payload]
        if let revision = values[field.id]?.revision { body["expectedRevision"] = revision }
        try await model.client.call("PUT", "/api/custom-fields/values/\(entity)/\(entityId)/\(field.id)", body)
        await load()
    }
}

/// The control for one custom field.
private struct CustomFieldEditor: View {
    @Environment(\.dismiss) private var dismiss
    let field: CustomFieldDefinition
    let save: (String) async throws -> Void

    @State private var value: String
    @State private var busy = false
    @State private var error: String?

    init(field: CustomFieldDefinition, value: String, save: @escaping (String) async throws -> Void) {
        self.field = field
        self.save = save
        _value = State(initialValue: value)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    control
                } footer: {
                    if let help = field.helpText?.nonEmpty { Text(help) }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .navigationTitle(field.label)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") {
                        Task {
                            busy = true
                            defer { busy = false }
                            do { try await save(value); dismiss() } catch { self.error = error.localizedDescription }
                        }
                    }
                    .disabled(busy)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder
    private var control: some View {
        switch field.fieldType {
        case "boolean":
            Toggle(field.label, isOn: Binding(get: { value == "true" }, set: { value = $0 ? "true" : "false" }))
        case "select", "user", "department":
            Picker(field.label, selection: $value) {
                Text("Not set").tag("")
                ForEach(field.options, id: \.self) { Text($0).tag($0) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        case "multi-select":
            let chosen = Set(value.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty })
            ForEach(field.options, id: \.self) { option in
                Button {
                    var next = chosen
                    if next.contains(option) { next.remove(option) } else { next.insert(option) }
                    value = field.options.filter { next.contains($0) }.joined(separator: ", ")
                } label: {
                    HStack {
                        Text(option).foregroundStyle(.primary)
                        Spacer()
                        if chosen.contains(option) { Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent) }
                    }
                }
            }
        case "date":
            DatePicker(field.label, selection: Binding(get: { Self.day.date(from: value) ?? .now }, set: { value = Self.day.string(from: $0) }), displayedComponents: .date)
            if !value.isEmpty { Button("Clear", role: .destructive) { value = "" } }
        case "number", "duration":
            TextField(field.fieldType == "duration" ? "Minutes" : (field.placeholder ?? "Number"), text: $value).keyboardType(.decimalPad)
        case "url":
            TextField("https://", text: $value).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        default:
            TextField(field.placeholder ?? "Value", text: $value, axis: .vertical).lineLimit(1...6)
        }
    }

    private static let day: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.locale = Locale(identifier: "en_US_POSIX")
        return formatter
    }()
}

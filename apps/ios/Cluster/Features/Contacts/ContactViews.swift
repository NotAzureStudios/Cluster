import Contacts
import ContactsUI
import SwiftUI

/// People outside the studio: private to you, or shared with the studio.
struct ContactsView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var scope = "all"
    @State private var editing: ContactDraft?
    @State private var note: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/contacts", as: ContactList.self) }) { list, reload in
            let shown = filtered(list.contacts)
            let groups = Dictionary(grouping: shown) { Self.letter($0.name) }
            List {
                if list.sharing {
                    Section {
                        Picker("Show", selection: $scope) {
                            Text("All").tag("all")
                            Text("Shared").tag("shared")
                            Text("Mine").tag("mine")
                        }
                        .pickerStyle(.segmented)
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
                if let note { Text(note).font(.cFootnote).foregroundStyle(.secondary) }
                if shown.isEmpty { EmptyNote(text: query.isEmpty ? "No contacts yet. Add clients, vendors, talent and press." : "No matches") }
                ForEach(groups.keys.sorted { $0 == "#" ? false : $1 == "#" ? true : $0 < $1 }, id: \.self) { key in
                    Section(key) {
                        ForEach(groups[key] ?? []) { contact in
                            RouteLink(value: Route.contact(id: contact.id)) { ContactRow(contact: contact) }
                        }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("New contact", systemImage: "person.crop.circle.badge.plus") { editing = ContactDraft() }
                        Button("Import from iPhone", systemImage: "square.and.arrow.down") { importFromPhone(reload) }
                    } label: { Image(systemName: "plus") }
                    .accessibilityLabel("Add contacts")
                }
            }
            .sheet(item: $editing) { draft in
                ContactEditor(draft: draft, sharing: list.sharing) { _ in await reload() }
            }
        }
        .searchable(text: $query, prompt: "Search contacts")
        .navigationTitle("Contacts")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func filtered(_ contacts: [Contact]) -> [Contact] {
        contacts.filter { contact in
            (scope == "all" || (scope == "shared" ? contact.shared : contact.mine))
            && (query.nonEmpty.map { term in
                ([contact.name, contact.company, contact.role, contact.notes] + contact.emails.map(\.value) + contact.phones.map(\.value))
                    .contains { $0.localizedCaseInsensitiveContains(term) }
            } ?? true)
        }
    }

    static func letter(_ name: String) -> String {
        guard let first = name.first, first.isLetter else { return "#" }
        return String(first).uppercased()
    }

    private func importFromPhone(_ reload: @escaping () async -> Void) {
        PhoneContacts.pick { picked in
            guard !picked.isEmpty else { return }
            Task {
                do {
                    struct Imported: Decodable { let imported: Int }
                    let text = picked.map(PhoneContacts.vCard).joined()
                    let result = try await model.client.call("POST", "/api/contacts/import", ["text": text], as: Imported.self)
                    note = "Imported \(result.imported) contact\(result.imported == 1 ? "" : "s"). They're private until you share them."
                    await reload()
                } catch {
                    note = error.localizedDescription
                }
            }
        }
    }
}

struct ContactRow: View {
    let contact: Contact
    var body: some View {
        HStack(spacing: 12) {
            Avatar(name: contact.name, url: nil, size: 36)
            VStack(alignment: .leading, spacing: 1) {
                Text(contact.name).font(.cBody)
                if !contact.subtitle.isEmpty { Text(contact.subtitle).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer()
            if !contact.shared { Image(systemName: "lock.fill").font(.system(size: 10)).foregroundStyle(.tertiary).accessibilityLabel("Private") }
        }
    }
}

struct ContactDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeDetail) private var closeDetail
    let contactId: String
    @State private var editing: ContactDraft?
    @State private var error: String?
    @State private var notice: Notice?
    @State private var confirmingDelete = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/contacts/\(contactId)", as: ContactResponse.self).contact }) { contact, reload in
            // Sent to you in a chat: not yours and not in the shared list.
            let sentToYou = !contact.mine && !contact.shared
            List {
                Section {
                    VStack(spacing: 8) {
                        Avatar(name: contact.name, url: nil, size: 84)
                        Text(contact.name).font(.cTitle).multilineTextAlignment(.center)
                        if !contact.subtitle.isEmpty { Text(contact.subtitle).font(.cFootnote).foregroundStyle(.secondary) }
                        HStack(spacing: 8) {
                            if let phone = contact.phones.first?.value {
                                QuickAction(title: "Call", icon: "phone.fill", url: URL(string: "tel:\(Self.digits(phone))"))
                                QuickAction(title: "Message", icon: "message.fill", url: URL(string: "sms:\(Self.digits(phone))"))
                            }
                            if let email = contact.emails.first?.value { QuickAction(title: "Email", icon: "envelope.fill", url: URL(string: "mailto:\(email)")) }
                            if !contact.website.isEmpty { QuickAction(title: "Website", icon: "safari.fill", url: Self.web(contact.website)) }
                        }
                        .padding(.top, 6)
                    }
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                }
                Section {
                    ForEach(Array(contact.phones.enumerated()), id: \.offset) { _, entry in
                        Field(label: entry.label.nonEmpty ?? "Phone", value: entry.value, url: URL(string: "tel:\(Self.digits(entry.value))"))
                    }
                    ForEach(Array(contact.emails.enumerated()), id: \.offset) { _, entry in
                        Field(label: entry.label.nonEmpty ?? "Email", value: entry.value, url: URL(string: "mailto:\(entry.value)"))
                    }
                    if !contact.website.isEmpty { Field(label: "Website", value: contact.website, url: Self.web(contact.website)) }
                    if !contact.address.isEmpty {
                        Field(label: "Address", value: contact.address, url: URL(string: "maps://?q=\(contact.address.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "")"))
                    }
                    if let birthday = Self.birthday(contact.birthday) { Field(label: "Birthday", value: birthday, url: nil) }
                    if !contact.notes.isEmpty { Field(label: "Notes", value: contact.notes, url: nil) }
                }
                Section {
                    if sentToYou {
                        Button("Add to my contacts", systemImage: "person.crop.circle.badge.plus") {
                            Task {
                                do {
                                    let copy = try await model.client.call("POST", "/api/contacts/\(contact.id)/copy", [:], as: ContactResponse.self).contact
                                    error = nil
                                    notice = Notice(text: "Added \(copy.name) to your contacts")
                                } catch { self.error = error.localizedDescription }
                            }
                        }
                    } else if contact.mine {
                        Toggle("Shared with the studio", isOn: Binding(get: { contact.shared }, set: { shared in
                            Task {
                                do { try await model.client.call("PATCH", "/api/contacts/\(contact.id)", ["shared": shared]); error = nil }
                                catch { self.error = error.localizedDescription }
                                await reload()
                            }
                        }))
                    }
                    Button("Save to iPhone Contacts", systemImage: "square.and.arrow.down") { PhoneContacts.save(contact) }
                    if contact.canDelete {
                        Button("Delete contact", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                    }
                } footer: {
                    Text(sentToYou ? "Sent to you in a chat · added by \(contact.owner.name)"
                         : contact.shared ? "Shared · added by \(contact.owner.name). Everyone can see and edit it."
                         : "Private · only you can see it.")
                }
            }
            .toolbar {
                if contact.canEdit && !sentToYou {
                    ToolbarItem(placement: .topBarTrailing) { Button("Edit") { editing = ContactDraft(contact) } }
                }
            }
            .sheet(item: $editing) { draft in
                ContactEditor(draft: draft, sharing: true) { _ in await reload() }
            }
            .confirmationDialog("Delete \(contact.name)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    Task {
                        do { try await model.client.call("DELETE", "/api/contacts/\(contact.id)"); dismiss(); closeDetail() }
                        catch { self.error = error.localizedDescription }
                    }
                }
            } message: {
                Text(contact.shared ? "It's shared, so it goes for everyone." : "This can't be undone.")
            }
        }
        .notice($notice)
        .errorNotice($error)
        .navigationTitle("Contact")
        .navigationBarTitleDisplayMode(.inline)
    }

    static func digits(_ phone: String) -> String { phone.filter { "+0123456789".contains($0) } }
    static func web(_ value: String) -> URL? { URL(string: value.lowercased().hasPrefix("http") ? value : "https://\(value)") }

    /// "1990-04-12" → "April 12, 1990"; "--04-12" → "April 12".
    static func birthday(_ value: String) -> String? {
        let parts = value.split(separator: "-", omittingEmptySubsequences: true).map(String.init)
        guard parts.count >= 2, let month = Int(parts[parts.count - 2]), let day = Int(parts[parts.count - 1]) else { return nil }
        let year = value.hasPrefix("--") ? nil : Int(parts[0])
        var components = DateComponents(year: year ?? 2000, month: month, day: day)
        components.calendar = Calendar(identifier: .gregorian)
        guard let date = components.date else { return nil }
        return year == nil ? date.formatted(.dateTime.month(.wide).day()) : date.formatted(.dateTime.month(.wide).day().year())
    }
}

private struct QuickAction: View {
    let title: String
    let icon: String
    let url: URL?
    var body: some View {
        Button { if let url { UIApplication.shared.open(url) } } label: {
            // Shares the row evenly, like the buttons under a contact in Phone.
            VStack(spacing: 4) {
                Image(systemName: icon).font(.body.weight(.semibold))
                Text(title).font(.cCaption).lineLimit(1).minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 50)
        }
        .glassButton()
        .disabled(url == nil)
    }
}

private struct Field: View {
    let label: String
    let value: String
    let url: URL?
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.cCaption).foregroundStyle(.secondary)
            if let url {
                Button(value) { UIApplication.shared.open(url) }.font(.cBody).foregroundStyle(Color.clusterAccent).multilineTextAlignment(.leading)
            } else {
                Text(value).font(.cBody).textSelection(.enabled)
            }
        }
        .padding(.vertical, 2)
    }
}

// MARK: Editing

struct ContactDraft: Identifiable {
    let id: String?
    var name = ""
    var company = ""
    var role = ""
    var phones: [ContactEntry] = [ContactEntry(label: "Mobile", value: "")]
    var emails: [ContactEntry] = [ContactEntry(label: "Work", value: "")]
    var website = ""
    var address = ""
    var birthday = ""
    var notes = ""
    var shared = false
    /// Only whoever added a contact changes who sees it.
    var mine = true

    init() { id = nil }
    init(_ contact: Contact) {
        id = contact.id
        name = contact.name; company = contact.company; role = contact.role
        phones = contact.phones; emails = contact.emails
        website = contact.website; address = contact.address; birthday = contact.birthday; notes = contact.notes
        shared = contact.shared
        mine = contact.mine
    }

    var body: [String: Any] {
        let entries = { (list: [ContactEntry]) in list.filter { !$0.value.trimmingCharacters(in: .whitespaces).isEmpty }.map { ["label": $0.label, "value": $0.value] } }
        var body: [String: Any] = ["name": name.trimmingCharacters(in: .whitespaces), "company": company, "role": role, "phones": entries(phones), "emails": entries(emails),
                                   "website": website, "address": address, "birthday": birthday, "notes": notes]
        if mine { body["shared"] = shared }
        return body
    }
}

private struct ContactEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var draft: ContactDraft
    let sharing: Bool
    let saved: (Contact) async -> Void
    @State private var busy = false
    @State private var error: String?

    private static let phoneLabels = ["Mobile", "Work", "Home", "Main", "Other"]
    private static let emailLabels = ["Work", "Home", "Other"]
    private static let day: DateFormatter = {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter
    }()

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $draft.name).font(.cHeadline)
                    TextField("Company", text: $draft.company)
                    TextField("Job title", text: $draft.role)
                }
                entries("Phone", labels: Self.phoneLabels, list: $draft.phones, keyboard: .phonePad)
                entries("Email", labels: Self.emailLabels, list: $draft.emails, keyboard: .emailAddress)
                Section {
                    TextField("Website", text: $draft.website).keyboardType(.URL).textInputAutocapitalization(.never)
                    TextField("Address", text: $draft.address, axis: .vertical).lineLimit(2...4)
                    if draft.birthday.hasPrefix("--") {
                        LabeledContent("Birthday", value: ContactDetailView.birthday(draft.birthday) ?? draft.birthday)
                    } else {
                        Toggle("Birthday", isOn: Binding(get: { !draft.birthday.isEmpty }, set: { on in
                            draft.birthday = on ? Self.day.string(from: .now) : ""
                        }))
                        if !draft.birthday.isEmpty {
                            DatePicker("Date", selection: Binding(get: { Self.day.date(from: draft.birthday) ?? .now }, set: { draft.birthday = Self.day.string(from: $0) }), displayedComponents: .date)
                        }
                    }
                }
                Section("Notes") { TextField("Notes", text: $draft.notes, axis: .vertical).lineLimit(3...10) }
                if sharing && draft.mine {
                    Section {
                        Toggle("Share with the studio", isOn: $draft.shared)
                    } footer: {
                        Text(draft.shared ? "Everyone in the studio can see and edit it." : "Only you can see it.")
                    }
                }
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            }
            .navigationTitle(draft.id == nil ? "New contact" : "Edit contact")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(draft.id == nil ? "Add" : "Save") { save() }.disabled(draft.name.nonEmpty == nil)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func entries(_ title: String, labels: [String], list: Binding<[ContactEntry]>, keyboard: UIKeyboardType) -> some View {
        Section(title) {
            ForEach(list.wrappedValue.indices, id: \.self) { index in
                HStack {
                    Menu {
                        ForEach(labels, id: \.self) { label in Button(label) { list.wrappedValue[index].label = label } }
                    } label: {
                        Text(list.wrappedValue[index].label.nonEmpty ?? title).font(.cFootnote).frame(width: 64, alignment: .leading)
                    }
                    TextField(title, text: list[index].value).keyboardType(keyboard).textInputAutocapitalization(.never)
                }
            }
            .onDelete { list.wrappedValue.remove(atOffsets: $0) }
            if list.wrappedValue.count < 8 {
                Button("Add \(title.lowercased())", systemImage: "plus.circle.fill") { list.wrappedValue.append(ContactEntry(label: labels[0], value: "")) }
            }
        }
    }

    private func save() {
        busy = true
        error = nil
        Task {
            do {
                let path = draft.id.map { "/api/contacts/\($0)" } ?? "/api/contacts"
                let contact = try await model.client.call(draft.id == nil ? "POST" : "PATCH", path, draft.body, as: ContactResponse.self).contact
                await saved(contact)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }
}

// MARK: The iPhone's own address book

/// Picks contacts from the iPhone (no permission prompt: the system picker runs
/// out of process) and saves a Cluster contact into it.
@MainActor
enum PhoneContacts {
    // UIKit holds its delegates weakly; these keep them alive while a sheet is up.
    nonisolated(unsafe) private static var pickerDelegate: PickerDelegate?
    nonisolated(unsafe) private static var saveDelegate: SaveDelegate?

    static func pick(_ done: @escaping ([CNContact]) -> Void) {
        let picker = CNContactPickerViewController()
        let delegate = PickerDelegate { contacts in pickerDelegate = nil; done(contacts) }
        pickerDelegate = delegate
        picker.delegate = delegate
        topController()?.present(picker, animated: true)
    }

    static func save(_ contact: Contact) {
        let person = CNMutableContact()
        var words = contact.name.split(separator: " ").map(String.init)
        if words.count > 1 { person.familyName = words.removeLast() }
        person.givenName = words.joined(separator: " ")
        person.organizationName = contact.company
        person.jobTitle = contact.role
        person.phoneNumbers = contact.phones.map { CNLabeledValue(label: phoneLabel($0.label), value: CNPhoneNumber(stringValue: $0.value)) }
        person.emailAddresses = contact.emails.map { CNLabeledValue(label: emailLabel($0.label), value: $0.value as NSString) }
        if !contact.website.isEmpty { person.urlAddresses = [CNLabeledValue(label: CNLabelWork, value: contact.website as NSString)] }
        if !contact.address.isEmpty {
            let address = CNMutablePostalAddress()
            address.street = contact.address
            person.postalAddresses = [CNLabeledValue(label: CNLabelWork, value: address)]
        }
        let parts = contact.birthday.split(separator: "-").compactMap { Int($0) }
        if parts.count >= 2 {
            person.birthday = DateComponents(year: contact.birthday.hasPrefix("--") ? nil : parts.first, month: parts[parts.count - 2], day: parts[parts.count - 1])
        }
        let controller = CNContactViewController(forUnknownContact: person)
        controller.contactStore = CNContactStore()
        let delegate = SaveDelegate()
        saveDelegate = delegate
        controller.delegate = delegate
        controller.navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .close, target: delegate, action: #selector(SaveDelegate.close))
        let navigation = UINavigationController(rootViewController: controller)
        delegate.navigation = navigation
        topController()?.present(navigation, animated: true)
    }

    /// A vCard 3.0 card from a picked contact, reading only the fields the picker provided.
    nonisolated static func vCard(_ contact: CNContact) -> String {
        func escape(_ value: String) -> String {
            value.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\n", with: "\\n")
                .replacingOccurrences(of: ",", with: "\\,").replacingOccurrences(of: ";", with: "\\;")
        }
        func has(_ key: String) -> Bool { contact.isKeyAvailable(key) }
        let given = has(CNContactGivenNameKey) ? contact.givenName : ""
        let family = has(CNContactFamilyNameKey) ? contact.familyName : ""
        let company = has(CNContactOrganizationNameKey) ? contact.organizationName : ""
        let full = [given, family].filter { !$0.isEmpty }.joined(separator: " ")
        var lines = ["BEGIN:VCARD", "VERSION:3.0", "FN:\(escape(full.isEmpty ? company : full))", "N:\(escape(family));\(escape(given));;;"]
        if !company.isEmpty { lines.append("ORG:\(escape(company))") }
        if has(CNContactJobTitleKey), !contact.jobTitle.isEmpty { lines.append("TITLE:\(escape(contact.jobTitle))") }
        if has(CNContactPhoneNumbersKey) {
            for phone in contact.phoneNumbers { lines.append("TEL\(vCardType(phone.label)):\(escape(phone.value.stringValue))") }
        }
        if has(CNContactEmailAddressesKey) {
            for email in contact.emailAddresses { lines.append("EMAIL;TYPE=INTERNET\(vCardType(email.label)):\(escape(email.value as String))") }
        }
        if has(CNContactUrlAddressesKey), let url = contact.urlAddresses.first { lines.append("URL:\(escape(url.value as String))") }
        if has(CNContactPostalAddressesKey), let postal = contact.postalAddresses.first?.value {
            lines.append("ADR:;;\(escape(postal.street));\(escape(postal.city));\(escape(postal.state));\(escape(postal.postalCode));\(escape(postal.country))")
        }
        if has(CNContactBirthdayKey), let birthday = contact.birthday, let month = birthday.month, let day = birthday.day {
            lines.append(String(format: "BDAY:%@-%02d-%02d", birthday.year.map { String(format: "%04d", $0) } ?? "-", month, day))
        }
        lines.append("END:VCARD")
        return lines.joined(separator: "\r\n") + "\r\n"
    }

    nonisolated private static func vCardType(_ label: String?) -> String {
        switch label {
        case CNLabelPhoneNumberMobile?, CNLabelPhoneNumberiPhone?: ";TYPE=CELL"
        case CNLabelWork?: ";TYPE=WORK"
        case CNLabelHome?: ";TYPE=HOME"
        case CNLabelPhoneNumberMain?: ";TYPE=MAIN"
        default: ""
        }
    }

    private static func phoneLabel(_ label: String) -> String {
        switch label {
        case "Mobile": CNLabelPhoneNumberMobile
        case "Work": CNLabelWork
        case "Home": CNLabelHome
        case "Main": CNLabelPhoneNumberMain
        default: CNLabelOther
        }
    }

    private static func emailLabel(_ label: String) -> String {
        switch label {
        case "Work": CNLabelWork
        case "Home": CNLabelHome
        default: CNLabelOther
        }
    }

    private static func topController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController ?? scene?.windows.first?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }

    private final class PickerDelegate: NSObject, CNContactPickerDelegate {
        let done: ([CNContact]) -> Void
        init(done: @escaping ([CNContact]) -> Void) { self.done = done }
        func contactPicker(_ picker: CNContactPickerViewController, didSelect contacts: [CNContact]) { MainActor.assumeIsolated { done(contacts) } }
        func contactPickerDidCancel(_ picker: CNContactPickerViewController) { MainActor.assumeIsolated { done([]) } }
    }

    private final class SaveDelegate: NSObject, CNContactViewControllerDelegate {
        weak var navigation: UINavigationController?
        @objc func close() {
            MainActor.assumeIsolated { navigation?.dismiss(animated: true) }
            PhoneContacts.saveDelegate = nil
        }
        func contactViewController(_ viewController: CNContactViewController, didCompleteWith contact: CNContact?) { close() }
    }
}

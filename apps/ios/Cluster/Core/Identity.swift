import SwiftUI
import UIKit

/// Confirms it's you. Face ID when it's on; the PIN pad when it isn't or doesn't
/// work; the password without a PIN. Shown over whatever is open, and what was
/// asked for carries on by itself.
@MainActor
enum Identity {
    static let cancelled = APIError(status: 0, code: "CANCELLED", message: "Cancelled.")
    static func wasCancelled(_ error: Error) -> Bool { (error as? APIError)?.code == cancelled.code }

    private static var running: [String: Task<Void, Error>] = [:]

    /// What goes where an action takes a PIN: proof from Face ID, or a PIN the server has checked.
    static func credential(_ api: ClusterAPI, purpose: String, title: String) async throws -> String {
        if let proof = try await face(api, purpose: purpose, reason: title) { return proof }
        var entered = ""
        try await ask(api, IdentityAsk(title: title, submit: { answer in
            try await api.call("POST", "/api/me/pin/verify", ["pin": answer.secret, "purpose": purpose])
            entered = answer.secret
        }))
        return entered
    }

    /// Answers the server when it wants to know it's really you, once per kind of action however many asked.
    static func confirm(_ needs: Confirmation, with api: ClusterAPI) async throws {
        if let same = running[needs.purpose] { return try await same.value }
        let work = Task { try await check(needs, api) }
        running[needs.purpose] = work
        defer { running[needs.purpose] = nil }
        try await work.value
    }

    /// Turns Face ID on, with the PIN or the password once.
    static func turnOnFace(_ api: ClusterAPI, pinSet: Bool) async throws {
        try await ask(api, IdentityAsk(title: "Turn on \(FaceUnlock.name)", pin: pinSet, password: true, offersFace: false, submit: { answer in
            try await FaceUnlock.enable(api, pin: answer.isPIN ? answer.secret : nil, password: answer.isPIN ? nil : answer.secret)
        }))
    }

    /// Sets a PIN, or changes it after the one in use.
    static func choosePIN(_ api: ClusterAPI, changing: Bool) async throws {
        var current: String?, chosen = ""
        if changing {
            try await ask(api, IdentityAsk(title: "Current PIN", offersFace: false, submit: { answer in
                try await api.call("POST", "/api/me/pin/verify", ["pin": answer.secret, "purpose": "change_security_pin"])
                current = answer.secret
            }))
        }
        try await ask(api, IdentityAsk(title: "New PIN", offersFace: false, submit: { answer in chosen = answer.secret }))
        try await ask(api, IdentityAsk(title: "Enter it again", offersFace: false, submit: { answer in
            guard answer.secret == chosen else { throw APIError(status: 0, code: "PIN_MISMATCH", message: "That isn't the same PIN.") }
            var body: [String: Any] = ["pin": chosen]
            if let current { body["currentPin"] = current }
            try await api.call("PUT", "/api/me/pin", body)
        }))
    }

    private static func check(_ needs: Confirmation, _ api: ClusterAPI) async throws {
        let passkey = needs.passkeyAvailable && Passkeys.supported(host: api.baseURL.host ?? "")
        if !needs.reasonRequired {
            if needs.typed {
                if let proof = try await face(api, purpose: "reauth:\(needs.purpose)", reason: "Confirm it's you") {
                    try await api.call("POST", "/api/auth/reauth", ["purpose": needs.purpose, "credentialType": "pin", "credential": proof])
                    return
                }
            } else if passkey {
                return try await confirmWithPasskey(needs, api, reason: nil)
            }
        }
        guard needs.typed || passkey else {
            throw APIError(status: 428, code: "PASSKEY_NEEDED", message: "This needs a passkey. Do it in Cluster on the web.")
        }
        try await ask(api, IdentityAsk(title: "Confirm it's you", pin: needs.pinAllowed, password: needs.passwordAllowed, reasonRequired: needs.reasonRequired,
                                       passkey: passkey ? { reason in try await confirmWithPasskey(needs, api, reason: reason) } : nil,
                                       offersFace: needs.typed, submit: { answer in
            var body: [String: Any] = ["purpose": needs.purpose, "credentialType": answer.isPIN ? "pin" : "password", "credential": answer.secret]
            if let reason = answer.reason { body["reason"] = reason }
            try await api.call("POST", "/api/auth/reauth", body)
            // The password starts a new session, so the widgets need its cookie.
            if !answer.isPIN { SharedStore.save(server: api.baseURL) }
        }))
    }

    /// Nil when the pad is next: Face ID is off, was changed, or "Use PIN" was tapped.
    private static func face(_ api: ClusterAPI, purpose: String, reason: String) async throws -> String? {
        guard FaceUnlock.isOn(api) else { return nil }
        do { return try await FaceUnlock.proof(api, purpose: purpose, reason: reason) }
        catch FaceUnlock.Failure.cancelled { throw cancelled }
        catch let failure as APIError where failure.unreachable { throw failure }
        catch { return nil }
    }

    private static func confirmWithPasskey(_ needs: Confirmation, _ api: ClusterAPI, reason: String?) async throws {
        struct Start: Decodable { let challenge: String; let publicKey: Passkeys.Request }
        var body: [String: Any] = ["purpose": needs.purpose]
        if let reason { body["reason"] = reason }
        let start = try await api.call("POST", "/api/auth/reauth/passkey/start", body, as: Start.self)
        let credential: [String: Any]
        do { credential = try await Passkeys.assert(start.publicKey, host: api.baseURL.host ?? "") }
        catch is CancellationError { throw cancelled }
        try await api.call("POST", "/api/auth/reauth/passkey/verify", ["challenge": start.challenge, "credential": credential])
    }

    private static func ask(_ api: ClusterAPI, _ ask: IdentityAsk) async throws {
        guard let top = await topController() else { throw cancelled }
        let confirmed = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            let answer = Answer(continuation)
            let sheet = UIHostingController(rootView: IdentitySheet(ask: ask, api: api, finish: { answer.give($0) }).font(.cBody).tint(.clusterAccent))
            answer.sheet = sheet
            if let presentation = sheet.sheetPresentationController {
                presentation.detents = [.custom { min(600, $0.maximumDetentValue) }, .large()]
                presentation.prefersGrabberVisible = true
            }
            top.present(sheet, animated: true)
        }
        if !confirmed { throw cancelled }
    }

    /// One answer per sheet, whether it's a button, a swipe down or the work finishing.
    @MainActor
    private final class Answer {
        private var continuation: CheckedContinuation<Bool, Never>?
        weak var sheet: UIViewController?
        init(_ continuation: CheckedContinuation<Bool, Never>) { self.continuation = continuation }
        func give(_ confirmed: Bool) {
            guard let continuation else { return }
            self.continuation = nil
            sheet?.dismiss(animated: true)
            continuation.resume(returning: confirmed)
        }
    }

    /// The screen on top, once an alert or menu that led here has gone.
    private static func topController() async -> UIViewController? {
        for _ in 0..<20 {
            var top = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }?.keyWindow?.rootViewController
            while let next = top?.presentedViewController { top = next }
            if let top, !(top is UIAlertController), !top.isBeingDismissed, !top.isBeingPresented { return top }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return nil
    }
}

struct IdentityAsk {
    struct Answer { let secret: String; let isPIN: Bool; let reason: String? }
    let title: String
    var pin = true
    var password = false
    var reasonRequired = false
    var passkey: ((String?) async throws -> Void)?
    var offersFace = true
    let submit: (Answer) async throws -> Void
}

private struct IdentitySheet: View {
    let ask: IdentityAsk
    let api: ClusterAPI
    let finish: (Bool) -> Void

    @State private var usingPIN: Bool
    @State private var secret = ""
    @State private var reason = ""
    @State private var busy = false
    @State private var error: String?
    @State private var misses = 0
    @State private var rememberFace = true
    @FocusState private var typing: Bool

    init(ask: IdentityAsk, api: ClusterAPI, finish: @escaping (Bool) -> Void) {
        self.ask = ask
        self.api = api
        self.finish = finish
        _usingPIN = State(initialValue: ask.pin)
    }

    private var canOfferFace: Bool { ask.offersFace && FaceUnlock.available && !FaceUnlock.isOn(api) }
    private var missingReason: Bool { ask.reasonRequired && reason.nonEmpty == nil }

    var body: some View {
        VStack(spacing: 20) {
            ZStack {
                Text(ask.title).font(.cHeadline).lineLimit(1).padding(.horizontal, 44)
                Button { finish(false) } label: {
                    Image(systemName: "xmark").font(.system(size: 13, weight: .bold)).frame(width: 32, height: 32).clusterGlass(in: Circle(), interactive: true)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
            if ask.reasonRequired {
                TextField("Reason", text: $reason).textFieldStyle(.roundedBorder)
            }
            if usingPIN {
                PINPad(pin: $secret, busy: busy, misses: misses, submit: submit)
            } else if ask.password {
                SecureField("Password", text: $secret)
                    .textContentType(.password)
                    .textFieldStyle(.roundedBorder)
                    .focused($typing)
                    .submitLabel(.go)
                    .onSubmit(submit)
                Button(action: submit) {
                    ZStack {
                        Text("Confirm").opacity(busy ? 0 : 1)
                        if busy { ProgressView() }
                    }
                    .frame(maxWidth: .infinity, minHeight: 30)
                }
                .glassButton(prominent: true)
                .disabled(busy || secret.isEmpty || missingReason)
            }
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red).multilineTextAlignment(.center) }
            if canOfferFace {
                Toggle("Use \(FaceUnlock.name) next time", isOn: $rememberFace).font(.cFootnote).frame(maxWidth: 280)
            }
            HStack(spacing: 22) {
                if ask.passkey != nil { Button("Use a passkey", action: usePasskey) }
                if usingPIN, ask.password { Button("Use password") { swap(toPIN: false) } }
                if !usingPIN, ask.pin { Button("Use PIN") { swap(toPIN: true) } }
            }
            .font(.cFootnote)
            .disabled(busy)
            Spacer(minLength: 0)
        }
        .padding(22)
        .onAppear { typing = !usingPIN && ask.password }
        .onDisappear { finish(false) }
    }

    private func swap(toPIN: Bool) {
        secret = ""
        error = nil
        usingPIN = toPIN
        typing = !toPIN
    }

    private func submit() {
        guard !busy, !secret.isEmpty else { return }
        guard !missingReason else { error = "Say why."; return }
        let answer = IdentityAsk.Answer(secret: secret, isPIN: usingPIN, reason: reason.nonEmpty)
        run {
            try await ask.submit(answer)
            if canOfferFace, rememberFace { try? await FaceUnlock.enable(api, pin: answer.isPIN ? answer.secret : nil, password: answer.isPIN ? nil : answer.secret) }
        }
    }

    private func usePasskey() {
        guard let passkey = ask.passkey else { return }
        guard !missingReason else { error = "Say why."; return }
        run { try await passkey(reason.nonEmpty) }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        busy = true
        error = nil
        Task {
            do {
                try await work()
                finish(true)
            } catch {
                secret = ""
                if !Identity.wasCancelled(error) { self.error = error.localizedDescription; misses += 1 }
            }
            busy = false
        }
    }
}

/// Number keys as round glass, four to eight digits. A hardware keyboard works too.
struct PINPad: View {
    @Binding var pin: String
    var busy = false
    /// Goes up with each wrong PIN, which shakes the dots.
    var misses = 0
    let submit: () -> Void
    @FocusState private var focused: Bool

    private let columns = Array(repeating: GridItem(.fixed(76), spacing: 20), count: 3)

    var body: some View {
        VStack(spacing: 24) {
            HStack(spacing: 14) {
                ForEach(0..<max(4, pin.count), id: \.self) { index in
                    Circle()
                        .fill(index < pin.count ? Color.clusterAccent : Color.clear)
                        .overlay(Circle().stroke(index < pin.count ? Color.clusterAccent : Color.secondary.opacity(0.5), lineWidth: 1.5))
                        .frame(width: 13, height: 13)
                }
            }
            .modifier(Shake(turns: CGFloat(misses)))
            .animation(.linear(duration: 0.35), value: misses)
            .animation(.snappy(duration: 0.15), value: pin.count)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("PIN")
            .accessibilityValue("\(pin.count) digits")
            LazyVGrid(columns: columns, spacing: 14) {
                ForEach(1..<10, id: \.self) { digit in key(digit) }
                Button { if !pin.isEmpty { pin.removeLast() } } label: {
                    Image(systemName: "delete.left").font(.system(size: 22)).frame(width: 76, height: 76).contentShape(Circle())
                }
                .buttonStyle(.plain)
                .disabled(pin.isEmpty || busy)
                .opacity(pin.isEmpty ? 0.3 : 1)
                .accessibilityLabel("Delete")
                key(0)
                Button(action: enter) {
                    ZStack {
                        if busy { ProgressView() } else { Image(systemName: "arrow.right").font(.system(size: 24, weight: .semibold)) }
                    }
                    .frame(width: 76, height: 76)
                    .clusterGlass(in: Circle(), tint: pin.count >= 4 ? .clusterAccent : nil, interactive: true)
                }
                .buttonStyle(.plain)
                .disabled(pin.count < 4 || busy)
                .opacity(pin.count < 4 ? 0.4 : 1)
                .accessibilityLabel("Confirm")
            }
            .fixedSize()
        }
        .focusable()
        .focusEffectDisabled()
        .focused($focused)
        .onKeyPress(characters: .decimalDigits) { press in
            if let digit = Int(press.characters) { add(digit) }
            return .handled
        }
        .onKeyPress(.delete) { if !pin.isEmpty { pin.removeLast() }; return .handled }
        .onKeyPress(.return) { enter(); return .handled }
        .onAppear { focused = true }
        .sensoryFeedback(.selection, trigger: pin.count)
        .sensoryFeedback(.error, trigger: misses)
    }

    private func key(_ digit: Int) -> some View {
        Button { add(digit) } label: {
            Text(String(digit)).font(Brand.font(28, .semibold, relativeTo: .title)).frame(width: 76, height: 76).clusterGlass(in: Circle(), interactive: true)
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    private func add(_ digit: Int) { if !busy, pin.count < 8 { pin.append(String(digit)) } }
    private func enter() { if !busy, pin.count >= 4 { submit() } }

    private struct Shake: GeometryEffect {
        var turns: CGFloat
        var animatableData: CGFloat { get { turns } set { turns = newValue } }
        func effectValue(size: CGSize) -> ProjectionTransform {
            ProjectionTransform(CGAffineTransform(translationX: 9 * sin(turns * .pi * 6), y: 0))
        }
    }
}

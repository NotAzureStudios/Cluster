import SwiftUI

/// Every sign-in step shares one layout: the drifting brand glow, the logo,
/// and a glass panel holding the step's fields and its one primary action.
private struct AuthScreen<Fields: View, Footer: View>: View {
    let title: String
    let subtitle: String
    @ViewBuilder let fields: Fields
    @ViewBuilder let footer: Footer

    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 14) {
                    StudioMark(height: 84)
                        .shadow(color: Color.clusterAccent.opacity(0.45), radius: 24, y: 8)
                    Text(title).font(Brand.font(28, .bold, relativeTo: .largeTitle))
                    Text(subtitle).font(.cFootnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .padding(.top, 72)
                VStack(spacing: 14) { fields }
                    .padding(18)
                    .clusterGlass(in: RoundedRectangle(cornerRadius: 30, style: .continuous))
                footer
            }
            .padding(.horizontal, 22)
            .frame(maxWidth: 460)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(ClusterBackdrop(animated: true))
    }
}

private struct AuthField<Field: View>: View {
    let icon: String
    @ViewBuilder let field: Field
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(.secondary).frame(width: 20)
            field.font(.cBody)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 13)
        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}

private struct PrimaryAction: View {
    let title: String
    let busy: Bool
    let enabled: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            ZStack {
                Text(title).font(.cHeadline).opacity(busy ? 0 : 1)
                if busy { ProgressView().tint(.white) }
            }
            .frame(maxWidth: .infinity, minHeight: 30)
        }
        .glassButton(prominent: true)
        .controlSize(.large)
        .disabled(!enabled || busy)
    }
}

private struct ErrorLine: View {
    let error: String?
    var body: some View {
        if let error {
            Label(error, systemImage: "exclamationmark.circle.fill")
                .font(.cFootnote)
                .foregroundStyle(.red)
                .frame(maxWidth: .infinity, alignment: .leading)
                .transition(.opacity)
        }
    }
}

struct ConnectView: View {
    @Environment(AppModel.self) private var model
    @State private var address = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        AuthScreen(title: "Cluster", subtitle: "Connect to your studio's server.") {
            AuthField(icon: "server.rack") {
                TextField("studio.example.com", text: $address)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit(connect)
            }
            ErrorLine(error: error)
            PrimaryAction(title: "Connect", busy: busy, enabled: address.nonEmpty != nil, action: connect)
        } footer: {
            if !model.recentServers.isEmpty {
                VStack(spacing: 10) {
                    Text("Recent").font(.cCaption).foregroundStyle(.secondary)
                    // Scrolls sideways when there are more than fit.
                    ScrollView(.horizontal, showsIndicators: false) {
                        GlassGroup(spacing: 8) {
                            HStack(spacing: 8) {
                                ForEach(model.recentServers, id: \.self) { server in
                                    Button(URL(string: server)?.host ?? server) {
                                        address = server
                                        connect()
                                    }
                                    .font(.cFootnote)
                                    .lineLimit(1)
                                    .glassButton()
                                }
                            }
                            .padding(.horizontal, 2)
                        }
                    }
                    .scrollClipDisabled()
                }
            }
        }
    }

    private func connect() {
        guard !busy, address.nonEmpty != nil else { return }
        busy = true
        error = nil
        Task {
            do { try await model.connect(to: address) } catch { withAnimation { self.error = error.localizedDescription } }
            busy = false
        }
    }
}

struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var faceOn = false
    @State private var rememberFace = true
    @FocusState private var passwordFocused: Bool

    var body: some View {
        AuthScreen(title: "Welcome back", subtitle: model.studio?.studioName ?? model.serverHost) {
            AuthField(icon: "person") {
                TextField("Username or email", text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.next)
                    .onSubmit { passwordFocused = true }
            }
            AuthField(icon: "lock") {
                SecureField("Password", text: $password)
                    .textContentType(.password)
                    .focused($passwordFocused)
                    .submitLabel(.go)
                    .onSubmit(signIn)
            }
            if FaceUnlock.available, !faceOn {
                Toggle("Use \(FaceUnlock.name) next time", isOn: $rememberFace).font(.cFootnote).padding(.horizontal, 6)
            }
            ErrorLine(error: error)
            PrimaryAction(title: "Sign in", busy: busy, enabled: username.nonEmpty != nil && !password.isEmpty, action: signIn)
            if faceOn {
                Button(action: useFace) {
                    Label("Sign in with \(FaceUnlock.name)", systemImage: FaceUnlock.symbol).frame(maxWidth: .infinity, minHeight: 30)
                }
                .glassButton()
                .controlSize(.large)
                .disabled(busy)
            }
            if Passkeys.supported(host: model.serverHost) {
                Button { run { try await model.signInWithPasskey() } } label: {
                    Label("Sign in with a passkey", systemImage: "person.badge.key.fill").frame(maxWidth: .infinity, minHeight: 30)
                }
                .glassButton()
                .controlSize(.large)
                .disabled(busy)
            }
        } footer: {
            Button("Use a different server") { Task { await model.switchServer() } }
                .font(.cFootnote)
        }
        .onAppear {
            faceOn = FaceUnlock.available && FaceUnlock.isOn(model.api)
            if faceOn, !model.signedOutByHand { useFace() }
        }
    }

    private func signIn() {
        guard !busy, let name = username.nonEmpty, !password.isEmpty else { return }
        run { try await model.signIn(username: name, password: password, rememberFace: rememberFace && FaceUnlock.available) }
    }

    private func useFace() {
        run {
            do { try await model.signInWithFace() }
            catch FaceUnlock.Failure.cancelled {}
            catch FaceUnlock.Failure.usePIN { passwordFocused = true }
            catch { faceOn = FaceUnlock.isOn(model.api); throw error }
        }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            do { try await work() }
            catch is CancellationError {}
            catch { withAnimation { self.error = error.localizedDescription } }
            busy = false
        }
    }
}

struct MFAView: View {
    @Environment(AppModel.self) private var model
    let challenge: MFAChallenge
    @State private var code = ""
    @State private var recovery = false
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        AuthScreen(title: challenge.passkeyOnly ? "Passkey required" : "Two-step verification",
                   subtitle: challenge.passkeyOnly ? (canUsePasskey ? "Your studio requires a passkey." : "Your studio requires a passkey or security key. Sign in to Cluster on the web for now.")
                       : recovery ? "Enter one of your recovery codes." : "Enter the code from your authenticator app.") {
            if canUsePasskey {
                PrimaryAction(title: "Use passkey", busy: busy, enabled: true, action: usePasskey)
            }
            if !challenge.passkeyOnly {
                TextField(recovery ? "Recovery code" : "000000", text: $code)
                    .textContentType(.oneTimeCode)
                    .keyboardType(recovery ? .asciiCapable : .numberPad)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(Brand.font(30, .bold, relativeTo: .title))
                    .multilineTextAlignment(.center)
                    .padding(.vertical, 12)
                    .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                ErrorLine(error: error)
                PrimaryAction(title: "Verify", busy: busy, enabled: code.nonEmpty != nil, action: verify)
                if challenge.recoveryAvailable {
                    Toggle("Use a recovery code", isOn: $recovery.animation()).font(.cFootnote)
                }
            } else {
                ErrorLine(error: error)
                if !canUsePasskey { PrimaryAction(title: "Back to sign in", busy: false, enabled: true) { model.phase = .signIn } }
            }
        } footer: {
            if !challenge.passkeyOnly || canUsePasskey {
                Button("Back to sign in") { model.phase = .signIn }.font(.cFootnote)
            }
        }
    }

    private var canUsePasskey: Bool { challenge.passkey != nil && Passkeys.supported(host: challenge.passkey?.rpId ?? model.serverHost) }

    private func usePasskey() {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            do { try await model.verifyWithPasskey(challenge) }
            catch is CancellationError {}
            catch { withAnimation { self.error = error.localizedDescription } }
            busy = false
        }
    }

    private func verify() {
        guard !busy, let value = code.nonEmpty else { return }
        busy = true
        error = nil
        Task {
            do { try await model.verify(challenge, code: value.replacingOccurrences(of: " ", with: ""), recovery: recovery) }
            catch { withAnimation { self.error = error.localizedDescription } }
            busy = false
        }
    }
}

struct BlockedView: View {
    @Environment(AppModel.self) private var model
    let message: String

    var body: some View {
        AuthScreen(title: "Continue on the web", subtitle: message) {
            if let url = model.api?.baseURL {
                Link(destination: url) {
                    Text("Open \(model.serverHost)").font(.cHeadline).frame(maxWidth: .infinity, minHeight: 30)
                }
                .glassButton(prominent: true)
                .controlSize(.large)
            }
        } footer: {
            Button("Sign out") { Task { await model.signOut() } }.font(.cFootnote)
        }
    }
}

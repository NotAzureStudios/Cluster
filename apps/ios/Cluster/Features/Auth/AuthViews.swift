import SwiftUI

private struct AuthHeader: View {
    let title: String
    let subtitle: String
    var body: some View {
        VStack(spacing: 10) {
            Image("Logo")
                .resizable()
                .frame(width: 72, height: 72)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            Text(title).font(.cTitle)
            Text(subtitle).font(.cFootnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
        .padding(.vertical, 8)
    }
}

private struct PrimaryButton: View {
    let title: String
    let busy: Bool
    let enabled: Bool
    let action: () -> Void
    var body: some View {
        Section {
            Button(action: action) {
                HStack {
                    Spacer()
                    if busy { ProgressView() } else { Text(title).font(.cHeadline) }
                    Spacer()
                }
            }
            .disabled(!enabled || busy)
        }
    }
}

struct ConnectView: View {
    @Environment(AppModel.self) private var model
    @State private var address = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Form {
            AuthHeader(title: "Connect to your studio", subtitle: "Enter the address of your Cluster server.")
            Section {
                TextField("studio.example.com", text: $address)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit(connect)
            } footer: {
                if let error { Text(error).foregroundStyle(.red) }
            }
            PrimaryButton(title: "Connect", busy: busy, enabled: address.nonEmpty != nil, action: connect)
            if !model.recentServers.isEmpty {
                Section("Recent") {
                    ForEach(model.recentServers, id: \.self) { server in
                        Button(URL(string: server)?.host ?? server) {
                            address = server
                            connect()
                        }
                    }
                }
            }
        }
    }

    private func connect() {
        guard !busy, address.nonEmpty != nil else { return }
        busy = true
        error = nil
        Task {
            do { try await model.connect(to: address) } catch { self.error = error.localizedDescription }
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
    @FocusState private var passwordFocused: Bool

    var body: some View {
        Form {
            AuthHeader(title: "Sign in", subtitle: model.serverHost)
            Section {
                TextField("Username or email", text: $username)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.next)
                    .onSubmit { passwordFocused = true }
                SecureField("Password", text: $password)
                    .textContentType(.password)
                    .focused($passwordFocused)
                    .submitLabel(.go)
                    .onSubmit(signIn)
            } footer: {
                if let error { Text(error).foregroundStyle(.red) }
            }
            PrimaryButton(title: "Sign in", busy: busy, enabled: username.nonEmpty != nil && !password.isEmpty, action: signIn)
            Section {
                Button("Use a different server") { Task { await model.switchServer() } }
                    .frame(maxWidth: .infinity)
            }
            .listRowBackground(Color.clear)
        }
    }

    private func signIn() {
        guard !busy, let name = username.nonEmpty, !password.isEmpty else { return }
        busy = true
        error = nil
        Task {
            do { try await model.signIn(username: name, password: password) } catch { self.error = error.localizedDescription }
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
        Form {
            if challenge.passkeyOnly {
                AuthHeader(title: "Security key required", subtitle: "Your studio requires a passkey or security key. Sign in to Cluster on the web for now.")
            } else {
                AuthHeader(title: "Two-step verification", subtitle: recovery ? "Enter one of your recovery codes." : "Enter the code from your authenticator app.")
                Section {
                    TextField(recovery ? "Recovery code" : "123456", text: $code)
                        .textContentType(.oneTimeCode)
                        .keyboardType(recovery ? .asciiCapable : .numberPad)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(Brand.font(22, .bold))
                        .multilineTextAlignment(.center)
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
                PrimaryButton(title: "Verify", busy: busy, enabled: code.nonEmpty != nil, action: verify)
                if challenge.recoveryAvailable {
                    Toggle("Use a recovery code", isOn: $recovery)
                }
            }
            Section {
                Button("Back to sign in") { model.phase = .signIn }.frame(maxWidth: .infinity)
            }
            .listRowBackground(Color.clear)
        }
    }

    private func verify() {
        guard !busy, let value = code.nonEmpty else { return }
        busy = true
        error = nil
        Task {
            do { try await model.verify(challenge, code: value.replacingOccurrences(of: " ", with: ""), recovery: recovery) }
            catch { self.error = error.localizedDescription }
            busy = false
        }
    }
}

struct BlockedView: View {
    @Environment(AppModel.self) private var model
    let message: String

    var body: some View {
        ContentUnavailableView {
            Label("Continue on the web", systemImage: "safari")
        } description: {
            Text(message)
        } actions: {
            if let url = model.api?.baseURL { Link("Open \(model.serverHost)", destination: url) }
            Button("Sign out") { Task { await model.signOut() } }
        }
    }
}

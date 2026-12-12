import AuthenticationServices
import UIKit

/// Signs in with a passkey saved for the server's domain (iCloud Keychain or a
/// password manager). Works only for domains listed under Associated Domains
/// in Cluster.entitlements, which the server confirms with its
/// /.well-known/apple-app-site-association file.
enum Passkeys {
    static let domains: Set<String> = ["cluster.azurestudios.dev"]

    static func supported(host: String) -> Bool { domains.contains(host.lowercased()) }

    struct Request: Decodable {
        let challenge: String
        let rpId: String?
        let allowCredentials: [Allowed]?
        struct Allowed: Decodable { let id: String }
    }

    /// Shows Apple's passkey sheet and returns the assertion in the shape the
    /// server's WebAuthn verifier expects.
    @MainActor
    static func assert(_ request: Request, host: String) async throws -> [String: Any] {
        let rpId = request.rpId ?? host
        guard supported(host: rpId), let challenge = Data(base64URL: request.challenge) else {
            throw APIError(status: 0, code: "PASSKEY_UNAVAILABLE", message: "Passkeys aren't available for this server in the app yet.")
        }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        let assertion = provider.createCredentialAssertionRequest(challenge: challenge)
        if let allowed = request.allowCredentials, !allowed.isEmpty {
            assertion.allowedCredentials = allowed.compactMap { Data(base64URL: $0.id) }.map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
        }
        let result = try await Sheet().run(assertion)
        return [
            "id": result.credentialID.base64URL, "rawId": result.credentialID.base64URL, "type": "public-key",
            "authenticatorAttachment": "platform",
            "response": [
                "clientDataJSON": result.rawClientDataJSON.base64URL,
                "authenticatorData": result.rawAuthenticatorData.base64URL,
                "signature": result.signature.base64URL,
                "userHandle": result.userID.base64URL,
            ],
        ]
    }

    @MainActor
    private final class Sheet: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
        private var continuation: CheckedContinuation<ASAuthorizationPlatformPublicKeyCredentialAssertion, Error>?
        private var keepAlive: Sheet?

        func run(_ request: ASAuthorizationRequest) async throws -> ASAuthorizationPlatformPublicKeyCredentialAssertion {
            try await withCheckedThrowingContinuation { continuation in
                self.continuation = continuation
                keepAlive = self
                let controller = ASAuthorizationController(authorizationRequests: [request])
                controller.delegate = self
                controller.presentationContextProvider = self
                controller.performRequests()
            }
        }

        func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
            if let credential = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion {
                continuation?.resume(returning: credential)
            } else {
                continuation?.resume(throwing: APIError(status: 0, code: "PASSKEY_FAILED", message: "That passkey couldn't be used."))
            }
            continuation = nil; keepAlive = nil
        }

        func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
            let cancelled = (error as? ASAuthorizationError)?.code == .canceled
            continuation?.resume(throwing: cancelled ? CancellationError() : error)
            continuation = nil; keepAlive = nil
        }

        func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
        }
    }
}

extension Data {
    init?(base64URL value: String) {
        var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        self.init(base64Encoded: base64)
    }

    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

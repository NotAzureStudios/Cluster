import Foundation
import LocalAuthentication
import Security
import UIKit

/// Face ID in place of the security PIN and of signing in. A P-256 key lives in
/// the Secure Enclave and only signs after Face ID (it stops working if the
/// enrolled faces change). Turning it on takes the PIN or password once; after
/// that it signs a single-use challenge the server binds to one action, or to
/// signing in. One key per server.
enum FaceUnlock {
    enum Failure: LocalizedError {
        case unavailable, notEnrolled, cancelled, usePIN
        var errorDescription: String? {
            switch self {
            case .unavailable: "\(FaceUnlock.name) isn't set up on this iPhone."
            case .notEnrolled: "Turn on \(FaceUnlock.name) in Me first."
            case .cancelled: "Cancelled."
            case .usePIN: "Use your PIN."
            }
        }
    }

    /// Face ID, Touch ID or Optic ID, whichever this device has.
    static var name: String {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch context.biometryType {
        case .touchID: return "Touch ID"
        case .opticID: return "Optic ID"
        default: return "Face ID"
        }
    }

    static var symbol: String { switch name { case "Touch ID": "touchid"; case "Optic ID": "opticid"; default: "faceid" } }

    static var available: Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) }

    private static func host(_ api: ClusterAPI) -> String { api.baseURL.host ?? api.baseURL.absoluteString }
    private static func tag(_ api: ClusterAPI) -> Data { Data("dev.azurestudios.cluster.unlock.\(host(api))".utf8) }
    private static func idKey(_ api: ClusterAPI) -> String { "cluster.unlockKey.\(host(api))" }

    static func isOn(_ api: ClusterAPI?) -> Bool {
        guard let api else { return false }
        return UserDefaults.standard.string(forKey: idKey(api)) != nil && privateKey(api, context: nil) != nil
    }

    private static func privateKey(_ api: ClusterAPI, context: LAContext?) -> SecKey? {
        var query: [String: Any] = [
            kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(api),
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecReturnRef as String: true,
        ]
        if let context { query[kSecUseAuthenticationContext as String] = context }
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let item else { return nil }
        return (item as! SecKey)
    }

    private static func deleteKey(_ api: ClusterAPI) {
        SecItemDelete([kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag(api)] as CFDictionary)
        UserDefaults.standard.removeObject(forKey: idKey(api))
    }

    /// Creates the key and registers it with the server, confirmed by the PIN or the password.
    static func enable(_ api: ClusterAPI, pin: String? = nil, password: String? = nil) async throws {
        guard available else { throw Failure.unavailable }
        deleteKey(api)
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &error) else {
            throw error!.takeRetainedValue() as Error
        }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true, kSecAttrApplicationTag as String: tag(api), kSecAttrAccessControl as String: access],
        ]
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else { throw error!.takeRetainedValue() as Error }
        guard let publicKey = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
            deleteKey(api)
            throw error!.takeRetainedValue() as Error
        }
        var body: [String: Any] = ["publicKey": raw.base64EncodedString(), "name": await UIDevice.current.name]
        if let pin { body["pin"] = pin } else if let password { body["password"] = password }
        struct Enrolled: Decodable { struct Key: Decodable { let id: String }; let key: Key }
        do {
            let enrolled = try await api.call("POST", "/api/me/biometric-keys", body, as: Enrolled.self)
            UserDefaults.standard.set(enrolled.key.id, forKey: idKey(api))
        } catch {
            deleteKey(api)
            throw error
        }
    }

    static func disable(_ api: ClusterAPI) async {
        if let id = UserDefaults.standard.string(forKey: idKey(api)) { try? await api.call("DELETE", "/api/me/biometric-keys/\(id)") }
        deleteKey(api)
    }

    /// A proof for one action, sent in place of the PIN. Shows Face ID.
    static func proof(_ api: ClusterAPI, purpose: String, reason: String) async throws -> String {
        guard let id = UserDefaults.standard.string(forKey: idKey(api)) else { throw Failure.notEnrolled }
        struct Challenge: Decodable { let challenge: String; let message: String }
        let issued: Challenge
        do { issued = try await api.call("POST", "/api/me/biometric-keys/\(id)/challenge", ["purpose": purpose], as: Challenge.self) }
        catch let failure as APIError where failure.status == 404 {
            deleteKey(api) // turned off on the web
            throw Failure.notEnrolled
        }
        let signature = try await sign(api, issued.message, reason: reason, fallback: "Use PIN")
        return "bk1.\(issued.challenge).\(signature)"
    }

    /// Signs in with Face ID alone. A key the server no longer takes is forgotten, so the password is next.
    static func signIn(_ api: ClusterAPI) async throws -> LoginResponse {
        guard let id = UserDefaults.standard.string(forKey: idKey(api)) else { throw Failure.notEnrolled }
        struct Challenge: Decodable { let challenge: String; let message: String }
        let issued = try await api.call("POST", "/api/auth/biometric/login/start", ["keyId": id], as: Challenge.self)
        let signature = try await sign(api, issued.message, reason: "Sign in", fallback: "Use password")
        do { return try await api.call("POST", "/api/auth/biometric/login/verify", ["challenge": issued.challenge, "signature": signature], as: LoginResponse.self) }
        catch let failure as APIError where failure.status == 401 {
            deleteKey(api)
            throw failure
        }
    }

    private static func sign(_ api: ClusterAPI, _ text: String, reason: String, fallback: String) async throws -> String {
        let context = LAContext()
        context.localizedReason = reason
        context.localizedFallbackTitle = fallback
        guard let key = privateKey(api, context: context) else { deleteKey(api); throw Failure.notEnrolled }
        let message = Data(text.utf8)
        // Signing blocks while Face ID is up, so keep it off the main thread.
        let signature: Data = try await Task.detached {
            var error: Unmanaged<CFError>?
            guard let signed = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error) as Data? else {
                let failure = error!.takeRetainedValue()
                let code = CFErrorGetCode(failure)
                if code == Int(errSecUserCanceled) || code == LAError.userCancel.rawValue || code == LAError.appCancel.rawValue || code == LAError.systemCancel.rawValue { throw Failure.cancelled }
                if code == LAError.userFallback.rawValue { throw Failure.usePIN }
                throw failure as Error
            }
            return signed
        }.value
        return signature.base64URL
    }
}

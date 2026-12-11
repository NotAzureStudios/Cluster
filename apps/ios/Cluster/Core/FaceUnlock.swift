import Foundation
import LocalAuthentication
import Security

/// Face ID in place of the security PIN. A P-256 key lives in the Secure
/// Enclave and only signs after Face ID (it stops working if the enrolled
/// faces change). Turning it on takes the PIN once; after that each action
/// signs a single-use challenge the server binds to that action. One key per
/// server.
enum FaceUnlock {
    enum Failure: LocalizedError {
        case unavailable, notEnrolled, cancelled
        var errorDescription: String? {
            switch self {
            case .unavailable: "\(FaceUnlock.name) isn't set up on this iPhone."
            case .notEnrolled: "Turn on \(FaceUnlock.name) in Me first."
            case .cancelled: "Cancelled."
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

    /// Creates the key and registers it with the server, confirmed by the PIN.
    static func enable(_ api: ClusterAPI, pin: String, deviceName: String) async throws {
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
        struct Enrolled: Decodable { struct Key: Decodable { let id: String }; let key: Key }
        do {
            let enrolled = try await api.call("POST", "/api/me/biometric-keys", ["publicKey": raw.base64EncodedString(), "name": deviceName, "pin": pin], as: Enrolled.self)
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
        let context = LAContext()
        context.localizedReason = reason
        context.localizedFallbackTitle = "Use PIN"
        guard let key = privateKey(api, context: context) else { deleteKey(api); throw Failure.notEnrolled }
        let message = Data(issued.message.utf8)
        // Signing blocks while Face ID is up, so keep it off the main thread.
        let signature: Data = try await Task.detached {
            var error: Unmanaged<CFError>?
            guard let signed = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, message as CFData, &error) as Data? else {
                let failure = error!.takeRetainedValue()
                let code = CFErrorGetCode(failure)
                if code == Int(errSecUserCanceled) || code == LAError.userCancel.rawValue || code == LAError.userFallback.rawValue || code == LAError.appCancel.rawValue { throw Failure.cancelled }
                throw failure as Error
            }
            return signed
        }.value
        let encoded = signature.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return "bk1.\(issued.challenge).\(encoded)"
    }
}

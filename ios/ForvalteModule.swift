import ExpoModulesCore
import StoreKit
import UIKit

/// Thin StoreKit 2 bridge. Store work only: the purchase flow and finish rules live in the TypeScript layer.
struct PurchaseRequest: Record {
  @Field var productId: String = ""
  @Field var appAccountToken: String = ""
}

/// Verified transactions waiting for the server's verdict, keyed by StoreKit transaction id.
private actor Unfinished {
  private var txs: [UInt64: Transaction] = [:]
  func keep(_ t: Transaction) { txs[t.id] = t }
  func take(_ id: UInt64) -> Transaction? { txs.removeValue(forKey: id) }
}

public class ForvalteModule: Module {
  private let unfinished = Unfinished()

  public func definition() -> ModuleDefinition {
    Name("Forvalte")
    Constants(["provider": "apple"])

    AsyncFunction("purchase") { (req: PurchaseRequest) async throws -> [String: Any] in
      guard let token = UUID(uuidString: req.appAccountToken) else { return ["result": "failed", "message": "invalid appAccountToken"] }
      guard let product = try await Product.products(for: [req.productId]).first else {
        return ["result": "failed", "message": "product not found: \(req.productId)"]
      }
      switch try await product.purchase(options: [.appAccountToken(token)]) {
      case .success(let result): return try await self.record(result).merging(["result": "purchased"]) { a, _ in a }
      case .userCancelled: return ["result": "cancelled"]
      case .pending: return ["result": "pending"]
      @unknown default: return ["result": "pending"]
      }
    }

    AsyncFunction("restore") { () async throws -> [[String: Any]] in
      try await AppStore.sync()
      var out: [[String: Any]] = []
      for await result in Transaction.currentEntitlements {
        if let tx = try? await self.record(result) { out.append(tx) }
      }
      return out
    }

    AsyncFunction("finish") { (finishToken: String) async in
      if let id = UInt64(finishToken), let t = await self.unfinished.take(id) { await t.finish() }
    }

    AsyncFunction("manageSubscriptions") { () async throws in
      try await Self.showManageSubscriptions()
    }
  }

  private func record(_ result: VerificationResult<Transaction>) async throws -> [String: Any] {
    guard case .verified(let t) = result else { throw Exception(name: "Unverified", description: "StoreKit could not verify the transaction") }
    await unfinished.keep(t)
    return ["finishToken": String(t.id), "evidence": ["provider": "apple", "signedTransaction": result.jwsRepresentation]]
  }

  @MainActor private static func showManageSubscriptions() async throws {
    guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
    try await AppStore.showManageSubscriptions(in: scene)
  }
}

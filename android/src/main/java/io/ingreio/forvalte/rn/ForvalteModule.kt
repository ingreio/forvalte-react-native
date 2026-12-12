package io.ingreio.forvalte.rn

import android.content.Intent
import android.net.Uri
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingFlowParams.SubscriptionUpdateParams.ReplacementMode
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.android.billingclient.api.acknowledgePurchase
import com.android.billingclient.api.queryProductDetails
import com.android.billingclient.api.queryPurchasesAsync
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class PurchaseRequest : Record {
  @Field val productId: String = ""
  @Field val appAccountToken: String = ""
  @Field val basePlanId: String? = null
  @Field val offerId: String? = null
  @Field val oldPurchaseToken: String? = null
  @Field val replacementMode: String? = null
}

/** Thin Google Play Billing bridge. Store work only: the purchase flow and acknowledge rules live in the TypeScript layer. */
class ForvalteModule : Module() {
  private var waiting: CompletableDeferred<Pair<BillingResult, List<Purchase>?>>? = null
  private val client by lazy {
    BillingClient.newBuilder(appContext.reactContext ?: throw Exceptions.ReactContextLost())
      .setListener { r, p -> waiting?.complete(r to p) }
      .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
      .build()
  }

  override fun definition() = ModuleDefinition {
    Name("Forvalte")
    Constants("provider" to "google")

    AsyncFunction("purchase") Coroutine { req: PurchaseRequest -> purchase(req) }
    AsyncFunction("restore") Coroutine { -> restore() }
    AsyncFunction("finish") Coroutine { token: String ->
      connect()
      client.acknowledgePurchase(AcknowledgePurchaseParams.newBuilder().setPurchaseToken(token).build())
      Unit
    }
    AsyncFunction("manageSubscriptions") {
      val ctx = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val url = "https://play.google.com/store/account/subscriptions?package=${ctx.packageName}"
      ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }

  private suspend fun connect() {
    if (client.isReady) return
    val done = CompletableDeferred<BillingResult>()
    client.startConnection(object : BillingClientStateListener {
      override fun onBillingSetupFinished(r: BillingResult) { done.complete(r) }
      override fun onBillingServiceDisconnected() {}
    })
    val r = done.await()
    check(r.responseCode == BillingResponseCode.OK) { "billing setup failed: ${r.debugMessage}" }
  }

  private suspend fun purchase(req: PurchaseRequest): Map<String, Any?> {
    connect()
    val type = if (req.basePlanId != null) ProductType.SUBS else ProductType.INAPP
    val query = QueryProductDetailsParams.Product.newBuilder().setProductId(req.productId).setProductType(type).build()
    val details = client.queryProductDetails(QueryProductDetailsParams.newBuilder().setProductList(listOf(query)).build())
      .productDetailsList?.firstOrNull() ?: return failed("product not found: ${req.productId}")
    val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details)
    if (req.basePlanId != null) {
      val offer = details.subscriptionOfferDetails?.firstOrNull { it.basePlanId == req.basePlanId && it.offerId == req.offerId }
        ?: return if (req.offerId != null) offerUnavailable("offer ${req.offerId} not available") else failed("base plan not found: ${req.basePlanId}")
      product.setOfferToken(offer.offerToken)
    }
    val params = BillingFlowParams.newBuilder()
      .setProductDetailsParamsList(listOf(product.build()))
      .setObfuscatedAccountId(req.appAccountToken)
    req.oldPurchaseToken?.let { old ->
      params.setSubscriptionUpdateParams(BillingFlowParams.SubscriptionUpdateParams.newBuilder()
        .setOldPurchaseToken(old).setSubscriptionReplacementMode(replacementMode(req.replacementMode)).build())
    }
    val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
    val wait = CompletableDeferred<Pair<BillingResult, List<Purchase>?>>().also { waiting = it }
    try {
      val launch = withContext(Dispatchers.Main) { client.launchBillingFlow(activity, params.build()) }
      if (launch.responseCode != BillingResponseCode.OK) return outcome(launch, null, req.offerId)
      val (r, purchases) = wait.await()
      return outcome(r, purchases, req.offerId)
    } finally { waiting = null }
  }

  private fun outcome(r: BillingResult, purchases: List<Purchase>?, offerId: String?): Map<String, Any?> = when (r.responseCode) {
    BillingResponseCode.OK -> purchases?.firstOrNull()?.let {
      if (it.purchaseState == Purchase.PurchaseState.PENDING) mapOf("result" to "pending") else tx(it) + ("result" to "purchased")
    } ?: failed("no purchase returned")
    BillingResponseCode.USER_CANCELED -> mapOf("result" to "cancelled")
    BillingResponseCode.ITEM_UNAVAILABLE -> if (offerId != null) offerUnavailable(r.debugMessage) else failed(r.debugMessage)
    else -> failed("billing ${r.responseCode}: ${r.debugMessage}")
  }

  private suspend fun restore(): List<Map<String, Any?>> {
    connect()
    return listOf(ProductType.SUBS, ProductType.INAPP)
      .flatMap { client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(it).build()).purchasesList }
      .filter { it.purchaseState == Purchase.PurchaseState.PURCHASED }
      .map(::tx)
  }

  private fun tx(p: Purchase) =
    mapOf("finishToken" to p.purchaseToken, "evidence" to mapOf("provider" to "google", "purchaseToken" to p.purchaseToken))
  private fun failed(message: String) = mapOf("result" to "failed", "message" to message)
  private fun offerUnavailable(message: String) = mapOf("result" to "offer_unavailable", "message" to message)

  private fun replacementMode(name: String?) = when (name) {
    "CHARGE_PRORATED_PRICE" -> ReplacementMode.CHARGE_PRORATED_PRICE
    "DEFERRED" -> ReplacementMode.DEFERRED
    "WITH_TIME_PRORATION" -> ReplacementMode.WITH_TIME_PRORATION
    "WITHOUT_PRORATION" -> ReplacementMode.WITHOUT_PRORATION
    "CHARGE_FULL_PRICE" -> ReplacementMode.CHARGE_FULL_PRICE
    else -> throw IllegalArgumentException("unknown replacementMode: $name")
  }
}

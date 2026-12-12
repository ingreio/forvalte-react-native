/** React Native / Expo facade: purchase context -> native purchase -> server verify -> finish only when the server allows it. */
import { ForvalteClient, ForvalteError, verifyLicense as verify } from "@ingreio/forvalte";
import { defaultNativeModule } from "./native.js";
export * from "./native.js";
export { ForvalteError, LicenseError } from "@ingreio/forvalte";
/** Permanent refusals of a real store purchase: finishing is safe and stops redelivery. */
const FINISH_CODES = new Set(["purchase_owned_by_another_customer", "purchase_unbound", "purchase_not_eligible"]);
const asError = (e) => e instanceof ForvalteError ? e : new ForvalteError(0, "network_error", String(e), "", "retry");
const failed = (e) => e.retryable ? { outcome: "retryable", error: e } : { outcome: "refused", error: e, finished: false };
/** Same evidence, same key: a retried submit replays rather than re-runs, and the proof itself never leaves in a header. */
async function evidenceKey(ev) {
    const proof = ev.provider === "apple" ? ev.signedTransaction : ev.purchaseToken;
    const d = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof)));
    return `${ev.provider}:${Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
let cfg;
const s = () => { if (!cfg)
    throw new Error("call Forvalte.configure first"); return cfg; };
async function settle(tx, submit) {
    const { native } = s();
    const finish = () => native.finish(tx.finishToken).catch(() => undefined);
    try {
        const r = await submit(await evidenceKey(tx.evidence));
        await finish();
        return { outcome: "verified", entitlement: r.entitlement };
    }
    catch (err) {
        const e = asError(err);
        if (FINISH_CODES.has(e.code)) {
            await finish();
            return { outcome: "refused", error: e, finished: true };
        }
        return failed(e);
    }
}
export const Forvalte = {
    configure(c) {
        cfg = {
            client: new ForvalteClient({ baseUrl: c.baseUrl, apiKey: c.apiKey, userToken: c.userToken, fetch: c.fetch }),
            customerId: c.customerId,
            native: c.native ?? defaultNativeModule(),
        };
    },
    offerings() { return s().client.offerings(); },
    entitlement() { const { client, customerId } = s(); return client.entitlement(customerId); },
    /** Registers the configured customer's name and email (omitted keeps, "" clears). Never grants access. */
    identify(req = {}) { const { client, customerId } = s(); return client.identify({ id: customerId, name: req.name, email: req.email }); },
    manageSubscriptions() { return s().native.manageSubscriptions(); },
    async buy(offeringId, quantity) {
        const { client, customerId, native } = s();
        let ctx;
        try {
            ctx = await client.purchaseContext(customerId, { offeringId, provider: native.provider, quantity });
        }
        catch (e) {
            return failed(asError(e));
        }
        const attempt = async (offerId) => {
            try {
                return await native.purchase({
                    productId: ctx.productId, appAccountToken: ctx.appAccountToken, basePlanId: ctx.basePlanId, offerId,
                    oldPurchaseToken: ctx.replacement?.oldPurchaseToken, replacementMode: ctx.replacement?.replacementMode,
                });
            }
            catch (e) {
                return { result: "failed", message: String(e) };
            }
        };
        let r = await attempt(ctx.offerId);
        if (r.result === "offer_unavailable" && ctx.offerId)
            r = await attempt(undefined);
        switch (r.result) {
            case "purchased": {
                const purchaseContextId = ctx.provider === "apple" ? ctx.id : undefined;
                return settle(r, (key) => client.submitPurchase(customerId, { purchaseContextId, evidence: r.evidence }, key));
            }
            case "cancelled": return { outcome: "cancelled" };
            case "pending": return { outcome: "pending" };
            default: return { outcome: "store_error", message: r.message ?? r.result };
        }
    },
    /** Re-submits every purchase the store still holds, then reads the entitlement once. */
    async restore() {
        const { client, customerId, native } = s();
        const results = [];
        for (const tx of await native.restore()) {
            results.push(await settle(tx, (key) => client.submitRestore(customerId, { evidence: tx.evidence }, key)));
        }
        let entitlement;
        try {
            entitlement = await client.entitlement(customerId);
        }
        catch (e) {
            entitlement = asError(e);
        }
        return { results, entitlement };
    },
    /** Offline Ed25519 check of a Forvalte license. Needs WebCrypto Ed25519 (`globalThis.crypto.subtle`). */
    verifyLicense(token, expectedApp, keys, nowUnix) {
        return verify(token, expectedApp, keys, nowUnix);
    },
};

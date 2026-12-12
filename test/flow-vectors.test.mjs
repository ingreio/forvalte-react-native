import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Forvalte, ForvalteError } from "../dist/index.js";

const v = JSON.parse(readFileSync(new URL("../testdata/flow-vectors.json", import.meta.url)));
const ENT = { plan: "hosted", status: "active", capacity: 1, subscriptions: [] };

/** Mock fetch: serves the context, answers submits from `replies` in order, serves the entitlement. */
function server(context, replies) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, method: init.method, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const json = (status, body) => new Response(JSON.stringify(body), { status });
    if (path.endsWith("/purchase-contexts")) return json(200, context);
    if (path.endsWith("/entitlement")) return json(200, ENT);
    const r = replies.shift();
    if (r.status === 0) throw new TypeError("network down");
    if (r.status === 200) return json(200, { state: "verified", entitlement: ENT });
    return json(r.status, { error: { code: r.code, message: r.code, ...(r.nextAction && { nextAction: r.nextAction }) } });
  };
  const submits = () => calls.filter((c) => /\/(purchases|restores)$/.test(c.path));
  return { calls, fetch, submits };
}

function nativeMock(provider, steps = [], restored = []) {
  const n = { provider, purchases: [], finished: [], managed: 0 };
  n.purchase = async (req) => { n.purchases.push(req); return steps.shift(); };
  n.restore = async () => restored;
  n.finish = async (t) => { n.finished.push(t); };
  n.manageSubscriptions = async () => { n.managed++; };
  return n;
}

const configure = (native, fetch) =>
  Forvalte.configure({ baseUrl: "https://f.test", apiKey: "pk_test", userToken: "ut_1", customerId: "cust 1", native, fetch });

for (const c of v.buy_cases) {
  test(`buy vector ${c.name}`, async () => {
    const srv = server(c.context, c.serverSubmit ? [c.serverSubmit] : []);
    const native = nativeMock(c.context.provider, [...c.storeSteps]);
    configure(native, srv.fetch);
    const out = await Forvalte.buy(c.offeringId, c.seats);
    const x = c.expect;

    assert.equal(out.outcome, x.outcome);
    assert.equal(native.purchases.length, x.storePurchaseCalls);
    assert.equal(srv.submits().length, x.submitCalls);
    assert.equal(native.finished.length > 0, x.finishCalled);
    if (x.finishedToken) assert.deepEqual(native.finished, [x.finishedToken]);
    if (x.code) assert.equal(out.error.code, x.code);
    if (out.outcome === "refused") assert.equal(out.finished, x.finishCalled);

    const ctxReq = srv.calls[0];
    assert.equal(ctxReq.path, "/v1/customers/cust%201/purchase-contexts");
    assert.deepEqual(ctxReq.body, { offeringId: c.offeringId, provider: c.context.provider, quantity: c.seats });
    assert.equal(ctxReq.headers.Authorization, "Bearer pk_test");
    assert.equal(ctxReq.headers["X-Forvalte-User-Token"], "ut_1");

    const first = native.purchases[0];
    assert.equal(first.productId, c.context.productId);
    assert.equal(first.appAccountToken, c.context.appAccountToken);
    assert.equal(first.offerId, c.context.offerId);
    if ("secondAttemptOfferIdPresent" in x) {
      assert.equal(native.purchases[1].offerId !== undefined, x.secondAttemptOfferIdPresent);
      assert.equal(native.purchases[1].basePlanId, x.secondAttemptBasePlanId);
    }
    if (x.expectedReplacement) {
      for (const p of native.purchases) {
        assert.equal(p.oldPurchaseToken, x.expectedReplacement.oldPurchaseToken);
        assert.equal(p.replacementMode, x.expectedReplacement.replacementMode);
      }
    }
    if (x.submitCalls) {
      const sub = srv.submits()[0];
      assert.equal(sub.path, "/v1/customers/cust%201/purchases");
      assert.deepEqual(sub.body.evidence, c.storeSteps.at(-1).evidence);
      const sendsId = x.purchaseContextIdSent ?? c.context.provider === "apple";
      assert.equal(sub.body.purchaseContextId, sendsId ? c.context.id : undefined);
      assert.match(sub.headers["Idempotency-Key"], new RegExp(`^${c.context.provider}:[0-9a-f]{64}$`));
    }
  });
}

for (const c of v.restore_drain_cases) {
  test(`restore vector ${c.name}`, async () => {
    const srv = server({}, c.transactions.map((t) => t.serverSubmit));
    const native = nativeMock(c.provider, [], c.transactions.map(({ finishToken, evidence }) => ({ finishToken, evidence })));
    configure(native, srv.fetch);
    const out = await Forvalte.restore();
    assert.deepEqual(native.finished, c.expect.finishedTokens);
    assert.deepEqual(out.results.map((r) => r.outcome), c.expect.outcomes);
    assert.equal(srv.calls.filter((x) => x.path.endsWith("/entitlement")).length, c.expect.entitlementCalls);
    assert.equal(out.entitlement.plan, "hosted");
    assert.ok(srv.submits().every((x) => x.path.endsWith("/restores") && x.body.purchaseContextId === undefined));
  });
}

test("retried submit of the same evidence reuses the idempotency key", async () => {
  const tx = { finishToken: "t", evidence: { provider: "apple", signedTransaction: "jws.same" } };
  const srv = server({}, [{ status: 503, code: "provider_unavailable" }, { status: 200 }]);
  const native = nativeMock("apple", [], [tx]);
  configure(native, srv.fetch);
  assert.equal((await Forvalte.restore()).results[0].outcome, "retryable");
  assert.deepEqual(native.finished, []);
  assert.equal((await Forvalte.restore()).results[0].outcome, "verified");
  const [a, b] = srv.submits().map((x) => x.headers["Idempotency-Key"]);
  assert.equal(a, b);
  assert.ok(!a.includes("jws.same"));
});

test("purchase-context failure never reaches the store", async () => {
  const native = nativeMock("apple");
  configure(native, async () => new Response(JSON.stringify({ error: { code: "other_provider_active", nextAction: "manage" } }), { status: 409 }));
  const out = await Forvalte.buy("hosted_monthly", 1);
  assert.equal(out.outcome, "refused");
  assert.ok(out.error instanceof ForvalteError);
  assert.equal(native.purchases.length, 0);
});

test("native purchase throwing is a store error, nothing submitted or finished", async () => {
  const srv = server({ provider: "apple", id: "c", productId: "p", appAccountToken: "a" }, []);
  const native = nativeMock("apple");
  native.purchase = async () => { throw new Error("product not found"); };
  configure(native, srv.fetch);
  const out = await Forvalte.buy("hosted_monthly");
  assert.equal(out.outcome, "store_error");
  assert.equal(srv.submits().length, 0);
  assert.deepEqual(native.finished, []);
});

test("restore reports an entitlement outage as an error, not inactive access", async () => {
  const native = nativeMock("google", [], []);
  configure(native, async () => new Response("", { status: 503 }));
  const out = await Forvalte.restore();
  assert.ok(out.entitlement instanceof ForvalteError && out.entitlement.retryable);
});

test("manageSubscriptions and entitlement delegate", async () => {
  const srv = server({}, []);
  const native = nativeMock("apple");
  configure(native, srv.fetch);
  await Forvalte.manageSubscriptions();
  assert.equal(native.managed, 1);
  assert.equal((await Forvalte.entitlement()).plan, "hosted");
});

test("configure without a native module fails clearly", () => {
  assert.throws(() => Forvalte.configure({ baseUrl: "https://f.test", apiKey: "k", customerId: "c" }), /native module not found/);
});

# @ingreio/forvalte-react-native

Forvalte billing for React Native / Expo apps: StoreKit 2 on iOS, Google Play
Billing on Android. The app asks for "this offering, this many seats"; the SDK
gets a purchase context from Forvalte, runs the native purchase, submits the
evidence and finishes the store transaction only when the server verified it or
refused it permanently. An outage or network error never finishes: the store
redelivers it and `restore()` submits it again with the same idempotency key.

The flow lives once, in TypeScript (`src/index.ts`). The native modules
(`ios/ForvalteModule.swift`, `android/.../ForvalteModule.kt`) only talk to the
store. HTTP and license verification reuse `@ingreio/forvalte` (`sdk/js`).

## Install from npm

```sh
npm install @ingreio/forvalte-react-native
```

## Use

```ts
import { Forvalte } from "@ingreio/forvalte-react-native";

Forvalte.configure({ baseUrl: "https://api.forvalte.com", apiKey: "pk_live_…", userToken, customerId });

const out = await Forvalte.buy("hosted_monthly", 3);
switch (out.outcome) {
  case "verified": /* out.entitlement */ break;
  case "retryable": /* nothing finished; try Forvalte.restore() later */ break;
  case "refused": /* out.error.code, e.g. other_provider_active -> manageSubscriptions() */ break;
  case "cancelled": case "pending": case "store_error": break;
}
await Forvalte.restore();             // user-initiated: store sync + resubmit, then one entitlement read
await Forvalte.entitlement();
await Forvalte.offerings();
await Forvalte.identify({ name, email }); // at signup/login: registers the customerId; never grants access
await Forvalte.manageSubscriptions();
await Forvalte.verifyLicense(token, "my-app", keys); // offline Ed25519
```

Outcomes and finish rules match `testdata/flow-vectors.json`: finish on `verified`
and on `purchase_owned_by_another_customer`, `purchase_unbound` and
`purchase_not_eligible`; never on 503, network errors, `other_provider_active`
or `invalid_evidence`. On Google an unavailable trial offer is retried once on
the base plan, keeping any replacement (`oldPurchaseToken`, `replacementMode`).

## Requirements

- Expo SDK 50+ (or bare React Native with `expo-modules-core`); iOS 16+, Android minSdk 24.
- `globalThis.crypto` with `subtle` (SHA-256 idempotency keys, Ed25519 licenses)
  and `randomUUID`. Hermes has neither: install a WebCrypto polyfill such as
  `react-native-quick-crypto` before calling `configure`.

## Test

```sh
mise exec -- npm --prefix sdk/react-native ci
mise exec -- npm --prefix sdk/react-native test
```

Tests are offline: a mock native module and mock `fetch` driven through every
case of `testdata/flow-vectors.json`, plus `testdata/license-vectors.json`. They prove the
TypeScript flow, not the native modules: those still need a device build and a
real StoreKit / Play sandbox purchase.

/** The native store bridge (ios/ForvalteModule.swift, android/.../ForvalteModule.kt). Store work only: no billing decisions. */
import type { Evidence } from "@ingreio/forvalte";

export interface StoreTransaction { finishToken: string; evidence: Evidence }

export type StoreResult =
  | { result: "purchased"; finishToken: string; evidence: Evidence }
  | { result: "cancelled" }
  | { result: "pending" }
  /** Google: the offer is missing or the buyer is ineligible; the base plan may still be bought. */
  | { result: "offer_unavailable"; message?: string }
  | { result: "failed"; message?: string };

export interface PurchaseRequest {
  productId: string; appAccountToken: string;
  basePlanId?: string; offerId?: string; oldPurchaseToken?: string; replacementMode?: string;
}

export interface ForvalteNativeModule {
  /** "apple" on iOS, "google" on Android. */
  readonly provider: "apple" | "google";
  purchase(req: PurchaseRequest): Promise<StoreResult>;
  /** User-initiated: sync with the store, then list what it still holds. */
  restore(): Promise<StoreTransaction[]>;
  /** Finish (Apple) or acknowledge (Google). Called only after the server verified or permanently refused. */
  finish(finishToken: string): Promise<void>;
  manageSubscriptions(): Promise<void>;
}

/** The module Expo registered as "Forvalte" (what `requireNativeModule("Forvalte")` returns). */
export function defaultNativeModule(): ForvalteNativeModule {
  const m = (globalThis as any).expo?.modules?.Forvalte;
  if (!m) throw new Error("Forvalte native module not found: rebuild the app with @ingreio/forvalte-react-native installed");
  return m;
}

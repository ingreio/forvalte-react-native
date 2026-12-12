/** React Native / Expo facade: purchase context -> native purchase -> server verify -> finish only when the server allows it. */
import { ForvalteError } from "@ingreio/forvalte";
import type { Entitlement, LicenseClaims, PublicKeyEntry } from "@ingreio/forvalte";
import { type ForvalteNativeModule } from "./native.js";
export * from "./native.js";
export { ForvalteError, LicenseError } from "@ingreio/forvalte";
export type { Entitlement, Evidence, LicenseClaims, Offering, PublicKeyEntry } from "@ingreio/forvalte";
export interface ForvalteConfig {
    baseUrl: string;
    /** The app's publishable key; pair it with the signed-in user's `userToken`. */
    apiKey: string;
    userToken?: string;
    customerId: string;
    /** Defaults to the Expo native module. */
    native?: ForvalteNativeModule;
    fetch?: typeof fetch;
}
export type FlowOutcome = {
    outcome: "verified";
    entitlement: Entitlement;
} | {
    outcome: "cancelled";
} | {
    outcome: "pending";
}
/** `finished`: the store purchase was finished because the refusal is permanent. */
 | {
    outcome: "refused";
    error: ForvalteError;
    finished: boolean;
}
/** Nothing was finished: call `restore()` later. */
 | {
    outcome: "retryable";
    error: ForvalteError;
} | {
    outcome: "store_error";
    message: string;
};
export interface RestoreOutcome {
    results: FlowOutcome[];
    entitlement: Entitlement | ForvalteError;
}
export declare const Forvalte: {
    configure(c: ForvalteConfig): void;
    offerings(): Promise<{
        offerings: import("@ingreio/forvalte").Offering[];
    }>;
    entitlement(): Promise<Entitlement>;
    /** Registers the configured customer's name and email (omitted keeps, "" clears). Never grants access. */
    identify(req?: {
        name?: string;
        email?: string;
    }): Promise<{
        id: string;
    }>;
    manageSubscriptions(): Promise<void>;
    buy(offeringId: string, quantity?: number): Promise<FlowOutcome>;
    /** Re-submits every purchase the store still holds, then reads the entitlement once. */
    restore(): Promise<RestoreOutcome>;
    /** Offline Ed25519 check of a Forvalte license. Needs WebCrypto Ed25519 (`globalThis.crypto.subtle`). */
    verifyLicense(token: string, expectedApp: string, keys: PublicKeyEntry[], nowUnix?: number): Promise<LicenseClaims>;
};

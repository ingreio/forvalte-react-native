/** The module Expo registered as "Forvalte" (what `requireNativeModule("Forvalte")` returns). */
export function defaultNativeModule() {
    const m = globalThis.expo?.modules?.Forvalte;
    if (!m)
        throw new Error("Forvalte native module not found: rebuild the app with @ingreio/forvalte-react-native installed");
    return m;
}

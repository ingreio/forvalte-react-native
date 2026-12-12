import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Forvalte, LicenseError } from "../dist/index.js";

const v = JSON.parse(readFileSync(new URL("../testdata/license-vectors.json", import.meta.url)));
const keys = [{ keyId: v.keyId, publicKey: v.publicKey }];

for (const c of v.cases) {
  test(`license vector ${c.name}`, async () => {
    const p = Forvalte.verifyLicense(c.license, "vector-app", keys, v.verificationTime);
    if (c.valid) assert.equal((await p).app, "vector-app");
    else await assert.rejects(p, LicenseError);
  });
}
test("license vector reasons", async () => {
  const by = Object.fromEntries(v.cases.map((c) => [c.name, c.license]));
  const reason = (r) => (e) => e instanceof LicenseError && e.reason === r;
  await assert.rejects(Forvalte.verifyLicense(by.tampered, "vector-app", keys, v.verificationTime), reason("invalid_signature"));
  await assert.rejects(Forvalte.verifyLicense(by.expired, "vector-app", keys, v.verificationTime), reason("expired"));
  await assert.rejects(Forvalte.verifyLicense(by.subscription, "other-app", keys, v.verificationTime), reason("app_mismatch"));
});

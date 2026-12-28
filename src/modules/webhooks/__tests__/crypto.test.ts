import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  maskWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../server/crypto";

describe("webhook crypto", () => {
  it("generates high-entropy whsec_ secrets and masks them safely", () => {
    const a = generateWebhookSecret();
    const b = generateWebhookSecret();

    assert.ok(a.secret.startsWith("whsec_"));
    assert.ok(b.secret.startsWith("whsec_"));
    assert.notEqual(a.secret, b.secret);
    assert.ok(a.secretPrefix.startsWith("whsec_"));
    assert.ok(a.secretPrefix.includes("..."));
    assert.ok(!a.secretPrefix.includes(a.secret.slice(12, 24)));
    assert.equal(maskWebhookSecret("short"), "whsec_****");
  });

  it("encrypts and decrypts secrets with AES-256-GCM and rejects tampering", () => {
    const key = "test-encryption-key-material";
    const { secret } = generateWebhookSecret();
    const encrypted1 = encryptWebhookSecret(secret, key);
    const encrypted2 = encryptWebhookSecret(secret, key);

    assert.ok(encrypted1.startsWith("enc:v1:"));
    assert.notEqual(encrypted1, encrypted2);
    assert.equal(decryptWebhookSecret(encrypted1, key), secret);
    assert.equal(decryptWebhookSecret(encrypted2, key), secret);

    assert.throws(() => decryptWebhookSecret(encrypted1, "wrong-key"));
    const tampered = `${encrypted1.slice(0, -2)}AA`;
    assert.throws(() => decryptWebhookSecret(tampered, key));
  });

  it("signs payloads with HMAC-SHA256 and verifies with constant-time checks", () => {
    const secret = "whsec_primary_secret_123456";
    const rotatedSecret = "whsec_rotated_secret_789012";
    const body = JSON.stringify({ id: "evt_1", type: "meeting.completed" });
    const ts = 1_760_000_000;

    const signed = signWebhookPayload(body, secret, ts);
    assert.equal(signed.timestamp, ts);
    assert.ok(signed.signatureHeader.startsWith(`t=${ts},v1=`));

    assert.deepEqual(
      verifyWebhookSignature(body, signed.signatureHeader, secret, {
        nowSeconds: ts + 30,
      }),
      { valid: true, timestamp: ts }
    );

    // Wrong or rotated secret must fail
    const wrongSecretCheck = verifyWebhookSignature(
      body,
      signed.signatureHeader,
      rotatedSecret,
      { nowSeconds: ts + 30 }
    );
    assert.equal(wrongSecretCheck.valid, false);

    // Tampered payload must fail
    const tamperedBodyCheck = verifyWebhookSignature(
      body.replace("meeting.completed", "meeting.deleted"),
      signed.signatureHeader,
      secret,
      { nowSeconds: ts + 30 }
    );
    assert.equal(tamperedBodyCheck.valid, false);

    // Replay outside tolerance window must fail
    const expiredCheck = verifyWebhookSignature(
      body,
      signed.signatureHeader,
      secret,
      { nowSeconds: ts + 600, toleranceSeconds: 300 }
    );
    assert.equal(expiredCheck.valid, false);

    // Malformed headers must fail
    assert.equal(
      verifyWebhookSignature(body, "invalid-header", secret).valid,
      false
    );
  });
});

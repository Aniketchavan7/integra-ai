import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  dispatchSsrfSafeWebhookRequest,
  isBlockedHostname,
  isBlockedIpAddress,
  SSRFError,
  validateWebhookEndpointUrl,
  type ResolvedAddress,
} from "../server/ssrf";

describe("webhook SSRF protections", () => {
  it("enforces HTTPS and rejects credentials or local hostnames", async () => {
    const blockedUrls = [
      "http://example.com/hook",
      "ftp://example.com/hook",
      "file:///etc/passwd",
      "https://user:pass@example.com/hook",
      "https://localhost/hook",
      "https://api.localhost/hook",
      "https://printer.local/hook",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://service.internal/hook",
      "https://host.docker.internal/hook",
      "not-a-url",
    ];

    for (const bad of blockedUrls) {
      await assert.rejects(
        validateWebhookEndpointUrl(bad, {
          lookup: async () => [{ address: "93.184.216.34", family: 4 }],
        }),
        SSRFError
      );
    }

    assert.equal(isBlockedHostname("localhost."), true);
    assert.equal(isBlockedHostname("hooks.partner.example"), false);
  });

  it("blocks private, loopback, link-local, CGNAT, and reserved IPv4/IPv6 addresses", () => {
    const blockedIps = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.1",
      "64:ff9b::10.0.0.1",
      "2001:db8::1",
    ];

    for (const ip of blockedIps) {
      assert.equal(isBlockedIpAddress(ip), true, `Expected ${ip} to be blocked`);
    }

    const publicIps = [
      "93.184.216.34",
      "1.1.1.1",
      "8.8.8.8",
      "172.32.0.1",
      "192.169.0.1",
      "2606:2800:220:1:248:1893:25c8:1946",
    ];

    for (const ip of publicIps) {
      assert.equal(isBlockedIpAddress(ip), false, `Expected ${ip} to be allowed`);
    }
  });

  it("rejects DNS results that include any private IP", async () => {
    await assert.rejects(
      validateWebhookEndpointUrl("https://rebind.example.com/webhook", {
        lookup: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ],
      }),
      SSRFError
    );

    await assert.rejects(
      validateWebhookEndpointUrl("https://empty.example.com/webhook", {
        lookup: async () => [],
      }),
      SSRFError
    );
  });

  it("pins the validated public IP for allowlist-independent dispatch", async () => {
    let observedPinnedIp: ResolvedAddress | null = null;
    let observedHostname: string | null = null;

    const result = await dispatchSsrfSafeWebhookRequest(
      {
        url: "https://webhooks.arbitrary-customer.example/events",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true }),
      },
      {
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
        transport: async (req) => {
          observedPinnedIp = req.pinnedAddress;
          observedHostname = req.url.hostname;
          return { statusCode: 202, bodyPreview: "accepted", durationMs: 12 };
        },
      }
    );

    assert.deepEqual(observedPinnedIp, { address: "93.184.216.34", family: 4 });
    assert.equal(observedHostname, "webhooks.arbitrary-customer.example");
    assert.equal(result.statusCode, 202);
  });
});

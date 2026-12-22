import assert from "node:assert/strict";
import test from "node:test";

import { clientIpFrom } from "../../lib/api/origin";

function headers(values: Record<string, string>): Headers {
  return new Headers(values);
}

test("compressed IPv6 addresses are accepted and canonicalized", () => {
  assert.equal(clientIpFrom(headers({ "x-real-ip": "2001:0DB8:0000:0000:0000:0000:0000:0001" })), "2001:db8::1");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "2001:db8:0:0:1:0:0:1" })), "2001:db8::1:0:0:1");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "2001:db8:0:1:0:0:0:1" })), "2001:db8:0:1::1");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "::" })), "::");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "::1" })), "::1");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "FE80::1" })), "fe80::1");
});

test("IPv4-mapped IPv6 addresses are accepted and canonicalized", () => {
  assert.equal(clientIpFrom(headers({ "x-real-ip": "::ffff:192.0.2.1" })), "::ffff:c000:201");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "::FFFF:192.0.2.1" })), "::ffff:c000:201");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "0:0:0:0:0:ffff:192.0.2.1" })), "::ffff:c000:201");
});

test("equivalent IPv6 spellings produce the same rate-limit key", () => {
  const expanded = clientIpFrom(headers({ "x-forwarded-for": "2001:0db8:0000:0000:0000:0000:0000:00ff" }));
  const compressed = clientIpFrom(headers({ "x-forwarded-for": "2001:db8::ff" }));
  assert.equal(expanded, "2001:db8::ff");
  assert.equal(compressed, expanded);
});

test("malformed IPv6 addresses are rejected and fall through to the next source", () => {
  for (const bad of [
    ":",
    ":::::",
    "::1:",
    "1::2::3",
    "1:2:3:4:5:6:7:8:9",
    "1:2:3:4:5:6:7",
    "12345::1",
    "2001:db8:::1",
    "::ffff:999.0.0.1",
    "::ffff:192.0.2",
    "2001:db8::1%eth0",
  ]) {
    assert.equal(
      clientIpFrom(headers({ "x-vercel-forwarded-for": bad, "x-real-ip": "203.0.113.7" })),
      "203.0.113.7",
      `expected ${JSON.stringify(bad)} to be rejected`,
    );
  }
});

test("IPv4 and whitespace/header precedence behavior is preserved", () => {
  assert.equal(clientIpFrom(headers({ "x-real-ip": " 203.0.113.7 " })), "203.0.113.7");
  assert.equal(clientIpFrom(headers({ "x-real-ip": "256.0.0.1" })), undefined);
  assert.equal(
    clientIpFrom(headers({ "x-vercel-forwarded-for": "garbage", "x-forwarded-for": "198.51.100.4, 10.0.0.1" })),
    "198.51.100.4",
  );
  assert.equal(clientIpFrom(headers({ "x-real-ip": "a".repeat(46) })), undefined);
  assert.equal(clientIpFrom(headers({})), undefined);
});

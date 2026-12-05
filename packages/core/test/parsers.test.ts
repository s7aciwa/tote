import { describe, expect, it } from "vitest";
import { isPublicIpAddress } from "../src/ip.js";
import {
  parseBuyerIp,
  parseCountryCode,
  parseProductId,
  parseShopDomain,
  parseVariantId,
} from "../src/parsers.js";
import { field, thrown } from "./helpers.js";

describe("parseShopDomain", () => {
  it.each(["example.myshopify.com", "example-running.myshopify.com", "shop.example.co.uk"])(
    "accepts %s",
    (input) => {
      expect(parseShopDomain(input)).toBe(input);
    },
  );

  it.each([
    "https://example.myshopify.com",
    "example.myshopify.com/path",
    "example.myshopify.com:443",
    "user@example.myshopify.com",
    "Example.myshopify.com",
    "example.myshopify.com.",
    "localhost",
    "127.0.0.1",
    "10.0.0.1",
    "[::1]",
    "-bad.example.com",
    "",
    42,
  ])("refuses %s", (input) => {
    expect(() => parseShopDomain(input)).toThrow(
      expect.objectContaining({ code: "invalid_input" }),
    );
  });
});

describe("IP address classes (buyer IP and DNS refusal)", () => {
  it.each([
    "8.8.8.8",
    "81.2.69.142",
    "192.0.1.1",
    "198.17.255.1",
    "198.20.0.1",
    "203.0.114.1",
    "2001:4860:4860::8888",
    "2606:4700::1111",
    "2001:1::1",
    "2001:db9::1",
    "64:ff9b:2::1",
  ])("%s is public", (address) => {
    expect(isPublicIpAddress(address)).toBe(true);
  });

  it.each([
    ["0.0.0.0", "unspecified"],
    ["127.0.0.1", "loopback"],
    ["127.1.2.3", "loopback"],
    ["10.1.2.3", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.168.1.1", "private"],
    ["169.254.169.254", "link-local (cloud metadata)"],
    ["100.64.0.1", "shared CGNAT"],
    ["224.0.0.1", "multicast"],
    ["255.255.255.255", "broadcast"],
    ["::", "IPv6 unspecified"],
    ["::1", "IPv6 loopback"],
    ["fe80::1", "IPv6 link-local"],
    ["fc00::1", "IPv6 unique local"],
    ["fd12:3456::1", "IPv6 unique local"],
    ["ff02::1", "IPv6 multicast"],
    ["::ffff:127.0.0.1", "IPv4-mapped loopback"],
    ["::ffff:7f00:1", "IPv4-mapped loopback, hex form"],
    ["::ffff:10.0.0.1", "IPv4-mapped private"],
    ["::ffff:169.254.169.254", "IPv4-mapped link-local"],
    ["::ffff:0.0.0.0", "IPv4-mapped unspecified"],
    ["0:0:0:0:0:ffff:192.168.0.1", "IPv4-mapped private, long form"],
    ["::127.0.0.1", "IPv4-compatible loopback"],
    ["64:ff9b::10.0.0.1", "NAT64 private"],
    ["192.0.0.9", "IETF protocol assignments 192.0.0.0/24"],
    ["192.0.2.1", "documentation TEST-NET-1"],
    ["198.18.0.1", "benchmarking 198.18.0.0/15"],
    ["198.19.255.254", "benchmarking 198.18.0.0/15"],
    ["198.51.100.7", "documentation TEST-NET-2"],
    ["203.0.113.7", "documentation TEST-NET-3"],
    ["2002:c0a8:0101::", "6to4 carrying 192.168.1.1"],
    ["2002:0808:0808::1", "6to4, deprecated"],
    ["2001:0:4136:e378:8000:63bf:3fff:fdd2", "Teredo"],
    ["64:ff9b:1::a00:1", "NAT64 local-use"],
    ["2001:2::1", "IPv6 benchmarking"],
    ["2001:db8::1", "IPv6 documentation"],
    ["fe80::1%eth0", "zone id"],
    ["not an ip", "not an address"],
  ])("%s is refused (%s)", (address) => {
    expect(isPublicIpAddress(address)).toBe(false);
  });

  it("parseBuyerIp accepts public and refuses non-public addresses", () => {
    expect(parseBuyerIp("81.2.69.142")).toBe("81.2.69.142");
    const error = thrown(() => parseBuyerIp("192.168.1.10"));
    expect(error).toMatchObject({ code: "invalid_input" });
    expect(field(error, "hint")).toContain("TOTE_BUYER_IP");
    expect(() => parseBuyerIp("::ffff:127.0.0.1")).toThrow();
  });
});

describe("id and country parsers", () => {
  it("accepts documented id shapes", () => {
    expect(parseProductId("gid://shopify/p/7f3a2b8c1d9e")).toBe("gid://shopify/p/7f3a2b8c1d9e");
    expect(parseProductId("gid://shopify/Product/123")).toBe("gid://shopify/Product/123");
    expect(parseVariantId("gid://shopify/ProductVariant/12345678")).toBe(
      "gid://shopify/ProductVariant/12345678",
    );
    expect(parseCountryCode("PL")).toBe("PL");
  });

  it.each([
    "gid://catalog/ExternalVariant/8c41d2b0",
    "https://example-running.myshopify.com/products/trail-runner-pro",
    "gid://shopify/ProductVariant/1?x=1",
  ])("refuses %s as a variant id", (input) => {
    expect(() => parseVariantId(input)).toThrow();
  });

  it("refuses lowercase and long country codes", () => {
    expect(() => parseCountryCode("pl")).toThrow();
    expect(() => parseCountryCode("POL")).toThrow();
  });
});

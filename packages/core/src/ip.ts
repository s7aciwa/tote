import { isIP } from "node:net";

/** Parses strict dotted-decimal IPv4 into 4 bytes. */
function parseIpv4(input: string): number[] | undefined {
  const parts = input.split(".");
  if (parts.length !== 4) return undefined;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return undefined;
    const value = Number(part);
    if (value > 255) return undefined;
    bytes.push(value);
  }
  return bytes;
}

/** Parses IPv6 (with "::" and an embedded IPv4 tail) into 16 bytes. Zone ids are refused. */
function parseIpv6(input: string): number[] | undefined {
  if (input.includes("%")) return undefined;
  let text = input.toLowerCase();
  let tail: number[] | undefined;
  const lastColon = text.lastIndexOf(":");
  if (lastColon >= 0 && text.slice(lastColon + 1).includes(".")) {
    tail = parseIpv4(text.slice(lastColon + 1));
    if (tail === undefined) return undefined;
    text = `${text.slice(0, lastColon + 1)}0:0`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const groupsOf = (part: string): string[] => (part === "" ? [] : part.split(":"));
  const head = groupsOf(halves[0] ?? "");
  const rest = halves.length === 2 ? groupsOf(halves[1] ?? "") : [];
  const all = [...head, ...rest];
  if (!all.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return undefined;
  if (halves.length === 1 && all.length !== 8) return undefined;
  if (halves.length === 2 && all.length > 7) return undefined;
  const groups =
    halves.length === 2 ? [...head, ...Array<string>(8 - all.length).fill("0"), ...rest] : all;
  const bytes: number[] = [];
  for (const group of groups) {
    const value = parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  if (tail !== undefined) bytes.splice(12, 4, ...tail);
  return bytes;
}

function isPublicIpv4(bytes: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0] = bytes;
  if (a === 0) return false; // unspecified and "this network", 0.0.0.0/8
  if (a === 10) return false; // private
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 100 && b >= 64 && b <= 127) return false; // shared address space (CGNAT)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF 192.0.0.0/24, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

function isPublicIpv6(bytes: readonly number[]): boolean {
  const first12Zero = bytes.slice(0, 12).every((byte) => byte === 0);
  const isMapped =
    bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  const isNat64 =
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((byte) => byte === 0);
  // IPv4-compatible (covers :: and ::1), IPv4-mapped and NAT64 forms carry an IPv4 address.
  if (first12Zero || isMapped || isNat64) return isPublicIpv4(bytes.slice(12));
  const [b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0] = bytes;
  // NAT64 local-use 64:ff9b:1::/48: the network chooses the mapping, so it can reach anything.
  if (b0 === 0 && b1 === 0x64 && b2 === 0xff && b3 === 0x9b && b4 === 0 && b5 === 1) return false;
  if (b0 === 0x20 && b1 === 0x02) return false; // 6to4 2002::/16 (deprecated, RFC 7526)
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0 && b3 === 0) return false; // Teredo 2001::/32
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0 && b3 === 0x02 && b4 === 0 && b5 === 0) {
    return false; // benchmarking 2001:2::/48
  }
  if (b0 === 0x20 && b1 === 0x01 && b2 === 0x0d && b3 === 0xb8) return false; // doc 2001:db8::/32
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return false; // link-local fe80::/10
  if (b0 === 0xfe && (b1 & 0xc0) === 0xc0) return false; // site-local fec0::/10 (deprecated)
  if ((b0 & 0xfe) === 0xfc) return false; // unique local fc00::/7 (private)
  if (b0 === 0xff) return false; // multicast
  return true;
}

/**
 * True when the string is an IPv4 or IPv6 address that is not loopback, private,
 * link-local, unspecified, multicast, reserved, documentation or benchmarking, and not a
 * 6to4, Teredo or NAT64 local-use address whose relay could reach an internal host.
 * IPv4-mapped, IPv4-compatible and NAT64 (64:ff9b::/96) IPv6 forms are judged by the IPv4
 * address they carry.
 */
export function isPublicIpAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const bytes = parseIpv4(address);
    return bytes !== undefined && isPublicIpv4(bytes);
  }
  if (version === 6) {
    const bytes = parseIpv6(address);
    return bytes !== undefined && isPublicIpv6(bytes);
  }
  return false;
}

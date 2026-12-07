import { networkInterfaces } from 'node:os'

/** IPv4 addresses a LAN client can use to reach this daemon; loopback is excluded. */
export function listLanIpv4Addresses(): string[] {
  const addresses = new Set<string>()
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue
      }
      addresses.add(entry.address)
    }
  }
  return [...addresses].sort()
}

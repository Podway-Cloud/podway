#!/bin/sh
# Fly-side WireGuard config filter (multi-box-us D5): PODWAY_WG_CONF on stdin → the config wg0 uses on stdout.
# Shipped in BOTH the gateway and web images; wg-up.sh pipes the secret through it.
#
# One [Peer] (one box): printed unchanged. With a second box peer, box 1's peer may still carry the one-box
# shape that claims the whole tunnel net (AllowedIPs = 10.77.0.0/24, …). WireGuard routes longest-prefix, so
# box 2's 10.77.0.11/32 would still win — but any other 10.77.0.x (a third box, a typo) would silently go to
# box 1. So in a multi-peer config `10.77.0.0/24` is narrowed to box 1's own address, `10.77.0.1/32`.
# The same CIDR on two peers is the real hazard (WireGuard silently gives it to the LAST peer): warned on stderr.
exec awk '
  { line[NR] = $0 }
  /^[ \t]*\[Peer\]/ { peers++ }
  END {
    p = 0
    for (i = 1; i <= NR; i++) {
      l = line[i]
      if (l ~ /^[ \t]*\[Peer\]/) p++
      if (peers > 1 && l ~ /^[ \t]*AllowedIPs[ \t]*=/) {
        v = l; sub(/^[^=]*=[ \t]*/, "", v)
        n = split(v, ips, ",")
        out = ""
        for (j = 1; j <= n; j++) {
          ip = ips[j]; gsub(/[ \t]/, "", ip)
          if (ip == "10.77.0.0/24") { ip = "10.77.0.1/32"; print "[wg-narrow] peer " p ": 10.77.0.0/24 narrowed to 10.77.0.1/32" > "/dev/stderr" }
          if ((ip in owner) && owner[ip] != p) print "[wg-narrow] WARNING: " ip " is on peers " owner[ip] " and " p " — WireGuard gives it to the last one" > "/dev/stderr"
          owner[ip] = p
          out = out (out == "" ? "" : ", ") ip
        }
        l = "AllowedIPs = " out
      }
      print l
    }
  }'

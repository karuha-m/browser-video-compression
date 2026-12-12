#!/usr/bin/env bash
# The cases published in the README, in the order they were run. Each case opens a fresh Chrome profile.
# args: mode(original|compress) inject(none|fail|stall) uplink_mbps cut_once(0|1) [label]
set -u
cd "$(dirname "$0")"
for c in "original none 10 1" "compress none 10 1" "original none 10 0" "compress none 10 0" \
         "original none 3 1" "compress none 3 1" "compress fail 10 0" "compress stall 10 0"; do
  node run.mjs $c > /dev/null || echo "case failed: $c" >&2
done

#!/bin/bash
# Test rapid output — stress test for the proxy's batching
# Uses deterministic content (no timestamps) so A/B comparison works
for i in $(seq 1 50); do
  printf "Line %03d: rapid output test with some padding text to fill the line fully\n" "$i"
done
echo "=== DONE ==="

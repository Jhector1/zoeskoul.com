# Source this helper from local/CI disposable fixtures only. No database access.
# The explicit directory or discovered binaries must all match the canonical major.
zoe_postgres_local_toolchain() {
  local policy
  policy="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/postgres-policy.py"
  ZOE_POSTGRES_BIN=$(python3 -B "$policy" discover) || {
    echo 'POSTGRES_TARGET=BLOCKED' >&2; return 2;
  }
  ZOE_POSTGRES_MAJOR=$(python3 -B "$policy" target-major) || return 2
  ZOE_POSTGRES_ACTIVE_PLATFORM_MAJOR=$(python3 -B "$policy" active-platform-major) || return 2
  export ZOE_POSTGRES_BIN ZOE_POSTGRES_MAJOR ZOE_POSTGRES_ACTIVE_PLATFORM_MAJOR
  export PATH="$ZOE_POSTGRES_BIN:$PATH"
}

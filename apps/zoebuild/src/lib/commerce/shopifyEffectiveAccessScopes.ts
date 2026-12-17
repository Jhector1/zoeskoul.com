/** Shopify write grants include the matching read permission. Expand only
 * documented pairs used by this connector; never infer write from read or
 * infer permissions from an unknown provider scope. This is effective access,
 * not a claim that the provider returned each handle literally. */
const IMPLIED_READS = [
  ["unauthenticated_write_checkouts", "unauthenticated_read_checkouts"],
  ["write_products", "read_products"],
  ["write_files", "read_files"],
  ["write_metaobjects", "read_metaobjects"],
  ["write_metaobject_definitions", "read_metaobject_definitions"],
] as const;

export function shopifyEffectiveAccessScopes(granted: readonly unknown[]): string[] {
  const effective = new Set(granted.filter((scope): scope is string => typeof scope === "string"));
  for (const [write, read] of IMPLIED_READS) {
    if (effective.has(write)) effective.add(read);
  }
  return [...effective];
}

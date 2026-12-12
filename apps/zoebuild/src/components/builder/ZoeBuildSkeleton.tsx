import styles from "./ZoeBuildSkeleton.module.css";

/** Decorative loading shape only. The owning view announces actual state. */
export function ZoeBuildSkeleton({ variant = "lines" }: Readonly<{ variant?: "lines" | "thumbnail" }>) {
  return <div aria-hidden="true" className={variant === "thumbnail" ? styles.thumbnail : styles.lines}>
    <span /><span /><span />
  </div>;
}

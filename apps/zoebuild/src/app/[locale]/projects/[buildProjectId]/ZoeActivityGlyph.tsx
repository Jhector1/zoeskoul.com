import type { ZoeActivityIconName } from "./zoeActivityIcon";
import styles from "./ZoeActivityText.module.css";

// Static, dependency-free SVGs follow the existing ProjectTopbarIcons convention.
// Decorative only: the adjacent activity label is the accessible source of truth.
const paths = {
  commentary: "M4 5h16v11H9l-5 4V5Z M8 9h8 M8 12h5",
  inspect: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z M15 15l5 5",
  files: "M3 6h7l2 2h9v12H3Z M3 6V4h8",
  code: "M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 4l-4 16",
  revise: "M4 9a8 8 0 1 1 1 8 M4 3v6h6",
  image: "M3 4h18v16H3Z M3 16l6-6 5 5 3-3 4 4 M16 8h.01",
  package: "M3 7l9-4 9 4v10l-9 4-9-4V7Z M3 7l9 4 9-4 M12 11v10 M7.5 5l9 4",
  terminal: "M3 4h18v16H3Z M7 8l4 4-4 4 M13 16h4",
  browser: "M3 4h18v13H3Z M8 21h8 M12 17v4",
  verify: "M6 3h12v18H6Z M9 8h6 M9 12h6 M9 16h4",
  cleanup: "M5 7h14 M9 7V4h6v3 M7 7l1 13h8l1-13 M10 10v7 M14 10v7",
  success: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M8 12l3 3 5-6",
  warning: "M12 3 2.5 20h19L12 3Z M12 9v5 M12 17h.01",
  prepare: "M5 6h14 M5 12h14 M5 18h14 M8 4v4 M15 10v4 M10 16v4",
  pointer: "M4 3l15 10-7 1-3 7L4 3Z",
  keyboard: "M3 6h18v12H3Z M6 10h.01 M9 10h.01 M12 10h.01 M15 10h.01 M18 10h.01 M6 14h2 M10 14h4 M16 14h2",
  database: "M4 6c0-4 16-4 16 0s-16 4-16 0Z M4 6v6c0 4 16 4 16 0V6 M4 12v6c0 4 16 4 16 0v-6",
} satisfies Record<ZoeActivityIconName, string>;

export default function ZoeActivityIcon({ name }: Readonly<{ name: ZoeActivityIconName }>) {
  return <svg className={styles.activityIcon} data-activity-icon={name} aria-hidden="true" focusable="false"
    width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

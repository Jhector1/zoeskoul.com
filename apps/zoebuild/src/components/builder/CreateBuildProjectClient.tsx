import Link from "next/link";

/** Navigation only. Creation belongs to the shared homepage composer. */
export default function CreateBuildProjectClient() {
  return <Link href="/" className="zb-create-project-trigger">
    <span aria-hidden="true" className="zb-create-project-plus">+</span>
    New project
  </Link>;
}

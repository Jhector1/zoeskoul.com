import LocalizedPage from "../[locale]/authenticate/page";
export const dynamic = "force-dynamic";
export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <LocalizedPage params={Promise.resolve({ locale: "en" })} searchParams={searchParams} />;
}

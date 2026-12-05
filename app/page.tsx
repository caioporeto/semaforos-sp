import Dashboard from "@/components/Dashboard";
import { getDashboardData, parseScope } from "@/lib/dashboard";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const data = await getDashboardData(parseScope(sp.scope ?? null));
  return <Dashboard initial={data} showSuggestions={"sugestoes" in sp} />;
}

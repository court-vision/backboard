import { Board } from "@/components/board";
import { requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

type Query = Promise<Record<string, string | string[] | undefined>>;

export default async function Home({ searchParams }: { searchParams: Query }) {
  const user = await requireUser();
  const query = await searchParams;
  return <Board user={user.login} onlyMine={query.on === "you"} />;
}

import { Board } from "@/components/board";
import { requireUser } from "@/lib/auth";
import { viewFrom } from "@/lib/view";

export const dynamic = "force-dynamic";

type Query = Promise<Record<string, string | string[] | undefined>>;

export default async function Home({ searchParams }: { searchParams: Query }) {
  const user = await requireUser();
  const query = await searchParams;
  return <Board user={user.login} view={viewFrom((name) => query[name])} tickedOn={typeof query.ticked === "string" ? query.ticked : undefined} />;
}

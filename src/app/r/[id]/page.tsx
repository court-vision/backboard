import { Board } from "@/components/board";
import { requireUser } from "@/lib/auth";
import { versionFrom, viewFrom } from "@/lib/view";

export const dynamic = "force-dynamic";

type Query = Promise<Record<string, string | string[] | undefined>>;

export default async function RowPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const user = await requireUser();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const chainProblem = typeof query.chain === "string" ? query.chain : undefined;
  return <Board user={user.login} selected={id} view={viewFrom((name) => query[name])} version={versionFrom(query.v)} chainProblem={chainProblem} rowChanged={query.row === "changed"} />;
}

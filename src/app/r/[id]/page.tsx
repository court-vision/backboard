import { Board } from "@/components/board";
import { requireUser } from "@/lib/auth";
import { viewFrom } from "@/lib/view";

export const dynamic = "force-dynamic";

type Query = Promise<Record<string, string | string[] | undefined>>;

export default async function RowPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const user = await requireUser();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const version = typeof query.v === "string" && /^\d{1,9}$/.test(query.v) ? Number(query.v) : undefined;
  const chainProblem = typeof query.chain === "string" ? query.chain : undefined;
  const tickedOn = typeof query.ticked === "string" ? query.ticked : undefined;
  return <Board user={user.login} selected={id} view={viewFrom((name) => query[name])} version={version} chainProblem={chainProblem} rowChanged={query.row === "changed"} tickedOn={tickedOn} />;
}

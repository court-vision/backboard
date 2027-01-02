import { Board } from "@/components/board";
import { requireUser } from "@/lib/auth";
import { versionFrom, viewFrom } from "@/lib/view";

export const dynamic = "force-dynamic";

type Query = Promise<Record<string, string | string[] | undefined>>;

/** A design doc, open beside the list. */
export default async function DocPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const user = await requireUser();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  return <Board user={user.login} openDoc={id} view={viewFrom((name) => query[name])} version={versionFrom(query.v)} />;
}

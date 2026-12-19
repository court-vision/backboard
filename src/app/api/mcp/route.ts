import { createConnector } from "@/lib/connector";
import { getDb } from "@/lib/db";

// The connector Claude talks to. Add it in Claude as a custom connector with
// this route's URL and the header `Authorization: Bearer <BACKBOARD_CONNECTOR_TOKEN>`.
const connector = createConnector(getDb);

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export { connector as GET, connector as POST, connector as DELETE };

import { getDb } from "@/lib/db";
import { health } from "@/lib/health";

// The host's health check, with no sign-in: 200 once the app can serve, 503 until then. Set it as
// the service's health check path so a new deployment only takes over once it answers.

export const dynamic = "force-dynamic";

export function GET() {
  return health(getDb);
}

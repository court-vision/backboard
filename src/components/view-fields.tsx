import type { View } from "@/lib/view";

/** The view as fields of a form, so the page a button leads back to has the list as it was. */
export function ViewFields({ view }: { view: View }) {
  return (
    <>
      {view.onlyMine && <input type="hidden" name="on" value="you" />}
      {view.q && <input type="hidden" name="q" value={view.q} />}
    </>
  );
}

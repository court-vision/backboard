import { ImageResponse } from "next/og";

import { ICON_GROUND, SMALL_MARK_PX, markSvg } from "@/lib/mark";

/**
 * Backboard's icon: the Rows mark (lib/mark.ts) on charcoal, as Court Vision's icon sits its scoreboard. `mark`
 * is the mark's size as a share of the icon; `rounded` rounds the corners for places that show the icon as drawn
 * (a tab), and is off for iPhone's Home Screen, which cuts its own.
 */
export function appIcon({ size, rounded, mark }: { size: number; rounded: boolean; mark: number }) {
  const px = Math.round(size * mark);
  const src = `data:image/svg+xml;base64,${Buffer.from(markSvg(px < SMALL_MARK_PX)).toString("base64")}`;
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: ICON_GROUND,
          borderRadius: rounded ? Math.round((size * 14) / 64) : 0,
        }}
      >
        <img src={src} width={px} height={px} alt="" />
      </div>
    ),
    { width: size, height: size }
  );
}

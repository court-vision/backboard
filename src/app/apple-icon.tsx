import { appIcon } from "./_icons/app-icon";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** The iPhone Home Screen icon: full bleed, since iOS rounds the corners itself. */
export default function AppleIcon() {
  return appIcon({ size: 180, rounded: false, mark: 0.8 });
}

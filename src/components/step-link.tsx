"use client";

/** A link to a step further down the page, by the id its place there has. A step that is done is folded, so the click opens it too. */
export function StepLink({ to, className, title, children }: { to: string; className: string; title?: string; children: React.ReactNode }) {
  return (
    <a
      className={className}
      href={`#${to}`}
      title={title}
      onClick={() => {
        const details = document.getElementById(to)?.querySelector("details");
        if (details) details.open = true;
      }}
    >
      {children}
    </a>
  );
}

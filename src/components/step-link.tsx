"use client";

/** A link to a step further down the page, by the id its place there has. A step that is done is folded, so the click opens it too. */
export function StepLink({ to, ...rest }: { to: string } & Omit<React.ComponentProps<"a">, "href" | "onClick">) {
  return (
    <a
      {...rest}
      href={`#${to}`}
      onClick={() => {
        const details = document.getElementById(to)?.querySelector("details");
        if (details) details.open = true;
      }}
    />
  );
}

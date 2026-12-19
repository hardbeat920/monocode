import Link from "next/link";

const NOT_FOUND_LINKS = [
  { label: "Home", href: "/" },
  { label: "Docs", href: "/docs" },
  { label: "Changelog", href: "/changelog" },
];

export default function NotFoundPage() {
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-3xl px-4 py-24 sm:px-6 lg:px-8">
      <p className="font-mono text-xs font-medium uppercase tracking-widest text-[var(--color-accent)]">404</p>
      <h1 className="mt-2 font-[family-name:var(--font-space-grotesk)] text-3xl font-bold tracking-tight text-[var(--color-foreground)] sm:text-5xl">Page not found</h1>
      <p className="mt-4 text-base text-[var(--color-muted-foreground)]">The page you requested does not exist or may have moved.</p>
      <ul className="mt-8 flex flex-wrap gap-3">
        {NOT_FOUND_LINKS.map((link) => (
          <li key={link.href}>
            <Link href={link.href} className="inline-flex min-h-[44px] items-center rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-card)] px-4 py-2 text-sm font-medium text-[var(--color-foreground)] transition-colors hover:border-[var(--color-muted-foreground)] hover:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]">{link.label}</Link>
          </li>
        ))}
      </ul>
    </main>
  );
}

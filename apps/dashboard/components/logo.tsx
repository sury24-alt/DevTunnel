export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold">
      <svg viewBox="0 0 32 32" aria-hidden className="size-6 rounded-md bg-primary text-primary-foreground">
        <path
          d="M6 23v-4a10 10 0 0 1 20 0v4M11.500 23v-4a4.500 4.500 0 0 1 9 0v4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.600"
          strokeLinecap="round"
        />
      </svg>
      DevTunnel
    </span>
  );
}

/** The centred card used before somebody is inside a workspace. */
export function Standalone({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <Logo />
      {children}
    </main>
  );
}

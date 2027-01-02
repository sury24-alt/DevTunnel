import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Standalone } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { LoginForm } from "./form";

export const metadata: Metadata = { title: "Sign in" };

export default function Page() {
  return (
    <Standalone>
      <Suspense>
        <LoginForm />
      </Suspense>
      <div className="grid gap-2 rounded-lg border bg-card p-4">
        <p className="font-medium">Backend unreachable?</p>
        <p className="text-muted-foreground">
          Browse a clearly labeled sample-data demo with fictional data only. No account, API calls, credentials, tunnels, or side effects.
        </p>
        <Button variant="outline" asChild className="mt-1 justify-self-start">
          <Link href="/demo">Open sample-data demo</Link>
        </Button>
      </div>
    </Standalone>
  );
}

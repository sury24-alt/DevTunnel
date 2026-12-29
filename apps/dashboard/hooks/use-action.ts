"use client";

import { useState } from "react";
import { toast } from "sonner";

/** Runs one change at a time and shows its failure as a toast. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  async function run<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
    setBusy(true);
    try {
      const result = await work();
      if (done) toast.success(done);
      return result;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

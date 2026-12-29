"use client";

import { useState } from "react";
import { Snippet } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, type AccessLink } from "@/lib/api";
import { dateTime } from "@/lib/utils";

const HOUR = 3600;

/** Creates an access link. `path` is the endpoint of a tunnel or of the workspace. */
export function ShareDialog({ path, address, onClose }: { path: string; address: string; onClose: () => void }) {
  const { busy, run } = useAction();
  const developer = atLeast(useWorkspace().role, "developer");
  const [ttl, setTtl] = useState(developer ? 8 * HOUR : HOUR);
  const [link, setLink] = useState<AccessLink | null>(null);

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title="Share access"
      description={`Anyone with the link can open ${address} until it expires. A link cannot be cancelled early.`}
    >
      {link ? (
        <>
          <Snippet text={link.url} label="Copy the link" />
          <p className="text-muted-foreground">Valid until {dateTime(link.expires_at)}.</p>
        </>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const made = await run(() => call<AccessLink>("POST", path, { ttl_seconds: ttl }));
            if (made) setLink(made);
          }}
        >
          <Field label="Valid for">
            {(ids) => (
              <Select {...ids} value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                <option value={HOUR}>1 hour</option>
                {developer && (
                  <>
                    <option value={8 * HOUR}>8 hours</option>
                    <option value={24 * HOUR}>1 day</option>
                    <option value={168 * HOUR}>7 days</option>
                  </>
                )}
              </Select>
            )}
          </Field>
          <Button type="submit" disabled={busy}>
            Create link
          </Button>
        </form>
      )}
    </Dialog>
  );
}

/** Opens a private address in a new tab, using a short-lived link. */
export function useOpenPrivately() {
  const { busy, run } = useAction();
  return {
    busy,
    open: (path: string) => {
      // Opened before the request, or the browser would block it as a pop-up.
      const tab = window.open("", "_blank");
      if (tab) tab.opener = null;
      void run(async () => {
        try {
          const link = await call<AccessLink>("POST", path, { ttl_seconds: HOUR });
          if (tab) tab.location.replace(link.url);
          else location.assign(link.url);
        } catch (e) {
          tab?.close();
          throw e;
        }
      });
    },
  };
}

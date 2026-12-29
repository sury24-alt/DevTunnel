import { toast } from "sonner";
import { call } from "@/lib/api";

export async function signOut(next = "/") {
  try {
    await call("DELETE", "/api/session");
  } catch (e) {
    toast.error((e as Error).message);
    return;
  }
  // A full load on purpose: it clears the data of the previous account.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  location.assign(`/login?next=${encodeURIComponent(next)}`);
}

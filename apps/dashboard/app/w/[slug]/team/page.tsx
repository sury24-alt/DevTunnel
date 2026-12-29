"use client";

import { UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import useSWR, { mutate as mutateGlobal } from "swr";
import { Card, Loaded, PageHeader, Snippet, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, get, type Invite, type Member, type Role, ROLE_HELP, ROLES, type User } from "@/lib/api";
import { dateTime } from "@/lib/utils";

export default function Page() {
  const w = useWorkspace();
  const router = useRouter();
  const admin = atLeast(w.role, "admin");
  const { data: me } = useSWR<User>("/me", get);
  const members = useSWR<Member[]>(`/workspaces/${w.id}/members`, get);
  const invites = useSWR<Invite[]>(admin ? `/workspaces/${w.id}/invites` : null, get);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const { busy, run } = useAction();
  // The backend enforces the same rule.
  const manages = (role: Role) => w.role === "owner" || (admin && !atLeast(role, w.role));
  const leaving = removing?.user_id === me?.id;

  async function setRole(m: Member, role: Role) {
    await run(() => call("PATCH", `/workspaces/${w.id}/members/${m.user_id}`, { role }), `${m.email} is now ${role}`);
    await Promise.all([members.mutate(), invites.mutate(), mutateGlobal("/workspaces")]);
  }

  async function remove(m: Member) {
    const ok = await run(() => call("DELETE", `/workspaces/${w.id}/members/${m.user_id}`).then(() => true));
    if (!ok) return;
    setRemoving(null);
    if (leaving) {
      router.push("/");
      await mutateGlobal("/workspaces");
    } else await members.mutate();
  }

  return (
    <>
      <PageHeader title="Team">
        {admin && (
          <Button onClick={() => setInviting(true)}>
            <UserPlus /> Invite
          </Button>
        )}
      </PageHeader>
      <div className="grid gap-8 *:min-w-0">
        <Card>
          <Loaded data={members.data} error={members.error} retry={() => members.mutate()}>
            {(list) => (
              <Table headers={["Person", "Role", ""]}>
                {list.map((m) => {
                  const self = m.user_id === me?.id;
                  return (
                    <tr key={m.user_id}>
                      <td className="font-medium">
                        {m.email} {self && <span className="font-normal text-muted-foreground">(you)</span>}
                      </td>
                      <td>
                        {manages(m.role) && !self ? (
                          <Select
                            aria-label={`Role of ${m.email}`}
                            className="w-36"
                            value={m.role}
                            disabled={busy}
                            onChange={(e) => setRole(m, e.target.value as Role)}
                          >
                            {ROLES.filter(manages).map((r) => (
                              <option key={r}>{r}</option>
                            ))}
                          </Select>
                        ) : (
                          m.role
                        )}
                      </td>
                      <td className="text-right">
                        {(self || manages(m.role)) && (
                          <Button variant="ghost" size="sm" onClick={() => setRemoving(m)}>
                            {self ? "Leave" : "Remove"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </Table>
            )}
          </Loaded>
        </Card>
        {!!invites.data?.length && (
          <section>
            <h2 className="mb-3 text-lg font-semibold">Open invitations</h2>
            <Card>
              <Table headers={["Person", "Role", "Expires", ""]}>
                {invites.data.map((i) => (
                  <tr key={i.id}>
                    <td className="font-medium">{i.email}</td>
                    <td>{i.role}</td>
                    <td className="text-muted-foreground">{dateTime(i.expires_at)}</td>
                    <td className="text-right">
                      {manages(i.role) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            await run(() => call("DELETE", `/workspaces/${w.id}/invites/${i.id}`), "Invitation cancelled");
                            await invites.mutate();
                          }}
                        >
                          Cancel
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            </Card>
          </section>
        )}
        <section>
          <h2 className="mb-3 text-lg font-semibold">What roles can do</h2>
          <dl className="grid max-w-lg grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
            {ROLES.map((r) => (
              <div key={r} className="contents">
                <dt className="font-medium">{r}</dt>
                <dd className="text-muted-foreground">{ROLE_HELP[r]}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      {inviting && <InviteDialog roles={ROLES.filter(manages)} onClose={() => setInviting(false)} onDone={() => invites.mutate()} />}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={() => setRemoving(null)}
        title={leaving ? `Leave ${w.name}?` : `Remove ${removing?.email}?`}
        description={`This disconnects ${leaving ? "your" : "their"} tunnels and revokes ${leaving ? "your" : "their"} API keys within seconds. Access links created earlier work until they expire.`}
        action={leaving ? "Leave workspace" : "Remove"}
        busy={busy}
        onConfirm={() => removing && remove(removing)}
      />
    </>
  );
}

function InviteDialog({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: () => void }) {
  const w = useWorkspace();
  const { busy, run } = useAction();
  const [created, setCreated] = useState<(Invite & { url: string }) | null>(null);
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={created ? "Send this link" : "Invite somebody"}
      description={
        created
          ? `DevTunnel does not send e-mail. Pass this link to ${created.email} yourself. It works only for that address, and is shown only now.`
          : undefined
      }
    >
      {created ? (
        <Snippet text={created.url} label="Copy the invitation link" />
      ) : (
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const body = { email: f.get("email"), role: f.get("role") };
            const i = await run(() => call<Invite & { url: string }>("POST", `/workspaces/${w.id}/invites`, body));
            if (!i) return;
            setCreated(i);
            onDone();
          }}
        >
          <Field label="E-mail">{(ids) => <Input {...ids} name="email" type="email" required autoFocus />}</Field>
          <Field label="Role">
            {(ids) => (
              <Select {...ids} name="role" defaultValue="developer">
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}: {ROLE_HELP[r].toLowerCase()}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button type="submit" disabled={busy}>
            Create invitation
          </Button>
        </form>
      )}
    </Dialog>
  );
}

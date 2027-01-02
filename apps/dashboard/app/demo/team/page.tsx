"use client";

import { UserPlus } from "lucide-react";
import { useState } from "react";
import { Card, PageHeader, Snippet, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, ROLE_HELP, ROLES, type Invite, type Member, type Role } from "@/lib/api";
import { DEMO_USER } from "@/lib/demo-data";
import { dateTime } from "@/lib/utils";

export default function Page() {
  const { workspace, workspaceData, updateMemberRole, removeMember, cancelInvite } = useDemo();
  const admin = atLeast(workspace.role, "admin");
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const manages = (role: Role) => workspace.role === "owner" || (admin && !atLeast(role, workspace.role));
  const leaving = removing?.user_id === DEMO_USER.id;

  return (
    <>
      <PageHeader title="Team" description="Fictional members and invitations. No emails or real workspace changes happen.">
        {admin && (
          <Button onClick={() => setInviting(true)}>
            <UserPlus /> Invite
          </Button>
        )}
      </PageHeader>
      <div className="grid gap-8 *:min-w-0">
        <Card>
          <Table headers={["Person", "Role", ""]}>
            {workspaceData.members.map((m) => {
              const self = m.user_id === DEMO_USER.id;
              return (
                <tr key={m.user_id}>
                  <td className="font-medium">
                    {m.email} {self && <span className="font-normal text-muted-foreground">(you, simulated)</span>}
                  </td>
                  <td>
                    {manages(m.role) && !self ? (
                      <Select
                        aria-label={`Role of ${m.email}`}
                        className="w-36"
                        value={m.role}
                        onChange={(e) => updateMemberRole(m.user_id, e.target.value as Role)}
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
        </Card>

        {admin && workspaceData.invites.length > 0 && (
          <section>
            <h2 className="mb-3 text-lg font-semibold">Open invitations (sample data)</h2>
            <Card>
              <Table headers={["Person", "Role", "Expires", ""]}>
                {workspaceData.invites.map((i) => (
                  <tr key={i.id}>
                    <td className="font-medium">{i.email}</td>
                    <td>{i.role}</td>
                    <td className="text-muted-foreground">{dateTime(i.expires_at)}</td>
                    <td className="text-right">
                      {manages(i.role) && (
                        <Button variant="ghost" size="sm" onClick={() => cancelInvite(i.id)}>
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
      {inviting && <InviteDialog roles={ROLES.filter(manages)} onClose={() => setInviting(false)} />}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={() => setRemoving(null)}
        title={leaving ? `Leave ${workspace.name}? (simulated)` : `Remove ${removing?.email}? (simulated)`}
        description="Updates only the fictional roster in this browser tab."
        action={leaving ? "Leave workspace" : "Remove"}
        busy={false}
        onConfirm={() => {
          if (removing) removeMember(removing.user_id);
          setRemoving(null);
        }}
      />
    </>
  );
}

function InviteDialog({ roles, onClose }: { roles: Role[]; onClose: () => void }) {
  const { inviteMember } = useDemo();
  const [created, setCreated] = useState<(Invite & { url: string }) | null>(null);
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={created ? "Simulated invitation link" : "Invite somebody (simulated)"}
      description={
        created
          ? `Fictional placeholder link for ${created.email}. It does not work on any real workspace.`
          : "Creates a sample invitation entry in memory only."
      }
    >
      {created ? (
        <Snippet text={created.url} label="Copy the fictional invitation link" />
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setCreated(inviteMember(String(f.get("email") ?? ""), String(f.get("role") ?? "developer") as Role));
          }}
        >
          <Field label="E-mail">{(ids) => <Input {...ids} name="email" type="email" placeholder="alex@example.com" required autoFocus />}</Field>
          <Field label="Role">
            {(ids) => (
              <Select {...ids} name="role" defaultValue={roles.includes("developer") ? "developer" : roles[0]}>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {r}: {ROLE_HELP[r].toLowerCase()}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Button type="submit">Create simulated invitation</Button>
        </form>
      )}
    </Dialog>
  );
}

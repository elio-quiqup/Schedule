"use client";
// Settings → Organization: the company, who owns it, and its workspaces with their managers.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, Field, Input, Modal, Switch } from "../ui";
import { Select } from "../pickers";
import { supabase } from "@/lib/supabase/client";
import { useOrgPeople } from "@/lib/org-people";
import { isOwner, isWorkspaceManager, type Person, type Role } from "@/lib/types";
import { cn } from "@/lib/cn";
import { InlineText, insert, update, type P } from "./common";

const WS_COLS = "grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.6fr)_64px]";

/** Who owns the organization. Only they can hand it over, to someone who has signed in. */
function OwnerCard({ orgName, people, roles }: { orgName: string; people?: Person[]; roles: Role[] }) {
  const { me } = useApp();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const mine = me.permissions.includes("*");
  // Whoever hands it over keeps managing the organization, normally as Admin.
  const next = roles.filter((r) => !isOwner(r) && r.permissions.includes("org.manage"));
  const [role, setRole] = useState("");
  const myRole = next.find((r) => r.id === role) ?? next.find((r) => r.name === "Admin") ?? next[0];
  const owner = people?.find((p) => p.active && isOwner(roles.find((r) => r.id === p.role_id)));
  const choices = (people ?? []).filter((p) => p.active && p.auth_user_id && p.id !== me.id && !p.off_rosters);
  const target = choices.find((p) => p.id === to);

  async function transfer() {
    if (!target || !myRole) return;
    setSaving(true);
    const { error } = await supabase().rpc("transfer_ownership", { p_to: target.id, p_my_role: myRole.id });
    if (error) { setSaving(false); toast.error("Couldn't transfer", { description: error.message }); return; }
    window.location.assign("/settings?tab=organization");   // what I may do has changed everywhere, so start fresh
  }

  return (
    <Card title="Owner" description="Has full access, and is the only one who can hand the organization over. There is always exactly one.">
      <div className="flex flex-wrap items-center gap-3">
        {owner && <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-black/75" style={{ background: owner.color }}>{owner.display_name[0]}</span>}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{!people ? "Loading…" : owner ? <>{owner.full_name}{owner.id === me.id && <span className="font-normal text-text-3"> (you)</span>}</> : "Nobody"}</span>
          {owner?.email && <span className="block truncate text-[12px] text-text-3">{owner.email}</span>}
        </span>
        {mine && people && <Button onClick={() => { setTo(""); setTyped(""); setOpen(true); }}>Transfer ownership</Button>}
      </div>
      <Modal
        open={open} onOpenChange={(o) => !saving && setOpen(o)} title="Transfer ownership"
        description={`${orgName} gets a new owner right away. Only they can give it back.`}
        footer={<>
          <Button variant="ghost" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="danger" loading={saving} disabled={!target || !myRole || typed.trim() !== orgName.trim()} onClick={transfer}>Transfer ownership</Button>
        </>}
      >
        {choices.length === 0 ? <p className="text-[13px] text-text-2">Nobody else has signed in yet. Someone has to sign in once before they can own the organization.</p>
          : !myRole ? <p className="text-[13px] text-text-2">First make a role with “Manage organization”, so you still have one afterwards.</p>
          : (
            <div className="grid gap-4">
              <Field label="New owner" hint="Only people who have signed in."><Select ariaLabel="New owner" className="w-full" value={to} onChange={setTo} placeholder="Choose someone" options={choices.map((p) => ({ value: p.id, label: p.full_name, color: p.color }))} /></Field>
              <Field label="Your role afterwards">
                {next.length > 1 ? <Select ariaLabel="Your role afterwards" className="w-full" value={myRole.id} onChange={setRole} options={next.map((r) => ({ value: r.id, label: r.name }))} /> : <span className="text-[13px]">{myRole.name}</span>}
              </Field>
              <Field label={`Type “${orgName}” to confirm`}><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field>
            </div>
          )}
      </Modal>
    </Card>
  );
}

export function OrganizationSection({ data, reload }: P) {
  const { me, workspaces } = useApp();
  const { data: people } = useOrgPeople();
  const roleOf = (p: Person) => data.roles.find((r) => r.id === p.role_id);
  const [org, setOrg] = useState<{ id: string; name: string; allowed_email_domains: string[]; is_test: boolean; sign_in_open: boolean } | null>(null);
  useEffect(() => { supabase().from("organizations").select("*").single().then(({ data: o }: { data: typeof org }) => setOrg(o)); }, []);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card title="Organization" description="The company. Workspaces, roles and leave types belong to it.">
        {org && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Field label="Name"><InlineText value={org.name} onSave={(v) => update("organizations", org.id, { name: v.trim() }, false)} /></Field>
            <Field label="Who can sign in" hint="Email domains, separated by commas. Google sign-in from any other domain is refused.">
              <InlineText value={org.allowed_email_domains.join(", ")} onSave={(v) => update("organizations", org.id, { allowed_email_domains: v.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) }, false)} />
            </Field>
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-[13px] font-medium">Let new people sign in</span>
                <span className="mt-0.5 block text-[12px] text-text-3">Off: only people who have already signed in can get in, even if someone&apos;s email is on their profile.</span>
              </span>
              <Switch label="Let new people sign in" checked={org.sign_in_open} onChange={async (v) => {
                // Show what was really saved: a blocked change updates nothing and gives no error of its own.
                const { data: saved, error } = await supabase().from("organizations").update({ sign_in_open: v }).eq("id", org.id).select("sign_in_open").maybeSingle();
                if (error || !saved) { toast.error("Couldn't save", { description: error?.message ?? "You can't change this setting." }); return; }
                setOrg({ ...org, sign_in_open: saved.sign_in_open });
              }} />
            </label>
            {org.is_test && <p className="rounded-lg bg-warn/10 px-3 py-2 text-[12px] text-warn">This is a test organization. The real one is set up separately.</p>}
          </div>
        )}
      </Card>
      <OwnerCard orgName={org?.name ?? me.org_name} people={people} roles={data.roles} />
      <Card title="Workspaces" description="A site or office. Each keeps its own timezone, shifts, keys and rules, and has a manager who looks after its people.">
        <div className="overflow-x-auto rounded-xl border border-line">
          <div className="min-w-[640px] divide-y divide-line">
            <div className={cn("grid gap-3 px-3 py-2.5 text-[11px] font-medium text-text-3", WS_COLS)}><span className="px-2">Name</span><span className="px-2">Timezone</span><span>Managers</span><span className="text-right">People</span></div>
            {workspaces.map((w) => {
              const here = (people ?? []).filter((p) => p.workspace_id === w.id && p.active);
              const managers = here.filter((p) => isWorkspaceManager(roleOf(p)));
              return (
                <div key={w.id} className={cn("grid items-center gap-3 px-3 py-1.5", WS_COLS)}>
                  <InlineText value={w.name} onSave={(v) => update("workspaces", w.id, { name: v.trim() })} />
                  <InlineText value={w.timezone} onSave={(v) => update("workspaces", w.id, { timezone: v.trim() })} className="text-text-2" />
                  <span className={cn("truncate text-[13px]", !managers.length && "text-text-3")}>{!people ? "" : managers.length ? managers.map((p) => p.full_name).join(", ") : "None yet"}</span>
                  <span className="text-right text-[12px] tabular-nums text-text-3">{people ? here.filter((p) => !p.off_rosters).length : ""}</span>
                </div>
              );
            })}
          </div>
        </div>
        <p className="mt-2 text-[12px] text-text-3">To make someone a manager, give them the Manager role in Users. Until then the owner and admins look after the workspace.</p>
        <Button size="sm" className="mt-3" onClick={async () => { const r = await insert("workspaces", { org_id: me.org_id, name: "New workspace", timezone: "Asia/Dubai", sort: workspaces.length }); if (r) { toast.success("Workspace added", { description: "Reload the page to switch to it." }); reload(); } }}>
          <Plus size={14} /> Add workspace
        </Button>
      </Card>
    </div>
  );
}

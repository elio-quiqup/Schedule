"use client";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useApp } from "../app-context";
import { Skeleton } from "../ui";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can } from "@/lib/types";
import { cn } from "@/lib/cn";
import {
  TeamsSection, ShiftsSection, TagsSection, KeysSection, LeaveSection, StaffingSection, PreferencesSection,
} from "./sections";
import { OrganizationSection } from "./organization-section";
import { RolesSection } from "./roles-section";
import { UsersSection } from "./users-section";
import { AttendanceSection } from "./attendance-section";
import { IntegrationsSection } from "./integrations-section";

const TABS = [
  { group: "Structure", items: [
    { id: "organization", label: "Organization", perm: "org.manage" },
    { id: "users", label: "Users", perm: "people.manage" },
    { id: "teams", label: "Teams", perm: "settings.manage" },
    { id: "roles", label: "Roles and positions", perm: "org.manage" },
  ] },
  { group: "Scheduling", items: [
    { id: "shifts", label: "Shifts and categories", perm: "settings.manage" },
    { id: "tags", label: "Tags", perm: "settings.manage" },
    { id: "keys", label: "Keys", perm: "settings.manage" },
    { id: "staffing", label: "Staffing and coverage", perm: "settings.manage" },
    { id: "leave", label: "Leave types", perm: "settings.manage" },
  ] },
  { group: "Preferences", items: [{ id: "preferences", label: "Preferences and scoring", perm: "settings.manage" }] },
  { group: "Attendance", items: [{ id: "attendance", label: "Attendance rules", perm: "settings.manage" }] },
  { group: "Connections", items: [{ id: "integrations", label: "Integrations", perm: "settings.manage" }] },
];

export function SettingsPage() {
  const { me, workspace } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const { data, reload } = useWorkspaceData(workspace.id);
  const allowed = TABS.flatMap((g) => g.items).filter((t) => can(me, t.perm));
  const [picked, setTab] = useState(params.get("tab"));
  // A page they may not open (an old link, a lower role) falls back to their first one.
  const tab = allowed.find((t) => t.id === picked)?.id ?? allowed[0]?.id;
  useEffect(() => { const t = params.get("tab"); if (t) setTab(t); }, [params]);

  if (!allowed.length) {
    return <div className="p-10 text-[15px] text-text-2">You don&apos;t have access to settings. Ask your team lead if you need something changed.</div>;
  }
  const go = (id: string) => { setTab(id); router.replace(`/settings?tab=${id}`, { scroll: false }); };

  return (
    // Side menu on wide screens; above the content on narrower ones, so the content never gets squeezed.
    <div className="flex flex-col gap-6 px-6 pb-16 pt-5 lg:flex-row lg:gap-8">
      <aside className="h-fit shrink-0 lg:sticky lg:top-12 lg:w-52">
        <h1 className="mb-5 text-[24px] font-semibold tracking-tight">Settings</h1>
        <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-3 lg:block">
        {TABS.map((g) => {
          const items = g.items.filter((t) => can(me, t.perm));
          if (!items.length) return null;
          return (
            <div key={g.group} className="mb-4">
              <div className="mb-1 px-2.5 text-[11px] font-medium text-text-3">{g.group}</div>
              {items.map((t) => (
                <button
                  key={t.id}
                  onClick={() => go(t.id)}
                  className={cn(
                    "press flex h-9 w-full items-center rounded-lg px-2.5 text-left text-[13px]",
                    tab === t.id ? "bg-surface-3 text-text" : "text-text-2 hover:bg-surface-2 hover:text-text",
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>
          );
        })}
        </div>
        <p className="mt-6 hidden px-2.5 lg:block text-[11px] leading-relaxed text-text-3">
          Changes apply to the <span className="text-text-2">{workspace.name}</span> workspace unless they say otherwise.
        </p>
      </aside>

      <div key={tab} className="min-w-0 flex-1">
        {!data ? (
          <div className="grid gap-3"><Skeleton className="h-10 w-64" /><Skeleton className="h-64" /></div>
        ) : (
          <>
            {tab === "organization" && <OrganizationSection data={data} reload={reload} />}
            {tab === "users" && <UsersSection data={data} reload={reload} />}
            {tab === "teams" && <TeamsSection data={data} reload={reload} />}
            {tab === "roles" && <RolesSection data={data} reload={reload} />}
            {tab === "shifts" && <ShiftsSection data={data} reload={reload} />}
            {tab === "tags" && <TagsSection data={data} reload={reload} />}
            {tab === "keys" && <KeysSection data={data} reload={reload} />}
            {tab === "staffing" && <StaffingSection data={data} reload={reload} />}
            {tab === "leave" && <LeaveSection data={data} reload={reload} />}
            {tab === "preferences" && <PreferencesSection />}
            {tab === "attendance" && <AttendanceSection />}
            {tab === "integrations" && <IntegrationsSection />}
          </>
        )}
      </div>
    </div>
  );
}

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search, UserRound } from "lucide-react";
import { Button, Card, Chip, EmptyState, Input } from "@/ui/kit";
import { usePlatformAccess, type PlatformAccess } from "@/blocks/admin";
import { messageOf, useOrganizations, type OrganizationRow } from "@/blocks/platformRbac";
import { WorkspaceDetail } from "@/components/admin/WorkspacesTab";
import { memberStatusLabel } from "@/components/roles/WorkspaceMembersPanel";
import { AuditedChip } from "@/components/roles/AuditedChip";
import { t, useT } from "@/i18n";

const VIEW_PERMISSIONS = ["platform.orgs.manage", "platform.workspaces.view", "platform.workspaces.manage", "platform.workspaceRoles.view"];
const canSee = (a: PlatformAccess) => a.isSuperAdmin || VIEW_PERMISSIONS.some((p) => a.permissions.includes(p));

// Classic, Speed and Enterprise are plan names; only "Free" is a word.
const PLAN_NAME: Record<string, string> = { free: "Free", classic: "Classic", speed: "Speed", enterprise: "Enterprise" };
export const planLabel = (key: string | null | undefined): string => {
  if (!key) return t("platform.organizations.noPlan", "No plan yet");
  if (key === "free") return t("platform.organizations.planFree", "Free");
  return PLAN_NAME[key] ?? key;
};

const ownerNames = (o: OrganizationRow): string => {
  const names = o.admins.map((a) => a.displayName || a.email).filter(Boolean);
  return names.length ? names.join(", ") : t("platform.organizations.noOwner", "No owner");
};

/** Accounts: every person's account (their one personal space) with its plan, status and owner; open one to suspend or
 *  resume it. */
export default function OrganizationsSection() {
  const t = useT();
  const access = usePlatformAccess();
  const allowed = access.ready && canSee(access);
  const [page, setPage] = useState(1);
  const q = useOrganizations(page, allowed);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<OrganizationRow | null>(null);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const all = q.data?.items ?? [];
    if (!term) return all;
    return all.filter((o) => o.name.toLowerCase().includes(term) || o.admins.some((a) => `${a.displayName} ${a.email}`.toLowerCase().includes(term)));
  }, [q.data, search]);

  if (!access.ready) return <div aria-busy="true" aria-hidden className="h-64 rounded-card bg-surface/60" />;
  if (!allowed) {
    return <EmptyState icon={<UserRound size={28} strokeWidth={1.75} />} title={t("platform.organizations.deniedTitle", "Accounts need a platform role")}
      text={t("platform.organizations.deniedText", "Ask the super admin for a role that includes seeing accounts.")} />;
  }

  if (selected) {
    const current = q.data?.items.find((o) => o.workspaceId === selected.workspaceId) ?? selected;
    return (
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink2">
          <Chip>{planLabel(current.planKey)}</Chip>
          <span className="[overflow-wrap:anywhere]">{t("platform.organizations.owner", "Owner: {names}", { names: ownerNames(current) })}</span>
        </div>
        <WorkspaceDetail access={access} workspace={{ ItemId: current.workspaceId, Name: current.name, Status: current.status }} onBack={() => setSelected(null)} />
      </div>
    );
  }

  const total = q.data?.totalCount ?? 0;
  const pageSize = q.data?.pageSize ?? 50;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Card title={total
        ? (total === 1 ? t("platform.organizations.countOne", "{count} account", { count: 1 }) : t("platform.organizations.countMany", "{count} accounts", { count: total }))
        : t("platform.organizations.title", "Accounts")} icon={<UserRound size={18} strokeWidth={1.75} />}
        action={<AuditedChip />} bodyClassName="flex flex-col gap-4">
        <label className="relative block max-w-md">
          <span className="sr-only">{t("platform.organizations.searchLabel", "Search accounts")}</span>
          <Search size={16} strokeWidth={1.75} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink3" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("platform.organizations.searchPlaceholder", "Search by name or owner")} className="pl-9" />
        </label>
        {q.error ? (
          <p role="alert" className="text-[14px] text-danger">{messageOf(q.error)}</p>
        ) : q.isPending ? (
          <p aria-busy="true" className="text-[14px] text-ink3">{t("platform.organizations.loading", "Loading accounts…")}</p>
        ) : rows.length === 0 ? (
          <EmptyState icon={<UserRound size={18} strokeWidth={1.75} />} title={search ? t("platform.organizations.noMatchTitle", "No account matches") : t("platform.organizations.emptyTitle", "No accounts yet")}
            text={search ? t("platform.organizations.noMatchText", "Try another name or owner.") : t("platform.organizations.emptyText", "An account appears here once someone signs up.")} />
        ) : (
          <ul className="flex flex-col gap-2" aria-label={t("platform.organizations.title", "Accounts")}>
            {rows.map((o) => {
              const active = !o.status || o.status === "active";
              return (
                <li key={o.workspaceId} className="grid gap-2 rounded-block bg-surface2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium [overflow-wrap:anywhere]">{o.name}</div>
                    <div className="text-[13px] text-ink3 [overflow-wrap:anywhere]">{t("platform.organizations.owner", "Owner: {names}", { names: ownerNames(o) })}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <Chip>{planLabel(o.planKey)}</Chip>
                    {active ? <Chip tone="success">{t("platform.organizations.active", "Active")}</Chip> : <Chip tone={o.status === "suspended" ? "danger" : "warning"}>{memberStatusLabel(o.status)}</Chip>}
                    <Button size="sm" variant="ghost" aria-label={t("platform.organizations.openOrg", "Open {name}", { name: o.name })} iconRight={<ChevronRight size={16} strokeWidth={1.75} />}
                      onClick={() => setSelected(o)}>{t("platform.organizations.open", "Open")}</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="ghost" icon={<ChevronLeft size={16} strokeWidth={1.75} />} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>{t("platform.organizations.previous", "Previous")}</Button>
            <span className="text-[13px] text-ink2">{t("platform.organizations.page", "Page {page} of {pages}", { page, pages })}</span>
            <Button size="sm" variant="ghost" iconRight={<ChevronRight size={16} strokeWidth={1.75} />} disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>{t("platform.organizations.next", "Next")}</Button>
          </div>
        )}
      </Card>
    </div>
  );
}

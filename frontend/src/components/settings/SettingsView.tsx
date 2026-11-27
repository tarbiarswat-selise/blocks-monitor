import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { PageHeader } from "@/ui/kit";
import { StepChips, type StepChip } from "@/components/step/StepFrame";
import { useGithubStatus } from "@/blocks/github";
import { useSession } from "@/blocks/session";
import { useCurrentWorkspace } from "@/state/workspaces";
import { ConnectionsCard } from "./ConnectionsCard";
import { DesignGeneratorCard } from "./DesignGeneratorCard";
import { ProfileCard } from "./ProfileCard";
import { SecurityCard } from "./SecurityCard";
import { PlanUsageCard } from "@/components/billing/PlanUsageCard";
import { useBillingSummary } from "@/components/billing/billingData";
import { creditState, leftUsd, usd } from "@/components/billing/usageText";
import { useT } from "@/i18n";

/** The sections a link (or a chip) can jump to. */
const SECTIONS = ["#profile", "#plan", "#design-generator", "#security", "#connections"];

export function SettingsView() {
  const t = useT();
  const { hash } = useLocation();
  const navigate = useNavigate();
  // the person's own space (one per person, never shown): billing reads it by id
  const workspace = useCurrentWorkspace();
  const name = useSession((s) => s.profile?.displayName || s.profile?.email || null);
  const github = useGithubStatus();
  const billing = useBillingSummary(workspace?.id);
  useEffect(() => {
    if (!SECTIONS.includes(hash)) return;
    const el = document.getElementById(hash.slice(1));
    if (!el) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
  }, [hash]);

  const go = (id: string) => () => navigate({ hash: id }, { replace: true });
  const connected = github.data?.connected === true;
  // a row of plain section chips, the same chips the project steps use (read-only facts, each one jumps to its card)
  const chips: StepChip[] = [
    { id: "profile", label: t("settings.view.chipYou", "You"), state: "info", onClick: go("profile"), title: t("settings.view.chipYouTitle", "Your name, e-mail and role") },
    ...(billing.data ? [{
      id: "plan", label: t("settings.view.chipPlan", "Plan"), state: creditState(billing.data) === "ok" ? "info" : "attention",
      value: creditState(billing.data) === "out" ? t("settings.view.noCreditLeft", "No credit left") : t("settings.view.amountLeft", "{amount} left", { amount: usd(leftUsd(billing.data)) }),
      onClick: go("plan"), title: t("settings.view.chipPlanTitle", "Your plan, credit and usage"),
    } satisfies StepChip] : []),
    { id: "design", label: t("settings.view.chipDesign", "Screen designs"), state: "info", onClick: go("design-generator"), title: t("settings.view.chipDesignTitle", "How your screens are designed") },
    { id: "security", label: t("settings.view.chipPassword", "Password"), state: "info", onClick: go("security"), title: t("settings.view.chipPasswordTitle", "Change your password") },
    {
      id: "connections", label: "GitHub", state: github.isPending ? "info" : connected ? "done" : "todo",
      value: github.isPending ? undefined : connected ? t("settings.view.connected", "Connected") : undefined, todoLabel: t("settings.view.connectTodo", "connect"),
      onClick: go("connections"), title: connected ? t("settings.view.githubConnected", "GitHub is connected") : t("settings.view.connectGithub", "Connect your GitHub account"),
    },
  ];

  return (
    <div className="flex w-full min-w-0 flex-col">
      <PageHeader eyebrow={name ?? t("settings.view.accountFallback", "Your account")} title={t("settings.view.title", "Settings")} subtitle={t("settings.view.subtitle", "Your account, your plan and how your projects run.")} />
      <div className="mb-6 min-w-0"><StepChips chips={chips} label={t("settings.view.sectionsLabel", "Settings sections")} /></div>
      <div className="flex min-w-0 max-w-full flex-col gap-6">
        <ProfileCard />
        <PlanUsageCard />
        <DesignGeneratorCard />
        <SecurityCard />
        <ConnectionsCard />
      </div>
    </div>
  );
}

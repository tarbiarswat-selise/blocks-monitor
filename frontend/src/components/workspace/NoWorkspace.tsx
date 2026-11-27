/** Shown to a signed-in person whose personal space the server has not set up yet (it is made with the account, so this
 *  is a short wait or a failure to read it): a loading placeholder, else what went wrong and a way to try again. There is
 *  nothing to create or join here: every person works in exactly one space of their own. */
import { UserRound } from "lucide-react";
import { useWorkspaces } from "@/blocks/workspaces/store";
import { Button, EmptyState } from "@/ui/kit";
import { t, useT } from "@/i18n";

const MSG_BLOCKED = () => t("shell.account.notReady.blocked", "Your email domain isn't allowed on this platform. Ask a platform admin.");

export function NoWorkspace() {
  useT();
  const ready = useWorkspaces((s) => s.ready);
  const suspended = useWorkspaces((s) => s.suspended);
  const blocked = useWorkspaces((s) => s.blocked);
  const bootstrapError = useWorkspaces((s) => s.bootstrapError);
  const loadError = useWorkspaces((s) => s.loadError);

  if (!ready) {
    return (
      <div className="w-full space-y-4" aria-busy="true" aria-label={t("shell.account.notReady.loading", "Loading your account")}>
        <div className="h-24 animate-pulse rounded-card bg-surface2" />
        <div className="h-10 max-w-md animate-pulse rounded-block bg-surface2" />
      </div>
    );
  }

  return (
    <div className="w-full space-y-6">
      <EmptyState
        icon={<UserRound size={28} strokeWidth={1.75} aria-hidden />}
        title={suspended.length > 0 ? t("shell.account.notReady.suspendedTitle", "Your account is suspended") : t("shell.account.notReady.title", "Your account is not ready yet")}
        text={suspended.length > 0
          ? t("shell.account.notReady.suspendedText", "A platform admin has suspended your account. Ask them to lift it.")
          : t("shell.account.notReady.text", "We are still setting up your account. Try again in a moment.")}
        action={suspended.length > 0 ? undefined : <Button variant="primary" onClick={() => window.location.reload()}>{t("shell.account.notReady.retry", "Try again")}</Button>}
      />
      {blocked.length > 0 && <p role="status" className="text-[13px] text-ink2">{MSG_BLOCKED()}</p>}
      {bootstrapError && <p role="alert" className="text-[13px] text-danger">{bootstrapError}</p>}
      {loadError && <p role="alert" className="text-[13px] text-danger">{loadError}</p>}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AuthScreen } from "@/components/signin/AuthScreen";
import { completeIamLogin } from "@/blocks/iamRedirect";
import { restoreSession, useSession } from "@/blocks/session";
import { Banner } from "@/ui/kit";
import { useT } from "@/i18n";

/** IAM sent the person back here: the server exchanges the code for the session cookie, the session is restored from
 *  that cookie, then the person goes where they were headed. No token reaches the browser. */
export default function LoginCallback() {
  const t = useT();
  const navigate = useNavigate();
  const callback = useRef(window.location.href);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    // Remove the one-time code/state from the address bar before rendering other links.
    window.history.replaceState(null, "", "/login/callback");
    void completeIamLogin(callback.current).then(async (done) => {
      // An engine-grant sign-in on the engine client's host: no session here, back to the app's own address.
      if (done.kind === "grant") { if (active) window.location.replace(done.url); return; }
      await restoreSession(true);
      if (useSession.getState().status !== "signed-in") throw new Error("Session unavailable");
      if (active) navigate(done.returnTo, { replace: true });
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [navigate]);
  return <AuthScreen mode="signin" content={
    <section aria-labelledby="auth-title" className="w-full">
      <h1 id="auth-title" className="text-[28px] font-medium leading-tight tracking-[-0.02em] sm:text-[32px]">
        {error ? t("auth.callback.errorTitle", "Let's try that again") : t("auth.callback.title", "Signing you in…")}
      </h1>
      {error
        ? <><Banner tone="neutral" className="mt-6" title={t("auth.callback.errorText", "We couldn't finish signing you in. Please try again.")} />
          <Link to="/sign-in" className="mt-6 inline-block font-medium text-accent hover:underline">{t("auth.common.backToSignIn", "Back to sign in")}</Link></>
        : <p role="status" className="mt-2 text-[15px] text-ink2">{t("auth.callback.text", "Securely signing you in.")}</p>}
    </section>
  } />;
}

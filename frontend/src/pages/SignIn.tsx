import { useEffect, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { redirectToIamLogin } from "@/blocks/iamRedirect";
import { oidcReturnTo } from "@/blocks/oidcProfile";
import { useSession } from "@/blocks/session";
import { AuthScreen } from "@/components/signin/AuthScreen";

/** Sign-in: a signed-in person goes straight on; anyone else is sent to Blocks IAM's hosted sign-in. */
export default function SignIn() {
  return <IamRedirect mode="signin" />;
}

/** Shared by sign-in and sign-up: hands over to Blocks IAM (sign-up adds flow=signup) and returns to `next` afterwards.
 *  When IAM cannot be reached the existing two-pane card shows instead. */
export function IamRedirect({ mode }: { mode: "signin" | "signup" }) {
  const [params] = useSearchParams();
  const signedIn = useSession((s) => s.status === "signed-in");
  const [error, setError] = useState(false);
  const next = oidcReturnTo(params.get("next"));

  if (signedIn) return <Navigate to={next} replace />;
  if (error) return <AuthScreen mode={mode} />;
  return <Redirecting mode={mode} next={next} onError={() => setError(true)} />;
}

/** Starts the redirect once on mount (Strict Mode mounts twice); a separate component so the signed-in check runs first. */
function Redirecting({ mode, next, onError }: { mode: "signin" | "signup"; next: string; onError: () => void }) {
  const started = useRef(false);
  const fail = useRef(onError);
  fail.current = onError;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    redirectToIamLogin(mode === "signup" ? "signup" : undefined, next).catch(() => fail.current());
  }, [mode, next]);

  return (
    <AuthScreen mode={mode} content={
      <section aria-labelledby="auth-title" className="w-full">
        <h1 id="auth-title" className="text-[28px] font-medium leading-tight tracking-[-0.02em] sm:text-[32px]">
          {mode === "signup" ? "Redirecting to create your account…" : "Redirecting to sign in…"}
        </h1>
        <p role="status" className="mt-2 text-[15px] text-ink2">
          {mode === "signup" ? "Taking you to SELISE Blocks to create your account." : "Taking you to SELISE Blocks to sign in securely."}
        </p>
      </section>
    } />
  );
}

import { IamRedirect } from "./SignIn";

/** Sign-up: Blocks IAM's hosted sign-up (flow=signup); a signed-in person goes straight on. */
export default function SignUp() {
  return <IamRedirect mode="signup" />;
}

import { useEffect, useRef, useState, type FormEvent } from "react";
import { getManusLinkUrl, getManusLoginUrl } from "@/const";
import {
  AuthRequestError, completeEmailLink, disableEmailSignIn, getAuthConfig, sendEmailCode, verifyEmailCode,
  type AuthConfig, type AuthReply,
} from "@/auth/api";
import {
  AUTH_RATE_COPY, AUTH_SUPPORT_COPY, OTP_HELP_COPY, clearSuccessfulAuthReturnTo,
  emailSendInput, isInstagramBrowser, normalizeAuthEmail, resolveAuthReturnTo,
  safeInternalReturnTo, secondsUntilResend,
} from "@/auth/signInModel";

const control = "min-h-[44px] w-full rounded-xl px-4 py-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFA201] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D1730] disabled:cursor-not-allowed disabled:opacity-60";
const secondary = `${control} border border-[#405575] text-[#FDF4E0] hover:bg-white/5`;
const input = "min-h-[48px] w-full rounded-xl border border-[#405575] bg-[#080F26] px-4 py-3 text-base text-[#FDF4E0] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFA201]";

export default function SignInPage() {
  const [returnTo] = useState(() => resolveAuthReturnTo());
  const [linkRequested] = useState(() => new URLSearchParams(window.location.search).get("link") === "1");
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configAttempt, setConfigAttempt] = useState(0);
  const [alreadyMember, setAlreadyMember] = useState<boolean | null>(null);
  const [linkedEmailPath, setLinkedEmailPath] = useState(false);
  const [email, setEmail] = useState("");
  const [sentEmail, setSentEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code" | "complete">("email");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [linkRequired, setLinkRequired] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const codeRef = useRef<HTMLInputElement>(null);
  const hasManusProof = config?.hasManusProof === true;
  const emailVerifiedPending = config?.emailVerifiedPending === true;
  const linking = hasManusProof && (linkRequested || config?.linkPending === true || emailVerifiedPending || config?.linkReady === true);
  const needsFreshManusProof = (linkRequested || config?.linkPending === true) && !hasManusProof;
  const emailAvailable = config?.emailEnabled === true;
  const canUseEmail = emailAvailable && !linkRequired && !needsFreshManusProof && (linking || alreadyMember === false || (alreadyMember === true && linkedEmailPath));
  const resendSeconds = secondsUntilResend(resendAt, now);
  const manusUrl = emailAvailable && (alreadyMember === true || linking || linkRequested || linkRequired || config?.linkPending)
    ? getManusLinkUrl(returnTo) : getManusLoginUrl(returnTo);
  const instagramBrowser = isInstagramBrowser(navigator.userAgent);

  function enterApp(destination?: string) {
    clearSuccessfulAuthReturnTo();
    window.location.assign(safeInternalReturnTo(destination) ?? returnTo);
  }

  useEffect(() => {
    document.title = "Sign in · Continuary";
    let active = true;
    setConfigLoading(true);
    setError("");
    getAuthConfig().then(next => {
      if (!active) return;
      setConfig(next);
      // A canonical session is not sufficient to bypass a requested/pending link.
      if (next.hasManusProof && (next.emailVerifiedPending || next.linkReady)) {
        setStep("complete");
        setMessage("Your email is verified. Complete the link to your original Manus account.");
      }
      if (next.authenticated && !next.linkPending && !linkRequested && !next.canManageEmail) enterApp();
    }).catch(problem => {
      if (active) setError(problem instanceof Error ? problem.message : "Email sign-in is unavailable. Continue with Manus.");
    }).finally(() => { if (active) setConfigLoading(false); });
    return () => { active = false; };
  }, [configAttempt]);

  useEffect(() => {
    if (!resendAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resendAt]);
  useEffect(() => { if (step === "code") codeRef.current?.focus(); }, [step]);

  function startCooldown(seconds = 60) {
    const duration = Number.isFinite(seconds) ? Math.max(60, seconds) : 60;
    setResendAt(Date.now() + duration * 1000);
    setNow(Date.now());
  }
  function showFailure(problem: unknown) {
    setError(problem instanceof Error ? problem.message : "We could not complete that request. Try again or continue with Manus.");
    if (problem instanceof AuthRequestError && problem.retryAfter) startCooldown(problem.retryAfter);
  }
  function handleReply(reply: AuthReply, operation: "send" | "verify" | "complete") {
    if (reply.retryAfter && reply.retryAfter > 0) startCooldown(reply.retryAfter);
    if (reply.status === "link_required") {
      setLinkRequired(true);
      setCode("");
      setError("");
      setMessage("Continue with Manus to prove and link your existing account. Your existing work, founding rate, and membership stay with that account. No new account or founding seat has been created.");
      return;
    }
    if (reply.status === "blocked") {
      setError(reply.message || "We could not complete that request. Continue with Manus for your existing account, or try again later.");
      return;
    }
    if (reply.status === "signed_in") {
      setCode("");
      enterApp(reply.returnTo);
      return;
    }
    if (operation === "send" && reply.status === "sent") {
      setSentEmail(normalizeAuthEmail(email));
      setCode("");
      setStep("code");
      setMessage("If this address can continue, a six-digit code is on its way. Check your inbox and Spam or Junk folder.");
      startCooldown(reply.retryAfter);
    } else if (linking && operation === "verify" && reply.status === "sent") {
      // The facade may represent verified pending linking without issuing a session.
      setCode("");
      setStep("complete");
      setMessage("Email ownership verified. Complete the link to your original account.");
    } else setError("We could not complete that request. Try again or continue with Manus.");
  }
  async function perform(operation: "send" | "verify" | "complete") {
    if (busyRef.current || !canUseEmail) return;
    const payload = emailSendInput(email, alreadyMember, linking, returnTo);
    if (operation === "send" && (!payload || resendSeconds > 0)) return;
    if (operation === "verify" && !/^\d{6}$/.test(code)) {
      setError("Enter the six-digit code from your email.");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const reply = operation === "send" ? await sendEmailCode(payload!) : operation === "verify" ? await verifyEmailCode(sentEmail, code) : await completeEmailLink();
      handleReply(reply, operation);
    } catch (problem) { showFailure(problem); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void perform(step === "email" ? "send" : step === "code" ? "verify" : "complete");
  }
  function chooseMember(value: boolean) {
    setAlreadyMember(value);
    setLinkedEmailPath(false);
    setLinkRequired(false);
    setMessage("");
    setError("");
    setStep("email");
    setCode("");
  }

  async function useManusOnly() {
    if (busyRef.current || !config?.canManageEmail) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await disableEmailSignIn();
      setConfig(current => current ? { ...current, emailEnabled: false } : current);
      setCode("");
      setEmail("");
      setSentEmail("");
      setStep("email");
      setMessage("Email sign-in is off. Continue with Manus. Existing accounts and sessions are unchanged.");
    } catch (problem) { showFailure(problem); }
    finally { busyRef.current = false; setBusy(false); }
  }

  return (
    <main id="main-content" className="min-h-[100dvh] px-4 py-8 sm:py-12" style={{ background: "#080F26", color: "#FDF4E0", paddingTop: "max(2rem, env(safe-area-inset-top))", paddingBottom: "max(2rem, env(safe-area-inset-bottom))" }}>
      <div className="mx-auto w-full max-w-md">
        <a href="/landing" className="mb-7 flex flex-col items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFA201]" aria-label="Continuary home">
          <img src="/logo-navy.svg" alt="" className="h-16 w-16 rounded-2xl object-contain" />
          <span className="text-3xl font-semibold tracking-wide" style={{ fontFamily: "'Cormorant Garamond', Georgia, serif" }}>Continuary</span>
        </a>
        <section className="rounded-2xl border border-[#273A5B] bg-[#0D1730] p-5 shadow-lg sm:p-7" aria-labelledby="sign-in-title">
          <h1 id="sign-in-title" className="text-center text-2xl font-semibold" style={{ fontFamily: "'Cormorant Garamond', Georgia, serif" }}>{linking || linkRequested ? "Link your existing account" : "Keep your thread"}</h1>
          <p className="mt-3 text-center text-sm leading-relaxed text-[#B8C2D3]">{AUTH_SUPPORT_COPY}</p>
          {configLoading && <p role="status" className="mt-5 text-sm text-[#B8C2D3]">Checking sign-in options…</p>}
          {!configLoading && !emailAvailable && <p className="mt-5 text-sm leading-relaxed text-[#B8C2D3]">Email codes are unavailable right now. Continue with Manus to sign in.</p>}
          {!configLoading && emailAvailable && linking && <p className="mt-5 text-sm leading-relaxed text-[#B8C2D3]">{emailVerifiedPending
            ? "You have proved your original Manus account and verified your email. Complete the link. Your saved work and membership stay on your existing account."
            : "You have proved your original Manus account. Verify your email to link it. Your saved work and membership stay on your existing account."}</p>}
          {!configLoading && emailAvailable && needsFreshManusProof && <p className="mt-5 text-sm leading-relaxed text-[#B8C2D3]">{emailVerifiedPending
            ? "First, continue with Manus to prove your original account. Your email is already verified; then you can complete the link. Being signed in alone cannot authorize a link."
            : "First, continue with Manus to prove your original account. Then verify your email to link it. Being signed in alone cannot authorize a link."}</p>}
          {!configLoading && emailAvailable && !linking && !needsFreshManusProof && (
            <fieldset className="mt-6" disabled={busy}>
              <legend className="mb-3 text-sm font-semibold">Already a member?</legend>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className={secondary} aria-pressed={alreadyMember === true} onClick={() => chooseMember(true)} style={alreadyMember === true ? { borderColor: "#EFA201", background: "#19233B" } : undefined}>Yes</button>
                <button type="button" className={secondary} aria-pressed={alreadyMember === false} onClick={() => chooseMember(false)} style={alreadyMember === false ? { borderColor: "#EFA201", background: "#19233B" } : undefined}>No</button>
              </div>
              {alreadyMember === null && <p className="mt-3 text-xs leading-relaxed text-[#B8C2D3]">Choose Yes or No before we send any code or create an account.</p>}
              {alreadyMember === true && <div className="mt-4 space-y-3">
                <p className="text-sm leading-relaxed text-[#B8C2D3]">Use Manus to reopen and link your original account. An email code can sign you in after your email is linked.</p>
                <button type="button" className={secondary} onClick={() => setLinkedEmailPath(true)} aria-expanded={linkedEmailPath}>Already linked? Sign in by email</button>
              </div>}
            </fieldset>
          )}
          {canUseEmail && (
            <form onSubmit={submit} className="mt-5 space-y-4" aria-label={linking ? "Link email to existing account" : "Email sign-in"}>
              {step === "email" && <div>
                <label htmlFor="sign-in-email" className="mb-2 block text-sm font-medium">Email address</label>
                <input id="sign-in-email" className={input} type="email" autoComplete="email" inputMode="email" required value={email} disabled={busy} onChange={event => setEmail(event.target.value)} />
              </div>}
              {step === "code" && <div>
                <label htmlFor="sign-in-code" className="mb-2 block text-sm font-medium">Six-digit email code</label>
                <input ref={codeRef} id="sign-in-code" className={`${input} text-center tracking-[0.4em]`} type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} disabled={busy} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} aria-describedby="code-help" />
              </div>}
              {step !== "complete" && <p id="code-help" className="text-xs leading-relaxed text-[#B8C2D3]">{OTP_HELP_COPY}</p>}
              <button type="submit" className={`${control} bg-[#EFA201] text-[#080F26] hover:opacity-90`} disabled={busy || (step === "email" && resendSeconds > 0)}>
                {busy ? "Please wait…" : step === "code" ? "Verify code" : step === "complete" ? "Complete email link" : linking ? "Send linking code" : alreadyMember ? "Send sign-in code" : "Start free"}
              </button>
              {step === "code" && <div className="space-y-2">
                <button type="button" className={secondary} disabled={busy || resendSeconds > 0} onClick={() => void perform("send")}>{resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend code"}</button>
                <button type="button" className={secondary} disabled={busy} onClick={() => { setStep("email"); setCode(""); setMessage(""); setError(""); }}>Use a different email</button>
              </div>}
            </form>
          )}
          {message && <p role="status" className="mt-4 text-sm leading-relaxed text-[#FDF4E0]">{message}</p>}
          {error && <p role="alert" className="mt-4 text-sm leading-relaxed text-[#FFD2AE]">{error}</p>}
          {error && resendSeconds > 0 && <p role="status" className="mt-2 text-xs text-[#B8C2D3]">Try another email code request in {resendSeconds}s.</p>}
          {!configLoading && !config && <button type="button" className={`${secondary} mt-3`} onClick={() => setConfigAttempt(value => value + 1)}>Retry sign-in options</button>}
          <a href={manusUrl} className={`${secondary} mt-5 flex items-center justify-center text-center`}>Continue with Manus</a>
          {config?.canManageEmail && <div className="mt-4 space-y-2 border-t border-[#273A5B] pt-4">
            <p className="text-xs leading-relaxed text-[#B8C2D3]">Owner control: turn off email sign-in without changing existing accounts or sessions.</p>
            <button type="button" className={secondary} disabled={busy || !emailAvailable} onClick={() => void useManusOnly()}>Use Manus only</button>
            {config.authenticated && !config.linkPending && !linkRequested && <button type="button" className={secondary} onClick={() => enterApp()}>Continue to Continuary</button>}
          </div>}
          {config?.googleEnabled && <div className="mt-3">
            {instagramBrowser ? <p className="text-sm leading-relaxed text-[#B8C2D3]">To use Google, open this page in Safari or Chrome using Instagram’s browser menu. Email codes and Manus are available here.</p> : <a href={`/api/continuary-auth/google/start?${new URLSearchParams({ returnTo }).toString()}`} className={`${secondary} flex items-center justify-center`}>Continue with Google</a>}
          </div>}
          <p className="mt-5 text-center text-xs leading-relaxed text-[#B8C2D3]">{AUTH_RATE_COPY}</p>
        </section>
        <nav className="mt-6 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm text-[#B8C2D3]" aria-label="Sign-in help">
          <a className="inline-flex min-h-[44px] items-center underline underline-offset-4" href="/tour">Take the tour</a>
          <a className="inline-flex min-h-[44px] items-center underline underline-offset-4" href="/pricing">See pricing</a>
          <a className="inline-flex min-h-[44px] items-center underline underline-offset-4" href="/privacy">Privacy</a>
          <a className="inline-flex min-h-[44px] items-center underline underline-offset-4" href="/terms">Terms</a>
        </nav>
      </div>
    </main>
  );
}

import {
  useEffect,
  useId,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import WrenPlayer, { type WrenClip } from "@/components/WrenPlayer";
import { PageMeta } from "@/components/PageMeta";
import { WREN_STILLS, WREN_TOUR_MEDIA } from "@/lib/wrenClips";
import {
  TOUR_STEPS,
  TOUR_COPY,
  EMPTY_TOUR_PRACTICE,
  readTourPractice,
  saveTourPractice,
  clearTourPractice,
  type TourStep,
  type TourPractice,
} from "@/lib/tourModel";

const STEP_META: Record<
  TourStep,
  { wren: WrenClip; fallbackStill: keyof typeof WREN_STILLS }
> = {
  intro: {
    wren: WREN_TOUR_MEDIA.intro.clip,
    fallbackStill: WREN_TOUR_MEDIA.intro.fallbackStill,
  },
  morning: {
    wren: "perchedDoc",
    fallbackStill: "siliconeLookingDown",
  },
  reentry: {
    wren: "hoversThread",
    fallbackStill: "siliconeThread",
  },
  evidence: {
    wren: "hoversJournal",
    fallbackStill: "siliconeJournal",
  },
  focus_sessions: {
    wren: "weaving",
    fallbackStill: "siliconeWatching",
  },
  invite: {
    wren: WREN_TOUR_MEDIA.invite.clip,
    fallbackStill: WREN_TOUR_MEDIA.invite.fallbackStill,
  },
};
const amber = "oklch(0.74 0.14 72)";
const copyColor = "oklch(0.75 0.04 240)";
const panelStyle = {
  background: "oklch(0.74 0.14 72 / 0.05)",
  border: "1px solid oklch(0.74 0.14 72 / 0.2)",
};
const primaryStyle = { background: amber, color: "oklch(0.12 0.02 240)" };

export default function TourPage() {
  const { user } = useAuth();
  const [initialPractice] = useState(readTourPractice);
  // Every entry opens Welcome; retained practice never restores tour position.
  const [step, setStep] = useState<TourStep>("intro");
  const [morning, setMorning] = useState<TourPractice>(
    initialPractice ?? EMPTY_TOUR_PRACTICE
  );
  const [morningDone, setMorningDone] = useState(Boolean(initialPractice));
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const idx = TOUR_STEPS.indexOf(step);
  const copy = TOUR_COPY[step];
  const next = () => {
    const target = TOUR_STEPS[idx + 1];
    if (target) setStep(target);
  };
  const prev = () => {
    const target = TOUR_STEPS[idx - 1];
    if (target) setStep(target);
  };

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [step]);

  function submitPractice() {
    if (!saveTourPractice(morning)) {
      setPracticeError(
        "Practice couldn’t be kept in this tab. Try again or continue."
      );
      return;
    }
    setPracticeError(null);
    setMorningDone(true);
  }

  return (
    <>
      <PageMeta
        title="Take the Tour"
        description="A short introduction to Continuary: try a check-in, find your way back, and work alongside Wren. Six optional cards, then your space."
        path="/tour"
      />
      <div
        className="min-h-screen text-white font-sans overflow-x-hidden"
        style={{ background: "oklch(0.09 0.015 240)" }}
      >
        <nav
          aria-label="Tour navigation"
          className="fixed top-0 inset-x-0 z-50 flex items-center justify-between gap-2 px-4 py-3 sm:px-6 sm:py-4 backdrop-blur"
          style={{
            background: "oklch(0.09 0.015 240 / 0.98)",
            borderBottom: "1px solid oklch(0.74 0.14 72 / 0.08)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <img
              src={WREN_STILLS.siliconeLogo}
              alt=""
              className="hidden size-10 object-contain sm:block"
            />
            <span
              className="truncate font-brand text-base tracking-tight sm:text-lg"
              style={{ color: amber }}
            >
              Continuary
            </span>
          </div>
          <Link
            href={user ? "/" : "/sign-in"}
            onClick={() => clearTourPractice()}
            aria-label="Skip tour and open Today"
            className="inline-flex min-h-11 items-center rounded-lg border border-amber-300/30 px-4 text-sm text-amber-100 transition-colors hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
          >
            Skip
          </Link>
        </nav>

        <div
          role="progressbar"
          aria-label="Tour progress"
          aria-valuemin={1}
          aria-valuemax={TOUR_STEPS.length}
          aria-valuenow={idx + 1}
          className="fixed top-[69px] inset-x-0 z-40 h-0.5 sm:top-[73px]"
          style={{ background: "oklch(0.74 0.14 72 / 0.08)" }}
        >
          <div
            className="h-full transition-all duration-300 motion-reduce:transition-none"
            style={{
              width: `${((idx + 1) / TOUR_STEPS.length) * 100}%`,
              background: amber,
            }}
          />
        </div>
        <div
          aria-label="Tour cards"
          className="fixed top-[72px] inset-x-0 z-40 flex justify-center sm:top-[76px]"
          style={{ background: "oklch(0.09 0.015 240 / 0.98)" }}
        >
          {TOUR_STEPS.map((target, index) => (
            <button
              key={target}
              type="button"
              onClick={() => setStep(target)}
              aria-label={`Go to card ${index + 1}: ${TOUR_COPY[target].label}`}
              aria-current={target === step ? "step" : undefined}
              className="flex size-11 items-center justify-center rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
            >
              <span
                className="rounded-full"
                style={{
                  width: index === idx ? 20 : 6,
                  height: 6,
                  background:
                    index === idx
                      ? amber
                      : index < idx
                        ? "oklch(0.74 0.14 72 / 0.5)"
                        : "oklch(0.74 0.14 72 / 0.25)",
                }}
              />
            </button>
          ))}
        </div>

        <main id="main-content" className="mx-auto max-w-3xl px-4 pt-28 pb-36">
          <Fade key={step}>
            <section
              aria-label={copy.label}
              data-tour-step={step}
              className="space-y-6 pt-5"
            >
              {step === "intro" || step === "invite" ? (
                <div className="flex flex-col items-center text-center gap-6">
                  <WrenPlayer
                    clip={STEP_META[step].wren}
                    fallbackStill={STEP_META[step].fallbackStill}
                    size="xl"
                    wrapperClassName={
                      step === "intro"
                        ? "h-[clamp(7rem,17svh,9rem)] w-[clamp(7rem,17svh,9rem)] sm:h-72 sm:w-72"
                        : undefined
                    }
                    stage={false}
                    feather
                    featherDirection={step === "invite" ? "bottom" : "radial"}
                    objectFit="contain"
                    suppressInitialStill
                    showVideoPoster={false}
                    preload="auto"
                  />
                  <div className="space-y-3">
                    <p
                      className="text-xs tracking-widest uppercase"
                      style={{ color: amber }}
                    >
                      {step === "intro"
                        ? "Welcome to Continuary"
                        : "Start free"}
                    </p>
                    <h1
                      className="text-3xl md:text-5xl font-brand leading-tight"
                      style={{ color: amber }}
                    >
                      {copy.title}
                    </h1>
                    <Body paragraphs={copy.body} centered />
                  </div>
                </div>
              ) : (
                <>
                  <Header
                    eyebrow={copy.label}
                    title={copy.title}
                    {...STEP_META[step]}
                  />
                  <Body paragraphs={copy.body} />
                </>
              )}

              {step === "morning" &&
                (!morningDone ? (
                  <form
                    className="space-y-4"
                    onSubmit={event => {
                      event.preventDefault();
                      submitPractice();
                    }}
                    aria-label="Practice morning check-in"
                  >
                    <Field
                      label="What is your primary focus today?"
                      placeholder="e.g. Finish the first draft"
                      value={morning.focus}
                      maxLength={500}
                      onChange={focus =>
                        setMorning(value => ({ ...value, focus }))
                      }
                    />
                    <Field
                      label="What tasks are on your mind?"
                      placeholder="e.g. Write a paragraph · Review a proposal"
                      value={morning.tasks}
                      maxLength={2000}
                      onChange={tasks =>
                        setMorning(value => ({ ...value, tasks }))
                      }
                      multiline
                    />
                    <fieldset className="space-y-2">
                      <legend className="text-sm" style={{ color: copyColor }}>
                        Energy this morning
                      </legend>
                      <div className="flex flex-wrap gap-2">
                        {(["Low", "Moderate", "High"] as const).map(energy => (
                          <button
                            key={energy}
                            type="button"
                            aria-pressed={morning.energy === energy}
                            onClick={() =>
                              setMorning(value => ({ ...value, energy }))
                            }
                            className="min-h-11 rounded-lg border px-4 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
                            style={{
                              borderColor:
                                morning.energy === energy
                                  ? amber
                                  : "oklch(0.74 0.14 72 / 0.25)",
                              color:
                                morning.energy === energy ? amber : copyColor,
                              background:
                                morning.energy === energy
                                  ? "oklch(0.74 0.14 72 / 0.15)"
                                  : "transparent",
                            }}
                          >
                            {energy}
                          </button>
                        ))}
                      </div>
                    </fieldset>
                    {practiceError && (
                      <p role="alert" className="text-sm text-amber-100">
                        {practiceError}
                      </p>
                    )}
                    <button
                      type="submit"
                      disabled={!morning.focus.trim()}
                      className="min-h-11 w-full rounded-xl px-4 py-3 font-semibold disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
                      style={primaryStyle}
                    >
                      Try morning check-in
                    </button>
                  </form>
                ) : (
                  <div
                    className="rounded-xl p-5 space-y-4"
                    style={panelStyle}
                    data-tour-practice
                  >
                    <p className="text-sm font-medium" style={{ color: amber }}>
                      Practice response · Wren
                    </p>
                    <p
                      className="leading-relaxed break-words"
                      style={{ color: copyColor }}
                    >
                      Your focus is here:{" "}
                      <span className="text-white">{morning.focus}</span>. Start
                      with a small part of it. The rest can wait.
                    </p>
                    <dl
                      className="space-y-3 text-sm break-words"
                      style={{ color: copyColor }}
                    >
                      <div>
                        <dt className="font-medium text-white">Focus</dt>
                        <dd className="whitespace-pre-wrap">{morning.focus}</dd>
                      </div>
                      {morning.tasks && (
                        <div>
                          <dt className="font-medium text-white">Tasks</dt>
                          <dd className="whitespace-pre-wrap">
                            {morning.tasks}
                          </dd>
                        </div>
                      )}
                      {morning.energy && (
                        <div>
                          <dt className="font-medium text-white">Energy</dt>
                          <dd>{morning.energy}</dd>
                        </div>
                      )}
                    </dl>
                    <button
                      type="button"
                      onClick={() => {
                        setMorningDone(false);
                        setPracticeError(null);
                      }}
                      className="min-h-11 rounded-lg px-2 text-sm underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
                      style={{ color: amber }}
                    >
                      Edit practice
                    </button>
                  </div>
                ))}

              {(step === "reentry" || step === "evidence") && (
                <div className="rounded-2xl p-5 space-y-4" style={panelStyle}>
                  {TOUR_COPY[step].lines.map(line => (
                    <p
                      key={line}
                      className="text-base leading-relaxed"
                      style={{ color: copyColor }}
                    >
                      {line}
                    </p>
                  ))}
                </div>
              )}

              {step === "invite" ? (
                <div className="space-y-6 text-center">
                  <div
                    className="grid gap-3 sm:grid-cols-2 max-w-md mx-auto"
                    aria-label="Founding monthly prices"
                  >
                    <div className="rounded-xl p-4" style={panelStyle}>
                      <p className="text-sm text-white/80">Pro</p>
                      <p
                        className="text-2xl font-semibold"
                        style={{ color: amber }}
                      >
                        $4.99
                        <span className="text-sm font-normal text-white/60">
                          {" "}
                          / month
                        </span>
                      </p>
                    </div>
                    <div className="rounded-xl p-4" style={panelStyle}>
                      <p className="text-sm text-white/80">Keeper</p>
                      <p
                        className="text-2xl font-semibold"
                        style={{ color: amber }}
                      >
                        $9.99
                        <span className="text-sm font-normal text-white/60">
                          {" "}
                          / month
                        </span>
                      </p>
                    </div>
                  </div>
                  <Link
                    href={user ? "/" : "/sign-in"}
                    onClick={() => clearTourPractice()}
                    className="inline-flex min-h-11 items-center rounded-xl px-8 py-3 font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
                    style={primaryStyle}
                  >
                    {user ? "Start in Today →" : "Start free"}
                  </Link>
                  <div
                    className="flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm"
                    style={{ color: amber }}
                  >
                    <Link
                      href="/pricing"
                      className="inline-flex min-h-11 items-center underline underline-offset-4"
                    >
                      See pricing
                    </Link>
                    <Link
                      href="/welcome#app-guide"
                      className="inline-flex min-h-11 items-center underline underline-offset-4"
                    >
                      Explore the app guide
                    </Link>
                  </div>
                  <button
                    type="button"
                    onClick={prev}
                    className="min-h-11 px-3 text-sm text-white/70"
                  >
                    ← Back
                  </button>
                </div>
              ) : (
                <Nav
                  onPrev={idx > 0 ? prev : undefined}
                  onNext={next}
                  nextLabel={step === "intro" ? "Try one thing" : "Continue"}
                />
              )}
            </section>
          </Fade>
        </main>

        <div
          className="fixed bottom-0 inset-x-0 z-40 flex justify-center px-4 py-3 pointer-events-none"
          style={{
            background: "oklch(0.09 0.015 240 / 0.98)",
            paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
          }}
        >
          <p
            data-tour-counter
            aria-live="polite"
            className="text-center text-xs text-white/65"
          >
            {idx + 1} / {TOUR_STEPS.length} · {copy.label}
          </p>
        </div>
      </div>
    </>
  );
}

function Fade({ children }: { children: ReactNode }) {
  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-300 motion-reduce:animate-none">
      {children}
    </div>
  );
}
function Body({
  paragraphs,
  centered = false,
}: {
  paragraphs: readonly string[];
  centered?: boolean;
}) {
  return (
    <div
      data-tour-body
      className={`space-y-3 text-base leading-relaxed${centered ? " max-w-xl mx-auto" : ""}`}
      style={{ color: copyColor }}
    >
      {paragraphs.map(paragraph => (
        <p key={paragraph}>{paragraph}</p>
      ))}
    </div>
  );
}
function Header({
  eyebrow,
  title,
  wren,
  fallbackStill,
}: {
  eyebrow: string;
  title: string;
  wren: WrenClip;
  fallbackStill: keyof typeof WREN_STILLS;
}) {
  return (
    <div className="flex flex-col items-center gap-3 text-center sm:flex-row sm:items-start sm:gap-5 sm:text-left">
      <WrenPlayer
        clip={wren}
        fallbackStill={fallbackStill}
        size="sm"
        stage={false}
        feather
        objectFit="contain"
        suppressInitialStill
        showVideoPoster={false}
        preload="auto"
      />
      <div className="space-y-1">
        <p
          className="text-xs tracking-widest uppercase"
          style={{ color: amber }}
        >
          {eyebrow}
        </p>
        <h1
          className="text-2xl md:text-3xl font-brand leading-snug"
          style={{ color: amber }}
        >
          {title}
        </h1>
      </div>
    </div>
  );
}
function Field({
  label,
  placeholder,
  value,
  onChange,
  multiline = false,
  maxLength,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  maxLength: number;
}) {
  const id = useId();
  const style: CSSProperties = {
    width: "100%",
    background: "oklch(0.12 0.02 240 / 0.6)",
    border: "1px solid oklch(0.74 0.14 72 / 0.25)",
    borderRadius: "0.75rem",
    padding: "0.75rem 1rem",
    color: "oklch(0.85 0.04 240)",
    fontSize: "1rem",
    resize: "vertical",
  };
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm" style={{ color: copyColor }}>
        {label}
      </label>
      {multiline ? (
        <textarea
          id={id}
          rows={3}
          style={{ ...style, minHeight: 96 }}
          placeholder={placeholder}
          value={value}
          maxLength={maxLength}
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <input
          id={id}
          type="text"
          style={style}
          placeholder={placeholder}
          value={value}
          maxLength={maxLength}
          onChange={event => onChange(event.target.value)}
        />
      )}
    </div>
  );
}
function Nav({
  onPrev,
  onNext,
  nextLabel,
}: {
  onPrev?: () => void;
  onNext: () => void;
  nextLabel: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
      {onPrev ? (
        <button
          type="button"
          onClick={onPrev}
          className="min-h-11 rounded-lg px-3 text-sm text-white/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300"
        >
          ← Back
        </button>
      ) : (
        <span />
      )}
      <button
        type="button"
        onClick={onNext}
        className="min-h-11 rounded-xl px-6 py-2.5 font-semibold text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
        style={primaryStyle}
      >
        {nextLabel} →
      </button>
    </div>
  );
}

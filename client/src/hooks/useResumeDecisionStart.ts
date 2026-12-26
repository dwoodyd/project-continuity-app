import { useLocation } from "wouter";
import type { ResumeDecisionInput } from "@/components/ResumePointCards";
import { trpc } from "@/lib/trpc";

/** All chooser surfaces use the same confirmed-start and first-action handoff. */
export function useResumeDecisionStart() {
  const [, navigate] = useLocation();
  const utils = trpc.useUtils();
  const startDecision = trpc.threads.startFromDecision.useMutation();

  return async (input: ResumeDecisionInput): Promise<void> => {
    const { nameFirstAction, ...decisionInput } = input;
    try {
      const result = await startDecision.mutateAsync(decisionInput);
      void utils.threads.getDecisionHistory.invalidate();
      navigate(`/resume-point?thread=${encodeURIComponent(result.startedSlug)}${nameFirstAction ? "&nameAction=1" : ""}`);
    } catch (error) {
      if ((error as { data?: { code?: string } }).data?.code === "CONFLICT") {
        void utils.threads.getFocusContext.invalidate();
        void utils.threads.list.invalidate();
      }
      throw error;
    }
  };
}

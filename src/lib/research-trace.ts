import { sendResearchLog } from "./app-health";
import { createResearchTrace, MAX_RESEARCH_TRACE_EVENTS } from "./research-trace-core";

export * from "./research-trace-core";

const pageTraceId =
  typeof window !== "undefined" && typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "";
const pageTrace = createResearchTrace(
  () => (typeof window === "undefined" ? "" : window.location.search),
  undefined,
  MAX_RESEARCH_TRACE_EVENTS,
  (event, traceId, trafficLabel) => sendResearchLog(event, traceId, trafficLabel),
  pageTraceId,
);

export const recordResearchEvent = pageTrace.record;
export const getResearchTrace = pageTrace.getSnapshot;
export const subscribeResearchTrace = pageTrace.subscribe;

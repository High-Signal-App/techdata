import type { Claim } from "./index";

export function speakerLabel(claim: Pick<Claim, "attributionStatus" | "personName">): string {
  return claim.attributionStatus === "verified_speaker" && claim.personName ? claim.personName : "unverified speaker";
}

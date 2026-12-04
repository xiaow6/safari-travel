/**
 * Approval-role lookup for the route_approval agent tool and for trips saved
 * before approval workflows existed. The rules live in one place,
 * lib/org/approval-policy.ts, shared with trip route resolution.
 */
export { approverForRole, type ApproverRole } from "../org/approval-policy";

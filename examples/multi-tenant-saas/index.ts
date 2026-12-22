// A multi-tenant support desk where an AI agent handles tickets and refunds.
// Run it with `pnpm start` (Node 22.18+).
//
// Shows conditions (ownership, assignment, refund limits from tool input),
// an async lookup, a high-priority guardrail, a global resource type, and a
// broken condition failing closed.
import assert from "node:assert/strict";
import {
  createPermissionEngine,
  isOwner,
  toPublicDecision,
  type AuthorizationRequest,
  type ConditionContext,
  type Decision,
  type Principal,
} from "@prazzol/agent-fence";

// --- Pretend data layer -----------------------------------------------------

const teams = new Map([
  ["sam", "billing"],
  ["sue", "billing"],
  ["tom", "shipping"],
]);

/** Simulates a database lookup. */
async function teamOf(userId: string): Promise<string | undefined> {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return teams.get(userId);
}

/** Simulates a fraud service that is currently down. */
function fraudServiceCheck(): Promise<boolean> {
  return Promise.reject(new Error("fraud service unavailable"));
}

/** Reads the refund amount from untrusted tool input. Returns undefined if it is not a positive number. */
function refundAmount(input: unknown): number | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const amount = (input as { amount?: unknown }).amount;
  return typeof amount === "number" && Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

const amountAtMost = (limit: number) => ({ input }: ConditionContext) => {
  const amount = refundAmount(input);
  return amount !== undefined && amount <= limit;
};

const amountBetween = (low: number, high: number) => ({ input }: ConditionContext) => {
  const amount = refundAmount(input);
  return amount !== undefined && amount > low && amount <= high;
};

// --- Policies ---------------------------------------------------------------

const errors: string[] = [];

const permissions = createPermissionEngine({
  policies: [
    // Guardrail: suspended accounts can do nothing. Priority 100 beats every
    // default-priority allow below.
    {
      id: "suspended-accounts",
      action: "*",
      effect: "deny",
      roles: "*",
      priority: 100,
      when: ({ principal }) => principal.attributes?.["suspended"] === true,
    },

    // Tickets
    { id: "customers-read-own-tickets", action: "ticket.read", effect: "allow", roles: ["customer"], when: isOwner("customerId") },
    { id: "staff-read-tickets", action: "ticket.read", effect: "allow", roles: ["agent", "supervisor"] },
    { id: "agents-update-assigned", action: "ticket.update", effect: "allow", roles: ["agent"], when: isOwner("assigneeId") },
    {
      id: "supervisors-reassign-own-team",
      action: "ticket.reassign",
      effect: "allow",
      roles: ["supervisor"],
      // Async: looks up both teams. Times out (and denies) after conditionTimeoutMs.
      when: async ({ principal, resource }) => {
        const [mine, ticketTeam] = await Promise.all([teamOf(principal.id), Promise.resolve(resource.attributes?.["team"])]);
        return mine !== undefined && mine === ticketTeam;
      },
    },

    // Refunds: limits come from the untrusted tool input. That is fine for
    // amounts; it would never be fine for identity.
    { id: "agents-small-refunds", action: "refund.create", effect: "allow", roles: ["agent"], when: amountAtMost(100) },
    { id: "agents-medium-refunds-need-approval", action: "refund.create", effect: "require_approval", roles: ["agent"], when: amountBetween(100, 1000) },
    { id: "supervisors-refunds", action: "refund.create", effect: "allow", roles: ["supervisor"], when: amountAtMost(1000) },

    // Gift cards depend on a fraud service. If it fails, the request is
    // denied with policy_error rather than allowed.
    { id: "gift-cards-need-fraud-check", action: "giftcard.issue", effect: "allow", roles: ["agent"], when: fraudServiceCheck },

    // Knowledge-base articles belong to no tenant.
    { id: "everyone-reads-kb", action: "kb.read", effect: "allow", roles: "*" },
  ],
  globalResourceTypes: ["kb_article"],
  conditionTimeoutMs: 500,
  onConditionError: (error) => {
    errors.push(`${error.policyId}: ${error.failure}`);
  },
});

// --- Who is asking (from YOUR auth, never from the model) -------------------

const tenant = "acme";
const sam: Principal = { id: "sam", tenantId: tenant, roles: ["agent"] };
const sue: Principal = { id: "sue", tenantId: tenant, roles: ["supervisor"] };
const cara: Principal = { id: "cara", tenantId: tenant, roles: ["customer"] };
const suspendedSue: Principal = { ...sue, attributes: { suspended: true } };

const ticket = (attributes: Record<string, unknown>, tenantId = tenant) => ({
  type: "ticket",
  id: "t_100",
  tenantId,
  attributes,
});
const order = { type: "order", id: "o_9", tenantId: tenant };

// --- Scenarios --------------------------------------------------------------

const scenarios: { label: string; request: AuthorizationRequest; expected: Decision["effect"] }[] = [
  { label: "Customer reads their own ticket", request: { action: "ticket.read", principal: cara, resource: ticket({ customerId: "cara" }) }, expected: "allow" },
  { label: "Customer reads someone else's ticket", request: { action: "ticket.read", principal: cara, resource: ticket({ customerId: "dan" }) }, expected: "deny" },
  { label: "Agent reads a ticket in another tenant", request: { action: "ticket.read", principal: sam, resource: ticket({}, "globex") }, expected: "deny" },
  { label: "Agent updates a ticket assigned to them", request: { action: "ticket.update", principal: sam, resource: ticket({ assigneeId: "sam" }) }, expected: "allow" },
  { label: "Agent updates a ticket assigned to someone else", request: { action: "ticket.update", principal: sam, resource: ticket({ assigneeId: "tom" }) }, expected: "deny" },
  { label: "Supervisor reassigns a billing ticket (async team lookup)", request: { action: "ticket.reassign", principal: sue, resource: ticket({ team: "billing" }) }, expected: "allow" },
  { label: "Supervisor reassigns a shipping ticket", request: { action: "ticket.reassign", principal: sue, resource: ticket({ team: "shipping" }) }, expected: "deny" },
  { label: "Agent refunds $40", request: { action: "refund.create", principal: sam, resource: order, input: { amount: 40 } }, expected: "allow" },
  { label: "Agent refunds $400", request: { action: "refund.create", principal: sam, resource: order, input: { amount: 400 } }, expected: "require_approval" },
  { label: "Agent refunds $4,000", request: { action: "refund.create", principal: sam, resource: order, input: { amount: 4000 } }, expected: "deny" },
  { label: "Model sends a non-numeric amount", request: { action: "refund.create", principal: sam, resource: order, input: { amount: "40" } }, expected: "deny" },
  { label: "Supervisor refunds $900", request: { action: "refund.create", principal: sue, resource: order, input: { amount: 900 } }, expected: "allow" },
  { label: "Suspended supervisor refunds $10 (priority 100 guardrail)", request: { action: "refund.create", principal: suspendedSue, resource: order, input: { amount: 10 } }, expected: "deny" },
  { label: "Agent issues a gift card while the fraud service is down", request: { action: "giftcard.issue", principal: sam, resource: order }, expected: "deny" },
  { label: "Customer reads a global KB article", request: { action: "kb.read", principal: cara, resource: { type: "kb_article", id: "kb_1" } }, expected: "allow" },
];

for (const { label, request, expected } of scenarios) {
  const decision = await permissions.authorize(request);
  assert.equal(decision.effect, expected, label);
  const shown = JSON.stringify(toPublicDecision(decision));
  console.log(`${decision.effect.padEnd(16)} ${label}\n${" ".repeat(17)}${shown}`);
}

assert.deepEqual(errors, ["gift-cards-need-fraud-check: threw"]);
console.log(`\nCondition errors reported to onConditionError: ${errors.join(", ")}`);

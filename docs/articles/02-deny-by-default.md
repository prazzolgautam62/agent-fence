# Deny by default for agent tools

*Draft.*

Most authorization bugs are not wrong rules. They are missing rules: a new tool that
nobody wrote a policy for, a role nobody expected, a field that was `undefined` and fell
through to "allowed". Agents add more of these, because they call tools in combinations
nobody tested.

Deny by default is the rule that turns those gaps into refusals instead of incidents.

## What it means in practice

1. **No matching policy means deny.** A new tool is unusable until someone writes a policy
   for it. That is annoying for a day and saves you a breach.
2. **Anything malformed means deny.** A missing principal, an empty tenant, a role list
   that is not a list. The engine does not guess.
3. **Errors mean deny.** A condition that throws, times out, or returns `"yes"` instead of
   `true` denies the whole request, not just its own policy. A crashing check must never
   be the reason something was allowed.
4. **Explicit denies win.** Within a priority level, deny beats require-approval beats
   allow, so a guardrail cannot be undone by a broad allow added later.
5. **Unknown configuration is an error.** A typo such as `rateLimt` in a policy, or a key
   from a newer version, fails at startup. Silently ignoring it would mean a restriction
   you believe in does nothing.

```ts
const engine = createPermissionEngine({
  policies: [
    { id: "no-balance-edits", action: "leave.balance.update", effect: "deny", roles: "*", priority: 100 },
    { id: "managers-read", action: "leave.balance.read", effect: "allow", roles: ["manager"] },
  ],
});
// Anything not listed above: { effect: "deny", reason: "no_matching_policy" }
```

## Reason codes, not stack traces

Every decision carries a stable reason code: `no_matching_policy`, `denied_by_policy`,
`tenant_mismatch`, `policy_error`. Log them, alert on spikes, and show them to the
model so it can explain the refusal instead of retrying. Keep policy ids and internals
out of what the model sees.

## The cost

Deny by default makes the first version of a feature slower to ship: you write the
policy before the tool works. In exchange, "what can this agent do?" has a short answer
you can read, review, and test, which is the list of allow policies.

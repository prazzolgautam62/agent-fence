// A scripted walkthrough of the HR demo over HTTP: what each user asks the
// agent, what the guard decides, and what ends up in the audit log.
//
//   node demo.ts
import assert from "node:assert/strict";
import { startDemo, toolOutput } from "./client.ts";

const demo = await startDemo();
const say = (who: string, text: string) => {
  console.log(`\n${who.padEnd(6)} > ${text}`);
};
const show = (value: unknown) => {
  console.log(`         ${JSON.stringify(value)}`);
};

try {
  say("alice", "what is my balance");
  show(toolOutput(await demo.chat("demo-alice", "what is my balance")));

  say("alice", "what is the balance of arjun");
  show(toolOutput(await demo.chat("demo-alice", "what is the balance of arjun")));

  say("mike", "what is the balance of alice   (manager, other tenant)");
  show(toolOutput(await demo.chat("demo-mike", "what is the balance of alice")));

  say("alice", "set balance of alice to 99");
  show(toolOutput(await demo.chat("demo-alice", "set balance of alice to 99")));

  say("alice", "request 3 days from 2027-01-10");
  const pending = toolOutput(await demo.chat("demo-alice", "request 3 days from 2027-01-10"));
  const approvalId = String(pending["approvalId"]);
  show({ status: pending["status"], approvalId });

  console.log("\nmaria  GET /approvals");
  show((await demo.get("demo-maria", "/approvals")).body);

  console.log(`\nalice  POST /approvals/${approvalId}/approve   (self-approval)`);
  show((await demo.post("demo-alice", `/approvals/${approvalId}/approve`)).body);

  console.log(`\nmaria  POST /approvals/${approvalId}/approve`);
  show((await demo.post("demo-maria", `/approvals/${approvalId}/approve`)).body);

  say("alice", `request 10 days from 2027-01-10 approval ${approvalId}   (changed payload)`);
  show(toolOutput(await demo.chat("demo-alice", `request 10 days from 2027-01-10 approval ${approvalId}`)));

  say("alice", `request 3 days from 2027-01-10 approval ${approvalId}`);
  const booked = toolOutput(await demo.chat("demo-alice", `request 3 days from 2027-01-10 approval ${approvalId}`));
  show(booked);
  assert.equal(booked["booked"], true);

  say("alice", `request 3 days from 2027-01-10 approval ${approvalId}   (replay)`);
  show(toolOutput(await demo.chat("demo-alice", `request 3 days from 2027-01-10 approval ${approvalId}`)));

  console.log("\nAudit log for acme (as maria):");
  const events = (await demo.get<{ type: string; principalId?: string; action?: string; reason?: string }[]>("demo-maria", "/audit")).body;
  for (const event of events) {
    console.log(`  ${event.type.padEnd(20)} ${(event.principalId ?? "").padEnd(6)} ${(event.action ?? "").padEnd(22)} ${event.reason ?? ""}`);
  }
} finally {
  await demo.close();
}

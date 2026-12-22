// The HR domain: tenants, users, leave balances, policies, the guard, and the
// agent's tools. Everything is in memory and fake: tokens are demo strings,
// not credentials.
import {
  createGuard,
  createPermissionEngine,
  isOwner,
  type Guard,
  type Policy,
  type Principal,
  type Resource,
} from "@prazzol/agent-fence";
import { guardToolExecute } from "@prazzol/agent-fence/ai-sdk";
import {
  createMemoryApprovalStore,
  createMemoryAuditSink,
  type MemoryApprovalStore,
  type MemoryAuditSink,
} from "@prazzol/agent-fence/testing";
import { tool } from "ai";
import { z } from "zod";

export interface User extends Principal {
  readonly name: string;
}

/** Fake bearer tokens for the demo. Two tenants, each with an employee and a manager. */
export const USERS: Readonly<Record<string, User>> = {
  "demo-alice": { id: "alice", name: "Alice", tenantId: "acme", roles: ["employee"] },
  "demo-arjun": { id: "arjun", name: "Arjun", tenantId: "acme", roles: ["employee"] },
  "demo-maria": { id: "maria", name: "Maria", tenantId: "acme", roles: ["employee", "manager"] },
  "demo-bob": { id: "bob", name: "Bob", tenantId: "globex", roles: ["employee"] },
  "demo-mike": { id: "mike", name: "Mike", tenantId: "globex", roles: ["employee", "manager"] },
};

export const policies: Policy[] = [
  // Guardrail: leave balances change only through approved leave requests.
  { id: "no-balance-edits", action: "leave.balance.update", effect: "deny", roles: "*", priority: 100 },
  { id: "read-own-balance", action: "leave.balance.read", effect: "allow", roles: ["employee"], when: isOwner("employeeId") },
  { id: "managers-read-team", action: "leave.balance.read", effect: "allow", roles: ["manager"] },
  {
    id: "leave-needs-manager",
    action: "leave.request.create",
    effect: "require_approval",
    roles: ["employee"],
    // Employees request leave for themselves only.
    when: isOwner("employeeId"),
    approval: { approverRoles: ["manager"], ttlMs: 7 * 24 * 60 * 60 * 1000 },
  },
];

interface Employee {
  readonly id: string;
  readonly tenantId: string;
  leaveDays: number;
  readonly booked: { startDate: string; days: number }[];
}

export interface HrApp {
  readonly guard: Guard;
  readonly approvals: MemoryApprovalStore;
  readonly audit: MemoryAuditSink;
  readonly employees: ReadonlyMap<string, Employee>;
  readonly tools: ReturnType<typeof createTools>;
}

/** The employee as a resource. The tenant comes from the HR database, never from the model. */
function employeeResource(employees: ReadonlyMap<string, Employee>, employeeId: string): Resource {
  const employee = employees.get(employeeId);
  return {
    type: "employee",
    id: employeeId,
    // An unknown employee gets a tenant nobody belongs to, so the call is denied.
    tenantId: employee?.tenantId ?? "unknown",
    attributes: { employeeId },
  };
}

const userContext = z.object({ user: z.custom<User>() });

function createTools(guard: Guard, employees: Map<string, Employee>) {
  const principal = (options: { context: { user: User } }) => options.context.user;
  // Generic, so each tool keeps its own argument type.
  const resource = <T extends { employeeId: string }>(input: T) => employeeResource(employees, input.employeeId);

  return {
    getLeaveBalance: tool({
      description: "Get the number of leave days an employee has left.",
      inputSchema: z.object({ employeeId: z.string().describe("The employee's id, for example alice") }),
      contextSchema: userContext,
      execute: guardToolExecute(
        { guard, action: "leave.balance.read", principal, resource },
        (input) => ({ employeeId: input.employeeId, leaveDays: employees.get(input.employeeId)?.leaveDays ?? 0 }),
      ),
    }),

    requestLeave: tool({
      description:
        "Request leave for an employee. Needs a manager's approval: the first call returns an approval id. " +
        "After the user says it was approved, call again with the same arguments and the approvalId.",
      inputSchema: z.object({
        employeeId: z.string(),
        startDate: z.string().describe("ISO date, for example 2027-01-10"),
        days: z.number().int().positive(),
        approvalId: z.string().optional().describe("Only after a manager approved the request"),
      }),
      contextSchema: userContext,
      execute: guardToolExecute(
        {
          guard,
          action: "leave.request.create",
          principal,
          resource,
          // The approval binds the request itself, not the id the agent passes back.
          input: ({ approvalId, ...request }) => request,
          approvalId: (input) => input.approvalId,
        },
        (input) => {
          const employee = employees.get(input.employeeId);
          if (employee === undefined || employee.leaveDays < input.days) {
            return { booked: false, reason: "not enough leave days" };
          }
          employee.leaveDays -= input.days;
          employee.booked.push({ startDate: input.startDate, days: input.days });
          return { booked: true, startDate: input.startDate, days: input.days, leaveDaysLeft: employee.leaveDays };
        },
      ),
    }),

    adjustLeaveBalance: tool({
      description: "Set an employee's leave balance directly.",
      inputSchema: z.object({ employeeId: z.string(), leaveDays: z.number().int() }),
      contextSchema: userContext,
      execute: guardToolExecute({ guard, action: "leave.balance.update", principal, resource }, (input) => {
        // Never reached: the no-balance-edits guardrail denies every call.
        const employee = employees.get(input.employeeId);
        if (employee !== undefined) employee.leaveDays = input.leaveDays;
        return { updated: true };
      }),
    }),
  };
}

export function createHrApp(): HrApp {
  const employees = new Map<string, Employee>(
    Object.values(USERS).map((user) => [user.id, { id: user.id, tenantId: user.tenantId, leaveDays: 12, booked: [] }]),
  );
  const approvals = createMemoryApprovalStore();
  const audit = createMemoryAuditSink();
  const guard = createGuard({ engine: createPermissionEngine({ policies }), approvals, audit });
  return { guard, approvals, audit, employees, tools: createTools(guard, employees) };
}

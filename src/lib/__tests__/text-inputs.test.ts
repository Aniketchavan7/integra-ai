import assert from "node:assert/strict";
import test from "node:test";

import {
  agentsInsertSchema,
  agentsUpdateSchema,
} from "@/modules/agents/schemas";
import {
  meetingsInsertSchema,
  meetingsUpdateSchema,
} from "@/modules/meetings/schemas";
import { agentUpdateFields, meetingUpdateFields } from "../update-fields";

const agent = {
  id: "a",
  name: "Guide",
  instructions: "Listen.\n  Then respond.",
};
const meeting = { id: "m", name: "Team  sync", agentId: "a" };

for (const [action, agents, meetings] of [
  ["create", agentsInsertSchema, meetingsInsertSchema],
  ["update", agentsUpdateSchema, meetingsUpdateSchema],
] as const) {
  test(`${action} rejects blank required text`, () => {
    for (const blank of ["", "   ", "\n\t\u00a0"]) {
      assert.equal(agents.safeParse({ ...agent, name: blank }).success, false);
      assert.equal(
        agents.safeParse({ ...agent, instructions: blank }).success,
        false,
      );
      assert.equal(
        meetings.safeParse({ ...meeting, name: blank }).success,
        false,
      );
    }
  });

  test(`${action} preserves internal formatting and already valid text`, () => {
    assert.deepEqual(
      agents.parse({
        ...agent,
        name: "  Guide ",
        instructions: `\n${agent.instructions}  `,
      }),
      agents.parse(agent),
    );
    assert.deepEqual(
      meetings.parse({
        ...meeting,
        name: " Team  sync\t",
        agenda: "  A\n  B ",
      }),
      meetings.parse({ ...meeting, agenda: "A\n  B" }),
    );
  });

  test(`${action} validates agenda length after trimming`, () => {
    const limit = "a".repeat(4000);
    assert.equal(
      meetings.parse({ ...meeting, agenda: ` ${limit}\n` }).agenda,
      limit,
    );
    assert.equal(
      meetings.safeParse({ ...meeting, agenda: limit + "a" }).success,
      false,
    );
  });
}

test("meeting update distinguishes omitted agendas from explicit clears", () => {
  const fields = (agenda?: string | null) =>
    meetingUpdateFields(
      meetingsUpdateSchema.parse({ ...meeting, agenda }),
      false,
    );

  assert.equal("agenda" in fields(), false);
  assert.equal(fields(null).agenda, null);
  assert.equal(fields(" \t ").agenda, null);
  assert.equal(fields("  Review  ").agenda, "Review");
});

test("agent update writes trimmed text and preserves voice", () => {
  const input = agentsUpdateSchema.parse({
    ...agent,
    name: " Guide ",
    instructions: " Help ",
    voice: "echo",
  });
  const now = new Date();
  assert.deepEqual(agentUpdateFields(input, now), {
    name: "Guide",
    instructions: "Help",
    voice: "echo",
    updatedAt: now,
  });
});

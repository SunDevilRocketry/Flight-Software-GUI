import { describe, expect, it } from "vitest";

import { parseSequenceChangedMessage } from "@/hooks/SSE/sseLiquids";

const sequenceChangedMessage = {
  origin: "LQD-DAQ",
  version: "1.0",
  timestamp: 1_796_500_000,
  messageType: "sequence-changed",
  payload: { filename: "short_fire" },
};

describe("liquids sequence-change SSE", () => {
  it("extracts a valid changed sequence filename from an SSE message", () => {
    expect(parseSequenceChangedMessage(JSON.stringify(sequenceChangedMessage))).toBe("short_fire");
  });

  it("ignores messages from other origins and malformed payloads", () => {
    expect(parseSequenceChangedMessage({
      ...sequenceChangedMessage,
      origin: "OTHER",
    })).toBeNull();
    expect(parseSequenceChangedMessage({
      ...sequenceChangedMessage,
      payload: {},
    })).toBeNull();
  });
});

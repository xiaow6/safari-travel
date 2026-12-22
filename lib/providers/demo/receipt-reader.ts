/**
 * Local stand-in for a receipt reader (round 11 Y4). Deterministic and
 * offline: by default it reads nothing, so every field is typed by hand.
 * Tests (or a scripted demonstration) may register readings for exact
 * documents by their SHA-256; any other document still reads nothing.
 * No external service, no credentials.
 */
import type { ReceiptReader, ReceiptReadFields } from "../types";

export const NOTHING_READ_NOTE = "No receipt reader is connected, so nothing was read from the document. Enter the details by hand.";

export function createDemoReceiptReader(opts: { fixtures?: ReadonlyMap<string, ReceiptReadFields> } = {}): ReceiptReader {
  const fixtures = opts.fixtures ?? new Map<string, ReceiptReadFields>();
  return {
    name: "local-none",
    async read(input) {
      const fields = fixtures.get(input.sha256);
      return fields
        ? { reader: "local-fixture", fields: structuredClone(fields), note: "Read by the local example reader (fixed example values). Check every value before saving." }
        : { reader: "local-none", fields: {}, note: NOTHING_READ_NOTE };
    },
  };
}

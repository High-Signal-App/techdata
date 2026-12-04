import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { MAX_PINS, type PinnedItem, pinKey } from "../src/lib/compare.ts";
import { MAX_PIN_TRANSFER_BYTES, PIN_TRANSFER_FILENAME, parsePinTransfer } from "../src/lib/pin-transfer.ts";
import { workbenchRecordRef } from "../src/lib/workbench-comparison.ts";

const tray = z
  .string()
  .min(1)
  .max(MAX_PIN_TRANSFER_BYTES)
  .describe("The JSON text from export pins or a previous tool result.");
const input = z
  .strictObject({
    action: z.enum(["list", "pin", "unpin"]),
    tray,
    records: z.array(workbenchRecordRef).min(1).max(8).optional().describe("Exact records for the pin action."),
    keys: z
      .array(z.string().min(1).max(MAX_PIN_TRANSFER_BYTES))
      .min(1)
      .max(MAX_PINS)
      .optional()
      .describe("Exact keys returned by list or pin for the unpin action."),
  })
  .refine(
    ({ action, records, keys }) => Boolean(records) === (action === "pin") && Boolean(keys) === (action === "unpin"),
  );
type LookupPin = (record: z.infer<typeof workbenchRecordRef>, signal: AbortSignal) => Promise<PinnedItem>;

export const workbenchTrayTool: Tool = {
  name: "edit_techdata_compare_tray",
  description:
    "List, pin or unpin records in a copy of a TechData browser compare tray. Start with export pins on /compare/. The tool returns JSON to review and explicitly import in the browser. Existing capture snapshots are preserved. Pin uses exact public records, and unpin uses exact keys from the tray.",
  inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
};

function failure(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

export async function editWorkbenchTray(
  args: unknown,
  lookup: LookupPin,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const parsed = input.safeParse(args);
  if (!parsed.success) return failure("Supply a compare tray file and valid list, pin or unpin arguments.");
  const operation = parsed.data;
  const file = parsePinTransfer(operation.tray);
  if (!file) return failure("Export a valid TechData compare tray from the browser.");
  let pins = file.pins;
  signal.throwIfAborted();

  if (operation.records) {
    let added: PinnedItem[];
    try {
      added = await Promise.all(operation.records.map((record) => lookup(record, signal)));
    } catch {
      signal.throwIfAborted();
      return failure("One or more exact records are unavailable with source evidence. The tray was not edited.");
    }
    signal.throwIfAborted();
    const byKey = new Map(pins.map((pin) => [pinKey(pin), pin]));
    for (const pin of added) {
      const key = pinKey(pin);
      if (!byKey.has(key)) byKey.set(key, file.base.find((old) => pinKey(old) === key) ?? pin);
    }
    if (byKey.size > MAX_PINS) return failure("The tray is full. Unpin a record before adding another.");
    pins = [...byKey.values()];
  } else if (operation.keys) {
    const keys = new Set(operation.keys);
    const remaining = pins.filter((pin) => !keys.has(pinKey(pin)));
    if (pins.length - remaining.length !== keys.size)
      return failure("One or more pin keys are missing from this tray.");
    pins = remaining;
  }

  const trayJson = JSON.stringify({ ...file, pins });
  if (!parsePinTransfer(trayJson)) return failure("The edited tray exceeds the transfer size limit.");
  const data = {
    filename: PIN_TRANSFER_FILENAME,
    tray: trayJson,
    pins: pins.map((pin) => ({ key: pinKey(pin), collection: pin.group, recordId: pin.recordId, title: pin.title })),
  };
  return { structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
}

import { MAX_PINS, type PinnedItem, pinKey, validatePin } from "./compare.ts";

export const MAX_PIN_TRANSFER_BYTES = 256 * 1024;
export const PIN_TRANSFER_FILENAME = "techdata-compare-tray.json";

export type PinTransfer = {
  version: 1;
  base: PinnedItem[];
  pins: PinnedItem[];
};

function readPinList(value: unknown): PinnedItem[] | null {
  if (!Array.isArray(value) || value.length > MAX_PINS) return null;
  const pins: PinnedItem[] = [];
  const keys = new Set<string>();
  for (const entry of value) {
    const pin = validatePin(entry);
    if (!pin) return null;
    const key = pinKey(pin);
    if (keys.has(key)) return null;
    keys.add(key);
    pins.push(pin);
  }
  return pins;
}

export function parsePinTransfer(raw: string): PinTransfer | null {
  if (raw.length > MAX_PIN_TRANSFER_BYTES || new TextEncoder().encode(raw).length > MAX_PIN_TRANSFER_BYTES) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1) return null;
    const base = readPinList("base" in value ? value.base : null);
    const pins = readPinList("pins" in value ? value.pins : null);
    if (!base || !pins) return null;
    const originals = new Map(base.map((pin) => [pinKey(pin), JSON.stringify(pin)]));
    for (const pin of pins) {
      const original = originals.get(pinKey(pin));
      if (original !== undefined && original !== JSON.stringify(pin)) return null;
    }
    return { version: 1, base, pins };
  } catch {
    return null;
  }
}

export function exportPinTransfer(pins: PinnedItem[]): PinTransfer {
  return { version: 1, base: pins, pins };
}

export function canApplyPinTransfer(transfer: PinTransfer, current: PinnedItem[]): boolean {
  return JSON.stringify(transfer.base) === JSON.stringify(current);
}

export function pinTransferChanges({ base, pins }: PinTransfer) {
  const previousKeys = new Set(base.map(pinKey));
  const proposedKeys = new Set(pins.map(pinKey));
  return {
    added: pins.filter((pin) => !previousKeys.has(pinKey(pin))),
    removed: base.filter((pin) => !proposedKeys.has(pinKey(pin))),
  };
}

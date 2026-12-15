import { Button } from "@saas-maker/ui/components/button";
import { useRef, useState } from "react";
import { type PinnedItem, pinKey } from "../../lib/compare";
import {
  canApplyPinTransfer,
  exportPinTransfer,
  MAX_PIN_TRANSFER_BYTES,
  PIN_TRANSFER_FILENAME,
  type PinTransfer,
  parsePinTransfer,
  pinTransferChanges,
} from "../../lib/pin-transfer";

type Props = {
  items: PinnedItem[];
  update: (change: (items: PinnedItem[]) => PinnedItem[]) => void;
};

export default function PinTransferControls({ items, update }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<PinTransfer | null>(null);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");

  function download() {
    const raw = JSON.stringify(exportPinTransfer(items));
    if (!parsePinTransfer(raw)) {
      setNotice("This tray is too large to export. Unpin a record and try again.");
      return;
    }
    const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = PIN_TRANSFER_FILENAME;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function read(file: File) {
    setPending(null);
    setNotice("");
    setReading(true);
    try {
      const transfer = file.size <= MAX_PIN_TRANSFER_BYTES ? parsePinTransfer(await file.text()) : null;
      if (transfer) setPending(transfer);
      else setNotice("Choose a valid TechData compare tray file.");
    } catch {
      setNotice("The compare tray file could not be read.");
    } finally {
      setReading(false);
    }
  }

  function apply(transfer: PinTransfer) {
    let applied = false;
    update((current) => {
      if (!canApplyPinTransfer(transfer, current)) return current;
      applied = true;
      return transfer.pins;
    });
    setPending(null);
    setNotice(applied ? "Comparison pins imported." : "Pins changed. Export a fresh tray before importing.");
  }

  const stale = pending && !canApplyPinTransfer(pending, items);
  const changes = pending && pinTransferChanges(pending);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        <Button size="xs" type="button" variant="outline" onClick={download}>
          export pins
        </Button>
        <Button size="xs" type="button" variant="ghost" disabled={reading} onClick={() => input.current?.click()}>
          import pins
        </Button>
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          hidden
          aria-label="pin transfer file"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void read(file);
          }}
        />
      </div>
      {pending && changes && (
        <fieldset className="space-y-2 text-sm" aria-label="review pin import">
          {stale ? (
            <p>Pins changed. Export a fresh tray before importing.</p>
          ) : changes.added.length || changes.removed.length ? (
            <ul className="space-y-1 break-words text-muted-foreground">
              {changes.added.map((pin) => (
                <li key={pinKey(pin)}>Pin {pin.title}</li>
              ))}
              {changes.removed.map((pin) => (
                <li key={pinKey(pin)}>Unpin {pin.title}</li>
              ))}
            </ul>
          ) : (
            <p>This file makes no changes to the tray.</p>
          )}
          <div className="flex flex-wrap gap-1">
            <Button
              size="xs"
              type="button"
              disabled={!!stale || (!changes.added.length && !changes.removed.length)}
              onClick={() => apply(pending)}
            >
              apply pin changes
            </Button>
            <Button size="xs" type="button" variant="ghost" onClick={() => setPending(null)}>
              cancel
            </Button>
          </div>
        </fieldset>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
    </div>
  );
}

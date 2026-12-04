import { Button } from "@saas-maker/ui/components/button";
import { useRef, useState } from "react";
import {
  canApplySavedViewsFile,
  exportSavedViews,
  MAX_SAVED_VIEWS_FILE_BYTES,
  type SavedViewsFile,
  validateSavedViewsFile,
} from "../../lib/saved-views-file";
import type { SavedView } from "../../lib/views";

type Props = {
  items: SavedView[];
  update: (change: (items: SavedView[]) => SavedView[]) => void;
};

export default function SavedViewsTransfer({ items, update }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<SavedViewsFile | null>(null);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");

  const download = () => {
    const content = JSON.stringify(exportSavedViews(items));
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "techdata-saved-views.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const read = async (file: File) => {
    setPending(null);
    setNotice("");
    setReading(true);
    try {
      const workspace =
        file.size <= MAX_SAVED_VIEWS_FILE_BYTES ? validateSavedViewsFile(JSON.parse(await file.text())) : null;
      if (workspace) setPending(workspace);
      else setNotice("Choose a valid TechData saved-views file.");
    } catch {
      setNotice("Choose a valid TechData saved-views file.");
    } finally {
      setReading(false);
    }
  };

  const stale = pending && !canApplySavedViewsFile(pending, items);
  return (
    <>
      <div className="flex gap-1">
        <Button size="xs" type="button" variant="ghost" onClick={download}>
          export views
        </Button>
        <Button size="xs" type="button" variant="ghost" disabled={reading} onClick={() => fileInput.current?.click()}>
          import views
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void read(file);
          }}
        />
      </div>
      {pending && (
        <fieldset className="min-w-0 space-y-1 text-xs text-muted-foreground" aria-label="review saved views import">
          <p>
            {stale
              ? "Saved views changed. Export a fresh file before importing."
              : `Replace ${pending.baseViews.length} saved views with ${pending.views.length} from this file?`}
          </p>
          <div className="flex gap-1">
            <Button
              size="xs"
              type="button"
              variant="outline"
              disabled={!!stale}
              onClick={() => {
                let applied = false;
                update((current) => {
                  if (!canApplySavedViewsFile(pending, current)) return current;
                  applied = true;
                  return pending.views;
                });
                setPending(null);
                setNotice(applied ? "Saved views imported." : "Saved views changed. Export a fresh file.");
              }}
            >
              apply import
            </Button>
            <Button size="xs" type="button" variant="ghost" onClick={() => setPending(null)}>
              cancel
            </Button>
          </div>
        </fieldset>
      )}
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
    </>
  );
}

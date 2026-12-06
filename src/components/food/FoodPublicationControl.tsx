type Props = { date: string; snapshot: string; pending: boolean; live: boolean; refresh: () => void };
export function FoodPublicationControl({ date, snapshot, pending, live, refresh }: Props) {
  return (
    <p className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>{live ? "Live source selected" : `Published snapshot · ${date}`}</span>
      <a className="underline" href={snapshot}>
        Read the published snapshot
      </a>
      <button type="button" className="text-foreground underline" onClick={refresh}>
        {pending ? "Load this view" : "Refresh from source"}
      </button>
    </p>
  );
}

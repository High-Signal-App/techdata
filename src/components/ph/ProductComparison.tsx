import { useState } from "react";
import type { Product } from "../../adapters/ph/query";
import { MAX_PINS, pinKey } from "../../lib/compare";
import { usePins } from "../../lib/local-lists";
import PinButton from "../views/PinButton";
import { pinPublishedProduct } from "./product-pins";

type Props = { product: Omit<Product, "description">; hasRelated: boolean };

export default function ProductComparison({ product, hasRelated }: Props) {
  const { items, persistent } = usePins();
  const [readAt] = useState(() => new Date().toISOString());
  const item = pinPublishedProduct(product, readAt);
  if (!item) return null;
  const pinned = items.some((other) => pinKey(other) === pinKey(item));
  const count = items.filter((other) => other.group === "/ph/").length;
  const full = !pinned && items.length >= MAX_PINS;
  let status = "Pins stay on this device.";
  if (pinned) {
    status =
      count === 1 && hasRelated
        ? "Pinned on this device. Choose a related product to compare."
        : "Pinned on this device.";
  }
  if (!persistent) status = "Storage unavailable. Pins may disappear when you leave this page.";
  if (full) status = "Tray full. Remove a pin to add this product.";
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <PinButton item={item} />
        {hasRelated && (
          <a className="py-2 underline underline-offset-4" href="#related-heading">
            Related products
          </a>
        )}
        {items.length > 0 && (
          <a className="py-2 underline underline-offset-4" href="/compare/">
            {count >= 2 ? `Compare ${count} products` : "Open compare tray"}
          </a>
        )}
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {status}
      </p>
    </div>
  );
}

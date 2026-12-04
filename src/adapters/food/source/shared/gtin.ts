// Public reader from Significant-Hobbies/food@0305f118, shared/gtin.ts. See ../../SOURCE-LICENSE.
export function normalizeText(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/[™®©]/g, "")
    .replace(/[βΒ]/g, " beta ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

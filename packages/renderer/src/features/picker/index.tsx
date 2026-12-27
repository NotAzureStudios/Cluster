import { lazy, Suspense } from "react";
import type { ItemPickerProps } from "./ItemPicker";

export type { PickedItem } from "./pick-data";

const Loaded = lazy(() => import("./ItemPicker"));

/** Pick things from Cluster. It loads when it's first opened. */
export function ItemPicker(props: ItemPickerProps) {
  return <Suspense fallback={null}><Loaded {...props} /></Suspense>;
}

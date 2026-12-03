import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { TyleaxObject } from "./objectModel";

interface SelectionContextValue {
  selected: TyleaxObject | null;
  select: (obj: TyleaxObject | null) => void;
}

const SelectionContext = createContext<SelectionContextValue | null>(null);

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<TyleaxObject | null>(null);
  const value = useMemo(() => ({ selected, select: setSelected }), [selected]);
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function useSelection(): SelectionContextValue {
  const ctx = useContext(SelectionContext);
  if (!ctx) throw new Error("useSelection must be used within a SelectionProvider");
  return ctx;
}

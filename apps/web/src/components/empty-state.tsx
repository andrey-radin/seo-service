/** Единое пустое состояние (спека design-pass): рамочная карточка вместо разнобоя. */
export default function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
      {children}
    </p>
  );
}

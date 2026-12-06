/** Единое пустое состояние (спека design-pass): рамочная карточка вместо разнобоя. */
export default function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-md border border-dashed border-zinc-200 px-4 py-3 text-sm text-zinc-500">
      {children}
    </p>
  );
}

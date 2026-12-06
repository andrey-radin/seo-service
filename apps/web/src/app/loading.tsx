/** Глобальный скелетон загрузки (спека design-pass). */
export default function Loading() {
  return (
    <div className="animate-pulse space-y-4 p-2" role="status" aria-label="Загрузка">
      <div className="h-7 w-56 rounded-md bg-zinc-200" />
      <div className="h-4 w-80 max-w-full rounded-md bg-zinc-100" />
      <div className="grid gap-4 pt-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="h-28 rounded-lg border border-zinc-200 bg-white" />
        ))}
      </div>
    </div>
  );
}

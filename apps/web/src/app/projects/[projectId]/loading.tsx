export default function ProjectLoading() {
  return (
    <div className="animate-pulse space-y-4" role="status" aria-label="Загрузка проекта">
      <div className="h-8 w-64 rounded-md bg-zinc-200" />
      <div className="h-4 w-96 max-w-full rounded-md bg-zinc-100" />
      <div className="mt-6 h-40 rounded-xl border border-zinc-200 bg-white" />
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="h-56 rounded-lg border border-zinc-200 bg-white" />
        <div className="h-56 rounded-lg border border-zinc-200 bg-white" />
      </div>
    </div>
  );
}

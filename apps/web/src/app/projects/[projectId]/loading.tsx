export default function ProjectLoading() {
  return (
    <div className="animate-pulse space-y-4" role="status" aria-label="Загрузка проекта">
      <div className="h-8 w-64 rounded-md bg-muted" />
      <div className="h-4 w-96 max-w-full rounded-md bg-muted" />
      <div className="mt-6 h-40 rounded-lg border border-border bg-card" />
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="h-56 rounded-lg border border-border bg-card" />
        <div className="h-56 rounded-lg border border-border bg-card" />
      </div>
    </div>
  );
}

import LoginForm from "@/components/login-form";

// CSP nonce требует dynamic rendering (см. proxy.ts).
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-sidebar px-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">Вход</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Регистрация закрыта. Войдите под учётной записью.
        </p>
        <div className="mt-6">
          <LoginForm />
        </div>
      </div>
    </main>
  );
}

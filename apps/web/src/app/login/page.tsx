import LoginForm from "@/components/login-form";

// CSP nonce требует dynamic rendering (см. proxy.ts).
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-50">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold text-zinc-900">Вход</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Регистрация закрыта. Войдите под учётной записью.
        </p>
        <div className="mt-6">
          <LoginForm />
        </div>
      </div>
    </main>
  );
}

import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/lib/auth";

/**
 * Маршрут better-auth (§4). Регистрация закрыта (§25): любые sign-up запросы
 * отклоняем до делегирования — каждая модель доступа возвращает честный 403.
 */

let handler: { GET: (r: Request) => Promise<Response>; POST: (r: Request) => Promise<Response>; PATCH: (r: Request) => Promise<Response>; PUT: (r: Request) => Promise<Response>; DELETE: (r: Request) => Promise<Response> } | null = null;

function getHandler() {
  if (!handler) handler = toNextJsHandler(getAuth());
  return handler;
}

function isSignUp(request: Request): boolean {
  try {
    const url = new URL(request.url);
    return url.pathname.includes("/sign-up");
  } catch {
    return false;
  }
}

function closed() {
  return Response.json({ message: "Регистрация закрыта" }, { status: 403 });
}

export const GET = (request: Request) =>
  isSignUp(request) ? closed() : getHandler().GET(request);

export const POST = (request: Request) =>
  isSignUp(request) ? closed() : getHandler().POST(request);

export const PATCH = (request: Request) => getHandler().PATCH(request);
export const PUT = (request: Request) => getHandler().PUT(request);
export const DELETE = (request: Request) => getHandler().DELETE(request);

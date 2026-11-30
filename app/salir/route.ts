import { COOKIE } from "@/lib/server/auth";

export async function GET(req: Request) {
  const res = new Response(null, { status: 303, headers: { Location: new URL("/", req.url).toString() } });
  res.headers.append("Set-Cookie", `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
  return res;
}

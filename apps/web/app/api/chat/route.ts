export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const apiUrl = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
  try {
    const upstream = await fetch(`${apiUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Origin: request.headers.get("origin") ?? new URL(request.url).origin,
        Cookie: request.headers.get("cookie") ?? "",
        ...(request.headers.get("x-provider-api-key")
          ? { "X-Provider-Api-Key": request.headers.get("x-provider-api-key")! }
          : {}),
        ...(request.headers.get("x-provider-base-url")
          ? {
              "X-Provider-Base-Url": request.headers.get("x-provider-base-url")!,
            }
          : {}),
      },
      body: await request.arrayBuffer(),
      cache: "no-store",
      signal: request.signal,
    });

    if (!upstream.ok) {
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type":
            upstream.headers.get("content-type") ?? "application/json",
          "Cache-Control": "no-store",
        },
      });
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch {
    return Response.json(
      { error: "The chat connection was interrupted. Please try again." },
      { status: 502 },
    );
  }
}

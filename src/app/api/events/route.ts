import { subscribe } from "@/lib/events";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Server-sent events: new vouchers, payments and Odoo progress. */
export async function GET(req: Request) {
  const auth = await requireSession();
  if (auth.error) return auth.error;

  const encoder = new TextEncoder();
  let close = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (frame: string) => {
        try { controller.enqueue(encoder.encode(frame)); } catch { close(); }
      };
      const unsubscribe = subscribe(send);
      const ping = setInterval(() => send(": ping\n\n"), 25_000);
      close = () => { clearInterval(ping); unsubscribe(); };
      req.signal.addEventListener("abort", () => { close(); try { controller.close(); } catch { /* already closed */ } });
      send("retry: 3000\n\n");
    },
    cancel() { close(); },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

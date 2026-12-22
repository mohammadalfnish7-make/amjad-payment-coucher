// Live updates to open browsers (server-sent events).

type Listener = (frame: string) => void;
const g = globalThis as unknown as { __pvListeners?: Set<Listener> };
const listeners = (g.__pvListeners ??= new Set<Listener>());

export type EventType = "waiting" | "paid" | "odoo" | "audit" | "edited";

export function broadcast(type: EventType, data: unknown) {
  const frame = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const send of listeners) send(frame);
}

export function subscribe(send: Listener) {
  listeners.add(send);
  return () => { listeners.delete(send); };
}

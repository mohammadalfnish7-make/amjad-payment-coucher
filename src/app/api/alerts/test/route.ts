import { audit } from "@/lib/audit";
import { fail, requireSession } from "@/lib/session";
import { sendWhatsApp, whatsappSetup } from "@/lib/whatsapp";

/** Sends a test WhatsApp message so the developer can confirm alerts arrive. */
export async function POST() {
  const auth = await requireSession("developer", "Only the developer tests alerts.");
  if (auth.error) return auth.error;
  const setup = whatsappSetup();
  if (!setup.ready) return fail(409, `WhatsApp alerts are not set up. Missing: ${setup.missing.join(", ")}.`);
  const sent = await sendWhatsApp("✅ Payment vouchers: test message. Failure alerts will arrive on this number.");
  const failed = sent.filter((s) => !s.ok);
  audit({
    kind: failed.length ? "whatsapp.failed" : "whatsapp.sent", actor: auth.session.name,
    summary: failed.length ? `Test message failed: ${failed.map((s) => `${s.to}: ${s.error}`).join("; ")}` : `Test message sent to ${sent.map((s) => s.to).join(", ")}`,
  });
  if (failed.length) return fail(502, `WhatsApp did not accept the message: ${failed[0].error}`);
  return Response.json({ sent: sent.map((s) => s.to) });
}

export async function GET() {
  const auth = await requireSession("developer", "Only the developer sees alert settings.");
  if (auth.error) return auth.error;
  return Response.json(whatsappSetup());
}

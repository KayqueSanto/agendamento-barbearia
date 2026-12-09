// Edge Function: notify-whatsapp
// Envia ao barbeiro o aviso de novo agendamento via API do WhatsApp Business
// (modelo "agendamento_novo", em pt-BR).
//
// O token NUNCA fica no navegador nem no código: ele é lido das secrets do
// Supabase (WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID). Veja o README da
// versão Supabase para publicar e configurar.
//
// Chamada pelo app.js com: { to, customerName, serviceName, date, start }
// Retorna { ok: true } ou { ok: false, error } — o app ignora falha
// silenciosamente, pois o agendamento nunca depende do aviso.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  try {
    const token = Deno.env.get("WHATSAPP_TOKEN");
    const phoneId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
    if (!token || !phoneId) {
      return new Response(JSON.stringify({ ok: false, error: "WhatsApp não configurado" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const { to, customerName, serviceName, date, start } = await req.json();
    if (!to || !customerName || !serviceName || !date || !start) {
      return new Response(JSON.stringify({ ok: false, error: "Dados incompletos" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: String(to),
        type: "template",
        template: {
          name: "agendamento_novo",
          language: { code: "pt_BR" },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: String(customerName) },
                { type: "text", text: String(serviceName) },
                { type: "text", text: String(date) },
                { type: "text", text: String(start) },
              ],
            },
          ],
        },
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("Meta WhatsApp API:", res.status, body);
      return new Response(JSON.stringify({ ok: false, error: "Falha no envio" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("notify-whatsapp:", e);
    return new Response(JSON.stringify({ ok: false, error: "Erro interno" }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
